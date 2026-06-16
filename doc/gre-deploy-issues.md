# GRE 隧道部署问题记录

## 环境问题

### 1. GW 缺少 nc 命令
- **现象**: `configure_tunnels()` 无法查询 NHDP telnet 服务器
- **根因**: GW (Ubuntu 20.04) 默认没装 netcat
- **解决**: `sudo apt install netcat-openbsd`

### 2. GW 缺少 sshpass 命令
- **现象**: GW 作为跳板 SSH 到节点失败
- **解决**: `sudo apt install sshpass`

### 3. GW REMOTE_TMP 路径问题
- **现象**: `cp /root/olsrd2` 报 No such file
- **根因**: `REMOTE_TMP="~"` — scp 用 cat 用户写到 `/home/cat/`，sudo 执行 cp 时 `~` = `/root/`
- **解决**: 改为 `REMOTE_TMP="/tmp/olsrd2-deploy"` 并 chmod 777

### 4. 串口访问节点
- **现象**: 节点 (192.168.10.x / 10.0.x.x) 不能从本机直接 SSH
- **解决**: 通过 `~/.claude/skills/serial-port/serial_tool.py` 串口技能访问 T153 节点

### 5. timeout 命令缺失
- **现象**: T153 节点上 `timeout` 命令不存在
- **解决**: 使用 `-w` 参数替代 nc 的超时，或用 `& sleep; kill` 模式

## 代码 Bug 修复

### 6. NHDP 输出列解析错误
- **现象**: 隧道 IP 变成 `18.715`（版本号数字）
- **根因**: 代码用 `$6` 取邻居 IP，实际 IP 在 `$2`；`$6` 是度量值
- **修复**: `awk '{print $6}'` → `awk '{print $2}'`

### 7. 隧道接口名超长
- **现象**: `t_gre192_168_10_145` 报 "not a valid ifname"
- **根因**: Linux IFNAMSIZ 限制 15 字符，IP 地址嵌入命名超限
- **修复**: 改为序数命名 `tgre1`, `tgre2`, ...

### 8. 变量转义混淆
- **现象**: heredoc 内 `$(cmd)` 在本地展开而非远程
- **根因**: `do_ssh "..."` 中不带 `\` 的 `$` 在本地 shell 展开
- **修复**: 需要远程展开的用 `\$`，需要本地展开的用 `$`

### 9. sed 在管道 subshell 中失效
- **现象**: `nc | while read; do sed -i ...; done` 配置未更新
- **根因**: 管道右侧的 while 循环在 subshell，变量修改不持久
- **修复**: 先收集数据再操作，或直接用 `cat > file << EOF` 重写配置

## GRE 隧道核心问题

### 10. 热添加/热删除 GRE 接口 ✅ 已修复 (003补丁 v3)

**修复1: 热添加 IP 检测** (`nhdp_interfaces.c`):
`nhdp_interface_add()` 末尾调用 `oonf_rfc5444_reconfigure_interface()` 触发 packet socket 重建和 IP 重检测。

**修复2: 热删除安全保护** (`nhdpinfo.c`):
`_cb_del_iface` 通过 `interf->registered` 标志区分两类接口:
- 配置接口 (`registered=true`): refcount=2 (nhdp + auto_ll4)，拒绝热删除 → "cannot hot-remove"
- hot-add 接口 (`registered=false`): refcount=1，正常删除

**验证结果**:
| 操作 | 结果 |
|------|------|
| `/del_iface tgre1` (配置接口) | "cannot hot-remove" 拒绝 |
| `/add_iface ttest` (热添加) | IP 正确，NHDP 启动 |
| `/del_iface ttest` (热删除) | "Interface removed" 成功 |
| olsrd2 稳定性 | 无崩溃 |

### 11. GRE 端点 IP 不匹配
- **现象**: 隧道 TX 有数据但 RX=0
- **根因**: L2 的 tgre1 local=192.168.10.200 但 GW tgre1 remote=192.168.10.193
- **解决**: 两侧 local/remote 必须严格匹配，优选设备主 IP (192.168.10.x)

### 12. 隧道 IP 子网冲突
- **现象**: 双方 GRE 接口 IP 相同 (10.255.0.1/30)
- **根因**: `local_nr * 1` 而非 `* 4`，/30 需要 4 地址步进
- **修复**: `tun_ip=$((local_nr * 4 - 3))` — tgre1→.1, tgre2→.5, tgre3→.9

### 13. noprefixroute 导致路由缺失
- **现象**: L3 eth2 有 10.0.0.110/24 但 `ip route` 没有 10.0.0.0/24
- **根因**: `ip addr` 输出显示 `noprefixroute` 标志，内核不自动创建子网路由
- **解决**: 手动添加 `ip route add 10.0.0.0/24 dev eth2`

### 14. IP 冲突
- **现象**: L2 eth1 有 10.0.0.110/32，L3 eth2 也有 10.0.0.110/24
- **根因**: 旧 DHCP/IPIP 配置残留，WAPI STA 设备抢占 IP
- **解决**: `ip addr del 10.0.0.110/32 dev eth1`，GRE 端点使用唯一 IP (如 10.0.0.119)

### 15. OLSR 劫持 GRE 外层路由
- **现象**: `ip route get 10.0.1.1` 返回 `via tgre2` 而非 `dev eth1`
- **根因**: OLSR 学到 10.0.1.0/24 路由指向 GRE 隧道，优先级高于内核直连路由
- **修复**: 为每个 GRE 端点 IP 添加 `/32` 直连路由：`ip route add <remote_ip>/32 dev <physical_iface>`
- **影响**: 修复前 L3→L2B 仅 1.6 Mbps，修复后 85.4 Mbps

### 16. OLSR 偏好物理路径走 WAPI AP
- **现象**: GW 到下游子网路由走 `dev eth0`（物理口），被 WAPI AP 过滤
- **根因**: OLSR 同时有物理和 GRE 两条路径，物理路径 metric 更优
- **解决**: GRE 隧道建立后，从 olsrd2 配置中**移除**物理 STA 接口 (eth1/eth2)，只保留 lo + 下行 AP + GRE 隧道

## olsrd2 部署流程问题

### 17. 锁文件阻止重启
- **现象**: 重启后 `Could not acquire application lock`
- **根因**: killall 杀进程后 `/var/run/OLSRd2.lock` 未被清理
- **修复**: restart 前 `rm -f /var/run/OLSRd2.lock`

### 18. nohup 重定向权限
- **现象**: `nohup ... > /var/log/olsrd2.log` Permission denied
- **根因**: `ssh ... "sudo ... > log"` 重定向由 cat 用户 shell 执行
- **修复**: 用 `sudo sh -c '...'` 或 base64 编码传递完整命令


## iperf3 最终测试结果 (6.1内核)

| 方向 | 单流 | 16流 |
|------|------|------|
| GW → L3 | ~86 Mbps | ~80 Mbps |
| L3 → GW | ~50 Mbps | ~81 Mbps |

## 最终配置

仅需:
```bash
sysctl -w net.ipv4.tcp_congestion_control=cubic
echo 614 > /sys/module/tcp_cubic/parameters/beta
```

隧道: IPIP /31。不要 BBR/FQ/notsent_lowat/mtu_probing。

## 内核要求

GW >= 6.1 (4.19有TCP栈bug)。CONFIG_NET_IPIP=y, CONFIG_TCP_CONG_CUBIC=y。

## 待完成

- deploy.sh 改用 IPIP
- gre-meshd 自动化隧道管理
- /32 路由 + noprefixroute 持久化
