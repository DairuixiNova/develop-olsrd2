# IPIP 隧道 NHDP 邻居发现问题

## 现象

IPIP 隧道上 NHDP 邻居冷启动时无法被发现。具体表现：
- L2/L2B 的 olsrd2 日志持续报 `Cannot send UDP packet to 224.0.0.109:269: No such device (19)`，周期 2 秒（= NHDP hello interval）
- NHDP telnet 查询不显示对应隧道口上的邻居
- 隧道本身 ping 正常，说明隧道工作正常

## 根因

1. IPIP 隧道是点对点接口，不支持组播
2. NHDP 默认使用组播 (224.0.0.109:269, LL-MANET-Routers) 发送冷启动 Hello
3. packet_socket 在 IPIP 隧道口上发送组播时报 ENODEV，Hello 发不出去
4. 002-unicast-hello 补丁的 `unicast_hello` 默认关闭 (false)，只能在已有邻居后才切单播
5. 鸡生蛋问题：冷启动没邻居 → 必须发组播 → 组播发不出 → 永远没邻居

## 为什么 GW↔L2 可以工作

GW 和 L2/L2B 之间的 IPIP 隧道（通过 WAPI AP 192.168.10.x）在 olsrd2 冷启动前创建，配置文件中包含隧道口，也能正常发现邻居。具体原因待进一步排查，可能跟接口创建时序或内核版本差异（GW 6.1 vs Node 5.10）有关。

## 解决方法

**重建隧道（olsrd2 运行时热添加）：**

1. 删除隧道：`ip link del tipipX`
2. 重新创建隧道：`ip tunnel add tipipX mode ipip remote <peer> local <self> ttl 64`
3. 配置隧道 IP：`ip link set tipipX up && ip addr add <ip>/31 dev tipipX`
4. 添加 /32 路由：`ip route add <peer>/32 dev <physical-iface>`
5. 热添加接口：`echo "/add_iface tipipX" | nc -w 1 127.0.0.1 2009`

关键步骤是第 5 步 — 通过 003-hot-iface 补丁的 `/add_iface` 命令在 olsrd2 运行时动态添加接口，能正确处理 packet_socket 绑定。

注意：`/del_iface` 只能删除热添加的接口，对 olsrd2.conf 中配置的接口会拒绝（安全机制，返回 "cannot hot-remove"）。因此需要手动 `ip link del` 删除隧道。

## 残留告警

即使邻居建立后（状态 symmetric），日志中仍会持续出现 `Cannot send UDP packet to 224.0.0.109:269: No such device` 警告（每 2 秒）。这是因为 002-unicast-hello 补丁在 `unicast_hello=false` 时，冷启动分支仍尝试组播。不影响已建立的 unicast hello 通信，但会刷日志。
