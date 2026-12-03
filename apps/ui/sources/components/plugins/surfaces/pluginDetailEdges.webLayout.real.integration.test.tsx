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
  // The plugin host API (a genuine boundary): a test answers or withholds one call, the rest stay the stub's.
  hostOverrides: Partial<import('@happier-dev/plugin-sdk/ui').PluginUiHostApi> = {},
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
      <PluginUiProvider hostApi={createHostApiStub(context, hostOverrides)} context={context}>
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
    // row of their own. Round 2 decision 13 (lab r2detail): the pills fill line 1 up to the verbs, then wrap back to the
    // first pill's edge, under the verbs too; the verbs keep line 1's far end.
    async function mountActionRow(width: number) {
      const { TriageEntryActionControls } =
        await import('../../../../../../packages/plugins/triage/src/ui/header/entryActionControls');
      const { testkitEntryRef } =
        await import('../../../../../../packages/plugins/triage/src/corpus/testkit/observations.test-support');
      const { PropertyList } = await import('@happier-dev/plugin-ui/components');
      const { TRIAGE_DEFAULT_ACTIONS_V1 } = await import('../../../../../../packages/plugins/triage/src/settings/actions');
      // The detail's real lead: its state, then the property pills (read-only values draw the same pill row).
      const items = ['Mika Tanaka', 'bug', 'approvals', 'Nov 6', 'Release 0.3 checklist'].map((value, index) => ({
        id: `p${index}`, label: `Property ${index}`, value }));
      return mount(
        <TriageEntryActionControls target={{ kind: 'entry', sectionId: 'open', entryRef: testkitEntryRef(),
          sourceInstanceId: 'source-one' }} actions={TRIAGE_DEFAULT_ACTIONS_V1} workflowSubject="issue" viewerIsAuthor={false}
          reviewPreparation="unsupported" withoutRepository onAction={() => undefined}
          leading={(verbs) => <PropertyList presentation="pills" testID="pills" items={items} trailing={verbs}
            leading={<View testID="pill-state" style={{ width: 74, height: 28 }} />} />}
          overflowItems={[{ id: 'copy', label: 'Copy link', onPress: () => {} }]} />,
        width,
        [],
        // The flow places the verbs' room by the pills' measured widths.
        true,
      );
    }

    it("fills the action row's first line up to the verbs and wraps the rest back to the first pill's edge (683)", async () => {
      const layout = await mountActionRow(683);
      const first = layout.rect('pill-state');
      const verbs = layout.rect('triage-action-row-verbs');
      const column = layout.rect('column');
      const pills = [0, 1, 2, 3, 4].map(index => layout.rect(`pills.p${index}.value`));
      const wrapped = pills.filter(pill => pill.top > first.bottom);
      // Some pills share line 1 with the state, and the rest wrap.
      expect(pills[0]!.top).toBeLessThan(first.bottom);
      expect(wrapped.length).toBeGreaterThan(0);
      // The first wrapped pill starts on the state's (the first pill's) edge.
      expect(Math.abs(wrapped[0]!.left - first.left)).toBeLessThanOrEqual(1);
      // The verbs stay on line 1 at its far end, after the last pill of line 1.
      expect(Math.abs((verbs.top + verbs.bottom) / 2 - (first.top + first.bottom) / 2)).toBeLessThanOrEqual(2);
      expect(Math.abs(column.right - verbs.right)).toBeLessThanOrEqual(1);
      for (const pill of pills.filter(pill => pill.top < first.bottom)) expect(pill.right).toBeLessThanOrEqual(verbs.left);
    });

    it("keeps only the state beside the verbs in a narrow column; the pills wrap under both (420)", async () => {
      const layout = await mountActionRow(380);
      const first = layout.rect('pill-state');
      const verbs = layout.rect('triage-action-row-verbs');
      const assignee = layout.rect('pills.p0.value');
      expect(Math.abs((verbs.top + verbs.bottom) / 2 - (first.top + first.bottom) / 2)).toBeLessThanOrEqual(2);
      expect(assignee.top).toBeGreaterThanOrEqual(verbs.bottom);
      expect(Math.abs(assignee.left - first.left)).toBeLessThanOrEqual(1);
      // The wrapped lines take the whole width, under the verbs as well.
      const pills = [0, 1, 2, 3, 4].map(index => layout.rect(`pills.p${index}.value`));
      expect(Math.max(...pills.map(pill => pill.right))).toBeGreaterThan(verbs.left);
    });

    // Round 2 decision 14 (lab r2detail): Blocked by draws compact rows (the entry's mark and title) on the section
    // title's edge, with "Add a blocker" a quiet row on the same edge; the section header sits 16 under the hairline and
    // 4 over its first row (the shared section rhythm).
    it("draws Blocked by as compact rows on the section title's edge, 16 above and 4 below its heading", async () => {
      const { RelationList } = await import('@happier-dev/plugin-ui/components');
      const { HAPPIER_PAGE_METRICS } = await import('@happier-dev/plugin-ui/components');
      const { HAPPIER_COLLECTION_ROW_METRICS } =
        await import('../../../../../../packages/plugin-ui/src/presentation/collection/CollectionRowContent');
      const { TriageTaskStory } = await import('../../../../../../packages/plugins/triage/src/ui/detail/taskStory');
      const list = () => (
        <RelationList accessibilityLabel="Blocked by" testID="rel" entries={[
          { id: 'a', title: 'Approval sheet keeps the old command after an edit', status: 'unstarted', onRemove: () => undefined },
          { id: 'unseen', title: "1 blocker you can't see here", unavailable: true },
        ]} add={{ label: 'Add a blocker', choices: [{ id: 'b', label: 'Fix totals' }], onAdd: () => undefined }} />
      );
      const layout = await mount(
        <View style={{ paddingHorizontal: 20 }}>
          <TriageTaskStory notes={<View testID="notes-body" style={{ height: 40 }} />} renderAgentStep={() => null}
            task={{ lead: null, controls: null, edit: { open: () => undefined, disabled: false }, form: null,
              relations: { blockedBy: { title: 'Blocked by', summary: '2 open', list }, subTasks: null } }} />
        </View>,
        683,
        ['Notes', 'Blocked by', "1 blocker you can't see here", 'Add a blocker'],
      );
      const heading = layout.textRects('Blocked by')[0]!;
      const row = layout.rect('rel.a');
      const glyph = layout.rect('rel.a.mark');
      const unseen = layout.rect('rel.unseen');
      const add = layout.rect('rel.addRow');
      const notes = layout.rect('notes-body');
      expect(row.height).toBe(HAPPIER_COLLECTION_ROW_METRICS.height.compact);
      expect(unseen.height).toBe(HAPPIER_COLLECTION_ROW_METRICS.height.compact);
      expect(Math.abs(glyph.left - heading.left)).toBeLessThanOrEqual(1);
      expect(Math.abs(layout.rect('rel.unseen.mark').left - heading.left)).toBeLessThanOrEqual(1);
      expect(Math.abs(layout.rect('rel.add.mark').left - heading.left)).toBeLessThanOrEqual(1);
      expect(add.height).toBe(HAPPIER_COLLECTION_ROW_METRICS.height.compact);
      // Delta check 33: the heading's own line sits 16 under the hairline and 4 over its body's first box; a control
      // in the header (Notes' edit) never makes the header taller than its words.
      const notesHeading = layout.textRects('Notes')[0]!;
      // Notes' body, the hairline, then the heading: the shared gap on both sides of the rule.
      const ruleAndGaps = heading.top - notes.bottom - 2 * HAPPIER_PAGE_METRICS.sectionHeadingGapAbovePx;
      expect(ruleAndGaps).toBeGreaterThan(0);
      expect(ruleAndGaps).toBeLessThanOrEqual(1);
      expect(Math.round(row.top - heading.bottom)).toBe(HAPPIER_PAGE_METRICS.sectionHeadingGapBelowPx);
      expect(Math.round(notes.top - notesHeading.bottom)).toBe(HAPPIER_PAGE_METRICS.sectionHeadingGapBelowPx);
    });

    // Delta check 37: a cold deep link drew the Notes chapter's loading as a four-row list, then collapsed it to the
    // one-line empty notes about a second later, moving "Add a blocker" 219 px under the pointer. Notes reserves the
    // size it settles to, so the row stays put from first paint to settled.
    it("keeps 'Add a blocker' where it settles while a task's notes are still being read", async () => {
      const { RelationList } = await import('@happier-dev/plugin-ui/components');
      const { TriageTaskStory } = await import('../../../../../../packages/plugins/triage/src/ui/detail/taskStory');
      const { InternalTaskDetail } = await import('../../../../../../packages/plugins/triage/src/internalTasks/detail');
      const { INTERNAL_TASK_DRAFT_V1, INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } =
        await import('../../../../../../packages/plugins/triage/src/internalTasks/source');
      const { createTriageSourceV1Fixture } = await import('../../../../../../packages/triage-protocol/src/testing/v1/fixtures');
      const { TriageDetailSurfaceInputV1Schema } = await import('@happier-dev/triage-protocol/v1');
      const basis = createTriageSourceV1Fixture().detailInput;
      const launchInput = TriageDetailSurfaceInputV1Schema.parse({ ...basis,
        instance: { ...basis.instance, binding: INTERNAL_TASK_DRAFT_V1.binding,
          localInstanceKey: INTERNAL_TASK_DRAFT_V1.localInstanceKey, configuration: INTERNAL_TASK_DRAFT_V1.configuration,
          instance: { ...basis.instance.instance, source: INTERNAL_TASK_SOURCE_V1 } },
        observation: { ...basis.observation, entryRef: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task-a') } } });
      // The surface component takes its render context as props; only the launch input matters to its body.
      const notes = <InternalTaskDetail {...({ launchInput } as unknown as Parameters<typeof InternalTaskDetail>[0])} />;
      const list = () => (
        <RelationList accessibilityLabel="Blocked by" testID="rel" entries={[]}
          add={{ label: 'Add a blocker', choices: [{ id: 'b', label: 'Fix totals' }], onAdd: () => undefined }} />
      );
      const story = (
        <View style={{ paddingHorizontal: 20 }}>
          <TriageTaskStory notes={notes} renderAgentStep={() => null}
            task={{ lead: null, controls: null, edit: { open: () => undefined, disabled: false }, form: null,
              relations: { blockedBy: { title: 'Blocked by', summary: 'None yet', list }, subTasks: null } }} />
        </View>
      );
      const reading = await mount(story, 683, ['Add a blocker'], true, {
        executeAction: () => new Promise(() => undefined),
      });
      const readingRow = reading.rect('rel.addRow');
      await act(async () => root?.unmount());
      root = null;
      host?.remove();
      const settled = await mount(story, 683, ['Add a blocker', 'Add notes…'], true, {
        executeAction: (async () => ({ status: 'applied', scope: { serverId: 'home-a', accountId: 'account-a' },
          todo: { id: 'task-a', title: 'Reviewed task', state: 'unstarted', done: false, createdAt: 1, updatedAt: 1 } })) as never,
      });
      expect(settled.textRects('Add notes…').length).toBe(1);
      expect(Math.abs(settled.rect('rel.addRow').top - readingRow.top)).toBeLessThanOrEqual(4);
    });

    // Delta check 33 D1: a detail's body (its pills, tabs and story) started 4 px left of its title and facts line.
    // The body stands on the title's edge, the page text edge, beside a list and pushed alike.
    it.each([false, true])("starts a detail's body on its title's edge (pushed: %s)", async (pushed) => {
      const { PushedDetailHeader, DetailsPaneBody } = await import('../../../../../../packages/plugin-ui/src/components/DetailsPane');
      const { HAPPIER_PAGE_METRICS } = await import('@happier-dev/plugin-ui/components');
      const { HappierColumnEdgeContext } =
        await import('../../../../../../packages/plugin-ui/src/presentation/layout/columnEdge');
      const TITLE = 'Approval sheet loses the wrapped command';
      // A pushed detail is the page: its column already draws the page's sheet edge.
      const columnEdge = pushed ? HAPPIER_PAGE_METRICS.sheetInsetPx : 0;
      const layout = await mount(
        <View style={{ paddingHorizontal: columnEdge }}>
          <HappierColumnEdgeContext.Provider value={columnEdge}>
            <PushedDetailHeader placement="story" title={TITLE} subtitle={['Happier tasks', 'You opened last month']}
              subtitleLeading={<View testID="source" style={{ width: 16, height: 16 }} />} onClose={() => {}} testID="story" />
            <DetailsPaneBody inset><View testID="body-first" style={{ height: 28, width: 74 }} /></DetailsPaneBody>
          </HappierColumnEdgeContext.Provider>
        </View>,
        683,
        [TITLE.split(' ')[0]!],
      );
      const column = layout.rect('column');
      const body = layout.rect('body-first');
      expect(Math.round(body.left - column.left)).toBe(HAPPIER_PAGE_METRICS.pageTextInsetPx);
      expect(Math.abs(layout.rect('source').left - body.left)).toBeLessThanOrEqual(1);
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
