/** @vitest-environment jsdom */
import * as React from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));

const { useSelectionListVirtualizedFocusReveal } = await import('../useSelectionListVirtualizedFocusReveal');

function Harness(props: Readonly<{
    scrollToIndex: (params: unknown) => void;
    focusedKey: string;
    focusedCellDomId: string | null;
    reducedMotion?: boolean;
    onLayout?: (layout: (event: never) => void) => void;
}>) {
    const listRef = React.useRef({ scrollToIndex: props.scrollToIndex } as never);
    const { onViewportLayout } = useSelectionListVirtualizedFocusReveal({
        listRef,
        focusedItemIndex: 1,
        focusedKey: props.focusedKey,
        focusedCellDomId: props.focusedCellDomId,
        reducedMotion: props.reducedMotion ?? true,
    });
    props.onLayout?.(onViewportLayout as never);
    return null;
}

afterEach(() => {
    document.body.innerHTML = '';
});

describe('useSelectionListVirtualizedFocusReveal — a card inside a column block', () => {
    it('reveals the mounted card itself, because a block can be taller than the viewport', async () => {
        const card = document.createElement('div');
        card.id = 'card-7';
        card.scrollIntoView = vi.fn();
        document.body.append(card);
        const scrollToIndex = vi.fn();

        await act(async () => {
            create(<Harness scrollToIndex={scrollToIndex} focusedKey="m-7" focusedCellDomId="card-7" />);
        });

        expect(card.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
        expect(scrollToIndex).not.toHaveBeenCalled();
    });

    it('scrolls to the block when the card is not mounted yet', async () => {
        const scrollToIndex = vi.fn();

        await act(async () => {
            create(<Harness scrollToIndex={scrollToIndex} focusedKey="m-70" focusedCellDomId="card-70" />);
        });

        expect(scrollToIndex).toHaveBeenCalledWith({ index: 1, viewPosition: 0.5, animated: false });
    });
});

describe('useSelectionListVirtualizedFocusReveal — what moves and what is only placed', () => {
    it('places the row a list opens on and keeps it placed as the list finds its size; only a move to another row travels', async () => {
        const scrollToIndex = vi.fn();
        let layout: (event: never) => void = () => undefined;
        const at = (focusedKey: string) => <Harness scrollToIndex={scrollToIndex} focusedKey={focusedKey}
            focusedCellDomId={null} reducedMotion={false} onLayout={(next) => { layout = next; }} />;
        const size = (height: number) => layout({ nativeEvent: { layout: { width: 560, height } } } as never);
        let root!: ReturnType<typeof create>;
        await act(async () => { root = create(at('m-1')); });
        // A picker opens on its first row while its height still follows its content.
        await act(async () => { size(110); size(180); });
        expect(scrollToIndex.mock.calls.map(([call]) => (call as { animated: boolean }).animated)).toEqual([false, false]);

        await act(async () => { root.update(at('m-2')); });
        expect(scrollToIndex).toHaveBeenLastCalledWith({ index: 1, viewPosition: 0.5, animated: true });
    });
});
