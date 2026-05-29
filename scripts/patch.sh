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
    local stop_after=""
    while [ $# -gt 0 ]; do
        case "$1" in
            --force) force=true; shift ;;
            --stop-after) stop_after="$2"; shift 2 ;;
            *) die "未知选项: $1";;
        esac
    done

    _validate_env

    local patches
    patches=($(_sorted_patches)) || { say "patches/ 目录为空，无需操作"; return 0; }

    # --stop-after 校验
    if [ -n "$stop_after" ]; then
        # 支持 "002" 或 "002-xxx.patch" 两种格式
        local stop_num; stop_num=$(echo "$stop_after" | grep -o '^[0-9][0-9][0-9]' || echo "$stop_after")
        local found=false
        for p in "${patches[@]}"; do
            if echo "$(basename "$p")" | grep -q "^${stop_num}-"; then
                found=true; break
            fi
        done
        if ! $found; then
            die "--stop-after: 找不到匹配的 patch: $stop_after"
        fi
    fi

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
        else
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
        fi

        # --stop-after: 到此 patch 停止
        if [ -n "$stop_after" ] && echo "$bn" | grep -q "^${stop_num}-"; then
            info "[stop] 已停止在 $bn"
            break
        fi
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

# 当前 upstream 改动涉及的文件列表
_diff_files() {
    (git -C "$UPSTREAM_DIR" diff --name-only 2>/dev/null || true)
    (git -C "$UPSTREAM_DIR" diff --cached --name-only 2>/dev/null || true)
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

# 获取 patch 文件的统计信息（文件名 + 行数）
_patch_stat() {
    local patch="$1"
    if [ -f "$patch" ]; then
        local files; files=$(grep -c '^diff --git' "$patch" 2>/dev/null || echo 0)
        local lines; lines=$(wc -l < "$patch" 2>/dev/null || echo 0)
        echo "$files files, $lines lines"
    else
        echo "(new)"
    fi
}

# 验证 patches 已应用，未应用则提示并退出
_check_applied_or_die() {
    local reason="${1:-进行此操作}"
    local patches
    patches=($(_sorted_patches)) || { say "patches/ 目录为空"; return 0; }

    local missing=()
    for p in "${patches[@]}"; do
        _applied_ok "$p" || missing+=("$(basename "$p")")
    done

    if [ ${#missing[@]} -eq 0 ]; then
        return 0
    fi

    # 全部未应用：明确提示正确流程
    if [ ${#missing[@]} -eq ${#patches[@]} ]; then
        die "补丁未应用，无法${reason}。"$'\n'$'\n'\
            "  正确流程:"$'\n'\
            "  1. ./scripts/patch.sh apply          # 先应用补丁"$'\n'\
            "  2. 修改 upstream/OONF/ 源码"$'\n'\
            "  3. ./scripts/patch.sh create --name <名称> --force   # 再创建/更新补丁"
    fi

    # 部分未应用
    die "以下补丁未应用，无法${reason}:"$'\n'\
        "$(printf '  - %s\n' "${missing[@]}")"$'\n'\
        "请先运行: ./scripts/patch.sh revert && ./scripts/patch.sh apply"
}

cmd_create() {
    local patch_name=""
    local force=false
    local dry_run=false

    while [ $# -gt 0 ]; do
        case "$1" in
            --name) patch_name="$2"; shift 2 ;;
            --force) force=true; shift ;;
            --dry-run) dry_run=true; shift ;;
            *) die "未知选项: $1";;
        esac
    done

    _validate_env

    # 有 --name 且非 --dry-run 且非 --force 时，检查 patches 是否已应用。
    # --force 表示用户明确要更新已有 patch，此时修改过文件是预期行为，
    # _applied_ok 的 reverse check 会因为文件已修改而失败，不应阻止。
    if [ -n "$patch_name" ] && ! $dry_run && ! $force; then
        _check_applied_or_die "创建/更新补丁"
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

        # 同文件冲突检测（静态对比 patches/ 目录下 patch 文件列表）
        local conflict_info; conflict_info=$(_check_file_conflict "$output_path" "all" 2>&1) || {
            die "多个 patch 修改了同一文件：$final_name"$'\n'\
                "$conflict_info"$'\n'\
                "无法自动解决（类似 git merge 冲突）。请手动处理："$'\n'\
                "  1. mv patches/<冲突patch> tmp/          # 临时移走冲突的 patch"$'\n'\
                "  2. ./scripts/patch.sh revert && ./scripts/patch.sh apply"$'\n'\
                "  3. 修改 upstream/OONF/ 源码"$'\n'\
                "  4. ./scripts/patch.sh create --name <本patch> --force"$'\n'\
                "  5. mv tmp/<冲突patch> patches/          # 恢复"$'\n'\
                "  6. ./scripts/patch.sh revert && ./scripts/patch.sh apply && ./scripts/patch.sh verify"$'\n'\
                "如果恢复后冲突 patch 无法 apply，说明修改区域有交集，需同样流程更新它。"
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

            # 检测文件集变化：全量 diff 是否有不在目标文件列表中的文件
            local full_files; full_files=$(_diff_files | sort -u)
            local extra_files=""
            while IFS= read -r f; do
                [ -z "$f" ] && continue
                echo "$target_files" | grep -qF "$f" || extra_files="$extra_files $f"
            done <<< "$full_files"
            if [ -n "$extra_files" ]; then
                # 收集属于其他 patch 的文件（静态对比，需排除，避免混入）
                local other_patch_files=""
                local all_p; all_p=($(_sorted_patches 2>/dev/null || true))
                for op in "${all_p[@]}"; do
                    [ "$op" == "$output_path" ] && continue
                    other_patch_files+="$(_patch_files "$op")"$'\n'
                done
                other_patch_files="$(echo "$other_patch_files" | sort -u | grep -v '^$' || true)"

                # 重构 diff：排除属于其他 patch 的文件，但保留目标 patch 自身的文件
                local expanded_diff=""
                while IFS= read -r f; do
                    [ -z "$f" ] && continue
                    # 属于目标 patch 自身的文件 → 始终保留
                    if echo "$target_files" | grep -qF "$f"; then
                        expanded_diff+="$(git -C "$UPSTREAM_DIR" diff -- "$f" 2>/dev/null || true)"$'\n'
                        continue
                    fi
                    # 属于其他 patch 的文件 → 排除
                    [ -n "$other_patch_files" ] && echo "$other_patch_files" | grep -qF "$f" && continue
                    expanded_diff+="$(git -C "$UPSTREAM_DIR" diff -- "$f" 2>/dev/null || true)"$'\n'
                done <<< "$full_files"
                expanded_diff="$(echo "$expanded_diff" | grep -v '^$' || true)"
                if [ -n "$expanded_diff" ]; then
                    warn "$final_name 文件集已变化，新增文件: $extra_files"
                    diff_text="$expanded_diff"
                fi
            fi
        fi
    fi

    # 新建 patch（非覆盖）：处理已应用 patch 的文件
    if ! $is_overwrite && [ -n "$diff_text" ]; then
        # 收集所有 patch 的文件（静态对比，不依赖 _applied_ok）
        local applied_files=""
        local all_p; all_p=($(_sorted_patches 2>/dev/null || true))
        for ap in "${all_p[@]}"; do
            applied_files+="$(_patch_files "$ap")"$'\n'
        done
        applied_files="$(echo "$applied_files" | sort -u | grep -v '^$' || true)"

        if [ -n "$applied_files" ]; then
            # 检查 diff 中有哪些文件属于已应用 patch
            local owned_files=""
            local free_files=""
            while IFS= read -r f; do
                [ -z "$f" ] && continue
                if echo "$applied_files" | grep -qF "$f"; then
                    owned_files="$owned_files $f"
                else
                    free_files="$free_files $f"
                fi
            done <<< "$(_diff_files)"

            if [ -n "$owned_files" ]; then
                if $force; then
                    # --force：自动隔离冲突 patch（静态对比，不依赖 _applied_ok）
                    local iso_patches=()
                    for ap in "${all_p[@]}"; do
                        local ap_files; ap_files=$(_patch_files "$ap")
                        for of in $owned_files; do
                            if echo "$ap_files" | grep -qF "$of"; then
                                iso_patches+=("$ap")
                                break
                            fi
                        done
                    done

                    # 反向回滚冲突 patch（失败不中止，但标记状态）
                    local iso_revert_failed=false
                    for ((i = ${#iso_patches[@]} - 1; i >= 0; i--)); do
                        local ip="${iso_patches[i]}"
                        if _revert_one "$ip" 2>/dev/null; then
                            info "[isolate] 临时回滚 $(basename "$ip")"
                        else
                            warn "$(basename "$ip") 回滚失败（文件可能已被修改），跳过"
                            iso_revert_failed=true
                        fi
                    done

                    if $iso_revert_failed; then
                        # 恢复已回滚的 patch
                        for ip in "${iso_patches[@]}"; do
                            _apply_one "$ip" 2>/dev/null || true
                        done
                        die "自动隔离失败：部分 patch 无法回滚（修改区域可能有重叠）。请使用手动流程："$'\n'\
                            "  ./scripts/patch.sh isolate <拥有该文件的patch>"$'\n'\
                            "  修改 upstream/OONF/ 源码"$'\n'\
                            "  ./scripts/patch.sh create --name <新patch> --force"$'\n'\
                            "  ./scripts/patch.sh restore"
                    fi

                    # 清理回滚产生的纯空白残留
                    local dirty_after_revert; dirty_after_revert=($(git -C "$UPSTREAM_DIR" diff --name-only 2>/dev/null || true))
                    for df in "${dirty_after_revert[@]}"; do
                        [ -z "$df" ] && continue
                        if git -C "$UPSTREAM_DIR" diff -w --quiet -- "$df" 2>/dev/null; then
                            git -C "$UPSTREAM_DIR" checkout -- "$df" 2>/dev/null || true
                        fi
                    done

                    # 重新捕获全量 diff（无冲突 patch 干扰，无空白残留）
                    local iso_diff=""
                    while IFS= read -r f; do
                        [ -z "$f" ] && continue
                        iso_diff+="$(git -C "$UPSTREAM_DIR" diff -- "$f" 2>/dev/null || true)"$'\n'
                    done <<< "$(_diff_files)"
                    diff_text="$(echo "$iso_diff" | grep -v '^$' || true)"

                    # 正向重新应用隔离的 patch
                    local iso_failed=false
                    for ip in "${iso_patches[@]}"; do
                        if _apply_one "$ip" 2>/dev/null; then
                            info "[restore] 重新应用 $(basename "$ip")"
                        else
                            warn "重新应用 $(basename "$ip") 失败 — 此 patch 可能需要更新"
                            iso_failed=true
                        fi
                    done

                    # 更新 stamp
                    local all_p2; all_p2=($(_sorted_patches 2>/dev/null || true))
                    _write_stamp "${all_p2[@]}"

                    if $iso_failed; then
                        warn "部分 patch 重新应用失败，建议运行 'patch.sh verify' 检查"
                    fi
                else
                    # 无 --force：排除已应用 patch 的文件
                    local new_only=""
                    while IFS= read -r f; do
                        [ -z "$f" ] && continue
                        if echo "$applied_files" | grep -qF "$f"; then
                            info "[skip-file] $f (属于其他 patch，已排除。用 --force 自动隔离)"
                            continue
                        fi
                        new_only+="$(git -C "$UPSTREAM_DIR" diff -- "$f" 2>/dev/null || true)"$'\n'
                    done <<< "$(_diff_files)"
                    diff_text="$(echo "$new_only" | grep -v '^$' || true)"
                fi
            fi
        fi
    fi

    if [ -z "$diff_text" ]; then
        if $is_overwrite; then
            # 过滤后无改动 → 可能文件集变了（如旧 patch 改 A，新版本改 B）
            # 回退到全量 diff，但 warn
            diff_text="$(git -C "$UPSTREAM_DIR" diff 2>/dev/null || true)"$'\n'
            diff_text+="$(git -C "$UPSTREAM_DIR" diff --cached 2>/dev/null || true)"
            diff_text="$(echo "$diff_text" | grep -v '^$' || true)"
            if [ -n "$diff_text" ]; then
                warn "$final_name 文件集已变化，使用全量 diff"
            fi
        fi
        if [ -z "$diff_text" ]; then
            die "upstream/OONF 中没有检测到未提交的改动。"
        fi
    fi

    # dry-run: 只预览不写入
    if $dry_run; then
        echo ""
        say "预览模式 — 不会写入文件"
        if [ -f "$output_path" ]; then
            echo "  旧 patch: $(_patch_stat "$output_path")"
        fi
        echo "  新 patch: $(echo "$diff_text" | grep -c '^diff --git' || echo 0) files, $(echo "$diff_text" | wc -l) lines"
        echo "──────────────────────────────────────────"
        echo "$diff_text"
        echo "──────────────────────────────────────────"
        return 0
    fi

    # 写入 diff
    local old_stat
    if [ -f "$output_path" ]; then
        old_stat="$(_patch_stat "$output_path")"
    else
        old_stat="(新建)"
    fi

    echo "$diff_text" > "$output_path"

    # 追加 checksum
    local checksum
    checksum=$(_compute_checksum "$output_path")
    echo "${CHECKSUM_MARKER} ${checksum}" >> "$output_path"

    local new_stat; new_stat="$(_patch_stat "$output_path")"
    say "已创建 patch: $final_name"
    info "路径: $output_path"
    info "旧: $old_stat → 新: $new_stat"

    # 丢文件警告
    if [ -f "$output_path" ] && [ "$old_stat" != "(新建)" ]; then
        local old_files; old_files=$(grep -c '^diff --git' "$output_path" 2>/dev/null || echo 0)
        # old_files 在覆盖前无法获取，用 _patch_stat 的 files 字段
        local old_f_num; old_f_num=$(echo "$old_stat" | awk '{print $1}')
        local new_f_num; new_f_num=$(echo "$new_stat" | awk '{print $1}')
        if [ -n "$old_f_num" ] && [ -n "$new_f_num" ] && [ "$new_f_num" -lt "$old_f_num" ]; then
            warn "⚠ 文件数减少: $old_f_num → $new_f_num 个文件"
            warn "  旧 patch 的某些文件在当前 diff 中不存在，修改可能已丢失！"
            warn "  检查: grep \"^diff\" patches/$final_name"
        fi
    fi

    # 更新状态文件
    if $is_overwrite; then
        local all_p2; all_p2=($(_sorted_patches))
        _write_stamp "${all_p2[@]}"
    fi
}

# ============================================================================
# isolate — 隔离冲突 patch，准备修改
# ============================================================================
cmd_isolate() {
    local target_name="${1:-}"
    [ -z "$target_name" ] && die "用法: patch.sh isolate <patch名称或编号>"

    _validate_env

    # 找到目标 patch
    local target_path=""
    local stop_num; stop_num=$(echo "$target_name" | grep -o '^[0-9][0-9][0-9]' || echo "$target_name")
    local all_p; all_p=($(_sorted_patches 2>/dev/null || true))
    for ap in "${all_p[@]}"; do
        if echo "$(basename "$ap")" | grep -q "^${stop_num}-"; then
            target_path="$ap"; break
        fi
    done
    [ -z "$target_path" ] && die "找不到 patch: $target_name"

    say "隔离 $(basename "$target_path") — 检测同文件冲突..."

    # 静态检测：哪些 patch 和 target 改了同一文件
    local conflicts=()
    local target_files; target_files=$(_patch_files "$target_path")
    for ap in "${all_p[@]}"; do
        [ "$ap" == "$target_path" ] && continue
        local ap_files; ap_files=$(_patch_files "$ap")
        local shares=false
        for tf in $target_files; do
            echo "$ap_files" | grep -qF "$tf" && { shares=true; break; }
        done
        if $shares; then
            conflicts+=("$ap")
            info "冲突: $(basename "$ap") 也修改了 $(echo "$ap_files" | grep -F "$tf" | head -1)"
        fi
    done

    if [ ${#conflicts[@]} -eq 0 ]; then
        say "无同文件冲突，不需要隔离。直接使用 create --force 即可。"
        return 0
    fi

    # 移走冲突 patch
    mkdir -p "$PROJECT_DIR/tmp"
    for cp in "${conflicts[@]}"; do
        mv "$cp" "$PROJECT_DIR/tmp/"
        info "已移走: $(basename "$cp") → tmp/"
    done

    # revert + apply
    cmd_revert > /dev/null 2>&1
    rm -f "$STAMP_FILE"
    git -C "$UPSTREAM_DIR" checkout -- . > /dev/null 2>&1
    _validate_env
    cmd_apply

    say "隔离完成。目标 patch: $(basename "$target_path")"
    info "现在可以修改 upstream/OONF/ 源码，然后运行："
    info "  ./scripts/patch.sh create --name $(basename "$target_path") --force"
    info "  ./scripts/patch.sh restore"
}

# ============================================================================
# restore — 恢复被 isolate 移走的 patch
# ============================================================================
cmd_restore() {
    _validate_env

    local tmp_dir="$PROJECT_DIR/tmp"
    if [ ! -d "$tmp_dir" ] || [ -z "$(ls -A "$tmp_dir" 2>/dev/null)" ]; then
        say "tmp/ 目录为空，无需恢复"
        return 0
    fi

    # 恢复 patch
    local restored=()
    for tp in "$tmp_dir"/*.patch; do
        [ -f "$tp" ] || continue
        mv "$tp" "$PATCHES_DIR/"
        restored+=("$(basename "$tp")")
        info "已恢复: $(basename "$tp") → patches/"
    done

    say "已恢复 ${#restored[@]} 个 patch。重新应用全部..."

    # revert + apply
    cmd_revert > /dev/null 2>&1
    rm -f "$STAMP_FILE"
    git -C "$UPSTREAM_DIR" checkout -- . > /dev/null 2>&1
    _validate_env

    local sorted; sorted=($(_sorted_patches))
    local failed_list=""
    for sp in "${sorted[@]}"; do
        local bn; bn="$(basename "$sp")"
        # 用正向 check 判断是否已应用（比 _applied_ok 可靠）
        if ! _can_apply_ok "$sp" > /dev/null 2>&1; then
            info "[skip] $bn (已应用)"
            continue
        fi
        if _apply_one "$sp" 2>/dev/null; then
            info "[apply] $bn"
        else
            warn "应用失败: $bn"
            failed_list="$failed_list $bn"
        fi
    done

    if [ -n "$failed_list" ]; then
        warn "以下 patch 无法 apply:$failed_list"
        warn "这些 patch 可能依赖被修改的上下文，需要同样流程隔离更新。"
    fi

    # 更新 stamp
    local all_p2; all_p2=($(_sorted_patches))
    _write_stamp "${all_p2[@]}"

    say "恢复完成"
    cmd_verify
}

cmd_help() {
    cat << 'EOF'
用法: ./scripts/patch.sh <子命令> [选项]

子命令:
  apply     按顺序应用所有 patch 到 upstream/OONF
            选项: --force           强制重新应用
                  --stop-after <N>  只应用到指定编号的 patch
  revert    按反向顺序回滚所有已应用的 patch
  status    查看每个 patch 的应用状态
            选项: --porcelain  机器可读格式
  create    从 upstream 未提交改动创建或更新 patch
            选项: --name <名称>  指定文件名 (自动编号)
                  --force        覆盖已有 patch / 新建时自动隔离
                  --dry-run      预览模式，只显示 diff 不写入文件
  isolate   <patch名>  隔离冲突 patch 到 tmp/（同文件冲突时的安全流程）
  restore   恢复被 isolate 移走的 patch 并全量验证
            说明:
            新建: 自动排除其他 patch 的文件，--force 自动隔离（失败则提示 isolate）
            覆盖: 同文件冲突拒绝（提示 isolate 手动流程）
            安全: 同文件不同区域 → isolate + create --force + restore
  verify    完整性验证：checksum、状态一致性、可应用性
  isolate   <patch名>  隔离冲突 patch 到 tmp/，准备修改同文件 patch
  restore   恢复被 isolate 移走的 patch 并全量验证
  help      显示本帮助

说明:
  - 所有操作自动限定在 upstream/OONF 目录，从任意目录运行均安全
  - 每个 patch 末尾包含 checksum，防止直接编辑
  - 新建补丁流程: apply → 改 upstream 源码 → create → verify
  - 修改补丁流程: apply → 改 upstream 源码 → create --force --name <已有补丁>
  - 同文件冲突流程: isolate <目标patch> → 改源码 → create --force → restore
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
        create)  cmd_create "$@" ;;
        verify)  cmd_verify "$@" ;;
        isolate) cmd_isolate "$@" ;;
        restore) cmd_restore "$@" ;;
        -h|--help|help) cmd_help ;;
        *) err "未知子命令: $cmd"; echo ""; cmd_help; exit 1 ;;
    esac
}

main "${@:-help}"
