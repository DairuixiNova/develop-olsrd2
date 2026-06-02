// staman.go — STA 管理接口与 WAPI 实现
//
// StaManager 接口: 链路劣化时由 monitor 调用
// wapiStaManager: 通过 WAPI CPE API 执行实际的 AP 扫描/切换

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
// wapiStaManager
// ============================================================

type wapiStaManager struct {
	client     *WapiClient
	config     *WapiConfig
	log        *logger
	mu         sync.Mutex
	running    bool
	lockedSSID string // 非空表示锁定到该 SSID, 不自动切换
}

// NewWapiStaManager 创建 WAPI STA 管理器
func NewWapiStaManager(client *WapiClient, config *WapiConfig, l *logger) *wapiStaManager {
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
		client: client,
		config: config,
		log:    l,
	}
}

// ScanAndSwitch 执行 AP 扫描与切换
//
// 流程:
//  1. 互斥锁防并发切换
//  2. 登录 WAPI CPE
//  3. 扫描可用 AP
//  4. 选最优 AP (PreferredSSID 优先, 否则 RSSI)
//  5. 已连接最优 AP 则跳过
//  6. 连接 → 轮询等待确认
func (w *wapiStaManager) ScanAndSwitch(badIface string) error {
	// 防并发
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

	w.log.info("链路劣化触发切换: iface=%s", badIface)

	// 0. 检查是否锁定
	w.mu.Lock()
	locked := w.lockedSSID
	w.mu.Unlock()
	if locked != "" {
		w.log.info("已锁定到 %s, 跳过自动切换", locked)

		// 但仍检查当前连接, 如果不是锁定的 SSID 则切回
		status, err := w.client.GetStatus()
		if err == nil && status.Mode == "Client" && status.SSID == locked {
			w.log.info("当前已连接锁定 SSID %s, 无需操作", locked)
			return nil
		}
		w.log.info("当前未连接锁定 SSID %s, 主动切回", locked)
		return w.switchToSSID(locked, "", "")
	}

	// 1. 登录
	if err := w.client.Login(); err != nil {
		w.log.err("WAPI 登录失败: %v", err)
		return err
	}
	defer w.client.Logout()

	// 2. 扫描
	results, err := w.client.Scan(w.config.Band)
	if err != nil {
		w.log.err("WAPI 扫描失败: %v", err)
		return err
	}
	w.log.info("扫描到 %d 个 AP", len(results))

	// 3. 过滤 + 选优
	best := w.pickBest(results)
	if best == nil {
		w.log.warn("无可用 AP (加密=%s, minRSSI=%d)",
			w.config.Encryption, w.config.MinRSSI)
		return fmt.Errorf("无可用 AP")
	}

	ssid := strings.Trim(best.ESSID, "\"")
	w.log.info("最优 AP: %s (rssi=%s, enc=%s)", ssid, best.RSSI, best.Encryption)

	// 4. 检查是否已连接最优 AP
	status, err := w.client.GetStatus()
	if err == nil && status.Mode == "Client" && status.SSID == ssid {
		w.log.info("已连接最优 AP %s, 跳过切换", ssid)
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
		Address:    best.Address, // 绑定 BSSID 精确连接
	}
	if err := w.client.Connect(req); err != nil {
		w.log.err("连接 %s 失败: %v", ssid, err)
		return err
	}

	// 6. 等待连接确认
	timeout := time.Duration(w.config.ConnectTimeout) * time.Second
	newStatus, err := w.client.WaitConnected(timeout)
	if err != nil {
		w.log.err("等待连接 %s 超时: %v", ssid, err)
		return err
	}

	w.log.info("切换成功: iface=%s → %s (bssid=%s, rssi=%s, rate=%sMbps)",
		badIface, ssid, newStatus.BSSID, newStatus.RSSI, newStatus.BitRate)
	return nil
}

// pickBest 从扫描结果中选出最优 AP
//
// 策略:
//  1. 过滤: encryption 匹配 + RSSI >= MinRSSI
//  2. PreferredSSID 精确匹配 → 直接返回
//  3. 按 RSSI 降序 → 返回第一个
func (w *wapiStaManager) pickBest(results []ScanResult) *ScanResult {
	var filtered []ScanResult
	for _, r := range results {
		// 过滤: 加密类型匹配 (encryption 字段包含匹配)
		if !strings.Contains(strings.ToLower(r.Encryption),
			strings.ToLower(w.config.Encryption)) {
			continue
		}
		// 过滤: RSSI 阈值
		rssi, err := strconv.Atoi(r.RSSI)
		if err != nil || rssi < w.config.MinRSSI {
			continue
		}
		filtered = append(filtered, r)
	}

	if len(filtered) == 0 {
		return nil
	}

	// PreferredSSID 精确匹配
	if w.config.PreferredSSID != "" {
		for i := range filtered {
			ssid := strings.Trim(filtered[i].ESSID, "\"")
			if ssid == w.config.PreferredSSID {
				return &filtered[i]
			}
		}
	}

	// 按 RSSI 降序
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

// Lock 锁定到指定 SSID, 后续 ScanAndSwitch 不会自动切换
func (w *wapiStaManager) Lock(ssid string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.lockedSSID = ssid
}

// Unlock 解除锁定, 恢复自动切换
func (w *wapiStaManager) Unlock() {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.lockedSSID = ""
}

// LockedSSID 返回当前锁定的 SSID, 空字符串表示未锁定
func (w *wapiStaManager) LockedSSID() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.lockedSSID
}

// ============================================================
// 手动控制
// ============================================================

// ManualSwitch 手动切换到指定 SSID (调试接口)
// encryption 和 key 为空时使用配置中的默认值
func (w *wapiStaManager) ManualSwitch(ssid, encryption, key string) error {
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

	if err := w.client.Login(); err != nil {
		return fmt.Errorf("登录失败: %w", err)
	}
	defer w.client.Logout()

	return w.switchToSSID(ssid, encryption, key)
}

// switchToSSID 切换到指定 SSID (调用者负责 login/logout 和 running 标志)
func (w *wapiStaManager) switchToSSID(ssid, encryption, key string) error {
	// 使用传入的加密/key, 空则用配置默认值
	enc := encryption
	k := key
	if enc == "" {
		enc = w.config.Encryption
	}
	if k == "" {
		k = w.config.Key
	}

	// 扫描找到目标 AP 的信息
	results, err := w.client.Scan(w.config.Band)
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
		// 换个频段再扫
		altBand := "2g"
		if w.config.Band == "2g" {
			altBand = "5g"
		}
		results2, err := w.client.Scan(altBand)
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
	if err := w.client.Connect(req); err != nil {
		return fmt.Errorf("连接失败: %w", err)
	}

	timeout := time.Duration(w.config.ConnectTimeout) * time.Second
	newStatus, err := w.client.WaitConnected(timeout)
	if err != nil {
		return fmt.Errorf("等待连接超时: %w", err)
	}

	w.log.info("手动切换成功: → %s (bssid=%s, rssi=%s, rate=%sMbps)",
		ssid, newStatus.BSSID, newStatus.RSSI, newStatus.BitRate)
	return nil
}
