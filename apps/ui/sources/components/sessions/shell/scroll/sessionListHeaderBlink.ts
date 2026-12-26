import * as React from 'react';

import type { SessionListViewItem } from '@/sync/domains/session/listing/sessionListViewData';

type SessionListHeaderIdentity = Pick<Extract<SessionListViewItem, { type: 'header' }>, 'groupKey' | 'projectSection'>;

const FLASH_COUNT = 3;
const FLASH_PHASE_MS = 120;

export type SessionListHeaderBlink = Readonly<{
    subscribe: (listener: () => void) => () => void;
    isInverted: (header: SessionListHeaderIdentity) => boolean;
}>;

/** A project has one header per activity section, so the section is part of which header this is. */
function headerBlinkKey(header: SessionListHeaderIdentity): string {
    return `${header.groupKey ?? ''}:${header.projectSection ?? ''}`;
}

/**
 * Flashes one list header to draw the eye to it. Lives outside React state so that only the headers
 * reading it render, and so a header that mounts mid-flash (scrolled into view) joins in.
 */
export function createSessionListHeaderBlink(): SessionListHeaderBlink & Readonly<{
    /** `steady` holds one highlight for the same duration instead, for people who asked for less motion. */
    start: (header: SessionListHeaderIdentity, options: Readonly<{ steady: boolean }>) => void;
    stop: () => void;
}> {
    const listeners = new Set<() => void>();
    let invertedKey: string | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const publish = (next: string | null) => {
        if (invertedKey === next) return;
        invertedKey = next;
        for (const listener of [...listeners]) listener();
    };

    const stop = () => {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        publish(null);
    };

    return {
        subscribe: (listener) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        isInverted: (header) => invertedKey === headerBlinkKey(header),
        start: (header, { steady }) => {
            stop();
            const key = headerBlinkKey(header);
            const phaseCount = steady ? 1 : FLASH_COUNT * 2 - 1;
            const phaseMs = steady ? FLASH_PHASE_MS * (FLASH_COUNT * 2 - 1) : FLASH_PHASE_MS;
            const showPhase = (phase: number) => {
                publish(phase % 2 === 0 ? key : null);
                timer = phase < phaseCount ? setTimeout(() => showPhase(phase + 1), phaseMs) : null;
            };
            showPhase(0);
        },
        stop,
    };
}

const subscribeNever = () => () => {};

export function useSessionListHeaderInverted(
    blink: SessionListHeaderBlink | undefined,
    header: SessionListHeaderIdentity,
): boolean {
    const readSnapshot = () => blink?.isInverted(header) ?? false;
    return React.useSyncExternalStore(blink?.subscribe ?? subscribeNever, readSnapshot, readSnapshot);
}
