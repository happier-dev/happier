// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Dimensions, View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import { HappierCollectionSpacesStrip, HAPPIER_SHELL_RAIL_STEP_PX as RAIL_STEP } from '@happier-dev/plugin-ui/presentation';
import {
  installWebLayoutBridge,
  measureWebLayout,
} from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('react-native-reanimated', async () =>
  (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock(),
);
vi.mock('@/dev/reactNativeReanimatedStub', async () =>
  (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock(),
);

installWebLayoutBridge();

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  vi.restoreAllMocks();
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
});

const centre = (rect: Readonly<{ top: number; bottom: number }>) =>
  (rect.top + rect.bottom) / 2;

/**
 * DESIGN.md (sidebar column, owner 2026-12-10): rows are 30, and a section label is about 28 tall, 12 after the
 * section above. A row's centre therefore stands 15 + 12 + 14 = 41 above the next section label's, on a phone
 * (whose labels draw in the touch heading step) as on the desktop.
 */
const ROW_PX = 30;
const SECTION_PAUSE_PX = 12;
const SECTION_LABEL_PX = 28;
const ROW_TO_NEXT_LABEL_PX = ROW_PX / 2 + SECTION_PAUSE_PX + SECTION_LABEL_PX / 2;

/**
 * Owner feedback 2026-11-16 (r2 items 2 and 3, 588c34cf / 735a6668): a column's title sat above the line its header
 * controls and the rail's first icon share. One header line and one rail step from the header to the first row; the
 * next group's label then stands one section pause under the rows above it, at a phone's width and a desktop's.
 */
it.each([
  { name: 'phone', width: 320 },
  { name: 'desktop', width: 1024 },
])('centres the title on its controls, keeps one rail step to the first row and one section pause to the next group ($name)', async ({ width }) => {
  vi.spyOn(Dimensions, 'get').mockReturnValue({ width, height: 640, scale: 1, fontScale: 1 });
  const { CollectionList, CollectionListGroupLabel } =
    await import('./CollectionList');
  const { Item } = await import('@/components/ui/lists/Item');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <View style={{ width: 280, height: 600 }}>
        <CollectionList
          testID="column"
          title="Machines"
          surface="plane"
          headerAction={
            <View testID="header-action" style={{ width: 30, height: 30 }} />
          }
        >
          <Item
            testID="first-row"
            title="Overview"
            density="compact"
            showChevron={false}
            onPress={() => {}}
          />
          <CollectionListGroupLabel testID="next-group" title="Your machines" />
          <Item
            testID="group-row"
            title="Build box"
            density="compact"
            showChevron={false}
            onPress={() => {}}
          />
        </CollectionList>
      </View>,
    ),
  );
  const layout = await measureWebLayout(host, {
    viewport: { width, height: 640 },
    texts: ['Machines'],
    settle: (replay) => act(replay),
  });
  const titleCentre = centre(layout.textRects('Machines')[0]!);
  const controlCentre = centre(layout.rect('header-action'));
  expect(Math.abs(titleCentre - controlCentre)).toBeLessThanOrEqual(0.5);
  expect(
    Math.abs(
      centre(layout.rect('first-row')) -
        controlCentre -
        RAIL_STEP,
    ),
  ).toBeLessThanOrEqual(0.5);
  expect(layout.rect('next-group').bottom - layout.rect('next-group').top).toBeCloseTo(SECTION_LABEL_PX, 0);
  expect(
    Math.abs(
      centre(layout.rect('next-group')) -
        centre(layout.rect('first-row')) -
        ROW_TO_NEXT_LABEL_PX,
    ),
  ).toBeLessThanOrEqual(0.5);
});

/**
 * SHELL-ACCEPT-1116 (item 3 with a header band): a band under the title (Sessions' spaces strip, Services' and
 * Workflows' view bands) took the 6px header gap above and below, so its centre and the first row sat off the rail
 * grid and tighter than a section break. A band is one more step: its centre one rail step under the title row's,
 * and the first row one step under the band's, whatever the band's height.
 */
/**
 * SHELL-ACCEPT-1117: a yielded control follows the strip rather than the column's trailing edge.
 * FO-BUILD-LIST-1212: the strip's glyph, including its real tab inset, aligns with the title. Further lines and an
 * accessory-only band keep their independent content edge.
 */
it('aligns a titled spaces glyph with the title and keeps follow-on lines on their content edge', async () => {
  const { CollectionList } = await import('./CollectionList');
  const { renderCollectionSpacesStripTabs } = await import('./CollectionSpacesStrip');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <View style={{ width: 280, height: 600 }}>
        <CollectionList
          testID="column"
          title="Services"
          surface="plane"
          headerAction={<View testID="header-action" style={{ width: 30, height: 30 }} />}
          titleAccessory={<View testID="switch" style={{ width: 160, height: 24 }} />}
          strip={<HappierCollectionSpacesStrip testIDPrefix="spaces" accessibilityLabel="Spaces"
            items={[
              { id: 'mine', label: 'My work', icon: <svg data-testid="first-space-glyph" width="16" height="16" /> },
              { id: 'reviews', label: 'Reviews', icon: <svg width="16" height="16" /> },
            ]}
            selectedId="mine" onSelect={() => {}} renderTabs={renderCollectionSpacesStripTabs} />}
          stripLines={<View testID="follow-on" style={{ height: 24 }} />}
        />
      </View>,
    ),
  );
  const layout = await measureWebLayout(host, {
    viewport: { width: 320, height: 640 },
    texts: ['Services'],
    settle: (replay) => act(replay),
  });
  const title = layout.textRects('Services')[0]!;
  const glyphRect = layout.rect('first-space-glyph');
  const strip = layout.rect('spaces');
  const control = layout.rect('switch');
  // The yielded control follows the strip, while the independent line keeps the title's text edge.
  expect(control.top).toBeGreaterThan(title.bottom);
  expect(Math.abs(glyphRect.left - title.left)).toBeLessThanOrEqual(1);
  expect(Math.abs(layout.rect('follow-on').left - title.left)).toBeLessThanOrEqual(0.5);
  expect(control.left - strip.right).toBeLessThanOrEqual(8.5);
});

it('keeps an accessory-only title band on the content edge', async () => {
  const { CollectionList } = await import('./CollectionList');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(
    <View style={{ width: 280, height: 400 }}>
      <CollectionList title="Services" surface="plane"
        headerAction={<View style={{ width: 30, height: 30 }} />}
        titleAccessory={<View testID="accessory-only" style={{ width: 240, height: 24 }} />} />
    </View>,
  ));
  const layout = await measureWebLayout(host, {
    viewport: { width: 320, height: 480 }, texts: ['Services'], settle: (replay) => act(replay),
  });
  const title = layout.textRects('Services')[0]!;
  const accessory = layout.rect('accessory-only');
  expect(accessory.top).toBeGreaterThan(title.bottom);
  expect(Math.abs(accessory.left - title.left)).toBeLessThanOrEqual(0.5);
});

it.each(['row', 'grid', 'off'] as const)('places sidebar Bots %s between the spaces strip and first group', async mode => {
  const { CollectionList, CollectionListGroupLabel } = await import('./CollectionList');
  const { HomeBotFacesRowView } = await import('@/components/hub/HomeBotFaces');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(
    <View style={{ width: 280, height: 600 }}>
      <CollectionList title="My work" surface="plane" strip={<View testID="spaces-band" style={{ height: 36 }} />}>
        {mode !== 'off' ? <HomeBotFacesRowView presentation="column" layout={mode} visible
          bots={[]} names={[]} onOpenBot={() => {}} onOpenRoster={() => {}} /> : null}
        <CollectionListGroupLabel first title="Sessions group" />
      </CollectionList>
    </View>,
  ));
  const layout = await measureWebLayout(host, { viewport: { width: 1440, height: 900 }, texts: ['Sessions group'], settle: act });
  const band = layout.rect('spaces-band');
  const group = layout.textRects('Sessions group')[0]!;
  if (mode === 'off') {
    expect(layout.rects.get('home-bot-faces')).toBeUndefined();
    expect(group.top - band.bottom).toBeLessThan(24);
    return;
  }
  // Check a visible cell. Row and Grid have different wrapper padding.
  // The composed Sessions sidebar test owns the exact gap around the Row cells.
  const cell = layout.rect('home-bot-faces.all');
  expect(cell.top).toBeGreaterThan(band.bottom);
  expect(group.top).toBeGreaterThan(cell.bottom);
});

it('aligns the phone title and spaces glyph without moving the next band line', async () => {
  const { MainScreenHeader, MainScreenHeaderStrip } = await import('@/components/navigation/shell/MainScreenHeader');
  const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
  const { renderCollectionSpacesStripTabs } = await import('./CollectionSpacesStrip');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(
    <InjectedAuthProvider credentials={null}><View style={{ width: 390, height: 600 }}>
      <MainScreenHeader title="Work spaces" alwaysShowTitle band={<>
        <MainScreenHeaderStrip>
          <HappierCollectionSpacesStrip testIDPrefix="phone-spaces" accessibilityLabel="Spaces"
            items={[
              { id: 'mine', label: 'My work', icon: <svg data-testid="phone-space-glyph" width="16" height="16" /> },
              { id: 'reviews', label: 'Reviews', icon: <svg width="16" height="16" /> },
            ]} selectedId="mine" onSelect={() => {}} renderTabs={renderCollectionSpacesStripTabs} />
        </MainScreenHeaderStrip>
        <View testID="phone-follow-on" style={{ height: 24 }} />
      </>} />
    </View></InjectedAuthProvider>,
  ));
  const layout = await measureWebLayout(host, { viewport: { width: 390, height: 844 }, texts: ['Work spaces'], settle: act });
  expect.soft(layout.rect('phone-space-glyph').left).toBeCloseTo(layout.textRects('Work spaces')[0]!.left, 0);
  expect(layout.rect('phone-follow-on').left).toBe(16);
});

it.each([24, 36])('stands a %ipx header band one rail step under the title and one above the first row', async (bandPx) => {
  const { CollectionList } = await import('./CollectionList');
  const { Item } = await import('@/components/ui/lists/Item');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <View style={{ width: 280, height: 600 }}>
        <CollectionList
          testID="column"
          title="Workflows"
          surface="plane"
          headerAction={<View testID="header-action" style={{ width: 30, height: 30 }} />}
          strip={<View testID="band" style={{ height: bandPx }} />}
        >
          <Item testID="first-row" title="Library" density="compact" showChevron={false} onPress={() => {}} />
        </CollectionList>
      </View>,
    ),
  );
  const layout = await measureWebLayout(host, {
    viewport: { width: 320, height: 640 },
    texts: ['Workflows'],
    settle: (replay) => act(replay),
  });
  const controlCentre = centre(layout.rect('header-action'));
  const bandCentre = centre(layout.rect('band'));
  expect(Math.abs(bandCentre - controlCentre - RAIL_STEP)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(centre(layout.rect('first-row')) - bandCentre - RAIL_STEP)).toBeLessThanOrEqual(0.5);
});
