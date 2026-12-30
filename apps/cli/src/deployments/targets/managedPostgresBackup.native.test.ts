import '@happier-dev/protocol';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { admitServiceCommandContainerForHost } from '@/daemon/local/services/launch/serviceCommandContainer';
import { admitNativeServiceCommandForHost, admitServiceCommandStreamForHost, executeAdmittedServiceCommand } from '@/daemon/local/services/launch/serviceCommand';
import { machineNativeEffectAdmission, type MachineNativeEffectContext } from '@/daemon/local/services/launch/machineNativeEffectAdmission';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createNativePostgresqlFixture, nativePostgresqlAvailable } from './ownServer/nativePostgresql.testkit';
import { createOwnServerNativeRuntime } from './ownServer/nativeRuntime';
import { buildManagedPostgresDockerClientArgs, prepareManagedPostgresLibpqEnv, restoreManagedPostgresArchive } from './managedPostgresBackup';

// Match the native PostgreSQL fixture's major, as managed links do in production.
const image = 'postgres:16';
const docker = process.env.HAPPIER_TEST_DOCKER_EXECUTABLE;
const liveClientRequested = process.platform === 'linux' && docker !== undefined;
afterEach(() => vi.unstubAllEnvs());

it.skipIf(!nativePostgresqlAvailable)('lets an app keep reading its table after the managed restore replaced it', async () => {
    await withTempDir('managed-pg-rights-', async root => {
        const database = await createNativePostgresqlFixture(root);
        const redaction = createProviderRedactionLease({ values: [] });
        const signal = new AbortController().signal;
        const connectionString = database.connectionString('postgres');
        const archive = join(root, 'archive.pg');
        const tool = (name: string) => join(dirname(database.psqlPath), name);
        try {
            await database.execute("CREATE ROLE shop_app LOGIN; CREATE TABLE orders(note text); INSERT INTO orders VALUES ('backed up'); GRANT SELECT ON orders TO shop_app");
            execFileSync(tool('pg_dump'), ['-Fc', '--no-owner', '--no-acl', '-f', archive, connectionString]);
            await database.execute("UPDATE orders SET note = 'changed'");
            const restored = await machineNativeEffectAdmission.run({ operation: { operationId: randomUUID(), kind: 'restore' }, keys: [] }, context => {
                const native = (command: string, args: string[]) => admitNativeServiceCommandForHost({ context, signal, async assertCurrent() {},
                    async launch() { return { command, args, env: {}, secretRedactionLease: redaction, release() {} }; } });
                return restoreManagedPostgresArchive({ connectionString }, async () => admitServiceCommandStreamForHost({
                    producer: native(process.execPath, ['-e', 'require("node:fs").createReadStream(process.argv[1]).pipe(process.stdout)', archive]),
                    consumer: native(tool('pg_restore'), ['--no-owner', '--no-acl', '--clean', '--if-exists', '--exit-on-error', '--single-transaction',
                        `--dbname=${connectionString}`]),
                }));
            });
            expect(restored).toMatchObject({ kind: 'completed', exitCode: 0 });
            await expect(database.execute('SET ROLE shop_app; SELECT note FROM orders')).resolves.toMatchObject({ stdout: expect.stringContaining('backed up') });
        } finally {
            redaction.close();
            await database.close();
        }
    });
}, 60_000);

it.skipIf(!liveClientRequested).each(['scoped', 'unscoped'] as const)(
    'preserves existing schemas and creates missing ones from the %s PostgreSQL 17 archive', async scope => {
        await withTempDir('managed-pg-schema-', async root => {
            const tools = join(root, 'bin');
            await mkdir(tools);
            await symlink(docker!, join(tools, 'docker'));
            vi.stubEnv('PATH', `${tools}${delimiter}${process.env.PATH ?? ''}`);
            const signal = AbortSignal.timeout(45_000);
            const runtime = createOwnServerNativeRuntime({ cwd: root, signal,
                nativeIoSignal: new AbortController().signal, isCurrent: () => !signal.aborted });
            const helperIds: string[] = [];
            const io = { ...runtime.nativeIo, async run(input: Parameters<typeof runtime.nativeIo.run>[0]) {
                const result = await runtime.nativeIo.run(input);
                if (input.args[0] === 'create' && result.exitCode === 0) helperIds.push(result.stdout.trim());
                return result;
            } };
            const run = (args: string[], input?: string | Buffer) =>
                execFileSync(docker!, args, { input, stdio: ['pipe', 'pipe', 'ignore'] });
            const id = run(['run', '-d', '--rm', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust',
                '-p', '127.0.0.1::5432', 'postgres:17']).toString().trim();
            const archive = join(root, 'archive.pg');
            const redaction = createProviderRedactionLease({ values: [] });
            try {
                while (spawnSync(docker!, ['exec', id, 'pg_isready', '-h', '127.0.0.1'], { stdio: 'ignore' }).status !== 0) {
                    signal.throwIfAborted();
                    await new Promise(resolve => setTimeout(resolve, 100));
                }
                const sql = (statement: string, database = 'app') => run(['exec', '-i', id, 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1',
                    '-U', 'postgres', '-d', database], statement).toString().trim();
                sql('CREATE ROLE "owner with spaces" LOGIN; CREATE ROLE reader; CREATE DATABASE app OWNER "owner with spaces";', 'postgres');
                sql(`DROP SCHEMA public; CREATE SCHEMA public AUTHORIZATION "owner with spaces";
                    ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT SELECT ON TABLES TO reader;
                    GRANT USAGE ON SCHEMA public TO reader;
                    SET ROLE "owner with spaces";
                    CREATE SCHEMA "Report "" One"; CREATE SCHEMA "Archive "" One";
                    CREATE SCHEMA a; CREATE SCHEMA "a b"; CREATE SCHEMA aa;
                    CREATE TABLE "a b".kept (id integer); INSERT INTO "a b".kept VALUES (11);
                    CREATE TABLE "Report "" One".orders (id integer PRIMARY KEY);
                    INSERT INTO "Report "" One".orders VALUES (1);
                    CREATE TABLE "Archive "" One".archived (id integer);
                    INSERT INTO "Archive "" One".archived VALUES (7);
                    CREATE TABLE public.orders (id integer PRIMARY KEY); INSERT INTO public.orders VALUES (2);
                    CREATE EXTENSION hstore;`);
                const dump = run(['exec', id, 'pg_dump', '-U', 'owner with spaces', '-d', 'app', '-Fc', '--no-owner', '--no-acl',
                    ...(scope === 'scoped' ? ['--schema="public"', '--schema="Report "" One"', '--schema="Archive "" One"',
                        '--schema="a"', '--schema="a b"', '--schema="aa"', '--extension=hstore'] : [])]);
                const schemaRights = () => sql("SELECT oid, nspacl FROM pg_namespace WHERE nspname = 'public'");
                const publicBefore = schemaRights();
                expect(publicBefore).toContain('reader=U');
                const defaultAcl = () => sql("SELECT defaclacl FROM pg_default_acl WHERE defaclnamespace = 'public'::regnamespace");
                const grants = defaultAcl();
                const port = run(['port', id, '5432/tcp']).toString().trim().split(':').at(-1);
                const connectionString = `postgresql://owner%20with%20spaces@127.0.0.1:${port}/app`;
                const relay = (context: MachineNativeEffectContext) =>
                    admitNativeServiceCommandForHost({ context, signal, async assertCurrent() { signal.throwIfAborted(); },
                        async launch() { return { command: process.execPath,
                            args: ['-e', 'require("node:fs").createReadStream(process.argv[1]).pipe(process.stdout)', archive],
                            env: {}, secretRedactionLease: redaction, release() {} }; } });
                const env = { PGHOST: '127.0.0.1', PGPORT: port!, PGUSER: 'owner with spaces', PGDATABASE: 'app' };
                const stdinPreamble = Buffer.from('*:*:*:*:test-only\n');
                const restore = async (data: Buffer) => {
                    await writeFile(archive, data);
                    return machineNativeEffectAdmission.run({ operation: { operationId: randomUUID(), kind: 'restore' }, keys: [] }, context => {
                        const assertCurrent = async () => { signal.throwIfAborted(); };
                        const name = `happier-pg-schema-test-${randomUUID()}`;
                        const [command, ...args] = buildManagedPostgresDockerClientArgs({
                            name, image: 'postgres:17', toolName: 'pg_restore', envNames: Object.keys(env),
                            argv: ['--no-owner', '--no-acl', '--clean', '--if-exists', '--exit-on-error', '--single-transaction', '--dbname=postgresql:///'],
                        });
                        return restoreManagedPostgresArchive({ connectionString }, async () => admitServiceCommandStreamForHost({
                            producer: relay(context),
                            consumer: await admitServiceCommandContainerForHost({
                                context, signal, assertCurrent, cwd: root, name, env, stdinPreamble, secretValues: ['test-only'],
                                createArgs: [command!, '--network=host', ...args],
                            }, { exec: runtime.exec, io }),
                        }));
                    });
                };
                const assertRestored = async () => {
                    const result = await restore(dump);
                    if (result.kind === 'interrupted') {
                        const error = result.error;
                        throw new Error(`Restore interrupted by ${error instanceof Error ? error.name : typeof error} (${error && typeof error === 'object' && 'code' in error ? error.code : 'unknown'}): ${error instanceof Error ? error.stack?.split('\n')[1] : ''}`);
                    }
                    expect(result).toMatchObject({ kind: 'completed', exitCode: 0 });
                    expect(result).not.toHaveProperty('accessNotRestored');
                };
                if (scope === 'scoped') {
                    await assertRestored();
                    expect(defaultAcl()).toBe(grants);
                    expect(schemaRights()).toBe(publicBefore);
                }
                sql(`SET ROLE "owner with spaces"; UPDATE public.orders SET id = 9;
                    UPDATE "Report "" One".orders SET id = 8; CREATE TABLE "Report "" One".later (id integer);
                    INSERT INTO "Report "" One".later VALUES (3); DROP SCHEMA "Archive "" One" CASCADE;
                    DROP SCHEMA "a b" CASCADE; DROP SCHEMA aa;
                    CREATE SCHEMA "Line break
Archive "" One";`);
                await assertRestored();
                expect(sql(`SELECT id FROM public.orders UNION ALL SELECT id FROM "Report "" One".orders
                    UNION ALL SELECT id FROM "Report "" One".later UNION ALL SELECT id FROM "Archive "" One".archived
                    UNION ALL SELECT id FROM "a b".kept ORDER BY 1`)).toBe('1\n2\n3\n7\n11');
                expect(sql("SELECT nspname FROM pg_namespace WHERE nspname IN ('a', 'a b', 'aa') ORDER BY 1")).toBe('a\na b\naa');
                expect(sql("SELECT extname FROM pg_extension WHERE extname = 'hstore'")).toBe('hstore');
                expect(defaultAcl()).toBe(grants);
                expect(schemaRights()).toBe(publicBefore);
                sql('UPDATE public.orders SET id = 9');
                await expect(restore(dump.subarray(0, dump.length - 25))).resolves.toMatchObject({ kind: 'completed', exitCode: 1 });
                expect(sql('SELECT id FROM public.orders')).toBe('9');
                sql('CREATE TABLE public.later_with_fk (order_id integer REFERENCES public.orders(id));');
                await expect(restore(dump)).resolves.toMatchObject({ kind: 'completed', exitCode: 1 });
                expect(sql('SELECT id FROM public.orders')).toBe('9');
            } finally {
                redaction.close();
                for (const helperId of helperIds) spawnSync(docker!, ['container', 'rm', '-f', '-v', helperId], { stdio: 'ignore' });
                spawnSync(docker!, ['container', 'rm', '-f', '-v', id], { stdio: 'ignore' });
                await runtime.settleNative();
            }
        });
    }, 60_000);

it.skipIf(!liveClientRequested)('retains the official PostgreSQL helper, keeps its password out of Docker metadata, and restores binary rows', async () => {
    if (!docker || !isAbsolute(docker) || !nativePostgresqlAvailable || !existsSync('/usr/bin/openssl')) {
        throw new Error('The official PostgreSQL replay requires an absolute Docker executable, PostgreSQL 16 binaries, and OpenSSL');
    }
    expect(spawnSync(docker, ['image', 'inspect', image], { stdio: 'ignore' }).status).toBe(0);
    await withTempDir('managed-pg-native-', async root => {
        const tools = join(root, 'bin');
        await mkdir(tools);
        // The CLI test setup isolates PATH. Opt just this fixture into the approved Docker executable.
        await symlink(docker, join(tools, 'docker'));
        const certPath = join(root, 'fixture.crt');
        const keyPath = join(root, 'fixture.key');
        execFileSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
            '-subj', '/CN=localhost', '-out', certPath, '-keyout', keyPath], { stdio: 'ignore' });
        const [certificate, key] = await Promise.all([readFile(certPath, 'utf8'), readFile(keyPath, 'utf8')]);
        const database = await createNativePostgresqlFixture(root, undefined, { certificate, key });
        const password = 'native-test:pass\\word';
        const wrongPassword = 'native-test:wrong\\pass';
        const prepared = (value: string) => prepareManagedPostgresLibpqEnv({
            connectionString: `postgresql://fixture:${encodeURIComponent(value)}@127.0.0.1:${database.port}/%2A`,
            tls: { trust: 'encrypted_unverified' },
        });
        const good = await prepared(password);
        const wrong = await prepared(wrongPassword);
        const redaction = createProviderRedactionLease({ values: [...good.secretValues, ...wrong.secretValues] });
        const abort = new AbortController();
        vi.stubEnv('PATH', `${tools}${delimiter}${process.env.PATH ?? ''}`);
        const runtime = createOwnServerNativeRuntime({ cwd: root, signal: abort.signal,
            nativeIoSignal: new AbortController().signal, isCurrent: () => !abort.signal.aborted });
        const containerIds: string[] = [];
        const io = { ...runtime.nativeIo, async run(input: Parameters<typeof runtime.nativeIo.run>[0]) {
            const result = await runtime.nativeIo.run(input);
            if (input.args.includes('create') && result.exitCode === 0) {
                const id = result.stdout.trim();
                containerIds.push(id);
                const inspected = await runtime.nativeIo.run({ ...input, args: ['inspect', '--type', 'container', id] });
                expect(inspected.exitCode).toBe(0);
                const capturesSecret = (value: string) => [...good.secretValues, ...wrong.secretValues]
                    .some(secret => value.includes(JSON.stringify(secret).slice(1, -1)));
                expect(capturesSecret(JSON.stringify({ args: input.args, env: input.env }))).toBe(false);
                expect(capturesSecret(inspected.stdout)).toBe(false);
                expect(inspected.stdout.includes('PGPASSWORD=')).toBe(false);
            }
            return result;
        } };
        const contextPort = (context: MachineNativeEffectContext) => ({ context, signal: abort.signal,
            async assertCurrent() { abort.signal.throwIfAborted(); } });
        const pg = async (context: MachineNativeEffectContext, toolName: 'pg_dump' | 'pg_restore', options = good) => {
            const name = `happier-pg-test-${randomUUID()}`;
            const [command, ...args] = buildManagedPostgresDockerClientArgs({ name, image, toolName, envNames: Object.keys(options.env),
                argv: toolName === 'pg_dump' ? ['-Fc', '--no-owner', '--no-acl']
                    : ['--no-owner', '--no-acl', '--clean', '--if-exists', '--exit-on-error', '--single-transaction', '--dbname=postgresql:///'] });
            return admitServiceCommandContainerForHost({ ...contextPort(context), cwd: root, name, env: options.env,
                // The fixture uses localhost; production uses the selected provider endpoint.
                createArgs: [command!, '--network=host', ...args], secretValues: options.secretValues,
                ...(toolName === 'pg_dump' ? { stdin: options.pgPassLine, rawStdout: true } : { stdinPreamble: options.pgPassLine }),
            }, { exec: runtime.exec, io });
        };
        const archive = join(root, 'archive.pg');
        const relay = (context: MachineNativeEffectContext, script: string) => admitNativeServiceCommandForHost({
            ...contextPort(context), async launch() { return { command: process.execPath, args: ['-e', script, archive],
                env: {}, secretRedactionLease: redaction, release() {} }; },
        });
        try {
            await database.execute(`ALTER ROLE fixture PASSWORD '${password}'`);
            await database.execute('CREATE DATABASE "*"');
            await database.execute("CREATE TABLE fixture_row (value bytea); INSERT INTO fixture_row VALUES (decode('00ff80', 'hex'));", '*');
            await machineNativeEffectAdmission.run({ operation: { operationId: randomUUID(), kind: 'backup' }, keys: [] }, async context => {
                const failed = await executeAdmittedServiceCommand(await pg(context, 'pg_dump', wrong));
                expect(failed).toMatchObject({ kind: 'completed', exitCode: 1 });
                expect(JSON.stringify(failed).includes(JSON.stringify(wrongPassword).slice(1, -1))).toBe(false);
                const dump = await executeAdmittedServiceCommand(admitServiceCommandStreamForHost({
                    producer: await pg(context, 'pg_dump'),
                    consumer: relay(context, 'process.stdin.pipe(require("node:fs").createWriteStream(process.argv[1]))'),
                }));
                const bytes = await readFile(archive);
                expect(bytes.subarray(0, 5).toString()).toBe('PGDMP');
                expect(dump).toMatchObject({ kind: 'completed', exitCode: 0, producer: { bytes: bytes.length,
                    checksumSha256: createHash('sha256').update(bytes).digest('hex') } });
            });
            await database.execute("UPDATE fixture_row SET value = decode('04', 'hex')", '*');
            await machineNativeEffectAdmission.run({ operation: { operationId: randomUUID(), kind: 'restore' }, keys: [] }, async context => {
                const restored = await executeAdmittedServiceCommand(admitServiceCommandStreamForHost({
                    producer: relay(context, 'require("node:fs").createReadStream(process.argv[1]).pipe(process.stdout)'),
                    consumer: await pg(context, 'pg_restore'),
                }));
                const diagnostic = restored.kind === 'completed'
                    ? good.secretValues.reduce((value, secret) => value.replaceAll(secret, '[REDACTED]'), restored.stderr ?? '')
                    : restored.kind;
                expect(restored, diagnostic).toMatchObject({ kind: 'completed', exitCode: 0 });
            });
            expect((await database.execute("SELECT encode(value, 'hex') FROM fixture_row", '*')).stdout).toContain('00ff80');
            await machineNativeEffectAdmission.run({ operation: { operationId: randomUUID(), kind: 'restore' }, keys: [] }, async context => {
                const stream = admitServiceCommandStreamForHost({
                    producer: relay(context, 'process.stdout.write("PGDMP")'), consumer: await pg(context, 'pg_restore'),
                    async beforeConsumerEof() { abort.abort(); },
                });
                await expect(executeAdmittedServiceCommand(stream)).rejects.toMatchObject({ code: 'cancelled' });
            });
            expect((await database.execute("SELECT encode(value, 'hex') FROM fixture_row", '*')).stdout).toContain('00ff80');
            expect(containerIds).toHaveLength(4);
            for (const id of containerIds) {
                expect(spawnSync(docker, ['inspect', '--type', 'container', id], { stdio: 'ignore' }).status).toBe(1);
            }
        } finally {
            try {
                // Retire only the exact disposable helpers created by this test if an assertion fails.
                for (const id of containerIds) spawnSync(docker, ['container', 'rm', '-f', '-v', id], { stdio: 'ignore' });
                await runtime.settleNative();
            } finally {
                redaction.close();
                await good.dispose();
                await wrong.dispose();
                await database.close();
            }
        }
    });
}, 60_000);
