// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

/** A wide table's header in a browser's own Tab order: at most its title and that column's edge before the rows. */

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
installWebLayoutBridge();

const rows = ['one', 'two'].map(id => ({ id }));
const noop = () => {};

it('reaches the first row of a 12-column table in three Tab presses, and shows a title it moves to', async () => {
  const { Collection, useHappierCollection } = await import('@happier-dev/plugin-ui/components');
  const { PluginUiProvider } = await import('@happier-dev/plugin-ui/advanced');
  const { createHostApiStub, createSurfaceContext } = await import('../../../../../../../packages/plugin-ui/src/surfaceFixture.testSupport');
  const context = createSurfaceContext();
  const fields = Array.from({ length: 12 }, (_unused, index) => ({ key: `c${index}`, title: `Column ${index}`, minWidth: 140, priority: 1, sortable: true,
    ...(index === 2 ? { subtitle: 'int8' } : {}),
    render: (row: { id: string }) => `${row.id} ${index}` }));
  const sizing = { widths: new Map(fields.map(field => [field.key, 140] as const)), onResizeEnd: noop };
  const sort = { key: 'c2', direction: 'ascending' as const, onChange: noop };
  const collapsed = new Set<string>();
  function Table() {
    const model = useHappierCollection({ items: rows, keyOf: (row: { id: string }) => row.id, openKey: null, onOpenChange: noop });
    return <Collection testID="wide" accessibilityLabel="Wide" model={model} presentation="table" detail="none" collapsedGroups={collapsed}
      minListWidth={420} minDetailWidth={320} preferredListRatio={1} sort={sort} tableColumnSizing={sizing}
      anatomy={{ glyph: () => null, loadingGlyph: false, columnsOverflow: 'scroll', title: row => row.id, testID: row => `row-${row.id}`,
        accessibilityLabel: row => row.id, columnTitles: { title: 'Name' }, fields }} />;
  }
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => { root.render(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}><View style={{ width: 900, height: 500 }}><Table /></View></PluginUiProvider>,
    ); });
    const options = { viewport: { width: 900, height: 500 }, settle: (replay: () => Promise<void>) => act(replay) };
    const entered = await measureWebLayout(host, { ...options, tabPresses: 3, texts: ['int8'] });
    expect(entered.tabStops.slice(0, 2)).toEqual(['wide:sort:c2', 'wide:resize:c2']);
    expect(entered.tabStops[2]).toMatch(/^row-/u);
    const titleControl = entered.rect('wide:sort:c2');
    const [typeLine] = entered.textRects('int8');
    expect(typeLine).toBeDefined();
    expect(titleControl.top).toBeLessThan(typeLine!.top);
    expect(titleControl.bottom).toBeGreaterThanOrEqual(typeLine!.bottom);
    // A title scrolled out of sight comes into view whole when it takes focus.
    expect(entered.rect('wide:sort:c11').left).toBeGreaterThan(900);
    const reached = (await measureWebLayout(host, { ...options, focusedTestId: 'wide:sort:c11' })).rect('wide:sort:c11');
    expect(reached.left).toBeGreaterThanOrEqual(0);
    expect(reached.right).toBeLessThanOrEqual(900);
  } finally { await act(async () => root.unmount()); host.remove(); }
}, 300_000);
