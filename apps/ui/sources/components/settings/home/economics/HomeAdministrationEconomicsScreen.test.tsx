import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { measuredStorageCost, measuredVoice, type HomeEconomicsAnalysisV1 } from '@happier-dev/protocol/home/economics';
import { HOME_ACCOUNT_PAGE_LIMIT_MAX_V1 } from '@happier-dev/protocol/home/governance';

/** Own testkit modules, not the barrel: the barrel binds the real transports before the Home boundaries exist. */
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { homeAccountRowFixture, homeGovernanceProjectionFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { collectRenderedTestIds } from '@/dev/testkit/render/collectRenderedTestIds';
import { pressTestInstanceAsync, renderScreen } from '@/dev/testkit/render/renderScreen';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

installSettingsViewCommonModuleMocks({
  storage: 'real',
  text: async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    const { en } = await import('@/text/translations/homeGovernanceTranslations.shared');
    const base = createTextModuleMock();
    return createTextModuleMock({ translate: (key, params) => {
      if (key === 'homeGovernance.economics.alertIncomparable') {
        return en.economics.alertIncomparable(params as { count: number });
      }
      if (key === 'homeGovernance.economics.alertIncomparableBody') return en.economics.alertIncomparableBody;
      return base.t(key, params);
    } });
  },
  router: async () => ({
    useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
    useNavigation: () => ({ setOptions: vi.fn() }),
    useLocalSearchParams: () => ({}),
  }),
  modal: async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
      renderCustomModals: true,
      confirmResult: true,
    }).module,
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { resetServerFeaturesClientForTests } =
  await import('@/sync/api/capabilities/serverFeaturesClient');
const { Modal, ModalProvider } = await import('@/modal');
const { HomeAdministrationEconomicsScreen } =
  await import('./HomeAdministrationEconomicsScreen');

const GOVERNANCE_PATH = '/v1/home/governance/get';
const PERIOD_PATH = '/v1/home/economics/overview';
const ANALYSIS_PATH = '/v1/home/economics/analysis';
/** 14 June 2027: June reads through today. */
const NOW = Date.UTC(2027, 5, 14, 9);

const JUNE = {
  revenue: [
    {
      currency: 'usd',
      grossCents: 926_460,
      feeCents: 92_140,
      netCents: 834_320,
      feeEstimated: true,
    },
  ],
  costs: {
      voiceCents: 90_000,
      analyticsCents: 0,
      growthCents: 0,
      alwaysOnCents: 0,
      sandboxCents: 0,
      storageCents: 41_450,
      relayCents: 0,
      resetsEstimatedCents: 0,
      totalCents: 131_450,
      measuredMask: 0,
  },
  fixedCosts: [
    {
      monthKey: '2027-06',
      category: 'Hosting',
      amountCents: 328_635,
      currency: 'usd',
    },
  ],
};

/** Signed loss order from the server. Highest cost and payer averages use the complete population. */
const RANKED = [
  { accountId: 'account-loss', costCents: 3_000, netRevenueCents: 700, paying: true, lossCents: 2_300, feeEstimated: false, measuredMask: 0 },
  { accountId: 'account-free', costCents: 400, netRevenueCents: 0, paying: false, lossCents: 400, feeEstimated: false, measuredMask: 0 },
  { accountId: 'account-even', costCents: 3_500, netRevenueCents: 3_500, paying: true, lossCents: 0, feeEstimated: false, measuredMask: 0 },
  { accountId: 'account-profit', costCents: 5_000, netRevenueCents: 6_000, paying: true, lossCents: -1_000, feeEstimated: false, measuredMask: 0 },
  ...Array.from({ length: 5 }, (_, index) => ({
    accountId: `account-small-${index}`, costCents: 200, netRevenueCents: 1_500, paying: true, lossCents: -1_300,
    feeEstimated: false, measuredMask: 0,
  })),
];
const BY_PLAN_ANALYSIS = {
  view: 'byPlan',
  groups: [{
    key: 'plus', observedAccounts: 12, accountsWithPositiveRevenue: 9,
    revenue: [{ currency: 'usd', grossCents: 9_000, feeCents: 900, netCents: 8_100, feeEstimated: false }],
    recordedCostCents: 2_000, costsPartial: true,
  }],
} satisfies HomeEconomicsAnalysisV1;
const ANALYSIS: Readonly<Record<string, HomeEconomicsAnalysisV1>> = {
  byPlan: BY_PLAN_ANALYSIS,
  cohorts: { view: 'cohorts', groups: [{
    key: '2027-05', observedAccounts: 4, accountsWithPositiveRevenue: 0, revenue: [], recordedCostCents: null, costsPartial: false,
  }] },
  accounts: {
    view: 'accounts',
    accounts: RANKED.map(row => ({ ...row, profile: homeAccountRowFixture(row.accountId).profile })),
    incomparableAccounts: 0,
  },
  alerts: { view: 'alerts', accountsAboveRevenue: 2, payingAccountsAboveRevenue: 1, incomparableAccounts: 0,
    accountsWithPartialCosts: 0, feesEstimated: false },
};

type RenderedNode = Readonly<{
  children: ReadonlyArray<RenderedNode | string>;
}>;
function textUnder(node: RenderedNode | null): string {
  if (!node) return '';
  return node.children
    .map((child) => (typeof child === 'string' ? child : textUnder(child)))
    .join('|');
}

async function addHome(
  capabilities: Readonly<Record<string, boolean>> = {},
): Promise<string> {
  const home = await harness.addHome({
    name: 'Happier Cloud',
    serverUrl: 'https://cloud.example',
  });
  const projection = homeGovernanceProjectionFixture();
  harness.answer(home, GOVERNANCE_PATH, {
    body: {
      ...projection,
      capabilities: { ...projection.capabilities, ...capabilities },
    },
  });
  return home;
}

async function renderEconomics(serverId: string, nowMs: number | null = NOW) {
  const { resetHomeGovernanceEngineForTests } =
    await import('@/sync/engine/home/governance/homeGovernanceEngine');
  resetHomeGovernanceEngineForTests();
  return renderScreen(
    <ModalProvider>
      <HomeAdministrationEconomicsScreen serverId={serverId} nowMs={nowMs ?? undefined} />
    </ModalProvider>,
  );
}

/** The field's own input: its testID also marks the wrapper that draws it. */
function typeInto(screen: Awaited<ReturnType<typeof renderEconomics>>, testID: string, text: string) {
  screen.tree.root
    .findAllByProps({ testID })
    .find((node) => typeof node.props.onChangeText === 'function')!
    .props.onChangeText(text);
}

const ids = (screen: Awaited<ReturnType<typeof renderEconomics>>) =>
  collectRenderedTestIds(screen.tree.toJSON());

/** Presses each control in turn once it is on the page. */
async function press(screen: Awaited<ReturnType<typeof renderEconomics>>, ...testIDs: string[]) {
  for (const testID of testIDs) {
    await waitForHomeGovernance(() => { expect(ids(screen)).toContain(testID); });
    await screen.pressByTestIdAsync(testID);
  }
}

beforeEach(async () => {
  const { resetHomeGovernanceSnapshotsForTests } =
    await import('@/sync/store/home/governance/homeGovernanceSnapshots');
  resetHomeGovernanceSnapshotsForTests();
  resetServerFeaturesClientForTests();
  await harness.reset();
});

afterEach(() => {
  Modal.hideAll();
  standardCleanup();
});

describe('HomeAdministrationEconomicsScreen', () => {
  it('shows the Home’s provisional revenue status for the selected period across tabs', async () => {
    const home = await addHome();
    harness.answer(home, PERIOD_PATH, { body: { ...JUNE, periodStatus: { open: false, pendingRevenue: true } } });
    harness.answer(home, ANALYSIS_PATH, { body: ANALYSIS.byPlan });
    const screen = await renderEconomics(home);
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-period-provisional');
      expect(ids(screen)).toContain('home-economics-statement');
    });
    await press(screen, 'home-economics-tab:byPlan');
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-by-plan-table');
      expect(ids(screen)).toContain('home-economics-period-provisional');
    });
  });

  it('shows cohort conversion and unavailable churn before exporting those cohorts', async () => {
    const home = await addHome();
    const exportPath = '/v1/home/economics/csv';
    harness.answer(home, PERIOD_PATH, { body: JUNE });
    harness.answer(home, ANALYSIS_PATH, { body: { view: 'cohorts', groups: [{
      key: '2027-06', observedAccounts: 1, accountsWithPositiveRevenue: 1,
      revenue: [], recordedCostCents: null, costsPartial: false,
      signupAccounts: 4, convertedAccounts: 1, churnedAccounts: null,
    }] } });
    harness.answer(home, exportPath, { status: 500, body: {} });
    const screen = await renderEconomics(home);
    await press(screen, 'home-economics-tab:cohorts');
    await waitForHomeGovernance(() => { expect(ids(screen)).toContain('home-economics-cohorts-table'); });
    const row = textUnder(screen.findByTestId('home-economics-cohorts-table'));
    expect(row).toContain('25%');
    expect(row).toContain('homeGovernance.economics.churnUnavailable');
    await press(screen, 'home-economics-export');
    expect(harness.requestsFor(exportPath).map(request => request.input)).toEqual([
      { fromDay: '2027-06-01', toDay: '2027-06-15', view: 'cohorts' },
    ]);
  });

  it('labels current-plan fallback and add-on rows separately from recorded plan revenue', async () => {
    const home = await addHome();
    harness.answer(home, PERIOD_PATH, { body: JUNE });
    const sample = BY_PLAN_ANALYSIS.groups[0]!;
    harness.answer(home, ANALYSIS_PATH, { body: { view: 'byPlan', groups: [
      { ...sample, key: 'plus', attribution: 'paymentPlan' },
      { ...sample, key: 'plus', attribution: 'currentPlan' },
      { ...sample, key: 'backup_vault', attribution: 'addOn' },
    ] } });
    const screen = await renderEconomics(home);
    await press(screen, 'home-economics-tab:byPlan');
    await waitForHomeGovernance(() => { expect(ids(screen)).toContain('home-economics-by-plan-table'); });
    const table = textUnder(screen.findByTestId('home-economics-by-plan-table'));
    expect(table).toContain('planSurface.currentPlan');
    expect(table).toContain('homeGovernance.economics.addOnBasis');
  });

  it('shows who started, ended and still pays by plan, and never reads an unrecorded month as zero', async () => {
    const home = await addHome();
    harness.answer(home, PERIOD_PATH, { body: JUNE });
    const paying = [
      { subject: 'account', planId: 'plus', started: 31, ended: 12, paying: 507 },
      { subject: 'team', planId: 'team', started: 3, ended: 1, paying: 48 },
    ];
    harness.answer(home, ANALYSIS_PATH, { select: (input) => ({ body: { ...BY_PLAN_ANALYSIS, subscriptions: {
      recordedSince: '2027-06', months: (input as { fromDay: string }).fromDay === '2027-06-01' ? [{ month: '2027-06', plans: paying }] : [],
    } } }) });
    const screen = await renderEconomics(home);
    await press(screen, 'home-economics-tab:byPlan');
    await waitForHomeGovernance(() => { expect(ids(screen)).toContain('home-economics-subscriptions-table'); });
    const table = textUnder(screen.findByTestId('home-economics-subscriptions-table'));
    for (const cell of ['Plus', '31', '12', '507', 'homeGovernance.teams', '48', 'homeGovernance.economics.colPayingNow']) {
      expect(table).toContain(cell);
    }

    const monthFilter = screen.tree.root.findAll((node) => node.props.filter?.testID === 'home-economics-month')[0]!.props.filter;
    await act(async () => monthFilter.onChange('2027-05'));
    await waitForHomeGovernance(() => { expect(ids(screen)).toContain('home-economics-subscriptions-empty'); });
    expect(ids(screen)).not.toContain('home-economics-subscriptions-table');
    expect(textUnder(screen.findByTestId('home-economics-subscriptions'))).toContain('homeGovernance.economics.subscriptionsNotRecordedTitle');
  });

  it('uses the loaded rates on a warm tab return and keeps them visible during a conflict retry', async () => {
    const home = await addHome();
    const ratesPath = '/v1/home/economics/rates/read';
    const costField = 'home-economics-rate:storageUsdPerGiBMonth';
    const reopen = ['home-economics-tab:costs', 'home-economics-costs-view:rates'];
    const rates = { v: 1, storageUsdPerGiBMonth: 2, voice: {
      inputPerMillionTokens: 1, cachedInputPerMillionTokens: 1, outputPerMillionTokens: 1,
      sttPerMinute: 0.1, ttsPerMillionCharacters: 3,
    } };
    const history = { versions: [{ version: 1, effectiveAt: '2027-06-01T10:00:00.000Z', rates }] };
    harness.answer(home, PERIOD_PATH, { body: JUNE });
    harness.answer(home, ratesPath, { body: history });
    const screen = await renderEconomics(home);
    expect(harness.requestsFor(ratesPath)).toHaveLength(0);
    await press(screen, ...reopen);
    await waitForHomeGovernance(() => expect(ids(screen)).toContain(costField));
    expect(harness.requestsFor(ratesPath)).toHaveLength(1);
    await press(screen, 'home-economics-tab:overview');
    await press(screen, ...reopen);
    await waitForHomeGovernance(() => expect(ids(screen)).toContain(costField));
    expect(harness.requestsFor(ratesPath)).toHaveLength(1);

    harness.answer(home, '/v1/home/economics/rates/apply', {
      status: 409, body: { error: 'operator_cost_rate_version_conflict' },
    });
    await act(async () => typeInto(screen, costField, '4.5'));
    const { Modal } = await import('@/modal');
    vi.mocked(Modal.alert).mockImplementationOnce((_title, _message, buttons) => {
      buttons?.find((button) => button.style === 'cancel')?.onPress?.();
    });
    await press(screen, 'home-economics-tab:overview');
    expect(screen.findByTestId(costField)?.props.value).toBe('4.5');
    await press(screen, 'home-economics-rates-save');
    await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-economics-rates-reload'));
    let release!: () => void;
    const response = new Promise<void>(resolve => { release = resolve; });
    harness.answer(home, ratesPath, { body: { versions: [...history.versions, {
      version: 2, effectiveAt: '2027-06-02T10:00:00.000Z', rates: { ...rates, storageUsdPerGiBMonth: 3 },
    }] }, respondAfter: response });
    try {
      await press(screen, 'home-economics-rates-reload');
      await waitForHomeGovernance(() => expect(harness.requestsFor(ratesPath)).toHaveLength(2));
      expect(ids(screen)).toContain(costField);
    } finally {
      await act(async () => { release(); });
    }
    await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-economics-rate-version:2'));
  });

  it('lets an owner save a new rate version against the version read from the Home', async () => {
    const home = await addHome();
    harness.answer(home, PERIOD_PATH, { body: JUNE });
    const rates = { v: 1, storageUsdPerGiBMonth: 2, voice: {
      inputPerMillionTokens: 1, cachedInputPerMillionTokens: 1, outputPerMillionTokens: 1,
      sttPerMinute: 0.1, ttsPerMillionCharacters: 3,
    } };
    const versions = [{ version: 1, effectiveAt: '2027-06-01T10:00:00.000Z', rates }];
    const applyPath = '/v1/home/economics/rates/apply';
    harness.answer(home, '/v1/home/economics/rates/read', { body: { versions } });
    harness.answer(home, applyPath, { body: { versions: [...versions, {
      version: 2, effectiveAt: '2027-06-14T09:00:00.000Z', rates: { ...rates, storageUsdPerGiBMonth: 4.5 },
    }] } });
    const screen = await renderEconomics(home);
    await press(screen, 'home-economics-tab:costs', 'home-economics-costs-view:rates');
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-rate:storageUsdPerGiBMonth');
    });
    await act(async () => typeInto(screen, 'home-economics-rate:storageUsdPerGiBMonth', '4.5'));
    await screen.pressByTestIdAsync('home-economics-rates-save');
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-rate-version:2');
    });
    expect(harness.requestsFor(applyPath).map(request => request.input))
      .toEqual([{ expectedVersion: 1, rates: { ...rates, storageUsdPerGiBMonth: 4.5 } }]);
  });

  it('settles a fixed-cost read abandoned by leaving the tab without an unhandled rejection (C-COR-4)', async () => {
    const home = await addHome();
    harness.answer(home, PERIOD_PATH, { body: JUNE });
    const readPath = '/v1/home/economics/fixed-costs/read';
    let release!: () => void;
    harness.answer(home, readPath, { body: { entries: [] }, respondAfter: new Promise<void>((resolve) => { release = resolve; }) });
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => { rejections.push(reason); };
    process.on('unhandledRejection', onRejection);
    try {
      const screen = await renderEconomics(home);
      await press(screen, 'home-economics-tab:costs', 'home-economics-costs-view:fixed');
      await waitForHomeGovernance(() => {
        expect(harness.requestsFor(readPath)).toHaveLength(1);
      });
      await screen.pressByTestIdAsync('home-economics-tab:overview');
      await act(async () => { release(); await new Promise((resolve) => setTimeout(resolve, 50)); });
      expect(rejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onRejection);
    }
  });

  it.each([
    { tabs: ['home-economics-tab:byPlan'], path: ANALYSIS_PATH, body: ANALYSIS.byPlan, content: 'home-economics-by-plan-table' },
    { tabs: ['home-economics-tab:costs', 'home-economics-costs-view:fixed'], path: '/v1/home/economics/fixed-costs/read',
      body: { entries: [] }, content: 'home-economics-fixed-costs-none' },
  ])('keeps visited Economics content visible through one refresh of $content', async ({ tabs, path, body, content }) => {
    const home = await addHome();
    harness.answer(home, PERIOD_PATH, { body: JUNE });
    harness.answer(home, path, { body });
    const screen = await renderEconomics(home);
    await press(screen, ...tabs);
    await waitForHomeGovernance(() => { expect(ids(screen)).toContain(content); });
    await press(screen, 'home-economics-tab:overview');

    let release!: () => void;
    const response = new Promise<void>(resolve => { release = resolve; });
    harness.answer(home, path, { body, respondAfter: response });
    try {
      await press(screen, ...tabs);
      await waitForHomeGovernance(() => { expect(harness.requestsFor(path)).toHaveLength(2); });
      expect(ids(screen).filter(id => id === content)).toHaveLength(1);
    } finally {
      await act(async () => { release(); });
    }
  });

  it('keeps the previous analysis visible on refresh failure and recovers on Retry', async () => {
    const home = await addHome();
    harness.answer(home, PERIOD_PATH, { body: JUNE });
    harness.answer(home, ANALYSIS_PATH, { body: ANALYSIS.byPlan });
    const screen = await renderEconomics(home);
    await press(screen, 'home-economics-tab:byPlan');
    await waitForHomeGovernance(() => { expect(ids(screen)).toContain('home-economics-by-plan-table'); });
    await press(screen, 'home-economics-tab:overview');
    harness.answer(home, ANALYSIS_PATH, { status: 500, body: { error: 'internal' } });
    await press(screen, 'home-economics-tab:byPlan');
    await waitForHomeGovernance(() => { expect(ids(screen)).toContain('home-economics-by-plan-failed'); });
    expect(ids(screen)).toContain('home-economics-by-plan-table');
    harness.answer(home, ANALYSIS_PATH, { body: ANALYSIS.byPlan });
    await press(screen, 'home-economics-by-plan-retry');
    await waitForHomeGovernance(() => {
      expect(ids(screen)).not.toContain('home-economics-by-plan-failed');
      expect(ids(screen)).toContain('home-economics-by-plan-table');
    });
    expect(harness.requestsFor(ANALYSIS_PATH)).toHaveLength(3);
  });

  it('lets an owner add and remove the month’s fixed costs, and re-reads the statement after each (C-COR-4)', async () => {
    const home = await addHome();
    harness.answer(home, PERIOD_PATH, { body: JUNE });
    const readPath = '/v1/home/economics/fixed-costs/read';
    const applyPath = '/v1/home/economics/fixed-costs/apply';
    harness.answer(home, readPath, { body: { entries: [
      { id: 'hosting-1', monthKey: '2027-06', category: 'Hosting', amountCents: 328_635, currency: 'usd' },
    ] } });
    harness.answer(home, applyPath, { body: { changed: true } });
    const screen = await renderEconomics(home);
    await press(screen, 'home-economics-tab:costs', 'home-economics-costs-view:fixed');
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-fixed-cost:hosting-1');
    });
    expect(harness.requestsFor(readPath).map(request => request.input)).toEqual([{ monthKey: '2027-06' }]);
    const periodReads = harness.requestsFor(PERIOD_PATH).length;

    await screen.pressByTestIdAsync('home-economics-fixed-cost-add');
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-fixed-cost-body');
    });
    await act(async () => typeInto(screen, 'home-economics-fixed-cost-name', 'Domains'));
    await act(async () => typeInto(screen, 'home-economics-fixed-cost-amount', '12.50'));
    harness.answer(home, PERIOD_PATH, { status: 500, body: { error: 'internal' } });
    await screen.pressByTestIdAsync('home-economics-fixed-cost-save');
    await waitForHomeGovernance(() => {
      expect(harness.requestsFor(applyPath)).toHaveLength(1);
    });
    expect(harness.requestsFor(applyPath)[0]!.input).toEqual({
      operation: 'set',
      entry: { id: expect.any(String), monthKey: '2027-06', category: 'Domains', amountCents: 1250, currency: 'usd' },
    });
    await waitForHomeGovernance(() => {
      expect(harness.requestsFor(readPath)).toHaveLength(2);
      expect(harness.requestsFor(PERIOD_PATH).length).toBeGreaterThan(periodReads);
    });

    await press(screen, 'home-economics-tab:overview');
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-failed');
      expect(ids(screen)).toContain('home-economics-statement');
    });
    harness.answer(home, PERIOD_PATH, { body: JUNE });
    await press(screen, 'home-economics-retry');
    await waitForHomeGovernance(() => {
      expect(ids(screen)).not.toContain('home-economics-failed');
      expect(ids(screen)).toContain('home-economics-statement');
    });
    await press(screen, 'home-economics-tab:costs');

    await screen.pressByTestIdAsync('home-economics-fixed-cost:hosting-1');
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-fixed-cost-remove');
    });
    await screen.pressByTestIdAsync('home-economics-fixed-cost-remove');
    await waitForHomeGovernance(() => {
      expect(harness.requestsFor(applyPath)).toHaveLength(2);
    });
    expect(harness.requestsFor(applyPath)[1]!.input).toEqual({ operation: 'remove', id: 'hosting-1' });
  });

  it('walks an owner through the month by plan, cohort, Account and alert, reading each view when it opens', async () => {
    const home = await addHome();
    harness.answer(home, PERIOD_PATH, { body: JUNE });
    harness.answer(home, ANALYSIS_PATH, { select: (input) => ({ body: ANALYSIS[(input as { view: string }).view] }) });
    const detailPath = '/v1/home/economics/period';
    harness.answer(home, '/v1/home/accounts/list', {
      body: { items: [homeAccountRowFixture('account-loss')], nextCursor: null, total: 1 },
    });
    const namesPath = '/v1/home/billing/people/list';
    harness.answer(home, namesPath, { select: input => {
      const { filter } = input as { filter: { accountIds: string[] } };
      return { body: { items: filter.accountIds.map(accountId => ({
        accountId, homeRole: 'member', status: 'active', profile: homeAccountRowFixture(accountId).profile,
        planId: null, source: null, planEndsAt: null,
      })), nextCursor: null } };
    } });
    harness.answer(home, detailPath, {
      body: {
        revenue: [{ ...JUNE.revenue[0], accountId: 'account-loss' }],
        costs: [{ ...JUNE.costs, accountId: 'account-loss' }],
        fixedCosts: [],
      },
    });
    const screen = await renderEconomics(home);
    await press(screen, 'home-economics-tab:byPlan');
    await waitForHomeGovernance(() => { expect(ids(screen)).toContain('home-economics-by-plan-table'); });
    const byPlan = textUnder(screen.findByTestId('home-economics-by-plan-table'));
    expect(byPlan).toContain('$81');
    // A cost the Home has not fully measured is marked as about.
    expect(byPlan).toContain('≈$20');

    await press(screen, 'home-economics-tab:cohorts');
    await waitForHomeGovernance(() => { expect(ids(screen)).toContain('home-economics-cohorts-table'); });
    expect(textUnder(screen.findByTestId('home-economics-cohorts-table'))).toContain('May 2027');

    // An alert leads to the ranked Accounts behind it.
    await press(screen, 'home-economics-tab:alerts');
    await waitForHomeGovernance(() => { expect(ids(screen)).toContain('home-economics-alert:above-revenue'); });
    await press(screen, 'home-economics-alert:paying-above-revenue');
    await waitForHomeGovernance(() => { expect(ids(screen)).toContain('home-economics-above-revenue-table'); });
    const losses = textUnder(screen.findByTestId('home-economics-above-revenue-table'));
    expect(losses).toContain('−$23.00');
    expect(losses).not.toContain('account-profit');
    expect(losses).not.toContain('account-even');
    const highest = textUnder(screen.findByTestId('home-economics-highest-cost-table'));
    expect(highest).toContain('account-even');
    expect(highest).toContain('account-profit');
    expect(highest.indexOf('account-profit')).toBeLessThan(highest.indexOf('account-loss'));
    expect(textUnder(screen.findByTestId('home-economics-accounts-facts'))).toContain('$15.63');
    expect(harness.requestsFor(ANALYSIS_PATH).map((request) => (request.input as { view: string }).view))
      .toEqual(['byPlan', 'cohorts', 'alerts', 'accounts']);

    expect(harness.requestsFor(namesPath)).toHaveLength(0);
    await press(screen, 'home-economics-highest-cost-all');
    await waitForHomeGovernance(() => {
      const highestCost = textUnder(screen.findByTestId('home-economics-highest-cost-table'));
      expect(highestCost).toContain('account-small-4');
    });
    expect(harness.requestsFor(namesPath)).toHaveLength(0);

    // The Account's month is read only when it is opened, and the page's header leads back.
    expect(harness.requestsFor(detailPath)).toHaveLength(0);
    await press(screen, 'home-economics-account:account-loss');
    await waitForHomeGovernance(() => { expect(ids(screen)).toContain('home-economics-line:gross-profit'); });
    expect(harness.requestsFor(detailPath).map(request => request.input))
      .toEqual([{ fromDay: '2027-06-01', toDay: '2027-06-15', accountId: 'account-loss' }]);
    expect(ids(screen)).toContain('home-economics-open-person');
    expect(harness.requestsFor('/v1/home/accounts/list')).toHaveLength(0);
    await waitForHomeGovernance(() => {
      expect(textUnder(screen.findByTestId('home-economics-account-header'))).toContain('account-loss');
    });
    expect(harness.requestsFor(namesPath).map(request => request.input))
      .toEqual([{ filter: { accountIds: ['account-loss'] }, limit: 1 }]);
    await press(screen, 'home-economics-back-to-accounts');
    await waitForHomeGovernance(() => { expect(ids(screen)).toContain('home-economics-highest-cost-table'); });
  });

  it('opens the existing period detail for an incomparable Account with no measured costs', async () => {
    const home = await addHome();
    harness.answer(home, PERIOD_PATH, { body: JUNE });
    harness.answer(home, ANALYSIS_PATH, { body: {
      view: 'accounts', accounts: [], incomparableAccounts: 1,
      incomparable: [{ accountId: 'uncovered-account', reason: 'missing_costs', paying: true }],
    } });
    harness.answer(home, '/v1/home/economics/period', { body: {
      revenue: [{ ...JUNE.revenue[0], accountId: 'uncovered-account' }], costs: [], fixedCosts: [],
    } });
    const screen = await renderEconomics(home);
    await press(screen, 'home-economics-tab:accounts');
    await waitForHomeGovernance(() => {
      expect(textUnder(screen.findByTestId('home-economics-account:uncovered-account')))
        .toContain('homeGovernance.economics.incompleteTitle');
    });
    await press(screen, 'home-economics-account:uncovered-account');
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-account-header');
      expect(ids(screen)).toContain('home-economics-account-statement');
      expect(textUnder(screen.findByTestId('home-economics-account-incomplete')))
        .toContain('homeGovernance.economics.incompleteTitle');
    });
    expect(harness.requestsFor('/v1/home/economics/period').at(-1)?.input)
      .toEqual({ fromDay: '2027-06-01', toDay: '2027-06-15', accountId: 'uncovered-account' });
  });

  it('leaves ranked margin blank when zero recorded costs have incomplete coverage', async () => {
    const home = await addHome();
    harness.answer(home, PERIOD_PATH, { body: JUNE });
    const zero = { ...RANKED[3], costCents: 0, lossCents: -RANKED[3]!.netRevenueCents };
    harness.answer(home, ANALYSIS_PATH, { body: {
      view: 'accounts', accounts: [
        { ...zero, accountId: 'unknown-cost', measuredMask: 0 },
        { ...zero, accountId: 'known-zero', measuredMask: measuredVoice | measuredStorageCost },
      ], incomparableAccounts: 0,
    } });
    const screen = await renderEconomics(home);
    await press(screen, 'home-economics-tab:accounts');
    await waitForHomeGovernance(() => { expect(ids(screen)).toContain('home-economics-account:known-zero'); });
    expect(textUnder(screen.findByTestId('home-economics-account:unknown-cost'))).not.toContain('100%');
    expect(textUnder(screen.findByTestId('home-economics-account:known-zero'))).toContain('100%');
  });

  it('shows refunds as negative net revenue and leaves zero revenue blank', async () => {
    const home = await addHome();
    harness.answer(home, PERIOD_PATH, { body: JUNE });
    const accounts = [
      { ...RANKED[1], accountId: 'refunded', netRevenueCents: -1234, costCents: 500, lossCents: 1734 },
      { ...RANKED[1], accountId: 'zero', netRevenueCents: 0, costCents: 500, lossCents: 500 },
    ];
    harness.answer(home, ANALYSIS_PATH, { body: { view: 'accounts', accounts, incomparableAccounts: 0 } });
    const screen = await renderEconomics(home);
    await press(screen, 'home-economics-tab:accounts', 'home-economics-accounts-filter:all');
    await waitForHomeGovernance(() => {
      expect(textUnder(screen.findByTestId('home-economics-account:refunded'))).toContain('-$12.34');
    });
    const zero = textUnder(screen.findByTestId('home-economics-account:zero'));
    expect(zero).not.toContain('$0.00');
    expect(zero).toContain('$5.00');
  });

  it('includes an Account whose fees absorbed all revenue in the Paying filter', async () => {
    const home = await addHome();
    harness.answer(home, PERIOD_PATH, { body: JUNE });
    harness.answer(home, ANALYSIS_PATH, { body: {
      view: 'accounts',
      accounts: [
        { ...RANKED[1], accountId: 'fee-heavy', paying: true },
        RANKED[1],
      ],
      incomparableAccounts: 0,
    } });
    const screen = await renderEconomics(home);
    await press(screen, 'home-economics-tab:accounts', 'home-economics-accounts-filter:paying');
    expect(ids(screen)).toContain('home-economics-account:fee-heavy');
    expect(ids(screen)).not.toContain('home-economics-account:account-free');
  });

  it('opens a named Accounts ranking beyond the Billing page size in one Economics read', async () => {
    const home = await addHome();
    const accounts = Array.from({ length: HOME_ACCOUNT_PAGE_LIMIT_MAX_V1 + 1 }, (_, index) => {
      const accountId = `account-ranked-${index}`;
      return {
        accountId,
        profile: { ...homeAccountRowFixture(accountId).profile, name: `Ranked person ${index}` },
        costCents: 500 - index,
        netRevenueCents: 50,
        lossCents: 450 - index,
        feeEstimated: false,
        measuredMask: measuredVoice | measuredStorageCost,
      };
    });
    harness.answer(home, PERIOD_PATH, { body: JUNE });
    harness.answer(home, ANALYSIS_PATH, { body: { view: 'accounts', accounts, incomparableAccounts: 0 } });
    const billingPath = '/v1/home/billing/people/list';
    harness.answer(home, billingPath, { body: { items: [], nextCursor: null } });

    const screen = await renderEconomics(home);
    await press(screen, 'home-economics-tab:accounts');
    await waitForHomeGovernance(() => {
      expect(textUnder(screen.findByTestId('home-economics-above-revenue-table'))).toContain(accounts.at(-1)!.profile.name);
    });
    expect(harness.requestsFor(ANALYSIS_PATH)).toHaveLength(1);
    expect(harness.requestsFor(billingPath)).toHaveLength(0);
  });

  it('uses the owner’s Home and resolves the current UTC month again for a tab and CSV', async () => {
    const home = await addHome();
    harness.answer(home, PERIOD_PATH, { body: JUNE });
    const exportPath = '/v1/home/economics/csv';
    harness.answer(home, exportPath, { status: 500, body: {} });
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2027, 5, 30, 23, 59));
    try {
      harness.answer(home, ANALYSIS_PATH, { body: ANALYSIS.byPlan });
      const screen = await renderEconomics(home, null);
      await waitForHomeGovernance(() => { expect(ids(screen)).toContain('home-economics-statement'); });
      clock.mockReturnValue(Date.UTC(2027, 6, 1));
      await press(screen, 'home-economics-tab:byPlan');
      await waitForHomeGovernance(() => { expect(ids(screen)).toContain('home-economics-by-plan-table'); });
      expect(harness.requestsFor(ANALYSIS_PATH).map(request => request.input)).toEqual([
        { fromDay: '2027-07-01', toDay: '2027-07-02', view: 'byPlan' },
      ]);
      clock.mockReturnValue(Date.UTC(2027, 6, 2));
      await waitForHomeGovernance(() => {
        expect(ids(screen)).toContain('home-economics-export');
      });
      await screen.pressByTestIdAsync('home-economics-export');
      await waitForHomeGovernance(() => {
        expect(Modal.alert).toHaveBeenCalledTimes(1);
      });
      expect(harness.requestsFor(exportPath).map(request => request.input))
        .toEqual([{ fromDay: '2027-07-01', toDay: '2027-07-03', view: 'byPlan' }]);
    } finally { clock.mockRestore(); }
  });

  it('reads this month once when an owner opens it and shows its statement, saying which costs are not counted yet', async () => {
    const home = await addHome();
    harness.answer(home, PERIOD_PATH, { body: JUNE });
    const screen = await renderEconomics(home);
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-line:operating-profit');
    });

    expect(
      harness.requestsFor(PERIOD_PATH).map((request) => request.input),
    ).toEqual([{ fromDay: '2027-06-01', toDay: '2027-06-15' }]);
    expect(
      textUnder(screen.findByTestId('home-economics-line:revenue-usd')),
    ).toContain('$9,264.60');
    expect(
      textUnder(screen.findByTestId('home-economics-line:cost-of-service')),
    ).toContain('−$1,314.50');
    // 8,343.20 net − 1,314.50 cost − 3,286.35 fixed.
    expect(
      textUnder(screen.findByTestId('home-economics-line:operating-profit')),
    ).toContain('$3,742.35');
    expect(ids(screen)).toContain('home-economics-incomplete');
    // Costs opens on what each metered feature cost; a feature that cost nothing has no line.
    await press(screen, 'home-economics-tab:costs');
    await waitForHomeGovernance(() => { expect(ids(screen)).toContain('home-economics-line:cost-voiceCents'); });
    expect(ids(screen)).not.toContain(
      'home-economics-line:cost-analyticsCents',
    );
  });

  it('keeps USD revenue and gross profit when only the fixed bill is in another currency', async () => {
    const home = await addHome();
    harness.answer(home, PERIOD_PATH, { body: {
      ...JUNE,
      revenue: JUNE.revenue.map((revenue) => ({ ...revenue, feeEstimated: false })),
      costs: { ...JUNE.costs, measuredMask: measuredStorageCost | measuredVoice },
      fixedCosts: JUNE.fixedCosts.map((bill) => ({ ...bill, currency: 'eur' })),
    } });
    const screen = await renderEconomics(home);
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-line:operating-profit');
    });
    expect(textUnder(screen.findByTestId('home-economics-line:gross-profit'))).toContain('$7,028.70');
    expect(textUnder(screen.findByTestId('home-economics-facts'))).toContain('$8,343.20');
    expect(textUnder(screen.findByTestId('home-economics-facts'))).toContain('75.9%');
    const operating = textUnder(screen.findByTestId('home-economics-line:operating-profit'));
    expect(operating).toContain('—');
    expect(operating).toContain('homeGovernance.economics.mixedCurrencies');
  });

  it('keeps revenue in separate currency lines when accounts pay in more than one currency', async () => {
    const home = await addHome();
    harness.answer(home, PERIOD_PATH, { body: {
      ...JUNE,
      revenue: [...JUNE.revenue, { currency: 'eur', grossCents: 500, feeCents: 0, netCents: 500, feeEstimated: false }],
      costs: { ...JUNE.costs, measuredMask: measuredStorageCost | measuredVoice },
    } });
    const screen = await renderEconomics(home);
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-line:operating-profit');
    });
    const cards = textUnder(screen.findByTestId('home-economics-facts'));
    expect(cards).not.toContain('$8,343.20');
    expect(cards).toContain('homeGovernance.economics.mixedCurrencies');
  });

  it('describes an unranked account without assuming it paid in another currency', async () => {
    const home = await addHome();
    harness.answer(home, PERIOD_PATH, { body: JUNE });
    harness.answer(home, ANALYSIS_PATH, { body: { ...ANALYSIS.alerts, incomparableAccounts: 1 } });
    const screen = await renderEconomics(home);
    await press(screen, 'home-economics-tab:alerts');
    await waitForHomeGovernance(() => {
      expect(textUnder(screen.findByTestId('home-economics-alert:incomparable'))).toContain('Costs are missing');
    });
    expect(textUnder(screen.findByTestId('home-economics-alert:incomparable'))).not.toContain('pays in another currency');
  });

  it.each([
    { costs: null, profit: '—' },
    { costs: { ...JUNE.costs, voiceCents: 0, storageCents: 0, totalCents: 0,
      measuredMask: measuredStorageCost | measuredVoice }, profit: '$8,343.20' },
  ])('distinguishes unknown costs and measured zero in the operating profit line', async ({ costs, profit }) => {
    const home = await addHome();
    harness.answer(home, PERIOD_PATH, { body: { ...JUNE, costs, fixedCosts: [] } });
    const screen = await renderEconomics(home);
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-line:operating-profit');
    });
    const values = textUnder(screen.findByTestId('home-economics-line:operating-profit'));
    expect(values).toContain(profit);
    const cards = textUnder(screen.findByTestId('home-economics-facts'));
    if (!costs) {
      expect(values).not.toContain('$8,343.20');
      expect(cards.match(/\$8,343\.20/g)).toHaveLength(1);
    }
  });

  it('tells an administrator who is not an owner that it is for owners, and reads nothing', async () => {
    const home = await addHome({ manageHomeSettings: false });
    const screen = await renderEconomics(home);
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-forbidden');
    });
    expect(harness.requestsFor(PERIOD_PATH)).toHaveLength(0);
  });

  it.each([
    { measuredMask: measuredStorageCost, complete: false },
    { measuredMask: measuredStorageCost | measuredVoice, complete: true },
  ])('uses the same cost coverage in Overview and Alerts with no account alerts ($complete)', async ({ measuredMask, complete }) => {
    const home = await addHome();
    harness.answer(home, PERIOD_PATH, { body: { ...JUNE, costs: { ...JUNE.costs, measuredMask } } });
    harness.answer(home, ANALYSIS_PATH, { body: {
      view: 'alerts', accountsAboveRevenue: 0, payingAccountsAboveRevenue: 0,
      accountsWithPartialCosts: 0, incomparableAccounts: 0, feesEstimated: false,
    } });
    const screen = await renderEconomics(home);
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-statement');
    });
    expect(ids(screen).includes('home-economics-incomplete')).toBe(!complete);

    await press(screen, 'home-economics-tab:alerts');
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain(complete ? 'home-economics-alerts-clear' : 'home-economics-incomplete');
    });
    expect(ids(screen).includes('home-economics-alerts-clear')).toBe(complete);
    expect(harness.requestsFor(PERIOD_PATH)).toHaveLength(1);
  });

  it('says a Home that sells no plans has no economics', async () => {
    const home = await addHome();
    harness.answer(home, PERIOD_PATH, {
      status: 404,
      body: { error: 'not_found' },
    });
    const screen = await renderEconomics(home);
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-unavailable');
    });
  });

  it('says the month failed to read and reads it again on Retry', async () => {
    const home = await addHome();
    harness.answer(home, PERIOD_PATH, {
      status: 500,
      body: { error: 'internal' },
    });
    const screen = await renderEconomics(home);
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-failed');
    });

    harness.answer(home, PERIOD_PATH, { body: JUNE });
    const retry = screen.findByTestId('home-economics-failed')
      ?.findAll(
        (node) =>
          typeof node.props.onPress === 'function' &&
          node.props.testID === 'home-economics-retry',
      )[0];
    await pressTestInstanceAsync(retry, 'the economics failure Retry control');
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-line:operating-profit');
    });
    expect(harness.requestsFor(PERIOD_PATH)).toHaveLength(2);
  });
});
