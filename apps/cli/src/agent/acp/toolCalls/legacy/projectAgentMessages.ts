import type { AgentMessage } from '@/agent/core/AgentMessage';

import type { MergedAcpToolCall, MergedAcpToolResult } from '../types';

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readLegacyAcpToolResultValue(result: MergedAcpToolResult): unknown {
    if (Object.prototype.hasOwnProperty.call(result, 'rawOutput')) return result.rawOutput;
    if (Object.prototype.hasOwnProperty.call(result, 'error')) return { error: result.error };
    return undefined;
}

export function projectLegacyAcpToolCallMessage(call: MergedAcpToolCall, lateUpdate: boolean): Extract<AgentMessage, { type: 'tool-call' }> {
    const input = isRecord(call.rawInput) ? call.rawInput : {};
    const { nativeSubagent, ...toolMetadata } = call.toolMetadata ?? {};
    return {
        type: 'tool-call',
        toolName: nativeSubagent?.kind === 'launch' ? 'SubAgent' : call.toolName,
        ...(nativeSubagent ? { nativeSubagent } : {}),
        args: {
            ...input,
            ...(call.locations ? { locations: call.locations } : {}),
            _acp: {
                ...(call.name !== undefined ? { name: call.name } : {}),
                ...toolMetadata,
                ...(call.kind ? { kind: call.kind } : {}),
                ...(call.title !== undefined ? { title: call.title } : {}),
                ...(call.content ? { content: call.content } : {}),
            },
        },
        callId: call.toolCallId,
        localId: call.localId,
        ...(lateUpdate ? { lateUpdate: true as const } : {}),
    };
}

export function projectLegacyAcpToolResultMessage(
    result: MergedAcpToolResult,
    callKind: string | null,
    value: unknown,
    reportedWithoutOutput = false,
): AgentMessage {
    const metadata = { kind: callKind ?? 'unknown' };
    const decorated = isRecord(value)
        ? { ...value, _acp: { ...(isRecord(value._acp) ? value._acp : {}), ...metadata } }
        : reportedWithoutOutput ? { _acp: metadata } : { output: value, _acp: metadata };
    return {
        type: 'tool-result',
        toolName: result.toolName,
        result: decorated,
        callId: result.toolCallId,
        localId: result.localId,
        callLocalId: result.callLocalId,
        isError: result.isError,
    };
}
