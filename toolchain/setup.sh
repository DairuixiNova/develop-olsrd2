#!/usr/bin/env bash
# 工具链初始化脚本
# 从 SDK / 旧项目拷贝交叉编译工具链到本地 toolchain/ 目录
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SDK_DIR="$HOME/Desktop/t153-yuukang/t153-sdk"
OLD_BABELD="$HOME/Desktop/t153-yuukang/old/babeld"

echo "[setup] Copying toolchains..."

# T153 armv7 — Linaro GCC 11.3.1 glibc
if [ ! -d "$SCRIPT_DIR/gcc-linaro-11.3.1-2022.06-x86_64_arm-linux-gnueabihf" ]; then
    cp -r "$SDK_DIR/out/toolchain/gcc-linaro-11.3.1-2022.06-x86_64_arm-linux-gnueabihf" "$SCRIPT_DIR/"
    echo "  -> arm-linux-gnueabihf (glibc) done"
else
    echo "  -> arm-linux-gnueabihf (glibc) already exists, skip"
fi

# LubanCat aarch64 — musl GCC 11.2.1 static
if [ ! -d "$SCRIPT_DIR/aarch64-linux-musl-cross" ]; then
    cp -r "$OLD_BABELD/tools/aarch64-linux-musl-cross" "$SCRIPT_DIR/"
    echo "  -> aarch64-linux-musl done"
else
    echo "  -> aarch64-linux-musl already exists, skip"
fi

echo "[setup] Done. Toolchains ready."
