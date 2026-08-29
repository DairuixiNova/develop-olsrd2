#!/bin/bash
set -e

# =============================================================================
# ARM Linux 部署脚本
# =============================================================================
# 本地测试:  bash scripts/deploy_arm.sh test/
# SSH部署:   bash scripts/deploy_arm.sh user@host:/path/to/deploy
# 如：bash scripts/deploy_arm.sh cat@192.168.3.116:/home/cat/Desktop/rk3568-yuukang/visualization-project 2>&1
# 将公钥复制到普通用户
# ssh-copy-id -i ~/.ssh/id_rsa.pub cat@192.168.x.x
# =============================================================================

TARGET="$1"
if [ -z "$TARGET" ]; then
    echo "用法: $0 <目标路径或SSH地址>"
    echo "  本地测试:  bash scripts/deploy_arm.sh test/"
    echo "  SSH部署:   bash scripts/deploy_arm.sh user@host:/path/to/deploy"
    exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# 解析 SSH 目标: user@host:/path/to/deploy
parse_target() {
    if [[ "$1" == *@*:* ]]; then
        SSH_USER_HOST="${1%%:*}"
        SSH_PATH="${1#*:}"
    else
        SSH_USER_HOST=""
        SSH_PATH="$1"
    fi
}

parse_target "$TARGET"

# 获取 sudo 密码 (仅 SSH 部署时)
if [[ -n "$SSH_USER_HOST" ]]; then
    echo -n "请输入目标机器的密码: "
    read -s PASSWORD
    echo
fi

# 定义需要排除的文件/目录 (用于 tar)
EXCLUDE_PATTERN=(
    --exclude='node_modules'
    --exclude='.git'
    --exclude='*/log'
    # 各子项目独立前端的 dist 均不部署（板上用不到独立 dev 页面）；
    # unified-webview/dist 是统一前端的生产产物，随包传输（生产模式下板上不再跑 dev server）
    --exclude='broadband-webview/web/dist'
    --exclude='mqtt-webview/frontend/dist'
    --exclude='narrowband-webview/web/dist'
    --exclude='*/dist-srv'
    --exclude='*/.vite'
    # 生产模式标记由本脚本在目标机上创建，不随包传输（避免本机误创建的标记被传播）
    --exclude='.prod-mode'
    --exclude='*.log'
    --exclude='*.log.*'
    --exclude='broadband-webview/log'
    --exclude='broadband-webview/server/log'
    --exclude='broadband-webview/server/src/data'
    --exclude='broadband-webview/server/data'
    --exclude='broadband-webview/zlmediakit/src'
    --exclude='broadband-webview/zlmediakit/windows'
    --exclude='broadband-webview/zlmediakit/linux/x64'
    --exclude='mqtt-webview/nanomq/linux'
    --exclude='mqtt-webview/nanomq/windows'
    --exclude='mqtt-webview/nanomq/logs'
    --exclude='mqtt-webview/mqtt-collector/data'
    --exclude='tmp'
    --exclude='.npm-cache'
    --exclude='.env'
    --exclude='.env.local'
    --exclude='.env.*.local'
    --exclude='scripts/deploy_arm.sh'
    --exclude='test'
    --exclude='*/.gitignore'
)

echo "=========================================="
echo " 可视化平台部署脚本"
echo "=========================================="
echo "目标: ${SSH_USER_HOST:-$SSH_PATH}"
echo ""

# 每次部署前在本机重新构建统一前端产物，保证随包传输的 dist 与当前源码一致
# （板上生产模式即由 .prod-mode 标记触发，直接使用 dist，避免板上跑 dev server/冷预构建）
echo "[*] 在本机构建统一前端产物（保证 dist 与源码一致）..."
if (cd "$PROJECT_ROOT/unified-webview" && npm run build); then
    echo "[*] 本机构建完成"
else
    echo "[!] 本机构建失败，将改在目标机上构建（需目标机 npm ci 完成后）"
fi

# 复制文件
echo "[1/5] 同步文件..."
if [[ -n "$SSH_USER_HOST" ]]; then
    # SSH 部署 - 使用 tar + ssh
    echo "[*] 创建部署包..."
    tar czf /tmp/deploy.tar.gz "${EXCLUDE_PATTERN[@]}" -C "$PROJECT_ROOT" .
    echo "[*] 传输到目标服务器..."
    cat /tmp/deploy.tar.gz | ssh "$SSH_USER_HOST" "mkdir -p $SSH_PATH && tar xzf - -C $SSH_PATH"
    rm -f /tmp/deploy.tar.gz
else
    # 本地测试 - 使用 tar
    echo "[*] 创建部署包..."
    tar czf /tmp/deploy.tar.gz "${EXCLUDE_PATTERN[@]}" -C "$PROJECT_ROOT" .
    echo "[*] 解压到目标目录..."
    mkdir -p "$SSH_PATH"
    tar xzf /tmp/deploy.tar.gz -C "$SSH_PATH"
    rm -f /tmp/deploy.tar.gz
fi
echo "[1/5] 完成"

# 安装 Node.js 最新 LTS（24.x）并升级 npm 到最新版（12.x）
# 版本要求与根 package.json engines 一致：node >= 24、npm >= 12
echo "[2/5] 安装 Node.js 最新 LTS 与最新 npm..."
# 就绪检查脚本（在目标机执行；输出 READY 表示 node>=24 且 npm>=12 已满足）
CHECK_SCRIPT='
node_bin=""
for c in /opt/node/bin/node /usr/bin/node; do
  if test -x "$c"; then node_bin="$c"; break; fi
done
if test -z "$node_bin"; then echo "NO_NODE"; exit 1; fi
if ! "$node_bin" -e "process.exit(parseInt(process.versions.node)>=24?0:1)" 2>/dev/null; then echo "OLD_NODE"; exit 1; fi
npm_bin="$(dirname "$node_bin")/npm"
if ! test -x "$npm_bin"; then npm_bin="$(command -v npm 2>/dev/null)"; fi
if test -z "$npm_bin" || ! test "$("$npm_bin" -v 2>/dev/null | cut -d. -f1)" -ge 12; then echo "OLD_NPM"; exit 1; fi
echo "READY"
'
INSTALL_CMD='curl -fsSL https://deb.nodesource.com/setup_24.x | bash - && apt-get install -y nodejs && npm install -g npm@latest && echo "[+] Node: $(node -v) / npm: $(npm -v)"'
if [[ -n "$SSH_USER_HOST" ]]; then
    READY=$(ssh "$SSH_USER_HOST" "bash -s" <<< "$CHECK_SCRIPT" 2>/dev/null || echo "FAIL")
    if [[ "$READY" == "READY" ]]; then
        echo "[*] Node >= 24 与 npm >= 12 已就绪，跳过安装"
    else
        echo "[*] 未满足版本要求（$READY），开始安装..."
        ssh "$SSH_USER_HOST" "echo '$PASSWORD' | sudo -S bash -c '$INSTALL_CMD'"
    fi
else
    READY=$(bash -c "$CHECK_SCRIPT" 2>/dev/null || echo "FAIL")
    if [[ "$READY" == "READY" ]]; then
        echo "[*] Node >= 24 与 npm >= 12 已就绪，跳过安装"
    else
        echo "[*] 未满足版本要求（$READY），开始安装..."
        echo 'luckfox' | sudo -S bash -c "$INSTALL_CMD"
    fi
fi
echo "[2/5] 完成"

# 安装 NanoMQ
echo "[3/5] 安装 NanoMQ..."
if [[ -n "$SSH_USER_HOST" ]]; then
    ssh "$SSH_USER_HOST" "export PATH=/opt/node/bin:\$PATH && cd $SSH_PATH && bash scripts/install_nanomq_linux.sh && rm scripts/install_nanomq_linux.sh"
else
    export PATH=/opt/node/bin:$PATH && cd "$SSH_PATH" && bash "$SCRIPT_DIR/install_nanomq_linux.sh" && rm scripts/install_nanomq_linux.sh
fi
echo "[3/5] 完成"

# 安装 npm 依赖（npm ci 严格按 package-lock.json 安装，避免板子上重解析改写锁文件）
# 镜像源已由项目 .npmrc 默认配置为国内镜像（随打包文件带到目标机，无需额外设置）
echo "[4/5] 安装 npm 依赖..."
if [[ -n "$SSH_USER_HOST" ]]; then
    ssh "$SSH_USER_HOST" "export PATH=/opt/node/bin:\$PATH && cd $SSH_PATH && npm ci --no-audit --no-fund"
else
    export PATH=/opt/node/bin:$PATH && cd "$SSH_PATH" && npm ci --no-audit --no-fund
fi
echo "[4/5] 完成"

# 补齐板上构建产物：
#   unified-webview/dist     —— 统一前端生产产物（本机构建失败/未随包时在板上构建一次）
#   narrowband-webview/dist  —— 窄带后端编译产物，每次部署都重新构建，保证与源码一致
#                              （生产模式（.prod-mode）下以 node dist/server.js 运行，
#                               避免板上 tsx watch 开销）
echo "[*] 检查/补齐板上构建产物..."
if [[ -n "$SSH_USER_HOST" ]]; then
    ssh "$SSH_USER_HOST" "export PATH=/opt/node/bin:\$PATH && cd $SSH_PATH && \
      if [ ! -f unified-webview/dist/index.html ]; then echo '[+] 板上构建统一前端产物...' && (cd unified-webview && npm run build); fi && \
      echo '[+] 构建窄带后端产物...' && (cd narrowband-webview && npm run build)"
else
    export PATH=/opt/node/bin:$PATH
    cd "$SSH_PATH"
    if [ ! -f unified-webview/dist/index.html ]; then echo '[+] 板上构建统一前端产物...' && (cd unified-webview && npm run build); fi
    echo '[+] 构建窄带后端产物...' && (cd narrowband-webview && npm run build)
fi
echo "[*] 构建产物检查完成"

# 创建生产模式标记：此后板上 `npm start` 默认即以生产模式启动（统一前端跑 vite preview 静态产物）
echo "[*] 创建生产模式标记 (.prod-mode)..."
if [[ -n "$SSH_USER_HOST" ]]; then
    ssh "$SSH_USER_HOST" "touch $SSH_PATH/.prod-mode"
else
    touch "$SSH_PATH/.prod-mode"
fi
echo "[*] 生产模式标记创建完成（板上 npm start 默认生产模式；临时切开发用 UNIFIED_SERVE=dev npm start）"

# 验证 vite 是否正确安装
echo "[5/5] 验证依赖..."
if [[ -n "$SSH_USER_HOST" ]]; then
    ssh "$SSH_USER_HOST" "export PATH=/opt/node/bin:\$PATH && cd $SSH_PATH && node -e \"
const { existsSync } = require('fs');
const viteRoot = 'node_modules/vite/bin/vite.js';
const viteUnified = 'unified-webview/node_modules/vite/bin/vite.js';
if (!existsSync(viteRoot) && !existsSync(viteUnified)) {
    console.error('[!] vite 未正确安装');
    console.error('[!] 尝试运行: npm ci --force（或先检查 lockfile 与 package.json 是否同步）');
    process.exit(1);
}
console.log('[+] vite 验证通过');
\""
else
    export PATH=/opt/node/bin:$PATH && cd "$SSH_PATH" && node -e "
const { existsSync } = require('fs');
const viteRoot = 'node_modules/vite/bin/vite.js';
const viteUnified = 'unified-webview/node_modules/vite/bin/vite.js';
if (!existsSync(viteRoot) && !existsSync(viteUnified)) {
    console.error('[!] vite 未正确安装');
    console.error('[!] 尝试运行: npm ci --force（或先检查 lockfile 与 package.json 是否同步）');
    process.exit(1);
}
console.log('[+] vite 验证通过');
"
fi
echo "[5/5] 完成"

echo ""
echo "[+] 部署完成!"
echo ""
echo "下一步:"
echo "  cd $SSH_PATH && export PATH=/opt/node/bin:\$PATH && npm start"
echo ""
echo "  板上默认即生产模式（部署已创建 .prod-mode 标记）：统一前端跑 vite preview 静态产物，"
echo "  窄带/dualcom 均以 node 直跑、无文件监听，前端秒级启动"
echo "  临时开发调试:  UNIFIED_SERVE=dev npm start   # 切回 dev server（含 HMR）"