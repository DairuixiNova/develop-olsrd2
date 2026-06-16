# TCP 多跳 Mesh 优化 — 最终结论

## 测试环境

- 拓扑: GW (RK3568, 6.1.99) → L2 (T153) → L3 (T153)，双跳 IPIP 隧道
- RTT: ~4.5ms
- 双上行冗余: L3 通过 L2 和 L2B 两条路径

## 最终配置

仅需两项，无需任何 sysctl 调优：

```bash
# 隧道: IPIP (点对点 /31)
ip tunnel add tipip1 mode ipip remote <remote> local <local> ttl 64

# CC: CUBIC + beta=614
sysctl -w net.ipv4.tcp_congestion_control=cubic
echo 614 > /sys/module/tcp_cubic/parameters/beta
```

## 性能 (5轮×30s×16流零崩溃)

| 方向 | 单流 | 16流 |
|------|------|------|
| GW → L3 | ~86 Mbps | ~80 Mbps |
| L3 → GW | ~50 Mbps | ~81 Mbps |

UDP 上限 100-110 Mbps，TCP 16 流已达天花板 80%。

## 已证伪的调优 (全部无效或有害)

以下方案已在 6.1 内核上测试确认不应使用：

| 方案 | 结果 |
|------|------|
| tcp_notsent_lowat=131072 | TCP 栈崩溃 |
| tcp_mtu_probing=1 | TCP 栈崩溃 |
| BBR (vs CUBIC) | CUBIC +50% |
| fq qdisc | -36% |
| initcwnd=20 | -58% |
| no timestamps | 无效 |
| MSS 钳制 | 无影响 |
| slow_start_after_idle=0 | 无效 |
| pfifo_fast qdisc | 不组合使用 |

## 部署检查清单

- [ ] GW 内核 >= 6.1 (4.19 有 TCP 稳定性 bug)
- [ ] CONFIG_NET_IPIP=y
- [ ] CONFIG_TCP_CONG_CUBIC=y
- [ ] T153 双上行 IPIP 隧道 (/31)
- [ ] /32 直连路由防 OLSR 劫持
- [ ] olsrd2 多行配置 (单行会解析失败)
- [ ] kill dhcpcd + remove dummy0 on L3
- [ ] GRE 不编译进内核 (IPIP 足够)
