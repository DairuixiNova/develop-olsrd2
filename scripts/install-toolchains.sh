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

# ---- 编译依赖（系统包） ----
# 除交叉编译工具链外，编译还需要这些系统工具。脚本会自动检测并按需安装。
# Go 单独处理：apt/dnf 自带的版本太旧（1.18），项目需要 Go 1.21+

install_go() {
    local go_min="1.21"
    local go_version go_major go_minor

    # 检查已有 Go 版本
    if command -v go &>/dev/null; then
        go_version=$(go version 2>/dev/null | grep -oP 'go\K[0-9]+\.[0-9]+' | head -1)
        if [ -n "$go_version" ]; then
            go_major=${go_version%%.*}
            go_minor=${go_version##*.}
            if [ "$go_major" -gt 1 ] || { [ "$go_major" -eq 1 ] && [ "$go_minor" -ge 21 ]; }; then
                log_info "Go ${go_version} (>=1.21), OK"
                return 0
            fi
            log_warn "Go ${go_version} is too old, need >=1.21. Installing new version..."
        fi
    fi

    # 从官方下载最新 Go
    local go_tgz="go1.23.4.linux-amd64.tar.gz"
    # 多镜像回退（国内优先）
    local go_urls=(
        "https://mirrors.aliyun.com/golang/${go_tgz}"     # 阿里云
        "https://go.dev/dl/${go_tgz}"                     # 官方 (备用)
    )

    local downloaded=0
    for go_url in "${go_urls[@]}"; do
        log_info "Trying ${go_url} ..."
        if command -v wget &>/dev/null; then
            if wget -q --show-progress -O "/tmp/${go_tgz}" "${go_url}" 2>/dev/null; then
                downloaded=1; break
            fi
        elif command -v curl &>/dev/null; then
            if curl -L -f --progress-bar -o "/tmp/${go_tgz}" "${go_url}" 2>/dev/null; then
                downloaded=1; break
            fi
        fi
        log_warn "Failed, trying next mirror..."
    done

    if [ "$downloaded" -eq 0 ]; then
        log_error "Go download failed from all mirrors."
        if [ -n "${TOOLCHAIN_LOCAL_GO:-}" ] && [ -f "$TOOLCHAIN_LOCAL_GO" ]; then
            log_info "Using local Go tarball: ${TOOLCHAIN_LOCAL_GO}"
            cp "$TOOLCHAIN_LOCAL_GO" "/tmp/${go_tgz}"
        else
            log_error "Set TOOLCHAIN_LOCAL_GO=/path/to/${go_tgz} to use local file."
            return 1
        fi
    fi

    # 卸载系统包管理器安装的旧版 Go（会和 /usr/local/go 冲突）
    if command -v apt-get &>/dev/null && dpkg -l golang-go 2>/dev/null | grep -q '^ii'; then
        log_info "Removing old golang-go package..."
        sudo apt-get remove -y -qq golang-go
    fi

    sudo rm -rf /usr/local/go
    sudo tar xf "/tmp/${go_tgz}" -C /usr/local
    rm -f "/tmp/${go_tgz}"

    # 确保 /usr/local/go/bin 优先于系统默认 Go
    local go_bin='/usr/local/go/bin'
    if ! grep -q "$go_bin" ~/.profile 2>/dev/null; then
        echo "export PATH=$go_bin:\$PATH" >> ~/.profile
    fi
    export PATH="$go_bin:$PATH"

    log_info "Go $(go version) installed."
}

check_system_deps() {
    local missing=()

    # ---- 编译依赖 ----
    for cmd in cmake make git gcc g++ tar gzip; do
        if ! command -v "$cmd" &>/dev/null; then
            missing+=("$cmd")
        fi
    done
    if ! command -v wget &>/dev/null && ! command -v curl &>/dev/null; then
        missing+=("wget/curl")
    fi

    # ---- 部署依赖 ----
    for cmd in sshpass; do
        if ! command -v "$cmd" &>/dev/null; then
            missing+=("$cmd")
        fi
    done
    # adb 是可选的（仅 ADB 直连部署需要）
    local adb_missing=false
    if ! command -v adb &>/dev/null; then
        adb_missing=true
    fi

    if [ ${#missing[@]} -gt 0 ] || $adb_missing; then
        if [ ${#missing[@]} -gt 0 ]; then
            log_warn "Missing dependencies: ${missing[*]}"
        fi
        if $adb_missing; then
            log_warn "Optional: adb (ADB 直连部署需要)"
        fi

        if [ "${AUTO_INSTALL_DEPS:-1}" != "1" ]; then
            log_error "Set AUTO_INSTALL_DEPS=1 or install manually."
            return 1
        fi

        if command -v apt-get &>/dev/null; then
            log_info "Installing missing packages via apt..."
            sudo apt-get update -qq
            sudo apt-get install -y -qq cmake make git build-essential wget sshpass
            $adb_missing && sudo apt-get install -y -qq adb 2>/dev/null || true
            log_info "System dependencies installed."
        elif command -v dnf &>/dev/null; then
            log_info "Installing missing packages via dnf..."
            sudo dnf install -y cmake make git gcc gcc-c++ wget gzip tar sshpass
            $adb_missing && sudo dnf install -y android-tools 2>/dev/null || true
            log_info "System dependencies installed."
        else
            log_error "Cannot auto-install. Please install: ${missing[*]}"
            return 1
        fi
    fi

    # Go 单独安装（版本要求 >=1.21）
    install_go || return 1
}

# ---- 可配置 ----
BASE_URL="${MUSL_CC_MIRROR:-https://musl.cc}"
# 若 musl.cc 不可达，可手动下载 tgz 后设置:  export TOOLCHAIN_LOCAL_DIR=/path/to/tarballs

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

    check_system_deps || exit 1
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
