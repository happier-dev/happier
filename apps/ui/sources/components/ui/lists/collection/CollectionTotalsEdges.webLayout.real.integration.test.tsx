// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Text, View } from 'react-native';
import { describe, expect, it, vi } from 'vitest';
import { Collection, useHappierCollection, type CollectionAnatomy } from '@happier-dev/plugin-ui';
import { HAPPIER_PAGE_METRICS, HappierBodyEdgeContext, HappierColumnEdgeContext, HappierPageSectionDefaultSurfaceContext } from '@happier-dev/plugin-ui/presentation';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { buildProcessesSummaryRows } from '@/components/machines/processes/processesCollectionAnatomy';
import { buildMachineProcessesView, selectMachineProcessesTotals } from '@/components/machines/processes/processesPresentation';
import { createProcessesAnswer } from '@/components/machines/processes/testkit/processesAnswerFixture';
import { MachineProcessesWidgetRows } from '@/components/machines/widgets/machineProcessesWidgetParts';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider, SidePaneBodyProvider } from '@/components/ui/lists/listPresentation';
import { SidePaneInspectorSections } from '@/components/ui/lists/SidePaneInspectorSections';
import { CoreCollectionScope } from './CoreCollectionScope';

vi.mock('react-native', async () => (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/dev/reactNativeReanimatedStub', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());

installWebLayoutBridge();

/**
 * A total is read down its column: it ends where the figures above it end, and so does the word that names them. The
 * row's end is drawn by three owners (press edge, inset, control slot), so only a browser layout can say where it is:
 * Processes at 390 (live, d84cbfae718) ended its rows at 329, its totals at 335 and its "Memory" at 322.
 */
type Entry = Readonly<{ key: string; title: string; memory: string }>;
const entries: readonly Entry[] = [
  { key: 'a', title: 'Happier', memory: '1.79 GiB' },
  { key: 'b', title: 'Workspace sync', memory: '8.62 MiB' },
];
const keyOf = (item: Entry) => item.key;
const figure = (testID: string, text: string) => <Text testID={testID} numberOfLines={1} style={{ fontSize: 13 }}>{text}</Text>;
const anatomyFor = (list: boolean): CollectionAnatomy<Entry> => ({
  glyph: () => <View style={{ width: 16, height: 16 }} />,
  title: (item) => item.title,
  accessibilityLabel: (item) => item.title,
  testID: (item) => `row-${item.key}`,
  columnTitles: { title: 'Started by Happier' },
  ...(list ? { byline: () => '0% CPU', reason: (item: Entry) => figure(`figure-${item.key}`, item.memory) } : {}),
  fields: [{ key: 'memory', title: 'Memory', minWidth: 72, priority: 4, align: 'end', sortable: true,
    render: (item) => figure(`figure-${item.key}`, item.memory) }],
});
const totals = [
  { key: 'total', testID: 'total', title: 'Happier in total', cells: { memory: figure('figure-total', '1.81 GiB') } },
  // The machine's own total says two lines, so it outgrows the row's floor and needs the rows' air.
  { key: 'rest', testID: 'rest', cells: { memory: figure('figure-rest', '9.20 GiB') },
    title: <View testID="rest-title">{figure('rest-name', 'Everything else on studio')}{figure('rest-note', 'Not started by Happier')}</View> },
];
const controlOf = (item: Entry) => (item.key === 'b' ? { accessory: <View testID="control" style={{ width: 28, height: 28 }} /> } : {});
const noControl = () => ({});

function Processes(props: Readonly<{ list: boolean; control: boolean }>) {
  const model = useHappierCollection({ items: entries, keyOf, openKey: null, onOpenChange: () => {} });
  const anatomy = React.useMemo(() => anatomyFor(props.list), [props.list]);
  return (
    <CoreCollectionScope>
      <Collection testID="table" model={model} anatomy={anatomy} accessibilityLabel="Processes" presentation={props.list ? 'list' : 'table'}
        detail="none" scroll="page" minListWidth={320} minDetailWidth={320} preferredListRatio={1}
        useRowActions={props.control ? controlOf : noControl}
        sort={{ key: 'memory', direction: 'descending', onChange: () => {} }}
        summaryRows={totals} />
    </CoreCollectionScope>
  );
}

describe.each(['Processes', 'page', 'section'] as const)('a collection that closes on totals (%s)', (place) => {
  it.each((['flat', 'sheet'] as const).flatMap((surface) => [390, 1440].flatMap((width) => [true, false].map((control) => ({ surface, width, control })))))(
    'ends its totals and its "Memory" where its rows\' figures end ($surface, $width, control: $control)',
    async ({ surface, width, control }) => {
      const list = width === 390;
      const host = document.createElement('div');
      document.body.appendChild(host);
      const root = createRoot(host);
      const body = <Processes list={list} control={control} />;
      await act(async () => root.render(
        <View style={{ width }}>
          <HappierPageSectionDefaultSurfaceContext.Provider value={surface}>
            <ListPresentationProvider value="page">
              {place === 'section' ? <ItemGroup title="Using the most">{body}</ItemGroup>
                : place === 'page' ? body : (
                  <>
                  <ItemGroup title="Activity" surface="none"><View /></ItemGroup>
                  <ItemGroup header="none" surface="none">
                    <HappierColumnEdgeContext.Provider value={HAPPIER_PAGE_METRICS.sheetInsetPx}>{body}</HappierColumnEdgeContext.Provider>
                  </ItemGroup>
                  </>
                )}
            </ListPresentationProvider>
          </HappierPageSectionDefaultSurfaceContext.Provider>
        </View>,
      ));
      try {
        const layout = await measureWebLayout(host, { viewport: { width, height: 900 }, texts: ['Memory', 'Started by Happier', 'Happier', 'Happier in total', 'Activity'],
          settle: (replay) => act(replay) });
        const end = layout.rect('figure-a').right;
        expect.soft(layout.rect('figure-b').right, 'the row with the control').toBeCloseTo(end, 0);
        expect.soft(layout.rect('figure-total').right, 'the total').toBeCloseTo(end, 0);
        const title = layout.textRects('Happier')[0]!.left;
        expect.soft(layout.textRects('Happier in total')[0]!.left, "the total's title").toBeCloseTo(title, 0);
        // A list draws its order over the figures; a table's "Memory" is that column's own title.
        expect.soft(layout.rect('table:sort:memory').right, 'the "Memory" over the figures').toBeCloseTo(end, 0);
        expect.soft(layout.rect('figure-rest').right, "the machine's total").toBeCloseTo(end, 0);
        const rest = layout.rect('rest');
        const note = layout.rect('rest-title');
        expect.soft(note.top - rest.top, 'air above a two-line total').toBeGreaterThanOrEqual(6);
        expect.soft(rest.bottom - note.bottom, 'air below a two-line total').toBeGreaterThanOrEqual(6);
        // Laid flat inside a section that already drew the page's edge, the table's text stands on the page's text edge
        // like the section title over it, not a row inset further in.
        if (place === 'Processes' && surface === 'flat') {
          expect.soft(layout.textRects('Started by Happier')[0]!.left, 'the table on the page text edge')
            .toBeCloseTo(layout.textRects('Activity')[0]!.left, 0);
        }
      } finally {
        await act(async () => root.unmount());
        host.remove();
      }
    },
  );
});

// The third page with totals: the wide "Using the most" widget, on its card's body edge. Its Stop stands at each row's end.
const answer = createProcessesAnswer();
const owners = buildMachineProcessesView({ answer, scope: 'happier', sort: { key: 'memory', direction: 'descending' }, ownersOnly: true }).items;
const widgetTotals = buildProcessesSummaryRows({ totals: selectMachineProcessesTotals(answer, null), machineName: 'studio' });
const noTitles = new Map<string, string>();
const stop = () => <View style={{ width: 28, height: 28 }} />;

it.each((['flat', 'sheet'] as const).flatMap((surface) => [true, false].map((control) => ({ surface, control }))))(
  "ends the widget card's totals where its rows' figures end ($surface, control: $control)",
  async ({ surface, control }) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(
      <View style={{ width: 880 }}>
        <HappierPageSectionDefaultSurfaceContext.Provider value={surface}>
          <HappierBodyEdgeContext.Provider value>
            <MachineProcessesWidgetRows serverId="server" machineId="machine" machineName="studio" items={owners} titles={noTitles}
              cpuCapacityCores={null} table singleLine accessibilityLabel="Using the most" onOpen={() => {}}
              {...(control ? { accessory: stop } : {})} summaryRows={widgetTotals} testID="widget" />
          </HappierBodyEdgeContext.Provider>
        </HappierPageSectionDefaultSurfaceContext.Provider>
      </View>,
    ));
    try {
      const layout = await measureWebLayout(host, { viewport: { width: 880, height: 900 }, settle: (replay) => act(replay) });
      const end = layout.rect(`machine-processes-memory-${owners[0]!.key}`).right;
      expect(layout.rect('machine-processes-total-happier-memory').right).toBeCloseTo(end, 0);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  },
);

function PaneCollection() {
  const model = useHappierCollection({ items: entries, keyOf, openKey: null, onOpenChange: () => {},
    groups: { groupOf: () => 'linked', axis: [{ key: 'linked', title: 'Linked processes',
      description: 'Shown separately', heading: 'section' }] } });
  const anatomy: CollectionAnatomy<Entry> = { ...anatomyFor(true),
    glyph: (item) => <View testID={`mark-${item.key}`} style={{ width: 14, height: 14 }} /> };
  return (
    <CoreCollectionScope>
      <Collection testID="pane-collection" model={model} anatomy={anatomy} accessibilityLabel="Processes"
        presentation="table" detail="none" scroll="page" preferredListRatio={1} minListWidth={520} minDetailWidth={520} />
    </CoreCollectionScope>
  );
}

it('seats a resting Collection on the side pane text edge', async () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(
    <View style={{ width: 380 }}>
      <SidePaneBodyProvider>
        <SidePaneInspectorSections>
          <ItemGroup surface="none" header="none">
            <Text testID="pane-text">Memory</Text>
            <PaneCollection />
          </ItemGroup>
        </SidePaneInspectorSections>
      </SidePaneBodyProvider>
    </View>,
  ));
  try {
    const layout = await measureWebLayout(host, { viewport: { width: 1440, height: 900 },
      texts: ['Linked processes', 'Shown separately', 'Happier', 'Workspace sync'], settle: (replay) => act(replay) });
    const edge = layout.rect('pane-text').left;
    expect.soft(layout.textRects('Linked processes')[0]!.left, 'linked heading').toBeCloseTo(edge, 0);
    expect.soft(layout.textRects('Shown separately')[0]!.left, 'linked caption').toBeCloseTo(edge, 0);
    expect.soft(layout.rect('mark-a').left, 'first row glyph').toBeCloseTo(edge, 0);
    expect.soft(layout.rect('mark-b').left, 'second row glyph').toBeCloseTo(edge, 0);
    expect(layout.textRects('Workspace sync')[0]!.left).toBeCloseTo(layout.textRects('Happier')[0]!.left, 0);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
