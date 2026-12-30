import '@/dev/testkit/harness/syncSingletonLoader';
import * as React from 'react';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HostedVoiceBalance } from '@happier-dev/protocol/voice/hostedVoice';
import {
  applyVoiceConversationsMode,
  type VoiceConversationsMode,
} from '@happier-dev/protocol/voice/settings/providerSelection';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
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
vi.mock('@/modal', async () =>
  (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { getStorage } = await import('@/sync/domains/state/storage');
const { resetAccountPlanResourceForTests } =
  await import('@/sync/domains/plans/accountPlanResource');
const { t } = await import('@/text');
const { VoiceStatusCard, VoiceStatusCardView } = await import('./VoiceStatusCard');
const { projectHappierVoiceMinutes } = await import('@/voice/minutes/happierVoiceMinutes');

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
    packOffers: [{ minutes: 75, amountMinor: 875, currency: 'EUR' }],
    status: 'ready',
    ...overrides,
  };
}

function plan(name: string | null) {
  return {
    plan: name
      ? {
          id: name.toLowerCase(),
          name,
          via: 'account',
          source: null,
          endsAt: null,
          renews: false,
          graceEndsAt: null,
          overdue: false,
        }
      : null,
    limits: {
      sessionRetentionDays: 60,
      subagentRetentionDays: 7,
      toolOutputRetentionDays: null,
      pinnedSessions: 10,
      artifactStorageBytes: null,
      voiceConcurrentSessions: name ? 1 : 0,
    },
    usage: { pinnedSessions: 0, artifactStorageBytes: null },
    supporter: {
      active: false,
      since: null,
      number: null,
      recurringSince: null,
    },
    supporterRing: false,
  };
}

describe('VoiceStatusCard', () => {
  const originalPlatform = Platform.OS;
  const initialStorage = getStorage().getState();
  const initialApplied = getAppliedActiveServerSnapshot();
  const initialAvailable = isAppliedActiveServerRuntimeAvailable();
  let serverId: string;

  beforeEach(async () => {
    Platform.OS = 'web';
    await homes.reset();
    resetAccountPlanResourceForTests();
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
    Platform.OS = originalPlatform;
    standardCleanup();
    getStorage().setState(initialStorage, true);
    await homes.reset();
    publishAppliedActiveServerSnapshot(initialApplied, initialAvailable);
  });

  async function render(
    voice: VoiceSettings,
    reply: HostedVoiceBalance,
    planName: string | null,
    facts?: Readonly<{ local?: readonly string[]; external?: readonly string[] }>,
  ) {
    homes.answer(serverId, '/v1/voice/balance', { body: reply });
    homes.answer(serverId, '/v1/account/plan', { body: plan(planName) });
    const screen = await renderScreen(
      <VoiceStatusCard voice={voice} facts={facts} />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
    return screen;
  }
  const text = (screen: Awaited<ReturnType<typeof render>>, testID: string) =>
    (screen.findAllByTestId(testID).find((node) => typeof node.type === 'string')
      ?.findAll((child) => typeof child.type === 'string' && typeof child.props.children === 'string')
      .map((child) => child.props.children as string) ?? [])
      .join('');

  it('in Happier Voice mode shows the minutes, the month and pack meter, and one quiet Add minutes', async () => {
    const screen = await render(voiceIn('hosted'), balance({}), 'Plus');

    expect(homes.requestsFor('/v1/account/plan')).toHaveLength(0);
    expect(text(screen, 'voice-status-card.facts')).toContain(
      t('settingsVoice.pages.minutes.minLeft', { duration: '78\u00a0min' }),
    );
    expect(
      screen.findAllByTestId('voice-status-card.meter.month'),
    ).not.toHaveLength(0);
    expect(
      screen.findAllByTestId('voice-status-card.meter.pack'),
    ).not.toHaveLength(0);
    expect(text(screen, 'voice-status-card.meter')).toContain(
      t('settingsVoice.pages.minutes.monthLegend', { left: '18', total: '30\u00a0min' }),
    );
    const actions = screen.root.findAll(
      (node) =>
        node.props.testID === 'voice-status-card.add-minutes' &&
        node.props.title !== undefined,
    );
    expect(actions).toHaveLength(1);
    expect(actions[0]!.props.display).toBe('secondary');
    expect(screen.findAllByTestId('voice-status-card.quiet')).toHaveLength(0);
  });

  it('uses fixture minutes and checkout for the Voice specimen without changing the Account provider', async () => {
    vi.stubGlobal('__DEV__', true);
    homes.answer(serverId, '/v1/voice/balance', { body: balance({ canPurchaseTopUp: false, packOffers: [] }) });
    homes.answer(serverId, '/v1/account/plan', { body: plan('Plus') });
    const before = voiceIn('hosted');
    getStorage().setState(state => ({ settings: { ...state.settings, voice: before } }));

    const { VoiceMinutesSpecimen } = await import('@/components/dev/voice/VoiceMinutesSpecimen');
    const { ModalProvider } = await import('@/modal');
    const screen = await renderScreen(<ModalProvider><VoiceMinutesSpecimen /></ModalProvider>);
    try {
      await screen.pressByTestIdAsync('card-hosted.add-minutes');
      const cardHasFixtureOffer = Boolean(screen.findByTestId('voice-minutes-pay'));
      if (screen.findByTestId('voice-minutes-close')) await screen.pressByTestIdAsync('voice-minutes-close');

      const glanceHasFixtureOffer = Boolean(screen.findByTestId('glance-used-up-add-minutes'));
      if (glanceHasFixtureOffer) {
        await screen.pressByTestIdAsync('glance-used-up-add-minutes');
        await screen.pressByTestIdAsync('voice-minutes-pay');
        await screen.pressByTestIdAsync('voice-minutes-close');
      }
      await screen.pressByTestIdAsync('glance-used-up-switch-own-stack');
      expect(cardHasFixtureOffer).toBe(true);
      expect(glanceHasFixtureOffer).toBe(true);
      expect(homes.requestsFor('/v1/voice/balance').length).toBe(0);
      expect(homes.requestsFor('/v1/billing/checkout').length).toBe(0);
      expect(getStorage().getState().settings.voice).toEqual(before);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('only reads the plan when a presented card uses its name', async () => {
    homes.answer(serverId, '/v1/voice/balance', { body: balance({}) });
    homes.answer(serverId, '/v1/account/plan', { body: plan('Plus') });
    const voice = voiceIn('local');
    const card = (active: boolean) => (
      <PluginSurfaceFocusEligibilityProvider active={active}>
        <VoiceStatusCard voice={voice} />
      </PluginSurfaceFocusEligibilityProvider>
    );
    const screen = await renderScreen(card(false));
    expect(homes.requestsFor('/v1/account/plan')).toHaveLength(0);
    await screen.update(card(true));
    await act(async () => { await Promise.resolve(); });
    expect(homes.requestsFor('/v1/account/plan')).toHaveLength(1);
    expect(text(screen, 'voice-status-card.quiet')).toContain('Plus');
  });

  it('names Free, not the ended plan, for a person whose plan only keeps its history limits', async () => {
    const paid = plan('Plus');
    homes.answer(serverId, '/v1/voice/balance', { body: balance({}) });
    homes.answer(serverId, '/v1/account/plan', { body: { ...paid,
      plan: { ...paid.plan, endsAt: Date.now() - 1000, graceEndsAt: Date.now() + 86_400_000 } } });
    const screen = await renderScreen(<VoiceStatusCard voice={voiceIn('local')} />);
    await act(async () => { await Promise.resolve(); });
    expect(text(screen, 'voice-status-card.quiet')).toContain(t('planSurface.free'));
    expect(text(screen, 'voice-status-card.quiet')).not.toContain('Plus');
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
    expect(screen.getTextContent()).toContain('20\u00a0min per conversation');
  });

  it('shows the monthly reset when a self-hosted session quota prevents starting Voice', async () => {
    const resetsAt = '2027-01-11T12:00:00.000Z';
    const exhausted: HostedVoiceBalance = {
      ...balance({ remainingSeconds: 0, monthlyIncludedSeconds: 0, packRemainingSeconds: 0,
        planId: null, canPurchaseTopUp: false, packOffers: undefined, resetsAt }),
      sessionLimitSeconds: 1200, status: 'depleted' as const,
      depletionCause: 'monthly_session_limit',
    };
    const screen = await render(voiceIn('hosted'), exhausted, null);
    const resetDate = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).format(new Date(resetsAt)).replace(/ /g, '\u00a0');

    expect(text(screen, 'voice-status-card.quiet')).toContain(resetDate);
    expect(text(screen, 'voice-status-card.quiet')).not.toContain(t('settingsVoice.pages.minutes.stoppedAtZero'));
    expect(homes.requestsFor('/v1/account/plan')).toHaveLength(0);
  });

  it('says after a call how much the month and a pack paid, and nothing when the Home did not say', async () => {
    const card = (lastCall?: Readonly<{ monthlySeconds: number; packSeconds: number }>) => renderScreen(
      <VoiceStatusCardView mode="hosted" minutes={projectHappierVoiceMinutes(balance({}), lastCall)} planName="Plus"
        onAddMinutes={() => {}} testID="card" />,
    );
    expect(text(await card({ monthlySeconds: 192, packSeconds: 45 }), 'card.last-call'))
      .toBe('Last call: 4\u00a0min\u00a0from\u00a0this\u00a0month · 45\u00a0s\u00a0from\u00a0a\u00a0pack');
    expect((await card()).findAllByTestId('card.last-call')).toHaveLength(0);
  });

  it('shows the next pack expiry in the hosted balance meter', async () => {
    const at = '2027-05-24T12:00:00Z';
    const screen = await render(
      voiceIn('hosted'),
      balance({ packNextExpiry: { at, amount: 3600 } }),
      'Plus',
    );
    expect(text(screen, 'voice-status-card.meter')).toContain(
      new Intl.DateTimeFormat(undefined, {
        day: 'numeric', month: 'short', year: 'numeric',
      }).format(new Date(at)),
    );
  });

  it('shows the Home’s conversation limit when prepaid minutes are the only allowance', async () => {
    const prepaidBalance = balance({
      remainingSeconds: 30 * 60,
      monthlyIncludedSeconds: 0,
      packRemainingSeconds: 30 * 60,
      planId: null,
      maxConcurrentSessions: 1,
    });
    const screen = await render(voiceIn('hosted'), prepaidBalance, null);

    expect(text(screen, 'voice-status-card.facts')).toContain(t('settingsVoice.pages.minutes.atATime', { count: 1 }));
  });

  it('at 0 minutes leads with the primary Add minutes, and offers none when the server sells no top-up', async () => {
    const out = await render(
      voiceIn('hosted'),
      balance({
        remainingSeconds: 0,
        packRemainingSeconds: 0,
        status: 'depleted',
      }),
      'Plus',
    );
    const action = out.root.findAll(
      (node) =>
        node.props.testID === 'voice-status-card.add-minutes' &&
        node.props.title !== undefined,
    );
    expect(action).toHaveLength(1);
    expect(action[0]!.props.display).toBe('default');
    expect(out.findByTestId('voice-status-card.quiet')).toBeNull();
    standardCleanup();

  });

  it('omits Add minutes at zero when the server sells no top-up', async () => {
    const unsold = await render(
      voiceIn('hosted'),
      balance({
        remainingSeconds: 0,
        packRemainingSeconds: 0,
        status: 'depleted',
        canPurchaseTopUp: false,
      }),
      'Plus',
    );
    expect(
      unsold.root.findAll(
        (node) => node.props.testID === 'voice-status-card.add-minutes',
      ),
    ).toHaveLength(0);
  });

  it.each([undefined, []])('hides Add minutes when an older or unconfigured backend provides offers %j', async (packOffers) => {
    const screen = await render(voiceIn('hosted'), balance({ packOffers }), 'Plus');
    expect(screen.findAllByTestId('voice-status-card.add-minutes')).toHaveLength(0);
  });

  it('on Your own stack with minutes left adds one quiet line naming the plan, and no meter or action', async () => {
    const screen = await render(voiceIn('local'), balance({}), 'Plus', {
      local: ['MacBook Pro'],
      external: ['OpenAI Realtime'],
    });

    expect(text(screen, 'voice-status-card.facts')).toBe('MacBook Pro');
    expect(text(screen, 'voice-status-card.quiet')).toBe(
      t('settingsVoice.pages.minutes.remainingOnPlan', {
        duration: '78\u00a0min',
        plan: 'Plus',
      }),
    );
    expect(screen.findAllByTestId('voice-status-card.meter')).toHaveLength(0);
    expect(
      screen.root.findAll(
        (node) => node.props.testID === 'voice-status-card.add-minutes',
      ),
    ).toHaveLength(0);
  });

  it('on External Realtime with Free at 0 minutes says nothing about minutes', async () => {
    const screen = await render(
      voiceIn('external'),
      balance({
        remainingSeconds: 0,
        monthlyIncludedSeconds: 0,
        packRemainingSeconds: 0,
        planId: null,
        status: 'no_minutes_on_plan',
        canPurchaseTopUp: false,
      }),
      null,
      { local: ['MacBook Pro'], external: ['OpenAI Realtime'] },
    );

    expect(text(screen, 'voice-status-card.facts')).toBe('OpenAI Realtime');
    expect(screen.findAllByTestId('voice-status-card.quiet')).toHaveLength(0);
    expect(screen.findAllByTestId('voice-status-card.meter')).toHaveLength(0);
    expect(
      screen.root.findAll(
        (node) => node.props.testID === 'voice-status-card.add-minutes',
      ),
    ).toHaveLength(0);
  });

  it('names a plan without minutes only after the plan read succeeds, never "Free" before it', async () => {
    const screen = await render(
      voiceIn('hosted'),
      balance({
        remainingSeconds: 0,
        monthlyIncludedSeconds: 0,
        packRemainingSeconds: 0,
        planId: null,
        status: 'no_minutes_on_plan',
        canPurchaseTopUp: false,
      }),
      null,
    );
    expect(text(screen, 'voice-status-card.facts')).toBe(
      t('settingsVoice.pages.minutes.noMinutesOnPlan', {
        plan: t('planSurface.free'),
      }),
    );
    standardCleanup();

    resetAccountPlanResourceForTests();
    homes.answer(serverId, '/v1/voice/balance', {
      body: balance({
        remainingSeconds: 0,
        monthlyIncludedSeconds: 0,
        packRemainingSeconds: 0,
        planId: null,
        status: 'no_minutes_on_plan',
        canPurchaseTopUp: false,
      }),
    });
    homes.answer(serverId, '/v1/account/plan', { status: 503, body: {} });
    const failed = await renderScreen(
      <VoiceStatusCard voice={voiceIn('hosted')} />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(text(failed, 'voice-status-card.facts')).toBe(
      t('settingsVoice.pages.minutes.noMinutesYourPlan'),
    );
  });
});
