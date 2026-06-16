# 部署指南

重新烧录系统后的完整部署流程。本文件供 AI 阅读，按步骤执行。

## 固定信息

| 项目 | 值 |
|------|-----|
| GW 管理 IP | 动态变化，需要确认 |
| GW 用户/密码 | cat / temppwd |
| Node 用户/密码 | root / temppwd |
| GW 二进制 | `output/gw/olsrd2` (aarch64) |
| Node 二进制 | `output/node/olsrd2` (armv7l) |
| deploy.conf | `deploy/deploy.conf`，每次部署前需更新 GW_IP |

## 节点角色与子网分配

| 角色 | 下游子网 | 说明 |
|------|---------|------|
| L2A | 10.0.0.0/24 | WAPI AP 直连，eth0 AP，eth1 STA |
| L2B | 10.0.1.0/24 | WAPI AP 直连，eth0 AP，eth1 STA |
| L3 | 10.0.2.0/24 | 双上行：eth1 STA→L2B, eth2 STA→L2A, eth0 AP |

## 部署流程

### 第一步：编译

```bash
rm -rf output/
./scripts/build.sh gw && ./scripts/build.sh node
```

### 第二步：确定拓扑

**三个 T153 节点通过 USB 连接，USB 路径固定不变（usb:2-1、usb:2-2、usb:2-3），但各路径对应哪个节点需通过 IP 确认。**

```bash
# 列出所有 ADB 设备及其 USB 路径
adb devices -l

# 对每个 USB 路径，拉起 eth1 后查询 IP 来识别节点身份
for usb in usb:2-1 usb:2-2 usb:2-3; do
  echo "=== $usb ==="
  adb -s $usb shell "ip link set eth1 up 2>/dev/null; sleep 2; ifconfig eth1 2>/dev/null | grep 'inet addr'; ifconfig eth0 2>/dev/null | grep 'inet addr'"
done
```

**通过 eth1 的 WAPI IP（192.168.10.x）识别 L2 节点。通过 eth0 下游 IP（10.0.x.1）辅助确认。** 如果 ADB 设备不响应，尝试重插 USB 或重启开发板后重新执行 `adb kill-server && adb start-server`。

> **备选**：如果 ADB 不可用，可通过串口访问（`~/.claude/skills/serial-port/serial_tool.py`），详见 CLAUDE.md。

N 个节点有 N 个不同的 WAPI IP，部署时各有不同的 `--ip` 参数。L3 没有 WAPI IP，通过 eth0 的 link-local 地址或下游 IP 确认。

### 第三步：确认 GW IP

GW 管理口 IP 可能变化，需要用户告知。确认后更新 `deploy/deploy.conf`：

```bash
sed -i 's/GW_IP=.*/GW_IP=<新IP>/' deploy/deploy.conf
```

### 第四步：部署 GW

```bash
./deploy/deploy.sh gw
```

### 第五步：部署 L2 节点

L2 节点有 WAPI IP，GW 可以直接 SSH 到它们。部署前需要在 GW 上清理旧 host key（如果节点重烧过）：

```bash
ssh cat@<GW_IP> "ssh-keygen -f ~/.ssh/known_hosts -R <WAPI_IP>"
```

然后部署：

```bash
# L2A（eth0 下行 10.0.0.0/24）
./deploy/deploy.sh node --ip <L2A_WAPI_IP> --subnet 10.0.0.0/24

# L2B（eth0 下行 10.0.1.0/24）
./deploy/deploy.sh node --ip <L2B_WAPI_IP> --subnet 10.0.1.0/24
```

### 第六步：部署 L3

L3 没有 WAPI IP，需要通过 L2A 的 eth0 子网访问。先等 L2A 部署完成（eth0 dnsmasq 启动后 L3 会拿到 10.0.0.x IP）。

从 L2A 尝试 SSH 到 L3 找到它的 IP：

```bash
ssh cat@<GW_IP> "ssh root@<L2A_WAPI_IP> 'sshpass -p temppwd ssh -o StrictHostKeyChecking=no -o ConnectTimeout=3 root@10.0.0.119 echo ok'"
```

如果 10.0.0.119 不通，通过 ADB 查看 L3 的实际 IP：
```bash
adb -s <L3_USB> shell "ifconfig eth2 2>/dev/null | grep 'inet addr'; ifconfig eth1 2>/dev/null | grep 'inet addr'; ifconfig eth0 2>/dev/null | grep 'inet addr'"
```

确认 IP 后部署：

```bash
./deploy/deploy.sh node --ip <L3_eth2_IP> --subnet 10.0.2.0/24 --via root@<L2A_WAPI_IP>
```

### 第七步：验证

等 40 秒让 NHDP 和 GRE 建立：

```bash
# GW NHDP sym 数量（期望 >=4）
ssh cat@<GW_IP> 'echo /nhdpinfo link | nc 127.0.0.1 2009 | grep -c sym'

# L3 ping 外网（期望 0% loss）
adb -s <L3_USB> shell "ping -c 3 8.8.8.8"
```

## 当前拓扑（2026-06-02 部署记录）

| 节点 | WAPI IP | 下游子网 | USB 路径 |
|------|---------|----------|----------|
| GW | 172.30.154.142 | - | SSH |
| L2A | 192.168.10.194 | 10.0.0.0/24 | usb:2-2 |
| L2B | 192.168.10.145 | 10.0.1.0/24 | usb:2-1 |
| L3 | 10.0.0.119 | 10.0.2.0/24 | usb:2-3 |

**注意：以上 IP 和 USB 路径映射为当前部署快照，每次重新拔插后需按第二步重新确认 USB 路径对应的节点身份。**
