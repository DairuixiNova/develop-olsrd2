// linkd — 链路监控守护进程
//
// 通过 HTTP 轮询 olsrd2 NHDP JSON API, 检测链路劣化。
// 默认不登录 WAPI CPE 管理页面, 不执行 AP 扫描/切换。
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
	"os/signal"
	"regexp"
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
	WapiControl       bool
	WapiURL           string
	WapiURLEth2       string // eth2 的 CPE (L3 双上行), 空则不启用
	WapiUsername      string
	WapiPassword      string
	StaBand           string
	StaEncryption     string
	StaKey            string
	PreferredSSID     string
	PreferredSSIDEth1 string
	PreferredSSIDEth2 string
	StaInitialEth1    string // eth1 冷启动初始 AP (deploy.sh 传入)
	StaInitialEth2    string // eth2 冷启动初始 AP (仅 L3)
	MinRSSI           int
	ConnectTimeout    int
	DebugPort         int
}

// defaultConfig 返回带默认值的配置
func defaultConfig() *linkdConfig {
	return &linkdConfig{
		WapiControl:    false,
		WapiURL:        "",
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
		case "wapi_control":
			if v, err := strconv.ParseBool(val); err == nil {
				cfg.WapiControl = v
			}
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
		case "sta_preferred_ssid_eth1":
			cfg.PreferredSSIDEth1 = val
		case "sta_preferred_ssid_eth2":
			cfg.PreferredSSIDEth2 = val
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

func firstSSID(policy string) string {
	for _, s := range strings.Split(policy, ",") {
		ssid := strings.TrimSpace(s)
		if ssid != "" {
			return ssid
		}
	}
	return ""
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

func mainLoop(log *logger) {
	log.info("linkd starting")

	// 纯监控模式: 不创建 WAPI 客户端, 不登录 CPE, 不扫描或切换 AP。
	staMgr := newStubStaManager(log)
	log.info("STA Manager: STUB (WAPI HTTP 控制永久禁用)")
	removeLinkLocalIPs() // 清理 dhcpcd fallback 的 169.254, 避免干扰源 IP 选择
	removeMgmtIPs()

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

	for {
		select {
		case <-done:
			log.info("linkd stopped")
			return
		default:
		}

		// 持续清理 169.254 link-local IP (导致路由走错接口)
		removeLinkLocalIPs()
		removeMgmtIPs()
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

	mainLoop(log)
}
