# GRE 隧道 NHDP 链路不建立问题 — 调试报告

## 问题描述

全节点 GRE 隧道在内核层正常（`ip addr show` 可见 `10.254.x.x/31`），双向 ping 通，但 `olsrd2` 的 NHDP 不在 tgre 接口上建立链路（`/nhdpinfo link` 中无 tgre 条目）。

这导致 linkd 无法通过监测 tgre 链路状态来感知 WAPI 无线劣化。

## 受影响组件

| 组件 | 文件 | 说明 |
|------|------|------|
| gre-meshd | `daemons/gre-meshd/gre-meshd.go` | 负责创建隧道 + 调用 `/add_iface` |
| /add_iface | `src/nhdp/nhdpinfo/nhdpinfo.c` (003-hot-iface.patch) | 运行时加入 NHDP 接口 |
| NHDP writer | `src/nhdp/nhdp/nhdp_writer.c` (002-unicast-hello.patch) | P2P 单播 Hello 发送 |
| P2P flooding | `src/nhdp/nhdp/nhdp_interfaces.c` (007-p2p-flood-ipv4.patch) | P2P 接口 IPv4 flooding 强制设置 |

## 根因分析（共 4 个）

### 1. gre-meshd daemon 未调用 /add_iface

**现象**：`/add_iface` 在 olsrd2 日志中出现 0 次。

**原因**：gre-meshd 使用持久 TCP 连接查询 NHDP JSON。olsrd2 telnet 每条命令后关闭连接，gre-meshd 的 `ensureConn()` 见 `conn != nil` 直接复用死连接。

**修复**（已提交 `ff35c03b`）：
```go
// gre-meshd.go ensureConn
func (tc *telnetClient) ensureConn() error {
    if tc.conn != nil {
        tc.conn.Close()
        tc.conn = nil
    }
    return tc.dial()
}
```

**调试方法**：前台运行 `gre-meshd --debug` 观察是否有 `/add_iface tgreX: OK` 输出。

### 2. 恢复的隧道未加入 olsrd2

**现象**：gre-meshd 重启后发现旧隧道（内核层残留），只记录不调 `/add_iface`。

**修复**（已提交 `e22d2175`）：启动恢复后遍历 `knownTunnels` 逐一调 `/add_iface`。

### 3. /add_iface 的 multicast 配置被 config DB 空值覆盖

**现象**：`/add_iface` 正确设置 `multicast_v4=224.0.0.109`，但 `nhdp_interface_apply_settings` 触发 `rfc5444_if_change` 回调，该回调从 config DB 加载配置（为空），覆盖手动设置。组播 socket 被移除，NHDP reader 无法收包。

**验证方法**：
```bash
# 检查组播 socket 是否存在
ss -ulpn | grep 'tgre.*224.0.0.109'
# 如果没有，说明被覆盖了
```

**修复**（已提交 `15bb3f68`）：
```c
// nhdpinfo.c _cb_add_iface 末尾
oonf_rfc5444_reconfigure_interface(nhdp_if->rfc5444_if.interface, NULL);
nhdp_interface_apply_settings(nhdp_if);
// apply_settings 后重新设置 multicast 并 reconfigure
netaddr_from_string(&...->_socket_config.multicast_v4, "224.0.0.109");
netaddr_from_string(&...->_socket_config.multicast_v6, "ff02::6d");
oonf_rfc5444_reconfigure_interface(nhdp_if->rfc5444_if.interface, NULL);
```

### 4. tgre Hello 以 ptp=0 ipv4=- 发送（已修复 ✅）

**现象**：手动 `/add_iface` 后 socket 正确创建，Hello 在 tgre 上发送，但 NHDP link 不建立。tcpdump 只看到出站包，无对端回包。L2B 侧日志显示：

```
Hello if=tgre0 unicast=1 ptp=0 ipv4=- any_link=0
```

**ptp=0** — 未识别为 P2P 接口。**ipv4=-** — 未绑定 IPv4 地址。

**原因分析**：`_cb_add_iface`（nhdpinfo.c）调用 `nhdp_interface_apply_settings` → 同步执行 `_cb_interface_event`，此时 os_interface 的 netlink 异步数据（link flags + IP 地址）尚未到达，`if_listener->data->flags.up` 为 false，地址处理被跳过，`local_ipv4` 保持 INVALID。os_interface 的 200ms 延迟回调（`_cb_delayed_interface_changed`）虽然会触发，但 `os_if_listener.if_changed` 为 NULL，不会调用 NHDP 的 `_cb_interface_event` 更新状态。到 1000ms hello timer 触发时，`local_ipv4` 仍然是无效的。

**修复**（`007-p2p-flood-ipv4.patch`）：
```c
// nhdp_interfaces.c: 新增 _cb_os_interface_changed 回调
static int
_cb_os_interface_changed(struct os_interface_listener *listener) {
    struct nhdp_interface *nhdp_if;
    nhdp_if = container_of(listener, struct nhdp_interface, os_if_listener);
    _cb_interface_event(&nhdp_if->rfc5444_if, false);
    return 0;
}

// nhdp_interface_add: 注册回调
interf->os_if_listener.if_changed = _cb_os_interface_changed;
```

os_interface 的 netlink 数据到达后会触发 `_cb_os_interface_changed` → `_cb_interface_event`，此时 `data->flags.up` 为 true，IP 地址已就绪，`local_ipv4` 被正确设置。

## 当前状态

| 问题 | 状态 |
|------|------|
| gre-meshd ensureConn | ✅ 已修复 |
| 恢复隧道 /add_iface | ✅ 已修复 |
| multicast 被覆盖 | ✅ 已修复 |
| ptp=0 ipv4=- | ✅ 已修复 |

手动 `/add_iface` + 双端都加入后，Hello 对发正常（tcpdump 可验证），但 `ptp=0 ipv4=-` 导致 NHDP writer 使用组播回退而非 P2P 单播，对端 reader 无法正确 link matching。

## 建议修复方向

在 `_cb_add_iface`（nhdpinfo.c）中，设置 `unicast_hello` 等属性后，显式调用 `nhdp_interface_update_status(nhdp_if)` 强制刷新 P2P 状态。或者检查 007 patch 的 `nhdp_interface_update_status` 中 `use_ipv4_for_flooding` 和 `dualstack_af_type` 的设置逻辑是否覆盖了热添加接口。
