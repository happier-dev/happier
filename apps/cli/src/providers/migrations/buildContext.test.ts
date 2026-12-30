import { describe, expect, it } from 'vitest';

import { DEFAULT_PROVIDER_SETTINGS_V1, ProviderSettingsV1Schema } from '@happier-dev/protocol/providers/settings/v1';
import { ProviderContributionV1Schema } from '@happier-dev/protocol/providers/contributions';
import { migrateLegacyAiLaunchProfilesV1 } from '@happier-dev/protocol/providers/migrations/legacyProfilesV1';

import { getHistoricalBuiltInAiLaunchProfileV1 } from '@happier-dev/protocol/profiles/historicalCompatibilityV1';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';

import { buildLegacyProfileMigrationContext as buildContext } from './buildContext';
import { MINIMAX_CN_PROVIDER_CONTRIBUTION, MINIMAX_PROVIDER_CONTRIBUTION } from '../../../../../packages/plugins/minimax/src/provider/contribution';

import { OPENAI_PROVIDER_CONTRIBUTION } from '../../../../../packages/plugins/openai-models/src/provider/contribution';

const contribution = ProviderContributionV1Schema.parse({
  v: 1,
  id: 'deepseek',
  name: 'DeepSeek',
  kind: 'frontier',
  endpointTemplates: [{
    id: 'anthropic', protocol: 'anthropic', baseUrl: 'https://api.deepseek.com/anthropic',
    capabilities: { streaming: 'supported', toolRoundTrips: 'supported', statefulResponses: 'unknown', reasoningControls: 'unknown' },
  }],
  credential: {
    kind: 'apiKey', slotId: 'apiKey', required: true,
    transports: [{
      id: 'key', protocols: ['anthropic'], uses: ['runtime'],
      destination: { kind: 'httpHeader', name: 'x-api-key', format: 'raw' },
    }],
  },
  catalog: { source: 'static', manualModelPolicy: 'allowed', staticModels: [{ id: 'deepseek-v4-flash', name: 'V4 Flash' }] },
  legacyProfileMigrations: [{
    sourceProfileId: 'deepseek',
    descriptorRevision: 2,
    implicitModelAliasReplacements: [
      { legacyModelId: 'deepseek-chat', replacementModelId: 'deepseek-v4-flash' },
      { legacyModelId: 'deepseek-reasoner', replacementModelId: 'deepseek-v4-flash' },
    ],
    credentialBinding: { legacyEnvVarName: 'DEEPSEEK_AUTH_TOKEN', credentialSlotId: 'apiKey' },
    primaryModel: {
      agentTargetKey: 'agent:claude', legacyEnvVarName: 'ANTHROPIC_MODEL',
      legacyProcessEnvAlias: 'DEEPSEEK_MODEL', defaultModelId: 'deepseek-v4-flash',
    },
    migratedEnvironmentVariables: [
      { name: 'ANTHROPIC_BASE_URL', value: '${DEEPSEEK_BASE_URL:-https://api.deepseek.com/anthropic}' },
      { name: 'ANTHROPIC_AUTH_TOKEN', value: '${DEEPSEEK_AUTH_TOKEN}' },
      { name: 'ANTHROPIC_MODEL', value: '${DEEPSEEK_MODEL:-deepseek-v4-flash}' },
    ],
    retainedEnvironmentVariables: [
      { name: 'API_TIMEOUT_MS', value: '${DEEPSEEK_API_TIMEOUT_MS:-600000}' },
      { name: 'ANTHROPIC_SMALL_FAST_MODEL', value: '${DEEPSEEK_SMALL_FAST_MODEL:-deepseek-v4-flash}' },
    ],
  }],
});

const registry = new Map([['happier.provider.deepseek/deepseek', { definition: contribution }]]);

function buildLegacyProfileMigrationContext(input: Parameters<typeof buildContext>[0]) {
  return buildContext({ processEnv: {}, ...input });
}

describe('buildLegacyProfileMigrationContext', () => {
  it('keeps stock OpenAI available with the inherited key until there is a saved binding', () => {
    const rawSettings = { favoriteProfiles: ['openai'] };
    const input = { providerSettings: DEFAULT_PROVIDER_SETTINGS_V1,
      authoringMemory: { lastUsedProfile: null }, processEnv: { OPENAI_API_KEY: 'machine-fixture' },
      providersByContributionKey: new Map([['happier.provider.openai/openai', {
        definition: ProviderContributionV1Schema.parse(OPENAI_PROVIDER_CONTRIBUTION),
      }]]), allocatedConnectionIdsBySourceProfileId: { openai: 'pc-openai' }, migratedAt: 20,
    };
    expect(buildLegacyProfileMigrationContext({ ...input, rawSettings }).candidates).toEqual([]);
    expect(buildLegacyProfileMigrationContext({ ...input, rawSettings: { ...rawSettings,
      secretBindingsByProfileId: { openai: { OPENAI_API_KEY: 'saved-openai' } },
    } }).candidates).toMatchObject([{ kind: 'connection', sourceProfileId: 'openai' }]);
  });
  it('retains versioned source rows instead of reinterpreting them as legacy profiles', () => {
    const context = buildLegacyProfileMigrationContext({ providerSettings: DEFAULT_PROVIDER_SETTINGS_V1,
      rawSettings: { favoriteProfiles: ['deepseek'], profiles: [{ v: 99, id: 'deepseek', name: 'Future DeepSeek',
        environmentVariables: contribution.legacyProfileMigrations![0]!.migratedEnvironmentVariables,
        envVarRequirements: [{ name: 'DEEPSEEK_AUTH_TOKEN', kind: 'secret', required: true }],
        createdAt: 1, updatedAt: 1,
      }] },
      authoringMemory: { lastUsedProfile: null }, providersByContributionKey: registry,
      allocatedConnectionIdsBySourceProfileId: { deepseek: 'pc-deepseek' }, migratedAt: 20,
    });
    expect(context.candidates).toEqual([]);
    expect(context.pendingCustomProfileIds).toEqual([]);
  });
  it('uses the opened Provider catalog completion rather than a raw Settings carrier', () => {
    const providerSettings = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1,
      migration: { v: 1, migratedAt: 1, completedSources: [{ sourceProfileId: 'deepseek', kind: 'connection',
        connectionId: 'pc-catalog-winner' }], pendingCustomProfileIds: [], pendingConflicts: [] },
    });
    const context = buildLegacyProfileMigrationContext({ providerSettings,
      rawSettings: { favoriteProfiles: ['deepseek'], secretBindingsByProfileId: { deepseek: { DEEPSEEK_AUTH_TOKEN: 'existing-key' } } },
      authoringMemory: { lastUsedProfile: null }, providersByContributionKey: registry,
      allocatedConnectionIdsBySourceProfileId: { deepseek: 'pc-must-not-replace' }, migratedAt: 20,
    });
    expect(context.candidates[0]).toMatchObject({ kind: 'connection', connection: { id: 'pc-catalog-winner' } });
  });
  it('uses canonical authoring memory rather than a retired raw last-used profile', () => {
    const context = buildLegacyProfileMigrationContext({
      providerSettings: DEFAULT_PROVIDER_SETTINGS_V1,
      rawSettings: { lastUsedProfile: 'deepseek' },
      authoringMemory: { lastUsedProfile: 'codex' },
      providersByContributionKey: registry,
      allocatedConnectionIdsBySourceProfileId: { deepseek: 'pc-deepseek' },
      migratedAt: 20,
    });
    expect(context.candidates).toEqual([{ kind: 'default_environment', sourceProfileId: 'codex' }]);
  });

  it.each([
    ['deepseek', 'agent:claude', 'agent:happier.agent.claude/claude'],
    ['zai', 'agent:claude', 'agent:happier.agent.claude/claude'],
    ['openai', 'agent:codex', 'agent:happier.agent.codex/codex'],
  ])('projects the bundled %s legacy target into the current Provider target identity', (
    sourceProfileId,
    legacyAgentTargetKey,
    expectedAgentTargetKey,
  ) => {
    const definition = ProviderContributionV1Schema.parse({
      ...contribution,
      id: sourceProfileId,
      legacyProfileMigrations: [{
        ...contribution.legacyProfileMigrations![0]!,
        sourceProfileId,
        retainedEnvironmentVariables: [],
        primaryModel: {
          ...contribution.legacyProfileMigrations![0]!.primaryModel!,
          agentTargetKey: legacyAgentTargetKey,
        },
      }],
    });
    const context = buildLegacyProfileMigrationContext({ providerSettings: DEFAULT_PROVIDER_SETTINGS_V1, authoringMemory: { lastUsedProfile: null },
      rawSettings: { favoriteProfiles: [sourceProfileId],
        secretBindingsByProfileId: { [sourceProfileId]: { DEEPSEEK_AUTH_TOKEN: 'fixture-saved-key' } } },
      providersByContributionKey: new Map([[
        `happier.provider.${sourceProfileId}/${sourceProfileId}`,
        { definition },
      ]]),
      allocatedConnectionIdsBySourceProfileId: { [sourceProfileId]: `pc-${sourceProfileId}` },
      migratedAt: 20,
    });

    expect(context.candidates[0]).toMatchObject({
      kind: 'connection',
      sourceProfileId,
      selectedModel: { agentTargetKey: expectedAgentTargetKey },
    });
  });

  it('applies contribution-owned implicit alias replacements instead of requiring a pre-rewritten default', () => {
    const legacyDefaultContribution = ProviderContributionV1Schema.parse({
      ...contribution,
      legacyProfileMigrations: contribution.legacyProfileMigrations?.map((descriptor) => ({
        ...descriptor,
        primaryModel: descriptor.primaryModel
          ? { ...descriptor.primaryModel, defaultModelId: 'deepseek-reasoner' }
          : undefined,
      })),
    });
    const context = buildLegacyProfileMigrationContext({ providerSettings: DEFAULT_PROVIDER_SETTINGS_V1, authoringMemory: { lastUsedProfile: null },
      rawSettings: { favoriteProfiles: ['deepseek'], secretBindingsByProfileId: { deepseek: { DEEPSEEK_AUTH_TOKEN: 'fixture-saved-key' } } },
      providersByContributionKey: new Map([[
        'happier.provider.deepseek/deepseek',
        { definition: legacyDefaultContribution },
      ]]),
      allocatedConnectionIdsBySourceProfileId: { deepseek: 'pc-deepseek' },
      migratedAt: 20,
    });
    expect(context.candidates[0]).toMatchObject({
      selectedModelOrigin: 'implicit_default',
      selectedModel: { modelId: 'deepseek-v4-flash' },
    });
  });

  it('requires positive evidence, preserves the exact secret id, and derives plugin-owned model facts', () => {
    const none = buildLegacyProfileMigrationContext({ providerSettings: DEFAULT_PROVIDER_SETTINGS_V1, authoringMemory: { lastUsedProfile: null },
      rawSettings: { schemaVersion: 7 }, providersByContributionKey: registry,
      allocatedConnectionIdsBySourceProfileId: { deepseek: 'pc-deepseek' }, migratedAt: 20,
    });
    expect(none.candidates).toEqual([]);

    const unrelatedBinding = buildLegacyProfileMigrationContext({ providerSettings: DEFAULT_PROVIDER_SETTINGS_V1, authoringMemory: { lastUsedProfile: null },
      rawSettings: { secretBindingsByProfileId: { deepseek: { UNRELATED_TOKEN: 'secret-id' } } },
      providersByContributionKey: registry,
      allocatedConnectionIdsBySourceProfileId: { deepseek: 'pc-deepseek' },
      migratedAt: 20,
    });
    expect(unrelatedBinding.candidates).toEqual([]);

    const context = buildLegacyProfileMigrationContext({ providerSettings: DEFAULT_PROVIDER_SETTINGS_V1, authoringMemory: { lastUsedProfile: null },
      rawSettings: {
        schemaVersion: 7,
        favoriteProfiles: ['deepseek', 'company'],
        profiles: [{
          id: 'deepseek', name: 'DeepSeek', retiredProfile: true,
          environmentVariables: [
            ...contribution.legacyProfileMigrations![0]!.migratedEnvironmentVariables.map(variable => ({ ...variable, retiredVariable: true })),
            { name: 'API_TIMEOUT_MS', value: '700000', retiredVariable: true },
          ],
          envVarRequirements: [
            { name: 'DEEPSEEK_AUTH_TOKEN', kind: 'secret', required: true, retiredRequirement: true },
            { name: 'API_TIMEOUT_MS', kind: 'config', required: false, retiredRequirement: true },
          ],
          createdAt: 1, updatedAt: 1,
        }, {
          id: 'company', name: 'Company',
          environmentVariables: [{ name: 'OPENAI_BASE_URL', value: 'https://company.example', retiredVariable: true }],
          envVarRequirements: [{ name: 'COMPANY_API_KEY', kind: 'secret', required: true, retiredRequirement: true }],
          createdAt: 1, updatedAt: 1,
        }],
        secretBindingsByProfileId: { deepseek: { DEEPSEEK_AUTH_TOKEN: 'same-saved-secret-id' } },
      },
      providersByContributionKey: registry,
      allocatedConnectionIdsBySourceProfileId: { deepseek: 'pc-deepseek' },
      processEnv: { DEEPSEEK_MODEL: 'deepseek-custom' },
      migratedAt: 20,
    });
    expect(context.candidates).toHaveLength(1);
    expect(context.candidates[0]).toMatchObject({
      kind: 'connection', sourceProfileId: 'deepseek',
      connection: { id: 'pc-deepseek', source: { contributionKey: 'happier.provider.deepseek/deepseek' } },
      secretBindings: { account: { apiKey: 'same-saved-secret-id' } },
      manualModels: [{ id: 'deepseek-custom' }],
      selectedModel: { agentTargetKey: 'agent:happier.agent.claude/claude', modelId: 'deepseek-custom' },
      sourceRevision: 2,
      selectedModelOrigin: 'explicit_process_environment',
      retainedLaunchProfile: {
        v: SESSION_PRESET_BODY_VERSION,
        extraEnvironmentVariables: expect.arrayContaining([
          { name: 'API_TIMEOUT_MS', value: '700000' },
        ]),
        envVarRequirements: [{ name: 'API_TIMEOUT_MS', kind: 'config', required: false }],
      },
    });
    expect(context.pendingCustomProfileIds).toEqual(['company']);
  });

  it.each([
    { name: 'an unknown Machine', env: undefined },
    { name: 'an alternate Machine endpoint', env: { DEEPSEEK_BASE_URL: 'https://machine-gateway.example.test/anthropic' } },
  ])('keeps the original routing with $name', ({ env }) => {
    const context = buildContext({
      providerSettings: DEFAULT_PROVIDER_SETTINGS_V1,
      authoringMemory: { lastUsedProfile: null },
      rawSettings: { favoriteProfiles: ['deepseek'], secretBindingsByProfileId: { deepseek: { DEEPSEEK_AUTH_TOKEN: 'fixture-saved-key' } } },
      providersByContributionKey: registry,
      allocatedConnectionIdsBySourceProfileId: { deepseek: 'pc-deepseek' },
      migratedAt: 20,
      ...(env ? { processEnv: env } : {}),
    });
    expect(context.candidates).toEqual([]);
  });

  it('migrates deterministic defaults to the verified replacement while preserving explicit retired aliases as stale', () => {
    const rawSettings = { favoriteProfiles: ['deepseek'], secretBindingsByProfileId: { deepseek: { DEEPSEEK_AUTH_TOKEN: 'fixture-saved-key' } } };
    const implicit = buildLegacyProfileMigrationContext({ providerSettings: DEFAULT_PROVIDER_SETTINGS_V1, authoringMemory: { lastUsedProfile: null },
      rawSettings,
      providersByContributionKey: registry,
      allocatedConnectionIdsBySourceProfileId: { deepseek: 'pc-deepseek' },
      migratedAt: 20,
    });
    expect(implicit.candidates[0]).toMatchObject({
      kind: 'connection',
      sourceRevision: 2,
      selectedModelOrigin: 'implicit_default',
      manualModels: [{ id: 'deepseek-v4-flash' }],
      selectedModel: { modelId: 'deepseek-v4-flash' },
    });

    const explicit = buildLegacyProfileMigrationContext({ providerSettings: DEFAULT_PROVIDER_SETTINGS_V1, authoringMemory: { lastUsedProfile: null },
      rawSettings,
      providersByContributionKey: registry,
      allocatedConnectionIdsBySourceProfileId: { deepseek: 'pc-deepseek' },
      processEnv: { DEEPSEEK_MODEL: 'deepseek-reasoner' },
      migratedAt: 20,
    });
    expect(explicit.candidates[0]).toMatchObject({
      kind: 'connection',
      sourceRevision: 2,
      selectedModelOrigin: 'explicit_process_environment',
      selectedModel: { modelId: 'deepseek-reasoner' },
    });
    expect(explicit.candidates[0]).not.toHaveProperty('manualModels');
  });

  it('threads the implicit replacement through completion provenance, favorite, and retained slim-profile defaults', () => {
    const rawSettings = {
      favoriteProfiles: ['deepseek'],
      lastUsedProfile: 'deepseek',
      secretBindingsByProfileId: { deepseek: { DEEPSEEK_AUTH_TOKEN: 'fixture-saved-key' } },
    };
    const context = buildLegacyProfileMigrationContext({ providerSettings: DEFAULT_PROVIDER_SETTINGS_V1, authoringMemory: { lastUsedProfile: null },
      rawSettings,
      providersByContributionKey: registry,
      allocatedConnectionIdsBySourceProfileId: { deepseek: 'pc-deepseek' },
      migratedAt: 20,
    });
    const migrated = migrateLegacyAiLaunchProfilesV1(rawSettings, DEFAULT_PROVIDER_SETTINGS_V1, context, { lastUsedProfile: null });
    expect(migrated.ok).toBe(true);
    if (!migrated.ok) throw new Error('expected migration');
    expect(migrated.outcomes).toMatchObject([{
      sourceProfileId: 'deepseek', sourceRevision: 2,
      modelSelectionOrigin: 'implicit_default',
      modelSelection: { agentTargetKey: 'agent:happier.agent.claude/claude', modelId: 'deepseek-v4-flash' },
    }]);
    expect(migrated.providerSettings.migration).toBeUndefined();
    expect(migrated.settings).toMatchObject({
      favoriteModelSelectionsV1: [{ selection: { ref: { agentTargetKey: 'agent:happier.agent.claude/claude', modelId: 'deepseek-v4-flash' } } }],
      profiles: [{
        id: 'deepseek',
        preferredModelSelection: { ref: { agentTargetKey: 'agent:happier.agent.claude/claude', modelId: 'deepseek-v4-flash' } },
        extraEnvironmentVariables: expect.arrayContaining([
          { name: 'ANTHROPIC_SMALL_FAST_MODEL', value: '${DEEPSEEK_SMALL_FAST_MODEL:-deepseek-v4-flash}' },
        ]),
      }],
    });
  });

  it('repairs already-completed current-Dev Provider outputs without replacing connection or secret identity', () => {
    const rawSettings = {
      favoriteProfiles: ['deepseek'],
      lastUsedProfile: 'deepseek',
      secretBindingsByProfileId: { deepseek: { DEEPSEEK_AUTH_TOKEN: 'same-saved-secret-id' } },
    };
    const legacyContext = buildLegacyProfileMigrationContext({ providerSettings: DEFAULT_PROVIDER_SETTINGS_V1, authoringMemory: { lastUsedProfile: null },
      rawSettings,
      providersByContributionKey: registry,
      allocatedConnectionIdsBySourceProfileId: { deepseek: 'pc-deepseek' },
      migratedAt: 20,
    });
    const legacyWritten = migrateLegacyAiLaunchProfilesV1(rawSettings, DEFAULT_PROVIDER_SETTINGS_V1, {
      ...legacyContext,
      candidates: legacyContext.candidates.map((candidate) => candidate.kind === 'connection'
        ? {
            ...candidate,
            selectedModel: candidate.selectedModel
              ? { ...candidate.selectedModel, agentTargetKey: 'agent:claude' }
              : undefined,
          }
        : candidate),
    }, { lastUsedProfile: null });
    expect(legacyWritten.ok).toBe(true);
    if (!legacyWritten.ok) throw new Error('expected legacy current-Dev output');
    // The current-Dev importer can still open this pre-contraction source provenance.
    const preContractionProviderSettings = ProviderSettingsV1Schema.parse({
      ...legacyWritten.providerSettings,
      migration: { v: 1, migratedAt: 20, completedSources: legacyWritten.outcomes,
        pendingCustomProfileIds: [], pendingConflicts: [] },
    });

    const repairContext = buildLegacyProfileMigrationContext({ providerSettings: preContractionProviderSettings, authoringMemory: { lastUsedProfile: null },
      rawSettings: legacyWritten.settings,
      providersByContributionKey: registry,
      allocatedConnectionIdsBySourceProfileId: { deepseek: 'pc-must-not-replace' },
      migratedAt: 30,
    });
    const repaired = migrateLegacyAiLaunchProfilesV1(legacyWritten.settings, preContractionProviderSettings, repairContext, { lastUsedProfile: null });
    expect(repaired.ok).toBe(true);
    if (!repaired.ok) throw new Error('expected current-Dev repair');
    expect(repaired.changed).toBe(true);
    expect(repaired.providerSettings).toMatchObject({
      connections: [{ id: 'pc-deepseek' }],
      secretBindingsByConnectionId: {
        'pc-deepseek': { account: { apiKey: 'same-saved-secret-id' } },
      },
    });
    expect(repaired.outcomes).toMatchObject([{
      sourceProfileId: 'deepseek', connectionId: 'pc-deepseek',
      modelSelection: { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: 'pc-deepseek' },
    }]);
    expect(repaired.providerSettings.migration).toBeUndefined();
    expect(repaired.settings).toMatchObject({
      favoriteModelSelectionsV1: [{ selection: { ref: {
        agentTargetKey: 'agent:happier.agent.claude/claude',
        providerConnectionId: 'pc-deepseek',
      } } }],
      profiles: [{
        id: 'deepseek',
        preferredModelSelection: { ref: { agentTargetKey: 'agent:happier.agent.claude/claude' } },
      }],
    });
  });

  it('repairs only Provider-owned outputs when the completed source now has an opaque future Profile row', () => {
    const initialSettings = {
      favoriteProfiles: ['deepseek'],
      lastUsedProfile: 'deepseek',
      secretBindingsByProfileId: { deepseek: { DEEPSEEK_AUTH_TOKEN: 'same-saved-secret-id' } },
    };
    const initialContext = buildLegacyProfileMigrationContext({ providerSettings: DEFAULT_PROVIDER_SETTINGS_V1, authoringMemory: { lastUsedProfile: null },
      rawSettings: initialSettings,
      providersByContributionKey: registry,
      allocatedConnectionIdsBySourceProfileId: { deepseek: 'pc-deepseek' },
      migratedAt: 20,
    });
    const legacyWritten = migrateLegacyAiLaunchProfilesV1(initialSettings, DEFAULT_PROVIDER_SETTINGS_V1, {
      ...initialContext,
      candidates: initialContext.candidates.map((candidate) => candidate.kind === 'connection'
        ? {
            ...candidate,
            selectedModel: candidate.selectedModel
              ? { ...candidate.selectedModel, agentTargetKey: 'agent:claude' }
              : undefined,
          }
        : candidate),
    }, { lastUsedProfile: null });
    expect(legacyWritten.ok).toBe(true);
    if (!legacyWritten.ok) throw new Error('expected legacy current-Dev output');
    // An opaque retained Profile is not evidence that its older source disappeared.
    const preContractionProviderSettings = ProviderSettingsV1Schema.parse({
      ...legacyWritten.providerSettings,
      migration: { v: 1, migratedAt: 20, completedSources: legacyWritten.outcomes,
        pendingCustomProfileIds: [], pendingConflicts: [] },
    });

    const opaqueProfile = {
      v: 99,
      id: 'deepseek',
      opaque: { preserve: ['future', 'profile', 'bytes'] },
    };
    const legacySidecars = {
      favoriteProfiles: ['deepseek', 'future-favorite'],
      secretBindingsByProfileId: {
        deepseek: {
          DEEPSEEK_AUTH_TOKEN: 'legacy-sidecar-secret',
          FUTURE_TOKEN: 'future-sidecar-secret',
        },
        'future-profile': { FUTURE_TOKEN: 'unrelated-secret' },
      },
      profileEnabledById: { deepseek: true, 'future-profile': { enabled: 'maybe' } },
      lastUsedProfile: 'deepseek',
    } as const;
    const repairInput = {
      ...legacyWritten.settings,
      ...legacySidecars,
      profiles: [opaqueProfile],
      opaqueTopLevel: { preserve: true },
    };
    const repairContext = buildLegacyProfileMigrationContext({ providerSettings: preContractionProviderSettings, authoringMemory: { lastUsedProfile: null },
      rawSettings: repairInput,
      providersByContributionKey: registry,
      allocatedConnectionIdsBySourceProfileId: { deepseek: 'pc-must-not-replace' },
      migratedAt: 30,
    });
    const repaired = migrateLegacyAiLaunchProfilesV1(repairInput, preContractionProviderSettings, repairContext, { lastUsedProfile: null });
    expect(repaired.ok).toBe(true);
    if (!repaired.ok) throw new Error('expected opaque Profile repair');

    expect(repaired.changed).toBe(true);
    expect(repaired.settings.profiles).toEqual([opaqueProfile]);
    expect(repaired.settings.favoriteProfiles).toEqual(legacySidecars.favoriteProfiles);
    expect(repaired.settings.secretBindingsByProfileId).toEqual(legacySidecars.secretBindingsByProfileId);
    expect(repaired.settings.profileEnabledById).toEqual(legacySidecars.profileEnabledById);
    expect(repaired.settings.lastUsedProfile).toBe(legacySidecars.lastUsedProfile);
    expect(repaired.settings.opaqueTopLevel).toEqual({ preserve: true });
    expect(repaired.providerSettings).toMatchObject({
      connections: [{ id: 'pc-deepseek' }],
      secretBindingsByConnectionId: {
        'pc-deepseek': { account: { apiKey: 'same-saved-secret-id' } },
      },
      migration: { completedSources: [{
        sourceProfileId: 'deepseek',
        connectionId: 'pc-deepseek',
        modelSelection: {
          agentTargetKey: 'agent:happier.agent.claude/claude',
          providerConnectionId: 'pc-deepseek',
        },
      }] },
    });
    expect(repaired.settings).toMatchObject({
      favoriteModelSelectionsV1: [{ selection: { ref: {
        agentTargetKey: 'agent:happier.agent.claude/claude',
        providerConnectionId: 'pc-deepseek',
      } } }],
    });
  });

  it.each([
    [' padded ', 'padded'],
    ['control\u0000id', 'control'],
    ['x'.repeat(257), 'oversized'],
  ])('does not treat a malformed %s SavedSecret id as migration evidence', (savedSecretId) => {
    const context = buildLegacyProfileMigrationContext({ providerSettings: DEFAULT_PROVIDER_SETTINGS_V1, authoringMemory: { lastUsedProfile: null },
      rawSettings: {
        secretBindingsByProfileId: { deepseek: { DEEPSEEK_AUTH_TOKEN: savedSecretId } },
      },
      providersByContributionKey: registry,
      allocatedConnectionIdsBySourceProfileId: { deepseek: 'pc-deepseek' },
      migratedAt: 20,
    });
    expect(context.candidates).toEqual([]);
  });

  it('does not read inherited profile or environment binding properties as evidence', () => {
    const inheritedEnvironmentBinding = Object.create({ DEEPSEEK_AUTH_TOKEN: 'inherited-secret' });
    const inheritedProfileBindings = Object.create({ deepseek: inheritedEnvironmentBinding });
    const context = buildLegacyProfileMigrationContext({ providerSettings: DEFAULT_PROVIDER_SETTINGS_V1, authoringMemory: { lastUsedProfile: null },
      rawSettings: { secretBindingsByProfileId: inheritedProfileBindings },
      providersByContributionKey: registry,
      allocatedConnectionIdsBySourceProfileId: { deepseek: 'pc-deepseek' },
      migratedAt: 20,
    });
    expect(context.candidates).toEqual([]);
  });

  it('records explicit false as terminal skipped intent and recognizes historical placeholders', () => {
    const context = buildLegacyProfileMigrationContext({ providerSettings: DEFAULT_PROVIDER_SETTINGS_V1, authoringMemory: { lastUsedProfile: null },
      rawSettings: {
        schemaVersion: 6,
        profileEnabledById: { deepseek: false },
        favoriteProfiles: ['gemini'],
      },
      providersByContributionKey: registry,
      allocatedConnectionIdsBySourceProfileId: { deepseek: 'pc-deepseek' },
      migratedAt: 20,
    });
    expect(context.candidates).toEqual([
      { kind: 'skipped_disabled', sourceProfileId: 'deepseek' },
      { kind: 'default_environment', sourceProfileId: 'gemini' },
    ]);
  });

  it('does not auto-migrate a deterministic id whose persisted source row is opaque or future-versioned', () => {
    const context = buildLegacyProfileMigrationContext({ providerSettings: DEFAULT_PROVIDER_SETTINGS_V1, authoringMemory: { lastUsedProfile: null },
      rawSettings: {
        profiles: [{ v: 99, id: 'deepseek', payload: { preserve: true } }],
        secretBindingsByProfileId: { deepseek: { DEEPSEEK_AUTH_TOKEN: 'same-saved-secret-id' } },
      },
      providersByContributionKey: registry,
      allocatedConnectionIdsBySourceProfileId: { deepseek: 'pc-deepseek' },
      migratedAt: 20,
    });
    expect(context.candidates).toEqual([]);
    expect(context.pendingCustomProfileIds).toEqual([]);
  });

  it('leaves an edited built-in legacy row untouched unless every environment row has an explicit safe disposition', () => {
    const base = {
      id: 'deepseek', name: 'DeepSeek', createdAt: 1, updatedAt: 1,
      environmentVariables: [
        { name: 'ANTHROPIC_BASE_URL', value: 'https://user-edited.example' },
        { name: 'ANTHROPIC_AUTH_TOKEN', value: '${DEEPSEEK_AUTH_TOKEN}' },
        { name: 'ANTHROPIC_MODEL', value: '${DEEPSEEK_MODEL:-deepseek-reasoner}' },
        { name: 'EXTRA_ROUTING_ENDPOINT', value: 'https://other.example' },
      ],
      envVarRequirements: [{ name: 'DEEPSEEK_AUTH_TOKEN', kind: 'secret', required: true }],
    };
    const context = buildLegacyProfileMigrationContext({ providerSettings: DEFAULT_PROVIDER_SETTINGS_V1, authoringMemory: { lastUsedProfile: null },
      rawSettings: { profiles: [base], lastUsedProfile: 'deepseek' },
      providersByContributionKey: registry,
      allocatedConnectionIdsBySourceProfileId: { deepseek: 'pc-deepseek' },
      migratedAt: 20,
    });
    expect(context.candidates).toEqual([]);
  });

  it('marks routing-like custom profiles pending without inferring a protocol or connection', () => {
    const context = buildLegacyProfileMigrationContext({ providerSettings: DEFAULT_PROVIDER_SETTINGS_V1, authoringMemory: { lastUsedProfile: 'company' },
      rawSettings: {
        profiles: [{
          id: 'company', name: 'Company',
          environmentVariables: [{ name: 'OPENAI_API_URL', value: 'https://company.example/v1' }],
          createdAt: 1, updatedAt: 1,
        }],
        lastUsedProfile: 'company',
      },
      providersByContributionKey: registry,
      allocatedConnectionIdsBySourceProfileId: { deepseek: 'pc-deepseek' },
      migratedAt: 20,
    });
    expect(context.pendingCustomProfileIds).toEqual(['company']);
    expect(context.candidates).toEqual([]);
  });
});

const miniMaxRegions = [
  { id: 'minimax', prefix: 'MINIMAX', contribution: MINIMAX_PROVIDER_CONTRIBUTION },
  { id: 'minimax-cn', prefix: 'MINIMAX_CN', contribution: MINIMAX_CN_PROVIDER_CONTRIBUTION },
] as const;

describe('MiniMax source defaults migration', () => {
  it.each(miniMaxRegions)('moves the released stock $id model once the saved key is available', ({ id, prefix, contribution }) => {
    const source = getHistoricalBuiltInAiLaunchProfileV1(id);
    if (!source) throw new Error(`Missing historical preset ${id}`);
    const context = buildLegacyProfileMigrationContext({
      rawSettings: {
        profiles: [source],
        secretBindingsByProfileId: { [id]: { [`${prefix}_AUTH_TOKEN`]: 'same-minimax-secret' } },
      },
      providerSettings: DEFAULT_PROVIDER_SETTINGS_V1,
      authoringMemory: { lastUsedProfile: null },
      providersByContributionKey: new Map([[`happier.provider.minimax/${id}`, { definition: ProviderContributionV1Schema.parse(contribution) }]]),
      allocatedConnectionIdsBySourceProfileId: { [id]: `pc-${id}` },
      migratedAt: 20,
    });
    expect(context.candidates).toMatchObject([{
      kind: 'connection', sourceProfileId: id,
      selectedModel: { modelId: 'MiniMax-M3.1-Flash' },
      secretBindings: { account: { apiKey: 'same-minimax-secret' } },
    }]);
  });

  it.each(miniMaxRegions)('imports an unpersisted $id built-in as Flash while retaining all catalog choices', ({ id, prefix, contribution }) => {
    const rawSettings = { favoriteProfiles: [id],
      secretBindingsByProfileId: { [id]: { [`${prefix}_AUTH_TOKEN`]: 'same-minimax-secret' } } };
    const context = buildLegacyProfileMigrationContext({ providerSettings: DEFAULT_PROVIDER_SETTINGS_V1,
      rawSettings, authoringMemory: { lastUsedProfile: null },
      providersByContributionKey: new Map([[`happier.provider.minimax/${id}`, { definition: ProviderContributionV1Schema.parse(contribution) }]]),
      allocatedConnectionIdsBySourceProfileId: { [id]: `pc-${id}` }, migratedAt: 20,
    });
    expect(context.candidates[0]).toMatchObject({ kind: 'connection',
      selectedModel: { modelId: 'MiniMax-M3.1-Flash' }, selectedModelOrigin: 'implicit_default',
      secretBindings: { account: { apiKey: 'same-minimax-secret' } },
    });
    const result = migrateLegacyAiLaunchProfilesV1(rawSettings, DEFAULT_PROVIDER_SETTINGS_V1, context, { lastUsedProfile: null });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('expected MiniMax migration');
    expect(result.outcomes).toMatchObject([{ sourceProfileId: id,
      modelSelection: { modelId: 'MiniMax-M3.1-Flash', providerConnectionId: `pc-${id}` } }]);
    expect(result.settings).toMatchObject({
      favoriteModelSelectionsV1: [{ selection: { ref: { modelId: 'MiniMax-M3.1-Flash' } } }],
      profiles: [{ id, extraEnvironmentVariables: expect.arrayContaining([
        { name: 'ANTHROPIC_DEFAULT_HAIKU_MODEL', value: '${' + prefix + '_HAIKU_MODEL:-MiniMax-M3.1-Flash}' },
      ]) }],
    });
    expect(contribution.catalog.staticModels.map(model => model.id)).toEqual([
      'MiniMax-M3.1-Flash', 'MiniMax-M3', 'MiniMax-M2.7',
    ]);
  });

  it.each(miniMaxRegions)('preserves explicit and completed $id model selections', ({ id, prefix, contribution }) => {
    const input = { rawSettings: { favoriteProfiles: [id],
      secretBindingsByProfileId: { [id]: { [`${prefix}_AUTH_TOKEN`]: 'same-minimax-secret' } },
    }, authoringMemory: { lastUsedProfile: null },
      providersByContributionKey: new Map([[`happier.provider.minimax/${id}`, { definition: ProviderContributionV1Schema.parse(contribution) }]]),
      allocatedConnectionIdsBySourceProfileId: { [id]: `pc-${id}` }, migratedAt: 20,
    };
    for (const modelId of ['MiniMax-M2.7', 'MiniMax-M3[1m]']) {
      const explicit = buildLegacyProfileMigrationContext({ ...input,
        providerSettings: DEFAULT_PROVIDER_SETTINGS_V1, processEnv: { [`${prefix}_MODEL`]: modelId } });
      expect(explicit.candidates[0]).toMatchObject({ selectedModel: { modelId }, selectedModelOrigin: 'explicit_process_environment' });
    }
    const providerSettings = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1,
      migration: { v: 1, migratedAt: 1, completedSources: [{ sourceProfileId: id, kind: 'connection',
        connectionId: `pc-existing-${id}`, modelSelectionOrigin: 'implicit_default',
        modelSelection: { agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: `pc-existing-${id}`, modelId: 'MiniMax-M3' },
      }], pendingCustomProfileIds: [], pendingConflicts: [] },
    });
    const completed = buildLegacyProfileMigrationContext({ ...input, providerSettings,
      processEnv: { [`${prefix}_MODEL`]: 'MiniMax-M3.1-Flash' } });
    expect(completed.candidates[0]).toMatchObject({ connection: { id: `pc-existing-${id}` },
      selectedModel: { modelId: 'MiniMax-M3' } });
  });

  it.each(miniMaxRegions)('retains saved $id tier values and recognizes the historical source expression', ({ id, prefix, contribution }) => {
    const rawSettings = { favoriteProfiles: [id],
      secretBindingsByProfileId: { [id]: { [`${prefix}_AUTH_TOKEN`]: 'same-minimax-secret' } },
      profiles: [{ id, name: 'Saved MiniMax',
      environmentVariables: [
        ...contribution.legacyProfileMigrations[0]!.migratedEnvironmentVariables,
        { name: 'ANTHROPIC_DEFAULT_HAIKU_MODEL', value: 'MiniMax-M2.7' },
      ], envVarRequirements: [], createdAt: 1, updatedAt: 1,
    }] };
    const context = buildLegacyProfileMigrationContext({ rawSettings, providerSettings: DEFAULT_PROVIDER_SETTINGS_V1,
      authoringMemory: { lastUsedProfile: null },
      providersByContributionKey: new Map([[`happier.provider.minimax/${id}`, { definition: ProviderContributionV1Schema.parse(contribution) }]]),
      allocatedConnectionIdsBySourceProfileId: { [id]: `pc-${id}` }, migratedAt: 20,
      processEnv: { [`${prefix}_MODEL`]: 'MiniMax-M3' },
    });
    expect(context.candidates[0]).toMatchObject({ kind: 'connection', selectedModel: { modelId: 'MiniMax-M3' },
      retainedLaunchProfile: { extraEnvironmentVariables: [{ name: 'ANTHROPIC_DEFAULT_HAIKU_MODEL', value: 'MiniMax-M2.7' }] } });
  });

  it.each(miniMaxRegions)('preserves UUID custom $id profile bodies with either source fallback', ({ id, prefix, contribution }) => {
    // Both 0.2 UI save paths convert built-ins to a new UUID before persisting their body.
    for (const modelId of ['MiniMax-M3', 'MiniMax-M3.1-Flash']) {
      const profileId = '8a272a75-6d34-4084-bca8-512733d09d60';
      const profile = { id: profileId, name: 'Custom MiniMax', environmentVariables: [
        { name: 'ANTHROPIC_BASE_URL', value: '${' + prefix + '_BASE_URL:-' + contribution.endpointTemplates[0]!.baseUrl + '}' },
        { name: 'ANTHROPIC_MODEL', value: '${' + prefix + '_MODEL:-' + modelId + '}' },
        { name: 'ANTHROPIC_DEFAULT_HAIKU_MODEL', value: '${' + prefix + '_HAIKU_MODEL:-' + modelId + '}' },
      ], envVarRequirements: [], isBuiltIn: false, createdAt: 1, updatedAt: 1 };
      const rawSettings = { favoriteProfiles: [profileId], profiles: [profile] };
      const context = buildLegacyProfileMigrationContext({ rawSettings, providerSettings: DEFAULT_PROVIDER_SETTINGS_V1,
        authoringMemory: { lastUsedProfile: null },
        providersByContributionKey: new Map([[`happier.provider.minimax/${id}`, { definition: ProviderContributionV1Schema.parse(contribution) }]]),
        allocatedConnectionIdsBySourceProfileId: { [id]: `pc-${id}` }, migratedAt: 20,
      });
      expect(context.candidates).toEqual([]);
      expect(context.pendingCustomProfileIds).toEqual([profileId]);
      const result = migrateLegacyAiLaunchProfilesV1(rawSettings, DEFAULT_PROVIDER_SETTINGS_V1, context, { lastUsedProfile: null });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('expected custom MiniMax profile preservation');
      expect(result.settings.profiles).toEqual([profile]);
    }
  });
});
