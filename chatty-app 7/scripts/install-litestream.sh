#!/usr/bin/env bash
set -euo pipefail

MACHINE="$(uname -m)"
case "$MACHINE" in
  x86_64|amd64) ASSET_ARCH="x86_64" ;;
  aarch64|arm64) ASSET_ARCH="arm64" ;;
  *) echo "Unsupported build architecture for Litestream: $MACHINE" >&2; exit 1 ;;
esac

TEMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TEMP_DIR"' EXIT
PACKAGE="$TEMP_DIR/litestream.deb"
EXTRACTED="$TEMP_DIR/extracted"
mkdir -p "$EXTRACTED"

curl -fsSL "https://github.com/benbjohnson/litestream/releases/download/v0.5.14/litestream-0.5.14-linux-$ASSET_ARCH.deb" -o "$PACKAGE"

if command -v dpkg-deb >/dev/null 2>&1; then
  dpkg-deb -x "$PACKAGE" "$EXTRACTED"
else
  (cd "$TEMP_DIR" && ar x "$PACKAGE")
  DATA_ARCHIVE="$(find "$TEMP_DIR" -maxdepth 1 -name 'data.tar.*' -print -quit)"
  test -n "$DATA_ARCHIVE"
  tar -xf "$DATA_ARCHIVE" -C "$EXTRACTED"
fi

mkdir -p .bin
install -m 0755 "$EXTRACTED/usr/bin/litestream" .bin/litestream
.bin/litestream version
