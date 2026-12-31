import {
    isAgentStateRequestCoveredByCompletedRequests,
    type AgentStateRequestCoverageOptions,
} from '@happier-dev/agents/runtime/agent-state-request-coverage';
import { compareToolCalls } from "../../tools/toolComparison.js";
import type { AgentState } from '../../state/index.js';
import type { ToolCall } from "../../messages/messageTypes.js";
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isRequestInterruptedPlaceholder } from "../../pending/requestInterruptedPlaceholder.js";
import { equalOptionalStringArrays } from "../helpers/arrays.js";
import type { ReducerState } from "../reducer.js";
import { drainAndApplyOrphanToolResultsToMessage } from "../helpers/drainAndApplyOrphanToolResultsToMessage.js";
import { setThinkingMergeCursor } from "../helpers/mergeCursors.js";
import { resolveUnscopedToolMessageId } from "./toolResults.js";
import type { LinkedPermission } from "./transcriptPermissions.js";
import {
    buildReducerStoredPermissionFromCompletedRequest,
    buildToolPermissionFromStored,
    getCompletedAllowedTools,
    type ReducerStoredPermission,
} from "../helpers/toolCallProjection.js";

type CompletedRequestsSettledCheckpoint = {
    completedRequestsRef: NonNullable<AgentState['completedRequests']>;
    requestsRef: AgentState['requests'] | undefined;
    requestCoverage: AgentStateRequestCoverageOptions | undefined;
    completedRequestHistoryStartAt: number | null | undefined;
    mainHistoryStartLoaded: boolean | undefined;
    toolIdCount: number;
    sidechainToolIdCount: number;
};

const completedRequestsCheckpointByState = new WeakMap<ReducerState, CompletedRequestsSettledCheckpoint>();

function hasOwnEntries(record: Record<string, unknown> | null | undefined): boolean {
    if (!record) return false;
    for (const key in record) {
        if (Object.hasOwn(record, key)) return true;
    }
    return false;
}

function asRecord(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
}

function mergePermissionRequestArgumentsPreservingExecpolicy(
    existing: unknown,
    incoming: unknown,
): unknown {
    const existingObj = asRecord(existing);
    const incomingObj = asRecord(incoming);
    if (!existingObj || !incomingObj) return incoming;

    // Preserve late-arriving fields that may be delivered outside AgentState.requests arguments,
    // and would otherwise get dropped when we refresh arguments from AgentState.
    const merged: Record<string, unknown> = { ...incomingObj };

    const execPolicyKeys: Array<'proposed_execpolicy_amendment' | 'proposedExecpolicyAmendment'> = [
        'proposed_execpolicy_amendment',
        'proposedExecpolicyAmendment',
    ];
    for (const key of execPolicyKeys) {
        if (!(key in incomingObj) && key in existingObj) {
            merged[key] = existingObj[key];
        }
    }

    return merged;
}

function shouldRestorePendingPermissionFromAgentState(message: Readonly<{ tool?: ToolCall | null }>): boolean {
    const permission = message.tool?.permission;
    if (!permission || permission.status === 'pending') return false;

    // Older reducer builds synthesized "Request interrupted" cancellations during reconnect/abort
    // flows. Those cached placeholders may be safely reopened if AgentState still advertises the
    // request as pending. Real terminal provider outcomes should not be resurrected by stale requests.
    return isRequestInterruptedPlaceholder({
        permission,
        result: message.tool?.result as { error?: unknown } | null | undefined,
    });
}

export function runAgentStatePermissionsPhase(params: Readonly<{
    state: ReducerState;
    agentState?: AgentState | null;
    requestCoverage?: AgentStateRequestCoverageOptions;
    incomingToolIds: Set<string>;
    linkedPermissions?: LinkedPermission[];
    incomingToolResultIds?: ReadonlySet<string>;
    completedRequestHistoryStartAt?: number | null;
    mainHistoryStartLoaded?: boolean;
    changed: Set<string>;
    allocateId: () => string;
    enableLogging: boolean;
}>): void {
    const { state, agentState, incomingToolIds, changed, allocateId, enableLogging } = params;

    //
    // Phase 0: Process AgentState permissions
    //

    if (enableLogging) {
        console.log(`[REDUCER] Phase 0: Processing AgentState`);
    }
    if (agentState) {
        // Track permission ids where a newer pending request should override an older completed entry.
        const pendingOverridesCompleted = new Set<string>();

        // Process pending permission requests
        if (agentState.requests) {
            for (const permId in agentState.requests) {
                if (!Object.hasOwn(agentState.requests, permId)) continue;
                const request = agentState.requests[permId]!;
                const requestCreatedAt = request.createdAt ?? undefined;
                // If this permission is also in completedRequests, use the shared coverage rule to decide
                // whether that terminal/equivalent completion really covers this exact pending request.
                // Some agents can re-prompt with the same permission id (same toolCallId) even after
                // a previous approval was recorded; in that case we must surface the new pending request.
                const existingCompleted = agentState.completedRequests?.[permId];
                if (existingCompleted) {
                    const isCoveredByCompletedRequest = isAgentStateRequestCoveredByCompletedRequests({
                        requestId: permId,
                        request,
                        completedRequests: agentState.completedRequests as Record<string, unknown>,
                        options: params.requestCoverage,
                    });
                    if (isCoveredByCompletedRequest) {
                        continue;
                    }
                    pendingOverridesCompleted.add(permId);
                }

                if (params.linkedPermissions && request.toolCallId && (request.turnId || typeof request.sidechainId === 'string')) {
                    params.linkedPermissions.push({
                        toolCallId: request.toolCallId,
                        sidechainId: typeof request.sidechainId === 'string' ? request.sidechainId : undefined,
                        permission: {
                            id: permId, status: 'pending', turnId: request.turnId, requestCreatedAt, source: request.source,
                            kind: typeof request.kind === 'string' ? request.kind : undefined,
                            nativeChoices: request.nativeChoices, nativeChoiceAvailability: request.nativeChoiceAvailability,
                            suggestions: request.permissionSuggestions, mcpTool: request.mcpTool,
                        },
                        name: request.tool, input: request.arguments, createdAt: request.createdAt ?? 0,
                    });
                    continue;
                }

                // Check if we already have a message for this permission ID
                const existingMessageId = resolveUnscopedToolMessageId(state, permId);
                if (existingMessageId != null) {
                    // Update existing tool message with permission info and latest arguments
                    const message = state.messages.get(existingMessageId);
                    if (message?.tool) {
                        if (enableLogging) {
                            console.log(`[REDUCER] Updating existing tool ${permId} with permission`);
                        }
                        let hasChanged = false;
                        if (message.tool.id !== permId) {
                            message.tool.id = permId;
                            hasChanged = true;
                        }

                        // Update input only when it actually changed (keeps reducer idempotent).
                        // This still allows late-arriving fields (e.g. proposedExecpolicyAmendment)
                        // to update the existing permission message.
                        const inputUnchanged = compareToolCalls(
                            { name: request.tool, arguments: message.tool.input },
                            { name: request.tool, arguments: request.arguments }
                        );
                        if (!inputUnchanged) {
                            const merged = mergePermissionRequestArgumentsPreservingExecpolicy(
                                message.tool.input,
                                request.arguments,
                            );
                            const mergedUnchanged = compareToolCalls(
                                { name: request.tool, arguments: message.tool.input },
                                { name: request.tool, arguments: merged },
                            );
                            if (!mergedUnchanged) {
                                message.tool.input = merged;
                                hasChanged = true;
                            }
                        }
                        if (!message.tool.permission) {
                            message.tool.permission = {
                                id: permId,
                                turnId: request.turnId,
                                requestCreatedAt,
                                source: request.source,
                                status: 'pending',
                                kind: typeof request.kind === 'string' ? request.kind : undefined,
                                suggestions: request.permissionSuggestions,
                                mcpTool: request.mcpTool,
                                nativeChoices: request.nativeChoices,
                                nativeChoiceAvailability: request.nativeChoiceAvailability,
                            };
                            hasChanged = true;
                        }
                        if (message.tool.permission && shouldRestorePendingPermissionFromAgentState(message)) {
                            // AgentState.requests is the authoritative source of truth for pending user input.
                            // If a tool was previously marked canceled/denied due to a transient UI disconnect
                            // (e.g. web reload), restore it back to pending so the user can answer.
                            message.tool.permission.status = 'pending';
                            delete (message.tool.permission as any).reason;
                            delete (message.tool.permission as any).decision;
                            delete (message.tool.permission as any).mode;
                            delete (message.tool.permission as any).allowedTools;
                            delete (message.tool.permission as any).date;

                            // Reset tool execution state so the renderer can re-surface the interactive UI.
                            if (message.tool.state !== 'running') {
                                message.tool.state = 'running';
                            }
                            if (message.tool.completedAt !== null) {
                                message.tool.completedAt = null;
                            }
                            if (message.tool.result !== undefined) {
                                message.tool.result = undefined;
                            }
                            hasChanged = true;
                        }
                        if (message.tool.permission && message.tool.permission.requestCreatedAt !== (request.createdAt ?? undefined)) {
                            message.tool.permission.requestCreatedAt = request.createdAt ?? undefined;
                            hasChanged = true;
                        }
                        if (message.tool.permission && message.tool.permission.turnId !== request.turnId) {
                            message.tool.permission.turnId = request.turnId;
                            hasChanged = true;
                        }
                        if (message.tool.permission && message.tool.permission.requestCreatedAt !== requestCreatedAt) {
                            message.tool.permission.requestCreatedAt = requestCreatedAt;
                            hasChanged = true;
                        }
                        if (message.tool.permission && message.tool.permission.source !== request.source) {
                            message.tool.permission.source = request.source;
                            hasChanged = true;
                        }
                        if (message.tool.permission && typeof request.kind === 'string' && message.tool.permission.kind !== request.kind) {
                            message.tool.permission.kind = request.kind;
                            hasChanged = true;
                        }
                        if (message.tool.permission && !sameStrictJsonValue(message.tool.permission.mcpTool ?? null, request.mcpTool ?? null)) {
                            message.tool.permission.mcpTool = request.mcpTool;
                            hasChanged = true;
                        }
                        if (message.tool.permission && !sameStrictJsonValue(message.tool.permission.nativeChoices ?? null, request.nativeChoices ?? null)) {
                            message.tool.permission.nativeChoices = request.nativeChoices;
                            hasChanged = true;
                        }
                        if (message.tool.permission && !sameStrictJsonValue(message.tool.permission.nativeChoiceAvailability ?? null, request.nativeChoiceAvailability ?? null)) {
                            message.tool.permission.nativeChoiceAvailability = request.nativeChoiceAvailability;
                            hasChanged = true;
                        }
                        if (message.tool.permission && request.permissionSuggestions !== undefined && message.tool.permission.suggestions !== request.permissionSuggestions) {
                            message.tool.permission.suggestions = request.permissionSuggestions;
                            hasChanged = true;
                        }
                        if (hasChanged) {
                            changed.add(existingMessageId);
                        }
                    }
                } else {
                    if (enableLogging) {
                        console.log(`[REDUCER] Creating new message for permission ${permId}`);
                    }

                    // Create a new tool message for the permission request
                    let mid = allocateId();
                    let toolCall: ToolCall = {
                        id: permId,
                        name: request.tool,
                        state: 'running' as const,
                        input: request.arguments,
                        createdAt: request.createdAt || Date.now(),
                        startedAt: null,
                        completedAt: null,
                        description: null,
                        result: undefined,
                        permission: {
                            id: permId,
                            turnId: request.turnId,
                            requestCreatedAt,
                            source: request.source,
                            status: 'pending',
                            kind: typeof request.kind === 'string' ? request.kind : undefined,
                            suggestions: request.permissionSuggestions,
                            mcpTool: request.mcpTool,
                            nativeChoices: request.nativeChoices,
                            nativeChoiceAvailability: request.nativeChoiceAvailability,
                        }
                    };

		                    state.messages.set(mid, {
		                        id: mid,
		                        realID: null,
		                        seq: null,
		                        localId: null,
		                        role: 'agent',
		                        createdAt: request.createdAt || Date.now(),
		                        text: null,
		                        tool: toolCall,
		                        event: null,
	                    });
	                    setThinkingMergeCursor(state, null, 'agentstate-permission-create');

                    // Store by permission ID (which will match tool ID)
                    state.toolIdToMessageId.set(permId, mid);

                    changed.add(mid);
                    drainAndApplyOrphanToolResultsToMessage({
                        state,
                        toolUseId: permId,
                        messageId: mid,
                        changed,
                    });
                }

                // Store permission details for quick lookup
                state.permissions.set(permId, {
                    tool: request.tool,
                    turnId: request.turnId,
                    source: request.source,
                    arguments: request.arguments,
                    createdAt: request.createdAt || Date.now(),
                    requestCreatedAt: request.createdAt ?? undefined,
                    status: 'pending',
                    kind: typeof request.kind === 'string' ? request.kind : undefined,
                    suggestions: request.permissionSuggestions,
                    mcpTool: request.mcpTool,
                    nativeChoices: request.nativeChoices,
                    nativeChoiceAvailability: request.nativeChoiceAvailability,
                });
            }
        }

        // Process completed permission requests
        if (agentState.completedRequests) {
            const checkpoint = completedRequestsCheckpointByState.get(state);
            const canSkipSettledCompletedRequests =
                checkpoint !== undefined
                && checkpoint.completedRequestsRef === agentState.completedRequests
                && pendingOverridesCompleted.size === 0
                && incomingToolIds.size === 0
                && (params.incomingToolResultIds?.size ?? 0) === 0
                && state.orphanToolResults.size === 0
                && state.toolIdToMessageId.size === checkpoint.toolIdCount
                && state.sidechainToolIdToMessageId.size === checkpoint.sidechainToolIdCount
                && checkpoint.requestCoverage === params.requestCoverage
                && !(params.mainHistoryStartLoaded === true && checkpoint.mainHistoryStartLoaded !== true)
                && !(typeof params.completedRequestHistoryStartAt === 'number'
                    && (typeof checkpoint.completedRequestHistoryStartAt !== 'number'
                        || params.completedRequestHistoryStartAt < checkpoint.completedRequestHistoryStartAt))
                && (checkpoint.requestsRef === agentState.requests
                    || (!hasOwnEntries(checkpoint.requestsRef) && !hasOwnEntries(agentState.requests)));

            if (!canSkipSettledCompletedRequests) {
                const changedSizeBeforeCompleted = changed.size;
                const permissionsSizeBeforeCompleted = state.permissions.size;
                const completedRequests = agentState.completedRequests;
                // Do not fill the unloaded gap before the current transcript page with old completions.
                const canShowCompletedWithoutCall = (permId: string, createdAt: number | null | undefined) =>
                    params.mainHistoryStartLoaded === true
                    || (typeof params.completedRequestHistoryStartAt === 'number'
                        && typeof createdAt === 'number' && Number.isFinite(createdAt)
                        && createdAt >= params.completedRequestHistoryStartAt)
                    || params.incomingToolResultIds?.has(permId) === true
                    || state.orphanToolResults.has(permId);
                for (const permId in completedRequests) {
                    if (!Object.hasOwn(completedRequests, permId)) continue;
                    const completed = completedRequests[permId]!;
                // If we have a newer pending request for this id, do not let the older completed entry win.
                if (pendingOverridesCompleted.has(permId)) {
                    continue;
                }
                let cachedStoredPermission: ReducerStoredPermission | undefined;
                const getStoredPermission = (): ReducerStoredPermission =>
                    (cachedStoredPermission ??= buildReducerStoredPermissionFromCompletedRequest(completed));
                if (params.linkedPermissions && completed.toolCallId && (completed.turnId || typeof completed.sidechainId === 'string')) {
                    params.linkedPermissions.push({
                        toolCallId: completed.toolCallId,
                        sidechainId: typeof completed.sidechainId === 'string' ? completed.sidechainId : undefined,
                        permission: buildToolPermissionFromStored(permId, getStoredPermission()),
                        name: completed.tool, input: completed.arguments,
                        createdAt: completed.completedAt ?? completed.createdAt ?? 0,
                        completedFallback: canShowCompletedWithoutCall(permId, completed.createdAt)
                            ? () => ({
                                createdAt: completed.createdAt ?? 0,
                                result: completed.status === 'approved'
                                    ? 'Approved'
                                    : (completed.reason ? { error: completed.reason } : undefined),
                            })
                            : undefined,
                    });
                    continue;
                }
                // Check if we have a message for this permission ID
                const messageId = resolveUnscopedToolMessageId(state, permId);
                if (messageId != null) {
                    const message = state.messages.get(messageId);
                    if (message?.tool) {
                        const currentPermission = message.tool.permission;
                        if (currentPermission?.requestCreatedAt !== undefined && completed.createdAt != null
                            && currentPermission.requestCreatedAt !== completed.createdAt) {
                            continue;
                        }
                        if (currentPermission && (currentPermission.questionAnswer !== undefined
                            || completed.structuredAnswersV1 != null || completed.answers != null || completed.answerConsentOutcome !== undefined)) {
                            const storedPermission = getStoredPermission();
                            if (!sameStrictJsonValue(currentPermission.questionAnswer ?? null, storedPermission.questionAnswer ?? null)) {
                                const questionAnswer = storedPermission.questionAnswer;
                                if (questionAnswer) currentPermission.questionAnswer = questionAnswer;
                                else delete currentPermission.questionAnswer;
                                const next = { ...(state.permissions.get(permId) ?? storedPermission) };
                                if (questionAnswer) next.questionAnswer = questionAnswer;
                                else delete next.questionAnswer;
                                state.permissions.set(permId, next);
                                changed.add(messageId);
                            }
                        }
                        // A question disposition may arrive after its provider result. Keep
                        // this actor independent of that result and of the input's cause.
                        if (currentPermission && (currentPermission.answeredBy !== undefined || completed.answeredBy !== undefined)) {
                            const storedPermission = getStoredPermission();
                            if (!sameStrictJsonValue(currentPermission.answeredBy ?? null, storedPermission.answeredBy ?? null)) {
                                if (storedPermission.answeredBy) currentPermission.answeredBy = storedPermission.answeredBy;
                                else delete currentPermission.answeredBy;
                                const previous = state.permissions.get(permId);
                                const next = { ...(previous ?? storedPermission) };
                                if (storedPermission.answeredBy) next.answeredBy = storedPermission.answeredBy;
                                else delete next.answeredBy;
                                state.permissions.set(permId, next);
                                changed.add(messageId);
                            }
                        }
                        // Audit can arrive after a tool result or execution start; those skip
                        // permission-state rewriting, not the host's decision attribution.
                        if (currentPermission && (completed.permissionDecisionActorV1 !== undefined || completed.permissionDecisionClaimV1 !== undefined)) {
                            const storedPermission = getStoredPermission();
                            if (storedPermission.decisionActor
                                && !sameStrictJsonValue(currentPermission.decisionActor ?? null, storedPermission.decisionActor)) {
                                currentPermission.decisionActor = storedPermission.decisionActor;
                                const previous = state.permissions.get(permId);
                                state.permissions.set(permId, { ...(previous ?? storedPermission), decisionActor: storedPermission.decisionActor });
                                changed.add(messageId);
                            }
                        }
                        // The host's selected native answer can arrive after execution starts.
                        if (currentPermission && completed.nativeChoice !== undefined) {
                            const storedPermission = getStoredPermission();
                            if (storedPermission.nativeChoice
                                && !sameStrictJsonValue(currentPermission.nativeChoice ?? null, storedPermission.nativeChoice)) {
                                currentPermission.nativeChoice = storedPermission.nativeChoice;
                                if (storedPermission.nativeChoices) currentPermission.nativeChoices = storedPermission.nativeChoices;
                                if (storedPermission.nativeChoiceAvailability) currentPermission.nativeChoiceAvailability = storedPermission.nativeChoiceAvailability;
                                const previous = state.permissions.get(permId);
                                state.permissions.set(permId, { ...(previous ?? storedPermission),
                                    nativeChoice: storedPermission.nativeChoice,
                                    ...(storedPermission.nativeChoices ? { nativeChoices: storedPermission.nativeChoices } : {}),
                                    ...(storedPermission.nativeChoiceAvailability ? { nativeChoiceAvailability: storedPermission.nativeChoiceAvailability } : {}),
                                });
                                changed.add(messageId);
                            }
                        }
                        // Skip if tool has already started actual execution with approval
                        if (message.tool.startedAt && currentPermission?.status === 'approved') {
                            continue;
                        }

                        // Skip if permission already has date (came from tool result - preferred over agentState)
                        if (currentPermission?.date) {
                            continue;
                        }

                        const completedAllowedTools = cachedStoredPermission
                            ? cachedStoredPermission.allowedTools
                            : getCompletedAllowedTools(completed);

                        // Check if we need to update ANY field
                        const needsUpdate =
                            currentPermission?.status !== completed.status ||
                            currentPermission?.turnId !== completed.turnId ||
                            currentPermission?.source !== completed.source ||
                            (typeof completed.kind === 'string' && currentPermission?.kind !== completed.kind) ||
                            // A reason only the transcript row carries stays; comparing it would change this row on every pass.
                            (completed.reason && currentPermission?.reason !== completed.reason) ||
                            currentPermission?.canceledCause !== completed.canceledCause ||
                            currentPermission?.mode !== completed.mode ||
                            !equalOptionalStringArrays(currentPermission?.allowedTools, completedAllowedTools) ||
                            currentPermission?.decision !== completed.decision;

                        if (!needsUpdate) {
                            continue;
                        }

                        const storedPermission = getStoredPermission();
                        let hasChanged = false;

                        // Update permission status
                        if (!message.tool.permission) {
                            message.tool.permission = {
                                id: permId,
                                turnId: completed.turnId,
                                requestCreatedAt: completed.createdAt ?? undefined,
                                source: completed.source,
                                status: completed.status,
                                kind: typeof completed.kind === 'string' ? completed.kind : undefined,
                                mode: completed.mode || undefined,
                                allowedTools: completedAllowedTools,
                                decision: completed.decision || undefined,
                                reason: completed.reason || undefined,
                                ...(storedPermission.canceledCause ? { canceledCause: storedPermission.canceledCause } : {}),
                                ...(storedPermission.decisionActor ? { decisionActor: storedPermission.decisionActor } : {}),
                                ...(storedPermission.answeredBy ? { answeredBy: storedPermission.answeredBy } : {}),
                                ...(storedPermission.questionAnswer ? { questionAnswer: storedPermission.questionAnswer } : {}),
                                ...(storedPermission.nativeChoices ? { nativeChoices: storedPermission.nativeChoices } : {}),
                                ...(storedPermission.nativeChoiceAvailability ? { nativeChoiceAvailability: storedPermission.nativeChoiceAvailability } : {}),
                                ...(storedPermission.nativeChoice ? { nativeChoice: storedPermission.nativeChoice } : {}),
                            };
                            hasChanged = true;
                        } else {
                            // Update all fields
                            message.tool.permission.status = completed.status;
                            message.tool.permission.turnId = completed.turnId;
                            message.tool.permission.source = completed.source;
                            if (typeof completed.kind === 'string') {
                                message.tool.permission.kind = completed.kind;
                            }
                            message.tool.permission.mode = completed.mode || undefined;
                            message.tool.permission.allowedTools = completedAllowedTools;
                            message.tool.permission.decision = completed.decision || undefined;
                            if (storedPermission.canceledCause) {
                                message.tool.permission.canceledCause = storedPermission.canceledCause;
                            } else {
                                delete message.tool.permission.canceledCause;
                            }
                            if (completed.reason) {
                                message.tool.permission.reason = completed.reason;
                            }
                            hasChanged = true;
                        }

                        // Update tool state based on permission status
                        if (completed.status === 'approved') {
                            const isTerminalState = message.tool.state === 'completed' || message.tool.state === 'error';
                            if (isTerminalState) {
                                // Keep terminal tool states intact when late AgentState permission updates arrive.
                            }
                            // Unstarted root placeholders can settle before the call arrives.
                            // A published sidechain call already exists even with no startedAt.
                            else if (!message.tool.startedAt && !state.transcriptMetadataIndex?.sidechainByMessageId.has(messageId)) {
                                const completedAt = completed.completedAt || Date.now();
                                if (message.tool.state !== 'completed') {
                                    message.tool.state = 'completed';
                                    hasChanged = true;
                                }
                                if (message.tool.completedAt !== completedAt) {
                                    message.tool.completedAt = completedAt;
                                    hasChanged = true;
                                }
                                if (!message.tool.result) {
                                    message.tool.result = 'Approved';
                                    hasChanged = true;
                                }
                            } else if (message.tool.state !== 'running') {
                                message.tool.state = 'running';
                                message.tool.completedAt = null;
                                if (message.tool.result === 'Approved') {
                                    message.tool.result = undefined;
                                }
                                hasChanged = true;
                            }
                        } else {
                            // denied or canceled
                            if (message.tool.state !== 'error' && message.tool.state !== 'completed') {
                                message.tool.state = 'error';
                                message.tool.completedAt = completed.completedAt || Date.now();
                                if (!message.tool.result && completed.reason) {
                                    message.tool.result = { error: completed.reason };
                                }
                                hasChanged = true;
                            }
                        }

                        // Update stored permission
                        state.permissions.set(permId, storedPermission);

                        if (hasChanged) {
                            changed.add(messageId);
                        }
                    }
                } else {
                    // No existing message - check if tool ID is in incoming messages
                    if (incomingToolIds.has(permId)) {
                        if (enableLogging) {
                            console.log(`[REDUCER] Storing permission ${permId} for incoming tool`);
                        }
                        // Store permission for when tool arrives in Phase 2
                        state.permissions.set(permId, getStoredPermission());
                        continue;
                    }

                    // Skip if already processed as pending
                    if (agentState.requests && agentState.requests[permId]) {
                        continue;
                    }

                    if (!canShowCompletedWithoutCall(permId, completed.createdAt)) continue;

                    const storedPermission = getStoredPermission();
                    // Create a new message for completed permission without tool
                    let mid = allocateId();
                    let toolCall: ToolCall = {
                        id: permId,
                        name: completed.tool,
                        state: completed.status === 'approved' ? 'completed' : 'error',
                        input: completed.arguments,
                        createdAt: completed.createdAt || Date.now(),
                        startedAt: null,
                        completedAt: completed.completedAt || Date.now(),
                        description: null,
                        result: completed.status === 'approved'
                            ? 'Approved'
                            : (completed.reason ? { error: completed.reason } : undefined),
                        permission: buildToolPermissionFromStored(permId, storedPermission),
                    };

		                    state.messages.set(mid, {
		                        id: mid,
		                        realID: null,
		                        seq: null,
		                        localId: null,
		                        role: 'agent',
		                        createdAt: completed.createdAt || Date.now(),
		                        text: null,
		                        tool: toolCall,
		                        event: null,
	                    });
	                    setThinkingMergeCursor(state, null, 'agentstate-permission-create');

                    state.toolIdToMessageId.set(permId, mid);

                    // Store permission details
                    state.permissions.set(permId, storedPermission);

                    changed.add(mid);
                    drainAndApplyOrphanToolResultsToMessage({
                        state,
                        toolUseId: permId,
                        messageId: mid,
                        changed,
                    });
                }
                }
                if (
                    changed.size === changedSizeBeforeCompleted
                    && state.permissions.size === permissionsSizeBeforeCompleted
                    && pendingOverridesCompleted.size === 0
                    && incomingToolIds.size === 0
                    && (params.incomingToolResultIds?.size ?? 0) === 0
                    && state.orphanToolResults.size === 0
                ) {
                    completedRequestsCheckpointByState.set(state, {
                        completedRequestsRef: completedRequests,
                        requestsRef: agentState.requests,
                        requestCoverage: params.requestCoverage,
                        completedRequestHistoryStartAt: params.completedRequestHistoryStartAt,
                        mainHistoryStartLoaded: params.mainHistoryStartLoaded,
                        toolIdCount: state.toolIdToMessageId.size,
                        sidechainToolIdCount: state.sidechainToolIdToMessageId.size,
                    });
                } else {
                    completedRequestsCheckpointByState.delete(state);
                }
            }
        } else {
            completedRequestsCheckpointByState.delete(state);
        }
    }
}
