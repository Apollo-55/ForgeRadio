#!/usr/bin/env bash
# Startet ein fertiges Image kurz und prüft, ob der Server läuft und die richtige Version meldet.
#   tools/smoke-test.sh <image>
set -euo pipefail
image="$1"
root="$(cd "$(dirname "$0")/.." && pwd)"
expected="$(node -p "require('$root/server/package.json').version")"
name="forgeradio-smoke-$$"
port="${SMOKE_PORT:-3123}"

cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker run -d --name "$name" -p "127.0.0.1:$port:3000" \
  -e RADIO_PASSWORD=smoke-test -e YTDLP_AUTO_UPDATE=false "$image" >/dev/null

health=""
for _ in $(seq 1 60); do
  health="$(curl -fsS "http://127.0.0.1:$port/api/health" 2>/dev/null)" && break
  sleep 1
done
if [ -z "$health" ]; then
  echo "::error::Server antwortet nicht auf /api/health"
  docker logs "$name" || true
  exit 1
fi

fail() { echo "::error::$*"; docker logs "$name" || true; exit 1; }
version="$(node -p "JSON.parse(process.argv[1]).version" "$health")"
[ "$version" = "$expected" ] || fail "Server meldet Version $version, erwartet $expected"

module="$(curl -fsS "http://127.0.0.1:$port/module/module.json")"
mversion="$(node -p "JSON.parse(process.argv[1]).version" "$module")"
[ "$mversion" = "$expected" ] || fail "Modul-Manifest meldet Version $mversion, erwartet $expected"

curl -fsS -o /dev/null "http://127.0.0.1:$port/module/foundry-radio.zip" || fail "Modul-ZIP lässt sich nicht laden"
docker exec "$name" ffmpeg -version >/dev/null || fail "ffmpeg fehlt im Image"
docker exec "$name" yt-dlp --version >/dev/null || fail "yt-dlp läuft im Image nicht"

echo "Smoke-Test ok: $image (Version $version)"
