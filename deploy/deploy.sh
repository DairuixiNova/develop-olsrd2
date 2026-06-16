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
    GW_IP="${GW_IP:-172.30.154.63}"
    GW_USER="${GW_USER:-cat}"
    GW_PASS="${GW_PASS:-temppwd}"
fi

print_usage() {
    echo "用法:"
    echo "  SSH 跳板: $0 <gw|node> --ip <ip> [--subnet <net>] [--via <host>] [--dry-run]"
    echo "  ADB 直连: $0 node --adb <usb> [--subnet <net>] [--dry-run]"
    echo ""
    echo "  gw      Gateway 模式 (SSH 部署, 默认 cat@172.30.154.63)"
    echo "  node    Mesh 节点模式"
    echo ""
    echo "选项:"
    echo "  --ip      目标 IP (SSH 模式必填; ADB 模式可选, 自动检测)"
    echo "  --adb     ADB USB 路径 (如 usb:2-2), 节点直连部署, 无需 --ip"
    echo "  --subnet  下行子网 (如 10.0.2.0/24), 覆盖自动分配"
    echo "  --via     GW→VIA→TARGET 跳板 (仅 SSH 模式, 如 --via root@192.168.10.194)"
    echo "  --user    SSH 用户名 (默认: GW=cat, node=root)"
    echo "  --pass    SSH 密码"
    echo "  --dry-run  仅显示操作，不执行"
echo "  --sta-eth1  linkd eth1 冷启动初始 AP SSID (如 B0851G-5G)"
echo "  --sta-eth2  linkd eth2 冷启动初始 AP SSID (仅 L3 双上行)"
    exit 1
}

# ---- 参数解析 ----
MODE=""
TARGET_IP=""
TARGET_USER=""
TARGET_PASS=""
DRY_RUN=false
SUBNET=""
VIA_HOST=""  # L3+ 首次部署: GW→VIA→TARGET (如 root@192.168.10.194)
ADB_USB=""   # ADB 直连模式: USB 路径 (如 usb:2-2), 跳过 SSH 跳板
STA_ETH1=""  # linkd eth1 冷启动初始 SSID
STA_ETH2=""  # linkd eth2 冷启动初始 SSID (仅 L3)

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
        --via)
            VIA_HOST="$2"
            shift 2
            ;;
        --adb)
            ADB_USB="$2"
            shift 2
            ;;
        --dry-run)
            DRY_RUN=true
            shift
            ;;
        --sta-eth1)
            STA_ETH1="$2"
            shift 2
            ;;
        --sta-eth2)
            STA_ETH2="$2"
            shift 2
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

# ---- ADB 模式初始化 ----
if [ -n "$ADB_USB" ]; then
    if [ "$MODE" != "node" ]; then
        err "--adb 仅支持 node 模式 (GW 无 USB 连接)"
    fi
    # 验证 ADB 设备存在
    if ! adb -s "$ADB_USB" shell "echo ok" > /dev/null 2>&1; then
        err "ADB 设备 $ADB_USB 未找到 (执行 adb devices -l 确认)"
    fi
    say "ADB 直连模式: $ADB_USB"
    # 自动检测设备 IP (用于 subnets.conf 记录, 非连接用途)
    if [ -z "$TARGET_IP" ] || [ "$TARGET_IP" = "192.168.10.129" ]; then
        _detected=$(adb -s "$ADB_USB" shell "ifconfig eth1 2>/dev/null | grep 'inet addr' | awk '{print \$2}' | cut -d: -f2" 2>/dev/null | tr -d '\r\n' || true)
        case "$_detected" in
            169.254.*|192.168.71.*|"") ;;  # link-local 或空, 跳过
            *)
                TARGET_IP="$_detected"
                say "  设备 WAPI IP: $TARGET_IP"
                ;;
        esac
        if [ "$TARGET_IP" = "192.168.10.129" ] || [ -z "$TARGET_IP" ]; then
            _detected=$(adb -s "$ADB_USB" shell "ifconfig eth0 2>/dev/null | grep 'inet addr' | grep -v '169.254.' | awk '{print \$2}' | cut -d: -f2" 2>/dev/null | tr -d '\r\n' || true)
            if [ -n "$_detected" ]; then
                TARGET_IP="$_detected"
                say "  设备 eth0 IP: $TARGET_IP"
            else
                TARGET_IP="adb:${ADB_USB}"
                say "  标识: $TARGET_IP (无有效 IP)"
            fi
        fi
    fi
    # ADB 模式不需要 VIA_HOST (直连, 无需跳板)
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

        # Flush all old non-link-local IPs on eth0
        ip addr show eth0 | grep 'inet ' | grep -v '169.254.' | awk '{print \$2}' \
            | while read old_ip; do
                echo \"  清理旧IP: \$old_ip\"
                ip addr del \$old_ip dev eth0 2>/dev/null || true
            done

        # Assign new subnet gateway IP
        ip addr add ${net_ip}/${SUBNET#*/} dev eth0

        # Persist: 清理损坏文件后写干净条目 (不用 >> 追加防止无限增长)
        grep -v 'address\|netmask' /etc/network/interfaces > /tmp/interfaces.clean 2>/dev/null
        cat >> /tmp/interfaces.clean << EOF

auto eth0
iface eth0 inet static
    address $net_ip
    netmask 255.255.255.0
EOF
        mv /tmp/interfaces.clean /etc/network/interfaces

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
        echo "$1" | sshpass -p "$GW_PASS" ssh -T $SSH_OPTS "${GW_USER}@${GW_IP}" \
            "cat | ssh -T $SSH_OPTS -J $VIA_HOST ${TARGET_USER}@${TARGET_IP} sh"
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
        local src="$1" remote_path="${2#*:}"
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
        sshpass -p "$GW_PASS" ssh -T $SSH_OPTS "${GW_USER}@${GW_IP}" \
            "cat | sshpass -p '' ssh -T $SSH_OPTS -J $VIA_HOST ${TARGET_USER}@${TARGET_IP} \"mkdir -p $remote_dir && cat > $remote\"" < "$src"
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

stop_old_service() {
    say "停止旧 olsrd/olsrd2 进程..."
    do_ssh "
        killall -9 olsrd  2>/dev/null || true
        killall -9 olsrd2 2>/dev/null || true
        killall -9 python3 2>/dev/null || true
        killall -9 gre-meshd 2>/dev/null || true
        sleep 2
        pidof olsrd olsrd2 python3 gre-meshd 2>/dev/null && echo '(still running!)' || echo '(stopped)'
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
    do_ssh "mkdir -p $REMOTE_TMP /tmp /etc/olsrd2 && chmod 777 $REMOTE_TMP 2>/dev/null"

    say "上传文件 (并行)..."
    # 并行推送 3 个二进制文件
    do_scp "$BIN_PATH" "${TARGET_USER}@${TARGET_IP}:$REMOTE_TMP/olsrd2" &
    do_scp "$CONFIG_FILE" "${TARGET_USER}@${TARGET_IP}:$REMOTE_TMP/olsrd2.conf" &
    # gre-meshd 和 linkd 也并行推到 /tmp (后续 deploy 步骤直接 cp)
    local gre_meshd_bin="$OUTPUT_DIR/gre-meshd"
    local linkd_bin="$OUTPUT_DIR/linkd"
    [ -f "$gre_meshd_bin" ] && do_scp "$gre_meshd_bin" "${TARGET_USER}@${TARGET_IP}:/tmp/gre-meshd" &
    [ -f "$linkd_bin" ] && do_scp "$linkd_bin" "${TARGET_USER}@${TARGET_IP}:/tmp/linkd" &
    do_scp "$PROJECT_DIR/deploy/monitor.sh" "${TARGET_USER}@${TARGET_IP}:/tmp/monitor.sh" &
    wait

    say "备份并安装..."
    do_ssh "
        if [ -f $REMOTE_BIN ]; then
            cp $REMOTE_BIN $REMOTE_BACKUP
            echo '备份: $REMOTE_BIN → $REMOTE_BACKUP'
        fi

        cp $REMOTE_TMP/olsrd2 $REMOTE_BIN
        cp $REMOTE_TMP/olsrd2.conf $REMOTE_CONF
        chmod +x $REMOTE_BIN

        # 智能跳过 DOWN 的 eth2: 避免 olsrd2 每 1s Bad file descriptor
        if [ $MODE = \"node\" ]; then
            eth2_state=\$(ip link show eth2 2>/dev/null | grep -o 'state [A-Z_]*' | awk '{print \$2}')
            if [ \"\$eth2_state\" != \"UP\" ]; then
                sed -i '/^\[interface=eth2\]$/d' $REMOTE_CONF
                echo \"eth2 state=\$eth2_state, 已从配置中移除\"
            fi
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
        killall -9 olsrd2 python3 gre-meshd 2>/dev/null || true
        sleep 2

        rm -f /var/run/OLSRd2.lock 2>/dev/null || true

        # 清理旧 GRE 隧道, 确保 gre-meshd 全新启动
        ip link show 2>/dev/null | grep -oE 'tgre[0-9]+' | while read t; do
            ip link del \$t 2>/dev/null && echo \"旧隧道 \$t 已删除\"
        done

        nohup $REMOTE_BIN -l $REMOTE_CONF > /var/log/olsrd2.log 2>&1 &
        sleep 4

        PID=\$(pidof olsrd2 2>/dev/null)
        if [ -z \"\$PID\" ]; then
            echo 'ERROR: olsrd2 启动失败'
            cat /var/log/olsrd2.log 2>/dev/null || true
            exit 1
        fi
        echo \"olsrd2 已启动 (PID: \$PID)\"

        if [ $MODE = \"gw\" ]; then
            iptables -t nat -C POSTROUTING -o eth1 -j MASQUERADE 2>/dev/null || \
                iptables -t nat -A POSTROUTING -o eth1 -j MASQUERADE
            for iface in eth0 eth1; do
                ethtool -G \$iface rx 1024 tx 1024 2>/dev/null
                ethtool --set-eee \$iface eee off 2>/dev/null
                echo f > /sys/class/net/\$iface/queues/rx-0/rps_cpus 2>/dev/null
            done
            sysctl -w net.core.netdev_budget=600 2>/dev/null
        else
            for iface in eth1 eth2; do
                ip link show \$iface 2>/dev/null | grep -q 'state UP' || continue
                ethtool -G \$iface rx 1024 tx 1024 2>/dev/null
                ethtool -A \$iface rx on tx on 2>/dev/null
                echo f > /sys/class/net/\$iface/queues/rx-0/rps_cpus 2>/dev/null
            done
            ip route show default | grep dhcp | while read r; do
                ip route del \$r 2>/dev/null && echo \"已删DHCP默认路由\"
            done
        fi
    "

        # rc.local 持久化 (分开调用, 避免 ADB 命令过长)
        if [ $MODE = \"gw\" ]; then
            do_ssh "
                if ! grep -q 'net.core.netdev_budget' /etc/sysctl.conf 2>/dev/null; then
                    echo 'net.core.netdev_budget = 600' >> /etc/sysctl.conf
                fi
                if [ ! -f /etc/rc.local ] || ! grep -q 'ethtool.*rx 1024' /etc/rc.local 2>/dev/null; then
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
                if [ ! -f /etc/rc.local ] || ! grep -q 'ethtool.*rx 1024' /etc/rc.local 2>/dev/null; then
                    cat > /etc/rc.local << RCLOCALEOF
#!/bin/sh
# olsrd2 node: STA 口性能调优 + 防 link flap
ethtool -G eth1 rx 1024 tx 1024 2>/dev/null
ethtool -A eth1 rx on tx on 2>/dev/null
echo f > /sys/class/net/eth1/queues/rx-0/rps_cpus 2>/dev/null
ethtool -G eth2 rx 1024 tx 1024 2>/dev/null
ethtool -A eth2 rx on tx on 2>/dev/null
echo f > /sys/class/net/eth2/queues/rx-0/rps_cpus 2>/dev/null
exit 0
RCLOCALEOF
                    chmod +x /etc/rc.local
                    echo 'rc.local created'
                fi
            "
        fi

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
            killall gre-meshd 2>/dev/null || true; sleep 1
            sudo nohup /usr/sbin/gre-meshd --debug > /var/log/gre-meshd.log 2>&1 < /dev/null &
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
            nohup /usr/sbin/gre-meshd --debug > /var/log/gre-meshd.log 2>&1 < /dev/null &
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

    say "部署 linkd..."
    # 构造 linkd 额外参数 (初始连接 SSID)
    local linkd_extra_flags=""
    [ -n "$STA_ETH1" ] && linkd_extra_flags="$linkd_extra_flags --sta-initial-eth1=$STA_ETH1"
    [ -n "$STA_ETH2" ] && linkd_extra_flags="$linkd_extra_flags --sta-initial-eth2=$STA_ETH2"
    [ -n "$linkd_extra_flags" ] && say "  linkd 初始连接:$linkd_extra_flags"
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

        # 统一 L3 配置 (双 CPE), eth2 不可用时 linkd 静默忽略
        if ! grep -q 'wapi_url_eth2' /etc/linkd.conf 2>/dev/null; then
            echo 'wapi_url_eth2 = https://192.168.71.232' >> /etc/linkd.conf
        else
            sed -i 's|^#.*wapi_url_eth2.*|wapi_url_eth2 = https://192.168.71.232|' /etc/linkd.conf
            sed -i 's|^wapi_url_eth2 = .*|wapi_url_eth2 = https://192.168.71.232|' /etc/linkd.conf
        fi
        echo 'linkd: 双 CPE 模式 (eth1+eth2)'

        echo \"linkd 已部署到 /usr/sbin/linkd\"
        grep wapi_url /etc/linkd.conf 2>/dev/null

        # 启动 linkd (trap HUP 防 adb shell 退出时被杀)
        trap '' HUP; /usr/sbin/linkd --debug --conf /etc/linkd.conf ${linkd_extra_flags} > /var/log/linkd.log 2>&1 < /dev/null &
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

# ---- 配置 WAPI CPE 管理路由 ----
# 节点通过 STA 口访问本机的 WAPI CPE 管理页面
# 使用纯路由方式 (不绑管理 IP, 避免污染 eth 口主 IP 影响组播源地址)
#   eth1 → 192.168.71.231
#   eth2 → 192.168.71.232 (仅 L3 双上行)
configure_wapi_mgmt() {
    [ "$MODE" = "node" ] || return 0

    local cpe_eth1="192.168.71.231"
    local cpe_eth2="192.168.71.232"

    say "配置 WAPI CPE 管理路由: eth1→$cpe_eth1 eth2→$cpe_eth2"

    do_ssh "
        # --- 彻底清理 eth1/eth2 所有残留 IP (含 CPE bootstrap 192.168.71.x) ---
        # eth 口上不应出现 192.168.71.x 地址, CPE 管理通过 /32 路由实现
        for iface in eth1 eth2; do
            ip addr show \$iface 2>/dev/null | grep 'inet ' | grep -v '169.254.' \
            | awk '{print \$2}' | while read ip; do
                ip addr del \"\$ip\" dev \$iface 2>/dev/null && \
                    echo \"  清理 \$iface IP: \$ip\"
            done
            # 同时清理该 iface 上的旧 192.168.71.x 路由 (防止残留)
            ip route | grep '192.168.71.' | awk -v if=\$iface '\$NF==if {print \$1}' \
                | while read old; do ip route del \"\$old\" dev \$iface 2>/dev/null || true; done
        done

        # 重启 DHCP 客户端 (SIGKILL 强制杀, 防 SIGTERM 杀不掉的僵尸)
        killall -9 udhcpc dhcpcd 2>/dev/null || true
        sleep 2
        rm -f /var/lib/dhcpcd/*.lease /var/lib/dhcpcd/*.lease6 2>/dev/null || true
        rm -f /var/lib/misc/udhcpc*.lease 2>/dev/null || true
        dhcpcd    # 后台运行, linkd InitialConnect 建立 WAPI 后 DHCP 自然到账

        # --- 配置 CPE 管理路由和防火墙规则 ---
        # CPE 管理流量不能走 MASQUERADE, 否则源 IP 被改导致 CPE 不响应
        # 清理旧的重复规则 (每次部署都加, 累积)
        while iptables -t nat -D POSTROUTING -d 192.168.71.0/24 -j ACCEPT 2>/dev/null; do :; done
        iptables -t nat -I POSTROUTING 1 -d 192.168.71.0/24 -j ACCEPT 2>/dev/null || true
        # 防止 192.168.71.x 从其他节点通过 GRE 隧道泄漏过来控制本机 CPE
        iptables -D FORWARD -d 192.168.71.0/24 -j DROP 2>/dev/null || true
        iptables -I FORWARD -d 192.168.71.0/24 -j DROP 2>/dev/null || true
        iptables -D OUTPUT -d 192.168.71.0/24 -o tgre+ -j DROP 2>/dev/null || true
        iptables -I OUTPUT -d 192.168.71.0/24 -o tgre+ -j DROP 2>/dev/null || true
        # 纯 /32 路由, 内核自动用接口主 IP 做 ARP 源地址
        ip route replace ${cpe_eth1}/32 dev eth1
        ip route replace ${cpe_eth2}/32 dev eth2

    "
}

main() {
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
    build_linkd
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
    configure_wapi_mgmt   # 路由+防火墙+dhcpcd — 必须在 olsrd2 之前, 否则接口重配置导致 Bad FD
    start_service          # olsrd2 启动时接口已稳定
    deploy_linkd           # linkd InitialConnect 先建立 WAPI
    deploy_gre_meshd       # gre-meshd 后启动, NHDP 就绪后自动建隧道
    save_subnet

    echo ""
    if [ -n "$ADB_USB" ]; then
        say "部署完成: ADB:$ADB_USB → $TARGET_IP ($MODE)"
    else
        say "部署完成: $TARGET_USER@$TARGET_IP ($MODE)"
    fi
}

main
