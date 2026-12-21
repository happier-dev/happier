#!/usr/bin/env bash
set -Eeuo pipefail

# Reuse the official image's database setup and socket-only startup. Its main
# entrypoint resolves POSTGRES_PASSWORD_FILE into an exported password.
source /usr/local/bin/docker-entrypoint.sh
docker_create_db_directories
if [[ ! -s "$PGDATA/PG_VERSION" ]]; then
  password_file=$(mktemp)
  trap 'rm -f -- "$password_file"' EXIT
  install -m 0600 -o postgres -g postgres /run/secrets/dbw-postgres-password "$password_file"
  gosu postgres bash -s -- "$password_file" "$@" <<'SETUP'
set -Eeuo pipefail
source /usr/local/bin/docker-entrypoint.sh
password_file=$1
shift
initdb --username="$POSTGRES_USER" --pwfile="$password_file" --auth-local=trust --auth-host=scram-sha-256
rm -- "$password_file"
pg_setup_hba_conf postgres "$@"
DATABASE_ALREADY_EXISTS=
docker_temp_server_start postgres "$@"
trap docker_temp_server_stop EXIT
docker_setup_db
docker_process_init_files /docker-entrypoint-initdb.d/*
SETUP
  trap - EXIT
fi
exec gosu postgres postgres "$@"
