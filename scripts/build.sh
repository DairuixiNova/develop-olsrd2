#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
UPSTREAM_DIR="$PROJECT_DIR/upstream/OONF"
PATCHES_DIR="$PROJECT_DIR/patches"
TOOLCHAIN_DIR="$PROJECT_DIR/toolchain"

PLATFORM="${1:-native}"

case "$PLATFORM" in
    node)
        BUILD_DIR="$PROJECT_DIR/build-node"
        TOOLCHAIN_FILE="$TOOLCHAIN_DIR/t153-armv7.cmake"
        OUTPUT_DIR="$PROJECT_DIR/output/node"
        BUILD_TARGET=""
        ;;
    gw)
        BUILD_DIR="$PROJECT_DIR/build-gw"
        TOOLCHAIN_FILE="$TOOLCHAIN_DIR/lubancat-aarch64.cmake"
        OUTPUT_DIR="$PROJECT_DIR/output/gw"
        BUILD_TARGET="olsrd2_static"
        ;;
    native)
        BUILD_DIR="$PROJECT_DIR/build-native"
        TOOLCHAIN_FILE=""
        OUTPUT_DIR=""
        BUILD_TARGET=""
        ;;
    *)
        echo "Usage: $0 {gw|node|native}"
        exit 1
        ;;
esac

# ---- Apply patches to upstream ----
apply_patches() {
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
    # Generate version.cmake to override upstream git-describe
    # Format: <our_tag>-<commit>[-dev](<upstream_describe>)
    local our_ver upstream_ver git_commit dev_suffix
    git_commit=$(git -C "$PROJECT_DIR" rev-parse --short=7 HEAD 2>/dev/null || echo "unknown")

    our_tag=$(git -C "$PROJECT_DIR" describe --tags --abbrev=0 2>/dev/null || echo "unknown")
    our_ver="${our_tag}-g${git_commit}"

    upstream_ver=$(git -C "$UPSTREAM_DIR" describe --always --long --tags --match "v[0-9]*" 2>/dev/null || echo "unknown")

    # Check if working tree has uncommitted changes (including submodule)
    if ! git -C "$PROJECT_DIR" diff-index --quiet HEAD -- 2>/dev/null \
        || ! git -C "$UPSTREAM_DIR" diff-index --quiet HEAD -- 2>/dev/null; then
        dev_suffix="-dev"
    else
        dev_suffix=""
    fi

    cat > "$PROJECT_DIR/version.cmake" << EOF
SET(OONF_VERSION "yuukang/OLSRd2 ${our_ver}${dev_suffix}")
SET(OONF_LIB_GIT "OLSRd2 ${upstream_ver}")
EOF

    local cmake_args=(
        -DCMAKE_BUILD_TYPE="${CMAKE_BUILD_TYPE:-Release}"
        -DOONF_NO_TESTING=ON
        -DOONF_NO_WERROR=ON
    )

    if [ -n "$TOOLCHAIN_FILE" ]; then
        cmake_args+=(-DCMAKE_TOOLCHAIN_FILE="$TOOLCHAIN_FILE")
    fi

    echo "[build] Configuring for $PLATFORM..."
    echo "[build] Version: ${our_ver}${dev_suffix}, upstream ${upstream_ver}"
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
        # Rename olsrd2_static → olsrd2 for deploy compatibility
        if [ -f "$OUTPUT_DIR/olsrd2_static" ]; then
            mv "$OUTPUT_DIR/olsrd2_static" "$OUTPUT_DIR/olsrd2"
            echo "'olsrd2_static' -> 'olsrd2'"
        fi
        echo "[build] Output: $OUTPUT_DIR"
    fi
}

# ---- Main ----
main() {
    echo "[build] Target: $PLATFORM"
    apply_patches
    configure_build
    echo "[build] Compiling..."
    if [ -n "$BUILD_TARGET" ]; then
        cmake --build "$BUILD_DIR" --target "$BUILD_TARGET" --parallel "$(nproc)"
    else
        cmake --build "$BUILD_DIR" --parallel "$(nproc)"
    fi
    collect_output
    echo "[build] Done."
}

main
