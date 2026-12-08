import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { NativeMysqlFamily } from '@/daemon/local/services/launch/nativeMysqlImage';

export type { NativeMysqlFamily } from '@/daemon/local/services/launch/nativeMysqlImage';
const CLIENT = { mysql: 'mysql', mariadb: 'mariadb' };
const DUMP = { mysql: 'mysqldump', mariadb: 'mariadb-dump' };

/** Password custody stays in the P42-provisioned container environment. */
const NATIVE_MYSQL_ADMIN_PASSWORD = 'MYSQL_PWD="${MYSQL_ROOT_PASSWORD:-${MARIADB_ROOT_PASSWORD:-}}"';

function appCommand(family: NativeMysqlFamily, program: string, args: readonly string[]): readonly string[] {
    const prefix = family === 'mysql' ? 'MYSQL' : 'MARIADB';
    return ['sh', '-c', [
        'set -eu',
        'umask 077',
        'options=$(mktemp)',
        'trap \'rm -f -- "$options"\' EXIT',
        'trap \'exit 1\' HUP INT TERM',
        'case "$' + prefix + '_USER" in *"\n"* | *"$(printf \'\\r\')"*) exit 1;; esac',
        'username=$(printf "%s" "$' + prefix + '_USER" | sed \'s/[\\\\"]/\\\\&/g\')',
        'printf \'[client]\\nuser="%s"\\n\' "$username" > "$options"',
        'program=$1',
        'shift',
        'MYSQL_PWD="$' + prefix + '_PASSWORD" "$program" --defaults-file="$options" "$@"',
    ].join('\n'), 'happier-mysql-client', program, ...(family === 'mysql' ? ['--no-login-paths'] : []),
        '--protocol=TCP', '--host=127.0.0.1', ...args];
}

export function nativeMysqlSqlCommand(input: Readonly<{
    family: NativeMysqlFamily; identity: 'app' | 'root'; database?: string; sql?: string; rawOutput?: boolean;
}>): readonly string[] {
    const args = ['--batch', ...(input.rawOutput === false ? [] : ['--raw']), '--skip-column-names', '--binary-mode', '--unbuffered',
        '--skip-reconnect', '--local-infile=0', '--default-character-set=utf8mb4',
        ...(input.database ? ['--database', input.database] : []),
        ...(input.sql ? ['--execute', input.sql] : [])];
    return input.identity === 'app' ? appCommand(input.family, CLIENT[input.family], args)
        : ['sh', '-c', NATIVE_MYSQL_ADMIN_PASSWORD + ' exec "$@"', 'happier-mysql-guard',
            CLIENT[input.family], '--no-defaults', ...(input.family === 'mysql' ? ['--no-login-paths'] : []),
            '--protocol=SOCKET', '--user=root', ...args];
}

export function nativeMysqlDumpCommand(family: NativeMysqlFamily, database: string): readonly string[] {
    return appCommand(family, DUMP[family], ['--single-transaction', '--quick', '--skip-lock-tables',
        '--hex-blob', '--triggers', '--routines', '--events', '--default-character-set=utf8mb4',
        ...(family === 'mysql' ? ['--no-tablespaces', '--set-gtid-purged=OFF'] : []), '--', database]);
}

export function mysqlBackupRefusal(code: string): never {
    throw new PluginError({ code, message: 'The admitted MySQL-family service could not provide a safe logical backup' });
}

export function nativeMysqlInventorySql(family: NativeMysqlFamily, database: string): string {
    const db = "CONVERT(X'" + Buffer.from(database, 'utf8').toString('hex') + "' USING utf8mb4)";
    return [
        'SELECT JSON_ARRAY(\'version\', VERSION());',
        "SELECT JSON_ARRAY('table',TABLE_NAME,ENGINE) FROM information_schema.TABLES WHERE TABLE_SCHEMA=" + db + " AND TABLE_TYPE<>'VIEW';",
        "SELECT JSON_ARRAY('view',TABLE_NAME,DEFINER) FROM information_schema.VIEWS WHERE TABLE_SCHEMA=" + db + ';',
        "SELECT JSON_ARRAY('trigger',TRIGGER_NAME,DEFINER) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=" + db + ';',
        'SELECT JSON_ARRAY(LOWER(ROUTINE_TYPE),ROUTINE_NAME,DEFINER) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA=' + db + ';',
        "SELECT JSON_ARRAY('event',EVENT_NAME,DEFINER,STATUS) FROM information_schema.EVENTS WHERE EVENT_SCHEMA=" + db + ';',
        "SELECT JSON_ARRAY('cross_schema') FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA=" + db +
            ' AND REFERENCED_TABLE_SCHEMA<>' + db + ' LIMIT 1;',
        ...(family === 'mysql' ? [
            "SELECT JSON_ARRAY('cross_schema') FROM information_schema.VIEW_TABLE_USAGE WHERE VIEW_SCHEMA=" + db +
                ' AND TABLE_SCHEMA<>' + db + ' LIMIT 1;',
            "SELECT JSON_ARRAY('cross_schema') FROM information_schema.VIEW_ROUTINE_USAGE WHERE TABLE_SCHEMA=" + db +
                ' AND SPECIFIC_SCHEMA<>' + db + ' LIMIT 1;',
        ] : []),
    ].join('\n');
}

export function parseNativeMysqlInventory(stdout: string, family: NativeMysqlFamily, principal: string) {
    const objects = { tables: [] as string[], views: [] as string[], triggers: [] as string[],
        procedures: [] as string[], functions: [] as string[], events: [] as string[] };
    const kinds = { table: objects.tables, view: objects.views, trigger: objects.triggers,
        procedure: objects.procedures, function: objects.functions, event: objects.events };
    let version: string | undefined;
    for (const line of stdout.trim().split('\n')) {
        let row: unknown;
        try { row = JSON.parse(line); } catch { return mysqlBackupRefusal('mysql_backup_inventory_unavailable'); }
        if (!Array.isArray(row)) return mysqlBackupRefusal('mysql_backup_inventory_unavailable');
        const [kind, name, attribute, status]: unknown[] = row;
        if (kind === 'cross_schema') return mysqlBackupRefusal('mysql_backup_cross_schema');
        if (kind === 'version' && typeof name === 'string') {
            version = name;
            continue;
        }
        if (typeof kind !== 'string' || !Object.hasOwn(kinds, kind) || typeof name !== 'string' || !name) {
            return mysqlBackupRefusal('mysql_backup_inventory_unavailable');
        }
        if (kind === 'table') {
            if (attribute !== 'InnoDB') return mysqlBackupRefusal('mysql_backup_nontransactional_table');
        } else if (attribute !== principal) return mysqlBackupRefusal('mysql_backup_unsupported_definer');
        if (kind === 'event' && status !== 'DISABLED') return mysqlBackupRefusal('mysql_backup_active_event');
        kinds[kind as keyof typeof kinds].push(name);
    }
    if (!version || !(family === 'mysql' ? /^8\.4\.\d+(?:$|[-+])/u.test(version) && !/mariadb/iu.test(version)
        : /^11\.8\.\d+-MariaDB(?:$|[-+])/u.test(version))) return mysqlBackupRefusal('mysql_backup_engine_unsupported');
    for (const names of Object.values(objects)) names.sort();
    return { version, objects };
}
