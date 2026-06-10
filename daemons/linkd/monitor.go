// monitor.go — 链路劣化检测器
//
// 滑动窗口检测: 窗口大小 5 次 (10s), 用 NHDP 原生 missed_hello 指标。
// missed_hello > 0 连续 3 次触发 ScanAndSwitch 切换 AP。
//
// 不用 domain_metric_in_raw: ff_dat_metric 的 RFC 7181 压缩编码对
// 瞬态丢包几乎不响应 (80% 丢包 30s 后值不变), 无法用于实时劣化检测。

package main

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"sync"
)

const (
	missedHelloThreshold = 1 // 劣化阈值: missed_hello >= 1
	windowSize           = 5 // 滑动窗口大小 (5 * 2s = 10s)
	consecutiveHit       = 3 // 连续超标次数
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
	mu      sync.Mutex
	windows map[string]*[windowSize]int
	cursors map[string]int
	filled  map[string]bool
	staMgr  StaManager
	log     *logger
}

func NewDegradationDetector(staMgr StaManager, log *logger) *DegradationDetector {
	return &DegradationDetector{
		windows: make(map[string]*[windowSize]int),
		cursors: make(map[string]int),
		filled:  make(map[string]bool),
		staMgr:  staMgr,
		log:     log,
	}
}

func (d *DegradationDetector) Feed(metrics []LinkMetric) {
	type switchAction struct{ iface string }
	var actions []switchAction
	var currentMetrics []LinkMetric // 用于 tgre → eth 映射

	d.mu.Lock()
	currentMetrics = metrics

	// 收集 eth 口的邻居 originator (用于判断 tgre 是否为上行链路)
	ethOriginators := make(map[string]bool)
	for _, m := range metrics {
		if strings.HasPrefix(m.Iface, "eth") {
			ethOriginators[m.Originator] = true
			if m.Dualstack != "" && m.Dualstack != "-" {
				ethOriginators[m.Dualstack] = true
			}
		}
	}

	for _, m := range metrics {
		iface := m.Iface

		if _, exists := d.windows[iface]; !exists {
			d.windows[iface] = &[windowSize]int{}
			d.cursors[iface] = 0
			d.filled[iface] = false
		}

		buf := d.windows[iface]
		cur := d.cursors[iface]
		// 劣化判定: missed_hello >= 1 或 link_status 非 symmetric
		degraded := 0
		if m.MissedHello >= missedHelloThreshold || m.Status != "symmetric" {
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
			targetIface := iface
			// GRE 隧道劣化时映射到对应 eth 口 (通过邻居 IP 匹配)
			if strings.HasPrefix(iface, "tgre") {
				targetIface = iface // 默认保持原名
			}
			// 只切上行 GRE: originator 在 eth 邻居中才切 (下游不切)
			if strings.HasPrefix(iface, "tgre") && !ethOriginators[m.Originator] && !ethOriginators[m.Dualstack] {
				d.log.warn("链路劣化: iface=%s 非上行链路, 跳过", iface)
				delete(d.windows, iface)
				delete(d.cursors, iface)
				delete(d.filled, iface)
				continue
			}
			d.log.warn("链路劣化检测: iface=%s missed=%d status=%s 连续%d次",
				iface, m.MissedHello, m.Status, consecutiveHit)
			actions = append(actions, switchAction{iface: targetIface})
			delete(d.windows, iface)
			delete(d.cursors, iface)
			delete(d.filled, iface)
		}
	}
	d.mu.Unlock()

	for _, a := range actions {
		// tgre 口劣化: 找到同邻居的 eth 口传给 ScanAndSwitch
		target := a.iface
		if strings.HasPrefix(a.iface, "tgre") {
			target = findEthForTgre(a.iface, currentMetrics)
		}
		d.staMgr.ScanAndSwitch(target)
	}
}

// findEthForTgre 通过邻居 IP 找到 tgre 隧道对应的 eth 接口
func findEthForTgre(tgreIface string, metrics []LinkMetric) string {
	var tgreOriginator, tgreDualstack string
	for _, m := range metrics {
		if m.Iface == tgreIface {
			tgreOriginator = m.Originator
			tgreDualstack = m.Dualstack
			break
		}
	}
	if tgreOriginator == "" {
		return tgreIface
	}
	for _, m := range metrics {
		if strings.HasPrefix(m.Iface, "eth") && (m.Originator == tgreOriginator || m.Dualstack == tgreOriginator || m.Originator == tgreDualstack) {
			return m.Iface
		}
	}
	return tgreIface
}

func (d *DegradationDetector) hasConsecutiveHits(buf *[windowSize]int) bool {
	for start := 0; start < windowSize; start++ {
		hit := 0
		for offset := 0; offset < consecutiveHit; offset++ {
			idx := (start + offset) % windowSize
			if buf[idx] >= missedHelloThreshold {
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

// parseLinkMetrics 从 NHDP JSON 解析链路指标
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
		// 排除 lo + eth0, 保留 tgre+eth1+eth2 用于映射
		if iface == "lo" || iface == "eth0" {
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
