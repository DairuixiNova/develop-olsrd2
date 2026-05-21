#!/usr/bin/env bash
# ============================================================================
# patch.sh — OLSRd2 补丁管理工具
#
# 所有操作限定在 upstream/OONF 目录，不依赖 CWD。
# AI 使用此工具替代直接编辑 .patch 文件。
# ============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
UPSTREAM_DIR="$PROJECT_DIR/upstream/OONF"
PATCHES_DIR="$PROJECT_DIR/patches"
STAMP_FILE="$PROJECT_DIR/.patches-applied"
CHECKSUM_MARKER="# PATCH_CHECKSUM:"

# === 颜色输出（仅终端） ===
if [ -t 1 ]; then
    RED='\033[0;31m'
    GREEN='\033[0;32m'
    YELLOW='\033[1;33m'
    CYAN='\033[0;36m'
    NC='\033[0m'
else
    RED='' GREEN='' YELLOW='' CYAN='' NC=''
fi

say()   { echo -e "${GREEN}[patch]${NC} $*"; }
warn()  { echo -e "${YELLOW}[WARN]${NC} $*" >&2; }
err()   { echo -e "${RED}[ERROR]${NC} $*" >&2; }
info()  { echo -e "${CYAN}  ->${NC} $*"; }

die() {
    err "$@"
    exit 1
}

# === 环境校验 ===
_validate_env() {
    if [ ! -d "$UPSTREAM_DIR" ]; then
        die "upstream/OONF 目录不存在: $UPSTREAM_DIR"
    fi
    if [ ! -d "$UPSTREAM_DIR/.git" ] && ! git -C "$UPSTREAM_DIR" rev-parse --git-dir &>/dev/null; then
        die "upstream/OONF 不是 git 仓库: $UPSTREAM_DIR"
    fi
    if [ ! -d "$PATCHES_DIR" ]; then
        die "patches 目录不存在: $PATCHES_DIR"
    fi
}

# === 排序后的 patch 列表 ===
_sorted_patches() {
    local patches
    patches=("$PATCHES_DIR"/*.patch)
    if [ ${#patches[@]} -eq 0 ] || [ ! -f "${patches[0]}" ]; then
        return 1
    fi
    printf '%s\n' "${patches[@]}" | sort
}

# === Checksum ===
# 计算 patch 文件的 checksum（排除末尾的 CHECKSUM 行）
_compute_checksum() {
    local patch="$1"
    grep -v "^${CHECKSUM_MARKER}" "$patch" | sha256sum | cut -d' ' -f1
}

# 读取 patch 文件中存储的 checksum
_stored_checksum() {
    local patch="$1"
    grep "^${CHECKSUM_MARKER}" "$patch" | head -1 | sed "s/^${CHECKSUM_MARKER} //"
}

# 校验单个 patch 的 checksum
_verify_checksum() {
    local patch="$1"
    local stored computed
    stored=$(_stored_checksum "$patch")
    computed=$(_compute_checksum "$patch")
    if [ -z "$stored" ]; then
        warn "$(basename "$patch") 缺少 checksum — 可能被直接编辑过"
        return 1
    fi
    if [ "$stored" != "$computed" ]; then
        err "$(basename "$patch") checksum 不匹配！"
        info "存储值: $stored"
        info "计算值: $computed"
        info "这意味着 patch 文件被直接修改了。请通过 'patch.sh create' 重新生成。"
        return 1
    fi
    return 0
}

# === patch 应用状态检测 ===
# 返回 0 表示已应用
_applied_ok() {
    local patch="$1"
    git -C "$UPSTREAM_DIR" apply --reverse --check "$patch" >/dev/null 2>&1
}

# 返回 0 表示可以应用
_can_apply_ok() {
    local patch="$1"
    git -C "$UPSTREAM_DIR" apply --whitespace=fix --check "$patch" 2>&1
}

# 应用单个 patch（strip checksum 行后）
_apply_one() {
    local patch="$1"
    grep -v "^${CHECKSUM_MARKER}" "$patch" | git -C "$UPSTREAM_DIR" apply --whitespace=fix
}

# 回滚单个 patch
_revert_one() {
    local patch="$1"
    grep -v "^${CHECKSUM_MARKER}" "$patch" | git -C "$UPSTREAM_DIR" apply --reverse --whitespace=fix
}

# === 状态文件管理 ===
_write_stamp() {
    local patches=("$@")
    local tmp="$STAMP_FILE.tmp.$$"
    {
        echo "# Applied: $(date -u +'%Y-%m-%d %H:%M:%S UTC')"
        echo "# HEAD: $(git -C "$UPSTREAM_DIR" rev-parse HEAD)"
        for p in "${patches[@]}"; do
            echo "$(basename "$p")"
        done
    } > "$tmp"
    mv "$tmp" "$STAMP_FILE"
}

_read_stamp_patches() {
    if [ -f "$STAMP_FILE" ]; then
        grep -v '^#' "$STAMP_FILE" || true
    fi
}

_clear_stamp() {
    rm -f "$STAMP_FILE"
}

# === 上游工作区状态 ===
_upstream_dirty() {
    ! git -C "$UPSTREAM_DIR" diff --quiet 2>/dev/null ||
    ! git -C "$UPSTREAM_DIR" diff --cached --quiet 2>/dev/null
}

# ============================================================================
# 子命令
# ============================================================================

cmd_apply() {
    local force=false
    while [ $# -gt 0 ]; do
        case "$1" in
            --force) force=true; shift ;;
            *) die "未知选项: $1";;
        esac
    done

    _validate_env

    local patches
    patches=($(_sorted_patches)) || { say "patches/ 目录为空，无需操作"; return 0; }

    # 检查 stamp：如果全部已应用且非 force，直接退出
    if ! $force && [ -f "$STAMP_FILE" ]; then
        local all_ok=true
        for p in "${patches[@]}"; do
            _applied_ok "$p" || { all_ok=false; break; }
        done
        if $all_ok; then
            say "所有 patch 已应用，无需操作 (用 --force 强制重新应用)"
            return 0
        fi
    fi

    # 先校验所有 patch 的 checksum
    local checksum_fail=false
    for p in "${patches[@]}"; do
        _verify_checksum "$p" || checksum_fail=true
    done
    if $checksum_fail; then
        die "部分 patch 的 checksum 校验失败，已拒绝应用。请通过 'patch.sh create' 重新生成被修改的 patch。"
    fi

    # 逐个应用
    local applied=()
    local failed=false
    for p in "${patches[@]}"; do
        local bn; bn="$(basename "$p")"

        if _applied_ok "$p"; then
            info "[skip] $bn — 已应用"
            applied+=("$p")
            continue
        fi

        # 预检
        local check_out
        check_out=$(_can_apply_ok "$p") || {
            err "$bn 无法应用："
            echo "$check_out" | while IFS= read -r line; do info "  $line"; done
            echo ""
            err "建议: 先运行 'patch.sh revert' 清理，再检查 upstream 是否有意外修改"
            failed=true
            break
        }

        _apply_one "$p"
        info "[apply] $bn"
        applied+=("$p")
    done

    if $failed; then
        die "patch 应用失败。upstream 可能处于半应用状态，建议运行 'patch.sh revert' 清理"
    fi

    _write_stamp "${applied[@]}"
    say "已应用 ${#applied[@]} 个 patch"
}

cmd_revert() {
    _validate_env

    local patches
    patches=($(_sorted_patches)) || { say "patches/ 目录为空，无需操作"; return 0; }

    # 反向顺序回滚
    local all_clear=true
    local reverted=0
    for ((i = ${#patches[@]} - 1; i >= 0; i--)); do
        local p="${patches[i]}"
        local bn; bn="$(basename "$p")"

        if ! _applied_ok "$p"; then
            info "[skip] $bn — 未应用"
            continue
        fi

        _revert_one "$p" || {
            err "$bn 回滚失败！"
            info "这可能意味着 upstream 有冲突的修改。请人工检查: $UPSTREAM_DIR"
            all_clear=false
            break
        }
        info "[revert] $bn"
        reverted=$((reverted + 1))
    done

    _clear_stamp

    if ! $all_clear; then
        die "部分 patch 回滚失败"
    fi

    # 清理 --whitespace=fix 可能留下的空白字符修改
    if _upstream_dirty; then
        if git -C "$UPSTREAM_DIR" diff -w --quiet 2>/dev/null; then
            # 仅空白字符差异，安全还原
            git -C "$UPSTREAM_DIR" checkout -- . 2>/dev/null || true
            info "[cleanup] 还原了空白字符差异"
        fi
    fi

    say "已回滚 $reverted 个 patch"
}

cmd_status() {
    local porcelain=false
    while [ $# -gt 0 ]; do
        case "$1" in
            --porcelain) porcelain=true; shift ;;
            *) die "未知选项: $1";;
        esac
    done

    _validate_env

    local patches
    patches=($(_sorted_patches)) || {
        if $porcelain; then :; else say "patches/ 目录为空"; fi
        return 0
    }

    local upstream_head; upstream_head="$(git -C "$UPSTREAM_DIR" rev-parse --short HEAD 2>/dev/null || echo '???')"

    if $porcelain; then
        for p in "${patches[@]}"; do
            local bn; bn="$(basename "$p")"
            if _applied_ok "$p"; then
                echo "applied $bn"
            else
                echo "missing $bn"
            fi
        done
        return 0
    fi

    echo ""
    echo "  Patch 状态  (upstream @ ${upstream_head})"
    echo "  ─────────────────────────────────────────"

    local stamp_status="ABSENT"
    if [ -f "$STAMP_FILE" ]; then
        stamp_status="PRESENT ($(grep -cv '^#' "$STAMP_FILE" || true) patches)"
    fi
    echo "  状态文件:  $stamp_status"

    local dirty_info="CLEAN"
    if _upstream_dirty; then
        dirty_info="${RED}DIRTY${NC} — 有未追踪改动！"
    fi
    echo -e "  工作区:    $dirty_info"

    echo ""
    printf "  %-45s %s\n" "Patch" "状态"
    echo "  ─────────────────────────────────────────────"

    local applied_count=0
    local missing_count=0
    for p in "${patches[@]}"; do
        local bn; bn="$(basename "$p")"
        if _applied_ok "$p"; then
            printf "  %-45s ${GREEN}applied${NC}\n" "$bn"
            applied_count=$((applied_count + 1))
        else
            printf "  %-45s ${YELLOW}not applied${NC}\n" "$bn"
            missing_count=$((missing_count + 1))
        fi
    done

    echo ""
    echo "  结果: $applied_count applied, $missing_count not applied"

    # 显示额外改动
    if _upstream_dirty; then
        echo ""
        echo "  upstream 额外改动:"
        git -C "$UPSTREAM_DIR" diff --stat 2>/dev/null || true
    fi
}

cmd_verify() {
    _validate_env

    local patches
    patches=($(_sorted_patches)) || { say "patches/ 目录为空，无需验证"; return 0; }

    local errors=0
    local warnings=0

    echo ""
    echo "  Patch 完整性验证"
    echo "  ─────────────────"

    # 1. checksum 校验
    echo ""
    echo "  [1] Checksum 校验:"
    for p in "${patches[@]}"; do
        local bn; bn="$(basename "$p")"
        if _verify_checksum "$p"; then
            info "✓ $bn"
        else
            errors=$((errors + 1))
        fi
    done

    # 判断 patches 是否处于应用状态（后续步骤共用）
    local patched_applied=true
    for p in "${patches[@]}"; do
        _applied_ok "$p" || { patched_applied=false; break; }
    done

    # 2. 状态一致性
    echo ""
    echo "  [2] 状态一致性:"
    if [ -f "$STAMP_FILE" ]; then
        local stamp_head; stamp_head=$(grep '^# HEAD:' "$STAMP_FILE" | sed 's/^# HEAD: //' || echo '???')
        local current_head; current_head=$(git -C "$UPSTREAM_DIR" rev-parse HEAD)
        if [ "$stamp_head" != "$current_head" ]; then
            warn "状态文件 HEAD ($(echo "$stamp_head" | head -c 8)) ≠ 当前 HEAD ($(echo "$current_head" | head -c 8))"
            warnings=$((warnings + 1))
        else
            info "✓ HEAD 一致"
        fi

        local stamp_count; stamp_count=$(grep -cv '^#' "$STAMP_FILE" || echo 0)
        if [ "$stamp_count" -ne "${#patches[@]}" ]; then
            warn "状态文件记录 $stamp_count 个 patch，实际 ${#patches[@]} 个"
            warnings=$((warnings + 1))
        else
            info "✓ patch 数量一致 (${#patches[@]})"
        fi

        if ! $patched_applied; then
            warn "状态文件存在但 patch 未应用 — 可能上次 revert 不完整"
            warnings=$((warnings + 1))
        fi
    else
        if $patched_applied; then
            warn "patch 已应用但状态文件缺失 — 可能上次 apply 被中断"
            warnings=$((warnings + 1))
        else
            info "✓ 状态文件不存在 (patches 未应用，符合预期)"
        fi
    fi

    # 3. 工作区清洁检查
    echo ""
    echo "  [3] 工作区检查:"

    if $patched_applied; then
        if _upstream_dirty; then
            info "✓ 工作区有改动 (patch 已应用，符合预期)"
        else
            warn "patch 状态为已应用，但工作区无改动"
            warnings=$((warnings + 1))
        fi
    else
        if _upstream_dirty; then
            warn "upstream 工作区有未提交改动 (patch 未应用):"
            git -C "$UPSTREAM_DIR" diff --stat 2>/dev/null || true
            warnings=$((warnings + 1))
        else
            info "✓ 工作区干净 (patch 未应用，符合预期)"
        fi
    fi

    # 4. 可应用/可回滚检查
    echo ""
    echo "  [4] 可应用/可回滚检查:"
    for p in "${patches[@]}"; do
        local bn; bn="$(basename "$p")"
        if $patched_applied; then
            if _applied_ok "$p"; then
                info "✓ $bn (可回滚)"
            else
                warn "× $bn 已应用但无法回滚 — 文件可能被额外修改"
                warnings=$((warnings + 1))
            fi
        else
            local check_out
            check_out=$(_can_apply_ok "$p") || {
                warn "× $bn 无法应用到当前 upstream"
                warnings=$((warnings + 1))
                continue
            }
            info "✓ $bn (可应用)"
        fi
    done

    echo ""
    if [ $errors -eq 0 ] && [ $warnings -eq 0 ]; then
        say "验证通过 — 所有检查 OK"
        return 0
    else
        err "验证未通过 — $errors errors, $warnings warnings"
        return 1
    fi
}

# 提取 patch 涉及的文件列表
_patch_files() {
    grep '^diff --git' "$1" 2>/dev/null | sed 's|diff --git a/||; s| b/.*||' || true
}

# 检查是否有其他 patch 和目标 patch 修改了同一文件
# $1: 目标 patch 路径
# $2: "all"    — 检查 patches/ 下所有 patch（新建模式）
#     "applied"— 仅检查已应用的 patch（覆盖模式）
# 返回: 0 无冲突, 1 有冲突 (冲突列表输出到 stdout)
_check_file_conflict() {
    local target="$1"
    local mode="${2:-all}"
    local target_files; target_files=$(_patch_files "$target")
    [ -z "$target_files" ] && return 0

    local all_patches
    all_patches=($(_sorted_patches 2>/dev/null || true))
    local has_conflict=false

    for p in "${all_patches[@]}"; do
        [ "$p" == "$target" ] && continue
        # 覆盖模式：只检查已应用的 patch
        [ "$mode" == "applied" ] && ! _applied_ok "$p" && continue

        local p_files; p_files=$(_patch_files "$p")
        for tf in $target_files; do
            if echo "$p_files" | grep -qF "$tf"; then
                echo "  $(basename "$p") 也修改了 $tf"
                has_conflict=true
                break
            fi
        done
    done

    $has_conflict && return 1 || return 0
}

cmd_create() {
    local patch_name=""
    local force=false

    while [ $# -gt 0 ]; do
        case "$1" in
            --name) patch_name="$2"; shift 2 ;;
            --force) force=true; shift ;;
            *) die "未知选项: $1";;
        esac
    done

    _validate_env

    # 检查是否有 patch 已应用（新建模式不允许，--force 跳过）
    if ! $force; then
        local applied_list=""
        local all_patches
        all_patches=($(_sorted_patches 2>/dev/null || true))
        for p in "${all_patches[@]}"; do
            if _applied_ok "$p"; then
                applied_list="$applied_list $(basename "$p")"
            fi
        done
        if [ -n "$applied_list" ]; then
            die "以下 patch 仍处于应用状态:$applied_list"$'\n'\
                "请先运行 'patch.sh revert' 还原，再创建新 patch。"$'\n'\
                "（用 --force 跳过此检查）"
        fi
    fi

    # 收集上游改动
    local diff_text=""
    diff_text+="$(git -C "$UPSTREAM_DIR" diff 2>/dev/null || true)"$'\n'
    diff_text+="$(git -C "$UPSTREAM_DIR" diff --cached 2>/dev/null || true)"
    diff_text="$(echo "$diff_text" | grep -v '^$' || true)"

    if [ -z "$diff_text" ]; then
        echo ""
        say "upstream/OONF 中没有检测到未提交的改动。"
        echo ""
        echo "  正确的创建 patch 流程:"
        echo "  1. 运行 './scripts/patch.sh apply' 应用现有补丁"
        echo "  2. 直接修改 upstream/OONF/ 中的源码"
        echo "  3. 运行 './scripts/patch.sh create --name <名称>' 生成新补丁"
        echo ""
        echo "  切勿直接编辑 patches/ 目录下的 .patch 文件！"
        return 1
    fi

    if [ -z "$patch_name" ]; then
        echo ""
        say "检测到以下改动 (仅显示，未保存):"
        echo "──────────────────────────────────────────"
        echo "$diff_text"
        echo "──────────────────────────────────────────"
        echo ""
        local next_num
        next_num=$(($(ls "$PATCHES_DIR"/*.patch 2>/dev/null | wc -l || echo 0) + 1))
        echo "  要保存为 patch，运行:"
        echo "    ./scripts/patch.sh create --name ${next_num}-<名称>.patch"
        echo ""
        echo "  示例:"
        echo "    ./scripts/patch.sh create --name ${next_num}-my-feature.patch"
        return 0
    fi

    # 自动补编号
    local final_name="$patch_name"
    if ! echo "$patch_name" | grep -q '^[0-9][0-9][0-9]-'; then
        local next_num
        next_num=$(($(ls "$PATCHES_DIR"/*.patch 2>/dev/null | wc -l || echo 0) + 1))
        final_name="$(printf '%03d' "$next_num")-${patch_name}"
    fi
    [[ "$final_name" == *.patch ]] || final_name="${final_name}.patch"

    local output_path="$PATCHES_DIR/$final_name"
    local is_overwrite=false

    if [ -f "$output_path" ]; then
        if ! $force; then
            die "文件已存在: $final_name。用 --force 覆盖已有 patch。"
        fi
        is_overwrite=true

        # 检查文件冲突：仅检查已应用的 patch
        local conflict_info; conflict_info=$(_check_file_conflict "$output_path" "applied" 2>&1) || {
            die "目标 patch 与其他【已应用】的 patch 修改了同一文件：$final_name"$'\n'\
                "$conflict_info"$'\n'\
                "解决流程："$'\n'\
                "  1. mv patches/<冲突patch> tmp/          # 临时移走冲突 patch"$'\n'\
                "  2. ./scripts/patch.sh revert && ./scripts/patch.sh apply"$'\n'\
                "  3. 修改 upstream/OONF/ 源码"$'\n'\
                "  4. ./scripts/patch.sh create --name <本patch> --force"$'\n'\
                "  5. mv tmp/<冲突patch> patches/          # 恢复冲突 patch"$'\n'\
                "  6. ./scripts/patch.sh revert && ./scripts/patch.sh apply && ./scripts/patch.sh verify"
        }

        # 只 diff 目标 patch 涉及的文件
        local target_files; target_files=$(_patch_files "$output_path")
        if [ -n "$target_files" ]; then
            local filtered_diff=""
            while IFS= read -r f; do
                [ -z "$f" ] && continue
                filtered_diff+="$(git -C "$UPSTREAM_DIR" diff -- "$f" 2>/dev/null || true)"$'\n'
            done <<< "$target_files"
            diff_text="$(echo "$filtered_diff" | grep -v '^$' || true)"
        fi
    fi

    if [ -z "$diff_text" ]; then
        die "目标 patch 涉及的文件没有被修改。"
    fi

    # 写入 diff
    echo "$diff_text" > "$output_path"

    # 追加 checksum
    local checksum
    checksum=$(_compute_checksum "$output_path")
    echo "${CHECKSUM_MARKER} ${checksum}" >> "$output_path"

    say "已创建 patch: $final_name"
    info "路径: $output_path"

    # 更新状态文件
    if $is_overwrite; then
        local all_p; all_p=($(_sorted_patches))
        _write_stamp "${all_p[@]}"
    fi
}

cmd_help() {
    cat << 'EOF'
用法: ./scripts/patch.sh <子命令> [选项]

子命令:
  apply     按顺序应用所有 patch 到 upstream/OONF
            选项: --force  强制重新应用
  revert    按反向顺序回滚所有已应用的 patch
  status    查看每个 patch 的应用状态
            选项: --porcelain  机器可读格式
  create    从 upstream 未提交改动创建或更新 patch
            选项: --name <名称>  指定文件名 (自动编号)
                  --force        跳过状态检查 + 覆盖已有文件
  verify    完整性验证：checksum、状态一致性、可应用性
  help      显示本帮助

说明:
  - 所有操作自动限定在 upstream/OONF 目录，从任意目录运行均安全
  - 每个 patch 末尾包含 checksum，防止直接编辑
  - 新建补丁流程: apply → 改 upstream 源码 → create → verify
  - 修改补丁流程: apply → 改 upstream 源码 → create --force --name <已有补丁>
  - 切勿直接编辑 patches/ 目录下的 .patch 文件！
EOF
}

# ============================================================================
# 入口
# ============================================================================
main() {
    local cmd="${1:-help}"
    shift 2>/dev/null || true
    case "$cmd" in
        apply)  cmd_apply "$@" ;;
        revert) cmd_revert "$@" ;;
        status) cmd_status "$@" ;;
        create) cmd_create "$@" ;;
        verify) cmd_verify "$@" ;;
        -h|--help|help) cmd_help ;;
        *) err "未知子命令: $cmd"; echo ""; cmd_help; exit 1 ;;
    esac
}

main "${@:-help}"
