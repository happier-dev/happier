import type { ToolCall } from '@happier-dev/session-core/messages';
import type { Metadata } from '@happier-dev/session-core/state';
import { maybeParseJson } from '@happier-dev/protocol/activity/parseJson';
import { knownTools } from '@/components/tools/catalog';
import { readOfferedPlanAnswer } from '@/components/sessions/plans/offeredPlanAnswer';
import type { KnownToolDefinition } from '@/components/tools/catalog/_types';
import { questionBodySaysItEnded } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { parseToolUseError } from '@/utils/errors/toolErrorParser';
import { resolveToolPermissionTerminalErrorMessage } from '../permissions/resolveToolPermissionTerminalErrorMessage';
import type { TranscriptPermissionDisabledReason } from '@/utils/sessions/deriveTranscriptInteraction';
import { resolveToolStatusIndicatorKind } from './resolveToolStatusIndicatorKind';
import { resolveToolActionFailure } from './resolveToolActionFailure';

import { readToolFailure, resolveToolErrorDetailsDisplay } from './toolResultDisplayText';

export { resolveToolErrorDetailsDisplay, resolveToolFailureReason } from './toolResultDisplayText';

export function resolveToolErrorDisplay(message: string) {
    const parsed = parseToolUseError(message);
    return { text: parsed.isToolUseError && parsed.errorMessage ? parsed.errorMessage : message, isToolUseError: parsed.isToolUseError };
}

function isSubAgentRunErrorResult(result: unknown): boolean {
    const parsed = maybeParseJson(result);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const record = parsed as Record<string, unknown>;
    const hasRunId = typeof record.runId === 'string' && record.runId.trim().length > 0;
    const hasCallRef = (typeof record.callId === 'string' && record.callId.trim().length > 0)
        || (typeof record.sidechainId === 'string' && record.sidechainId.trim().length > 0);
    return hasRunId && hasCallRef && (Boolean(record.error) || record.status === 'timeout' || record.status === 'failed');
}

/** The exact common error-body selection, shared by the body and its pre-mount Find corpus. */
export type ToolInlineErrorDisplay = Readonly<{
    override: string | null;
    append: string | null;
    reasonOnly?: true;
    reasonInRenderer?: true;
}>;

export function resolveToolInlineErrorDisplay(params: Readonly<{
    tool: ToolCall;
    normalizedToolName: string;
    metadata: Metadata | null;
    historicalAgentId?: string | null;
    permissionDisabledReason?: TranscriptPermissionDisabledReason;
    /** The person's unsent answer on this row says how the request ended. */
    answerSaysHowItEnded?: boolean;
}>): ToolInlineErrorDisplay {
    if (params.answerSaysHowItEnded) return { override: null, append: null };
    // A plan sent back, declined or never answered keeps its card, which says so.
    if (params.tool.permission?.status !== 'approved' && readOfferedPlanAnswer(params.tool)) return { override: null, append: null };
    if (questionBodySaysItEnded(params.tool, params.normalizedToolName)) return { override: null, append: null };
    const override = resolveToolPermissionTerminalErrorMessage(params);
    if (override) return { override: resolveToolErrorDisplay(override).text, append: null };
    const result = params.tool.result;
    if (resolveToolStatusIndicatorKind(params.tool) !== 'error') {
        return { override: null, append: null };
    }
    // A typed Action failure is said by its own presenter (sentence, code under Technical details), never as raw JSON.
    if (resolveToolActionFailure(params.tool)) return { override: null, append: null };
    if (params.normalizedToolName === 'Bash' && params.tool.state === 'error') {
        return { override: null, append: null, reasonInRenderer: true };
    }
    if (!result) return { override: null, append: null };
    const parsedError = parseToolUseError(result);
    if (parsedError.isToolUseError || params.normalizedToolName === 'SubAgentRun' || params.tool.name === 'SubAgentRun'
        || isSubAgentRunErrorResult(result)) {
        return { override: null, append: null };
    }
    const failure = readToolFailure(result, parsedError);
    const known: KnownToolDefinition | undefined = knownTools[params.normalizedToolName as keyof typeof knownTools];
    const append = known?.hideDefaultError === true ? null : resolveToolErrorDisplay(
        failure.typedReason && !failure.reasonOnly ? failure.typedReason : resolveToolErrorDetailsDisplay(result, failure).text,
    ).text;
    return { override: null, append, ...(failure.reasonOnly ? { reasonOnly: true } : {}) };
}

/** Whether the open body states the failure and the header can stay quiet. */
export function doesToolInlineBodyStateError(display: ToolInlineErrorDisplay): boolean {
    return display.override !== null || display.append !== null || display.reasonInRenderer === true;
}
