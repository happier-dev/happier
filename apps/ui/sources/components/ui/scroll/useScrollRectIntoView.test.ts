import { describe, expect, it } from 'vitest';
import { act } from 'react-test-renderer';
import { renderHook } from '@/dev/testkit';

import { resolveScrollOffsetForVisibleRect, useScrollRectIntoViewRegistry } from './useScrollRectIntoView';

const metrics = Object.freeze({
    offsetY: 0,
    viewportHeight: 600,
    contentHeight: 4000,
});

describe('resolveScrollOffsetForVisibleRect', () => {
    it('centers a target that fits inside the viewport', () => {
        expect(resolveScrollOffsetForVisibleRect({
            rect: { y: 1000, height: 100 },
            metrics,
            alignment: 'center',
        })).toBe(750);
    });

    it('shows the start of a target taller than the viewport instead of centering past it', () => {
        // A settings section can be taller than the viewport. Centering it puts
        // the section's own start — the control the focus request named — above
        // the top edge, so the deep link scrolls past what it was asked to show.
        expect(resolveScrollOffsetForVisibleRect({
            rect: { y: 200, height: 2000 },
            metrics,
            alignment: 'center',
        })).toBe(192);
    });

    it('shows the start of an oversized target already partly visible', () => {
        expect(resolveScrollOffsetForVisibleRect({
            rect: { y: 300, height: 2000 },
            metrics: { ...metrics, offsetY: 250 },
            alignment: 'center',
        })).toBe(292);
    });

    it('leaves nearest alignment on its own edges, oversized targets included', () => {
        expect(resolveScrollOffsetForVisibleRect({
            rect: { y: 1000, height: 100 },
            metrics,
            alignment: 'nearest',
        })).toBe(508);
        // The transcript navigation rail is the only nearest caller and passes
        // marker-sized rects. Pin its bottom-edge answer so the centre fix
        // cannot silently move it.
        expect(resolveScrollOffsetForVisibleRect({
            rect: { y: 1000, height: 2000 },
            metrics,
            alignment: 'nearest',
        })).toBe(2408);
    });

    it('rests a nearest scroll on a whole row when the rows start at known offsets', () => {
        // Rows 66 tall, 8 apart, in a 244 viewport with a 32 margin: nearest alone would leave the row
        // above cut mid-text (offset 232); the list instead moves on to the next row start that still
        // keeps the target clear of the margin.
        const rowStarts = [8, 82, 156, 230, 304, 378, 452];
        const listMetrics = { offsetY: 0, viewportHeight: 244, contentHeight: 752 };
        expect(resolveScrollOffsetForVisibleRect({ rect: { y: 378, height: 66 }, metrics: listMetrics, padding: 32, alignment: 'nearest' })).toBe(232);
        expect(resolveScrollOffsetForVisibleRect({ rect: { y: 378, height: 66 }, metrics: listMetrics, padding: 32, alignment: 'nearest', rowStarts })).toBe(304);
        expect(resolveScrollOffsetForVisibleRect({ rect: { y: 452, height: 66 }, metrics: listMetrics, padding: 32, alignment: 'nearest', rowStarts })).toBe(378);
    });

    it('keeps the end of the list flush and a row that is already visible where it is', () => {
        const rowStarts = [8, 82, 156, 230, 304, 378, 452];
        const listMetrics = { offsetY: 0, viewportHeight: 244, contentHeight: 520 };
        expect(resolveScrollOffsetForVisibleRect({ rect: { y: 452, height: 66 }, metrics: listMetrics, padding: 32, alignment: 'nearest', rowStarts })).toBe(276);
        expect(resolveScrollOffsetForVisibleRect({ rect: { y: 82, height: 66 }, metrics: listMetrics, padding: 32, alignment: 'nearest', rowStarts })).toBeNull();
    });

    it('reports no scroll when the target is already fully visible', () => {
        expect(resolveScrollOffsetForVisibleRect({
            rect: { y: 100, height: 100 },
            metrics,
            alignment: 'center',
        })).toBeNull();
    });
});

it('reveals an empty-string row key instead of treating it as no active row', async () => {
    const hook = await renderHook(() => useScrollRectIntoViewRegistry({ activeKey: '', animated: false }));
    const offsets: number[] = [];
    const boxAt = (top: number, height: number) => ({ getBoundingClientRect: () => ({ left: 0, top, width: 120, height }) });
    // Physical scrolling and measured geometry are the ScrollView boundary.
    hook.getCurrent().scrollRef.current = {
        getInnerViewNode: () => boxAt(-450, 1000),
        scrollTo: ({ y }: { y: number }) => offsets.push(y),
    } as unknown as import('react-native').ScrollView;
    await act(async () => {
        const scroll = hook.getCurrent();
        scroll.onScroll({ nativeEvent: {
            contentOffset: { y: 450 },
            layoutMeasurement: { height: 100 },
            contentSize: { height: 1000 },
        } });
        scroll.registerItemLayout('', { current: boxAt(-450, 40) })({ nativeEvent: { layout: { y: 0, height: 40 } } });
    });
    expect(offsets).toContain(0);
    await hook.unmount();
});

it('reveals an active row from its position inside the scroll content across nested groups', async () => {
    const hook = await renderHook(() => useScrollRectIntoViewRegistry({ activeKey: 'worktree', once: true, animated: false }));
    const offsets: number[] = [];
    const boxAt = (top: number, height: number) => ({
        getBoundingClientRect: () => ({ left: 0, top, width: 120, height }),
    });
    const rowAnchor = { current: boxAt(620, 40) };
    const scroll = hook.getCurrent();
    scroll.scrollRef.current = {
        getInnerViewNode: () => boxAt(100, 800),
        scrollTo: ({ y }: { y: number }) => offsets.push(y),
    } as unknown as import('react-native').ScrollView;

    await act(async () => {
        scroll.onViewportLayout({ nativeEvent: { layout: { height: 100 } } });
        scroll.onContentSizeChange(120, 800);
        // The row is 24 px into its own group but 520 px into the scrolling content.
        scroll.registerItemLayout('worktree', rowAnchor)({ nativeEvent: { layout: { y: 24, height: 40 } } });
    });
    expect(offsets).toEqual([468]);

    await act(async () => {
        scroll.onScroll({ nativeEvent: { contentOffset: { y: 650 } } });
        scroll.onContentSizeChange(120, 850);
    });
    expect(offsets).toEqual([468]);
    await hook.unmount();
});

it('follows a once-revealed row whose content grows before the scroll arrives, then leaves the person where they scroll', async () => {
    const hook = await renderHook(() => useScrollRectIntoViewRegistry({ activeKey: 'last', once: true, padding: 0 }));
    const offsets: number[] = [];
    let rowTop = 700;
    const box = (top: () => number, height: number) => ({ getBoundingClientRect: () => ({ left: 0, top: top(), width: 120, height }) });
    const scroll = hook.getCurrent();
    // Physical scrolling and measured geometry are the ScrollView boundary.
    scroll.scrollRef.current = {
        getInnerViewNode: () => box(() => 0, rowTop + 40),
        scrollTo: ({ y }: { y: number }) => offsets.push(y),
    } as unknown as import('react-native').ScrollView;
    const scrolled = (y: number) => scroll.onScroll({ nativeEvent: { contentOffset: { y } } });

    await act(async () => {
        scroll.onViewportLayout({ nativeEvent: { layout: { height: 100 } } });
        scroll.onContentSizeChange(120, 740);
        scroll.registerItemLayout('last', { current: box(() => rowTop, 40) })({ nativeEvent: { layout: { y: 0, height: 40 } } });
    });
    expect(offsets).toEqual([640]);

    // Rows mounted on the way down are taller than estimated: the target moved before the scroll arrived.
    await act(async () => {
        scrolled(300);
        rowTop = 804;
        scroll.onContentSizeChange(120, 844);
    });
    expect(offsets).toEqual([640, 744]);

    // Once it arrives, the person's own scroll and later growth leave the view where they put it.
    await act(async () => {
        scrolled(744);
        scrolled(500);
        rowTop = 900;
        scroll.onContentSizeChange(120, 940);
    });
    expect(offsets).toEqual([640, 744]);
    await hook.unmount();
});

it('keeps a once-revealed row in view while rows still grow after the scroll arrived, until the person scrolls', async () => {
    const hook = await renderHook(() => useScrollRectIntoViewRegistry({ activeKey: 'last', once: true, padding: 0, animated: false }));
    const offsets: number[] = [];
    let rowTop = 700;
    const box = (top: () => number, height: number) => ({ getBoundingClientRect: () => ({ left: 0, top: top(), width: 120, height }) });
    const scroll = hook.getCurrent();
    // Physical scrolling and measured geometry are the ScrollView boundary.
    scroll.scrollRef.current = {
        getInnerViewNode: () => box(() => 0, rowTop + 40),
        scrollTo: ({ y }: { y: number }) => offsets.push(y),
    } as unknown as import('react-native').ScrollView;
    const scrolled = (y: number) => scroll.onScroll({ nativeEvent: { contentOffset: { y } } });
    const grow = (top: number) => {
        rowTop = top;
        scroll.onContentSizeChange(120, top + 40);
    };

    await act(async () => {
        scroll.onViewportLayout({ nativeEvent: { layout: { height: 100 } } });
        scroll.onContentSizeChange(120, 740);
        scroll.registerItemLayout('last', { current: box(() => rowTop, 40) })({ nativeEvent: { layout: { y: 0, height: 40 } } });
    });
    await act(async () => { scrolled(640); });
    await act(async () => { grow(736); });
    expect(offsets).toEqual([640, 676]);

    await act(async () => { scrolled(676); scrolled(500); grow(800); });
    expect(offsets).toEqual([640, 676]);
    await hook.unmount();
});

it.each([
    { platform: 'web', offsetY: 300 },
    { platform: 'web', offsetY: 640 },
    { platform: 'native', offsetY: 640 },
])('follows a once-revealed $platform row when scroll offset $offsetY reports the grown content first', async ({ platform, offsetY }) => {
    const hook = await renderHook(() => useScrollRectIntoViewRegistry({ activeKey: 'last', once: true, padding: 0 }));
    const offsets: number[] = [];
    let rowTop = 700;
    const box = (top: () => number, height: number) => ({ getBoundingClientRect: () => ({ left: 0, top: top(), width: 120, height }) });
    const scroll = hook.getCurrent();
    // Physical scrolling and measured geometry are the ScrollView boundary.
    const nativeContent = {};
    const content = platform === 'native' ? nativeContent : {
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 120, height: rowTop + 40 }),
    };
    const rowAnchor = platform === 'native'
        ? {
            measureLayout: (relativeTo: unknown, measured: (x: number, y: number, width: number, height: number) => void) => {
                if (relativeTo === nativeContent) measured(0, rowTop, 120, 40);
            },
        }
        : box(() => rowTop, 40);
    scroll.scrollRef.current = {
        getInnerViewRef: () => content,
        scrollTo: ({ y }: { y: number }) => offsets.push(y),
    } as unknown as import('react-native').ScrollView;

    await act(async () => {
        scroll.onViewportLayout({ nativeEvent: { layout: { height: 100 } } });
        scroll.onContentSizeChange(120, 740);
        scroll.registerItemLayout('last', { current: rowAnchor })({ nativeEvent: { layout: { y: 0, height: 40 } } });
    });
    expect(offsets).toEqual([640]);

    // Two scroll events can report the new content before native measurement settles.
    await act(async () => {
        rowTop = 804;
        const event = { nativeEvent: { contentOffset: { y: offsetY }, layoutMeasurement: { height: 100 }, contentSize: { height: 844 } } };
        scroll.onScroll(event);
        scroll.onScroll(event);
        scroll.onContentSizeChange(120, 844);
    });
    expect(offsets).toEqual([640, 744]);
    await hook.unmount();
});

it('waits for native row geometry in scroll-content coordinates before revealing it', async () => {
    const hook = await renderHook(() => useScrollRectIntoViewRegistry({ activeKey: 'worktree', once: true, animated: false }));
    const content = {};
    const offsets: number[] = [];
    const rowAnchor = {
        current: {
            measureLayout: (relativeTo: unknown, measured: (x: number, y: number, width: number, height: number) => void) => {
                if (relativeTo === content) measured(0, 520, 120, 40);
            },
        },
    };
    const scroll = hook.getCurrent();
    scroll.scrollRef.current = {
        getInnerViewRef: () => content,
        scrollTo: ({ y }: { y: number }) => offsets.push(y),
    } as unknown as import('react-native').ScrollView;

    await act(async () => {
        scroll.onViewportLayout({ nativeEvent: { layout: { height: 100 } } });
        scroll.onContentSizeChange(120, 800);
        scroll.registerItemLayout('worktree', rowAnchor)({ nativeEvent: { layout: { y: 24, height: 40 } } });
    });
    expect(offsets).toEqual([468]);
    await hook.unmount();
});

it('keeps the scroller position when the same scroller is attached again, and starts a new scroller at its top', async () => {
    const hook = await renderHook(() => useScrollRectIntoViewRegistry({ activeKey: null, animated: false }));
    const scroller = { scrollTo: () => {} } as unknown as import('react-native').ScrollView;
    const scrolled = (y: number) => ({ nativeEvent: { contentOffset: { y }, layoutMeasurement: { height: 400 }, contentSize: { height: 100_000 } } });
    await act(async () => {
        hook.getCurrent().scrollRef.current = scroller;
        hook.getCurrent().onScroll(scrolled(2_500));
    });
    // A callback ref detaches and re-attaches the same scroller: it has not moved.
    await act(async () => {
        (hook.getCurrent().scrollRef as { current: unknown }).current = null;
        (hook.getCurrent().scrollRef as { current: unknown }).current = scroller;
    });
    expect(hook.getCurrent().viewport.get().offsetY).toBe(2_500);
    // A menu opened again mounts a new scroller, which starts at its top.
    await act(async () => {
        (hook.getCurrent().scrollRef as { current: unknown }).current = { scrollTo: () => {} };
    });
    expect(hook.getCurrent().viewport.get().offsetY).toBe(0);
    await hook.unmount();
});
