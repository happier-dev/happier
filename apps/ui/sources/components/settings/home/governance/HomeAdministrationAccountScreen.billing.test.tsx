import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOME_BILLING_PLAN_CANCEL_ACTION_ID_V1 } from '@happier-dev/protocol/home/governance';

// Own testkit modules rather than the barrel: see HomeAdministrationAccountScreen.test.tsx for why the barrel's
// agent catalog import must not bind the real transports before the Home boundaries are installed.
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
  accountDisplayProfileFixture,
  homeAccountDetailFixture,
  homeAccountRowFixture,
  homeAdministrationEventFixture,
  homeGovernanceProjectionFixture,
  homePlansFixture,
} from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { collectRenderedTestIds } from '@/dev/testkit/render/collectRenderedTestIds';
import { decideApprovalAsInbox } from '@/dev/testkit/harness/approvalInbox';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('socket.io-client', async (importOriginal) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(importOriginal),
);
installDisconnectedServerSocketBoundary(() => {});

installSettingsViewCommonModuleMocks({
  storage: 'real',
  router: async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
      router: { push: vi.fn(), back: vi.fn() },
      navigation: { setOptions: vi.fn() },
    }).module;
  },
  // The modal is the presentation boundary: the owner's billing sheets mount beneath it with their real controls.
  modal: async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
      renderCustomModals: true,
      confirmResult: true,
    }).module,
});

// Only the third-party recycler is replaced. The mounted rail and its reads stay real.
vi.mock('@legendapp/list/react-native', async (importOriginal) => {
  const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
  return createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>() }).module;
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);

await loadSyncSingletonForTests();
// The modal and text boundaries resolve to their mocks before the screen's graph loads, so the owner's sheets and
// copy bind the same instances this file presses and reads.
const { Modal, ModalProvider } = await import('@/modal');
const { t } = await import('@/text');
const { Platform } = await import('react-native');
const [{ HomeAdministrationAccountScreen }, { resetHomeGovernanceEngineForTests }] =
  await Promise.all([
    import('./HomeAdministrationAccountScreen'),
    import('@/sync/engine/home/governance/homeGovernanceEngine'),
  ]);

const { HomePeopleCollectionRail } = await import('./HomePeopleCollectionRail');
const { resetHomeAccountRosterEngineForTests } = await import('@/sync/engine/home/governance/homeAccountRosterEngine');
const { resetHomeAccountRosterSnapshotsForTests } = await import('@/sync/store/home/governance/homeAccountRosterSnapshots');

const GOVERNANCE_PATH = '/v1/home/governance/get';
const GET_PATH = '/v1/home/accounts/get';
const AUDIT_PATH = '/v1/home/audit/list';
const BILLING_PEOPLE_PATH = '/v1/home/billing/people/list';
const RESYNC_PATH = '/v1/home/billing/resync';
const PERSON_PATH = '/v1/home/billing/people/get';
/** The Home's public plans: what its owner picks from, with that Home's limits and prices. */
const PLANS_PATH = '/v1/plans';
const PLAN_SET_PATH = '/v1/home/billing/plan/set';
const CANCEL_PATH = '/v1/home/billing/plan/cancel';
const cancelRequests = () => harness.requests.filter(request => new URL(request.path, request.serverUrl).pathname === CANCEL_PATH);

const CREDITS_PATH = '/v1/home/billing/credits/adjust';
const RESET_GRANT_PATH = '/v1/home/billing/reset/grant';
const RESET_TOKEN_PATH = '/v1/home/billing/reset/token/issue';

const RENEWS_AT = Date.UTC(2026, 11, 18);

/** A Polar payer on Pro, renewing; this period's hosted events near their limit. */
function polarPerson() {
  return {
    accountId: 'ada',
    effective: { planId: 'pro', source: 'polar', endsAt: null },
    providerFactsVerified: true,
    providerPlans: [
      { planId: 'pro', source: 'polar', endsAt: RENEWS_AT, renews: true },
    ],
    quota: {
      period: '2026-12',
      expiresAt: '2027-01-01T00:00:00.000Z',
      meters: [
        {
          metric: 'hosted_ingress_events',
          used: 21_480,
          baseLimit: 25_000,
          granted: 0,
          limit: 25_000,
          remaining: 3_520,
        },
        {
          metric: 'voice_seconds',
          used: 2_280,
          baseLimit: 3_600,
          granted: 0,
          limit: 3_600,
          remaining: 1_320,
        },
      ],
    },
  };
}

/** Someone on Cloud Free who pays nothing. */
function freePerson() {
  return {
    accountId: 'ada',
    effective: { planId: null, source: null, endsAt: null },
    providerFactsVerified: true,
    providerPlans: [],
    quota: null,
  };
}

async function addHome(
  options?: Readonly<{
    plansEnabled?: boolean;
    paidPlansEnabled?: boolean;
    projection?: Parameters<typeof homeGovernanceProjectionFixture>[0];
    person?: unknown;
    /** What the Home answers for its plans; Happier Cloud's catalog when not said. */
    plans?: Parameters<typeof harness.answer>[2];
  }>,
): Promise<string> {
  const home = await harness.addHome({
    name: 'Happier Cloud',
    serverUrl: 'https://home-a.example',
    accountId: 'account-admin',
    currentAccount: true,
    plansEnabled: options?.plansEnabled ?? true,
    paidPlansEnabled: options?.paidPlansEnabled ?? options?.plansEnabled ?? true,
  });
  harness.answer(home, GOVERNANCE_PATH, {
    body: homeGovernanceProjectionFixture(options?.projection),
  });
  harness.answer(home, GET_PATH, { body: homeAccountDetailFixture('ada') });
  harness.answer(home, PERSON_PATH, { body: options?.person ?? polarPerson() });
  harness.answer(home, PLANS_PATH, options?.plans ?? { body: homePlansFixture() });
  harness.answer(home, AUDIT_PATH, { body: { items: [], nextCursor: null } });
  return home;
}

async function renderAccount(serverId: string, withRail = false) {
  resetHomeGovernanceEngineForTests();
  const screen = await renderScreen(
    <ModalProvider>
      {withRail ? <HomePeopleCollectionRail serverId={serverId} selectedAccountId="ada" /> : null}
      <HomeAdministrationAccountScreen serverId={serverId} accountId="ada" />
    </ModalProvider>,
  );
  await waitForHomeGovernance(() => {
    expect(collectRenderedTestIds(screen.tree.toJSON())).toContain(
      'home-account-machines',
    );
  });
  return screen;
}

async function renderWithBilling(serverId: string) {
  const screen = await renderAccount(serverId);
  await waitForHomeGovernance(() => {
    expect(collectRenderedTestIds(screen.tree.toJSON())).toContain(
      'home-billing-person-plan',
    );
  });
  return screen;
}

type Screen = Awaited<ReturnType<typeof renderAccount>>;

async function press(screen: Screen, testID: string) {
  await act(async () => {
    await screen.tree.pressByTestIdAsync(testID);
  });
}

async function openSheet(screen: Screen, action: string, sheet: string) {
  // Set plan and Cancel wait for the Home's plans.
  await waitForHomeGovernance(() =>
    expect(
      screen.tree.root.findByProps({ testID: action }).props.disabled,
    ).toBeFalsy(),
  );
  await press(screen, action);
  await waitForHomeGovernance(() => {
    expect(collectRenderedTestIds(screen.tree.toJSON())).toContain(sheet);
  });
}

async function pressPrimary(screen: Screen) {
  await press(screen, 'home-billing-sheet-primary');
}

function hasTestId(screen: Screen, testID: string): boolean {
  return collectRenderedTestIds(screen.tree.toJSON()).includes(testID);
}

function billingRequests(): number {
  return harness.requests.filter(
    (request) =>
      request.path.startsWith('/v1/home/billing/') ||
      request.path === PLANS_PATH,
  ).length;
}

const platformOS = Platform.OS;

beforeEach(async () => {
  installHomeGovernanceBoundaries(harness);
  const { resetHomeGovernanceSnapshotsForTests } =
    await import('@/sync/store/home/governance/homeGovernanceSnapshots');
  resetHomeGovernanceSnapshotsForTests();
  resetHomeAccountRosterEngineForTests();
  resetHomeAccountRosterSnapshotsForTests();
  const { resetServerFeaturesClientForTests } =
    await import('@/sync/api/capabilities/serverFeaturesClient');
  resetServerFeaturesClientForTests();
  await harness.reset();
  Platform.OS = 'web';
});

afterEach(() => {
  Platform.OS = platformOS;
  // The modal boundary keeps what a test opened: close it, so the next test reads only its own sheet.
  Modal.hideAll();
  standardCleanup();
});

describe('a person’s Plan & usage', () => {
  it('shows an owner the plan, who bills it and this period’s limits from one people.get', async () => {
    const home = await addHome();

    const screen = await renderWithBilling(home);

    expect(
      harness.requestsFor(PERSON_PATH).map((request) => request.input),
    ).toEqual([{ accountId: 'ada' }]);
    const plan = screen.tree.root.findByProps({
      testID: 'home-billing-person-plan',
    });
    expect(plan.props.title).toBe('Pro · Always-On');
    expect(hasTestId(screen, 'home-billing-person-source')).toBe(true);
    expect(hasTestId(screen, 'home-billing-person-set-plan')).toBe(true);
    expect(hasTestId(screen, 'home-billing-person-cancel')).toBe(true);
    expect(hasTestId(screen, 'home-billing-person-limits')).toBe(true);
  });

  it.each([
    { name: 'a smaller plan', payer: { nextPlan: { planId: 'plus', interval: 'month' } }, then: 'plan=Plus · ' },
    { name: 'monthly billing', payer: { interval: 'year', nextInterval: 'month' }, then: 'plan=Pro · ' },
  ])('says that the next renewal moves to $name', async ({ payer, then }) => {
    const person = polarPerson();
    const home = await addHome({
      person: { ...person, providerPlans: [{ ...person.providerPlans[0], ...payer }] },
      plans: { body: homePlansFixture({ planIds: ['plus', 'pro'] }) },
    });
    const screen = await renderWithBilling(home);
    const plan = screen.tree.root.findByProps({ testID: 'home-billing-person-plan' });
    const facts = String(plan.props.subtitle);
    expect(facts.indexOf('homeGovernance.billing.person.renews(')).toBeGreaterThan(-1);
    const next = facts.split('homeGovernance.billing.person.thenPlan(')[1];
    expect(next).toContain(then);
    expect(next).toMatch(/homeGovernance\.billing\.sheets\.perMonth\(.*\d/);
  });

  it('offers the same Polar tier monthly at renewal while the payer is on the yearly tier', async () => {
    const home = await addHome({
      person: {
        ...polarPerson(),
        polarSubscriptionId: 'sub-yearly-plus',
        effective: { planId: 'plus', source: 'polar', endsAt: null },
        providerPlans: [
          { planId: 'plus', source: 'polar', endsAt: RENEWS_AT, renews: true, interval: 'year' },
        ],
      },
      plans: { body: homePlansFixture({ planIds: ['plus', 'pro'] }) },
    });
    const screen = await renderWithBilling(home);
    await openSheet(screen, 'home-billing-person-set-plan', 'home-billing-set-plan-body');
    const currentPlus = screen.tree.root.findAllByProps({ testID: 'home-billing-set-plan-plan:plus' });
    expect(currentPlus.some((row) => row.props.disabled === true || row.props.accessibilityState?.disabled === true)).toBe(false);
    await press(screen, 'home-billing-set-plan-plan:plus');
    expect(screen.tree.root.findByType('ModalChromeFacts').props.chrome.subtitle)
      .toContain(t('homeGovernance.billing.sheets.changesToMonthly'));
    harness.answer(home, PLAN_SET_PATH, { body: { kind: 'polar', subscriptionId: 'polar-test', providerRecoveryNeeded: false } });
    await pressPrimary(screen);
    expect(harness.requestsFor(PLAN_SET_PATH).map((request) => request.input)).toEqual([
      { accountId: 'ada', planId: 'plus', effectiveAt: 'renewal', reviewedSource: {
        subscriptionId: 'sub-yearly-plus', planId: 'plus', interval: 'year', endsAt: RENEWS_AT, renews: true,
      } },
    ]);
  });

  it('re-reads the payer and closes the plan sheet when the result could not be confirmed', async () => {
    const reviewed = { ...polarPerson(), polarSubscriptionId: 'sub-reviewed' };
    const home = await addHome({ person: reviewed, plans: { body: homePlansFixture({ planIds: ['plus', 'pro'] }) } });
    const screen = await renderWithBilling(home);
    await openSheet(screen, 'home-billing-person-set-plan', 'home-billing-set-plan-body');
    await press(screen, 'home-billing-set-plan-plan:plus');
    harness.answer(home, PLAN_SET_PATH, { status: 409, body: { error: 'plan_change_unconfirmed' } });
    harness.answer(home, PERSON_PATH, { body: { ...reviewed,
      effective: { ...reviewed.effective, planId: 'plus' },
      providerPlans: [{ ...reviewed.providerPlans[0], planId: 'plus' }],
    } });
    await pressPrimary(screen);

    await waitForHomeGovernance(() => expect(hasTestId(screen, 'home-billing-set-plan-body')).toBe(false));
    await waitForHomeGovernance(() => expect(screen.tree.root.findByProps({
      testID: 'home-billing-person-plan',
    }).props.title).toContain('Plus'));
    expect(harness.requestsFor(PLAN_SET_PATH)).toHaveLength(1);
    expect(harness.requestsFor(PERSON_PATH)).toHaveLength(2);
  });

  it('does not offer to switch the current annual-only Polar tier to monthly', async () => {
    const catalogue = homePlansFixture({ planIds: ['plus', 'pro'] });
    const home = await addHome({
      person: {
        ...polarPerson(),
        effective: { planId: 'plus', source: 'polar', endsAt: null },
        providerPlans: [
          { planId: 'plus', source: 'polar', endsAt: RENEWS_AT, renews: true, interval: 'year' },
        ],
      },
      plans: { body: { ...catalogue, plans: catalogue.plans.map(plan => plan.id === 'plus'
        ? { ...plan, prices: [{ interval: 'year', amountMinor: 6_900, currency: 'usd' }] }
        : plan) } },
    });
    const screen = await renderWithBilling(home);
    await openSheet(screen, 'home-billing-person-set-plan', 'home-billing-set-plan-body');
    const plusOptions = screen.tree.root.findAllByProps({ testID: 'home-billing-set-plan-plan:plus' });
    const unavailable = plusOptions.length === 0 || plusOptions.some(row =>
      row.props.disabled === true || row.props.accessibilityState?.disabled === true);
    expect(unavailable, 'the current annual-only tier has no monthly product to switch to').toBe(true);
  });

  it('uses the Polar payer’s tier even while a grant supplies their current benefits', async () => {
    const home = await addHome({
      person: {
        ...polarPerson(),
        effective: { planId: 'pro', source: 'manual', endsAt: null },
        providerPlans: [{ planId: 'plus', source: 'polar', endsAt: RENEWS_AT, renews: true, interval: 'month' }],
      },
    });
    const screen = await renderWithBilling(home);
    await openSheet(screen, 'home-billing-person-set-plan', 'home-billing-set-plan-body');
    const disabled = (planId: string) => screen.tree.root
      .findAllByProps({ testID: `home-billing-set-plan-plan:${planId}` })
      .some((row) => row.props.disabled === true || row.props.accessibilityState?.disabled === true);
    expect(disabled('plus')).toBe(true);
    expect(disabled('pro')).toBe(false);
  });

  it('fires no billing request for an admin who isn’t an owner', async () => {
    const home = await addHome({
      projection: {
        viewer: {
          accountId: 'account-admin',
          homeRole: 'admin',
          status: 'active',
        },
        capabilities: {
          viewAdministration: true,
          manageAccounts: true,
          manageHomeRoles: false,
          manageTeamCreationPolicy: true,
          manageAuthentication: false,
          manageHomeSettings: false,
          eraseAccounts: false,
          createTeam: true,
          manageAllTeams: true,
        },
      },
    });

    const screen = await renderAccount(home);

    expect(hasTestId(screen, 'home-billing-person')).toBe(false);
    expect(billingRequests()).toBe(0);
  });

  it('fires no billing request on a self-hosted Home that sells no plans', async () => {
    const home = await addHome({ plansEnabled: false });

    const screen = await renderAccount(home);

    expect(hasTestId(screen, 'home-billing-person')).toBe(false);
    expect(billingRequests()).toBe(0);
  });

  it('fires no billing request on a Self-Hosted Home with limits to show and nothing to sell', async () => {
    const home = await addHome({ plansEnabled: true, paidPlansEnabled: false });

    const screen = await renderAccount(home);

    expect(hasTestId(screen, 'home-billing-person')).toBe(false);
    expect(billingRequests()).toBe(0);
  });

  it('keeps the last read through a failed one: Set plan and Cancel wait, credits still work', async () => {
    const home = await addHome();
    const screen = await renderWithBilling(home);
    harness.answer(home, PERSON_PATH, {
      status: 503,
      body: { error: 'home_billing_provider_unavailable' },
    });

    await act(async () => {
      const { homeBillingPersonRead } =
        await import('@/sync/engine/home/governance/homeBillingReads');
      await homeBillingPersonRead.refresh(
        homeBillingPersonRead.targetFor(
          { serverId: home, accountId: 'account-admin' },
          'ada',
        ),
      );
    });

    await waitForHomeGovernance(() =>
      expect(hasTestId(screen, 'home-billing-person-stale')).toBe(true),
    );
    expect(hasTestId(screen, 'home-billing-person-plan')).toBe(true);
    expect(
      screen.tree.root.findByProps({ testID: 'home-billing-person-set-plan' })
        .props.disabled,
    ).toBe(true);
    expect(
      screen.tree.root.findByProps({ testID: 'home-billing-person-cancel' })
        .props.disabled,
    ).toBe(true);
    expect(
      screen.tree.root.findByProps({ testID: 'home-billing-person-credits' })
        .props.disabled,
    ).toBeFalsy();
  });

  it('reads unverified provider facts as unverified, never as no payer', async () => {
    const home = await addHome({
      person: {
        ...polarPerson(),
        effective: { planId: 'pro', source: 'polar', endsAt: Date.now() + 30 * 86_400_000 },
        providerFactsVerified: false,
      },
    });

    const screen = await renderWithBilling(home);

    const subtitle = screen.tree.root.findByProps({
      testID: 'home-billing-person-plan',
    }).props.subtitle as string;
    // The date may be a renewal, so the line names no end.
    expect(subtitle).toBe(t('homeGovernance.billing.person.unverified'));
    for (const testID of ['home-billing-person-set-plan', 'home-billing-person-cancel']) {
      expect(screen.tree.root.findByProps({ testID }).props.disabled).toBe(true);
    }
  });
});

describe('the billing sheets', () => {
  it('changes a Polar payer’s plan at renewal with the note, and re-reads the person', async () => {
    const home = await addHome({ person: { ...polarPerson(), polarSubscriptionId: 'sub-1' } });
    harness.answer(home, PLAN_SET_PATH, {
      body: {
        kind: 'polar',
        subscriptionId: 'sub-1',
        providerRecoveryNeeded: false,
      },
    });
    const screen = await renderWithBilling(home);

    await openSheet(
      screen,
      'home-billing-person-set-plan',
      'home-billing-set-plan-body',
    );
    await press(screen, 'home-billing-set-plan-plan:plus');
    await press(screen, 'home-billing-set-plan-when:renewal');
    await act(async () => {
      screen.tree.changeTextByTestId(
        'home-billing-sheet-note',
        'Asked by email',
      );
    });
    await pressPrimary(screen);

    await waitForHomeGovernance(() =>
      expect(hasTestId(screen, 'home-billing-set-plan-done')).toBe(true),
    );
    expect(
      harness.requestsFor(PLAN_SET_PATH).map((request) => request.input),
    ).toEqual([
      {
        accountId: 'ada',
        planId: 'plus',
        effectiveAt: 'renewal',
        reason: 'Asked by email',
        reviewedSource: { subscriptionId: 'sub-1', planId: 'pro', interval: 'month', endsAt: RENEWS_AT, renews: true },
      },
    ]);
    await waitForHomeGovernance(() =>
      expect(harness.requestsFor(PERSON_PATH)).toHaveLength(2),
    );
  });

  it('grants a plan without an end date and updates the open People rail', async () => {
    const home = await addHome({ person: freePerson() });
    const roster = [homeAccountRowFixture('ada'), homeAccountRowFixture('grace')];
    harness.answer(home, '/v1/home/accounts/list', { body: { items: roster, nextCursor: null } });
    let granted = false;
    harness.answer(home, BILLING_PEOPLE_PATH, {
      select: () => ({ body: {
        items: roster.map(({ accountId, profile, homeRole, status }) => ({
          accountId, profile, homeRole, status,
          planId: granted && accountId === 'ada' ? 'pro' : null,
          source: granted && accountId === 'ada' ? 'manual_grant' : null,
          planEndsAt: null,
        })),
        nextCursor: null,
      } }),
    });
    harness.answer(home, PERSON_PATH, {
      select: () => ({ body: { ...freePerson(), effective: {
        planId: granted ? 'pro' : null, source: granted ? 'manual_grant' : null, endsAt: null,
      } } }),
    });
    harness.answer(home, PLAN_SET_PATH, {
      select: () => {
        granted = true;
        return { body: { kind: 'grant', grantId: 'grant-1', providerRecoveryNeeded: false } };
      },
    });
    const screen = await renderAccount(home, true);
    const railPlan = (id: string) => screen.tree.root.findByProps({ testID: `home-people-rail-row:${id}` }).props.subtitle;
    const detailPlan = () => screen.tree.root.findByProps({ testID: 'home-billing-person-plan' }).props.title;
    await waitForHomeGovernance(() => {
      expect(railPlan('ada')).toContain('Free');
      expect(railPlan('grace')).toContain('Free');
      expect(detailPlan()).toContain('Free');
    });

    await openSheet(
      screen,
      'home-billing-person-set-plan',
      'home-billing-set-plan-body',
    );
    await press(screen, 'home-billing-set-plan-plan:pro');
    await pressPrimary(screen);

    await waitForHomeGovernance(() =>
      expect(hasTestId(screen, 'home-billing-set-plan-done')).toBe(true),
    );
    expect(
      harness.requestsFor(PLAN_SET_PATH).map((request) => request.input),
    ).toEqual([{ accountId: 'ada', planId: 'pro', endsAt: null }]);
    await waitForHomeGovernance(() => expect(detailPlan()).toContain('Pro'));
    await waitForHomeGovernance(() => expect(railPlan('ada')).toContain('Pro'));
    expect(railPlan('grace')).toContain('Free');
    expect(harness.requestsFor(BILLING_PEOPLE_PATH).map(request => request.input))
      .toEqual([{ filter: { accountIds: ['ada', 'grace'] }, limit: 2 }]);
  });

  it('shows the Home’s typed refusal in the sheet and keeps the choice', async () => {
    const home = await addHome({ person: { ...polarPerson(), polarSubscriptionId: 'sub-1' } });
    harness.answer(home, PLAN_SET_PATH, {
      status: 409,
      body: { error: 'home_billing_provider_managed' },
    });
    const screen = await renderWithBilling(home);

    await openSheet(
      screen,
      'home-billing-person-set-plan',
      'home-billing-set-plan-body',
    );
    await press(screen, 'home-billing-set-plan-plan:plus');
    await pressPrimary(screen);

    await waitForHomeGovernance(() =>
      expect(hasTestId(screen, 'home-billing-sheet-refusal')).toBe(true),
    );
    expect(
      screen.tree.root.findByProps({ testID: 'home-billing-sheet-refusal' })
        .props.title,
    ).toBe(t('homeGovernance.billing.sheets.refused.providerManaged'));
    expect(hasTestId(screen, 'home-billing-set-plan-body')).toBe(true);
  });

  it('cancels a Polar subscription now with a refund, and says the refund was refused and why', async () => {
    const home = await addHome({ person: { ...polarPerson(), polarSubscriptionId: 'sub-1' } });
    harness.answer(home, CANCEL_PATH, {
      body: {
        kind: 'polar',
        subscriptionId: 'sub-1',
        providerRecoveryNeeded: false,
        refund: { status: 'refused', reason: 'already_refunded' },
      },
    });
    const screen = await renderWithBilling(home);

    await openSheet(
      screen,
      'home-billing-person-cancel',
      'home-billing-cancel-body',
    );
    await press(screen, 'home-billing-cancel-timing:now');
    await act(async () => {
      // The switch control itself (its line carries the same testID without the native handler).
      screen.tree.root
        .findAllByProps({ testID: 'home-billing-cancel-refund-switch' })
        .find((node) => typeof node.props.onValueChange === 'function')!
        .props.onValueChange(true);
    });
    await pressPrimary(screen);

    await waitForHomeGovernance(() =>
      expect(hasTestId(screen, 'home-billing-cancel-done')).toBe(true),
    );
    expect(
      cancelRequests().map((request) => request.input),
    ).toEqual([{ accountId: 'ada', target: 'polar', timing: 'now', subscriptionId: 'sub-1', refundLastOrder: true }]);
    expect(JSON.stringify(screen.tree.toJSON())).toContain(
      t('homeGovernance.billing.sheets.refundRefused', {
        reason: t('homeGovernance.billing.sheets.refundReasonAlreadyRefunded'),
      }),
    );
    // The sheet's header says it; its body does not say it again.
    expect(JSON.stringify(screen.tree.toJSON()).split(t('homeGovernance.billing.sheets.refundRefused', {
      reason: t('homeGovernance.billing.sheets.refundReasonAlreadyRefunded'),
    }))).toHaveLength(2);
  });

  it('says a cancelled plan has ended and offers nothing left to cancel', async () => {
    const endedAt = Date.now() - 60_000;
    const home = await addHome({ person: {
      ...polarPerson(), effective: { planId: 'pro', source: 'polar', endsAt: endedAt }, providerPlans: [],
    } });
    const screen = await renderWithBilling(home);

    const { formatHomeBillingDay } = await import('../billing/homeBillingPresentation');
    const plan = screen.tree.root.findByProps({ testID: 'home-billing-person-plan' });
    expect(plan.props.subtitle).toContain(
      t('homeGovernance.billing.person.ended', { date: formatHomeBillingDay(endedAt) }),
    );
    expect(hasTestId(screen, 'home-billing-person-cancel')).toBe(false);
    expect(hasTestId(screen, 'home-billing-person-set-plan')).toBe(true);
  });

  it('closes the cancel sheet and shows the new plan when another one replaced it meanwhile', async () => {
    const home = await addHome({ person: { ...polarPerson(), polarSubscriptionId: 'sub-1' } });
    harness.answer(home, CANCEL_PATH, { status: 409, body: { error: 'home_billing_plan_changed' } });
    const screen = await renderWithBilling(home);
    await openSheet(screen, 'home-billing-person-cancel', 'home-billing-cancel-body');
    await pressPrimary(screen);

    await waitForHomeGovernance(() => expect(hasTestId(screen, 'home-billing-cancel-body')).toBe(false));
    await waitForHomeGovernance(() => expect(harness.requestsFor(PERSON_PATH)).toHaveLength(2));
    expect(cancelRequests()).toHaveLength(1);
  });

  it.each([
    { currency: 'eur', providerStatus: 'succeeded', expected: '€5.00' },
    { currency: 'eur', providerStatus: 'pending', expected: '€5.00' },
    { currency: undefined, providerStatus: 'succeeded', expected: null },
  ] as const)('shows a $providerStatus refund retry receipt in its currency ($currency)', async ({ currency, providerStatus, expected }) => {
    const home = await addHome({ person: {
      ...polarPerson(),
      effective: { planId: 'free', source: 'default', endsAt: null },
      providerPlans: [],
      polarRefundRetrySubscriptionId: 'sub-ended',
    } });
    harness.answer(home, CANCEL_PATH, {
      body: {
        kind: 'polar', subscriptionId: 'sub-ended', providerRecoveryNeeded: false,
        refund: { status: 'submitted', orderId: 'order-ended', refundId: 'refund-ended', amountCents: 500, providerStatus, ...(currency ? { currency } : {}) },
      },
    });
    const screen = await renderWithBilling(home);

    await openSheet(screen, 'home-billing-person-refund-retry', 'home-billing-cancel-body');
    expect(hasTestId(screen, 'home-billing-cancel-timing:now')).toBe(false);
    await pressPrimary(screen);

    await waitForHomeGovernance(() =>
      expect(hasTestId(screen, 'home-billing-cancel-done')).toBe(true),
    );
    const receipt = JSON.stringify(screen.tree.toJSON());
    if (expected) expect(receipt.includes(expected)).toBe(true);
    else expect(receipt.includes('$5.00')).toBe(false);
    expect(cancelRequests().map(request => request.input)).toEqual([
      { accountId: 'ada', target: 'polar', timing: 'now', refundLastOrder: true, retryRefundForSubscriptionId: 'sub-ended' },
    ]);
  });

  it('explains why a normally ended plan cannot be refunded here and clears the offer after refresh', async () => {
    const person = freePerson();
    const home = await addHome({ person: { ...person, polarRefundRetrySubscriptionId: 'sub-ended' } });
    harness.answer(home, CANCEL_PATH, {
      select: () => {
        harness.answer(home, PERSON_PATH, { body: person });
        return { body: {
          kind: 'polar', subscriptionId: 'sub-ended', providerRecoveryNeeded: false,
          refund: { status: 'refused', reason: 'ended_normally' },
        } };
      },
    });
    const screen = await renderWithBilling(home);

    await openSheet(screen, 'home-billing-person-refund-retry', 'home-billing-cancel-body');
    await pressPrimary(screen);

    await waitForHomeGovernance(() => {
      expect(hasTestId(screen, 'home-billing-cancel-done')).toBe(true);
      expect(JSON.stringify(screen.tree.toJSON())).toContain(
        t('homeGovernance.billing.sheets.refundRefused', {
          reason: t('homeGovernance.billing.sheets.refundReasonEndedNormally'),
        }),
      );
      expect(hasTestId(screen, 'home-billing-person-refund-retry')).toBe(false);
    });
  });

  it('retries a refund for the subscription that ended, not for the plan they have today', async () => {
    const home = await addHome({ person: { ...polarPerson(), polarRefundRetrySubscriptionId: 'sub-ended' } });
    const screen = await renderWithBilling(home);

    await openSheet(screen, 'home-billing-person-refund-retry', 'home-billing-cancel-body');
    const texts = screen.tree.root.findByProps({ testID: 'home-billing-sheet-who' })
      .findAll((node) => typeof node.props.children === 'string').map((node) => String(node.props.children));
    expect(texts).toContain(t('homeGovernance.billing.sheets.cancelledTitle'));
    expect(texts.join(' ')).not.toContain('Pro');
  });

  it.each([
    { renews: true, says: 'renews', hides: 'ends' },
    { renews: false, says: 'ends', hides: 'renews' },
  ])('says only that a plan $says at the end of its period', async ({ renews, says, hides }) => {
    const person = polarPerson();
    const endsAt = Date.now() + 30 * 86_400_000;
    const home = await addHome({ person: {
      ...person, effective: { ...person.effective, endsAt },
      providerPlans: [{ ...person.providerPlans[0], endsAt, renews }],
    } });
    const screen = await renderWithBilling(home);

    const facts = String(screen.tree.root.findByProps({ testID: 'home-billing-person-plan' }).props.subtitle);
    expect(facts).toContain(`homeGovernance.billing.person.${says}(`);
    expect(facts).not.toContain(`homeGovernance.billing.person.${hides}(`);
  });

  it.each(['grant-plus', undefined])('shows and ends the Home grant a Polar plan outranks (J08, ID %s)', async (grantId) => {
    const GRANT_ENDS = Date.UTC(2027, 0, 4);
    const home = await addHome({
      person: { ...polarPerson(), manualGrant: { grantId, planId: 'plus', endsAt: GRANT_ENDS } },
    });
    harness.answer(home, CANCEL_PATH, {
      body: { kind: 'grant', revoked: 1, providerRecoveryNeeded: false },
    });
    const screen = await renderWithBilling(home);

    // Both things this Home can end stand side by side, and the facts name the grant Pro hides.
    expect(hasTestId(screen, 'home-billing-person-cancel')).toBe(true);
    expect(JSON.stringify(screen.tree.toJSON())).toContain(
      'homeGovernance.billing.person.grantEnds(',
    );
    await openSheet(
      screen,
      'home-billing-person-end-grant',
      'home-billing-cancel-body',
    );
    // They keep the Pro they pay for, so nothing they have changes.
    expect(hasTestId(screen, 'home-billing-cancel-changes')).toBe(false);
    await pressPrimary(screen);

    await waitForHomeGovernance(() =>
      expect(hasTestId(screen, 'home-billing-cancel-done')).toBe(true),
    );
    expect(
      cancelRequests().map((request) => request.input),
    ).toEqual([{ accountId: 'ada', target: 'grant', timing: 'now', ...(grantId && { grantId }) }]);
  });

  it.each(['polar', 'app_store'])('shows the remaining %s plan before ending a grant (J08)', async (source) => {
    const GRANT_ENDS = Date.UTC(2027, 0, 4);
    const home = await addHome({
      person: {
        ...polarPerson(),
        effective: { planId: 'pro', source: 'manual', endsAt: GRANT_ENDS },
        manualGrant: { planId: 'pro', endsAt: GRANT_ENDS },
        providerPlanAfterGrantEnds: 'plus',
        providerPlans: [
          { planId: 'plus', source, endsAt: RENEWS_AT, renews: true },
        ],
      },
    });
    const screen = await renderWithBilling(home);

    await openSheet(
      screen,
      'home-billing-person-end-grant',
      'home-billing-cancel-body',
    );
    const changes = screen.tree.root
      .findAllByProps({ testID: 'home-billing-cancel-changes' })
      .find((node) => node.props.to?.id !== undefined)!;
    expect([changes.props.from.id, changes.props.to.id]).toEqual(['pro', 'plus']);
  });

  it('uses the signed remaining plan and changes it when the owner selects immediate cancellation', async () => {
    const home = await addHome({
      person: {
        ...polarPerson(),
        polarCancellationPlans: { now: 'plus', periodEnd: null },
      },
    });
    const screen = await renderWithBilling(home);
    await openSheet(screen, 'home-billing-person-cancel', 'home-billing-cancel-body');
    const nextPlan = () => screen.tree.root.findAllByProps({ testID: 'home-billing-cancel-changes' })
      .find(node => node.props.to !== undefined)?.props.to.id;
    expect(nextPlan()).toBeNull();
    await press(screen, 'home-billing-cancel-timing:now');
    expect(nextPlan()).toBe('plus');
  });

  it('lets an agent propose ending a grant and reaches the Home only after approval', async () => {
    const serverId = await addHome();
    const input = { accountId: 'ada', target: 'grant', timing: 'now' };
    harness.answer(serverId, CANCEL_PATH, { body: { kind: 'grant', revoked: 1, providerRecoveryNeeded: false } });
    const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
    const { classifyHomeActionOutcome } = await import('@/sync/ops/home/homeActionOutcome');
    const execute = scopedHomeActionExecutor({ serverId, accountId: 'account-admin' });
    const id = HOME_BILLING_PLAN_CANCEL_ACTION_ID_V1;

    const outcome = classifyHomeActionOutcome(await execute(id, input, { surface: 'agent', authority: 'account_automation' }), id);
    expect(outcome).toMatchObject({ kind: 'approval_pending' });
    expect(cancelRequests()).toHaveLength(0);
    if (outcome.kind !== 'approval_pending') throw new Error('Expected the grant cancellation approval');

    await expect(decideApprovalAsInbox(serverId, outcome.artifactId, 'approve')).resolves.toMatchObject({
      ok: true, result: { status: 'executed' },
    });
    expect(cancelRequests().map(request => request.input)).toEqual([input]);
  });

  it('shows no plan change when cancelling a Polar subscription a higher Home grant outranks (J08)', async () => {
    const GRANT_ENDS = Date.UTC(2027, 0, 4);
    const home = await addHome({
      person: {
        ...polarPerson(),
        effective: { planId: 'pro', source: 'manual', endsAt: GRANT_ENDS },
        manualGrant: { planId: 'pro', endsAt: GRANT_ENDS },
        providerPlans: [
          { planId: 'plus', source: 'polar', endsAt: RENEWS_AT, renews: true },
        ],
      },
    });
    const screen = await renderWithBilling(home);

    await openSheet(
      screen,
      'home-billing-person-cancel',
      'home-billing-cancel-body',
    );
    // The grant keeps them on Pro either way, so nothing they have changes.
    expect(hasTestId(screen, 'home-billing-cancel-changes')).toBe(false);
  });

  it('adds voice minutes in seconds and keeps one key across a retry', async () => {
    const home = await addHome();
    harness.answer(home, CREDITS_PATH, {
      status: 409,
      body: { error: 'home_billing_provider_unavailable' },
    });
    const screen = await renderWithBilling(home);

    await openSheet(
      screen,
      'home-billing-person-credits',
      'home-billing-credits-body',
    );
    for (let step = 0; step < 10; step += 1)
      await press(screen, 'home-billing-credits:voice_seconds.increment');
    await pressPrimary(screen);
    await waitForHomeGovernance(() =>
      expect(hasTestId(screen, 'home-billing-sheet-refusal')).toBe(true),
    );
    harness.answer(home, CREDITS_PATH, { body: { balance: 14_400 } });
    await pressPrimary(screen);

    await waitForHomeGovernance(() =>
      expect(hasTestId(screen, 'home-billing-credits-done')).toBe(true),
    );
    const inputs = harness
      .requestsFor(CREDITS_PATH)
      .map((request) => request.input as Record<string, unknown>);
    expect(inputs.length).toBeGreaterThanOrEqual(2);
    expect(inputs.map(({ key: _key, ...rest }) => rest)).toEqual(
      inputs.map(() => ({
        accountId: 'ada',
        meter: 'voice_seconds',
        amount: 6_000,
      })),
    );
    expect(new Set(inputs.map((input) => input.key)).size).toBe(1);
  });

  it('resets one limit by a full limit, and gives a token the person claims themselves', async () => {
    const home = await addHome();
    harness.answer(home, RESET_GRANT_PATH, {
      body: { grantId: 'grant-r', expiresAt: Date.UTC(2027, 0, 1) },
    });
    harness.answer(home, RESET_TOKEN_PATH, {
      body: {
        token: 'rst_token_value',
        grantId: 'grant-t',
        claimExpiresAt: Date.UTC(2027, 0, 31),
      },
    });
    const screen = await renderWithBilling(home);

    await openSheet(
      screen,
      'home-billing-person-reset',
      'home-billing-reset-body',
    );
    await pressPrimary(screen);
    await waitForHomeGovernance(() =>
      expect(hasTestId(screen, 'home-billing-reset-done')).toBe(true),
    );
    expect(
      harness.requestsFor(RESET_GRANT_PATH).map((request) => request.input),
    ).toEqual([
      { accountId: 'ada', meter: 'hosted_ingress_events', amount: 25_000, key: expect.any(String) },
    ]);
    await press(screen, 'home-billing-sheet-done');

    await openSheet(
      screen,
      'home-billing-person-reset',
      'home-billing-reset-body',
    );
    await press(screen, 'home-billing-reset-meter:voice_seconds');
    await press(screen, 'home-billing-reset-how:token');
    await pressPrimary(screen);
    await waitForHomeGovernance(() =>
      expect(hasTestId(screen, 'home-billing-reset-token')).toBe(true),
    );
    expect(
      harness.requestsFor(RESET_TOKEN_PATH).map((request) => request.input),
    ).toEqual([{ accountId: 'ada', meter: 'voice_seconds', amount: 3_600, key: expect.any(String) }]);
    expect(JSON.stringify(screen.tree.toJSON())).toContain('rst_token_value');
  });

  it.each(['claimable', 'redeemed'])('uses the same gift key after a retry when it is %s', async (state) => {
    const home = await addHome();
    harness.answer(home, RESET_TOKEN_PATH, { status: 503, body: { error: 'home_billing_provider_unavailable' } });
    const screen = await renderWithBilling(home);
    await openSheet(screen, 'home-billing-person-reset', 'home-billing-reset-body');
    await press(screen, 'home-billing-reset-meter:voice_seconds');
    await press(screen, 'home-billing-reset-how:token');
    await pressPrimary(screen);
    await waitForHomeGovernance(() =>
      expect(hasTestId(screen, 'home-billing-sheet-refusal')).toBe(true),
    );
    harness.answer(home, RESET_TOKEN_PATH, { body: state === 'redeemed'
      ? { grantId: 'committed-gift', status: 'redeemed', redeemedAt: Date.now() }
      : { token: 'committed-token', grantId: 'committed-gift', claimExpiresAt: Date.now() + 86_400_000 } });
    await pressPrimary(screen);
    if (state === 'redeemed') {
      await waitForHomeGovernance(() => expect(hasTestId(screen, 'home-billing-reset-done')).toBe(true));
      expect(hasTestId(screen, 'home-billing-reset-token')).toBe(false);
      expect(hasTestId(screen, 'home-billing-sheet-refusal')).toBe(false);
    } else {
      await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('committed-token'));
    }
    const keys = harness.requestsFor(RESET_TOKEN_PATH).map((request) =>
      (request.input as { key?: string }).key);
    expect(keys).toEqual([expect.any(String), keys[0]]);
  });
});

describe('resets for a paid Team member', () => {
  it('applies the Team allowance after switching from a personal token', async () => {
    const person = polarPerson();
    person.effective.source = 'team';
    const home = await addHome({
      person: {
        ...person,
        quota: {
          ...person.quota,
          meters: person.quota.meters.map((meter) => ({
            ...meter,
            ownerKind: meter.metric === 'voice_seconds' ? 'account' : 'team',
          })),
        },
      },
    });
    harness.answer(home, RESET_GRANT_PATH, {
      body: { grantId: 'team-grant', expiresAt: Date.UTC(2027, 0, 1) },
    });
    const screen = await renderWithBilling(home);

    await openSheet(screen, 'home-billing-person-reset', 'home-billing-reset-body');
    expect(hasTestId(screen, 'home-billing-reset-how:grant')).toBe(true);
    expect.soft(hasTestId(screen, 'home-billing-reset-how:token')).toBe(false);
    await press(screen, 'home-billing-reset-meter:voice_seconds');
    await press(screen, 'home-billing-reset-how:token');
    await press(screen, 'home-billing-reset-meter:hosted_ingress_events');
    expect(hasTestId(screen, 'home-billing-reset-how:grant')).toBe(true);
    expect.soft(hasTestId(screen, 'home-billing-reset-how:token')).toBe(false);
    await pressPrimary(screen);

    expect(harness.requestsFor(RESET_TOKEN_PATH)).toHaveLength(0);
    await waitForHomeGovernance(() =>
      expect(hasTestId(screen, 'home-billing-reset-done')).toBe(true),
    );
    expect(harness.requestsFor(RESET_GRANT_PATH).map((request) => request.input)).toEqual([
      { accountId: 'ada', meter: 'hosted_ingress_events', amount: 25_000, key: expect.any(String) },
    ]);
  });
});

describe('the plans a Home sells', () => {
  it('offers only the plans this Home configured, with its own limits, never a catalog plan it does not sell', async () => {
    const home = await addHome({
      person: freePerson(),
      plans: {
        body: homePlansFixture({
          planIds: ['plus', 'pro'],
          limits: { plus: { sessionRetentionDays: 777 } },
        }),
      },
    });
    const screen = await renderWithBilling(home);

    await openSheet(
      screen,
      'home-billing-person-set-plan',
      'home-billing-set-plan-body',
    );

    expect(hasTestId(screen, 'home-billing-set-plan-plan:plus')).toBe(true);
    expect(hasTestId(screen, 'home-billing-set-plan-plan:pro')).toBe(true);
    await press(screen, 'home-billing-set-plan-plan:plus');
    // What changes compares the Home's own number for Plus, not the catalog's.
    expect(hasTestId(screen, 'home-billing-set-plan-changes')).toBe(true);
    expect(JSON.stringify(screen.tree.toJSON())).toContain('777');
    expect(harness.requestsFor(PLANS_PATH)).toHaveLength(1);
  });

  it('holds Set plan and Cancel while the Home’s plans cannot be read, and keeps credits and resets', async () => {
    const home = await addHome({
      plans: { status: 503, body: { error: 'unavailable' } },
    });

    const screen = await renderWithBilling(home);

    await waitForHomeGovernance(() =>
      expect(hasTestId(screen, 'home-billing-person-stale')).toBe(true),
    );
    const disabled = (testID: string) =>
      screen.tree.root.findByProps({ testID }).props.disabled;
    expect(disabled('home-billing-person-set-plan')).toBe(true);
    expect(disabled('home-billing-person-cancel')).toBe(true);
    expect(disabled('home-billing-person-credits')).toBeFalsy();
    expect(disabled('home-billing-person-reset')).toBeFalsy();
  });
});

describe('prices', () => {
  const hasPrice = (screen: Screen) =>
    /\$\d/.test(JSON.stringify(screen.tree.toJSON()));

  it('shows the Home’s prices where the app sells plans', async () => {
    const home = await addHome();
    const screen = await renderWithBilling(home);

    await waitForHomeGovernance(() =>
      expect(
        screen.tree.root.findByProps({ testID: 'home-billing-person-plan' })
          .props.subtitle,
      ).toContain('$19'),
    );
    await openSheet(
      screen,
      'home-billing-person-set-plan',
      'home-billing-set-plan-body',
    );
    await press(screen, 'home-billing-set-plan-plan:plus');

    expect(hasTestId(screen, 'home-billing-set-plan-prices')).toBe(true);
    expect(JSON.stringify(screen.tree.toJSON())).toContain('$6.99');
  });

  it('names plans, limits and actions on a native app without a price in Plan & usage or a payer’s Set plan', async () => {
    Platform.OS = 'ios';
    const home = await addHome();
    const screen = await renderWithBilling(home);

    await openSheet(
      screen,
      'home-billing-person-set-plan',
      'home-billing-set-plan-body',
    );

    expect(
      screen.tree.root.findByProps({ testID: 'home-billing-person-plan' })
        .props.title,
    ).toBe('Pro · Always-On');
    expect(hasTestId(screen, 'home-billing-person-credits')).toBe(true);
    expect(hasTestId(screen, 'home-billing-person-reset')).toBe(true);
    expect(hasTestId(screen, 'home-billing-set-plan-plan:plus')).toBe(true);
    await press(screen, 'home-billing-set-plan-plan:plus');
    // The change still says what it changes; the receipt of two prices is not drawn.
    expect(hasTestId(screen, 'home-billing-set-plan-changes')).toBe(true);
    expect(hasTestId(screen, 'home-billing-set-plan-prices')).toBe(false);
    expect(hasPrice(screen)).toBe(false);
  });

  it('says when a grant ends on a native app, without what it is worth', async () => {
    Platform.OS = 'ios';
    const home = await addHome({ person: freePerson() });
    const screen = await renderWithBilling(home);

    await openSheet(
      screen,
      'home-billing-person-set-plan',
      'home-billing-set-plan-body',
    );
    await press(screen, 'home-billing-set-plan-plan:pro');

    const text = JSON.stringify(screen.tree.toJSON());
    expect(text).toContain(t('homeGovernance.billing.sheets.grantNoEnd'));
    expect(hasPrice(screen)).toBe(false);
  });
});

describe('the Billing timeline', () => {
  it('renders signed movements and audit events together, and opens the next history page inline', async () => {
    const home = await addHome();
    const event = homeAdministrationEventFixture({
      id: 'evt-credits',
      action: 'billing.credits.adjust',
      target: { kind: 'account', id: 'ada', profile: accountDisplayProfileFixture('Ada') },
      summary: { meter: 'voice_seconds', amount: 6_000, key: 'k-1', reason: 'Voice outage' },
    });
    harness.answer(home, AUDIT_PATH, {
      body: { items: [], nextCursor: 'page-two', billingHistory: [
        { kind: 'movement', id: 'dispute', at: event.at + 2, movement: 'dispute', grossCents: -300, currency: 'chf' },
        { kind: 'movement', id: 'refund', at: event.at + 1, movement: 'refund', grossCents: -219, currency: 'chf' },
        { kind: 'audit', event },
      ] },
    });

    const screen = await renderWithBilling(home);
    await waitForHomeGovernance(() => {
      expect(hasTestId(screen, 'home-billing-person-ledger:movement:refund')).toBe(true);
    });
    expect(harness.requestsFor(AUDIT_PATH).map(request => request.input))
      .toContainEqual({ targetId: 'ada', billingHistory: true, limit: 6 });
    const row = (id: string) => screen.tree.root.findByProps({ testID: `home-billing-person-ledger:${id}` });
    expect(row('movement:refund').props.amount).toMatch(/^-.*CHF.*2[.,]19/u);
    expect(row('movement:dispute').props.title).toBe(t('homeGovernance.billing.timeline.disputeRecorded'));
    expect(row('movement:dispute').props.amount).toMatch(/^-.*CHF.*3[.,]00/u);
    expect(row('evt-credits').props.title).toBe(t('homeGovernance.billing.timeline.creditsAdded'));
    expect(row('evt-credits').props.amount).toBe(`+${t('homeGovernance.billing.timeline.minutes', { count: '100' })}`);
    const olderPage = harness.requestsFor(AUDIT_PATH).length;
    harness.answer(home, AUDIT_PATH, { dispatchThenFail: true });
    await press(screen, 'home-billing-person-timeline-all');
    await waitForHomeGovernance(() => expect(hasTestId(screen, 'home-billing-person-timeline-failed-retry')).toBe(true));
    expect(harness.requestsFor(AUDIT_PATH).slice(olderPage).map(request => request.input))
      .toEqual([{ targetId: 'ada', billingHistory: true, limit: 6, cursor: 'page-two' }]);
    expect(hasTestId(screen, 'home-billing-person-ledger:movement:refund')).toBe(true);
    harness.answer(home, AUDIT_PATH, {
      body: { items: [], nextCursor: null, billingHistory: [
        { kind: 'movement', id: 'charge', at: event.at - 1, movement: 'charge', grossCents: 1599, currency: 'usd' },
      ] },
    });
    await press(screen, 'home-billing-person-timeline-failed-retry');
    await waitForHomeGovernance(() => {
      expect(row('movement:charge').props.amount).toBe('$15.99');
    });
    expect(hasTestId(screen, 'home-billing-person-timeline-failed')).toBe(false);
    expect(harness.requestsFor(AUDIT_PATH).at(-1)?.input)
      .toEqual({ targetId: 'ada', billingHistory: true, limit: 6, cursor: 'page-two' });
    expect(hasTestId(screen, 'home-billing-person-ledger:movement:refund')).toBe(true);
  });
});

describe('reloading a person’s billing history', () => {
  it.each([true, false])('retries a failed first page after resync (previous rows: %s)', async (populated) => {
    const home = await addHome();
    const entry = { kind: 'movement', id: 'paid', at: RENEWS_AT, movement: 'charge', grossCents: 700, currency: 'usd' };
    const firstPage = { items: [], nextCursor: populated ? 'older' : null, billingHistory: populated ? [entry] : [] };
    harness.answer(home, AUDIT_PATH, { body: firstPage });
    harness.answer(home, RESYNC_PATH, { body: { changed: false } });
    const screen = await renderWithBilling(home);
    const row = 'home-billing-person-ledger:movement:paid';
    const empty = 'home-billing-person-timeline-empty';
    await waitForHomeGovernance(() => expect(hasTestId(screen, populated ? row : empty)).toBe(true));

    harness.answer(home, AUDIT_PATH, { dispatchThenFail: true });
    await press(screen, 'home-billing-person-resync');
    await waitForHomeGovernance(() => expect(hasTestId(screen, 'home-billing-person-timeline-failed-retry')).toBe(true));
    expect(hasTestId(screen, row)).toBe(populated);
    expect(hasTestId(screen, empty)).toBe(false);

    harness.answer(home, AUDIT_PATH, { body: firstPage });
    await press(screen, 'home-billing-person-timeline-failed-retry');
    await waitForHomeGovernance(() => expect(hasTestId(screen, 'home-billing-person-timeline-failed')).toBe(false));
    expect(hasTestId(screen, populated ? row : empty)).toBe(true);
    expect(harness.requestsFor(AUDIT_PATH).map(request => request.input)).toEqual(
      Array.from({ length: 3 }, () => ({ targetId: 'ada', billingHistory: true, limit: 6 })),
    );
  });
});

describe('a person’s balances and the sheets that change them', () => {
  /** The same Polar payer, whose read also carries the balances people.get holds beside the month meters. */
  function personWithBalances() {
    const person = polarPerson();
    return {
      ...person,
      quota: {
        ...person.quota,
        resets: [
          { grantId: 'r1', meter: 'hosted_ingress_events', amount: 25_000, claimExpiresAt: '2027-01-01T00:00:00.000Z' },
          { grantId: 'r2', meter: 'voice_seconds', amount: 3_600, claimExpiresAt: '2027-01-01T00:00:00.000Z' },
        ],
        live: {
          connectedMachines: 4, concurrentAgents: 1, workflowRuns: 0, activeVoiceSessions: 0,
          // 20 of 30 included hours are used, and 10 were credited on top.
          sandboxAvailableMillicredits: 20_000, sandboxIncludedMillicredits: 10_000, sandboxPurchasedMillicredits: 10_000,
          backupVaultBytesEstimate: 41_200_000_000, backupVaultMeasuredDay: '2026-12-05',
        },
      },
    };
  }

  /** The page once this read's balances are on it (a person read last time is shown until then). */
  async function renderWithBalances(home: string) {
    const screen = await renderWithBilling(home);
    await waitForHomeGovernance(() =>
      expect(hasTestId(screen, 'plan-quota-row-addedCloudHours')).toBe(true),
    );
    return screen;
  }

  it('shows the sandbox balance and the Backup Vault estimate among the limits, and the resets held as a row of the plan', async () => {
    const home = await addHome({ person: personWithBalances() });
    const screen = await renderWithBalances(home);

    expect(hasTestId(screen, 'plan-quota-row-backupVault')).toBe(true);
    // Resets held are neither a limit nor a use: one row under the plan, the row the person's own Plan page draws.
    const limitCells = screen.tree.root
      .findAll((node) => typeof node.props.row?.id === 'string' && typeof node.props.row?.fillPct === 'number')
      .map((node) => node.props.row.id as string);
    expect([...new Set(limitCells)]).toEqual(['hosted_ingress_events', 'voice_seconds', 'backupVault', 'cloudComputerHours', 'addedCloudHours']);
    const hours = screen.tree.root.findAll((node) => node.props.row?.id === 'cloudComputerHours')[0]!.props.row;
    expect(hours).toMatchObject({ value: t('cloudComputers.hoursLeftOfIncluded', { left: '10', total: '30' }), fillPct: expect.closeTo(66.7, 1) });
    const plan = screen.tree.root.findByProps({ testID: 'home-billing-person' });
    const resets = plan.findAll((node) => node.props.testID === 'home-billing-person-resets' && typeof node.props.subtitle === 'string')[0]!;
    expect(resets.props.title).toBe(t('planSurface.reset.resetsTitle'));
    expect(resets.props.subtitle).toContain('planSurface.reset.resetsLine(');
    expect(resets.props.subtitle).toContain('count=2');
    expect(harness.requestsFor(PERSON_PATH)).toHaveLength(1);
  });

  it('draws no resets row for a person who holds none', async () => {
    const home = await addHome();
    const screen = await renderWithBilling(home);

    expect(hasTestId(screen, 'home-billing-person-resets')).toBe(false);
  });

  it('adds a cloud computer hour with one press and names the new balance in hours', async () => {
    const home = await addHome({ person: personWithBalances() });
    harness.answer(home, CREDITS_PATH, { body: { balance: 11_000 } });
    const screen = await renderWithBalances(home);
    await openSheet(screen, 'home-billing-person-credits', 'home-billing-credits-body');
    await press(screen, 'home-billing-credits:sandbox_credits.increment');
    await pressPrimary(screen);
    await waitForHomeGovernance(() => expect(hasTestId(screen, 'home-billing-credits-balance:sandbox_credits')).toBe(true));
    expect(harness.requestsFor(CREDITS_PATH).map((request) => request.input)).toMatchObject([{ meter: 'sandbox_credits', amount: 1_000 }]);
    expect(screen.getTextContent()).toContain(t('homeGovernance.billing.sheets.balanceNow', {
      what: t('cloudComputers.addedHours'), balance: t('cloudComputers.hours', { hours: '11' }) }));
  });

  it('gives each credit stepper the person’s current number from the same read', async () => {
    const home = await addHome({ person: personWithBalances() });
    const screen = await renderWithBalances(home);

    await openSheet(screen, 'home-billing-person-credits', 'home-billing-credits-body');

    // The modal boundary keeps sheets earlier cases opened, so read this sheet's rows by what they say.
    const says = (testID: string) =>
      screen.tree.root
        .findAllByProps({ testID })
        .map((node) => node.props.subtitle)
        .filter((subtitle): subtitle is string => typeof subtitle === 'string');
    const voice = says('home-billing-credits-row:voice_seconds');
    expect(voice.some((line) => line.includes('38') && line.includes('planSurface.quota.of'))).toBe(true);
    // Only what was credited, the balance the sheet names again after saving: 10 hours, without the 10 included ones.
    expect(says('home-billing-credits-row:sandbox_credits')).toContain(t('cloudComputers.hoursLeftShort', { hours: '10' }));
    expect(harness.requestsFor(PERSON_PATH)).toHaveLength(1);
  });

  it('lists only the limits a plan change moves, the few that matter first and the rest behind one disclosure', async () => {
    const home = await addHome();
    const screen = await renderWithBilling(home);

    await openSheet(screen, 'home-billing-person-set-plan', 'home-billing-set-plan-body');
    await press(screen, 'home-billing-set-plan-plan:plus');

    const fact = (id: string) => hasTestId(screen, `home-billing-set-plan-changes-fact-${id}`);
    // Pro and Plus both keep a year of history and 5 GB of files: neither is a change.
    expect([fact('history'), fact('files')]).toEqual([false, false]);
    expect([fact('pins'), fact('servers'), fact('voice')]).toEqual([true, true, true]);
    // Every other limit that moves waits behind "Compare all features".
    expect([fact('machines'), fact('subagents')]).toEqual([false, false]);
    await press(screen, 'home-billing-set-plan-changes-compare-toggle');
    expect([fact('machines'), fact('subagents'), fact('pins')]).toEqual([true, true, true]);
    expect([fact('history'), fact('files')]).toEqual([false, false]);
  });

  it('says what changes when a subscription is cancelled, against Cloud Free', async () => {
    const home = await addHome({ person: { ...polarPerson(), polarCancellationPlans: { now: null, periodEnd: null } } });
    const screen = await renderWithBilling(home);

    await openSheet(screen, 'home-billing-person-cancel', 'home-billing-cancel-body');

    expect(hasTestId(screen, 'home-billing-cancel-changes')).toBe(true);
    const text = JSON.stringify(screen.tree.toJSON());
    // At period end by default: the plan they keep until then, against what they get from that day.
    expect(text).toContain('homeGovernance.billing.sheets.fromDate(');
    await press(screen, 'home-billing-cancel-timing:now');
    expect(JSON.stringify(screen.tree.toJSON())).toContain(t('homeGovernance.billing.sheets.fromToday'));
  });
});
