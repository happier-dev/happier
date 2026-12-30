import { realpathSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import axios from 'axios';
import { beforeEach, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { AccountProfileResponseSchema } from '@happier-dev/protocol/account/profile';
import {
    USAGE_NATIVE_EVENT_INGEST_BATCH_PATH, UsageEventIngestRequestSchema, UsageNativeEventIngestBatchRequestSchema, type UsageEventIngestRequest,
} from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { resolveExternalSessionsSourceKey } from '@happier-dev/protocol/sessions/external/sourceCatalog';
import { resolveExternalSessionIdentityTag } from '@/api/session/external/linking/externalSessionTagLookupCandidates';
import { createExternalSessionObservationDaemonProjection } from '@/api/session/external/leases/createExternalSessionObservationDaemonProjection';
import { configuration } from '@/configuration';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { ExecutionBudgetRegistry } from '@/daemon/executionBudget/ExecutionBudgetRegistry';
import { startDaemonExternalSessionIdentityBackfill } from '@/daemon/startup/externalSessionIdentityBackfill';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { writeCredentialsTokenOnly } from '@/persistence';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createNativeUsageDaemonRuntime } from './nativeUsageDaemonRuntime';

// The Home: its Sessions, their recorded conversation identities and its key-value rows.
const home = vi.hoisted(() => ({
    sessions: new Map<string, unknown>(),
    identities: new Map<string, string>(),
    kv: new Map<string, { value: unknown; version: number }>(),
}));
vi.mock('@/session/transport/http/sessionLegacyStateHttp', () => ({
    fetchOwnedSessionLegacyStateIds: async () => ({ sessionIds: [...home.sessions.keys()], nextCursor: null }),
    backfillOwnedSessionLegacyState: async () => 'settled',
}));
vi.mock('@/session/transport/http/sessionsHttp', async load => ({
    ...await load<typeof import('@/session/transport/http/sessionsHttp')>(),
    fetchSessionRecordsBatch: async ({ sessionIds }: { sessionIds: string[] }) => new Map(sessionIds.map(id => [id, home.sessions.get(id)])),
    claimSessionExternalIdentity: async ({ sessionId, externalIdentityTag, keepExisting }: { sessionId: string; externalIdentityTag: string; keepExisting?: true }) => {
        const held = [...home.identities].find(([, holder]) => holder === sessionId)?.[0];
        if (keepExisting && held) return { status: 'kept', externalIdentityTag: held };
        home.identities.set(externalIdentityTag, sessionId);
        return { status: 'claimed', externalIdentityTag };
    },
}));
vi.mock('@/api/client/connectedServiceCredentialApi', () => ({
    fetchAccountEncryptionCurrentness: async () => ({
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    }),
}));
vi.mock('@/api/client/accountKvJsonTransport', async load => {
    const read = async (key: string) => home.kv.get(key) ?? { value: null, version: -1 };
    const write = (key: string, value: unknown) => {
        const version = (home.kv.get(key)?.version ?? -1) + 1;
        home.kv.set(key, { value, version });
        return { key, version };
    };
    return {
        ...await load<typeof import('@/api/client/accountKvJsonTransport')>(),
        createCliAccountKvJsonTransport: ({ key }: { key: string }) => ({
            read: async () => await read(key),
            compareAndSet: async (value: unknown) => ({ success: true, version: write(key, value).version }),
        }),
        createCliAccountKvJsonCollectionTransport: () => ({
            read,
            list: async (prefix: string) => [...home.kv].filter(([key]) => key.startsWith(prefix)).map(([key, row]) => ({ key, ...row })),
            mutate: async (writes: readonly { key: string; value: unknown }[]) =>
                ({ success: true, results: writes.map(({ key, value }) => write(key, value)) }),
        }),
    };
});

beforeEach(() => { home.sessions.clear(); home.identities.clear(); home.kv.clear(); });

it('sends a computer’s history while some older Sessions have no matching conversation, each row with its own Session', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'native-usage-unresolved-' }, async ({ homeDir }) => {
        const machineId = 'machine';
        const token = `header.${Buffer.from(JSON.stringify({ sub: 'account', session: 'terminal' })).toString('base64url')}.signature`;
        const credentials = { token, encryption: null } as const;
        await writeCredentialsTokenOnly(credentials);
        const claudeHome = realpathSync(await createTempDir('native-usage-claude-'));
        const project = join(claudeHome, 'projects', 'project');
        await mkdir(project, { recursive: true });
        vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', claudeHome);
        const conversation = async (id: string, total: number) => {
            await writeFile(join(project, `${id}.jsonl`), JSON.stringify({
                type: 'assistant', sessionId: id, uuid: `${id}-record`, timestamp: '2026-11-20T10:00:00.000Z',
                message: { id: `${id}-inference`, model: 'claude-sonnet-4-20250514',
                    usage: { input_tokens: total, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
            }) + '\n');
        };
        const returned = '019a0000-0000-4000-8000-000000000001';
        const removed = '019a0000-0000-4000-8000-000000000002';
        const matched = '019a0000-0000-4000-8000-000000000003';
        const elsewhere = '019a0000-0000-4000-8000-000000000005';
        // Another copy of this conversation was read first, and its source is what the Session records.
        const elsewhereTag = `direct:v1:${'e'.repeat(64)}`;
        home.identities.set(elsewhereTag, 'elsewhere');
        // Somebody also opened the returned conversation from Browse, in a Session of its own.
        home.identities.set(resolveExternalSessionIdentityTag({ machineId, agentId: 'claude', remoteSessionId: returned },
            resolveExternalSessionsSourceKey({ kind: 'claudeConfig', configDir: claudeHome, projectId: 'project' })), 'browsed');
        for (const [sessionId, claudeSessionId] of [['returned', returned], ['removed', removed], ['matched', matched], ['elsewhere', elsewhere]] as const) {
            home.sessions.set(sessionId, createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', share: null,
                metadata: JSON.stringify({ machineId, flavor: 'claude', agentId: 'claude', claudeSessionId, path: homeDir, host: 'host' }) }));
        }
        await conversation(matched, 11);
        await conversation('019a0000-0000-4000-8000-000000000004', 22);

        const published: UsageEventIngestRequest[] = [];
        const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: AccountProfileResponseSchema.parse({ id: 'account' }) });
        const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v2/sessions/lookup-by-tags') {
                const { tags } = body as { tags: string[] };
                const found = tags.flatMap(externalIdentityTag => {
                    const sessionId = home.identities.get(externalIdentityTag);
                    return sessionId ? [{ sessionId, externalIdentityTag, tagMatched: false }] : [];
                });
                return { status: 200, data: { sessions: found.map(({ sessionId }) => createSessionRecordFixture({ id: sessionId })), externalIdentities: found } };
            }
            if (path !== USAGE_NATIVE_EVENT_INGEST_BATCH_PATH) return { status: 404, data: {} };
            const { events } = UsageNativeEventIngestBatchRequestSchema.parse(body);
            published.push(...events.map(event => UsageEventIngestRequestSchema.parse(event)));
            return { status: 200, data: { acknowledgedCount: events.length } };
        });
        const features = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(FeaturesResponseSchema.parse({ features: {},
            capabilities: { server: { usageAnalytics: { version: 1, eventsIngest: { path: '/v2/usage-events' }, query: { path: '/v2/usage/query' },
                legacy: { usageReportsPath: '/v2/usage-reports', usageQueryPath: '/v1/usage/query' } } } } })));
        const admitted = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            runtimeOptions: { pluginIds: ['happier.agent.claude'], externalSessionsActiveServerDir: homeDir,
                resolveExternalSessionCurrentMachineId: () => machineId,
                // This Account changed no plugin.
                accountStorageDependencies: { readCredentials: async () => null, resolveBaseUrl: () => 'https://native-unresolved.test' } } });
        const observation = createExternalSessionObservationDaemonProjection({
            publishField: async () => {}, watchFile: () => () => {}, watchTopologyDirectory: () => () => {},
        });
        const storage = await readOrCreateDeviceLocalSecretStorage({ path: join(homeDir, 'device.key') });
        const sent = () => published.map(event => [event.tokens?.total, event.nativeSessionLink?.sessionId ?? null])
            .sort(([left], [right]) => Number(left) - Number(right));
        let runtime: ReturnType<typeof createNativeUsageDaemonRuntime> | undefined;
        try {
            const backfill = startDaemonExternalSessionIdentityBackfill({ credentials, machineId,
                reloadController: pluginReloadController, signal: new AbortController().signal });
            await backfill;
            runtime = createNativeUsageDaemonRuntime({ authority: { serverId: configuration.activeServerId, accountId: 'account', machineId },
                installationId: 'installation', activeServerDir: homeDir, serverHttpBaseUrl: 'https://native-unresolved.test', token, storage, observation,
                waitForExternalSessionIdentityBackfill: () => backfill, readCredentials: async () => credentials,
                budgetRegistry: new ExecutionBudgetRegistry() });
            // These conversations' files come back only after the daemon looked for it.
            await conversation(returned, 33);
            await conversation(elsewhere, 44);
            const source = (await runtime.owner.service.discover()).find(row => row.agent.pluginId === 'happier.agent.claude');
            if (!source) throw new Error('Claude source must be discoverable');
            await runtime.owner.service.setConsent(source.sourceId, true);
            await runtime.flushPending();
            expect(sent()).toEqual([[11, 'matched'], [22, null], [33, 'returned'], [44, 'elsewhere']]);
            expect(published.find(event => event.tokens?.total === 44)?.nativeSessionLink?.externalIdentityTag).toBe(elsewhereTag);
            expect((await runtime.owner.service.get(source.sourceId))[0]).toMatchObject({ pendingCount: 0, status: 'ready' });
            expect([...home.identities.values()].sort()).toEqual(['browsed', 'elsewhere', 'matched', 'returned']);
        } finally {
            await runtime?.dispose(); await observation.dispose(); await admitted.dispose();
            get.mockRestore(); post.mockRestore(); features.mockRestore(); vi.unstubAllEnvs();
            await removeTempDir(claudeHome);
        }
    });
});
