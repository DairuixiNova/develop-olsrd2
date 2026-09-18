#!/usr/bin/env bash
# Discover the GW management address once, then deploy the fixed four-node
# topology in a safe order: GW -> L2A -> L2B -> L3.

set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
DEPLOY_SCRIPT="$SCRIPT_DIR/deploy.sh"
DISCOVER_SCRIPT="$PROJECT_DIR/scripts/discover-gw-ip.py"
VERIFY_SCRIPT="$PROJECT_DIR/scripts/verify-fixed-topology.sh"
DEPLOY_CONF="$SCRIPT_DIR/deploy.conf"

if [ -f "$DEPLOY_CONF" ]; then
    # shellcheck disable=SC1090
    source "$DEPLOY_CONF"
fi

GW_IP="${GW_IP:-}"
GW_USER="${GW_USER:-cat}"
GW_PASS="${GW_PASS:-temppwd}"
GW_SERIAL_PORT="${GW_SERIAL_PORT:-auto}"
GW_SERIAL_BAUD="${GW_SERIAL_BAUD:-1500000}"
GW_SERIAL_TIMEOUT="${GW_SERIAL_TIMEOUT:-90}"
GW_SERIAL_INTERFACE="${GW_SERIAL_INTERFACE:-eth1}"
GW_MANAGEMENT_SUBNET="${GW_MANAGEMENT_SUBNET:-172.30.154.0/24}"
GW_SERIAL_USER="${GW_SERIAL_USER:-$GW_USER}"
GW_SERIAL_PASS="${GW_SERIAL_PASS:-$GW_PASS}"

NODE_TRANSPORT="${AUTO_DEPLOY_NODE_TRANSPORT:-auto}"
WAIT_TIMEOUT="${AUTO_DEPLOY_WAIT_TIMEOUT:-180}"
POLL_INTERVAL="${AUTO_DEPLOY_POLL_INTERVAL:-3}"
SETTLE_TIME="${AUTO_DEPLOY_SETTLE_TIME:-15}"
L2A_TARGET_IP="${L2A_TARGET_IP:-192.168.10.193}"
L2B_TARGET_IP="${L2B_TARGET_IP:-192.168.10.145}"
L3_TARGET_IP="${L3_TARGET_IP:-10.0.2.1}"
L3_PHYSICAL_IP="${L3_PHYSICAL_IP:-}"
L3_DOWNLINK_MAC="${L3_DOWNLINK_MAC:-12:00:ff:90:d1:8f}"
LOCK_FILE="${AUTO_DEPLOY_LOCK_FILE:-/tmp/olsrd2-auto-deploy.lock}"

DRY_RUN=false
VERIFY=true
WITH_LINKD=false
GW_IP_EXPLICIT=false

usage() {
    cat <<'EOF'
用法: ./deploy/auto-deploy.sh [选项]

发现一次 GW 管理 IP，然后依次部署 GW、L2A、L2B、L3。

选项:
  --gw-ip <ip>                 跳过串口发现，直接使用指定 GW IP
  --gw-serial <device|auto>    GW 串口设备（默认: auto）
  --gw-serial-baud <baud>      GW 串口波特率（默认: 1500000）
  --gw-serial-timeout <sec>    GW 串口发现超时（默认: 90）
  --gw-serial-interface <if>   GW 管理接口（默认: eth1）
  --gw-management-subnet <cidr> 允许的 GW 管理网段
  --node-transport <auto|adb|ssh>
                               节点部署通道；auto 优先使用 ADB
  --wait-timeout <sec>         单步等待超时（默认: 180）
  --poll-interval <sec>        等待轮询间隔（默认: 3）
  --settle-time <sec>          验收前拓扑稳定时间（默认: 15）
  --with-linkd                 同时部署 linkd（默认仅核心服务）
  --skip-verify                部署后不调用拓扑验收
  --dry-run                    只打印计划，不执行部署或远程修改
  -h, --help                   显示帮助

节点 SSH 固定目标可通过环境变量覆盖：
  L2A_TARGET_IP, L2B_TARGET_IP, L3_TARGET_IP
  L3_PHYSICAL_IP, L3_DOWNLINK_MAC
EOF
}

need_value() {
    [ "$#" -ge 2 ] && [ -n "$2" ] || {
        echo "[auto-deploy] 错误: $1 需要参数" >&2
        exit 2
    }
}

while [ "$#" -gt 0 ]; do
    case "$1" in
        --gw-ip)
            need_value "$@"
            GW_IP="$2"
            GW_IP_EXPLICIT=true
            shift 2
            ;;
        --gw-serial)
            need_value "$@"
            GW_SERIAL_PORT="$2"
            shift 2
            ;;
        --gw-serial-baud)
            need_value "$@"
            GW_SERIAL_BAUD="$2"
            shift 2
            ;;
        --gw-serial-timeout)
            need_value "$@"
            GW_SERIAL_TIMEOUT="$2"
            shift 2
            ;;
        --gw-serial-interface)
            need_value "$@"
            GW_SERIAL_INTERFACE="$2"
            shift 2
            ;;
        --gw-management-subnet)
            need_value "$@"
            GW_MANAGEMENT_SUBNET="$2"
            shift 2
            ;;
        --node-transport)
            need_value "$@"
            NODE_TRANSPORT="$2"
            shift 2
            ;;
        --wait-timeout)
            need_value "$@"
            WAIT_TIMEOUT="$2"
            shift 2
            ;;
        --poll-interval)
            need_value "$@"
            POLL_INTERVAL="$2"
            shift 2
            ;;
        --settle-time)
            need_value "$@"
            SETTLE_TIME="$2"
            shift 2
            ;;
        --with-linkd)
            WITH_LINKD=true
            shift
            ;;
        --skip-verify)
            VERIFY=false
            shift
            ;;
        --dry-run)
            DRY_RUN=true
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            echo "[auto-deploy] 错误: 未知参数: $1" >&2
            usage >&2
            exit 2
            ;;
    esac
done

case "$NODE_TRANSPORT" in
    auto|adb|ssh) ;;
    *) echo "[auto-deploy] 错误: --node-transport 必须是 auto、adb 或 ssh" >&2; exit 2 ;;
esac

for numeric_value in "$WAIT_TIMEOUT" "$POLL_INTERVAL" "$SETTLE_TIME"; do
    case "$numeric_value" in
        ''|*[!0-9]*)
            echo "[auto-deploy] 错误: 等待时间必须是非负整数" >&2
            exit 2
            ;;
    esac
done
[ "$WAIT_TIMEOUT" -gt 0 ] || { echo "[auto-deploy] 错误: --wait-timeout 必须大于 0" >&2; exit 2; }
[ "$POLL_INTERVAL" -gt 0 ] || { echo "[auto-deploy] 错误: --poll-interval 必须大于 0" >&2; exit 2; }

log() {
    printf '[auto-deploy] %s\n' "$*"
}

die() {
    printf '[auto-deploy] 错误: %s\n' "$*" >&2
    exit 1
}

on_error() {
    local status=$?
    printf '[auto-deploy] 失败: 第 %s 行，退出码 %s\n' "$1" "$status" >&2
    exit "$status"
}
trap 'on_error $LINENO' ERR

command_string() {
    local arg
    printf 'GW_IP=%q' "$GW_IP"
    for arg in "$@"; do
        printf ' %q' "$arg"
    done
    printf '\n'
}

acquire_lock() {
    command -v flock >/dev/null 2>&1 || return 0
    exec 9>"$LOCK_FILE"
    flock -n 9 || die "已有另一个总控部署正在运行（锁: $LOCK_FILE）"
}

discover_gw_ip() {
    if "$GW_IP_EXPLICIT"; then
        log "使用显式 GW 管理 IP: $GW_IP"
        return
    fi

    [ -x "$DISCOVER_SCRIPT" ] || die "找不到串口发现器: $DISCOVER_SCRIPT"
    log "通过串口发现 GW 管理 IP: $GW_SERIAL_PORT"
    GW_IP=$(
        GW_SERIAL_USER="$GW_SERIAL_USER" GW_SERIAL_PASS="$GW_SERIAL_PASS" \
            "$DISCOVER_SCRIPT" \
            --port "$GW_SERIAL_PORT" \
            --baud "$GW_SERIAL_BAUD" \
            --timeout "$GW_SERIAL_TIMEOUT" \
            --interface "$GW_SERIAL_INTERFACE" \
            --network "$GW_MANAGEMENT_SUBNET"
    ) || die "无法通过串口发现 GW 管理 IP"
    [ -n "$GW_IP" ] || die "串口发现器返回了空 GW IP"
    log "发现 GW 管理 IP: $GW_IP"
}

ssh_options=(
    -o StrictHostKeyChecking=no
    -o UserKnownHostsFile=/dev/null
    -o ConnectTimeout=5
    -o BatchMode=no
)

gw_ssh() {
    sshpass -p "$GW_PASS" ssh -T -n "${ssh_options[@]}" \
        "$GW_USER@$GW_IP" "$1"
}

node_ssh() {
    local ip="$1" command="$2"
    sshpass -p "$GW_PASS" ssh -T -n "${ssh_options[@]}" \
        -J "$GW_USER@$GW_IP" "root@$ip" "$command"
}

l3_via_l2a_ssh() {
    local ip="$1" command="$2"
    gw_ssh "ssh -T -n -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=5 -J root@$L2A_TARGET_IP root@$ip '$command'"
}

discover_l3_physical_ip() {
    if [ -n "$L3_PHYSICAL_IP" ]; then
        printf '%s\n' "$L3_PHYSICAL_IP"
        return
    fi

    local address
    address=$(node_ssh "$L2A_TARGET_IP" \
        "awk 'tolower(\$2)==\"${L3_DOWNLINK_MAC,,}\" {print \$3; exit}' /var/lib/misc/dnsmasq.leases 2>/dev/null") || return 1
    case "$address" in
        10.0.0.*) printf '%s\n' "$address" ;;
        *) return 1 ;;
    esac
}

adb_candidates() {
    adb devices -l 2>/dev/null |
        awk '$2=="device" { for (i=1; i<=NF; i++) if ($i ~ /^usb:/) { print $i; next } print $1 }'
}

adb_selector_for_role() {
    local wanted="$1" candidate role selected="" matches=0
    while IFS= read -r candidate; do
        [ -n "$candidate" ] || continue
        role=$(adb -s "$candidate" shell 'cat /etc/olsrd2-topology-role 2>/dev/null' \
            </dev/null 2>/dev/null | tr -d '\r\n' || true)
        if [ "$role" = "$wanted" ]; then
            selected="$candidate"
            matches=$((matches + 1))
        fi
    done < <(adb_candidates)
    [ "$matches" -eq 1 ] || return 1
    printf '%s\n' "$selected"
}

adb_transport_for_role() {
    local wanted="$1" transport role selected="" matches=0
    while IFS= read -r transport; do
        [ -n "$transport" ] || continue
        role=$(adb -t "$transport" shell 'cat /etc/olsrd2-topology-role 2>/dev/null' \
            </dev/null 2>/dev/null | tr -d '\r\n' || true)
        if [ "$role" = "$wanted" ]; then
            selected="$transport"
            matches=$((matches + 1))
        fi
    done < <(adb devices -l 2>/dev/null | awk '$2=="device" { for (i=1; i<=NF; i++) if ($i ~ /^transport_id:/) { sub(/^transport_id:/, "", $i); print $i } }')
    [ "$matches" -eq 1 ] || return 1
    printf '%s\n' "$selected"
}

all_adb_roles_visible() {
    adb_selector_for_role l2a >/dev/null 2>&1 &&
        adb_selector_for_role l2b >/dev/null 2>&1 &&
        adb_selector_for_role l3 >/dev/null 2>&1
}

resolve_node_transport() {
    if [ "$NODE_TRANSPORT" = auto ]; then
        if command -v adb >/dev/null 2>&1 && all_adb_roles_visible; then
            NODE_TRANSPORT=adb
        else
            NODE_TRANSPORT=ssh
        fi
    fi
    if [ "$NODE_TRANSPORT" = adb ]; then
        command -v adb >/dev/null 2>&1 || die "ADB 部署已启用，但找不到 adb 命令"
        all_adb_roles_visible || die "ADB 部署需要 L2A、L2B、L3 三个角色全部可见"
    fi
    log "节点部署通道: $NODE_TRANSPORT"
}

wait_until() {
    local description="$1"
    shift
    local deadline=$((SECONDS + WAIT_TIMEOUT))
    while ! "$@" >/dev/null 2>&1; do
        if [ "$SECONDS" -ge "$deadline" ]; then
            die "等待超时: $description (${WAIT_TIMEOUT}s)"
        fi
        sleep "$POLL_INTERVAL"
    done
    log "就绪: $description"
}

gw_ssh_ready() {
    gw_ssh 'true'
}

gw_services_ready() {
    gw_ssh 'systemctl is-active --quiet olsrd2-mesh.service gre-meshd-mesh.service'
}

node_ssh_ready() {
    node_ssh "$1" 'true'
}

node_ssh_services_ready() {
    node_ssh "$1" 'pidof olsrd2 >/dev/null && pidof gre-meshd >/dev/null'
}

l3_via_l2a_ready() {
    l3_via_l2a_ssh "$1" 'true'
}

l3_via_l2a_services_ready() {
    l3_via_l2a_ssh "$1" 'pidof olsrd2 >/dev/null && pidof gre-meshd >/dev/null'
}

node_adb_ready() {
    adb_selector_for_role "$1" >/dev/null
}

node_adb_services_ready() {
    local selector
    selector=$(adb_selector_for_role "$1") || return 1
    adb -s "$selector" shell 'pidof olsrd2 >/dev/null && pidof gre-meshd >/dev/null' \
        </dev/null >/dev/null 2>&1
}

restart_role_core_via_adb() {
    local role="$1" transport
    transport=$(adb_transport_for_role "$role") || return 1
    log "拓扑收尾重启: ${role^^} (transport_id:$transport)"
    # Run a bounded, deterministic restart instead of invoking the init script
    # through adb. BusyBox can keep an adb transport open for a script with
    # background children, and an extra outer nohup can return before the
    # restart has actually executed. The foreground sleeps here also prevent
    # pidof from seeing the processes that were just killed.
    timeout 30 adb -t "$transport" shell "sh -c '
        test \"\$(cat /etc/olsrd2-topology-role 2>/dev/null)\" = \"$role\" || exit 42
        killall -9 gre-meshd olsrd2 2>/dev/null || true
        sleep 2
        rm -f /var/run/OLSRd2.lock
        nohup /usr/sbin/olsrd2 -l /etc/olsrd2/olsrd2.conf >/var/log/olsrd2.log 2>&1 </dev/null &
        sleep 4
        pidof olsrd2 >/dev/null || exit 1
        nohup /usr/sbin/gre-meshd --debug --topology-role $role --backbone-subnet 192.168.10.0/24 >/var/log/gre-meshd.log 2>&1 </dev/null &
        sleep 2
        pidof gre-meshd >/dev/null || exit 1
    '" </dev/null
    wait_until "${role^^} 收尾重启后的核心服务" node_adb_services_ready "$role"
}

reconcile_topology_via_adb() {
    # After all four deployments, restart in topology order. This gives each
    # downstream node fresh HELLOs from already-stable upstream originators.
    restart_role_core_via_adb l2a
    restart_role_core_via_adb l2b
    restart_role_core_via_adb l3
}

verify_until_ready() {
    local deadline=$((SECONDS + WAIT_TIMEOUT))
    local output_file
    output_file=$(mktemp /tmp/olsrd2-topology-verify.XXXXXX)
    while true; do
        if GW_IP="$GW_IP" "$VERIFY_SCRIPT" >"$output_file" 2>&1; then
            cat "$output_file"
            rm -f "$output_file"
            return 0
        fi
        if [ "$SECONDS" -ge "$deadline" ]; then
            cat "$output_file" >&2
            rm -f "$output_file"
            return 1
        fi
        log "拓扑尚未完全收敛，${POLL_INTERVAL}s 后重试验收"
        sleep "$POLL_INTERVAL"
    done
}

deploy_args=(--core-only)
if "$WITH_LINKD"; then
    deploy_args=(--with-linkd)
fi

run_deploy() {
    local label="$1"
    shift
    log "开始部署: $label"
    if "$DRY_RUN"; then
        command_string "$DEPLOY_SCRIPT" "$@" --gw-ip "$GW_IP" "${deploy_args[@]}"
        return
    fi
    GW_IP="$GW_IP" GW_SERIAL_PORT="" \
        "$DEPLOY_SCRIPT" "$@" --gw-ip "$GW_IP" "${deploy_args[@]}"
    log "部署完成: $label"
}

role_target_ip() {
    case "$1" in
        l2a) printf '%s\n' "$L2A_TARGET_IP" ;;
        l2b) printf '%s\n' "$L2B_TARGET_IP" ;;
        l3) printf '%s\n' "$L3_TARGET_IP" ;;
    esac
}

deploy_node() {
    local role="$1" ip
    ip=$(role_target_ip "$role")
    if [ "$NODE_TRANSPORT" = adb ]; then
        if ! "$DRY_RUN"; then
            wait_until "$role ADB" node_adb_ready "$role"
        fi
        run_deploy "${role^^}" node --adb auto --role "$role"
        if ! "$DRY_RUN"; then
            wait_until "$role 核心服务" node_adb_services_ready "$role"
        fi
    else
        if [ "$role" = l3 ]; then
            local l3_access_ip
            if "$DRY_RUN"; then
                l3_access_ip="${L3_PHYSICAL_IP:-<discover-from-l2a-lease>}"
            else
                wait_until "L3 DHCP lease on L2A" discover_l3_physical_ip
                l3_access_ip=$(discover_l3_physical_ip)
                log "L3 独立部署路径: GW -> L2A($L2A_TARGET_IP) -> $l3_access_ip"
                wait_until "l3 SSH via L2A ($l3_access_ip)" l3_via_l2a_ready "$l3_access_ip"
            fi
            run_deploy L3 node --ip "$l3_access_ip" --role l3 --via "root@$L2A_TARGET_IP"
            if ! "$DRY_RUN"; then
                # L3 restarts DHCP while it is deployed. Resolve the lease
                # again in case the physical address changed.
                wait_until "L3 refreshed DHCP lease on L2A" discover_l3_physical_ip
                l3_access_ip=$(discover_l3_physical_ip)
                wait_until "l3 核心服务 via L2A" l3_via_l2a_services_ready "$l3_access_ip"
            fi
            return
        fi
        if ! "$DRY_RUN"; then
            wait_until "$role SSH ($ip)" node_ssh_ready "$ip"
        fi
        run_deploy "${role^^}" node --ip "$ip" --role "$role"
        if ! "$DRY_RUN"; then
            wait_until "$role 核心服务" node_ssh_services_ready "$ip"
        fi
    fi
}

run_verification() {
    "$VERIFY" || {
        log "已跳过拓扑验收"
        return
    }
    if "$DRY_RUN"; then
        command_string "$VERIFY_SCRIPT"
        return
    fi
    if ! command -v adb >/dev/null 2>&1 || ! all_adb_roles_visible; then
        log "警告: 三个 ADB 角色未全部可见，现有验收脚本无法检查节点；已跳过完整验收"
        return
    fi
    log "等待拓扑稳定 ${SETTLE_TIME}s"
    sleep "$SETTLE_TIME"
    log "执行固定拓扑验收"
    if GW_IP="$GW_IP" "$VERIFY_SCRIPT"; then
        return
    fi

    log "首次验收未通过，执行一次 L2A -> L2B -> L3 拓扑收尾重启"
    reconcile_topology_via_adb
    log "等待收尾重启后的拓扑收敛"
    verify_until_ready
}

main() {
    [ -x "$DEPLOY_SCRIPT" ] || die "找不到部署脚本: $DEPLOY_SCRIPT"
    acquire_lock
    discover_gw_ip
    resolve_node_transport

    log "部署计划: GW($GW_IP) -> L2A($L2A_TARGET_IP) -> L2B($L2B_TARGET_IP) -> L3($L3_TARGET_IP)"

    if ! "$DRY_RUN"; then
        wait_until "GW SSH ($GW_IP)" gw_ssh_ready
    fi
    run_deploy GW gw
    if ! "$DRY_RUN"; then
        wait_until "GW 核心服务" gw_services_ready
    fi

    deploy_node l2a
    deploy_node l2b
    deploy_node l3
    run_verification

    log "四节点总控部署完成，GW_IP=$GW_IP"
}

main
