import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Own testkit modules, not the barrel: the barrel binds the real transports before the Home boundaries exist. */
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { homeGovernanceProjectionFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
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
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { resetServerFeaturesClientForTests } =
  await import('@/sync/api/capabilities/serverFeaturesClient');
const { HomeAdministrationEconomicsScreen } =
  await import('./HomeAdministrationEconomicsScreen');

const GOVERNANCE_PATH = '/v1/home/governance/get';
const PERIOD_PATH = '/v1/home/economics/period';
/** 14 June 2027: June reads through today. */
const NOW = Date.UTC(2027, 5, 14, 9);

const JUNE = {
  revenue: [
    {
      accountId: 'a1',
      currency: 'usd',
      grossCents: 926_460,
      feeCents: 92_140,
      netCents: 834_320,
      feeEstimated: true,
    },
  ],
  costs: [
    {
      accountId: 'a1',
      voiceCents: 90_000,
      analyticsCents: 0,
      growthCents: 0,
      alwaysOnCents: 0,
      sandboxCents: 0,
      storageCents: 41_450,
      relayCents: 0,
      resetsEstimatedCents: 0,
      totalCents: 131_450,
      measuredMask: 3,
    },
    {
      accountId: 'a2',
      voiceCents: 0,
      analyticsCents: 0,
      growthCents: 0,
      alwaysOnCents: 0,
      sandboxCents: 0,
      storageCents: 0,
      relayCents: 0,
      resetsEstimatedCents: 0,
      totalCents: 0,
      measuredMask: 0,
    },
  ],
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
    <HomeAdministrationEconomicsScreen serverId={serverId} nowMs={NOW} />,
  );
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
  standardCleanup();
});

describe('HomeAdministrationEconomicsScreen', () => {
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
