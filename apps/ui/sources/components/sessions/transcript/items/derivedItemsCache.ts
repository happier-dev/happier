import type { ChatListItemsBuildCache } from '@/components/sessions/chatListItems';
import type { TranscriptTurnsBuildCache } from '@/components/sessions/transcript/turnGrouping/buildTranscriptTurns';
import { LruMap } from '@/utils/cache/lruMap';
import { registerSessionTranscriptDerivedCacheClear } from '@/sync/runtime/sessionTranscriptDerivedCaches';

const TRANSCRIPT_DERIVED_ITEMS_CACHE_FALLBACK_MAX_SESSIONS = 16;

export type TranscriptDerivedItemsCacheEntry = {
    linearItemsCache: ChatListItemsBuildCache | null;
    turnsCache: TranscriptTurnsBuildCache | null;
};

const transcriptDerivedItemsCacheBySessionId = new LruMap<string, TranscriptDerivedItemsCacheEntry>({
    maxEntries: TRANSCRIPT_DERIVED_ITEMS_CACHE_FALLBACK_MAX_SESSIONS,
});

registerSessionTranscriptDerivedCacheClear((sessionId) => {
    transcriptDerivedItemsCacheBySessionId.delete(sessionId);
});

export function resolveTranscriptDerivedItemsCacheMaxSessions(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return TRANSCRIPT_DERIVED_ITEMS_CACHE_FALLBACK_MAX_SESSIONS;
    }
    return Math.max(1, Math.min(64, Math.trunc(value)));
}

export function readTranscriptDerivedItemsCacheEntry(
    sessionId: string,
    maxSessions: number,
): TranscriptDerivedItemsCacheEntry {
    transcriptDerivedItemsCacheBySessionId.setMaxEntries(maxSessions);
    const existing = transcriptDerivedItemsCacheBySessionId.get(sessionId);
    if (existing) return existing;
    const entry: TranscriptDerivedItemsCacheEntry = {
        linearItemsCache: null,
        turnsCache: null,
    };
    transcriptDerivedItemsCacheBySessionId.set(sessionId, entry);
    return entry;
}

export function writeTranscriptDerivedItemsCacheEntry(
    sessionId: string,
    maxSessions: number,
    patch: Partial<TranscriptDerivedItemsCacheEntry>,
): void {
    transcriptDerivedItemsCacheBySessionId.setMaxEntries(maxSessions);
    const existing = transcriptDerivedItemsCacheBySessionId.get(sessionId) ?? {
        linearItemsCache: null,
        turnsCache: null,
    };
    transcriptDerivedItemsCacheBySessionId.set(sessionId, {
        ...existing,
        ...patch,
    });
}

/**
 * Clears recomputable transcript list/turn view-model caches (never touches store
 * messages, drafts, or scroll state). Optionally preserves entries for currently
 * visible sessions so routine background/foreground cycles stay instant.
 */
export function clearTranscriptDerivedItemsCache(options?: Readonly<{
    keepSessionIds?: ReadonlySet<string>;
}>): number {
    const beforeSize = transcriptDerivedItemsCacheBySessionId.size;
    if (beforeSize === 0) return 0;

    const keepSessionIds = options?.keepSessionIds;
    if (!keepSessionIds || keepSessionIds.size === 0) {
        transcriptDerivedItemsCacheBySessionId.clear();
        return beforeSize;
    }

    const keptEntries: Array<readonly [string, TranscriptDerivedItemsCacheEntry]> = [];
    for (const sessionId of keepSessionIds) {
        const entry = transcriptDerivedItemsCacheBySessionId.get(sessionId);
        if (entry) keptEntries.push([sessionId, entry]);
    }
    transcriptDerivedItemsCacheBySessionId.clear();
    for (const [sessionId, entry] of keptEntries) {
        transcriptDerivedItemsCacheBySessionId.set(sessionId, entry);
    }
    return Math.max(0, beforeSize - keptEntries.length);
}
