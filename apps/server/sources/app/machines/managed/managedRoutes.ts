import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { enrollManagedBrokerRental, ManagedBrokerRentalRefusal } from './managedBrokerRental';
import { createRequestAbortSignal } from '@/app/api/utils/createRequestAbortSignal';
import { randomBytes } from 'node:crypto';
import { sealTerminalProvisioningV3TokenOnlyPayload } from '@happier-dev/protocol/crypto/terminalProvisioningV2';
import { readScheduledEnrollmentRefusalInTx, retireScheduledEnrollmentInTx } from './managedScheduledEnrollment';
import { MACHINE_REPAIR_SETUP_PATH_V1, MachineRepairSetupRequestV1Schema, MachineRepairPrepareResponseV1Schema,
    MachineRepairCompleteResponseV1Schema } from '@happier-dev/protocol/machines/managed/repairCredentialV1';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { beginManagedRepairSetup, finishManagedRepairSetup } from './managedRepairCustody';
import { normalizeManagedRepairAddress } from './runManagedRepairSsh';
import { projectMachineInstallationRecipient } from '@/app/machines/installationProof';
import type { Prisma } from '@prisma/client';
import { decodeBase64, encodeBase64, encodeHex } from 'privacy-kit';
import { decodeMachineStoredContent } from '@/storage/sessionMachineStoredContent';
import { readManagedCreationBirthInTx, settleManagedHomeCreationInTx } from './managedCreationBirth';
import { MANAGED_HOME_CREATION_PATH_V1, ManagedHomeCreationInputV1Schema, ManagedHomeCreationOutputV1Schema } from '@happier-dev/protocol/machines/managed/homeCreationV1';
import { authorizeComputeAdministrationInTx } from '@/app/sandboxes/homeComputeAdministration';
import { deleteHomeComputeInventoryResource } from '@/app/sandboxes/homeComputeInventory';
import { readRequestHomeEnvAndSettingsRevision } from '@/app/home/settings/requestHomeEnv';
import { ManagedErrorV1Schema, ManagedInventoryDeleteRequestV1Schema, ManagedInventoryDeleteOutputV1Schema, ManagedAcquireInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ManagedMachinePresetStoredContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { isMachineCliSignIn, MANAGED_PAIRING_SIGN_IN_METHOD } from '@/app/auth/accountSignIns';
import { readCurrentPairingBinding } from '@/app/auth/managedTerminalEnrollment';
import { readSessionPresetControllerV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { HOSTED_TERMS_OPT_IN_CONTEXTS_HEADER } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { HostedTermsOptInRequiredError } from '@/app/legal/termsAcceptance';
import { isSessionSpawnNewActionIdV1, getManagedBoundSetupReportActionIdsV1, SESSION_HANDOFF_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionRetainedWorkflowRootV1Schema, projectExternalActionEncryptionBindingV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { ManagedControllerResizeReportV1Schema, ManagedGetBatchInputV1Schema, ManagedGetBatchOutputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { reportManagedResize } from './managedMutations';
import { canTakeManagedWakeInTx, matchesManagedWakeTakeoverTarget } from './managedWakeTakeover';
import { isManagedEnrollmentRecoveryChildV1, MANAGED_ACQUIRE_ACTION_ID_V1, MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1, MANAGED_CANCEL_ACTION_ID_V1, MANAGED_DELETE_ACTION_ID_V1, MANAGED_EXEC_ACTION_ID_V1, MANAGED_INSPECT_ACTION_ID_V1, MANAGED_POWER_SET_ACTION_ID_V1, MANAGED_REBUILD_ACTION_ID_V1, MANAGED_RESIZE_ACTION_ID_V1, MANAGED_HTTP_EFFECT_ACTION_IDS_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import type { FastifyRequest, FastifyReply } from "fastify";
import { z } from 'zod/mini';
import type { Fastify } from "@/app/api/types";
import { resolveMachineAdmissionInTx, resolveEffectiveMachineRoleInTx } from '@/app/machines/machineAccess';
import { computeExternalActionRequestEnvelopeDigestV1, isExternalActionAuthorizationBoundToEnvelope } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { readExternalActionManagedAcquireAdmission } from '@/app/auth/externalActionManagedAdmission';
import { refuseExternalActionExecutionRequest } from '@/app/auth/externalActionExecutionAuthorization';
import { readManagedGuestLookupMachineId } from '@/app/auth/externalActionManagedSessionPurpose';
import { ManagedAdmissionInputV1Schema, ManagedControllerCurrentnessV1Schema, ManagedControllerCurrentInputV1Schema, ManagedControllerReportV1Schema, ManagedEnrollmentCorrelationV1Schema, ManagedControllerContextInputV1Schema, ManagedControllerContextOutputV1Schema, ManagedBootstrapCredentialCreateV1Schema, ManagedControllerSubmitInputV1Schema, ManagedControllerMachineOutputV1Schema, resolveManagedAcquireReviewV1, ManagedMachineActionInputSchemasV1, ManagedMachineActionOutputSchemasV1, managedMachineActionEndpointPathV1, ManagedControlAdmissionInputV1Schema, ManagedControllerIntentReportV1Schema, MachineSetupResolveInputV1Schema, MachineSetupResolveResultV1Schema, MachineSetupReportInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ManagedWakeTargetsReadRequestV1Schema, ManagedWakeTargetsReadResultV1Schema } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import { ManagedPolicyAdmissionInputV1Schema, ManagedPolicyAdmissionOutputV1Schema, MANAGED_PENDING_ACQUISITIONS_HEADER_V1, MANAGED_POLICY_PROOF_HEADER, decodeManagedPolicyProofV1, isManagedCreationCleanupV1, managedPolicyDigestV1, managedPolicyPurposeDigestV1, ManagedPolicyCensusInputV1Schema, ManagedPolicyCensusOutputV1Schema, ManagedPresetRunBindInputV1Schema, ManagedPresetRunBindOutputV1Schema, MANAGED_CONTROLLER_STOPPED_OBSERVATION_PATH_V1, ManagedControllerStoppedObservationV1Schema, ManagedControllerStoppedObservationOutputV1Schema } from '@happier-dev/protocol/machines/managed/managedPolicyV1';
import { ManagedPendingActivationFailureRequestV1Schema, PendingActivationFailureResponseV1Schema } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { readTeamOperationAuthenticationFromRequest } from "@/app/teams/actorContext";
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import { prepareWorkflowRunLifecyclePoolSelections } from '@/app/automations/automationRunLifecycleAdmission';
import { cancelWorkflowRun, WorkflowRunServiceError } from '@/app/workflows/workflowRunService';
import { admitManagedAcquire, workflowRunSandboxClaimWhere } from "./managedAcquire";
import { readPluginInstallationPublisherHeaderValue } from '@/app/plugins/installations/publisherProof';
import { DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES, resolveExactAutomationWorkerPublisher, resolveWorkflowAutomationWorkerPublisher } from '@/app/api/routes/automations/automationWorkerPublisher';
import { submitManagedAcquire, reportManagedAcquire, createManagedBootstrapCredential, requireManagedEnrollmentRowInTx, admitManagedControl, submitManagedIntent, reportManagedIntent, admitManagedPolicy, prepareManagedPolicy, reportManagedStoppedObservationInTx } from "./managedMutations";
import { ManagedControllerDeclarationError, ManagedMachineError, readManagedMachineInTx, requireCurrentManagedMachineInTx, requireCurrentManagedMachineRowInTx, projectManagedMachine, requireManagedControllerInTx, requireManagedControllerFromFacts, requireManagedHomeInTx, sameManagedInput, readManagedCurrentRequestId, readManagedSettledRebuildRequestId, isAcceptedManagedDelete, hasBoundManagedLifecycle, readManagedAdmissionState, readManagedCreationSetup, readManagedController, readManagedEnrollmentAccountId, readManagedOpaquePresetContent, readManagedOpaquePresetContentOverride, projectManagedControllerAccess, inManagedMachinePublicationTx, requireReviewedManagedOneOffEnrollment, readManagedJsonEqualityOperand, type ManagedPairingBinding, type StoredManagedMachine } from "./managedRows";
import { isHomeProvidedMachine, isHomeRunManagedMachine, isStoredOpaquePresetMachine } from "./managedMachineProjection";
import { getManagedMachine, getManagedMachineBatch, listManagedMachines, cancelManagedCreation, cancelManagedWaitingRun, admitsManagedTargetInTx, hasManagedRequesterRepositoryCacheInTx, readManagedPairingBinding, revokePendingManagedPairingInTx } from "./managedRead";
import { readHostedForegroundPairingManagedId } from "./hostedForegroundPairing";
import { readScheduledManagedCreationRunInTx, scheduledManagedCreationRunWhere } from './managedCreationBirth';
import { isPairingPresentUserSignIn } from "@/app/api/utils/requirePresentUser";
import { admitManagedWakeOriginInTx, bindPresetAcquiredMachineToAutomationRunInTx, readAdmittedManagedWakeTargetsInTx, readManagedWakeTargets } from './managedWake';
import { markPendingActivationFailed } from '@/app/session/pending/pendingMessageService';
import { emitPendingChanged } from '@/app/session/pending/publishPendingMutation';
import { resolveMachineSetup, reportMachineSetup, recordManagedBootstrapInstalledInTx, settleManagedOneOffSetupBeforeApplyInTx, skipManagedMachineSetup } from './machineSetup';
import { MANAGED_CONTROLLER_WORKSPACE_CLI_REPORT_PATH_V1, ManagedControllerWorkspaceCliReportV1Schema,
    ManagedControllerWorkspaceCliReportOutputV1Schema } from '@happier-dev/protocol/machines/managed/managedPolicyV1';
import { readSessionTeamCredentialNativeSelectionInTx } from '@/app/teams/credentials/nativeDeliveryRead';
import { completeSessionTeamCredentialNativeDeliveryInTx, submitSessionTeamCredentialNativeDeliveryInTx,
    readQualifiedSessionTeamCredentialNativeDeliveriesForManagedMachineInTx,
    readQualifiedSessionTeamCredentialNativeDeliveriesForManagedMachinesInTx } from '@/app/teams/credentials/sessionBinding';
import { ManagedControllerCredentialDeliveryReportV1Schema, ManagedControllerCredentialDeliveryReportOutputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MANAGED_CREDENTIAL_CLAIM_CENSUS_HEADER_V1, ManagedControllerCredentialDeliverySubmitOutputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { isNonMachinePresentUserSignIn, isVerifiedPresentPersonRequest } from '@/app/api/utils/requirePresentUser';
import { resolveHomeMadeSessionCallerInTx, resolveSignedManagedAccountExecutorInTx } from './managedRequestAuthority';
import { isManagedOpaquePresetMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { readServerGuestCliIdentity } from '@/app/runtime/serverRelease';
import { MANAGED_MACHINE_SIGN_IN_OCCURRENCES_PATH_V1, ManagedMachineSignInOccurrenceReportV1Schema,
    ManagedMachineSignInOccurrencesV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { deriveManagedRestrictedMachineIdV1, ManagedBrokerRentalEnrollmentActionV1Schema, ManagedBrokerRentalRefusalV1Schema, ManagedRestrictedEnrollmentActionV1Schema, ManagedPairingApprovalActionV1Schema } from '@happier-dev/protocol/machines/enrollmentV1';
import { readVerifiedMachineInstallationPairingCandidateV1, MachineInstallationPairingCandidateV1Schema } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { auth } from '@/app/auth/auth';
import { SandboxCreditError } from '@/app/sandboxes/sandboxLedger';
import { registerCloudComputerOfferRoute } from '@/app/sandboxes/cloudComputerOffer';
import { hasFullControllerInTx } from '@/app/automations/automationArmingGrant';
import { completeTerminalAuthRequestInTx, terminalAuthCompletionFailure } from '@/app/api/routes/auth/completeTerminalAuthRequest';
import { consumeUnclaimedTerminalAuthRequestInTx } from '@/app/api/routes/auth/terminalAuthRequestLifecycle';
import { resolveTerminalAuthRequestPolicyFromEnv, terminalAuthRequestExpiresAt } from '@/app/api/routes/auth/terminalAuthRequestPolicy';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { acquireAccountSessionOwnerMetadataFenceInTx } from '@/app/encryption/accountSessionOwnerMetadataFence';
import { issueRestrictedControllerEnrollmentInTx, issueRestrictedControllerMachineEnrollmentInTx, issueRestrictedPlainMachineEnrollmentInTx, readRestrictedControllerEnrollmentInTx, readManagedEnrollmentAccessInTx } from './restrictedControllerEnrollment';
import { listPendingManagedMachineSignInOccurrences, reportManagedMachineSignInOccurrence } from './managedSignInOccurrence';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { MANAGED_HOSTED_SSH_PATH_V1, ManagedHostedSshInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { normalizePublicReleaseRingLabel } from '@happier-dev/release-runtime/releaseRings';

type ControllerProof = Pick<FastifyRequest, "userId" | "externalActionExecutionAuthorized" | "externalActionExecutionMachineId" | "externalActionEffectActionId" | "externalActionExecutionRequestId" | "externalActionExecutionCustodianAccountId">;
export function requireManagedControllerProof(request: ControllerProof, controllerMachineId: string | null | undefined, effects: readonly string[]): Readonly<{ requestId: string; custodianAccountId: string }> {
    if (request.externalActionExecutionAuthorized !== true
        || !request.externalActionExecutionRequestId
        || !request.externalActionExecutionCustodianAccountId) throw new ManagedMachineError("permission_denied", "proof_shape");
    if (!controllerMachineId
        || request.externalActionExecutionMachineId !== controllerMachineId) throw new ManagedMachineError("permission_denied", "resolved_target");
    if (!effects.includes(request.externalActionEffectActionId ?? "")) throw new ManagedMachineError("permission_denied", "effect_family");
    return { requestId: request.externalActionExecutionRequestId, custodianAccountId: request.externalActionExecutionCustodianAccountId };
}
const effects = MANAGED_HTTP_EFFECT_ACTION_IDS_V1.controller;
function managedRequestAuthority(request: FastifyRequest): 'creation' | 'intent' {
    return request.externalActionEffectActionId === 'machines.managed.acquire' || request.externalActionEffectActionId === 'machines.managed.bootstrap.retry'
        ? 'creation' : 'intent';
}
/** The verified root starts one Session in a computer the Home makes itself; its signature names the preset and the calling computer. */
function readsHomeMadeSessionPreset(request: FastifyRequest): boolean {
    const binding = request.externalActionExecutionAuthorizationBinding;
    const acquisition = isSessionSpawnNewActionIdV1(binding?.actionId ?? '') ? binding?.sessionPresetAcquisition : undefined;
    return acquisition !== undefined && !readSessionPresetControllerV1(acquisition)
        && request.externalActionReviewedChildAdmission?.actionId === MANAGED_ACQUIRE_ACTION_ID_V1;
}
/** A computer's own CLI sign-in needs its controller's signed request here, as a terminal does. */
function requireManagedPresentUser(request: FastifyRequest): void {
    if (!isNonMachinePresentUserSignIn(request)) throw new ManagedMachineError('permission_denied');
}

type TerminalApprovalFailure = Exclude<Awaited<ReturnType<typeof completeTerminalAuthRequestInTx>>, { status: 'success' }>
    | { status: 'present_user_required' };
/** Refusals roll back the pairing binding together with terminal completion. */
class ManagedPairingApprovalError extends Error {
    constructor(readonly outcome: TerminalApprovalFailure) { super(outcome.status); }
}

/** The Home alone acts at its own provider, so nobody else says which computer this is or what happened to it. */
function refuseEffectOfHomeProvidedMachine(row: Pick<StoredManagedMachine, 'launch'>): void {
    if (isHomeProvidedMachine(row)) throw new ManagedMachineError('permission_denied');
}

async function requireWorkflowSandboxPublisher(request: FastifyRequest, path: string, runId: string,
    controller: { machineId: string; installationId: string }) {
    const publisher = await resolveWorkflowAutomationWorkerPublisher({
        path, request, runId, machineId: controller.machineId, accountId: request.userId, captureVerifiedMachine: true,
        dependencies: DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES,
    });
    if (!publisher?.verifiedMachine || publisher.machineInstallationId !== controller.installationId) {
        throw new ManagedMachineError('permission_denied');
    }
    return publisher.verifiedMachine.accountId;
}

async function requireScheduledManagedCreationPublisherInTx(tx: Tx, request: FastifyRequest, path: string, row: StoredManagedMachine,
    options?: Readonly<{ afterEnrollment?: true }>) {
    if (!row.controllerMachineId || !row.controllerInstallationId || row.custodianAccountId !== request.userId
        || row.archivedAt !== null || row.creationState !== 'active' || row.desired !== 'start' || row.desiredWhen !== 'now'
        || readManagedAdmissionState(row.admittedInput).acquisitionMode === 'resource-bound') {
        throw new ManagedMachineError('permission_denied');
    }
    const publisher = await resolveExactAutomationWorkerPublisher({
        path, request, machineId: row.controllerMachineId, accountId: request.userId, captureVerifiedMachine: true,
        dependencies: {
            verifyPublisher: input => DEFAULT_AUTOMATION_WORKER_PUBLISHER_DEPENDENCIES.verifyPublisher({ ...input, machineReader: tx }),
        },
    });
    if (publisher?.verifiedMachine?.accountId !== row.custodianAccountId
        || publisher.machineInstallationId !== row.controllerInstallationId) throw new ManagedMachineError('permission_denied');
    const run = await readScheduledManagedCreationRunInTx(tx, row, options);
    if (!run) throw new ManagedMachineError('permission_denied');
    return { run, publisher, requestId: run.id, custodianAccountId: row.custodianAccountId, requestAuthority: 'creation' as const, row };
}

/** Intent admission uses Account roles; native execution keeps row-bound proof or present-user custody. */
async function requireManagedOperationRequest(request: FastifyRequest, input: Readonly<{
    homeId: string; managedId: string; requestId?: string; controller?: { machineId: string; installationId: string };
}>, allowedEffects: readonly string[], options: Readonly<{ admission?: z.infer<typeof ManagedControlAdmissionInputV1Schema>; submittedReport?: boolean;
    controllerDestination?: { machineId: string; installationId: string } | null; creationMutation?: boolean;
    retainedContext?: boolean; reads?: true; snapshot?: Tx; workflowSandboxPath?: string; scheduledCreationPath?: string; finishesScheduledCreation?: true }> = {}) {
    const verify = async (tx: Tx) => {
        const row = await readManagedMachineInTx(tx, input);
        if (!options.admission && !options.creationMutation && !options.retainedContext && !options.reads) refuseEffectOfHomeProvidedMachine(row);
        const publisherPath = options.scheduledCreationPath ?? options.workflowSandboxPath;
        if (publisherPath && readPluginInstallationPublisherHeaderValue(request.headers)) {
            const runId = row.admittedActionRequestId;
            const controller = input.controller;
            if (!controller || (input.requestId !== undefined && input.requestId !== runId)
                || controller.machineId !== row.controllerMachineId || controller.installationId !== row.controllerInstallationId) {
                throw new ManagedMachineError('permission_denied');
            }
            if (readManagedAdmissionState(row.admittedInput).acquisitionMode !== 'resource-bound') {
                return await requireScheduledManagedCreationPublisherInTx(tx, request, publisherPath, row,
                    (options.reads || options.finishesScheduledCreation) && row.enrolledMachineId ? { afterEnrollment: true } : undefined);
            }
            if (!options.workflowSandboxPath || readManagedEnrollmentAccountId(row) !== request.userId) {
                throw new ManagedMachineError('permission_denied');
            }
            const custodianAccountId = await requireWorkflowSandboxPublisher(request, options.workflowSandboxPath, runId, controller);
            if (custodianAccountId !== row.custodianAccountId || !await tx.automationRun.findFirst({
                where: { ...workflowRunSandboxClaimWhere(runId, request.userId, controller.machineId), managedCreationId: row.id },
                select: { id: true },
            })) throw new ManagedMachineError('permission_denied');
            return { requestId: runId, custodianAccountId, requestAuthority: 'creation' as const, row };
        }
        if (request.externalActionExecutionAuthorized === true) {
            const stopAdmission = options.admission?.action === MANAGED_POWER_SET_ACTION_ID_V1
                && options.admission.input.when === 'now' && options.admission.input.intent === 'stop';
            const ownerDelete = (request.externalActionEffectActionId === MANAGED_DELETE_ACTION_ID_V1
                && input.requestId !== undefined && request.externalActionExecutionRequestId === input.requestId)
                // Cancel retires the same creation as Delete; its signed root names this exact effect.
                || (request.externalActionEffectActionId === MANAGED_CANCEL_ACTION_ID_V1 && options.creationMutation === true);
            // The owning Account's signed root carries its exact Stop or Delete whatever credential
            // invoked it (app, CLI, approved Agent): Action approval defaults decide consent, not a
            // present-user floor (owner 2026-10-29). The mutation owns admission and later consumes
            // its active request or submitted outcome.
            const ownerControlWithoutController = row.controllerMachineId === null && request.userId === row.custodianAccountId
                && ((stopAdmission || ownerDelete)
                    || options.controllerDestination != null
                        && options.controllerDestination.machineId === request.externalActionExecutionMachineId);
            // The computer that had this one made for its Session reads it while it waits.
            const madeForThisStart = options.retainedContext && row.controllerMachineId === null && readsHomeMadeSessionPreset(request)
                && request.externalActionExecutionAuthorizationBinding?.requestId === row.admittedActionRequestId;
            // Reviewed deployment retention runs on the enrolled guest, not its provisioner controller.
            const retentionGuest = options.admission
                && request.externalActionReviewedChildAdmission?.actionId === 'machines.managed.retention.update'
                && request.externalActionExecutionMachineId === row.enrolledMachineId;
            const submittedController = options.submittedReport
                && input.controller?.machineId === request.externalActionExecutionMachineId ? input.controller : undefined;
            let executionMachineId = submittedController?.machineId ?? (retentionGuest ? row.enrolledMachineId
                : options.controllerDestination?.machineId ?? row.controllerMachineId);
            // The issuer already qualified this Account executor. Later calls
            // consume that signed fact; sharing the daemon does not re-admit an active job.
            const admittedExecutor = request.externalActionExecutionAuthorizationBinding?.managedAccountExecutor;
            if (admittedExecutor || madeForThisStart) executionMachineId ??= request.externalActionExecutionMachineId ?? null;
            else if (!submittedController && (row.controllerMachineId === null || executionMachineId !== row.controllerMachineId)) {
                const machine = request.externalActionExecutionMachineId ? await tx.machine.findUnique({
                    where: { id: request.externalActionExecutionMachineId },
                    select: { id: true, accountId: true, kind: true, managedResource: { select: { id: true } } },
                }) : null;
                const executor = await resolveSignedManagedAccountExecutorInTx(tx, machine, { custodianAccountId: row.custodianAccountId,
                    managedId: row.id, enrolledMachineId: row.enrolledMachineId, ownerControlProof: ownerControlWithoutController });
                if (!executor) {
                    if (options.retainedContext && row.controllerMachineId === null && request.userId === row.custodianAccountId
                        && request.externalActionEffectActionId === MANAGED_INSPECT_ACTION_ID_V1) {
                        throw new ManagedMachineError('controller_unavailable');
                    }
                    throw new ManagedMachineError('permission_denied');
                }
                executionMachineId ??= executor.id;
            }
            const proof = requireManagedControllerProof(request, executionMachineId, allowedEffects);
            if (proof.custodianAccountId !== row.custodianAccountId) throw new ManagedMachineError('permission_denied');
            return { ...proof, requestAuthority: managedRequestAuthority(request), row };
        }
        // Home owns retained intent admission, including paired-terminal automation.
        // admitManagedControl checks this actor's Manage role; a controller
        // signature belongs to later native submission, not this Account write.
        if (options.admission && (request.authTokenKind === 'account' || request.authTokenKind === 'terminal')
            && request.authTokenLegacy === false) {
            if (!input.requestId) throw new ManagedMachineError('request_conflict');
            return { requestId: input.requestId, custodianAccountId: row.custodianAccountId, requestAuthority: 'intent' as const, row };
        }
        requireManagedPresentUser(request);
        // Pair-present recovery keeps its domain actor-access check after credential admission.
        if (options.creationMutation && row.controllerMachineId !== null) return {
            requestId: readManagedCurrentRequestId(row), custodianAccountId: row.custodianAccountId, requestAuthority: 'creation' as const, row,
        };
        if (row.controllerMachineId !== null || input.controller || request.userId !== row.custodianAccountId) throw new ManagedMachineError('permission_denied');
        if (options.creationMutation) return { requestId: readManagedCurrentRequestId(row),
            custodianAccountId: row.custodianAccountId, requestAuthority: 'creation' as const, row };
        if (options.retainedContext && input.requestId === undefined) return {
            requestId: row.admittedActionRequestId, custodianAccountId: row.custodianAccountId, requestAuthority: 'creation' as const,
            accountContext: true as const, row,
        };
        const creation = input.requestId === row.admittedActionRequestId;
        const submitted = options.submittedReport && readManagedAdmissionState(row.admittedInput).submittedEffect?.requestId === input.requestId;
        if (!input.requestId || (!options.admission && !creation && !submitted && input.requestId !== readManagedCurrentRequestId(row))) throw new ManagedMachineError('request_conflict');
        return { requestId: input.requestId, custodianAccountId: row.custodianAccountId,
            requestAuthority: creation ? 'creation' as const : 'intent' as const, row };
    };
    return options.snapshot ? verify(options.snapshot) : inReadSnapshot(verify);
}

/** Enrollment consumes the signed Acquire or Retry. Full pairing can also finish a bound Rebuild. */
async function requireSignedManagedEnrollmentInTx(tx: Tx, request: FastifyRequest,
    correlation: z.infer<typeof ManagedEnrollmentCorrelationV1Schema>, purpose: 'pairing' | 'restricted') {
    const proof = await requireManagedOperationRequest(request, correlation, purpose === 'pairing'
        ? MANAGED_HTTP_EFFECT_ACTION_IDS_V1.pairingApproval
        : MANAGED_HTTP_EFFECT_ACTION_IDS_V1.acquireOrRetry, { snapshot: tx });
    const binding = request.externalActionExecutionAuthorizationBinding;
    const retry = request.externalActionEffectActionId === MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1
        && binding?.managedAdmission?.actionId === MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1
        && binding.managedAdmission.input.managedId === correlation.managedId
        && binding.managedAdmission.input.homeId === correlation.homeId;
    const rebuilt = purpose === 'pairing' && request.externalActionEffectActionId === MANAGED_REBUILD_ACTION_ID_V1
        && readManagedSettledRebuildRequestId(proof.row) === correlation.requestId;
    if (!binding || request.externalActionExecutionAuthorized !== true
        || (request.externalActionEffectActionId === MANAGED_REBUILD_ACTION_ID_V1 ? !rebuilt : proof.requestAuthority !== 'creation')
        || (request.externalActionEffectActionId === MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1 ? !retry : proof.requestId !== correlation.requestId)
        || request.userId !== proof.row.custodianAccountId) {
        throw new ManagedMachineError('permission_denied');
    }
    const row = await requireManagedEnrollmentRowInTx(tx, proof.row, correlation,
        { controllerCustodianAccountId: proof.custodianAccountId });
    return { row, binding };
}

/** Same installation identity authenticates policy-owned HTTP effects; it never mints a public Action envelope. */
export async function requireManagedPolicyRequest(request: FastifyRequest, path: string, input: Readonly<{ homeId: string; managedId: string; requestId?: string; controller?: { machineId: string; installationId: string } }>, phase: 'admit' | 'current' | 'submit' | 'report' | 'reconcile' | 'read' | 'activation-failure' | 'observe-stop' | 'report-workspace-cli', publicationTx?: Tx) {
    const raw = request.headers[MANAGED_POLICY_PROOF_HEADER];
    if (typeof raw !== 'string') throw new ManagedMachineError('permission_denied');
    const carrier = decodeManagedPolicyProofV1(raw);
    if (!carrier?.payload.managedPolicy) throw new ManagedMachineError('permission_denied');
    const targetFact = phase === 'observe-stop' || phase === 'report-workspace-cli';
    if ((phase === 'observe-stop') !== (carrier.purpose.kind === 'target-power-observation')
        || (phase === 'report-workspace-cli') !== (carrier.purpose.kind === 'workspace-cli-installed')
        || (targetFact && carrier.actionOrigin)) {
        throw new ManagedMachineError('permission_denied');
    }
    const verify = async (tx: Tx) => {
        const row = await readManagedMachineInTx(tx, input);
        if (phase === 'submit' || phase === 'report' || phase === 'reconcile' || phase === 'observe-stop') refuseEffectOfHomeProvidedMachine(row);
        const binding = carrier.payload.managedPolicy!;
        const machine = projectManagedMachine(row);
        const nativeTarget = machine.resource ?? (carrier.purpose.kind === 'creation-cleanup' && machine.allocation === 'may-exist'
            ? machine.nativeOperationRef : undefined);
        const pending = machine.submittedNativeEffect;
        const currentSigner = carrier.payload.machineId === row.controllerMachineId && carrier.payload.installationId === row.controllerInstallationId
            && binding.expectedIntentRevision === row.intentRevision && binding.controller.machineId === row.controllerMachineId
            && binding.controller.installationId === row.controllerInstallationId;
        const cleanupReconciliation = phase === 'reconcile' && carrier.purpose.kind === 'creation-cleanup';
        const submittedSigner = (phase === 'report' || (phase === 'reconcile' && !cleanupReconciliation))
            && pending?.controller && carrier.payload.machineId === pending.controller.machineId
            && carrier.payload.installationId === pending.controller.installationId && binding.expectedIntentRevision === pending.intentRevision
            && binding.requestId === pending.requestId && sameManagedInput(binding.controller, pending.controller);
        const currentAdmission = readManagedAdmissionState(row.admittedInput).currentAdmission;
        const acceptedDelete = carrier.purpose.kind === 'creation-cleanup' && isAcceptedManagedDelete(row);
        const admittedPolicyRequest = binding.requestId === readManagedCurrentRequestId(row) && (acceptedDelete
            || currentAdmission?.kind === 'policy' && currentAdmission.request.purpose.kind === carrier.purpose.kind);
        // The installed controller verifies the sealed target. Home verifies
        // signed structural custody and the existing cleanup admission.
        const structuralProof = isManagedOpaquePresetMachineV1(machine)
            && (carrier.purpose.kind !== 'creation-cleanup'
                || (currentSigner && (isManagedCreationCleanupV1(machine) || acceptedDelete || phase === 'current' && admittedPolicyRequest) || submittedSigner));
        const expectedResourceDigest = structuralProof ? managedPolicyDigestV1('resource', null)
            : nativeTarget && managedPolicyDigestV1('resource', nativeTarget);
        const acceptedSource = carrier.purpose.kind === 'accepted-input-start' ? carrier.purpose.target : undefined;
        const wakeTakeover = (phase === 'read' || phase === 'admit') && !carrier.actionOrigin
            && !!acceptedSource && !currentSigner && matchesManagedWakeTakeoverTarget(row, acceptedSource)
            && sameManagedInput(input.controller, binding.controller)
            && binding.controller.machineId === carrier.payload.machineId && binding.controller.installationId === carrier.payload.installationId
            && binding.expectedIntentRevision === row.intentRevision;
        const movedWakeFailure = phase === 'activation-failure' && admittedPolicyRequest && !!acceptedSource
            && currentAdmission?.kind === 'policy' && sameManagedInput(currentAdmission.request.purpose, carrier.purpose)
            && !sameManagedInput(acceptedSource.controller, currentAdmission.request.controller)
            && row.intentRevision === binding.expectedIntentRevision
            && binding.expectedIntentRevision === acceptedSource.expectedIntentRevision + 1
            && binding.controller.machineId === carrier.payload.machineId && binding.controller.installationId === carrier.payload.installationId
            && sameManagedInput(binding.controller, currentAdmission.request.controller)
            && (currentSigner || !pending && sameManagedInput(acceptedSource.controller, machine.controller));
        const activationFailureSigner = phase === 'activation-failure' && acceptedSource
            && sameManagedInput(acceptedSource.controller, machine.controller)
            && acceptedSource.homeId === row.homeId && acceptedSource.managedId === row.id && acceptedSource.enrolledMachineId === row.enrolledMachineId
            && carrier.payload.machineId === acceptedSource.controller?.machineId && carrier.payload.installationId === acceptedSource.controller?.installationId
            && binding.expectedIntentRevision === acceptedSource.expectedIntentRevision && sameManagedInput(binding.controller, acceptedSource.controller);
        const controller = await tx.machine.findUnique({ where: { id: carrier.payload.machineId },
            include: { account: { select: { status: true } }, managedResource: { select: { id: true } } } }).then(decodeMachineStoredContent);
        const accountExecutor = row.controllerMachineId === null
            && await resolveSignedManagedAccountExecutorInTx(tx, controller, { custodianAccountId: row.custodianAccountId,
                managedId: row.id, enrolledMachineId: row.enrolledMachineId }) !== null
            && binding.expectedIntentRevision === row.intentRevision && binding.controller.machineId === carrier.payload.machineId
            && binding.controller.installationId === carrier.payload.installationId
            && (!controller?.managedResource || (carrier.purpose.kind === 'retention'
                && machine.retention.kind !== 'until-delete' && machine.retention.effect === 'stop'));
        if (request.userId !== row.custodianAccountId || carrier.payload.accountId !== row.custodianAccountId
            || !(currentSigner || (!targetFact && (submittedSigner || activationFailureSigner || movedWakeFailure || accountExecutor || wakeTakeover))) || binding.homeId !== row.homeId || binding.managedId !== row.id
            || binding.purpose !== carrier.purpose.kind || binding.purposeDigest !== managedPolicyPurposeDigestV1(carrier.purpose, carrier.actionOrigin)
            || binding.method !== 'POST' || binding.path !== path || binding.bodyDigest !== managedPolicyDigestV1('body', request.body)
            || binding.resourceDigest !== expectedResourceDigest
            || !controller?.installationMlDsa65PublicKey || !verifyMachineInstallationProof({ payload: carrier.payload, proof: carrier.proof, publicKey: controller.installationMlDsa65PublicKey })) throw new ManagedMachineError('permission_denied');
        // Admission and reads qualify the controller's lifecycle. A follow-up of
        // the admitted request (its steps and native facts, or an accepted
        // activation failure) finishes on the proof above.
        if (!(phase !== 'admit' && phase !== 'read' && (admittedPolicyRequest || submittedSigner || activationFailureSigner))) {
            await requireManagedHomeInTx(tx, row.homeId);
            requireManagedControllerFromFacts({ custodianAccountId: row.custodianAccountId,
                controller: { machineId: carrier.payload.machineId, installationId: carrier.payload.installationId } }, controller);
        }
        if (phase === 'read' && wakeTakeover && acceptedSource) {
            if (!await canTakeManagedWakeInTx(tx, row, acceptedSource, binding.controller, { candidate: controller ?? undefined })) {
                throw new ManagedMachineError('admission_unavailable');
            }
            const origin = await admitManagedWakeOriginInTx(tx, { row, target: acceptedSource, takeover: true });
            if (!origin.acceptedWork) throw new ManagedMachineError('admission_unavailable');
        }
        if (phase === 'current' || phase === 'submit' || cleanupReconciliation) {
            if (!admittedPolicyRequest || (cleanupReconciliation && binding.requestId !== input.requestId)) throw new ManagedMachineError('request_conflict');
            // Signed installation/Account/target custody above authenticates
            // this call. Admission owns policy; follow-ups consume its request,
            // including after the source guest retires during finite work.
        }
        return { carrier, custodianAccountId: row.custodianAccountId, row, wakeTakeover, movedWakeFailure };
    };
    return publicationTx ? verify(publicationTx) : inTx(verify, { readOnly: true });
}
async function requireSignedManagedPolicyControllerInTx(tx: Tx, input: Pick<
    z.infer<typeof ManagedPolicyCensusInputV1Schema>, 'homeId' | 'controller' | 'proof'
>, custodianAccountId: string) {
    const { homeId, controller, proof } = input;
    const current = await requireManagedControllerInTx(tx, { homeId, controller, custodianAccountId });
    if (!current?.installationMlDsa65PublicKey || !verifyMachineInstallationProof({
        payload: { version: 1, machineId: controller.machineId, installationId: controller.installationId,
            accountId: custodianAccountId, managedPolicyCensus: { homeId } },
        proof, publicKey: current.installationMlDsa65PublicKey,
    })) throw new ManagedMachineError('permission_denied');
    return current;
}

async function respond(reply: FastifyReply, execute: () => Promise<unknown>) {
    try { return reply.send(await execute()); }
    catch (error) {
        if (error instanceof HostedTermsOptInRequiredError) {
            return reply.header(HOSTED_TERMS_OPT_IN_CONTEXTS_HEADER, error.contexts.join(','))
                .code(403).send({ code: 'terms_acceptance_required' });
        }
        if (error instanceof ManagedPairingApprovalError) {
            if (error.outcome.status === 'present_user_required') return reply.code(403).send({ error: error.outcome.status });
            const { statusCode, ...body } = terminalAuthCompletionFailure(error.outcome);
            return reply.code(statusCode).send(body);
        }
        if (error instanceof ManagedBrokerRentalRefusal) return reply.code(error.status).send(ManagedBrokerRentalRefusalV1Schema.parse({
            code: error.code, ...(error.details !== undefined ? { details: error.details } : {}),
        }));
        // Who pays refused: the App says the plan or the credits, not a broken Home.
        if (error instanceof SandboxCreditError) return reply.code(409).send({ code: error.code });
        if (error instanceof WorkflowRunServiceError) {
            const status = error.code === 'run_not_found' ? 404 : error.code === 'run_access_denied' ? 403 : 409;
            return reply.code(status).send({ code: error.code });
        }
        if (!(error instanceof ManagedMachineError || error instanceof ManagedControllerDeclarationError)) throw error;
        const status = error.code === "permission_denied" || error.code === "team_seat_required" ? 403 : error.code === "managed_not_found" ? 404 : 409;
        if (!(error instanceof ManagedMachineError) || !error.authorizationRefusal) return reply.code(status).send({ code: error.code });
        // A signed-proof refusal carries Home's canonical refusal shape and one warn
        // with only the phase and the redacted route.
        refuseExternalActionExecutionRequest(error.authorizationRefusal, { method: reply.request.method, path: reply.request.url });
        return reply.code(status).send({ code: error.code, error: 'credential_scope_denied', authorizationRefusal: error.authorizationRefusal });
    }
}

/** Internal controller transitions consume the existing signed Action HTTP authority. */
export function registerManagedMachineRoutes(app: Fastify, options: Readonly<{
    resolveHomeConnectionDescriptor?(): Promise<HomeConnectionDescriptorV1 | undefined>;
}> = {}): void {
    app.post(MANAGED_HOSTED_SSH_PATH_V1, { preHandler: app.authenticate,
        schema: { body: ManagedHostedSshInputV1Schema } }, async (request, reply) => respond(reply, async () => {
        requireManagedPresentUser(request);
        const body = request.body;
        const row = await inReadSnapshot(async tx => {
            const proof = await requireManagedOperationRequest(request, body.correlation,
                MANAGED_HTTP_EFFECT_ACTION_IDS_V1.acquireOrRetry, { snapshot: tx });
            if (proof.requestAuthority !== 'creation') throw new ManagedMachineError('permission_denied');
            return body.phase === 'bootstrap'
                ? await requireManagedEnrollmentRowInTx(tx, proof.row, body.correlation, request.userId)
                : await requireCurrentManagedMachineRowInTx(tx, proof.row, body.correlation, { requestAuthority: proof.requestAuthority });
        });
        const { admitHostedManagedSsh, streamHostedManagedSsh } = await import('@/app/workers/hostedManagedSsh');
        const admitted = await admitHostedManagedSsh({ row, requester: request.userId, requestId: body.correlation.requestId,
            descriptor: await options.resolveHomeConnectionDescriptor?.(), signal: request.signal });
        if (body.phase === 'preflight') return { status: 'ready' };
        const channel = normalizePublicReleaseRingLabel(body.channel);
        if (!channel) throw new ManagedMachineError('invalid_request');
        reply.header('Cache-Control', 'no-store').header('X-Accel-Buffering', 'no');
        reply.type('application/x-ndjson');
        return streamHostedManagedSsh(reply, admitted, body.correlation, channel);
    }));
    registerCloudComputerOfferRoute(app);
    app.get(MANAGED_MACHINE_SIGN_IN_OCCURRENCES_PATH_V1, { preHandler: app.authenticate,
        schema: { response: { 200: ManagedMachineSignInOccurrencesV1Schema } } },
        async (request, reply) => reply.send(await listPendingManagedMachineSignInOccurrences(request.userId)));
    // Birth is an Account-owned, ids-only read across both relationship indexes.
    app.post(managedMachineActionEndpointPathV1('machines.managed.birth.get'), { preHandler: app.authenticate,
        schema: { body: ManagedMachineActionInputSchemasV1['machines.managed.birth.get'],
            response: { 200: ManagedMachineActionOutputSchemasV1['machines.managed.birth.get'] } } },
        async (request, reply) => inReadSnapshot(async tx => {
            if (request.body.homeId !== await readCurrentServerIdentityId(process.env, tx)) return reply.send({ source: null });
            const birth = await readManagedCreationBirthInTx(tx, { accountId: request.userId, managedId: request.body.managedId });
            return reply.send({ source: birth?.source ?? null });
        }));
    app.post(MACHINE_REPAIR_SETUP_PATH_V1, { preHandler: app.authenticate,
        schema: { body: MachineRepairSetupRequestV1Schema } },
        async (request, reply) => respond(reply, async () => {
            const body = request.body;
            requireManagedControllerProof(request, body.machineId, [MACHINE_SETUP_APPLY_ACTION_ID_V1]);
            if (request.externalActionExecutionAuthorizationBinding?.managedContinuation || body.repair.kind !== 'install') {
                throw new ManagedMachineError('permission_denied');
            }
            const target = { actorAccountId: request.userId, machineId: body.machineId, signal: request.signal };
            if (body.phase === 'prepare') return MachineRepairPrepareResponseV1Schema.parse(await beginManagedRepairSetup({
                ...target, address: body.repair.address, port: body.repair.port,
            }));
            if (body.receipt.body.address !== normalizeManagedRepairAddress(body.repair.address) || body.receipt.body.port !== body.repair.port) {
                return { ok: false, error: 'setup_stale' };
            }
            const completed = await finishManagedRepairSetup({ ...target, receipt: body.receipt });
            if (!('result' in completed)) return completed;
            const { outcome, cleanupWarning } = completed.result;
            return MachineRepairCompleteResponseV1Schema.parse({
                ok: completed.ok, result: { outcome, ...(cleanupWarning ? { cleanupWarning } : {}) },
            });
        }));
    app.post('/v1/machines/setup/resolve', { preHandler: app.authenticate,
        schema: { body: MachineSetupResolveInputV1Schema, response: { 200: MachineSetupResolveResultV1Schema } } },
        async (request, reply) => respond(reply, async () => {
            const { custodianAccountId } = requireManagedControllerProof(request, request.body.machineId, MANAGED_HTTP_EFFECT_ACTION_IDS_V1.setupPlanOrApply);
            return resolveMachineSetup({ actorAccountId: request.userId, custodianAccountId,
                admittedMachineRole: request.externalActionExecutionAuthorizationBinding?.admittedMachineRole,
                authentication: readTeamOperationAuthenticationFromRequest(request), input: request.body,
                creationManagedId: request.externalActionExecutionAuthorizationBinding?.managedContinuation?.managedId });
        }));
    app.post('/v1/machines/setup/report', { preHandler: app.authenticate,
        schema: { body: MachineSetupReportInputV1Schema, response: { 200: ManagedControllerMachineOutputV1Schema } } },
        async (request, reply) => respond(reply, async () => {
            if ('target' in request.body) {
                const { custodianAccountId } = requireManagedControllerProof(request,
                    request.body.target.controller.machineId, getManagedBoundSetupReportActionIdsV1());
                const binding = request.externalActionExecutionAuthorizationBinding;
                // HTTP purpose already binds acquisition or Session reports to
                // this row, and Retry to its retained input.
                const creationManagedId = binding?.actionId === 'machines.managed.acquire'
                    ? request.body.managedId
                    : binding?.managedAdmission?.actionId === 'machines.managed.bootstrap.retry'
                        ? binding.managedAdmission.input.managedId : undefined;
                return reportMachineSetup({ actorAccountId: request.userId, custodianAccountId, input: request.body, creationManagedId });
            }
            const { custodianAccountId } = requireManagedControllerProof(request, request.body.machineId, MANAGED_HTTP_EFFECT_ACTION_IDS_V1.setupApply);
            return reportMachineSetup({ actorAccountId: request.userId, custodianAccountId, input: request.body,
                admittedMachineRole: request.externalActionExecutionAuthorizationBinding?.admittedMachineRole,
                creationManagedId: request.externalActionExecutionAuthorizationBinding?.managedContinuation?.managedId });
        }));
    // A computer asks about itself with its own sign-in, which may already start a Session on it for its own Account.
    app.post(MANAGED_HOME_CREATION_PATH_V1, { preHandler: app.authenticate,
        schema: { body: ManagedHomeCreationInputV1Schema, response: { 200: ManagedHomeCreationOutputV1Schema } } },
        async (request, reply) => respond(reply, async () => {
            const { homeId, machineId, settled } = request.body;
            if (!isMachineCliSignIn(request) || request.authMachineId !== machineId) throw new ManagedMachineError('permission_denied');
            const readOrSettle = async (tx: Tx) => {
                const row = await tx.managedMachine.findFirst({ where: { homeId, enrolledMachineId: machineId, custodianAccountId: request.userId,
                    controllerMachineId: null, creationState: 'active', desired: 'start', archivedAt: null } });
                if (!row) return { creation: null };
                const { homeCreation, enrollmentAccountId, workflowRunId, continuation } = readManagedAdmissionState(row.admittedInput);
                if (settled) {
                    if (!homeCreation?.pending) {
                        if (settled.errorCode && !homeCreation && enrollmentAccountId === request.userId && !workflowRunId
                            && !continuation?.workflowRoot && hasBoundManagedLifecycle(row) && !isHomeRunManagedMachine(row)) {
                            await settleManagedOneOffSetupBeforeApplyInTx(tx, row, { requestId: settled.requestId, errorCode: settled.errorCode });
                        }
                        return { creation: null };
                    }
                    if (settled.requestId !== row.admittedActionRequestId) throw new ManagedMachineError('request_conflict');
                    await settleManagedHomeCreationInTx(tx, row.id, settled.errorCode, undefined, settled.requestId);
                    return { creation: null };
                }
                if (!homeCreation?.pending) {
                    if (homeCreation || enrollmentAccountId !== request.userId || workflowRunId || continuation?.workflowRoot
                        || !hasBoundManagedLifecycle(row) || isHomeRunManagedMachine(row)) return { creation: null };
                    const setup = readManagedCreationSetup(row);
                    if ((!setup.oneOff && (!setup.preset || !isStoredOpaquePresetMachine(row))) || !setup.requestEnvelopeDigest || !setup.runnable || setup.state === 'failed') return { creation: null };
                    return { creation: { managedId: row.id, requestId: row.admittedActionRequestId } };
                }
                const preset = ManagedMachinePresetStoredContentV1Schema.parse(readManagedOpaquePresetContent(row).content);
                return ManagedHomeCreationOutputV1Schema.parse({ creation: { managedId: row.id, requestId: row.admittedActionRequestId,
                    ...(homeCreation.agentStart === undefined ? {} : { agentStart: homeCreation.agentStart }),
                    ...(preset.t === 'plain' && preset.v.projectFiles ? { projectFiles: preset.v.projectFiles } : {}) } });
            };
            return settled ? inTx(readOrSettle) : inReadSnapshot(readOrSettle, { singleStatementRead: true });
        }));
    app.post(managedMachineActionEndpointPathV1('machines.managed.setup.skip'), { preHandler: app.authenticate,
        schema: { body: ManagedMachineActionInputSchemasV1['machines.managed.setup.skip'],
            response: { 200: ManagedMachineActionOutputSchemasV1['machines.managed.setup.skip'] } } },
        async (request, reply) => respond(reply, async () => {
            await requireManagedOperationRequest(request, request.body, MANAGED_HTTP_EFFECT_ACTION_IDS_V1.setupSkip, { creationMutation: true });
            return skipManagedMachineSetup({ actorAccountId: request.userId, input: request.body });
        }));
    app.post('/v1/machines/managed/controller/policies', { preHandler: app.authenticate, schema: { body: ManagedPolicyCensusInputV1Schema, response: { 200: ManagedPolicyCensusOutputV1Schema } } }, async (request, reply) => respond(reply, async () => {
        const { homeId, controller, managedId, managedIds, target } = request.body;
        const selectedIds = managedId ? [managedId] : managedIds && [...new Set(managedIds)];
        return inReadSnapshot(async tx => {
            const current = await requireSignedManagedPolicyControllerInTx(tx, request.body, request.userId);
            const wakeRequest = { actorAccountId: request.userId, request: { homeId, controller } };
            const nativeCredentials = request.body.includeNativeCredentialBindings;
            const wakeRead = target || (selectedIds && nativeCredentials) ? { targets: [], presetAcquisitions: undefined }
                : await readAdmittedManagedWakeTargetsInTx(tx, { ...wakeRequest, managedIds: selectedIds,
                    ...(!nativeCredentials ? { signedInstallation: current } : {}) });
            const targets = wakeRead.targets;
            const presetAcquisitions = wakeRead.presetAcquisitions;
            const installedController = { controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId };
            const pendingAcquisitions = !target && !nativeCredentials && request.headers[MANAGED_PENDING_ACQUISITIONS_HEADER_V1] === '1'
                ? await (async () => {
                    const readPending = (ids?: readonly string[]) => tx.automationRun.findMany({
                        where: {
                            ...scheduledManagedCreationRunWhere({ custodianAccountId: request.userId }),
                            managedCreation: { is: { homeId, custodianAccountId: request.userId, ...installedController,
                                archivedAt: null, creationState: 'active', desired: 'start', desiredWhen: 'now', enrolledMachineId: null,
                                ...(ids ? { id: { in: [...ids] } } : {}) } },
                        },
                        select: { id: true, accountId: true, managedCreation: { select: {
                            id: true, admittedActionRequestId: true, custodianAccountId: true, admittedInput: true, intentRevision: true,
                        } } },
                    });
                    const runs = selectedIds ? [] : await readPending();
                    for (const ids of portableQueryChunks({ values: selectedIds ?? [], bindingsPerValue: 1, fixedBindings: 16 })) {
                        runs.push(...await readPending(ids));
                    }
                    return runs.flatMap(run => {
                        const row = run.managedCreation;
                        return row && run.id === row.admittedActionRequestId && run.accountId === readManagedEnrollmentAccountId(row)
                            && readManagedAdmissionState(row.admittedInput).acquisitionMode !== 'resource-bound'
                            ? [{ homeId, controller, managedId: row.id, expectedIntentRevision: row.intentRevision }] : [];
                    });
                })() : undefined;
            const accountAccess = !nativeCredentials && selectedIds
                && await resolveSignedManagedAccountExecutorInTx(tx, {
                    ...current,
                    managedResource: await tx.managedMachine.findUnique({
                        where: { enrolledMachineId: current.id }, select: { id: true },
                    }),
                }, { custodianAccountId: request.userId });
            const controllerless = { controllerMachineId: null } as const;
            const guestStop = { ...controllerless, enrolledMachineId: controller.machineId,
                retention: jsonPathEquals(['effect'], 'stop') };
            const placement = nativeCredentials ? installedController
                : { OR: [installedController, guestStop, ...(accountAccess ? [controllerless] : [])] };
            const readRows = async (placement: Prisma.ManagedMachineWhereInput, ids?: readonly string[]) =>
                (await tx.managedMachine.findMany({ where: { homeId, custodianAccountId: request.userId,
                    // Exact observers need the terminal allocation fact to end a placed Session.
                    // Only the fleet census selects outstanding reconciliation work.
                    ...(selectedIds ? {} : { archivedAt: null, OR: [{ allocation: 'bound', creationState: 'active' },
                        { allocation: { in: ['bound', 'may-exist'] }, desired: 'delete', desiredWhen: 'now' }] }),
                    ...(ids ? { id: { in: [...ids] } } : {}), AND: [placement] } }))
                    // Home stops the computers it runs. Offering the guest its own row would give that Stop a second owner.
                    .filter(row => row.enrolledMachineId !== controller.machineId || !isHomeRunManagedMachine(row));
            // Reserve the Home, custody, placement, JSON and policy filter and pagination binds.
            const rows: StoredManagedMachine[] = [];
            if (selectedIds) {
                for (const ids of portableQueryChunks({ values: selectedIds, bindingsPerValue: 1, fixedBindings: 10 })) {
                    rows.push(...await readRows(placement, ids));
                }
            } else {
                rows.push(...await readRows(placement));
            }
            if (!target && !nativeCredentials) {
                const included = new Set(rows.map(row => row.id));
                const wakeIds = [...new Set(targets.filter(wake => !included.has(wake.managedId)
                    && (wake.controller || !selectedIds)).map(wake => wake.managedId))];
                for (const ids of portableQueryChunks({ values: wakeIds, bindingsPerValue: 1, fixedBindings: 10 })) {
                    rows.push(...await readRows({}, ids));
                }
            }
            const retentionContinuations = rows.flatMap(row => {
                const admitted = readManagedAdmissionState(row.admittedInput);
                return admitted.currentAdmission?.kind === 'policy'
                    && admitted.currentAdmission.request.purpose.kind === 'retention'
                    ? [{ managedId: row.id, requestId: readManagedCurrentRequestId(row) }] : [];
            });
            const nativeCredentialPolicies = nativeCredentials ? await (async () => {
                if (rows.length === 0) return [];
                const teamAuth = readTeamOperationAuthenticationFromRequest(request);
                const nativeByManagedId = await readQualifiedSessionTeamCredentialNativeDeliveriesForManagedMachinesInTx(tx, {
                    accountId: request.userId,
                    managedMachines: rows,
                    authentication: {
                        env: process.env,
                        authority: teamAuth.authenticationAuthority,
                        authenticationEvidence: teamAuth.authenticationEvidence,
                    },
                });
                return rows.map(row => {
                    const native = nativeByManagedId.get(row.id);
                    if (!native?.ok) throw new ManagedMachineError('credential_unavailable');
                    return {
                        managedId: row.id,
                        bindings: native.ownedBindings,
                        desiredBindingKeys: native.desiredBindings.map(binding => binding.safeFacet.bindingKey),
                    };
                });
            })() : undefined;
            const machines = rows.map(projectManagedMachine);
            const [targetRow] = rows;
            const [targetMachine] = machines;
            const targetAdmitted = target === undefined ? undefined : Boolean(targetRow && await admitsManagedTargetInTx(tx, targetRow, target));
            const targetRepositoryCacheSafe = target?.repositoryPresence ? targetAdmitted === true : target && targetAdmitted && targetRow
                ? await hasManagedRequesterRepositoryCacheInTx(tx, targetRow, target.requesterAccountId) : false;
            // The other census placements are for Account execution and guest Stop.
            // Retained private content goes to the exact installed controller.
            const targetPresetContent = target?.includePresetContent && targetAdmitted && targetRow?.controllerMachineId
                && targetMachine && isManagedOpaquePresetMachineV1(targetMachine)
                ? readManagedOpaquePresetContent(targetRow) : undefined;
            const machineIds = new Set(machines.map(machine => machine.id));
            const wakeTargets = targets.filter(wake => machineIds.has(wake.managedId));
            return { machines, retentionContinuations, targets: wakeTargets,
                ...(pendingAcquisitions && pendingAcquisitions.length > 0 ? { pendingAcquisitions } : {}),
                ...(presetAcquisitions && presetAcquisitions.length > 0 ? { presetAcquisitions } : {}),
                ...(targetAdmitted === undefined ? {} : { targetAdmitted }),
                ...(target === undefined ? {} : { targetRepositoryCacheSafe }),
                ...(targetPresetContent ? { targetPresetContent } : {}),
                ...(nativeCredentialPolicies ? { nativeCredentialPolicies } : {}) };
        });
    }));
    app.post('/v1/machines/managed/controller/bind-preset-run', { preHandler: app.authenticate, schema: { body: ManagedPresetRunBindInputV1Schema, response: { 200: ManagedPresetRunBindOutputV1Schema } } }, async (request, reply) => respond(reply, async () => {
        const { homeId, controller, runId, managedId, enrolledMachineId } = request.body;
        return inTx(async tx => {
            await requireSignedManagedPolicyControllerInTx(tx, request.body, request.userId);
            return bindPresetAcquiredMachineToAutomationRunInTx(tx, {
                custodianAccountId: request.userId,
                homeId,
                controller,
                runId,
                managedId,
                enrolledMachineId,
            });
        });
    }));
    app.post('/v1/machines/managed/controller/prepare-policy', { preHandler: app.authenticate, schema: { body: ManagedPolicyAdmissionInputV1Schema, response: { 200: ManagedPolicyAdmissionOutputV1Schema } } }, async (request, reply) => respond(reply, async () => {
        const verified = await requireManagedPolicyRequest(request, '/v1/machines/managed/controller/prepare-policy', request.body, 'admit');
        if (!sameManagedInput(verified.carrier.purpose, request.body.purpose)
            || verified.carrier.payload.managedPolicy?.requestId !== request.body.requestId) throw new ManagedMachineError('permission_denied');
        return prepareManagedPolicy({ custodianAccountId: verified.custodianAccountId, input: request.body, actionOrigin: verified.carrier.actionOrigin });
    }));
    app.post('/v1/machines/managed/controller/admit-policy', { preHandler: app.authenticate, schema: { body: ManagedPolicyAdmissionInputV1Schema, response: { 200: ManagedPolicyAdmissionOutputV1Schema } } }, async (request, reply) => respond(reply, async () => {
        const verified = await requireManagedPolicyRequest(request, '/v1/machines/managed/controller/admit-policy', request.body, 'admit');
        if (!sameManagedInput(verified.carrier.purpose, request.body.purpose)
            || verified.carrier.payload.managedPolicy?.requestId !== request.body.requestId) throw new ManagedMachineError('permission_denied');
        return admitManagedPolicy({ custodianAccountId: verified.custodianAccountId, input: request.body, actionOrigin: verified.carrier.actionOrigin });
    }));
    app.post('/v1/machines/managed/controller/wake-targets', { preHandler: app.authenticate,
        schema: { body: ManagedWakeTargetsReadRequestV1Schema, response: { 200: ManagedWakeTargetsReadResultV1Schema } } },
        async (request, reply) => respond(reply, () => readManagedWakeTargets({ actorAccountId: request.userId, request: request.body })));
    app.post('/v1/machines/managed/controller/activation-failed', { preHandler: app.authenticate,
        schema: { body: ManagedPendingActivationFailureRequestV1Schema, response: {
            200: PendingActivationFailureResponseV1Schema,
            400: z.looseObject({ error: z.string() }),
            403: z.union([z.looseObject({ error: z.string() }), z.strictObject({ code: z.string() })]),
            404: z.union([z.looseObject({ error: z.string() }), z.strictObject({ code: z.string() })]),
            409: z.strictObject({ code: z.string() }),
            500: z.looseObject({ error: z.string() }),
        } } },
        async (request, reply) => respond(reply, async () => {
            const verified = await requireManagedPolicyRequest(request, '/v1/machines/managed/controller/activation-failed', request.body.target, 'activation-failure');
            if (verified.carrier.purpose.kind !== 'accepted-input-start'
                || !sameManagedInput(verified.carrier.purpose.target, request.body.target)) throw new ManagedMachineError('permission_denied');
            const target = verified.carrier.purpose.target;
            if (target.origin.kind !== 'session-input' || verified.movedWakeFailure && request.body.failureCode !== 'managed_start_refused') {
                throw new ManagedMachineError('permission_denied');
            }
            const result = await markPendingActivationFailed({ actorUserId: request.userId,
                sessionId: target.origin.session.sessionId, requestId: target.origin.pendingRequestId,
                requestedAt: target.origin.requestedAt, failureCode: request.body.failureCode,
                diagnosticContext: { route: '/v1/machines/managed/controller/activation-failed', callerMachineId: verified.carrier.payload.machineId,
                    callerInstallationId: verified.carrier.payload.installationId },
                managedController: { target: verified.movedWakeFailure
                    ? { ...target, controller: readManagedController(verified.row) } : target,
                    custodianAccountId: verified.custodianAccountId,
                    ...(verified.movedWakeFailure ? { refusedWakeClaim: { requestId: verified.carrier.payload.managedPolicy!.requestId,
                        intentRevision: verified.row.intentRevision } } : {}) } });
            if (!result.ok) return reply.code(result.error === 'session-not-found' ? 404
                : result.error === 'forbidden' ? 403 : result.error === 'invalid-params' ? 400 : 500).send({ error: result.error });
            if (result.didFail) await emitPendingChanged({ sessionId: target.origin.session.sessionId,
                changedByAccountId: request.userId, pendingCount: result.pendingCount,
                pendingBlockedCount: result.pendingBlockedCount, pendingVersion: result.pendingVersion,
                recipientCursors: result.recipientCursors });
            return { ok: true, didFail: result.didFail };
        }));
    app.post("/v1/machines/managed/controller/admit-control", { preHandler: app.authenticate, schema: { body: ManagedControlAdmissionInputV1Schema } }, async (request, reply) => respond(reply, async () => {
        const input = request.body.input;
        const proof = await requireManagedOperationRequest(request, { homeId: input.homeId,
            managedId: 'managedMachineId' in input ? input.managedMachineId : input.managedId,
            requestId: request.body.requestId }, [request.body.action], { admission: request.body,
                ...(request.body.action === 'machines.managed.controller.update' ? { controllerDestination: request.body.input.controller } : {}) });
        if (proof.requestId !== request.body.requestId) throw new ManagedMachineError("request_conflict");
        return admitManagedControl({ actorAccountId: request.userId, custodianAccountId: proof.custodianAccountId,
            ...(request.externalActionExecutionAuthorized === true ? { signedController: true }
                : isNonMachinePresentUserSignIn(request) ? { accountPowerExecutor: true } : {}),
            ...(request.externalActionRootActionId === MANAGED_EXEC_ACTION_ID_V1
                && request.externalActionReviewedChildAdmission?.actionId === MANAGED_POWER_SET_ACTION_ID_V1
                && request.externalActionReviewedChildAdmission.role === 'managed-wake' ? { admittedWake: true } : {}),
            ...(request.externalActionExecutionAuthorizationBinding?.managedAdmission?.actionId === 'machines.managed.delete'
                && request.externalActionExecutionAuthorizationBinding.managedAdmission.authority === 'creator_recovery'
                ? { admittedCreationRecovery: true } : {}),
            authentication: readTeamOperationAuthenticationFromRequest(request), input: request.body });
    }));
    app.post(MANAGED_CONTROLLER_STOPPED_OBSERVATION_PATH_V1, { preHandler: app.authenticate,
        schema: { body: ManagedControllerStoppedObservationV1Schema, response: { 200: ManagedControllerStoppedObservationOutputV1Schema } },
    }, async (request, reply) => respond(reply, () => inManagedMachinePublicationTx(request.body, async tx => {
        const { row } = await requireManagedPolicyRequest(request, MANAGED_CONTROLLER_STOPPED_OBSERVATION_PATH_V1,
            request.body, 'observe-stop', tx);
        await reportManagedStoppedObservationInTx(tx, row, request.body);
        return { observed: true };
    })));
    app.post(MANAGED_CONTROLLER_WORKSPACE_CLI_REPORT_PATH_V1, { preHandler: app.authenticate,
        schema: { body: ManagedControllerWorkspaceCliReportV1Schema, response: { 200: ManagedControllerWorkspaceCliReportOutputV1Schema } },
    }, async (request, reply) => respond(reply, () => inManagedMachinePublicationTx(request.body, async tx => {
        const { row } = await requireManagedPolicyRequest(request, MANAGED_CONTROLLER_WORKSPACE_CLI_REPORT_PATH_V1,
            request.body, 'report-workspace-cli', tx);
        const { requesterAccountId } = request.body;
        if (!await admitsManagedTargetInTx(tx, row, { requesterAccountId })) throw new ManagedMachineError('permission_denied');
        await recordManagedBootstrapInstalledInTx(tx, row);
        return { installed: true };
    })));
    app.post('/v1/machines/managed/controller/report-resize', { preHandler: app.authenticate,
        schema: { body: ManagedControllerResizeReportV1Schema } }, async (request, reply) => respond(reply, async () => {
            const proof = await requireManagedOperationRequest(request, request.body, [MANAGED_RESIZE_ACTION_ID_V1]);
            if (proof.requestId !== request.body.requestId) throw new ManagedMachineError('request_conflict');
            return reportManagedResize(request.body);
        }));
    app.post("/v1/machines/managed/controller/submit-intent", { preHandler: app.authenticate, schema: { body: ManagedControllerCurrentnessV1Schema } }, async (request, reply) => respond(reply, async () => {
        if (request.headers[MANAGED_POLICY_PROOF_HEADER] !== undefined) await requireManagedPolicyRequest(request, '/v1/machines/managed/controller/submit-intent', request.body, 'submit');
        else await requireManagedOperationRequest(request, request.body, effects);
        return submitManagedIntent(request.body);
    }));
    app.post("/v1/machines/managed/controller/report-intent", { preHandler: app.authenticate, schema: { body: ManagedControllerIntentReportV1Schema } }, async (request, reply) => respond(reply, async () => {
        if (request.headers[MANAGED_POLICY_PROOF_HEADER] !== undefined) {
            await requireManagedPolicyRequest(request, '/v1/machines/managed/controller/report-intent', request.body, 'report');
            return reportManagedIntent(request.body,
                { io: app.machineDaemonPresence });
        }
        await requireManagedOperationRequest(request, request.body, effects, { submittedReport: true });
        return reportManagedIntent(request.body,
            { io: app.machineDaemonPresence });
    }));
    app.post(managedMachineActionEndpointPathV1("machines.managed.list"), { preHandler: app.authenticate, schema: { body: ManagedMachineActionInputSchemasV1["machines.managed.list"], response: { 200: ManagedMachineActionOutputSchemasV1["machines.managed.list"] } } }, async (request, reply) => respond(reply, async () => {
        const admitted = request.externalActionDeploymentTargetRetentionAdmission;
        if (admitted?.kind === 'restore-read') return { machines: admitted.machines };
        const result = await listManagedMachines({ actorAccountId: request.userId, input: request.body });
        // The inventory owner has already projected each row for this Account.
        reply.serializer(JSON.stringify);
        return result;
    }));
    app.post(managedMachineActionEndpointPathV1("machines.managed.get"), { preHandler: app.authenticate, schema: {
        body: z.union([ManagedMachineActionInputSchemasV1["machines.managed.get"], ManagedGetBatchInputV1Schema]),
        response: { 200: z.union([ManagedMachineActionOutputSchemasV1["machines.managed.get"], ManagedGetBatchOutputV1Schema]) },
    } }, async (request, reply) => respond(reply, async () => {
        if ('managedIds' in request.body) {
            // Signed Get purposes may carry one reviewed target or a retained snapshot.
            if (request.externalActionExecutionAuthorized) throw new ManagedMachineError('permission_denied');
            return getManagedMachineBatch({ actorAccountId: request.userId, input: request.body });
        }
        const binding = request.externalActionExecutionAuthorizationBinding;
        const enrolledMachineId = readManagedGuestLookupMachineId(binding)
            ?? (binding?.actionId === SESSION_HANDOFF_ACTION_ID_V1 ? binding.handoffAdmission?.targetMachineId : undefined);
        return request.externalActionDeploymentChildAdmission?.snapshotManagedMachine
            ?? getManagedMachine({ actorAccountId: request.userId, input: request.body,
                includeBrokerRental: !request.externalActionExecutionAuthorized && isNonMachinePresentUserSignIn(request),
                includeForegroundPairing: 'includeForegroundPairing' in request.body && request.body.includeForegroundPairing === true
                    && !request.externalActionExecutionAuthorized
                    && isPairingPresentUserSignIn(request, request.authMachineId ?? null, undefined),
                ...(enrolledMachineId ? { enrolledMachineId } : {}) });
    }));
    app.post(managedMachineActionEndpointPathV1(MANAGED_DELETE_ACTION_ID_V1), { preHandler: app.authenticate, schema: {
        body: ManagedInventoryDeleteRequestV1Schema, response: {
            200: ManagedInventoryDeleteOutputV1Schema, 403: ManagedErrorV1Schema, 404: ManagedErrorV1Schema,
            409: ManagedErrorV1Schema, 503: ManagedErrorV1Schema,
        },
    } }, async (request, reply) => {
        const { body } = request;
        const { teamId } = body.providerInventory;
        if (!isVerifiedPresentPersonRequest(request)) return reply.code(403).send({ code: 'permission_denied' });
        const { env } = await readRequestHomeEnvAndSettingsRevision(request);
        const authentication = teamId ? await readTeamOperationAuthenticationFromRequest(request, env) : undefined;
        const refusal = await inTx(async tx => {
            await requireManagedHomeInTx(tx, body.homeId);
            return authorizeComputeAdministrationInTx(tx, { actorAccountId: request.userId, teamId, authentication });
        }, { readOnly: true }).catch(error => {
            if (!(error instanceof ManagedMachineError)) throw error;
            return error.code;
        });
        if (refusal) return reply.code(403).send({ code: 'permission_denied' });
        const outcome = await deleteHomeComputeInventoryResource(body, { actorAccountId: request.userId, env, signal: request.signal, fetch: globalThis.fetch });
        if (outcome.ok) return reply.send({ kind: outcome.kind });
        const status = outcome.code === 'provider_unavailable' || outcome.code === 'inventory_connection_unavailable' ? 503
            : outcome.code === 'inventory_resource_missing' ? 404
                : outcome.code === 'permission_denied' || outcome.code === 'broker_signer_unavailable' ? 403 : 409;
        return reply.code(status).send({ code: outcome.code });
    });

    app.post(managedMachineActionEndpointPathV1("machines.managed.cancel"), { preHandler: app.authenticate, schema: { body: ManagedMachineActionInputSchemasV1["machines.managed.cancel"], response: { 200: ManagedMachineActionOutputSchemasV1["machines.managed.cancel"] } } }, async (request, reply) => respond(reply, async () => {
        await requireManagedOperationRequest(request, request.body, MANAGED_HTTP_EFFECT_ACTION_IDS_V1.cancel, { creationMutation: true });
        const { runId } = request.body;
        if (runId) {
            const { machine, runRevision } = await cancelManagedWaitingRun(request.userId, { ...request.body, runId });
            if (runRevision !== undefined) {
                const lifecyclePoolSelections = app.machineDaemonPresence
                    ? await prepareWorkflowRunLifecyclePoolSelections({ runId, io: app.machineDaemonPresence }) : undefined;
                await cancelWorkflowRun({ accountId: request.userId, runId, expectedRevision: runRevision, lifecyclePoolSelections,
                    authentication: request.authAuthority ? readSessionAccessAuthenticationFromRequest(request) : undefined });
            }
            return { machine };
        }
        return cancelManagedCreation({ actorAccountId: request.userId, input: request.body },
            request.externalActionExecutionAuthorizationBinding?.managedAdmission?.actionId === 'machines.managed.cancel'
                && request.externalActionExecutionAuthorizationBinding.managedAdmission.authority === 'creator_recovery'
                ? { admittedCreationRecovery: true } : {});
    }));
    app.post("/v1/machines/managed/controller/admit", { preHandler: app.authenticate, schema: { body: ManagedAdmissionInputV1Schema } }, async (request, reply) => respond(reply, async () => {
        const controller = resolveManagedAcquireReviewV1(request.body.input).controller;
        if (readPluginInstallationPublisherHeaderValue(request.headers)) {
            const body = request.body;
            if (!controller || body.input.selection.kind !== 'preset'
                || body.acquisitionMode !== 'resource-bound' || body.continuationPresent || body.reuseIdle
                || body.originalActionEnvelope || body.preparedAttachment || !body.requestEnvelopeDigest) {
                throw new ManagedMachineError('permission_denied');
            }
            const custodianAccountId = await requireWorkflowSandboxPublisher(request,
                '/v1/machines/managed/controller/admit', body.requestId, controller);
            return await admitManagedAcquire({ custodianAccountId, requesterAccountId: request.userId, machinePolicySandbox: true,
                workflowRunControllerId: controller.machineId, requestEnvelopeDigest: body.requestEnvelopeDigest,
                authentication: readTeamOperationAuthenticationFromRequest(request), input: body });
        }
        let authority: Readonly<{ requestId: string; custodianAccountId: string }>;
        let ownPress = false;
        // Asked for by a computer that names no manager for it: the Home makes it, for a Session's start or by itself.
        const homeMadeAlone = request.externalActionExecutionAuthorizationBinding?.actionId === MANAGED_ACQUIRE_ACTION_ID_V1
            && request.externalActionReviewedChildAdmission === undefined && request.body.presetPolicy === undefined
            && !controller && request.body.input.selection.kind === 'preset';
        const homeMade = homeMadeAlone || readsHomeMadeSessionPreset(request);
        if (controller) authority = requireManagedControllerProof(request, controller.machineId, MANAGED_HTTP_EFFECT_ACTION_IDS_V1.acquire);
        else if (request.externalActionExecutionAuthorized === true) {
            const machine = await inReadSnapshot(async tx => {
                if (homeMade) {
                    const caller = await resolveHomeMadeSessionCallerInTx(tx, request.externalActionExecutionMachineId, request.userId);
                    if (!caller) throw new ManagedMachineError('permission_denied');
                    return caller;
                }
                const candidate = request.externalActionExecutionMachineId ? await tx.machine.findUnique({
                    where: { id: request.externalActionExecutionMachineId },
                    select: { id: true, accountId: true, kind: true, managedResource: { select: { id: true } } },
                }) : null;
                const executor = await resolveSignedManagedAccountExecutorInTx(tx, candidate, { custodianAccountId: request.userId });
                if (!executor) throw new ManagedMachineError('permission_denied');
                return executor;
            });
            authority = requireManagedControllerProof(request, machine.id, MANAGED_HTTP_EFFECT_ACTION_IDS_V1.acquire);
        } else { requireManagedPresentUser(request); ownPress = true; authority = { requestId: request.body.requestId, custodianAccountId: request.userId }; }
        const rootBinding = request.externalActionExecutionAuthorizationBinding;
        const reviewedAcquire = request.externalActionReviewedChildAdmission;
        const reviewedSessionAcquire = isSessionSpawnNewActionIdV1(rootBinding?.actionId ?? '')
            && reviewedAcquire?.actionId === MANAGED_ACQUIRE_ACTION_ID_V1
            && reviewedAcquire.role === 'acquire-session-sandbox';
        const reviewedWorkflowAcquire = rootBinding?.actionId === WORKFLOW_RUN_START_ACTION_ID_V1
            && reviewedAcquire?.actionId === MANAGED_ACQUIRE_ACTION_ID_V1;
        const reviewedCreationAcquire = reviewedSessionAcquire || reviewedWorkflowAcquire;
        const custodianAccountId = authority.custodianAccountId;
        const requestId = reviewedCreationAcquire ? request.body.requestId : authority.requestId;
        if (requestId !== request.body.requestId) throw new ManagedMachineError("request_conflict");
        const requestEnvelopeDigest = request.externalActionExecutionRequestEnvelopeDigest ?? request.body.requestEnvelopeDigest;
        if (!requestEnvelopeDigest || (request.externalActionExecutionRequestEnvelopeDigest && request.body.requestEnvelopeDigest
            && request.externalActionExecutionRequestEnvelopeDigest !== request.body.requestEnvelopeDigest)) throw new ManagedMachineError('permission_denied');
        if (request.body.preparedAttachment) {
            const root = request.body.originalActionEnvelope;
            const projected = root && readExternalActionManagedAcquireAdmission(root);
            if (!controller || !rootBinding || !root || !projected || reviewedCreationAcquire
                || rootBinding.accountId !== custodianAccountId
                || rootBinding.installationId !== controller.installationId || rootBinding.managedAcquireDelegation
                || rootBinding.workflowActionOrigin || rootBinding.sessionActionOrigin || rootBinding.target.kind !== 'machine'
                || rootBinding.serverIdentityId !== request.body.input.selection.homeId
                || !isExternalActionAuthorizationBoundToEnvelope(rootBinding, {
                    actionId: MANAGED_ACQUIRE_ACTION_ID_V1, machineId: controller.machineId, envelope: root,
                }) || !sameManagedInput(projected.input, request.body.input)
                || projected.continuationPresent) throw new ManagedMachineError('permission_denied');
        } else if (!reviewedCreationAcquire && (homeMadeAlone || request.body.presetPolicy !== undefined || request.body.originalActionEnvelope !== undefined)) {
            const root = request.body.originalActionEnvelope;
            const projected = root && readExternalActionManagedAcquireAdmission(root);
            const binding = request.externalActionExecutionAuthorizationBinding;
            const bound = root && (binding ? isExternalActionAuthorizationBoundToEnvelope(binding, {
                actionId: 'machines.managed.acquire', machineId: binding.machineId, envelope: root,
            }) : root.requestId === requestId && computeExternalActionRequestEnvelopeDigestV1(root) === requestEnvelopeDigest);
            if (request.body.input.selection.kind !== 'preset' || (!request.body.presetPolicy && !ownPress && !homeMade) || !root || !projected
                || !bound
                || !sameManagedInput(projected.input, request.body.input)
                // Only a person's own App leaves a Start with the Home.
                || homeMadeAlone && projected.continuationPresent
                || projected.continuationPresent !== request.body.continuationPresent) throw new ManagedMachineError('permission_denied');
        }
        const workflowRoot = reviewedWorkflowAcquire && rootBinding
            ? ExternalActionRetainedWorkflowRootV1Schema.parse({ binding: projectExternalActionEncryptionBindingV2(rootBinding),
                envelope: request.body.originalActionEnvelope }) : undefined;
        // A device that makes the computer itself sends the policy it chose along.
        const pressed = ownPress && !request.body.presetPolicy && request.body.originalActionEnvelope?.v === 1
            ? ManagedAcquireInputV1Schema.parse(request.body.originalActionEnvelope.input) : undefined;
        if ('homeFunding' in request.body.input && request.body.input.homeFunding
            && !pressed) {
            throw new ManagedMachineError('acquisition_disabled');
        }
        const keepReady = pressed && 'keepReady' in pressed && pressed.keepReady;
        const homeCreation = keepReady ? { required: true as const, keepReady }
            : pressed ? { agentStart: pressed.agentStart } : homeMade ? { required: true as const } : undefined;
        return await admitManagedAcquire({ custodianAccountId, requesterAccountId: request.userId, homeCreation,
            personStartDigest: request.externalActionManagedPersonStartDigest,
            ...(pressed && 'brokerRental' in request.body.input && request.body.input.brokerRental
                ? { brokerRentalPress: { signal: createRequestAbortSignal(reply),
                    resolveHomeConnectionDescriptor: options.resolveHomeConnectionDescriptor } } : {}),
            ...(reviewedSessionAcquire
                ? rootBinding?.sessionPresetAcquisition ? { sessionPresetAcquisition: rootBinding.sessionPresetAcquisition }
                    : { machinePolicySandbox: true } : {}),
            ...(workflowRoot ? { workflowRoot } : {}),
            managedAcquireDelegation: rootBinding?.managedAcquireDelegation,
            authentication: readTeamOperationAuthenticationFromRequest(request), requestEnvelopeDigest, input: request.body });
    }));
    app.post("/v1/machines/managed/controller/context", { preHandler: app.authenticate, schema: { body: ManagedControllerContextInputV1Schema } }, async (request, reply) => respond(reply, async () => {
        return await inReadSnapshot(async tx => {
            // The signed HTTP purpose already bound this Session to its creation and installed controller.
            const boundSession = request.externalActionExecutionAuthorized === true && request.body.sessionId !== undefined
                && isSessionSpawnNewActionIdV1(request.externalActionEffectActionId ?? '');
            const proof = boundSession ? { requestAuthority: 'creation' as const, row: await readManagedMachineInTx(tx, request.body) }
                : request.headers[MANAGED_POLICY_PROOF_HEADER] !== undefined
                ? await requireManagedPolicyRequest(request, '/v1/machines/managed/controller/context', request.body, 'read', tx)
                : await requireManagedOperationRequest(request, request.body, [...effects, 'machines.managed.credentials.install', MANAGED_EXEC_ACTION_ID_V1],
                    { retainedContext: true, snapshot: tx, workflowSandboxPath: '/v1/machines/managed/controller/context' });
            if (readPluginInstallationPublisherHeaderValue(request.headers)
                && (request.body.includeEnrollmentInstallation || request.body.includeNativeCredentialBindings)) {
                throw new ManagedMachineError('permission_denied');
            }
            const { row } = proof;
            // Enrollment recovery seals its child against the retained creation,
            // even when Inspect carries a fresh intent request of its own.
            const requestAuthority = request.body.includeEnrollmentInstallation
                && isManagedEnrollmentRecoveryChildV1(request.externalActionEffectActionId ?? '', 'machines.agentIsolation.preview')
                ? 'creation' : 'requestAuthority' in proof ? proof.requestAuthority : managedRequestAuthority(request);
            if (request.body.includeEnrollmentInstallation && requestAuthority !== 'creation') throw new ManagedMachineError('permission_denied');
            const nativeRoot = request.externalActionExecutionAuthorizationBinding?.managedAdmission;
            if (request.body.includeNativeCredentialBindings && (request.externalActionEffectActionId !== 'machines.managed.credentials.install'
                || nativeRoot?.actionId !== 'machines.managed.credentials.install'
                || nativeRoot.input.homeId !== row.homeId || nativeRoot.input.managedId !== row.id)) {
                throw new ManagedMachineError('permission_denied');
            }
            const requestId = requestAuthority === 'creation' ? row.admittedActionRequestId : readManagedCurrentRequestId(row);
            const current = await requireCurrentManagedMachineRowInTx(tx, row, { ...request.body, requestId,
                ...('wakeTakeover' in proof && proof.wakeTakeover ? { controller: readManagedController(row)! } : {}),
            }, { requestAuthority, allowInactiveCurrentIntent: requestAuthority === 'intent' });
            if (request.externalActionEffectActionId === MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1
                || 'accountContext' in proof && proof.accountContext) {
                requireReviewedManagedOneOffEnrollment(current);
            }
            if (request.body.includeNativeCredentialBindings && request.headers[MANAGED_CREDENTIAL_CLAIM_CENSUS_HEADER_V1] === '1') {
                return { requestId };
            }
            const enrollment = request.body.includeEnrollmentInstallation ? await (async () => {
                if (!current.enrolledMachineId) throw new ManagedMachineError('permission_denied');
                const guest = await tx.machine.findUnique({ where: { id: current.enrolledMachineId }, select: {
                    id: true, accountId: true, kind: true, installationId: true, installationMlDsa65PublicKey: true,
                    installationXWingPublicKey: true,
                    revokedAt: true, replacedByMachineId: true,
                } });
                if (!guest?.installationId || guest.accountId !== readManagedEnrollmentAccountId(current)) throw new ManagedMachineError('permission_denied');
                const access = projectManagedControllerAccess(guest, { installationId: guest.installationId });
                const recipient = projectMachineInstallationRecipient(guest);
                if (!access || !recipient) throw new ManagedMachineError('permission_denied');
                return {
                    machineId: guest.id, installationId: guest.installationId, installationMlDsa65PublicKey: access.installationMlDsa65PublicKey,
                    installationXWingPublicKey: recipient.installationXWingPublicKey,
                };
            })() : undefined;
            const native = request.body.includeNativeCredentialBindings ? await (async () => {
                if (nativeRoot?.actionId !== 'machines.managed.credentials.install') throw new ManagedMachineError('permission_denied');
                const authentication = readTeamOperationAuthenticationFromRequest(request);
                return readQualifiedSessionTeamCredentialNativeDeliveriesForManagedMachineInTx(tx, {
                    accountId: request.userId, request: nativeRoot.input, authentication: {
                        env: process.env, authority: authentication.authenticationAuthority,
                        authenticationEvidence: authentication.authenticationEvidence,
                    },
                });
            })() : undefined;
            if (native && !native.ok) throw new ManagedMachineError('credential_unavailable');
            const machine = projectManagedMachine(current);
            const presetContentOverride = isManagedOpaquePresetMachineV1(machine)
                ? readManagedOpaquePresetContentOverride(current)
                : undefined;
            return ManagedControllerContextOutputV1Schema.parse({ machine, requestId,
                ...('accountContext' in proof && proof.accountContext ? { guestCli: readServerGuestCliIdentity() } : {}),
                ...(isManagedOpaquePresetMachineV1(machine) ? {
                    presetContent: readManagedOpaquePresetContent(current),
                    ...(presetContentOverride ? { presetContentOverride } : {}),
                } : {}),
                ...(native?.ok ? { nativeCredentialBindings: native.ownedBindings,
                    nativeCredentialDesiredBindingKeys: native.desiredBindings.map(binding => binding.safeFacet.bindingKey) } : {}),
                ...(enrollment ? { enrollmentInstallation: enrollment } : {}) });
        });
    }));
    app.post("/v1/machines/managed/controller/current", { preHandler: app.authenticate, schema: { body: ManagedControllerCurrentInputV1Schema } }, async (request, reply) => respond(reply, async () => {
        return await inReadSnapshot(async tx => {
            const proof = request.headers[MANAGED_POLICY_PROOF_HEADER] !== undefined
                ? await requireManagedPolicyRequest(request, '/v1/machines/managed/controller/current', request.body, 'current', tx)
                : await requireManagedOperationRequest(request, request.body, MANAGED_HTTP_EFFECT_ACTION_IDS_V1.controllerWithCredentialInstall, { reads: true, snapshot: tx, workflowSandboxPath: '/v1/machines/managed/controller/current' });
            const requestAuthority = 'requestAuthority' in proof ? proof.requestAuthority : managedRequestAuthority(request);
            const row = await requireCurrentManagedMachineRowInTx(tx, proof.row, request.body,
                { requestAuthority, allowInactiveCurrentIntent: requestAuthority === 'intent' });
            if (request.externalActionEffectActionId === 'machines.managed.credentials.install') {
                const native = request.externalActionExecutionAuthorizationBinding?.managedAdmission;
                if (native?.actionId !== 'machines.managed.credentials.install'
                    || native.input.homeId !== row.homeId || native.input.managedId !== row.id) {
                    throw new ManagedMachineError('permission_denied');
                }
            }
            return { machine: projectManagedMachine(row) };
        });
    }));
    app.post("/v1/machines/managed/controller/submit", { preHandler: app.authenticate, schema: { body: ManagedControllerSubmitInputV1Schema } }, async (request, reply) => respond(reply, async () => {
        await requireManagedOperationRequest(request, request.body, MANAGED_HTTP_EFFECT_ACTION_IDS_V1.acquireOrRetry, { workflowSandboxPath: '/v1/machines/managed/controller/submit' });
        return await submitManagedAcquire(request.body);
    }));
    app.post("/v1/machines/managed/controller/report", { preHandler: app.authenticate, schema: { body: z.union([
        ManagedControllerReportV1Schema, ManagedControllerCredentialDeliveryReportV1Schema, ManagedMachineSignInOccurrenceReportV1Schema,
    ]) } }, async (request, reply) => respond(reply, async () => {
        if ('signInOccurrence' in request.body) {
            const proof = requireManagedControllerProof(request, request.body.controller?.machineId,
                MANAGED_HTTP_EFFECT_ACTION_IDS_V1.acquireOrRetry);
            if (request.externalActionEffectActionId === MANAGED_ACQUIRE_ACTION_ID_V1
                && proof.requestId !== request.body.requestId) throw new ManagedMachineError('request_conflict');
            return await reportManagedMachineSignInOccurrence(request.body, request.userId, proof.custodianAccountId);
        }
        if ('credentialDelivery' in request.body) {
            const { custodianAccountId, requestId: actionRequestId } = requireManagedControllerProof(request, request.body.controller?.machineId, MANAGED_HTTP_EFFECT_ACTION_IDS_V1.credentialInstall);
            const correlation = request.body;
            const root = request.externalActionExecutionAuthorizationBinding?.managedAdmission;
            const delivery = correlation.credentialDelivery;
            if (root?.actionId !== 'machines.managed.credentials.install'
                || !sameManagedInput(root.input, delivery.request)
                || root.input.homeId !== correlation.homeId || root.input.managedId !== correlation.managedId) {
                throw new ManagedMachineError('permission_denied');
            }
            return inTx(async tx => {
                const authentication = readTeamOperationAuthenticationFromRequest(request);
                const authority = {
                    ...delivery.request, accountId: request.userId, operation: delivery.request.operation ?? 'install',
                    requestId: actionRequestId, authentication: { env: process.env,
                        authority: authentication.authenticationAuthority, authenticationEvidence: authentication.authenticationEvidence },
                };
                if ('phase' in delivery) {
                    const submitted = await submitSessionTeamCredentialNativeDeliveryInTx(tx, authority, { correlation, custodianAccountId });
                    if (!submitted.ok) throw new ManagedMachineError(submitted.code === 'credential_unavailable' ? submitted.code : 'request_conflict');
                    const machine = projectManagedMachine(submitted.machine);
                    // A preset's content leaves only through the context read, which the controller asks next.
                    const qualifiedContext = submitted.submitted && !isManagedOpaquePresetMachineV1(machine)
                        && request.headers[MANAGED_CREDENTIAL_CLAIM_CENSUS_HEADER_V1] === '1'
                        ? { machine, requestId: correlation.requestId, nativeCredentialBindings: submitted.census.ownedBindings,
                            nativeCredentialDesiredBindingKeys: submitted.census.desiredBindings.map(binding => binding.safeFacet.bindingKey) }
                        : undefined;
                    return ManagedControllerCredentialDeliverySubmitOutputV1Schema.parse({ machine, submitted: submitted.submitted,
                        ...(qualifiedContext ? { qualifiedContext } : {}) });
                }
                const row = await requireCurrentManagedMachineInTx(tx, correlation, { requestAuthority: 'intent', allowInactiveCurrentIntent: true });
                if (row.custodianAccountId !== custodianAccountId) throw new ManagedMachineError('permission_denied');
                const accepted = await readSessionTeamCredentialNativeSelectionInTx(tx, { sessionId: delivery.request.sessionId });
                if (!accepted.ok || accepted.binding.managedId !== row.id
                    || delivery.result.kind === 'confirmed' && !sameManagedInput(delivery.result.binding, accepted.binding.safeFacet)) {
                    throw new ManagedMachineError('permission_denied');
                }
                const completion = await completeSessionTeamCredentialNativeDeliveryInTx(tx, { ...authority,
                    outcome: delivery.result.kind, appliedPolicy: delivery.appliedPolicy });
                return ManagedControllerCredentialDeliveryReportOutputV1Schema.parse({
                    machine: projectManagedMachine(row),
                    credentialDeliveryResult: completion.ok ? delivery.result : { kind: 'unknown', code: completion.code },
                });
            });
        }
        if (request.headers[MANAGED_POLICY_PROOF_HEADER] !== undefined) {
            const { carrier } = await requireManagedPolicyRequest(request, '/v1/machines/managed/controller/report', request.body, 'reconcile');
            const cleanupReconciliation = carrier.purpose.kind === 'creation-cleanup';
            // Cancel may have preceded publication of the native target. The
            // admitted Delete must reconcile that acquisition before removing it.
            if ((cleanupReconciliation
                ? (request.body.result.kind === 'rejected' && request.body.observation?.availability !== 'absent')
                : (!request.body.observation || request.body.result.kind !== 'bound'))
                || request.body.bootstrapInstalled || ('configurationFacts' in request.body && request.body.configurationFacts)) throw new ManagedMachineError('permission_denied');
            return await reportManagedAcquire(request.body, { requestAuthority: 'intent', cleanupReconciliation });
        }
        const proof = await requireManagedOperationRequest(request, request.body, effects, {
            workflowSandboxPath: '/v1/machines/managed/controller/report',
            ...(request.body.result.kind === 'bound' && request.body.observation && !request.body.bootstrapInstalled
                && !('configurationFacts' in request.body && request.body.configurationFacts)
                ? { finishesScheduledCreation: true } : {}),
        });
        return await reportManagedAcquire(request.body, {
            requestAuthority: proof.requestAuthority,
            scheduledCreation: 'run' in proof,
        });
    }));
    app.post("/v1/machines/managed/controller/create-bootstrap-credential", { preHandler: app.authenticate, schema: { body: ManagedBootstrapCredentialCreateV1Schema } }, async (request, reply) => respond(reply, async () => {
        await requireManagedOperationRequest(request, request.body, MANAGED_HTTP_EFFECT_ACTION_IDS_V1.acquireOrRetry,
            { scheduledCreationPath: '/v1/machines/managed/controller/create-bootstrap-credential' });
        return await createManagedBootstrapCredential(request.body);
    }));
    app.post("/v1/machines/managed/controller/enrollment-context", { preHandler: app.authenticate,
        schema: { body: z.union([ManagedEnrollmentCorrelationV1Schema, ManagedRestrictedEnrollmentActionV1Schema,
            ManagedPairingApprovalActionV1Schema, ManagedBrokerRentalEnrollmentActionV1Schema]) } }, async (request, reply) => respond(reply, async () => {
        const body = request.body;
        if ('brokerRentalEnrollment' in body) {
            requireManagedPresentUser(request);
            if (request.externalActionExecutionAuthorized) throw new ManagedMachineError('permission_denied');
            reply.header('Cache-Control', 'no-store');
            return enrollManagedBrokerRental({ accountId: request.userId, body, signal: createRequestAbortSignal(reply),
                resolveEnrollmentExpiry: async () => terminalAuthRequestExpiresAt(new Date(),
                    resolveTerminalAuthRequestPolicyFromEnv(await readRequestHomeEnv(request))) });
        }
        if ('pairingApproval' in body) {
            reply.header('Cache-Control', 'no-store');
            const { pairingApproval, ...correlation } = body;
            let publicKey: ReturnType<typeof decodeBase64>;
            try { publicKey = decodeBase64(pairingApproval.publicKey); }
            catch { throw new ManagedMachineError('invalid_request'); }
            if (publicKey.length !== 32) throw new ManagedMachineError('invalid_request');
            const publicKeyHex = encodeHex(publicKey);
            const requestHomeEnv = await readRequestHomeEnv(request);
            const terminalAuthPolicy = resolveTerminalAuthRequestPolicyFromEnv(requestHomeEnv);
            const isTerminalAuthExpired = (createdAt: Date) => Date.now() > terminalAuthRequestExpiresAt(createdAt, terminalAuthPolicy);
            const relay = 'pairing' in pairingApproval ? pairingApproval.pairing : null;
            const approve = async (tx: Tx) => {
                const scheduled = relay && await requireScheduledManagedCreationPublisherInTx(tx, request,
                    '/v1/machines/managed/controller/enrollment-context', await readManagedMachineInTx(tx, correlation));
                const { row, binding } = scheduled
                    ? {
                        row: await requireManagedEnrollmentRowInTx(tx, scheduled.row, correlation,
                            { controllerCustodianAccountId: scheduled.custodianAccountId }),
                        binding: readManagedController(scheduled.row),
                    }
                    : await requireSignedManagedEnrollmentInTx(tx, request, correlation, 'pairing');
                const enrollmentAccountId = readManagedEnrollmentAccountId(row);
                if (!binding || (scheduled ? scheduled.requestId !== correlation.requestId : enrollmentAccountId !== request.userId)) {
                    throw new ManagedMachineError('permission_denied');
                }
                if (row.enrolledMachineId || row.desired === 'delete') throw new ManagedMachineError('enrollment_retired');
                const approvingSignInId = (scheduled ? request.authSignInId : request.externalActionBoundMachineSignInId)?.trim() || '';
                const current = approvingSignInId && await auth.isSignedCredentialCurrent(tx, {
                    accountId: request.userId, tokenEpoch: request.authTokenEpoch, signInId: approvingSignInId,
                    legacySignIn: request.authLegacySignIn,
                });
                if (row.controllerMachineId !== binding.machineId || row.controllerInstallationId !== binding.installationId
                    || !current || (scheduled && current.signIn?.machineId !== binding.machineId)
                    || !await hasFullControllerInTx(tx, request.userId, binding.machineId, binding.installationId)) {
                    throw new ManagedMachineError('permission_denied');
                }
                if (!scheduled && !(await readManagedEnrollmentAccessInTx(tx, row)).controllerPairingAllowed) {
                    throw new ManagedPairingApprovalError({ status: 'present_user_required' });
                }
                await acquireAccountSessionOwnerMetadataFenceInTx(tx, enrollmentAccountId, 'content');
                const terminal = await tx.terminalAuthRequest.findUnique({ where: { publicKey: publicKeyHex } });
                if (!terminal) throw new ManagedPairingApprovalError({ status: 'not_found' });
                if (readHostedForegroundPairingManagedId(terminal.id) !== null) throw new ManagedMachineError('enrollment_retired');
                if (isTerminalAuthExpired(terminal.createdAt)) throw new ManagedPairingApprovalError({ status: 'expired' });
                if (!terminal.supportsV2 || !terminal.claimSecretHash || terminal.deploymentAppEnrollment !== null) {
                    throw new ManagedPairingApprovalError({ status: 'update_required' });
                }
                const candidate = MachineInstallationPairingCandidateV1Schema.safeParse(terminal.installationBindingCandidate);
                if (!candidate.success || candidate.data.machineId !== pairingApproval.machineId
                    || candidate.data.installationId !== pairingApproval.installationId) {
                    throw new ManagedMachineError('enrollment_retired');
                }
                const retained = readManagedPairingBinding(row.admittedInput);
                const retainedMatches = retained?.requestId === correlation.requestId && retained.terminalAuthRequestId === terminal.id
                    && retained.machineId === pairingApproval.machineId && retained.installationId === pairingApproval.installationId;
                const pairingSecret = relay && Buffer.from(relay.secretB64Url, 'base64url');
                if (relay && (!pairingSecret || relay.expiresAtMs <= Math.max(Date.now(), relay.createdAtMs)
                    || pairingApproval.machineId === binding.machineId || pairingApproval.installationId === binding.installationId
                    || !readVerifiedMachineInstallationPairingCandidateV1({
                        candidate: candidate.data, pairingSecret, terminalPublicKey: publicKey,
                        homeId: row.homeId, accountId: enrollmentAccountId,
                    }))) throw new ManagedMachineError('enrollment_retired');
                if (!retainedMatches) {
                    if (scheduled) {
                        const refusal = await readScheduledEnrollmentRefusalInTx(tx, row, scheduled.run);
                        if (refusal) {
                            await retireScheduledEnrollmentInTx(tx, row, scheduled.run, refusal);
                            return { refused: refusal } as const;
                        }
                    }
                    if (retained) {
                        if (request.externalActionEffectActionId !== MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1) {
                            throw new ManagedMachineError('enrollment_retired');
                        }
                        const signIn = await tx.accountSignIn.findUnique({ where: { id: retained.terminalAuthRequestId }, select: { id: true } });
                        if (signIn) {
                            if (readCurrentPairingBinding(row) && !await consumeUnclaimedTerminalAuthRequestInTx(tx, signIn.id, 'replace')) {
                                throw new ManagedMachineError('enrollment_retired');
                            }
                            await revokePendingManagedPairingInTx(tx, row);
                        }
                    }
                    const managedPairingBinding = {
                        requestId: correlation.requestId, terminalAuthRequestId: terminal.id,
                        machineId: pairingApproval.machineId, installationId: pairingApproval.installationId, publicKeyHex,
                        approvingControllerMachineId: binding.machineId, approvingControllerInstallationId: binding.installationId,
                        approvingSignInId,
                    } satisfies ManagedPairingBinding;
                    const admittedInput = readManagedJsonEqualityOperand(row.admittedInput);
                    const updated = await tx.managedMachine.updateMany({ where: {
                        id: row.id, admittedActionRequestId: row.admittedActionRequestId, intentRevision: correlation.expectedIntentRevision,
                        creationState: 'active', allocation: 'bound', desired: { not: 'delete' }, archivedAt: null, enrolledMachineId: null,
                        admittedInput: { equals: admittedInput },
                    }, data: { admittedInput: { ...readManagedAdmissionState(row.admittedInput), managedPairingBinding } } });
                    if (updated.count !== 1) throw new ManagedMachineError('enrollment_retired');
                }
                const answer = !('pairing' in pairingApproval) ? pairingApproval : {
                    response: retainedMatches && terminal.responseAccountId === enrollmentAccountId && terminal.response
                        ? terminal.response
                        : encodeBase64(sealTerminalProvisioningV3TokenOnlyPayload({
                            terminalEphemeralPublicKey: publicKey,
                            pairingSecret: Buffer.from(pairingApproval.pairing.secretB64Url, 'base64url'),
                            createdAtMs: pairingApproval.pairing.createdAtMs, expiresAtMs: pairingApproval.pairing.expiresAtMs, randomBytes,
                        })),
                    responseKind: 'tokenOnly' as const,
                    installationBinding: undefined,
                };
                const completion = await completeTerminalAuthRequestInTx(tx, {
                    accountId: enrollmentAccountId, publicKeyHex, response: answer.response, responseKind: answer.responseKind,
                    restricted: false, requestedUnattendedAccess: false, submittedInstallationBinding: answer.installationBinding,
                    bindingHomeId: row.homeId, requestHomeEnv,
                    authenticationEvidence: scheduled ? undefined : request.authTokenAuthenticationEvidence,
                    isTerminalAuthExpired, signInMethod: MANAGED_PAIRING_SIGN_IN_METHOD,
                });
                if (completion.status !== 'success') throw new ManagedPairingApprovalError(completion);
                return completion.receipt;
            };
            const result = relay ? await inManagedMachinePublicationTx(correlation, approve) : await inTx(approve);
            if ('refused' in result) {
                reply.code(409);
                return { code: result.refused };
            }
            return result;
        }
        if ('restrictedEnrollment' in body) {
            reply.header('Cache-Control', 'no-store');
            const { restrictedEnrollment, ...correlation } = body;
            const conduct = async (tx: Tx) => {
                const { row, binding } = await requireSignedManagedEnrollmentInTx(tx, request, correlation, 'restricted');
                if (restrictedEnrollment.kind !== 'prepare') await acquireAccountSessionOwnerMetadataFenceInTx(tx, row.custodianAccountId, 'content');
                const context = await readRestrictedControllerEnrollmentInTx(tx, row, correlation.requestId,
                    { machineId: binding.machineId, installationId: binding.installationId });
                if (restrictedEnrollment.kind === 'prepare') return context;
                const allocation = { homeId: row.homeId, accountId: row.custodianAccountId, managedId: row.id };
                const machineId = restrictedEnrollment.kind === 'issue-machine-plain'
                    ? deriveManagedRestrictedMachineIdV1({ ...allocation, installationId: restrictedEnrollment.installation.installationId })
                    : restrictedEnrollment.installationBinding.machineId;
                if (row.enrolledMachineId && row.enrolledMachineId !== machineId) {
                    throw new ManagedMachineError('enrollment_retired');
                }
                if (context.kind === 'machine' && restrictedEnrollment.kind === 'issue-machine') {
                    return await issueRestrictedControllerMachineEnrollmentInTx(tx, { ...context, ...restrictedEnrollment, row,
                        controllerMachineId: binding.machineId,
                        homeId: row.homeId, accountId: row.custodianAccountId, requestId: correlation.requestId });
                }
                if (context.kind === 'machine-plain' && restrictedEnrollment.kind === 'issue-machine-plain') {
                    return await issueRestrictedPlainMachineEnrollmentInTx(tx, { ...allocation,
                        requestId: correlation.requestId, installation: restrictedEnrollment.installation });
                }
                if (context.kind === 'restricted' && restrictedEnrollment.kind === 'issue') {
                    return await issueRestrictedControllerEnrollmentInTx(tx, { ...context, managedId: row.id,
                        runId: correlation.requestId, registration: restrictedEnrollment });
                }
                throw new ManagedMachineError('intent_changed');
            };
            return restrictedEnrollment.kind === 'prepare' ? await inReadSnapshot(conduct) : await inTx(conduct);
        }
        return await inReadSnapshot(async tx => {
            const { custodianAccountId, row } = await requireManagedOperationRequest(request, body, effects, {
                snapshot: tx, scheduledCreationPath: '/v1/machines/managed/controller/enrollment-context',
            });
            return { machine: projectManagedMachine(await requireManagedEnrollmentRowInTx(tx, row, body,
                { controllerCustodianAccountId: custodianAccountId })) };
        });
    }));
}
