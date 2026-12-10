import '@/dev/testkit/harness/syncSingletonLoader';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { HostedVoiceBalance } from '@happier-dev/protocol/voice/hostedVoice';
import {
  applyVoiceConversationsMode,
  type VoiceConversationsMode,
} from '@happier-dev/protocol/voice/settings/providerSelection';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import {
  createAccountTokenForTests,
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import {
  voiceSettingsDefaults,
  type VoiceSettings,
} from '@/sync/domains/settings/voiceSettings';
import {
  getAppliedActiveServerSnapshot,
  isAppliedActiveServerRuntimeAvailable,
  publishAppliedActiveServerSnapshot,
} from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { createDefaultVoiceProviderRegistry } from '@/voice/registry/defaultRegistry';

// The server is the boundary: the balance and the plan arrive over HTTP; everything below runs for real.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { getStorage } = await import('@/sync/domains/state/storage');
const { t } = await import('@/text');
const { VoiceStatusCard } = await import('./VoiceStatusCard');

const registry = createDefaultVoiceProviderRegistry();

function voiceIn(mode: VoiceConversationsMode): VoiceSettings {
  const voice = applyVoiceConversationsMode(
    voiceSettingsDefaults,
    registry,
    mode,
  );
  if (!voice) throw new Error(`expected a ${mode} Voice selection`);
  return voice;
}

function balance(overrides: Partial<HostedVoiceBalance>): HostedVoiceBalance {
  return {
    remainingSeconds: 78 * 60,
    monthlyIncludedSeconds: 30 * 60,
    packRemainingSeconds: 60 * 60,
    resetsAt: '2027-01-01T00:00:00Z',
    planId: 'plus',
    canPurchaseTopUp: true,
    status: 'ready',
    ...overrides,
  };
}

describe('VoiceStatusCard', () => {
  const initialStorage = getStorage().getState();
  const initialApplied = getAppliedActiveServerSnapshot();
  const initialAvailable = isAppliedActiveServerRuntimeAvailable();
  let serverId: string;

  beforeEach(async () => {
    await homes.reset();
    serverId = await homes.addHome({
      name: 'Voice Home',
      serverUrl: 'https://voice.example.test',
      serverIdentityId: 'srv_voice',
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
    standardCleanup();
    getStorage().setState(initialStorage, true);
    await homes.reset();
    publishAppliedActiveServerSnapshot(initialApplied, initialAvailable);
  });

  async function render(voice: VoiceSettings, reply: HostedVoiceBalance,
    facts?: Readonly<{ local?: readonly string[]; external?: readonly string[] }>) {
    homes.answer(serverId, '/v1/voice/balance', { body: reply });
    const screen = await renderScreen(<VoiceStatusCard voice={voice} facts={facts} />);
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await Promise.resolve(); });
    return screen;
  }
  const text = (screen: Awaited<ReturnType<typeof render>>, testID: string) =>
    (screen.findAllByTestId(testID).find((node) => typeof node.type === 'string')
      ?.findAll((child) => typeof child.type === 'string' && typeof child.props.children === 'string')
      .map((child) => child.props.children as string) ?? []).join('');

  it('shows the balance and both meter segments without reading Plans or selling top-ups', async () => {
    const screen = await render(voiceIn('hosted'), balance({}));
    expect(text(screen, 'voice-status-card.facts')).toContain(t('settingsVoice.pages.minutes.minLeft', { minutes: 78 }));
    expect(screen.findAllByTestId('voice-status-card.meter.month')).not.toHaveLength(0);
    expect(screen.findAllByTestId('voice-status-card.meter.pack')).not.toHaveLength(0);
    expect(text(screen, 'voice-status-card.meter')).toContain(t('settingsVoice.pages.minutes.monthLegend', { left: 18, total: 30 }));
    expect(screen.findAllByTestId('voice-status-card.add-minutes')).toHaveLength(0);
    expect(homes.requestsFor('/v1/account/plan')).toHaveLength(0);
  });

  it('omits the monthly meter and depletion message for renewable Voice', async () => {
    const renewable = {
      ...balance({
        remainingSeconds: 0, monthlyIncludedSeconds: 0, packRemainingSeconds: 0, planId: null,
        canPurchaseTopUp: false, packOffers: undefined,
      }),
      sessionLimitSeconds: 1200,
    };
    homes.answer(serverId, '/v1/voice/balance', { body: renewable });
    const screen = await renderScreen(<VoiceStatusCard voice={voiceIn('hosted')} />);
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await Promise.resolve(); });

    expect(screen.findAllByTestId('voice-status-card.meter')).toHaveLength(0);
    expect(screen.findAllByTestId('voice-status-card.facts')).toHaveLength(0);
  });

  it('shows the next pack expiry in the hosted balance meter', async () => {
    const at = '2027-05-24T12:00:00Z';
    const screen = await render(voiceIn('hosted'), balance({ packNextExpiry: { at, amount: 3600 } }));
    expect(text(screen, 'voice-status-card.meter')).toContain(new Intl.DateTimeFormat(undefined, {
      day: 'numeric', month: 'short', year: 'numeric',
    }).format(new Date(at)));
  });

  it('shows the stopped-at-zero recovery copy without a purchase action', async () => {
    const screen = await render(voiceIn('hosted'), balance({ remainingSeconds: 0, packRemainingSeconds: 0, status: 'depleted' }));
    expect(text(screen, 'voice-status-card.quiet')).toBe(t('settingsVoice.pages.minutes.stoppedAtZero'));
    expect(screen.findAllByTestId('voice-status-card.add-minutes')).toHaveLength(0);
  });

  it('keeps local facts and quietly shows remaining minutes without inventing a plan name', async () => {
    const screen = await render(voiceIn('local'), balance({}), { local: ['MacBook Pro'] });
    expect(text(screen, 'voice-status-card.facts')).toBe('MacBook Pro');
    expect(text(screen, 'voice-status-card.quiet')).toBe(t('settingsVoice.pages.minutes.remaining', { minutes: 78 }));
    expect(screen.findAllByTestId('voice-status-card.meter')).toHaveLength(0);
  });

  it('keeps an external mode quiet about a zero balance', async () => {
    const screen = await render(voiceIn('external'), balance({ remainingSeconds: 0, monthlyIncludedSeconds: 0,
      packRemainingSeconds: 0, planId: null, status: 'no_minutes_on_plan', canPurchaseTopUp: false }),
      { external: ['OpenAI Realtime'] });
    expect(text(screen, 'voice-status-card.facts')).toBe('OpenAI Realtime');
    expect(screen.findAllByTestId('voice-status-card.quiet')).toHaveLength(0);
    expect(screen.findAllByTestId('voice-status-card.meter')).toHaveLength(0);
  });

  it('reports no included minutes without inventing a Free plan', async () => {
    const screen = await render(voiceIn('hosted'), balance({ remainingSeconds: 0, monthlyIncludedSeconds: 0,
      packRemainingSeconds: 0, planId: null, status: 'no_minutes_on_plan', canPurchaseTopUp: false }));
    expect(text(screen, 'voice-status-card.facts')).toBe(t('settingsVoice.pages.minutes.noMinutesYourPlan'));
  });
});
