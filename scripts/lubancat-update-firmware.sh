#!/bin/bash
#=============================================================================
# LubanCat 固件更新脚本v1（修改kernel配置后用，编译主机系统Ubuntu22.04）
#
# 用途：编译内核后，不用重新构建整个 rootfs，直接：
#   1. 将 kernel-6.1/ 下新编译的 .ko 模块注入 rootfs.img
#   2. 用更新后的 rootfs.img 重打包 update.img
#
# 原因：增量编译 ./build.sh 不会重建 rootfs.img，板子烧录后
#       /lib/modules/ 里的模块是旧的，和新内核不匹配会导致崩溃
#
# 用法：编译完 ./build.sh 后执行（此文件请放在sdk根目录）
#       sudo ./lubancat-update-firmware.sh
#=============================================================================

set -e

SDK_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOTFS_IMG="$SDK_DIR/ubuntu20.04/ubuntu-rk356x-xfce-rootfs.img"
MOUNT_POINT="/tmp/rootfs-mnt"
IMAGE_DIR="$SDK_DIR/output/update/Image"
PACK_TOOL_DIR="$SDK_DIR/tools/linux/Linux_Pack_Firmware/rockdev"

KERNEL_VER=$(cat "$SDK_DIR/kernel/include/generated/utsrelease.h" 2>/dev/null | awk '{print $3}' | tr -d '"')

if [ -z "$KERNEL_VER" ]; then
    echo "错误: 找不到内核版本，请先编译内核"
    exit 1
fi

# ---- Step 1: 更新 rootfs.img 模块 ----
echo "=== Step 1/2: 更新 rootfs.img 模块 ==="
mkdir -p "$MOUNT_POINT"
mount -o loop "$ROOTFS_IMG" "$MOUNT_POINT"

rm -rf "$MOUNT_POINT/lib/modules/${KERNEL_VER}/kernel/"*

cd "$SDK_DIR/kernel-6.1"
find . -name "*.ko" -type f | while read ko; do
    dir=$(dirname "$ko")
    mkdir -p "$MOUNT_POINT/lib/modules/${KERNEL_VER}/kernel/${dir}"
    cp "$ko" "$MOUNT_POINT/lib/modules/${KERNEL_VER}/kernel/${ko}"
done
cd "$SDK_DIR"

umount "$MOUNT_POINT"
rmdir "$MOUNT_POINT"
echo "rootfs.img 模块已更新"

# ---- Step 2: 重打包 update.img ----
echo "=== Step 2/2: 重打包 update.img ==="
cd "$IMAGE_DIR"

# 自动检测芯片 TAG
TAG=RK$(hexdump -s 21 -n 4 -e '4 "%c"' MiniLoaderAll.bin | rev)

rm -f update.raw.img update.img

"$PACK_TOOL_DIR/afptool" -pack ./ update.raw.img
"$PACK_TOOL_DIR/rkImageMaker" -$TAG MiniLoaderAll.bin \
    update.raw.img update.img -os_type:androidos

cd "$SDK_DIR"
echo "=== 完成: $IMAGE_DIR/update.img 已更新 ==="
