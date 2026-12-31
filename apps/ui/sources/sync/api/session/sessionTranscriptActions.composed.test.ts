import { afterEach, beforeEach, expect, it } from 'vitest';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createDeferred, standardCleanup } from '@/dev/testkit';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { buildTrustedHostSessionInputAdmissionV1, settleSessionInputRequestV1, settleSessionMessageProvenanceV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { SessionMessageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

const homes = createHomeGovernanceHarness();
const httpBoundary = { ...homes, request: createSessionReadBatchFetchBoundary(homes.request) };
installHomeGovernanceBoundaries(httpBoundary);
installDisconnectedServerSocketBoundary();
const { readAppFeatureDiscoveries, readAppFeatureUpdate, mergeAppFeatureDiscoveries } = await import('@/components/reviews/tryIt/appMap/appFeatureDiscoveries');
const { readOwnSessionCaptureRequestsForAuthority, readSessionTranscriptForAction } = await import('./sessionTranscriptActions');
const { runWithServerRequestAuthorityForServerAccountScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope');
const { readSessionSnapshotForAuthority } = await import('@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority');
const { getStorage } = await import('@/sync/domains/state/storage');
const initial = getStorage().getState();
beforeEach(async () => { await homes.reset(); installHomeGovernanceBoundaries(httpBoundary); });
afterEach(() => { getStorage().setState(initial, true); standardCleanup(); });

const sourceText = 'The complete committed source answer. '.repeat(1000).trim();
type ResponseMode = 'current' | 'wrong-id' | 'multiple' | 'more' | 'before-cursor' | 'after-cursor' | 'missing' | 'encrypted-mismatch';

async function fixture(options: Readonly<{ sidechainId?: string; rowCount?: number }> = {}) {
    const serverId = await homes.addHome({ name: 'Source', serverUrl: 'https://transcript-source.test', accountId: 'alice', currentAccount: true });
    await homes.addHome({ name: 'Focused', serverUrl: 'https://transcript-focused.test', accountId: 'bob', currentAccount: true });
    const session = createSessionFixture({ id: 'source-session', encryptionMode: 'plain', access: createSessionAccessFixture('view') });
    let denied = false;
    homes.answer(serverId, `/v2/sessions/${session.id}`, { select: () => denied
        ? { status: 403, body: { error: 'forbidden' } }
        : { body: createPlainSessionByIdResponseFixture(session) } });
    const rows = Array.from({ length: options.rowCount ?? 1000 }, (_, index) => SessionMessageV1Schema.parse({
        id: `message-${index + 1}`, seq: index + 1, localId: null, messageRole: 'agent', sidechainId: options.sidechainId ?? null,
        content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: index === 24 ? sourceText : `Unrelated answer ${index + 1}` } } },
        createdAt: index + 1,
    }));
    const source = rows[24]!;
    const messageRequests: URL[] = [];
    let acquiredRows = 0;
    let responseMode: ResponseMode = 'current';
    let held: Promise<void> | undefined;
    const entered = createDeferred<void>();
    homes.answer(serverId, `/v1/sessions/${session.id}/messages`, { select: (_input, request) => {
        const url = new URL(request.url);
        messageRequests.push(url);
        const messageId = url.searchParams.get('messageId');
        const scope = url.searchParams.get('scope') ?? 'main';
        const scoped = rows.filter(row => scope === 'all' || (scope === 'sidechain'
            ? row.sidechainId === url.searchParams.get('sidechainId') : row.sidechainId === null));
        const limit = Number(url.searchParams.get('limit') ?? 200);
        if (url.searchParams.has('afterSeq')) {
            // Only a forward read gets a forward position; without one, Home answers with the newest rows.
            const later = scoped.filter(row => row.seq > Number(url.searchParams.get('afterSeq')));
            const page = later.slice(0, limit);
            acquiredRows += page.length;
            const hasMore = later.length > page.length;
            return { body: { messages: page, hasMore, nextBeforeSeq: null, nextAfterSeq: hasMore ? page.at(-1)!.seq : null } };
        }
        const selected = messageId ? scoped.filter(row => row.id === messageId)
            : scoped.filter(row => !url.searchParams.has('beforeSeq') || row.seq < Number(url.searchParams.get('beforeSeq')))
                .slice(-limit).reverse(); // Home answers a backward read newest first.
        const messages = responseMode === 'encrypted-mismatch' ? [{ ...source, content: { t: 'encrypted', c: 'opaque-ciphertext' } }]
            : responseMode === 'missing' ? [] : responseMode === 'wrong-id' ? [rows[0]!]
            : responseMode === 'multiple' ? [source, rows[0]!] : selected;
        acquiredRows += messages.length;
        entered.resolve();
        return { body: { messages, hasMore: responseMode === 'more' || (!messageId && (messages.at(-1)?.seq ?? 1) > 1),
            nextBeforeSeq: responseMode === 'before-cursor' ? 10 : messageId ? null : messages.at(-1)?.seq ?? null,
            nextAfterSeq: responseMode === 'after-cursor' ? 10 : null }, ...(held ? { respondAfter: held } : {}) };
    } });
    return { scope: { serverId, accountId: 'alice' }, session, source, messageRequests,
        costs: () => ({ messageRequests: messageRequests.length, acquiredRows }),
        deny: () => { denied = true; }, setResponse: (mode: ResponseMode) => { responseMode = mode; },
        hold: (promise: Promise<void>) => { held = promise; }, entered: entered.promise };
}

it('reopens the discoveries committed before a tester stopped and refuses a second person without Session access', async () => {
    const serverId = await homes.addHome({ name: 'Owner', serverUrl: 'https://owner.test', accountId: 'owner', currentAccount: true });
    const sessionId = 'tester-session';
    const ownerScope = { serverId, accountId: 'owner' };
    const session = createSessionFixture({ id: sessionId, encryptionMode: 'plain', access: createSessionAccessFixture('view') });
    homes.answer(serverId, `/v2/sessions/${sessionId}`, { body: createPlainSessionByIdResponseFixture(session) });

    const reports = [
        { page: { name: 'sale', title: 'Sale', way: ['Find sale'], tests: [] }, evidence: { requestId: 'find', targetId: 'main' } },
        { page: { name: 'sale', title: 'Corrected sale', way: ['Find open sale'], tests: [] }, evidence: { requestId: 'open', targetId: 'main' } },
        { page: { name: 'checkout', title: 'Checkout', notReached: 'Manager role required', way: [], tests: [] } },
    ];
    const events = reports.map((appFeature, index) => ({ type: 'worker-report', summary: appFeature.page.title, appFeature,
        by: { kind: 'session', id: sessionId }, eventId: `update-${index + 1}` }));
    const rows = events.map((data, index) => SessionMessageV1Schema.parse({
        id: `update-${index + 1}`, seq: index + 1, localId: null, sidechainId: null, messageRole: 'agent', createdAt: index + 1,
        content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id: `update-${index + 1}`, data } } },
    }));
    let committed = 1;
    homes.answer(serverId, `/v1/sessions/${sessionId}/messages`, { select: (_input, request) => {
        const after = Number(new URL(request.url).searchParams.get('afterSeq'));
        const page = rows.slice(after, committed).slice(0, 1);
        const next = page[0]?.seq;
        const hasMore = next !== undefined && next < committed;
        return { body: { messages: page, hasMore, nextBeforeSeq: null, nextAfterSeq: hasMore ? next : null } };
    } });

    const first = await readAppFeatureDiscoveries(ownerScope, { sessionId });
    expect(first).toEqual({ ok: true, items: [{ seq: 1, discovery: reports[0] }] });
    if (!first.ok) throw new Error(first.errorCode);
    committed++;
    const live = readAppFeatureUpdate(events[1], 2);
    expect(live).toEqual({ seq: 2, discovery: reports[1] });
    if (!live) throw new Error('Expected the committed live update');
    const beforeStop = mergeAppFeatureDiscoveries(first.items, [live]);
    expect(beforeStop).toEqual([live]);
    committed++;

    // Nothing publishes a summary after the tester stops. Reopening repeats the committed transcript read.
    const reopened = await readAppFeatureDiscoveries(ownerScope, { sessionId });
    expect(reopened).toEqual({ ok: true, items: [live, { seq: 3, discovery: reports[2] }] });
    expect(await readAppFeatureDiscoveries(ownerScope, { sessionId, afterSeq: 2 }))
        .toEqual({ ok: true, items: [{ seq: 3, discovery: reports[2] }] });
    await homes.switchAccount(serverId, 'guest', { currentAccount: true });
    homes.answer(serverId, `/v2/sessions/${sessionId}`, { status: 403, body: { error: 'forbidden' } });
    const guestStart = homes.requests.length;
    expect(await readAppFeatureDiscoveries({ serverId, accountId: 'guest' }, { sessionId }))
        .toMatchObject({ ok: false, errorCode: 'forbidden' });
    const guestRequests = homes.requests.slice(guestStart);
    expect(guestRequests.some(request => request.serverId === serverId && request.path === `/v2/sessions/${sessionId}`)).toBe(true);
    expect(guestRequests.some(request => request.path.includes('/messages'))).toBe(false);
});

it('reads one old committed message through the exact Home semantic reader without acquiring unrelated bodies', async () => {
    const state = await fixture();
    const input = { context: { surface: 'ui' as const }, sessionId: state.session.id, messageId: state.source.id,
        roles: ['assistant'] as const, scope: 'main' as const };
    const result = await readSessionTranscriptForAction(input, state.scope);
    expect(result.ok).toBe(true);
    expect(state.costs()).toEqual({ messageRequests: 1, acquiredRows: 1 });
    expect(result).toMatchObject({ ok: true, items: [{ id: state.source.id, seq: 25, semanticRole: 'assistant', text: sourceText }],
        hasMore: false, nextCursor: null, diagnostics: { rawRowsScanned: 1, pagesFetched: 1, payloadTruncations: 0 } });
    if (result.ok) { expect(result.items).toHaveLength(1); expect(result.items[0]).not.toHaveProperty('raw'); }
    const query = state.messageRequests[0]!.searchParams;
    expect(query.get('messageId')).toBe(state.source.id);
    expect(query.has('limit')).toBe(false);
    expect(homes.requests.filter(request => new URL(request.path, request.serverUrl).pathname.endsWith('/messages'))
        .map(request => request.serverId)).toEqual([state.scope.serverId]);
});

it.each([
    { visibility: 'shared', agentId: 'codex', actor: { kind: 'agent', agentTarget: { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex } } },
    { visibility: 'absent', agentId: undefined, actor: undefined },
])('captures a guest’s own request when Session Agent metadata is $visibility', async ({ agentId, actor }) => {
    const requesterAccountId = 'guest';
    const ownerAccountId = 'owner';
    const serverId = await homes.addHome({ name: 'Source', serverUrl: 'https://transcript-source.test', accountId: requesterAccountId, currentAccount: true });
    await homes.addHome({ name: 'Focused', serverUrl: 'https://transcript-focused.test', accountId: 'bob', currentAccount: true });
    const sessionId = 'source-session';
    const session = createSessionFixture({ id: sessionId, access: createSessionAccessFixture('edit'),
        metadata: { path: '/project', host: 'tester.local', ...(agentId ? { flavor: agentId } : {}) } });
    const response = createPlainSessionByIdResponseFixture(session);
    homes.answer(serverId, `/v2/sessions/${sessionId}`, { body: { session: { ...response.session, ownerAccountId } } });

    const admission = buildTrustedHostSessionInputAdmissionV1('cli');
    const messages = [requesterAccountId, ownerAccountId].map((accountId, index) => {
        const receipt = {
            v: 1 as const, issuer: 'authenticatedAccount' as const, actorAccountId: accountId,
            sessionRelationship: accountId === ownerAccountId ? 'owner' as const : 'sharedEditor' as const,
        };
        return SessionMessageV1Schema.parse({
            id: accountId, seq: index + 1, localId: null, sidechainId: null, messageRole: 'user', createdAt: index + 1,
            inputAdmissionReceipt: receipt,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `Request by ${accountId}` }, meta: {
                happierInputAuthorityV1: settleSessionInputRequestV1({ request: admission.request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt: receipt }),
                happierProvenanceV1: settleSessionMessageProvenanceV1({ request: admission.request, requestedProvenance: admission.provenance, inputAdmissionReceipt: receipt }),
            } } },
        });
    });
    homes.answer(serverId, `/v1/sessions/${sessionId}/messages`, {
        select: (_input, request) => {
            const id = new URL(request.url).searchParams.get('messageId');
            return { body: { messages: id === null ? messages : messages.filter(row => row.id === id),
                hasMore: false, nextBeforeSeq: null, nextAfterSeq: null } };
        },
    });

    const readCapture = (messageIds?: readonly string[]) => runWithServerRequestAuthorityForServerAccountScope({
        scope: { serverId, accountId: requesterAccountId },
        activeRequest: async () => { throw new Error('Capture requires the source Home authority'); },
    }, async authority => {
        const { session } = await readSessionSnapshotForAuthority({ authority, sessionId, includeTurns: false,
            includeMetadataTupleMutationSnapshot: false, claimUnopenedStepSession: false });
        return await readOwnSessionCaptureRequestsForAuthority({ authority, session, requesterAccountId, messageIds, assertCurrent: () => {} });
    });
    const ownRequest = { kind: 'session_sources', items: [{ id: 'request:guest', kind: 'request', title: 'Request',
        requestText: 'Request by guest', outcome: 'submitted', order: 1, dependsOnIds: [], ...(actor ? { actor } : {}) }] };
    expect(await readCapture()).toEqual(ownRequest);
    expect(await readCapture([requesterAccountId])).toEqual(ownRequest);
    expect(await readCapture([ownerAccountId])).toMatchObject({ ok: false, errorCode: 'session_transcript_content_unavailable' });
    expect(homes.requests.map(request => new URL(request.path, request.serverUrl))
        .filter(url => url.pathname.endsWith('/messages')).map(url => url.searchParams.get('messageId')))
        .toEqual([null, requesterAccountId, ownerAccountId]);
});

it('retains ordinary transcript pagination when no exact message is requested', async () => {
    const state = await fixture();
    const input = { context: { surface: 'ui' as const }, sessionId: state.session.id, limit: 7 };
    const first = await readSessionTranscriptForAction(input, state.scope);
    expect(first).toMatchObject({ ok: true, hasMore: true, nextCursor: '994' });
    if (!first.ok) throw new Error(first.errorCode);
    expect(first.items.map(row => row.seq)).toEqual([994, 995, 996, 997, 998, 999, 1000]);
    const next = await readSessionTranscriptForAction({ ...input, cursor: first.nextCursor }, state.scope);
    expect(next).toMatchObject({ ok: true, hasMore: true, nextCursor: '987' });
    if (!next.ok) throw new Error(next.errorCode);
    expect(next.items.map(row => row.seq)).toEqual([987, 988, 989, 990, 991, 992, 993]);
    expect(state.costs()).toEqual({ messageRequests: 2, acquiredRows: 14 });
});

it.each([101, 3])('gives a Review the whole source Session of %i messages once, oldest first', async rowCount => {
    const state = await fixture({ rowCount });
    const starts: unknown[] = [];
    const executor = createActionExecutor({
        sessionTranscriptGet: input => readSessionTranscriptForAction(input, state.scope),
        // The engine inventory and the reviewer's start cross the Machine transport.
        reviewEnginesList: async () => ({ items: [{ value: 'codex', engineId: 'codex', label: 'Codex', enabled: true,
            capabilities: { structuredNarration: true, sessionTranscript: true } }] }),
        executionRunStart: async (_sessionId, input) => {
            starts.push(input);
            return { runId: 'run', callId: 'call', sidechainId: 'call' };
        },
    });
    expect(await executor.execute('review.start', { sessionId: 'review-session', instructions: 'Review.',
        reviewRound: { reviewId: 'long-review', roundOrdinal: 1 },
        reviewers: [{ kind: 'engine', engineId: 'codex', includeSessionTranscript: true }],
        sourceSession: { serverId: state.scope.serverId, sessionId: state.session.id } },
    { surface: 'ui', serverId: state.scope.serverId })).toMatchObject({ ok: true });
    expect(starts).toHaveLength(1);
    const { instructions } = starts[0] as { instructions: string };
    expect([...instructions.matchAll(/"id":"message-(\d+)"/g)].map(match => Number(match[1])))
        .toEqual(Array.from({ length: rowCount }, (_, index) => index + 1));
    expect(state.messageRequests.map(url => url.searchParams.get('afterSeq'))).toEqual(rowCount > 100 ? ['0', '100'] : ['0']);
});

it.each(['wrong-id', 'multiple', 'more', 'before-cursor', 'after-cursor'] as const)('refuses an exact read whose response is %s instead of falling back to history', async mode => {
    const state = await fixture();
    state.setResponse(mode);
    const input = { context: { surface: 'ui' as const }, sessionId: state.session.id, messageId: state.source.id };
    expect(await readSessionTranscriptForAction(input, state.scope)).toMatchObject({ ok: false, errorCode: 'session_transcript_unavailable' });
    expect(state.messageRequests).toHaveLength(1);
});

it('keeps role filtering, sidechain scope, explicit truncation and an empty exact result on the same semantic path', async () => {
    const state = await fixture({ sidechainId: 'branch-a' });
    const input = { context: { surface: 'ui' as const }, sessionId: state.session.id, messageId: state.source.id,
        scope: 'sidechain' as const, sidechainId: 'branch-a' };
    expect(await readSessionTranscriptForAction({ ...input, roles: ['user'] }, state.scope)).toMatchObject({ ok: true, items: [], hasMore: false });
    expect(await readSessionTranscriptForAction({ ...input, maxCharsPerMessage: 12 }, state.scope))
        .toMatchObject({ ok: true, items: [{ id: state.source.id, text: sourceText.slice(0, 12), truncated: true }] });
    expect(state.messageRequests.map(url => [url.searchParams.get('scope'), url.searchParams.get('sidechainId')]))
        .toEqual([['sidechain', 'branch-a'], ['sidechain', 'branch-a']]);
    state.setResponse('missing');
    expect(await readSessionTranscriptForAction(input, state.scope)).toMatchObject({ ok: true, items: [], hasMore: false, nextCursor: null });
});

it('rechecks current Session grants before repeating an exact read', async () => {
    const state = await fixture();
    const input = { context: { surface: 'ui' as const }, sessionId: state.session.id, messageId: state.source.id };
    expect(await readSessionTranscriptForAction(input, state.scope)).toMatchObject({ ok: true });
    state.deny();
    expect(await readSessionTranscriptForAction(input, state.scope)).toMatchObject({ ok: false });
    expect(state.messageRequests).toHaveLength(1);
});

it('fails an exact stored-envelope mode mismatch without exposing ciphertext as source text', async () => {
    const state = await fixture();
    state.setResponse('encrypted-mismatch');
    const input = { context: { surface: 'ui' as const }, sessionId: state.session.id, messageId: state.source.id };
    expect(await readSessionTranscriptForAction(input, state.scope)).toMatchObject({ ok: false, errorCode: 'session_transcript_content_unavailable' });
    expect(state.messageRequests).toHaveLength(1);
});

it('does not disclose an exact response after the captured Account is replaced while HTTP is in flight', async () => {
    const state = await fixture();
    const release = createDeferred<void>();
    state.hold(release.promise);
    const input = { context: { surface: 'ui' as const }, sessionId: state.session.id, messageId: state.source.id };
    const pending = readSessionTranscriptForAction(input, state.scope);
    await state.entered;
    await homes.switchAccount(state.scope.serverId, 'replacement');
    release.resolve();
    expect(await pending).toMatchObject({ ok: false });
});
