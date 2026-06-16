# TCP CUBIC 调优结果

## 有效 (仅两项)

```bash
sysctl -w net.ipv4.tcp_congestion_control=cubic
echo 614 > /sys/module/tcp_cubic/parameters/beta
```

## 性能 (6.1内核, IPIP双上行, 5轮×30s×16流零崩溃)

| 方向 | 单流 | 16流 |
|------|------|------|
| GW → L3 | ~86 Mbps | ~80 Mbps |
| L3 → GW | ~50 Mbps | ~81 Mbps |

## 已证伪 (全部无效或导致崩溃)

notsent_lowat, mtu_probing, BBR, fq, initcwnd, no timestamps, MSS, slow_start_after_idle, pfifo_fast
