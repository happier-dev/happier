import { describe, expect, it } from 'vitest';
import { accountSettingsParse } from '../../account/settings/accountSettings.js';
import { readBuiltInSettingDeclarationV1, parseBuiltInAccountSettingValueV1, buildBuiltInAccountSettingMutationV1 } from './settingsDeclarations.js';
import { readPortableAccountSettingBindingV1 } from './accountSettingBindings.js';
import { buildQualifiedConnectedAccountLocalSubjectId } from '../../connect/qualifiedConnectedAccountPersistence.js';

describe('declared Agent Account preference owners', () => {
  it.each([
    ['permissions.agentStorage', 'newSessionDefaultPersistenceModeByTargetKeyV1', 'direct'],
    ['agents.defaultPermission', 'sessionDefaultPermissionModeByTargetKey', 'default'],
    ['agents.enabled', 'backendEnabledByTargetKey', false],
    ['agents.executableSource', 'backendCliSourcePreferenceByTargetKey', 'managed-first'],
  ] as const)('admits a keyed %s intent and preserves other targets on rebase', (anchor, key, value) => {
    const declaration = readBuiltInSettingDeclarationV1(anchor);
    expect(declaration).not.toBeNull();
    const intent = { agentTargetKey: 'agent:happier.agent.codex/codex', value };
    expect(parseBuiltInAccountSettingValueV1(declaration!, intent).success).toBe(true);
    const current = accountSettingsParse({ [key]: { 'agent:happier.agent.claude/claude': value } });
    const patch = buildBuiltInAccountSettingMutationV1(declaration!, current, intent);
    expect(patch).toMatchObject({ [key]: { 'agent:happier.agent.claude/claude': value, 'agent:happier.agent.codex/codex': value } });
    expect(parseBuiltInAccountSettingValueV1(declaration!, { ...intent, extra: true }).success).toBe(false);
    expect(parseBuiltInAccountSettingValueV1(declaration!, { ...intent, agentTargetKey: 'bogus' }).success).toBe(false);
  });
  it('writes one service\'s Read account usage switch under its qualified key and drops the released alias', () => {
    const declaration = readBuiltInSettingDeclarationV1('agents.accountStatus');
    expect(declaration).not.toBeNull();
    const intent = { serviceKey: 'happier.agent.codex/openai-codex', value: false };
    expect(parseBuiltInAccountSettingValueV1(declaration!, intent).success).toBe(true);
    expect(parseBuiltInAccountSettingValueV1(declaration!, { ...intent, serviceKey: 'bogus' }).success).toBe(false);
    const current = accountSettingsParse({ connectedServicesAccountUsageReadsByServiceIdV1: { 'openai-codex': true, 'happier.agent.claude/claude-subscription': false } });
    expect(buildBuiltInAccountSettingMutationV1(declaration!, current, intent)?.connectedServicesAccountUsageReadsByServiceIdV1).toEqual({
      'happier.agent.claude/claude-subscription': false, 'happier.agent.codex/openai-codex': false,
    });
    expect(accountSettingsParse({}).connectedServicesAccountUsageReadsByServiceIdV1).toEqual({});
  });
  it('updates and resets a configured quota account without changing sibling and service preferences', () => {
    const declaration = readBuiltInSettingDeclarationV1('agents.accountStatus')!;
    const service = { pluginId: 'happier.source.http-quota', localId: 'http-quota' };
    const serviceKey = 'happier.source.http-quota/http-quota';
    const first = buildQualifiedConnectedAccountLocalSubjectId({ service, accountId: 'first' });
    const sibling = buildQualifiedConnectedAccountLocalSubjectId({ service, accountId: 'sibling' });
    const current = accountSettingsParse({ connectedServicesAccountUsageReadsByServiceIdV1: { [sibling]: false, [serviceKey]: true } });
    const intent = { serviceKey: first, value: true };
    expect(parseBuiltInAccountSettingValueV1(declaration, intent).success).toBe(true);
    const patch = buildBuiltInAccountSettingMutationV1(declaration, current, intent);
    expect(patch?.connectedServicesAccountUsageReadsByServiceIdV1).toEqual({ [first]: true, [sibling]: false, [serviceKey]: true });
    expect(buildBuiltInAccountSettingMutationV1(declaration, { ...current, ...patch }, { ...intent, value: null })
      ?.connectedServicesAccountUsageReadsByServiceIdV1).toEqual({ [sibling]: false, [serviceKey]: true });
  });
  it('per-Agent sharing requires real consent, rechecks it on rebase, and preserves defaults and other Agents', async () => {
    const declaration = readBuiltInSettingDeclarationV1('connectedServicesAgentSignIn.sharingPerAgent')!;
    const binding = readPortableAccountSettingBindingV1(declaration);
    expect(binding && 'prepare' in binding).toBe(true);
    if (!binding || !('prepare' in binding)) return;
    const settings = accountSettingsParse({ connectedServicesProviderStateSharingSettingsV1: { v: 1,
      defaults: { configMode: 'isolated', stateMode: 'isolated' }, byAgentId: {}, acknowledgedRisksByAgentId: {} } });
    const input = { agentId: 'codex', stateMode: 'shared' };
    expect(await binding.prepare(settings, input, { readProviderStateSharingRiskAgentIds: () => ['codex'] }))
      .toEqual({ status: 'confirmation_required', agentIds: ['codex'] });
    const prepared = await binding.prepare(settings, input, { readProviderStateSharingRiskAgentIds: () => ['codex'],
      confirmProviderStateSharingRiskAgents: async () => true });
    expect(prepared.status).toBe('prepared');
    if (prepared.status !== 'prepared') return;
    const newer = { ...settings, connectedServicesProviderStateSharingSettingsV1: {
      ...settings.connectedServicesProviderStateSharingSettingsV1, byAgentId: { claude: { configMode: 'copied' as const } } } };
    expect(prepared.mutate(newer)).toMatchObject({ connectedServicesProviderStateSharingSettingsV1: {
      defaults: settings.connectedServicesProviderStateSharingSettingsV1.defaults,
      byAgentId: { claude: { configMode: 'copied' }, codex: { stateMode: 'shared' } },
      acknowledgedRisksByAgentId: { codex: { sharedStatePrivacy: true } },
    } });
  });
});
