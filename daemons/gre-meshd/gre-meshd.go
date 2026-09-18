// gre-meshd — GRE 隧道自动管理守护进程
//
// 通过 HTTP 轮询 olsrd2 NHDP JSON API, 自动创建/删除 GRE 隧道。
// 隧道 IP 使用 /31 子网, 基于 originator IP 确定性分配 (Szudzik 配对)。
//
// 依赖: olsrd2 HTTP server (127.0.0.1:1980), ip 命令

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log/syslog"
	"net"
	"net/netip"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// 版本号, 构建时通过 ldflags 注入: -ldflags "-X main.version=xxx"
var version = "unknown"

// ============================================================
// 常量
// ============================================================

const (
	pollInterval     = 2  // 轮询间隔 (秒)
	missCountLimit   = 10 // 连续丢失次数阈值 (10次×2s=20s, 容忍 WAPI 间歇性丢包)
	httpBase         = "http://127.0.0.1:1980/telnet/"
	tunnelPrefix     = "tgre" // 隧道名前缀
	tunnelMode       = "gre"  // 隧道类型
	tunnelTTL        = 64
	tunnelIPPoolOct3 = 254       // 隧道 IP 使用 10.254.x.x
	originatorPrefix = "10.255." // 节点 originator 前缀
	downlinkConf     = "/etc/gre-meshd-downlink"

	linkProbeFailLimit        = 5                // 连续探测失败阈值 (5次×2s≈10s)
	linkRecoverCooldown       = 45 * time.Second // 单接口自愈冷却, 避免反复抖动
	uplinkDhcpRecoverCooldown = 25 * time.Second // L3 双上联共享 dhcpcd, 恢复动作需要合并
	maxDownlinkProbePeer      = 4                // 下行口最多探测的租约/邻居数
)

var (
	wapiSubnet   = netip.MustParsePrefix("192.168.10.0/24") // WAPI AP backbone
	topologyRole = "legacy"
)

// ============================================================
// 日志
// ============================================================

type logger struct {
	writer    *syslog.Writer
	debugMode bool
}

func newLogger(debug bool) (*logger, error) {
	w, err := syslog.New(syslog.LOG_INFO|syslog.LOG_DAEMON, "gre-meshd")
	if err != nil {
		// syslog 不可用 (如 Buildroot), 回退到 stderr 输出
		if debug {
			return &logger{writer: nil, debugMode: true}, nil
		}
		return &logger{writer: nil, debugMode: false}, nil
	}
	return &logger{writer: w, debugMode: debug}, nil
}

func (l *logger) info(format string, args ...interface{}) {
	msg := fmt.Sprintf(format, args...)
	if l.writer != nil {
		l.writer.Info(msg)
	}
	fmt.Fprintf(os.Stderr, "INFO: %s\n", msg)
	os.Stderr.Sync()
}

func (l *logger) warn(format string, args ...interface{}) {
	msg := fmt.Sprintf(format, args...)
	if l.writer != nil {
		l.writer.Warning(msg)
	}
	fmt.Fprintf(os.Stderr, "WARN: %s\n", msg)
	os.Stderr.Sync()
}

func (l *logger) err(format string, args ...interface{}) {
	msg := fmt.Sprintf(format, args...)
	if l.writer != nil {
		l.writer.Err(msg)
	}
	fmt.Fprintf(os.Stderr, "ERROR: %s\n", msg)
	os.Stderr.Sync()
}

func (l *logger) debug(format string, args ...interface{}) {
	if !l.debugMode {
		return
	}
	msg := fmt.Sprintf(format, args...)
	fmt.Fprintf(os.Stderr, "DEBUG: %s\n", msg)
	os.Stderr.Sync()
}

// noopLogger 用于 --once 模式 (不写 syslog)
func noopLogger() *logger {
	return &logger{}
}

// ============================================================
// 数据结构
// ============================================================

type tunnelInfo struct {
	name           string // 隧道名, 如 "tgre1"
	localTunIP     string // 本地隧道 IP, 如 "10.254.0.2"
	peerTunIP      string // 对端隧道 IP, 如 "10.254.0.3"
	peerOriginator string // 对端 originator IP, 如 "10.255.0.3"
	peerPhysicalIP string // 对端物理接口 IP (link_bindto)
	iface          string // 本地物理接口名
	missCount      int    // 连续丢失次数
	changedCount   int    // IP 变化/跨级检测稳定化计数
	changedIP      string // 待确认的新 IP
}

const fixedRouteProtocol = "99"

// fixedRoutePlan pins traffic to the GRE data plane. GW and L3 prefer L2A and
// fall back to L2B; each L2 also pins both the L3 subnet and its originator /32
// to the local L2-L3 tunnel so OLSR's native-link /32 cannot bypass GRE.
type fixedRoutePlan struct {
	destinations []string
	primaryPeer  string
	fallbackPeer string
}

type fixedRouteState struct {
	initialized bool
	nextHop     string
	device      string
}

func fixedRoutePlanForRole(role string) (fixedRoutePlan, bool) {
	switch role {
	case "gw":
		return fixedRoutePlan{
			destinations: []string{"10.0.2.0/24"},
			primaryPeer:  "10.0.0.1", // L2A
			fallbackPeer: "10.0.1.1", // L2B
		}, true
	case "l2a", "l2b":
		return fixedRoutePlan{
			destinations: []string{"10.0.2.0/24", "10.0.2.1/32"},
			primaryPeer:  "10.0.2.1", // L3
		}, true
	case "l3":
		return fixedRoutePlan{
			destinations: []string{"192.168.10.0/24"},
			primaryPeer:  "10.0.0.1", // L2A
			fallbackPeer: "10.0.1.1", // L2B
		}, true
	default:
		return fixedRoutePlan{}, false
	}
}

func selectFixedRouteTunnel(plan fixedRoutePlan, active map[string]neighborInfo, tunnels map[string]*tunnelInfo) *tunnelInfo {
	for _, peer := range []string{plan.primaryPeer, plan.fallbackPeer} {
		if _, present := active[peer]; !present {
			continue
		}
		tun := tunnels[peer]
		if tun != nil && tun.name != "" && tun.peerTunIP != "" {
			return tun
		}
	}
	return nil
}

func clearFixedRoute(plan fixedRoutePlan) {
	for _, destination := range plan.destinations {
		run(3*time.Second, "ip", "-4", "route", "del", destination,
			"proto", fixedRouteProtocol, "metric", "1")
	}
}

func clearBlockedOriginators(blocked map[string]bool) {
	for originator := range blocked {
		delete(blocked, originator)
	}
}

func syncFixedRoute(active map[string]neighborInfo, tunnels map[string]*tunnelInfo, state *fixedRouteState, log *logger) {
	plan, ok := fixedRoutePlanForRole(topologyRole)
	if !ok {
		return
	}

	tun := selectFixedRouteTunnel(plan, active, tunnels)
	if tun == nil {
		if !state.initialized || state.nextHop != "" {
			clearFixedRoute(plan)
			log.info("FIXED ROUTE removed %s: no eligible GRE peer is live", strings.Join(plan.destinations, ","))
		}
		state.initialized = true
		state.nextHop = ""
		state.device = ""
		return
	}

	if state.initialized && state.nextHop == tun.peerTunIP && state.device == tun.name {
		return
	}

	for _, destination := range plan.destinations {
		ok, _, errOut := run(5*time.Second, "ip", "-4", "route", "replace", destination,
			"via", tun.peerTunIP, "dev", tun.name, "metric", "1", "proto", fixedRouteProtocol)
		if !ok {
			log.warn("FIXED ROUTE %s via %s (%s) failed: %s", destination, tun.peerTunIP, tun.name, errOut)
			return
		}
	}

	state.initialized = true
	state.nextHop = tun.peerTunIP
	state.device = tun.name
	selected := tun.peerOriginator
	if topologyRole == "l2a" || topologyRole == "l2b" {
		selected = "L3"
	} else if tun.peerOriginator == plan.primaryPeer {
		selected = "L2A"
	} else if tun.peerOriginator == plan.fallbackPeer {
		selected = "L2B"
	}
	log.info("FIXED ROUTE %s via %s (%s, %s)", strings.Join(plan.destinations, ","), selected, tun.name, tun.peerTunIP)
}

// httpCommand 向 olsrd2 HTTP server 发送 telnet 命令, 用 wget 执行
// httpCommand 用 raw socket 发 HTTP/1.0 请求到 olsrd2
// 每次新建连接, 指数退避重试最多 4 次
func httpCommand(cmd string) (string, error) {
	path := "/telnet/" + strings.ReplaceAll(cmd, " ", "%20")
	request := fmt.Sprintf("GET %s HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n", path)
	delays := []time.Duration{50, 200, 500, 1000} // ms

	var lastErr error
	for retry := 0; retry < len(delays)+1; retry++ {
		if retry > 0 {
			time.Sleep(delays[retry-1] * time.Millisecond)
		}
		conn, err := net.DialTimeout("tcp", "127.0.0.1:1980", 3*time.Second)
		if err != nil {
			lastErr = fmt.Errorf("dial: %w", err)
			continue
		}
		conn.SetDeadline(time.Now().Add(10 * time.Second))
		if _, err := fmt.Fprint(conn, request); err != nil {
			conn.Close()
			lastErr = fmt.Errorf("write: %w", err)
			continue
		}
		body, err := io.ReadAll(conn)
		conn.Close()
		if err != nil {
			lastErr = fmt.Errorf("read: %w", err)
			continue
		}
		// 跳过HTTP头: \r\n\r\n 或 \n\n, 或直接找JSON {
		rawStr := string(body)
		if idx := strings.Index(rawStr, "\r\n\r\n"); idx >= 0 {
			body = body[idx+4:]
		} else if idx := strings.Index(rawStr, "\n\n"); idx >= 0 {
			body = body[idx+2:]
		} else if idx := strings.Index(rawStr, "{"); idx >= 0 {
			body = body[idx:]
		}
		if len(body) > 0 {
			return string(body), nil
		}
		lastErr = fmt.Errorf("empty body (%d bytes raw)", len(body))
	}
	return "", fmt.Errorf("httpCommand exhausted: %w", lastErr)
}

// ============================================================
// Telnet 客户端 (/add_iface /del_iface 写命令, 避免阻塞 HTTP)
// ============================================================

const telnetAddr = "127.0.0.1:2009"

// telnetMgmt 通过持久连接发送管理命令 (add_iface/del_iface)
func telnetMgmt(pt *persistentTelnet, cmd string) (string, error) {
	return pt.query(cmd)
}

// ============================================================
// 持久 telnet 连接 (复用以避免会话耗尽 + JSON 解析问题)
// ============================================================

type persistentTelnet struct {
	conn net.Conn
	mu   sync.Mutex
	log  *logger
}

func newPersistentTelnet(log *logger) *persistentTelnet {
	return &persistentTelnet{log: log}
}

func (p *persistentTelnet) query(cmd string) (string, error) {
	p.mu.Lock()
	defer p.mu.Unlock()

	// 写命令并读响应, 断连自动重试
	for retry := 0; retry < 2; retry++ {

		// 连接断开时重连
		if p.conn == nil {
			conn, err := net.DialTimeout("tcp", telnetAddr, 5*time.Second)
			if err != nil {
				return "", err
			}
			// 排空 banner (最多等 300ms)
			conn.SetReadDeadline(time.Now().Add(300 * time.Millisecond))
			io.Copy(io.Discard, conn)
			p.conn = conn
		}

		// 写命令, 末尾不加换行符以避免 olsrd2 多回显一行
		p.conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
		if _, err := fmt.Fprintf(p.conn, "%s\r\n", cmd); err != nil {
			p.conn.Close()
			p.conn = nil
			if retry == 0 {
				continue
			}
			return "", err
		}

		// 读响应: 持续读到 500ms 内无新数据为止
		var buf bytes.Buffer
		tmp := make([]byte, 4096)
		for {
			p.conn.SetReadDeadline(time.Now().Add(500 * time.Millisecond))
			n, err := p.conn.Read(tmp)
			if n > 0 {
				buf.Write(tmp[:n])
			}
			if err != nil {
				break // timeout 或 EOF 都退出
			}
		}

		// 空响应: olsrd2 已关闭连接 (/-prefix 命令后自动断连),
		// write 成功但 read 拿到 0 字节, 连接已坏, 重连重试
		if buf.Len() == 0 && retry == 0 {
			p.conn.Close()
			p.conn = nil
			continue
		}

		// 清理响应: 去掉第一行(命令回显)和最后一行(prompt)
		out := buf.String()
		lines := strings.Split(out, "\n")
		var clean []string
		for _, line := range lines {
			line = strings.TrimSpace(line)
			if line == "" || line == cmd || line == ">" {
				continue
			}
			clean = append(clean, line)
		}
		return strings.Join(clean, "\n"), nil
	}
	return "", fmt.Errorf("telnet retry exhausted")
}

func (p *persistentTelnet) close() {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.conn != nil {
		p.conn.Close()
		p.conn = nil
	}
}

// ============================================================
// 命令执行
// ============================================================

func run(timeout time.Duration, name string, args ...string) (bool, string, string) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	cmd := exec.CommandContext(ctx, name, args...)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	err := cmd.Run()
	if err != nil {
		if ctx.Err() == context.DeadlineExceeded {
			return false, "", "timeout"
		}
		return false, strings.TrimSpace(stdout.String()), strings.TrimSpace(stderr.String())
	}
	return true, strings.TrimSpace(stdout.String()), strings.TrimSpace(stderr.String())
}

func runSh(timeout time.Duration, script string) (bool, string, string) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	cmd := exec.CommandContext(ctx, "sh", "-c", script)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	err := cmd.Run()
	if err != nil {
		if ctx.Err() == context.DeadlineExceeded {
			return false, "", "timeout"
		}
		return false, strings.TrimSpace(stdout.String()), strings.TrimSpace(stderr.String())
	}
	return true, strings.TrimSpace(stdout.String()), strings.TrimSpace(stderr.String())
}

// ============================================================
// Originator 缓存
// ============================================================

func writeOriginatorCache(originator string) {
	os.WriteFile("/etc/gre-meshd-originator", []byte(originator+"\n"), 0644)
}

// ============================================================
// 本机 Originator 检测
// ============================================================

func getLocalOriginator(log *logger) string {
	// 方法 1: 配置文件
	data, err := os.ReadFile("/etc/gre-meshd-originator")
	if err == nil {
		o := strings.TrimSpace(string(data))
		if o != "" {
			return o
		}
	}

	// 方法 2: lo 接口上的非 127.0.0.1 IP
	ok, out, _ := run(5*time.Second, "ip", "-4", "addr", "show", "dev", "lo")
	if ok {
		re := regexp.MustCompile(`inet\s+(\d+\.\d+\.\d+\.\d+)`)
		for _, m := range re.FindAllStringSubmatch(out, -1) {
			ip := m[1]
			if !strings.HasPrefix(ip, "127.") {
				writeOriginatorCache(ip)
				return ip
			}
		}
	}

	// 方法 3: 从 OLSRv2 查询本机真实 originator
	originator := getOriginatorFromOlsrv2(log)
	if originator != "" {
		writeOriginatorCache(originator)
		return originator
	}

	// 方法 4: 取所有接口中最小的非 link-local IPv4 (数值比较, 仅临时 fallback)
	var lowestIP netip.Addr
	var lowestSet bool
	ok, out, _ = run(5*time.Second, "ip", "-4", "addr", "show")
	if ok {
		var currentIface string
		for _, line := range strings.Split(out, "\n") {
			if m := regexp.MustCompile(`^\d+:\s+(\S+):`).FindStringSubmatch(line); m != nil {
				currentIface = m[1]
				continue
			}
			if currentIface == "lo" {
				continue
			}
			if m := regexp.MustCompile(`inet\s+(\d+\.\d+\.\d+\.\d+)`).FindStringSubmatch(line); m != nil {
				ipStr := m[1]
				if strings.HasPrefix(ipStr, "169.254.") || strings.HasPrefix(ipStr, "127.") {
					continue
				}
				addr, err := netip.ParseAddr(ipStr)
				if err != nil {
					continue
				}
				if !lowestSet || addr.Less(lowestIP) {
					lowestIP = addr
					lowestSet = true
				}
			}
		}
	}
	if lowestSet {
		return lowestIP.String()
	}
	return "" // 不写缓存, 等 olsrv2 可用后由周期性复检纠正
}

func getOriginatorFromOlsrv2(log *logger) string {
	out, err := httpCommand("olsrv2info json originator")
	if err != nil {
		log.warn("olsrv2 query failed: %v", err)
		return ""
	}

	idx := strings.Index(out, "{")
	if idx < 0 {
		return ""
	}

	var data struct {
		Originator []struct {
			Originator string `json:"originator"`
		} `json:"originator"`
	}
	if err := json.Unmarshal([]byte(out[idx:]), &data); err != nil {
		return ""
	}

	for _, entry := range data.Originator {
		o := entry.Originator
		// 只取 IPv4 (包含 '.' 不含 ':')
		if o != "" && o != "-" && strings.Contains(o, ".") && !strings.Contains(o, ":") {
			return o
		}
	}
	return ""
}

// ============================================================
// NHDP JSON 查询
// ============================================================

func queryNhdpJSON(log *logger) (map[string]interface{}, error) {
	out, err := httpCommand("nhdpinfo json link")
	if err != nil {
		log.warn("NHDP query failed: %v", err)
		return nil, err
	}

	var data map[string]interface{}
	dec := json.NewDecoder(strings.NewReader(out))
	if err := dec.Decode(&data); err != nil {
		log.warn("NHDP JSON parse error: %v", err)
		return nil, err
	}
	return data, nil
}

// writeNhdpCache 原子写入 NHDP JSON 缓存 (tmpfs, 供 linkd 读取)
// 空数据(0 links)不写入, 保留旧缓存防止 linkd 误判邻居全部消失
// 返回写入的 link 数量
func writeNhdpCache(raw string) int {
	var v map[string]interface{}
	if err := json.Unmarshal([]byte(raw), &v); err != nil {
		return 0
	}
	links, _ := v["link"].([]interface{})
	if len(links) == 0 {
		return 0
	}
	v["cached_at"] = time.Now().Unix()
	clean, err := json.Marshal(v)
	if err != nil {
		return 0
	}
	tmp := "/tmp/nhdp.json.tmp"
	dst := "/tmp/nhdp.json"
	os.WriteFile(tmp, clean, 0644)
	os.Rename(tmp, dst)
	return len(links)
}

// writeRouteCache 原子写入 OLSR route JSON 缓存, 供 linkd queryDistance 读取
func writeRouteCache() {
	out, err := httpCommand("olsrv2info json route")
	if err != nil {
		return
	}
	// fixTimestamps: olsrd2 JSON 含 "308m" 时间后缀, 非合法 JSON
	out = fixTimestamps(out)
	var v map[string]interface{}
	if err := json.Unmarshal([]byte(out), &v); err != nil {
		return
	}
	v["cached_at"] = time.Now().Unix()
	clean, _ := json.Marshal(v)
	os.WriteFile("/tmp/nhdp_route.json.tmp", clean, 0644)
	os.Rename("/tmp/nhdp_route.json.tmp", "/tmp/nhdp_route.json")
}

// queryAndCacheNhdpJSON 查询 NHDP JSON 并缓存 (gre-meshd 主循环使用)
// fixTimestamps 修复 olsrd2 NHDP JSON 中的时间后缀
// "308m" 等非合法 JSON number, Go json.Decoder 报 invalid character 'm'
var timeSuffixRe = regexp.MustCompile(`:([0-9]+(\.[0-9]+)?)m\b`)

func fixTimestamps(raw string) string {
	return timeSuffixRe.ReplaceAllString(raw, ":$1")
}

// queryAndCacheNhdpJSON 查询 NHDP JSON 并缓存 (gre-meshd 主循环使用)
// 走 HTTP(1980)每次新连接, 无 telnet 持久连接数据残留问题
// 查询失败/空数据时回退到缓存, 避免一次错误导致所有邻居"丢失"
func queryAndCacheNhdpJSON(log *logger, pt *persistentTelnet) (map[string]interface{}, error) {
	raw, err := httpCommand("nhdpinfo json link")
	var parseErr error
	if err == nil {
		// olsrd2 NHDP JSON 含时间后缀如 308m 非合法JSON, 预处理为纯数字
		raw = fixTimestamps(raw)
		var data map[string]interface{}
		if parseErr = json.Unmarshal([]byte(raw), &data); parseErr == nil {
			links, _ := data["link"].([]interface{})
			log.debug("queryNhdpJSON: HTTP OK, %d links", len(links))
			jsonBytes, _ := json.Marshal(data)
			n := writeNhdpCache(string(jsonBytes))
			if n == 0 {
				log.debug("queryNhdpJSON: cache NOT updated (0 links, keeping old)")
			}
			return data, nil
		}
		log.debug("queryNhdpJSON: decode failed: %v, raw=%q", parseErr, raw[:min(200, len(raw))])
		os.WriteFile("/tmp/nhdp_dump.txt", []byte(raw), 0644)
	}
	if err != nil {
		log.debug("queryNhdpJSON: HTTP failed (%v), fallback to cache", err)
	}

	// 回退缓存
	cached, err := os.ReadFile("/tmp/nhdp.json")
	if err != nil {
		return nil, err
	}
	var data map[string]interface{}
	if err := json.Unmarshal(cached, &data); err != nil {
		return nil, err
	}
	links, _ := data["link"].([]interface{})
	log.debug("queryNhdpJSON: cache fallback, %d links", len(links))
	return data, nil
}

// ============================================================
// 默认路由查询 (用于上联口去重)
// ============================================================

// getUplinkGateways 从 uplink 接口子网推导上级网关 (x.x.x.1)
// 物理口 IP 由拓扑固定, 不受 GRE 隧道/路由波动干扰
// 返回 map[iface]gateway, 仅包含有有效 /24 子网的接口
func getUplinkGateways(log *logger) map[string]string {
	gateways := make(map[string]string)
	for _, iface := range uplinkIfaces() {
		if gw := getDefaultGatewayForIface(iface); gw != "" {
			gateways[iface] = gw
			log.debug("getUplinkGateways: %s -> %s (default route)", iface, gw)
			continue
		}

		out, err := exec.Command("ip", "-4", "addr", "show", "dev", iface).Output()
		if err != nil {
			continue
		}
		// 匹配 inet x.x.x.X/24 (只取 /24 子网, 忽略 /32 bootstrap 和 /16 link-local)
		re := regexp.MustCompile(`inet\s+(\d+\.\d+\.\d+)\.\d+/(\d+)`)
		for _, m := range re.FindAllStringSubmatch(string(out), -1) {
			prefix, mask := m[1], m[2]
			if mask == "24" {
				gw := prefix + ".1"
				gateways[iface] = gw
				log.debug("getUplinkGateways: %s -> %s", iface, gw)
				break
			}
		}
	}
	return gateways
}

func getDefaultGatewayForIface(iface string) string {
	out, err := exec.Command("ip", "-4", "route", "show", "default", "dev", iface).Output()
	if err != nil {
		return ""
	}

	fields := strings.Fields(string(out))
	for i := 0; i+1 < len(fields); i++ {
		if fields[i] == "via" && net.ParseIP(fields[i+1]) != nil {
			return fields[i+1]
		}
	}
	return ""
}

// ============================================================
// 物理链路自愈
// ============================================================

type downlinkSpec struct {
	iface  string
	ip     string
	prefix int
}

type ifaceProbeState struct {
	failCount   int
	lastRecover time.Time
}

type linkSelfHealer struct {
	states                 map[string]*ifaceProbeState
	lastUplinkDhcpRecovery time.Time
}

func newLinkSelfHealer() *linkSelfHealer {
	return &linkSelfHealer{states: make(map[string]*ifaceProbeState)}
}

func (h *linkSelfHealer) state(key string) *ifaceProbeState {
	st := h.states[key]
	if st == nil {
		st = &ifaceProbeState{}
		h.states[key] = st
	}
	return st
}

func (h *linkSelfHealer) reset(key string) {
	if st := h.states[key]; st != nil {
		st.failCount = 0
	}
}

func uplinkIfaces() []string {
	switch topologyRole {
	case "l2a":
		// L2A has only its static GW backbone on eth1.
		return nil
	case "l2b":
		// L2B's eth1 is the static STA into the GW AP, same as L2A.
		// There is no extra L2B eth2 uplink in the fixed topology.
		return nil
	case "l3", "legacy":
		return []string{"eth1", "eth2"}
	default:
		return nil
	}
}

func (h *linkSelfHealer) check(active map[string]neighborInfo, uplinkGWs map[string]string, log *logger) {
	spec := readDownlinkSpec()
	if spec == nil {
		return
	}

	h.checkUplinks(active, uplinkGWs, log)
	h.checkDownlink(active, spec, log)
}

func (h *linkSelfHealer) checkUplinks(active map[string]neighborInfo, uplinkGWs map[string]string, log *logger) {
	missingAddrIfaces := make([]string, 0, 2)

	for _, iface := range uplinkIfaces() {
		key := "uplink:" + iface
		gw := uplinkGWs[iface]
		if gw == "" {
			if hasActiveNeighborOnIface(active, iface) {
				h.reset(key)
				continue
			}
			missingAddrIfaces = append(missingAddrIfaces, iface)
			continue
		}
		if !ifaceHasUplinkAddr(iface) {
			missingAddrIfaces = append(missingAddrIfaces, iface)
			continue
		}
		if hasActiveNeighborOnIface(active, iface) {
			h.reset(key)
			continue
		}

		h.probeOrRecover("uplink", iface, []string{gw}, log, func() {
			recoverUplinkIface(iface, gw, log)
		})
	}

	h.recoverMissingUplinkAddrs(missingAddrIfaces, log)
}

func (h *linkSelfHealer) checkDownlink(active map[string]neighborInfo, spec *downlinkSpec, log *logger) {
	key := "downlink:" + spec.iface
	if hasActiveNeighborOnIface(active, spec.iface) {
		h.reset(key)
		return
	}

	peers := getDownlinkPeerCandidates(spec)
	if len(peers) == 0 {
		h.reset(key)
		ensureDnsmasqRunning(log)
		return
	}

	h.probeOrRecover("downlink", spec.iface, peers, log, func() {
		recoverDownlinkIface(spec, peers, log)
	})
}

func (h *linkSelfHealer) probeOrRecover(role, iface string, peers []string, log *logger, recoverFn func()) {
	key := role + ":" + iface
	st := h.state(key)

	if !ifaceCarrierUp(iface) {
		st.failCount = 0
		return
	}

	if peer, ok := probeAnyPeer(iface, peers); ok {
		if st.failCount > 0 {
			log.info("SELFHEAL %s %s: probe recovered via %s", role, iface, peer)
		}
		st.failCount = 0
		return
	}

	for _, peer := range peers {
		flushPeerNeigh(iface, peer)
	}

	st.failCount++
	if st.failCount == 1 {
		log.debug("SELFHEAL %s %s: probe failed (%s)", role, iface, strings.Join(peers, ","))
	}
	if st.failCount < linkProbeFailLimit {
		return
	}

	if !st.lastRecover.IsZero() && time.Since(st.lastRecover) < linkRecoverCooldown {
		if st.failCount == linkProbeFailLimit {
			log.debug("SELFHEAL %s %s: recovery suppressed by cooldown", role, iface)
		}
		return
	}

	recoverFn()
	st.failCount = 0
	st.lastRecover = time.Now()
}

func (h *linkSelfHealer) recoverMissingUplinkAddrs(ifaces []string, log *logger) {
	if len(ifaces) == 0 {
		return
	}

	due := make([]string, 0, len(ifaces))
	for _, iface := range ifaces {
		key := "uplink:" + iface
		st := h.state(key)

		if !ifaceCarrierUp(iface) {
			st.failCount = 0
			continue
		}
		if ifaceHasUplinkAddr(iface) {
			st.failCount = 0
			continue
		}

		st.failCount++
		if st.failCount == 1 {
			log.debug("SELFHEAL uplink %s: carrier up but no /24 IPv4 address", iface)
		}
		if st.failCount >= linkProbeFailLimit {
			due = append(due, iface)
		}
	}
	if len(due) == 0 {
		return
	}

	if !h.lastUplinkDhcpRecovery.IsZero() && time.Since(h.lastUplinkDhcpRecovery) < uplinkDhcpRecoverCooldown {
		log.debug("SELFHEAL uplinks %s: DHCP recovery suppressed by shared cooldown", strings.Join(due, ","))
		return
	}

	log.warn("SELFHEAL uplinks %s: carrier up but DHCP address missing, resetting iface(s) and restarting DHCP",
		strings.Join(due, ","))
	recoverUplinkDHCP(due, log)

	now := time.Now()
	h.lastUplinkDhcpRecovery = now
	for _, iface := range uplinkIfaces() {
		st := h.state("uplink:" + iface)
		st.failCount = 0
		st.lastRecover = now
	}
}

func hasActiveNeighborOnIface(active map[string]neighborInfo, iface string) bool {
	for _, info := range active {
		if info.iface == iface {
			return true
		}
	}
	return false
}

func ifaceCarrierUp(iface string) bool {
	data, err := os.ReadFile("/sys/class/net/" + iface + "/carrier")
	if err == nil {
		return strings.TrimSpace(string(data)) == "1"
	}

	ok, out, _ := run(2*time.Second, "ip", "link", "show", "dev", iface)
	return ok && strings.Contains(out, "UP")
}

func ifaceExists(iface string) bool {
	_, err := os.Stat("/sys/class/net/" + iface)
	return err == nil
}

func existingUplinkIfaces() []string {
	ifaces := make([]string, 0, 2)
	for _, iface := range uplinkIfaces() {
		if ifaceExists(iface) {
			ifaces = append(ifaces, iface)
		}
	}
	return ifaces
}

func ifaceHasUplinkAddr(iface string) bool {
	ok, out, _ := run(2*time.Second, "ip", "-4", "addr", "show", "dev", iface)
	if !ok {
		return false
	}

	re := regexp.MustCompile(`inet\s+(\d+\.\d+\.\d+\.\d+)/(\d+)`)
	for _, m := range re.FindAllStringSubmatch(out, -1) {
		prefix, _ := strconv.Atoi(m[2])
		if prefix == 24 && isUsableIPv4(m[1]) {
			return true
		}
	}
	return false
}

func probeAnyPeer(iface string, peers []string) (string, bool) {
	for _, peer := range peers {
		if probeIPv4(iface, peer) {
			return peer, true
		}
	}
	return "", false
}

func probeIPv4(iface, peer string) bool {
	if iface == "" || !isUsableIPv4(peer) {
		return false
	}

	ok, _, _ := run(2*time.Second, "ping", "-n", "-I", iface, "-c", "1", "-W", "1", peer)
	return ok
}

func isUsableIPv4(ip string) bool {
	addr, err := netip.ParseAddr(ip)
	if err != nil {
		return false
	}
	return addr.Is4() && !addr.IsLoopback() && !addr.IsLinkLocalUnicast() && !addr.IsMulticast()
}

func flushPeerNeigh(iface, peer string) {
	if iface == "" || peer == "" {
		return
	}
	run(2*time.Second, "ip", "neigh", "del", peer, "dev", iface)
	run(2*time.Second, "ip", "neigh", "flush", "to", peer, "dev", iface)
}

func flushIfaceNeigh(iface string) {
	if iface == "" {
		return
	}
	run(3*time.Second, "ip", "neigh", "flush", "dev", iface)
}

func recoverUplinkIface(iface, gw string, log *logger) {
	if gw != "" {
		log.warn("SELFHEAL uplink %s: gateway %s unreachable with carrier up, resetting iface and DHCP", iface, gw)
		flushPeerNeigh(iface, gw)
	} else {
		log.warn("SELFHEAL uplink %s: carrier up but DHCP address missing, resetting iface and DHCP", iface)
	}
	if recoverUplinkDHCP([]string{iface}, log) {
		log.info("SELFHEAL uplink %s: DHCP restart requested", iface)
	}
}

func recoverUplinkDHCP(resetIfaces []string, log *logger) bool {
	startIfaces := existingUplinkIfaces()
	if len(startIfaces) == 0 {
		log.warn("SELFHEAL uplinks: no uplink interfaces found for DHCP restart")
		return false
	}

	resetSet := make(map[string]bool)
	for _, iface := range resetIfaces {
		if ifaceExists(iface) {
			resetSet[iface] = true
		}
	}
	if len(resetSet) == 0 {
		for _, iface := range startIfaces {
			if ifaceCarrierUp(iface) && !ifaceHasUplinkAddr(iface) {
				resetSet[iface] = true
			}
		}
	}

	resetList := make([]string, 0, len(resetSet))
	for _, iface := range startIfaces {
		if resetSet[iface] {
			resetList = append(resetList, iface)
		}
	}
	log.info("SELFHEAL uplinks: restarting DHCP for %s, resetting %s",
		strings.Join(startIfaces, ","), strings.Join(resetList, ","))

	runSh(6*time.Second, "killall -9 udhcpc dhcpcd 2>/dev/null || true")
	time.Sleep(1 * time.Second)

	for _, iface := range resetList {
		removeIfaceIPv4Addrs(iface, log)
		removeIfaceLeaseFiles(iface)
		flushIfaceNeigh(iface)
		resetIfaceLink(iface, log)
	}
	for _, iface := range startIfaces {
		removeIfaceLeaseFiles(iface)
	}

	ok := startDhcpcdForIfaces(startIfaces, log)
	time.Sleep(2 * time.Second)
	for _, iface := range startIfaces {
		removeIfaceLinkLocalAddrs(iface, log)
	}
	return ok
}

func startDhcpcdForIfaces(ifaces []string, log *logger) bool {
	if len(ifaces) == 0 {
		return false
	}
	ifaceArgs := strings.Join(ifaces, " ")
	scripts := []string{
		"dhcpcd -4 -L " + ifaceArgs + " >/tmp/dhcpcd-uplink.log 2>&1 &",
		"dhcpcd -4 --noipv4ll " + ifaceArgs + " >/tmp/dhcpcd-uplink.log 2>&1 &",
		"dhcpcd -4 " + ifaceArgs + " >/tmp/dhcpcd-uplink.log 2>&1 &",
	}
	for _, script := range scripts {
		runSh(5*time.Second, script)
		time.Sleep(1500 * time.Millisecond)
		if processRunning("dhcpcd") {
			return true
		}
	}

	ok, _, errOut := runSh(5*time.Second, "dhcpcd >/tmp/dhcpcd-uplink.log 2>&1 &")
	time.Sleep(1500 * time.Millisecond)
	if processRunning("dhcpcd") {
		return true
	}
	if !ok {
		log.warn("SELFHEAL uplinks: dhcpcd start failed: %s", errOut)
	} else {
		log.warn("SELFHEAL uplinks: dhcpcd did not stay running")
	}
	return false
}

func processRunning(name string) bool {
	if name == "" {
		return false
	}
	ok, out, _ := runSh(3*time.Second, "pidof "+name+" 2>/dev/null || pgrep -x "+name+" 2>/dev/null")
	return ok && strings.TrimSpace(out) != ""
}

func resetIfaceLink(iface string, log *logger) {
	if iface == "" || !ifaceExists(iface) {
		return
	}

	log.debug("SELFHEAL %s: resetting link and PHY", iface)
	tuneIfacePHY(iface)
	run(5*time.Second, "ip", "link", "set", iface, "down")
	time.Sleep(1500 * time.Millisecond)
	run(5*time.Second, "ip", "link", "set", iface, "up")
	time.Sleep(500 * time.Millisecond)
	tuneIfacePHY(iface)
	run(3*time.Second, "ethtool", "-r", iface)
	flushIfaceNeigh(iface)
}

func tuneIfacePHY(iface string) {
	run(3*time.Second, "ethtool", "--set-eee", iface, "eee", "off")
	run(3*time.Second, "ethtool", "-A", iface, "rx", "on", "tx", "on")
}

func removeIfaceIPv4Addrs(iface string, log *logger) {
	ok, out, _ := run(3*time.Second, "ip", "-4", "addr", "show", "dev", iface)
	if !ok {
		return
	}

	re := regexp.MustCompile(`inet\s+(\d+\.\d+\.\d+\.\d+/\d+)`)
	for _, m := range re.FindAllStringSubmatch(out, -1) {
		addr := m[1]
		if strings.HasPrefix(addr, "127.") {
			continue
		}
		if ok, _, _ := run(3*time.Second, "ip", "addr", "del", addr, "dev", iface); ok {
			log.info("SELFHEAL uplink %s: removed stale IPv4 %s", iface, addr)
		}
	}
}

func renewDhcpcdIface(iface string, log *logger) bool {
	if iface == "" {
		return false
	}
	run(5*time.Second, "dhcpcd", "-k", iface)
	time.Sleep(500 * time.Millisecond)

	ok, _, errOut := run(12*time.Second, "dhcpcd", "-4", "-L", iface)
	if ok {
		removeIfaceLinkLocalAddrs(iface, log)
		return true
	}
	ok, _, errOut = run(12*time.Second, "dhcpcd", "-4", "--noipv4ll", iface)
	if ok {
		removeIfaceLinkLocalAddrs(iface, log)
		return true
	}
	ok, _, errOut = run(12*time.Second, "dhcpcd", iface)
	if ok {
		removeIfaceLinkLocalAddrs(iface, log)
		return true
	}
	log.warn("SELFHEAL uplink %s: dhcpcd renew failed: %s", iface, errOut)
	return false
}

func removeIfaceLinkLocalAddrs(iface string, log *logger) {
	ok, out, _ := run(3*time.Second, "ip", "-4", "addr", "show", "dev", iface)
	if !ok {
		return
	}

	re := regexp.MustCompile(`inet\s+(169\.254\.\d+\.\d+/\d+)`)
	for _, m := range re.FindAllStringSubmatch(out, -1) {
		if ok, _, _ := run(3*time.Second, "ip", "addr", "del", m[1], "dev", iface); ok {
			log.info("SELFHEAL uplink %s: removed link-local IPv4 %s", iface, m[1])
		}
	}
}

func removeIfaceLeaseFiles(iface string) {
	patterns := []string{
		"/var/db/dhcpcd/" + iface + ".lease",
		"/var/lib/dhcpcd/" + iface + ".lease",
		"/var/lib/dhcpcd/" + iface + "*.lease",
		"/var/lib/dhcpcd/" + iface + "*.lease6",
		"/run/dhcpcd/" + iface + ".lease",
		"/var/lib/misc/udhcpc*" + iface + "*.lease",
	}
	for _, pattern := range patterns {
		matches, err := filepath.Glob(pattern)
		if err != nil {
			continue
		}
		for _, path := range matches {
			os.Remove(path)
		}
	}
}

func readDownlinkSpec() *downlinkSpec {
	data, err := os.ReadFile(downlinkConf)
	if err != nil {
		return nil
	}

	line := strings.TrimSpace(string(data))
	re := regexp.MustCompile(`^(\S+)=(\d+\.\d+\.\d+\.\d+)/(\d+)$`)
	m := re.FindStringSubmatch(line)
	if m == nil {
		return nil
	}

	prefix, err := strconv.Atoi(m[3])
	if err != nil || prefix <= 0 || prefix > 32 {
		return nil
	}
	return &downlinkSpec{iface: m[1], ip: m[2], prefix: prefix}
}

func getDownlinkPeerCandidates(spec *downlinkSpec) []string {
	seen := make(map[string]bool)
	peers := make([]string, 0, maxDownlinkProbePeer)
	addPeer := func(peer string) {
		if len(peers) >= maxDownlinkProbePeer || seen[peer] || !isDownlinkPeer(spec, peer) {
			return
		}
		seen[peer] = true
		peers = append(peers, peer)
	}

	for _, path := range []string{
		"/var/lib/misc/dnsmasq.leases",
		"/tmp/dnsmasq.leases",
		"/var/lib/dnsmasq/dnsmasq.leases",
		"/var/run/dnsmasq/dnsmasq.leases",
	} {
		data, err := os.ReadFile(path)
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(data), "\n") {
			fields := strings.Fields(line)
			if len(fields) >= 3 {
				addPeer(fields[2])
			}
		}
	}

	ok, out, _ := run(3*time.Second, "ip", "neigh", "show", "dev", spec.iface)
	if ok {
		for _, line := range strings.Split(out, "\n") {
			fields := strings.Fields(line)
			if len(fields) > 0 {
				addPeer(fields[0])
			}
		}
	}

	return peers
}

func isDownlinkPeer(spec *downlinkSpec, peer string) bool {
	if spec == nil || peer == spec.ip || !isUsableIPv4(peer) {
		return false
	}
	return isSameSubnet(spec.ip, peer, spec.prefix)
}

func ensureDnsmasqRunning(log *logger) {
	if processRunning("dnsmasq") {
		return
	}

	ok, _, errOut := runSh(6*time.Second, "systemctl start dnsmasq 2>/dev/null || dnsmasq")
	if ok {
		log.info("dnsmasq started")
	} else {
		log.warn("dnsmasq start failed: %s", errOut)
	}
}

func recoverDownlinkIface(spec *downlinkSpec, peers []string, log *logger) {
	if len(peers) > 0 {
		log.warn("SELFHEAL downlink %s: peers %s unreachable with carrier up, bouncing iface and restarting dnsmasq",
			spec.iface, strings.Join(peers, ","))
	} else {
		log.warn("SELFHEAL downlink %s: carrier up but no NHDP peers or DHCP leases, bouncing iface and restarting dnsmasq",
			spec.iface)
	}

	removeDnsmasqLeases(peers, log)
	flushIfaceNeigh(spec.iface)
	resetIfaceLink(spec.iface, log)
	persistIfaceStanza(spec.iface, spec.ip, spec.prefix, log)

	ok, _, errOut := runSh(6*time.Second, "killall -9 dnsmasq 2>/dev/null; sleep 1; dnsmasq")
	if ok {
		log.info("SELFHEAL downlink %s: dnsmasq restarted", spec.iface)
	} else {
		log.warn("SELFHEAL downlink %s: dnsmasq restart failed: %s", spec.iface, errOut)
	}
	run(3*time.Second, "arping", "-U", "-I", spec.iface, "-c", "2", spec.ip)
}

func removeDnsmasqLeases(peers []string, log *logger) {
	if len(peers) == 0 {
		return
	}
	peerSet := make(map[string]bool, len(peers))
	for _, peer := range peers {
		peerSet[peer] = true
	}

	for _, path := range []string{
		"/var/lib/misc/dnsmasq.leases",
		"/tmp/dnsmasq.leases",
		"/var/lib/dnsmasq/dnsmasq.leases",
		"/var/run/dnsmasq/dnsmasq.leases",
	} {
		data, err := os.ReadFile(path)
		if err != nil {
			continue
		}

		lines := strings.Split(string(data), "\n")
		kept := make([]string, 0, len(lines))
		removed := make([]string, 0, len(peers))
		for _, line := range lines {
			trimmed := strings.TrimSpace(line)
			if trimmed == "" {
				continue
			}
			fields := strings.Fields(trimmed)
			if len(fields) >= 3 && peerSet[fields[2]] {
				removed = append(removed, fields[2])
				continue
			}
			kept = append(kept, trimmed)
		}
		if len(removed) == 0 {
			continue
		}

		content := ""
		if len(kept) > 0 {
			content = strings.Join(kept, "\n") + "\n"
		}
		if err := os.WriteFile(path, []byte(content), 0644); err != nil {
			log.warn("SELFHEAL downlink: failed to rewrite %s", path)
			continue
		}
		log.info("SELFHEAL downlink: removed stale dnsmasq lease(s) %s from %s",
			strings.Join(removed, ","), path)
	}
}

// ============================================================
// 邻居过滤
// ============================================================

type neighborInfo struct {
	iface      string
	linkBindto string
}

// isExpectedNativeNeighbor limits a fixed-role deployment to the five
// physical adjacencies in the declared topology.  It keeps a stale OLSR
// configuration or an unintended cable/STA association from creating an
// extra GRE tunnel or influencing the primary/fallback route decision.
func isExpectedNativeNeighbor(role, iface, originator string) bool {
	switch role {
	case "legacy":
		return true
	case "gw":
		return iface == "eth0" && (originator == "10.0.0.1" || originator == "10.0.1.1")
	case "l2a":
		// NHDP reports the peer's stable OLSR originator, not its eth1
		// backbone address.  L2B therefore appears here as 10.0.1.1.
		return (iface == "eth1" && (originator == "192.168.10.1" || originator == "10.0.1.1")) ||
			(iface == "eth0" && originator == "10.0.2.1")
	case "l2b":
		// L2A's stable originator is likewise its downlink gateway.
		return (iface == "eth1" && (originator == "192.168.10.1" || originator == "10.0.0.1")) ||
			(iface == "eth0" && originator == "10.0.2.1")
	case "l3":
		return (iface == "eth1" && originator == "10.0.0.1") ||
			(iface == "eth2" && originator == "10.0.1.1")
	default:
		return false
	}
}

func filterNeighbors(nhdpData map[string]interface{}) map[string]neighborInfo {
	active := make(map[string]neighborInfo)

	links, ok := nhdpData["link"].([]interface{})
	if !ok {
		return active
	}

	for _, entry := range links {
		e, ok := entry.(map[string]interface{})
		if !ok {
			continue
		}

		// 必须是 symmetric
		status, _ := e["link_status"].(string)
		if status != "symmetric" {
			continue
		}

		bindto, _ := e["link_bindto"].(string)
		iface, _ := e["if"].(string)

		// 排除 IPv6
		if strings.Contains(bindto, ":") {
			continue
		}

		// 排除隧道口
		if strings.HasPrefix(iface, "tgre") || strings.HasPrefix(iface, "tipip") || strings.HasPrefix(iface, "t_") {
			continue
		}

		// 排除 lo
		if iface == "lo" {
			continue
		}

		originator, _ := e["neighbor_originator"].(string)
		if originator == "" || originator == "-" {
			continue
		}
		if !isExpectedNativeNeighbor(topologyRole, iface, originator) {
			continue
		}

		// 如果链路地址是 link-local, 改用 originator 作为隧道目标
		if strings.HasPrefix(bindto, "169.254.") {
			bindto = originator
		}

		// 同一 originator 重复条目: 排除 GRE 隧道虚拟 MAC 条目
		// GRE MAC 模式: 0a:xx:xx:xx:00:00 (来自10.x) 或 c0:a8:xx:xx:00:00 (来自192.168.x)
		// 保留真实 MAC 的条目, 避免 linkBindto 在各轮询间变化导致隧道重建
		mac, _ := e["link_mac"].(string)
		isGreMAC := len(mac) >= 17 &&
			((mac[0:5] == "0a:00" && mac[15:] == ":00") ||
				(mac[0:5] == "c0:a8" && mac[15:] == ":00"))

		if existing, exists := active[originator]; exists {
			// 已有条目: 如果现有是 GRE MAC 而新条目不是, 替换
			existingIsGre := isBackboneIP(existing.linkBindto)
			if existingIsGre && !isGreMAC {
				active[originator] = neighborInfo{iface: iface, linkBindto: bindto}
			}
		} else {
			active[originator] = neighborInfo{iface: iface, linkBindto: bindto}
		}
	}
	return active
}

// ============================================================
// 本地 IP 获取
// ============================================================

// getLocalIPForPeer 通过 ip route get 找到能到达 peer 的源 IP
func getLocalIPForPeer(peerIP string) string {
	// 找所有接口上与 peer 同子网的 IPv4 (不用 ip route get, 会被 v0.2.1 GRE 优先路由误导)
	ok, out, _ := run(3*time.Second, "ip", "-4", "addr", "show")
	if !ok {
		return ""
	}
	re := regexp.MustCompile(`inet\s+(\d+\.\d+\.\d+\.\d+)/(\d+)\s`)
	matches := re.FindAllStringSubmatch(out, -1)

	// 解析 peer IP
	peerParts := strings.Split(peerIP, ".")
	if len(peerParts) != 4 {
		return ""
	}

	// 找同子网的 IP: 优先级 WAPI > 10.x > 其他
	var bestMatch string
	for _, m := range matches {
		ipStr := m[1]
		prefix, _ := strconv.Atoi(m[2])
		if prefix > 24 {
			continue // /32 未连接到子网
		}
		if !isSameSubnet(ipStr, peerIP, prefix) {
			continue
		}
		// 优先 WAPI 骨干网
		if isBackboneIP(ipStr) {
			return ipStr
		}
		if strings.HasPrefix(ipStr, "10.") && bestMatch == "" {
			bestMatch = ipStr
		} else if bestMatch == "" {
			bestMatch = ipStr
		}
	}
	return bestMatch
}

func isSameSubnet(ip1, ip2 string, prefix int) bool {
	p1 := strings.Split(ip1, ".")
	p2 := strings.Split(ip2, ".")
	if len(p1) != 4 || len(p2) != 4 {
		return false
	}
	bits := prefix
	for i := 0; i < 4 && bits > 0; i++ {
		b1, _ := strconv.Atoi(p1[i])
		b2, _ := strconv.Atoi(p2[i])
		bitsToCheck := 8
		if bits < 8 {
			bitsToCheck = bits
		}
		mask := 0xFF << (8 - bitsToCheck)
		if (b1 & mask) != (b2 & mask) {
			return false
		}
		bits -= bitsToCheck
	}
	return true
}

// ============================================================
// /31 隧道 IP 确定性分配 (Szudzik 配对)
// ============================================================

func ipToUint64(s string) (uint64, error) {
	addr, err := netip.ParseAddr(s)
	if err != nil {
		return 0, err
	}
	b := addr.As4()
	return uint64(b[0])<<24 | uint64(b[1])<<16 | uint64(b[2])<<8 | uint64(b[3]), nil
}

func uint64ToIP(v uint64) string {
	return fmt.Sprintf("%d.%d.%d.%d", byte(v>>24), byte(v>>16), byte(v>>8), byte(v))
}

// getTunnelIPs 两端独立调用, 得到相同的 /31 隧道 IP 对
// 返回: localTunIP, peerTunIP, subnetCIDR
func getTunnelIPs(localOriginator, remoteOriginator string) (string, string, string) {
	lo, _ := ipToUint64(localOriginator)
	ro, _ := ipToUint64(remoteOriginator)

	var a, b uint64
	if lo < ro {
		a, b = lo, ro
	} else {
		a, b = ro, lo
	}

	// Szudzik 配对: b*b + a (a < b)
	pairID := (b*b + a) % 32768

	// pairID → /31 子网
	base := pairID * 2
	octet3 := (base >> 8) & 0xFF
	octet4 := base & 0xFF

	lowerIP := fmt.Sprintf("10.%d.%d.%d", tunnelIPPoolOct3, octet3, octet4)
	higherIP := fmt.Sprintf("10.%d.%d.%d", tunnelIPPoolOct3, octet3, octet4+1)
	subnet := fmt.Sprintf("10.%d.%d.%d/31", tunnelIPPoolOct3, octet3, octet4)

	if lo < ro {
		return lowerIP, higherIP, subnet
	}
	return higherIP, lowerIP, subnet
}

// ============================================================
// 隧道管理
// ============================================================

// 单调递增隧道编号, 防止同名复用导致 olsrd2 缓存旧 IP
var _tunnelSeq int = -1

func getNextTunnelName() string {
	if _tunnelSeq < 0 {
		// 首次调用: 从文件恢复上次编号 (防进程重启后冲突)
		data, _ := os.ReadFile("/tmp/gre-meshd-tun-seq")
		if len(data) > 0 {
			_tunnelSeq, _ = strconv.Atoi(strings.TrimSpace(string(data)))
		}
		// 确保不低于现有最大索引
		ok, out, _ := run(5*time.Second, "ip", "link", "show")
		if ok {
			maxIdx := -1
			re := regexp.MustCompile(tunnelPrefix + `(\d+)`)
			for _, m := range re.FindAllStringSubmatch(out, -1) {
				idx, _ := strconv.Atoi(m[1])
				if idx > maxIdx {
					maxIdx = idx
				}
			}
			if maxIdx >= _tunnelSeq {
				_tunnelSeq = maxIdx
			}
		}
	}
	_tunnelSeq++
	// 持久化
	os.WriteFile("/tmp/gre-meshd-tun-seq", []byte(strconv.Itoa(_tunnelSeq)), 0644)
	return fmt.Sprintf("%s%d", tunnelPrefix, _tunnelSeq)
}

func isBackboneIP(ip string) bool {
	addr, err := netip.ParseAddr(ip)
	return err == nil && wapiSubnet.Contains(addr)
}

func shouldSkipTunnel(localOriginator, peerOriginator, localPhysIP, peerPhysIP string, log *logger) bool {
	// The fixed topology has one L2A<->L2B native adjacency.  Identify it by
	// role rather than its transient DHCP/static endpoint addresses: after a
	// cold boot either side can acquire a different physical address, while
	// its stable OLSR originator remains the role's downlink gateway.
	if (topologyRole == "l2a" && peerOriginator == "10.0.1.1") ||
		(topologyRole == "l2b" && peerOriginator == "10.0.0.1") {
		log.info("SKIP %s: fixed L2 sibling adjacency remains native OLSRv2", peerOriginator)
		return true
	}

	localPhysAddr, localPhysErr := netip.ParseAddr(localPhysIP)
	peerPhysAddr, peerPhysErr := netip.ParseAddr(peerPhysIP)
	localOrigAddr, localOrigErr := netip.ParseAddr(localOriginator)
	peerOrigAddr, peerOrigErr := netip.ParseAddr(peerOriginator)

	// L2A and L2B share the physical backbone and remain direct NHDP
	// neighbors. Their originators are downlink addresses, unlike GW's
	// backbone originator, so only this sibling pair skips GRE.
	if localPhysErr == nil && peerPhysErr == nil && localOrigErr == nil && peerOrigErr == nil &&
		wapiSubnet.Contains(localPhysAddr) && wapiSubnet.Contains(peerPhysAddr) &&
		!wapiSubnet.Contains(localOrigAddr) && !wapiSubnet.Contains(peerOrigAddr) {
		log.info("SKIP %s: L2 sibling link %s <-> %s remains native OLSRv2",
			peerOriginator, localPhysIP, peerPhysIP)
		return true
	}
	return false
}

func createTunnel(pt *persistentTelnet, peerOriginator string, info neighborInfo, localOriginator string, log *logger) *tunnelInfo {
	iface := info.iface
	peerPhysIP := info.linkBindto

	// 1. 获取本地物理 IP — 必须与对端同子网 (直接 L2 邻居)
	// 找不到同子网 IP 说明对端不在本地广播域内, 是跨级节点,
	// 不应建 GRE 隧道 (隧道逐级两两建立, 不能跨级如 GW↔L3)
	localPhysIP := getLocalIPForPeer(peerPhysIP)
	if localPhysIP == "" {
		log.info("SKIP %s: peer %s not in any local subnet (cross-level)", peerOriginator, peerPhysIP)
		return nil
	}

	// 2. 黑名单检查
	if shouldSkipTunnel(localOriginator, peerOriginator, localPhysIP, peerPhysIP, log) {
		return nil
	}

	// 3. 计算 /31 隧道 IP
	localTunIP, peerTunIP, _ := getTunnelIPs(localOriginator, peerOriginator)

	// 4. 生成隧道名
	tunName := getNextTunnelName()

	log.info("NEW neighbor %s on %s -> creating %s (%s <-> %s)",
		peerOriginator, iface, tunName, localTunIP, peerTunIP)

	// 5. 固定 GRE endpoint 的物理路由, 防止 endpoint 被 OLSR 路由劫持
	ensureEndpointRoute(peerPhysIP, iface, log)
	cleanupLegacyOriginatorRoute(peerOriginator, peerPhysIP, iface, log)

	// 6. 创建 GRE 隧道
	ok, _, errOut := run(5*time.Second, "ip", "tunnel", "add", tunName, "mode", tunnelMode,
		"remote", peerPhysIP, "local", localPhysIP, "ttl", strconv.Itoa(tunnelTTL))
	if !ok {
		log.err("failed to create tunnel %s: %s", tunName, errOut)
		return nil
	}

	// 7. 启用隧道
	run(5*time.Second, "ip", "link", "set", tunName, "up")

	// 8. 分配 /31 IP
	ok, _, errOut = run(5*time.Second, "ip", "addr", "add", localTunIP+"/31", "dev", tunName)
	if !ok {
		log.err("failed to assign IP %s/31 to %s: %s", localTunIP, tunName, errOut)
		run(5*time.Second, "ip", "link", "del", tunName)
		return nil
	}

	// 9. 热添加到 NHDP (HTTP)
	out, err := telnetMgmt(pt, "/add_iface "+tunName)
	if err == nil && strings.Contains(out, "Added") {
		log.info("/add_iface %s: OK", tunName)
	} else {
		resp := out
		if err != nil {
			resp = err.Error()
		}
		log.warn("/add_iface %s: %s", tunName, resp)
	}

	return &tunnelInfo{
		name:           tunName,
		localTunIP:     localTunIP,
		peerTunIP:      peerTunIP,
		peerOriginator: peerOriginator,
		peerPhysicalIP: peerPhysIP,
		iface:          iface,
		missCount:      0,
	}
}

func removeTunnel(pt *persistentTelnet, tun *tunnelInfo, log *logger) {
	log.info("DEL neighbor %s gone -> removing %s", tun.peerOriginator, tun.name)

	// 1. 从 NHDP 热删除 (独立 TCP 连接)
	out, err := telnetMgmt(pt, "/del_iface "+tun.name)
	if err == nil && strings.Contains(strings.ToLower(out), "removed") {
		log.info("/del_iface %s: OK", tun.name)
	} else {
		resp := out
		if err != nil {
			resp = err.Error()
		}
		log.info("/del_iface %s: %s (continuing)", tun.name, resp)
	}

	// 2. 删除 GRE endpoint /32 路由, 并兼容清理旧版本错误的 originator pin
	deletePinnedRoute(tun.peerPhysicalIP, tun.iface)
	cleanupLegacyOriginatorRoute(tun.peerOriginator, tun.peerPhysicalIP, tun.iface, log)

	// 3. 删除隧道
	run(5*time.Second, "ip", "link", "del", tun.name)
}

// findTunnelByPhysicalIP 通过物理 IP 查找已知隧道
// 启动恢复的隧道可能用物理 IP 而非 originator 做 key
func findTunnelByPhysicalIP(tunnels map[string]*tunnelInfo, physIP, iface string) string {
	for k, t := range tunnels {
		if t.peerPhysicalIP == physIP {
			return k
		}
	}
	return ""
}

// ============================================================
// 启动恢复
// ============================================================

func findIfaceForIP(localIP string) string {
	ok, out, _ := run(5*time.Second, "ip", "-4", "addr", "show")
	if !ok {
		return ""
	}
	ifaceRe := regexp.MustCompile(`^\d+:\s+(\S+):`)
	for _, line := range strings.Split(out, "\n") {
		m := ifaceRe.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		iface := m[1]
		if iface == "lo" {
			continue
		}
		ok2, out2, _ := run(5*time.Second, "ip", "-4", "addr", "show", "dev", iface)
		if ok2 && strings.Contains(out2, localIP) {
			return iface
		}
	}
	return ""
}

func ensureEndpointRoute(peerPhysicalIP, devName string, log *logger) {
	if peerPhysicalIP == "" || devName == "" || devName == "unknown" || strings.Contains(peerPhysicalIP, ":") {
		return
	}

	ok, out, _ := run(5*time.Second, "ip", "route", "show", peerPhysicalIP+"/32")
	if ok && routeHasDirectDev(out, devName) {
		return
	}
	ok, _, _ = run(5*time.Second, "ip", "route", "replace", peerPhysicalIP+"/32", "dev", devName)
	if ok {
		log.info("ROUTE pin GRE endpoint %s/32 dev %s", peerPhysicalIP, devName)
	}
}

func cleanupLegacyOriginatorRoute(peerOriginator, peerPhysicalIP, devName string, log *logger) {
	if peerOriginator == "" || peerOriginator == peerPhysicalIP ||
		devName == "" || devName == "unknown" || strings.Contains(peerOriginator, ":") {
		return
	}

	ok, out, _ := run(5*time.Second, "ip", "route", "show", peerOriginator+"/32")
	if !ok || !routeHasDirectDev(out, devName) {
		return
	}
	if deletePinnedRoute(peerOriginator, devName) {
		log.info("ROUTE removed legacy originator pin %s/32 dev %s", peerOriginator, devName)
	}
}

func deletePinnedRoute(ip, devName string) bool {
	if ip == "" || devName == "" || devName == "unknown" || strings.Contains(ip, ":") {
		return false
	}
	ok, _, _ := run(5*time.Second, "ip", "route", "del", ip+"/32", "dev", devName)
	return ok
}

func routeHasDirectDev(routeOutput, devName string) bool {
	for _, line := range strings.Split(routeOutput, "\n") {
		fields := strings.Fields(line)
		direct := true
		for i := 0; i+1 < len(fields); i++ {
			if fields[i] == "via" {
				direct = false
			}
			if fields[i] == "dev" && fields[i+1] == devName {
				return direct
			}
		}
	}
	return false
}

func scanExistingTunnels(localOriginator string, log *logger) map[string]*tunnelInfo {
	recovered := make(map[string]*tunnelInfo)

	ok, out, _ := run(5*time.Second, "ip", "tunnel", "show")
	if !ok {
		return recovered
	}

	// 解析每个 GRE 隧道
	tunRe := regexp.MustCompile(`(?m)^` + tunnelPrefix + `(\d+):.*?remote\s+([0-9.]+).*?local\s+([0-9.]+)`)
	for _, m := range tunRe.FindAllStringSubmatch(out, -1) {
		tunName := tunnelPrefix + m[1]
		remoteIP := m[2]
		localPhysIP := m[3] // 本机物理 IP, 用于反查接口

		// 获取隧道上的 IP
		okIP, ipOut, _ := run(5*time.Second, "ip", "-4", "addr", "show", "dev", tunName)
		if !okIP {
			continue
		}
		ipMatch := regexp.MustCompile(`inet\s+(\d+\.\d+\.\d+\.\d+)/(\d+)`).FindStringSubmatch(ipOut)
		if ipMatch == nil {
			continue
		}
		tunIP := ipMatch[1]

		// 从 /32 路由反查 peer_originator (匹配任意 IPv4 /32 路由)
		var peerOriginator string
		okRt, rtOut, _ := run(5*time.Second, "ip", "route", "show", "dev", tunName)
		if okRt {
			routeRe := regexp.MustCompile(`(?m)^(\d+\.\d+\.\d+\.\d+)\s+`)
			for _, rm := range routeRe.FindAllStringSubmatch(rtOut, -1) {
				candidate := rm[1]
				if candidate != localOriginator && !strings.HasPrefix(candidate, "10.254.") {
					peerOriginator = candidate
					break
				}
			}
		}
		// 回退: 用隧道 remote IP (物理口地址)
		if peerOriginator == "" {
			log.warn("tunnel %s has no /32 route, using remote %s as fallback", tunName, remoteIP)
			peerOriginator = remoteIP
		}

		// 确定对端的隧道 IP (/31 中不是本机的那一个)
		lastOctet, _ := strconv.Atoi(tunIP[strings.LastIndex(tunIP, ".")+1:])
		prefix := tunIP[:strings.LastIndex(tunIP, ".")]
		var peerTunIP string
		if lastOctet%2 == 0 {
			peerTunIP = fmt.Sprintf("%s.%d", prefix, lastOctet+1)
		} else {
			peerTunIP = fmt.Sprintf("%s.%d", prefix, lastOctet-1)
		}

		iface := findIfaceForIP(localPhysIP) // 用本机物理 IP 反查接口 (非隧道 IP)

		recovered[peerOriginator] = &tunnelInfo{
			name:           tunName,
			localTunIP:     tunIP,
			peerTunIP:      peerTunIP,
			peerOriginator: peerOriginator,
			peerPhysicalIP: remoteIP,
			iface:          "",
			missCount:      -missCountLimit * 2, // 恢复的隧道给 2 倍缓冲, 等 NHDP 收敛
		}
		if iface != "" {
			recovered[peerOriginator].iface = iface
		} else {
			recovered[peerOriginator].iface = "unknown"
		}

		// 补加 GRE endpoint 的物理 /32 路由
		ensureEndpointRoute(remoteIP, iface, log)

		log.info("recovered tunnel: %s -> %s (%s)", tunName, peerOriginator, tunIP)
	}
	return recovered
}

func registerRecoveredTunnels(pt *persistentTelnet, tunnels map[string]*tunnelInfo, log *logger) {
	for _, tun := range tunnels {
		if tun == nil || tun.name == "" {
			continue
		}

		out, err := telnetMgmt(pt, "/add_iface "+tun.name)
		if err == nil && strings.Contains(out, "Added") {
			log.info("/add_iface %s: OK (startup recovery)", tun.name)
			continue
		}

		resp := out
		if err != nil {
			resp = err.Error()
		}
		log.warn("/add_iface %s during startup recovery: %s", tun.name, resp)
	}
}

func olsrd2PID() string {
	ok, out, _ := run(3*time.Second, "pidof", "olsrd2")
	if !ok {
		return ""
	}
	return firstPID(out)
}

func firstPID(pidofOutput string) string {
	fields := strings.Fields(pidofOutput)
	if len(fields) == 0 {
		return ""
	}
	return fields[0]
}

// ============================================================
// TCP 拥塞控制
// ============================================================

func setupTCPCC(log *logger) {
	run(5*time.Second, "sysctl", "-w", "net.core.default_qdisc=fq")
	ok, _, _ := run(5*time.Second, "sysctl", "-w", "net.ipv4.tcp_congestion_control=bbr")
	if ok {
		log.info("TCP CC: BBR + fq")
	} else {
		run(5*time.Second, "sysctl", "-w", "net.ipv4.tcp_congestion_control=cubic")
		log.info("TCP CC: CUBIC (BBR not available)")
	}
}

// ============================================================
// 下行口配置
// ============================================================

func prefixToNetmask(prefixLen int) string {
	if prefixLen > 32 || prefixLen < 0 {
		return "0.0.0.0"
	}
	var mask uint32 = ^uint32(0) << (32 - prefixLen)
	return fmt.Sprintf("%d.%d.%d.%d", byte(mask>>24), byte(mask>>16), byte(mask>>8), byte(mask))
}

func persistIfaceStanza(iface, ip string, prefix int, log *logger) {
	// 只做运行时配置, 不写 /etc/network/interfaces (文件易被反复写入损坏)
	ok, out, _ := run(5*time.Second, "ip", "-4", "addr", "show", "dev", iface)
	if ok && strings.Contains(out, ip+"/"+strconv.Itoa(prefix)) {
		return
	}
	// 添加 IP (dhcpcd 或其他服务可共存)
	run(5*time.Second, "ip", "addr", "add", fmt.Sprintf("%s/%d", ip, prefix), "dev", iface)
	log.info("configured %s with %s/%d", iface, ip, prefix)
}

func setupDownlink(log *logger) {
	// 0. 删除 dummy0 (黑洞接口, 会生成错误的默认路由)
	run(5*time.Second, "ip", "link", "del", "dummy0")

	data, err := os.ReadFile(downlinkConf)
	if err != nil {
		return // 无配置文件则跳过
	}

	line := strings.TrimSpace(string(data))
	re := regexp.MustCompile(`^(\S+)=(\d+\.\d+\.\d+\.\d+)/(\d+)$`)
	m := re.FindStringSubmatch(line)
	if m == nil {
		log.warn("invalid downlink config: %s", line)
		return
	}

	iface := m[1]
	ip := m[2]
	prefix, _ := strconv.Atoi(m[3])

	log.info("setting up downlink: %s %s/%d", iface, ip, prefix)

	// 1. 配置 IP
	ok, out, _ := run(5*time.Second, "ip", "-4", "addr", "show", "dev", iface)
	if ok && strings.Contains(out, ip+"/"+strconv.Itoa(prefix)) {
		log.info("downlink %s already configured, skip", iface)
	} else {
		// 清除旧的非 link-local 地址
		if ok {
			oldRe := regexp.MustCompile(`inet\s+(\d+\.\d+\.\d+\.\d+/\d+)`)
			for _, oldMatch := range oldRe.FindAllStringSubmatch(out, -1) {
				oldIP := oldMatch[1]
				if !strings.HasPrefix(oldIP, "169.254.") {
					run(5*time.Second, "ip", "addr", "del", oldIP, "dev", iface)
				}
			}
		}
		ok, _, errOut := run(5*time.Second, "ip", "addr", "add", fmt.Sprintf("%s/%d", ip, prefix), "dev", iface)
		if !ok {
			log.err("failed to set %s IP: %s", iface, errOut)
			return
		}
		persistIfaceStanza(iface, ip, prefix, log)
	}

	// 2. 删除 169.254 link-local 地址
	ok, out, _ = run(5*time.Second, "ip", "-4", "addr", "show", "dev", iface)
	if ok {
		llRe := regexp.MustCompile(`inet\s+(169\.254\.\d+\.\d+)/\d+`)
		for _, llMatch := range llRe.FindAllStringSubmatch(out, -1) {
			run(5*time.Second, "ip", "addr", "del", llMatch[1]+"/16", "dev", iface)
			log.info("removed link-local %s from %s", llMatch[1], iface)
		}
	}

	// 3. 确保 dnsmasq 运行
	ensureDnsmasqRunning(log)

	// 4. 在 dhcpcd.conf 中 deny downlink 接口, 防止 IPv4LL
	denyRule := fmt.Sprintf("denyinterfaces %s", iface)
	ok, out, _ = runSh(5*time.Second, "cat /etc/dhcpcd.conf 2>/dev/null")
	if ok && !strings.Contains(out, denyRule) {
		runSh(5*time.Second, "echo '"+denyRule+"' >> /etc/dhcpcd.conf")
		runSh(5*time.Second, "killall dhcpcd 2>/dev/null; dhcpcd")
		log.info("dhcpcd: added %s, restarted", denyRule)
	}
}

// ============================================================
// dhcpcd.conf 修复
// ============================================================

func fixDhcpcdConfig(log *logger) {
	if topologyRole != "legacy" && topologyRole != "l3" {
		return
	}

	conf := "/etc/dhcpcd.conf"
	content, err := os.ReadFile(conf)
	if err != nil {
		return
	}

	needRestart := false
	contentStr := string(content)

	// 添加 noipv4ll (抑制 dhcpcd 自身的 IPv4LL)
	if !strings.Contains(contentStr, "noipv4ll") {
		contentStr += "\nnoipv4ll\n"
		log.info("dhcpcd.conf: added noipv4ll")
		needRestart = true
	}

	if needRestart {
		if err := os.WriteFile(conf, []byte(contentStr), 0644); err != nil {
			log.warn("failed to write %s", conf)
		}
	}

	// 清理 169.254 地址
	ok, out, _ := run(5*time.Second, "ip", "-4", "addr", "show")
	hasLinkLocal := false
	if ok {
		var currentIface string
		for _, line := range strings.Split(out, "\n") {
			if m := regexp.MustCompile(`^\d+:\s+(\S+):`).FindStringSubmatch(line); m != nil {
				currentIface = m[1]
				continue
			}
			if m := regexp.MustCompile(`inet\s+(169\.254\.\d+\.\d+)`).FindStringSubmatch(line); m != nil && currentIface != "" {
				run(5*time.Second, "ip", "addr", "del", m[1]+"/16", "dev", currentIface)
				hasLinkLocal = true
			}
		}
	}

	if needRestart || hasLinkLocal {
		runSh(5*time.Second, "killall dhcpcd 2>/dev/null; sleep 1; rm -f /var/lib/dhcpcd/*.lease; dhcpcd")
		log.info("dhcpcd restarted")
	}
}

// ============================================================
// 主循环
// ============================================================

func cleanupAll(pt *persistentTelnet, tunnels map[string]*tunnelInfo, log *logger) {
	for originator, tun := range tunnels {
		removeTunnel(pt, tun, log)
		delete(tunnels, originator)
	}
}

func mainLoop(log *logger) {
	// === 初始化 ===
	localOriginator := getLocalOriginator(log)
	if localOriginator == "" {
		log.err("cannot determine local originator, exiting")
		os.Exit(1)
	}
	log.info("gre-meshd starting, local originator: %s", localOriginator)

	// 配置 TCP CC
	setupTCPCC(log)

	// 修复 dhcpcd.conf
	fixDhcpcdConfig(log)

	// 配置下行口
	setupDownlink(log)

	// 启动恢复 (不在此阶段 add_iface, 避免与主循环 createTunnel 重复调用
	// 导致 olsrd2 接口 refcount>1, del_iface 删不干净, 残留旧 IP 配置)
	knownTunnels := scanExistingTunnels(localOriginator, log)
	log.info("startup recovery: %d tunnel(s) found", len(knownTunnels))
	fixedRoute := fixedRouteState{}

	// 持久 telnet 连接 (复用, 避免会话耗尽+JSON解析问题)
	pt := newPersistentTelnet(log)
	defer pt.close()
	registerRecoveredTunnels(pt, knownTunnels, log)
	lastOlsrd2PID := olsrd2PID()

	selfHealer := newLinkSelfHealer()

	// 默认路由规则清理过的邻居不再重建隧道
	blockedOriginators := make(map[string]bool)
	var _cachedUplinkGWs map[string]string

	// 信号处理
	done := make(chan struct{})
	go func() {
		sigCh := make(chan os.Signal, 1)
		signal.Notify(sigCh, syscall.SIGTERM, syscall.SIGINT)
		sig := <-sigCh
		log.info("received signal %v, shutting down...", sig)
		close(done)
	}()

	// === 主循环 ===
	pollCount := 0
	for {
		select {
		case <-done:
			goto cleanup
		default:
		}

		// 周期性复检 originator (每 10 个周期 ≈ 20s)
		if pollCount%10 == 0 {
			olsrv2Originator := getOriginatorFromOlsrv2(log)
			if olsrv2Originator != "" && olsrv2Originator != localOriginator {
				log.info("originator corrected: %s -> %s", localOriginator, olsrv2Originator)
				localOriginator = olsrv2Originator
				writeOriginatorCache(localOriginator)
			}
		}

		// OLSRd2 does not preserve dynamically added GRE interfaces across a
		// restart. Re-register each known tunnel exactly once for every new
		// OLSRd2 process; repeatedly issuing /add_iface to a live process can
		// otherwise leave an extra reference behind.
		if pollCount%5 == 0 {
			if pid := olsrd2PID(); pid != "" && pid != lastOlsrd2PID {
				if lastOlsrd2PID == "" {
					log.info("olsrd2 became available (PID %s), registering recovered GRE interfaces", pid)
				} else {
					log.info("olsrd2 restarted (PID %s -> %s), registering recovered GRE interfaces", lastOlsrd2PID, pid)
				}
				pt.close()
				registerRecoveredTunnels(pt, knownTunnels, log)
				lastOlsrd2PID = pid
			}
		}

		nhdpData, err := queryAndCacheNhdpJSON(log, pt)
		if err != nil || nhdpData == nil {
			goto sleep
		}
		writeRouteCache()

		{
			active := filterNeighbors(nhdpData)

			// 上联口只建到上级网关的隧道 (同级/冗余邻居不建)
			// 每 5 轮(10s)重新推导网关, 从接口子网计算不受路由波动干扰
			if pollCount%5 == 0 {
				_cachedUplinkGWs = getUplinkGateways(log)
				// Keep STA gateway endpoints on their physical interface before
				// NHDP can establish the GRE. This prevents an already-active
				// branch from routing the other branch's HELLO replies away.
				for iface, gateway := range _cachedUplinkGWs {
					ensureEndpointRoute(gateway, iface, log)
				}
				// A tunnel can be removed while a peer is rebooting or its DHCP
				// address is changing.  Retry it after a bounded cooldown.  GW and
				// L2A have no DHCP uplink gateways, so tying this reset to
				// _cachedUplinkGWs made their missing tunnels permanent.
				clearBlockedOriginators(blockedOriginators)
			}
			uplinkGWs := _cachedUplinkGWs

			selfHealer.check(active, uplinkGWs, log)

			// 处理新增/已有邻居
			for originator, info := range active {
				if tun, exists := knownTunnels[originator]; exists {
					// 清理上联口非网关隧道: 每个 uplink 口只保留到该口网关的隧道
					if expectedGW, ok := uplinkGWs[tun.iface]; ok && tun.peerPhysicalIP != expectedGW {
						log.info("REMOVE %s: tunnel %s on uplink %s not gateway %s",
							originator, tun.name, tun.iface, expectedGW)
						removeTunnel(pt, tun, log)
						delete(knownTunnels, originator)
						blockedOriginators[originator] = true
						continue
					}
					// 已有隧道: 重置丢失计数, 检查 IP 变化
					tun.missCount = 0

					// 重新验证邻接关系 (稳定化: 连续 missCountLimit 次才删)
					if getLocalIPForPeer(info.linkBindto) == "" {
						if tun.changedCount == 0 {
							tun.changedIP = info.linkBindto
						}
						tun.changedCount++
						if tun.changedCount >= missCountLimit {
							log.info("REMOVE %s: peer %s not in local subnet after %d polls (cross-level)",
								originator, info.linkBindto, tun.changedCount)
							removeTunnel(pt, tun, log)
							delete(knownTunnels, originator)
							blockedOriginators[originator] = true
						}
						continue
					}
					ensureEndpointRoute(tun.peerPhysicalIP, tun.iface, log)
					cleanupLegacyOriginatorRoute(originator, tun.peerPhysicalIP, tun.iface, log)

					// IP 变化稳定化: 独立低阈值(3次=6s), 避免隧道长时间用旧 IP
					if tun.peerPhysicalIP != info.linkBindto {
						if tun.changedIP != info.linkBindto {
							tun.changedIP = info.linkBindto
							tun.changedCount = 0
						}
						tun.changedCount++
						if tun.changedCount >= 3 {
							log.info("peer %s IP changed: %s -> %s (confirmed after %d polls)",
								originator, tun.peerPhysicalIP, info.linkBindto, tun.changedCount)
							removeTunnel(pt, tun, log)
							delete(knownTunnels, originator)
							blockedOriginators[originator] = true
							newTun := createTunnel(pt, originator, info, localOriginator, log)
							if newTun != nil {
								knownTunnels[originator] = newTun
							}
						}
					} else {
						tun.changedCount = 0
					}
				} else if matched := findTunnelByPhysicalIP(knownTunnels, info.linkBindto, info.iface); matched != "" {
					// 恢复的隧道用物理 IP 做 key, 重映射为 originator
					tun := knownTunnels[matched]
					tun.missCount = 0
					tun.changedCount = 0
					delete(knownTunnels, matched)
					tun.peerOriginator = originator
					tun.peerPhysicalIP = info.linkBindto
					tun.iface = info.iface
					knownTunnels[originator] = tun
					ensureEndpointRoute(tun.peerPhysicalIP, tun.iface, log)
					cleanupLegacyOriginatorRoute(originator, tun.peerPhysicalIP, tun.iface, log)
					log.info("REMAP %s: tunnel %s key %s -> %s", info.linkBindto, tun.name, matched, originator)
					// 恢复的隧道可能不在 olsrd2 中 (olsrd2 也重启了)
					out, err := telnetMgmt(pt, "/add_iface "+tun.name)
					if err == nil && strings.Contains(out, "Added") {
						log.info("/add_iface %s: OK (remap)", tun.name)
					}
				} else {
					// 新邻居: 上联口只建到该口网关的隧道 (过滤同级冗余邻居)
					if blockedOriginators[originator] {
						continue
					}
					if expectedGW, ok := uplinkGWs[info.iface]; ok && info.linkBindto != expectedGW {
						continue
					}
					newTun := createTunnel(pt, originator, info, localOriginator, log)
					if newTun != nil {
						knownTunnels[originator] = newTun
					}
				}
			}

			// 处理丢失邻居
			for originator, tun := range knownTunnels {
				if _, exists := active[originator]; !exists {
					tun.missCount++
					if tun.missCount >= missCountLimit {
						removeTunnel(pt, tun, log)
						delete(knownTunnels, originator)
						blockedOriginators[originator] = true
					}
				}
			}

			syncFixedRoute(active, knownTunnels, &fixedRoute, log)
		}

	sleep:
		// 等待下一轮 (可中断)
		for i := 0; i < int(pollInterval*10); i++ {
			select {
			case <-done:
				goto cleanup
			default:
				time.Sleep(100 * time.Millisecond)
			}
		}
		pollCount++
	}

cleanup:
	log.info("cleaning up %d tunnel(s)...", len(knownTunnels))
	cleanupAll(pt, knownTunnels, log)
	log.info("gre-meshd stopped")
}

// ============================================================
// --once 单次运行
// ============================================================

func runOnce(log *logger) {
	localOriginator := getLocalOriginator(log)
	if localOriginator == "" {
		fmt.Fprintln(os.Stderr, "ERROR: cannot determine local originator")
		os.Exit(1)
	}

	nhdpData, err := queryNhdpJSON(log)
	if err != nil || nhdpData == nil {
		fmt.Fprintln(os.Stderr, "NHDP not available")
		os.Exit(1)
	}

	active := filterNeighbors(nhdpData)
	fmt.Printf("Active symmetric neighbors: %d\n", len(active))
	for originator, info := range active {
		fmt.Printf("  %s on %s (%s)\n", originator, info.iface, info.linkBindto)
		localTun, peerTun, _ := getTunnelIPs(localOriginator, originator)
		fmt.Printf("    tunnel IP: %s/31 <-> %s\n", localTun, peerTun)
	}
}

// ============================================================
// CLI
// ============================================================

func main() {
	showVersion := flag.Bool("v", false, "输出版本号后退出")
	debug := flag.Bool("debug", false, "同时输出日志到 stderr")
	once := flag.Bool("once", false, "单次运行打印邻居信息后退出")
	backboneCIDR := flag.String("backbone-subnet", "192.168.10.0/24", "GW/L2 backbone CIDR")
	role := flag.String("topology-role", "legacy", "topology role: gw, l2a, l2b, l3")
	flag.Parse()

	parsedBackbone, err := netip.ParsePrefix(*backboneCIDR)
	if err != nil || !parsedBackbone.Addr().Is4() {
		fmt.Fprintf(os.Stderr, "ERROR: invalid --backbone-subnet %q\n", *backboneCIDR)
		os.Exit(2)
	}
	wapiSubnet = parsedBackbone
	topologyRole = strings.ToLower(strings.TrimSpace(*role))
	switch topologyRole {
	case "legacy", "gw", "l2a", "l2b", "l3":
	default:
		fmt.Fprintf(os.Stderr, "ERROR: invalid --topology-role %q\n", *role)
		os.Exit(2)
	}

	if *showVersion {
		fmt.Println(version)
		os.Exit(0)
	}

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
