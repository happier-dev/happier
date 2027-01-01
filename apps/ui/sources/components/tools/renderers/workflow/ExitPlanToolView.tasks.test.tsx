import type { TranscriptMessageLookupResult } from '@happier-dev/session-core/transcript';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ACCOUNT_STORED_CONTENT_SESSION_TURN_WAITING_PROTOCOL_VERSION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import * as React from 'react';
import { z } from 'zod';
import { buildAskMeApprovalProfileIdV1 } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { AgentStateSchema } from '@happier-dev/session-core';
import type { Message } from '@happier-dev/session-core/messages';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { Text } from 'react-native';
import { act } from 'react-test-renderer';
import { describe, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearPendingNavigationState, usePendingNavigationLanding } from '@/activity/source/pendingNavigationRuntime';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import type { SessionTranscriptActions } from '@/components/sessions/transcript/source/types';
import { InternalTaskListOutputSchema, InternalTaskReadOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { executeInternalTaskAction } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { PENDING_INPUT_PROTOCOL_VERSION_V5 } from '@happier-dev/protocol/clientCompatibility/primitives';
import { createServerRequestForExplicitServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { createTodoAccountKvTransport } from '@/sync/domains/todos/todoAccountKvTransport';
import { installSessionActionFixture, installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { refuseSessionMachineNotSharedV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { isSessionOpenRequestV1 } from '@happier-dev/protocol/sessions/pending/sessionOpenRequestV1';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { createSessionPendingHttpBoundary } from '@/dev/testkit/harness/sessionPendingHttpBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { recordMachineRequestFailed } from '@/sync/domains/machines/reachability/machineReachability';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { applyAcpSessionModeIntentSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { readAcpSessionModeIntentFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import type { SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import type { PlanOutputTaskV1 } from '@happier-dev/protocol/messages/structured/planOutputV1';
import { buildWorkBoardItemKeyV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { TaskResourceSelectionV1Schema } from '@happier-dev/protocol/todos/taskResourceV1';
import { createTodoItemV1, TodoItemV1StoredSchema } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { PresentedSessionTaskItemsContext, type PresentedSessionTaskItems } from '@/components/sessions/work/sessionWorkTaskItems';
import { deriveTranscriptInteractionFromSession } from '@/utils/sessions/deriveTranscriptInteraction';
import { collectHostText, createDeferred, createPendingMessageFixture, createSessionFixture, createSessionListRenderableSessionFixture, createTestSessionTranscriptSource, makeToolCall, makeToolViewProps, renderScreen, renderWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import type { KvItem } from '@/sync/api/account/apiKv';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/utils/web/radixCjs', async () =>
    (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: key => key }));
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({ splitStreamingRevealTextParts: () => [] }));
// Vitest substitutes Metro's lazy loader. The mounted Action and Task writer run normally.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
    return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});

vi.mock('@/components/ui/popover/Popover', async importOriginal => {
    const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
    return createInlinePopoverModuleMock(importOriginal);
});

let offerFixtureSequence = 0;
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
/** What the Session's process answers about the planning Run. Without it the App has no live connection to a Home. */
let runAnswer: unknown;
function installPlanRunSocketBoundary() {
    installDisconnectedServerSocketBoundary(socket => {
        if (runAnswer === undefined) return;
        configureConnectedServerSocketBoundary(socket);
        socket.timeout = vi.fn<typeof socket.timeout>(() => socket);
        socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event, payload: unknown) =>
            event === SOCKET_RPC_EVENTS.CALL && payload && typeof payload === 'object'
                && 'method' in payload && typeof payload.method === 'string' && payload.method.endsWith(':execution.run.get')
                ? { ok: true, result: runAnswer } : { v: 1, ok: true, admittedSessionIds: [] });
    });
}
installPlanRunSocketBoundary();
const { renderExecutionRunStructuredMeta } = await import('@/components/sessions/runs/renderExecutionRunStructuredMeta');
const { ToolTimelineRow } = await import('@/components/tools/shell/views/ToolTimelineRow');
const { resolvePermissionToolCallLocations } = await import('@/utils/sessions/permissions/resolvePermissionToolCallLocations');
const { SessionPlanOfferMessageCard } = await import('@/components/sessions/plans/messages/SessionPlanOfferMessageCard');
const { ExitPlanToolView } = await import('./ExitPlanToolView');
const { renderToolPermissionFooter } = await import('@/components/tools/shell/permissions/renderToolPermissionFooter');
const { changedPlanAnswer } = await import('@/components/sessions/plans/offeredPlanAnswer');
const { prepareUserTextMessageBody, readableMessageText } = await import('@/components/sessions/transcript/userMessageDisplayText');
const { HappyError } = await import('@/utils/errors/errors');
const { PermissionPromptCard } = await import('@/components/tools/shell/permissions/PermissionPromptCard');
// The card loads its body on demand; load it here so the first render already draws the plan.
await import('@/components/tools/shell/views/ToolInlineBody');
const { ModalProvider } = await import('@/modal/ModalProvider');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
const { storage } = await import('@/sync/domains/state/storage');

const { projectAdmittedSessionAccess } = await import('@/sync/engine/sessions/normalizeSessionAccessProjection');
const { projectLegacySessionAccessCapabilitiesV1 } = await import('@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1');

const planTestIssue = { source: { pluginId: 'happier.linear', localId: 'issues' },
    kindId: 'issue', collisionScope: 'workspace', entryId: 'issue-repair' };

const tasks = [
    { id: 'prepare', title: 'Prepare the project' },
    { id: 'verify', title: 'Verify the result', blockedBy: ['prepare'], baseFromTaskId: 'prepare' },
];

// Captured from AgentStateRequestStore using the CLI's createMutableApiSessionClientFixture.
// The captured inputs to the App are the store's owner snapshot and its committed transcript rows.
const coldApproval = {
    owner: {
        requests: {},
        completedRequests: {
            "native-plan-request": {
                tool: "ExitPlanMode",
                kind: "permission",
                arguments: {
                    plan: "Prepare the project, then verify the result.",
                    checks: [
                        { name: "Review complete", measure: "All checks green" },
                    ],
                    tasks: [
                        { id: "prepare", title: "Prepare the project" },
                        {
                            id: "verify",
                            title: "Verify the result",
                            blockedBy: ["prepare"],
                            baseFromTaskId: "prepare",
                        },
                    ],
                },
                createdAt: 1,
                source: "native_tool_approval",
                nativeChoices: {
                    requirementId: "plan-offer",
                    source: "native-test",
                    choices: [
                        {
                            id: "approve",
                            label: "Approve",
                            decision: "approved",
                            scope: "once",
                            response: { approved: true },
                        },
                    ],
                },
                turnId: "original-turn",
                completedAt: 1798664427527,
                status: "approved",
                decision: "approved",
                permissionDecisionActorV1: { kind: "accountUser", accountId: "owner", relationship: "owner" },
                nativeChoice: { requirementId: "plan-offer", choiceId: "approve" },
            },
        },
    },
    transcript: [
        {
            localId: "permission-request:native-plan-request:1:pending",
            createdAt: 1,
            raw: {
                role: "agent",
                content: {
                    type: "acp",
                    agentId: "happier",
                    data: {
                        type: "tool-call",
                        callId: "native-plan-request",
                        id: "permission-request:native-plan-request:1:pending",
                        name: "ExitPlanMode",
                        input: {
                            plan: "Prepare the project, then verify the result.",
                            checks: [
                                { name: "Review complete", measure: "All checks green" },
                            ],
                            tasks: [
                                { id: "prepare", title: "Prepare the project" },
                                {
                                    id: "verify",
                                    title: "Verify the result",
                                    blockedBy: ["prepare"],
                                    baseFromTaskId: "prepare",
                                },
                            ],
                        },
                        permission: {
                            id: "native-plan-request",
                            status: "pending",
                            source: "native_tool_approval",
                            turnId: "original-turn",
                            nativeChoices: {
                                requirementId: "plan-offer",
                                source: "native-test",
                                choices: [
                                    {
                                        id: "approve",
                                        label: "Approve",
                                        decision: "approved",
                                        scope: "once",
                                        response: { approved: true },
                                    },
                                ],
                            },
                        },
                    },
                },
            },
        },
        {
            localId: "permission-request:native-plan-request:1:settled",
            createdAt: 1798664427527,
            raw: {
                role: "agent",
                content: {
                    type: "acp",
                    agentId: "happier",
                    data: {
                        type: "tool-call",
                        callId: "native-plan-request",
                        id: "permission-request:native-plan-request:1:settled",
                        name: "ExitPlanMode",
                        input: {},
                        permission: {
                            id: "native-plan-request",
                            status: "approved",
                            nativeChoices: {
                                requirementId: "plan-offer",
                                source: "native-test",
                                choices: [
                                    {
                                        id: "approve",
                                        label: "Approve",
                                        decision: "approved",
                                        scope: "once",
                                        response: { approved: true },
                                    },
                                ],
                            },
                            nativeChoice: { requirementId: "plan-offer", choiceId: "approve" },
                            decision: "approved",
                        },
                    },
                },
            },
        },
    ],
};
const coldOwnerAgentState = AgentStateSchema.parse(coldApproval.owner);

beforeEach(async () => {
    // An offer replaces the default Socket.IO responder. Each case starts with the Run fixture.
    installPlanRunSocketBoundary();
    await homes.reset();
    await loadSyncSingletonForTests();
});
afterEach(async () => { await standardCleanup(); await homes.reset(); clearPendingNavigationState(); runAnswer = undefined; });

function readPlainInputText(content: unknown): string {
    return z.object({ t: z.literal('plain'), v: z.object({ content: z.object({ type: z.literal('text'), text: z.string() }) }) })
        .parse(content).v.content.text;
}

async function renderPlan(options: { sessionId?: string; graph?: unknown; retainedTaskRows?: readonly KvItem[]; offer?: boolean; realOfferSource?: boolean; continuingOffer?: boolean; sharedOffer?: boolean; startedOffer?: boolean; sameHome?: boolean; refuseGiftForTitle?: string; looseIssueTasks?: boolean; offerReply?: 'stale-without-status' | 'started-elsewhere' | 'lost' | 'lost-before-answer' | 'check-unreached'; hostFacts?: Readonly<Record<string, unknown>>; receiveReferences?: boolean; runTasks?: PlanOutputTaskV1[]; stopped?: boolean; offerWake?: 'stopped' | 'idle' | 'running' | 'refused' | 'offline' | 'guest'; reportQueuedRunInput?: boolean; incomplete?: boolean; offered?: boolean; revisesPlanRequestId?: string; colleague?: boolean; reader?: boolean; publicLink?: boolean; prompt?: boolean; refused?: boolean; milestones?: readonly unknown[]; watchOut?: readonly string[] } = {}) {
    let offerStatus: 'continuing' | 'waiting' | 'started' | 'changed' | 'declined' | 'replaced' = options.startedOffer ? 'started' : options.continuingOffer ? 'continuing' : 'waiting';
    let responseId: string | undefined;
    let runtimeRunning = !options.offerWake || options.offerWake === 'running';
    let refuseWake = options.offerWake === 'refused';
    const wakeRequests: unknown[] = [];
    let beforeOfferReply: ((request: SocketRpcRequestPayload) => void | Promise<void>) | undefined;
    let lost = false;
    let returnedStale = false;
    let respondAtSource: ((request: SocketRpcRequestPayload) => Promise<unknown>) | undefined;
    const replies = options.offer ? installSessionActionRpcBoundary(async request => {
        const { method, params } = request;
        if (!method.endsWith(':session.planOffer.respond.v1')) throw new Error(`Unexpected RPC ${method}`);
        expect(params).toHaveProperty('offerId');
        if (!runtimeRunning) return { ok: false, errorCode: 'action_outcome_unknown' };
        await beforeOfferReply?.(request);
        const answer = params as { decision: string; responseId?: string };
        if (answer.decision === 'check_start' && options.offerReply === 'check-unreached' && !lost) {
            lost = true;
            return { ok: false, errorCode: 'action_outcome_unknown' };
        }
        if (respondAtSource) {
            if (answer.decision === 'start' && options.offerReply === 'lost-before-answer' && !lost) {
                lost = true;
                return { ok: false, errorCode: 'action_outcome_unknown' };
            }
            const result = await respondAtSource(request);
            if (answer.decision === 'start' && options.offerReply === 'lost' && !lost) {
                lost = true;
                return { ok: false, errorCode: 'action_outcome_unknown' };
            }
            return result;
        }
        if (offerStatus === 'replaced' || options.offerReply === 'started-elsewhere') {
            return { ok: false, errorCode: 'plan_offer_stale', details: { status: offerStatus === 'replaced' ? offerStatus : 'started' } };
        }
        const { decision } = answer;
        if (decision === 'check_start') return { ok: true };
        if ((options.offerReply === 'lost-before-answer' || options.offerReply === 'stale-without-status') && !lost) {
            lost = true;
            return { ok: false, errorCode: 'action_outcome_unknown' };
        }
        if (options.offerReply === 'stale-without-status' && !returnedStale) {
            returnedStale = true;
            return { ok: false, errorCode: 'plan_offer_stale' };
        }
        responseId = answer.responseId;
        if (decision === 'wait') offerStatus = 'waiting';
        else if (decision === 'start') offerStatus = 'started';
        else if (decision === 'change') offerStatus = 'changed';
        else if (decision === 'decline') offerStatus = 'declined';
        else throw new Error(`Unexpected decision ${decision}`);
        if (options.offerReply === 'lost' && !lost) {
            lost = true;
            return { ok: false, errorCode: 'action_outcome_unknown' };
        }
        return { ok: true };
    }) : [];
    const runPlan = options.runTasks ? { runRef: { runId: 'planning-run', callId: 'plan-call', backendId: 'codex' },
        generatedAtMs: 1, summary: 'Prepare the project, then verify the result.', sections: [], tasks: options.runTasks } : null;
    if (runPlan) runAnswer = {
        run: { runId: 'planning-run', callId: 'plan-call', sidechainId: 'plan-call', intent: 'plan',
            backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only', retentionPolicy: 'resumable',
            runClass: 'bounded', ioMode: 'request_response', status: 'succeeded', startedAtMs: 0, finishedAtMs: 1 },
        structuredMeta: { kind: 'plan_output.v1', payload: runPlan },
    };
    const serverUrl = options.offer ? `https://session-plan-offer-${++offerFixtureSequence}.test` : 'https://native-plan-tasks.test';
    const serverIdentityId = 'srv_native_plan_tasks';
    const acrossHomes = Boolean(options.runTasks || options.receiveReferences);
    const accountId = options.sharedOffer ? 'editor' : 'owner';
    const serverId = await homes.addHome({ name: 'Plan Tasks', serverUrl, accountId, currentAccount: true,
        ...(acrossHomes ? { serverIdentityId, active: options.sameHome ?? false } : {}) });
    if (acrossHomes) {
        const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } });
        features.capabilities.session.pendingInput = { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V5 };
        homes.answer(serverId, '/v1/features', { body: features });
        homes.answer(serverId, '/v1/features/authenticated', { body: features });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    }
    const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
    if (!credentials) throw new Error('Home credentials unavailable');
    if (acrossHomes && !options.sameHome) {
        const focusedUrl = 'https://other-plan-home.test';
        const focusedId = await homes.addHome({ name: 'Focused Home', serverUrl: focusedUrl,
            serverIdentityId: 'srv_other_plan_home', accountId: 'other-owner', currentAccount: true });
        const focused = await TokenStorage.getCredentialsForServerUrl(focusedUrl, { serverId: focusedId });
        if (!focused) throw new Error('Focused Home credentials unavailable');
        await restoreConnectionToActiveServer(focused);
    } else {
        await restoreConnectionToActiveServer(credentials);
    }
    const rows = new Map(options.retainedTaskRows?.map(row => [row.key, row]));
    if (options.looseIssueTasks) {
        for (const id of ['loose-one', 'loose-two']) {
            const key = `todo.${id}`;
            const task = createTodoItemV1({ id, title: id, about: planTestIssue }, 0);
            rows.set(key, { key, version: 3, value: Buffer.from(JSON.stringify({ t: 'plain', v: task })).toString('base64') });
        }
    }
    const kv = createAccountKvHttpFixture({ rows });
    let beforeTaskSaveReply: (() => Promise<void>) | undefined;
    let beforeKvReply: (() => Promise<void>) | undefined;
    const answerKv = async (_input: unknown, { url, init }: { url: string; init?: RequestInit }) => {
        const response = await kv.handleFetch(url, init);
        if (!response) throw new Error('Expected KV route');
        for (const key of rows.keys()) {
            if (key === 'todo.index') continue;
            const path = `/v1/tasks/owner/${encodeURIComponent(key.slice('todo.'.length))}`;
            homes.answer(serverId, `GET ${path}`, { status: 404,
                body: { statusCode: 404, error: 'Not Found', message: `Route GET:${path} not found` } });
        }
        if (init?.method === 'POST') {
            const path = new URL(url).pathname;
            if (path === '/v1/kv/bulk') await beforeTaskSaveReply?.();
            if (path === '/v1/kv') await beforeKvReply?.();
        }
        return { status: response.status, body: await response.json() };
    };
    const allowTaskBatches = () => homes.answer(serverId, 'POST /v1/kv/bulk', { select: answerKv });
    if (options.refused) homes.answer(serverId, 'POST /v1/kv/bulk', { status: 503, body: { error: 'unavailable' } });
    else allowTaskBatches();
    homes.answer(serverId, 'GET /v1/kv', { select: answerKv });
    if (options.retainedTaskRows) {
        homes.answer(serverId, 'GET /v1/tasks', { select: (_input, { url }) => {
            const encoded = new URL(url).searchParams.get('selection');
            const selection = encoded === null ? undefined : TaskResourceSelectionV1Schema.parse(JSON.parse(encoded));
            const addresses = selection?.tasks ?? [...rows.keys()].filter(key => key !== 'todo.index')
                .map(key => ({ ownerAccountId: accountId, taskId: key.slice('todo.'.length) }));
            return { body: { ...(selection ? { selectionApplied: true } : {}), tasks: addresses.flatMap(address => {
                const row = rows.get(`todo.${address.taskId}`);
                return address.ownerAccountId !== accountId || !row?.value ? [] : [{
                    ...address, version: row.version, access: 'owner', encryptionMode: 'plain', encryptedDataKey: null,
                    content: JSON.parse(Buffer.from(row.value, 'base64').toString('utf8')),
                }];
            }) } };
        } });
    } else {
        homes.answer(serverId, 'GET /v1/tasks', { status: 404,
            body: { statusCode: 404, error: 'Not Found', message: 'Route GET:/v1/tasks not found' } });
    }
    const giftTitle = options.refuseGiftForTitle;
    let refuseTaskWrites = false;
    let refusedTake = false;
    let refuseTake = false;
    homes.answer(serverId, 'POST /v1/kv', {
        select: (body, request) => {
            if (refuseTake) {
                const { mutations } = z.object({
                    mutations: z.array(z.object({ key: z.string(), value: z.string().nullable() })),
                }).parse(body);
                if (mutations.some(({ key, value }) => key !== 'todo.index' && value !== null
                    && TodoItemV1StoredSchema.parse(JSON.parse(Buffer.from(value, 'base64').toString('utf8')).v).attemptBinding)) {
                    refuseTake = false;
                    refusedTake = true;
                    return { status: 503, body: { error: 'unavailable' } };
                }
            }
            const refusedGift = giftTitle && z.object({
                mutations: z.array(z.object({ key: z.string(), value: z.string().nullable() })),
            }).parse(body).mutations.some(({ key, value }) => {
                if (key === 'todo.index' || value === null || !rows.has(key)) return false;
                const todo = TodoItemV1StoredSchema.parse(JSON.parse(Buffer.from(value, 'base64').toString('utf8')).v);
                return todo.title === giftTitle && todo.owner === accountId && !todo.attemptBinding;
            });
            return refuseTaskWrites || refusedGift
                ? { status: 503, body: { error: 'unavailable' } }
                : answerKv(body, request);
        },
    });
    const readTasks = () => [...rows.values()].filter(row => row.key !== 'todo.index').map(row => ({
        ...TodoItemV1StoredSchema.parse(JSON.parse(Buffer.from(row.value, 'base64').toString('utf8')).v), version: row.version,
    }));

    const respondToPermission = vi.fn<SessionTranscriptActions['respondToPermission']>(async () => {});
    const input = { plan: 'Prepare the project, then verify the result.', checks: [{ name: 'Review complete', measure: 'All checks green' }], ...(options.graph === undefined ? {} : { tasks: options.graph }), ...(options.milestones ? { milestones: options.milestones } : {}), ...(options.watchOut ? { watchOut: options.watchOut } : {}), ...options.hostFacts };
    const request = { tool: 'ExitPlanMode', arguments: input, createdAt: 1, turnId: 'original-turn',
        ...(options.revisesPlanRequestId ? { revisesPlanRequestId: options.revisesPlanRequestId } : {}),
        ...(options.offered ? { kind: 'permission' as const, nativeChoices: { requirementId: 'plan-offer', source: 'native-test', choices: [
            { id: 'approve-session', label: 'Approve for session', decision: 'approved_for_session' as const, scope: 'session' as const, response: { approved: true as const } },
            { id: 'approve', label: 'Approve', decision: 'approved' as const, scope: 'once' as const, response: { approved: true as const } },
            { id: 'stop', label: 'Stop', decision: 'abort' as const, scope: 'once' as const, response: { approved: false as const } },
            { id: 'deny', label: 'Keep planning', decision: 'denied' as const, scope: 'once' as const, allowsFeedback: true, response: { approved: false as const } },
        ] } } : {}),
    };
    const tool = makeToolCall({ name: 'ExitPlanMode', state: 'running', input,
        id: 'native-tool-call', createdAt: 2, startedAt: 2, completedAt: null, permission: { id: 'native-plan-request', status: 'pending', turnId: request.turnId,
            ...(options.colleague ? { requestCreatedAt: request.createdAt, kind: request.kind, nativeChoices: request.nativeChoices } : {}) } });
    function permissionRow(transcript: ReturnType<typeof createReducer>, requestId: string, createdAt: number, turnId: string, input: unknown,
        status: 'pending' | 'denied' | 'approved', revisesPlanRequestId?: string) {
        const localId = `permission-request:${requestId}:${createdAt}:${status === 'pending' ? 'pending' : 'settled'}`;
        const row = normalizeRawMessage(localId, localId, status === 'pending' ? createdAt + 1 : createdAt + 2, {
            role: 'agent', content: { type: 'acp', agentId: 'happier', data: {
                type: 'tool-call', callId: requestId, id: localId, name: 'ExitPlanMode', input,
                permission: { id: requestId, status, ...(status === 'pending' ? { turnId, nativeChoices: request.nativeChoices } : {}),
                    ...(revisesPlanRequestId ? { revisesPlanRequestId } : {}) },
            } },
        });
        if (!row) throw new Error('Stored permission row did not normalize');
        const projected = reducer(transcript, [row]).messages.find(message =>
            message.kind === 'tool-call' && message.tool.permission?.id === requestId);
        if (!projected || projected.kind !== 'tool-call') throw new Error('Stored permission row did not project');
        return projected;
    }
    const row = options.colleague ? permissionRow(createReducer(), 'native-plan-request', 1, 'original-turn', input, 'pending')
        : { kind: 'tool-call' as const, id: 'native-tool-row', localId: null, createdAt: tool.createdAt, tool, children: [] };
    const ownerAgentState = { requests: { 'native-plan-request': request } };
    let agentState: typeof ownerAgentState | null = ownerAgentState;
    if (options.colleague) {
        const { projectSessionMetadataForRecipient } = await import('../../../../../../server/sources/app/session/metadata/sessionMetadataRecipientProjection');
        const shared = projectSessionMetadataForRecipient({
            session: { accountId: 'session-owner', encryptionMode: 'e2ee', metadata: 'shared',
                metadataLayoutVersion: 1, metadataVersion: 1, agentState: JSON.stringify(ownerAgentState), agentStateVersion: 1,
                ownerMetadata: { t: 'encrypted', c: 'oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==' } },
            recipient: { type: 'shared', accountId: 'owner', ownerAccountMode: 'e2ee' },
        });
        if (shared.agentState !== null) throw new Error('Home exposed the private request ledger');
        agentState = shared.agentState;
    }
    const session = createSessionFixture({ id: options.sessionId ?? 'lead-session', serverId, active: !options.stopped && runtimeRunning,
        ...(options.colleague || options.sharedOffer ? { accessLevel: options.reader ? 'view' as const : 'edit' as const, canApprovePermissions: !options.reader && !options.sharedOffer } : {}) });
    const navigate = vi.fn();
    const source = createTestSessionTranscriptSource({
        serverId, sessionId: session.id,
        interaction: options.publicLink ? undefined : deriveTranscriptInteractionFromSession(session),
        agentState, messages: options.colleague ? [row] : [],
        navigate,
        actions: options.publicLink ? null : { respondToPermission, answerUserAction: async () => {}, abort: async () => {}, submitMessage: async () => {} },
    });
    storage.getState().applySessions([{ ...session, metadata: { ...session.metadata!, summary: { text: 'Move the project', updatedAt: 1 } } }]);
    if (options.startedOffer) source.update({ messages: [], reducerState: null, metadata: null, agentState: null, historyState: { isLoaded: false, hasOlder: false, isLoadingOlder: false } });
    const pending = createSessionPendingHttpBoundary(source.sessionId);
    let refuseReferences: false | 'forbidden' | 'conflict' = false;
    let arrivedReference: {
        localId: string; content: unknown; turnStartWitnessId?: string; notDelivered?: { reason: 'abort' };
    } | undefined;
    const pendingPath = `/v2/sessions/${source.sessionId}/pending`;
    let beforeRunDelivery: (() => Promise<void | { status: number; body: unknown }>) | undefined;
    if (acrossHomes || options.incomplete) {
        const level = options.sharedOffer || options.colleague ? 'edit' : 'owner';
        const access = projectAdmittedSessionAccess({ v: 1, level, sources: [],
            capabilities: projectLegacySessionAccessCapabilitiesV1({ level }) });
        const exact = installSessionActionFixture({ homes, storage, serverId, session: {
            ...session, ...(options.offer ? { access } : {}),
            metadata: acrossHomes ? {
                ...session.metadata!, machineId: 'planning-machine',
                ...(options.offerWake === 'idle' ? {
                    sessionGuardStateV1: { v: 1 as const, kind: 'stopped' as const, at: 1, rule: 'idle_sessions' as const, idleMs: 900_000 },
                } : {}),
                ...(options.stopped ? { flavor: 'claude', claudeSessionId: 'lead-native-session' } : {}),
            } : session.metadata,
            agentState: { requests: { 'native-plan-request': request } }, pendingVersion: 2,
        } });
        if (options.incomplete) {
            storage.setState(state => ({
                sessions: { ...state.sessions, [session.id]: { ...exact, access: null } },
                sessionListRowsByServerId: { ...state.sessionListRowsByServerId,
                    [serverId]: { ...state.sessionListRowsByServerId[serverId], [session.id]: { ...exact, access: null } } },
            }));
        }
    }
    if (acrossHomes) {
        await import('fake-indexeddb/auto');
        await (await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage')).prepareSessionDraftPersistenceStorage();
        storage.setState(state => ({ settings: {
            ...state.settings, sessionMessageSendMode: 'server_pending',
            sessionInactiveResumePolicy: options.stopped ? 'online_only' : 'manual',
        } }));
        if (options.stopped) homes.answer(serverId, 'GET /v2/account/settings', {
            body: { content: { t: 'plain', v: { sessionInactiveResumePolicy: 'online_only' } }, version: 1 },
        });
        const machine = createMachineFixture({
            id: 'planning-machine', storageMode: 'plain',
            ...(options.stopped || (options.offerWake && options.offerWake !== 'running')
                ? { active: options.offerWake !== 'offline', activeAt: Date.now(), presenceProtocolVersion: 1,
                    ...(options.offerWake ? { managedInputRuntime: { state: 'starting' as const, nativeReady: false, wakeState: null } } : {}) }
                : { active: false, managedInputRuntime: { state: 'starting', nativeReady: false, wakeState: null } }),
        });
        const machineRow = createPlainMachineRowFixture({ id: machine.id, accountId, machine });
        if (options.stopped || (options.offerWake && options.offerWake !== 'running')) {
            await publishMachineInventoryForTest({ serverId, accountId }, [machine]);
        } else {
            storage.setState({ machines: { [machine.id]: machine }, machineListByServerId: { [serverId]: [machine] } });
        }
        if (options.offerWake === 'offline') recordMachineRequestFailed({ serverId, accountId, machineId: machine.id });
        homes.answer(serverId, '/v1/machines', { body: [machineRow] });
        homes.answer(serverId, `/v1/machines/${machine.id}`, { body: { machine: machineRow } });
        const readPending = { select: () => {
            const rows = options.reportQueuedRunInput ? [...pending.enqueued.values()].map((row, position) => ({
                ...row, id: row.localId, status: 'queued', position, createdAt: 1, updatedAt: 1,
            })) : [];
            return { body: { pending: rows, discarded: [], pendingVersion: 2 + rows.length, pendingCount: rows.length } };
        } };
        for (const suffix of ['', '?includeDiscarded=1', '?includeDiscarded=1&includeNativeAnswers=1',
            '?includeDiscarded=1&includeNativeAnswers=1&reconcileAdmittedStart=1']) {
            homes.answer(serverId, `GET ${pendingPath}${suffix}`, readPending);
        }
        const retryLocalIds = ['plan-native-start:native-plan-request', 'plan-offer-start:published-offer'];
        for (const localId of retryLocalIds) {
            homes.answer(serverId, `GET /v2/sessions/${source.sessionId}/messages/by-local-id/${encodeURIComponent(localId)}`,
                { select: () => arrivedReference?.localId === localId
                    ? { body: { message: { ...arrivedReference, id: 'adoption-message', seq: 2, createdAt: 3 } } }
                    : { status: 404, body: { error: 'not-found' } } });
        }
        homes.answer(serverId, `POST ${pendingPath}`, { select: async (body, request) => {
            const value = z.object({ content: z.object({ v: z.unknown() }).optional() }).parse(body).content?.v;
            if (options.offerWake && isSessionOpenRequestV1(value)) {
                wakeRequests.push(body);
                return refuseWake
                    ? { status: 409, body: { code: 'held_by_person' } }
                    : { body: { pending: { localId: Reflect.get(body as object, 'localId') } } };
            }
            if (refuseReferences === 'forbidden') return { status: 403, body: { error: 'forbidden' } };
            if (refuseReferences === 'conflict') return { status: 400, body: { error: 'Invalid parameters', code: 'session_input_idempotency_conflict' } };
            const refusal = await beforeRunDelivery?.();
            if (refusal) return refusal;
            const response = pending.handle(request.url, request.init);
            if (!response) throw new Error('Expected plan adoption at the Pending endpoint');
            return { status: response.status, body: await response.json() };
        } });
    }
    function Landing() {
        const landing = usePendingNavigationLanding({ serverId, sessionId: source.sessionId });
        return <Text>{landing?.requestId}</Text>;
    }
    function SharedPlanPrompt() {
        const pending = source.usePendingPermissionRequest?.('native-plan-request');
        if (!pending) return null;
        const location = resolvePermissionToolCallLocations({ permissionIds: [pending.id],
            messageIdsOldestFirst: [row.id], messagesById: { [row.id]: row } }).get(pending.id) ?? null;
        return <PermissionPromptCard sessionId={source.sessionId} location={location} metadata={null} canApprovePermissions
            request={pending} />;
    }
    const projectedOffer = () => ({
        offerId: 'published-offer', mode: offerStatus === 'continuing' ? 'continue' as const : 'wait' as const,
        held: offerStatus !== 'continuing', status: offerStatus, ...(responseId ? { responseId } : {}),
        ...(options.continuingOffer ? { begunParts: [{ taskId: tasks[0]!.id, title: 'Prepared the workspace' }] } : {}),
        plan: {
            summary: input.plan, sections: [{ title: 'Details', items: [], retained: 'source field' }], checks: input.checks,
            tasks: options.graph as typeof tasks, risks: options.watchOut ? [...options.watchOut] : undefined,
            milestones: options.milestones as { title: string; details?: string }[] | undefined, recommendedBackendId: 'claude',
        },
    });
    const endedOfferWaits: string[] = [];
    let publishRevisedOffer: (() => Promise<unknown>) | undefined;
    const computer = options.realOfferSource ? await (async () => {
        const { BasePermissionHandler } = await import('../../../../../../cli/src/agent/permissions/BasePermissionHandler');
        const { RpcHandlerManager } = await import('../../../../../../cli/src/api/rpc/RpcHandlerManager');
        const { createMutableApiSessionClientFixture } = await import('../../../../../../cli/src/testkit/backends/sessionFixtures');
        class PlanOfferHandler extends BasePermissionHandler {
            protected getLogPrefix() { return '[plan offer card]'; }
        }
        const rpc = new RpcHandlerManager({ scopePrefix: source.sessionId, scopeKind: 'session', encryptionMode: 'plain', logger: () => {} });
        const journal = new Map<string, TranscriptMessageLookupResult>();
        const features = createRootLayoutFeaturesResponse();
        features.capabilities.accountStoredContentCompatibility = {
            v: 1,
            minimumProtocolVersion: ACCOUNT_STORED_CONTENT_SESSION_TURN_WAITING_PROTOCOL_VERSION,
            currentProtocolVersion: ACCOUNT_STORED_CONTENT_SESSION_TURN_WAITING_PROTOCOL_VERSION,
            declarationTransport: 'http-header-and-socket-auth-v1',
        };
        const client = createMutableApiSessionClientFixture({
            sessionId: source.sessionId,
            metadata: options.continuingOffer ? {} : applyAcpSessionModeIntentSessionMetadata({}, { v: 1, modeId: 'plan', updatedAt: 1 }),
            agentState: {
                waitingSessionPlanOfferV1: {
                    offer: projectedOffer(), createdAt: 1,
                    ...(!options.continuingOffer ? { hold: { modeId: 'plan', updatedAt: 1 }, responseTarget: { sourceTurnId: 'plan-turn' } } : {}),
                },
            },
            overrides: {
                rpcHandlerManager: rpc,
                getServerFeaturesSnapshot: () => ({ status: 'ready', features }),
                prepareQuestionTurnYield: () => async () => true,
                getStoredContentEncryptionContext: () => ({ mode: 'plain', ctx: null }),
                enqueueAgentMessageCommitted: async (provider: string, body: unknown, opts: { localId: string; meta?: unknown }) => {
                    const { localId, meta } = opts;
                    journal.set(localId, { id: localId, seq: 1, localId, sidechainId: null, createdAt: 1, updatedAt: 1,
                        content: { t: 'plain', v: { role: 'agent', content: { type: 'output', data: body, provider }, meta } } });
                    return { persisted: true, delivered: true };
                },
                readCommittedTranscriptMessageByLocalId: async (localId: string) => {
                    const message = journal.get(localId);
                    return message ? { type: 'found', message } : { type: 'not_found' };
                },
                clearQuestionWaitTurn: async (turns: readonly string[] = []) => { endedOfferWaits.push(...turns); },
            },
        });
        new PlanOfferHandler(client);
        publishRevisedOffer = () => rpc.invokeLocal(SESSION_RPC_METHODS.SESSION_PLAN_OFFER, {
            mode: 'wait', plan: projectedOffer().plan,
        }, { rpcContext: { sessionActionOrigin: {
            v: 1, caller: { kind: 'session', sessionId: source.sessionId, starterDepth: 0, turnDepth: 0 },
            sourceTurnId: 'revised-turn', requestId: 'revision-offer', callerPermissionMode: 'default',
        } } });
        respondAtSource = ({ method, params }) => rpc.handleRequest({
            method, params, actingAccountId: accountId, callerAuthority: 'present_user',
            authorization: { kind: 'session.write', sessionId: source.sessionId, authority: 'sessionOwner' },
        }, undefined, 'authenticated_home_socket');
        return client;
    })() : undefined;
    const mountOffer = (canSendMessages = !options.publicLink) => renderWithSessionTranscriptSource(<ModalProvider>
        <SessionPlanOfferMessageCard sessionId={source.sessionId} serverId={serverId} canSendMessages={canSendMessages}
            offer={computer?.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer ?? projectedOffer()} />
    </ModalProvider>, options.publicLink ? source : { ...source, kind: 'app' });
    const mount = () => runPlan
        ? renderScreen(renderExecutionRunStructuredMeta({
            sessionId: source.sessionId, serverId, interaction: { canSendMessages: true, canApprovePermissions: true },
            presentation: 'page', meta: { kind: 'plan_output.v1', payload: runPlan },
        })!)
        : renderWithSessionTranscriptSource(<ModalProvider>
            <Landing />
            {options.prompt ? <SharedPlanPrompt /> : options.colleague
                ? <ToolTimelineRow tool={row.tool} metadata={null} sessionId={source.sessionId} serverId={serverId}
                    messageId={row.id} forcePermissionPromptsInTranscript />
                : options.offered
                ? <PermissionPromptCard sessionId={source.sessionId} location={null} metadata={null} canApprovePermissions={true}
                    request={{ id: 'native-plan-request', ...request, kind: 'permission' }} />
                : <ExitPlanToolView {...makeToolViewProps(tool, { sessionId: source.sessionId, serverId })} />}
        </ModalProvider>, options.receiveReferences || (options.colleague && !options.publicLink) ? { ...source, kind: 'app' } : source);
    const screen = options.offer ? await mountOffer() : await mount();
    function publishReplacement(replacement: 'revision' | 'same-turn' | 'other-chain' | 'unrelated') {
        const later = { ...request, createdAt: 3,
            turnId: replacement === 'same-turn' || replacement === 'other-chain' ? request.turnId : 'new-turn',
            revisesPlanRequestId: replacement === 'revision' ? 'native-plan-request'
                : replacement === 'other-chain' ? 'different-first-plan' : undefined };
        if (options.colleague) {
            const next = permissionRow(createReducer(), 'replacement-request', later.createdAt, later.turnId,
                input, 'pending', later.revisesPlanRequestId);
            source.update({ messages: [next], reducerState: null, metadata: null, agentState });
            return;
        }
        source.update({ messages: [], reducerState: null, metadata: null, agentState: { requests: {
            'newer-question': { tool: 'AskUserQuestion', arguments: {}, createdAt: 4 },
            'replacement-request': later,
        } } });
    }
    const sharedRecipient = options.colleague;
    const mountSharedRow = (message: Extract<Message, { kind: 'tool-call' }>) =>
        renderWithSessionTranscriptSource(<ModalProvider>
            <ToolTimelineRow tool={message.tool} metadata={null} sessionId={source.sessionId} serverId={serverId}
                messageId={message.id} forcePermissionPromptsInTranscript />
        </ModalProvider>, { ...source, kind: 'app' });
    async function openLaterOffer(requestId: string, graph: PlanOutputTaskV1[], options: { root?: string; answered?: true } = {}) {
        const input = { plan: 'The later plan', tasks: graph };
        const later = { ...request, arguments: input, createdAt: 3, turnId: 'later-turn',
            ...(options.root ? { revisesPlanRequestId: options.root } : {}) };
        if (sharedRecipient) {
            const transcript = createReducer();
            permissionRow(transcript, 'native-plan-request', 1, 'original-turn', {}, 'pending');
            const previous = permissionRow(transcript, 'native-plan-request', 1, 'original-turn', {}, 'denied');
            const offered = permissionRow(transcript, requestId, later.createdAt, later.turnId, input, 'pending', options.root);
            const current = options.answered
                ? permissionRow(transcript, requestId, later.createdAt, later.turnId, {}, 'denied', options.root) : offered;
            await act(async () => source.update({ messages: [previous, current], reducerState: null, metadata: null, agentState }));
            return mountSharedRow(current);
        }
        const answered = { ...later, completedAt: 4, status: 'denied' as const };
        await act(async () => source.update({ messages: [], reducerState: null, metadata: null, agentState: options.answered
            ? { completedRequests: { [requestId]: answered } } : { requests: { [requestId]: later } } }));
        const laterTool = makeToolCall({ name: 'ExitPlanMode', input, id: 'later-tool-call',
            state: options.answered ? 'completed' : 'running', completedAt: options.answered ? 4 : null,
            permission: { id: requestId, status: options.answered ? 'denied' : 'pending',
                turnId: later.turnId, requestCreatedAt: later.createdAt } });
        return renderWithSessionTranscriptSource(<ModalProvider>
            <ExitPlanToolView {...makeToolViewProps(laterTool, { sessionId: source.sessionId })} />
        </ModalProvider>, { ...source, kind: 'app' });
    }
    const reopenStarted = async (before = screen, work: PresentedSessionTaskItems | null = null) => {
        await before.unmount();
        if (options.colleague) {
            const rows = coldApproval.transcript.map(({ localId, createdAt, raw }) =>
                normalizeRawMessage(localId, localId, createdAt, raw)).filter(row => row !== null);
            const settled = reducer(createReducer(), rows).messages.find(message =>
                message.kind === 'tool-call' && message.tool.permission?.id === 'native-plan-request');
            if (settled?.kind !== 'tool-call') throw new Error('Stored plan settlement did not project');
            source.update({ messages: [settled], reducerState: null, metadata: null, agentState });
            return mountSharedRow(settled);
        }
        const completedAt = coldOwnerAgentState.completedRequests!['native-plan-request']!.completedAt!;
        const started = { ...tool, state: 'completed' as const, completedAt,
            permission: { ...tool.permission!, status: 'approved' as const } };
        source.update({ messages: [], reducerState: null, metadata: null, agentState: coldOwnerAgentState });
        return renderWithSessionTranscriptSource(<ModalProvider><PresentedSessionTaskItemsContext.Provider value={work}>
            <ExitPlanToolView {...makeToolViewProps(started, { sessionId: source.sessionId, serverId })} />
        </PresentedSessionTaskItemsContext.Provider></ModalProvider>, { ...source, kind: 'app' });
    };
    /** The row in the conversation and the card in the composer, each with its own view of the saved Tasks. */
    const startBesideRow = async () => {
        await screen.unmount();
        const place = (waiting: boolean) => <ModalProvider>
            <ExitPlanToolView {...makeToolViewProps(tool, { sessionId: source.sessionId })} />
            {waiting ? <PermissionPromptCard sessionId={source.sessionId} location={null} metadata={null} canApprovePermissions={true}
                request={{ id: 'native-plan-request', ...request, kind: 'permission' }} /> : null}
        </ModalProvider>;
        const both = await renderWithSessionTranscriptSource(place(true), { ...source, kind: 'app' });
        // The row looks for saved Tasks while the plan still waits, and finds none.
        await waitForHomeGovernance(() => expect(both.findByTestId('plan-card-start')).toBeTruthy());
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
        await both.pressByTestIdAsync('plan-card-start');
        expect(respondToPermission).toHaveBeenCalledTimes(1);
        await act(async () => { source.update({ messages: [], reducerState: null, metadata: null, agentState: { requests: {} } }); });
        // An answered plan leaves the composer; only its row stays.
        await act(async () => { both.update(place(false)); });
        return both;
    };
    const takeForAutomation = async (task: ReturnType<typeof readTasks>[number]) => {
        const requireCurrent = () => {};
        const request = createServerRequestForExplicitServerScope({ serverUrl, serverId, credentials, token: credentials.token });
        return executeInternalTaskAction({
            actionId: 'tasks.internal.transition', scope: { serverId, accountId: 'owner' },
            input: { taskId: task.id, expectedVersion: task.version, state: 'started', claim: { kind: 'take' } },
            claimant: { sessionId: 'automation-session', runId: 'task-ready-run' },
            port: createTodoAccountKvTransport({ credentials, request, serverId, requireCurrent }),
            createId: () => { throw new Error('The task-ready Workflow only takes existing Tasks'); }, requireCurrent,
        });
    };
    const publishApproved = () => {
        source.update({ messages: [], reducerState: null, metadata: null, agentState: coldOwnerAgentState });
    };
    const storeReferences = (delivered: boolean) => {
        const { localId, content } = z.object({ localId: z.string(), content: z.unknown() }).parse(deliveries()[0]!.input);
        arrivedReference = { localId, content, ...(delivered
            ? { turnStartWitnessId: 'started-turn' } : { notDelivered: { reason: 'abort' } }) };
    };
    const deliveries = () => homes.requests.filter(entry => entry.serverId === serverId && entry.method === 'POST' && entry.path === pendingPath
        && (!options.offerWake || !isSessionOpenRequestV1(z.object({ content: z.object({ v: z.unknown() }).optional() }).parse(entry.input).content?.v)));
    const publishOfferRuntime = () => {
        runtimeRunning = true;
        const running = storage.getState().sessions[source.sessionId];
        if (!running) throw new Error('Expected the projected offer Session');
        installSessionActionFixture({ homes, storage, serverId, session: { ...running, active: true } });
    };
    const arrivalReads = () => homes.requests.filter(entry => entry.method === 'GET'
        && entry.path.includes('/messages/by-local-id/'));
    const removeOffer = () => source.update({ messages: [], reducerState: null, metadata: null, agentState: { requests: {} } });
    return { screen, computer, respondAtSource, publishRevisedOffer, endedOfferWaits, sessionId: source.sessionId, mount, mountOffer, replies, credentials, removeOffer, readTasks, allowTaskBatches,
        readTaskRows: () => [...rows.values()],
        replaceOffer: () => { offerStatus = 'replaced'; }, startBesideRow, respondToPermission, serverId, navigate, publishReplacement, reopenStarted, openLaterOffer,
        takeForAutomation, pending, publishApproved, deliveries, arrivalReads, storeReferences,
        wakeRequests, publishOfferRuntime, permitWake: () => { refuseWake = false; },
        onOfferReply: (check: NonNullable<typeof beforeOfferReply>) => { beforeOfferReply = check; }, refuseReferences: (refuse: boolean) => { refuseReferences = refuse ? 'forbidden' : false; },
        setHistoryLoaded: (isLoaded: boolean) => source.update({ messages: [], reducerState: null, metadata: null, agentState: null, historyState: { isLoaded, hasOlder: false, isLoadingOlder: false } }),
        conflictOnReferences: () => { refuseReferences = 'conflict'; },
        onTaskSaveReply: (hook: () => Promise<void>) => { beforeTaskSaveReply = hook; },
        onKvReply: (hook: () => Promise<void>) => { beforeKvReply = hook; },
        refuseTaskWrites: (refuse: boolean) => { refuseTaskWrites = refuse; },
        refuseNextTake: () => { refuseTake = true; },
        didRefuseTake: () => refusedTake,
        refuseNextRunDelivery: () => {
            beforeRunDelivery = async () => { beforeRunDelivery = undefined; return { status: 403, body: { error: 'forbidden' } }; };
        },
        onDelivery: (hook: () => Promise<void>) => {
            if (options.runTasks) beforeRunDelivery = hook;
            else respondToPermission.mockImplementationOnce(hook);
        },
    };
}

const taskWrites = () => homes.requests.filter(request => request.method === 'POST' && request.path === '/v1/kv');

function planActions(screen: Awaited<ReturnType<typeof renderPlan>>['screen']) {
    return screen.findAllByType(RoundButton)
        .filter(button => button.props.testID === 'plan-card-start' || button.props.testID === 'plan-card-save')
        .map(button => [button.props.testID, button.props.display]);
}

async function setPlanSessionProfile(sessionId: string, approvalProfileId: string) {
    await act(async () => {
        const session = storage.getState().sessions[sessionId]!;
        storage.getState().applySessions([{
            ...session,
            metadataVersion: session.metadataVersion + 1,
            metadata: { ...session.metadata!, approvalProfileId },
        }]);
    });
}

it.each(['native', 'Run', 'offer'] as const)('uses the open %s plan’s Session level for its main action', async surface => {
    const { screen, sessionId, readTasks, respondToPermission, pending, replies } = await renderPlan({
        // Profile changes advance Session metadata versions in the shared test store.
        sessionId: `approval-level-${surface}`,
        graph: tasks, offer: surface === 'offer', receiveReferences: surface === 'native',
        ...(surface === 'Run' ? { runTasks: tasks } : {}),
    });
    const ask = buildAskMeApprovalProfileIdV1('careful');
    const startLeads = [['plan-card-save', 'secondary'], ['plan-card-start', 'default']];
    const saveLeads = [['plan-card-start', 'secondary'], ['plan-card-save', 'default']];
    await waitForHomeGovernance(() => expect(planActions(screen)).toEqual(startLeads));
    await setPlanSessionProfile(sessionId, ask);
    expect(planActions(screen)).toEqual(saveLeads);
    await setPlanSessionProfile(sessionId, 'careful');
    expect(planActions(screen)).toEqual(startLeads);
    await setPlanSessionProfile(sessionId, ask);
    expect(planActions(screen)).toEqual(saveLeads);

    await screen.pressByTestIdAsync('plan-card-save');
    await waitForHomeGovernance(() => {
        expect(readTasks().filter(row => !row.group).map(row => row.title).sort()).toEqual(tasks.map(task => task.title).sort());
        expect(planActions(screen)).toEqual([['plan-card-start', 'default']]);
    });
    expect(respondToPermission).not.toHaveBeenCalled();
    expect(replies).toHaveLength(0);
    expect(pending.enqueued.size).toBe(0);
});

it.each(['native', 'Run', 'offer'] as const)('keeps Start primary on an Ask me %s plan with no Tasks', async surface => {
    const { screen, sessionId } = await renderPlan({
        sessionId: `approval-level-no-tasks-${surface}`,
        offer: surface === 'offer', receiveReferences: surface === 'native',
        ...(surface === 'Run' ? { runTasks: [] } : {}),
    });
    await setPlanSessionProfile(sessionId, buildAskMeApprovalProfileIdV1('careful'));
    await waitForHomeGovernance(() => expect(planActions(screen)).toEqual([['plan-card-start', 'default']]));
});

it('closes Start and Save and keeps the words after the active native offer disappears', async () => {
    const { screen, removeOffer, respondToPermission } = await renderPlan({ graph: tasks });
    expect(screen.findByTestId('plan-card-start')).toBeTruthy();
    await act(async () => { removeOffer(); });
    expect(collectHostText(screen.tree)).toContain('session.planOutput.changed');
    expect(screen.getTextContent()).toContain('Prepare the project');
    expect(screen.getTextContent()).toContain('Verify the result');
    expect(screen.findByTestId('plan-card-start')).toBeNull();
    expect(screen.findByTestId('plan-card-save')).toBeNull();
    expect(respondToPermission).not.toHaveBeenCalled();
    expect(taskWrites()).toEqual([]);
});

it.each([false, true])('writes linked plan Tasks before answering the open plan (offered: %s)', async offered => {
    const { screen, readTasks, respondToPermission, serverId } = await renderPlan({ graph: tasks, offered });
    await waitForHomeGovernance(() => {
        expect(screen.findByTestId('plan-card')).toBeTruthy();
        expect(collectHostText(screen.tree)).toContain('Review complete');
    });
    if (offered) {
        await screen.pressByTestIdAsync('plan-card-save');
        expect(respondToPermission).not.toHaveBeenCalled();
        expect(readTasks().every(row => !row.assignee)).toBe(true);
    }
    let approve!: () => void;
    respondToPermission.mockImplementationOnce(() => new Promise<void>(resolve => { approve = resolve; }));
    const button = 'plan-card-start';
    let decisions: Promise<void>[] = [];
    await act(async () => {
        const pressStart = screen.findByTestId(button)!.props.onPress;
        decisions = [pressStart(), pressStart()];
    });
    await waitForHomeGovernance(() => expect(respondToPermission).toHaveBeenCalledWith({
        id: 'native-plan-request',
        turnId: 'original-turn',
        requestCreatedAt: 1,
        ...(offered ? { nativeChoice: { requirementId: 'plan-offer', choiceId: 'approve' } } : { approved: true }),
    }));
    const rows = readTasks();
    await act(async () => { approve(); await Promise.all(decisions); });
    expect(respondToPermission).toHaveBeenCalledTimes(1);
    expect(taskWrites()).toHaveLength(2);
    expect(taskWrites()[0]?.serverId).toBe(serverId);
    expect(rows).toHaveLength(3);
    const job = rows.find(row => row.group);
    const prepare = rows.find(row => row.title === tasks[0]!.title);
    const verify = rows.find(row => row.title === tasks[1]!.title);
    expect(job).toMatchObject({ title: 'Move the project' });
    expect(job?.assignee).toBeUndefined();
    expect(prepare).toMatchObject({ parentId: job?.id, attemptBinding: { sessionId: 'lead-session' },
        assignee: { kind: 'session', sessionId: 'lead-session' } });
    expect(verify?.blockedBy).toEqual([prepare?.id]);
    expect(verify?.planWorker).toEqual({ baseFromTaskId: prepare?.id });
    expect(verify?.assignee).toBeUndefined();
    expect(collectHostText(screen.tree)).toContain('session.planOutput.youStarted');
});

it.each([
    ['the plan names', [{ id: 'try', title: 'Try it' }]],
    ['the plan leaves out', undefined],
])('saves a Task into the phase %s', async (_case, milestones) => {
    const { screen, readTasks } = await renderPlan({ offered: true, milestones,
        graph: [{ ...tasks[0]! }, { ...tasks[1]!, milestoneId: 'try' }] });
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-card-save')).toBeTruthy());
    await screen.pressByTestIdAsync('plan-card-save');
    await waitForHomeGovernance(() => expect(readTasks()).toHaveLength(milestones ? 4 : 3));
    const id = (title: string) => readTasks().find(row => row.title === title)!.id;
    const parent = (title: string) => readTasks().find(row => row.title === title)!.parentId;
    expect(parent(tasks[1]!.title)).toBe(id(milestones ? 'Try it' : 'Move the project'));
    if (milestones) expect(parent('Try it')).toBe(id('Move the project'));
});

it('sends a revision through the permission and leaves Tasks unsaved', async () => {
    const { screen, respondToPermission } = await renderPlan({ graph: tasks });
    await screen.pressByTestIdAsync('exit-plan-request-changes');
    await act(async () => {
        screen.findByTestId('exit-plan-request-changes-input')!.props.onChangeText('Use a smaller change');
    });
    await screen.pressByTestIdAsync('exit-plan-request-changes-send');
    expect(respondToPermission).toHaveBeenCalledExactlyOnceWith({
        id: 'native-plan-request', approved: false, reason: 'Use a smaller change',
        turnId: 'original-turn',
        requestCreatedAt: 1,
    });
    expect(taskWrites()).toHaveLength(0);
});

it('submits the edited detail and the full plan for the original request', async () => {
    const graph = [tasks[0]!, { ...tasks[1]!, details: 'Use the current check', howTested: 'Run the suite', agent: 'lead' }];
    const milestones = [{ title: 'Reviewed change', details: 'Keep this milestone' }];
    const { screen, respondToPermission } = await renderPlan({ graph, milestones, watchOut: ['Existing risk'] });
    await screen.pressByTestIdAsync('plan-card-edit');
    await act(async () => {
        screen.changeTextByTestId('plan-card-edit-step-task-verify-detail', 'Run the focused check');
        screen.changeTextByTestId('plan-card-edit-risk-0', 'Updated risk');
    });
    await screen.pressByTestIdAsync('plan-card-edit-done');

    expect(respondToPermission).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        approved: false,
        id: 'native-plan-request',
        turnId: 'original-turn',
        requestCreatedAt: 1,
    }));
    const answer = respondToPermission.mock.calls[0]?.[0].reason ?? '';
    // A real Claude took the bare fields for a failed call and never offered the changed plan.
    expect(answer.slice(0, answer.indexOf('{'))).toContain('ExitPlanMode');
    expect(JSON.parse(answer.slice(answer.indexOf('{')))).toEqual({
        plan: 'Prepare the project, then verify the result.',
        tasks: [graph[0], { ...graph[1], details: 'Run the focused check' }],
        milestones,
        watchOut: ['Updated risk'],
        checks: [{ name: 'Review complete', measure: 'All checks green' }],
    });
    expect(taskWrites()).toHaveLength(0);
});

it('shows the saved Tasks on the conversation row once the plan was started from the card in the composer', async () => {
    const { startBesideRow } = await renderPlan({ graph: tasks, offered: true });
    const screen = await startBesideRow();
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-task-save-open')).toBeTruthy());
    expect(screen.findByTestId('plan-card-start')).toBeNull();
});

it('says Started and keeps the way to the job in sight when the conversation is opened again', async () => {
    const { screen, navigate, reopenStarted } = await renderPlan({ graph: tasks });
    await screen.pressByTestIdAsync('plan-card-start');
    const reopened = await reopenStarted();
    await waitForHomeGovernance(() => expect(reopened.findByTestId('plan-task-save-open')).toBeTruthy());
    const shown = collectHostText(reopened.tree);
    expect(shown).toContain('session.planOutput.tasksSaved');
    expect(shown).toContain('session.planOutput.startedByYou');
    expect(shown).not.toContain('session.askRecord.sent');
    expect(shown).not.toContain(tasks[1]!.title);
    // The closed line tells a screen reader that it opens.
    expect(reopened.root.findAll(node => typeof node.type === 'string'
        && (node.props.accessibilityState?.expanded ?? node.props['aria-expanded']) === false)).toHaveLength(1);
    await reopened.pressByTestIdAsync('plan-task-save-open');
    expect(navigate).toHaveBeenCalledTimes(1);
});

it('names the Tasks of a started plan under it, and opens each of them and the job', async () => {
    const { screen, navigate, readTasks, reopenStarted, serverId } = await renderPlan({ graph: tasks });
    await screen.pressByTestIdAsync('plan-card-start');
    const saved = readTasks();
    const job = saved.find(row => row.group)!;
    const ref = (id: string) => ({ kind: 'task' as const, qualifiedId: { serverId, id }, pluginId: 'happier.triage' });
    const refs = saved.map(row => ref(row.id));
    const items = new Map(saved.map(row => [buildWorkBoardItemKeyV1(ref(row.id)), {
        title: row.title, category: null, linkedSessions: [], page: { pageId: 'tasks', subPath: row.id },
        task: { address: { ownerAccountId: 'owner', taskId: row.id }, ...(row.group ? { group: true as const } : { parent: { itemId: job.id, title: job.title } }) },
    }]));
    const reopened = await reopenStarted(screen, { sessionId: 'lead-session', scope: { serverId, accountId: 'owner' }, links: [],
        items: { refs, linkedRefs: refs, items, complete: true, settled: true } });
    await waitForHomeGovernance(() => expect(reopened.findByTestId('plan-card-job-open')).toBeTruthy());
    const shown = collectHostText(reopened.tree);
    for (const task of saved) expect(shown).toContain(task.title);
    expect(shown).not.toContain('session.planOutput.tasksSaved');
    const part = saved.find(row => !row.group)!;
    await reopened.pressByTestIdAsync(`plan-card-job-part-${part.id}`);
    expect(navigate).toHaveBeenLastCalledWith(expect.stringContaining(part.id));
    await reopened.pressByTestIdAsync('plan-card-job-open');
    expect(navigate).toHaveBeenLastCalledWith(expect.stringContaining(job.id));
});

it.each([
    { offered: false, other: 'same-turn' },
    { offered: true, other: 'other-chain' },
] as const)('keeps saved Tasks and opens only a revision of the first plan after Start is refused ($other)', async ({ offered, other }) => {
    const { screen, readTasks, respondToPermission, navigate, publishReplacement } = await renderPlan({ graph: tasks, offered });
    const button = 'plan-card-start';
    let claimAtAnswer: unknown;
    respondToPermission.mockImplementationOnce(async () => {
        claimAtAnswer = readTasks().find(row => row.title === tasks[0]!.title)?.attemptBinding;
        throw Object.assign(new Error('Request ended'), { code: 'permission_request_not_found' });
    });

    await screen.pressByTestIdAsync(button);

    expect(respondToPermission).toHaveBeenCalledTimes(1);
    expect(claimAtAnswer).toEqual({ sessionId: 'lead-session' });
    expect(taskWrites()).toHaveLength(3);
    const released = readTasks().find(row => row.title === tasks[0]!.title);
    expect(released?.attemptBinding).toBeUndefined();
    expect(released?.assignee).toBeUndefined();
    expect(screen.findByTestId(button)).toBeNull();
    expect(collectHostText(screen.tree)).toContain('session.planOutput.closed');
    expect(collectHostText(screen.tree)).not.toContain('session.planOutput.overtaken');
    expect(collectHostText(screen.tree)).toContain('session.planOutput.savedFromEarlier');
    const { mutations } = taskWrites()[0]!.input as { mutations: { key: string; value: string }[] };
    const saved = mutations.filter(row => row.key !== 'todo.index').map(row =>
        TodoItemV1StoredSchema.parse(JSON.parse(Buffer.from(row.value, 'base64').toString('utf8')).v))
        .find(row => row.group);
    expect(saved).toBeDefined();
    await screen.pressByTestIdAsync('plan-task-save-open');
    expect(navigate).toHaveBeenCalledWith(expect.stringContaining(saved!.id));
    expect(screen.findByTestId('plan-card-open-current')).toBeNull();
    await act(async () => { publishReplacement('unrelated'); });
    expect(screen.findByTestId('plan-card-open-current')).toBeNull();
    await act(async () => { publishReplacement(other); });
    expect(collectHostText(screen.tree)).toContain('session.planOutput.closed');
    expect(collectHostText(screen.tree)).not.toContain('session.planOutput.overtaken');
    expect(screen.findByTestId('plan-card-open-current')).toBeNull();
    await act(async () => { publishReplacement('revision'); });
    expect(collectHostText(screen.tree)).toContain('session.planOutput.overtaken');
    await screen.pressByTestIdAsync('plan-card-open-current');
    expect(collectHostText(screen.tree)).toContain('replacement-request');
});

it('says that the plan started, and keeps the saved Tasks, when another page started it in the same moment', async () => {
    const { screen, readTasks, respondToPermission, publishApproved } = await renderPlan({ graph: tasks });
    respondToPermission.mockImplementationOnce(async () => {
        throw Object.assign(new Error('Request ended'), { code: 'permission_request_not_found' });
    });
    await screen.pressByTestIdAsync('plan-card-start');
    expect(respondToPermission).toHaveBeenCalledTimes(1);
    // Two Tasks and their job, saved once by this page's own press.
    expect(readTasks()).toHaveLength(3);
    await act(async () => publishApproved());
    expect(readTasks()).toHaveLength(3);
    const shown = collectHostText(screen.tree);
    expect(shown).toContain('session.planOutput.startedByYou');
    expect(shown).toContain('session.planOutput.tasksSaved');
    expect(shown).not.toContain('session.planOutput.savedFromEarlier');
});

it('asks once: the plan card holds Start, decline and Edit, and no permission row stands beside it', async () => {
    const { screen, respondToPermission } = await renderPlan({ graph: tasks, offered: true });
    await waitForHomeGovernance(() => expect(collectHostText(screen.tree)).toContain(tasks[0]!.title));
    const shown = screen.root.findAll(node => typeof node.type === 'string' && typeof node.props.testID === 'string')
        .map(node => node.props.testID as string);
    expect(shown.filter(id => id.startsWith('permission-footer'))).toEqual([]);
    expect(shown.filter(id => id === 'plan-card-start' || id === 'plan-card-decline')).toHaveLength(2);

    await screen.pressByTestIdAsync('plan-card-edit');
    expect(screen.findByTestId('plan-card-start')).toBeNull();
    await act(async () => { screen.changeTextByTestId('plan-card-edit-step-task-verify', 'Verify it twice'); });
    await screen.pressByTestIdAsync('plan-card-edit-done');
    expect(respondToPermission).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        nativeChoice: { requirementId: 'plan-offer', choiceId: 'deny', feedback: expect.stringContaining('Verify it twice') },
    }));
    expect(taskWrites()).toHaveLength(0);
});

it.each([false, true])('leaves the request open after a refused Task save (offered: %s)', async offered => {
    const { screen, respondToPermission } = await renderPlan({ graph: tasks, offered, refused: true });
    const button = 'plan-card-start';
    await screen.pressByTestIdAsync(button);
    // The Home didn't answer, so the save may have happened: Start waits until the person checks.
    expect(collectHostText(screen.tree)).toContain('session.planOutput.saveUnsure');
    expect(taskWrites()).toHaveLength(0);
    expect(respondToPermission).not.toHaveBeenCalled();
    const start = screen.findByTestId(button);
    expect(start?.props.disabled).toBe(true);
    expect(screen.findByTestId('plan-task-save-check')).toBeTruthy();
});

it('repair 2 shows the Run Start already waiting in the Home queue after reopening', async () => {
    const plan = await renderPlan({ runTasks: [tasks[0]!], reportQueuedRunInput: true });
    await plan.screen.pressByTestIdAsync('plan-card-start');
    await waitForHomeGovernance(() => expect(plan.pending.enqueued.has('plan-start:planning-run:1')).toBe(true));
    await plan.screen.unmount();

    const reopened = await plan.mount();
    await waitForHomeGovernance(() => expect(collectHostText(reopened.tree)).toContain('session.planOutput.startQueued'));
    expect(reopened.findByTestId('plan-card-start')).toBeNull();
    expect(plan.deliveries()).toHaveLength(1);
});

it('asks Home to start a stopped Session on an online Machine for a partial Run plan', async () => {
    const runTasks = [{ id: 'lead', title: 'Build the project' }, { id: 'outside', title: 'Check the paperwork' }];
    const { screen, pending, deliveries } = await renderPlan({ runTasks, stopped: true });

    await screen.pressByTestIdAsync('plan-step-agent:outside');
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-step-agent-option:person:owner')).toBeTruthy());
    await screen.pressByTestIdAsync('plan-step-agent-option:person:owner');
    await waitForHomeGovernance(() => {
        expect(screen.getTextContent(screen.findByTestId('plan-step-agent:outside')!)).toContain('shareSheet.you');
        expect(screen.findByTestId('plan-step-agent-option:person:owner')).toBeNull();
    });

    await screen.pressByTestIdAsync('plan-card-start');
    await waitForHomeGovernance(() => expect(pending.enqueued.has('plan-start:planning-run:1'), JSON.stringify({
        view: collectHostText(screen.tree),
        requests: homes.requests.slice(-12).map(row => [row.method, row.path]),
    })).toBe(true));
    const [request] = deliveries();
    expect(request?.input).toMatchObject({
        localId: 'plan-start:planning-run:1', resumeWhenAvailable: true, requestedAction: { v: 1, kind: 'enqueue' },
    });
    const text = readPlainInputText(pending.enqueued.get('plan-start:planning-run:1')?.content);
    expect(text).toContain(runTasks[0]!.title);
    expect(text).not.toContain(runTasks[1]!.title);
});

it('keeps Run work waiting after each failed save and Takes the Task before delivering Start', async () => {
    const piece = tasks[0]!;
    const plan = await renderPlan({ graph: [piece], runTasks: [piece] });
    const { screen } = plan;
    const start = 'plan-card-start';
    const checkSave = 'plan-task-save-check';

    plan.refuseTaskWrites(true);
    for (const attempt of [1, 2]) {
        await waitForHomeGovernance(() => expect(screen.findByTestId(start)?.props.disabled).toBe(false));
        await screen.pressByTestIdAsync(start);
        await waitForHomeGovernance(() => expect(screen.findByTestId(checkSave)).toBeTruthy());
        expect(taskWrites()).toHaveLength(attempt);
        expect(plan.readTasks()).toEqual([]);
        expect(plan.deliveries()).toEqual([]);
        await screen.pressByTestIdAsync(checkSave);
    }

    plan.refuseTaskWrites(false);
    let tasksAtDelivery: ReturnType<typeof plan.readTasks> | undefined;
    plan.onDelivery(async () => { tasksAtDelivery = plan.readTasks(); });
    await waitForHomeGovernance(() => expect(screen.findByTestId(start)?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync(start);
    await waitForHomeGovernance(() => {
        expect(plan.pending.enqueued.size, JSON.stringify({
            view: collectHostText(screen.tree),
            requests: homes.requests.slice(-12).map(row => [row.method, row.path]),
            writes: taskWrites().length,
            tasks: plan.readTasks().map(row => ({ title: row.title, state: row.state, attemptBinding: row.attemptBinding })),
        })).toBe(1);
    });

    expect(tasksAtDelivery).toEqual([expect.objectContaining({
        title: piece.title,
        state: 'started',
        attemptBinding: { sessionId: 'lead-session' },
    })]);
    expect(plan.readTasks()).toEqual(tasksAtDelivery);
});

it('shows, saves and starts a plan whose Task waits for one listed later', async () => {
    const [prepare, verify] = tasks;
    const { screen, readTasks, respondToPermission } = await renderPlan({ graph: [verify!, prepare!], offered: true });
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-card-save')).toBeTruthy());
    await screen.pressByTestIdAsync('plan-card-save');
    await waitForHomeGovernance(() => expect(readTasks()).toHaveLength(3));
    const row = (title: string) => readTasks().find(task => task.title === title);
    expect(row(verify!.title)).toMatchObject({ blockedBy: [row(prepare!.title)?.id], planWorker: { baseFromTaskId: row(prepare!.title)?.id } });

    await screen.pressByTestIdAsync('plan-card-start');
    await waitForHomeGovernance(() => expect(respondToPermission).toHaveBeenCalledTimes(1));
    expect(row(prepare!.title)?.attemptBinding).toEqual({ sessionId: 'lead-session' });
    expect(row(verify!.title)?.attemptBinding).toBeUndefined();
});

it.each([
    ['wait for each other', [{ ...tasks[0]!, blockedBy: ['verify'] }, tasks[1]!]],
    ['have no title', [{ id: 'verify' }]],
])('starts an offered plan without its Tasks when they %s', async (_case, graph) => {
    const { screen, respondToPermission } = await renderPlan({ graph, offered: true });
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-card-start')).toBeTruthy());
    expect(screen.findByTestId('plan-card-save')).toBeNull();
    await screen.pressByTestIdAsync('plan-card-start');
    await waitForHomeGovernance(() => expect(respondToPermission).toHaveBeenCalledTimes(1));
    expect(taskWrites()).toHaveLength(0);
});

it.each([
    { name: 'denies an offered choice', graph: tasks, offered: true, button: 'plan-card-decline' },
    { name: 'approves legacy prose', graph: undefined, offered: false, button: 'plan-card-start' },
])('does not write Tasks when the person $name', async ({ graph, offered, button }) => {
    const { screen } = await renderPlan({ graph, offered });
    await screen.pressByTestIdAsync(button);
    expect(collectHostText(screen.tree)).toContain('session.askRecord.sent');
    expect(taskWrites()).toHaveLength(0);
});

// A phone keeps its last row for the two answers and what stands beside them, so declining stands in the card's head.
it('declines an offered plan on a phone', async () => {
    const { Dimensions } = await import('react-native');
    const window = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
    try {
        const { screen, respondToPermission } = await renderPlan({ graph: tasks, offered: true });
        expect(collectHostText(screen.tree)).toContain('session.planOutput.nothingStarted');
        await screen.pressByTestIdAsync('plan-card-decline');
        expect(respondToPermission.mock.calls[0]![0].nativeChoice?.choiceId).toBe('deny');
        expect(taskWrites()).toHaveLength(0);
    } finally { window.mockRestore(); }
});

// Seen live 12-30: "Don't do this" read "Starting…", with the Start button turning, until the Agent had the answer.
it('does not say that a declined plan starts while the answer is on its way', async () => {
    const { screen, respondToPermission } = await renderPlan({ graph: tasks, offered: true });
    let arrive = () => {};
    respondToPermission.mockImplementationOnce(() => new Promise<void>(resolve => { arrive = resolve; }));
    await act(async () => { void screen.findByTestId('plan-card-decline')!.props.onPress(); });
    expect(collectHostText(screen.tree)).toContain('session.planOutput.sending');
    expect(collectHostText(screen.tree)).not.toContain('session.planOutput.starting');
    await act(async () => { arrive(); });
    expect(collectHostText(screen.tree)).toContain('session.askRecord.sent');
});

// Seen live 12-30: after a reload the stored answer names no person, and a changed plan read "Permission denied" in red.
it.each([
    { name: 'a started plan', status: 'approved', result: undefined, shown: 'session.planOutput.youStarted' },
    { name: 'a changed plan', status: 'denied', result: changedPlanAnswer('ExitPlanMode', { plan: 'Check tablets too' }), shown: 'session.planOutput.changed' },
    { name: 'a plan somebody else changed', status: 'denied', result: { error: 'The person changed your plan.' }, reason: 'The person changed your plan.', shown: 'session.planOutput.changed' },
    { name: 'a plan changed earlier', status: 'denied', result: JSON.stringify({ plan: 'Check tablets too' }), shown: 'session.planOutput.changed' },
    { name: 'a declined plan', status: 'denied', result: 'Permission denied', shown: 'approvals.status.rejected' },
    // Seen live 12-30: after a restarted computer the plan could no longer be read.
    { name: 'a plan nobody answered in time', status: 'canceled', result: undefined, shown: 'session.planOutput.closed' },
] as const)('folds $name to one line that says what became of it, and opens it again', async ({ status, result, shown, ...row }) => {
    const tool = makeToolCall({ name: 'ExitPlanMode', state: 'completed', input: { plan: 'Check phones' }, result, permission: { id: 'native-plan-request', status, ...('reason' in row ? { reason: row.reason } : {}) } });
    const source = createTestSessionTranscriptSource();
    const screen = await renderWithSessionTranscriptSource(<ModalProvider>
        <ExitPlanToolView {...makeToolViewProps(tool, { sessionId: source.sessionId })} />
    </ModalProvider>, source);
    expect(collectHostText(screen.tree)).toEqual(['session.planOutput.title', shown, 'tools.fullView.show']);
    await act(async () => { screen.root.findAll(node => node.props.accessibilityState?.expanded === false || node.props['aria-expanded'] === false)[0]!.props.onPress?.(); });
    expect(collectHostText(screen.tree)).toContain('session.planOutput.hide');
    expect(screen.root.findAll(node => node.props.markdown === 'Check phones').length).toBeGreaterThan(0);
});

// A real Claude read a bare refusal as "awaiting your approval" and told the person so.
it.each([{ offered: true }, { offered: false }])('tells the Agent that the person decided against its plan, and keeps those words out of the chat (offered choices: $offered)', async ({ offered }) => {
    const { screen, respondToPermission } = await renderPlan({ graph: tasks, offered });
    await screen.pressByTestIdAsync('plan-card-decline');
    expect(respondToPermission).toHaveBeenCalledTimes(1);
    const { approved, reason, nativeChoice } = respondToPermission.mock.calls[0]![0];
    expect(offered ? nativeChoice?.choiceId : approved).toBe(offered ? 'deny' : false);
    const words = (offered ? nativeChoice?.feedback : reason) ?? '';
    expect(words).toContain('decided against this plan');
    const tool = makeToolCall({ name: 'ExitPlanMode', state: 'completed', permission: { id: 'native-plan-request', status: 'denied',
        nativeChoice: { requirementId: 'plan-offer', choiceId: 'deny', feedback: words } } });
    const row = await renderWithSessionTranscriptSource(<>{renderToolPermissionFooter({ tool, toolName: 'ExitPlanMode',
        sessionId: 'lead-session', showPrompt: false, metadata: null, canApprovePermissions: true })}</>, createTestSessionTranscriptSource());
    expect(collectHostText(row.tree)).toEqual([]);
});

it.each([
    { name: 'nothing more for a changed plan', feedback: changedPlanAnswer('ExitPlanMode', { plan: 'Check tablets too', tasks }), shown: [] },
    { name: 'nothing more for an earlier changed plan', feedback: JSON.stringify({ plan: 'Check tablets too', tasks }), shown: [] },
    { name: 'a note in plain words', feedback: 'Use a smaller change', shown: ['Use a smaller change'] },
])('shows $name below the answered call', async ({ feedback, shown }) => {
    const tool = makeToolCall({ name: 'ExitPlanMode', state: 'completed', permission: { id: 'native-plan-request', status: 'denied',
        nativeChoice: { requirementId: 'plan-offer', choiceId: 'deny', feedback } } });
    const screen = await renderWithSessionTranscriptSource(<>{renderToolPermissionFooter({ tool, toolName: 'ExitPlanMode',
        sessionId: 'lead-session', showPrompt: false, metadata: null, canApprovePermissions: true })}</>, createTestSessionTranscriptSource());
    // The person's own words stand there as their message; what only the agent needs never shows.
    expect(collectHostText(screen.tree)).toEqual([]);
    const message = screen.findByTestId('plan-change-message');
    expect(message === null).toBe(shown.length === 0);
    if (message) expect(message.findAll(node => node.props.markdown === shown[0]).length).toBeGreaterThan(0);
});

it('names the computer in the closed Options row and its folder only once it is open', async () => {
    const { PlanCard } = await import('@/components/sessions/plans/PlanCard');
    const screen = await renderScreen(<PlanCard model={{
        content: { text: '', steps: [], groups: [], watchOut: [], checks: [] }, state: { kind: 'waiting' }, lead: null, primary: 'start',
        options: [{ id: 'where', value: 'Nora’s laptop · ~/shop', brief: 'Nora’s laptop' }],
    }} />);
    expect(screen.getTextContent()).toContain('Nora’s laptop');
    expect(screen.getTextContent()).not.toContain('~/shop');
    await screen.pressByTestIdAsync('plan-card-options');
    expect(screen.getTextContent()).toContain('~/shop');
});

it('starts the plan in somebody else’s Session and leaves the Tasks not started in the list of the person who pressed', async () => {
    const { screen: initial, mount, readTasks, respondToPermission, reopenStarted } = await renderPlan({ graph: tasks, colleague: true, offered: true });
    await initial.unmount();
    const screen = await mount();
    for (const id of ['start', 'save', 'edit', 'decline']) {
        expect(screen.findByTestId(`plan-card-${id}`)).toBeTruthy();
    }
    const { sync } = await import('@/sync/sync');
    const sent = vi.spyOn(sync, 'submitMessage');
    try {
        await screen.pressByTestIdAsync('plan-card-start');
        expect(sent).not.toHaveBeenCalled();
    } finally {
        sent.mockRestore();
    }
    expect(respondToPermission).toHaveBeenCalledTimes(1);
    expect(respondToPermission).toHaveBeenCalledWith(expect.objectContaining({ id: 'native-plan-request', turnId: 'original-turn', requestCreatedAt: 1,
        nativeChoice: expect.objectContaining({ choiceId: 'approve', requirementId: 'plan-offer' }) }));
    // That Session's agent can neither read nor finish them, so it must not hold them either.
    const saved = readTasks().filter(row => !row.group);
    expect(saved.map(row => row.title).sort()).toEqual(tasks.map(task => task.title).sort());
    for (const row of saved) {
        expect(row.assignee).toBeUndefined();
        expect(row.attemptBinding).toBeUndefined();
        expect(row.state ?? 'unstarted').toBe('unstarted');
    }
    const reopened = await reopenStarted(screen);
    expect(reopened.findByTestId('plan-card-start')).toBeNull();
    expect(collectHostText(reopened.tree)).toContain('session.planOutput.youStarted');
    expect(collectHostText(reopened.tree)).not.toContain('session.planOutput.startedByYou');
});

it('says you started it when the owner who approved opens the settled plan cold', async () => {
    const { reopenStarted } = await renderPlan({ graph: tasks, offered: true });
    const reopened = await reopenStarted();
    expect(reopened.findByTestId('plan-card-start')).toBeNull();
    expect(collectHostText(reopened.tree)).toContain('session.planOutput.startedByYou');
});

it('shows only Started from the shared row when a teammate opens the settled plan cold', async () => {
    const { reopenStarted } = await renderPlan({ graph: tasks, offered: true, colleague: true });
    const reopened = await reopenStarted();
    expect(reopened.findByTestId('plan-card-start')).toBeNull();
    expect(reopened.findByTestId('plan-card-answer')?.props.children).toBe('session.planOutput.youStarted');
    expect(collectHostText(reopened.tree)).not.toContain('session.planOutput.startedByYou');
});

it('finds the teammate’s saved job when the second plan arrives and after it settles', async () => {
    const { readTasks, openLaterOffer, respondToPermission, screen } = await renderPlan({ graph: tasks, colleague: true, offered: true });
    await screen.pressByTestIdAsync('plan-card-save');
    const saved = readTasks();
    expect(saved.filter(row => !row.parentId)).toHaveLength(1);
    await screen.pressByTestIdAsync('exit-plan-request-changes');
    await act(async () => { screen.changeTextByTestId('exit-plan-request-changes-input', 'Verify it twice'); });
    await screen.pressByTestIdAsync('exit-plan-request-changes-send');
    expect(respondToPermission).toHaveBeenLastCalledWith(expect.objectContaining({
        id: 'native-plan-request', turnId: 'original-turn', requestCreatedAt: 1,
        nativeChoice: expect.objectContaining({ choiceId: 'deny', feedback: expect.stringContaining('Verify it twice') }),
    }));
    await screen.unmount();
    const revised = [{ id: 'prepare', title: 'Prepare the project' }, { id: 'verify', title: 'Verify it twice' }];
    const pending = await openLaterOffer('second-offer', revised, { root: 'native-plan-request' });
    await waitForHomeGovernance(() => expect(pending.findByTestId('plan-task-save-compare')).toBeTruthy());
    expect(pending.findByTestId('plan-card-save')).toBeNull();
    expect(readTasks()).toEqual(saved);
    await pending.unmount();
    const settled = await openLaterOffer('second-offer', revised, { root: 'native-plan-request', answered: true });
    await waitForHomeGovernance(() => expect(settled.findByTestId('plan-task-save-compare')).toBeTruthy());
    expect(readTasks()).toEqual(saved);
});

it.each(['decline', 'edit'] as const)('lets a teammate %s the projected offer', async answer => {
    const { screen, respondToPermission } = await renderPlan({ graph: tasks, colleague: true, offered: true, prompt: answer === 'decline' });
    await screen.pressByTestIdAsync(`plan-card-${answer}`);
    if (answer === 'edit') {
        await act(async () => { screen.changeTextByTestId('plan-card-edit-step-task-verify', 'Verify it twice'); });
        await screen.pressByTestIdAsync('plan-card-edit-done');
    }
    expect(respondToPermission).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        turnId: 'original-turn', requestCreatedAt: 1,
        nativeChoice: expect.objectContaining({ requirementId: 'plan-offer', choiceId: 'deny',
            ...(answer === 'edit' ? { feedback: expect.stringContaining('Verify it twice') } : {}) }),
    }));
});

it('offers a teammate no change where only the owner may ask for one, and leaves Start and decline', async () => {
    const { screen } = await renderPlan({ graph: tasks, colleague: true, offered: true, hostFacts: { changes: 'session_owner' } });
    expect(screen.findByTestId('plan-card-start')).toBeTruthy();
    expect(screen.findByTestId('plan-card-decline')).toBeTruthy();
    expect(screen.findByTestId('plan-card-edit')).toBeNull();
    expect(screen.findByTestId('exit-plan-request-changes')).toBeNull();
});

it.each([{ colleague: false }, { colleague: true }])('says what to do when only the beginning of a plan is here (teammate: $colleague)', async ({ colleague }) => {
    const { screen } = await renderPlan({ colleague, offered: true,
        hostFacts: { changes: 'session_owner', incomplete: { fullPlanLocation: 'agent_session_plan_file' } } });
    const words = screen.getTextContent();
    expect(words).toContain('session.planOutput.beginningOnly');
    expect(words.includes('session.planOutput.beginningOnlyAsk')).toBe(!colleague);
    // Sending the beginning back as the whole changed plan would lose the rest.
    expect(screen.findByTestId('plan-card-edit')).toBeNull();
    expect(screen.findByTestId('plan-card-decline')).toBeTruthy();
});

it('says that the Home can’t be reached when “Don’t do this” gets no answer', async () => {
    const { screen, respondToPermission } = await renderPlan({ graph: tasks, offered: true });
    respondToPermission.mockRejectedValueOnce(new HappyError('server_unreachable', true, { code: 'server_unreachable', kind: 'network' }));
    await screen.pressByTestIdAsync('plan-card-decline');
    const words = screen.getTextContent();
    expect(words).toContain('settingsPlugins.targetSelection.unreachableThisHome');
    expect(words).not.toContain('server_unreachable');
    expect(screen.findByTestId('plan-card-decline')).toBeTruthy();
});

it('keeps the edited plan open with the person’s words when the change didn’t arrive', async () => {
    const { screen, respondToPermission } = await renderPlan({ graph: tasks, offered: true, hostFacts: { changes: 'session_owner' } });
    respondToPermission.mockRejectedValueOnce(new HappyError('permission_response_invalid', false, { code: 'permission_response_invalid' }));
    await screen.pressByTestIdAsync('plan-card-edit');
    await act(async () => { screen.changeTextByTestId('plan-card-edit-step-task-verify', 'Verify it twice'); });
    await screen.pressByTestIdAsync('plan-card-edit-done');
    expect(screen.findByTestId('plan-card-edit-step-task-verify')?.props.value).toBe('Verify it twice');
    await screen.pressByTestIdAsync('plan-card-edit-cancel');
    expect(collectHostText(screen.tree).join(' ')).not.toContain('permission_response_invalid');

    await screen.pressByTestIdAsync('plan-card-edit');
    await act(async () => { screen.changeTextByTestId('plan-card-edit-step-task-verify', 'Verify it twice'); });
    await screen.pressByTestIdAsync('plan-card-edit-done');
    const words = respondToPermission.mock.calls.at(-1)?.[0].nativeChoice?.feedback ?? '';
    // What the host tells the card is no part of the plan.
    expect(JSON.parse(words.slice(words.indexOf('{')))).not.toHaveProperty('changes');
});

it.each([true, false])('shows a changed plan sent as a message in the person’s words (keeps references: %s)', preserveInlineReferences => {
    const text = changedPlanAnswer('ExitPlanMode', { plan: 'Check tablets too', tasks: [{ id: 'a', title: 'Borrow a tablet', details: 'The old one' }] });
    const shown = 'session.planOutput.changedInChat\n\nCheck tablets too\n\n1. Borrow a tablet: The old one';
    const message = { kind: 'user-text' as const, id: 'change', localId: 'change', createdAt: 1, text };
    expect(prepareUserTextMessageBody(message, { ownerAccountId: undefined, preserveInlineReferences }).text).toBe(shown);
    expect(readableMessageText(text)).toBe(shown);
    // Words that only begin like it are somebody's own.
    expect(readableMessageText('The person changed your plan. Use tablets.')).toBe('The person changed your plan. Use tablets.');
});

it('does not let a reader answer the projected offer', async () => {
    const { screen } = await renderPlan({ graph: tasks, colleague: true, reader: true, offered: true });
    for (const id of ['start', 'save', 'edit', 'decline']) {
        expect(screen.findByTestId(`plan-card-${id}`)).toBeNull();
    }
    expect(collectHostText(screen.tree)).toContain('session.sharing.permissionApprovalsDisabledReadOnly');
});

it('leaves a public plan card without decision buttons', async () => {
    const { screen } = await renderPlan({ graph: tasks, colleague: true, publicLink: true, offered: true });
    for (const id of ['start', 'save', 'edit', 'decline']) {
        expect(screen.findByTestId(`plan-card-${id}`)).toBeNull();
    }
});

it('points a teammate from a superseded offer to the current projected plan', async () => {
    const { screen, publishReplacement, respondToPermission } = await renderPlan({ graph: tasks, colleague: true, offered: true });
    // The request left the list without an answer, as when its computer is out of reach.
    await act(async () => publishReplacement('same-turn'));
    expect(collectHostText(screen.tree)).not.toContain('session.planOutput.closed');
    expect(collectHostText(screen.tree)).not.toContain('session.planOutput.overtaken');
    expect(screen.findByTestId('plan-card-start')).toBeNull();
    expect(screen.findByTestId('plan-card-open-current')).toBeNull();
    await act(async () => publishReplacement('revision'));
    expect(screen.findByTestId('plan-card-start')).toBeNull();
    await screen.pressByTestIdAsync('plan-card-open-current');
    expect(collectHostText(screen.tree)).toContain('replacement-request');
    expect(respondToPermission).not.toHaveBeenCalled();
});

it.each([false, true])('shows Started when another device wins the approval race (with Tasks: %s)', async withTasks => {
    const { screen, mount, readTasks, respondToPermission } = await renderPlan({ graph: withTasks ? tasks : undefined });
    const otherDevice = await mount();
    let lose!: () => void;
    respondToPermission.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => {
        lose = () => reject(Object.assign(new Error('Already answered'), {
            code: 'permission_request_not_found', details: { decision: 'approved' },
        }));
    }));
    let first!: Promise<void>;
    await act(async () => { first = screen.findByTestId('plan-card-start')!.props.onPress(); });
    await waitForHomeGovernance(() => expect(respondToPermission).toHaveBeenCalledTimes(1));
    await otherDevice.pressByTestIdAsync('plan-card-start');
    expect(respondToPermission).toHaveBeenCalledTimes(2);
    await act(async () => { lose(); await first; });
    expect(collectHostText(screen.tree)).toContain('session.planOutput.youStarted');
    expect(screen.findByTestId('plan-card-open-current')).toBeNull();
    if (withTasks) expect(readTasks().find(row => row.title === tasks[0]!.title)?.attemptBinding).toEqual({ sessionId: 'lead-session' });
    expect(taskWrites()).toHaveLength(withTasks ? 2 : 0);
});

it('leaves the plan waiting while the job is held and starts after Allow new work', async () => {
    const { screen, readTasks, respondToPermission, serverId } = await renderPlan({ graph: tasks });
    await screen.pressByTestIdAsync('plan-card-save');
    const job = readTasks().find(row => row.group)!;
    const execute = createFrontDoorActionExecute();
    const held = await execute.confirmed('tasks.internal.edit', {
        taskId: job.id, expectedVersion: job.version, fields: { hold: { reason: 'Existing hold' } },
    }, { surface: 'ui', serverId });
    expect(held).toMatchObject({ ok: true, result: { status: 'applied' } });

    await screen.pressByTestIdAsync('plan-card-start');
    expect(respondToPermission).not.toHaveBeenCalled();
    expect(readTasks().filter(row => !row.group).every(row => row.attemptBinding === undefined)).toBe(true);

    const pausedJob = readTasks().find(row => row.id === job.id)!;
    const allowed = await execute.confirmed('tasks.internal.edit', {
        taskId: job.id, expectedVersion: pausedJob.version, fields: { hold: null },
    }, { surface: 'ui', serverId });
    expect(allowed).toMatchObject({ ok: true, result: { status: 'applied' } });
    await screen.pressByTestIdAsync('plan-card-start');
    expect(respondToPermission).toHaveBeenCalledTimes(1);
});

it('leaves the plan waiting when another Session already took its ready Task', async () => {
    const { screen, readTasks, respondToPermission, serverId } = await renderPlan({ graph: tasks });
    await screen.pressByTestIdAsync('plan-card-save');
    const task = readTasks().find(row => row.title === tasks[0]!.title)!;
    const execute = createFrontDoorActionExecute();
    const taken = await execute.confirmed('tasks.internal.transition', {
        taskId: task.id, expectedVersion: task.version, state: 'started',
        claim: { kind: 'take', attemptBinding: { sessionId: 'other-session' }, takeKey: 'other-start' },
    }, { surface: 'ui', serverId });
    expect(taken).toMatchObject({ ok: true, result: { status: 'applied' } });

    await screen.pressByTestIdAsync('plan-card-start');
    expect(respondToPermission).not.toHaveBeenCalled();
    expect(collectHostText(screen.tree)).toContain('session.planOutput.taskTaken');
    expect(readTasks().find(row => row.id === task.id)?.attemptBinding).toEqual({ sessionId: 'other-session' });
});

it.each([
    { surface: 'native', incomplete: false },
    { surface: 'native', incomplete: true },
    { surface: 'Run', incomplete: false },
    { surface: 'Run', incomplete: true },
])('$surface Start claims ready work before the Automation can take it (incomplete: $incomplete)', async ({ surface, incomplete }) => {
    const [readyTask] = tasks;
    const independent = [readyTask!];
    const plan = await renderPlan({ graph: independent, offered: surface === 'native' && incomplete, incomplete,
        ...(surface === 'Run' ? { runTasks: independent } : {}) });
    await plan.screen.pressByTestIdAsync('plan-card-save');
    const ready = plan.readTasks().find(row => row.title === tasks[0]!.title)!;
    expect(ready).toBeDefined();
    let automation: Awaited<ReturnType<typeof plan.takeForAutomation>> | undefined;
    plan.onDelivery(async () => { automation = await plan.takeForAutomation(ready); });

    await plan.screen.pressByTestIdAsync('plan-card-start');

    await waitForHomeGovernance(() => {
        const leadStarts = surface === 'Run' ? plan.pending.enqueued.size : plan.respondToPermission.mock.calls.length;
        expect(leadStarts, JSON.stringify({ view: collectHostText(plan.screen.tree), requests: homes.requests.slice(-12).map(row => [row.method,row.path]) })).toBe(1);
        expect(automation).toBeDefined();
    });
    if (surface === 'Run') {
        expect([...plan.pending.enqueued.values()][0]?.content).toMatchObject({
            t: 'plain', v: { content: { text: expect.stringMatching(/^@happier\/plan\.adopt\n/) } },
        });
    }
    expect({
        automationResult: automation?.status === 'applied' ? 'applied' : automation && 'reason' in automation ? automation.reason : automation?.status,
        readyOwner: plan.readTasks().find(row => row.id === ready.id)?.attemptBinding?.sessionId,
    }).toEqual({ automationResult: 'task_version_conflict', readyOwner: 'lead-session' });
});

it.each(['native', 'Run'])('%s Start releases the first Take after the second Take is refused', async surface => {
    const independent = [tasks[0]!, { id: 'verify', title: tasks[1]!.title }];
    const plan = await renderPlan({ graph: independent, ...(surface === 'Run' ? { runTasks: independent } : {}) });
    await plan.screen.pressByTestIdAsync('plan-card-save');
    const first = plan.readTasks().find(row => row.title === independent[0]!.title)!;
    const second = plan.readTasks().find(row => row.title === independent[1]!.title)!;
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    let automation: Awaited<ReturnType<typeof plan.takeForAutomation>> | undefined;
    let raced = false;
    plan.onKvReply(async () => {
        if (raced || plan.readTasks().find(row => row.id === first.id)?.attemptBinding?.sessionId !== 'lead-session') return;
        raced = true;
        automation = await plan.takeForAutomation(second);
    });
    // The landed Run takes nothing. Still let the waiting Workflow take the second Task at delivery.
    plan.onDelivery(async () => { if (!raced) automation = await plan.takeForAutomation(second); });

    await plan.screen.pressByTestIdAsync('plan-card-start');

    await waitForHomeGovernance(() => expect(
        /session\.planOutput\.(?:saveConflict|taskTaken)/.test(plan.screen.getTextContent()) || plan.pending.enqueued.size,
    ).toBeTruthy());
    const leadStarts = surface === 'Run' ? plan.pending.enqueued.size : plan.respondToPermission.mock.calls.length;
    expect({
        leadStarts,
        leadTookFirst: raced,
        automationTook: automation?.status === 'applied',
        firstOwner: plan.readTasks().find(row => row.id === first.id)?.attemptBinding?.sessionId,
        secondOwner: plan.readTasks().find(row => row.id === second.id)?.attemptBinding?.sessionId,
    }).toEqual({ leadStarts: 0, leadTookFirst: true, automationTook: true, firstOwner: undefined, secondOwner: 'automation-session' });
});

it('Run Start rejoins the Tasks it already took after its message was refused', async () => {
    const independent = [tasks[0]!, { id: 'verify', title: tasks[1]!.title }];
    const plan = await renderPlan({ graph: independent, runTasks: independent });
    plan.refuseNextRunDelivery();
    const owners = () => plan.readTasks().filter(row => !row.group).map(row => row.attemptBinding?.sessionId);

    await plan.screen.pressByTestIdAsync('plan-card-start');
    await waitForHomeGovernance(() => expect(collectHostText(plan.screen.tree)).toContain('errors.permissionDenied'));
    expect(plan.pending.enqueued.size).toBe(0);
    expect(owners()).toEqual(['lead-session', 'lead-session']);

    await plan.screen.pressByTestIdAsync('plan-card-start');
    await waitForHomeGovernance(() => expect(plan.pending.enqueued.size).toBe(1));
    expect(owners()).toEqual(['lead-session', 'lead-session']);
});

it.each(['native', 'Run'])('%s plan says in one row that its Tasks are saved, beside the way to them and Start', async surface => {
    const { screen } = await renderPlan({ graph: tasks, offered: surface === 'native', ...(surface === 'Run' ? { runTasks: [{ id: 'prepare', title: 'Prepare' }, { id: 'verify', title: 'Verify' }] } : {}) });
    await waitForHomeGovernance(() => expect(collectHostText(screen.tree)).toContain('session.planOutput.tasksPreview'));
    await screen.pressByTestIdAsync('plan-card-save');
    await waitForHomeGovernance(() => expect(collectHostText(screen.tree)).toContain('session.planOutput.tasksSavedSentence'));
    // The Run's page here belongs to another Home, whose Tasks this App can't open.
    expect(screen.findByTestId('plan-task-save-open') === null).toBe(surface === 'Run');
    expect(screen.findByTestId('plan-task-save')).toBeNull();
    expect(screen.findByTestId('plan-card-state')).toBeTruthy();
    expect(collectHostText(screen.tree)).toContain('session.planOutput.startWork');
    expect(screen.findByTestId('plan-card-edit')).toBeNull();
});

it.each([false, true])('hands off the saved references once after approval, including on reopen (offered: %s)', async offered => {
    const { screen, readTasks, respondToPermission, deliveries, pending, reopenStarted, publishApproved } =
        await renderPlan({ graph: tasks, offered, receiveReferences: true });
    let approve!: () => void;
    respondToPermission.mockImplementationOnce(() => new Promise<void>(resolve => { approve = resolve; }));
    let presses: Promise<void>[] = [];
    await act(async () => {
        const press = screen.findByTestId('plan-card-start')!.props.onPress;
        presses = [press(), press()];
    });
    await waitForHomeGovernance(() => expect(respondToPermission).toHaveBeenCalledTimes(1));
    expect(deliveries()).toHaveLength(0);
    expect(readTasks()).toHaveLength(3);
    await act(async () => { approve(); await Promise.all(presses); });
    await waitForHomeGovernance(() => expect(pending.enqueued.size, JSON.stringify({
        requests: homes.requests.map(({ method, path }) => [method, path]),
    })).toBe(1));
    const [row] = pending.enqueued.values();
    expect(row?.localId).toBe('plan-native-start:native-plan-request');
    const [command, body] = readPlainInputText(row?.content).split('\n');
    expect(command).toBe('@happier/plan.adopt');
    expect(JSON.parse(body!)).toMatchObject({
        kind: 'plan_output.v1',
        jobTaskId: readTasks().find(task => task.group)?.id,
        taskIds: tasks.map(task => ({
            planTaskId: task.id, taskId: readTasks().find(row => row.title === task.title)?.id,
        })),
        taskInstructions: expect.stringContaining('completed'),
    });
    await act(async () => publishApproved());
    const reopened = await reopenStarted();
    expect(collectHostText(reopened.tree)).toContain('session.planOutput.startedByYou');
    expect(reopened.findByTestId('plan-card-start')).toBeNull();
    expect(deliveries()).toHaveLength(1);
});

it.each([
    { scenario: 'Wait for turn', allOutside: false, steerAvailable: true },
    { scenario: 'Wait for turn with a stale terminal permission veto', allOutside: false, steerAvailable: false },
    { scenario: 'all steps picked for You', allOutside: true, steerAvailable: true },
])('starts only the lead’s steps after native approval ($scenario)', async ({ allOutside, steerAvailable }) => {
    const graph = [{ id: 'lead', title: 'Build the project' }, { id: 'outside', title: 'Check the paperwork' }];
    const { screen, sessionId, respondToPermission, pending, deliveries, readTasks } =
        await renderPlan({ graph, receiveReferences: true });
    storage.setState(state => ({
        settings: { ...state.settings, sessionBusySteerSendPolicy: 'server_pending' },
    }));
    const currentSession = storage.getState().sessions[sessionId]!;
    storage.getState().applySessions([{
        ...currentSession, thinking: true, thinkingAt: Date.now(),
        agentState: {
            ...currentSession.agentState,
            capabilities: {
                inFlightSteerSupported: true,
                inFlightSteerAvailable: steerAvailable,
                ...(steerAvailable ? {} : { inFlightSteerUnavailableReason: 'unsafe_window' as const }),
            },
        },
    }]);
    const outside = allOutside ? ['outside', 'lead'] : ['outside'];
    for (const stepId of outside) {
        await screen.pressByTestIdAsync(`plan-step-agent:${stepId}`);
        await waitForHomeGovernance(() => expect(screen.findByTestId('plan-step-agent-option:person:owner')).toBeTruthy());
        await screen.pressByTestIdAsync('plan-step-agent-option:person:owner');
        await waitForHomeGovernance(() => {
            const trigger = screen.findByTestId(`plan-step-agent:${stepId}`);
            expect(trigger).not.toBeNull();
            expect(screen.getTextContent(trigger!)).toContain('shareSheet.you');
            expect(screen.findByTestId('plan-step-agent-option:person:owner')).toBeNull();
        });
    }
    let approve!: () => void;
    respondToPermission.mockImplementationOnce(() => new Promise<void>(resolve => { approve = resolve; }));
    let pressing!: Promise<void>;
    await act(async () => { pressing = screen.findByTestId('plan-card-start')!.props.onPress(); });
    if (allOutside) {
        await act(async () => { await pressing; });
        expect(respondToPermission).not.toHaveBeenCalled();
        expect(deliveries()).toHaveLength(0);
    } else {
        await waitForHomeGovernance(() => expect(respondToPermission).toHaveBeenCalledOnce());
        expect(deliveries()).toHaveLength(0);
        await act(async () => { approve(); await pressing; });
        await waitForHomeGovernance(() => expect(pending.enqueued.size).toBe(1));
        const [row] = pending.enqueued.values();
        expect(row?.requestedAction.kind).toBe('steer_if_active');
        const text = readPlainInputText(row?.content);
        const [command, body] = text.split('\n');
        expect(command).toBe('@happier/plan.adopt');
        const adoption = JSON.parse(body!);
        expect(adoption.tasks.map((task: { id: string }) => task.id)).toEqual(['lead']);
        expect(adoption.taskIds).toHaveLength(1);
        const [reference] = adoption.taskIds;
        expect(reference.planTaskId).toBe('lead');
        expect(readTasks().find(task => task.id === reference.taskId)).toMatchObject({
            title: graph[0]!.title,
            attemptBinding: { sessionId },
        });
        expect(adoption.taskInstructions).toContain('Do only the steps listed here. Leave all other steps in the original plan alone.');
        expect(text).not.toContain('Check the paperwork');
    }
    for (const stepId of outside) {
        expect(readTasks().find(task => task.title === graph.find(step => step.id === stepId)?.title))
            .toMatchObject({ owner: 'owner' });
    }
});

it('waits for a retained native answer to be applied before handing off its Task links', async () => {
    const { screen, respondToPermission, publishApproved, pending, deliveries } =
        await renderPlan({ graph: tasks, receiveReferences: true });
    respondToPermission.mockResolvedValueOnce('waiting');
    await screen.pressByTestIdAsync('plan-card-start');
    expect(deliveries()).toHaveLength(0);
    await act(async () => publishApproved());
    await waitForHomeGovernance(() => expect(pending.enqueued.size, JSON.stringify({
        requests: homes.requests.map(({ method, path }) => [method, path]),
    })).toBe(1));
});

it.each([false, true])('finds the original job on a revised card (completed on reload: %s)', async (answered) => {
    const { screen, openLaterOffer, readTasks } = await renderPlan({ graph: tasks });
    await screen.pressByTestIdAsync('plan-card-save');
    const before = readTasks();
    if (answered) await screen.unmount();
    const later = await openLaterOffer('later-plan', [{ id: 'new', title: 'Review the revised plan' }],
        { root: 'native-plan-request', ...(answered ? { answered: true } : {}) });
    await waitForHomeGovernance(() => expect(later.findByTestId('plan-task-save-compare')).toBeTruthy());
    expect(readTasks()).toEqual(before);
    expect(later.findByTestId('plan-card-save')).toBeNull();
});

it('saves a chain first saved on its second offer and gives an independent later offer its own job', async () => {
    const { screen, openLaterOffer, readTasks } = await renderPlan({ graph: tasks });
    await screen.unmount();
    const second = await openLaterOffer('second-offer', tasks, { root: 'native-plan-request' });
    await waitForHomeGovernance(() => expect(second.findByTestId('plan-card-save')).toBeTruthy());
    await second.pressByTestIdAsync('plan-card-save');
    const firstJob = readTasks().find(row => !row.parentId);
    expect(firstJob).toBeDefined();
    await second.unmount();

    const third = await openLaterOffer('third-offer', tasks, { root: 'native-plan-request' });
    await waitForHomeGovernance(() => expect(third.findByTestId('plan-task-save-open')).toBeTruthy());
    expect(readTasks().filter(row => !row.parentId).map(row => row.id)).toEqual([firstJob!.id]);
    await third.unmount();

    const afterApproval = await openLaterOffer('independent-offer', tasks);
    await waitForHomeGovernance(() => expect(afterApproval.findByTestId('plan-card-save')).toBeTruthy());
    await afterApproval.pressByTestIdAsync('plan-card-save');
    expect(readTasks().filter(row => !row.parentId)).toHaveLength(2);
});

it('keeps Start successful and retries only the Task links under the same identity', async () => {
    const { startBesideRow, respondToPermission, deliveries, pending, refuseReferences } =
        await renderPlan({ graph: tasks, offered: true, receiveReferences: true, revisesPlanRequestId: 'first-native-plan' });
    refuseReferences(true);
    const screen = await startBesideRow();
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-task-links-retry')).toBeTruthy());
    expect(collectHostText(screen.tree)).toContain('session.planOutput.youStarted');
    expect(screen.findByTestId('plan-card-start')).toBeNull();
    expect(taskWrites()).toHaveLength(2);
    refuseReferences(false);
    await screen.pressByTestIdAsync('plan-task-links-retry');
    await waitForHomeGovernance(() => expect(pending.enqueued.size, JSON.stringify({
        requests: homes.requests.map(({ method, path }) => [method, path]),
    })).toBe(1));
    expect(screen.findByTestId('plan-task-links-retry')).toBeNull();
    expect(deliveries().map(entry => entry.input)).toEqual([
        expect.objectContaining({ localId: 'plan-native-start:native-plan-request' }),
        expect.objectContaining({ localId: 'plan-native-start:native-plan-request' }),
    ]);
    expect(readPlainInputText(z.object({ content: z.unknown() }).parse(deliveries()[0]!.input).content)).toBe(readPlainInputText(z.object({ content: z.unknown() }).parse(deliveries()[1]!.input).content));
    expect(respondToPermission).toHaveBeenCalledTimes(1);
    expect(taskWrites()).toHaveLength(2);
});

it.each(['delivered', 'undelivered'] as const)('clears a Task link conflict only for delivered text (stored as %s)', async delivery => {
    const { startBesideRow, deliveries, arrivalReads, storeReferences, refuseReferences, conflictOnReferences } =
        await renderPlan({ graph: tasks, offered: true, receiveReferences: true });
    refuseReferences(true);
    const screen = await startBesideRow();
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-task-links-retry')).toBeTruthy());
    storeReferences(delivery === 'delivered');
    conflictOnReferences();
    await screen.pressByTestIdAsync('plan-task-links-retry');
    await waitForHomeGovernance(() => expect(arrivalReads()).toHaveLength(1));
    await waitForHomeGovernance(() => expect(Boolean(screen.findByTestId('plan-task-links-retry'))).toBe(delivery === 'undelivered'));
    expect(deliveries()).toHaveLength(2);
});

it('shows the refusal reason after Send again conflicts and the input is absent', async () => {
    const { startBesideRow, deliveries, refuseReferences, conflictOnReferences } =
        await renderPlan({ graph: tasks, offered: true, receiveReferences: true });
    refuseReferences(true);
    const screen = await startBesideRow();
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-task-links-retry')).toBeTruthy());
    conflictOnReferences();
    await screen.pressByTestIdAsync('plan-task-links-retry');
    await waitForHomeGovernance(() => expect(deliveries()).toHaveLength(2));
    await waitForHomeGovernance(() => expect(collectHostText(screen.tree))
        .toContain('session.pendingMessages.admissionRejected.idempotencyConflict'));
    expect(screen.findByTestId('plan-task-links-retry')).toBeTruthy();
});

it.each([false, true])('uses the delivered addresses to finish three dependent Tasks as the lead Session (tool offer: %s)', async offer => {
    const graph = [...tasks, { id: 'report', title: 'Report the result', blockedBy: ['verify'] }];
    const { screen, serverId, pending, readTasks, mountOffer } = await renderPlan({ graph, receiveReferences: true, offer });
    await screen.pressByTestIdAsync('plan-card-start');
    await waitForHomeGovernance(() => expect(pending.enqueued.size, JSON.stringify({
        requests: homes.requests.map(({ method, path }) => [method, path]),
    })).toBe(1));
    const [row] = pending.enqueued.values();
    const { taskIds, jobTaskId } = JSON.parse(readPlainInputText(row?.content).split('\n').at(-1)!) as
        { taskIds: { planTaskId: string; taskId: string }[]; jobTaskId: string };
    const execute = createFrontDoorActionExecute();
    const context = { surface: 'agent', authority: 'account_automation', serverId, defaultSessionId: 'lead-session',
        approvalProfileId: null, actionCaller: { kind: 'session', sessionId: 'lead-session', starterDepth: 0, turnDepth: 0 } } as const;
    async function read(taskId: string) {
        const result = await execute('tasks.internal.read', { taskId }, context);
        expect(result).toMatchObject({ ok: true });
        if (!result.ok) throw new Error(result.error);
        const value = InternalTaskReadOutputSchema.parse(result.result);
        if (value.status !== 'applied') throw new Error(`Could not open ${taskId}`);
        return value;
    }
    const ids = graph.map(task => taskIds.find(link => link.planTaskId === task.id)!.taskId);
    expect((await read(ids[1]!)).todo.readiness?.ready).toBe(false);
    expect((await read(ids[2]!)).todo.readiness?.ready).toBe(false);
    for (const [index, taskId] of ids.entries()) {
        let { todo, scope } = await read(taskId);
        if (index === 0) {
            expect(todo.attemptBinding).toEqual({ sessionId: 'lead-session' });
        } else {
            expect(todo.readiness?.ready).toBe(true);
            expect(await execute.confirmed('tasks.internal.transition', {
                taskId, scope, expectedVersion: todo.version, state: 'started', claim: { kind: 'take' },
            }, context)).toMatchObject({ ok: true, result: { status: 'applied', todo: { attemptBinding: { sessionId: 'lead-session' } } } });
            ({ todo, scope } = await read(taskId));
        }
        expect(await execute.confirmed('tasks.internal.transition', {
            taskId, scope, expectedVersion: todo.version, state: 'completed', claim: { kind: 'result' },
        }, context)).toMatchObject({ ok: true, result: { status: 'applied', todo: { state: 'completed' } } });
    }
    expect(readTasks().filter(task => task.parentId === jobTaskId)).toHaveLength(3);
    const children = await Promise.all(ids.map(read));
    expect(children.map(child => child.todo.readiness)).toEqual(ids.map(() => ({ ready: false, reason: 'task_terminal' })));
    const listed = await execute('tasks.internal.list', {}, context);
    if (!listed.ok) throw new Error(listed.error);
    const list = InternalTaskListOutputSchema.parse(listed.result);
    if (list.status !== 'ok') throw new Error('Expected the Home’s saved Job and Tasks');
    const { buildTriageJob } = await import('../../../../../../../packages/plugins/triage/src/ui/detail/job/jobModel');
    const { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } = await import('@happier-dev/triage-protocol/v1');
    const job = buildTriageJob(list, { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(jobTaskId) });
    expect(job?.pieces.map(piece => [piece.ref.entryId, piece.state]).sort()).toEqual(ids.map(id => [id, 'completed']).sort());
    expect(job?.pieces.filter(piece => piece.group === 'can_start')).toEqual([]);
    if (offer) expect(collectHostText((await mountOffer()).tree)).toContain('session.planOutput.youStarted');
});

it('lets a shared editor save and start the tool offer without linking or taking their personal Tasks', async () => {
    const { screen, readTasks, pending, replies, mountOffer, credentials: editor } = await renderPlan({ graph: tasks, receiveReferences: true, offer: true, sharedOffer: true });
    const reader = await mountOffer(false);
    for (const action of ['start', 'save', 'edit', 'decline']) {
        expect(reader.findByTestId(`plan-card-${action}`)).toBeNull();
    }
    await screen.pressByTestIdAsync('plan-card-save');
    expect(replies.filter(reply => reply.method.endsWith(':session.planOffer.respond.v1'))).toHaveLength(0);
    expect(readTasks().filter(task => !task.group).map(task => task.title).sort()).toEqual(tasks.map(task => task.title).sort());
    await screen.pressByTestIdAsync('plan-card-start');
    await waitForHomeGovernance(() => expect(pending.enqueued.size).toBe(1));
    expect(replies.filter(reply => reply.method.endsWith(':session.planOffer.respond.v1'))).toHaveLength(2);
    const [row] = pending.enqueued.values();
    expect(row?.localId).toBe('plan-offer-start:published-offer');
    const attempts = homes.requests.filter(request => request.method === 'POST' && request.path === '/v2/sessions/lead-session/pending');
    expect(attempts.map(request => request.token)).toEqual([editor.token]);
    const text = readPlainInputText(row?.content);
    expect(text).toContain('The person started this plan.');
    const input: unknown = JSON.parse(text.split('\n').at(-1)!);
    for (const field of ['taskIds', 'jobTaskId', 'taskInstructions']) expect(input).not.toHaveProperty(field);
    for (const task of readTasks().filter(task => !task.group)) {
        expect(task.state ?? 'unstarted').toBe('unstarted');
        expect(task.attemptBinding).toBeUndefined();
        expect(task.assignee).toBeUndefined();
    }
    const reopened = await mountOffer();
    expect(collectHostText(reopened.tree)).toContain('session.planOutput.youStarted');
    expect(reopened.findByTestId('plan-card-start')).toBeNull();
});

it('binds a begun Task on Save and supplies all three dependency addresses after Wait and Start', async () => {
    const graph = [...tasks, { id: 'report', title: 'Report the result', blockedBy: ['verify'] }];
    const { screen, readTasks, pending, replies, mountOffer, serverId } = await renderPlan({
        graph, receiveReferences: true, offer: true, continuingOffer: true,
    });
    const reader = await mountOffer(false);
    expect(collectHostText(reader.tree)).toContain('Prepared the workspace');
    expect(collectHostText(reader.tree).filter(text => text === 'session.planOutput.agentBegun')).toHaveLength(1);
    for (const action of ['start', 'save', 'wait']) {
        expect(reader.findByTestId(`plan-card-${action}`)).toBeNull();
    }
    expect(taskWrites()).toHaveLength(0);
    expect(replies).toHaveLength(0);

    await screen.pressByTestIdAsync('plan-card-save');
    await waitForHomeGovernance(() => expect(readTasks().find(task => task.title === tasks[0]!.title)).toMatchObject({ state: 'started', attemptBinding: { sessionId: 'lead-session' } }));
    expect(replies).toHaveLength(0);
    expect(pending.enqueued.size).toBe(0);
    await screen.pressByTestIdAsync('plan-card-wait');
    expect(replies.map(reply => reply.params)).toEqual([{ offerId: 'published-offer', decision: 'wait' }]);
    expect(pending.enqueued.size).toBe(0);

    const waiting = await mountOffer();
    expect(waiting.findByTestId('plan-card-wait')).toBeNull();
    await waiting.pressByTestIdAsync('plan-card-start');
    await waitForHomeGovernance(() => expect(pending.enqueued.size).toBe(1));
    expect(replies.map(reply => reply.params)).toEqual([
        { offerId: 'published-offer', decision: 'wait' },
        { offerId: 'published-offer', decision: 'check_start', responseId: expect.any(String) },
        { ...replies[1]?.params as object, decision: 'start' },
    ]);
    const row = [...pending.enqueued.values()][0];
    const text = readPlainInputText(row?.content);
    expect(text).toContain('Continue from the work already begun.');
    const adoption = JSON.parse(text.split('\n').at(-1)!) as {
        begunParts: unknown; taskIds: { planTaskId: string; taskId: string }[];
    };
    expect(adoption).toMatchObject({
        begunParts: [{ taskId: tasks[0]!.id, title: 'Prepared the workspace' }],
        taskIds: graph.map(task => expect.objectContaining({ planTaskId: task.id, taskId: expect.any(String) })),
    });
    const execute = createFrontDoorActionExecute();
    const context = { surface: 'agent', authority: 'account_automation', serverId, defaultSessionId: 'lead-session',
        approvalProfileId: null, actionCaller: { kind: 'session', sessionId: 'lead-session', starterDepth: 0, turnDepth: 0 } } as const;
    async function read(taskId: string) {
        const response = await execute('tasks.internal.read', { taskId }, context);
        if (!response.ok) throw new Error(response.error);
        const value = InternalTaskReadOutputSchema.parse(response.result);
        if (value.status !== 'applied') throw new Error(`Could not open ${taskId}`);
        return value;
    }
    const [begun, next, last] = adoption.taskIds.map(({ taskId }) => taskId);
    expect((await read(next!)).todo.readiness?.ready).toBe(false);
    expect((await read(last!)).todo.readiness?.ready).toBe(false);
    const first = await read(begun!);
    expect(await execute.confirmed('tasks.internal.transition', {
        taskId: begun, scope: first.scope, expectedVersion: first.todo.version, state: 'completed', claim: { kind: 'result' },
    }, context)).toMatchObject({ ok: true, result: { status: 'applied', todo: { state: 'completed' } } });
    expect((await read(next!)).todo.readiness?.ready).toBe(true);
    expect((await read(last!)).todo.readiness?.ready).toBe(false);
});

describe('waking a Session before answering its plan offer', () => {
    it.each([
        { runtime: 'stopped', decision: 'start' },
        { runtime: 'idle', decision: 'start' },
        { runtime: 'running', decision: 'start' },
        { runtime: 'stopped', decision: 'wait' },
        { runtime: 'stopped', decision: 'decline' },
        { runtime: 'stopped', decision: 'change' },
    ] as const)('answers $decision with a $runtime Session', async ({ runtime, decision }) => {
        const plan = await renderPlan({
            graph: [tasks[0]!, { ...tasks[1]!, details: 'Previous check' }], offer: true, receiveReferences: true,
            offerWake: runtime, continuingOffer: decision === 'wait', realOfferSource: decision === 'start',
        });
        const { screen } = plan;
        const registered = runtime === 'idle' ? createDeferred<void>() : undefined;
        plan.onOfferReply(async ({ params }) => {
            if ((params as { decision: string }).decision === 'check_start') await registered?.promise;
            if ((params as { decision: string }).decision === 'start') {
                expect(plan.computer?.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer.status).toBe('waiting');
                expect(plan.readTasks()).toContainEqual(expect.objectContaining({
                    state: 'started', attemptBinding: { sessionId: 'lead-session' },
                }));
            } else {
                expect(plan.readTasks()).toEqual([]);
            }
            expect(plan.deliveries()).toEqual([]);
        });
        if (decision === 'change') {
            await screen.pressByTestIdAsync('plan-card-edit');
            await act(async () => { screen.changeTextByTestId('plan-card-edit-step-task:verify:title-detail', 'Run the focused check'); });
            await screen.pressByTestIdAsync('plan-card-edit-done');
        } else {
            await screen.pressByTestIdAsync(`plan-card-${decision}`);
        }

        if (runtime !== 'running') {
            await waitForHomeGovernance(() => expect(plan.wakeRequests).toHaveLength(1));
            expect(plan.replies).toEqual([]);
            expect(plan.readTasks()).toEqual([]);
            expect(plan.deliveries()).toEqual([]);
            await act(async () => plan.publishOfferRuntime());
        }
        if (registered) {
            await waitForHomeGovernance(() => expect(plan.replies).toHaveLength(1));
            expect(plan.replies[0]?.params).toMatchObject({ decision: 'check_start' });
            expect(plan.readTasks()).toEqual([]);
            expect(plan.computer?.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer.status).toBe('waiting');
            await act(async () => registered.resolve());
        }
        await waitForHomeGovernance(() => expect(plan.replies).toHaveLength(decision === 'start' ? 2 : 1));
        if (decision === 'start') {
            expect(plan.replies[0]?.params).toEqual({ ...plan.replies[1]?.params as object, decision: 'check_start' });
            expect(plan.computer?.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer.status).toBe('started');
        }
        expect(plan.replies.at(-1)?.params).toEqual({ offerId: 'published-offer', decision,
            ...(decision === 'start' || decision === 'change' ? { responseId: expect.any(String) } : {}) });
        if (decision === 'start' || decision === 'change') {
            await waitForHomeGovernance(() => expect(plan.pending.enqueued.size).toBe(1));
            expect(plan.deliveries()).toHaveLength(1);
        } else {
            expect(plan.deliveries()).toEqual([]);
        }
        expect(plan.readTasks().filter(row => !row.group).map(row => row.title).sort())
            .toEqual(decision === 'start' ? tasks.map(task => task.title).sort() : []);
        expect(plan.wakeRequests).toHaveLength(runtime === 'running' ? 0 : 1);
    });

    it.each([
        { runtime: 'refused', reason: 'errors.sessionHeldByPerson', requests: 1 },
        { runtime: 'offline', reason: 'errors.machineNotAnswering', requests: 0 },
        { runtime: 'guest', reason: refuseSessionMachineNotSharedV1().error, requests: 0 },
    ] as const)('offers Start again with the $runtime wake reason and no saved Tasks', async ({ runtime, reason, requests }) => {
        const plan = await renderPlan({ graph: tasks, offer: true, receiveReferences: true, offerWake: runtime,
            sharedOffer: runtime === 'guest', sameHome: runtime === 'offline', realOfferSource: true });
        await plan.screen.pressByTestIdAsync('plan-card-start');
        await waitForHomeGovernance(() => expect(plan.screen.getTextContent()).toContain(reason));
        expect(plan.screen.getTextContent()).not.toContain('errors.permissionAnswerUnconfirmed');
        expect(plan.screen.findByTestId('plan-card-start')).toBeTruthy();
        expect(plan.screen.findByTestId('plan-card-start')?.props.disabled).not.toBe(true);
        expect(plan.wakeRequests).toHaveLength(requests);
        expect(plan.replies).toEqual([]);
        expect(plan.readTasks()).toEqual([]);
        expect(plan.deliveries()).toEqual([]);
        expect(plan.computer?.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer.status).toBe('waiting');

        if (runtime === 'refused') {
            plan.permitWake();
            await plan.screen.pressByTestIdAsync('plan-card-start');
            await waitForHomeGovernance(() => expect(plan.wakeRequests).toHaveLength(2));
            await act(async () => plan.publishOfferRuntime());
            await waitForHomeGovernance(() => expect(plan.pending.enqueued.size).toBe(1));
            expect(plan.replies).toHaveLength(2);
            expect(plan.readTasks().filter(row => !row.group)).toHaveLength(tasks.length);
            expect(plan.deliveries()).toHaveLength(1);
        }
    });
});

it('sends the entire edited offer once and leaves only Decline on the changed card', async () => {
    const graph = [tasks[0]!, { ...tasks[1]!, details: 'Use the current check', howTested: 'Run the suite', agent: 'lead' }];
    const milestones = [{ title: 'Reviewed change', details: '', retained: 'milestone field' }];
    const { screen, pending, replies, mountOffer, refuseReferences, deliveries } = await renderPlan({
        graph, milestones, watchOut: ['Existing risk'], receiveReferences: true, offer: true,
    });
    await screen.pressByTestIdAsync('plan-card-edit');
    await act(async () => {
        screen.changeTextByTestId('plan-card-edit-step-task:verify:title-detail', 'Run the focused check');
        screen.changeTextByTestId('plan-card-edit-risk-0', 'Updated risk');
    });
    refuseReferences(true);
    await screen.pressByTestIdAsync('plan-card-edit-done');
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-card-retry')).toBeTruthy());
    expect(pending.enqueued.size).toBe(0);
    refuseReferences(false);
    await screen.pressByTestIdAsync('plan-card-retry');
    await waitForHomeGovernance(() => expect(pending.enqueued.size).toBe(1));
    expect(deliveries().map(request => Reflect.get(request.input as object, 'localId')))
        .toEqual(['plan-offer-change:published-offer', 'plan-offer-change:published-offer']);
    expect(replies.filter(reply => reply.method.endsWith(':session.planOffer.respond.v1')).map(reply => reply.params))
        .toEqual([{ offerId: 'published-offer', decision: 'change', responseId: expect.any(String) }]);
    const [row] = pending.enqueued.values();
    expect(row?.localId).toBe('plan-offer-change:published-offer');
    const text = readPlainInputText(row?.content);
    expect(text).toContain('call session_plan_offer again');
    expect(JSON.parse(text.split('\n').at(-1)!)).toEqual({
        summary: 'Prepare the project, then verify the result.', sections: [{ title: 'Details', items: [], retained: 'source field' }],
        tasks: [graph[0], { ...graph[1], details: 'Run the focused check' }], milestones, risks: ['Updated risk'],
        checks: [{ name: 'Review complete', measure: 'All checks green' }], recommendedBackendId: 'claude',
    });
    expect(taskWrites()).toHaveLength(0);
    const reopened = await mountOffer();
    expect(collectHostText(reopened.tree)).toContain('session.planOutput.changed');
    expect(reopened.findByTestId('plan-card-decline')).not.toBeNull();
    for (const action of ['start', 'save', 'edit']) expect(reopened.findByTestId(`plan-card-${action}`)).toBeNull();
    await reopened.pressByTestIdAsync('plan-card-decline');
    expect(replies.filter(reply => reply.method.endsWith(':session.planOffer.respond.v1')).at(-1)?.params)
        .toEqual({ offerId: 'published-offer', decision: 'decline' });
    expect(pending.enqueued.size).toBe(1);
});

it.each(['start', 'change'] as const)('delivers the same %s after the Session records an answer whose RPC reply was lost', async decision => {
    const { screen, pending, mountOffer, replies, deliveries, readTasks } = await renderPlan({
        graph: [tasks[0]!, { ...tasks[1]!, details: 'Previous check' }], receiveReferences: true, offer: true, offerReply: 'lost',
        realOfferSource: decision === 'start',
    });
    if (decision === 'change') {
        await screen.pressByTestIdAsync('plan-card-edit');
        await act(async () => { screen.changeTextByTestId('plan-card-edit-step-task:verify:title-detail', 'My retained edit'); });
        await screen.pressByTestIdAsync('plan-card-edit-done');
    } else await screen.pressByTestIdAsync('plan-card-start');
    expect(pending.enqueued.size).toBe(0);
    expect(readTasks()).toHaveLength(decision === 'start' ? 3 : 0);
    const writes = taskWrites().length;
    await mountOffer();
    await waitForHomeGovernance(() => expect(pending.enqueued.size).toBe(1));
    expect(replies).toHaveLength(decision === 'start' ? 2 : 1);
    expect(taskWrites()).toHaveLength(writes);
    expect(deliveries()).toHaveLength(1);
    const [row] = pending.enqueued.values();
    expect(readPlainInputText(row?.content)).toContain(decision === 'change' ? 'My retained edit' : 'Prepare the project');
});

it('retries an unconfirmed Start with the same response identity and saved payload', async () => {
    const { screen, pending, replies, readTasks } = await renderPlan({
        graph: tasks, receiveReferences: true, offer: true, offerReply: 'lost-before-answer',
    });
    await screen.pressByTestIdAsync('plan-card-start');
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-card-retry')).toBeTruthy());
    const saved = readTasks();
    expect(saved).toHaveLength(3);
    const writes = taskWrites().length;
    await screen.pressByTestIdAsync('plan-card-retry');
    await waitForHomeGovernance(() => expect(pending.enqueued.size).toBe(1));
    expect(replies).toHaveLength(3);
    expect(replies[0]?.params).toEqual({ ...replies[1]?.params as object, decision: 'check_start' });
    expect(replies[2]?.params).toEqual(replies[1]?.params);
    expect(readTasks()).toEqual(saved);
    expect(taskWrites()).toHaveLength(writes);
});

it('keeps the edited Change when a retry returns stale without a status', async () => {
    const { screen, pending, replies } = await renderPlan({
        graph: [tasks[0]!, { ...tasks[1]!, details: 'Previous check' }],
        receiveReferences: true, offer: true, offerReply: 'stale-without-status',
    });
    await screen.pressByTestIdAsync('plan-card-edit');
    await act(async () => { screen.changeTextByTestId('plan-card-edit-step-task:verify:title-detail', 'My retained edit'); });
    await screen.pressByTestIdAsync('plan-card-edit-done');
    // The words stay open and say what went wrong. Only Retry sends them, so Done can't close them unsent.
    expect(screen.findByTestId('plan-card-edit-step-task:verify:title-detail')).toBeTruthy();
    expect(collectHostText(screen.tree)).toContain('errors.permissionAnswerUnconfirmed');
    expect(screen.findHostByTestId('plan-card-edit-done')?.props.accessibilityState).toMatchObject({ disabled: true });
    await screen.pressByTestIdAsync('plan-card-retry');
    expect(replies).toHaveLength(2);
    expect(pending.enqueued.size).toBe(0);
    expect(screen.findByTestId('plan-card-retry')).toBeTruthy();
    await screen.pressByTestIdAsync('plan-card-retry');
    await waitForHomeGovernance(() => expect(pending.enqueued.size).toBe(1));
    expect(replies).toHaveLength(3);
    expect(replies[0]?.params).toMatchObject({ responseId: expect.any(String) });
    expect(replies[1]?.params).toEqual(replies[0]?.params);
    expect(replies[2]?.params).toEqual(replies[0]?.params);
    expect(readPlainInputText([...pending.enqueued.values()][0]?.content)).toContain('My retained edit');
});

it.each([
    ['names the viewer', { accountId: 'owner', profile: null }, 'session.planOutput.startedByYou'],
    ['names a colleague', { accountId: 'sam', accessibility: 'current', profile: { name: 'Sam' } }, 'session.planOutput.youStarted · Sam'],
    ['names nobody it can’t name', { accountId: 'sam', accessibility: 'current', profile: null }, 'session.planOutput.youStarted'],
] as const)('%s on a started offer from its start message', async (_name, sender, words) => {
    const { screen, serverId, sessionId } = await renderPlan({ graph: tasks, receiveReferences: true, offer: true });
    await screen.pressByTestIdAsync('plan-card-start');
    await waitForHomeGovernance(() => expect(collectHostText(screen.tree)).toContain('session.planOutput.youStarted'));
    await act(async () => {
        storage.getState().applyMessages(sessionId, [{
            id: 'start', localId: 'plan-offer-start:published-offer', createdAt: 9, isSidechain: false, role: 'user',
            content: { type: 'text', text: 'Start' }, accountActor: { v: 1, serverId, ...sender },
        } as never]);
    });
    await waitForHomeGovernance(() => expect(collectHostText(screen.tree)).toContain(words));
});

it('reconciles a lost Start input reply against the delivered Home record', async () => {
    const { screen, deliveries, arrivalReads, storeReferences, refuseReferences, conflictOnReferences, replies } =
        await renderPlan({ graph: tasks, receiveReferences: true, offer: true });
    refuseReferences(true);
    await screen.pressByTestIdAsync('plan-card-start');
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-card-retry')).toBeTruthy());
    storeReferences(true);
    conflictOnReferences();
    await screen.pressByTestIdAsync('plan-card-retry');
    await waitForHomeGovernance(() => expect(arrivalReads()).toHaveLength(1));
    await waitForHomeGovernance(() => expect(collectHostText(screen.tree)).toContain('session.planOutput.youStarted'));
    expect(screen.findByTestId('plan-card-retry')).toBeNull();
    expect(deliveries().map(entry => entry.input)).toEqual([
        expect.objectContaining({ localId: 'plan-offer-start:published-offer' }),
        expect.objectContaining({ localId: 'plan-offer-start:published-offer' }),
    ]);
    expect(replies).toHaveLength(2);
    expect(collectHostText(screen.tree)).toContain('session.planOutput.youStarted');
});

it('retries the accepted Start without saving or taking Tasks twice', async () => {
    const plan = await renderPlan({ graph: tasks, receiveReferences: true, offer: true });
    const { screen } = plan;
    plan.conflictOnReferences();
    await screen.pressByTestIdAsync('plan-card-start');
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-card-retry')).toBeTruthy());
    expect(collectHostText(screen.tree)).toContain('session.pendingMessages.admissionRejected.idempotencyConflict');
    expect(plan.pending.enqueued.size).toBe(0);
    expect(plan.readTasks()).toContainEqual(expect.objectContaining({
        state: 'started', attemptBinding: { sessionId: 'lead-session' },
    }));
    const saved = plan.readTasks();
    const writes = taskWrites().length;
    plan.refuseReferences(false);
    const reopened = await plan.mountOffer();
    await reopened.pressByTestIdAsync('plan-card-retry');
    await waitForHomeGovernance(() => expect(plan.pending.enqueued.size).toBe(1));
    expect(plan.replies).toHaveLength(2);
    expect(taskWrites()).toHaveLength(writes);
    expect(plan.readTasks()).toEqual(saved);
    expect(collectHostText(reopened.tree)).toContain('session.planOutput.youStarted');
});

it.each(['Save', 'Take'] as const)('keeps the live source waiting if the Home refuses %s, then starts once from a reopened card', async refusal => {
    const plan = await renderPlan({ graph: tasks, receiveReferences: true, offer: true, realOfferSource: true, refused: refusal === 'Save' });
    if (refusal === 'Take') plan.refuseNextTake();
    const computer = plan.computer!;
    await plan.screen.pressByTestIdAsync('plan-card-start');
    await waitForHomeGovernance(() => {
        const words = plan.screen.getTextContent();
        if (refusal === 'Take') {
            expect(words).toContain('session.planOutput.tasksSavedSentence');
            expect(words).toContain('session.planOutput.tasksUnavailable');
            expect(words).not.toContain('session.planOutput.saveUnsureDetail');
        } else {
            expect(words).toContain('session.planOutput.saveUnsureDetail');
            expect(words.split('session.planOutput.saveUnsure ')).toHaveLength(2);
        }
    });

    expect(computer.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer.status).toBe('waiting');
    expect(readAcpSessionModeIntentFromMetadata(computer.getMetadataSnapshot() ?? {})?.modeId).toBe('plan');
    expect(plan.endedOfferWaits).toEqual([]);
    expect(plan.pending.enqueued.size).toBe(0);
    expect(plan.deliveries()).toEqual([]);
    const savedIds = plan.readTasks().map(row => row.id).sort();
    expect(savedIds).toHaveLength(refusal === 'Take' ? 3 : 0);
    expect(plan.readTasks().filter(row => row.attemptBinding)).toEqual([]);
    expect(plan.didRefuseTake()).toBe(refusal === 'Take');

    await plan.screen.unmount();
    plan.allowTaskBatches();
    const reopened = await plan.mountOffer();
    await waitForHomeGovernance(() => expect(reopened.findByTestId('plan-card-start')?.props.disabled).toBe(false));
    await reopened.pressByTestIdAsync('plan-card-start');
    await waitForHomeGovernance(() => expect(plan.pending.enqueued.size).toBe(1));

    expect(computer.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer.status).toBe('started');
    expect(readAcpSessionModeIntentFromMetadata(computer.getMetadataSnapshot() ?? {})?.modeId ?? null).toBeNull();
    expect(plan.endedOfferWaits).toEqual(['plan-turn']);
    expect(plan.readTasks()).toHaveLength(3);
    if (savedIds.length > 0) expect(plan.readTasks().map(row => row.id).sort()).toEqual(savedIds);
    expect(plan.deliveries()).toHaveLength(1);
    expect(plan.readTasks()).toContainEqual(expect.objectContaining({
        state: 'started', attemptBinding: { sessionId: 'lead-session' },
    }));
});

it('can press Start again when the read-only source check receives no answer', async () => {
    const plan = await renderPlan({ graph: tasks, receiveReferences: true, offer: true, realOfferSource: true, offerReply: 'check-unreached' });
    await plan.screen.pressByTestIdAsync('plan-card-start');
    await waitForHomeGovernance(() => expect(plan.screen.getTextContent()).toContain('session.abortFailed.unreachable'));
    expect(plan.screen.getTextContent()).not.toContain('errors.permissionAnswerUnconfirmed');
    expect(plan.computer?.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer.status).toBe('waiting');
    expect(plan.readTasks()).toEqual([]);
    expect(plan.deliveries()).toEqual([]);
    await plan.screen.pressByTestIdAsync('plan-card-start');
    await waitForHomeGovernance(() => expect(plan.pending.enqueued.size).toBe(1));
    expect(plan.readTasks()).toHaveLength(3);
    expect(plan.endedOfferWaits).toEqual(['plan-turn']);
});

it.each(['decline', 'change'] as const)('gives back only this Start’s Takes when the live offer answers %s during Save', async decision => {
    const plan = await renderPlan({ graph: tasks, receiveReferences: true, offer: true, realOfferSource: true });
    let saved: ReturnType<typeof plan.readTasks> = [];
    let closed: unknown;
    plan.onTaskSaveReply(async () => {
        // The Home can answer a bulk read as well as a write at this URL.
        const rows = plan.readTasks();
        if (saved.length || rows.length === 0) return;
        saved = rows;
        closed = await plan.respondAtSource!({ ...plan.replies[0]!, params: {
            offerId: 'published-offer', decision, responseId: '23ecb70e-093e-4282-85a3-4f4d0a956d7f',
        } });
    });
    await plan.screen.pressByTestIdAsync('plan-card-start');
    await waitForHomeGovernance(() => expect(closed).toMatchObject({ ok: true }));
    expect(saved).toHaveLength(3);
    expect(saved.map(task => task.state)).toEqual(['unstarted', 'unstarted', 'unstarted']);
    expect(saved.every(task => !task.attemptBinding)).toBe(true);
    await waitForHomeGovernance(() => expect(plan.replies).toHaveLength(2));
    expect(plan.computer?.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer.status).toBe(decision === 'decline' ? 'declined' : 'changed');
    expect(plan.endedOfferWaits).toEqual(['plan-turn']);
    expect(plan.replies.map(reply => reply.params)).toEqual([
        expect.objectContaining({ decision: 'check_start' }), expect.objectContaining({ decision: 'start' }),
    ]);
    await waitForHomeGovernance(() => expect(plan.readTasks().every(task => !task.attemptBinding)).toBe(true));
    const final = plan.readTasks();
    expect(final.map(task => task.id)).toEqual(saved.map(task => task.id));
    expect(final.every(task => !task.attemptBinding)).toBe(true);
    expect(final.map((task, i) => task.version - saved[i]!.version).sort()).toEqual([0, 0, 2]);
    for (const [index, task] of final.entries()) {
        const previous = saved[index]!;
        if (task.version === previous.version) continue;
        expect(task.state).toBe('backlog');
        expect(task.assignee).toEqual(previous.assignee);
        expect(task.owner).toEqual(previous.owner);
    }
    expect(plan.deliveries()).toEqual([]);
    expect(plan.pending.enqueued.size).toBe(0);
});

it.each(['waiting', 'changed'] as const)('keeps the revised plan’s Takes when Retry follows a %s offer', async prior => {
    const plan = await renderPlan({ graph: tasks, receiveReferences: true, offer: true, realOfferSource: true, offerReply: 'lost-before-answer' });
    await plan.screen.pressByTestIdAsync('plan-card-start');
    await waitForHomeGovernance(() => expect(plan.screen.findByTestId('plan-card-retry')).toBeTruthy());
    const taken = plan.readTasks().find(task => task.attemptBinding?.sessionId === 'lead-session');
    expect(taken).toBeDefined();
    expect(plan.deliveries()).toEqual([]);

    if (prior === 'changed') {
        await expect(plan.respondAtSource!({ ...plan.replies[0]!, params: {
            offerId: 'published-offer', decision: 'change', responseId: '23ecb70e-093e-4282-85a3-4f4d0a956d7f',
        } })).resolves.toMatchObject({ ok: true });
        expect(plan.computer?.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer.status).toBe('changed');
    }
    await expect(plan.publishRevisedOffer!()).resolves.toEqual({ offerId: 'revision-offer' });
    expect(plan.computer?.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer.revisesOfferId).toBe('published-offer');
    const revision = await plan.mountOffer();
    await revision.pressByTestIdAsync('plan-card-start');
    await waitForHomeGovernance(() => expect(plan.pending.enqueued.size).toBe(1));
    expect(plan.computer?.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer.status).toBe('started');
    expect(plan.readTasks().find(task => task.id === taken?.id)).toMatchObject({
        version: taken?.version, takeReceipt: taken?.takeReceipt,
    });

    await plan.screen.pressByTestIdAsync('plan-card-retry');
    await waitForHomeGovernance(() => expect(collectHostText(plan.screen.tree)).toContain('session.planOutput.overtaken'));
    expect(plan.readTasks().find(task => task.id === taken?.id)).toMatchObject({
        version: taken?.version, attemptBinding: { sessionId: 'lead-session' }, takeReceipt: taken?.takeReceipt,
    });
});

it('keeps the Takes for the same Tasks when another client wins Start', async () => {
    const plan = await renderPlan({ graph: tasks, receiveReferences: true, offer: true, realOfferSource: true });
    plan.onOfferReply(async request => {
        if ((request.params as { decision: string }).decision !== 'start') return;
        expect(plan.readTasks()).toHaveLength(3);
        expect(plan.readTasks()).toContainEqual(expect.objectContaining({
            state: 'started', attemptBinding: { sessionId: 'lead-session' },
        }));
        await expect(plan.respondAtSource!({ ...request, params: {
            offerId: 'published-offer', decision: 'start', responseId: '23ecb70e-093e-4282-85a3-4f4d0a956d7f',
        } })).resolves.toMatchObject({ ok: true });
    });
    await plan.screen.pressByTestIdAsync('plan-card-start');
    expect(plan.computer?.getAgentStateSnapshot()?.waitingSessionPlanOfferV1?.offer.status).toBe('started');
    expect(plan.endedOfferWaits).toEqual(['plan-turn']);
    expect(plan.readTasks()).toHaveLength(3);
    expect(plan.readTasks()).toContainEqual(expect.objectContaining({
        state: 'started', attemptBinding: { sessionId: 'lead-session' },
    }));
    expect(plan.deliveries()).toEqual([]);
    expect(plan.pending.enqueued.size).toBe(0);
});

it('leaves no Tasks, Takes or Bot input when another client replaces the offer', async () => {
    const plan = await renderPlan({
        graph: [tasks[0]!, { id: 'verify', title: 'Verify the result' }],
        offer: true,
    });
    const { screen, serverId } = plan;
    await screen.pressByTestIdAsync('plan-step-agent:verify');
    await act(async () => {
        const bot = createSessionListRenderableSessionFixture({
            id: 'review-bot', serverId, active: true,
            metadata: { path: '/project', name: 'Review Bot', bot: { kind: 'bot' } },
        });
        storage.getState().applyServerScopedSessionListRows(serverId, [bot], { source: 'ordinary', mode: 'append' });
    });
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-step-agent-option:bot:review-bot')).toBeTruthy());
    await screen.pressByTestIdAsync('plan-step-agent-option:bot:review-bot');
    await waitForHomeGovernance(() => expect(collectHostText(screen.tree)).toContain('Review Bot'));

    plan.replaceOffer();
    await screen.pressByTestIdAsync('plan-card-start');
    await waitForHomeGovernance(() => expect(collectHostText(screen.tree)).toContain('session.planOutput.overtaken'));
    expect(plan.replies.map(reply => reply.params)).toEqual([
        { offerId: 'published-offer', decision: 'check_start', responseId: expect.any(String) },
    ]);
    expect(plan.readTasks()).toEqual([]);
    expect(taskWrites()).toEqual([]);
    expect(plan.pending.enqueued.size).toBe(0);
    expect(homes.requests.filter(request => request.method === 'POST' && request.path.includes('/actions/'))).toEqual([]);
});

it('leaves no Tasks when another client already started the offer', async () => {
    const { screen, pending, readTasks } = await renderPlan({ graph: tasks, receiveReferences: true, offer: true, offerReply: 'started-elsewhere' });
    await screen.pressByTestIdAsync('plan-card-start');
    await waitForHomeGovernance(() => expect(collectHostText(screen.tree)).toContain('session.planOutput.youStarted'));
    expect(pending.enqueued.size).toBe(0);
    expect(readTasks()).toEqual([]);
    expect(taskWrites()).toEqual([]);
});

it.each([false, true])('sends the Agent the person picked along with their changed words (Session offer: %s)', async offer => {
    const graph = [{ ...tasks[0]!, agent: 'at_start' }, { ...tasks[1]!, details: 'Use the current check', agent: 'lead' }];
    const { screen, respondToPermission, pending } = await renderPlan({ graph, offer, receiveReferences: offer });
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-step-agent:prepare')).toBeTruthy());
    await screen.pressByTestIdAsync('plan-step-agent:prepare');
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-step-agent-option:lead')).toBeTruthy());
    await screen.pressByTestIdAsync('plan-step-agent-option:lead');
    await waitForHomeGovernance(() => expect(collectHostText(screen.tree)).not.toContain('session.planOutput.chosenAtStart'));
    await screen.pressByTestIdAsync('plan-card-edit');
    await act(async () => { screen.changeTextByTestId(`plan-card-edit-step-${offer ? 'task:verify:title' : 'task-verify'}-detail`, 'Run the focused check'); });
    await screen.pressByTestIdAsync('plan-card-edit-done');
    await waitForHomeGovernance(() => expect(offer ? pending.enqueued.size : respondToPermission.mock.calls.length).toBe(1));
    const answer = offer ? readPlainInputText([...pending.enqueued.values()][0]?.content) : respondToPermission.mock.calls[0]?.[0].reason ?? '';
    expect(JSON.parse(answer.slice(answer.indexOf('{'))).tasks).toEqual([
        { ...graph[0], agent: 'lead' }, { ...graph[1], details: 'Run the focused check' },
    ]);
});

it.each([false, true])('repair F shows and changes the authored agent before saving (Session offer: %s)', async offer => {
    const graph = [{ ...tasks[0]!, agent: 'at_start' }, { ...tasks[1]!, agent: 'lead' }];
    const { screen, readTasks } = await renderPlan({ graph, offer });
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-step-agent:prepare')).toBeTruthy());
    // The plan itself gives the second step to this chat, so there is nothing to choose.
    expect(screen.findByTestId(`plan-step-agent:${tasks[1]!.id}`)).toBeNull();
    expect(collectHostText(screen.tree)).toContain('session.planOutput.chosenAtStart');
    await screen.pressByTestIdAsync('plan-step-agent:prepare');
    await waitForHomeGovernance(() => expect(screen.findByTestId('plan-step-agent-option:lead')).toBeTruthy());
    await screen.pressByTestIdAsync('plan-step-agent-option:lead');
    await waitForHomeGovernance(() => expect(collectHostText(screen.tree)).not.toContain('session.planOutput.chosenAtStart'));
    // What the person picked can be taken back.
    expect(screen.findByTestId('plan-step-agent:prepare')).toBeTruthy();
    await screen.pressByTestIdAsync('plan-card-save');
    await waitForHomeGovernance(() => expect(readTasks().find(row => row.title === graph[0]!.title)?.planWorker?.agent)
        .toBe('lead'));
});

describe('accepted Session plan start recovery', () => {
    it('folds a reloaded plan without listing the lead Session as a returning worker', async () => {
        const original = await renderPlan({ graph: tasks, offer: true, continuingOffer: true, receiveReferences: true });
        await original.screen.pressByTestIdAsync('plan-card-save');
        await waitForHomeGovernance(() => expect(original.readTasks().map(row => row.title)).toEqual(expect.arrayContaining(tasks.map(task => task.title))));
        const retainedTaskRows = original.readTaskRows().map(row => {
            if (row.key === 'todo.index' || !row.value) return row;
            const todo = TodoItemV1StoredSchema.parse(JSON.parse(Buffer.from(row.value, 'base64').toString('utf8')).v);
            if (!tasks.some(task => task.title === todo.title)) return row;
            const { attemptBinding: _attemptBinding, ...stored } = todo;
            const sessionId = todo.title === tasks[0]!.title ? original.sessionId : 'outside-session';
            const settled = TodoItemV1StoredSchema.parse({
                ...stored, state: 'ready_for_review', assignee: { kind: 'session', sessionId: 'earlier-session' },
                settledClaim: { attempt: { sessionId }, expectedVersion: row.version },
            });
            return { ...row, version: row.version + 1,
                value: Buffer.from(JSON.stringify({ t: 'plain', v: settled })).toString('base64') };
        });
        await original.screen.unmount();

        const reopened = await renderPlan({ graph: tasks, offer: true, startedOffer: true, retainedTaskRows });
        await act(async () => { reopened.setHistoryLoaded(true); });
        await waitForHomeGovernance(() => {
            expect(reopened.screen.getTextContent()).toContain('tools.fullView.show');
            expect(reopened.screen.getTextContent()).toContain('sessionWork.cameBack.person.cameBack');
            const assignments = reopened.screen.findAll(node => typeof node.props.testID === 'string'
                && node.props.testID.startsWith('plan-step-assignment:'));
            expect([...new Set(assignments.map(node => node.props.testID))]).toEqual(['plan-step-assignment:task:verify:title']);
        });
    });

    async function pickUnavailableBot(plan: Awaited<ReturnType<typeof renderPlan>>, stepId: string) {
        const { screen, serverId } = plan;
        await screen.pressByTestIdAsync(`plan-step-agent:${stepId}`);
        await act(async () => {
            storage.getState().applyServerScopedSessionListRows(serverId, [createSessionListRenderableSessionFixture({
                id: 'review-bot', serverId, active: true,
                metadata: { path: '/project', name: 'Review Bot', bot: { kind: 'bot' } },
            })], { source: 'ordinary', mode: 'append' });
        });
        await waitForHomeGovernance(() => expect(screen.findByTestId('plan-step-agent-option:bot:review-bot')).toBeTruthy());
        await screen.pressByTestIdAsync('plan-step-agent-option:bot:review-bot');
    }

    it('sends independent lead work and keeps a refused gift from overwriting a later Take', async () => {
        const plan = await renderPlan({
            graph: [tasks[0]!, { id: 'verify', title: 'Verify the result' }],
            offer: true, receiveReferences: true, refuseGiftForTitle: 'Verify the result',
        });
        await plan.screen.pressByTestIdAsync('plan-step-agent:verify');
        await waitForHomeGovernance(() => expect(plan.screen.findByTestId('plan-step-agent-option:person:owner')).toBeTruthy());
        await plan.screen.pressByTestIdAsync('plan-step-agent-option:person:owner');
        await waitForHomeGovernance(() => {
            const trigger = plan.screen.findByTestId('plan-step-agent:verify')!;
            expect(plan.screen.getTextContent(trigger)).toContain('shareSheet.you');
        });
        await plan.screen.pressByTestIdAsync('plan-card-start');
        await waitForHomeGovernance(() => expect(plan.screen.getTextContent()).toContain('session.planOutput.youStarted'));
        expect(plan.pending.enqueued.size).toBe(1);
        const text = readPlainInputText(plan.pending.enqueued.get('plan-offer-start:published-offer')?.content);
        expect(text).toContain(tasks[0]!.title);
        expect(text).not.toContain('Verify the result');
        expect(plan.screen.findByTestId('plan-card-retry')).toBeNull();
        expect(plan.screen.getTextContent()).toContain('session.planOutput.saveUnsure');
        const retryId = 'plan-step-assignment-retry:task:verify:title';
        expect(plan.screen.findByTestId(retryId)).toBeTruthy();

        const task = plan.readTasks().find(row => row.title === 'Verify the result')!;
        const taken = await createFrontDoorActionExecute().confirmed('tasks.internal.transition', {
            taskId: task.id, expectedVersion: task.version, state: 'started',
            claim: { kind: 'take', attemptBinding: { sessionId: 'other-session' }, takeKey: 'other-start' },
        }, { surface: 'ui', serverId: plan.serverId });
        expect(taken).toMatchObject({ ok: true, result: { status: 'applied' } });
        const held = plan.readTasks().find(row => row.id === task.id);
        await plan.screen.pressByTestIdAsync(retryId);
        await waitForHomeGovernance(() => expect(plan.screen.getTextContent()).toContain('session.planOutput.stepTaken'));
        expect(plan.readTasks().find(row => row.id === task.id)).toEqual(held);
        expect(plan.deliveries()).toHaveLength(1);
    });

    it('answers the Start task question after remount and releases once', async () => {
        const plan = await renderPlan({
            graph: [{ ...tasks[0]!, about: planTestIssue }, tasks[1]!],
            offer: true, receiveReferences: true, looseIssueTasks: true,
        });
        await plan.screen.pressByTestIdAsync('plan-card-start');
        const choiceId = 'plan-task-save-choice:loose-two';
        await waitForHomeGovernance(() => expect(plan.screen.findByTestId(choiceId)).toBeTruthy());
        await plan.screen.unmount();

        const reopened = await plan.mountOffer();
        await reopened.pressByTestIdAsync('plan-card-start');
        await waitForHomeGovernance(() => expect(reopened.findByTestId(choiceId)).toBeTruthy());
        await reopened.pressByTestIdAsync(choiceId);
        await waitForHomeGovernance(() => expect(plan.readTasks().find(task => task.id === 'loose-two')?.parentId).toBeTruthy());
        await reopened.pressByTestIdAsync('plan-card-start');
        await waitForHomeGovernance(() => expect(plan.pending.enqueued.size).toBe(1));
        expect(plan.deliveries()).toHaveLength(1);
        expect(plan.replies.map(reply => (reply.params as { decision: string }).decision)).toEqual(
            ['check_start', 'check_start', 'check_start', 'start'],
        );
    });

    it('shows Started on a public transcript with an accepted offer', async () => {
        const plan = await renderPlan({ graph: tasks, offer: true, startedOffer: true, publicLink: true });
        await act(async () => { plan.setHistoryLoaded(true); });
        expect(plan.screen.getTextContent()).toContain('session.planOutput.youStarted');
        expect(plan.screen.findByTestId('plan-card-retry')).toBeNull();
    });

    it('shows a continuing offer’s queued Start until the message arrives after reload', async () => {
        const original = await renderPlan({ graph: tasks, offer: true, continuingOffer: true, receiveReferences: true });
        const localId = 'plan-offer-start:published-offer';
        await original.screen.pressByTestIdAsync('plan-card-start');
        await waitForHomeGovernance(() => expect(original.pending.enqueued.get(localId)).toBeDefined());
        const queuedText = readPlainInputText(original.pending.enqueued.get(localId)?.content);
        await original.screen.unmount();

        const plan = await renderPlan({ sessionId: 'queued-plan-lead', graph: tasks, offer: true, startedOffer: true, continuingOffer: true });
        await act(async () => {
            // Publish the admitted Home row at the reader's store boundary on the fresh client.
            storage.getState().applyPendingSnapshot(plan.sessionId, { messages: [createPendingMessageFixture({
                id: localId, localId, source: 'server_pending', text: queuedText, createdAt: 1, updatedAt: 1,
                pendingOutboxScope: { serverId: plan.serverId, accountId: 'owner' },
            })], discarded: [] });
            plan.setHistoryLoaded(true);
        });
        expect(storage.getState().sessionPending[plan.sessionId]?.messages).toEqual([
            expect.objectContaining({ localId, source: 'server_pending' }),
        ]);
        await waitForHomeGovernance(() => expect(plan.screen.getTextContent()).toContain('session.planOutput.startQueued'));
        expect(plan.screen.findByTestId('plan-card-retry')).toBeNull();

        await act(async () => {
            storage.getState().applyMessages(plan.sessionId, [{
                id: 'start', localId, createdAt: 9, isSidechain: false, role: 'user',
                content: { type: 'text', text: queuedText },
            }]);
        });
        await waitForHomeGovernance(() => expect(plan.screen.getTextContent()).toContain('session.planOutput.youStarted'));
        expect(plan.deliveries()).toHaveLength(0);
    });

    it('can release a waiting offer after reload when all steps were given away before a lost Start', async () => {
        const graph = tasks.slice(0, 1);
        const original = await renderPlan({
            graph, offer: true, realOfferSource: true, receiveReferences: true, offerReply: 'lost-before-answer',
        });
        await original.screen.pressByTestIdAsync('plan-step-agent:prepare');
        await waitForHomeGovernance(() => expect(original.screen.findByTestId('plan-step-agent-option:person:owner')).toBeTruthy());
        await original.screen.pressByTestIdAsync('plan-step-agent-option:person:owner');
        await waitForHomeGovernance(() => {
            const trigger = original.screen.findByTestId('plan-step-agent:prepare')!;
            expect(original.screen.getTextContent(trigger)).toContain('shareSheet.you');
        });
        await original.screen.pressByTestIdAsync('plan-card-start');
        await waitForHomeGovernance(() => expect(original.screen.findByTestId('plan-card-retry')).toBeTruthy());
        expect(original.endedOfferWaits).toEqual([]);
        const saved = original.readTasks();
        expect(saved.length).toBeGreaterThan(0);
        const retainedTaskRows = original.readTaskRows();
        await original.screen.unmount();

        const reopened = await renderPlan({ graph, offer: true, realOfferSource: true, receiveReferences: true, retainedTaskRows });
        await act(async () => { reopened.setHistoryLoaded(true); });
        await waitForHomeGovernance(() => expect(reopened.screen.getTextContent()).toContain('session.planOutput.tasksSaved'));
        expect(reopened.screen.findByTestId('plan-card-start')).toBeTruthy();
        await reopened.screen.pressByTestIdAsync('plan-card-start');
        await waitForHomeGovernance(() => expect(reopened.endedOfferWaits).toEqual(['plan-turn']));
        expect(reopened.readTasks()).toEqual(saved);
        expect(reopened.deliveries()).toHaveLength(0);
    });

    it.each([
        { name: 'every step is given away', graph: tasks.slice(0, 1), sendsInput: false },
        { name: 'the lead step waits for a given step', graph: tasks, sendsInput: false },
        { name: 'an independent lead step has no message', graph: [tasks[0]!, { id: 'verify', title: 'Verify the result' }], sendsInput: true },
    ])('restores a cold accepted Start when $name', async ({ graph, sendsInput }) => {
        const original = await renderPlan({ graph, offer: true, receiveReferences: true });
        const given = 'prepare';
        await original.screen.pressByTestIdAsync(`plan-step-agent:${given}`);
        await waitForHomeGovernance(() => expect(original.screen.findByTestId('plan-step-agent-option:person:owner')).toBeTruthy());
        await original.screen.pressByTestIdAsync('plan-step-agent-option:person:owner');
        await waitForHomeGovernance(() => {
            const trigger = original.screen.findByTestId(`plan-step-agent:${given}`)!;
            expect(original.screen.getTextContent(trigger)).toContain('shareSheet.you');
        });
        await original.screen.pressByTestIdAsync('plan-card-start');
        await waitForHomeGovernance(() => expect(original.screen.getTextContent()).toContain('session.planOutput.youStarted'));
        expect(original.deliveries()).toHaveLength(sendsInput ? 1 : 0);
        await original.screen.unmount();

        const plan = await renderPlan({ graph, offer: true, startedOffer: true,
            retainedTaskRows: original.readTaskRows() });
        await act(async () => { plan.setHistoryLoaded(true); });
        await waitForHomeGovernance(() => {
            const text = plan.screen.getTextContent();
            expect(text).toContain('session.planOutput.tasksSaved');
            expect(text).toContain(sendsInput ? 'session.askRecord.unsure' : 'session.planOutput.youStarted');
            if (graph === tasks) expect(text).toContain('session.planOutput.stepWaits');
        });
        expect(plan.screen.findByTestId('plan-card-retry')).toBeNull();
        expect(plan.deliveries()).toHaveLength(0);
    });

    it.each([
        { name: 'only the begun step', graph: tasks, given: 'verify', lead: ['prepare'] },
        { name: 'the begun and independent lead steps', graph: [...tasks, { id: 'report', title: 'Report the result' }],
            given: 'report', lead: ['prepare', 'verify'] },
    ])('continues $name after Wait and Start', async ({ graph, given, lead }) => {
        const plan = await renderPlan({ graph, offer: true, continuingOffer: true, receiveReferences: true });
        await plan.screen.pressByTestIdAsync('plan-card-wait');
        await plan.screen.unmount();

        const waiting = await plan.mountOffer();
        const triggerId = `plan-step-agent:${given}`;
        await waiting.pressByTestIdAsync(triggerId);
        await waitForHomeGovernance(() => expect(waiting.findByTestId('plan-step-agent-option:person:owner')).toBeTruthy());
        await waiting.pressByTestIdAsync('plan-step-agent-option:person:owner');
        await waitForHomeGovernance(() => expect(waiting.getTextContent(waiting.findByTestId(triggerId)!)).toContain('shareSheet.you'));
        await waiting.pressByTestIdAsync('plan-card-start');
        await waitForHomeGovernance(() => expect(waiting.getTextContent()).toContain('session.planOutput.youStarted'));
        expect(plan.deliveries()).toHaveLength(1);
        const text = readPlainInputText(plan.pending.enqueued.get('plan-offer-start:published-offer')?.content);
        expect(text).toContain('Continue from the work already begun.');
        const adoption = JSON.parse(text.split('\n').at(-1)!);
        expect(adoption.tasks).toEqual(lead.map(id => expect.objectContaining({ id })));
        expect(adoption.taskIds).toEqual(lead.map(planTaskId => ({
            planTaskId, taskId: plan.readTasks().find(row => row.title === graph.find(task => task.id === planTaskId)!.title)!.id,
        })));
    });

    it('keeps Start unconfirmed after reload when all saved steps were already begun', async () => {
        const graph = tasks.slice(0, 1);
        const original = await renderPlan({ graph, offer: true, continuingOffer: true, receiveReferences: true });
        await original.screen.pressByTestIdAsync('plan-card-save');
        await waitForHomeGovernance(() => expect(original.readTasks().find(row => row.title === graph[0]!.title)).toMatchObject({
            state: 'started', attemptBinding: { sessionId: 'lead-session' },
        }));
        expect(original.deliveries()).toHaveLength(0);
        await original.screen.unmount();

        const plan = await renderPlan({ graph, offer: true, startedOffer: true, continuingOffer: true, receiveReferences: true,
            retainedTaskRows: original.readTaskRows() });
        await act(async () => { plan.setHistoryLoaded(true); });
        await waitForHomeGovernance(() => {
            const text = plan.screen.getTextContent();
            expect(text).toContain('session.planOutput.tasksSaved');
            expect(text).toContain('session.askRecord.unsure');
        });
        expect(plan.screen.getTextContent()).not.toContain('session.planOutput.youStarted');
        expect(plan.deliveries()).toHaveLength(0);
    });

    it('leaves a cold accepted Start unconfirmed once the transcript has loaded', async () => {
        const plan = await renderPlan({ graph: tasks, offer: true, startedOffer: true });
        expect(plan.screen.findByTestId('plan-card-state')).toBeNull();
        await act(async () => { plan.setHistoryLoaded(true); });
        await waitForHomeGovernance(() => expect(plan.screen.getTextContent()).toContain('session.askRecord.unsure'));
        expect(plan.screen.getTextContent()).not.toContain('session.planOutput.youStarted');
        expect(plan.screen.findByTestId('plan-card-start')).toBeNull();
        expect(plan.screen.findByTestId('plan-card-retry')).toBeNull();
        expect(plan.deliveries()).toHaveLength(0);
    });

    it('shows why a lead step waits when there is no lead input to send', async () => {
        const plan = await renderPlan({ graph: tasks, offer: true, receiveReferences: true, sameHome: true });
        await pickUnavailableBot(plan, 'prepare');
        await plan.screen.pressByTestIdAsync('plan-card-start');
        await waitForHomeGovernance(() => expect(plan.screen.getTextContent()).toContain('session.planOutput.stepWaits'));
        expect(plan.pending.enqueued.size).toBe(0);
        const reopened = await plan.mountOffer();
        expect(reopened.getTextContent()).toContain('session.planOutput.stepWaits');
        expect(reopened.findByTestId('plan-card-retry')).toBeNull();
    });
});
