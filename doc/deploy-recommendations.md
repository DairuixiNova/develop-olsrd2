# OLSRd2 Mesh 部署建议 (最终版)

## 隧道

**IPIP** (/31 点对点)。GRE 和 IPIP 性能无差异，IPIP 更稳定。

## TCP

**CUBIC + beta=614**。不要 BBR，不要 notsent_lowat，不要 mtu_probing。

```bash
sysctl -w net.ipv4.tcp_congestion_control=cubic
echo 614 > /sys/module/tcp_cubic/parameters/beta
```

## olsrd2 配置

隧道建好后移除物理 STA 接口，只留 lo + 下行 AP + 隧道：

```ini
# GW
[interface=tipip1]
[interface=tipip2]
[lan_import=wan]
    interface eth1

# L2/L2B
[interface=lo]
[interface=eth0]
[interface=tipip1]
[interface=tipip3]
[lan_import=downlink]
    interface eth0

# L3 (双上行)
[interface=lo]
[interface=eth0]
[interface=tipip1]
[interface=tipip2]
[lan_import=downlink]
    interface eth0
```

## /32 路由

```bash
# L2 示例
ip route add 192.168.10.1/32 dev eth1    # GW
ip route add 10.0.0.109/32 dev eth0      # L3
```

## L3 修复

```bash
killall dhcpcd; ip link del dummy0       # 去干扰
ip addr add 10.0.0.109/24 dev eth2       # 静态 IP
```

## 预期性能

| 方向 | 单流 | 16流 |
|------|------|------|
| GW → L3 | ~86 Mbps | ~80 Mbps |
| L3 → GW | ~50 Mbps | ~81 Mbps |
