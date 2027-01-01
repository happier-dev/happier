import { afterEach, expect, it, vi } from 'vitest';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { SESSION_OWNER_METADATA_BATCH_MEDIA_TYPE } from '@happier-dev/protocol/sessions/read/sessionOwnerMetadataBatchV1';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture, createSessionOwnerViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createCompactSessionListRowFixture, createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { projectSettledSessionInputMeta, SESSION_MESSAGE_PROVENANCE_META_KEY, settleSessionInputRequestV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { buildCausalSessionInputAdmissionV1 } from '../../../../../cli/src/session/services/sessionInputAdmissionIdentity';
import { installMessageViewCommonModuleMocks } from './messageViewTestHelpers';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
installMessageViewCommonModuleMocks();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { renderScreen, standardCleanup } = await import('@/dev/testkit');
const { AppSessionTranscriptSourceProvider } = await import('./source/appSessionTranscriptSource');
const { SessionTranscriptSourceProvider } = await import('./source/SessionTranscriptSourceContext');
const { createReadOnlySessionTranscriptSource } = await import('./source/readOnlySessionTranscriptSource');
const { MessageProvenanceAttribution } = await import('./MessageView');
let disposeHome: (() => Promise<void>) | undefined;
afterEach(async () => {
    standardCleanup();
    await disposeHome?.();
    disposeHome = undefined;
    storage.setState(storage.getInitialState(), true);
});

const senderIds = ['sender-lead', 'sender-builder', 'sender-reviewer'] as const;
const features = createRootLayoutFeaturesResponse({ features: {
    sessions: { enabled: true, filteredListing: { enabled: true, membershipSelectorVersion: 1, ordinaryPageVersion: 1 } },
    workflows: { enabled: false }, automations: { enabled: false },
    social: { friends: { enabled: false } },
    encryption: { plaintextStorage: { enabled: true } },
} });
const OWNER_VIEWER = createSessionOwnerViewerFixture(createSessionFixture({ id: 'viewer-template' }));
const record = (index: number) => ({ ...createPlainSessionCurrentProjectionRecordFixture({ id: senderIds[index]!,
    createdAt: 200_000 - index, updatedAt: 200_000 - index, activeAt: 200_000 - index, archivedAt: null,
    metadata: { path: '/workspace', host: 'host', name: `Session ${index}` } }), viewer: OWNER_VIEWER });

/** Legacy-shaped compact rows: no display sidecar, so only an exact Session read can name them. */
async function openHomeWithSidecarlessRows() {
    const records = senderIds.map((_, index) => record(index));
    const full = new Map(records.map(row => [row.id, row]));
    const compact = records.slice(0, 2).map(row => {
        // A Home still lists layout-zero records whose compact wire has no display document.
        return { ...createCompactSessionListRowFixture({ ...row, metadataLayoutVersion: 0 }), viewer: OWNER_VIEWER };
    });
    const reads: string[] = [];
    const transcriptReads: string[] = [];
    const page = { sessions: compact, nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false };
    let publishHome = false;
    const exactSnapshot = (path: string) => {
        const byId = /^\/v2\/sessions\/(sender-[^/]+)$/.exec(path);
        if (!byId) return undefined;
        const row = full.get(decodeURIComponent(byId[1]!));
        return row ? Response.json({ session: row, observationCursor: 1 })
            : Response.json({ error: 'not_found' }, { status: 404 });
    };
    const exactBatch = createSessionReadBatchFetchBoundary(async input => exactSnapshot(new URL(String(input)).pathname));
    const restored = await restoreServerAccountForTest({ serverUrl: 'https://query-page-demand.test', accountId: 'query-page-demand',
        configureSocket: configureConnectedServerSocketBoundary,
        request: async (input, init) => {
            const path = new URL(String(input), 'https://query-page-demand.test').pathname;
            const body = typeof init?.body === 'string' ? init.body : '';
            if (path === '/v2/sessions/read-batch') {
                const batch = SessionReadBatchRequestV1Schema.parse(JSON.parse(body));
                if (new Headers(init?.headers).get('accept') !== SESSION_OWNER_METADATA_BATCH_MEDIA_TYPE) reads.push(...batch.sessionIds);
                if (batch.includeMessages || batch.includeTurns) transcriptReads.push(path);
                return await exactBatch(new URL(String(input), 'https://query-page-demand.test'), init) ?? null;
            }
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v2/account/settings') return Response.json(AccountSettingsV2GetResponseSchema.parse({ content: { t: 'plain', v: {} }, version: 1 }));
            if (path === '/v1/account/profile') return Response.json({ id: 'query-page-demand' });
            if (path === '/v2/sessions/query') {
                const request = JSON.parse(body) as { ordinaryPage?: unknown };
                // The Home query has its own rows; the independent ordinary bootstrap contributes none.
                const queryPage = { ...page, sessions: publishHome ? compact : [] };
                return Response.json(request.ordinaryPage ? { ...queryPage, ordinary: { sessions: [], sessionIds: [],
                    observationCursor: 1, nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false } } : queryPage);
            }
            if (path === '/v2/sessions') return Response.json({ ...page, sessions: [], observationCursor: 1 });
            if (path === '/v2/sessions/metadata-upgrades') return Response.json({ sessionIds: [] });
            const exact = exactSnapshot(path);
            if (exact) {
                reads.push(decodeURIComponent(path.split('/').at(-1)!));
                return exact;
            }
            if (/^\/v[12]\/sessions\/[^/]+\/(messages|turns)/.test(path)) {
                if (/\/sender-[^/]+\//.test(path)) transcriptReads.push(path);
            }
            return createEmptyAccountBootstrapHttpResponse(path, init) ?? null;
        },
    });
    disposeHome = restored.dispose;
    const { sync } = await import('@/sync/syncEngine');
    await sync.awaitBootstrapForegroundAcquisition();
    await vi.waitFor(() => expect(sync.readOrdinarySessionListLifecycle().fetchInFlight).toBe(false));
    const { HOME_PERSONAL_SESSION_LIST_QUERY } = await import('@/sync/engine/sessions/sessionListPageOneRead');
    publishHome = true;
    await sync.fetchSessionListQueryPage(restored.serverId, {
        source: { kind: 'query', body: HOME_PERSONAL_SESSION_LIST_QUERY, allowV1Fallback: false },
        membership: 'rowOnly', signal: new AbortController().signal,
    });
    publishHome = false;
    return { serverId: restored.serverId, reads, transcriptReads };
}

function deliveredMessage(senderId: string, index: number) {
    const { request, provenance } = buildCausalSessionInputAdmissionV1({
        sourceSessionId: senderId, sourceTurnId: 'sending-turn', via: 'mcp',
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
    });
    const inputAdmissionReceipt = { v: 1, issuer: 'authenticatedMachine' };
    const authority = settleSessionInputRequestV1({ request, inputAdmissionReceipt, currentSessionPermissionCeiling: 'default' });
    const meta = projectSettledSessionInputMeta({
        meta: { [SESSION_MESSAGE_PROVENANCE_META_KEY]: provenance }, request, authority, inputAdmissionReceipt,
    });
    const normalized = normalizeRawMessage(`message-${index}`, `input-${index}`, index,
        { role: 'user', content: { type: 'text', text: 'Continue the work' }, meta }, { seq: index + 1 });
    if (!normalized) throw new Error('Expected stored message');
    const [message] = reducer(createReducer(), [normalized]).messages;
    if (message?.kind !== 'user-text') throw new Error('Expected delivered user message');
    return message;
}

type Screen = Awaited<ReturnType<typeof renderScreen>>;
function label(screen: Screen, message: ReturnType<typeof deliveredMessage>) {
    const node = screen.findByTestId(`transcript-provenance-attribution:${message.id}`);
    return node ? screen.getTextContent(node) : undefined;
}
const from = (name: string) => `message.provenanceFrom(source=${name})`;

it('names unopened or absent senders with three exact reads across 200 bylines and repaints only the renamed sender', async () => {
    const home = await openHomeWithSidecarlessRows();
    const rows = () => storage.getState().sessionListRowsByServerId[home.serverId];
    expect(rows()?.[senderIds[0]]?.metadata).toBeNull();
    expect(rows()?.[senderIds[1]]?.metadata).toBeNull();
    expect(rows()?.[senderIds[2]]).toBeUndefined();
    expect(home.reads).toEqual([]);

    const commits = vi.fn<React.ProfilerOnRenderCallback>();
    const messages = Array.from({ length: 200 }, (_, index) => deliveredMessage(senderIds[index % senderIds.length]!, index));
    const screen = await renderScreen(<AppSessionTranscriptSourceProvider serverId={home.serverId} sessionId="receiver">
        {messages.map(message => (
            <React.Profiler key={message.id} id={message.id} onRender={commits}>
                <MessageProvenanceAttribution message={message} ownerAccountId={undefined} />
            </React.Profiler>
        ))}
    </AppSessionTranscriptSourceProvider>);
    await vi.waitFor(() => {
        for (let index = 0; index < messages.length; index++) expect(label(screen, messages[index]!), screen.getTextContent().slice(0, 150)).toBe(from(`Session ${index % senderIds.length}`));
    });
    expect([...home.reads].sort()).toEqual([...senderIds].sort());
    expect(home.transcriptReads).toEqual([]);
    expect(storage.getState().sessions[senderIds[0]]).toBeUndefined();

    const session = createSessionFixture({ id: senderIds[0], serverId: home.serverId, seq: 2, updatedAt: 200_001, metadataVersion: 2,
        metadata: { ...createSessionFixture().metadata!, name: 'Renamed lead' } });
    commits.mockClear();
    await act(async () => {
        const renamed = buildSessionListRenderableFromSession(session, rows()?.[senderIds[0]]);
        storage.getState().applyServerScopedSessionListRows(home.serverId, [renamed], { source: 'query', mode: 'append' });
    });
    const renamedIds = messages.filter((_, index) => index % senderIds.length === 0).map(message => message.id);
    expect(label(screen, messages[0]!)).toBe(from('Renamed lead'));
    expect(label(screen, messages[1]!)).toBe(from('Session 1'));
    expect(commits.mock.calls.map(([id]) => id).sort()).toEqual(renamedIds.sort());
    expect([...home.reads].sort()).toEqual([...senderIds].sort());
});

it('keeps the generic byline after the Home refuses an absent sender', async () => {
    const home = await openHomeWithSidecarlessRows();
    const message = deliveredMessage('sender-unreadable', 0);
    const screen = await renderScreen(<AppSessionTranscriptSourceProvider serverId={home.serverId} sessionId="receiver">
        <MessageProvenanceAttribution message={message} ownerAccountId={undefined} />
    </AppSessionTranscriptSourceProvider>);
    await vi.waitFor(() => expect(home.reads).toContain('sender-unreadable'));
    expect(home.reads).toEqual(['sender-unreadable']);
    expect(screen.getTextContent()).not.toContain('sender-unreadable');
    expect(label(screen, message), screen.getTextContent()).toBe('message.provenanceFromOtherSession');
    expect(home.transcriptReads).toEqual([]);
});

it('keeps public bylines generic, with no reads even when a sender title is held by the app', async () => {
    const home = await openHomeWithSidecarlessRows();
    const { demandSessionListContent } = await import('@/sync/domains/session/useSessionContentDemand');
    await demandSessionListContent([{ serverId: home.serverId, sessionId: senderIds[0] }]);
    expect(storage.getState().sessionListRowsByServerId[home.serverId]?.[senderIds[0]]?.metadata?.name).toBe('Session 0');
    home.reads.length = 0;
    const messages = [deliveredMessage(senderIds[0], 0), deliveredMessage(senderIds[2], 1)];
    const source = createReadOnlySessionTranscriptSource({ serverId: home.serverId, sessionId: 'public', messages,
        metadata: null, agentState: null, reducerState: null });
    const screen = await renderScreen(<SessionTranscriptSourceProvider source={source}>
        {messages.map(message => <MessageProvenanceAttribution key={message.id} message={message} ownerAccountId={undefined} />)}
    </SessionTranscriptSourceProvider>);
    expect(label(screen, messages[0]!), screen.getTextContent()).toBe('message.provenanceFromOtherSession');
    expect(label(screen, messages[1]!), screen.getTextContent()).toBe('message.provenanceFromOtherSession');
    expect(home.reads).toEqual([]);
    expect(home.transcriptReads).toEqual([]);
});

it.each(['Follow notice', 'worker report', 'Inbox answerer', 'transcript answerer'] as const)(
    'names the sender on a secondary byline from a cold Home (%s)',
    async surface => {
        const home = await openHomeWithSidecarlessRows();
        const senderId = senderIds[0];
        expect(storage.getState().sessionListRowsByServerId[home.serverId]?.[senderId]?.metadata).toBeNull();

        let byline: React.ReactElement;
        if (surface === 'Follow notice') {
            const { readHostFollowInput } = await import('@/sync/domains/session/input/hostAuthoredInput');
            const { TranscriptFollowSourceNotice } = await import('./events/TranscriptEventRow');
            const raw = normalizeRawMessage('follow-notice', 'follow-original', 1, {
                role: 'user', content: { type: 'text', text: 'Follow instructions for the agent' },
                meta: {
                    happierProvenanceV1: { v: 1, kind: 'host', producer: 'sessionAction' },
                    happierInputAuthorityV1: { v: 1, producer: 'sessionAction', caller: { kind: 'host' },
                        permission: { admittedPermissionCeiling: 'default' }, followDeliveryV1: {
                            v: 1, delivery: 'next_turn', original: { sourceSessionId: senderId,
                                sourceMessage: { localId: 'original', seq: 1 } }, event: { kind: 'finished' },
                        } },
                },
            }, { seq: 1 });
            const message = raw ? reducer(createReducer(), [raw]).messages[0] : undefined;
            const followInput = message?.kind === 'user-text' ? readHostFollowInput(message, undefined, undefined) : null;
            if (!followInput) throw new Error('Expected stored Follow notice');
            byline = <TranscriptFollowSourceNotice followInput={followInput} sessionId="receiver" serverId={home.serverId}
                messageId="follow-notice" createdAt={1} />;
        } else if (surface === 'worker report') {
            const { TranscriptEventRow } = await import('./events/TranscriptEventRow');
            const raw = normalizeRawMessage('worker-report', null, 1, { role: 'agent', content: {
                type: 'event', id: 'worker-report', data: { type: 'worker-update', update: {
                    v: 1, workerKind: 'session', workerId: senderId, ownerState: 'settled', wake: 'finished',
                    headline: 'Worker finished', canInspect: false,
                } },
            } }, { seq: 1 });
            const message = raw ? reducer(createReducer(), [raw]).messages[0] : undefined;
            if (message?.kind !== 'agent-event') throw new Error('Expected stored worker report');
            byline = <TranscriptEventRow event={message.event} sessionId="receiver" serverId={home.serverId} messageId={message.id} />;
        } else {
            const { AgentStateSchema } = await import('@happier-dev/session-core/state');
            const { projectDecisionHistory } = await import('@/activity/history/projectDecisionHistory');
            const { describeAnswerer, useDecisionAnswerer } = await import('@/components/inbox/history/decisionPresentation');
            const { useAskUserQuestionAnsweredByLabel } = await import('@/components/tools/renderers/workflow/useAskUserQuestionHandler');
            const { Text } = await import('react-native');
            const session = createSessionFixture({ id: 'receiver', serverId: home.serverId, agentState: AgentStateSchema.parse({
                completedRequests: { choice: {
                    tool: 'AskUserQuestion', kind: 'user_action', status: 'approved', createdAt: 1, completedAt: 2,
                    arguments: { questions: [{ question: 'Where?', options: [] }] },
                    answers: { 'Where?': ['Here'] }, answeredBy: { kind: 'session', sessionId: senderId },
                } },
            }) });
            const scope = { serverId: home.serverId, accountId: 'query-page-demand' };
            const [decision] = projectDecisionHistory([{ session, sessionId: session.id, scope }]);
            if (decision?.answeredBy?.kind !== 'session') throw new Error('Expected recorded Session answerer');
            function InboxAnswerer() {
                return <Text>{describeAnswerer(useDecisionAnswerer(decision!, undefined))}</Text>;
            }
            function TranscriptAnswerer() {
                return <Text>{useAskUserQuestionAnsweredByLabel(decision?.answeredBy, home.serverId)}</Text>;
            }
            byline = surface === 'Inbox answerer' ? <InboxAnswerer /> : <TranscriptAnswerer />;
        }
        const screen = await renderScreen(<AppSessionTranscriptSourceProvider serverId={home.serverId} sessionId="receiver">
            {byline}
        </AppSessionTranscriptSourceProvider>);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Session 0'));
        expect(home.reads).toEqual([senderId]);
        expect(home.transcriptReads).toEqual([]);
    },
);
