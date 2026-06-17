// monitor.go — 链路劣化检测器
//
// 滑动窗口检测: 窗口大小 15 次 (30s), 用 NHDP 原生 missed_hello 指标。
// 连续 15 次或密度 >=8/15 次触发 ScanAndSwitch 切换 AP。
//
// 不用 domain_metric_in_raw: ff_dat_metric 的 RFC 7181 压缩编码对
// 瞬态丢包几乎不响应 (80% 丢包 30s 后值不变), 无法用于实时劣化检测。
//
// 切换策略:
//   - eth1/eth2 = 上行口 (STA 连 AP), 滑动窗口检测劣化, 多邻居自然稀释/单邻居触发
//   - eth0 = 下行口 (AP 服务下级节点), 不检测劣化
//   - tgre = GRE 隧道, 永远不直接触发切换; 经 eth0 的下行 tgre 跳过, 经 eth1/eth2 的上行 tgre 由对应 eth 口判断

package main

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	missedHelloThreshold = 1               // 劣化阈值: missed_hello >= 1
	windowSize           = 15              // 滑动窗口大小 (15 * 2s = 30s)
	consecutiveHit       = 15              // 连续超标次数 (15次×2s=30s)
	densityHit           = 8               // 密度阈值: 窗口内坏采样>=8次触发
	switchCooldown       = 5 * time.Minute // 切换后冷却期, 防止乒乓切换
	gwOriginator         = "192.168.10.1"  // GW 的 OLSR originator, 直连GW时跳数=1不切换
)

var missedHelloRe = regexp.MustCompile(`missed_hello=(\d+)`)

// LinkMetric 链路指标
type LinkMetric struct {
	Iface       string
	Bindto      string
	Status      string
	MissedHello int
	Originator  string // 邻居 originator, 用于 tgre→eth 映射
	Dualstack   string // 邻居 dualstack originator (IPv6→IPv4 匹配)
}

// DegradationDetector 滑动窗口劣化检测器
type DegradationDetector struct {
	mu         sync.Mutex
	windows    map[string]*[windowSize]int
	cursors    map[string]int
	filled     map[string]bool
	lastSwitch map[string]time.Time // 接口上次切换时间, 用于冷却期
	staMgr     StaManager
	log        *logger
}

func NewDegradationDetector(staMgr StaManager, log *logger) *DegradationDetector {
	return &DegradationDetector{
		windows:    make(map[string]*[windowSize]int),
		cursors:    make(map[string]int),
		filled:     make(map[string]bool),
		lastSwitch: make(map[string]time.Time),
		staMgr:     staMgr,
		log:        log,
	}
}

func (d *DegradationDetector) Feed(metrics []LinkMetric) {
	type switchAction struct{ iface string }
	var actions []switchAction

	d.mu.Lock()

	// 按接口聚合: 全部邻居 missed_hello=0 才不劣化。
	// 不检查 link_status (symmetric/heard), 原因:
	//   - 收敛期新邻居 status="heard" 是正常对称握手过程, 不应视为劣化
	//   - missed_hello 是 NHDP 原生链路质量指标, Hello 丢失才递增
	//   - 真正链路劣化时该接口所有邻居都会丢 Hello → missed_hello 必然增加
	// 多邻居自然稀释: GW 正常时单邻居离线不触发切换
	ifaceHealthy := make(map[string]bool)
	for _, m := range metrics {
		iface := m.Iface
		if iface == "eth0" || strings.HasPrefix(iface, "tgre") {
			continue
		}
		if _, exists := ifaceHealthy[iface]; !exists {
			ifaceHealthy[iface] = true
		}
		if m.MissedHello >= missedHelloThreshold {
			ifaceHealthy[iface] = false
		}
	}

	for iface, healthy := range ifaceHealthy {
		if _, exists := d.windows[iface]; !exists {
			d.windows[iface] = &[windowSize]int{}
			d.cursors[iface] = 0
			d.filled[iface] = false
		}
		buf := d.windows[iface]
		cur := d.cursors[iface]

		degraded := 0
		if !healthy {
			degraded = 1
		}
		buf[cur] = degraded
		d.cursors[iface] = (cur + 1) % windowSize
		if d.cursors[iface] == 0 {
			d.filled[iface] = true
		}
		if !d.filled[iface] {
			continue
		}
		if d.hasConsecutiveHits(buf) {
			d.log.warn("链路劣化检测: iface=%s 连续%d次",
				iface, consecutiveHit)
			actions = append(actions, switchAction{iface: iface})
			delete(d.windows, iface)
			delete(d.cursors, iface)
			delete(d.filled, iface)
		} else if d.hasDensity(buf) {
			d.log.warn("链路劣化检测: iface=%s 密度%d/%d次",
				iface, densityHit, windowSize)
			actions = append(actions, switchAction{iface: iface})
			delete(d.windows, iface)
			delete(d.cursors, iface)
			delete(d.filled, iface)
		}
	}

	// 邻居全部消失: 同样触发切换, 丢包/干扰也可能导致全消失未必是CPE断开
	for iface := range d.windows {
		if _, ok := ifaceHealthy[iface]; ok {
			continue
		}
		buf := d.windows[iface]
		cur := d.cursors[iface]
		buf[cur] = 1
		d.cursors[iface] = (cur + 1) % windowSize
		if d.cursors[iface] == 0 {
			d.filled[iface] = true
		}
		if d.filled[iface] && d.hasConsecutiveHits(buf) {
			d.log.warn("链路劣化检测: iface=%s 邻居全部消失连续%d次, 触发切换",
				iface, consecutiveHit)
			actions = append(actions, switchAction{iface: iface})
			delete(d.windows, iface)
			delete(d.cursors, iface)
			delete(d.filled, iface)
		} else if d.filled[iface] && d.hasDensity(buf) {
			d.log.warn("链路劣化检测: iface=%s 邻居消失密度%d/%d次, 触发切换",
				iface, densityHit, windowSize)
			actions = append(actions, switchAction{iface: iface})
			delete(d.windows, iface)
			delete(d.cursors, iface)
			delete(d.filled, iface)
		}
	}
	d.mu.Unlock()

	// L2 节点直接连 GW (跳数1): 永远不切换, GW 挂也等恢复
	ifaceHasGW := make(map[string]bool)
	for _, m := range metrics {
		if m.Originator == gwOriginator {
			ifaceHasGW[m.Iface] = true
		}
	}
	// 即使 GW 暂时不可达, 检查 OLSR 路由 hop 数: 曾经 hop=1 就锁定所有接口
	dist := d.staMgr.queryDistance("")
	if dist == 1 {
		for iface := range d.windows {
			ifaceHasGW[iface] = true
		}
		d.log.info("hop=%d (直连GW), lock all ifaces", dist)
	}

	for _, a := range actions {
		if ifaceHasGW[a.iface] {
			d.log.warn("劣化切换跳过: iface=%s GW直连(跳数1), 无更好路径", a.iface)
			continue
		}
		d.mu.Lock()
		if last, ok := d.lastSwitch[a.iface]; ok && time.Since(last) < switchCooldown {
			d.log.warn("劣化切换冷却中: iface=%s (距上次切换 %v < %v)", a.iface, time.Since(last), switchCooldown)
			d.mu.Unlock()
			continue
		}
		d.lastSwitch[a.iface] = time.Now()
		d.mu.Unlock()
		d.staMgr.ScanAndSwitch(a.iface)
	}
}

func (d *DegradationDetector) hasConsecutiveHits(buf *[windowSize]int) bool {
	for start := 0; start < windowSize; start++ {
		hit := 0
		for offset := 0; offset < consecutiveHit; offset++ {
			idx := (start + offset) % windowSize
			if buf[idx] >= 1 { // buffer 存储二值 degraded 标志 (0/1)
				hit++
			} else {
				break
			}
		}
		if hit >= consecutiveHit {
			return true
		}
	}
	return false
}

func (d *DegradationDetector) hasDensity(buf *[windowSize]int) bool {
	total := 0
	for _, v := range buf {
		total += v
	}
	return total >= densityHit
}

// parseLinkMetrics 从 NHDP JSON 解析链路指标
// 保留 eth0 用于 tgre→eth 映射, lo 仍然排除
func parseLinkMetrics(nhdpData map[string]interface{}) []LinkMetric {
	var metrics []LinkMetric

	links, ok := nhdpData["link"].([]interface{})
	if !ok {
		return metrics
	}

	for _, entry := range links {
		e, ok := entry.(map[string]interface{})
		if !ok {
			continue
		}
		bindto, _ := e["link_bindto"].(string)
		iface, _ := e["if"].(string)
		// 排除 lo
		if iface == "lo" {
			continue
		}
		// tgre 不跳 IPv6 (bindto 可能是 fe80::)
		if !strings.HasPrefix(iface, "tgre") && strings.Contains(bindto, ":") {
			continue
		}
		status, _ := e["link_status"].(string)
		originator, _ := e["neighbor_originator"].(string)
		dualstack, _ := e["neighbor_dualstack"].(string)

		missedHello := 0
		if internal, ok := e["domain_metric_internal"].(string); ok {
			if m := missedHelloRe.FindStringSubmatch(internal); m != nil {
				missedHello, _ = strconv.Atoi(m[1])
			}
		}

		metrics = append(metrics, LinkMetric{
			Iface:       iface,
			Bindto:      bindto,
			Status:      status,
			MissedHello: missedHello,
			Originator:  originator,
			Dualstack:   dualstack,
		})
	}
	return metrics
}

func printLinkMetrics(metrics []LinkMetric) {
	for _, m := range metrics {
		fmt.Printf("if=%-8s bindto=%-16s origin=%-16s status=%-10s missed=%d\n",
			m.Iface, m.Bindto, m.Originator, m.Status, m.MissedHello)
	}
}
