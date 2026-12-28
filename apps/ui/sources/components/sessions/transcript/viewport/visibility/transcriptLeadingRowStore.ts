import * as React from 'react';

import type { TranscriptRendererVisibleSourceIndexRange } from '@/components/sessions/transcript/viewport/shell/renderer/types';

import { toTranscriptVisibilityPosition } from './deriveCurrentTranscriptAnchor';

type TranscriptLeadingRow = Readonly<{ position: number; newestFirst: boolean }>;

/**
 * The first row of the renderer's visible window (`readVisibleSourceIndexRange`), published from the transcript's
 * one visibility publication point (`observeTranscriptNavigationVisibilityForSession`) while something reads it.
 * Consumers ask one question of it, "is this row above the viewport?", and re-render only when that answer changes.
 * Its one consumer is the pinned plan-step title, which shows while the active step's own header is scrolled away.
 */
export type TranscriptLeadingRowStore = Readonly<{
    get: () => TranscriptLeadingRow | null;
    set: (row: TranscriptLeadingRow | null) => void;
    subscribe: (listener: () => void) => () => void;
    hasSubscribers: () => boolean;
}>;

export function createTranscriptLeadingRowStore(): TranscriptLeadingRowStore {
    let leading: TranscriptLeadingRow | null = null;
    const listeners = new Set<() => void>();
    return {
        get: () => leading,
        set(next) {
            if (next?.position === leading?.position && next?.newestFirst === leading?.newestFirst) return;
            leading = next;
            for (const listener of listeners) listener();
        },
        subscribe(listener) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        hasSubscribers: () => listeners.size > 0,
    };
}

const storesBySessionId = new Map<string, TranscriptLeadingRowStore>();

export function getTranscriptLeadingRowStore(sessionId: string): TranscriptLeadingRowStore {
    let store = storesBySessionId.get(sessionId);
    if (!store) {
        store = createTranscriptLeadingRowStore();
        storesBySessionId.set(sessionId, store);
    }
    return store;
}

export function clearTranscriptLeadingRowStore(sessionId: string): void {
    storesBySessionId.get(sessionId)?.set(null);
    storesBySessionId.delete(sessionId);
}

/** Publishes the leading visible row; an unmeasured renderer leaves the last answer in place. */
export function publishTranscriptLeadingRow(params: Readonly<{
    store: TranscriptLeadingRowStore;
    readVisibleSourceRange: () => TranscriptRendererVisibleSourceIndexRange | null | undefined;
}>): void {
    if (!params.store.hasSubscribers()) return;
    let range: TranscriptRendererVisibleSourceIndexRange | null | undefined = null;
    try {
        range = params.readVisibleSourceRange();
    } catch {
        return;
    }
    if (!range || !Number.isFinite(range.startIndex) || !Number.isFinite(range.endIndex)) return;
    const newestFirst = range.newestFirst === true;
    const start = toTranscriptVisibilityPosition(Math.max(0, Math.trunc(range.startIndex)), newestFirst);
    const end = toTranscriptVisibilityPosition(Math.max(0, Math.trunc(range.endIndex)), newestFirst);
    params.store.set({ position: Math.min(start, end), newestFirst });
}

/** The visibility rule: a row is above the viewport when it comes before the leading visible row. */
export function isTranscriptRowAboveViewport(rowSourceIndex: number | null, leading: TranscriptLeadingRow | null): boolean {
    return rowSourceIndex !== null && leading !== null
        && toTranscriptVisibilityPosition(rowSourceIndex, leading.newestFirst) < leading.position;
}

const noopSubscribe = () => () => {};

/** Whether the row at `rowSourceIndex` has scrolled above the viewport; subscribes only while `rowSourceIndex` is set. */
export function useTranscriptRowAboveViewport(sessionId: string, rowSourceIndex: number | null): boolean {
    const store = getTranscriptLeadingRowStore(sessionId);
    const read = React.useCallback(
        () => isTranscriptRowAboveViewport(rowSourceIndex, store.get()),
        [rowSourceIndex, store],
    );
    return React.useSyncExternalStore(rowSourceIndex === null ? noopSubscribe : store.subscribe, read, read);
}
