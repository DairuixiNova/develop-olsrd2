#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
TOOLCHAIN_DIR="$PROJECT_DIR/toolchain"

PLATFORM="${1:-native}"

"$SCRIPT_DIR/check-log-severity.sh"

case "$PLATFORM" in
    node)
        BUILD_DIR="$PROJECT_DIR/build/node"
        TOOLCHAIN_FILE="$TOOLCHAIN_DIR/t153-armv7.cmake"
        OUTPUT_DIR="$PROJECT_DIR/output/node"
        BUILD_TARGET="olsrd2_static"
        ;;
    gw)
        BUILD_DIR="$PROJECT_DIR/build/gw"
        TOOLCHAIN_FILE="$TOOLCHAIN_DIR/rk3568-aarch64.cmake"
        OUTPUT_DIR="$PROJECT_DIR/output/gw"
        BUILD_TARGET="olsrd2_static"
        ;;
    native)
        BUILD_DIR="$PROJECT_DIR/build/native"
        TOOLCHAIN_FILE=""
        OUTPUT_DIR=""
        BUILD_TARGET=""
        ;;
    *)
        echo "Usage: $0 {gw|node|native}"
        exit 1
        ;;
esac

# ---- Generate version info ----
gen_version() {
    local our_ver git_commit dev_suffix
    git_commit=$(git -C "$PROJECT_DIR" rev-parse --short=7 HEAD 2>/dev/null || echo "unknown")

    our_tag=$(git -C "$PROJECT_DIR" describe --tags --abbrev=0 2>/dev/null || echo "unknown")
    our_ver="${our_tag}-g${git_commit}"

    # -dev only when our project has uncommitted changes
    if ! git -C "$PROJECT_DIR" diff-index --quiet HEAD -- 2>/dev/null; then
        dev_suffix="-dev"
    else
        dev_suffix=""
    fi

    cat > "$PROJECT_DIR/version.cmake" << EOF
SET(OONF_VERSION "yuukang/olsrd2 ${our_ver}${dev_suffix}")
SET(OONF_LIB_GIT "OONF bundled")
EOF

    echo "[build] Version: yuukang/OLSRd2 ${our_ver}${dev_suffix}"
}

# ---- Configure CMake ----
configure_build() {
    local cmake_args=(
        -DCMAKE_BUILD_TYPE="${CMAKE_BUILD_TYPE:-Release}"
        -DOONF_NO_TESTING=ON
        -DOONF_NO_WERROR=ON
    )

    if [ -n "$TOOLCHAIN_FILE" ]; then
        cmake_args+=(-DCMAKE_TOOLCHAIN_FILE="$TOOLCHAIN_FILE")
    fi

    echo "[build] Configuring for $PLATFORM..."
    rm -rf "$BUILD_DIR"
    cmake -B "$BUILD_DIR" "${cmake_args[@]}" "$PROJECT_DIR"
}

# ---- Collect output ----
collect_output() {
    if [ -n "$OUTPUT_DIR" ]; then
        rm -rf "$OUTPUT_DIR"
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
        build_go_binary
        echo "[build] Output: $OUTPUT_DIR"
    fi
}

# ---- Build Go binaries (gre-meshd, linkd) ----
build_go_binary() {
    [ -n "$OUTPUT_DIR" ] || return 0

    local goos="linux"
    local goarch=""
    local goarm=""

    case "$PLATFORM" in
        gw)   goarch="arm64" ;;
        node) goarch="arm"; goarm="7" ;;
    esac

    # 生成版本号 (与 gen_version 逻辑一致)
    local go_git_commit go_tag go_ver go_dev
    go_git_commit=$(git -C "$PROJECT_DIR" rev-parse --short=7 HEAD 2>/dev/null || echo "unknown")
    go_tag=$(git -C "$PROJECT_DIR" describe --tags --abbrev=0 2>/dev/null || echo "unknown")
    go_ver="yuukang/olsrd2 ${go_tag}-g${go_git_commit}"
    if ! git -C "$PROJECT_DIR" diff-index --ignore-submodules=dirty --quiet HEAD -- 2>/dev/null; then
        go_ver="${go_ver}-dev"
    fi

    local go_env="CGO_ENABLED=0 GOOS=$goos GOARCH=$goarch"
    [ -n "$goarm" ] && go_env="$go_env GOARM=$goarm"
    local go_ldflags="-s -w -X 'main.version=${go_ver}'"

    # gre-meshd
    local gre_src="$PROJECT_DIR/daemons/gre-meshd"
    if [ -f "$gre_src/gre-meshd.go" ]; then
        echo "[build] Building gre-meshd (Go) for $PLATFORM ($goarch)..."
        (
            cd "$gre_src"
            export CGO_ENABLED=0
            export GOOS="$goos"
            export GOARCH="$goarch"
            [ -n "$goarm" ] && export GOARM="$goarm"
            go build -a -ldflags="$go_ldflags" -o "$OUTPUT_DIR/gre-meshd" .
        )
        echo "[build] gre-meshd: $(du -h "$OUTPUT_DIR/gre-meshd" | cut -f1)"
    fi

    # linkd
    local linkd_src="$PROJECT_DIR/daemons/linkd"
    if [ -f "$linkd_src/main.go" ]; then
        echo "[build] Building linkd (Go) for $PLATFORM ($goarch)..."
        (
            cd "$linkd_src"
            export CGO_ENABLED=0
            export GOOS="$goos"
            export GOARCH="$goarch"
            [ -n "$goarm" ] && export GOARM="$goarm"
            go build -a -ldflags="$go_ldflags" -o "$OUTPUT_DIR/linkd" .
        )
        echo "[build] linkd: $(du -h "$OUTPUT_DIR/linkd" | cut -f1)"
    fi
}

# ---- Main ----
main() {
    echo "[build] Target: $PLATFORM"
    gen_version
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
