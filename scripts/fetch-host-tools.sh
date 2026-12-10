#!/bin/sh
# Downloads the official Docker CLI, Compose and Buildx for macOS into
# src-tauri/resources/bin, so they ship inside Reckod.app.
# Usage: scripts/fetch-host-tools.sh [x86_64|aarch64]   (default: this Mac)
set -eu
DOCKER_VERSION=29.10.1
COMPOSE_VERSION=v5.8.1
BUILDX_VERSION=v0.39.1

ARCH=${1:-$(uname -m)}
case "$ARCH" in
  x86_64|amd64) DARCH=x86_64; GOARCH=amd64 ;;
  arm64|aarch64) DARCH=aarch64; GOARCH=arm64 ;;
  *) echo "unknown arch $ARCH" >&2; exit 1 ;;
esac

ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT="$ROOT/src-tauri/resources/bin"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$OUT"

echo "Docker CLI $DOCKER_VERSION ($DARCH)"
curl -fsSL -o "$TMP/docker.tgz" "https://download.docker.com/mac/static/stable/$DARCH/docker-$DOCKER_VERSION.tgz"
tar -xzf "$TMP/docker.tgz" -C "$TMP" docker/docker
install -m 755 "$TMP/docker/docker" "$OUT/docker"

echo "Docker Compose $COMPOSE_VERSION"
C=docker-compose-darwin-$DARCH
curl -fsSL -o "$TMP/$C" "https://github.com/docker/compose/releases/download/$COMPOSE_VERSION/$C"
curl -fsSL -o "$TMP/compose.sha256" "https://github.com/docker/compose/releases/download/$COMPOSE_VERSION/$C.sha256"
(cd "$TMP" && shasum -a 256 -c compose.sha256)
install -m 755 "$TMP/$C" "$OUT/docker-compose"

echo "Docker Buildx $BUILDX_VERSION"
B=buildx-$BUILDX_VERSION.darwin-$GOARCH
curl -fsSL -o "$TMP/$B" "https://github.com/docker/buildx/releases/download/$BUILDX_VERSION/$B"
# macOS builds are not in buildx's checksums.txt: pinned from the release's
# GitHub asset digests.
case "$GOARCH" in
  amd64) SUM=52f6c18ba57d1d103aaaecd9c38087af124909c83aa8aa66fd6f130fc6c0619d ;;
  arm64) SUM=7a7f10602f0826d36b046e8db012b4cbfaa4ba56f9d2a5d374fe5bb7ae864fc4 ;;
esac
echo "$SUM  $TMP/$B" | shasum -a 256 -c -
install -m 755 "$TMP/$B" "$OUT/docker-buildx"

"$OUT/docker" --version
"$OUT/docker-compose" version
"$OUT/docker-buildx" version
