import { formatClaudeShellOutputMarkdown } from '@happier-dev/plugin-sdk/agents';

import { isClaudeProgressUpdate } from './thinkingDisplay.js';
import { projectClaudeTaskLifecycleToolResult } from './taskNotification.js';

import {
    AgentExternalSessionTranscriptRawRecordSchema,
    type AgentExternalSessionsInvocation,
    type AgentExternalSessionTranscriptItem,
} from '@happier-dev/plugin-sdk/sessions/external';
import { isRecord, parseTimestampMs } from '@happier-dev/plugin-sdk';
import { createExternalSessionUnsupportedTranscriptItem } from '@happier-dev/plugin-sdk/sessions/file-stores';

import {
    classifyClaudeNativeTranscriptRow,
    type ClaudeNativePeerSender,
    type ClaudeNativeTranscriptRowClassification,
} from './nativeSemanticProjection.js';
import { buildClaudeJsonlPartLocalId, buildClaudeJsonlProviderFactLocalId, readClaudeMainAssistantStreamMessageId } from './providerFactIdentity.js';
import type { RawJSONLines } from './rawJsonLines.js';
import { isClaudeInterruptionMark } from './visibility.js';

export function projectClaudeJsonlLineToRawMessage(lineValue: unknown): RawJSONLines | null {
    const classification = classifyClaudeNativeTranscriptRow(lineValue);
    return classification.visibility === 'visible' ? classification.row : null;
}

function extractEnvelopeTimestampMs(value: unknown): number {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return 0;
    const candidates = [
        (value as { timestamp?: unknown }).timestamp,
        (value as { createdAt?: unknown }).createdAt,
        (value as { created_at?: unknown }).created_at,
        (value as { time?: unknown }).time,
    ];
    for (const candidate of candidates) {
        if (typeof candidate === 'string' && candidate.trim()) {
            const ms = Date.parse(candidate);
            if (Number.isFinite(ms) && ms >= 0) return Math.trunc(ms);
        }
        if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= 0) {
            return parseTimestampMs(candidate) ?? 0;
        }
    }
    return 0;
}

function stableOffsetId(prefix: string, offset: number): string {
    const padded = Math.max(0, Math.trunc(offset)).toString().padStart(12, '0');
    return `${prefix}:${padded}`;
}

/** Decode the exact semantic item identity minted by this source projector. */
export function readClaudeJsonlToolResultItemOffset(itemId: string): number | null {
    const match = /^claude:(\d+):tool_result:\d+$/.exec(itemId);
    const offset = match ? Number(match[1]) : Number.NaN;
    return Number.isSafeInteger(offset) && offset >= 0 ? offset : null;
}

export function readClaudeJsonlLineIdentity(params: Readonly<{
    lineStartOffsetBytes: number;
    lineValue: unknown;
}>): Readonly<{ id: string; createdAtMs: number }> {
    return {
        id: stableOffsetId('claude', params.lineStartOffsetBytes),
        createdAtMs: extractEnvelopeTimestampMs(params.lineValue),
    };
}

function parseClaudeExternalSessionRaw(
    value: unknown,
): AgentExternalSessionTranscriptItem['raw'] | null {
    const parsedRaw = AgentExternalSessionTranscriptRawRecordSchema.safeParse(value);
    return parsedRaw.success ? parsedRaw.data : null;
}

function createClaudeAgentSemanticRaw(data: unknown): AgentExternalSessionTranscriptItem['raw'] | null {
    return parseClaudeExternalSessionRaw({
        role: 'agent',
        content: {
            type: 'acp',
            agentId: 'claude',
            data,
        },
    });
}

function createClaudeAgentMessageRaw(
    text: string,
    peer?: ClaudeNativePeerSender,
    streamMessageId?: string | null,
    phase?: 'commentary',
): AgentExternalSessionTranscriptItem['raw'] | null {
    return createClaudeAgentSemanticRaw({
        type: 'message', message: text,
        ...(phase ? { phase } : {}),
        ...(peer ? { peer } : {}),
        ...(streamMessageId ? { streamMessageId } : {}),
    });
}

function createClaudeAgentEventRaw(
    type: 'turn_failed',
    id: string,
): AgentExternalSessionTranscriptItem['raw'] | null {
    return createClaudeAgentSemanticRaw({ type, id });
}

function createClaudeUserTextRaw(text: string): AgentExternalSessionTranscriptItem['raw'] | null {
    return parseClaudeExternalSessionRaw({
        role: 'user',
        content: { type: 'text', text },
    });
}

function isRootClaudeUserFact(row: Readonly<{
    type: string;
    isSidechain?: boolean;
    isMeta?: boolean;
}>): boolean {
    return row.type === 'user' && row.isSidechain !== true && row.isMeta !== true;
}

/**
 * Claude Code adds bookkeeping rows beside the conversation in nearly every release. They have no
 * body and no place in the conversation: in real files only conversation rows carry `parentUuid`.
 * A row with either can hold speech we can't read, so its loss stays visible.
 */
function isUnknownBookkeepingRecord(record: unknown): boolean {
    return isRecord(record) && record.message == null && record.content == null && !('parentUuid' in record);
}

function unsupportedContentMessage(
    source: 'content' | 'image' | 'thinking' | 'tool_result' | 'tool_use',
): string {
    return source === 'image'
        ? 'Claude emitted an unsupported image content block.'
        : 'Claude emitted an unsupported content block.';
}

function semanticItemId(params: Readonly<{
    stableId: string;
    localId: string | null;
    kind: string;
    index: number;
    preserveBaseIdentity: boolean;
}>): Readonly<{ id: string; localId: string | null }> {
    if (params.preserveBaseIdentity) {
        return { id: params.stableId, localId: params.localId };
    }
    return {
        id: `${params.stableId}:${params.kind}:${params.index}`,
        localId: params.localId === null ? null : buildClaudeJsonlPartLocalId(params.localId, params.kind, params.index),
    };
}

/**
 * The one disposition every Claude JSONL reader shares. Paging, read-after,
 * and materialization all need the same three-way answer about a source row —
 * it produced transcript items, it is a ratified non-transcript record that is
 * safe to advance past, or it is unsupported and needs a visible fallback —
 * so the answer is computed once here instead of being re-derived per reader.
 */
export type ClaudeJsonlLineRecordProjection =
    | Readonly<{
        disposition: 'mapped' | 'unsupported';
        items: AgentExternalSessionTranscriptItem[];
    }>
    | Readonly<{
        disposition: 'known_non_transcript';
        items: readonly [];
    }>;

type ClaudeJsonlLineRecordParams = Readonly<{
    fileRelPath: string;
    lineStartOffsetBytes: number;
    lineValue: unknown;
    /** A page can only advance after representing the complete source row. */
    maxItems?: number;
    scriptResultId?: string;
    /** Precomputed semantic classification from an outer projector for the same row. */
    classification?: ClaudeNativeTranscriptRowClassification;
    /** Caller already correlated REPL inner tool calls on `lineValue`. */
    alreadyCorrelated?: boolean;
    /** Hears the type of each record or block we don't know, never its content. */
    logger?: AgentExternalSessionsInvocation['logger'];
}>;

type ClaudeJsonlContentSearchProjection = Readonly<{
    disposition: ClaudeJsonlLineRecordProjection['disposition'];
    itemCount: number;
    match: Readonly<{ itemIndex: number; sourceItemId: string; snippet: string }> | null;
}>;

/** Raw-query admission must also retain spellings transformed by this codec. */
export function claudeContentSearchLinePatterns(query: string, matchText: (text: string) => string | null): readonly string[] | null {
    if (matchText(unsupportedContentMessage('content')) !== null
        || matchText(unsupportedContentMessage('image')) !== null
        || projectClaudeJsonlLineRecord({ fileRelPath: '', lineStartOffsetBytes: 0, lineValue: null,
            projection: 'content_search', matchText }).match !== null) return null;
    // Adjacent text blocks coalesce and sanitized output removes ANSI. Admit
    // the query across those boundaries, rather than every row with two text
    // properties. JSON escapes remain covered by the shared prefilter.
    const boundary = String.raw`(?:"[^\n]*?"text"\s*:\s*"|\\u001b\[[0-?]*[ -/]*[@-~])*`;
    const coalesced = [...query].map(char => JSON.stringify(char).slice(1, -1)
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(boundary);
    // XML entity decoding and whitespace normalization can change these
    // characters; peer projection can also add fixed display text. Keep those
    // conservative rows only for queries they can synthesize. Decoded matching
    // and the full branch/title/ordinal scan remain authoritative.
    return [coalesced,
        ...(/[\s&<>"']/u.test(query) ? ['<(?:command-name|local-command-stdout|bash-stdout|bash-stderr)\\b', '"isCompactSummary"\\s*:'] : []),
        ...(/\s/u.test(query) || matchText('From Peer:\n\n') !== null
            ? ['<cross-session-message\\b', '"origin"\\s*:'] : []),
        ...(query.includes('!') ? ['<bash-input>'] : []),
    ];
}

export function projectClaudeJsonlLineRecord(params: ClaudeJsonlLineRecordParams & Readonly<{
    projection: 'content_search';
    matchText: (text: string) => string | null;
}>): ClaudeJsonlContentSearchProjection;
export function projectClaudeJsonlLineRecord(params: ClaudeJsonlLineRecordParams): ClaudeJsonlLineRecordProjection;
export function projectClaudeJsonlLineRecord(params: ClaudeJsonlLineRecordParams & Readonly<{
    projection?: 'content_search';
    matchText?: (text: string) => string | null;
}>): ClaudeJsonlLineRecordProjection | ClaudeJsonlContentSearchProjection {
    // Tool/thinking bodies cannot match conversation text. Their canonical
    // fallback marker still can: validate/materialize them when it could hit.
    const projected = projectClaudeJsonlLine({ ...params,
        countEventsOnly: params.projection === 'content_search'
            && params.matchText?.(unsupportedContentMessage('content')) === null });
    if (params.projection === 'content_search') {
        const skipped = projected.countedEventIndices ?? [];
        const itemCount = projected.items.length + skipped.length;
        let match: ClaudeJsonlContentSearchProjection['match'] = null;
        for (let index = 0; index < projected.items.length; index++) {
            const item = projected.items[index]!;
            const content = item.raw.content;
            const text = isRecord(content)
                ? content.type === 'text' && typeof content.text === 'string' ? content.text
                    : content.type === 'acp' && 'data' in content && isRecord(content.data)
                        && content.data.type === 'message' && typeof content.data.message === 'string' ? content.data.message : null
                : null;
            const snippet = text === null ? null : params.matchText?.(text);
            if (snippet == null) continue;
            let itemIndex = index;
            for (const skippedIndex of skipped) {
                if (skippedIndex > itemIndex) break;
                itemIndex++;
            }
            match = { itemIndex, sourceItemId: item.id, snippet };
            break;
        }
        return { disposition: projected.unsupportedRecord ? 'unsupported' : itemCount > 0 ? 'mapped' : 'known_non_transcript',
            itemCount, match };
    }
    if (projected.unsupportedRecord) return { disposition: 'unsupported', items: projected.items };
    if (projected.items.length > 0) return { disposition: 'mapped', items: projected.items };
    return {
        disposition: 'known_non_transcript',
        items: [],
    };
}

export function projectClaudeJsonlLineToDirectMessages(params: Readonly<{
    fileRelPath: string;
    lineStartOffsetBytes: number;
    lineValue: unknown;
    /**
     * A page can only advance after representing the complete source row. When
     * its remaining item budget cannot admit every canonical part, the caller
     * receives one explicit marker rather than a partial row.
     */
    maxItems?: number;
}>): AgentExternalSessionTranscriptItem[] {
    return projectClaudeJsonlLine(params).items;
}

/**
 * `withheldEveryPart` records that this projection understood the row and chose
 * to publish nothing, rather than failing to understand it. Empty signed
 * thinking carries no display content. A non-root `user`
 * row — a sidechain prompt or an `isMeta` context row — has no admissible user
 * projection in this vocabulary (`terminalFollowProjection` rejects a user item
 * without one) and must not be relabelled as agent speech, so its text parts
 * are withheld by design. Reporting that here is what keeps the paging owner
 * from reading a deliberate withholding as lost user data and truncating every
 * session that ever ran a subagent.
 */
type ClaudeJsonlLineProjection = Readonly<{
    items: AgentExternalSessionTranscriptItem[];
    withheldEveryPart: boolean;
    unsupportedRecord?: boolean;
    countedEventIndices?: readonly number[];
}>;

function projectClaudeJsonlLine(params: ClaudeJsonlLineRecordParams & Readonly<{
    projection?: 'content_search';
    /** Search needs their ordinal slots, not immutable transport snapshots. */
    countEventsOnly?: boolean;
}>): ClaudeJsonlLineProjection {
    const noItems: ClaudeJsonlLineProjection = { items: [], withheldEveryPart: false };
    // File paths stay private paging state; transcript item ids are source-local and recipient-safe.
    const { id: stableId, createdAtMs } = readClaudeJsonlLineIdentity(params);

    const classification = params.classification ?? classifyClaudeNativeTranscriptRow(
        projectClaudeTaskLifecycleToolResult(params.lineValue) ?? params.lineValue,
        params.scriptResultId,
        params.alreadyCorrelated,
    );
    const localId = classification.row
        ? buildClaudeJsonlProviderFactLocalId(classification.row, {
            fileRelPath: params.fileRelPath,
            lineStartOffsetBytes: params.lineStartOffsetBytes,
        })
        : null;
    if (classification.content.kind === 'peer_message') {
        const raw = createClaudeAgentMessageRaw(classification.content.text, classification.content.peer);
        return raw ? {
            items: [{ id: stableId, localId, createdAtMs, messageRole: 'agent', raw }],
            withheldEveryPart: false,
        } : noItems;
    }
    const logUnknown = (shown: boolean, blocks?: readonly string[]) => params.logger?.debug('claude.transcript.unknown_record', {
        type: classification.rawType, shown, ...(blocks ? { blocks } : {}),
    });
    const unsupportedRecord = (): ClaudeJsonlLineProjection => {
        logUnknown(true);
        return {
            items: [createExternalSessionUnsupportedTranscriptItem({ agentId: 'claude', id: stableId, localId, createdAtMs })],
            withheldEveryPart: false,
            unsupportedRecord: true,
        };
    };
    // Interactive Claude marks its native output display-only. The SDK delivers its
    // own command response as assistant text; its JSONL copy must not appear twice.
    const displayOnlyLocalOutput = classification.content.kind === 'local_command_output'
        && classification.row?.isDisplayOnly === true;
    if (
        classification.rawType
        && classification.rawType !== 'user'
        && classification.rawType !== 'assistant'
        && !displayOnlyLocalOutput
    ) {
        if (classification.knownNonTranscriptRecord) return noItems;
        if (!isUnknownBookkeepingRecord(classification.rawObject)) return unsupportedRecord();
        logUnknown(false);
        return noItems;
    }

    if (classification.content.kind === 'opaque') return classification.knownNonTranscriptRecord ? noItems : unsupportedRecord();

    if (classification.content.kind === 'slash_command') {
        const raw = createClaudeUserTextRaw(classification.content.text);
        if (!raw) return noItems;
        const isSourceFact = classification.row !== null && isRootClaudeUserFact(classification.row);
        return {
            items: [
                {
                    id: stableId,
                    localId,
                    createdAtMs,
                    messageRole: 'user',
                    ...(isSourceFact ? { userProjection: 'source_fact' as const } : {}),
                    raw,
                },
            ],
            withheldEveryPart: false,
        };
    }
    if (classification.content.kind === 'local_command_output') {
        const raw = createClaudeAgentMessageRaw(classification.content.text);
        if (!raw) return noItems;
        return {
            items: [
                {
                    id: stableId,
                    localId,
                    createdAtMs,
                    messageRole: 'agent',
                    raw,
                },
            ],
            withheldEveryPart: false,
        };
    }
    if (classification.content.kind !== 'message' || !classification.row) {
        return classification.knownNonTranscriptRecord ? noItems : unsupportedRecord();
    }

    if (classification.lifecycle.kind === 'assistant_api_error') {
        const raw = createClaudeAgentEventRaw('turn_failed', localId ?? stableId);
        if (!raw) return noItems;
        return {
            items: [
                {
                    id: stableId,
                    localId,
                    createdAtMs,
                    messageRole: 'event',
                    raw,
                },
            ],
            withheldEveryPart: false,
        };
    }

    if (classification.lifecycle.kind === 'text' && isClaudeInterruptionMark(classification.lifecycle.text)) {
        return { items: [], withheldEveryPart: true };
    }

    if (classification.lifecycle.kind === 'shell_output' && classification.semanticParts.length === 0) {
        return { items: [], withheldEveryPart: true };
    }

    const items: AgentExternalSessionTranscriptItem[] = [];
    const row = classification.row;
    const streamMessageId = readClaudeMainAssistantStreamMessageId(row);
    const response = isRecord(row.message) ? row.message : null;
    const progress = classification.rawType === 'assistant' && isClaudeProgressUpdate(row.thinkingDisplay, response?.model);
    let countedEventIndices: number[] | undefined;
    let preservedTextIdentity = false;
    let withheldPart = false;
    const unknownBlocks: string[] = [];
    for (const [index, part] of classification.semanticParts.entries()) {
        const preserveBaseIdentity = part.kind === 'text' && !preservedTextIdentity;
        if (part.kind === 'text') preservedTextIdentity = true;
        const identity = semanticItemId({
            stableId,
            localId,
            kind: part.kind,
            index,
            preserveBaseIdentity,
        });

        if (part.kind === 'text') {
            if (
                isRootClaudeUserFact(classification.row)
                && classification.messageRole === 'user'
            ) {
                const raw = createClaudeUserTextRaw(part.text);
                if (!raw) continue;
                items.push({
                    ...identity,
                    createdAtMs,
                    messageRole: 'user',
                    userProjection: 'source_fact',
                    raw,
                });
                continue;
            }
            if (classification.messageRole !== 'agent' && classification.messageRole !== 'event') {
                withheldPart = true;
                continue;
            }
            const shellOutput = classification.lifecycle.kind === 'shell_output';
            const text = shellOutput && params.projection !== 'content_search'
                ? formatClaudeShellOutputMarkdown(part.text)
                : part.text;
            const raw = createClaudeAgentMessageRaw(
                text, undefined, preserveBaseIdentity ? streamMessageId : null, shellOutput ? 'commentary' : undefined,
            );
            if (!raw) continue;
            items.push({
                ...identity,
                createdAtMs,
                messageRole: 'agent',
                raw,
            });
            continue;
        }

        if (part.kind === 'thinking' && part.text.trim().length === 0) {
            withheldPart = true;
            continue;
        }

        if (part.kind === 'thinking' && progress) {
            const raw = createClaudeAgentSemanticRaw({ type: 'message', message: part.text, phase: 'commentary' });
            if (raw) items.push({ ...identity, createdAtMs, messageRole: 'agent', raw });
            continue;
        }

        if (params.countEventsOnly && (part.kind === 'tool_use' || part.kind === 'tool_result' || part.kind === 'thinking')) {
            countedEventIndices ??= [];
            countedEventIndices.push(items.length + countedEventIndices.length);
            continue;
        }

        const data = part.kind === 'thinking'
            ? { type: 'thinking', text: part.text }
            : part.kind === 'tool_use'
                ? {
                    type: 'tool-call',
                    callId: part.callId,
                    name: part.name,
                    input: part.input,
                    id: identity.id,
                    ...(part.sidechainId ? { sidechainId: part.sidechainId } : {}),
                }
                : part.kind === 'tool_result'
                    ? {
                        type: 'tool-result',
                        callId: part.callId,
                        output: part.output,
                        id: identity.id,
                        ...(part.sidechainId ? { sidechainId: part.sidechainId } : {}),
                        ...(part.isError === undefined ? {} : { isError: part.isError }),
                    }
                    : null;
        const fallbackSource = part.kind === 'unsupported' ? part.source : 'content';
        const raw = data === null
            ? createClaudeAgentMessageRaw(unsupportedContentMessage(fallbackSource))
            : createClaudeAgentSemanticRaw(data);
        const admittedRaw = raw ?? createClaudeAgentMessageRaw(
            unsupportedContentMessage(fallbackSource),
        );
        if (!admittedRaw) continue;
        if (raw === null || data === null) unknownBlocks.push(part.kind === 'unsupported' ? part.type ?? part.source : part.kind);
        items.push({
            ...identity,
            createdAtMs,
            // Unsupported blocks become visible message markers, whose role
            // must agree with the canonical raw body at strict host admission.
            messageRole: data !== null && raw !== null ? 'event' : 'agent',
            raw: admittedRaw,
        });
    }
    if (unknownBlocks.length > 0) logUnknown(true, unknownBlocks);
    const maxItems = params.maxItems === undefined
        ? null
        : Math.max(1, Math.trunc(params.maxItems));
    const itemCount = items.length + (countedEventIndices?.length ?? 0);
    if (itemCount === 0 && !withheldPart && !classification.knownNonTranscriptRecord) return unsupportedRecord();
    if (maxItems === null || itemCount <= maxItems) {
        return { items, withheldEveryPart: itemCount === 0 && withheldPart,
            ...(countedEventIndices ? { countedEventIndices } : {}),
            ...(classification.semanticParts.some(part => part.kind === 'unsupported') ? { unsupportedRecord: true } : {}) };
    }
    const raw = createClaudeAgentMessageRaw(unsupportedContentMessage('content'));
    if (!raw) return noItems;
    return {
        items: [{
            id: stableId,
            localId,
            createdAtMs,
            messageRole: 'agent',
            raw,
        }],
        withheldEveryPart: false,
    };
}
