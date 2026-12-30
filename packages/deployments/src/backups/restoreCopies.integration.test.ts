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

// PostgreSQL itself says which databases are left. The test owns this server and its socket.
// `postgres` is what the image creates when an app names no database.
it.skipIf(!existsSync(join(binaries, 'initdb'))).each(['app', 'postgres'])('restores the database `%s`, puts it back when that fails, and removes only copies Happier marked', async app => {
    const root = await mkdtemp(join(tmpdir(), 'happier-copies-pg-'));
    const env = { ...process.env, PGHOST: root, PGUSER: 'administrator' };
    const run = (argv: readonly string[], input?: string | Buffer) => {
        const result = spawnSync(join(binaries, argv[0]!), argv.slice(1), { input, encoding: 'utf8', env });
        return { ...complete(result.stdout), exitCode: result.status ?? 1, stderr: result.stderr, stderrTruncated: false };
    };
    const query = (statement: string, database = 'template1', user = 'administrator') => {
        const done = run(['psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', `--username=${user}`, `--dbname=${database}`, '-At', '-c', statement]);
        expect(done.exitCode, done.stderr).toBe(0);
        return done.stdout.trim();
    };
    const databases = () => query("SELECT string_agg(datname, ',' ORDER BY datname) FROM pg_database WHERE NOT datistemplate").split(',').filter(name => name === app || name !== 'postgres');
    const notes = (database: string) => query('SELECT string_agg(value, $$,$$ ORDER BY value) FROM notes', database);
    const dump = () => execFileSync(join(binaries, 'pg_dump'), ['-Fc', '--no-owner', '--no-acl', `--dbname=${app}`], { env });
    const ctl = (args: string[]) => execFileSync(join(binaries, 'pg_ctl'), ['-D', join(root, 'data'), ...args], { stdio: 'pipe' });
    execFileSync(join(binaries, 'initdb'), ['-D', join(root, 'data'), '-A', 'trust', '-U', 'administrator', '--no-locale'], { stdio: 'pipe' });
    ctl(['-l', join(root, 'server.log'), '-o', `-c listen_addresses= -k ${root}`, '-w', 'start']);
    const restore = async (id: string, archive: Buffer, options: Readonly<{
        undo?: true; appHealth?: 'unverified'; betweenCheckAndReplace?: () => void;
        /** What the person gets instead of the restored data. */
        fails?: Readonly<{ how: 'databaseUnhealthy' | 'stoppedBetweenRenames' | 'databaseInUse'; kind: string }>;
    }> = {}) => {
        let stop = new AbortController();
        const execute = async (request: DeploymentRestoreNativeRequestV1): Promise<DeploymentRestoreNativeResultV1> => {
            switch (request.kind) {
                case 'writers': case 'integrity': return complete();
                case 'health': return { kind: 'health', status: request.service === 'web' ? options.appHealth ?? 'healthy'
                    : options.fails?.how === 'databaseUnhealthy' ? 'unhealthy' : 'healthy' };
                case 'service': {
                    stop.signal.throwIfAborted();
                    const done = run(request.argv, request.stdin);
                    if (options.fails?.how === 'stoppedBetweenRenames' && request.argv.at(-1)?.endsWith(`RENAME TO "happier_${id}_old"`)) stop.abort();
                    return done;
                }
                case 'restoreUpload': return run(request.consumer.argv, archive);
                default: throw new Error(`Unexpected effect ${request.kind}`);
            }
        };
        const capture = { source: { kind: 'upload', transferId: id, sizeBytes: archive.length,
            sha256: createHash('sha256').update(archive).digest('hex') }, sourceFormat: 'postgresCustom',
            destination: { environmentId: 'target', revision: 1, adapter: 'postgres-v1', service: 'db', database: app,
                stagingDatabase: `happier_${id}_stage`, recoveryDatabase: `happier_${id}_old`, databaseExists: true,
                hasMeaningfulData: false, writerServices: ['web'] }, signal: stop.signal, execute } as const;
        const prepare = await prepareDeploymentRestoreV1({ ...capture, operationId: id, ...(options.undo ? {} : { removeEarlierCopies: true }) });
        options.betweenCheckAndReplace?.();
        let result = await confirmDeploymentRestoreV1({ ...capture, prepare, runProtectedStage: effect => effect() });
        if (options.fails) {
            if (options.fails.how === 'stoppedBetweenRenames') {
                expect(databases()).not.toContain(app);
                // The same restore, run again with the destination it was admitted for, puts the database back.
                stop = new AbortController();
                result = await confirmDeploymentRestoreV1({ ...capture, signal: stop.signal, prepare, runProtectedStage: effect => effect() });
            }
            expect(result, JSON.stringify(result)).toMatchObject({ kind: options.fails.kind });
            query(`DROP DATABASE happier_${id}_stage`);
            return { announced: undefined, stays: undefined };
        }
        expect(result, JSON.stringify(result)).toMatchObject({ kind: 'restored', replacedCopy: { name: `happier_${id}_old` } });
        return { announced: prepare.earlierCopies?.map(copy => copy.name), stays: result.earlierCopies };
    };
    try {
        if (app !== 'postgres') query(`CREATE DATABASE ${app}`);
        query('CREATE ROLE reader LOGIN; CREATE ROLE migrator LOGIN');
        query(`CREATE TABLE notes(value text); INSERT INTO notes VALUES ('wrong backup'); GRANT SELECT ON notes TO reader;
            CREATE TYPE public.status AS ENUM ('ready', 'sent');
            CREATE DOMAIN public.ordinary AS text;`, app);
        query(`REVOKE CONNECT ON DATABASE ${app} FROM PUBLIC; GRANT CONNECT ON DATABASE ${app} TO reader; ALTER DATABASE ${app} SET app.tenant = 'ours'`);
        const wrong = dump();
        query(`GRANT CONNECT ON DATABASE ${app} TO migrator; REVOKE USAGE ON TYPE public.status FROM PUBLIC;
            GRANT USAGE ON TYPE public.status TO migrator; ALTER DEFAULT PRIVILEGES REVOKE USAGE ON TYPES FROM PUBLIC;`, app);
        query("UPDATE notes SET value = 'saved first'", app);
        const safety = dump();
        // Same shape of name, no mark: from before Happier marked its copies, or somebody else's.
        query('CREATE DATABASE happier_0_old');

        // A restore that doesn't go through leaves the data as it was, under its own name.
        await restore('a', wrong, { fails: { how: 'databaseUnhealthy', kind: 'rolledBack' } });
        await restore('b', wrong, { fails: { how: 'stoppedBetweenRenames', kind: 'rolledBack' } });
        const session = spawn(join(binaries, 'psql'), ['-X', '-q', '-At', `--dbname=${app}`], { env });
        const connected = new Promise(resolve => session.stdout.once('data', resolve));
        session.stdin.write('SELECT 1;\n');
        await connected;
        await restore('c', wrong, { fails: { how: 'databaseInUse', kind: 'notActivated' } });
        const closed = new Promise(resolve => session.once('close', resolve));
        session.stdin.end();
        await closed;
        expect(databases()).toEqual([app, 'happier_0_old'].sort());
        expect(notes(app)).toBe('saved first');

        expect(await restore('1', wrong, { betweenCheckAndReplace: () => { query("INSERT INTO notes VALUES ('last write')", app); } }))
            .toEqual({ announced: undefined, stays: undefined });
        expect(notes(app)).toBe('wrong backup');
        // The login that could read before still can, and the database keeps its settings.
        expect(query("SELECT value || current_setting('app.tenant') FROM notes", app, 'reader')).toBe('wrong backupours');
        expect(query(`SELECT has_type_privilege('migrator', 'public.status', 'USAGE'),
            has_type_privilege('reader', 'public.status', 'USAGE'), has_type_privilege('reader', 'public.ordinary', 'USAGE')`, app))
            .toBe('t|f|t');
        expect(query("SELECT has_type_privilege('reader', 'public.ordinary', 'USAGE WITH GRANT OPTION')", app)).toBe('f');
        query('CREATE TEMP TABLE derived(status public.status)', app, 'migrator');
        // Another database with the same owner and even the copy's own mark is still not that copy.
        const owner = query(`SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = '${app}'`);
        const mark = query("SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname = 'happier_1_old'");
        query(`CREATE DATABASE reports OWNER "${owner}"`);
        query(`COMMENT ON DATABASE reports IS '${mark}'`);
        const foreign = ['happier_0_old', 'reports'];

        expect(await restore('2', safety, { undo: true })).toEqual({ announced: undefined, stays: { names: ['happier_1_old'] } });
        expect(notes(app)).toBe('saved first');
        expect(notes('happier_1_old')).toBe('last write,saved first');

        expect(await restore('3', safety, { appHealth: 'unverified' })).toEqual({ announced: ['happier_2_old', 'happier_1_old'],
            stays: { names: ['happier_2_old', 'happier_1_old'] } });
        expect(databases()).toEqual([app, 'happier_1_old', 'happier_2_old', 'happier_3_old', ...foreign].sort());

        // An uploaded file can bring any comment, also one that calls the serving database a copy.
        query(`COMMENT ON DATABASE ${app} IS '${mark.replace('happier_1_old', app)}'`);
        expect(await restore('4', safety)).toEqual({ announced: ['happier_3_old', 'happier_2_old', 'happier_1_old'], stays: undefined });
        expect(databases()).toEqual([app, 'happier_4_old', ...foreign].sort());
    } finally {
        ctl(['-m', 'immediate', '-w', 'stop']);
        await rm(root, { recursive: true, force: true });
    }
}, 120_000);
