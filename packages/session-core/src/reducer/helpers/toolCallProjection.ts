import type { ToolCall } from "../../messages/messageTypes.js";
import { SessionPermissionApprovalReviewerClaimV1Schema, SessionPermissionDecisionActorV1Schema } from '@happier-dev/protocol/sessions/permissions/v1';
import { ResolvedMcpToolIdentityV1Schema } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import { SessionQuestionHandlerV1Schema } from '@happier-dev/protocol/sessions/permissions/v1';

export type ReducerStoredPermission = {
    tool: string;
    arguments: any;
    createdAt: number;
    requestCreatedAt?: number;
    completedAt?: number;
    status: 'pending' | 'approved' | 'denied' | 'canceled';
    turnId?: string;
    source?: string;
    kind?: string;
    reason?: string;
    canceledCause?: NonNullable<ToolCall['permission']>['canceledCause'];
    mode?: string;
    allowedTools?: string[];
    // Backward-compatible field name used by some clients/agents.
    allowTools?: string[];
    suggestions?: unknown;
    nativeChoices?: NonNullable<ToolCall['permission']>['nativeChoices'];
    nativeChoiceAvailability?: NonNullable<ToolCall['permission']>['nativeChoiceAvailability'];
    nativeChoice?: NonNullable<ToolCall['permission']>['nativeChoice'];
    mcpTool?: NonNullable<ToolCall['permission']>['mcpTool'];
    decision?: 'approved' | 'approved_for_session' | 'approved_execpolicy_amendment' | 'denied' | 'abort';
    decisionActor?: NonNullable<ToolCall['permission']>['decisionActor'];
    answeredBy?: NonNullable<ToolCall['permission']>['answeredBy'];
    questionAnswer?: NonNullable<ToolCall['permission']>['questionAnswer'];
};

export function resolveStoredPermissionAllowedTools(permission: Pick<ReducerStoredPermission, 'allowedTools' | 'allowTools'>): string[] | undefined {
    return permission.allowedTools ?? permission.allowTools;
}

export function buildToolPermissionFromStored(
    toolId: string,
    permission: ReducerStoredPermission,
): NonNullable<ToolCall['permission']> {
    return {
        id: toolId,
        turnId: permission.turnId,
        requestCreatedAt: permission.requestCreatedAt,
        source: permission.source,
        status: permission.status,
        kind: permission.kind,
        reason: permission.reason,
        ...(permission.canceledCause ? { canceledCause: permission.canceledCause } : {}),
        mode: permission.mode,
        allowedTools: resolveStoredPermissionAllowedTools(permission),
        decision: permission.decision,
        suggestions: permission.suggestions,
        ...(permission.nativeChoices ? { nativeChoices: permission.nativeChoices } : {}),
        ...(permission.nativeChoiceAvailability ? { nativeChoiceAvailability: permission.nativeChoiceAvailability } : {}),
        ...(permission.nativeChoice ? { nativeChoice: permission.nativeChoice } : {}),
        ...(permission.mcpTool ? { mcpTool: permission.mcpTool } : {}),
        ...(permission.decisionActor ? { decisionActor: permission.decisionActor } : {}),
        ...(permission.answeredBy ? { answeredBy: permission.answeredBy } : {}),
        ...(permission.questionAnswer ? { questionAnswer: permission.questionAnswer } : {}),
    };
}

export function getCompletedAllowedTools(completed: Readonly<{
    allowedTools?: unknown;
    allowTools?: unknown;
    updatedPermissions?: unknown;
}>): string[] | undefined {
    const list = completed.allowedTools ?? completed.allowTools;
    if (Array.isArray(list)) return list.filter((item): item is string => typeof item === 'string');

    if (!Array.isArray(completed.updatedPermissions) || completed.updatedPermissions.length === 0) {
        return undefined;
    }

    const derived = new Set<string>();
    for (const update of completed.updatedPermissions) {
        if (!update || typeof update !== 'object' || Array.isArray(update)) continue;
        const rec = update as Record<string, unknown>;
        if (rec.type !== 'addRules' || rec.behavior !== 'allow') continue;
        const rules = rec.rules;
        if (!Array.isArray(rules) || rules.length === 0) continue;
        for (const rule of rules) {
            if (!rule || typeof rule !== 'object' || Array.isArray(rule)) continue;
            const ruleRecord = rule as Record<string, unknown>;
            const toolName = ruleRecord.toolName;
            if (typeof toolName !== 'string' || toolName.length === 0) continue;
            const ruleContent = ruleRecord.ruleContent;
            if (typeof ruleContent === 'string' && ruleContent.length > 0) {
                derived.add(`${toolName}(${ruleContent})`);
            } else {
                derived.add(toolName);
            }
        }
    }

    return derived.size > 0 ? Array.from(derived) : undefined;
}

export function buildReducerStoredPermissionFromCompletedRequest(completed: Readonly<{
    tool: string;
    arguments: any;
    createdAt?: number | null;
    completedAt?: number | null;
    status: 'approved' | 'denied' | 'canceled';
    kind?: string | null;
    turnId?: string;
    source?: string;
    reason?: string | null;
    canceledCause?: ReducerStoredPermission['canceledCause'];
    mode?: string | null;
    allowedTools?: unknown;
    allowTools?: unknown;
    updatedPermissions?: unknown;
    decision?: ReducerStoredPermission['decision'] | null;
    permissionDecisionActorV1?: unknown;
    permissionDecisionClaimV1?: unknown;
    answeredBy?: unknown;
    structuredAnswersV1?: unknown;
    answerConsentOutcome?: NonNullable<ReducerStoredPermission['questionAnswer']>['answerConsentOutcome'];
    answerDetails?: unknown;
    answers?: unknown;
    secretAnsweredQuestionIds?: readonly string[];
    mcpTool?: unknown;
    nativeChoices?: ReducerStoredPermission['nativeChoices'];
    nativeChoiceAvailability?: ReducerStoredPermission['nativeChoiceAvailability'];
    nativeChoice?: ReducerStoredPermission['nativeChoice'];
}>): ReducerStoredPermission {
    const actor = completed.permissionDecisionActorV1 !== undefined
        ? SessionPermissionDecisionActorV1Schema.safeParse(completed.permissionDecisionActorV1)
        : null;
    const answeredBy = completed.answeredBy !== undefined
        ? SessionQuestionHandlerV1Schema.safeParse(completed.answeredBy)
        : null;
    const mcpTool = completed.mcpTool !== undefined
        ? ResolvedMcpToolIdentityV1Schema.safeParse(completed.mcpTool)
        : null;
    const reviewerClaim = completed.permissionDecisionClaimV1 !== undefined
        ? SessionPermissionApprovalReviewerClaimV1Schema.safeParse(completed.permissionDecisionClaimV1)
        : null;
    const decisionActor = reviewerClaim?.success && completed.status === 'approved'
        ? { kind: 'approvalReviewer' as const }
        : actor?.success && actor.data.kind !== 'approvalReviewer' ? actor.data : undefined;
    const answers = completed.structuredAnswersV1 ?? completed.answers;
    return {
        tool: completed.tool,
        arguments: completed.arguments,
        createdAt: completed.createdAt || Date.now(),
        requestCreatedAt: completed.createdAt ?? undefined,
        completedAt: completed.completedAt || undefined,
        status: completed.status,
        turnId: completed.turnId,
        source: completed.source,
        kind: typeof completed.kind === 'string' ? completed.kind : undefined,
        reason: completed.reason || undefined,
        ...(completed.canceledCause ? { canceledCause: completed.canceledCause } : {}),
        mode: completed.mode || undefined,
        allowedTools: getCompletedAllowedTools(completed),
        decision: completed.decision || undefined,
        ...(completed.nativeChoices ? { nativeChoices: completed.nativeChoices } : {}),
        ...(completed.nativeChoiceAvailability ? { nativeChoiceAvailability: completed.nativeChoiceAvailability } : {}),
        ...(completed.nativeChoice ? { nativeChoice: completed.nativeChoice } : {}),
        ...(mcpTool?.success ? { mcpTool: mcpTool.data } : {}),
        ...(decisionActor ? { decisionActor } : {}),
        ...(answeredBy?.success ? { answeredBy: answeredBy.data } : {}),
        ...(completed.status === 'approved' && (answers != null || completed.answerConsentOutcome !== undefined) ? {
            questionAnswer: {
                answers: answers ?? {},
                ...(completed.answerConsentOutcome !== undefined ? { answerConsentOutcome: completed.answerConsentOutcome } : {}),
                ...(completed.answerDetails === undefined ? {} : { answerDetails: completed.answerDetails }),
                ...(completed.secretAnsweredQuestionIds?.length ? { secretAnsweredQuestionIds: completed.secretAnsweredQuestionIds } : {}),
            },
        } : {}),
    };
}

export function applyStoredPermissionTerminalState(
    toolCall: ToolCall,
    permission: ReducerStoredPermission,
    fallbackCompletedAt: number,
): void {
    if (permission.status === 'approved' || permission.status === 'pending') return;

    toolCall.state = 'error';
    toolCall.completedAt = permission.completedAt || fallbackCompletedAt;
    if (permission.reason) {
        toolCall.result = { error: permission.reason };
    }
}

export function createTranscriptToolCallProjection(params: Readonly<{
    toolId: string;
    sourceToolId?: string;
    toolName: string;
    toolInput: unknown;
    description: string | null;
    messageCreatedAt: number;
    permission?: ReducerStoredPermission;
    isPendingPermissionRequest: boolean;
}>): Readonly<{
    toolCall: ToolCall;
    pendingPermission?: ReducerStoredPermission;
}> {
    const toolInput = params.permission ? params.permission.arguments : params.toolInput;
    const toolCreatedAt = params.permission ? params.permission.createdAt : params.messageCreatedAt;
    const pendingPermission: ReducerStoredPermission | undefined = !params.permission
        && params.isPendingPermissionRequest
        ? {
            tool: params.toolName,
            arguments: params.toolInput,
            createdAt: params.messageCreatedAt,
            status: 'pending',
        } : undefined;
    const toolCall: ToolCall = {
        id: params.toolId,
        ...(params.sourceToolId ? { sourceToolId: params.sourceToolId } : {}),
        name: params.toolName,
        state: 'running',
        input: toolInput,
        createdAt: toolCreatedAt,
        startedAt: pendingPermission ? null : params.messageCreatedAt,
        completedAt: null,
        description: params.description,
        result: undefined,
    };

    if (params.permission) {
        toolCall.permission = buildToolPermissionFromStored(params.toolId, params.permission);
        applyStoredPermissionTerminalState(toolCall, params.permission, params.messageCreatedAt);
    } else if (pendingPermission) {
        toolCall.permission = { id: params.toolId, status: 'pending' };
    }

    return {
        toolCall,
        pendingPermission,
    };
}
