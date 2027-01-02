import type { ToolCall } from "../messages/index.js";
import { readActionApprovalDeclineDisposition } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readHappierActionToolFailure } from '@happier-dev/protocol/actions/happierActionToolResult';
import { isGenericSubAgentToolName, isNativeHelperStopUnconfirmedResult, isStoppedSubAgentToolResult, readSubAgentToolResultStatus } from '@happier-dev/protocol/tools/v2/subAgentFamilies';

export type ToolStatusIndicatorKind =
    | 'permission_blocked'
    | 'permission_pending'
    | 'running'
    | 'completed'
    | 'stopped'
    | 'error'
    | 'none';

/** How the person answered the Action approval that belongs to this call, when they declined it. */
export type DeclinedApprovalDisposition = NonNullable<ReturnType<typeof readActionApprovalDeclineDisposition>>;

type ToolResultEnding = 'stopped' | 'failed' | DeclinedApprovalDisposition | null;

const resultEndingByResultRoot = new WeakMap<object, {
    toolName: ToolCall['name'];
    input: ToolCall['input'];
    ending: ToolResultEnding;
}>();

function parseStructuredResultText(value: string): unknown | null {
    const trimmed = value.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
    try {
        return JSON.parse(trimmed) as unknown;
    } catch {
        const firstLine = trimmed.split(/\r?\n/, 1)[0]?.trim();
        if (!firstLine || firstLine === trimmed) return null;
        try {
            return JSON.parse(firstLine) as unknown;
        } catch {
            return null;
        }
    }
}

function isHappierToolsCallEnvelope(value: unknown): boolean {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    return record.v === 1 && record.kind === 'tools_call';
}

function hasStructuredResultFailure(value: unknown, depth = 0): boolean {
    if (depth > 5) return false;
    if (typeof value === 'string') {
        const parsed = parseStructuredResultText(value);
        return isHappierToolsCallEnvelope(parsed) && hasStructuredResultFailure(parsed, depth + 1);
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;

    const record = value as Record<string, unknown>;
    if (record.ok === false || record.isError === true) return true;

    if (Array.isArray(record.results)) {
        for (const result of record.results) {
            if (hasStructuredResultFailure(result, depth + 1)) return true;
        }
    }

    for (const key of ['data', 'output', 'result', 'stdout'] as const) {
        if (hasStructuredResultFailure(record[key], depth + 1)) return true;
    }

    const content = record.content;
    if (typeof content === 'string' && hasStructuredResultFailure(content, depth + 1)) return true;
    if (Array.isArray(content)) {
        for (const block of content) {
            if (!block || typeof block !== 'object' || Array.isArray(block)) continue;
            const blockRecord = block as Record<string, unknown>;
            if (blockRecord.type === 'text' && hasStructuredResultFailure(blockRecord.text, depth + 1)) return true;
        }
    }

    return false;
}

function readUncachedToolResultEnding(tool: ToolCall): ToolResultEnding {
    const result = tool.result;
    const failure = readHappierActionToolFailure(tool.name, tool.input, result);
    if (failure?.code === 'cancelled') return 'stopped';
    if (failure) return readActionApprovalDeclineDisposition(failure.code) ?? 'failed';

    let hasFailure = false;
    if (result && typeof result === 'object' && !Array.isArray(result)) {
        const record = result as Record<string, unknown>;
        const toolUseResult = record.tool_use_result;
        hasFailure = typeof toolUseResult === 'string'
            && toolUseResult.trim().toLowerCase().startsWith('error:');
    }
    return hasFailure || hasStructuredResultFailure(result) ? 'failed' : null;
}

function readToolResultEnding(tool: ToolCall): ToolResultEnding {
    const result = tool.result;
    if (typeof result === 'string') return readUncachedToolResultEnding(tool);
    if (!result || typeof result !== 'object') return null;

    const cached = resultEndingByResultRoot.get(result);
    if (cached?.toolName === tool.name && cached.input === tool.input) return cached.ending;

    // A published result root is immutable. Its Action interpretation also depends on the call identity.
    const ending = readUncachedToolResultEnding(tool);
    resultEndingByResultRoot.set(result, { toolName: tool.name, input: tool.input, ending });
    return ending;
}

/** The decision carried by a retained Happier Action result, even without the approval artifact. */
export function readToolResultDeclinedApproval(tool: ToolCall): DeclinedApprovalDisposition | null {
    const ending = readToolResultEnding(tool);
    return ending === 'rejected' || ending === 'canceled' ? ending : null;
}

/** A native command can retain its decline even when the reader has no permission state. */
export function isNativeCommandDeclined(result: unknown): boolean {
    return result !== null && typeof result === 'object' && !Array.isArray(result)
        && 'type' in result && result.type === 'commandExecution'
        && 'status' in result && result.status === 'declined';
}

/**
 * `declinedApproval` is the matched approval's disposition (the approval is a separate artifact, not part
 * of the call): a call the person declined reads as blocked, never as a completed success. A real
 * execution failure still reads as an error.
 */
export function resolveToolStatusIndicatorKind(
    tool: ToolCall,
    declinedApproval: DeclinedApprovalDisposition | null = null,
): ToolStatusIndicatorKind {
    const permissionStatus = tool.permission?.status;
    if (permissionStatus === 'denied' || permissionStatus === 'canceled') return 'permission_blocked';
    if (permissionStatus === 'pending' && tool.state === 'running') return 'permission_pending';

    if (tool.state === 'running') return 'running';
    if (tool.endedWithSession) return 'stopped';
    const result: unknown = tool.result;
    if (result && typeof result === 'object' && !Array.isArray(result)) {
        // A background task's end carries its status inside the Agent's own result.
        const status = readSubAgentToolResultStatus(result);
        if (status === 'cancelled' || status === 'interrupted') return 'stopped';
    }
    if (isGenericSubAgentToolName(tool.name) && (isStoppedSubAgentToolResult(result) || isNativeHelperStopUnconfirmedResult(result))) return 'stopped';
    // Sessions from 0.2 can hold a run whose outcome was never seen: claim neither success nor failure.
    if (isGenericSubAgentToolName(tool.name) && tool.state === 'completed' && readSubAgentToolResultStatus(result) === 'unknown') return 'none';
    const ending = readToolResultEnding(tool);
    if (ending === 'stopped') return 'stopped';
    if (ending === 'rejected' || ending === 'canceled') return 'permission_blocked';
    if (tool.state === 'error') return 'error';
    if (tool.state === 'unavailable') {
        return ending ? 'error' : 'none';
    }
    if (tool.state === 'completed') {
        if (ending) return 'error';
        return declinedApproval || isNativeCommandDeclined(result) ? 'permission_blocked' : 'completed';
    }
    return 'none';
}
