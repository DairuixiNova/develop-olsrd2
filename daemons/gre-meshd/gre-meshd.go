// gre-meshd — GRE 隧道自动管理守护进程
//
// 通过持久 TCP 连接轮询 olsrd2 NHDP JSON API, 自动创建/删除 GRE 隧道。
// 隧道 IP 使用 /31 子网, 基于 originator IP 确定性分配 (Szudzik 配对)。
//
// 依赖: olsrd2 telnet server (127.0.0.1:2009), ip 命令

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
	pollInterval     = 2                // 轮询间隔 (秒)
	missCountLimit   = 3                // 连续丢失次数阈值 (3次×2s=6s)
	telnetHost       = "127.0.0.1"
	telnetPort       = 2009
	telnetTimeout    = 6 * time.Second
	tunnelPrefix     = "tgre"           // 隧道名前缀
	tunnelMode       = "gre"            // 隧道类型
	tunnelTTL        = 64
	tunnelIPPoolOct3 = 254              // 隧道 IP 使用 10.254.x.x
	originatorPrefix = "10.255."        // 节点 originator 前缀
	downlinkConf     = "/etc/gre-meshd-downlink"
)

var wapiSubnet = netip.MustParsePrefix("192.168.10.0/24") // WAPI AP 骨干网

// ============================================================
// 日志
// ============================================================

type logger struct {
	writer *syslog.Writer
	debug  bool
}

func newLogger(debug bool) (*logger, error) {
	w, err := syslog.New(syslog.LOG_INFO|syslog.LOG_DAEMON, "gre-meshd")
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
		fmt.Fprintf(os.Stderr, "INFO: %s\n", msg)
	}
}

func (l *logger) warn(format string, args ...interface{}) {
	msg := fmt.Sprintf(format, args...)
	if l.writer != nil {
		l.writer.Warning(msg)
	}
	if l.debug {
		fmt.Fprintf(os.Stderr, "WARN: %s\n", msg)
	}
}

func (l *logger) err(format string, args ...interface{}) {
	msg := fmt.Sprintf(format, args...)
	if l.writer != nil {
		l.writer.Err(msg)
	}
	if l.debug {
		fmt.Fprintf(os.Stderr, "ERROR: %s\n", msg)
	}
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
	// 排空欢迎横幅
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

// ensureConn 确保连接可用 (olsrd2 telnet 每条命令后关闭连接, 必须每次重连)
func (tc *telnetClient) ensureConn() error {
	if tc.conn != nil {
		tc.conn.Close()
		tc.conn = nil
	}
	return tc.dial()
}

// sendCommand 发送命令并读取响应, 用于 JSON 输出命令
// 通过括号平衡检测 JSON 完整性, 读到完整 JSON 后立即返回
func (tc *telnetClient) sendCommand(cmd string) (string, error) {
	tc.mu.Lock()
	defer tc.mu.Unlock()

	if err := tc.ensureConn(); err != nil {
		return "", err
	}

	// 排空残留数据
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
			// 从第一个 { 开始计数括号平衡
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
				break // JSON 完整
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

// sendCommandOnce 用独立 TCP 连接发送单条命令, 避免与持久 JSON 连接竞争
// 用于 /add_iface /del_iface 等低频管理命令
func (tc *telnetClient) sendCommandOnce(cmd string) (string, error) {
	conn, err := net.DialTimeout("tcp", tc.addr, 5*time.Second)
	if err != nil {
		return "", err
	}
	defer conn.Close()

	// 排空欢迎横幅
	conn.SetReadDeadline(time.Now().Add(200 * time.Millisecond))
	io.Copy(io.Discard, conn)

	// 写命令
	conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
	if _, err := fmt.Fprintf(conn, "%s\n", cmd); err != nil {
		return "", err
	}

	// 逐行读取, 检测到响应关键词后返回
	overallDeadline := time.Now().Add(5 * time.Second)
	var buf bytes.Buffer
	tmp := make([]byte, 4096)
	for {
		conn.SetReadDeadline(time.Now().Add(500 * time.Millisecond))
		n, err := conn.Read(tmp)
		if n > 0 {
			buf.Write(tmp[:n])
			body := string(buf.Bytes())
			if strings.Contains(body, "Added") ||
				strings.Contains(body, "Failed") ||
				strings.Contains(body, "removed") ||
				strings.Contains(body, "not found") ||
				strings.Contains(body, "Usage:") {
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
			break
		}
	}
	return buf.String(), nil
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

func getLocalOriginator(tc *telnetClient, log *logger) string {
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
	originator := getOriginatorFromOlsrv2(tc, log)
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

func getOriginatorFromOlsrv2(tc *telnetClient, log *logger) string {
	out, err := tc.sendCommand("/olsrv2info json originator")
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
// 邻居过滤
// ============================================================

type neighborInfo struct {
	iface      string
	linkBindto string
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

		// 如果链路地址是 link-local, 改用 originator 作为隧道目标
		if strings.HasPrefix(bindto, "169.254.") {
			bindto = originator
		}

		// 同一 originator 可能出现在多个接口, 只保留第一个
		if _, exists := active[originator]; !exists {
			active[originator] = neighborInfo{
				iface:      iface,
				linkBindto: bindto,
			}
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
		if strings.HasPrefix(ipStr, "192.168.10.") {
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

func getLocalIPForIface(ifname string) string {
	ok, out, _ := run(5*time.Second, "ip", "-4", "addr", "show", "dev", ifname)
	if !ok {
		return ""
	}

	re := regexp.MustCompile(`inet\s+(\d+\.\d+\.\d+\.\d+)`)
	ips := re.FindAllStringSubmatch(out, -1)

	// 优先级 1: 192.168.10.x (WAPI)
	for _, m := range ips {
		ip := m[1]
		if strings.HasPrefix(ip, "192.168.10.") {
			return ip
		}
	}
	// 优先级 2: 10.x.x.x (下行/上行子网)
	for _, m := range ips {
		ip := m[1]
		if strings.HasPrefix(ip, "10.") && !strings.HasPrefix(ip, "169.254.") {
			return ip
		}
	}
	// 优先级 3: 任意非 link-local
	for _, m := range ips {
		ip := m[1]
		if !strings.HasPrefix(ip, "169.254.") {
			return ip
		}
	}
	return ""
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

func getNextTunnelName() string {
	maxIdx := -1
	ok, out, _ := run(5*time.Second, "ip", "link", "show")
	if ok {
		re := regexp.MustCompile(tunnelPrefix + `(\d+)`)
		for _, m := range re.FindAllStringSubmatch(out, -1) {
			idx, _ := strconv.Atoi(m[1])
			if idx > maxIdx {
				maxIdx = idx
			}
		}
	}
	return fmt.Sprintf("%s%d", tunnelPrefix, maxIdx+1)
}

func shouldSkipTunnel(localPhysIP, peerPhysIP string, log *logger) bool {
	// 不再跳过任何隧道: WAPI AP 做 L3 过滤仅转发 192.168.10.x,
	// 跨子网必须走 GRE 隧道, 始终建隧道。
	_ = localPhysIP
	_ = peerPhysIP
	return false
}

func createTunnel(peerOriginator string, info neighborInfo, localOriginator string, tc *telnetClient, log *logger) *tunnelInfo {
	iface := info.iface
	peerPhysIP := info.linkBindto

	// 1. 获取本地物理 IP
	localPhysIP := getLocalIPForPeer(peerPhysIP)
	if localPhysIP == "" {
		// 找不到同子网 IP, 回退到 NHDP 发现的接口 IP
		localPhysIP = getLocalIPForIface(iface)
	}
	if localPhysIP == "" {
		log.warn("cannot get local IP on %s for %s", iface, peerOriginator)
		return nil
	}

	// 2. 黑名单检查
	if shouldSkipTunnel(localPhysIP, peerPhysIP, log) {
		return nil
	}

	// 3. 计算 /31 隧道 IP
	localTunIP, peerTunIP, _ := getTunnelIPs(localOriginator, peerOriginator)

	// 4. 生成隧道名
	tunName := getNextTunnelName()

	log.info("NEW neighbor %s on %s -> creating %s (%s <-> %s)",
		peerOriginator, iface, tunName, localTunIP, peerTunIP)

	// 5. 创建 GRE 隧道
	ok, _, errOut := run(5*time.Second, "ip", "tunnel", "add", tunName, "mode", tunnelMode,
		"remote", peerPhysIP, "local", localPhysIP, "ttl", strconv.Itoa(tunnelTTL))
	if !ok {
		log.err("failed to create tunnel %s: %s", tunName, errOut)
		return nil
	}

	// 6. 启用隧道
	run(5*time.Second, "ip", "link", "set", tunName, "up")

	// 7. 分配 /31 IP
	ok, _, errOut = run(5*time.Second, "ip", "addr", "add", localTunIP+"/31", "dev", tunName)
	if !ok {
		log.err("failed to assign IP %s/31 to %s: %s", localTunIP, tunName, errOut)
		run(5*time.Second, "ip", "link", "del", tunName)
		return nil
	}

	// 8. 热添加到 NHDP (独立 TCP 连接, 避免与 JSON 查询竞争)
	out, err := tc.sendCommandOnce("/add_iface " + tunName)
	if err == nil && strings.Contains(out, "Added") {
		log.info("/add_iface %s: OK", tunName)
	} else {
		resp := out
		if err != nil {
			resp = err.Error()
		}
		log.warn("/add_iface %s: %s", tunName, resp)
	}

	// 9. 添加 /32 路由 (防 OLSR 劫持)
	run(5*time.Second, "ip", "route", "add", peerOriginator+"/32", "dev", iface)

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

func removeTunnel(tun *tunnelInfo, tc *telnetClient, log *logger) {
	log.info("DEL neighbor %s gone -> removing %s", tun.peerOriginator, tun.name)

	// 1. 从 NHDP 热删除 (独立 TCP 连接)
	out, err := tc.sendCommandOnce("/del_iface " + tun.name)
	if err == nil && strings.Contains(strings.ToLower(out), "removed") {
		log.info("/del_iface %s: OK", tun.name)
	} else {
		resp := out
		if err != nil {
			resp = err.Error()
		}
		log.info("/del_iface %s: %s (continuing)", tun.name, resp)
	}

	// 2. 删除 /32 路由
	run(5*time.Second, "ip", "route", "del", tun.peerOriginator+"/32", "dev", tun.iface)

	// 3. 删除隧道
	run(5*time.Second, "ip", "link", "del", tun.name)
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

func ensureRoute(peerOriginator, devName string, log *logger) {
	ok, out, _ := run(5*time.Second, "ip", "route", "show", peerOriginator+"/32")
	if ok && out != "" {
		return
	}
	ok, _, _ = run(5*time.Second, "ip", "route", "add", peerOriginator+"/32", "dev", devName)
	if ok {
		log.info("ROUTE add %s/32 dev %s", peerOriginator, devName)
	}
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
		localIP := m[3]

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

		iface := findIfaceForIP(localIP)

		recovered[peerOriginator] = &tunnelInfo{
			name:           tunName,
			localTunIP:     tunIP,
			peerTunIP:      peerTunIP,
			peerOriginator: peerOriginator,
			peerPhysicalIP: remoteIP,
			iface:          "",
			missCount:      0,
		}
		if iface != "" {
			recovered[peerOriginator].iface = iface
		} else {
			recovered[peerOriginator].iface = "unknown"
		}

		// 补加缺失的 /32 路由
		ensureRoute(peerOriginator, map[bool]string{true: iface, false: tunName}[iface != ""], log)

		log.info("recovered tunnel: %s -> %s (%s)", tunName, peerOriginator, tunIP)
	}
	return recovered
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
	content, err := os.ReadFile("/etc/network/interfaces")
	if err != nil {
		content = []byte{}
	}

	if strings.Contains(string(content), "iface "+iface+" inet static") {
		log.info("%s already in /etc/network/interfaces, skip", iface)
		return
	}

	mask := prefixToNetmask(prefix)
	stanza := fmt.Sprintf("\n\nauto %s\niface %s inet static\n    address %s\n    netmask %s\n", iface, iface, ip, mask)

	f, err := os.OpenFile("/etc/network/interfaces", os.O_APPEND|os.O_WRONLY|os.O_CREATE, 0644)
	if err != nil {
		log.warn("write /etc/network/interfaces failed: %v", err)
		return
	}
	defer f.Close()
	f.WriteString(stanza)
	log.info("persisted %s to /etc/network/interfaces", iface)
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
	ok, out, _ = runSh(5*time.Second, "pgrep -x dnsmasq")
	if ok && strings.TrimSpace(out) != "" {
		log.info("dnsmasq already running")
	} else {
		ok, _, _ = runSh(5*time.Second, "systemctl start dnsmasq 2>/dev/null || dnsmasq")
		if ok {
			log.info("dnsmasq started")
		} else {
			log.warn("dnsmasq start failed")
		}
	}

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

func cleanupAll(tunnels map[string]*tunnelInfo, tc *telnetClient, log *logger) {
	for originator, tun := range tunnels {
		removeTunnel(tun, tc, log)
		delete(tunnels, originator)
	}
}

func mainLoop(tc *telnetClient, log *logger) {
	// === 初始化 ===
	localOriginator := getLocalOriginator(tc, log)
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

	// 启动恢复
	knownTunnels := scanExistingTunnels(localOriginator, log)
	log.info("startup recovery: %d tunnel(s) found", len(knownTunnels))

	// 恢复的隧道也要加到 olsrd2
	for _, tun := range knownTunnels {
		out, err := tc.sendCommandOnce("/add_iface " + tun.name)
		if err == nil {
			log.info("/add_iface %s: %s", tun.name, strings.TrimSpace(out))
		}
	}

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
			olsrv2Originator := getOriginatorFromOlsrv2(tc, log)
			if olsrv2Originator != "" && olsrv2Originator != localOriginator {
				log.info("originator corrected: %s -> %s", localOriginator, olsrv2Originator)
				localOriginator = olsrv2Originator
				writeOriginatorCache(localOriginator)
			}
		}

		nhdpData, err := queryNhdpJSON(tc, log)
		if err != nil || nhdpData == nil {
			goto sleep
		}

		{
			active := filterNeighbors(nhdpData)

			// 处理新增/已有邻居
			for originator, info := range active {
				if tun, exists := knownTunnels[originator]; exists {
					// 已有隧道: 重置丢失计数, 检查 IP 变化
					tun.missCount = 0
					if tun.peerPhysicalIP != info.linkBindto {
						log.info("peer %s IP changed: %s -> %s",
							originator, tun.peerPhysicalIP, info.linkBindto)
						removeTunnel(tun, tc, log)
						delete(knownTunnels, originator)
						newTun := createTunnel(originator, info, localOriginator, tc, log)
						if newTun != nil {
							knownTunnels[originator] = newTun
						}
					}
				} else {
					// 新邻居
					newTun := createTunnel(originator, info, localOriginator, tc, log)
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
						removeTunnel(tun, tc, log)
						delete(knownTunnels, originator)
					}
				}
			}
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
	cleanupAll(knownTunnels, tc, log)
	log.info("gre-meshd stopped")
}

// ============================================================
// --once 单次运行
// ============================================================

func runOnce(tc *telnetClient, log *logger) {
	localOriginator := getLocalOriginator(tc, log)
	if localOriginator == "" {
		fmt.Fprintln(os.Stderr, "ERROR: cannot determine local originator")
		os.Exit(1)
	}

	nhdpData, err := queryNhdpJSON(tc, log)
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
	flag.Parse()

	if *showVersion {
		fmt.Println(version)
		os.Exit(0)
	}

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

	mainLoop(tc, log)
}
