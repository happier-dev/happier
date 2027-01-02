import { expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { renderHook } from '@/dev/testkit';
import { SESSION_MESSAGE_NO_USER_ATTENTION_IMPACT } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { createArtifactInventoryDemandHarness, initializeArtifactInventoryDemandHarness } from '@/dev/testkit/harness/artifactInventoryDemandHarness';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
await initializeArtifactInventoryDemandHarness();
const { storage } = await import('@/sync/domains/state/storage');
const { publishSessionRecordHistorySocketUpdate } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { useAllowedActions } = await import('./useAllowedActions');
const { installSessionOpsNetworkBoundary } = await import('@/dev/testkit/harness/sessionOpsNetworkBoundary');
const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { encodeBase64 } = await import('@/encryption/base64');
const { Encryption } = await import('@/sync/encryption/encryption');
const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
const { disconnectActiveServerConnection, restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');

const sessionId = 'lead-session';
const event = { type: 'allowed-action', v: 1, actionId: 'discussion.post', title: 'Post in Discussion',
    settledAtMs: 99, outcome: 'partly' };
const row = { sessionId, id: 'plain-row', localId: 'allowed-action:invocation', seq: 4, createdAt: 100, updatedAt: 100,
    encryptionMode: 'plain', content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id: 'plain-row', data: event } } } };

it('reads once for either Project size and retries a failed live refresh', async () => {
    const requests: { sessionIds: string[]; allowedActions: { before?: object } }[] = [];
    let mode: 'failure' | 'ready' = 'ready';
    const fixture = await createArtifactInventoryDemandHarness({ async handleRequest(url, init) {
        if (url.pathname !== '/v2/sessions/read-batch' || typeof init?.body !== 'string') return null;
        const request = JSON.parse(init.body);
        if (!request.allowedActions) return null;
        requests.push(request);
        if (mode === 'failure') return Response.json({}, { status: 503 });
        const foreign = { ...row, id: 'unknown', content: { ...row.content,
            v: { ...row.content.v, content: { type: 'event', data: { ...event, type: 'future-action' } } } } };
        const copied = { ...row, id: 'copied', content: { ...row.content,
            v: { ...row.content.v, meta: { forkVisualOriginV1: { v: 1, serverId: 'home', sessionId: 'parent-session', sourceMessageId: 'source', sourceSeq: 1 } } } } };
        return Response.json({ results: [], allowedActions: { rows: [row, foreign, copied], nextCursor: null } });
    } });
    try {
        const serverId = storage.getState().settingsScope!.serverId;
        const hook = await renderHook(({ count, enabled }) => useAllowedActions({ kind: 'project', serverId,
            sessionIds: [sessionId, ...Array.from({ length: count - 1 }, (_, index) => 'session-' + index)] }, { enabled }),
        { initialProps: { count: 2, enabled: false } });
        try {
            expect(requests).toEqual([]);
            await hook.rerender({ count: 2, enabled: true });

            await vi.waitFor(() => expect(hook.getCurrent().entries).toEqual([
                { sessionId, rowId: 'plain-row', title: event.title, settledAtMs: 99, outcome: 'partly',
                    chatTarget: { serverId, sessionId, jumpToSeq: 4 } },
            ]));
            expect(requests).toHaveLength(1);
            expect(requests[0]?.sessionIds).toHaveLength(2);
            await hook.rerender({ count: 20, enabled: true });
            await vi.waitFor(() => expect(hook.getCurrent().entries).toHaveLength(1));
            expect(requests).toHaveLength(2);
            expect(requests[1]?.sessionIds).toHaveLength(20);
            mode = 'failure';
            await act(async () => publishSessionRecordHistorySocketUpdate(serverId, fixture.accountId, {
                t: 'new-message', sid: sessionId, delivery: 'hint',
                message: { id: 'new-row', seq: 6, localId: 'allowed-action:7af375d1-ec7e-4450-9218-0a6e74922e50', messageRole: 'event',
                    attentionImpact: SESSION_MESSAGE_NO_USER_ATTENTION_IMPACT, createdAt: 102, updatedAt: 102 },
            }));
            await vi.waitFor(() => expect(hook.getCurrent().failed).toBe(true));
            mode = 'ready';
            await act(async () => hook.getCurrent().retry());
            await vi.waitFor(() => expect(hook.getCurrent().loading).toBe(false));
            expect(hook.getCurrent().failed).toBe(false);
            expect(requests).toHaveLength(4);
        } finally { await hook.unmount(); }
    } finally { await fixture.dispose(); }
});

it('opens a cold encrypted Session and rejects a later plain report without losing a genuinely plain Session', async () => {
    const network = await installSessionOpsNetworkBoundary();
    const accountId = 'encrypted-overview-account';
    const serverUrl = 'https://encrypted-overview.test';
    const secret = new Uint8Array(32).fill(71);
    const key = new Uint8Array(32).fill(17);
    const credentials = { token: createAccountTokenForTests(accountId), secret: encodeBase64(secret) };
    const coldId = 'encrypted-session';
    try {
        await network.addHome(serverUrl, accountId, { encryptionMode: 'e2ee', credentials });
        const writer = await Encryption.create(secret);
        writer.configureNativeCryptoWorker({ routing: { mode: 'off' } });
        await writer.initializeSessions(new Map([[coldId, key]]));
        const cipher = writer.getSessionEncryption(coldId);
        if (!cipher) throw new Error('Expected the writer Session encryption reader');
        const sealed = await cipher.encryptRaw(row.content.v);
        const envelope = encodeBase64(await writer.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'session' }));
        expect(sealed).not.toContain(event.title);
        let calls = 0;
        let reportsPlain = false;
        network.setHttpResponder(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v2/sessions' || path === '/v2/sessions/active') {
                return Response.json({ sessions: [], nextCursor: null, hasNext: false });
            }
            if (path !== '/v2/sessions/read-batch' || typeof init?.body !== 'string' || !JSON.parse(init.body).allowedActions) return null;
            calls += 1;
            const encryptedSessionRow = reportsPlain
                ? { ...row, sessionId: coldId, id: 'mismatched-row' }
                : { ...row, sessionId: coldId, id: 'encrypted-row', encryptionMode: 'e2ee',
                    content: { t: 'encrypted', c: sealed }, opening: { viewerRole: 'owner', dataEncryptionKey: envelope } };
            return Response.json({ results: [], allowedActions: { rows: [encryptedSessionRow, row], nextCursor: null } });
        });
        await upsertAndActivateServer({ serverUrl });
        await restoreConnectionToActiveServer(credentials);
        const scope = getActiveServerAccountScope();
        expect(scope?.accountId).toBe(accountId);
        if (!scope) throw new Error('Expected the encrypted Account to be active');
        const hook = await renderHook(() => useAllowedActions({ kind: 'project', serverId: scope.serverId, sessionIds: [coldId, sessionId] }, { enabled: true }));
        try {
            const entries = () => hook.getCurrent().entries.map(entry => [entry.sessionId, entry.rowId, entry.title]);
            await vi.waitFor(() => expect(entries()).toEqual([[coldId, 'encrypted-row', event.title], [sessionId, row.id, event.title]]));
            expect(calls).toBe(1);
            expect(network.httpRequests.filter(request => new URL(request.url).pathname === '/v2/sessions/' + coldId)).toHaveLength(0);

            reportsPlain = true;
            await act(async () => publishSessionRecordHistorySocketUpdate(scope.serverId, accountId, {
                t: 'session-share-updated', shareId: 'share', sessionId: coldId, accessLevel: 'view', updatedAt: 101,
            }));
            await vi.waitFor(() => {
                expect(calls).toBe(2);
                expect(hook.getCurrent().loading).toBe(false);
            });
            expect(hook.getCurrent().failed).toBe(false);
            expect(entries()).toEqual([[sessionId, row.id, event.title]]);
        } finally { await hook.unmount(); }
    } finally {
        await disconnectActiveServerConnection();
        await network.dispose();
    }
});

async function withOpenProject(
    answer: (before: { rowId: string; createdAtMs: number } | undefined, signal: AbortSignal | null | undefined) => Response | Promise<Response>,
    run: (view: () => ReturnType<typeof useAllowedActions>, push: (localId: string, t?: 'new-message' | 'message-updated') => void,
        accessRevoked: () => void, retire: () => Promise<void>) => Promise<void>,
) {
    const fixture = await createArtifactInventoryDemandHarness({ async handleRequest(url, init) {
        if (url.pathname !== '/v2/sessions/read-batch' || typeof init?.body !== 'string') return null;
        const { allowedActions } = JSON.parse(init.body);
        return allowedActions ? answer(allowedActions.before, init.signal) : null;
    } });
    try {
        const serverId = storage.getState().settingsScope!.serverId;
        const publish = (body: Parameters<typeof publishSessionRecordHistorySocketUpdate>[2]) =>
            publishSessionRecordHistorySocketUpdate(serverId, fixture.accountId, body);
        const hook = await renderHook(() => useAllowedActions({ kind: 'project', serverId, sessionIds: [sessionId] }, { enabled: true }));
        let mounted = true;
        const retire = async () => {
            if (!mounted) return;
            mounted = false;
            await hook.unmount();
        };
        try {
            await run(() => hook.getCurrent(), (localId, t = 'new-message') => publish({ t, sid: sessionId, delivery: 'hint',
                message: { id: 'pushed', seq: 6, localId, messageRole: 'event', createdAt: 110, updatedAt: 111,
                    attentionImpact: SESSION_MESSAGE_NO_USER_ATTENTION_IMPACT } }),
            () => publish({ t: 'session-share-revoked', shareId: 'share', sessionId }), retire);
        } finally { await retire(); }
    } finally { await fixture.dispose(); }
}

const liveLocalId = 'allowed-action:7af375d1-ec7e-4450-9218-0a6e74922e50';
const actionPage = (rows: readonly (typeof row)[], nextCursor: { rowId: string; createdAtMs: number } | null = null) =>
    Response.json({ results: [], allowedActions: { rows, nextCursor } });
const actionRow = (id: string, createdAt: number) => ({ ...row, id, createdAt, updatedAt: createdAt });

it('ignores ten other event deliveries and reads once per new or revised Allowed Action', async () => {
    let calls = 0;
    await withOpenProject(() => { calls += 1; return actionPage([row]); }, async (view, push) => {
        await vi.waitFor(() => expect(view().entries).toHaveLength(1));
        await act(async () => {
            for (let i = 0; i < 10; i++) push('mcp-binding-usage:' + i, i % 2 ? 'new-message' : 'message-updated');
        });
        expect(calls).toBe(1);
        await act(async () => push(liveLocalId));
        await vi.waitFor(() => expect(view().loading).toBe(false));
        expect(calls).toBe(2);
        await act(async () => push(liveLocalId, 'message-updated'));
        await vi.waitFor(() => expect(view().loading).toBe(false));
        expect(calls).toBe(3);
    });
});

it('keeps loaded rows and cursor on overlap, resets on a gap or lost access', async () => {
    const head = actionRow('head', 110);
    const fresh = actionRow('fresh', 120);
    const older = actionRow('older', 100);
    const gap = actionRow('gap', 130);
    const initialCursor = { rowId: head.id, createdAtMs: head.createdAt };
    const keptCursor = { rowId: older.id, createdAtMs: older.createdAt };
    const gapCursor = { rowId: gap.id, createdAtMs: gap.createdAt };
    const requests: (string | null)[] = [];
    let first = [head];
    let cursor = initialCursor;
    await withOpenProject(before => {
        requests.push(before?.rowId ?? null);
        if (!before) return actionPage(first, first.length ? cursor : null);
        if (before.rowId === head.id) return actionPage([older], keptCursor);
        if (before.rowId === older.id) return actionPage([row]);
        return actionPage([]);
    }, async (view, push, accessRevoked) => {
        const ids = () => view().entries.map(entry => entry.rowId);
        await vi.waitFor(() => expect(ids()).toEqual([head.id]));
        await act(async () => view().loadMore());
        await vi.waitFor(() => expect(ids()).toEqual([head.id, older.id]));
        first = [fresh, head];
        await act(async () => push(liveLocalId));
        await vi.waitFor(() => expect(ids()).toEqual([fresh.id, head.id, older.id]));
        await act(async () => view().loadMore());
        await vi.waitFor(() => expect(ids()).toEqual([fresh.id, head.id, older.id, row.id]));
        expect(requests).toEqual([null, head.id, null, older.id]);
        first = [gap];
        cursor = gapCursor;
        await act(async () => push(liveLocalId));
        await vi.waitFor(() => expect(ids()).toEqual([gap.id]));
        expect(view().hasMore).toBe(true);
        const afterGap = actionRow('after-gap', 140);
        first = [afterGap, gap];
        await act(async () => push(liveLocalId));
        await vi.waitFor(() => expect(ids()).toEqual([afterGap.id, gap.id]));
        first = [gap];
        await act(async () => accessRevoked());
        await vi.waitFor(() => expect(ids()).toEqual([gap.id]));
    });
});

it.each([true, false])('advances through unreadable pages within one demand (readable end: %s)', async readable => {
    const requests: (string | null)[] = [];
    const locked = { ...row, id: 'locked', encryptionMode: 'e2ee' };
    const second = { ...locked, id: 'locked-again' };
    await withOpenProject(before => {
        requests.push(before?.rowId ?? null);
        if (!before) return actionPage([locked], { rowId: locked.id, createdAtMs: 101 });
        if (before.rowId === locked.id) return actionPage([second], { rowId: second.id, createdAtMs: 100 });
        return actionPage(readable ? [row] : []);
    }, async view => {
        await vi.waitFor(() => expect(view().loading).toBe(false));
        expect(requests).toEqual([null, locked.id, second.id]);
        expect(view().entries.map(entry => entry.rowId)).toEqual(readable ? [row.id] : []);
        expect(view().hasMore).toBe(false);
    });
});

it('aborts an in-flight cursor continuation when the reader retires', async () => {
    const requests: (string | null)[] = [];
    const locked = { ...row, id: 'locked', encryptionMode: 'e2ee' };
    const next = { ...locked, id: 'locked-again' };
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    let continuationSignal: AbortSignal | null | undefined;
    await withOpenProject((before, signal) => {
        requests.push(before?.rowId ?? null);
        if (!before) return actionPage([locked], { rowId: locked.id, createdAtMs: 101 });
        continuationSignal = signal;
        return pending;
    }, async (view, _push, _accessRevoked, retire) => {
        await vi.waitFor(() => expect(requests).toEqual([null, locked.id]));
        expect(view().loading).toBe(true);
        await retire();
        expect(continuationSignal?.aborted).toBe(true);
        await act(async () => finish(actionPage([next], { rowId: next.id, createdAtMs: 100 })));
        expect(requests).toEqual([null, locked.id]);
    });
});

it('waits for the first Session transcript before reading a presented Overview', async () => {
    let calls = 0;
    const fixture = await createArtifactInventoryDemandHarness({ async handleRequest(url, init) {
        if (url.pathname !== '/v2/sessions/read-batch' || typeof init?.body !== 'string' || !JSON.parse(init.body).allowedActions) return null;
        calls += 1;
        return Response.json({ results: [], allowedActions: { rows: [row], nextCursor: null } });
    } });
    try {
        const serverId = storage.getState().settingsScope!.serverId;
        const hook = await renderHook(() => useAllowedActions({ kind: 'session', serverId, sessionId }, { enabled: true }));
        try {
            expect(calls).toBe(0);
            await act(async () => { storage.getState().applyMessagesLoaded(sessionId); });
            await vi.waitFor(() => expect(hook.getCurrent().entries).toHaveLength(1));
            expect(calls).toBe(1);
        } finally { await hook.unmount(); }
    } finally { await fixture.dispose(); }
});
