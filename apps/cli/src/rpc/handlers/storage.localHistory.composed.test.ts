import { mkdir, mkdtemp, open, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { resolveExternalSessionsSourceKey } from '@happier-dev/protocol';
import { createTargetedActionRpcRequestV1 } from '@happier-dev/protocol/actions/actionRpcTransport';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { LOCAL_HISTORY_ACTION } from '@happier-dev/protocol/actions/specs/localHistoryActionIdsV1';
import { LOCAL_HISTORY_NOTICE_DAYS, LocalHistoryDueListResultV1Schema, LocalHistorySessionsListResultV1Schema, LocalHistoryStatusResultV1Schema } from '@happier-dev/protocol/storage/localHistoryV1';
import type { RpcHandlerContext, RpcHandlerMap } from '@/api/rpc/types';
import { resolveExternalSessionIdentityTag } from '@/api/session/external/linking/externalSessionTagLookupCandidates';
import { lookupSessionsByTags } from '@/session/transport/http/sessionsHttp';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createStoragePolicyFixture } from '@/storage/storagePolicy.testkit';
import { createDaemonStorageRoutes, registerDaemonStorageRpcHandlers } from './storage';

vi.mock('node:fs/promises', async (importOriginal) => {
    const fs = await importOriginal<typeof import('node:fs/promises')>();
    return { ...fs, open: vi.fn(fs.open) };
});
vi.mock('@/session/transport/http/sessionsHttp', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/session/transport/http/sessionsHttp')>(),
    lookupSessionsByTags: vi.fn(async () => ({ state: 'unavailable' })),
}));
vi.mock('@/api/client/accountEncryptionCurrentness', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/api/client/accountEncryptionCurrentness')>(),
    fetchAccountEncryptionCurrentnessFromServer: async () => createAccountEncryptionCurrentnessFixture({ mode: 'plain', version: 1, updatedAt: 1 }),
}));

const identity = { serverId: 'home', machineId: 'machine', installationId: 'install', custodianAccountId: 'owner' };
const context = (): RpcHandlerContext => ({
    signal: new AbortController().signal,
    machineAdmission: { ...identity, actorAccountId: 'owner', role: 'manage', encryptionMode: 'plain' },
    callerAuthority: 'present_user',
    verifyMachineAdmissionCurrent: async () => true,
});

it('reads targeted Local History due rows for Manage and refuses Can use', async () => {
    const { createLocalHistoryService } = await import('@/storage/agentSessions/localHistoryService');
    const root = await mkdtemp(join(tmpdir(), 'happier-targeted-local-history-'));
    const history = createLocalHistoryService({ machineId: identity.machineId, serverId: identity.serverId,
        activeServerDir: root, readCredentials: async () => null, publishKeptDueAtMs: () => {} });
    const routes = createDaemonStorageRoutes({ target: () => identity, readOwnSessionIds: () => new Set(), deps: async () => ({
        resourcesPolicy: await createStoragePolicyFixture(),
        catalog: { happyHomeDir: root, activeServerDir: root, tempRoot: join(root, 'tmp') },
        readVolumes: () => [], localHistory: async () => history,
    }) });
    try {
        const handlers: RpcHandlerMap = new Map();
        registerDaemonStorageRpcHandlers({ registerHandler(method, handler) { handlers.set(method, handler); } }, routes);
        const read = handlers.get(LOCAL_HISTORY_ACTION.due)!;
        const request = { machineId: identity.machineId, serverId: identity.serverId };
        const control = LocalHistoryDueListResultV1Schema.parse(await read(request, context()));
        expect(control).toEqual({ rows: [] });
        const targeted = createTargetedActionRpcRequestV1(request, { kind: 'machine', machineId: identity.machineId });
        const requester = (role: 'manage' | 'use'): RpcHandlerContext => ({
            ...context(), callerAuthority: 'account_automation',
            machineAdmission: { ...identity, actorAccountId: 'agent-requester', role, encryptionMode: 'plain' },
        });
        await expect(read(targeted, requester('manage'))).resolves.toEqual(control);
        await expect(read(targeted, requester('use'))).rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.FORBIDDEN });
    } finally {
        routes.dispose();
        history.dispose();
        await rm(root, { force: true, recursive: true });
    }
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

it('lists and snoozes, then recomputes kept notices when real Claude native retention shortens', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-local-history-rpc-'));
    const claudeHome = join(root, 'claude');
    const project = join(claudeHome, 'projects', '-workspace');
    const remoteSessionId = '98dba36f-2c24-4aec-afee-00a51f1f867c';
    const logPath = join(project, remoteSessionId + '.jsonl');
    const olderSessionId = '5b0c1d2e-3f40-4a51-8b62-7c83d94ea5f6';
    const olderLogPath = join(project, olderSessionId + '.jsonl');
    const settingsPath = join(claudeHome, 'settings.json');
    const keptSessionsFile = join(root, 'agent-sessions-kept.json');
    const original = JSON.stringify({ type: 'user', sessionId: remoteSessionId, cwd: '/workspace',
        message: { role: 'user', content: 'fixture' } }) + '\n';
    const env = createEnvKeyScope(['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR', 'HAPPIER_CLAUDE_CONFIG_DIR']);
    env.patch({ HOME: root, USERPROFILE: root, CLAUDE_CONFIG_DIR: claudeHome, HAPPIER_CLAUDE_CONFIG_DIR: claudeHome });
    const { createAdmittedPluginRuntimeFixture } = await import('@/plugins/testkit/admittedRuntime');
    const { pluginReloadController } = await import('@/plugins/runtime/reload/singleton');
    const { createLocalHistoryService } = await import('@/storage/agentSessions/localHistoryService');
    let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
    const published: Array<number | null> = [];
    let accountPolicy: { mode: 'days'; days: number } | null = null;
    const dayMs = 86_400_000;
    let now = Date.now();
    const handlers: RpcHandlerMap = new Map();
    const routes = createDaemonStorageRoutes({ target: () => identity, readOwnSessionIds: () => new Set(), deps: async () => {
        const history = createLocalHistoryService({ machineId: identity.machineId, serverId: identity.serverId,
            activeServerDir: root, keptSessionsFile, now: () => now,
            readCredentials: async () => ({ token: 'fixture', encryption: { type: 'legacy', secret: new Uint8Array(32) } }),
            publishKeptDueAtMs: value => { published.push(value); } });
        return { resourcesPolicy: await createStoragePolicyFixture(),
            catalog: { happyHomeDir: root, activeServerDir: root, tempRoot: join(root, 'tmp') },
            readVolumes: () => [], localHistory: async () => history };
    } });
    registerDaemonStorageRpcHandlers({ registerHandler(method, handler) { handlers.set(method, handler); } }, routes);
    try {
        await mkdir(project, { recursive: true });
        await writeFile(logPath, original);
        await writeFile(olderLogPath, original.replaceAll(remoteSessionId, olderSessionId));
        await writeFile(settingsPath, '{"model":"sonnet","cleanupPeriodDays":365}');
        const previous = new Date(Date.now() - 5 * 86_400_000);
        await utimes(logPath, previous, previous);
        const older = new Date(Date.now() - 10 * 86_400_000);
        await utimes(olderLogPath, older, older);
        runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            runtimeOptions: { pluginIds: ['happier.agent.claude'], accountSettingsRecordAdapter: {
                bindOperation: async () => ({
                    readRecord: async () => ({ status: 'present', revision: 1, values: { claudeSessionRetentionV1: accountPolicy } }),
                    writeRecord: async () => { throw new Error('Native retention must preserve Account settings'); },
                }),
            } } });
        const request = { machineId: identity.machineId, serverId: identity.serverId };
        const status = LocalHistoryStatusResultV1Schema.parse(await handlers.get(LOCAL_HISTORY_ACTION.status)!(request, context()));
        const native = status.sources.find(row => row.source.agentId === 'claude');
        const source = native?.source;
        expect(source).toBeDefined();
        expect(native?.retention).toMatchObject({ currentDays: 365, writable: true });
        const readList = handlers.get(LOCAL_HISTORY_ACTION.list)!;
        const beforePage = vi.mocked(open).mock.calls.length;
        const page = LocalHistorySessionsListResultV1Schema.parse(
            await readList({ ...request, source, pageSize: 1 }, context()));
        expect(page).toMatchObject({
            rows: [{ remoteSessionId, sizeBytes: Buffer.byteLength(original), kept: false }],
            totalCount: 2, nextCursor: '1', projectFacets: { paths: ['/workspace'], complete: false },
        });
        expect(vi.mocked(open).mock.calls.slice(beforePage).flatMap(([file]) => {
            if (typeof file !== 'string') return [];
            const name = basename(file);
            return name === basename(logPath) || name === basename(olderLogPath) ? [name] : [];
        })).toEqual([basename(logPath), basename(logPath)]); // Claude already reads the selected log head and tail.
        const rootSource = page.rows[0]?.externalSource;
        if (rootSource?.kind !== 'claudeConfig') throw new Error('Expected Claude native source');
        const selectorKey = resolveExternalSessionsSourceKey({ ...rootSource, projectId: basename(project) });
        if (!selectorKey) throw new Error('Expected a Claude project selector');
        const tag = resolveExternalSessionIdentityTag({ ...request, remoteSessionId, agentId: 'claude' }, selectorKey);
        const accountSession = createSessionRecordFixture({ id: 'custodian-linked-session', encryptionMode: 'plain' });
        vi.mocked(lookupSessionsByTags).mockImplementation(async ({ tags }) => ({
            state: 'available', tags, sessions: tags.includes(tag) ? [accountSession] : [],
            externalIdentities: tags.includes(tag) ? [{ sessionId: accountSession.id, externalIdentityTag: tag, tagMatched: true }] : [],
        }));
        const linkedOnly = createTargetedActionRpcRequestV1({ ...request, source, linked: true }, { kind: 'machine', machineId: identity.machineId });
        expect(LocalHistorySessionsListResultV1Schema.parse(await readList(linkedOnly, context()))).toMatchObject({
            rows: [{ remoteSessionId, linkedSessionId: accountSession.id }], totalCount: 1,
        });
        const foreignManager: RpcHandlerContext = {
            ...context(), callerAuthority: 'account_automation',
            machineAdmission: { ...identity, actorAccountId: 'agent-requester', role: 'manage', encryptionMode: 'plain' },
        };
        await expect(readList({ ...request, source, pageSize: 1 }, foreignManager)).resolves.toMatchObject({
            rows: [{ remoteSessionId, linkedSessionId: null }], totalCount: 2,
        });
        await expect(readList(linkedOnly, foreignManager)).rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.FORBIDDEN });
        await expect(handlers.get(LOCAL_HISTORY_ACTION.keep)!({ ...request, items: [{ source, remoteSessionId }] }, context()))
            .resolves.toEqual({ changed: 1 });
        const keptAtMs = (await stat(logPath)).mtimeMs;
        expect(keptAtMs).toBeGreaterThan(previous.getTime());
        expect(await readFile(logPath, 'utf8')).toBe(original);
        if (process.platform !== 'win32') expect((await stat(keptSessionsFile)).mode & 0o777).toBe(0o600);
        const oldNotice = Math.floor(keptAtMs + (365 - LOCAL_HISTORY_NOTICE_DAYS) * dayMs);
        expect(published).toEqual([oldNotice]);
        // Shortening to 7 days would let Claude remove the 10-day-old log; the kept one was touched just now.
        await expect(handlers.get(LOCAL_HISTORY_ACTION.status)!({ ...request, retentionPreview: { source, days: 7 } }, context()))
            .resolves.toMatchObject({ retentionPreviewCount: 1 });
        // Lengthening never needs the count.
        await expect(handlers.get(LOCAL_HISTORY_ACTION.status)!({ ...request, retentionPreview: { source, days: 3650 } }, context()))
            .resolves.not.toHaveProperty('retentionPreviewCount');
        const setRetention = handlers.get(LOCAL_HISTORY_ACTION.setRetention)!;
        // The person saw 30 days, or none; Claude's settings say 365, so nothing gets shorter.
        await expect(setRetention({ ...request, source, days: 90, expectedCurrentDays: 30 }, context()))
            .rejects.toMatchObject({ rpcErrorCode: 'local_history_policy_changed' });
        await expect(setRetention({ ...request, source, days: 90 }, context()))
            .rejects.toMatchObject({ rpcErrorCode: 'local_history_policy_changed' });
        expect(JSON.parse(await readFile(settingsPath, 'utf8'))).toEqual({ model: 'sonnet', cleanupPeriodDays: 365 });
        expect(published).toEqual([oldNotice]);
        // A longer period removes nothing, so the moved period doesn't stop it.
        await expect(setRetention({ ...request, source, days: 3650, expectedCurrentDays: 30 }, context()))
            .resolves.toEqual({ currentDays: 3650, never: false });
        expect(JSON.parse(await readFile(settingsPath, 'utf8'))).toEqual({ model: 'sonnet', cleanupPeriodDays: 3650 });
        await vi.waitFor(() => expect(published.at(-1)).toBe(Math.floor(keptAtMs + (3650 - LOCAL_HISTORY_NOTICE_DAYS) * dayMs)));
        await expect(setRetention({ ...request, source, days: 365, expectedCurrentDays: 3650 }, context()))
            .resolves.toEqual({ currentDays: 365, never: false });
        expect(JSON.parse(await readFile(settingsPath, 'utf8'))).toEqual({ model: 'sonnet', cleanupPeriodDays: 365 });
        await vi.waitFor(() => expect(published.at(-1)).toBe(oldNotice));
        expect(await readFile(logPath, 'utf8')).toBe(original);
        expect(await readFile(olderLogPath, 'utf8')).toBe(original.replaceAll(remoteSessionId, olderSessionId));
        const newNotice = Math.floor(keptAtMs + (30 - LOCAL_HISTORY_NOTICE_DAYS) * dayMs);
        now = newNotice;
        await writeFile(settingsPath, '{"model":"sonnet","cleanupPeriodDays":30}');
        await expect(handlers.get(LOCAL_HISTORY_ACTION.due)!(request, context())).resolves.toMatchObject({
            rows: [{ remoteSessionId, kept: true, leavesAtMs: Math.floor(keptAtMs + 30 * dayMs) }],
        });
        expect(published.at(-1)).toBe(newNotice);

        await expect(setRetention({ ...request, source, days: 'never' }, context()))
            .resolves.toMatchObject({ currentDays: 36500, never: true });
        expect(JSON.parse(await readFile(settingsPath, 'utf8'))).toEqual({ model: 'sonnet', cleanupPeriodDays: 36500 });
        expect(await readFile(logPath, 'utf8')).toBe(original);
        expect(published.at(-1)).toBeNull();

        // The global leaving notice waits for Machine metadata before querying due.
        // Neither the native edit nor Account fan-out needs a Storage read to wake it.
        await writeFile(settingsPath, '{"model":"sonnet","cleanupPeriodDays":365}');
        await vi.waitFor(() => expect(published.at(-1)).toBe(oldNotice));
        // The Account's choice is a minimum: it lengthens what Claude keeps and never shortens it.
        accountPolicy = { mode: 'days', days: 3650 };
        const claude = await runtime.registry.acquireAgentCatalogEntry!('claude');
        await claude!.applyAccountSettings!([{ id: 'native', directory: claudeHome }]);
        await vi.waitFor(() => expect(published.at(-1)).toBe(Math.floor(keptAtMs + (3650 - LOCAL_HISTORY_NOTICE_DAYS) * dayMs)));
    } finally {
        vi.mocked(lookupSessionsByTags).mockReset();
        routes.dispose();
        await runtime?.dispose();
        env.restore();
        await rm(root, { recursive: true, force: true });
    }
});
