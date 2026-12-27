import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { SessionMessageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { SESSION_FOLLOW_SOURCE_PROJECTION_MAX_PAGE_ROWS_V1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourceProjectionV1';
import { SessionFollowObserveAccountSourceRoutesRequestV1Schema, SessionFollowObserveAccountSourceRoutesBatchRequestV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { AuthTokenProvenanceSchema } from '@happier-dev/protocol/auth/authToken';
import { createPlainSessionByIdResponseFixture, createLockedEncryptedSessionByIdResponseFixture,
    createSessionAccessFixture, createSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createHomeGovernanceHarness, createAccountTokenForTests, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { standardCleanup } from '@/dev/testkit';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const homes = createHomeGovernanceHarness();
const sessionBatchBoundary = createSessionReadBatchFetchBoundary(homes.request);
const transportRequests: { path: string; input: unknown }[] = [];
const boundary = { ...homes, request: (...args: Parameters<typeof sessionBatchBoundary>) => {
    const [target, init] = args;
    transportRequests.push({ path: new URL(target instanceof Request ? target.url : String(target)).pathname,
        input: init?.body ? JSON.parse(String(init.body)) : undefined });
    return sessionBatchBoundary(...args);
} };
installHomeGovernanceBoundaries(boundary);
installDisconnectedServerSocketBoundary();
const { getStorage } = await import('@/sync/domains/state/storage');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { apiSocket } = await import('@/sync/api/session/apiSocket');
const { readSessionFollowRuleInputs } = await import('./sessionFollowRulesApi');
const { visitSessionFollowPersonalReceiverOriginals } = await import('./sessionFollowPersonalReceiverApi');
const initial = getStorage().getState();
let restored: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
beforeEach(async () => { transportRequests.length = 0; await homes.reset(); installHomeGovernanceBoundaries(boundary); });
afterEach(async () => { await standardCleanup(); await restored?.dispose(); restored = undefined; getStorage().setState(initial, true); });

async function prepare({ locked = false, followOnlyLastMessage = false, failNextPage = false, connected = false, lastViewedSessionSeq = 0 } = {}) {
    const serverUrl = 'https://follow-personal-reader.test';
    const serverId = await homes.addHome({ name: 'Receiver', serverUrl, accountId: 'alice', currentAccount: true });
    const source = createSessionFixture({ id: 'foreign-source', serverId, ownerAccountId: 'bob',
        origin: { kind: 'direct' }, seq: SESSION_FOLLOW_SOURCE_PROJECTION_MAX_PAGE_ROWS_V1 + 1,
        access: createSessionAccessFixture('view'), ...(locked ? { encryptionMode: 'e2ee', encryptedContentAvailability: 'locked' } : {}) });
    const rule = { ruleId: 'personal-rule', receiver: { kind: 'account' }, version: 0,
        inception: { createdAt: followOnlyLastMessage ? source.seq + 9 : 1 },
        content: { t: 'plain', v: { v: 1, enabled: true, policy: { preset: 'everything' },
            filter: normalizeSessionListFilterV1({ show: ['sessions'], homeServerIds: [serverId], scope: 'all_accessible', startedBy: [] }) } } };
    homes.answer(serverId, '/v2/sessions/query', { body: { sessions: [], hasNext: false, nextCursor: null,
        attentionHasNext: false, attentionNextCursor: null } });
    homes.answer(serverId, '/v2/sessions', { body: { sessions: [], hasNext: false, nextCursor: null } });
    homes.answer(serverId, '/v2/account/session-follow-rules', { body: { rules: [rule] } });
    homes.answer(serverId, '/v2/account/session-follow-preferences', { body: { assigned: false, direct: false, team: false, group: false } });
    const response = locked ? await createLockedEncryptedSessionByIdResponseFixture(source) : createPlainSessionByIdResponseFixture(source);
    const viewer = lastViewedSessionSeq > 0
        ? createSessionViewerFixture({ readState: { state: 'tracking', lastViewedSessionSeq, unreadSince: 1 } })
        : undefined;
    homes.answer(serverId, `/v2/sessions/${source.id}`, { body: { session: { ...response.session, ownerAccountId: 'bob', viewer } } });
    const rows = Array.from({ length: source.seq }, (_, index) => SessionMessageV1Schema.parse({
        id: `original-${index + 1}`, localId: `original-local-${index + 1}`, seq: index + 1, createdAt: index + 10, messageRole: 'agent',
        content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'codex', data: {
            type: followOnlyLastMessage || index === source.seq - 1 ? 'message' : 'reasoning', message: 'Committed source text',
        } } } },
    }));
    const pageRequests: URL[] = [];
    homes.answer(serverId, `/v1/sessions/${source.id}/messages`, { select: (_input, request) => {
        const url = new URL(request.url); pageRequests.push(url);
        const afterSeq = Number(url.searchParams.get('afterSeq'));
        if (failNextPage && afterSeq > 0) return { status: 503, body: { error: 'session_read_unavailable' } };
        const messages = rows.filter(row => row.seq > afterSeq).slice(0, Number(url.searchParams.get('limit')));
        const throughSeq = messages.at(-1)?.seq ?? afterSeq;
        return { body: { messages, hasMore: throughSeq < source.seq, nextAfterSeq: throughSeq < source.seq ? throughSeq : null } };
    } });
    homes.answer(serverId, `POST /v2/sessions/${source.id}/follows/occurrence-routes`, { select: input => {
        const occurrence = SessionFollowObserveAccountSourceRoutesRequestV1Schema.parse(input);
        return { body: { ok: true, v: 1, sourceSessionId: source.id,
            originals: occurrence.originals.map(original => ({
                originalCreatedAt: 'sourceMessage' in original ? rows[original.sourceMessage.seq - 1]?.createdAt : 10,
            })),
            receiverEvaluation: { ownerAccountId: 'bob', production: 'source' } } };
    } });
    const credentials = { token: createAccountTokenForTests('alice', { currentAccount: true }) };
    restored = await restoreServerAccountForTest({ serverUrl, accountId: 'alice',
        credentials, request: boundary.request,
        ...(connected ? { configureSocket: configureConnectedServerSocketBoundary } : {}) });
    await vi.waitFor(() => expect(getStorage().getState().isDataReady).toBe(true));
    if (connected) {
        await waitForHomeGovernance(() => expect(apiSocket.getAccountEncryptionObservationBinding(credentials)?.peek()).toBeTruthy());
    }
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Missing fixture Account lifetime');
    const snapshot = await readSessionFollowRuleInputs(serverId);
    if (snapshot.status !== 'ready') throw new Error(snapshot.reason);
    return { serverId, source, snapshot, lifetime, pageRequests };
}

it.each([true, false])('opens original pages without reloading private rules (held Account observation: %s)', async connected => {
    const fixture = await prepare({ connected });
    const visited: number[] = [];
    const privateReads = () => homes.requests.filter(request => request.path === '/v2/account/session-follow-rules').length;
    const currentnessReads = () => homes.requests.filter(request => request.path === '/v1/account/encryption/currentness').length;
    const before = privateReads();
    const beforeCurrentness = currentnessReads();
    await visitSessionFollowPersonalReceiverOriginals({ ...fixture, sourceSessionIds: [fixture.source.id], onOccurrence: async value => {
        if ('sourceMessage' in value.original) visited.push(value.original.sourceMessage.seq);
        expect(value.evidence).toMatchObject({ ownerAccountId: 'bob', event: { kind: 'message' } });
        expect(value.isRepresentedInInbox([{ preset: 'everything' }])).toBe(false);
        return true;
    } });
    expect(visited).toEqual([fixture.source.seq]);
    expect(fixture.pageRequests.map(url => Number(url.searchParams.get('afterSeq'))))
        .toEqual([0, SESSION_FOLLOW_SOURCE_PROJECTION_MAX_PAGE_ROWS_V1]);
    expect(fixture.pageRequests.every(url => url.searchParams.get('scope') === 'all')).toBe(true);
    expect(privateReads()).toBe(before);
    // The traversal keeps the currentness its rules were read under.
    expect(currentnessReads() - beforeCurrentness).toBe(0);
});

it('reads three originals across consecutive transcript pages in one same-source request and only visits the admitted prefix', async () => {
    const fixture = await prepare({ followOnlyLastMessage: true });
    const rules = fixture.snapshot.rules.map(rule => ({ ...rule, inception: { createdAt: fixture.source.seq + 7 } }));
    const requests: number[][] = [];
    homes.answer(fixture.serverId, `POST /v2/sessions/${fixture.source.id}/follows/occurrence-routes`, { select: input => {
        const { originals } = SessionFollowObserveAccountSourceRoutesRequestV1Schema.parse(input);
        const sequences = originals.flatMap(original => 'sourceMessage' in original ? [original.sourceMessage.seq] : []);
        requests.push(sequences);
        expect(originals).toHaveLength(3);
        return { body: { ok: true, v: 1, sourceSessionId: fixture.source.id,
            receiverEvaluation: { ownerAccountId: 'bob', production: 'source' },
            originals: sequences.slice(0, 2).map(seq => ({ originalCreatedAt: seq + 9 })),
        } };
    } });
    const visited: number[] = [];
    const first = fixture.source.seq - 2;
    await visitSessionFollowPersonalReceiverOriginals({ ...fixture, snapshot: { ...fixture.snapshot, rules },
        sourceSessionIds: [fixture.source.id], onOccurrence: async value => {
            if ('sourceMessage' in value.original) visited.push(value.original.sourceMessage.seq);
            return true;
        } });
    expect(requests).toEqual([[first, first + 1, first + 2]]);
    expect(visited).toEqual([first, first + 1]);
});

it('visits the next unread message when the preceding match has been read', async () => {
    const lastViewedSessionSeq = SESSION_FOLLOW_SOURCE_PROJECTION_MAX_PAGE_ROWS_V1;
    const fixture = await prepare({ followOnlyLastMessage: true, lastViewedSessionSeq });
    const rules = fixture.snapshot.rules.map(rule => ({ ...rule, inception: { createdAt: lastViewedSessionSeq + 9 } }));
    const visited: number[] = [];
    await visitSessionFollowPersonalReceiverOriginals({ ...fixture, snapshot: { ...fixture.snapshot, rules },
        sourceSessionIds: [fixture.source.id], onOccurrence: async ({ original }) => {
            if (!('sourceMessage' in original)) return true;
            if (original.sourceMessage.seq <= lastViewedSessionSeq) return false;
            visited.push(original.sourceMessage.seq);
            return true;
        } });
    expect(visited).toEqual([lastViewedSessionSeq + 1]);
});

it('settles the already-read prefix when the following transcript page is unavailable', async () => {
    const fixture = await prepare({ followOnlyLastMessage: true, failNextPage: true });
    const rules = fixture.snapshot.rules.map(rule => ({ ...rule, inception: { createdAt: fixture.source.seq + 7 } }));
    const visited: number[] = [];
    await expect(visitSessionFollowPersonalReceiverOriginals({ ...fixture, snapshot: { ...fixture.snapshot, rules },
        sourceSessionIds: [fixture.source.id], onOccurrence: async value => {
            if ('sourceMessage' in value.original) visited.push(value.original.sourceMessage.seq);
            return true;
        } })).rejects.toMatchObject({ code: 'source_unavailable' });
    expect(visited).toEqual([fixture.source.seq - 2, fixture.source.seq - 1]);
});

it('admits only the new message when a shared transcript predates the active Follow rule', async () => {
    const fixture = await prepare({ followOnlyLastMessage: true });
    const visited: number[] = [];
    await visitSessionFollowPersonalReceiverOriginals({ ...fixture, sourceSessionIds: [fixture.source.id], onOccurrence: async value => {
        if ('sourceMessage' in value.original) visited.push(value.original.sourceMessage.seq);
        return true;
    } });
    const routes = homes.requests.filter(request => request.path === `/v2/sessions/${fixture.source.id}/follows/occurrence-routes`);
    expect(routes).toHaveLength(1);
    expect(routes[0]?.input).toMatchObject({ originals: [{ sourceMessage: { localId: `original-local-${fixture.source.seq}`, seq: fixture.source.seq } }] });
    expect(visited).toEqual([fixture.source.seq]);
});

it.each(['account', 'credentials', 'mode'] as const)('refuses a private snapshot from another %s before reading source bodies', async mismatch => {
    const fixture = await prepare();
    const snapshot = { ...fixture.snapshot, ...(mismatch === 'account' ? { accountId: 'bob' }
        : mismatch === 'credentials' ? { credentialScopeKey: 'retired-credentials' } : { mode: 'e2ee' as const }) };
    const onOccurrence = vi.fn(async () => true);
    await expect(visitSessionFollowPersonalReceiverOriginals({ ...fixture, snapshot, sourceSessionIds: [fixture.source.id], onOccurrence })).rejects.toThrow();
    expect(fixture.pageRequests).toHaveLength(0);
    expect(onOccurrence).not.toHaveBeenCalled();
});

it('does not open source bodies or produce an occurrence without that encrypted source key', async () => {
    const fixture = await prepare({ locked: true });
    const onOccurrence = vi.fn(async () => true);
    await visitSessionFollowPersonalReceiverOriginals({ ...fixture, sourceSessionIds: [fixture.source.id], onOccurrence });
    expect(fixture.pageRequests).toHaveLength(0);
    expect(onOccurrence).not.toHaveBeenCalled();
});

it('retires receiver evaluation when the installed Account credential becomes a restricted runtime credential', async () => {
    const fixture = await prepare();
    const provenance = AuthTokenProvenanceSchema.parse({ v: 1, kind: 'ephemeral_session_runner', authority: 'session_runtime' });
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'alice', provenance })).toString('base64url')}.signature`;
    const privateReads = homes.requests.filter(request => request.path === '/v2/account/session-follow-rules').length;
    expect(await TokenStorage.setCredentialsForServerUrl('https://follow-personal-reader.test', { serverId: fixture.serverId }, { token })).toBe(true);
    const onOccurrence = vi.fn(async () => true);
    await expect(visitSessionFollowPersonalReceiverOriginals({ ...fixture, sourceSessionIds: [fixture.source.id], onOccurrence })).rejects.toThrow();
    expect(fixture.pageRequests).toHaveLength(0);
    expect(onOccurrence).not.toHaveBeenCalled();
    expect(homes.requests.filter(request => request.path === '/v2/account/session-follow-rules')).toHaveLength(privateReads);
});

it('batches independent followed sources while each source keeps its own ordered frontier', async () => {
    const fixture = await prepare();
    const other = createSessionFixture({ ...fixture.source, id: 'foreign-source-2', seq: 1 });
    const response = createPlainSessionByIdResponseFixture(other);
    homes.answer(fixture.serverId, `/v2/sessions/${other.id}`, { body: { session: { ...response.session, ownerAccountId: 'bob' } } });
    homes.answer(fixture.serverId, `/v1/sessions/${other.id}/messages`, { body: { messages: [SessionMessageV1Schema.parse({
        id: 'other-original', localId: 'other-local', seq: 1, createdAt: 10, messageRole: 'agent',
        content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'message', message: 'Other text' } } } },
    })], hasMore: false, nextAfterSeq: null } });
    const received: string[][] = [];
    const group = '/v2/sessions/follows/occurrence-routes';
    homes.answer(fixture.serverId, `POST ${group}`, { select: input => {
        const { sources } = SessionFollowObserveAccountSourceRoutesBatchRequestV1Schema.parse(input);
        received.push(sources.map(source => source.sourceSessionId));
        return { body: { results: sources.map(({ sourceSessionId, observation }) => ({
            sourceSessionId, observation: { ok: true, v: 1, sourceSessionId,
                originals: observation.originals.map(original => ({ originalCreatedAt: 'sourceMessage' in original ? original.sourceMessage.seq + 9 : 10 })),
                receiverEvaluation: { ownerAccountId: 'bob', production: 'source' } },
        })) } };
    } });
    const visited: string[] = [];
    await visitSessionFollowPersonalReceiverOriginals({ ...fixture, sourceSessionIds: [fixture.source.id, other.id],
        onOccurrence: async value => { visited.push(value.sourceSessionId); return true; } });
    expect(received.map(ids => ids.sort())).toEqual([[fixture.source.id, other.id]]);
    expect(visited.sort()).toEqual([fixture.source.id, other.id]);
    const transcriptBatches = transportRequests.filter(({ path, input }) => path === '/v2/sessions/read-batch'
        && input && typeof input === 'object' && 'messageAfterSeqs' in input).map(({ input }) => input);
    expect(transcriptBatches).toEqual([
        expect.objectContaining({ sessionIds: [fixture.source.id, other.id], messageAfterSeqs: [0, 0] }),
        expect.objectContaining({ sessionIds: [fixture.source.id], messageAfterSeqs: [SESSION_FOLLOW_SOURCE_PROJECTION_MAX_PAGE_ROWS_V1] }),
    ]);
    expect(transportRequests.filter(({ path }) => path.endsWith('/messages'))).toHaveLength(0);
    expect(transportRequests.filter(({ path }) => path.endsWith('/follows/occurrence-routes'))).toHaveLength(1);
    console.info('Follow physical count', transcriptBatches.length, 'transcript batch POSTs,', received.length, 'occurrence batch POST');
});

it('stops a source prefix when its current original admission is refused', async () => {
    const fixture = await prepare();
    homes.answer(fixture.serverId, `POST /v2/sessions/${fixture.source.id}/follows/occurrence-routes`, {
        body: { ok: false, v: 1, error: 'forbidden' },
    });
    const onOccurrence = vi.fn(async () => true);
    await visitSessionFollowPersonalReceiverOriginals({ ...fixture, sourceSessionIds: [fixture.source.id], onOccurrence });
    expect(onOccurrence).not.toHaveBeenCalled();
});

it('recovers a foreign current approval without treating historical questions as open', async () => {
    const fixture = await prepare();
    const source = createSessionFixture({ ...fixture.source, active: true, seq: 2, agentStateVersion: 3,
        pendingUserActionRequestCount: 0, pendingPermissionRequestCount: 1, pendingRequestObservedAt: 20 });
    const response = createPlainSessionByIdResponseFixture(source);
    expect(response.session.agentState).toBeNull();
    homes.answer(fixture.serverId, `/v2/sessions/${source.id}`, { body: { session: { ...response.session, ownerAccountId: 'bob' } } });
    const row = SessionMessageV1Schema.parse({ id: 'request-original', seq: 1, localId: 'request-local', createdAt: 10,
        messageRole: 'agent', content: { t: 'plain', v: { role: 'agent', content: { type: 'codex', data: {
            type: 'tool-call', callId: 'question', name: 'AskUserQuestion',
            input: { permissionId: 'question', status: 'pending', questions: [{ question: 'Choose a direction' }] },
        } } } } });
    const approval = SessionMessageV1Schema.parse({ ...row, id: 'approval-original', localId: 'approval-local', seq: 2, createdAt: 20,
        content: { t: 'plain', v: { role: 'agent', content: { type: 'codex', data: {
            type: 'tool-call', callId: 'approval', name: 'Bash', input: { permissionId: 'approval', status: 'pending' },
        } } } } });
    homes.answer(fixture.serverId, `/v1/sessions/${source.id}/messages`, { body: {
        messages: [row, approval], hasMore: false, nextAfterSeq: null, nextBeforeSeq: null,
    } });
    const requests: string[] = [];
    let batches = 0;
    await visitSessionFollowPersonalReceiverOriginals({ ...fixture, sourceSessionIds: [source.id], onOccurrence: async value => {
        if ('sourceRequests' in value.original) {
            batches++;
            expect(value.original.requestEvidence).toEqual([
                expect.objectContaining({ requestId: 'approval', evidence: expect.objectContaining({ event: { kind: 'needs_you', type: 'approval' } }) }),
            ]);
            requests.push(...value.original.sourceRequests.requests.map(request => request.requestId));
        }
        return true;
    } });
    expect(requests).toEqual(['approval']);
    expect(batches).toBe(1);
});
