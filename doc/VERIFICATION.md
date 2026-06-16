# 全链路验证方案

每次修改 patch 后部署完成，按本方案逐项验证。四项全部通过才算合格。

## 部署

```bash
# 1. 全量编译
rm -rf output/
./scripts/build.sh gw && ./scripts/build.sh node

# 2. 确认节点 USB 路径（USB 路径固定，但建议每次确认）
adb devices -l
# usb:2-1 → L2B, usb:2-2 → L2A, usb:2-3 → L3

# 3. 全节点干净部署（杀掉旧进程 + 清除旧隧道）
./deploy/deploy.sh gw --ip 172.30.154.167 --user cat --pass temppwd
./deploy/deploy.sh node --ip 192.168.10.194
./deploy/deploy.sh node --ip 192.168.10.145
./deploy/deploy.sh node --ip 10.0.0.109 --via root@192.168.10.194

# 4. 等待 60 秒让 NHDP 邻居和 GRE 隧道建立
sleep 60
```

## USB 路径速查 (当前会话)

> 以下为当前 USB 插线对应的映射，重新拔插后需通过 `adb devices -l` + 查 IP 重新确认。

| 节点 | USB 路径 | 示例 ADB 命令 |
|------|----------|---------------|
| L2A | usb:2-2 | `adb -s usb:2-2 shell "<cmd>"` |
| L2B | usb:2-1 | `adb -s usb:2-1 shell "<cmd>"` |
| L3 | usb:2-3 | `adb -s usb:2-3 shell "<cmd>"` |

> **备选**：如果 ADB 不可用，可通过串口访问（`~/.claude/skills/serial-port/serial_tool.py`），详见 CLAUDE.md。

## 验证

> **注意**：T153 节点 (Buildroot) 的 busybox 可能未编译 `nc` applet。以下节点命令使用 `/dev/tcp` 替代。GW (Ubuntu) 有 `nc`，沿用原写法。

### 一、GW（192.168.10.1）

```bash
# NHDP 链路 — 期望 6 条，全部 symmetric
echo "/nhdpinfo json link" | nc -w 2 127.0.0.1 2009 | python3 -c '
import sys,json
links=json.load(sys.stdin).get("link",[])
print(f"links={len(links)}")
for l in links:
    print(l.get("if"), l.get("neighbor_originator"), l.get("link_status"))
'

# 隧道计数器 — 期望 TX > 0（socket 绑定正常）
awk '/tgre/{printf "%s TX=%d RX=%d\n",$1,$2+$10,$3+$11}' /proc/net/dev

# LAN 导入 — 期望包含 0.0.0.0/0
echo "/olsrv2info json lan" | nc -w 2 127.0.0.1 2009 | python3 -c '
import sys,json
for l in json.load(sys.stdin).get("lan",[]):
    print(l.get("lan"), "dist:", l.get("domain_distance"))
'

# underflow — 期望 0
grep -c "underflow\|overflow" /var/log/olsrd2.log

# 进程 — 期望 olsrd2 + gre-meshd 都在
pidof olsrd2 gre-meshd

# 命令可用性 — 期望包含 add_iface
echo help | timeout 3 nc 127.0.0.1 2009 | grep -c add_iface

# Hello 发送（tgre）— 期望 unicast=1 ptp=1
grep "Hello if=tgre" /var/log/olsrd2.log | tail -2

# P2P mc4 — 期望 result=0 (ok)
grep "P2P mc4 if=tgre" /var/log/olsrd2.log | tail -2
```

### 二、L2A（usb:2-2, WAPI 192.168.10.194）

```bash
# NHDP — 期望 7 条，全部 symmetric
adb -s usb:2-2 shell "exec 3<>/dev/tcp/127.0.0.1/2009; echo '/nhdpinfo json link' >&3; cat <&3" | python3 -c '
import sys,json
links=json.load(sys.stdin).get("link",[])
print(f"links={len(links)}")
for l in links:
    print(l.get("if"), l.get("neighbor_originator"), l.get("link_status"))
'

# TC 转发 GW — 期望 YES flood_mpr=1 sym=2
adb -s usb:2-2 shell "grep 'TC fwd.*192.168.10.1' /var/log/olsrd2.log | tail -1"

# flood v4 tgre — 期望 flood=yes v4=1
adb -s usb:2-2 shell "grep 'flood_target if=tgre.*224' /var/log/olsrd2.log | tail -2"

# GW TC node — 期望 virtual=false, ANSN > 0
adb -s usb:2-2 shell "exec 3<>/dev/tcp/127.0.0.1/2009; echo '/olsrv2info json node' >&3; cat <&3" | python3 -c '
import sys,json
for n in json.load(sys.stdin).get("node",[]):
    if n.get("node") == "192.168.10.1":
        print("ANSN:", n.get("node_ansn"), "virtual:", n.get("node_virtual"))
'

# GW attached_network — 期望包含 0.0.0.0/0
adb -s usb:2-2 shell "exec 3<>/dev/tcp/127.0.0.1/2009; echo '/olsrv2info json attached_network' >&3; cat <&3" | python3 -c '
import sys,json
for a in json.load(sys.stdin).get("attached_network",[]):
    if a.get("node") == "192.168.10.1":
        print(a.get("attached_net"))
'

# underflow — 期望 0
adb -s usb:2-2 shell "grep -c 'underflow\|overflow' /var/log/olsrd2.log"

# 隧道计数器 — 期望 TX > 0
adb -s usb:2-2 shell "awk '/tgre/{printf \"%s TX=%d\\n\",\$1,\$2+\$10}' /proc/net/dev"

# 命令可用性
adb -s usb:2-2 shell "exec 3<>/dev/tcp/127.0.0.1/2009; echo help >&3; head -20 <&3 | grep -c add_iface"
```

### 三、L2B（usb:2-1, WAPI 192.168.10.145）

同 L2A 验证项，将 `usb:2-2` 替换为 `usb:2-1`。

```bash
# 快速验证（NHDP + underflow + 命令可用性）
adb -s usb:2-1 shell "exec 3<>/dev/tcp/127.0.0.1/2009; echo '/nhdpinfo json link' >&3; cat <&3" | python3 -c '
import sys,json
links=json.load(sys.stdin).get("link",[])
print(f"links={len(links)}")
for l in links:
    print(l.get("if"), l.get("neighbor_originator"), l.get("link_status"))
'
adb -s usb:2-1 shell "grep -c 'underflow\|overflow' /var/log/olsrd2.log"
adb -s usb:2-1 shell "exec 3<>/dev/tcp/127.0.0.1/2009; echo help >&3; head -20 <&3 | grep -c add_iface"
```

### 四、L3（usb:2-3, 下游 10.0.2.0/24）

```bash
# NHDP — 期望 6 条，全部 symmetric
adb -s usb:2-3 shell "exec 3<>/dev/tcp/127.0.0.1/2009; echo '/nhdpinfo json link' >&3; cat <&3" | python3 -c '
import sys,json
links=json.load(sys.stdin).get("link",[])
print(f"links={len(links)}")
for l in links:
    print(l.get("if"), l.get("neighbor_originator"), l.get("link_status"))
'

# proto100 路由 — 期望包含 default + 172.30.154.0/24 + 192.168.10.1
adb -s usb:2-3 shell "ip route show proto 100"

# 公网连通 — 期望 0% loss
adb -s usb:2-3 shell "ping -c 2 -W 2 8.8.8.8"

# GW TC node — 期望 virtual=false, ANSN > 0
adb -s usb:2-3 shell "exec 3<>/dev/tcp/127.0.0.1/2009; echo '/olsrv2info json node' >&3; cat <&3" | python3 -c '
import sys,json
for n in json.load(sys.stdin).get("node",[]):
    if n.get("node") == "192.168.10.1":
        print("ANSN:", n.get("node_ansn"), "virtual:", n.get("node_virtual"))
'

# GW attached_network — 期望包含 0.0.0.0/0 + 172.30.154.0/24
adb -s usb:2-3 shell "exec 3<>/dev/tcp/127.0.0.1/2009; echo '/olsrv2info json attached_network' >&3; cat <&3" | python3 -c '
import sys,json
for a in json.load(sys.stdin).get("attached_network",[]):
    if a.get("node") == "192.168.10.1":
        print(a.get("attached_net"))
'

# underflow — 期望 0
adb -s usb:2-3 shell "grep -c 'underflow\|overflow' /var/log/olsrd2.log"

# 隧道计数器
adb -s usb:2-3 shell "awk '/tgre/{printf \"%s TX=%d\\n\",\$1,\$2+\$10}' /proc/net/dev"

# 命令可用性
adb -s usb:2-3 shell "exec 3<>/dev/tcp/127.0.0.1/2009; echo help >&3; head -20 <&3 | grep -c add_iface"
```

## 通过标准（四项全部满足）

| 检查项 | GW | L2A | L2B | L3 |
|--------|----|----|-----|-----|
| NHDP 链路 | 6 sym | 7 sym | 7 sym | 6 sym |
| tgre TX > 0 | ✅ | ✅ | ✅ | ✅ |
| GW TC node ANSN>0, virtual=false | - | ✅ | ✅ | ✅ |
| GW attached 0.0.0.0/0 | 已导入 | 已收到 | 已收到 | 已收到 |
| TC fwd GW YES | - | ✅ | ✅ | - |
| flood v4 tgre flood=yes | - | ✅ | ✅ | - |
| underflow = 0 | ✅ | ✅ | ✅ | ✅ |
| ping 8.8.8.8 | - | - | - | ✅ |
| `/add_iface` 可用 | ✅ | ✅ | ✅ | ✅ |

## 已知问题与诊断日志

以下日志 key 可用于快速定位问题：

| 日志 key | 含义 |
|----------|------|
| `TC fwd YES/NO` | TC 转发决策及 flood_mpr/sym 状态 |
| `flood_target if=tgre` | tgre 口 IPv4 flooding 是否开启 |
| `MPR TLV` | MPR flooding bit 是否被对端设置 |
| `underflow` | `neigh->symmetric` 被异常递减 |
| `Address not available` | socket 绑定到不存在 IP（旧隧道残留） |
| `No such device` | socket 绑定到已删除接口 |
| `Hello if=tgre` | tgre 口 Hello 发送情况（ipv4= 为 - 说明 local_ipv4 未设置） |
| `P2P mc4 if=tgre result=` | P2P 组播发送结果（0=ok） |
