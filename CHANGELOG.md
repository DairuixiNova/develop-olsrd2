# 版本更新历史

## v0.2.1 (2026-06-02)

**GRE 隧道路由优先级修复**

### 修复

- **路由走 WAPI AP 而非 GRE 隧道导致跨子网不通** — 到同一邻居同时存在 WAPI (eth) 和 GRE 隧道 (tgre) 链路时，OLSR 选路基于 metric 不区分接口类型，metric 相近时 WAPI 路径被选中。但 WAPI AP 做 L3 过滤仅转发 192.168.10.x 段流量，非该网段的跨子网数据包被拦截。修复：`_recalculate_neighbor_metric()` 中，选出 `best_out_link` 后追加检查——如果 best 不是 `tgre` 前缀但存在 `tgre` 链路到同一邻居，优先用 GRE 隧道

### 改进

- **008-p2p-mpr-fallback.patch** — 新增 20 行 GRE 隧道优先逻辑，仅在同一邻居双链路场景介入，GRE down 时自动回退 WAPI

---

## v0.2.0 (2026-06-02)

**linkd 链路监控守护进程 + ADB 直连部署 + 文档体系**

### 新增

- **WAPI CPE 管理网段过滤** — `005-exclude-linklocal-acl.patch` 新增 `192.168.71.0/24` 地址过滤，WAPI CPE 管理 IP 不进入 olsrd2 地址树，管理网段与 mesh 路由域隔离
- **ADB 直连部署** — `deploy.sh` 新增 `--adb <usb>` 参数，通过 USB 直连 T153 节点部署，无需 GW 跳板。USB 路径固定不变 (`usb:2-1`=L2B, `usb:2-2`=L2A, `usb:2-3`=L3`)，自动检测设备 IP，`adb push` 传文件 + `adb shell` 执行命令。SSH 跳板模式保留，两种模式并存
- **`doc/DEPLOY.md`** — 部署指南：编译→拓扑确认→部署→验证的完整流程，含 ADB 设备识别和子网分配
- **`doc/VERIFICATION.md`** — 全链路验证方案：GW/L2A/L2B/L3 逐项检查清单、通过标准表、诊断日志速查
- **`doc/wapi-cpe-api.md`** — WAPI CPE 管理后台 API 逆向文档 (登录/扫描/连接/状态查询)
- **`daemons/linkd/`** — 链路监控守护进程, 合并 link-monitord 和 sta-manager 为一个 Go 二进制
  - `main.go` — 主入口, 配置加载 (key=value), telnet 客户端, NHDP JSON 轮询, 信号处理
  - `monitor.go` — 劣化检测器: 滑动窗口 5 次 (10s), domain_metric_in_raw > 50M 连续 3 次触发
  - `staman.go` — StaManager 接口 + stubStaManager + wapiStaManager (扫描/切换/lock)
  - `wapi.go` — WAPI CPE HTTPS 客户端: 登录(MD5)/扫描/连接/状态轮询/登出
  - `debug.go` — TCP 调试控制台: scan/switch/lock/unlock/status/config 命令
  - `linkd.conf` — 配置文件模板
  - `linkd.service` — systemd 单元文件
- **`doc/wapi-cpe-api.md`** — WAPI CPE 管理后台 API 逆向文档 (登录/扫描/连接/状态查询)
- **调试控制台** — `nc 127.0.0.1 <port>` 手动控制 STA 连接, 支持 lock/unlock 固定 AP

---

## v0.1.2 (2026-05-24)

**use-after-free 崩溃修复 + 补丁管理增强**

### 修复

- **`_cb_interface_event` 未初始化 `interf` 变量导致 SIGSEGV** — GCC aarch64 将未初始化指针优化为 NULL，`container_of(NULL)` 计算出的地址访问时崩溃。修复：将 `container_of` 赋值移到实际使用前，使编译器正确跟踪初始化路径
- **`nhdp_interface_remove` link 清理不完整** — 原有的 `list_remove` 只从接口链表摘除 link，未从 neighbor 的 `_links` 链表移除。当邻居随后被释放时遍历残留 `_links` 导致 `avl_remove` 崩溃。修复：改用 `nhdp_db_link_remove` 彻底清理；过程中还修复了 avl tree 移除时机（必须先移除再触发事件，避免查找到正在释放的接口）和 vtime/heard_time timer 提前停止（防止 timer 触发后访问已释放接口）
- **`oonf_rfc5444_remove_interface` 回调 use-after-free** — 当 `_refcount > 1` 时函数提前返回，但 `_change_callback` 仍在框架的 listener 链表中，接口释放内存后回调触发访问野指针。修复：将 listener 链表移除和 callback 反注册移到 `_refcount` 检查之前，无论走哪个分支都保证回调先被移除
- **`_cb_interface_changed` 防御已释放接口** — 回调触发时通过 `config.user` 自引用指针判断接口内存是否已被释放或重用，防止访问无效的 `_socket` 成员
- **`oonf_packet_remove_managed` 双重回调移除** — socket 关闭标志触发 `_cb_delayed_change` 再触发 `_cb_interface_changed`，原逻辑只在 socket 关闭前移除一次回调。修复：socket 关闭前后各移除一次，配合 `_cb_delayed_change` 的 NULL 检查防止重复触发
- **`/del_iface` 重复 `oonf_packet_remove_managed` 调用导致崩溃（第一轮修复）** — `_cb_del_iface` 显式调用 `oonf_packet_remove_managed` 后，`nhdp_interface_remove` 内部的 `oonf_rfc5444_remove_interface` 会再次调用，形成 double-cleanup。快速 del/add 时第二次调用命中已拆除的 socket 导致崩溃。修复：`_cb_del_iface` 改为只停止 hello timer + 清空 socket config，由 `nhdp_interface_remove` 统一处理 socket 清理，避免双重释放
- **`/del_iface` 重复 `oonf_packet_remove_managed` 调用导致崩溃（第二轮修复）** — 第一轮修复后仍存在另一条路径：回调触发 `_apply_managed` → `_cb_interface_changed` → `oonf_packet_remove_managed`，造成同一个 managed 被两次关闭。修复：回调移除后对 `cb_settings_change` 置 NULL，后续回调不再触发

### 新增

- **回调生命周期诊断日志** — `oonf_packet_socket` 中每个 `_apply_managed` 回调注册和 `oonf_packet_remove_managed` 回调移除都输出 WARN 日志，记录接口名、指针地址、changed 状态，方便对比 ADD/REMOVE 配对
- **NHDP Reader Link 处理诊断日志** — `nhdp_reader.c` 的 Link pre_pass、post_vtime、post_hyst 各阶段输出 WARN 日志，追踪 link matching 过程
- **`nhdp_interface_remove` 分步诊断日志** — 接口释放 step1~step7 每步输出 WARN，定位崩溃发生在哪个阶段

### 改进

- **`patch.sh` 增强** — `create --force` 增加 apply 前置检查（未 apply 时拒绝并提示正确流程）、`--dry-run` 预览模式、diffstat 新旧文件数/行数对比、文件数减少时醒目警告

---

## v0.1.1 (2026-05-23 ~ 2026-05-24)

**热添加接口完善 + P2P 路由修复 + 新增 006/007/008/009 patch**

### 修复

- **`/add_iface` 导致 telnet 周期性挂起** — 通过 telnet 控制台调用 `/add_iface` 时会触发 `nhdp_interface_add` → 默认配置触发 `os_interface_get_bindaddress` 内部 `malloc`，而 telnet 线程未持有主循环锁导致竞争。修复：在 `_cb_add_iface` 中预先构造好 `_socket_config`（组播地址、bindto ACL）并调用 `oonf_rfc5444_configure_interface`，绕过配置数据库的 `malloc` 路径；同时使用独立一次性 TCP 连接发送 `/add_iface`/`/del_iface` 命令，避免与 JSON 轮询共享持久连接
- **GRE 隧道热添加后 NHDP Hello 不发送** — P2P 接口走 unicast_hello 路径时创建了无绑定的 unicast target socket，sendto 走默认路由而无法到达对端。修复：
  - P2P 接口改用 multicast4 target 发送 Hello（GRE 隧道会将组播封装为单播传输），`_cb_addMessageHeader` 和 `_cb_addMessageTLVs` 对 unicast target 放行
  - `_add_iface` 时显式初始化 `_socket_config` 的 `interface`、`multicast_v4`、`bindto.accept_default` 字段
  - `_apply_managed` 中增加 `os_interface_get` 回退：当 listener callback 因 netlink 事件延迟未触发时，直接查询 OS 接口数据确保 `SO_BINDTODEVICE` 被正确设置
- **多网口节点组播回环** — WAPI AP 可能将 eth0 发出的组播反射到 eth1，导致节点收到 src 为本机 IP 的 Hello，link matching 时 `link_bindto` 指向本机，后续处理异常。修复：nhdp_reader 收到 Hello 时检查 src 是否等于本机任意接口 IP，是则跳过（006 patch）
- **gre-meshd 三个 bug** — telnet 持久连接被 JSON 轮询和 `/add_iface` 共享导致响应混乱（500ms 超时截断、broken pipe）；启动扫描隧道 `/32` 路由匹配只搜索 `10.255.x.x` 前缀，GW originator 为 `192.168.x.x` 时找不到；`build.sh` 和 `deploy.sh` 因 CMake 缓存或 timestamp guard 导致二进制不更新。修复：`/add_iface`/`/del_iface` 改独立 TCP 连接；扫描正则改为匹配任意 IPv4 `/32` 并排除 `10.254.x.x`（隧道 IP）；`build.sh` 每次 `rm -rf $BUILD_DIR`，`deploy.sh` 移除 timestamp guard 每次 `go build -a`
- **上游版本号显示** — `OONF_VERSION` 项目名 `OLSRd2` → `olsrd2`；`OONF_LIB_GIT` 前缀 `OLSRd2` → `OONF`（反映上游基版本而非 fork 名）；上游 `git describe` 增加 `--exclude` 排除 fork 标签，显示真实上游基版本 `v0.15.1`（commit `db45bc9f`）
- **gre-meshd 版本注入** — `build.sh`（commit `a7c55c2c`）和 `deploy.sh`（commit `a02823c9`）均在编译时通过 `ldflags -X main.version` 注入项目版本号，`gre-meshd -v` 可输出版本

### 新增

- **P2P 接口强制 IPv4 flooding（007 patch）** — GRE 隧道对端可能通过 NHDP Hello 宣告 IPv6 地址，导致 `dualstack_af_type=AF_INET6`，IPv4 TC 报文不在该接口转发。修复：P2P 接口在 `nhdp_interface_update_status` 中强制设置 `use_ipv4_for_flooding=true` 和 `dualstack_af_type=AF_INET`
- **P2P MPR 兜底（008 patch）** — RFC7181 flooding MPR 算法在 N2 为空时（P2P 单邻居场景）不选择任何 MPR，导致 `neigh_is_flooding_mpr=0`，TC 不转发。修复：`_cb_update_flooding_mpr` 末尾补充遍历所有 P2P 接口的 symmetric 邻居，未被选为 flooding MPR 的自动补设
- **`neigh->symmetric` 上下溢保护（009 patch）** — `nhdp_db_link_set_unsymmetric` 被重复调用时 `symmetric--` 会导致计数器下溢。修复：decrement 后立即更新 `lnk->status` 为非 SYMMETRIC，后续调用不再进入 SYMMETRIC 分支
- **TC 转发决策诊断** — `_forwarding_selector` 的 DEBUG 升级为 WARN，输出接口名、目标地址、flood 决策、IPv4/IPv6 flooding 标志、dualstack 类型；`olsrv2_mpr_shall_forwarding` 的 DEBUG 升级为 WARN，输出 TC 转发 YES/NO 决策及原因
- **NHDP Hello 发送诊断** — P2P 接口输出 unicast/ptp/IPv4 地址信息，冷启动组播回退输出 mc4/mc6 发送结果
- **MPR TLV 接收诊断** — `nhdp_domain_process_mpr_tlv` 输出接口名、邻居 originator、flooding MPR 标志和 TLV 原始字节

---

## v0.1.0 (2026-05-22)

**gre-meshd Go 重写 + 新增 005 patch**

### 新增

- **gre-meshd Go 重写** — 将 Python 版 gre-meshd 完整重写为 Go（1214 行），通过持久 TCP 连接轮询 olsrd2 telnet 的 `/nhdpinfo json link` 输出，自动为 symmetric 邻居创建/删除 GRE 隧道。隧道 IP 基于 originator 用 Szudzik 配对函数确定性分配 `/31` 子网。功能包括：自动检测下行口并配置 IP/dnsmasq/dhcpcd、启动时修复 dhcpcd.conf（noipv4ll）并清理残留 169.254 地址、周期性复检 originator 处理 olsrd2 冷启动滞后、SIGTERM 信号优雅退出触发隧道清理
- **005 patch: OS 层过滤 link-local 地址** — `os_interface_linux.c` 的地址扫描增加 `169.254.0.0/16` 过滤，防止内核 IPv4LL 地址进入 olsrd2 地址树导致 NHDP Hello 宣告无效地址

### 修复

- **unicast hello 热添加 tgre 接口时 ASSERT 反复触发** — `_cb_addMessageTLVs()` 缺少 unicast/P2P 守卫，热添加 GRE 接口后发单播 Hello 时 `OONF_ASSERT` 反复触发崩溃。修复：加上与 `_cb_addMessageHeader()` 一致的 unicast_hello / pointtopoint 放行逻辑，将 `OONF_ASSERT` 改为 `OONF_DEBUG` 静默通过
- **deploy.sh 全面修复** — SSH `-T -n` 防挂起；GW 模式不删外网默认路由；跳板部署通过 GW 管道传文件/命令；`save_subnet` 的 sed 分隔符修复；启动前清理旧 tgre 隧道
- **GW 配置增加 `[interface=lo]`** — 为 olsrd2 提供稳定的路由器 ID（originator），防止路由源地址随接口状态波动

---

## v0.0.4 (2026-05-21)

**patch.sh 补丁管理工具 + musl 迁移 + 004 patch + gre-meshd Python 版**

### 新增

- **`patch.sh` 补丁管理工具** — 完整的补丁生命周期管理：checksum 防篡改（SHA256 嵌入 patch 末尾）、`apply`/`revert`/`status`/`verify` 基本操作、`create` 从工作区 diff 生成补丁、`create --force` 覆盖已有补丁（自动冲突检测）、`isolate`/`restore` 处理同文件多补丁冲突
- **004 patch: P2P 接口单播包 metric 计算修复** — `ff_dat_metric.c` 在 P2P 接口上接受单播数据包，确保 metric 正确计算
- **gre-meshd Python 版** — GRE 隧道自动管理守护进程的首个实现（731 行 Python），每 2s 轮询 olsrd2 `/nhdpinfo json link`，自动为 symmetric 邻居创建/删除 GRE 隧道。隧道 IP 用 Szudzik 配对函数确定性分配 `/31` 子网，支持 originator 检测和 systemd 集成。v0.1.0 重写为 Go

### 修复

- **Node 交叉编译工具链迁移** — Node 从 Linaro GCC 11.3.1 glibc 动态链接迁移到 `arm-linux-musleabihf` GCC 11.2.1 musl 静态链接，与 GW 编译方式一致，产物为单个静态二进制
- **002 patch hunk 修复** — 修复 patch 行数不匹配无法 apply 的问题，同时补充 P2P 接口冷启动缺失的 unicast hello 逻辑
- **build 目录统一** — 编译目录统一到 `build/<platform>/` 下，与 `output/<platform>/` 结构对应

---

## v0.0.3 (2026-05-16 ~ 2026-05-17)

**接口热添加/删除 + GRE 隧道自动部署**

### 新增

- **NHDP 接口热添加/删除 telnet 命令** — 在 nhdpinfo 插件中新增 `/add_iface <name>` 和 `/del_iface <name>` 命令，运行时动态操作 NHDP 接口，绕过配置数据库直接调用 `nhdp_interface_add` / `nhdp_interface_remove`，避免 `oonf_cfg_apply` 同步阻塞事件循环
- **`/del_iface` 安全保护** — 新增 `registered` 标志区分配置文件和热添加的接口：配置文件的接口走正常的 `oonf_rfc5444_add_interface`（带 refcount 管理），热添加的直接 `nhdp_interface_add`（绕开配置系统），`/del_iface` 只允许删除热添加的接口
- **GRE 隧道自动部署** — `deploy.sh` 启动 olsrd2 后自动解析 `/nhdpinfo link` 输出，为 symmetric 邻居创建 GRE 隧道（`tgre<N>` 格式命名），热添加进 olsrd2，并持久化配置为纯 GRE 模式（移除物理 STA 接口配置，防止 OLSR 偏好物理路径被 WAPI AP 层过滤丢弃）
- **下行出站 NAT** — 下行口增加 iptables MASQUERADE，下游客户端可通过节点访问外网
- **路由策略完善** — 对端 IPv6 和 link-local 地址过滤（`169.254.x.x`）、本地 IP 选择优先 `192.168.10.x`、旧 IPIP 和 GRE 隧道清理迁移

---

## v0.0.2 (2026-05-16)

**单播 Hello + 下行子网管理**

### 新增

- **NHDP 单播 Hello 支持（002 patch）** — 新增 `[interface] unicast_hello` 配置项。启用后对每个已知邻居单独构造 unicast target 发送 Hello（逐一发送，用 `_process_count` 去重），仅在无任何邻居时回退组播冷启动。配合 `_cb_addMessageHeader` 对 unicast target 放行
- **下行子网自动配置** — `deploy.sh` 启动后自动为下行口分配 `10.0.x.1/24`、配置 dnsmasq DHCP（租约 `.100-.200`），olsrd2 启动后删除 DHCP 下发的默认路由改由协议选路
- **子网分配管理** — `subnets.conf` 记录每个节点的下行子网分配，顺序递增分配，部署时自动清理旧 IP（防止多节点 IP 冲突）

### 修复

- **Node 配置增加 `[interface=lo]`** — olsrd2 需要 lo 接口提供稳定的路由器 ID（originator），否则路由源地址会随物理接口状态波动
- **GW 部署 scp 权限** — GW 的 scp 走 cat 用户，`REMOTE_TMP` 改用 cat 家目录 `~`（`/tmp/olsrd2-deploy` 无写权限）；Node 显式设为 `/tmp/olsrd2-deploy`
- **构建后自动还原 upstream patch** — `build.sh` 编译完成后 `git checkout -- .` 还原上游源码，避免 patches 残留影响下次操作
- **GW 工具链重命名** — `lubancat-aarch64.cmake` → `rk3568-aarch64.cmake`，移除不再需要的 `toolchain/setup.sh`

---

## v0.0.1 (2026-05-15 ~ 2026-05-16)

**项目初始化**

- 重构项目结构：将 OONF 设为 git submodule 指向上游仓库，添加顶层 `CMakeLists.txt` 封装上游构建
- 交叉编译工具链配置：`toolchain/t153-armv7.cmake`（armv7l, Buildroot GLIBC）和 `toolchain/lubancat-aarch64.cmake`（aarch64, musl 静态）
- 构建脚本 `scripts/build.sh`：支持 `native`/`gw`/`node` 三种平台参数，含 patch apply → cmake 配置 → 编译 → 收集产物的完整流程
- 一键部署脚本 `deploy/deploy.sh`：支持 `gw`/`node` 模式，参数化 IP/用户/密码，自动停止旧服务、删除自启动脚本、上传二进制和配置、启动 olsrd2
- Gateway 配置 `deploy/config/olsrd2.gw.conf`：eth0 mesh + eth1 WAN lan_import
- Node 配置 `deploy/config/olsrd2.node.conf`：eth0 AP 下行 + eth1/eth2 双上行 STA
- 版本信息动态注入（001 patch）：`build.sh` 编译前生成 `version.cmake`（`OONF_VERSION = yuukang-olsrd2-{git describe}` + `OONF_LIB_GIT = {commit hash}`），修改 `cmake/get_version.cmake` 优先加载预生成文件而非运行 `git describe`；版本输出格式改为 `OLSRd2 version: yuukang-olsrd2-...` + `Based on upstream: {commit}`；`declare_library.cmake` 增加 SOVERSION 字符过滤（`/` 和空格替换为 `_`）；`dev` 标记仅检查项目自身改动，忽略上游子模块

### 修复

- **编译配置完善** — 添加 `OONF_NO_WERROR=ON` 跳过交叉编译环境下 GCC strict-overflow 等警告；添加 `__UAPI_DEF_ETHHDR=0` 修复 musl `<netinet/if_ether.h>` 与 linux 内核头文件冲突；GW 平台仅编译 `olsrd2_static` 目标（musl 静态链接），产物自动重命名 `olsrd2_static` → `olsrd2`
- **部署脚本跨平台适配** — GW (Ubuntu 20.04) 用 base64 编码绕过 `sudo sh -c` 引号嵌套问题；Node (Buildroot 精简环境) 用 `pidof` 替代 `pgrep`、移除不可用的 `file` 命令；olsrd2 启动参数 `-f` 修正为 `-l`
