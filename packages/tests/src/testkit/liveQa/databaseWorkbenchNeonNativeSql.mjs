import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { serializePostgresPassfileEntry } from '../process/postgresPassfile.mjs';

export function queryNeonFixture(address, input) {
    const host = address.hostname;
    const port = address.port || '5432';
    const user = decodeURIComponent(address.username);
    const password = decodeURIComponent(address.password);
    const database = decodeURIComponent(address.pathname.slice(1));
    const line = serializePostgresPassfileEntry({ host, port, database, user, password });
    const directory = mkdtempSync(join(tmpdir(), 'dbw-neon-sql-'));
    const file = join(directory, 'pgpass');
    try {
        writeFileSync(file, line, { mode: 0o600, flag: 'wx' });
        const env = { ...process.env };
        delete env.PGPASSWORD;
        const systemCa = '/etc/ssl/certs/ca-certificates.crt';
        const result = spawnSync('psql', ['-qAtXw', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=sqlstate'], {
            input, encoding: 'utf8', env: { ...env, PGPASSFILE: file, PGHOST: host, PGPORT: port, PGUSER: user,
                PGDATABASE: database, PGSSLMODE: 'verify-full', PGSSLROOTCERT: existsSync(systemCa) ? systemCa : 'system' },
        });
        const state = result.stderr?.match(/ERROR:\s+([0-9A-Z]{5})/u)?.[1];
        assert.equal(result.status, 0, 'Owned Neon native SQL failed' + (state ? ' (SQLSTATE ' + state + ')' : ' (client setup)'));
        return result.stdout.trim();
    } finally {
        if (existsSync(file)) unlinkSync(file);
        rmdirSync(directory);
    }
}

export function prepareNeonCaptureReader(admin, table, seedSql) {
    assert.match(table, /^[a-z][a-z0-9_]*$/u);
    const qualifiedTable = `public.${table}`;
    const password = randomBytes(24).toString('hex');
    queryNeonFixture(admin, `${seedSql}
        CREATE ROLE dbw_capture_reader LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${password}';
        GRANT USAGE ON SCHEMA public TO dbw_capture_reader;
        GRANT SELECT ON ${qualifiedTable} TO dbw_capture_reader;
        ALTER ROLE dbw_capture_reader SET default_transaction_read_only = on;`);

    const reader = new URL(admin);
    reader.username = 'dbw_capture_reader';
    reader.password = password;
    reader.searchParams.set('sslmode', 'verify-full');
    const readOnly = queryNeonFixture(reader, `SELECT current_setting('transaction_read_only') = 'on'
        AND has_table_privilege(current_user, '${qualifiedTable}', 'SELECT')
        AND NOT has_table_privilege(current_user, '${qualifiedTable}', 'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
        AND NOT has_any_column_privilege(current_user, '${qualifiedTable}', 'INSERT,UPDATE,REFERENCES')`);
    assert.equal(readOnly, 't', 'The disposable Capture login can read the fixture table and has no table or column mutation grants');
    return reader;
}
