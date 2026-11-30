import * as React from 'react';
import { act } from 'react-test-renderer';
import { PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { __resetQualifiedConnectedAccountQuotaSnapshotStore } from '@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore';
import {
  createQualifiedQuotaTestHarness,
  quotaTestRef as ref,
  quotaTestResponse,
  quotaTestSnapshot as snapshot,
} from '@/hooks/server/connectedServices/qualifiedConnectedAccountQuotaTestHarness';

vi.mock('socket.io-client', async (importOriginal) =>
  (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
  ).createSocketIoClientBoundary(importOriginal),
);
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const { DeploymentAccountPlanCost, DeploymentTargetPlans, DeploymentTargetPlansForAccount } =
  await import('./DeploymentTargetPlans');

const plans = [
  {
    id: 'hobby',
    title: 'Hobby',
    price: { amount: '0', currency: 'USD', unit: 'month' },
    facts: [],
    source: {
      url: 'https://vercel.com/docs/plans/hobby',
      checkedAt: '2026-11-16',
    },
  },
  {
    id: 'pro',
    title: 'Pro',
    price: { amount: '20', currency: 'USD', unit: 'month' },
    facts: [],
    source: {
      url: 'https://vercel.com/docs/plans/pro-plan',
      checkedAt: '2026-11-16',
    },
  },
];

/** journey-deploy F8: one existing quota observation per connected account on visible demand; none without one. */
describe('Your plan on Review reads the account plan once, only while shown (F8 count)', () => {
  let boundary: Awaited<ReturnType<typeof createQualifiedQuotaTestHarness>>;
  function Wrapper({ children }: React.PropsWithChildren) {
    return (
      <InjectedAuthProvider credentials={boundary.account.credentials}>
        {children}
      </InjectedAuthProvider>
    );
  }

  beforeEach(async () => {
    __resetQualifiedConnectedAccountQuotaSnapshotStore();
    boundary = await createQualifiedQuotaTestHarness();
    boundary.read.mockImplementation(async () =>
      Response.json(
        quotaTestResponse({
          ...snapshot,
          fetchedAt: Date.now(),
          planLabel: 'Pro',
        }),
      ),
    );
  });
  afterEach(async () => {
    standardCleanup();
    __resetQualifiedConnectedAccountQuotaSnapshotStore();
    await boundary?.dispose();
    vi.restoreAllMocks();
  });

  it('no connected account: zero quota reads, bundled facts only', async () => {
    const screen = await renderScreen(
      <Wrapper>
        <DeploymentTargetPlans
          plans={plans}
          platform="Vercel"
          columns
          phone={false}
          testID="plans"
        />
      </Wrapper>,
    );
    await flushHookEffects({ cycles: 8, turns: 8 });
    expect(boundary.read).toHaveBeenCalledTimes(0);
    expect(screen.findByTestId('plans:yourPlan')).toBeNull();
    await screen.unmount();
  });

  it('a connected account: one read while shown, none more on rerender', async () => {
    const element = (columns: boolean) => (
      <Wrapper>
        <DeploymentTargetPlansForAccount
          account={ref}
          plans={plans}
          platform="Vercel"
          columns={columns}
          phone={false}
          testID="plans"
        />
      </Wrapper>
    );
    const screen = await renderScreen(element(true));
    await vi.waitFor(() =>
      expect(screen.findByTestId('plans:yourPlan')).not.toBeNull(),
    );
    expect(screen.getTextContent()).toContain('Pro');
    await screen.update(element(false));
    await flushHookEffects({ cycles: 8, turns: 8 });
    expect(boundary.read).toHaveBeenCalledTimes(1);
    await screen.unmount();
  });

  it('a connection just added: the producer\'s first plan write reaches Review through its push, one read more', async () => {
    // Review opens before the Machine's quota owner has acquired the new connection's plan: no record yet.
    boundary.read.mockImplementation(async () =>
      Response.json({ error: 'connect_quotas_not_found' }, { status: 404 }),
    );
    const screen = await renderScreen(
      <Wrapper>
        <DeploymentTargetPlansForAccount
          account={ref}
          plans={plans}
          platform="Vercel"
          columns
          phone={false}
          testID="plans"
        />
      </Wrapper>,
    );
    await vi.waitFor(() => expect(boundary.read).toHaveBeenCalledTimes(1));
    await flushHookEffects({ cycles: 8, turns: 8 });
    expect(screen.findByTestId('plans:yourPlan')).toBeNull();

    // The quota owner writes the plan it read once for the added connection; the server pushes that change.
    boundary.read.mockImplementation(async () =>
      Response.json(
        quotaTestResponse({ ...snapshot, fetchedAt: Date.now(), planLabel: 'Pro' }),
      ),
    );
    await act(async () =>
      publishHomeAccountChange(
        boundary.context().serverBasis.serverId,
        [PROVIDER_ACCOUNT_USAGE_ACCOUNT_CHANGE_ENTITY_ID_V1],
        { changeKinds: ['account'] },
      ),
    );
    await vi.waitFor(() =>
      expect(screen.findByTestId('plans:yourPlan')).not.toBeNull(),
    );
    expect(screen.getTextContent()).toContain('Pro');
    await flushHookEffects({ cycles: 8, turns: 8 });
    // Review never asks for an acquisition itself, and nothing reads on a timer.
    expect({ reads: boundary.read.mock.calls.length, refreshes: boundary.refresh.mock.calls.length })
      .toEqual({ reads: 2, refreshes: 0 });
    await screen.unmount();
  });

  // DESIGN-REVIEW-WIZARD-1130 D22: a paid plan's price is the account's subscription, not what this deploy costs, so
  // Setup's outcome line names a cost only when the plan itself costs nothing.
  it('a paid plan says no cost for this deploy; a free one says it costs nothing on it', async () => {
    const cost = await renderScreen(
      <Wrapper>
        <DeploymentAccountPlanCost account={ref} plans={plans} testID="cost" />
      </Wrapper>,
    );
    await vi.waitFor(() => expect(boundary.read).toHaveBeenCalledTimes(1));
    await flushHookEffects({ cycles: 8, turns: 8 });
    expect(cost.getTextContent()).not.toContain('Pro');
    await cost.unmount();

    __resetQualifiedConnectedAccountQuotaSnapshotStore();
    boundary.read.mockImplementation(async () =>
      Response.json(quotaTestResponse({ ...snapshot, fetchedAt: Date.now(), planLabel: 'Hobby' })));
    const free = await renderScreen(
      <Wrapper>
        <DeploymentAccountPlanCost account={ref} plans={plans} testID="cost" />
      </Wrapper>,
    );
    await vi.waitFor(() => expect(free.getTextContent()).toContain('Hobby'));
    await free.unmount();
  });
});
