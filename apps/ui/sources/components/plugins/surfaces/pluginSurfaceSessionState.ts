import { withRequestsHeldByAwayMachine } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { readPendingRequestMachineReachability } from '@/sync/domains/session/pending/readPendingRequestMachineReachability';
import {
    PluginUiDisposeHostResourceRequestV1Schema,
    PluginUiReadSessionRequestV1Schema,
    PluginUiRespondToSessionPermissionRequestV1Schema,
    PluginUiSessionStateV1Schema,
    PluginUiWatchSessionRequestV1Schema,
    type PluginUiHostApiRequestEnvelopeV1,
    type PluginUiJsonValueV1,
    type PluginUiResourceSubscriptionEventV1,
    type PluginUiSessionPermissionAnswerV1,
    type PluginUiSessionStateV1,
} from '@happier-dev/protocol/plugins/ui';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES, isBundledAgentId } from '@happier-dev/agents/agent-ids';
import { resolveAgentExecutionTargetFromSessionMetadata, resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';

import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { AccountEncryptionMaterialUnavailableError } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { shouldRetryError } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { HappyError } from '@/utils/errors/errors';
import { resolveAgentCatalogProjection } from '@/agents/backendCatalog/agentCatalogProjection';
import { readAgentSessionCompactionAvailability, readCurrentProjectedAgentCapabilities } from '@/agents/backendCatalog/currentAgentCapabilities';
import { loadDaemonMergedProjectionCacheEntry, readCachedDaemonMergedProjectionCacheEntry } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { DAEMON_AGENT_CATALOG_SECTIONS } from '@/agents/backendCatalog/agentCatalogSections';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionModelSelectionFromMetadata } from '@/sync/domains/models/readSessionModelSelectionIntent';
import { readExternalSessionLink } from '@/sync/domains/session/external/readExternalSessionLink';
import { readSessionAcceptedWorkspace } from '@/sync/domains/session/sessionAcceptedWorkspace';
import type { EnsureSessionVisibleForRouteResult } from '@/sync/domains/session/sessionRouteHydrationState';
import { readProjectAccountWorkspaceRefs } from '@/sync/domains/workspaces/projectAccountRows';
import { subscribeMachineContributionRegistryProjectionInvalidation } from '@/sync/ops/machineContributionRegistryProjection';
import { readSessionRecordingVisibility, subscribeSessionRecordingVisibility } from '@/sync/store/sessionRecordingVisibility';
import { storage } from '@/sync/domains/state/storageStore';
import { sessionWorkflowRunListFilterId, workflowRunListWindowStoreKey, workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { sync } from '@/sync/sync';
import { serverFetch } from '@/sync/http/client';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import type { Session } from '@/sync/domains/state/storageTypes';
import {
    answerSessionPermission,
    type SessionPermissionAnswerPolicy,
} from '@/sync/ops/sessionPermissionAnswers';
import { listSessionPendingPermissions } from '@/sync/ops/sessionPendingPermissions';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import { readWaitingSessionAnswer } from '@/sync/engine/pending/readWaitingSessionAnswer';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';
import { presentNativePermissionChoiceLabels } from '@/sync/ops/sessionPermissionChoices';
import type { NativePermissionChoicesV1 } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import { NativePermissionChoiceV1Schema } from '@happier-dev/protocol/sessions/permissions/nativeChoicesV1';
import { readSessionExplicitStopV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { SESSION_HOST_LOST_TURN_ISSUE_CODE } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { createAppSessionTranscriptActions } from '@/components/sessions/transcript/source/appSessionTranscriptActions';
import { isTerminalWorkflowRunState, resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { sessionWorkStatusFactsFromStatus } from '@/components/work/status/sessionWorkStatusFacts';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';
import { getSessionName, getSessionStatus } from '@/utils/sessions/sessionUtils';
import { readSessionListRowForServerId, resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { deriveSessionListRenderableHasUnreadMessagesFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { readSessionLatestExternalShareableActivity } from '@/sync/api/session/sessionLatestExternalShareableActivity';
import { derivePendingRequestFlagsFromSession } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { readRunningExecutionRunRosterSnapshot, subscribeExecutionRunActivity } from '@/sync/runtime/executionRuns/executionRunActivityBus';

import { projectPlanWorkflowWorkTasks, projectWorkflowUndoneTaskIds, projectWorkflowWorkActivity } from '@/components/sessions/work/projectWorkflowWorkTasks';
import { writePlanRunPieces } from '@/sync/ops/actions/internalTaskAction';
import { readSessionManagedWorkflowRunFlow } from '@/components/workflows/run/useContextManagedWorkflowRuns';
import { retainRunWindow } from '@/components/workflows/library/workflowLibraryReads';
import { subscribeVisibleWorkflowRunListInvalidation } from '@/sync/domains/workflows/workflowRunListInvalidation';
import { catchUpDeferredWorkflowRuns } from '@/sync/store/hooks';

import { readPluginSessionQuestionTaskAddresses } from './pluginSessionOpenQuestions';
import {
    createPluginSurfaceHostApiError,
    type PluginSurfaceHostApiHandlers,
    type PluginSurfaceHostApiRequestOptions,
} from './createPluginSurfaceHostApi';

/**
 * The mounted plugin UI host's linked-Session capability (r0.42):
 * `readSession`, `watchSession` and `respondToSessionPermission`.
 *
 * It owns no Session state. Lifecycle, runtime and operational state come from
 * the canonical awareness projection (`getSessionStatus`), pending requests
 * from the canonical pending-request owner, the viewer's approval capability
 * from the transcript-interaction owner, and answers go through the one
 * permission-answer owner the Session footer uses. Scope is the mounted
 * Account's own Session store: a plugin reaches exactly the Sessions this
 * client can already open, and nothing else.
 *
 * A watch is the same bounded invalidation signal as a Resource watch; it is
 * delivered through the mount's existing invalidation fan-out, so no second
 * subscription channel or registry exists.
 */

type ProjectedPendingPermission = Readonly<{
    toolName: string;
    turnId?: string;
    source?: string;
    nativeChoices?: NativePermissionChoicesV1;
    canApprove: boolean;
    policy: SessionPermissionAnswerPolicy;
    answers: readonly PluginUiSessionPermissionAnswerV1[];
}>;

type ProjectedSession = Readonly<{
    state: PluginUiSessionStateV1;
    requests: ReadonlyMap<string, ProjectedPendingPermission>;
}>;

function sessionWorkRunWindowKey(sessionId: string, scope: ServerAccountScope) {
    return workflowRunListWindowStoreKey(sessionWorkflowRunListFilterId(sessionId, 'work'), scope);
}

type WorkflowPieceState = NonNullable<NonNullable<PluginUiSessionStateV1['taskClaimFacts']>['workflowPieces']>[number];
type WorkRunRead = { revision: number; undoneTaskIds?: string[]; pieces: WorkflowPieceState[] };
type TerminalWorkflowRun = NonNullable<NonNullable<PluginUiSessionStateV1['taskClaimFacts']>['terminalWorkflowRuns']>[number];

function readSessionWorkRun(
    state: ReturnType<typeof storage.getState>, sessionId: string, scope: ServerAccountScope, runId: string,
) {
    if (readScopedSession(sessionId, scope, state)?.access?.capabilities.readTranscript !== true) return;
    if (!state.workflowRunListWindows[sessionWorkRunWindowKey(sessionId, scope)]?.runIds.includes(runId)) return;
    return state.workflowRunsById[workflowRunStoreKey(runId, scope)]?.summary;
}

function projectSession(storageState: ReturnType<typeof storage.getState>, session: Session, accountScope: ServerAccountScope | null, includeActivity = true,
    terminalSocketRunIds?: ReadonlySet<string>, pendingMessages?: readonly PendingMessage[], includeArchivedStop?: true, terminalWorkflowRuns: TerminalWorkflowRun[] = [],
    workflowPieces: WorkflowPieceState[] = []): ProjectedSession {
    const status = getSessionStatus(session, Date.now(), { vibingIndex: 0 });
    const { awareness } = status;
    const agentId = readSessionPresentationAgentId(session);
    const ownerMetadata = readSessionOwnerMetadataView(session);
    const explicitStop = readSessionExplicitStopV1FromMetadata(ownerMetadata);
    const capabilityAgentId = resolveAgentIdFromSessionMetadata(ownerMetadata);
    const agentTarget = resolveAgentExecutionTargetFromSessionMetadata(ownerMetadata ?? session.metadata, agentId,
        readExternalSessionLink(ownerMetadata ?? session.metadata));
    const acceptedWorkspace = readSessionAcceptedWorkspace(session, accountScope, storageState);
    const cached = readCachedDaemonMergedProjectionCacheEntry({
        sections: ['agentsById'],
        machineId: awareness.workspace?.machineId,
        serverId: accountScope?.serverId,
    });
    const inputs = cached && areServerAccountScopesEqual(cached.accountScope, accountScope)
        && (cached.kind === 'ready' || cached.kind === 'error') ? cached.inputs : null;
    const catalog = agentId === null ? null : resolveAgentCatalogProjection(agentId, {
        enabledAgentIds: [],
        mergedBackendProjectionById: inputs?.mergedBackendProjectionById,
        mergedProviderProjectionById: inputs?.mergedProviderProjectionById,
    });
    const identity = catalog?.identity ?? (catalog?.isBuiltIn && isBundledAgentId(catalog.agentId)
        ? BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[catalog.agentId] : null);
    // The App's own status also says how its rows draw the word; a plugin gets the published fields only.
    const statusFacts = sessionWorkStatusFactsFromStatus(session, status);
    const { state: workState, bucket, tone, attentionType, word, glyph } = resolveWorkStatusTone({ kind: 'session', facts: statusFacts });
    const workStatus: PluginUiSessionStateV1['workStatus'] = { state: workState, bucket, tone, attentionType, word, ...(glyph ? { glyph } : {}) };
    const archivedStop = includeArchivedStop && workState === 'archived'
        ? resolveWorkStatusTone({ kind: 'session', facts: statusFacts, describeArchivedStop: true })
        : undefined;
    const hostLostAt = session.lastRuntimeIssue?.code === SESSION_HOST_LOST_TURN_ISSUE_CODE ? session.lastRuntimeIssue.occurredAt : undefined;
    const machineReachability = readPendingRequestMachineReachability(storageState, session, accountScope?.serverId, accountScope);
    const asking = withRequestsHeldByAwayMachine(session, machineReachability === 'unreachable');
    const questionPending = derivePendingRequestFlagsFromSession(asking).hasPendingUserActionRequests;
    const questionTaskAddresses = questionPending && accountScope
        ? readPluginSessionQuestionTaskAddresses(storageState, asking, accountScope, readSessionRecordingVisibility())
        : undefined;
    const finishedRuns = accountScope
        ? readRunningExecutionRunRosterSnapshot({ serverId: accountScope.serverId, sessionId: session.id }).finishedRuns
        : undefined;
    const terminalRunIds = finishedRuns?.length
        ? new Set([...terminalSocketRunIds ?? [], ...finishedRuns.map(run => run.runId)])
        : terminalSocketRunIds;
    const requests = new Map<string, ProjectedPendingPermission>();
    const pendingPermissions: PluginUiSessionStateV1['pendingPermissions'][number][] = [];
    for (const pending of listSessionPendingPermissions(session, accountScope, undefined, machineReachability)) {
        // Like the shared answers, an Agent's own choices are offered only to a viewer who may give them, in the App's words.
        const offered = pending.canApprove ? pending.nativeChoices : undefined;
        const labels = offered ? presentNativePermissionChoiceLabels(offered.choices) : [];
        const waiting = pendingMessages && pending.canApprove && accountScope && readWaitingSessionAnswer(pendingMessages, {
            id: pending.requestId, turnId: pending.turnId,
        }, accountScope) !== null;
        requests.set(pending.requestId, {
            toolName: pending.toolName,
            ...(pending.turnId ? { turnId: pending.turnId } : {}),
            ...(pending.source ? { source: pending.source } : {}),
            ...(pending.nativeChoices !== undefined ? { nativeChoices: pending.nativeChoices } : {}),
            canApprove: pending.canApprove,
            policy: pending.policy,
            answers: pending.answers,
        });
        pendingPermissions.push({
            requestId: pending.requestId,
            toolName: pending.toolName,
            summary: pending.summary,
            ...(pending.command ? { command: pending.command } : {}),
            ...(pending.createdAtMs !== undefined ? { createdAtMs: pending.createdAtMs } : {}),
            answers: [...pending.answers],
            ...(offered !== undefined ? { nativeChoices: { ...offered, choices: offered.choices.map((choice, index) => ({ ...choice, label: labels[index]! })) } } : {}),
            ...(pending.nativeChoiceAvailability ? { nativeChoiceAvailability: [...pending.nativeChoiceAvailability] } : {}),
            ...(pending.permissionOwnerLabel ? { permissionOwnerLabel: pending.permissionOwnerLabel } : {}),
            ...(waiting ? { waiting: true } : {}),
        });
    }
    const state = PluginUiSessionStateV1Schema.parse({
        sessionId: session.id,
        compaction: readAgentSessionCompactionAvailability({ agentId: capabilityAgentId, metadata: ownerMetadata,
            currentAgentCapabilities: cached?.kind === 'ready' ? readCurrentProjectedAgentCapabilities({
                projection: inputs?.pluginProjectionV2, agentId: capabilityAgentId,
            }) : null }),
        ...(accountScope ? { serverId: accountScope.serverId } : {}),
        ...(agentTarget ? { agentTarget } : {}),
        ...(acceptedWorkspace ? { acceptedWorkspace } : {}),
        title: getSessionName(session, accountScope?.serverId),
        ...(catalog ? { agent: {
            agentId: catalog.agentId,
            displayName: catalog.title,
            ...(identity ? { brand: { pluginId: identity.pluginId } } : {}),
        } } : {}),
        lifecycle: awareness.lifecycle,
        runtime: awareness.runtime,
        ...(hostLostAt === undefined && !questionPending && !terminalRunIds?.size && !terminalWorkflowRuns.length && !workflowPieces.length ? {} : { taskClaimFacts: {
            ...(hostLostAt === undefined ? {} : { hostLostAt }),
            ...(questionPending ? { questionPending: true } : {}),
            ...(questionTaskAddresses ? { questionTaskAddresses } : {}),
            ...(terminalRunIds?.size ? { terminalRunIds: [...terminalRunIds] } : {}),
            ...(workflowPieces.length ? { workflowPieces } : {}),
            ...(terminalWorkflowRuns.length ? { terminalWorkflowRuns } : {}),
        } }),
        ...(explicitStop && !('status' in explicitStop) ? { hasExplicitStopHold: true } : {}),
        ...(statusFacts.settled ? { settled: true } : {}),
        operational: awareness.operational.primary,
        workStatus,
        ...(archivedStop?.state === 'stopped' ? { archivedStopWord: archivedStop.word } : {}),
        ...(awareness.workspace ? { workspace: awareness.workspace } : {}),
        pendingPermissions,
        hasUnreadMessages: deriveSessionListRenderableHasUnreadMessagesFromSession(session),
        ...(includeActivity ? { latestActivity: { kind: session.access?.capabilities.readTranscript === true ? 'unavailable' : 'hidden' } } : {}),
    });
    return { state, requests };
}

/** The Session's own model and its source; only the owner view carries them. */
function readSessionChosenModel(session: Session | undefined, agentTarget: PluginUiSessionStateV1['agentTarget']) {
    const metadata = session && readSessionOwnerMetadataView(session);
    return metadata && agentTarget ? readSessionModelSelectionFromMetadata(metadata, buildBackendTargetKeyV2(agentTarget)) : null;
}

function readScopedSession(
    sessionId: string,
    accountScope: ServerAccountScope | null,
    state = storage.getState(),
): Session | undefined {
    const session = state.sessions[sessionId];
    return session && (!accountScope || !session.serverId
        || areServerProfileIdentifiersEquivalent(session.serverId, accountScope.serverId)) ? session : undefined;
}

function digestSessionState(state: PluginUiSessionStateV1): `sha256:${string}` {
    return `sha256:${bytesToHex(sha256(new TextEncoder().encode(stableJsonStringify(state))))}`;
}

function readPayloadRecord(payload: PluginUiJsonValueV1 | undefined): Readonly<Record<string, PluginUiJsonValueV1>> | null {
    return payload && typeof payload === 'object' && !Array.isArray(payload)
        ? payload as Readonly<Record<string, PluginUiJsonValueV1>>
        : null;
}

type ActiveSessionWatch = Readonly<{ release: () => void }>;

export type PluginSurfaceSessionHandlers = Readonly<{
    /** The same exact-Account read without requiring a mounted transport envelope. */
    readSession: (sessionId: string, options?: PluginSurfaceHostApiRequestOptions & Readonly<{
        includeActivity?: boolean;
        includeArchivedStop?: true;
        taskClaimRunIds?: readonly string[];
        includeWaitingAnswer?: true;
    }>) => Promise<PluginUiJsonValueV1>;
    handlers: Required<Pick<
        PluginSurfaceHostApiHandlers,
        'readSession' | 'watchSession' | 'respondToSessionPermission' | 'disposeHostResource'
    >>;
    dispose: () => void;
}>;

export function createPluginSurfaceSessionHandlers(input: Readonly<{
    accountScope: ServerAccountScope | null;
    accountLifetime: ActiveServerAccountScopeLifetime;
    isCurrent: () => boolean;
    /** The mount's one invalidation fan-out, shared with Resource watches. */
    deliver: (event: PluginUiResourceSubscriptionEventV1) => void;
}>): PluginSurfaceSessionHandlers {
    const watches = new Map<string, ActiveSessionWatch>();
    const lifetime = new AbortController();
    const workRunKey = (sessionId: string, runId: string) => JSON.stringify([sessionId, runId]);
    const workRunReads = new Map<string, WorkRunRead>();
    const workRunWatches = new Map<string, { listeners: Set<() => void>; openIfNeeded: () => void; release: () => void }>();
    const readWorkflowClaims = (state: ReturnType<typeof storage.getState>, sessionId: string, runIds: readonly string[] | undefined): TerminalWorkflowRun[] => {
        if (!input.accountScope || !runIds?.length) return [];
        const scope = input.accountScope;
        return [...new Set(runIds)].flatMap(runId => {
            const run = readSessionWorkRun(state, sessionId, scope, runId);
            if (!run || !isTerminalWorkflowRunState(run.state)) return [];
            if (run.workflowCustodyState === 'pending') return [{ runId }];
            const read = workRunReads.get(workRunKey(sessionId, runId));
            return [{ runId, ...(read?.revision === run.revision && read.undoneTaskIds !== undefined
                ? { undoneTaskIds: read.undoneTaskIds } : {}) }];
        });
    };
    const readWorkflowPieces = (state: ReturnType<typeof storage.getState>, sessionId: string, runIds: readonly string[] | undefined): WorkflowPieceState[] => {
        if (!input.accountScope || !runIds?.length) return [];
        const scope = input.accountScope;
        return [...new Set(runIds)].flatMap(runId => {
            const run = readSessionWorkRun(state, sessionId, scope, runId);
            const read = workRunReads.get(workRunKey(sessionId, runId));
            return run ? read?.pieces ?? [] : [];
        });
    };
    const watchWorkRuns = (sessionId: string, runIds: readonly string[], onChange: () => void) => {
        const { accountLifetime } = input;
        const { scope } = accountLifetime;
        const windowKey = sessionWorkRunWindowKey(sessionId, scope);
        let stopWindow: (() => void) | undefined;
        const followSessionAccess = (state: ReturnType<typeof storage.getState>) => {
            if (readScopedSession(sessionId, scope, state)?.access?.capabilities.readTranscript === true) {
                stopWindow ??= retainRunWindow(sessionWorkflowRunListFilterId(sessionId, 'work'), accountLifetime, { complete: true });
            } else {
                stopWindow?.();
                stopWindow = undefined;
            }
        };
        const stopAccess = storage.subscribe(followSessionAccess, { sessions: [sessionId] });
        followSessionAccess(storage.getState());
        const stops = [...new Set(runIds)].map(runId => {
            const key = workRunKey(sessionId, runId);
            let watch = workRunWatches.get(key);
            if (!watch) {
                const listeners = new Set([onChange]);
                let previous = readSessionWorkRun(storage.getState(), sessionId, scope, runId);
                let reading: AbortController | undefined;
                const openWorkHistory = () => {
                    reading?.abort();
                    reading = undefined;
                    const run = previous;
                    if (!run) return;
                    const terminal = isTerminalWorkflowRunState(run.state);
                    if (terminal && run.workflowCustodyState === 'pending') return;
                    const controller = new AbortController();
                    reading = controller;
                    void (async () => {
                        // A materialized summary and its Home wake may arrive together.
                        await Promise.resolve();
                        if (controller.signal.aborted) return;
                        const flow = await readSessionManagedWorkflowRunFlow(runId, accountLifetime, controller.signal, run.revision);
                        if (controller.signal.aborted) return;
                        const pieces = projectPlanWorkflowWorkTasks(runId, sessionId, flow);
                        const priorReturns = new Set(workRunReads.get(key)?.pieces.filter(piece => piece.state === 'returned').map(piece => piece.taskId));
                        const returned = pieces.flatMap(({ taskId, work }) => work?.state === 'returned' && !priorReturns.has(taskId)
                            ? [{ taskId, work }] : []);
                        workRunReads.set(key, {
                            revision: run.revision,
                            pieces: [...projectWorkflowWorkActivity(runId, sessionId, flow), ...pieces]
                                .map(({ taskId, state }) => ({ taskId, state, runId })),
                            ...(terminal ? { undoneTaskIds: projectWorkflowUndoneTaskIds(runId, sessionId, flow) } : {}),
                        });
                        for (const listener of listeners) listener();
                        if (returned.length > 0 && run.ownerAccountId === scope.accountId) {
                            await writePlanRunPieces(accountLifetime, {
                                attempt: { sessionId, runId },
                                change: { kind: 'return', pieces: returned },
                            }, lifetime.signal);
                        }
                    })().catch(() => {
                        // Keep the last readable history, including when its Task write failed.
                    }).finally(() => {
                        if (reading === controller) reading = undefined;
                    });
                };
                const unsubscribe = storage.subscribe(state => {
                    const next = readSessionWorkRun(state, sessionId, scope, runId);
                    if (next === previous) return;
                    const newlyAdmitted = previous === undefined && next !== undefined;
                    const changed = next?.state !== previous?.state || next?.workflowCustodyState !== previous?.workflowCustodyState;
                    previous = next;
                    if (newlyAdmitted) catchUpDeferredWorkflowRuns(accountLifetime, [runId]);
                    if (!next) workRunReads.delete(key);
                    if (changed) openWorkHistory();
                    for (const listener of listeners) listener();
                }, { sessions: [sessionId], workflowRunListWindows: [windowKey], workflowRunsById: [workflowRunStoreKey(runId, scope)] });
                const stopInvalidation = subscribeVisibleWorkflowRunListInvalidation({
                    lifetime: accountLifetime, runId, retainDemand: false,
                    isVisibleWindowLoaded: () => previous !== undefined,
                    readNotCurrent: () => false,
                    invalidate: openWorkHistory,
                });
                watch = {
                    listeners,
                    openIfNeeded: () => {
                        if (!reading && previous && workRunReads.get(key)?.revision !== previous.revision) openWorkHistory();
                    },
                    release: () => {
                        reading?.abort();
                        unsubscribe();
                        stopInvalidation();
                    },
                };
                workRunWatches.set(key, watch);
                if (previous) catchUpDeferredWorkflowRuns(accountLifetime, [runId]);
                openWorkHistory();
            } else {
                watch.listeners.add(onChange);
                watch.openIfNeeded();
            }
            const retained = watch;
            return () => {
                retained.listeners.delete(onChange);
                if (retained.listeners.size > 0) return;
                workRunWatches.delete(key);
                retained.release();
            };
        });
        return () => {
            for (const stop of stops) stop();
            stopAccess();
            stopWindow?.();
        };
    };
    // Retain only validated terminal events received by this Account mount's
    // watches. Rebinding a window should not forget evidence it already read.
    const terminalRunsBySession = new Map<string, Set<string>>();
    const readProjectedSession = (sessionId: string, includeActivity = true, includeWaitingAnswer?: true,
        includeArchivedStop?: true, taskClaimRunIds?: readonly string[]): ProjectedSession | null => {
        const state = storage.getState();
        const session = readScopedSession(sessionId, input.accountScope, state);
        const pendingMessages = includeWaitingAnswer ? state.sessionPending[normalizeSessionId(sessionId)]?.messages : undefined;
        return session ? projectSession(state, session, input.accountScope, includeActivity, terminalRunsBySession.get(sessionId), pendingMessages,
            includeArchivedStop, readWorkflowClaims(state, sessionId, taskClaimRunIds), readWorkflowPieces(state, sessionId, taskClaimRunIds)) : null;
    };
    let disposed = false;

    const refusal = (options?: PluginSurfaceHostApiRequestOptions): PluginUiJsonValueV1 | null => {
        if (disposed || !input.isCurrent()) return createPluginSurfaceHostApiError('stale_surface', ['plugin_surface_retired']);
        if (options?.signal?.aborted) return createPluginSurfaceHostApiError('unavailable', ['aborted']);
        return null;
    };

    const releaseWatch = (subscriptionId: string): void => {
        const watch = watches.get(subscriptionId);
        if (!watch) return;
        watches.delete(subscriptionId);
        watch.release();
    };

    // False is a positively classified terminal absence. Failures never establish absence.
    const hydrateSession = async (sessionId: string, options?: PluginSurfaceHostApiRequestOptions): Promise<boolean> => {
        const scope = input.accountScope;
        if (readScopedSession(sessionId, scope)) return true;
        if (!scope) throw new PluginError({ code: 'unavailable', retryable: false });
        // A linked Session may be outside the client's loaded list window. Use the ordinary exact-Account
        // hydration owner, including its in-flight sharing and currentness checks, before claiming absence.
        const cancellation = mergeAbortSignals([lifetime.signal, options?.signal]);
        let result: EnsureSessionVisibleForRouteResult;
        try {
            result = await runWithServerRequestAuthorityForServerAccountScope({ scope, activeRequest: serverFetch,
                signal: cancellation.signal }, authority => sync.ensureSessionVisibleForMessageRoute(sessionId, {
                    serverId: scope.serverId,
                    authority,
                    scopeCurrentness: () => refusal(options) === null,
                    hydrateMessages: false,
                }));
        } catch (error) {
            // The caller settles retirement/cancellation through the existing refusal owner below.
            if (refusal(options)) return true;
            const code = isPluginError(error) ? error.code
                : error instanceof HappyError || error instanceof AccountEncryptionMaterialUnavailableError
                    ? error.code ?? 'unavailable' : 'unavailable';
            throw new PluginError({ code, retryable: shouldRetryError(error) });
        } finally { cancellation.dispose(); }
        if (refusal(options)) return true;
        if (result.kind === 'available') return true;
        if (result.kind === 'missing' && result.cause !== 'auth_unavailable') return false;
        throw new PluginError({ code: result.errorCode ?? result.cause,
            retryable: true });
    };

    const readSession = async (
        request: Pick<PluginUiHostApiRequestEnvelopeV1, 'payload'>,
        options?: PluginSurfaceHostApiRequestOptions,
    ): Promise<PluginUiJsonValueV1> => {
        const refused = refusal(options);
        if (refused) return refused;
        const parsed = PluginUiReadSessionRequestV1Schema.safeParse(request.payload);
        if (!parsed.success) return createPluginSurfaceHostApiError('invalid_payload', ['session_read_payload_invalid']);
        const available = await hydrateSession(parsed.data.sessionId, options);
        const retiredAfterHydration = refusal(options);
        if (retiredAfterHydration) return retiredAfterHydration;
        if (!available) return null;
        const session = readScopedSession(parsed.data.sessionId, input.accountScope);
        const agentId = session ? readSessionPresentationAgentId(session) : null;
        const machineId = session ? getSessionStatus(session).awareness.workspace?.machineId : null;
        // Built-ins have a local catalog. Installed Agents need the same cold,
        // exact-Account catalog loader used by Session chrome, not an ambient cache.
        if (agentId && !isBundledAgentId(agentId) && machineId) {
            const cancellation = mergeAbortSignals([lifetime.signal, options?.signal]);
            try {
                await loadDaemonMergedProjectionCacheEntry({
                    machineId,
                    serverId: input.accountScope?.serverId,
                    accountLifetime: input.accountLifetime,
                    // The session projection reads only the Agent catalog (`projectSession`).
                    sections: DAEMON_AGENT_CATALOG_SECTIONS,
                    reuseFreshReady: true,
                    signal: cancellation.signal,
                });
            } finally { cancellation.dispose(); }
            const retired = refusal(options);
            if (retired) return retired;
        }
        const includeActivity = parsed.data.includeActivity !== false;
        const { includeArchivedStop, includeWaitingAnswer, taskClaimRunIds } = parsed.data;
        const projected = readProjectedSession(parsed.data.sessionId, includeActivity, includeWaitingAnswer, includeArchivedStop, taskClaimRunIds);
        if (!projected) return createPluginSurfaceHostApiError('unavailable', ['session_projection_unavailable'], undefined, { retryable: true });
        const modelSelection = parsed.data.includeModelSelection
            ? readSessionChosenModel(readScopedSession(parsed.data.sessionId, input.accountScope), projected.state.agentTarget) : null;
        const chosen = modelSelection ? { modelSelection } : {};
        if (!includeActivity || !input.accountScope || projected.state.latestActivity?.kind === 'hidden') {
            return projectNativeJsonValueForTransport({ ...projected.state, ...chosen });
        }
        const cancellation = mergeAbortSignals([lifetime.signal, options?.signal]);
        try {
            const latestActivity = await readSessionLatestExternalShareableActivity({
                scope: input.accountScope, sessionId: parsed.data.sessionId, signal: cancellation.signal,
                isCurrent: () => refusal(options) === null,
            });
            const retired = refusal(options);
            if (retired) return retired;
            // Reproject after the read so concurrent Work/read-state changes are current too.
            const current = readProjectedSession(parsed.data.sessionId, includeActivity, includeWaitingAnswer, includeArchivedStop, taskClaimRunIds);
            return current ? projectNativeJsonValueForTransport(PluginUiSessionStateV1Schema.parse({ ...current.state, ...chosen,
                latestActivity: current.state.latestActivity?.kind === 'hidden' ? { kind: 'hidden' } : latestActivity,
            })) : createPluginSurfaceHostApiError('unavailable', ['session_projection_unavailable'], undefined, { retryable: true });
        } finally { cancellation.dispose(); }
    };

    const watchSession = async (
        request: PluginUiHostApiRequestEnvelopeV1,
        options?: PluginSurfaceHostApiRequestOptions,
    ): Promise<PluginUiJsonValueV1> => {
        const refused = refusal(options);
        if (refused) return refused;
        const record = readPayloadRecord(request.payload);
        const subscriptionId = typeof record?.subscriptionId === 'string' ? record.subscriptionId.trim() : '';
        const parsed = PluginUiWatchSessionRequestV1Schema.safeParse(
            record ? { sessionId: record.sessionId,
                ...(record.includeActivity !== undefined ? { includeActivity: record.includeActivity } : {}),
                ...(record.includeArchivedStop !== undefined ? { includeArchivedStop: record.includeArchivedStop } : {}),
                ...(record.taskClaimRunIds !== undefined ? { taskClaimRunIds: record.taskClaimRunIds } : {}),
                ...(record.includeWaitingAnswer !== undefined ? { includeWaitingAnswer: record.includeWaitingAnswer } : {}),
            } : undefined,
        );
        if (!subscriptionId || !parsed.success) {
            return createPluginSurfaceHostApiError('invalid_payload', ['session_watch_payload_invalid']);
        }
        const { sessionId, includeArchivedStop, includeWaitingAnswer, taskClaimRunIds } = parsed.data;
        const pendingSessionId = normalizeSessionId(sessionId);
        const includeActivity = parsed.data.includeActivity !== false;
        // Capture a return during the opening read so its failure can use that wake.
        let homeReturned = false;
        const rememberHomeReturn = () => { homeReturned = true; };
        let onHomeReturn = rememberHomeReturn;
        let unsubscribeHome = input.accountScope && !readScopedSession(sessionId, input.accountScope)
            ? subscribeHomeAccountChange(event => {
                if (event.source === 'connected') onHomeReturn();
            }, { serverIds: [input.accountScope.serverId], reconnect: { readNotCurrent: () => true } })
            : undefined;
        const stopWatchingHome = () => {
            unsubscribeHome?.();
            unsubscribeHome = undefined;
        };
        let observable: boolean | undefined;
        try {
            observable = await hydrateSession(sessionId, options);
        } catch (error) {
            if (!isPluginError(error) || !error.retryable) {
                stopWatchingHome();
                throw error;
            }
        }
        const retiredAfterHydration = refusal(options);
        const reusedSubscription = watches.has(subscriptionId);
        if (observable !== undefined || retiredAfterHydration || reusedSubscription) stopWatchingHome();
        if (retiredAfterHydration) return retiredAfterHydration;
        if (reusedSubscription) {
            return createPluginSurfaceHostApiError('invalid_payload', ['session_watch_subscription_reused']);
        }
        if (observable === false) return createPluginSurfaceHostApiError('unavailable', ['session_unavailable']);
        const initial = readProjectedSession(sessionId, includeActivity, includeWaitingAnswer, includeArchivedStop, taskClaimRunIds);
        if (initial) stopWatchingHome();
        const endWatch = (diagnostics = ['session_unavailable']) => {
            terminalRunsBySession.delete(sessionId);
            releaseWatch(subscriptionId);
            input.deliver({ version: 1, subscriptionId, kind: 'error', code: 'unavailable', diagnostics });
        };
        let lastDigest = initial ? digestSessionState(initial.state) : undefined;
        let questionPending = initial?.state.taskClaimFacts?.questionPending === true;
        let unsubscribeRecording: (() => void) | undefined;
        let catalogMachineId: string | undefined;
        let unsubscribeCatalog = () => {};
        const bindCatalog = (state: PluginUiSessionStateV1) => {
            const machineId = state.workspace?.machineId;
            if (machineId === catalogMachineId) return;
            unsubscribeCatalog();
            catalogMachineId = machineId;
            unsubscribeCatalog = machineId ? subscribeMachineContributionRegistryProjectionInvalidation({
                machineId, serverId: input.accountScope?.serverId ?? null,
            }, () => {
                if (!input.isCurrent()) return;
                const current = readProjectedSession(sessionId, includeActivity, includeWaitingAnswer, includeArchivedStop, taskClaimRunIds);
                if (current) input.deliver({
                    version: 1, subscriptionId, kind: 'invalidated', digest: digestSessionState(current.state),
                });
            }) : () => {};
        };
        if (initial) bindCatalog(initial.state);
        const readInputs = (state: ReturnType<typeof storage.getState>) => ({
            session: readScopedSession(sessionId, input.accountScope, state),
            messages: state.sessionMessages?.[pendingSessionId],
            pendingMessages: state.sessionPending[pendingSessionId]?.messages,
            displayRow: input.accountScope
                ? readSessionListRowForServerId(state.sessionListRowsByServerId, input.accountScope.serverId, sessionId)
                : undefined,
            locale: state.settings.preferredLanguage,
            workspaceRefs: readProjectAccountWorkspaceRefs(state),
        });
        const syncRecordingSubscription = () => {
            if (questionPending && input.accountScope) {
                unsubscribeRecording ??= subscribeSessionRecordingVisibility(() => {
                    if (!input.isCurrent()) return;
                    const current = readProjectedSession(sessionId, includeActivity, includeWaitingAnswer, includeArchivedStop, taskClaimRunIds);
                    if (current) publishProjected(current.state);
                });
            } else {
                unsubscribeRecording?.();
                unsubscribeRecording = undefined;
            }
        };
        const publishProjected = (projected: PluginUiSessionStateV1, transcriptChanged = false) => {
            questionPending = projected.taskClaimFacts?.questionPending === true;
            syncRecordingSubscription();
            const digest = digestSessionState(projected);
            if (digest === lastDigest && !transcriptChanged) return;
            lastDigest = digest;
            input.deliver({ version: 1, subscriptionId, kind: 'invalidated', digest });
        };
        const projectRunChange = () => {
            if (!input.isCurrent()) return;
            const current = readProjectedSession(sessionId, includeActivity, includeWaitingAnswer, includeArchivedStop, taskClaimRunIds);
            if (current) publishProjected(current.state);
        };
        const unsubscribeWorkflowRuns = taskClaimRunIds?.length && input.accountScope
            && areServerAccountScopesEqual(input.accountScope, input.accountLifetime.scope)
            ? watchWorkRuns(sessionId, taskClaimRunIds, projectRunChange) : () => {};
        const unsubscribeRuns = input.accountScope ? subscribeExecutionRunActivity({ serverId: input.accountScope.serverId, sessionId },
            ({ runId, terminal, source }) => {
                if ((!terminal && source !== 'roster') || runId === null || !input.isCurrent()) return;
                if (terminal) {
                    const known = terminalRunsBySession.get(sessionId) ?? new Set<string>();
                    known.add(runId);
                    terminalRunsBySession.set(sessionId, known);
                }
                projectRunChange();
            }) : () => {};
        let lastInputs = readInputs(storage.getState());
        const unsubscribe = storage.subscribe((state) => {
            const nextInputs = readInputs(state);
            const transcriptChanged = includeActivity && (nextInputs.messages !== lastInputs.messages
                || nextInputs.session?.seq !== lastInputs.session?.seq
                || nextInputs.session?.sessionTurns !== lastInputs.session?.sessionTurns
                || nextInputs.session?.latestTurnStatusObservedAt !== lastInputs.session?.latestTurnStatusObservedAt
                || nextInputs.session?.publishedThroughServerSeq !== lastInputs.session?.publishedThroughServerSeq
                || nextInputs.session?.currentStorageState !== lastInputs.session?.currentStorageState);
            if (nextInputs.session === lastInputs.session && nextInputs.messages === lastInputs.messages
                && nextInputs.pendingMessages === lastInputs.pendingMessages
                && nextInputs.displayRow === lastInputs.displayRow
                && nextInputs.workspaceRefs === lastInputs.workspaceRefs
                && nextInputs.locale === lastInputs.locale) return;
            const previousInputs = lastInputs;
            lastInputs = nextInputs;
            if (!input.isCurrent()) return;
            if (!nextInputs.session) {
                if (!previousInputs.session) return;
                endWatch();
                return;
            }
            if (!previousInputs.session) stopWatchingHome();
            if (nextInputs.session === previousInputs.session && !transcriptChanged && !includeWaitingAnswer && !questionPending
                && nextInputs.displayRow === previousInputs.displayRow && nextInputs.workspaceRefs === previousInputs.workspaceRefs
                && nextInputs.locale === previousInputs.locale) return;
            const projected = projectSession(state, nextInputs.session, input.accountScope, includeActivity,
                terminalRunsBySession.get(sessionId), includeWaitingAnswer ? nextInputs.pendingMessages : undefined,
                includeArchivedStop, readWorkflowClaims(state, sessionId, taskClaimRunIds), readWorkflowPieces(state, sessionId, taskClaimRunIds)).state;
            bindCatalog(projected);
            publishProjected(projected, transcriptChanged);
        }, { sessions: [sessionId], sessionMessages: [pendingSessionId], sessionListRowsByServerId: input.accountScope ? resolveSessionListHomeSubscriptionKeys(input.accountScope.serverId) : [],
            sessionPending: [pendingSessionId],
            settings: ['preferredLanguage'], projectAccountRows: true, profileScope: true });
        syncRecordingSubscription();
        watches.set(subscriptionId, { release: () => {
            stopWatchingHome();
            unsubscribe(); unsubscribeCatalog(); unsubscribeRuns(); unsubscribeWorkflowRuns(); unsubscribeRecording?.();
        } });
        if (unsubscribeHome) {
            const canRecover = () => unsubscribeHome !== undefined && !refusal();
            const recover = async () => {
                // A return during a read earns one follow-up if it fails.
                onHomeReturn = rememberHomeReturn;
                try {
                    while (homeReturned && canRecover()) {
                        homeReturned = false;
                        let available: boolean;
                        try {
                            available = await hydrateSession(sessionId);
                        } catch (error) {
                            if (isPluginError(error) && error.retryable) continue;
                            if (canRecover()) endWatch([isPluginError(error) ? error.code : 'session_hydration_failed']);
                            return;
                        }
                        if (!available && canRecover()) endWatch();
                        return;
                    }
                } finally {
                    onHomeReturn = recoverOnReturn;
                }
            };
            const recoverOnReturn = () => {
                rememberHomeReturn();
                void recover();
            };
            onHomeReturn = recoverOnReturn;
            if (homeReturned) void recover();
        }
        return null;
    };

    const respondToSessionPermission = async (
        request: PluginUiHostApiRequestEnvelopeV1,
        options?: PluginSurfaceHostApiRequestOptions,
    ): Promise<PluginUiJsonValueV1> => {
        const refused = refusal(options);
        if (refused) return refused;
        const parsed = PluginUiRespondToSessionPermissionRequestV1Schema.safeParse(request.payload);
        if (!parsed.success) {
            return createPluginSurfaceHostApiError('invalid_payload', ['session_permission_payload_invalid']);
        }
        const { sessionId, requestId } = parsed.data;
        const projected = readProjectedSession(sessionId);
        if (!projected) return { status: 'refused', reason: 'sessionUnavailable' };
        const pending = projected.requests.get(requestId);
        if (!pending) return { status: 'refused', reason: 'requestNotPending' };
        if (!pending.canApprove) return { status: 'refused', reason: 'answerUnavailable' };
        const nativeChoice = parsed.data.nativeChoice;
        const answer = parsed.data.answer;
        if (pending.nativeChoices !== undefined ? !nativeChoice : !answer || !pending.answers.includes(answer)) {
            return { status: 'refused', reason: 'answerUnavailable' };
        }
        try {
            const outcome = await answerSessionPermission({
                requestId,
                requestCreatedAt: parsed.data.requestCreatedAt,
                ...(pending.turnId ? { turnId: pending.turnId } : {}),
                ...(nativeChoice ? { nativeChoice } : {
                    ...(pending.source ? { source: pending.source } : {}),
                    toolName: pending.toolName,
                    answer: answer!,
                    policy: pending.policy,
                }),
                respondToPermission: createAppSessionTranscriptActions(sessionId, input.accountScope?.serverId ?? null).respondToPermission,
            });
            return { status: 'answered', ...(parsed.data.includeWaitingAnswer && outcome === 'waiting' ? { waiting: true } : {}) };
        } catch (error) {
            const details = error instanceof HappyError ? readRecord(error.details) : {};
            const followUp = NativePermissionChoiceV1Schema.shape.followUp.safeParse(details.followUp);
            if (details.answered === true && followUp.success && followUp.data) {
                return { status: 'answered', followUp: followUp.data,
                    ...(error instanceof HappyError && error.code ? { errorCode: error.code } : {}) };
            }
            return createPluginSurfaceHostApiError('unavailable', ['session_permission_delivery_failed']);
        }
    };

    const disposeHostResource = (request: PluginUiHostApiRequestEnvelopeV1): PluginUiJsonValueV1 => {
        const parsed = PluginUiDisposeHostResourceRequestV1Schema.safeParse(request.payload);
        // Unknown ids belong to another installed disposer; generic disposal is idempotent.
        if (parsed.success) releaseWatch(parsed.data.subscriptionId);
        return null;
    };

    return Object.freeze({
        readSession: (sessionId, options) => readSession({ payload: { sessionId,
            ...(options?.includeActivity !== undefined ? { includeActivity: options.includeActivity } : {}),
            ...(options?.includeArchivedStop ? { includeArchivedStop: options.includeArchivedStop } : {}),
            ...(options?.taskClaimRunIds?.length ? { taskClaimRunIds: [...options.taskClaimRunIds] } : {}),
            ...(options?.includeWaitingAnswer ? { includeWaitingAnswer: options.includeWaitingAnswer } : {}),
        } }, options),
        handlers: Object.freeze({ readSession, watchSession, respondToSessionPermission, disposeHostResource }),
        dispose: () => {
            if (disposed) return;
            disposed = true;
            lifetime.abort();
            for (const subscriptionId of [...watches.keys()]) releaseWatch(subscriptionId);
            terminalRunsBySession.clear();
            workRunReads.clear();
        },
    });
}
