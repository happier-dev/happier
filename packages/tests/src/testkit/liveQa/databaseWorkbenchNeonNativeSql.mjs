import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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
