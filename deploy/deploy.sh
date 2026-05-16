#!/usr/bin/env bash
# olsrd2 一键部署脚本
#
# 用法:
#   ./deploy/deploy.sh gw    [--ip 192.168.10.1]      部署 Gateway (RK3568)
#   ./deploy/deploy.sh node  [--ip 192.168.10.129]    部署 Mesh 节点 (T153)
#   ./deploy/deploy.sh node  --ip 192.168.10.130      部署指定 IP 的节点
#
# 拓扑:
#   GW  (RK3568):       eth0 管理网 (WAPI AP), eth1 WAN → lan_import
#   L2  (T153):         eth0 下行 AP, eth1 上行 STA
#   L3+ (T153):         eth0 下行 AP, eth1/eth2 双上行 STA

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

print_usage() {
    echo "用法: $0 <gw|node> [--ip <ip>] [--user <user>] [--pass <pass>] [--dry-run]"
    echo ""
    echo "  gw      Gateway 模式 (默认 192.168.10.1, 用户 cat)"
    echo "  node    Mesh 节点模式 (默认 192.168.10.129, 用户 root)"
    echo ""
    echo "选项:"
    echo "  --ip      目标 IP (覆盖默认值)"
    echo "  --user    SSH 用户名"
    echo "  --pass    SSH 密码"
    echo "  --dry-run 仅显示操作，不执行"
    exit 1
}

# ---- 参数解析 ----
MODE=""
TARGET_IP=""
TARGET_USER=""
TARGET_PASS=""
DRY_RUN=false
SUBNET=""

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
        --dry-run)
            DRY_RUN=true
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

# ---- 默认值 ----
if [ -z "$TARGET_IP" ]; then
    if [ "$MODE" = "gw" ]; then
        TARGET_IP="192.168.10.1"
    else
        TARGET_IP="192.168.10.129"
    fi
fi

if [ -z "$TARGET_USER" ]; then
    if [ "$TARGET_IP" = "192.168.10.1" ]; then
        TARGET_USER="cat"
    else
        TARGET_USER="root"
    fi
fi

if [ -z "$TARGET_PASS" ]; then
    if [ "$TARGET_IP" = "192.168.10.1" ]; then
        TARGET_PASS="temppwd"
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
    # SCP as cat, so use home dir for tmp
    REMOTE_TMP="~"
else
    BUILD_PLATFORM="node"
    CONFIG_FILE="$SCRIPT_DIR/config/olsrd2.node.conf"
    SUDO=""
    REMOTE_TMP="/tmp/olsrd2-deploy"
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

save_subnet() {
    if [ "$MODE" != "node" ]; then
        return 0
    fi
    if grep -q "^$TARGET_IP " "$SUBNET_CONF" 2>/dev/null; then
        # Update existing
        sed -i "s/^$TARGET_IP .*/$TARGET_IP node $SUBNET $MODE/" "$SUBNET_CONF"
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
        # Flush all old non-link-local IPs on eth0
        ip addr show eth0 | grep 'inet ' | grep -v '169.254.' | awk '{print \$2}' \
            | while read old_ip; do
                echo \"  清理旧IP: \$old_ip\"
                ip addr del \$old_ip dev eth0 2>/dev/null || true
            done

        # Assign new subnet gateway IP
        ip addr add ${net_ip}/${SUBNET#*/} dev eth0

        # Persist (Buildroot compatible)
        # Persist static IP
        sed -i '/^auto eth0\$/d; /^iface eth0 inet/d' /etc/network/interfaces 2>/dev/null
        cat >> /etc/network/interfaces << EOF

auto eth0
iface eth0 inet static
    address $net_ip
    netmask 255.255.255.0
EOF

        # Configure dnsmasq for downlink DHCP
        cat > /etc/dnsmasq.conf << EOF
interface=eth0
bind-interfaces
dhcp-range=${a}.${b}.${c}.100,${a}.${b}.${c}.200,12h
dhcp-option=3,${net_ip}
dhcp-option=6,${net_ip}
EOF

        # Restart dnsmasq
        killall dnsmasq 2>/dev/null || true
        dnsmasq
        echo 'dnsmasq started on eth0'

        # MASQUERADE for WAPI AP L3 filtering workaround
        iptables -t nat -A POSTROUTING -o eth1 -j MASQUERADE 2>/dev/null
        iptables -t nat -A POSTROUTING -o eth2 -j MASQUERADE 2>/dev/null
    "
    say "下行已配置: $net_ip/${SUBNET#*/}, DHCP ${a}.${b}.${c}.100-200"
}

# ---- IPIP 隧道自动配置 ----
# 仅在 WAPI STA 链路 (10.0.x.x) 上建隧道，192.168.10.x 直连 WAPI AP 不需要
configure_tunnels() {
    if [ "$MODE" != "node" ]; then
        return 0
    fi

    say "配置 IPIP 隧道..."
    do_ssh "
        # Wait for NHDP convergence
        for i in \$(seq 1 10); do
            count=\$( (echo /nhdpinfo link; sleep 0.5) | nc 127.0.0.1 2009 2>/dev/null | grep -c symmetric )
            [ \"\$count\" -gt 0 ] && break
            sleep 3
        done

        # 1. Clean old tunnels with no matching neighbor
        for oldtun in \$(ip link show type ipip 2>/dev/null | grep -oE 't_ip[^:@ ]+'); do
            (echo /nhdpinfo link; sleep 0.3) | nc 127.0.0.1 2009 2>/dev/null | \
                awk '\$8==\"symmetric\"{print \$6}' | while read -r nip; do
                    tn=\"t_ip\$(echo \$nip | tr '.' '_')\"
                    [ \"\$tn\" = \"\$oldtun\" ] && exit 1
                done
            if [ \$? -eq 0 ]; then
                ip link del \$oldtun 2>/dev/null && echo \"清理旧隧道: \$oldtun\"
            fi
        done

        # 2. Scan symmetric neighbors, create tunnels on WAPI STA links (10.0.x.x)
        local_nr=0
        (echo /nhdpinfo link; sleep 0.5) | nc 127.0.0.1 2009 2>/dev/null | while read -r line; do
            iface=\$(echo \"\$line\" | awk '{print \$1}')
            neighbor_ip=\$(echo \"\$line\" | awk '{print \$6}')
            status=\$(echo \"\$line\" | awk '{print \$8}')

            [ \"\$status\" != \"symmetric\" ] && continue
            [ -z \"\$neighbor_ip\" ] && continue
            [ \"\$neighbor_ip\" = \"-\" ] && continue
            echo \"\$iface\" | grep -q \"^t_\" && continue

            # Only create on WAPI STA links (10.0.x.x subnets)
            echo \"\$neighbor_ip\" | grep -qE '^10\.0\.' || continue

            our_ip=\$(ip addr show \$iface 2>/dev/null | grep 'inet ' | grep -v 169.254 | awk '{print \$2}' | head -1 | cut -d/ -f1)
            [ -z \"\$our_ip\" ] && continue

            tun_name=\"t_ip\$(echo \$neighbor_ip | tr '.' '_')\"
            local_nr=\$((local_nr + 1))

            if ! ip link show \$tun_name >/dev/null 2>&1; then
                ip tunnel add \$tun_name mode ipip remote \$neighbor_ip local \$our_ip ttl 64
                ip link set \$tun_name up
                ip addr add 10.255.0.\$local_nr/30 dev \$tun_name 2>/dev/null
                echo \"新建隧道: \$tun_name (\$our_ip -> \$neighbor_ip)\"
            fi
        done

        # 3. Update olsrd2 config with tunnel interfaces, then restart
        changed=0
        for tun in \$(ip link show type ipip 2>/dev/null | grep -oE 't_ip[^:@ ]+'); do
            grep -q \"interface=\$tun\" /etc/olsrd2/olsrd2.conf 2>/dev/null && continue
            sed -i \"/^\[lan_import\]/ i [interface=\$tun]\" /etc/olsrd2/olsrd2.conf
            changed=1
        done

        if [ \$changed -eq 1 ]; then
            killall olsrd2 2>/dev/null || true
            sleep 1
            nohup $REMOTE_BIN -l $REMOTE_CONF > /var/log/olsrd2.log 2>&1 &
            sleep 3
            echo \"olsrd2 restarted with tunnels, PID: \$(pidof olsrd2)\"
        fi
    " 2>&1 || true
    say "隧道配置完成"
}

# ---- SSH 辅助 ----
SSH_OPTS="-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=5"

do_ssh() {
    if [ -n "$SUDO" ]; then
        # Use base64 to avoid nested quoting hell with sudo sh -c
        local encoded
        encoded=$(echo "$1" | base64 -w0)
        sshpass -p "$TARGET_PASS" ssh $SSH_OPTS "${TARGET_USER}@${TARGET_IP}" \
            "echo $encoded | base64 -d | sudo sh"
    else
        sshpass -p "$TARGET_PASS" ssh $SSH_OPTS "${TARGET_USER}@${TARGET_IP}" "$@"
    fi
}

do_scp() {
    sshpass -p "$TARGET_PASS" scp $SSH_OPTS "$@"
}

say() { echo -e "\033[1;32m[deploy]\033[0m $*"; }
warn() { echo -e "\033[1;33m[deploy]\033[0m $*"; }
err() { echo -e "\033[1;31m[deploy]\033[0m $*"; exit 1; }

# ---- 步骤 ----

build_binary() {
    if [ ! -f "$BIN_PATH" ]; then
        say "未找到编译产物，开始编译 ($BUILD_PLATFORM)..."
        "$PROJECT_DIR/scripts/build.sh" "$BUILD_PLATFORM"
    fi
    if [ ! -f "$BIN_PATH" ]; then
        err "编译失败: 找不到 $BIN_PATH"
    fi
    say "二进制: $BIN_PATH ($(du -h "$BIN_PATH" | cut -f1))"
}

check_connectivity() {
    say "检查连接 $TARGET_USER@$TARGET_IP ..."
    if do_ssh "echo ok" > /dev/null 2>&1; then
        say "SSH 连接成功"
    else
        err "无法连接到 $TARGET_USER@$TARGET_IP"
    fi
}

stop_old_service() {
    say "停止旧 olsrd/olsrd2 进程..."
    do_ssh "
        killall olsrd  2>/dev/null || true
        killall olsrd2 2>/dev/null || true
        sleep 1
        pidof olsrd olsrd2 2>/dev/null && echo '(still running!)' || echo '(stopped)'
    " || true
}

remove_auto_start() {
    say "删除自启动脚本..."
    do_ssh "
        echo '=== 删除前 ==='
        ls /etc/init.d/*olsr* 2>/dev/null || echo '(无)'
        ls /etc/systemd/system/*olsr* 2>/dev/null || echo '(无 olsr unit)'

        rm -f /etc/init.d/S50olsr /etc/init.d/S??olsrd* /etc/init.d/olsrd*
        rm -f /etc/systemd/system/olsrd*.service /etc/systemd/system/multi-user.target.wants/olsrd*.service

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
    do_ssh "mkdir -p $REMOTE_TMP /etc/olsrd2"

    say "上传文件..."
    do_scp "$BIN_PATH" "${TARGET_USER}@${TARGET_IP}:$REMOTE_TMP/olsrd2"
    do_scp "$CONFIG_FILE" "${TARGET_USER}@${TARGET_IP}:$REMOTE_TMP/olsrd2.conf"

    say "备份并安装..."
    do_ssh "
        if [ -f $REMOTE_BIN ]; then
            cp $REMOTE_BIN $REMOTE_BACKUP
            echo '备份: $REMOTE_BIN → $REMOTE_BACKUP'
        fi

        cp $REMOTE_TMP/olsrd2 $REMOTE_BIN
        cp $REMOTE_TMP/olsrd2.conf $REMOTE_CONF
        chmod +x $REMOTE_BIN

        echo '=== 版本信息 ==='
        $REMOTE_BIN --version 2>&1 || true
        echo '=== 配置 ==='
        cat $REMOTE_CONF
    "
}

start_service() {
    say "启动 olsrd2 ($MODE 模式)..."
    do_ssh "
        killall olsrd2 2>/dev/null || true
        sleep 1

        nohup $REMOTE_BIN -l $REMOTE_CONF > /var/log/olsrd2.log 2>&1 &
        sleep 4

        PID=\$(pidof olsrd2 2>/dev/null)
        if [ -z \"\$PID\" ]; then
            echo 'ERROR: olsrd2 启动失败'
            cat /var/log/olsrd2.log 2>/dev/null || true
            exit 1
        fi
        echo \"olsrd2 已启动 (PID: \$PID)\"

        # Remove DHCP default routes, let olsrd2 handle routing
        ip route show default | grep dhcp | while read r; do
            ip route del \$r 2>/dev/null && echo \"已删DHCP默认路由\"
        done
    "
}

# ---- 主流程 ----
main() {
    echo ""
    say "============================================"
    say "olsrd2 部署 — $MODE 模式 → $TARGET_USER@$TARGET_IP"
    say "============================================"
    echo ""

    build_binary
    auto_assign_subnet

    if $DRY_RUN; then
        warn "DRY RUN 模式，跳过实际操作"
        exit 0
    fi

    check_connectivity
    stop_old_service
    remove_auto_start
    deploy_files
    configure_downlink
    start_service
    configure_tunnels
    save_subnet

    echo ""
    say "部署完成: $TARGET_USER@$TARGET_IP ($MODE)"
}

main
