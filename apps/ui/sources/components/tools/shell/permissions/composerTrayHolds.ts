import * as React from 'react';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

// Which waiting permissions and approvals a presented composer tray holds, by Session and request id. The tray
// (AgentInputPermissionRequests) publishes its own final list; a transcript row only reads it, never re-derives it.
// No store or runtime can answer this, because the hold rests on render-local state:
// - which host mounts an AgentInput for the Session and feeds it that Session's requests (the session screen and the
//   Inbox pane do; a transcript-only host, a tool page or another Session's composer do not);
// - whether that host is presented in the current layout (useLayoutPresentationActive);
// - AgentInput's own tray rows: its mount condition and the confidential approvals it keeps in local state.
// The Session store, the prompt-surface setting and pendingNavigation hold none of these.
const held = new Map<string, number>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};
const keyOf = (sessionId: string, requestId: string) => JSON.stringify([sessionId, requestId]);

/** The composer tray holds these requests while it is presented. */
export function useHoldInComposerTray(sessionId: string, requestIds: readonly string[]): void {
    const presented = useLayoutPresentationActive();
    const idsKey = JSON.stringify(requestIds);
    React.useEffect(() => {
        const keys = (JSON.parse(idsKey) as string[]).map(id => keyOf(sessionId, id));
        if (!presented || keys.length === 0) return;
        for (const key of keys) held.set(key, (held.get(key) ?? 0) + 1);
        for (const listener of listeners) listener();
        return () => {
            for (const key of keys) {
                const count = (held.get(key) ?? 1) - 1;
                if (count > 0) held.set(key, count); else held.delete(key);
            }
            for (const listener of listeners) listener();
        };
    }, [idsKey, presented, sessionId]);
}

/** True while a presented composer tray holds this exact request. */
export function useComposerTrayHolds(sessionId: string | null | undefined, requestId: string | null | undefined): boolean {
    const read = React.useCallback(() => Boolean(sessionId && requestId && held.has(keyOf(sessionId, requestId))), [sessionId, requestId]);
    return React.useSyncExternalStore(subscribe, read, read);
}
