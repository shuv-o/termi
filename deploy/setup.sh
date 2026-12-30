#!/bin/sh
# Sets Termi up with Docker, and updates it when run again.
#
#   ./deploy/setup.sh [options]
#
#   --url URL       address people open Termi at (default http://localhost:22080)
#   --build         build from this checkout instead of using published images
#   --prebuilt      use published images (the default for a new install)
#   --with-runner   also run Claude Code and Codex (read deploy/RUNNER.md first)
#   --no-start      only write .env
#   --yes           don't ask anything
#
# Settings and secrets go into .env. Values already there are kept.
set -eu

cd "$(dirname "$0")/.."
ENV_FILE=.env
URL='' MODE='' RUNNER='' START=1 ASK=1

say() { printf '%s\n' "$*"; }
fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }
usage() { sed -n '2,/^set /p' "$0" | sed -e '$d' -e 's/^# \{0,1\}//'; }

while [ $# -gt 0 ]; do
    case $1 in
        --url) [ $# -gt 1 ] || fail '--url needs an address.'; URL=$2; shift ;;
        --url=*) URL=${1#--url=} ;;
        --build) MODE=build ;;
        --prebuilt) MODE=prebuilt ;;
        --with-runner) RUNNER=1 ;;
        --no-start) START='' ;;
        --yes | -y) ASK='' ;;
        --help | -h) usage; exit 0 ;;
        *) fail "Unknown option $1. See --help." ;;
    esac
    shift
done
[ -t 0 ] || ASK=''

command -v docker >/dev/null || fail 'Docker is not installed: https://docs.docker.com/get-docker/'
docker compose version >/dev/null 2>&1 || fail 'Docker Compose v2 is missing: https://docs.docker.com/compose/install/'
[ -z "$START" ] || docker info >/dev/null 2>&1 || fail 'Docker is not running, or this user may not use it.'
command -v openssl >/dev/null || fail 'openssl is needed to make the secrets.'

# ── .env ─────────────────────────────────────────────────────────────────────

get() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1; }

# Replaces the setting where it stands (also a commented-out one), or adds it.
# Written in place, so the file keeps its permissions.
put() {
    new=$(KEY=$1 VALUE=$2 awk '
        BEGIN { key = ENVIRON["KEY"]; line = key "=" ENVIRON["VALUE"] }
        { rows[NR] = $0
          if (index($0, key "=") == 1) set = NR
          else if (index($0, "# " key "=") == 1 && !off) off = NR }
        END { at = set ? set : off
              for (i = 1; i <= NR; i++) print (i == at ? line : rows[i])
              if (!at) print line }' "$ENV_FILE")
    printf '%s\n' "$new" >"$ENV_FILE"
}

# Not set yet, or still the example's placeholder.
missing() { case $(get "$1") in '' | change-me*) return 0 ;; esac; return 1; }

ask() { # question, default
    [ -n "$ASK" ] || { printf '%s' "$2"; return; }
    printf '%s [%s]: ' "$1" "$2" >&2
    read -r reply || reply=''
    printf '%s' "${reply:-$2}"
}

FIRST=''
if [ ! -f "$ENV_FILE" ]; then
    FIRST=1
    (umask 077 && cp .env.example "$ENV_FILE")
fi
chmod 600 "$ENV_FILE"

# New secrets can't open an old database: its passwords would be lost for good.
NEW=''
for key in POSTGRES_PASSWORD SESSION_SECRET ENCRYPTION_KEY GATEWAY_JWT_SECRET; do
    if missing "$key"; then NEW="$NEW $key"; fi
done
PROJECT=$(POSTGRES_PASSWORD=x GATEWAY_JWT_SECRET=x docker compose -f docker-compose.yml config 2>/dev/null |
    sed -n 's/^name: //p')
VOLUME=${PROJECT:-termi}_postgres-data
if [ -n "$NEW" ] && docker volume inspect "$VOLUME" >/dev/null 2>&1; then
    [ -z "$FIRST" ] || rm "$ENV_FILE"
    fail "There is already a Termi database (volume $VOLUME), but .env lacks:$NEW.
Put back the .env it was set up with. Without its ENCRYPTION_KEY the saved
servers can't be read. To start over and delete that database for good:
  docker volume rm $VOLUME"
fi

if [ -n "$FIRST" ] && [ -z "$URL" ]; then
    URL=$(ask 'Address people will open Termi at' http://localhost:22080)
fi
if [ -n "$URL" ]; then
    URL=${URL%/}
    printf '%s\n' "$URL" | grep -Eq '^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?$' || {
        [ -z "$FIRST" ] || rm "$ENV_FILE"
        fail "$URL is not an address like https://termi.example.com or http://localhost:22080."
    }
    put NEXT_PUBLIC_APP_URL "$URL"
    put ALLOWED_ORIGINS "$URL"
    put NEXT_PUBLIC_GATEWAY_URL "ws${URL#http}/gateway"
    put GATEWAY_PREFIX /gateway
    put GATEWAY_DOMAIN ''
    case $URL in
        https://*) ;; # your own proxy, in front of WEB_PORT
        http://*:*) put WEB_PORT "${URL##*:}" ;;
        *) put WEB_PORT 80 ;;
    esac
fi

if [ -z "$MODE" ]; then
    # An older .env doesn't say: Compose then built from docker-compose.yml.
    case $(get COMPOSE_FILE) in *prebuilt*) MODE=prebuilt ;; *) MODE=build ;; esac
fi
WANTED=docker-compose.prebuilt.yml
[ "$MODE" = prebuilt ] || WANTED=docker-compose.yml
# Leave a list of files the user made alone, as long as it has the right one.
case ":$(get COMPOSE_FILE):" in *":$WANTED:"*) ;; *) put COMPOSE_FILE "$WANTED" ;; esac

for key in $NEW; do
    # The database password becomes part of a URL: letters and digits only.
    case $key in
        POSTGRES_PASSWORD) put "$key" "$(openssl rand -hex 24)" ;;
        *) put "$key" "$(openssl rand -base64 32)" ;;
    esac
done

if [ -n "$RUNNER" ]; then
    put COMPOSE_PROFILES runner
    if missing AGENT_RUNNER_SECRET; then put AGENT_RUNNER_SECRET "$(openssl rand -base64 32)"; fi
    if missing AI_CLI_TOOLS; then put AI_CLI_TOOLS claude,codex; fi
fi

docker compose config --quiet
say "Settings are in $ENV_FILE. Keep a copy of it somewhere safe: without its"
say 'ENCRYPTION_KEY nobody can read the saved servers, not even from a backup.'
[ -n "$START" ] || exit 0

# ── Start ────────────────────────────────────────────────────────────────────

if [ "$MODE" = prebuilt ]; then docker compose pull --ignore-buildable; fi
docker compose up -d --build --remove-orphans

say 'Waiting for Termi to start...'
tries=0
until docker compose exec -T web node -e \
    'fetch("http://127.0.0.1:22080/api/health").then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' \
    >/dev/null 2>&1; do
    tries=$((tries + 1))
    [ "$tries" -lt 60 ] || fail 'It did not start in time. See: docker compose logs web'
    sleep 2
done

URL=$(get NEXT_PUBLIC_APP_URL)
say ''
say "Termi is running. Open $URL and create your account."
case $URL in https://*)
    PORT=$(get WEB_PORT)
    say "Point your HTTPS proxy for that address at port ${PORT:-22080} of this machine." ;;
esac
if [ -z "$(get SMTP_HOST)" ]; then
    say 'No email is set up (SMTP_* in .env), so confirmation links are in the log:'
    say '  docker compose logs web | grep "Verify URL"'
fi
say 'Update later: git pull && ./deploy/setup.sh'
