// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
installWebLayoutBridge();

const noop = () => {};

it('gives each of two page tables on one page the height of its own rows', async () => {
  const { Collection, useHappierCollection } = await import('@happier-dev/plugin-ui/components');
  const { PluginUiProvider } = await import('@happier-dev/plugin-ui/advanced');
  const { createHostApiStub, createSurfaceContext } = await import('../../../../../../../packages/plugin-ui/src/surfaceFixture.testSupport');
  const context = createSurfaceContext();
  function Table(props: Readonly<{ id: string; count: number }>) {
    const [items] = React.useState(() => Array.from({ length: props.count }, (_unused, index) => ({ id: `${props.id}-${index}` })));
    const model = useHappierCollection({ items, keyOf: (row: { id: string }) => row.id, openKey: null, onOpenChange: noop });
    return <Collection testID={props.id} accessibilityLabel={props.id} model={model} presentation="table" detail="none" scroll="page"
      minListWidth={420} minDetailWidth={320} preferredListRatio={1}
      anatomy={{ glyph: () => null, loadingGlyph: false, title: row => row.id, testID: row => `row-${row.id}`,
        accessibilityLabel: row => row.id, columnTitles: { title: 'Name' } }} />;
  }
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => { root.render(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <View style={{ width: 900, height: 700 }}><View><Table id="short" count={1} /><Table id="long" count={6} /></View></View>
      </PluginUiProvider>,
    ); });
    const layout = await measureWebLayout(host, { viewport: { width: 900, height: 700 }, settle: replay => act(replay) });
    expect(layout.rect('row-short-0').bottom).toBeLessThanOrEqual(layout.rect('short').bottom);
    expect(layout.rect('row-long-5').bottom).toBeLessThanOrEqual(layout.rect('long').bottom);
    // Neither table keeps room that belongs to the other.
    expect(layout.rect('long').top - layout.rect('row-short-0').bottom).toBeLessThan(layout.rect('row-short-0').height);
  } finally { await act(async () => root.unmount()); host.remove(); }
}, 300_000);
