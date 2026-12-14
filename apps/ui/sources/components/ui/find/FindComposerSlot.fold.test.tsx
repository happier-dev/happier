// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { Text } from 'react-native';

import { FindBarPlacement } from './FindBarPlacement';
import { FindComposerSlotHost, FindComposerSlotProvider, useFindComposerSlotSeat } from './FindComposerSlot';

// The real RNW host, so `display: none` and layout reach the DOM.
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock());
vi.mock('react-native-reanimated', async () =>
    (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());

/** A surface that folds the composer away (a phone transcript's "Hide composer"): it claims the slot with no bar. */
function Fold(props: Readonly<{ folded: boolean; onDisplaced: () => void }>) {
    useFindComposerSlotSeat(null, props.folded, false, props.onDisplaced);
    return null;
}

async function mountScreen() {
    const width = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(390);
    const height = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(844);
    await act(async () => { window.dispatchEvent(new Event('resize')); });
    const container = document.createElement('div'); document.body.appendChild(container);
    const root = createRoot(container);
    const controls = { setFind: (_open: boolean) => {}, setFolded: (_folded: boolean) => {}, folded: false, composerMounts: 0 };
    function Composer() {
        React.useEffect(() => { controls.composerMounts += 1; }, []);
        return <Text testID="composer">draft</Text>;
    }
    function Screen() {
        const [find, setFind] = React.useState(false);
        const [folded, setFolded] = React.useState(false);
        controls.setFind = setFind; controls.setFolded = setFolded; controls.folded = folded;
        return <FindComposerSlotProvider>
            <Fold folded={folded} onDisplaced={() => setFolded(false)} />
            {find ? <FindBarPlacement testID="seat">{() => <Text testID="bar">find</Text>}</FindBarPlacement> : null}
            <FindComposerSlotHost composer={<Composer />} />
        </FindComposerSlotProvider>;
    }
    await act(async () => { root.render(<Screen />); });
    const visible = (id: string) => {
        const el = container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
        if (!el) return false;
        for (let node: HTMLElement | null = el; node; node = node.parentElement) if (getComputedStyle(node).display === 'none') return false;
        return true;
    };
    const barInSlot = () => container.querySelector('[data-testid="bar"]')?.closest('[data-testid="find-composer-slot"]') != null;
    const cleanup = async () => {
        await act(async () => { root.unmount(); }); container.remove(); width.mockRestore(); height.mockRestore();
        await act(async () => { window.dispatchEvent(new Event('resize')); });
    };
    return { controls, visible, barInSlot, cleanup };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('the composer slot decides between Find and a fold', () => {
    it('folds the composer out of the layout and back, never unmounting it', async () => {
        // The slide itself runs on the motion owner's clock, which the test renderer settles at once (Animated's
        // testing mode); its timing is checked live.
        const screen = await mountScreen();
        try {
            await act(async () => { screen.controls.setFolded(true); });
            expect(screen.visible('composer')).toBe(false);
            await act(async () => { screen.controls.setFolded(false); });
            expect(screen.visible('composer')).toBe(true);
            expect(screen.controls.composerMounts).toBe(1);
        } finally { await screen.cleanup(); }
    });

    it('opening Find while folded expands first: Find takes the slot and the fold lets go', async () => {
        const screen = await mountScreen();
        try {
            await act(async () => { screen.controls.setFolded(true); });
            await act(async () => { screen.controls.setFind(true); });
            expect(screen.controls.folded).toBe(false);
            expect(screen.barInSlot()).toBe(true);
            await act(async () => { screen.controls.setFind(false); });
            await act(async () => { await sleep(400); });
            expect(screen.visible('composer')).toBe(true);
        } finally { await screen.cleanup(); }
    });

    it('folding while Find is open takes the slot from Find, which seats itself again when the fold ends', async () => {
        const screen = await mountScreen();
        try {
            await act(async () => { screen.controls.setFind(true); });
            expect(screen.barInSlot()).toBe(true);
            await act(async () => { screen.controls.setFolded(true); });
            await act(async () => { await sleep(400); });
            // Find's claim on the slot ends cleanly: its bar leaves the slot, the composer stays folded away.
            expect(screen.barInSlot()).toBe(false);
            expect(screen.visible('composer')).toBe(false);
            await act(async () => { screen.controls.setFolded(false); });
            expect(screen.barInSlot()).toBe(true);
            expect(screen.controls.composerMounts).toBe(1);
        } finally { await screen.cleanup(); }
    });
});
