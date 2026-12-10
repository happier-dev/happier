import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { bootstrapOwnServerReadOnlyDataRoleForHost } from './dataRoleBootstrap';
import type { OwnServerDataQueryNative } from './dataQueryNative';
import { createNativeDatabaseContainerFixture, nativeMysqlImage } from './nativeDatabaseContainer.testkit';

describe('native MySQL read-role bootstrap', () => {
    it('sets up an exact MySQL schema privilege for the server mode', async () => {
        const native: OwnServerDataQueryNative = { async run(request) {
            const sql = Buffer.from(request.stdin).toString();
            if (sql.startsWith('SELECT IF(EXISTS')) {
                return { exitCode: 0, stdout: sql.includes('@@GLOBAL.partial_revokes') ? 'absent\t0' : 'absent',
                    stderr: '', stdoutTruncated: false };
            }
            if (sql.includes('GRANT SELECT, SHOW VIEW')) {
                expect(sql.includes('ON `native\\_fixture`.*')).toBe(true);
            }
            return { exitCode: 0, stdout: '1', stderr: '', stdoutTruncated: false };
        } };
        await bootstrapOwnServerReadOnlyDataRoleForHost({ engine: 'mysql', database: 'native_fixture',
            password: 'fixture-password', signal: new AbortController().signal }, native);
    });

    it.skipIf(!nativeMysqlImage).each([0, 1])('confines the reader to the selected schema with partial_revokes=%i', async partialRevokes => {
        const mysql = await createNativeDatabaseContainerFixture('mysql', nativeMysqlImage!);
        const docker = process.env.HAPPIER_TEST_NATIVE_DATABASE_DOCKER_COMMAND ?? 'docker';
        try {
            await mysql.execute(`SET GLOBAL partial_revokes=${partialRevokes};
                CREATE DATABASE nativeXfixture;
                CREATE TABLE native_fixture.items (id INT PRIMARY KEY);
                INSERT INTO native_fixture.items VALUES (7);
                CREATE TABLE nativeXfixture.items (id INT PRIMARY KEY);`);
            const native: OwnServerDataQueryNative = { async run(request) {
                const env = Object.entries(request.env).flatMap(([key, value]) => ['--env', `${key}=${value}`]);
                const result = spawnSync(docker, ['exec', '-i', ...env, mysql.name, ...request.argv],
                    { input: request.stdin, encoding: 'utf8' });
                return { exitCode: result.status ?? 1, stdout: result.stdout, stderr: result.stderr, stdoutTruncated: false };
            } };
            const input = { engine: 'mysql' as const, database: 'native_fixture', password: 'reader-fixture-password',
                signal: new AbortController().signal };
            const read = (database: string) => native.run({ argv: ['mysql', '--no-defaults', '--protocol=TCP', '--host=127.0.0.1',
                '--user=happier_ro', `--database=${database}`, '--batch', '--skip-column-names'],
                stdin: Buffer.from('SELECT id FROM items;'), env: { MYSQL_PWD: input.password }, signal: input.signal });
            await bootstrapOwnServerReadOnlyDataRoleForHost(input, native);
            await expect(read(input.database)).resolves.toMatchObject({ exitCode: 0, stdout: '7\n' });
            await expect(read('nativeXfixture')).resolves.toMatchObject({ exitCode: 1, stderr: expect.stringContaining('Access denied') });
            // Ordinary re-setup must adopt the same existing exact authority.
            await bootstrapOwnServerReadOnlyDataRoleForHost(input, native);
            await expect(read(input.database)).resolves.toMatchObject({ exitCode: 0, stdout: '7\n' });
        } finally { await mysql.close(); }
    }, 180_000);
});
