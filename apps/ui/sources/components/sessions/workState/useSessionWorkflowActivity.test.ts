import * as React from 'react';
import type { View } from 'react-native';
import type { Message } from '@happier-dev/session-core/messages';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ActionsSettingsV1Schema, setActionApprovalOverride} from '@happier-dev/protocol/actions/actionSettings';
import { FeaturesResponseSchema} from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { type SessionWorkflowRunSnapshotV1 } from '@happier-dev/protocol/sessions/work/workflow/sessionWorkflowRunSnapshotV1';
import { createSessionBoardOutcomeUnknownFailureV1, parseSessionBoardActionPortResultV1, SessionBoardMutationV1Schema } from '@happier-dev/protocol/sessions/board';

import {
    createDeferred,
    makeSessionWorkflowActivityMetadata,
    makeToolCall,
    renderScreen,
    makeSessionWorkflowRunHeadline,
    makeSessionWorkflowRunSnapshot,
    renderHook,
} from '@/dev/testkit';

import { installLocalStorageMock, type LocalStorageMockHandle } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';

// Device storage and network are the only substituted owners; workflow, crypto
// projection, Session hydration, scope lifetime and repository logic remain real.
const kvStore = vi.hoisted(() => new Map<string, string>());
vi.mock('react-native-mmkv', () => ({ MMKV: class {
    getString(key: string) { return kvStore.get(key); }
    set(key: string, value: string) { kvStore.set(key, value); }
    delete(key: string) { kvStore.delete(key); }
    getAllKeys() { return [...kvStore.keys()]; }
    clearAll() { kvStore.clear(); }
} }));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'web' }, AppState: { currentState: 'active', addEventListener: vi.fn(() => ({ remove: vi.fn() })) } });
});
const fetchWorkflowRunSnapshot = vi.fn<(params: { sessionId: string; runId: string }) => Promise<SessionWorkflowRunSnapshotV1 | null>>();
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
const workflowRecordPage = vi.fn<(cursor: string | null) => { runs: SessionWorkflowRunSnapshotV1[]; nextCursor: string | null }>();
const network = vi.hoisted(() => vi.fn<(url: string, init?: RequestInit) => Promise<Response>>());
// Adapt Metro's lazy require to Vitest's module loader; return the real singleton.
const runtimeModule = vi.hoisted(() => ({ sync: null as typeof import('@/sync/sync').sync | null }));
vi.mock('@/sync/runtime/getSyncSingleton', () => ({ getSyncSingleton: () => {
    if (!runtimeModule.sync) throw new Error('Real sync singleton must be loaded before rendering');
    return runtimeModule.sync;
} }));
vi.mock('@/sync/api/session/apiSocket', () => ({ apiSocket: {
    onMessage: vi.fn(), onError: vi.fn(), onReconnected: vi.fn(),
    onStatusChange: vi.fn(() => () => {}), onConnectionStateChange: vi.fn(() => () => {}),
    // A disconnected Account socket carries no Account encryption observation.
    getAccountEncryptionObservationBinding: () => null,
    connect: vi.fn(), disconnect: vi.fn(), initialize: vi.fn(), invalidateRequests: vi.fn(), request: (path: string, init?: RequestInit) => network(`https://workflow.example${path}`, init),
} }));
let localStorage: LocalStorageMockHandle;
let serverId: string;
let restoreBoardPolicy: (() => void) | undefined;
function json(value: unknown, status = 200) { return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } }); }

const headlineRun = makeSessionWorkflowRunHeadline;
const metadata = makeSessionWorkflowActivityMetadata;

function storedWorkflow(value: SessionWorkflowRunSnapshotV1) {
    const { runId } = value;
    return {
        id: `record-${runId}`,
        address: { owner: 'host', namespace: 'activity', kind: 'workflow_run.v1', localId: `activity:workflow_run:v1:${runId}` },
        content: { t: 'plain', v: value }, revision: value.recordRevision === '2' ? 'ssr1.AAAACHN5c3JlY18xAAAAAg' : 'ssr1.AAAACHN5c3JlY18xAAAAAQ',
        createdAt: '2026-09-05T00:00:00.000Z', updatedAt: '2026-09-05T00:00:00.000Z',
    };
}

function snapshot(runId: string, over: Partial<SessionWorkflowRunSnapshotV1> = {}): SessionWorkflowRunSnapshotV1 {
    return makeSessionWorkflowRunSnapshot({ runId, title: `Snapshot ${runId}`, ...over });
}

beforeEach(async () => {
    kvStore.clear();
    localStorage = installLocalStorageMock();
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const { upsertServerProfile, setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
    const { storage } = await import('@/sync/domains/state/storage');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const { sync } = await import('@/sync/syncEngine');
    runtimeModule.sync = sync;
    (sync as unknown as { resetServerScopedRuntimeState(): void }).resetServerScopedRuntimeState();
    resetServerFeaturesClientForTests();
    const home = await upsertServerProfile({ serverUrl: 'https://workflow.example', name: 'Workflow test' });
    await setActiveServerId(home.id, { scope: 'device' });
    serverId = getActiveServerSnapshot().serverId;
    storage.getState().activateProfileScope({ serverId, accountId: 'alice' });
    await TokenStorage.setCredentials({ token: 'e30.eyJzdWIiOiJhbGljZSJ9.signature' });
    fetchWorkflowRunSnapshot.mockReset();
    fetchWorkflowRunSnapshot.mockImplementation(async ({ runId }) => snapshot(runId));
    workflowRecordPage.mockReset();
    workflowRecordPage.mockReturnValue({ runs: [], nextCursor: null });
    network.mockReset();
    network.mockImplementation(async (url, init) => {
        const parsed = new URL(url);
        if (parsed.pathname === '/v1/auth/ping') return json({ ok: true });
        // Session reads arrive on the batch wire; answer each component from the per-Session facts below.
        if (parsed.pathname === '/v2/sessions/read-batch') return createSessionReadBatchFetchBoundary(async (input, init) => network(String(input), init))(url, init);
        if (parsed.pathname === '/v1/features') return json(FeaturesResponseSchema.parse({ features: { sessions: { enabled: true, board: { enabled: true } } }, capabilities: { session: { systemRecords: { protocolVersions: [1] } } } }));
        if (parsed.pathname === '/v2/sessions/sess_1') return json({ session: {
            ...createPlainSessionCurrentProjectionRecordFixture({ id: 'sess_1', active: true, activeAt: 2 }),
        } });
        if (parsed.pathname === '/v1/account/encryption') return json({ mode: 'plain', updatedAt: 1 });
        if (parsed.pathname === '/v1/account/encryption/currentness') return json({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } });
        if (parsed.pathname === '/v2/account/settings') return json({ content: null, version: 0 });
        if (parsed.pathname === '/v2/sessions/sess_1/system-records'
            && parsed.searchParams.get('owner') === 'host'
            && parsed.searchParams.get('namespace') === 'activity'
            && parsed.searchParams.get('kind') === 'workflow_run.v1') {
            const page = workflowRecordPage(parsed.searchParams.get('cursor'));
            return json({ records: page.runs.map(storedWorkflow), nextCursor: page.nextCursor, hasNext: page.nextCursor !== null });
        }
        if (parsed.pathname.endsWith('/system-records/record')) {
            const localId = parsed.searchParams.get('localId')!;
            const runId = localId.replace(/^activity:workflow_run:v1:/, '');
            const value = await fetchWorkflowRunSnapshot({ sessionId: 'sess_1', runId });
            return json({ record: value ? storedWorkflow(value) : null });
        }
        return json({ error: `Unexpected route ${parsed.pathname}` }, 404);
    });
    vi.stubGlobal('fetch', (url: string | URL | Request, init?: RequestInit) => network(String(url), init));
});
afterEach(async () => {
    restoreBoardPolicy?.();
    restoreBoardPolicy = undefined;
    const { resetServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
    await resetServerReachabilitySupervisors();
    localStorage?.restore();
    vi.unstubAllGlobals();
});

async function renderActivity(params: Readonly<{
    metadata: unknown;
    enabled?: boolean;
}>) {
    const { useSessionWorkflowActivity } = await import('./useSessionWorkflowActivity');
    return renderHook(
        (props: { metadata: unknown; enabled?: boolean }) =>
            useSessionWorkflowActivity({ sessionId: 'sess_1', serverId, metadata: props.metadata, enabled: props.enabled }),
        { initialProps: params, flushOptions: { cycles: 40 } },
    );
}

async function renderForToolUseId(params: Readonly<{
    metadata: unknown;
    toolUseId: string | null | undefined;
}>) {
    const { useWorkflowRunForToolUseId, useWorkflowRunHeadlineLookup } = await import('./useSessionWorkflowActivity');
    return renderHook(
        (props: { metadata: unknown; toolUseId: string | null | undefined }) => {
            const headlineLookup = useWorkflowRunHeadlineLookup(props.metadata);
            return useWorkflowRunForToolUseId({ sessionId: 'sess_1', serverId, headlineLookup, toolUseId: props.toolUseId });
        },
        { initialProps: params, flushOptions: { cycles: 40 } },
    );
}

describe('Board Action Account retirement', () => {
    it('retains only the issued Board recovery packet after Account retirement, not the returned mutation metadata', async () => {
        const fallback = network.getMockImplementation()!;
        const { storage } = await import('@/sync/domains/state/storage');
        const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
        const previousSettings = storage.getState().settings;
        const previousSettingsScope = storage.getState().settingsScope;
        restoreBoardPolicy = () => storage.setState({ settings: previousSettings, settingsScope: previousSettingsScope });
        const scope = { serverId, accountId: 'alice' };
        const settings = {
            ...storage.getState().settings,
            actionsSettingsV1: setActionApprovalOverride({
                settings: ActionsSettingsV1Schema.parse({ v: 1 }),
                actionId: 'session.board.layout.update', surface: 'ui', approvalRequired: false,
            }),
        };
        // This Account has explicitly opted out through the supported persisted policy.
        saveAccountSettings(scope, settings, 1);
        storage.setState({ settings, settingsScope: scope });
        const issued = createDeferred<string>();
        const acknowledgement = createDeferred<Response>();
        network.mockImplementation(async (url, init) => {
            const pathname = new URL(url).pathname;
            if (pathname === '/v2/account/settings') return json({ content: { t: 'plain', v: settings }, version: 1 });
            if (pathname.endsWith('/system-records/record')) return json({ record: null });
            if (pathname.endsWith('/board') && init?.method === 'PUT') {
                issued.resolve(String(init.body));
                return acknowledgement.promise;
            }
            return fallback(url, init);
        });
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const executor = createDefaultActionExecutor({ resolveServerIdForSessionId: () => serverId });
        const intent = {
            sessionId: 'sess_1', expectedLayoutRevision: null,
            operation: { op: 'tab.create', tabId: 'overview', title: 'Private title' },
        } as const;
        const pending = executor.execute('session.board.layout.update', intent, { surface: 'ui', serverId, defaultSessionId: 'sess_1' });
        const requestBody = await issued.promise;
        const mutationRequest = SessionBoardMutationV1Schema.parse(JSON.parse(requestBody));
        expect(mutationRequest).toMatchObject({ operation: 'update_layout', expectedLayoutRevision: null,
            layoutContent: { t: 'plain', v: { v: 1, tabs: [{ id: 'overview', title: 'Private title' }] } } });
        const expectedRecovery = createSessionBoardOutcomeUnknownFailureV1({
            actionId: 'session.board.layout.update', serverId, sessionId: 'sess_1', requestBody, mutationRequest, intent,
        });
        // Verify the expected packet at the same strict boundary that rejects the observed output.
        expect(parseSessionBoardActionPortResultV1('session.board.layout.update', intent, expectedRecovery, {
            expectedServerId: serverId, expectedSessionId: 'sess_1',
        })).toMatchObject({ success: true, kind: 'failure' });
        // Retire the captured Account through its credential owner, not only the focused store projection.
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        expect(await TokenStorage.setCredentialsForServerUrl('https://workflow.example', { serverId }, {
            token: createAccountTokenForTests('bob'),
        })).toBe(true);
        storage.getState().activateProfileScope({ serverId, accountId: 'bob' });
        acknowledgement.resolve(json({ operation: 'update_layout', outcome: 'updated', layoutRevision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ' }));
        const result = await pending;
        expect(result).toEqual({ ...expectedRecovery, requestId: expect.any(String) });
        expect(JSON.stringify(result)).not.toContain('ssr1.');
    });
});

describe('useSessionWorkflowActivity — active workflow refresh continuity', () => {
    it('does not recover missing Home authority from the ambient active Home', async () => {
        const { useSessionWorkflowActivity } = await import('./useSessionWorkflowActivity');
        const hook = await renderHook(
            () => useSessionWorkflowActivity({
                sessionId: 'sess_1',
                metadata: metadata([headlineRun({ runId: 'run_without_home' })]),
            }),
            { flushOptions: { cycles: 40 } },
        );

        expect(hook.getCurrent().runDetailById.get('run_without_home')).toEqual({
            state: 'missing',
            runId: 'run_without_home',
            reason: 'offline',
        });
        expect(fetchWorkflowRunSnapshot).not.toHaveBeenCalled();
    });

    it('selects the provenance-bounded predecessor workflow reader before the read and never fabricates host-V1 authority', async () => {
        const fallback = network.getMockImplementation()!;
        const seenRecordRequests: Array<{ url: URL; headers: Headers }> = [];
        network.mockImplementation(async (url, init) => {
            const parsed = new URL(url);
            if (parsed.pathname === '/v1/features') {
                return json({ error: 'Feature endpoint is unavailable on this predecessor' }, 404);
            }
            if (parsed.pathname.endsWith('/system-records/record')) {
                seenRecordRequests.push({ url: parsed, headers: new Headers(init?.headers) });
                const localId = parsed.searchParams.get('localId')!;
                const runId = localId.replace(/^activity:workflow_run:v1:/, '');
                return json({ record: {
                    id: `legacy-${runId}`,
                    sessionId: 'sess_1',
                    namespace: 'activity',
                    kind: 'workflow_run.v1',
                    localId,
                    content: { t: 'plain', v: snapshot(runId, { title: 'Loaded through predecessor transport' }) },
                    createdAt: '2026-09-05T00:00:00.000Z',
                    updatedAt: '2026-09-05T00:00:00.000Z',
                } });
            }
            return await fallback(url, init);
        });

        const hook = await renderActivity({ metadata: metadata([headlineRun({ runId: 'run_legacy' })]) });

        await vi.waitFor(() => {
            expect(hook.getCurrent().loadedRunsById.get('run_legacy')?.title).toBe('Loaded through predecessor transport');
        });
        expect(seenRecordRequests).toHaveLength(1);
        expect(seenRecordRequests[0].url.searchParams.has('owner')).toBe(false);
        expect(seenRecordRequests[0].headers.has('x-happier-session-system-records-protocol')).toBe(false);
        expect(seenRecordRequests[0].headers.has('x-happier-plugin-id')).toBe(false);
    });

    it('reports unavailable Home authority instead of leaving a workflow loading indefinitely', async () => {
        serverId = '';
        const hook = await renderActivity({ metadata: metadata([headlineRun({ runId: 'run_a' })]) });
        expect(hook.getCurrent().runDetailById.get('run_a')).toEqual({ state: 'missing', runId: 'run_a', reason: 'offline' });
        expect(fetchWorkflowRunSnapshot).not.toHaveBeenCalled();
    });

    it('discards a late workflow read when another Account takes the same Home', async () => {
        const pending = createDeferred<SessionWorkflowRunSnapshotV1 | null>();
        fetchWorkflowRunSnapshot.mockImplementation(() => pending.promise);
        const props = { metadata: metadata([headlineRun({ runId: 'run_late' })]) };
        const hook = await renderActivity(props);
        expect(fetchWorkflowRunSnapshot).toHaveBeenCalledWith({ sessionId: 'sess_1', runId: 'run_late' });
        const { act } = await import('react-test-renderer');
        const { storage } = await import('@/sync/domains/state/storage');
        await act(async () => {
            storage.getState().activateProfileScope({ serverId, accountId: 'bob' });
            (runtimeModule.sync as unknown as { resetServerScopedRuntimeState(): void })
                .resetServerScopedRuntimeState();
            pending.resolve(snapshot('run_late', { title: 'Retired Account private detail' }));
        });
        await hook.rerender(props);
        expect(JSON.stringify([...hook.getCurrent().runDetailById.values()])).not.toContain('Retired Account private detail');
        expect(hook.getCurrent().loadedRunsById.size).toBe(0);
    });

    it('keeps the previous loaded snapshot visible while a newer record revision is refetched', async () => {
        const nextFetch = createDeferred<SessionWorkflowRunSnapshotV1 | null>();
        fetchWorkflowRunSnapshot
            .mockResolvedValueOnce(snapshot('run_a', { title: 'Loaded revision 1', recordRevision: '1' }))
            .mockReturnValueOnce(nextFetch.promise);

        const hook = await renderActivity({
            metadata: metadata([headlineRun({ runId: 'run_a', recordRevision: '1', recordUpdatedAt: 1 })]),
        });
        expect(hook.getCurrent().runDetailById.get('run_a')).toMatchObject({
            state: 'loaded',
            snapshot: expect.objectContaining({ title: 'Loaded revision 1' }),
        });
        const strictRead = network.mock.calls
            .map(([url, init]) => ({ url: new URL(url), headers: new Headers(init?.headers) }))
            .find(({ url }) => url.pathname.endsWith('/system-records/record'));
        expect(strictRead?.url.searchParams.get('owner')).toBe('host');
        expect(strictRead?.headers.get('x-happier-session-system-records-protocol')).toBe('1');
        expect(strictRead?.headers.has('x-happier-plugin-id')).toBe(false);

        await hook.rerender({
            metadata: metadata([headlineRun({ runId: 'run_a', recordRevision: '2', recordUpdatedAt: 2 })]),
        });

        expect(hook.getCurrent().runDetailById.get('run_a')).toMatchObject({
            state: 'loaded',
            snapshot: expect.objectContaining({ title: 'Loaded revision 1' }),
        });
        expect(hook.getCurrent().loadedRunsById.get('run_a')?.title).toBe('Loaded revision 1');

        nextFetch.resolve(snapshot('run_a', { title: 'Loaded revision 2', recordRevision: '2' }));
        await hook.rerender({
            metadata: metadata([headlineRun({ runId: 'run_a', recordRevision: '2', recordUpdatedAt: 2 })]),
        });
        expect(hook.getCurrent().loadedRunsById.get('run_a')?.title).toBe('Loaded revision 2');
    });
});

describe('useWorkflowRunForToolUseId — UIW4 tool-use-id join', () => {
    it('(a) joins by workflowToolUseId even when it differs from runId', async () => {
        const md = metadata([
            headlineRun({ runId: 'run_internal', workflowToolUseId: 'toolu_card' }),
        ]);
        const hook = await renderForToolUseId({ metadata: md, toolUseId: 'toolu_card' });

        expect(hook.getCurrent().runHeadline?.runId).toBe('run_internal');
        expect(fetchWorkflowRunSnapshot).toHaveBeenCalledWith({ sessionId: 'sess_1', runId: 'run_internal' });
        expect(hook.getCurrent().detail).toMatchObject({ state: 'loaded', runId: 'run_internal' });
    });

    it('(b) falls back to runId when no workflowToolUseId matches', async () => {
        const md = metadata([
            headlineRun({ runId: 'toolu_card', workflowToolUseId: 'toolu_other' }),
        ]);
        const hook = await renderForToolUseId({ metadata: md, toolUseId: 'toolu_card' });

        expect(hook.getCurrent().runHeadline?.runId).toBe('toolu_card');
        expect(fetchWorkflowRunSnapshot).toHaveBeenCalledWith({ sessionId: 'sess_1', runId: 'toolu_card' });
    });

    it('(c) does NOT resolve the headline primaryRunId when the tool id maps to a non-primary run', async () => {
        const md = metadata(
            [
                headlineRun({ runId: 'run_primary', workflowToolUseId: 'toolu_primary' }),
                headlineRun({ runId: 'run_secondary', workflowToolUseId: 'toolu_secondary' }),
            ],
            { primaryRunId: 'run_primary' },
        );
        const hook = await renderForToolUseId({ metadata: md, toolUseId: 'toolu_secondary' });

        expect(hook.getCurrent().runHeadline?.runId).toBe('run_secondary');
        expect(fetchWorkflowRunSnapshot).toHaveBeenCalledWith({ sessionId: 'sess_1', runId: 'run_secondary' });
        expect(fetchWorkflowRunSnapshot).not.toHaveBeenCalledWith({ sessionId: 'sess_1', runId: 'run_primary' });
    });

    it('opens the oldest of six completed runs when the five-entry headline has lost its tool id', async () => {
        const recentRuns = Array.from({ length: 5 }, (_, i) => headlineRun({
            runId: `run_recent_${i}`, workflowToolUseId: `toolu_recent_${i}`, status: 'complete',
        }));
        const oldest = snapshot('run_oldest', { workflowToolUseId: 'toolu_oldest', title: 'The oldest detail', status: 'complete' });
        workflowRecordPage.mockImplementation((cursor) => cursor === null
            ? { runs: recentRuns.map((run) => snapshot(run.runId, { workflowToolUseId: run.workflowToolUseId, status: 'complete' })), nextCursor: 'older-page' }
            : { runs: [oldest], nextCursor: null });
        fetchWorkflowRunSnapshot.mockImplementation(async ({ runId }) => runId === oldest.runId ? oldest : null);
        const hook = await renderForToolUseId({ metadata: metadata([], { recentRuns }), toolUseId: 'toolu_oldest' });
        expect(hook.getCurrent().runHeadline).toBeNull();
        expect(hook.getCurrent().detail).toMatchObject({ state: 'loaded', runId: oldest.runId, snapshot: { title: oldest.title } });
        await hook.rerender({ metadata: metadata([], { recentRuns }), toolUseId: oldest.runId });
        expect(hook.getCurrent().detail).toMatchObject({ state: 'loaded', runId: oldest.runId, snapshot: { title: oldest.title } });
    });

    it('Find searches stored Workflow detail absent from the headline and tool input', async () => {
        const { createTestSessionTranscriptSource } = await import('@/dev/testkit/sessionTranscriptSource');
        const { TranscriptFindSurface } = await import('../transcript/find/TranscriptFindSurface');
        const { createTranscriptFindModel } = await import('../transcript/find/useTranscriptFind');
        const { buildChatListItems } = await import('../chatListItems');
        const message: Message = { kind: 'tool-call', id: 'old-workflow-card', localId: null, createdAt: 1, children: [],
            tool: makeToolCall({ id: 'toolu_oldest', name: 'Workflow', input: { name: 'Shell title' } }) };
        workflowRecordPage.mockReturnValue({ runs: [snapshot('run_oldest', {
            workflowToolUseId: message.tool.id, title: 'Searchable old detail', status: 'complete',
        })], nextCursor: null });
        const source = { ...createTestSessionTranscriptSource({ sessionId: 'sess_1', serverId, messages: [message] }), kind: 'app' as const };
        let corpus: import('../transcript/find/useTranscriptFind').TranscriptFindCorpus = {
            messages: [message], history: { isLoaded: true, hasOlder: false, isLoadingOlder: false },
        };
        const model = createTranscriptFindModel({ readCorpus: () => corpus, loadPage: null,
            jumpToTarget: async (target) => ({ status: 'scrolled', target }), reveal: async () => {} });
        model.open();
        model.setQuery('Searchable old detail');
        const screen = await renderScreen(React.createElement(TranscriptFindSurface, {
            model, source, sessionId: 'sess_1', serverId, viewportRef: React.createRef<React.ElementRef<typeof View>>(),
            items: buildChatListItems({ messageIdsOldestFirst: [message.id], messagesById: { [message.id]: message }, pendingMessages: [] }),
            publishCorpus: (next) => { corpus = next; }, measureMessage: () => null, contentHeight: 0, children: null,
        }), { flushOptions: { cycles: 60 } });
        try {
            expect(model.status).toMatchObject({ kind: 'results', total: 1 });
        } finally { await screen.unmount(); model.dispose(); }
    });

    it('Find parses a shared Workflow headline once per metadata snapshot while refreshed runs stay visible', async () => {
        const { createTestSessionTranscriptSource } = await import('@/dev/testkit/sessionTranscriptSource');
        const { TranscriptFindSurface } = await import('../transcript/find/TranscriptFindSurface');
        const { createTranscriptFindModel } = await import('../transcript/find/useTranscriptFind');
        const { buildChatListItems } = await import('../chatListItems');
        const makeWorkflowMessage = (id: string, createdAt: number): Extract<Message, { kind: 'tool-call' }> => ({
            kind: 'tool-call', id: `workflow-card-${id}`, localId: null, createdAt, children: [],
            tool: makeToolCall({ id: `toolu_${id}`, name: 'Workflow', input: { name: `Workflow ${id}` } }),
        });
        const visible = makeWorkflowMessage('visible', 1);
        const unrelated = Array.from({ length: 6 }, (_, index) => makeWorkflowMessage(`unrelated_${index}`, index + 2));
        const refreshed = makeWorkflowMessage('refreshed', 8);
        const messages = [visible, ...unrelated, refreshed];
        const sessionMetadata = createSessionFixture().metadata!;
        const trackHeadlineReads = (value: ReturnType<typeof metadata>) => {
            let reads = 0;
            const headline = value.sessionWorkflowActivityHeadlineV1;
            return {
                value: {
                    ...sessionMetadata,
                    ...value,
                    get sessionWorkflowActivityHeadlineV1() {
                        reads += 1;
                        return headline;
                    },
                },
                reads: () => reads,
            };
        };
        const initial = trackHeadlineReads(metadata([
            headlineRun({ runId: 'run_visible', workflowToolUseId: visible.tool.id }),
        ]));
        const next = trackHeadlineReads(metadata([
            headlineRun({ runId: 'run_visible', workflowToolUseId: visible.tool.id }),
            headlineRun({ runId: 'run_refreshed', workflowToolUseId: refreshed.tool.id }),
        ]));
        const snapshots = new Map([
            ['run_visible', snapshot('run_visible', { workflowToolUseId: visible.tool.id, title: 'Visible workflow run' })],
            ['run_refreshed', snapshot('run_refreshed', { workflowToolUseId: refreshed.tool.id, title: 'Refreshed workflow run' })],
        ]);
        fetchWorkflowRunSnapshot.mockImplementation(async ({ runId }) => snapshots.get(runId) ?? null);
        const source = { ...createTestSessionTranscriptSource({
            sessionId: 'sess_1', serverId, messages, metadata: initial.value,
        }), kind: 'app' as const };
        let corpus: import('../transcript/find/useTranscriptFind').TranscriptFindCorpus = {
            messages, history: { isLoaded: true, hasOlder: false, isLoadingOlder: false },
        };
        const model = createTranscriptFindModel({ readCorpus: () => corpus, loadPage: null,
            jumpToTarget: async (target) => ({ status: 'scrolled', target }), reveal: async () => {} });
        model.open();
        model.setQuery('Visible workflow run');
        const screen = await renderScreen(React.createElement(TranscriptFindSurface, {
            model, source, sessionId: 'sess_1', serverId, viewportRef: React.createRef<React.ElementRef<typeof View>>(),
            items: buildChatListItems({ messageIdsOldestFirst: messages.map((message) => message.id),
                messagesById: Object.fromEntries(messages.map((message) => [message.id, message])), pendingMessages: [] }),
            publishCorpus: (published) => { corpus = published; }, measureMessage: () => null, contentHeight: 0, children: null,
        }), { flushOptions: { cycles: 60 } });
        try {
            await vi.waitFor(() => expect(model.status).toMatchObject({ kind: 'results', total: 1 }));
            expect(initial.reads()).toBe(1);

            const { act } = await import('react-test-renderer');
            await act(async () => {
                source.update({ messages, metadata: next.value, agentState: null, reducerState: null });
            });
            model.setQuery('Refreshed workflow run');
            await vi.waitFor(() => expect(model.status).toMatchObject({ kind: 'results', total: 1 }));
            expect(next.reads()).toBe(1);
        } finally { await screen.unmount(); model.dispose(); }
    });

    it('Find does not parse a Workflow headline for a visible plain-text window across metadata changes', async () => {
        const { createTestSessionTranscriptSource } = await import('@/dev/testkit/sessionTranscriptSource');
        const { TranscriptFindSurface } = await import('../transcript/find/TranscriptFindSurface');
        const { createTranscriptFindModel } = await import('../transcript/find/useTranscriptFind');
        const { buildChatListItems } = await import('../chatListItems');
        const message: Message = {
            kind: 'user-text', id: 'plain-text-message', localId: null, createdAt: 1, text: 'Plain text result',
        };
        const sessionMetadata = createSessionFixture().metadata!;
        const trackHeadlineReads = (value: ReturnType<typeof metadata>) => {
            let reads = 0;
            const headline = value.sessionWorkflowActivityHeadlineV1;
            return {
                value: {
                    ...sessionMetadata,
                    ...value,
                    get sessionWorkflowActivityHeadlineV1() {
                        reads += 1;
                        return headline;
                    },
                },
                reads: () => reads,
            };
        };
        const initial = trackHeadlineReads(metadata([
            headlineRun({ runId: 'run_earlier', workflowToolUseId: 'toolu_earlier' }),
        ]));
        const next = trackHeadlineReads(metadata([
            headlineRun({ runId: 'run_earlier', workflowToolUseId: 'toolu_earlier' }),
            headlineRun({ runId: 'run_refreshed', workflowToolUseId: 'toolu_refreshed' }),
        ]));
        const source = { ...createTestSessionTranscriptSource({
            sessionId: 'sess_1', serverId, messages: [message], metadata: initial.value,
        }), kind: 'app' as const };
        let corpus: import('../transcript/find/useTranscriptFind').TranscriptFindCorpus = {
            messages: [message], history: { isLoaded: true, hasOlder: false, isLoadingOlder: false },
        };
        const model = createTranscriptFindModel({ readCorpus: () => corpus, loadPage: null,
            jumpToTarget: async (target) => ({ status: 'scrolled', target }), reveal: async () => {} });
        model.open();
        model.setQuery('Plain text result');
        const screen = await renderScreen(React.createElement(TranscriptFindSurface, {
            model, source, sessionId: 'sess_1', serverId, viewportRef: React.createRef<React.ElementRef<typeof View>>(),
            items: buildChatListItems({ messageIdsOldestFirst: [message.id], messagesById: { [message.id]: message }, pendingMessages: [] }),
            publishCorpus: (published) => { corpus = published; }, measureMessage: () => null, contentHeight: 0, children: null,
        }), { flushOptions: { cycles: 60 } });
        try {
            await vi.waitFor(() => expect(model.status).toMatchObject({ kind: 'results', total: 1 }));
            expect(initial.reads()).toBe(0);

            const { act } = await import('react-test-renderer');
            await act(async () => {
                source.update({ messages: [message], metadata: next.value, agentState: null, reducerState: null });
            });
            model.setQuery('Plain text');
            await vi.waitFor(() => expect(model.status).toMatchObject({ kind: 'results', total: 1 }));
            expect(next.reads()).toBe(0);
        } finally { await screen.unmount(); model.dispose(); }
    });

    it('reports a missing record after exhausting the scoped Workflow history', async () => {
        const md = metadata(
            [headlineRun({ runId: 'run_primary', workflowToolUseId: 'toolu_primary' })],
            { primaryRunId: 'run_primary' },
        );
        const hook = await renderForToolUseId({ metadata: md, toolUseId: 'toolu_unmatched' });

        expect(hook.getCurrent().runHeadline).toBeNull();
        expect(hook.getCurrent().detail).toMatchObject({ state: 'missing', reason: 'not_found' });
        expect(fetchWorkflowRunSnapshot).not.toHaveBeenCalledWith({ sessionId: 'sess_1', runId: 'run_primary' });
    });

    it('(d) two different tool ids resolve two different runs independently (no cross-pollution)', async () => {
        const md = metadata([
            headlineRun({ runId: 'run_a', workflowToolUseId: 'toolu_a' }),
            headlineRun({ runId: 'run_b', workflowToolUseId: 'toolu_b' }),
        ]);

        const cardA = await renderForToolUseId({ metadata: md, toolUseId: 'toolu_a' });
        const cardB = await renderForToolUseId({ metadata: md, toolUseId: 'toolu_b' });

        expect(cardA.getCurrent().runHeadline?.runId).toBe('run_a');
        expect(cardB.getCurrent().runHeadline?.runId).toBe('run_b');
        expect(cardA.getCurrent().detail).toMatchObject({ state: 'loaded', runId: 'run_a' });
        expect(cardB.getCurrent().detail).toMatchObject({ state: 'loaded', runId: 'run_b' });
        expect(fetchWorkflowRunSnapshot).toHaveBeenCalledWith({ sessionId: 'sess_1', runId: 'run_a' });
        expect(fetchWorkflowRunSnapshot).toHaveBeenCalledWith({ sessionId: 'sess_1', runId: 'run_b' });
    });

    it('(e) matches against a recentRuns (terminal/completed) run, not only activeRuns', async () => {
        const md = metadata(
            [headlineRun({ runId: 'run_active', workflowToolUseId: 'toolu_active' })],
            {
                recentRuns: [
                    headlineRun({ runId: 'run_done', status: 'complete', workflowToolUseId: 'toolu_done' }),
                ],
            },
        );
        const hook = await renderForToolUseId({ metadata: md, toolUseId: 'toolu_done' });

        expect(hook.getCurrent().runHeadline?.runId).toBe('run_done');
        expect(fetchWorkflowRunSnapshot).toHaveBeenCalledWith({ sessionId: 'sess_1', runId: 'run_done' });
        expect(hook.getCurrent().detail).toMatchObject({ state: 'loaded', runId: 'run_done' });
    });
});
