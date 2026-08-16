#!/usr/bin/env bash
# =============================================================================
# setup-node.sh — Linux 自动安装 Node.js（最新 24.x LTS）与 npm（最新 12.x）
#
# 项目要求（根 package.json engines + .npmrc engine-strict 强制校验）：
#   node >= 24.19.0，npm >= 12（packageManager: npm@12.0.2）
#
# 注意：Node.js 24 官方二进制只提供 x64 / arm64（另有 ppc64le / s390x），
# 已不再提供 32 位 armv7l 与 linux-x86 版本；Windows 亦无 win-x86。
#
# 用法：
#   bash scripts/setup/setup-node.sh              # 默认：安装到当前用户目录，无需 sudo
#   bash scripts/setup/setup-node.sh --user       # 同上（显式指定）
#   bash scripts/setup/setup-node.sh --system     # Debian/Ubuntu 系统级安装（NodeSource 源，需要 sudo）
#   bash scripts/setup/setup-node.sh --check      # 仅检查当前 node/npm 是否满足要求
#
# Linux 权限问题处理：
#   1) 默认 --user 模式把 Node 装到 $HOME/.local/nodejs，不需要 root/sudo，
#      自动把 bin 目录写入 ~/.bashrc / ~/.profile / ~/.zshrc 的 PATH；
#   2) --system 模式通过 NodeSource apt 源做系统级安装，需要 sudo：
#      脚本会先执行 `sudo -v` 提前校验权限（避免下载到一半才发现没权限），
#      且仅支持 Debian/Ubuntu（apt 系）发行版，其他发行版会提示改用默认模式。
#
# 镜像：默认腾讯云（Node 安装包与 npm registry 均优先腾讯云，与项目 .npmrc 一致）；
#       回退华为云，最后兜底官方 nodejs.org（滞后镜像自动跳过换源）。
# 环境变量：
#   NODE_INSTALL_DIR   自定义用户安装目录（默认 $HOME/.local/nodejs）
#   NPM_REGISTRY       npm 全局安装镜像（默认 https://mirrors.cloud.tencent.com/npm/）
#   NODE_MIRROR        强制使用指定 Node 下载镜像（测试/内网镜像用，如
#                      http://127.0.0.1:8899 或 https://mirror.example.com/node）
# =============================================================================

set -euo pipefail

if [ -z "${HOME:-}" ]; then
    printf '[x] 环境变量 HOME 未设置。请先 export HOME=<家目录> 再运行本脚本\n' >&2
    exit 1
fi

REQ_NODE_MAJOR=24
REQ_NODE_MIN="24.19.0"                                        # 精确最低版本（与根 package.json engines 一致）
REQ_NPM_MAJOR=12
NODE_LINE="latest-v24.x"                                  # Node 24 LTS 最新版目录
INSTALL_DIR="${NODE_INSTALL_DIR:-$HOME/.local/nodejs}"
NPM_REGISTRY="${NPM_REGISTRY:-https://mirrors.cloud.tencent.com/npm/}"
MIRRORS=(
    "https://mirrors.cloud.tencent.com/nodejs-release"      # 腾讯云（主，实测与官方同步）
    "https://mirrors.huaweicloud.com/nodejs"                # 华为云
    "https://nodejs.org/dist"                               # 官方兜底
)
if [ -n "${NODE_MIRROR:-}" ]; then
    MIRRORS=( "$NODE_MIRROR" )
fi

ARCH=""
SUDOCMD=""
RELEASE_FILENAME=""
RELEASE_SHA256=""
RELEASE_VERSION=""
tmpdir=""   # 全局变量：供 install_user 的 EXIT trap 清理临时目录使用（不能是函数内 local）

log()  { printf '[+] %s\n' "$*"; }
info() { printf '[*] %s\n' "$*"; }
warn() { printf '[!] %s\n' "$*" >&2; }
die()  { printf '[x] %s\n' "$*" >&2; exit 1; }

usage() {
    cat <<'EOF'
用法: bash scripts/setup/setup-node.sh [选项]

选项:
  --user, -u     安装到当前用户目录（默认，无需 sudo）
                 （默认目录: $HOME/.local/nodejs，可用环境变量 NODE_INSTALL_DIR 覆盖）
  --system, -s   Debian/Ubuntu 系统级安装（NodeSource apt 源，会提示输入 sudo 密码）
  --check, -c    仅检查当前 node/npm 是否满足要求（node >= 24.19.0, npm >= 12）
  -h, --help     显示本帮助
EOF
}

# ---------------------------------------------------------------- 基础检测 --
detect_arch() {
    local machine
    machine="$(uname -m 2>/dev/null || echo unknown)"
    case "$machine" in
        x86_64|amd64)    echo "x64" ;;
        aarch64|arm64)   echo "arm64" ;;
        armv7l|armhf|armv8l) echo "armv7l" ;;
        i386|i486|i586|i686|x86) echo "x86" ;;
        *) die "不支持的 CPU 架构: $machine（Node.js 24 官方仅提供 x64 / arm64）" ;;
    esac
}

# 输出 node 主版本号（未安装时输出 0，绝不失败，便于 set -e 下使用）
# 用 awk 而非 sed -E，兼容较老的 BusyBox sed
node_major() {
    local v
    v="$(node -v 2>/dev/null || true)"
    [ -n "$v" ] || { echo 0; return 0; }
    printf '%s\n' "${v#v}" | awk -F. '{print $1}'
}

npm_major() {
    local v
    v="$(npm -v 2>/dev/null || true)"
    [ -n "$v" ] || { echo 0; return 0; }
    printf '%s\n' "$v" | awk -F. '{print $1}'
}

check_versions() { # check_versions <node_full_ver> <npm_major>；ver 可为 v24.19.0 或 24.19.0
    ver_ge "${1:-0}" "$REQ_NODE_MIN" && [ "${2:-0}" -ge "$REQ_NPM_MAJOR" ]
}

# 版本比较（纯 POSIX，兼容 BusyBox）：ver_ge <verA> <verB>，A >= B 返回 0
ver_ge() {
    local a="${1#v}" b="${2#v}" a1 a2 a3 b1 b2 b3
    a1="${a%%.*}"; b1="${b%%.*}"
    [ "${a1:-0}" -gt "${b1:-0}" ] && return 0
    [ "${a1:-0}" -lt "${b1:-0}" ] && return 1
    a="${a#*.}"; b="${b#*.}"
    a2="${a%%.*}"; b2="${b%%.*}"
    [ "${a2:-0}" -gt "${b2:-0}" ] && return 0
    [ "${a2:-0}" -lt "${b2:-0}" ] && return 1
    a="${a#*.}"; b="${b#*.}"
    a3="${a%%-*}"; b3="${b%%-*}"    # 去掉预发布后缀（如 -rc.1）再比较数字部分
    [ "${a3:-0}" -gt "${b3:-0}" ] && return 0
    [ "${a3:-0}" -lt "${b3:-0}" ] && return 1
    # 主/次/修订数字相等时：带预发布后缀（-rc.x / -beta.x）视为小于正式版
    case "$a" in
        *-*) case "$b" in *-*) return 0 ;; *) return 1 ;; esac ;;
        *)   return 0 ;;
    esac
}

# ------------------------------------------------------------------ 下载 --
download() { # download <url> <outfile>
    local url="$1" out="$2"
    if command -v curl >/dev/null 2>&1; then
        curl -fL --retry 3 --connect-timeout 10 --max-time 1200 -o "$out" "$url"
    elif command -v wget >/dev/null 2>&1; then
        wget -O "$out" --tries=3 --timeout=20 "$url"
    else
        die "未找到 curl 或 wget。请先安装: sudo apt-get install -y curl"
    fi
}

fetch_text() { # fetch_text <url> -> stdout
    local url="$1"
    if command -v curl >/dev/null 2>&1; then
        curl -fsSL --connect-timeout 10 --max-time 60 "$url"
    elif command -v wget >/dev/null 2>&1; then
        wget -qO- --timeout=60 "$url"
    else
        die "未找到 curl 或 wget。请先安装: sudo apt-get install -y curl"
    fi
}

# ------------------------------------------------------------ 版本解析 --
# 从镜像的 latest-v24.x/SHASUMS256.txt 中解析出当前架构对应的文件名与 SHA256
resolve_release() { # resolve_release <mirror_base>；成功时设置 RELEASE_* 全局变量
    local base="$1" sums line fname sha ver
    sums="$(fetch_text "$base/$NODE_LINE/SHASUMS256.txt" 2>/dev/null || true)"
    [ -n "$sums" ] || return 1
    line="$(printf '%s\n' "$sums" | grep -E "node-v[0-9]+\.[0-9]+\.[0-9]+-linux-${ARCH}\.tar\.gz" | head -n 1 || true)"
    [ -n "$line" ] || return 1
    fname="$(printf '%s\n' "$line" | awk '{print $2}')"
    sha="$(printf '%s\n' "$line" | awk '{print $1}')"
    ver="$(printf '%s\n' "$fname" | awk -F- '{print $2}')"   # node-vX.Y.Z-linux-<arch>.tar.gz -> vX.Y.Z
    { [ -n "$fname" ] && [ -n "$sha" ] && [ -n "$ver" ]; } || return 1
    # 关键：镜像的 latest-v24.x 可能滞后（如 npmmirror 曾停在 v24.9.0），
    # 必须精确校验 >= REQ_NODE_MIN，否则装上不满足项目 engines 的旧版会误报成功
    if ! ver_ge "$ver" "$REQ_NODE_MIN"; then
        warn "该镜像的 latest-v24.x 滞后（$ver < 要求的 $REQ_NODE_MIN），跳过此镜像"
        return 1
    fi
    RELEASE_FILENAME="$fname"
    RELEASE_SHA256="$sha"
    RELEASE_VERSION="$ver"
}

# ---------------------------------------------------------- PATH 写入 --
add_path_to_rc() {
    local rc="$1"
    if [ -f "$rc" ] && grep -qF "export PATH=\"$INSTALL_DIR/bin:" "$rc" 2>/dev/null; then
        return 0
    fi
    if ! printf '\n# Node.js 环境（由 scripts/setup/setup-node.sh 自动安装）\nexport PATH="%s/bin:$PATH"\n' "$INSTALL_DIR" >> "$rc" 2>/dev/null; then
        warn "无法写入 $rc，安装完成后请手动执行:"
        warn "  echo 'export PATH=\"$INSTALL_DIR/bin:\$PATH\"' >> $rc"
        return 1
    fi
    info "已将 PATH 写入 $rc（新开终端自动生效）"
}

# -------------------------------------------------------- 用户目录安装 --
install_user() { # install_user <tarball_url>
    local url="$1" tarball
    mkdir -p "$INSTALL_DIR" \
        || die "无法创建安装目录 $INSTALL_DIR，请检查当前用户对该路径的写权限，或用 NODE_INSTALL_DIR 指定其他目录"
    tmpdir="$(mktemp -d)" || die "无法创建临时目录"
    trap 'rm -rf "${tmpdir:-}"' EXIT

    tarball="$tmpdir/$RELEASE_FILENAME"
    info "下载 $RELEASE_VERSION (linux-$ARCH) ..."
    download "$url" "$tarball"

    info "校验 SHA256 ..."
    if command -v sha256sum >/dev/null 2>&1; then
        printf '%s  %s\n' "$RELEASE_SHA256" "$tarball" | sha256sum -c - >/dev/null 2>&1 \
            || die "SHA256 校验失败，下载文件可能损坏，请重试"
    else
        warn "未找到 sha256sum，跳过文件校验"
    fi

    info "解压安装到 $INSTALL_DIR ..."
    # 直接解压到安装目录（--strip-components=1 去掉 node-vX.Y.Z-linux-<arch> 顶层目录）。
    # 不在 /tmp 先展开再复制：/tmp 常为 tmpfs（内存盘），板子内存有限，也省一份磁盘占用。
    tar -xzf "$tarball" -C "$INSTALL_DIR" --strip-components=1 \
        || die "解压失败（tar 是否支持 gzip / --strip-components？）"
    rm -rf "$tmpdir"   # 提前释放临时文件（EXIT trap 兜底）
    chmod +x "$INSTALL_DIR/bin/"* 2>/dev/null || true

    # 关键：bin/npm 是指向 npm-cli.js 的符号链接，shebang 为 #!/usr/bin/env node；
    # 必须先把新 node 加入当前 PATH，否则全新机器（原本没有 node）上 npm 找不到 node
    export PATH="$INSTALL_DIR/bin:$PATH"

    add_path_to_rc "$HOME/.bashrc" || true
    add_path_to_rc "$HOME/.profile" || true
    if [ -f "$HOME/.zshrc" ]; then add_path_to_rc "$HOME/.zshrc" || true; fi

    info "升级 npm 到 12.x（当前: $("$INSTALL_DIR/bin/npm" -v)）..."
    "$INSTALL_DIR/bin/npm" install -g "npm@$REQ_NPM_MAJOR" --registry="$NPM_REGISTRY" --no-audit --no-fund \
        || die "npm 升级失败，请检查网络后重试"
}

# -------------------------------------------------------- 系统级安装 --
# 校验 sudo 权限（root 直连则不需要），提前暴露权限问题
require_sudo() {
    if [ "$(id -u)" -eq 0 ]; then
        SUDOCMD=""
    else
        command -v sudo >/dev/null 2>&1 \
            || die "未找到 sudo。请以 root 运行，或改用默认用户目录安装（去掉 --system）"
        info "需要 sudo 权限，请输入当前用户的密码..."
        sudo -v || die "sudo 认证失败。请改用默认用户目录安装（去掉 --system）"
        SUDOCMD="sudo"
    fi
}

install_system() {
    command -v apt-get >/dev/null 2>&1 \
        || die "--system 仅支持 Debian/Ubuntu（apt 系）发行版。其他发行版请使用默认用户目录安装（去掉 --system）"
    command -v curl >/dev/null 2>&1 \
        || die "未找到 curl。请先安装: sudo apt-get install -y curl"
    require_sudo

    info "通过 NodeSource 官方源安装 Node.js $REQ_NODE_MAJOR.x ..."
    if [ -n "$SUDOCMD" ]; then
        curl -fsSL "https://deb.nodesource.com/setup_${REQ_NODE_MAJOR}.x" | $SUDOCMD -E bash - \
            || die "NodeSource 源配置失败，请检查网络后重试"
    else
        curl -fsSL "https://deb.nodesource.com/setup_${REQ_NODE_MAJOR}.x" | bash - \
            || die "NodeSource 源配置失败，请检查网络后重试"
    fi
    $SUDOCMD apt-get install -y nodejs || die "apt 安装 nodejs 失败"

    info "升级 npm 到 12.x ..."
    $SUDOCMD npm install -g "npm@$REQ_NPM_MAJOR" --registry="$NPM_REGISTRY" --no-audit --no-fund \
        || die "npm 升级失败"
}

# ------------------------------------------------------------------ 主流程 --
main() {
    local mode="user"
    case "${1:-}" in
        "")                       ;;
        --user|-u)                mode="user" ;;
        --system|-s)              mode="system" ;;
        --check|-c)               mode="check" ;;
        -h|--help)                usage; exit 0 ;;
        *) die "未知参数: $1（运行 bash scripts/setup/setup-node.sh --help 查看用法）" ;;
    esac

    if [ "$(uname -s)" != "Linux" ]; then
        die "本脚本仅支持 Linux（当前: $(uname -s)）。Windows 请运行 scripts/setup/setup-node.ps1（或双击 scripts/setup/setup-node.cmd）"
    fi
    ARCH="$(detect_arch)"

    local node_maj npm_maj cur_node cur_npm node_ver
    node_maj="$(node_major)"
    npm_maj="$(npm_major)"
    node_ver="$(node -v 2>/dev/null || true)"
    if [ "$node_maj" -gt 0 ]; then cur_node="$node_ver"; else cur_node="未安装"; fi
    if [ "$npm_maj" -gt 0 ]; then cur_npm="$(npm -v)"; else cur_npm="未安装"; fi

    echo "=============================================="
    echo " Node.js / npm 环境安装（Linux/$ARCH）"
    echo " 要求: node >= $REQ_NODE_MIN, npm >= $REQ_NPM_MAJOR"
    echo " 当前: node $cur_node / npm $cur_npm"
    echo "=============================================="
    echo ""

    if check_versions "$node_ver" "$npm_maj"; then
        log "当前环境已满足要求，无需安装"
        exit 0
    fi

    if [ "$mode" = "check" ]; then
        die "未满足要求：需要 node >= $REQ_NODE_MIN 且 npm >= $REQ_NPM_MAJOR。运行 bash scripts/setup/setup-node.sh 即可自动安装"
    fi

    # 情况一：node 已满足、仅 npm 过旧 —— 只升级 npm，不用重装 node
    if ver_ge "$node_ver" "$REQ_NODE_MIN"; then
        info "node $node_ver 已满足要求，仅需升级 npm 到 12.x ..."
        if [ "$mode" = "system" ]; then
            require_sudo
            $SUDOCMD npm install -g "npm@$REQ_NPM_MAJOR" --registry="$NPM_REGISTRY" --no-audit --no-fund \
                || die "npm 升级失败"
        else
            if ! npm install -g "npm@$REQ_NPM_MAJOR" --registry="$NPM_REGISTRY" --no-audit --no-fund; then
                warn "npm 全局升级失败（可能原因：网络不可用/镜像被屏蔽，或现有 Node 的全局目录无写权限）。可尝试："
                warn "  sudo npm install -g npm@$REQ_NPM_MAJOR"
                die "npm 升级失败"
            fi
        fi
        log "npm 升级完成: node $(node -v) / npm $(npm -v)"
        return 0
    fi

    # 情况二：node 缺失或过旧 —— 完整安装
    if [ "$mode" = "system" ]; then
        install_system
        local f_ver f_npm
        f_ver="$(node -v 2>/dev/null || true)"
        f_npm="$(npm_major)"
        if check_versions "$f_ver" "$f_npm"; then
            log "系统级安装完成: node $(node -v) / npm $(npm -v)"
        else
            die "安装后校验失败: node $(node -v 2>/dev/null || echo ?) / npm $(npm -v 2>/dev/null || echo ?)"
        fi
        echo ""
        log "下一步: cd 项目目录 && npm ci && npm start"
        return 0
    fi

    # 用户目录完整安装（下载官方 tarball）
    # 注意：Node.js 24 官方已不再提供 32 位 armv7l / linux-x86 二进制。
    # 架构检查只放在此处（tarball 下载路径）：node 已满足时仅升级 npm 不涉及架构，
    # --system 走 apt/发行版源，也不受官方 tarball 架构限制。
    case "$ARCH" in
        armv7l|x86)
            die "检测到 $ARCH 架构：Node.js 24 官方二进制已不再提供 32 位版本（需 node >= $REQ_NODE_MIN）。请改用 64 位系统，或用发行版自带源 / 第三方构建自行安装 Node 24" ;;
    esac
    command -v curl >/dev/null 2>&1 || command -v wget >/dev/null 2>&1 \
        || die "未找到 curl 或 wget，无法下载 Node。请先安装: sudo apt-get install -y curl"
    local url=""
    for base in "${MIRRORS[@]}"; do
        info "查询镜像 $base ..."
        if resolve_release "$base"; then
            url="$base/$NODE_LINE/$RELEASE_FILENAME"
            break
        fi
        warn "该镜像不可用或未找到 linux-$ARCH 安装包，尝试下一个..."
    done
    [ -n "$url" ] || die "所有镜像均不可用，请检查网络后重试"

    install_user "$url"

    local f_ver f_npm
    f_ver="$("$INSTALL_DIR/bin/node" -v 2>/dev/null || true)"
    f_npm="$("$INSTALL_DIR/bin/npm" -v 2>/dev/null | awk -F. '{print $1}' || true)"
    if check_versions "$f_ver" "$f_npm"; then
        log "环境就绪: node $("$INSTALL_DIR/bin/node" -v) / npm $("$INSTALL_DIR/bin/npm" -v)"
    else
        die "安装后校验失败: node ${f_ver:-?} / npm ${f_npm:-?}，请查看上方日志"
    fi

    echo ""
    log "安装完成！请【新开一个终端】后使用 node/npm（新终端会自动加载 PATH）"
    info "当前终端可先手动执行: export PATH=\"$INSTALL_DIR/bin:\$PATH\""
    info "下一步: cd 项目目录 && npm ci && npm start"
}

main "$@"
