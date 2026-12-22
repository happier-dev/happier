import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { EXTENDED_DB_OWNER_LABEL, extendedDbOwnerToken } from '../../../scripts/extended-db-docker.ownership.mjs';
import { parseDockerPortLine, sanitizeDockerEnv } from '../../../scripts/extended-db-docker.plan.mjs';
import { waitFor } from '../timing';

const run = promisify(execFile);

export async function startDatabaseWorkbenchMysql(testDir: string, reportCleanupFailure: () => void) {
    const password = randomBytes(18).toString('hex');
    const envFile = join(testDir, 'mysql.env');
    await writeFile(envFile, `MYSQL_USER=dbw\nMYSQL_DATABASE=dbwqa\nMYSQL_PASSWORD=${password}\nMYSQL_ROOT_PASSWORD=${randomBytes(18).toString('hex')}\n`,
        { mode: 0o600, flag: 'wx' });
    const env = sanitizeDockerEnv(process.env);
    const docker = (args: string[]) => run('docker', args, { env });
    const { stdout } = await docker(['run', '--pull=never', '--rm', '--memory=1g', '--cpus=2', '-d',
        '--name', `dbw-mysql-${randomUUID()}`, '--label', `${EXTENDED_DB_OWNER_LABEL}=${extendedDbOwnerToken()}`,
        '--env-file', envFile, '-p', '127.0.0.1::3306', 'mysql:8.4']);
    const container = stdout.trim();
    const stop = () => docker(['stop', container]);
    const sql = (statement: string) => docker(['exec', container, 'sh', '-c',
        'MYSQL_PWD="$MYSQL_PASSWORD" exec mysql -h127.0.0.1 -udbw dbwqa -Ns -e "$1"', 'mysql', statement]);
    const sqlAsRoot = (statement: string) => docker(['exec', container, 'sh', '-c',
        'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot dbwqa -Ns -e "$1"', 'mysql', statement]);
    try {
        await waitFor(async () => {
            await sql('SELECT 1');
            return true;
        }, { context: 'disposable MySQL accepts logins', timeoutMs: 120_000, intervalMs: 250 });
        const binding = await docker(['port', container, '3306/tcp']);
        const { host, port } = parseDockerPortLine(binding.stdout);
        assert.equal(host, '127.0.0.1');
        return { url: `mysql://dbw:${password}@${host}:${port}/dbwqa`, sql, sqlAsRoot, stop };
    } catch (error) {
        await stop().catch(reportCleanupFailure);
        throw error;
    }
}
