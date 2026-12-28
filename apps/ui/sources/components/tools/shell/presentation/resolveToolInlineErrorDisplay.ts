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

export function resolveToolErrorDisplay(message: string) {
    const parsed = parseToolUseError(message);
    return { text: parsed.isToolUseError && parsed.errorMessage ? parsed.errorMessage : message, isToolUseError: parsed.isToolUseError };
}

function asRecord(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
}

function readText(value: unknown): string | null {
    return typeof value === 'string' ? value.trim() || null : null;
}

function readContentText(value: unknown): string | null {
    if (!Array.isArray(value)) return readText(value);
    const lines: string[] = [];
    for (const block of value) {
        const record = asRecord(block);
        if (!record || record.type !== 'text' || typeof record.text !== 'string'
            || Object.keys(record).some(key => key !== 'type' && key !== 'text')) return null;
        lines.push(record.text);
    }
    return readText(lines.join('\n'));
}

function withoutErrorPrefix(text: string): string {
    return text.replace(/^error:\s*/i, '').trim();
}

function onlyRepeatsReason(record: Record<string, unknown>, reason: string): boolean {
    // These are outbound tool metadata and mirrors produced by the Claude host normalizer.
    // Extra result fields or non-text MCP blocks carry output of their own.
    return Object.entries(record).every(([key, value]) => {
        switch (key) {
            case '_happier':
            case '_acp':
            case '_mcp':
            case 'content':
                return true;
            case 'tool_use_result': {
                const text = readContentText(value);
                return text !== null && withoutErrorPrefix(text) === reason;
            }
            case 'file': {
                const file = asRecord(value);
                return file !== null && Object.keys(file).length === 1 && readText(file.content) === reason;
            }
            default:
                return false;
        }
    });
}

function readToolFailure(result: unknown, parsed = parseToolUseError(result)) {
    const typedReason = parsed.errorMessage;
    if (typedReason) return { text: typedReason, reasonOnly: false, typedReason };

    const record = asRecord(result);
    if (!record) {
        const text = readText(result);
        return { text: text && withoutErrorPrefix(text), reasonOnly: false, typedReason };
    }
    const content = readContentText(record.content);
    const contentReason = content && withoutErrorPrefix(content);
    if (contentReason && typeof maybeParseJson(contentReason) !== 'object' && onlyRepeatsReason(record, contentReason)) {
        return { text: contentReason, reasonOnly: true, typedReason };
    }

    const nativeText = readText(record.tool_use_result);
    const nativeError = nativeText && /^error:/i.test(nativeText) ? withoutErrorPrefix(nativeText) : null;
    const text = nativeError ?? readText(record.error) ?? readText(asRecord(record.error)?.message)
        ?? readText(record.message) ?? content;
    return { text, reasonOnly: false, typedReason };
}

export function resolveToolFailureReason(result: unknown): string | null {
    return readToolFailure(result).text;
}

function formatRawResult(result: unknown): string {
    return typeof result === 'string' ? result : JSON.stringify(result, null, 2);
}

export function resolveToolErrorDetailsDisplay(result: unknown): Readonly<{ text: string; reasonOnly: boolean }> {
    const failure = readToolFailure(result);
    return failure.reasonOnly && failure.text
        ? { text: failure.text, reasonOnly: true }
        : { text: formatRawResult(result), reasonOnly: false };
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
    const append = known?.hideDefaultError === true ? null : resolveToolErrorDisplay(failure.typedReason ?? generic).text;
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
