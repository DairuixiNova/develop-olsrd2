#!/usr/bin/env bash
# 一键安装交叉编译工具链
#   aarch64-linux-musl-cross  (RK3568 GW,   aarch64)
#   arm-linux-musleabihf-cross (T153  Node,  armv7)
#
# 来源: musl.cc (GCC 11.2.1, musl static linking)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
TOOLCHAIN_DIR="$PROJECT_DIR/toolchain"

# ---- 可配置 ----
BASE_URL="${MUSL_CC_MIRROR:-https://musl.cc}"
# 国内用户可设置环境变量:  export MUSL_CC_MIRROR=https://mirrors.edge.kernel.org/pub/linux/misc/musl-cross
# 或手动下载 tgz 放到 /tmp 后设置:  export TOOLCHAIN_LOCAL_DIR=/path/to/tarballs

TOOLCHAINS=(
    "aarch64-linux-musl-cross"
    "arm-linux-musleabihf-cross"
)

# ---- 颜色 ----
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

# 日志统一走 stderr，避免 stdout 被 $() 捕获污染
log_info()  { echo -e "${GREEN}[toolchain]${NC} $*" >&2; }
log_warn()  { echo -e "${YELLOW}[toolchain]${NC} $*" >&2; }
log_error() { echo -e "${RED}[toolchain]${NC} $*" >&2; }

# ---- 验证 tgz 完整性 ----
check_tgz() {
    local f="$1"
    if gzip -t "$f" 2>/dev/null && tar tf "$f" &>/dev/null; then
        return 0
    fi
    log_warn "Corrupted tarball, removing: ${f}"
    rm -f "$f"
    return 1
}

# ---- 下载单个工具链 (echo 路径到 stdout) ----
download_toolchain() {
    local name="$1"
    local tgz="${name}.tgz"
    local url="${BASE_URL}/${tgz}"

    # 1) 本地路径优先（TOOLCHAIN_LOCAL_DIR）
    if [ -n "${TOOLCHAIN_LOCAL_DIR:-}" ] && [ -f "${TOOLCHAIN_LOCAL_DIR}/${tgz}" ]; then
        if check_tgz "${TOOLCHAIN_LOCAL_DIR}/${tgz}"; then
            log_info "Using local tarball: ${TOOLCHAIN_LOCAL_DIR}/${tgz}"
            echo "${TOOLCHAIN_LOCAL_DIR}/${tgz}"
            return 0
        fi
    fi

    # 2) /tmp 缓存优先（带完整性检查）
    if [ -f "/tmp/${tgz}" ] && check_tgz "/tmp/${tgz}"; then
        log_info "Found cached tarball: /tmp/${tgz}"
        echo "/tmp/${tgz}"
        return 0
    fi

    # 3) 下载
    log_info "Downloading ${url} ..."
    if command -v wget &>/dev/null; then
        wget -q --show-progress -O "/tmp/${tgz}" "${url}" || {
            log_error "Download failed: ${url}"
            return 1
        }
    elif command -v curl &>/dev/null; then
        curl -L --progress-bar -o "/tmp/${tgz}" "${url}" || {
            log_error "Download failed: ${url}"
            return 1
        }
    else
        log_error "Neither wget nor curl found. Please install one."
        return 1
    fi

    echo "/tmp/${tgz}"
}

# ---- 解压并验证 ----
install_toolchain() {
    local name="$1"
    local dest="${TOOLCHAIN_DIR}/${name}"
    # 二进制名去掉目录名里的 "-cross" 后缀
    #   aarch64-linux-musl-cross  → aarch64-linux-musl-gcc
    #   arm-linux-musleabihf-cross → arm-linux-musleabihf-gcc
    local gcc_bin="${name%-cross}-gcc"

    if [ -d "$dest" ] && [ -x "${dest}/bin/${gcc_bin}" ]; then
        local ver
        ver=$("${dest}/bin/${gcc_bin}" --version 2>/dev/null | head -1 || true)
        log_warn "${name} already installed: ${ver}"
        return 0
    fi

    # 下载
    local tgz_path
    tgz_path=$(download_toolchain "$name") || return 1

    # 解压
    log_info "Extracting ${name} ..."
    mkdir -p "$TOOLCHAIN_DIR"
    rm -rf "$dest"
    tar xf "$tgz_path" -C "$TOOLCHAIN_DIR"

    # 验证
    if [ ! -x "${dest}/bin/${gcc_bin}" ]; then
        log_error "Installation verification failed: ${dest}/bin/${gcc_bin} not found"
        return 1
    fi

    local ver
    ver=$("${dest}/bin/${gcc_bin}" --version 2>/dev/null | head -1 || echo "unknown")
    log_info "${name} installed: ${ver}"
}

# ---- 清理 /tmp 缓存 ----
clean_cache() {
    for name in "${TOOLCHAINS[@]}"; do
        rm -f "/tmp/${name}.tgz"
    done
    log_info "Cleaned /tmp/*.tgz cache"
}

# ---- Main ----
main() {
    echo ""
    log_info "=== Installing cross-compilation toolchains ==="
    log_info "Target: ${TOOLCHAIN_DIR}/"
    log_info "Source: ${BASE_URL}"
    echo ""

    local failed=0
    for name in "${TOOLCHAINS[@]}"; do
        if install_toolchain "$name"; then
            :
        else
            log_error "Failed to install: ${name}"
            failed=1
        fi
        echo ""
    done

    if [ "$failed" -eq 0 ]; then
        log_info "=== All toolchains ready ==="
        echo ""
        echo "Usage:"
        echo "  ./scripts/build.sh gw      # Build for RK3568 (aarch64)"
        echo "  ./scripts/build.sh node    # Build for T153   (armv7)"
        echo "  ./scripts/build.sh native  # Build for local"
        echo ""
    else
        log_error "Some toolchains failed to install."
        exit 1
    fi

    # 可选清理
    if [ "${KEEP_CACHE:-0}" != "1" ]; then
        clean_cache
    fi
}

main
