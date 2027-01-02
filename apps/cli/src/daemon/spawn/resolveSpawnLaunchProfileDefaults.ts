import { readBuiltInSessionPreset } from '@happier-dev/protocol/profiles/visibilityV1';
import { readLaunchValuesPresetIdV1, type AdmittedPresetSecretBindingsV1 } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import { isLaunchProfileV2 } from '@happier-dev/protocol/profiles/read';
import { parseBackendTargetKeyV2, readBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { AgentExecutionTargetV1, BackendTargetRefV2, ArtifactSharingResourceV1 } from '@happier-dev/protocol';
import type { ProfileCatalogSnapshotV1 } from '@happier-dev/protocol/profiles/profileCatalogV1';
import { readRoleStartKindRefusalV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import type { ResolvedRoleV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import type { ResolveRoleSelectionV1Result } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import type { SessionSpawnLaunchErrorV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnLaunchErrorV1';

import { ConnectedServicesBindingsIngressSchema } from '@/daemon/connectedServices/parseConnectedServicesBindings';
import { readSessionSpawnModelChoice } from '@happier-dev/protocol/actions/executor/sessionSpawn';
import { prepareSessionStartV1, projectSessionStartPresetV1, type SessionStartRoutingV1 } from '@happier-dev/protocol/sessions/creation/resolveSessionStartV1';
import { parseAgentPermissionIntentV1Alias } from '@happier-dev/protocol/runtime/permissionIntentV1';
import type { SpawnSessionOptions, SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { projectSpawnValidationFailure, SPAWN_SESSION_ERROR_CODES } from '@/session/shared/spawnSessionContract';
import { isSpawnProfileRevisionCurrent, resolveCanonicalSpawnProfile, type SpawnProfileEnvironment } from '@/settings/profiles/validateSpawnProfile';
import type { AccountSettingsProfilesSnapshot } from '@/settings/profiles/readProfilesFromAccountSettings';
import { logger } from '@/ui/logger';
import { mergeProjectLaunchLayers } from '@/workspaces/projectSetup/projectLaunchEnvironment';
import { captureLaunchProfileSecretBindings, LaunchSecretReferenceOverlayError } from '../agentRuntime/resolveForegroundProfileSavedSecretEnvironment';

export type AdmittedPresetEnvironment = SpawnProfileEnvironment & Readonly<{
  presetId: string;
  presetName: string;
  extraEnvironmentVariables: readonly { name: string; value: string }[];
  literalSecretValues: readonly string[];
}>;

export type ResolveSpawnLaunchProfileDefaultsResult =
  | Readonly<{
    ok: true;
    options: SpawnSessionOptions;
    environment?: Readonly<Record<string, string>>;
    admittedPreset?: AdmittedPresetSecretBindingsV1;
    /** Null records that the retained Session has no current Preset literals. */
    admittedEnvironment?: AdmittedPresetEnvironment | null;
    retainedRole?: ResolvedRoleV1;
  }>
  | Readonly<{ ok: false; result: SpawnSessionResult }>;

/** One diagnostic projection for selected-Profile refusals at daemon admission. */
export function refuseSpawnLaunchProfile(
  profileRefusal: NonNullable<SessionSpawnLaunchErrorV1['profileRefusal']>,
  message: string,
): {
  type: 'error';
  errorCode: typeof SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST;
  errorMessage: string;
  errorDetail: SessionSpawnLaunchErrorV1;
} {
  logger.infoFile('[DAEMON RUN] Profile launch refused', {
    reason: profileRefusal.reason,
    ...(profileRefusal.catalogStatus ? { catalogStatus: profileRefusal.catalogStatus } : {}),
  });
  return {
    type: 'error',
    errorCode: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST,
    errorMessage: message,
    errorDetail: { kind: 'launch_error', code: 'profile_launch_unavailable', message, profileRefusal },
  };
}

function projectValues(profile: AccountSettingsProfilesSnapshot['visibleProfiles'][number], options: SpawnSessionOptions,
  admittedPreset: AdmittedPresetSecretBindingsV1 | undefined): Extract<ResolveSpawnLaunchProfileDefaultsResult, { ok: true }> {
  const slim = isLaunchProfileV2(profile);
  const extraEnvironmentVariables = slim ? profile.extraEnvironmentVariables : profile.environmentVariables;
  const declaration: SpawnProfileEnvironment = slim
    ? { kind: 'slim', profile }
    : { kind: 'legacy' };
  const values = Object.fromEntries(extraEnvironmentVariables.map(({ name, value }) => [name, value]));
  return {
    ok: true, options, ...(admittedPreset ? { admittedPreset } : {}),
    environment: mergeProjectLaunchLayers(undefined, values, options.environmentVariables),
    admittedEnvironment: {
      ...declaration, presetId: profile.id, presetName: profile.name, extraEnvironmentVariables,
      literalSecretValues: extraEnvironmentVariables.filter(entry => entry.isSecret && entry.value.length > 0)
        .map(entry => entry.value),
    },
  };
}

type LaunchProfile = AccountSettingsProfilesSnapshot['visibleProfiles'][number]
  | NonNullable<ReturnType<typeof readBuiltInSessionPreset>>;

function captureAdmittedPreset(profile: LaunchProfile, options: SpawnSessionOptions,
  profilesSnapshot: AccountSettingsProfilesSnapshot | undefined):
  Readonly<{ ok: true; admittedPreset: AdmittedPresetSecretBindingsV1 }> | Readonly<{ ok: false; result: SpawnSessionResult }> {
  try {
    return { ok: true, admittedPreset: captureLaunchProfileSecretBindings({ profile,
      retainedBindings: profilesSnapshot?.secretBindingsByProfileId[profile.id],
      secretReferenceOverlay: options.secretReferenceOverlay,
    }) };
  } catch (error) {
    if (!(error instanceof LaunchSecretReferenceOverlayError)) throw error;
    return { ok: false, result: refuseSpawnLaunchProfile(
      { profileId: profile.id, reason: 'profile_overlay_mismatch' }, error.message) };
  }
}

/** The current Preset supplies literal values only. Admission supplies the launch choices and references. */
export function projectAdmittedSpawnProfileValues(
  options: SpawnSessionOptions,
  admittedPreset: AdmittedPresetSecretBindingsV1 | undefined,
  profilesSnapshot?: AccountSettingsProfilesSnapshot,
  admittedScopedProfile?: LaunchProfile,
): ResolveSpawnLaunchProfileDefaultsResult {
  const profileId = readLaunchValuesPresetIdV1({ admittedPreset, profileId: options.profileId });
  if (!profileId) return { ok: true, options };
  // The scoped capsule has only the Profile body. Its Session owns the granted Secret references.
  if (admittedScopedProfile?.id === profileId) return projectValues(admittedScopedProfile, options, undefined);
  const profile = readBuiltInSessionPreset(profileId)
    ?? profilesSnapshot?.visibleProfiles.find(candidate => candidate.id === profileId);
  if (!profile) {
    // A retained Session supplies its own launch choices and Saved Secret references.
    if (options.existingSessionId && admittedPreset) return { ok: true, options, admittedPreset, admittedEnvironment: null };
    return { ok: false, result: refuseSpawnLaunchProfile({ profileId, reason: 'profile_resume_unavailable' },
      `Preset '${profileId}' is unavailable for launch values`) };
  }
  // The start's revision belongs to the Preset it names itself.
  if (!admittedPreset?.presetId && !isSpawnProfileRevisionCurrent(profile, options.profileRevision)) {
    return { ok: false, result: refuseSpawnLaunchProfile({ profileId, reason: 'profile_changed' },
      `Preset '${profileId}' changed after approval`) };
  }
  if (admittedPreset) return projectValues(profile, options, admittedPreset);
  // A Session created by 0.2 has no admitted references to hand to its native fork.
  const captured = captureAdmittedPreset(profile, options, profilesSnapshot);
  return captured.ok ? projectValues(profile, options, captured.admittedPreset) : captured;
}

/** Restore the missing launch intent of a retained Session from the released Profile owner. */
export async function resolveSpawnLaunchProfileDefaults(input: Readonly<{
  options: SpawnSessionOptions;
  effectiveBackendTarget?: BackendTargetRefV2;
  effectiveAgentTarget?: AgentExecutionTargetV1;
  rawSettings: Readonly<Record<string, unknown>> | null | undefined;
  retainedSourceSettings?: Readonly<Record<string, unknown>> | null;
  artifactsById?: ReadonlyMap<string, ArtifactSharingResourceV1>;
  profileCatalog?: ProfileCatalogSnapshotV1;
  profilesSnapshot?: AccountSettingsProfilesSnapshot;
  retainedModelCleared?: boolean;
  hasStoredSessionRole?: boolean;
  readRole?: (roleId: string) => Promise<ResolveRoleSelectionV1Result>;
}>): Promise<ResolveSpawnLaunchProfileDefaultsResult> {
  const profileId = input.options.profileId ?? '';
  if (!profileId || !input.options.existingSessionId) return { ok: true, options: input.options };
  const builtIn = readBuiltInSessionPreset(profileId);
  const resolved = builtIn ? { ok: true as const, kind: 'slim' as const, profile: builtIn } : resolveCanonicalSpawnProfile({
    rawSettings: input.rawSettings,
    retainedSourceSettings: input.retainedSourceSettings,
    profileId,
    artifactsById: input.artifactsById,
    profileCatalog: input.profileCatalog,
    profilesSnapshot: input.profilesSnapshot,
    ...(input.options.profileRevision ? { expectedRevision: input.options.profileRevision } : {}),
  });
  if (!resolved.ok) return { ok: false,
    result: refuseSpawnLaunchProfile({ profileId, reason: resolved.reason }, resolved.message) };
  const profile = resolved.kind === 'none' ? undefined : resolved.profile
    ?? input.profilesSnapshot?.visibleProfiles.find(candidate => candidate.id === profileId);
  // A released built-in can have caller-supplied launch values without a stored row.
  if (!profile) {
    return { ok: false, result: refuseSpawnLaunchProfile({ profileId, reason: 'profile_resume_unavailable' },
      `Preset '${profileId}' is unavailable for resume`) };
  }

  const authoredTarget = input.effectiveAgentTarget ?? input.effectiveBackendTarget ?? input.options.agentTarget ?? input.options.backendTarget;
  const targetKey = authoredTarget ? readBackendTargetKeyV2(authoredTarget) : null;
  const incompatible = () => ({ ok: false as const, result: refuseSpawnLaunchProfile({ profileId, reason: 'profile_target_incompatible' },
    targetKey ? `Preset '${profileId}' is not compatible with '${targetKey}'`
      : `Preset '${profileId}' has no usable Agent target`) });
  const captured = captureAdmittedPreset(profile, input.options, input.profilesSnapshot);
  if (!captured.ok) return captured;
  const { admittedPreset } = captured;
  const preset = projectSessionStartPresetV1(profile);

  const routingFor = (candidate: string): SessionStartRoutingV1 | undefined => {
    const key = readBackendTargetKeyV2(candidate);
    if (!key) return undefined;
    const target = parseBackendTargetKeyV2(key);
    return target.kind === 'agent' ? { target, key } : undefined;
  };
  const routing = targetKey ? routingFor(targetKey) : undefined;
  if (authoredTarget && !routing) return incompatible();
  // Only Sessions without a saved Role snapshot need the released Preset’s Role.
  const roleId = !input.hasStoredSessionRole && preset.startsAs?.kind === 'role'
    ? preset.startsAs.roleId : undefined;
  const role = roleId && input.readRole ? await input.readRole(roleId) : undefined;
  if (roleId && !role?.ok) return { ok: false, result: projectSpawnValidationFailure(role?.refusal.code ?? 'role_source_incomplete') };
  if (role?.ok) {
    const refusal = readRoleStartKindRefusalV1(role.selection, 'session');
    if (refusal) return { ok: false, result: projectSpawnValidationFailure(refusal.code) };
  }
  const authoredServices = input.options.connectedServices === null ? { success: true as const, data: null }
    : ConnectedServicesBindingsIngressSchema.safeParse(input.options.connectedServices);
  if (!authoredServices.success) return { ok: false, result: projectSpawnValidationFailure('invalid_params') };
  const connectedServiceOverrides = { connectedServices: authoredServices.data, teamCredentialBindings: input.options.teamCredentialBindings };
  // Only the chosen target is checked against the Machine by spawn backend admission.
  const start = prepareSessionStartV1({
    composer: { target: routing,
      permissionMode: parseAgentPermissionIntentV1Alias(input.options.permissionMode ?? '') ?? undefined,
      approvalProfileId: input.options.approvalProfileId,
      transcriptStorage: input.options.transcriptStorage, capabilitySelection: input.options.capabilitySelection },
    // The released Session stays available while its conversion completes.
    preset: { ...preset, retainedAttachmentsPending: undefined },
    role, managed: {}, account: {}, routingFor, connectedServiceOverrides,
    suppressInheritedAutomations: true,
  });
  if (!start.ok) {
    return start.refusal.reason === 'profile_unavailable'
      ? { ok: false, result: projectSpawnValidationFailure(start.refusal.code, 'Preset transfer is incomplete') }
      : incompatible();
  }
  if (!start.agentTarget) return incompatible();
  const authoredModel = input.retainedModelCleared ? null : readSessionSpawnModelChoice(input.options, start.agentTarget);
  const decision = start.complete({ modelSelection: authoredModel });
  if (!decision.ok) return 'purpose' in decision.refusal
    ? { ok: false, result: projectSpawnValidationFailure(decision.refusal.code) } : incompatible();
  const { modelSelection, permissionMode, transcriptStorage, capabilitySelection, approvalProfileId } = decision.fields;
  const options: SpawnSessionOptions = {
    ...input.options,
    ...(approvalProfileId === undefined ? {} : { approvalProfileId }),
    ...(input.options.permissionMode === undefined && permissionMode !== undefined
      ? { permissionMode, permissionModeUpdatedAt: profile.updatedAt }
      : {}),
    ...(input.options.transcriptStorage === undefined && transcriptStorage !== undefined
      ? { transcriptStorage }
      : {}),
    ...(authoredModel === undefined && modelSelection ? { modelSelection } : {}),
    ...(capabilitySelection ? { capabilitySelection } : {}),
  };
  return {
    ...projectValues(profile, options, admittedPreset),
    ...(decision.role ? { retainedRole: decision.role } : {}),
  };
}
