import { describe, expect, it } from 'vitest';
import { AIBackendProfileSchema, deriveAccountMachineKeyFromRecoverySecret, deriveSettingsSecretsKeyV1, encryptSecretStringV1 } from '@happier-dev/protocol';
import type { Credentials } from '@/persistence';
import { createProviderCliFixture } from '@/testkit/process/providerCliFixture';
import { SPAWN_SESSION_ERROR_CODES, type SpawnSessionOptions } from '@/rpc/handlers/registerSessionHandlers';
import { resolveSpawnChildEnvironment } from './resolveSpawnChildEnvironment';

const credentials: Credentials = { token: 'test-token', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) } };
const key = deriveSettingsSecretsKeyV1(deriveAccountMachineKeyFromRecoverySecret(new Uint8Array(32).fill(7)));
const profile = AIBackendProfileSchema.parse({
  id: 'custom-provider', name: 'Custom provider',
  environmentVariables: [
    { name: 'ANTHROPIC_BASE_URL', value: 'https://provider.example/anthropic' },
    { name: 'ANTHROPIC_MODEL', value: 'provider-model' },
  ],
  envVarRequirements: [{ name: 'ANTHROPIC_AUTH_TOKEN', kind: 'secret', required: true }],
  compatibilityByTargetKey: { 'agent:claude': true },
  createdAt: 0, updatedAt: 0,
});
const duplicateNameProfile = AIBackendProfileSchema.parse({
  ...profile,
  id: 'custom-provider-2',
});
const settings = {
  profiles: [profile],
  secretBindingsByProfileId: { 'custom-provider': { ANTHROPIC_AUTH_TOKEN: 'saved-key' } },
  secrets: [{ id: 'saved-key', name: 'Provider key', kind: 'apiKey',
    encryptedValue: { _isSecretValue: true, encryptedValue: encryptSecretStringV1('profile-token', key, (length) => new Uint8Array(length).fill(3)) },
    createdAt: 0, updatedAt: 0 }],
};
const ambiguousSettings = {
  ...settings,
  profiles: [profile, duplicateNameProfile],
  secretBindingsByProfileId: {
    'custom-provider': { ANTHROPIC_AUTH_TOKEN: 'saved-key' },
    'custom-provider-2': { ANTHROPIC_AUTH_TOKEN: 'saved-key' },
  },
};

const launchOptions = { directory: '.', backendTarget: { kind: 'builtInAgent', agentId: 'claude' } } satisfies SpawnSessionOptions;

async function resolveEnvironment(spawnOptions: SpawnSessionOptions, accountSettings: Record<string, unknown> | null = settings) {
  return resolveSpawnChildEnvironment({
    options: spawnOptions, profileEnvironmentVariables: spawnOptions.environmentVariables ?? {},
    daemonSpawnHooks: null,
    processEnv: { ...await createProviderCliFixture(['claude']), ANTHROPIC_AUTH_TOKEN: 'ambient-native-token', ANTHROPIC_MODEL: 'ambient-model' },
    logDebug: () => {}, logInfo: () => {}, logWarn: () => {},
    ...{ accountSettings, credentials },
  });
}

describe('launch profile given by display name (happier-dev/happier#790)', () => {
  it('resolves a profile by display name and records the resolved profile id', async () => {
    const result = await resolveEnvironment({ ...launchOptions, profileId: 'Custom provider' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.extraEnvForChild).toMatchObject({
      HAPPIER_SESSION_PROFILE_ID: 'custom-provider',
      ANTHROPIC_BASE_URL: 'https://provider.example/anthropic',
      ANTHROPIC_MODEL: 'provider-model', ANTHROPIC_AUTH_TOKEN: 'profile-token',
    });
  });

  it('fails closed with an unknown-profile error for an unresolvable name', async () => {
    const result = await resolveEnvironment({ ...launchOptions, profileId: 'No such profile' });
    expect(result).toMatchObject({ ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED });
    if (result.ok) return;
    expect(result.errorMessage).toContain('Unknown profile "No such profile"');
  });

  it('fails closed when the display name matches more than one profile', async () => {
    const result = await resolveEnvironment({ ...launchOptions, profileId: 'Custom provider' }, ambiguousSettings);
    expect(result).toMatchObject({ ok: false, errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED });
    if (result.ok) return;
    expect(result.errorMessage).toContain('Ambiguous profile name "Custom provider"');
  });
});
