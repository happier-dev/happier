import { createElement, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react';
import type { XlsxPluginGeometry } from '@betteroffice/xlsx-react';

type Cell = Readonly<{ row: number; col: number }>;
type Range = Readonly<{ top: number; bottom: number; left: number; right: number }>;
type Selected = Readonly<{ sheetId: string; range: Range }>;

/** This close to the sheet's edge, pulling a corner scrolls on. */
const EDGE = 28;
/** One row or column per step, slow enough to stop at the wanted cell. */
const EDGE_STEP_MS = 90;

/**
 * The two corners of the selected cells, to pull the selection wider or narrower with a finger or the mouse.
 * Dragging anywhere else on the sheet keeps scrolling.
 */
export function createXlsxCorners(options: Readonly<{
    /** The sheet's visible cells, in client coordinates. */
    frame: () => DOMRect | undefined;
    cellAt: (x: number, y: number) => Cell | null;
    /** Selects from the pulled corner to the one that stays, and brings the pulled corner into view. */
    select: (sheetId: string, pulled: Cell, still: Cell) => Promise<void>;
    onPulling: (pulling: boolean) => void;
}>) {
    let selected: Selected | null = null;
    let stop: (() => void) | undefined;
    const listeners = new Set<() => void>();
    const subscribe = (listener: () => void) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
    };

    function pull(event: ReactPointerEvent, still: Cell, from: Cell, sheetId: string) {
        if (event.button !== 0 || stop) return;
        event.preventDefault();
        event.stopPropagation();
        const { pointerId } = event;
        const pulling = new AbortController();
        let x = event.clientX, y = event.clientY, moved = false, following = false, last = from;

        // The next cell under the pointer; past an edge, the next one beyond the last.
        const target = (): Readonly<{ cell: Cell; edge: boolean }> | null => {
            const box = options.frame();
            if (!box) return null;
            const down = y > box.bottom - EDGE ? 1 : y < box.top ? -1 : 0;
            const across = x > box.right - EDGE / 2 ? 1 : x < box.left ? -1 : 0;
            const under = options.cellAt(Math.min(box.right - 2, Math.max(box.left + 2, x)), Math.min(box.bottom - 2, Math.max(box.top + 2, y))) ?? last;
            return { edge: down !== 0 || across !== 0,
                cell: { row: Math.max(0, down ? last.row + down : under.row), col: Math.max(0, across ? last.col + across : under.col) } };
        };
        const follow = async () => {
            if (following) return;
            following = true;
            try {
                while (!pulling.signal.aborted) {
                    const next = target();
                    if (!next || (next.cell.row === last.row && next.cell.col === last.col)) break;
                    last = next.cell;
                    await options.select(sheetId, last, still);
                    if (next.edge) await new Promise(done => setTimeout(done, EDGE_STEP_MS));
                }
            } catch {
                // The sheet ends here, or the file was read again: the selection stays as it is.
            } finally {
                following = false;
            }
        };
        const end = () => {
            pulling.abort();
            stop = undefined;
            options.onPulling(false);
        };
        stop = end;
        const on = (type: 'pointermove' | 'pointerup' | 'pointercancel', act: (event: PointerEvent) => void) =>
            window.addEventListener(type, moving => { if (moving.pointerId === pointerId) act(moving); }, { signal: pulling.signal });
        on('pointermove', moving => {
            x = moving.clientX;
            y = moving.clientY;
            if (!moved && Math.hypot(x - event.clientX, y - event.clientY) < 4) return;
            if (!moved) options.onPulling(true);
            moved = true;
            void follow();
        });
        on('pointerup', () => {
            // A tap on a corner is a tap on the cell under it.
            const cell = moved ? null : options.cellAt(x, y);
            end();
            if (cell) void options.select(sheetId, cell, cell).catch(() => {});
        });
        on('pointercancel', end);
    }

    function Corners({ geometry }: { geometry: XlsxPluginGeometry }) {
        const shown = useSyncExternalStore(subscribe, () => selected);
        if (!shown || shown.sheetId !== geometry.layout.sheetId) return null;
        const { sheetId, range: { top, bottom, left, right } } = shown;
        const first = { row: top, col: left }, last = { row: bottom, col: right };
        return ([['start', first, last], ['end', last, first]] as const).map(([side, corner, still]) => {
            const rect = geometry.getCellRect({ sheetId, ...corner });
            if (!rect) return null;
            return createElement('div', {
                key: side, className: 'office-xlsx-corner', 'data-corner': side, 'aria-hidden': true,
                style: { left: side === 'start' ? rect.x : rect.x + rect.width, top: side === 'start' ? rect.y : rect.y + rect.height },
                onPointerDown: (event: ReactPointerEvent) => pull(event, still, corner, sheetId),
            });
        });
    }

    return {
        Corners,
        show(next: Selected | null) {
            if (JSON.stringify(next) === JSON.stringify(selected)) return;
            selected = next;
            for (const listener of listeners) listener();
        },
        dispose() {
            stop?.();
            listeners.clear();
        },
    };
}
