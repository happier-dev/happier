import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';
import { View } from 'react-native';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { HomeHero, useHomeHeroFrame } from './HomeHero';
import { setHomeArrivalMotionPending } from './homeArrival';
import { DestinationInstanceContext } from '@/components/appShell/workspace/destinationInstanceContext';
import { atmosphereStageStore } from '@/components/atmosphere/atmosphereStage';

it('names Home with its level-one heading', async () => {
    function Home() {
        const frame = useHomeHeroFrame({ active: true, focused: true, phone: false });
        return <HomeHero title="Good evening" phone={false} paneHeight={frame.pane.height} rise={false}
            suggestions="none" showComposer={false} frame={frame} />;
    }
    const screen = await renderScreen(<Home />);
    try {
        const headings = screen.root.findAll(node => typeof node.type === 'string' && node.props.accessibilityRole === 'header');
        expect(headings.map(node => [node.props.children, node.props['aria-level']])).toEqual([['Good evening', 1]]);
    } finally { await screen.unmount(); }
});

it('reports an excluded visible unfocused Home without a headline, and withdraws its backing when hidden', async () => {
    function Home() {
        const frame = useHomeHeroFrame({ active: false, focused: false, phone: false });
        return <View testID="excluded-home" ref={frame.paneRef} onLayout={frame.measure} />;
    }
    const scene = (visible: boolean) => <DestinationInstanceContext.Provider value={{
        tabId: 'excluded-home', ref: { kind: 'home', params: {} }, pathname: '/', visible, focused: false, isFocused: () => false,
    }}><Home /></DestinationInstanceContext.Provider>;
    const screen = await renderScreen(scene(true), { createNodeMock: () => ({
        measureInWindow: (done: (x: number, y: number, width: number, height: number) => void) => done(400, 20, 600, 800),
    }) });
    try {
        await act(async () => { screen.findHostByTestId('excluded-home')!.props.onLayout(); });
        expect(atmosphereStageStore.get().excludedPanes).toEqual([expect.objectContaining({
            surface: 'home', geometry: expect.objectContaining({ rect: { x: 400, y: 20, width: 600, height: 800 } }),
        })]);
        expect(atmosphereStageStore.get().stage).toBeNull();
        await screen.update(scene(false));
        expect(atmosphereStageStore.get().excludedPanes).toHaveLength(0);
    } finally { await screen.unmount(); }
});

it('ends a phone Rise hero so its lead stands whole at the fold, measured from the hero column’s own end', async () => {
    const boxes: Record<string, { y: number; height: number }> = {
        pane: { y: 0, height: 844 }, 'home-hero.column': { y: 200, height: 300 }, lead: { y: 700, height: 120 },
    };
    function Home() {
        const frame = useHomeHeroFrame({ active: true, focused: true, phone: true });
        return <View testID="pane" ref={frame.paneRef} onLayout={frame.measure}>
            <HomeHero title="Good evening" phone paneHeight={frame.pane.height} rise suggestions="none" showComposer={false} frame={frame} />
            <View testID="lead" ref={frame.foldLeadRef} />
        </View>;
    }
    // Native measurement is the boundary. The column goes on below its last measured line (the composer's own padding).
    const screen = await renderScreen(<Home />, { createNodeMock: element => {
        const box = boxes[(element.props as { testID?: string }).testID ?? ''] ?? { y: 200, height: 40 };
        return { measureInWindow: (done: (x: number, y: number, width: number, height: number) => void) => done(0, box.y, 390, box.height) };
    } });
    try {
        await act(async () => { screen.findHostByTestId('pane')!.props.onLayout(); });
        // Column end 500 + foot + lead 120 leaves the hero's 20 px above the pane's foot (no bar covers it here).
        expect(screen.findHostByTestId('home-hero')?.props.style).toMatchObject({ paddingBottom: 844 - 500 - 120 - 20 });
    } finally { await screen.unmount(); }
});

it('returns to Home at its last placement instead of measuring its way there again', async () => {
    const seen: unknown[] = [];
    function Home() {
        const frame = useHomeHeroFrame({ active: true, focused: true, phone: false });
        seen.push(frame.hero);
        return <View testID="pane" ref={frame.paneRef} onLayout={frame.measure}>
            <HomeHero title="Good evening" phone={false} paneHeight={frame.pane.height} rise suggestions="none" showComposer={false} frame={frame} />
            <View testID="next" ref={frame.nextRef} />
        </View>;
    }
    const boxes: Record<string, { y: number; height: number }> = { pane: { y: 0, height: 852 }, next: { y: 746, height: 80 } };
    const visit = async () => {
        seen.length = 0;
        const screen = await renderScreen(<Home />, { createNodeMock: element => {
            const box = boxes[(element.props as { testID?: string }).testID ?? ''] ?? { y: 502, height: 40 };
            return { measureInWindow: (done: (x: number, y: number, width: number, height: number) => void) => done(0, box.y, 1112, box.height) };
        } });
        const foot = () => (screen.findHostByTestId('home-hero')!.props.style as { paddingBottom: number }).paddingBottom;
        const first = foot();
        await act(async () => { screen.findHostByTestId('pane')!.props.onLayout(); });
        const settled = foot();
        const poses = new Set(seen).size;
        await screen.unmount();
        return { first, settled, poses };
    };
    const { settled } = await visit();
    // The planet paints once per pose, so one pose is one painted frame.
    expect(await visit()).toEqual({ first: settled, settled, poses: 1 });
    // A pane that changed while away is measured and placed as before.
    boxes.pane = { y: 0, height: 760 };
    const resized = await visit();
    expect(resized.first).toBe(settled);
    expect(resized.settled).toBeLessThan(settled);
    // Arriving from Welcome never starts from an earlier Home's placement.
    setHomeArrivalMotionPending(true);
    try { expect((await visit()).poses).toBe(2); } finally { setHomeArrivalMotionPending(false); }
});

it('restores the Horizon offset when the same Home scroller becomes visible again', async () => {
    const hook = await renderHook(
        (focused: boolean) => useHomeHeroFrame({ active: true, focused, phone: false }),
        { initialProps: true },
    );
    try {
        const id = atmosphereStageStore.get().stage!.id;
        await act(async () => hook.getCurrent().onScroll({
            nativeEvent: { contentOffset: { x: 0, y: 120 } },
        } as Parameters<ReturnType<typeof hook.getCurrent>['onScroll']>[0]));
        expect(atmosphereStageStore.getScrollY(id)).toBe(120);
        await hook.rerender(false);
        expect(atmosphereStageStore.get().stage).toBeNull();
        await hook.rerender(true);
        expect(atmosphereStageStore.get().stage?.id).toBe(id);
        expect(atmosphereStageStore.getScrollY(id)).toBe(120);
    } finally { await hook.unmount(); }
});

describe('Home atmosphere geometry while the composer is focused', () => {
    it('holds a prefilled draft through shrink and growth, updates on resize, then catches up on blur', async () => {
        const hook = await renderHook(() => useHomeHeroFrame({ active: true, focused: true, phone: true }));
        let paneHeight = 844;
        let composerHeight = 180;
        let composerTop = 300;
        const frame = hook.getCurrent();
        // Native measurement is the external boundary; the hook's geometry and store stay real.
        const node = (box: () => { x: number; y: number; width: number; height: number }) => ({
            measureInWindow: (done: (x: number, y: number, width: number, height: number) => void) => {
                const value = box(); done(value.x, value.y, value.width, value.height);
            },
        }) as View;
        frame.paneRef.current = node(() => ({ x: 0, y: 0, width: 390, height: paneHeight }));
        frame.headlineRef.current = node(() => ({ x: 0, y: 200, width: 390, height: 40 }));
        frame.composerRef.current = node(() => ({ x: 16, y: composerTop, width: 358, height: composerHeight }));
        frame.suggestionsRef.current = node(() => ({ x: 16, y: composerTop + composerHeight + 12, width: 358, height: 32 }));
        frame.nextRef.current = node(() => ({ x: 16, y: composerTop + composerHeight + 100, width: 358, height: 80 }));
        const measure = async () => act(async () => { hook.getCurrent().measure(); });
        await measure();
        const before = hook.getCurrent().hero;
        // The measured band starts at 300; its resting card starts below the padding and instrument strip.
        expect(before?.composerTop).toBe(336);
        await measure();
        expect(hook.getCurrent().hero).toBe(before);
        await act(async () => { hook.getCurrent().onComposerFocus(); });
        composerHeight = 70;
        composerTop = 285;
        await measure();
        expect(hook.getCurrent().hero).toBe(before);
        composerHeight = 230;
        await measure();
        expect(hook.getCurrent().hero).toBe(before);
        paneHeight = 600;
        await measure();
        expect(hook.getCurrent().hero?.aboveBottom).toBe(559);
        composerHeight = 90;
        await measure();
        expect(hook.getCurrent().hero?.aboveBottom).toBe(559);
        await act(async () => { hook.getCurrent().onComposerBlur(); });
        expect(hook.getCurrent().hero?.aboveBottom).toBe(419);
        await hook.unmount();
    });
});
