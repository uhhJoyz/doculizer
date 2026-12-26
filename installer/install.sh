#!/bin/sh
# Install, update or uninstall the Doculizer plugin for Codex (Linux x64).
#
#   sh install.sh                  From an extracted release archive: installs the
#                                  doculizer-linux-x64 folder beside this script.
#                                  Run elsewhere (or piped into sh), it downloads the
#                                  latest release and verifies it against SHA256SUMS.
#   sh install.sh --version 0.15.0 Download and install that release.
#   sh install.sh --uninstall      Remove the plugin; your settings and files stay.
#
# A release archive holds Doculizer's own files. Its third-party components (a
# Node.js runtime, Typst, WordCraft, VectorCraft, qpdf, fonts and OCR data) are
# downloaded from their publishers, each verified by the SHA-256 that the
# archive's dependencies.txt or its scripts/install-dependencies.mjs pins.
# The plugin goes to ~/.codex/plugins/doculizer and is listed in the personal
# marketplace ~/.agents/plugins/marketplace.json (other entries are kept; the
# previous file is saved as marketplace.json.bak), then registered with
# `codex plugin add`.
set -eu

REPO="OWNER/REPO"
RELEASES="https://github.com/$REPO/releases"
TARGET=linux-x64

PLUGINS_DIR=$HOME/.codex/plugins
DEST=$PLUGINS_DIR/doculizer
MARKET=$HOME/.agents/plugins/marketplace.json
DATA_DIR=${XDG_DATA_HOME:-$HOME/.local/share}/doculizer

# Run with a Node.js runtime: `version <dir>` prints a Doculizer plugin folder's
# version; `check|add|remove <marketplace.json>` validates the marketplace and
# adds or removes only the doculizer entry (backup first, UTF-8 without BOM),
# printing the status, the marketplace name and its display name.
HELPER_JS=$(cat <<'EOF'
const fs = require('fs'), path = require('path');
const action = process.argv[1], file = process.argv[2];
function fail(message) { console.error('Error: ' + message); process.exit(1); }
function read(name) {
  try { return fs.readFileSync(name, 'utf8').replace(/^\uFEFF/, ''); }
  catch (e) { if (e.code === 'ENOENT') return null; fail('Cannot read ' + name + ': ' + e.message); }
}
if (action === 'version') {
  let manifest = null;
  try { manifest = JSON.parse(read(path.join(file, '.codex-plugin', 'plugin.json'))); } catch (e) {}
  if (!manifest || manifest.name !== 'doculizer') fail(file + ' is not a Doculizer plugin folder.');
  console.log(manifest.version);
  process.exit(0);
}
const entry = { name: 'doculizer', source: { source: 'local', path: './.codex/plugins/doculizer' },
  policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' }, category: 'Productivity' };
const text = read(file);
let market = { name: 'local-dev', interface: { displayName: 'Local dev' }, plugins: [] };
if (text !== null) {
  try { market = JSON.parse(text); }
  catch (e) { fail(file + ' is not valid JSON (' + e.message + '). Fix or move it, then run the installer again; nothing was changed.'); }
  const list = market && market.plugins;
  if (!market || typeof market !== 'object' || Array.isArray(market) || typeof market.name !== 'string' || !market.name
      || (list !== undefined && (!Array.isArray(list) || list.some((p) => !p || typeof p !== 'object'))))
    fail(file + ' is not a plugin marketplace (an object with a name and a list of plugins). Fix or move it, then run the installer again; nothing was changed.');
}
const plugins = market.plugins || [];
let next = null;
if (action === 'add') {
  next = [];
  for (const p of plugins) if (p.name !== 'doculizer') next.push(p); else if (!next.includes(entry)) next.push(entry);
  if (!next.includes(entry)) next.push(entry);
} else if (action === 'remove' && text !== null) next = plugins.filter((p) => p.name !== 'doculizer');
let status = 'unchanged';
if (next && (text === null || JSON.stringify(next) !== JSON.stringify(market.plugins))) {
  market.plugins = next;
  if (text === null) fs.mkdirSync(path.dirname(file), { recursive: true });
  else fs.copyFileSync(file, file + '.bak');
  fs.writeFileSync(file + '.tmp', JSON.stringify(market, null, 2) + '\n');
  fs.renameSync(file + '.tmp', file);
  status = text === null ? 'created' : 'updated';
}
const label = market.interface && typeof market.interface.displayName === 'string' ? market.interface.displayName : market.name;
console.log(status + '\n' + market.name + '\n' + label);
EOF
)

say() { printf '%s\n' "$*"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

usage() {
  say "Usage: sh install.sh [--version X.Y.Z] [--uninstall]"
  say "Installs Doculizer for Codex from the doculizer-$TARGET folder beside this"
  say "script, or downloads the latest (or the given) release from GitHub, then"
  say "downloads its components (Node.js, Typst, WordCraft, VectorCraft, qpdf, fonts)."
}

fetch() {
  if command -v curl >/dev/null 2>&1; then curl -fsSL --retry 2 -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then wget -q -O "$2" "$1"
  else die "curl or wget is needed to download Doculizer."
  fi
}

# Download the release archive named in SHA256SUMS, verify it and unpack it in $work.
download() {
  if [ -n "$version" ]; then sums_url=$RELEASES/download/v$version/SHA256SUMS
  else sums_url=$RELEASES/latest/download/SHA256SUMS
  fi
  say "Downloading $sums_url"
  fetch "$sums_url" "$work/SHA256SUMS" || die "Could not download $sums_url"
  line=$(tr -d '\r' <"$work/SHA256SUMS" | awk -v t="$TARGET" '{ n = $2; sub(/^\*/, "", n) }
    length($1) == 64 && $1 ~ /^[0-9a-fA-F]+$/ && n ~ ("^doculizer-[0-9A-Za-z.+-]+-" t "\\.tar\\.gz$") { print tolower($1), n }')
  case $line in
    "") die "$sums_url lists no doculizer $TARGET archive." ;;
    *"
"*) die "$sums_url lists more than one doculizer $TARGET archive." ;;
  esac
  expected=${line%% *} asset=${line#* }
  release=${asset#doculizer-}
  release=${release%-"$TARGET".tar.gz}
  url=$RELEASES/download/v$release/$asset
  say "Downloading $url"
  fetch "$url" "$work/$asset" || die "Could not download $url"
  actual=$(sha256sum "$work/$asset" | cut -d ' ' -f 1)
  [ "$actual" = "$expected" ] || die "Checksum mismatch for $asset (expected $expected, got $actual). Nothing was installed."
  say "Verified $asset (SHA-256)"
  tar -xzf "$work/$asset" -C "$work" || die "Could not unpack $asset"
  rm -f "$work/$asset" "$work/SHA256SUMS"
  src=$work/doculizer-$TARGET
  [ -f "$src/.codex-plugin/plugin.json" ] || die "$asset does not contain doculizer-$TARGET."
}

# Download the Node.js runtime $src/dependencies.txt pins, verify it and unpack
# only its executable into $work, to run the plugin's dependency installer.
bootstrap_node() {
  line=$(awk '$1 == "node" { print $2, $3 }' "$src/dependencies.txt")
  expected=${line%% *} url=${line#* } name=${line##*/}
  case $expected:$name in
    *[!0-9a-f]*:*|:*) die "$src/dependencies.txt pins no Node.js runtime." ;;
    *:node-v*-"$TARGET".tar.xz) ;;
    *) die "$src/dependencies.txt pins no Node.js runtime for $TARGET." ;;
  esac
  mkdir -p "$work/downloads" "$work/bootstrap"
  say "Downloading $url"
  fetch "$url" "$work/downloads/$name" || die "Could not download $url"
  actual=$(sha256sum "$work/downloads/$name" | cut -d ' ' -f 1)
  [ "$actual" = "$expected" ] || die "Checksum mismatch for $name (expected $expected, got $actual). Nothing was installed."
  say "Verified $name (SHA-256)"
  tar -xJf "$work/downloads/$name" -C "$work/bootstrap" "${name%.tar.xz}/bin/node" || die "Could not unpack $name (tar needs xz)."
  node=$work/bootstrap/${name%.tar.xz}/bin/node
}

# Run `codex plugin <add|remove> doculizer@<marketplace>`; fails when Codex is missing.
register() {
  codex=$(command -v codex 2>/dev/null) || { say "The Codex CLI (codex) is not on PATH."; return 1; }
  say "Running: codex plugin $1 doculizer@$market_name"
  "$codex" plugin "$1" "doculizer@$market_name" </dev/null || { say "codex plugin $1 failed."; return 1; }
}

work=
# Remove the staging folder; put the previous install back if the swap was interrupted.
cleanup() {
  if [ -n "$work" ]; then
    if [ -e "$work/previous" ] && [ ! -e "$DEST" ] && [ ! -L "$DEST" ]; then mv "$work/previous" "$DEST"; fi
    rm -rf "$work"
  fi
}

new_work() {
  mkdir -p "$PLUGINS_DIR"
  work=$(mktemp -d "$PLUGINS_DIR/.doculizer-install.XXXXXX")
}

install_plugin() {
  src=
  if [ -z "$version" ] && [ -n "$script_dir" ] && [ -f "$script_dir/doculizer-$TARGET/.codex-plugin/plugin.json" ]; then
    src=$script_dir/doculizer-$TARGET
    say "Installing from $src"
  else
    new_work
    download
  fi
  # A release archive lacks the components; a folder built with npm run package has them.
  node=$src/runtime/node
  if [ ! -e "$node" ] && [ ! -L "$node" ]; then
    [ -f "$src/dependencies.txt" ] || die "$src has neither runtime/node nor dependencies.txt. Unpack the whole archive with tar -xzf and run install.sh again."
    [ -n "$work" ] || new_work
    bootstrap_node
  fi
  [ -x "$node" ] || die "$node is not executable. Unpack the archive with tar -xzf and run install.sh again."
  "$node" -e '' || die "Doculizer's bundled Node.js does not run on this system (see the message above); nothing was changed."
  new_version=$("$node" -e "$HELPER_JS" version "$src") || exit 1
  if [ -e "$DEST" ] || [ -L "$DEST" ]; then
    "$node" -e "$HELPER_JS" version "$DEST" >/dev/null 2>&1 \
      || die "$DEST exists but is not a Doculizer plugin folder. Move it away and run the installer again; nothing was changed."
  fi
  "$node" -e "$HELPER_JS" check "$MARKET" >/dev/null || exit 1

  # Stage a full copy beside the target, then swap it in, so a failure never leaves a partial plugin.
  [ -n "$work" ] || new_work
  staged=$work/doculizer-$TARGET
  if [ "$src" != "$staged" ]; then
    mkdir "$staged"
    cp -R "$src/." "$staged/" || die "Copying the plugin failed; nothing was changed."
  fi
  if [ ! -e "$staged/runtime/node" ] && [ ! -L "$staged/runtime/node" ]; then
    say "Downloading Doculizer's components from their publishers"
    NODE_USE_ENV_PROXY=1 "$node" --use-system-ca "$staged/scripts/install-dependencies.mjs" "$staged" "$work/downloads" </dev/null \
      || die "Downloading Doculizer's components failed (see above); nothing was changed."
  fi
  if [ -e "$DEST" ] || [ -L "$DEST" ]; then mv "$DEST" "$work/previous"; fi
  mv "$staged" "$DEST"
  say "Installed Doculizer $new_version in $DEST"

  out=$("$DEST/runtime/node" -e "$HELPER_JS" add "$MARKET") || exit 1
  status=$(say "$out" | sed -n 1p) market_name=$(say "$out" | sed -n 2p) market_label=$(say "$out" | sed -n 3p)
  case $status in
    created) say "Created the marketplace $MARKET" ;;
    updated) say "Listed Doculizer in $MARKET (previous file saved as marketplace.json.bak)" ;;
    *) say "$MARKET already lists Doculizer" ;;
  esac

  if register add; then
    say ""
    say "Done. Start a new Codex session (or restart ChatGPT Desktop) to load Doculizer $new_version."
  else
    say ""
    say "Doculizer is installed but not registered. Finish with one of:"
    say "  - the Codex CLI: codex plugin add doculizer@$market_name, then start a new session;"
    say "  - ChatGPT Desktop: restart it, open Plugins, choose \"$market_label\" in the source menu,"
    say "    install Doculizer, then run its setup."
  fi
  say "Doculizer works only in threads that run locally."
}

uninstall_plugin() {
  ours=
  if [ -e "$DEST" ] || [ -L "$DEST" ]; then
    ours=no
    node=$DEST/runtime/node
    if [ -x "$node" ] && "$node" -e "$HELPER_JS" version "$DEST" >/dev/null 2>&1; then ours=yes; fi
  fi
  if [ "$ours" != yes ]; then
    node=
    for candidate in "$PLUGINS_DIR"/cache/*/doculizer/*/runtime/node; do
      if [ -x "$candidate" ]; then node=$candidate; fi
    done
    [ -n "$node" ] || node=$(command -v node 2>/dev/null) || node=
  fi

  market_name=local-dev
  if [ -f "$MARKET" ]; then
    if [ -n "$node" ]; then
      out=$("$node" -e "$HELPER_JS" remove "$MARKET") || exit 1
      status=$(say "$out" | sed -n 1p) market_name=$(say "$out" | sed -n 2p)
      if [ "$status" = updated ]; then say "Removed Doculizer from $MARKET (previous file saved as marketplace.json.bak)"; fi
    elif grep -q '"doculizer"' "$MARKET"; then
      say "No Node.js found to edit $MARKET: remove its \"doculizer\" entry by hand."
    fi
  fi

  register remove || say "Remove it from Codex by hand if it is still listed: codex plugin remove doculizer@$market_name"

  case $ours in
    yes) rm -rf "$DEST"; say "Removed $DEST" ;;
    no) say "$DEST is not a Doculizer plugin folder; left it alone." ;;
  esac
  say ""
  say "Doculizer is uninstalled. Your settings and designs remain in"
  say "  $DATA_DIR"
  say "and saved documents where they were saved (by default ~/Documents/Doculizer)."
  say "Start a new Codex session (or restart ChatGPT Desktop) to finish."
}

main() {
  uninstall=
  version=
  while [ $# -gt 0 ]; do
    case $1 in
      --uninstall) uninstall=1 ;;
      --version) [ $# -ge 2 ] || die "--version needs a release number, e.g. --version 0.14.0"; version=$2; shift ;;
      --version=*) version=${1#--version=} ;;
      -h|--help) usage; exit 0 ;;
      *) usage >&2; die "Unknown option: $1" ;;
    esac
    shift
  done
  version=${version#v}
  case $version in *[!0-9A-Za-z.+-]*) die "Not a release number: $version" ;; esac
  [ "$(uname -s)" = Linux ] && [ "$(uname -m)" = x86_64 ] \
    || die "This installer is for Linux x64; on Windows use install.ps1 or install.cmd."

  # Beside an extracted release archive, $0 is this script; piped into sh it is the shell.
  script_dir=
  if [ -f "$0" ]; then script_dir=$(cd -- "$(dirname -- "$0")" && pwd); fi

  trap cleanup EXIT
  trap 'exit 1' HUP INT TERM
  if [ -n "$uninstall" ]; then uninstall_plugin; else install_plugin; fi
}

main "$@"
