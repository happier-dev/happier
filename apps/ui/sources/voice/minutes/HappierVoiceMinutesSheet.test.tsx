import '@/dev/testkit/harness/syncSingletonLoader';
import * as React from 'react';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BILLING_CHECKOUT_OPEN_ACTION_ID_V1, BILLING_REFRESH_ACTION_ID_V1 } from '@happier-dev/protocol/actions';
import type { HostedVoiceBalance } from '@happier-dev/protocol/voice/hostedVoice';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import {
  createAccountTokenForTests,
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { HAPPIER_CLOUD_SERVER_URL } from '@/sync/domains/server/serverProfiles';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { HAPPIER_APP_LINK_ORIGIN } from '@/constants/downloadUrls';
import {
  getAppliedActiveServerSnapshot,
  isAppliedActiveServerRuntimeAvailable,
  publishAppliedActiveServerSnapshot,
} from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

// The system browser and the server are the boundaries; the sheet's contract is the checkout it asks for and the
// minutes the server reports afterwards.
const opened: string[] = [];
vi.mock('@/utils/url/openExternalUrl', () => ({
  openExternalUrl: async (url: string) => {
    opened.push(url);
    return true;
  },
}));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { getStorage } = await import('@/sync/domains/state/storage');
const { resetAccountPlanResourceForTests } =
  await import('@/sync/domains/plans/accountPlanResource');
const { t } = await import('@/text');
const { HappierVoiceMinutesSheet } = await import('./HappierVoiceMinutesSheet');
const { formatHappierVoiceResetDate } = await import('./happierVoiceMinutes');

function balance(remainingMinutes: number): HostedVoiceBalance {
  return {
    remainingSeconds: remainingMinutes * 60,
    monthlyIncludedSeconds: 30 * 60,
    packRemainingSeconds: Math.max(0, remainingMinutes * 60 - 0),
    resetsAt: '2027-01-01T00:00:00Z',
    planId: 'plus',
    canPurchaseTopUp: true,
    packOffers: [
      { minutes: 75, amountMinor: 875, currency: 'EUR' },
      { minutes: 240, amountMinor: 2195, currency: 'EUR' },
    ],
    status: remainingMinutes > 0 ? 'ready' : 'depleted',
  };
}

describe('HappierVoiceMinutesSheet', () => {
  const originalPlatform = Platform.OS;
  const initialStorage = getStorage().getState();
  const initialApplied = getAppliedActiveServerSnapshot();
  const initialAvailable = isAppliedActiveServerRuntimeAvailable();
  let serverId: string;

  async function seedCloudHome() {
    serverId = await homes.addHome({
      name: 'Happier Cloud',
      serverUrl: HAPPIER_CLOUD_SERVER_URL,
      serverIdentityId: 'srv_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      hostedVoiceEnabled: true,
      plansEnabled: true,
      paidPlansEnabled: true,
      accountId: 'account-a',
      credentials: {
        token: createAccountTokenForTests('account-a', {
          currentAccount: true,
        }),
      },
      accountEncryptionMode: 'plain',
      currentAccount: true,
    });
    const snapshot = getActiveServerSnapshot();
    publishAppliedActiveServerSnapshot(snapshot);
    const scope = { serverId: snapshot.serverId, accountId: 'account-a' };
    getStorage().setState({ profileScope: scope, settingsScope: scope });
    const account = captureActiveServerAccountScopeLifetime();
    if (!account) throw new Error('Expected the Cloud Account to be active');
    return account;
  }

  beforeEach(async () => {
    Platform.OS = 'web';
    opened.length = 0;
    await homes.reset();
    resetAccountPlanResourceForTests();
  });

  afterEach(async () => {
    Platform.OS = originalPlatform;
    standardCleanup();
    getStorage().setState(initialStorage, true);
    await homes.reset();
    vi.unstubAllGlobals();
    publishAppliedActiveServerSnapshot(initialApplied, initialAvailable);
  });

  it('lets an agent recheck purchased minutes without a minutes sheet open', async () => {
    const account = await seedCloudHome();
    homes.answer(serverId, 'POST /v1/billing/refresh', { body: {} });
    homes.answer(serverId, '/v1/voice/balance', { body: balance(75) });
    const { scopedHomeActionExecutor } = await import('@/sync/ops/actions/scopedHomeActionExecutor');
    const result = await scopedHomeActionExecutor(account.scope)(BILLING_REFRESH_ACTION_ID_V1, { includeVoiceBalance: true }, {
      surface: 'agent',
      authority: 'account_automation',
    });
    expect(result).toMatchObject({ ok: true, result: { voiceBalance: { remainingSeconds: 4500 } } });
  });

  it.each(['browser', 'desktop'] as const)('buys the chosen pack on %s and shows the minutes the server added', async (host) => {
    if (host === 'desktop') {
      vi.stubGlobal('__TAURI_INTERNALS__', createDesktopSecureStorageBoundary());
    }
    const account = await seedCloudHome();
    let left = 0;
    const checkouts: unknown[] = [];
    homes.answer(serverId, '/v1/voice/balance', {
      select: () => ({ body: {
        ...balance(left),
        ...(left > 0 ? { packNextExpiry: { at: '2027-03-19T12:00:00Z', amount: 7200 } } : {}),
      } }),
    });
    homes.answer(serverId, '/v1/account/plan', { status: 503, body: {} });
    homes.answer(serverId, 'POST /v1/billing/checkout', {
      select: (input) => {
        checkouts.push(input);
        return { body: { url: 'https://polar.example.test/checkout/abc' } };
      },
    });
    homes.answer(serverId, 'POST /v1/billing/refresh', { body: {} });

    const onClose = vi.fn();
    const screen = await renderScreen(
      <HappierVoiceMinutesSheet onClose={onClose} account={account} />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    const press = async (testID: string) => {
      const node = screen.root.findAll(
        (candidate) =>
          candidate.props.testID === testID &&
          typeof candidate.props.onPress === 'function',
      )[0];
      if (!node) throw new Error(`missing ${testID}`);
      await act(async () => {
        await node.props.onPress();
      });
    };

    expect(screen.findAllByTestId('voice-minutes-pack-size:60')).toHaveLength(0);
    expect(screen.findAllByTestId('voice-minutes-addon')).toHaveLength(0);
    expect(screen.getTextContent()).toContain('€8.75');
    await press('voice-minutes-pack-size:240');
    expect(screen.getTextContent()).toContain('€21.95');
    // The one action names what it charges, and follows the chosen pack.
    expect(screen.root.findAll((node) => node.props.testID === 'voice-minutes-pay' && node.props.title !== undefined)
      .map((node) => node.props.title)).toContain(t('settingsVoice.pages.minutes.pay', { amount: '€21.95' }));
    await press('voice-minutes-pay');
    expect(checkouts, screen.getTextContent()).toEqual([
      expect.objectContaining({
        product: 'voice_pack:240',
        ...(host === 'desktop' ? { returnUrl: `${HAPPIER_APP_LINK_ORIGIN}/settings/plan` } : {}),
      }),
    ]);
    expect(opened).toEqual(['https://polar.example.test/checkout/abc']);
    expect(screen.findAllByTestId('voice-minutes-pending')).not.toHaveLength(0);

    const refreshRequests = () => homes.requests.filter(({ path }) => path === '/v1/billing/refresh');

    // Not confirmed yet: Check again says so and stays on the pending step.
    await press('voice-minutes-check-again');
    expect(refreshRequests()).toHaveLength(1);
    expect(screen.findAllByTestId('voice-minutes-not-yet')).not.toHaveLength(0);

    // The server now reports the pack: the result is the difference between the two reads.
    left = 240;
    await press('voice-minutes-check-again');
    expect(screen.findAllByTestId('voice-minutes-added')).not.toHaveLength(0);
    expect(screen.getTextContent()).toContain(
      t('settingsVoice.pages.minutes.addedTitle', { minutes: 240 }),
    );
    expect(screen.getTextContent()).toContain(formatHappierVoiceResetDate(Date.parse('2027-03-19T12:00:00Z')));

    await press('voice-minutes-finish');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows when purchased minutes next expire even if checkout is unavailable', async () => {
    const account = await seedCloudHome();
    const at = '2027-05-24T12:00:00Z';
    homes.answer(serverId, '/v1/voice/balance', {
      body: { ...balance(60), canPurchaseTopUp: false, packNextExpiry: { at, amount: 3600 } },
    });
    homes.answer(serverId, '/v1/account/plan', { status: 503, body: {} });
    const screen = await renderScreen(<HappierVoiceMinutesSheet onClose={vi.fn()} account={account} />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getTextContent()).toContain(new Intl.DateTimeFormat(undefined, {
      day: 'numeric', month: 'short', year: 'numeric',
    }).format(new Date(at)));
  });

  it.each(['missing offers', 'empty offers', 'server unavailable', 'native'] as const)(
    'does not offer checkout with %s',
    async (state) => {
      const account = await seedCloudHome();
      if (state === 'native') Platform.OS = 'ios';
      const current = balance(0);
      if (state === 'missing offers') delete current.packOffers;
      if (state === 'empty offers') current.packOffers = [];
      if (state === 'server unavailable') current.canPurchaseTopUp = false;
      homes.answer(serverId, '/v1/voice/balance', { body: current });
      homes.answer(serverId, '/v1/account/plan', { status: 503, body: {} });
      const screen = await renderScreen(
        <HappierVoiceMinutesSheet onClose={vi.fn()} account={account} />,
      );
      await act(async () => { await Promise.resolve(); });
      expect(screen.findAllByTestId('voice-minutes-pack-size:75')).toHaveLength(0);
      const pay = screen.root.findAll((node) => node.props.testID === 'voice-minutes-pay');
      expect(pay.every((node) => node.props.disabled === true)).toBe(true);
      expect(screen.getTextContent()).toContain(t('planSurface.checkoutUnavailable'));
      expect(opened).toHaveLength(0);
    },
  );
});
