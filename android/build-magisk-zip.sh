#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ARCH="${1:-arm64}"
VERSION="${2:-$(git -C "$ROOT_DIR" describe --tags --always --dirty 2>/dev/null || echo v1.0.2)}"
VERSION_CODE="${3:-}"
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

# Stamp version into staged module.prop
sed -i.bak "s/^version=.*/version=${VERSION}/" "$STAGE_DIR/module.prop"
if [ -n "$VERSION_CODE" ]; then
  sed -i.bak "s/^versionCode=.*/versionCode=${VERSION_CODE}/" "$STAGE_DIR/module.prop"
fi
rm -f "$STAGE_DIR/module.prop.bak"

echo "Building host-repl-agent (linux/$GOARCH, static, version=$VERSION)..."
(
  cd "$ROOT_DIR/agent-go"
  CGO_ENABLED=0 GOOS=linux GOARCH="$GOARCH" go build -trimpath \
    -ldflags="-s -w -X main.agentServerVersion=${VERSION}" \
    -o "$STAGE_DIR/bin/host-repl-agent" .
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
