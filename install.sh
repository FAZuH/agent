#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# bgrun and papercuts install into ~/.cargo/bin, which a non-login shell —
# ssh, a systemd timer, CI — never has on PATH. A self-installed OpenCode sits
# in another spot, so look there too before giving up.
if [[ -d "$HOME/.cargo/bin" ]]; then
  export PATH="$HOME/.cargo/bin:$PATH"
fi
if ! command -v opencode >/dev/null 2>&1 && [[ -x "$HOME/.opencode/bin/opencode" ]]; then
  export PATH="$HOME/.opencode/bin:$PATH"
fi

BONUS=0
CHECK=0
EXTRA_INSTRUCTIONS=0
NO_MCP=0
EXTRA_INSTRUCTIONS_FILE="$ROOT/configs/extra-instructions.conf"
TMP_DIR=""

# Pinned versions of everything this script fetches: the rea-agents npm
# package by version, the git checkouts by commit, and the bgrun/papercuts
# release binaries by version plus sha256 fingerprint. The skills CLI pin
# lives in scripts/update-external-skills. Move a pin with the update-pins
# skill; it checks the remote and reports the diff before editing.
BGRUN_VERSION="0.2.1"
BGRUN_SHA256="2d5eaf42389fa5a2a4199d17b44c19892c245271e3db16fecb18e1f3d31470af"
PAPERCUTS_VERSION="0.1.2"
PAPERCUTS_SHA256="1611fdf249b97d6c322710e10586c57cd42042e3c33cffb7c09a8a80cbac9f2a"
FFMPEG_SKILL_REV="df5d2736b171473742b86789e5179bdfb0976373"
REA_AGENTS_VERSION="6.4.0"

GLOBAL_CONFIG="$HOME/.config/opencode/opencode.json"
# The global config loads every instruction file through this glob, so adding a
# file to instructions/ needs no config edit. ~/ resolves from the home dir.
INSTRUCTIONS_GLOB='~/.config/opencode/instructions/*.md'
INSTRUCTIONS_HELPER="$ROOT/scripts/opencode-instructions.py"

usage() {
  cat <<EOF
Usage: ${0##*/} [-b] [-c] [--no-mcp] [--extra-instructions [file]]

Install the required OpenCode setup. Extra instructions are opt-in.
  -b             also install the bonus skills
  --no-mcp       pass --no-mcp to sync.sh: leave the MCP config alone
  -c, --check    print every required command, optional package, and installed
                 artifact as [ok] or [missing], then exit. Installs nothing.
                 Exits 1 if a required item is missing.
  --extra-instructions [file]
                 link the instruction paths in file (default:
                 configs/extra-instructions.conf) into ~/.config/opencode/instructions
                 and exit. A normal install never preloads them.
EOF
}

info() { printf '  %s\n' "$1"; }
step() { printf '\n==> %s\n' "$1"; }
die() { printf 'error: %s\n' "$1" >&2; exit 1; }

require_command() { # <command> [hint]
  command -v "$1" >/dev/null 2>&1 || die "missing $1${2:+ — install it with: $2}"
}

check_opencode() {
  local version
  version="$(opencode --version 2>&1)" || die "could not run opencode --version"
  [[ "$version" =~ (^|[[:space:]])v?2(\.|$) ]] || die "OpenCode v2 is required (found: $version)"
  info "opencode $version"
}

# Point the global config at instructions/ so every .md there loads in every
# session, on any project. The rules have to load without something making the
# agent open a file first.
#
# The glob entry means a new instruction file needs no config change. The edit
# is textual (see scripts/opencode-instructions.py) because the config is
# hand-formatted and a json.dump round-trip would reflow every model entry.
ensure_instructions_config() { # [check]
  local rc=0

  if [[ ! -f "$GLOBAL_CONFIG" ]]; then
    info "note: $GLOBAL_CONFIG does not exist, so no instructions were wired"
    return 0
  fi

  if [[ "${1:-}" == check ]]; then
    python3 "$INSTRUCTIONS_HELPER" check "$GLOBAL_CONFIG" "$INSTRUCTIONS_GLOB" || rc=$?
    case "$rc" in
    0) info "$GLOBAL_CONFIG loads $INSTRUCTIONS_GLOB" ;;
    1) info "note: $GLOBAL_CONFIG does not load $INSTRUCTIONS_GLOB" ;;
    *) info "note: could not read $GLOBAL_CONFIG" ;;
    esac
    return 0
  fi

  python3 "$INSTRUCTIONS_HELPER" ensure "$GLOBAL_CONFIG" "$INSTRUCTIONS_GLOB" || {
    info "note: could not wire $GLOBAL_CONFIG to $INSTRUCTIONS_GLOB"
    return 0
  }
  info "$GLOBAL_CONFIG loads every file in $INSTRUCTIONS_GLOB"
}

# Opt-in instructions: every file listed in the config is linked into
# instructions/, so the global glob loads it in every session. A normal install
# links nothing, so the session starts at its default token count. The list is
# plain paths, one per line: ~ and absolute paths work, relative paths resolve
# from this repo. A link is named after the source file's stem, or its parent
# directory when the source is a SKILL.md.
ensure_extra_instructions() { # [list-file]
  local list="${1:-$EXTRA_INSTRUCTIONS_FILE}" line src base name tgt dir linked=0
  [[ -f "$list" ]] || die "missing extra-instruction list $list"
  dir="$HOME/.config/opencode/instructions"
  mkdir -p "$dir"

  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line#"${line%%[![:space:]]*}"}"
    line="${line%"${line##*[![:space:]]}"}"
    [[ -z "$line" || "$line" == \#* ]] && continue

    src="$line"
    case "$src" in
    '~'*) src="$HOME${src#\~}" ;;
    /*) ;;
    *) src="$ROOT/$src" ;;
    esac

    if [[ ! -f "$src" ]]; then
      info "note: $src does not exist, so no instruction link"
      continue
    fi

    base="${src##*/}"
    if [[ "$base" == SKILL.md ]]; then
      name="${src%/*}"
      name="${name##*/}"
    else
      name="${base%.*}"
    fi
    [[ -n "$name" ]] || continue
    tgt="$dir/$name.md"

    if [[ -e "$tgt" && ! -L "$tgt" ]]; then
      info "note: $tgt is a real file, left alone"
      continue
    fi
    ln -sfn "$src" "$tgt"
    info "linked $tgt -> $src"
    linked=$((linked + 1))
  done < "$list"

  info "$linked extra instruction link(s) from $list"
}

# mermaid-cli v12 dropped -w/--width for --size, and pdf-build passes --size,
# so v11 dies on the first diagram. Soft tier: a
# note, like a missing mmdc, because a skill degrades rather than breaking.
check_mmdc() {
  local version
  command -v mmdc >/dev/null 2>&1 || return 0
  version="$(mmdc -V 2>&1)" || version=""
  case "$version" in
  12.*) ;;
  *) info "note: mmdc ${version:-unknown} — v12 is required, it replaced -w/--width with --size" ;;
  esac
}

# Soft note only: an older binary still runs, but ./install.sh would
# replace it with the pin. Mirrors check_mmdc.
check_release_versions() {
  local name version installed
  while IFS=: read -r name version; do
    [[ -n "$name" ]] || continue
    command -v "$name" >/dev/null 2>&1 || continue
    installed="$(release_version "$name" || true)"
    if [[ "$installed" != "$version" ]]; then
      info "note: $name is ${installed:-unknown}, pin is $version — run ./install.sh to update"
    fi
  done <<VERSIONS
bgrun:$BGRUN_VERSION
papercuts:$PAPERCUTS_VERSION
VERSIONS
}

cleanup() {
  if [[ -n "$TMP_DIR" ]]; then
    rm -rf -- "$TMP_DIR"
  fi
}
trap cleanup EXIT

# sync.sh deploys the local `deploy` branch. A fresh clone has none, and the
# remote does not carry one.
ensure_deploy_branch() {
  git -C "$ROOT" rev-parse --verify --quiet refs/heads/deploy >/dev/null && return 0
  git -C "$ROOT" branch deploy || die "cannot create the local deploy branch in $ROOT"
  info "created the local deploy branch from HEAD"
}

# Fetch one pinned commit into a fresh directory: a shallow clone of a branch
# would drift off the pin on every run.
clone_pinned() { # <url> <rev> <dir>
  git init -q "$3"
  git -C "$3" remote add origin "$1"
  git -C "$3" fetch -q --depth 1 origin "$2"
  git -C "$3" checkout -q --detach FETCH_HEAD
}

install_ffmpeg_skill() {
  local source target path
  TMP_DIR="$(mktemp -d)"
  clone_pinned https://github.com/kajisho5/ffmpeg-skill "$FFMPEG_SKILL_REV" "$TMP_DIR/ffmpeg-skill"
  source="$TMP_DIR/ffmpeg-skill"
  target="$HOME/.agents/skills/ffmpeg-skill"

  for path in SKILL.md scripts references docs package.json; do
    [[ -e "$source/$path" ]] || die "ffmpeg-skill is missing $path"
  done

  mkdir -p "$target"
  cp "$source/SKILL.md" "$target/SKILL.md"
  cp "$source/package.json" "$target/package.json"
  for path in scripts references docs; do
    mkdir -p "$target/$path"
    cp -R "$source/$path/." "$target/$path/"
  done
  python3 "$target/scripts/_contract.py" doctor
  info "installed ffmpeg-skill"
}

# REA registers itself through its own CLI: setup writes a local MCP server
# entry into OpenCode's config and installs the matching skill. The registration
# pins to the package-runner version, so uninstall reverses the same one.
install_rea() {
  npx --yes "rea-agents@$REA_AGENTS_VERSION" setup --client opencode --yes
  info "registered REA with OpenCode (rea-agents $REA_AGENTS_VERSION)"
}

release_version() { # <command or path>
  local out
  out="$("$1" --version 2>/dev/null)" || return 1
  printf '%s\n' "$out" | grep -Eo '[0-9]+\.[0-9]+\.[0-9]+' | head -n 1
}

# Download one pinned release binary. The installed version is checked
# first, so a machine that already has the pin never touches the network.
# Only a linux-x64 asset is published for these tools, so any other
# platform stops here instead of falling back to a source build.
install_release_binary() { # <name> <version> <sha256>
  local name="$1" version="$2" expected="$3"
  local dest staged actual installed
  installed="$(release_version "$name" || true)"
  if [[ "$installed" == "$version" ]]; then
    info "$name $version already installed — skipping download"
    return 0
  fi
  if [[ "$(uname -s)" != Linux || "$(uname -m)" != x86_64 ]]; then
    die "no $name release binary for $(uname -s)/$(uname -m); only linux-x64 is published for v$version"
  fi
  command -v sha256sum >/dev/null 2>&1 || die "sha256sum missing — cannot verify the $name download"
  dest="$HOME/.cargo/bin/$name"
  mkdir -p "${dest%/*}"
  staged="$dest.tmp.$$"
  rm -f -- "$staged"
  curl -fsSL -o "$staged" "https://github.com/FAZuH/$name/releases/download/v$version/$name-linux-x64" \
    || { rm -f -- "$staged"; die "download failed for $name v$version"; }
  actual="$(sha256sum "$staged" | awk '{print $1}')" \
    || { rm -f -- "$staged"; die "could not fingerprint the $name download"; }
  if [[ "$actual" != "$expected" ]]; then
    rm -f -- "$staged"
    die "sha256 mismatch for $name v$version (got $actual, pin is $expected)"
  fi
  chmod 0755 "$staged"
  mv -f -- "$staged" "$dest"
  installed="$(release_version "$dest" || true)"
  [[ "$installed" == "$version" ]] || die "$name installed but reports '${installed:-no version}', expected $version"
  info "installed $name $version from the v$version release"
}

# Every check in one place, so `--check` and the install can never disagree.
# Format: name:package hint:skill that uses it. Blank hint = ships with the OS
# or the base install.
required_packages() {
  cat <<'PACKAGES'
opencode::the harness every skill runs in
git::the install itself
curl:pacman -S curl:downloading bgrun and papercuts release binaries
npx::rea-agents and scripts/update-external-skills
python3::install.sh, skill-doctor
zele:npm i -g zele:the fazuh-email skill and mail search
jq:pacman -S jq:the ocv2 scripts
gh:pacman -S github-cli:every PR, issue, and release skill
bun:pacman -S bun-bin:sync.sh deploy (plugin dependencies) and the jev plugin
PACKAGES
}

# Tools a skill calls only on some paths. Each has a documented fallback or a
# gate, so a missing one degrades that skill instead of the install.
optional_packages() {
  cat <<'PACKAGES'
ffmpeg:pacman -S ffmpeg:the ffmpeg-skill
opencode2::the OpenCode v2 API skills
mmdc:pacman -S mermaid-cli:pdf-write
pandoc:pacman -S pandoc-cli:pdf-write
pdflatex:pacman -S texlive-latex-recommended:pdf-write
xelatex:pacman -S texlive-xetex:pdf-write
pdftotext:pacman -S poppler:pdf-read, pdf-write
pdftoppm:pacman -S poppler:pdf-read, pdf-write
pdfinfo:pacman -S poppler:pdf-write
rga:pacman -S ripgrep-all:pdf-read
uv:pacman -S uv:pdf-read
clamscan:pacman -S clamav:malware-check, omarchy-plugin-install
PACKAGES
}

CLONE_PATH_FILE="$(realpath -m "${XDG_DATA_HOME:-$HOME/.local/share}/fazuh-agent/.clone-path")"

# Managed entries are symlinks into the deployed clone; real entries are
# machine-private. Both count as installed when their target resolves.
deployed_present() { # <path>
  local clone target
  if [[ -e "$1" && ! -L "$1" ]]; then
    return 0
  fi
  [[ -f "$CLONE_PATH_FILE" ]] || return 1
  IFS= read -r clone < "$CLONE_PATH_FILE" || return 1
  [[ -n "$clone" && -d "$clone" ]] || return 1
  [[ -L "$1" ]] || return 1
  target="$(readlink -f -- "$1" 2>/dev/null)" || return 1
  [[ "$target" == "$clone"/* && -e "$target" ]]
}

# What the install puts on disk. A path here is anything whose absence means a
# broken or partial setup, so check them all.
installed_items() {
  cat <<ITEMS
bgrun:the bgrun skill and CLI
papercuts:the friction log CLI and MCP server
skills:$HOME/.config/opencode/skills
agents:$HOME/.config/opencode/agents
plugins:$HOME/.config/opencode/plugins
commands:$HOME/.config/opencode/commands
instructions:$HOME/.config/opencode/instructions
rea:$HOME/.agents/skills/reverse-engineer-anything
ITEMS
}

# Print the checklist. Nothing is installed and nothing is written.
checklist() {
  local name package skill path version missing=0
  step "Checklist"

  printf '\nRequired\n'
  while IFS=: read -r name package skill; do
    [[ -n "$name" ]] || continue
    if [[ "$name" == opencode ]]; then
      if version="$(opencode --version 2>&1)" && [[ "$version" =~ (^|[[:space:]])v?2(\.|$) ]]; then
        printf '  [ok]      %-16s %s\n' "$name" "$version"
      else
        printf '  [MISSING] %-16s %s\n' "$name" "OpenCode v2 is required"
        missing=1
      fi
      continue
    fi
    if command -v "$name" >/dev/null 2>&1; then
      printf '  [ok]      %-16s %s\n' "$name" "$skill"
    else
      printf '  [MISSING] %-16s %s\n' "$name" "${package:-not found} — $skill"
      missing=1
    fi
  done < <(required_packages)

  printf '\nOptional — each skill above still runs without its tool\n'
  while IFS=: read -r name package skill; do
    [[ -n "$name" ]] || continue
    if command -v "$name" >/dev/null 2>&1; then
      printf '  [ok]      %-16s %s\n' "$name" "$skill"
    else
      printf '  [missing] %-16s %s\n' "$name" "${package:-not on PATH} — $skill"
    fi
  done < <(optional_packages)

  check_mmdc
  check_release_versions

  printf '\nHost configuration\n'
  ensure_instructions_config check

  printf '\nInstalled by this script\n'
  while IFS=: read -r name path; do
    [[ -n "$name" ]] || continue
    if [[ "$path" == /* ]]; then
      if deployed_present "$path"; then
        printf '  [ok]      %-16s %s\n' "$name" "$path"
      else
        printf '  [MISSING] %-16s %s\n' "$name" "$path"
        missing=1
      fi
    elif command -v "$name" >/dev/null 2>&1; then
      printf '  [ok]      %-16s %-28s %s\n' "$name" "$(command -v "$name")" "$path"
    else
      printf '  [MISSING] %-16s %-28s %s\n' "$name" "-" "$path"
      missing=1
    fi
  done < <(installed_items)

  if ((missing == 0)); then
    printf '\nAll required items are present.\n'
  else
    printf '\nRun ./install.sh to install what is missing.\n'
  fi
  return "$missing"
}

while (($#)); do
  case "$1" in
    -b) BONUS=1 ;;
    --no-mcp) NO_MCP=1 ;;
    -c|--check) CHECK=1 ;;
    --extra-instructions)
      EXTRA_INSTRUCTIONS=1
      if (($# > 1)) && [[ "$2" != -* ]]; then
        EXTRA_INSTRUCTIONS_FILE="$2"
        shift
      fi
      ;;
    -h|--help) usage; exit 0 ;;
    *)
      usage >&2
      exit 2
      ;;
  esac
  shift
done

if ((CHECK == 1)); then
  checklist
  exit $?
fi

if ((EXTRA_INSTRUCTIONS == 1)); then
  ensure_instructions_config
  ensure_extra_instructions
  exit $?
fi

step "Checking prerequisites"
while IFS=: read -r tool package skill; do
  [[ -n "$tool" && "$tool" != opencode ]] || continue
  command -v "$tool" >/dev/null 2>&1 || die "missing $tool${package:+ — install it with: $package}"
done < <(required_packages)
check_opencode
info "required commands found"

while IFS=: read -r tool package skill; do
  [[ -n "$tool" ]] || continue
  command -v "$tool" >/dev/null 2>&1 || info "note: $tool missing — $package"
done < <(optional_packages)
check_mmdc

step "Installing required tools"
install_release_binary bgrun "$BGRUN_VERSION" "$BGRUN_SHA256"
install_release_binary papercuts "$PAPERCUTS_VERSION" "$PAPERCUTS_SHA256"

step "Initializing submodules"
git -C "$ROOT" submodule update --init

step "Deploying OpenCode configuration"
ensure_deploy_branch
sync_args=(deploy)
if ((BONUS == 0)); then sync_args+=(-x bonus); fi
if ((NO_MCP == 1)); then sync_args+=(--no-mcp); fi
"$ROOT/sync.sh" "${sync_args[@]}"
ensure_instructions_config

if ((BONUS == 1)); then
  step "Installing bonus skills"
  install_ffmpeg_skill
  install_rea
fi

printf '\nInstallation complete. Deploy does not restart OpenCode.\n'
