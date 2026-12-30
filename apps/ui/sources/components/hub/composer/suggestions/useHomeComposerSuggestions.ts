import * as React from 'react';

import { allSignals, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { startOfNextLocalDayMs } from '@/utils/time/localDay';
import { readHostActivelyViewed, subscribeToHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';

import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useAutomationsSupport } from '@/hooks/server/useAutomationsSupport';
import { readSessionListRowsForServerId, resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { useStorage } from '@/sync/domains/state/storage';
import type { StorageState } from '@/sync/store/types';

import {
    deriveHomeComposerSuggestions,
    type HomeComposerSuggestion,
    type HomeComposerSuggestionSession,
} from './homeComposerSuggestions';

const HOST_VIEWED = { get: readHostActivelyViewed, subscribe: subscribeToHostActivelyViewed };
const NO_SUGGESTIONS: readonly HomeComposerSuggestion[] = Object.freeze([]);

function suggestionSignature(suggestions: readonly HomeComposerSuggestion[]): string {
    return suggestions.map((suggestion) => suggestion.source !== 'sessionHistory' ? suggestion.id : [
        suggestion.id,
        suggestion.sessionCount,
        suggestion.since.kind,
        new Date(suggestion.since.atMs).toDateString(),
    ].join('\u0000')).join('\u0001');
}

/**
 * Home's composer suggestions from the session list owner (the focused Home's list rows, the
 * same rows the sidebar renders). Derived when their relevant fields or the day change, and the previous array is
 * kept while nothing a card shows changed, so session activity (which rewrites rows constantly)
 * does not re-render the cards.
 */
export function useHomeComposerSuggestions(): readonly HomeComposerSuggestion[] {
    const activeServerId = useActiveServerSnapshot().serverId ?? null;
    const automationsEnabled = useAutomationsSupport().enabled;
    const layout = useLayoutPresentationSignal();
    const viewed = React.useMemo(() => allSignals(layout, HOST_VIEWED), [layout]);
    const nowMs = useSessionListRuntimeDeadlineNowMs(startOfNextLocalDayMs, viewed);
    const selector = React.useMemo(() => {
        let previousRows: ReturnType<typeof readSessionListRowsForServerId> | undefined;
        let previousDeltaRevision: number | null = null;
        let readRows = false;
        let previous: readonly HomeComposerSuggestion[] = NO_SUGGESTIONS;
        let previousSignature = '';
        return (state: StorageState): readonly HomeComposerSuggestion[] => {
            if (!state.isDataReady) return NO_SUGGESTIONS;
            const rows = readSessionListRowsForServerId(state.sessionListRowsByServerId, activeServerId);
            const delta = state.sessionListRenderableDelta;
            if (readRows && rows === previousRows) {
                previousDeltaRevision = delta.revision;
                return previous;
            }
            const incremental = readRows
                && previousDeltaRevision !== null
                && delta.revision === previousDeltaRevision + 1;
            const prev = previousRows;
            readRows = true;
            previousRows = rows;
            previousDeltaRevision = delta.revision;
            if (incremental) {
                let structuralChange = false;
                for (const id of delta.removedSessionIds) {
                    if (prev?.[id] !== undefined && rows?.[id] === undefined) {
                        structuralChange = true;
                        break;
                    }
                }
                if (!structuralChange) {
                    for (const id of delta.changedSessionIds) {
                        const before = prev?.[id];
                        const after = rows?.[id];
                        if (before === after) continue;
                        if (!before || !after || before.createdAt !== after.createdAt || before.metadata !== after.metadata) {
                            structuralChange = true;
                            break;
                        }
                    }
                }
                if (!structuralChange) return previous;
            }
            const sessions: HomeComposerSuggestionSession[] = Object.values(rows ?? {}).map((row) => ({
                id: row.id,
                serverId: activeServerId ?? undefined,
                createdAt: row.createdAt,
                metadata: row.metadata,
            }));
            // `nowMs` moves only at midnight; Sessions created since then are later than it, not in the future.
            const next = deriveHomeComposerSuggestions({ sessions, nowMs: Math.max(nowMs, Date.now()), automationsEnabled });
            const signature = suggestionSignature(next);
            if (signature !== previousSignature) {
                previousSignature = signature;
                previous = next.length === 0 ? NO_SUGGESTIONS : next;
            }
            return previous;
        };
    }, [activeServerId, automationsEnabled, nowMs]);
    const subscriptionScope = React.useMemo(
        () => ({ isDataReady: true as const, sessionListRowsByServerId: resolveSessionListHomeSubscriptionKeys(activeServerId) }),
        [activeServerId],
    );
    return useStorage(selector, subscriptionScope);
}
