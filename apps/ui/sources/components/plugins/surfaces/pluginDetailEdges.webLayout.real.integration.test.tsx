// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  installWebLayoutBridge,
  measureWebLayout,
} from '@/dev/testkit/render/measureWebLayout';

/**
 * A Triage detail's edges as a browser lays them out (delta check 29 on cut 68, polish-1130 §2):
 * - a page tab strip puts its first tab's label, not its fill, on the content edge;
 * - a pushed (phone) detail runs its facts line from the mark's left edge, and its item actions ride the Back row
 *   (lab phone push bar), so they never stack between the title and its facts.
 */

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
});

async function mount(
  element: React.ReactElement,
  width: number,
  texts: readonly string[],
) {
  const { PluginUiProvider } = await import('@happier-dev/plugin-ui/advanced');
  const { createHostApiStub, createSurfaceContext } =
    await import('../../../../../../packages/plugin-ui/src/surfaceFixture.testSupport');
  const context = createSurfaceContext();
  installWebLayoutBridge();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <View testID="column" style={{ width }}>
          {element}
        </View>
      </PluginUiProvider>,
    );
  });
  return measureWebLayout(host, {
    viewport: { width: Math.max(width, 400), height: 700 },
    texts,
  });
}

// The first measurement launches the browser.
describe(
  "a Triage detail's edges, as a browser lays them out",
  { timeout: 300_000 },
  () => {
    it("puts the first page tab's label on the content edge, its fill hanging into the gutter", async () => {
      const { Tabs, Text } = await import('@happier-dev/plugin-ui/components');
      const layout = await mount(
        <View style={{ paddingHorizontal: 24 }}>
          <View testID="edge" style={{ height: 1 }} />
          <Tabs
            presentation="page"
            pageKind={{ pluginId: 'happier.triage', localId: 'entry' }}
            value="overview"
            onValueChange={() => {}}
            ariaLabel="Entry detail"
          >
            <Tabs.Item value="overview" title="Overview">
              <Text value="Overview body" />
            </Tabs.Item>
            <Tabs.Item value="activity" title="Activity">
              <Text value="Activity body" />
            </Tabs.Item>
          </Tabs>
        </View>,
        750,
        ['Overview'],
      );
      const edge = layout.rect('edge');
      const label = layout.textRects('Overview')[0]!;
      expect(Math.abs(label.left - edge.left)).toBeLessThanOrEqual(1);
    });

    it("runs a pushed detail's facts from the mark edge and keeps its actions on the Back row (390)", async () => {
      const { IconButton, Icon } = await import('@happier-dev/plugin-ui/components');
      // The pushed band is package-internal (a Collection or DetailPage draws it); its geometry owner is under test.
      const { PushedDetailHeader } = await import('../../../../../../packages/plugin-ui/src/components/DetailsPane');
      const TITLE = 'forge-qa-failing: base branch rules are unavailable for this repository';
      const actions = <IconButton testID="pin" icon={<Icon name="pin" />} accessibilityLabel="Pin" onPress={() => {}} />;
      const layout = await mount(
        <>
          {/* A tabbed phone detail (the delta-29 frame): the band is the way back alone, the title leads the story. */}
          <PushedDetailHeader placement="backOnly" title={TITLE} actions={actions} onClose={() => {}} testID="pushed" />
          <PushedDetailHeader placement="story" title={TITLE}
            subtitle={['happier-dev/triage-qa-sandbox#54', 'happier-bot opened last month']}
            subtitleLeading={<View testID="source" style={{ width: 14, height: 14 }} />}
            leading={<View testID="mark" style={{ width: 18, height: 18 }} />}
            actions={actions} onClose={() => {}} testID="story" />
        </>
,
        390,
        ['happier-dev/triage-qa-sandbox#54'],
      );
      const mark = layout.rect('mark');
      const source = layout.rect('source');
      const pin = layout.rect('pin');
      const back = layout.rect('pushed:back');
      // The facts line starts at the mark's left edge, under both.
      expect(Math.abs(source.left - mark.left)).toBeLessThanOrEqual(1);
      expect(source.top).toBeGreaterThan(mark.bottom);
      // The item's actions share the Back row, above the title, never between the title and its facts.
      expect(
        Math.abs((pin.top + pin.bottom) / 2 - (back.top + back.bottom) / 2),
      ).toBeLessThanOrEqual(2);
      expect(pin.bottom).toBeLessThanOrEqual(mark.top);
    });

  it('names a pushed New task by its page title alone: no crumb leading on the phone band', async () => {
    const { PushedDetailHeader } = await import('../../../../../../packages/plugin-ui/src/components/DetailsPane');
    await mount(
      <PushedDetailHeader title="New task" titlePresentation="crumb"
        leading={<View testID="crumb-leading" style={{ width: 120, height: 20 }} />} onClose={() => {}} testID="pushed" />,
      390,
      ['New task'],
    );
    expect(host!.querySelector('[data-testid="crumb-leading"]')).toBeNull();
    expect(host!.textContent).toContain('New task');
  });
},
);
