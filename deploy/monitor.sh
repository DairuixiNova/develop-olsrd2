#!/bin/sh
# olsrd2 监控脚本 v3 — 进程存活 + core dump 收集 + ping 丢包快照
# 用法: monitor.sh [target_ip] [log_dir]
# 部署: nohup sh /usr/sbin/monitor.sh 8.8.8.8 /var/log/monitor &

TARGET="${1:-8.8.8.8}"
LOG_DIR="${2:-/var/log/monitor}"
RETRY=3
HEALTH_INTERVAL=30
MAX_CORES=5
CRASH_DIR="$LOG_DIR/crashes"
SNAP_DIR="$LOG_DIR/snapshots"
PIDFILE="/var/run/monitor.pid"
mkdir -p "$LOG_DIR" "$CRASH_DIR" "$SNAP_DIR"

NOW() { date "+%Y-%m-%d %H:%M:%S"; }
NODE=$(hostname 2>/dev/null || cat /proc/sys/kernel/hostname)
WATCH_PROCS="olsrd2 gre-meshd linkd"

log()  { echo "[$(NOW)] $*" | tee -a "$LOG_DIR/monitor.log"; }
warn() { echo "[$(NOW)] ⚠ $*" | tee -a "$LOG_DIR/monitor.log"; }

# === 单实例 ===
if [ -f "$PIDFILE" ] && kill -0 $(cat "$PIDFILE") 2>/dev/null; then
    echo "monitor already running (pid $(cat $PIDFILE))"
    exit 1
fi
echo $$ > "$PIDFILE"
trap "rm -f $PIDFILE" EXIT

# === helper ===
pid_alive() { pidof "$1" > /dev/null 2>&1; }

collect_crash() {
    local proc="$1"
    local ts=$(date +%Y%m%d_%H%M%S)
    local dir="$CRASH_DIR/crash_${proc}_${ts}"
    mkdir -p "$dir"

    # core 文件 (最近1分钟)
    find /tmp -maxdepth 1 -name "core.*" -mmin -1 -exec cp {} "$dir/" \; 2>/dev/null

    # 系统日志
    dmesg 2>/dev/null | tail -50 > "$dir/dmesg.log"
    tail -200 "/var/log/${proc}.log" > "$dir/${proc}.log" 2>/dev/null
    grep -iE "${proc}|killed|oom|segfault|error|fatal|signal" "$dir/dmesg.log" > "$dir/dmesg_filtered.log" 2>/dev/null

    # 内存
    free > "$dir/memory.log" 2>/dev/null
    cat /proc/meminfo 2>/dev/null | grep -E 'MemTotal|MemAvailable|MemFree|oom_kill' >> "$dir/memory.log"

    # 进程列表
    ps > "$dir/ps.log" 2>/dev/null

    # 网络快照
    {
        echo "=== 路由 ==="; ip route show default 2>/dev/null
        echo "=== GRE ==="; ip link show 2>/dev/null | grep tgre | awk '{print $2}' | tr -d ':'
        echo "=== NHDP ==="; printf 'nhdpinfo link\r\n' | nc -w 2 127.0.0.1 2009 2>/dev/null | grep -c symmetric | awk '{print $1 " symmetric links"}'
        echo "=== dropped ==="; for i in eth0 eth1 eth2; do echo -n "$i: "; ip -s link show $i 2>/dev/null | grep -A1 'RX:' | tail -1 | awk '{print "dropped="$4}'; done
        echo "=== ARP ==="; ip neigh show 2>/dev/null | grep -E '192.168.10.1|10.0.0.1|10.0.1.1|FAIL|INCOMPLETE'
    } > "$dir/network.log"

    # 打包
    tar -czf "$dir.tar.gz" -C "$CRASH_DIR" "${dir##*/}" 2>/dev/null && rm -rf "$dir"

    # 限制 core 文件数量
    core_count=$(find /tmp -maxdepth 1 -name "core.*" 2>/dev/null | wc -l)
    if [ "$core_count" -gt "$MAX_CORES" ]; then
        find /tmp -maxdepth 1 -name "core.*" -printf '%T@ %p\n' 2>/dev/null | sort -n | head -n -$MAX_CORES | awk '{print $2}' | xargs rm -f 2>/dev/null
    fi

    log "crash collected: $dir.tar.gz"
}

health_snapshot() {
    local ts=$(date +%H%M%S)
    local f="$SNAP_DIR/health_${ts}.log"
    {
        echo "=== health @ $(NOW) ==="
        for p in $WATCH_PROCS; do
            echo -n "$p: "; pid_alive "$p" && echo "alive ($(pidof $p))" || echo "DEAD"
        done
        echo "GRE: $(ip link show 2>/dev/null | grep -c tgre) tunnels"
        echo "NHDP: $(printf 'nhdpinfo link\r\n' | nc -w 2 127.0.0.1 2009 2>/dev/null | grep -c symmetric) symmetric"
        echo "default route: $(ip route show default 2>/dev/null | head -1)"
    } > "$f"
}

# === 启动 ===
log "start: node=$NODE target=$TARGET retry=$RETRY"
for p in $WATCH_PROCS; do
    pid_alive "$p" && log "$p: alive ($(pidof $p))" || warn "$p: NOT running"
done
health_snapshot

TOTAL=0; LOSS=0; HEALTH_COUNT=$HEALTH_INTERVAL
PROC_DOWN_COUNT=""

# === 主循环 ===
while true; do
    TOTAL=$((TOTAL + 1))
    HEALTH_COUNT=$((HEALTH_COUNT + 1))

    # --- 进程存活检查 (连续两次失联才报死, 过滤瞬态) ---
    for p in $WATCH_PROCS; do
        if pid_alive "$p"; then
            eval "PROC_DOWN_COUNT_$(echo $p | tr - _)=0"
        else
            eval "cnt=\$PROC_DOWN_COUNT_$(echo $p | tr - _)"
            cnt=$((cnt + 1))
            eval "PROC_DOWN_COUNT_$(echo $p | tr - _)=$cnt"
            if [ "$cnt" -eq 2 ]; then
                warn "$p: DIED"
                collect_crash "$p"
            elif [ "$cnt" -eq 1 ]; then
                warn "$p: 失联 (第1次)"
            elif [ $((cnt % 30)) -eq 0 ]; then
                warn "$p: 持续失联 x${cnt}s"
            fi
        fi
    done

    # --- ping 检查 ---
    ok=0
    for i in $(seq 1 $RETRY); do
        ping -c 1 -W 2 "$TARGET" > /dev/null 2>&1 && ok=$((ok + 1))
        [ $i -lt $RETRY ] && sleep 0.3
    done

    if [ $ok -eq $RETRY ]; then
        if [ $LOSS -gt 0 ]; then
            log "恢复: 丢包持续 ${LOSS} 次 (total=$TOTAL)"
        fi
        LOSS=0
    elif [ $ok -eq 0 ]; then
        LOSS=$((LOSS + 1))
        if [ $LOSS -eq 1 ]; then
            warn "完全断连 (total=$TOTAL)"
            collect_crash "outage"
        elif [ $((LOSS % 30)) -eq 0 ]; then
            warn "持续断连 x${LOSS}"
            collect_crash "outage_x${LOSS}"
        fi
    else
        LOSS=$((LOSS + 1))
        if [ $LOSS -eq 1 ]; then
            warn "丢包开始 (${ok}/${RETRY}, total=$TOTAL)"
            health_snapshot
        fi
    fi

    # --- 定期健康快照 ---
    if [ $HEALTH_COUNT -ge $HEALTH_INTERVAL ]; then
        HEALTH_COUNT=0
        health_snapshot
    fi

    # --- 每小时心跳 ---
    if [ $((TOTAL % 3600)) -eq 0 ] && [ $LOSS -eq 0 ]; then
        log "OK (total=$TOTAL, uptime=$(awk '{printf "%dh", int($1/3600)}' /proc/uptime))"
    fi

    sleep 1
done
