# olsrd2 — yuukang/OLSRd2 for Embedded

OLSRv2 路由协议嵌入式部署，基于 OONF 框架。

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

编译时自动应用 `patches/` 目录下所有 `.patch` 文件，编译完成后还原上游。

生成补丁：
```bash
cd upstream/OONF
git diff > ../../patches/001-feature-name.patch
```
