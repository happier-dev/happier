import type { Message } from "../messages/messageTypes.js";
import type { AgentState } from "../state/agentState.js";
import { isRequestInterruptedPlaceholder } from "./requestInterruptedPlaceholder.js";
import { matchesPendingRequestTranscript, pendingRequestOccurrenceFacts } from "./pendingRequestOccurrence.js";
import { isAgentStateRequestCoveredByCompletedRequests, type AgentStateRequestCoverageOptions } from '@happier-dev/agents/runtime/agent-state-request-coverage';
import { SessionPublicCompletedRequestV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { isSessionActionConfirmationRequest } from '@happier-dev/protocol/sessions/metadata/sessionActionConfirmationsV1';
import { resolvePendingRequestAttentionReasonV1 } from '@happier-dev/protocol/sessions/personal/attention';
import { buildAgentRequestSemanticSummary, describeAgentRequestSubject, isStructuredAgentQuestion, requiresFullFormForRemoteUserAction, resolveAgentRequestKind } from '@happier-dev/protocol/activity/agentRequestSummary';
import type { AgentRequestKind, SessionActionConfirmationsV1, SessionStatusResult } from '@happier-dev/protocol';
import { ResolvedMcpToolIdentityV1Schema, type ResolvedMcpToolIdentityV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import { SessionQuestionContextV1Schema, SessionQuestionHandlerV1Schema, type SessionQuestionKindV1, type SessionQuestionContextV1, type SessionQuestionHandlerV1 } from '@happier-dev/protocol/sessions/permissions/v1';
import { resolveMcpToolTitle } from '../tools/toolDisplayTitle.js';
import { resolveCanonicalToolNameAliasV2 } from '@happier-dev/protocol/tools/v2/aliases';
import { ExitPlanModeInputV2Schema } from '@happier-dev/protocol/tools/v2/schemas';
import { readAgentQuestionAnswerRefusalV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';
import type { NativePermissionChoicesV1, NativePermissionChoiceAvailabilityV1 } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import { evaluatePermissionResponseAuthorityV1 } from '@happier-dev/agents/permissions';
import type { SessionTurnsProjectionV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import type { SessionTurnLifecycleStatusV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnLifecycleStatusV1';
import type { SessionStatusPendingRequestLookup } from '@happier-dev/protocol/sessions/control/contract';

export type PendingRequestFacts = Readonly<{
    sessionId: string;
    active: boolean;
    archivedAt?: number | null;
    sessionTurns?: SessionTurnsProjectionV1 | null;
    latestTurnId?: string | null;
    latestTurnStatus?: SessionTurnLifecycleStatusV1 | null;
    agentState: AgentState | null;
    permissionRelationship?: 'owner' | 'sharedApprover' | null;
    permissionOwnerLabel?: string;
    requestCoverage?: AgentStateRequestCoverageOptions;
    actionConfirmations: SessionActionConfirmationsV1 | null;
    presentationCompletedRequests: Readonly<Record<string, unknown>> | null;
    projected: Readonly<{
        permissionCount: number | null;
        userActionCount: number | null;
        observedAt: number | null;
        /** Existing session freshness fallback when the projection has no request timestamp. */
        referenceAt?: number | null;
    }> | null;
}>;

export type SessionPendingRequest = Readonly<{
    revisesPlanRequestId?: string;
    promptDescription?: string;
    /** Producer stamp on a transcript permission row, distinct from its publication time. */
    requestCreatedAt?: number;
    /** The row timestamp is publication time only and cannot identify the request occurrence. */
    createdAtIsTranscriptOnly?: true;
    nativeChoices?: NativePermissionChoicesV1;
    nativeChoiceAvailability?: readonly NativePermissionChoiceAvailabilityV1[];
    permissionOwnerLabel?: string;
    id: string;
    /** Rendered transcript row id, available once the question's source message is known. */
    messageId?: string;
    turnId?: string;
    /** The request belongs to a sidechain, even before its call appears in the transcript. */
    inSidechain?: true;
    source?: string;
    questionV1?: SessionQuestionContextV1;
    questionKind?: SessionQuestionKindV1;
    currentHandler?: SessionQuestionHandlerV1;
    deferred?: true;
    responseTarget?: SessionActionConfirmationsV1['requests'][string]['responseTarget'];
    tool: string;
    kind: AgentRequestKind;
    arguments: unknown;
    createdAt: number | null;
    permissionSuggestions?: unknown;
    mcpTool?: ResolvedMcpToolIdentityV1;
}>;

export function findSessionStatusPendingRequestIndex(
    requests: readonly SessionPendingRequest[],
    selector: SessionStatusPendingRequestLookup,
    kind?: AgentRequestKind,
): number {
    return requests.findIndex(request => request.id === selector.requestId
        && (selector.turnId === undefined || request.turnId === selector.turnId
            || (selector.requestCreatedAt === undefined && request.turnId == null))
        && (selector.requestCreatedAt === undefined
            || (request.createdAtIsTranscriptOnly !== true && request.createdAt === selector.requestCreatedAt))
        && (kind === undefined || request.kind === kind));
}

type PendingRequestPresentation = NonNullable<NonNullable<SessionStatusResult['pendingRequests']>[number]['presentation']>;

export function projectSessionPendingRequestContentV1(
    request: Pick<SessionPendingRequest, 'kind' | 'tool' | 'arguments' | 'source' | 'questionV1' | 'questionKind' | 'mcpTool'>,
): PendingRequestPresentation['content'] {
    const summary = buildAgentRequestSemanticSummary({
        kind: request.kind, toolName: request.tool, toolInput: request.arguments, questionV1: request.questionV1,
        toolLabel: request.tool.startsWith('mcp__') ? resolveMcpToolTitle(request.tool, request.mcpTool) : null,
    });
    const first = summary.questions[0];
    const fullForm = requiresFullFormForRemoteUserAction(summary.questions);
    const permissionsOnly = resolvePendingRequestAttentionReasonV1(request) === 'permission_required';
    if (!first || permissionsOnly || summary.proposal) {
        const isPlanReview = (resolveCanonicalToolNameAliasV2(request.tool, request.arguments) ?? request.tool) === 'ExitPlanMode';
        const plan = isPlanReview ? ExitPlanModeInputV2Schema.safeParse(request.arguments) : null;
        const planDetail = plan?.success && plan.data.plan?.trim() ? plan.data.plan : null;
        return {
            kind: 'permission',
            title: summary.permissionTitle ?? summary.proposal?.sentence ?? summary.toolLabel,
            detail: planDetail ?? first?.question ?? summary.agentWords ?? describeAgentRequestSubject(summary),
            ...(isPlanReview ? { plan: true as const } : {}),
        };
    }
    return {
        kind: 'question',
        questions: summary.questions.map(question => ({
            text: question.question,
            choices: fullForm ? [] : question.choices.map(choice => ({ title: choice.label, reason: choice.description ?? null })),
        })),
        ...(summary.questions.length === 1 && first.selection === 'single' && first.choices.length && !fullForm
            && !readAgentQuestionAnswerRefusalV1({ kind: request.kind, questionV1: request.questionV1, questionKind: request.questionKind })
            ? { singleChoiceAnswer: { key: first.answerKey, values: first.choices.map(choice => choice.value) } }
            : {}),
    };
}

/** Status projects opened pending content, including native operands before transcript publication. */
export function projectSessionStatusPendingRequestsV1(
    requests: readonly SessionPendingRequest[],
    includePresentation = false,
): NonNullable<SessionStatusResult['pendingRequests']> {
    return requests.map(request => ({
        requestId: request.id,
        ...(includePresentation ? { presentation: {
            ...(request.createdAt !== null && request.createdAtIsTranscriptOnly !== true ? { requestCreatedAt: request.createdAt } : {}),
            content: projectSessionPendingRequestContentV1(request),
        } } : {}),
        ...(request.turnId ? { turnId: request.turnId } : {}),
        kind: request.kind,
        tool: request.tool,
        ...(request.arguments !== undefined ? { arguments: request.arguments } : {}),
        ...(request.nativeChoices ? { nativeChoices: {
            ...request.nativeChoices,
            choices: request.nativeChoices.choices.map(choice => ({ ...choice, response: { ...choice.response } })),
        } } : {}),
        ...(request.nativeChoiceAvailability ? { nativeChoiceAvailability: [...request.nativeChoiceAvailability] } : {}),
        ...(request.permissionOwnerLabel ? { permissionOwnerLabel: request.permissionOwnerLabel } : {}),
    }));
}

function projectNativeChoiceAvailability(request: SessionPendingRequest, facts: PendingRequestFacts): SessionPendingRequest {
    if (!request.nativeChoices) return request;
    const hostAvailability = new Map(request.nativeChoiceAvailability?.map(value => [value.choiceId, value]));
    return { ...request, ...(facts.permissionOwnerLabel ? { permissionOwnerLabel: facts.permissionOwnerLabel } : {}),
        nativeChoiceAvailability: request.nativeChoices.choices.map(choice => {
            const host = hostAvailability.get(choice.id);
            // Host policy refusals survive; a host allow still needs this viewer's authority.
            if (host?.allowed === false) return host;
            return { choiceId: choice.id,
                ...evaluatePermissionResponseAuthorityV1({ response: choice.response, nativeScope: choice.scope,
                    relationship: facts.permissionRelationship }),
            };
        }) };
}

/** Request age never falls back to session activity; unknown dates follow known dates. */
export function comparePendingRequestsByAge(
    left: Pick<SessionPendingRequest, 'id' | 'createdAt'>,
    right: Pick<SessionPendingRequest, 'id' | 'createdAt'>,
): number {
    if (left.createdAt !== right.createdAt) {
        if (left.createdAt === null) return 1;
        if (right.createdAt === null) return -1;
        return left.createdAt - right.createdAt;
    }
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

export function selectOldestPendingRequest<T extends Pick<SessionPendingRequest, 'id' | 'createdAt'>>(
    requests: readonly T[],
): T | null {
    let oldest: T | null = null;
    for (const request of requests) {
        if (oldest === null || comparePendingRequestsByAge(request, oldest) < 0) oldest = request;
    }
    return oldest;
}

export type PendingRequestFlags = Readonly<{
    hasPendingPermissionRequests: boolean;
    hasPendingUserActionRequests: boolean;
}>;

export type SessionPendingRequestLists = Readonly<{
    permissionRequests: readonly SessionPendingRequest[];
    userActionRequests: readonly SessionPendingRequest[];
}>;

export type TranscriptRequestState =
    | Readonly<{
        status: 'pending';
        request: SessionPendingRequest;
        createdAt: number;
        transcriptOnly?: true;
    }>
    | Readonly<{
        status: 'terminal';
        createdAt: number;
        requestCreatedAt?: number;
        turnId?: string;
        terminalKind: 'hard' | 'soft_interrupted';
    }>;

/**
 * Single-use memo shared by the pending-request derivations of one caller
 * (e.g. one facts-list renderable build) so the transcript is walked at most
 * once per derivation pass. Callers holding an incrementally-maintained
 * aggregate (see `transcriptRenderableAggregate.ts`) pre-fill `states` so the
 * transcript is not walked at all.
 */
export type TranscriptRequestStatesCache = {
    states?: Map<string, TranscriptRequestState>;
};

const EMPTY_PENDING_REQUEST_FLAGS: PendingRequestFlags = {
    hasPendingPermissionRequests: false,
    hasPendingUserActionRequests: false,
};

function getRequestPermissionSuggestions(req: unknown): unknown[] | null {
    if (!req || typeof req !== 'object') return null;
    const suggestions = (req as { permissionSuggestions?: unknown }).permissionSuggestions;
    if (!Array.isArray(suggestions) || suggestions.length === 0) return null;
    return suggestions as unknown[];
}

function mergePendingRequestMetadata(
    preferred: SessionPendingRequest,
    secondary: SessionPendingRequest,
): SessionPendingRequest {
    const { requestCreatedAt, createdAtIsTranscriptOnly, revisesPlanRequestId: transcriptRevision, ...transcript } = preferred;
    // When AgentState names the occurrence, it also owns the plan's chain identity.
    const revisesPlanRequestId = secondary.createdAt === null
        ? secondary.revisesPlanRequestId ?? transcriptRevision : secondary.revisesPlanRequestId;
    return {
        ...transcript,
        ...(secondary.createdAt === null && requestCreatedAt !== undefined ? { requestCreatedAt } : {}),
        ...(secondary.createdAt === null && createdAtIsTranscriptOnly === true ? { createdAtIsTranscriptOnly: true } : {}),
        ...(secondary.inSidechain ? { inSidechain: true } : {}),
        ...(secondary.deferred ? { deferred: true } : {}),
        ...(revisesPlanRequestId ? { revisesPlanRequestId } : {}),
        ...(secondary.promptDescription ? { promptDescription: secondary.promptDescription } : {}),
        ...(secondary.nativeChoices ?? preferred.nativeChoices ? { nativeChoices: secondary.nativeChoices ?? preferred.nativeChoices } : {}),
        ...(secondary.nativeChoiceAvailability ?? preferred.nativeChoiceAvailability ? { nativeChoiceAvailability: secondary.nativeChoiceAvailability ?? preferred.nativeChoiceAvailability } : {}),
        ...(preferred.questionV1 ?? secondary.questionV1 ? { questionV1: preferred.questionV1 ?? secondary.questionV1 } : {}),
        ...(secondary.questionKind ?? preferred.questionKind ? { questionKind: secondary.questionKind ?? preferred.questionKind } : {}),
        // AgentState is the current-handler authority, even beside a retained transcript row.
        ...(secondary.currentHandler ?? preferred.currentHandler ? { currentHandler: secondary.currentHandler ?? preferred.currentHandler } : {}),
        ...(preferred.mcpTool ?? secondary.mcpTool ? { mcpTool: preferred.mcpTool ?? secondary.mcpTool } : {}),
        ...(preferred.responseTarget ?? secondary.responseTarget
            ? { responseTarget: preferred.responseTarget ?? secondary.responseTarget }
            : {}),
        ...(preferred.turnId
            ? { turnId: preferred.turnId }
            : secondary.turnId
                ? { turnId: secondary.turnId }
                : {}),
        ...(preferred.source
            ? { source: preferred.source }
            : secondary.source
                ? { source: secondary.source }
                : {}),
        // A question is answered as AgentState publishes it (its own-words field, for one); the row keeps what the Agent sent.
        arguments: (secondary.kind === 'user_action' ? secondary.arguments ?? preferred.arguments : preferred.arguments ?? secondary.arguments),
        // An answer names the question by the time AgentState holds; a transcript row is written later.
        createdAt: secondary.kind === 'user_action' ? secondary.createdAt : secondary.createdAt ?? preferred.createdAt,
        ...(preferred.permissionSuggestions
            ? { permissionSuggestions: preferred.permissionSuggestions }
            : secondary.permissionSuggestions
                ? { permissionSuggestions: secondary.permissionSuggestions }
                : {}),
    };
}

function isPendingRequestCoveredByCompleted(
    completedRequests: Record<string, unknown> | null | undefined,
    requestId: string,
    createdAt: number | null,
    request?: unknown,
    requestCoverage?: AgentStateRequestCoverageOptions,
): boolean {
    if (isAgentStateRequestCoveredByCompletedRequests({
        requestId,
        request: request ?? { createdAt: createdAt ?? 0 },
        completedRequests,
        options: requestCoverage,
    })) {
        return true;
    }

    const publicCompletion = SessionPublicCompletedRequestV1Schema.safeParse(
        completedRequests?.[requestId],
    );
    if (!publicCompletion.success || createdAt === null) return false;
    const requestRecord = request && typeof request === 'object' && !Array.isArray(request)
        ? request as Record<string, unknown>
        : {};
    const requestTool = typeof requestRecord.tool === 'string' ? requestRecord.tool : null;
    const requestKind = typeof requestRecord.kind === 'string' ? requestRecord.kind : null;
    return publicCompletion.data.createdAt === createdAt
        && publicCompletion.data.completedAt >= createdAt
        && requestTool === publicCompletion.data.tool
        && (
            requestKind === null
            || publicCompletion.data.kind === undefined
            || requestKind === publicCompletion.data.kind
        );
}

/**
 * Canonical transcript request-state merge. Given the state currently held for
 * a request id and a newly observed state, returns the state that wins.
 * Shared by the full transcript fold below and by the incremental aggregate
 * maintenance in `sync/domains/messages/transcriptRenderableAggregate.ts`.
 */
export function mergeTranscriptRequestState(
    previousState: TranscriptRequestState | undefined,
    nextState: TranscriptRequestState,
): TranscriptRequestState {
    if (!previousState) {
        return nextState;
    }

    if (nextState.status === 'terminal') {
        if (
            previousState.status !== 'terminal'
            || nextState.createdAt > previousState.createdAt
            || (
                nextState.createdAt === previousState.createdAt
                && nextState.terminalKind === 'hard'
                && previousState.terminalKind !== 'hard'
            )
        ) {
            return nextState;
        }
        return previousState;
    }

    if (previousState.status === 'terminal') {
        return nextState.createdAt > previousState.createdAt ? nextState : previousState;
    }

    return nextState.createdAt >= previousState.createdAt ? nextState : previousState;
}

function updateTranscriptRequestState(
    states: Map<string, TranscriptRequestState>,
    requestId: string,
    nextState: TranscriptRequestState,
): void {
    states.set(requestId, mergeTranscriptRequestState(states.get(requestId), nextState));
}

export function collectTranscriptRequestStates(
    messages: ReadonlyArray<Message> | null | undefined,
    completedRequests: Record<string, unknown> | null | undefined,
    states: Map<string, TranscriptRequestState>,
    requestCoverage?: AgentStateRequestCoverageOptions,
    inSidechain = false,
): void {
    if (!Array.isArray(messages) || messages.length === 0) return;

    for (const message of messages) {
        if (!message || message.kind !== 'tool-call') continue;

        const permission = message.tool?.permission;
        const requestId = typeof permission?.id === 'string'
            ? permission.id.trim()
            : typeof message.tool?.id === 'string'
                ? message.tool.id.trim()
                : '';
        const toolName = typeof message.tool?.name === 'string' ? message.tool.name.trim() : '';
        const createdAt = typeof message.createdAt === 'number' ? message.createdAt : 0;
        const permissionStatus = typeof permission?.status === 'string' ? permission.status : null;
        const isQuestion = isStructuredAgentQuestion({ toolName, requestKind: permission?.kind });
        const transcriptOnly = permission == null && message.tool.state === 'running'
            && !message.tool.endedWithSession && isQuestion;
        const turnId = permission?.turnId ?? (transcriptOnly ? message.meta?.runtimeTurnId ?? undefined : undefined);

        if (requestId && toolName && (permissionStatus || transcriptOnly)) {
            if (
                (permissionStatus === 'pending' || transcriptOnly)
                && !isPendingRequestCoveredByCompleted(completedRequests, requestId, createdAt, {
                    tool: toolName,
                    turnId,
                    source: permission?.source,
                    kind: permission?.kind,
                    arguments: message.tool?.input,
                    createdAt,
                    nativeChoices: permission?.nativeChoices,
                }, requestCoverage)
            ) {
                updateTranscriptRequestState(states, requestId, {
                    status: 'pending',
                    createdAt,
                    ...(transcriptOnly ? { transcriptOnly: true } : {}),
                    request: {
                        id: requestId,
                        ...(isQuestion && (message.realID || message.seq != null) ? { messageId: message.id } : {}),
                        ...(inSidechain ? { inSidechain: true } : {}),
                        ...(turnId !== undefined ? { turnId } : {}),
                        ...(permission?.source !== undefined ? { source: permission.source } : {}),
                        ...(permission?.nativeChoices ? { nativeChoices: permission.nativeChoices } : {}),
                        ...(permission?.requestCreatedAt !== undefined ? { requestCreatedAt: permission.requestCreatedAt } : {}),
                        ...(permission?.revisesPlanRequestId ? { revisesPlanRequestId: permission.revisesPlanRequestId } : {}),
                        ...(permission?.nativeChoiceAvailability ? { nativeChoiceAvailability: permission.nativeChoiceAvailability } : {}),
                        tool: toolName,
                        kind: resolveAgentRequestKind({ toolName, requestKind: permission?.kind }),
                        arguments: message.tool?.input,
                        createdAt,
                        ...(permission?.mcpTool ? { mcpTool: permission.mcpTool } : {}),
                        ...(Array.isArray(permission?.suggestions) && permission.suggestions.length > 0
                            ? { permissionSuggestions: permission.suggestions }
                            : {}),
                    },
                });
            } else if (permissionStatus && permissionStatus !== 'pending') {
                updateTranscriptRequestState(states, requestId, {
                    status: 'terminal',
                    createdAt,
                    requestCreatedAt: permission?.requestCreatedAt,
                    turnId,
                    terminalKind: isRequestInterruptedPlaceholder({
                        permission,
                        result: message.tool?.result as { error?: unknown } | null | undefined,
                    })
                        ? 'soft_interrupted'
                        : 'hard',
                });
            }
        }

        collectTranscriptRequestStates(message.children ?? [], completedRequests, states, requestCoverage, true);
    }
}

function getTranscriptRequestStates(
    facts: PendingRequestFacts,
    messages?: ReadonlyArray<Message>,
    statesCache?: TranscriptRequestStatesCache,
): Map<string, TranscriptRequestState> {
    if (statesCache?.states) {
        return statesCache.states;
    }
    const transcriptMessages = messages ?? [];
    const states = new Map<string, TranscriptRequestState>();
    collectTranscriptRequestStates(
        transcriptMessages,
        facts.presentationCompletedRequests,
        states,
        facts.requestCoverage,
    );
    if (statesCache) {
        statesCache.states = states;
    }
    return states;
}

function isPendingTranscriptState(facts: PendingRequestFacts, state: TranscriptRequestState): state is Extract<TranscriptRequestState, { status: 'pending' }> {
    return state.status === 'pending' && (!state.transcriptOnly || facts.agentState === null);
}

export function listPendingTranscriptRequests(
    facts: PendingRequestFacts,
    messages?: ReadonlyArray<Message>,
    statesCache?: TranscriptRequestStatesCache,
): SessionPendingRequest[] {
    const isQuestionOpen = createPendingQuestionOpenPredicate(facts);
    return Array.from(getTranscriptRequestStates(facts, messages, statesCache).values())
        .flatMap((state) => (isPendingTranscriptState(facts, state) && isQuestionOpen(state.request)
            ? [projectNativeChoiceAvailability(state.request, facts)] : []));
}

type PendingAgentStateRequestFacts = Readonly<{
    requests?: Readonly<Record<string, Pick<NonNullable<AgentState['requests']>[string],
        'tool' | 'kind' | 'source' | 'arguments' | 'createdAt' | 'turnId' | 'sidechainId' | 'revisesPlanRequestId'
        | 'questionV1' | 'questionKind' | 'currentHandler' | 'deferred' | 'permissionSuggestions' | 'mcpTool'
        | 'promptDescription'> & Readonly<{ nativeChoices?: NativePermissionChoicesV1 | null; nativeChoiceAvailability?: readonly NativePermissionChoiceAvailabilityV1[] }>>> | null;
    completedRequests?: Readonly<Record<string, unknown>> | null;
}>;

function listPendingAgentStateRequests(
    agentState: PendingAgentStateRequestFacts | SessionActionConfirmationsV1 | null | undefined,
    requestCoverage?: AgentStateRequestCoverageOptions,
): SessionPendingRequest[] {
    const requests = agentState?.requests;
    if (!requests) return [];
    const completed = agentState?.completedRequests ?? null;

    return Object.entries(requests).flatMap(([id, request]) => {
        if (!request || typeof request !== 'object') return [];
        const toolName = typeof request.tool === 'string' ? request.tool.trim() : '';
        if (!toolName) return [];
        const createdAt = typeof request.createdAt === 'number' ? request.createdAt : null;
        if (isPendingRequestCoveredByCompleted(completed as Record<string, unknown> | null | undefined, id, createdAt, request, requestCoverage)) return [];
        const mcpTool = ResolvedMcpToolIdentityV1Schema.safeParse('mcpTool' in request ? request.mcpTool : undefined);
        const question = SessionQuestionContextV1Schema.safeParse('questionV1' in request ? request.questionV1 : undefined);
        const handler = SessionQuestionHandlerV1Schema.safeParse('currentHandler' in request ? request.currentHandler : undefined);
        return [{
            id,
            ...('sidechainId' in request && request.sidechainId ? { inSidechain: true as const } : {}),
            ...(typeof request.turnId === 'string' && request.turnId.trim().length > 0
                ? { turnId: request.turnId.trim() }
                : {}),
            ...(typeof request.source === 'string' && request.source.trim().length > 0
                ? { source: request.source.trim() }
                : {}),
            ...('responseTarget' in request && request.responseTarget
                ? { responseTarget: request.responseTarget }
                : {}),
            tool: toolName,
            kind: resolveAgentRequestKind({
                toolName,
                requestKind: request.kind,
            }),
            arguments: request.arguments,
            ...('promptDescription' in request && request.promptDescription ? { promptDescription: request.promptDescription } : {}),
            ...(mcpTool.success ? { mcpTool: mcpTool.data } : {}),
            ...(question.success ? { questionV1: question.data } : {}),
            ...(request.questionKind ? { questionKind: request.questionKind } : {}),
            ...(handler.success ? { currentHandler: handler.data } : {}),
            ...('deferred' in request && request.deferred === true ? { deferred: true as const } : {}),
            ...('nativeChoices' in request && request.nativeChoices ? { nativeChoices: request.nativeChoices } : {}),
            ...('revisesPlanRequestId' in request && request.revisesPlanRequestId ? { revisesPlanRequestId: request.revisesPlanRequestId } : {}),
            ...('nativeChoiceAvailability' in request && request.nativeChoiceAvailability ? { nativeChoiceAvailability: request.nativeChoiceAvailability } : {}),
            createdAt,
            ...(getRequestPermissionSuggestions(request) ? { permissionSuggestions: getRequestPermissionSuggestions(request) } : {}),
        }];
    });
}

export function derivePendingRequestFlagsFromAgentState(
    agentState: PendingAgentStateRequestFacts | SessionActionConfirmationsV1 | null | undefined,
    requestCoverage?: AgentStateRequestCoverageOptions,
): PendingRequestFlags {
    return derivePendingRequestFlagsFromRequests(listPendingAgentStateRequests(agentState, requestCoverage));
}

function derivePendingRequestFlagsFromRequests(requests: readonly SessionPendingRequest[]): PendingRequestFlags {
    if (requests.length === 0) {
        return EMPTY_PENDING_REQUEST_FLAGS;
    }
    return {
        hasPendingPermissionRequests: requests.some((request) => resolvePendingRequestAttentionReasonV1(request) === 'permission_required'),
        hasPendingUserActionRequests: requests.some((request) => !request.deferred && resolvePendingRequestAttentionReasonV1(request) === 'user_action_required'),
    };
}

function shouldUseProjectedPendingRequestCounts(facts: PendingRequestFacts, transcriptStates: Map<string, TranscriptRequestState>): boolean {
    if (
        typeof facts.projected?.permissionCount !== 'number'
        && typeof facts.projected?.userActionCount !== 'number'
    ) {
        return false;
    }

    let hasPendingTranscriptRequests = false;
    let newestTerminalTranscriptCreatedAt = 0;
    for (const state of transcriptStates.values()) {
        if (isPendingTranscriptState(facts, state)) {
            hasPendingTranscriptRequests = true;
        } else if (state.status === 'terminal') {
            newestTerminalTranscriptCreatedAt = Math.max(newestTerminalTranscriptCreatedAt, state.createdAt);
        }
    }
    if (hasPendingTranscriptRequests) {
        return true;
    }

    if (newestTerminalTranscriptCreatedAt === 0) {
        return true;
    }

    const projectedObservedAt = readProjectedPendingRequestObservedAt(facts);
    const projectedReferenceAt = projectedObservedAt
        ?? facts.projected?.referenceAt ?? null;
    return projectedReferenceAt !== null
        && projectedReferenceAt > newestTerminalTranscriptCreatedAt;
}

function hasProjectedPendingRequestCounts(facts: PendingRequestFacts): boolean {
    return typeof facts.projected?.permissionCount === 'number'
        || typeof facts.projected?.userActionCount === 'number';
}

function hasPendingAgentRequests(facts: PendingRequestFacts): boolean {
    return listPendingAgentStateRequests(facts.agentState, facts.requestCoverage).some(request => !request.deferred)
        || listPendingAgentStateRequests(facts.actionConfirmations).length > 0;
}

function readProjectedPendingRequestFlags(facts: PendingRequestFacts, hasOpenAgentQuestions: boolean): PendingRequestFlags {
    return {
        hasPendingPermissionRequests: (facts.projected?.permissionCount ?? 0) > 0,
        hasPendingUserActionRequests: facts.agentState != null
            ? hasOpenAgentQuestions
            : facts.archivedAt == null && (facts.projected?.userActionCount ?? 0) > 0,
    };
}

function readProjectedPendingRequestObservedAt(facts: PendingRequestFacts): number | null {
    const value = facts.projected?.observedAt;
    return typeof value === 'number' && Number.isFinite(value) && value >= 0
        ? Math.trunc(value)
        : null;
}




export function deriveLatestPendingAgentStateRequestObservedAt(agentState: AgentState | null | undefined): number | null {
    let latest: number | null = null;
    for (const request of Object.values(agentState?.requests ?? {})) {
        if (request.deferred) continue;
        const createdAt = typeof request?.createdAt === 'number' && Number.isFinite(request.createdAt)
            ? Math.trunc(request.createdAt)
            : null;
        if (createdAt === null) continue;
        latest = latest === null ? createdAt : Math.max(latest, createdAt);
    }
    return latest;
}


function hasProjectedPendingRequests(facts: PendingRequestFacts): boolean {
    return (facts.projected?.permissionCount ?? 0) > 0
        || (facts.projected?.userActionCount ?? 0) > 0;
}

export function shouldReadTranscriptForPendingRequests(facts: PendingRequestFacts): boolean {
    if (facts.active !== true) {
        return false;
    }

    if (hasProjectedPendingRequestCounts(facts)) {
        return hasProjectedPendingRequests(facts);
    }

    if (hasPendingAgentRequests(facts)) {
        return true;
    }

    return true;
}

/** Whether request details need the app's stored transcript when none was supplied. */
export function shouldReadTranscriptForPendingRequestList(facts: PendingRequestFacts): boolean {
    return facts.active && (
        shouldReadTranscriptForPendingRequests(facts)
        || hasPendingAgentRequests(facts)
    );
}

export type PendingQuestionListOptions = Readonly<{ includeDeferredQuestions?: boolean }>;

export function listPendingRequests(
    facts: PendingRequestFacts,
    messages?: ReadonlyArray<Message>,
    statesCache?: TranscriptRequestStatesCache,
    options?: PendingQuestionListOptions,
): SessionPendingRequest[] {
    const sharedActionState = facts.actionConfirmations;
    const isQuestionOpen = createPendingQuestionOpenPredicate(facts, options);
    const pendingAgentStateRequests = [
        ...listPendingAgentStateRequests(facts.agentState, facts.requestCoverage).filter(isQuestionOpen),
        ...listPendingAgentStateRequests(sharedActionState),
    ];

    if (facts.active !== true) {
        return pendingAgentStateRequests.filter((request) => request.kind === 'user_action')
            .map(request => projectNativeChoiceAvailability(request, facts));
    }

    // A pre-filled states cache stands in for the transcript, so the
    // storage-read short-circuit must not fire when one is provided.
    if (
        !messages
        && !statesCache?.states
        && !shouldReadTranscriptForPendingRequestList(facts)
        && !pendingAgentStateRequests.some(request => request.deferred)
    ) {
        return [];
    }

    const transcriptStates = getTranscriptRequestStates(facts, messages, statesCache);
    const pending = new Map<string, SessionPendingRequest>();
    const pendingTranscriptRequests = Array.from(transcriptStates.values())
        .flatMap((state) => (isPendingTranscriptState(facts, state) && isPendingRequestCurrent(facts, state.request, state, isQuestionOpen) ? [state.request] : []));

    for (const request of pendingTranscriptRequests) {
        // A transcript row's time cannot identify the occurrence held by the Agent.
        const transcriptOnlyRequest = facts.agentState === null;
        pending.set(request.id, transcriptOnlyRequest ? { ...request, createdAtIsTranscriptOnly: true } : request);
    }

    for (const request of pendingAgentStateRequests) {
        if (!isPendingRequestCurrent(facts, request, transcriptStates.get(request.id), isQuestionOpen)) continue;
        const transcriptRequest = pending.get(request.id);
        const canMerge = transcriptRequest && matchesPendingRequestTranscript(pendingRequestOccurrenceFacts(request), transcriptRequest);
        pending.set(request.id, canMerge ? mergePendingRequestMetadata(transcriptRequest, request) : request);
    }

    return Array.from(pending.values(), request => projectNativeChoiceAvailability(request, facts));
}

function isPendingRequestCurrent(facts: PendingRequestFacts, request: SessionPendingRequest, state: TranscriptRequestState | undefined,
    isQuestionOpen: (request: SessionPendingRequest) => boolean): boolean {
    if (!isQuestionOpen(request)) return false;
    if (state?.status === 'terminal' && state.terminalKind === 'hard') {
        // A linked decision is displayed on the tool's row, which can predate the approval.
        const sameOccurrence = state.requestCreatedAt !== undefined && request.createdAt !== null
            ? state.requestCreatedAt === request.createdAt && matchesPendingRequestTranscript({ turnId: state.turnId }, request)
            : (request.createdAt ?? 0) <= state.createdAt;
        if (sameOccurrence) return false;
    }
    if (isSessionActionConfirmationRequest(request) || resolvePendingRequestAttentionReasonV1(request) !== 'permission_required'
        || facts.projected?.permissionCount !== 0) return true;
    const observedAt = readProjectedPendingRequestObservedAt(facts);
    return observedAt === null || (request.createdAt !== null && request.createdAt > observedAt);
}

/** When the ledger is withheld, a pending transcript question also needs projected question attention. */
function createPendingQuestionOpenPredicate(facts: PendingRequestFacts, options?: PendingQuestionListOptions): (request: SessionPendingRequest) => boolean {
    let cancelledTurnIds: Set<string> | undefined;
    return request => {
        if (resolvePendingRequestAttentionReasonV1(request) !== 'user_action_required') return true;
        if (facts.archivedAt != null) return false;
        const current = facts.agentState?.requests?.[request.id];
        if (current?.deferred && options?.includeDeferredQuestions !== true) return false;
        if (facts.agentState != null ? current === undefined : (facts.projected?.userActionCount ?? 0) <= 0) return false;
        const turnId = (current === undefined ? request.turnId : current.turnId)?.trim();
        if (!turnId) return true;
        if (!cancelledTurnIds) {
            cancelledTurnIds = new Set<string>();
            // Only Turn cancellation (Stop/Archive) closes Turn-bound questions; continue/lasting questions outlive completed/failed Turns.
            for (const turn of facts.sessionTurns?.turns ?? []) {
                if (turn.status === 'cancelled') cancelledTurnIds.add(turn.turnId);
            }
            if (facts.latestTurnId && facts.latestTurnStatus === 'cancelled') {
                cancelledTurnIds.add(facts.latestTurnId);
            }
        }
        return !cancelledTurnIds.has(turnId);
    };
}

/** An unstamped summary cannot retire a native request; a newer stamped observation or exact completion can. */
function hasUnprojectedAgentPermissionRequest(facts: PendingRequestFacts, transcriptStates: Map<string, TranscriptRequestState>,
    isQuestionOpen: (request: SessionPendingRequest) => boolean): boolean {
    return listPendingAgentStateRequests(facts.agentState, facts.requestCoverage).some(request =>
        resolvePendingRequestAttentionReasonV1(request) === 'permission_required'
        && isPendingRequestCurrent(facts, request, transcriptStates.get(request.id), isQuestionOpen));
}

export function listPendingPermissionRequests(
    facts: PendingRequestFacts,
    messages?: ReadonlyArray<Message>,
    statesCache?: TranscriptRequestStatesCache,
): SessionPendingRequest[] {
    return listPendingRequests(facts, messages, statesCache).filter((request) =>
        resolveAgentRequestKind({ toolName: request.tool, requestKind: request.kind }) !== 'user_action'
    );
}

export function listPendingUserActionRequests(
    facts: PendingRequestFacts,
    messages?: ReadonlyArray<Message>,
    statesCache?: TranscriptRequestStatesCache,
): SessionPendingRequest[] {
    return listPendingRequests(facts, messages, statesCache).filter((request) => request.kind === 'user_action');
}

function latestPendingRequestCreatedAt(requests: readonly SessionPendingRequest[]): number | null {
    let latest: number | null = null;
    for (const request of requests) {
        const createdAt = request.createdAt;
        if (typeof createdAt !== 'number' || !Number.isFinite(createdAt) || createdAt < 0) continue;
        latest = latest === null ? Math.trunc(createdAt) : Math.max(latest, Math.trunc(createdAt));
    }
    return latest;
}

export function deriveLatestPendingRequestObservedAt(
    facts: PendingRequestFacts,
    messages?: ReadonlyArray<Message>,
    statesCache?: TranscriptRequestStatesCache,
): number | null {
    if (facts.active !== true) {
        return latestPendingRequestCreatedAt(listPendingRequests(facts, messages, statesCache));
    }

    if (hasProjectedPendingRequestCounts(facts)) {
        const pendingFlags = derivePendingRequestFlags(facts, messages, statesCache);
        if (!pendingFlags.hasPendingPermissionRequests && !pendingFlags.hasPendingUserActionRequests) {
            return null;
        }
        if (hasProjectedPendingRequests(facts)) {
            const projectedObservedAt = readProjectedPendingRequestObservedAt(facts);
            if (projectedObservedAt !== null) {
                return projectedObservedAt;
            }
        }
    }

    return latestPendingRequestCreatedAt(listPendingRequests(facts, messages, statesCache));
}

export function listPendingRequestLists(
    facts: PendingRequestFacts,
    messages?: ReadonlyArray<Message>,
    statesCache?: TranscriptRequestStatesCache,
    options?: PendingQuestionListOptions,
): SessionPendingRequestLists {
    const requests = listPendingRequests(facts, messages, statesCache, options);
    if (requests.length === 0) {
        return {
            permissionRequests: [],
            userActionRequests: [],
        };
    }

    return {
        permissionRequests: requests.filter((request) =>
            resolveAgentRequestKind({ toolName: request.tool, requestKind: request.kind }) !== 'user_action'
        ),
        userActionRequests: requests.filter((request) => request.kind === 'user_action'),
    };
}

export function derivePendingRequestFlags(
    facts: PendingRequestFacts,
    messages?: ReadonlyArray<Message>,
    statesCache?: TranscriptRequestStatesCache,
): PendingRequestFlags {
    if (facts.active !== true) {
        return derivePendingRequestFlagsFromRequests(listPendingRequests(facts, messages, statesCache));
    }

    const actionFlags = derivePendingRequestFlagsFromAgentState(
        facts.actionConfirmations,
    );
    const isQuestionOpen = createPendingQuestionOpenPredicate(facts);
    const agentStateFlags = derivePendingRequestFlagsFromRequests(
        listPendingAgentStateRequests(facts.agentState, facts.requestCoverage).filter(isQuestionOpen),
    );

    if (hasProjectedPendingRequestCounts(facts)) {
        const transcriptStates = getTranscriptRequestStates(facts, messages, statesCache);
        const agentPermissionRequired = hasUnprojectedAgentPermissionRequest(facts, transcriptStates, isQuestionOpen);
        const projectedFlags = readProjectedPendingRequestFlags(facts, agentStateFlags.hasPendingUserActionRequests);
        if (shouldUseProjectedPendingRequestCounts(facts, transcriptStates)) {
            return {
                hasPendingPermissionRequests:
                    projectedFlags.hasPendingPermissionRequests
                    || agentPermissionRequired
                    || listPendingAgentStateRequests(facts.agentState, facts.requestCoverage).some(isSessionActionConfirmationRequest)
                    || actionFlags.hasPendingPermissionRequests,
                hasPendingUserActionRequests:
                    projectedFlags.hasPendingUserActionRequests
                    || actionFlags.hasPendingUserActionRequests,
            };
        }
        const pendingTranscriptRequests = Array.from(transcriptStates.values())
            .flatMap((state) => (isPendingTranscriptState(facts, state) && isPendingRequestCurrent(facts, state.request, state, isQuestionOpen) ? [state.request] : []));
        return {
            hasPendingPermissionRequests:
                pendingTranscriptRequests.some((request) => resolvePendingRequestAttentionReasonV1(request) === 'permission_required')
                || agentPermissionRequired
                || actionFlags.hasPendingPermissionRequests,
            hasPendingUserActionRequests:
                // Terminal transcript records carry IDs; the projected count does not.
                projectedFlags.hasPendingUserActionRequests
                || pendingTranscriptRequests.some((request) => resolvePendingRequestAttentionReasonV1(request) === 'user_action_required')
                || actionFlags.hasPendingUserActionRequests,
        };
    }

    const transcriptStates = getTranscriptRequestStates(facts, messages, statesCache);
    if (shouldUseProjectedPendingRequestCounts(facts, transcriptStates)) {
        const projectedFlags = readProjectedPendingRequestFlags(facts, agentStateFlags.hasPendingUserActionRequests);
        return {
            hasPendingPermissionRequests:
                projectedFlags.hasPendingPermissionRequests || actionFlags.hasPendingPermissionRequests,
            hasPendingUserActionRequests:
                projectedFlags.hasPendingUserActionRequests || actionFlags.hasPendingUserActionRequests,
        };
    }

    const requests = listPendingRequests(facts, messages, statesCache);
    if (requests.length === 0) {
        return EMPTY_PENDING_REQUEST_FLAGS;
    }

    return {
        hasPendingPermissionRequests: requests.some((request) => resolvePendingRequestAttentionReasonV1(request) === 'permission_required'),
        hasPendingUserActionRequests: requests.some((request) => !request.deferred && resolvePendingRequestAttentionReasonV1(request) === 'user_action_required'),
    };
}
