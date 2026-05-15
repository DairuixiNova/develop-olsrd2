# olsrd2 — OONF OLSR2 for Embedded

OLSR2 路由协议嵌入式部署，支持多平台交叉编译。

## 目标平台

| 平台 | 地址 | 架构 | 系统 | 内存 |
|------|------|------|------|------|
| LubanCat | 192.168.10.1 | aarch64 (Cortex-A55) | Ubuntu 20.04, GLIBC 2.31 | 2GB |
| T153 | 192.168.10.129 | armv7l (Cortex-A7) | Buildroot 2022.05, GLIBC 2.34 | 461MB |

## 项目结构

```
├── upstream/OONF/     # 上游源码 (git submodule)
├── patches/           # 自定义补丁 (.patch)
├── toolchain/         # 交叉编译 CMake 工具链文件
│   ├── t153-armv7.cmake
│   └── lubancat-aarch64.cmake
├── deploy/            # 部署脚本
├── scripts/
│   └── build.sh       # 构建脚本
├── CMakeLists.txt     # 顶层构建入口
└── output/            # 编译产物（自动生成）
```

## 首次克隆

```bash
git clone --recursive <repo-url>
```

## 编译

```bash
# 本地编译
./scripts/build.sh native

# T153 交叉编译（使用 SDK 内 Linaro 11.3.1 工具链）
./scripts/build.sh t153

# LubanCat 交叉编译（需先安装 aarch64 工具链）
sudo apt install gcc-aarch64-linux-gnu g++-aarch64-linux-gnu
./scripts/build.sh lubancat
```

编译产物输出到 `output/<platform>/`。

## 更新上游

```bash
git submodule update --remote upstream/OONF
```

## 补丁管理

自定义修改放在 `patches/` 目录，编译时自动应用。已应用的补丁不会重复打。

生成补丁：
```bash
cd upstream/OONF
git diff > ../../patches/001-feature-name.patch
```
