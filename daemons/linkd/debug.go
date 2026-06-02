// debug.go — TCP 调试控制台
//
// 监听指定端口, 接受行命令, 用于手动控制 STA 连接和扫描。
// 支持双 CPE: 命令加 eth1/eth2 前缀选择目标接口 (默认 eth1)
//
// 命令:
//   help                       — 显示帮助
//   status [eth1|eth2]         — 查询 STA 连接状态 (默认两者)
//   scan [eth1|eth2] [band]    — 扫描 AP
//   switch [eth1|eth2] <ssid> [enc] [key] — 切换
//   lock <ssid>                — 锁定 SSID
//   unlock                     — 解除锁定
//   config                     — 显示当前配置

package main

import (
	"bufio"
	"fmt"
	"net"
	"strings"
)

// debugConsole TCP 调试控制台
type debugConsole struct {
	listener net.Listener
	staMgr   *wapiStaManager
	log      *logger
	done     chan struct{}
}

func startDebugConsole(port int, staMgr *wapiStaManager, log *logger) (*debugConsole, error) {
	addr := fmt.Sprintf("127.0.0.1:%d", port)
	l, err := net.Listen("tcp", addr)
	if err != nil {
		return nil, fmt.Errorf("debug listen %s: %w", addr, err)
	}

	dc := &debugConsole{
		listener: l,
		staMgr:   staMgr,
		log:      log,
		done:     make(chan struct{}),
	}

	go dc.acceptLoop()
	log.info("调试控制台: %s (telnet %s 连接)", addr, addr)
	return dc, nil
}

func (dc *debugConsole) Close() {
	close(dc.done)
	dc.listener.Close()
}

func (dc *debugConsole) acceptLoop() {
	for {
		select {
		case <-dc.done:
			return
		default:
		}

		conn, err := dc.listener.Accept()
		if err != nil {
			select {
			case <-dc.done:
				return
			default:
				dc.log.warn("debug accept: %v", err)
				continue
			}
		}
		go dc.handle(conn)
	}
}

// parseIface 从 args 中解析可选的 eth1/eth2 前缀, 返回 iface 和剩余 args
func parseIface(args []string) (string, []string) {
	if len(args) > 0 && (args[0] == "eth1" || args[0] == "eth2") {
		return args[0], args[1:]
	}
	return "eth1", args
}

// printStatus 打印指定接口的 STA 状态
func (dc *debugConsole) printStatus(conn net.Conn, iface string) {
	status, err := dc.staMgr.GetStatusEth(iface)
	if err != nil {
		fmt.Fprintf(conn, "%s: 错误: %v\n", iface, err)
		return
	}
	fmt.Fprintf(conn, "[%s]\n", iface)
	fmt.Fprintf(conn, "  模式:   %s\n", status.Mode)
	fmt.Fprintf(conn, "  SSID:   %s\n", status.SSID)
	fmt.Fprintf(conn, "  BSSID:  %s\n", status.BSSID)
	fmt.Fprintf(conn, "  RSSI:   %s dBm\n", status.RSSI)
	fmt.Fprintf(conn, "  速率:   %s Mbps\n", status.BitRate)
	fmt.Fprintf(conn, "  信道:   %s\n", status.Frequency)
	fmt.Fprintf(conn, "  加密:   %s\n", status.Encryption)
}

func (dc *debugConsole) handle(conn net.Conn) {
	defer conn.Close()

	scanner := bufio.NewScanner(conn)
	fmt.Fprintf(conn, "linkd debug console\n输入 help 查看命令\n> ")

	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			fmt.Fprintf(conn, "> ")
			continue
		}

		parts := strings.Fields(line)
		cmd := parts[0]
		args := parts[1:]

		switch cmd {
		case "help":
			fmt.Fprintf(conn, "命令:\n")
			fmt.Fprintf(conn, "  help                    显示帮助\n")
			fmt.Fprintf(conn, "  status [eth1|eth2]      查询 STA 连接状态 (默认两者)\n")
			fmt.Fprintf(conn, "  scan [eth1|eth2] [band] 扫描 AP (默认 eth1, 5g)\n")
			fmt.Fprintf(conn, "  switch [eth1|eth2] <ssid> [enc] [key]  切换\n")
			fmt.Fprintf(conn, "  lock [ssid]             锁定 (缺省显示当前锁)\n")
			fmt.Fprintf(conn, "  unlock                  解除锁定\n")
			fmt.Fprintf(conn, "  config                  显示当前配置\n")
			fmt.Fprintf(conn, "  quit                    断开连接\n")

		case "status":
			iface, _ := parseIface(args)
			if iface == "eth1" || !dc.staMgr.HasEth2() {
				dc.printStatus(conn, "eth1")
			} else {
				dc.printStatus(conn, "eth2")
			}
			// 同时显示锁状态
			lockSSID := dc.staMgr.LockedSSID()
			if lockSSID != "" {
				fmt.Fprintf(conn, "已锁定: %s\n", lockSSID)
			}

		case "scan":
			iface, remaining := parseIface(args)
			band := "5g"
			if len(remaining) > 0 {
				band = remaining[0]
			}
			fmt.Fprintf(conn, "%s: 扫描 %s ...\n", iface, band)
			results, err := dc.staMgr.ScanEth(iface, band)
			if err != nil {
				fmt.Fprintf(conn, "错误: %v\n", err)
			} else {
				fmt.Fprintf(conn, "%-25s %-6s %-4s %s\n", "SSID", "RSSI", "CH", "BSSID")
				for _, r := range results {
					ssid := strings.Trim(r.ESSID, "\"")
					wapi := ""
					if strings.Contains(r.Encryption, "WAPI") {
						wapi = " ★"
					}
					fmt.Fprintf(conn, "%-25s %-6s %-4s %s%s\n",
						ssid, r.RSSI, r.Chan, r.Address, wapi)
				}
				fmt.Fprintf(conn, "共 %d 个 AP\n", len(results))
			}

		case "switch":
			iface, remaining := parseIface(args)
			if len(remaining) < 1 {
				fmt.Fprintf(conn, "用法: switch [eth1|eth2] <ssid> [encryption] [key]\n")
			} else {
				ssid := remaining[0]
				enc := ""
				key := ""
				if len(remaining) >= 2 {
					enc = remaining[1]
				}
				if len(remaining) >= 3 {
					key = remaining[2]
				}
				fmt.Fprintf(conn, "%s: 正在切换到 %s (enc=%s) ...\n", iface, ssid, enc)
				if err := dc.staMgr.ManualSwitch(iface, ssid, enc, key); err != nil {
					fmt.Fprintf(conn, "失败: %v\n", err)
				} else {
					fmt.Fprintf(conn, "切换成功\n")
				}
			}

		case "lock":
			if len(args) < 1 {
				locked := dc.staMgr.LockedSSID()
				if locked != "" {
					fmt.Fprintf(conn, "当前锁定: %s\n", locked)
				} else {
					fmt.Fprintf(conn, "未锁定 (自动切换模式)\n")
				}
			} else {
				ssid := args[0]
				dc.staMgr.Lock(ssid)
				fmt.Fprintf(conn, "已锁定到 %s (劣化不再自动切换)\n", ssid)
				dc.log.info("调试: 锁定到 %s", ssid)
			}

		case "unlock":
			dc.staMgr.Unlock()
			fmt.Fprintf(conn, "已解锁 (恢复自动切换)\n")
			dc.log.info("调试: 解锁")

		case "config":
			c := dc.staMgr.config
			fmt.Fprintf(conn, "CPE eth1:    %s\n", dc.staMgr.clientEth1.baseURL)
			if dc.staMgr.clientEth2 != nil {
				fmt.Fprintf(conn, "CPE eth2:    %s\n", dc.staMgr.clientEth2.baseURL)
			} else {
				fmt.Fprintf(conn, "CPE eth2:    (未配置)\n")
			}
			fmt.Fprintf(conn, "频段:        %s\n", c.Band)
			fmt.Fprintf(conn, "加密:        %s\n", c.Encryption)
			fmt.Fprintf(conn, "首选SSID:    %s\n", c.PreferredSSID)
			fmt.Fprintf(conn, "最低RSSI:    %d\n", c.MinRSSI)
			fmt.Fprintf(conn, "连接超时:    %ds\n", c.ConnectTimeout)

		case "quit", "exit":
			fmt.Fprintf(conn, "bye\n")
			return

		default:
			fmt.Fprintf(conn, "未知命令: %s (输入 help 查看帮助)\n", cmd)
		}
		fmt.Fprintf(conn, "> ")
	}
}
