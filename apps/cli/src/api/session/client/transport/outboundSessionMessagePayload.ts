import {
    encryptSessionMessagePayload,
    type SessionStoredContentCryptoContext,
} from '@/session/transport/encryption/sessionStoredContentCodec';
import type { StrictSessionStoredMessageContentEnvelope } from '@happier-dev/protocol';
import {
    createSessionToolOutputBindingV1,
    type SessionToolOutputBodyV1,
} from '@happier-dev/protocol/sessions/messages/sessionToolOutputBindingV1';
import { resolveToolEnvelopeMeta } from '@happier-dev/protocol/tools/v2';
import { isRecord } from '@happier-dev/protocol/actions/happierActionToolResult';
import { extractStdStreams, firstToolFailureLine } from '@happier-dev/session-core/tools';
import { readStreamSegmentMetaV1 } from '@happier-dev/session-core/reducer';

import { redactSessionMessageContentSecrets as protectSessionMessageContent } from '@happier-dev/agent-session-host/transcriptContentProtection';

import type { ACPMessageData } from '../../sessionMessageTypes';

import { readTranscriptTextMask } from './transcriptSecretRedaction';

export function redactSessionMessageContentSecrets(message: unknown): unknown {
    const mask = readTranscriptTextMask();
    if (!mask) return message;
    if (isRecord(message) && isRecord(message.content) && message.content.type === 'acp'
        && isRecord(message.content.data)
        && (message.content.data.type === 'message' || message.content.data.type === 'thinking')) {
        const state = readStreamSegmentMetaV1(message.meta)?.segmentState;
        if (state === 'streaming' || state === 'interrupted') {
            return protectSessionMessageContent(message, text => mask(text, true));
        }
    }
    return protectSessionMessageContent(message, mask);
}

function readStreamedText(body: ACPMessageData | undefined): string | undefined {
    if (body?.type === 'message') return body.message;
    if (body?.type === 'thinking') return body.text;
    return undefined;
}

/** An append is valid only when the protected suffix extends the protected prefix. */
export function projectProtectedTranscriptAppend(
    snapshot: ACPMessageData | undefined,
    delta: ACPMessageData,
    baseLength: number,
    meta: unknown,
): Readonly<{ baseLength: number; length: number }> | null {
    const suffix = readStreamedText(delta);
    const mask = readTranscriptTextMask();
    if (!mask) return { baseLength, length: baseLength + (suffix?.length ?? 0) };
    const full = readStreamedText(snapshot);
    if (full === undefined || suffix === undefined) return null;
    const state = readStreamSegmentMetaV1(meta)?.segmentState;
    const omitUnfinishedTail = state === 'streaming' || state === 'interrupted';
    // The named base is a streaming revision, including when this append closes the segment.
    const prefix = mask(full.slice(0, baseLength), state != null);
    const protectedFull = mask(full, omitUnfinishedTail);
    if (!protectedFull.startsWith(prefix) || protectedFull.slice(prefix.length) !== mask(suffix, omitUnfinishedTail)) return null;
    return { baseLength: prefix.length, length: protectedFull.length };
}

/** Socket transcript payload shape; encryption stays owned by the Session codec. Live host-minted secrets are redacted first. */
export function buildOutboundSessionMessagePayload(
    context: SessionStoredContentCryptoContext,
    content: unknown,
): string | { t: 'plain'; v: unknown } {
    const redacted = redactSessionMessageContentSecrets(content);
    return context.mode === 'plain'
        ? { t: 'plain', v: redacted }
        : encryptSessionMessagePayload({ ctx: context.ctx, payload: redacted });
}

type OutboundSessionMessagePayload = ReturnType<typeof buildOutboundSessionMessagePayload>;

/** The durable serializer runs after output-derived references have been projected. */
export function buildDurableOutboundSessionMessagePayload(
    context: SessionStoredContentCryptoContext,
    input: Readonly<{ content: unknown; sessionId: string; localId: string; canonicalToolName?: string }>,
): Readonly<{ payload: OutboundSessionMessagePayload; toolOutputPart?: StrictSessionStoredMessageContentEnvelope }> {
    const content = redactSessionMessageContentSecrets(input.content);
    const seal = (payload: unknown): OutboundSessionMessagePayload => context.mode === 'plain'
        ? { t: 'plain', v: payload }
        : encryptSessionMessagePayload({ ctx: context.ctx, payload });
    const split = splitDurableSessionToolOutput(context, { ...input, content });
    return {
        payload: seal(split?.shell ?? content),
        ...(split?.toolOutputPart ? { toolOutputPart: split.toolOutputPart } : {}),
    };
}

function diagnosticText(value: unknown): string {
    if (typeof value === 'string') return value;
    return isRecord(value) && typeof value.message === 'string' ? value.message : '';
}

function commandFailureReason(output: Record<string, unknown>, stderr: string | undefined, exitCode: number | undefined): string {
    const claudeResult = output.tool_use_result;
    const prefix = [claudeResult, output.text, output.stdout, output.output, output.content, output.message]
        .map(value => diagnosticText(value).match(/^\s*(?:Error:\s*)?(Exit code \d+)\b/iu)?.[1]).find(Boolean);
    return [output.failureReason, output.errorMessage, output.error, prefix, stderr]
        .map(value => firstToolFailureLine(diagnosticText(value))).find(Boolean)
        ?? (exitCode !== undefined && exitCode !== 0 ? 'Command exited with code ' + exitCode : 'Command failed');
}

const NATIVE_OUTPUT_FIELDS = [
    'stdout', 'stderr', 'out', 'err', 'aggregatedOutput', 'aggregated_output', 'formattedOutput', 'formatted_output',
    'output', 'detailedContent', 'commandContent', 'content', 'text', '_raw', 'error', 'errorMessage', 'failureReason', 'message',
] as const;

// ACP and MCP block descriptors, references and encoded media describe the body.
// Their printable strings are not command text.
const NATIVE_BODY_DESCRIPTOR_FIELDS = new Set([
    'type', 'kind', 'mimeType', 'uri', 'id', 'name', 'title', 'path', 'status', 'role', 'encoding', 'language',
    'blob', '_meta', 'annotations', 'terminalId',
]);

function moveNativeBodyText(value: unknown, collect: (text: string) => void): unknown {
    if (typeof value === 'string') {
        collect(value);
        return undefined;
    }
    if (Array.isArray(value)) return value.map(item => moveNativeBodyText(item, collect) ?? null);
    return isRecord(value) ? moveNativeBodyRecord(value, collect) : value;
}

function moveNativeBodyRecord(value: Record<string, unknown>, collect: (text: string) => void): Record<string, unknown> {
    const remaining = { ...value };
    const isMedia = value.type === 'image' || value.type === 'audio';
    for (const key of Object.keys(remaining)) {
        if (!NATIVE_BODY_DESCRIPTOR_FIELDS.has(key) && !(isMedia && key === 'data')) {
            moveBodyField(remaining, key, collect);
        }
    }
    return remaining;
}

function moveBodyField(record: Record<string, unknown>, key: string, collect: (text: string) => void): void {
    if (!Object.hasOwn(record, key)) return;
    const remaining = moveNativeBodyText(record[key], collect);
    if (remaining === undefined) delete record[key];
    else record[key] = remaining;
}

/** Detach only normalized tool output from the pre-seal durable record. */
export function splitDurableSessionToolOutput(
    context: SessionStoredContentCryptoContext,
    input: Readonly<{ content: unknown; sessionId: string; localId: string; canonicalToolName?: string }>,
): Readonly<{ shell: unknown; toolOutputPart?: StrictSessionStoredMessageContentEnvelope }> | null {
    const content = input.content;
    if (!isRecord(content) || !isRecord(content.content) || content.content.type !== 'acp') return null;
    const result = content.content.data;
    // Shell terminal output has explicit body fields. Other tools may use these
    // names for structured facts that must remain in the durable transcript.
    if (!isRecord(result) || result.type !== 'tool-result') return null;
    const source = isRecord(result.output) ? result.output : typeof result.output === 'string' ? { output: result.output } : null;
    if (!source) return null;
    const canonicalToolName = input.canonicalToolName ?? resolveToolEnvelopeMeta(source)?.canonicalToolName;
    if (canonicalToolName !== 'Bash') return null;
    const output = { ...source };
    const streams = extractStdStreams(output);
    const claudeResult = isRecord(output.tool_use_result) ? { ...output.tool_use_result } : null;
    const nativeStderr = typeof claudeResult?.stderr === 'string' ? claudeResult.stderr : undefined;
    const stderr = streams?.stderr || nativeStderr;
    const stopped = output.status === 'interrupted' || output.status === 'cancelled';
    const failureReason = !stopped && result.isError === true
        ? commandFailureReason(output, stderr, streams?.exitCode)
        : undefined;

    const fields: SessionToolOutputBodyV1['fields'] = {};
    if (streams?.stdout) fields.stdout = streams.stdout;
    if (stderr) fields.stderr = stderr;
    const textBlocks: SessionToolOutputBodyV1['textBlocks'] = [];
    const otherContentText: string[] = [];
    if (Array.isArray(output.content)) {
        output.content = output.content.map((block, index) => {
            if (typeof block === 'string') {
                textBlocks.push({ index, text: block });
                return { type: 'text', text: '' };
            }
            if (isRecord(block) && block.type === 'text' && typeof block.text === 'string' && block.text) {
                const { text, ...descriptor } = block;
                textBlocks.push({ index, text });
                return { ...moveNativeBodyRecord(descriptor, text => otherContentText.push(text)), text: '' };
            }
            return moveNativeBodyText(block, text => otherContentText.push(text));
        });
    }

    // Canonical streams can cover earlier progress or its individual blocks.
    // Supplemental blocks are separate observations and can share substrings.
    const primaryText = [fields.stdout, fields.stderr, ...textBlocks.map(block => block.text)];
    const extraText = new Set<string>();
    const collect = (text: string) => {
        if (text && !extraText.has(text) && !primaryText.some(stored => stored?.includes(text))) {
            extraText.add(text);
        }
    };
    if (claudeResult) {
        for (const key of NATIVE_OUTPUT_FIELDS) moveBodyField(claudeResult, key, collect);
        output.tool_use_result = claudeResult;
    } else {
        moveBodyField(output, 'tool_use_result', collect);
    }
    for (const key of NATIVE_OUTPUT_FIELDS) {
        if (key !== 'content' || !Array.isArray(output.content)) moveBodyField(output, key, collect);
    }
    for (const key of ['metadata', 'structuredContent', '_acp']) {
        const value = output[key];
        if (!isRecord(value)) continue;
        const remaining = { ...value };
        for (const field of NATIVE_OUTPUT_FIELDS) moveBodyField(remaining, field, collect);
        output[key] = remaining;
    }
    for (const text of otherContentText) collect(text);
    if (extraText.size > 0) fields.output = [...extraText].join('\n');
    if (failureReason) output.errorMessage = failureReason;
    const terminal = { ...result, output };
    const shell = { ...content, content: { ...content.content, data: terminal } };
    if (Object.keys(fields).length === 0 && textBlocks.length === 0) return { shell };
    const body = { v: 1, fields, textBlocks };
    const toolOutputPart: StrictSessionStoredMessageContentEnvelope = context.mode === 'plain'
        ? { t: 'plain', v: body }
        : { t: 'encrypted', c: encryptSessionMessagePayload({ ctx: context.ctx, payload: body, purpose: 'tool-output',
            idempotencyKey: input.localId }) };
    const binding = createSessionToolOutputBindingV1(input.sessionId, input.localId, toolOutputPart);
    return {
        shell: {
            ...shell,
            meta: { ...(isRecord(content.meta) ? content.meta : {}), happierToolOutputV1: binding },
        },
        toolOutputPart,
    };
}
