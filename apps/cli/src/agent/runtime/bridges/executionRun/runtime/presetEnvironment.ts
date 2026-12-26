import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { RestrictedStartLaunchProfileV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { readBuiltInSessionPreset } from '@happier-dev/protocol/profiles/visibilityV1';
import { stripSessionControlEnvOverrides } from '@/session/runtime/control/sessionControlEnvironment';
import { expandSpawnProfileEnvironment } from '@/daemon/spawn/resolveSpawnChildEnvironment';
import { projectAdmittedSpawnProfileValues } from '@/daemon/spawn/resolveSpawnLaunchProfileDefaults';
import type { AccountSettingsSnapshotResolver } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { reobserveActiveProfileCatalog } from '@/settings/profiles/hydrateProfileCatalog';
import { readAccountLaunchProfiles } from '@/settings/profiles/readProfilesFromAccountSettings';
import { validateSpawnProfileEnvironment } from '@/settings/profiles/validateSpawnProfile';
import { sanitizeEnvVarRecord } from '@/terminal/runtime/envVarSanitization';
import { createExecutionRunCodedError } from '../errors';

/** The Presets of the person who started the Run. Undefined when this computer can't read that person's Account. */
export async function readExecutionRunPresets(resolveAccountSettingsSnapshot: AccountSettingsSnapshotResolver | undefined, signal?: AbortSignal) {
  // An encrypted Account's key never reaches another person's computer: its Settings or its Presets stay closed here.
  const snapshot = await resolveAccountSettingsSnapshot?.({ signal }).catch((error: unknown) => {
    if (parseActionExecuteFailure(error)?.errorCode === 'requester_account_material_unavailable') return null;
    throw error;
  });
  const operationContext = resolveAccountSettingsSnapshot?.readOperationContext?.();
  if (!snapshot || !operationContext) return undefined;
  const { credentials } = operationContext;
  const catalog = await reobserveActiveProfileCatalog({ credentials, signal, operationContext });
  if (catalog.status === 'unavailable' && catalog.reason === 'encryption-material-unavailable') return undefined;
  return await readAccountLaunchProfiles(snapshot.settings, credentials, signal, catalog, operationContext);
}

/** The plain values of a Run's Preset, read as the person who started the Run. Its Saved Secrets come with the start. */
export async function readExecutionRunPresetEnvironment(input: Readonly<{
  presetId: string;
  broughtPreset?: RestrictedStartLaunchProfileV1;
  /** The Preset is only the starting Session's own: nobody named it for this Run. */
  inherited?: boolean;
  /** Absent when this computer can't read that person's Account, as for their request to the Agent of someone else's Session. */
  resolveAccountSettingsSnapshot?: AccountSettingsSnapshotResolver;
  /** The computer's own variables a value may refer to. Absent for work that isn't the computer owner's. */
  machineEnvironment?: NodeJS.ProcessEnv;
  /** The names only the Run's Agent may set. */
  reservedEnvironmentVariableNames: ReadonlySet<string>;
  signal: AbortSignal;
}>): Promise<Readonly<{ values: Readonly<Record<string, string>>; secretValues: readonly string[] }>> {
  const builtIn = readBuiltInSessionPreset(input.presetId) !== undefined;
  const broughtPreset = input.broughtPreset?.id === input.presetId ? input.broughtPreset : undefined;
  const presets = builtIn || broughtPreset ? undefined : await readExecutionRunPresets(input.resolveAccountSettingsSnapshot, input.signal);
  // The Run still works on its Preset's other choices. It gets no values, and never another Account's.
  if (!builtIn && !broughtPreset && !presets) return { values: {}, secretValues: [] };
  const projected = projectAdmittedSpawnProfileValues({ directory: '', profileId: input.presetId }, { requirements: [], bindings: {} }, presets, broughtPreset);
  if (!projected.ok) {
    const { result } = projected;
    const refusal = result.type === 'error' && result.errorDetail?.kind === 'launch_error' ? result.errorDetail : undefined;
    if (input.inherited && refusal?.profileRefusal?.reason === 'profile_resume_unavailable') return { values: {}, secretValues: [] };
    throw Object.assign(createExecutionRunCodedError(refusal?.profileRefusal?.reason ?? 'profile_launch_unavailable',
      refusal?.message ?? 'The Preset is unavailable for launch values'), refusal ? { details: { profileRefusal: refusal.profileRefusal } } : {});
  }
  if (projected.admittedEnvironment) {
    const validation = validateSpawnProfileEnvironment({ admittedEnvironment: projected.admittedEnvironment,
      reservedEnvironmentVariableNames: input.reservedEnvironmentVariableNames });
    if (!validation.ok) throw createExecutionRunCodedError(validation.reason, validation.message);
  }
  const authored = stripSessionControlEnvOverrides(sanitizeEnvVarRecord(projected.environment ?? {}));
  const values = expandSpawnProfileEnvironment(authored, undefined, input.machineEnvironment ?? {}, input.machineEnvironment !== undefined);
  const literalSecrets = new Set(projected.admittedEnvironment?.literalSecretValues);
  return { values, secretValues: Object.entries(authored).flatMap(([name, value]) =>
    literalSecrets.has(value) && values[name] ? [values[name]] : []) };
}
