import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { LOCAL_HISTORY_ACTION } from '@happier-dev/protocol/actions/specs/localHistoryActionIdsV1';
import { LocalHistorySessionsListResultV1Schema, LocalHistoryStatusResultV1Schema } from '@happier-dev/protocol/storage/localHistoryV1';
import type { RpcHandlerContext, RpcHandlerMap } from '@/api/rpc/types';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createStoragePolicyFixture } from '@/storage/storagePolicy.testkit';
import { createDaemonStorageRoutes, registerDaemonStorageRpcHandlers } from './storage';

const identity = { serverId: 'home', machineId: 'machine', installationId: 'install', custodianAccountId: 'owner' };
const context = (): RpcHandlerContext => ({
    signal: new AbortController().signal,
    machineAdmission: { ...identity, actorAccountId: 'owner', role: 'manage', encryptionMode: 'plain' },
    callerAuthority: 'present_user',
    verifyMachineAdmissionCurrent: async () => true,
});

it('discovers the Account-configured OpenCode endpoint and fails closed when its settings become unreadable', async () => {
    const { createAdmittedPluginRuntimeFixture } = await import('@/plugins/testkit/admittedRuntime');
    const { pluginReloadController } = await import('@/plugins/runtime/reload/singleton');
    const { discoverLocalHistorySources } = await import('@/storage/agentSessions/discoverSources');
    const endpoint = createServer((request, response) => {
        response.setHeader('content-type', 'application/json');
        if (request.url === '/global/health') {
            response.end(JSON.stringify({ healthy: true, version: '1.2.20' }));
            return;
        }
        response.writeHead(404).end('{}');
    });
    await new Promise<void>((resolve, reject) => {
        endpoint.once('error', reject);
        endpoint.listen(0, '127.0.0.1', resolve);
    });
    let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
    let recordUnavailable = false;
    try {
        const address = endpoint.address();
        if (!address || typeof address === 'string') throw new Error('Expected the OpenCode test endpoint port');
        const baseUrl = `http://127.0.0.1:${address.port}`;
        runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            runtimeOptions: { pluginIds: ['happier.agent.opencode'], accountSettingsRecordAdapter: {
                bindOperation: async () => ({
                    readRecord: async () => recordUnavailable ? { status: 'unavailable' } : {
                        status: 'present', revision: 1,
                        values: { opencodeServerBaseUrl: baseUrl, opencodeCliGeneration: 'stable' },
                    },
                    writeRecord: async () => { throw new Error('Discovery must only read Account settings'); },
                }),
            } } });
        const discover = () => discoverLocalHistorySources({ machineId: identity.machineId, serverId: identity.serverId,
            agentIds: ['opencode'], readCredentials: async () => null });
        await expect(discover()).resolves.toMatchObject([
            { key: { agentId: 'opencode' }, externalSource: { kind: 'opencodeServer', baseUrl } },
        ]);
        recordUnavailable = true;
        await expect(discover()).rejects.toMatchObject({ code: 'plugin_settings_persistence_unavailable' });
    } finally {
        await runtime?.dispose();
        await new Promise<void>((resolve, reject) => endpoint.close(error => error ? reject(error) : resolve()));
    }
});

it('lists and snoozes while refusing unsafe native retention writes through the registered Manage routes and real Claude provider', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-local-history-rpc-'));
    const claudeHome = join(root, 'claude');
    const project = join(claudeHome, 'projects', '-workspace');
    const remoteSessionId = '98dba36f-2c24-4aec-afee-00a51f1f867c';
    const logPath = join(project, remoteSessionId + '.jsonl');
    const settingsPath = join(claudeHome, 'settings.json');
    const keptSessionsFile = join(root, 'agent-sessions-kept.json');
    const original = JSON.stringify({ type: 'user', sessionId: remoteSessionId, cwd: '/workspace',
        message: { role: 'user', content: 'fixture' } }) + '\n';
    const env = createEnvKeyScope(['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR']);
    env.patch({ HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: claudeHome });
    const { createAdmittedPluginRuntimeFixture } = await import('@/plugins/testkit/admittedRuntime');
    const { pluginReloadController } = await import('@/plugins/runtime/reload/singleton');
    const { createLocalHistoryService } = await import('@/storage/agentSessions/localHistoryService');
    let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
    const published: Array<number | null> = [];
    const handlers: RpcHandlerMap = new Map();
    const routes = createDaemonStorageRoutes({ target: () => identity, readOwnSessionIds: () => new Set(), deps: async () => {
        const history = createLocalHistoryService({ machineId: identity.machineId, serverId: identity.serverId,
            activeServerDir: root, keptSessionsFile, readCredentials: async () => null,
            publishKeptDueAtMs: value => { published.push(value); } });
        return { resourcesPolicy: await createStoragePolicyFixture(),
            catalog: { happyHomeDir: root, activeServerDir: root, tempRoot: join(root, 'tmp') },
            readVolumes: () => [], localHistory: async () => history };
    } });
    registerDaemonStorageRpcHandlers({ registerHandler(method, handler) { handlers.set(method, handler); } }, routes);
    try {
        await mkdir(project, { recursive: true });
        await writeFile(logPath, original);
        await writeFile(settingsPath, '{"model":"sonnet"}');
        const previous = new Date(Date.now() - 5 * 86_400_000);
        await utimes(logPath, previous, previous);
        runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            runtimeOptions: { pluginIds: ['happier.agent.claude'], accountSettingsRecordAdapter: {
                bindOperation: async () => ({
                    readRecord: async () => ({ status: 'present', revision: 1, values: {} }),
                    writeRecord: async () => { throw new Error('Native retention must preserve Account settings'); },
                }),
            } } });
        const request = { machineId: identity.machineId, serverId: identity.serverId };
        const status = LocalHistoryStatusResultV1Schema.parse(await handlers.get(LOCAL_HISTORY_ACTION.status)!(request, context()));
        const native = status.sources.find(row => row.source.agentId === 'claude');
        const source = native?.source;
        expect(source).toBeDefined();
        expect(native?.retention).toMatchObject({ currentDays: 30, writable: false });
        const page = LocalHistorySessionsListResultV1Schema.parse(
            await handlers.get(LOCAL_HISTORY_ACTION.list)!({ ...request, source }, context()));
        expect(page.rows).toMatchObject([{ remoteSessionId, sizeBytes: Buffer.byteLength(original), kept: false }]);
        await expect(handlers.get(LOCAL_HISTORY_ACTION.keep)!({ ...request, items: [{ source, remoteSessionId }] }, context()))
            .resolves.toEqual({ changed: 1 });
        expect((await stat(logPath)).mtimeMs).toBeGreaterThan(previous.getTime());
        expect(await readFile(logPath, 'utf8')).toBe(original);
        if (process.platform !== 'win32') expect((await stat(keptSessionsFile)).mode & 0o777).toBe(0o600);
        expect(published).toEqual([expect.any(Number)]);
        await expect(handlers.get(LOCAL_HISTORY_ACTION.status)!({ ...request, retentionPreview: { source, days: 1 } }, context()))
            .rejects.toMatchObject({ rpcErrorCode: 'local_history_retention_safety_unavailable' });
        const setRetention = handlers.get(LOCAL_HISTORY_ACTION.setRetention)!;
        await expect(setRetention({ ...request, source, days: 'never' }, context()))
            .rejects.toMatchObject({ rpcErrorCode: 'local_history_retention_review_required' });
        await expect(setRetention({ ...request, source, days: 1, expectedCurrentDays: 30 }, context()))
            .rejects.toMatchObject({ rpcErrorCode: 'local_history_retention_safety_unavailable' });
        expect(JSON.parse(await readFile(settingsPath, 'utf8'))).toEqual({ model: 'sonnet' });
        expect(published).toEqual([expect.any(Number)]);
        const cleanup = { ...request, agentId: 'codex', olderThanDays: 30 };
        await expect(handlers.get(LOCAL_HISTORY_ACTION.preview)!(cleanup, context()))
            .rejects.toMatchObject({ rpcErrorCode: 'local_history_cleanup_safety_unavailable' });
        await expect(handlers.get(LOCAL_HISTORY_ACTION.setCleanup)!(cleanup, context()))
            .rejects.toMatchObject({ rpcErrorCode: 'local_history_cleanup_review_required' });
        await expect(handlers.get(LOCAL_HISTORY_ACTION.setCleanup)!({ ...cleanup, expectedCurrentDays: null }, context()))
            .rejects.toMatchObject({ rpcErrorCode: 'local_history_cleanup_safety_unavailable' });
    } finally {
        routes.dispose();
        await runtime?.dispose();
        env.restore();
        await rm(root, { recursive: true, force: true });
    }
});
