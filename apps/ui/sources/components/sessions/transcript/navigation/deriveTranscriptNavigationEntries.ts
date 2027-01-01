import { placeTranscriptPermissionProjections } from '@happier-dev/session-core/messages';
import {
    buildSessionMessagePinFallbackIdentity,
    resolveSessionMessagePinRowIdentityKey,
    sessionMessagePinFallbackIdentityKey,
} from "@happier-dev/session-core/pins";

import { normalizeTranscriptNavigationTextPreview } from './transcriptNavigationTextPreview';
import type {
    DeriveTranscriptNavigationEntriesParams,
    TranscriptNavigationEntry,
    TranscriptNavigationContextSegment,
    TranscriptNavigationFallbackLabelKind,
    TranscriptNavigationEntryKind,
    TranscriptNavigationLoadedMessage,
    TranscriptNavigationPin,
    TranscriptNavigationRole,
    TranscriptNavigationTurnApproval,
    TranscriptNavigationTurnFacts,
    TranscriptNavigationPreviewSource,
} from './transcriptNavigationTypes';

export type NavigationEntryWithOrder = Readonly<{
    entry: TranscriptNavigationEntry;
    blockOrder: number;
    pinOrder: number;
}>;

export type UserTurnDraft = Readonly<{
    sessionId: string;
    contextSegment?: TranscriptNavigationContextSegment;
    seq: number;
    routeMessageId: string | null;
    promptPreview: string;
    responsePreview: string | null;
    responsePreviewSources?: readonly TranscriptNavigationPreviewSource[];
    createdAtMs: number | null;
    loaded: boolean;
    /** Ordering surrogate only (role-ranked when the row has no block index). Never entry identity. */
    blockOrder: number;
    /** Real row block index; null when the loaded row carries none. Used for entry identity. */
    transcriptBlockIndex: number | null;
    /** Null when any row of the turn is outside the loaded window (unknown, never zero). */
    facts?: TranscriptNavigationTurnFacts | null;
    settledDurationMs?: number;
}>;

export function indexSettledDurationsByPromptSeq(turnEnds: DeriveTranscriptNavigationEntriesParams['turnEnds']): ReadonlyMap<number, number> {
    const durations = new Map<number, number>();
    for (const turn of turnEnds ?? []) {
        for (const seq of turn.promptSeqs) durations.set(seq, turn.durationMs);
    }
    return durations;
}

type TurnFactsAccumulator = {
    complete: boolean;
    toolCount: number;
    failedCount: number;
    approvals: TranscriptNavigationTurnApproval[];
    questionCount: number;
    hasPendingQuestion: boolean;
    running: boolean;
    lastToolFailed: boolean;
    endedAtMs: number | null;
};

function createTurnFactsAccumulator(user: TranscriptNavigationLoadedMessage): TurnFactsAccumulator {
    return {
        complete: user.loaded !== false,
        toolCount: 0,
        failedCount: 0,
        approvals: [],
        questionCount: 0,
        hasPendingQuestion: false,
        running: false,
        lastToolFailed: false,
        endedAtMs: normalizeFiniteInteger(user.createdAtMs),
    };
}

function laterOf(a: number | null, b: number | null): number | null {
    if (a === null) return b;
    if (b === null) return a;
    return Math.max(a, b);
}

function accumulateTurnRow(acc: TurnFactsAccumulator, message: TranscriptNavigationLoadedMessage): void {
    if (message.loaded === false) {
        acc.complete = false;
        return;
    }
    acc.endedAtMs = laterOf(acc.endedAtMs, normalizeFiniteInteger(message.createdAtMs));
    const tool = message.tool;
    if (message.role !== 'tool' || !tool) return;
    acc.toolCount += 1;
    if (tool.state === 'error') acc.failedCount += 1;
    if (tool.state === 'running') acc.running = true;
    acc.lastToolFailed = tool.state === 'error';
    acc.endedAtMs = laterOf(acc.endedAtMs, tool.completedAtMs);
    if (tool.question) {
        acc.questionCount += 1;
        if (tool.permission === 'pending') acc.hasPendingQuestion = true;
    } else if (tool.permission) {
        acc.approvals.push({ outcome: tool.permission, label: tool.label });
    }
}

/** Facts of a turn that is only its prompt so far (nothing ran yet), or null when unloaded. */
export function resolvePromptOnlyTurnFacts(user: TranscriptNavigationLoadedMessage): TranscriptNavigationTurnFacts | null {
    return finishTurnFacts(createTurnFactsAccumulator(user));
}

function finishTurnFacts(acc: TurnFactsAccumulator): TranscriptNavigationTurnFacts | null {
    if (!acc.complete) return null;
    return {
        toolCount: acc.toolCount,
        failedCount: acc.failedCount,
        approvals: acc.approvals,
        ...(acc.questionCount > 0 ? { questionCount: acc.questionCount } : {}),
        ...(acc.hasPendingQuestion ? { hasPendingQuestion: true as const } : {}),
        running: acc.running,
        lastToolFailed: acc.lastToolFailed,
        endedAtMs: acc.endedAtMs,
    };
}

function normalizeSessionId(value: string): string {
    return value.trim();
}

function normalizeFiniteInteger(value: number | null | undefined): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    return Math.trunc(value);
}

function normalizeTextPreview(value: string | null | undefined): string | null {
    return normalizeTranscriptNavigationTextPreview(value);
}

function normalizeRole(role: TranscriptNavigationRole): TranscriptNavigationRole {
    if (role === 'user' || role === 'assistant' || role === 'tool' || role === 'system') return role;
    return 'unknown';
}

function roleRank(role: TranscriptNavigationRole): number {
    if (role === 'user') return 0;
    if (role === 'assistant') return 1;
    if (role === 'tool') return 2;
    if (role === 'system') return 3;
    return 4;
}

function normalizeBlockIndex(value: number | null | undefined, role: TranscriptNavigationRole): number {
    const normalized = normalizeFiniteInteger(value);
    if (normalized !== null) return normalized;
    return roleRank(role);
}

function compareContextSegments(
    a: TranscriptNavigationContextSegment | undefined,
    b: TranscriptNavigationContextSegment | undefined,
): number {
    if (!a) return b ? 1 : 0;
    if (!b) return -1;
    return a.segmentIndex - b.segmentIndex || a.originSessionId.localeCompare(b.originSessionId);
}

function compareLoadedMessage(a: TranscriptNavigationLoadedMessage, b: TranscriptNavigationLoadedMessage): number {
    const segmentDelta = compareContextSegments(a.contextSegment, b.contextSegment);
    if (segmentDelta !== 0) return segmentDelta;
    const aSeq = normalizeFiniteInteger(a.seq);
    const bSeq = normalizeFiniteInteger(b.seq);
    if (aSeq !== null && bSeq !== null && aSeq !== bSeq) return aSeq - bSeq;
    if (aSeq !== null && bSeq === null) return -1;
    if (aSeq === null && bSeq !== null) return 1;
    const aCreated = normalizeFiniteInteger(a.createdAtMs);
    const bCreated = normalizeFiniteInteger(b.createdAtMs);
    if (aCreated !== null && bCreated !== null && aCreated !== bCreated) return aCreated - bCreated;
    const blockDelta = normalizeBlockIndex(a.transcriptBlockIndex, a.role) - normalizeBlockIndex(b.transcriptBlockIndex, b.role);
    if (blockDelta !== 0) return blockDelta;
    return a.messageId.localeCompare(b.messageId);
}

function compareEntries(a: NavigationEntryWithOrder, b: NavigationEntryWithOrder): number {
    const segmentDelta = compareContextSegments(a.entry.contextSegment, b.entry.contextSegment);
    if (segmentDelta !== 0) return segmentDelta;
    const aSeq = a.entry.seq;
    const bSeq = b.entry.seq;
    if (aSeq !== null && bSeq !== null && aSeq !== bSeq) return aSeq - bSeq;
    if (aSeq !== null && bSeq === null) return -1;
    if (aSeq === null && bSeq !== null) return 1;

    const blockDelta = a.blockOrder - b.blockOrder;
    if (blockDelta !== 0) return blockDelta;

    const aCreated = a.entry.createdAtMs;
    const bCreated = b.entry.createdAtMs;
    if (aCreated !== null && bCreated !== null && aCreated !== bCreated) return aCreated - bCreated;
    if (aCreated !== null && bCreated === null) return -1;
    if (aCreated === null && bCreated !== null) return 1;

    const pinDelta = a.pinOrder - b.pinOrder;
    if (pinDelta !== 0) return pinDelta;

    return a.entry.id.localeCompare(b.entry.id);
}

function userTurnId(turn: Pick<UserTurnDraft, 'sessionId' | 'contextSegment' | 'seq'>): string {
    const { sessionId, contextSegment, seq } = turn;
    return contextSegment
        ? `${sessionId}:context:${contextSegment.segmentIndex}:${contextSegment.originSessionId}:user-turn:${seq}`
        : `${sessionId}:user-turn:${seq}`;
}

function pinRowIdentityKey(pin: TranscriptNavigationPin): string | null {
    return resolveSessionMessagePinRowIdentityKey({
        sessionId: pin.sessionId,
        seq: pin.seq,
        transcriptBlockIndex: pin.transcriptBlockIndex,
        routeMessageId: pin.routeMessageId,
        role: pin.role,
    });
}

function pinnedEntryId(sessionId: string, pin: TranscriptNavigationPin): string {
    return `${sessionId}:pinned:${pinRowIdentityKey(pin) ?? `${pin.role}:${pin.seq}:${pin.transcriptBlockIndex ?? 'none'}`}`;
}

function pinnedKindForRole(role: TranscriptNavigationRole): TranscriptNavigationEntryKind {
    if (role === 'user') return 'pinned-user';
    if (role === 'assistant') return 'pinned-assistant';
    if (role === 'tool') return 'pinned-tool';
    return 'deep-link-target';
}

type PinTarget = Pick<TranscriptNavigationEntry, 'sessionId' | 'seq' | 'transcriptBlockIndex' | 'routeMessageId' | 'role'>;

function pinFallbackKey(target: PinTarget): string | null {
    const identity = buildSessionMessagePinFallbackIdentity(target);
    return identity ? sessionMessagePinFallbackIdentityKey(identity) : null;
}

function buildLoadedMessagePinIndex(
    loadedMessages: readonly TranscriptNavigationLoadedMessage[],
): Readonly<{
    firstIndexByIdentityKey: ReadonlyMap<string, number>;
    firstIndexByFallbackKey: ReadonlyMap<string, number>;
}> {
    const firstIndexByIdentityKey = new Map<string, number>();
    const firstIndexByFallbackKey = new Map<string, number>();
    for (let index = 0; index < loadedMessages.length; index += 1) {
        const message = loadedMessages[index]!;
        if (message.contextSegment) continue;
        const identityKey = resolveSessionMessagePinRowIdentityKey(message);
        if (identityKey && !firstIndexByIdentityKey.has(identityKey)) {
            firstIndexByIdentityKey.set(identityKey, index);
        }
        const fallbackKey = pinFallbackKey(message);
        if (fallbackKey && !firstIndexByFallbackKey.has(fallbackKey)) {
            firstIndexByFallbackKey.set(fallbackKey, index);
        }
    }
    return { firstIndexByIdentityKey, firstIndexByFallbackKey };
}

export function findTranscriptNavigationPinMessage(
    loadedMessages: readonly TranscriptNavigationLoadedMessage[],
    pin: PinTarget,
    index = buildLoadedMessagePinIndex(loadedMessages),
): TranscriptNavigationLoadedMessage | null {
    const identityKey = resolveSessionMessagePinRowIdentityKey(pin);
    const identityMatchIndex = identityKey ? index.firstIndexByIdentityKey.get(identityKey) : undefined;
    const fallbackKey = pinFallbackKey(pin);
    const fallbackMatchIndex = fallbackKey ? index.firstIndexByFallbackKey.get(fallbackKey) : undefined;

    let bestIndex: number | undefined;
    if (identityMatchIndex !== undefined && fallbackMatchIndex !== undefined) {
        bestIndex = Math.min(identityMatchIndex, fallbackMatchIndex);
    } else {
        bestIndex = identityMatchIndex ?? fallbackMatchIndex;
    }
    return bestIndex !== undefined ? loadedMessages[bestIndex] ?? null : null;
}

function buildUniquePins(sessionId: string, pins: readonly TranscriptNavigationPin[]): TranscriptNavigationPin[] {
    const seen = new Set<string>();
    const out: TranscriptNavigationPin[] = [];
    for (const pin of pins) {
        if (normalizeSessionId(pin.sessionId) !== sessionId) continue;
        const seq = normalizeFiniteInteger(pin.seq);
        const pinnedAtMs = normalizeFiniteInteger(pin.pinnedAtMs);
        if (seq === null || pinnedAtMs === null) continue;
        const key = pinRowIdentityKey(pin);
        if (!key) continue;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
            ...pin,
            seq,
            pinnedAtMs,
            role: normalizeRole(pin.role),
        });
    }
    return out;
}

function normalizeLoadedMessage(message: TranscriptNavigationLoadedMessage): TranscriptNavigationLoadedMessage {
    if (message.preNormalized === true) return message;

    return {
        ...message,
        seq: normalizeFiniteInteger(message.seq),
        transcriptBlockIndex: normalizeFiniteInteger(message.transcriptBlockIndex),
        role: normalizeRole(message.role),
        createdAtMs: normalizeFiniteInteger(message.createdAtMs),
        routeMessageId: normalizeTextPreview(message.routeMessageId),
        text: normalizeTextPreview(message.text),
    };
}

function indexUserPinsBySeq(pins: readonly TranscriptNavigationPin[]): ReadonlyMap<number, TranscriptNavigationPin> {
    const bySeq = new Map<number, TranscriptNavigationPin>();
    for (const pin of pins) {
        if (pin.role !== 'user') continue;
        const seq = normalizeFiniteInteger(pin.seq);
        if (seq !== null && !bySeq.has(seq)) {
            bySeq.set(seq, pin);
        }
    }
    return bySeq;
}

function deriveLoadedUserTurns(
    sessionId: string,
    loadedMessages: readonly TranscriptNavigationLoadedMessage[],
    settledDurationsByPromptSeq: ReadonlyMap<number, number>,
): Iterable<UserTurnDraft> {
    const turns = new Map<string, UserTurnDraft>();
    let activeUser: TranscriptNavigationLoadedMessage | null = null;
    let activeAgentPreview: string | null = null;
    let activeToolPreview: string | null = null;
    let activeFacts: TurnFactsAccumulator | null = null;
    let activeResponseSources: TranscriptNavigationPreviewSource[] = [];
    let activeToolSources: TranscriptNavigationPreviewSource[] = [];

    const commitActiveUser = () => {
        if (!activeUser) return;
        const seq = normalizeFiniteInteger(activeUser.seq);
        const promptPreview = activeUser.text;
        if (seq === null || !promptPreview) {
            activeUser = null;
            activeAgentPreview = null;
            activeToolPreview = null;
            activeFacts = null;
            activeResponseSources = [];
            activeToolSources = [];
            return;
        }

        const turn: UserTurnDraft = {
            sessionId,
            ...(activeUser.contextSegment ? { contextSegment: activeUser.contextSegment } : {}),
            seq,
            routeMessageId: activeUser.routeMessageId,
            promptPreview,
            // Agent text is the subtitle whenever the turn produced any; a tool-only turn falls
            // back to what the agent did. Thinking rows never reach here: their builders emit no text.
            responsePreview: activeAgentPreview ?? activeToolPreview,
            responsePreviewSources: [...activeToolSources, ...activeResponseSources],
            createdAtMs: normalizeFiniteInteger(activeUser.createdAtMs),
            loaded: activeUser.loaded !== false,
            blockOrder: normalizeBlockIndex(activeUser.transcriptBlockIndex, 'user'),
            transcriptBlockIndex: normalizeFiniteInteger(activeUser.transcriptBlockIndex),
            facts: activeFacts ? finishTurnFacts(activeFacts) : null,
            settledDurationMs: activeUser.contextSegment ? undefined : settledDurationsByPromptSeq.get(seq),
        };
        turns.set(userTurnId(turn), turn);
        activeUser = null;
        activeAgentPreview = null;
        activeToolPreview = null;
        activeFacts = null;
        activeResponseSources = [];
        activeToolSources = [];
    };

    for (const message of loadedMessages) {
        if (activeUser && compareContextSegments(activeUser.contextSegment, message.contextSegment) !== 0) commitActiveUser();
        if (message.role === 'user') {
            commitActiveUser();
            activeUser = message;
            activeAgentPreview = null;
            activeToolPreview = null;
            activeFacts = createTurnFactsAccumulator(message);
            continue;
        }
        if (!activeUser) continue;
        if (message.role !== 'assistant' && message.role !== 'tool') continue;
        // Seqs are per-message (the assistant reply never shares the user
        // turn's seq), so turn membership is positional: reply rows after
        // this user message and before the next one belong to this turn. Only
        // reject rows whose seq is out of order relative to the active turn.
        const replySeq = normalizeFiniteInteger(message.seq);
        const activeUserSeq = normalizeFiniteInteger(activeUser.seq);
        if (replySeq !== null && activeUserSeq !== null && replySeq < activeUserSeq) continue;
        if (activeFacts) accumulateTurnRow(activeFacts, message);
        // Preserve assistant-over-tool precedence, including a loaded assistant
        // whose first snapshot is empty and becomes visible in a later tick.
        const source = { messageId: message.loaded === false ? null : message.messageId, preview: message.text };
        if (message.role === 'assistant') activeResponseSources.push(source);
        else activeToolSources.push(source);
        const preview = message.text;
        if (!preview) continue;
        if (message.role === 'assistant') {
            activeAgentPreview = preview;
        } else {
            activeToolPreview = preview;
        }
    }
    commitActiveUser();

    return turns.values();
}

/**
 * Merge remote history rows into the loaded window on row identity (route id, else seq).
 *
 * A loaded window can hold non-contiguous seq ranges after a target-window jump, so a global
 * `[minSeq, maxSeq]` filter would silently swallow every turn inside an unloaded gap. Identity
 * merging keeps those turns as unloaded anchors while still letting the loaded row win whenever
 * both sides describe the same message.
 */
function mergeRemoteNavigationMessages(
    sessionId: string,
    loadedMessages: readonly TranscriptNavigationLoadedMessage[],
    remoteMessages: readonly TranscriptNavigationLoadedMessage[],
): TranscriptNavigationLoadedMessage[] {
    const claimedIdentities = new Set<string>();
    for (const message of loadedMessages) {
        if (message.contextSegment) continue;
        const routeMessageId = typeof message.routeMessageId === 'string' ? message.routeMessageId.trim() : '';
        if (routeMessageId) claimedIdentities.add(`route:${routeMessageId}`);
        const seq = normalizeFiniteInteger(message.seq);
        if (seq !== null) claimedIdentities.add(`seq:${seq}`);
    }

    const merged = [...loadedMessages];
    for (const remoteMessage of remoteMessages) {
        if (normalizeSessionId(remoteMessage.sessionId) !== sessionId) continue;
        const seq = normalizeFiniteInteger(remoteMessage.seq);
        if (seq === null) continue;
        const routeMessageId = typeof remoteMessage.routeMessageId === 'string' ? remoteMessage.routeMessageId.trim() : '';
        if (routeMessageId && claimedIdentities.has(`route:${routeMessageId}`)) continue;
        if (claimedIdentities.has(`seq:${seq}`)) continue;
        if (routeMessageId) claimedIdentities.add(`route:${routeMessageId}`);
        claimedIdentities.add(`seq:${seq}`);
        merged.push({ ...remoteMessage, loaded: false });
    }
    return merged;
}

function findNearestUserTurn(turns: readonly UserTurnDraft[], seq: number): UserTurnDraft | null {
    let low = 0;
    let high = turns.length - 1;
    let found = -1;
    while (low <= high) {
        const mid = (low + high) >> 1;
        if (turns[mid]!.seq <= seq) {
            found = mid;
            low = mid + 1;
        } else {
            high = mid - 1;
        }
    }
    return found >= 0 ? turns[found]! : null;
}

export function buildUserEntry(turn: UserTurnDraft, mode: 'all' | 'pinned', pin: TranscriptNavigationPin | null): NavigationEntryWithOrder | null {
    if (mode === 'pinned' && !pin) return null;
    const pinned = pin !== null;
    const pinnedAtMs = pin ? normalizeFiniteInteger(pin.pinnedAtMs) : null;
    const kind: TranscriptNavigationEntryKind = mode === 'pinned' && pinned ? 'pinned-user' : 'user-turn';
    return {
        blockOrder: turn.blockOrder,
        pinOrder: pinnedAtMs ?? Number.MAX_SAFE_INTEGER,
        entry: {
            id: mode === 'pinned' && pinned ? pinnedEntryId(turn.sessionId, pin) : userTurnId(turn),
            sessionId: turn.sessionId,
            ...(turn.contextSegment ? { contextSegment: turn.contextSegment } : {}),
            seq: turn.seq,
            routeMessageId: pin?.routeMessageId ?? turn.routeMessageId,
            transcriptBlockIndex: normalizeFiniteInteger(pin?.transcriptBlockIndex) ?? turn.transcriptBlockIndex,
            kind,
            role: 'user',
            label: normalizeTextPreview(pin?.label) ?? turn.promptPreview,
            promptPreview: turn.promptPreview,
            responsePreview: turn.responsePreview,
            responsePreviewSources: turn.responsePreviewSources,
            createdAtMs: turn.createdAtMs,
            pinned,
            pinnedAtMs,
            loaded: turn.loaded,
            facts: turn.facts ?? null,
            settledDurationMs: turn.settledDurationMs,
        },
    };
}

function fallbackLabelKindForPinnedRole(role: TranscriptNavigationRole): TranscriptNavigationFallbackLabelKind {
    if (role === 'assistant') return 'pinned-assistant';
    if (role === 'tool') return 'pinned-tool';
    return 'pinned-message';
}

function buildPinnedEntry(params: Readonly<{
    sessionId: string;
    pin: TranscriptNavigationPin;
    loadedMessage: TranscriptNavigationLoadedMessage | null;
    nearestUserTurn: UserTurnDraft | null;
    pinOrder: number;
}>): NavigationEntryWithOrder | null {
    const role = normalizeRole(params.pin.role);
    const seq = normalizeFiniteInteger(params.pin.seq);
    if (seq === null) return null;

    const loadedPreview = params.loadedMessage?.text ?? null;
    const label = normalizeTextPreview(params.pin.label) ?? loadedPreview ?? '';
    const fallbackLabelKind = label ? null : fallbackLabelKindForPinnedRole(role);
    const isUser = role === 'user';
    const promptPreview = isUser
        ? loadedPreview ?? params.nearestUserTurn?.promptPreview ?? null
        : params.nearestUserTurn?.promptPreview ?? null;
    const responsePreview = isUser
        ? params.nearestUserTurn?.responsePreview ?? null
        : loadedPreview;
    const identityBlockIndex = normalizeFiniteInteger(
        params.pin.transcriptBlockIndex ?? params.loadedMessage?.transcriptBlockIndex ?? null,
    );
    const blockOrder = normalizeBlockIndex(identityBlockIndex, role);

    return {
        blockOrder,
        pinOrder: params.pinOrder,
        entry: {
            id: pinnedEntryId(params.sessionId, params.pin),
            sessionId: params.sessionId,
            seq,
            routeMessageId: normalizeTextPreview(params.pin.routeMessageId) ?? params.loadedMessage?.routeMessageId ?? null,
            transcriptBlockIndex: identityBlockIndex,
            kind: pinnedKindForRole(role),
            role,
            label,
            fallbackLabelKind,
            promptPreview,
            responsePreview,
            responsePreviewSources: isUser ? params.nearestUserTurn?.responsePreviewSources
                : params.loadedMessage ? [{ messageId: params.loadedMessage.loaded === false ? null : params.loadedMessage.messageId,
                    preview: loadedPreview }] : undefined,
            ...(!normalizeTextPreview(params.pin.label) && params.loadedMessage?.loaded !== false && params.loadedMessage
                ? { labelMessageId: params.loadedMessage.messageId } : {}),
            createdAtMs: normalizeFiniteInteger(params.loadedMessage?.createdAtMs) ?? params.nearestUserTurn?.createdAtMs ?? null,
            pinned: true,
            pinnedAtMs: normalizeFiniteInteger(params.pin.pinnedAtMs),
            loaded: params.loadedMessage?.loaded !== false && params.loadedMessage != null,
        },
    };
}

export function deriveTranscriptNavigationEntries(params: DeriveTranscriptNavigationEntriesParams): TranscriptNavigationEntry[] {
    const sessionId = normalizeSessionId(params.sessionId);
    if (!sessionId) return [];

    const loadedMessages = params.loadedMessages
        .filter((message) => normalizeSessionId(message.sessionId) === sessionId)
        .map(normalizeLoadedMessage)
        .sort(compareLoadedMessage);
    const pins = buildUniquePins(sessionId, params.pins);
    const remoteMessages = params.remoteMessages.map(normalizeLoadedMessage);
    // One row set, one positional pairing pass: remote rows are ordinary unloaded transcript rows,
    // so a head-partial turn (loaded reply, user row outside the window) pairs like any other.
    const turnRows = params.remoteMessages.length === 0
        ? loadedMessages
        : mergeRemoteNavigationMessages(
            sessionId,
            loadedMessages,
            remoteMessages,
        ).sort(compareLoadedMessage);
    // The sequence sort puts AgentState-only requests at the end. Restore the transcript's
    // permission placement after merging, so a prompt from either source can anchor the request.
    const permissionProjections = turnRows.filter((row) => row.unsequencedPermissionProjection);
    const orderedTurnRows = permissionProjections.length === 0 ? turnRows : placeTranscriptPermissionProjections(
        turnRows.filter((row) => !row.unsequencedPermissionProjection),
        permissionProjections,
        ({ seq, createdAtMs }) => ({ seq, createdAt: createdAtMs }),
        (projection, row) => compareContextSegments(projection.contextSegment, row.contextSegment),
    );
    const userTurns = deriveLoadedUserTurns(sessionId, orderedTurnRows, indexSettledDurationsByPromptSeq(params.turnEnds));
    const ownUserTurns: UserTurnDraft[] = [];
    const entries: NavigationEntryWithOrder[] = [];
    const userPinBySeq = indexUserPinsBySeq(pins);
    const representedUserPins = new Set<TranscriptNavigationPin>();

    for (const turn of userTurns) {
        if (!turn.contextSegment) ownUserTurns.push(turn);
        const pin = turn.contextSegment ? null : userPinBySeq.get(turn.seq) ?? null;
        const userEntry = buildUserEntry(turn, params.mode, pin);
        if (userEntry) entries.push(userEntry);
        if (pin) representedUserPins.add(pin);
    }

    let loadedMessagePinIndex: ReturnType<typeof buildLoadedMessagePinIndex> | null = null;
    let remoteMessagePinIndex: ReturnType<typeof buildLoadedMessagePinIndex> | null = null;
    for (let index = 0; index < pins.length; index += 1) {
        const pin = pins[index]!;
        if (representedUserPins.has(pin)) continue;
        if (params.mode === 'all' && pin.role !== 'user' && pin.role !== 'assistant' && pin.role !== 'tool') continue;
        const seq = normalizeFiniteInteger(pin.seq);
        if (seq === null) continue;
        if (!loadedMessagePinIndex) {
            loadedMessagePinIndex = buildLoadedMessagePinIndex(loadedMessages);
        }
        let loadedMessage = findTranscriptNavigationPinMessage(loadedMessages, pin, loadedMessagePinIndex);
        if (!loadedMessage && remoteMessages.length > 0) {
            remoteMessagePinIndex ??= buildLoadedMessagePinIndex(remoteMessages);
            loadedMessage = findTranscriptNavigationPinMessage(remoteMessages, pin, remoteMessagePinIndex);
        }
        const pinnedEntry = buildPinnedEntry({
            sessionId,
            pin,
            loadedMessage,
            nearestUserTurn: pin.role === 'user' ? null : findNearestUserTurn(ownUserTurns, seq),
            pinOrder: index,
        });
        if (pinnedEntry) entries.push(pinnedEntry);
    }

    return shareTranscriptNavigationEntries(
        entries.sort(compareEntries).map((item) => item.entry),
        params.previousEntries,
    );
}

function transcriptNavigationEntriesMatch(
    a: TranscriptNavigationEntry,
    b: TranscriptNavigationEntry,
): boolean {
    return a.id === b.id
        && a.sessionId === b.sessionId
        && a.seq === b.seq
        && a.routeMessageId === b.routeMessageId
        && a.transcriptBlockIndex === b.transcriptBlockIndex
        && a.kind === b.kind
        && a.role === b.role
        && a.label === b.label
        && a.fallbackLabelKind === b.fallbackLabelKind
        && a.promptPreview === b.promptPreview
        && a.responsePreview === b.responsePreview
        && a.labelMessageId === b.labelMessageId
        && (a.responsePreviewSources === b.responsePreviewSources
            || (a.responsePreviewSources?.length === b.responsePreviewSources?.length
                && (a.responsePreviewSources ?? []).every((source, index) =>
                    source.messageId === b.responsePreviewSources?.[index]?.messageId
                    && source.preview === b.responsePreviewSources?.[index]?.preview)))
        && a.createdAtMs === b.createdAtMs
        && a.pinned === b.pinned
        && a.pinnedAtMs === b.pinnedAtMs
        && a.loaded === b.loaded
        && a.settledDurationMs === b.settledDurationMs
        && transcriptNavigationTurnFactsMatch(a.facts ?? null, b.facts ?? null);
}

function transcriptNavigationTurnFactsMatch(
    a: TranscriptNavigationTurnFacts | null,
    b: TranscriptNavigationTurnFacts | null,
): boolean {
    if (a === b) return true;
    if (!a || !b) return false;
    return a.toolCount === b.toolCount
        && a.failedCount === b.failedCount
        && a.questionCount === b.questionCount
        && a.hasPendingQuestion === b.hasPendingQuestion
        && a.running === b.running
        && a.lastToolFailed === b.lastToolFailed
        && a.endedAtMs === b.endedAtMs
        && a.approvals.length === b.approvals.length
        && a.approvals.every((approval, index) => (
            approval.outcome === b.approvals[index]!.outcome && approval.label === b.approvals[index]!.label
        ));
}

function shareTranscriptNavigationEntries(
    nextEntries: TranscriptNavigationEntry[],
    previousEntries: readonly TranscriptNavigationEntry[] | null | undefined,
): TranscriptNavigationEntry[] {
    if (!previousEntries) return nextEntries;

    const previousById = new Map<string, TranscriptNavigationEntry>();
    for (const entry of previousEntries) {
        previousById.set(entry.id, entry);
    }

    let allEntriesMatchPreviousOrder = previousEntries.length === nextEntries.length;
    const sharedEntries = nextEntries.map((entry, index) => {
        const previousEntry = previousById.get(entry.id);
        const sharedEntry = previousEntry && transcriptNavigationEntriesMatch(previousEntry, entry)
            ? previousEntry
            : entry;
        if (allEntriesMatchPreviousOrder && previousEntries[index] !== sharedEntry) {
            allEntriesMatchPreviousOrder = false;
        }
        return sharedEntry;
    });

    return allEntriesMatchPreviousOrder
        ? previousEntries as TranscriptNavigationEntry[]
        : sharedEntries;
}
