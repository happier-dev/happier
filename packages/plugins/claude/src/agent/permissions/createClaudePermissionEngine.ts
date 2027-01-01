import type { AgentRuntimeContext, AgentSessionModesService } from '@happier-dev/plugin-sdk/agents/runtime';
import type { ApprovalInteractionOptions } from '@happier-dev/plugin-sdk/interactions';
import { describeToolPermissionRefusalV1 } from '@happier-dev/plugin-sdk/interactions';
import {
    NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE,
    type SessionPermissionDecisionResult as SessionPermissionDecisionResultV1,
    type SessionPermissionsService,
} from '@happier-dev/plugin-sdk/sessions';

import type { PermissionResult } from '../sdk/types.js';
import { mapToClaudePermissionMode, type ClaudeProviderPermissionMode } from '../runtime/permissionMode.js';
import { buildClaudePermissionChoices } from './permissionChoices.js';
import {
    isAskUserQuestionToolName,
    normalizeAskUserQuestionInputForPublication,
    normalizeAskUserQuestionAnswers,
    buildAskUserQuestionAnswersForClaude,
} from './askUserQuestion.js';

export const CLAUDE_NATIVE_QUESTION_REQUEST_SOURCE = 'claude_native_question';

export type ClaudeNativeChildApprovalRequest = AgentRuntimeContext['services']['interactions']['requestApproval'];

export type ClaudePermissionEngine = Readonly<{
    canCallTool(
        toolName: string,
        input: unknown,
        options?: Readonly<{
            requestId?: string | null;
            signal?: AbortSignal;
            toolUseId?: string | null;
            agentId?: string | null;
            requireExplicitApproval?: true;
            decisionReason?: string;
            removalSafetyCheck?: true;
            nativeSubagentInheritsPlan?: true;
            allowSessionEditGrant?: false;
            preToolUse?: true;
            useNativePermissionSuggestions?: true;
            permissionSuggestions?: readonly unknown[];
            onPermissionAbort?: () => void;
            requestNativeChildApproval?: ClaudeNativeChildApprovalRequest;
        }>,
        plainPlanExitCeiling?: ClaudeProviderPermissionMode,
    ): Promise<PermissionResult>;
}>;

export type ClaudePermissionDecision = SessionPermissionDecisionResultV1 & Readonly<{ reasonCode?: string }>;

export type ClaudePermissionContext = Readonly<{
    agentRuntime?: Readonly<{ modes?: AgentSessionModesService }>;
    logger?: Readonly<{ warn(message: string, fields?: Readonly<Record<string, unknown>>): void }>;

    sessions: Readonly<{
        current: Readonly<{
            permissions: Pick<SessionPermissionsService, 'requestDecision' | 'settleObservedDecision'>;
        }>;
    }>;
}>;

function readToolInputRecord(input: unknown): Record<string, unknown> | null {
    return input && typeof input === 'object' && !Array.isArray(input)
        ? input as Record<string, unknown>
        : null;
}

function normalizeToolInput(input: unknown): Record<string, unknown> {
    return readToolInputRecord(input) ?? {};
}

function resolveAllowedToolInput(
    toolName: string,
    normalizedInput: Record<string, unknown>,
    result: ClaudePermissionDecision,
): Record<string, unknown> {
    const baseInput = readToolInputRecord(result.updatedInput) ?? normalizedInput;
    if (!isAskUserQuestionToolName(toolName)) return baseInput;

    const answers = result.answers && Array.isArray(normalizedInput.questions)
        ? buildAskUserQuestionAnswersForClaude(normalizedInput.questions, result.answers, 'hook')
        : normalizeAskUserQuestionAnswers(result.answers);
    return answers ? { ...baseInput, answers } : baseInput;
}

function resolveRequestId(toolName: string, toolUseId?: string | null, requestId?: string | null): string {
    const explicit = typeof toolUseId === 'string' ? toolUseId.trim() : '';
    if (explicit) return explicit;
    const request = typeof requestId === 'string' ? requestId.trim() : '';
    if (request) return request;
    return `claude:${toolName}:${Date.now().toString(36)}`;
}

export function isExitPlanModeToolName(toolName: string): boolean {
    const normalized = typeof toolName === 'string' ? toolName.trim() : '';
    return normalized === 'ExitPlanMode' || normalized === 'exit_plan_mode';
}

function resolveAllowUpdatedPermissions(
    toolName: string,
    result: ClaudePermissionDecision,
    permissionModeAfterPlan: ClaudePermissionDecision['permissionModeAfterPlan'],
): readonly Readonly<Record<string, unknown>>[] | undefined {
    if (Array.isArray(result.updatedPermissions) && result.updatedPermissions.length > 0) {
        return result.updatedPermissions;
    }
    // An approval that names no next mode still ends Claude's plan mode.
    if (isExitPlanModeToolName(toolName)) {
        const mode = mapToClaudePermissionMode(permissionModeAfterPlan);
        return [{ type: 'setMode', mode: mode === 'plan' ? 'default' : mode, destination: 'session' }];
    }
    return undefined;
}

function claudePermissionOrder(mode: unknown): number | undefined {
    switch (mode) {
        case 'plan': return 0;
        case 'default': return 1;
        case 'acceptEdits':
        case 'auto': return 2;
        case 'bypassPermissions': return 3;
        default: return undefined;
    }
}

/** Intersect an admitted Start with a newer provider configuration before replying to Claude. */
export function limitClaudePlanExitPermission(
    result: PermissionResult,
    liveMode: ClaudeProviderPermissionMode,
    modeChangedWhileWaiting: boolean,
): PermissionResult {
    if (result.behavior !== 'allow' || !Array.isArray(result.updatedPermissions)) return result;
    return {
        ...result,
        updatedPermissions: result.updatedPermissions.map((update: unknown) => {
            const entry = readToolInputRecord(update);
            if (entry?.type !== 'setMode') return update;
            const requested = claudePermissionOrder(entry.mode);
            const live = claudePermissionOrder(liveMode);
            if (requested === undefined || live === undefined || entry.mode === 'plan') {
                return { ...entry, mode: 'default' };
            }
            if (liveMode === 'acceptEdits' && entry.mode === 'auto') return { ...entry, mode: liveMode };
            if (!modeChangedWhileWaiting || requested <= live) return update;
            return { ...entry, mode: liveMode === 'plan' ? 'default' : liveMode };
        }),
    };
}

/** Translate a host-validated selection at Claude's native response boundary. */
export function resolveClaudePermissionResult(
    toolName: string,
    input: unknown,
    result: ClaudePermissionDecision,
    onPermissionAbort?: () => void,
    permissionModeAfterPlan?: ClaudePermissionDecision['permissionModeAfterPlan'],
): PermissionResult {
    if (result.decision === 'approved' || result.decision === 'approved_for_session'
        || result.decision === 'approved_execpolicy_amendment') {
        const updatedPermissions = resolveAllowUpdatedPermissions(toolName, result, permissionModeAfterPlan);
        return { behavior: 'allow', updatedInput: resolveAllowedToolInput(toolName, normalizeToolInput(input), result),
            ...(updatedPermissions ? { updatedPermissions } : {}) };
    }
    if (result.decision === 'abort' && result.nativeChoice) onPermissionAbort?.();
    return {
        behavior: 'deny',
        message: result.reasonCode
            ? describeToolPermissionRefusalV1(result.reasonCode) ?? result.rationale ?? `Permission denied (${result.reasonCode})`
            : result.nativeChoice?.feedback || result.rationale || 'Permission denied',
        ...(result.decision === 'abort' ? { interrupt: true } : {}),
    };
}

/** Complete the saved Plan Mode after Claude accepts the plan. */
export async function completeClaudePlanModeBestEffort(
    ctx: Pick<ClaudePermissionContext, 'agentRuntime' | 'logger'>,
    toolName: string,
): Promise<void> {
    if (!isExitPlanModeToolName(toolName)) return;
    const modeId = 'plan';
    try {
        const modes = ctx.agentRuntime?.modes;
        if (!modes?.complete) {
            throw new Error('claude_native_plan_completion_unavailable');
        }
        await modes.complete({ modeId });
    } catch (error) {
        if (!ctx.logger) throw error;
        ctx.logger.warn('[Claude] accepted native mode completion could not update the saved mode', {
            modeId, error: error instanceof Error ? error.message : String(error),
        });
    }
}

export function createClaudePermissionEngine(ctx: ClaudePermissionContext): ClaudePermissionEngine {
    return Object.freeze({
        async canCallTool(toolName, input, options = {}) {
            const normalizedInput = normalizeToolInput(input);
            const publishedInput = normalizeToolInput(
                normalizeAskUserQuestionInputForPublication(toolName, normalizedInput),
            );
            const requestId = resolveRequestId(toolName, options.toolUseId, options.requestId);
            const isQuestion = isAskUserQuestionToolName(toolName);
            const toolCallId = isQuestion ? options.toolUseId?.trim() : requestId;
            const requireExplicitApproval = options.requireExplicitApproval === true && !isQuestion;
            // Claude always requires an answer to a plan. That answer still chooses the next Mode.
            const onceOnly = requireExplicitApproval && !isExitPlanModeToolName(toolName);
            const choiceInput = {
                requestId,
                toolName,
                toolInput: publishedInput,
                allowSessionPersistence: !onceOnly,
                allowSessionEditGrant: options.allowSessionEditGrant !== false,
            };
            const buildNativeChoices: NonNullable<ApprovalInteractionOptions['buildNativeChoices']> = ({ mcpTool }) =>
                buildClaudePermissionChoices({ ...choiceInput, mcpTool });
            if (options.preToolUse) buildNativeChoices.acceptsListedToolApproval = true;
            const result = await ctx.sessions.current.permissions.requestDecision({
                provider: 'claude',
                requestId,
                ...(toolCallId && (!isQuestion || !options.agentId) ? { toolCallId } : {}),
                toolName,
                input: publishedInput,
                ...(requireExplicitApproval ? {
                    requireExplicitApproval: true,
                    ...(onceOnly ? { source: NATIVE_TOOL_APPROVAL_ONCE_REQUEST_SOURCE } : {}),
                } : {}),
                ...(!isQuestion ? { nativeChoices: buildClaudePermissionChoices(choiceInput) } : {}),
            }, { signal: options.signal,
                ...(!isQuestion ? { buildNativeChoices } : {}),
            });
            if (
                result.decision === 'approved'
                || result.decision === 'approved_for_session'
                || result.decision === 'approved_execpolicy_amendment'
            ) {
                await completeClaudePlanModeBestEffort(ctx, toolName);
            }
            return resolveClaudePermissionResult(toolName, normalizedInput, result, options.onPermissionAbort);
        },
    });
}
