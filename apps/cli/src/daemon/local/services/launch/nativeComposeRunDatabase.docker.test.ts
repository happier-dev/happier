import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { reserveEphemeralPort } from '@/testkit/http/portUtils';
import { createProjectNativeToolchainIoForHost } from '@/plugins/runtime/invocation/services/exec';
import * as nativeCompose from './nativeComposeLifecycle';

const docker = process.env.FX16_DOCKER_PATH;
const prefix: string[] = JSON.parse(process.env.FX16_DOCKER_ARGS ?? '[]');
const dbImage = 'postgres:17';

async function fixture(storage: 'disposable' | 'bind' | 'external' | 'fixed' = 'disposable', build = false,
    healthcheck: Record<string, unknown> = { test: ['CMD-SHELL', 'pg_isready -h 127.0.0.1 -U fixture -d "$$POSTGRES_DB"'], interval: '1s', start_period: '45s' }) {
    const cwd = await mkdtemp(join(tmpdir(), 'happier-suite-db-'));
    const project = `happier-suite-fixture-${randomUUID().slice(0, 8)}`;
    const normalPort = await reserveEphemeralPort();
    const file = join(cwd, 'compose.json');
    if (build) await writeFile(join(cwd, 'Dockerfile'), `FROM ${dbImage}\nLABEL happier.suite.fixture=true\n`);
    await writeFile(file, JSON.stringify({
        services: { db: {
            ...(build ? { build: { context: '.' } } : { image: dbImage }),
            container_name: `${project}-db`,
            environment: { POSTGRES_USER: 'fixture', POSTGRES_PASSWORD: 'fixture', POSTGRES_DB: '${COMPOSE_PROJECT_NAME}' },
            ports: [`127.0.0.1:${normalPort}:5432`],
            healthcheck,
            volumes: [storage === 'bind' ? './normal-data:/var/lib/postgresql/data' : 'data:/var/lib/postgresql/data'],
        } },
        volumes: { data: storage === 'external' ? { external: true, name: 'normal-external-data' }
            : storage === 'fixed' ? { name: `${project}_data` } : {} },
    }));
    const io = createProjectNativeToolchainIoForHost({ resolveTool: async () => ({ executablePath: docker!, version: 'test' }) });
    const connection = `postgresql://fixture:fixture@127.0.0.1:${normalPort}/${project}?sslmode=disable`;
    const env = { DATABASE_URL: connection };
    const run = async (args: string[]) => {
        const result = await io.run({ command: docker!, args: [...prefix, ...args], cwd, env });
        if (result.exitCode !== 0) throw new Error(`Fixture Docker command failed (${args[0]}): ${result.stderr}`);
        return result.stdout.trim();
    };
    const compose = (...args: string[]) => run(['compose', '--project-name', project, '-f', file, ...args]);
    const query = (name: string, sql: string) => run(['exec', name, 'psql', '-XAt', '-v', 'ON_ERROR_STOP=1', '-U', 'fixture', '-d', project, '-c', sql]);
    const options = { io, command: docker!, prefix, cwd, env, composeArgs: ['-f', file], composeService: 'db', originalProjectName: project,
        connection, variable: 'DATABASE_URL' };
    return { options, project, normalPort, normalName: `${project}-db`, compose, run, query, async dispose() {
        try { if (storage === 'disposable') await compose('down', '--volumes'); }
        finally { await rm(cwd, { force: true, recursive: true }); }
    } };
}

it.skipIf(!docker)('removes a fresh Run database while preserving the original Postgres service and volume', async () => {
    const h = await fixture();
    const runId = randomUUID();
    try {
        expect(nativeCompose).toHaveProperty('startNativeComposeRunDatabase');
        await h.compose('up', '--detach', '--wait');
        await h.query(h.normalName, 'CREATE TABLE local_only (n int); INSERT INTO local_only VALUES (42)');
        const normalId = await h.compose('ps', '--quiet', 'db');
        const database = await nativeCompose.startNativeComposeRunDatabase({ ...h.options, runId });
        try {
            expect(database.port).not.toBe(h.normalPort);
            expect(await h.run(['network', 'ls', '-q', '--filter', `label=com.docker.compose.project=${database.project}`])).toBe('');
            await new Promise<void>((resolve, reject) => {
                const socket = connect({ host: '127.0.0.1', port: database.port });
                socket.once('error', reject);
                socket.once('connect', () => {
                    socket.destroy();
                    resolve();
                });
            });
            expect(await h.query(database.containerId, "SELECT to_regclass('local_only') IS NULL")).toBe('t');
            expect(new URL(database.connection).search).toBe('?sslmode=disable');
            expect(new URL(database.connection).pathname).toBe(`/${h.project}`);
            await h.query(database.containerId, 'CREATE TABLE run_only (n int)');
        } finally {
            // Recover from the saved Run identity alone, without the launch result.
            await nativeCompose.removeNativeComposeRunDatabase({ ...h.options, runId });
        }
        expect(await h.run(['volume', 'ls', '-q', '--filter', `label=com.docker.compose.project=${database.project}`])).toBe('');
        expect(await h.run(['ps', '-aq', '--filter', `label=com.docker.compose.project=${database.project}`])).toBe('');
        expect(await h.run(['network', 'ls', '-q', '--filter', `label=com.docker.compose.project=${database.project}`])).toBe('');
        expect(await h.compose('ps', '--quiet', 'db')).toBe(normalId);
        expect(await h.run(['volume', 'inspect', '--format', '{{.Name}}', `${h.project}_data`])).toBe(`${h.project}_data`);
        expect(await h.query(h.normalName, 'SELECT n FROM local_only')).toBe('42');
    } finally { await h.dispose(); }
}, 120_000);

it.skipIf(!docker)('removes a Run database launched with the previous Compose project network', async () => {
    const h = await fixture();
    const runId = randomUUID();
    const project = `happier-suite-${createHash('sha256').update(runId).digest('hex')}`;
    const compose = (...args: string[]) => h.run(['compose', '--project-name', project, ...h.options.composeArgs, ...args]);
    const projectFilter = `label=com.docker.compose.project=${project}`;
    try {
        await compose('up', '--detach', '--wait', '--no-deps', 'db');
        expect(await h.run(['network', 'ls', '--format', '{{.Name}}', '--filter', projectFilter])).toBe(`${project}_default`);
        await nativeCompose.removeNativeComposeRunDatabase({ ...h.options, runId });
        expect(await h.run(['ps', '-aq', '--filter', projectFilter])).toBe('');
        expect(await h.run(['volume', 'ls', '-q', '--filter', projectFilter])).toBe('');
        expect(await h.run(['network', 'ls', '-q', '--filter', projectFilter])).toBe('');
    } finally {
        try { await compose('down', '--volumes'); }
        finally { await h.dispose(); }
    }
}, 120_000);

it.skipIf(!docker)('keeps the original build image without leaving a Run image', async () => {
    const h = await fixture('disposable', true);
    const runId = randomUUID();
    const options = { ...h.options, runId };
    const originalImage = `${h.project}-db`;
    let runImage: string | undefined;
    const imageId = (name: string) => h.run(['image', 'inspect', '--format', '{{.Id}}', name]);
    try {
        await h.compose('build', 'db');
        const originalId = await imageId(originalImage);
        const database = await nativeCompose.startNativeComposeRunDatabase(options);
        runImage = `${database.project}-db`;
        const usedImage = await h.run(['inspect', '--type', 'container', '--format', '{{.Config.Image}}', database.containerId]);
        await nativeCompose.removeNativeComposeRunDatabase(options);
        expect(await h.run(['image', 'ls', '-q', '--filter', `reference=${runImage}`])).toBe('');
        expect(usedImage).toBe(originalImage);
        expect(await imageId(originalImage)).toBe(originalId);
    } finally {
        try {
            await nativeCompose.removeNativeComposeRunDatabase(options);
            for (const name of [runImage, originalImage]) {
                if (name && await h.run(['image', 'ls', '-q', '--filter', `reference=${name}`])) await h.run(['image', 'rm', name]);
            }
        } finally { await h.dispose(); }
    }
}, 120_000);

it.skipIf(!docker)('keeps two concurrent fresh Run databases and their teardown independent', async () => {
    const h = await fixture();
    const options = [randomUUID(), randomUUID()].map(runId => ({ ...h.options, runId }));
    try {
        expect(nativeCompose).toHaveProperty('startNativeComposeRunDatabase');
        const [first, second] = await Promise.all(options.map(input => nativeCompose.startNativeComposeRunDatabase(input)));
        expect(first.port).not.toBe(second.port);
        expect(first.containerId).not.toBe(second.containerId);
        await h.query(first.containerId, 'CREATE TABLE first_only (n int)');
        await h.query(second.containerId, 'CREATE TABLE second_only (n int); INSERT INTO second_only VALUES (31)');
        expect(await h.query(second.containerId, "SELECT to_regclass('first_only') IS NULL")).toBe('t');
        await nativeCompose.removeNativeComposeRunDatabase(options[0]);
        expect(await h.query(second.containerId, 'SELECT n FROM second_only')).toBe('31');
    } finally {
        if ('removeNativeComposeRunDatabase' in nativeCompose) {
            await Promise.all(options.map(input => nativeCompose.removeNativeComposeRunDatabase(input)));
        }
        await h.dispose();
    }
}, 120_000);

it.skipIf(!docker)('reads only the names of connection variables that point at the selected Compose service', async () => {
    const h = await fixture();
    try {
        expect(nativeCompose).toHaveProperty('readNativeComposeRunDatabaseVariables');
        const result = await nativeCompose.readNativeComposeRunDatabaseVariables({
            ...h.options,
            connections: {
                DATABASE_URL: h.options.connection,
                DB_LOCAL: h.options.connection.replace('127.0.0.1', 'localhost'),
                DB_REMOTE: h.options.connection.replace('127.0.0.1', 'example.invalid'),
                WRONG_PORT: h.options.connection.replace(String(h.normalPort), h.normalPort === 5432 ? '5433' : '5432'),
                REDIRECTING_OPTION: h.options.connection + '&host=example.invalid',
                INVALID: 'not a connection',
            },
        });
        expect(result).toEqual(['DATABASE_URL', 'DB_LOCAL']);
        // Candidate discovery does not activate the selected database.
        expect(await h.compose('ps', '--quiet', 'db')).toBe('');
    } finally { await h.dispose(); }
}, 120_000);

it.skipIf(!docker).each(['bind', 'external', 'fixed'] as const)(
    'refuses a Compose database with %s storage before creating resources', async storage => {
        const h = await fixture(storage);
        const runId = randomUUID();
        try {
            const projectsBefore = await h.run(['ps', '-aq', '--filter', 'label=com.docker.compose.project']);
            const volumesBefore = await h.run(['volume', 'ls', '-q', '--filter', 'label=com.docker.compose.project']);
            await expect(nativeCompose.startNativeComposeRunDatabase({ ...h.options, runId }))
                .rejects.toMatchObject({ code: 'test_database_storage_shared' });
            expect(await h.run(['ps', '-aq', '--filter', 'label=com.docker.compose.project'])).toBe(projectsBefore);
            expect(await h.run(['volume', 'ls', '-q', '--filter', 'label=com.docker.compose.project'])).toBe(volumesBefore);
        } finally {
            await nativeCompose.removeNativeComposeRunDatabase({ ...h.options, runId });
            await h.dispose();
        }
    }, 120_000);

it.skipIf(!docker)('says that the health check failed and leaves nothing of the Run', async () => {
    const h = await fixture('disposable', false, { test: ['CMD', 'false'], interval: '1s', retries: 1 });
    const runId = randomUUID();
    try {
        await expect(nativeCompose.startNativeComposeRunDatabase({ ...h.options, runId }))
            .rejects.toMatchObject({ code: 'test_database_unhealthy' });
        const label = `label=com.docker.compose.project=happier-suite-${createHash('sha256').update(runId).digest('hex')}`;
        expect(await h.run(['ps', '-aq', '--filter', label])).toBe('');
        expect(await h.run(['volume', 'ls', '-q', '--filter', label])).toBe('');
    } finally {
        await nativeCompose.removeNativeComposeRunDatabase({ ...h.options, runId });
        await h.dispose();
    }
}, 120_000);
