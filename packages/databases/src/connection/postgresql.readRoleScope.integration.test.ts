import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { expect, it } from 'vitest';

import { openPostgresqlConnection } from './postgresql.js';

const run = promisify(execFile);
const binaries = process.env.HAPPIER_TEST_POSTGRES_BIN ?? '/usr/lib/postgresql/16/bin';

it('creates an effective read-only login for grantable schemas beside managed schemas', async () => {
    const socket = await mkdtemp(join(tmpdir(), 'dbw-pg-read-scope-'));
    const data = join(socket, 'data');
    const command = (name: string, args: string[]) => run(join(binaries, name), args);
    const address = (user: string) => `postgresql://${user}@localhost/postgres?host=${encodeURIComponent(socket)}`;
    const admin = new Client({ host: socket, user: 'fixture', database: 'postgres' });
    let started = false;
    let writer: Awaited<ReturnType<typeof openPostgresqlConnection>> | undefined;
    let reader: Client | undefined;
    try {
        await command('initdb', ['-D', data, '-A', 'trust', '-U', 'fixture', '--no-locale', '-E', 'UTF8']);
        await command('pg_ctl', ['-D', data, '-l', join(socket, 'postgres.log'), '-o',
            `-c listen_addresses='' -k ${socket}`, '-w', 'start']);
        started = true;
        await admin.connect();
        await admin.query(`
            CREATE ROLE scope_writer LOGIN CREATEROLE;
            GRANT CONNECT ON DATABASE postgres TO scope_writer WITH GRANT OPTION;
            GRANT CREATE ON SCHEMA public TO scope_writer;
            CREATE VIEW public.statistics AS SELECT 31 AS id;
            GRANT SELECT ON public.statistics TO PUBLIC;
            CREATE SCHEMA app AUTHORIZATION scope_writer;
            SET ROLE scope_writer;
            CREATE TABLE public.customers AS SELECT 17 AS id;
            CREATE TABLE app.invoices(id int);
            INSERT INTO app.invoices VALUES (19);
            RESET ROLE;
            CREATE SCHEMA vendor;
            CREATE TABLE vendor.control(id int);
            INSERT INTO vendor.control VALUES (23);
            GRANT USAGE ON SCHEMA vendor TO scope_writer WITH GRANT OPTION;
            GRANT SELECT ON vendor.control TO scope_writer;
            CREATE TABLE vendor.shareable AS SELECT 37 AS id;
            GRANT SELECT ON vendor.shareable TO scope_writer WITH GRANT OPTION;
            CREATE SCHEMA reserved;
            CREATE TABLE reserved.control(id int);
            GRANT USAGE ON SCHEMA reserved TO scope_writer;
            GRANT SELECT ON reserved.control TO scope_writer WITH GRANT OPTION;
        `);

        writer = await openPostgresqlConnection(address('scope_writer'));
        const role = 'happier_ro_0123456789abcdef';
        const plan = await writer.prepareReadRole(role);
        expect(await writer.setupReadRole(plan)).toMatchObject({ ok: true, omittedSchemas: ['reserved', 'vendor'] });

        reader = new Client({ host: socket, user: role, database: 'postgres' });
        await reader.connect();
        expect((await reader.query('SELECT id FROM app.invoices')).rows).toEqual([{ id: 19 }]);
        // The writer owns its tables in public, not the schema everybody may already use.
        expect((await reader.query('SELECT id FROM public.customers')).rows).toEqual([{ id: 17 }]);
        await expect(reader.query('SELECT id FROM vendor.control')).rejects.toMatchObject({ code: '42501' });
        await expect(reader.query('SELECT id FROM vendor.shareable')).rejects.toMatchObject({ code: '42501' });
        await expect(reader.query('SELECT id FROM reserved.control')).rejects.toMatchObject({ code: '42501' });
        await admin.query('SET ROLE scope_writer; CREATE TABLE app.later AS SELECT 29 AS id; RESET ROLE');
        await expect(reader.query('SELECT id FROM app.later')).resolves.toMatchObject({ rows: [{ id: 29 }] });
        await reader.query('SET default_transaction_read_only TO off');
        await expect(reader.query('UPDATE app.invoices SET id = 1')).rejects.toMatchObject({ code: '42501' });

        // Somebody who may read the tables but pass none on gets a refusal, not a login that reads nothing.
        await admin.query('CREATE ROLE only_reader LOGIN CREATEROLE; GRANT USAGE ON SCHEMA app TO only_reader; GRANT SELECT ON app.invoices TO only_reader; DROP TABLE public.customers; DROP VIEW public.statistics');
        const unable = await openPostgresqlConnection(address('only_reader'));
        try {
            await expect(unable.prepareReadRole('happier_ro_0123456789abcdeb')).rejects.toMatchObject({ failure: { code: 'database_read_role_setup_failed' } });
        } finally { await unable.close(); }

        const pending = 'happier_ro_0123456789abcdea';
        const reviewed = await writer.prepareReadRole(pending);
        await admin.query('GRANT SELECT ON vendor.control TO scope_writer WITH GRANT OPTION');
        expect(await writer.setupReadRole(reviewed)).toMatchObject({ ok: false, code: 'database_read_role_plan_changed' });
        expect((await admin.query('SELECT to_regrole($1) IS NULL AS absent', [pending])).rows).toEqual([{ absent: true }]);
    } finally {
        try {
            await Promise.all([reader?.end(), writer?.close(), admin.end()]);
        } finally {
            try {
                if (started) await command('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']);
            } finally {
                await rm(socket, { recursive: true, force: true });
            }
        }
    }
});
