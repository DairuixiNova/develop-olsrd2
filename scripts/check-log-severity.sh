#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

# These messages describe normal, frequently executed protocol and interface
# state.  Logging any of them at WARN writes continuously to journald/syslog on
# production nodes.  Keep the check close to the build so a future diagnostic
# change cannot silently reintroduce the disk-filling behavior.
readonly HIGH_FREQUENCY_PATTERN='(DIAG:|Link pre_pass2|Link post_vtime|Link post_hysteresis|MPR TLV|Hello if=|P2P mc4|Hello unicast_loop|Hello multicast|TC flood_target|TC fwd|nhdp_if_remove|os_if_changed|if_event|del_iface after_|os_fd_getsocket OK|Socket remove if=|callback (ADD|REMOVE)|Socket opened if=|rfc5444_if_change)'

if grep -RInE "OONF_WARN\([^\n]*${HIGH_FREQUENCY_PATTERN}" \
    "$PROJECT_DIR/OONF/src/base" \
    "$PROJECT_DIR/OONF/src/nhdp" \
    "$PROJECT_DIR/OONF/src/olsrv2"; then
    echo "error: high-frequency diagnostic logging must not use OONF_WARN" >&2
    exit 1
fi

echo "[check] High-frequency diagnostics are not logged at WARN"
