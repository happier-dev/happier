import type { AIBackendProfile } from './backendProfileSchema.js';

export const PROFILE_SECRET_PROMOTION_REQUIRED_V1 = Object.freeze({
  code: 'profile-secret-promotion-required',
  message: 'Save the value as a Saved Secret. Replace the literal in the Preset with a secret requirement for that environment variable. Then select the Saved Secret for the requirement.',
});

/** Source choice after Profile admission. A chosen reference still requires its own availability check. */
export function resolveProfileSecretRequirementSourceV1<T>(input: Readonly<{
  savedReference: T | undefined;
  machineEnvironmentReady: boolean;
  required: boolean;
}>): Readonly<{ kind: 'saved_reference'; reference: T }>
  | Readonly<{ kind: 'machine_environment' | 'missing' | 'optional' }> {
  if (input.savedReference !== undefined) return { kind: 'saved_reference', reference: input.savedReference };
  if (input.machineEnvironmentReady) return { kind: 'machine_environment' };
  return input.required ? { kind: 'missing' } : { kind: 'optional' };
}

/** A credential is opaque. Preserve its bytes and treat an empty value as unavailable. */
export function isProfileSecretEnvironmentValuePresent(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

export function getRequiredSecretEnvVarNames(profile: Partial<Pick<AIBackendProfile, 'envVarRequirements'>>): string[] {
  const reqs = profile.envVarRequirements ?? [];
  return reqs
    .filter((r) => (r.kind ?? 'secret') === 'secret' && r.required === true)
    .map((r) => r.name)
    .filter((name): name is string => typeof name === 'string' && name.length > 0);
}

export function getRequiredConfigEnvVarNames(profile: Partial<Pick<AIBackendProfile, 'envVarRequirements'>>): string[] {
  const reqs = profile.envVarRequirements ?? [];
  return reqs
    .filter((r) => (r.kind ?? 'secret') === 'config' && r.required === true)
    .map((r) => r.name)
    .filter((name): name is string => typeof name === 'string' && name.length > 0);
}

export function getMissingRequiredConfigEnvVarNames(
  profile: Pick<AIBackendProfile, 'envVarRequirements'> | null | undefined,
  machineEnvReadyByName: Record<string, boolean | null | undefined> | null | undefined,
  options?: Readonly<{ observedOnly?: boolean }>,
): string[] {
  if (!profile) return [];
  return getRequiredConfigEnvVarNames(profile)
    .filter((name) => options?.observedOnly ? machineEnvReadyByName?.[name] === false : machineEnvReadyByName?.[name] !== true);
}
