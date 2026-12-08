import '@/dev/testkit/harness/syncSingletonLoader';
import * as React from 'react';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HostedVoiceBalance } from '@happier-dev/protocol/voice/hostedVoice';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import {
  createAccountTokenForTests,
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { HAPPIER_CLOUD_SERVER_URL } from '@/sync/domains/server/serverProfiles';
import {
  getAppliedActiveServerSnapshot,
  isAppliedActiveServerRuntimeAvailable,
  publishAppliedActiveServerSnapshot,
} from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

// HTTP is the boundary; the sheet reads the active Account balance.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { getStorage } = await import('@/sync/domains/state/storage');
const { t } = await import('@/text');
const { HappierVoiceMinutesSheet } = await import('./HappierVoiceMinutesSheet');

function balance(remainingMinutes: number): HostedVoiceBalance {
  return {
    remainingSeconds: remainingMinutes * 60,
    monthlyIncludedSeconds: 30 * 60,
    packRemainingSeconds: Math.max(0, remainingMinutes * 60 - 0),
    resetsAt: '2027-01-01T00:00:00Z',
    planId: 'plus',
    canPurchaseTopUp: true,
    status: remainingMinutes > 0 ? 'ready' : 'depleted',
  };
}

describe('HappierVoiceMinutesSheet', () => {
  const originalPlatform = Platform.OS;
  const initialStorage = getStorage().getState();
  const initialApplied = getAppliedActiveServerSnapshot();
  const initialAvailable = isAppliedActiveServerRuntimeAvailable();
  let serverId: string;

  beforeEach(async () => {
    Platform.OS = 'web';
    await homes.reset();
    serverId = await homes.addHome({
      name: 'Happier Cloud',
      serverUrl: HAPPIER_CLOUD_SERVER_URL,
      serverIdentityId: 'srv_cloud',
      hostedVoiceEnabled: true,
      accountId: 'account-a',
      credentials: {
        token: createAccountTokenForTests('account-a', {
          currentAccount: true,
        }),
      },
      accountEncryptionMode: 'plain',
      currentAccount: true,
    });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    getStorage().setState({
      profileScope: { serverId, accountId: 'account-a' },
    });
  });

  afterEach(async () => {
    Platform.OS = originalPlatform;
    standardCleanup();
    getStorage().setState(initialStorage, true);
    await homes.reset();
    publishAppliedActiveServerSnapshot(initialApplied, initialAvailable);
  });

  it.each([18, 0])('shows the authoritative %i minute balance without offering checkout', async (left) => {
    homes.answer(serverId, '/v1/voice/balance', { body: balance(left) });
    const onClose = vi.fn();
    const screen = await renderScreen(<HappierVoiceMinutesSheet onClose={onClose} />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.findAllByTestId('voice-minutes-balance')).not.toHaveLength(0);
    expect(screen.getTextContent()).toContain(t('settingsVoice.pages.minutes.minutesValue', { minutes: left }));
    expect(screen.findAllByTestId('voice-minutes-pay')).toHaveLength(0);
    expect(screen.findAllByTestId('voice-minutes-pack')).toHaveLength(0);
    expect(homes.requestsFor('/v1/account/plan')).toHaveLength(0);
    expect(homes.requestsFor('/v1/billing/checkout')).toHaveLength(0);
    const close = screen.root.findAll(node => node.props.testID === 'voice-minutes-close'
      && typeof node.props.onPress === 'function')[0];
    expect(close).toBeTruthy();
    await act(async () => { close!.props.onPress(); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps an unavailable balance unknown and offers only Close', async () => {
    homes.answer(serverId, '/v1/voice/balance', { status: 404, body: { error: 'not_found' } });
    const screen = await renderScreen(<HappierVoiceMinutesSheet onClose={vi.fn()} />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.findAllByTestId('voice-minutes-balance-recap')).toHaveLength(0);
    expect(screen.findAllByTestId('voice-minutes-pay')).toHaveLength(0);
    expect(screen.getTextContent()).toContain(t('settingsVoice.pages.minutes.managed'));
  });
});
