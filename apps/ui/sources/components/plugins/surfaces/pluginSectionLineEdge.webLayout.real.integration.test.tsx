// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { describe, expect, it, vi } from 'vitest';
import { HappierPageSectionDefaultSurfaceContext } from '@happier-dev/plugin-ui/presentation';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

installWebLayoutBridge();

const NONE_YET = 'No chat is linked yet.';
const FAILED = 'Conversations could not be read.';
const FREE = 'Free words';

async function measure(input: Readonly<{ surface?: 'none' | 'sheet'; appDefault: 'flat' | 'sheet'; width: number; drawsIcons?: boolean }>) {
  const { PluginUiProvider } = await import('@happier-dev/plugin-ui/advanced');
  const { EmptyState, ErrorState, Item, ItemGroup, Text } = await import('@happier-dev/plugin-ui/components');
  const { createHostApiStub, createSurfaceContext } = await import('../../../../../../packages/plugin-ui/src/surfaceFixture.testSupport');
  const { PluginUiPresentationHostProviderInternal } = await import('../../../../../../packages/plugin-ui/src/presentationHost/context');
  const { createPluginUiPrivatePresentationHost } = await import('./pluginUiPrivatePresentationHost');
  const context = createSurfaceContext();
  const presentationHost = input.drawsIcons === false ? null : createPluginUiPrivatePresentationHost(undefined);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const section = (
    <HappierPageSectionDefaultSurfaceContext.Provider value={input.appDefault}>
      <View style={{ width: input.width }}>
        <ItemGroup title="Conversations" surface={input.surface}>
          <Item title="Bakery" icon={<View testID="mark" style={{ width: 22, height: 22 }} />} />
          <Item title="Plain row" />
          <EmptyState layout="line" title={NONE_YET} />
          <ErrorState layout="line" title={FAILED} />
          <Text value={FREE} />
        </ItemGroup>
      </View>
    </HappierPageSectionDefaultSurfaceContext.Provider>
  );
  await act(async () => root.render(
    <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
      {presentationHost
        ? <PluginUiPresentationHostProviderInternal host={presentationHost}>{section}</PluginUiPresentationHostProviderInternal>
        : section}
    </PluginUiProvider>,
  ));
  try {
    const layout = await measureWebLayout(host, { viewport: { width: input.width, height: 900 },
      texts: ['Conversations', 'Bakery', 'Plain row', NONE_YET, FAILED, FREE], settle: replay => act(replay) });
    const left = (text: string) => Math.round(layout.textRects(text)[0]!.left);
    return { heading: left('Conversations'), mark: Math.round(layout.rect('mark').left), titled: left('Bakery'), plain: left('Plain row'),
      line: left(NONE_YET), failed: left(FAILED), free: left(FREE) };
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}

/**
 * A section whose author lays it out open (`surface="none"`: an index of conversations, accounts, statements) stands
 * like one the person chose to see flat: its rows' marks and its lines on the heading's edge. Channels drew both
 * 12 px further in. What the author lays between the rows (words, a card, a table) keeps the section's own edge.
 */
describe('a plugin section\'s left edges, as a browser lays them out', { timeout: 300_000 }, () => {
  it.each([1000, 390])('stands an open section\'s rows and lines on its heading, and a card\'s inside the card (%i)', async width => {
    const flat = await measure({ appDefault: 'flat', width });
    const open = await measure({ surface: 'none', appDefault: 'flat', width });
    const openAmongCards = await measure({ surface: 'none', appDefault: 'sheet', width });
    const card = await measure({ appDefault: 'sheet', width });
    const standalone = await measure({ surface: 'none', appDefault: 'flat', width, drawsIcons: false });
    for (const [name, edges] of Object.entries({ flat, open, openAmongCards })) {
      expect.soft(edges, name).toMatchObject({ mark: edges.heading, plain: edges.heading, line: edges.heading });
      // A line with a glyph starts its words where the rows' titles start.
      expect.soft(edges.failed, `${name}: line with a glyph`).toBe(edges.titled);
    }
    expect.soft(standalone.failed, 'standalone notice starts on the row edge').toBe(standalone.plain);
    expect.soft(open.free - open.heading, 'free words in an open section').toBe(-4);
    expect.soft(card, 'card').toMatchObject({ mark: card.heading + 13, plain: card.heading + 13, line: card.heading + 13, failed: card.titled });
  });
});
