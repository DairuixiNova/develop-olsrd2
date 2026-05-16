# olsrd2 — yuukang/OLSRd2 for Embedded

OLSRv2 路由协议嵌入式部署，基于 OONF 框架。

## 拓扑

```
                    外网
                     │
                ┌────┴────┐
                │   GW    │  RK3568, aarch64, LubanCat
                │ eth1 WAN│
                │ eth0 ───│──→ WAPI AP (有线)
                └─────────┘
                     │ 5.8G WAPI
            ┌────────┼────────┐
            ▼        ▼        ▼
        ┌───────┐┌───────┐┌───────┐
        │  L2A  ││  L2B  ││  ...  │  T153, armv7l, Buildroot
        │eth0 AP││eth0 AP││       │  eth0: 下行子网 (10.0.x.0/24)
        │eth1 AP││eth1 AP││       │  eth1/eth2: WAPI STA 上行
        └──┬────┘└──┬────┘└───────┘
           │        │
           ▼        ▼
       ┌──────────────────┐
       │  L3              │  T153, armv7l
       │ eth0 AP: 下行    │  eth1 STA → L2B
       │ eth1 STA → L2B   │  eth2 STA → L2A
       │ eth2 STA → L2A   │
       └──────────────────┘
```

每个节点的 eth0 是 AP 模式，服务下行子网。eth1/eth2 是 WAPI STA，无线连接到 WAPI AP 或其他节点的 AP。

## 项目结构

```
├── upstream/OONF/     # 上游源码 (git submodule)
├── patches/           # 自定义补丁 (.patch)
├── toolchain/         # 交叉编译 CMake 工具链
├── deploy/            # 部署脚本及配置
│   └── config/        # gw / node 配置文件
├── scripts/
│   └── build.sh       # 构建脚本
├── CMakeLists.txt     # 顶层构建入口
└── output/            # 编译产物（自动生成）
```

## 首次克隆

```bash
git clone --recursive git@github.com:yuukang/olsrd2.git
```

## 编译

```bash
# 本地编译
./scripts/build.sh native

# Gateway 交叉编译 (aarch64, musl 静态)
./scripts/build.sh gw

# Mesh 节点交叉编译 (armv7l, glibc)
./scripts/build.sh node
```

编译产物输出到 `output/gw/` 和 `output/node/`。

## 部署

```bash
# Gateway
./deploy/deploy.sh gw

# Mesh 节点
./deploy/deploy.sh node --ip <target-ip>
```

## 更新上游

```bash
git submodule update --remote upstream/OONF
```

## 补丁列表

| 补丁 | 说明 |
|------|------|
| `001-version-from-build.patch` | 从预生成的 version.cmake 加载版本号 |
| `002-unicast-hello.patch` | NHDP Hello 单播支持，避开 WAPI 组播拥塞 |
| `003-hot-iface.patch` | NHDP 接口热添加/热删除，telnet 命令 `/add_iface` `/del_iface` |

## NHDP 接口热添加

olsrd2 运行时可以通过 telnet 动态添加/删除 mesh 接口，无需重启：

```bash
# 创建 GRE 隧道后热加入
echo "/add_iface hotgre" | nc 127.0.0.1 2009

# 删除前先热退出
echo "/del_iface hotgre" | nc 127.0.0.1 2009
```

配合链路监控 daemon 可实现邻居变化时自动创建/删除隧道，通信不中断。

## NHDP 单播 Hello

WAPI STA 芯片的组播队列有限，多节点 NHDP Hello 组播会淹塞导致丢包。
启用单播模式后，有已知邻居的接口用单播发送 Hello，仅在冷启动无邻居时用组播。

```ini
[interface=eth0]
unicast_hello   true
[interface=eth1]
unicast_hello   true
```

## 补丁管理

编译时自动按文件名顺序应用 `patches/` 目录下所有 `.patch` 文件，编译完成后还原上游。

**生成补丁时必须在干净的上游代码上修改**（不要预应用其他 patch）：
```bash
cd upstream/OONF
git checkout -- .              # 确保干净
# 修改源码 ...
git diff > ../../patches/XXX-feature-name.patch
```
