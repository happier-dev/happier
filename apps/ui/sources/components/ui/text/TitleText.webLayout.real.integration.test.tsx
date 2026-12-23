// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import type { SessionRowCustomLayout } from '@happier-dev/protocol/account/settings/accountSettings';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const native = await import('react-native');
    const mock = createReanimatedModuleMock();
    const Animated = { ...mock.default, View: native.View, ScrollView: native.ScrollView, Text: native.Text };
    return { ...mock, ...Animated, default: Animated };
});

installWebLayoutBridge();
const { CollectionRowContent, CollectionRowTitle } = await import('@/components/ui/lists/collection/CollectionRowContent');
const { Item } = await import('@/components/ui/lists/Item');
const { Text } = await import('@/components/ui/text/Text');
const { SessionRowLayoutBody } = await import('@/components/sessions/shell/row/SessionRowLayoutBody');
const { resolveSessionRowLayout } = await import('@/components/ui/lists/collection/collectionDisplaySettings');

const { getStorage } = await import('@/sync/domains/state/storage');

const WIDTH_PX = 220;
const SOURCE = 'Project handoff for the release week and its follow-ups';
const ENDING = '(fork 1)';
/** On one line the ending carries the word space, which a browser would drop at a run's edge. */
const BESIDE = `\u00a0${ENDING}`;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    host?.remove();
    host = null;
    await act(async () => { getStorage().getState().applyLocalSettings({ uiFontScale: 1 }, { persist: false }); });
});

async function layOut(node: React.ReactNode, texts: readonly string[], scale = 1) {
    if (root) await act(async () => root!.unmount());
    host?.remove();
    await act(async () => { getStorage().getState().applyLocalSettings({ uiFontScale: scale }, { persist: false }); });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(<View style={{ width: WIDTH_PX }}>{node}</View>));
    return measureWebLayout(host, { viewport: { width: 800, height: 300 }, texts: [...texts], settle: (replay) => act(replay) });
}

const listRow = (title: string, textScale: number) => (
    <CollectionRowContent density="compact" textScale={textScale}
        title={<CollectionRowTitle density="compact" textScale={textScale}>{title}</CollectionRowTitle>} />
);

// A copy and its source read the same in a narrow list: the shortening took the only part that tells them apart.
it.each([
    ['a list row', () => listRow(`${SOURCE} ${ENDING}`, 1)],
    ['a search or menu row', () => <Item title={`${SOURCE} ${ENDING}`} titleLines={1} titleHighlightQuery="handoff" showChevron={false} />],
] as const)('keeps a copy\'s ending whole in %s while its long title gives up its middle', async (_place, node) => {
    const layout = await layOut(node(), [BESIDE]);
    const ending = layout.textRects(BESIDE)[0]!;
    expect(ending.scrollWidth).toBeLessThanOrEqual(ending.width + 1);
    expect(ending.right).toBeLessThanOrEqual(WIDTH_PX);
}, 180_000);

it('gives the ending the title\'s last line at large text, under a start that keeps the row\'s width', async () => {
    const layout = await layOut(listRow(`${SOURCE} ${ENDING}`, 2), [`${SOURCE}\u00a0`, ENDING], 2);
    const ending = layout.textRects(ENDING)[0]!;
    const start = layout.textRects(`${SOURCE}\u00a0`)[0]!;
    expect(ending.top).toBeGreaterThanOrEqual(start.bottom - 1);
    expect(ending.left).toBeCloseTo(start.left, 0);
    expect(ending.right).toBeLessThanOrEqual(WIDTH_PX);
}, 180_000);

// UI SYSTEM ORCH 12-23: at 2x a long count left the title less than its longest word, which broke in the middle.
it.each([
    ['its own slot on the title line', { ...resolveSessionRowLayout({ preset: 'calm' })!, top: ['title', 'progress'], middle: [], bottom: [] }],
    ['the title line it was lifted to', resolveSessionRowLayout({ preset: 'calm' })!],
] as const)('gives the count up before the title at large text, from %s', async (_from, layout) => {
    const measured = await layOut(<SessionRowLayoutBody layout={layout as SessionRowCustomLayout} density="compact" textScale={2}
        title={<CollectionRowTitle density="compact" textScale={2}>Infrastructure migration</CollectionRowTitle>}
        parts={{ progress: <Text variant="micro" numberOfLines={1}>Release checks 24/36</Text> }} />, ['Infrastructure migration'], 2);
    const title = measured.textRects('Infrastructure migration')[0]!;
    const alone = (await layOut(<View style={{ alignItems: 'flex-start' }}><CollectionRowTitle density="compact" textScale={2}>Infrastructure migration</CollectionRowTitle></View>,
        ['Infrastructure migration'], 2)).textRects('Infrastructure migration')[0]!;
    // It keeps the width it takes on its own, as if there were no count.
    expect(title.width).toBeGreaterThanOrEqual(alone.width - 0.5);
}, 180_000);
