import * as React from 'react';
import { Platform } from 'react-native';

import type {
    VirtualizedListProps,
    VirtualizedListRef,
} from '@/components/ui/lists/virtualized/virtualizedListTypes';
import { measureRowsInContent, type ScrollItemLayoutHandler } from '@/components/ui/scroll/useScrollRectIntoView';

/** A cell reports its node and the block (one virtual row) it stands in; the returned `onLayout` follows its geometry. */
export type SelectionListRegisterBlockCellLayout = (
    optionId: string,
    cell: React.RefObject<unknown>,
    block: React.RefObject<unknown>,
) => ScrollItemLayoutHandler;
type BlockCell = Readonly<{ cell: React.RefObject<unknown>; block: React.RefObject<unknown> }>;

type ViewportSize = Readonly<{ width: number; height: number }>;

/**
 * Keeps the focused virtual row visible when focus moves to another row or the viewport changes size.
 * Keyboard and layout changes can shrink the recycler without changing the focused option, so the
 * viewport is a reveal trigger too. A live data update that only moves rows (a machine changes state
 * and re-sorts) is not: the reader stays where they are instead of jumping back to the focused row.
 */
export function useSelectionListVirtualizedFocusReveal(args: Readonly<{
    listRef: React.RefObject<VirtualizedListRef | null>;
    focusedItemIndex: number;
    /** The focused row's identity; a reveal follows a change of identity, not of index. */
    focusedKey: string | null;
    /**
     * The focused card's DOM id when its virtual row is a column block. A block can be taller than
     * the viewport, so centring the block would not show the card: a mounted card is revealed itself.
     */
    focusedCellDomId?: string | null;
    onWebCellRevealed?: (cell: HTMLElement) => void;
    /** A data projection change alone must not start another focus reveal. */
    cellLayoutItems?: readonly unknown[];
    reducedMotion: boolean;
}>): Readonly<{
    onViewportLayout: NonNullable<VirtualizedListProps<unknown>['onLayout']>;
    registerCellLayout: SelectionListRegisterBlockCellLayout | null;
}> {
    const focusedItemIndexRef = React.useRef(args.focusedItemIndex);
    focusedItemIndexRef.current = args.focusedItemIndex;
    const focusedCellDomIdRef = React.useRef(args.focusedCellDomId ?? null);
    focusedCellDomIdRef.current = args.focusedCellDomId ?? null;
    const focusedKeyRef = React.useRef(args.focusedKey);
    focusedKeyRef.current = args.focusedKey;
    const cellLayoutsRef = React.useRef({ items: args.cellLayoutItems, cells: new Map<string, BlockCell>() });
    if (cellLayoutsRef.current.items !== args.cellLayoutItems) {
        const cells = cellLayoutsRef.current.cells;
        for (const [optionId, { cell }] of cells) {
            if (cell.current === null) cells.delete(optionId);
        }
        cellLayoutsRef.current = { items: args.cellLayoutItems, cells };
    }
    const revealedCellLayoutsRef = React.useRef(cellLayoutsRef.current);
    const revealedCellRef = React.useRef<Readonly<{ key: string | null; y: number }> | null>(null);
    // Only a move from one row to another travels. The row a list opens on, and a row kept in sight while the viewport
    // changes size, are placed: an animated reveal there holds the rows off their places until it ends.
    const revealFocusedItem = React.useCallback((motion: 'travel' | 'place', onlyIfMoved = false, blocksRedrawn = false) => {
        const animated = motion === 'travel' && !args.reducedMotion;
        const index = focusedItemIndexRef.current;
        if (index < 0) return;
        const revealMountedCell = () => {
            const cell = Platform.OS === 'web' && focusedCellDomIdRef.current !== null
                ? document.getElementById(focusedCellDomIdRef.current)
                : null;
            if (cell === null) return false;
            cell.scrollIntoView({ block: 'nearest' });
            args.onWebCellRevealed?.(cell);
            return true;
        };
        // A list that just moved its rows into blocks still shows the card at its old place.
        if (!blocksRedrawn && revealMountedCell()) return;
        const ref = args.listRef.current;
        if (!ref || typeof ref.scrollToIndex !== 'function') return;
        if (Platform.OS === 'web' && focusedCellDomIdRef.current !== null) {
            // The block brings its cards: once the list stands on it, the card itself is revealed.
            const key = focusedKeyRef.current;
            void Promise.resolve(ref.scrollToIndex({ index, viewPosition: 0, animated })).then(() => {
                if (focusedKeyRef.current === key) revealMountedCell();
            });
            return;
        }
        if (Platform.OS !== 'web' && focusedCellDomIdRef.current !== null) {
            // Legend subtracts viewOffset from the row's position. A negative offset reaches
            // the actual cell within a tall block; before layout, the block top mounts its cells.
            const key = focusedKeyRef.current;
            const revealCellAt = (y: number) => {
                revealedCellRef.current = { key, y };
                ref.scrollToIndex({ index, viewPosition: 0, viewOffset: 0 - y, animated });
            };
            const focused = cellLayoutsRef.current.cells.get(key ?? '');
            if (!focused?.cell.current || !focused.block.current) {
                revealCellAt(0);
                return;
            }
            measureRowsInContent([focused.cell.current], focused.block.current, ([rect]) => {
                if (focusedKeyRef.current !== key || focusedItemIndexRef.current !== index) return;
                const y = rect?.y ?? 0;
                if (onlyIfMoved && revealedCellRef.current?.key === key && revealedCellRef.current.y === y) return;
                revealCellAt(y);
            });
            return;
        }
        ref.scrollToIndex({
            index,
            viewPosition: 0.5,
            animated,
        });
    }, [args.listRef, args.onWebCellRevealed, args.reducedMotion]);

    const registerCellLayout = React.useCallback<SelectionListRegisterBlockCellLayout>((optionId, cell, block) => () => {
        // Read at layout time: a registration per data change would redraw every recycled cell.
        const cellLayouts = cellLayoutsRef.current;
        cellLayouts.cells.set(optionId, { cell, block });
        // The focused cell, or one that can push it within their block, laid out after the focus reveal: finish that
        // reveal at the measured place, while data-only reorders retain the reader's current scroll position.
        if (cellLayouts.cells.get(focusedKeyRef.current ?? '')?.block === block
            && cellLayouts === revealedCellLayoutsRef.current) {
            revealFocusedItem('travel', true);
        }
    }, [revealFocusedItem]);

    const revealedRef = React.useRef<Readonly<{ key: string; inBlock: boolean }> | null>(null);
    const focusedInBlock = (args.focusedCellDomId ?? null) !== null;
    React.useEffect(() => {
        if (args.focusedKey === null || args.focusedItemIndex < 0) {
            // Nothing focused here (or the row is not in this list): the next focus reveals.
            revealedRef.current = null;
            return;
        }
        const revealed = revealedRef.current;
        // A list draws one column until it knows its width: the row that moves into a column block then stands elsewhere.
        if (revealed?.key === args.focusedKey && revealed.inBlock === focusedInBlock) return;
        const redrawn = revealed?.key === args.focusedKey;
        revealedRef.current = { key: args.focusedKey, inBlock: focusedInBlock };
        revealedCellLayoutsRef.current = cellLayoutsRef.current;
        revealFocusedItem(revealed === null || redrawn ? 'place' : 'travel', false, redrawn);
    }, [args.focusedKey, args.focusedItemIndex, focusedInBlock, revealFocusedItem]);

    const previousViewportSizeRef = React.useRef<ViewportSize | null>(null);
    const onViewportLayout = React.useCallback<NonNullable<VirtualizedListProps<unknown>['onLayout']>>(
        (event) => {
            const { width, height } = event.nativeEvent.layout;
            const previous = previousViewportSizeRef.current;
            previousViewportSizeRef.current = { width, height };
            if (previous === null) return;
            if (previous.width === width && previous.height === height) return;
            revealedCellLayoutsRef.current = cellLayoutsRef.current;
            revealFocusedItem('place');
        },
        [revealFocusedItem],
    );

    return { onViewportLayout, registerCellLayout: Platform.OS === 'web' ? null : registerCellLayout };
}
