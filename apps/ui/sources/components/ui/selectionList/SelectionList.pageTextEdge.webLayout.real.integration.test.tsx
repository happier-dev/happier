// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

const view = vi.hoisted(() => ({ width: 1112, height: 800, scale: 1, fontScale: 1 }));
vi.mock('react-native', async () => ({
  ...await (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
  useWindowDimensions: () => ({ ...view }), Dimensions: { get: () => ({ ...view }), addEventListener: () => ({ remove() {} }) },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaWebHostsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
installWebLayoutBridge();

const { SelectionList } = await import('./SelectionList');
const { PageHeader } = await import('@/components/ui/layout/PageHeader');

// Settings → Actions: one list is the whole page, so everything in it starts under the page's title.
it.each([['a wide pane', 1112], ['a phone', 390]])('starts section titles and rows under the page title in %s', async (_name, width) => {
  Object.assign(view, { width });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <View style={{ width, height: 800 }}>
        <SelectionList testID="sl" inputPlacement="body" bodyHeader={<PageHeader title="Page name" />} fillAvailableSpace disableTransitions
          keyboardHintsEnabled={false} onSelect={() => {}} onRequestClose={() => {}}
          rootStep={{ id: 'root', inputPlaceholder: 'Search', sections: [{ kind: 'static', id: 's', title: 'Section name',
            options: [{ id: 'a', label: 'First row', subtitle: 'Its fact' }, { id: 'b', label: 'Second row' }] }] }} />
      </View>,
    ));
    const layout = await measureWebLayout(document.body, { viewport: { width, height: 800 }, settle: (replay) => act(replay),
      texts: ['Page name', 'Section name', 'First row', 'Its fact'] });
    const edge = layout.textRects('Page name')[0]!.left;
    for (const text of ['Section name', 'First row', 'Its fact']) {
      expect(Math.abs(layout.textRects(text)[0]!.left - edge), text).toBeLessThanOrEqual(1);
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
