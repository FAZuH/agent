#!/usr/bin/env bash
# Render Mermaid .mmd files into OpenCode-themed PNG, SVG, or HTML.
#
# PNG output prefers ~/.local/bin/mermaid-snap, the Rune mermaid_snap
# example built with Rune's tooling feature (a release build without it
# ignores --snap and opens a window instead). Rebuild instructions:
# ~/Projects/agent/plugins-rune/diagram-copy/README.md
#   cargo build -p rune-kit --features "mermaid rune/tooling" \
#     --example mermaid_snap --release --locked   (in the pinned c48ab39 checkout)
# When snap is missing or fails, PNG falls back to pele (render.mjs).
# OPENCODE_DIAGRAM_PELE=1 forces pele. OPENCODE_DIAGRAM_SIZE=WxH overrides
# the snap --size (default 712x1800, grown automatically for tall diagrams).
set -euo pipefail

APP_DIR="$HOME/.local/share/opencode-diagram"
RENDER="$APP_DIR/render.mjs"
SNAP_BIN="$HOME/.local/bin/mermaid-snap"

usage() {
  cat <<'EOF'
Usage: opencode-diagram.sh [TYPE] [OPTIONS] FILE.mmd...
       opencode-diagram.sh [OPTIONS]   # stdin, or render.mjs options passed through

TYPE: png (default), svg, html — also accepted as --type TYPE.
Each FILE.mmd renders next to itself as FILE.png/svg/html.

Options:
  -t, --type TYPE    Output type (png, svg, html)
      --light        Use the light OpenCode theme
      --scale N      PNG device scale factor (default: 2)
      --pad N        Padding in CSS pixels (default: 24; pele PNG only —
                     mermaid-snap frames with its own fixed padding)
      --chromium CMD Chromium binary (default: chromium)
  -h, --help         Show this help

Environment:
  OPENCODE_DIAGRAM_PELE=1  Force pele PNG rendering (skip mermaid-snap)
  OPENCODE_DIAGRAM_SIZE=WxH  mermaid-snap canvas, pinned (default: 712x1800;
                            the height grows automatically when a diagram
                            is taller than the canvas)
EOF
}

# Render one PNG through mermaid-snap. $1 = source .mmd (must exist and be
# non-empty: an unreadable MERMAID path silently yields a placeholder
# diagram, so never call this without that check), $2 = PNG output,
# $3 = scale, $4 = light (0/1), $5 = canvas WxH. Success also requires a
# >1KB output file. --pad is deliberately not honored here.
snap_render() {
  local src="$1" out="$2" scale="$3" light="$4" size="$5"
  [[ -x "$SNAP_BIN" && -s "$src" ]] || return 1
  if [[ "$light" == 1 ]]; then
    env MERMAID="$src" MERMAID_LIGHT=1 "$SNAP_BIN" --snap "$out" --crop diagram --size "$size" --scale "$scale" >/dev/null 2>&1 || return 1
  else
    env -u MERMAID_LIGHT MERMAID="$src" "$SNAP_BIN" --snap "$out" --crop diagram --size "$size" --scale "$scale" >/dev/null 2>&1 || return 1
  fi
  local bytes
  bytes=$(stat -c%s "$out" 2>/dev/null) || return 1
  (( bytes > 1024 ))
}

# A snap cropped to the diagram that reaches the canvas bottom is clipped:
# --crop diagram trims empty space, so a complete diagram ends well short of
# the canvas height. $1 png, $2 canvas height, $3 scale.
snap_clipped() {
  node -e '
    const b = require("fs").readFileSync(process.argv[1]);
    process.exit(b.readUInt32BE(20) >= (Number(process.argv[2]) - 64) * Number(process.argv[3]) ? 0 : 1);
  ' "$1" "$2" "$3"
}

# snap_render with an auto-grown canvas: the mermaid_snap app draws the
# diagram at its natural size inside a fixed --size viewport and has no fit
# option, so anything taller than the canvas is cut off. Double the height
# until the crop stops touching the canvas edge. $1 src, $2 out, $3 scale,
# $4 light. OPENCODE_DIAGRAM_SIZE pins the canvas (no growth).
snap_render_fit() {
  local src="$1" out="$2" scale="$3" light="$4"
  local size="${OPENCODE_DIAGRAM_SIZE:-712x1800}"
  local w="${size%x*}" h="${size#*x}"
  while :; do
    snap_render "$src" "$out" "$scale" "$light" "${w}x${h}" || return 1
    if [[ -n "${OPENCODE_DIAGRAM_SIZE:-}" ]] || ! snap_clipped "$out" "$h" "$scale"; then
      return 0
    fi
    (( h >= 8192 )) && return 0
    h=$(( h * 2 ))
    (( h > 8192 )) && h=8192
  done
}

fallback_note() {
  printf 'opencode-diagram: mermaid-snap failed or unavailable; falling back to pele PNG\n' >&2
}

# -i/-o/--png invocations: a PNG target (-o *.png or --png FILE) prefers
# mermaid-snap; the SVG side output still comes from pele, and everything
# else goes straight to render.mjs exactly as before.
{
  have_io=0; passthrough_ok=1
  in_file=""; out_file="-"; png_file=""; light=0; scale_v=2; pad_v=24; chromium_v=""
  args=("$@")
  i=0
  while (( i < ${#args[@]} )); do
    a="${args[i]}"
    case "$a" in
      -i|--input|-o|--out|--png|--scale|--pad|--chromium)
        have_io=1
        if (( i + 1 >= ${#args[@]} )); then passthrough_ok=0; break; fi
        case "$a" in
          -i|--input) in_file="${args[i+1]}" ;;
          -o|--out) out_file="${args[i+1]}" ;;
          --png) png_file="${args[i+1]}" ;;
          --scale) scale_v="${args[i+1]}" ;;
          --pad) pad_v="${args[i+1]}" ;;
          --chromium) chromium_v="${args[i+1]}" ;;
        esac
        i=$((i + 2))
        ;;
      --light) light=1; i=$((i + 1)) ;;
      *) passthrough_ok=0; break ;;
    esac
  done

  if (( have_io )); then
    if (( passthrough_ok == 0 )); then
      exec node "$RENDER" "$@"
    fi

    png_target="$png_file"; svg_out="$out_file"
    if [[ -z "$png_target" && "$out_file" != "-" && "${out_file,,}" == *.png ]]; then
      png_target="$out_file"
      svg_out="${out_file%.*}.svg"
    fi

    if [[ -n "$png_target" ]]; then
      if [[ ! -x "$SNAP_BIN" || -n "${OPENCODE_DIAGRAM_PELE:-}" ]]; then
        fallback_note
        exec node "$RENDER" "$@"
      fi

      tmpdir2=$(mktemp -d)
      captured=0; src="$in_file"
      if [[ -z "$in_file" || "$in_file" == "-" ]]; then
        cat > "$tmpdir2/in.mmd"
        src="$tmpdir2/in.mmd"; captured=1
      fi

      pele_flags=(--scale "$scale_v" --pad "$pad_v")
      (( light )) && pele_flags+=(--light)
      [[ -n "$chromium_v" ]] && pele_flags+=(--chromium "$chromium_v")

      if snap_render_fit "$src" "$tmpdir2/out.png" "$scale_v" "$light"; then
        cat "$tmpdir2/out.png" > "$png_target"
        rc=0
        if [[ "$svg_out" != "$png_target" ]]; then
          node "$RENDER" -i "$src" -o "$svg_out" "${pele_flags[@]}" || rc=$?
        fi
        rm -rf "$tmpdir2"
        exit "$rc"
      fi

      fallback_note
      if (( captured )); then
        rc=0
        node "$RENDER" -i "$src" -o "$svg_out" --png "$png_target" "${pele_flags[@]}" || rc=$?
        rm -rf "$tmpdir2"
        exit "$rc"
      fi
      rm -rf "$tmpdir2"
      exec node "$RENDER" "$@"
    fi

    exec node "$RENDER" "$@"
  fi
}

type=png
opts=()
files=()
while (($#)); do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    -t|--type) type="${2:?$1 needs a value}"; shift 2 ;;
    --type=*) type="${1#--type=}"; shift ;;
    --light|--scale|--pad|--chromium)
      opts+=("$1")
      if [[ "$1" != --light ]]; then
        opts+=("${2:?$1 needs a value}")
        shift
      fi
      shift
      ;;
    png|svg|html) type="$1"; shift ;;
    -*) printf 'unknown option: %s\n' "$1" >&2; usage >&2; exit 1 ;;
    *) files+=("$1"); shift ;;
  esac
done

case "$type" in
  png|svg|html) ;;
  *) printf 'unknown type: %s (want png, svg, or html)\n' "$type" >&2; exit 1 ;;
esac

if ((${#files[@]} == 0)); then
  exec node "$RENDER" "${opts[@]}"
fi

tmpdir=$(mktemp -d)
trap 'rm -rf "$tmpdir"' EXIT

for f in "${files[@]}"; do
  base="${f%.*}"
  [[ "$base" == "$f" ]] && base="$f"

  case "$type" in
    png)
      snap_light=0; snap_scale=2
      if ((${#opts[@]})); then
        for ((j = 0; j < ${#opts[@]}; j++)); do
          case "${opts[j]}" in
            --light) snap_light=1 ;;
            --scale) snap_scale="${opts[j+1]:-2}" ;;
          esac
        done
      fi
      if [[ -z "${OPENCODE_DIAGRAM_PELE:-}" ]] && snap_render_fit "$f" "$tmpdir/out.png" "$snap_scale" "$snap_light"; then
        cat "$tmpdir/out.png" > "$base.png"
      else
        fallback_note
        node "$RENDER" -i "$f" -o "$tmpdir/out.svg" --png "$base.png" "${opts[@]}"
      fi
      ;;
    svg)
      node "$RENDER" -i "$f" -o "$base.svg" "${opts[@]}"
      ;;
    html)
      svg=$(node "$RENDER" -i "$f" -o - "${opts[@]}")
      bg="#2e2e2e"
      [[ " ${opts[*]:-} " == *" --light "* ]] && bg="#f2f2f2"
      {
        printf '<!doctype html><html><head><meta charset="utf-8"><style>\n'
        printf '@font-face{font-family:Inter;src:url("file://%s/Inter-Regular.ttf");font-weight:400}\n' "$APP_DIR"
        printf '@font-face{font-family:Inter;src:url("file://%s/Inter-Bold.ttf");font-weight:700}\n' "$APP_DIR"
        printf 'html,body{margin:0;background:%s}body{padding:24px}svg{display:block;margin:0}</style></head><body>\n' "$bg"
        printf '%s\n' "$svg"
        printf '</body></html>\n'
      } > "$base.html"
      printf '%s -> %s\n' "$f" "$base.html" >&2
      ;;
  esac
done
