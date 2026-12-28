import type { ToolCall } from '@happier-dev/session-core/messages';
import type { Metadata } from '@happier-dev/session-core/state';
import { maybeParseJson } from '@happier-dev/protocol/activity/parseJson';
import { knownTools } from '@/components/tools/catalog';
import type { KnownToolDefinition } from '@/components/tools/catalog/_types';
import { parseToolUseError } from '@/utils/errors/toolErrorParser';
import { resolveToolPermissionTerminalErrorMessage } from '../permissions/resolveToolPermissionTerminalErrorMessage';
import type { TranscriptPermissionDisabledReason } from '@/utils/sessions/deriveTranscriptInteraction';
import { resolveToolStatusIndicatorKind } from './resolveToolStatusIndicatorKind';
import { resolveToolActionFailure } from './resolveToolActionFailure';

import { formatRawResult, readToolFailure } from './toolResultDisplayText';

export { resolveToolErrorDetailsDisplay, resolveToolFailureReason } from './toolResultDisplayText';

export function resolveToolErrorDisplay(message: string) {
    const parsed = parseToolUseError(message);
    return { text: parsed.isToolUseError && parsed.errorMessage ? parsed.errorMessage : message, isToolUseError: parsed.isToolUseError };
}

export function isSubAgentRunErrorResult(result: unknown): boolean {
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
    generic: string | null;
    reasonOnly?: true;
}>;

export function resolveToolInlineErrorDisplay(params: Readonly<{
    tool: ToolCall;
    normalizedToolName: string;
    metadata: Metadata | null;
    historicalAgentId?: string | null;
    permissionDisabledReason?: TranscriptPermissionDisabledReason;
}>): ToolInlineErrorDisplay {
    const override = resolveToolPermissionTerminalErrorMessage(params);
    if (override) return { override: resolveToolErrorDisplay(override).text, append: null, generic: null };
    const result = params.tool.result;
    if (resolveToolStatusIndicatorKind(params.tool) !== 'error' || !result) {
        return { override: null, append: null, generic: null };
    }
    const parsedError = parseToolUseError(result);
    if (parsedError.isToolUseError || params.normalizedToolName === 'SubAgentRun' || params.tool.name === 'SubAgentRun'
        || isSubAgentRunErrorResult(result)) {
        return { override: null, append: null, generic: null };
    }
    // A typed Action failure is said by its own presenter (sentence, code under Technical details), never as raw JSON.
    if (resolveToolActionFailure(params.tool)) return { override: null, append: null, generic: null };
    const failure = readToolFailure(result, parsedError);
    const generic = failure.reasonOnly && failure.text ? failure.text : formatRawResult(result);
    const known: KnownToolDefinition | undefined = knownTools[params.normalizedToolName as keyof typeof knownTools];
    const append = known?.hideDefaultError === true ? null
        : resolveToolErrorDisplay(failure.reasonOnly ? generic : failure.typedReason ?? generic).text;
    return { override: null, append, generic, ...(failure.reasonOnly ? { reasonOnly: true } : {}) };
}

/**
 * Whether the open tool body states the failure itself (a `ToolError` block): the permission
 * override always; beside a tool-specific view, the appended error (unless the tool hides it);
 * in the generic body, the failure display. A minimal body shows only the result. When this is true the card header stays quiet, so one place states
 * the error; while the card is closed, the header summary is that place.
 */
export function doesToolInlineBodyStateError(
    display: ToolInlineErrorDisplay,
    body: Readonly<{ hasSpecificView: boolean; minimal: boolean }>,
): boolean {
    if (display.override !== null) return true;
    if (body.hasSpecificView) return display.append !== null;
    return !body.minimal && display.generic !== null;
}
