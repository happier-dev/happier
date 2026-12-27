import * as React from 'react';

import { TRANSCRIPT_JUMP_HIGHLIGHT_DURATION_MS } from '@/components/sessions/transcript/navigation/transcriptJumpHighlightStore';

export type SessionListHeaderHighlight = Readonly<{
    subscribe: (listener: () => void) => () => void;
    /** Changes with every arrival, so going to the same heading again restarts its highlight. */
    readToken: (groupKey: string | undefined) => number | null;
    show: (groupKey: string) => void;
    /** The heading may mount only when the scroll reaches it, so its time starts once it is drawn. */
    markPainted: (token: number) => void;
}>;

/** Which project heading the reader was just taken to: outside React state, so only that heading renders. */
export function createSessionListHeaderHighlight(): SessionListHeaderHighlight {
    const listeners = new Set<() => void>();
    let active: Readonly<{ groupKey: string; token: number }> | null = null;
    let nextToken = 1;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const publish = (next: typeof active) => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        active = next;
        for (const listener of [...listeners]) listener();
    };

    return {
        subscribe: (listener) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        readToken: (groupKey) => (active !== null && active.groupKey === groupKey ? active.token : null),
        show: (groupKey) => {
            publish({ groupKey, token: nextToken });
            nextToken += 1;
        },
        markPainted: (token) => {
            if (active?.token !== token || timer !== null) return;
            timer = setTimeout(() => publish(null), TRANSCRIPT_JUMP_HIGHLIGHT_DURATION_MS);
        },
    };
}

const subscribeNever = () => () => {};

export function useSessionListHeaderHighlightToken(
    highlight: SessionListHeaderHighlight | undefined,
    groupKey: string | undefined,
): number | null {
    const readSnapshot = () => highlight?.readToken(groupKey) ?? null;
    return React.useSyncExternalStore(highlight?.subscribe ?? subscribeNever, readSnapshot, readSnapshot);
}
