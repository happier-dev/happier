/** Password custody stays in the P42-provisioned container environment and is written to a 0600 temp file. */
function mongoCommand(program: 'mongodump' | 'mongorestore', args: readonly string[]): readonly string[] {
    return ['sh', '-c', [
        'set -eu',
        'umask 077',
        'program=$1',
        'shift',
        'if [ -n "${MONGO_INITDB_ROOT_USERNAME:-}" ]; then',
        '  config=$(mktemp)',
        '  trap \'rm -f -- "$config"\' EXIT',
        '  trap \'exit 1\' HUP INT TERM',
        '  case "${MONGO_INITDB_ROOT_PASSWORD:-}" in *"\n"* | *"$(printf \'\\r\')"*) exit 1;; esac',
        '  password=$(printf "%s" "${MONGO_INITDB_ROOT_PASSWORD:-}" | sed \'s/[\\\\"]/\\\\&/g\')',
        '  printf \'password: "%s"\\n\' "$password" > "$config"',
        '  "$program" --host=127.0.0.1 --authenticationDatabase=admin --username="$MONGO_INITDB_ROOT_USERNAME" --config="$config" "$@"',
        'else',
        '  "$program" --host=127.0.0.1 "$@"',
        'fi',
    ].join('\n'), 'happier-mongo-client', program, ...args];
}

export function nativeMongoDumpCommand(database: string): readonly string[] {
    return mongoCommand('mongodump', ['--archive', '--gzip', `--db=${database}`]);
}

export function nativeMongoRestoreCommand(database: string): readonly string[] {
    return mongoCommand('mongorestore', ['--archive', '--gzip', '--drop', `--nsInclude=${database}.*`]);
}
