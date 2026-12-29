import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from 'pg';
import { expect, it } from 'vitest';

import { withDatabaseConnectionLogin } from '../connection.js';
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

        const exactRole = 'happier_ro_0123456789abcdec';
        const exactLogin = { username: exactRole, password: 'Synthetic-trust-read-role-test_123' };
        const exactPlan = await writer.prepareReadRole(exactRole);
        expect(await writer.setupExactReadRole(exactPlan, exactLogin)).toEqual({ ok: true, omittedSchemas: ['reserved', 'vendor'] });
        expect.soft(await writer.setupExactReadRole(exactPlan, exactLogin)).toEqual({ ok: true, omittedSchemas: ['reserved', 'vendor'] });
        expect(await writer.retireReadRole(exactRole)).toEqual({ ok: true });
        expect.soft(await writer.setupExactReadRole(exactPlan, exactLogin)).toEqual({ ok: true, omittedSchemas: ['reserved', 'vendor'] });
        expect(await writer.retireReadRole(exactRole)).toEqual({ ok: true });
        await admin.query(`GRANT UPDATE ON app.invoices TO "${exactRole}"`);
        expect(await writer.setupExactReadRole(exactPlan, exactLogin)).toMatchObject({ ok: false });
        expect((await admin.query('SELECT rolcanlogin FROM pg_roles WHERE rolname = $1', [exactRole])).rows).toEqual([{ rolcanlogin: false }]);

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
}, 60_000);

it('creates and replays an exact PostgreSQL login only when the password and scope still match', async () => {
    const socket = await mkdtemp(join(tmpdir(), 'dbw-pg-read-credential-'));
    const data = join(socket, 'data');
    const command = (name: string, args: string[]) => run(join(binaries, name), args);
    const role = 'happier_ro_0123456789abcdef';
    const password = 'Synthetic-read-role-test-credential_123';
    const ownerPassword = 'Synthetic-owner-fixture-credential_456';
    const address = `postgresql://fixture:${ownerPassword}@localhost/postgres?host=${encodeURIComponent(socket)}`;
    const owner = new Client({ host: socket, user: 'fixture', password: ownerPassword, database: 'postgres' });
    let started = false;
    let writer: Awaited<ReturnType<typeof openPostgresqlConnection>> | undefined;
    try {
        const passwordFile = join(socket, 'password');
        await writeFile(passwordFile, ownerPassword, { mode: 0o600 });
        await command('initdb', ['-D', data, '-A', 'scram-sha-256', '-U', 'fixture', '--no-locale', '-E', 'UTF8', '--pwfile', passwordFile]);
        await command('pg_ctl', ['-D', data, '-l', join(socket, 'postgres.log'), '-o',
            `-c listen_addresses='' -c log_statement=all -k ${socket}`, '-w', 'start']);
        started = true;
        await owner.connect();
        await owner.query('CREATE TABLE public.rows(id int)');
        writer = await openPostgresqlConnection(address);
        const plan = await writer.prepareReadRole(role);
        expect(await writer.setupExactReadRole(plan, { username: role, password })).toEqual({ ok: true });
        expect(await writer.setupExactReadRole(plan, { username: role, password })).toEqual({ ok: true });
        expect(await writer.setupExactReadRole(plan, { username: role, password: 'Wrong-password-123' })).toMatchObject({ ok: false, status: 'failed' });
        const reader = new Client({ host: socket, user: role, password, database: 'postgres' });
        try {
            await reader.connect();
            expect((await reader.query('SELECT id FROM public.rows')).rows).toEqual([]);
        } finally { await reader.end(); }
        await owner.query(`GRANT UPDATE ON public.rows TO "${role}"`);
        expect(await writer.setupExactReadRole(plan, { username: role, password })).toMatchObject({ ok: false, code: 'database_read_role_not_read_only' });
        const refusedRole = 'happier_ro_0123456789abcdeb';
        await owner.query('GRANT UPDATE ON public.rows TO PUBLIC');
        const refused = await writer.prepareReadRole(refusedRole);
        expect(await writer.setupExactReadRole(refused, { username: refusedRole, password })).toMatchObject({
            ok: false, code: 'database_read_role_not_read_only', effectAttempted: false,
        });
        expect((await owner.query('SELECT to_regrole($1) IS NULL AS absent', [refusedRole])).rows).toEqual([{ absent: true }]);
        const logged = await readFile(join(socket, 'postgres.log'), 'utf8');
        expect(logged.includes(`CREATE ROLE "${role}"`)).toBe(true);
        expect(logged.includes(password)).toBe(false);
    } finally {
        try {
            await Promise.all([writer?.close(), owner.end()]);
        } finally {
            try {
                if (started) await command('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']);
            } finally { await rm(socket, { recursive: true, force: true }); }
        }
    }
}, 60_000);

it('rotates a verified PostgreSQL reader only when server logging keeps passwords private', async () => {
    const socket = await mkdtemp(join(tmpdir(), 'dbw-pg-read-verified-'));
    const data = join(socket, 'data');
    const certificate = join(socket, 'server.crt');
    const key = join(socket, 'server.key');
    const command = (name: string, args: string[]) => run(join(binaries, name), args);
    const portProbe = createServer();
    await new Promise<void>((resolve, reject) => {
        portProbe.once('error', reject);
        portProbe.listen(0, '127.0.0.1', resolve);
    });
    const address = portProbe.address();
    await new Promise<void>((resolve, reject) => portProbe.close(error => error ? reject(error) : resolve()));
    if (typeof address !== 'object' || address === null) throw new Error('Expected TCP address for PostgreSQL fixture');
    const { port } = address;
    const owner = new Client({ host: socket, port, user: 'fixture', database: 'postgres' });
    const url = `postgresql://verified_writer@127.0.0.1:${port}/postgres`;
    const role = 'happier_ro_0123456789abcdef';
    const login = { username: role, password: 'Synthetic-verified-read-role-test_123' };
    let started = false;
    let writer: Awaited<ReturnType<typeof openPostgresqlConnection>> | undefined;
    try {
        await run('openssl', ['req', '-new', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
            '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-out', certificate, '-keyout', key]);
        await command('initdb', ['-D', data, '-A', 'trust', '-U', 'fixture', '--no-locale', '-E', 'UTF8']);
        const auth = join(data, 'pg_hba.conf');
        await writeFile(auth, `hostssl all ${role} 127.0.0.1/32 scram-sha-256\n` + await readFile(auth, 'utf8'));
        await command('pg_ctl', ['-D', data, '-l', join(socket, 'postgres.log'), '-o',
            `-k ${socket} -p ${port} -c listen_addresses=127.0.0.1 -c ssl=on -c ssl_cert_file=${certificate} -c ssl_key_file=${key} ` +
            '-c log_statement=all -c log_parameter_max_length=-1 -c log_parameter_max_length_on_error=-1', '-w', 'start']);
        started = true;
        await owner.connect();
        await owner.query(`
            CREATE ROLE verified_writer LOGIN CREATEROLE;
            GRANT CONNECT ON DATABASE postgres TO verified_writer WITH GRANT OPTION;
            GRANT CREATE ON SCHEMA public TO verified_writer;
            SET ROLE verified_writer;
            CREATE TABLE public.rows(id int);
            RESET ROLE;
        `);
        const tls = { ca: await readFile(certificate, 'utf8') };
        writer = await openPostgresqlConnection(url, undefined, { tls });
        const plan = await writer.prepareReadRole(role);
        expect(await writer.setupExactReadRole(plan, login)).toMatchObject({
            ok: false, code: 'database_read_role_password_logging', effectAttempted: false,
        });
        expect((await owner.query('SELECT to_regrole($1) IS NULL AS absent', [role])).rows).toEqual([{ absent: true }]);

        await writer.close();
        await owner.query('ALTER ROLE verified_writer SET log_parameter_max_length TO 0');
        writer = await openPostgresqlConnection(url, undefined, { tls });
        expect(await writer.setupExactReadRole(plan, login)).toEqual({ ok: true });
        expect(await writer.setupExactReadRole(plan, login)).toEqual({ ok: true });
        expect(await writer.setupExactReadRole(plan, { ...login, password: 'Wrong-verified-password_123' })).toMatchObject({
            ok: false, status: 'failed',
        });
        const connectReader = (password: string) => openPostgresqlConnection(
            withDatabaseConnectionLogin(url, role, password), undefined, { tls });
        const reader = await connectReader(login.password);
        try {
            expect(await reader.verifyReadRole()).toEqual({ ok: true });
            expect(await writer.retireReadRole(role, undefined, { remove: true })).toEqual({ ok: true });
            await expect(connectReader(login.password)).rejects.toMatchObject({ code: '28000' });
            const replacementPassword = 'Synthetic-fresh-verified-role-test_123';
            expect(await writer.setupExactReadRole(plan, { ...login, password: replacementPassword })).toEqual({ ok: true });
            await expect(connectReader(login.password)).rejects.toMatchObject({ code: '28P01' });
            const replacement = await connectReader(replacementPassword);
            try { expect(await replacement.verifyReadRole()).toEqual({ ok: true }); }
            finally { await replacement.close(); }
        } finally { await reader.close(); }
        const logged = await readFile(join(socket, 'postgres.log'), 'utf8');
        expect(logged.includes("set_config('happier.read_role_password'")).toBe(true);
        expect(logged.includes("CREATE ROLE " + JSON.stringify(role))).toBe(true);
        expect(logged.includes(login.password)).toBe(false);
        expect(logged.includes('Wrong-verified-password_123')).toBe(false);
    } finally {
        try {
            await Promise.all([writer?.close(), owner.end()]);
        } finally {
            try {
                if (started) await command('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']);
            } finally { await rm(socket, { recursive: true, force: true }); }
        }
    }
}, 60_000);
