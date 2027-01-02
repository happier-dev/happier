// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout, resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('@/utils/web/reactDomCjs', async () => {
    const dom = await import('react-dom');
    return { requireReactDOM: () => dom };
});
vi.mock('react-native-keyboard-controller', async () => {
    const { View } = await import('react-native');
    return { KeyboardAvoidingView: View };
});
installWebLayoutBridge();

const PHONE = { width: 390, height: 844 };

it('opens a longer list on a phone as a card at the bottom, and closes it again', async () => {
    const { SentenceMenu } = await import('./SentenceMenu');
    const { chromium } = await import('playwright');
    const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
    const spies = [
        vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(PHONE.width),
        vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(PHONE.height),
    ];
    window.dispatchEvent(new Event('resize'));
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const onSelect = vi.fn();
    const render = (count: number) => act(async () => root.render(<React.Fragment key={count}>
        <div data-testid="goal" style={{ position: 'absolute', top: 412, left: 20, width: 350, height: 20 }}>The best page is the one where most people sign up</div>
        <SentenceMenu testID="who" label="Who takes part" value="everybody" phoneCard selectedId="0" onSelect={onSelect}
            items={Array.from({ length: count }, (_, index) => ({ id: String(index), testID: `row-${index}`, title: `Group ${index}`, checked: index === 0 }))} />
    </React.Fragment>));
    const layout = () => measureWebLayout(document.body, { viewport: PHONE, browser, settle: (replay) => act(replay) });
    const row = (index: number) => document.querySelector<HTMLElement>(`[data-testid="row-${index}"]`);
    const open = async () => {
        await layout();
        await act(async () => document.querySelector<HTMLElement>('[data-testid="who"][role="button"]')!.click());
        await layout();
        await vi.waitFor(() => expect(row(0)).not.toBeNull());
        return layout();
    };
    const closed = () => vi.waitFor(async () => { await act(async () => {}); expect(row(0)).toBeNull(); });
    try {
        await render(6);
        let seen = await open();
        expect(document.body.textContent).toContain('Who takes part');
        expect(document.querySelector('[data-testid="popover-phone-sheet"]'), 'no grabber, no close button').toBeNull();
        const first = seen.rect('row-0'), last = seen.rect('row-5');
        // Inside the card's own margin: the marked row never touches the card's edge.
        expect(first.left).toBeGreaterThan(12);
        expect(first.right).toBeLessThan(PHONE.width - 12);
        expect(last.bottom).toBeGreaterThan(PHONE.height - 40);
        expect(last.bottom).toBeLessThanOrEqual(PHONE.height - 12);
        expect(last.receivesPointer).toBe(true);

        await act(async () => row(2)!.click());
        expect(onSelect.mock.calls.map(([id]) => id)).toEqual(['2']);
        await closed();

        await open();
        await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
        await closed();

        await open();
        await act(async () => {
            const goal = document.querySelector('[data-testid="goal"]')!;
            const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });
            Object.defineProperty(down, 'pointerType', { value: 'mouse' });
            goal.dispatchEvent(down);
            goal.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
        });
        await closed();
        expect(onSelect).toHaveBeenCalledTimes(1);

        // A long list scrolls inside the card; what it is about stays above it.
        await render(40);
        seen = await open();
        expect(seen.rect('goal').bottom + 28).toBeLessThanOrEqual(seen.rect('row-0').top);
        expect(seen.rect('row-0').receivesPointer).toBe(true);
        // The list draws the rows near its visible part; the last one is further down, never over the goal.
        expect(row(39) !== null && seen.rect('row-39').receivesPointer).toBe(false);
    } finally {
        await act(async () => root.unmount());
        host.remove();
        spies.forEach((spy) => spy.mockRestore());
        window.dispatchEvent(new Event('resize'));
        await browser.close();
    }
}, 120_000);
