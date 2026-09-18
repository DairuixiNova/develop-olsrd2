#!/usr/bin/env bash
# Install the systemd service and udev rules that launch auto-deploy.sh when a
# USB serial device appears. Installation itself does not start deployment.

set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
SERVICE_TEMPLATE="$SCRIPT_DIR/systemd/olsrd2-auto-deploy.service.in"
UDEV_RULE_SOURCE="$SCRIPT_DIR/udev/99-olsrd2-auto-deploy.rules"
SERVICE_TARGET="/etc/systemd/system/olsrd2-auto-deploy.service"
UDEV_RULE_TARGET="/etc/udev/rules.d/99-olsrd2-auto-deploy.rules"

SERVICE_USER=""
START_NOW=false
UNINSTALL=false

usage() {
    cat <<'EOF'
用法: sudo ./deploy/install-auto-deploy-service.sh [选项]

选项:
  --user <name>  运行总控部署的本地用户（sudo 时默认使用 SUDO_USER）
  --start-now    安装完成后立即启动一次总控部署
  --uninstall    删除 systemd unit 和 udev 规则
  -h, --help     显示帮助

默认安装不会立即部署。重新插入 USB 串口或重启系统后，由 udev 触发。
EOF
}

need_value() {
    [ "$#" -ge 2 ] && [ -n "$2" ] || {
        echo "[install-auto-deploy] 错误: $1 需要参数" >&2
        exit 2
    }
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --user)
            need_value "$@"
            SERVICE_USER="$2"
            shift 2
            ;;
        --start-now)
            START_NOW=true
            shift
            ;;
        --uninstall)
            UNINSTALL=true
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "[install-auto-deploy] 错误: 未知参数: $1" >&2
            usage >&2
            exit 2
            ;;
    esac
done

if [ "$EUID" -ne 0 ]; then
    echo "[install-auto-deploy] 错误: 请使用 sudo 运行此安装脚本" >&2
    exit 1
fi

if "$UNINSTALL"; then
    systemctl stop olsrd2-auto-deploy.service 2>/dev/null || true
    rm -f "$SERVICE_TARGET" "$UDEV_RULE_TARGET"
    systemctl daemon-reload
    udevadm control --reload-rules
    echo "[install-auto-deploy] 已卸载；现有部署文件和日志未删除"
    exit 0
fi

if [ -z "$SERVICE_USER" ]; then
    SERVICE_USER="${SUDO_USER:-}"
fi
[ -n "$SERVICE_USER" ] && [ "$SERVICE_USER" != root ] || {
    echo "[install-auto-deploy] 错误: 无法确定普通用户，请传 --user <name>" >&2
    exit 1
}

command -v systemctl >/dev/null 2>&1 || {
    echo "[install-auto-deploy] 错误: 找不到 systemctl" >&2
    exit 1
}
command -v udevadm >/dev/null 2>&1 || {
    echo "[install-auto-deploy] 错误: 找不到 udevadm" >&2
    exit 1
}
[ -f "$SERVICE_TEMPLATE" ] || {
    echo "[install-auto-deploy] 错误: 缺少 $SERVICE_TEMPLATE" >&2
    exit 1
}
[ -f "$UDEV_RULE_SOURCE" ] || {
    echo "[install-auto-deploy] 错误: 缺少 $UDEV_RULE_SOURCE" >&2
    exit 1
}
[ -x "$PROJECT_DIR/deploy/auto-deploy.sh" ] || {
    echo "[install-auto-deploy] 错误: auto-deploy.sh 不可执行" >&2
    exit 1
}

SERVICE_GROUP=$(id -gn "$SERVICE_USER") || {
    echo "[install-auto-deploy] 错误: 用户不存在: $SERVICE_USER" >&2
    exit 1
}
SERVICE_HOME=$(getent passwd "$SERVICE_USER" | cut -d: -f6)
[ -n "$SERVICE_HOME" ] || {
    echo "[install-auto-deploy] 错误: 无法确定 $SERVICE_USER 的 HOME" >&2
    exit 1
}
getent group dialout >/dev/null || {
    echo "[install-auto-deploy] 错误: 系统不存在 dialout 组" >&2
    exit 1
}

escape_sed_replacement() {
    printf '%s' "$1" | sed 's/[&|\\]/\\&/g'
}

project_escaped=$(escape_sed_replacement "$PROJECT_DIR")
user_escaped=$(escape_sed_replacement "$SERVICE_USER")
group_escaped=$(escape_sed_replacement "$SERVICE_GROUP")
home_escaped=$(escape_sed_replacement "$SERVICE_HOME")
temp_service=$(mktemp /tmp/olsrd2-auto-deploy.service.XXXXXX)
trap 'rm -f "$temp_service"' EXIT

sed \
    -e "s|@PROJECT_DIR@|$project_escaped|g" \
    -e "s|@SERVICE_USER@|$user_escaped|g" \
    -e "s|@SERVICE_GROUP@|$group_escaped|g" \
    -e "s|@SERVICE_HOME@|$home_escaped|g" \
    "$SERVICE_TEMPLATE" > "$temp_service"

install -m 0644 "$temp_service" "$SERVICE_TARGET"
install -m 0644 "$UDEV_RULE_SOURCE" "$UDEV_RULE_TARGET"
systemctl daemon-reload
udevadm control --reload-rules
systemctl reset-failed olsrd2-auto-deploy.service 2>/dev/null || true

echo "[install-auto-deploy] 已安装: $SERVICE_TARGET"
echo "[install-auto-deploy] 已安装: $UDEV_RULE_TARGET"
echo "[install-auto-deploy] 运行用户: $SERVICE_USER（附加 dialout 组）"
echo "[install-auto-deploy] 重新插入串口后查看状态:"
echo "  systemctl status olsrd2-auto-deploy.service"
echo "  journalctl -u olsrd2-auto-deploy.service -f"

if "$START_NOW"; then
    echo "[install-auto-deploy] 立即启动总控部署"
    systemctl start olsrd2-auto-deploy.service
else
    echo "[install-auto-deploy] 本次安装未触发部署"
fi

