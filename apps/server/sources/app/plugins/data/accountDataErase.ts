import { ArtifactDesignBuildAudienceScopeV1Schema } from '@happier-dev/protocol/artifacts/artifactDesignBuildUploadV1';
import { drainEndedTeamBrokerScopes, recordEndedTeamBrokerScopeInTx } from '@/app/deployments/privateBroker/endTeamBrokerScope';
import { readDeploymentEnvironmentAutomationDisableAudienceInTx } from '@/app/automations/automationDeploymentEnvironment';
import { listTeamIdsWithIdleComputeProvidersInTx, teamHasStandingProviderComputersInTx } from '@/app/sandboxes/homeComputeProviderStorage';
import { finishHostedAnalyticsEnvironmentErasure } from '@/app/deployments/hostedAnalyticsService';
import { deleteProjectSourcesOfEndedTeamInTx, eraseProjectSourceAccountReferencesInTx, readProjectSourceErasurePublicationAudienceInTx } from '@/app/projects/sources/projectSourceService';
import { refreshTeamCredentialUsageCountersInTx } from '@/app/teams/credentials/teamCredentialUsageCounters';
import { recordHomeAdministrationEventInTx } from "@/app/home/audit/homeAdministrationEvents";
import { ARTIFACT_KEY_HANDOFF_REQUIRED_V1, type TeamArtifactCustodyLossV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { AccountErasureRequestV1Schema } from '@happier-dev/protocol/auth/accountErasure';
import { readTeamArtifactCustodyLossInTx, retireTeamArtifactsForAccountErasureInTx } from '@/app/artifacts/artifactTeamCustody';
import { z } from 'zod';
import { PluginIdSchema } from '@happier-dev/protocol/plugins/plugin-id';
import { type ManagedResourceDependencyV1, type ManagedResourceDispositionV1 } from '@happier-dev/protocol/machines/managed/managedDependencyV1';
import type { AccountErasureDeploymentBlockerV1, HomeAccountDeleteResultV1, HomeGovernanceErrorV1 } from "@happier-dev/protocol/home/governance";
import { acceptsManagedResourceDispositions, readManagedResourceDependenciesInTx } from "@/app/machines/managed/managedRead";
import { attemptOrdinaryHostedMachineErasure, listHostedManagedMachineIdsForAccountInTx, readAccountErasureBrokerOperationsInTx } from "@/app/machines/managed/hostedMachineCleanup";
import { buildPluginDomainAccountChangeEntityId } from '@happier-dev/protocol/changes/pluginDomain';
import { endCollectionSharingInTx, readCollectionSharingAudienceInTx } from './collections/sharingStorage';

import { acquireAccountChangePublicationLocksInTx, enqueueAccountChangePublication, markAccountChangesBatch, markAccountChanged } from "@/app/changes/markAccountChanged";
import { withdrawPublicProfileInTx } from '@/app/account/profile/publicProfileWithdrawal';
import { deleteErasedAccountRunsInTx, detachTeamOwnedWorkflowReceiptsInTx } from '@/app/workflows/workflowRunErasure';
import { withdrawHostedEscrowArmsInTx } from '@/app/automations/automationArmingGrant';
import { eraseSharedChartCheckRecipientInTx, readSharedChartCheckRecipientErasureTargetsInTx } from '@/app/automations/sharedChartCheckConsent';
import { eraseCommunityIndexAccountInTx } from '@/app/communityIndex/erase';
import { writeCommunityIndexCatalogRevisionInTx } from '@/app/communityIndex/catalogRevision';
import { eraseAccountSupporterProfileInTx } from '@/app/supporter/supporterPerks';
import { releaseErasedAccountCloudGrowthUsageInTx } from '@/app/automations/automationCloudGrowthUsage';
import { readAccountAssignmentResidencyChangesInTx } from '@/app/automations/automationAssignmentService';
import { eraseMachineRecoveryNoticeRequestsForAccountInTx } from '@/app/activity/remoteAlerts/submitMachineRemoteAlerts';
import { eraseManagedComputerNoticeEpisodesForAccountInTx } from '@/app/activity/managedComputerNoticeEpisodes';
import { clearAccountBillingReconciliationInTx } from '@/app/billing/reconcileBilling';
import { clearAccountPlanAddOnsInTx } from '@/app/plans/accountPlanAddOns';
import { clearProviderPlanCandidatesInTx } from '@/app/billing/providerPlanCandidates';
import { forgetSubscriberInTx } from '@/app/billing/subscriberPeriods';
import { finishHostedAccountErasure, makeInitialOutsideAccountErasure, readOutsideAccountErasure } from '@/app/account/erasure/hostedAccountErasureRegistry';
import { eraseBackupVaultForAccount } from '@/app/backupVault/lifecycle';
import { pendingAccountErasureKeys, pendingAdminErasurePrefix, pendingSelfErasurePrefix } from '@/app/account/erasure/accountErasureIntent';
import { enqueueEndingTeamBillingInTx } from '@/app/billing/teamBillingCancellation';
import { deleteErasedAccountMachinesInTx, deleteErasedAccountRows, type StoppedErasure } from '@/app/account/erasure/deleteErasedAccountRows';
import { eraseRetainedAccountContentInTx } from '@/app/account/erasure/eraseRetainedAccountContent';
import { eraseReviewHandoversForAccountInTx } from '@/app/reviews/reviewHandoverErasure';
import { withdrawErasedAccountAccessInTx } from '@/app/account/erasure/withdrawErasedAccountAccess';
import { eraseSessionRetentionNoticeInTx } from '@/app/retention/sessionRetentionNoticeDelivery';
import { anonymizeAccountDailyCostsInTx } from '@/app/economics/operatorCosts';
import { anonymizeAccountProviderSpendInTx } from '@/app/sandboxes/sandboxLedger';
import { clearManagedServerEnrollmentsInTx } from '@/app/plans/accountPlanEntitlement';
import { eraseAutomaticMachineRestartsForAccountInTx } from '@/app/machines/machineAutomaticRestart';
import { eraseMachineMaintenancePoliciesForAccountInTx } from '@/app/machines/machineMaintenancePolicy';
import { readMachineAudienceAccountIdsForMachinesInTx } from "@/app/machines/machineRecipientWork";
import { readMachineAccessGrantsForAccountErasureInTx } from "@/app/machines/machineAccessEffects";
import { acquireAccountEncryptionTransitionFenceInTx } from "@/app/encryption/accountEncryptionTransition";
import {
    assertHomeOwnershipSurvivesTransitionInTx,
    authorizeHomeAccountErasureActorInTx,
    authorizeHomeGovernanceMutationInTx,
} from "@/app/home/governance/homeCapabilities";
import { acquireAccountLifecycleAdmissionInTx, setAccountStatusInTx } from "@/app/home/governance/accountLifecycle";
import { publishHomeGovernanceChangedInTx } from "@/app/home/governance/governanceChanges";
import { readPluginsFeatureEnv } from "@/app/features/catalog/readFeatureEnv";
import { cleanupPluginWebhooksForAccountDeletionTxV1 } from "@/app/plugins/webhooks/accountDeletion";
import { deleteDefaultAccountPetPrivateObject } from "@/app/pets/accountPetLibraryRuntime";
import { deleteRetiredAccountSessionsInTx } from "@/app/session/delete/deleteOwnedSession";
import { deleteDiscussionMessageReactionsInTx } from "@/app/expressions/deleteMessageReactions";
import { publishNativeCredentialPolicyChangesInTx } from '@/app/teams/credentials/nativePolicyChanges';
import { readSessionAccessGrantsForAccountErasureInTx } from "@/app/session/access/sessionAccessGrantService";
import { readDiscussionAccessGrantsForAccountErasureInTx } from "@/app/discussions/accessService";
import { resolveDiscussionAudiencesInTx } from "@/app/discussions/access";
import { assertTeamOwnershipAllowsAccountErasureInTx } from "@/app/teams/memberships/erasurePrecondition";
import { purgeRetiredAccountDeploymentGraphInTx, type ErasedEnvironmentAudience, type SharedEnvironmentPreview } from "@/app/deployments/deploymentAccountPurge";
import { publishAccountTeamMembershipsChangedInTx, readTeamChangePublicationAudienceInTx } from "@/app/teams/teamChanges";
import { eraseTeamRequiredReviewerInTx, readTeamIdsWithRequiredReviewerInTx } from '@/app/teams/eraseTeamRequiredReviewer';
import { clearSessionResponsibilitiesForAccountRemovalInTx, readSessionResponsibilityRemovalSessionIdsInTx } from "@/app/session/access/sessionResponsibilityService";
import { getWorkflowPublicationAudienceInTx } from "@/app/workflows/workflowPublicationAudience";
import { readAutomationMachineAssignmentRemovalPublicationAudienceInTx } from "@/app/automations/automationMachineAssignmentRemoval";
import { erasePrematerializedEphemeralRunnerActivationsForAccountInTx } from "@/app/ephemeralRunner/activationLifecycle";
import {
    buildPluginAccountStoragePhysicalKey,
    buildPluginDeclarativeSettingsPhysicalKey,
} from "@/app/kv/accountScopedKv";
import { applyUserKvMutationsInTx, type KVMutation } from "@/app/kv/kvMutate";
import { deletePublicFile, deletePrivateFile } from "@/storage/blob/files";
import { isAccountPrivateFileUpload } from "@/storage/privateFiles/accountPrivateFileCustody";
import { inReadSnapshot, inTx, TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { isTransactionStorageError } from "@/storage/transactionErrors";
import { log, warn } from "@/utils/logging/log";
import { readUnexpectedActionErrorDiagnosticV1 } from "@happier-dev/protocol/actions/actionExecutionResult";
import type { AccountErasureExternalStepV1 } from '@happier-dev/protocol/home/governance';
import { readDatabaseTransactionTimeoutsFromEnv } from "@/config/databaseTransactions";
import { getActivePrismaRuntime, getDbProviderFromEnv } from "@/storage/prisma";
import { storageSql } from "@/storage/storageSql";

import { retirePluginCollectionCandidatePreparationStagesTx } from "./collections/candidatePreparationLifecycle";
import { advancePluginCollectionRevision } from "./collections/mutation";
import {
    applyPluginCollectionUsageDeltaInTx,
    buildPluginCollectionUsageSnapshot,
    createPluginCollectionUsageDelta,
    resetPluginCollectionIndexUsageInTx,
} from "./collections/usageTotals";

type PluginAccountDataEraseTombstoneResult = Readonly<{
    status: "tombstoned" | "already-tombstoned";
    revision: number;
}>;

export type PluginAccountDataEraseResult =
    | Readonly<{ status: "account-not-found" }>
    | Readonly<{ status: "managed-resources-review-required"; resources: readonly ManagedResourceDependencyV1[] }>
    | Readonly<{
        status: "erased";
        accountStorage: PluginAccountDataEraseTombstoneResult;
        declarativeSettings: PluginAccountDataEraseTombstoneResult;
        collections: Readonly<{
            tombstonedRowCount: number;
            scrubbedHistoricalTombstoneContentCount: number;
            deletedProjectionCount: number;
            deletedIndexEntryCount: number;
            resetIndexStateCount: number;
            retiredRelationCount: number;
        }>;
    }>;

type ReservedKvTombstone = Readonly<{
    key: string;
    result: PluginAccountDataEraseTombstoneResult;
}>;

type CollectionChange = Readonly<{
    collectionId: string;
    contractDigest: string;
    revision: number;
}>;

type ErasureLiveCollectionRow = Readonly<{
    id: string;
    pluginId: string;
    collectionId: string;
    rowId: string;
    contractId: string;
    contentEnvelope: unknown;
    projections: readonly Readonly<{ fieldId: string; typedEncodedValue: string }>[];
    contractDigest: string;
    revision: number;
}>;

type ErasureIdRow = Readonly<{ id: string }>;

/**
 * Tombstones one or more server-owned reserved Account KV rows through the
 * sole UserKV CAS owner. Existing tombstones are intentionally not written a
 * second time, so a retry cannot advance a revision or re-publish a change.
 */
async function tombstoneReservedAccountKvRowsInTx(input: Readonly<{
    tx: Tx;
    accountId: string;
    keys: readonly string[];
}>): Promise<readonly ReservedKvTombstone[]> {
    const existing = await Promise.all(input.keys.map(async (key) => ({
        key,
        row: await input.tx.userKVStore.findUnique({
            where: { accountId_key: { accountId: input.accountId, key } },
            select: { value: true, version: true },
        }),
    })));
    const mutations: KVMutation[] = existing
        .filter(({ row }) => row === null || row.value !== null)
        .map(({ key, row }) => ({
            key,
            value: null,
            version: row?.version ?? -1,
        }));
    const appliedByKey = new Map<string, number>();
    if (mutations.length > 0) {
        const application = await applyUserKvMutationsInTx(
            input.tx,
            { uid: input.accountId },
            mutations,
        );
        if (!application.success) {
            throw new Error("Reserved Account KV tombstone lost its transaction-local CAS.");
        }
        for (const result of application.results) appliedByKey.set(result.key, result.version);
    }
    return Object.freeze(existing.map(({ key, row }) => {
        const revision = appliedByKey.get(key);
        if (revision !== undefined) return { key, result: { status: "tombstoned" as const, revision } };
        if (!row) throw new Error("Reserved Account KV tombstone result was missing.");
        return { key, result: { status: "already-tombstoned" as const, revision: row.version } };
    }));
}

function mergeCollectionChange(input: Readonly<{
    byCollection: Map<string, CollectionChange>;
    row: Readonly<{ collectionId: string; contractDigest: string; revision: number }>;
}>): void {
    const candidate: CollectionChange = {
        collectionId: input.row.collectionId,
        contractDigest: input.row.contractDigest,
        revision: advancePluginCollectionRevision(input.row.revision),
    };
    const current = input.byCollection.get(candidate.collectionId);
    if (
        !current
        || candidate.revision > current.revision
        || (
            candidate.revision === current.revision
            && candidate.contractDigest < current.contractDigest
        )
    ) {
        input.byCollection.set(candidate.collectionId, candidate);
    }
}

function orderedCollectionChanges(
    byCollection: ReadonlyMap<string, CollectionChange>,
): readonly CollectionChange[] {
    return Object.freeze([...byCollection.values()].sort((left, right) => (
        left.collectionId < right.collectionId ? -1 : left.collectionId > right.collectionId ? 1 : 0
    )));
}

/**
 * Erases the server-owned Account-data destinations for one plugin.
 *
 * This is deliberately not the present-user Account-erase entry point: the
 * caller that has such authority must separately compose the canonical whole
 * Account Settings CAS for secret bindings. Immutable collection contracts are
 * global admission records, so this owner retains them while tombstoning only
 * the selected Account's rows and clearing their derived projections/index
 * entries/relation edges.
 */
export async function erasePluginAccountDataInTx(input: Readonly<{
    tx: Tx;
    accountId: string;
    pluginId: string;
    managedResourceDispositions?: readonly ManagedResourceDispositionV1[];
}>): Promise<PluginAccountDataEraseResult> {
    const pluginId = PluginIdSchema.parse(input.pluginId);
    const collectionAudience = await readCollectionSharingAudienceInTx(input.tx, { accountId: input.accountId, pluginId });
    await acquireAccountChangePublicationLocksInTx(input.tx, [input.accountId, ...collectionAudience], { intent: 'exclusive' });
    const fence = await acquireAccountEncryptionTransitionFenceInTx(input.tx, input.accountId, "exclusive");
    if (fence.status === "account_not_found") return { status: "account-not-found" };
    if (fence.status === "account_inconsistent") {
        throw new Error("Plugin Account data erase requires a consistent Account encryption mode.");
    }
    // Review retained native custody before mutating any selected Data destination.
    // Manual acceptance is not cleanup.
    const resources = await readManagedResourceDependenciesInTx(input.tx, {
        kind: "plugin", accountId: input.accountId, pluginId,
    });
    if (!acceptsManagedResourceDispositions(resources, input.managedResourceDispositions)) {
        return { status: "managed-resources-review-required", resources };
    }
    // Candidate target bytes are non-authoritative and scoped to this exact
    // Account/plugin lifetime. Retire them before erasure mutates the source
    // rows so retries cannot retain an erased source snapshot.
    await retirePluginCollectionCandidatePreparationStagesTx({
        tx: input.tx,
        accountId: input.accountId,
        pluginId,
    });

    const accountStorageKey = buildPluginAccountStoragePhysicalKey(pluginId);
    const declarativeSettingsKey = buildPluginDeclarativeSettingsPhysicalKey(pluginId);
    const reservedKvRows = await tombstoneReservedAccountKvRowsInTx({
        tx: input.tx,
        accountId: input.accountId,
        keys: [accountStorageKey, declarativeSettingsKey],
    });
    const accountStorage = reservedKvRows.find((row) => row.key === accountStorageKey)?.result;
    const declarativeSettings = reservedKvRows.find((row) => row.key === declarativeSettingsKey)?.result;
    if (!accountStorage || !declarativeSettings) {
        throw new Error("Plugin Account data erase did not tombstone every reserved destination.");
    }

    const maximumBatchRows = readPluginsFeatureEnv(process.env).collectionLimits.maxBatchRows;
    const collectionChangesById = new Map<string, CollectionChange>();
    const now = new Date();
    let tombstonedRowCount = 0;
    let lastLiveRowId: string | null = null;
    for (;;) {
        const liveRows: ErasureLiveCollectionRow[] = await input.tx.pluginCollectionRow.findMany({
            where: {
                accountId: input.accountId,
                pluginId,
                deletedAt: null,
                ...(lastLiveRowId ? { id: { gt: lastLiveRowId } } : {}),
            },
            orderBy: { id: "asc" },
            take: maximumBatchRows,
            select: {
                id: true,
                pluginId: true,
                collectionId: true,
                rowId: true,
                contractId: true,
                contentEnvelope: true,
                projections: { select: { fieldId: true, typedEncodedValue: true } },
                contractDigest: true,
                revision: true,
            },
        });
        if (liveRows.length === 0) break;
        // `mergeCollectionChange` allocates each row's tombstone revision
        // through the canonical Collection allocator, so a row the persisted
        // column can no longer advance refuses the erase batch — inside this
        // transaction, before any tombstone write — instead of overflowing.
        for (const row of liveRows) {
            mergeCollectionChange({ byCollection: collectionChangesById, row });
        }
        const rowTombstone = await input.tx.pluginCollectionRow.updateMany({
            where: { id: { in: liveRows.map((row) => row.id) }, deletedAt: null },
            data: {
                revision: { increment: 1 },
                deletedAt: now,
                contentEnvelope: getActivePrismaRuntime().JsonNull,
            },
        });
        tombstonedRowCount += rowTombstone.count;
        await endCollectionSharingInTx(input.tx, liveRows.map(row => row.id));
        await applyPluginCollectionUsageDeltaInTx({
            tx: input.tx,
            accountId: input.accountId,
            delta: createPluginCollectionUsageDelta({
                before: buildPluginCollectionUsageSnapshot({ rows: liveRows }),
                after: { rows: [], indexEntries: [] },
            }),
        });
        lastLiveRowId = liveRows[liveRows.length - 1]!.id;
    }

    // Historical tombstones must be content-free too. Do not increment their
    // revision or rewrite deletion history: this is erasure scrubbing, not a
    // new logical Collection mutation.
    let scrubbedHistoricalTombstoneContentCount = 0;
    let lastHistoricalTombstoneId: string | null = null;
    const jsonNull = getActivePrismaRuntime().JsonNull;
    for (;;) {
        const historicalTombstones: ErasureIdRow[] = await input.tx.pluginCollectionRow.findMany({
            where: {
                accountId: input.accountId,
                pluginId,
                deletedAt: { not: null },
                contentEnvelope: { not: jsonNull },
                ...(lastHistoricalTombstoneId ? { id: { gt: lastHistoricalTombstoneId } } : {}),
            },
            orderBy: { id: "asc" },
            take: maximumBatchRows,
            select: { id: true },
        });
        if (historicalTombstones.length === 0) break;
        const scrub = await input.tx.pluginCollectionRow.updateMany({
            where: { id: { in: historicalTombstones.map((row) => row.id) } },
            data: { contentEnvelope: jsonNull },
        });
        scrubbedHistoricalTombstoneContentCount += scrub.count;
        lastHistoricalTombstoneId = historicalTombstones[historicalTombstones.length - 1]!.id;
    }

    let deletedProjectionCount = 0;
    let lastProjectionId: string | null = null;
    for (;;) {
        const projections: ErasureIdRow[] = await input.tx.pluginCollectionProjection.findMany({
            where: {
                accountId: input.accountId,
                pluginId,
                ...(lastProjectionId ? { id: { gt: lastProjectionId } } : {}),
            },
            orderBy: { id: "asc" },
            take: maximumBatchRows,
            select: { id: true },
        });
        if (projections.length === 0) break;
        const deletion = await input.tx.pluginCollectionProjection.deleteMany({
            where: { id: { in: projections.map((projection) => projection.id) } },
        });
        deletedProjectionCount += deletion.count;
        lastProjectionId = projections[projections.length - 1]!.id;
    }
    let deletedIndexEntryCount = 0;
    let resetIndexStateCount = 0;
    let lastIndexStateId: string | null = null;
    for (;;) {
        const indexStates: ErasureIdRow[] = await input.tx.pluginCollectionIndexState.findMany({
            where: {
                accountId: input.accountId,
                pluginId,
                ...(lastIndexStateId ? { id: { gt: lastIndexStateId } } : {}),
            },
            orderBy: { id: "asc" },
            take: maximumBatchRows,
            select: { id: true },
        });
        if (indexStates.length === 0) break;
        const indexStateIds = indexStates.map((state) => state.id);
        const indexEntryDeletion = await input.tx.pluginCollectionIndexEntry.deleteMany({
            where: { indexStateId: { in: indexStateIds } },
        });
        deletedIndexEntryCount += indexEntryDeletion.count;
        await resetPluginCollectionIndexUsageInTx({
            tx: input.tx,
            accountId: input.accountId,
            indexStateIds,
        });
        const indexStateReset = await input.tx.pluginCollectionIndexState.updateMany({
            where: {
                id: { in: indexStateIds },
                OR: [
                    { indexedThroughRevision: { not: 0 } },
                    { indexedThroughRevision: null },
                ],
            },
            data: { indexedThroughRevision: 0 },
        });
        resetIndexStateCount += indexStateReset.count;
        lastIndexStateId = indexStates[indexStates.length - 1]!.id;
    }
    let retiredRelationCount = 0;
    let lastRelationId: string | null = null;
    for (;;) {
        const relations: ErasureIdRow[] = await input.tx.pluginCollectionRelation.findMany({
            where: {
                accountId: input.accountId,
                sourcePluginId: pluginId,
                deletedAt: null,
                ...(lastRelationId ? { id: { gt: lastRelationId } } : {}),
            },
            orderBy: { id: "asc" },
            take: maximumBatchRows,
            select: { id: true },
        });
        if (relations.length === 0) break;
        const retirement = await input.tx.pluginCollectionRelation.updateMany({
            where: { id: { in: relations.map((relation) => relation.id) }, deletedAt: null },
            data: { deletedAt: now },
        });
        retiredRelationCount += retirement.count;
        lastRelationId = relations[relations.length - 1]!.id;
    }
    const collectionChanges = orderedCollectionChanges(collectionChangesById);

    if (accountStorage.status === "tombstoned") {
        const hint = {
            pluginDomain: "dataKv" as const,
            pluginId,
            full: true as const,
        };
        await markAccountChanged(input.tx, {
            accountId: input.accountId,
            kind: "pluginDomain",
            entityId: buildPluginDomainAccountChangeEntityId(hint),
            hint,
        });
    }
    if (declarativeSettings.status === "tombstoned") {
        const hint = {
            pluginDomain: "settings" as const,
            pluginId,
            scope: "account" as const,
            revision: declarativeSettings.revision,
        };
        await markAccountChanged(input.tx, {
            accountId: input.accountId,
            kind: "pluginDomain",
            entityId: buildPluginDomainAccountChangeEntityId(hint),
            hint,
        });
    }
    for (const collection of collectionChanges) {
        const hint = {
            pluginDomain: "dataCollection" as const,
            pluginId,
            collectionId: collection.collectionId,
            contractDigest: collection.contractDigest,
            revision: collection.revision,
            full: true as const,
        };
        await markAccountChanged(input.tx, {
            accountId: input.accountId,
            kind: "pluginDomain",
            entityId: buildPluginDomainAccountChangeEntityId(hint),
            hint,
        });
    }

    return {
        status: "erased",
        accountStorage,
        declarativeSettings,
        collections: {
            tombstonedRowCount,
            scrubbedHistoricalTombstoneContentCount,
            deletedProjectionCount,
            deletedIndexEntryCount,
            resetIndexStateCount,
            retiredRelationCount,
        },
    };
}

export async function erasePluginAccountData(input: Readonly<{
    accountId: string;
    pluginId: string;
    managedResourceDispositions?: readonly ManagedResourceDispositionV1[];
}>): Promise<PluginAccountDataEraseResult> {
    // Existing exclusive Account admission precedes every dependency/collection
    // census and excludes the canonical collection and managed-resource writers.
    return await inTx(async (tx) => await erasePluginAccountDataInTx({ tx, ...input }), { isolationLevel: "ReadCommitted" });
}

export type DeleteAccountForErasureResult =
    | HomeAccountDeleteResultV1
    | Readonly<{ status: "already-deleted" }>
    | Readonly<{ status: "failed"; code: "account_erasure_managed_resources_review_required"; resources: readonly ManagedResourceDependencyV1[] }>
    | Readonly<{ status: "failed"; code: "account_erasure_deployment_cleanup_required"; blocker: AccountErasureDeploymentBlockerV1 }>
    | Readonly<{ status: "failed"; code: typeof ARTIFACT_KEY_HANDOFF_REQUIRED_V1; items: TeamArtifactCustodyLossV1[] }>
    | Readonly<{
        status: "failed";
        code:
            // Retirement failed and rolled back: nothing was revoked or deleted.
            | "account_erasure_not_started"
            // The Account was reactivated after Phase A retired it, so this
            // erasure is no longer the current intent for that Account.
            | "account_erasure_incomplete"
            | "home_owner_transfer_required"
            // A live, staffed Team would lose its last owner. Team ownership is
            // decided by its own owner; this composition only refuses to erase.
            | "team_owner_transfer_required"
            | "home_governance_forbidden"
            | "home_account_not_found";
    }>;

export function accountErasureFailureResponse(result: Extract<DeleteAccountForErasureResult, { status: "failed" }>,
    includeDeploymentReferences = true): HomeGovernanceErrorV1 {
    switch (result.code) {
        case ARTIFACT_KEY_HANDOFF_REQUIRED_V1:
            return { error: result.code, items: result.items };
        case "account_erasure_managed_resources_review_required":
            return { error: result.code, resources: [...result.resources] };
        case "account_erasure_deployment_cleanup_required":
            return { error: result.code, blocker: includeDeploymentReferences ? result.blocker : { reason: result.blocker.reason } };
        default:
            return { error: result.code };
    }
}

/**
 * Who admitted this erasure.
 *
 * This is an internal caller context established by the entry point that
 * already authenticated a principal — never a field parsed from a request
 * body. `self` is the released present-user erasure of one's own Account and
 * carries no authority over anyone else, so it is also the safe default for
 * trusted internal cleanup compositions. `home_administration` is the only way
 * to erase a different Account, and it must name the verified actor so the
 * admitting transaction can decide that actor's current authority once.
 */
export type AccountErasureActor =
    | Readonly<{ kind: "self" }>
    | Readonly<{ kind: "home_administration"; actorAccountId: string }>;

type AccountErasureActorRejection = "home_governance_forbidden" | "home_account_not_found";

/**
 * Decides an administrative actor's current `eraseAccounts` authority inside
 * the admitting transaction, before anything is retired or deleted.
 *
 * The decision covers this one invocation. A demotion that lands while the
 * admitted erasure runs takes effect at the actor's next request (owner ruling
 * 2026-10-29: revocation at the next natural boundary), so the final
 * transaction does not re-admit the actor.
 */
async function admitAccountErasureActorInTx(tx: Tx, input: Readonly<{
    actor: AccountErasureActor;
    accountId: string;
}>): Promise<AccountErasureActorRejection | null> {
    if (input.actor.kind === "self") return null;
    const admission = await authorizeHomeGovernanceMutationInTx(tx, {
        actorAccountId: input.actor.actorAccountId,
        request: { operation: "erase_account", targetAccountId: input.accountId },
    });
    return admission.status === "authorized" ? null : admission.code;
}

async function admitAccountErasureActorForAbsentTargetInTx(
    tx: Tx,
    actor: AccountErasureActor,
): Promise<"home_governance_forbidden" | null> {
    if (actor.kind === "self") return null;
    const admission = await authorizeHomeAccountErasureActorInTx(tx, actor.actorAccountId);
    return admission.status === "authorized" ? null : admission.code;
}

type AccountErasurePublicBlobLocator = Readonly<{
    id: string;
    path: string;
}>;

type AccountErasurePrivateBlobLocator = Readonly<{
    id: string;
    objectKey: string;
}>;

type AccountErasureBlobLocators = Readonly<{
    publicFiles: readonly AccountErasurePublicBlobLocator[];
    privatePetAssets: readonly AccountErasurePrivateBlobLocator[];
    privateUploads: readonly AccountErasurePrivateBlobLocator[];
    artifactBlobs: readonly (AccountErasurePrivateBlobLocator & { artifactId: string })[];
    discussionAttachments: readonly AccountErasurePrivateBlobLocator[];
    workflowRunFiles: readonly AccountErasurePrivateBlobLocator[];
}>;

function coversAccountErasureBlobLocators(current: AccountErasureBlobLocators, captured: AccountErasureBlobLocators): boolean {
    const covers = <T extends { id: string }>(rows: readonly T[], gone: readonly T[], location: (row: T) => string) => {
        const byId = new Map(gone.map(row => [row.id, location(row)]));
        return rows.every(row => byId.get(row.id) === location(row));
    };
    return covers(current.publicFiles, captured.publicFiles, row => row.path)
        && covers(current.privatePetAssets, captured.privatePetAssets, row => row.objectKey)
        && covers(current.privateUploads, captured.privateUploads, row => row.objectKey)
        && covers(current.artifactBlobs, captured.artifactBlobs, row => row.objectKey)
        && covers(current.discussionAttachments, captured.discussionAttachments, row => row.objectKey)
        && covers(current.workflowRunFiles, captured.workflowRunFiles, row => row.objectKey);
}

async function captureAccountErasureBlobLocatorsInTx(
    tx: Tx,
    accountId: string,
): Promise<AccountErasureBlobLocators> {
    const [uploadedFiles, privatePetAssets, privateArtifactBlobs, privateDiscussionAttachments, workflowRunFiles] = await Promise.all([
        tx.uploadedFile.findMany({
            where: { accountId },
            select: { id: true, path: true, reuseKey: true },
            orderBy: [{ path: "asc" }, { id: "asc" }],
        }),
        tx.accountPetAsset.findMany({
            where: { accountId },
            select: { id: true, objectKey: true },
            orderBy: [{ objectKey: "asc" }, { id: "asc" }],
        }),
        tx.artifactBlob.findMany({
            where: { artifact: { accountId } }, select: { id: true, artifactId: true, storageKey: true },
            orderBy: [{ storageKey: 'asc' }, { id: 'asc' }],
        }),
        tx.discussionAttachment.findMany({ where: { removedByAccountId: null, message: { discussion: { ownerAccountId: accountId } } },
            select: { blobId: true, storageKey: true }, orderBy: [{ storageKey: 'asc' }, { blobId: 'asc' }] }),
        tx.workflowRunFile.findMany({ where: { run: { accountId } }, select: { id: true, storageKey: true } }),
    ]);
    return Object.freeze({
        publicFiles: Object.freeze(uploadedFiles.filter(row => !isAccountPrivateFileUpload(row))
            .map(({ id, path }) => Object.freeze({ id, path }))),
        privatePetAssets: Object.freeze(privatePetAssets.map(({ id, objectKey }) => Object.freeze({ id, objectKey }))),
        privateUploads: uploadedFiles.filter(isAccountPrivateFileUpload).map(({ id, path }) => ({ id, objectKey: path })),
        artifactBlobs: privateArtifactBlobs.map(({ id, artifactId, storageKey }) => ({ id, artifactId, objectKey: storageKey })),
        discussionAttachments: privateDiscussionAttachments.map(({ blobId, storageKey }) => ({ id: blobId, objectKey: storageKey })),
        workflowRunFiles: workflowRunFiles.map(({ id, storageKey }) => ({ id, objectKey: storageKey })),
    });
}

async function deleteAccountErasureBlobLocators(
    locators: AccountErasureBlobLocators,
): Promise<AccountErasureBlobLocators> {
    const deleted = async <T>(rows: readonly T[], remove: (row: T) => Promise<void>) => {
        const results = await Promise.allSettled(rows.map(async row => await remove(row)));
        return rows.filter((_, index) => results[index]?.status === "fulfilled");
    };
    const [publicFiles, privatePetAssets, privateUploads, artifactBlobs, discussionAttachments, workflowRunFiles] = await Promise.all([
        deleted(locators.publicFiles, ({ path }) => deletePublicFile(path)),
        deleted(locators.privatePetAssets, ({ objectKey }) => deleteDefaultAccountPetPrivateObject(objectKey)),
        deleted(locators.privateUploads, ({ objectKey }) => deletePrivateFile(objectKey)),
        deleted(locators.artifactBlobs, ({ objectKey }) => deletePrivateFile(objectKey)),
        deleted(locators.discussionAttachments, ({ objectKey }) => deletePrivateFile(objectKey)),
        deleted(locators.workflowRunFiles, ({ objectKey }) => deletePrivateFile(objectKey)),
    ]);
    return { publicFiles, privatePetAssets, privateUploads, artifactBlobs, discussionAttachments, workflowRunFiles };
}

/** Run under the erasure fence after checking that the captured locators still cover the Account. */
class PendingArtifactBlobErasure extends Error {}

async function deleteErasedBlobRowsInTx(tx: Tx, accountId: string, deleted: AccountErasureBlobLocators): Promise<void> {
    const chunks = (rows: readonly { id: string }[]) =>
        portableQueryChunks({ values: rows.map(row => row.id), bindingsPerValue: 1, fixedBindings: 1 });
    for (const ids of chunks([...deleted.publicFiles, ...deleted.privateUploads])) {
        await tx.uploadedFile.deleteMany({ where: { accountId, id: { in: [...ids] } } });
    }
    for (const ids of chunks(deleted.privatePetAssets)) {
        await tx.accountPetAsset.deleteMany({ where: { accountId, id: { in: [...ids] } } });
    }
    for (const ids of chunks(deleted.artifactBlobs)) {
        await tx.artifactBlob.deleteMany({ where: { artifact: { accountId }, id: { in: [...ids] } } });
    }
    for (const ids of chunks(deleted.discussionAttachments)) {
        await tx.discussionAttachment.deleteMany({ where: {
            message: { discussion: { ownerAccountId: accountId } }, blobId: { in: [...ids] },
        } });
    }
}

/** Cleanup discovery belongs to its domain owners, not the ordinary status census. */
async function readAccountErasureScopeInTx(tx: Tx, accountId: string, deploymentContentSourceIds?: readonly string[],
    retiringEnvironmentIds: readonly string[] = [],
) {
    const [shares, discussions, ownedSessions, responsibilitySessionIds, machines, projectSourceAccountIds, reviewPolicyTeamIds, deploymentAutomationAudiences] = await Promise.all([
        readSessionAccessGrantsForAccountErasureInTx(tx, accountId),
        readDiscussionAccessGrantsForAccountErasureInTx(tx, accountId),
        tx.session.findMany({ where: { accountId }, select: { id: true } }),
        readSessionResponsibilityRemovalSessionIdsInTx(tx, accountId),
        readMachineAccessGrantsForAccountErasureInTx(tx, accountId),
        deploymentContentSourceIds ? readProjectSourceErasurePublicationAudienceInTx(tx, accountId, deploymentContentSourceIds) : [],
        deploymentContentSourceIds ? readTeamIdsWithRequiredReviewerInTx(tx, accountId) : [],
        Promise.all(retiringEnvironmentIds.map(id => readDeploymentEnvironmentAutomationDisableAudienceInTx(tx, id))),
    ]);
    // Physical deletion cascades owned Machines and received/authored grants.
    // Admit their current audience before lifecycle locks, even when a foreign
    // grant creator no longer has access to the Machine it once shared.
    const policyAccountIds = await readTeamChangePublicationAudienceInTx(tx, {
        teamIds: reviewPolicyTeamIds, excludeAccountIds: [accountId], discussions: 'unchanged',
    });
    const machineIds = machines.sort();
    const machineAudiences = await readMachineAudienceAccountIdsForMachinesInTx(tx, machineIds);
    const machineAccountIds = [...new Set([...machineAudiences.values()].flat())].sort();
    const ownedSessionIds = ownedSessions.map(session => session.id).sort();
    // Deleting an owned Session retires its scoped Automations through their
    // real owner, including review, Run, Follow and managed-wake projections.
    const scopedAutomations = await tx.automation.findMany({ where: {
        accountId, scopeSessionId: { in: ownedSessionIds }, deletedAt: null,
    }, select: { id: true, scopeSessionId: true } });
    const automationIds = scopedAutomations.map(automation => automation.id);
    const [discussionAudiences, workflowAudience, runners] = await Promise.all([
        resolveDiscussionAudiencesInTx(tx, discussions.map(discussion => discussion.id)),
        getWorkflowPublicationAudienceInTx(tx, { accountId, automationIds,
            runWhere: { accountId, automationId: { in: automationIds } } }),
        tx.ephemeralRunnerActivation.findMany({ where: {
            sessionId: { in: ownedSessionIds }, state: 'materialized',
        }, select: { creatorAccountId: true, machineId: true, sessionId: true } }),
    ]);
    const runnerAudiences = await Promise.all(runners.flatMap(runner => runner.machineId
        ? [readAutomationMachineAssignmentRemovalPublicationAudienceInTx(tx, {
            accountId: runner.creatorAccountId, machineId: runner.machineId,
        })] : []));
    return {
        machineIds,
        machineAccountIds,
        reviewPolicyTeamIds,
        ownedSessionIds,
        scopedLifecycleSessionIds: [
            ...scopedAutomations.flatMap(automation => automation.scopeSessionId ? [automation.scopeSessionId] : []),
            ...runners.map(runner => runner.sessionId),
        ],
        sessionIds: [...new Set([...ownedSessionIds, ...shares.map(share => share.sessionId),
            ...responsibilitySessionIds, ...workflowAudience.sessionIds,
            ...deploymentAutomationAudiences.flatMap(audience => audience.sessionIds),
            ...runnerAudiences.flatMap(audience => audience.sessionIds)])].sort(),
        discussionIds: discussions.map(discussion => discussion.id).sort(),
        accountIds: [...new Set([accountId, ...machineAccountIds, ...projectSourceAccountIds, ...policyAccountIds,
            ...deploymentAutomationAudiences.flatMap(audience => audience.accountIds),
            ...[...discussionAudiences.values()].flat(), ...workflowAudience.accountIds,
            ...runners.map(runner => runner.creatorAccountId), ...runnerAudiences.flatMap(audience => audience.accountIds)])].sort(),
    };
}

/** Lock the existing parents so in-flight FK insertions become visible before
 * capturing the controller wake that follows Account cascade. */
async function publishAccountNativeCredentialPolicyChangesInTx(tx: Tx, accountId: string): Promise<void> {
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    if (provider !== 'sqlite') {
        await tx.$queryRawUnsafe(provider === 'mysql'
            ? 'SELECT `id` FROM `Session` WHERE `accountId` = ? ORDER BY `id` FOR UPDATE'
            : 'SELECT "id" FROM "Session" WHERE "accountId" = $1 ORDER BY "id" FOR UPDATE', accountId);
        await tx.$queryRawUnsafe(provider === 'mysql'
            ? 'SELECT `id` FROM `TeamCredentialResource` WHERE `custodianAccountId` = ? ORDER BY `id` FOR UPDATE'
            : 'SELECT "id" FROM "TeamCredentialResource" WHERE "custodianAccountId" = $1 ORDER BY "id" FOR UPDATE', accountId);
    }
    await publishNativeCredentialPolicyChangesInTx(tx, { accountId });
}

const pendingErasureSchema = z.object({
    managedResourceDispositions: AccountErasureRequestV1Schema.shape.managedResourceDispositions,
    rentalPress: AccountErasureRequestV1Schema.shape.rentalPress,
    deploymentsMayRemain: z.literal(true).optional(),
    retiringEnvironmentIds: z.array(z.string().min(1)).optional(),
    erasedEnvironmentAudiences: z.array(z.object({
        environmentId: z.string().min(1), accountIds: z.array(z.string().min(1)),
    })).optional(),
});
const pendingAdminErasureSchema = pendingErasureSchema.extend({ actorAccountId: z.string().min(1) });
type PendingErasureFacts = Readonly<{
    deploymentsMayRemain?: true;
    retiringEnvironmentIds?: readonly string[];
    erasedEnvironmentAudiences?: readonly ErasedEnvironmentAudience[];
}>;

function pendingErasureKey(accountId: string, actor: AccountErasureActor): string {
    return (actor.kind === "self" ? pendingSelfErasurePrefix : pendingAdminErasurePrefix) + accountId;
}

function readPendingErasure(row: Readonly<{ key: string; value: string }>): AccountErasureRequest & PendingErasureFacts {
    const value: unknown = JSON.parse(row.value);
    if (row.key.startsWith(pendingSelfErasurePrefix)) {
        const stored = Array.isArray(value)
            ? { managedResourceDispositions: pendingErasureSchema.shape.managedResourceDispositions.parse(value) }
            : pendingErasureSchema.parse(value);
        return { ...stored, accountId: row.key.slice(pendingSelfErasurePrefix.length), actor: { kind: "self" } };
    }
    const { actorAccountId, ...stored } = pendingAdminErasureSchema.parse(value);
    return {
        ...stored,
        accountId: row.key.slice(pendingAdminErasurePrefix.length),
        actor: { kind: "home_administration", actorAccountId },
    };
}

function pendingErasureValue({ actor, managedResourceDispositions, deploymentsMayRemain, retiringEnvironmentIds, erasedEnvironmentAudiences, rentalPress }:
    Pick<AccountErasureRequest, "actor" | "managedResourceDispositions" | "rentalPress"> & PendingErasureFacts): string {
    if (actor?.kind !== "home_administration" && !deploymentsMayRemain && !retiringEnvironmentIds?.length && !erasedEnvironmentAudiences?.length && !rentalPress) {
        return JSON.stringify(managedResourceDispositions ?? []);
    }
    return JSON.stringify({
        managedResourceDispositions: managedResourceDispositions ?? [],
        rentalPress,
        ...(actor?.kind === "home_administration" ? { actorAccountId: actor.actorAccountId } : {}),
        deploymentsMayRemain,
        retiringEnvironmentIds,
        erasedEnvironmentAudiences,
    });
}

type AccountErasureRequest = Readonly<{
    accountId: string;
    now?: Date;
    /** Defaults to the released present-user erasure of one's own Account. */
    actor?: AccountErasureActor;
    managedResourceDispositions?: readonly ManagedResourceDispositionV1[];
    reviewedTeamArtifactIds?: readonly string[];
    rentalPress?: z.output<typeof AccountErasureRequestV1Schema.shape.rentalPress>;
}>;

/**
 * Erases an Account through the sole physical deletion owner. Retirement
 * records self-erasure intent before external IO can interrupt the request.
 */
export async function deleteAccountForErasure(input: AccountErasureRequest): Promise<DeleteAccountForErasureResult> {
    return await eraseAccount(input, "request");
}

// Without members nobody can reopen a Team. Keep its contents and any provider credential still needed for cleanup.
const emptyTeam = {
    memberships: { none: {} }, ownedArtifacts: { none: {} }, machinePools: { none: {} },
    managedMachinePresets: { none: {} }, githubAppRegistrations: { none: {} },
    identityProviderInstances: { none: {} }, identityConnections: { none: {} }, directorySources: { none: {} },
};

async function readTeamsBecomingEmptyInTx(tx: Tx, accountId: string): Promise<ReadonlySet<string>> {
    const candidates = await tx.team.findMany({ where: { ...emptyTeam, memberships: {
        some: { accountId }, none: { accountId: { not: accountId } },
    } }, select: { id: true } });
    const ending = new Set<string>();
    for (const { id } of candidates) if (!await teamHasStandingProviderComputersInTx(tx, [id])) ending.add(id);
    return ending;
}

async function endEmptyTeamInTx(tx: Tx, id: string): Promise<void> {
    if (await teamHasStandingProviderComputersInTx(tx, [id])) return;
    if ((await tx.team.deleteMany({ where: { id, ...emptyTeam } })).count !== 1) return;
    await recordEndedTeamBrokerScopeInTx(tx, id);
    await deleteProjectSourcesOfEndedTeamInTx(tx, id);
    await eraseRetainedBuildAudienceInTx(tx, { kind: 'team', teamId: id });
    await forgetSubscriberInTx(tx, 'team', id, new Date());
}

/** Resumes admitted Account erasures and ends empty Teams on the existing retention sweep cadence. */
export async function finishPendingAccountErasures(): Promise<void> {
    const pending = await inReadSnapshot(tx => tx.simpleCache.findMany({
        where: { OR: [
            { key: { startsWith: pendingSelfErasurePrefix } },
            { key: { startsWith: pendingAdminErasurePrefix } },
        ] },
        select: { key: true, value: true },
    }), { singleStatementRead: true });
    let deleted = 0;
    // The person and a Home administrator can both have asked for the same Account.
    const unfinished = new Set<string>();
    for (const row of pending) {
        try {
            const outside = readOutsideAccountErasure(row.value);
            if (outside) {
                const prefix = row.key.startsWith(pendingSelfErasurePrefix) ? pendingSelfErasurePrefix : pendingAdminErasurePrefix;
                await finishHostedAccountErasure({ accountId: row.key.slice(prefix.length), env: process.env }, row, outside);
                continue;
            }
            const request = readPendingErasure(row);
            if (unfinished.has(request.accountId)) continue;
            const result = await eraseAccount(request, "resume");
            if (result.status === "deleted") {
                deleted++;
            } else if (result.status !== "already-deleted") {
                if (result.status !== "failed") unfinished.add(request.accountId);
                const reason = result.status === "failed" ? result.code : result.status;
                warn({ module: "account-erasure", accountId: request.accountId, reason }, "Account erasure is still pending");
            }
        } catch (error) {
            // Keep custody for a later sweep and let other Accounts proceed.
            warn({ module: "account-erasure", reason: "completion_error", ...readUnexpectedActionErrorDiagnosticV1(error) },
                "Account erasure completion failed");
        }
    }
    const idleTeamIds = await inReadSnapshot(listTeamIdsWithIdleComputeProvidersInTx, { singleStatementRead: true });
    for (const ids of portableQueryChunks({ values: idleTeamIds, bindingsPerValue: 1 })) {
        const teams = await inReadSnapshot(tx => tx.team.findMany({
            where: { id: { in: [...ids] }, ...emptyTeam }, select: { id: true },
        }), { singleStatementRead: true });
        for (const { id } of teams) {
            try {
                await inTx(tx => endEmptyTeamInTx(tx, id));
            } catch (error) {
                warn({ module: "account-erasure", teamId: id, reason: "completion_error", ...readUnexpectedActionErrorDiagnosticV1(error) },
                    "Empty Team erasure completion failed");
            }
        }
    }
    await drainEndedTeamBrokerScopes();
    if (pending.length > 0) {
        log({ module: "account-erasure", examined: pending.length, deleted }, "Account erasure completion sweep ran");
    }
}

async function eraseRetainedBuildAudienceInTx(
    tx: Tx,
    subject: { kind: 'account'; accountId: string } | { kind: 'team'; teamId: string },
): Promise<void> {
    const { sql, identifier, dialect } = storageSql();
    const scope = identifier('audienceApproval');
    const accountId = subject.kind === 'account' ? subject.accountId : null;
    const reader = subject.kind === 'account' ? { accountId: subject.accountId } : { teamId: subject.teamId };
    const readerPath = subject.kind === 'account' ? '$.accountId' : '$.teamId';
    const readerId = subject.kind === 'account' ? subject.accountId : subject.teamId;
    const storedReader = JSON.stringify({ principals: [reader] });
    const matchesReader = dialect === 'postgres'
        ? sql.sql`${scope} @> ${storedReader}::jsonb`
        : dialect === 'mysql'
            ? sql.sql`JSON_CONTAINS(${scope}, ${storedReader})`
            : sql.sql`EXISTS (
                SELECT 1 FROM json_each(${scope}, '$.principals') AS principal
                WHERE json_extract(principal.value, ${readerPath}) = ${readerId}
            )`;
    const requester = JSON.stringify({ requesterAccountId: accountId });
    const matchesRequester = dialect === 'postgres'
        ? sql.sql`${scope} @> ${requester}::jsonb`
        : dialect === 'mysql'
            ? sql.sql`JSON_CONTAINS(${scope}, ${requester})`
            : sql.sql`json_extract(${scope}, '$.requesterAccountId') = ${accountId}`;
    const matches = accountId === null ? matchesReader : sql.sql`(${matchesRequester} OR ${matchesReader})`;
    const rows = await tx.$queryRaw<{ artifactId: string; number: number }[]>(sql.sql`
        SELECT ${identifier('artifactId')}, ${identifier('number')} FROM ${identifier('ArtifactDesignBuild')}
        WHERE ${scope} IS NOT NULL AND ${matches}
        ORDER BY ${identifier('artifactId')}, ${identifier('number')}
        ${dialect === 'sqlite' ? sql.empty : sql.sql`FOR UPDATE`}
    `);
    for (const address of rows) {
        const where = { artifactId_number: address };
        const row = await tx.artifactDesignBuild.findUnique({ where, select: { audienceApproval: true } });
        const parsed = ArtifactDesignBuildAudienceScopeV1Schema.safeParse(row?.audienceApproval);
        if (!parsed.success) continue;
        const scope = parsed.data;
        const audienceApproval = scope.requesterAccountId === accountId ? getActivePrismaRuntime().DbNull
            : {
                ...scope,
                principals: scope.principals.filter(principal => subject.kind === 'account'
                    ? principal.kind !== 'account' || principal.accountId !== subject.accountId
                    : !('teamId' in principal) || principal.teamId !== subject.teamId),
            };
        await tx.artifactDesignBuild.update({ where, data: { audienceApproval } });
    }
}

/** Owns retirement, idempotent external cleanup, and the fenced database purge. */
export async function readManualAccountManagedResourceDependenciesInTx(tx: Tx, accountId: string): Promise<readonly ManagedResourceDependencyV1[]> {
    const hostedIdsHandledByErasure = new Set(await listHostedManagedMachineIdsForAccountInTx(tx, accountId));
    return readManagedResourceDependenciesInTx(tx, { kind: "account", accountId, hostedIdsHandledByErasure });
}

/** The read-only deterministic refusal checks used by both preview and retirement. */
export async function readAccountErasureBlockingPreconditionInTx(
    tx: Tx, accountId: string, fence: 'read' | 'account-mutation' = 'read', previewSharedEnvironments?: SharedEnvironmentPreview,
    previewTeamComputerLoss = false, previewTeamContentLoss = false, captureErasedEnvironmentAudiences = false,
) {
    const ownership = await assertHomeOwnershipSurvivesTransitionInTx(tx, {
        targetAccountId: accountId, removesAccount: true,
    });
    if (ownership.status === "rejected") return { status: "rejected" as const, code: ownership.code };
    const teamOwnership = await assertTeamOwnershipAllowsAccountErasureInTx(tx, {
        accountId, includeSoleOwnerTeams: true,
    });
    if (teamOwnership.status === "rejected") return { status: "rejected" as const, code: teamOwnership.code };
    const teamArtifactsLosingCustody = await readTeamArtifactCustodyLossInTx(tx, { accountId, fence, accountEnds: true });
    const deploymentCleanup = await purgeRetiredAccountDeploymentGraphInTx(tx, {
        accountId, preflight: true, endingTeamIds: await readTeamsBecomingEmptyInTx(tx, accountId),
        previewSharedEnvironments, previewTeamComputerLoss, previewTeamContentLoss, captureErasedEnvironmentAudiences,
        strandedTeamArtifactIds: teamArtifactsLosingCustody.map(({ artifactId }) => artifactId),
    });
    if (deploymentCleanup.status === "rejected") return deploymentCleanup;
    return { status: "ok" as const, soleOwnerTeams: teamOwnership.soleOwnerTeams ?? [],
        retiringEnvironmentControllerIds: deploymentCleanup.retiringEnvironmentControllerIds,
        retiringEnvironmentIds: deploymentCleanup.retiringEnvironments.map(environment => environment.id),
        deploymentContentSourceIds: [...new Set([...deploymentCleanup.retiringSetups.keys(), ...deploymentCleanup.retiringDefaults.keys(),
            ...deploymentCleanup.changedTeamSourceIds])],
        transferringArtifactIds: deploymentCleanup.transferringArtifactIds,
        teamArtifactsLosingCustody,
        teamEnvironmentsLosingContent: deploymentCleanup.teamEnvironmentsLosingContent,
        teamEnvironmentsLosingOwnComputer: deploymentCleanup.teamEnvironmentsLosingOwnComputer,
        remainingDeployments: deploymentCleanup.remainingDeployments, sharedEnvironments: deploymentCleanup.sharedEnvironments,
        erasedEnvironmentAudiences: deploymentCleanup.erasedEnvironmentAudiences };
}

async function eraseAccount(input: AccountErasureRequest, invocation: "request" | "resume"): Promise<DeleteAccountForErasureResult> {
    const actor: AccountErasureActor = input.actor ?? { kind: "self" };
    const pendingKey = pendingErasureKey(input.accountId, actor);
    const pendingKeys = pendingAccountErasureKeys(input.accountId);
    const fenceAccounts = async (tx: Tx, admittingActorAccountId: string | null,
        environmentControllerIds?: readonly string[], deploymentContentSourceIds?: readonly string[],
        retiringEnvironmentIds?: readonly string[], publicationAccountIds: readonly string[] = [],
    ) => {
        const captured = await readAccountErasureScopeInTx(tx, input.accountId, deploymentContentSourceIds, retiringEnvironmentIds);
        await acquireAccountLifecycleAdmissionInTx(tx, {
            accountId: input.accountId,
            additionalAccountIds: [...captured.accountIds, ...publicationAccountIds,
                ...(admittingActorAccountId ? [admittingActorAccountId] : [])],
            additionalSessionIds: captured.sessionIds,
            includeLifecyclePublications: true,
            accountErasure: true,
            environmentControllerIds,
        });
        // A wait may expose a newly authored/received grant or cleanup resource.
        // Replay complete admission; never extend its sorted cohort afterward.
        const current = await readAccountErasureScopeInTx(tx, input.accountId, deploymentContentSourceIds, retiringEnvironmentIds);
        const grew = (ids: readonly string[], previous: readonly string[]) => {
            const admitted = new Set(previous);
            return ids.some(id => !admitted.has(id));
        };
        if (grew(current.machineIds, captured.machineIds)
            || grew(current.sessionIds, captured.sessionIds) || grew(current.discussionIds, captured.discussionIds)
            || grew(current.accountIds, captured.accountIds)) {
            throw new TransactionReplayRequiredError('transaction-account-audience-changed');
        }
        return current;
    };
    const capturePreflight = async (tx: Tx) => {
        const erasureScope = await fenceAccounts(tx, actor.kind === "home_administration" ? actor.actorAccountId : null);
        const fence = await acquireAccountEncryptionTransitionFenceInTx(
            tx,
            input.accountId,
            "exclusive",
        );
        if (fence.status === "account_not_found") {
            const actorRejection = await admitAccountErasureActorForAbsentTargetInTx(tx, actor);
            if (actorRejection) return { status: "rejected" as const, code: actorRejection };
            const markers = await tx.simpleCache.findMany({
                where: { key: { in: pendingKeys } },
                select: { value: true },
            });
            for (const { value } of markers) {
                const outside = readOutsideAccountErasure(value);
                if (outside) return { status: "outside-pending" as const, pending: outside.pending };
            }
            return { status: "already-deleted" as const };
        }
        if (fence.status === "account_inconsistent") {
            throw new Error("Plugin Account deletion requires a consistent Account encryption mode.");
        }
        const pendingRows = await tx.simpleCache.findMany({
            where: { key: { in: pendingKeys } }, select: { key: true, value: true },
        });
        const pendingIntents = pendingRows.map(row => ({ key: row.key, ...readPendingErasure(row) }));
        let dispositions = input.managedResourceDispositions;
        // Keep the original close decision if a later authenticated request retries retirement.
        const rentalPress = pendingIntents.find(intent => intent.rentalPress)?.rentalPress
            ?? (actor.kind === 'self' ? input.rentalPress : undefined);
        if (invocation === "resume") {
            const intent = pendingIntents.find(row => row.key === pendingKey);
            if (!intent) return { status: "already-deleted" as const };
            const lifecycle = await tx.account.findUniqueOrThrow({ where: { id: input.accountId }, select: { status: true } });
            if (lifecycle.status !== "disabled") {
                await tx.simpleCache.delete({ where: { key: pendingKey } });
                return { status: "rejected" as const, code: "account_erasure_incomplete" as const };
            }
            dispositions = intent.managedResourceDispositions;
        }
        // Decide authority for each new request before retirement. The durable
        // marker carries the admitted actor through a later cleanup sweep.
        const actorRejection = invocation === "request"
            ? await admitAccountErasureActorInTx(tx, { actor, accountId: input.accountId }) : null;
        if (actorRejection) return { status: "rejected" as const, code: actorRejection };
        // The preview and retirement consume the same canonical ownership and deployment checks.
        const previousEnvironmentAudiences = pendingIntents.find(intent => intent.erasedEnvironmentAudiences)?.erasedEnvironmentAudiences;
        const precondition = await readAccountErasureBlockingPreconditionInTx(tx, input.accountId, 'account-mutation',
            undefined, false, false, previousEnvironmentAudiences === undefined);
        if (precondition.status === "rejected") return precondition;
        // Recheck the exact disclosure under the same custody locks as retirement.
        const items = precondition.teamArtifactsLosingCustody;
        const reviewedTeamArtifactIds = new Set(input.reviewedTeamArtifactIds);
        if (items.some(({ artifactId }) => !reviewedTeamArtifactIds.has(artifactId))) {
            return { status: "rejected" as const, code: ARTIFACT_KEY_HANDOFF_REQUIRED_V1, items };
        }
        // The target Link grants are withdrawn here. Keep their audience in the
        // admitted intent so the release transaction can still wake those guests.
        const erasedEnvironmentAudiences = previousEnvironmentAudiences ?? precondition.erasedEnvironmentAudiences ?? [];

        const resources = await readManualAccountManagedResourceDependenciesInTx(tx, input.accountId);
        if (pendingIntents.length > 0 && dispositions) {
            // A previous pass may already have released a reviewed resource.
            const currentIds = new Set(resources.map(resource => resource.managedId));
            dispositions = dispositions.filter(disposition => currentIds.has(disposition.managedId));
        }
        if (!acceptsManagedResourceDispositions(resources, dispositions)) {
            return { status: "rejected" as const, code: "account_erasure_managed_resources_review_required" as const, resources };
        }

        // Terminal disable and credential revocation commit before the first
        // irreversible external delete. This is what makes the final deletion
        // safe to attempt: once the Account is inactive it can no longer be
        // assigned a Home role, promoted to Team owner, or named as a
        // provisioning target, so it cannot acquire required ownership while
        // its blobs are being removed. An upload still being written, here or on
        // another API replica, can't settle any more and removes its own file; one
        // whose Server stopped is deleted below by its writing entry. A retry of an already-retired Account
        // reports `unchanged` and proceeds.
        const retired = await setAccountStatusInTx(tx, {
            actorAccountId: input.accountId,
            targetAccountId: input.accountId,
            status: "disabled",
            authority: "account_erasure",
        });
        if (retired.status === "rejected") {
            return retired.code === "home_owner_transfer_required"
                ? { status: "rejected" as const, code: "home_owner_transfer_required" as const }
                : { status: "already-deleted" as const };
        }
        await retireTeamArtifactsForAccountErasureInTx(tx, input.accountId, precondition.teamArtifactsLosingCustody);
        // Retirement can commit even when external cleanup leaves the Account in place.
        await clearManagedServerEnrollmentsInTx(tx, input.accountId);
        await withdrawHostedEscrowArmsInTx(tx, input.accountId, input.now ?? new Date(), 'hosted_escrow');
        for (const team of precondition.soleOwnerTeams) {
            await enqueueEndingTeamBillingInTx(tx, team, process.env);
        }
        const firstRequest = pendingIntents.length === 0;
        const alreadyRetiring = invocation === "request" && retired.status === "unchanged" && !firstRequest;
        const deploymentsMayRemain = pendingIntents.some(intent => intent.deploymentsMayRemain)
            || precondition.remainingDeployments.length > 0;
        if (invocation === "request") {
            const retiringEnvironmentIds = new Set(pendingIntents.flatMap(intent => intent.retiringEnvironmentIds ?? []));
            const value = pendingErasureValue({
                actor, managedResourceDispositions: dispositions, rentalPress,
                ...(deploymentsMayRemain ? { deploymentsMayRemain: true } : {}),
                ...(retiringEnvironmentIds.size > 0 ? { retiringEnvironmentIds: [...retiringEnvironmentIds] } : {}),
                ...(erasedEnvironmentAudiences.length > 0 ? { erasedEnvironmentAudiences } : {}),
            });
            await tx.simpleCache.upsert({
                where: { key: pendingKey },
                create: { key: pendingKey, value },
                update: { value },
            });
        }
        // Public disclosure and other people's access retire with the Account, not after retryable physical IO.
        await publishAccountNativeCredentialPolicyChangesInTx(tx, input.accountId);
        await withdrawErasedAccountAccessInTx(tx, { accountId: input.accountId,
            machineIds: erasureScope.machineIds, machineAccountIds: erasureScope.machineAccountIds,
            transferringArtifactIds: precondition.transferringArtifactIds });
        await withdrawPublicProfileInTx(tx, input.accountId);
        await eraseAccountSupporterProfileInTx(tx, input.accountId);
        // An administrator's erasure is audited when access is revoked and again when the
        // Account is gone, so an erasure that stops in between still has its row (§3.9).
        if (actor.kind === "home_administration" && retired.status === "applied") {
            await recordHomeAdministrationEventInTx(tx, {
                actor: { kind: "account", accountId: actor.actorAccountId },
                target: { kind: "account", id: input.accountId },
                detail: { action: "account.delete", summary: { outcome: "disabled_pending_completion" } },
            });
        }
        await erasePrematerializedEphemeralRunnerActivationsForAccountInTx(tx, {
            creatorAccountId: input.accountId,
        });
        return {
            status: "captured" as const,
            alreadyRetiring,
            firstRequest,
            dispositions,
            rentalPress,
            retiringEnvironmentControllerIds: precondition.retiringEnvironmentControllerIds,
            deploymentContentSourceIds: precondition.deploymentContentSourceIds,
            retiringEnvironmentIds: precondition.retiringEnvironmentIds,
            erasedEnvironmentAudiences,
            deploymentsMayRemain,
            soleOwnerTeamIds: new Set(precondition.soleOwnerTeams.map(team => team.id)),
            locators: await captureAccountErasureBlobLocatorsInTx(tx, input.accountId),
        };
    };
    const preflight = await inTx(capturePreflight, {
        isolationLevel: "ReadCommitted", transactionClass: "account-erasure.retire",
    }).catch((error: unknown) => {
        // Retirement is one transaction, so this failure rolled back before
        // anything was revoked or deleted. Storage errors keep their own
        // retryable mapping; every other cause is a typed, retryable no-op.
        if (isTransactionStorageError(error)) throw error;
        warn({ module: "account-erasure", reason: "retire_failed", invocation, ...readUnexpectedActionErrorDiagnosticV1(error) },
            "Account erasure retirement failed; nothing was deleted");
        return { status: "not_started" as const };
    });
    if (preflight.status === "not_started") return { status: "failed", code: "account_erasure_not_started" };
    if (preflight.status === "outside-pending") return { status: "deleted", unconfirmedExternalSteps: preflight.pending };
    if (preflight.status === "already-deleted") return { status: "already-deleted" };
    if (preflight.status === "rejected") {
        if (preflight.code === ARTIFACT_KEY_HANDOFF_REQUIRED_V1) return { status: "failed", code: preflight.code, items: preflight.items };
        if (preflight.code === "account_erasure_managed_resources_review_required") return { status: "failed", code: preflight.code, resources: preflight.resources };
        if (preflight.code === "account_erasure_deployment_cleanup_required") return { status: "failed", code: preflight.code, blocker: preflight.blocker };
        return { status: "failed", code: preflight.code };
    }
    // The actor was admitted above; Phase C finishes this admitted invocation.
    const capturedLocators = preflight.locators;

    const deletedLocators = await deleteAccountErasureBlobLocators(capturedLocators);
    const unconfirmed = await attemptOrdinaryHostedMachineErasure(input.accountId, {
        attempt: !preflight.alreadyRetiring, invocation,
    });
    const readingOwnAccount = actor.kind === "self" || actor.actorAccountId === input.accountId;
    const unconfirmedMachines = unconfirmed.map(({ machine }) => readingOwnAccount ? machine : { managedId: machine.managedId });
    const outsideNotice = { ...(unconfirmedMachines.length ? { unconfirmedMachines } : {}),
        ...(preflight.deploymentsMayRemain ? { deploymentsMayRemain: true as const } : {}) };
    const pendingManagedIds = unconfirmed.filter(({ blocksPurge }) => blocksPurge).map(({ machine }) => machine.managedId);

    // From here on the erasure commits in steps: what Deployments and releases still refer to goes,
    // then the growing collections in bounded rounds, then the Account itself.
    // ReadCommitted lets late publication allocate current cursors for the wider
    // Home/Team/Session audience, including Accounts updated during this cleanup.
    const stopped = (result: StoppedErasure["result"]): StoppedErasure => ({ status: "stopped", result });
    const pendingWithNotice = async (result: StoppedErasure["result"]): Promise<StoppedErasure["result"]> => {
        if (result.status !== "disabled_pending_completion") return result;
        if (preflight.firstRequest) await eraseBackupVaultForAccount(input.accountId, process.env);
        return { ...result, ...outsideNotice };
    };
    /** The Account must still be the one Phase A retired. A reactivated Account is a
     * partially erased Account that something restored, and deleting on would silently
     * finish an erasure its owner may have since revoked. */
    const admitRetiredAccount = async (tx: Tx) => {
        const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, input.accountId, "exclusive");
        if (fence.status === "account_not_found") return stopped({ status: "already-deleted" });
        if (fence.status === "account_inconsistent") {
            throw new Error("Plugin Account deletion requires a consistent Account encryption mode.");
        }
        const lifecycle = await tx.account.findUnique({ where: { id: input.accountId }, select: { status: true } });
        if (!lifecycle) return stopped({ status: "already-deleted" });
        if (lifecycle.status !== "disabled") {
            await tx.simpleCache.deleteMany({ where: { key: { in: pendingKeys } } });
            return stopped({ status: "failed", code: "account_erasure_incomplete" });
        }
        return { status: "admitted" as const };
    };
    /** The complete review, before the first content row goes and again before the Account row does. */
    const admitDeletion = async (tx: Tx, environmentControllerIds: readonly string[], deploymentContentSourceIds?: readonly string[],
        retiringEnvironmentIds?: readonly string[], publicationAccountIds?: readonly string[],
    ) => {
        // Retirement already removed this Account from active ownership and
        // prevents new ownership/admission. Its existing Account fence also
        // serializes Session, content and managed-resource publication.
        const erasureScope = await fenceAccounts(tx, null, environmentControllerIds, deploymentContentSourceIds, retiringEnvironmentIds, publicationAccountIds);
        const admission = await admitRetiredAccount(tx);
        if (admission.status === "stopped") return admission;
        // Ownership is rechecked defensively: another transaction may have
        // demoted or retired the remaining owners while the external objects
        // were being deleted.
        const ownership = await assertHomeOwnershipSurvivesTransitionInTx(tx, {
            targetAccountId: input.accountId,
            removesAccount: true,
        });
        if (ownership.status === "rejected") return stopped({ status: "failed", code: ownership.code });
        const teamOwnership = await assertTeamOwnershipAllowsAccountErasureInTx(tx, {
            accountId: input.accountId, includeSoleOwnerTeams: true,
        });
        if (teamOwnership.status === "rejected") return stopped({ status: "failed", code: teamOwnership.code });
        for (const team of teamOwnership.soleOwnerTeams ?? []) {
            if (!preflight.soleOwnerTeamIds.has(team.id)) await enqueueEndingTeamBillingInTx(tx, team, process.env);
        }
        // Retirement already committed. Preserve custody and report pending
        // deletion; the next Home owner request reviews the current resource
        // before erasure can continue.
        const resources = await readManualAccountManagedResourceDependenciesInTx(tx, input.accountId);
        const currentLocators = await captureAccountErasureBlobLocatorsInTx(tx, input.accountId);
        if (!acceptsManagedResourceDispositions(resources, preflight.dispositions)
            || !coversAccountErasureBlobLocators(currentLocators, capturedLocators)) {
            return stopped({ status: "disabled_pending_completion" });
        }
        return { status: "admitted" as const, erasureScope, currentLocators, endingTeamIds: await readTeamsBecomingEmptyInTx(tx, input.accountId) };
    };
    const stepFailed = (step: string) => (error: unknown) => {
        if (error instanceof PendingArtifactBlobErasure) return stopped({ status: "disabled_pending_completion" });
        // Phase A already committed credential revocation, and each step is one
        // transaction, so a failure here rolled back only that step. It can
        // neither become a no-effect refusal nor certify physical deletion: the
        // admitted intent remains durable for the next sweep or an explicit
        // Home-owner recovery, and the caller learns exactly that.
        warn({ module: "account-erasure", reason: "purge_failed", accountId: input.accountId, step, invocation,
            ...readUnexpectedActionErrorDiagnosticV1(error) },
            "Account erasure purge failed; the retired Account remains pending completion");
        return stopped({ status: "disabled_pending_completion" });
    };

    const released = await inTx(async (tx) => {
        const admission = await admitDeletion(tx, preflight.retiringEnvironmentControllerIds, preflight.deploymentContentSourceIds,
            preflight.retiringEnvironmentIds, preflight.erasedEnvironmentAudiences.flatMap(({ accountIds }) => accountIds));
        if (admission.status === "stopped") return admission;
        // Run deletion cascades the only locator, including for Team receipts.
        const deletedRunFileIds = new Set(deletedLocators.workflowRunFiles.map(({ id }) => id));
        if (admission.currentLocators.workflowRunFiles.some(({ id }) => !deletedRunFileIds.has(id))) {
            return stopped({ status: "disabled_pending_completion" });
        }
        // The deployment owner validates closure before its first mutation, so a refusal changes nothing.
        const deploymentCleanup = await purgeRetiredAccountDeploymentGraphInTx(tx, {
            accountId: input.accountId, endingTeamIds: admission.endingTeamIds,
            erasedEnvironmentAudiences: preflight.erasedEnvironmentAudiences,
            deleteErasedBlobRows: async artifactIds => {
                const transferring = new Set(artifactIds);
                const deletedIds = new Set(deletedLocators.artifactBlobs.map(({ id }) => id));
                if (admission.currentLocators.artifactBlobs.some(({ id, artifactId }) =>
                    transferring.has(artifactId) && !deletedIds.has(id))) {
                    // The Account keeps the file locators for the existing erasure retry.
                    throw new PendingArtifactBlobErasure();
                }
                await deleteErasedBlobRowsInTx(tx, input.accountId, deletedLocators);
            },
        });
        if (deploymentCleanup.status === "rejected") {
            return stopped({ status: "failed", code: deploymentCleanup.code, blocker: deploymentCleanup.blocker });
        }
        for (const ids of portableQueryChunks({
            values: deletedLocators.workflowRunFiles.map(({ id }) => id), bindingsPerValue: 1, fixedBindings: 1,
        })) {
            await tx.workflowRunFile.deleteMany({ where: { run: { accountId: input.accountId }, id: { in: [...ids] } } });
        }
        // Before the Sessions and Automations these receipts point to are deleted.
        await detachTeamOwnedWorkflowReceiptsInTx(tx, input.accountId);
        await eraseProjectSourceAccountReferencesInTx(tx, input.accountId, deploymentCleanup.retiringSetups);
        await eraseTeamRequiredReviewerInTx(tx, input.accountId, admission.erasureScope.reviewPolicyTeamIds);
        // A release keeps its package Artifacts from being deleted.
        await tx.accountPluginUiArtifact.deleteMany({ where: { release: { accountId: input.accountId } } });
        await tx.accountPluginRelease.deleteMany({ where: { accountId: input.accountId } });
        const pendingRows = await tx.simpleCache.findMany({
            where: { key: { in: pendingKeys } }, select: { key: true, value: true },
        });
        const pendingIntents = pendingRows.map(row => ({ key: row.key, ...readPendingErasure(row) }));
        const newEnvironmentIds = deploymentCleanup.retiringEnvironments.map(environment => environment.id);
        const retiringEnvironmentIds = [...new Set([
            ...pendingIntents.flatMap(intent => intent.retiringEnvironmentIds ?? []), ...newEnvironmentIds,
        ])];
        // Preserve the analytics targets in the same commit that removes their Deployment rows.
        if (newEnvironmentIds.length > 0) {
            for (const { key, ...intent } of pendingIntents) {
                await tx.simpleCache.update({
                    where: { key }, data: { value: pendingErasureValue({ ...intent, retiringEnvironmentIds }) },
                });
            }
        }
        return { status: "released" as const, retiringEnvironmentIds };
    }, { isolationLevel: "ReadCommitted", transactionClass: "account-erasure.release-references" }).catch(stepFailed("release-references"));
    if (released.status === "stopped") return pendingWithNotice(released.result);

    const rows = await deleteErasedAccountRows({
        accountId: input.accountId,
        admit: async (tx, audience) => {
            const scope = audience ? await fenceAccounts(tx, null, []) : null;
            const admission = await admitRetiredAccount(tx);
            return admission.status === "stopped" ? admission : { status: "admitted", scope };
        },
        // A request keeps the time one erasure transaction could always take; the sweep finishes the rest.
        ...(invocation === "request" ? { maxElapsedMs: readDatabaseTransactionTimeoutsFromEnv(
            process.env, getDbProviderFromEnv(process.env, "postgres")).timeoutMs } : {}),
    });
    if (rows.status === "stopped") return pendingWithNotice(rows.result);
    if (rows.status === "unfinished") return pendingWithNotice({ status: "disabled_pending_completion" });

    const purged = await inTx(async (tx) => {
        const sharedCheckTargets = await readSharedChartCheckRecipientErasureTargetsInTx(tx, input.accountId);
        const admission = await admitDeletion(tx, [], undefined, undefined, sharedCheckTargets.map(target => target.accountId));
        if (admission.status === "stopped") return admission;
        await eraseSharedChartCheckRecipientInTx(tx, input.accountId, sharedCheckTargets.map(target => target.id));
        const { erasureScope, currentLocators } = admission;
        const pending = pendingManagedIds.length > 0 || !coversAccountErasureBlobLocators(currentLocators, deletedLocators);
        await tx.publicShareAccessLog.deleteMany({ where: { userId: input.accountId } });
        await deleteRetiredAccountSessionsInTx(tx, {
            accountId: input.accountId,
            sessionIds: erasureScope.ownedSessionIds,
            scopedLifecycleSessionIds: erasureScope.scopedLifecycleSessionIds,
        });
        await erasePrematerializedEphemeralRunnerActivationsForAccountInTx(tx, {
            creatorAccountId: input.accountId,
        });
        await clearSessionResponsibilitiesForAccountRemovalInTx(tx, { accountId: input.accountId });
        // Requester erasure removes its tuples, never a foreign Machine.
        // Custodian erasure also removes every tuple referencing its Machines,
        // but foreign requester Sessions and their retained history survive.
        await tx.accessKey.deleteMany({ where: { accountId: input.accountId } });
        await tx.usageReport.deleteMany({ where: { accountId: input.accountId } });
        await tx.accountPushToken.deleteMany({ where: { accountId: input.accountId } });
        const brokerOperations = await readAccountErasureBrokerOperationsInTx(tx, input.accountId);
        // The Broker's existing outside marker can take its request only when the Account is deleted.
        const retainedManagedIds = new Set(pending ? [...pendingManagedIds, ...brokerOperations.map(({ managedId }) => managedId)] : []);
        const managedOwner = { custodianAccountId: input.accountId };
        const managed = await tx.managedMachine.findMany({ where: managedOwner, select: { id: true } });
        const removedManagedIds = managed.map(({ id }) => id).filter(id => !retainedManagedIds.has(id));
        // Any machine still needed by provider cleanup keeps its enrollment and operation.
        const retainedMachines: Array<
            Parameters<typeof eraseRetainedAccountContentInTx>[2][number] & { enrolledMachineId: string | null }
        > = [];
        for (const ids of portableQueryChunks({ values: [...retainedManagedIds], bindingsPerValue: 1, fixedBindings: 2 })) {
            retainedMachines.push(...await tx.managedMachine.findMany({
                where: { ...managedOwner, id: { in: [...ids] } },
                select: { id: true, enrolledMachineId: true, bootstrapCredentialRef: true, launch: true, admittedInput: true, reviewedFacts: true },
            }));
        }
        if (retainedManagedIds.size === 0) {
            await tx.managedMachine.deleteMany({ where: managedOwner });
        } else {
            for (const ids of portableQueryChunks({ values: removedManagedIds, bindingsPerValue: 1, fixedBindings: 1 })) {
                await tx.managedMachine.deleteMany({ where: { ...managedOwner, id: { in: [...ids] } } });
            }
        }
        const retainedEnrollmentIds = new Set(retainedMachines.map(({ enrolledMachineId }) => enrolledMachineId));
        const machines = await tx.machine.findMany({ where: { accountId: input.accountId }, select: { id: true } });
        const removedMachineIds = machines.map(({ id }) => id).filter(id => !retainedEnrollmentIds.has(id));
        const outside = makeInitialOutsideAccountErasure(brokerOperations.map(({ request }) => request), process.env, preflight.rentalPress);
        const marker = { key: pendingKey, value: JSON.stringify(outside) };
        await eraseMachineMaintenancePoliciesForAccountInTx(tx, input.accountId);
        await eraseAutomaticMachineRestartsForAccountInTx(tx, input.accountId);
        await deleteErasedAccountMachinesInTx(tx, { accountId: input.accountId,
            machineIds: removedMachineIds, machineAccountIds: erasureScope.machineAccountIds });
        await cleanupPluginWebhooksForAccountDeletionTxV1(tx, {
            accountId: input.accountId,
            ...(input.now ? { now: input.now } : {}),
        });
        // Publish the physical removal in the same transaction. The existing
        // AccountChange owner schedules its socket wake after commit, so no
        // observer can refresh between this marker and the row deletion.
        await publishHomeGovernanceChangedInTx(tx, {
            facet: "roster",
            excludeAccountIds: [input.accountId],
        });
        // Publish while memberships still identify the exact affected Teams.
        await publishAccountTeamMembershipsChangedInTx(tx, {
            accountId: input.accountId,
            excludeAccountIds: [input.accountId],
            accountErasing: true,
        });
        // This already-exclusively-admitted erasure is the sole resource-tail
        // exception: allocate queued invalidations before the Account and its
        // retained rows disappear through their existing FK cascades/SET NULL.
        const deletedAccountId = input.accountId;
        // Deployment purge already queued the retiring Environment controllers.
        await markAccountChangesBatch(tx, await readAccountAssignmentResidencyChangesInTx(tx, deletedAccountId, { environmentControllerIds: [] }));
        enqueueAccountChangePublication(tx, [deletedAccountId], async publicationTx => {
            const usageResources = await publicationTx.usageEvent.groupBy({
                by: ['teamCredentialResourceId'], _min: { observedAt: true }, _max: { observedAt: true },
                where: { accountId: deletedAccountId, teamCredentialResourceId: { not: null } },
            });
            await clearAccountPlanAddOnsInTx(publicationTx, deletedAccountId);
            await clearProviderPlanCandidatesInTx(publicationTx, deletedAccountId);
            await clearAccountBillingReconciliationInTx(publicationTx, deletedAccountId);
            await eraseMachineRecoveryNoticeRequestsForAccountInTx(publicationTx, deletedAccountId);
            await eraseManagedComputerNoticeEpisodesForAccountInTx(publicationTx, deletedAccountId);
            await releaseErasedAccountCloudGrowthUsageInTx(publicationTx, deletedAccountId);
            await publicationTx.hostedUsageBucket.deleteMany({ where: { ownerKind: 'account', ownerId: deletedAccountId } });
            await anonymizeAccountDailyCostsInTx(publicationTx, deletedAccountId);
            await anonymizeAccountProviderSpendInTx(publicationTx, deletedAccountId, input.now ?? new Date(), retainedManagedIds);
            await eraseSessionRetentionNoticeInTx(publicationTx, deletedAccountId);
            const catalogChanged = await eraseCommunityIndexAccountInTx(publicationTx, deletedAccountId);
            await deleteDiscussionMessageReactionsInTx(publicationTx, { ownerAccountId: deletedAccountId });
            await publicationTx.homeAdministrationEvent.deleteMany({ where: { OR: [
                { actorAccountId: deletedAccountId },
                {
                    targetKind: "account", targetId: deletedAccountId,
                    // The existing retirement audit remains visible until final deletion.
                    ...(pending ? { action: { not: "account.delete" } } : {}),
                },
            ] } });
            for (const ids of portableQueryChunks({ values: removedManagedIds, bindingsPerValue: 1, fixedBindings: 1 })) {
                await publicationTx.homeAdministrationEvent.deleteMany({
                    where: { targetKind: "machine", targetId: { in: [...ids] } },
                });
            }
            // Team grants retain their authority and anonymize their author through the FK.
            // Account-owned grants keep the original author-erasure withdrawal.
            await publicationTx.artifactGrant.deleteMany({
                where: { createdByAccountId: deletedAccountId, artifact: { accountId: { not: null } } },
            });
            // Other people's Artifacts stay, without the id of who wrote them. This is
            // not an edit: `updateMany` would set `updatedAt` on their Artifacts. The
            // Artifact comes first: a save copies its writer into a retained version.
            const { sql, identifier } = storageSql();
            await publicationTx.$executeRaw(sql.sql`UPDATE ${identifier("Artifact")} SET ${identifier("bodyWrittenBy")} = NULL
                WHERE ${identifier("bodyWrittenBy")} = ${deletedAccountId}`);
            await publicationTx.artifactRevision.updateMany({ where: { bodyWrittenBy: deletedAccountId }, data: { bodyWrittenBy: null } });
            // Board items likewise keep their place in other people's Sessions.
            await publicationTx.$executeRaw(sql.sql`UPDATE ${identifier("SessionSystemRecord")} SET ${identifier("contentWriterAccountId")} = NULL
                WHERE ${identifier("contentWriterAccountId")} = ${deletedAccountId}`);
            await eraseRetainedBuildAudienceInTx(publicationTx, { kind: 'account', accountId: deletedAccountId });
            await deleteErasedAccountRunsInTx(publicationTx, deletedAccountId);
            await eraseReviewHandoversForAccountInTx(publicationTx, deletedAccountId);
            const teamIds = (await publicationTx.teamMembership.findMany({ where: { accountId: deletedAccountId }, select: { teamId: true } }))
                .map(({ teamId }) => teamId);
            await publicationTx.artifactRevisionAcceptance.updateMany({
                where: { acceptedBy: deletedAccountId }, data: { acceptedBy: null, actorKind: null, actorId: null },
            });
            if (pending) {
                await eraseRetainedAccountContentInTx(publicationTx, deletedAccountId, retainedMachines);
                await publicationTx.teamMembership.deleteMany({ where: { accountId: deletedAccountId } });
            } else {
                // Commit the minimum outside custody atomically with the physical purge.
                await publicationTx.simpleCache.deleteMany({ where: { key: { in: pendingKeys, not: marker.key } } });
                await publicationTx.simpleCache.upsert({
                    where: { key: marker.key }, create: marker, update: { value: marker.value },
                });
                await publicationTx.account.delete({ where: { id: deletedAccountId } });
            }
            for (const id of teamIds) await endEmptyTeamInTx(publicationTx, id);
            await refreshTeamCredentialUsageCountersInTx(publicationTx, {
                resourceIds: usageResources.flatMap(row => row.teamCredentialResourceId ? [row.teamCredentialResourceId] : []),
                changedObservedAts: usageResources.flatMap(row => [
                    ...(row._min.observedAt ? [row._min.observedAt] : []),
                    ...(row._max.observedAt ? [row._max.observedAt] : []),
                ]),
            });
            // Publish after deleting engagement to preserve the catalog's lock order.
            if (catalogChanged) await writeCommunityIndexCatalogRevisionInTx(publicationTx, 'advance');
        });
        return pending ? stopped({ status: "disabled_pending_completion" }) : { status: "purged" as const, outside, marker };
    }, { isolationLevel: "ReadCommitted", transactionClass: "account-erasure.delete-retired" }).catch(stepFailed("delete-retired"));
    if (purged.status === "stopped") return pendingWithNotice(purged.result);
    const unconfirmedExternalSteps: AccountErasureExternalStepV1[] = await finishHostedAccountErasure(
        { accountId: input.accountId, env: process.env }, purged.marker, purged.outside,
    );
    let analyticsUnconfirmed = false;
    for (const environmentId of released.retiringEnvironmentIds) {
        if (!await finishHostedAnalyticsEnvironmentErasure(environmentId, process.env)) analyticsUnconfirmed = true;
    }
    if (analyticsUnconfirmed) unconfirmedExternalSteps.push('hosted_analytics');
    return { status: "deleted", unconfirmedExternalSteps, ...outsideNotice };
}
