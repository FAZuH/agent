#!/usr/bin/env bash
# Create and remove the detached worktree used to review a pull request.
#
# Usage:
#   review-worktree.sh [options] <owner/repo> <pr> <sha>
#   review-worktree.sh remove [options] <owner/repo> <pr>
#
# Create mode resolves the local clone for <owner/repo>, fetches the PR head
# from origin when <sha> is not in the clone, and adds a detached worktree at
# <sha>. It prints the worktree path on stdout; diagnostics go to stderr.
# Re-running at the same <sha> prints the path again. An existing worktree at
# another commit, or on a branch, is reported and left untouched.
#
# Remove mode removes that worktree and prints its path. It refuses a worktree
# with modified or untracked files unless --force is given. It creates no
# branch and deletes none.
#
# The worktree is at <base>/review-<owner>-<repo>-<pr>, where <base> defaults
# to ${XDG_CACHE_HOME:-$HOME/.cache}/fazuh-agent. That is disk-backed:
# /tmp/opencode is a small RAM-backed filesystem, so cargo builds fail there
# and moving a worktree across it fails. Precedence: option > env > default:
#   --worktree-dir DIR   base dir (env REVIEW_WORKTREE_DIR)
#   --repo DIR           clone to work from (env REVIEW_WORKTREE_REPO);
#                        default: current git checkout, ./repos/<repo>,
#                        or a matching clone under ~/Projects, ~/Work,
#                        ~/Apps, ~/Sandbox
#
# Exit: 0 ok, 2 error or bad usage.

set -euo pipefail

die() { printf 'review-worktree: %s\n' "$*" >&2; exit 2; }
info() { printf 'review-worktree: %s\n' "$*" >&2; }

usage() {
  cat <<'EOF'
Usage:
  review-worktree.sh [options] <owner/repo> <pr> <sha>
  review-worktree.sh remove [options] <owner/repo> <pr>

Create (default) mode:
  Resolve the local clone for <owner/repo>, fetch its PR #<pr> head from
  origin when commit <sha> is missing, and add a detached worktree at <sha>.
  Print the worktree path on stdout (one line); messages go to stderr.
  Re-running at the same commit reuses the worktree. A worktree at another
  commit or on a branch is reported and left untouched.

Remove mode:
  Remove the review worktree for <owner/repo> PR <pr> and print its path.
  Refuses modified or untracked files unless --force is given. Never creates
  or deletes a branch.

Path:
  <base>/review-<owner>-<repo>-<pr>, default base
  ${REVIEW_WORKTREE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/fazuh-agent}.
  The cache dir is disk-backed; /tmp/opencode is RAM-backed and too small
  for build-heavy repos such as cargo projects.

Options:
  --worktree-dir DIR   Base dir for review worktrees (env REVIEW_WORKTREE_DIR)
  --repo DIR           Local clone to work from (env REVIEW_WORKTREE_REPO)
  -f, --force          Remove mode: remove despite modified/untracked files
  -h, --help           Show this help

Clone lookup without --repo/REVIEW_WORKTREE_REPO:
  current git checkout, ./repos/<repo>, then a clone with a matching origin
  under ~/Projects, ~/Work, ~/Apps, ~/Sandbox. Ambiguous matches list the
  candidates and exit.

Exit: 0 ok, 2 error or bad usage.
EOF
}

expand_path() {
  local raw="$1"
  case "$raw" in
    \~) raw="$HOME" ;;
    \~/*) raw="$HOME/${raw#\~/}" ;;
  esac
  realpath -m -- "$raw"
}

normalize_github_remote() { # <url> -> "<owner>/<repo>" only for github.com
  local url="$1" host path
  url="${url%/}"
  url="${url%.git}"
  case "$url" in
    *://*)
      url="${url#*://}"
      case "$url" in
        *@*) url="${url#*@}" ;;
      esac
      host="${url%%/*}"
      path="${url#*/}"
      ;;
    *:*)
      url="${url#*@}"
      host="${url%%:*}"
      path="${url#*:}"
      ;;
    *)
      return 1
      ;;
  esac
  [ "${host,,}" = github.com ] || return 1
  [ -n "$path" ] || return 1
  printf '%s\n' "${path,,}"
}

remote_matches() { # <repo-root> <owner/repo>
  local root="$1" expected="${2,,}" url normalized
  url="$(git -C "$root" remote get-url origin 2>/dev/null || true)"
  [ -n "$url" ] || return 1
  if ! normalized="$(normalize_github_remote "$url")"; then
    return 1
  fi
  [ "$normalized" = "$expected" ]
}

main_root() { # <path-inside-checkout>
  local start="$1" common
  [ -d "$start" ] || return 1
  common="$(git -C "$start" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" || return 1
  [ -n "$common" ] || return 1
  case "$common" in
    */.git) printf '%s\n' "${common%/.git}" ;;
    *) printf '%s\n' "$(dirname "$common")" ;;
  esac
}

resolve_repo() { # <owner/repo>
  local owner_repo="$1" explicit="$REPO_DIR" root candidate base dir
  local matches=() existing duplicate

  if [ -n "$explicit" ]; then
    root="$(main_root "$explicit")" || die "--repo/REVIEW_WORKTREE_REPO is not a git checkout: $explicit"
    if ! remote_matches "$root" "$owner_repo"; then
      die "origin of $root does not match $owner_repo (origin: $(git -C "$root" remote get-url origin 2>/dev/null || printf 'none'))"
    fi
    printf '%s\n' "$root"
    return 0
  fi

  if git -C "$PWD" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    root="$(main_root "$PWD" || true)"
    if [ -n "$root" ] && remote_matches "$root" "$owner_repo"; then
      printf '%s\n' "$root"
      return 0
    fi
  fi

  for candidate in "$PWD/repos"/*; do
    [ -d "$candidate" ] || continue
    [ -e "$candidate/.git" ] || continue
    root="$(main_root "$candidate" || true)"
    if [ -n "$root" ] && remote_matches "$root" "$owner_repo"; then
      printf '%s\n' "$root"
      return 0
    fi
  done

  for base in "$HOME/Projects" "$HOME/Work" "$HOME/Apps" "$HOME/Sandbox"; do
    [ -d "$base" ] || continue
    for dir in "$base"/*; do
      [ -d "$dir" ] || continue
      [ -e "$dir/.git" ] || continue
      root="$(main_root "$dir" || true)"
      [ -n "$root" ] && [ "$root" = "$dir" ] || continue
      remote_matches "$root" "$owner_repo" || continue
      duplicate=0
      if [ "${#matches[@]}" -gt 0 ]; then
        for existing in "${matches[@]}"; do
          if [ "$existing" = "$root" ]; then
            duplicate=1
            break
          fi
        done
      fi
      if [ "$duplicate" -eq 0 ]; then
        matches+=("$root")
      fi
    done
  done

  if [ "${#matches[@]}" -eq 0 ]; then
    die "no local clone found for $owner_repo; pass --repo DIR or set REVIEW_WORKTREE_REPO"
  fi
  if [ "${#matches[@]}" -gt 1 ]; then
    printf '%s\n' "${matches[@]}" >&2
    die "multiple clones match $owner_repo; pass --repo DIR"
  fi
  printf '%s\n' "${matches[0]}"
}

ensure_commit() { # <repo-root> <pr> <short-or-full-sha> -> full commit sha
  local root="$1" pr="$2" sha="$3" resolved fetched
  if resolved="$(git -C "$root" rev-parse --verify --quiet "${sha}^{commit}")"; then
    printf '%s\n' "$resolved"
    return 0
  fi
  info "commit $sha is not in $root; fetching PR #$pr head from origin"
  fetched=""
  if git -C "$root" fetch --quiet --no-tags origin "refs/pull/${pr}/head"; then
    fetched="$(git -C "$root" rev-parse --verify --quiet FETCH_HEAD || true)"
  fi
  if resolved="$(git -C "$root" rev-parse --verify --quiet "${sha}^{commit}")"; then
    printf '%s\n' "$resolved"
    return 0
  fi
  info "PR #$pr head is ${fetched:-unavailable}; trying commit $sha directly"
  if git -C "$root" fetch --quiet --no-tags origin "$sha" 2>/dev/null; then
    if resolved="$(git -C "$root" rev-parse --verify --quiet "${sha}^{commit}")"; then
      printf '%s\n' "$resolved"
      return 0
    fi
  fi
  die "commit $sha not found in $root; origin refs/pull/${pr}/head is ${fetched:-unavailable}"
}

worktree_record() { # <repo-root> <path> -> "<kind>|<head>|<branch>" or status 1
  git -C "$1" worktree list --porcelain | awk -v want="$2" '
    function emit_record() {
      if (cur == want) {
        printf "%s|%s|%s\n", kind, head, branch
        found = 1
      }
    }
    /^worktree / { emit_record(); cur = substr($0, 10); head = ""; kind = ""; branch = ""; next }
    /^HEAD / { head = substr($0, 6); next }
    /^branch / { kind = "branch"; branch = substr($0, 8); next }
    /^detached$/ { kind = "detached"; branch = ""; next }
    END { emit_record(); exit(found ? 0 : 1) }
  '
}

guard_base_dir() { # <base-dir> <clone-root>
  local base="$1" root="$2" home worktrees path
  [ -n "$base" ] || die "worktree base is empty"
  [ -n "${HOME:-}" ] || die "HOME is not set"
  [ "$base" != / ] || die "worktree base cannot be /"
  home="$(realpath -m -- "$HOME")" || die "cannot resolve HOME: $HOME"
  [ "$base" != "$home" ] || die "worktree base cannot be \$HOME: $base"
  root="$(realpath -m -- "$root")" || die "cannot resolve clone root: $root"
  if ! worktrees="$(git -C "$root" worktree list --porcelain | awk '/^worktree / { print substr($0, 10) }')"; then
    die "cannot list worktrees in $root"
  fi
  while IFS= read -r path; do
    [ -n "$path" ] || continue
    path="$(realpath -m -- "$path")" || die "cannot resolve worktree path: $path"
    if [ "$base" = "$path" ]; then
      die "worktree base cannot be a checkout root: $base (checkout: $path)"
    fi
    case "$base" in
      "$path"/*) die "worktree base cannot be inside a checkout root: $base (checkout: $path)" ;;
    esac
  done <<<"$worktrees"
}

worktree_path_for() { # <base-dir> <owner> <repo> <pr>
  local owner_lower repo_lower
  owner_lower="$(printf '%s' "$2" | tr '[:upper:]' '[:lower:]')"
  repo_lower="$(printf '%s' "$3" | tr '[:upper:]' '[:lower:]')"
  printf '%s\n' "$1/review-${owner_lower}-${repo_lower}-${4}"
}

split_record() { # <record>; sets RECORD_KIND RECORD_HEAD RECORD_BRANCH
  IFS='|' read -r RECORD_KIND RECORD_HEAD RECORD_BRANCH <<<"$1"
}

create_mode() {
  local owner_repo="$1" pr="$2" sha="$3"
  local root path target record actual

  [ -z "${BASE_DIR:-}" ] && die "internal error: base dir is empty"
  [ "$BASE_DIR" != "/" ] || die "worktree base cannot be /"

  root="$(resolve_repo "$owner_repo")"
  guard_base_dir "$BASE_DIR" "$root"
  path="$(worktree_path_for "$BASE_DIR" "$OWNER" "$REPO_NAME" "$pr")"

  if [ -e "$BASE_DIR" ] && [ ! -d "$BASE_DIR" ]; then
    die "worktree base is not a directory: $BASE_DIR"
  fi
  [ "$path" != "$root" ] || die "worktree path would be the main checkout: $path"

  git -C "$root" worktree prune || die "git worktree prune failed in $root"
  target="$(ensure_commit "$root" "$pr" "$sha")"

  record=""
  if record="$(worktree_record "$root" "$path")"; then
    split_record "$record"
    if [ "$RECORD_KIND" = detached ] && [ "$RECORD_HEAD" = "$target" ]; then
      info "reusing existing worktree at $target"
      printf '%s\n' "$path"
      return 0
    fi
    if [ "$RECORD_KIND" = branch ]; then
      die "existing worktree $path has branch ${RECORD_BRANCH} checked out, expected detached at $target; run: review-worktree.sh remove $owner_repo $pr"
    fi
    die "existing worktree $path is at ${RECORD_HEAD:-unknown}, expected $target; run: review-worktree.sh remove $owner_repo $pr first"
  fi

  if [ -e "$path" ] || [ -L "$path" ]; then
    die "path exists and is not a registered worktree of $root: $path; inspect or remove it, or pass --worktree-dir"
  fi

  if ! mkdir -p "$BASE_DIR"; then
    die "cannot create worktree base: $BASE_DIR"
  fi
  if ! git -C "$root" worktree add --quiet --detach "$path" "$target"; then
    die "git worktree add failed for $path"
  fi
  if ! actual="$(git -C "$path" rev-parse --verify HEAD)"; then
    die "cannot read HEAD of worktree: $path"
  fi
  [ "$actual" = "$target" ] || die "worktree $path is at $actual, expected $target"
  if git -C "$path" symbolic-ref -q HEAD >/dev/null; then
    die "worktree $path unexpectedly has a branch checked out"
  fi
  printf '%s\n' "$path"
}

remove_mode() {
  local owner_repo="$1" pr="$2"
  local root path record status

  [ -z "${BASE_DIR:-}" ] && die "internal error: base dir is empty"
  [ "$BASE_DIR" != "/" ] || die "worktree base cannot be /"

  root="$(resolve_repo "$owner_repo")"
  guard_base_dir "$BASE_DIR" "$root"
  path="$(worktree_path_for "$BASE_DIR" "$OWNER" "$REPO_NAME" "$pr")"
  [ "$path" != "$root" ] || die "worktree path is the main checkout: $path"

  git -C "$root" worktree prune || die "git worktree prune failed in $root"

  record=""
  if record="$(worktree_record "$root" "$path")"; then
    split_record "$record"
  else
    record=""
  fi

  if [ -z "$record" ]; then
    if [ -e "$path" ] || [ -L "$path" ]; then
      die "path exists and is not a registered worktree of $root: $path; refusing to delete"
    fi
    info "no worktree at $path"
    printf '%s\n' "$path"
    return 0
  fi

  if [ "$RECORD_KIND" = branch ]; then
    info "worktree $path has branch ${RECORD_BRANCH} checked out; leaving the branch untouched"
  fi

  status="$(git -C "$path" status --porcelain --untracked-files=all 2>/dev/null)" \
    || die "cannot read status of $path; inspect and remove with git worktree remove --force if safe"
  if [ -n "$status" ] && [ "${FORCE:-0}" -eq 0 ]; then
    die "worktree $path has modified or untracked files; rerun with --force only after confirming nothing there is worth keeping"
  fi

  if [ "${FORCE:-0}" -eq 1 ]; then
    git -C "$root" worktree remove --force "$path" || die "git worktree remove failed for $path"
  else
    git -C "$root" worktree remove "$path" || die "git worktree remove failed for $path"
  fi

  if [ -e "$path" ] || [ -L "$path" ]; then
    die "worktree path still exists after removal: $path"
  fi
  if worktree_record "$root" "$path" >/dev/null 2>&1; then
    die "worktree $path is still registered in $root"
  fi
  printf '%s\n' "$path"
}

MODE=create
REPO_DIR=""
BASE_DIR=""
FORCE=0
ARGS=()

while [ "$#" -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    remove)
      if [ "$MODE" = create ] && [ "${#ARGS[@]}" -eq 0 ]; then
        MODE=remove
      else
        ARGS+=("$1")
      fi
      shift ;;
    -f|--force) FORCE=1; shift ;;
    -r|--repo)
      [ "$#" -ge 2 ] || die "--repo needs a directory"
      REPO_DIR="$2"
      shift 2 ;;
    --repo=*) REPO_DIR="${1#*=}"; shift ;;
    -d|--worktree-dir|--dir)
      [ "$#" -ge 2 ] || die "--worktree-dir needs a directory"
      BASE_DIR="$2"
      shift 2 ;;
    --worktree-dir=*|--dir=*) BASE_DIR="${1#*=}"; shift ;;
    --)
      shift
      while [ "$#" -gt 0 ]; do
        ARGS+=("$1")
        shift
      done ;;
    -*) die "unknown option: $1 (try --help)" ;;
    *) ARGS+=("$1"); shift ;;
  esac
done

if [ -z "$REPO_DIR" ]; then
  REPO_DIR="${REVIEW_WORKTREE_REPO:-}"
fi
if [ -z "$BASE_DIR" ]; then
  BASE_DIR="${REVIEW_WORKTREE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/fazuh-agent}"
fi
BASE_DIR="$(expand_path "$BASE_DIR")" || die "cannot resolve worktree base: $BASE_DIR"

if [ "$MODE" = create ]; then
  [ "${#ARGS[@]}" -eq 3 ] || { usage >&2; die "expected <owner/repo> <pr> <sha>"; }
  [ "$FORCE" -eq 0 ] || die "--force only applies to remove"
else
  [ "${#ARGS[@]}" -eq 2 ] || { usage >&2; die "expected: remove <owner/repo> <pr>"; }
fi

OWNER_REPO="${ARGS[0]}"
PR="${ARGS[1]}"
[[ "$OWNER_REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] \
  || die "owner/repo expected, got: $OWNER_REPO"
OWNER="${OWNER_REPO%%/*}"
REPO_NAME="${OWNER_REPO#*/}"
[[ "$PR" =~ ^[0-9]+$ ]] || die "pr must be a number: $PR"

if [ "$MODE" = create ]; then
  SHA="${ARGS[2]}"
  [[ "$SHA" =~ ^[0-9a-fA-F]{4,64}$ ]] || die "sha must be a 4-64 character hex commit: $SHA"
  SHA="${SHA,,}"
  create_mode "$OWNER_REPO" "$PR" "$SHA"
else
  remove_mode "$OWNER_REPO" "$PR"
fi
