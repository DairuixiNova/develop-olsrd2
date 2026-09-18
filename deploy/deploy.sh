#!/usr/bin/env bash
# olsrd2 一键部署脚本
#
# 部署顺序 (拓扑: GW → 所有 mesh 节点, 星型):
#   1. ./deploy/deploy.sh gw                        # 先部署 GW
#   2. ./deploy/deploy.sh node --ip 192.168.10.194  # L2/L2B (GW→WAPI 直连)
#   3. ./deploy/deploy.sh node --ip 10.0.0.109     # L3+ (GW→mesh, 需 mesh 已建立)
#
# 非 GW 节点统一通过 GW 作为跳板 (deploy.conf 中配置 GW 连接信息)。
# GW 可通过 WAPI AP (192.168.10.x) 或 mesh 路由 (10.x.x.x) 到达目标。

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

# ---- 加载 GW 配置 ----
DEPLOY_CONF="$SCRIPT_DIR/deploy.conf"
if [ -f "$DEPLOY_CONF" ]; then
    source "$DEPLOY_CONF"
else
    echo "[deploy] 警告: 未找到 $DEPLOY_CONF, 使用默认值"
fi

# All settings keep an environment-provided value. deploy.conf.example uses
# the same pattern so a serial discovery wrapper can export GW_IP directly.
GW_IP="${GW_IP:-172.30.154.63}"
GW_USER="${GW_USER:-cat}"
GW_PASS="${GW_PASS:-temppwd}"
GW_SERIAL_PORT="${GW_SERIAL_PORT:-}"
GW_SERIAL_BAUD="${GW_SERIAL_BAUD:-1500000}"
GW_SERIAL_TIMEOUT="${GW_SERIAL_TIMEOUT:-90}"
GW_SERIAL_INTERFACE="${GW_SERIAL_INTERFACE:-eth1}"
GW_MANAGEMENT_SUBNET="${GW_MANAGEMENT_SUBNET:-172.30.154.0/24}"
GW_SERIAL_USER="${GW_SERIAL_USER:-$GW_USER}"
GW_SERIAL_PASS="${GW_SERIAL_PASS:-$GW_PASS}"

print_usage() {
    echo "用法:"
    echo "  SSH 跳板: $0 <gw|node> --ip <ip> [--role <l2a|l2b|l3>] [--subnet <net>] [--via <host>] [--dry-run]"
    echo "  串口发现: $0 gw --gw-serial <device|auto>"
    echo "  ADB 直连: $0 node --adb <usb|auto> --role <l2a|l2b|l3> [--subnet <net>] [--dry-run]"
    echo ""
    echo "  gw      Gateway 模式 (SSH 部署, 默认 cat@172.30.154.63)"
    echo "  node    Mesh 节点模式"
    echo ""
    echo "选项:"
    echo "  --ip      目标 IP (SSH 模式必填; ADB 模式可选, 自动检测)"
    echo "  --gw-ip   显式指定 GW 管理 IP（覆盖 deploy.conf）"
    echo "  --gw-serial  通过串口发现 GW 管理 IP；设备路径或 auto"
    echo "  --gw-serial-baud  串口波特率 (RK3568 默认: 1500000)"
    echo "  --gw-serial-timeout  串口轮询超时秒数 (默认: 90)"
    echo "  --gw-serial-interface  GW 管理接口 (默认: eth1)"
    echo "  --gw-management-subnet  GW 管理网段过滤 (默认: 172.30.154.0/24)"
    echo "  --adb     ADB USB 路径，或 auto 按持久角色/eth0 地址自动发现节点"
    echo "  --role    固定拓扑角色: l2a, l2b 或 l3"
    echo "  --subnet  下行子网 (如 10.0.2.0/24), 覆盖自动分配"
    echo "  --backbone-subnet  GW/L2 骨干网 (默认: 192.168.10.0/24)"
    echo "  --gw-backbone  GW eth0 骨干地址 (默认: 192.168.10.1/24)"
    echo "  --l2a-uplink  L2A eth1 静态地址 (默认: 192.168.10.193/24)"
    echo "  --l2b-uplink  L2B eth1 静态地址 (默认: 192.168.10.145/24)"
    echo "  --via     GW→VIA→TARGET 跳板 (仅 SSH 模式, 如 --via root@192.168.10.194)"
    echo "  --user    SSH 用户名 (默认: GW=cat, node=root)"
    echo "  --pass    SSH 密码"
    echo "  --dry-run  仅显示操作，不执行"
    echo "  --with-linkd 额外部署 linkd（默认仅部署 olsrd2 和 gre-meshd）"
    echo "  --core-only 仅部署 olsrd2 和 gre-meshd（兼容旧调用）"
    exit 1
}

# ---- 参数解析 ----
MODE=""
TARGET_IP=""
TARGET_USER=""
TARGET_PASS=""
DRY_RUN=false
CORE_ONLY=true
SUBNET=""
VIA_HOST=""  # L3+ 首次部署: GW→VIA→TARGET (如 root@192.168.10.194)
ADB_USB=""   # ADB 直连模式: USB 路径 (如 usb:2-2), 跳过 SSH 跳板
TOPOLOGY_ROLE=""
BACKBONE_SUBNET="192.168.10.0/24"
GW_BACKBONE_CIDR="${GW_BACKBONE_CIDR:-192.168.10.1/24}"
L2A_UPLINK_CIDR="192.168.10.193/24"
L2B_UPLINK_CIDR="192.168.10.145/24"

while [[ $# -gt 0 ]]; do
    case "$1" in
        gw|node)
            MODE="$1"
            shift
            ;;
        --ip)
            TARGET_IP="$2"
            shift 2
            ;;
        --gw-ip)
            GW_IP="$2"
            shift 2
            ;;
        --gw-serial)
            GW_SERIAL_PORT="$2"
            shift 2
            ;;
        --gw-serial-baud)
            GW_SERIAL_BAUD="$2"
            shift 2
            ;;
        --gw-serial-timeout)
            GW_SERIAL_TIMEOUT="$2"
            shift 2
            ;;
        --gw-serial-interface)
            GW_SERIAL_INTERFACE="$2"
            shift 2
            ;;
        --gw-management-subnet)
            GW_MANAGEMENT_SUBNET="$2"
            shift 2
            ;;
        --user)
            TARGET_USER="$2"
            shift 2
            ;;
        --pass)
            TARGET_PASS="$2"
            shift 2
            ;;
        --subnet)
            SUBNET="$2"
            shift 2
            ;;
        --via)
            VIA_HOST="$2"
            shift 2
            ;;
        --adb)
            ADB_USB="$2"
            shift 2
            ;;
        --role)
            TOPOLOGY_ROLE="${2,,}"
            shift 2
            ;;
        --backbone-subnet)
            BACKBONE_SUBNET="$2"
            shift 2
            ;;
        --gw-backbone)
            GW_BACKBONE_CIDR="$2"
            shift 2
            ;;
        --l2a-uplink)
            L2A_UPLINK_CIDR="$2"
            shift 2
            ;;
        --l2b-uplink)
            L2B_UPLINK_CIDR="$2"
            shift 2
            ;;
        --dry-run)
            DRY_RUN=true
            shift
            ;;
        --core-only)
            CORE_ONLY=true
            shift
            ;;
        --with-linkd)
            CORE_ONLY=false
            shift
            ;;
        -h|--help)
            print_usage
            ;;
        *)
            echo "未知参数: $1"
            print_usage
            ;;
    esac
done

if [ -z "$MODE" ]; then
    print_usage
fi

# Serial discovery runs before any build or remote mutation. stdout from the
# helper contains only the address; progress and errors stay on stderr.
if [ -n "$GW_SERIAL_PORT" ]; then
    DISCOVER_GW="$PROJECT_DIR/scripts/discover-gw-ip.py"
    if [ ! -x "$DISCOVER_GW" ]; then
        echo "[deploy] 错误: 串口发现器不存在或不可执行: $DISCOVER_GW" >&2
        exit 1
    fi
    echo "[deploy] 通过串口发现 GW 管理 IP: $GW_SERIAL_PORT" >&2
    if ! DISCOVERED_GW_IP=$(
        GW_SERIAL_USER="$GW_SERIAL_USER" GW_SERIAL_PASS="$GW_SERIAL_PASS" \
            "$DISCOVER_GW" \
            --port "$GW_SERIAL_PORT" \
            --baud "$GW_SERIAL_BAUD" \
            --timeout "$GW_SERIAL_TIMEOUT" \
            --interface "$GW_SERIAL_INTERFACE" \
            --network "$GW_MANAGEMENT_SUBNET"
    ); then
        echo "[deploy] 错误: 无法通过串口发现 GW 管理 IP" >&2
        exit 1
    fi
    GW_IP="$DISCOVERED_GW_IP"
    echo "[deploy] GW 管理 IP: $GW_IP" >&2
fi

# ---- 默认值 ----
if [ -z "$TARGET_IP" ]; then
    if [ "$MODE" = "gw" ]; then
        TARGET_IP="$GW_IP"
    else
        TARGET_IP="192.168.10.129"
    fi
fi

if [ -z "$TARGET_USER" ]; then
    if [ "$MODE" = "gw" ]; then
        TARGET_USER="$GW_USER"
    else
        TARGET_USER="root"
    fi
fi

if [ -z "$TARGET_PASS" ]; then
    if [ "$MODE" = "gw" ]; then
        TARGET_PASS="$GW_PASS"
    else
        TARGET_PASS=""
    fi
fi

# ---- 路径 ----
REMOTE_BIN="/usr/sbin/olsrd2"
REMOTE_CONF="/etc/olsrd2/olsrd2.conf"
REMOTE_BACKUP="/usr/sbin/olsrd2.bak.$(date +%Y%m%d%H%M%S)"

if [ "$MODE" = "gw" ]; then
    BUILD_PLATFORM="gw"
    CONFIG_FILE="$SCRIPT_DIR/config/olsrd2.gw.conf"
    SUDO="sudo"
    REMOTE_TMP="/tmp/olsrd2-deploy"
else
    BUILD_PLATFORM="node"
    CONFIG_FILE="$SCRIPT_DIR/config/olsrd2.node.conf"
    SUDO=""
    REMOTE_TMP="/tmp/olsrd2-deploy"
fi

# ---- 工具函数 (需在 ADB 初始化前定义) ----
say() { echo -e "\033[1;32m[deploy]\033[0m $*"; }
warn() { echo -e "\033[1;33m[deploy]\033[0m $*"; }
err() { echo -e "\033[1;31m[deploy]\033[0m $*"; exit 1; }

# ---- ADB 模式参数检查 ----
if [ -n "$ADB_USB" ]; then
    [ "$MODE" = "node" ] || err "--adb 仅支持 node 模式 (GW 无 USB 连接)"
    # Role resolution is intentionally deferred until main(): after a cold
    # reboot the same boards can appear on different usb: bus paths.
    VIA_HOST=""
fi

OUTPUT_DIR="$PROJECT_DIR/output/$BUILD_PLATFORM"
BIN_PATH="$OUTPUT_DIR/olsrd2"
SUBNET_CONF="$SCRIPT_DIR/subnets.conf"

# Init subnets.conf from example if not present
if [ ! -f "$SUBNET_CONF" ] && [ -f "$SCRIPT_DIR/subnets.conf.example" ]; then
    cp "$SCRIPT_DIR/subnets.conf.example" "$SUBNET_CONF"
fi

# ---- 下行子网分配 ----
# GW:   管理网段预配在设备上，跳过
# node: 顺序分配唯一下行子网 10.0.N.0/24
auto_assign_subnet() {
    if [ "$MODE" != "node" ]; then
        return 0
    fi

    # An explicit role/subnet is authoritative. Do not revive an old dynamic
    # allocation from subnets.conf for this fixed four-node topology.
    if [ -n "$SUBNET" ]; then
        return 0
    fi

    # Check if already assigned
    if grep -q "^$TARGET_IP " "$SUBNET_CONF" 2>/dev/null; then
        SUBNET=$(awk -v ip="$TARGET_IP" '$1==ip {print $3}' "$SUBNET_CONF")
        say "已有分配: $TARGET_IP → $SUBNET"
        return 0
    fi

    if [ -z "$SUBNET" ]; then
        # Find next available sequential subnet (10.0.N.0/24)
        local max_n
        max_n=$(awk '$2=="node" {split($3,a,"."); if(a[3]+0>max) max=a[3]+0} END{print max+0}' "$SUBNET_CONF")
        SUBNET="10.0.${max_n}.0/24"
        say "顺序分配: $TARGET_IP → $SUBNET (10.0.${max_n}.0/24)"
    fi
}

resolve_topology_role() {
    if [ "$MODE" = "gw" ]; then
        TOPOLOGY_ROLE="gw"
        return 0
    fi

    case "$TOPOLOGY_ROLE" in
        l2a)
            [ -n "$SUBNET" ] && [ "$SUBNET" != "10.0.0.0/24" ] && \
                err "L2A 的下行子网必须是 10.0.0.0/24 (当前: $SUBNET)"
            SUBNET="10.0.0.0/24"
            ;;
        l2b)
            [ -n "$SUBNET" ] && [ "$SUBNET" != "10.0.1.0/24" ] && \
                err "L2B 的下行子网必须是 10.0.1.0/24 (当前: $SUBNET)"
            SUBNET="10.0.1.0/24"
            ;;
        l3)
            [ -n "$SUBNET" ] && [ "$SUBNET" != "10.0.2.0/24" ] && \
                err "L3 的下行子网必须是 10.0.2.0/24 (当前: $SUBNET)"
            SUBNET="10.0.2.0/24"
            ;;
        *)
            err "node 模式必须指定 --role l2a、l2b 或 l3，防止误改上联接口"
            ;;
    esac
}

role_from_downlink_cidr() {
    case "$1" in
        10.0.0.1/*) echo l2a ;;
        10.0.1.1/*) echo l2b ;;
        10.0.2.1/*) echo l3 ;;
    esac
}

read_adb_role_marker() {
    adb -s "$1" shell "cat /etc/olsrd2-topology-role 2>/dev/null" </dev/null 2>/dev/null |
        tr -d '\r\n' || true
}

read_adb_downlink_cidr() {
    adb -s "$1" shell "ip -4 -o addr show dev eth0 scope global 2>/dev/null | awk '{print \$4}' | head -n 1" </dev/null 2>/dev/null |
        tr -d '\r\n' || true
}

resolve_adb_target() {
    [ -n "$ADB_USB" ] || return 0

    local candidate marker downlink inferred selected="" matches=0
    if [ "$ADB_USB" = "auto" ]; then
        while IFS= read -r candidate; do
            [ -n "$candidate" ] || continue
            marker=$(read_adb_role_marker "$candidate")
            downlink=$(read_adb_downlink_cidr "$candidate")
            inferred=$(role_from_downlink_cidr "$downlink")
            if [ "$marker" = "$TOPOLOGY_ROLE" ] || { [ -z "$marker" ] && [ "$inferred" = "$TOPOLOGY_ROLE" ]; }; then
                selected="$candidate"
                matches=$((matches + 1))
            fi
        # T153 boards can report the same Android serial. Prefer adb's unique
        # usb: transport detail when present; other adb versions only expose
        # the serial in column one, so retain it as a fallback.
        done < <(adb devices -l | awk '$2=="device" { for (i=1; i<=NF; i++) if ($i ~ /^usb:/) { print $i; next } print $1 }')

        [ "$matches" -gt 0 ] || err "未找到角色 $TOPOLOGY_ROLE 的 ADB 节点；首次部署请指定实际 --adb 路径"
        [ "$matches" -eq 1 ] || err "发现多个角色 $TOPOLOGY_ROLE 的 ADB 节点，拒绝继续部署"
        ADB_USB="$selected"
        say "ADB 自动发现: $TOPOLOGY_ROLE → $ADB_USB"
    fi

    if ! adb -s "$ADB_USB" shell "echo ok" > /dev/null 2>&1; then
        err "ADB 设备 $ADB_USB 未找到 (执行 adb devices -l 确认)"
    fi

    marker=$(read_adb_role_marker "$ADB_USB")
    downlink=$(read_adb_downlink_cidr "$ADB_USB")
    inferred=$(role_from_downlink_cidr "$downlink")
    if [ -n "$marker" ] && [ "$marker" != "$TOPOLOGY_ROLE" ]; then
        err "ADB 设备 $ADB_USB 的持久角色是 $marker，不是 $TOPOLOGY_ROLE；请使用 --adb auto"
    fi
    if [ -z "$marker" ] && [ -n "$inferred" ] && [ "$inferred" != "$TOPOLOGY_ROLE" ]; then
        err "ADB 设备 $ADB_USB 的 eth0 表明其角色是 $inferred，不是 $TOPOLOGY_ROLE；请使用正确路径或 --adb auto"
    fi

    say "ADB 直连模式: $ADB_USB"
    if [ -z "$TARGET_IP" ] || [ "$TARGET_IP" = "192.168.10.129" ]; then
        local detected
        detected=$(adb -s "$ADB_USB" shell "ip -4 -o addr show dev eth1 scope global 2>/dev/null | awk '{print \$4}' | head -n 1" 2>/dev/null | tr -d '\r\n' || true)
        detected="${detected%/*}"
        case "$detected" in
            169.254.*|192.168.71.*|"") ;;
            *) TARGET_IP="$detected"; say "  设备 eth1 IP: $TARGET_IP" ;;
        esac
        if [ "$TARGET_IP" = "192.168.10.129" ] || [ -z "$TARGET_IP" ]; then
            if [ -n "$downlink" ]; then
                TARGET_IP="${downlink%/*}"
                say "  设备 eth0 IP: $TARGET_IP"
            else
                TARGET_IP="adb:${ADB_USB}"
                say "  标识: $TARGET_IP (无有效 IP)"
            fi
        fi
    fi
}

save_subnet() {
    if [ "$MODE" != "node" ]; then
        return 0
    fi
    if grep -q "^$TARGET_IP " "$SUBNET_CONF" 2>/dev/null; then
        # Update existing
        sed -i "s|^$TARGET_IP .*|$TARGET_IP node $SUBNET $MODE|" "$SUBNET_CONF"
    else
        echo "$TARGET_IP node $SUBNET" >> "$SUBNET_CONF"
    fi
    say "已记录: $TARGET_IP → $SUBNET"
}

# ---- 配置下行子网 ----
configure_downlink() {
    if [ "$MODE" != "node" ]; then
        return 0
    fi

    local node_ip="${SUBNET%/*}"          # 10.193.0.1/24 → 10.193.0.1
    local net_ip
    IFS=. read -r a b c _ <<< "$node_ip"
    net_ip="$a.$b.$c.1"                   # gateway address for the subnet

    say "配置下行: eth0 ← $net_ip/${SUBNET#*/}"

    do_ssh "
        # 确保 eth0 已启用 (冷启动后可能为 DOWN)
        ip link set eth0 up

        # eth0 is owned by this deployment. Clear stale addresses left by old
        # DHCP/static deployments, then install the fixed AP/downlink address.
        ip -4 addr flush dev eth0 scope global 2>/dev/null || true
        ip addr replace ${net_ip}/${SUBNET#*/} dev eth0

        # Configure dnsmasq for downlink DHCP
        cat > /etc/dnsmasq.conf << EOF
interface=eth0
bind-interfaces
dhcp-range=${a}.${b}.${c}.100,${a}.${b}.${c}.200,12h
dhcp-option=3,${net_ip}
dhcp-option=6,${net_ip}
EOF

        # The old daemon can keep the former eth0 address briefly after a
        # flush. Wait for it to exit and fail deployment if the replacement
        # cannot bind, rather than printing a false success message.
        killall -9 dnsmasq 2>/dev/null || true
        sleep 1
        dnsmasq
        sleep 1
        pidof dnsmasq >/dev/null 2>&1 || { echo 'ERROR: dnsmasq failed to start'; exit 1; }
        echo 'dnsmasq started on eth0'

        # MASQUERADE for WAPI AP L3 filtering workaround
        # 先清理旧规则防止累积 (每次部署 -A 叠加)
        while iptables -t nat -D POSTROUTING -o eth1 -j MASQUERADE 2>/dev/null; do :; done
        while iptables -t nat -D POSTROUTING -o eth2 -j MASQUERADE 2>/dev/null; do :; done
        iptables -t nat -A POSTROUTING -o eth1 -j MASQUERADE 2>/dev/null
        iptables -t nat -A POSTROUTING -o eth2 -j MASQUERADE 2>/dev/null
    "
    say "下行已配置: $net_ip/${SUBNET#*/}, DHCP ${a}.${b}.${c}.100-200"
}

# ---- SSH 辅助 ----
SSH_OPTS="-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=5"

_ssh_cmd() {
    # GW: 直连. Node: GW 单跳 -J
    if [ "$MODE" = "gw" ]; then
        echo "sshpass -p $TARGET_PASS ssh -T -n $SSH_OPTS ${TARGET_USER}@${TARGET_IP}"
    else
        echo "sshpass -p $GW_PASS ssh -T -n $SSH_OPTS -J ${GW_USER}@${GW_IP} ${TARGET_USER}@${TARGET_IP}"
    fi
}

_scp_cmd() {
    if [ "$MODE" = "gw" ]; then
        echo "sshpass -p $TARGET_PASS scp $SSH_OPTS"
    else
        echo "sshpass -p $GW_PASS scp $SSH_OPTS -o ProxyJump=${GW_USER}@${GW_IP}"
    fi
}

do_ssh() {
    if [ -n "$ADB_USB" ]; then
        # ADB 直连: base64 编码绕过命令长度限制和特殊字符问题
        local encoded
        encoded=$(echo "$1" | base64 -w0 2>/dev/null || echo "$1" | base64)
        adb -s "$ADB_USB" shell "echo $encoded | base64 -d | sh"
        return
    fi
    if [ -n "$VIA_HOST" ]; then
        # GW → VIA → TARGET: cat 管道直接传命令, 比 base64 更可靠
        local via_cmd
        if [ -n "$TARGET_PASS" ]; then
            via_cmd="cat | sshpass -p '$TARGET_PASS' ssh -T $SSH_OPTS -J $VIA_HOST ${TARGET_USER}@${TARGET_IP} sh"
        else
            # The GW image does not ship sshpass.  Node deployments normally
            # use key-based root SSH, so keep the second hop dependency-free.
            via_cmd="cat | ssh -T $SSH_OPTS -J $VIA_HOST ${TARGET_USER}@${TARGET_IP} sh"
        fi
        echo "$1" | sshpass -p "$GW_PASS" ssh -T $SSH_OPTS "${GW_USER}@${GW_IP}" "$via_cmd"
        return
    fi
    local ssh_cmd
    ssh_cmd=$(_ssh_cmd)
    if [ -n "$SUDO" ]; then
        local encoded
        encoded=$(echo "$1" | base64 -w0)
        $ssh_cmd "echo $encoded | base64 -d | sudo sh"
    else
        $ssh_cmd "$@"
    fi
}

do_scp() {
    if [ -n "$ADB_USB" ]; then
        # ADB 直连: push 文件. 从 user@host:path 提取路径
        local src="$1" remote_path="${2##*:}"
        local remote_dir
        remote_dir="$(dirname "$remote_path")"
        adb -s "$ADB_USB" shell "mkdir -p $remote_dir" 2>/dev/null
        if ! adb -s "$ADB_USB" push "$src" "$remote_path" 2>&1; then
            err "ADB push 失败: $src → $remote_path"
        fi
        # 验证推送完整性 (比较文件大小)
        local local_size remote_size
        local_size=$(stat -c%s "$src" 2>/dev/null || echo 0)
        remote_size=$(adb -s "$ADB_USB" shell "stat -c%s '$remote_path' 2>/dev/null" 2>/dev/null | tr -d '\r\n' || echo 0)
        if [ "$local_size" != "$remote_size" ]; then
            err "ADB push 校验失败: $src ($local_size bytes) → $remote_path ($remote_size bytes)"
        fi
        return
    fi
    if [ -n "$VIA_HOST" ]; then
        # VIA 模式: 管道传文件. 提取 dst 中的远程路径 (user@host:path → path)
        local src="$1" remote="${2#*:}"
        say "    管道传输: \$(basename "$src") → $remote"
        local remote_dir
        remote_dir="$(dirname "$remote")"
        local via_scp_cmd
        if [ -n "$TARGET_PASS" ]; then
            via_scp_cmd="cat | sshpass -p '$TARGET_PASS' ssh -T $SSH_OPTS -J $VIA_HOST ${TARGET_USER}@${TARGET_IP} \"mkdir -p $remote_dir && cat > $remote\""
        else
            # See the corresponding do_ssh branch above.
            via_scp_cmd="cat | ssh -T $SSH_OPTS -J $VIA_HOST ${TARGET_USER}@${TARGET_IP} \"mkdir -p $remote_dir && cat > $remote\""
        fi
        sshpass -p "$GW_PASS" ssh -T $SSH_OPTS "${GW_USER}@${GW_IP}" "$via_scp_cmd" < "$src"
    else
        local scp_cmd
        scp_cmd=$(_scp_cmd)
        $scp_cmd "$@"
    fi
}

# ---- 步骤 ----

build_binary() {
    say "编译 olsrd2 ($BUILD_PLATFORM)..."
    "$PROJECT_DIR/scripts/build.sh" "$BUILD_PLATFORM"
    if [ ! -f "$BIN_PATH" ]; then
        err "编译失败: 找不到 $BIN_PATH"
    fi
    say "二进制: $BIN_PATH ($(du -h "$BIN_PATH" | cut -f1))"
}

build_gre_meshd() {
    local gre_meshd_bin="$OUTPUT_DIR/gre-meshd"
    local gre_meshd_src="$PROJECT_DIR/daemons/gre-meshd"

    say "编译 gre-meshd (Go)..."
    local goos="" goarch="" goarm=""
    case "$BUILD_PLATFORM" in
        gw) goos="linux"; goarch="arm64" ;;
        node) goos="linux"; goarch="arm"; goarm="7" ;;
        native) goos="linux"; goarch="amd64" ;;
    esac

    # 生成 gre-meshd 版本号
    local go_ver
    local go_git_commit=$(git -C "$PROJECT_DIR" rev-parse --short=7 HEAD 2>/dev/null || echo "unknown")
    local go_tag=$(git -C "$PROJECT_DIR" describe --tags --abbrev=0 2>/dev/null || echo "unknown")
    go_ver="yuukang/olsrd2 ${go_tag}-g${go_git_commit}"
    if ! git -C "$PROJECT_DIR" diff-index --ignore-submodules=dirty --quiet HEAD -- 2>/dev/null; then
        go_ver="${go_ver}-dev"
    fi

    CGO_ENABLED=0 GOOS=$goos GOARCH=$goarch GOARM=$goarm \
        go build -a -ldflags="-s -w -X 'main.version=${go_ver}'" -o "$gre_meshd_bin" "$gre_meshd_src/gre-meshd.go"
    if [ ! -f "$gre_meshd_bin" ]; then
        err "gre-meshd Go 编译失败"
    fi
    say "gre-meshd: $gre_meshd_bin ($(du -h "$gre_meshd_bin" | cut -f1))"
}

check_connectivity() {
    if [ -n "$ADB_USB" ]; then
        say "检查 ADB 连接 $ADB_USB ..."
        if do_ssh "echo ok" > /dev/null 2>&1; then
            say "ADB 连接成功"
        else
            err "无法连接到 ADB 设备 $ADB_USB (执行 adb devices -l 确认)"
        fi
        return
    fi
    say "检查连接 $TARGET_USER@$TARGET_IP ..."
    if do_ssh "echo ok" > /dev/null 2>&1; then
        say "SSH 连接成功"
    else
        err "无法连接到 $TARGET_USER@$TARGET_IP"
    fi
}

configure_gw_backbone() {
    [ "$MODE" = "gw" ] || return 0

    local gw_backbone_ip="${GW_BACKBONE_CIDR%/*}"
    say "配置 GW 骨干: eth0 ← $GW_BACKBONE_CIDR"
    do_ssh "
        # eth1 carries the management SSH session; only change eth0 here.
        # NetworkManager must know the fixed address as well, otherwise a
        # reboot replaces it with DHCP/link-local state before olsrd2 starts.
        if command -v nmcli >/dev/null 2>&1; then
            eth0_uuid=\$(nmcli -t -f UUID,DEVICE connection show 2>/dev/null |
                awk -F: '\$2==\"eth0\" {print \$1; exit}')
            if [ -n \"\$eth0_uuid\" ]; then
                nmcli connection modify \"\$eth0_uuid\" \
                    ipv4.method manual \
                    ipv4.addresses $GW_BACKBONE_CIDR \
                    ipv4.never-default yes \
                    ipv4.gateway \"\" \
                    ipv4.dns \"\" \
                    connection.autoconnect yes >/dev/null 2>&1 || true
                nmcli connection up \"\$eth0_uuid\" >/tmp/olsrd2-gw-eth0-nmcli.log 2>&1 || true
            fi
        fi

        ip link set eth0 up
        ip -4 addr flush dev eth0 scope global 2>/dev/null || true
        ip addr replace $GW_BACKBONE_CIDR dev eth0
        ip route replace $BACKBONE_SUBNET dev eth0 src $gw_backbone_ip
        while ip route del default dev eth0 2>/dev/null; do :; done
        # Never reuse a management/DHCP address as the GRE originator.
        rm -f /etc/gre-meshd-originator
        ip -4 -o addr show dev eth0 scope global
    "
}

stop_old_service() {
    say "停止旧 olsrd/olsrd2 进程..."
    do_ssh "
        # A loaded systemd unit survives removal of its unit file until the
        # next daemon-reload. Stop it before killall, otherwise Restart=
        # races the binary replacement and leaves the old executable busy.
        if [ \"$MODE\" = \"gw\" ] && command -v systemctl >/dev/null 2>&1; then
            sudo systemctl stop gre-meshd-mesh.service olsrd2-mesh.service 2>/dev/null || true
            sudo systemctl reset-failed gre-meshd-mesh.service olsrd2-mesh.service 2>/dev/null || true
        fi
        killall -9 olsrd  2>/dev/null || true
        killall -9 olsrd2 2>/dev/null || true
        killall -9 linkd 2>/dev/null || true
        killall -9 gre-meshd 2>/dev/null || true
        if [ "$MODE" = "gw" ]; then
            pids=\$(pgrep -f '/usr/sbin/olsrd2-static-gre-watch' 2>/dev/null || true)
            [ -z "\$pids" ] || kill -9 \$pids 2>/dev/null || true
            rm -f /usr/sbin/olsrd2-static-gre-watch
        fi
        sleep 2
        pidof olsrd olsrd2 linkd gre-meshd 2>/dev/null && echo '(still running!)' || echo '(stopped)'
    " || true
}

remove_auto_start() {
    say "删除自启动脚本..."
    do_ssh "
        echo '=== 删除前 ==='
        ls /etc/init.d/*olsr* 2>/dev/null || echo '(无)'
        ls /etc/systemd/system/*olsr* 2>/dev/null || echo '(无 olsr unit)'

        rm -f /etc/init.d/S50olsr /etc/init.d/S52olsrd2-mesh /etc/init.d/S??olsrd* /etc/init.d/olsrd*
        rm -f /etc/systemd/system/olsrd*.service /etc/systemd/system/gre-meshd-mesh.service
        rm -f /etc/systemd/system/multi-user.target.wants/olsrd*.service
        rm -f /etc/systemd/system/multi-user.target.wants/gre-meshd-mesh.service

        if command -v systemctl &>/dev/null; then
            systemctl disable olsrd 2>/dev/null || true
            systemctl disable olsrd2 2>/dev/null || true
            systemctl daemon-reload 2>/dev/null || true
        fi

        echo '=== 删除后 ==='
        ls /etc/init.d/*olsr* 2>/dev/null || echo '(已清除)'
    " || true
}

deploy_files() {
    say "创建远程目录..."
    do_ssh "mkdir -p $REMOTE_TMP /tmp /etc/olsrd2 && chmod 777 $REMOTE_TMP 2>/dev/null"

    say "上传文件 (并行)..."
    # 并行推送 3 个二进制文件
    do_scp "$BIN_PATH" "${TARGET_USER}@${TARGET_IP}:$REMOTE_TMP/olsrd2" &
    do_scp "$CONFIG_FILE" "${TARGET_USER}@${TARGET_IP}:$REMOTE_TMP/olsrd2.conf" &
    # gre-meshd 推到 /tmp，后续部署步骤直接安装。
    local gre_meshd_bin="$OUTPUT_DIR/gre-meshd"
    local linkd_bin="$OUTPUT_DIR/linkd"
    [ -f "$gre_meshd_bin" ] && do_scp "$gre_meshd_bin" "${TARGET_USER}@${TARGET_IP}:/tmp/gre-meshd" &
    if [ "$CORE_ONLY" = false ]; then
        [ -f "$linkd_bin" ] && do_scp "$linkd_bin" "${TARGET_USER}@${TARGET_IP}:/tmp/linkd" &
        do_scp "$PROJECT_DIR/deploy/monitor.sh" "${TARGET_USER}@${TARGET_IP}:/tmp/monitor.sh" &
    fi
    wait

    say "备份并安装..."
    do_ssh "
        ls -1t $REMOTE_BIN.bak.* 2>/dev/null | sed -n '3,\$p' | while read old_backup; do
            rm -f \"\$old_backup\" 2>/dev/null && echo \"删除旧备份: \$old_backup\"
        done

        if [ -f $REMOTE_BIN ]; then
            cp $REMOTE_BIN $REMOTE_BACKUP
            echo '备份: $REMOTE_BIN → $REMOTE_BACKUP'
        fi

        [ -f $REMOTE_TMP/olsrd2 ] || { echo 'ERROR: staged olsrd2 binary is missing'; exit 1; }
        install -m 0755 $REMOTE_TMP/olsrd2 $REMOTE_BIN || { echo 'ERROR: cannot install olsrd2 binary'; exit 1; }
        install -m 0644 $REMOTE_TMP/olsrd2.conf $REMOTE_CONF || { echo 'ERROR: cannot install olsrd2 config'; exit 1; }

        # A cold boot can leave an intended STA port carrier-down while the
        # peer starts. Keep the complete topology in the OLSR configuration:
        # deleting eth2 here made a transient boot race permanently remove the
        # L2B-L3 adjacency until the next manual deployment. Keep L3 eth0 too:
        # it provides the stable 10.0.2.1 originator. lan_import still handles
        # its downlink advertisement; it does not create an upstream peer.
        if [ "$TOPOLOGY_ROLE" = "l2a" ] || [ "$TOPOLOGY_ROLE" = "l2b" ]; then
            sed -i '/^\[interface=eth2\]$/d' $REMOTE_CONF
        fi

        echo '=== 版本信息 ==='
        $REMOTE_BIN --version 2>&1 || true
        echo '=== 配置 ==='
        cat $REMOTE_CONF
    "
}

start_service() {
    say "启动 olsrd2 ($MODE 模式)..."
    do_ssh "
        killall -9 olsrd2 linkd gre-meshd 2>/dev/null || true
        sleep 2

        rm -f /var/run/OLSRd2.lock 2>/dev/null || true

        # 清理旧 GRE 隧道, 确保 gre-meshd 全新启动
        ip link show 2>/dev/null | grep -oE 'tgre[0-9]+' | while read t; do
            ip link del \$t 2>/dev/null && echo \"旧隧道 \$t 已删除\"
        done
        # A former manual GW-L2A GRE tunnel bypasses the topology manager.
        # The physical backbone remains an OLSRv2 link, not a one-sided GRE.
        ip link del t_gw_l2a 2>/dev/null || true

        if [ "$TOPOLOGY_ROLE" = "l3" ]; then
            while ip route del default dev eth1 2>/dev/null; do :; done
            while ip route del default dev eth2 2>/dev/null; do :; done
        fi

        nohup $REMOTE_BIN -l $REMOTE_CONF > /var/log/olsrd2.log 2>&1 &
        sleep 4

        PID=\$(pidof olsrd2 2>/dev/null)
        if [ -z \"\$PID\" ]; then
            echo 'ERROR: olsrd2 启动失败'
            cat /var/log/olsrd2.log 2>/dev/null || true
            exit 1
        fi
        echo \"olsrd2 已启动 (PID: \$PID)\"

        if [ "$MODE" = "gw" ]; then
            iptables -t nat -C POSTROUTING -o eth1 -j MASQUERADE 2>/dev/null || \
                iptables -t nat -A POSTROUTING -o eth1 -j MASQUERADE
            for iface in eth0 eth1; do
                ethtool -G \$iface rx 1024 tx 1024 2>/dev/null
                ethtool --set-eee \$iface eee off 2>/dev/null
                echo f > /sys/class/net/\$iface/queues/rx-0/rps_cpus 2>/dev/null
            done
            sysctl -w net.core.netdev_budget=600 2>/dev/null
        else
            for iface in eth0 eth1 eth2; do
                ip link show \$iface 2>/dev/null | grep -q 'state UP' || continue
                ethtool -G \$iface rx 1024 tx 1024 2>/dev/null
                ethtool -A \$iface rx on tx on 2>/dev/null
                ethtool --set-eee \$iface eee off 2>/dev/null
                echo f > /sys/class/net/\$iface/queues/rx-0/rps_cpus 2>/dev/null
            done
            ip route show default | grep dhcp | while read r; do
                ip route del \$r 2>/dev/null && echo \"已删DHCP默认路由\"
            done
        fi
    "

        # rc.local 持久化 (分开调用, 避免 ADB 命令过长)
        if [ "$MODE" = "gw" ]; then
            do_ssh "
                if ! grep -q 'net.core.netdev_budget' /etc/sysctl.conf 2>/dev/null; then
                    echo 'net.core.netdev_budget = 600' >> /etc/sysctl.conf
                fi
                if [ ! -f /etc/rc.local ] || ! grep -q 'olsrd2 GW: eth0/eth1' /etc/rc.local 2>/dev/null; then
                    cat > /etc/rc.local << RCLOCALEOF
#!/bin/sh
# olsrd2 GW: eth0/eth1 性能调优 + 防 link flap
ethtool -G eth0 rx 1024 tx 1024 2>/dev/null
ethtool --set-eee eth0 eee off 2>/dev/null
ethtool -G eth1 rx 1024 tx 1024 2>/dev/null
ethtool --set-eee eth1 eee off 2>/dev/null
echo f > /sys/class/net/eth0/queues/rx-0/rps_cpus 2>/dev/null
echo f > /sys/class/net/eth1/queues/rx-0/rps_cpus 2>/dev/null
sysctl -w net.core.netdev_budget=600 2>/dev/null
exit 0
RCLOCALEOF
                    chmod +x /etc/rc.local
                    echo 'rc.local created'
                fi
            "
        else
            do_ssh "
                if [ ! -f /etc/rc.local ] || ! grep -q 'olsrd2 node: eth0 下行' /etc/rc.local 2>/dev/null; then
                    cat > /etc/rc.local << RCLOCALEOF
#!/bin/sh
# olsrd2 node: eth0 下行 + STA 口性能调优 + 防 link flap
ethtool -G eth0 rx 1024 tx 1024 2>/dev/null
ethtool --set-eee eth0 eee off 2>/dev/null
echo f > /sys/class/net/eth0/queues/rx-0/rps_cpus 2>/dev/null
ethtool -G eth1 rx 1024 tx 1024 2>/dev/null
ethtool -A eth1 rx on tx on 2>/dev/null
ethtool --set-eee eth1 eee off 2>/dev/null
echo f > /sys/class/net/eth1/queues/rx-0/rps_cpus 2>/dev/null
ethtool -G eth2 rx 1024 tx 1024 2>/dev/null
ethtool -A eth2 rx on tx on 2>/dev/null
ethtool --set-eee eth2 eee off 2>/dev/null
echo f > /sys/class/net/eth2/queues/rx-0/rps_cpus 2>/dev/null
exit 0
RCLOCALEOF
                    chmod +x /etc/rc.local
                    echo 'rc.local created'
                fi
            "
        fi

        if [ "$CORE_ONLY" = false ]; then
            # Core Dump + 监控
            do_ssh "
                ulimit -c unlimited
                echo '/tmp/core.%e.%p.%t' > /proc/sys/kernel/core_pattern 2>/dev/null
                cp /tmp/monitor.sh /usr/sbin/monitor.sh 2>/dev/null
                chmod +x /usr/sbin/monitor.sh 2>/dev/null
                pkill -9 -f 'monitor.sh' 2>/dev/null || true
                sleep 1
                setsid sh -c 'nohup sh /usr/sbin/monitor.sh 8.8.8.8 /var/log/monitor > /dev/null 2>&1 &' 2>/dev/null
                echo 'monitor started'
            "
        else
            say "core-only: 跳过 monitor 部署"
        fi
}

# ---- 主流程 ----
deploy_gre_meshd() {
    local gre_meshd_bin="$OUTPUT_DIR/gre-meshd"
    local gre_meshd_service="$PROJECT_DIR/daemons/gre-meshd/gre-meshd.service"

    say "部署 gre-meshd..."
    # gre-meshd 二进制已在 deploy_files 阶段并行推送到 /tmp
    if [ -f "$gre_meshd_service" ]; then
        do_scp "$gre_meshd_service" "${TARGET_USER}@${TARGET_IP}:/tmp/gre-meshd.service" || true
    fi

    if [ "$MODE" = "gw" ]; then
        do_ssh "
            sudo cp /tmp/gre-meshd /usr/sbin/gre-meshd
            sudo chmod +x /usr/sbin/gre-meshd
            rm -f /etc/gre-meshd-originator
            killall gre-meshd 2>/dev/null || true; sleep 1
            sudo nohup /usr/sbin/gre-meshd --debug --topology-role gw --backbone-subnet $BACKBONE_SUBNET > /var/log/gre-meshd.log 2>&1 < /dev/null &
            sleep 2
            pidof gre-meshd 2>/dev/null && echo \"gre-meshd OK\" || echo \"gre-meshd pending\"
        "
    else
        local downlink_ip="${SUBNET%.0/24}.1"
        do_ssh "
            cp /tmp/gre-meshd /usr/sbin/gre-meshd
            chmod +x /usr/sbin/gre-meshd
            echo \"eth0=$downlink_ip/24\" > /etc/gre-meshd-downlink
            echo 'gre-meshd downlink: eth0=$downlink_ip/24'
            killall gre-meshd 2>/dev/null || true; sleep 1
            nohup /usr/sbin/gre-meshd --debug --topology-role $TOPOLOGY_ROLE --backbone-subnet $BACKBONE_SUBNET > /var/log/gre-meshd.log 2>&1 < /dev/null &
            sleep 2
            pidof gre-meshd 2>/dev/null && echo \"gre-meshd OK\" || echo \"gre-meshd pending\"
        "
    fi
    say "gre-meshd 部署完成"
}

build_linkd() {
    local linkd_bin="$OUTPUT_DIR/linkd"
    local linkd_src="$PROJECT_DIR/daemons/linkd"

    [ -f "$linkd_src/main.go" ] || return 0

    say "编译 linkd (Go)..."
    local goos="" goarch="" goarm=""
    case "$BUILD_PLATFORM" in
        gw) goos="linux"; goarch="arm64" ;;
        node) goos="linux"; goarch="arm"; goarm="7" ;;
        native) goos="linux"; goarch="amd64" ;;
    esac

    local go_ver
    local go_git_commit=$(git -C "$PROJECT_DIR" rev-parse --short=7 HEAD 2>/dev/null || echo "unknown")
    local go_tag=$(git -C "$PROJECT_DIR" describe --tags --abbrev=0 2>/dev/null || echo "unknown")
    go_ver="yuukang/olsrd2 ${go_tag}-g${go_git_commit}"
    if ! git -C "$PROJECT_DIR" diff-index --ignore-submodules=dirty --quiet HEAD -- 2>/dev/null; then
        go_ver="${go_ver}-dev"
    fi

    (
        cd "$linkd_src"
        CGO_ENABLED=0 GOOS=$goos GOARCH=$goarch GOARM=$goarm \
            go build -a -ldflags="-s -w -X 'main.version=${go_ver}'" -o "$linkd_bin" .
    )
    if [ ! -f "$linkd_bin" ]; then
        err "linkd Go 编译失败"
    fi
    say "linkd: $linkd_bin ($(du -h "$linkd_bin" | cut -f1))"
}

deploy_linkd() {
    # linkd 只部署到 node (L2/L3), GW 是有线连接 WAPI AP 不需要 STA 管理
    [ "$MODE" != "node" ] && return 0

    local linkd_bin="$OUTPUT_DIR/linkd"
    local linkd_service="$PROJECT_DIR/daemons/linkd/linkd.service"
    local linkd_conf="$PROJECT_DIR/daemons/linkd/linkd.conf"

    [ -f "$linkd_bin" ] || return 0

    local linkd_eth1_ssid="$STA_ETH1"
    local linkd_eth2_ssid="$STA_ETH2"
    if [ -z "$linkd_eth1_ssid" ]; then
        if [ -n "$linkd_eth2_ssid" ]; then
            linkd_eth1_ssid="$LINKD_L3_ETH1_SSID"
        else
            linkd_eth1_ssid="$LINKD_L2_ETH1_SSID"
        fi
    fi
    if [ -z "$linkd_eth2_ssid" ] && [ -n "$STA_ETH2" ]; then
        linkd_eth2_ssid="$LINKD_L3_ETH2_SSID"
    fi

    say "部署 linkd..."
    say "  WAPI HTTP 控制禁用: linkd 不登录 CPE, 不切换 AP"
    [ -n "$linkd_eth1_ssid" ] && say "  eth1 期望 SSID: $linkd_eth1_ssid"
    [ -n "$linkd_eth2_ssid" ] && say "  eth2 期望 SSID: $linkd_eth2_ssid"
    # linkd 二进制已在 deploy_files 阶段并行推送到 /tmp
    if [ -f "$linkd_conf" ]; then
        do_scp "$linkd_conf" "${TARGET_USER}@${TARGET_IP}:/tmp/linkd.conf" || true
    fi
    if [ -f "$linkd_service" ]; then
        do_scp "$linkd_service" "${TARGET_USER}@${TARGET_IP}:/tmp/linkd.service" || true
    fi

    do_ssh "
        # 先停旧进程, 确保二进制可覆盖
        killall -9 linkd 2>/dev/null || true
        sleep 2

        cp /tmp/linkd /usr/sbin/linkd
        chmod +x /usr/sbin/linkd
        [ -f /tmp/linkd.conf ] && cp /tmp/linkd.conf /etc/linkd.conf
        [ -f /tmp/linkd.service ] && cp /tmp/linkd.service /etc/systemd/system/linkd.service

        set_conf() {
            key=\"\$1\"
            value=\"\$2\"
            if grep -q \"^\${key} =\" /etc/linkd.conf 2>/dev/null; then
                sed -i \"s|^\${key} = .*|\${key} = \${value}|\" /etc/linkd.conf
            else
                echo \"\${key} = \${value}\" >> /etc/linkd.conf
            fi
        }

        # 禁止 CPE HTTP 控制: 不登录 192.168.71.x, 不执行 AP connect/switch
        set_conf wapi_control false
        set_conf wapi_url ''
        set_conf wapi_url_eth2 ''
        set_conf wapi_password ''
        set_conf sta_initial_ssid_eth1 ''
        set_conf sta_initial_ssid_eth2 ''

        if [ -n "$linkd_eth1_ssid" ]; then
            set_conf sta_preferred_ssid_eth1 "$linkd_eth1_ssid"
        fi
        if [ -n "$linkd_eth2_ssid" ]; then
            set_conf sta_preferred_ssid_eth2 "$linkd_eth2_ssid"
        fi
        echo 'linkd: WAPI HTTP 控制已禁用'

        echo \"linkd 已部署到 /usr/sbin/linkd\"
        grep -E 'wapi_control|wapi_url|wapi_password|sta_preferred_ssid_eth[12]' /etc/linkd.conf 2>/dev/null

        # 启动 linkd (trap HUP 防 adb shell 退出时被杀)
        trap '' HUP; /usr/sbin/linkd --debug --conf /etc/linkd.conf > /var/log/linkd.log 2>&1 < /dev/null &
        sleep 2
        LINKDPID=\$(pidof linkd 2>/dev/null)
        if [ -n \"\$LINKDPID\" ]; then
            echo \"linkd 已启动 (PID: \$LINKDPID)\"
        else
            echo 'WARNING: linkd 启动失败'
        fi
    "
    say "linkd 部署完成"
}

# ---- 固定四节点拓扑 ----
# GW eth0, L2A eth1 and L2B eth1 form the static backbone. L3's eth1/eth2
# are DHCP STA uplinks to the L2A/L2B APs respectively.
configure_topology_uplinks() {
    [ "$MODE" = "node" ] || return 0

    say "配置固定拓扑上联: $TOPOLOGY_ROLE"

    case "$TOPOLOGY_ROLE" in
        l2a|l2b)
            local uplink_cidr
            local l2_dhcpcd_policy
            if [ "$TOPOLOGY_ROLE" = "l2a" ]; then
                uplink_cidr="$L2A_UPLINK_CIDR"
                l2_dhcpcd_policy=$'noipv4ll\ndenyinterfaces eth0\ndenyinterfaces eth1\ndenyinterfaces eth2'
            else
                uplink_cidr="$L2B_UPLINK_CIDR"
                l2_dhcpcd_policy=$'noipv4ll\ndenyinterfaces eth0\ndenyinterfaces eth1\ndenyinterfaces eth2\nnogateway'
            fi
            local uplink_ip="${uplink_cidr%/*}"

            do_ssh "
                mkdir -p /etc
                sed -i '/^# BEGIN OLSRD2 TOPOLOGY$/,/^# END OLSRD2 TOPOLOGY$/d' /etc/dhcpcd.conf 2>/dev/null || true
                cat >> /etc/dhcpcd.conf <<'EOF'
# BEGIN OLSRD2 TOPOLOGY
$l2_dhcpcd_policy
# END OLSRD2 TOPOLOGY
EOF

                # L2's backbone is static. A DHCP restart here used to erase
                # this address and made both GW-L2 adjacencies disappear.
                killall -9 udhcpc dhcpcd 2>/dev/null || true
                # These AP/STA drivers do not reliably answer IPv6 NDP after a
                # cold boot.  gre-meshd creates GRE from IPv4 NHDP endpoints,
                # so keep the two L2->L3 physical links IPv4-only.  GRE
                # interfaces remain dual-stack and are not affected.
                if [ -e /proc/sys/net/ipv6/conf/eth0/disable_ipv6 ]; then
                    sysctl -w net.ipv6.conf.eth0.disable_ipv6=1 >/dev/null
                fi
                ip link set eth1 up
                ip -4 addr flush dev eth1 scope global 2>/dev/null || true
                ip addr replace $uplink_cidr dev eth1
                ip route replace $BACKBONE_SUBNET dev eth1 src $uplink_ip
                while ip route del default dev eth1 2>/dev/null; do :; done
                if [ "$TOPOLOGY_ROLE" = "l2b" ]; then
                    ip -4 addr flush dev eth2 scope global 2>/dev/null || true
                    ip link set eth2 down 2>/dev/null || true
                fi
            "
            ;;
        l3)
            do_ssh "
                mkdir -p /etc
                sed -i '/^# BEGIN OLSRD2 TOPOLOGY$/,/^# END OLSRD2 TOPOLOGY$/d' /etc/dhcpcd.conf 2>/dev/null || true
                cat >> /etc/dhcpcd.conf <<'EOF'
# BEGIN OLSRD2 TOPOLOGY
noipv4ll
denyinterfaces eth0
nogateway
# The three Ethernet MAC addresses on a T153 share their final four bytes.
# dhcpcd derives IAID from those bytes unless overridden, which makes the two
# L3 STA clients collide and leaves one of them without a DHCP lease.
interface eth1
iaid 0x4c330001
interface eth2
iaid 0x4c330002
# END OLSRD2 TOPOLOGY
EOF

                killall -9 udhcpc dhcpcd 2>/dev/null || true
                for iface in eth1 eth2; do
                    [ -e /sys/class/net/\$iface ] || continue
                    if [ -e /proc/sys/net/ipv6/conf/\$iface/disable_ipv6 ]; then
                        sysctl -w net.ipv6.conf.\$iface.disable_ipv6=1 >/dev/null
                    fi
                    ip link set \$iface up 2>/dev/null || true
                    ip -4 addr flush dev \$iface scope global 2>/dev/null || true
                    ip -4 addr flush dev \$iface scope link 2>/dev/null || true
                done
                rm -f /var/db/dhcpcd/eth1.lease /var/db/dhcpcd/eth2.lease 2>/dev/null || true
                rm -f /var/lib/dhcpcd/eth1.lease /var/lib/dhcpcd/eth2.lease 2>/dev/null || true
                dhcpcd -4 -L eth1 eth2 >/tmp/dhcpcd-uplink.log 2>&1 &
                sleep 6
                pidof dhcpcd >/dev/null 2>&1 || dhcpcd -4 eth1 eth2 >/tmp/dhcpcd-uplink.log 2>&1 &

                # L3 must follow the OLSRv2 route through the live GRE branch;
                # DHCP defaults and the former L2B route watcher bypassed that.
                while ip route del default dev eth1 2>/dev/null; do :; done
                while ip route del default dev eth2 2>/dev/null; do :; done
                # Keep each STA gateway on its own physical interface. Without
                # these /32 routes, an OLSR route via the other branch can
                # capture the NHDP reply and prevent the first link becoming
                # symmetric after a restart.
                # Fixed port mapping: eth1 is L3's STA to L2A (10.0.0.1),
                # eth2 is its STA to L2B (10.0.1.1).  These endpoint routes
                # must precede NHDP/GRE so a route learned over one branch
                # cannot send the other branch's HELLO replies to the wrong
                # CPE.
                ip route replace 10.0.0.1/32 dev eth1
                ip route replace 10.0.1.1/32 dev eth2
                ip route del 192.168.10.1/32 via 10.0.1.1 dev eth2 2>/dev/null || true
                ip route del 172.30.154.0/24 via 10.0.1.1 dev eth2 2>/dev/null || true
                killall -9 olsrd2-l3-gw-route-watch 2>/dev/null || true
            "
            ;;
    esac
}

install_persistent_topology() {
    [ "$MODE" = "node" ] || return 0

    local downlink_ip="${SUBNET%.0/24}.1"
    local boot_commands
    case "$TOPOLOGY_ROLE" in
        l2a)
            boot_commands="ip link set eth0 up 2>/dev/null
ip -4 addr flush dev eth0 scope global 2>/dev/null || true
ip addr replace $downlink_ip/${SUBNET#*/} dev eth0
[ ! -e /proc/sys/net/ipv6/conf/eth0/disable_ipv6 ] || sysctl -w net.ipv6.conf.eth0.disable_ipv6=1 >/dev/null
ip link set eth1 up 2>/dev/null
ip -4 addr flush dev eth1 scope global 2>/dev/null || true
ip addr replace $L2A_UPLINK_CIDR dev eth1
ip route replace $BACKBONE_SUBNET dev eth1 src ${L2A_UPLINK_CIDR%/*}"
            ;;
        l2b)
            boot_commands="ip link set eth0 up 2>/dev/null
ip -4 addr flush dev eth0 scope global 2>/dev/null || true
ip addr replace $downlink_ip/${SUBNET#*/} dev eth0
[ ! -e /proc/sys/net/ipv6/conf/eth0/disable_ipv6 ] || sysctl -w net.ipv6.conf.eth0.disable_ipv6=1 >/dev/null
ip link set eth1 up 2>/dev/null
ip -4 addr flush dev eth1 scope global 2>/dev/null || true
ip addr replace $L2B_UPLINK_CIDR dev eth1
ip route replace $BACKBONE_SUBNET dev eth1 src ${L2B_UPLINK_CIDR%/*}
ip -4 addr flush dev eth2 scope global 2>/dev/null || true
ip link set eth2 down 2>/dev/null || true"
            ;;
        l3)
            boot_commands="ip link set eth0 up 2>/dev/null
ip -4 addr flush dev eth0 scope global 2>/dev/null || true
ip addr replace $downlink_ip/${SUBNET#*/} dev eth0
ip link set eth1 up 2>/dev/null || true
ip link set eth2 up 2>/dev/null || true
[ ! -e /proc/sys/net/ipv6/conf/eth1/disable_ipv6 ] || sysctl -w net.ipv6.conf.eth1.disable_ipv6=1 >/dev/null
[ ! -e /proc/sys/net/ipv6/conf/eth2/disable_ipv6 ] || sysctl -w net.ipv6.conf.eth2.disable_ipv6=1 >/dev/null
ip -4 addr flush dev eth1 scope link 2>/dev/null || true
ip -4 addr flush dev eth2 scope link 2>/dev/null || true
while ip route del default dev eth1 2>/dev/null; do :; done
while ip route del default dev eth2 2>/dev/null; do :; done
ip route replace 10.0.0.1/32 dev eth1
ip route replace 10.0.1.1/32 dev eth2"
            ;;
    esac

    # dnsmasq is started by deployment but has no vendor init entry on these
    # nodes. It must be available before an L3 STA asks either L2 for a lease
    # after a cold boot.
    boot_commands="$boot_commands
pidof dnsmasq >/dev/null 2>&1 || dnsmasq >/dev/null 2>&1 || true"
    if [ "$TOPOLOGY_ROLE" = "l3" ]; then
        # S41dhcpcd runs before this hook. Re-notify it after both STA links
        # have been raised so discovery starts even if carrier came up later.
        boot_commands="$boot_commands
pidof dhcpcd >/dev/null 2>&1 || dhcpcd -4 -L eth1 eth2 >/tmp/dhcpcd-uplink.log 2>&1 &
dhcpcd -n eth1 eth2 >/dev/null 2>&1 || true"
    fi

    do_ssh "
        # These nodes use BusyBox init: rcS runs /etc/init.d/S??* but never
        # invokes /etc/rc.local.  Install after S41dhcpcd so DHCP sees the
        # role-specific dhcpcd.conf before the interfaces are raised.
        cat > /etc/init.d/S42mesh-topology <<'EOF'
#!/bin/sh
case "\$1" in
    start|restart)
$boot_commands
        ;;
esac
exit 0
EOF
        chmod 755 /etc/init.d/S42mesh-topology
        echo '$TOPOLOGY_ROLE' > /etc/olsrd2-topology-role

        # Remove only the obsolete deployment block. Retain unrelated local
        # tuning that may already exist in rc.local.
        if [ -f /etc/rc.local ]; then
            tmp=/tmp/rc.local.olsrd2
            sed '/^# BEGIN OLSRD2 TOPOLOGY\$/,/^# END OLSRD2 TOPOLOGY\$/d' /etc/rc.local |
                sed '/olsrd2-l3-gw-route-watch/d' > \$tmp
            mv \$tmp /etc/rc.local
            chmod +x /etc/rc.local
        fi
    "
}

install_persistent_services() {
    if [ "$MODE" = "node" ]; then
        # BusyBox rcS executes S?? scripts but never invokes rc.local. Start
        # only the requested core daemons after S42 restores interfaces.
        do_ssh "
            cat > /etc/init.d/S52olsrd2-mesh <<'EOF'
#!/bin/sh
start_mesh() {
        # ADB/SSH invocations close their controlling session as soon as this
        # script returns. Keep the delayed GRE start alive in that case too;
        # rcS boot execution is unaffected.
        trap '' HUP
        pidof olsrd2 >/dev/null 2>&1 || \\
            nohup /usr/sbin/olsrd2 -l /etc/olsrd2/olsrd2.conf >/var/log/olsrd2.log 2>&1 < /dev/null &
        nohup sh -c '
            sleep 8
            pidof gre-meshd >/dev/null 2>&1 || \\
                exec /usr/sbin/gre-meshd --debug --topology-role $TOPOLOGY_ROLE --backbone-subnet $BACKBONE_SUBNET
        ' >/var/log/gre-meshd.log 2>&1 < /dev/null &
}
case \$1 in
    start)
        start_mesh
        ;;
    restart)
        # A forced stop makes restart deterministic on BusyBox. Graceful
        # olsrd2 shutdown can outlive the delay and still satisfy pidof,
        # causing start_mesh to skip the replacement process.
        killall -9 gre-meshd olsrd2 2>/dev/null || true
        sleep 2
        start_mesh
        ;;
    stop)
        killall gre-meshd olsrd2 2>/dev/null || true
        ;;
esac
exit 0
EOF
            chmod 755 /etc/init.d/S52olsrd2-mesh
        "
        return
    fi

    # GW runs systemd. This avoids relying on rc.local, which is not enabled
    # on every image, and also brings eth0 up before OLSRd2 starts.
    do_ssh "
        if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
            sudo sh -c 'cat > /etc/systemd/system/olsrd2-mesh.service <<EOF
[Unit]
Description=OLSRd2 mesh core
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStartPre=/sbin/ip link set eth0 up
ExecStartPre=/sbin/ip -4 address flush dev eth0 scope global
ExecStartPre=/sbin/ip address replace $GW_BACKBONE_CIDR dev eth0
ExecStartPre=/sbin/ip route replace $BACKBONE_SUBNET dev eth0 src ${GW_BACKBONE_CIDR%/*}
ExecStart=/usr/sbin/olsrd2 -l /etc/olsrd2/olsrd2.conf
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
cat > /etc/systemd/system/gre-meshd-mesh.service <<EOF
[Unit]
Description=GRE mesh topology manager
After=olsrd2-mesh.service
Requires=olsrd2-mesh.service
# GRE interfaces are registered dynamically with olsrd2.  When the routing
# daemon restarts, restart this manager too so it re-registers them.
PartOf=olsrd2-mesh.service

[Service]
Type=simple
ExecStartPre=/bin/sleep 8
ExecStartPre=/bin/rm -f /etc/gre-meshd-originator
ExecStart=/usr/sbin/gre-meshd --debug --topology-role gw --backbone-subnet $BACKBONE_SUBNET
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF'
            sudo systemctl daemon-reload
            sudo systemctl enable olsrd2-mesh.service gre-meshd-mesh.service

            # The deployment path starts temporary nohup processes so that
            # diagnostics are available immediately. Replace them with the
            # systemd-managed pair before returning; otherwise a later daemon
            # exit leaves the enabled units inactive until the next reboot.
            sudo systemctl stop gre-meshd-mesh.service olsrd2-mesh.service 2>/dev/null || true
            sudo killall gre-meshd olsrd2 2>/dev/null || true
            sudo systemctl start olsrd2-mesh.service
            sudo systemctl start gre-meshd-mesh.service
        fi
    "
}

main() {
    resolve_topology_role
    resolve_adb_target

    echo ""
    say "============================================"
    if [ -n "$ADB_USB" ]; then
        say "olsrd2 部署 — $MODE 模式 → ADB:$ADB_USB ($TARGET_IP)"
    else
        say "olsrd2 部署 — $MODE 模式 → $TARGET_USER@$TARGET_IP"
    fi
    say "============================================"
    echo ""

    build_binary
    build_gre_meshd
    if [ "$CORE_ONLY" = false ]; then
        build_linkd
    else
        say "core-only: 跳过 linkd 编译"
    fi
    auto_assign_subnet

    if $DRY_RUN; then
        warn "DRY RUN 模式，跳过实际操作"
        exit 0
    fi

    check_connectivity
    configure_gw_backbone
    stop_old_service
    remove_auto_start
    deploy_files
    configure_downlink
    configure_topology_uplinks
    install_persistent_topology
    start_service          # olsrd2 启动时接口已稳定
    if [ "$CORE_ONLY" = false ]; then
        deploy_linkd       # linkd 仅监控, 不登录 CPE HTTP, 不切换 AP
    else
        say "core-only: 跳过 linkd 部署"
    fi
    deploy_gre_meshd       # gre-meshd 后启动, NHDP 就绪后自动建隧道
    install_persistent_services
    save_subnet

    echo ""
    if [ -n "$ADB_USB" ]; then
        say "部署完成: ADB:$ADB_USB → $TARGET_IP ($MODE)"
    else
        say "部署完成: $TARGET_USER@$TARGET_IP ($MODE)"
    fi
}

main
