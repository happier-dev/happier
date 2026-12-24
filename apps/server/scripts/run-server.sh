#!/bin/sh
set -eu
export HAPPIER_UPDATER_FORWARD_RECOVERY_CAPABILITY=personal-home-update-record-v1

server_binary="${1:-}"
if [ "$#" -gt 1 ]; then
  echo "[entrypoint] Usage: run-server.sh [packaged-server-binary]"
  exit 1
fi
if [ -n "$server_binary" ] && [ ! -x "$server_binary" ]; then
  echo "[entrypoint] Packaged server binary is not executable: $server_binary"
  exit 1
fi

is_false() {
  case "$(printf "%s" "${1:-}" | tr '[:upper:]' '[:lower:]' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')" in
    0|false|no|off) return 0 ;;
    *) return 1 ;;
  esac
}

migrations_enabled=1
if is_false "${RUN_MIGRATIONS:-1}" || is_false "${HAPPIER_STACK_PRISMA_MIGRATE:-1}"; then
  migrations_enabled=0
fi

provider="$(printf "%s" "${HAPPIER_DB_PROVIDER:-${HAPPY_DB_PROVIDER:-postgres}}" | tr '[:upper:]' '[:lower:]' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
flavor="$(printf "%s" "${HAPPIER_SERVER_FLAVOR:-${HAPPY_SERVER_FLAVOR:-full}}" | tr '[:upper:]' '[:lower:]' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
start_script="start"
if [ "$flavor" = "light" ]; then
  start_script="start:light"
fi
schema="prisma/schema.prisma"
should_migrate="1"
case "$provider" in
  ""|"postgres"|"postgresql") provider="postgres"; schema="prisma/schema.prisma" ;;
  "mysql") schema="prisma/mysql/schema.prisma" ;;
  "sqlite")
    schema="prisma/sqlite/schema.prisma"
    if [ -n "$server_binary" ]; then
      should_migrate="0"
    fi
    ;;
  "pglite") schema="prisma/schema.prisma" ;;
  *)
    echo "[entrypoint] Unsupported HAPPY_DB_PROVIDER/HAPPIER_DB_PROVIDER: $provider"
    exit 1
    ;;
esac

export HAPPIER_DB_PROVIDER="$provider"
export HAPPY_DB_PROVIDER="$provider"
export HAPPIER_SERVER_FLAVOR="$flavor"
export HAPPY_SERVER_FLAVOR="$flavor"

# 0.2 kept its secret and files in the image's /data even when another folder was named. Take them over
# once, before anything opens the folder the person named.
adopt_released_relay_data() (
  legacy="$1"
  current="$2"
  if [ "$legacy" -ef "$current" ]; then exit 0; fi

  for name in handy-master-secret.txt files private-files pglite; do
    if [ ! -e "$legacy/$name" ] || [ -e "$current/$name" ]; then continue; fi
    mkdir -p -- "$current"
    stage="$(mktemp -d -- "$current/.relay-upgrade.XXXXXX")"
    if ! cp -a -- "$legacy/$name" "$stage/$name" || ! mv -T -- "$stage/$name" "$current/$name"; then
      rm -rf -- "$stage"
      echo "[entrypoint] Could not copy $legacy/$name to $current. The old data is untouched; free some space or check the permissions, then start again." >&2
      exit 1
    fi
    rmdir -- "$stage"
  done

  if [ -z "$(printf '%s' "${HANDY_MASTER_SECRET:-}" | tr -d '[:space:]')" ] && [ ! -s "$current/handy-master-secret.txt" ] &&
     { [ -s "$current/happier-server-light.sqlite" ] || [ -f "$current/pglite/PG_VERSION" ]; }; then
    echo "[entrypoint] The database in $current has no secret, neither there nor in $legacy. Attach the volume the previous container had at $legacy. If it is gone, set HANDY_MASTER_SECRET to a new long random value; everybody then signs in again." >&2
    exit 1
  fi
)

if [ -n "$server_binary" ]; then
  legacy_relay_data="$(printf '%s' "${HAPPY_SERVER_LIGHT_DATA_DIR:-}" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
  relay_data="$(printf '%s' "${HAPPIER_SERVER_LIGHT_DATA_DIR:-}" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
  case "$legacy_relay_data:$relay_data" in
    /*:/*)
      adopt_released_relay_data "$legacy_relay_data" "$relay_data"
      export HAPPY_SERVER_LIGHT_DATA_DIR="$relay_data"
      ;;
  esac
fi

if [ "$provider" = "sqlite" ]; then
  if [ "$migrations_enabled" = "0" ]; then
    sqlite_auto_migrate="0"
  else
    sqlite_auto_migrate="1"
  fi
  export HAPPIER_SQLITE_AUTO_MIGRATE="$sqlite_auto_migrate"
  export HAPPY_SQLITE_AUTO_MIGRATE="$sqlite_auto_migrate"

  if [ -z "${DATABASE_URL:-}" ] || [ -z "$(printf "%s" "$DATABASE_URL" | tr -d '[:space:]')" ]; then
    data_dir="$(printf "%s" "${HAPPIER_SERVER_LIGHT_DATA_DIR:-${HAPPY_SERVER_LIGHT_DATA_DIR:-}}" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
    if [ -z "$data_dir" ]; then
      echo "[entrypoint] Missing HAPPIER_SERVER_LIGHT_DATA_DIR/HAPPY_SERVER_LIGHT_DATA_DIR (required to derive sqlite DATABASE_URL)"
      exit 1
    fi
    busy_timeout_ms="$(printf "%s" "${HAPPIER_SQLITE_BUSY_TIMEOUT_MS:-${HAPPY_SQLITE_BUSY_TIMEOUT_MS:-30000}}" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
    socket_timeout=""
    case "$busy_timeout_ms" in
      ''|*[!0-9]*)
        echo "[entrypoint] Invalid HAPPIER_SQLITE_BUSY_TIMEOUT_MS/HAPPY_SQLITE_BUSY_TIMEOUT_MS: $busy_timeout_ms"
        exit 1
        ;;
      0) socket_timeout="" ;;
      *) socket_timeout="socket_timeout=$(( (busy_timeout_ms + 999) / 1000 ))" ;;
    esac

    sqlite_connection_limit="$(printf "%s" "${HAPPIER_SQLITE_CONNECTION_LIMIT:-${HAPPY_SQLITE_CONNECTION_LIMIT:-4}}" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
    if [ -n "$sqlite_connection_limit" ]; then
      case "$sqlite_connection_limit" in
        ''|*[!0-9]*|0)
          echo "[entrypoint] Invalid HAPPIER_SQLITE_CONNECTION_LIMIT/HAPPY_SQLITE_CONNECTION_LIMIT: $sqlite_connection_limit"
          exit 1
          ;;
      esac
    fi

    sqlite_query="$socket_timeout"
    if [ -n "$sqlite_connection_limit" ]; then
      if [ -n "$sqlite_query" ]; then
        sqlite_query="${sqlite_query}&connection_limit=${sqlite_connection_limit}"
      else
        sqlite_query="connection_limit=${sqlite_connection_limit}"
      fi
    fi
    DATABASE_URL="file://${data_dir%/}/happier-server-light.sqlite"
    if [ -n "$sqlite_query" ]; then
      DATABASE_URL="${DATABASE_URL}?${sqlite_query}"
    fi
    export DATABASE_URL
  fi
fi

if [ "$should_migrate" = "1" ] && [ "$migrations_enabled" = "1" ]; then
  attempts="${MIGRATIONS_MAX_ATTEMPTS:-30}"
  delay="${MIGRATIONS_RETRY_DELAY_SECONDS:-2}"

  run_migration() {
    if [ -n "$server_binary" ]; then
      "$migration_binary"
    elif [ -n "${HAPPIER_SERVER_BUNDLE_DIR:-}" ]; then
      # Provider migrations resolve the installed workspace exports from source in this image.
      NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--conditions=happier-source --import=/repo/packages/cli-common/registerSourceRuntime.mjs" \
        pnpm --dir apps/server run migrate:deploy
    else
      pnpm --dir apps/server run migrate:deploy
    fi
  }

  exec 3>&1
  i=1
  while [ "$i" -le "$attempts" ]; do
    if [ -n "$server_binary" ]; then
      migration_command="happier-server-migrate"
    else
      migration_command="migrate:deploy"
    fi
    echo "[entrypoint] Running ${migration_command} (${provider}) (attempt $i/$attempts)..."

    if [ -n "$server_binary" ]; then
      migration_binary="$(dirname "$server_binary")/happier-server-migrate"
      if [ ! -x "$migration_binary" ]; then
        echo "[entrypoint] Packaged migration binary is not executable: $migration_binary"
        exit 1
      fi
    fi
    # Show each line when it is written: the migration can ask for a backup before it changes anything.
    out="$({ run_migration 2>&1 && status=0 || status=$?; printf '\n[status]%s\n' "$status"; } | while IFS= read -r line; do
      case "$line" in "[status]"*) ;; *) printf '%s\n' "$line" >&3 ;; esac
      printf '%s\n' "$line"
    done)"
    status="${out##*"[status]"}"
    if [ "$status" -eq 0 ]; then
      break
    fi

    if [ "$provider" = "postgres" ]; then
      if echo "$out" | grep -q "Timed out trying to acquire a postgres advisory lock"; then
        echo "[entrypoint] Advisory lock timeout; retrying in ${delay}s..."
        sleep "$delay"
        i=$((i + 1))
        continue
      fi

    fi

    if echo "$out" | grep -Eq "P1001|Can't reach database server|connection refused|ECONNREFUSED"; then
      echo "[entrypoint] Database not reachable yet; retrying in ${delay}s..."
      sleep "$delay"
      i=$((i + 1))
      continue
    fi

    echo "[entrypoint] Migration failed."
    exit "$status"
  done

  if [ "$i" -gt "$attempts" ]; then
    echo "[entrypoint] Migrations failed after ${attempts} attempts."
    exit 1
  fi
fi

if [ -n "$server_binary" ]; then
  exec "$server_binary"
fi
if [ -n "${HAPPIER_SERVER_BUNDLE_DIR:-}" ]; then
  # Source images run the prebuilt stack source bundle for the selected flavor.
  exec node "${HAPPIER_SERVER_BUNDLE_DIR%/}/${flavor}/apps/server/sources/main.mjs"
fi
exec pnpm --dir apps/server run "$start_script"
