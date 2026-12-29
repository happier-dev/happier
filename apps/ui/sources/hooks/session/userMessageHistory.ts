import type { MessageDisplayTextSource } from "@happier-dev/session-core/messages";
import { readMessageDisplayText } from "@happier-dev/session-core/messages";

export type AgentInputHistoryScope = 'perSession' | 'global';

export const DEFAULT_USER_MESSAGE_HISTORY_MAX_ENTRIES = 200;

type HistoryMessage = MessageDisplayTextSource & Readonly<{ kind: string; createdAt: number }>;

function isUserTextMessage(message: HistoryMessage): boolean {
    return message.kind === 'user-text';
}

export function collectUserMessageHistoryEntries(opts: {
    scope: AgentInputHistoryScope;
    sessionId: string | null;
    messagesBySessionId: Record<string, ReadonlyArray<HistoryMessage> | undefined>;
    maxEntries?: number;
}): string[] {
    const maxEntries = opts.maxEntries ?? DEFAULT_USER_MESSAGE_HISTORY_MAX_ENTRIES;
    const candidates: Array<{ createdAt: number; text: string }> = [];

    if (opts.scope === 'perSession') {
        const messages = opts.sessionId ? (opts.messagesBySessionId[opts.sessionId] ?? []) : [];
        for (let i = 0; i < messages.length; i += 1) {
            const m = messages[i]!;
            if (!isUserTextMessage(m)) continue;
            const text = readMessageDisplayText(m);
            if (!text.trim()) continue;
            candidates.push({ createdAt: m.createdAt, text });
        }
    } else {
        for (const sessionKey in opts.messagesBySessionId) {
            if (!Object.prototype.hasOwnProperty.call(opts.messagesBySessionId, sessionKey)) continue;
            const messages = opts.messagesBySessionId[sessionKey];
            if (!messages) continue;
            for (let i = 0; i < messages.length; i += 1) {
                const m = messages[i]!;
                if (!isUserTextMessage(m)) continue;
                const text = readMessageDisplayText(m);
                if (!text.trim()) continue;
                candidates.push({ createdAt: m.createdAt, text });
            }
        }
    }

    candidates.sort((a, b) => b.createdAt - a.createdAt);

    const out: string[] = [];
    const seen = new Set<string>();

    for (const c of candidates) {
        if (seen.has(c.text)) continue;
        seen.add(c.text);
        out.push(c.text);
        if (out.length >= maxEntries) break;
    }

    return out;
}

export type UserMessageHistoryNavigator = {
    moveUp: (currentText: string) => string | null;
    moveDown: (currentText: string) => string | null;
    pause: (currentText: string) => void;
    reset: () => void;
    warmup: () => void;
    isBrowsing: () => boolean;
    hasRetainedSession: () => boolean;
    /** The recalled entry's place, counted from the newest (1), or null while on the draft. */
    readPosition: () => Readonly<{ index: number; total: number }> | null;
};

export type UserMessageHistoryMoveState = Readonly<{
    index: number;
    entriesLength: number;
}>;

export type UserMessageHistoryNavigatorOptions = Readonly<{
    onMoveUp?: (state: UserMessageHistoryMoveState) => void;
    onWarmup?: (retryFailed: boolean) => void;
}>;

type UserMessageHistoryEntriesSource = ReadonlyArray<string> | (() => ReadonlyArray<string>);

function readHistoryEntries(source: UserMessageHistoryEntriesSource): ReadonlyArray<string> {
    return typeof source === 'function' ? source() : source;
}

type HistorySlot =
    | Readonly<{ kind: 'draft' }>
    | Readonly<{ kind: 'history'; originalText: string }>;

type HistoryNavigationSession = {
    draftText: string;
    currentSlot: HistorySlot;
    historyEdits: Map<string, string>;
    activeBrowsing: boolean;
};

export function createUserMessageHistoryNavigator(
    entriesSource: UserMessageHistoryEntriesSource,
    options: UserMessageHistoryNavigatorOptions = {},
): UserMessageHistoryNavigator {
    let session: HistoryNavigationSession | null = null;

    function reset() {
        session = null;
    }

    function warmup(retryFailed = false) {
        options.onWarmup?.(retryFailed);
    }

    function isBrowsing() {
        return session?.activeBrowsing === true;
    }

    function hasRetainedSession() {
        return session !== null;
    }

    function captureCurrentSlotText(currentText: string) {
        if (!session) return;
        if (session.currentSlot.kind === 'draft') {
            session.draftText = currentText;
        } else {
            session.historyEdits.set(session.currentSlot.originalText, currentText);
        }
    }

    function enterHistorySlot(index: number, entries: ReadonlyArray<string>): string | null {
        const originalText = entries[index];
        if (!session || originalText === undefined) return null;
        session.currentSlot = { kind: 'history', originalText };
        session.activeBrowsing = true;
        return session.historyEdits.get(originalText) ?? originalText;
    }

    function moveUp(currentText: string): string | null {
        const entries = readHistoryEntries(entriesSource);
        if (entries.length === 0) {
            warmup(true);
            return null;
        }

        if (!session) {
            session = {
                draftText: currentText,
                currentSlot: { kind: 'draft' },
                historyEdits: new Map(),
                activeBrowsing: true,
            };
        } else {
            captureCurrentSlotText(currentText);
        }

        const currentIndex = session.currentSlot.kind === 'draft' ? -1 : entries.indexOf(session.currentSlot.originalText);
        const nextIndex = Math.min(currentIndex + 1, entries.length - 1);
        const entry = enterHistorySlot(nextIndex, entries);
        if (entry === null) return null;
        options.onMoveUp?.({ index: nextIndex, entriesLength: entries.length });
        return entry;
    }

    function moveDown(currentText: string): string | null {
        if (!session || session.currentSlot.kind === 'draft') return null;

        const entries = readHistoryEntries(entriesSource);
        captureCurrentSlotText(currentText);

        const currentIndex = entries.indexOf(session.currentSlot.originalText);
        if (currentIndex <= 0) {
            const draftText = session.draftText;
            session.currentSlot = { kind: 'draft' };
            session.activeBrowsing = false;
            return draftText;
        }

        return enterHistorySlot(currentIndex - 1, entries);
    }

    function pause(currentText: string) {
        if (!session) return;
        captureCurrentSlotText(currentText);
        session.activeBrowsing = false;
    }

    function readPosition() {
        if (!session || session.currentSlot.kind === 'draft') return null;
        const entries = readHistoryEntries(entriesSource);
        const index = entries.indexOf(session.currentSlot.originalText);
        return index < 0 ? null : { index: index + 1, total: entries.length };
    }

    return { moveUp, moveDown, pause, reset, warmup, isBrowsing, hasRetainedSession, readPosition };
}
