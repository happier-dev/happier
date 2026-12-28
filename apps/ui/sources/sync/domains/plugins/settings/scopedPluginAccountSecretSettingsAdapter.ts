import { applyAccountSettingsSavedSecretMutation, eraseAccountSettingsPluginSecretBindings, resolveAccountSettingsPluginSecretBinding, resolveAccountSettingsPluginSecret, listUnreferencedPluginCreatedSecretResources } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';

import { log } from '@/log';

import type {
    ScopedPluginSettingsAccountTarget,
    ScopedPluginSettingsAdapter,
    ScopedPluginSettingsField,
    ScopedPluginSettingsReadInput,
    ScopedPluginSettingsReadResult,
    ScopedPluginSettingsWriteInput,
    ScopedPluginSettingsWriteResult,
} from './scopedPluginSettingsAdapter';

export type AccountPluginSecretSettingsSnapshot = Readonly<{
    /** The Account Settings CAS version that protects every binding and SavedSecret. */
    revision: number;
    /** Raw Account Settings are consumed only by the Protocol custody owner. */
    settings: Readonly<Record<string, unknown>>;
}>;

export type AccountPluginSecretSettingsWriteResult =
    | Readonly<{ status: 'applied'; revision: number; snapshot: AccountPluginSecretSettingsSnapshot | null }>
    | Readonly<{ status: 'conflict'; snapshot: AccountPluginSecretSettingsSnapshot | null }>
    /** A one-shot write may have applied; this contains the owner's sole safe readback. */
    | Readonly<{ status: 'outcomeUnknown'; snapshot: AccountPluginSecretSettingsSnapshot | null }>
    | Readonly<{ status: 'unavailable' }>;

/**
 * A Settings-owned erase result intentionally exposes no raw Settings,
 * bindings, or SavedSecret identity to a cross-domain coordinator.
 */
export type AccountPluginSecretSettingsEraseResult =
    | Readonly<{ status: 'completed'; changed: boolean; cleanup?: 'incomplete' }>
    | Readonly<{ status: 'conflict' }>
    | Readonly<{ status: 'outcomeUnknown' }>
    | Readonly<{ status: 'unavailable' }>;

/**
 * The Account Settings engine owns envelope crypto, CAS, persistence, and
 * active-account currentness. This narrow boundary supplies its current raw
 * snapshot to the Protocol SavedSecret owner; it never exposes that snapshot
 * to a plugin Settings renderer.
 */
export type AccountPluginSecretSettingsBoundary = Readonly<{
    createResource?(input: Readonly<{ name: string; value: string }>): Promise<string>;
    deleteResource?(ref: string): Promise<void>;
    readSnapshot(input: Readonly<{
        target: ScopedPluginSettingsAccountTarget;
    }>): AccountPluginSecretSettingsSnapshot | null;
    writeOnce(input: Readonly<{
        target: ScopedPluginSettingsAccountTarget;
        expectedRevision: number;
        mutate(settings: Readonly<Record<string, unknown>>): Record<string, unknown>;
    }>): Promise<AccountPluginSecretSettingsWriteResult>;
}>;

/** Report resource cleanup separately from the settled Settings mutation. */
export async function cleanupAccountPluginSecretResources(
    references: readonly string[],
    deleteResource: AccountPluginSecretSettingsBoundary['deleteResource'],
): Promise<Readonly<{ cleanup?: 'incomplete' }>> {
    let failed = false;
    for (const ref of references) {
        try {
            if (!deleteResource) throw new Error('plugin_secret_resource_cleanup_unavailable');
            await deleteResource(ref);
        } catch {
            failed = true;
            log.log('[pluginSettings] plugin_secret_resource_cleanup_unavailable');
        }
    }
    return failed ? { cleanup: 'incomplete' } : {};
}

/**
 * Remove every Account SavedSecret binding owned by one plugin through the
 * already-captured Settings boundary. The Protocol owner computes the entire
 * next Settings document once; a version conflict is surfaced to the caller
 * rather than recomputed or replayed against a later Account snapshot.
 */
export async function eraseAccountPluginSecretSettingsBindings(params: Readonly<{
    boundary: AccountPluginSecretSettingsBoundary;
    target: ScopedPluginSettingsAccountTarget;
    pluginId: string;
}>): Promise<AccountPluginSecretSettingsEraseResult> {
    const before = params.boundary.readSnapshot({ target: params.target });
    if (!before) return { status: 'unavailable' };
    try {
        const erased = eraseAccountSettingsPluginSecretBindings(before.settings, params.pluginId);
        // Retrying a successfully completed erase is safe: there is no
        // Settings mutation left to submit and no competing writer is started.
        if (erased.removedBindingCount === 0) {
            return { status: 'completed', changed: false };
        }
        const result = await params.boundary.writeOnce({
            target: params.target,
            expectedRevision: before.revision,
            // The Protocol result belongs to this exact CAS baseline. Do not
            // recompute the erase from a later raw document inside the writer.
            mutate: () => ({ ...erased.settings }),
        });
        if (result.status === 'applied') {
            const cleanup = await cleanupAccountPluginSecretResources(
                listUnreferencedPluginCreatedSecretResources(before.settings, erased.settings),
                params.boundary.deleteResource,
            );
            return { status: 'completed', changed: true, ...cleanup };
        }
        if (result.status === 'outcomeUnknown') return { status: 'outcomeUnknown' };
        return result.status === 'conflict'
            ? { status: 'conflict' }
            : { status: 'unavailable' };
    } catch {
        return { status: 'unavailable' };
    }
}

function unavailable(reason: 'transport' | 'scope-mismatch' | 'target-mismatch') {
    return { status: 'unavailable' as const, reason };
}

function isWriteIntentCurrent(input: ScopedPluginSettingsWriteInput): boolean {
    try {
        return !input.isCurrent || input.isCurrent();
    } catch {
        return false;
    }
}

function isAccountSecretInput(input: ScopedPluginSettingsReadInput): input is ScopedPluginSettingsReadInput & Readonly<{
    scope: Readonly<{ kind: 'account' }>;
    target: ScopedPluginSettingsAccountTarget;
}> {
    return input.scope.kind === 'account'
        && input.target.kind === 'account'
        && input.target.serverIdentityId.trim().length > 0
        && input.fields.every((field) => field.redacted);
}

function secretName(pluginId: string, fieldId: string): string {
    const name = `Plugin ${pluginId} secret ${fieldId}`;
    return name.length <= 100 ? name : name.slice(0, 100);
}

export function projectAccountPluginSecretSettingsSnapshot(input: ScopedPluginSettingsReadInput, snapshot: AccountPluginSecretSettingsSnapshot): ScopedPluginSettingsReadResult {
    if (!isAccountSecretInput(input)) return unavailable('scope-mismatch');
    const secretStates: Record<string, 'configured' | 'missing'> = {};
    try {
        for (const field of input.fields) {
            secretStates[field.key] = resolveAccountSettingsPluginSecretBinding(snapshot.settings, {
                pluginId: input.pluginId,
                localId: field.key,
            }) ? 'configured' : 'missing';
        }
    } catch {
        return unavailable('transport');
    }
    return {
        status: 'ready',
        snapshot: {
            scope: { kind: 'account' },
            target: input.target,
            revision: { kind: 'account-secret', value: snapshot.revision },
            // A token never crosses this presentation boundary. Consumers only
            // receive per-field configured/missing facts below.
            values: {},
            secretStates,
        },
    };
}

/**
 * A rejected one-shot SavedSecret mutation may safely expose the current
 * redacted snapshot, but it must remain observably distinct from success.
 */
function projectSecretConflict(
    input: ScopedPluginSettingsReadInput,
    snapshot: AccountPluginSecretSettingsSnapshot,
): ScopedPluginSettingsWriteResult {
    const projected = projectAccountPluginSecretSettingsSnapshot(input, snapshot);
    if (projected.status !== 'ready') return { status: 'conflict' };
    return { status: 'conflict', snapshot: projected.snapshot };
}

function fieldIsDeclaredSecret(fieldId: string, fields: readonly ScopedPluginSettingsField[]): boolean {
    return fields.some((field) => field.redacted && field.key === fieldId);
}

function isSupportedAccountSecretMutation(input: ScopedPluginSettingsWriteInput): boolean {
    const mutation = input.mutation;
    if (mutation.kind === 'set' || mutation.kind === 'delete' || mutation.kind === 'unbind') return true;
    return mutation.kind === 'bind' && mutation.savedSecretId.trim().length > 0;
}

/**
 * Build the Account-only Settings adapter for fields declared as secrets.
 * It delegates binding integrity and replacement/removal cleanup to the one
 * Protocol SavedSecret mutation owner. It intentionally shares no writer or
 * reader with the Account plugin-settings record adapter.
 */
export function createAccountPluginSecretSettingsAdapter(
    boundary: AccountPluginSecretSettingsBoundary,
): ScopedPluginSettingsAdapter {
    async function read(input: ScopedPluginSettingsReadInput): Promise<ScopedPluginSettingsReadResult> {
        if (!isAccountSecretInput(input)) return unavailable('scope-mismatch');
        const snapshot = boundary.readSnapshot({ target: input.target });
        return snapshot ? projectAccountPluginSecretSettingsSnapshot(input, snapshot) : unavailable('transport');
    }

    return Object.freeze({
        read,
        async write(input: ScopedPluginSettingsWriteInput): Promise<ScopedPluginSettingsWriteResult> {
            if (!isAccountSecretInput(input)) return unavailable('scope-mismatch');
            if (input.expectedRevision.kind !== 'account-secret') return unavailable('target-mismatch');
            if (!fieldIsDeclaredSecret(input.fieldId, input.fields)) return unavailable('scope-mismatch');
            if (!isSupportedAccountSecretMutation(input)) return unavailable('scope-mismatch');
            const requestedSecretValue = input.mutation.kind === 'set'
                ? input.mutation.value
                : null;
            if (input.mutation.kind === 'set' && typeof requestedSecretValue !== 'string') {
                return unavailable('scope-mismatch');
            }

            if (!isWriteIntentCurrent(input)) return unavailable('transport');
            const before = boundary.readSnapshot({ target: input.target });
            if (!before) return unavailable('transport');
            // Present-user replacement submits directly, so its CAS starts at
            // this live snapshot. Action-routed edits supply an admitted revision.
            if (input.mutation.kind !== 'set' && before.revision !== input.expectedRevision.value) {
                return projectSecretConflict(input, before);
            }

            // A one-shot Account Settings mutation is never replayed after a
            // conflict. Allocate replacement metadata once before it crosses
            // that CAS boundary so the admitted mutation is stable as well.
            try {
                const existingBinding = resolveAccountSettingsPluginSecretBinding(before.settings, {
                    pluginId: input.pluginId,
                    localId: input.fieldId,
                });
                if ((input.mutation.kind === 'delete' || input.mutation.kind === 'unbind') && !existingBinding) {
                    return projectAccountPluginSecretSettingsSnapshot(input, before);
                }
                if (!isWriteIntentCurrent(input)) return unavailable('transport');
                if (typeof requestedSecretValue === 'string' && !boundary.createResource) return unavailable('transport');
                const replacementRef = typeof requestedSecretValue === 'string'
                    ? await boundary.createResource!({ name: secretName(input.pluginId, input.fieldId), value: requestedSecretValue })
                    : null;
                if (!isWriteIntentCurrent(input)) return unavailable('transport');
                let producedSettings: Record<string, unknown> | null = null;
                const result = await boundary.writeOnce({
                    target: input.target,
                    expectedRevision: before.revision,
                    mutate: (settings) => {
                        if (!isWriteIntentCurrent(input)) throw new Error('plugin_settings_target_not_current');
                        const binding = resolveAccountSettingsPluginSecretBinding(settings, {
                            pluginId: input.pluginId,
                            localId: input.fieldId,
                        });
                        const parsedBinding = binding
                            ? parseSavedSecretRefV1(binding.savedSecretId)
                            : null;
                        const resolved = parsedBinding?.kind === 'personal'
                            ? resolveAccountSettingsPluginSecret(settings, {
                                pluginId: input.pluginId,
                                localId: input.fieldId,
                            })
                            : null;
                        const expectedSecretId = binding?.savedSecretId ?? null;
                        const expectedSecretUpdatedAt = resolved?.secret.updatedAt ?? null;
                        const target = { pluginId: input.pluginId, localId: input.fieldId };
                        const mutation = replacementRef !== null
                            ? {
                                kind: 'replacePluginSecret' as const,
                                target,
                                expectedSecretId,
                                expectedSecretUpdatedAt,
                                secretId: replacementRef,
                            }
                            : input.mutation.kind === 'bind'
                                ? {
                                    kind: 'bindPluginSecret' as const,
                                    target,
                                    expectedSecretId,
                                    expectedSecretUpdatedAt,
                                    secretId: input.mutation.savedSecretId,
                                }
                                : input.mutation.kind === 'unbind'
                                    ? {
                                        kind: 'unbindPluginSecret' as const,
                                        target,
                                        expectedSecretId: binding!.savedSecretId,
                                        expectedSecretUpdatedAt,
                                    }
                                    : {
                                        kind: 'removePluginSecret' as const,
                                        target,
                                        expectedSecretId: binding!.savedSecretId,
                                        expectedSecretUpdatedAt,
                                    };
                        producedSettings = applyAccountSettingsSavedSecretMutation(settings, mutation).settings;
                        return producedSettings;
                    },
                });
                if (!isWriteIntentCurrent(input)) {
                    if (result.status === 'applied') return { status: 'applied', revision: { kind: 'account-secret', value: result.revision } };
                    if (result.status === 'outcomeUnknown') return { status: 'outcomeUnknown' };
                    if (result.status === 'conflict') return { status: 'conflict' };
                    return unavailable('transport');
                }
                if (result.status === 'unavailable') return unavailable('transport');
                if (result.status === 'conflict') {
                    const conflict = result.snapshot ? projectSecretConflict(input, result.snapshot) : { status: 'conflict' as const };
                    const cleanup = await cleanupAccountPluginSecretResources(replacementRef ? [replacementRef] : [], boundary.deleteResource);
                    return { ...conflict, ...cleanup };
                }
                if (result.status === 'outcomeUnknown') {
                    if (!result.snapshot) return { status: 'outcomeUnknown' };
                    const projected = projectAccountPluginSecretSettingsSnapshot(input, result.snapshot);
                    return projected.status === 'ready'
                        ? { status: 'outcomeUnknown', snapshot: projected.snapshot }
                        : { status: 'outcomeUnknown' };
                }
                const projected = result.snapshot ? projectAccountPluginSecretSettingsSnapshot(input, result.snapshot) : null;
                // Unbinding leaves the Saved Secret with its owner.
                const released = producedSettings && input.mutation.kind !== 'unbind'
                    ? listUnreferencedPluginCreatedSecretResources(before.settings, producedSettings)
                    : [];
                const cleanup = await cleanupAccountPluginSecretResources(released, boundary.deleteResource);
                return projected?.status === 'ready'
                    ? { ...projected, ...cleanup }
                    : { status: 'applied', revision: { kind: 'account-secret', value: result.revision }, ...cleanup };
            } catch {
                return unavailable('transport');
            }
        },
    });
}
