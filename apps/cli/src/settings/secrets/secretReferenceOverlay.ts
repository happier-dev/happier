import { listSecretReferenceOverlayV1BindingNames, readSecretReferenceOverlayV1Reference } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import type { SecretReferenceOverlayV1 } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { isProfileSecretEnvironmentValuePresent, resolveProfileSecretRequirementSourceV1 } from '@happier-dev/protocol/profiles/profileRequirements';
import type { EnvVarRequirement } from '@happier-dev/protocol/profiles/backendProfileSchema';
import { createProviderErrorV1, createSavedSecretProviderErrorV1, SAVED_SECRET_REASON_PROVIDER_CODES } from '@happier-dev/protocol/providers/errors';
import type { ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ProviderErrorV1 } from '@happier-dev/protocol';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { getActiveAccountSettingsSnapshot, type AccountSettingsSnapshotResolver, type ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { SavedSecretOperationContextV1 } from './savedSecretOperationContext';
import { savedSecretOperationAdmissionReason, type SavedSecretCatalogResourceInputV1, type SavedSecretExternalAcquisitionV1, type SavedSecretMaterializerV1, type SavedSecretOperationAdmissionFailureReason } from './savedSecretCatalog';

export type LaunchSecretReferenceOverlayFailureReasonV1 = 'undeclared_requirement' | SavedSecretOperationAdmissionFailureReason;

export class LaunchSecretReferenceOverlayError extends Error {
  constructor(
    readonly reason: LaunchSecretReferenceOverlayFailureReasonV1,
    readonly requirementName: string,
    readonly failureCause?: ActionFailureCauseV1,
  ) {
    super(`Launch Saved Secret reference overlay is unusable for ${requirementName}`);
    this.name = 'LaunchSecretReferenceOverlayError';
  }
}

/** The launch projection as one Provider refusal; a Saved Secret reason rides along unchanged. */
export function createLaunchSecretReferenceOverlayProviderErrorV1(
  refusal: LaunchSecretReferenceOverlayFailureReasonV1 | Readonly<{
    reason: LaunchSecretReferenceOverlayFailureReasonV1;
    failureCause?: ActionFailureCauseV1;
  }>,
  context: Readonly<{
    connectionId?: string;
    machineId?: string;
    sourceProfileId?: string;
    presetName?: string;
    failureCause?: ActionFailureCauseV1;
  }> = {},
): ProviderErrorV1 {
  const reason = typeof refusal === 'string' ? refusal : refusal.reason;
  const failureCause = typeof refusal === 'string' ? undefined : refusal.failureCause;
  const { presetName, ...providerContext } = context;
  const details = {
    ...providerContext,
    ...(failureCause ? { failureCause } : {}),
  };
  if (reason === 'undeclared_requirement') return createProviderErrorV1('provider_settings_invalid', details);
  return createSavedSecretProviderErrorV1(reason, {
    ...details,
    ...(SAVED_SECRET_REASON_PROVIDER_CODES[reason] === 'provider_secret_missing'
      && refusal instanceof LaunchSecretReferenceOverlayError && providerContext.sourceProfileId !== undefined
      ? { missingPresetSecret: {
        requirementName: refusal.requirementName,
        ...(reason === 'reference_missing' && presetName !== undefined ? { presetName } : {}),
      } } : {}),
  });
}

/** Thrown-refusal carrier: keeps the projected code and adds the typed Provider error as details. */
export function attachLaunchSecretReferenceOverlayProviderError<
  E extends Error & { readonly reason: LaunchSecretReferenceOverlayFailureReasonV1 },
>(error: E): E & { code: ProviderErrorV1['code']; details: { providerError: ProviderErrorV1 } } {
  const providerError = createLaunchSecretReferenceOverlayProviderErrorV1(error);
  return Object.assign(error, { code: providerError.code, details: { providerError } });
}

type SecretReferenceBindingMaterializer = Pick<SavedSecretMaterializerV1, 'readSharedResourceRevisionRefusal'> & Readonly<{
  resolve(ref: string): SavedSecretExternalAcquisitionV1;
}>;

/** Shared exact-reference behavior; Profile default/recovery policy stays in its owner. */
export function materializeSavedSecretReferenceBinding(params: Readonly<{
  requirementName: string;
  binding: Readonly<{ ref: string; revision?: number }>;
  materializer: SecretReferenceBindingMaterializer;
  exactReference: boolean;
  required?: boolean;
}>): string | null {
  if (params.exactReference && params.binding.revision === undefined
    && parseSavedSecretRefV1(params.binding.ref).kind === 'shared_resource') {
    throw new LaunchSecretReferenceOverlayError('reference_stale', params.requirementName);
  }
  if (params.exactReference && params.binding.revision !== undefined) {
    const refusal = params.materializer.readSharedResourceRevisionRefusal(params.binding.ref, params.binding.revision);
    if (refusal) throw new LaunchSecretReferenceOverlayError(refusal, params.requirementName);
  }
  const resolved = params.materializer.resolve(params.binding.ref);
  if (resolved.status === 'ready' && resolved.value.length > 0) return resolved.value;
  if (params.exactReference || params.required) {
    throw new LaunchSecretReferenceOverlayError(
      resolved.status === 'ready' ? 'reference_missing' : savedSecretOperationAdmissionReason(resolved.status),
      params.requirementName,
      resolved.status === 'ready' ? undefined : resolved.failureCause,
    );
  }
  return null;
}

/** Refuses a Preset's required secret that has no Saved Secret and that the starter's own Machine lacks. */
export function assertRequiredMachineSecrets(names: readonly string[], machineEnvironment: NodeJS.ProcessEnv | undefined): void {
  for (const name of names) {
    const { kind } = resolveProfileSecretRequirementSourceV1({ savedReference: undefined, required: true,
      machineEnvironmentReady: isProfileSecretEnvironmentValuePresent(machineEnvironment?.[name]) });
    if (kind === 'missing') throw attachLaunchSecretReferenceOverlayProviderError(new LaunchSecretReferenceOverlayError('reference_missing', name));
  }
}

export type SecretReferenceOverlayEnvironmentInput = Readonly<{
  accountSettings: Readonly<Record<string, unknown>>;
  settingsSecretsReadKeys: readonly Uint8Array[];
  savedSecretResources?: readonly SavedSecretCatalogResourceInputV1[];
  savedSecretMaterializer: SecretReferenceBindingMaterializer | null;
  secretReferenceOverlay: SecretReferenceOverlayV1;
}>;

/** Generic value-free one-launch binding owner; it imports no Profile/network reader. */
export function resolveSecretReferenceOverlayEnvironment(params: SecretReferenceOverlayEnvironmentInput): Readonly<Record<string, string>> {
  const materializer = params.savedSecretMaterializer;
  const environment: Record<string, string> = Object.create(null);
  for (const requirementName of listSecretReferenceOverlayV1BindingNames(params.secretReferenceOverlay)) {
    if (!materializer) throw new LaunchSecretReferenceOverlayError('reference_unavailable', requirementName);
    const binding = readSecretReferenceOverlayV1Reference(params.secretReferenceOverlay, requirementName)!;
    // A shared one without a revision comes from the Run's Preset, which means the current one, as in a Session start.
    environment[requirementName] = materializeSavedSecretReferenceBinding({ requirementName, binding, materializer,
      exactReference: binding.revision !== undefined, required: true })!;
  }
  return Object.freeze(environment);
}

/** Materialize just the Preset bindings using the launch's admitted Account and native source. */
export async function readLaunchSecretReferenceOverlayEnvironment(params: Readonly<{
  resolveAccountSettingsSnapshot?: AccountSettingsSnapshotResolver;
  requesterOperation?: SavedSecretOperationContextV1;
  secretReferenceOverlay: SecretReferenceOverlayV1;
  signal?: AbortSignal;
  onAccountSnapshot?: (snapshot: ActiveAccountSettingsSnapshot) => void;
}>): Promise<Readonly<Record<string, string>>> {
  const {
    acquireSavedSecretMaterializerForOperation,
    readRequestedSavedSecretOperationReferences,
    readSavedSecretMaterializerForOperation,
    SavedSecretOperationAdmissionError,
  } = await import('./savedSecretCatalogRead');
  const { resolveAccountSettingsSnapshot, requesterOperation, secretReferenceOverlay, signal } = params;
  try {
    let snapshot;
    let materializer;
    if (requesterOperation) {
      const expectedScopeKey = requesterOperation.readSnapshot()?.scopeKey;
      if (!expectedScopeKey) throw new LaunchSecretReferenceOverlayError('reference_unavailable', 'launch');
      ({ snapshot, materializer } = await runWithServerHttpBaseUrl(requesterOperation.serverHttpBaseUrl,
        () => readSavedSecretMaterializerForOperation({
          expectedScopeKey, operationContext: requesterOperation, secretReferenceOverlay, signal,
        })));
    } else {
      snapshot = await resolveAccountSettingsSnapshot?.({ secretReferenceOverlay, signal });
      if (!snapshot) throw new LaunchSecretReferenceOverlayError('reference_unavailable', 'launch');
      params.onAccountSnapshot?.(snapshot);
      const operationContext = resolveAccountSettingsSnapshot?.readOperationContext?.() ?? undefined;
      // Readers that hand back a detached snapshot without Account custody can only open its inline material.
      const detachedSnapshot = !operationContext && snapshot !== getActiveAccountSettingsSnapshot();
      materializer = await acquireSavedSecretMaterializerForOperation({
        snapshot, operationContext, signal,
        references: readRequestedSavedSecretOperationReferences({ secretReferenceOverlay }),
        secretSources: operationContext?.secretSources ?? resolveAccountSettingsSnapshot?.savedSecretSources,
        ...(detachedSnapshot ? { sourceKind: 'inline', isCurrent: () => true } : {}),
      });
    }
    return resolveSecretReferenceOverlayEnvironment({
      accountSettings: snapshot.settings,
      settingsSecretsReadKeys: snapshot.settingsSecretsReadKeys,
      savedSecretResources: snapshot.savedSecretResources,
      savedSecretMaterializer: materializer,
      secretReferenceOverlay,
    });
  } catch (error) {
    if (error instanceof LaunchSecretReferenceOverlayError || error instanceof SavedSecretOperationAdmissionError) {
      attachLaunchSecretReferenceOverlayProviderError(error);
    }
    throw error;
  }
}

export type ProjectSecretReferenceEnvironmentInput = Omit<
  SecretReferenceOverlayEnvironmentInput, 'secretReferenceOverlay' | 'savedSecretMaterializer'
> & Readonly<{
  requirements: readonly (Pick<EnvVarRequirement, 'name'> & Partial<Pick<EnvVarRequirement, 'kind' | 'required'>>)[];
  savedSecretMaterializer: SavedSecretMaterializerV1 | null;
  secretReferenceOverlay?: SecretReferenceOverlayV1;
}>;

export function isProjectSecretRequirement(requirement: Partial<Pick<EnvVarRequirement, 'kind'>>): boolean {
  return (requirement.kind ?? 'secret') === 'secret';
}

/** Required project secret names, shared by launch materializers without exposing values. */
export function listMissingProjectSecretRequirements(
  requirements: ProjectSecretReferenceEnvironmentInput['requirements'],
  availableSecretNames: ReadonlySet<string>,
): string[] {
  return [...new Set(requirements.filter(requirement => isProjectSecretRequirement(requirement)
    && requirement.required !== false && !availableSecretNames.has(requirement.name)).map(requirement => requirement.name))];
}

export function assertProjectSecretReferenceRequirements(
  requirements: ProjectSecretReferenceEnvironmentInput['requirements'],
  overlay: SecretReferenceOverlayV1 | undefined,
): void {
  if (!overlay) return;
  const declared = new Set(requirements.filter(isProjectSecretRequirement).map(requirement => requirement.name));
  for (const name of listSecretReferenceOverlayV1BindingNames(overlay)) {
    if (!declared.has(name)) throw Object.assign(new LaunchSecretReferenceOverlayError('undeclared_requirement', name), {
      code: 'project_environment_binding_unavailable',
    });
  }
}

/** The exact binding and required-name owners share the same review for setup and native effects. */
export function readProjectSecretReferenceEnvironment(params: ProjectSecretReferenceEnvironmentInput) {
  assertProjectSecretReferenceRequirements(params.requirements, params.secretReferenceOverlay);
  const environment = params.secretReferenceOverlay
    ? resolveSecretReferenceOverlayEnvironment({ ...params, secretReferenceOverlay: params.secretReferenceOverlay })
    : Object.freeze({});
  const missingRequiredNames = listMissingProjectSecretRequirements(params.requirements, new Set(Object.keys(environment)));
  return { environment, missingRequiredNames };
}

export function resolveProjectSecretReferenceEnvironment(params: ProjectSecretReferenceEnvironmentInput): Readonly<Record<string, string>> {
  const { environment, missingRequiredNames } = readProjectSecretReferenceEnvironment(params);
  if (missingRequiredNames.length > 0) throw new LaunchSecretReferenceOverlayError('reference_missing', missingRequiredNames[0]!);
  return environment;
}
