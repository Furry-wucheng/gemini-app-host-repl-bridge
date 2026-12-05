#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ARCH="${1:-arm64}"
OUT_DIR="$ROOT_DIR/dist"
STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGE_DIR"' EXIT

case "$ARCH" in
  arm64|aarch64) GOARCH="arm64"; ZIP_ARCH="arm64" ;;
  arm|armv7)     GOARCH="arm";   ZIP_ARCH="arm" ;;
  amd64|x86_64)  GOARCH="amd64"; ZIP_ARCH="x86_64" ;;
  *) echo "Unsupported arch: $ARCH (use arm64, arm, or x86_64)" >&2; exit 1 ;;
esac

mkdir -p "$OUT_DIR"
cp -R "$ROOT_DIR/android/magisk-module/." "$STAGE_DIR/"
mkdir -p "$STAGE_DIR/bin"

echo "Building host-repl-agent (linux/$GOARCH, static)..."
(
  cd "$ROOT_DIR/agent-go"
  CGO_ENABLED=0 GOOS=linux GOARCH="$GOARCH" go build -trimpath -ldflags="-s -w" -o "$STAGE_DIR/bin/host-repl-agent" .
)

chmod 755 "$STAGE_DIR/bin/host-repl-agent" "$STAGE_DIR/customize.sh" "$STAGE_DIR/service.sh" "$STAGE_DIR/action.sh" "$STAGE_DIR/uninstall.sh"

OUT_ZIP="$OUT_DIR/host-repl-agent-magisk-${ZIP_ARCH}.zip"
rm -f "$OUT_ZIP"
(
  cd "$STAGE_DIR"
  zip -r9 "$OUT_ZIP" . -x "*.DS_Store" >/dev/null
)

ls -lh "$OUT_ZIP"
echo "Done: $OUT_ZIP"
