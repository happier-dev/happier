import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createProviderLaunchResourceScope } from '@/providers/lifecycle/resourceScope';
import { createProviderRedactionLease, PROVIDER_REDACTION_REPLACEMENT } from '@/providers/spawn/redaction';
import { prepareDaemonProviderLaunch } from './prepareDaemonProviderLaunch';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { readProfilesFromAccountSettings } from '@/settings/profiles/readProfilesFromAccountSettings';
import { AIBackendProfileSchema } from '@happier-dev/protocol';
import { ProfileRecordV1Schema } from '@happier-dev/protocol/profiles/profileRecordSchemaV1';
import { resolveRoleSelectionV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { projectAdmittedSpawnProfileValues, resolveSpawnLaunchProfileDefaults } from './resolveSpawnLaunchProfileDefaults';

describe('selected Profile environment at daemon launch', () => {
  const reservedName = 'ANTHROPIC_VERTEX_BASE_URL';
  const endpoint = { name: reservedName, value: 'https://gateway.example.invalid' };
  const common = { id: 'selected-profile', name: 'Selected Profile', createdAt: 1, updatedAt: 1 };
  const legacy = AIBackendProfileSchema.parse({ ...common, environmentVariables: [endpoint] });
  const slim = { ...common, v: SESSION_PRESET_BODY_VERSION, extraEnvironmentVariables: [] };
  const cases = [
    { name: 'a legacy value', stored: legacy, allowed: true },
    { name: 'a V2 value', stored: { ...slim, extraEnvironmentVariables: [endpoint] }, allowed: false },
    // A saved secret may use an Agent's own name; a picked account or Provider replaces it (resolveSpawnChildEnvironment).
    { name: 'a V2 secret requirement', stored: { ...slim, envVarRequirements: [
      { name: reservedName, kind: 'secret', required: false },
    ] }, allowed: true },
    { name: 'a V2 value beside a secret requirement of that name', stored: { ...slim, extraEnvironmentVariables: [endpoint],
      envVarRequirements: [{ name: reservedName, kind: 'secret', required: false }] }, allowed: false },
    { name: 'a V2 config requirement', stored: { ...slim, envVarRequirements: [
      { name: reservedName, kind: 'config', required: false },
    ] }, allowed: false },
  ];
  const backendTarget = { kind: 'backend', sourceKind: 'built_in', backendId: 'claude' } as const;
  let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
  beforeAll(async () => {
    runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: ['happier.agent.claude'] } });
    await runtime.registry.activateContributionsOnDemand([{ pluginId: 'happier.agent.claude', family: 'agents', localId: 'claude' }]);
  });
  afterAll(async () => { await runtime?.dispose(); });

  describe.each(['Start', 'Resume', 'scoped Start'] as const)('%s', mode => {
    it.each(cases)('uses the Profile format for $name', async ({ stored, allowed }) => {
      const rawSettings = { profiles: [stored] };
      const profilesSnapshot = readProfilesFromAccountSettings(rawSettings);
      const selected = profilesSnapshot.visibleProfiles.find(profile => profile.id === common.id);
      if (!selected) throw new Error('Expected the saved Profile to parse');
      const options = { directory: runtime.happyHomeDir, profileId: selected.id, backendTarget,
        ...(mode === 'Resume' ? { existingSessionId: 'retained-session' } : {}) };
      const projected = mode === 'Resume'
        ? await resolveSpawnLaunchProfileDefaults({ options, effectiveBackendTarget: backendTarget, rawSettings, profilesSnapshot })
        : projectAdmittedSpawnProfileValues(options, undefined, mode === 'scoped Start' ? undefined : profilesSnapshot,
          mode === 'scoped Start' ? selected : undefined);
      if (!projected.ok || !projected.environment || !projected.admittedEnvironment) {
        throw new Error('Expected an admitted Profile environment');
      }
      const launchResourceScope = createProviderLaunchResourceScope();
      try {
        const result = await prepareDaemonProviderLaunch({
          options: projected.options, effectiveBackendTarget: backendTarget, catalogAgentId: 'claude',
          profileEnvironmentVariables: projected.environment, admittedPresetEnvironment: projected.admittedEnvironment,
          processEnv: {}, daemonSpawnHooks: null, persistedProviderBinding: null,
          normalizedExistingSessionId: options.existingSessionId ?? '',
          pluginRuntimeLease: { currentRegistry: runtime.registry, projectRefusals: undefined,
            acquire: async () => runtime.lease, release: async () => {} },
          launchResourceScope,
        });
        if (allowed) {
          expect(result).toMatchObject({ ok: true, attempt: null });
        } else {
          expect(result).toMatchObject({ ok: false, result: {
            type: 'error', errorCode: 'INVALID_ENVIRONMENT_VARIABLES',
            errorMessage: expect.stringContaining(reservedName),
          } });
        }
      } finally {
        await launchResourceScope.release();
      }
    });
  });
});

const baseOptions: SpawnSessionOptions = {
  directory: '/repo',
  existingSessionId: 'session',
  profileId: 'team-focused',
  backendTarget: { kind: 'backend', sourceKind: 'built_in', backendId: 'codex' },
};

const profile = {
  v: 2 as const,
  id: 'team-focused',
  name: 'Focused',
  extraEnvironmentVariables: [{ name: 'TEAM_FLAG', value: 'profile' }],
  defaultPermissionModeByTargetKey: { 'agent:happier.agent.codex/codex': 'acceptEdits' as const },
  defaultPersistenceModeByTargetKey: { 'agent:happier.agent.codex/codex': 'direct' as const },
  compatibilityByTargetKey: { 'agent:happier.agent.codex/codex': true },
  preferredAgentTargetKey: 'agent:happier.agent.codex/codex',
  preferredModelSelection: {
    v: 1 as const,
    updatedAt: 17,
    ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'gpt-profile' },
  },
  createdAt: 10,
  updatedAt: 20,
};

describe('resolveSpawnLaunchProfileDefaults', () => {
  it('restores retained legacy profile environment on resume through the admitted profile snapshot', async () => {
    const legacy = AIBackendProfileSchema.parse({ id: 'custom-profile', name: 'Custom provider',
      environmentVariables: [{ name: 'CUSTOM_ENDPOINT', value: '  private endpoint  ', isSecret: true }],
      envVarRequirements: [{ name: 'TOKEN', kind: 'secret', required: true }], createdAt: 0, updatedAt: 0 });
    const rawSettings = { profiles: [legacy], secretBindingsByProfileId: { [legacy.id]: { TOKEN: 'retained-secret-reference' } } };
    const result = await resolveSpawnLaunchProfileDefaults({
      options: { ...baseOptions, existingSessionId: 'session', profileId: legacy.id },
      effectiveBackendTarget: baseOptions.backendTarget!, rawSettings,
      profilesSnapshot: readProfilesFromAccountSettings(rawSettings),
    });
    expect(result).toMatchObject({ ok: true, environment: { CUSTOM_ENDPOINT: '  private endpoint  ' },
      admittedPreset: { requirements: [{ name: 'TOKEN', required: true }], bindings: { TOKEN: { ref: 'retained-secret-reference' } } },
      admittedEnvironment: { literalSecretValues: ['  private endpoint  '] },
    });
    if (!result.ok) throw new Error('Expected the retained launch environment');
    expect(result.options).not.toHaveProperty('environmentVariables');
  });

  it.each([
    { name: 'a new session', environmentVariables: undefined, expectedEndpoint: 'https://provider.example' },
    { name: 'a new session with an explicit override', environmentVariables: { CUSTOM_ENDPOINT: 'https://override.example' }, expectedEndpoint: 'https://override.example' },
  ])('projects the admitted legacy environment for $name', ({ environmentVariables, expectedEndpoint }) => {
    const legacy = AIBackendProfileSchema.parse({
      id: 'custom-profile', name: 'Custom provider',
      environmentVariables: [{ name: 'CUSTOM_ENDPOINT', value: 'https://provider.example' }],
      createdAt: 0, updatedAt: 0,
    });
    const { existingSessionId: _sessionId, ...freshOptions } = baseOptions;
    const options = { ...freshOptions, profileId: legacy.id, environmentVariables };
    const admittedPreset = { requirements: [{ name: 'TOKEN', required: true }], bindings: { TOKEN: { ref: 'retained-secret-reference' } } };
    expect(projectAdmittedSpawnProfileValues(options, admittedPreset, readProfilesFromAccountSettings({ profiles: [legacy] })))
      .toMatchObject({ ok: true, options, environment: { CUSTOM_ENDPOINT: expectedEndpoint }, admittedPreset });
  });

  it('applies byte-exact current Preset values without reopening its admitted choices', () => {
    const rawSettings = { profiles: [{
      ...profile,
      compatibilityByTargetKey: { [profile.preferredAgentTargetKey]: false },
      extraEnvironmentVariables: [
        { name: 'PADDED', value: '  private value  ', isSecret: true },
        { name: 'EMPTY', value: '' },
        { name: 'EXPLICIT', value: 'preset' },
      ],
    }] };
    const options: SpawnSessionOptions = {
      ...baseOptions, permissionMode: 'read-only', environmentVariables: { EXPLICIT: 'caller' },
    };
    const result = projectAdmittedSpawnProfileValues(options, { requirements: [], bindings: {} },
      readProfilesFromAccountSettings(rawSettings));
    expect(result).toMatchObject({
      ok: true, options, environment: { PADDED: '  private value  ', EMPTY: '', EXPLICIT: 'caller' },
      admittedEnvironment: { literalSecretValues: ['  private value  '] },
    });
    if (!result.ok) throw new Error('Expected the admitted launch environment');
    expect(result.options.environmentVariables).toEqual({ EXPLICIT: 'caller' });
    expect(result.options).not.toHaveProperty('modelSelection');
    expect(result.options).not.toHaveProperty('transcriptStorage');
  });

  it('starts a Preset with a saved-secret placeholder and still redacts literal secrets', () => {
    const { existingSessionId: _sessionId, ...options } = baseOptions;
    const requirements = [{ name: 'SAVED_TOKEN', required: true }];
    const admittedPreset = { requirements, bindings: { SAVED_TOKEN: { ref: 'saved-token' } } };
    const profiles = readProfilesFromAccountSettings({ profiles: [{
      ...profile,
      extraEnvironmentVariables: [
        { name: 'SAVED_TOKEN', value: '', isSecret: true },
        { name: 'LITERAL_TOKEN', value: '  literal-test-value  ', isSecret: true },
      ],
      envVarRequirements: requirements.map(requirement => ({ ...requirement, kind: 'secret' })),
    }] });
    const result = projectAdmittedSpawnProfileValues(options, admittedPreset, profiles);
    expect(result).toMatchObject({
      ok: true, admittedPreset, environment: { SAVED_TOKEN: '', LITERAL_TOKEN: '  literal-test-value  ' },
    });
    if (!result.ok || !result.admittedEnvironment) throw new Error('Expected the admitted Preset environment');
    const { literalSecretValues } = result.admittedEnvironment;
    expect(() => {
      const redaction = createProviderRedactionLease({ values: literalSecretValues });
      try {
        expect(redaction.redact('value=  literal-test-value  ')).toBe(`value=${PROVIDER_REDACTION_REPLACEMENT}`);
      } finally {
        redaction.close();
      }
    }).not.toThrow();
  });

  it('allows an unspecified native target and applies its profile environment', async () => {
    const result = await resolveSpawnLaunchProfileDefaults({ options: baseOptions,
      effectiveBackendTarget: { kind: 'backend', sourceKind: 'built_in', backendId: 'claude' }, rawSettings: { profiles: [profile] } });
    expect(result).toMatchObject({ ok: true, environment: { TEAM_FLAG: 'profile' } });
  });
  it('fills absent spawn fields from the canonical V2 profile', async () => {
    const result = await resolveSpawnLaunchProfileDefaults({
      options: baseOptions,
      effectiveBackendTarget: baseOptions.backendTarget!,
      rawSettings: { profiles: [profile] },
    });
    expect(result).toMatchObject({
      ok: true,
      environment: { TEAM_FLAG: 'profile' },
      options: {
        ...baseOptions,
        permissionMode: 'safe-yolo',
        permissionModeUpdatedAt: 20,
        modelSelection: profile.preferredModelSelection,
      },
    });
    // Where an existing Session keeps its messages was decided when it started, not by its Preset today.
    expect(result.ok && result.options.transcriptStorage).toBeUndefined();
  });

  it('restores the selected Role of a released Session and refuses a background Role', async () => {
    const readRole = async (roleId: string) => resolveRoleSelectionV1({ roleId });
    const admitted = await resolveSpawnLaunchProfileDefaults({
      options: { ...baseOptions, profileId: 'builtin:work' }, rawSettings: {}, readRole,
    });
    expect(admitted).toMatchObject({ ok: true, retainedRole: { roleId: 'assistant' } });
    const refused = await resolveSpawnLaunchProfileDefaults({
      options: baseOptions, readRole,
      rawSettings: { profiles: [{ ...profile, v: SESSION_PRESET_BODY_VERSION, startsAs: { kind: 'role', roleId: 'reviewer' } }] },
    });
    expect(refused).toMatchObject({ ok: false, result: { errorDetail: { code: 'role_runs_as_mismatch' } } });
  });

  it('fills only omitted capability choices when cold restore opens the released Preset', async () => {
    const presetSkills = { v: 1 as const, forceIncludeSkillIds: ['manual', 'shared'], forceExcludeSkillIds: [], excludeNativeSkillNames: [] };
    const result = await resolveSpawnLaunchProfileDefaults({
      options: { ...baseOptions, capabilitySelection: { skills: {
        ...presetSkills, forceIncludeSkillIds: [], forceExcludeSkillIds: ['shared'],
      } } }, effectiveBackendTarget: baseOptions.backendTarget!,
      rawSettings: { profiles: [{ ...profile, v: SESSION_PRESET_BODY_VERSION, capabilitySelection: { skills: presetSkills } }] },
    });
    expect(result).toMatchObject({ ok: true, options: { capabilitySelection: { skills: {
      forceIncludeSkillIds: ['manual'], forceExcludeSkillIds: ['shared'],
    } } } });
  });

  it('uses other Profile defaults while the Team binding owns model selection', async () => {
    const teamCredentialBindings: SpawnSessionOptions['teamCredentialBindings'] = [{
      v: 1, slot: { kind: 'provider_model' }, resourceId: 'team-provider', teamId: 'team', expectedResourceRevision: 1,
      deliveryMode: 'brokered', providerModelSelection: { agentTargetKey: profile.preferredAgentTargetKey, modelId: 'team-model' },
    }];
    const result = await resolveSpawnLaunchProfileDefaults({
      options: { ...baseOptions, teamCredentialBindings },
      effectiveBackendTarget: baseOptions.backendTarget!, rawSettings: { profiles: [profile] },
    });
    expect(result).toMatchObject({ ok: true, options: { teamCredentialBindings, permissionMode: 'safe-yolo' } });
    expect(result).not.toHaveProperty('options.modelSelection');
  });

  it('preserves every explicit sparse spawn override', async () => {
    const explicit: SpawnSessionOptions = {
      ...baseOptions,
      environmentVariables: { TEAM_FLAG: 'caller-substituted', LOCAL: '1' },
      permissionMode: 'read-only',
      permissionModeUpdatedAt: 99,
      transcriptStorage: 'persisted',
      modelSelection: {
        v: 1,
        updatedAt: 100,
        ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'gpt-explicit' },
      },
    };
    expect(await resolveSpawnLaunchProfileDefaults({
      options: explicit,
      effectiveBackendTarget: explicit.backendTarget!,
      rawSettings: { profiles: [profile] },
    })).toMatchObject({
      ok: true,
      options: explicit,
      environment: { TEAM_FLAG: 'caller-substituted', LOCAL: '1' },
    });
  });

  it.each([
    ['absent', []],
    ['duplicated', [profile, profile]],
    ['opaque future-version', [{ v: 99, id: profile.id, payload: { preserve: true } }]],
    ['malformed', [{ ...profile, compatibilityByTargetKey: 'invalid' }]],
    ['incompatible', [{ ...profile, compatibilityByTargetKey: { 'agent:happier.agent.codex/codex': false } }]],
  ] as const)('fails closed for an %s V2 profile', async (_reason, profiles) => {
      expect(await resolveSpawnLaunchProfileDefaults({
        options: baseOptions,
        effectiveBackendTarget: baseOptions.backendTarget!,
        rawSettings: { profiles },
      })).toMatchObject({ ok: false });
  });

  it('refuses an approved start whose Profile environment changed while the request waited, and runs an unchanged one', () => {
    const launchAt = (revision: number, value: string) => {
      const profiles = readProfilesFromAccountSettings({}, undefined, { lastUsedProfile: null }, {
        status: 'ready', source: 'destination', authority: 'active', controlRevision: 1,
        control: { revision: 1, record: { v: 1, phase: 'active', sourceSettingsVersion: 1, migratedLogicalRevision: 1, inventory: [] } },
        records: [{ revision, record: ProfileRecordV1Schema.parse({ v: 1, id: profile.id, enabled: true,
          secretBindings: {}, definition: { kind: 'inline',
            profile: { ...profile, v: SESSION_PRESET_BODY_VERSION, extraEnvironmentVariables: [{ name: 'TEAM_FLAG', value }] } } }) }],
        diagnostics: [], referenceGuardRevision: 1,
      });
      return projectAdmittedSpawnProfileValues({ ...baseOptions, existingSessionId: undefined,
        profileRevision: { record: 4 } }, { requirements: [], bindings: {} }, profiles);
    };
    expect(launchAt(4, 'approved')).toMatchObject({ ok: true, environment: { TEAM_FLAG: 'approved' } });
    expect(launchAt(5, 'edited')).toMatchObject({ ok: false, result: { type: 'error', errorCode: 'INVALID_REQUEST',
      errorDetail: { kind: 'launch_error', profileRefusal: { profileId: profile.id, reason: 'profile_changed' } } } });
  });

  it('refuses a retained Profile missing from the Account and built-ins', async () => {
    expect(await resolveSpawnLaunchProfileDefaults({
      options: { ...baseOptions, profileId: 'missing-private-preset' },
      effectiveBackendTarget: baseOptions.backendTarget!,
      rawSettings: {},
    })).toMatchObject({ ok: false, result: { errorDetail: { code: 'profile_launch_unavailable' } } });
  });
});
