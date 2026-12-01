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
  settle = false,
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
    ...(settle ? { settle: async replay => { await act(replay); } } : {}),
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

    // Delta check 30 R2d (cut 69c): where the route's own band draws the way back ("← PRs & Issues"), the facts still
    // run from the mark's edge (ruling: every detail page, every width), and the item's actions still sit above the
    // title on its far edge (lab polish-1130 phone push bar), never between the title and its facts.
    it("runs a pushed detail's facts from the mark edge when the navigation draws its way back (390)", async () => {
      const { IconButton, Icon } = await import('@happier-dev/plugin-ui/components');
      const { PushedDetailHeader } = await import('../../../../../../packages/plugin-ui/src/components/DetailsPane');
      const { HappierCollectionNavigationBackClosesDetailContext } =
        await import('../../../../../../packages/plugin-ui/src/presentation/collection/collectionLayout');
      const TITLE = 'forge-qa-failing: base branch rules are unavailable for this repository';
      const actions = <IconButton testID="pin" icon={<Icon name="pin" />} accessibilityLabel="Pin" onPress={() => {}} />;
      const layout = await mount(
        <HappierCollectionNavigationBackClosesDetailContext.Provider value>
          <PushedDetailHeader placement="backOnly" title={TITLE} actions={actions} onClose={() => {}} testID="pushed" />
          <PushedDetailHeader placement="story" title={TITLE}
            subtitle={['happier-dev/triage-qa-sandbox#54', 'happier-bot opened last month']}
            subtitleLeading={<View testID="source" style={{ width: 14, height: 14 }} />}
            leading={<View testID="mark" style={{ width: 18, height: 18 }} />}
            actions={actions} onClose={() => {}} testID="story" />
        </HappierCollectionNavigationBackClosesDetailContext.Provider>,
        390,
        ['happier-dev/triage-qa-sandbox#54', TITLE.split(' ')[0]!],
      );
      const mark = layout.rect('mark');
      const source = layout.rect('source');
      const pin = layout.rect('pin');
      const column = layout.rect('column');
      // No local Back: the route's band has it.
      expect(host!.querySelector('[data-testid="pushed:back"], [data-testid="story:back"]')).toBeNull();
      // The facts line starts at the mark's left edge, under it.
      expect(Math.abs(source.left - mark.left)).toBeLessThanOrEqual(1);
      expect(source.top).toBeGreaterThan(mark.bottom);
      // The item's actions are drawn once, above the title's line, on the column's far edge.
      expect(host!.querySelectorAll('[data-testid="pin"]')).toHaveLength(1);
      expect(pin.bottom).toBeLessThanOrEqual(mark.top);
      expect(column.right - pin.right).toBeLessThanOrEqual(24);
    });

    // Delta check 30 R2a (Tasks route, 1440 beside the list): five pills filled the line and the verbs dropped to a
    // row of their own. The lab keeps the verbs at the first line's far end; the pills wrap among themselves.
    it("keeps a detail's verbs on the action row's first line however many pills lead it (717)", async () => {
      const { TriageEntryActionControls } =
        await import('../../../../../../packages/plugins/triage/src/ui/header/entryActionControls');
      const { testkitEntryRef } =
        await import('../../../../../../packages/plugins/triage/src/corpus/testkit/observations.test-support');
      const { PropertyList } = await import('@happier-dev/plugin-ui/components');
      // The detail's real lead: its state, then the property pills (read-only values draw the same pill row).
      const pills = <>
        <View testID="pill-state" style={{ width: 90, height: 28 }} />
        <PropertyList presentation="pills" testID="pills" items={['Nobody assigned yet', 'documentation, triage',
          'Due on the first of December', 'Parent: the release checklist'].map((value, index) => ({
          id: `p${index}`, label: `Property ${index}`, value }))} />
      </>;
      const layout = await mount(
        <TriageEntryActionControls target={{ kind: 'entry', sectionId: 'open', entryRef: testkitEntryRef(),
          sourceInstanceId: 'source-one' }} actions={[]} workflowSubject="issue" viewerIsAuthor={false}
          reviewPreparation="unsupported" leading={pills} onAction={() => undefined}
          overflowItems={[{ id: 'copy', label: 'Copy link', onPress: () => {} }]} />,
        717,
        [],
      );
      const first = layout.rect('pill-state');
      const last = layout.rect('pills.p3.value');
      const verbs = layout.rect('triage-action-row-verbs');
      const column = layout.rect('column');
      // The pills wrap among themselves (five do not fit beside the verbs)…
      expect(last.top).toBeGreaterThan(first.top);
      // …while the verbs stay on the first line at its far end.
      expect(Math.abs((verbs.top + verbs.bottom) / 2 - (first.top + first.bottom) / 2)).toBeLessThanOrEqual(2);
      expect(Math.abs(column.right - verbs.right)).toBeLessThanOrEqual(1);
      expect(verbs.left).toBeGreaterThanOrEqual(first.right);
    });

    // Delta check 31 R2a (cut 70c): a PR's read-only pills drew as 22 px badges beside the 28 px pills an issue wears.
    // A read-only property is the same pill, only not a control: same box and type, no press affordance.
    it('draws a read-only property as the same pill as an editable one, without a button', async () => {
      const { PropertyList } = await import('@happier-dev/plugin-ui/components');
      const layout = await mount(
        <PropertyList presentation="pills" testID="pills" items={[
          { id: 'editable', label: 'Assignee', value: 'Nobody', editor: { kind: 'choice', value: null,
            choices: [{ id: 'mara', label: 'Mara' }], onCommit: () => undefined } },
          { id: 'readonly', label: 'Status', value: 'Open' },
        ]} />,
        717,
        ['Nobody', 'Open'],
      );
      const editable = layout.rect('pills.editable.value');
      const readonly = layout.rect('pills.readonly.value');
      expect(readonly.height).toBe(editable.height);
      const [nobody] = layout.textRects('Nobody');
      const [open] = layout.textRects('Open');
      expect(Math.abs(open!.height - nobody!.height)).toBeLessThanOrEqual(0.5);
      // Not a control: nothing to press, and no button announced.
      const node = host!.querySelector('[data-testid="pills.readonly.value"]')!;
      expect(node.closest('[role="button"], button')).toBeNull();
      expect(node.querySelector('[role="button"], button')).toBeNull();
      expect(node.getAttribute('aria-label')).toBe('Status, Open');
    });

  it('measures a narrow collection toolbar and gives the opened search its own 28px line', async () => {
    const { Collection, CollectionToolbar, Text, useHappierCollection } = await import('@happier-dev/plugin-ui/components');
    const keyOf = (item: string) => item;
    function ToolbarFixture() {
      const model = useHappierCollection({ items: ['Review draft'], keyOf, openKey: null, onOpenChange: () => undefined });
      return <Collection model={model} accessibilityLabel="Tasks" anatomy={{
        title: keyOf, accessibilityLabel: keyOf, glyph: () => null, columnTitles: { title: 'Task' },
      }} search={{ label: 'Search tasks', testID: 'search' }}
        header={slots => <CollectionToolbar slots={slots} sectionSwitch={<Text value="Tasks" />} testID="toolbar"
          primary={{ label: 'New task', testID: 'new-task', onPress: () => undefined }} />} />;
    }
    const width = 390;
    const folded = await mount(<ToolbarFixture />, width, [], true);
    expect(folded.rect('search.field').width).toBe(0);
    expect(folded.rect('search:toggle').height).toBe(28);
    expect(folded.rect('new-task').height).toBe(28);
    expect(folded.rect('search:toggle').right).toBeLessThanOrEqual(folded.rect('new-task').left);
    await act(async () => { host!.querySelector<HTMLElement>('[data-testid="search:toggle"]')!.click(); });
    const opened = await measureWebLayout(host!, { viewport: { width: 400, height: 700 }, settle: async replay => { await act(replay); } });
    const search = opened.rect('search.field');
    expect(search.height).toBe(28);
    expect(search.width).toBeCloseTo(opened.rect('toolbar').width, 0);
    expect(search.top).toBeGreaterThan(opened.rect('search:toggle').bottom);
  });

  it('keeps the source attention label and Review on one line at phone width', async () => {
    const { TriageOutsideSourcesNotice } = await import('../../../../../../packages/plugins/triage/src/ui/shell/sourceFailure');
    const label = '2 sources need attention';
    const layout = await mount(
      <TriageOutsideSourcesNotice attention={{ count: 2, target: 'manageSources' }} onReview={() => undefined} />,
      320, [label, 'Review'], true,
    );
    const message = layout.textRects(label)[0]!;
    const review = layout.textRects('Review')[0]!;
    expect(message.textFragments).toHaveLength(1);
    expect(review.left).toBeGreaterThan(message.right);
    expect(Math.abs((message.top + message.bottom) / 2 - (review.top + review.bottom) / 2)).toBeLessThan(3);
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
