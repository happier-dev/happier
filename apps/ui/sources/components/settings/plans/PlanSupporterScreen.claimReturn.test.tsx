import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AccountPlanResponseV1 } from '@happier-dev/protocol';

import { renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import { resetAccountPlanResourceForTests } from '@/sync/domains/plans/accountPlanResource';

// "The person came back to this tab" arrives through the host app state; the visibility watch
// subscribes once for the module's lifetime, so the host is in place before anything loads.
const appState = vi.hoisted(() => ({
  current: 'active',
  listeners: new Set<(state: string) => void>(),
}));
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    AppState: {
      get currentState() {
        return appState.current;
      },
      addEventListener: (event: string, listener: (state: string) => void) => {
        if (event === 'change') appState.listeners.add(listener);
        return { remove: () => appState.listeners.delete(listener) };
      },
    },
  }),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/components/qr', () => ({ QRCode: () => null }));
// GitHub opens in the system browser: that is the boundary.
const openBrowser = vi.hoisted(() => vi.fn(async (_url: string) => true));
vi.mock('@/utils/url/openExternalUrl', () => ({
  openExternalUrl: openBrowser,
}));

// The Home's HTTP and the Account credential are the boundary; the claim Action, the plan resource
// and the page stay real.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { PlanSupporterScreen } = await import('./PlanSupporterScreen');

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
const setAppState = (state: string) =>
  act(async () => {
    appState.current = state;
    for (const listener of [...appState.listeners]) listener(state);
  });

const limits = {
  sessionRetentionDays: null,
  subagentRetentionDays: null,
  toolOutputRetentionDays: null,
  pinnedSessions: null,
  artifactStorageBytes: null,
};
const freePlan: AccountPlanResponseV1 = {
  plan: null,
  limits,
  usage: { pinnedSessions: 0, artifactStorageBytes: null },
  supporter: { active: false, since: null, number: null, recurringSince: null },
  supporterRing: false,
  offers: {
    plans: [],
    baseLimits: null,
    graceDays: 0,
    teams: null,
    supporter: {
      suggestedMonthlyMinor: 500,
      minimumMinor: 300,
      currency: 'usd',
      presets: { monthly: [300, 500], once: [1000] },
    },
    portalUrl: null,
    // This server bills the Account itself, so the claim and the check both go through it.
    billingReference: 'account',
  },
};
const contributorPlan: AccountPlanResponseV1 = {
  ...freePlan,
  contributor: { number: 3, since: '2026-11-29T00:00:00.000Z' },
};

describe('PlanSupporterScreen after GitHub', () => {
  let plan: AccountPlanResponseV1;
  let serverId: string;
  let binding: Readonly<{ dispose(): void }>;

  beforeEach(async () => {
    await homes.reset();
    resetAccountPlanResourceForTests();
    appState.current = 'active';
    openBrowser.mockClear();
    plan = freePlan;
    serverId = await homes.addHome({
      name: 'Billing Home',
      serverUrl: 'https://billing-home.test',
      accountId: 'account-1',
      accountEncryptionMode: 'plain',
      currentAccount: true,
      active: true,
    });
    binding = await activateStorageAccountScope({
      serverId,
      accountId: 'account-1',
    });
    homes.answer(serverId, 'GET /v1/account/plan', {
      select: () => ({ body: plan }),
    });
    homes.answer(serverId, 'POST /v1/supporter/github/start', {
      body: { url: 'https://github.com/login/oauth/authorize?state=x' },
    });
    homes.answer(serverId, 'POST /v1/billing/refresh', { body: { ok: true } });
  });

  afterEach(() => {
    binding.dispose();
    standardCleanup();
  });

  const refreshes = () => homes.requestsFor('/v1/billing/refresh').length;

  it('keeps a GitHub claim pending once it opens, and checks again when the person comes back to the tab', async () => {
    const screen = await renderScreen(
      <PlanSupporterScreen plans={false} supporter />,
    );
    await vi.waitFor(() =>
      expect(
        screen.findAllByTestId('plan-already-github').length,
      ).toBeGreaterThan(0),
    );
    expect(screen.findAllByTestId('plan-checkout-pending')).toHaveLength(0);

    await screen.pressByTestIdAsync('plan-already-github');
    await vi.waitFor(() =>
      expect(openBrowser).toHaveBeenCalledWith(
        'https://github.com/login/oauth/authorize?state=x',
      ),
    );
    await vi.waitFor(() =>
      expect(
        screen.findAllByTestId('plan-checkout-pending').length,
      ).toBeGreaterThan(0),
    );

    // GitHub happens in another tab, and the claim lands there.
    await setAppState('background');
    plan = contributorPlan;
    await flush();
    expect(refreshes()).toBe(0);
    await setAppState('active');

    await vi.waitFor(() =>
      expect(
        screen.findAllByTestId('plan-contributor-block').length,
      ).toBeGreaterThan(0),
    );
    expect(refreshes()).toBe(1);
    expect(screen.findAllByTestId('plan-checkout-pending')).toHaveLength(0);

    // Nothing is pending any more, so leaving and coming back asks nothing.
    await setAppState('background');
    await setAppState('active');
    await flush();
    expect(refreshes()).toBe(1);
    await screen.unmount();
  });

  it('checks again once when GitHub sends the person back to this page', async () => {
    plan = contributorPlan;
    const screen = await renderScreen(
      <PlanSupporterScreen plans={false} supporter githubReturned />,
    );
    await vi.waitFor(() => expect(refreshes()).toBe(1));
    await vi.waitFor(() =>
      expect(
        screen.findAllByTestId('plan-contributor-block').length,
      ).toBeGreaterThan(0),
    );
    await flush();
    expect(refreshes()).toBe(1);
    await screen.unmount();
  });
});
