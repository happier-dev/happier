import * as React from 'react';
import type { View } from 'react-native';

import { useResolvedUiTextScale } from '@/components/ui/text/resolvedUiTextScale';
import { retainIfEqual } from '@/sync/domains/state/structuralSharing';
import { useWindowWidth } from '@/utils/platform/useWindowWidth';

/**
 * A phone bar with names on (owner 12-29): every name is whole, so a tab is as wide as its name, and names that
 * outgrow the bar slide in its track. The layout engine decides what fits; this module only reads the result, before
 * the first paint, to say where the track ends, whether the first tab still stands beside it, and what is cut.
 */

/** A name's own fade: long enough that a letter thins out at the edge instead of being sliced. */
export const NAMED_TRACK_FADE_PX = 12;
/** Widths are read as whole pixels, one rounding per tab. */
const ROUNDING_PX = 4;

export type NamedTabBox = Readonly<{ id: string; x: number; width: number }>;

export type NamedTabFit = Readonly<{
    /** The names outgrow the bar, so its track slides. */
    overflows: boolean;
    /** The first tab stands beside the track. With large text it slides along when the widest name needs its room. */
    leadFixed: boolean;
    trackWidth: number | null;
    /** The track's tabs, in order. */
    boxes: readonly NamedTabBox[];
}>;

/** The bar's measured row: its room (null while everything fits), what More takes, and each tab's own width. */
export type NamedTabMeasure = Readonly<{ room: number | null; trailing: number; tabs: readonly Readonly<{ id: string; width: number }>[] }>;

const UNMEASURED: NamedTabFit = { overflows: false, leadFixed: true, trackWidth: null, boxes: [] };

function boxesOf(tabs: NamedTabMeasure['tabs']): readonly NamedTabBox[] {
    let x = 0;
    return tabs.map(({ id, width }) => {
        const box = { id, x, width };
        x += width;
        return box;
    });
}

const extent = (boxes: readonly NamedTabBox[]) => boxes.reduce((sum, box) => sum + box.width, 0);

/** Whether a track edge at `x` cuts a tab so that it reads as cut: it shows `peek` of it at least, and hides as much. */
function cutsATab(boxes: readonly NamedTabBox[], x: number, peek: number): boolean {
    return boxes.some((box) => x - box.x >= peek && box.x + box.width - x >= peek);
}

/**
 * A track that ended beside a tab's edge would look like the bar's end. So it takes the widest room that cuts a tab at
 * its start and at its end alike, wide enough for the open tab to stand clear of the fades. Large text can leave no such
 * room; then a tab is cut where the open one rests.
 */
export function resolveNamedTabFit(input: NamedTabMeasure & Readonly<{ activeId: string; peek: number }>): NamedTabFit {
    const { room, trailing, tabs, activeId, peek } = input;
    const lead = tabs[0]?.width ?? 0;
    const beside = boxesOf(tabs.slice(1));
    if (room === null || lead + extent(beside) + trailing <= room + ROUNDING_PX) return { ...UNMEASURED, boxes: beside };
    const atBothEnds = (boxes: readonly NamedTabBox[], width: number) => cutsATab(boxes, width, peek) && cutsATab(boxes, extent(boxes) - width, peek);
    const atRest = (boxes: readonly NamedTabBox[], width: number) => {
        const x = resolveNamedTrackRevealX({ boxes, activeId, offset: 0, viewport: width, peek }) ?? 0;
        return cutsATab(boxes, x, peek) || cutsATab(boxes, x + width, peek);
    };
    for (const readsAsCut of [atBothEnds, atRest]) {
        for (const leadFixed of [true, false]) {
            const boxes = leadFixed ? beside : boxesOf(tabs);
            const available = Math.floor(room - trailing - (leadFixed ? lead : 0));
            const needed = Math.max(...boxes.map((box) => box.width)) + NAMED_TRACK_FADE_PX * 2;
            for (let trackWidth = available; trackWidth >= needed; trackWidth -= 1) {
                if (readsAsCut(boxes, trackWidth)) return { overflows: true, leadFixed, trackWidth, boxes };
            }
        }
    }
    return { overflows: true, leadFixed: false, trackWidth: Math.floor(room - trailing), boxes: boxesOf(tabs) };
}

/** Where the track scrolls so the open tab is whole, clear of the fades, and its neighbours peek. Null: it already is. */
export function resolveNamedTrackRevealX(input: Readonly<{
    boxes: readonly NamedTabBox[]; activeId: string; offset: number; viewport: number; peek: number;
}>): number | null {
    const { boxes, offset, viewport, peek } = input;
    const index = boxes.findIndex((box) => box.id === input.activeId);
    const box = boxes[index];
    if (!box) return null;
    const end = box.x + box.width;
    const before = index > 0;
    const after = index < boxes.length - 1;
    const clear = NAMED_TRACK_FADE_PX;
    const cutBefore = box.x - (before ? clear : 0) < offset;
    if (!cutBefore && end + (after ? clear : 0) <= offset + viewport) return null;
    const target = box.width + clear * 2 >= viewport ? box.x - Math.max(0, (viewport - box.width) / 2)
        : cutBefore ? Math.max(box.x - (before ? peek : 0), end + clear - viewport)
            : Math.min(end + (after ? peek : 0) - viewport, box.x - clear);
    return Math.max(0, Math.min(target, extent(boxes) - viewport));
}

function widthOf(node: unknown): number {
    // React Native's hosts and the browser's elements both answer `offsetWidth` at once, which no portable type names.
    return (node as Partial<Pick<HTMLElement, 'offsetWidth'>> | null | undefined)?.offsetWidth ?? 0;
}

/** Reads the bar's own layout before it paints, and again whenever a part of it changes size. */
export function useNamedTabFit(input: Readonly<{
    enabled: boolean;
    ids: readonly string[];
    activeId: string;
    nodes: ReadonlyMap<string, unknown>;
    peek: number;
    onMeasure?: (measure: NamedTabMeasure) => void;
}>) {
    const { enabled, activeId, nodes, peek, onMeasure } = input;
    const ids = input.ids.join('\u0000');
    const roomKey = `${useWindowWidth()}:${useResolvedUiTextScale()}`;
    const trackRef = React.useRef<View | null>(null);
    const trailingRef = React.useRef<View | null>(null);
    const [state, setState] = React.useState<Readonly<{ roomKey: string; measure: NamedTabMeasure | null; fit: NamedTabFit }>>(
        () => ({ roomKey, measure: null, fit: UNMEASURED }));
    // A narrowed track measures only itself: a new window or text size lets it take its whole room again first.
    const trackWidth = state.roomKey === roomKey ? state.fit.trackWidth : null;
    const drawn = React.useRef({ state, trackWidth });
    drawn.current = { state, trackWidth };
    const measure = React.useCallback(() => {
        if (!enabled) return;
        const { state: current, trackWidth: narrowedTo } = drawn.current;
        const tabs = ids.split('\u0000').map((id) => ({ id, width: widthOf(nodes.get(id)) }));
        const viewport = widthOf(trackRef.current);
        if (viewport === 0 || tabs.some((tab) => tab.width === 0)) return;
        const trailing = widthOf(trailingRef.current);
        const all = tabs.reduce((sum, tab) => sum + tab.width, 0);
        const beside = current.fit.leadFixed ? tabs[0]!.width : 0;
        const whole = viewport + beside + trailing;
        let room = current.roomKey === roomKey ? current.measure?.room ?? null : null;
        if (narrowedTo === null ? all - beside > viewport + ROUNDING_PX : viewport < narrowedTo - 1) room = whole;
        else if (narrowedTo === null && room !== null) room = Math.max(room, whole);
        const next = { room, trailing, tabs };
        setState((previous) => retainIfEqual(previous, { roomKey, measure: next, fit: resolveNamedTabFit({ ...next, activeId, peek }) }));
    }, [activeId, enabled, ids, nodes, peek, roomKey]);
    // Everything else that moves a width (a late font, a changed name, the waiting pill) arrives as a layout event.
    React.useLayoutEffect(measure, [measure, state.fit.leadFixed]);
    const published = state.measure;
    React.useLayoutEffect(() => {
        if (enabled && published) onMeasure?.(published);
    }, [enabled, onMeasure, published]);
    return { fit: enabled ? state.fit : UNMEASURED, trackWidth: enabled ? trackWidth : null, trackRef, trailingRef, onLayout: measure };
}
