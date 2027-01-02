import { RETURNED_ITEM_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/returnedItemArtifactV1';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import {
    buildKeptPageInstanceV1, buildKeptPagesSurfaceV1, buildWidgetSurfaceArtifactHeaderV1,
    buildWidgetSurfaceArtifactIdV1, WidgetAreaLayoutV1Schema,
} from '@happier-dev/protocol/widgets';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/automationRunCause';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import {
    SESSION_AGENT_ACTIVITY_HEADLINE_METADATA_KEY,
    SessionAgentActivityHeadlineV1Schema,
} from '@happier-dev/protocol/sessions/work/agentActivity/agentActivityHeadlineV1';

import { ReviewListHttpBodyV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { deriveArtifactStoredKindV1, REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';

import { AppSessionTranscriptSourceProvider } from '@/components/sessions/transcript/source/appSessionTranscriptSource';
import { TranscriptEventRow } from '@/components/sessions/transcript/events/TranscriptEventRow';
import type { Message } from '@happier-dev/session-core/messages';
import { createReviewListResponseFixture, type ReviewRoundsFixture } from '@/dev/testkit/fixtures/reviewListFixtures';
import { createSessionMessagesFixture, createToolCallMessageFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { SessionPendingPromptCards } from '@/components/tools/shell/permissions/SessionPendingPromptCards';
import { useSessionPendingPrompts } from '@/components/voice/presence/VoiceNeedsYouPrompts';
import { artifactViewRoute, reviewViewRoute } from '@/components/artifacts/artifactViewRoute';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import { SessionWorkSourcesProvider, useSessionWorkSourcesOwner, type SessionWorkSources } from '@/components/sessions/work/sessionWorkSources';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionAccessFixture, createPlainSessionByIdResponseFixture, createSessionFixture, createSessionListRenderableSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createArtifactListHttpResponse, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createDeferred, flushHookEffects, renderScreen } from '@/dev/testkit';
import { createLayoutArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { SessionWorkerQuestion } from '@/components/sessions/work/SessionWorkerQuestion';
import { groupWorkByState } from '@/components/sessions/work/workProjection';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useSessionAgentActivity } from '@/hooks/session/useSessionAgentActivity';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { storage, useSession } from '@/sync/domains/state/storage';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { t } from '@/text';

import { SessionCompanionContent } from '../SessionCompanionContent';
import { useSessionCompanionController, type SessionCompanionController } from '../state/useSessionCompanionController';
import { SESSION_SUMMARY_COMPANION_ITEM } from '../state/sessionCompanionPreference';
import { SessionOverviewGroups } from './SessionOverviewGroups';
import type { SessionSummaryCardModel } from '../summary/sessionSummaryProjection';

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('expo-router', async () => {
    const boundary = (await import('@/dev/testkit/mocks/router')).createExpoRouterMock();
    router.push = boundary.spies.push;
    return boundary.module;
});
vi.mock('react-native', async () => {
    const native = await (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock();
    const dimensions = { width: 390, height: 844, scale: 1, fontScale: 1 };
    return { ...native, Dimensions: { ...native.Dimensions, get: () => dimensions }, useWindowDimensions: () => dimensions };
});
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const leadId = 'overview-lead';
const machineId = 'overview-machine';
const returnedId = '11111111-1111-4111-8111-111111111117';
const accountId = 'account-a';
const inventoryReads: URL[] = [];
const answers: { targetId: string; input: unknown }[] = [];
let inventoryStatus = 200;
let runListStatus = 200;
let runListReads = 0;
const exactRunReads: string[][] = [];
let queuedRuns: WorkflowRunSummaryV1[] = [];
/** Holds the answer about single Reviews back until it settles. */
let reviewEvidence: Promise<void> | null = null;
let reviewRounds: Readonly<Record<string, ReviewRoundsFixture>> = {};
/** What the Home knows of a Review beside its rounds. Without an entry it names the lead. */
let reviewFacts: Readonly<Record<string, Readonly<{ sourceSessionId?: null; canReadEvidence?: false }>>> = {};
const reviewReads: unknown[] = [];
let reviewStatus = 200;
const allowedReads: { sessionIds: string[]; allowedActions: { before?: unknown } }[] = [];
let allowedStatus = 200;
let allowedTitles: string[] = [];
let homeHelper: Session | null;
let returned: Extract<DecryptedArtifact, { isDecrypted: true }> | null;
let workflowReturns: readonly Extract<DecryptedArtifact, { isDecrypted: true }>[];
let keptLayout: ReturnType<typeof createLayoutArtifactHttpBoundary<ReturnType<typeof WidgetAreaLayoutV1Schema.parse>>> | null;
const runtime = installSessionPaneRuntimeTestHarness({
    sessionId: leadId,
    credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) },
    features: () => createRootLayoutFeaturesResponse({ features: { workflows: { enabled: true } } }),
    request: async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (homeHelper && url.pathname === `/v2/sessions/${homeHelper.id}`) {
            return Response.json(createPlainSessionByIdResponseFixture(homeHelper));
        }
        if (url.pathname === '/v2/sessions/read-batch' && init?.body) {
            const body = JSON.parse(String(init.body));
            if (!body.allowedActions) return null;
            allowedReads.push(body);
            if (allowedStatus !== 200) return Response.json({ error: 'Forbidden' }, { status: allowedStatus });
            return Response.json({ results: [], allowedActions: { nextCursor: null, rows: allowedTitles.map((title, index) => ({
                sessionId: leadId, id: `allowed-${index}`, seq: 40 - index, localId: `allowed-action:${index}`,
                createdAt: 1_000 - index, updatedAt: 1_000 - index, encryptionMode: 'plain',
                content: { t: 'plain', v: { role: 'agent', content: { type: 'event', id: `allowed-${index}`, data: {
                    type: 'allowed-action', v: 1, actionId: 'session.archive', title, settledAtMs: 1_000 - index, outcome: 'done',
                } } } },
            })) } });
        }
        if (url.pathname === '/v1/reviews/list' && init?.body) {
            const query = ReviewListHttpBodyV1Schema.parse(JSON.parse(String(init.body)));
            reviewReads.push(query);
            if (reviewStatus !== 200) return Response.json({ error: 'Forbidden' }, { status: reviewStatus });
            if (query.reviewIds) await reviewEvidence;
            const reviews = createReviewListResponseFixture(Object.entries(reviewRounds)
                .filter(([reviewId, rounds]) => query.reviewIds ? query.reviewIds.includes(reviewId)
                    : (query.subjectKind !== 'document' || rounds.at(-1)?.subject) && (!query.sourceSessionId || reviewFacts[reviewId]?.sourceSessionId !== null))
                .map(([reviewId, rounds]) => ({ reviewId, sourceSessionId: leadId, rounds, ...reviewFacts[reviewId] })), accountId, null, query.includeRoundEvidence);
            return Response.json(query.scope === 'needsYou'
                ? { ...reviews, items: reviews.items.filter(row => row.needsYou.needsYou) } : reviews);
        }
        if (url.pathname === '/v3/automations/runs/workflow-storage' && init?.body) {
            const body = JSON.parse(String(init.body));
            if (body.operation === 'list') {
                runListReads++;
                if (body.request?.runIds) exactRunReads.push(body.request.runIds);
                return runListStatus === 200 ? Response.json({
                    projection: body.request?.projection,
                    runs: body.request?.origin === 'automation' && body.request.states?.includes('queued') ? queuedRuns : [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {},
                })
                    : Response.json({ error: 'Forbidden' }, { status: runListStatus });
            }
        }
        if (keptLayout && (url.pathname === '/v1/artifacts/read'
            || url.pathname === `/v1/artifacts/${keptLayout.artifactId}`
            || url.pathname === `/v1/artifacts/${keptLayout.artifactId}/access/grants`)) {
            return keptLayout.request(url, init);
        }
        const ofDocuments = url.searchParams.get('browserListed') === 'true';
        if (url.pathname !== '/v1/artifacts' || (!ofDocuments && !url.searchParams.has('kinds'))) return null;
        if (ofDocuments) inventoryReads.push(url);
        if (inventoryStatus !== 200) return Response.json({ error: 'Forbidden' }, { status: inventoryStatus });
        const rows = returned ? [returned] : workflowReturns;
        return createArtifactListHttpResponse(url, rows.map(row => createPlainArtifactHttpFixture(row, accountId)));
    },
    rpc: async (method, input, targetId) => {
        if (method === RPC_METHODS.SESSION_USER_ACTION_ANSWER) {
            answers.push({ targetId, input });
            return { ok: true };
        }
        throw new RpcError('Method not found', RPC_ERROR_CODES.METHOD_NOT_FOUND);
    },
});

beforeEach(() => {
    inventoryReads.length = 0;
    inventoryStatus = 200;
    runListStatus = 200;
    runListReads = 0;
    exactRunReads.length = 0;
    queuedRuns = [];
    reviewEvidence = null;
    reviewRounds = {};
    reviewFacts = {};
    reviewReads.length = 0;
    reviewStatus = 200;
    allowedReads.length = 0;
    allowedStatus = 200;
    allowedTitles = [];
    returned = null;
    workflowReturns = [];
    homeHelper = null;
    keptLayout = null;
    answers.length = 0;
    router.push.mockClear();
});

const summary = {
    scope: 'exact', title: 'Overview lead', agentLabel: 'Claude', agentId: null,
    status: null, stale: false, availability: 'complete', encryption: 'plain',
    identityDestination: 'sessionInfo', rows: [], needsYou: null, sinceMs: null, plan: null, facts: [],
} satisfies SessionSummaryCardModel;
const openFullSurface = () => {};
const overviewId = 'session-companion-content-overview';
const runningId = 'session-companion-content-glance-builtin:running.agent';
let controller: SessionCompanionController;

function Groups({ demanded = false, foreign = false, sessionId = leadId, status = null, onSources }: {
    demanded?: boolean; foreign?: boolean; sessionId?: string; status?: SessionSummaryCardModel['status']; onSources?: (sources: SessionWorkSources) => void;
}) {
    const lead = useSession(sessionId, runtime.serverId)!;
    const activity = useSessionAgentActivity({ sessionId: lead.id, serverId: runtime.serverId, session: lead });
    const sources = useSessionWorkSourcesOwner({
        sessionId: lead.id, serverId: runtime.serverId, ownerMetadata: lead.metadata, agentActivity: activity,
    });
    React.useEffect(() => { onSources?.(sources); }, [onSources, sources]);
    const address = { sessionId: lead.id, serverId: foreign ? 'another-home' : runtime.serverId };
    return <SessionWorkSourcesProvider value={sources}>
        <SessionOverviewGroups address={address} session={lead} summary={{ ...summary, status }} demanded={demanded} testID="overview" />
    </SessionWorkSourcesProvider>;
}

/** The same question above the lead's message field. */
function QuestionAboveMessageField({ leadAsks = false }: { leadAsks?: boolean }) {
    const lead = useSession(leadId, runtime.serverId)!;
    const activity = useSessionAgentActivity({ sessionId: lead.id, serverId: runtime.serverId, session: lead });
    const sources = useSessionWorkSourcesOwner({
        sessionId: lead.id, serverId: runtime.serverId, ownerMetadata: lead.metadata, agentActivity: activity,
    });
    return <SessionWorkerQuestion scopeId={null} sources={sources} needsYou={groupWorkByState(sources.projection).needsYou}
        leadAsks={leadAsks} />;
}

function ReportInChat({ update, messageId }: { update: WorkerUpdateV1; messageId: string }) {
    const address = { sessionId: leadId, serverId: runtime.serverId };
    const { session: lead, unanswered } = useSessionPendingPrompts(address);
    return <AppSessionTranscriptSourceProvider {...address}>
        <TranscriptEventRow {...address} messageId={messageId} event={{ type: 'worker-update', update }} />
        <QuestionAboveMessageField leadAsks={unanswered !== null} />
        {lead && unanswered ? <SessionPendingPromptCards {...address} session={lead}
            permissions={unanswered.permissions} userActions={unanswered.userActions} testID="lead-prompts" /> : null}
    </AppSessionTranscriptSourceProvider>;
}

function Content({ presentation }: { presentation: 'full' | 'rail' }) {
    const lead = useSession(leadId, runtime.serverId)!;
    const activity = useSessionAgentActivity({ sessionId: lead.id, serverId: runtime.serverId, session: lead });
    const sources = useSessionWorkSourcesOwner({
        sessionId: lead.id, serverId: runtime.serverId, ownerMetadata: lead.metadata, agentActivity: activity,
    });
    controller = useSessionCompanionController({ sessionId: lead.id, serverId: runtime.serverId, openFullSurface });
    return <SessionWorkSourcesProvider value={sources}>
        <SessionCompanionContent session={lead} serverId={runtime.serverId} controller={controller}
            boardBinding={null} presentation={presentation} />
    </SessionWorkSourcesProvider>;
}

function session(id: string, overrides: Parameters<typeof createSessionFixture>[0] = {}) {
    const now = Date.now();
    const base = createSessionFixture();
    return createSessionFixture({
        id, serverId: runtime.serverId, active: true, activeAt: now, presence: 'online', encryptionMode: 'plain',
        metadata: { ...base.metadata!, name: id, machineId },
        ...(id === leadId ? {} : { manager: { sessionId: leadId } }),
        ...overrides,
    });
}

function seedShortListWaitingHelper(question: string) {
    const now = Date.now();
    const viewer = createSessionViewerFixture({ attention: {
        needsAttention: true, reasons: ['user_action_required'], primary: 'user_action_required', presentation: 'full',
    } });
    homeHelper = session('named-helper', { viewer, pendingUserActionRequestCount: 1, pendingRequestObservedAt: now, agentState: { requests: {
        slot: { kind: 'user_action', tool: 'AskUserQuestion', createdAt: now, arguments: { questions: [{
            question, header: 'Slot', multiSelect: false,
            options: [{ label: 'Morning', description: '9 to 12' }, { label: 'Afternoon', description: '14 to 17' }],
        }] } },
    } } });
    storage.setState(state => ({ sessionListRowsByServerId: { ...state.sessionListRowsByServerId, [runtime.serverId]: {
        ...state.sessionListRowsByServerId[runtime.serverId],
        'named-helper': createSessionListRenderableSessionFixture({
            id: 'named-helper', serverId: runtime.serverId, active: true, activeAt: now, manager: { sessionId: leadId },
            metadata: homeHelper!.metadata, viewer, hasPendingUserActionRequests: true, pendingRequestObservedAt: now,
        }),
    } } }));
}

function heldReturn(sessionId = leadId) {
    returned = {
        id: returnedId, title: 'Kept document', isDecrypted: true, sourceServerId: runtime.serverId,
        headerVersion: 1, bodyVersion: 7, seq: 1, createdAt: 1, updatedAt: 2,
        rawHeader: { kind: 'markdown', title: 'Kept document' },
        provenance: { returned: { v: 1, at: 2, by: { kind: 'session', id: sessionId } } },
    };
    storage.getState().addArtifact(returned);
}

function workerUpdate(ownerState: 'failed' | 'settled', seq: number) {
    storage.getState().applyMessages(leadId, [{
        id: `worker-update-${seq}`, seq, localId: null, createdAt: Date.now() + seq, role: 'event', isSidechain: false,
        content: { type: 'worker-update', update: { v: 1, workerKind: 'session', workerId: 'failed-helper',
            ownerState, wake: ownerState === 'failed' ? 'needs_you' : 'finished', headline: 'Helper outcome', canInspect: true } },
    }]);
}

type Screen = Awaited<ReturnType<typeof renderScreen>>;

function testIdsInOrder(screen: Screen, ids: string[]) {
    return screen.findAll(node => typeof node.type === 'string' && ids.includes(node.props.testID))
        .map(node => node.props.testID);
}

describe('Session Overview groups', () => {
    it('orders the groups and drops a helper failure when the lead receives its later settlement', async () => {
        const now = Date.now();
        storage.getState().applySessions([
            session(leadId),
            session('blocked-helper', { viewer: createSessionViewerFixture(), active: false, activeAt: now - 60_000,
                presence: undefined, pendingCount: 1, pendingFromOthersCount: 1,
                metadata: { path: '/repo', host: 'devbox', lifecycleState: 'stopped', lifecycleStateSince: now - 1_000 } }),
            session('branch', { active: false, latestTurnStatus: 'completed', latestTurnStatusObservedAt: now }),
            session('failed-helper', { manager: { sessionId: 'branch' }, latestTurnStatus: 'completed', latestTurnStatusObservedAt: now }),
            session('working-helper', { thinking: true, thinkingAt: now }),
        ]);
        workerUpdate('failed', 1);
        storage.getState().applyMessagesLoaded(leadId);
        heldReturn();
        allowedTitles = ['Delete branch release-2'];
        const surface = buildKeptPagesSurfaceV1({ serverId: runtime.serverId, accountId });
        const layout = WidgetAreaLayoutV1Schema.parse({
            v: 1, surface, name: 'Kept pages', items: [{
                kind: 'widget', instance: buildKeptPageInstanceV1({ serverId: runtime.serverId, sessionId: leadId, itemId: 'live-page' }),
            }],
        });
        keptLayout = createLayoutArtifactHttpBoundary(accountId, {
            artifactId: buildWidgetSurfaceArtifactIdV1(surface),
            kind: 'widget-area-layout.v1',
            defaultLayout: layout,
            parseLayout: input => WidgetAreaLayoutV1Schema.parse(input),
            buildHeader: buildWidgetSurfaceArtifactHeaderV1,
        });
        keptLayout.seed(layout);
        const screen = await renderScreen(<runtime.Wrapper><Groups demanded /></runtime.Wrapper>);
        try {
            const ids = ['overview-needs-you', 'overview-didnt-work', 'overview-kept', 'overview-came-back', 'overview-in-progress', 'overview-done-without-asking'];
            await vi.waitFor(() => expect(testIdsInOrder(screen, ids)).toEqual(ids));
            const failureRow = 'session-work-row:session:failed-helper';
            const olderReturnRow = `overview-came-back:${returnedId}`;
            expect(testIdsInOrder(screen, [failureRow, olderReturnRow])).toEqual([failureRow, olderReturnRow]);
            await screen.pressByTestIdAsync('session-work-row:session:blocked-helper');
            expect(router.push).toHaveBeenCalledWith(buildScopedSessionRouteHref({ sessionId: 'blocked-helper', serverId: runtime.serverId }));
            await act(async () => { workerUpdate('settled', 2); });
            expect(testIdsInOrder(screen, ids)).toEqual(ids.filter(id => id !== 'overview-didnt-work'));
        } finally { await screen.unmount(); }
    });

    it('shows an item of another source that came back and opens it there', async () => {
        storage.getState().applySessions([session(leadId)]);
        const itemId = '33333333-3333-4333-8333-333333333333';
        const header = { kind: RETURNED_ITEM_ARTIFACT_KIND_V1, title: 'Plant the cedar', item: {
            kind: 'source_item', title: 'Plant the cedar', address: { kind: 'url', url: 'https://tasks.example.test/garden/42' } } };
        returned = { id: itemId, title: 'Plant the cedar', isDecrypted: true, sourceServerId: runtime.serverId,
            headerVersion: 1, bodyVersion: 1, body: null, seq: 1, createdAt: 1, updatedAt: 2, rawHeader: header,
            provenance: { returned: { v: 1, at: 2, by: { kind: 'session', id: leadId } } } };
        const screen = await renderScreen(<runtime.Wrapper><Groups demanded /></runtime.Wrapper>);
        const open = vi.fn(() => ({}));
        vi.stubGlobal('open', open);
        try {
            const rowId = `overview-came-back:${itemId}`;
            await vi.waitFor(() => expect(screen.findHostByTestId(rowId)).not.toBeNull());
            expect(screen.getTextContent()).toContain('Plant the cedar');
            expect(screen.getTextContent()).toContain('tasks.example.test');
            await screen.pressByTestIdAsync(rowId);
            await vi.waitFor(() => expect(open).toHaveBeenCalledWith('https://tasks.example.test/garden/42', '_blank', 'noopener,noreferrer'));
            expect(router.push).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
            await screen.unmount();
        }
    });

    it("says under the Bot's Automations since when its date waits for its computer, and lets it be skipped but not moved", async () => {
        const scheduledFor = Date.now() - 2 * 24 * 60 * 60 * 1000;
        const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerId: 'weekly', triggerRevision: 1, triggerKind: 'schedule',
            occurrenceKey: 'A'.repeat(43), occurredAt: scheduledFor, evidence: { scheduledFor } });
        const date = (id: string, sessionId: string) => createWorkflowRunSummaryFixture({ id, ownerAccountId: accountId, state: 'queued', machineId,
            startedBy: 'trigger', origin: { kind: 'automation', automationId: 'weekly', cause }, automationScopeSessionId: sessionId });
        queuedRuns = [date('own-date', leadId), date('other-date', 'another-bot')];
        const machine = createHydratedPlainMachineFixture({ id: machineId, accountId, machine: { active: false, activeAt: scheduledFor } });
        const state = storage.getState();
        state.applyMachines([machine], true, { sourceServerId: runtime.serverId, sourceAccountId: accountId });
        state.markMachineListSettled(runtime.serverId);
        state.applySessions([session(leadId)]);
        const { SessionAutomationsRow } = await import('@/components/sessions/work/SessionSetupSections');
        const screen = await renderScreen(<runtime.Wrapper><Groups demanded />
            <SessionAutomationsRow sessionId={leadId} serverId={runtime.serverId} onPress={() => {}} /></runtime.Wrapper>);
        try {
            await vi.waitFor(() => expect(screen.findByTestId('workflow-run-row:own-date')).not.toBeNull());
            expect(screen.findByTestId('overview-waiting')).toBeNull();
            expect(screen.getTextContent().split(t('workflows.waiting.sinceWeekday', { weekday: new Date(scheduledFor).getDay() }))).toHaveLength(2);
            expect(screen.findByTestId('workflow-run-row:other-date')).toBeNull();
            expect(screen.findByTestId('waiting-occurrence:own-date:skip')).not.toBeNull();
            // A Bot works in its own chat, on that chat's computer: the Home refuses to move such a date.
            expect(screen.findByTestId('waiting-occurrence:own-date:move')).toBeNull();
        } finally { await screen.unmount(); }
    });

    it('answers a helper question through the helper Session', async () => {
        const now = Date.now();
        const machine = createHydratedPlainMachineFixture({ id: machineId, accountId });
        const state = storage.getState();
        state.applyMachines([machine], true, { sourceServerId: runtime.serverId, sourceAccountId: accountId });
        state.markMachineListSettled(runtime.serverId);
        const question = 'Which branch should the helper use?';
        const helper = session('question-helper', { agentState: { requests: {
            helperQuestion: { kind: 'user_action', tool: 'AskUserQuestion', createdAt: now,
                arguments: { questions: [{ question, header: 'Branch', multiSelect: false, options: [
                    { label: 'Keep', description: 'Keep this branch' },
                    { label: 'Switch', description: 'Use a different branch' },
                ], freeform: {} }] } },
        } } });
        state.applySessions([session(leadId), helper, session('second-helper', {
            manager: { sessionId: helper.id },
            agentState: helper.agentState,
        })]);
        const screen = await renderScreen(<runtime.Wrapper><Groups /></runtime.Wrapper>);
        try {
            const first = 'session-work-needs-you-fold:session:question-helper';
            const second = 'session-work-needs-you-fold:session:second-helper';
            const helperCard = screen.findByTestId('session-work-needs-you:session:question-helper')!;
            const secondCard = screen.findByTestId('session-work-needs-you:session:second-helper')!;
            const promptScroller = (card: typeof helperCard) => card.findAll(node =>
                node.props.scrollEnabled === false && typeof node.props.style?.display === 'string').at(0);
            expect(screen.findByTestId(first)).not.toBeNull();
            expect(promptScroller(helperCard)?.props.style.display).toBe('flex');
            expect(promptScroller(secondCard)?.props.style.display).toBe('none');
            await screen.pressByTestIdAsync(second);
            expect(promptScroller(secondCard)?.props.style.display).toBe('flex');
            await act(async () => {
                state.applySessions([session('second-helper', {
                    manager: { sessionId: helper.id },
                    agentState: { requests: {} },
                })]);
            });
            await vi.waitFor(() => expect(screen.findByTestId('session-work-needs-you:session:second-helper')).toBeNull());
            await vi.dynamicImportSettled();
            await vi.waitFor(() => expect(screen.getTextContent(helperCard)).toContain(question));
            // Own words have their field beside Submit; leaving the question is in its menu.
            expect(screen.findByTestId('ask-user-question.dismiss')).toBeNull();
            await act(async () => { screen.changeTextByTestId('ask-user-question.freeform:0', 'Start a new one'); });
            await screen.pressByTestIdAsync('ask-user-question.submit');
            await vi.waitFor(() => expect(answers).toEqual([{ targetId: 'question-helper', input: expect.objectContaining({
                id: 'helperQuestion', answers: { [question]: ['Start a new one'] },
            }) }]));
        } finally { await screen.unmount(); }
    });

    it.each([
        ['in Overview', <Groups key="overview" demanded />],
        ['above the message field', <QuestionAboveMessageField key="field" />],
    ])('shows what a helper asks %s when only its name had arrived before', async (_place, surface) => {
        const question = 'Which slot should the helper take?';
        storage.getState().applySessions([session(leadId)]);
        seedShortListWaitingHelper(question);
        const screen = await renderScreen(<runtime.Wrapper>{surface}</runtime.Wrapper>);
        try {
            expect(screen.findByTestId('session-work-needs-you:session:named-helper')).not.toBeNull();
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(question), { timeout: 5_000 });
        } finally { await screen.unmount(); }
    });

    it('shows the helper report answers from a short list copy while the lead has its own question', async () => {
        const leadQuestion = 'Which branch should the lead use?';
        const helperQuestion = 'Which slot should the helper take?';
        const now = Date.now();
        seedShortListWaitingHelper(helperQuestion);
        const state = storage.getState();
        expect(state.sessions['named-helper']).toBeUndefined();
        state.applySessions([session(leadId, { pendingUserActionRequestCount: 1, pendingRequestObservedAt: now,
            agentState: { requests: { branch: { kind: 'user_action', tool: 'AskUserQuestion', createdAt: now, arguments: {
                questions: [{ question: leadQuestion, header: 'Branch', multiSelect: false,
                    options: [{ label: 'Keep', description: 'Keep the branch' }, { label: 'Switch', description: 'Switch branches' }] }],
            } } } },
        })]);
        const update: WorkerUpdateV1 = { v: 1, workerKind: 'session', workerId: 'named-helper',
            ownerState: 'needs_input', wake: 'needs_you', headline: 'Helper report', canInspect: true };
        const messageId = 'waiting-helper-report';
        const message: Message = { kind: 'agent-event', id: messageId, localId: messageId, createdAt: now,
            event: { type: 'worker-update', update } };
        storage.setState(current => ({ sessionMessages: { ...current.sessionMessages,
            [leadId]: createSessionMessagesFixture({ isLoaded: true, messageIdsOldestFirst: [message.id],
                messagesById: { [message.id]: message } }),
        } }));
        const screen = await renderScreen(<runtime.Wrapper><ReportInChat update={update} messageId={messageId} /></runtime.Wrapper>);
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(leadQuestion));
            expect(screen.findHostByTestId('worker-update-state')?.props.children)
                .toContain(t('sessionWork.workerUpdate.state.needsYou'));
            expect(screen.findHostByTestId('session-work-needs-you:session:named-helper')).toBeNull();
            await vi.waitFor(() => {
                const answers = screen.findByTestId('worker-update-answers');
                expect(answers).not.toBeNull();
                expect(screen.getTextContent(answers!)).toContain(helperQuestion);
            }, { timeout: 5_000 });
        } finally { await screen.unmount(); }
    });

    it.each([2, 20])('shows held Workflow results from %i returns without requesting their Run names', async count => {
        storage.getState().applySessions([session(leadId)]);
        workflowReturns = Array.from({ length: count }, (_, index) => {
            const title = `Overview result ${index}`;
            return { id: `11111111-1111-4111-8111-${String(index + 1).padStart(12, '0')}`,
                title, isDecrypted: true, sourceServerId: runtime.serverId, headerVersion: 1, bodyVersion: 1, seq: index + 1,
                createdAt: 1, updatedAt: count - index,
                rawHeader: { kind: 'markdown', title },
                provenance: { returned: { v: 1, at: count - index, forSessionId: leadId,
                    by: { kind: 'workflow_run', id: `overview-result-${index}`, sessionId: leadId } } } };
        });
        const screen = await renderScreen(<runtime.Wrapper><Groups demanded /></runtime.Wrapper>);
        try {
            await vi.waitFor(() => expect(screen.findByTestId(`overview-came-back:${workflowReturns[0]!.id}`)).not.toBeNull());
            await flushHookEffects();
            expect(exactRunReads.map(ids => ids.length)).toEqual([]);
        } finally { await screen.unmount(); }
    });

    it('shows each finished round of a Review once, among what was returned, and opens that round', async () => {
        storage.getState().applySessions([session(leadId)]);
        heldReturn();
        reviewRounds = {
            letter: [{ state: 'completed', finishedAt: 1 }, { state: 'completed', finishedAt: 3 }],
            prices: [{ state: 'completed', finishedAt: 4 }, { state: 'running', finishedAt: null }],
            // The person's answer is still owed: these two wait, they didn't come back.
            labels: [{ state: 'completed', finishedAt: 5, asksYou: true }],
            boxes: [{ state: 'completed', finishedAt: 6, toDecide: 2 }],
        };
        const rows = ['review:prices:1', 'review:letter:2', returnedId, 'review:letter:1'].map(key => `overview-came-back:${key}`);
        const frame = (demanded: boolean) => <runtime.Wrapper><Groups demanded={demanded} /></runtime.Wrapper>;
        const screen = await renderScreen(frame(false));
        try {
            await flushHookEffects();
            expect(reviewReads).toEqual([]);
            await screen.update(frame(true));
            await vi.waitFor(() => expect(testIdsInOrder(screen, [...rows, 'overview-came-back:review:prices:2', 'overview-came-back:review:labels:1', 'overview-came-back:review:boxes:1'])).toEqual(rows));
            expect(reviewReads).toMatchObject([
                { sourceSessionId: leadId }, { sourceSessionId: leadId, scope: 'needsYou' },
                // The document that came back: its Reviews may name no conversation.
                { subjectKind: 'document' }, { subjectKind: 'document', scope: 'needsYou' },
                { reviewIds: ['labels', 'boxes', 'letter', 'prices'] },
            ]);
            expect(testIdsInOrder(screen, ['overview-needs-you:review:labels', 'overview-needs-you:review:boxes', rows[0]!]))
                .toEqual(['overview-needs-you:review:labels', 'overview-needs-you:review:boxes', rows[0]]);
            expect(screen.findByTestId('overview-nothing-waits')).toBeNull();
            await screen.pressByTestIdAsync('overview-needs-you:review:labels');
            expect(router.push).toHaveBeenLastCalledWith(reviewViewRoute('labels', { serverId: runtime.serverId }));
            expect(screen.getTextContent(screen.findByTestId(rows[1]!)!)).toContain('Look at letter');
            expect(screen.getTextContent(screen.findByTestId(rows[1]!)!)).toContain(t('reviewWalkthrough.detail.round', { round: 2 }));
            await screen.pressByTestIdAsync(rows[3]!);
            expect(router.push).toHaveBeenLastCalledWith(reviewViewRoute('letter', { serverId: runtime.serverId, roundOrdinal: 1 }));
        } finally { await screen.unmount(); }
    });

    it('names who reviewed each finished round without another read', async () => {
        storage.getState().applySessions([session(leadId)]);
        reviewRounds = {
            letter: [{ state: 'completed', finishedAt: 1, reviewers: ['claude', 'codex', 'opencode'] }, { state: 'completed', finishedAt: 5, reviewers: ['codex', 'gemini', 'opencode'] }],
            prices: [{ state: 'completed', finishedAt: 4, reviewers: ['claude', 'codex', 'opencode', 'gemini'] }],
            labels: [{ state: 'partial', finishedAt: 3, reviewers: ['claude', null, 'codex', 'gemini'], failed: ['gemini'] }],
            boxes: [{ state: 'completed', finishedAt: 2 }],
        };
        const screen = await renderScreen(<runtime.Wrapper><Groups demanded /></runtime.Wrapper>);
        const line = (key: string) => screen.getTextContent(screen.findByTestId(`overview-came-back:review:${key}:fact`)!);
        try {
            await vi.waitFor(() => expect(screen.findByTestId('overview-came-back:review:letter:1')).not.toBeNull());
            expect(line('letter:1')).toContain('Claude, Codex, and OpenCode');
            expect(line('letter:2')).toContain('Codex, Gemini, and OpenCode');
            expect(line('prices:1')).toContain(`Claude, Codex, and ${t('capabilities.where.more', { count: 2 })}`);
            expect(line('labels:1')).toMatch(/Claude and Codex(?!,)/);
            expect(line('labels:1')).not.toContain('Gemini');
            // A round that recorded ids alone names nobody.
            expect(line('boxes:1')).not.toMatch(/Reviewer|one|two|three/);
            expect(reviewReads).toHaveLength(3);
        } finally { await screen.unmount(); }
    });

    describe('a returned document and its Review', () => {
        const subject = { artifactId: returnedId, bodyVersion: 1 };
        const documentRow = `overview-came-back:${returnedId}`;
        const document = (screen: Screen) => screen.getTextContent(screen.findByTestId(documentRow)!);
        const changeReviews = (next: typeof reviewRounds) => act(async () => {
            reviewRounds = next;
            publishHomeAccountChange(runtime.serverId, ['changed-review'], {
                feedPageConsumed: true, changeKinds: ['artifact'], artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })],
            });
        });

        it.each([
            { state: 'running' as const, finishedAt: null, says: 'reviewWalkthrough.collection.stateRunning' as const },
            { state: 'failed' as const, finishedAt: 9, says: 'reviewWalkthrough.collection.stateFailed' as const },
            { state: 'cancelled' as const, finishedAt: 9, says: 'reviewWalkthrough.collection.stateCancelled' as const },
        ])('says in the document’s own row that its newest round is $state, and by whom', async ({ state, finishedAt, says }) => {
            storage.getState().applySessions([session(leadId)]);
            heldReturn();
            reviewFacts = { letter: { sourceSessionId: null } };
            reviewRounds = { letter: [
                { state: 'completed', finishedAt: 3, subject, hasFinding: false, reviewers: ['claude'] },
                { state, finishedAt, startedAt: 8, subject, reviewers: ['codex'] },
            ] };
            const screen = await renderScreen(<runtime.Wrapper><Groups demanded /></runtime.Wrapper>);
            try {
                await vi.waitFor(() => expect(document(screen)).toContain(t(says)));
                expect(document(screen)).toContain('Codex');
                expect(document(screen)).not.toContain('Claude');
                expect(document(screen)).not.toContain(t('reviewWalkthrough.detail.glanceNoFindings'));
            } finally { await screen.unmount(); }
        });

        it('changes the same row when the Review ends, and lists no second one', async () => {
            storage.getState().applySessions([session(leadId)]);
            heldReturn();
            reviewRounds = {
                letter: [{ state: 'running', finishedAt: null, startedAt: 8, subject, reviewers: ['codex'] }],
                elsewhere: [{ state: 'completed', finishedAt: 4, subject: { artifactId: 'another-document', bodyVersion: 1 } }],
                edited: [{ state: 'completed', finishedAt: 5, subject: { ...subject, bodyVersion: 7 } }],
            };
            const screen = await renderScreen(<runtime.Wrapper><Groups demanded /></runtime.Wrapper>);
            try {
                await vi.waitFor(() => expect(document(screen)).toContain(t('reviewWalkthrough.collection.stateRunning')));
                await changeReviews({ ...reviewRounds, letter: [{ state: 'completed', finishedAt: 9, startedAt: 8, subject, hasFinding: false, reviewers: ['codex'] }] });
                await vi.waitFor(() => expect(document(screen)).toContain(t('reviewWalkthrough.detail.glanceNoFindings')));
                expect(document(screen)).not.toContain(t('reviewWalkthrough.collection.stateRunning'));
                expect(screen.findByTestId('overview-came-back:review:letter:1')).toBeNull();
                // A document that isn't here leaves its Review a row of its own, and so does an edition that didn't come back.
                expect(screen.findByTestId('overview-came-back:review:elsewhere:1')).not.toBeNull();
                expect(screen.findByTestId('overview-came-back:review:edited:1')).not.toBeNull();
            } finally { await screen.unmount(); }
        });

        it('says beside a finished Review that an earlier one still reads the same version, until that one ends too', async () => {
            storage.getState().applySessions([session(leadId)]);
            heldReturn();
            reviewFacts = { slow: { sourceSessionId: null }, quick: { sourceSessionId: null } };
            reviewRounds = {
                slow: [{ state: 'running', finishedAt: null, startedAt: 5, subject, reviewers: ['claude'] }],
                quick: [{ state: 'running', finishedAt: null, startedAt: 6, subject, reviewers: ['codex'] }],
            };
            const running = t('reviewWalkthrough.collection.stateRunning');
            const stillRunning = t('sessionWork.allResults.reviewed', { version: 1, outcome: `${running}\u00a0·\u00a0Claude` });
            const screen = await renderScreen(<runtime.Wrapper><Groups demanded /></runtime.Wrapper>);
            try {
                await vi.waitFor(() => expect(document(screen)).toContain(`${running}\u00a0·\u00a0Codex`));
                expect(document(screen)).not.toContain('Claude');
                const evidence = createDeferred<void>();
                reviewEvidence = evidence.promise;
                await changeReviews({ ...reviewRounds, quick: [{ state: 'completed', finishedAt: 9, startedAt: 6, subject, hasFinding: false, reviewers: ['codex'] }] });
                await vi.waitFor(() => expect(reviewReads).toContainEqual(expect.objectContaining({ reviewIds: ['quick'] })));
                // The one that ended says "Running" until its outcome is read: still one line, as for any two that run.
                expect(document(screen).split(running)).toHaveLength(2);
                await act(async () => { evidence.resolve(); await evidence.promise; });
                await vi.waitFor(() => expect(document(screen)).toContain(t('reviewWalkthrough.detail.glanceNoFindings')));
                expect(document(screen)).toContain('Codex');
                expect(document(screen)).toContain(stillRunning);
                await changeReviews({ ...reviewRounds, slow: [{ state: 'completed', finishedAt: 12, startedAt: 5, subject, toDecide: 1, reviewers: ['claude'] }] });
                await vi.waitFor(() => expect(document(screen)).toContain(t('reviewWalkthrough.detail.glanceToDecide', { count: 1 })));
                expect(document(screen)).toContain('Claude');
                expect(document(screen)).not.toContain(running);
                expect(document(screen)).not.toContain('Codex');
            } finally { await screen.unmount(); }
        });

        it.each([
            { other: 'failed', round: { state: 'failed' as const, finishedAt: 7, subject } },
            { other: 'was stopped', round: { state: 'cancelled' as const, finishedAt: 7, subject } },
            { other: 'reads another version', round: { state: 'running' as const, finishedAt: null, subject: { ...subject, bodyVersion: 7 } } },
        ])('names no running Review beside a finished one when the other $other', async ({ round }) => {
            storage.getState().applySessions([session(leadId)]);
            heldReturn();
            reviewRounds = {
                slow: [{ ...round, startedAt: 5, reviewers: ['claude'] }],
                quick: [{ state: 'completed', finishedAt: 9, startedAt: 6, subject, hasFinding: false, reviewers: ['codex'] }],
            };
            const screen = await renderScreen(<runtime.Wrapper><Groups demanded /></runtime.Wrapper>);
            try {
                await vi.waitFor(() => expect(document(screen)).toContain(t('reviewWalkthrough.detail.glanceNoFindings')));
                expect(document(screen)).not.toContain('Claude');
            } finally { await screen.unmount(); }
        });

        it.each([
            { ends: 'stopped', slow: 'cancelled' as const, says: 'reviewWalkthrough.detail.glanceNoFindings' as const, by: 'Codex' },
            { ends: 'failed', slow: 'failed' as const, says: 'reviewWalkthrough.collection.stateFailed' as const, by: 'Claude' },
            { ends: 'stopped and a third one failed', slow: 'cancelled' as const, third: 'failed' as const, says: 'reviewWalkthrough.collection.stateFailed' as const, by: 'OpenCode' },
        ])('names one outcome when an earlier Review is $ends after a later one finished', async ({ slow, third, says, by }) => {
            storage.getState().applySessions([session(leadId)]);
            heldReturn();
            reviewRounds = {
                slow: [{ state: slow, finishedAt: 12, startedAt: 5, subject, reviewers: ['claude'] }],
                quick: [{ state: 'completed', finishedAt: 9, startedAt: 6, subject, hasFinding: false, reviewers: ['codex'] }],
                ...(third && { third: [{ state: third, finishedAt: 10, startedAt: 4, subject, reviewers: ['opencode'] }] }),
            };
            const screen = await renderScreen(<runtime.Wrapper><Groups demanded /></runtime.Wrapper>);
            try {
                await vi.waitFor(() => expect(document(screen)).toContain(`${t(says)}\u00a0·\u00a0${by}`));
                for (const other of ['Claude', 'Codex', 'OpenCode']) if (other !== by) expect(document(screen)).not.toContain(other);
            } finally { await screen.unmount(); }
        });

        it.each([{ names: 'no conversation', facts: { sourceSessionId: null } }, { names: 'this conversation', facts: {} }])(
            'asks the person once under Needs you when its Review names $names', async ({ facts }) => {
                storage.getState().applySessions([session(leadId)]);
                heldReturn();
                reviewFacts = { letter: facts };
                reviewRounds = { letter: [{ state: 'completed', finishedAt: 3, subject }, { state: 'completed', finishedAt: 9, subject, toDecide: 1 }] };
                let reassured = false;
                const frame = (demanded: boolean) => <runtime.Wrapper><Groups demanded={demanded} /></runtime.Wrapper>;
                const screen = await renderScreen(frame(false));
                try {
                    await flushHookEffects();
                    expect(reviewReads).toEqual([]);
                    await screen.update(frame(true));
                    await vi.waitFor(() => {
                        reassured ||= screen.findByTestId('overview-nothing-waits') !== null;
                        expect(screen.findHostByTestId('overview-needs-you:review:letter')).not.toBeNull();
                        expect(document(screen)).toContain(t('reviewWalkthrough.detail.glanceToDecide', { count: 1 }));
                    });
                    expect(reassured).toBe(false);
                    expect(testIdsInOrder(screen, ['overview-needs-you:review:letter', documentRow])).toEqual(['overview-needs-you:review:letter', documentRow]);
                    await screen.pressByTestIdAsync('overview-needs-you:review:letter');
                    expect(router.push).toHaveBeenLastCalledWith(reviewViewRoute('letter', { serverId: runtime.serverId }));
                } finally { await screen.unmount(); }
            });

        it('claims nothing from a Review this device cannot open', async () => {
            storage.getState().applySessions([session(leadId)]);
            heldReturn();
            reviewFacts = { letter: { sourceSessionId: null, canReadEvidence: false } };
            reviewRounds = { letter: [{ state: 'completed', finishedAt: 9, subject, toDecide: 1 }] };
            const screen = await renderScreen(<runtime.Wrapper><Groups demanded /></runtime.Wrapper>);
            try {
                await vi.waitFor(() => expect(screen.findByTestId('overview-nothing-waits')).not.toBeNull());
                expect(screen.findByTestId('overview-needs-you')).toBeNull();
                expect(screen.findByTestId(`${documentRow}:review`)).toBeNull();
            } finally { await screen.unmount(); }
        });

        it('names the Run that reviews by its Review, and says nothing of what waits until its answer is here', async () => {
            storage.getState().applySessions([session(leadId)]);
            heldReturn();
            const reviewRun = (state: 'running' | 'completed') => act(async () => {
                const createdAt = Date.now();
                const message = createToolCallMessageFixture({ id: 'review-start', createdAt, tool: {
                    id: 'review-start', name: 'SubAgentRun', state, input: { runId: 'review-run', intent: 'review', backendId: 'codex' },
                    ...(state === 'completed' ? { result: { status: 'succeeded' } } : {}),
                    createdAt, startedAt: createdAt, completedAt: state === 'completed' ? createdAt : null, description: null,
                } });
                storage.setState(current => ({ sessionMessages: { ...current.sessionMessages,
                    [leadId]: createSessionMessagesFixture({ isLoaded: true, messageIdsOldestFirst: [message.id], messagesById: { [message.id]: message }, messagesVersion: state === 'running' ? 1 : 2 }) } }));
            });
            reviewFacts = { letter: { sourceSessionId: null } };
            const round = { startedAt: 8, subject, runId: 'review-run', reviewers: ['codex'] };
            reviewRounds = { letter: [{ ...round, state: 'running', finishedAt: null }] };
            await reviewRun('running');
            const screen = await renderScreen(<runtime.Wrapper><Groups demanded /></runtime.Wrapper>);
            try {
                await vi.waitFor(() => expect(screen.getTextContent(screen.findByTestId('overview-in-progress')!)).toContain('Look at letter'));
                expect(screen.getTextContent(screen.findByTestId('overview-in-progress')!)).toContain(t('runPage.intentTitles.review'));
                expect(screen.findByTestId('overview-nothing-waits')).not.toBeNull();
                await reviewRun('completed');
                await vi.waitFor(() => expect(screen.findByTestId('overview-in-progress')).toBeNull());
                expect(screen.findByTestId('overview-nothing-waits')).toBeNull();
                await changeReviews({ letter: [{ ...round, state: 'completed', finishedAt: 9, hasFinding: false }] });
                await vi.waitFor(() => expect(screen.findByTestId('overview-nothing-waits')).not.toBeNull());
            } finally { await screen.unmount(); }
        });
    });

    it('says what kind of work a Run is in words, and once', async () => {
        storage.getState().applySessions([session(leadId)]);
        const createdAt = Date.now();
        const messages = ([
            ['review', undefined, 'running'], ['delegate', 'Tidy the shelf', 'running'], ['plan', 'Map the harbour', 'failed'],
        ] as const).map(([intent, title, status]) => createToolCallMessageFixture({ id: `start-${intent}`, createdAt, tool: {
            id: `start-${intent}`, name: 'SubAgentRun', state: status === 'running' ? 'running' : 'completed',
            input: { runId: `run-${intent}`, intent, backendId: 'codex', ...(title ? { display: { title } } : {}) },
            ...(status === 'running' ? {} : { result: { status } }),
            createdAt, startedAt: createdAt, completedAt: status === 'running' ? null : createdAt, description: null,
        } }));
        storage.setState(current => ({ sessionMessages: { ...current.sessionMessages, [leadId]: createSessionMessagesFixture({ isLoaded: true,
            messageIdsOldestFirst: messages.map(({ id }) => id), messagesById: Object.fromEntries(messages.map(message => [message.id, message])), messagesVersion: 1 }) } }));
        const screen = await renderScreen(<runtime.Wrapper><Groups demanded /></runtime.Wrapper>);
        try {
            const words = (group: string) => screen.getTextContent(screen.findByTestId(group)!);
            await vi.waitFor(() => expect(words('overview-in-progress')).toContain('Tidy the shelf'));
            expect(words('overview-in-progress')).toContain(t('runPage.intentTitles.delegate'));
            expect(words('overview-in-progress')).not.toMatch(/review|delegate/u);
            expect(words('overview-in-progress').split(t('runPage.intentTitles.review'))).toHaveLength(2);
            expect(words('overview-didnt-work')).toContain(t('runPage.intentTitles.plan'));
            expect(words('overview-didnt-work')).not.toMatch(/plan/u);
        } finally { await screen.unmount(); }
    });

    it('leads to All results from a finished Review alone', async () => {
        storage.getState().applySessions([session(leadId)]);
        reviewRounds = { letter: [{ state: 'completed', finishedAt: 3 }] };
        const screen = await renderScreen(<runtime.Wrapper><Groups demanded /></runtime.Wrapper>);
        try {
            await vi.waitFor(() => expect(screen.findByTestId('overview-came-back-all')).not.toBeNull());
        } finally { await screen.unmount(); }
    });

    it('offers Retry when the Reviews could not be read and keeps what was returned', async () => {
        storage.getState().applySessions([session(leadId)]);
        heldReturn();
        reviewStatus = 403;
        reviewRounds = { letter: [{ state: 'completed', finishedAt: 3 }] };
        const screen = await renderScreen(<runtime.Wrapper><Groups demanded /></runtime.Wrapper>);
        try {
            await vi.waitFor(() => expect(screen.findByTestId('overview-came-back-failed-action')).not.toBeNull());
            expect(screen.findByTestId(`overview-came-back:${returnedId}`)).not.toBeNull();
            // An unread Review may be asking.
            expect(screen.findByTestId('overview-nothing-waits')).toBeNull();
            reviewStatus = 200;
            await screen.pressByTestIdAsync('overview-came-back-failed-action');
            await vi.waitFor(() => expect(screen.findByTestId('overview-came-back:review:letter:1')).not.toBeNull());
            expect(screen.findByTestId('overview-came-back-failed-action')).toBeNull();
            await vi.waitFor(() => expect(screen.findByTestId('overview-nothing-waits')).not.toBeNull());
        } finally { await screen.unmount(); }
    });

    it('asks what was done without asking only once the Overview is shown, and opens the chat there', async () => {
        storage.getState().applySessions([session(leadId)]);
        storage.getState().applyMessages(leadId, []);
        storage.getState().applyMessagesLoaded(leadId);
        allowedTitles = ['Delete branch release-2', 'Archive a Session'];
        const frame = (demanded: boolean) => <runtime.Wrapper><Groups demanded={demanded} /></runtime.Wrapper>;
        const screen = await renderScreen(frame(false));
        const group = 'overview-done-without-asking';
        try {
            await act(flushHookEffects);
            expect(allowedReads).toEqual([]);
            await screen.update(frame(true));
            await vi.waitFor(() => expect(screen.findHostByTestId(group)).not.toBeNull());
            expect(allowedReads).toHaveLength(1);
            expect(allowedReads[0]!.sessionIds).toEqual([leadId]);
            expect(screen.getTextContent()).toContain('Archive a Session');
            expect(screen.getTextContent()).not.toContain('session.archive');
            await screen.pressByTestIdAsync('overview-done-without-asking:allowed-1');
            expect(new URL(router.push.mock.calls.at(-1)![0], 'http://app.test').searchParams.get('jumpSeq')).toBe('at-or-before:39');
        } finally { await screen.unmount(); }
    });

    it('offers Retry when what was done without asking could not be read', async () => {
        storage.getState().applySessions([session(leadId)]);
        storage.getState().applyMessages(leadId, []);
        storage.getState().applyMessagesLoaded(leadId);
        allowedTitles = ['Delete branch release-2'];
        allowedStatus = 403;
        const screen = await renderScreen(<runtime.Wrapper><Groups demanded /></runtime.Wrapper>);
        try {
            await vi.waitFor(() => expect(screen.findByTestId('overview-done-without-asking-failed-action')).not.toBeNull());
            allowedStatus = 200;
            await screen.pressByTestIdAsync('overview-done-without-asking-failed-action');
            await vi.waitFor(() => expect(screen.findHostByTestId('overview-done-without-asking:allowed-0')).not.toBeNull());
            expect(screen.findHostByTestId('overview-done-without-asking-failed')).toBeNull();
        } finally { await screen.unmount(); }
    });

    it('opens the returned version from an Artifact shared with a Session viewer', async () => {
        storage.getState().applySessions([session(leadId, { access: createSessionAccessFixture('view') })]);
        returned = {
            id: returnedId, title: 'Shared return', isDecrypted: true, sourceServerId: runtime.serverId,
            headerVersion: 1, bodyVersion: 7, seq: 1, createdAt: 1, updatedAt: 2,
            access: 'view', ownerAccountId: 'return-owner',
            rawHeader: { kind: 'markdown', title: 'Shared return' },
            provenance: { returned: { v: 1, at: 2, bodyVersion: 4, by: { kind: 'session', id: leadId } } },
        };
        const screen = await renderScreen(<runtime.Wrapper><Groups demanded /></runtime.Wrapper>);
        try {
            await vi.waitFor(() => expect(screen.findByTestId(`overview-came-back:${returnedId}`)).not.toBeNull());
            await screen.pressByTestIdAsync(`overview-came-back:${returnedId}`);
            expect(router.push).toHaveBeenCalledWith(artifactViewRoute(returnedId, { serverId: runtime.serverId, bodyVersion: 4 }));
        } finally { await screen.unmount(); }
    });

    it('keeps held returns without a read and opens the returned version after later edits, then offers Retry on a failed inventory read', async () => {
        storage.getState().applySessions([session(leadId)]);
        heldReturn();
        const frame = (demanded: boolean, foreign = false) => <runtime.Wrapper><Groups demanded={demanded} foreign={foreign} /></runtime.Wrapper>;
        const screen = await renderScreen(frame(false));
        try {
            await flushHookEffects();
            expect(inventoryReads).toHaveLength(0);
            await screen.pressByTestIdAsync(`overview-came-back:${returnedId}`);
            expect(router.push).toHaveBeenCalledWith(artifactViewRoute(returnedId, { serverId: runtime.serverId, bodyVersion: 1 }));

            await screen.update(frame(true, true));
            await flushHookEffects();
            expect(screen.findHostByTestId('overview-came-back')).toBeNull();
            expect(inventoryReads).toHaveLength(0);

            inventoryStatus = 403;
            await screen.update(frame(true));
            await vi.waitFor(() => expect(inventoryReads).toHaveLength(1));
            await vi.waitFor(() => expect(screen.findByTestId('overview-came-back-failed-action')).not.toBeNull());
            expect(screen.getTextContent()).toContain(t('sessionWork.allResults.failedTitle'));
            expect(screen.findByTestId(`overview-came-back:${returnedId}`)).not.toBeNull();
            inventoryStatus = 200;
            await screen.pressByTestIdAsync('overview-came-back-failed-action');
            await vi.waitFor(() => {
                expect(inventoryReads).toHaveLength(2);
                expect(screen.findByTestId('overview-came-back-failed-action')).toBeNull();
            });
            expect(screen.findByTestId(`overview-came-back:${returnedId}`)).not.toBeNull();
        } finally { await screen.unmount(); }
    });

    it.each(['first read', 'refresh'] as const)('offers Retry after a failed managed-run %s without hiding the other groups', async (stage) => {
        const sessionId = `run-${stage.replace(' ', '-')}`;
        storage.getState().applySessions([session(sessionId, { manager: undefined })]);
        heldReturn(sessionId);
        runListStatus = stage === 'first read' ? 403 : 200;
        let observed: SessionWorkSources | undefined;
        const screen = await renderScreen(<runtime.Wrapper><Groups sessionId={sessionId} onSources={value => { observed = value; }} /></runtime.Wrapper>);
        try {
            if (stage === 'refresh') {
                await vi.waitFor(() => expect(observed?.managedRuns.phase).toBe('loaded'));
                await act(async () => {
                    runListStatus = 403;
                    publishHomeAccountChange(runtime.serverId, ['workflow-run:requested-run']);
                });
            }
            await vi.waitFor(() => expect(observed?.managedRuns.refreshFailed).toBe(true));
            await vi.waitFor(() => expect(screen.findByTestId('overview-runs-unavailable-action')).not.toBeNull());
            // An unread source may still hold a question, so nothing here says that none waits.
            expect(screen.getTextContent()).not.toContain(t('sessionCompanion.overview.nothingNeedsYou'));
            expect(screen.getTextContent()).toContain(t('common.unavailable'));
            expect(runListReads).toBeGreaterThan(0);
            expect(screen.findByTestId('overview-came-back')).not.toBeNull();
            const beforeRetry = runListReads;
            runListStatus = 200;
            await screen.pressByTestIdAsync('overview-runs-unavailable-action');
            await vi.waitFor(() => {
                expect(runListReads).toBeGreaterThan(beforeRetry);
                expect(observed?.managedRuns.refreshFailed).toBe(false);
                expect(screen.findByTestId('overview-runs-unavailable-action')).toBeNull();
            });
            expect(screen.findByTestId('overview-came-back')).not.toBeNull();
        } finally { await screen.unmount(); }
    });

    it('says that nothing needs the person and keeps earlier answers one press away, above the person’s Summary item', async () => {
        storage.getState().applySessions([session(leadId)]);
        const screen = await renderScreen(<runtime.Wrapper><Content presentation="full" /></runtime.Wrapper>);
        try {
            await act(async () => { controller.show(SESSION_SUMMARY_COMPANION_ITEM); });
            await vi.waitFor(() => expect(screen.findByTestId(overviewId)
                ?.findAll(node => (node.type as unknown) === 'Text')
                .flatMap(node => node.children.filter(child => typeof child === 'string')))
                .toEqual([t('sessionCompanion.overview.nothingNeedsYou'), t('inbox.work.history.open')]));
            expect(screen.findByTestId(`${overviewId}-history`)).not.toBeNull();
            expect(testIdsInOrder(screen, [overviewId, 'session-companion-content-summary']))
                .toEqual([overviewId, 'session-companion-content-summary']);
        } finally { await screen.unmount(); }
    });

    it('starts with what didn’t work instead of saying that nothing needs the person', async () => {
        const now = Date.now();
        storage.getState().applySessions([
            session(leadId), session('failed-helper', { latestTurnStatus: 'completed', latestTurnStatusObservedAt: now }),
        ]);
        let observed: SessionWorkSources | undefined;
        const screen = await renderScreen(<runtime.Wrapper><Groups demanded onSources={value => { observed = value; }} /></runtime.Wrapper>);
        const ids = ['overview-nothing-waits', 'overview-didnt-work', 'overview-history'];
        try {
            await vi.waitFor(() => expect(observed?.managedRuns.phase).toBe('loaded'));
            await act(async () => { workerUpdate('failed', 1); });
            await vi.waitFor(() => expect([...new Set(testIdsInOrder(screen, ids))]).toEqual(['overview-didnt-work', 'overview-history']));
            await act(async () => { workerUpdate('settled', 2); });
            await vi.waitFor(() => expect([...new Set(testIdsInOrder(screen, ids))]).toEqual(['overview-nothing-waits', 'overview-history']));
        } finally { await screen.unmount(); }
    });

    it('says nothing about what waits while the Session itself waits for an answer that is not read yet', async () => {
        storage.getState().applySessions([session(leadId)]);
        let observed: SessionWorkSources | undefined;
        const withStatus = (state: 'action_required' | 'ready') => <runtime.Wrapper><Groups demanded status={{ state, statusText: '', quiet: false }}
            onSources={value => { observed = value; }} /></runtime.Wrapper>;
        const screen = await renderScreen(withStatus('action_required'));
        try {
            await vi.waitFor(() => expect(observed?.managedRuns.phase).toBe('loaded'));
            expect(screen.findByTestId('overview-nothing-waits')).toBeNull();
            await screen.update(withStatus('ready'));
            await vi.waitFor(() => expect(screen.findByTestId('overview-nothing-waits')).not.toBeNull());
        } finally { await screen.unmount(); }
    });

    it('moves the lead ask and approvals above its items and lists agents once, while retaining the rail cues', async () => {
        const lead = session(leadId);
        const now = Date.now();
        storage.getState().applySessions([{ ...lead,
            agentState: { requests: { ownAsk: { tool: 'Bash', arguments: { command: 'pwd' }, createdAt: now } } },
            metadata: { ...lead.metadata!, [SESSION_AGENT_ACTIVITY_HEADLINE_METADATA_KEY]: SessionAgentActivityHeadlineV1Schema.parse({
                v: 1, backendId: 'claude', updatedAt: now, activeEntries: [
                    { entryId: 'subagent:agent-run', kind: 'subagent', title: 'Investigate receipt',
                        status: 'running', updatedAt: now },
                ],
            }) },
        }]);
        const approval = ApprovalRequestV2Schema.parse({
            v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'agent', sessionId: leadId },
            requestedSurface: 'agent', actionId: 'session.capabilities.set',
            actionArgs: { sessionId: leadId, kind: 'skill', id: 'skill-1', state: 'on' }, summary: 'Change capabilities',
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'host' },
                sessionId: leadId, serverId: runtime.serverId, actionId: 'session.capabilities.set', requestId: 'request' },
        });
        storage.getState().applyArtifacts([{ id: returnedId, isDecrypted: true,
            header: buildApprovalRequestArtifactHeaderV1(approval), sourceServerId: runtime.serverId,
            sessions: [leadId], body: JSON.stringify(approval),
            title: approval.summary, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }]);

        const frame = (presentation: 'full' | 'rail') => <runtime.Wrapper><Content presentation={presentation} /></runtime.Wrapper>;
        const screen = await renderScreen(frame('full'));
        try {
            await act(async () => { controller.show(SESSION_SUMMARY_COMPANION_ITEM); });
            await act(async () => { controller.addItem({ kind: 'builtin', id: 'running' }); });
            expect(screen.findByTestId(`${overviewId}-ask`)).not.toBeNull();
            await vi.waitFor(() => expect(screen.findHostByTestId(`${overviewId}-row-approvals`)).not.toBeNull());
            expect(screen.findByTestId('session-companion-content-summary-ask')).toBeNull();
            expect(screen.findByTestId('session-companion-content-summary-status')).toBeNull();
            expect(screen.findByTestId('session-companion-content-summary-row-approvals')).toBeNull();
            expect(screen.getTextContent()).toContain('Investigate receipt');
            expect(screen.findByTestId(runningId)).toBeNull();
            await screen.update(frame('rail'));
            expect(screen.findByTestId(overviewId)).toBeNull();
            expect(screen.findByTestId('session-companion-content-summary-ask')).not.toBeNull();
            expect(screen.findByTestId('session-companion-content-summary-status')).not.toBeNull();
            expect(screen.findByTestId('session-companion-content-summary-row-approvals')).not.toBeNull();
            expect(screen.findByTestId(runningId)).not.toBeNull();
        } finally { await screen.unmount(); }
    });
});
