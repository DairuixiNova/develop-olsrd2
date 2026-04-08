#!/bin/bash
set -e

# =============================================================================
# NanoMQ Linux Installation Script
# =============================================================================
# This script installs NanoMQ on Linux platforms (AMD64, ARM64) by downloading
# the deb package from EMQX official site and copying config from Windows.
#
# Usage:
#   cd /path/to/visualization-project    # 先进入项目根目录
#   bash scripts/install_nanomq_linux.sh
#
# =============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
NANOMQ_BASE_DIR="$PROJECT_ROOT/mqtt-webview/nanomq"
NANOMQ_WIN_DIR="$PROJECT_ROOT/mqtt-webview/nanomq/windows/config"
NANOMQ_DOWNLOAD_BASE="https://www.emqx.com/zh/downloads/nanomq/0.20.8"

# =============================================================================
# Architecture Detection
# =============================================================================
detect_architecture() {
    local arch=$(uname -m)
    case "$arch" in
        x86_64|amd64)
            echo "amd64"
            ;;
        aarch64|arm64)
            echo "arm64"
            ;;
        armv7l|armhf|arm)
            echo "arm64"
            ;;
        *)
            echo "Unsupported architecture: $arch" >&2
            exit 1
            ;;
    esac
}

# =============================================================================
# Download Deb Package
# =============================================================================
download_deb() {
    local arch="$1"
    local deb_file="nanomq-0.20.8-linux-${arch}.deb"
    local deb_path="$NANOMQ_BASE_DIR/linux/$deb_file"
    local download_url="${NANOMQ_DOWNLOAD_BASE}/${deb_file}"

    # Check if already downloaded
    if [ -f "$deb_path" ]; then
        echo "[*] Deb package already exists: $deb_path"
        echo "$deb_path"
        return 0
    fi

    echo "[*] Downloading NanoMQ deb package from EMQX..."
    mkdir -p "$NANOMQ_BASE_DIR/linux"

    # Download with follow redirect
    if ! curl -L -o "$deb_path" "$download_url" 2>/dev/null; then
        echo "[!] Failed to download from $download_url" >&2
        rm -f "$deb_path"
        return 1
    fi

    # Check if file exists and is valid
    if [ ! -f "$deb_path" ] || ! dpkg-deb --info "$deb_path" &>/dev/null; then
        echo "[!] Downloaded file is invalid" >&2
        rm -f "$deb_path"
        return 1
    fi

    echo "[*] Downloaded: $deb_path"
    return 0
}

# =============================================================================
# Main Installation
# =============================================================================
main() {
    echo "============================================"
    echo " NanoMQ Linux Installation"
    echo "============================================"
    echo ""

    # Detect architecture
    ARCH=$(detect_architecture)
    echo "[*] Detected architecture: $ARCH"

    # Download deb package
    if ! download_deb "$ARCH"; then
        echo "[!] Error: Failed to get deb package" >&2
        exit 1
    fi

    # Set deb path
    local deb_file="nanomq-0.20.8-linux-${ARCH}.deb"
    local deb_path="$NANOMQ_BASE_DIR/linux/$deb_file"

    # Verify deb package is valid
    if ! dpkg-deb --info "$deb_path" &>/dev/null; then
        echo "[!] Error: Deb package is invalid" >&2
        exit 1
    fi

    # Target directories
    local bin_dir="$NANOMQ_BASE_DIR/linux/$ARCH/bin"
    mkdir -p "$bin_dir"

    # Extract deb package
    echo "[*] Extracting NanoMQ deb package..."
    local tmp_dir=$(mktemp -d)
    dpkg-deb -x "$deb_path" "$tmp_dir"

    # Copy binaries
    echo "[*] Copying binaries to $bin_dir..."
    cp "$tmp_dir/usr/local/bin/nanomq" "$bin_dir/"
    cp "$tmp_dir/usr/local/bin/nanomq_cli" "$bin_dir/"
    cp "$tmp_dir/usr/local/bin/nngcat" "$bin_dir/"
    chmod +x "$bin_dir/"*

    # Copy and adapt config from Windows
    echo "[*] Copying and configuring config files..."

    # Copy nanomq.conf (use /tmp for logs, will be cleaned up)
    if [ -f "$NANOMQ_WIN_DIR/nanomq.conf" ]; then
        mkdir -p /tmp/nanomq/logs
        sed "s|dir = \".\"|dir = \"/tmp/nanomq/logs\"|" "$NANOMQ_WIN_DIR/nanomq.conf" > "$bin_dir/nanomq.conf"
        echo "[*] Copied and adapted nanomq.conf from Windows"
    else
        echo "[!] Windows nanomq.conf not found at $NANOMQ_WIN_DIR"
    fi

    # Copy other config files
    if [ -f "$NANOMQ_WIN_DIR/nanomq_bridge.conf" ]; then
        cp "$NANOMQ_WIN_DIR/nanomq_bridge.conf" "$bin_dir/"
        echo "[*] Copied nanomq_bridge.conf from Windows"
    fi

    if [ -f "$NANOMQ_WIN_DIR/nanomq_acl.conf" ]; then
        cp "$NANOMQ_WIN_DIR/nanomq_acl.conf" "$bin_dir/"
        echo "[*] Copied nanomq_acl.conf from Windows"
    fi

    # Cleanup
    rm -rf "$tmp_dir"

    echo ""
    echo "[+] NanoMQ installed successfully!"
    echo "[+] Binary: $bin_dir/nanomq"
    echo "[+] Config: $bin_dir/nanomq.conf"
    echo ""
    echo " To run NanoMQ manually:"
    echo "   $bin_dir/nanomq start --conf $bin_dir/nanomq.conf"
    echo ""
}

main "$@"
