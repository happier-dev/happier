// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Dimensions } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const { View, ScrollView, Text } = await import('react-native');
    return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('expo-image', async () => {
    const { View } = await import('react-native');
    return { Image: Object.assign(View, { prefetch: async () => true }) };
});

installWebLayoutBridge();

const { OnboardingShowcaseStorySurface } = await import('./OnboardingShowcaseStorySurface');
const { ONBOARDING_SHOWCASE_MANIFEST } = await import('@/onboarding/showcase/manifest');
const { tLoose } = await import('@/text');
const viewport = { width: 700, height: 500 };

it.each([undefined, 24])('lets a reader reach the final explanation at 700 × 500 (minimum font size %s)', async (minimumFontSize) => {
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ ...Dimensions.get('window'), ...viewport });
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const deck = 'onboarding-showcase-story-deck';
    const pageId = `${deck}-page-1`;
    const primaryId = `${deck}-footer-primary`;
    const detail = ONBOARDING_SHOWCASE_MANIFEST.cards[1];
    if (detail.kind !== 'image') throw new Error('Expected the first detail card');
    const explanation = tLoose(detail.paragraphKeys?.at(-1) ?? detail.bodyKey);
    try {
        await act(async () => root.render(
            <OnboardingShowcaseStorySurface manifest={ONBOARDING_SHOWCASE_MANIFEST} onComplete={() => {}} onDismiss={() => {}} />,
        ));
        expect(host.querySelector(`[data-testid="${deck}-page-0"]`)).not.toBeNull();
        await act(async () => host.querySelector<HTMLElement>(`[data-testid="${primaryId}"]`)!.click());
        const layout = await measureWebLayout(host, {
            viewport, minimumFontSize, texts: [explanation], scrollToEndTestId: pageId,
            settle: (replay) => act(replay),
        });
        const page = layout.rect(pageId);
        const footer = layout.rect(primaryId);
        const paragraph = layout.textRects(explanation)[0]!;
        expect(page.width).toBe(668);
        expect(page.height).toBeGreaterThan(300);
        expect(paragraph.bottom, `paragraph bottom ${paragraph.bottom}, page bottom ${page.bottom}, footer top ${footer.top}`).toBeLessThanOrEqual(page.bottom);
        expect(paragraph.textFragments!.at(-1)!.bottom).toBeLessThanOrEqual(footer.top);
        expect(paragraph.top).toBeGreaterThanOrEqual(page.top);
        expect(footer.receivesPointer).toBe(true);
    } finally {
        await act(async () => root.unmount());
        host.remove();
        dimensions.mockRestore();
    }
});
