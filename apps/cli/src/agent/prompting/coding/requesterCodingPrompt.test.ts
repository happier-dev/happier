import { expect, it } from 'vitest';

import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import {
  RetainedRestrictedSessionStartValuesV1Schema,
} from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import {
  projectProtectedScopedHelperRunSettings,
  projectProtectedSessionRunSettings,
  projectSessionHostRequesterSettings,
  readSessionHostRequesterSettingsContext,
} from '@/agent/runtime/lifecycle/sessionHostRequesterSettings';
import { resolveEffectiveCodingPromptPlan } from './resolveEffectiveCodingPrompt';

it.each([false, true])('uses the requester prompt preferences when enabled is %s', async enabled => {
  const accountSettings = (on: boolean) => accountSettingsParse({
    codingPromptBehaviorV1: {
      v: 1, planStepsGuidance: on, responseOptions: on ? 'agent' : 'disabled',
      visualSuggestions: on, sessionStatusGuidance: on, decisionRequests: on,
      workingWithHelpersGuidance: on, sessionCompactionNudge: on,
      sessionTitleUpdates: on ? 'ongoing' : 'disabled', sessionTitleInstructions: on ? 'Use a short title' : 'Name the outcome',
    },
  });
  const owner = accountSettings(!enabled);
  const snapshot = {
    settings: accountSettings(enabled), source: 'network' as const,
    settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
  };
  const scope = { accountId: 'requester', serverId: 'home', sessionId: 'session', versionFloor: 1 };
  const target = { kind: 'builtInAgent', agentId: 'codex' } as const;
  const projection = projectSessionHostRequesterSettings(scope, snapshot, target);
  const session = readSessionHostRequesterSettingsContext(projection);
  if (!session) throw new Error('Expected requester launch settings');
  const run = projectProtectedSessionRunSettings(snapshot);
  const sealedSettings = { codingPromptBehaviorV1: snapshot.settings.codingPromptBehaviorV1 };
  const retainedSettings = RetainedRestrictedSessionStartValuesV1Schema.parse(sealedSettings);
  const withheldSnapshot = { ...snapshot, settings: accountSettingsParse({}) };
  const encryptedSession = readSessionHostRequesterSettingsContext(
    projectSessionHostRequesterSettings(scope, withheldSnapshot, target, true, retainedSettings),
  );
  const encryptedRun = projectProtectedSessionRunSettings({
    ...withheldSnapshot, settingsWithheld: true, startValues: retainedSettings,
  });
  const encryptedHelper = projectProtectedScopedHelperRunSettings(retainedSettings, 'agent:codex');
  const readInstructions = async (settings: Record<string, unknown>, override?: 'disabled') => {
    const { text } = await resolveEffectiveCodingPromptPlan({
      settings, agentId: 'codex', toolDelivery: 'native_mcp', profileId: null,
      ...(override ? { admittedPromptBehaviorOverrides: { responseOptions: override } } : {}),
    });
    return { plan: text.includes('## Plan steps'), options: text.includes('# Options') };
  };
  const seen = {
    owner: await readInstructions(owner),
    session: await readInstructions(session.settings),
    run: await readInstructions(run),
    encryptedSession: await readInstructions(encryptedSession?.settings ?? {}),
    encryptedRun: await readInstructions(encryptedRun),
    encryptedHelper: await readInstructions(encryptedHelper),
    preset: await readInstructions(session.settings, 'disabled'),
  };
  expect(seen).toEqual({
    owner: { plan: !enabled, options: !enabled },
    session: { plan: enabled, options: enabled },
    run: { plan: enabled, options: enabled },
    encryptedSession: { plan: enabled, options: enabled },
    encryptedRun: { plan: enabled, options: enabled },
    encryptedHelper: { plan: enabled, options: enabled },
    preset: { plan: enabled, options: false },
  });
  expect.soft(session.settings.codingPromptBehaviorV1, 'readable requester switches').toEqual(snapshot.settings.codingPromptBehaviorV1);
  expect.soft(encryptedSession?.settings.codingPromptBehaviorV1, 'encrypted guest launch switches').toEqual(snapshot.settings.codingPromptBehaviorV1);
  expect.soft(encryptedRun.codingPromptBehaviorV1, 'encrypted guest switches').toEqual(snapshot.settings.codingPromptBehaviorV1);
});
