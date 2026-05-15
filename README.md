# olsrd2 — OONF OLSR2 for Embedded

## 项目结构

```
├── upstream/OONF/   # 上游源码 (git submodule → github.com/OLSR/OONF)
├── patches/         # 自定义补丁
├── toolchain/       # 交叉编译工具链 CMake 文件
├── deploy/          # 部署脚本（固件推送等）
├── scripts/         # 编译脚本
├── CMakeLists.txt   # 顶层构建入口
└── build/           # 构建输出目录（由 build.sh 生成）
```

## 快速开始

```bash
# 首次克隆
git clone --recursive <repo-url>

# 编译（本地）
./scripts/build.sh

# 交叉编译（指定工具链）
TOOLCHAIN_FILE=toolchain/arm-linux-gnueabihf.cmake ./scripts/build.sh

# 更新上游
git submodule update --remote upstream/OONF
```

## 补丁管理

自定义修改放在 `patches/` 目录，编译时自动应用到上游源码。

生成补丁：
```bash
cd upstream/OONF
git diff > ../../patches/001-my-feature.patch
```
