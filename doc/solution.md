# olsrd2 WAPI Mesh 组网方案

## 问题与解决

| 问题 | 根因 | 解决方案 |
|------|------|---------|
| 组播淹塞 WiFi | NHDP Hello 组播 (224.0.0.109) 用 WiFi 最低速率，多节点淹死芯片 | `unicast_hello=true` — 有邻居后走单播 |
| WAPI AP L3 过滤 | AP 只转发 dst=192.168.10.x 的 IP 包，10.0.x.x 被丢弃 | GRE 隧道封装 |
| 跨子网互通 | GW/开发机无法访问下行子网 | GRE 隧道 + olsrd2 mesh 路由 |

## 组网架构

```
GW (192.168.10.1) ← WAPI AP → L2 (192.168.10.x) ← GRE → L3 ← GRE → L4 ...
                                    ↕ olsrd2 mesh ↕
```

- **GW ↔ L2**：同 WAPI AP 下，192.168.10.x 直通，无需隧道
- **L2 ↔ L3/L4**：WAPI STA 链路，建 GRE 隧道
- **L3 ↔ L4**：逐级建 GRE 隧道
- **olsrd2**：跑在 GRE 隧道口上，全三层 mesh 路由

## 隧道方案

**选择 GRE (proto 47)，不选 IPIP (proto 4)。**

| | GRE | IPIP |
|---|---|---|
| 吞吐(vs 直连) | 156 Mbps (+3%) | 109 Mbps (-28%) |
| 头部开销 | 24 字节 | 20 字节 |
| WAPI 芯片 | **硬件加速** | 软件处理 |
| 内核支持 | T153 5.10 支持，GW 需编译 | 同 |

## 配置

### olsrd2 (node)

```ini
[interface=eth0]
unicast_hello   true
[interface=eth1]
unicast_hello   true
[interface=eth2]
unicast_hello   true

[lan_import=downlink]
    interface eth0
```

### deploy.sh 自动化

- 部署后等待 NHDP 收敛
- 扫描 symmetric 邻居，对 10.0.x.x 链路建 GRE 隧道
- 旧隧道自动清理
- 隧道口加入 olsrd2 配置并重启

## 待完成

- [ ] GW 编译 GRE 内核模块 (CONFIG_NET_IP_GRE=m)
- [ ] GW 自动建隧道到直连 L2
- [ ] deploy.sh 集成 GRE 隧道自动化

## 测试数据 (L2B↔L3, WiFi 空口)

| 方案 | 吞吐 | 延时 | 丢包 |
|------|------|------|------|
| 直连 | 151 Mbps | 2.63ms | 0% |
| GRE | 156 Mbps | 2.80ms | 0% |
| IPIP | 109 Mbps | 2.80ms | 0% |

## 链路热加入 / 热退出

olsrd2 不支持运行时动态添加接口。但重启时间 <3 秒，路由在 5-10 秒内收敛。

流程：
1. 监控 NHDP neighbor 变化（周期性轮询 `/nhdpinfo link`）
2. 检测到新 neighbor → 建 GRE 隧道 → 更新 olsrd2.conf → killall + 重启
3. 检测到 neighbor 消失 → 删隧道 → 更新配置 → 重启

重启期间通信短暂中断 2-3 秒，不影响 mesh 整体可用性。后续可考虑写独立 daemon 来管理此流程。
