#!/usr/bin/env bash
# Verify the fixed GW/L2A/L2B/L3 mesh after deployment.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
DEPLOY_CONF="$PROJECT_DIR/deploy/deploy.conf"

if [ -f "$DEPLOY_CONF" ]; then
    # shellcheck disable=SC1090
    source "$DEPLOY_CONF"
fi

GW_IP="${GW_IP:-172.30.154.143}"
GW_USER="${GW_USER:-cat}"
GW_PASS="${GW_PASS:-temppwd}"
FAILURES=0

usage() {
    echo "Usage: $0 [--skip-gw] [--route-via l2a|l2b]"
    exit 2
}

SKIP_GW=false
ROUTE_BRANCH=l2a
while [ "$#" -gt 0 ]; do
    case "$1" in
        --skip-gw) SKIP_GW=true ;;
        --route-via)
            [ "$#" -ge 2 ] || usage
            ROUTE_BRANCH="$2"
            shift
            ;;
        -h|--help) usage ;;
        *) usage ;;
    esac
    shift
done

case "$ROUTE_BRANCH" in
    l2a|l2b) ;;
    *) usage ;;
esac

fail() {
    printf 'FAIL: %s\n' "$*" >&2
    FAILURES=$((FAILURES + 1))
}

find_adb_role() {
    local wanted="$1" transport role
    while IFS= read -r transport; do
        [ -n "$transport" ] || continue
        # Keep adb shell from consuming the process-substitution stream that
        # supplies the remaining device selectors.
        role=$(adb -t "$transport" shell 'cat /etc/olsrd2-topology-role 2>/dev/null' </dev/null 2>/dev/null | tr -d '\r\n')
        if [ "$role" = "$wanted" ]; then
            printf '%s\n' "$transport"
            return 0
        fi
    done < <(adb devices -l | awk '$2=="device" { for (i=1; i<=NF; i++) if ($i ~ /^transport_id:/) { sub(/^transport_id:/, "", $i); print $i } }')
    return 1
}

run_adb() {
    adb -t "$1" shell "$2" 2>/dev/null | tr -d '\r'
}

run_gw() {
    sshpass -p "$GW_PASS" ssh -o BatchMode=no -o StrictHostKeyChecking=no -o ConnectTimeout=5 \
        "${GW_USER}@${GW_IP}" "$1" 2>/dev/null | tr -d '\r'
}

require_processes() {
    local name="$1" output
    output=$(run_adb "$2" 'pidof olsrd2 gre-meshd 2>/dev/null || true')
    [ -n "$output" ] || fail "$name: olsrd2 or gre-meshd is not running"
}

require_native_neighbor() {
    local name="$1" serial="$2" originator="$3" iface="$4" output
    output=$(run_adb "$serial" 'wget -qO- http://127.0.0.1:1980/telnet/nhdpinfo%20json%20link 2>/dev/null || true')
    # Each NHDP link is one JSON object. Compact and split the JSON so the
    # originator, status, and interface must all belong to the same link.
    printf '%s' "$output" | tr -d '[:space:]' | tr '{' '\n' |
        grep -F "\"neighbor_originator\":\"$originator\"" |
        grep -F "\"link_status\":\"symmetric\"" |
        grep -F "\"if\":\"$iface\"" >/dev/null ||
        fail "$name: missing native symmetric neighbor $originator on $iface"
}

require_tunnel_count() {
    local name="$1" serial="$2" expected="${3:-2}" count
    count=$(run_adb "$serial" 'ip tunnel show | awk "\$1 ~ /^tgre[0-9]+:/ { n++ } END { print n+0 }"')
    [ "$count" = "$expected" ] || fail "$name: expected $expected GRE interfaces, found ${count:-0}"
}

require_tunnel_remote() {
    local name="$1" serial="$2" remote="$3" output
    output=$(run_adb "$serial" 'ip tunnel show')
    printf '%s\n' "$output" | grep -Eq "^tgre[0-9]+:.*remote $remote( |$)" ||
        fail "$name: missing GRE tunnel to $remote"
}

require_l2_l3_routes() {
    local name="$1" serial="$2" remote_prefix="$3" destination output dev tunnel
    for destination in 10.0.2.0/24 10.0.2.1/32; do
        output=$(run_adb "$serial" "ip -4 route show $destination proto 99 metric 1 2>/dev/null || true")
        dev=$(printf '%s\n' "$output" | awk '{ for (i = 1; i < NF; i++) if ($i == "dev") { print $(i + 1); exit } }')
        case "$dev" in
            tgre[0-9]*) ;;
            *) fail "$name: no fixed GRE route for $destination (route: $output)"; continue ;;
        esac
        tunnel=$(run_adb "$serial" "ip tunnel show $dev 2>/dev/null || true")
        printf '%s' "$tunnel" | grep -Eq "remote ${remote_prefix}[0-9]+( |$)" ||
            fail "$name: $destination does not use its L3 GRE (device: $dev, tunnel: $tunnel)"
    done
}

require_adb_ping() {
    local name="$1" serial="$2" target="$3"
    run_adb "$serial" "ping -c 3 -W 2 $target >/dev/null 2>&1" >/dev/null ||
        fail "$name: cannot ping $target over the selected data path"
}

require_l3_endpoint_routes() {
    local serial="$1" output
    output=$(run_adb "$serial" 'ip -4 route get 10.0.0.1 2>/dev/null || true')
    printf '%s\n' "$output" | grep -Eq '^10\.0\.0\.1.*dev eth1' ||
        fail 'L3: L2A endpoint 10.0.0.1 does not route through eth1'
    output=$(run_adb "$serial" 'ip -4 route get 10.0.1.1 2>/dev/null || true')
    printf '%s\n' "$output" | grep -Eq '^10\.0\.1\.1.*dev eth2' ||
        fail 'L3: L2B endpoint 10.0.1.1 does not route through eth2'
}

require_l3_return() {
    local serial="$1" remote output dev tunnel
    case "$ROUTE_BRANCH" in
        l2a) remote='10.0.0.1' ;;
        l2b) remote='10.0.1.1' ;;
    esac
    output=$(run_adb "$serial" 'ip -4 route show 192.168.10.0/24 proto 99 metric 1 2>/dev/null || true')
    dev=$(printf '%s\n' "$output" | awk '{ for (i = 1; i < NF; i++) if ($i == "dev") { print $(i + 1); exit } }')
    case "$dev" in
        tgre[0-9]*) ;;
        *) fail "L3: no fixed GRE return route to GW (route: $output)"; return ;;
    esac
    tunnel=$(run_adb "$serial" "ip tunnel show $dev 2>/dev/null || true")
    printf '%s' "$tunnel" | grep -Fq "remote $remote" ||
        fail "L3: return to GW is not via $ROUTE_BRANCH (device: $dev, tunnel: $tunnel)"
}

require_gw() {
    local output dev tunnel peer count remote
    case "$ROUTE_BRANCH" in
        l2a) remote='192.168.10.193' ;;
        l2b) remote='192.168.10.145' ;;
    esac
    output=$(run_gw 'pidof olsrd2 gre-meshd 2>/dev/null || true') || {
        fail "GW: cannot reach ${GW_IP}"
        return
    }
    [ -n "$output" ] || {
        fail 'GW: olsrd2 or gre-meshd is not running'
        return
    }

    output=$(run_gw 'wget -qO- http://127.0.0.1:1980/telnet/nhdpinfo%20json%20link 2>/dev/null || true')
    if [ "$ROUTE_BRANCH" = l2a ]; then
        printf '%s' "$output" | tr -d '[:space:]' | tr '{' '\n' |
            grep -F '"neighbor_originator":"10.0.0.1"' | grep -F '"link_status":"symmetric"' | grep -F '"if":"eth0"' >/dev/null ||
            fail 'GW: missing native symmetric NHDP neighbor L2A on eth0'
    fi
    printf '%s' "$output" | tr -d '[:space:]' | tr '{' '\n' |
        grep -F '"neighbor_originator":"10.0.1.1"' | grep -F '"link_status":"symmetric"' | grep -F '"if":"eth0"' >/dev/null ||
        fail 'GW: missing native symmetric NHDP neighbor L2B on eth0'

    count=$(run_gw 'ip tunnel show | awk "\$1 ~ /^tgre[0-9]+:/ { n++ } END { print n+0 }"')
    if [ "$ROUTE_BRANCH" = l2a ]; then
        [ "$count" = 2 ] || fail "GW: expected 2 GRE interfaces, found ${count:-0}"
    else
        [ "$count" = 1 ] || fail "GW: expected 1 GRE interface during L2A outage, found ${count:-0}"
    fi

    output=$(run_gw 'ip tunnel show')
    if [ "$ROUTE_BRANCH" = l2a ]; then
        printf '%s\n' "$output" | grep -Eq '^tgre[0-9]+:.*remote 192\.168\.10\.193( |$)' ||
            fail 'GW: missing GRE tunnel to L2A'
    fi
    printf '%s\n' "$output" | grep -Eq '^tgre[0-9]+:.*remote 192\.168\.10\.145( |$)' ||
        fail 'GW: missing GRE tunnel to L2B'

    output=$(run_gw 'ip -4 route show 10.0.2.0/24 proto 99 metric 1 2>/dev/null || true')
    dev=$(printf '%s\n' "$output" | awk '{ for (i = 1; i < NF; i++) if ($i == "dev") { print $(i + 1); exit } }')
    case "$dev" in
        tgre[0-9]*) ;;
        *) fail "GW: no fixed GRE route to L3 (route: $output)"; return ;;
    esac
    tunnel=$(run_gw "ip tunnel show $dev 2>/dev/null || true")
    printf '%s' "$tunnel" | grep -Fq "remote $remote" ||
        fail "GW: route to L3 is not via $ROUTE_BRANCH (device: $dev, tunnel: $tunnel)"

    run_gw 'ping -c 3 -W 2 10.0.2.1 >/dev/null 2>&1' >/dev/null ||
        fail 'GW: cannot ping L3 10.0.2.1 over the selected data path'
}

L2A=$(find_adb_role l2a || true)
L2B=$(find_adb_role l2b || true)
L3=$(find_adb_role l3 || true)

[ -n "$L2A" ] || fail 'L2A is not visible through ADB'
[ -n "$L2B" ] || fail 'L2B is not visible through ADB'
[ -n "$L3" ] || fail 'L3 is not visible through ADB'

if [ -n "$L2A" ] && [ "$ROUTE_BRANCH" = l2a ]; then
    require_processes L2A "$L2A"
    require_native_neighbor L2A "$L2A" '192.168.10.1' eth1
    # NHDP reports the peer's stable OLSR originator, not its eth1
    # backbone address.  The latter is validated separately as the GRE
    # endpoint, while L2B's originator is its downlink address.
    require_native_neighbor L2A "$L2A" '10.0.1.1' eth1
    require_native_neighbor L2A "$L2A" '10.0.2.1' eth0
    require_tunnel_count L2A "$L2A"
    require_l2_l3_routes L2A "$L2A" '10\.0\.0\.'
fi
if [ -n "$L2B" ]; then
    require_processes L2B "$L2B"
    require_native_neighbor L2B "$L2B" '192.168.10.1' eth1
    if [ "$ROUTE_BRANCH" = l2a ]; then
        require_native_neighbor L2B "$L2B" '10.0.0.1' eth1
    fi
    require_native_neighbor L2B "$L2B" '10.0.2.1' eth0
    require_tunnel_count L2B "$L2B"
    require_l2_l3_routes L2B "$L2B" '10\.0\.1\.'
fi
if [ -n "$L3" ]; then
    require_processes L3 "$L3"
    if [ "$ROUTE_BRANCH" = l2a ]; then
        require_native_neighbor L3 "$L3" '10.0.0.1' eth1
    fi
    require_native_neighbor L3 "$L3" '10.0.1.1' eth2
    if [ "$ROUTE_BRANCH" = l2a ]; then
        require_tunnel_count L3 "$L3" 2
        require_tunnel_remote L3 "$L3" '10.0.0.1'
    else
        require_tunnel_count L3 "$L3" 1
    fi
    require_tunnel_remote L3 "$L3" '10.0.1.1'
    require_l3_endpoint_routes "$L3"
    require_l3_return "$L3"
    require_adb_ping L3 "$L3" '192.168.10.1'
fi

if ! "$SKIP_GW"; then
    require_gw
fi

if [ "$FAILURES" -gt 0 ]; then
    printf 'Topology verification failed: %d check(s)\n' "$FAILURES" >&2
    exit 1
fi

if [ "$ROUTE_BRANCH" = l2a ]; then
    echo 'Topology verification passed: 5 native NHDP adjacencies, 4 GRE tunnel pairs, L2A route branch, bidirectional data path.'
else
    echo 'Failover verification passed: L2B route branch and bidirectional data path.'
fi
