import * as React from 'react';

import { TRANSCRIPT_JUMP_HIGHLIGHT_DURATION_MS } from '@/components/sessions/transcript/navigation/transcriptJumpHighlightStore';
import type { SessionListViewItem } from '@/sync/domains/session/listing/sessionListViewData';

type SessionListHeaderIdentity = Pick<Extract<SessionListViewItem, { type: 'header' }>, 'groupKey' | 'projectSection'>;

export type SessionListHeaderHighlight = Readonly<{
    subscribe: (listener: () => void) => () => void;
    /** Changes with every arrival, so going to the same header again restarts its highlight. */
    readToken: (header: SessionListHeaderIdentity) => number | null;
}>;

/** A project has one header per activity section, so the section is part of which header this is. */
function headerHighlightKey(header: SessionListHeaderIdentity): string {
    return `${header.groupKey ?? ''}:${header.projectSection ?? ''}`;
}

/**
 * Which list header the reader was just taken to. Lives outside React state so that only that header
 * renders, and so a header that mounts while scrolling into view still shows it.
 */
export function createSessionListHeaderHighlight(): SessionListHeaderHighlight & Readonly<{
    show: (header: SessionListHeaderIdentity) => void;
    clear: () => void;
}> {
    const listeners = new Set<() => void>();
    let active: Readonly<{ key: string; token: number }> | null = null;
    let nextToken = 1;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const publish = (next: typeof active) => {
        clearTimeout(timer);
        if (active === next) return;
        active = next;
        for (const listener of [...listeners]) listener();
    };
    const clear = () => publish(null);

    return {
        subscribe: (listener) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        readToken: (header) => (active?.key === headerHighlightKey(header) ? active.token : null),
        show: (header) => {
            publish({ key: headerHighlightKey(header), token: nextToken });
            nextToken += 1;
            timer = setTimeout(clear, TRANSCRIPT_JUMP_HIGHLIGHT_DURATION_MS);
        },
        clear,
    };
}

const subscribeNever = () => () => {};

export function useSessionListHeaderHighlightToken(
    highlight: SessionListHeaderHighlight | undefined,
    header: SessionListHeaderIdentity,
): number | null {
    const readSnapshot = () => highlight?.readToken(header) ?? null;
    return React.useSyncExternalStore(highlight?.subscribe ?? subscribeNever, readSnapshot, readSnapshot);
}
