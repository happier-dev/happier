import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { SavedSecretUnreadableReferencesWarningV1 } from '@happier-dev/cli-common/machines/managed';
import type { ManagedMachinePresetSavedSecretUseV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { formatSavedSecretCatalogReferenceV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { listAccountSettingsSavedSecretReferences, type AccountSettingsSavedSecretReference, type SavedSecretUnreadableImportV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import { SharedSavedSecretDeleteOutputV1AnswerSchema, SavedSecretResourceMaterialSelectionV1Schema, SavedSecretResourceActionErrorV1Schema, SHARED_SAVED_SECRET_ACTION_PATHS_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import type { ManagedResourceDependencyV1, ManagedResourceDispositionV1 } from '@happier-dev/protocol/machines/managed/managedDependencyV1';
import type { ConnectedAccountSavedSecretCleanupV1 } from '@happier-dev/protocol/connect/configurationActionsV1';

import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { readSavedSecretCatalogMetadataInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { readSavedSecretInUseReferences } from '@/sync/api/home/homeDomainActions';
import { requestHomeDomain } from '@/sync/api/home/homeServerActionTransport';

import { admitProfileAccount, withProfileAccount, type ProfileAccountContext } from '@/sync/api/account/apiProfileCatalog';
import { createActionExecuteFailureError, parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { applySavedSecretCatalogDeletion, refreshSavedSecretCatalog } from '@/sync/engine/settings/savedSecretCatalogEngine';
import { isTeamActionApprovalPendingError, runTeamAction, type HomeDomainFailure } from '@/sync/ops/teams/teamActionClient';
import { applySavedSecretUpgradeDiagnostics, getSavedSecretCatalogSnapshot, readSavedSecretCatalogDeletionRevision } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { captureSavedSecretReferenceStateInContext, projectSavedSecretResourceOperationError, projectSavedSecretResourceOperationFailure,
    readSavedSecretResourceApprovalFailure,
    type SavedSecretAdmittedMutationExecute, type SavedSecretResourceOperationResult } from './savedSecretResourceOperations';
import { resolveUiDeploymentBrokerCustody } from '@/sync/ops/connectedAccounts/connectedAccountBroker';
import { deploymentSavedSecretBrokerFailure, isSavedSecretAllowedForDeployments, openOwnedDeploymentSavedSecretBrokerEntry,
    prepareDeploymentSavedSecretBrokerWithdrawal, readSelectedDeploymentSavedSecret } from './deploymentSavedSecretBroker';
import { captureManagedMachinePresetSavedSecretReferencesInContext } from '@/sync/ops/machines/machinePresetCollectionClientImpl';

/** What the person should know before deleting: records that couldn't be checked, the presets whose cloud runs stop, and a key that deploys apps. */
export type SavedSecretDeletionFacts = Readonly<{
    warning?: SavedSecretUnreadableReferencesWarningV1;
    cloudRunsPresets: readonly ManagedMachinePresetSavedSecretUseV1[];
    brokerWithdrawalUnavailable?: true;
    allowedForDeployments?: true;
}>;

/** Deletion names current references rather than leaving their bindings dangling. */
export type SavedSecretResourceDeleteResult =
    | Readonly<{ ok: true }>
    | SavedSecretResourceDeleteFailure;

type SavedSecretResourceDeleteFailure = (
    | Exclude<SavedSecretResourceOperationResult, Readonly<{ ok: true }>>
    | Readonly<{ ok: false; reason: 'managed_resources_review_required'; resources: readonly ManagedResourceDependencyV1[] }>
    | Readonly<{ ok: false; reason: 'unreadable_references' }>
    | Readonly<{ ok: false; reason: 'in_use'; references: readonly AccountSettingsSavedSecretReference[] }>
) & Pick<Exclude<SavedSecretResourceOperationResult, Readonly<{ ok: true }>>, 'failure'>;
type SavedSecretDeleteOutput = Readonly<{ resourceId: string }>;

/** Both the private Action and shared Resource deletes consume the same refusal. */
export function projectSavedSecretResourceDeleteFailure(failure: HomeDomainFailure<string>,
    actionFailure?: ActionExecuteFailure,
    // The private Action carries the references its keyholder census read; the Home's own answer carries none.
    references: readonly AccountSettingsSavedSecretReference[] = readSavedSecretInUseReferences(failure.code, failure.details) ?? [],
): SavedSecretResourceDeleteFailure {
    if (failure.code === 'managed_resources_review_required') {
        const review = SavedSecretResourceActionErrorV1Schema.safeParse(failure.details);
        if (review.success && review.data.error === 'managed_resources_review_required') {
            return { ok: false, reason: 'managed_resources_review_required', resources: review.data.resources };
        }
    }
    if (failure.code === 'resource_in_use' || failure.code === 'in_use') {
        return { ...projectSavedSecretResourceOperationFailure(failure, actionFailure), reason: 'in_use', references };
    }
    return projectSavedSecretResourceOperationFailure(failure, actionFailure);
}

export async function deleteSavedSecretResource(params: Readonly<{
    scope: ServerAccountScope;
    resourceId: string;
    expectedRevision: number;
    /** Owner's current Account Settings version; the reference census reads at it. */
    expectedSettingsVersion?: number;
    revokedConnectionContext?: ProfileAccountContext;
    /** Automatic clean-up: the Home keeps the secret when it is shared with anybody (`in_use`). */
    onlyIfUnshared?: true;
    confirmedByPresentUser?: true;
    confirmedUnreadableReferences?: boolean;
    executeAdmittedMutation?: SavedSecretAdmittedMutationExecute;
    managedResourceDispositions?: readonly ManagedResourceDispositionV1[];
    /** Presents required census warnings and ordinary Action-policy confirmation. */
    confirmDeletion?: (facts: SavedSecretDeletionFacts) => Promise<boolean>;
    onApprovalSucceeded?: (value: SavedSecretDeleteOutput) => void | Promise<void>;
    /** The same owner-decoded result for immediate and Inbox-executed refusals. */
    onApprovalFailed?: (code: string, result: SavedSecretResourceDeleteFailure) => void;
}>): Promise<SavedSecretResourceDeleteResult> {
    const resourceRef = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: params.resourceId });
    try {
        const remove = async (context: ProfileAccountContext, accountMode: 'plain' | 'e2ee'): Promise<SavedSecretResourceDeleteResult> => {
            const confirmDeletion = params.confirmDeletion;
            let confirmation: Readonly<{ brokerWithdrawalUnavailable: boolean; accepted: Promise<boolean> }> | undefined;
            let allowedForDeployments = false;
            const attempt = async (expectedRevision: number, expectedSettingsVersion?: number, withdrawalRefused = false): Promise<SavedSecretResourceDeleteResult> => {
                const captured = await captureSavedSecretReferenceStateInContext(context, accountMode, { expectedSettingsVersion });
                if (!captured.ok) return captured;
                const { baseline, catalogs, referenceCensus } = captured;
                const readReferences = () => listAccountSettingsSavedSecretReferences(baseline.source.raw, resourceRef, catalogs);
                // The keyholder checks encrypted references. Home decides Plain references and current credentials.
                if (accountMode === 'e2ee') {
                    const references = readReferences();
                    if (references.length > 0) return { ok: false, reason: 'in_use', references };
                }
                context.assertCurrent();
                const opaquePresetReferences = context.serverIdentityId
                    ? await captureManagedMachinePresetSavedSecretReferencesInContext({
                        scope: params.scope,
                        homeId: context.serverIdentityId,
                        account: context,
                        resourceRef,
                    })
                    : { kind: 'unavailable' as const };
                if (opaquePresetReferences.kind === 'unavailable') return { ok: false, reason: 'unavailable' };
                const warning = opaquePresetReferences.warning;
                const cloudRunsPresets = opaquePresetReferences.presetUses.filter(use => use.cloudRuns);
                let brokerWithdrawalUnavailable = withdrawalRefused;
                let brokerWithdrawal: Awaited<ReturnType<typeof prepareDeploymentSavedSecretBrokerWithdrawal>> = null;
                if (!withdrawalRefused && SavedSecretResourceMaterialSelectionV1Schema.safeParse({ resourceId: params.resourceId, expectedRevision }).success) {
                    try {
                        const pin = { resourceId: params.resourceId, resourceRevision: expectedRevision, consent: null };
                        const entry = await readSelectedDeploymentSavedSecret(context, pin, context.invocationSignal).then(resource => {
                            allowedForDeployments = isSavedSecretAllowedForDeployments(resource);
                            return openOwnedDeploymentSavedSecretBrokerEntry(context, pin, resource, context.invocationSignal);
                        }).catch((error: unknown) => {
                            context.invocationSignal?.throwIfAborted();
                            context.assertCurrent();
                            if (parseActionExecuteFailure(error)?.errorCode === 'broker_signer_unavailable') throw error;
                            // Catalog metadata has no custody marker. If material cannot be read, Home
                            // checks the marker itself on the delete without a withdrawal or override.
                            return null;
                        });
                        if (entry) {
                            const custody = resolveUiDeploymentBrokerCustody(context, context.invocationSignal);
                            if (custody.kind === 'bound') {
                                brokerWithdrawal = await prepareDeploymentSavedSecretBrokerWithdrawal(custody.broker, entry);
                            }
                            brokerWithdrawalUnavailable = !brokerWithdrawal;
                        }
                    } catch (error) {
                        if (parseActionExecuteFailure(error)?.errorCode !== 'broker_signer_unavailable') {
                            return projectSavedSecretResourceOperationError(error);
                        }
                        brokerWithdrawalUnavailable = true;
                    }
                }
                const ask = confirmDeletion ? () => {
                    if (!confirmation || confirmation.brokerWithdrawalUnavailable !== brokerWithdrawalUnavailable) {
                        confirmation = { brokerWithdrawalUnavailable, accepted: confirmDeletion({
                            warning, cloudRunsPresets, ...(brokerWithdrawalUnavailable ? { brokerWithdrawalUnavailable: true } : {}),
                            ...(allowedForDeployments ? { allowedForDeployments: true } : {}),
                        }) };
                    }
                    return confirmation.accepted;
                } : undefined;
                if (warning && !params.confirmedUnreadableReferences) {
                    // The census owns uncertainty. A present person explicitly accepts its
                    // consequence, even when their ordinary Action policy does not ask.
                    if (!ask || !await ask()) {
                        return { ok: false, reason: 'unreadable_references',
                            failure: { code: warning.code, context: { count: warning.count, consequence: warning.consequence } } };
                    }
                }
                if (brokerWithdrawalUnavailable && (!ask || !await ask())) {
                    const errorCode = ask ? 'approval_canceled' : 'broker_signer_unavailable';
                    return projectSavedSecretResourceOperationError(createActionExecuteFailureError({ ok: false, errorCode, error: errorCode }));
                }
                const outcome = await (params.executeAdmittedMutation ?? runTeamAction)({ scope: params.scope, actionId: 'secrets.shared.delete',
                    input: { resourceId: params.resourceId, expectedRevision,
                        expectedSettingsVersion: baseline.source.version,
                        referenceCensus: { ...referenceCensus, opaquePresetReferences: opaquePresetReferences.opaquePresetReferences },
                        ...(params.revokedConnectionContext || params.onlyIfUnshared ? { onlyIfUnshared: true } : {}),
                        ...(params.managedResourceDispositions ? { managedResourceDispositions: params.managedResourceDispositions } : {}),
                        ...(brokerWithdrawal ? { brokerWithdrawal: brokerWithdrawal.withdrawal } : {}),
                        ...(brokerWithdrawalUnavailable ? { removeWithoutBrokerWithdrawal: true } : {}),
                    },
                    parse: value => SharedSavedSecretDeleteOutputV1AnswerSchema.parse(value),
                    ...(params.confirmedByPresentUser ? { approval: 'surface_confirmed' } : {}),
                    ...(ask ? { executorOptions: { presentUserActionConfirmation: ask } } : {}),
                    onApprovalSucceeded: async receipt => {
                        if (brokerWithdrawal && !await brokerWithdrawal.verify(receipt.brokerWithdrawalReceipt)) {
                            const code = 'broker_operation_unavailable';
                            params.onApprovalFailed?.(code, projectSavedSecretResourceDeleteFailure(...readSavedSecretResourceApprovalFailure(code)));
                            return;
                        }
                        await applySavedSecretCatalogDeletion(params.scope, receipt.resourceId, expectedRevision,
                            context.accountLifetime.isCurrent());
                        await params.onApprovalSucceeded?.(receipt);
                    },
                    ...(params.onApprovalFailed ? { onApprovalFailed: (code, failure) => params.onApprovalFailed?.(
                        code, projectSavedSecretResourceDeleteFailure(...readSavedSecretResourceApprovalFailure(code, failure)),
                    ) } : {}),
                });
                if (outcome.kind === 'succeeded') {
                    if (brokerWithdrawal && !await brokerWithdrawal.verify(outcome.value.brokerWithdrawalReceipt)) {
                        return deploymentSavedSecretBrokerFailure('broker_operation_unavailable');
                    }
                    await applySavedSecretCatalogDeletion(params.scope, outcome.value.resourceId, expectedRevision,
                        context.accountLifetime.isCurrent());
                    return { ok: true };
                }
                // The Broker holds the entry under a key that this device doesn't have: the person decides without the withdrawal.
                if (brokerWithdrawal && ask && outcome.failure.code === 'broker_signer_unavailable') {
                    return attempt(expectedRevision, expectedSettingsVersion, true);
                }
                const failure = projectSavedSecretResourceDeleteFailure(outcome.failure, undefined,
                    outcome.failure.code === 'resource_in_use' && accountMode === 'plain' ? readReferences() : []);
                if (failure.reason === 'outcome_unknown' && !brokerWithdrawal && outcome.failure.code !== 'broker_operation_outcome_uncertain') {
                    // A lost reply can follow a committed delete. Only a successful
                    // metadata read proving absence can settle the original write.
                    const catalog = await readSavedSecretCatalogMetadataInContext(context);
                    if (catalog.ok && !catalog.resources.some(entry => 'ref' in entry
                        ? entry.ref === resourceRef : entry.repair?.resourceId === params.resourceId)) {
                        await applySavedSecretCatalogDeletion(params.scope, params.resourceId, expectedRevision,
                            context.accountLifetime.isCurrent());
                        return { ok: true };
                    }
                }
                if (failure.reason === 'managed_resources_review_required') context.assertCurrent();
                return failure;
            };
            const result = await attempt(params.expectedRevision, params.expectedSettingsVersion);
            // Already-admitted Actions retain their exact input. UI currentness recovery still
            // goes through the same catalog and Action owners, never a direct mutation transport.
            if (result.ok || result.reason !== 'changed' || params.executeAdmittedMutation) return result;
            await refreshSavedSecretCatalog(params.scope, { includeMaterial: false });
            context.assertCurrent();
            const snapshot = getSavedSecretCatalogSnapshot(params.scope);
            if (!snapshot || snapshot.stale || snapshot.error) return { ok: false, reason: 'unavailable' };
            const revision = readSavedSecretCatalogDeletionRevision(snapshot, params.resourceId);
            return revision === undefined ? { ok: false, reason: 'unavailable' } : attempt(revision);
        };
        return await (params.revokedConnectionContext ? admitProfileAccount(params.revokedConnectionContext, remove)
            : withProfileAccount(params.scope, undefined, remove));
    } catch (error) {
        if (isTeamActionApprovalPendingError(error)) throw error;
        return projectSavedSecretResourceOperationError(error);
    }
}

/** Clean up resources created by the revoked credential's connection flow. */
export async function deleteRevokedConnectedAccountSecretsInContext(context: ProfileAccountContext,
    input: Readonly<{ resourceIds: readonly string[] }>,
    signal?: AbortSignal): Promise<ConnectedAccountSavedSecretCleanupV1> {
    const scope = context.accountLifetime.scope;
    const catalog = await readSavedSecretCatalogMetadataInContext(context, signal);
    if (!catalog.ok) return 'incomplete';
    const candidates = new Set(input.resourceIds);
    const executeAdmittedMutation: SavedSecretAdmittedMutationExecute = async mutation => {
        const outcome = await requestHomeDomain({
            scope, path: SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.delete'],
            method: 'POST', effect: 'write', input: mutation.input, schema: SharedSavedSecretDeleteOutputV1AnswerSchema,
            signal, requestAuthority: context,
        });
        return outcome.ok ? { kind: 'succeeded', value: mutation.parse(outcome.value) } : { kind: 'failed', failure: outcome.failure };
    };
    let outcome: ConnectedAccountSavedSecretCleanupV1 = 'complete';
    for (const entry of catalog.resources) {
        if (entry.relationship !== 'owner') continue;
        if (!('ref' in entry)) {
            if (outcome === 'complete' && candidates.has(entry.repair.resourceId)) outcome = 'incomplete';
            continue;
        }
        if (entry.revision === null) continue;
        const ref = parseSavedSecretRefV1(entry.ref);
        if (ref.kind !== 'shared_resource' || !candidates.has(ref.resourceId)) continue;
        const result = await deleteSavedSecretResource({ scope, resourceId: ref.resourceId, expectedRevision: entry.revision,
            revokedConnectionContext: context, executeAdmittedMutation });
        if (result.ok) continue;
        if (result.reason === 'unreadable_references') outcome = result.reason;
        else if (outcome === 'complete' && result.reason !== 'in_use' && result.reason !== 'managed_resources_review_required'
            && result.failure?.code !== 'resource_not_found') outcome = 'incomplete';
    }
    return outcome;
}

/**
 * Removes an older secret this Account can't open from its Settings document, where it was left behind. One that changed
 * since it was listed stays: another device may have repaired it.
 */
export async function deleteUnreadableOlderSecret(scope: ServerAccountScope, secret: SavedSecretUnreadableImportV1): Promise<void> {
    await withProfileAccount(scope, undefined, async context => {
        let removed = false;
        const outcome = await context.mutateRawSettings(raw => {
            removed = false;
            if (!Array.isArray(raw.secrets)) return { ...raw };
            const secrets = raw.secrets.filter((stored: unknown) => {
                const row = readRecord(stored);
                return row?.id !== secret.secretId || row.updatedAt !== secret.updatedAt;
            });
            removed = secrets.length !== raw.secrets.length;
            return removed ? { ...raw, secrets } : { ...raw };
        });
        if (outcome.status !== 'applied' || !removed || !context.accountLifetime.isCurrent()) return;
        const left = getSavedSecretCatalogSnapshot(scope)?.unreadableOlderSecrets;
        if (left) applySavedSecretUpgradeDiagnostics(scope, left.filter(item =>
            item.secretId !== secret.secretId || item.updatedAt !== secret.updatedAt));
    });
}
