// staman.go — STA 管理接口与 WAPI 实现
//
// StaManager 接口: 链路劣化时由 monitor 调用
// wapiStaManager: 通过 WAPI CPE API 执行实际的 AP 扫描/切换
//   支持双 CPE (L3: eth1→231, eth2→232), 按接口自动选择

package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ============================================================
// StaManager 接口
// ============================================================

// StaManager 定义 STA 管理接口, 链路劣化时触发扫描切换
type StaManager interface {
	ScanAndSwitch(badIface string) error
	KeepTokenAlive() // 定期保活 WAPI token, 防止 CPE 服务端会话过期断流
	queryDistance(iface string) int
}

// ============================================================
// stubStaManager
// ============================================================

type stubStaManager struct {
	log *logger
}

func newStubStaManager(l *logger) *stubStaManager {
	return &stubStaManager{log: l}
}

func (s *stubStaManager) ScanAndSwitch(badIface string) error {
	s.log.warn("STUB: ScanAndSwitch(badIface=%s) — WAPI HTTP 控制已禁用, 不切换 AP", badIface)
	return nil
}

func (s *stubStaManager) KeepTokenAlive()                {}
func (s *stubStaManager) queryDistance(iface string) int { return -1 }

// ============================================================
// WAPI 配置
// ============================================================

// WapiConfig STA 连接配置
type WapiConfig struct {
	Band              string // 扫描频段, "5g" 或 "2g"
	Encryption        string // 加密类型, "wapi-psk" / "psk2" / 等
	Key               string // WiFi 密码
	PreferredSSID     string // 首选 SSID, 空则选信号最强
	PreferredSSIDEth1 string // eth1 固定 SSID, 空则回退到 PreferredSSID
	PreferredSSIDEth2 string // eth2 固定 SSID, 空则回退到 PreferredSSID
	MinRSSI           int    // 最低 RSSI 阈值, 默认 -80
	ConnectTimeout    int    // 连接超时秒数, 默认 60
}

// ============================================================
// wapiStaManager (双 CPE 支持)
// ============================================================

type wapiStaManager struct {
	clientEth1       *WapiClient
	clientEth2       *WapiClient
	config           *WapiConfig
	log              *logger
	mu               sync.Mutex
	running          bool
	lockedSSID       string
	initialLockUntil time.Time
	apCooldowns      map[string]map[string]time.Time // iface → bssid → cooldown 到期时间
	cooldownDuration time.Duration
}

// NewWapiStaManager 创建 WAPI STA 管理器
// clientEth2 为 nil 时仅管理 eth1 (L2 节点)
func NewWapiStaManager(eth1, eth2 *WapiClient, config *WapiConfig, l *logger) *wapiStaManager {
	if config.MinRSSI >= 0 {
		config.MinRSSI = -80
	}
	if config.ConnectTimeout <= 0 {
		config.ConnectTimeout = 60
	}
	if config.Band == "" {
		config.Band = "5g"
	}
	if config.Encryption == "" {
		config.Encryption = "wapi-psk"
	}
	return &wapiStaManager{
		clientEth1:       eth1,
		clientEth2:       eth2,
		config:           config,
		log:              l,
		apCooldowns:      make(map[string]map[string]time.Time),
		cooldownDuration: 5 * time.Minute,
	}
}

// clientFor 根据接口名选择 CPE 客户端
// 非 CPE 接口(eth0/lo/tgre) 返回 nil
func (w *wapiStaManager) clientFor(iface string) *WapiClient {
	if strings.HasPrefix(iface, "eth2") && w.clientEth2 != nil {
		return w.clientEth2
	}
	if strings.HasPrefix(iface, "eth1") {
		return w.clientEth1
	}
	return nil
}

// HasEth2 是否配置了 eth2 CPE
func (w *wapiStaManager) HasEth2() bool {
	return w.clientEth2 != nil
}

func splitSSIDPolicy(policy string) []string {
	var ssids []string
	for _, s := range strings.Split(policy, ",") {
		ssid := strings.TrimSpace(s)
		if ssid != "" {
			ssids = append(ssids, ssid)
		}
	}
	return ssids
}

func ssidMatchesPolicy(ssid, policy string) bool {
	if policy == "" {
		return false
	}
	for _, allowed := range splitSSIDPolicy(policy) {
		if ssid == allowed {
			return true
		}
	}
	return false
}

func (w *wapiStaManager) preferredSSIDFor(iface string) string {
	if strings.HasPrefix(iface, "eth2") && w.config.PreferredSSIDEth2 != "" {
		return w.config.PreferredSSIDEth2
	}
	if strings.HasPrefix(iface, "eth1") && w.config.PreferredSSIDEth1 != "" {
		return w.config.PreferredSSIDEth1
	}
	return w.config.PreferredSSID
}

// ============================================================
// ============================================================
// InitialConnect (冷启动初始连接)
// ============================================================

// InitialConnect 冷启动时自动连接到指定的初始 AP
// 空字符串表示该接口不需要初始连接
func (w *wapiStaManager) InitialConnect(ssidEth1, ssidEth2 string) bool {
	connected := false
	initMap := map[string]string{"eth1": ssidEth1, "eth2": ssidEth2}
	for iface, ssid := range initMap {
		if ssid == "" {
			continue
		}
		client := w.clientFor(iface)
		if client == nil {
			continue
		}

		// 检查是否已有 DHCP IP (非 bootstrap), 有则说明已正常连接
		hasDHCP := hasDHCPIP(iface)

		// 重试登录: 部署时 CPE 管理路由/bootstrap IP 可能未就绪
		var loginErr error
		for retry := 0; retry < 10; retry++ {
			removeLinkLocalIPs() // 清理 dhcpcd fallback 的 169.254, 避免干扰源 IP
			ensureCPERoutes()    // 确保每次重试前路由/bootstrap IP 就位
			loginErr = client.Login()
			if loginErr == nil {
				break
			}
			w.log.warn("InitialConnect %s: CPE 不可达 (重试%d/10): %v", iface, retry+1, loginErr)
			time.Sleep(2 * time.Second)
		}
		if loginErr != nil {
			w.log.warn("InitialConnect %s: CPE 不可达, 放弃", iface)
			continue
		}
		st, err := client.GetStatus()
		client.Logout()
		if err != nil {
			w.log.warn("InitialConnect %s: 获取状态失败: %v", iface, err)
			continue
		}

		// 已在正确 SSID: 不切换, 直接等待 DHCP
		if st.Mode == "Client" && st.SSID == ssid {
			if hasDHCP {
				w.log.info("InitialConnect %s: 已连接 %s (DHCP OK), 跳过", iface, ssid)
			} else {
				w.log.info("InitialConnect %s: 已在 %s, 等待 DHCP...", iface, ssid)
			}
			continue
		}

		w.log.info("InitialConnect %s: 当前=%s DHCP=%v 目标=%s, 开始切换", iface, st.SSID, hasDHCP, ssid)
		if err := w.ManualSwitch(iface, ssid, "", ""); err != nil {
			w.log.warn("InitialConnect %s: 切换失败: %v", iface, err)
		} else {
			connected = true
		}
	}
	return connected
}

// LockInitial InitialConnect 后临时锁定切换, 防 NHDP 收敛期误触发
func (w *wapiStaManager) LockInitial(d time.Duration) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.initialLockUntil = time.Now().Add(d)
}

// hasDHCPIP 检查接口是否有 DHCP 分配的 IP (非 bootstrap 192.168.71.x)
func hasDHCPIP(iface string) bool {
	out, err := exec.Command("ip", "-4", "addr", "show", "dev", iface).Output()
	if err != nil {
		return false
	}
	// 有 dynamic 标记且非 192.168.71.x 的 IP 才算 DHCP 成功
	return strings.Contains(string(out), "dynamic") &&
		!strings.Contains(string(out), "192.168.71.230")
}

// ============================================================
// ScanAndSwitch (自动劣化切换)
// ============================================================

func (w *wapiStaManager) ScanAndSwitch(badIface string) error {
	w.mu.Lock()
	if time.Now().Before(w.initialLockUntil) {
		w.mu.Unlock()
		return nil
	}
	if w.running {
		w.mu.Unlock()
		return nil
	}
	w.running = true
	// 记录当前路径距离, 用于对比
	currentDist := w.queryDistance(badIface)
	w.mu.Unlock()

	defer func() {
		w.mu.Lock()
		w.running = false
		w.mu.Unlock()
	}()

	client := w.clientFor(badIface)
	if client == nil {
		w.log.warn("劣化切换: %s 无对应 CPE, 跳过", badIface)
		return nil
	}

	if w.preferredSSIDFor(badIface) == "" {
		w.log.warn("%s: 未配置固定 SSID, 禁止自动切换", badIface)
		return nil
	}
	w.log.info("劣化切换开始: iface=%s currentDist=%d", badIface, currentDist)

	// 1. 检查 lock
	w.mu.Lock()
	locked := w.lockedSSID
	w.mu.Unlock()
	if locked != "" {
		w.log.info("已锁定 %s, 跳过自动切换", locked)
		st, err := client.GetStatus()
		if err == nil && st.Mode == "Client" && st.SSID == locked {
			return nil
		}
		w.log.info("未连锁定 SSID, 主动切回 %s", locked)
		return w.switchToSSID(client, badIface, locked, "", "")
	}

	// 2. 扫描前获取当前连接的 SSID (同 SSID 不切换)
	currentSSID := ""
	if err := client.Login(); err == nil {
		if st, err := client.GetStatus(); err == nil && st.Mode == "Client" {
			currentSSID = st.SSID
		}
		client.Logout()
	}

	// 3. 扫描前获取另一个口的当前 BSSID（防止双 CPE 连同一个 AP）
	excludeBSSID := w.getOtherBSSID(badIface)

	if err := client.Login(); err != nil {
		return err
	}
	results, err := client.Scan(w.config.Band)
	client.Logout()
	if err != nil {
		return err
	}
	candidates := w.filterCandidates(results, badIface, excludeBSSID)
	if len(candidates) == 0 {
		w.log.warn("%s: 无可用 AP (已全部冷却, 重置冷却重试)", badIface)
		w.clearCooldown(badIface)
		candidates = w.filterCandidates(results, badIface, excludeBSSID)
	}
	if len(candidates) == 0 {
		return fmt.Errorf("%s: 无可用 AP", badIface)
	}

	// 4. 同 SSID 不切换: 当前已连的 SSID 就是最佳候选, 无需切换
	topSSID := strings.Trim(candidates[0].ESSID, "\"")
	if currentSSID != "" && topSSID == currentSSID {
		w.log.info("%s: 最佳候选 %s 与当前 SSID 相同, 无需切换", badIface, currentSSID)
		return nil
	}

	// 5. 逐个尝试: RSSI 强的先试, 找到合格的就停
	var lastErr error
	var tried []apTrial
	for _, c := range candidates {
		ssid := strings.Trim(c.ESSID, "\"")
		bssid := c.Address

		w.log.info("%s: 尝试 %s (rssi=%s)", badIface, ssid, c.RSSI)
		if err := client.Login(); err != nil {
			lastErr = err
			break
		}
		newSt, err := w.tryConnect(client, c)
		client.Logout()
		if err != nil {
			lastErr = err
			w.log.err("%s: 连接 %s 失败: %v", badIface, ssid, err)
			continue
		}

		// 清理链路切换后残留的旧子网静态 IP
		cleanStaleSubnetIPs(badIface)

		// 连上后查路径距离
		newDist := w.queryDistance(badIface)
		tried = append(tried, apTrial{bssid: bssid, ssid: ssid, rssi: c.RSSI, distance: newDist})

		// 评估: 比原路径好就停, 同跳数+信号好也停
		if w.isBetterPath(currentDist, newDist, c.RSSI, badIface, bssid) {
			w.log.info("切换成功: %s → %s (bssid=%s, rssi=%s, rate=%s, dist=%d)",
				badIface, ssid, newSt.BSSID, newSt.RSSI, newSt.BitRate, newDist)
			return nil
		}
		w.log.info("%s: %s 路径距离 %d (原来 %d), 继续尝试下一个", badIface, ssid, newDist, currentDist)
		w.addCooldown(badIface, bssid)
	}

	// 6. 全不合格: 选已尝试中最好的
	if len(tried) > 0 {
		best := w.pickBestTrial(tried, currentDist)
		if best == nil {
			return fmt.Errorf("%s: 候选路径均禁止 (直连GW)", badIface)
		}
		w.log.warn("%s: 全部不合格, 回退到 %s (distance=%d)", badIface, best.ssid, best.distance)
		return w.switchToSSID(client, badIface, best.ssid, w.config.Encryption, w.config.Key)
	}

	return lastErr
}

type apTrial struct {
	bssid, ssid, rssi string
	distance          int
}

// filterCandidates 过滤: 加密兼容 + RSSI + 冷却 + 排除另一口已连 BSSID
func (w *wapiStaManager) filterCandidates(results []ScanResult, iface string, excludeBSSID string) []ScanResult {
	var filtered []ScanResult
	w.mu.Lock()
	cooldowns := w.apCooldowns[iface]
	now := time.Now()
	w.mu.Unlock()
	policy := w.preferredSSIDFor(iface)

	for _, r := range results {
		rssi, err := strconv.Atoi(r.RSSI)
		if err != nil || rssi < w.config.MinRSSI {
			continue
		}
		if excludeBSSID != "" && r.Address == excludeBSSID {
			continue
		}
		// 白名单: 优先按接口固定 SSID 限定, 否则回退到通用白名单
		if policy != "" {
			ssid := strings.Trim(r.ESSID, "\"")
			if !ssidMatchesPolicy(ssid, policy) {
				continue
			}
		}
		if cooldowns != nil {
			if expiry, ok := cooldowns[r.Address]; ok && now.Before(expiry) {
				continue
			}
		}
		filtered = append(filtered, r)
	}
	sort.Slice(filtered, func(i, j int) bool {
		ri, _ := strconv.Atoi(filtered[i].RSSI)
		rj, _ := strconv.Atoi(filtered[j].RSSI)
		return ri > rj
	})
	return filtered
}

// isBetterPath 判断新路径是否比原来好
func (w *wapiStaManager) isBetterPath(oldDist, newDist int, newRSSI, iface, bssid string) bool {
	if newDist == 1 {
		return false
	}
	if newDist >= 0 && oldDist >= 0 {
		if newDist < oldDist {
			return true // 跳数更少: 更好
		}
		if newDist == oldDist {
			// 同跳数: 信号更强则更好
			oldRSSI := w.lastRSSI(iface, bssid)
			ri, _ := strconv.Atoi(newRSSI)
			ro, _ := strconv.Atoi(oldRSSI)
			return ri > ro
		}
		// newDist > oldDist: 更差, 加冷却
		w.addCooldown(iface, bssid)
		return false
	}
	// 无历史距离: RSSI > -60 就算合格
	ri, _ := strconv.Atoi(newRSSI)
	return ri > -60
}

func (w *wapiStaManager) lastRSSI(iface, bssid string) string {
	// 从 NHDP 数据中推断上次连接时的 RSSI
	// 简化: 直接用当前 eth 口的邻居数据
	return "-80"
}

func (w *wapiStaManager) pickBestTrial(tried []apTrial, currentDist int) *apTrial {
	var best *apTrial
	for i := range tried {
		if tried[i].distance == 1 {
			continue
		}
		if best == nil ||
			tried[i].distance < best.distance ||
			(tried[i].distance == best.distance && tried[i].rssi > best.rssi) {
			best = &tried[i]
		}
	}
	if best == nil {
		return nil
	}
	// 都劣于原路径: 至少要选 distance 不变的
	if best.distance > currentDist {
		for i := range tried {
			if tried[i].distance == 1 {
				continue
			}
			if tried[i].distance == currentDist {
				return &tried[i]
			}
		}
	}
	return best
}

// tryConnect 连接 AP 并等待, 返回新状态
func (w *wapiStaManager) tryConnect(client *WapiClient, ap ScanResult) (*StaStatus, error) {
	ssid := strings.Trim(ap.ESSID, "\"")
	band := w.config.Band
	if ch, _ := strconv.Atoi(ap.Chan); ch > 14 {
		band = "5g"
	} else {
		band = "2g"
	}
	enc := w.config.Encryption
	if e := strings.Fields(ap.Encryption); len(e) > 0 {
		enc = strings.ToLower(e[0])
		// 映射 CPE 不识别的加密名: "mixed" → "psk2" (WPA2-PSK)
		if enc == "mixed" {
			enc = "psk2"
		}
	}
	req := ConnectReq{
		SSID:       ssid,
		Key:        w.config.Key,
		Encryption: enc,
		Band:       band,
		Address:    ap.Address,
	}
	if err := client.Connect(req); err != nil {
		return nil, err
	}
	timeout := time.Duration(w.config.ConnectTimeout) * time.Second
	return client.WaitConnected(ssid, timeout)
}

// cleanStaleSubnetIPs 切换后清所有非 CPE 管理的 IP (含 DHCP/static/169.254)
// 然后 udhcpc 重新获取 lease, 最后确保 CPE 管理路由存在
// 注意: 不使用 CPE 管理 IP (192.168.71.230), 纯路由方式避免污染 eth 口主 IP
func cleanStaleSubnetIPs(iface string) {
	out, err := exec.Command("ip", "-4", "addr", "show", "dev", iface).Output()
	if err != nil {
		return
	}

	// 只清理下行子网旧 IP (10.0.x.x), 保留 WAPI (192.168.10.x) 和 CPE (192.168.71.x)
	// 不阻塞等 DHCP，ensureCPERoutes 在主循环中管理 IP 生命周期
	re := regexp.MustCompile(`inet\s+(10\.\d+\.\d+\.\d+/[0-9]+)`)
	for _, m := range re.FindAllStringSubmatch(string(out), -1) {
		exec.Command("ip", "addr", "del", m[1], "dev", iface).Run()
	}
}

// cleanStaleIPsForBootstrap 冷启动前清空 eth1/eth2 上全部 IP
// ensureCPERoutes 确保 CPE 管理路由 + bootstrap IP 生命周期管理
// eth1 → 192.168.71.231, eth2 → 192.168.71.232
// 切换 AP 或 udhcpc 后路由可能丢失, 每次主循环都检查修复
func ensureCPERoutes() {
	cpeMgmtRe := regexp.MustCompile(`inet\s+192\.168\.71\.230`)
	ipRe := regexp.MustCompile(`inet\s+(\d+\.\d+\.\d+\.\d+)`)

	cpeRoutes := map[string]string{
		"eth1": "192.168.71.231",
		"eth2": "192.168.71.232",
	}
	for iface, cpeIP := range cpeRoutes {
		out, _ := exec.Command("ip", "-4", "addr", "show", "dev", iface).Output()
		outStr := string(out)

		// 检查 eth 口是否 up, 未 up 则跳过
		linkOut, err := exec.Command("ip", "link", "show", "dev", iface).Output()
		if err != nil || !strings.Contains(string(linkOut), "UP") {
			continue
		}

		// replace 确保路由存在
		exec.Command("ip", "route", "replace", cpeIP+"/32", "dev", iface).Run()

		hasMgmtIP := cpeMgmtRe.Match(out)

		// 检查是否有非 192.168.71.x 且非 169.254.x.x 的可路由 IP
		hasRoutableIP := false
		for _, m := range ipRe.FindAllStringSubmatch(outStr, -1) {
			ip := m[1]
			if !strings.HasPrefix(ip, "192.168.71.") && !strings.HasPrefix(ip, "169.254.") {
				hasRoutableIP = true
				break
			}
		}

		if hasRoutableIP && hasMgmtIP {
			// 已有可路由 IP, 删除 bootstrap IP (避免污染组播源地址)
			exec.Command("ip", "addr", "del", "192.168.71.230/32", "dev", iface).Run()
		} else if !hasRoutableIP && !hasMgmtIP {
			// 无任何可路由 IP: 添加 bootstrap IP 使内核有源地址可达 CPE
			exec.Command("ip", "addr", "add", "192.168.71.230/32", "dev", iface).Run()
		}
	}

	// 防护: 禁止 192.168.71.x 通过 GRE 隧道访问 (防止跨节点 CPE 控制)
	if err := exec.Command("iptables", "-C", "FORWARD", "-d", "192.168.71.0/24", "-j", "DROP").Run(); err != nil {
		exec.Command("iptables", "-I", "FORWARD", "-d", "192.168.71.0/24", "-j", "DROP").Run()
	}
	if err := exec.Command("iptables", "-C", "OUTPUT", "-d", "192.168.71.0/24", "-o", "tgre+", "-j", "DROP").Run(); err != nil {
		exec.Command("iptables", "-I", "OUTPUT", "-d", "192.168.71.0/24", "-o", "tgre+", "-j", "DROP").Run()
	}
}

// removeLinkLocalIPs 删除所有接口上的 169.254.x.x link-local 地址。
// 这些地址会导致 olsrd2 路由走错接口, 必须持续清理。
func removeLinkLocalIPs() {
	for _, iface := range []string{"eth1", "eth2"} {
		out, err := exec.Command("ip", "-4", "addr", "show", "dev", iface).Output()
		if err != nil {
			continue
		}
		re := regexp.MustCompile(`inet\s+(169\.254\.[0-9]+\.[0-9]+)/[0-9]+`)
		for _, m := range re.FindAllStringSubmatch(string(out), -1) {
			exec.Command("ip", "addr", "del", m[1]+"/16", "dev", iface).Run()
		}
	}
}

// removeMgmtIPs 清理旧 CPE 管理网地址/路由。
// 默认模式不登录 CPE HTTP 页面, eth1/eth2 只保留业务网 DHCP 地址。
func removeMgmtIPs() {
	for _, iface := range []string{"eth1", "eth2"} {
		out, err := exec.Command("ip", "-4", "addr", "show", "dev", iface).Output()
		if err == nil {
			re := regexp.MustCompile(`inet\s+(192\.168\.71\.[0-9]+/[0-9]+)`)
			for _, m := range re.FindAllStringSubmatch(string(out), -1) {
				exec.Command("ip", "addr", "del", m[1], "dev", iface).Run()
			}
		}

		routeOut, err := exec.Command("ip", "route", "show", "dev", iface).Output()
		if err != nil {
			continue
		}
		routeRe := regexp.MustCompile(`(?m)^(192\.168\.71\.[0-9]+(?:/[0-9]+)?)\s`)
		for _, m := range routeRe.FindAllStringSubmatch(string(routeOut), -1) {
			exec.Command("ip", "route", "del", m[1], "dev", iface).Run()
		}
	}
}

// queryDistance 查本节点到 GW 的路径跳数, 从 gre-meshd 的 route 缓存读取
func (w *wapiStaManager) queryDistance(iface string) int {
	out, err := os.ReadFile("/tmp/nhdp_route.json")
	if err != nil {
		return -1
	}

	var data map[string]interface{}
	if err := json.Unmarshal(out, &data); err != nil {
		return -1
	}
	routes, _ := data["route"].([]interface{})
	minHops := -1
	for _, r := range routes {
		entry, _ := r.(map[string]interface{})
		dst, _ := entry["route_dst"].(string)
		// 优先找默认路由, 其次取最小跳数
		if strings.Contains(dst, "0.0.0.0/0") {
			if hops, ok := entry["domain_path_hops"].(float64); ok {
				return int(hops)
			}
		}
		if hops, ok := entry["domain_path_hops"].(float64); ok {
			h := int(hops)
			if minHops < 0 || h < minHops {
				minHops = h
			}
		}
	}
	return minHops
}

// cooldown 管理
func (w *wapiStaManager) addCooldown(iface, bssid string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.apCooldowns[iface] == nil {
		w.apCooldowns[iface] = make(map[string]time.Time)
	}
	w.apCooldowns[iface][bssid] = time.Now().Add(w.cooldownDuration)
	w.log.info("%s: %s 加入冷却 (%v)", iface, bssid, w.cooldownDuration)
}

func (w *wapiStaManager) clearCooldown(iface string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	delete(w.apCooldowns, iface)
}

// getOtherBSSID 获取另一个 eth 口当前连接的 BSSID, 空表示不可用或不需排除
func (w *wapiStaManager) getOtherBSSID(iface string) string {
	if w.clientEth2 == nil {
		return ""
	}
	other := "eth2"
	if strings.HasPrefix(iface, "eth2") {
		other = "eth1"
	}
	client := w.clientFor(other)
	// 临时减短超时, 对方 CPE 不可达时快速跳过, 用完后恢复
	origTimeout := client.client.Timeout
	client.SetTimeout(5 * time.Second)
	defer func() { client.SetTimeout(origTimeout) }()
	if err := client.Login(); err != nil {
		return ""
	}
	defer client.Logout()
	st, err := client.GetStatus()
	if err != nil || st.Mode != "Client" {
		return ""
	}
	return st.BSSID
}

// pickBest (保留旧接口兼容, 供手动 switch 使用)
func (w *wapiStaManager) pickBest(results []ScanResult) *ScanResult {
	candidates := w.filterCandidates(results, "", "")
	if len(candidates) == 0 {
		return nil
	}
	if w.config.PreferredSSID != "" {
		for i := range candidates {
			if strings.Trim(candidates[i].ESSID, "\"") == w.config.PreferredSSID {
				return &candidates[i]
			}
		}
	}
	return &candidates[0]
}

// ============================================================
// 锁控制
// ============================================================

func (w *wapiStaManager) Lock(ssid string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.lockedSSID = ssid
}

func (w *wapiStaManager) Unlock() {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.lockedSSID = ""
}

func (w *wapiStaManager) LockedSSID() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.lockedSSID
}

// ============================================================
// 手动控制 (调试接口) — 支持指定接口
// ============================================================

// ManualSwitch 手动切换到指定 SSID
func (w *wapiStaManager) ManualSwitch(iface, ssid, encryption, key string) error {
	client := w.clientFor(iface)
	if client == nil {
		return fmt.Errorf("%s 无对应 CPE", iface)
	}

	w.mu.Lock()
	if w.running {
		w.mu.Unlock()
		return fmt.Errorf("已有切换进行中")
	}
	w.running = true
	w.mu.Unlock()

	defer func() {
		w.mu.Lock()
		w.running = false
		w.mu.Unlock()
	}()

	if err := client.Login(); err != nil {
		return fmt.Errorf("登录失败: %w", err)
	}
	defer client.Logout()

	err := w.switchToSSID(client, iface, ssid, encryption, key)
	if err != nil {
		w.log.warn("ManualSwitch %s: first attempt failed (%v), retry after 15s...", iface, err)
		time.Sleep(15 * time.Second)
		// CPE may be overloaded from first attempt, re-login before retry
		client.Logout()
		if err2 := client.Login(); err2 != nil {
			w.log.warn("ManualSwitch %s: re-login failed (%v)", iface, err2)
		}
		if err2 := w.switchToSSID(client, iface, ssid, encryption, key); err2 != nil {
			w.log.warn("ManualSwitch %s: retry still failed: %v", iface, err2)
			return err2
		}
		w.log.info("ManualSwitch %s: retry succeeded", iface)
	}
	return nil
}

// KeepTokenAlive 定期刷新 WAPI token, 防止 CPE 服务端会话过期导致 STA 数据面微复位
func (w *wapiStaManager) KeepTokenAlive() {
	if err := w.clientEth1.ensureToken(); err != nil {
		w.log.warn("KeepTokenAlive eth1: %v", err)
	}
	if w.clientEth2 != nil {
		if err := w.clientEth2.ensureToken(); err != nil {
			w.log.warn("KeepTokenAlive eth2: %v", err)
		}
	}
}

// GetStatusEth 查询指定接口的 STA 状态
func (w *wapiStaManager) GetStatusEth(iface string) (*StaStatus, error) {
	client := w.clientFor(iface)
	if err := client.Login(); err != nil {
		return nil, err
	}
	defer client.Logout()
	return client.GetStatus()
}

// ScanEth 通过指定接口扫描 AP
func (w *wapiStaManager) ScanEth(iface, band string) ([]ScanResult, error) {
	client := w.clientFor(iface)
	if err := client.Login(); err != nil {
		return nil, err
	}
	defer client.Logout()
	return client.Scan(band)
}

// switchToSSID 切换到指定 SSID (调用者负责 login/logout 和 running 标志)
func (w *wapiStaManager) switchToSSID(client *WapiClient, iface, ssid, encryption, key string) error {
	policy := w.preferredSSIDFor(iface)
	if policy != "" && !ssidMatchesPolicy(ssid, policy) {
		return fmt.Errorf("%s 仅允许连接 %s", iface, policy)
	}
	enc := encryption
	k := key
	if enc == "" {
		enc = w.config.Encryption
	}
	if k == "" {
		k = w.config.Key
	}

	results, err := client.Scan(w.config.Band)
	if err != nil {
		return fmt.Errorf("扫描失败: %w", err)
	}

	var target *ScanResult
	for i := range results {
		s := strings.Trim(results[i].ESSID, "\"")
		if s == ssid {
			target = &results[i]
			break
		}
	}
	if target == nil {
		altBand := "2g"
		if w.config.Band == "2g" {
			altBand = "5g"
		}
		results2, err := client.Scan(altBand)
		if err != nil {
			return fmt.Errorf("未找到 SSID %s", ssid)
		}
		for i := range results2 {
			s := strings.Trim(results2[i].ESSID, "\"")
			if s == ssid {
				target = &results2[i]
				break
			}
		}
	}
	if target == nil {
		return fmt.Errorf("未找到 SSID %s", ssid)
	}

	// 从扫描结果映射加密: CPE 不识 "mixed" 等描述文本
	if e := strings.Fields(target.Encryption); len(e) > 0 {
		scanEnc := strings.ToLower(e[0])
		if scanEnc == "mixed" {
			enc = "psk2"
		} else if enc == "" || enc == w.config.Encryption {
			enc = scanEnc
		}
	}

	band := w.config.Band
	if ch, _ := strconv.Atoi(target.Chan); ch > 14 {
		band = "5g"
	} else {
		band = "2g"
	}

	req := ConnectReq{
		SSID:       ssid,
		Key:        k,
		Encryption: enc,
		Band:       band,
		Address:    target.Address,
	}
	if err := client.Connect(req); err != nil {
		return fmt.Errorf("连接失败: %w", err)
	}

	timeout := time.Duration(w.config.ConnectTimeout) * time.Second
	newStatus, err := client.WaitConnected(ssid, timeout)
	if err != nil {
		return fmt.Errorf("等待连接超时: %w", err)
	}

	w.log.info("手动切换成功: → %s (bssid=%s, rssi=%s, rate=%sMbps)",
		ssid, newStatus.BSSID, newStatus.RSSI, newStatus.BitRate)
	return nil
}
