import { SecretReferenceOverlayV1Schema, type SecretReferenceOverlayV1 } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import type { AIBackendProfile } from '@happier-dev/protocol/profiles/backendProfileSchema';
import type { SavedSecretReferenceResolution } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { resolveStrictProfileSecretSource } from '@/utils/secrets/strictProfileSecretSource';

export type StrictV2ProfileSecretReadiness =
    | Readonly<{ ok: true; secretReferenceOverlay?: SecretReferenceOverlayV1 }>
    | Readonly<{ ok: false; reason: 'secret_requirement_unsatisfied'; names: readonly string[] }>
    | Readonly<{ ok: false; reason: 'saved_secret_selection_unavailable' }>
    | Readonly<{ ok: false; reason: 'session_only_secret_not_representable' }>;

/**
 * Validates the UI's Profile secret choices without opening secret material.
 *
 * The stable Profile id remains the persisted/default binding owner. A saved
 * selection that differs from that binding is projected as the value-free
 * one-launch overlay; secret material never leaves the daemon materializer.
 */
export function resolveStrictV2ProfileSecretReadiness(input: Readonly<{
    profile: AIBackendProfile;
    defaultBindings?: Readonly<Record<string, string>> | null;
    selectedSecretIds?: Readonly<Record<string, string | null | undefined>> | null;
    sessionOnlyValues?: Readonly<Record<string, string | null | undefined>> | null;
    machineEnvReadyByName?: Readonly<Record<string, boolean | null | undefined>> | null;
    /** A preview may refuse only on a settled absence, without opening a reference. */
    observedOnly?: boolean;
    resolveSavedSecretReference: (ref: string) => SavedSecretReferenceResolution;
}>): StrictV2ProfileSecretReadiness {
    if (Object.values(input.sessionOnlyValues ?? {}).some((value) => (
        typeof value === 'string' && value.length > 0
    ))) {
        return { ok: false, reason: 'session_only_secret_not_representable' };
    }

    const missingNames: string[] = [];
    const overlayBindings: Record<string, { ref: string; revision?: number }> = {};
    for (const requirement of input.profile.envVarRequirements ?? []) {
        if ((requirement.kind ?? 'secret') !== 'secret') continue;
        const { source, selectedRef, defaultRef } = resolveStrictProfileSecretSource({
            selectedReference: input.selectedSecretIds?.[requirement.name],
            defaultReference: input.defaultBindings?.[requirement.name],
            machineEnvironmentReady: input.machineEnvReadyByName?.[requirement.name] === true,
            required: requirement.required === true,
        });
        if (source.kind === 'saved_reference') {
            // Once absence is the first refusal, collect the other absent environment keys.
            if (missingNames.length > 0) continue;
            const resolution = input.resolveSavedSecretReference(source.reference);
            if (resolution.status !== 'ready') {
                if (input.observedOnly && (resolution.kind !== 'shared_resource'
                    || (resolution.status !== 'deleted' && resolution.status !== 'access_removed'))) continue;
                return { ok: false, reason: 'saved_secret_selection_unavailable' };
            }
            if (selectedRef && selectedRef !== defaultRef) {
                if (resolution.kind === 'shared_resource') {
                    if (!Number.isSafeInteger(resolution.revision) || (resolution.revision ?? 0) < 1) {
                        return { ok: false, reason: 'saved_secret_selection_unavailable' };
                    }
                    overlayBindings[requirement.name] = {
                        ref: selectedRef,
                        revision: resolution.revision!,
                    };
                } else {
                    overlayBindings[requirement.name] = { ref: selectedRef };
                }
            }
            continue;
        }
        if (source.kind === 'missing'
            && (!input.observedOnly || input.machineEnvReadyByName?.[requirement.name] === false)) {
            if (!input.observedOnly) return { ok: false, reason: 'secret_requirement_unsatisfied', names: [requirement.name] };
            missingNames.push(requirement.name);
        }
    }
    if (missingNames.length > 0) return { ok: false, reason: 'secret_requirement_unsatisfied', names: missingNames };
    if (Object.keys(overlayBindings).length === 0) return { ok: true };
    return {
        ok: true,
        secretReferenceOverlay: SecretReferenceOverlayV1Schema.parse({
            v: 1,
            bindings: overlayBindings,
        }),
    };
}
