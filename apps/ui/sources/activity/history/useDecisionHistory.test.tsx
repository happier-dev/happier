import { afterEach, expect, it } from 'vitest';
import { act, createDeferred, createSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createLockedEncryptedSessionByIdResponseFixture, createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { useDecisionHistory } from './useDecisionHistory';
import type { DecisionHistoryInput } from './decisionHistoryTypes';

let home: Awaited<ReturnType<typeof serveAccountHomes>> | undefined;
const original = storage.getState();

afterEach(async () => {
    standardCleanup();
    retireActiveServerAccountScopeLifetime();
    storage.setState({ profileScope: original.profileScope, sessions: original.sessions });
    await home?.dispose();
    home = undefined;
});

const answer = (createdAt: number, completedAt: number) => ({
    tool: 'AskUserQuestion', kind: 'user_action', status: 'approved' as const,
    arguments: { questions: [{ question: 'Choose', header: 'Scope', options: [{ label: 'Local' }] }] },
    createdAt, completedAt, answers: { Choose: 'Local' },
    answeringClientCategory: 'ios' as const,
});

function batchReads() {
    return home!.requests.filter(request => request.path === '/v2/sessions/read-batch')
        .map(request => SessionReadBatchRequestV1Schema.parse(request.body));
}

it.each([2, 20, 200, 201])('hydrates %i visible Sessions in one Home batch and no reads on equal input', async count => {
    home = await serveAccountHomes({
        homes: [{ key: 'a', serverUrl: 'https://history-volume.test', accountId: 'account-a' }],
        route(request) {
            if (request.path !== '/v2/sessions/read-batch') return undefined;
            const { sessionIds } = SessionReadBatchRequestV1Schema.parse(request.body);
            return Response.json({ results: sessionIds.map(sessionId => ({ sessionId,
                detail: { status: 200, body: { session: createPlainSessionByIdResponseFixture(createSessionFixture({
                    id: sessionId, agentState: { requests: {}, completedRequests: { reused: answer(10, 20) } },
                })).session, observationCursor: 1 } },
            })) });
        },
    });
    const target = home.homes.a!;
    const scope = { serverId: target.id, accountId: 'account-a' };
    publishAppliedActiveServerSnapshot({ serverId: scope.serverId, serverUrl: target.serverUrl, generation: 0 });
    storage.setState({ profileScope: scope, sessions: {} });
    const visibleSources = Array.from({ length: count }, (_, index) => ({ scope, sessionId: `session-${index}` }));
    const props = { enabled: false, page: { visibleSources, hasMore: true, loadMore: () => {} } };
    const screen = await renderHook((input: DecisionHistoryInput) => useDecisionHistory(input), { initialProps: props });
    expect(screen.getCurrent().status).toBe('idle');
    expect(batchReads()).toHaveLength(0);
    await screen.rerender({ ...props, enabled: true });
    await expect.poll(() => screen.getCurrent().rows.length).toBe(count);
    expect(batchReads().map(batch => batch.sessionIds.length)).toEqual([count]);
    expect(batchReads().every(batch => !batch.includeTurns && !batch.includeMessages)).toBe(true);
    await screen.rerender({ ...props, enabled: true, page: { ...props.page, visibleSources: [...visibleSources] } });
    expect(batchReads()).toHaveLength(1);
    expect(screen.getCurrent().rows[0]).toMatchObject({ occurrence: { ...scope, requestId: 'reused', requestCreatedAt: 10 },
        completedAt: 20, answeringClientCategory: 'ios' });
});

it('keeps More across an empty page, publishes each Home independently and preserves a denied sibling', async () => {
    const slow = createDeferred<void>();
    home = await serveAccountHomes({
        homes: [{ key: 'a', serverUrl: 'https://history-one.test', accountId: 'account-a' },
            { key: 'b', serverUrl: 'https://history-two.test', accountId: 'account-b' }],
        async route(request) {
            if (request.path !== '/v2/sessions/read-batch') return undefined;
            if (request.url.hostname === 'history-two.test') await slow.promise;
            const { sessionIds } = SessionReadBatchRequestV1Schema.parse(request.body);
            return Response.json({ results: sessionIds.map(sessionId => ({ sessionId,
                detail: sessionId === 'denied' ? { status: 403, body: { error: 'forbidden' } }
                    : { status: 200, body: { session: createPlainSessionByIdResponseFixture(createSessionFixture({
                        id: sessionId, agentState: { requests: {}, completedRequests: sessionId === 'empty' ? {} : {
                            reused: answer(11, request.url.hostname === 'history-two.test' ? 42 : 30),
                        } },
                    })).session, observationCursor: 1 } },
            })) });
        },
    });
    const a = home.homes.a!, b = home.homes.b!;
    const scope = { serverId: a.id, accountId: 'account-a' };
    publishAppliedActiveServerSnapshot({ serverId: a.id, serverUrl: a.serverUrl, generation: 0 });
    const held = createSessionFixture({ id: 'held', serverId: a.id, encryptionMode: 'plain',
        agentState: { requests: {}, completedRequests: { reused: answer(10, 25) } } });
    storage.setState({ profileScope: scope, sessions: { held } });
    let count = 0;
    const first = { visibleSources: [{ scope, sessionId: 'empty' }], hasMore: true, loadMore: () => { count += 1; } };
    const hook = await renderHook((input: DecisionHistoryInput) => useDecisionHistory(input), { initialProps: { enabled: true, page: first } });
    await expect.poll(() => hook.getCurrent().status).toBe('ready');
    expect(hook.getCurrent().rows).toEqual([]);
    expect(hook.getCurrent().hasMore).toBe(true);
    await act(async () => { await hook.getCurrent().loadMore(); });
    expect(count).toBe(1);
    try {
        await hook.rerender({ enabled: true, page: { ...first, hasMore: false, visibleSources: [
            ...first.visibleSources, { scope, sessionId: 'held' }, { scope, sessionId: 'same' }, { scope, sessionId: 'denied' },
            { scope: { serverId: b.id, accountId: 'account-b' }, sessionId: 'same' },
        ] } });
        await expect.poll(() => hook.getCurrent().rows.map(row => row.completedAt)).toEqual([30, 25]);
        expect(hook.getCurrent().status).toBe('partial');
        expect(hook.getCurrent().unavailable).toMatchObject([{ source: { scope, sessionId: 'denied' }, reason: 'forbidden' }]);
    } finally { slow.resolve(); }
    await expect.poll(() => hook.getCurrent().rows.map(row => row.completedAt)).toEqual([42, 30, 25]);
    const correctionRead = home.requests.find(request => request.path === '/v2/sessions/read-batch'
        && SessionReadBatchRequestV1Schema.parse(request.body).sessionIds.includes('held'));
    expect(correctionRead?.url.searchParams.get('projection')).toBe('decision-history');
    expect(new Set(hook.getCurrent().rows.map(row => row.key)).size).toBe(3);
});

it('does not disclose held private completions for a shared Session and follows a held second-device answer', async () => {
    home = await serveAccountHomes({
        homes: [{ key: 'a', serverUrl: 'https://history-held.test', accountId: 'account-a' }],
        route: () => undefined,
    });
    const target = home.homes.a!;
    const scope = { serverId: target.id, accountId: 'account-a' };
    publishAppliedActiveServerSnapshot({ serverId: scope.serverId, serverUrl: target.serverUrl, generation: 0 });
    const held = createSessionFixture({ id: 'held', serverId: target.id, agentState: { requests: {}, completedRequests: {} } });
    const shared = createSessionFixture({ id: 'shared', serverId: target.id, metadataLayoutVersion: 0,
        accessLevel: 'view', agentState: { requests: {}, completedRequests: { private: answer(7, 9) } } });
    storage.setState({ profileScope: scope, sessions: { held, shared } });
    const hook = await renderHook(() => useDecisionHistory({ enabled: true, page: {
        visibleSources: [{ scope, sessionId: 'shared' }, { scope, sessionId: 'held', projectId: 'project', projectName: 'Mobile' }],
        hasMore: false, loadMore: () => {},
    } }));
    expect(hook.getCurrent().rows).toEqual([]);
    const questionV1 = { mode: 'wait', lasting: true, reason: 'Record this context' } as const;
    await act(async () => storage.setState({ sessions: { shared, held: {
        ...held, agentState: { requests: {}, completedRequests: { repeated: { ...answer(10, 20), questionV1 } } },
    } } }));
    const first = hook.getCurrent().rows[0];
    expect(first?.occurrence.requestCreatedAt).toBe(10);
    expect(first).toMatchObject({ questionV1, projectId: 'project', projectName: 'Mobile' });
    await act(async () => storage.setState({ sessions: { shared, held: {
        ...held, agentState: { requests: {}, completedRequests: { repeated: answer(30, 40) } },
    } } }));
    const rows = hook.getCurrent().rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.key).not.toBe(first?.key);
    expect(rows[0]).toMatchObject({ occurrence: { requestCreatedAt: 30 }, answeringClientCategory: 'ios' });
    expect(rows[0]).not.toHaveProperty('questionV1');
    expect(batchReads().map(batch => batch.sessionIds)).toEqual([['held']]);
});

it('reports locked E2EE content as incomplete while a plaintext Home can still show its rows', async () => {
    const locked = await createLockedEncryptedSessionByIdResponseFixture(createSessionFixture({
        id: 'locked', encryptionMode: 'e2ee', encryptedContentAvailability: 'encrypted_access_pending',
    }));
    home = await serveAccountHomes({
        homes: [{ key: 'plain', serverUrl: 'https://history-plain.test', accountId: 'plain-account' },
            { key: 'encrypted', serverUrl: 'https://history-locked.test', accountId: 'encrypted-account', accountMode: 'e2ee' }],
        route(request) {
            if (request.path !== '/v2/sessions/read-batch') return undefined;
            const { sessionIds } = SessionReadBatchRequestV1Schema.parse(request.body);
            return Response.json({ results: sessionIds.map(sessionId => ({ sessionId,
                detail: { status: 200, body: { session: sessionId === 'locked' ? locked.session :
                    createPlainSessionByIdResponseFixture(createSessionFixture({ id: sessionId,
                        agentState: { requests: {}, completedRequests: { answer: answer(3, 5) } },
                    })).session, observationCursor: 1 } },
            })) });
        },
    });
    const plain = { serverId: home.homes.plain!.id, accountId: 'plain-account' };
    const encrypted = { serverId: home.homes.encrypted!.id, accountId: 'encrypted-account' };
    const hook = await renderHook(() => useDecisionHistory({ enabled: true, page: {
        visibleSources: [{ scope: plain, sessionId: 'show' }, { scope: encrypted, sessionId: 'locked' }],
        hasMore: false, loadMore: () => {},
    } }));
    await expect.poll(() => hook.getCurrent().unavailable.map(row => row.source)).toEqual([{ scope: encrypted, sessionId: 'locked' }]);
    expect(hook.getCurrent().status).toBe('partial');
    expect(hook.getCurrent().rows.map(row => row.source.sessionId)).toEqual(['show']);
});

it('drops an old Account response that returns after credential replacement', async () => {
    const old = createDeferred<void>();
    home = await serveAccountHomes({
        homes: [{ key: 'a', serverUrl: 'https://history-switched.test', accountId: 'account-a' }],
        async route(request) {
            if (request.path !== '/v2/sessions/read-batch') return undefined;
            if (request.accountId === 'account-a') await old.promise;
            const { sessionIds } = SessionReadBatchRequestV1Schema.parse(request.body);
            return Response.json({ results: sessionIds.map(sessionId => ({ sessionId,
                detail: { status: 200, body: { session: createPlainSessionByIdResponseFixture(createSessionFixture({ id: sessionId,
                    agentState: { requests: {}, completedRequests: { answer: answer(10, request.accountId === 'account-a' ? 100 : 200) } },
                })).session, observationCursor: 1 } },
            })) });
        },
    });
    const target = home.homes.a!;
    const before = { serverId: target.id, accountId: 'account-a' };
    const after = { ...before, accountId: 'account-b' };
    const hook = await renderHook(input => useDecisionHistory({ enabled: true, page: {
        visibleSources: [{ scope: input, sessionId: 'same' }], hasMore: false, loadMore: () => {},
    } }), { initialProps: before });
    try {
        await expect.poll(() => batchReads().length).toBe(1);
        await act(async () => { await home!.switchAccount('a', 'account-b'); });
        await hook.rerender(after);
        await expect.poll(() => hook.getCurrent().rows.map(row => row.completedAt)).toEqual([200]);
    } finally { old.resolve(); }
    expect(hook.getCurrent().rows.map(row => row.occurrence.accountId)).toEqual(['account-b']);
});

it('reads again what a Home could not give while it was away, once per return and nothing it already gave', async () => {
    let away = true;
    home = await serveAccountHomes({
        homes: [{ key: 'a', serverUrl: 'https://history-restart.test', accountId: 'account-a' }],
        route(request) {
            if (request.path !== '/v2/sessions/read-batch') return undefined;
            const { sessionIds } = SessionReadBatchRequestV1Schema.parse(request.body);
            if (away && sessionIds.includes('later')) return new Response('', { status: 502 });
            return Response.json({ results: sessionIds.map(sessionId => ({ sessionId,
                detail: sessionId === 'gone' ? { status: 404, body: { error: 'Session not found' } }
                    : { status: 200, body: { session: createPlainSessionByIdResponseFixture(createSessionFixture({
                        id: sessionId, agentState: { requests: {}, completedRequests: { answer: answer(3, 5) } },
                    })).session, observationCursor: 1 } },
            })) });
        },
    });
    const scope = { serverId: home.homes.a!.id, accountId: 'account-a' };
    const source = (sessionId: string) => ({ scope, sessionId });
    const page = { visibleSources: [source('early')], hasMore: false, loadMore: () => {}, onlineHomes: [scope.serverId] };
    const hook = await renderHook((input: DecisionHistoryInput) => useDecisionHistory(input), { initialProps: { enabled: true, page } });
    await expect.poll(() => hook.getCurrent().rows.length).toBe(1);
    const visibleSources = [source('early'), source('later'), source('gone')];
    await hook.rerender({ enabled: true, page: { ...page, visibleSources } });
    await expect.poll(() => hook.getCurrent().unavailable.length).toBe(2);
    await hook.rerender({ enabled: true, page: { ...page, visibleSources, onlineHomes: [] } });
    const before = batchReads().length;
    away = false;
    expect(hook.getCurrent().unavailable).toHaveLength(2);
    await hook.rerender({ enabled: true, page: { ...page, visibleSources, onlineHomes: [scope.serverId] } });
    await expect.poll(() => hook.getCurrent().rows.length).toBe(2);
    await hook.rerender({ enabled: true, page: { ...page, visibleSources, onlineHomes: [scope.serverId] } });
    expect(batchReads().slice(before).map(batch => batch.sessionIds)).toEqual([['later', 'gone']]);
    expect(hook.getCurrent().unavailable).toMatchObject([{ source: { sessionId: 'gone' } }]);
});
