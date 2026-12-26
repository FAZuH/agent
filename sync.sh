#!/usr/bin/env bash
# agent — global symlink deploy. Repo items become symlinks into the XDG data
# clone; real files in the config dir stay machine-private.
set -euo pipefail
shopt -s extglob   # configs/tags.conf patterns may use @(), !(), etc.

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GLOBAL_CFG="$HOME/.config/opencode"
XDG_DATA="$(realpath -m "${XDG_DATA_HOME:-$HOME/.local/share}/fazuh-agent")"
CLONE="$XDG_DATA/config"
CLONE_POINTER="$XDG_DATA/.clone-path"
DATA_BIN="$XDG_DATA/bin"
BACKUP_BASE="$XDG_DATA/backups"
TAGS_CONF="$REPO/configs/tags.conf"
BIN_DIR="$(realpath -m "${AGENT_BIN_DIR:-$HOME/.local/bin}")"
SERVICES_HELPER="$REPO/scripts/sync-services.py"
SYNC_CONF="${XDG_CONFIG_HOME:-$HOME/.config}/fazuh-agent/sync.conf"
SYNC_CONF_KEYS=(mcp papercuts_url papercuts_token_file board_url board_token_file)
# The Agent Board plugin reads this path, whatever XDG_CONFIG_HOME says.
BOARD_CFG="$HOME/.config/agent-board/plugin.json"
# Literal ~: it goes into config files, and their readers expand it.
PAPERCUTS_TOKEN_DEFAULT='~/.config/fazuh-agent/secrets/mcp/papercuts_token'
BOARD_TOKEN_DEFAULT='~/.config/agent-board/token'
REPO_POINTER=".agent-repo"
TOPS=(skills agents plugins commands instructions lib)
# The repo pointer records the main worktree, resolved through git's common
# dir: a linked worktree can be deleted under it.
COMMON_DIR="$(git -C "$REPO" rev-parse --path-format=absolute --git-common-dir 2>/dev/null || true)"
MAIN_ROOT="$REPO"
if [[ -n "$COMMON_DIR" && "$COMMON_DIR" != "$REPO/.git" ]]; then
  MAIN_ROOT="$(dirname "$COMMON_DIR")"
fi
# Rune plugins link from the same deployed clone as config items, so Rune runs
# the deployed ref, not whatever a worktree has checked out.
RUNE_SRC="$CLONE/plugins-rune"
RUNE_DST="$(realpath -m "${XDG_DATA_HOME:-$HOME/.local/share}/rune-opencode/plugins")"

DRY=0
FORCE=0
NO_MCP=0
declare -A SVC=()
COMMAND=""
REF_ARG=""
TAGS_SEL=()
TAGS_EXCL=()
TAG_NAME=()
TAG_PATS=()
TOP_LIST=("${TOPS[@]}")

PLAN_ACTION=()
PLAN_ITEM=()
PLAN_DETAIL=()
PLAN_KIND=()
PLAN_TGT=()
PLAN_SRC=()
COLLISIONS=()
SVC_FAILED=()
BASE_PLANNED=0
BACKUP_DIR=""
BACKUP_DEST=""
PREVIEW_DIR=""

cleanup_preview() {
  [[ -n "$PREVIEW_DIR" && -d "$PREVIEW_DIR" ]] && rm -rf "$PREVIEW_DIR"
  return 0
}
trap cleanup_preview EXIT

# ── output helpers (colors on TTY only, respect NO_COLOR) ────────────────────
if [[ -t 1 && -z "${NO_COLOR:-}" ]]; then
  B=$'\e[1m' DIM=$'\e[2m' GRN=$'\e[32m' YLW=$'\e[33m' RED=$'\e[31m' R=$'\e[0m'
else
  B="" DIM="" GRN="" YLW="" RED="" R=""
fi
step()  { printf '\n%s==>%s %s\n' "$B" "$R" "$1"; }
ok()    { printf '  %s✔%s %s\n' "$GRN" "$R" "$1"; }
info()  { printf '  %s·%s %s\n' "$DIM" "$R" "$1"; }
warn()  { printf '  %s!%s %s\n' "$YLW" "$R" "$1"; }
would() { printf '  %s~%s %s\n' "$YLW" "$R" "$1"; }
die()   { printf '%s✗ error:%s %s\n' "$RED" "$R" "$1" >&2; exit 1; }
plan_row() { printf '  %-10s %-36s %s\n' "$1" "$2" "$3"; }

usage() {
  cat <<EOF
${B}agent — sync${R}
Deploy repo items into the global OpenCode config as symlinks into a local
clone. Real files in the config dir stay machine-private.

${B}Usage:${R}
  sync.sh deploy [-n|--dry-run] [-f|--force] [--no-mcp] [-t TAGS] [-x TAGS] [ref]   (default ref: deploy)
  sync.sh setup
  sync.sh list   [-t TAGS] [-x TAGS]
  sync.sh diff   [-t TAGS] [-x TAGS] [ref]
  sync.sh remove [-n|--dry-run] [-f|--force] [-t TAGS] [-x TAGS]
  sync.sh -h|--help

${B}Args:${R}
  ref    git ref in the working checkout to deploy (default: deploy)

${B}Options:${R}
  -n, --dry-run   print the planned table, write nothing
  -f, --force     replace differing real entries, private symlinks, and
                  differing service config
  --no-mcp        deploy: leave opencode.json alone and ask no setup questions
  -t, --tags      select items tagged TAGS in $TAGS_CONF —
                  0 to N tags, comma-separated or repeated -t; no -t means all;
                  "all" is reserved and selects everything
  -x, --exclude-tags  drop items tagged TAGS in $TAGS_CONF, same syntax as -t;
                  an exclusion wins over -t
  -h, --help      this help

  deploy also makes sure the global OpenCode config has the papercuts MCP
  server, and writes the Agent Board address when one is set. setup asks for
  the addresses and saves them in $SYNC_CONF. The first deploy at a terminal
  runs setup. mcp=off in that file is a permanent --no-mcp. list, diff and
  remove do not touch this config.

  Rune Luau plugins in plugins-rune/<name>/ deploy with this same command:
  symlinks into the deployed clone land in $RUNE_DST (Rune reads
  rune-opencode on Linux, not opencode-rune). -f backs up a real plugin dir
  before linking.
EOF
}

# ── tags (configs/tags.conf) ────────────────────────────────────────────────
trim() { # <string> — strip leading/trailing whitespace
  local s="$1"
  s="${s#"${s%%[![:space:]]*}"}"
  s="${s%"${s##*[![:space:]]}"}"
  printf '%s' "$s"
}

add_tag_values() { # <array-name> <comma-list> — accumulate one tag option
  local -n acc="$1"
  local csv="$2" IFS=',' t
  for t in $csv; do
    t="$(trim "$t")"
    [[ -z "$t" ]] && continue
    acc+=("$t")
  done
}

add_tags() { # <comma-list> — accumulate -t/--tags selections
  add_tag_values TAGS_SEL "$1"
}

add_exclude_tags() { # <comma-list> — accumulate -x/--exclude-tags selections
  add_tag_values TAGS_EXCL "$1"
}

# Format: one tag per line, tag=pattern,pattern,... Patterns match item paths
# (skills/<cat>/<name>, agents/<cat>/<name>.md, plugins/<name>,
# commands/<path>.md, lib/<name>, scripts/<name>) and may be shell globs.
load_tags_conf() {
  [[ -f "$TAGS_CONF" ]] || return 0
  local line name pats p cleaned
  declare -a parts=()
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%%#*}"
    line="$(trim "$line")"
    [[ -z "$line" ]] && continue
    [[ "$line" == *=* ]] || die "$TAGS_CONF: expected 'tag=pattern,pattern' — got: $line"
    name="$(trim "${line%%=*}")"
    [[ "$name" =~ ^[A-Za-z0-9_-]+$ ]] || die "$TAGS_CONF: bad tag name: '$name'"
    [[ "$name" != "all" ]] || die "$TAGS_CONF: tag 'all' is reserved"
    cleaned=""
    IFS=',' read -ra parts <<<"${line#*=}"
    for p in "${parts[@]}"; do
      p="$(trim "$p")"
      [[ -z "$p" ]] && continue
      cleaned="${cleaned:+$cleaned,}$p"
    done
    [[ -n "$cleaned" ]] || die "$TAGS_CONF: tag '$name' has no patterns"
    TAG_NAME+=("$name")
    TAG_PATS+=("$cleaned")
  done < "$TAGS_CONF"
}

known_tags() {
  local i out=""
  for i in "${!TAG_NAME[@]}"; do
    [[ ",$out," == *",${TAG_NAME[i]},"* ]] || out="${out:+$out, }${TAG_NAME[i]}"
  done
  printf '%s' "${out:+$out, }"
}

validate_tags() { # <array-name> — every selected tag must exist in configs/tags.conf
  local -n sel="$1"
  local t i found
  for t in "${sel[@]}"; do
    [[ "$t" == "all" ]] && continue
    if [[ ${#TAG_NAME[@]} -eq 0 ]]; then
      die "unknown tag: $t — no tags defined in $TAGS_CONF"
    fi
    found=0
    for i in "${!TAG_NAME[@]}"; do
      [[ "${TAG_NAME[i]}" == "$t" ]] && found=1
    done
    if [[ $found -eq 0 ]]; then
      die "unknown tag: $t (defined in $TAGS_CONF: $(known_tags)or 'all')"
    fi
  done
}

item_tags() { # <src> — prints comma-joined tags matching this item
  local i pats p t out=""
  for i in "${!TAG_NAME[@]}"; do
    IFS=',' read -ra pats <<<"${TAG_PATS[i]}"
    for p in "${pats[@]}"; do
      [[ "$1" == $p ]] || continue
      t="${TAG_NAME[i]}"
      [[ ",$out," == *",$t,"* ]] || out="${out:+$out,}$t"
    done
  done
  printf '%s' "$out"
}

item_selected() { # <src> — true when the item passes the tag filter
  local t it
  it="$(item_tags "$1")"
  for t in "${TAGS_EXCL[@]}"; do
    [[ "$t" == "all" ]] && return 1
    [[ ",$it," == *",$t,"* ]] && return 1
  done
  [[ ${#TAGS_SEL[@]} -eq 0 ]] && return 0
  for t in "${TAGS_SEL[@]}"; do [[ "$t" == "all" ]] && return 0; done
  [[ -n "$it" ]] || return 1
  for t in "${TAGS_SEL[@]}"; do
    [[ ",$it," == *",$t,"* ]] && return 0
  done
  return 1
}

# Warn about tag patterns that match no repo item.
warn_unused_patterns() {
  local all_srcs=() src i pats p found
  while IFS='|' read -r src rel; do all_srcs+=("$src"); done < <(enumerate_items "$REPO")
  while IFS= read -r src; do all_srcs+=("$src"); done < <(enumerate_bin "$REPO")
  for i in "${!TAG_NAME[@]}"; do
    IFS=',' read -ra pats <<<"${TAG_PATS[i]}"
    for p in "${pats[@]}"; do
      found=0
      for src in "${all_srcs[@]}"; do
        [[ "$src" == $p ]] && { found=1; break; }
      done
      [[ $found -eq 1 ]] || warn "tag pattern matches nothing: ${TAG_NAME[i]}=$p"
    done
  done
}

# ── arg parsing ──────────────────────────────────────────────────────────────
while [[ $# -gt 0 ]]; do
  case "$1" in
    -f|--force) FORCE=1; shift ;;
    -n|--dry-run) DRY=1; shift ;;
    --no-mcp) NO_MCP=1; shift ;;
    -h|--help) usage; exit 0 ;;
    -t|--tags)
      [[ $# -ge 2 ]] || die "option $1 needs a value"
      add_tags "$2"; shift 2 ;;
    --tags=*) add_tags "${1#--tags=}"; shift ;;
    -x|--exclude-tags)
      [[ $# -ge 2 ]] || die "option $1 needs a value"
      add_exclude_tags "$2"; shift 2 ;;
    --exclude-tags=*) add_exclude_tags "${1#--exclude-tags=}"; shift ;;
    --*) usage; echo; die "unknown option: $1" ;;
    *)
      if [[ -z "$COMMAND" ]]; then
        COMMAND="$1"
      elif [[ -z "$REF_ARG" ]]; then
        REF_ARG="$1"
      else
        die "unexpected argument: $1"
      fi
      shift ;;
  esac
done

case "$COMMAND" in
  "") usage; echo; die "a command is required (deploy, setup, list, diff, remove)" ;;
  deploy|setup|list|diff|remove) ;;
  *) die "unknown command: $COMMAND (expected deploy, setup, list, diff, remove)" ;;
esac
if [[ "$COMMAND" == "list" || "$COMMAND" == "remove" || "$COMMAND" == "setup" ]] && [[ -n "$REF_ARG" ]]; then
  die "$COMMAND takes no ref"
fi
REF="${REF_ARG:-deploy}"

case "$REPO" in
  "$CLONE"|"$CLONE"/*) die "refusing to run from inside the deploy clone ($CLONE) — run from the working checkout" ;;
esac

# ── item enumeration (flatten categories for skills/agents) ─────────────────
# Prints "src|rel" for every item; callers apply the tag filter.
enumerate_items() { # <base>
  local base="$1" top cat child name
  emit_item() { printf '%s|%s\n' "$1" "$2"; }
  for top in "${TOP_LIST[@]}"; do
    case "$top" in
      skills)
        for cat in "$base/skills"/*; do
          [[ -d "$cat" ]] || continue
          for child in "$cat"/*; do
            [[ -d "$child" ]] || continue
            has_tracked_content "$base" "skills/$(basename "$cat")/$(basename "$child")" || continue
            emit_item "skills/$(basename "$cat")/$(basename "$child")" "skills/$(basename "$child")"
          done
        done ;;
      agents)
        for cat in "$base/agents"/*; do
          [[ -d "$cat" ]] || continue
          for child in "$cat"/*.md; do
            [[ -f "$child" ]] || continue
            emit_item "agents/$(basename "$cat")/$(basename "$child")" "agents/$(basename "$child")"
          done
        done ;;
      plugins)
        for child in "$base/plugins"/*; do
          name="$(basename "$child")"
          [[ "$name" == "node_modules" || "$name" == "package.json" || "$name" == "bun.lock" ]] && continue
          [[ -e "$child" ]] || continue
          has_tracked_content "$base" "plugins/$name" || continue
          emit_item "plugins/$name" "plugins/$name"
        done ;;
      lib)
        for child in "$base/lib"/*; do
          [[ -d "$child" ]] || continue
          name="$(basename "$child")"
          has_tracked_content "$base" "lib/$name" || continue
          emit_item "lib/$name" "lib/$name"
        done ;;
      commands)
        [[ -d "$base/commands" ]] || continue
        while IFS= read -r -d '' child; do
          name="${child#"$base/commands/"}"
          emit_item "commands/$name" "commands/$name"
        done < <(find "$base/commands" -type f -name '*.md' -print0 | sort -z) ;;
      instructions)
        for child in "$base/instructions"/*.md; do
          [[ -f "$child" ]] || continue
          name="$(basename "$child")"
          emit_item "instructions/$name" "instructions/$name"
        done ;;
    esac
  done
}

bin_source_dirs() { # the checkout-relative dirs that deploy executables to ~/.local/bin
  printf '%s\n' scripts .github/scripts
}

bin_present() { # <base> <name> - is this executable in any bin source dir?
  local base="$1" name="$2" dir
  while IFS= read -r dir; do
    [[ -x "$base/$dir/$name" ]] && return 0
  done < <(bin_source_dirs)
  return 1
}

enumerate_bin() { # <base> — prints checkout-relative executable script paths
  local base="$1" f dir
  while IFS= read -r dir; do
    [[ -d "$base/$dir" ]] || continue
    for f in "$base/$dir"/*; do
      [[ -f "$f" && -x "$f" ]] || continue
      printf '%s/%s\n' "$dir" "$(basename "$f")"
    done
  done < <(bin_source_dirs)
  return 0
}

# ── content hash: file, or dir as tree of (relpath+sha) pairs ───────────────
tree_sha() { # <path>
  python3 - "$1" <<'EOF'
import hashlib, os, sys
p = sys.argv[1]
h = hashlib.sha256()
if os.path.isfile(p):
    h.update(b"f")
    h.update(open(p, "rb").read())
else:
    h.update(b"d")
    rows = []
    for root, dirs, files in os.walk(p):
        dirs.sort(); files.sort()
        for f in files:
            fp = os.path.join(root, f)
            rows.append((os.path.relpath(fp, p), hashlib.sha256(open(fp, "rb").read()).hexdigest()))
    for rel, dh in sorted(rows):
        h.update(rel.encode()); h.update(dh.encode())
print(h.hexdigest())
EOF
}

# ── symlink ownership ────────────────────────────────────────────────────────
link_abs() { # <link> — print canonical target path
  local raw d
  raw="$(readlink "$1")" || return 1
  if [[ "$raw" == /* ]]; then
    printf '%s\n' "$(realpath -m "$raw")"
  else
    d="$(cd "$(dirname "$1")" && pwd)"
    printf '%s\n' "$(realpath -m "$d/$raw")"
  fi
}

is_managed_link() { # <path> — symlink into the config clone
  local a
  [[ -L "$1" ]] || return 1
  a="$(link_abs "$1")" || return 1
  [[ "$a" == "$CLONE/"* ]]
}

is_managed_bin_link() { # <path> — symlink into the data bin
  local a
  [[ -L "$1" ]] || return 1
  a="$(link_abs "$1")" || return 1
  [[ "$a" == "$DATA_BIN/"* ]]
}

is_managed_rune_link() { # <path> — symlink into a Rune plugin source (deployed clone, or a legacy checkout link)
  local a
  [[ -L "$1" ]] || return 1
  a="$(link_abs "$1")" || return 1
  [[ "$a" == "$CLONE/plugins-rune/"* || "$a" == "$MAIN_ROOT/plugins-rune/"* || "$a" == "$REPO/plugins-rune/"* ]]
}

# ── plan/backup/refresh ─────────────────────────────────────────────────────
add_plan() { # <action> <item> <detail> <kind> <target> <source>
  PLAN_ACTION+=("$1"); PLAN_ITEM+=("$2"); PLAN_DETAIL+=("$3")
  PLAN_KIND+=("$4"); PLAN_TGT+=("$5"); PLAN_SRC+=("$6")
}

planned_target() { # <path> — true when a plan row already covers this link path
  local t="$1" i
  for i in "${!PLAN_TGT[@]}"; do
    [[ "${PLAN_TGT[i]}" == "$t" ]] && return 0
  done
  return 1
}

has_tracked_content() { # <base> <rel> — false for leftover dirs holding only ignored files
  local first=""
  if git -C "$1" rev-parse --git-dir >/dev/null 2>&1; then
    IFS= read -r -d '' first < <(git -C "$1" ls-files -z -- "$2") || true
    [[ -n "$first" ]]
  else
    return 0
  fi
}

guard_prune() { # never prune on an empty planned set (empty/unreadable source)
  [[ $BASE_PLANNED -gt 0 ]] || die "planned set is empty for this ref — refusing to prune anything"
}

print_plan() {
  local i action
  local -A count=()
  local order=() summary=""
  printf '  %-10s %-36s %s\n' ACTION ITEM DETAIL
  for i in "${!PLAN_ACTION[@]}"; do
    action="${PLAN_ACTION[i]}"
    [[ -n "${count[$action]:-}" ]] || order+=("$action")
    count[$action]=$(( ${count[$action]:-0} + 1 ))
    plan_row "$action" "${PLAN_ITEM[i]}" "${PLAN_DETAIL[i]}"
  done
  for action in "${order[@]}"; do summary+="${summary:+, }${count[$action]} $action"; done
  info "plan: ${summary:-empty}"
}

# The script comes from this checkout and the content from the ref, so an old
# checkout deploys new content with old logic.
warn_stale_script() { # <base> <ref>
  [[ -f "$1/sync.sh" ]] || return 0
  cmp -s "$1/sync.sh" "$REPO/sync.sh" && return 0
  warn "this sync.sh differs from the one in ref '$2' — this checkout's logic will deploy that content"
}

backup_dest() { # <backup-rel> — sets BACKUP_DEST under this run's backup dir
  [[ -n "$BACKUP_DIR" ]] || BACKUP_DIR="$BACKUP_BASE/$(date '+%Y%m%d-%H%M%S-%N')"
  BACKUP_DEST="$BACKUP_DIR/$1"
  mkdir -p "$(dirname "$BACKUP_DEST")"
}

backup_entry() { # <backup-rel> <path>
  backup_dest "$1"
  mv "$2" "$BACKUP_DEST"
}

backup_copy() { # <backup-rel> <path> — keep the original of a file about to be edited
  [[ -f "$2" ]] || return 0
  backup_dest "$1"
  [[ -e "$BACKUP_DEST" ]] || cp -p "$2" "$BACKUP_DEST"
}

ensure_tar_backup() {
  local existing archive
  mkdir -p "$BACKUP_BASE"
  existing="$(find "$BACKUP_BASE" -maxdepth 1 -name 'opencode-*.tar.gz' -print -quit 2>/dev/null)"
  if [[ -n "$existing" ]]; then
    info "config backup already present: $existing"
    return 0
  fi
  if [[ ! -d "$HOME/.config/opencode" ]]; then
    warn "no config dir at $HOME/.config/opencode — skipping tar backup"
    return 0
  fi
  archive="$BACKUP_BASE/opencode-$(date '+%Y%m%d-%H%M%S-%N').tar.gz"
  tar -C "$HOME/.config" -czf "$archive" opencode || die "cannot create config backup: $archive"
  ok "config backup: $archive"
}

materialise_ref() { # <ref> — sets PREVIEW_DIR in the main shell
  local ref="$1"
  git -C "$REPO" rev-parse --verify --quiet "refs/heads/$ref" >/dev/null \
    || die "ref '$ref' not found in $REPO — create the promotion branch first"
  local preview_parent="${TMPDIR:-/tmp/opencode}"
  if ! mkdir -p "$preview_parent" 2>/dev/null; then
    preview_parent="/tmp"
  fi
  PREVIEW_DIR="$(mktemp -d "$preview_parent/sync-preview.XXXXXX")" \
    || die "cannot create preview temp dir under '$preview_parent'"
  git -C "$REPO" archive "$ref" | tar -x -C "$PREVIEW_DIR" || die "cannot materialise ref '$ref' for preview"
}

apply_plan() {
  local i kind tgt src name
  for i in "${!PLAN_ACTION[@]}"; do
    kind="${PLAN_KIND[i]}"
    tgt="${PLAN_TGT[i]}"; src="${PLAN_SRC[i]}"
    case "$kind" in
      link)
        mkdir -p "$(dirname "$tgt")"
        if [[ -e "$tgt" || -L "$tgt" ]]; then backup_entry "${PLAN_ITEM[i]}" "$tgt"; fi
        ln -s "$src" "$tgt"
        ok "linked ${PLAN_ITEM[i]}" ;;
      unlink)
        rm -f "$tgt"
        [[ "${PLAN_ITEM[i]}" == bin/* ]] && rm -f "$DATA_BIN/${PLAN_ITEM[i]#bin/}"
        ok "pruned ${PLAN_ITEM[i]}" ;;
      binlink)
        name="${PLAN_ITEM[i]##*/}"
        mkdir -p "$DATA_BIN" "$BIN_DIR"
        cp -p "$src" "$DATA_BIN/$name"
        chmod +x "$DATA_BIN/$name"
        if [[ -e "$tgt" || -L "$tgt" ]]; then backup_entry "${PLAN_ITEM[i]}" "$tgt"; fi
        ln -s "$DATA_BIN/$name" "$tgt"
        ok "linked ${PLAN_ITEM[i]}" ;;
      mcp)
        if write_papercuts_mcp; then ok "configured ${PLAN_ITEM[i]}"
        else SVC_FAILED+=("${PLAN_ITEM[i]}"); fi ;;
      board)
        if write_board; then ok "configured ${PLAN_ITEM[i]}"
        else SVC_FAILED+=("${PLAN_ITEM[i]}"); fi ;;
    esac
  done
  return 0
}

refresh_clone() { # <ref>
  local ref="$1"
  mkdir -p "$XDG_DATA"
  if [[ ! -d "$CLONE/.git" ]]; then
    [[ -e "$CLONE" ]] && die "clone path exists but is not a git checkout: $CLONE"
    git clone -q --no-checkout "$REPO" "$CLONE" || die "cannot clone $REPO into $CLONE"
  fi
  git -C "$CLONE" fetch -q --no-tags origin "+refs/heads/$ref:refs/remotes/origin/$ref" \
    || die "cannot fetch ref '$ref' from $REPO"
  git -C "$CLONE" checkout -q -B "$ref" "origin/$ref" || die "cannot check out ref '$ref' in $CLONE"
  git -C "$CLONE" reset -q --hard "origin/$ref"
  # A submodule dropped from the ref leaves its worktree behind: git cannot
  # remove a nested repo, so the old plugin would stay in the clone and keep
  # deploying. Remove registered submodules the new tree no longer tracks.
  local key name path wt
  while IFS= read -r key; do
    [[ -n "$key" ]] || continue
    name="${key#submodule.}"
    name="${name%.url}"
    path="$(git -C "$CLONE" config --get "submodule.$name.path" || true)"
    if [[ -z "$path" ]]; then
      wt="$(git -C "$CLONE" config --file "$CLONE/.git/modules/$name/config" --get core.worktree 2>/dev/null || true)"
      if [[ -n "$wt" ]]; then
        path="$(realpath -m "$CLONE/.git/modules/$name/$wt")"
        path="${path#"$CLONE"/}"
      fi
    fi
    [[ -n "$path" ]] || path="$name"
    if [[ "$(git -C "$CLONE" ls-tree HEAD -- "$path" | awk '{print $1}')" != "160000" ]]; then
      rm -rf "${CLONE:?}/$path"
      git -C "$CLONE" config --remove-section "submodule.$name" 2>/dev/null || true
      rm -rf "${CLONE:?}/.git/modules/$name"
    fi
  done < <(git -C "$CLONE" config --file "$CLONE/.git/config" --get-regexp '^submodule\..*\.url$' 2>/dev/null | awk '{print $1}' || true)
  if [[ -f "$CLONE/.gitmodules" ]]; then
    git -C "$CLONE" submodule update --init --recursive --quiet \
      || die "cannot initialize submodules in $CLONE"
  fi
}

bun_install() {
  [[ -f "$CLONE/plugins/package.json" ]] || return 0
  if ! command -v bun >/dev/null 2>&1; then
    die "bun not found — required to install plugin dependencies in $CLONE/plugins"
  fi
  step "Plugin dependencies"
  ( cd "$CLONE/plugins" && bun install --frozen-lockfile ) \
    || die "bun install --frozen-lockfile failed in $CLONE/plugins"
  return 0
}

write_pointers() {
  printf '%s\n' "$CLONE" > "$CLONE_POINTER"
  mkdir -p "$GLOBAL_CFG"
  printf '%s\n' "$MAIN_ROOT" > "$GLOBAL_CFG/$REPO_POINTER"
}

plugin_id() { # <dir> — id from plugin.toml, empty when absent
  sed -n 's/^[[:space:]]*id[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "$1/plugin.toml" 2>/dev/null | head -n 1
}

rune_scan_id() { # <scan-dir> <name> — id in the scanned tree, else the deployed copy
  local id
  id="$(plugin_id "$1/$2")"
  if [[ -z "$id" && -z "$(ls -A "$1/$2" 2>/dev/null)" ]]; then
    # An uninitialised submodule is an empty dir; the clone still has its id.
    id="$(plugin_id "$RUNE_SRC/$2")"
  fi
  printf '%s' "$id"
}

# Rune plugins link from the deployed clone (RUNE_SRC), the same source as
# config items, so Rune runs deployed content. <base> decides which plugins
# exist: the preview tree in a dry run, the clone on a real deploy. Link
# targets always stay in the clone.
plan_rune() { # <base>
  local base="$1" scan="$1/plugins-rune" dir name id src tgt a act detail
  [[ -d "$scan" ]] || return 0
  for dir in "$scan"/*; do
    [[ -d "$dir" ]] || continue
    name="$(basename "$dir")"
    id="$(rune_scan_id "$scan" "$name")"
    if [[ -z "$id" ]]; then
      if [[ -f "$dir/plugin.toml" ]]; then warn "$name: no id in plugin.toml"; fi
      continue
    fi
    if ! item_selected "rune/$id"; then
      add_plan skip "rune/$id" "tag filter" "" "" ""
      continue
    fi
    src="$(realpath -m "$RUNE_SRC/$name")"
    tgt="$RUNE_DST/$id"
    if [[ -L "$tgt" ]]; then
      a="$(link_abs "$tgt" || true)"
      if [[ "$a" == "$src" ]]; then
        add_plan keep "rune/$id" "already linked" "" "" ""
        continue
      fi
      if is_managed_rune_link "$tgt"; then detail="managed link points elsewhere: $a"
      else detail="private symlink: $a"; fi
      act=replace
    elif [[ -e "$tgt" ]]; then
      if [[ "$(tree_sha "$tgt")" == "$(tree_sha "$src")" ]]; then
        act=replace; detail="identical real plugin dir"
      else
        act=collision; detail="real plugin dir differs"
      fi
    else
      act=create; detail="-> $src"
    fi
    if [[ "$act" == "collision" && $FORCE -eq 0 ]]; then
      add_plan collision "rune/$id" "$detail" "" "" ""
      COLLISIONS+=("rune/$id")
      continue
    fi
    [[ "$act" == "collision" && $FORCE -eq 1 ]] && detail="$detail (forced)"
    add_plan "$act" "rune/$id" "$detail" link "$tgt" "$src"
  done
  return 0
}

plan_prune_rune() { # <base>
  local base="$1" scan="$1/plugins-rune" child dir name id deployed=" " incomplete=0
  guard_prune
  [[ -d "$RUNE_DST" ]] || return 0
  # No clone yet: nothing has been deployed, so leave existing links alone. A
  # clone without plugins-rune is authoritative: the ref ships no Rune plugins,
  # so every managed link is stale and must be pruned.
  [[ -d "$CLONE" ]] || return 0
  if [[ -d "$scan" ]]; then
    for dir in "$scan"/*; do
      [[ -d "$dir" ]] || continue
      name="$(basename "$dir")"
      id="$(rune_scan_id "$scan" "$name")"
      if [[ -z "$id" ]]; then
        # An empty dir without a deployed copy hides an id: pruning could
        # delete its live link. Anything else is a stale leftover (deleted
        # plugin keeping ignored files) and must not block prune.
        [[ -z "$(ls -A "$dir")" ]] && incomplete=1
        continue
      fi
      deployed="${deployed}${id} "
    done
  fi
  # A plugin dir without plugin.toml (uninitialised submodule) hides its id:
  # pruning could delete its live link, so skip rune pruning this run.
  if [[ $incomplete -eq 1 ]]; then
    warn "rune source has a plugin dir without plugin.toml — skipping rune prune"
    return 0
  fi
  for child in "$RUNE_DST"/*; do
    [[ -L "$child" ]] || continue
    is_managed_rune_link "$child" || continue
    planned_target "$child" && continue
    id="$(basename "$child")"
    [[ "$deployed" == *" $id "* ]] && continue
    item_selected "rune/$id" || continue
    add_plan prune "rune/$id" "not in deployed ref" unlink "$child" ""
  done
  return 0
}

# ── service config (sync.conf, papercuts MCP, Agent Board) ──────────────────
# Addresses are machine-private: they live in sync.conf, never in this repo.
# Token files are referenced by path and never read here.
tool_path() { # <name> <fallback> — PATH, then where the installers put it
  command -v "$1" 2>/dev/null && return 0
  [[ -x "$2" ]] && printf '%s\n' "$2"
}

is_url() { [[ -z "$1" || "$1" =~ ^https?://[^[:space:]]+$ ]]; }
is_token_path() { [[ -z "$1" || "$1" == /* || "$1" == '~/'* ]]; }

load_sync_conf() { # [repair] — `repair` drops a bad value so setup can replace it
  SVC=()
  [[ -f "$SYNC_CONF" ]] || return 0
  local line key n=0
  while IFS= read -r line || [[ -n "$line" ]]; do
    n=$((n+1))
    line="$(trim "$line")"
    [[ -z "$line" || "$line" == \#* ]] && continue
    # Line number only: the line may hold a pasted secret.
    [[ "$line" == *=* ]] || die "$SYNC_CONF line $n: expected key=value"
    key="$(trim "${line%%=*}")"
    if [[ " ${SYNC_CONF_KEYS[*]} " != *" $key "* ]]; then
      warn "$SYNC_CONF line $n: unknown key ignored"
      continue
    fi
    SVC[$key]="$(trim "${line#*=}")"
  done < "$SYNC_CONF"
  case "${SVC[mcp]:-on}" in
    on|off) ;;
    *) die "$SYNC_CONF: mcp must be on or off" ;;
  esac
  local spec want
  for spec in papercuts_url:is_url board_url:is_url \
      papercuts_token_file:is_token_path board_token_file:is_token_path; do
    key="${spec%:*}"
    "${spec#*:}" "${SVC[$key]:-}" && continue
    want="an http(s) URL"
    [[ "$key" != *_token_file ]] || want="the path of the token file (/... or ~/...), not the token"
    # The value is never printed: it may be a token pasted into the wrong line.
    [[ "${1:-}" == repair ]] || die "$SYNC_CONF: $key must be $want — fix it or run ./sync.sh setup"
    warn "$SYNC_CONF: $key must be $want — ignored"
    unset "SVC[$key]"
  done
}

save_sync_conf() {
  local key
  # Explicit die: callers test run_setup, which turns set -e off in here.
  mkdir -p "$(dirname "$SYNC_CONF")" || die "cannot create the folder for $SYNC_CONF"
  # Written in place, so a symlinked sync.conf stays a symlink.
  ( umask 077
    {
      printf '# sync.sh service settings, machine-private. See configs/sync.conf.example.\n'
      for key in "${SYNC_CONF_KEYS[@]}"; do printf '%s=%s\n' "$key" "${SVC[$key]:-}"; done
    } > "$SYNC_CONF"
  ) || die "cannot write $SYNC_CONF"
  chmod 600 "$SYNC_CONF" || die "cannot set the mode of $SYNC_CONF"
}

ask() { # <key> <label> <default> <meaning-of-blank> — non-zero on end of input
  local key="$1" current="${SVC[$1]-$3}" answer
  read -r -p "  $2 [${current:-$4}]: " answer || { echo; return 1; }
  answer="$(trim "$answer")"
  case "$answer" in
    "") SVC[$key]="$current" ;;
    -) SVC[$key]="" ;;
    *) SVC[$key]="$answer" ;;
  esac
}

ask_checked() { # <check> <complaint> <ask args...> — re-asks until the value passes
  local check="$1" complaint="$2" before
  shift 2
  before="${SVC[$1]-$3}"
  # A current value that fails the check cannot be offered, or Enter would loop.
  "$check" "$before" || before=""
  while true; do
    SVC[$1]="$before"
    ask "$@" || return 1
    "$check" "${SVC[$1]}" && return 0
    warn "$complaint"
  done
}

ask_url() { ask_checked is_url "enter an http:// or https:// URL, or - to leave it blank" "$@"; }
ask_token() { ask_checked is_token_path "enter the path of the token file (/... or ~/...), not the token" "$@"; }

check_token_file() { # <path>
  local path="$1" file mode
  [[ -n "$path" ]] || return 0
  file="${path/#\~\//$HOME/}"
  if [[ ! -f "$file" ]]; then
    warn "no token file yet — put the token in $path (mode 600)"
    return 0
  fi
  mode="$(stat -c %a "$file")"
  [[ "$mode" == ?00 ]] || warn "other users can read $path (mode $mode) — run chmod 600"
}

ask_token_for() { # <url-key> <token-key> <label> <url-before> <current-url> <current-token> <default> <blank>
  local default="$7" blank="$8"
  # A blank saved without an address was never asked, so it is not an answer.
  [[ -n "$4" || -n "${SVC[$2]:-}" ]] || unset "SVC[$2]"
  # For the address already in use, never push a new token file: blank keeps the
  # auth it has, which may be a literal header this script cannot name.
  if [[ -n "$5" && "${SVC[$1]%/}" == "${5%/}" ]]; then
    default="$6"
    blank="keep the current one"
  fi
  ask_token "$2" "$3" "$default" "$blank" || return 1
  check_token_file "${SVC[$2]}"
}

run_setup() { # asks for the settings and saves them; non-zero when cancelled
  local url="" token="" have="" board_url="" board_token="" had blank
  # Current config values are the defaults, so Enter keeps what already works.
  if [[ -f "$SERVICES_HELPER" ]]; then
    { read -r url; read -r token; read -r have; } < <(python3 "$SERVICES_HELPER" mcp-get "$GLOBAL_CFG" papercuts 2>/dev/null) || true
    { read -r board_url; read -r board_token; } < <(python3 "$SERVICES_HELPER" board-get "$BOARD_CFG" 2>/dev/null) || true
  fi
  info "Enter keeps the value in [brackets], - clears it"
  blank="blank: run it on this machine"
  [[ -z "$have" ]] || blank="blank: keep the current entry"
  had="${SVC[papercuts_url]:-}"
  ask_url papercuts_url "Papercuts server URL" "$url" "$blank" || return 1
  if [[ -n "${SVC[papercuts_url]}" ]]; then
    ask_token_for papercuts_url papercuts_token_file "Papercuts token file" \
      "$had" "$url" "$token" "${token:-$PAPERCUTS_TOKEN_DEFAULT}" "no token" || return 1
  fi
  had="${SVC[board_url]:-}"
  ask_url board_url "Agent Board URL" "$board_url" "blank: not managed" || return 1
  if [[ -n "${SVC[board_url]}" ]]; then
    ask_token_for board_url board_token_file "Agent Board token file" \
      "$had" "$board_url" "$board_token" "${board_token:-$BOARD_TOKEN_DEFAULT}" "plugin default" || return 1
  fi
  SVC[mcp]="${SVC[mcp]:-on}"
  save_sync_conf
  ok "saved $SYNC_CONF"
}

first_run_setup() {
  [[ $DRY -eq 0 && $NO_MCP -eq 0 && ! -e "$SYNC_CONF" ]] || return 0
  item_selected mcp/papercuts || item_selected board/plugin.json || return 0
  if [[ ! -t 0 || ! -t 1 ]]; then
    info "no $SYNC_CONF and no terminal — using defaults; ./sync.sh setup sets server addresses"
    return 0
  fi
  step "First run: service settings"
  if ! run_setup; then
    SVC=()
    warn "setup cancelled — using defaults, the next deploy asks again"
  fi
}

plan_papercuts_mcp() {
  local item=mcp/papercuts url="${SVC[papercuts_url]:-}" action detail
  if [[ $NO_MCP -eq 1 ]]; then add_plan skip "$item" "--no-mcp" "" "" ""; return 0; fi
  if [[ "${SVC[mcp]:-on}" == off ]]; then add_plan skip "$item" "mcp=off in sync.conf" "" "" ""; return 0; fi
  if ! item_selected "$item"; then add_plan skip "$item" "tag filter" "" "" ""; return 0; fi
  if ! tool_path opencode "$HOME/.opencode/bin/opencode" >/dev/null; then
    add_plan skip "$item" "opencode not found" "" "" ""
    return 0
  fi
  if ! IFS=$'\t' read -r action detail < <(python3 "$SERVICES_HELPER" mcp-status \
      "$GLOBAL_CFG" papercuts "$url" "${SVC[papercuts_token_file]:-}"); then
    add_plan skip "$item" "cannot read the OpenCode config" "" "" ""
    return 0
  fi
  if [[ "$action" == create && -z "$url" ]] && ! tool_path papercuts "$HOME/.cargo/bin/papercuts" >/dev/null; then
    add_plan skip "$item" "papercuts not installed and no papercuts_url" "" "" ""
    return 0
  fi
  plan_service "$item" "$action" "$detail" mcp
}

plan_board() {
  local item=board/plugin.json url="${SVC[board_url]:-}" action detail
  [[ -n "$url" ]] || return 0
  if ! item_selected "$item"; then add_plan skip "$item" "tag filter" "" "" ""; return 0; fi
  if ! IFS=$'\t' read -r action detail < <(python3 "$SERVICES_HELPER" board-status \
      "$BOARD_CFG" "$url" "${SVC[board_token_file]:-}"); then
    add_plan skip "$item" "cannot read $BOARD_CFG" "" "" ""
    return 0
  fi
  plan_service "$item" "$action" "$detail" board
}

plan_service() { # <item> <create|keep|differs|blocked> <detail> <kind>
  case "$2" in
    create) add_plan create "$1" "$3" "$4" "" "" ;;
    keep) add_plan keep "$1" "$3" "" "" "" ;;
    differs)
      if [[ $FORCE -eq 1 ]]; then
        add_plan replace "$1" "$3 (forced)" "$4" "" ""
      else
        add_plan collision "$1" "$3" "" "" ""
        COLLISIONS+=("$1")
      fi ;;
    *) add_plan skip "$1" "$3" "" "" "" ;;
  esac
}

plan_services() {
  if [[ ! -f "$SERVICES_HELPER" ]]; then
    warn "missing $SERVICES_HELPER — skipping service config"
    return 0
  fi
  plan_papercuts_mcp
  plan_board
}

write_papercuts_mcp() {
  local url="${SVC[papercuts_url]:-}" token="${SVC[papercuts_token_file]:-}" opencode file
  local args=(mcp add papercuts --global)
  opencode="$(tool_path opencode "$HOME/.opencode/bin/opencode")"
  if [[ -n "$url" ]]; then
    args+=(--url "$url")
    # OpenCode reads the file itself, so the token never reaches argv or config.
    [[ -z "$token" ]] || args+=(--header "Authorization=Bearer {file:$token}")
  else
    # Absolute path: a desktop session may not have ~/.cargo/bin on PATH.
    args+=(-- "$(tool_path papercuts "$HOME/.cargo/bin/papercuts")" mcp)
  fi
  for file in opencode.json opencode.jsonc; do
    backup_copy "config/$file" "$GLOBAL_CFG/$file" || return 1
  done
  # Point the CLI at the same config dir the links go to.
  XDG_CONFIG_HOME="$(dirname "$GLOBAL_CFG")" env -u OPENCODE_CONFIG_DIR -u OPENCODE_CONFIG \
    "$opencode" "${args[@]}" </dev/null >/dev/null
}

write_board() {
  backup_copy "config/agent-board-plugin.json" "$BOARD_CFG" || return 1
  python3 "$SERVICES_HELPER" board-write "$BOARD_CFG" "${SVC[board_url]}" "${SVC[board_token_file]:-}"
}

die_on_collisions() {
  [[ ${#COLLISIONS[@]} -eq 0 ]] \
    || die "collision at ${#COLLISIONS[@]} entry/entries: ${COLLISIONS[*]} — move them aside or pass --force"
}

# ── actions ──────────────────────────────────────────────────────────────────
cfg_children() { # <top> — NUL-separated entries to inspect; commands nest in folders
  local child
  if [[ "$1" == commands ]]; then
    find "$GLOBAL_CFG/$1/" -mindepth 1 \( -type l -o -type f \) -print0 | sort -z
    return 0
  fi
  for child in "$GLOBAL_CFG/$1"/*; do
    if [[ -e "$child" || -L "$child" ]]; then printf '%s\0' "$child"; fi
  done
}

plan_prune_cfg() { # <base>
  # `src` is the path in the clone (skills/<category>/<name>), `dst` the link's
  # path in the config dir (skills/<name>). Compare links by dst, tags by src.
  local base="$1" top child a src dst expected
  guard_prune
  expected="$(enumerate_items "$base")"
  for top in "${TOP_LIST[@]}"; do
    [[ -d "$GLOBAL_CFG/$top" ]] || continue
    [[ -d "$base/$top" ]] || continue
    while IFS= read -r -d '' child; do
      [[ -L "$child" ]] || continue
      a="$(link_abs "$child" || true)"
      [[ "$a" == "$CLONE/"* ]] || continue
      src="${a#"$CLONE"/}"
      dst="${child#"$GLOBAL_CFG/"}"
      planned_target "$child" && continue
      item_selected "$src" || continue
      # The ref still ships this exact link, so the plan above lost it. Stop
      # rather than unlink something that should stay.
      if grep -qxF -- "$src|$dst" <<<"$expected"; then
        die "refusing to prune $dst: the ref still has $src — this is a bug in sync.sh"
      fi
      add_plan prune "$dst" "not in deployed ref" unlink "$child" ""
    done < <(cfg_children "$top")
  done
  return 0
}

plan_prune_bin() { # <base>
  local base="$1" child a name
  guard_prune
  [[ -d "$BIN_DIR" ]] || return 0
  [[ -d "$base/scripts" || -d "$base/.github/scripts" ]] || return 0
  for child in "$BIN_DIR"/*; do
    [[ -L "$child" ]] || continue
    a="$(link_abs "$child" || true)"
    [[ "$a" == "$DATA_BIN/"* ]] || continue
    name="$(basename "$child")"
    bin_present "$base" "$name" && continue
    planned_target "$child" && continue
    item_selected "scripts/$name" || continue
    add_plan binprune "bin/$name" "not in deployed ref" unlink "$child" ""
  done
  return 0
}

plan_config() { # <base>
  local base="$1" src rel srcpath tgt a act detail
  while IFS='|' read -r src rel; do
    [[ -n "$src" ]] || continue
    if ! item_selected "$src"; then
      add_plan skip "$rel" "tag filter" "" "" ""
      continue
    fi
    srcpath="$base/$src"
    if [[ ! -e "$srcpath" ]]; then
      add_plan skip "$rel" "no source in checkout" "" "" ""
      continue
    fi
    BASE_PLANNED=$((BASE_PLANNED+1))
    tgt="$GLOBAL_CFG/$rel"
    if [[ -L "$tgt" ]]; then
      a="$(link_abs "$tgt" || true)"
      if [[ "$a" == "$CLONE/$src" ]]; then
        add_plan keep "$rel" "already linked" "" "$tgt" ""
        continue
      fi
      if [[ "$a" == "$CLONE/"* ]]; then detail="managed link points elsewhere: $a"
      else detail="private symlink: $a"; fi
      act=replace
    elif [[ -e "$tgt" ]]; then
      if [[ "$(tree_sha "$tgt")" == "$(tree_sha "$srcpath")" ]]; then
        act=replace; detail="identical real entry"
      else
        act=collision; detail="real entry differs"
      fi
    else
      act=create; detail="-> $srcpath"
    fi
    if [[ "$act" == "collision" && $FORCE -eq 0 ]]; then
      add_plan collision "$rel" "$detail" "" "" ""
      COLLISIONS+=("$rel")
      continue
    fi
    if [[ "$act" == "collision" && $FORCE -eq 1 ]]; then detail="$detail (forced)"; fi
    add_plan "$act" "$rel" "$detail" link "$tgt" "$srcpath"
  done < <(enumerate_items "$base")
  return 0
}

plan_bins() { # <base>
  local base="$1" src name srcpath tgt a act detail
  while IFS= read -r src; do
    [[ -n "$src" ]] || continue
    name="$(basename "$src")"
    srcpath="$base/$src"
    [[ -e "$srcpath" ]] || continue
    if ! item_selected "scripts/$name"; then
      add_plan skip "bin/$name" "tag filter" "" "" ""
      continue
    fi
    BASE_PLANNED=$((BASE_PLANNED+1))
    tgt="$BIN_DIR/$name"
    if [[ -L "$tgt" ]]; then
      a="$(link_abs "$tgt" || true)"
      if [[ "$a" == "$DATA_BIN/$name" ]]; then
        if [[ -f "$DATA_BIN/$name" ]] && cmp -s "$srcpath" "$DATA_BIN/$name"; then
          add_plan keep "bin/$name" "already linked" "" "" ""
        else
          add_plan replace "bin/$name" "content changed" binlink "$tgt" "$srcpath"
        fi
        continue
      fi
      if [[ "$a" == "$DATA_BIN/"* ]]; then detail="managed link points elsewhere: $a"
      else detail="private symlink: $a"; fi
      act=replace
    elif [[ -e "$tgt" ]]; then
      if [[ "$(tree_sha "$tgt")" == "$(tree_sha "$srcpath")" ]]; then
        act=replace; detail="identical real binary"
      else
        act=collision; detail="real binary differs"
      fi
    else
      act=create; detail="-> $DATA_BIN/$name"
    fi
    if [[ "$act" == "collision" && $FORCE -eq 0 ]]; then
      add_plan collision "bin/$name" "$detail" "" "" ""
      COLLISIONS+=("bin/$name")
      continue
    fi
    if [[ "$act" == "collision" && $FORCE -eq 1 ]]; then detail="$detail (forced)"; fi
    add_plan "$act" "bin/$name" "$detail" binlink "$tgt" "$srcpath"
  done < <(enumerate_bin "$base")
  return 0
}

action_deploy() { # <ref>
  local ref="$1" base
  step "Deploy → $GLOBAL_CFG (Rune → $RUNE_DST)"
  load_sync_conf
  first_run_setup
  # Planned before the clone moves: linked items serve the clone, so a service
  # collision found later would leave a refused deploy half applied.
  plan_services
  if [[ $DRY -eq 0 && ${#COLLISIONS[@]} -gt 0 ]]; then
    print_plan
    die_on_collisions
  fi
  if [[ $DRY -eq 1 ]]; then
    info "dry run — plan only — no config, bin, Rune, or pointer writes"
    materialise_ref "$ref"
    base="$PREVIEW_DIR"
  else
    refresh_clone "$ref"
    bun_install
    base="$CLONE"
  fi
  warn_stale_script "$base" "$ref"

  plan_config "$base"
  plan_bins "$base"
  plan_rune "$base"
  guard_prune
  plan_prune_cfg "$base"
  plan_prune_bin "$base"
  plan_prune_rune "$base"
  print_plan

  die_on_collisions
  if [[ $DRY -eq 1 ]]; then
    info "dry run complete — plan only — no config, bin, Rune, or pointer writes"
    return 0
  fi
  ensure_tar_backup
  apply_plan
  write_pointers
  step "Done"
  info "clone: $CLONE"
  info "config: $GLOBAL_CFG"
  info "bin: $BIN_DIR"
  if [[ ${#SVC_FAILED[@]} -gt 0 ]]; then
    warn "not configured: ${SVC_FAILED[*]} — everything else is deployed; fix the error above and deploy again"
  fi
  return 0
}

action_setup() {
  [[ -t 0 && -t 1 ]] || die "setup needs a terminal — edit $SYNC_CONF by hand (see configs/sync.conf.example)"
  [[ $DRY -eq 0 ]] || die "setup has no dry run — it only writes $SYNC_CONF"
  load_sync_conf repair
  step "Setup → $SYNC_CONF"
  run_setup || die "setup cancelled — nothing saved"
  info "run ./sync.sh deploy to apply"
}

action_list() {
  local top child a rel name id m p total_m=0 total_p=0
  info "clone: $([[ -f "$CLONE_POINTER" ]] && cat "$CLONE_POINTER" || printf '%s' "$CLONE")"
  if [[ ${#TAGS_SEL[@]} -gt 0 ]]; then info "tag filter: ${TAGS_SEL[*]}"; fi
  step "Config → $GLOBAL_CFG"
  for top in "${TOP_LIST[@]}"; do
    [[ -d "$GLOBAL_CFG/$top" ]] || continue
    m=0; p=0
    printf '  %s\n' "$top"
    while IFS= read -r -d '' child; do
      [[ -e "$child" || -L "$child" ]] || continue
      if is_managed_link "$child"; then
        a="$(link_abs "$child")"
        rel="${a#"$CLONE"/}"
        item_selected "$rel" || continue
        printf '    M %-36s -> %s\n' "${child#"$GLOBAL_CFG/"}" "$a"
        m=$((m+1))
      else
        printf '    P %-36s\n' "${child#"$GLOBAL_CFG/"}"
        p=$((p+1))
      fi
    done < <(cfg_children "$top")
    info "$top: $m managed, $p private"
    total_m=$((total_m+m)); total_p=$((total_p+p))
  done
  info "config total: $total_m managed, $total_p private"
  step "Bin → $BIN_DIR"
  m=0; p=0
  [[ -d "$BIN_DIR" ]] || { info "no bin dir"; return 0; }
  for child in "$BIN_DIR"/*; do
    [[ -e "$child" || -L "$child" ]] || continue
    name="$(basename "$child")"
    if is_managed_bin_link "$child"; then
      item_selected "scripts/$name" || continue
      printf '    M %-36s -> %s\n' "bin/$name" "$(link_abs "$child")"
      m=$((m+1))
    else
      printf '    P %-36s\n' "bin/$name"
      p=$((p+1))
    fi
  done
  info "bin total: $m managed, $p private"
  step "Rune → $RUNE_DST"
  m=0; p=0
  if [[ -d "$RUNE_DST" ]]; then
    for child in "$RUNE_DST"/*; do
      [[ -e "$child" || -L "$child" ]] || continue
      id="$(basename "$child")"
      if is_managed_rune_link "$child"; then
        item_selected "rune/$id" || continue
        printf '    M %-36s -> %s\n' "rune/$id" "$(link_abs "$child")"
        m=$((m+1))
      else
        printf '    P %-36s\n' "rune/$id"
        p=$((p+1))
      fi
    done
  else
    info "no Rune plugin dir"
  fi
  info "rune total: $m managed, $p private"
  return 0
}

action_diff() { # <ref>
  local ref="$1" ref_sha clone_sha="" line item changed_item changed=()
  step "Diff (ref: $ref)"
  ref_sha="$(git -C "$REPO" rev-parse --verify "refs/heads/$ref" 2>/dev/null || true)"
  [[ -n "$ref_sha" ]] || die "ref '$ref' not found in $REPO"
  info "ref   $ref @ $ref_sha"
  if [[ ! -d "$CLONE/.git" ]]; then
    info "clone not present — nothing deployed to compare"
    return 0
  fi
  clone_sha="$(git -C "$CLONE" rev-parse HEAD 2>/dev/null || true)"
  if [[ -z "$clone_sha" ]]; then
    info "clone has no HEAD"
    return 0
  fi
  info "clone $CLONE @ $clone_sha"
  git -C "$CLONE" fetch -q --no-tags origin "$ref" || die "cannot fetch '$ref' from $REPO"
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    item="$(printf '%s' "$line" | cut -d/ -f1-2)"
    case "${item%%/*}" in skills|agents|plugins|commands|instructions|lib|scripts|plugins-rune) ;; *) continue ;; esac
    item_selected "$item" || continue
    for changed_item in "${changed[@]}"; do [[ "$changed_item" == "$item" ]] && continue 2; done
    changed+=("$item")
  done < <(git -C "$CLONE" diff --name-only "$clone_sha" FETCH_HEAD -- "${TOP_LIST[@]}" scripts plugins-rune 2>/dev/null || true)
  if [[ ${#changed[@]} -eq 0 ]]; then
    info "no changed items"
  else
    printf '  %s\n' "${changed[@]}"
  fi
  return 0
}

action_remove() {
  local top child a rel src name id
  step "Remove → $GLOBAL_CFG"
  for top in "${TOP_LIST[@]}"; do
    [[ -d "$GLOBAL_CFG/$top" ]] || continue
    while IFS= read -r -d '' child; do
      [[ -L "$child" ]] || continue
      a="$(link_abs "$child" || true)"
      [[ "$a" == "$CLONE/"* ]] || continue
      src="${a#"$CLONE"/}"
      item_selected "$src" || continue
      rel="${child#"$GLOBAL_CFG/"}"
      if [[ $DRY -eq 1 ]]; then
        plan_row unlink "$rel" "managed symlink"
      else
        rm -f "$child"
        ok "unlinked $rel"
      fi
    done < <(cfg_children "$top")
  done
  step "Bin → $BIN_DIR"
  if [[ -d "$BIN_DIR" ]]; then
    for child in "$BIN_DIR"/*; do
      [[ -L "$child" ]] || continue
      a="$(link_abs "$child" || true)"
      [[ "$a" == "$DATA_BIN/"* ]] || continue
      name="$(basename "$child")"
      item_selected "scripts/$name" || continue
      if [[ $DRY -eq 1 ]]; then
        plan_row unlink "bin/$name" "managed bin symlink"
      else
        rm -f "$child"
        ok "unlinked bin/$name"
      fi
    done
  fi
  step "Rune → $RUNE_DST"
  if [[ -d "$RUNE_DST" ]]; then
    for child in "$RUNE_DST"/*; do
      [[ -L "$child" ]] || continue
      is_managed_rune_link "$child" || continue
      id="$(basename "$child")"
      item_selected "rune/$id" || continue
      if [[ $DRY -eq 1 ]]; then
        plan_row unlink "rune/$id" "managed Rune symlink"
      else
        rm -f "$child"
        ok "unlinked rune/$id"
      fi
    done
  fi
  if [[ $DRY -eq 1 ]]; then
    plan_row unlink "${CLONE_POINTER#"$XDG_DATA"/}" "clone pointer"
  elif [[ -f "$CLONE_POINTER" ]]; then
    rm -f "$CLONE_POINTER"
    ok "removed clone pointer"
  fi
  if [[ $FORCE -eq 1 && $DRY -eq 0 && -f "$GLOBAL_CFG/$REPO_POINTER" ]]; then
    if [[ "$(cat "$GLOBAL_CFG/$REPO_POINTER")" == "$MAIN_ROOT" ]]; then
      rm -f "$GLOBAL_CFG/$REPO_POINTER"
      ok "removed repo pointer"
    fi
  fi
  return 0
}

# ── dispatch ─────────────────────────────────────────────────────────────────
load_tags_conf
if [[ ${#TAGS_SEL[@]} -gt 0 ]]; then
  validate_tags TAGS_SEL
  warn_unused_patterns
  info "tag filter: ${TAGS_SEL[*]}"
fi
if [[ ${#TAGS_EXCL[@]} -gt 0 ]]; then
  validate_tags TAGS_EXCL
  info "tag exclusion: ${TAGS_EXCL[*]}"
fi

case "$COMMAND" in
  deploy) action_deploy "$REF" ;;
  setup)  action_setup ;;
  list)   action_list ;;
  diff)   action_diff "$REF" ;;
  remove) action_remove ;;
esac
exit 0
