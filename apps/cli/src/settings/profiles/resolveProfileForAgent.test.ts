import { describe, expect, it } from 'vitest';
import { AIBackendProfileSchema } from '@happier-dev/protocol/profiles/backendProfileSchema';

import { readProfilesFromAccountSettings } from './readProfilesFromAccountSettings';
import { normalizeCliActionThrownError } from '@/cli/commands/session/shared/normalizeActionExecuteResult';
import { MigratedLegacyProfileError, ProviderProfileMigrationFactsUnavailableError, RemovedLegacyProfileError, resolveProfileForAgent } from './resolveProfileForAgent';

describe('resolveProfileForAgent', () => {
  it.each(['deepseek', 'zai', 'minimax', 'minimax-cn', 'openai'])('resolves an explicit %s preset with no account binding', (query) => {
    expect(resolveProfileForAgent({ query, customProfiles: [], terminalMigratedProfileIds: new Set() }))
      .toMatchObject({ id: query, envVarRequirements: [expect.objectContaining({ kind: 'secret', required: true })] });
  });
  it.each(['11111111-2222-4333-8444-555555555555', 'Twice', 'Resting', 'codex'])(
    'names the preset %s that a command could not start', (query) => {
      const preset = (id: string, name: string, enabled: boolean) => ({ v: 3 as const, id, name, enabled, extraEnvironmentVariables: [],
        defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {}, compatibilityByTargetKey: {},
        createdAt: 1, updatedAt: 1 });
      let thrown: unknown;
      try {
        resolveProfileForAgent({ query, customProfiles: [preset('one', 'Twice', true), preset('two', 'Twice', true), preset('three', 'Resting', false)] });
      } catch (error) { thrown = error; }
      const { failure, unexpected } = normalizeCliActionThrownError(thrown);
      expect(unexpected).toBe(false);
      expect(failure).toMatchObject({ errorCode: 'invalid_arguments', errorMessage: expect.stringContaining(query) });
    });
  it('resolves a profile before an implicit target is selected and applies canonical deny-only compatibility to exact targets', () => {
    const profile = { v: 3 as const, id: 'configured', name: 'Configured', extraEnvironmentVariables: [],
      defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {},
      compatibilityByTargetKey: { 'agent:happier.agent.custom-acp/custom-acp:definition:blocked': false,
        'agent:happier.agent.claude/claude': true },
      preferredAgentTargetKey: 'agent:happier.agent.custom-acp/custom-acp:definition:chosen',
      createdAt: 1, updatedAt: 1 };
    expect(resolveProfileForAgent({ query: profile.id, customProfiles: [profile] })).toEqual(profile);
    expect(resolveProfileForAgent({ backendTarget: { kind: 'agent',
      identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'chosen' },
      query: profile.id, customProfiles: [profile] })).toEqual(profile);
    expect(() => resolveProfileForAgent({ backendTarget: { kind: 'agent',
      identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'blocked' },
      query: profile.id, customProfiles: [profile] })).toThrow(/not compatible/i);
    expect(resolveProfileForAgent({ agentId: 'codex', query: profile.id, customProfiles: [profile] })).toEqual(profile);
  });
  it('starts the own preset whose exact id was typed, also when a built-in preset has that name or that id', () => {
    const presets = (...own: { id: string; name: string }[]) => readProfilesFromAccountSettings({
      profiles: own.map(preset => AIBackendProfileSchema.parse({ ...preset, environmentVariables: [] })),
    }).visibleProfiles;
    const start = (query: string, customProfiles: ReturnType<typeof presets>) =>
      resolveProfileForAgent({ agentId: 'claude', query, customProfiles });

    expect(start('work', presets({ id: 'work', name: 'Mine' }))).toMatchObject({ id: 'work', name: 'Mine' });
    expect(start('builtin:work', presets({ id: 'builtin:work', name: 'Mine' }))).toMatchObject({ id: 'builtin:work', name: 'Mine' });
    // Without an exact id, two presets with one name still need the person's choice.
    expect(() => start('work', presets({ id: 'mine', name: 'Work' }))).toThrow(/ambiguous.*builtin:work.*mine/i);
  });
  it('requires an exact id when a modern preset and multiple retained profiles share a name', () => {
    const modern = { v: 3 as const, id: 'modern', name: 'Shared name', extraEnvironmentVariables: [],
      defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {}, compatibilityByTargetKey: {},
      createdAt: 1, updatedAt: 1 };
    const legacy = ['retained-one', 'retained-two'].map(id =>
      AIBackendProfileSchema.parse({ id, name: modern.name, environmentVariables: [] }));
    const customProfiles = [modern, ...legacy];
    for (const profile of customProfiles) {
      expect(resolveProfileForAgent({ query: profile.id, customProfiles })).toEqual(profile);
    }
    expect(() => resolveProfileForAgent({ query: modern.name, customProfiles })).toThrow(
      expect.objectContaining({ code: 'invalid_arguments', message: expect.stringMatching(/ambiguous.*modern.*retained-one.*retained-two/i) }),
    );
  });
  it.each([
    { query: 'codex', id: 'my-codex', name: 'Codex' },
    { query: 'codex', id: 'codex', name: 'My preset' },
  ])('starts the saved Preset $id when the command selects $query', ({ query, id, name }) => {
    const profile = { v: 3 as const, id, name, enabled: true, extraEnvironmentVariables: [],
      defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {}, compatibilityByTargetKey: {},
      createdAt: 1, updatedAt: 1 };
    expect(resolveProfileForAgent({ agentId: 'codex', query, customProfiles: [profile] })).toEqual(profile);
    expect(() => resolveProfileForAgent({ agentId: 'codex', query, customProfiles: [{ ...profile, enabled: false }] }))
      .toThrow(expect.objectContaining({ code: 'invalid_arguments', message: expect.stringContaining('disabled') }));
  });

  it('refuses a disabled destination profile by id or name', () => {
    const profile = { v: 3 as const, id: 'focused', name: 'Focused', extraEnvironmentVariables: [],
      defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {}, compatibilityByTargetKey: {},
      enabled: false, profileRecordRevision: 4, createdAt: 1, updatedAt: 1 };
    for (const query of [profile.id, profile.name]) {
      expect(() => resolveProfileForAgent({ agentId: 'claude', query, customProfiles: [profile] }))
        .toThrow(expect.objectContaining({ message: expect.stringContaining('disabled') }));
    }
  });
  it('launches the exact retained legacy identity instead of its trimmed neighbor', () => {
    const retained = AIBackendProfileSchema.parse({ id: ' retained-id ', name: 'Retained', environmentVariables: [] });
    const neighbor = AIBackendProfileSchema.parse({ id: 'retained-id', name: 'Neighbor', environmentVariables: [] });
    expect(resolveProfileForAgent({ agentId: 'claude', query: retained.id, customProfiles: [neighbor, retained] }))
      .toEqual(retained);
  });

  it('returns a stable removed-placeholder diagnostic with default-environment guidance', () => {
    for (const id of [
      'anthropic', 'Anthropic (Default)',
      'codex', 'Codex (Default)',
      'gemini', 'Gemini (Default)',
    ]) {
      expect(() => resolveProfileForAgent({ agentId: 'claude', query: id, customProfiles: [] }))
        .toThrow(RemovedLegacyProfileError);
      try {
        resolveProfileForAgent({ agentId: 'claude', query: id, customProfiles: [] });
      } catch (error) {
        expect(error).toMatchObject({ code: 'invalid_arguments' });
        expect((error as Error).message).toContain('omit --profile');
      }
    }
  });

  it('resolves a slim profile by id and enforces its target compatibility', () => {
    const profile = {
      v: 3 as const, id: 'focused', name: 'Focused', extraEnvironmentVariables: [],
      defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {},
      compatibilityByTargetKey: { 'agent:claude': true, 'agent:codex': false }, createdAt: 1, updatedAt: 1,
    };
    expect(resolveProfileForAgent({ agentId: 'claude', query: 'focused', customProfiles: [profile] })).toEqual(profile);
    expect(() => resolveProfileForAgent({ agentId: 'codex', query: 'focused', customProfiles: [profile] }))
      .toThrow(/not compatible/i);
  });

  it('rejects terminal migrated provider profiles instead of resolving generated legacy built-ins', () => {
    expect(() => resolveProfileForAgent({
      agentId: 'claude',
      query: 'deepseek',
      customProfiles: [],
      terminalMigratedProfileIds: new Set(['deepseek']),
    })).toThrow(/provider connection/i);
  });

  it('holds historical provider launch until migration facts are available', () => {
    expect(() => resolveProfileForAgent({ agentId: 'claude', query: 'deepseek', customProfiles: [] }))
      .toThrow(ProviderProfileMigrationFactsUnavailableError);
  });

  it('allows an evidence-authorized legacy compatibility profile supplied by the visible-profile owner', () => {
    const visibleLegacy = AIBackendProfileSchema.parse({
      id: 'deepseek', name: 'DeepSeek', environmentVariables: [], envVarRequirements: [],
      compatibilityByTargetKey: { 'agent:claude': true }, isBuiltIn: true,
      defaultPermissionModeByTargetKey: {}, defaultPermissionModeByAgent: {},
      defaultPersistenceModeByTargetKey: {}, defaultPersistenceModeByAgent: {},
      createdAt: 0, updatedAt: 0, version: '1.0.0',
    });
    expect(resolveProfileForAgent({ agentId: 'claude', query: 'deepseek', customProfiles: [visibleLegacy],
      terminalMigratedProfileIds: new Set() }))
      .toEqual(visibleLegacy);
  });

  it('requires known Provider migration facts only for the affected retained legacy selection', () => {
    const retained = AIBackendProfileSchema.parse({ id: 'deepseek', name: 'Retained DeepSeek', environmentVariables: [] });
    const slim = { v: 3 as const, id: 'modern', name: 'Modern', extraEnvironmentVariables: [],
      defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {}, compatibilityByTargetKey: {},
      createdAt: 1, updatedAt: 1 };
    for (const query of [retained.id, retained.name]) {
      expect(() => resolveProfileForAgent({ agentId: 'claude', query, customProfiles: [retained, slim] }))
        .toThrow(expect.objectContaining({ code: 'provider_settings_invalid' }));
      expect(resolveProfileForAgent({ agentId: 'claude', query, customProfiles: [retained, slim],
        terminalMigratedProfileIds: new Set() })).toEqual(retained);
      expect(() => resolveProfileForAgent({ agentId: 'claude', query, customProfiles: [retained, slim],
        terminalMigratedProfileIds: new Set([retained.id]) })).toThrow(MigratedLegacyProfileError);
    }
    expect(resolveProfileForAgent({ agentId: 'claude', query: slim.id, customProfiles: [retained, slim] })).toEqual(slim);
  });

  it('prefers a retained slim profile by id or name after its legacy source migrated', () => {
    const slim = {
      v: 3 as const, id: 'deepseek', name: 'DeepSeek retained preferences', extraEnvironmentVariables: [{ name: 'API_TIMEOUT_MS', value: '600000' }],
      defaultPermissionModeByTargetKey: {}, defaultPersistenceModeByTargetKey: {}, compatibilityByTargetKey: {},
      createdAt: 1, updatedAt: 2,
    };
    for (const query of ['deepseek', 'DeepSeek retained preferences']) {
      expect(resolveProfileForAgent({
        agentId: 'claude', query, customProfiles: [slim], terminalMigratedProfileIds: new Set(['deepseek']),
      })).toEqual(slim);
    }
  });
});
