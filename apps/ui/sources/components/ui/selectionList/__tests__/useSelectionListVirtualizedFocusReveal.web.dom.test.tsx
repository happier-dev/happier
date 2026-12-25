/** @vitest-environment jsdom */
import * as React from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDeferred } from '@/dev/testkit/hooks/createDeferred';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));

const { useSelectionListVirtualizedFocusReveal } = await import('../useSelectionListVirtualizedFocusReveal');

function Harness(props: Readonly<{
    scrollToIndex: (params: unknown) => void | Promise<void>;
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

    it('scrolls to the block of a card that is not mounted yet, then reveals the card the block brought', async () => {
        const card = document.createElement('div');
        card.id = 'card-70';
        card.scrollIntoView = vi.fn();
        const arrival = createDeferred<void>();
        const scrollToIndex = vi.fn(() => arrival.promise);

        await act(async () => {
            create(<Harness scrollToIndex={scrollToIndex} focusedKey="m-70" focusedCellDomId="card-70" />);
        });

        // The block's top, not its middle: a list that opens on its first card opens at its start.
        expect(scrollToIndex).toHaveBeenCalledWith({ index: 1, viewPosition: 0, animated: false });
        await act(async () => { document.body.append(card); arrival.resolve(); });
        expect(card.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
        expect(scrollToIndex).toHaveBeenCalledOnce();
    });

    it('places the row again when the list, once it knows its width, draws it in a column block', async () => {
        const scrollToIndex = vi.fn();
        const at = (focusedCellDomId: string | null) => <Harness scrollToIndex={scrollToIndex} focusedKey="m-70"
            focusedCellDomId={focusedCellDomId} reducedMotion={false} />;
        let root!: ReturnType<typeof create>;
        await act(async () => { root = create(at(null)); });
        // The card still stands where the one-column list had it.
        const card = document.createElement('div');
        card.id = 'card-70';
        card.scrollIntoView = vi.fn();
        document.body.append(card);
        await act(async () => { root.update(at('card-70')); });
        await act(async () => { root.update(at('card-70')); });

        expect(scrollToIndex.mock.calls.map(([call]) => call)).toEqual([
            { index: 1, viewPosition: 0.5, animated: false },
            { index: 1, viewPosition: 0, animated: false },
        ]);
        expect(card.scrollIntoView).toHaveBeenCalledOnce();
    });

    it('leaves the list where it is when the focus moved on before the block arrived', async () => {
        const card = document.createElement('div');
        card.id = 'card-70';
        card.scrollIntoView = vi.fn();
        const next = document.createElement('div');
        next.id = 'card-3';
        next.scrollIntoView = vi.fn();
        const arrival = createDeferred<void>();
        const at = (key: string) => <Harness scrollToIndex={() => arrival.promise} focusedKey={`m-${key}`} focusedCellDomId={`card-${key}`} />;
        let root!: ReturnType<typeof create>;
        await act(async () => { root = create(at('70')); });
        document.body.append(card, next);
        await act(async () => { root.update(at('3')); });
        await act(async () => { arrival.resolve(); });

        expect(card.scrollIntoView).not.toHaveBeenCalled();
        expect(next.scrollIntoView).toHaveBeenCalledOnce();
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
