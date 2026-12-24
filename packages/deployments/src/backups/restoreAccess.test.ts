import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { confirmDeploymentRestoreV1, prepareDeploymentRestoreV1,
    type DeploymentRestoreNativeRequestV1, type DeploymentRestoreNativeResultV1 } from './restoreLifecycle.js';

const binaries = process.env.HAPPIER_TEST_POSTGRES_BIN ?? '/usr/lib/postgresql/16/bin';
const complete = (stdout = '') => ({ kind: 'completed', exitCode: 0, stdout, stdoutTruncated: false } as const);

// PostgreSQL itself decides who may do what. The test owns this cluster and its socket.
it.skipIf(!existsSync(join(binaries, 'initdb'))).each(['app', 'administrator', 'several', 'administrator with its own tables'] as const)(
    'leaves every login what it could do before, also after a second restore (database owned by: %s)', async owner => {
        const tableOwner = owner === 'administrator with its own tables' ? 'administrator' : 'app';
        const root = await mkdtemp(join(tmpdir(), 'happier-access-pg-'));
        const ctl = (args: string[]) => execFileSync(join(binaries, 'pg_ctl'), ['-D', join(root, 'data'), ...args], { stdio: 'pipe' });
        execFileSync(join(binaries, 'initdb'), ['-D', join(root, 'data'), '-A', 'trust', '-U', 'administrator', '--no-locale'], { stdio: 'pipe' });
        ctl(['-l', join(root, 'server.log'), '-o', `-c listen_addresses= -k ${root}`, '-w', 'start']);
        const environment = (user: string) => ({ ...process.env, PGHOST: root, PGUSER: user });
        const run = (argv: readonly string[], input?: string | Buffer, user = 'administrator', overrides: Readonly<Record<string, string>> = {}) => {
            const result = spawnSync(join(binaries, argv[0]!), argv.slice(1), { input, encoding: 'utf8', env: { ...environment(user), ...overrides } });
            return { ...complete(result.stdout), exitCode: result.status ?? 1, stderr: result.stderr, stderrTruncated: false };
        };
        const query = (user: string, statement: string, database = 'app') =>
            run(['psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', `--dbname=${database}`, '-At', '-c', statement], undefined, user);
        const setup = (user: string, statement: string, database?: string) => {
            const done = query(user, statement, database);
            expect(done.exitCode, done.stderr).toBe(0);
        };
        /** What each login gets when it tries. */
        const attempts = {
            appReads: ['app', 'SELECT count(*) > 0 FROM books'],
            appWrites: ['app', "INSERT INTO books(title) VALUES ('new')"],
            appMigrates: ['app', 'ALTER TABLE books ADD COLUMN extra int; ALTER TABLE books DROP COLUMN extra; CREATE TABLE later(id int); DROP TABLE later'],
            workerWrites: ['worker', "INSERT INTO books(title) VALUES ('worked')"],
            workerCallsFunction: ['worker', 'SELECT read_secret()'],
            workerMigrates: ['worker', 'ALTER TABLE books ADD COLUMN extra int'],
            readerReads: ['reader', 'SELECT count(*) > 0 FROM books'],
            readerReadsOwnRowsOnly: ['reader', 'SELECT string_agg(who, $$,$$) FROM tenants'],
            readerReadsRowsClosedLater: ['reader', 'SELECT string_agg(who, $$,$$) FROM late'],
            readerReadsByOtherRule: ['reader', 'SELECT count(*) FROM rules'],
            readerWrites: ['reader', "UPDATE books SET title = 'mine'"],
            readerReadsSecret: ['reader', 'SELECT * FROM secrets'],
            readerCallsFunction: ['reader', 'SELECT read_secret()'],
            readerCreates: ['reader', 'CREATE TABLE stray(id int)'],
            analystReadsOwnTable: ['analyst', 'SELECT count(*) FROM notes'],
            analystCreates: ['analyst', 'CREATE TABLE draft(id int); DROP TABLE draft'],
            analystReadsSecret: ['analyst', 'SELECT * FROM secrets'],
            analystMigrates: ['analyst', 'ALTER TABLE books ADD COLUMN extra int'],
            strangerConnects: ['stranger', 'SELECT 1'],
            appFindsTablesByName: ['app', 'SHOW search_path'],
            appTenant: ['app', "SELECT current_setting('app.tenant')"],
            readerWaits: ['reader', 'SHOW statement_timeout'],
        } as const;
        const attemptAll = () => Object.fromEntries(Object.entries(attempts).map(([name, [user, statement]]) => {
            const attempt = query(user, statement);
            return [name, attempt.exitCode === 0 ? `ok ${attempt.stdout}`.trim() : 'refused'];
        }));
        let reader: ReturnType<typeof spawn> | undefined;
        try {
            setup('administrator', `
                CREATE ROLE app LOGIN NOINHERIT; CREATE ROLE worker LOGIN; CREATE ROLE reader LOGIN; CREATE ROLE analyst LOGIN; CREATE ROLE stranger LOGIN; CREATE ROLE gone LOGIN;`, 'postgres');
            setup('administrator', `CREATE DATABASE app OWNER ${owner === 'app' ? 'app' : 'administrator'}`, 'postgres');
            setup('administrator', `REVOKE CONNECT, TEMP ON DATABASE app FROM PUBLIC; GRANT CONNECT ON DATABASE app TO app, worker, reader, analyst;
                GRANT TEMP ON DATABASE app TO reader; ALTER DATABASE app SET search_path TO "$user", public, shop;
                ALTER DATABASE app SET app.tenant = 'it''s "ours", all'; ALTER ROLE gone IN DATABASE app SET app.note = 'two\nlines';
                ALTER ROLE stranger IN DATABASE app SET default_transaction_read_only = on; ALTER ROLE reader IN DATABASE app SET statement_timeout = '45s';
                GRANT CREATE ON DATABASE app TO app; REVOKE CREATE ON SCHEMA public FROM PUBLIC; GRANT CREATE ON SCHEMA public TO app, analyst;`);
            setup(tableOwner, `
                CREATE TABLE books(id serial PRIMARY KEY, title text); INSERT INTO books(title) VALUES ('backed up');
                CREATE TABLE secrets(value text); INSERT INTO secrets VALUES ('hidden');
                CREATE TABLE tenants(who text); INSERT INTO tenants VALUES ('reader'), ('somebody else');
                ALTER TABLE tenants ENABLE ROW LEVEL SECURITY; CREATE POLICY own_rows ON tenants USING (who = current_user);
                CREATE SCHEMA shop; CREATE TABLE shop.open_hours(id int); INSERT INTO shop.open_hours VALUES (1);
                GRANT USAGE ON SCHEMA shop TO reader; GRANT SELECT ON shop.open_hours TO reader;
                ALTER POLICY own_rows ON tenants USING (who = current_user AND EXISTS (SELECT 1 FROM shop.open_hours));
                CREATE TABLE late(who text); INSERT INTO late VALUES ('reader'), ('somebody else'); GRANT SELECT ON late TO reader;
                CREATE TABLE rules(who text); INSERT INTO rules VALUES ('reader'), ('somebody else'); GRANT SELECT ON rules TO reader;
                ALTER TABLE rules ENABLE ROW LEVEL SECURITY; CREATE POLICY visible ON rules USING (true);
                CREATE FUNCTION read_secret() RETURNS text LANGUAGE sql SECURITY DEFINER AS 'SELECT value FROM public.secrets';
                REVOKE EXECUTE ON FUNCTION read_secret() FROM PUBLIC; GRANT EXECUTE ON FUNCTION read_secret() TO worker;
                GRANT SELECT, INSERT ON books TO worker; GRANT USAGE ON SEQUENCE books_id_seq TO worker;
                GRANT SELECT ON books, tenants TO reader; GRANT SELECT ON books TO analyst;
                ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;`);
            // Owning a table of its own, or none but a rule for future ones, must not make a login the owner of the rest.
            if (owner !== 'administrator') setup('analyst', "CREATE TABLE notes(value text); INSERT INTO notes VALUES ('kept')");
            setup('reader', 'ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO worker');
            const archive = execFileSync(join(binaries, 'pg_dump'), ['-Fc', '--no-owner', '--no-acl', '--dbname=app'], { env: environment('administrator') });
            // Since the backup: rows that were closed, a stricter rule, and a column that will be gone.
            setup(tableOwner, `ALTER TABLE late ENABLE ROW LEVEL SECURITY; CREATE POLICY own_rows ON late USING (who = current_user);
                ALTER POLICY visible ON rules USING (who = current_user);
                ALTER TABLE books ADD COLUMN price int; GRANT SELECT (price) ON books TO stranger; GRANT SELECT ON books TO gone;`);
            // The owner isn't bound by the rows it closes to others.
            if (owner !== 'administrator') setup('analyst', 'ALTER TABLE notes ENABLE ROW LEVEL SECURITY');
            const before = attemptAll();
            const version = Number(query('administrator', 'SHOW server_version_num').stdout);
            expect(before).toMatchObject({ appMigrates: tableOwner === 'app' ? 'ok' : 'refused', analystReadsSecret: 'refused', analystMigrates: 'refused', workerWrites: 'ok', workerCallsFunction: 'ok hidden', workerMigrates: 'refused',
                readerReadsOwnRowsOnly: 'ok reader', readerReadsRowsClosedLater: 'ok reader', readerReadsByOtherRule: 'ok 1', readerWrites: 'refused', readerCallsFunction: 'refused', strangerConnects: 'refused',
                appFindsTablesByName: 'ok "$user", public, shop', appTenant: 'ok it\'s "ours", all', readerWaits: 'ok 45s' });

            for (const attempt of ['first', 'second']) {
                const source = { kind: 'upload', transferId: attempt, sizeBytes: archive.length,
                    sha256: createHash('sha256').update(archive).digest('hex') } as const;
                const destination = { environmentId: 'target', revision: 1, adapter: 'postgres-v1', service: 'db', database: 'app',
                    stagingDatabase: `happier_${attempt}_stage`, recoveryDatabase: `happier_${attempt}_old`, databaseExists: true,
                    hasMeaningfulData: false, writerServices: ['web'] } as const;
                // A login that is still connected, with a table of its own that lasts as long as its connection.
                const connected = spawn(join(binaries, 'psql'), ['-X', '-q', '--dbname=app', '-At'], { env: environment('reader') });
                reader = connected;
                const ready = new Promise(resolve => connected.stdout.once('data', resolve));
                connected.stdin.write('CREATE TEMP TABLE open_work(id int); SELECT 1;\n');
                await ready;
                const execute = async (request: DeploymentRestoreNativeRequestV1): Promise<DeploymentRestoreNativeResultV1> => {
                    if (request.kind === 'writers') {
                        if (request.operation === 'stop') {
                            const closed = new Promise(resolve => connected.once('close', resolve));
                            connected.stdin.end();
                            await closed;
                        }
                        return complete();
                    }
                    if (request.kind === 'health') return { kind: 'health', status: 'healthy' };
                    if (request.kind === 'integrity') return complete();
                    // A login somebody removes meanwhile costs only its own right.
                    if (request.kind === 'service' && request.stdin?.includes(' TO gone;')) setup('administrator', 'DROP OWNED BY gone; DROP ROLE gone');
                    if (request.kind === 'service') return run(request.argv, request.stdin, undefined, request.environmentOverrides);
                    if (request.kind === 'restoreUpload') return run(request.consumer.argv, archive);
                    throw new Error(`Unexpected effect ${request.kind}`);
                };
                const capture = { source, sourceFormat: 'postgresCustom', destination, signal: new AbortController().signal, execute } as const;
                const prepare = await prepareDeploymentRestoreV1({ ...capture, operationId: attempt });
                const result = await confirmDeploymentRestoreV1({ ...capture, prepare, runProtectedStage: effect => effect() });
                expect(result).toMatchObject({ kind: 'restored', verified: true });
                expect(query('administrator', 'SELECT count(*) FROM books').stdout.trim()).toBe('1');
                // Two logins that owned tables, and no owner of the database to give them to: nobody takes the other's.
                // Before PostgreSQL 16 the same holds for a login that was told not to inherit: it keeps its data, not the ownership.
                const migrates = (owner === 'app' || owner === 'administrator') && version >= 160000;
                // Rows somebody closed after the backup stay closed. A rule belongs to the restored data, so it is named.
                expect(attemptAll()).toEqual({ ...before, readerReadsRowsClosedLater: 'refused', readerReadsByOtherRule: 'ok 2',
                    ...(migrates ? {} : { appMigrates: 'refused' }) });
                // Rules for objects a login creates later hold too.
                if (migrates) {
                    setup('app', "CREATE FUNCTION later() RETURNS int LANGUAGE sql AS 'SELECT 1'");
                    expect(query('reader', 'SELECT later()').exitCode).not.toBe(0);
                    setup('app', 'DROP FUNCTION later()');
                }
                const lost = (result.accessNotRestored ?? []).join('\n');
                const changed = (result.accessNotRestored ?? []).filter(line => !line.includes('no longer owns'));
                expect(changed).toEqual(attempt === 'second' ? [] : [
                    expect.stringMatching(/^TABLE public\.late: .*row level security/u),
                    expect.stringMatching(/^TABLE public\.rules: .*row policies/u),
                    'GRANT SELECT ON TABLE public.books TO gone: 42704',
                    'app.note, set for gone in this database: 42704']);
                expect(query('administrator', 'SELECT count(*) FROM pg_db_role_setting WHERE setdatabase = (SELECT oid FROM pg_database WHERE datname = current_database())').stdout.trim()).toBe('3');
                expect(lost.includes('analyst:')).toBe(attempt === 'first' && owner !== 'administrator');
                expect(lost.includes('app:')).toBe(attempt === 'first' && !migrates && tableOwner === 'app');
            }
        } finally {
            reader?.kill();
            ctl(['-m', 'immediate', '-w', 'stop']);
            await rm(root, { recursive: true, force: true });
        }
    }, 120_000);
