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
    --exclude='*/dist'
    --exclude='*/dist-srv'
    --exclude='*/.vite'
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

# 安装 Node.js 24.x
echo "[2/5] 安装 Node.js 24.x..."
NODE_INSTALLED_CHECK="test -d /opt/node/bin && test -f /opt/node/bin/node"
if [[ -n "$SSH_USER_HOST" ]]; then
    ssh "$SSH_USER_HOST" "$NODE_INSTALLED_CHECK" && echo "[*] Node.js 已安装，跳过" || ssh "$SSH_USER_HOST" "echo '$PASSWORD' | sudo -S bash -c 'curl -fsSL https://deb.nodesource.com/setup_24.x | bash - && apt-get install -y nodejs && echo \"[+] Node.js installed\"'"
else
    $NODE_INSTALLED_CHECK && echo "[*] Node.js 已安装，跳过" || echo 'luckfox' | sudo -S bash -c 'curl -fsSL https://deb.nodesource.com/setup_24.x | bash - && apt-get install -y nodejs && echo "[+] Node.js installed"'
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

# 安装 npm 依赖
echo "[4/5] 安装 npm 依赖..."
if [[ -n "$SSH_USER_HOST" ]]; then
    ssh "$SSH_USER_HOST" "export PATH=/opt/node/bin:\$PATH && cd $SSH_PATH && npm install"
else
    export PATH=/opt/node/bin:$PATH && cd "$SSH_PATH" && npm install
fi
echo "[4/5] 完成"

# 验证 vite 是否正确安装
echo "[5/5] 验证依赖..."
if [[ -n "$SSH_USER_HOST" ]]; then
    ssh "$SSH_USER_HOST" "export PATH=/opt/node/bin:\$PATH && cd $SSH_PATH && node -e \"
const { existsSync } = require('fs');
const viteRoot = 'node_modules/vite/bin/vite.js';
const viteUnified = 'unified-webview/node_modules/vite/bin/vite.js';
if (!existsSync(viteRoot) && !existsSync(viteUnified)) {
    console.error('[!] vite 未正确安装');
    console.error('[!] 尝试运行: npm install --force');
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
    console.error('[!] 尝试运行: npm install --force');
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
echo "  cd $SSH_PATH && export PATH=/opt/node/bin:\$PATH && npm run start"