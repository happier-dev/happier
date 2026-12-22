import { capturePresetSecretBindingsV1, type AdmittedPresetSecretBindingsV1 } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import { isProfileSecretEnvironmentValuePresent, resolveProfileSecretRequirementSourceV1 } from '@happier-dev/protocol/profiles/profileRequirements';
import type { AIBackendProfile, LaunchProfileV2, AiLaunchProfileSourceV1, SecretReferenceOverlayV1 } from '@happier-dev/protocol';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

import { readProfilesFromAccountSettings } from '@/settings/profiles/readProfilesFromAccountSettings';
import {
  type SavedSecretCatalogResourceInputV1,
  type SavedSecretMaterializerV1,
} from '@/settings/secrets/savedSecretCatalog';
import { readSavedSecretMaterializerForOperation, SavedSecretOperationAdmissionError, type SavedSecretCatalogRefreshInputV1 } from '@/settings/secrets/savedSecretCatalogRead';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { LaunchSecretReferenceOverlayError, materializeSavedSecretReferenceBinding } from '@/settings/secrets/secretReferenceOverlay';
export { LaunchSecretReferenceOverlayError, createLaunchSecretReferenceOverlayProviderErrorV1, resolveSecretReferenceOverlayEnvironment, resolveProjectSecretReferenceEnvironment } from '@/settings/secrets/secretReferenceOverlay';
export type { LaunchSecretReferenceOverlayFailureReasonV1 } from '@/settings/secrets/secretReferenceOverlay';

export class ForegroundProfileSecretRecoveryRequiredError extends Error {
  readonly requirementNames: readonly string[];

  constructor(requirementNames: readonly string[]) {
    super('Foreground Profile saved-secret recovery requires new foreground input');
    this.name = 'ForegroundProfileSecretRecoveryRequiredError';
    this.requirementNames = Object.freeze([...requirementNames]);
  }
}

type ForegroundSecretSelection = Readonly<{
  profile: (AIBackendProfile | LaunchProfileV2) & AiLaunchProfileSourceV1;
  accountSettings: Readonly<Record<string, unknown>>;
  secretReferenceOverlay?: SecretReferenceOverlayV1;
}>;

/** The predecessor may still keep bindings in Account settings. Open them before acquisition. */
export function captureLaunchProfileSecretBindings(params: ForegroundSecretSelection | Readonly<{
  profile: ForegroundSecretSelection['profile'];
  retainedBindings?: Readonly<Record<string, string>>;
  secretReferenceOverlay?: SecretReferenceOverlayV1;
}>): AdmittedPresetSecretBindingsV1 {
  const { profile } = params;
  const bindings = profile.enabled !== undefined || profile.profileRecordRevision !== undefined
    ? profile.secretBindings
    : { ...profile.secretBindings, ...('accountSettings' in params
      ? readProfilesFromAccountSettings(params.accountSettings).secretBindingsByProfileId[profile.id]
      : params.retainedBindings) };
  const captured = capturePresetSecretBindingsV1({
    requirements: profile.envVarRequirements,
    bindings,
    overlay: params.secretReferenceOverlay,
  });
  if (!captured.ok) throw new LaunchSecretReferenceOverlayError('undeclared_requirement', captured.requirementName);
  return captured.admitted;
}

export function resolveEffectiveLaunchProfileSecretBindings(params: ForegroundSecretSelection) {
  return captureLaunchProfileSecretBindings(params).bindings;
}

export function readForegroundProfileRequiredSecretNamesMissingBinding(
  { requirements, bindings }: AdmittedPresetSecretBindingsV1,
): readonly string[] {
  return requirements
    .filter(requirement => requirement.required && !Object.hasOwn(bindings, requirement.name))
    .map(requirement => requirement.name);
}

function materializeLaunchProfileSavedSecretEnvironment(
  params: Readonly<{
    admitted: AdmittedPresetSecretBindingsV1;
    machineEnvironment?: NodeJS.ProcessEnv;
    foregroundSatisfiedSecretRequirementNames: readonly string[];
    savedSecretMaterializer: SavedSecretMaterializerV1 | null;
    /** Foreground admission alone needs to prompt for an unbound required secret. */
    requireEveryRequiredBinding?: boolean;
  }>,
): Readonly<Record<string, string>> {
  const { requirements: secretRequirements, bindings: effectiveBindings, exactNames } = params.admitted;
  const secretRequirementNames = new Set(
    secretRequirements.map((requirement) => requirement.name),
  );
  const foregroundNames = new Set(
    params.foregroundSatisfiedSecretRequirementNames,
  );
  if (
    foregroundNames.size
      !== params.foregroundSatisfiedSecretRequirementNames.length
    || [...foregroundNames].some((name) => !secretRequirementNames.has(name))
  ) {
    throw new Error(
      'Foreground Profile secret satisfaction must contain unique canonical requirement names',
    );
  }
  const overlayNames = new Set(exactNames);
  const materializer = params.savedSecretMaterializer;
  const overlay: Record<string, string> = {};
  const recoveryRequirementNames: string[] = [];

  for (const requirement of secretRequirements) {
    if (foregroundNames.has(requirement.name)) {
      continue;
    }
    const source = resolveProfileSecretRequirementSourceV1({
      savedReference: Object.hasOwn(effectiveBindings, requirement.name) ? effectiveBindings[requirement.name] : undefined,
      machineEnvironmentReady: isProfileSecretEnvironmentValuePresent(params.machineEnvironment?.[requirement.name]),
      required: requirement.required,
    });
    if (source.kind !== 'saved_reference') {
      if (source.kind === 'missing' && params.requireEveryRequiredBinding !== true) {
        throw new LaunchSecretReferenceOverlayError('reference_missing', requirement.name);
      }
      continue;
    }
    const isOverlayBinding = overlayNames.has(requirement.name);
    if (!materializer) throw new LaunchSecretReferenceOverlayError('reference_unavailable', requirement.name);
    const resolvedValue = materializeSavedSecretReferenceBinding({
      requirementName: requirement.name,
      binding: source.reference,
      materializer,
      exactReference: isOverlayBinding,
      required: requirement.required && params.requireEveryRequiredBinding !== true,
    });
    if (resolvedValue !== null) {
      overlay[requirement.name] = resolvedValue;
      continue;
    }
    if (requirement.required && params.requireEveryRequiredBinding === true) {
      recoveryRequirementNames.push(requirement.name);
    }
  }

  if (recoveryRequirementNames.length > 0) {
    throw new ForegroundProfileSecretRecoveryRequiredError(
      recoveryRequirementNames,
    );
  }

  return Object.freeze(overlay);
}

/** Acquire admitted Saved Secret references under the original requester's Account. */
export async function resolveLaunchProfileSavedSecretEnvironment(
  params: Readonly<{
    foregroundSatisfiedSecretRequirementNames: readonly string[];
    /** Only the admitted requester's own Machine environment, supplied by the launch owner. */
    machineEnvironment?: NodeJS.ProcessEnv;
    expectedScopeKey: string;
    operationContext?: SavedSecretOperationContextV1;
    secretSources: SavedSecretCatalogRefreshInputV1['secretSources'];
    signal?: AbortSignal;
  }> & (Readonly<{ admitted: AdmittedPresetSecretBindingsV1 }> | (ForegroundSecretSelection & Readonly<{
    settingsSecretsReadKeys: readonly Uint8Array[];
    savedSecretResources?: readonly SavedSecretCatalogResourceInputV1[];
  }>)),
): Promise<Readonly<Record<string, string>>> {
  const admitted = 'admitted' in params ? params.admitted : captureLaunchProfileSecretBindings(params);
  const requiredNames = new Set(admitted.requirements.filter(requirement => requirement.required).map(requirement => requirement.name));
  const exactNames = new Set(admitted.exactNames);
  const { bindings } = admitted;
  const demanded = Object.entries(bindings).filter(([name]) =>
    !params.foregroundSatisfiedSecretRequirementNames.includes(name));
  if (demanded.length === 0) {
    params.signal?.throwIfAborted();
    return materializeLaunchProfileSavedSecretEnvironment({
      admitted,
      machineEnvironment: params.machineEnvironment,
      foregroundSatisfiedSecretRequirementNames: params.foregroundSatisfiedSecretRequirementNames,
      savedSecretMaterializer: null,
    });
  }
  const { materializer } = await readSavedSecretMaterializerForOperation({
    expectedScopeKey: params.expectedScopeKey,
    references: demanded.map(([name, binding]) => ({ ...binding, required: requiredNames.has(name) || exactNames.has(name) })),
    operationContext: params.operationContext,
    secretSources: params.secretSources,
    signal: params.signal,
  }).catch((error: unknown) => {
    params.signal?.throwIfAborted();
    const name = error instanceof SavedSecretOperationAdmissionError
      ? demanded.find(([, binding]) => binding.ref === error.reference)?.[0] : undefined;
    throw new LaunchSecretReferenceOverlayError(
      error instanceof SavedSecretOperationAdmissionError ? error.reason : 'reference_unavailable',
      name ?? demanded[0]?.[0] ?? '',
      error instanceof SavedSecretOperationAdmissionError
        ? error.failureCause
        : projectActionFailureCauseV1(error, 'profiles.saved_secret_acquire'),
    );
  });
  params.signal?.throwIfAborted();
  return materializeLaunchProfileSavedSecretEnvironment({
    admitted,
    machineEnvironment: params.machineEnvironment,
    foregroundSatisfiedSecretRequirementNames: params.foregroundSatisfiedSecretRequirementNames,
    savedSecretMaterializer: materializer,
  });
}

export function resolveForegroundProfileSavedSecretEnvironment(
  params: Readonly<{
    foregroundSatisfiedSecretRequirementNames: readonly string[];
    savedSecretMaterializer: SavedSecretMaterializerV1 | null;
  }> & (Readonly<{ admitted: AdmittedPresetSecretBindingsV1 }> | (ForegroundSecretSelection & Readonly<{
    settingsSecretsReadKeys: readonly Uint8Array[];
    savedSecretResources?: readonly SavedSecretCatalogResourceInputV1[];
    isCurrent?: () => boolean;
  }>)),
): Readonly<Record<string, string>> {
  return materializeLaunchProfileSavedSecretEnvironment({
    admitted: 'admitted' in params ? params.admitted : captureLaunchProfileSecretBindings(params),
    foregroundSatisfiedSecretRequirementNames: params.foregroundSatisfiedSecretRequirementNames,
    savedSecretMaterializer: params.savedSecretMaterializer,
    requireEveryRequiredBinding: true,
  });
}
