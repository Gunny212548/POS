#!/usr/bin/env bash
# All-in-one Ubuntu/Linux installer for Restaurant POS Hub:
# - Installs Node.js 24 LTS automatically on Ubuntu/Debian if missing or older than v24
# - Installs npm dependencies and builds the POS web app (@pos/pos)
# - Generates offline LAN Root CA + HTTPS certificate (:24443 + :24080 HTTP redirect)
# - Registers & starts a systemd auto-start service with hourly SQLite backups
# - Opens Private LAN UFW firewall ports (if UFW is active)
#
# Usage:
#   bash install-pos-autostart.sh                 # HTTPS mode (default, recommended)
#   bash install-pos-autostart.sh --http          # Plain HTTP mode (:24080)
#   bash install-pos-autostart.sh --uninstall     # Remove auto-start service

set -euo pipefail

SERVICE_NAME="restaurant-pos-hub"
SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}.service"

HTTPS=1
PORT=0
HTTP_REDIRECT_PORT=24080
BACKUP_DIR=""
SKIP_FIREWALL=0
UNINSTALL=0

usage() {
  cat <<'EOF'
Usage: bash install-pos-autostart.sh [options]

Options:
  --http                      Run in plain HTTP mode (default: HTTPS on :24443)
  --port <port>               Main listening port (default: 24443 for HTTPS, 24080 for HTTP)
  --http-redirect-port <port> HTTP redirect / ca.crt port in HTTPS mode (default: 24080, 0 to disable)
  --backup-dir <dir>          Custom directory for hourly SQLite backups
  --skip-firewall             Do not add UFW firewall rules
  --uninstall                 Stop, disable, and remove the systemd service
  -h, --help                  Show this help message
EOF
}

ORIG_ARGS=("$@")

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
    --backup-dir)
      if [[ $# -lt 2 ]]; then echo "[ERROR] --backup-dir requires a value" >&2; exit 1; fi
      BACKUP_DIR="$2"
      shift 2
      ;;
    --skip-firewall)
      SKIP_FIREWALL=1
      shift
      ;;
    --uninstall)
      UNINSTALL=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "[ERROR] Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT_PATH="${SCRIPT_DIR}/$(basename "${BASH_SOURCE[0]}")"
REPO_ROOT="$SCRIPT_DIR"

# Auto-elevate with sudo while preserving Node.js/npm paths (important for nvm/fnm/volta installs).
if [[ "${EUID}" -ne 0 ]]; then
  if ! command -v sudo >/dev/null 2>&1; then
    echo "[ERROR] Please run this script as root (sudo is not installed)." >&2
    exit 1
  fi
  DETECTED_NODE="$(command -v node || true)"
  DETECTED_NPM="$(command -v npm || true)"
  echo "[POS] Requesting sudo permission to configure systemd service..."
  exec sudo \
    POS_NODE_BIN="${DETECTED_NODE}" \
    POS_NPM_BIN="${DETECTED_NPM}" \
    bash "${SCRIPT_PATH}" ${ORIG_ARGS[@]+"${ORIG_ARGS[@]}"}
fi

if ! command -v systemctl >/dev/null 2>&1 || [[ ! -d /run/systemd/system ]]; then
  echo "[ERROR] systemd is not active on this machine." >&2
  echo "You can run POS directly in the foreground instead: bash start-pos.sh" >&2
  exit 1
fi

if [[ "${UNINSTALL}" -eq 1 ]]; then
  echo "[POS] Removing ${SERVICE_NAME} auto-start service..."
  systemctl stop "${SERVICE_NAME}" 2>/dev/null || true
  systemctl disable "${SERVICE_NAME}" 2>/dev/null || true
  rm -f "${SERVICE_FILE}"
  systemctl daemon-reload
  echo "[POS] Service '${SERVICE_NAME}' removed."
  exit 0
fi

if ! [[ "${PORT}" =~ ^[0-9]+$ ]] || (( PORT < 0 || PORT > 65535 )); then
  echo "[ERROR] Invalid --port: ${PORT}" >&2
  exit 1
fi
if ! [[ "${HTTP_REDIRECT_PORT}" =~ ^[0-9]+$ ]] || (( HTTP_REDIRECT_PORT < 0 || HTTP_REDIRECT_PORT > 65535 )); then
  echo "[ERROR] Invalid --http-redirect-port: ${HTTP_REDIRECT_PORT}" >&2
  exit 1
fi

if (( PORT == 0 )); then
  if (( HTTPS == 1 )); then
    PORT=24443
  else
    PORT=24080
  fi
fi

if [[ "${REPO_ROOT}" == *$'\n'* || "${REPO_ROOT}" == *'"'* ]]; then
  echo "[ERROR] Unsupported characters in repository path: ${REPO_ROOT}" >&2
  exit 1
fi
if [[ -n "${BACKUP_DIR}" && ( "${BACKUP_DIR}" == *$'\n'* || "${BACKUP_DIR}" == *'"'* ) ]]; then
  echo "[ERROR] Unsupported characters in --backup-dir: ${BACKUP_DIR}" >&2
  exit 1
fi

# Determine non-root service user (least privilege).
if [[ -n "${SUDO_USER:-}" && "${SUDO_USER}" != "root" ]]; then
  SERVICE_USER="${SUDO_USER}"
else
  SERVICE_USER="$(stat -c '%U' "${REPO_ROOT}" 2>/dev/null || echo root)"
fi
SERVICE_GROUP="$(id -gn "${SERVICE_USER}")"

# Locate Node.js binary (handles system install, NodeSource, nvm, fnm, volta, asdf).
NODE_BIN=""
if [[ -n "${POS_NODE_BIN:-}" && -x "${POS_NODE_BIN}" ]]; then
  NODE_BIN="${POS_NODE_BIN}"
elif command -v node >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
elif [[ -x /usr/bin/node ]]; then
  NODE_BIN="/usr/bin/node"
elif [[ "${SERVICE_USER}" != "root" ]]; then
  NODE_BIN="$(su - "${SERVICE_USER}" -c 'command -v node' 2>/dev/null || true)"
fi

NEED_NODE_INSTALL=0
if [[ -z "${NODE_BIN}" || ! -x "${NODE_BIN}" ]]; then
  NEED_NODE_INSTALL=1
else
  NODE_MAJOR="$("${NODE_BIN}" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  if ! [[ "${NODE_MAJOR}" =~ ^[0-9]+$ ]] || (( NODE_MAJOR < 24 )); then
    echo "[POS] Found Node.js $("${NODE_BIN}" -v 2>/dev/null || echo unknown) at ${NODE_BIN}, but Node.js 24+ is required."
    NEED_NODE_INSTALL=1
  fi
fi

if (( NEED_NODE_INSTALL == 1 )); then
  if command -v apt-get >/dev/null 2>&1; then
    echo "[POS] Installing Node.js 24 LTS automatically via NodeSource..."
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -y
    apt-get install -y ca-certificates curl gnupg
    curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
    apt-get install -y nodejs
    hash -r
    if [[ -x /usr/bin/node ]]; then
      NODE_BIN="/usr/bin/node"
    else
      NODE_BIN="$(command -v node || true)"
    fi
    POS_NPM_BIN=""
  else
    echo "" >&2
    echo "[ERROR] Node.js 24+ is required and automatic installation is only supported on apt-based systems (Ubuntu/Debian)." >&2
    echo "Please install Node.js 24 LTS manually from https://nodejs.org and re-run this script." >&2
    echo "" >&2
    exit 1
  fi
fi

if [[ -z "${NODE_BIN}" || ! -x "${NODE_BIN}" ]]; then
  echo "[ERROR] Failed to locate Node.js after installation." >&2
  exit 1
fi

NODE_VERSION="$("${NODE_BIN}" -v)"
NODE_MAJOR="$("${NODE_BIN}" -p 'process.versions.node.split(".")[0]')"
if (( NODE_MAJOR < 24 )); then
  echo "[ERROR] Node.js 24+ is required (found ${NODE_VERSION} at ${NODE_BIN})." >&2
  exit 1
fi

NODE_DIR="$(dirname "${NODE_BIN}")"
NPM_BIN=""
if [[ -n "${POS_NPM_BIN:-}" && -x "${POS_NPM_BIN}" ]]; then
  NPM_BIN="${POS_NPM_BIN}"
elif [[ -x "${NODE_DIR}/npm" ]]; then
  NPM_BIN="${NODE_DIR}/npm"
elif command -v npm >/dev/null 2>&1; then
  NPM_BIN="$(command -v npm)"
else
  echo "[ERROR] npm was not found alongside ${NODE_BIN}." >&2
  exit 1
fi

run_as_user() {
  if [[ "${SERVICE_USER}" == "root" ]]; then
    env "PATH=${NODE_DIR}:${PATH}" "$@"
  else
    sudo -u "${SERVICE_USER}" -H env "PATH=${NODE_DIR}:${PATH}" "$@"
  fi
}

echo "[POS] Using Node.js ${NODE_VERSION} (${NODE_BIN}) as user '${SERVICE_USER}'"

cd "${REPO_ROOT}"

# Install dependencies if missing, or if native Linux binaries (e.g. @resvg/resvg-js) are missing
# (for instance when the folder was copied over from Windows).
NEED_INSTALL=0
if [[ ! -d "${REPO_ROOT}/node_modules" ]]; then
  NEED_INSTALL=1
elif ! run_as_user "${NODE_BIN}" -e "import('@resvg/resvg-js').catch(() => process.exit(1))" >/dev/null 2>&1; then
  echo "[POS] Detected missing Linux native dependencies; reinstalling node_modules..."
  NEED_INSTALL=1
fi

if (( NEED_INSTALL == 1 )); then
  if [[ "${SERVICE_USER}" != "root" && -d "${REPO_ROOT}/node_modules" ]]; then
    if [[ "$(stat -c '%U' "${REPO_ROOT}/node_modules" 2>/dev/null || true)" == "root" ]]; then
      chown -R "${SERVICE_USER}:${SERVICE_GROUP}" "${REPO_ROOT}/node_modules"
    fi
  fi
  echo "[POS] Installing dependencies..."
  if [[ -f "${REPO_ROOT}/package-lock.json" ]]; then
    run_as_user "${NPM_BIN}" ci
  else
    run_as_user "${NPM_BIN}" install
  fi
fi

if [[ "${SERVICE_USER}" != "root" && -d "${REPO_ROOT}/packages/pos/dist" ]]; then
  if [[ "$(stat -c '%U' "${REPO_ROOT}/packages/pos/dist" 2>/dev/null || true)" == "root" ]]; then
    chown -R "${SERVICE_USER}:${SERVICE_GROUP}" "${REPO_ROOT}/packages/pos/dist"
  fi
fi
echo "[POS] Building POS web app..."
run_as_user "${NPM_BIN}" run build -w @pos/pos

# Restrict permissions on SQLite DB, TLS private keys, and backups.
DATA_DIR="${REPO_ROOT}/packages/hub/data"
mkdir -p "${DATA_DIR}/certs" "${DATA_DIR}/backups"
chown -R "${SERVICE_USER}:${SERVICE_GROUP}" "${DATA_DIR}"
chmod 750 "${DATA_DIR}"
chmod 700 "${DATA_DIR}/certs" "${DATA_DIR}/backups"

if (( HTTPS == 1 )) && [[ ! -f "${DATA_DIR}/certs/server-cert.pem" ]]; then
  echo "[POS] Generating offline LAN Root CA + HTTPS certificate..."
  run_as_user env \
    "PORT=${PORT}" \
    "POS_HTTP_REDIRECT_PORT=${HTTP_REDIRECT_PORT}" \
    "${NODE_BIN}" "${REPO_ROOT}/packages/hub/tools/setup-https.mjs"
  chmod 600 "${DATA_DIR}/certs/"*-key.pem 2>/dev/null || true
fi

echo "[POS] Writing systemd unit ${SERVICE_FILE}..."
{
  cat <<EOF
[Unit]
Description=Restaurant POS Hub
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${SERVICE_USER}
Group=${SERVICE_GROUP}
WorkingDirectory=${REPO_ROOT}
EnvironmentFile=-${REPO_ROOT}/.env
Environment=PATH=${NODE_DIR}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
Environment=PORT=${PORT}
Environment=POS_ENABLE_BACKUP=1
EOF

  if (( HTTPS == 1 )); then
    echo "Environment=POS_HTTPS=1"
    if (( HTTP_REDIRECT_PORT > 0 && HTTP_REDIRECT_PORT != PORT )); then
      echo "Environment=POS_HTTP_REDIRECT_PORT=${HTTP_REDIRECT_PORT}"
    else
      echo "Environment=POS_HTTP_REDIRECT_PORT=0"
    fi
  else
    echo "Environment=POS_HTTPS=0"
    echo "Environment=POS_HTTP_REDIRECT_PORT=0"
  fi

  if [[ -n "${BACKUP_DIR}" ]]; then
    echo "Environment=POS_BACKUP_DIR=${BACKUP_DIR}"
  fi

  cat <<EOF
ExecStart="${NODE_BIN}" "${REPO_ROOT}/packages/hub/src/index.ts"
Restart=always
RestartSec=3
TimeoutStopSec=10
NoNewPrivileges=true
UMask=0077

[Install]
WantedBy=multi-user.target
EOF
} > "${SERVICE_FILE}"
chmod 644 "${SERVICE_FILE}"

echo "[POS] Enabling and starting ${SERVICE_NAME}..."
systemctl daemon-reload
systemctl enable "${SERVICE_NAME}" >/dev/null
systemctl restart "${SERVICE_NAME}"

sleep 2
if ! systemctl is-active --quiet "${SERVICE_NAME}"; then
  echo "[ERROR] ${SERVICE_NAME} failed to start. Recent logs:" >&2
  journalctl -u "${SERVICE_NAME}" -n 30 --no-pager >&2 || true
  exit 1
fi

if (( SKIP_FIREWALL == 0 )); then
  if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "^Status: active"; then
    PORTS_TO_OPEN=("${PORT}")
    if (( HTTPS == 1 && HTTP_REDIRECT_PORT > 0 && HTTP_REDIRECT_PORT != PORT )); then
      PORTS_TO_OPEN+=("${HTTP_REDIRECT_PORT}")
    fi
    for p in "${PORTS_TO_OPEN[@]}"; do
      for cidr in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16; do
        ufw allow from "${cidr}" to any port "${p}" proto tcp comment "Restaurant POS Hub LAN" >/dev/null
      done
      echo "[POS] Opened UFW firewall (Private LAN only): TCP ${p}"
    done
  else
    echo "[POS] UFW firewall is inactive or not installed; skipping firewall rules."
  fi
fi

SCHEME="http"
if (( HTTPS == 1 )); then
  SCHEME="https"
fi

echo ""
echo "========================================================"
echo "  POS Auto-Start Installed Successfully!"
echo "  Service '${SERVICE_NAME}' will start automatically on boot."
echo ""
echo "  This machine:  ${SCHEME}://localhost:${PORT}"
for ip in $(hostname -I 2>/dev/null || true); do
  if [[ "${ip}" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ && "${ip}" != 127.* && "${ip}" != 169.254.* ]]; then
    echo "  LAN POS URL:   ${SCHEME}://${ip}:${PORT}"
    if (( HTTPS == 1 && HTTP_REDIRECT_PORT > 0 && HTTP_REDIRECT_PORT != PORT )); then
      echo "  Phone/iPad:    http://${ip}:${HTTP_REDIRECT_PORT}  (CA cert: http://${ip}:${HTTP_REDIRECT_PORT}/ca.crt)"
    fi
  fi
done
echo ""
echo "  Useful commands:"
echo "    sudo systemctl status ${SERVICE_NAME}"
echo "    sudo journalctl -u ${SERVICE_NAME} -f"
echo "    sudo systemctl restart ${SERVICE_NAME}"
echo "    sudo bash install-pos-autostart.sh --uninstall"
echo "========================================================"
