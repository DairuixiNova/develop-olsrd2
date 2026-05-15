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

## 补丁管理

`patches/` 目录存放对上游源码的自定义修改，编译时自动应用。

生成补丁：
```bash
cd upstream/OONF
git diff > ../../patches/001-feature-name.patch
```
