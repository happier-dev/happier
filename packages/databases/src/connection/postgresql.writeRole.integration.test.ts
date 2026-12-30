import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { DatabaseOperationInputV1 } from '@happier-dev/plugin-sdk/database';
import { Client } from 'pg';
import { expect, it } from 'vitest';
import { openPostgresqlConnection } from './postgresql.js';

const run = promisify(execFile);
const binaries = process.env.HAPPIER_DATABASE_STATS_POSTGRES_BIN ?? '';
const target = { kind: 'connection', ownerAccountId: 'account', connectionId: 'fixture' } as const;

it.skipIf(!binaries)('uses one write-role setup request and restores the session after commit or refusal', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dbw-pg-writer-'));
    const data = join(directory, 'data');
    const log = join(directory, 'postgres.log');
    const admin = new Client({ host: directory, user: 'fixture', database: 'postgres' });
    let started = false;
    try {
        await run(join(binaries, 'initdb'), ['-D', data, '-A', 'trust', '-U', 'fixture', '--no-locale', '-E', 'UTF8']);
        await run(join(binaries, 'pg_ctl'), ['-D', data, '-l', log, '-o',
            `-c listen_addresses='' -c log_statement=all -k ${directory}`, '-w', 'start']);
        started = true;
        await admin.connect();
        await admin.query(`
            CREATE ROLE writer_login LOGIN NOINHERIT;
            CREATE ROLE "admitted writer";
            GRANT "admitted writer" TO writer_login;
            CREATE SEQUENCE write_steps;
            CREATE TABLE writes (author text NOT NULL DEFAULT current_user CHECK (author <> 'invalid'));
            GRANT INSERT, SELECT ON writes TO "admitted writer";
            GRANT USAGE ON SEQUENCE write_steps TO "admitted writer";
        `);
        const connection = await openPostgresqlConnection(
            `postgresql://writer_login@localhost/postgres?host=${encodeURIComponent(directory)}`,
            undefined, { writeRoleSetupSql: `SELECT 'admitted writer'` },
        );
        try {
            const write = { operation: 'statement.run', target, mode: 'write', executionMode: 'transaction', statements: [{
                sql: 'INSERT INTO writes DEFAULT VALUES RETURNING author', parameters: [],
            }] } satisfies DatabaseOperationInputV1;
            const login = { operation: 'statement.run', target, mode: 'read', statement: {
                sql: 'SELECT current_user::text', parameters: [],
            } } satisfies DatabaseOperationInputV1;
            const assertLogin = async () => expect(await connection.execute(login)).toMatchObject({
                ok: true, results: [{ rows: [{ cells: [{ value: 'writer_login' }] }] }],
            });
            await assertLogin();
            const logOffset = (await readFile(log)).length;
            expect(await connection.execute(write)).toMatchObject({
                ok: true, results: [{ rows: [{ cells: [{ value: 'admitted writer' }] }] }],
            });
            // The server logs each simple Query and each extended Execute once.
            const writeLog = (await readFile(log)).subarray(logOffset).toString();
            const requests = writeLog.match(/LOG:\s+(?:statement:|execute [^:]+:)/gu);
            expect.soft(requests).toHaveLength(3);
            await assertLogin();

            await expect(connection.execute({ ...write, statements: [
                { sql: "INSERT INTO writes (author) VALUES (nextval('write_steps')::text)", parameters: [] },
                { sql: "INSERT INTO writes (author) VALUES ('invalid')", parameters: [] },
            ] })).resolves.toMatchObject({ ok: false, code: 'database_engine_error', cause: { code: '23514' } });
            await assertLogin();
            expect((await admin.query('SELECT author FROM writes')).rows).toEqual([{ author: 'admitted writer' }]);
            expect((await admin.query('SELECT last_value, is_called FROM write_steps')).rows)
                .toEqual([{ last_value: '1', is_called: true }]);

            await admin.query('REVOKE "admitted writer" FROM writer_login');
            await expect(connection.execute(write)).resolves.toMatchObject({
                ok: false, code: 'database_engine_error', cause: { code: '42501' },
            });
            await assertLogin();
            expect((await admin.query('SELECT author FROM writes')).rows).toEqual([{ author: 'admitted writer' }]);
        } finally {
            await connection.close();
        }
    } finally {
        try { await admin.end(); }
        finally {
            if (started) await run(join(binaries, 'pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop']);
            await rm(directory, { recursive: true, force: true });
        }
    }
}, 30_000);
