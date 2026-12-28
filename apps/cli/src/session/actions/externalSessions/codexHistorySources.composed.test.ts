import '@happier-dev/protocol/workflows/workflowV1';
import { appendFile, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// The publication fixture imports fs; load it before replacing that OS boundary.
const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () => (
    import('@/plugins/projection/registry/builtIn/locators.testkit')
));
import {
    ExternalSessionLinkEnsureResponseSchema,
    ExternalSessionsCandidatesListResponseSchema,
    ExternalSessionTranscriptPageResponseSchema,
    ExternalSessionTranscriptReadAfterResponseSchema,
} from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { resolveBuiltInContributions } from '@/plugins/projection/registry/resolveBuiltInContributions';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerMachineExternalSessionsRpcHandlers } from '@/api/machine/rpcHandlers.externalSessions';
import { resolveExternalSessionSourceSurface } from './providerOpsResolution';
import { mergeConversationSearchHits } from '../../../../../ui/sources/sync/domains/search/mergeConversationSearchHits';
import type { ConversationSearchHit } from '../../../../../ui/sources/sync/domains/search/searchConversations';
import { readExternalSessionLink } from '../../../../../ui/sources/sync/domains/session/external/readExternalSessionLink';

const fixture = vi.hoisted(() => ({ activeServerDir: '', nativeUnavailable: false, statCostMs: 0, nowMs: 0, linkedMetadata: undefined as unknown }));
// Model slow native discovery at the filesystem boundary, retaining real files,
// codecs, cursor production, registration, host admission and response schemas.
vi.mock('node:fs/promises', async (original) => {
    const actual = await original<typeof import('node:fs/promises')>();
    return { ...actual, stat: async (...args: Parameters<typeof actual.stat>) => {
        // The native JSON-RPC process fixture has a matching control socket;
        // discovery still runs through the real proxy-admission owner.
        if (String(args[0]).endsWith(join('app-server-control', 'app-server-control.sock')) && !fixture.nativeUnavailable) {
            return actual.stat(tmpdir());
        }
        const result = await actual.stat(...args);
        if (typeof args[0] === 'string' && args[0].endsWith('.jsonl')) fixture.nowMs += fixture.statCostMs;
        return result;
    } };
});
vi.mock('@/configuration', async (original) => {
    const actual = await original<typeof import('@/configuration')>();
    return { ...actual, configuration: { ...actual.configuration, get activeServerDir() { return fixture.activeServerDir; } } };
});
// Native app-server JSON-RPC is the third-party process boundary. Rollout
// discovery, codecs, plugin registration, host admission and RPC remain real.
vi.mock('../../../../../../packages/plugins/codex/src/agent/runtime/appServer/client', async (original) => ({
    ...await original<typeof import('../../../../../../packages/plugins/codex/src/agent/runtime/appServer/client')>(),
    createCodexNativeAppServerClient: async () => {
        if (fixture.nativeUnavailable) throw new Error('Native app-server unavailable');
        return { request: async () => ({ data: [], nextCursor: null }), dispose: async () => {} };
    },
}));
vi.mock('@/persistence', async (original) => ({ ...await original<typeof import('@/persistence')>(),
    readSettings: async () => ({ memory: { v: 1, enabledAtMs: 1 } }),
    readStoredCredentials: async () => ({ token: 'fixture-token', encryption: null }),
}));
vi.mock('@/api/client/accountEncryptionCurrentness', async (original) => ({
    ...await original<typeof import('@/api/client/accountEncryptionCurrentness')>(),
    fetchAccountEncryptionCurrentnessFromServer: async () => ({ mode: 'plain' as const }),
}));
vi.mock('@/api/client/connectedServiceCredentialApi', async (original) => ({
    ...await original<typeof import('@/api/client/connectedServiceCredentialApi')>(),
    fetchAccountEncryptionCurrentness: async () => ({ mode: 'plain' as const }),
}));
vi.mock('@/session/transport/http/sessionsHttp', async (original) => {
    const actual = await original<typeof import('@/session/transport/http/sessionsHttp')>();
    const { createSessionRecordFixture } = await import('@/testkit/backends/sessionFixtures');
    return {
        ...actual,
        fetchSessionsPage: async () => ({ sessions: [], nextCursor: null, hasNext: false }),
        lookupSessionsByTags: async ({ tags }: { tags: readonly string[] }) => ({ state: 'available' as const, tags, sessions: [] }),
        getOrCreateSessionByTag: async ({ metadata }: Parameters<typeof actual.getOrCreateSessionByTag>[0]) => {
            fixture.linkedMetadata = metadata;
            return { session: createSessionRecordFixture({ id: 'linked-profile-a', encryptionMode: 'plain', currentStorageState: 'machine_only' }), created: true };
        },
    };
});
vi.mock('node:fs', async (original) => {
    const actual = await original<typeof import('node:fs')>();
    return createBundledPluginPublicationFsFixture(actual);
});

afterEach(() => { vi.unstubAllEnvs(); fixture.nativeUnavailable = false; fixture.statCostMs = 0; vi.restoreAllMocks(); });

describe('Codex History source RPC', () => {
    let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
    beforeAll(async () => {
        runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            runtimeOptions: { contributes: createResolvedContributionRegistry(resolveBuiltInContributions()),
                pluginIds: ['happier.agent.codex'] } });
    });
    afterAll(async () => { await runtime.dispose(); });
    it('continues a slow Codex discovery page through the real host when its native progress exceeds 2,000 characters', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-codex-progress-'));
        let registration: ReturnType<typeof registerMachineExternalSessionsRpcHandlers> | undefined;
        try {
            fixture.activeServerDir = join(root, 'server');
            vi.stubEnv('HOME', root);
            vi.stubEnv('CODEX_HOME', undefined);
            const dir = join(root, '.codex', 'sessions', '2026', '10', '15');
            await mkdir(dir, { recursive: true });
            const ids = Array.from({ length: 12 }, (_, index) => `019a1234-1234-7123-8123-${String(index).padStart(12, '0')}`);
            await Promise.all(ids.map(id => writeFile(join(dir, `rollout-2026-10-15T10-00-00-${id}.jsonl`), [
                { type: 'session_meta', timestamp: '2026-10-15T10:00:00.000Z', payload: { id, cwd: '/repo', source: 'cli' } },
                { type: 'response_item', timestamp: '2026-10-15T10:00:01.000Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'silver meadow continuation' }] } },
            ].map(row => JSON.stringify(row)).join('\n') + '\n')));
            const rpc = new RpcHandlerManager({ scopePrefix: 'fixture-machine', encryptionMode: 'plain' });
            registration = registerMachineExternalSessionsRpcHandlers({ rpcHandlerManager: rpc });
            fixture.nowMs = Date.now();
            fixture.statCostMs = 3_000;
            vi.spyOn(Date, 'now').mockImplementation(() => fixture.nowMs);
            const read = async (cursor?: string) => ExternalSessionsCandidatesListResponseSchema.parse(await rpc.handleRequest({
                method: 'fixture-machine:daemon.externalSessions.candidates.list', timeoutMs: null,
                params: { machineId: 'fixture-machine', agentId: 'codex', source: { kind: 'codexHome', home: 'user' },
                    searchTarget: 'content', searchTerm: 'silver meadow', limit: 1, budgetMs: 15_000, ...(cursor ? { cursor } : {}) },
            }));
            let page = await read();
            expect(page).toMatchObject({ ok: true, contentCoverage: 'partial', nextCursor: expect.any(String) });
            if (!page.ok || !page.nextCursor) throw new Error('Expected resumable discovery');
            const prefix = 'happier_external_cursor_v1:';
            const envelope: unknown = JSON.parse(Buffer.from(page.nextCursor.slice(prefix.length), 'base64url').toString('utf8'));
            expect(envelope).toMatchObject({ m: 'listCandidates', c: expect.any(String) });
            if (!envelope || typeof envelope !== 'object' || !('c' in envelope) || typeof envelope.c !== 'string') throw new Error('Expected native cursor');
            expect(envelope.c.length).toBeGreaterThan(2_000);
            fixture.statCostMs = 0;
            const found = new Set(page.candidates.filter(candidate => candidate.match).map(candidate => candidate.remoteSessionId));
            for (let remaining = ids.length + 1; remaining > 0; remaining--) {
                page = await read(page.nextCursor ?? undefined);
                if (!page.ok) throw new Error(`Continuation failed: ${page.errorCode}`);
                for (const candidate of page.candidates) if (candidate.match) found.add(candidate.remoteSessionId);
                if (!page.nextCursor) break;
            }
            expect([...found].sort()).toEqual(ids.sort());
            expect(page).toMatchObject({ ok: true, nextCursor: null });
        } finally {
            fixture.statCostMs = 0;
            vi.restoreAllMocks();
            await registration?.dispose();
            await rm(root, { recursive: true, force: true });
        }
    });
    it.each(['available', 'unavailable'] as const)('finds real rollout messages in user and connected homes with native listing %s', async native => {
        const root = await mkdtemp(join(tmpdir(), 'happier-codex-history-'));
        let registration: ReturnType<typeof registerMachineExternalSessionsRpcHandlers> | undefined;
        try {
            fixture.activeServerDir = join(root, 'server');
            fixture.nativeUnavailable = native === 'unavailable';
            // The daemon's observed environment has HOME, with no CODEX_HOME.
            vi.stubEnv('HOME', root);
            vi.stubEnv('CODEX_HOME', undefined);
            const rpc = new RpcHandlerManager({ scopePrefix: 'fixture-machine', encryptionMode: 'plain' });
            registration = registerMachineExternalSessionsRpcHandlers({ rpcHandlerManager: rpc });
            const sources = [{ kind: 'codexHome', home: 'user' }, {
                kind: 'codexHome', home: 'connectedService', connectedServiceId: 'openai-codex', connectedServiceProfileId: 'work',
            }] as const;
            const hits: ConversationSearchHit[] = [];
            for (const source of sources) {
                const admitted = await resolveExternalSessionSourceSurface('codex', source, { activeServerDir: fixture.activeServerDir });
                if (!admitted.ok) throw new Error(`Source admission: ${admitted.code}`);
                const home = source.home === 'user' ? join(root, '.codex') : admitted.source.homePath;
                if (typeof home !== 'string') throw new Error('Expected admitted native home');
                const dir = join(home, 'sessions', '2026', '10', '15');
                await mkdir(dir, { recursive: true });
                const id = '019a1234-1234-7123-8123-123456789abc';
                // Codex 0.157+ producer shapes: session_meta and response_item.
                await writeFile(join(dir, `rollout-2026-10-15T10-00-00-${id}.jsonl`), [
                    { type: 'session_meta', timestamp: '2026-10-15T10:00:00.000Z', payload: { id, timestamp: '2026-10-15T10:00:00.000Z', cwd: '/repo', source: 'cli' } },
                    { type: 'response_item', timestamp: '2026-10-15T10:00:01.000Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'An ordinary title' }] } },
                    { type: 'response_item', timestamp: '2026-10-15T10:00:02.000Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Found silver meadow in the body.' }] } },
                ].map(row => JSON.stringify(row)).join('\n') + '\n');
                let requestedSource: typeof source | (typeof admitted.source) = source;
                if (source.home === 'connectedService') {
                    // Shared connected homes link the native history root, as
                    // the real profile on the QA machine does.
                    await rename(join(home, 'sessions'), join(root, 'connected-sessions'));
                    await symlink(join(root, '.codex', 'sessions'), join(home, 'sessions'), process.platform === 'win32' ? 'junction' : 'dir');
                    const homesRoot = join(fixture.activeServerDir, 'daemon', 'connected-services', 'homes');
                    await rename(homesRoot, join(root, 'physical-homes'));
                    await symlink(join(root, 'physical-homes'), homesRoot, process.platform === 'win32' ? 'junction' : 'dir');
                    const physicalHome = await realpath(home);
                    const relocated = await resolveExternalSessionSourceSurface('codex', source, { activeServerDir: fixture.activeServerDir });
                    expect(relocated).toMatchObject({ ok: true, source: { homePath: physicalHome } });
                    if (!relocated.ok) throw new Error('Expected relocated connected source');
                    requestedSource = relocated.source;
                }
                const page = ExternalSessionsCandidatesListResponseSchema.parse(await rpc.handleRequest({
                    method: 'fixture-machine:daemon.externalSessions.candidates.list', timeoutMs: null,
                    params: { machineId: 'fixture-machine', agentId: 'codex', source: requestedSource, searchTarget: 'content', searchTerm: 'silver meadow', limit: 5, budgetMs: 30_000 },
                }));
                expect(page).toMatchObject({ ok: true, candidates: [{ remoteSessionId: id,
                    match: { snippet: 'Found silver meadow in the body.', messageIndex: 1, sourceItemId: expect.any(String) } }],
                    contentCoverage: native === 'available' ? 'complete' : 'partial' });
                if (!page.ok) throw new Error('Expected native content page');
                hits.push(...page.candidates.map(candidate => ({ machineId: 'fixture-machine', mode: 'standard' as const,
                    agentId: 'codex', sourceKey: source.home, source: requestedSource, candidate })));
            }
            // Both pages really came through registered RPC/codec/admission over
            // one linked store. Source-specific link data is intentionally distinct.
            expect(hits).toHaveLength(2);
            expect(hits[0]).not.toEqual(hits[1]);
            const merged = mergeConversationSearchHits(hits);
            expect(merged).toHaveLength(1);
            expect(merged[0]).toBe(hits[0]);
        } finally {
            await registration?.dispose();
            await rm(root, { recursive: true, force: true });
        }
    });

    it('reopens the linked Codex profile after append and rewrite with a newer same-title profile present', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-codex-linked-profiles-'));
        const target = { machineId: 'fixture-machine', agentId: 'codex' };
        const source = (connectedServiceProfileId: string) => ({
            kind: 'codexHome', home: 'connectedService', connectedServiceId: 'openai-codex', connectedServiceProfileId,
        } as const);
        const title = 'An ordinary title';
        const row = (timestamp: string, type: string, payload: object) => JSON.stringify({ timestamp, type, payload }) + '\n';
        const message = (timestamp: string, role: 'user' | 'assistant', text: string) => row(timestamp, 'response_item', {
            type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }],
        });
        const firstAt = '2026-10-15T10:00:00.000Z';
        const nextAt = '2026-10-15T10:00:01.000Z';
        const createRollout = async (profile: string, id: string, timestamp: string, answer: string) => {
            const admitted = await resolveExternalSessionSourceSurface('codex', source(profile), { activeServerDir: fixture.activeServerDir });
            if (!admitted.ok || typeof admitted.source.homePath !== 'string') throw new Error('Expected native connected home');
            const dir = join(admitted.source.homePath, 'sessions', '2026', '10', '15');
            await mkdir(dir, { recursive: true });
            const path = join(dir, `rollout-${timestamp.slice(0, 19).replaceAll(':', '-')}-${id}.jsonl`);
            const header = row(timestamp, 'session_meta', { id, timestamp, cwd: '/repo', source: 'cli' });
            await writeFile(path, header + message(timestamp, 'user', title) + message(timestamp, 'assistant', answer));
            return { path, header };
        };
        const open = () => {
            const rpc = new RpcHandlerManager({ scopePrefix: target.machineId, encryptionMode: 'plain' });
            return {
                registration: registerMachineExternalSessionsRpcHandlers({ rpcHandlerManager: rpc }),
                call: (method: string, params: object) => rpc.handleRequest({
                    method: `${target.machineId}:daemon.externalSessions.${method}`, timeoutMs: null, params: { ...target, ...params },
                }),
            };
        };
        let client: ReturnType<typeof open> | undefined;
        try {
            fixture.activeServerDir = join(root, 'server');
            fixture.linkedMetadata = undefined;
            fixture.nativeUnavailable = true;
            vi.stubEnv('HOME', root);
            vi.stubEnv('CODEX_HOME', undefined);
            const a = '019a1234-1234-7123-8123-123456789abc';
            const b = '019a1234-1234-7123-8123-123456789abd';
            const rolloutA = await createRollout('a', a, firstAt, 'Original answer in A');
            await createRollout('b', b, nextAt, 'Independent answer in B');
            client = open();
            const candidates = ExternalSessionsCandidatesListResponseSchema.parse(await client.call('candidates.list', {
                source: source('a'), searchTarget: 'content', searchTerm: title,
            }));
            expect(candidates).toMatchObject({ ok: true, candidates: [{ remoteSessionId: a }] });
            const candidate = candidates.ok ? candidates.candidates[0] : undefined;
            if (!candidate) throw new Error('Expected candidate from profile A');
            const linked = ExternalSessionLinkEnsureResponseSchema.parse(await client.call('link.ensure', {
                source: source('a'), remoteSessionId: candidate.remoteSessionId, linkData: candidate.linkData,
            }));
            expect(linked).toMatchObject({ ok: true, sessionId: 'linked-profile-a' });
            const link = readExternalSessionLink(fixture.linkedMetadata);
            expect(link).toMatchObject({ remoteSessionId: a, source: { connectedServiceProfileId: 'a' } });
            if (!link) throw new Error('Expected the persisted link');

            const readPage = async (remoteSessionId: string, requestedSource: typeof link.source) => {
                if (!client) throw new Error('Expected machine RPC');
                const page = ExternalSessionTranscriptPageResponseSchema.parse(await client.call('transcript.page', {
                    remoteSessionId, source: requestedSource, direction: 'older',
                }));
                if (!page.ok) throw new Error(JSON.stringify(page));
                return page;
            };
            const readAfter = async (cursor: string) => {
                if (!client) throw new Error('Expected machine RPC');
                return ExternalSessionTranscriptReadAfterResponseSchema.parse(await client.call('transcript.readAfter', {
                    remoteSessionId: link.remoteSessionId, source: link.source, cursor,
                }));
            };
            const before = await readPage(link.remoteSessionId, link.source);
            expect(before.items).toHaveLength(2);
            expect(JSON.stringify(before.items)).toContain('Original answer in A');
            if (!before.tailCursor) throw new Error('Expected the original tail cursor');
            await appendFile(rolloutA.path, message(nextAt, 'assistant', 'Appended answer in A'));
            const appended = await readAfter(before.tailCursor);
            expect(appended).toMatchObject({ ok: true, truncated: false, items: [expect.any(Object)] });
            if (!appended.ok || !appended.nextCursor) throw new Error('Expected appended tail cursor');
            expect(JSON.stringify(appended.items)).toContain('Appended answer in A');
            expect(await readAfter(appended.nextCursor)).toMatchObject({ ok: true, items: [], truncated: false });

            await writeFile(rolloutA.path, rolloutA.header + message(nextAt, 'user', title) + message(nextAt, 'assistant', 'Rewritten answer in A'));
            await client.registration.dispose();
            client = open();
            expect(await readAfter(appended.nextCursor)).toMatchObject({ ok: true, items: [], truncated: true });
            const reopened = await readPage(link.remoteSessionId, link.source);
            const independent = await readPage(b, source('b'));
            expect(reopened.items).toHaveLength(2);
            expect(JSON.stringify(reopened.items)).toContain('Rewritten answer in A');
            expect(JSON.stringify(reopened.items)).not.toMatch(/Original answer in A|Appended answer in A|Independent answer in B/);
            expect(independent.items).toHaveLength(2);
            expect(JSON.stringify(independent.items)).toContain('Independent answer in B');
        } finally {
            fixture.linkedMetadata = undefined;
            await client?.registration.dispose();
            await rm(root, { recursive: true, force: true });
        }
    });

    it('reports a connected home that has never been materialized as unavailable, not an invalid plugin result', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-codex-absent-home-'));
        let registration: ReturnType<typeof registerMachineExternalSessionsRpcHandlers> | undefined;
        try {
            fixture.activeServerDir = join(root, 'server');
            const rpc = new RpcHandlerManager({ scopePrefix: 'fixture-machine', encryptionMode: 'plain' });
            registration = registerMachineExternalSessionsRpcHandlers({ rpcHandlerManager: rpc });
            const page = ExternalSessionsCandidatesListResponseSchema.parse(await rpc.handleRequest({
                method: 'fixture-machine:daemon.externalSessions.candidates.list', timeoutMs: null,
                params: { machineId: 'fixture-machine', agentId: 'codex',
                    source: { kind: 'codexHome', home: 'connectedService', connectedServiceId: 'openai-codex', connectedServiceProfileId: 'not-launched' },
                    searchTarget: 'content', searchTerm: 'silver meadow', budgetMs: 30_000 },
            }));
            expect(page).toMatchObject({ ok: false, errorCode: 'agent_unavailable', retryable: true });
        } finally { await registration?.dispose(); await rm(root, { recursive: true, force: true }); }
    });
});
