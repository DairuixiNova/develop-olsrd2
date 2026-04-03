#!/bin/bash
set -e

# =============================================================================
# ZLMediaKit Linux Installation Script via vcpkg
# =============================================================================
# This script installs ZLMediaKit on Linux platforms (ARM64, AMD64, ARM)
# using Microsoft's vcpkg package manager.
#
# Usage:
#   cd /path/to/visualization-project    # 先进入项目根目录
#   bash scripts/install_zlmediakit_linux.sh
#
# =============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# vcpkg: placed inside scripts directory
VCPKG_DIR="$SCRIPT_DIR/vcpkg"
VCPKG_URL="https://gitee.com/mirrors/vcpkg"
ZLMMEDIAKIT_URL="https://gitee.com/xia-chu/ZLMediaKit"

# ZLMediaKit source: placed inside broadband-webview/zlmediakit/src/
# Only stores minimal config files (config.ini, default.pem, www/)
# to avoid downloading full source repository
ZLMSRC_DIR="$PROJECT_ROOT/broadband-webview/zlmediakit/src"

# Output directory for ZLMediaKit binaries
ZLMRTK_OUT_DIR="$PROJECT_ROOT/broadband-webview/zlmediakit/linux"

# =============================================================================
# Architecture Detection
# =============================================================================
detect_architecture() {
    local arch=$(uname -m)
    case "$arch" in
        aarch64|arm64)
            echo "arm64"
            ;;
        x86_64|amd64)
            echo "x64"
            ;;
        armv7l|armhf|arm)
            echo "arm"
            ;;
        *)
            echo "Unsupported architecture: $arch" >&2
            exit 1
            ;;
    esac
}

# Map architecture to vcpkg triplet
arch_to_triplet() {
    local arch="$1"
    case "$arch" in
        arm64)  echo "arm64-linux" ;;
        x64)    echo "x64-linux" ;;
        arm)   echo "arm-linux" ;;
        *)     echo "x64-linux" ;;  # default
    esac
}

# =============================================================================
# Dependency Installation
# =============================================================================
install_system_dependencies() {
    echo "[*] Installing system dependencies..."

    # Check if already running as root
    local sudo_cmd=""
    if [ "$(id -u)" -ne 0 ]; then
        sudo_cmd="sudo"
    fi

    # Check which dependencies are missing
    local missing_deps=""

    if command -v apt-get &> /dev/null; then
        # Use --allow-releaseinfo-change to handle mirror transitions
        # Continue even if some repos fail to update
        $sudo_cmd apt-get update -y --allow-releaseinfo-change 2>/dev/null || \
        $sudo_cmd apt-get update -y 2>/dev/null || true

        # Check and install missing packages
        for pkg in pkg-config libssl-dev build-essential git curl cmake; do
            if ! dpkg -s "$pkg" &>/dev/null 2>&1; then
                missing_deps="$missing_deps $pkg"
            fi
        done

        if [ -n "$missing_deps" ]; then
            echo "[*] Installing missing dependencies:$missing_deps"
            $sudo_cmd apt-get install -y $missing_deps || {
                echo "[!] Failed to install dependencies. Please install manually:" >&2
                echo "    apt-get install -y $missing_deps" >&2
            }
        else
            echo "[*] All dependencies already installed"
        fi
    elif command -v yum &> /dev/null; then
        for pkg in pkgconfig openssl-devel gcc git curl cmake; do
            if ! rpm -q "$pkg" &>/dev/null 2>&1; then
                missing_deps="$missing_deps $pkg"
            fi
        done
        if [ -n "$missing_deps" ]; then
            echo "[*] Installing missing dependencies:$missing_deps"
            $sudo_cmd yum install -y $missing_deps
        else
            echo "[*] All dependencies already installed"
        fi
    elif command -v apk &> /dev/null; then
        for pkg in pkgconfig openssl-dev build-base git curl cmake; do
            if ! apk info -e "$pkg" &>/dev/null 2>&1; then
                missing_deps="$missing_deps $pkg"
            fi
        done
        if [ -n "$missing_deps" ]; then
            echo "[*] Installing missing dependencies:$missing_deps"
            $sudo_cmd apk add --no-cache $missing_deps
        else
            echo "[*] All dependencies already installed"
        fi
    else
        echo "[!] Unsupported package manager. Please install manually:" >&2
        echo "    - pkg-config" >&2
        echo "    - openssl (libssl-dev)" >&2
        echo "    - build-essential" >&2
        echo "    - git" >&2
        echo "    - curl" >&2
        echo "    - cmake" >&2
    fi
}

# =============================================================================
# vcpkg Installation
# =============================================================================
install_vcpkg() {
    if [ -d "$VCPKG_DIR" ]; then
        echo "[*] vcpkg already exists at $VCPKG_DIR"
    else
        echo "[*] Cloning vcpkg..."
        git clone "$VCPKG_URL" "$VCPKG_DIR"
    fi

    echo "[*] Bootstrapping vcpkg..."
    cd "$VCPKG_DIR"

    # Try multiple bootstrap sources (GitHub may be blocked in some regions)
    local bootstrap_success=false

    # Method 1: Default bootstrap from GitHub
    if ./bootstrap-vcpkg.sh 2>/dev/null; then
        bootstrap_success=true
    fi

    # Method 2: Try with VCPKG_BINARY_SOURCE mirror
    if [ "$bootstrap_success" = false ]; then
        echo "[*] GitHub bootstrap failed, trying mirror..."
        export VCPKG_BINARY_SOURCE="https://vcpkg.io/assets"
        if ./bootstrap-vcpkg.sh 2>/dev/null; then
            bootstrap_success=true
        fi
    fi

    # Method 3: Try downloading bootstrap binary directly from mirrors
    if [ "$bootstrap_success" = false ]; then
        echo "[*] Trying direct binary download from mirror..."
        local bootstrap_version="2024.10.24"
        local tsinghua_url="https://mirrors.tju.edu.cn/github-release/microsoft/vcpkg/bootstrap-${bootstrap_version}/vcpkg-glibc"

        if curl -L -o ./vcpkg-glibc "$tsinghua_url" 2>/dev/null && chmod +x ./vcpkg-glibc; then
            bootstrap_success=true
        fi
    fi

    if [ "$bootstrap_success" = false ]; then
        echo "[!] Failed to bootstrap vcpkg. Please check your network connection." >&2
        echo "[!] You may need to manually download vcpkg or configure a proxy." >&2
        exit 1
    fi

    echo "[+] vcpkg bootstrapped successfully"
}

# =============================================================================
# ZLMediaKit Installation
# =============================================================================
install_zlmediakit() {
    local arch="$1"
    local triplet=$(arch_to_triplet "$arch")

    echo "[*] Detected architecture: $arch"
    echo "[*] Using vcpkg triplet: $triplet"

    cd "$VCPKG_DIR"

    echo "[*] Installing ZLMediaKit (this may take a while)..."
    ./vcpkg install "zlmediakit[core,mp4,openssl,webrtc]:${triplet}"

    echo "[*] Integration with vcpkg..."
    ./vcpkg integrate install
}

# =============================================================================
# Copy and Setup Output
# =============================================================================
setup_output() {
    local arch="$1"
    local triplet=$(arch_to_triplet "$arch")

    local out_dir="$ZLMRTK_OUT_DIR/$arch"
    echo "[*] Setting up output directory: $out_dir"
    mkdir -p "$out_dir"

    # vcpkg triplet for installed packages
    local pkg_dir="$VCPKG_DIR/packages/zlmediakit_${triplet}"

    # Find MediaServer binary (vcpkg puts it in tools/zlmediakit/)
    local binary_path="$pkg_dir/tools/zlmediakit/MediaServer"

    if [ ! -f "$binary_path" ]; then
        echo "[!] Could not find MediaServer binary at: $binary_path" >&2
        echo "[*] Searching for MediaServer..." >&2
        find "$pkg_dir" -name "MediaServer" 2>/dev/null | head -5 >&2
        exit 1
    fi

    echo "[*] Copying MediaServer binary..."
    cp "$binary_path" "$out_dir/MediaServer"
    chmod +x "$out_dir/MediaServer"

    # Download only the config files needed (not full source)
    local zlm_src_dir="$ZLMSRC_DIR"
    mkdir -p "$zlm_src_dir"

    echo "[*] Downloading ZLMediaKit config files..."

    # Download config.ini (from gitee)
    echo "[*] Downloading config.ini..."
    curl -sL "https://gitee.com/xia-chu/ZLMediaKit/raw/master/conf/config.ini" -o "$zlm_src_dir/config.ini"
    if [ ! -s "$zlm_src_dir/config.ini" ]; then
        curl -sL "https://raw.githubusercontent.com/ZLMediaKit/ZLMediaKit/master/conf/config.ini" -o "$zlm_src_dir/config.ini"
    fi
    if [ -f "$zlm_src_dir/config.ini" ] && [ -s "$zlm_src_dir/config.ini" ]; then
        cp "$zlm_src_dir/config.ini" "$out_dir/config.ini"
        # Change ports to non-privileged (no root required)
        # http.api: 80 -> 8082
        sed -i 's/^port=80$/port=8082/' "$out_dir/config.ini"
        # https.api: 443 -> 8443
        sed -i 's/^sslport=443$/sslport=8443/' "$out_dir/config.ini"
        # RTSP: 554 -> 8554
        sed -i 's/^port=554$/port=8554/' "$out_dir/config.ini"
        # Use same secret as Windows version (for compatibility with broadband-server)
        sed -i 's/^secret=.*$/secret=BxvPIzwKmAY90pFDssPMyYy50PHEf2h4/' "$out_dir/config.ini"
        echo "[*] config.ini copied (ports adjusted: http=8082, https=8443, rtsp=8554, secret synced)"
    else
        echo "[!] Failed to download config.ini"
    fi

    # Download default.pem
    echo "[*] Downloading default.pem..."
    curl -sL "https://gitee.com/xia-chu/ZLMediaKit/raw/master/default.pem" -o "$zlm_src_dir/default.pem"
    if [ ! -s "$zlm_src_dir/default.pem" ]; then
        curl -sL "https://raw.githubusercontent.com/ZLMediaKit/ZLMediaKit/master/default.pem" -o "$zlm_src_dir/default.pem"
    fi
    if [ -f "$zlm_src_dir/default.pem" ] && [ -s "$zlm_src_dir/default.pem" ]; then
        cp "$zlm_src_dir/default.pem" "$out_dir/default.pem"
        echo "[*] default.pem copied"
    else
        echo "[!] Failed to download default.pem"
    fi

    # Download www directory (via GitHub tarball - more reliable)
    echo "[*] Downloading www directory..."
    local tarball="$zlm_src_dir/zlmediakit-master.tar.gz"
    curl -sL "https://github.com/ZLMediaKit/ZLMediaKit/archive/refs/heads/master.tar.gz" -o "$tarball"
    if [ -f "$tarball" ] && [ -s "$tarball" ]; then
        tar -xzf "$tarball" -C "$zlm_src_dir"
        cp -r "$zlm_src_dir/ZLMediaKit-master/www" "$out_dir/www"
        rm -rf "$zlm_src_dir/ZLMediaKit-master" "$tarball"
        echo "[*] www/ copied"
    else
        echo "[!] Failed to download www directory"
    fi

    echo ""
    echo "[+] ZLMediaKit installed successfully to: $out_dir"
    echo "[+] Binary: $out_dir/MediaServer"
}

# =============================================================================
# Main
# =============================================================================
main() {
    echo "============================================"
    echo " ZLMediaKit Linux Installation via vcpkg"
    echo "============================================"
    echo ""

    # Detect architecture
    ARCH=$(detect_architecture)
    TRIPLET=$(arch_to_triplet "$ARCH")

    # Install system dependencies
    install_system_dependencies

    # Install vcpkg
    install_vcpkg

    # Install ZLMediaKit
    install_zlmediakit "$ARCH"

    # Setup output directory with necessary files
    setup_output "$ARCH"

    echo ""
    echo "============================================"
    echo " Installation complete!"
    echo "============================================"
    echo ""
    echo " To run ZLMediaKit:"
    echo "   cd $ZLMRTK_OUT_DIR/$ARCH"
    echo "   ./MediaServer"
    echo ""
}

main "$@"
