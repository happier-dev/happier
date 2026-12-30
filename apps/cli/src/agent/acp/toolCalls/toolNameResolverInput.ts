import { canonicalizeToolNameV2 } from '@/agent/tools/normalization';

import type { MergedAcpToolCall } from './types';

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Builds the provider callback view of a generic ACP tool observation. Standard ACP title
 * metadata is additive inference context under `_acp`; the accumulated raw input remains the
 * transcript payload and is never mutated by this helper. Keeping observation metadata out of
 * top-level input fields prevents generic title-bearing observations from impersonating a real
 * `{ title: ... }` tool input.
 */
export function buildAcpToolNameResolverInput(input: unknown, title: unknown, kind?: unknown, transportMeta?: unknown): Readonly<Record<string, unknown>> {
    const base = isRecord(input) ? input : Object.freeze({});
    const next: Record<string, unknown> = { ...base };
    const existingAcp: Readonly<Record<string, unknown>> = isRecord(next._acp)
        ? next._acp
        : Object.freeze({});
    const { title: _title, kind: _kind, meta: _meta, ...adjunct } = existingAcp;
    // The observed tool-call title belongs to the transport, while a similarly named
    // field inside rawInput is an operand and cannot replace permission identity.
    const normalizedTitle = typeof title === 'string' ? title.trim() : '';
    const metadata = { ...adjunct,
        ...(normalizedTitle ? { title: normalizedTitle } : {}),
        ...(normalizedTitle && typeof kind === 'string' ? { kind } : {}),
        ...(isRecord(transportMeta) ? { meta: transportMeta } : {}),
    };
    if (Object.keys(metadata).length > 0) next._acp = Object.freeze(metadata);
    else delete next._acp;
    return Object.freeze(next);
}

/** Pending descriptions, diffs and terminal references describe the call. Other command blocks carry output. */
export function splitAcpCommandContent(call: MergedAcpToolCall): Readonly<{
    output: readonly unknown[];
    context: readonly unknown[];
}> | null {
    if (!call.content?.length || call.toolMetadata?.nativeSubagent?.kind === 'launch') return null;
    const toolInput = buildAcpToolNameResolverInput(call.rawInput, call.title, call.kind);
    if (canonicalizeToolNameV2({ protocol: 'acp', toolName: call.toolName, toolInput, callId: call.toolCallId }) !== 'Bash') {
        return null;
    }
    if (call.contentReportedWhilePending) return { output: [], context: call.content };
    const output: unknown[] = [];
    const context: unknown[] = [];
    for (const block of call.content) {
        const isCallContext = isRecord(block) && (block.type === 'diff' || block.type === 'terminal');
        (isCallContext ? context : output).push(block);
    }
    return { output, context };
}
