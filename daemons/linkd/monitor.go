// monitor.go — 链路劣化检测器
//
// 滑动窗口检测: 窗口大小 5 次 (10s), domain_metric_in_raw > 50M 连续 3 次触发。
// 触发后调用 StaManager.ScanAndSwitch() 切换 AP。

package main

import (
	"fmt"
	"strconv"
	"strings"
	"sync"
)

const (
	metricThreshold = 50000000 // 劣化阈值 (50M)
	windowSize      = 5        // 滑动窗口大小
	consecutiveHit  = 3        // 连续超标次数
)

// LinkMetric 表示一条链路的当前指标
type LinkMetric struct {
	Iface     string
	Bindto    string
	Status    string
	MetricRaw uint64
}

// DegradationDetector 滑动窗口劣化检测器
type DegradationDetector struct {
	mu      sync.Mutex
	windows map[string]*[windowSize]uint64 // iface → 环形缓冲区
	cursors map[string]int                  // iface → 当前写入位置
	filled  map[string]bool                 // iface → 缓冲区是否已满一轮
	staMgr  StaManager
	log     *logger
}

func NewDegradationDetector(staMgr StaManager, log *logger) *DegradationDetector {
	return &DegradationDetector{
		windows: make(map[string]*[windowSize]uint64),
		cursors: make(map[string]int),
		filled:  make(map[string]bool),
		staMgr:  staMgr,
		log:     log,
	}
}

// Feed 接受一轮采集数据, 检测劣化
//
// 注意: 检测到劣化后先释放锁再调用 ScanAndSwitch,
// 避免扫描/连接 (可能 30-60s) 阻塞后续 Feed 调用。
func (d *DegradationDetector) Feed(metrics []LinkMetric) {
	type switchAction struct {
		iface string
	}
	var actions []switchAction

	d.mu.Lock()
	for _, m := range metrics {
		iface := m.Iface

		// 确保缓冲区已初始化
		if _, exists := d.windows[iface]; !exists {
			d.windows[iface] = &[windowSize]uint64{}
			d.cursors[iface] = 0
			d.filled[iface] = false
		}

		buf := d.windows[iface]
		cur := d.cursors[iface]

		buf[cur] = m.MetricRaw
		d.cursors[iface] = (cur + 1) % windowSize

		// 缓冲区刚满一轮
		if d.cursors[iface] == 0 {
			d.filled[iface] = true
		}

		// 只有缓冲区满一轮后才开始检测
		if !d.filled[iface] {
			continue
		}

		// 扫描是否有连续 consecutiveHit 个值超过阈值
		if d.hasConsecutiveHits(buf) {
			d.log.warn("链路劣化检测: iface=%s metric>%d (连续%d次)",
				iface, metricThreshold, consecutiveHit)
			actions = append(actions, switchAction{iface: iface})
			// 清空缓冲区防止重复触发
			delete(d.windows, iface)
			delete(d.cursors, iface)
			delete(d.filled, iface)
		}
	}
	d.mu.Unlock()

	// 在锁外执行切换, 避免长时间持锁
	for _, a := range actions {
		d.staMgr.ScanAndSwitch(a.iface)
	}
}

// hasConsecutiveHits 检查环形缓冲区中是否有连续 consecutiveHit 个值超过阈值
func (d *DegradationDetector) hasConsecutiveHits(buf *[windowSize]uint64) bool {
	for start := 0; start < windowSize; start++ {
		hit := 0
		for offset := 0; offset < consecutiveHit; offset++ {
			idx := (start + offset) % windowSize
			if buf[idx] > metricThreshold {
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

// parseLinkMetrics 从 NHDP JSON 中解析链路指标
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
		if strings.Contains(bindto, ":") {
			continue // 排除 IPv6
		}

		iface, _ := e["if"].(string)
		if iface == "lo" || strings.HasPrefix(iface, "tgre") ||
			strings.HasPrefix(iface, "tipip") || strings.HasPrefix(iface, "t_") {
			continue
		}

		status, _ := e["link_status"].(string)

		metricRawStr, _ := e["domain_metric_in_raw"].(string)
		metricRaw, err := strconv.ParseUint(metricRawStr, 10, 64)
		if err != nil {
			metricRaw = 0
		}

		metrics = append(metrics, LinkMetric{
			Iface:     iface,
			Bindto:    bindto,
			Status:    status,
			MetricRaw: metricRaw,
		})
	}
	return metrics
}

// printLinkMetrics 打印链路指标到 stdout (--once 模式)
func printLinkMetrics(metrics []LinkMetric) {
	for _, m := range metrics {
		fmt.Printf("if=%-8s bindto=%-16s status=%-10s metric=%d\n",
			m.Iface, m.Bindto, m.Status, m.MetricRaw)
	}
}
