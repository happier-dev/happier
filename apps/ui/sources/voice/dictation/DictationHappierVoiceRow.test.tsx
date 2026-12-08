import '@/dev/testkit/harness/syncSingletonLoader';
import * as React from 'react';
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
import type { VoiceProviderLocalAvailability } from '@/voice/settings/voiceProviderLocalAvailability';

// The server is the HTTP boundary (balance); the Dictation owners below it run for real.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { getStorage } = await import('@/sync/domains/state/storage');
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
    status: 'ready',
    ...overrides,
  };
}

function hostedDictation(): VoiceSettings {
  return {
    ...voiceSettingsDefaults,
    dictation: { ...voiceSettingsDefaults.dictation, sttBinding: 'hosted' },
  };
}

describe('Dictation: Happier Voice', () => {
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

  async function render(
    voice: VoiceSettings,
    reply: HostedVoiceBalance,
    setVoice = vi.fn(),
  ) {
    homes.answer(serverId, '/v1/voice/balance', { body: reply });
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
      setVoice,
    );
    const ids = engines(screen).props.options.map((option: { testID: string }) => option.testID);
    expect(ids.slice(0, 2)).toEqual([
      'settings.voice.dictation.engine.same_as_local',
      'settings.voice.dictation.engine.hosted',
    ]);
    expect(row(screen, 'hosted').description).toBe(
      t('settingsVoice.pages.minutes.minLeft', { minutes: 18 }),
    );

    await press(screen, 'hosted');
    expect(setVoice).toHaveBeenCalledTimes(1);
    expect(setVoice.mock.calls[0]![0].dictation.sttBinding).toBe('hosted');
  });

  it('stays collapsed with minutes left: Ready, and no Add minutes', async () => {
    const screen = await render(hostedDictation(), balance({}));
    expect(chosen(screen)).toBe('hosted');
    expect(row(screen, 'hosted').trailing).toBe(t('settingsVoice.pages.pipeline.ready'));
    // Collapsed: a ready chosen Happier Voice row opens nothing.
    expect((row(screen, 'hosted') as { detail?: unknown }).detail).toBeUndefined();
    expect(addMinutes(screen)).toHaveLength(0);
  });

  it('at a confirmed 0 shows the balance without a purchase action', async () => {
    const out = await render(
      hostedDictation(),
      balance({
        remainingSeconds: 0,
        monthlyIncludedSeconds: 0,
        planId: null,
        status: 'no_minutes_on_plan',
      }),
    );
    expect(row(out, 'hosted').description).toBe(
      t('settingsVoice.pages.minutes.noMinutesMeta'),
    );
    expect(row(out, 'hosted').trailing).toBe(t('settingsVoice.pages.minutes.noMinutesMeta'));
    expect(addMinutes(out)).toHaveLength(0);
    expect(homes.requestsFor('/v1/account/plan')).toHaveLength(0);
    standardCleanup();

    // Not chosen: the row states it, without the action.
    const unchosen = await render(
      voiceSettingsDefaults,
      balance({
        remainingSeconds: 0,
        monthlyIncludedSeconds: 0,
        planId: null,
        status: 'no_minutes_on_plan',
      }),
    );
    expect(addMinutes(unchosen)).toHaveLength(0);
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
    );
    expect(row(screen, 'same_as_local').description).toBe(
      t('settingsVoice.pages.dictation.sameAsConversationsUses', {
        engine: t('settingsVoice.pages.dictation.hostedTitle'),
      }),
    );
  });
});
