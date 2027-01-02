import { buildMessageRouteId, isTranscriptPermissionProjection } from "@happier-dev/session-core/messages";
import { isStructuredAgentQuestion } from '@happier-dev/protocol/activity/agentRequestSummary';
import { readHostFollowInput } from '@happier-dev/session-core/messages';
import { describeFollowInputLine, readFollowInputSourceSessionId } from '../events/followInputWords';
import { prepareTranscriptMessageBody } from '../messageDisplayText';
import { resolveToolStatusIndicatorKind } from '@/components/tools/shell/presentation/resolveToolStatusIndicatorKind';
import type { Message } from "@happier-dev/session-core/messages";
import type { SessionMessageHistoryRemoteRow } from '@/sync/engine/sessions/fetchUserMessageHistoryPage';

import { buildUserEntry, deriveTranscriptNavigationEntries, indexSettledDurationsByPromptSeq, resolvePromptOnlyTurnFacts } from './deriveTranscriptNavigationEntries';
import { normalizeTranscriptNavigationTextPreview } from './transcriptNavigationTextPreview';
import type { ForkAwareMessageDescriptors } from '../forkContext/buildForkAwareMessageDescriptors';
import type {
    DeriveTranscriptNavigationEntriesParams,
    TranscriptNavigationEntry,
    TranscriptNavigationLoadedMessage,
    TranscriptNavigationRole,
    TranscriptNavigationToolFacts,
} from './transcriptNavigationTypes';

function roleForMessage(message: Message): TranscriptNavigationRole {
    if (message.kind === 'user-text') return 'user';
    if (message.kind === 'agent-text') return 'assistant';
    if (message.kind === 'tool-call') return 'tool';
    if (message.kind === 'agent-event') return 'system';
    return 'unknown';
}

function textForMessage(message: Message, sessionRestart: 'unavailable' | undefined, ownerAccountId: string | undefined): string | null {
    if (message.kind === 'user-text') {
        return prepareTranscriptMessageBody(message, { ownerAccountId }).text;
    }
    if (message.kind === 'agent-text') {
        // Thinking is never a reply preview: it is provider reasoning, not what the agent said.
        return message.isThinking === true ? null : prepareTranscriptMessageBody(message, { sessionRestart, ownerAccountId: undefined }).text;
    }
    if (message.kind === 'tool-call') {
        return message.tool.description ?? message.tool.name;
    }
    return null;
}

/** `sessionRestart` is the transcript source's answer, so a failure row's preview reads as the row does. */
export function readTranscriptNavigationMessagePreview(message: Message, sessionRestart?: 'unavailable', ownerAccountId?: string): string | null {
    return normalizeTranscriptNavigationTextPreview(textForMessage(message, sessionRestart, ownerAccountId));
}

function permissionOutcome(message: Message & { kind: 'tool-call' }): TranscriptNavigationToolFacts['permission'] {
    const permission = message.tool.permission;
    if (!permission) return null;
    if (permission.status === 'pending') return 'pending';
    if (permission.status === 'approved') return 'allowed';
    if (permission.status === 'denied') return 'denied';
    // A canceled request was never answered by the person; it is not an approval outcome.
    return null;
}

function toolFactsForMessage(message: Message): TranscriptNavigationToolFacts | null {
    if (message.kind !== 'tool-call') return null;
    return {
        state: message.tool.state === 'error' && resolveToolStatusIndicatorKind(message.tool) !== 'error'
            ? 'completed' : message.tool.state,
        permission: permissionOutcome(message),
        ...(isStructuredAgentQuestion({ toolName: message.tool.name, requestKind: message.tool.permission?.kind })
            ? { question: true as const } : {}),
        label: normalizeTranscriptNavigationTextPreview(message.tool.description ?? message.tool.name),
        completedAtMs: normalizeFiniteInteger(message.tool.completedAt),
    };
}

function normalizeFiniteInteger(value: unknown): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    return Math.trunc(value);
}

function normalizeSessionId(value: string): string {
    return value.trim();
}

export function buildLoadedMessageRow(
    sessionId: string,
    message: Message,
    contextSegment: TranscriptNavigationLoadedMessage['contextSegment'],
    sessionRestart: 'unavailable' | undefined,
    ownerAccountId: string | undefined,
): TranscriptNavigationLoadedMessage {
    const seq = normalizeFiniteInteger(message.seq);
    return {
        sessionId: normalizeSessionId(sessionId),
        messageId: message.id,
        routeMessageId: normalizeTranscriptNavigationTextPreview(buildMessageRouteId(message)),
        seq,
        ...(seq === null && isTranscriptPermissionProjection(message) ? { unsequencedPermissionProjection: true as const } : {}),
        transcriptBlockIndex: normalizeFiniteInteger(message.transcriptBlockIndex),
        role: roleForMessage(message),
        text: readTranscriptNavigationMessagePreview(message, sessionRestart, ownerAccountId),
        createdAtMs: normalizeFiniteInteger(message.createdAt),
        loaded: true,
        ...(contextSegment ? { contextSegment } : {}),
        ...followFactsForMessage(message, ownerAccountId),
        tool: toolFactsForMessage(message),
        preNormalized: true,
    };
}

/** The loaded facts a followed update's name is made from: the input itself, or the report card that shows it. */
function followFactsForMessage(message: Message, ownerAccountId: string | undefined): Pick<TranscriptNavigationLoadedMessage, 'followInput' | 'followCard' | 'localId'> {
    if (message.kind === 'user-text') {
        const followInput = readHostFollowInput(message, undefined, ownerAccountId);
        return followInput ? { followInput, ...(message.localId ? { localId: message.localId } : {}) } : {};
    }
    if (message.kind === 'agent-event' && message.event.type === 'worker-update' && message.event.followInputLocalId) {
        return { followCard: { inputLocalId: message.event.followInputLocalId, update: message.event.update } };
    }
    return {};
}

const NO_SOURCE_SESSIONS: readonly string[] = [];

/** The Sessions whose names the followed updates in these rows need, each once. */
export function readTranscriptNavigationFollowSources(
    ...groups: readonly (readonly TranscriptNavigationLoadedMessage[])[]
): readonly string[] {
    let sources: Set<string> | undefined;
    for (const rows of groups) for (const row of rows) {
        const sessionId = row.followInput ? readFollowInputSourceSessionId(row.followInput) : null;
        if (sessionId) (sources ??= new Set()).add(sessionId);
    }
    return sources ? [...sources] : NO_SOURCE_SESSIONS;
}

export type TranscriptNavigationNamedRows = WeakMap<TranscriptNavigationLoadedMessage, TranscriptNavigationLoadedMessage>;

/**
 * Names the followed updates as their report cards do. Rows without one keep their array and their identity, and a
 * named row keeps its identity while its words are the same, so an arrival derives only its own turn.
 */
export function nameTranscriptNavigationFollowRows(
    rows: readonly TranscriptNavigationLoadedMessage[],
    sessionTitles: ReadonlyMap<string, string | null>,
    named: TranscriptNavigationNamedRows,
): readonly TranscriptNavigationLoadedMessage[] {
    if (!rows.some(row => row.followInput)) return rows;
    const cards = new Map(rows.flatMap(row => row.followCard ? [[row.followCard.inputLocalId, row.followCard.update] as const] : []));
    return rows.map(row => {
        if (!row.followInput) return row;
        const sessionId = readFollowInputSourceSessionId(row.followInput);
        const text = normalizeTranscriptNavigationTextPreview(describeFollowInputLine(row.followInput,
            sessionId ? sessionTitles.get(sessionId) ?? null : null, row.localId ? cards.get(row.localId) : undefined));
        const before = named.get(row);
        if (before?.text === text) return before;
        const next = { ...row, text };
        named.set(row, next);
        return next;
    });
}

/**
 * Cursor for the remote history page: the oldest seq the transcript window already holds. Rows
 * below it are the ones navigation is missing, whatever their role.
 */
export function resolveTranscriptNavigationRemoteHistoryBeforeSeq(
    loadedMessages: readonly TranscriptNavigationLoadedMessage[],
): number | null {
    let earliestSeq: number | null = null;
    for (const message of loadedMessages) {
        const seq = normalizeFiniteInteger(message.seq);
        if (seq === null || seq < 0) continue;
        earliestSeq = earliestSeq === null ? seq : Math.min(earliestSeq, seq);
    }
    return earliestSeq;
}

function remoteRoleForRow(row: SessionMessageHistoryRemoteRow): TranscriptNavigationRole {
    if (row.role === 'user') return 'user';
    if (row.role === 'assistant') return 'assistant';
    return 'tool';
}

/**
 * Remote history rows are ordinary transcript rows that the loaded window does not currently
 * hold. They go through the same normalization and the same pairing pass as loaded rows, so a
 * turn outside the window gets the same prompt/response previews as one inside it.
 */
export function buildTranscriptNavigationRemoteMessages(params: Readonly<{
    sessionId: string;
    rows: readonly SessionMessageHistoryRemoteRow[];
}>): TranscriptNavigationLoadedMessage[] {
    const sessionId = normalizeSessionId(params.sessionId);
    if (!sessionId) return [];

    const messages: TranscriptNavigationLoadedMessage[] = [];
    for (const row of params.rows) {
        const seq = normalizeFiniteInteger(row.seq);
        const text = normalizeTranscriptNavigationTextPreview(row.text);
        if (seq === null || !text) continue;
        messages.push({
            sessionId,
            messageId: row.messageId,
            routeMessageId: normalizeTranscriptNavigationTextPreview(row.routeMessageId),
            seq,
            transcriptBlockIndex: row.transcriptBlockIndex ?? null,
            role: remoteRoleForRow(row),
            text,
            createdAtMs: normalizeFiniteInteger(row.createdAt),
            loaded: false,
            ...(row.followInput ? { followInput: row.followInput } : {}),
            preNormalized: true,
        });
    }
    return messages;
}

type TailTurnAnchor = Readonly<{
    startIndex: number;
    startSeq: number;
    entryIndex: number;
}>;

export type TranscriptNavigationLoadedMessagesCache = {
    rows: Readonly<{
        sessionRestart: 'unavailable' | undefined;
        ownerAccountId?: string;
        byMessage: WeakMap<Message, TranscriptNavigationLoadedMessage>;
    }>;
    lastBuild: {
        readonly sessionId: string;
        readonly sessionRestart: 'unavailable' | undefined;
        readonly ownerAccountId?: string;
        readonly messageIdsOldestFirst: readonly string[];
        readonly messagesById: Readonly<Record<string, Message>>;
        readonly forkMetadataByMessageId: ForkAwareMessageDescriptors['metadataByMessageId'] | undefined;
        readonly loadedMessages: TranscriptNavigationLoadedMessage[];
    } | null;
    lastLoadedChange: {
        readonly previousLoadedMessages: readonly TranscriptNavigationLoadedMessage[];
        readonly nextLoadedMessages: readonly TranscriptNavigationLoadedMessage[];
        readonly firstChangedIndex: number;
    } | null;
    previousEntries: readonly TranscriptNavigationEntry[] | null;
    lastDerivation: {
        readonly sessionId: string;
        readonly mode: DeriveTranscriptNavigationEntriesParams['mode'];
        readonly loadedMessages: readonly TranscriptNavigationLoadedMessage[];
        readonly remoteMessages: DeriveTranscriptNavigationEntriesParams['remoteMessages'];
        readonly pins: DeriveTranscriptNavigationEntriesParams['pins'];
        readonly turnEnds: DeriveTranscriptNavigationEntriesParams['turnEnds'];
        readonly entries: TranscriptNavigationEntry[];
        readonly tailTurnAnchor: TailTurnAnchor | null;
    } | null;
};

export function createTranscriptNavigationLoadedMessagesCache(): TranscriptNavigationLoadedMessagesCache {
    return {
        rows: { sessionRestart: undefined, byMessage: new WeakMap<Message, TranscriptNavigationLoadedMessage>() },
        lastBuild: null,
        lastLoadedChange: null,
        previousEntries: null,
        lastDerivation: null,
    };
}

export function buildTranscriptNavigationLoadedMessages(params: Readonly<{
    messageIdsOldestFirst: readonly string[];
    messagesById: Readonly<Record<string, Message>>;
    sessionId: string;
    /** The transcript source's answer: whether its failure rows may advise restarting the Session. */
    sessionRestart?: 'unavailable';
    ownerAccountId?: string;
    forkMetadataByMessageId?: ForkAwareMessageDescriptors['metadataByMessageId'];
    cache?: TranscriptNavigationLoadedMessagesCache;
}>): TranscriptNavigationLoadedMessage[] {
    const cachedBuild = params.cache?.lastBuild;
    if (
        cachedBuild
        && cachedBuild.sessionId === params.sessionId
        && cachedBuild.sessionRestart === params.sessionRestart
        && cachedBuild.ownerAccountId === params.ownerAccountId
        && cachedBuild.messageIdsOldestFirst === params.messageIdsOldestFirst
        && cachedBuild.messagesById === params.messagesById
        && cachedBuild.forkMetadataByMessageId === params.forkMetadataByMessageId
    ) {
        return cachedBuild.loadedMessages;
    }

    if (params.cache && (params.cache.rows.sessionRestart !== params.sessionRestart
        || params.cache.rows.ownerAccountId !== params.ownerAccountId)) {
        params.cache.rows = { sessionRestart: params.sessionRestart, ownerAccountId: params.ownerAccountId, byMessage: new WeakMap() };
    }
    const rowsByMessage = params.cache?.rows.byMessage;
    const previousLoaded = cachedBuild ? cachedBuild.loadedMessages : null;
    const loadedMessages: TranscriptNavigationLoadedMessage[] = [];
    let firstChangedIndex = -1;
    for (const messageId of params.messageIdsOldestFirst) {
        const message = params.messagesById[messageId];
        if (!message) continue;
        const origin = params.forkMetadataByMessageId?.[messageId];
        const contextSegment = origin && (origin.isReadOnlyContext || origin.originSessionId !== params.sessionId)
            ? origin
            : undefined;
        const cachedRow = rowsByMessage?.get(message);
        let row: TranscriptNavigationLoadedMessage;
        if (
            cachedRow && cachedRow.sessionId === params.sessionId
            && cachedRow.contextSegment?.segmentIndex === contextSegment?.segmentIndex
            && cachedRow.contextSegment?.originSessionId === contextSegment?.originSessionId
        ) {
            row = cachedRow;
        } else {
            row = buildLoadedMessageRow(params.sessionId, message, contextSegment, params.sessionRestart, params.ownerAccountId);
            rowsByMessage?.set(message, row);
        }
        const index = loadedMessages.length;
        if (previousLoaded && firstChangedIndex === -1 && (index >= previousLoaded.length || previousLoaded[index] !== row)) {
            firstChangedIndex = index;
        }
        loadedMessages.push(row);
    }

    if (previousLoaded && firstChangedIndex === -1 && previousLoaded.length === loadedMessages.length) {
        return previousLoaded;
    }

    if (params.cache) {
        params.cache.lastLoadedChange = previousLoaded
            ? {
                previousLoadedMessages: previousLoaded,
                nextLoadedMessages: loadedMessages,
                firstChangedIndex: firstChangedIndex === -1 ? loadedMessages.length : firstChangedIndex,
            }
            : null;
        params.cache.lastBuild = {
            sessionId: params.sessionId,
            sessionRestart: params.sessionRestart,
            ownerAccountId: params.ownerAccountId,
            messageIdsOldestFirst: params.messageIdsOldestFirst,
            messagesById: params.messagesById,
            forkMetadataByMessageId: params.forkMetadataByMessageId,
            loadedMessages,
        };
    }

    return loadedMessages;
}

function computeTailTurnAnchor(params: Readonly<{
    sessionId: string;
    mode: DeriveTranscriptNavigationEntriesParams['mode'];
    loadedMessages: readonly TranscriptNavigationLoadedMessage[];
    remoteMessages: DeriveTranscriptNavigationEntriesParams['remoteMessages'];
    pins: DeriveTranscriptNavigationEntriesParams['pins'];
    entries: readonly TranscriptNavigationEntry[];
}>): TailTurnAnchor | null {
    if (params.mode !== 'all' || params.entries.length === 0) return null;
    const sessionId = normalizeSessionId(params.sessionId);
    if (!sessionId) return null;

    let startIndex = -1;
    let startSeq: number | null = null;
    for (let index = params.loadedMessages.length - 1; index >= 0; index -= 1) {
        const row = params.loadedMessages[index]!;
        if (normalizeSessionId(row.sessionId) !== sessionId) continue;
        if (row.contextSegment || row.role !== 'user') continue;
        const seq = normalizeFiniteInteger(row.seq);
        const text = row.preNormalized === true ? row.text : normalizeTranscriptNavigationTextPreview(row.text);
        if (seq === null || !text) continue;
        startIndex = index;
        startSeq = seq;
        break;
    }
    if (startIndex < 0 || startSeq === null) return null;

    const entryIndex = params.entries.length - 1;
    const lastEntry = params.entries[entryIndex]!;
    if (lastEntry.contextSegment || lastEntry.role !== 'user' || lastEntry.seq !== startSeq) return null;

    // Ensure every loaded row strictly before startIndex has seq < startSeq (so nothing
    // before the anchor can sort into or after the active tail turn).
    for (let index = 0; index < startIndex; index += 1) {
        const row = params.loadedMessages[index]!;
        if (normalizeSessionId(row.sessionId) !== sessionId || row.contextSegment) continue;
        const seq = normalizeFiniteInteger(row.seq);
        if (seq === null || seq >= startSeq) return null;
    }

    for (const remote of params.remoteMessages) {
        const remoteSeq = normalizeFiniteInteger(remote.seq);
        if (remoteSeq !== null && remoteSeq >= startSeq) return null;
    }
    for (const pin of params.pins) {
        const pinSeq = normalizeFiniteInteger(pin.seq);
        if (pinSeq !== null && pinSeq >= startSeq) return null;
    }

    return { startIndex, startSeq, entryIndex };
}

function loadedPrefixMatchesBeforeIndex(
    cache: TranscriptNavigationLoadedMessagesCache,
    previousMessages: readonly TranscriptNavigationLoadedMessage[],
    nextMessages: readonly TranscriptNavigationLoadedMessage[],
    endExclusive: number,
): boolean {
    if (previousMessages.length < endExclusive || nextMessages.length < endExclusive) return false;
    const lastChange = cache.lastLoadedChange;
    if (
        lastChange
        && lastChange.previousLoadedMessages === previousMessages
        && lastChange.nextLoadedMessages === nextMessages
    ) {
        return lastChange.firstChangedIndex >= endExclusive;
    }
    for (let index = 0; index < endExclusive; index += 1) {
        if (previousMessages[index] !== nextMessages[index]) return false;
    }
    return true;
}

function sameOptionalArrayIdentity<T>(
    a: readonly T[] | null | undefined,
    b: readonly T[] | null | undefined,
): boolean {
    if (a === b) return true;
    return (!a || a.length === 0) && (!b || b.length === 0);
}

function deriveTailTurnEntries(
    params: DeriveTranscriptNavigationEntriesParams & Readonly<{
        cache: TranscriptNavigationLoadedMessagesCache;
    }>,
    cachedDerivation: TranscriptNavigationLoadedMessagesCache['lastDerivation'],
): Readonly<{ entries: TranscriptNavigationEntry[]; tailTurnAnchor: TailTurnAnchor | null }> | null {
    if (!cachedDerivation || !cachedDerivation.tailTurnAnchor) return null;
    if (cachedDerivation.sessionId !== params.sessionId) return null;
    if (cachedDerivation.mode !== 'all' || params.mode !== 'all') return null;
    if (!sameOptionalArrayIdentity(cachedDerivation.remoteMessages, params.remoteMessages)) return null;
    if (!sameOptionalArrayIdentity(cachedDerivation.pins, params.pins)) return null;
    if (!sameOptionalArrayIdentity(cachedDerivation.turnEnds, params.turnEnds)) return null;

    const anchor = cachedDerivation.tailTurnAnchor;
    if (params.loadedMessages.length <= anchor.startIndex) return null;
    if (!loadedPrefixMatchesBeforeIndex(params.cache, cachedDerivation.loadedMessages, params.loadedMessages, anchor.startIndex)) {
        return null;
    }

    const sessionId = normalizeSessionId(params.sessionId);
    const tailMessages = params.loadedMessages.slice(anchor.startIndex);
    for (const row of tailMessages) {
        if (normalizeSessionId(row.sessionId) !== sessionId || row.contextSegment) return null;
        const seq = normalizeFiniteInteger(row.seq);
        if (seq === null || seq < anchor.startSeq) return null;
    }

    const previousTailEntry = cachedDerivation.entries[anchor.entryIndex];
    if (!previousTailEntry) return null;

    const tailEntries = deriveTranscriptNavigationEntries({
        sessionId: params.sessionId,
        mode: 'all',
        loadedMessages: tailMessages,
        remoteMessages: [],
        pins: [],
        turnEnds: params.turnEnds,
        previousEntries: [previousTailEntry],
    });
    if (tailEntries.length === 0) return null;

    if (tailEntries.length === 1 && tailEntries[0] === previousTailEntry) {
        return {
            entries: cachedDerivation.entries,
            tailTurnAnchor: anchor,
        };
    }

    const nextEntries = anchor.entryIndex === 0
        ? tailEntries
        : [...cachedDerivation.entries.slice(0, anchor.entryIndex), ...tailEntries];

    const nextAnchor = tailEntries.length === 1 && tailEntries[0]!.role === 'user' && tailEntries[0]!.seq === anchor.startSeq
        ? anchor
        : computeTailTurnAnchor({
            sessionId: params.sessionId,
            mode: params.mode,
            loadedMessages: params.loadedMessages,
            remoteMessages: params.remoteMessages,
            pins: params.pins,
            entries: nextEntries,
        });

    return {
        entries: nextEntries,
        tailTurnAnchor: nextAnchor,
    };
}

export function deriveTranscriptNavigationEntriesWithLoadedMessageCache(
    params: DeriveTranscriptNavigationEntriesParams & Readonly<{
        cache: TranscriptNavigationLoadedMessagesCache;
    }>,
): TranscriptNavigationEntry[] {
    const cachedDerivation = params.cache.lastDerivation;
    if (
        cachedDerivation
        && cachedDerivation.sessionId === params.sessionId
        && cachedDerivation.mode === params.mode
        && cachedDerivation.loadedMessages === params.loadedMessages
        && sameOptionalArrayIdentity(cachedDerivation.remoteMessages, params.remoteMessages)
        && sameOptionalArrayIdentity(cachedDerivation.pins, params.pins)
        && sameOptionalArrayIdentity(cachedDerivation.turnEnds, params.turnEnds)
    ) {
        return cachedDerivation.entries;
    }

    const appendResult = deriveSingleAppendedUserTurnEntries(params, cachedDerivation);
    if (appendResult) {
        params.cache.previousEntries = appendResult.entries;
        params.cache.lastDerivation = {
            sessionId: params.sessionId,
            mode: params.mode,
            loadedMessages: params.loadedMessages,
            remoteMessages: params.remoteMessages,
            pins: params.pins,
            turnEnds: params.turnEnds,
            entries: appendResult.entries,
            tailTurnAnchor: appendResult.tailTurnAnchor,
        };
        return appendResult.entries;
    }

    const tailResult = deriveTailTurnEntries(params, cachedDerivation);
    if (tailResult) {
        params.cache.previousEntries = tailResult.entries;
        params.cache.lastDerivation = {
            sessionId: params.sessionId,
            mode: params.mode,
            loadedMessages: params.loadedMessages,
            remoteMessages: params.remoteMessages,
            pins: params.pins,
            turnEnds: params.turnEnds,
            entries: tailResult.entries,
            tailTurnAnchor: tailResult.tailTurnAnchor,
        };
        return tailResult.entries;
    }

    const entries = deriveTranscriptNavigationEntries({
        sessionId: params.sessionId,
        mode: params.mode,
        loadedMessages: params.loadedMessages,
        remoteMessages: params.remoteMessages,
        pins: params.pins,
        turnEnds: params.turnEnds,
        previousEntries: params.cache.previousEntries,
    });
    params.cache.previousEntries = entries;
    params.cache.lastDerivation = {
        sessionId: params.sessionId,
        mode: params.mode,
        loadedMessages: params.loadedMessages,
        remoteMessages: params.remoteMessages,
        pins: params.pins,
        turnEnds: params.turnEnds,
        entries,
        tailTurnAnchor: computeTailTurnAnchor({
            sessionId: params.sessionId,
            mode: params.mode,
            loadedMessages: params.loadedMessages,
            remoteMessages: params.remoteMessages,
            pins: params.pins,
            entries,
        }),
    };
    return entries;
}

function loadedMessagePrefixMatches(
    cache: TranscriptNavigationLoadedMessagesCache,
    previousMessages: readonly TranscriptNavigationLoadedMessage[],
    nextMessages: readonly TranscriptNavigationLoadedMessage[],
): boolean {
    if (nextMessages.length !== previousMessages.length + 1) return false;
    return loadedPrefixMatchesBeforeIndex(cache, previousMessages, nextMessages, previousMessages.length);
}

function deriveSingleAppendedUserTurnEntries(
    params: DeriveTranscriptNavigationEntriesParams & Readonly<{
        cache: TranscriptNavigationLoadedMessagesCache;
    }>,
    cachedDerivation: TranscriptNavigationLoadedMessagesCache['lastDerivation'],
): Readonly<{ entries: TranscriptNavigationEntry[]; tailTurnAnchor: TailTurnAnchor | null }> | null {
    if (!cachedDerivation) return null;
    if (cachedDerivation.sessionId !== params.sessionId) return null;
    if (cachedDerivation.mode !== 'all' || params.mode !== 'all') return null;
    if (!sameOptionalArrayIdentity(cachedDerivation.remoteMessages, params.remoteMessages)) return null;
    if (!sameOptionalArrayIdentity(cachedDerivation.pins, params.pins)) return null;
    if (!sameOptionalArrayIdentity(cachedDerivation.turnEnds, params.turnEnds)) return null;
    if (!loadedMessagePrefixMatches(params.cache, cachedDerivation.loadedMessages, params.loadedMessages)) return null;

    const appendedMessage = params.loadedMessages[params.loadedMessages.length - 1];
    if (!appendedMessage || appendedMessage.contextSegment || appendedMessage.role !== 'user') return null;
    const sessionId = params.sessionId.trim();
    const seq = normalizeFiniteInteger(appendedMessage.seq);
    const promptPreview = appendedMessage.preNormalized === true
        ? appendedMessage.text
        : normalizeTranscriptNavigationTextPreview(appendedMessage.text);
    if (!sessionId || seq === null || !promptPreview) return null;
    if (params.pins.some((pin) => {
        const pinSeq = normalizeFiniteInteger(pin.seq);
        return pinSeq !== null && pinSeq >= seq;
    })) return null;
    // Remote history rows are strictly older than the loaded window, but one at or above the
    // appended seq would join the new turn during a full derivation, so fall back in that case.
    if (params.remoteMessages.some((message) => {
        const remoteSeq = normalizeFiniteInteger(message.seq);
        return remoteSeq !== null && remoteSeq >= seq;
    })) return null;

    const previousEntries = cachedDerivation.entries;
    const previousMaxSeq = previousEntries.reduce<number | null>((maxSeq, entry) => {
        if (entry.contextSegment || entry.seq === null) return maxSeq;
        return maxSeq === null ? entry.seq : Math.max(maxSeq, entry.seq);
    }, null);
    if (previousMaxSeq !== null && seq <= previousMaxSeq) return null;

    const appendedEntry = buildUserEntry({
        sessionId,
        seq,
        routeMessageId: appendedMessage.preNormalized === true
            ? appendedMessage.routeMessageId
            : normalizeTranscriptNavigationTextPreview(appendedMessage.routeMessageId),
        promptPreview,
        responsePreview: null,
        createdAtMs: normalizeFiniteInteger(appendedMessage.createdAtMs),
        loaded: appendedMessage.loaded !== false,
        blockOrder: 0,
        transcriptBlockIndex: normalizeFiniteInteger(appendedMessage.transcriptBlockIndex),
        facts: resolvePromptOnlyTurnFacts(appendedMessage),
        settledDurationMs: indexSettledDurationsByPromptSeq(params.turnEnds).get(seq),
    }, 'all', null);
    if (!appendedEntry) return null;

    const nextEntries = [...previousEntries, appendedEntry.entry];
    const previousTailSeq = cachedDerivation.loadedMessages.length > 0
        ? normalizeFiniteInteger(cachedDerivation.loadedMessages[cachedDerivation.loadedMessages.length - 1]?.seq)
        : null;
    const canKeepStrictAnchor =
        cachedDerivation.tailTurnAnchor !== null
        && (previousMaxSeq === null || seq > previousMaxSeq)
        && (previousTailSeq === null || seq > previousTailSeq);
    return {
        entries: nextEntries,
        tailTurnAnchor: canKeepStrictAnchor
            ? {
                startIndex: params.loadedMessages.length - 1,
                startSeq: seq,
                entryIndex: nextEntries.length - 1,
            }
            : computeTailTurnAnchor({
                sessionId: params.sessionId,
                mode: params.mode,
                loadedMessages: params.loadedMessages,
                remoteMessages: params.remoteMessages,
                pins: params.pins,
                entries: nextEntries,
            }),
    };
}
