import { resolveAgentRequestKind } from '@happier-dev/protocol/activity/agentRequestSummary';
import { SEND_CHANNEL_ANSWER_ACTION_REF } from '@happier-dev/channels-protocol/v1';
import { normalizeToolNameForView } from '@/components/tools/normalization/policy/normalizeToolNameForView';

export type PermissionPromptSurfaceSetting = 'composer' | 'transcript' | 'both';

export type ResolvedPermissionPromptSurface = 'composer' | 'transcript';

/**
 * Resolve the permission prompt surface to a single location to avoid duplicated prompts.
 *
 * Note: legacy setting value `'both'` is treated as `'composer'` to keep the most actionable
 * prompt near the input on mobile and avoid rendering two full PermissionFooters.
 *
 * A plan is read and answered whole in the conversation, so the message field stays free for changing it.
 */
export function resolvePermissionPromptSurface(setting: unknown, toolName?: string, actionId?: string): ResolvedPermissionPromptSurface {
    if (actionId === SEND_CHANNEL_ANSWER_ACTION_REF) return 'transcript';
    return setting === 'transcript' || (toolName !== undefined && normalizeToolNameForView(toolName) === 'ExitPlanMode') ? 'transcript' : 'composer';
}

export function shouldShowGenericPermissionPromptForToolName(toolName: string): boolean {
    return resolveAgentRequestKind({ toolName }) !== 'user_action';
}

export function shouldShowGenericPermissionPromptForRequest(params: Readonly<{ toolName: string; requestKind?: unknown }>): boolean {
    return resolveAgentRequestKind(params) !== 'user_action';
}

export function isPendingUserActionRequest(params: Readonly<{
    toolName: string;
    requestKind?: unknown;
    permissionStatus?: unknown;
}>): boolean {
    return (
        resolveAgentRequestKind({ toolName: params.toolName, requestKind: params.requestKind }) === 'user_action' &&
        params.permissionStatus === 'pending'
    );
}
