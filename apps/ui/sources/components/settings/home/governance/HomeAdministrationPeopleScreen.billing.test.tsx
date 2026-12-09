import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Own testkit modules, not the barrel: see HomeAdministrationPeopleScreen.test.tsx for why.
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
  accountDisplayProfileFixture,
  homeAccountRowFixture,
  homeGovernanceProjectionFixture,
  homePlansFixture,
} from '@/dev/testkit/fixtures/homeGovernanceFixtures';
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

const routerBoundary = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
}));

vi.mock('@/components/ui/lists/virtualized', () => ({
  VirtualizedList: (props: Record<string, any>) =>
    React.createElement(
      'VirtualizedList',
      props,
      props.ListHeaderComponent,
      ...(props.data ?? []).map((item: unknown, index: number) =>
        props.renderItem({ item, index }),
      ),
      props.ListFooterComponent,
    ),
}));

installSettingsViewCommonModuleMocks({
  storage: 'real',
  router: async () => ({
    useRouter: () => routerBoundary,
    useNavigation: () => ({ setOptions: vi.fn() }),
    useLocalSearchParams: () => ({}),
  }),
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { resetServerFeaturesClientForTests } =
  await import('@/sync/api/capabilities/serverFeaturesClient');
const { resetHomeAccountRosterEngineForTests } =
  await import('@/sync/engine/home/governance/homeAccountRosterEngine');
const { resetHomeAccountRosterSnapshotsForTests } =
  await import('@/sync/store/home/governance/homeAccountRosterSnapshots');

// Import the real screen at collection, after the boundaries: a cold import inside a test body can outlast it.
const { HomeAdministrationPeopleScreen } = await import('./HomeAdministrationPeopleScreen');
const { resetHomeGovernanceEngineForTests } = await import('@/sync/engine/home/governance/homeGovernanceEngine');

const GOVERNANCE_PATH = '/v1/home/governance/get';
const LIST_PATH = '/v1/home/accounts/list';
const BILLING_PEOPLE_PATH = '/v1/home/billing/people/list';
/** The Home's public plans: how its plans are named and which ones the Plan filter offers. */
const PLANS_PATH = '/v1/plans';

const billingPerson = (
  accountId: string,
  name: string,
  planId: string | null,
  source: string | null,
) => ({
  accountId,
  homeRole: 'member',
  status: 'active',
  profile: accountDisplayProfileFixture(name),
  planId,
  source,
  planEndsAt: null,
});

async function addHome(
  options: Readonly<{
    plans: boolean;
    paid?: boolean;
    owner?: boolean;
    /** What the Home answers for its plans; Happier Cloud's catalog when not said. */
    homePlans?: ReturnType<typeof homePlansFixture>;
  }>,
): Promise<string> {
  const home = await harness.addHome({
    name: 'Happier Cloud',
    serverUrl: 'https://cloud.example',
    accountId: 'account-ada',
    plansEnabled: options.plans,
    // A Home that sells plans unless the case says it only has limits to show.
    paidPlansEnabled: options.paid ?? options.plans,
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
  harness.answer(home, LIST_PATH, {
    body: {
      items: [homeAccountRowFixture('ana'), homeAccountRowFixture('ben')],
      nextCursor: null,
    },
  });
  harness.answer(home, PLANS_PATH, {
    body: options.homePlans ?? homePlansFixture(),
  });
  return home;
}

async function renderPeople(serverId: string) {
  resetHomeGovernanceEngineForTests();
  return renderScreen(<HomeAdministrationPeopleScreen serverId={serverId} />);
}

beforeEach(async () => {
  resetHomeAccountRosterEngineForTests();
  resetHomeAccountRosterSnapshotsForTests();
  const { resetHomeGovernanceSnapshotsForTests } =
    await import('@/sync/store/home/governance/homeGovernanceSnapshots');
  resetHomeGovernanceSnapshotsForTests();
  resetServerFeaturesClientForTests();
  await harness.reset();
  routerBoundary.push.mockReset();
});

afterEach(() => {
  standardCleanup();
  vi.restoreAllMocks();
});

describe('HomeAdministrationPeopleScreen on a Home that sells plans', () => {
  it('reads the loaded page’s plans once and shows each person’s plan', async () => {
    const home = await addHome({ plans: true });
    harness.answer(home, BILLING_PEOPLE_PATH, {
      body: {
        items: [
          billingPerson('ana', 'Ana Silva', 'pro', 'polar'),
          billingPerson('ben', 'Ben Okafor', null, null),
        ],
        nextCursor: null,
      },
    });

    const screen = await renderPeople(home);
    await waitForHomeGovernance(() => {
      expect(collectRenderedTestIds(screen.tree.toJSON())).toContain(
        'home-people-plan:ana:plan',
      );
    });

    expect(
      harness.requestsFor(BILLING_PEOPLE_PATH).map((request) => request.input),
    ).toEqual([{ filter: { accountIds: ['ana', 'ben'] }, limit: 2 }]);
    expect(screen.getTextContent()).toContain('Pro');
    expect(screen.getTextContent()).toContain('homeGovernance.billing.person.sourcePolar');
    expect(screen.getTextContent()).toContain('Cloud Free');
    expect(collectRenderedTestIds(screen.tree.toJSON())).toContain(
      'home-people-distribute-resets',
    );
  });

  it.each(['pro', 'free'])('sends the %s filter to the Home and lists the people it names', async (planId) => {
    const home = await addHome({ plans: true });
    harness.answer(home, BILLING_PEOPLE_PATH, {
      select: (input) =>
        (input as { filter?: { planId?: string } }).filter?.planId === planId
          ? {
              body: {
                items: [planId === 'free'
                  ? billingPerson('cleo', 'Cleo Park', null, null)
                  : billingPerson('cleo', 'Cleo Park', 'pro', 'polar')],
                nextCursor: null,
              },
            }
          : {
              body: {
                items: [
                  billingPerson('ana', 'Ana Silva', 'pro', 'polar'),
                  billingPerson('ben', 'Ben Okafor', null, null),
                ],
                nextCursor: null,
              },
            },
    });
    const screen = await renderPeople(home);
    await waitForHomeGovernance(() => {
      expect(collectRenderedTestIds(screen.tree.toJSON())).toContain(
        'home-people-plan:ana:plan',
      );
    });

    const menu = () =>
      screen.tree.findAll(
        (node) =>
          node.props?.trigger === 'funnel' &&
          typeof node.props?.filter?.onChange === 'function',
      )[0]!;
    // The Plan filter's choices arrive with the Home's plans.
    await waitForHomeGovernance(() =>
      expect(harness.requestsFor(PLANS_PATH)).toHaveLength(1),
    );
    await act(async () => {
      menu().props.filter.onChange({
        type: 'add',
        condition: { fieldId: 'planId', operator: 'is', values: [planId] },
      });
    });

    await waitForHomeGovernance(() => {
      expect(collectRenderedTestIds(screen.tree.toJSON())).toContain(
        'home-people-row:cleo',
      );
    });
    expect(
      harness
        .requestsFor(BILLING_PEOPLE_PATH)
        .map((request) => request.input)
        .at(-1),
    ).toEqual({ filter: { planId } });
    const ids = collectRenderedTestIds(screen.tree.toJSON());
    expect(ids).not.toContain('home-people-row:ana');
    expect(ids).toContain('home-people-filter-count');
    expect(screen.getTextContent()).toContain('Cleo Park');
    expect(screen.getTextContent()).toContain('homeGovernance.billing.people.count(count=1)');
  });

  it('names each plan as this Home configured it and offers its plans and the base tier in the Plan filter', async () => {
    const configured = homePlansFixture({ planIds: ['plus', 'pro'] });
    const home = await addHome({
      plans: true,
      homePlans: {
        ...configured,
        plans: configured.plans.map((plan) =>
          plan.id === 'plus' ? { ...plan, name: 'Studio · Small teams' } : plan,
        ),
      },
    });
    harness.answer(home, BILLING_PEOPLE_PATH, {
      body: {
        items: [
          billingPerson('ana', 'Ana Silva', 'plus', 'polar'),
          billingPerson('ben', 'Ben Okafor', 'pro', 'polar'),
        ],
        nextCursor: null,
      },
    });

    const screen = await renderPeople(home);

    const planCell = (accountId: string) =>
      screen.tree.root.findByProps({ testID: `home-people-plan:${accountId}:plan` })
        .props.label;
    await waitForHomeGovernance(() => expect(planCell('ana')).toBe('Studio'));
    expect(planCell('ben')).toBe('Pro');
    const planChoices = screen.tree
      .findAll(
        (node) =>
          node.props?.trigger === 'funnel' &&
          typeof node.props?.filter?.onChange === 'function',
      )[0]!
      .props.filter.model.availableFields.find(
        (field: { id: string }) => field.id === 'planId',
      ).valueOptions;
    // Lite is in the Cloud catalog; this Home does not sell it, so it is not a choice.
    expect(planChoices).toEqual([
      { value: 'free', label: 'Cloud Free' },
      { value: 'plus', label: 'Studio' },
      { value: 'pro', label: 'Pro' },
    ]);
  });

  it.each([
    ['an admin who does not own the Home', { plans: true, owner: false }],
    ['a Home that sells no plans', { plans: false }],
    ['a Self-Hosted Home with limits to show and nothing to sell', { plans: true, paid: false }],
  ] as const)('asks nothing about billing for %s', async (_label, options) => {
    const home = await addHome(options);
    const screen = await renderPeople(home);
    await waitForHomeGovernance(() => {
      expect(collectRenderedTestIds(screen.tree.toJSON())).toContain(
        'home-people-row:ana',
      );
    });

    expect(harness.requestsFor(BILLING_PEOPLE_PATH)).toHaveLength(0);
    expect(harness.requestsFor(PLANS_PATH)).toHaveLength(0);
    const ids = collectRenderedTestIds(screen.tree.toJSON());
    expect(ids.some((id) => id.startsWith('home-people-plan:'))).toBe(false);
    expect(ids).not.toContain('home-people-distribute-resets');
    expect(ids).not.toContain('home-people-filter-open');
  });
});
