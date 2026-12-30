import { isDeepStrictEqual } from 'node:util';

import type { AgentMessage } from '@/agent/core/AgentMessage';

import { extractTextFromContentBlock } from '../../updates/content';
import { splitAcpCommandContent } from '../toolNameResolverInput';

import type { MergedAcpToolCall, MergedAcpToolResult } from '../types';

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readLegacyAcpToolResultValue(result: MergedAcpToolResult): unknown {
    if (Object.prototype.hasOwnProperty.call(result, 'rawOutput')) return result.rawOutput;
    if (Object.prototype.hasOwnProperty.call(result, 'error')) return { error: result.error };
    return undefined;
}

export function projectLegacyAcpToolCallMessage(call: MergedAcpToolCall, lateUpdate: boolean): Readonly<{
    message: Extract<AgentMessage, { type: 'tool-call' }>;
    progress?: Extract<AgentMessage, { type: 'tool-progress' }>;
}> {
    const input = isRecord(call.rawInput) ? call.rawInput : {};
    const { nativeSubagent, ...toolMetadata } = call.toolMetadata ?? {};
    const commandBlocks = splitAcpCommandContent(call);
    const content = commandBlocks ? commandBlocks.context : call.content;
    const acp = {
        ...(call.name !== undefined ? { name: call.name } : {}),
        ...toolMetadata,
        ...(call.kind ? { kind: call.kind } : {}),
        ...(call.title !== undefined ? { title: call.title } : {}),
        ...(content?.length ? { content } : {}),
    };
    const toolName = nativeSubagent?.kind === 'launch' ? 'SubAgent' : call.toolName;
    const args = { ...input, ...(call.locations ? { locations: call.locations } : {}), _acp: acp };
    const message = {
        type: 'tool-call' as const,
        toolName,
        ...(nativeSubagent ? { nativeSubagent } : {}),
        args,
        callId: call.toolCallId,
        localId: call.localId,
        ...(lateUpdate ? { lateUpdate: true as const } : {}),
    };
    const text = call.status === 'running' ? commandBlocks?.output.flatMap(block => {
        const nested = isRecord(block) ? block.content : undefined;
        const text = extractTextFromContentBlock(block) ?? extractTextFromContentBlock(nested);
        return text ? [{ type: 'text', text }] : [];
    }) : undefined;
    if (!text?.length) return { message };
    return {
        message,
        progress: {
            type: 'tool-progress',
            callId: call.toolCallId,
            callLocalId: call.localId,
            progress: {
                toolName, rawInput: args, ...(call.locations ? { locations: call.locations } : {}),
                status: call.status, kind: call.kind ?? null, title: call.title ?? null, content: text,
            },
        },
    };
}

export function projectLegacyAcpToolResultMessage(
    result: MergedAcpToolResult,
    callKind: string | null,
    value: unknown,
    reportedWithoutOutput = false,
): AgentMessage {
    const metadata = { kind: callKind ?? 'unknown' };
    const nativeAcp = isRecord(value) && isRecord(value._acp) ? value._acp : {};
    const commandContent = result.commandContent;
    const decorated = isRecord(value)
        // The native result stays primary. Keep supplemental ACP blocks alongside it.
        ? { ...value, _acp: { ...nativeAcp, ...metadata, ...(commandContent ? { commandContent } : {}) } }
        : commandContent && (value === undefined || isDeepStrictEqual(value, commandContent))
            ? { content: commandContent, _acp: metadata }
            : {
                ...(reportedWithoutOutput ? {} : { output: value }),
                _acp: { ...metadata, ...(commandContent ? { commandContent } : {}) },
            };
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
