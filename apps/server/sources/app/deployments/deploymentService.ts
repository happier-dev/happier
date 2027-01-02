import { z } from 'zod/mini';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Prisma } from '@prisma/client';
import { DeploymentTeardownDispositionV1Schema, computeDeploymentTransitionRequestDigestV1,
    hasDeploymentReceiptContentV1,
    selectDeploymentTeardownDomainScopeV1,
    type DeploymentDeployAdmissionInputV1, type DeploymentRollbackAdmissionInputV1, type DeploymentPromoteAdmissionInputV1, type DeploymentTeardownAdmissionInputV1, type DeploymentTransitionInputV1,
    type DeploymentCancelInputV1, type DeploymentCancelTransitionInputV1, type DeploymentReceiptHeaderV1, type DeploymentReceiptResultV1 } from '@happier-dev/protocol';
import { DEPLOYMENT_SKIPPED_STATE_V1 } from '@happier-dev/protocol/deployments/deploymentStateV1';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_ROLLBACK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { canTransitionDeploymentV1, isDeploymentSettledV1, isDeploymentRollbackSourceEligibleV1, DeploymentStateV1Schema, getDeploymentTargetLinkLineageV1, getDeploymentTargetLinkCustodyLineageV1, type DeploymentStateV1 } from '@happier-dev/deployments/contracts/v1';
import { DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { buildDeploymentEnvironmentHrefV1 } from '@happier-dev/deployments';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { afterTx, inTx, type Tx } from '@/storage/inTx';
import { db } from '@/storage/db';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { readProjectSourcesCustodyInTx, resolveProjectSourceAudienceInTx, resolveProjectSourceAudiencesInTx, sourceFromRow, sourceOwner } from '@/app/projects/sources/projectSourceService';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { isServerFeatureEnabledForHome, readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import { admitHostedIngressEventInTx } from '@/app/plans/accountPlanEntitlement';
import { readEnabledAutomationTriggerRefsInTx } from '@/app/automations/automationRunAdmissionService';
import { disableDeploymentEnvironmentAutomationsInTx } from '@/app/automations/automationDeploymentEnvironment';
import { getActivePrismaRuntime, getDbProviderFromEnv } from '@/storage/prisma';
import { readArtifactAudienceForPublicationInTx } from '@/app/artifacts/artifactGrantStorageAdapter';
import { acquireWorkflowPublicationLocksInTx } from '@/app/workflows/acquireWorkflowPublicationLocksInTx';
import { readHostedDeploymentCredentialUseInTx } from '@/app/teams/credentials/privateBrokerRecipient';
import { queuedScopedWorkflowRunsPublicationWhere } from '@/app/workflows/workflowPublicationAudience';
import { storageSql } from '@/storage/storageSql';
import { readTransactionDatabaseTime } from '@/storage/transactionDatabaseTime';
import { admitDeploymentMachinesInTx, deploymentFailure, isDeploymentSourceUnavailable, canAdmitHostedTeamDeployment, canAdmitHostedDeployment, isHostedDeploymentOwner, canDeployDeploymentEnvironment, canTeardownDeploymentEnvironment, isAutomatedDeploymentOperation, type DeploymentAuthentication } from './deploymentAdmission';
import { deploymentIntentDigest, deploymentWriteIsolationLevel, loadDeploymentEnvironmentInTx, loadDeploymentEnvironmentCustodyInTx, lockDeploymentEnvironmentInTx, lockDeploymentEnvironmentsInTx, updateDeploymentEnvironmentInTx,
    type AdmittedDeploymentEnvironment } from './deploymentEnvironmentService';
import type { DeploymentHostedDeployAdmissionInputV1, DeploymentHostedRollbackAdmissionInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { isPrivateBrokerCredentialResourceId } from '@happier-dev/protocol/deployments/deploymentIdentifiersV1';
import { admitDeploymentStoredContentsInTx, createHostedDeploymentStoredContentInTx, deploymentContentReference, isTeamHostedDeploymentEnvironmentInTx, readAdmittedTeamHostedReceiptContentInTx, readPlainDeploymentReceiptContentInTx, updateDeploymentStoredContentInTx } from './deploymentStoredContent';
import { clearedDeploymentTelemetryPendingAssignment, publishDeploymentChangesBatchInTx, publishDeploymentChangesInTx, publishDeploymentTelemetryMachinesInTx, publishDeploymentTelemetryOriginChangeInTx, readDeploymentTelemetryPublicationAccountIdsInTx, stampDeploymentTelemetryAssignmentInTx, type DeploymentChangePublicationEntry } from './deploymentPublication';
import { readDeploymentTargetsInTx } from './deploymentTargetLinkService';
import { readDeploymentDomainInventoryInTx, prepareDeploymentTeardownDomainsInTx } from './deploymentDomainService';
import { admitDeploymentPendingInTx } from './deploymentPendingService';
import { readDeploymentVisitorVersionCandidatesInTx, recordHostedVersionEvidenceGapInTx } from './deploymentVersionService';
import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { admitDeploymentAcceptedControllerInTx, createDeploymentAcceptedExecution,
    deploymentAcceptedExecutionColumns, deploymentInProgressStates, isOwnServerDeploymentTarget, readDeploymentAcceptedExecution,
    type DeploymentReviewedChildAdmission } from './deploymentAcceptedExecution';
import { readDeploymentTeardownSubjectsInTx } from './deploymentTeardownSubjects';
import type { ForwardManagedPluginWebhookOperation } from '@/app/api/socket/managedPluginWebhookDispatcher';
import { admitDeploymentTeardownEnvironmentRemovalInTx, removeAdmittedDeploymentEnvironmentInTx } from './deploymentDispositionService';
import { projectDeploymentReceiptActivityV1 } from '@happier-dev/deployments/contracts/v1';
import { deploymentTeardownMembershipAdmissionSchema, haveDeploymentMembershipRoutesInTx } from './deploymentMembershipService';
import { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, DEPLOYMENT_CANCEL_ACTION_ID_V1, DEPLOYMENT_RECEIPT_OBSERVE_ACTION_ID_V1, deploymentOperationForRootActionV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { prepareDeploymentAppMachineRevocationInTx } from './deploymentAppRevocation';
import { readDeploymentBindingSavedSecretRevisionsV1 } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import { projectDeploymentReceiptCompletionV1 } from '@happier-dev/protocol/plugins/events/hostReferencesV1';
import { formatHostedDeploymentWakeHint } from '@/app/workers/deploymentWakeHint';
import { publishHomeWorkerWake } from '@/app/workers/homeWorkerWake';
import { admitHostedDeploymentCredentialPinInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { brokerFailure } from './privateBroker/runPrivateBrokerOperation';
import { readDeploymentCredentialCustody } from './privateBroker/submitPrivateBrokerOperation';
import type { BrokerHostedPushAdmissionV1 } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import { DeploymentHostedStopIntentV1Schema } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import { admitHostedDeploymentInTx, isDispatchedSharedHostedDeployment, isOtherRequestersOwnHostedBrokerJob, createRefusedBrokerHostedDeploymentInTx, readHostedDeploymentReceipt, readHostedProviderDeploymentId, type HostedDeploymentOutcome, type HostedDeploymentReceipt } from './deploymentHostedOperation';
import { projectDeploymentReviewedCandidateV1 } from '@happier-dev/protocol/deployments/deploymentCandidatePublicationV1';
import { readFailedDeploymentRolloutForRecoveryInTx, type DeploymentRolloutRecoveryAdmission } from './deploymentPreparationAuthorization';
import { DEPLOYMENT_ROLLOUT_RECOVERY_CHILD_ROLE_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { readDeploymentRolloutRecoveryInputDigestV1 } from '@happier-dev/protocol/actions/specs/deploymentPreparationScope';

const deploymentTeardownDispositionSchema = z.extend(DeploymentTeardownDispositionV1Schema, {
    transferredLinkIds: z.optional(z.array(z.string())),
});

type Receipt = NonNullable<Awaited<ReturnType<Tx['deployment']['findUnique']>>>;
/** Detach and Environment removal retire the association while retaining native resource custody. */
function isRetainedTeardownTarget(operation: string, environment: Readonly<{ deletedAt: Date | null }>,
    link: Readonly<{ detachedAt: Date | null }>,
): boolean {
    return operation === 'teardown' && (environment.deletedAt !== null || link.detachedAt !== null);
}
function retainedDomainTeardownFailure() {
    return { ok: false as const, error: 'unsupported_action' as const, errorCode: 'unsupported_action' as const,
        effectAttempted: false as const, details: { reason: 'retained_domain_custody',
            remedy: "Remove this Environment's Domains first, then tear down" },
        failureCause: projectActionFailureCauseV1(new Error('unsupported_action'), 'deployment.teardown.admission') };
}
export const DEPLOYMENT_RECEIPT_HEADER_SELECT = {
    id: true,
    environmentId: true,
    targetLinkId: true,
    revision: true,
    operation: true,
    state: true,
    requestKey: true,
    requestedByAccountId: true,
    actionOperationId: true,
    contentArtifactId: true,
    contentHeaderVersion: true,
    contentBodyVersion: true,
    originRunId: true,
    approvalProfileId: true,
    acceptedControllerMachineId: true,
    acceptedControllerInstallationId: true,
    acceptedBuildMachineId: true,
    acceptedBuildInstallationId: true,
    predecessorDeploymentId: true,
    restoreBackupId: true,
    rollbackOfDeploymentId: true,
    promotedFromDeploymentId: true,
    cancelRequestedAt: true,
    requestedAt: true,
    startedAt: true,
    settledAt: true,
} as const satisfies Prisma.DeploymentSelect;

export type DeploymentReceiptHeaderRow = Pick<
    Receipt,
    | 'id' | 'environmentId' | 'targetLinkId' | 'revision' | 'operation' | 'state'
    | 'requestKey' | 'requestedByAccountId' | 'actionOperationId' | 'contentArtifactId'
    | 'contentHeaderVersion' | 'contentBodyVersion' | 'originRunId' | 'approvalProfileId'
    | 'acceptedControllerMachineId' | 'acceptedControllerInstallationId'
    | 'acceptedBuildMachineId' | 'acceptedBuildInstallationId'
    | 'predecessorDeploymentId' | 'restoreBackupId' | 'rollbackOfDeploymentId'
    | 'promotedFromDeploymentId' | 'cancelRequestedAt' | 'requestedAt' | 'startedAt' | 'settledAt'
>;
export function projectDeploymentReceiptHeader(row: DeploymentReceiptHeaderRow): DeploymentReceiptHeaderV1 {
    const acceptedExecution = readDeploymentAcceptedExecution(row);
    return {
        v: 1, id: row.id, environmentId: row.environmentId, targetLinkId: row.targetLinkId, revision: row.revision,
        operation: row.operation as DeploymentReceiptHeaderV1['operation'],
        state: row.state as DeploymentReceiptHeaderV1['state'],
        requestKey: row.requestKey, requestedByAccountId: row.requestedByAccountId,
        actionOperationId: row.actionOperationId, contentArtifactId: row.contentArtifactId,
        contentHeaderVersion: row.contentHeaderVersion, contentBodyVersion: row.contentBodyVersion,
        ...(row.originRunId ? { originRunId: row.originRunId } : {}),
        ...(row.approvalProfileId ? { approvalProfileId: row.approvalProfileId } : {}),
        ...(acceptedExecution ? { acceptedExecution } : {}),
        ...(row.predecessorDeploymentId ? { predecessorDeploymentId: row.predecessorDeploymentId } : {}),
        ...(row.restoreBackupId ? { restoreBackupId: row.restoreBackupId } : {}),
        ...(row.rollbackOfDeploymentId ? { rollbackOfDeploymentId: row.rollbackOfDeploymentId } : {}),
        ...(row.promotedFromDeploymentId ? { promotedFromDeploymentId: row.promotedFromDeploymentId } : {}),
        ...(row.cancelRequestedAt ? { cancelRequestedAtMs: row.cancelRequestedAt.getTime() } : {}),
        requestedAtMs: row.requestedAt.getTime(), ...(row.startedAt ? { startedAtMs: row.startedAt.getTime() } : {}),
        ...(row.settledAt ? { settledAtMs: row.settledAt.getTime() } : {}),
    };
}

function receiptResult(
    row: Pick<Receipt, 'id' | 'environmentId' | 'revision' | 'state'>,
    environmentRevision: number,
    environmentRemoved = false,
): Extract<DeploymentReceiptResultV1, { ok: true; deploymentId: string }> {
    return {
        ok: true,
        environmentId: row.environmentId,
        revision: environmentRevision,
        deploymentId: row.id,
        deploymentRevision: row.revision,
        state: row.state as DeploymentStateV1,
        ...(environmentRemoved ? { environmentRemoved: true } : {}),
    };
}

/** Submitted content versions describe the incumbent receipt; only the Artifact writer advances them. */
function transitionContentReference(row: Receipt, input: ReceiptTransitionInput) {
    if (!hasDeploymentReceiptContentV1(row)) return null;
    if (input.contentArtifactId !== undefined && input.contentArtifactId !== row.contentArtifactId) return null;
    const reference = input.contentArtifactId !== undefined && input.contentHeaderVersion !== undefined && input.contentBodyVersion !== undefined
        ? deploymentContentReference({ contentArtifactId: input.contentArtifactId, contentHeaderVersion: input.contentHeaderVersion, contentBodyVersion: input.contentBodyVersion })
        : deploymentContentReference(row);
    return isDeepStrictEqual(reference, deploymentContentReference(row)) ? reference : null;
}

/** Stop future stages without waiting for, or inventing observations from, the controller. */
export async function requestCancelDeploymentInTx(tx: Tx, actorAccountId: string, input: DeploymentCancelInputV1,
    authentication: DeploymentAuthentication = {},
    onAccepted?: () => void,
    executionBinding?: ExternalActionExecutionAuthorizationBindingV1,
) {
    await lockDeploymentEnvironmentInTx(tx, input.environmentId);
    const loaded = await loadDeploymentEnvironmentInTx(tx, actorAccountId, input.serverId, input.environmentId, authentication);
    if (!loaded.ok) return loaded;
    if (!canDeployDeploymentEnvironment(loaded.admission, loaded.row)) return deploymentFailure('deployment_access_denied');
    const row = await tx.deployment.findFirst({ where: { id: input.deploymentId, environmentId: loaded.row.id },
        include: { targetLink: { select: { sourceKind: true, targetKind: true } } } });
    if (!row) return deploymentFailure('deployment_unavailable', { phase: 'deployment.cancel.receipt', causeKind: 'not_found' });
    const nativeDeploy = row.operation === 'deploy' && isOwnServerDeploymentTarget(row.targetLink);
    const previousState = DeploymentStateV1Schema.parse(row.state);
    if (nativeDeploy && previousState !== 'cancelled' && isDeploymentSettledV1(previousState)) {
        return deploymentFailure('deployment_cancel_too_late');
    }
    const checkedByController = executionBinding?.actionId === DEPLOYMENT_CANCEL_ACTION_ID_V1
        && executionBinding.machineId === row.acceptedControllerMachineId
        && executionBinding.installationId === row.acceptedControllerInstallationId;
    const accepted = (current: Pick<Receipt, 'id' | 'environmentId' | 'revision' | 'state'>) => {
        const result = receiptResult(current, loaded.row.revision);
        return nativeDeploy && !checkedByController && current.state === 'outcome_unknown'
            ? { ...result, state: 'outcome_unknown' as const, cancellation: 'pending_controller' as const } : result;
    };
    const hostedReceipt = readHostedDeploymentReceipt(row.acceptedHostedOperation);
    if (isDispatchedSharedHostedDeployment(row.startedAt, hostedReceipt)) return deploymentFailure('deployment_cancel_too_late');
    if (isOtherRequestersOwnHostedBrokerJob(hostedReceipt, actorAccountId)) return brokerFailure('broker_credential_owner_required');
    const original = hostedReceipt?.brokerJob;
    if (hostedReceipt && original && 'input' in original) {
        const proof = input.brokerJob;
        const signed = DeploymentHostedStopIntentV1Schema.safeParse(proof?.input);
        if (!proof) return brokerFailure('broker_signer_unavailable');
        if (proof.press.request.actionId !== DEPLOYMENT_CANCEL_ACTION_ID_V1
            || proof.press.request.requester.accountId !== actorAccountId
            || proof.press.request.homeId !== input.serverId
            || proof.press.request.brokerId !== original.press.request.brokerId
            || !isDeepStrictEqual(proof.press.request.entries, original.press.request.entries)
            || !signed.success || signed.data.originalOperationId !== original.press.request.operationId
            || signed.data.expectedReceiptRevision !== input.expectedReceiptRevision) return deploymentFailure('deployment_conflict');
        if (row.cancelRequestedAt && !isDeepStrictEqual(proof, hostedReceipt.brokerCancelJob)) {
            return deploymentFailure('deployment_conflict');
        }
    } else if (input.brokerJob) return deploymentFailure('deployment_conflict');
    if (row.cancelRequestedAt) return accepted(row);
    // The online controller's commit check covers one exact revision. An offline
    // intent only records withdrawal for this immutable receipt, even if presence
    // changed its revision after the person's last read.
    if ((!nativeDeploy || checkedByController) && row.revision !== input.expectedReceiptRevision) {
        return deploymentFailure('deployment_conflict');
    }
    if (isDeploymentSettledV1(previousState)) return accepted(row);
    // Home stamps startedAt at the admission to dispatch the first child.
    // The existing stop marker prevents that admission even after a presence loss.
    const queuedNative = nativeDeploy && (previousState === 'queued' || previousState === 'outcome_unknown' && row.startedAt === null);
    const queuedShared = previousState === 'queued' && original !== undefined && 'permission' in original;
    const state = queuedNative || queuedShared ? 'cancelled' : 'outcome_unknown';
    if (!canTransitionDeploymentV1(previousState, state)) return deploymentFailure('deployment_conflict');
    if (input.brokerJob && hostedReceipt?.credential.teamCredentialResourceId !== undefined) {
        const use = await readHostedDeploymentCredentialUseInTx(tx, {
            homeId: input.serverId, requesterAccountId: actorAccountId, authentication,
            environment: { id: loaded.row.id, owner: loaded.admission.owner }, credential: hostedReceipt.credential,
        });
        if (!use.ok) return brokerFailure(use.errorCode);
        if (use.kind !== 'own') return brokerFailure('broker_credential_owner_required');
    }
    const now = await readTransactionDatabaseTime(tx);
    const hostedCancelPending = hostedReceipt && {
        ...hostedReceipt,
        ...(input.brokerJob ? { brokerCancelJob: input.brokerJob } : {}),
        ...(hostedReceipt.pendingAtProvider
            ? { pendingAtProvider: { ...hostedReceipt.pendingAtProvider, nextObservationAtMs: now.getTime() } }
            : {}),
    };
    const stopped = { cancelRequestedAt: now, state, ...(nativeDeploy || queuedShared ? { settledAt: queuedNative || queuedShared ? now : null } : {}) };
    const changed = await tx.deployment.updateMany({ where: { id: row.id, revision: row.revision },
        data: { ...stopped, ...(hostedCancelPending ? { acceptedHostedOperation: hostedCancelPending } : {}), revision: { increment: 1 } } });
    if (changed.count !== 1) throw new Error('Locked deployment receipt changed during cancellation');
    const current = { ...row, ...stopped, revision: row.revision + 1 };
    const accountIds = await resolveProjectSourceAudienceInTx(tx, [loaded.admission.source], { knownActiveAccountIds: [actorAccountId] });
    if (loaded.row.pendingDeployContent !== null) {
        // A pending deploy waits on the Environment until the active receipt yields its slot.
        await publishDeploymentChangesInTx(tx, loaded.admission, loaded.row.id, loaded.row.revision, undefined, false, accountIds);
    }
    // The controller of a started native Deploy listens to Environment changes, not Receipt progress.
    // Its Stop is one, also when presence loss already moved the Receipt to outcome_unknown.
    const activityChanged = nativeDeploy && !queuedNative
        || !isDeepStrictEqual(projectDeploymentReceiptActivityV1(previousState), projectDeploymentReceiptActivityV1(state));
    await publishDeploymentChangesInTx(tx, loaded.admission, loaded.row.id, current.revision, current.id, activityChanged, accountIds,
        projectDeploymentReceiptCompletionV1(previousState,
            { state, settledAt: current.settledAt, cancelRequestedAt: current.cancelRequestedAt }, current.revision, now.getTime()),
        current.requestedByAccountId);
    if (row.acceptedHostedOperation) {
        afterTx(tx, () => publishHomeWorkerWake('deployment', formatHostedDeploymentWakeHint('cancel', row.environmentId, row.id)));
    }
    onAccepted?.();
    return accepted(current);
}

/** Machine presence has withdrawn the controller that owns these in-flight Receipts. */
export async function settleDeploymentsOnControllerOffline(machineId: string, wentOfflineAt: Date): Promise<void> {
    const where = { acceptedControllerMachineId: machineId, state: { in: deploymentInProgressStates() },
        requestedAt: { lte: wentOfflineAt } };
    const receipts = await db.deployment.findMany({ where, select: { id: true, environmentId: true } });
    if (receipts.length === 0) return;
    const sortedEnvironmentIds = [...new Set(receipts.map(receipt => receipt.environmentId))].sort();
    const receiptIds = receipts.map(receipt => receipt.id);
    await inTx(async tx => {
        // Use normal Receipt lock order (ascending Environment id), after the presence transaction has released the Machine.
        await lockDeploymentEnvironmentsInTx(tx, sortedEnvironmentIds);
        const currentReceipts: Array<{
            id: string;
            environmentId: string;
            state: string;
            revision: number;
            requestedByAccountId: string | null;
            environment: { projectSourceId: string; revision: number; pendingDeployContent: unknown };
        }> = [];
        for (const ids of portableQueryChunks({ values: receiptIds, bindingsPerValue: 1, fixedBindings: 6 })) {
            currentReceipts.push(...await tx.deployment.findMany({
                where: { ...where, id: { in: [...ids] } },
                select: {
                    id: true, environmentId: true, state: true, revision: true, requestedByAccountId: true,
                    environment: { select: { projectSourceId: true, revision: true, pendingDeployContent: true } },
                },
            }));
        }
        if (currentReceipts.length === 0) return;
        const custodies = await readProjectSourcesCustodyInTx(
            tx,
            currentReceipts.map(receipt => receipt.environment.projectSourceId),
            { includeDeleted: true },
        );
        const custodyEntries = [...custodies];
        const resolvedAudiences = await resolveProjectSourceAudiencesInTx(tx, custodyEntries.map(([, custody]) => custody.source));
        const audiencesBySourceId = new Map<string, string[]>(
            custodyEntries.map(([sourceId], index) => [sourceId, resolvedAudiences[index]!]),
        );
        for (const chunk of portableQueryChunks({ values: currentReceipts, bindingsPerValue: 3, fixedBindings: 3 })) {
            const firstRevision = chunk[0]!.revision;
            const sameRevision = chunk.every(receipt => receipt.revision === firstRevision);
            const changed = await tx.deployment.updateMany({
                where: sameRevision
                    ? { id: { in: chunk.map(receipt => receipt.id) }, revision: firstRevision }
                    : { id: { in: chunk.map(receipt => receipt.id) }, OR: chunk.map(receipt => ({ id: receipt.id, revision: receipt.revision })) },
                data: { state: 'outcome_unknown', revision: { increment: 1 }, settledAt: wentOfflineAt },
            });
            if (changed.count !== chunk.length) throw new Error('Locked deployment receipt changed during controller loss');
        }
        const publications: DeploymentChangePublicationEntry[] = [];
        for (const current of currentReceipts) {
            const custody = custodies.get(current.environment.projectSourceId);
            if (!custody) continue;
            const accountIds = audiencesBySourceId.get(current.environment.projectSourceId)!;
            if (current.environment.pendingDeployContent !== null) {
                publications.push({
                    projectSourceId: custody.source.id,
                    environmentId: current.environmentId,
                    revision: current.environment.revision,
                    accountIds,
                });
            }
            const previous = DeploymentStateV1Schema.parse(current.state);
            const revision = current.revision + 1;
            const completion = projectDeploymentReceiptCompletionV1(previous, {
                state: 'outcome_unknown', settledAt: wentOfflineAt, cancelRequestedAt: null,
            }, revision, wentOfflineAt.getTime());
            publications.push({
                projectSourceId: custody.source.id,
                environmentId: current.environmentId,
                revision,
                deploymentId: current.id,
                activityChanged: true,
                accountIds,
                completion,
                completionRequesterAccountId: current.requestedByAccountId,
            });
        }
        await publishDeploymentChangesBatchInTx(tx, publications);
    });
}

export function readDeploymentReceiptByRequestKeyInTx(tx: Tx, environmentId: string, requestKey: string) {
    return tx.deployment.findUnique({
        where: { environmentId_requestKey: { environmentId, requestKey } },
        select: DEPLOYMENT_RECEIPT_HEADER_SELECT,
    });
}

/** Admission reserves one Environment receipt slot; it never dispatches or observes an effect. */
export async function createDeploymentInTx(tx: Tx, actorAccountId: string,
    input: DeploymentDeployAdmissionInputV1 | DeploymentHostedDeployAdmissionInputV1 | DeploymentHostedRollbackAdmissionInputV1 | DeploymentRollbackAdmissionInputV1 | DeploymentPromoteAdmissionInputV1 | DeploymentTeardownAdmissionInputV1, operation: 'deploy' | 'rollback' | 'promote' | 'teardown',
    authentication: DeploymentAuthentication = {},
    executionBinding?: ExternalActionExecutionAuthorizationBindingV1,
    admitted?: { environment: AdmittedDeploymentEnvironment; repeatedReceipt: Receipt | null },
    reviewedChild?: DeploymentReviewedChildAdmission,
    includeVisitorVersionCandidates = false,
    admittedBrokerPush?: BrokerHostedPushAdmissionV1,
) {
    if (!admitted) await lockDeploymentEnvironmentInTx(tx, input.environmentId);
    const admittedTeam = admittedBrokerPush?.teamId;
    const loaded = admitted?.environment ?? await loadDeploymentEnvironmentInTx(tx, actorAccountId, input.serverId, input.environmentId, authentication);
    if (!loaded.ok && (!admittedBrokerPush || !isDeploymentSourceUnavailable(loaded))) {
        return loaded;
    }
    if (!loaded.ok || !(operation === 'teardown' ? canTeardownDeploymentEnvironment(loaded.admission, loaded.row)
        : canDeployDeploymentEnvironment(loaded.admission, loaded.row))) {
        const refusal = deploymentFailure('deployment_access_denied');
        return admittedBrokerPush ? { ...refusal, triggerRefusal: refusal.error } : refusal;
    }
    const hosted = loaded.row.controllerMachineId === null;
    const hostedCredential = 'hostedCredential' in input ? input.hostedCredential : undefined;
    const brokerEffect = 'brokerEffect' in input ? input.brokerEffect : undefined;
    const brokerJob = 'brokerJob' in input ? input.brokerJob : undefined;
    const press = brokerJob?.press.request;
    if (hosted) {
        const owner = loaded.admission.owner;
        const teamHosted = owner.kind === 'team';
        if (teamHosted) {
            if ((admittedBrokerPush ? admittedTeam !== owner.teamId : !canAdmitHostedTeamDeployment(authentication)) || executionBinding
                || 'contentArtifactId' in input || (operation !== 'deploy' && operation !== 'rollback')
                || !await isTeamHostedDeploymentEnvironmentInTx(tx, owner, loaded.row)) {
                return deploymentFailure('deployment_access_denied');
            }
        } else if (admittedTeam || !isHostedDeploymentOwner(owner, actorAccountId)) return deploymentFailure('deployment_access_denied');
        if (!hostedCredential) return deploymentFailure('unsupported_action');
        // A signed request must name this exact effect; the owner check above admits every other caller.
        const admittedHostedCaller = !executionBinding
            || (executionBinding.accountId === actorAccountId && executionBinding.serverIdentityId === input.serverId
                && executionBinding.environmentId === input.environmentId
                && deploymentOperationForRootActionV1(executionBinding.actionId, executionBinding.deploymentPreparationAdmission) === operation);
        if (admittedBrokerPush) {
            if (operation !== 'deploy' || brokerEffect || brokerJob || executionBinding || 'contentArtifactId' in input) {
                return deploymentFailure('deployment_conflict');
            }
        } else if (press) {
            if (executionBinding || !teamHosted && !canAdmitHostedDeployment(owner, actorAccountId, authentication)
                || press.requester.accountId !== actorAccountId || press.requester.sessionId !== null) {
                return { ok: false as const, error: 'broker_signer_unavailable' as const, errorCode: 'broker_signer_unavailable' as const };
            }
            if (brokerEffect || isPrivateBrokerCredentialResourceId(hostedCredential.resourceId) || 'contentArtifactId' in input
                || press.homeId !== input.serverId || (input.requestKey !== undefined && input.requestKey !== press.operationId)
                || (input.actionOperationId !== undefined && input.actionOperationId !== press.operationId)
                || !(operation === 'deploy' && press.actionId === DEPLOYMENT_DEPLOY_ACTION_ID_V1
                    || operation === 'rollback' && press.actionId === DEPLOYMENT_ROLLBACK_ACTION_ID_V1)) {
                return deploymentFailure('deployment_conflict');
            }
        } else if (isPrivateBrokerCredentialResourceId(hostedCredential.resourceId)) {
            if ((!brokerEffect && !teamHosted) || executionBinding || !teamHosted && !canAdmitHostedDeployment(owner, actorAccountId, authentication)
                || (brokerEffect && brokerEffect.request.accountId !== actorAccountId)) {
                return { ok: false as const, error: 'broker_signer_unavailable' as const, errorCode: 'broker_signer_unavailable' as const };
            }
            const request = brokerEffect?.request;
            if (request && (request.homeId !== input.serverId || request.environmentId !== input.environmentId || request.targetLinkId !== input.targetLinkId
                || request.resourceId !== hostedCredential.resourceId || request.resourceRevision !== hostedCredential.resourceRevision
                || (input.requestKey !== undefined && input.requestKey !== request.operationId)
                || (input.actionOperationId !== undefined && input.actionOperationId !== request.operationId)
                || (request.operation === 'vercel.deploy' ? operation !== 'deploy' || !('commitSha' in input || 'branch' in input)
                    || request.commitSha !== ('commitSha' in input ? input.commitSha : undefined)
                    || request.branch !== ('branch' in input ? input.branch : undefined)
                    : operation !== 'rollback' || !('deploymentId' in input) || request.priorDeploymentId !== input.deploymentId))) {
                return deploymentFailure('deployment_conflict');
            }
        } else {
            if (!teamHosted && readDeploymentCredentialCustody() === 'broker') {
                const binding = await admitHostedDeploymentCredentialPinInTx(tx, actorAccountId, hostedCredential, authentication);
                if (binding && 'error' in binding) return brokerFailure(binding.error);
                return brokerFailure(binding?.custody === 'broker' ? 'broker_signer_unavailable' : 'broker_operation_unavailable');
            }
            if (brokerEffect) return deploymentFailure('deployment_conflict');
            if (!admittedHostedCaller) return deploymentFailure('deployment_access_denied');
        }
    } else if (hostedCredential || brokerEffect || brokerJob || admittedBrokerPush) {
        return deploymentFailure('unsupported_action');
    }
    const prepared = 'contentArtifactId' in input ? input : null;
    if (!prepared && (!hosted || (operation !== 'deploy' && operation !== 'rollback'))) return deploymentFailure('unsupported_action');
    const authoredIntentDigest = prepared ? undefined : brokerEffect
        ? deploymentIntentDigest({ ...input, brokerEffect: { ...brokerEffect.request, issuedAt: undefined, expiresAt: undefined } })
        : deploymentIntentDigest(input);
    const requestKey = admittedBrokerPush?.operationId ?? press?.operationId ?? brokerEffect?.request.operationId ?? input.requestKey ?? randomUUID();
    const actionOperationId = input.actionOperationId ?? requestKey;
    const removeEnvironment = operation === 'teardown' && 'removeEnvironment' in input && input.removeEnvironment === true;
    if (removeEnvironment && !loaded.admission.canManage) return deploymentFailure('deployment_access_denied');
    const rollbackOfDeploymentId = 'deploymentId' in input ? input.deploymentId : null;
    const restoreBackupId = 'restoreBackupId' in input ? input.restoreBackupId ?? null : null;
    const promotedFromDeploymentId = 'sourceDeploymentId' in input ? input.sourceDeploymentId : null;
    const approvalProfileId = operation === 'deploy' && 'approvalProfileId' in input ? input.approvalProfileId ?? null : null;
    const recoveryChild = reviewedChild?.role === DEPLOYMENT_ROLLOUT_RECOVERY_CHILD_ROLE_V1;
    let rolloutRecovery: DeploymentRolloutRecoveryAdmission | undefined;
    if (recoveryChild) {
        const capture = executionBinding && operation === 'rollback' && !hosted && prepared
            ? await readFailedDeploymentRolloutForRecoveryInTx(tx, executionBinding, reviewedChild) : null;
        if (!capture || capture.scope.environmentId !== input.environmentId || capture.scope.contentArtifactId !== prepared?.contentArtifactId
            || capture.rollout.predecessorDeploymentId !== rollbackOfDeploymentId || capture.rollout.targetLinkId !== input.targetLinkId
            || requestKey !== `${DEPLOYMENT_ROLLOUT_RECOVERY_CHILD_ROLE_V1}:${capture.rollout.id}`
            || reviewedChild.inputDigest !== readDeploymentRolloutRecoveryInputDigestV1(input)) {
            return deploymentFailure('deployment_access_denied');
        }
        rolloutRecovery = capture;
    }
    const reviewed = recoveryChild ? undefined : executionBinding?.deploymentCandidatePublication?.reviewed;
    if (reviewed && (!prepared || !isDeepStrictEqual(projectDeploymentReviewedCandidateV1(prepared), reviewed))) {
        return deploymentFailure('deployment_conflict');
    }
    // Promotion checks the same key for source provenance under the destination lock.
    // Otherwise read exact repeat-key and in-progress receipt probes in one index-backed statement.
    const inProgressStates = deploymentInProgressStates();
    let repeated: Receipt | null;
    let prefetchedBusy: { id: string } | null | undefined;
    if (admitted) {
        repeated = admitted.repeatedReceipt;
    } else {
        const existingReceipts = await tx.deployment.findMany({
            where: {
                environmentId: input.environmentId,
                OR: [
                    { requestKey },
                    { state: { in: inProgressStates } },
                ],
            },
        });
        repeated = existingReceipts.find(row => row.requestKey === requestKey) ?? null;
        prefetchedBusy = existingReceipts.find(row => inProgressStates.includes(row.state as (typeof inProgressStates)[number])) ?? null;
    }
    if (repeated) {
        // Artifact identity pins the prepared intent. Its head versions may have
        // advanced through this same receipt's signed stage writer.
        const hostedReceipt = readHostedDeploymentReceipt(repeated.acceptedHostedOperation);
        if (repeated.operation !== operation || (!admittedBrokerPush && repeated.targetLinkId !== input.targetLinkId)
            || removeEnvironment !== DeploymentTeardownDispositionV1Schema.safeParse(repeated.teardownProof).success
            || (operation !== 'teardown' && (repeated.actionOperationId !== actionOperationId || repeated.requestedByAccountId !== actorAccountId))
            || (operation === 'deploy' && repeated.approvalProfileId !== approvalProfileId)
            || (prepared && repeated.contentArtifactId !== prepared.contentArtifactId)
            || hostedReceipt?.authoredIntentDigest !== authoredIntentDigest || repeated.rollbackOfDeploymentId !== rollbackOfDeploymentId
            || repeated.restoreBackupId !== restoreBackupId
            || repeated.promotedFromDeploymentId !== promotedFromDeploymentId
            || hostedReceipt?.brokerPush?.operationId !== admittedBrokerPush?.operationId
            || !isDeepStrictEqual(hostedReceipt?.credential, hostedCredential)) {
            return deploymentFailure('deployment_conflict');
        }
        if ('sourceEnvironmentId' in input) {
            const source = await tx.deployment.findUnique({ where: { id: input.sourceDeploymentId }, select: { environmentId: true } });
            if (source?.environmentId !== input.sourceEnvironmentId) return deploymentFailure('deployment_conflict');
        }
        if (operation === 'teardown' && executionBinding && !hosted && !repeated.cancelRequestedAt
            && (repeated.state === 'failed' || repeated.state === 'outcome_unknown')
            && repeated.acceptedRequestEnvelopeDigest !== executionBinding.requestEnvelopeDigest) {
            const accepted = await admitDeploymentAcceptedControllerInTx(tx, {
                binding: executionBinding, actorAccountId, serverId: input.serverId, operation, environment: loaded.row,
            });
            if (!accepted.ok) return accepted;
            if (repeated.requestedByAccountId !== actorAccountId
                || !isDeepStrictEqual(accepted.controller, readDeploymentAcceptedExecution(repeated)?.controller)) {
                return deploymentFailure('deployment_access_denied');
            }
            // The new signed request spends the original receipt's captured custody.
            await tx.deployment.update({ where: { id: repeated.id },
                data: { acceptedRequestEnvelopeDigest: executionBinding.requestEnvelopeDigest } });
        }
        return receiptResult(repeated, loaded.row.revision);
    }
    if (reviewed && await tx.deployment.findFirst({ where: { contentArtifactId: reviewed.contentArtifactId }, select: { id: true } })) {
        return deploymentFailure('deployment_conflict');
    }
    const targetLinkId = admittedBrokerPush ? loaded.row.runtimeTargetLinkId : input.targetLinkId;
    if (!targetLinkId) return deploymentFailure('deployment_conflict');
    const link = await tx.deploymentTargetLink.findFirst({ where: { id: targetLinkId, environmentId: input.environmentId },
        include: { machines: { orderBy: { position: 'asc' } } } });
    // Retired associations still identify the exact retained native resources.
    if (!link || (prepared && link.revision !== prepared.expectedTargetLinkRevision)
        || link.deletedAt && !isRetainedTeardownTarget(operation, loaded.row, link)) return deploymentFailure('deployment_conflict');
    if ('pushApproval' in input && input.pushApproval) {
        const { trigger, credentialDigest, targetArtifactId } = input.pushApproval;
        if (!press || link.contentArtifactId !== targetArtifactId || loaded.row.runtimeTargetLinkId !== link.id) return deploymentFailure('deployment_conflict');
        if (press.entries.length !== 1 || press.entries[0]?.entryDigest !== credentialDigest) return deploymentFailure('deployment_conflict');
        if (!(await readEnabledAutomationTriggerRefsInTx(tx, [{ accountId: actorAccountId, ...trigger }])).size) {
            return deploymentFailure('deployment_conflict');
        }
    }
    const requiresBuilder = operation !== 'teardown' && isOwnServerDeploymentTarget(link);
    const buildMachineId = requiresBuilder ? loaded.row.buildMachineId : null;
    const accepted = executionBinding && !hosted ? await admitDeploymentAcceptedControllerInTx(tx, {
        binding: executionBinding, actorAccountId, serverId: input.serverId, operation,
        environment: loaded.row, rolloutRecovery,
    }) : null;
    if (accepted && !accepted.ok) return accepted;
    if (accepted && requiresBuilder && !buildMachineId) return deploymentFailure('deployment_access_denied');
    const busy = prefetchedBusy !== undefined
        ? prefetchedBusy
        : await tx.deployment.findFirst({ where: { environmentId: input.environmentId, state: { in: inProgressStates } }, select: { id: true } });
    const pendingInput = operation === 'deploy' && 'whenBusy' in input && input.whenBusy === 'supersede' ? input : undefined;
    if (busy && !pendingInput) return { ok: false as const, error: 'deployment_in_progress' as const, deploymentId: busy.id,
        href: buildDeploymentEnvironmentHrefV1({ serverId: input.serverId, projectSourceId: loaded.row.projectSourceId,
            environmentId: input.environmentId, deploymentId: busy.id }) };
    if ((prepared && !pendingInput && loaded.row.revision !== prepared.expectedRevision)
        || (operation !== 'teardown' && loaded.row.runtimeTargetLinkId !== targetLinkId)) return deploymentFailure('deployment_conflict');
    if (requiresBuilder && !buildMachineId) return deploymentFailure('deployment_conflict');
    const teardownMachines = 'machines' in input && input.machines ? input.machines : link.machines.map(member => member.machineId);
    const selectiveTeardown = operation === 'teardown' && isOwnServerDeploymentTarget(link)
        && loaded.row.runtimeTargetLinkId === link.id && teardownMachines.length < link.machines.length;
    if (operation === 'teardown' && teardownMachines.some(machineId => !link.machines.some(member => member.machineId === machineId))) {
        return deploymentFailure('deployment_conflict');
    }
    let teardownDisposition: { removeEnvironment: true; transferredLinkIds: string[] } | undefined;
    if (removeEnvironment) {
        if (link.machines.some(member => !teardownMachines.includes(member.machineId))) return deploymentFailure('deployment_conflict');
        const disposition = await admitDeploymentTeardownEnvironmentRemovalInTx(tx, { loaded, targetLinkId: link.id });
        if (!disposition.ok) return disposition;
        teardownDisposition = { removeEnvironment: true, transferredLinkIds: disposition.transferredLinkIds };
    }
    let rollbackSource: Receipt | null = null;
    if (operation === 'rollback') {
        if (!rollbackOfDeploymentId) return deploymentFailure('deployment_invalid');
        const source = await tx.deployment.findFirst({ where: { id: rollbackOfDeploymentId, environmentId: input.environmentId } });
        if (!source || !isDeploymentRollbackSourceEligibleV1(DeploymentStateV1Schema.parse(source.state))) return deploymentFailure('deployment_conflict');
        const lineageRows = await tx.deploymentTargetLink.findMany({ where: { environmentId: input.environmentId },
            select: { id: true, environmentId: true, predecessorTargetLinkId: true } });
        if (!getDeploymentTargetLinkLineageV1({ ...link, predecessorTargetLinkId: link.predecessorTargetLinkId ?? undefined },
            lineageRows.map(target => ({ ...target, predecessorTargetLinkId: target.predecessorTargetLinkId ?? undefined }))).has(source.targetLinkId)) {
            return deploymentFailure('deployment_conflict');
        }
        rollbackSource = source;
    }
    let hostedAdmission: Awaited<ReturnType<typeof admitHostedDeploymentInTx>>
        | Awaited<ReturnType<typeof createRefusedBrokerHostedDeploymentInTx>> = hosted && 'hostedCredential' in input && input.hostedCredential
        ? await admitHostedDeploymentInTx(tx, actorAccountId, { ...input, actionOperationId, hostedCredential: input.hostedCredential },
            loaded, link, rollbackSource, authentication, authoredIntentDigest, brokerJob ?? brokerEffect, admittedBrokerPush) : null;
    let hostedAdmissionRefused = false;
    if (hostedAdmission && !hostedAdmission.ok) {
        if (admittedTeam || !admittedBrokerPush || !('hostedCredential' in input) || !input.hostedCredential) return hostedAdmission;
        const refused = await createRefusedBrokerHostedDeploymentInTx(tx, actorAccountId,
            { ...input, actionOperationId, hostedCredential: input.hostedCredential }, loaded, link, admittedBrokerPush,
            hostedAdmission, authentication, authoredIntentDigest);
        if (!refused) return hostedAdmission;
        hostedAdmission = refused;
        hostedAdmissionRefused = true;
    }
    const admittedMachines = await admitDeploymentMachinesInTx(tx, loaded.admission.owner, [
        ...(loaded.row.controllerMachineId ? [{ machineId: loaded.row.controllerMachineId,
            role: 'controller' as const, installationId: accepted?.controller.installationId }] : []),
        ...(buildMachineId ? [{ machineId: buildMachineId, role: 'build' as const }] : []),
        ...(link.machineId && link.installationId
            ? [{ machineId: link.machineId, installationId: link.installationId, role: 'target' as const }] : []),
        ...link.machines.filter(machine => operation !== 'teardown' || teardownMachines.includes(machine.machineId))
            .map(machine => ({ machineId: machine.machineId, installationId: machine.installationId, role: 'target' as const })),
    ], undefined, {
        enforceMaintenanceWindow: isAutomatedDeploymentOperation(authentication, executionBinding),
        ...(operation === 'teardown' ? { teardownActorAccountId: actorAccountId } : {}),
    });
    if (!admittedMachines.ok) return admittedMachines;
    // Batch receipt + pending environment content admissions into one Artifact header read when pendingDeploy is set.
    const contentAdmissions = hostedAdmission || !prepared ? [] : await admitDeploymentStoredContentsInTx(tx, actorAccountId, loaded.admission.owner, [
        { reference: prepared, expectedStoredKind: DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, preserveOwnerMode: true },
        ...(pendingInput?.pendingDeploy ? [{
            // This field belongs to the Environment, not to an independently owned
            // Team receipt Artifact, whose Account may use a different content mode.
            reference: loaded.row,
            expectedStoredKind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
            access: 'read' as const,
            pendingDeploy: pendingInput.pendingDeploy,
        }] : []),
    ]);
    const contentFailure = contentAdmissions[0];
    if (contentFailure) return contentFailure;
    let domainCollectorAudiences: ReadonlyMap<string, readonly string[]> | undefined;
    if (operation === 'teardown' && !selectiveTeardown) {
        const domains = await prepareDeploymentTeardownDomainsInTx(tx, actorAccountId, actionOperationId, loaded,
            executionBinding, selectDeploymentTeardownDomainScopeV1({ targetLinkId: input.targetLinkId, removeEnvironment }));
        if (!domains.ok) return domains.error === 'unsupported_action' ? retainedDomainTeardownFailure() : domains;
        domainCollectorAudiences = domains.collectorAudiences;
    }
    const pendingModeFailure = contentAdmissions[1];
    if (pendingModeFailure) return pendingModeFailure;
    let takePending = false;
    if (operation === 'deploy' && prepared) {
        const pending = await admitDeploymentPendingInTx(tx, loaded.row, prepared, !!busy, actorAccountId, executionBinding, reviewedChild);
        if (!pending.ok) return pending;
        if ('skipped' in pending && pending.skipped) {
            await publishDeploymentChangesInTx(tx, loaded.admission, loaded.row.id, pending.skipped.revision, pending.skipped.id);
        }
        if ('result' in pending) {
            if (pending.changed) await publishDeploymentChangesInTx(tx, loaded.admission, loaded.row.id, pending.result.revision);
            return pending.result;
        }
        if ('skipped' in pending) return receiptResult(pending.skipped, loaded.row.revision);
        takePending = pending.take;
    }
    const accountIds = await resolveProjectSourceAudienceInTx(tx, [loaded.admission.source], { knownActiveAccountIds: [actorAccountId] });
    let environmentRevision = loaded.row.revision;
    if (operation === 'promote') {
        if (!('destinationContent' in input)) return deploymentFailure('deployment_invalid');
        if (loaded.row.protection === 'production') {
            if (!isDeepStrictEqual(input.destinationContent, deploymentContentReference(loaded.row))) {
                return deploymentFailure('deployment_access_denied');
            }
        } else {
            // Legacy promotion edits the destination under the definition owner's Manage check.
            // Skip intermediate publish since this transaction publishes admittedRevision right after.
            const updated = await updateDeploymentEnvironmentInTx(tx, actorAccountId, { serverId: input.serverId,
                environmentId: input.environmentId, expectedRevision: input.expectedRevision, ...input.destinationContent },
                authentication, 'environment', loaded, accountIds, undefined, { skipPublish: true });
            if (!updated.ok) return updated;
            environmentRevision = updated.revision;
        }
    }
    if (hostedAdmission) {
        const usage = await admitHostedIngressEventInTx(tx, {
            accountId: actorAccountId, env: await readHomeEffectiveEnv({ tx }), now: await readTransactionDatabaseTime(tx),
        });
        if (!usage.ok) {
            if (usage.error === 'plan_config_unavailable') return { ok: false as const, error: usage.error };
            if (usage.error === 'hosted_ingress_events_limit' && usage.limit !== undefined && usage.current !== undefined) {
                return { ok: false as const, error: usage.error, limit: usage.limit, current: usage.current };
            }
            return deploymentFailure('deployment_access_denied');
        }
    }
    const brokerOperationId = admittedBrokerPush?.operationId ?? press?.operationId ?? brokerEffect?.request.operationId;
    const owner = loaded.admission.owner;
    const teamReceipt = owner.kind === 'team' && hostedAdmission?.authoredContent
        ? { owner, authentication, deploymentId: brokerOperationId ?? randomUUID() } : undefined;
    const deploymentId = teamReceipt?.deploymentId ?? brokerOperationId;
    const actor = canAdmitHostedTeamDeployment(authentication) && !admittedBrokerPush && !executionBinding
        ? { actorKind: 'person' as const, accountId: actorAccountId } : undefined;
    const content = hostedAdmission?.authoredContent
        ? await createHostedDeploymentStoredContentInTx(tx, actorAccountId, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
            { ...hostedAdmission.authoredContent, ...(actor ? { actor } : {}) },
            'Hosted Git deployment', teamReceipt ? loaded.row.id : undefined, teamReceipt)
        : prepared ? deploymentContentReference(prepared) : null;
    if (!content) throw new Error('Deployment admission did not produce its receipt content');
    const changed = await tx.deploymentEnvironment.updateMany({ where: { id: loaded.row.id, revision: environmentRevision }, data: {
        revision: { increment: 1 },
        ...(takePending || operation === 'teardown' ? { pendingDeployContent: getActivePrismaRuntime().DbNull } : {}),
    } });
    if (changed.count !== 1) throw new Error('Locked deployment Environment changed during receipt admission');
    const admittedRevision = environmentRevision + 1;
    const builder = buildMachineId ? admittedMachines.placements.get(buildMachineId) : undefined;
    const acceptedExecution = accepted ? createDeploymentAcceptedExecution({ controller: accepted.controller,
        ...(builder ? { builder } : {}) }) : null;
    const refusedAt = hostedAdmissionRefused ? await readTransactionDatabaseTime(tx) : null;
    const row = await tx.deployment.create({ data: {
        ...(deploymentId ? { id: deploymentId } : {}),
        environmentId: loaded.row.id, targetLinkId: link.id, operation, state: hostedAdmissionRefused ? 'failed' : 'queued', requestKey,
        ...(refusedAt ? { requestedAt: refusedAt, settledAt: refusedAt } : {}),
        requestedByAccountId: actorAccountId, actionOperationId,
        ...(acceptedExecution ? deploymentAcceptedExecutionColumns(acceptedExecution) : {}),
        ...(hostedAdmission ? { acceptedHostedOperation: hostedAdmission.receipt } : {}),
        acceptedRequestEnvelopeDigest: acceptedExecution ? executionBinding?.requestEnvelopeDigest ?? null : null,
        originRunId: acceptedExecution ? executionBinding?.workflowActionOrigin?.runId ?? null : null,
        approvalProfileId,
        ...(selectiveTeardown || removeEnvironment ? { teardownProof: {
            ...(selectiveTeardown ? { admittedMachines: link.machines.filter(member => teardownMachines.includes(member.machineId))
                .map(member => ({ machineId: member.machineId, installationId: member.installationId })) } : {}),
            ...teardownDisposition,
        } } : {}),
        predecessorDeploymentId: link.activeDeploymentId, rollbackOfDeploymentId, restoreBackupId,
        ...(promotedFromDeploymentId ? { promotedFromDeploymentId } : {}), ...content,
    } });
    if (hostedAdmission && !hostedAdmissionRefused) {
        afterTx(tx, () => publishHomeWorkerWake('deployment', formatHostedDeploymentWakeHint('enqueue', row.environmentId, row.id)));
    }
    await publishDeploymentTelemetryOriginChangeInTx(tx, accountIds, domainCollectorAudiences);
    await publishDeploymentChangesInTx(tx, loaded.admission, loaded.row.id, admittedRevision, undefined, false, accountIds);
    await publishDeploymentChangesInTx(tx, loaded.admission, loaded.row.id, row.revision, row.id, true, accountIds);
    const result = {
        ...receiptResult(row, admittedRevision),
        ...(operation !== 'teardown' && !admittedBrokerPush ? { createdByRequest: true as const } : {}),
    };
    return includeVisitorVersionCandidates && acceptedExecution && operation !== 'teardown'
        ? { ...result, visitorVersionCandidates: await readDeploymentVisitorVersionCandidatesInTx(tx, loaded.row.id) }
        : result;
}

/** An authenticated Broker ingress hands its admitted operation to the existing Environment receipt owner. */
export async function recordAdmittedBrokerHostedPush(input: BrokerHostedPushAdmissionV1, homeId: string) {
    try {
        const recorded = await inTx(async tx => {
            if (!await isServerFeatureEnabledForHome('deployments', { tx })) return deploymentFailure('deployment_unavailable');
            const result = await createDeploymentInTx(tx, input.accountId, {
                serverId: homeId,
                environmentId: input.environmentId,
                targetLinkId: input.targetLinkId,
                branch: input.branch,
                commitSha: input.commitSha,
                hostedCredential: input.credential,
                whenBusy: 'supersede',
            }, 'deploy', { authenticationAuthority: 'account_automation' }, undefined, undefined, undefined, false,
            input);
            if (!result.ok && 'triggerRefusal' in result && result.triggerRefusal) {
                // A delivery already recorded by Home cannot turn off the trigger on replay.
                const prior = await readDeploymentReceiptByRequestKeyInTx(tx, input.environmentId, input.operationId);
                if (prior?.requestedByAccountId === input.accountId && prior.actionOperationId === input.operationId) {
                    return deploymentFailure(result.triggerRefusal);
                }
            }
            return result;
        }, { isolationLevel: deploymentWriteIsolationLevel(true) });
        if (recorded.ok) return recorded;
        const triggerRefusal = 'triggerRefusal' in recorded ? recorded.triggerRefusal : undefined;
        return {
            ...recorded,
            triggerRefusal: typeof triggerRefusal === 'string' ? triggerRefusal : undefined,
            retryable: recorded.error === 'deployment_in_progress' || recorded.error === 'deployment_unavailable',
        };
    } catch {
        return { ...deploymentFailure('deployment_unavailable'), triggerRefusal: undefined, retryable: true };
    }
}

function readDeploymentTransitionRowInTx(tx: Tx, input: Readonly<{ deploymentId: string; environmentId: string }>) {
    return tx.deployment.findFirst({
        where: { id: input.deploymentId, environmentId: input.environmentId },
        include: {
            targetLink: { include: { machines: { orderBy: { position: 'asc' } } } },
            environment: { include: { projectSource: true } },
        },
    });
}

type DeploymentTransitionRow = NonNullable<Awaited<ReturnType<typeof readDeploymentTransitionRowInTx>>>;
type ReceiptTransitionInput = Omit<DeploymentTransitionInputV1, 'machineId' | 'installationId' | 'proof'>;

/** Native outcomes enter through one installation-signed receipt CAS; old results cannot advance a newer release. */
export async function transitionDeploymentInTx(tx: Tx, actorAccountId: string, input: DeploymentTransitionInputV1 | DeploymentCancelTransitionInputV1,
    authentication: DeploymentAuthentication = {},
    executionBinding?: ExternalActionExecutionAuthorizationBindingV1,
    onStopAccepted?: () => void,
    forwardManagedWebhook?: ForwardManagedPluginWebhookOperation,
) {
    if (input.kind === 'cancel') return requestCancelDeploymentInTx(tx, actorAccountId, input, authentication, onStopAccepted, executionBinding);
    await lockDeploymentEnvironmentInTx(tx, input.environmentId);
    const row = await readDeploymentTransitionRowInTx(tx, input);
    if (!row || row.actionOperationId !== input.actionOperationId) return deploymentFailure('deployment_unavailable', { phase: 'deployment.transition.receipt', causeKind: row ? 'access_denied' : 'not_found' });
    const acceptedExecution = readDeploymentAcceptedExecution(row);
    if (!acceptedExecution) return deploymentFailure('deployment_access_denied');
    const link = row.targetLink;
    if (link.environmentId !== input.environmentId) return deploymentFailure('deployment_conflict');
    const machine = await tx.machine.findUnique({ where: { id: input.machineId },
        select: { installationId: true, installationMlDsa65PublicKey: true, revokedAt: true, replacedByMachineId: true } });
    const isMember = link.machines.some(member => member.machineId === input.machineId && member.installationId === input.installationId);
    const isController = acceptedExecution.controller.machineId === input.machineId
        && acceptedExecution.controller.installationId === input.installationId;
    const isBuilder = acceptedExecution.builder?.machineId === input.machineId
        && acceptedExecution.builder.installationId === input.installationId;
    // The signature binds the admitted requester, not the Machine custodian.
    if (!machine || machine.revokedAt || machine.replacedByMachineId
        || machine.installationId !== input.installationId || !machine.installationMlDsa65PublicKey
        || (!isMember && !isController && !isBuilder)) {
        return deploymentFailure('deployment_access_denied');
    }
    const { proof, ...body } = input;
    if (!verifyMachineInstallationProof({ payload: { version: 1, machineId: input.machineId, installationId: input.installationId,
        accountId: actorAccountId, deploymentTransition: { serverId: input.serverId, environmentId: input.environmentId,
            deploymentId: row.id, actionOperationId: row.actionOperationId, expectedRevision: input.expectedRevision,
            requestBodyDigest: computeDeploymentTransitionRequestDigestV1(body) } }, proof,
        publicKey: machine.installationMlDsa65PublicKey })) return deploymentFailure('deployment_access_denied');
    return await transitionAdmittedDeploymentInTx(tx, actorAccountId, row, input, {
        acceptedExecution, isController, isMember, authentication, executionBinding, forwardManagedWebhook,
    });
}

async function transitionAdmittedDeploymentInTx(tx: Tx, actorAccountId: string, row: DeploymentTransitionRow, input: ReceiptTransitionInput,
    authority: Readonly<{
        acceptedExecution: ReturnType<typeof readDeploymentAcceptedExecution>;
        isController: boolean;
        isMember?: boolean;
        authentication?: DeploymentAuthentication;
        executionBinding?: ExternalActionExecutionAuthorizationBindingV1;
        forwardManagedWebhook?: ForwardManagedPluginWebhookOperation;
        hosted?: HostedDeploymentReceipt;
        recoveringHostedObservation?: true;
        supersededPushes?: readonly { id: string; revision: number }[];
    }>,
) {
    const { acceptedExecution, isController, isMember, authentication, executionBinding, forwardManagedWebhook, hosted,
        recoveringHostedObservation, supersededPushes = [] } = authority;
    const disposition = row.operation === 'teardown' ? deploymentTeardownDispositionSchema.safeParse(row.teardownProof) : undefined;
    const removeEnvironment = disposition?.success === true;
    const removedReplay = removeEnvironment && row.state === 'succeeded' && input.state === 'succeeded';
    if (disposition?.success && !disposition.data.transferredLinkIds && row.state !== 'succeeded') {
        return deploymentFailure('deployment_conflict');
    }
    const retiredProviderEffect = input.state === 'failed' && hosted?.outcome && 'error' in hosted.outcome
        && hosted.outcome.error === hostedProviderRetirementCause(row);
    const link = row.targetLink.environmentId === input.environmentId ? row.targetLink : null;
    if (!link) return deploymentFailure('deployment_conflict');
    // The signed captured role owns this admitted receipt write. Credential withdrawal
    // takes effect at the next admission, without stranding its running receipt.
    if (await readCurrentServerIdentityId(process.env, tx) !== input.serverId) {
        return deploymentFailure('deployment_unavailable', { phase: 'deployment.environment.custody.server', causeKind: 'server_mismatch' });
    }
    if (row.environment.deletedAt && row.operation !== 'teardown' && !retiredProviderEffect) {
        return deploymentFailure('deployment_unavailable', { phase: 'deployment.environment.custody.load', causeKind: 'already_deleted' });
    }
    const parsedSource = sourceFromRow(row.environment.projectSource);
    if (!parsedSource.success) {
        return deploymentFailure('deployment_unavailable', { phase: 'deployment.environment.custody.source', causeKind: 'binding_missing' });
    }
    const loaded = { ok: true as const, row: row.environment, source: parsedSource.data, owner: sourceOwner(parsedSource.data) };
    if ((link.deletedAt || link.detachedAt) && !isRetainedTeardownTarget(row.operation, loaded.row, link)
        && !removedReplay && !retiredProviderEffect) return deploymentFailure('deployment_conflict');
    if (row.operation !== 'teardown' && loaded.row.runtimeTargetLinkId !== link.id && !retiredProviderEffect) return deploymentFailure('deployment_conflict');
    const native = executionBinding?.deploymentNativeAdmission;
    if (executionBinding?.actionId === DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1
        && native && 'kind' in native && native.kind === 'restore' && native.mode !== 'prepare') {
        // Restore changes the incumbent receipt's volume content, never its settled
        // lifecycle or serving custody. Finish that publication here rather than
        // exempting it from each aggregate transition rule below.
        if (!isMember || row.targetLinkId !== native.targetLinkId || link.activeDeploymentId !== row.id
            || row.state !== input.state || row.operation === 'teardown'
            || input.servingDeploymentId !== undefined) return deploymentFailure('deployment_conflict');
        const content = transitionContentReference(row, input);
        if (!content) return deploymentFailure('deployment_conflict');
        if (!input.contentUpdate) return receiptResult(row, loaded.row.revision);
        if (row.revision !== input.expectedRevision || row.cancelRequestedAt) return deploymentFailure('deployment_conflict');
        const accountIds = await resolveProjectSourceAudienceInTx(tx, [loaded.source]);
        const updated = await updateDeploymentStoredContentInTx(tx, actorAccountId, loaded, content, input.contentUpdate,
            DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, [], accountIds);
        if (!updated.ok) return updated;
        const changed = await tx.deployment.updateMany({ where: { id: row.id, revision: input.expectedRevision },
            data: { revision: { increment: 1 }, ...updated.reference } });
        if (changed.count !== 1) throw new Error('Locked deployment receipt changed during content publication');
        if (loaded.row.pendingDeployContent !== null && input.state !== 'queued' && input.state !== 'running') {
            await publishDeploymentChangesInTx(tx, loaded, loaded.row.id, loaded.row.revision, undefined, false, accountIds);
        }
        const current = { ...row, revision: row.revision + 1, ...updated.reference };
        await publishDeploymentChangesInTx(tx, loaded, loaded.row.id, current.revision, row.id, false, accountIds);
        return receiptResult(current, loaded.row.revision);
    }
    const nativeUnknown = row.operation !== 'teardown' && isOwnServerDeploymentTarget(link) && row.state === 'outcome_unknown';
    const nativeStop = nativeUnknown && row.operation === 'deploy' && row.cancelRequestedAt !== null && row.startedAt !== null;
    // An already-committing native member can publish its finite evidence while
    // Stop is pending or its controller is out of reach. The signed, captured
    // member cannot start or settle anything here.
    const lateNativeEvidence = (nativeStop || nativeUnknown && row.cancelRequestedAt === null && row.startedAt !== null) && isMember && input.kind === 'stage'
        && input.state === 'outcome_unknown' && input.contentUpdate !== undefined
        && input.expectedTargetLinkRevision === undefined && !input.teardownProof;
    if (!isController && !lateNativeEvidence) {
        if (input.kind !== 'stage' || input.state !== 'running' || input.expectedTargetLinkRevision !== undefined || input.teardownProof) {
            return deploymentFailure('deployment_access_denied');
        }
        if (row.state !== 'running' || row.cancelRequestedAt || row.revision !== input.expectedRevision) {
            return deploymentFailure('deployment_conflict');
        }
    }
    if (input.kind === 'stage' && input.state === 'outcome_unknown' && !lateNativeEvidence) return deploymentFailure('deployment_conflict');
    // A replay consumes the committed terminal result; it never reapplies submitted content or activation.
    if (row.state === input.state && isDeploymentSettledV1(input.state)) {
        if (input.contentArtifactId !== undefined && input.contentArtifactId !== row.contentArtifactId) return deploymentFailure('deployment_conflict');
        return receiptResult(row, loaded.row.revision, removedReplay && loaded.row.deletedAt !== null);
    }
    let nextContent = transitionContentReference(row, input);
    if (!nextContent) return deploymentFailure('deployment_conflict');
    if (!input.contentUpdate && !hosted && row.state === input.state) return receiptResult(row, loaded.row.revision);
    const observing = recoveringHostedObservation || executionBinding?.actionId === DEPLOYMENT_RECEIPT_OBSERVE_ACTION_ID_V1;
    const stopping = (executionBinding?.actionId === 'deployments.cancel'
        && executionBinding.deploymentStopReceipt?.deploymentId === row.id
        || Boolean(hosted))
        && row.cancelRequestedAt !== null;
    const reportingStartedRollout = isController && row.operation !== 'teardown' && row.startedAt !== null
        && row.cancelRequestedAt === null;
    // Confirm provider history without reacquiring the effect slot or superseding a newer target receipt.
    const observedSettlement = (observing || stopping || reportingStartedRollout) && link.sourceKind === 'plugin' && row.state === 'outcome_unknown'
        && input.kind === 'settle' && (input.state === 'succeeded' || input.state === 'running_unverified');
    // A controller that was out of reach and is still carrying out this receipt takes it up again, like a teardown.
    const resumed = !observing && (nativeUnknown || row.operation === 'teardown' && (row.state === 'failed' || row.state === 'outcome_unknown'))
        && input.state === 'running' && !row.cancelRequestedAt;
    // The captured native controller can settle the observed workload after reconnect.
    // Receipt and Link CAS and the newer-receipt guard still own serving publication.
    const nativeLateSettlement = nativeUnknown && row.operation === 'deploy' && row.startedAt !== null
        && isController && input.kind === 'settle' && input.contentUpdate !== undefined
        && (input.state === 'succeeded' || input.state === 'running_unverified'
            || input.state === 'failed' && row.cancelRequestedAt === null);
    const confirmedLateStop = nativeStop && nativeLateSettlement
        || observedSettlement && row.operation === 'deploy'
            && (input.state === 'succeeded' || Boolean(hosted) && input.state === 'running_unverified');
    if (row.cancelRequestedAt && !confirmedLateStop
        && (input.state === 'queued' || input.state === 'running' || input.state === 'succeeded' || input.state === 'running_unverified')) {
        return deploymentFailure('deployment_conflict');
    }
    const currentState = row.state as DeploymentStateV1;
    if (row.revision !== input.expectedRevision || (!resumed && !observedSettlement && !nativeLateSettlement && (!canTransitionDeploymentV1(currentState, input.state)
        || isDeploymentSettledV1(currentState)))) return deploymentFailure('deployment_conflict');
    if (resumed || observedSettlement || nativeLateSettlement || row.operation === 'teardown' && (input.state === 'running' || input.teardownProof)) {
        const newer = await tx.deployment.findFirst({ where: { targetLinkId: link.id, id: { not: row.id },
            state: { not: DEPLOYMENT_SKIPPED_STATE_V1 },
            OR: [{ requestedAt: { gt: row.requestedAt } }, { requestedAt: row.requestedAt, id: { gt: row.id } }] }, select: { id: true } });
        if (newer) {
            if (!recoveringHostedObservation) return deploymentFailure('deployment_conflict');
            // A historical receipt can record the provider result without taking over the Link.
            input = { ...input, expectedTargetLinkRevision: undefined };
        }
    }
    const admittedTeardownSelection = deploymentTeardownMembershipAdmissionSchema.safeParse(row.teardownProof);
    const teardownSubjects = input.teardownProof
        ? await readDeploymentTeardownSubjectsInTx(tx, link, acceptedExecution, loaded.row.runtimeTargetLinkId) : null;
    const completeTeardown = input.teardownProof !== undefined && input.teardownProof.machines.length === teardownSubjects?.length;
    if (row.operation === 'teardown') {
        if (input.expectedTargetLinkRevision !== undefined || input.state === 'running_unverified' || (input.state === 'succeeded' && !input.teardownProof)) return deploymentFailure('deployment_conflict');
        if (input.state === 'running' || input.teardownProof) {
            const inventory = admittedTeardownSelection.success && !completeTeardown ? null : await readDeploymentDomainInventoryInTx(tx, actorAccountId, {
                serverId: input.serverId, environmentId: loaded.row.id, expectedRevision: loaded.row.revision,
            }, authentication, loaded, selectDeploymentTeardownDomainScopeV1({ targetLinkId: link.id, removeEnvironment }));
            if (inventory && !inventory.ok) return inventory;
            // Starting/resuming may execute this receipt's admitted removals.
            // Completion still requires every selected Domain's signed removal settlement.
            if (inventory?.ok && inventory.domains.length > 0 && (input.teardownProof || inventory.domains.some(domain =>
                domain.state !== 'removing' || domain.operationAddress?.operationId !== row.actionOperationId
                || domain.operationAddress.machineId !== acceptedExecution?.controller.machineId
                || domain.operationAddress.serverId !== input.serverId))) return input.teardownProof
                    ? deploymentFailure('deployment_conflict') : retainedDomainTeardownFailure();
            if (admittedTeardownSelection.success && input.teardownProof && !await haveDeploymentMembershipRoutesInTx(tx, {
                environmentId: row.environmentId, targetLinkId: link.id,
                members: admittedTeardownSelection.data.admittedMachines, mode: 'drain',
            })) return deploymentFailure('deployment_conflict');
        }
    } else if (input.teardownProof || (!recoveringHostedObservation
        && (input.state === 'succeeded' || input.state === 'running_unverified' && !hosted)
        && input.expectedTargetLinkRevision === undefined)) return deploymentFailure('deployment_conflict');
    if (resumed) {
        const busy = await tx.deployment.findFirst({ where: { environmentId: row.environmentId, id: { not: row.id }, state: { in: deploymentInProgressStates() } }, select: { id: true } });
        if (busy) return { ok: false as const, error: 'deployment_in_progress' as const, deploymentId: busy.id,
            href: buildDeploymentEnvironmentHrefV1({ serverId: input.serverId, projectSourceId: loaded.row.projectSourceId,
                environmentId: row.environmentId, deploymentId: busy.id }) };
    }
    if (input.expectedTargetLinkRevision !== undefined && input.expectedTargetLinkRevision !== link.revision) return deploymentFailure('deployment_conflict');
    const vercel = link.sourceKind === 'plugin' && link.targetKind === 'vercel';
    if (vercel && (input.telemetryMachineId !== undefined || input.telemetryTokenHash !== undefined)) {
        return deploymentFailure('deployment_access_denied');
    }
    if (input.teardownProof && (input.teardownProof.removeEnvironment && !removeEnvironment
        || removeEnvironment && !completeTeardown)) return deploymentFailure('deployment_conflict');
    if (input.teardownProof && teardownSubjects) {
        const removal = input.teardownProof;
        if (admittedTeardownSelection.success && (removal.machines.length !== admittedTeardownSelection.data.admittedMachines.length
            || admittedTeardownSelection.data.admittedMachines.some(member => !removal.machines.some(selected =>
                member.machineId === selected.machineId && member.installationId === selected.installationId)))) {
            return deploymentFailure('deployment_conflict');
        }
        if (removal.targetLinkRevision !== link.revision || removal.machines.some(member => !teardownSubjects.some(current =>
            current.machineId === member.machineId && current.installationId === member.installationId))) return deploymentFailure('deployment_conflict');
    }
    const joining = link.machines.filter(member => member.state === 'joining');
    const activatesJoining = input.expectedTargetLinkRevision !== undefined
        && (input.state === 'succeeded' || input.state === 'running_unverified') && joining.length > 0;
    // Join-only settlement proves the existing serving version on the added
    // installations; it must not replace the uniform receipt with this attempt,
    // nor pin a predecessor TargetLink's receipt when zero active members remain.
    if (input.servingDeploymentId !== undefined) {
        if (!isController || !activatesJoining
            || !link.machines.some(member => member.state !== 'joining')
            || link.sourceKind !== 'host' || link.targetKind !== 'ownServer'
            || input.servingDeploymentId !== link.activeDeploymentId) return deploymentFailure('deployment_conflict');
        const retained = await tx.deployment.findFirst({
            where: { id: input.servingDeploymentId, environmentId: row.environmentId },
            select: { targetLinkId: true },
        });
        if (!retained) return deploymentFailure('deployment_conflict');
        if (retained.targetLinkId !== row.targetLinkId) {
            const lineageRows = await tx.deploymentTargetLink.findMany({ where: { environmentId: row.environmentId },
                select: { id: true, environmentId: true, predecessorTargetLinkId: true } });
            if (!getDeploymentTargetLinkLineageV1({ ...link, predecessorTargetLinkId: link.predecessorTargetLinkId ?? undefined },
                lineageRows.map(target => ({ ...target, predecessorTargetLinkId: target.predecessorTargetLinkId ?? undefined }))).has(retained.targetLinkId)) {
                return deploymentFailure('deployment_conflict');
            }
        }
    }
    if (activatesJoining
        && !await haveDeploymentMembershipRoutesInTx(tx, { environmentId: row.environmentId,
            targetLinkId: link.id, members: joining, mode: 'join' })) return deploymentFailure('deployment_conflict');
    const accountIds = await resolveProjectSourceAudienceInTx(tx, [loaded.source]);
    // A platform target has no Machines; its proof names the controller, where an earlier target's App may still run.
    const targetHeaders = input.teardownProof && !removeEnvironment && link.predecessorTargetLinkId && isOwnServerDeploymentTarget(link)
        ? await readDeploymentTargetsInTx(tx, loaded.row.id) : [];
    const targetHeader = targetHeaders.find(target => target.id === link.id);
    const revokeAppMachines = input.teardownProof ? await prepareDeploymentAppMachineRevocationInTx(tx, {
        environmentId: loaded.row.id,
        ...(!removeEnvironment ? { targetLinkId: link.id,
            // Members a later target took over still serve, so only the removed installations end.
            ...(!completeTeardown || input.teardownProof.machines.length < link.machines.length
                ? { removedMachines: input.teardownProof.machines } : {}),
            ...(targetHeader ? { predecessors: { removedMachines: input.teardownProof.machines,
                targetLinkIds: getDeploymentTargetLinkCustodyLineageV1(targetHeader, targetHeaders) } } : {}) } : {}),
        publicationAccountIds: accountIds,
        ...(input.contentUpdate ? { contentArtifactId: nextContent.contentArtifactId } : {}),
        ...(removeEnvironment || completeTeardown && loaded.row.runtimeTargetLinkId === link.id
            ? { disableEnvironmentAutomations: { observationOnly: !removeEnvironment } } : {}),
        ...(removeEnvironment ? { environmentRemoval: { telemetryMachineId: loaded.row.telemetryMachineId,
            savedSecretResourceIds: (readDeploymentBindingSavedSecretRevisionsV1(loaded.row.referencedSavedSecretRevisions) ?? []).map(capture => capture.resourceId) } } : {}),
    }) : undefined;
    const pendingVercelTelemetry = vercel && input.kind === 'settle' && input.state === 'succeeded'
        && row.operation === 'deploy' && row.cancelRequestedAt === null
        && loaded.row.telemetryMachineId && loaded.row.telemetryPendingTokenHash
        && loaded.row.telemetryPendingTargetLinkId === link.id
        && loaded.row.telemetryPendingTargetLinkRevision === input.expectedTargetLinkRevision
        ? { machineId: loaded.row.telemetryMachineId, tokenHash: loaded.row.telemetryPendingTokenHash } : null;
    // An observer can confirm serving activation. It can only consume telemetry delivery already acknowledged by Home.
    const deliveredTelemetry = pendingVercelTelemetry ?? (!observing && input.kind === 'settle' && row.operation !== 'teardown'
        && (input.state === 'succeeded' || input.state === 'running_unverified')
        && input.telemetryMachineId && input.telemetryMachineId === loaded.row.telemetryMachineId
        && input.telemetryTokenHash && input.telemetryTokenHash !== loaded.row.telemetryTokenHash
        ? { machineId: input.telemetryMachineId, tokenHash: input.telemetryTokenHash } : null);
    const now = await readTransactionDatabaseTime(tx);
    let contentUpdate = input.contentUpdate;
    const hostedOutcome = hosted?.outcome;
    const providerDeploymentId = hosted && readHostedProviderDeploymentId(hosted);
    const publishesHostedObservation = Boolean(hostedOutcome || hosted?.pendingAtProvider);
    const teamHostedReceipt = hosted && loaded.owner.kind === 'team'
        ? { teamId: loaded.owner.teamId, environmentId: row.environmentId, deploymentId: row.id } : undefined;
    if (publishesHostedObservation) {
        const opened = teamHostedReceipt
            ? await readAdmittedTeamHostedReceiptContentInTx(tx, teamHostedReceipt, nextContent)
            : await readPlainDeploymentReceiptContentInTx(tx, actorAccountId, loaded.owner, nextContent);
        if (!opened.ok && teamHostedReceipt) return opened;
        const content = opened.ok ? opened.content : null;
        if (content?.platform) {
            const result = hostedOutcome && 'result' in hostedOutcome ? hostedOutcome.result : null;
            const observation = { ...result, v: 1 as const, state: recoveringHostedObservation && result ? result.state : input.state,
                observedAtMs: result?.observedAtMs ?? now.getTime(),
                ...(providerDeploymentId ? { providerDeploymentId } : {}) };
            const failureCause = result?.failureCause;
            const failure = hostedOutcome && 'error' in hostedOutcome ? { phase: 'observe', code: hostedOutcome.error, failureCause: hostedOutcome.failureCause }
                : failureCause || input.state === 'failed' ? { phase: 'observe', code: failureCause?.errorCode ?? 'deployment_failed', failureCause }
                : undefined;
            contentUpdate = { expectedHeaderVersion: nextContent.contentHeaderVersion, expectedBodyVersion: nextContent.contentBodyVersion,
                body: encodePlainArtifactStoredContent({ body: JSON.stringify({ ...content, failure,
                    steps: result?.steps ?? content.steps, platform: { ...content.platform, observation } }) }) };
        }
    }
    const settledAt = isDeploymentSettledV1(input.state) ? now : null;
    const deploymentRevision = input.expectedRevision + 1;
    // A Home-run platform deploy settles unverified when the provider only acknowledged it, without serving this version.
    const completion = hosted && input.state === 'running_unverified' ? null : projectDeploymentReceiptCompletionV1(currentState,
        { state: input.state, settledAt, cancelRequestedAt: row.cancelRequestedAt },
        deploymentRevision, now.getTime());
    const seoAdmission = row.operation !== 'teardown' && completion?.state === 'succeeded' && row.requestedByAccountId
        && (!recoveringHostedObservation || input.expectedTargetLinkRevision !== undefined)
        ? { accountId: row.requestedByAccountId, completion, service: await import('@/app/automations/automationEventAdmissionService') }
        : null;
    const seoTriggers = seoAdmission
        ? await seoAdmission.service.readCloudSeoDeployTriggersInTx(tx, seoAdmission.accountId, row.environmentId) : [];
    const fenceSeoPublication = seoAdmission !== null && seoTriggers.length > 0
        && getDbProviderFromEnv(process.env, 'postgres') !== 'sqlite';
    const telemetryPublicationAccountIds = contentUpdate || fenceSeoPublication
        ? deliveredTelemetry ? await readDeploymentTelemetryPublicationAccountIdsInTx(tx, [deliveredTelemetry.machineId]) : []
        : undefined;
    if (fenceSeoPublication) {
        const receiptAccounts = contentUpdate
            ? (await readArtifactAudienceForPublicationInTx(tx, nextContent.contentArtifactId, true)).accountIds : [];
        await acquireWorkflowPublicationLocksInTx(tx, {
            accountId: seoAdmission.accountId, automationIds: seoTriggers.map(trigger => trigger.automationId),
            runWhere: queuedScopedWorkflowRunsPublicationWhere(seoAdmission.accountId,
                seoTriggers.flatMap(trigger => trigger.automation.scopeSessionId === null ? [] : [trigger.id])),
            additionalAccountIds: [...accountIds, ...receiptAccounts, ...(telemetryPublicationAccountIds ?? []), actorAccountId],
        }, { intent: 'exclusive' });
    }
    if (contentUpdate) {
        const updated = await updateDeploymentStoredContentInTx(tx, actorAccountId, loaded, nextContent, contentUpdate,
            DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, telemetryPublicationAccountIds, accountIds,
            publishesHostedObservation ? true : undefined, teamHostedReceipt);
        if (!updated.ok) return updated;
        nextContent = updated.reference;
    }
    const changed = await tx.deployment.updateMany({ where: { id: row.id, revision: input.expectedRevision }, data: {
        state: input.state, revision: { increment: 1 }, ...nextContent,
        ...(hosted ? { acceptedHostedOperation: hosted } : {}),
        ...(input.teardownProof ? { teardownProof: { ...input.teardownProof, ...(removeEnvironment ? { removeEnvironment: true } : {}) } } : {}),
        ...(input.state === 'running' && !row.startedAt ? { startedAt: now } : {}),
        ...(settledAt ? { settledAt } : {}),
        ...(resumed ? { settledAt: null } : {}),
    } });
    if (changed.count !== 1) throw new Error('Locked deployment receipt changed during transition');
    if (deliveredTelemetry) {
        await stampDeploymentTelemetryAssignmentInTx(tx, loaded.row.id, deliveredTelemetry, undefined, { clearPending: true });
        await publishDeploymentTelemetryMachinesInTx(tx, [deliveredTelemetry.machineId],
            telemetryPublicationAccountIds ? new Map([[deliveredTelemetry.machineId, telemetryPublicationAccountIds]]) : undefined);
    }
    if (input.expectedTargetLinkRevision !== undefined) {
        await tx.deploymentTargetLink.update({ where: { id: link.id }, data: { activeDeploymentId: input.servingDeploymentId ?? row.id, state: 'deployed', revision: { increment: 1 } }, select: { id: true } });
        if (input.visitorVersions?.length) {
            await recordHostedVersionEvidenceGapInTx(tx, row.environmentId, { reason: 'rollback', since: now.getTime() }, input.visitorVersions);
        }
        // The signed uniform receipt and Domain owner jointly prove joining readiness.
        if (activatesJoining) {
            await tx.deploymentTargetLinkMachine.updateMany({ where: { targetLinkId: link.id, state: 'joining' }, data: { state: 'active' } });
        }
        await publishDeploymentChangesInTx(tx, loaded, loaded.row.id, loaded.row.revision, undefined, false, accountIds);
    }
    let environmentRevision = loaded.row.revision;
    if (input.teardownProof && !removeEnvironment) {
        await revokeAppMachines!();
    }
    if (input.teardownProof && completeTeardown) {
        await tx.deploymentTargetLink.update({ where: { id: link.id }, data: { activeDeploymentId: null,
            state: input.teardownProof.retainedProviderResource ? 'provisioned' : 'configured', revision: { increment: 1 } }, select: { id: true } });
        if (disposition?.success) {
            const removed = await removeAdmittedDeploymentEnvironmentInTx(tx, { environment: loaded.row,
                source: loaded.source, now, knownAccountIds: accountIds, revokeAppMachines, forwardManagedWebhook,
                transferredLinkIds: disposition.data.transferredLinkIds });
            if (typeof removed !== 'number') return removed;
            environmentRevision = removed;
        } else {
            if (loaded.row.runtimeTargetLinkId === link.id) {
                await disableDeploymentEnvironmentAutomationsInTx(tx, loaded.row.id, { observationOnly: true });
            }
            await publishDeploymentChangesInTx(tx, loaded, loaded.row.id, loaded.row.revision, undefined, false, accountIds);
        }
    }
    if (loaded.row.pendingDeployContent !== null && input.state !== 'queued' && input.state !== 'running'
        && input.expectedTargetLinkRevision === undefined && !completeTeardown) {
        await publishDeploymentChangesInTx(tx, loaded, loaded.row.id, loaded.row.revision, undefined, false, accountIds);
    }
    if (seoAdmission && seoTriggers.length > 0) {
        await seoAdmission.service.admitCloudSeoDeployInTx({ tx, requesterAccountId: seoAdmission.accountId,
            environmentId: row.environmentId, deploymentId: row.id, targetLinkId: row.targetLinkId, operation: row.operation,
            receiptRevision: seoAdmission.completion.revision, observedAt: seoAdmission.completion.occurredAt, now, triggers: seoTriggers });
    }
    const publications: DeploymentChangePublicationEntry[] = [{
        projectSourceId: loaded.source.id,
        environmentId: row.environmentId,
        revision: deploymentRevision,
        deploymentId: row.id,
        activityChanged: !isDeepStrictEqual(projectDeploymentReceiptActivityV1(currentState),
            projectDeploymentReceiptActivityV1(input.state)),
        accountIds,
        completion,
        completionRequesterAccountId: row.requestedByAccountId,
    }];
    if (supersededPushes.length > 0) {
        const skipped = await tx.deployment.updateMany({
            where: { id: { in: supersededPushes.map(push => push.id) }, environmentId: row.environmentId, state: 'queued' },
            data: { state: DEPLOYMENT_SKIPPED_STATE_V1, settledAt: now, revision: { increment: 1 } },
        });
        if (skipped.count !== supersededPushes.length) throw new Error('Locked deployment receipt changed while skipping older pushes');
        const activityChanged = !isDeepStrictEqual(projectDeploymentReceiptActivityV1('queued'),
            projectDeploymentReceiptActivityV1(DEPLOYMENT_SKIPPED_STATE_V1));
        for (const push of supersededPushes) {
            publications.push({
                projectSourceId: loaded.source.id,
                environmentId: row.environmentId,
                revision: push.revision + 1,
                deploymentId: push.id,
                activityChanged,
                accountIds,
            });
        }
    }
    await publishDeploymentChangesBatchInTx(tx, publications);
    return receiptResult({ id: row.id, environmentId: row.environmentId, revision: deploymentRevision, state: input.state },
        environmentRevision, removeEnvironment && completeTeardown);
}

/** Only the Receipt owner can turn a committed queued operation into executable work. */
const hostedExecutionAdmission = Symbol('hosted deployment execution admission');
const hostedExecutions = new WeakSet<object>();
export type HostedDeploymentExecution = Readonly<{
    [hostedExecutionAdmission]: true;
    environmentId: string;
    deploymentId: string;
    requesterAccountId: string;
    actionOperationId: string;
    revision: number;
    state: 'running' | 'outcome_unknown';
    receipt: HostedDeploymentReceipt;
}>;

export async function claimHostedDeploymentInTx(tx: Tx, input: Readonly<{ deploymentId: string; environmentId: string }>) {
    await lockDeploymentEnvironmentInTx(tx, input.environmentId);
    if (await tx.deployment.findFirst({ where: { environmentId: input.environmentId, state: 'running' }, select: { id: true } })) return null;

    const inputRow = await readDeploymentTransitionRowInTx(tx, input);
    const inputReceipt = inputRow ? readHostedDeploymentReceipt(inputRow.acceptedHostedOperation) : null;
    const pushRows = inputReceipt?.brokerPush ? (await tx.deployment.findMany({
        where: { environmentId: input.environmentId, state: 'queued', requestedByAccountId: { not: null }, cancelRequestedAt: null },
        select: { id: true, revision: true, acceptedHostedOperation: true },
    })).flatMap(row => {
        const receipt = readHostedDeploymentReceipt(row.acceptedHostedOperation);
        // Admission advances the locked Environment revision for every receipt.
        return receipt?.brokerPush ? [{ id: row.id, revision: row.revision, admittedAtRevision: receipt.operation.operands.expectedRevision }] : [];
    }).sort((left, right) => right.admittedAtRevision - left.admittedAtRevision) : [];
    const selectedId = pushRows[0]?.id ?? input.deploymentId;
    const row = selectedId === input.deploymentId ? inputRow
        : await readDeploymentTransitionRowInTx(tx, { ...input, deploymentId: selectedId });
    if (!row || !row.requestedByAccountId || row.state !== 'queued' || row.cancelRequestedAt) return null;
    const receipt = readHostedDeploymentReceipt(row.acceptedHostedOperation);
    if (!receipt || receipt.outcome || row.acceptedControllerMachineId
        || receipt.operation.role !== row.operation || receipt.operation.operands.environmentId !== row.environmentId
        || receipt.operation.operands.actionOperationId !== row.actionOperationId
        || receipt.operation.operands.targetLinkId !== row.targetLinkId
        || (receipt.brokerPush && receipt.brokerPush.operationId !== row.id)) return null;
    const result = await transitionAdmittedDeploymentInTx(tx, row.requestedByAccountId, row, {
        kind: 'stage', state: 'running', ...input, deploymentId: row.id, serverId: receipt.operation.operands.serverId,
        expectedRevision: row.revision, actionOperationId: row.actionOperationId,
    }, { acceptedExecution: null, isController: true, supersededPushes: pushRows.slice(1) });
    if (!result.ok) return null;
    const claimedReceipt: HostedDeploymentReceipt = receipt.brokerPush && receipt.operation.role === 'deploy'
        ? { ...receipt, operation: { ...receipt.operation, operands: {
            ...receipt.operation.operands, expectedTargetLinkRevision: row.targetLink.revision,
        } } }
        : receipt;
    return authorizeHostedExecution({ ...row, requestedByAccountId: row.requestedByAccountId }, result.deploymentRevision, 'running', claimedReceipt);
}

function authorizeHostedExecution(row: Pick<DeploymentTransitionRow, 'id' | 'environmentId' | 'actionOperationId'>
    & { requestedByAccountId: string }, revision: number, state: 'running' | 'outcome_unknown', receipt: HostedDeploymentReceipt): HostedDeploymentExecution {
    const execution = Object.freeze({
        [hostedExecutionAdmission]: true, environmentId: row.environmentId, deploymentId: row.id,
        requesterAccountId: row.requestedByAccountId, actionOperationId: row.actionOperationId,
        revision, state, receipt,
    } satisfies HostedDeploymentExecution);
    hostedExecutions.add(execution);
    return execution;
}

export async function isHostedDeploymentExecutionActiveInTx(tx: Tx, execution: HostedDeploymentExecution): Promise<boolean> {
    if (!hostedExecutions.has(execution)) return false;
    return Boolean(await tx.deployment.findFirst({ where: {
        id: execution.deploymentId, environmentId: execution.environmentId,
        requestedByAccountId: execution.requesterAccountId, actionOperationId: execution.actionOperationId,
        revision: execution.revision, state: execution.state,
        cancelRequestedAt: execution.state === 'outcome_unknown' ? { not: null } : null,
    }, select: { id: true } }));
}

type PendingAtProvider = NonNullable<HostedDeploymentReceipt['pendingAtProvider']>;

export async function acknowledgeHostedProviderInTx(tx: Tx, execution: HostedDeploymentExecution, pendingAtProvider: PendingAtProvider) {
    await lockDeploymentEnvironmentInTx(tx, execution.environmentId);
    const row = await readDeploymentTransitionRowInTx(tx, execution);
    if (!hostedExecutions.has(execution) || !row || row.requestedByAccountId !== execution.requesterAccountId
        || row.actionOperationId !== execution.actionOperationId) return;
    if (row.state === 'outcome_unknown' && row.cancelRequestedAt && row.revision === execution.revision + 1) {
        const stored = readHostedDeploymentReceipt(row.acceptedHostedOperation);
        if (!stored || stored.pendingAtProvider || stored.outcome) return;
        const now = await readTransactionDatabaseTime(tx);
        await tx.deployment.update({ where: { id: row.id }, data: {
            acceptedHostedOperation: { ...stored, pendingAtProvider: { ...pendingAtProvider, nextObservationAtMs: now.getTime() } },
        }, select: { id: true } });
        afterTx(tx, () => publishHomeWorkerWake('deployment', formatHostedDeploymentWakeHint('cancel', row.environmentId, row.id)));
        return;
    }
    if (row.state !== 'running' || row.cancelRequestedAt || row.revision !== execution.revision) return;
    const committed = await transitionAdmittedDeploymentInTx(tx, execution.requesterAccountId, row, {
        kind: 'stage', state: 'running', deploymentId: row.id, environmentId: row.environmentId,
        serverId: execution.receipt.operation.operands.serverId, expectedRevision: row.revision, actionOperationId: row.actionOperationId,
    }, { acceptedExecution: null, isController: true, hosted: { ...execution.receipt, pendingAtProvider } });
    if (!committed.ok) throw new Error('Hosted deployment acknowledgement refused');
}

function hostedReceiptSelection() {
    const { sql, identifier: col, dialect } = storageSql();
    const receipt = col('acceptedHostedOperation');
    const scope = sql.sql`FROM ${col('Deployment')} WHERE ${col('acceptedControllerMachineId')} IS NULL
        AND ${col('state')} = 'running' AND ${receipt} IS NOT NULL`;
    const pendingScope = sql.sql`FROM ${col('Deployment')} WHERE ${col('acceptedControllerMachineId')} IS NULL
        AND ((${col('state')} = 'running' AND ${col('cancelRequestedAt')} IS NULL)
            OR (${col('state')} = 'outcome_unknown' AND ${col('cancelRequestedAt')} IS NOT NULL))
        AND ${receipt} IS NOT NULL`;
    const due = dialect === 'postgres'
        ? sql.sql`CAST(${receipt} #>> '{pendingAtProvider,nextObservationAtMs}' AS BIGINT)`
        : dialect === 'mysql'
            ? sql.sql`CAST(JSON_UNQUOTE(JSON_EXTRACT(${receipt}, '$.pendingAtProvider.nextObservationAtMs')) AS UNSIGNED)`
            : sql.sql`json_extract(${receipt}, '$.pendingAtProvider.nextObservationAtMs')`;
    const target = dialect === 'postgres'
        ? sql.sql`${receipt} ->> 'target'`
        : dialect === 'mysql'
            ? sql.sql`JSON_UNQUOTE(JSON_EXTRACT(${receipt}, '$.target'))`
            : sql.sql`json_extract(${receipt}, '$.target')`;
    return { sql, col, dialect, scope, pendingScope, due, target };
}

export async function readHostedProviderPendingPage(afterId: string, take: number, dueAtOrBefore: number) {
    const { sql, col, pendingScope, due, target } = hostedReceiptSelection();
    return await db.$queryRaw<{ id: string; environmentId: string; startedAt: Date | null; target: string | null }[]>(sql.sql`
        SELECT ${col('id')}, ${col('environmentId')}, ${col('startedAt')}, ${target} AS ${col('target')} ${pendingScope}
        AND ${due} <= ${dueAtOrBefore} AND ${col('id')} > ${afterId}
        ORDER BY ${col('id')} LIMIT ${take}`);
}

export async function readNextHostedProviderObservationAt(afterMs: number): Promise<number> {
    const { sql, col, pendingScope, due } = hostedReceiptSelection();
    const [row] = await db.$queryRaw<{ nextDue: bigint | number | string | null }[]>(sql.sql`
        SELECT MIN(${due}) AS ${col('nextDue')} ${pendingScope}
        AND ${due} > ${afterMs}`);
    return row?.nextDue == null ? Infinity : Number(row.nextDue);
}

export async function readHostedRecoveryCandidates(startedAtOrBefore: Date, take: number,
    after?: Readonly<{ startedAt: Date; id: string }>,
) {
    const { sql, col, dialect, scope, due } = hostedReceiptSelection();
    const started = col('startedAt');
    const cutoff = dialect === 'sqlite' ? startedAtOrBefore.getTime() : startedAtOrBefore;
    const cursor = after && (dialect === 'sqlite' ? after.startedAt.getTime() : after.startedAt);
    return await db.$queryRaw<{ id: string; environmentId: string; startedAt: Date }[]>(sql.sql`
        SELECT ${col('id')}, ${col('environmentId')}, ${started} ${scope}
        AND ${due} IS NULL AND ${started} <= ${cutoff}
        ${after ? sql.sql`AND (${started} > ${cursor} OR (${started} = ${cursor} AND ${col('id')} > ${after.id}))` : sql.empty}
        ORDER BY ${started}, ${col('id')} LIMIT ${take}`);
}

export async function readNextHostedRecoveryStartAfter(startedAfter: Date): Promise<Date | undefined> {
    const { sql, col, dialect, scope, due } = hostedReceiptSelection();
    const started = col('startedAt');
    const cutoff = dialect === 'sqlite' ? startedAfter.getTime() : startedAfter;
    const [row] = await db.$queryRaw<{ startedAt: Date }[]>(sql.sql`
        SELECT ${started} ${scope} AND ${due} IS NULL AND ${started} > ${cutoff}
        ORDER BY ${started} LIMIT 1`);
    return row?.startedAt;
}

function hostedProviderRetirementCause(row: DeploymentTransitionRow) {
    if (row.environment.projectSource.deletedAt) return 'source_unavailable';
    if (row.environment.deletedAt) return 'deployment_unavailable';
    if (row.targetLink.detachedAt || row.targetLink.deletedAt || row.environment.runtimeTargetLinkId !== row.targetLinkId) {
        return 'deployment_conflict';
    }
    return undefined;
}

export async function claimHostedProviderObservationInTx(tx: Tx, input: Readonly<{ deploymentId: string; environmentId: string;
    dueAtOrBefore: number; nextObservationAtMs: number }>) {
    await lockDeploymentEnvironmentInTx(tx, input.environmentId);
    const row = await readDeploymentTransitionRowInTx(tx, input);
    const isRunningObservation = row?.state === 'running' && !row.cancelRequestedAt;
    const isCancelObservation = row?.state === 'outcome_unknown' && row.cancelRequestedAt !== null;
    if (!row || row.environmentId !== input.environmentId || !row.requestedByAccountId
        || (!isRunningObservation && !isCancelObservation) || row.acceptedControllerMachineId) return null;
    const receipt = readHostedDeploymentReceipt(row.acceptedHostedOperation);
    if (!receipt?.pendingAtProvider || receipt.pendingAtProvider.nextObservationAtMs > input.dueAtOrBefore) return null;
    const retired = hostedProviderRetirementCause(row);
    if (retired) {
        await settleAdmittedHostedDeploymentInTx(tx, row.requestedByAccountId, row, receipt, { error: retired }, 'failed');
        return null;
    }
    const cancel = isCancelObservation && !receipt.pendingAtProvider.cancelDispatched;
    const pendingAtProvider = {
        ...receipt.pendingAtProvider,
        nextObservationAtMs: input.nextObservationAtMs,
        ...(cancel ? { cancelDispatched: true as const } : {}),
    };
    // Two Home workers defer the same due read before either contacts the Broker.
    // The receipt revision is reserved for the visible P40 transitions.
    await tx.deployment.update({ where: { id: row.id }, data: { acceptedHostedOperation: { ...receipt, pendingAtProvider } },
        select: { id: true } });
    const state = isCancelObservation ? 'outcome_unknown' : 'running';
    return { execution: authorizeHostedExecution({ ...row, requestedByAccountId: row.requestedByAccountId }, row.revision, state, receipt),
        brokerRequest: receipt.brokerEffect?.request,
        providerDeploymentId: pendingAtProvider.providerDeploymentId,
        cancel };
}

/** Extend the current observation's existing deadline only while its claim still owns that deadline. */
export async function deferHostedProviderObservationInTx(tx: Tx, execution: HostedDeploymentExecution,
    claimedDueAtMs: number, nextObservationAtMs: number,
) {
    await lockDeploymentEnvironmentInTx(tx, execution.environmentId);
    const row = await readDeploymentTransitionRowInTx(tx, execution);
    if (!hostedExecutions.has(execution) || !row || row.state !== execution.state
        || Boolean(row.cancelRequestedAt) !== (execution.state === 'outcome_unknown')
        || row.revision !== execution.revision || row.requestedByAccountId !== execution.requesterAccountId
        || row.actionOperationId !== execution.actionOperationId) return;
    const receipt = readHostedDeploymentReceipt(row.acceptedHostedOperation);
    const pending = receipt?.pendingAtProvider;
    if (!pending || pending.nextObservationAtMs !== claimedDueAtMs) return;
    await tx.deployment.update({ where: { id: row.id }, data: {
        acceptedHostedOperation: { ...receipt, pendingAtProvider: { ...pending, nextObservationAtMs } },
    }, select: { id: true } });
}

type HostedDeploymentSettlementState = 'succeeded' | 'failed' | 'cancelled' | 'running_unverified' | 'outcome_unknown';

export async function settleHostedDeploymentInTx(tx: Tx, execution: HostedDeploymentExecution, outcome: HostedDeploymentOutcome,
    state: HostedDeploymentSettlementState,
) {
    await lockDeploymentEnvironmentInTx(tx, execution.environmentId);
    const row = await readDeploymentTransitionRowInTx(tx, execution);
    if (!hostedExecutions.has(execution) || !row || row.state !== execution.state
        || Boolean(row.cancelRequestedAt) !== (execution.state === 'outcome_unknown')
        || row.revision !== execution.revision || row.requestedByAccountId !== execution.requesterAccountId
        || row.actionOperationId !== execution.actionOperationId) return;
    if (execution.receipt.pendingAtProvider) {
        const retired = hostedProviderRetirementCause(row);
        if (retired) {
            return await settleAdmittedHostedDeploymentInTx(tx, execution.requesterAccountId, row, execution.receipt,
                { error: retired }, 'failed');
        }
        if (execution.state === 'outcome_unknown' && (state === 'succeeded' || state === 'running_unverified')) {
            const newer = await tx.deployment.findFirst({ where: { targetLinkId: row.targetLinkId, id: { not: row.id },
                state: { not: DEPLOYMENT_SKIPPED_STATE_V1 },
                OR: [{ requestedAt: { gt: row.requestedAt } }, { requestedAt: row.requestedAt, id: { gt: row.id } }] }, select: { id: true } });
            if (newer) {
                return await settleAdmittedHostedDeploymentInTx(tx, execution.requesterAccountId, row, execution.receipt,
                    outcome, 'outcome_unknown');
            }
        }
        // Keep the provider's serving evidence without activating the newer Link revision.
        if (state === 'succeeded' && row.targetLink.revision !== execution.receipt.operation.operands.expectedTargetLinkRevision) {
            return await settleAdmittedHostedDeploymentInTx(tx, execution.requesterAccountId, row, execution.receipt,
                outcome, 'running_unverified');
        }
    }
    return await settleAdmittedHostedDeploymentInTx(tx, execution.requesterAccountId, row, execution.receipt, outcome, state);
}

export async function recoverStaleHostedDeploymentInTx(tx: Tx,
    input: Readonly<{ deploymentId: string; environmentId: string; startedAtOrBefore: Date }>,
) {
    await lockDeploymentEnvironmentInTx(tx, input.environmentId);
    const row = await readDeploymentTransitionRowInTx(tx, input);
    if (!row || row.state !== 'running' || row.acceptedControllerMachineId !== null
        || !row.startedAt || row.startedAt > input.startedAtOrBefore || !row.requestedByAccountId) return;
    const receipt = readHostedDeploymentReceipt(row.acceptedHostedOperation);
    if (!receipt || receipt.outcome || receipt.pendingAtProvider) return;
    // A provider write may already have taken effect. Restore the Environment's
    // ability to admit a new operation without resubmitting this one.
    await settleAdmittedHostedDeploymentInTx(tx, row.requestedByAccountId, row, receipt,
        { error: receipt.brokerEffect || receipt.brokerJob || receipt.brokerPush ? 'broker_operation_outcome_uncertain' : 'provider_outcome_unknown' }, 'outcome_unknown');
}

async function settleAdmittedHostedDeploymentInTx(tx: Tx, requesterAccountId: string, row: DeploymentTransitionRow,
    receipt: HostedDeploymentReceipt, outcome: HostedDeploymentOutcome, state: HostedDeploymentSettlementState,
) {
    const { pendingAtProvider, ...settled } = receipt;
    if (pendingAtProvider && 'error' in outcome) {
        outcome = { ...outcome, providerDeploymentId: pendingAtProvider.providerDeploymentId };
    }
    const operands = receipt.operation.operands;
    // A provider can acknowledge without confirming traffic. Only durable provider
    // confirmation activates the native target link.
    const committed = await transitionAdmittedDeploymentInTx(tx, requesterAccountId, row, {
        kind: 'settle', state, serverId: operands.serverId, environmentId: row.environmentId,
        deploymentId: row.id, actionOperationId: row.actionOperationId,
        expectedRevision: row.revision,
        ...(state === 'succeeded' ? { expectedTargetLinkRevision: operands.expectedTargetLinkRevision } : {}),
    }, { acceptedExecution: null, isController: true, hosted: { ...settled, outcome } });
    if (!committed.ok) throw new Error('Hosted deployment receipt transition refused');
    return committed.environmentRemoved === true;
}

/** Reconcile the receipt from a provider read without reclaiming its execution slot. */
export async function settleRecoveredHostedObservationInTx(tx: Tx, accountId: string,
    observed: Pick<DeploymentReceiptHeaderV1, 'id' | 'environmentId' | 'revision'>,
    result: Extract<HostedDeploymentOutcome, { result: unknown }>['result'],
) {
    await lockDeploymentEnvironmentInTx(tx, observed.environmentId);
    const row = await readDeploymentTransitionRowInTx(tx, { environmentId: observed.environmentId, deploymentId: observed.id });
    if (row?.state !== 'outcome_unknown' || row.revision !== observed.revision || !row.requestedByAccountId
        || hostedProviderRetirementCause(row)) return deploymentFailure('deployment_conflict');
    const receipt = readHostedDeploymentReceipt(row.acceptedHostedOperation);
    if (!receipt?.outcome) return deploymentFailure('deployment_conflict');
    const retainedId = readHostedProviderDeploymentId(receipt);
    if (retainedId && result.providerDeploymentId !== retainedId) return deploymentFailure('deployment_conflict');
    const state = deploymentInProgressStates().includes(result.state) ? 'outcome_unknown' : result.state;
    const { operands } = receipt.operation;
    return transitionAdmittedDeploymentInTx(tx, accountId, row, {
        kind: 'settle', state, serverId: operands.serverId, environmentId: row.environmentId,
        deploymentId: row.id, actionOperationId: row.actionOperationId, expectedRevision: row.revision,
        ...(state === 'succeeded' && row.targetLink.revision === operands.expectedTargetLinkRevision
            ? { expectedTargetLinkRevision: operands.expectedTargetLinkRevision } : {}),
    }, { acceptedExecution: null, isController: true, hosted: {
        ...receipt, outcome: { result },
    }, recoveringHostedObservation: true });
}
