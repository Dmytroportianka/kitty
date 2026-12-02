#!/bin/sh
# Clean-checkout verify: copy tracked files (as they exist in the working
# tree) to a temp dir outside any parent node_modules, then run a frozen
# install plus `bun run verify` there. Catches a missing bun-types
# declaration that stays green inside the nested workspace via inherited
# parent types but fails on a real clean clone (TS2688/TS2339).
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd)

TMP_BASE=${TMPDIR:-/tmp}
DEST=$(mktemp -d "$TMP_BASE/vet-bill-verify-clean.XXXXXX")

cleanup() {
  if [ "${KEEP_CLEAN_VERIFY:-0}" = "1" ]; then
    printf 'verify:clean kept temp dir: %s\n' "$DEST"
  else
    rm -rf "$DEST"
  fi
}
trap cleanup EXIT

fail() {
  printf 'verify:clean FAILED at step: %s (temp dir: %s)\n' "$1" "$DEST" >&2
  exit 1
}

# Isolation assertion: the temp copy must not live inside the repo (which
# would put a parent node_modules back above it).
case "$DEST/" in
  "$ROOT/"*) printf 'verify:clean refusing temp dir inside repo: %s\n' "$DEST" >&2; exit 1;;
esac

command -v git >/dev/null 2>&1 || fail "git not found"
command -v bun >/dev/null 2>&1 || fail "bun not found"

# Copy tracked files as they exist on disk (unstaged edits included), so
# uncommitted package.json/tsconfig changes are gated pre-commit. Skip
# deleted tracked entries; never touch ignored/untracked files. The list is
# NUL-delimited (raw filenames, never quoted) and translated to newlines for
# a POSIX-sh `read` loop; refuse tracked names containing a newline rather
# than copy a truncated path.
if [ "$(git -C "$ROOT" ls-files -z | tr -c -d '\n' | wc -c)" -gt 0 ]; then
  fail "tracked filename contains a newline"
fi
(
  # Subshells inherit the EXIT trap; clear it here so the copy finishing
  # (or failing) does not clean up $DEST early.
  trap '' EXIT
  git -C "$ROOT" ls-files -z | tr '\0' '\n' | while IFS= read -r f; do
    [ -e "$ROOT/$f" ] || continue
    mkdir -p "$DEST/$(dirname -- "$f")"
    cp -p -- "$ROOT/$f" "$DEST/$f"
  done
) || fail "copy tracked files to $DEST"

# Smuggled type paths must not rescue a missing bun-types declaration.
unset NODE_PATH || true

# Bun keeps its install cache under $BUN_INSTALL (default ~/.bun). When that
# home is not writable (locked-down HOME/CI sandbox — Bun itself reports
# "Unexpected accessing temporary directory. Please set $BUN_TMPDIR or
# $BUN_INSTALL"), point Bun at a dir inside the temp copy so the install
# still works. A user-set $BUN_INSTALL (warm cache) is always respected.
if [ -z "${BUN_INSTALL:-}" ] && [ ! -w "${HOME:-/nonexistent}" ]; then
  BUN_INSTALL="$DEST/.bun-home"
  export BUN_INSTALL
fi

if bun install --help 2>&1 | grep -q "frozen-lockfile"; then
  (cd "$DEST" && bun install --frozen-lockfile) || fail "bun install --frozen-lockfile"
else
  (cd "$DEST" && bun install) || fail "bun install"
fi

(cd "$DEST" && bun run verify) || fail "bun run verify"

printf 'verify:clean OK (temp dir removed)\n'
