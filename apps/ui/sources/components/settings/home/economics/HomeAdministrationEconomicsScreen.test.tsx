import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Own testkit modules, not the barrel: the barrel binds the real transports before the Home boundaries exist. */
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { homeAccountRowFixture, homeGovernanceProjectionFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { collectRenderedTestIds } from '@/dev/testkit/render/collectRenderedTestIds';
import { renderScreen } from '@/dev/testkit/render/renderScreen';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

installSettingsViewCommonModuleMocks({
  storage: 'real',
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

async function renderEconomics(serverId: string) {
  const { resetHomeGovernanceEngineForTests } =
    await import('@/sync/engine/home/governance/homeGovernanceEngine');
  resetHomeGovernanceEngineForTests();
  return renderScreen(
    <ModalProvider>
      <HomeAdministrationEconomicsScreen serverId={serverId} nowMs={NOW} />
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
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-tab:rates');
    });
    await act(async () => screen.findByTestId('home-economics-tab:rates').props.onPress());
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-rate:storageUsdPerGiBMonth');
    });
    await act(async () => screen.findByTestId('home-economics-rate:storageUsdPerGiBMonth').props.onChangeText('4.5'));
    await act(async () => screen.findByTestId('home-economics-rates-save').props.onPress());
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
      await waitForHomeGovernance(() => {
        expect(ids(screen)).toContain('home-economics-tab:fixed');
      });
      await act(async () => screen.findByTestId('home-economics-tab:fixed').props.onPress());
      await waitForHomeGovernance(() => {
        expect(harness.requestsFor(readPath)).toHaveLength(1);
      });
      await act(async () => screen.findByTestId('home-economics-tab:overview').props.onPress());
      await act(async () => { release(); await new Promise((resolve) => setTimeout(resolve, 50)); });
      expect(rejections).toEqual([]);
    } finally {
      process.off('unhandledRejection', onRejection);
    }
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
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-tab:fixed');
    });
    await act(async () => screen.findByTestId('home-economics-tab:fixed').props.onPress());
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-fixed-cost:hosting-1');
    });
    expect(harness.requestsFor(readPath).map(request => request.input)).toEqual([{ monthKey: '2027-06' }]);
    const periodReads = harness.requestsFor(PERIOD_PATH).length;

    await act(async () => screen.findByTestId('home-economics-fixed-cost-add').props.onPress());
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-fixed-cost-body');
    });
    await act(async () => typeInto(screen, 'home-economics-fixed-cost-name', 'Domains'));
    await act(async () => typeInto(screen, 'home-economics-fixed-cost-amount', '12.50'));
    await act(async () => screen.findByTestId('home-economics-fixed-cost-save').props.onPress());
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

    await act(async () => screen.findByTestId('home-economics-fixed-cost:hosting-1').props.onPress());
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-fixed-cost-remove');
    });
    await act(async () => screen.findByTestId('home-economics-fixed-cost-remove').props.onPress());
    await waitForHomeGovernance(() => {
      expect(harness.requestsFor(applyPath)).toHaveLength(2);
    });
    expect(harness.requestsFor(applyPath)[1]!.input).toEqual({ operation: 'remove', id: 'hosting-1' });
  });

  it('reads the month for the selected account only when its drill-down opens', async () => {
    const home = await addHome();
    harness.answer(home, PERIOD_PATH, { body: JUNE });
    const accountId = 'unopened-account';
    const detailPath = '/v1/home/economics/period';
    harness.answer(home, '/v1/home/accounts/list', {
      body: { items: [homeAccountRowFixture(accountId)], nextCursor: null, total: 1 },
    });
    harness.answer(home, detailPath, {
      body: { revenue: [{ ...JUNE.revenue[0], accountId }], costs: [{ ...JUNE.costs, accountId }], fixedCosts: [] },
    });
    const screen = await renderEconomics(home);
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-tab:accounts');
    });
    await act(async () => screen.findByTestId('home-economics-tab:accounts').props.onPress());
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain(`home-economics-account:${accountId}`);
    });
    expect(harness.requestsFor(detailPath)).toHaveLength(0);
    await act(async () => screen.findByTestId(`home-economics-account:${accountId}`).props.onPress());
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-line:gross-profit');
    });
    expect(harness.requestsFor(detailPath).map(request => request.input))
      .toEqual([{ fromDay: '2027-06-01', toDay: '2027-06-15', accountId }]);
  });

  it('exports the selected month using the owner’s Home', async () => {
    const home = await addHome();
    harness.answer(home, PERIOD_PATH, { body: JUNE });
    const exportPath = '/v1/home/economics/csv';
    harness.answer(home, exportPath, { status: 500, body: {} });
    const screen = await renderEconomics(home);
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-export');
    });
    await act(async () => screen.findByTestId('home-economics-export').props.onPress());
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-export-failed');
    });
    expect(harness.requestsFor(exportPath).map(request => request.input))
      .toEqual([{ fromDay: '2027-06-01', toDay: '2027-06-15' }]);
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
    expect(ids(screen)).toContain('home-economics-line:cost-voiceCents');
    expect(ids(screen)).not.toContain(
      'home-economics-line:cost-analyticsCents',
    );
  });

  it('tells an administrator who is not an owner that it is for owners, and reads nothing', async () => {
    const home = await addHome({ manageHomeSettings: false });
    const screen = await renderEconomics(home);
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-forbidden');
    });
    expect(harness.requestsFor(PERIOD_PATH)).toHaveLength(0);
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
    const retry = screen
      .findByTestId('home-economics-failed')
      .findAll(
        (node) =>
          typeof node.props.onPress === 'function' &&
          node.props.testID === 'home-economics-retry',
      )[0]!;
    await act(async () => {
      retry.props.onPress();
    });
    await waitForHomeGovernance(() => {
      expect(ids(screen)).toContain('home-economics-line:operating-profit');
    });
    expect(harness.requestsFor(PERIOD_PATH)).toHaveLength(2);
  });
});
