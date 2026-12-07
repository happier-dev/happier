import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { DeploymentReceiptHeaderV1Schema, DeploymentReceiptResultV1Schema, DeploymentTeardownDispositionV1Schema, computeDeploymentTransitionRequestDigestV1,
    hasDeploymentReceiptContentV1, deploymentOperationForRootActionV1,
    selectDeploymentTeardownDomainScopeV1,
    type DeploymentDeployAdmissionInputV1, type DeploymentRollbackAdmissionInputV1, type DeploymentPromoteAdmissionInputV1, type DeploymentTeardownAdmissionInputV1, type DeploymentTransitionInputV1,
    type DeploymentCancelInputV1, type DeploymentCancelTransitionInputV1 } from '@happier-dev/protocol';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { DEPLOYMENT_SKIPPED_STATE_V1 } from '@happier-dev/protocol/deployments/deploymentStateV1';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { canTransitionDeploymentV1, isDeploymentSettledV1, isDeploymentRollbackSourceEligibleV1, DeploymentStateV1Schema, getDeploymentTargetLinkLineageV1 } from '@happier-dev/deployments/contracts/v1';
import { DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { afterTx, inTx, type Tx } from '@/storage/inTx';
import { db } from '@/storage/db';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { readProjectSourcesCustodyInTx, resolveProjectSourceAudienceInTx, resolveProjectSourceAudiencesInTx, sourceFromRow, sourceOwner } from '@/app/projects/sources/projectSourceService';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import { admitHostedIngressEventInTx } from '@/app/plans/accountPlanEntitlement';
import { disableDeploymentEnvironmentAutomationsInTx } from '@/app/automations/automationDeploymentEnvironment';
import { getActivePrismaRuntime } from '@/storage/prisma';
import { readTransactionDatabaseTime } from '@/storage/transactionDatabaseTime';
import { admitDeploymentMachinesInTx, deploymentFailure, canAdmitHostedDeployment, canDeployDeploymentEnvironment, canTeardownDeploymentEnvironment, projectDeploymentSourceAdmissionRead, type DeploymentAuthentication, type DeploymentFailure } from './deploymentAdmission';
import {
    capturePostgresDeploymentCreateContextInTx,
    capturePostgresDeploymentTransitionContextInTx,
    evaluateCapturedDeploymentContent,
    isPostgresDeploymentDialect,
    lockAndReadPostgresDeploymentEnvironmentInTx,
    resolveKnownPersonalSourceAudience,
} from './deploymentPg17Capture';
import { readCachedServerIdentityIdForHotPath } from '@/app/serverIdentity/serverIdentity';
import { deploymentIntentDigest, loadDeploymentEnvironmentInTx, loadDeploymentEnvironmentCustodyInTx, lockDeploymentEnvironmentInTx, lockDeploymentEnvironmentsInTx, updateDeploymentEnvironmentInTx,
    type AdmittedDeploymentEnvironment } from './deploymentEnvironmentService';
import type { DeploymentHostedDeployAdmissionInputV1, DeploymentHostedRollbackAdmissionInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { admitDeploymentStoredContentsInTx, createHostedDeploymentStoredContentInTx, deploymentContentReference, readPlainDeploymentReceiptContentInTx, updateDeploymentStoredContentInTx } from './deploymentStoredContent';
import { clearedDeploymentTelemetryPendingAssignment, publishDeploymentChangesInTx, publishDeploymentTelemetryMachinesInTx, publishDeploymentTelemetryOriginChangeInTx, readDeploymentTelemetryPublicationAccountIdsInTx, stampDeploymentTelemetryAssignmentInTx } from './deploymentPublication';
import { readDeploymentTargetsInTx } from './deploymentTargetLinkService';
import { readDeploymentDomainInventoryInTx, prepareDeploymentTeardownDomainsInTx } from './deploymentDomainService';
import { admitDeploymentPendingInTx } from './deploymentPendingService';
import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { admitDeploymentAcceptedControllerInTx, createDeploymentAcceptedExecution,
    deploymentAcceptedExecutionColumns, deploymentInProgressStates, isOwnServerDeploymentTarget, readDeploymentAcceptedExecution } from './deploymentAcceptedExecution';
import { readDeploymentTeardownSubjectsInTx } from './deploymentTeardownSubjects';
import type { ForwardManagedPluginWebhookOperation } from '@/app/api/socket/managedPluginWebhookDispatcher';
import { admitDeploymentTeardownEnvironmentRemovalInTx, removeAdmittedDeploymentEnvironmentInTx } from './deploymentDispositionService';
import { projectDeploymentReceiptActivityV1 } from '@happier-dev/deployments/contracts/v1';
import { deploymentTeardownMembershipAdmissionSchema, haveDeploymentMembershipRoutesInTx } from './deploymentMembershipService';
import { DEPLOYMENT_BACKUP_RESTORE_ACTION_ID_V1, DEPLOYMENT_RECEIPT_OBSERVE_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { prepareDeploymentAppMachineRevocationInTx } from './deploymentAppRevocation';
import { readDeploymentBindingSavedSecretRevisionsV1 } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import { projectDeploymentReceiptCompletionV1 } from '@happier-dev/protocol/plugins/events/hostReferencesV1';
import { publishHomeWorkerWake } from '@/app/workers/homeWorkerWake';
import { admitHostedDeploymentInTx, readHostedDeploymentReceipt, type HostedDeploymentOutcome, type HostedDeploymentReceipt } from './deploymentHostedOperation';
import { projectDeploymentReviewedCandidateV1 } from '@happier-dev/protocol/deployments/deploymentCandidatePublicationV1';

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
export function projectDeploymentReceiptHeader(row: DeploymentReceiptHeaderRow) {
    const acceptedExecution = readDeploymentAcceptedExecution(row);
    return DeploymentReceiptHeaderV1Schema.parse({
        v: 1, id: row.id, environmentId: row.environmentId, targetLinkId: row.targetLinkId, revision: row.revision,
        operation: row.operation, state: row.state, requestKey: row.requestKey, requestedByAccountId: row.requestedByAccountId,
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
    });
}

function receiptResult(row: Pick<Receipt, 'id' | 'environmentId' | 'revision' | 'state'>, environmentRevision: number, environmentRemoved = false) {
    const result = DeploymentReceiptResultV1Schema.parse({ ok: true, environmentId: row.environmentId, revision: environmentRevision,
        deploymentId: row.id, deploymentRevision: row.revision, state: row.state,
        ...(environmentRemoved ? { environmentRemoved: true } : {}) });
    if (!result.ok || !('deploymentId' in result)) throw new Error('Persisted deployment receipt has no receipt identity');
    return result;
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
) {
    await lockDeploymentEnvironmentInTx(tx, input.environmentId);
    const loaded = await loadDeploymentEnvironmentInTx(tx, actorAccountId, input.serverId, input.environmentId, authentication);
    if (!loaded.ok) return loaded;
    if (!canDeployDeploymentEnvironment(loaded.admission, loaded.row)) return deploymentFailure('deployment_access_denied');
    const row = await tx.deployment.findFirst({ where: { id: input.deploymentId, environmentId: loaded.row.id } });
    if (!row) return deploymentFailure('deployment_unavailable', { phase: 'deployment.cancel.receipt', causeKind: 'not_found' });
    if (row.cancelRequestedAt) {
        return receiptResult(row, loaded.row.revision);
    }
    if (row.revision !== input.expectedReceiptRevision) return deploymentFailure('deployment_conflict');
    const previousState = DeploymentStateV1Schema.parse(row.state);
    if (isDeploymentSettledV1(previousState)) return receiptResult(row, loaded.row.revision);
    if (!canTransitionDeploymentV1(previousState, 'outcome_unknown')) return deploymentFailure('deployment_conflict');
    const now = await readTransactionDatabaseTime(tx);
    const changed = await tx.deployment.updateMany({ where: { id: row.id, revision: input.expectedReceiptRevision },
        data: { cancelRequestedAt: now, state: 'outcome_unknown', revision: { increment: 1 } } });
    if (changed.count !== 1) throw new Error('Locked deployment receipt changed during cancellation');
    const current = { ...row, state: 'outcome_unknown', revision: row.revision + 1, cancelRequestedAt: now };
    // Wake the existing pending/controller readers. Protected member evidence,
    // membership and the last uniform receipt stay untouched.
    const accountIds = await resolveProjectSourceAudienceInTx(tx, [loaded.admission.source]);
    await publishDeploymentChangesInTx(tx, loaded.admission, loaded.row.id, loaded.row.revision, undefined, false, accountIds);
    await publishDeploymentChangesInTx(tx, loaded.admission, loaded.row.id, current.revision, current.id,
        !isDeepStrictEqual(projectDeploymentReceiptActivityV1(previousState),
            projectDeploymentReceiptActivityV1('outcome_unknown')), accountIds,
        projectDeploymentReceiptCompletionV1(previousState,
            { state: 'outcome_unknown', settledAt: current.settledAt, cancelRequestedAt: current.cancelRequestedAt },
            current.revision, now.getTime()),
        current.requestedByAccountId);
    if (row.acceptedHostedOperation) afterTx(tx, () => publishHomeWorkerWake('deployment'));
    onAccepted?.();
    return receiptResult(current, loaded.row.revision);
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
        for (const current of currentReceipts) {
            const custody = custodies.get(current.environment.projectSourceId);
            if (!custody) continue;
            const accountIds = audiencesBySourceId.get(current.environment.projectSourceId)!;
            if (current.environment.pendingDeployContent !== null) {
                await publishDeploymentChangesInTx(tx, custody, current.environmentId, current.environment.revision, undefined, false, accountIds);
            }
            const previous = DeploymentStateV1Schema.parse(current.state);
            const revision = current.revision + 1;
            const completion = projectDeploymentReceiptCompletionV1(previous, {
                state: 'outcome_unknown', settledAt: wentOfflineAt, cancelRequestedAt: null,
            }, revision, wentOfflineAt.getTime());
            await publishDeploymentChangesInTx(tx, custody, current.environmentId, revision, current.id, true, accountIds, completion,
                current.requestedByAccountId);
        }
    });
}

export function readDeploymentReceiptByRequestKeyInTx(tx: Tx, environmentId: string, requestKey: string) {
    return tx.deployment.findUnique({ where: { environmentId_requestKey: { environmentId, requestKey } } });
}

/** Admission reserves one Environment receipt slot; it never dispatches or observes an effect. */
export async function createDeploymentInTx(tx: Tx, actorAccountId: string,
    input: DeploymentDeployAdmissionInputV1 | DeploymentHostedDeployAdmissionInputV1 | DeploymentHostedRollbackAdmissionInputV1 | DeploymentRollbackAdmissionInputV1 | DeploymentPromoteAdmissionInputV1 | DeploymentTeardownAdmissionInputV1, operation: 'deploy' | 'rollback' | 'promote' | 'teardown',
    authentication: DeploymentAuthentication = {},
    executionBinding?: ExternalActionExecutionAuthorizationBindingV1,
    admitted?: { environment: AdmittedDeploymentEnvironment; repeatedReceipt: Receipt | null },
) {
    const prepared = 'contentArtifactId' in input ? input : null;
    const requestKey = input.requestKey ?? randomUUID();
    const rollbackOfDeploymentId = 'deploymentId' in input ? input.deploymentId : null;
    const reviewed = executionBinding?.deploymentCandidatePublication?.reviewed;
    const pendingInput = operation === 'deploy' && 'whenBusy' in input && input.whenBusy === 'supersede' ? input : undefined;

    let pg17: Awaited<ReturnType<typeof capturePostgresDeploymentCreateContextInTx>> | null = null;
    let loaded: Awaited<ReturnType<typeof loadDeploymentEnvironmentInTx>>;
    if (!admitted && isPostgresDeploymentDialect()) {
        const lockedEnv = await lockAndReadPostgresDeploymentEnvironmentInTx(tx, input.environmentId);
        if (!lockedEnv) {
            return deploymentFailure('deployment_unavailable', { phase: 'deployment.environment.load', causeKind: 'not_found' });
        }
        const cachedServerId = readCachedServerIdentityIdForHotPath(process.env);
        if (cachedServerId !== null && cachedServerId !== input.serverId) {
            return deploymentFailure('deployment_unavailable', { phase: 'deployment.source.admission.server', causeKind: 'server_mismatch' });
        }
        pg17 = await capturePostgresDeploymentCreateContextInTx(tx, {
            actorAccountId,
            environment: lockedEnv,
            requestKey,
            targetLinkId: input.targetLinkId,
            reviewedArtifactId: reviewed?.contentArtifactId,
            rollbackOfDeploymentId: operation === 'rollback' ? rollbackOfDeploymentId : null,
            receiptArtifactId: prepared?.contentArtifactId,
            includeEnvArtifact: Boolean(pendingInput?.pendingDeploy),
            authentication,
        });
        if (pg17.serverIdentity !== input.serverId) {
            return deploymentFailure('deployment_unavailable', { phase: 'deployment.source.admission.server', causeKind: 'server_mismatch' });
        }
        const source = projectDeploymentSourceAdmissionRead(pg17.sources.get(lockedEnv.projectSourceId));
        if (!source.ok) return source;
        loaded = { ok: true as const, row: pg17.environment, admission: source.admission };
    } else {
        if (!admitted) await lockDeploymentEnvironmentInTx(tx, input.environmentId);
        loaded = admitted?.environment ?? await loadDeploymentEnvironmentInTx(tx, actorAccountId, input.serverId, input.environmentId, authentication);
    }
    if (!loaded.ok) return loaded;
    if (!(operation === 'teardown' ? canTeardownDeploymentEnvironment(loaded.admission, loaded.row)
        : canDeployDeploymentEnvironment(loaded.admission, loaded.row))) return deploymentFailure('deployment_access_denied');
    const hosted = loaded.row.controllerMachineId === null;
    const hostedCredential = 'hostedCredential' in input ? input.hostedCredential : undefined;
    if (hosted) {
        const owner = loaded.admission.owner;
        // Only a signed Session execution can replace the present owner at this effect.
        const admittedSession = executionBinding && 'authentication' in executionBinding
            && executionBinding.authentication.kind === 'account' && executionBinding.sessionActionOrigin
            && executionBinding.accountId === actorAccountId && executionBinding.serverIdentityId === input.serverId
            && executionBinding.environmentId === input.environmentId
            && deploymentOperationForRootActionV1(executionBinding.actionId, executionBinding.deploymentPreparationAdmission) === operation;
        if (owner.kind !== 'account' || owner.accountId !== actorAccountId
            || !(executionBinding ? admittedSession : canAdmitHostedDeployment(owner, actorAccountId, authentication))) {
            return deploymentFailure('deployment_access_denied');
        }
        if (!hostedCredential) return deploymentFailure('unsupported_action');
    } else if (hostedCredential) {
        return deploymentFailure('unsupported_action');
    }
    if (!prepared && (!hosted || (operation !== 'deploy' && operation !== 'rollback'))) return deploymentFailure('unsupported_action');
    const authoredIntentDigest = prepared ? undefined : deploymentIntentDigest(input);
    const actionOperationId = input.actionOperationId ?? requestKey;
    const removeEnvironment = operation === 'teardown' && 'removeEnvironment' in input && input.removeEnvironment === true;
    if (removeEnvironment && !loaded.admission.canManage) return deploymentFailure('deployment_access_denied');
    const restoreBackupId = 'restoreBackupId' in input ? input.restoreBackupId ?? null : null;
    const promotedFromDeploymentId = 'sourceDeploymentId' in input ? input.sourceDeploymentId : null;
    const approvalProfileId = operation === 'deploy' && 'approvalProfileId' in input ? input.approvalProfileId ?? null : null;
    if (reviewed && (!prepared || !isDeepStrictEqual(projectDeploymentReviewedCandidateV1(prepared), reviewed))) {
        return deploymentFailure('deployment_conflict');
    }
    // Promotion checks the same key for source provenance under the destination lock.
    const repeated = admitted ? admitted.repeatedReceipt
        : pg17 ? pg17.repeated
        : await readDeploymentReceiptByRequestKeyInTx(tx, input.environmentId, requestKey);
    if (repeated) {
        // Artifact identity pins the prepared intent. Its head versions may have
        // advanced through this same receipt's signed stage writer.
        const hostedReceipt = readHostedDeploymentReceipt(repeated.acceptedHostedOperation);
        if (repeated.operation !== operation || repeated.targetLinkId !== input.targetLinkId
            || removeEnvironment !== DeploymentTeardownDispositionV1Schema.safeParse(repeated.teardownProof).success
            || (operation !== 'teardown' && (repeated.actionOperationId !== actionOperationId || repeated.requestedByAccountId !== actorAccountId))
            || (operation === 'deploy' && repeated.approvalProfileId !== approvalProfileId)
            || (prepared && repeated.contentArtifactId !== prepared.contentArtifactId)
            || hostedReceipt?.authoredIntentDigest !== authoredIntentDigest || repeated.rollbackOfDeploymentId !== rollbackOfDeploymentId
            || repeated.restoreBackupId !== restoreBackupId
            || repeated.promotedFromDeploymentId !== promotedFromDeploymentId
            || !isDeepStrictEqual(hostedReceipt?.credential, hostedCredential)) {
            return deploymentFailure('deployment_conflict');
        }
        return receiptResult(repeated, loaded.row.revision);
    }
    if (reviewed && (pg17 ? pg17.reviewedDuplicate
        : Boolean(await tx.deployment.findFirst({ where: { contentArtifactId: reviewed.contentArtifactId }, select: { id: true } })))) {
        return deploymentFailure('deployment_conflict');
    }
    const link = pg17
        ? pg17.link
        : await tx.deploymentTargetLink.findFirst({ where: { id: input.targetLinkId, environmentId: input.environmentId },
            include: { machines: { orderBy: { position: 'asc' } } } });
    // Retired associations still identify the exact retained native resources.
    if (!link || (prepared && link.revision !== prepared.expectedTargetLinkRevision)
        || link.deletedAt && !isRetainedTeardownTarget(operation, loaded.row, link)) return deploymentFailure('deployment_conflict');
    const requiresBuilder = operation !== 'teardown' && isOwnServerDeploymentTarget(link);
    const buildMachineId = requiresBuilder ? loaded.row.buildMachineId : null;
    const accepted = executionBinding && !hosted ? await admitDeploymentAcceptedControllerInTx(tx, {
        binding: executionBinding, actorAccountId, serverId: input.serverId, operation,
        environment: loaded.row,
    }) : null;
    if (accepted && !accepted.ok) return accepted;
    if (accepted && requiresBuilder && !buildMachineId) return deploymentFailure('deployment_access_denied');
    const busy = pg17
        ? (pg17.busyDeploymentId ? { id: pg17.busyDeploymentId } : null)
        : await tx.deployment.findFirst({ where: { environmentId: input.environmentId, state: { in: deploymentInProgressStates() } }, select: { id: true } });
    if (busy && !pendingInput) return { ok: false as const, error: 'deployment_in_progress' as const, deploymentId: busy.id,
        href: `/deployments/environments/${encodeURIComponent(input.environmentId)}/deployments/${encodeURIComponent(busy.id)}` };
    if ((prepared && !pendingInput && loaded.row.revision !== prepared.expectedRevision)
        || (operation !== 'teardown' && loaded.row.runtimeTargetLinkId !== input.targetLinkId)) return deploymentFailure('deployment_conflict');
    if (requiresBuilder && !buildMachineId) return deploymentFailure('deployment_conflict');
    const teardownMachines = 'machines' in input && input.machines ? input.machines : link.machines.map(member => member.machineId);
    const selectiveTeardown = operation === 'teardown' && isOwnServerDeploymentTarget(link)
        && loaded.row.runtimeTargetLinkId === link.id && teardownMachines.length < link.machines.length;
    if (operation === 'teardown' && teardownMachines.some(machineId => !link.machines.some(member => member.machineId === machineId))) {
        return deploymentFailure('deployment_conflict');
    }
    if (removeEnvironment) {
        if (link.machines.some(member => !teardownMachines.includes(member.machineId))) return deploymentFailure('deployment_conflict');
        const disposition = await admitDeploymentTeardownEnvironmentRemovalInTx(tx, { loaded, targetLinkId: link.id });
        if (disposition) return disposition;
    }
    let rollbackSource: Receipt | null = null;
    if (operation === 'rollback') {
        if (!rollbackOfDeploymentId) return deploymentFailure('deployment_invalid');
        const source = pg17 ? pg17.rollbackSource
            : await tx.deployment.findFirst({ where: { id: rollbackOfDeploymentId, environmentId: input.environmentId } });
        if (!source || !isDeploymentRollbackSourceEligibleV1(DeploymentStateV1Schema.parse(source.state))) return deploymentFailure('deployment_conflict');
        const lineageRows = pg17 ? pg17.lineageRows
            : await tx.deploymentTargetLink.findMany({ where: { environmentId: input.environmentId },
                select: { id: true, environmentId: true, predecessorTargetLinkId: true } });
        if (!getDeploymentTargetLinkLineageV1({ ...link, predecessorTargetLinkId: link.predecessorTargetLinkId ?? undefined },
            lineageRows.map(target => ({ ...target, predecessorTargetLinkId: target.predecessorTargetLinkId ?? undefined }))).has(source.targetLinkId)) {
            return deploymentFailure('deployment_conflict');
        }
        rollbackSource = source;
    }
    const hostedAdmission = hosted && 'hostedCredential' in input
        ? await admitHostedDeploymentInTx(tx, actorAccountId, { ...input, actionOperationId }, loaded, link, rollbackSource, authoredIntentDigest) : null;
    if (hostedAdmission && !hostedAdmission.ok) return hostedAdmission;
    const admittedMachines = await admitDeploymentMachinesInTx(tx, loaded.admission.owner, [
        ...(loaded.row.controllerMachineId ? [{ machineId: loaded.row.controllerMachineId,
            role: 'controller' as const, installationId: accepted?.controller.installationId }] : []),
        ...(buildMachineId ? [{ machineId: buildMachineId, role: 'build' as const }] : []),
        ...(link.machineId && link.installationId
            ? [{ machineId: link.machineId, installationId: link.installationId, role: 'target' as const }] : []),
        ...link.machines.filter(machine => operation !== 'teardown' || teardownMachines.includes(machine.machineId))
            .map(machine => ({ machineId: machine.machineId, installationId: machine.installationId, role: 'target' as const })),
    ], pg17?.preloadedMachines);
    if (!admittedMachines.ok) return admittedMachines;
    // Batch receipt + pending environment content admissions into one Artifact header read when pendingDeploy is set.
    let contentFailure: DeploymentFailure | null | undefined;
    let pendingModeFailure: DeploymentFailure | null | undefined;
    if (!hostedAdmission && prepared) {
        const rawSource = pg17?.sources.get(loaded.row.projectSourceId);
        const admittedSource = rawSource?.ok ? rawSource : null;
        const receiptEval = pg17 ? evaluateCapturedDeploymentContent({
            capture: pg17.receiptArtifact,
            actorAccountId,
            actorStatus: pg17.actorStatus,
            projectSourceId: loaded.row.projectSourceId,
            admittedSource,
            owner: loaded.admission.owner,
            reference: prepared,
            expectedStoredKind: DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
            access: 'write',
            preserveOwnerMode: true,
            ownerAccountAdminGrant: pg17.receiptOwnerAccountAdminGrant,
        }) : { status: 'fallback' as const };
        const pendingEval = pendingInput?.pendingDeploy
            ? (pg17 ? evaluateCapturedDeploymentContent({
                capture: pg17.envArtifact,
                actorAccountId,
                actorStatus: pg17.actorStatus,
                projectSourceId: loaded.row.projectSourceId,
                admittedSource,
                owner: loaded.admission.owner,
                reference: loaded.row,
                expectedStoredKind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
                access: 'read',
                pendingDeploy: pendingInput.pendingDeploy,
            }) : { status: 'fallback' as const })
            : null;
        if (receiptEval.status === 'fallback' || pendingEval?.status === 'fallback') {
            const contentAdmissions = await admitDeploymentStoredContentsInTx(tx, actorAccountId, loaded.admission.owner, [
                { reference: prepared, expectedStoredKind: DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, preserveOwnerMode: true },
                ...(pendingInput?.pendingDeploy ? [{
                    reference: loaded.row,
                    expectedStoredKind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
                    access: 'read' as const,
                    pendingDeploy: pendingInput.pendingDeploy,
                }] : []),
            ]);
            contentFailure = contentAdmissions[0];
            pendingModeFailure = contentAdmissions[1];
        } else {
            contentFailure = receiptEval.status === 'failure' ? receiptEval.failure : null;
            pendingModeFailure = pendingEval?.status === 'failure' ? pendingEval.failure : null;
        }
    }
    if (contentFailure) return contentFailure;
    let domainCollectorAudiences: ReadonlyMap<string, readonly string[]> | undefined;
    if (operation === 'teardown' && !selectiveTeardown) {
        const domains = await prepareDeploymentTeardownDomainsInTx(tx, actorAccountId, actionOperationId, loaded,
            executionBinding, selectDeploymentTeardownDomainScopeV1({ targetLinkId: input.targetLinkId, removeEnvironment }));
        if (!domains.ok) return domains.error === 'unsupported_action' ? retainedDomainTeardownFailure() : domains;
        domainCollectorAudiences = domains.collectorAudiences;
    }
    if (pendingModeFailure) return pendingModeFailure;
    let takePending = false;
    if (operation === 'deploy' && prepared) {
        const pending = await admitDeploymentPendingInTx(tx, loaded.row, prepared, !!busy, actorAccountId, executionBinding);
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
    const accountIds = (pg17
        ? resolveKnownPersonalSourceAudience(loaded.admission.source, loaded.admission.owner, actorAccountId, pg17.actorStatus === 'active')
        : undefined) ?? await resolveProjectSourceAudienceInTx(tx, [loaded.admission.source]);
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
    const content = hostedAdmission?.authoredContent
        ? await createHostedDeploymentStoredContentInTx(tx, actorAccountId, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1,
            hostedAdmission.authoredContent, 'Hosted Git deployment')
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
    const row = await tx.deployment.create({ data: {
        environmentId: loaded.row.id, targetLinkId: link.id, operation, state: 'queued', requestKey,
        requestedByAccountId: actorAccountId, actionOperationId,
        ...(acceptedExecution ? deploymentAcceptedExecutionColumns(acceptedExecution) : {}),
        ...(hostedAdmission ? { acceptedHostedOperation: hostedAdmission.receipt } : {}),
        acceptedRequestEnvelopeDigest: acceptedExecution ? executionBinding?.requestEnvelopeDigest ?? null : null,
        originRunId: acceptedExecution ? executionBinding?.workflowActionOrigin?.runId ?? null : null,
        approvalProfileId,
        ...(selectiveTeardown || removeEnvironment ? { teardownProof: {
            ...(selectiveTeardown ? { admittedMachines: link.machines.filter(member => teardownMachines.includes(member.machineId))
                .map(member => ({ machineId: member.machineId, installationId: member.installationId })) } : {}),
            ...(removeEnvironment ? { removeEnvironment: true } : {}),
        } } : {}),
        predecessorDeploymentId: link.activeDeploymentId, rollbackOfDeploymentId, restoreBackupId,
        ...(promotedFromDeploymentId ? { promotedFromDeploymentId } : {}), ...content,
    } });
    if (hostedAdmission) afterTx(tx, () => publishHomeWorkerWake('deployment'));
    await publishDeploymentTelemetryOriginChangeInTx(tx, accountIds, domainCollectorAudiences);
    await publishDeploymentChangesInTx(tx, loaded.admission, loaded.row.id, admittedRevision, undefined, false, accountIds);
    await publishDeploymentChangesInTx(tx, loaded.admission, loaded.row.id, row.revision, row.id, true, accountIds);
    return receiptResult(row, admittedRevision);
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
    if (input.kind === 'cancel') return requestCancelDeploymentInTx(tx, actorAccountId, input, authentication, onStopAccepted);
    await lockDeploymentEnvironmentInTx(tx, input.environmentId);
    let row: DeploymentTransitionRow | null;
    let machine: Readonly<{
        installationId: string | null;
        installationPublicKey: Uint8Array | null;
        revokedAt: Date | null;
        replacedByMachineId: string | null;
    }> | null;
    let pg17Transition: Readonly<{ now: Date; serverIdentity: string | null; ownerAccountActive: boolean }> | undefined;
    if (isPostgresDeploymentDialect()) {
        const captured = await capturePostgresDeploymentTransitionContextInTx(tx, {
            deploymentId: input.deploymentId,
            environmentId: input.environmentId,
            machineId: input.machineId,
        });
        row = captured.row;
        machine = captured.machine;
        pg17Transition = {
            now: captured.now,
            serverIdentity: captured.serverIdentity,
            ownerAccountActive: captured.ownerAccountActive,
        };
    } else {
        row = await readDeploymentTransitionRowInTx(tx, input);
        machine = row ? await tx.machine.findUnique({ where: { id: input.machineId },
            select: { installationId: true, installationPublicKey: true, revokedAt: true, replacedByMachineId: true } }) : null;
    }
    if (!row || row.actionOperationId !== input.actionOperationId) return deploymentFailure('deployment_unavailable', { phase: 'deployment.transition.receipt', causeKind: row ? 'access_denied' : 'not_found' });
    const acceptedExecution = readDeploymentAcceptedExecution(row);
    if (!acceptedExecution) return deploymentFailure('deployment_access_denied');
    const link = row.targetLink;
    if (link.environmentId !== input.environmentId) return deploymentFailure('deployment_conflict');
    const isMember = link.machines.some(member => member.machineId === input.machineId && member.installationId === input.installationId);
    const isController = acceptedExecution.controller.machineId === input.machineId
        && acceptedExecution.controller.installationId === input.installationId;
    const isBuilder = acceptedExecution.builder?.machineId === input.machineId
        && acceptedExecution.builder.installationId === input.installationId;
    // The signature binds the admitted requester, not the Machine custodian.
    if (!machine || machine.revokedAt || machine.replacedByMachineId
        || machine.installationId !== input.installationId || !machine.installationPublicKey
        || (!isMember && !isController && !isBuilder)) {
        return deploymentFailure('deployment_access_denied');
    }
    const { proof, ...body } = input;
    if (!verifyMachineInstallationProof({ payload: { version: 1, machineId: input.machineId, installationId: input.installationId,
        accountId: actorAccountId, deploymentTransition: { serverId: input.serverId, environmentId: input.environmentId,
            deploymentId: row.id, actionOperationId: row.actionOperationId, expectedRevision: input.expectedRevision,
            requestBodyDigest: computeDeploymentTransitionRequestDigestV1(body) } }, proof,
        publicKey: machine.installationPublicKey })) return deploymentFailure('deployment_access_denied');
    return await transitionAdmittedDeploymentInTx(tx, actorAccountId, row, input, {
        acceptedExecution, isController, isMember, authentication, executionBinding, forwardManagedWebhook, pg17Transition,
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
        pg17Transition?: Readonly<{ now: Date; serverIdentity: string | null; ownerAccountActive: boolean }>;
    }>,
) {
    const { acceptedExecution, isController, isMember, authentication, executionBinding, forwardManagedWebhook, hosted, pg17Transition } = authority;
    const removeEnvironment = row.operation === 'teardown' && DeploymentTeardownDispositionV1Schema.safeParse(row.teardownProof).success;
    const removedReplay = removeEnvironment && row.state === 'succeeded' && input.state === 'succeeded';
    const link = row.targetLink.environmentId === input.environmentId ? row.targetLink : null;
    if (!link) return deploymentFailure('deployment_conflict');
    // The signed captured role owns this admitted receipt write. Grant withdrawal
    // takes effect at the next admission, without stranding its running receipt.
    const currentServerId = pg17Transition ? pg17Transition.serverIdentity : await readCurrentServerIdentityId(process.env, tx);
    if (currentServerId !== input.serverId) {
        return deploymentFailure('deployment_unavailable', { phase: 'deployment.environment.custody.server', causeKind: 'server_mismatch' });
    }
    if (row.environment.deletedAt && row.operation !== 'teardown') {
        return deploymentFailure('deployment_unavailable', { phase: 'deployment.environment.custody.load', causeKind: 'already_deleted' });
    }
    const parsedSource = sourceFromRow(row.environment.projectSource);
    if (!parsedSource.success) {
        return deploymentFailure('deployment_unavailable', { phase: 'deployment.environment.custody.source', causeKind: 'binding_missing' });
    }
    const loaded = { ok: true as const, row: row.environment, source: parsedSource.data, owner: sourceOwner(parsedSource.data) };
    if ((link.deletedAt || link.detachedAt) && !isRetainedTeardownTarget(row.operation, loaded.row, link)
        && !removedReplay) return deploymentFailure('deployment_conflict');
    if (row.operation !== 'teardown' && loaded.row.runtimeTargetLinkId !== link.id) return deploymentFailure('deployment_conflict');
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
        const accountIds = pg17Transition && loaded.owner.kind === 'account' && loaded.source.audience.length === 0
        ? (pg17Transition.ownerAccountActive ? [loaded.owner.accountId] : [])
        : await resolveProjectSourceAudienceInTx(tx, [loaded.source]);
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
    // Member/build daemons publish child evidence only. The captured controller
    // alone settles the aggregate or changes uniform/resource custody.
    if (!isController) {
        if (input.kind !== 'stage' || input.state !== 'running' || input.expectedTargetLinkRevision !== undefined || input.teardownProof) {
            return deploymentFailure('deployment_access_denied');
        }
        if (row.state !== 'running' || row.cancelRequestedAt || row.revision !== input.expectedRevision) {
            return deploymentFailure('deployment_conflict');
        }
    }
    // A replay consumes the committed terminal result; it never reapplies submitted content or activation.
    if (row.state === input.state && isDeploymentSettledV1(input.state)) {
        if (input.contentArtifactId !== undefined && input.contentArtifactId !== row.contentArtifactId) return deploymentFailure('deployment_conflict');
        return receiptResult(row, loaded.row.revision, removedReplay && loaded.row.deletedAt !== null);
    }
    let nextContent = transitionContentReference(row, input);
    if (!nextContent) return deploymentFailure('deployment_conflict');
    if (!input.contentUpdate && row.state === input.state) return receiptResult(row, loaded.row.revision);
    const observing = executionBinding?.actionId === DEPLOYMENT_RECEIPT_OBSERVE_ACTION_ID_V1;
    const stopping = executionBinding?.actionId === 'deployments.cancel'
        && executionBinding.deploymentStopReceipt?.deploymentId === row.id && row.cancelRequestedAt !== null;
    // A read-only observer may recover captured provider history, but never
    // reacquires its released effect slot or supersedes a newer target receipt.
    const observedSettlement = (observing || stopping) && link.sourceKind === 'plugin' && row.state === 'outcome_unknown'
        && input.kind === 'settle' && (input.state === 'succeeded' || input.state === 'running_unverified');
    const resumedTeardown = !observing && row.operation === 'teardown' && (row.state === 'failed' || row.state === 'outcome_unknown')
        && input.state === 'running' && !row.cancelRequestedAt;
    // An exact platform observer can confirm the provider finished before Stop took effect.
    // Receipt and Link CAS and the newer-receipt guard still own serving publication.
    const confirmedLateStop = observedSettlement && row.operation === 'deploy' && input.state === 'succeeded';
    if (row.cancelRequestedAt && !confirmedLateStop
        && (input.state === 'queued' || input.state === 'running' || input.state === 'succeeded' || input.state === 'running_unverified')) {
        return deploymentFailure('deployment_conflict');
    }
    if (row.revision !== input.expectedRevision || (!resumedTeardown && !observedSettlement && (!canTransitionDeploymentV1(DeploymentStateV1Schema.parse(row.state), input.state)
        || isDeploymentSettledV1(DeploymentStateV1Schema.parse(row.state))))) return deploymentFailure('deployment_conflict');
    if (observedSettlement || row.operation === 'teardown' && (input.state === 'running' || input.teardownProof)) {
        const newer = await tx.deployment.findFirst({ where: { targetLinkId: link.id, id: { not: row.id },
            state: { not: DEPLOYMENT_SKIPPED_STATE_V1 },
            OR: [{ requestedAt: { gt: row.requestedAt } }, { requestedAt: row.requestedAt, id: { gt: row.id } }] }, select: { id: true } });
        if (newer) return deploymentFailure('deployment_conflict');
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
    } else if (input.teardownProof || ((input.state === 'succeeded' || input.state === 'running_unverified' && !hosted) && input.expectedTargetLinkRevision === undefined)) return deploymentFailure('deployment_conflict');
    if (resumedTeardown) {
        const busy = await tx.deployment.findFirst({ where: { environmentId: row.environmentId, id: { not: row.id }, state: { in: deploymentInProgressStates() } }, select: { id: true } });
        if (busy) return { ok: false as const, error: 'deployment_in_progress' as const, deploymentId: busy.id,
            href: `/deployments/environments/${encodeURIComponent(row.environmentId)}/deployments/${encodeURIComponent(busy.id)}` };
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
    const accountIds = pg17Transition && loaded.owner.kind === 'account' && loaded.source.audience.length === 0
        ? (pg17Transition.ownerAccountActive ? [loaded.owner.accountId] : [])
        : await resolveProjectSourceAudienceInTx(tx, [loaded.source]);
    const revokeAppMachines = input.teardownProof ? await prepareDeploymentAppMachineRevocationInTx(tx, {
        environmentId: loaded.row.id,
        ...(!removeEnvironment ? { targetLinkId: link.id,
            ...(!completeTeardown ? { removedMachines: input.teardownProof.machines } : {}) } : {}),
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
    // Serving activation uses Home's acknowledged Vercel revision or the native executor's delivery.
    const deliveredTelemetry = pendingVercelTelemetry ?? ( input.kind === 'settle' && row.operation !== 'teardown'
        && (input.state === 'succeeded' || input.state === 'running_unverified')
        && input.telemetryMachineId && input.telemetryMachineId === loaded.row.telemetryMachineId
        && input.telemetryTokenHash && input.telemetryTokenHash !== loaded.row.telemetryTokenHash
        ? { machineId: input.telemetryMachineId, tokenHash: input.telemetryTokenHash } : null);
    const now = pg17Transition?.now ?? await readTransactionDatabaseTime(tx);
    let contentUpdate = input.contentUpdate;
    if (hosted?.outcome) {
        const opened = await readPlainDeploymentReceiptContentInTx(tx, actorAccountId, loaded.owner, nextContent);
        const content = opened.ok ? opened.content : null;
        if (content?.platform) {
            const result = 'result' in hosted.outcome ? hosted.outcome.result : null;
            const observation = { ...result, v: 1 as const, state: input.state, observedAtMs: result?.observedAtMs ?? now.getTime() };
            const failureCause = result?.failureCause;
            const failure = 'error' in hosted.outcome ? { phase: 'observe', code: hosted.outcome.error }
                : failureCause || input.state === 'failed' ? { phase: 'observe', code: failureCause?.errorCode ?? 'deployment_failed', failureCause }
                : undefined;
            contentUpdate = { expectedBodyVersion: nextContent.contentBodyVersion,
                body: encodePlainArtifactStoredContent({ body: JSON.stringify({ ...content, failure,
                    steps: result?.steps ?? content.steps, platform: { ...content.platform, observation } }) }) };
        }
    }
    let telemetryPublicationAccountIds: readonly string[] | undefined;
    if (contentUpdate) {
        telemetryPublicationAccountIds = deliveredTelemetry
            ? await readDeploymentTelemetryPublicationAccountIdsInTx(tx, [deliveredTelemetry.machineId]) : [];
        const updated = await updateDeploymentStoredContentInTx(tx, actorAccountId, loaded, nextContent, contentUpdate,
            DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, telemetryPublicationAccountIds, accountIds,
            hosted?.outcome ? true : undefined);
        if (!updated.ok) return updated;
        nextContent = updated.reference;
    }
    const settledAt = isDeploymentSettledV1(input.state) ? now : null;
    const changed = await tx.deployment.updateMany({ where: { id: row.id, revision: input.expectedRevision }, data: {
        state: input.state, revision: { increment: 1 }, ...nextContent,
        ...(hosted ? { acceptedHostedOperation: hosted } : {}),
        ...(input.teardownProof ? { teardownProof: { ...input.teardownProof, ...(removeEnvironment ? { removeEnvironment: true } : {}) } } : {}),
        ...(input.state === 'running' && !row.startedAt ? { startedAt: now } : {}),
        ...(settledAt ? { settledAt } : {}),
        ...(resumedTeardown ? { settledAt: null } : {}),
    } });
    if (changed.count !== 1) throw new Error('Locked deployment receipt changed during transition');
    if (deliveredTelemetry) {
        await stampDeploymentTelemetryAssignmentInTx(tx, loaded.row.id, deliveredTelemetry, undefined,
            pendingVercelTelemetry ? { clearPending: true } : undefined);
        await publishDeploymentTelemetryMachinesInTx(tx, [deliveredTelemetry.machineId],
            telemetryPublicationAccountIds ? new Map([[deliveredTelemetry.machineId, telemetryPublicationAccountIds]]) : undefined);
    }
    if (input.expectedTargetLinkRevision !== undefined) {
        await tx.deploymentTargetLink.update({ where: { id: link.id }, data: { activeDeploymentId: input.servingDeploymentId ?? row.id, state: 'deployed', revision: { increment: 1 } } });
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
            state: input.teardownProof.retainedProviderResource ? 'provisioned' : 'configured', revision: { increment: 1 } } });
        if (removeEnvironment) {
            environmentRevision = await removeAdmittedDeploymentEnvironmentInTx(tx, { environment: loaded.row,
                source: loaded.source, now, knownAccountIds: accountIds, revokeAppMachines, forwardManagedWebhook });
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
    const deploymentRevision = input.expectedRevision + 1;
    const previousState = DeploymentStateV1Schema.parse(row.state);
    await publishDeploymentChangesInTx(tx, loaded, loaded.row.id, deploymentRevision, row.id,
        !isDeepStrictEqual(projectDeploymentReceiptActivityV1(previousState),
            projectDeploymentReceiptActivityV1(input.state)), accountIds,
        projectDeploymentReceiptCompletionV1(previousState,
            { state: input.state, settledAt, cancelRequestedAt: row.cancelRequestedAt },
            deploymentRevision, now.getTime()),
        row.requestedByAccountId);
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
    receipt: HostedDeploymentReceipt;
}>;

export async function claimHostedDeploymentInTx(tx: Tx, input: Readonly<{ deploymentId: string; environmentId: string }>) {
    await lockDeploymentEnvironmentInTx(tx, input.environmentId);
    const row = await readDeploymentTransitionRowInTx(tx, input);
    if (!row || !row.requestedByAccountId || row.state !== 'queued' || row.cancelRequestedAt) return null;
    const receipt = readHostedDeploymentReceipt(row.acceptedHostedOperation);
    if (!receipt || receipt.outcome || row.acceptedControllerMachineId
        || receipt.operation.role !== row.operation || receipt.operation.operands.environmentId !== row.environmentId
        || receipt.operation.operands.actionOperationId !== row.actionOperationId
        || receipt.operation.operands.targetLinkId !== row.targetLinkId) return null;
    const result = await transitionAdmittedDeploymentInTx(tx, row.requestedByAccountId, row, {
        kind: 'stage', state: 'running', ...input, serverId: receipt.operation.operands.serverId,
        expectedRevision: row.revision, actionOperationId: row.actionOperationId,
    }, { acceptedExecution: null, isController: true });
    if (!result.ok) return null;
    const execution = Object.freeze({
        [hostedExecutionAdmission]: true, environmentId: row.environmentId, deploymentId: row.id,
        requesterAccountId: row.requestedByAccountId, actionOperationId: row.actionOperationId,
        revision: result.deploymentRevision, receipt,
    } satisfies HostedDeploymentExecution);
    hostedExecutions.add(execution);
    return execution;
}

export function isHostedDeploymentExecution(value: unknown): value is HostedDeploymentExecution {
    return typeof value === 'object' && value !== null && hostedExecutions.has(value);
}

export async function isHostedDeploymentExecutionActiveInTx(tx: Tx, execution: HostedDeploymentExecution): Promise<boolean> {
    return Boolean(await readActiveHostedDeploymentInTx(tx, execution));
}

async function readActiveHostedDeploymentInTx(tx: Tx, execution: HostedDeploymentExecution) {
    if (!hostedExecutions.has(execution)) return null;
    return await tx.deployment.findFirst({ where: {
        id: execution.deploymentId, environmentId: execution.environmentId,
        requestedByAccountId: execution.requesterAccountId, actionOperationId: execution.actionOperationId,
        revision: execution.revision, state: 'running', cancelRequestedAt: null,
    }, select: { acceptedHostedOperation: true } });
}

export async function readActiveHostedDeploymentCredentialInTx(tx: Tx, execution: HostedDeploymentExecution) {
    const row = await readActiveHostedDeploymentInTx(tx, execution);
    return readHostedDeploymentReceipt(row?.acceptedHostedOperation)?.credential ?? null;
}

type HostedDeploymentSettlementState = 'succeeded' | 'failed' | 'cancelled' | 'running_unverified' | 'outcome_unknown';

export async function settleHostedDeploymentInTx(tx: Tx, execution: HostedDeploymentExecution, outcome: HostedDeploymentOutcome,
    state: HostedDeploymentSettlementState,
) {
    await lockDeploymentEnvironmentInTx(tx, execution.environmentId);
    const row = await readDeploymentTransitionRowInTx(tx, execution);
    if (!hostedExecutions.has(execution) || !row || row.state !== 'running' || row.cancelRequestedAt
        || row.revision !== execution.revision || row.requestedByAccountId !== execution.requesterAccountId
        || row.actionOperationId !== execution.actionOperationId) return;
    await settleAdmittedHostedDeploymentInTx(tx, execution.requesterAccountId, row, execution.receipt, outcome, state);
}

export async function recoverStaleHostedDeploymentInTx(tx: Tx,
    input: Readonly<{ deploymentId: string; environmentId: string; startedAtOrBefore: Date }>,
) {
    await lockDeploymentEnvironmentInTx(tx, input.environmentId);
    const row = await readDeploymentTransitionRowInTx(tx, input);
    if (!row || row.state !== 'running' || row.acceptedControllerMachineId !== null
        || !row.startedAt || row.startedAt > input.startedAtOrBefore || !row.requestedByAccountId) return;
    const receipt = readHostedDeploymentReceipt(row.acceptedHostedOperation);
    if (!receipt || receipt.outcome) return;
    // A provider write may already have taken effect. Restore the Environment's
    // ability to admit a new operation without resubmitting this one.
    await settleAdmittedHostedDeploymentInTx(tx, row.requestedByAccountId, row, receipt,
        { error: 'provider_outcome_unknown' }, 'outcome_unknown');
}

async function settleAdmittedHostedDeploymentInTx(tx: Tx, requesterAccountId: string, row: DeploymentTransitionRow,
    receipt: HostedDeploymentReceipt, outcome: HostedDeploymentOutcome, state: HostedDeploymentSettlementState,
) {
    const operands = receipt.operation.operands;
    // A provider can acknowledge without confirming traffic. Only durable provider
    // confirmation activates the native target link.
    const committed = await transitionAdmittedDeploymentInTx(tx, requesterAccountId, row, {
        kind: 'settle', state, serverId: operands.serverId, environmentId: row.environmentId,
        deploymentId: row.id, actionOperationId: row.actionOperationId,
        expectedRevision: row.revision,
        ...(state === 'succeeded' ? { expectedTargetLinkRevision: operands.expectedTargetLinkRevision } : {}),
    }, { acceptedExecution: null, isController: true, hosted: { ...receipt, outcome } });
    if (!committed.ok) throw new Error('Hosted deployment receipt transition refused');
}
