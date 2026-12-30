import '@/dev/testkit/harness/syncSingletonLoader';
import * as React from 'react';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HostedVoiceBalance } from '@happier-dev/protocol/voice/hostedVoice';
import { applyVoiceConversationsMode } from '@happier-dev/protocol/voice/settings/providerSelection';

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
import { hostedVoiceProcessingNotice } from '@/voice/settings/confirmHostedVoiceDisclosure';
import type { VoiceProviderLocalAvailability } from '@/voice/settings/voiceProviderLocalAvailability';

// The server is the HTTP boundary (balance, plan); the Dictation owners below it run for real.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { getStorage } = await import('@/sync/domains/state/storage');
const { resetAccountPlanResourceForTests } =
  await import('@/sync/domains/plans/accountPlanResource');
const { t } = await import('@/text');
const { DictationSettingsSection } = await import('./DictationSettingsSection');

const registry = createDefaultVoiceProviderRegistry();
const localAvailability = {
  browserSpeech: { support: 'available', onDevice: 'available' },
  daemon: {
    featureEnabled: false,
    route: 'direct',
    modelState: 'ready',
    runtimeState: 'available',
  },
  nativeDevice: { requested: false, speechRecognition: 'available' },
  hostedVoiceEnabled: true,
} as const satisfies VoiceProviderLocalAvailability;

function balance(overrides: Partial<HostedVoiceBalance>): HostedVoiceBalance {
  return {
    remainingSeconds: 18 * 60,
    monthlyIncludedSeconds: 30 * 60,
    packRemainingSeconds: 0,
    resetsAt: '2027-01-01T00:00:00Z',
    planId: 'plus',
    canPurchaseTopUp: true,
    packOffers: [{ minutes: 75, amountMinor: 875, currency: 'EUR' }],
    status: 'ready',
    ...overrides,
  };
}

const plan = (name: string | null) => ({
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
    voiceMinutesPerMonth: name === 'Plus' ? 30 : 0,
  },
  usage: { pinnedSessions: 0, artifactStorageBytes: null },
  supporter: { active: false, since: null, number: null, recurringSince: null },
  supporterRing: false,
});

function hostedDictation(): VoiceSettings {
  return {
    ...voiceSettingsDefaults,
    dictation: { ...voiceSettingsDefaults.dictation, sttBinding: 'hosted' },
  };
}

describe('Dictation: Happier Voice', () => {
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
    setVoice = vi.fn(),
  ) {
    homes.answer(serverId, '/v1/voice/balance', { body: reply });
    homes.answer(serverId, '/v1/account/plan', { body: plan(planName) });
    const screen = await renderScreen(
      <DictationSettingsSection
        voice={voice}
        setVoice={setVoice}
        executionMachineId={null}
        localAvailability={localAvailability}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
    return screen;
  }
  /** The Speech engine choice list as rendered: its options (title, description, end-of-row status) and the chosen id. */
  const engines = (screen: Awaited<ReturnType<typeof render>>) => {
    const list = screen.root.findAll(
      (node) =>
        node.props.accessibilityLabel === t('settingsVoice.pages.dictation.engineTitle') &&
        Array.isArray(node.props.options),
    )[0];
    if (!list) throw new Error('missing Dictation engine list');
    return list;
  };
  const row = (screen: Awaited<ReturnType<typeof render>>, id: string) => {
    const option = engines(screen).props.options.find(
      (candidate: { testID?: string }) => candidate.testID === `settings.voice.dictation.engine.${id}`,
    );
    if (!option) throw new Error(`missing Dictation engine row ${id}`);
    return option as { id: string; description?: string; trailing?: string };
  };
  const chosen = (screen: Awaited<ReturnType<typeof render>>) => engines(screen).props.value as string | null;
  const press = async (screen: Awaited<ReturnType<typeof render>>, id: string) => {
    const control = screen.root.findAll(
      (node) => node.props.testID === `settings.voice.dictation.engine.${id}` && typeof node.props.onPress === 'function',
    )[0];
    if (!control) throw new Error(`missing Dictation engine control ${id}`);
    await act(async () => control.props.onPress());
  };
  const addMinutes = (screen: Awaited<ReturnType<typeof render>>) =>
    screen.root.findAll(
      (node) =>
        node.props.testID ===
          'settings.voice.dictation.engine.hosted.add-minutes' &&
        node.props.title !== undefined,
    );

  it('sits second, after Same as voice conversations, and choosing it binds Dictation to Happier Voice', async () => {
    const setVoice = vi.fn();
    const screen = await render(
      voiceSettingsDefaults,
      balance({}),
      'Plus',
      setVoice,
    );
    const ids = engines(screen).props.options.map((option: { testID: string }) => option.testID);
    expect(ids.slice(0, 2)).toEqual([
      'settings.voice.dictation.engine.same_as_local',
      'settings.voice.dictation.engine.hosted',
    ]);
    expect(row(screen, 'hosted').description).toBe(
      t('settingsVoice.pages.minutes.includedWith', { plan: 'Plus' }),
    );

    await press(screen, 'hosted');
    expect(setVoice).toHaveBeenCalledTimes(1);
    expect(setVoice.mock.calls[0]![0].dictation.sttBinding).toBe('hosted');
  });

  it('says where the audio goes while chosen, with minutes left: Ready, and no Add minutes', async () => {
    const screen = await render(hostedDictation(), balance({}), 'Plus');
    expect(chosen(screen)).toBe('hosted');
    expect(row(screen, 'hosted').trailing).toBe(t('settingsVoice.pages.pipeline.ready'));
    expect(screen.findByTestId('settings.voice.dictation.processing')).toBeTruthy();
    expect(addMinutes(screen)).toHaveLength(0);
  });

  it.each(['hosted', 'same_as_local'] as const)(
    'keeps funded %s compact and discloses the active Dictation processor beside the engine choices',
    async id => {
      const conversations = applyVoiceConversationsMode(voiceSettingsDefaults, registry, 'hosted');
      if (!conversations) throw new Error('Hosted Conversations is unavailable to the test');
      const screen = await render({
        ...conversations,
        dictation: { ...conversations.dictation, sttBinding: id },
      }, balance({}), 'Plus');
      expect(chosen(screen)).toBe(id);
      expect(addMinutes(screen)).toHaveLength(0);
      const engineGroup = screen.findByTestId('settings.voice.dictation.engines');
      expect(engineGroup?.findAll(node => node.props.testID === 'settings.voice.dictation.processing')).toHaveLength(0);
      expect(screen.findByTestId('settings.voice.dictation.processing')).not.toBeNull();
      expect(screen.getTextContent()).not.toContain(hostedVoiceProcessingNotice());
    },
  );

  it.each([
    { source: 'prepaid pack', monthlyMinutes: 0, packMinutes: 18 },
    { source: 'monthly grant', monthlyMinutes: 18, packMinutes: 0 },
  ])('shows available minutes from a $source without attributing them to the plan', async ({ monthlyMinutes, packMinutes }) => {
    const screen = await render(hostedDictation(), balance({
      monthlyIncludedSeconds: monthlyMinutes * 60,
      remainingSeconds: 18 * 60,
      packRemainingSeconds: packMinutes * 60,
      planId: 'starter',
    }), 'Starter');

    expect(row(screen, 'hosted').description).toBe(
      t('settingsVoice.pages.minutes.minLeft', { duration: '18\u00a0min' }),
    );
    expect(row(screen, 'hosted').trailing).toBe(t('settingsVoice.pages.pipeline.ready'));
    expect(addMinutes(screen)).toHaveLength(0);
  });

  it('shows the renewable limit without attributing it to a paid plan', async () => {
    const screen = await render(hostedDictation(), balance({
      monthlyIncludedSeconds: 0,
      remainingSeconds: 0,
      sessionLimitSeconds: 1200,
      planId: null,
    }), null);

    expect(row(screen, 'hosted').description).toBe(
      t('settingsVoice.pages.minutes.perConversation', { duration: '20\u00a0min' }),
    );
    expect(row(screen, 'hosted').trailing).toBe(t('settingsVoice.pages.pipeline.ready'));
    expect(addMinutes(screen)).toHaveLength(0);
  });

  it.each([
    { chosen: true, offered: true, actions: 1 },
    { chosen: true, offered: false, actions: 0 },
    { chosen: false, offered: true, actions: 0 },
  ])('at zero minutes with chosen=$chosen and offered=$offered renders $actions Add minutes actions', async (scenario) => {
    const screen = await render(
      scenario.chosen ? hostedDictation() : voiceSettingsDefaults,
      balance({
        remainingSeconds: 0,
        monthlyIncludedSeconds: 0,
        planId: null,
        status: 'no_minutes_on_plan',
        canPurchaseTopUp: scenario.offered,
        ...(scenario.offered ? {} : { packOffers: undefined }),
      }),
      null,
    );
    expect(row(screen, 'hosted').description).toBe(
      t('settingsVoice.pages.minutes.noMinutesManaged', {
        plan: t('planSurface.free'),
      }),
    );
    expect(row(screen, 'hosted').trailing).toBe(t('settingsVoice.pages.minutes.noMinutesMeta'));
    const actions = addMinutes(screen);
    expect(actions).toHaveLength(scenario.actions);
    if (scenario.actions) expect(actions[0]!.props.display).toBe('secondary');
  });

  it('says Same as voice conversations uses Happier Voice when Voice conversations runs on it', async () => {
    const hosted = applyVoiceConversationsMode(
      voiceSettingsDefaults,
      registry,
      'hosted',
    );
    if (!hosted)
      throw new Error('expected the Happier Voice conversation mode');
    const screen = await render(
      {
        ...hosted,
        dictation: { ...hosted.dictation, sttBinding: 'same_as_local' },
      },
      balance({}),
      'Plus',
    );
    expect(row(screen, 'same_as_local').description).toBe(
      t('settingsVoice.pages.dictation.sameAsConversationsUses', {
        engine: t('settingsVoice.pages.dictation.hostedTitle'),
      }),
    );
  });
});
