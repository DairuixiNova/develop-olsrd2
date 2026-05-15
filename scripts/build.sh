#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
UPSTREAM_DIR="$PROJECT_DIR/upstream/OONF"
PATCHES_DIR="$PROJECT_DIR/patches"
TOOLCHAIN_DIR="$PROJECT_DIR/toolchain"

PLATFORM="${1:-native}"

case "$PLATFORM" in
    t153)
        BUILD_DIR="$PROJECT_DIR/build-t153"
        TOOLCHAIN_FILE="$TOOLCHAIN_DIR/t153-armv7.cmake"
        OUTPUT_DIR="$PROJECT_DIR/output/t153"
        ;;
    lubancat)
        BUILD_DIR="$PROJECT_DIR/build-lubancat"
        TOOLCHAIN_FILE="$TOOLCHAIN_DIR/lubancat-aarch64.cmake"
        OUTPUT_DIR="$PROJECT_DIR/output/lubancat"
        ;;
    native)
        BUILD_DIR="$PROJECT_DIR/build-native"
        TOOLCHAIN_FILE=""
        OUTPUT_DIR=""
        ;;
    *)
        echo "Usage: $0 {t153|lubancat|native}"
        exit 1
        ;;
esac

# ---- Apply patches to upstream ----
apply_patches() {
    # Check if patches already applied (idempotent)
    if [ -d "$PATCHES_DIR" ] && compgen -G "$PATCHES_DIR/*.patch" > /dev/null 2>&1; then
        echo "[build] Applying patches..."
        for patch in "$PATCHES_DIR"/*.patch; do
            echo "  -> $(basename "$patch")"
            git -C "$UPSTREAM_DIR" apply --whitespace=fix --check "$patch" 2>/dev/null \
                && git -C "$UPSTREAM_DIR" apply --whitespace=fix "$patch" \
                || echo "  (already applied, skipping)"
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

    echo "[build] Configuring for $PLATFORM..."
    cmake -B "$BUILD_DIR" "${cmake_args[@]}" "$PROJECT_DIR"
}

# ---- Collect output ----
collect_output() {
    if [ -n "$OUTPUT_DIR" ]; then
        mkdir -p "$OUTPUT_DIR"
        find "$BUILD_DIR" -type f -executable -not -path "$BUILD_DIR/CMakeFiles/*" \
            | while read -r bin; do
            cp -v "$bin" "$OUTPUT_DIR/"
        done
        echo "[build] Output: $OUTPUT_DIR"
    fi
}

# ---- Main ----
main() {
    echo "[build] Target: $PLATFORM"
    apply_patches
    configure_build
    echo "[build] Compiling..."
    cmake --build "$BUILD_DIR" --parallel "$(nproc)"
    collect_output
    echo "[build] Done."
}

main
