// linkd — 链路监控守护进程
//
// 通过 HTTP 轮询 olsrd2 NHDP JSON API, 检测链路劣化。
// 劣化时通过 WAPI CPE API 扫描/切换 AP。
//
// 依赖: olsrd2 HTTP server (127.0.0.1:1980)

package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log/syslog"
	"net/http"
	"os"
	"regexp"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// ============================================================
// 常量
// ============================================================

const (
	pollInterval = 2 * time.Second
	defaultConf  = "/etc/linkd.conf"
)

// ============================================================
// 日志 (syslog + stderr)
// ============================================================

type logger struct {
	writer *syslog.Writer
	debug  bool
}

func newLogger(debug bool) (*logger, error) {
	w, err := syslog.New(syslog.LOG_INFO|syslog.LOG_DAEMON, "linkd")
	if err != nil {
		// syslog 不可用 (如 Buildroot), 回退到 stderr 输出
		if debug {
			return &logger{writer: nil, debug: true}, nil
		}
		return &logger{writer: nil, debug: false}, nil
	}
	return &logger{writer: w, debug: debug}, nil
}

func (l *logger) info(format string, args ...interface{}) {
	msg := fmt.Sprintf(format, args...)
	if l.writer != nil {
		l.writer.Info(msg)
	}
	if l.debug {
		fmt.Fprintf(os.Stderr, "linkd: %s\n", msg)
	}
}

func (l *logger) warn(format string, args ...interface{}) {
	msg := fmt.Sprintf(format, args...)
	if l.writer != nil {
		l.writer.Warning(msg)
	}
	if l.debug {
		fmt.Fprintf(os.Stderr, "linkd: %s\n", msg)
	}
}

func (l *logger) err(format string, args ...interface{}) {
	msg := fmt.Sprintf(format, args...)
	if l.writer != nil {
		l.writer.Err(msg)
	}
	if l.debug {
		fmt.Fprintf(os.Stderr, "linkd: %s\n", msg)
	}
}

func noopLogger() *logger {
	return &logger{}
}

// ============================================================
// 配置
// ============================================================

// linkdConfig 链接监控配置
type linkdConfig struct {
	WapiURL        string
	WapiURLEth2    string // eth2 的 CPE (L3 双上行), 空则不启用
	WapiUsername   string
	WapiPassword   string
	StaBand        string
	StaEncryption  string
	StaKey         string
	PreferredSSID  string
	StaInitialEth1 string // eth1 冷启动初始 AP (deploy.sh 传入)
	StaInitialEth2 string // eth2 冷启动初始 AP (仅 L3)
	MinRSSI        int
	ConnectTimeout int
	DebugPort      int
}

// defaultConfig 返回带默认值的配置
func defaultConfig() *linkdConfig {
	return &linkdConfig{
		WapiURL:        "https://192.168.71.231",
		WapiURLEth2:    "", // 仅 L3 配置
		WapiUsername:   "admin",
		StaBand:        "5g",
		StaEncryption:  "wapi-psk",
		MinRSSI:        -80,
		ConnectTimeout: 60,
		DebugPort:      0, // 0 表示不启用调试控制台
	}
}

// loadConfig 从 key=value 文件加载配置, 支持 # 注释
func loadConfig(path string, log *logger) *linkdConfig {
	cfg := defaultConfig()

	f, err := os.Open(path)
	if err != nil {
		if !os.IsNotExist(err) {
			log.warn("无法打开配置文件 %s: %v", path, err)
		}
		return cfg
	}
	defer f.Close()

	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || line[0] == '#' {
			continue
		}
		parts := strings.SplitN(line, "=", 2)
		if len(parts) != 2 {
			continue
		}
		key := strings.TrimSpace(parts[0])
		val := strings.TrimSpace(parts[1])

		switch key {
		case "wapi_url":
			cfg.WapiURL = val
		case "wapi_url_eth2":
			cfg.WapiURLEth2 = val
		case "wapi_username":
			cfg.WapiUsername = val
		case "wapi_password":
			cfg.WapiPassword = val
		case "sta_band":
			cfg.StaBand = val
		case "sta_encryption":
			cfg.StaEncryption = val
		case "sta_key":
			cfg.StaKey = val
		case "sta_preferred_ssid":
			cfg.PreferredSSID = val
		case "sta_initial_ssid":
			cfg.StaInitialEth1 = val
		case "sta_initial_ssid_eth2":
			cfg.StaInitialEth2 = val
		case "sta_min_rssi":
			if v, err := strconv.Atoi(val); err == nil {
				cfg.MinRSSI = v
			}
		case "connect_timeout":
			if v, err := strconv.Atoi(val); err == nil {
				cfg.ConnectTimeout = v
			}
		case "debug_port":
			if v, err := strconv.Atoi(val); err == nil {
				cfg.DebugPort = v
			}
		}
	}
	return cfg
}

// ============================================================
// HTTP 客户端 (每次新建连接, 不使用 keep-alive)
// ============================================================

var httpClient = &http.Client{
	Transport: &http.Transport{DisableKeepAlives: true},
}

// ============================================================
// NHDP JSON 查询 (缓存优先, HTTP 回退)
// ============================================================

const nhdpCacheFile = "/tmp/nhdp.json"

var nhdpTimeSuffixRe = regexp.MustCompile(`:([0-9]+(\.[0-9]+)?)m\b`)

// fixTimestamps 修复 olsrd2 NHDP JSON 中的时间后缀 (如 308m)
func fixTimestamps(raw string) string {
	return nhdpTimeSuffixRe.ReplaceAllString(raw, ":$1")
}

func queryNhdpJSON(log *logger) (map[string]interface{}, error) {
	// 优先读 gre-meshd 写入的缓存, 超过 5s 过期则跳过
	info, err := os.Stat(nhdpCacheFile)
	if err == nil && time.Since(info.ModTime()) < 5*time.Second {
		raw, _ := os.ReadFile(nhdpCacheFile)
		var data map[string]interface{}
		if err := json.Unmarshal(raw, &data); err == nil {
			links, _ := data["link"].([]interface{})
			if len(links) > 0 {
				return data, nil
			}
		}
	}

	// 回退: 直接 HTTP 查询 (gre-meshd 未运行时)
	resp, err := httpClient.Get("http://127.0.0.1:1980/telnet/nhdpinfo%20json%20link")
	if err != nil {
		log.warn("NHDP query failed: %v", err)
		return nil, err
	}
	defer resp.Body.Close()

	body, _ := io.ReadAll(resp.Body)
	fixed := []byte(fixTimestamps(string(body)))
	var data map[string]interface{}
	if err := json.Unmarshal(fixed, &data); err != nil {
		log.warn("NHDP JSON parse error: %v", err)
		return nil, err
	}
	return data, nil
}

// ============================================================
// 主循环
// ============================================================

func runOnce(log *logger) {
	nhdpData, err := queryNhdpJSON(log)
	if err != nil || nhdpData == nil {
		fmt.Fprintln(os.Stderr, "NHDP not available")
		os.Exit(1)
	}

	metrics := parseLinkMetrics(nhdpData)
	fmt.Printf("链路总数: %d\n", len(metrics))
	printLinkMetrics(metrics)
}

func mainLoop(log *logger, cfg *linkdConfig) {
	log.info("linkd starting")

	// 选择 StaManager: 有 WAPI 配置用真实实现, 否则用 stub
	var staMgr StaManager
	var wapiMgr *wapiStaManager
	if cfg.WapiURL != "" && cfg.WapiPassword != "" {
		clientEth1 := NewWapiClient(cfg.WapiURL, cfg.WapiUsername, cfg.WapiPassword, log)
		var clientEth2 *WapiClient
		if cfg.WapiURLEth2 != "" {
			clientEth2 = NewWapiClient(cfg.WapiURLEth2, cfg.WapiUsername, cfg.WapiPassword, log)
		}
		wapiCfg := &WapiConfig{
			Band:           cfg.StaBand,
			Encryption:     cfg.StaEncryption,
			Key:            cfg.StaKey,
			PreferredSSID:  cfg.PreferredSSID,
			MinRSSI:        cfg.MinRSSI,
			ConnectTimeout: cfg.ConnectTimeout,
		}
		wapiMgr = NewWapiStaManager(clientEth1, clientEth2, wapiCfg, log)
		staMgr = wapiMgr
		if clientEth2 != nil {
			log.info("STA Manager: WAPI 双 CPE (eth1=%s, eth2=%s, band=%s)",
				cfg.WapiURL, cfg.WapiURLEth2, cfg.StaBand)
		} else {
			log.info("STA Manager: WAPI (eth1=%s, band=%s)", cfg.WapiURL, cfg.StaBand)
		}
	} else {
		staMgr = newStubStaManager(log)
		log.info("STA Manager: STUB (未配置 WAPI 密码)")
	}

	// 冷启动: 确保 CPE 可达, 自动连接初始 AP
	if wapiMgr != nil {
		removeLinkLocalIPs() // 先清理 dhcpcd fallback 的 169.254, 避免干扰源 IP 选择
		ensureCPERoutes()
		log.info("DEBUG: before InitConnect staEth1=%q staEth2=%q", cfg.StaInitialEth1, cfg.StaInitialEth2)
		wapiMgr.InitialConnect(cfg.StaInitialEth1, cfg.StaInitialEth2)
		if cfg.StaInitialEth1 != "" || cfg.StaInitialEth2 != "" {
			log.info("DEBUG: LockInitial staEth1=%q staEth2=%q", cfg.StaInitialEth1, cfg.StaInitialEth2)
			wapiMgr.LockInitial(120 * time.Second) // 2min, bootstrap 90s 已覆盖收敛期
		}
	}
	// 启动调试控制台
	if cfg.DebugPort > 0 && wapiMgr != nil {
		dc, err := startDebugConsole(cfg.DebugPort, wapiMgr, log)
		if err != nil {
			log.warn("调试控制台启动失败: %v", err)
		} else {
			defer dc.Close()
		}
	}

	detector := NewDegradationDetector(staMgr, log)

	// DHCP 就绪后等 60s NHDP 收敛, 期间禁用劣化检测
	var bootstrapReady time.Time

	done := make(chan struct{})
	go func() {
		sigCh := make(chan os.Signal, 1)
		signal.Notify(sigCh, syscall.SIGTERM, syscall.SIGINT)
		sig := <-sigCh
		log.info("received signal %v, shutting down...", sig)
		close(done)
	}()

	var keepaliveTick int
	for {
		select {
		case <-done:
			log.info("linkd stopped")
			return
		default:
		}

		// 持续清理 169.254 link-local IP (导致路由走错接口)
		removeLinkLocalIPs()
		// 确保 CPE 管理路由存在 (切换 AP 后可能丢失)
		ensureCPERoutes()

		// 每 60s 保活 WAPI token, 防止 CPE 服务端 300s 会话过期导致 STA 微复位断流
		keepaliveTick++
		if keepaliveTick >= 30 {
			keepaliveTick = 0
			staMgr.KeepTokenAlive()
		}
		nhdpData, err := queryNhdpJSON(log)
		if err == nil && nhdpData != nil {
			metrics := parseLinkMetrics(nhdpData)
			if bootstrapReady.IsZero() && (hasDHCPIP("eth1") || hasDHCPIP("eth2")) {
				bootstrapReady = time.Now().Add(90 * time.Second) // 等 NHDP 收敛稳定后再启用劣化检测
			}
			if !bootstrapReady.IsZero() && time.Now().After(bootstrapReady) {
				detector.Feed(metrics)
			}
		}

		// 可中断 sleep
		for i := 0; i < 20; i++ {
			select {
			case <-done:
				log.info("linkd stopped")
				return
			default:
				time.Sleep(100 * time.Millisecond)
			}
		}
	}
}

// ============================================================
// CLI
// ============================================================

func main() {
	debug := flag.Bool("debug", false, "同时输出日志到 stderr")
	once := flag.Bool("once", false, "单次查询打印所有链路指标后退出")
	confPath := flag.String("conf", defaultConf, "配置文件路径")
	wapiPass := flag.String("wapi-pass", "", "WAPI 密码 (覆盖配置文件)")
	debugPort := flag.Int("debug-port", 0, "调试控制台端口 (0=禁用, 如 2010)")
	staInitEth1 := flag.String("sta-initial-eth1", "", "eth1 冷启动初始 AP (覆盖配置文件)")
	staInitEth2 := flag.String("sta-initial-eth2", "", "eth2 冷启动初始 AP (仅 L3, 覆盖配置文件)")
	flag.Parse()

	if *once {
		log := noopLogger()
		runOnce(log)
		return
	}

	log, err := newLogger(*debug)
	if err != nil {
		fmt.Fprintf(os.Stderr, "ERROR: syslog init failed: %v\n", err)
		os.Exit(1)
	}

	cfg := loadConfig(*confPath, log)
	if *wapiPass != "" {
		cfg.WapiPassword = *wapiPass
	}
	if *debugPort > 0 {
		cfg.DebugPort = *debugPort
	}
	if *staInitEth1 != "" {
		cfg.StaInitialEth1 = *staInitEth1
	}
	if *staInitEth2 != "" {
		cfg.StaInitialEth2 = *staInitEth2
	}

	mainLoop(log, cfg)
}
