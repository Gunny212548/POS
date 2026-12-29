#!/usr/bin/env bash
# Foreground launcher for Restaurant POS Hub on Ubuntu/Linux (HTTPS :24443 + HTTP redirect :24080).
# For background auto-start on boot, run: bash install-pos-autostart.sh

set -euo pipefail

HTTPS=1
PORT=0
HTTP_REDIRECT_PORT=24080

while [[ $# -gt 0 ]]; do
  case "$1" in
    --http)
      HTTPS=0
      shift
      ;;
    --https)
      HTTPS=1
      shift
      ;;
    --port)
      if [[ $# -lt 2 ]]; then echo "[ERROR] --port requires a value" >&2; exit 1; fi
      PORT="$2"
      shift 2
      ;;
    --http-redirect-port)
      if [[ $# -lt 2 ]]; then echo "[ERROR] --http-redirect-port requires a value" >&2; exit 1; fi
      HTTP_REDIRECT_PORT="$2"
      shift 2
      ;;
    -h|--help)
      echo "Usage: bash start-pos.sh [--http] [--port <port>] [--http-redirect-port <port>]"
      exit 0
      ;;
    *)
      echo "[ERROR] Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

if (( PORT == 0 )); then
  if (( HTTPS == 1 )); then
    PORT=24443
  else
    PORT=24080
  fi
fi

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${REPO_ROOT}"

if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js is not installed. Please install Node.js 24 LTS first." >&2
  exit 1
fi

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if (( NODE_MAJOR < 24 )); then
  echo "[ERROR] Node.js 24+ is required (found $(node -v))." >&2
  exit 1
fi

if [[ ! -d "${REPO_ROOT}/node_modules" ]] || ! node -e "import('@resvg/resvg-js').catch(() => process.exit(1))" >/dev/null 2>&1; then
  echo "[POS] Installing dependencies..."
  if [[ -f "${REPO_ROOT}/package-lock.json" ]]; then
    npm ci
  else
    npm install
  fi
fi

if [[ ! -f "${REPO_ROOT}/packages/pos/dist/index.html" ]]; then
  echo "[POS] Building POS web app..."
  npm run build -w @pos/pos
fi

export PORT="${PORT}"
export POS_ENABLE_BACKUP=1
if (( HTTPS == 1 )); then
  export POS_HTTPS=1
  if (( HTTP_REDIRECT_PORT > 0 && HTTP_REDIRECT_PORT != PORT )); then
    export POS_HTTP_REDIRECT_PORT="${HTTP_REDIRECT_PORT}"
  else
    export POS_HTTP_REDIRECT_PORT=0
  fi
else
  export POS_HTTPS=0
  export POS_HTTP_REDIRECT_PORT=0
fi

SCHEME="http"
if (( HTTPS == 1 )); then
  SCHEME="https"
fi

echo ""
echo "========================================================"
echo "  Starting Restaurant POS Server (${SCHEME^^} :${PORT})"
echo "  Press Ctrl+C to stop."
for ip in $(hostname -I 2>/dev/null || true); do
  if [[ "${ip}" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ && "${ip}" != 127.* && "${ip}" != 169.254.* ]]; then
    echo "  LAN URL: ${SCHEME}://${ip}:${PORT}"
  fi
done
echo "========================================================"
echo ""

exec node "${REPO_ROOT}/packages/hub/src/index.ts"
