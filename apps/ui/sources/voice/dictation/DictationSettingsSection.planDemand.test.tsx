import '@/dev/testkit/harness/syncSingletonLoader';
import * as React from 'react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import type { HostedVoiceBalance } from '@happier-dev/protocol/voice/hostedVoice';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import {
  createAccountTokenForTests,
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import {
  getAppliedActiveServerSnapshot,
  isAppliedActiveServerRuntimeAvailable,
  publishAppliedActiveServerSnapshot,
} from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { installVoiceSettingsPanelCommonModuleMocks } from '@/voice/settings/panels/voiceSettingsPanelTestHelpers';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installVoiceSettingsPanelCommonModuleMocks({
  storage: async (load) => await load(),
  text: async () => await vi.importActual('@/text'),
});

const { DictationSettingsSection } = await import('./DictationSettingsSection');
const { resetAccountPlanResourceForTests } = await import('@/sync/domains/plans/accountPlanResource');
const { voiceSettingsDefaults } = await import('@/sync/domains/settings/voiceSettings');
const { getStorage } = await import('@/sync/domains/state/storage');
const { t } = await import('@/text');

const planPath = '/v1/account/plan';
const balancePath = '/v1/voice/balance';

async function renderDictation({
  offered = true,
  active = true,
  credits = {},
}: {
  offered?: boolean;
  active?: boolean;
  credits?: Partial<HostedVoiceBalance>;
} = {}) {
  const priorStorage = getStorage().getState();
  const priorRuntime = getAppliedActiveServerSnapshot();
  const priorAvailability = isAppliedActiveServerRuntimeAvailable();
  onTestFinished(async () => {
    standardCleanup();
    resetAccountPlanResourceForTests();
    getStorage().setState(priorStorage, true);
    await homes.reset();
    publishAppliedActiveServerSnapshot(priorRuntime, priorAvailability);
  });
  await homes.reset();
  resetAccountPlanResourceForTests();
  const accountId = 'dictation-account';
  const serverId = await homes.addHome({
    name: 'Dictation Home',
    serverUrl: 'https://dictation.example.test',
    serverIdentityId: 'srv_dictation',
    accountId,
    credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) },
    accountEncryptionMode: 'plain',
    currentAccount: true,
    hostedVoiceEnabled: offered,
    plansEnabled: true,
  });
  publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
  getStorage().setState({ profileScope: { serverId, accountId } });

  homes.answer(serverId, balancePath, { body: {
    remainingSeconds: 600,
    monthlyIncludedSeconds: 1200,
    packRemainingSeconds: 0,
    resetsAt: '2027-01-01T00:00:00Z',
    planId: 'plus',
    canPurchaseTopUp: false,
    status: 'ready',
    ...credits,
  } satisfies HostedVoiceBalance });
  homes.answer(serverId, planPath, { body: {
    plan: { id: 'plus', name: 'Plus', via: 'account', source: null, endsAt: null, renews: false, graceEndsAt: null, overdue: false },
    limits: { sessionRetentionDays: 60, subagentRetentionDays: 7, toolOutputRetentionDays: null, pinnedSessions: 10,
      artifactStorageBytes: null, voiceMinutesPerMonth: 20 },
    usage: { pinnedSessions: 0, artifactStorageBytes: null },
    supporter: { active: false, since: null, number: null, recurringSince: null },
    supporterRing: false,
  } });

  function section(presented: boolean) {
    return (
      <PluginSurfaceFocusEligibilityProvider active={presented}>
        <DictationSettingsSection
          voice={voiceSettingsDefaults}
          setVoice={() => {}}
          executionMachineId={null}
          localAvailability={{ hostedVoiceEnabled: offered }}
        />
      </PluginSurfaceFocusEligibilityProvider>
    );
  }
  const screen = await renderScreen(section(active));
  await flushHookEffects();
  return { screen, section };
}

describe('Dictation plan read demand', () => {
  it('starts the plan read only when the presented engine uses its name', async () => {
    const { screen, section } = await renderDictation({ active: false });

    expect(homes.requestsFor(balancePath)).toHaveLength(0);
    expect(homes.requestsFor(planPath)).toHaveLength(0);

    await screen.update(section(true));
    await flushHookEffects();

    expect(homes.requestsFor(balancePath)).toHaveLength(1);
    expect(homes.requestsFor(planPath)).toHaveLength(1);
    expect(screen.getTextContent()).toContain(t('settingsVoice.pages.minutes.includedWith', { plan: 'Plus' }));
  });

  it('does not read the plan when Home does not offer Hosted Dictation', async () => {
    await renderDictation({ offered: false });

    expect(homes.requestsFor(balancePath)).toHaveLength(0);
    expect(homes.requestsFor(planPath)).toHaveLength(0);
  });

  it.each([
    { mode: 'renewable', credits: { remainingSeconds: 0, monthlyIncludedSeconds: 0, sessionLimitSeconds: 600 },
      subtitle: () => t('settingsVoice.pages.minutes.perConversation', { duration: '10\u00a0min' }) },
    { mode: 'pack only', credits: { monthlyIncludedSeconds: 0, packRemainingSeconds: 600 },
      subtitle: () => t('settingsVoice.pages.minutes.minLeft', { duration: '10\u00a0min' }) },
  ])('does not read the plan for $mode allowance', async ({ credits, subtitle }) => {
    const { screen } = await renderDictation({ credits });

    expect(homes.requestsFor(balancePath)).toHaveLength(1);
    expect(homes.requestsFor(planPath)).toHaveLength(0);
    expect(screen.getTextContent()).toContain(subtitle());
  });
});
