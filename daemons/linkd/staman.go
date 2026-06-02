// staman.go — STA 管理接口与 WAPI 实现
//
// StaManager 接口: 链路劣化时由 monitor 调用
// wapiStaManager: 通过 WAPI CPE API 执行实际的 AP 扫描/切换
//   支持双 CPE (L3: eth1→231, eth2→232), 按接口自动选择

package main

import (
	"fmt"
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
	s.log.warn("STUB: ScanAndSwitch(badIface=%s) — 需要配置 WAPI CPE 连接信息", badIface)
	return nil
}

// ============================================================
// WAPI 配置
// ============================================================

// WapiConfig STA 连接配置
type WapiConfig struct {
	Band           string // 扫描频段, "5g" 或 "2g"
	Encryption     string // 加密类型, "wapi-psk" / "psk2" / 等
	Key            string // WiFi 密码
	PreferredSSID  string // 首选 SSID, 空则选信号最强
	MinRSSI        int    // 最低 RSSI 阈值, 默认 -80
	ConnectTimeout int    // 连接超时秒数, 默认 60
}

// ============================================================
// wapiStaManager (双 CPE 支持)
// ============================================================

type wapiStaManager struct {
	clientEth1 *WapiClient // eth1 的 CPE (必选)
	clientEth2 *WapiClient // eth2 的 CPE (可选, L2 为 nil)
	config     *WapiConfig
	log        *logger
	mu         sync.Mutex
	running    bool
	lockedSSID string // 非空表示锁定到该 SSID, 不自动切换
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
		clientEth1: eth1,
		clientEth2: eth2,
		config:     config,
		log:        l,
	}
}

// clientFor 根据接口名选择 CPE 客户端
func (w *wapiStaManager) clientFor(iface string) *WapiClient {
	if strings.HasPrefix(iface, "eth2") && w.clientEth2 != nil {
		return w.clientEth2
	}
	return w.clientEth1
}

// HasEth2 是否配置了 eth2 CPE
func (w *wapiStaManager) HasEth2() bool {
	return w.clientEth2 != nil
}

// ============================================================
// ScanAndSwitch (自动劣化切换)
// ============================================================

func (w *wapiStaManager) ScanAndSwitch(badIface string) error {
	w.mu.Lock()
	if w.running {
		w.mu.Unlock()
		w.log.info("ScanAndSwitch 跳过 (已有切换进行中)")
		return nil
	}
	w.running = true
	w.mu.Unlock()

	defer func() {
		w.mu.Lock()
		w.running = false
		w.mu.Unlock()
	}()

	client := w.clientFor(badIface)
	w.log.info("链路劣化触发切换: iface=%s", badIface)

	// 0. 检查是否锁定
	w.mu.Lock()
	locked := w.lockedSSID
	w.mu.Unlock()
	if locked != "" {
		w.log.info("已锁定到 %s, 跳过自动切换", locked)
		status, err := client.GetStatus()
		if err == nil && status.Mode == "Client" && status.SSID == locked {
			w.log.info("当前已连接锁定 SSID %s, 无需操作", locked)
			return nil
		}
		w.log.info("当前未连接锁定 SSID %s, 主动切回", locked)
		return w.switchToSSID(client, locked, "", "")
	}

	// 1. 登录
	if err := client.Login(); err != nil {
		w.log.err("WAPI 登录失败 (%s): %v", badIface, err)
		return err
	}
	defer client.Logout()

	// 2. 扫描
	results, err := client.Scan(w.config.Band)
	if err != nil {
		w.log.err("WAPI 扫描失败 (%s): %v", badIface, err)
		return err
	}
	w.log.info("%s: 扫描到 %d 个 AP", badIface, len(results))

	// 3. 过滤 + 选优
	best := w.pickBest(results)
	if best == nil {
		w.log.warn("%s: 无可用 AP (加密=%s, minRSSI=%d)",
			badIface, w.config.Encryption, w.config.MinRSSI)
		return fmt.Errorf("无可用 AP")
	}

	ssid := strings.Trim(best.ESSID, "\"")
	w.log.info("%s: 最优 AP: %s (rssi=%s, enc=%s)", badIface, ssid, best.RSSI, best.Encryption)

	// 4. 检查是否已连接最优 AP
	status, err := client.GetStatus()
	if err == nil && status.Mode == "Client" && status.SSID == ssid {
		w.log.info("%s: 已连接最优 AP %s, 跳过切换", badIface, ssid)
		return nil
	}

	// 5. 连接
	band := w.config.Band
	if ch, _ := strconv.Atoi(best.Chan); ch > 14 {
		band = "5g"
	} else {
		band = "2g"
	}

	req := ConnectReq{
		SSID:       ssid,
		Key:        w.config.Key,
		Encryption: w.config.Encryption,
		Band:       band,
		Address:    best.Address,
	}
	if err := client.Connect(req); err != nil {
		w.log.err("%s: 连接 %s 失败: %v", badIface, ssid, err)
		return err
	}

	// 6. 等待连接确认
	timeout := time.Duration(w.config.ConnectTimeout) * time.Second
	newStatus, err := client.WaitConnected(timeout)
	if err != nil {
		w.log.err("%s: 等待连接 %s 超时: %v", badIface, ssid, err)
		return err
	}

	w.log.info("切换成功: %s → %s (bssid=%s, rssi=%s, rate=%sMbps)",
		badIface, ssid, newStatus.BSSID, newStatus.RSSI, newStatus.BitRate)
	return nil
}

// pickBest 从扫描结果中选出最优 AP
func (w *wapiStaManager) pickBest(results []ScanResult) *ScanResult {
	var filtered []ScanResult
	for _, r := range results {
		if !strings.Contains(strings.ToLower(r.Encryption),
			strings.ToLower(w.config.Encryption)) {
			continue
		}
		rssi, err := strconv.Atoi(r.RSSI)
		if err != nil || rssi < w.config.MinRSSI {
			continue
		}
		filtered = append(filtered, r)
	}

	if len(filtered) == 0 {
		return nil
	}

	if w.config.PreferredSSID != "" {
		for i := range filtered {
			ssid := strings.Trim(filtered[i].ESSID, "\"")
			if ssid == w.config.PreferredSSID {
				return &filtered[i]
			}
		}
	}

	sort.Slice(filtered, func(i, j int) bool {
		ri, _ := strconv.Atoi(filtered[i].RSSI)
		rj, _ := strconv.Atoi(filtered[j].RSSI)
		return ri > rj
	})

	return &filtered[0]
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

	return w.switchToSSID(client, ssid, encryption, key)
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
func (w *wapiStaManager) switchToSSID(client *WapiClient, ssid, encryption, key string) error {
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
	newStatus, err := client.WaitConnected(timeout)
	if err != nil {
		return fmt.Errorf("等待连接超时: %w", err)
	}

	w.log.info("手动切换成功: → %s (bssid=%s, rssi=%s, rate=%sMbps)",
		ssid, newStatus.BSSID, newStatus.RSSI, newStatus.BitRate)
	return nil
}
