// linkd — 链路监控守护进程
//
// 通过持久 TCP 连接轮询 olsrd2 NHDP JSON API, 检测链路劣化。
// 劣化时通过 WAPI CPE API 扫描/切换 AP。
//
// 依赖: olsrd2 telnet server (127.0.0.1:2009)

package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log/syslog"
	"net"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// ============================================================
// 常量
// ============================================================

const (
	pollInterval  = 2 * time.Second
	telnetHost    = "127.0.0.1"
	telnetPort    = 2009
	telnetTimeout = 6 * time.Second
	defaultConf   = "/etc/linkd.conf"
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
		return nil, err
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
	WapiURL       string
	WapiURLEth2   string // eth2 的 CPE (L3 双上行), 空则不启用
	WapiUsername  string
	WapiPassword  string
	StaBand       string
	StaEncryption string
	StaKey        string
	PreferredSSID string
	MinRSSI       int
	ConnectTimeout int
	DebugPort     int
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
// Telnet 客户端 (持久 TCP 连接)
// ============================================================

type telnetClient struct {
	conn net.Conn
	mu   sync.Mutex
	addr string
}

func newTelnetClient(addr string) *telnetClient {
	return &telnetClient{addr: addr}
}

func (tc *telnetClient) dial() error {
	conn, err := net.DialTimeout("tcp", tc.addr, 5*time.Second)
	if err != nil {
		return err
	}
	tc.conn = conn
	conn.SetReadDeadline(time.Now().Add(200 * time.Millisecond))
	io.Copy(io.Discard, conn)
	return nil
}

func (tc *telnetClient) Close() error {
	tc.mu.Lock()
	defer tc.mu.Unlock()
	if tc.conn != nil {
		err := tc.conn.Close()
		tc.conn = nil
		return err
	}
	return nil
}

func (tc *telnetClient) ensureConn() error {
	if tc.conn != nil {
		return nil
	}
	return tc.dial()
}

// sendCommand 发送命令并读取 JSON 响应 (括号平衡检测)
func (tc *telnetClient) sendCommand(cmd string) (string, error) {
	tc.mu.Lock()
	defer tc.mu.Unlock()

	if err := tc.ensureConn(); err != nil {
		return "", err
	}

	// 排空残留
	tc.conn.SetReadDeadline(time.Now().Add(50 * time.Millisecond))
	io.Copy(io.Discard, tc.conn)

	// 写命令
	tc.conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
	if _, err := fmt.Fprintf(tc.conn, "%s\n", cmd); err != nil {
		tc.conn.Close()
		tc.conn = nil
		return "", fmt.Errorf("telnet write: %w", err)
	}

	// 读响应, 括号平衡检测
	var buf bytes.Buffer
	tmp := make([]byte, 4096)
	overallDeadline := time.Now().Add(3 * time.Second)
	foundBrace := false
	depth := 0

	for {
		tc.conn.SetReadDeadline(time.Now().Add(200 * time.Millisecond))
		n, err := tc.conn.Read(tmp)
		if n > 0 {
			buf.Write(tmp[:n])
			raw := buf.Bytes()
			if !foundBrace {
				idx := bytes.IndexByte(raw, '{')
				if idx >= 0 {
					foundBrace = true
					for _, b := range raw[idx:] {
						if b == '{' {
							depth++
						} else if b == '}' {
							depth--
						}
					}
				}
			} else {
				for _, b := range tmp[:n] {
					if b == '{' {
						depth++
					} else if b == '}' {
						depth--
					}
				}
			}
			if foundBrace && depth == 0 {
				break
			}
		}
		if err != nil {
			if netErr, ok := err.(net.Error); ok && netErr.Timeout() {
				if time.Now().After(overallDeadline) {
					break
				}
				continue
			}
			tc.conn.Close()
			tc.conn = nil
			break
		}
	}
	return buf.String(), nil
}

// ============================================================
// NHDP JSON 查询
// ============================================================

func queryNhdpJSON(tc *telnetClient, log *logger) (map[string]interface{}, error) {
	out, err := tc.sendCommand("/nhdpinfo json link")
	if err != nil {
		log.warn("NHDP query failed: %v", err)
		return nil, err
	}

	idx := strings.Index(out, "{")
	if idx < 0 {
		log.warn("NHDP response contains no JSON")
		return nil, fmt.Errorf("no JSON in response")
	}

	var data map[string]interface{}
	dec := json.NewDecoder(strings.NewReader(out[idx:]))
	if err := dec.Decode(&data); err != nil {
		log.warn("NHDP JSON parse error: %v", err)
		return nil, err
	}
	return data, nil
}

// ============================================================
// 主循环
// ============================================================

func runOnce(tc *telnetClient, log *logger) {
	nhdpData, err := queryNhdpJSON(tc, log)
	if err != nil || nhdpData == nil {
		fmt.Fprintln(os.Stderr, "NHDP not available")
		os.Exit(1)
	}

	metrics := parseLinkMetrics(nhdpData)
	fmt.Printf("链路总数: %d\n", len(metrics))
	printLinkMetrics(metrics)
}

func mainLoop(tc *telnetClient, log *logger, cfg *linkdConfig) {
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

		nhdpData, err := queryNhdpJSON(tc, log)
		if err == nil && nhdpData != nil {
			metrics := parseLinkMetrics(nhdpData)
			detector.Feed(metrics)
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
	flag.Parse()

	tc := newTelnetClient(fmt.Sprintf("%s:%d", telnetHost, telnetPort))
	defer tc.Close()

	if *once {
		log := noopLogger()
		runOnce(tc, log)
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

	mainLoop(tc, log, cfg)
}
