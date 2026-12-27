import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AccountPlanResponseV1 } from '@happier-dev/protocol';
import { BILLING_CHECKOUT_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/actions';

import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { activateStorageAccountScope } from '@/dev/testkit/runtime/storageRuntime';
import type { ConfirmModalToggle, ConfirmModalToggleDecision, IModal } from '@/modal';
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
const confirm = vi.hoisted(() => vi.fn<IModal['confirm']>(async () => false));
const confirmGitHub = vi.hoisted(() => vi.fn(async (): Promise<ConfirmModalToggleDecision> => ({
  confirmed: false,
  checked: false,
})));
const replace = vi.hoisted(() => vi.fn());
const setParams = vi.hoisted(() => vi.fn());
vi.mock('@/modal', async () => {
  const { module } = (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { confirm } });
  type ConfirmOptions = Parameters<IModal['confirm']>[2];
  type ConfirmWithToggleOptions = NonNullable<ConfirmOptions> & { toggle: ConfirmModalToggle };

  function confirmFromDialog(title: string, message: string | undefined, options: ConfirmWithToggleOptions): Promise<ConfirmModalToggleDecision>;
  function confirmFromDialog(title: string, message?: string, options?: ConfirmOptions): Promise<boolean>;
  function confirmFromDialog(title: string, message?: string, options?: ConfirmOptions | ConfirmWithToggleOptions) {
    return options && 'toggle' in options ? confirmGitHub() : module.Modal.confirm(title, message, options);
  }

  return { ...module, Modal: { ...module.Modal, confirm: confirmFromDialog } };
});
vi.mock('expo-router', async () =>
  (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { replace, setParams } }).module,
);
vi.mock('@/utils/url/openExternalUrl', () => ({
  openExternalUrl: openBrowser,
}));

// The Home's HTTP and the Account credential are the boundary; the claim Action, the plan resource
// and the page stay real.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { PlanSupporterScreen } = await import('./PlanSupporterScreen');
const { t } = await import('@/text');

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
  let localStorage: ReturnType<typeof installLocalStorageMock>;

  beforeEach(async () => {
    await homes.reset();
    resetAccountPlanResourceForTests();
    appState.current = 'active';
    openBrowser.mockClear();
    confirm.mockReset();
    confirmGitHub.mockReset();
    replace.mockClear();
    setParams.mockClear();
    localStorage = installLocalStorageMock();
    plan = freePlan;
    serverId = await homes.addHome({
      name: 'Billing Home',
      serverUrl: 'https://billing-home.test',
      accountId: 'account-1',
      accountEncryptionMode: 'plain',
      currentAccount: true,
      active: true,
      plansEnabled: true,
      paidPlansEnabled: true,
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
    localStorage.restore();
  });

  const refreshes = () => homes.requestsFor('/v1/billing/refresh').length;

  it('leaves a pending checkout alone when the browser regains focus', async () => {
    await homes.setActionPolicy(serverId, BILLING_CHECKOUT_OPEN_ACTION_ID_V1, 'ui', 'allowed');
    const checkoutId = 'c027f0a0-3cea-4206-a91b-77585a6ea2c8';
    plan = {
      ...freePlan,
      offers: {
        ...freePlan.offers!,
        plans: [{ id: 'plus', name: 'Plus', limits, prices: [{ interval: 'month', amountMinor: 699, currency: 'usd' }] }],
      },
    };
    homes.answer(serverId, 'POST /v1/billing/checkout', { body: { checkoutId, url: 'https://buy.example.test/plus' } });
    homes.answer(serverId, 'POST /v1/billing/refresh', { body: { ok: true, checkoutReceipt: { status: 'pending' } } });
    const screen = await renderScreen(<PlanSupporterScreen plans supporter />);
    try {
      await waitForHomeGovernance(() => expect(screen.findByTestId('plan-ladder-cta-plus')).toBeTruthy());
      const button = screen.root.findAll(node => node.props.testID === 'plan-ladder-cta-plus' && typeof node.props.onPress === 'function')[0];
      expect(button).toBeDefined();
      await act(async () => button.props.onPress());
      await waitForHomeGovernance(() => expect(screen.findByTestId('plan-checkout-pending')).toBeTruthy());
      const readsBeforeFocus = homes.requestsFor('/v1/account/plan').length;
      expect(openBrowser).toHaveBeenCalledWith('https://buy.example.test/plus');
      await setAppState('background');
      await setAppState('active');
      await flush();
      expect(refreshes()).toBe(0);
      expect(homes.requestsFor('/v1/account/plan')).toHaveLength(readsBeforeFocus);
      expect(screen.findByTestId('plan-checkout-pending')).toBeTruthy();
    } finally {
      await screen.unmount();
    }
  });

  it.each([false, true])('returns from a GitHub claim and sends publication consent only when checked=%s', async (checked) => {
    confirmGitHub.mockResolvedValue({ confirmed: true, checked });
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
    const [start] = homes.requestsFor('/v1/supporter/github/start');
    expect(start?.input).toEqual({ returnUrl: expect.any(String), ...(checked ? { publishGitHubLogin: true } : {}) });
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

  it('opens GitHub at once when the claim returns to another web address, where there is no name to choose', async () => {
    vi.stubGlobal('window', { ...globalThis.window, location: new URL('https://my-home.example.test:8443/settings/plan') });
    try {
      const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter />);
      await vi.waitFor(() => expect(screen.findAllByTestId('plan-already-github').length).toBeGreaterThan(0));
      await screen.pressByTestIdAsync('plan-already-github');
      await vi.waitFor(() => expect(openBrowser).toHaveBeenCalledTimes(1));
      expect(confirmGitHub).not.toHaveBeenCalled();
      expect(confirm).not.toHaveBeenCalled();
      expect(homes.requestsFor('/v1/supporter/github/start').map((request) => request.input))
        .toEqual([{ returnUrl: 'https://my-home.example.test:8443/settings/plan' }]);
      await screen.unmount();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('finishes the claim with this Account and checks again once when GitHub sends the person back', async () => {
    plan = contributorPlan;
    homes.answer(serverId, 'POST /v1/supporter/github/complete', { body: { linked: 'supporter' } });
    const screen = await renderScreen(
      <PlanSupporterScreen plans={false} supporter githubCompletion="completion-1" />,
    );
    await vi.waitFor(() => expect(refreshes()).toBe(1));
    expect(homes.requestsFor('/v1/supporter/github/complete').map((request) => request.input)).toEqual([{ pending: 'completion-1' }]);
    await vi.waitFor(() =>
      expect(
        screen.findAllByTestId('plan-contributor-block').length,
      ).toBeGreaterThan(0),
    );
    await flush();
    expect(refreshes()).toBe(1);
    await screen.unmount();
  });

  it('shows a refused or unmatched GitHub return and processes another completion on the same page', async () => {
    homes.answer(serverId, 'POST /v1/supporter/github/complete', {
      select: (input) => {
        if ((input as { pending: string }).pending === 'completion-1') return { status: 404, body: { error: 'not_found' } };
        return { body: { linked: 'none' } };
      },
    });
    const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter githubCompletion="completion-1" />);
    try {
      await vi.waitFor(() => expect(refreshes()).toBe(1));
      await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('planSurface.checkFailed')));
      expect(screen.findAllByTestId('plan-already-github').length).toBeGreaterThan(0);
      expect(setParams).not.toHaveBeenCalled();
      await screen.update(<PlanSupporterScreen plans={false} supporter githubCompletion="completion-2" />);
      await vi.waitFor(() => expect(refreshes()).toBe(2));
      await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('planSurface.githubClaimNoMatch')));
      expect(screen.getTextContent()).not.toContain(t('planSurface.checkFailed'));
      expect(homes.requestsFor('/v1/supporter/github/complete').map(request => request.input))
        .toEqual([{ pending: 'completion-1' }, { pending: 'completion-2' }]);
      // The answered completion leaves the address, so a page reload doesn't send it again.
      expect(setParams).toHaveBeenCalledExactlyOnceWith({ github: undefined });
    } finally {
      await screen.unmount();
    }
  });

  it('recovers a lost GitHub reply when the ordinary refresh shows the new contribution', async () => {
    homes.answer(serverId, 'POST /v1/supporter/github/complete', {
      select: () => {
        plan = contributorPlan;
        throw new Error('reply was lost');
      },
    });
    const screen = await renderScreen(<PlanSupporterScreen plans={false} supporter githubCompletion="completion-1" />);
    try {
      await vi.waitFor(() => expect(refreshes()).toBe(1));
      await vi.waitFor(() => expect(screen.findByTestId('plan-contributor-block')).toBeTruthy());
      await vi.waitFor(() => expect(setParams).toHaveBeenCalledExactlyOnceWith({ github: undefined }));
      expect(screen.getTextContent()).not.toContain(t('planSurface.checkFailed'));
    } finally {
      await screen.unmount();
    }
  });

  it.each([true, false])('offers the Vault receipt once after return, accept=%s', async (accepted) => {
    const checkoutId = 'c95c1d93-2c05-4d94-8bc0-a18c3329c6fb';
    homes.answer(serverId, `GET /v1/billing/backup-vault/checkout/${checkoutId}`, {
      body: { email: 'vault-buyer@example.test' },
    });
    confirm.mockResolvedValue(accepted);
    const page = <PlanSupporterScreen plans supporter vaultCheckoutId={checkoutId} />;
    const screen = await renderScreen(page);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm.mock.calls[0]?.[0]).toContain('vault-buyer@example.test');
    if (accepted) {
      await vi.waitFor(() => expect(replace).toHaveBeenCalledWith({
        pathname: '/settings/account/security',
        params: { serverId, intent: 'email_password_connect', vaultCheckoutId: checkoutId },
      }));
    } else {
      expect(replace).not.toHaveBeenCalled();
    }
    await screen.unmount();
    const reopened = await renderScreen(page);
    await flush();
    expect(confirm).toHaveBeenCalledTimes(1);
    await reopened.unmount();
  });
});
