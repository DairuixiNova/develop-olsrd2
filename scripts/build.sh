#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
UPSTREAM_DIR="$PROJECT_DIR/upstream/OONF"
PATCHES_DIR="$PROJECT_DIR/patches"
BUILD_DIR="${BUILD_DIR:-$PROJECT_DIR/build}"
TOOLCHAIN_FILE="${TOOLCHAIN_FILE:-}"

# ---- Apply patches to upstream ----
apply_patches() {
    if [ -d "$PATCHES_DIR" ] && [ "$(ls -A "$PATCHES_DIR"/*.patch 2>/dev/null)" ]; then
        echo "[build] Applying patches..."
        for patch in "$PATCHES_DIR"/*.patch; do
            echo "  -> $(basename "$patch")"
            git -C "$UPSTREAM_DIR" apply --whitespace=fix "$patch" || {
                echo "ERROR: Failed to apply patch: $patch"
                exit 1
            }
        done
    else
        echo "[build] No patches to apply."
    fi
}

# ---- Configure CMake ----
configure_build() {
    local cmake_args=(
        -DCMAKE_BUILD_TYPE="${CMAKE_BUILD_TYPE:-Release}"
        -DOONF_NO_TESTING=ON
    )

    if [ -n "$TOOLCHAIN_FILE" ]; then
        cmake_args+=(-DCMAKE_TOOLCHAIN_FILE="$TOOLCHAIN_FILE")
    fi

    echo "[build] Configuring..."
    cmake -B "$BUILD_DIR" "${cmake_args[@]}" "$PROJECT_DIR"
}

# ---- Main ----
main() {
    apply_patches
    configure_build
    echo "[build] Compiling..."
    cmake --build "$BUILD_DIR" --parallel "$(nproc)"
    echo "[build] Done."
}

main
