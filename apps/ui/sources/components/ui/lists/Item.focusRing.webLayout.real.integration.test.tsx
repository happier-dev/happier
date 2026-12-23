// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Text, View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import type { HappierShareHost } from '@happier-dev/plugin-ui/presentation';

import { installWebLayoutBridge, measureWebLayout, type WebLayoutFocusRing, type WebLayoutRect } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
);
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const { View: Host, ScrollView, Text: HostText } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return createReanimatedModuleMock({ hostComponents: { View: Host, ScrollView, Text: HostText } });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

installWebLayoutBridge();

const { Item } = await import('./Item');
const { ItemGroup, ItemGroupDefaultSurfaceProvider } = await import('./ItemGroup');
const { ListPresentationProvider } = await import('./listPresentation');
const { HAPPIER_RADIUS_V1 } = await import('@happier-dev/plugin-ui/environment');
const { HAPPIER_FOCUS_RING_V1, HappierShareRowAction } = await import('@happier-dev/plugin-ui/presentation');

const CARD_WIDTH = 560;
const RING_REACH = HAPPIER_FOCUS_RING_V1.gapPx + HAPPIER_FOCUS_RING_V1.widthPx;

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
    await cleanup?.();
    cleanup = null;
});

/**
 * The install-on-Machines sheet's body (relaunch-3 D11): page sections inside a rounded dialog card's inset, drawn as
 * open rows, the app root's section style (`PageSectionSurfacePreference`, `flat` unless the person chose cards).
 */
async function renderCard(children: React.ReactNode) {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    cleanup = async () => {
        await act(async () => root.unmount());
        host.remove();
    };
    await act(async () => root.render(
        <View testID="card" style={{ width: CARD_WIDTH, borderRadius: 18, overflow: 'hidden', margin: 24 }}>
            <ItemGroupDefaultSurfaceProvider value="flat">
                <ListPresentationProvider value="page" pageInsets="contained">
                    <View style={{ paddingHorizontal: 16, paddingBottom: 16 }}>{children}</View>
                </ListPresentationProvider>
            </ItemGroupDefaultSurfaceProvider>
        </View>,
    ));
    return host;
}

/** Keyboard focus, as a Tab walk lands it: the keyboard was the last input, then the control takes focus. */
async function focusByKeyboard(host: HTMLElement, testId: string) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    await act(async () => host.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!.focus());
}

async function measure(host: HTMLElement, texts: readonly string[]) {
    return measureWebLayout(host, { viewport: { width: CARD_WIDTH + 48, height: 600 }, texts, settle: (replay) => act(replay) });
}

function onlyRing(rings: readonly WebLayoutFocusRing[]): WebLayoutFocusRing {
    expect(rings).toHaveLength(1);
    return rings[0]!;
}

/** The ring stands its gap off the row's content and inside the card, never along the card's edges or corners. */
function expectRingOnContent(ring: WebLayoutFocusRing, card: WebLayoutRect, content: readonly WebLayoutRect[]) {
    expect(ring.left).toBeCloseTo(card.left + 4, 0);
    expect(ring.right).toBeCloseTo(card.right - 4, 0);
    for (const part of content) {
        expect(ring.left).toBeLessThanOrEqual(part.left - RING_REACH);
        expect(ring.right).toBeGreaterThanOrEqual(part.right + RING_REACH);
    }
    expect(ring.radius).toBe(HAPPIER_RADIUS_V1.md);
}

it('keeps a flat row\'s keyboard ring on its content inside a rounded dialog card, at the row radius', async () => {
    const host = await renderCard(
        <ItemGroup title="NLDW3 · 503d" description="This Home">
            <Item testID="review" title="Review" onPress={() => {}} />
            <Item title="Installed" mode="info" showChevron={false} />
        </ItemGroup>,
    );
    const row = host.querySelector<HTMLElement>('[data-testid="review"]')!;
    await act(async () => row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
    await focusByKeyboard(host, 'review');
    const layout = await measure(host, ['Review']);
    expectRingOnContent(onlyRing(layout.focusRings), layout.rect('card'), layout.textRects('Review'));

    await act(async () => {
        row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    });
    expect(document.activeElement).toBe(row);
    expect((await measure(host, ['Review'])).focusRings).toHaveLength(0);
});

it('keeps the ring on the content of a flat row whose trailing control stands outside its press', async () => {
    const host = await renderCard(
        <ItemGroup title="Access">
            <Item testID="grant" title="Platform reliability" onPress={() => {}} showChevron={false}
                rightElementOutsidePressable rightElement={<Text>Let them use it</Text>} />
        </ItemGroup>,
    );
    await focusByKeyboard(host, 'grant');
    const layout = await measure(host, ['Platform reliability', 'Let them use it']);
    expectRingOnContent(onlyRing(layout.focusRings), layout.rect('card'), [
        ...layout.textRects('Platform reliability'),
        ...layout.textRects('Let them use it'),
    ]);
});

it('rounds the ring of a quiet action that draws no shape of its own (the credential level control)', async () => {
    const shareHost: HappierShareHost = {
        Text: (props) => <Text>{props.children}</Text>,
        focusColor: '#0a84ff',
        borderColor: '#d9d9d9',
        noteColor: '#ffffff',
    };
    const host = await renderCard(
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', paddingVertical: 12 }}>
            <HappierShareRowAction testID="level" label="Let them use it" onPress={() => {}} endsRow host={shareHost} />
        </View>,
    );
    await focusByKeyboard(host, 'level');
    const layout = await measure(host, ['Let them use it']);
    expect(onlyRing(layout.focusRings).radius).toBe(HAPPIER_RADIUS_V1.md);
});
