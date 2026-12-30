import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Own testkit modules, not the barrel: the barrel binds the real transports before the Home boundaries exist. */
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { homePlansFixture, homeGovernanceProjectionFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import {
  homePlanLimitPath,
  homePlansEditorPreviewFixture,
  homePlansEditorReadFixture,
} from '@/dev/testkit/fixtures/homePlansEditorFixtures';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { collectRenderedTestIds } from '@/dev/testkit/render/collectRenderedTestIds';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { SheetDismissProvider } from '@/modal/components/card/sheetDragDismiss';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type ShownModal = Readonly<{
  component: React.ComponentType<Record<string, unknown>>;
  props: Record<string, unknown>;
}>;
const modal = vi.hoisted(() => ({
  show: null as null | { mock: { calls: unknown[][] }; mockClear: () => void },
}));

installSettingsViewCommonModuleMocks({
  storage: 'real',
  text: async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    const { en } = await import('@/text/translations/homeGovernanceTranslations.shared');
    const base = createTextModuleMock();
    return createTextModuleMock({ translate: (key, params) => {
      if (key === 'homeGovernance.plansEditor.review.keepsWaiting') return en.plansEditor.review.keepsWaiting(params as { date: string });
      if (key === 'homeGovernance.plansEditor.waiting.body') return en.plansEditor.waiting.body;
      return base.t(key, params);
    } });
  },
  router: async () => ({
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
    useNavigation: () => ({ setOptions: vi.fn() }),
    useLocalSearchParams: () => ({}),
  }),
  // The modal host is the presentation boundary: the page hands it the review sheet, which these cases render themselves.
  modal: async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    const mock = createModalModuleMock({ confirmResult: true });
    modal.show = mock.spies.show as never;
    return mock.module;
  },
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { resetServerFeaturesClientForTests } =
  await import('@/sync/api/capabilities/serverFeaturesClient');
const { resetHomeGovernanceEngineForTests } =
  await import('@/sync/engine/home/governance/homeGovernanceEngine');
const { homePlansEditorRead } =
  await import('@/sync/engine/home/governance/homePlansEditorRead');
const { createServerAccountScope } =
  await import('@/sync/domains/scope/serverAccountScope');
// Import the real screen at collection, after the boundaries: a cold import inside a test body can outlast it.
const { HomeAdministrationPlansScreen } =
  await import('./HomeAdministrationPlansScreen');

const GOVERNANCE_PATH = '/v1/home/governance/get';
const READ_PATH = '/v1/home/plans/editor/read';
const PREVIEW_PATH = '/v1/home/plans/editor/preview';
const APPLY_PATH = '/v1/home/plans/editor/apply';
const ACCOUNT = 'account-ada';

const PRO_PINS = homePlanLimitPath('pro', 'pinnedSessions');
const PLUS_PINS = homePlanLimitPath('plus', 'pinnedSessions');
const PLUS_FILES = homePlanLimitPath('plus', 'artifactStorageBytes');
const PRO_SESSIONS = homePlanLimitPath('pro', 'sessionRetentionDays');
const PRO_TOOL_OUTPUTS = homePlanLimitPath('pro', 'toolOutputRetentionDays');
const PRO_MONITORS = homePlanLimitPath('pro', 'includedServerMonitors');

/** The lab's story: four limits changed earlier. */
const OVERRIDES = {
  [PLUS_PINS]: 150,
  [PLUS_FILES]: 10_000_000_000,
  [PRO_TOOL_OUTPUTS]: 120,
  graceDays: 60,
};
const COUNTED = homePlansEditorPreviewFixture({
  affectedAccounts: 266,
  plans: [
    {
      planId: 'pro',
      changedLimits: ['includedServerMonitors'],
      affectedAccounts: 266,
      affectedTeams: 14,
    },
  ],
  alwaysOn: {
    enrolled: 512,
    serversOver: 0,
    configured: 2140,
    monitorsOver: 96,
  },
});

async function addHome(
  options: Readonly<{ paid?: boolean; owner?: boolean; catalogue?: boolean }> = {},
): Promise<string> {
  const home = await harness.addHome({
    name: 'Happier Cloud',
    serverUrl: 'https://cloud.example',
    accountId: ACCOUNT,
    plansEnabled: true,
    paidPlansEnabled: options.paid ?? true,
  });
  const projection = homeGovernanceProjectionFixture();
  harness.answer(home, GOVERNANCE_PATH, {
    body:
      options.owner === false
        ? {
            ...projection,
            viewer: { ...projection.viewer, homeRole: 'admin' },
            capabilities: {
              ...projection.capabilities,
              manageHomeSettings: false,
            },
          }
        : projection,
  });
  const catalogue = homePlansFixture(options.catalogue === false ? { planIds: [] } : undefined);
  harness.answer(home, '/v1/plans', {
    body: options.paid === false
      ? { ...catalogue, plans: catalogue.plans.map((plan) => ({ ...plan, prices: [] })) }
      : catalogue,
  });
  return home;
}

type Screen = Awaited<ReturnType<typeof renderScreen>>;
const ids = (screen: Screen) => collectRenderedTestIds(screen.tree.toJSON());
type TextNode = Readonly<{ children: ReadonlyArray<TextNode | string> }>;
/** The words a person reads under one element. */
function textOf(screen: Screen, testID: string): string {
  const read = (node: TextNode): string =>
    node.children.map((child) => (typeof child === 'string' ? child : read(child))).join('');
  const node = screen.findByTestId(testID);
  return node ? read(node) : '';
}
const cellId = (path: string) => `home-plans-cell:${path}`;

async function renderPlans(serverId: string): Promise<Screen> {
  resetHomeGovernanceEngineForTests();
  return renderScreen(<HomeAdministrationPlansScreen serverId={serverId} />);
}

async function renderLoaded(serverId: string): Promise<Screen> {
  const screen = await renderPlans(serverId);
  await waitForHomeGovernance(() =>
    expect(ids(screen)).toContain(cellId(PRO_MONITORS)),
  );
  return screen;
}

/** The cell's field as a person meets it: what it holds, what it stands for when empty, whether it can be typed in. */
function field(screen: Screen, path: string) {
  const input = screen.tree.root.findAll(
    (node) =>
      node.props?.testID === cellId(path) &&
      typeof node.props?.onChangeText === 'function',
  )[0]!;
  return input.props as Readonly<{
    value: string;
    placeholder?: string;
    editable?: boolean;
    onChangeText: (text: string) => void;
  }>;
}

async function type(screen: Screen, path: string, text: string) {
  await act(async () => {
    field(screen, path).onChangeText(text);
  });
}

const inputs = (path: string) =>
  harness.requestsFor(path).map((request) => request.input);
const editorRequests = () =>
  [READ_PATH, PREVIEW_PATH, APPLY_PATH].flatMap((path) =>
    harness.requestsFor(path),
  );

/** The review sheet the page handed to the modal host, rendered as that host would with its own chrome callbacks. */
async function openReview(screen: Screen, isBottomSheet = false) {
  await screen.pressByTestIdAsync('home-plans-review');
  const shown = modal.show!.mock.calls.at(-1)?.[0] as ShownModal | undefined;
  if (!shown) throw new Error('the page opened no review sheet');
  const onClose = vi.fn();
  const setChrome = vi.fn();
  const Sheet = shown.component;
  const withModalPresentation = (child: React.ReactElement) => (
    <SheetDismissProvider isBottomSheet={isBottomSheet} onDismiss={onClose}>
      {child}
    </SheetDismissProvider>
  );
  const sheet = await renderScreen(
    withModalPresentation(<Sheet {...shown.props} onClose={onClose} setChrome={setChrome} />),
  );
  const footerPress = async (testID: string) => {
    const footer = setChrome.mock.calls.at(-1)?.[0]
      ?.footer as React.ReactElement;
    const rendered = await renderScreen(withModalPresentation(footer));
    const button = rendered.findByTestId(testID);
    if (!button) throw new Error(`the sheet's footer has no ${testID}`);
    const disabled = button.props.disabled === true;
    if (!disabled)
      await act(async () => {
        button.props.onPress();
      });
    await rendered.unmount();
    return { disabled };
  };
  /** The actions the sheet's footer offers right now. */
  const footerIds = async () => {
    const footer = setChrome.mock.calls.at(-1)?.[0]?.footer as React.ReactElement;
    const rendered = await renderScreen(withModalPresentation(footer));
    const found = collectRenderedTestIds(rendered.tree.toJSON());
    await rendered.unmount();
    return found;
  };
  return {
    sheet,
    onClose,
    primary: () => footerPress('home-plans-review-primary'),
    footerIds,
  };
}

beforeEach(async () => {
  const { resetHomeGovernanceSnapshotsForTests } =
    await import('@/sync/store/home/governance/homeGovernanceSnapshots');
  resetHomeGovernanceSnapshotsForTests();
  resetServerFeaturesClientForTests();
  await harness.reset();
  modal.show?.mockClear();
});

afterEach(() => {
  standardCleanup();
});

describe('HomeAdministrationPlansScreen', () => {
  it('reviews paid subscriber caps from the Home projection without applying them', async () => {
    const home = await addHome();
    const paths = ['plans.plus.maxActiveSubscribers',
      'plans.pro.maxActiveSubscribers', 'teams.maxActiveSubscribers'];
    harness.answer(home, READ_PATH, { body: homePlansEditorReadFixture() });
    harness.answer(home, PREVIEW_PATH, { body: COUNTED });
    const screen = await renderLoaded(home);

    expect(ids(screen)).toEqual(expect.arrayContaining(paths.map(cellId)));
    await type(screen, paths[1]!, '0');
    await type(screen, paths[2]!, '12');
    const { sheet } = await openReview(screen);

    await waitForHomeGovernance(() => expect(inputs(PREVIEW_PATH)).toEqual([{
      changes: [{ path: paths[1], value: 0 }, { path: paths[2], value: 12 }],
    }]));
    expect(ids(sheet)).toContain('home-plans-review-plan:pro-subscriberCap');
    expect(ids(sheet)).toContain('home-plans-review-team-teamSubscriberCap');
    expect(inputs(APPLY_PATH)).toEqual([]);
    await sheet.unmount();
  });

  it('reads the limits once for an owner of a Home that sells plans, defaults standing as placeholders and overrides as values', async () => {
    const home = await addHome();
    harness.answer(home, READ_PATH, {
      body: homePlansEditorReadFixture({ overrides: OVERRIDES }),
    });
    const screen = await renderLoaded(home);

    expect(inputs(READ_PATH)).toEqual([{}]);
    // A default is what the empty field stands for; an override is an entered value.
    expect(field(screen, PRO_SESSIONS)).toMatchObject({
      value: '',
      placeholder: '365',
    });
    expect(field(screen, PLUS_PINS)).toMatchObject({ value: '150' });
    // Storage is kept in bytes and edited in GB.
    expect(field(screen, PLUS_FILES)).toMatchObject({ value: '10' });
    expect(field(screen, 'graceDays')).toMatchObject({ value: '60' });
    // Only an overridden limit offers its reset.
    expect(ids(screen)).toEqual(
      expect.arrayContaining([
        `${cellId(PLUS_PINS)}.reset`,
        `${cellId('graceDays')}.reset`,
        'home-plans-reset-all',
      ]),
    );
    expect(ids(screen)).not.toContain(`${cellId(PRO_SESSIONS)}.reset`);
    // Hosted Homes are not offered: the contract's field has no row.
    expect(ids(screen).some((id) => id.includes('hostedHomesMax'))).toBe(false);
    // Nothing is staged, so nothing to review or discard.
    expect(ids(screen)).not.toContain('home-plans-review');
  });

  it('offers no reset where every limit is on its default', async () => {
    const home = await addHome();
    harness.answer(home, READ_PATH, { body: homePlansEditorReadFixture() });
    const screen = await renderLoaded(home);

    expect(ids(screen)).not.toContain('home-plans-reset-all');
    expect(ids(screen).some((id) => id.endsWith('.reset'))).toBe(false);
  });

  it('opens the direct Plans address for an owner of a Home with unpriced plans', async () => {
    const home = await addHome({ paid: false });
    harness.answer(home, READ_PATH, { body: homePlansEditorReadFixture() });
    const screen = await renderLoaded(home);
    expect(field(screen, PRO_PINS)).toBeDefined();
  });

  it('opens the editor when only the plan list could not be read', async () => {
    const home = await addHome({ paid: false });
    harness.answer(home, '/v1/plans', { status: 503, body: { error: 'unavailable' } });
    harness.answer(home, READ_PATH, { body: homePlansEditorReadFixture() });
    const screen = await renderLoaded(home);
    expect(field(screen, PRO_PINS)).toBeDefined();
    expect(ids(screen)).not.toContain('home-plans-unavailable');
  });

  it('does not open a plan editor for a Home with only basic limits', async () => {
    const home = await addHome({ paid: false, catalogue: false });
    const screen = await renderPlans(home);
    await waitForHomeGovernance(() =>
      expect(ids(screen)).toContain('home-plans-unavailable'),
    );

    expect(editorRequests()).toHaveLength(0);
  });

  it.each([
    { paid: true, catalogue: true },
    { paid: false, catalogue: true },
    { paid: false, catalogue: false },
  ])('refuses the direct Plans address for an admin (paid=$paid, catalogue=$catalogue)', async (mode) => {
    const home = await addHome({ ...mode, owner: false });
    const screen = await renderPlans(home);
    await waitForHomeGovernance(() =>
      expect(ids(screen)).toContain('home-plans-forbidden'),
    );

    expect(editorRequests()).toHaveLength(0);
  });

  it('previews exactly an edit and a per-field reset, and writes nothing before Apply', async () => {
    const home = await addHome();
    harness.answer(home, READ_PATH, {
      body: homePlansEditorReadFixture({ overrides: OVERRIDES }),
    });
    harness.answer(home, PREVIEW_PATH, { body: COUNTED });
    const screen = await renderLoaded(home);

    await type(screen, PRO_MONITORS, '20');
    await screen.pressByTestIdAsync(`${cellId(PLUS_PINS)}.reset`);
    // Typing a limit back to what the Home already has is not a change.
    await type(screen, PRO_TOOL_OUTPUTS, '90');
    await type(screen, PRO_TOOL_OUTPUTS, '120');
    expect(editorRequests().map((request) => request.input)).toEqual([{}]);

    const { sheet } = await openReview(screen);
    await waitForHomeGovernance(() =>
      expect(ids(sheet)).toContain('home-plans-review-reach:pro'),
    );

    expect(inputs(PREVIEW_PATH)).toEqual([
      {
        changes: [
          { path: PLUS_PINS, reset: true },
          { path: PRO_MONITORS, value: 20 },
        ],
      },
    ]);
    expect(harness.requestsFor(APPLY_PATH)).toHaveLength(0);
    await sheet.unmount();
  });

  it('previews Reset all as one staged change, with an edit made on top of it', async () => {
    const home = await addHome();
    harness.answer(home, READ_PATH, {
      body: homePlansEditorReadFixture({ overrides: OVERRIDES }),
    });
    harness.answer(home, PREVIEW_PATH, { body: COUNTED });
    const screen = await renderLoaded(home);

    await screen.pressByTestIdAsync('home-plans-reset-all');
    // Each overridden limit shows the default it returns to.
    expect(field(screen, PLUS_PINS)).toMatchObject({
      value: '',
      placeholder: '500',
    });
    await type(screen, PRO_PINS, '750');

    const { sheet } = await openReview(screen);
    await waitForHomeGovernance(() =>
      expect(inputs(PREVIEW_PATH)).toHaveLength(1),
    );

    // The Home gets a reset for each limit the review names, not its full reset.
    const [input] = inputs(PREVIEW_PATH) as { changes: unknown[] }[];
    expect(Object.keys(input!)).toEqual(['changes']);
    expect(input!.changes).toHaveLength(5);
    expect(input!.changes).toEqual(expect.arrayContaining([
      { path: PRO_PINS, value: 750 },
      ...Object.keys(OVERRIDES).map((path) => ({ path, reset: true })),
    ]));
    await sheet.unmount();
  });

  it('discards staged edits without asking the Home anything', async () => {
    const home = await addHome();
    harness.answer(home, READ_PATH, {
      body: homePlansEditorReadFixture({ overrides: OVERRIDES }),
    });
    const screen = await renderLoaded(home);

    await type(screen, PRO_MONITORS, '20');
    const { runGuardedNavigation } = await import('@/utils/navigation/runGuardedNavigation');
    const { Modal } = await import('@/modal');
    vi.mocked(Modal.alert).mockImplementationOnce((_title, _message, buttons) => {
      buttons?.find((button) => button.style === 'destructive')?.onPress?.();
    });
    const leave = vi.fn();
    await act(async () => { await runGuardedNavigation(leave); });
    expect(leave).toHaveBeenCalledOnce();

    expect(field(screen, PRO_MONITORS)).toMatchObject({
      value: '',
      placeholder: '25',
    });
    expect(ids(screen)).not.toContain('home-plans-review');
    expect(editorRequests().map((request) => request.input)).toEqual([{}]);
  });

  it('applies now against the revision it read, with no date, and shows the limits the Home answers with', async () => {
    const home = await addHome();
    harness.answer(home, READ_PATH, {
      body: homePlansEditorReadFixture({ revision: 7, overrides: OVERRIDES }),
    });
    harness.answer(home, PREVIEW_PATH, { body: COUNTED });
    harness.answer(home, APPLY_PATH, {
      body: homePlansEditorReadFixture({
        revision: 8,
        overrides: { ...OVERRIDES, [PRO_MONITORS]: 20 },
      }),
    });
    const screen = await renderLoaded(home);
    await type(screen, PRO_MONITORS, '20');

    const { sheet, onClose, primary } = await openReview(screen);
    await waitForHomeGovernance(() =>
      expect(ids(sheet)).toContain('home-plans-review-reach:pro'),
    );
    await primary();
    await waitForHomeGovernance(() => expect(onClose).toHaveBeenCalled());

    expect(inputs(APPLY_PATH)).toEqual([
      { expectedRevision: 7, changes: [{ path: PRO_MONITORS, value: 20 }] },
    ]);
    // The page holds the Home's answer: the limit is an override now and nothing is staged.
    await waitForHomeGovernance(() =>
      expect(ids(screen)).toContain(`${cellId(PRO_MONITORS)}.reset`),
    );
    expect(field(screen, PRO_MONITORS)).toMatchObject({ value: '20' });
    expect(ids(screen)).not.toContain('home-plans-review');
    await sheet.unmount();
  });

  it('shows the pin limit from the preview and keeps the existing schedule when applying now', async () => {
    const home = await addHome();
    const effectiveAt = '2099-02-01T00:00:00.000Z';
    harness.answer(home, READ_PATH, { body: homePlansEditorReadFixture({
      revision: 7, scheduled: { effectiveAt, overrides: { [PRO_MONITORS]: 20 } },
    }) });
    const result = homePlansEditorReadFixture({
      revision: 8,
      overrides: { [PRO_PINS]: 1000 },
      scheduled: { effectiveAt, overrides: { [PRO_PINS]: 1000, [PRO_MONITORS]: 20 } },
    });
    harness.answer(home, PREVIEW_PATH, { body: { ...COUNTED, candidate: result.effective } });
    harness.answer(home, APPLY_PATH, { body: result });
    const screen = await renderLoaded(home);
    await type(screen, PRO_PINS, '1500');

    const { sheet, onClose, primary } = await openReview(screen);
    await waitForHomeGovernance(() => expect(ids(sheet)).toContain('home-plans-review-reach:pro'));
    expect(textOf(sheet, 'home-plans-review-plan:pro')).toMatch(/1[,. ]?000/);
    expect(textOf(sheet, 'home-plans-review-plan:pro')).not.toMatch(/1[,. ]?500/);
    expect(textOf(sheet, 'home-plans-review-keeps-waiting')).toContain('stays in place');
    await primary();
    await waitForHomeGovernance(() => expect(onClose).toHaveBeenCalled());
    expect(inputs(APPLY_PATH)).toEqual([
      { expectedRevision: 7, changes: [{ path: PRO_PINS, value: 1500 }] },
    ]);
    expect(ids(screen)).toContain('home-plans-waiting');
    expect(textOf(screen, 'home-plans-waiting')).toContain('Applying changes now keeps this date');
    expect(field(screen, PRO_PINS)).toMatchObject({ value: '1,000' });
    await sheet.unmount();
  });

  it('schedules for 00:00 UTC of the picked day', async () => {
    const home = await addHome();
    harness.answer(home, READ_PATH, {
      body: homePlansEditorReadFixture({ revision: 7, overrides: OVERRIDES }),
    });
    harness.answer(home, PREVIEW_PATH, { body: COUNTED });
    harness.answer(home, APPLY_PATH, {
      body: homePlansEditorReadFixture({
        revision: 8,
        overrides: OVERRIDES,
        scheduled: {
          effectiveAt: '2099-02-01T00:00:00.000Z',
          overrides: { ...OVERRIDES, [PRO_MONITORS]: 20 },
        },
      }),
    });
    const screen = await renderLoaded(home);
    await type(screen, PRO_MONITORS, '20');

    const { sheet, onClose, primary } = await openReview(screen);
    await waitForHomeGovernance(() =>
      expect(ids(sheet)).toContain('home-plans-review-reach:pro'),
    );
    await sheet.pressByTestIdAsync('home-plans-review-when:date');
    // No day picked yet: nothing can be scheduled.
    expect((await primary()).disabled).toBe(true);
    const date = sheet.tree.root.findAll(
      (node) =>
        node.props?.testID === 'home-plans-review-date-date-input' &&
        typeof node.props?.onChangeText === 'function',
    )[0]!;
    await act(async () => {
      date.props.onChangeText('2099-02-01');
    });
    await primary();
    await waitForHomeGovernance(() => expect(onClose).toHaveBeenCalled());

    expect(inputs(APPLY_PATH)).toEqual([
      {
        expectedRevision: 7,
        changes: [{ path: PRO_MONITORS, value: 20 }],
        effectiveAt: '2099-02-01T00:00:00.000Z',
      },
    ]);
    // The limit keeps today's value and the page says a change is waiting.
    await waitForHomeGovernance(() =>
      expect(ids(screen)).toContain('home-plans-waiting'),
    );
    expect(field(screen, PRO_MONITORS)).toMatchObject({
      value: '',
      placeholder: '25',
    });
    await sheet.unmount();
  });

  it.each([
    { layout: 'desktop dialog', isBottomSheet: false },
    { layout: 'phone sheet', isBottomSheet: true },
  ])('keeps the edits in the $layout after a stale revision and applies them against the refreshed limits', async ({ isBottomSheet }) => {
    const home = await addHome();
    harness.answer(home, READ_PATH, {
      body: homePlansEditorReadFixture({ revision: 7, overrides: OVERRIDES }),
    });
    harness.answer(home, PREVIEW_PATH, { body: COUNTED });
    harness.answer(home, APPLY_PATH, {
      status: 409,
      body: { error: 'home_settings_revision_conflict' },
    });
    const screen = await renderLoaded(home);
    await type(screen, PRO_MONITORS, '20');

    const { sheet, onClose, primary } = await openReview(screen, isBottomSheet);
    await waitForHomeGovernance(() =>
      expect(ids(sheet)).toContain('home-plans-review-reach:pro'),
    );
    await primary();
    await waitForHomeGovernance(() =>
      expect(ids(sheet)).toContain('home-plans-review-stale'),
    );
    expect(inputs(APPLY_PATH)).toEqual([{
      expectedRevision: 7,
      changes: [{ path: PRO_MONITORS, value: 20 }],
    }]);
    expect(onClose).not.toHaveBeenCalled();
    expect(field(screen, PRO_MONITORS)).toMatchObject({ value: '20' });

    // Read again: the newer limits, the same edits counted against them.
    harness.answer(home, READ_PATH, {
      body: homePlansEditorReadFixture({
        revision: 9,
        overrides: { ...OVERRIDES, [PRO_PINS]: 600 },
      }),
    });
    harness.answer(home, APPLY_PATH, {
      body: homePlansEditorReadFixture({
        revision: 10,
        overrides: { ...OVERRIDES, [PRO_PINS]: 600, [PRO_MONITORS]: 20 },
      }),
    });
    await primary();
    await waitForHomeGovernance(() =>
      expect(ids(sheet)).not.toContain('home-plans-review-stale'),
    );
    await waitForHomeGovernance(() =>
      expect(inputs(PREVIEW_PATH)).toHaveLength(2),
    );
    expect(inputs(PREVIEW_PATH)[1]).toEqual({
      changes: [{ path: PRO_MONITORS, value: 20 }],
    });
    expect(field(screen, PRO_PINS)).toMatchObject({ value: '600' });
    expect(field(screen, PRO_MONITORS)).toMatchObject({ value: '20' });

    await waitForHomeGovernance(() =>
      expect(ids(sheet)).toContain('home-plans-review-reach:pro'),
    );
    await primary();
    await waitForHomeGovernance(() => expect(onClose).toHaveBeenCalled());
    expect(inputs(APPLY_PATH).at(-1)).toEqual({
      expectedRevision: 9,
      changes: [{ path: PRO_MONITORS, value: 20 }],
    });
    await sheet.unmount();
  });

  it('blocks the review while a limit holds a value the plans cannot take, and says which', async () => {
    const home = await addHome();
    harness.answer(home, READ_PATH, {
      body: homePlansEditorReadFixture({ overrides: OVERRIDES }),
    });
    const screen = await renderLoaded(home);

    // Retention is at least a day.
    await type(screen, PRO_SESSIONS, '0');

    expect(ids(screen)).toContain(`${cellId(PRO_SESSIONS)}.error`);
    expect(screen.findByTestId('home-plans-review')?.props.disabled).toBe(true);
    await screen.pressByTestIdAsync('home-plans-review').catch(() => undefined);
    expect(modal.show!.mock.calls).toHaveLength(0);
    expect(harness.requestsFor(PREVIEW_PATH)).toHaveLength(0);

    await type(screen, PRO_SESSIONS, '180');
    expect(ids(screen)).not.toContain(`${cellId(PRO_SESSIONS)}.error`);
    expect(screen.findByTestId('home-plans-review')?.props.disabled).not.toBe(
      true,
    );
  });

  it('offers only Try again when the Home could not count who a change reaches', async () => {
    const home = await addHome();
    harness.answer(home, READ_PATH, {
      body: homePlansEditorReadFixture({ overrides: OVERRIDES }),
    });
    harness.answer(home, PREVIEW_PATH, {
      body: homePlansEditorPreviewFixture('unavailable'),
    });
    const screen = await renderLoaded(home);
    await type(screen, PRO_MONITORS, '20');

    const { sheet, primary } = await openReview(screen);
    await waitForHomeGovernance(() =>
      expect(ids(sheet)).toContain('home-plans-review-unavailable'),
    );
    // Nothing is applied without the count.
    harness.answer(home, PREVIEW_PATH, { body: COUNTED });
    // Without the Home's count the line still names the value that was typed.
    expect(textOf(sheet, 'home-plans-review-plan:pro')).not.toContain('—');
    await primary();
    await waitForHomeGovernance(() =>
      expect(ids(sheet)).toContain('home-plans-review-reach:pro'),
    );

    expect(inputs(PREVIEW_PATH)).toHaveLength(2);
    expect(harness.requestsFor(APPLY_PATH)).toHaveLength(0);
    await sheet.unmount();
  });

  it.each(['invalid_plan_change', 'invalid_plan_limit', 'invalid_plan_field'] as const)(
    'returns to the page with the edits kept and the refusal in words when the preview answers %s',
    async (code) => {
      const home = await addHome();
      harness.answer(home, READ_PATH, { body: homePlansEditorReadFixture({ overrides: OVERRIDES }) });
      harness.answer(home, PREVIEW_PATH, { status: 400, body: { error: code } });
      const screen = await renderLoaded(home);
      await type(screen, PRO_MONITORS, '20');

      const { sheet, onClose } = await openReview(screen);
      await waitForHomeGovernance(() => expect(onClose).toHaveBeenCalled());

      await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-plans-rejected'));
      // The Home's own refusal, as the failure label owner words it.
      expect(textOf(screen, 'home-plans-rejected')).toBe('homeGovernance.plansEditor.refused.invalidValues');
      expect(screen.getTextContent()).not.toContain(code);
      expect(field(screen, PRO_MONITORS)).toMatchObject({ value: '20' });
      await sheet.unmount();
    },
  );

  it.each([
    ['invalid_plan_limit', 'homeGovernance.plansEditor.refused.invalidValues'],
    ['invalid_plan_field', 'homeGovernance.plansEditor.refused.invalidValues'],
    ['invalid_plan_change', 'homeGovernance.plansEditor.refused.invalidValues'],
    ['invalid_effective_at', 'homeGovernance.plansEditor.refused.invalidDate'],
  ] as const)('says %s in its own words under the staged edits when Apply is refused', async (code, words) => {
    const home = await addHome();
    harness.answer(home, READ_PATH, { body: homePlansEditorReadFixture({ overrides: OVERRIDES }) });
    harness.answer(home, PREVIEW_PATH, { body: COUNTED });
    harness.answer(home, APPLY_PATH, { status: 400, body: { error: code } });
    const screen = await renderLoaded(home);
    await type(screen, PRO_MONITORS, '20');

    const { sheet, onClose, primary } = await openReview(screen);
    await waitForHomeGovernance(() => expect(ids(sheet)).toContain('home-plans-review-reach:pro'));
    await primary();
    await waitForHomeGovernance(() => expect(onClose).toHaveBeenCalled());

    await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-plans-rejected'));
    expect(textOf(screen, 'home-plans-rejected')).toBe(words);
    expect(screen.getTextContent()).not.toContain(code);
    // Nothing was applied and the edit is still staged.
    expect(field(screen, PRO_MONITORS)).toMatchObject({ value: '20' });
    expect(ids(screen)).toContain('home-plans-review');
    await sheet.unmount();
  });

  it('keeps the review open to schedule a reduction after the Home requires notice', async () => {
    const home = await addHome();
    harness.answer(home, READ_PATH, { body: homePlansEditorReadFixture({ overrides: OVERRIDES }) });
    harness.answer(home, PREVIEW_PATH, { body: COUNTED });
    harness.answer(home, APPLY_PATH, { status: 400, body: { error: 'plan_lowering_notice_required' } });
    const screen = await renderLoaded(home);
    await type(screen, PRO_MONITORS, '20');

    const { sheet, onClose, primary } = await openReview(screen);
    await waitForHomeGovernance(() => expect(ids(sheet)).toContain('home-plans-review-reach:pro'));
    await primary();
    await waitForHomeGovernance(() => expect(textOf(sheet, 'home-plans-review-message'))
      .toBe('homeGovernance.plansEditor.refused.loweringNotice'));
    expect(onClose).not.toHaveBeenCalled();
    await sheet.unmount();
  });

  it('says the deployment fixes the limits, with only Close, when the Home refuses Apply for that reason', async () => {
    const home = await addHome();
    harness.answer(home, READ_PATH, { body: homePlansEditorReadFixture({ overrides: OVERRIDES }) });
    harness.answer(home, PREVIEW_PATH, { body: COUNTED });
    harness.answer(home, APPLY_PATH, { status: 409, body: { error: 'plans_overrides_deployment_locked' } });
    const screen = await renderLoaded(home);
    await type(screen, PRO_MONITORS, '20');

    const { sheet, onClose, primary, footerIds } = await openReview(screen);
    await waitForHomeGovernance(() => expect(ids(sheet)).toContain('home-plans-review-reach:pro'));
    await primary();
    await waitForHomeGovernance(() => expect(ids(sheet)).toContain('home-plans-review-locked'));

    // The lock card, not the generic refusal; the key is named as a key and the Home's code is never printed.
    expect(ids(sheet)).not.toContain('home-plans-review-message');
    expect(ids(sheet)).toContain('home-plans-review-locked-key');
    expect(sheet.getTextContent()).toContain('homeGovernance.plansEditor.locked.body');
    expect(sheet.getTextContent()).not.toContain('plans_overrides_deployment_locked');
    // Nothing here can succeed, so the sheet offers no When and no primary: only Close.
    expect(ids(sheet).some((id) => id.startsWith('home-plans-review-when'))).toBe(false);
    const footer = await footerIds();
    expect(footer).toContain('home-plans-review-close');
    expect(footer).not.toContain('home-plans-review-primary');
    // The sheet stays until the person closes it, and the edit is still staged on the page.
    expect(onClose).not.toHaveBeenCalled();
    expect(field(screen, PRO_MONITORS)).toMatchObject({ value: '20' });
    await sheet.unmount();
  });

  it('keeps the limits it last read, read-only, when a later read fails', async () => {
    const home = await addHome();
    harness.answer(home, READ_PATH, {
      body: homePlansEditorReadFixture({ overrides: OVERRIDES }),
    });
    const screen = await renderLoaded(home);
    expect(field(screen, PLUS_PINS).editable).not.toBe(false);

    harness.answer(home, READ_PATH, {
      status: 503,
      body: { error: 'unavailable' },
    });
    const scope = createServerAccountScope(home, ACCOUNT)!;
    await act(async () => {
      await homePlansEditorRead
        .refresh(homePlansEditorRead.targetFor(scope))
        .catch(() => undefined);
    });
    await waitForHomeGovernance(() =>
      expect(ids(screen)).toContain('home-plans-stale'),
    );

    expect(field(screen, PLUS_PINS)).toMatchObject({
      value: '150',
      editable: false,
    });
    expect(ids(screen)).not.toContain(`${cellId(PLUS_PINS)}.reset`);
    expect(ids(screen)).not.toContain('home-plans-reset-all');
  });

  it('says the limits could not be loaded, with a way to try again, when nothing was read', async () => {
    const home = await addHome();
    harness.answer(home, READ_PATH, {
      status: 503,
      body: { error: 'unavailable' },
    });
    const screen = await renderPlans(home);
    await waitForHomeGovernance(() =>
      expect(ids(screen)).toContain('home-plans-read-failed'),
    );

    harness.answer(home, READ_PATH, { body: homePlansEditorReadFixture() });
    await screen.pressByTestIdAsync('home-plans-retry');
    await waitForHomeGovernance(() =>
      expect(ids(screen)).toContain(cellId(PRO_MONITORS)),
    );
  });

  it('says the plans configuration cannot be read, with the key to fix and no retry, and shows no limits to edit', async () => {
    const home = await addHome();
    harness.answer(home, READ_PATH, { status: 409, body: { error: 'plans_config_invalid' } });
    const screen = await renderPlans(home);
    await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-plans-config-invalid'));

    expect(ids(screen)).toContain('home-plans-config-key');
    expect(screen.getTextContent()).toContain('homeGovernance.plansEditor.configInvalid.title');
    expect(screen.getTextContent()).not.toContain('plans_config_invalid');
    // The Home's own configuration is wrong: asking again would ask the same question.
    expect(ids(screen)).not.toContain('home-plans-retry');
    expect(ids(screen)).not.toContain('home-plans-read-failed');
    // No matrix, no reset and nothing to stage.
    expect(ids(screen).some((id) => id.startsWith('home-plans-cell:'))).toBe(false);
    expect(ids(screen)).not.toContain('home-plans-editor');
    expect(ids(screen)).not.toContain('home-plans-reset-all');
    expect(inputs(READ_PATH)).toEqual([{}]);
  });
});
