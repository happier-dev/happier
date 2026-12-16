// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';
import { installWebLayoutBridge, measureWebLayout, measureWebLayoutChange } from '@/dev/testkit/render/measureWebLayout';
import { CustomModal } from '../CustomModal';
import type { CustomModalChromeConfig } from '../../types';

// The window is the platform boundary a resize changes: one size store behind Dimensions and useWindowDimensions.
const windowSize = vi.hoisted(() => {
    let current = { width: 1440, height: 900, scale: 1, fontScale: 1 };
    const listeners = new Set<() => void>();
    return {
        get: () => current,
        set: (next: Readonly<{ width: number; height: number }>) => { current = { ...current, ...next }; listeners.forEach(listener => listener()); },
        subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    };
});
vi.mock('react-native', async () => {
    const native = await (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock();
    const { useSyncExternalStore } = await import('react');
    return { ...native,
        Dimensions: { get: () => windowSize.get(), addEventListener: (_type: string, handler: (change: unknown) => void) => ({
            remove: windowSize.subscribe(() => handler({ window: windowSize.get(), screen: windowSize.get() })) }) },
        useWindowDimensions: () => useSyncExternalStore(windowSize.subscribe, windowSize.get) };
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// Device safe areas are a platform boundary; jsdom does not resolve CSS var() padding probes.
vi.mock('react-native-safe-area-context', async () => ({
    ...(await vi.importActual<Record<string, unknown>>('react-native-safe-area-context')),
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
installWebLayoutBridge();

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const settle = (replay: () => Promise<void>) => act(replay);

function Body() {
    return <View style={{ height: 240 }} />;
}

async function open(viewport: Readonly<{ width: number; height: number }>, chrome: (width: number) => CustomModalChromeConfig) {
    windowSize.set(viewport);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    let widen: (width: number) => void = () => {};
    function Host() {
        const [width, setWidth] = React.useState(560);
        widen = setWidth;
        return <CustomModal visible onClose={() => {}} config={{ id: 'card', type: 'custom', component: Body, chrome: chrome(width) }} />;
    }
    await act(async () => root.render(<Host />));
    await measureWebLayout(document.body, { viewport, settle });
    return { widen: (width: number) => widen(width), close: async () => { await act(async () => root.unmount()); host.remove(); } };
}

afterEach(() => { windowSize.set(DESKTOP); });

const historyChrome = (): CustomModalChromeConfig => ({ kind: 'card', title: 'History', testID: 'card', phonePresentation: 'fullscreen',
    scrollHost: 'body', bodyScroll: 'none', dimensions: { width: 860, maxHeightRatio: 0.66, size: 'lg' } });

// Found through Artifact History at 390: a screenshot two frames after the window narrowed caught its page still 494 wide.
it.each([
    ['a centred card becomes a phone page', DESKTOP, PHONE, PHONE.width],
    ['a phone page becomes a centred card', PHONE, DESKTOP, 860],
] as const)('takes the new window width at once when %s', async (_name, from, to, width) => {
    const modal = await open(from, historyChrome);
    try {
        const change = await measureWebLayoutChange(document.body, { from, to, testIds: ['card'],
            change: () => act(async () => windowSize.set(to)) });
        // Two frames after the resize, as the History capture saw it: the card already stands at its new width.
        for (const card of [change.during.get('card')!, change.settled.get('card')!]) {
            expect(card.width).toBe(width);
            expect(card.left).toBeGreaterThanOrEqual(0);
            expect(card.right).toBeLessThanOrEqual(to.width);
        }
        expect(change.pageScrollWidth).toBeLessThanOrEqual(to.width);
    } finally {
        await modal.close();
    }
});

it.each([
    ['opened on a desktop', false],
    ['opened as a phone page, after the window widened', true],
] as const)('still travels to a new width when the owner widens a centred card %s', async (_name, fromPhone) => {
    const modal = await open(fromPhone ? PHONE : DESKTOP, width => ({ kind: 'card', title: 'Command', testID: 'card',
        phonePresentation: 'fullscreen', scrollHost: 'bounded', dimensions: { width } }));
    try {
        if (fromPhone) {
            await act(async () => windowSize.set(DESKTOP));
            await measureWebLayout(document.body, { viewport: DESKTOP, settle });
        }
        const change = await measureWebLayoutChange(document.body, { from: DESKTOP, to: DESKTOP, testIds: ['card'],
            change: () => act(async () => modal.widen(860)) });
        const during = change.during.get('card')!.width;
        expect(during).toBeGreaterThan(560);
        expect(during).toBeLessThan(860);
        expect(change.settled.get('card')!.width).toBe(860);
    } finally {
        await modal.close();
    }
});
