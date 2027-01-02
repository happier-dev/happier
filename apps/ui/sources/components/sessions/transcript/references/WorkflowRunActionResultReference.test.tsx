import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
    WorkflowRunListRequestV1Schema,
    WorkflowRunStartRequestV1Schema,
    WorkflowRunStartResultV1Schema,
} from '@happier-dev/protocol/workflows/actionsV1';
import {
    WorkflowRunRecipientCensusResponseV1Schema} from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import {
    materializeWorkflowAcceptedSnapshotV1} from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import {
    sealWorkflowRunAcceptedEnvelopesV1,
    sealWorkflowProgressStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol/workflows/workflowStoredContentV1';

import { collectHostText, createDeferred, createRootLayoutFeaturesResponse, flushHookEffects, makeToolCall, renderWithSessionTranscriptSource, createTestSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { createWorkflowDefinitionFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { renderScreen as renderBareScreen } from '@/dev/testkit/render/renderScreen';
import { IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN } from '@happier-dev/protocol/workflows/workflowStarterOriginV1';
import type { WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { buildTrustedHostSessionInputAdmissionV1, SESSION_MESSAGE_PROVENANCE_META_KEY, withSessionInputAuthorityV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { Message } from '@happier-dev/session-core/messages';

/**
 * The agent-origin managed workflow card at the real transcript row.
 *
 * `workflow.run.start` already reached agents through the Action front door and
 * its result reference parser already existed in Protocol, but no transcript
 * row consumed it: an Agent that started a workflow produced a JSON blob in the
 * transcript and the Account Run store learned about the Run only when the
 * change stream or a list page happened to mention it.
 *
 * These tests mount the REAL tool rows and the REAL Account-scoped Run store.
 * Action admission, feature availability, private-content opening and Account
 * retirement stay real; only HTTP, Socket.IO and device credentials are replaced.
 */

const RUN_ID = '0f2cf13d-4ad7-4f4b-b5e0-cc3b7dce7f11';
const ACCOUNT_ID = 'account-a';
const STORAGE_ROUTE = '/v3/automations/runs/workflow-storage';
const pushSpy = vi.hoisted(() => vi.fn());
function renderScreen(element: React.ReactElement) {
    return renderWithSessionTranscriptSource(
        <InjectedAuthProvider credentials={credentials}>{element}</InjectedAuthProvider>,
        createTestSessionTranscriptSource({ sessionId: 'session-1', serverId, navigate: pushSpy }),
    );
}

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: pushSpy } }).module;
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});
// The installed vendor omits this web leaf; preserve text at that external
// rendering boundary while the app's StreamingTextReveal stays real.
vi.doMock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: ({ text, startOffset }: { text: string; startOffset: number }) => [
        { text, startOffset, animated: false },
    ],
}));
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
await import('react-native-enriched-markdown/lib/module/web/streamingReveal.js');
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { workflowRunRowFromSummary, workflowRunStoreKey } = await import('@/sync/store/domains/workflowRuns');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { deleteServerFeaturesSnapshot, primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { ToolTimelineRow } = await import('@/components/tools/shell/views/ToolTimelineRow');
const { MessageView } = await import('../MessageView');
const { ToolView } = await import('@/components/tools/shell/views/ToolView');
const { useTranscriptWorkflowRunNotice } = await import('../source/useTranscriptWorkflowRuns');
const { TranscriptWorkflowRunAnswerProvider } = await import('../source/TranscriptWorkflowRunAnswer');
const { AppSessionTranscriptSourceProvider } = await import('../source/appSessionTranscriptSource');
const { WorkerUpdateCard } = await import('@/components/sessions/work/WorkerUpdateCard');
const { TranscriptFindSurface } = await import('../find/TranscriptFindSurface');
const { createTranscriptFindModel } = await import('../find/useTranscriptFind');
const { buildChatListItems } = await import('../../chatListItems');
const { buildForkAwareMessageDescriptors } = await import('../forkContext/buildForkAwareMessageDescriptors');
let serverId: string;
let credentials: Awaited<ReturnType<typeof TokenStorage.getCredentialsForServerUrl>>;
let previousState = storage.getState();
let previousSnapshot = getActiveServerSnapshot();

function startResult(overrides: Record<string, unknown> = {}) {
    return JSON.stringify({
        run: createWorkflowRunSummaryFixture({
            id: RUN_ID,
            ownerAccountId: ACCOUNT_ID,
            origin: { kind: 'direct', originSessionId: 'session-1' },
        }),
        admission: 'created',
        ...overrides,
    });
}

function startToolCall(overrides: Record<string, unknown> = {}) {
    return makeToolCall({
        name: 'mcp__happier__workflow_run_start',
        state: 'completed',
        input: { runId: RUN_ID, source: { kind: 'inline', definition: { blocks: ['Analyze the repository'] } } },
        result: startResult(),
        ...overrides,
    });
}

async function getResult(
    state: 'running' | 'succeeded' | 'interrupted' | 'failed',
    revision = 2,
    metadata: Readonly<{ title: string }> | null | false = { title: 'Release audit' },
    runId = RUN_ID,
) {
    const run = createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: ACCOUNT_ID,
        origin: { kind: 'direct', originSessionId: 'session-1' }, state, revision });
    if (run.origin.kind !== 'direct' || run.machineId === null) throw new Error('direct_run_fixture_required');
    const accepted = await materializeWorkflowAcceptedSnapshotV1({
        definition: createWorkflowDefinitionFixture({ blocks: [{ kind: 'wait', id: 'wait',
            document: { text: 'Continue', references: [], attachments: [] } }] }),
        admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true },
        context: { source: { kind: 'inline' }, inputs: {}, machineId: run.machineId,
            executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId: run.machineId, directory: '/repo', checkoutRootPath: '/repo' } },
            origin: run.origin, authorization: { principal: { kind: 'host' } },
            ...(metadata ? { metadata } : {}) },
    });
    if (!accepted.ok) throw new Error(`fixture_materialization_failed:${accepted.error.code}`);
    const { acceptedEnvelope, displayEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({
        mode: 'plain', accountId: ACCOUNT_ID, runId, acceptedSnapshot: accepted.snapshot,
    });
    const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({ runId, ownerAccountId: ACCOUNT_ID,
        access: 'owner', encryptionMode: 'plain', dataEncryptionKey: null, callerDataEncryptionKey: null,
        recipients: [], visibleTeamId: null, ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } });
    // A present slot without readable bytes makes private content unavailable; the Home omits the slot of a Run
    // it has sealed nothing for yet. An opened snapshot without saved metadata can still supply its program's title.
    return { runs: [run], acceptedEnvelopesByRunId: { [runId]: metadata === null ? null : acceptedEnvelope },
        displayEnvelopesByRunId: { [runId]: metadata === null ? null : displayEnvelope },
        keyCensusByRunId: { [runId]: keyCensus }, displayEnvelope };
}

type RunListBody = Omit<Awaited<ReturnType<typeof getResult>>, 'acceptedEnvelopesByRunId' | 'displayEnvelopesByRunId' | 'displayEnvelope'>
    & Readonly<{ acceptedEnvelopesByRunId: Readonly<Record<string, string | null>>; displayEnvelopesByRunId: Readonly<Record<string, string | null>> }>;

/** The Home's Run storage: the exact read and the invocation list answer in their own shapes, beside the row list. */
function runStorage(body: RunListBody & Readonly<{ heldProgressByRunId?: unknown }>) {
    return { select: (input: unknown) => {
        const operation = (input as { operation?: unknown }).operation;
        if (operation === 'get') return { body: { run: body.runs[0], acceptedEnvelope: body.acceptedEnvelopesByRunId[RUN_ID] ?? null,
            keyCensus: body.keyCensusByRunId[RUN_ID], checkpointEnvelope: null, resultEnvelope: null } };
        if (operation === 'invocations.list') return { body: { invocations: [], parentRevision: body.runs[0]!.revision, progressEnvelopesByInvocationId: {} } };
        return { body };
    } };
}

async function answerRun(state: 'running' | 'succeeded' | 'interrupted' | 'failed', revision = 2,
    metadata: Readonly<{ title: string }> | null | false = { title: 'Release audit' }) {
    home.answer(serverId, STORAGE_ROUTE, runStorage(await getResult(state, revision, metadata)));
}

/** The row's own exact Run reads; the mounted live mini-map reads the Run's map separately (07 S15). */
function rowReads() {
    return home.requestsFor(STORAGE_ROUTE).filter((request) => (request.input as { operation?: unknown }).operation === 'list');
}

async function renderCardRow(
    tool = startToolCall(),
    targetServerId: string | null = serverId,
) {
    return renderScreen(
        <ToolView
            tool={tool}
            metadata={null}
            messages={[]}
            sessionId="session-1"
            {...(targetServerId === null ? {} : { serverId: targetServerId })}
            messageId="message-1"
        />,
    );
}

async function renderTimelineRow(tool = startToolCall()) {
    return renderScreen(
        <ToolTimelineRow
            tool={tool}
            metadata={null}
            messages={[]}
            sessionId="session-1"
            serverId={serverId}
            messageId="message-1"
        />,
    );
}

async function settle(): Promise<void> {
    await act(async () => {
        await flushHookEffects({ cycles: 40 });
    });
}

beforeEach(async () => {
    previousState = storage.getState();
    previousSnapshot = getActiveServerSnapshot();
    await home.reset();
    serverId = await home.addHome({ name: 'Transcript Home', serverUrl: 'https://transcript-workflow.test', accountId: ACCOUNT_ID });
    credentials = await TokenStorage.getCredentialsForServerUrl(getActiveServerSnapshot().serverUrl);
    home.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
    pushSpy.mockReset();
    storage.setState({ workflowRunsById: {}, workflowRunInvocationsByRunId: {}, workflowRunListWindows: {},
        settings: { ...storage.getState().settings, experiments: true, featureToggles: { automations: true } } });
    storage.getState().activateProfileScope({ serverId, accountId: ACCOUNT_ID });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: createRootLayoutFeaturesResponse() } });
});

afterEach(async () => {
    await standardCleanup();
    await home.reset();
    storage.setState(previousState, true);
    publishAppliedActiveServerSnapshot(previousSnapshot);
    resetServerFeaturesClientForTests();
});

describe('Find in a cold transcript with six Workflow starts', () => {
    it.each(['mounted', 'offscreen', 'inherited', 'unavailable'] as const)('finds the oldest card by its Run record (%s)', async (scenario) => {
        const title = 'R11 First card Apricot';
        const runIds = [RUN_ID, ...Array.from({ length: 5 }, (_, i) => `0f2cf13d-4ad7-4f4b-b5e0-cc3b7dce7f1${i + 2}`)];
        const records = await Promise.all(runIds.map((runId, i) => getResult('succeeded', 2,
            { title: i === 0 ? title : `Later Workflow ${i}` }, runId)));
        const acp = { kind: 'other', title: 'mcp__happier__action_execute', content: [] };
        const happier = { v: 3, protocol: 'acp', agent: { pluginId: 'happier.agent.claude', localId: 'claude' },
            rawToolName: 'other', canonicalToolName: 'other' };
        const messages = records.map((record, i): Extract<Message, { kind: 'tool-call' }> => ({
            kind: 'tool-call', id: `message-${i}`, localId: null, createdAt: i + 1, seq: i + 1, children: [],
            tool: startToolCall({
                id: `tool-use-${i}`,
                name: 'other',
                input: {
                    actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
                    input: WorkflowRunStartRequestV1Schema.parse({ runId: runIds[i],
                        source: { kind: 'inline', definition: createWorkflowDefinitionFixture() } }),
                    _acp: acp, _happier: happier, locations: [],
                },
                result: { run: record.runs[0], admission: 'created', _acp: acp, _happier: happier },
            }),
        }));
        const release = createDeferred<void>();
        home.answer(serverId, STORAGE_ROUTE, {
            select(input) {
                const operation = (input as { operation?: unknown }).operation;
                if (operation === 'get') return runStorage(records[0]!).select(input);
                if (operation === 'invocations.list') {
                    return { body: { invocations: [], progressEnvelopesByInvocationId: {} } };
                }
                const request = WorkflowRunListRequestV1Schema.parse((input as { request?: unknown }).request);
                const listed = records.filter(({ runs: [run] }, i) => (scenario !== 'unavailable' || i > 0)
                    && request.runIds?.includes(run!.id));
                return { respondAfter: release.promise, body: { runs: listed.flatMap(record => record.runs),
                    acceptedEnvelopesByRunId: {},
                    displayEnvelopesByRunId: Object.fromEntries(listed.map(record => [record.runs[0]!.id, record.displayEnvelope])),
                    keyCensusByRunId: Object.assign({}, ...listed.map(record => record.keyCensusByRunId)) } };
            },
        });
        const inherited = scenario === 'inherited';
        const parentSessionId = 'session-1';
        const sessionId = inherited ? 'fork-session' : parentSessionId;
        const childMessage: Message = { kind: 'agent-text', id: 'fork-message', localId: null, seq: 1, createdAt: 8, text: 'Fork resumed' };
        const localMessages = inherited ? [childMessage] : messages;
        const source = { ...createTestSessionTranscriptSource({ sessionId, serverId, messages: localMessages }), kind: 'app' as const };
        const loadedMessages = inherited ? [...messages, childMessage] : messages;
        const messageIdsOldestFirst = loadedMessages.map(message => message.id);
        const messagesById = Object.fromEntries(loadedMessages.map(message => [message.id, message]));
        const fork = inherited ? buildForkAwareMessageDescriptors({
            segments: [
                { sessionId: parentSessionId, isReadOnlyContext: true, cutoffSeqInclusive: 6, messageIdsOldestFirst: messages.map(message => message.id) },
                { sessionId, isReadOnlyContext: false, cutoffSeqInclusive: null, messageIdsOldestFirst: [childMessage.id] },
            ],
            combinedMessageIdsOldestFirst: messageIdsOldestFirst, combinedMessagesById: messagesById, messageOriginById: {}, isLoaded: true,
        }) : null;
        const items = buildChatListItems({ messageIdsOldestFirst, messagesById, pendingMessages: [] });
        let corpus: import('../find/useTranscriptFind').TranscriptFindCorpus = {
            messages: [], history: { isLoaded: true, hasOlder: false, isLoadingOlder: false },
        };
        const model = createTranscriptFindModel({ readCorpus: () => corpus, loadPage: null,
            sequenceScope: { sessionId, forkMessageMetadataById: fork?.metadataByMessageId },
            jumpToTarget: async target => ({ status: 'scrolled', target }), reveal: async () => {} });
        const first = messages[0]!;
        const screen = await renderWithSessionTranscriptSource(
            <InjectedAuthProvider credentials={credentials}>
                <TranscriptFindSurface model={model} source={source} sessionId={sessionId} serverId={serverId}
                    viewportRef={React.createRef()} items={items} loadedMessages={loadedMessages}
                    publishCorpus={next => { corpus = next; }} measureMessage={() => null} contentHeight={0}>
                    {scenario === 'mounted' ? <ToolView tool={first.tool} metadata={null} messages={[]}
                        sessionId={sessionId} serverId={serverId} messageId={first.id} /> : null}
                </TranscriptFindSurface>
            </InjectedAuthProvider>, source,
        );
        try {
            await act(async () => { model.open(); model.setQuery(title); });
            expect(model.status).toMatchObject({ kind: 'results', total: 0, coverage: 'loaded' });
            await act(async () => { release.resolve(); });
            await settle();
            if (scenario === 'mounted') {
                expect(screen.findAllHostsByTestId(`transcript-workflow-run-${RUN_ID}`)).toHaveLength(1);
                expect(collectHostText(screen.tree)).toContain(title);
                expect(screen.findAllHostsByTestId('find-match-current')).toHaveLength(1);
            }
            if (scenario === 'unavailable') {
                expect(model.status).toMatchObject({ kind: 'results', total: 0, coverage: 'partialErrors' });
            } else {
                expect(model.status).toMatchObject({ kind: 'results', total: 1, coverage: 'complete' });
                expect(model.getOverview().messageIds).toEqual([first.id]);
            }
            const requests = rowReads().map(({ input }) => WorkflowRunListRequestV1Schema.parse((input as { request: unknown }).request).runIds);
            expect(requests).toEqual(scenario === 'mounted' ? [[runIds[0]], runIds.slice(1)] : [runIds]);
            await act(async () => { model.setQuery('Later Workflow'); });
            expect(model.status).toMatchObject({ kind: 'results', total: 5 });
            await act(async () => { model.setQuery(title); });
            await settle();
            expect(rowReads()).toHaveLength(requests.length);
        } finally {
            await screen.unmount();
            model.dispose();
        }
    });
});

describe('inline transcript workflow Run result', () => {
    it('updates only the named Run subscriber when its worker notice arrives', async () => {
        const sessionId = 'session-1';
        storage.setState({ sessions: { ...storage.getState().sessions, [sessionId]: createSessionFixture({ id: sessionId, serverId }) } });
        const named = await renderHook(() => useTranscriptWorkflowRunNotice(sessionId, serverId, RUN_ID));
        const another = await renderHook(() => useTranscriptWorkflowRunNotice(sessionId, serverId, 'another-run'));
        let namedUpdates = 0;
        let otherUpdates = 0;
        named.subscribe(() => { namedUpdates += 1; });
        another.subscribe(() => { otherUpdates += 1; });

        await act(async () => {
            storage.getState().applyMessages(sessionId, [{
                id: 'held-notice', localId: null, seq: 1, createdAt: 1, role: 'event', isSidechain: false,
                content: { type: 'worker-update', update: { v: 1, workerKind: 'workflow_run', workerId: RUN_ID,
                    ownerState: 'waiting_for_review', wake: 'needs_you', headline: 'Check the result', canInspect: true,
                    transcriptPointer: { kind: 'workflow_run', runId: RUN_ID, invocationRecordId: 'held-step' } } },
            }]);
        });
        expect(named.getCurrent()?.ownerState).toBe('waiting_for_review');
        expect([namedUpdates, otherUpdates]).toEqual([1, 0]);
    });

    it('promotes a membership-only row through the existing exact reader before showing its private title', async () => {
        const run = createWorkflowRunSummaryFixture({ id: RUN_ID, ownerAccountId: ACCOUNT_ID, revision: 2,
            origin: { kind: 'direct', originSessionId: 'session-1' } });
        storage.getState().applyWorkflowRunListPage({ windowId: 'attention', runs: [run], projection: 'membership',
            metadataByRunId: {}, mode: 'replace', nextCursor: null });
        await answerRun('running', 2);
        const screen = await renderCardRow();
        // The file's first read also loads the Action modules, which can outlast the settle cycles.
        await waitForHomeGovernance(() => expect(rowReads()).toHaveLength(1));
        await settle();
        expect(rowReads().map(request => request.input)).toEqual([
            expect.objectContaining({ operation: 'list', request: WorkflowRunListRequestV1Schema.parse({ runIds: [RUN_ID], invocationProvenance: [] }) }),
        ]);
        expect(collectHostText(screen.tree)).toContain('Release audit');
        expect(collectHostText(screen.tree)).not.toContain('workflows.run.untitled');
    });

    it('mounts the exact Run card and refreshes that Run into the Account store once', async () => {
        await answerRun('running');
        const screen = await renderCardRow();
        await settle();

        expect(screen.findByTestId(`transcript-workflow-run-${RUN_ID}`)).toBeTruthy();
        // The observed HTTP request comes through real Account Action admission.
        // It remains the exact lean list, without detail or invocation history.
        expect(rowReads().map(request => request.input)).toEqual([
            expect.objectContaining({ operation: 'list', request: WorkflowRunListRequestV1Schema.parse({ runIds: [RUN_ID], invocationProvenance: [] }) }),
        ]);
        expect(storage.getState().workflowRunsById[workflowRunStoreKey(RUN_ID)]?.summary?.state).toBe('running');
        expect(screen.findByTestId(`transcript-workflow-run-${RUN_ID}-state`)).toBeTruthy();
        const text = collectHostText(screen.tree);
        expect(text).toContain('workflows.runState.running');
        // The accepted private title, read from the same exact Run summary.
        expect(text).toContain('Release audit');
        expect(text).not.toContain('workflows.run.untitled');
    });

    it.each([
        { kind: 'review', preloaded: false },
        { kind: 'permission', preloaded: false },
        { kind: 'review', preloaded: true },
        { kind: 'permission', preloaded: true },
    ] as const)('opens the held $kind through the exact-ID read (preloaded: $preloaded)', async ({ kind, preloaded }) => {
        const invocationId = '1a8caff9-8a78-4ccd-834f-bcd497773024';
        const childSessionId = 'child-session';
        const body = await getResult('running');
        const identity = { recordId: invocationId, sequence: '1', parentRecordId: null, memberOrdinal: '0', attempt: '0' };
        const now = '2026-09-08T10:05:00.000Z';
        const fact = {
            index: { id: invocationId, runId: RUN_ID, sequence: identity.sequence, parentRecordId: null,
                memberOrdinal: '0', attempt: '0', contentRevision: '1', createdAt: now, updatedAt: now,
                lifecycle: kind === 'review' ? 'waiting_for_review' : 'waiting_for_approval' },
            contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
                binding: { v: 1, purpose: 'invocation_progress', accountId: ACCOUNT_ID, runId: RUN_ID, ...identity },
                progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'wait', scope: [] },
                    blockKind: 'wait', attempt: '0', logicalInvocationRecordId: invocationId,
                    ...(kind === 'permission' ? { sessionPermissionPending: true,
                        execution: { kind: 'session', sessionId: childSessionId, localInputId: 'child-input' } } : {}) },
            })),
        };
        const runs = body.runs.map(run => ({ ...run, attentionRequired: true, invocationAttentionRequired: true }));
        if (preloaded) {
            storage.getState().applyWorkflowRunListPage({ windowId: 'all', runs,
                metadataByRunId: {}, mode: 'replace', nextCursor: null });
        }
        home.answer(serverId, STORAGE_ROUTE, runStorage({ ...body, runs,
            heldProgressByRunId: { [RUN_ID]: kind === 'review' ? fact : [fact] },
        }));
        const screen = await renderCardRow();
        await settle();

        await screen.pressByTestIdAsync(`transcript-workflow-run-${RUN_ID}-review`);
        expect(pushSpy.mock.calls).toEqual([[kind === 'review'
            ? `/workflows/runs/${RUN_ID}?invocationId=${invocationId}&serverId=${encodeURIComponent(serverId)}`
            : `/session/${childSessionId}?serverId=${encodeURIComponent(serverId)}`]]);
        expect(rowReads()).toHaveLength(1);
    });

    /**
     * A historical start result stays in the transcript after Workflows are
     * turned off. The card answers the same canonical decision as the
     * destination route, so it neither advertises a Run nobody can open here
     * nor reads it: unresolved and unknown fail closed exactly like disabled.
     */
    it.each([
        ['disabled', { status: 'ready', features: createRootLayoutFeaturesResponse({ features: { workflows: { enabled: false } } }) }],
        ['unknown', { status: 'error', reason: 'network' }],
        ['unresolved', null],
    ] as const)('renders no card and reads nothing on a %s Workflows decision', async (_label, decision) => {
        const pendingFeatures = decision === null ? createDeferred<void>() : null;
        if (decision === null) {
            deleteServerFeaturesSnapshot({ serverId });
            for (const path of ['/v1/features', '/v1/features/authenticated']) {
                home.answer(serverId, path, { body: createRootLayoutFeaturesResponse(), respondAfter: pendingFeatures?.promise });
            }
        } else {
            primeServerFeaturesSnapshot({ serverId, snapshot: decision });
        }
        try {
            await answerRun('running');
            const screen = await renderCardRow();
            await settle();

            expect(screen.findAllByProps({ testID: `transcript-workflow-run-${RUN_ID}` })).toHaveLength(0);
            expect(home.requestsFor(STORAGE_ROUTE)).toHaveLength(0);
        } finally {
            if (pendingFeatures) {
                await standardCleanup();
                pendingFeatures.resolve();
                await settle();
            }
        }
    });

    it('says private content is unavailable only when the owner says so', async () => {
        await answerRun('running', 2, null);
        const screen = await renderCardRow();
        await settle();

        const text = collectHostText(screen.tree);
        expect(text).toContain('workflows.contentUnavailable');
        expect(text).not.toContain('workflows.run.untitled');
    });

    it('calls no content unavailable for a Run the Home has sealed nothing for yet', async () => {
        home.answer(serverId, STORAGE_ROUTE, runStorage({ ...await getResult('running'), acceptedEnvelopesByRunId: {}, displayEnvelopesByRunId: {} }));
        const screen = await renderCardRow();
        await settle();

        const text = collectHostText(screen.tree);
        expect(text).toContain('workflows.run.untitled');
        expect(text).not.toContain('workflows.contentUnavailable');
    });

    it('uses the standard fallback name for a failed Run without accepted content', async () => {
        await answerRun('failed', 2, null);
        const screen = await renderCardRow();
        await settle();

        const text = collectHostText(screen.tree);
        expect(text).toContain('workflows.run.untitled');
        expect(text).not.toContain('workflows.contentUnavailable');
    });

    it('names a Run without an authored title from its frozen program', async () => {
        await answerRun('running', 2, false);
        const screen = await renderCardRow();
        await settle();

        expect(storage.getState().workflowRunsById[workflowRunStoreKey(RUN_ID)]?.summary?.state).toBe('running');
        expect(storage.getState().workflowRunsById[workflowRunStoreKey(RUN_ID)]?.metadata).toEqual({
            kind: 'available', value: { title: 'Continue' },
        });
        const text = collectHostText(screen.tree);
        expect(text).toContain('Continue');
        expect(text).not.toContain('workflows.run.untitled');
        expect(text).not.toContain('workflows.contentUnavailable');
    });

    it('reads a Run the store already holds without another request and follows its live updates', async () => {
        storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(createWorkflowRunSummaryFixture({
            id: RUN_ID,
            ownerAccountId: ACCOUNT_ID,
            origin: { kind: 'direct', originSessionId: 'session-1' },
            state: 'waiting_for_review',
            attentionRequired: true,
            invocationAttentionRequired: true,
            heldStep: { invocationId: 'waiting-invocation', label: 'Check the result' },
            revision: 2,
        }))]);
        const screen = await renderCardRow();
        await settle();

        expect(rowReads()).toHaveLength(0);
        expect(collectHostText(screen.tree)).toContain('workflows.runState.waiting_for_review');
        await screen.pressByTestIdAsync(`transcript-workflow-run-${RUN_ID}-review`);
        expect(pushSpy).toHaveBeenCalledWith(`/workflows/runs/${RUN_ID}?invocationId=waiting-invocation&serverId=${encodeURIComponent(serverId)}`);

        await act(async () => {
            storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(createWorkflowRunSummaryFixture({
                id: RUN_ID, ownerAccountId: ACCOUNT_ID, state: 'running', revision: 3,
            }))]);
        });
        expect(collectHostText(screen.tree)).toContain('workflows.runState.running');
        expect(screen.findAllHostsByTestId(`transcript-workflow-run-${RUN_ID}-review`)).toHaveLength(0);

        // The canonical invalidation owner upserts the newer revision; the
        // card follows the one shared row rather than polling.
        await act(async () => {
            storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(createWorkflowRunSummaryFixture({
                id: RUN_ID,
                ownerAccountId: ACCOUNT_ID,
                origin: { kind: 'direct', originSessionId: 'session-1' },
                state: 'succeeded',
                revision: 4,
                updatedAt: '2026-09-08T10:05:00.000Z',
            }))]);
        });
        const text = collectHostText(screen.tree);
        expect(text).toContain('workflows.runState.succeeded');
        expect(text).not.toContain('workflows.runState.running');
    });

    it('offers Save as workflow only for a workflow written for this task, and saving writes nothing', async () => {
        const seed = (sourceArtifactId: string | null) => storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(createWorkflowRunSummaryFixture({
            id: RUN_ID, ownerAccountId: ACCOUNT_ID, origin: { kind: 'direct', originSessionId: 'session-1' },
            state: 'running', revision: 3, sourceArtifactId,
        }))]);
        seed(null);
        const sourceless = await renderCardRow();
        await settle();
        expect(collectHostText(sourceless.tree)).toContain('workflows.transcriptCard.writtenForTask');
        await sourceless.pressByTestIdAsync(`transcript-workflow-run-${RUN_ID}-save`);
        await settle();
        const operations = home.requestsFor(STORAGE_ROUTE).map((request) => (request.input as { operation?: unknown }).operation);
        // Save reads the exact Run for its draft; nothing is created, saved or changed.
        expect(operations).toContain('get');
        expect(operations.every((operation) => operation === 'get' || operation === 'invocations.list')).toBe(true);
        await sourceless.unmount();

        storage.setState({ workflowRunsById: {} });
        seed('11111111-1111-4111-8111-111111111111');
        const saved = await renderCardRow();
        await settle();
        expect(saved.findAllHostsByTestId(`transcript-workflow-run-${RUN_ID}-save`)).toHaveLength(0);
        expect(collectHostText(saved.tree)).not.toContain('workflows.transcriptCard.writtenForTask');
    });

    it('draws a started experiment as its path and what happens now, and leaves every other Run its steps', async () => {
        await answerRun('running');
        const card = `transcript-workflow-run-${RUN_ID}`;
        const experiment = await renderCardRow(startToolCall({ input: { runId: RUN_ID, source: { kind: 'catalog', workflow: 'builtin:improve-through-experiments' }, inputs: {} } }));
        await settle();
        expect(experiment.findAllHostsByTestId('experiment-summary')).toHaveLength(1);
        expect(collectHostText(experiment.tree).join(' ')).toContain('experiments.headlineMeasuring');
        expect(collectHostText(experiment.tree).join(' ')).toContain('experiments.startedOne');
        expect(experiment.findAllHostsByTestId(`${card}-save`)).toHaveLength(0);
        await experiment.pressByTestIdAsync(`${card}-open`);
        expect(pushSpy.mock.calls[0]?.[0]).toContain(RUN_ID);
        await experiment.unmount();

        const ordinary = await renderCardRow();
        await settle();
        expect(ordinary.findAllHostsByTestId('experiment-summary')).toHaveLength(0);
        expect(collectHostText(ordinary.tree).join(' ')).toContain('workflows.transcriptCard.startedWorkflow');
    });

    /** The Home says that this Run is an experiment, as it does for every Run it lists. */
    async function answerExperiment(state: 'running' | 'succeeded') {
        const answer = await getResult(state, 2, { title: 'How fast the teapot search answers' });
        const { displayEnvelope: _summary, ...body } = answer;
        home.answer(serverId, STORAGE_ROUTE, runStorage({ ...body,
            runs: [{ ...answer.runs[0]!, starterOrigin: IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN }] }));
    }

    it('leads a waiting experiment to the experiment, not to the step that waits', async () => {
        storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(createWorkflowRunSummaryFixture({
            id: RUN_ID, ownerAccountId: ACCOUNT_ID, origin: { kind: 'direct', originSessionId: 'session-1' }, state: 'waiting_for_review',
            attentionRequired: true, invocationAttentionRequired: true, heldStep: { invocationId: 'ask-me-0', label: 'Ask me' },
            starterOrigin: IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN, revision: 2,
        }))]);
        const screen = await renderCardRow();
        await settle();
        expect(screen.findAllHostsByTestId(`transcript-workflow-run-${RUN_ID}-review`)).toHaveLength(0);
        await screen.pressByTestIdAsync(`transcript-workflow-run-${RUN_ID}-open`);
        expect(pushSpy).toHaveBeenCalledWith(`/workflows/runs/${RUN_ID}?serverId=${encodeURIComponent(serverId)}`);
    });

    it('draws the experiment that a person approved later, below the approval', async () => {
        await answerExperiment('running');
        const artifactId = 'proposal';
        const { provenance, request } = buildTrustedHostSessionInputAdmissionV1('mcp');
        const message: Extract<Message, { kind: 'user-text' }> = {
            kind: 'user-text', id: 'approved', localId: `approval-result:${artifactId}`, createdAt: 4,
            text: JSON.stringify({ artifactId, actionId: WORKFLOW_RUN_START_ACTION_ID_V1, status: 'executed',
                execution: { executedAtMs: 3, ok: true, result: JSON.parse(startResult()) } }),
            meta: {
                ...withSessionInputAuthorityV1({}, { ...request, permission: { admittedPermissionCeiling: 'read-only' } }),
                [SESSION_MESSAGE_PROVENANCE_META_KEY]: provenance,
            },
        };
        const screen = await renderScreen(<MessageView sessionId="session-1" serverId={serverId} metadata={null} message={message} />);
        await settle();
        expect(screen.findAllHostsByTestId('experiment-summary')).toHaveLength(1);
        expect(collectHostText(screen.tree).join(' ')).toContain('How fast the teapot search answers');
        await screen.pressByTestIdAsync(`transcript-workflow-run-${RUN_ID}-open`);
        expect(pushSpy.mock.calls[0]?.[0]).toContain(RUN_ID);
    });

    it('says how an experiment ended in its own words and opens the experiment, not its last step', async () => {
        await answerExperiment('succeeded');
        const update: WorkerUpdateV1 = { v: 1, workerKind: 'workflow_run', workerId: RUN_ID, ownerState: 'succeeded', wake: 'finished',
            headline: 'Workflow succeeded', result: JSON.stringify({ mode: 'keep_trying', outcome: { kind: 'exhausted', rounds: 2 } }), canInspect: true,
            transcriptPointer: { kind: 'workflow_run', runId: RUN_ID, invocationRecordId: 'last-step' } };
        const screen = await renderScreen(<>
            <ToolView tool={startToolCall()} metadata={null} messages={[]} sessionId="session-1" serverId={serverId} messageId="message-1" />
            <WorkerUpdateCard update={update} serverId={serverId} />
        </>);
        await settle();
        expect(screen.findAllHostsByTestId('experiment-summary')).toHaveLength(2);
        expect(collectHostText(screen.tree).join(' ')).not.toContain('keep_trying');
        await screen.pressByTestIdAsync('worker-update-inspect');
        expect(pushSpy.mock.calls[0]?.[0]).toContain(RUN_ID);
        expect(pushSpy.mock.calls[0]?.[0]).not.toContain('last-step');
    });

    it('opens a kept Run on the transcript without offering to save it as a Workflow', async () => {
        const run = createWorkflowRunSummaryFixture({
            id: RUN_ID, ownerAccountId: ACCOUNT_ID, origin: { kind: 'direct', originSessionId: 'session-1' },
            state: 'succeeded', revision: 3, sourceArtifactId: null,
        });
        storage.getState().upsertWorkflowRuns([{
            ...workflowRunRowFromSummary(run), callerAccess: { canEdit: false, historyOnly: true },
        }]);
        const screen = await renderCardRow();
        await settle();
        expect(screen.findByTestId(`transcript-workflow-run-${RUN_ID}-open`)).toBeTruthy();
        expect(screen.findAllHostsByTestId(`transcript-workflow-run-${RUN_ID}-save`)).toHaveLength(0);
    });

    it.each(['dedicated', 'generic'] as const)('opens the exact Run route for a %s start', async (carrier) => {
        await answerRun('running');
        const tool = startToolCall();
        const screen = await renderCardRow(carrier === 'dedicated' ? tool : {
            ...tool,
            name: 'mcp__happier__action_execute',
            input: {
                actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
                input: WorkflowRunStartRequestV1Schema.parse({
                    runId: RUN_ID,
                    source: { kind: 'inline', definition: createWorkflowDefinitionFixture() },
                }),
            },
            result: { content: [{ type: 'text', text: JSON.stringify({
                ok: true,
                result: WorkflowRunStartResultV1Schema.parse(JSON.parse(startResult())),
            }) }] },
        });
        await settle();

        await screen.pressByTestIdAsync(`transcript-workflow-run-${RUN_ID}-open`);
        expect(pushSpy).toHaveBeenCalledWith(`/workflows/runs/${RUN_ID}?serverId=${encodeURIComponent(serverId)}`);
    });

    it('mirrors the same row-level outcome in the timeline chrome', async () => {
        await answerRun('running');
        const screen = await renderTimelineRow();
        await settle();

        expect(screen.findByTestId(`transcript-workflow-run-${RUN_ID}`)).toBeTruthy();
        expect(rowReads()).toHaveLength(1);
    });

    it('stays truthful when the exact read fails: the link remains, no status is invented', async () => {
        home.answer(serverId, STORAGE_ROUTE, { dispatchThenFail: true });
        const screen = await renderCardRow();
        await settle();

        expect(home.requestsFor(STORAGE_ROUTE)).toHaveLength(1);
        expect(screen.findByTestId(`transcript-workflow-run-${RUN_ID}`)).toBeTruthy();
        expect(screen.findByTestId(`transcript-workflow-run-${RUN_ID}-open`)).toBeTruthy();
        expect(screen.findAllHostsByTestId(`transcript-workflow-run-${RUN_ID}-state`)).toHaveLength(0);
        expect(storage.getState().workflowRunsById[workflowRunStoreKey(RUN_ID)]).toBeUndefined();
        // Unknown is not "unavailable": nothing authoritative said the content
        // cannot be read on this device.
        const text = collectHostText(screen.tree);
        expect(text).toContain('workflows.run.untitled');
        expect(text).not.toContain('workflows.contentUnavailable');
    });

    it('never reads or refreshes the active Account store for a row from another Home', async () => {
        const screen = await renderCardRow(startToolCall(), 'home-b');
        await settle();

        expect(home.requestsFor(STORAGE_ROUTE)).toHaveLength(0);
        expect(screen.findAllHostsByTestId(`transcript-workflow-run-${RUN_ID}`)).toHaveLength(0);
    });

    it('mounts nothing when the row cannot name its exact Home', async () => {
        const screen = await renderCardRow(startToolCall(), null);
        await settle();

        expect(home.requestsFor(STORAGE_ROUTE)).toHaveLength(0);
        expect(screen.findAllHostsByTestId(`transcript-workflow-run-${RUN_ID}`)).toHaveLength(0);
    });

    it('discards an exact read that completes after the Account lifetime retired', async () => {
        const deferred = createDeferred<void>();
        home.answer(serverId, STORAGE_ROUTE, { body: await getResult('running'), respondAfter: deferred.promise });
        await renderCardRow();
        await settle();
        await waitForHomeGovernance(() => expect(home.requestsFor(STORAGE_ROUTE)).toHaveLength(1));

        await act(async () => {
            storage.getState().activateProfileScope({ serverId, accountId: 'account-b' });
            deferred.resolve();
            await deferred.promise;
            await flushHookEffects({ cycles: 40 });
        });
        expect(storage.getState().workflowRunsById[workflowRunStoreKey(RUN_ID, { serverId, accountId: ACCOUNT_ID })]).toBeUndefined();
        expect(storage.getState().workflowRunsById[workflowRunStoreKey(RUN_ID)]).toBeUndefined();
    });

    it('mounts nothing for a failed start, a read Action or an unrelated tool', async () => {
        const failed = await renderCardRow(startToolCall({
            result: JSON.stringify({ ok: false, errorCode: 'feature_disabled', error: 'off' }),
        }));
        await settle();
        expect(failed.findAllHostsByTestId(`transcript-workflow-run-${RUN_ID}`)).toHaveLength(0);

        standardCleanup();
        const read = await renderCardRow(makeToolCall({
            name: 'mcp__happier__workflow_run_get',
            state: 'completed',
            input: { runId: RUN_ID },
            result: JSON.stringify(await getResult('running')),
        }));
        await settle();
        expect(read.findAllHostsByTestId(`transcript-workflow-run-${RUN_ID}`)).toHaveLength(0);

        standardCleanup();
        const unrelated = await renderCardRow(makeToolCall({ name: 'Read', input: { file_path: '/a' }, result: 'ok' }));
        await settle();
        expect(unrelated.findAllHostsByTestId(`transcript-workflow-run-${RUN_ID}`)).toHaveLength(0);
        expect(home.requestsFor(STORAGE_ROUTE)).toHaveLength(0);
    });
});

describe('workflow Run cards in a Session shared with the reader', () => {
    const SESSION_ID = 'session-1';
    const OTHER_RUN_ID = '1b1f7f2e-6c55-4a43-9a3e-0b6d5a1f2c22';
    const NEWER_RUN_ID = '2c2f7f2e-6c55-4a43-9a3e-0b6d5a1f2c33';
    const openStarted = `transcript-workflow-run-${RUN_ID}-open`;

    function finished(runId: string): WorkerUpdateV1 {
        return { v: 1, workerKind: 'workflow_run', workerId: runId, ownerState: 'succeeded', wake: 'finished',
            headline: 'Workflow succeeded', result: `Result of ${runId}`, canInspect: true,
            transcriptPointer: { kind: 'workflow_run', runId } };
    }

    async function applyFinished(runId: string, seq: number) {
        await act(async () => {
            storage.getState().applyMessages(SESSION_ID, [{ id: `finished-${runId}`, localId: null, seq, createdAt: seq, role: 'event',
                isSidechain: false, content: { type: 'worker-update', update: finished(runId) } }]);
        });
    }

    function Cards(props: Readonly<{ runIds: readonly string[] }>) {
        return <>
            {props.runIds.includes(RUN_ID) ? <ToolView tool={startToolCall()} metadata={null} messages={[]}
                sessionId={SESSION_ID} serverId={serverId} messageId="message-1" /> : null}
            {props.runIds.map(runId => <WorkerUpdateCard key={runId} update={finished(runId)} serverId={serverId} />)}
        </>;
    }

    async function openTranscript(reader: 'guest' | 'owner') {
        storage.setState({ sessions: { ...storage.getState().sessions, [SESSION_ID]: createSessionFixture({ id: SESSION_ID, serverId,
            access: createSessionAccessFixture(reader === 'owner' ? 'owner' : 'edit') }) } });
        await applyFinished(RUN_ID, 1);
        await applyFinished(OTHER_RUN_ID, 2);
        const transcript = (runIds: readonly string[]) => <InjectedAuthProvider credentials={credentials}>
            <AppSessionTranscriptSourceProvider sessionId={SESSION_ID} serverId={serverId}>
                <TranscriptWorkflowRunAnswerProvider><Cards runIds={runIds} /></TranscriptWorkflowRunAnswerProvider>
            </AppSessionTranscriptSourceProvider>
        </InjectedAuthProvider>;
        const screen = await renderBareScreen(transcript([RUN_ID, OTHER_RUN_ID]));
        const count = (testID: string) => screen.findAllHostsByTestId(testID).length;
        return { show: (runIds: readonly string[]) => screen.update(transcript(runIds)),
            results: () => count('worker-update-result'), opens: () => ({ started: count(openStarted), finished: count('worker-update-inspect') }) };
    }

    function askedRunIds() {
        return rowReads().map(request => (request.input as { request: { runIds?: readonly string[] } }).request.runIds);
    }

    it('keeps the result and offers no way into a Run the Home does not list', async () => {
        const answered = createDeferred<void>();
        home.answer(serverId, STORAGE_ROUTE, { body: { runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} }, respondAfter: answered.promise });
        const cards = await openTranscript('guest');
        await waitForHomeGovernance(() => expect(rowReads()).toHaveLength(1));
        expect(cards.opens()).toEqual({ started: 0, finished: 0 });

        await act(async () => { answered.resolve(); await answered.promise; });
        await settle();
        expect(cards.opens()).toEqual({ started: 0, finished: 0 });
        expect(cards.results()).toBe(2);
    });

    it('asks once for all Runs of the transcript, however often its cards mount, and once more for a new Run', async () => {
        home.answer(serverId, STORAGE_ROUTE, { body: { runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} } });
        const cards = await openTranscript('guest');
        await settle();
        await cards.show([]);
        await cards.show([RUN_ID, OTHER_RUN_ID]);
        await settle();
        expect(askedRunIds()).toEqual([[RUN_ID, OTHER_RUN_ID]]);

        await applyFinished(NEWER_RUN_ID, 3);
        await cards.show([RUN_ID, OTHER_RUN_ID, NEWER_RUN_ID]);
        await settle();
        expect(askedRunIds()).toEqual([[RUN_ID, OTHER_RUN_ID], [RUN_ID, OTHER_RUN_ID, NEWER_RUN_ID]]);
        expect(cards.opens()).toEqual({ started: 0, finished: 0 });
    });

    it('offers the Run to a reader the Home lists it for, such as a member of its Team', async () => {
        await answerRun('succeeded');
        const cards = await openTranscript('guest');
        await settle();
        expect(cards.opens()).toEqual({ started: 1, finished: 1 });
    });

    it('hides nothing when the Home could not be asked', async () => {
        home.answer(serverId, STORAGE_ROUTE, { dispatchThenFail: true });
        const cards = await openTranscript('guest');
        await settle();
        expect(cards.opens()).toEqual({ started: 1, finished: 2 });
    });

    it('offers every Run at once in the reader\'s own Session, without asking for the finished ones', async () => {
        const answered = createDeferred<void>();
        home.answer(serverId, STORAGE_ROUTE, { ...runStorage(await getResult('succeeded')), respondAfter: answered.promise });
        const cards = await openTranscript('owner');
        expect(cards.opens()).toEqual({ started: 1, finished: 2 });
        await act(async () => { answered.resolve(); await answered.promise; });
        await settle();
        // The start card's own read, as before.
        expect(askedRunIds()).toEqual([[RUN_ID]]);
    });
});
