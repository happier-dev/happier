// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

const shots = process.env.HAPPIER_WEB_LAYOUT_SHOTS;
installSettingsViewCommonModuleMocks({
    reactNative: async () => vi.importActual('react-native-web'),
    storage: 'real',
    router: async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ params: () => ({ page: 'style' }) }).module,
    text: async () => vi.importActual('@/text'),
});
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock({ settleTimingCallbacks: true }));

const { View } = await import('react-native');
const { setReducedMotionPreferenceOverride } = await import('@/hooks/ui/useReducedMotionPreference');
const { preloadTranslations, setPreferredLanguageFromSettings } = await import('@/text');
const { PersonalizeRouteScreen } = await import('./PersonalizeRouteScreen');

const STYLES = ['keep', 'activity', 'conversation', 'detail'];
/** Each window and the width its page has beside the settings column. */
const PORTRAIT = { window: { width: 834, height: 1194 }, page: 506 };
const LANDSCAPE = { window: { width: 1194, height: 834 }, page: 866 };
const DESKTOP = { window: { width: 1440, height: 900 }, page: 1112 };
const PHONE = { window: { width: 390, height: 844 }, page: 390 };

// Live tablet: beside the 440 px narration, an upright tablet's page left the four styles 2 px each.
it('keeps every starting style wide enough to compare and touch as the page turns, and the choice made on it', async () => {
    installWebLayoutBridge();
    setReducedMotionPreferenceOverride(true);
    await preloadTranslations('de');
    setPreferredLanguageFromSettings('de');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const show = async ({ window: size, page }: typeof PORTRAIT, name: string) => {
        Object.defineProperties(document.documentElement, {
            clientWidth: { configurable: true, value: size.width }, clientHeight: { configurable: true, value: size.height },
        });
        Object.defineProperties(window, { innerWidth: { configurable: true, value: size.width }, innerHeight: { configurable: true, value: size.height } });
        await act(async () => {
            window.dispatchEvent(new Event('resize'));
            root.render(<View testID="page" style={{ width: page, height: size.height - 54 }}><PersonalizeRouteScreen /></View>);
        });
        const layout = await measureWebLayout(host, { viewport: size, settle: (replay) => act(replay),
            ...(shots ? { screenshotPath: `${shots}/personalize-${name}.png` } : {}) });
        const pageRight = layout.rect('page').right;
        for (const id of STYLES) {
            const tile = layout.rect(element(`-style:${id}`).dataset.testid!);
            expect(tile.width, `${id} on ${name}`).toBeGreaterThan(120);
            expect(tile.right, `${id} on ${name}`).toBeLessThanOrEqual(pageRight);
            expect(tile.receivesPointer, `${id} on ${name}`).toBe(true);
        }
    };
    const element = (suffix: string) => {
        const found = host.querySelectorAll<HTMLElement>(`[data-testid$="${suffix}"]`);
        expect(found, suffix).toHaveLength(1);
        return found[0]!;
    };
    const press = (suffix: string) => act(async () => element(suffix).click());
    const chosen = () => STYLES.filter((id) => element(`-style:${id}`).getAttribute('aria-checked') === 'true');
    try {
        await show(PORTRAIT, 'portrait');
        await press('-style:conversation');
        expect(chosen()).toEqual(['conversation']);
        await show(LANDSCAPE, 'landscape');
        expect(chosen()).toEqual(['conversation']);
        await show(PORTRAIT, 'portrait-again');
        expect(chosen()).toEqual(['conversation']);
        await press('-back');
        expect(host.querySelector('[data-testid*="-style:"]')).toBeNull();
        await press('-config-primary');
        await vi.waitFor(() => expect(host.querySelector('[data-testid*="-style:"]')).not.toBeNull());
        await press('-style:detail');
        expect(chosen()).toEqual(['detail']);
        await show(PHONE, 'phone');
        await show(DESKTOP, 'desktop');
        expect(chosen()).toEqual(['detail']);
    } finally {
        await act(async () => root.unmount());
        host.remove();
        setReducedMotionPreferenceOverride(null);
        setPreferredLanguageFromSettings(null);
    }
});
