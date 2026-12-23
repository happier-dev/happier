// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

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
const { List } = await import('@happier-dev/plugin-ui');
const { CorePluginUiPresentationScope } = await import('./CorePluginUiPresentationScope');
const { ListPresentationProvider, SidePaneBodyProvider } = await import('@/components/ui/lists/listPresentation');
const { PANE_TEXT_INSET_PX } = await import('@/components/ui/layout/headerBand');

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    host?.remove();
    host = null;
});

const SECTIONS = [{ key: 'pulls', title: 'Pull requests', count: 1, data: ['Keep the cart'] }];
const grouped = () => <List accessibilityLabel="Linked" density="compact" sections={SECTIONS} keyForItem={(row: string) => row}
    renderItem={(row: string) => <List.Item title={row} onPress={() => undefined} />} />;

async function edges(wrap: (list: React.ReactElement) => React.ReactElement, texts: readonly string[], node = grouped()) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(<View style={{ width: 380, height: 500 }}>{wrap(<CorePluginUiPresentationScope>{node}</CorePluginUiPresentationScope>)}</View>));
    const layout = await measureWebLayout(host, { viewport: { width: 380, height: 500 }, texts: [...texts], settle: (replay) => act(replay) });
    return texts.map((text) => layout.textRects(text)[0]!.left);
}

// Visual Check p386: a plugin's list stood 7 px left of its side pane's title.
it('starts a plain plugin list on the side pane\'s text edge, its groups and rows alike', async () => {
    const [group, row] = await edges((list) => <SidePaneBodyProvider>{list}</SidePaneBodyProvider>, ['Pull requests', 'Keep the cart']);
    expect(group).toBeCloseTo(PANE_TEXT_INSET_PX, 0);
    expect(row).toBeCloseTo(PANE_TEXT_INSET_PX, 0);
}, 180_000);

it('leaves the list alone outside a pane and in a popover opened from one', async () => {
    const [page] = await edges((list) => list, ['Keep the cart']);
    await act(async () => root?.unmount());
    host?.remove();
    const [floating] = await edges((list) => <SidePaneBodyProvider><ListPresentationProvider value="grouped" floating>{list}</ListPresentationProvider></SidePaneBodyProvider>, ['Keep the cart']);
    expect(floating).toBe(page);
    expect(page).toBeLessThan(PANE_TEXT_INSET_PX);
}, 180_000);
