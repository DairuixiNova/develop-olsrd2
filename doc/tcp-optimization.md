# TCP 多跳吞吐优化 — 结论

## 最终配置

仅需 CUBIC + beta=614，IPIP /31 隧道。

## 测试结果 (6.1内核, 5轮零崩溃)

| 方向 | 单流 | 16流 |
|------|------|------|
| GW → L3 | ~86 Mbps | ~80 Mbps |
| L3 → GW | ~50 Mbps | ~81 Mbps |

UDP 上限 100-110 Mbps。16 流已达天花板。

## 全方案测试结果

| 方案 | 结果 |
|------|------|
| CUBIC+beta=614 | ✅ 最终采用 |
| 16流并行 | ✅ L3→GW +60% |
| IPIP vs GRE | 无差异 |
| 双上行 | 冗余，轻微减速 |
| BBR | CUBIC -50% |
| notsent_lowat | ❌ 6.1内核 TCP崩溃 |
| mtu_probing | ❌ 6.1内核 TCP崩溃 |
| fq qdisc | -36% |
| initcwnd | -58% |
| no timestamps | 无效 |
| MSS | 无效 |
