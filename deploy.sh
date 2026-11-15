#!/usr/bin/env bash
# deploy.sh – build and deploy video-commentary on a Linux server.
#
# Usage:
#   chmod +x deploy.sh
#   ./deploy.sh [--env /path/to/.env] [--port 3000] [--pull]
#
# Requirements on the server:
#   - Docker >= 24
#   - Docker Compose plugin (docker compose v2)
#   - Git (if using --pull)
#
# The script will:
#   1. Optionally pull the latest code from git.
#   2. Create a .env file if one is not present.
#   3. Build Docker images.
#   4. Run database migrations.
#   5. Start / restart web + worker containers.

set -euo pipefail

# ── Defaults ──────────────────────────────────────────────────────────────────
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$SCRIPT_DIR/.env"
PORT=3000
GIT_PULL=false

# ── Argument parsing ──────────────────────────────────────────────────────────
while [[ $# -gt 0 ]]; do
  case "$1" in
    --env)    ENV_FILE="$2"; shift 2 ;;
    --port)   PORT="$2";     shift 2 ;;
    --pull)   GIT_PULL=true;  shift ;;
    *)        echo "Unknown option: $1"; exit 1 ;;
  esac
done

cd "$SCRIPT_DIR"

# ── Colour helpers ────────────────────────────────────────────────────────────
green()  { echo -e "\033[0;32m✓ $*\033[0m"; }
yellow() { echo -e "\033[0;33m⚠ $*\033[0m"; }
red()    { echo -e "\033[0;31m✗ $*\033[0m"; }
step()   { echo -e "\n\033[1;36m▶ $*\033[0m"; }

# ── 0. Prerequisites check ────────────────────────────────────────────────────
step "Checking prerequisites"
for cmd in docker; do
  if ! command -v "$cmd" &>/dev/null; then
    red "$cmd is not installed. Install Docker >= 24 and try again."
    exit 1
  fi
done
if ! docker compose version &>/dev/null; then
  red "Docker Compose v2 plugin not found. Run: apt install docker-compose-plugin"
  exit 1
fi
green "Docker $(docker --version | awk '{print $3}' | tr -d ',')"

# ── 1. Git pull (optional) ────────────────────────────────────────────────────
if $GIT_PULL; then
  step "Pulling latest code from git"
  git pull --ff-only
  green "Git up to date"
fi

# ── 2. .env setup ────────────────────────────────────────────────────────────
step "Checking .env"
if [[ ! -f "$ENV_FILE" ]]; then
  yellow ".env not found at $ENV_FILE – creating from .env.example"
  cp "$SCRIPT_DIR/.env.example" "$ENV_FILE"
  echo ""
  echo "  IMPORTANT: Edit $ENV_FILE and fill in:"
  echo "    MODE=production"
  echo "    DATABASE_URL=...  (or leave blank – docker-compose sets it via POSTGRES_PASSWORD)"
  echo "    KEY_ENCRYPTION_SECRET=\$(openssl rand -base64 48)"
  echo "    SESSION_SECRET=\$(openssl rand -base64 48)"
  echo "    GOOGLE_CLIENT_ID=..."
  echo "    GOOGLE_CLIENT_SECRET=..."
  echo "    APP_URL=https://your-domain.com"
  echo "    POSTGRES_PASSWORD=<a strong password>"
  echo ""
  read -r -p "Press Enter after editing .env to continue, or Ctrl-C to abort..."
fi

# Ensure POSTGRES_PASSWORD is set (used by docker-compose for the postgres service)
if ! grep -qE "^POSTGRES_PASSWORD=.+" "$ENV_FILE"; then
  yellow "POSTGRES_PASSWORD not set in .env – generating a random one"
  PG_PASS=$(openssl rand -base64 32 | tr -d '/+=')
  echo "POSTGRES_PASSWORD=$PG_PASS" >> "$ENV_FILE"
  green "Added POSTGRES_PASSWORD to .env"
fi

# Export PORT so docker-compose can use it
export PORT

# ── 3. Build images ───────────────────────────────────────────────────────────
step "Building Docker images (this may take a few minutes)"
docker compose --env-file "$ENV_FILE" build --pull
green "Images built"

# ── 4. Start postgres first, then run migrations ─────────────────────────────
step "Starting PostgreSQL"
docker compose --env-file "$ENV_FILE" up -d postgres
echo "  Waiting for PostgreSQL to be ready..."
# Poll until pg_isready passes (up to 60 s)
for i in $(seq 1 60); do
  if docker compose --env-file "$ENV_FILE" exec -T postgres \
       pg_isready -U vcuser -d video_commentary &>/dev/null; then
    green "PostgreSQL ready"
    break
  fi
  if [[ $i -eq 60 ]]; then
    red "PostgreSQL did not become ready in time."
    docker compose --env-file "$ENV_FILE" logs postgres | tail -20
    exit 1
  fi
  sleep 1
done

step "Running database migrations"
docker compose --env-file "$ENV_FILE" run --rm migrate
green "Migrations complete"

# ── 5. Start / restart web + worker ──────────────────────────────────────────
step "Deploying web and worker"
docker compose --env-file "$ENV_FILE" up -d --remove-orphans web worker
green "Containers started"

# ── 6. Health check ───────────────────────────────────────────────────────────
step "Health check"
echo "  Waiting for web to respond on port $PORT..."
for i in $(seq 1 30); do
  if curl -sf "http://localhost:$PORT/api/auth/me" -o /dev/null 2>/dev/null; then
    green "Web is responding on http://localhost:$PORT"
    break
  fi
  if [[ $i -eq 30 ]]; then
    yellow "Web did not respond within 30 s. Check logs:"
    echo "    docker compose logs web"
  fi
  sleep 1
done

# ── Summary ───────────────────────────────────────────────────────────────────
echo ""
echo "╔════════════════════════════════════════════╗"
echo "║         Deployment complete                ║"
echo "╠════════════════════════════════════════════╣"
echo "║  Web:    http://localhost:$PORT             "
echo "║  Logs:   docker compose logs -f web worker "
echo "║  Stop:   docker compose down               "
echo "╚════════════════════════════════════════════╝"
