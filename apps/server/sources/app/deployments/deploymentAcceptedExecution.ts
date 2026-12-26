import { activeWorkflowRunStates } from '@/app/workflows/workflowRunHeldByMachine';
import { DeploymentAcceptedExecutionV1Schema,
    type DeploymentAcceptedExecutionV1 } from '@happier-dev/protocol';
import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { FastifyRequest } from 'fastify';
import type { Tx } from '@/storage/inTx';
import { isPresentUserAuthTokenKind } from '@/app/api/utils/requirePresentUser';
import type { Prisma } from '@prisma/client';
import { deploymentFailure } from './deploymentAdmission';
import { deploymentOperationForRootActionV1, deploymentChildEffectActionIdForRootV1 } from '@happier-dev/protocol';
import { readTemplateDeploymentEnvironmentIdInTx, type DeploymentRolloutRecoveryAdmission } from './deploymentPreparationAuthorization';
import { readDeploymentReviewedChildV1 } from '@happier-dev/protocol/actions/specs/deploymentPreparationScope';
import { isDeploymentDomainAddActionIdV1, isDeploymentMembershipActionIdV1, DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1, DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1,
    DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1, DEPLOYMENT_RECEIPT_OBSERVE_ACTION_ID_V1, DEPLOYMENT_CANCEL_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { deploymentInProgressStates } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readDeploymentDatabaseReadAccessBindingChildV1 } from '@happier-dev/protocol/deployments/deploymentReadAdmissionV1';

type AcceptedIdentity = Omit<DeploymentAcceptedExecutionV1, 'v'>;
export type DeploymentReviewedChildAdmission = NonNullable<FastifyRequest['externalActionReviewedChildAdmission']>;
type AcceptedTarget = Readonly<{ sourceKind: string; targetKind: string }>;
type ReceiptCapture = Readonly<{
    acceptedControllerMachineId: string | null; acceptedControllerInstallationId: string | null;
    acceptedBuildMachineId: string | null; acceptedBuildInstallationId: string | null;
}>;
export type DeploymentReceiptContinuation = Readonly<{
    deploymentId: string; actionOperationId: string; environmentId: string; installationId: string;
    interruptedSettlement?: true;
    /** An observer's submitted settlement: a receipt already settled to exactly this state replays it. */
    observedSettlementState?: string;
    recoveryContentArtifactId?: string;
}>;
type AcceptedReceiptBinding = Pick<ExternalActionExecutionAuthorizationBindingV1, 'accountId' | 'machineId' | 'actionId' | 'requestId' | 'target'>
    & Partial<Pick<ExternalActionExecutionAuthorizationBindingV1, 'requestEnvelopeDigest' | 'installationId' | 'environmentId'
        | 'workflowActionOrigin' | 'deploymentPreparationAdmission' | 'deploymentObservationReceiptId' | 'deploymentStopReceipt'>>;

/** Builder custody belongs only to the persisted native own-server target. */
export function isOwnServerDeploymentTarget(target: AcceptedTarget): boolean {
    return target.sourceKind === 'host' && target.targetKind === 'ownServer';
}

/** Authentication retains the signed root while projecting its admitted effect. */
export function readDeploymentExecutionEffectFromRequest(request: FastifyRequest): Readonly<{
    binding: ExternalActionExecutionAuthorizationBindingV1; actionId: string;
    reviewedChild?: DeploymentReviewedChildAdmission;
}> | null {
    const binding = request.externalActionExecutionAuthorizationBinding;
    const actionId = request.externalActionEffectActionId;
    if (!request.externalActionExecutionAuthorized || request.externalActionDeploymentChildSigner || !binding || !actionId
        || request.externalActionRootActionId !== binding.actionId || request.externalActionExecutionMachineId !== binding.machineId) return null;
    const reviewed = request.externalActionReviewedChildAdmission;
    const rolloutRecoveryScope = request.externalActionRolloutRecoveryScope;
    return actionId === binding.actionId
        || actionId === `deployments.${deploymentOperationForRootActionV1(binding.actionId, binding.deploymentPreparationAdmission)}`
        || isDeploymentMembershipActionIdV1(binding.actionId, binding.deploymentPreparationAdmission) && isDeploymentDomainAddActionIdV1(actionId)
        || binding.actionId === 'deployments.environments.create' && reviewed?.actionId === actionId
            && (actionId === 'deployments.bindings.set' || actionId === 'deployments.domains.add' || actionId === DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1)
        || (binding.actionId === DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1 || binding.actionId === DEPLOYMENT_ENVIRONMENT_TELEMETRY_SET_ACTION_ID_V1)
            && actionId === DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1 && readDeploymentReviewedChildV1(binding, reviewed, actionId) !== undefined
        || actionId === DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1
            && readDeploymentDatabaseReadAccessBindingChildV1(binding, reviewed) !== undefined
        || actionId === 'deployments.rollback' && rolloutRecoveryScope !== undefined
        || reviewed !== undefined && isDeploymentDomainAddActionIdV1(reviewed.actionId) && actionId === reviewed.actionId
            && deploymentChildEffectActionIdForRootV1(binding.actionId, binding.deploymentPreparationAdmission, actionId) === actionId
        ? {
            binding, actionId,
            ...(reviewed?.actionId === actionId ? { reviewedChild: reviewed } : {}),
        } : null;
}

/** Only authentication can supply capture facts; the original root is never rewritten. */
export function readDeploymentExecutionBindingFromRequest(request: FastifyRequest): ExternalActionExecutionAuthorizationBindingV1 | null {
    return readDeploymentExecutionEffectFromRequest(request)?.binding ?? null;
}

/** A Session's signed request made with a person's sign-in: their App's, or the one the Home made for that computer. */
export function isPersonSessionExecutionBinding(binding: ExternalActionExecutionAuthorizationBindingV1): boolean {
    return 'authentication' in binding && isPresentUserAuthTokenKind(binding.authentication.kind)
        && binding.sessionActionOrigin !== undefined;
}

/** Bind the signed controller to this Environment before placement admission. */
export async function admitDeploymentAcceptedControllerInTx(tx: Tx, input: Readonly<{
    binding: ExternalActionExecutionAuthorizationBindingV1; actorAccountId: string; serverId: string;
    operation: 'deploy' | 'rollback' | 'promote' | 'teardown';
    rolloutRecovery?: DeploymentRolloutRecoveryAdmission;
    environment: Readonly<{ id: string; controllerMachineId: string | null }>;
}>) {
    const { binding, environment } = input;
    const operation = input.operation === 'rollback' && input.rolloutRecovery?.scope.environmentId === environment.id
        ? 'rollback' : deploymentOperationForRootActionV1(binding.actionId, binding.deploymentPreparationAdmission);
    if (binding.accountId !== input.actorAccountId || binding.serverIdentityId !== input.serverId
        || operation !== input.operation || binding.target.kind !== 'machine'
        || binding.target.machineId !== binding.machineId || binding.machineId !== environment.controllerMachineId
        || binding.environmentId !== undefined && binding.environmentId !== environment.id) {
        return deploymentFailure('deployment_access_denied');
    }
    if ((binding.actionId === 'deployments.templates.instantiate' || binding.actionId === 'deployments.environments.create')
        && await readTemplateDeploymentEnvironmentIdInTx(tx, binding) !== environment.id) return deploymentFailure('deployment_access_denied');
    return { ok: true as const, controller: { machineId: binding.machineId, installationId: binding.installationId } };
}

/** Accepted custody is independent of subsequent Environment edits and receipt replay. */
export function createDeploymentAcceptedExecution(identity: AcceptedIdentity): DeploymentAcceptedExecutionV1 {
    return DeploymentAcceptedExecutionV1Schema.parse({ v: 1, ...identity });
}

export function deploymentAcceptedExecutionColumns(capture: DeploymentAcceptedExecutionV1): ReceiptCapture {
    return { acceptedControllerMachineId: capture.controller.machineId, acceptedControllerInstallationId: capture.controller.installationId,
        acceptedBuildMachineId: capture.builder?.machineId ?? null, acceptedBuildInstallationId: capture.builder?.installationId ?? null };
}

function isValidDeploymentIdentifier(value: string | null): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= 128 && value.trim().length > 0;
}

/** Uncaptured history stays readable, but partial or malformed identities never become native authority. */
export function readDeploymentAcceptedExecution(row: ReceiptCapture): DeploymentAcceptedExecutionV1 | null {
    if ((row.acceptedBuildMachineId === null) !== (row.acceptedBuildInstallationId === null)) return null;
    if (!isValidDeploymentIdentifier(row.acceptedControllerMachineId)
        || !isValidDeploymentIdentifier(row.acceptedControllerInstallationId)) return null;
    if (row.acceptedBuildMachineId !== null) {
        if (!isValidDeploymentIdentifier(row.acceptedBuildMachineId)
            || !isValidDeploymentIdentifier(row.acceptedBuildInstallationId)) return null;
        return {
            v: 1,
            controller: { machineId: row.acceptedControllerMachineId, installationId: row.acceptedControllerInstallationId },
            builder: { machineId: row.acceptedBuildMachineId, installationId: row.acceptedBuildInstallationId },
        };
    }
    return {
        v: 1,
        controller: { machineId: row.acceptedControllerMachineId, installationId: row.acceptedControllerInstallationId },
    };
}

/** Captured receipt identity authorizes continuation, independently of the requester's current credential or membership. */
export async function readAcceptedDeploymentReceiptInTx(tx: Tx, binding: AcceptedReceiptBinding,
    continuation?: DeploymentReceiptContinuation, constraints: Prisma.DeploymentWhereInput = {},
) {
    if (binding.target.kind !== 'machine' || binding.target.machineId !== binding.machineId
        || !binding.requestEnvelopeDigest || !binding.installationId
        || continuation && (continuation.installationId !== binding.installationId
            || binding.environmentId !== undefined && binding.environmentId !== continuation.environmentId)) return null;
    const operation = deploymentOperationForRootActionV1(binding.actionId, binding.deploymentPreparationAdmission);
    const observing = binding.actionId === DEPLOYMENT_RECEIPT_OBSERVE_ACTION_ID_V1;
    const stopping = binding.actionId === DEPLOYMENT_CANCEL_ACTION_ID_V1;
    const receiptControl = observing || stopping;
    const selectedReceipt = observing ? binding.deploymentObservationReceiptId : binding.deploymentStopReceipt?.deploymentId;
    if (!operation && !receiptControl
        || stopping && (!continuation || selectedReceipt !== continuation.deploymentId)
        || observing && (!selectedReceipt || !binding.environmentId || continuation && selectedReceipt !== continuation.deploymentId)) return null;
    const observedState = continuation?.observedSettlementState;
    const originalRequest = continuation?.recoveryContentArtifactId
        ? { operation: 'rollback', acceptedRequestEnvelopeDigest: binding.requestEnvelopeDigest, contentArtifactId: continuation.recoveryContentArtifactId }
        : operation ? { operation, acceptedRequestEnvelopeDigest: binding.requestEnvelopeDigest } : {};
    if (binding.workflowActionOrigin && binding.workflowActionOrigin.requestId !== binding.requestId) return null;
    const workflowRun = binding.workflowActionOrigin ? {
        id: binding.workflowActionOrigin.runId, accountId: binding.accountId,
        state: { in: [...activeWorkflowRunStates, 'paused'] }, workflowCustodyState: 'pending',
        workflowAcceptedSnapshotEnvelope: { not: null },
    } satisfies Prisma.AutomationRunWhereInput : undefined;
    // An observer may spend captured installation custody on another requester's
    // receipt. Its Workflow belongs to the observer, not requestedByAccount.
    if (receiptControl && workflowRun && !await tx.automationRun.findFirst({ where: workflowRun, select: { id: true } })) return null;
    return await tx.deployment.findFirst({ where: { AND: [constraints, {
        ...(continuation ? { id: continuation.deploymentId, environmentId: continuation.environmentId,
            actionOperationId: continuation.actionOperationId }
            : observing ? { id: selectedReceipt, environmentId: binding.environmentId }
            : binding.environmentId ? { environmentId: binding.environmentId } : {}),
        // A fresh signed root can release its requester's interrupted slot on
        // the captured controller, without borrowing the old execution root.
        // Overlapping observers: the slower one reaches the transition owner's same-state replay, never another outcome.
        ...(stopping ? { cancelRequestedAt: { not: null }, targetLink: { sourceKind: 'plugin' },
            state: { in: ['outcome_unknown', ...(observedState ? [observedState] : [])] } }
            : observing ? { OR: [
            { state: { in: [...deploymentInProgressStates(),
                ...(observedState && observedState !== 'outcome_unknown' ? [observedState] : [])] } },
            { state: 'outcome_unknown', targetLink: { sourceKind: 'plugin' } },
        ] }
            : continuation?.interruptedSettlement && !continuation.recoveryContentArtifactId ? { OR: [
            originalRequest,
            { state: { in: deploymentInProgressStates() } },
        ] } : originalRequest),
        // Observation transitions with a continuation spend the installation's existing receipt custody;
        // read-only observation reads without a continuation remain bound to the requester.
        ...(!stopping && !(observing && continuation) ? { requestedByAccountId: binding.accountId } : {}),
        acceptedControllerMachineId: binding.machineId, acceptedControllerInstallationId: binding.installationId,
        // Keep the active-job lookup in this same query for Workflow roots.
        ...(workflowRun && !receiptControl ? { requestedByAccount: { automationRuns: { some: workflowRun } } } : {}),
    }] }, select: { id: true, environmentId: true, targetLinkId: true, operation: true, state: true, teardownProof: true,
        acceptedControllerMachineId: true, acceptedControllerInstallationId: true,
        acceptedBuildMachineId: true, acceptedBuildInstallationId: true } });
}

/** Boolean callers consume the same captured-receipt authority as typed continuations. */
export async function hasAcceptedDeploymentReceiptInTx(tx: Tx, binding: AcceptedReceiptBinding,
    continuation?: DeploymentReceiptContinuation, constraints: Prisma.DeploymentWhereInput = {},
): Promise<boolean> {
    return await readAcceptedDeploymentReceiptInTx(tx, binding, continuation, constraints) !== null;
}

export { deploymentInProgressStates } from '@happier-dev/protocol/deployments/deploymentActionsV1';
