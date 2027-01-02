import { WORKFLOW_PRESET_MANAGED_BY_OTHER_MEMBER } from '@happier-dev/protocol/workflows/workflowOperationErrorCodeV1';
import { isManagedProviderResourceObservationAuthoritativeV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import type { Prisma } from '@prisma/client';
import { readStoppedComputerFilesDeletionWarningAt, reportStoppedComputerFilesDeletionNotices, type StoppedComputerFilesDeletion } from '@/app/activity/managedComputerNoticeEpisodes';
import { reportRefusedComputeSpendingLimit } from '@/app/sandboxes/computeNotices';
import { runHomeComputeInventoryPass, HOME_COMPUTE_INVENTORY_PERIOD_MS } from '@/app/sandboxes/homeComputeInventory';
import {
    allocateHostedSandbox, openHostedProvider, openManagedMachineProviderEffectHost, openRetainedHostedNativeGuest,
    runHostedGuestBootstrap, runManagedMachineProviderSandboxProvision, startEnrolledHostedGuest,
} from './hostedMachineProviderEffectHost';
import { ManagedMachineNativeRefusal } from '@happier-dev/cli-common/machines/managed/controllerErrors';
import { projectManagedEffectiveRetention, isFundedHostedMachine, isHostedBootstrapLoginRetirement, NEVER_REPORTED_MACHINE, isHomeManagedStartUnderway, isHomeProvidedMachine, isManagedMachineObservedAsleep, readHostedCredentialRef, type HostedCredentialRef } from '@/app/machines/managed/managedMachineProjection';
import type { ManagedWakeTargetV1 } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import { ManagedMachinePresetStoredContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import {
    HOSTED_SANDBOX_DELETE_AFTER_MS,
    isManagedOpaquePresetMachineV1,
    type ManagedHostedLifecycleV1,
    type ManagedMachineV1,
} from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { HOSTED_LAUNCH_REQUIRES_PLAIN_PRESET, POOL_KEEP_READY_MET } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import { digestManagedControllerPresetContentV1, projectManagedOpaquePresetAcquireResultV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { prepareManagedOpaquePresetReportV1 } from '@happier-dev/cli-common/machines/managed/presetAcquire';
import { randomBytes, randomUUID } from 'node:crypto';
import { admitManagedAcquire } from '@/app/machines/managed/managedAcquire';
import { admitHostedWakeStartInTx, reportManagedAcquire, submitManagedAcquire } from '@/app/machines/managed/managedMutations';
import { invalidateManagedMachineInTx, ManagedMachineError, projectManagedMachine, readHeldRunStart, readManagedAdmissionState, readManagedBrokerRental, readManagedCurrentRequestId, readManagedJsonEqualityOperand, readManagedOpaquePresetContent, readStoredOpaquePresetLaunch, type StoredManagedMachine } from '@/app/machines/managed/managedRows';
import { resolveHostedStoppedStorageRenewalAt } from './hostedStoppedStorageRenewal';
import { destroyHostedPresetMachine, HostedMachineGoneError, readHostedNativeTarget, reconcileMayExistHostedPresetOrphan, settleGoneHostedMachine, settleActiveHostedSandboxLeaseForMachineInTx } from '@/app/machines/managed/hostedMachineCleanup';
import { routeHomeBrokerRentalHold } from '@/app/deployments/privateBroker/admitHomeBrokerRental';
import { BROKER_COMPUTER_RENEWAL_LEAD_MS, recordHomeBrokerRentalLease, sweepHomeBrokerRentalLeases } from '@/app/deployments/privateBroker/homeBrokerRentalLifecycle';
import { settleManagedHomeCreationInTx } from '@/app/machines/managed/managedCreationBirth';
import {
    createHostedForegroundPairingInTx, prepareHostedForegroundPairingInTx, readHostedForegroundPairingBinding,
} from '@/app/machines/managed/hostedForegroundPairing';
import { machinePresetOccupiedSlotsWhere } from '@/app/machines/managed/machinePresetService';
import { hasMachineWorkSinceInTx, readHomeStartWakeTargetsInTx, readHomeUsageLimitResetsInTx } from '@/app/machines/managed/managedWake';
import { markPendingActivationFailed } from '@/app/session/pending/pendingMessageService';
import { publishHostedTelegramWakeFailure } from '@/app/plugins/webhooks/hostedTelegramStatusNotice';
import { emitPendingChanged } from '@/app/session/pending/publishPendingMutation';
import { readErasingAccounts } from '@/app/account/erasure/accountErasureIntent';
import { readAccountsPlanLapseStateInTx } from '@/app/plans/accountPlanEntitlement';
import {
    areHostedSandboxHoursUsedUpInTx,
    beginHostedSandboxLeaseInTx,
    releaseHostedSandboxHold,
    extendHostedSandboxLeaseInTx,
    extractHostedSandboxProviderResourceId,
    readPendingHostedSandboxReservation,
    recordHostedSandboxResourceInTx,
    sandboxReserveTx,
    SandboxCreditError,
    settleHostedSandboxLeaseInTx,
} from '@/app/sandboxes/sandboxLedger';
import { loadHomeCompute, moveHoldToNextHomeProviderInTx, moveToNextHomeProviderInTx, readHomeComputerLeaseLaunch, readHomeComputerLeaseProvidersInTx, readHomeComputerLeaseTargetInTx, recordHomeProviderRefusalInTx, reopenHomeComputerInTx,
    requireHomeComputerStartInTx, reserveHomeComputerInTx } from '@/app/sandboxes/homeComputeProviders';
import { AcquireResultV1Schema } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { HostedTermsOptInRequiredError } from '@/app/legal/termsAcceptance';
import { isTerminalAutomationRunState } from '@/app/automations/automationTypes';
import type { MachineAutomationRunSecretGrantV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { runRemoteHomeEnrollmentFlow, type HappierJsonExecutor } from '@happier-dev/cli-common/systemTasks';
import { readServerGuestCliIdentity } from '@/app/runtime/serverRelease';
import {
    PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
    derivePrivateProvisionBrokerIdsV1,
    readPrivateProvisionLatestEndV1,
    PrivateProvisionBrokerOperationCompletionAcceptedV1Schema,
    PrivateProvisionBrokerOperationResultV1Schema,
    type PrivateProvisionBrokerOperationCompletionV1,
    type PrivateProvisionBrokerOperationRequestV1,
} from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { isHappierCloudCredentialDeployment } from '@/app/serverUrls/effectiveServerUrls';
import { submitPrivateBrokerRequest, submitPrivateBrokerRequestWithStatus } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { BROKER_JOBS_PATH_V1, BrokerJobSuccessV1Schema } from '@happier-dev/protocol/broker/brokerJobV1';
import type { BrokerScheduledJobV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { BROKER_RENTAL_SCHEDULED_COMPLETE_PATH_V1, BrokerRentalScheduledDeliveryV1Schema,
    type BrokerRentalScheduledCompletionV1 } from '@happier-dev/protocol/broker/brokerRentalScheduledDeliveryV1';
import { BrokerRentalStartV1Schema } from '@happier-dev/protocol/broker/brokerRentalStartV1';
import { deriveBrokerRentalEventIdsV1, type BrokerRentalEventJobV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { deriveBrokerScheduledJobOperationIdV1 } from '@happier-dev/protocol/broker/brokerScheduledJobOperationIdV1';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { createHostedMachineMaterializer, readDeclaredHostedRetentionForProvider, readHostedMachineProvisionerTargetKey } from './hostedMachineProvisionerTargets';
import { retireHostedBootstrapLogin } from './hostedBootstrapLogin';
import { BROKER_SSH_CUSTODY_UNVERIFIED } from './hostedServerSshKeys';
import { findHostedGuestUpdate, startHostedGuest, updateHostedGuest } from './hostedGuestUpdate';
import { openHostedServerGuest, readHostedHomeAddress, readHostedHomeConnectionDescriptor } from './hostedServerGuest';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { isRecord } from '@happier-dev/protocol/common/records';
import { isJsonObject, StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { portableQueryChunks, portableQueryMaxChunkSize } from '@/storage/portableQueryChunks';
import {
    admitHostedPresetSandbox,
    assertHomeCreationPendingInTx,
    assertHostedPlainGuestAccessInTx,
    assertHostedPresetRunStillQueuedInTx,
    bindHostedPresetSandboxToAutomationRunInTx,
    enrollHostedPresetSandboxInTx,
    findAndClaimStoppedHostedPresetMachineInTx,
    readQueuedUnassignedHostedRunIds,
    computeHostedPresetAcquireRequestEnvelopeDigest,
    findReusableHostedPresetMachineCandidateInTx,
    findSilentHostedPresetMachineInTx,
    issueHostedPresetControllerJobCapabilityInTx,
    openHostedPresetSandboxEscrowInTx,
    readHostedPresetAutomationRunJobsInTx,
    readHostedPresetReadyPlacementInTx,
    isNeverReportedMachine,
    readPendingHomeCreationsInTx,
    type HostedPresetControllerJobCapability,
    type HostedReadyPlacementV1,
} from '@/app/machines/managed/hostedPresetController';
import { isMachineReachableV1 } from '@happier-dev/protocol/machines/machineReachabilityV1';
import { serializeMachinePresence } from '@/app/machines/machineSerialization';
export type { HostedReadyPlacementV1 };
type HostedReadyRunGrant = MachineAutomationRunSecretGrantV1 & { originProof?: unknown };
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { db } from '@/storage/db';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import type { RetentionV1 } from '@happier-dev/protocol/machines/managed/retentionV1';
import { DEFAULT_MACHINE_UNUSED_RETENTION_MS_V1, resolveHomeMadeMachineRetentionV1, resolveMachineRetentionNativeIntentV1, resolveMachineWakeNativeIntentV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import {
    MachineProvisionerObservationV1Schema,
    MachineProvisionerPowerResultV1Schema,
    MachineProvisionerRenewResultV1Schema,
} from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { resolvePresenceTimeoutConfig } from '@/app/presence/timeout';
import { MANAGED_SERVER_ENROLLMENT_IDENTITY_V1 } from '@happier-dev/protocol/machines/managed/enrollmentIdentityV1';
import { readMachinePoolSpareComputers, readMachinePoolWorkerRunId, takesMachinePoolWork } from '@/app/machines/pools/machinePoolPresetMembers';
import { decideHostedMachineLifecycle, observedRunningAt, readHostedMachineActivity } from './hostedMachineLifecycleDecision';
import { recordHostedComputeRenewalRefusalInTx, recordPrivateProvisionRenewalRefusalInTx, recordRenewedPrivateProvisionReceiptInTx, reportManagedStoppedObservationInTx, submitHomeManagedStopInTx, updateManagedHostedLifecycleInTx, withdrawHomeManagedStopInTx } from '@/app/machines/managed/managedMutations';
import { warn } from '@/utils/logging/log';
import { failAutomationRunWithoutContentInTx } from '@/app/automations/automationRunSucceeded';
import { automationRunCustodyTerminalWhere } from '@/app/automations/automationCrudService';
import { WORKFLOW_RUN_MACHINE_HOURS_USED_V1, WORKFLOW_RUN_MACHINE_TIME_LIMIT_V1, WORKFLOW_RUN_PRESET_LIMIT_WAIT_V1, type WorkflowRunMachineEndCodeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { setQueuedWorkflowRunWaitInTx } from '@/app/workflows/workflowRunService';
import { ActionExecuteFailureSchema, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { settleRunsOfEndedManagedMachineInTx } from '@/app/automations/automationMachineAssignmentRemoval';
import { prepareMachineRunsEndPoolSelections } from '@/app/automations/automationRunLifecycleAdmission';
import type { ReadMachineDaemonPresence } from '@/app/machines/machineDaemonPresence';
import { renewPrivateProvisionBrokerReceipt, submitPrivateProvisionLifecycle, throwPrivateProvisionRefusal } from '@/app/machines/managed/readPrivateProvisionBrokerReceipt';
import { prepareHostedRestrictedWorkflowReadyGrant } from '@/app/automations/automationArmingGrant';
import { emitHostedPresetWake, subscribeHostedPresetWake, type HostedPresetWakeHint } from '@/app/automations/automationScheduleWake';

export type HostedPresetSandboxProvisioner = (input: Readonly<{
    job: HostedPresetControllerJobCapability;
    managed: Awaited<ReturnType<typeof admitHostedPresetSandbox>>['machine'];
    machinePoolId?: string | null;
    presetContent?: Extract<Awaited<ReturnType<typeof admitHostedPresetSandbox>>, { presetContent: unknown }>['presetContent'];
    signal: AbortSignal;
}>) => Promise<Omit<Parameters<typeof enrollHostedPresetSandboxInTx>[1], 'job' | 'managedId' | 'privateProvision'> & Readonly<{
    nativeExecutor?: HappierJsonExecutor;
    service?: boolean;
    close?(): Promise<void>;
}>>;

const hostedLifecyclePageSize = 32;
const DEFAULT_HOSTED_SANDBOX_MAX_LEASE_SECONDS = 3600;
const LASTING_HOSTED_STOP_REFUSAL_CODES = new Set(['resource_absent_under_current_key', 'credential_unavailable', 'computer_unreadable', 'computer_key_unavailable',
    'automation_resource_consent_required', 'automation_rearm_required', 'connected_service_credential_reconnect_required']);
const DETERMINISTIC_HOSTED_PRESET_MANAGED_REFUSAL_CODES = new Set<ManagedMachineError['code']>([
    'invalid_request',
    'admission_unavailable',
    'permission_denied',
    'team_seat_required',
    'home_compute_policy_excluded',
    'team_compute_policy_excluded',
    'account_mode_mismatch',
    'acquisition_disabled',
    'native_intent_unsupported',
    WORKFLOW_PRESET_MANAGED_BY_OTHER_MEMBER,
    'cloud_runs_required',
    'preset_not_found',
    'preset_archived',
    HOSTED_LAUNCH_REQUIRES_PLAIN_PRESET,
    'automation_rearm_required',
    'automation_resource_consent_required',
    'credential_unavailable',
    'terms_acceptance_required',
    'no_trusted_machine_online',
]);

function isHostedSandboxLeaseUsable(
    lease: Readonly<{ status: string; expiresAt: Date }>,
    nowMs: number,
): boolean {
    return (lease.status === 'reserved' || lease.status === 'running') && lease.expiresAt.getTime() > nowMs;
}

function buildStoppedHostedLifecycle(stoppedAt: number, deleteAt = stoppedAt + HOSTED_SANDBOX_DELETE_AFTER_MS, lapsedAt?: number): ManagedHostedLifecycleV1 {
    return { state: 'stopped', stoppedAt, deleteAt, ...(lapsedAt !== undefined ? { lapsedAt } : {}) };
}

async function readHostedLifecyclePage(homeId: string, after?: string, machineIds?: readonly string[]) {
    const queryForEnrolled = (enrolledMachineId: Prisma.ManagedMachineWhereInput['enrolledMachineId']) =>
        db.managedMachine.findMany({
            where: { homeId, presetId: { not: null }, controllerMachineId: null, controllerInstallationId: null,
                creationState: 'active', archivedAt: null, allocation: 'bound',
                OR: [
                    { desired: 'start' },
                    { desired: 'resume', observation: jsonPathEquals(['power'], 'running') },
                    { desired: 'stop', retention: jsonPathEquals(['effect'], 'delete') },
                    { desired: 'stop', admittedInput: jsonPathEquals(['creationScopeRetention', 'effect'], 'delete') },
                    { desired: 'stop', launch: jsonPathEquals(['content', 'v', 'funding', 'kind'], 'home') },
                    { desired: 'stop', admittedInput: jsonPathEquals(['homeFunding', 'kind'], 'home') },
                    { desired: 'stop', admittedInput: jsonPathEquals(['privateProvisionBroker', 'arm', 'funding', 'kind'], 'home') },
                    { desired: 'stop', desiredWhen: 'now', observation: jsonPathEquals(['power'], 'running') },
                    { desired: 'delete', desiredWhen: 'now' },
                ],
                enrolledMachineId,
                ...(after ? { id: { gt: after } } : {}) },
            orderBy: { id: 'asc' }, take: hostedLifecyclePageSize,
            select: { id: true, homeId: true, custodianAccountId: true, admittedActionRequestId: true,
                admittedInput: true, observation: true, cleanup: true, allocation: true, archivedAt: true, creationState: true,
                controllerMachineId: true, controllerInstallationId: true,
                presetId: true, machinePoolId: true, launch: true, machineSetup: true, bootstrapCredentialRef: true, retention: true, createdAt: true,
                enrolledMachineId: true, desired: true, desiredWhen: true, intentRevision: true,
                enrolledMachine: { select: { accountId: true, accessClass: true, active: true, lastActiveAt: true, daemonStateVersion: true,
                    managedActivityKind: true, managedActivityIdleSince: true,
                    automationClaimedRuns: { where: { replyHandoffState: 'ready' },
                        select: { replyHandoffState: true } } } } },
        });
    if (!machineIds) return queryForEnrolled({ not: null });
    if (machineIds.length === 0) return [];
    if (machineIds.length === 1) return queryForEnrolled(machineIds[0]);
    if (machineIds.length <= portableQueryMaxChunkSize({ bindingsPerValue: 1, fixedBindings: 23 })) {
        return queryForEnrolled({ in: [...machineIds] });
    }
    const uniqueMachineIds = [...new Set(machineIds)];
    const collected: Awaited<ReturnType<typeof queryForEnrolled>> = [];
    for (const chunk of portableQueryChunks({ values: uniqueMachineIds, bindingsPerValue: 1, fixedBindings: 23 })) {
        collected.push(...await queryForEnrolled({ in: [...chunk] }));
    }
    collected.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return collected.slice(0, hostedLifecyclePageSize);
}
type HostedLifecycleRow = Awaited<ReturnType<typeof readHostedLifecyclePage>>[number];

/**
 * A Broker makes a computer for one Run. The computers here are those whose Run has ended. They are finished when no Session on
 * them is still answering. A turn's end follows its messages on the same way to the Home, so once it is here they are too.
 * A Session whose Agent asks its person isn't answering: the Run it asked for is over.
 * A Run that the person stopped waits for nothing: the computer may not hear of it, and only its deletion settles that Run.
 */
export async function readBrokerComputersOfEndedRuns(rows: readonly Pick<HostedLifecycleRow, 'id' | 'admittedActionRequestId' | 'enrolledMachineId' | 'custodianAccountId'>[]): Promise<ReadonlyMap<string, 'answering' | 'finished'>> {
    const ended = new Map<string, 'answering' | 'finished'>();
    for (const chunk of portableQueryChunks({ values: rows, bindingsPerValue: 1, fixedBindings: 20 })) {
        const runs = new Map((await db.automationRun.findMany({ where: { id: { in: chunk.map(row => row.admittedActionRequestId) },
            OR: [automationRunCustodyTerminalWhere(), { state: 'cancelled' }] }, select: { id: true, state: true } })).map(run => [run.id, run.state]));
        const computers = chunk.filter(row => runs.has(row.admittedActionRequestId));
        const canAnswer = new Map(computers.filter(row => runs.get(row.admittedActionRequestId) !== 'cancelled')
            .map(row => [row.enrolledMachineId!, row.custodianAccountId]));
        const sessions = canAnswer.size === 0 ? [] : await db.session.findMany({ where: {
            latestTurnStatus: { in: ['in_progress', 'waiting'] }, pendingPermissionRequestCount: 0, pendingUserActionRequestCount: 0,
            OR: [...canAnswer].map(([machineId, accountId]) => ({
                accountId, runtimeMachineTarget: jsonPathEquals(['machineId'], machineId),
            })),
        }, select: { accountId: true, runtimeMachineTarget: true } });
        const answering = new Set<string>();
        for (const { accountId, runtimeMachineTarget } of sessions) {
            const machineId = isRecord(runtimeMachineTarget) ? runtimeMachineTarget.machineId : undefined;
            if (typeof machineId === 'string' && canAnswer.get(machineId) === accountId) answering.add(machineId);
        }
        for (const row of computers) ended.set(row.id, answering.has(row.enrolledMachineId!) ? 'answering' : 'finished');
    }
    return ended;
}

async function runHostedLifecycleNativeEffect(input: Readonly<{
    row: Pick<StoredManagedMachine, 'id' | 'homeId' | 'custodianAccountId' | 'admittedActionRequestId' | 'admittedInput' | 'launch' | 'presetId' | 'bootstrapCredentialRef' | 'createdAt'>;
    /** A function is done in the computer itself, such as starting its Happier. */
    effect: 'inspect' | 'renew' | 'stop' | 'start' | (() => Promise<void>); signal: AbortSignal; fetch: typeof fetch;
    allowRenewalWake?: false;
}>): Promise<number | 'stopped' | 'started' | undefined> {
    if (readManagedAdmissionState(input.row.admittedInput).privateProvisionBroker) {
        if (input.effect === 'inspect' || input.effect === 'renew') return undefined;
        if (typeof input.effect === 'function') throw new ManagedMachineNativeRefusal('provider_unavailable');
        const expected = input.effect === 'stop' ? 'stopped' : 'started';
        const result = await submitPrivateProvisionLifecycle(input.row, input.effect, input.signal);
        if (result.state !== expected) throw new ManagedMachineError('provider_unavailable');
        return expected;
    }
    const { homeFunding, hostedTeardownCopyDataKeySealed } = readManagedAdmissionState(input.row.admittedInput);
    const isSealed = homeFunding !== undefined || hostedTeardownCopyDataKeySealed !== undefined;
    const { provider: launchProvider, resource } = await readHostedNativeTarget(input.row) ?? {};
    const credentialRef = readHostedCredentialRef(input.row);
    if (!launchProvider || resource === undefined || !credentialRef) {
        if (input.effect === 'renew') return undefined;
        throw new ManagedMachineNativeRefusal(isSealed && resource === undefined ? 'computer_unreadable' : 'provider_unavailable');
    }
    const openedProvider = await openHostedProvider({
        managedId: input.row.id, requesterAccountId: input.row.custodianAccountId,
        requestId: input.row.admittedActionRequestId,
        pluginId: launchProvider.pluginId, localId: launchProvider.localId,
        credentialRef, made: true,
        ifSupported: provisioner => input.effect === 'renew' ? provisioner.actions?.renew
            : input.effect === 'inspect' ? provisioner.actions?.inspect
            : typeof input.effect === 'function' ? provisioner.actions?.acquire : provisioner.actions?.power,
    });
    if (!openedProvider) {
        if (input.effect === 'renew') return undefined;
        throw new ManagedMachineNativeRefusal('provider_unavailable');
    }
    const { target, provider, policy, credential, account } = openedProvider;
    const { provisioner, invoke } = openManagedMachineProviderEffectHost({
        plugin: provider.PLUGIN, pluginId: provider.PLUGIN.manifest.id, localId: target.localId,
        signal: input.signal, fetch: input.fetch, ...policy,
        bindMaterializer: context => createHostedMachineMaterializer(target, provider, credential, context, account),
    });
    // The provider confirms existence and power even when its guest can't answer.
    const inspectResource = async (error?: unknown) => {
        const inspect = provisioner.actions?.inspect;
        if (inspect && !input.signal.aborted && readActionErrorCodeV1(error) !== 'credential_unavailable') {
            const seen = await invoke(inspect, { resource }).then(MachineProvisionerObservationV1Schema.parse).catch(() => undefined);
            if (seen?.availability === 'absent' && !input.signal.aborted) {
                // To another team's key every computer is absent, and this one may still be running.
                const { id, createdAt } = input.row;
                const keyUnchanged = await openedProvider.isKeyUnchangedSince(createdAt);
                if (input.signal.aborted) return;
                if (isManagedProviderResourceObservationAuthoritativeV1(seen, keyUnchanged)) throw new HostedMachineGoneError(id, error);
                throw new ManagedMachineNativeRefusal('resource_absent_under_current_key', undefined, undefined, undefined, error);
            }
            return seen;
        }
    };
    if (input.effect === 'inspect') {
        await inspectResource();
        return undefined;
    }
    const failed = async (error: unknown): Promise<never> => {
        await inspectResource(error);
        throw error;
    };
    if (typeof input.effect === 'function') {
        const seen = await inspectResource();
        if (seen?.availability === 'present' && seen.storage === 'retained'
            && (seen.power === 'stopped' || seen.power === 'suspended')) return 'stopped';
        // The key of an encrypted computer is for its power and its time alone.
        if (isSealed) throw new ManagedMachineNativeRefusal('provider_unavailable');
        await input.effect().catch(failed);
        return undefined;
    }
    if (input.effect === 'renew') {
        const action = provisioner.actions?.renew;
        if (!action) return undefined;
        const result = MachineProvisionerRenewResultV1Schema.parse(await invoke(action, { resource,
            ...(input.allowRenewalWake === false ? { allowWake: false } : {}),
        }).catch(failed));
        if (result.kind === 'renewed') return result.renewAt ?? result.nativeExpiry;
        if (result.kind === 'unnecessary') return undefined;
        return await failed(new ManagedMachineError('provider_unavailable'));
    }
    const action = provisioner.actions?.power;
    if (!action) throw new ManagedMachineNativeRefusal('provider_unavailable');
    // A provider that only pauses its computers declares suspend and resume instead of stop and start.
    const supportedIntents = provisioner.retention?.supportedIntents ?? [];
    const stopIntent = resolveMachineRetentionNativeIntentV1('stop', supportedIntents);
    const asked = readManagedAdmissionState(input.row.admittedInput).currentAdmission;
    const asksSuspend = asked?.kind === 'control' && 'intent' in asked.request.input && asked.request.input.intent === 'suspend';
    const intent = input.effect === 'stop' ? asksSuspend && supportedIntents.includes('suspend') ? 'suspend' : stopIntent
        : resolveMachineWakeNativeIntentV1(stopIntent === 'suspend' ? 'suspended' : 'stopped', supportedIntents);
    if (!intent) throw new ManagedMachineNativeRefusal('provider_unavailable');
    const result = MachineProvisionerPowerResultV1Schema.parse(await invoke(action, { resource, intent }).catch((error: unknown) => {
        if ((error as { code?: unknown } | null)?.code === 'credential_unavailable')
            throw new ManagedMachineNativeRefusal('credential_unavailable', undefined, undefined, undefined, error);
        return failed(error);
    }));
    // Some providers answer a key they don't take as unknown, and some throw; nothing changed there either way.
    if (result.kind === 'refused') return await failed(new ManagedMachineNativeRefusal(result.code));
    if (result.kind === 'unknown' && result.code === 'credential_unavailable') throw new ManagedMachineNativeRefusal(result.code);
    if (result.kind !== 'confirmed') return await failed(new ManagedMachineError('provider_unavailable'));
    return input.effect === 'start' ? 'started' : 'stopped';
}

/** Why the Home should end this start instead of retrying automatically. */
function readHostedCreationRefusalCode(error: unknown): string | undefined {
    const code = readActionErrorCodeV1(error);
    // `home_not_guest_reachable`: the guest already spent its enrollment time trying to reach this Home.
    return code === 'broker_operation_unavailable' || code === BROKER_SSH_CUSTODY_UNVERIFIED
        || code === 'home_not_guest_reachable' || code === 'auth_request_expired' ? code
        : error instanceof HostedTermsOptInRequiredError ? 'terms_acceptance_required'
        : error instanceof SandboxCreditError ? error.code
        : error instanceof ManagedMachineNativeRefusal
            || (error instanceof ManagedMachineError
                && DETERMINISTIC_HOSTED_PRESET_MANAGED_REFUSAL_CODES.has(error.code)) ? error.code : undefined;
}

/** When to ask again for a delete that didn't happen. Past the day its files go, a provider that still refuses gets as long as it has refused already. */
function nextDeleteTryAt(row: Pick<StoredManagedMachine, 'admittedInput' | 'launch'>, leaseExpiresAt: Date | undefined, leaseNow: number, retryDelayMs: number): number {
    const deleteFrom = isHomeProvidedMachine(row)
        ? readManagedAdmissionState(row.admittedInput).hostedLifecycle?.deleteAt ?? leaseExpiresAt?.getTime() : undefined;
    return Date.now() + Math.max(retryDelayMs, deleteFrom === undefined ? 0 : leaseNow - deleteFrom);
}

/**
 * Providers that lately refused to end a computer for a reason that stays: since when, and when they are asked again. Like a refused
 * delete they get as long as they have refused already, but no longer than an hour: a new key is found by the next question, and until then
 * the computer costs money. Another wish of the person asks at once.
 */
const LONGEST_REFUSAL_WAIT_MS = 60 * 60_000;
type ProviderRefusals = Map<string, Readonly<{ intentRevision: number; since: number; askAgainAt: number }>>;

function readRefusalWait(refusals: ProviderRefusals, row: Pick<StoredManagedMachine, 'id' | 'intentRevision'>): number | undefined {
    const refusal = refusals.get(row.id);
    return refusal?.intentRevision === row.intentRevision && refusal.askAgainAt > Date.now() ? refusal.askAgainAt : undefined;
}

function nextProviderRefusalTryAt(since: number, now: number, retryDelayMs: number): number {
    return now + Math.max(retryDelayMs, Math.min(now - since, LONGEST_REFUSAL_WAIT_MS));
}

function noteProviderRefusal(refusals: ProviderRefusals, row: Pick<StoredManagedMachine, 'id' | 'intentRevision'>, error: unknown, retryDelayMs: number, latestAt = Number.POSITIVE_INFINITY): void {
    if (!(error instanceof ManagedMachineNativeRefusal) || !LASTING_HOSTED_STOP_REFUSAL_CODES.has(error.code)) return;
    const now = Date.now();
    const before = refusals.get(row.id);
    const since = before?.intentRevision === row.intentRevision ? before.since : now;
    refusals.set(row.id, { intentRevision: row.intentRevision, since, askAgainAt: Math.min(nextProviderRefusalTryAt(since, now, retryDelayMs), latestAt) });
}

/** The Home tried long enough to delete it. Only another Delete by its person makes it ask again. */
function isGivenUp(row: Pick<StoredManagedMachine, 'cleanup' | 'allocation'>): boolean {
    // One that is gone still has its hold to end, also when its person removed it.
    return row.allocation !== 'confirmed-absent' && (row.cleanup as { reason?: unknown } | null)?.reason === 'manual_responsibility';
}

/** Reap an allocation, or the hold left of one that is gone, whose admission has ended without enrolling a guest. Answers when to ask again for what is left. */
async function reapHostedPresetOrphans(input: Readonly<{
    homeId: string; managedId?: string; signal: AbortSignal; fetch: typeof fetch; retryDelayMs: number; providerRefusals: ProviderRefusals;
    onSlotFreed(): void;
    activeRunIds?: ReadonlySet<string>;
    cancelledRunOnly?: true;
    destroyHostedMachine?: (row: StoredManagedMachine, io: Readonly<{ signal: AbortSignal; fetch: typeof fetch }>) => Promise<boolean>;
    now?: () => Date;
}>, onError: (error: unknown) => void): Promise<number | undefined> {
    let nextTryAt: number | undefined;
    let after: string | undefined;
    const destroyMachine = input.destroyHostedMachine ?? destroyHostedPresetMachine;
    const endedAt = () => (input.now ?? (() => new Date()))();
    const holds = new Map((await db.hostedSandboxLease.findMany({
        where: { status: 'reserved', ...(input.managedId ? { managedMachineId: input.managedId } : {}) },
        select: { id: true, fenceToken: true, managedMachineId: true },
    })).map(hold => [hold.managedMachineId, hold]));
    do {
        const rows: StoredManagedMachine[] = await db.managedMachine.findMany({
            where: { homeId: input.homeId, controllerMachineId: null, controllerInstallationId: null,
                presetId: { not: null }, enrolledMachineId: null,
                // One that is gone may be off the person's list already; its hold still has to end.
                OR: [{ allocation: { in: ['bound', 'may-exist', 'unsubmitted'] }, archivedAt: null }, { allocation: 'confirmed-absent', id: { in: [...holds.keys()] } }],
                ...(input.managedId ? { id: input.managedId } : after ? { id: { gt: after } } : {}) },
            orderBy: { id: 'asc' }, take: hostedLifecyclePageSize,
        });
        if (rows.length === 0) return nextTryAt;
        const erasing = await readErasingAccounts(db, rows.map(row => row.custodianAccountId));
        const eligible = rows.filter(row => !erasing.has(row.custodianAccountId) && !isGivenUp(row));
        const runs: Array<{ id: string; accountId: string; state: string; errorCode: string | null }> = [];
        for (const chunk of portableQueryChunks({ values: eligible.map(row => row.admittedActionRequestId), bindingsPerValue: 1 })) {
            runs.push(...await db.automationRun.findMany({
                where: { id: { in: [...chunk] } },
                select: { id: true, accountId: true, state: true, errorCode: true },
            }));
        }
        // A terminal hint also arrives for failed starts, whose failure handler already reaps the orphan.
        const ended = new Map(runs.filter(run => input.cancelledRunOnly ? run.state === 'cancelled'
            : isTerminalAutomationRunState(run.state)).map(run => [run.id, run]));
        await Promise.all(eligible.map(async row => {
            if (input.signal.aborted) return;
            const admitted = readManagedAdmissionState(row.admittedInput);
            const run = ended.get(row.admittedActionRequestId);
            const ownedRun = run?.accountId === row.custodianAccountId ? run : undefined;
            const homeCreation = input.cancelledRunOnly ? undefined : admitted.homeCreation;
            const removalRequested = row.desired === 'delete' || row.creationState === 'canceled';
            if (admitted.workflowRunId && !removalRequested && !(row.machinePoolId && homeCreation?.errorCode)) return;
            const removed = !input.cancelledRunOnly && row.allocation === 'confirmed-absent'
                && (row.desired === 'delete' || row.archivedAt !== null);
            if (!ownedRun && !removed && !(homeCreation && (homeCreation.errorCode || removalRequested))) return;
            // A custody refusal leaves a working legacy login. An explicit removal still proceeds.
            if (!removalRequested && row.allocation !== 'confirmed-absent'
                && (homeCreation?.errorCode === BROKER_SSH_CUSTODY_UNVERIFIED || ownedRun?.errorCode === BROKER_SSH_CUSTODY_UNVERIFIED)) return;
            if (row.allocation === 'may-exist' && input.activeRunIds?.has(row.admittedActionRequestId)) {
                // Its create call may still be under way, so "not found" doesn't mean yet that there is no computer.
                const tryAt = endedAt().getTime() + input.retryDelayMs;
                nextTryAt = Math.min(nextTryAt ?? tryAt, tryAt);
                return;
            }
            const waitsUntil = readRefusalWait(input.providerRefusals, row);
            if (waitsUntil !== undefined) {
                nextTryAt = Math.min(nextTryAt ?? waitsUntil, waitsUntil);
                return;
            }
            let reaped = false;
            const hold = row.allocation === 'confirmed-absent' ? holds.get(row.id) : undefined;
            try {
                if (hold) {
                    await inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: hold.id, fenceToken: hold.fenceToken, endedAt: endedAt(), status: 'settled' }));
                    return;
                }
                reaped = row.allocation === 'may-exist' && !admitted.privateProvisionBroker
                    ? await reconcileMayExistHostedPresetOrphan(row, input)
                    : await destroyMachine(row, input);
                if (reaped) {
                    if (row.allocation !== 'may-exist' && input.destroyHostedMachine) {
                        await inTx(tx => settleActiveHostedSandboxLeaseForMachineInTx(tx, {
                            managedMachineId: row.id, endedAt: endedAt(), activeStatus: 'settled',
                        }));
                    }
                }
            } catch (error) {
                onError(error);
                noteProviderRefusal(input.providerRefusals, row, error, input.retryDelayMs);
                reaped = false;
            }
            if (reaped) {
                if (row.allocation !== 'confirmed-absent') input.onSlotFreed();
                return;
            }
            await releaseHostedSandboxHold(row.id).catch(onError);
            const lease = await db.hostedSandboxLease.findUnique({ where: { managedMachineId: row.id }, select: { expiresAt: true } });
            const tryAt = nextDeleteTryAt(row, lease?.expiresAt, endedAt().getTime(), input.retryDelayMs);
            nextTryAt = Math.min(nextTryAt ?? tryAt, tryAt);
        }));
        after = rows.length === hostedLifecyclePageSize ? rows.at(-1)?.id : undefined;
    } while (after && !input.signal.aborted);
    return nextTryAt;
}

/** The one running-state commit for a hosted Machine woken by Home: an owner Start, or a Run reusing a stopped Machine. */
async function commitRestoredHostedMachineInTx(
    tx: Parameters<Parameters<typeof inTx>[0]>[0],
    input: Readonly<{
        managedId: string;
        startedAt: Date;
        desired?: 'start' | 'stop';
    }>,
): Promise<void> {
    const currentManaged = await tx.managedMachine.findUnique({ where: { id: input.managedId } });
    if (!currentManaged || currentManaged.archivedAt !== null) return;
    // It is on, so why an earlier Start failed says nothing any more. A wake by a message ends the reason only here.
    const { refusedStart: _refused, ...admittedInput } = readManagedAdmissionState(currentManaged.admittedInput);
    await updateManagedHostedLifecycleInTx(tx, { ...currentManaged, admittedInput }, {
        state: 'running',
        deleteAt: null,
    }, {
        hostedStartSettled: true,
        ...(input.desired && currentManaged.desired !== 'delete' ? { desired: input.desired } : {}),
        observation: { ...currentManaged.observation as ManagedMachineV1['observation'] | null,
            observedAt: input.startedAt.getTime(), availability: 'present', power: 'running' },
    });
}

type HostedMachinePower = (input: Readonly<{
    homeId: string;
    managedId: string;
    enrolledMachineId: string;
    signal: AbortSignal;
}>) => Promise<void>;

/** Start a computer the Home pays for: it runs on a hold of its owner's allowance. */
async function startFundedHostedMachine(row: Parameters<typeof runHostedLifecycleNativeEffect>[0]['row']
    & Pick<StoredManagedMachine, 'custodianAccountId' | 'intentRevision' | 'admittedInput' | 'enrolledMachineId'>, input: Readonly<{
    signal: AbortSignal; fetch: typeof fetch; now(): Date; onError(error: unknown): void;
    /** Starts and Stops that are going on, by enrolled Machine. */
    powering: ReadonlyMap<string, Promise<void>>;
}>): Promise<void> {
    const held = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: row.id } });
    let lease: Readonly<{ id: string; fenceToken: string }>;
    try {
        lease = held.status === 'reserved' ? held
            : await inTx(tx => reopenHomeComputerInTx(tx, { accountId: row.custodianAccountId, managedMachineId: row.id, now: input.now() }), sandboxReserveTx);
    } catch (error) {
        reportRefusedComputeSpendingLimit(row.homeId, error);
        // A refused hold (no credits, lapsed plan) leaves the Machine stopped instead of retrying the Start.
        if (error instanceof SandboxCreditError || error instanceof ManagedMachineError) await withdrawHostedStart(row, error);
        throw error;
    }
    // Once the hold is there, no storage renewal begins; one that is going on turns the computer off first.
    await input.powering.get(row.enrolledMachineId!);
    try {
        await runHostedLifecycleNativeEffect({ row, effect: 'start', signal: input.signal, fetch: input.fetch });
    } catch (error) {
        // A refusal only rules out this wake. A hold from a previous attempt stays until Stop confirms the computer is off.
        if (error instanceof ManagedMachineNativeRefusal) {
            await inTx(async tx => {
                if (held.status !== 'reserved') {
                    await settleHostedSandboxLeaseInTx(tx, {
                        leaseId: lease.id, fenceToken: lease.fenceToken, endedAt: input.now(), status: 'failed',
                    });
                }
                await recordHomeProviderRefusalInTx(tx, { provider: held.provider, code: error.code, at: input.now() });
            }).catch(input.onError);
            // Why this Home's own provider account refuses is for its operator, unless the computer itself is gone.
            const isGone = error instanceof HostedMachineGoneError || error.code === 'resource_absent_under_current_key';
            await withdrawHostedStart(row, isGone ? error : new ManagedMachineNativeRefusal('provider_unavailable'));
        }
        throw error;
    }
    const startedAt = input.now();
    try {
        await inTx(async tx => {
            await beginHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
                providerResourceId: held.providerResourceId ?? row.id, resource: held.resource ?? {}, startedAt });
            await commitRestoredHostedMachineInTx(tx, { managedId: row.id, startedAt });
        });
    } catch (error) {
        // The hold ran out before the computer was on, so nothing pays for it.
        if (error instanceof SandboxCreditError) {
            await runHostedLifecycleNativeEffect({ row, effect: 'stop', signal: input.signal, fetch: input.fetch });
            await inTx(tx => settleHostedSandboxLeaseInTx(tx, {
                leaseId: lease.id, fenceToken: lease.fenceToken, endedAt: input.now(), status: 'failed',
            }));
            await withdrawHostedStart(row, error);
        }
        throw error;
    }
}

/** Start a computer the Home runs with its owner's key. When that fails, the computer is known to be stopped. */
async function startHostedMachineAndCommit(row: Parameters<typeof runHostedLifecycleNativeEffect>[0]['row']
    & Pick<StoredManagedMachine, 'enrolledMachineId' | 'intentRevision'>, input: Readonly<{
    signal: AbortSignal; fetch: typeof fetch; now(): Date; onError(error: unknown): void;
    wakeStoppedMachine?: HostedMachinePower; stopHostedMachine?: HostedMachinePower;
}>): Promise<void> {
    const power = { homeId: row.homeId, managedId: row.id, enrolledMachineId: row.enrolledMachineId!, signal: input.signal };
    const { signal, fetch } = input;
    try {
        if (input.wakeStoppedMachine) await input.wakeStoppedMachine(power);
        else await runHostedLifecycleNativeEffect({ row, effect: 'start', signal, fetch });
        await inTx(async tx => {
            const current = await tx.managedMachine.findUnique({ where: { id: row.id }, select: { intentRevision: true } });
            // Somebody who pressed Stop meanwhile gets it next: the computer is recorded as running, their choice stays.
            await commitRestoredHostedMachineInTx(tx, { managedId: row.id, startedAt: input.now(),
                ...(current?.intentRevision === row.intentRevision ? { desired: 'start' as const } : {}) });
        });
    } catch (error) {
        // A Home that shuts down repeats this start when it is back.
        // A refused start, for example of a computer deleted at the provider, started nothing.
        if (signal.aborted || error instanceof ManagedMachineNativeRefusal) throw error;
        // The provider may have started it before the answer got lost; nobody would stop it then.
        try {
            if (input.stopHostedMachine) await input.stopHostedMachine(power);
            else await runHostedLifecycleNativeEffect({ row, effect: 'stop', signal, fetch });
        } catch (stopError) {
            input.onError(stopError);
            // It may be running: say so, and the next look at this computer stops it.
            await inTx(tx => commitRestoredHostedMachineInTx(tx, { managedId: row.id, startedAt: input.now(), desired: 'stop' }));
        }
        throw error;
    }
}

async function markHostedStartWorkFailed(row: Pick<StoredManagedMachine, 'custodianAccountId' | 'intentRevision' | 'admittedInput' | 'admittedActionRequestId'>,
    targets: readonly ManagedWakeTargetV1[], refused: boolean): Promise<void> {
    for (const target of targets) {
        if (target.origin.kind === 'webhook-delivery' && refused) {
            await publishHostedTelegramWakeFailure({
                deliveryId: target.origin.deliveryId, endpointId: target.origin.endpointId, machineId: target.enrolledMachineId,
                wakeOperationId: readManagedCurrentRequestId(row), status: { notice: 'wakeFailed' },
            });
        }
        if (target.origin.kind !== 'session-input') continue;
        const { session, pendingRequestId, requestedAt } = target.origin;
        const failed = await markPendingActivationFailed({ actorUserId: row.custodianAccountId, sessionId: session.sessionId,
            requestId: pendingRequestId, requestedAt, failureCode: 'managed_start_failed',
            managedController: { custodianAccountId: row.custodianAccountId, target: { ...target, expectedIntentRevision: row.intentRevision } } });
        if (failed.ok && failed.didFail) await emitPendingChanged({ sessionId: session.sessionId,
            changedByAccountId: row.custodianAccountId, pendingCount: failed.pendingCount,
            pendingBlockedCount: failed.pendingBlockedCount, pendingVersion: failed.pendingVersion,
            recipientCursors: failed.recipientCursors });
    }
}

/** The same Start and refusal path serves accepted work, explicit Starts and restart recovery. */
async function startOwnerKeyHostedMachine(
    row: Parameters<typeof startHostedMachineAndCommit>[0]
        & Pick<StoredManagedMachine, 'custodianAccountId' | 'admittedInput' | 'admittedActionRequestId'>,
    input: Parameters<typeof startHostedMachineAndCommit>[1],
    acceptedTargets: readonly ManagedWakeTargetV1[] = [],
): Promise<void> {
    try {
        await startHostedMachineAndCommit(row, input);
    } catch (error) {
        // The existing stop after a lost answer can already have put back Stop.
        if (!input.signal.aborted && await withdrawHostedStart(row, error, ['start', 'stop'])) {
            const waiting = await inReadSnapshot(tx => readHomeStartWakeTargetsInTx(tx, { homeId: row.homeId, machineIds: [row.enrolledMachineId!] }));
            // After a lost answer the provider may still be running. Keep the work that led to this Start.
            await markHostedStartWorkFailed(row, waiting.find(work => work.row.id === row.id)?.targets ?? acceptedTargets, true);
        }
        throw error;
    }
}

/** A Start that was refused leaves the computer stopped instead of trying again and again. */
async function withdrawHostedStart(row: Pick<StoredManagedMachine, 'id' | 'intentRevision'>, error: unknown,
    wanted: readonly ('start' | 'stop')[] = ['start']): Promise<boolean> {
    return await inTx(tx => withdrawHostedStartInTx(tx, row, readHostedCreationRefusalCode(error)
        ?? (error instanceof ManagedMachineError ? error.code : 'provider_unavailable'), wanted));
}

/** `errorCode` says on the computer's page why it is off. */
async function withdrawHostedStartInTx(tx: Tx, row: Pick<StoredManagedMachine, 'id' | 'intentRevision'>, errorCode: string,
    wanted: readonly ('start' | 'stop')[] = ['start']): Promise<boolean> {
    const current = await tx.managedMachine.findUnique({ where: { id: row.id } });
    if (!current) return false;
    const admitted = readManagedAdmissionState(current.admittedInput);
    // A person pressed for a Run on it: that press ends with the same reason.
    const agentStart = admitted.homeCreation?.pending && readHeldRunStart(admitted.homeCreation.agentStart) ? admitted.homeCreation.agentStart : undefined;
    const changed = await tx.managedMachine.updateMany({
        where: { id: row.id, desired: { in: [...wanted] }, intentRevision: row.intentRevision, archivedAt: null,
            admittedInput: { equals: readManagedJsonEqualityOperand(current.admittedInput) } },
        data: { desired: 'stop', desiredWhen: 'now', intentRevision: { increment: 1 }, admittedInput: {
            ...admitted, ...(agentStart === undefined ? {} : { homeCreation: { errorCode, agentStart } }), refusedStart: { errorCode, intentRevision: row.intentRevision + 1 } } },
    });
    if (changed.count === 1) await invalidateManagedMachineInTx(tx, current);
    return changed.count === 1;
}

/**
 * Says on the page of a computer that is still on why the Home can't turn it off, or takes that back (`null`). What the computer
 * wants and its revision stay; `refusedStart` of one that is on speaks of its stop. Written once per reason.
 */
async function noteRefusedStopInTx(tx: Tx, row: Pick<StoredManagedMachine, 'id' | 'intentRevision'>, errorCode: string | null): Promise<void> {
    const current = await tx.managedMachine.findUnique({ where: { id: row.id } });
    if (!current || current.archivedAt !== null || current.desired === 'delete' || current.intentRevision !== row.intentRevision
        || errorCode !== null && isManagedMachineObservedAsleep(current)) return;
    const { refusedStart, ...admitted } = readManagedAdmissionState(current.admittedInput);
    const said = refusedStart?.intentRevision === row.intentRevision ? refusedStart.errorCode : null;
    // Another reason is why a Start was refused, and that stays.
    if (said === errorCode || errorCode === null && !LASTING_HOSTED_STOP_REFUSAL_CODES.has(said!)) return;
    const changed = await tx.managedMachine.updateMany({
        where: { id: row.id, intentRevision: row.intentRevision, admittedInput: { equals: readManagedJsonEqualityOperand(current.admittedInput) } },
        data: { admittedInput: { ...admitted, ...(errorCode === null ? {} : { refusedStart: { errorCode, intentRevision: row.intentRevision } }) } },
    });
    if (changed.count === 1) await invalidateManagedMachineInTx(tx, current);
}

/** What this computer's provider declares about stopping and keeping it. */
async function readDeclaredHostedRetention(row: Parameters<typeof readHostedNativeTarget>[0]) {
    return readDeclaredHostedRetentionForProvider((await readHostedNativeTarget(row))?.provider);
}


/** Some providers can only delete a computer, so ending its start leaves it to the time the preset gives it. */
async function canStopHostedMachine(row: Parameters<typeof readHostedNativeTarget>[0]): Promise<boolean> {
    return resolveMachineRetentionNativeIntentV1('stop', (await readDeclaredHostedRetention(row))?.supportedIntents ?? []) !== null;
}

/** When a stopped computer has to run for a moment because its provider would delete its files before the Home does. */
async function readStoppedStorageRenewalAt(row: Parameters<typeof readHostedNativeTarget>[0], stoppedAt: number, deleteAt: number,
    readRetention = readDeclaredHostedRetention): Promise<number | undefined> {
    if (readManagedAdmissionState(row.admittedInput).privateProvisionBroker) return undefined;
    return resolveHostedStoppedStorageRenewalAt((await readRetention(row))?.deletionNotices, stoppedAt, deleteAt);
}

/**
 * Quiet computers that get the Home's Happier before they are stopped. Only this Home process remembers them: after its
 * restart a computer counts its quiet time again, and a package that failed is tried once more.
 */
type HostedGuestUpdates = Readonly<{
    /** Per computer, the package that was tried last. It isn't tried at every stop, whether it worked or not. */
    tried: Map<string, string>;
    /** Per computer, since when it had been quiet, until its new daemon has answered. */
    running: Map<string, Readonly<{ quietSince: number; startedAt: number; restarted: boolean }>>;
    /** Per computer, the silence in which its Happier was last asked to start. */
    asked: Map<string, string>;
}>;

/** One silence of a computer. A new Start by its owner, or a word from it, begins another. */
function silenceOf(row: Pick<StoredManagedMachine, 'intentRevision'> & Readonly<{ enrolledMachine: Readonly<{ lastActiveAt: Date }> | null }>): string {
    return `${row.intentRevision}:${row.enrolledMachine?.lastActiveAt.getTime()}`;
}

/** Providers count in whole seconds, so the last deadline can end a little before the signed longest time. */
const PRIVATE_TIME_LIMIT_ROOM_MS = 60_000;

/** Holds the next hours first, then asks the Broker, so nothing runs that nobody pays for. Answers when the computer ends now. */
async function renewPrivateAllocation(input: Readonly<{ row: HostedLifecycleRow; leaseExpiresAt: number; now: Date; signal: AbortSignal }>): Promise<number> {
    const { row, now } = input;
    const { arm, scheduledFor, receipt, renewalRefusal } = readManagedAdmissionState(row.admittedInput).privateProvisionBroker!;
    let heldUntil = input.leaseExpiresAt;
    if (heldUntil - now.getTime() <= BROKER_COMPUTER_RENEWAL_LEAD_MS) {
        const extension = await inTx(async tx => {
            let expiresAt: Date;
            try {
                ({ expiresAt } = await extendHostedSandboxLeaseInTx(tx, { managedMachineId: row.id, now }));
            } catch (error) {
                if (!(error instanceof SandboxCreditError)) throw error;
                // These refusals come from the ledger before it writes a hold.
                if (error.code === 'insufficient_credits' || error.code === 'spend_limit_reached') {
                    await recordPrivateProvisionRenewalRefusalInTx(tx, row.id, { code: error.code, heldUntil: input.leaseExpiresAt });
                }
                return error;
            }
            if (renewalRefusal) await recordPrivateProvisionRenewalRefusalInTx(tx, row.id, null);
            return expiresAt.getTime();
        }, sandboxReserveTx);
        if (extension instanceof SandboxCreditError) reportRefusedComputeSpendingLimit(row.homeId, extension);
        else heldUntil = extension;
    }
    let endsAt = receipt!.expiresAt;
    const wanted = Math.min(heldUntil, readPrivateProvisionLatestEndV1({ arm, scheduledFor }));
    if (endsAt - now.getTime() <= BROKER_COMPUTER_RENEWAL_LEAD_MS && wanted > endsAt) {
        const renewed = await renewPrivateProvisionBrokerReceipt(row, wanted, input.signal);
        await inTx(tx => recordRenewedPrivateProvisionReceiptInTx(tx, row.id, renewed));
        endsAt = renewed.expiresAt;
    }
    return Math.min(endsAt, heldUntil);
}

/** Its Run can't go on without it, so the Run says why it ended before the computer is deleted. */
async function settleRunOfEndedPrivateAllocation(row: StoredManagedMachine, end: Readonly<{ deadline: number; reachedTimeLimit: boolean }>, now: Date,
    readMachinePresence?: ReadMachineDaemonPresence): Promise<void> {
    const machineId = row.enrolledMachineId!;
    const lifecyclePoolSelections = readMachinePresence
        ? await prepareMachineRunsEndPoolSelections({ machineId, readMachinePresence }) : undefined;
    const refusal = readManagedAdmissionState(row.admittedInput).privateProvisionBroker?.renewalRefusal;
    await inTx(async tx => {
        let machineEndCode: WorkflowRunMachineEndCodeV1 | undefined;
        if (end.reachedTimeLimit) machineEndCode = WORKFLOW_RUN_MACHINE_TIME_LIMIT_V1;
        else if (refusal && refusal.heldUntil >= end.deadline && refusal.heldUntil - end.deadline < PRIVATE_TIME_LIMIT_ROOM_MS) {
            machineEndCode = refusal.code === 'insufficient_credits' ? WORKFLOW_RUN_MACHINE_HOURS_USED_V1 : refusal.code;
        } else if (!refusal && await areHostedSandboxHoursUsedUpInTx(tx, { managedMachineId: row.id, now })) {
            // Preserve the end reason for admissions made before Home recorded renewal refusals.
            machineEndCode = WORKFLOW_RUN_MACHINE_HOURS_USED_V1;
        }
        await settleRunsOfEndedManagedMachineInTx(tx, { machineId, now, machineEndCode, lifecyclePoolSelections });
    });
}

async function runHostedLifecycleSweep(input: Readonly<{
    homeId: string; signal: AbortSignal; fetch: typeof fetch; hearingSince: number;
    machineIds?: readonly string[];
    retryFailedBootstrapLogins?: ReadonlySet<string>;
    activeRunIds?: ReadonlySet<string>;
    nextRenewAt: Map<string, number>; retryDelayMs: number; providerRefusals: ProviderRefusals;
    guestUpdates: HostedGuestUpdates;
    now?: () => Date;
    readMachinePresence?: ReadMachineDaemonPresence;
    stopHostedMachine?: HostedMachinePower;
    wakeStoppedMachine?: HostedMachinePower;
    destroyHostedMachine?: (row: StoredManagedMachine, io: Readonly<{ signal: AbortSignal; fetch: typeof fetch; now?: () => Date }>) => Promise<boolean>;
    /** Runs one computer's Start or Stop beside the sweep: a server takes as long as it needs, and nobody else waits for it. */
    changePower(enrolledMachineId: string, change: () => Promise<void>): Promise<void>;
    powering: ReadonlyMap<string, Promise<void>>;
    /** False for every failure except a computer that no longer exists. */
    settleIfGone(error: unknown, signal?: AbortSignal): Promise<boolean>;
    onSlotFreed(): void;
    refillReleasedPool(row: StoredManagedMachine): Promise<void>;
    onMachineReady?: (row: Readonly<{
        managedId: string;
        runId: string;
        requesterAccountId: string;
        presetId: string;
    }>) => Promise<void>;
    onError(error: unknown): void;
}>): Promise<number | undefined> {
    let earliest: number | undefined;
    const consider = (at: number | undefined) => {
        if (at !== undefined && (earliest === undefined || at < earliest)) earliest = at;
    };
    const presenceTimeoutMs = resolvePresenceTimeoutConfig().machineTimeoutMs;
    const seen = new Set<string>();
    /** Per Pool and setup: the quiet computers that may still stop in this sweep. */
    const spareComputers = new Map<string, number>();
    let after: string | undefined;
    do {
        const page = await readHostedLifecyclePage(input.homeId, after, input.machineIds);
        const erasing = await readErasingAccounts(db, page.map(row => row.custodianAccountId));
        const eligible = page.filter(row => !erasing.has(row.custodianAccountId) && !isGivenUp(row));
        const now = Date.now();
        const leaseNow = (input.now ?? (() => new Date()))().getTime();
        const fundedByRowId = new Map<string, boolean>();
        const leaseLookupIds: string[] = [];
        const claimedStoppedRunIds: string[] = [];
        const fundedAccountIds: string[] = [];
        const brokerRows: HostedLifecycleRow[] = [];
        const firstSetupRuns = new Map<string, string>();
        for (const row of eligible) {
            if (!row.enrolledMachine) continue;
            const isFunded = isFundedHostedMachine(row);
            fundedByRowId.set(row.id, isFunded);
            const admission = readManagedAdmissionState(row.admittedInput);
            if (admission.privateProvisionBroker?.receipt) brokerRows.push(row);
            // Whatever a person has done to it since that Run makes it theirs to stop.
            if (!isFunded && !admission.homeCreation && admission.currentAdmission === undefined && row.desired === 'start'
                && !input.activeRunIds?.has(row.admittedActionRequestId) && isNeverReportedMachine(row.enrolledMachine)
                && !isManagedMachineObservedAsleep(row) && projectManagedEffectiveRetention(row, admission).kind === 'until-delete') {
                firstSetupRuns.set(row.id, row.admittedActionRequestId);
            }
            if (isFunded) fundedAccountIds.push(row.custodianAccountId);
            if (row.desired === 'start' || isFunded) leaseLookupIds.push(row.id);
            if (!isFunded && row.desired === 'start' && isManagedMachineObservedAsleep(row)) claimedStoppedRunIds.push(row.admittedActionRequestId);
        }
        const [leaseByManagedId, lapseByAccountId, startingRunIds, brokerRunsEnded, cancelledFirstSetups] = await Promise.all([
            leaseLookupIds.length > 0
                ? (async () => {
                    const leases = new Map<string, {
                        managedMachineId: string;
                        provider: string;
                        teamId: string | null;
                        status: string;
                        expiresAt: Date;
                        hibernatedAt: Date | null;
                        endedAt: Date | null;
                    }>();
                    for (const chunk of portableQueryChunks({ values: leaseLookupIds, bindingsPerValue: 1 })) {
                        const rows = await db.hostedSandboxLease.findMany({
                            where: { managedMachineId: { in: [...chunk] } },
                            select: { managedMachineId: true, provider: true, teamId: true, status: true, expiresAt: true, hibernatedAt: true, endedAt: true },
                        });
                        for (const lease of rows) leases.set(lease.managedMachineId, lease);
                    }
                    return leases;
                })()
                : Promise.resolve(null),
            fundedAccountIds.length > 0
                ? inReadSnapshot(tx => readAccountsPlanLapseStateInTx(tx, fundedAccountIds, process.env, new Date(leaseNow)))
                : Promise.resolve(null),
            readQueuedUnassignedHostedRunIds(db, claimedStoppedRunIds),
            readBrokerComputersOfEndedRuns(brokerRows),
            firstSetupRuns.size > 0 ? db.automationRun.findMany({ where: {
                id: { in: [...firstSetupRuns.values()] },
                state: 'cancelled',
            }, select: { id: true, accountId: true } }) : [],
        ]);
        let stoppedHomeProviders: Promise<Awaited<ReturnType<typeof readHomeComputerLeaseProvidersInTx>>> | undefined;
        const readStoppedHomeProviders = () => stoppedHomeProviders ??= inReadSnapshot(tx => {
            const leases = new Map(eligible.flatMap(row => {
                const lease = leaseByManagedId?.get(row.id);
                return lease && row.desired === 'stop' && isHomeProvidedMachine(row) ? [[row.id, lease] as const] : [];
            }));
            return readHomeComputerLeaseProvidersInTx(tx, leases);
        });
        const cancelledFirstSetupByRun = new Map(cancelledFirstSetups.map(run => [run.id, run.accountId]));
        type StopDecision = Readonly<{
            kind: 'stop';
            reason?: 'quiet' | 'silent' | 'never_connected' | 'plan_lapsed' | 'lease_expired';
            renewalRefusal?: SandboxCreditError;
            deleteAt?: number;
            lapsedAt?: number;
        }>;
        /** Has a `deadline` key when a hold pays for it: a Broker's allocation ends then, one the Home provides has no end. */
        type StartDecision = Readonly<{ kind: 'start' }> | Readonly<{ kind: 'start'; deadline: number | undefined }>;
        type RowPlan = {
            row: HostedLifecycleRow;
            isFunded: boolean;
            decision: Readonly<{ kind: 'delete'; allocationEnded?: Readonly<{ deadline: number; reachedTimeLimit: boolean }> }> | Readonly<{ kind: 'renew-storage'; deleteAt: number }> | StopDecision | StartDecision
                | Readonly<{ kind: 'start-happier' }>
                | (ReturnType<typeof decideHostedMachineLifecycle> & { initStoppedLifecycle?: ManagedHostedLifecycleV1 });
            leaseWakeAt?: number;
            privateExpiresAt?: number;
            /** The Broker's computer needs its next time now; until when its hold lasts. */
            renewsHold?: number;
            allowRenewalWake?: false;
        };
        const plans: RowPlan[] = [];
        const stoppedFilesNotices: StoppedComputerFilesDeletion[] = [];
        const deleteIds: string[] = [];
        const readyCandidateRunIds: string[] = [];
        const scheduledReady: Array<{ managedId: string; runId: string; requesterAccountId: string; presetId: string }> = [];
        for (const row of eligible) {
            seen.add(row.id);
            if (!row.enrolledMachine || input.signal.aborted) continue;
            try {
                const isFunded = fundedByRowId.get(row.id) === true;
                const admission = readManagedAdmissionState(row.admittedInput);
                const hostedLifecycle = admission.hostedLifecycle;
                if (readManagedBrokerRental(admission)) continue;
                if (admission.scheduledBrokerRental) {
                    if (row.desired === 'start' && row.presetId && isMachineReachableV1({ machine: serializeMachinePresence(row.enrolledMachine) })) {
                        readyCandidateRunIds.push(row.admittedActionRequestId);
                        scheduledReady.push({ managedId: row.id, runId: row.admittedActionRequestId,
                            requesterAccountId: row.custodianAccountId, presetId: row.presetId });
                    }
                    continue;
                }
                const privateExpiresAt = admission.privateProvisionBroker?.receipt?.expiresAt;
                // Until its first start is recorded, the Run that makes it owns its start; afterwards this sweep does.
                const runMakesIt = hostedLifecycle === undefined && input.activeRunIds?.has(row.admittedActionRequestId) === true;
                const lease = leaseByManagedId?.get(row.id);
                // The person's own plan says nothing about a computer that a Team pays for: that one ends when its next hour is refused.
                const lapseState = isFunded && !lease?.teamId ? lapseByAccountId?.get(row.custodianAccountId) : undefined;
                const machine = row.enrolledMachine;
                // A person waits for a Run on it. Keeping it says nothing about how long they wait for a Happier that doesn't answer.
                const endedScope = admission.creationScopeRetention?.endedAt !== undefined;
                const configuredRetention = projectManagedEffectiveRetention(row, admission);
                let retention: RetentionV1 = configuredRetention;
                if (!endedScope && !isFunded && !machine.active && !isNeverReportedMachine(machine)
                    && admission.homeCreation?.pending && readHeldRunStart(admission.homeCreation.agentStart)) {
                    retention = { kind: 'unused', afterMs: 0, effect: 'stop' };
                } else if (isFunded && row.machinePoolId && admission.workflowRunId
                    && configuredRetention.kind === 'until-delete' && isNeverReportedMachine(machine)) {
                    // Keeping a Workflow's new computer running takes effect after its first daemon report.
                    retention = resolveHomeMadeMachineRetentionV1(undefined, true);
                }
                const deletesEndedScope = endedScope && retention.kind === 'unused' && retention.effect === 'delete';
                // Nothing to stop yet: the Run that claimed this stopped computer is starting it. It can report in before that
                // start is recorded, and how long it was idle before says nothing about this Run.
                if (startingRunIds.has(row.admittedActionRequestId)
                    || (row.desired === 'start' && (!isFunded || isHomeProvidedMachine(row)) && isManagedMachineObservedAsleep(row)
                        && input.activeRunIds?.has(row.admittedActionRequestId))
                    || (row.desired === 'start' && admission.homeCreation?.pending && isNeverReportedMachine(machine) && isManagedMachineObservedAsleep(row))) continue;
                const activity = readHostedMachineActivity(machine);
                const update = input.guestUpdates.running.get(row.id);
                // Work ends the quiet time that the update belongs to.
                if (update?.restarted && (activity?.kind === 'busy' || row.desired !== 'start')) input.guestUpdates.running.delete(row.id);
                // The restarted daemon counts from its own start, but nothing happened on this computer: it was quiet before.
                const answered = update?.restarted && activity?.kind === 'idle' && (activity.since !== update.quietSince || now >= update.startedAt + 2 * presenceTimeoutMs);
                const quietActivity = !update?.restarted || activity?.kind !== 'idle' ? activity
                    : answered ? { kind: 'idle' as const, since: update.quietSince } : null;
                // Its heartbeats alone don't wake this sweep.
                const answerBy = update?.restarted && !answered ? update.startedAt + 2 * presenceTimeoutMs : undefined;
                if (answerBy !== undefined && now < answerBy) consider(answerBy);

                let decision: RowPlan['decision'];
                let leaseWakeAt: number | undefined;
                let renewsHold: number | undefined;

                if (row.desired === 'delete') {
                    decision = { kind: 'delete' as const };
                } else if (privateExpiresAt !== undefined) {
                    const deadline = Math.min(privateExpiresAt, lease?.expiresAt.getTime() ?? privateExpiresAt);
                    const observedAsleep = isManagedMachineObservedAsleep(row);
                    const { arm, scheduledFor } = admission.privateProvisionBroker!;
                    const reachedTimeLimit = readPrivateProvisionLatestEndV1({ arm, scheduledFor }) - deadline < PRIVATE_TIME_LIMIT_ROOM_MS;
                    if (brokerRunsEnded.get(row.id) === 'finished') {
                        decision = { kind: 'delete' };
                    } else if (leaseNow >= deadline) {
                        decision = { kind: 'delete', ...(row.desired === 'start' ? { allocationEnded: { deadline, reachedTimeLimit } } : {}) };
                    } else if ((!observedAsleep || lease?.status === 'running' || lease?.status === 'reserved')
                        && ((row.desired === 'stop' && row.desiredWhen === 'now') || lapseState?.lapsed)) {
                        decision = { kind: 'stop', deleteAt: deadline,
                            ...(lapseState?.lapsed ? { reason: 'plan_lapsed', lapsedAt: lapseState.lapsedAt.getTime() } : {}) };
                    } else if (row.desired === 'start' && row.desiredWhen === 'now' && observedAsleep
                        && (lease?.status === 'hibernated' || lease?.status === 'reserved') && !runMakesIt) {
                        // The owner's Start of a stopped funded Machine: Home reopens its hold and the Broker resumes the allocation.
                        // A hold that is still reserved belongs to a Start whose answer never came; that Start goes on.
                        decision = { kind: 'start', deadline };
                    } else {
                        const left = deadline - leaseNow;
                        // A turn that never says it ended gets no further hours once its Run is over.
                        const renewable = row.desired === 'start' && lease?.status === 'running' && !reachedTimeLimit && !brokerRunsEnded.has(row.id);
                        const due = renewable && left <= BROKER_COMPUTER_RENEWAL_LEAD_MS;
                        // A computer that is silent, or that nobody can pay for just now, is looked at again when half of its time is left.
                        decision = { kind: 'retain', nextAt: now + (due ? Math.min(left, Math.max(left / 2, input.retryDelayMs))
                            : renewable ? left - BROKER_COMPUTER_RENEWAL_LEAD_MS : left) };
                        if (due && machine.active) renewsHold = lease.expiresAt.getTime();
                        if (row.desired === 'start' && lapseState && !lapseState.lapsed && lapseState.planEndsAt !== null) {
                            leaseWakeAt = now + Math.max(0, lapseState.planEndsAt.getTime() - leaseNow);
                        }
                    }
                } else if (row.desired === 'stop' && row.desiredWhen === 'now'
                    && ((row.observation as { power?: unknown } | null)?.power === 'running'
                        // A Start whose answer never came still holds hours, and the computer may be on.
                        || (isFunded && lease?.status === 'reserved'))) {
                    decision = { kind: 'stop', ...(isFunded ? { deleteAt: hostedLifecycle?.deleteAt ?? leaseNow + HOSTED_SANDBOX_DELETE_AFTER_MS } : {}) };
                } else if (isFunded && (row.desired === 'stop' || lapseState?.lapsed)
                    && !(deletesEndedScope && row.desired === 'stop' && isManagedMachineObservedAsleep(row))) {
                    const lapsedAt = lapseState?.lapsed ? hostedLifecycle?.lapsedAt ?? lapseState.lapsedAt.getTime() : undefined;
                    const observedAt = (row.observation as { observedAt?: unknown } | null)?.observedAt;
                    const stoppedAt = hostedLifecycle?.stoppedAt
                        ?? lease?.hibernatedAt?.getTime()
                        ?? lease?.endedAt?.getTime()
                        ?? (typeof observedAt === 'number' ? observedAt : leaseNow);
                    // A plan that ended long ago never means a day that is already over: the whole time counts from now.
                    const deleteAt = hostedLifecycle?.deleteAt
                        ?? (lapsedAt === undefined ? stoppedAt : Math.max(leaseNow, lapsedAt)) + HOSTED_SANDBOX_DELETE_AFTER_MS;
                    if (leaseNow >= deleteAt) {
                        decision = { kind: 'delete' as const };
                    } else if (row.desired === 'start') {
                        decision = { kind: 'stop' as const, reason: 'plan_lapsed', deleteAt, lapsedAt };
                    } else {
                        const homeProvided = isHomeProvidedMachine(row);
                        if (homeProvided && isManagedMachineObservedAsleep(row)) {
                            const warnAt = readStoppedComputerFilesDeletionWarningAt(deleteAt);
                            if (leaseNow < warnAt) consider(now + warnAt - leaseNow);
                            else stoppedFilesNotices.push({ managedMachineId: row.id, custodianAccountId: row.custodianAccountId,
                                teamId: lease?.teamId ?? null, deleteAt });
                        }
                        const renewStorageAt = await readStoppedStorageRenewalAt(row, stoppedAt, deleteAt, homeProvided
                            ? async () => readDeclaredHostedRetentionForProvider((await readStoppedHomeProviders()).get(row.id))
                            : undefined);
                        decision = renewStorageAt !== undefined && leaseNow >= renewStorageAt
                            ? { kind: 'renew-storage', deleteAt }
                            : {
                                kind: 'retain',
                                nextAt: now + Math.max(0, (renewStorageAt ?? deleteAt) - leaseNow),
                                ...(!hostedLifecycle || hostedLifecycle.state === 'running'
                                    ? { initStoppedLifecycle: buildStoppedHostedLifecycle(stoppedAt, deleteAt, lapsedAt) }
                                    : {}),
                            };
                    }
                } else if (firstSetupRuns.has(row.id)
                    && cancelledFirstSetupByRun.get(row.admittedActionRequestId) === row.custodianAccountId && await canStopHostedMachine(row)) {
                    // The person cancelled this computer's first Run before it reported.
                    decision = { kind: 'stop', reason: 'never_connected' };
                } else if (isHomeManagedStartUnderway(row) || !isFunded && row.desired === 'start' && row.desiredWhen === 'now'
                    && isManagedMachineObservedAsleep(row) && admission.homeCreation?.pending) {
                    decision = { kind: 'start' };
                } else if (isFunded && row.desired === 'start' && row.desiredWhen === 'now' && isManagedMachineObservedAsleep(row)
                    && (lease?.status === 'hibernated' || lease?.status === 'reserved') && !runMakesIt) {
                    decision = { kind: 'start', deadline: undefined };
                } else {
                    decision = decideHostedMachineLifecycle({ now, startedAt: Math.max(row.createdAt.getTime(), observedRunningAt(row)),
                        // A computer known to be stopped has nothing to say; only a running one gets time to report back.
                        hearingSince: isManagedMachineObservedAsleep(row) ? 0 : input.hearingSince,
                        active: machine.active, lastActiveAt: machine.lastActiveAt?.getTime() ?? null,
                        activity: quietActivity, retention, presenceTimeoutMs, automationRuns: machine.automationClaimedRuns });
                    if (answered && decision.kind !== 'retain' && await inReadSnapshot(tx => hasMachineWorkSinceInTx(tx, { homeId: row.homeId,
                        managedId: row.id, enrolledMachineId: row.enrolledMachineId!, since: update.startedAt }))) {
                        // The new daemon is about to take it, and counts its own quiet time afterwards.
                        input.guestUpdates.running.delete(row.id);
                        decision = { kind: 'retain', nextAt: now + ('afterMs' in retention ? retention.afterMs : 0) };
                    }
                    if (decision.kind !== 'retain' && decision.reason === 'quiet' && retention.kind === 'unused' && row.machinePoolId && row.presetId
                        && takesMachinePoolWork(row.custodianAccountId, machine)
                        && !readMachinePoolWorkerRunId(row.admittedInput)
                        // One whose stop was cut off is finished, not kept.
                        && admission.submittedEffect?.intent !== 'stop') {
                        const kept = `${row.machinePoolId}:${row.presetId}`;
                        const spare = spareComputers.get(kept) ?? await readMachinePoolSpareComputers(row.machinePoolId, row.presetId);
                        spareComputers.set(kept, spare - 1);
                        if (spare <= 0) {
                            decision = { kind: 'retain', nextAt: now + retention.afterMs };
                            if (update?.restarted) input.guestUpdates.running.delete(row.id);
                        }
                    }
                    if (lease && decision.kind === 'retain') {
                        // An update uses only time that was held already.
                        const extended = lease.status === 'running' && !isHostedSandboxLeaseUsable(lease, leaseNow) && (!update || activity?.kind === 'busy')
                            ? await inTx(async tx => {
                                try {
                                    return await extendHostedSandboxLeaseInTx(tx, {
                                        managedMachineId: row.id, now: new Date(leaseNow), ifExpiresAt: lease.expiresAt,
                                    });
                                } catch (error) {
                                    if (!(error instanceof SandboxCreditError)) throw error;
                                    if (error.code === 'insufficient_credits' || error.code === 'spend_limit_reached') {
                                        await recordHostedComputeRenewalRefusalInTx(tx, row.id, {
                                            code: error.code, heldUntil: lease.expiresAt.getTime(),
                                        });
                                    }
                                    return error;
                                }
                            }, sandboxReserveTx) : undefined;
                        if (extended && !(extended instanceof SandboxCreditError)) {
                            leaseWakeAt = now + (extended.expiresAt.getTime() - leaseNow);
                        } else if (!isHostedSandboxLeaseUsable(lease, leaseNow)) {
                            // Never delete for this: the files stay for the whole time after the stop.
                            decision = { kind: 'stop', reason: 'lease_expired', deleteAt: leaseNow + HOSTED_SANDBOX_DELETE_AFTER_MS,
                                renewalRefusal: extended instanceof SandboxCreditError ? extended : undefined };
                        } else {
                            leaseWakeAt = now + (lease.expiresAt.getTime() - leaseNow);
                        }
                    }
                    if (isFunded && lapseState && !lapseState.lapsed && lapseState.planEndsAt !== null) {
                        const planWakeAt = now + Math.max(0, lapseState.planEndsAt.getTime() - leaseNow);
                        if (leaseWakeAt === undefined || planWakeAt < leaseWakeAt) leaseWakeAt = planWakeAt;
                    }
                    // On, but nothing is heard from it for as long as makes any computer offline: its Happier may have crashed,
                    // and a provider that freezes its computers wakes it just as dead. Asked once, before anything else ends the silence.
                    if (row.desired === 'start' && !isManagedMachineObservedAsleep(row) && !isNeverReportedMachine(machine)
                        && (decision.kind === 'retain' || 'reason' in decision && decision.reason === 'silent')
                        && !isMachineReachableV1({ machine: serializeMachinePresence(machine) }) && input.guestUpdates.asked.get(row.id) !== silenceOf(row)) {
                        const offlineAt = Math.max(machine.lastActiveAt.getTime(), observedRunningAt(row), input.hearingSince) + presenceTimeoutMs;
                        if (now >= offlineAt) decision = { kind: 'start-happier' };
                        else consider(offlineAt);
                    }
                }
                // A quiet computer can reach the provider's run limit before its idle deadline. Renewing its time
                // may keep it running, but it does not authorize another start. A Run or accepted message can wake it.
                const allowRenewalWake = quietActivity?.kind === 'idle' && retention.kind === 'unused'
                    && retention.effect === 'stop' ? false : undefined;
                plans.push({ row, isFunded, decision, leaseWakeAt, privateExpiresAt, renewsHold, allowRenewalWake });
                if (decision.kind === 'delete') deleteIds.push(row.id);
                else if (row.desired === 'start' && row.presetId && decision.kind !== 'stop'
                    && (privateExpiresAt === undefined || lease?.status === 'running')
                    && isMachineReachableV1({ machine: serializeMachinePresence(machine) })) {
                    readyCandidateRunIds.push(row.admittedActionRequestId);
                }
            } catch (error) {
                input.onError(error);
                consider(Date.now() + input.retryDelayMs);
            }
        }
        const [deleteRowsById, queuedUnassignedRunIds] = await Promise.all([
            deleteIds.length > 0
                ? (async () => {
                    const map = new Map<string, StoredManagedMachine>();
                    for (const chunk of portableQueryChunks({ values: deleteIds, bindingsPerValue: 1, fixedBindings: 2 })) {
                        const rows = await db.managedMachine.findMany({
                            where: { id: { in: [...chunk] }, allocation: 'bound', archivedAt: null },
                        });
                        for (const current of rows) map.set(current.id, current);
                    }
                    return map;
                })()
                : Promise.resolve(null),
            readQueuedUnassignedHostedRunIds(db, readyCandidateRunIds),
        ]);
        for (const ready of scheduledReady) {
            if (queuedUnassignedRunIds.has(ready.runId)) await input.onMachineReady?.(ready).catch(input.onError);
        }
        const stopHostedMachineAndCommit = async (
            row: HostedLifecycleRow,
            stopOptions: Readonly<{
                endedAt?: Date;
                alreadyStopped?: true;
                suspendDeadline?: number;
                buildHostedLifecycle?: (endedAtMs: number) => ManagedHostedLifecycleV1;
                queuedRunErrorCode?: SandboxCreditError['code'] | 'provider_unavailable' | 'daemon_not_running';
                /** The computer worked before, so a Run that waits for it gets another one when this one is gone. */
                retryRunWhenGone?: boolean;
            }>,
        ): Promise<void> => {
            const failQueuedRunInTx = async (tx: Tx, now: Date, refusalCode?: string) => {
                const errorCode = refusalCode ?? stopOptions.queuedRunErrorCode;
                if (!stopOptions.queuedRunErrorCode || !errorCode) return;
                await failAutomationRunWithoutContentInTx({
                    tx,
                    // The Run this stop was decided for; one that took the computer meanwhile starts it again.
                    runId: row.admittedActionRequestId,
                    accountId: row.custodianAccountId,
                    previousState: 'queued',
                    errorCode,
                    settleWorkflowCustody: true,
                    where: { claimedByMachineId: null, assignments: { none: {} } },
                    now,
                    tellPerson: true,
                });
                // Nobody is left to do what a person pressed for either. One that reported before gets it when it is started again.
                const { homeCreation } = readManagedAdmissionState(row.admittedInput);
                if (homeCreation?.pending && (row.enrolledMachine && isNeverReportedMachine(row.enrolledMachine) || readHeldRunStart(homeCreation.agentStart))) await settleManagedHomeCreationInTx(tx, row.id, errorCode);
            };
            if (!stopOptions.alreadyStopped) {
                if (!await inTx(tx => submitHomeManagedStopInTx(tx, row.id, isFundedHostedMachine(row) ? undefined : row.intentRevision))) return;
                try {
                    if (input.stopHostedMachine && row.enrolledMachineId) {
                        await input.stopHostedMachine({
                            homeId: row.homeId,
                            managedId: row.id,
                            enrolledMachineId: row.enrolledMachineId,
                            signal: input.signal,
                        });
                    } else {
                        await runHostedLifecycleNativeEffect({
                            row,
                            effect: 'stop',
                            signal: input.signal,
                            fetch: input.fetch,
                        });
                    }
                } catch (error) {
                    noteProviderRefusal(input.providerRefusals, row, error, input.retryDelayMs);
                    await inTx(async tx => {
                        await withdrawHomeManagedStopInTx(tx, row.id);
                        if (error instanceof HostedMachineGoneError && !stopOptions.retryRunWhenGone) {
                            await failQueuedRunInTx(tx, (input.now ?? (() => new Date()))());
                        } else if (error instanceof ManagedMachineNativeRefusal && LASTING_HOSTED_STOP_REFUSAL_CODES.has(error.code)) {
                            // Trying again can't help until the person changes the key or deletes this computer.
                            await failQueuedRunInTx(tx, (input.now ?? (() => new Date()))(), error.code);
                            // Nobody else can end a computer with included hours.
                            if (!isFundedHostedMachine(row)) await noteRefusedStopInTx(tx, row, error.code);
                        }
                    }).catch(input.onError);
                    throw error;
                }
            }
            const lifecyclePoolSelections = input.readMachinePresence && row.enrolledMachineId
                ? await prepareMachineRunsEndPoolSelections({ machineId: row.enrolledMachineId,
                    readMachinePresence: input.readMachinePresence }) : undefined;
            await inTx(async tx => {
                await noteRefusedStopInTx(tx, row, null);
                const current = await tx.managedMachine.findUnique({ where: { id: row.id } });
                if (!current || current.archivedAt !== null) return;
                if (stopOptions.alreadyStopped && current.intentRevision !== row.intentRevision) return;
                // Somebody pressed Start or a Run took it while it was being stopped: it is stopped now, and that start comes next.
                const startNext = current.intentRevision !== row.intentRevision && current.desired === 'start' && !isFundedHostedMachine(current);
                // It is off now, whoever asked; only a computer meant to be on for something newer isn't recorded as stopped.
                if (!startNext && current.desired !== 'stop' && current.desired !== row.desired) {
                    await withdrawHomeManagedStopInTx(tx, row.id);
                    return;
                }
                const endedAt = stopOptions.endedAt ?? (input.now ?? (() => new Date()))();
                const lease = await tx.hostedSandboxLease.findUnique({ where: { managedMachineId: current.id } });
                await settleActiveHostedSandboxLeaseForMachineInTx(tx, {
                    managedMachineId: current.id,
                    endedAt,
                    activeStatus: 'hibernated',
                }, lease);
                await reportManagedStoppedObservationInTx(tx, current, { observedAt: endedAt.getTime() }, {
                    hostedRetentionStop: true, lifecyclePoolSelections, hostedLeaseEnd: { lease, endedAt }, ...(startNext ? { startNext } : {}),
                    ...(stopOptions.suspendDeadline === undefined ? {} : { suspendDeadline: stopOptions.suspendDeadline }),
                    ...(stopOptions.buildHostedLifecycle ? { hostedLifecycle: stopOptions.buildHostedLifecycle(endedAt.getTime()) } : {}),
                });
                await failQueuedRunInTx(tx, endedAt);
            });
        };
        /**
         * Starts and stops a computer whose provider would soon delete its files, so the provider counts its time from now.
         * Nobody uses it meanwhile: a claim holds hours before it waits for this to end, and one that already does is left alone.
         * No hold is opened for it, and the day the Home deletes it stays.
         */
        const renewStoppedStorage = async (row: HostedLifecycleRow): Promise<number | undefined> => {
            const hold = await db.hostedSandboxLease.findUnique({ where: { managedMachineId: row.id }, select: { status: true } });
            if (hold?.status === 'reserved' || hold?.status === 'running') return;
            const power = (effect: 'start' | 'stop') => runHostedLifecycleNativeEffect({ row, effect, signal: input.signal, fetch: input.fetch });
            try {
                await power('start');
            } catch (error) {
                // It may have started before the answer got lost.
                if (!(error instanceof HostedMachineGoneError)) await power('stop').catch(input.onError);
                throw error;
            }
            await power('stop');
            const stoppedAt = (input.now ?? (() => new Date()))().getTime();
            await inTx(async tx => {
                const current = await tx.managedMachine.findUnique({ where: { id: row.id } });
                const hostedLifecycle = current && readManagedAdmissionState(current.admittedInput).hostedLifecycle;
                if (hostedLifecycle?.state !== 'stopped') return;
                await updateManagedHostedLifecycleInTx(tx, current!, { ...hostedLifecycle, stoppedAt });
            });
            return stoppedAt;
        };
        /**
         * The computer sleeps next, so nobody waits while it gets the Home's Happier. True when it isn't to be stopped now: its new
         * daemon has yet to answer, or somebody uses it again. Whatever goes wrong, the computer is stopped as without an update.
         */
        const updateQuietGuest = async (row: HostedLifecycleRow, quietSince: number): Promise<boolean> => {
            const { tried, running } = input.guestUpdates;
            // The install, and then the restart, each get the time after which the Home calls a computer silent. A slow
            // install never cuts the restart off, which could leave the computer without a daemon.
            const overdue = new AbortController();
            const startLimit = () => setTimeout(() => overdue.abort(new ManagedMachineError('provider_unavailable')), presenceTimeoutMs);
            let limit = startLimit();
            const io = { env: process.env, fetch: input.fetch, signal: AbortSignal.any([input.signal, overdue.signal]) };
            const startedAt = Date.now();
            let restarting = false;
            const isUsedAgain = () => inReadSnapshot(async tx => {
                const current = await tx.managedMachine.findUnique({ where: { id: row.id }, select: { intentRevision: true,
                    enrolledMachine: { select: { managedActivityKind: true, managedActivityIdleSince: true } } } });
                return current?.intentRevision !== row.intentRevision || current.enrolledMachine?.managedActivityKind === 'busy'
                    // Work that came and ended meanwhile began a new quiet time. A restarted daemon begins one without any work.
                    || !restarting && current.enrolledMachine?.managedActivityIdleSince?.getTime() !== quietSince
                    || await hasMachineWorkSinceInTx(tx, { homeId: row.homeId, managedId: row.id, enrolledMachineId: row.enrolledMachineId!, since: startedAt });
            });
            running.set(row.id, { quietSince, startedAt, restarted: false });
            try {
                const update = await findHostedGuestUpdate(row, io);
                if (!update || tried.get(row.id) === update.versionId) return false;
                tried.set(row.id, update.versionId);
                if (!await updateHostedGuest(row, { ...io, mayRestart: async () => {
                    if (await isUsedAgain()) return false;
                    restarting = true;
                    clearTimeout(limit);
                    limit = startLimit();
                    return true;
                } })) {
                    tried.delete(row.id);
                    return true;
                }
                running.set(row.id, { quietSince, startedAt, restarted: true });
                return true;
            } catch (error) {
                input.onError(error);
                return await isUsedAgain();
            } finally {
                clearTimeout(limit);
                if (!running.get(row.id)?.restarted) running.delete(row.id);
            }
        };
        /** Whatever goes wrong, this silence has had its start: the time the computer has for being silent goes on. */
        const startSilentGuest = async (row: HostedLifecycleRow): Promise<void> => {
            input.guestUpdates.asked.set(row.id, silenceOf(row));
            try {
                const signal = AbortSignal.any([input.signal, AbortSignal.timeout(presenceTimeoutMs)]);
                // The question whether it still exists may come after that time is over.
                const result = await runHostedLifecycleNativeEffect({ row, signal: input.signal, fetch: input.fetch,
                    effect: () => startHostedGuest(row, { env: process.env, fetch: input.fetch, signal }) });
                if (result === 'stopped') {
                    await stopHostedMachineAndCommit(row, { alreadyStopped: true,
                        ...(isFundedHostedMachine(row) ? { buildHostedLifecycle: buildStoppedHostedLifecycle } : {}) });
                    return;
                }
                await inTx(async tx => {
                    const current = await tx.managedMachine.findUnique({ where: { id: row.id }, select: { intentRevision: true } });
                    // It has the time of any other start to report.
                    if (current?.intentRevision === row.intentRevision) await commitRestoredHostedMachineInTx(tx, { managedId: row.id,
                        startedAt: (input.now ?? (() => new Date()))() });
                });
            } catch (error) {
                if (error instanceof HostedMachineGoneError) throw error;
                input.onError(error);
            }
        };
        /** The next thing to do for the files of a computer that is off: keep them at its provider, or delete them. */
        const considerStoppedStorage = async (row: HostedLifecycleRow, stoppedAt: number, deleteAt: number) => {
            const nextAt = await readStoppedStorageRenewalAt(row, stoppedAt, deleteAt) ?? deleteAt;
            const checkedAt = (input.now ?? (() => new Date()))().getTime();
            const warnAt = readStoppedComputerFilesDeletionWarningAt(deleteAt);
            const next = isHomeProvidedMachine(row) && warnAt > checkedAt ? Math.min(nextAt, warnAt) : nextAt;
            consider(Date.now() + Math.max(0, next - checkedAt));
        };
        await Promise.all(plans.map(async ({ row, isFunded, decision, leaseWakeAt, privateExpiresAt, renewsHold, allowRenewalWake }) => {
            if (input.signal.aborted) return;
            const renewalWait = (retryAt: number) => decision.kind === 'renew-storage'
                ? Math.min(retryAt, now + decision.deleteAt - leaseNow) : retryAt;
            const considerRetry = () => consider(decision.kind === 'delete'
                ? nextDeleteTryAt(row, leaseByManagedId?.get(row.id)?.expiresAt, leaseNow, input.retryDelayMs)
                : renewalWait(Date.now() + input.retryDelayMs));
            try {
                // A Start or Delete asked for while it is being stopped doesn't wait for a system that ignores its shutdown.
                // The Stop is still watched: when the computer does go off, the Start comes next.
                const stopping = readManagedAdmissionState(row.admittedInput).submittedEffect;
                if (row.desired !== 'stop' && stopping?.intent === 'stop' && stopping.expectedIntentRevision !== row.intentRevision) {
                    await inTx(tx => withdrawHomeManagedStopInTx(tx, row.id));
                }
                const changesProviderPower = decision.kind === 'stop' || decision.kind === 'delete' || decision.kind === 'renew-storage';
                if (!changesProviderPower) input.providerRefusals.delete(row.id);
                if (row.desired === 'start' && decision.kind !== 'stop' && decision.kind !== 'delete'
                    && readManagedAdmissionState(row.admittedInput).refusedStart?.intentRevision === row.intentRevision) {
                    await inTx(tx => noteRefusedStopInTx(tx, row, null));
                }
                const waitsUntil = changesProviderPower ? readRefusalWait(input.providerRefusals, row) : undefined;
                if (waitsUntil !== undefined) {
                    consider(renewalWait(waitsUntil));
                    return;
                }
                if (decision.kind === 'delete') {
                    const current = deleteRowsById?.get(row.id);
                    const destroyMachine = input.destroyHostedMachine ?? destroyHostedPresetMachine;
                    if (current && current.intentRevision === row.intentRevision) {
                        const allocationEnded = 'allocationEnded' in decision ? decision.allocationEnded : undefined;
                        if (allocationEnded) {
                            await settleRunOfEndedPrivateAllocation(current, allocationEnded, new Date(leaseNow), input.readMachinePresence);
                        }
                        if (await destroyMachine(current, {
                            signal: input.signal,
                            fetch: input.fetch,
                            ...(input.now ? { now: input.now } : {}),
                        })) {
                            input.onSlotFreed();
                            const endedAt = (input.now ?? (() => new Date()))();
                            await inTx(async tx => {
                                if (privateExpiresAt === undefined) {
                                    await settleActiveHostedSandboxLeaseForMachineInTx(tx, {
                                        managedMachineId: current.id,
                                        endedAt,
                                        activeStatus: 'settled',
                                    });
                                }
                                await failAutomationRunWithoutContentInTx({
                                    tx,
                                    runId: current.admittedActionRequestId,
                                    accountId: current.custodianAccountId,
                                    previousState: 'queued',
                                    errorCode: 'lease_unavailable',
                                    settleWorkflowCustody: true,
                                    where: { claimedByMachineId: null, assignments: { none: {} } },
                                    now: endedAt,
                                    // Somebody's own Delete is no news to them.
                                    tellPerson: current.desired !== 'delete',
                                });
                            });
                            if (current.desired === 'delete') await input.refillReleasedPool(current);
                        } else if (privateExpiresAt !== undefined && privateExpiresAt > leaseNow + input.retryDelayMs) {
                            consider(now + privateExpiresAt - leaseNow);
                        } else {
                            considerRetry();
                        }
                    }
                    input.nextRenewAt.delete(row.id);
                    return;
                }
                if (decision.kind === 'renew-storage') {
                    await input.changePower(row.enrolledMachineId!, async () => {
                        try {
                            const stoppedAt = await renewStoppedStorage(row);
                            input.providerRefusals.delete(row.id);
                            if (stoppedAt !== undefined) await considerStoppedStorage(row, stoppedAt, decision.deleteAt);
                        } catch (error) {
                            noteProviderRefusal(input.providerRefusals, row, error, input.retryDelayMs, renewalWait(Number.POSITIVE_INFINITY));
                            throw error;
                        }
                    });
                    return;
                }
                if (decision.kind === 'start-happier') {
                    input.changePower(row.enrolledMachineId!, () => startSilentGuest(row));
                    consider(leaseWakeAt);
                    return;
                }
                if (decision.kind === 'start' && !('deadline' in decision)) {
                    input.changePower(row.enrolledMachineId!, () => startOwnerKeyHostedMachine(row, { ...input, now: input.now ?? (() => new Date()) }));
                    return;
                }
                if (decision.kind === 'start') {
                    await startFundedHostedMachine(row, { ...input, now: input.now ?? (() => new Date()) });
                    consider(now + Math.max(0, (decision.deadline ?? leaseNow) - leaseNow));
                    return;
                }
                if (row.desired === 'stop' && decision.kind !== 'stop') {
                    if (decision.kind === 'retain') {
                        if (decision.initStoppedLifecycle) {
                            await inTx(async tx => {
                                const current = await tx.managedMachine.findUnique({ where: { id: row.id } });
                                if (!current || current.desired !== 'stop' || current.archivedAt !== null) return;
                                await updateManagedHostedLifecycleInTx(tx, current, decision.initStoppedLifecycle!);
                            });
                        }
                        consider(decision.nextAt);
                    }
                    return;
                }
                if (decision.kind === 'stop') {
                    const stopDeleteAt = 'deleteAt' in decision ? decision.deleteAt : undefined;
                    const stopLapsedAt = 'lapsedAt' in decision ? decision.lapsedAt : undefined;
                    const stopReason = 'reason' in decision ? decision.reason : undefined;
                    const renewalRefusal = 'renewalRefusal' in decision ? decision.renewalRefusal : undefined;
                    reportRefusedComputeSpendingLimit(row.homeId, renewalRefusal);
                    const stop = () => stopHostedMachineAndCommit(row, {
                        ...('at' in decision ? { suspendDeadline: decision.at } : {}),
                        ...(isFunded ? { buildHostedLifecycle: (endedAt: number) => buildStoppedHostedLifecycle(endedAt, stopDeleteAt, stopLapsedAt) } : {}),
                        // A Run that never reached this computer cannot start on it any more: say so instead of leaving it queued.
                        ...(stopReason === 'lease_expired' ? { queuedRunErrorCode: renewalRefusal?.code ?? 'lease_unavailable' }
                            // It reported before, and the provider did start it: its Happier is what doesn't answer.
                            : stopReason === 'silent' && !isNeverReportedMachine(row.enrolledMachine!) ? { queuedRunErrorCode: 'daemon_not_running' as const }
                            : stopReason === 'never_connected' || stopReason === 'silent' || stopReason === 'quiet' ? { queuedRunErrorCode: 'provider_unavailable' as const } : {}),
                        retryRunWhenGone: stopReason === 'silent' || stopReason === 'deadline',
                    });
                    input.nextRenewAt.delete(row.id);
                    const updating = input.guestUpdates.running.get(row.id);
                    // Its own update stops it, or lets it go on.
                    if (stopReason === 'quiet' && updating && !updating.restarted) return;
                    input.guestUpdates.running.delete(row.id);
                    const quietSince = row.enrolledMachine?.managedActivityIdleSince?.getTime();
                    const heldUntil = leaseByManagedId?.get(row.id)?.expiresAt.getTime();
                    if (stopReason === 'quiet' && !updating && quietSince !== undefined && projectManagedEffectiveRetention(row).kind === 'unused'
                        && (!isFunded || heldUntil !== undefined && heldUntil - leaseNow > 2 * presenceTimeoutMs)) {
                        input.changePower(row.enrolledMachineId!, async () => {
                            if (!await updateQuietGuest(row, quietSince)) await stop();
                        });
                        return;
                    }
                    if (!isFunded) {
                        input.changePower(row.enrolledMachineId!, stop);
                        return;
                    }
                    await stop();
                    const stoppedAt = (input.now ?? (() => new Date()))().getTime();
                    await considerStoppedStorage(row, stoppedAt, stopDeleteAt ?? stoppedAt + HOSTED_SANDBOX_DELETE_AFTER_MS);
                    return;
                }
                const queuedPresetId = row.desired === 'start' && queuedUnassignedRunIds.has(row.admittedActionRequestId) ? row.presetId : null;
                if (queuedPresetId) {
                    try {
                        await input.onMachineReady?.({
                            managedId: row.id,
                            runId: row.admittedActionRequestId,
                            requesterAccountId: row.custodianAccountId,
                            presetId: queuedPresetId,
                        });
                    } catch (error) {
                        input.onError(error);
                        consider(Date.now() + input.retryDelayMs);
                    }
                } else if (row.desired === 'start' && row.enrolledMachine?.active && row.enrolledMachine.accessClass === 'restricted' && row.machineSetup !== null) {
                    const retryFailed = row.enrolledMachineId !== null && input.retryFailedBootstrapLogins?.has(row.enrolledMachineId) === true;
                    if (retryFailed || !input.activeRunIds?.has(row.admittedActionRequestId)) {
                        await retireHostedBootstrapLogin({ row, retryFailed, signal: input.signal, fetch: input.fetch }).catch(input.onError);
                    }
                }
                consider(leaseWakeAt);
                if (renewsHold !== undefined) {
                    // A Broker that doesn't answer is asked again when half of the time is left, like one that has no more to give.
                    const endsAt = await renewPrivateAllocation({ row, leaseExpiresAt: renewsHold, now: new Date(leaseNow), signal: input.signal })
                        .catch((error: unknown) => { input.onError(error); return leaseNow; });
                    if (endsAt - leaseNow > BROKER_COMPUTER_RENEWAL_LEAD_MS) {
                        consider(now + endsAt - leaseNow - BROKER_COMPUTER_RENEWAL_LEAD_MS);
                        return;
                    }
                }
                if ('nextAt' in decision) consider(decision.nextAt);
                if (privateExpiresAt !== undefined) return;
                const scheduledRenewal = input.nextRenewAt.get(row.id);
                if (scheduledRenewal !== undefined && scheduledRenewal > now) {
                    if (Number.isFinite(scheduledRenewal)) consider(scheduledRenewal);
                    return;
                }
                const renewedAt = await runHostedLifecycleNativeEffect({ row, effect: 'renew', allowRenewalWake,
                    signal: input.signal, fetch: input.fetch });
                if (typeof renewedAt === 'number') {
                    input.nextRenewAt.set(row.id, renewedAt);
                    consider(renewedAt);
                } else {
                    input.nextRenewAt.set(row.id, Number.POSITIVE_INFINITY);
                }
            } catch (error) {
                input.onError(error);
                if (await input.settleIfGone(error)) return;
                if (decision.kind === 'delete') noteProviderRefusal(input.providerRefusals, row, error, input.retryDelayMs);
                considerRetry();
            }
        }));
        if (stoppedFilesNotices.length > 0 && !input.signal.aborted
            && !await reportStoppedComputerFilesDeletionNotices(stoppedFilesNotices)
            && stoppedFilesNotices.some(({ deleteAt }) => leaseNow + input.retryDelayMs < deleteAt)) {
            consider(now + input.retryDelayMs);
        }
        after = page.length === hostedLifecyclePageSize ? page.at(-1)?.id : undefined;
    } while (after && !input.signal.aborted);
    if (!input.machineIds) for (const id of input.nextRenewAt.keys()) if (!seen.has(id)) input.nextRenewAt.delete(id);
    return earliest;
}

export function createHostedPresetSandboxProvisioner(options: Readonly<{
    env?: NodeJS.ProcessEnv;
    fetch?: typeof fetch;
}> = {}): HostedPresetSandboxProvisioner {
    const env = options.env ?? process.env;
    const request = options.fetch ?? fetch;
    return async ({ job, managed, machinePoolId, presetContent, signal }) => {
        if (job.privateProvision) throw new ManagedMachineError('automation_rearm_required');
        const escrow = job.hostedEscrowArmingGrantId ? await inReadSnapshot(async tx => {
            const row = await tx.managedMachine.findUnique({ where: { id: managed.id } });
            const pinned = row && row.intentRevision === managed.intentRevision
                ? await openHostedPresetSandboxEscrowInTx(tx, job, row) : null;
            if (!pinned) throw new ManagedMachineError('automation_rearm_required');
            return pinned;
        }) : null;
        const snapshot = escrow?.presetContent ?? presetContent;
        const content = ManagedMachinePresetStoredContentV1Schema.safeParse(snapshot?.content);
        const opened = escrow?.opened ?? (content.data?.t === 'plain' ? content.data.v : undefined);
        const launch = opened?.launch;
        const ref = 'bootstrapCredentialRef' in managed ? managed.bootstrapCredentialRef : undefined;
        const credentialRef: HostedCredentialRef | undefined = opened?.funding?.kind === 'home' ? { kind: 'home' }
            : ref?.resourceRevision === undefined ? undefined
                : { kind: 'saved_secret', resourceId: ref.resourceId, resourceRevision: ref.resourceRevision };
        if (!isManagedOpaquePresetMachineV1(managed) || !snapshot || !content.success
            || !opened || !launch || !isJsonObject(launch.choices) || !credentialRef) {
            throw new ManagedMachineError('provider_unavailable');
        }
        const { target, provider, policy, credential, account } = await openHostedProvider({
            managedId: managed.id, requesterAccountId: job.requesterAccountId, requestId: job.requestId,
            pluginId: launch.provider.pluginId, localId: launch.provider.localId, credentialRef,
        });
        const restrictedServer = target.transport === 'ssh' && escrow !== undefined && escrow !== null;
        if (restrictedServer && isHappierCloudCredentialDeployment(env)) {
            throw new ManagedMachineNativeRefusal('automation_hosted_escrow_not_supported');
        }
        const { PLUGIN: plugin } = provider;
        // Legacy hosted aliases resolve through the bundled target. Retain its
        // canonical identity with the provider's qualified native result.
        // A rented server gets the same user and protections as one a person's device makes.
        const normalized = { ...opened, ...(target.transport === 'ssh' ? { enrollmentIdentity: MANAGED_SERVER_ENROLLMENT_IDENTITY_V1 } : {}), launch: { ...launch, provider: {
            pluginId: plugin.manifest.id, localId: target.localId,
        } } };
        const normalizedContent = content.data.t === 'plain'
            ? ManagedMachinePresetStoredContentV1Schema.parse({ t: 'plain', v: normalized }) : content.data;
        const correlation = { homeId: job.homeId, requestId: job.requestId, managedId: managed.id,
            expectedIntentRevision: managed.intentRevision };
        const server = target.transport === 'ssh' ? await openHostedServerGuest({ env, managedId: managed.id, credentialRef, correlation,
            enrolledMachineId: managed.enrolledMachineId }) : undefined;
        signal.throwIfAborted();
        if (managed.allocation === 'unsubmitted' && !(await submitManagedAcquire(correlation)).submitted) {
            throw new ManagedMachineError('intent_changed');
        }
        let expectedPresetContentDigest = digestManagedControllerPresetContentV1(snapshot.content);
        const provisioned = await runManagedMachineProviderSandboxProvision({
            plugin, pluginId: plugin.manifest.id, localId: target.localId, managedId: managed.id,
            choices: launch.choices, retention: managed.retention, machinePoolId: machinePoolId ?? job.poolId,
            signal, fetch: request, requestId: job.requestId,
            ...(credentialRef.kind === 'home' && provider.supportsHostedComputeOwnership ? { homeCompute: { homeId: job.homeId, connectionId: account.resourceId } } : {}),
            ...policy,
            retainedResult: opened.nativeResult,
            recoverUnreportedSubmission: managed.allocation === 'may-exist' && opened.nativeResult === undefined,
            guest: { preset: normalized, guestCli: managed.guestCli ?? readServerGuestCliIdentity(env), readHomeUrl: async () => (await readHostedHomeAddress(env)).applicationUrl,
                ...(server ? { server } : {}) },
            async reportResult(nativeResult, preparationExecution) {
                const dataKey = escrow ? decodeBase64(escrow.copyDataKey) : undefined;
                let prepared: ReturnType<typeof prepareManagedOpaquePresetReportV1>;
                try {
                    prepared = prepareManagedOpaquePresetReportV1({
                        machine: managed, content: normalizedContent, recipients: snapshot.recipients,
                        opened: normalized, accountId: job.requesterAccountId, randomBytes, nativeResult, dataKey, preparationExecution,
                    });
                } finally {
                    dataKey?.fill(0);
                }
                if (!prepared) throw new ManagedMachineError('invalid_request');
                await reportManagedAcquire({ ...correlation, presetContent: prepared.content,
                    result: projectManagedOpaquePresetAcquireResultV1(nativeResult),
                    // A computer the provider just made is on, and somebody has to stop it.
                    ...(nativeResult.kind === 'bound' ? { observation: { observedAt: Date.now(), availability: 'present' as const, power: 'running' as const } } : {}),
                }, { expectedPresetContentDigest,
                    ...(nativeResult.kind === 'bound' && credentialRef.kind === 'home' ? { homeProviderResource: nativeResult.resource } : {}),
                });
                if (nativeResult.kind === 'bound' && credentialRef.kind !== 'home') {
                    await inTx(async tx => {
                        const lease = await tx.hostedSandboxLease.findUnique({ where: { managedMachineId: managed.id } });
                        if (lease && lease.status === 'reserved' && lease.providerResourceId === null) {
                            await recordHostedSandboxResourceInTx(tx, {
                                leaseId: lease.id,
                                fenceToken: lease.fenceToken,
                                providerResourceId: extractHostedSandboxProviderResourceId(nativeResult.resource.value, managed.id),
                                resource: nativeResult.resource.value as Prisma.InputJsonValue,
                            });
                        }
                    });
                }
                expectedPresetContentDigest = digestManagedControllerPresetContentV1(prepared.content);
            },
            bindMaterializer: context => createHostedMachineMaterializer(target, provider, credential, context, account),
        });
        const { installation, ...enrollment } = provisioned;
        return { ...enrollment, hostedInstallation: installation, ...(restrictedServer ? { retireBootstrapSsh: true as const } : {}) };
    };
}

/** The Home chooses and holds capacity. Only the Broker runs this admitted occurrence and seals the guest's Run. */
async function provisionScheduledBrokerRental(
    job: HostedPresetControllerJobCapability,
    signal: AbortSignal,
    onAdmitted: (managedId: string) => Promise<void>,
    onError: (error: unknown) => void,
): Promise<string> {
    if (!job.scheduledBrokerRental) throw new ManagedMachineError('automation_rearm_required');
    const { arm, scheduledFor, event } = job.scheduledBrokerRental;
    const { homeId, requestId: runId, requesterAccountId: accountId, presetId } = job;
    const { brokerId } = arm;
    const actionId = MANAGED_ACQUIRE_ACTION_ID_V1;
    const recorded = await db.managedMachine.findUnique({
        where: { homeId_admittedActionRequestId: { homeId, admittedActionRequestId: runId } },
        select: { id: true, admittedInput: true },
    });
    const admission = recorded ? readManagedAdmissionState(recorded.admittedInput) : undefined;
    let delivery = admission?.scheduledBrokerRental;
    if (delivery && admission?.hostedLifecycle) return delivery.managedId;
    if (!delivery) {
        const input = BrokerRentalStartV1Schema.safeParse(arm.input);
        if (!input.success || input.data.retention.kind !== 'scheduled-run') throw new ManagedMachineError('automation_rearm_required');
        const { entries, funding, retention: { durationMs } } = input.data;
        const start = 'permission' in arm ? {
            operationId: deriveBrokerScheduledJobOperationIdV1({ brokerId, homeId, accountId, permissionId: arm.permission.permissionId,
                triggerId: arm.triggerId, triggerRevision: arm.triggerRevision, actionId, scheduledFor }),
            authority: { occurrence: { v: 1, kind: 'schedule', brokerId, homeId,
                ownerAccountId: accountId, permission: arm.permission, actionId, scheduledFor } satisfies BrokerScheduledJobV1['occurrence'] },
        } : event && { operationId: deriveBrokerRentalEventIdsV1(event.occurrence).operationId, authority: event };
        if (!start) throw new ManagedMachineError('automation_rearm_required');
        const { operationId, authority } = start;
        const routed = await routeHomeBrokerRentalHold({ homeId, accountId, operationId, entries, funding,
            retention: { kind: 'run', endsAt: scheduledFor + durationMs } }, signal, {
            async admitInTx(tx, managedId) {
                await assertHostedPresetRunStillQueuedInTx(tx, { homeId, runId, requesterAccountId: accountId, presetId });
                await admitHostedPresetSandbox({ job, brokerRentalManagedId: managedId, fundingTransaction: tx });
            },
            async submit(rentalRouting) {
                await onAdmitted(rentalRouting.managedId);
                signal.throwIfAborted();
                const request = { ...authority, input: arm.input, rentalRouting } satisfies BrokerScheduledJobV1 | BrokerRentalEventJobV1;
                return submitPrivateBrokerRequestWithStatus(BROKER_JOBS_PATH_V1, request, BrokerJobSuccessV1Schema, signal);
            },
            async onDefiniteAbsenceInTx(tx, failedId) {
                const row = await tx.managedMachine.findFirst({ where: { id: failedId, homeId, admittedActionRequestId: runId,
                    allocation: 'unsubmitted', archivedAt: null, enrolledMachineId: null } });
                if (!row) throw new ManagedMachineError('intent_changed');
                // The Broker's refusal established absence for this exact placement. Retire only that unused Home admission.
                await tx.managedMachine.update({ where: { id: row.id }, data: { allocation: 'confirmed-absent',
                    creationState: 'canceled', archivedAt: new Date(), admittedActionRequestId: randomUUID() } });
                await invalidateManagedMachineInTx(tx, row);
            },
        });
        const result = BrokerJobSuccessV1Schema.safeParse(routed.response.body);
        const confirmed = result.success ? BrokerRentalScheduledDeliveryV1Schema.safeParse(result.data.result).data : undefined;
        const { hold } = routed;
        if (hold && (routed.response.status === 200 || routed.response.status === 503
            || readActionErrorCodeV1(routed.response.body) === 'broker_operation_outcome_uncertain')) {
            await recordHomeBrokerRentalLease(homeId, hold, confirmed?.managedId === hold.managedMachineId).catch(onError);
            emitHostedPresetWake({ kind: 'lifecycle' });
        }
        if (!confirmed || !hold || confirmed.managedId !== hold.managedMachineId) {
            const failure = ActionExecuteFailureSchema.safeParse(routed.response.body);
            if (failure.success) throwPrivateProvisionRefusal(failure.data);
            throw new ManagedMachineError('automation_rearm_required');
        }
        delivery = confirmed;
    }

    const admittedDelivery = delivery;
    const { managedId } = admittedDelivery;
    const run = { homeId, runId, requesterAccountId: accountId, presetId };
    signal.throwIfAborted();
    const enrolled = await inTx(async tx => {
        const retained = await assertHostedPresetRunStillQueuedInTx(tx, run);
        const result = await enrollHostedPresetSandboxInTx(tx, {
            job, managedId, nativeResource: { brokerManagedId: managedId }, scheduledBrokerRental: admittedDelivery,
            installationMlDsa65PublicKey: decodeBase64(admittedDelivery.installationBinding.installationMlDsa65Pk, 'base64url'),
        });
        const placement = StrictJsonValueSchema.safeParse(retained.admittedPresetPlacement).data;
        if (isJsonObject(placement) && placement.brokerRentalEndsAt !== admittedDelivery.endsAt) {
            await tx.automationRun.update({ where: { id: runId }, data: {
                admittedPresetPlacement: { ...placement, brokerRentalEndsAt: admittedDelivery.endsAt },
            } });
        }
        return result;
    });
    if (!enrolled.nativeRegistration || enrolled.nativeRegistrationIntentRevision === undefined) {
        throw new ManagedMachineError('automation_rearm_required');
    }
    const completion = { v: 1, brokerId, homeId, managedId, token: enrolled.nativeRegistration.token,
        intentRevision: enrolled.nativeRegistrationIntentRevision } satisfies BrokerRentalScheduledCompletionV1;
    const result = await submitPrivateBrokerRequest(BROKER_RENTAL_SCHEDULED_COMPLETE_PATH_V1, completion,
        PrivateProvisionBrokerOperationCompletionAcceptedV1Schema, signal);
    if ('ok' in result) throwPrivateProvisionRefusal(result);
    await inTx(async tx => {
        await assertHostedPresetRunStillQueuedInTx(tx, run);
        const row = await tx.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
        if (row.desired !== 'start' || row.archivedAt !== null) throw new ManagedMachineError('intent_changed');
        await updateManagedHostedLifecycleInTx(tx, row, { state: 'running', deleteAt: null }, { hostedStartSettled: true });
    });
    return managedId;
}

async function provisionPrivateHostedPreset(
    job: HostedPresetControllerJobCapability,
    lease: Readonly<{ id: string; fenceToken: string; provider: string; expiresAt: Date; providerResourceId: string | null }>,
    clockNow: () => Date,
    signal: AbortSignal,
): Promise<void> {
    if (!job.privateProvision) throw new ManagedMachineError('automation_rearm_required');
    const { arm, scheduledFor, press } = job.privateProvision;
    const { brokerId, armId } = arm;
    const { runId, managedId } = derivePrivateProvisionBrokerIdsV1(arm, scheduledFor);
    const request = {
        v: 1, operation: 'managed.provision', brokerId, armId, scheduledFor, provider: lease.provider, leaseExpiresAt: lease.expiresAt.getTime(),
        ...(press ? { press } : {}),
    } satisfies PrivateProvisionBrokerOperationRequestV1;
    const receipt = await submitPrivateBrokerRequest(PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1,
        request, PrivateProvisionBrokerOperationResultV1Schema, signal);
    if ('ok' in receipt) {
        if (press && receipt.errorCode === 'broker_operation_unavailable') throw new ManagedMachineError('automation_rearm_required');
        throwPrivateProvisionRefusal(receipt);
    }
    if ('state' in receipt) {
        // The Broker knows this provider made nothing. Home decides whether this operation can move.
        const home = await loadHomeCompute();
        const next = await inTx(async tx => {
            await assertHostedPresetRunStillQueuedInTx(tx, {
                homeId: job.homeId, runId, requesterAccountId: job.requesterAccountId, presetId: job.presetId,
            });
            const row = await tx.managedMachine.findUniqueOrThrow({ where: { id: managedId }, select: { id: true, admittedInput: true } });
            return await moveHoldToNextHomeProviderInTx(tx, home, { row, size: arm.funding.size, refusal: receipt.code, now: clockNow(), mode: 'privateBroker' });
        }, sandboxReserveTx);
        if (!next || 'refusal' in next) throw new ManagedMachineNativeRefusal(next?.refusal ?? 'provider_unavailable');
        return await provisionPrivateHostedPreset(job, { ...lease, provider: next.id }, clockNow, signal);
    }
    if (receipt.nativeResult.kind !== 'bound') throw new ManagedMachineError('provider_unavailable');
    const nativeResource = receipt.nativeResult.resource.value;
    if (!isJsonObject(nativeResource)) throw new ManagedMachineError('automation_rearm_required');
    signal.throwIfAborted();
    const enrolled = await inTx(async tx => {
        await assertHostedPresetRunStillQueuedInTx(tx, {
            homeId: job.homeId, runId, requesterAccountId: job.requesterAccountId, presetId: job.presetId,
        });
        if (lease.providerResourceId === null) {
            await recordHostedSandboxResourceInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
                providerResourceId: extractHostedSandboxProviderResourceId(nativeResource, managedId), resource: nativeResource });
        }
        return enrollHostedPresetSandboxInTx(tx, {
            job, managedId, nativeResource,
            installationMlDsa65PublicKey: decodeBase64(receipt.installation.installationMlDsa65Pk, 'base64url'),
            privateProvision: { arm, scheduledFor, receipt },
        });
    });
    if (!enrolled.nativeRegistration || enrolled.nativeRegistrationIntentRevision === undefined) {
        throw new ManagedMachineError('automation_rearm_required');
    }
    const completion = {
        v: 1, brokerId, armId, scheduledFor,
        operation: 'managed.provision.complete', token: enrolled.nativeRegistration.token,
        intentRevision: enrolled.nativeRegistrationIntentRevision,
    } satisfies PrivateProvisionBrokerOperationCompletionV1;
    const result = await submitPrivateBrokerRequest(PRIVATE_PROVISION_BROKER_OPERATION_HTTP_PATH_V1, completion,
        PrivateProvisionBrokerOperationCompletionAcceptedV1Schema, signal);
    if ('ok' in result) throwPrivateProvisionRefusal(result);
    const startedAt = clockNow();
    await inTx(async tx => {
        await assertHostedPresetRunStillQueuedInTx(tx, {
            homeId: job.homeId, runId, requesterAccountId: job.requesterAccountId, presetId: job.presetId,
        });
        const row = await tx.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
        if (row.desired !== 'start' || row.archivedAt !== null) throw new ManagedMachineError('intent_changed');
        await beginHostedSandboxLeaseInTx(tx, {
            leaseId: lease.id, fenceToken: lease.fenceToken,
            providerResourceId: extractHostedSandboxProviderResourceId(nativeResource, managedId), resource: nativeResource, startedAt,
        });
        await updateManagedHostedLifecycleInTx(tx, row, { state: 'running', deleteAt: null }, { hostedStartSettled: true });
    });
}

/** Drains committed Home-owned preset Runs on startup and on durable-change wakes. */
export function startHostedPresetWorker(options: Readonly<{
    fetch?: typeof fetch;
    readMachinePresence?: ReadMachineDaemonPresence;
    redisEnabled?: boolean;
    redisClient?: NonNullable<Parameters<typeof subscribeHostedPresetWake>[1]>['redisClient'];
    serverRole?: 'all' | 'api' | 'worker';
    fallbackPollMs?: number;
    provisionSandbox?: HostedPresetSandboxProvisioner;
    /** Invoked ONLY after shared enrollment and first ready observation of the credential-bound installation (defaults to preparing a restricted Workflow start). */
    onReadyPlacement?: (placement: HostedReadyPlacementV1) => Promise<HostedReadyRunGrant | void> | HostedReadyRunGrant | void;
    /** Optional host hook to wake a reused stopped hosted Machine (defaults to provider `power: start`). */
    wakeStoppedMachine?: HostedMachinePower;
    /** Optional host hook to stop a hosted Machine at retention stop (defaults to provider `power: stop`). */
    stopHostedMachine?: HostedMachinePower;
    /** Optional host hook to destroy a hosted Machine at delete/orphan-reap (defaults to `destroyHostedPresetMachine`). */
    destroyHostedMachine?: (row: StoredManagedMachine, io: Readonly<{ signal: AbortSignal; fetch: typeof fetch; now?: () => Date }>) => Promise<boolean>;
    now?: () => Date;
    onError?: (error: unknown) => void;
}> = {}) {
    const controller = new AbortController();
    const inventoryEnabled = options.serverRole === 'all' || options.serverRole === 'worker';
    let inventoryNextAt = inventoryEnabled ? 0 : Number.POSITIVE_INFINITY;
    let inventoryPass: Promise<void> | null = null;
    let rentalPass: Promise<void> | null = null;
    let pendingRentalScope = { full: false, runIds: new Set<string>(), machineIds: new Set<string>() };
    const hearingSince = Date.now();
    const provisionSandbox = options.provisionSandbox ?? createHostedPresetSandboxProvisioner({ env: process.env, fetch: options.fetch });
    const onReadyPlacement = options.onReadyPlacement ?? prepareHostedRestrictedWorkflowReadyGrant;
    const clockNow = options.now ?? (() => new Date());
    let active: Promise<void> | null = null;
    let dirty = false;
    let redisAvailable = false;
    let retryPending = false;
    let fullLifecyclePending = true;
    let jobWakePending = true;
    // Recover missed work and keep specific commit hints that arrive in the same pass.
    let pendingAcceptedWork = { recover: true, machineIds: new Set<string>() };
    const changedMachineIds = new Set<string>();
    const changedRunIds = new Set<string>();
    const stoppedRunIds = new Set<string>();
    let lifecycleNextAt: number | undefined;
    /** Usage limits that reset until then have had their start. */
    let resetsStartedUntil = 0;
    const nextRenewAt = new Map<string, number>();
    const providerRefusals: ProviderRefusals = new Map();
    const guestUpdates: HostedGuestUpdates = { tried: new Map(), running: new Map(), asked: new Map() };
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const recoveryDelayMs = options.fallbackPollMs ?? 5_000;
    const onError = options.onError ?? ((error: unknown) => warn(
        { module: 'hosted-preset-worker', errorName: error instanceof Error ? error.name : 'unknown',
            errorCode: readActionErrorCodeV1(error) }, 'Could not process hosted preset Run',
    ));

    type Candidate = Awaited<ReturnType<typeof readHostedPresetAutomationRunJobsInTx>>['jobs'][number];
    const jobs = new Map<string, { controller: AbortController; completion: Promise<void> }>();
    /** Starts and Stops that are going on, by enrolled Machine. */
    const powering = new Map<string, Promise<void>>();
    type PresetCapacityCheck = {
        since: number;
        askAgainAt?: number;
        missing: Map<string, Pick<StoredManagedMachine, 'admittedActionRequestId' | 'intentRevision'>>;
    };
    const presetCapacityChecks = new Map<string, PresetCapacityCheck>();

    function considerLifecycleAt(nextAt: number | undefined): void {
        if (nextAt !== undefined && (lifecycleNextAt === undefined || nextAt < lifecycleNextAt)) lifecycleNextAt = nextAt;
    }

    function wakeForFreedSlot(): void {
        if (retryPending || jobs.size > 0) wake();
    }

    /** A successful creation, wake for work, or released computer can advance the Home creation queue by one. */
    async function fillPool(input: Readonly<{
        homeId: string; poolId?: string | null; presetId: string | null; requesterAccountId: string;
    }>, signal: AbortSignal): Promise<void> {
        const { homeId, poolId, presetId, requesterAccountId } = input;
        if (signal.aborted || !poolId || !presetId) return;
        const requestId = randomUUID();
        try {
            await admitManagedAcquire({
                requesterAccountId, custodianAccountId: requesterAccountId,
                input: { requestId, continuationPresent: false, input: { selection: { kind: 'preset', homeId, id: presetId, poolId } } },
                requestEnvelopeDigest: computeHostedPresetAcquireRequestEnvelopeDigest({ homeId, requesterAccountId, requestId, presetId }),
                homeCreation: { required: true, keepReady: true },
            });
        } catch (error) {
            if (error instanceof ManagedMachineError && (error.code === POOL_KEEP_READY_MET || error.code === 'preset_limit_reached'
                || error.code === 'preset_not_found' || error.code === 'controller_unavailable')) return;
            onError(error);
        }
    }

    async function fillPoolAfter(row: StoredManagedMachine, signal: AbortSignal): Promise<void> {
        if (!row.machinePoolId || readManagedAdmissionState(row.admittedInput).homeFunding) return;
        await fillPool({ homeId: row.homeId, poolId: row.machinePoolId, presetId: row.presetId,
            requesterAccountId: row.custodianAccountId }, signal);
    }

    async function refillReleasedPool(row: StoredManagedMachine): Promise<void> {
        if (!row.machinePoolId || !row.enrolledMachineId) return;
        const { homeCreation } = readManagedAdmissionState(row.admittedInput);
        if (!homeCreation?.errorCode) await fillPoolAfter(row, controller.signal);
    }

    function changePower(enrolledMachineId: string, change: () => Promise<void>): Promise<void> {
        const going = powering.get(enrolledMachineId);
        if (going) return going;
        const changing = change().then(() => true, (error: unknown) => { onError(error); return settleIfGone(error); }).then(changed => {
            powering.delete(enrolledMachineId);
            // What comes next for this computer is decided from its new state.
            if (changed) wake({ kind: 'machine', machineId: enrolledMachineId });
            else { considerLifecycleAt(Date.now() + recoveryDelayMs); scheduleRecovery(); }
        });
        powering.set(enrolledMachineId, changing);
        return changing;
    }

    /** Record the provider's confirmed absence and wake the Run that waited for the computer. */
    async function settleIfGone(error: unknown, signal = controller.signal): Promise<boolean> {
        if (!(error instanceof HostedMachineGoneError) || signal.aborted) return false;
        try {
            const { settled, waitingRunId, releasedPoolMachine } = await settleGoneHostedMachine(error.managedId, { signal, fetch: options.fetch ?? fetch,
                destroyHostedMachine: options.destroyHostedMachine, now: clockNow });
            if (waitingRunId) wake({ kind: 'run', runId: waitingRunId });
            if (settled) wakeForFreedSlot();
            if (releasedPoolMachine) await refillReleasedPool(releasedPoolMachine);
            return settled;
        } catch (settlementError) {
            onError(settlementError);
            return false;
        }
    }

    async function releaseGonePresetSlot(job: HostedPresetControllerJobCapability, signal: AbortSignal): Promise<boolean> {
        const now = Date.now();
        const key = job.presetId;
        const previous = presetCapacityChecks.get(key);
        if (signal.aborted || previous && (previous.askAgainAt === undefined || previous.askAgainAt > now)) return false;
        const check: PresetCapacityCheck = { since: previous?.since ?? now, missing: new Map() };
        presetCapacityChecks.set(key, check);
        const eligible = {
            ...machinePresetOccupiedSlotsWhere(job),
            custodianAccountId: job.requesterAccountId, allocation: 'bound', creationState: 'active',
            controllerMachineId: null, controllerInstallationId: null, enrolledMachineId: { not: null },
            desired: { notIn: ['delete', 'rebuild'] },
        } satisfies Prisma.ManagedMachineWhereInput;
        const changingPower = (row: Pick<StoredManagedMachine, 'admittedInput' | 'enrolledMachineId'>) =>
            (row.enrolledMachineId !== null && powering.has(row.enrolledMachineId)) || readManagedAdmissionState(row.admittedInput).submittedEffect;
        try {
            const rows = await db.managedMachine.findMany({
                where: eligible,
                select: { id: true, homeId: true, custodianAccountId: true, admittedActionRequestId: true,
                    admittedInput: true, launch: true, presetId: true, bootstrapCredentialRef: true, createdAt: true,
                    intentRevision: true, enrolledMachineId: true },
            });
            for (const row of rows) {
                if (signal.aborted) break;
                if (changingPower(row)) continue;
                try {
                    await runHostedLifecycleNativeEffect({ row, effect: 'inspect', signal, fetch: options.fetch ?? fetch });
                } catch (error) {
                    if (!(error instanceof HostedMachineGoneError) || signal.aborted) continue;
                    const first = previous?.missing.get(row.id);
                    // Confirm on a later pass so one temporary provider miss cannot retire the computer.
                    if (first?.intentRevision !== row.intentRevision || first.admittedActionRequestId !== row.admittedActionRequestId) {
                        check.missing.set(row.id, { intentRevision: row.intentRevision, admittedActionRequestId: row.admittedActionRequestId });
                        continue;
                    }
                    // The provider call can overlap a power change or a new intent.
                    const current = await db.managedMachine.findFirst({
                        where: { ...eligible, id: row.id, intentRevision: row.intentRevision, admittedActionRequestId: row.admittedActionRequestId },
                        select: { admittedInput: true, enrolledMachineId: true },
                    });
                    if (current && !changingPower(current) && await settleIfGone(error, signal)) {
                        presetCapacityChecks.delete(key);
                        return true;
                    }
                }
            }
            return false;
        } finally {
            if (signal.aborted) presetCapacityChecks.delete(key);
            else check.askAgainAt = nextProviderRefusalTryAt(check.missing.size ? now : check.since, now, recoveryDelayMs);
        }
    }

    function scheduleRecovery(): void {
        const needsRemoteWakeFallback = !redisAvailable
            && (options.serverRole === 'worker' || options.redisEnabled === true);
        const needsRecovery = (options.serverRole === 'worker' || options.serverRole === 'all') && !controller.signal.aborted
            && (needsRemoteWakeFallback || retryPending || lifecycleNextAt !== undefined || Number.isFinite(inventoryNextAt));
        clearTimeout(deadline);
        deadline = undefined;
        if (needsRecovery) {
            const delay = Math.max(0, Math.min(
                needsRemoteWakeFallback || retryPending ? recoveryDelayMs : Number.POSITIVE_INFINITY,
                lifecycleNextAt === undefined ? Number.POSITIVE_INFINITY : lifecycleNextAt - Date.now(),
                inventoryNextAt - Date.now(),
            ));
            const maxTimerDelayMs = 2_147_483_647;
            deadline = setTimeout(() => {
                deadline = undefined;
                if (delay > maxTimerDelayMs) {
                    scheduleRecovery();
                    return;
                }
                const fireJobScan = needsRemoteWakeFallback || retryPending;
                const fireLifecycle = needsRemoteWakeFallback
                    || fullLifecyclePending
                    || (lifecycleNextAt !== undefined && lifecycleNextAt <= Date.now());
                if (!fireJobScan && !fireLifecycle && inventoryNextAt > Date.now()) {
                    scheduleRecovery();
                    return;
                }
                retryPending = false;
                if (fireLifecycle) fullLifecyclePending = true;
                if (fireJobScan) wake();
                else if (fireLifecycle) wake({ kind: 'lifecycle' });
                else wake({ kind: 'inventory' });
            }, Math.min(delay, maxTimerDelayMs));
            deadline.unref();
        }
    }

    /**
     * The computer this start is still waiting for, if the Home never heard from it. Once Happier is on it, it only gets the time
     * after which any computer counts as offline: the start that keeps failing knows the cause, and the sweep would only know that it is silent.
     * One its provider can't turn off keeps its start: ended here, it would stay on while the next Run makes another one.
     * One that reported before is this start's to end only after that same time without a word, and once its Happier was asked to start.
     */
    async function readNeverConnected(managedId: string, requestId: string): Promise<Readonly<{ row: StoredManagedMachine; overdue: boolean; reported: boolean }> | null> {
        const row = await db.managedMachine.findFirst({ where: { id: managedId, admittedActionRequestId: requestId, allocation: 'bound', archivedAt: null,
            OR: [{ enrolledMachineId: null }, { enrolledMachine: { is: { active: false } } }] },
            include: { enrolledMachine: { select: { lastActiveAt: true, active: true, daemonStateVersion: true } } } }).catch((error: unknown) => { onError(error); return null; });
        // Credits end by their own rules.
        if (!row || (row.enrolledMachineId && (isFundedHostedMachine(row) || !await canStopHostedMachine(row)))) return null;
        // One that is still off has not been started yet, so its time has not begun.
        const reported = row.enrolledMachine !== null && !isNeverReportedMachine(row.enrolledMachine);
        const overdue = !(row.enrolledMachineId && isManagedMachineObservedAsleep(row)) && isSilentTooLong(row) && !(reported && isHappierYetToStart(row));
        return overdue || !reported ? { row, overdue, reported } : null;
    }

    /** Why a start whose time is over failed. The provider did start a computer that reported before: its Happier is what doesn't answer. */
    function readOverdueCode({ reported }: Readonly<{ reported: boolean }>, error: unknown): string {
        return reported ? 'daemon_not_running' : readActionErrorCodeV1(error) ?? 'provider_unavailable';
    }

    /** Before a silent computer that is on is given up, the sweep asks its Happier to start, and that has to end. */
    function isHappierYetToStart(row: StoredManagedMachine & Readonly<{ enrolledMachine: Readonly<{ lastActiveAt: Date }> | null }>): boolean {
        return row.desired === 'start' && !isManagedMachineObservedAsleep(row) && (guestUpdates.asked.get(row.id) !== silenceOf(row) || powering.has(row.enrolledMachineId!));
    }

    function isSilentTooLong(row: StoredManagedMachine & Readonly<{ enrolledMachine: Readonly<{ lastActiveAt: Date }> | null }>): boolean {
        const kept = projectManagedEffectiveRetention(row);
        const retention = row.enrolledMachineId ? { kind: 'unused', afterMs: 0, effect: 'stop' } as const
            // Keeping it until deleted is a promise about a computer someone uses. Nobody ever got this one.
            : kept.kind === 'until-delete' ? { kind: 'unused', afterMs: DEFAULT_MACHINE_UNUSED_RETENTION_MS_V1, effect: 'delete' } as const : kept;
        return decideHostedMachineLifecycle({ now: Date.now(), startedAt: Math.max(row.createdAt.getTime(), observedRunningAt(row)),
            hearingSince, active: false, lastActiveAt: row.enrolledMachine?.lastActiveAt.getTime() ?? null, activity: null, retention,
            presenceTimeoutMs: resolvePresenceTimeoutConfig().machineTimeoutMs }).kind !== 'retain';
    }

    /**
     * The Preset's own computer comes before another one, also while nothing is heard from it. A short silence is waited
     * for: it may be working for somebody. After the time that makes any computer offline it is turned off, and this Run
     * takes it once it is.
     */
    async function waitsForSilentComputer(input: Parameters<typeof findSilentHostedPresetMachineInTx>[1]): Promise<boolean> {
        const silent = await inReadSnapshot(tx => findSilentHostedPresetMachineInTx(tx, input));
        if (!silent || !await canStopHostedMachine(silent)) return false;
        // One that is still off has no Happier to ask.
        if (isHappierYetToStart(silent)) {
            wake({ kind: 'machine', machineId: silent.enrolledMachineId! });
            return true;
        }
        const ended = await inTx(async tx => {
            const row = await findSilentHostedPresetMachineInTx(tx, { ...input, managedId: silent.id });
            return row !== null && isSilentTooLong(row) && await withdrawHostedStartInTx(tx, row, 'daemon_not_running');
        });
        if (ended) wake({ kind: 'machine', machineId: silent.enrolledMachineId! });
        return true;
    }

    /** Settles a start that failed. The computer nobody heard from has nothing left to wait for, so the sweep turns it off. */
    async function settleFailedStart(unheard: StoredManagedMachine | undefined, errorCode: string, settleInTx: (tx: Tx) => Promise<boolean>): Promise<boolean> {
        const machineId = unheard?.enrolledMachineId;
        const settled = await inTx(async tx => {
            if (!await settleInTx(tx)) return false;
            // Somebody's own Stop needs no reason. A computer changed meanwhile is looked at again: nobody else would turn it off.
            if (machineId && unheard.desired === 'start' && !readManagedAdmissionState(unheard.admittedInput).workflowRunId
                && !await withdrawHostedStartInTx(tx, unheard, errorCode)) throw new ManagedMachineError('intent_changed');
            return true;
        });
        if (settled && machineId) wake({ kind: 'machine', machineId });
        return settled;
    }

    async function settleUnassignedRunRefusal(input: Readonly<{
        runId: string;
        requesterAccountId: string;
    }>, errorCode: string): Promise<void> {
        try {
            await inTx(tx => failAutomationRunWithoutContentInTx({
                tx,
                runId: input.runId,
                accountId: input.requesterAccountId,
                previousState: 'queued',
                errorCode,
                settleWorkflowCustody: true,
                where: { claimedByMachineId: null, assignments: { none: {} } },
                now: clockNow(),
                tellPerson: true,
            }));
        } catch (settlementError) {
            onError(settlementError);
        }
    }

    async function tryEmitReadyPlacementAndBind(input: Readonly<{
        homeId: string;
        managedId: string;
        runId: string;
        requesterAccountId: string;
        presetId: string;
        job?: HostedPresetControllerJobCapability;
        readyPlacement?: NonNullable<Awaited<ReturnType<typeof readHostedPresetReadyPlacementInTx>>>;
        signal?: AbortSignal;
    }>): Promise<'bound' | 'not_bound'> {
        const signal = input.signal ?? controller.signal;
        if (signal.aborted) return 'not_bound';
        const ready = input.readyPlacement ?? await inReadSnapshot(tx => readHostedPresetReadyPlacementInTx(tx, {
            homeId: input.homeId,
            managedId: input.managedId,
            runId: input.runId,
        }));
        if (!ready || signal.aborted) return 'not_bound';
        const { bootstrapLoginRetirement, ...placement } = ready;
        if (bootstrapLoginRetirement) {
            await retireHostedBootstrapLogin({ row: bootstrapLoginRetirement, retryFailed: false,
                signal, fetch: options.fetch ?? fetch }).catch(onError);
            if (signal.aborted) return 'not_bound';
        }
        let hostedRunGrant: HostedReadyRunGrant | void;
        try {
            // Forward any typed refusal from the ready-placement consumer unchanged without fallback.
            hostedRunGrant = await onReadyPlacement(placement);
        } catch (error) {
            if (signal.aborted) return 'not_bound';
            const errorCode = error instanceof HostedTermsOptInRequiredError ? 'terms_acceptance_required'
                : readActionErrorCodeV1(error);
            if (errorCode) await settleUnassignedRunRefusal(input, errorCode);
            throw error;
        }
        if (signal.aborted) return 'not_bound';
        const job = input.job ?? await inReadSnapshot(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
            homeId: input.homeId,
            requesterAccountId: input.requesterAccountId,
            requestId: input.runId,
            presetId: input.presetId,
        }));
        try {
            return await inTx(async tx => {
                if (signal.aborted) return 'not_bound' as const;
                const binding = await bindHostedPresetSandboxToAutomationRunInTx(tx, {
                    job,
                    managedId: placement.managedId,
                    enrolledMachineId: placement.machineId,
                    expectedInstallationId: placement.installationId,
                    ...(hostedRunGrant ? { hostedRunGrant } : {}),
                });
                return binding.bound ? 'bound' as const : 'not_bound' as const;
            });
        } catch (error) {
            if (signal.aborted) return 'not_bound';
            if (error instanceof ManagedMachineError
                && (error.code === 'no_trusted_machine_online' || error.code === 'automation_rearm_required')) {
                await settleUnassignedRunRefusal(input, error.code);
            }
            throw error;
        }
    }

    async function wakeStoppedHostedMachine(input: Readonly<{
        homeId: string;
        managedId: string;
        enrolledMachineId: string;
        signal?: AbortSignal;
    }>): Promise<void> {
        const signal = input.signal ?? controller.signal;
        if (options.wakeStoppedMachine) {
            await options.wakeStoppedMachine({ ...input, signal });
            return;
        }
        const rows = await readHostedLifecyclePage(input.homeId, undefined, [input.enrolledMachineId]);
        const row = rows.find(candidate => candidate.id === input.managedId);
        if (!row) throw new ManagedMachineError('provider_unavailable');
        await runHostedLifecycleNativeEffect({
            row,
            effect: 'start',
            signal,
            fetch: options.fetch ?? fetch,
        });
    }

    async function startSleeping(waiting: Awaited<ReturnType<typeof readHomeStartWakeTargetsInTx>>,
        sweepMachines: (machineIds: readonly string[]) => Promise<void>): Promise<void> {
        if (waiting.length === 0) return;
        const erasing = await readErasingAccounts(db, waiting.map(({ row }) => row.custodianAccountId));
        await Promise.all(waiting.map(async ({ row, targets }) => {
            // A Run that is already starting this computer brings it up for the other work too.
            if (controller.signal.aborted || erasing.has(row.custodianAccountId) || jobs.has(row.admittedActionRequestId)) return;
            const funded = isFundedHostedMachine(row);
            const start = async () => {
                const admission = await inTx(tx => admitHostedWakeStartInTx(tx, row));
                if (admission?.kind !== 'start') return;
                const started = admission.row;
                if (!funded) {
                    await startOwnerKeyHostedMachine(started, { signal: controller.signal, fetch: options.fetch ?? fetch, now: clockNow, onError,
                        wakeStoppedMachine: options.wakeStoppedMachine, stopHostedMachine: options.stopHostedMachine }, targets);
                } else {
                    // The sweep owns funded Starts, with their hold on the person's credits.
                    let refused = false;
                    try {
                        await sweepMachines([started.enrolledMachineId!]);
                        const swept = await db.managedMachine.findUnique({ where: { id: started.id },
                            select: { observation: true, admittedInput: true, intentRevision: true } });
                        if (controller.signal.aborted) return;
                        if ((swept?.observation as { power?: unknown } | null)?.power !== 'running') {
                            const error = new ManagedMachineError('provider_unavailable');
                            // The sweep may already have put this Start back itself.
                            const withdrawn = readManagedAdmissionState(swept?.admittedInput).refusedStart?.intentRevision;
                            refused = withdrawn === started.intentRevision + 1 && withdrawn === swept?.intentRevision
                                || await withdrawHostedStart(started, error);
                            throw error;
                        }
                    } catch (error) {
                        onError(error);
                        if (controller.signal.aborted) return;
                        changedMachineIds.add(started.enrolledMachineId!);
                        dirty = true;
                        await markHostedStartWorkFailed(started, targets, refused);
                        await settleIfGone(error);
                        return;
                    }
                }
                if (targets.length > 0) await fillPoolAfter(started, controller.signal);
            };
            if (funded) await start();
            else changePower(row.enrolledMachineId!, start);
        }));
    }

    async function stopWokenHostedMachineBestEffort(input: Readonly<{
        homeId: string;
        managedId: string;
        enrolledMachineId: string;
    }>): Promise<boolean> {
        const { signal } = controller;
        if (signal.aborted) return false;
        try {
            if (options.stopHostedMachine) {
                await options.stopHostedMachine({ ...input, signal });
                return !signal.aborted;
            }
            const rows = await readHostedLifecyclePage(input.homeId, undefined, [input.enrolledMachineId]);
            const stopRow = rows.find(candidateRow => candidateRow.id === input.managedId);
            if (!stopRow || signal.aborted) return false;
            const result = await runHostedLifecycleNativeEffect({
                row: stopRow,
                effect: 'stop',
                signal,
                fetch: options.fetch ?? fetch,
            });
            return result === 'stopped' && !signal.aborted;
        } catch (error) {
            onError(error);
            return false;
        }
    }

    type MakeHostedComputerInput = Parameters<typeof makeHostedComputerOnce>[0];
    /** Only a provider that certainly made nothing hands over to the next one in the operator's order. */
    async function withHomeProviderFallback(input: Readonly<{
        managedId: string; signal: AbortSignal; assertCurrentInTx(tx: Tx): Promise<void>;
    }>, make: (next?: StoredManagedMachine) => Promise<void>): Promise<void> {
        let candidate: StoredManagedMachine | undefined;
        for (;;) {
            try {
                await make(candidate);
                return;
            } catch (error) {
                if (!(error instanceof ManagedMachineNativeRefusal) || input.signal.aborted) throw error;
                const home = await loadHomeCompute(undefined, true);
                const next = await inTx(async tx => {
                    await input.assertCurrentInTx(tx);
                    return await moveToNextHomeProviderInTx(tx, home, { managedMachineId: input.managedId, refusal: error.code, now: clockNow() });
                }, sandboxReserveTx);
                if (!next) throw error;
                onError(error);
                // The operator sees what each provider said; for the person there is none left.
                if ('refusal' in next) throw new ManagedMachineNativeRefusal(next.refusal);
                candidate = next;
            }
        }
    }

    async function makeHostedComputer(input: MakeHostedComputerInput): Promise<void> {
        await withHomeProviderFallback({ ...input, managedId: input.managed.id }, next =>
            makeHostedComputerOnce(next ? { ...input, managed: projectManagedMachine(next), presetContent: readManagedOpaquePresetContent(next) } : input));
    }

    /** Makes and signs in one computer. Whoever asked says whether that is still wanted before each lasting step. */
    async function makeHostedComputerOnce(input: Readonly<{
        job: HostedPresetControllerJobCapability;
        managed: ManagedMachineV1;
        machinePoolId?: string | null;
        presetContent?: Parameters<HostedPresetSandboxProvisioner>[0]['presetContent'];
        /** The computer signed in before, but its Happier never reported. */
        resume: boolean;
        assertCurrentInTx(tx: Tx): Promise<void>;
        signal: AbortSignal;
    }>): Promise<void> {
        const { job, managed, machinePoolId, presetContent, resume, assertCurrentInTx, signal } = input;
        const { homeId } = job;
        const reservedLease = resume ? null : await readPendingHostedSandboxReservation(managed.id, clockNow);
        if (!managed.enrolledMachineId) {
            await inReadSnapshot(tx => assertHostedPlainGuestAccessInTx(tx, { job, managedId: managed.id }));
        }
        const { nativeExecutor, service, close, ...provisioned } = await provisionSandbox({ job, managed, machinePoolId, ...(presetContent ? { presetContent } : {}), signal });
        try {
            if (signal.aborted) return;
            const enrollment = await inTx(async tx => {
                await assertCurrentInTx(tx);
                const enrolled = await enrollHostedPresetSandboxInTx(tx, {
                    job, managedId: managed.id, ...provisioned,
                });
                if (reservedLease) {
                    const currentLease = await tx.hostedSandboxLease.findUnique({ where: { id: reservedLease.id } });
                    if (!currentLease) throw new SandboxCreditError('lease_unavailable');
                    const providerResourceId = currentLease.providerResourceId
                        ?? extractHostedSandboxProviderResourceId(provisioned.nativeResource, managed.id);
                    await beginHostedSandboxLeaseInTx(tx, {
                        leaseId: reservedLease.id,
                        fenceToken: reservedLease.fenceToken,
                        providerResourceId,
                        resource: provisioned.nativeResource,
                        startedAt: clockNow(),
                    });
                    const enrolledRow = await tx.managedMachine.findUnique({ where: { id: managed.id } });
                    if (enrolledRow && enrolledRow.archivedAt === null) {
                        await updateManagedHostedLifecycleInTx(tx, enrolledRow, {
                            state: 'running',
                            deleteAt: null,
                        }, { hostedStartSettled: true });
                    }
                }
                return enrolled;
            });
            if (enrollment.nativeRegistration && enrollment.nativeRegistrationIntentRevision !== undefined) {
                if (!nativeExecutor) throw new ManagedMachineError('provider_unavailable');
                const descriptor = await readHostedHomeConnectionDescriptor(process.env);
                if (descriptor.homeServerIdentityId !== homeId) throw new ManagedMachineError('admission_unavailable');
                await runHostedGuestBootstrap({
                    executor: nativeExecutor, service, homeTargetInput: { kind: 'descriptor', descriptor, authority: 'trusted_enrollment' },
                    managedEnrollment: { homeId, managedId: enrollment.managedId, requestId: job.requestId,
                        expectedIntentRevision: enrollment.nativeRegistrationIntentRevision },
                    registration: enrollment.nativeRegistration, signal,
                    assertCurrent: () => inReadSnapshot(assertCurrentInTx),
                });
            }
        } finally { await close?.(); }
    }

    async function startClaimedMachine(input: Parameters<typeof wakeStoppedHostedMachine>[0]): Promise<void> {
        await wakeStoppedHostedMachine(input);
        await inTx(tx => commitRestoredHostedMachineInTx(tx, { managedId: input.managedId, startedAt: clockNow() }));
    }

    async function processJob(homeId: string, candidate: Candidate, signal: AbortSignal): Promise<void> {
        let managedId: string | undefined;
        let ownsWorkflowComputer = false;
        /** The retries of a waiting Run write only when what it waits for changed. */
        const setWait = async (errorCode: typeof WORKFLOW_RUN_PRESET_LIMIT_WAIT_V1 | null): Promise<void> => {
            if (candidate.errorCode === errorCode) return;
            if (await inTx(tx => setQueuedWorkflowRunWaitInTx(tx, { accountId: candidate.requesterAccountId,
                runId: candidate.runId, revision: candidate.revision, errorCode }))) candidate = { ...candidate, revision: candidate.revision + 1, errorCode };
        };
        try {
            const { job, reusableCandidate, claimed } = await inTx(async tx => {
                const issuedJob = await issueHostedPresetControllerJobCapabilityInTx(tx, {
                    homeId, requesterAccountId: candidate.requesterAccountId,
                    requestId: candidate.runId, presetId: candidate.presetId, poolId: candidate.poolId, workflowRun: true,
                });
                const reusable = issuedJob.workflowComputer || issuedJob.hostedEscrowArmingGrantId || issuedJob.privateProvision || issuedJob.scheduledBrokerRental ? null
                    : await findReusableHostedPresetMachineCandidateInTx(tx, {
                        homeId,
                        requesterAccountId: candidate.requesterAccountId,
                        presetId: candidate.presetId,
                        poolId: candidate.poolId,
                        runId: candidate.runId,
                    });
                // Once claimed, the computer belongs to this Run: admission below replays onto it.
                const claim = reusable && reusable.fundingSource !== 'home_provider'
                    ? await findAndClaimStoppedHostedPresetMachineInTx(tx, {
                        homeId, requesterAccountId: candidate.requesterAccountId, presetId: candidate.presetId,
                        poolId: candidate.poolId, runId: candidate.runId, selection: reusable.selection,
                    }) : null;
                return { job: issuedJob, reusableCandidate: reusable, claimed: claim };
            });
            ownsWorkflowComputer = job.workflowComputer !== undefined;
            // One that is still shutting down goes off first: started now, it would go off under this Run.
            if (claimed) await powering.get(claimed.enrolledMachineId);
            if (signal.aborted) return;
            if (!reusableCandidate && !job.workflowComputer && !job.hostedEscrowArmingGrantId && !job.privateProvision && !job.scheduledBrokerRental && await waitsForSilentComputer({
                homeId, requesterAccountId: candidate.requesterAccountId, presetId: candidate.presetId, poolId: candidate.poolId, runId: candidate.runId })) {
                retryPending = true;
                scheduleRecovery();
                return;
            }
            if (reusableCandidate) {
                if (reusableCandidate.fundingSource === 'home_provider') {
                    // A held wake on a computer that is to be off belongs to the sweep until it can confirm Stop.
                    const reuse = await inTx(async tx => {
                        const held = await reopenHomeComputerInTx(tx, { accountId: job.requesterAccountId,
                            managedMachineId: reusableCandidate.managedId, now: clockNow() }).catch(async (error: unknown) => {
                            if (error instanceof SandboxCreditError) {
                                const lease = await tx.hostedSandboxLease.findUnique({
                                    where: { managedMachineId: reusableCandidate.managedId }, select: { status: true },
                                });
                                if (lease?.status === 'reserved') return null;
                            }
                            throw error;
                        });
                        if (!held) return null;
                        const claim = await findAndClaimStoppedHostedPresetMachineInTx(tx, {
                            homeId,
                            requesterAccountId: candidate.requesterAccountId,
                            presetId: candidate.presetId,
                            poolId: candidate.poolId,
                            runId: candidate.runId,
                            managedId: reusableCandidate.managedId,
                            fundedLease: { leaseId: held.id, fenceToken: held.fenceToken },
                        });
                        if (!claim) await settleHostedSandboxLeaseInTx(tx, {
                            leaseId: held.id, fenceToken: held.fenceToken, endedAt: clockNow(), status: 'failed',
                        });
                        return { lease: held, reused: claim };
                    }, sandboxReserveTx).catch((error: unknown) => {
                        reportRefusedComputeSpendingLimit(homeId, error);
                        throw error;
                    });
                    if (!reuse) {
                        if (providerRefusals.has(reusableCandidate.managedId)) throw new ManagedMachineNativeRefusal('provider_unavailable');
                        retryPending = true;
                        scheduleRecovery();
                        return;
                    }
                    const { lease, reused } = reuse;
                    if (reused) {
                        managedId = reused.managedId;
                        // A storage renewal that is going on turns the computer off first.
                        await powering.get(reused.enrolledMachineId);
                        try {
                            await wakeStoppedHostedMachine({
                                homeId,
                                managedId: reused.managedId,
                                enrolledMachineId: reused.enrolledMachineId,
                                signal,
                            });
                            // Attempt billing even if the signal aborted mid-wake. If the lease has expired,
                            // the failed-start path asks the provider to stop the computer before releasing the hold.
                            const startedAt = clockNow();
                            await inTx(async tx => {
                                const currentLease = await tx.hostedSandboxLease.findUnique({ where: { id: lease.id } });
                                if (!currentLease || currentLease.status !== 'reserved' || currentLease.fenceToken !== lease.fenceToken) {
                                    throw new SandboxCreditError('lease_unavailable');
                                }
                                await beginHostedSandboxLeaseInTx(tx, {
                                    leaseId: lease.id,
                                    fenceToken: lease.fenceToken,
                                    providerResourceId: currentLease.providerResourceId ?? reused.managedId,
                                    resource: currentLease.resource ?? { sandboxId: reused.managedId },
                                    startedAt,
                                });
                                await commitRestoredHostedMachineInTx(tx, { managedId: reused.managedId, startedAt });
                            });
                        } catch (wakeError) {
                            const stopped = wakeError instanceof ManagedMachineNativeRefusal || await stopWokenHostedMachineBestEffort({
                                homeId,
                                managedId: reused.managedId,
                                enrolledMachineId: reused.enrolledMachineId,
                            });
                            await inTx(async tx => {
                                if (stopped) {
                                    const currentLease = await tx.hostedSandboxLease.findUnique({ where: { id: lease.id } });
                                    if (currentLease && currentLease.status === 'reserved' && currentLease.fenceToken === lease.fenceToken) {
                                        await settleHostedSandboxLeaseInTx(tx, {
                                            leaseId: lease.id, fenceToken: lease.fenceToken, endedAt: clockNow(), status: 'failed',
                                        });
                                    }
                                }
                                // Keep replay and settlement on the existing Stop path when the wake outcome is unknown.
                                await tx.managedMachine.updateMany({
                                    where: { id: reused.managedId, admittedActionRequestId: candidate.runId, archivedAt: null, desired: { not: 'delete' } },
                                    data: {
                                        desired: 'stop',
                                        desiredWhen: 'now',
                                        admittedActionRequestId: reused.previousAdmittedActionRequestId,
                                        intentRevision: { increment: 1 },
                                    },
                                });
                            }).then(() => {
                                if (!stopped) wake({ kind: 'machine', machineId: reused.enrolledMachineId });
                            }).catch(onError);
                            throw wakeError;
                        }
                        await fillPool(job, signal);
                        if (signal.aborted) return;
                        if (await tryEmitReadyPlacementAndBind({
                            homeId,
                            managedId: reused.managedId,
                            runId: candidate.runId,
                            requesterAccountId: candidate.requesterAccountId,
                            presetId: candidate.presetId,
                            job,
                            signal,
                        }) === 'bound') {
                            wake();
                        }
                        return;
                    }
                }
            }
            if (job.scheduledBrokerRental) {
                managedId = await provisionScheduledBrokerRental(job, signal, async brokerRentalManagedId => {
                    managedId = brokerRentalManagedId;
                    await setWait(null);
                }, onError);
                if (await tryEmitReadyPlacementAndBind({ homeId, managedId, runId: candidate.runId,
                    requesterAccountId: candidate.requesterAccountId, presetId: candidate.presetId, job, signal }) === 'bound') {
                    wake();
                }
                return;
            }
            const admitted = await admitHostedPresetSandbox({ job }).catch(async (error: unknown) => {
                if (!signal.aborted && error instanceof ManagedMachineError && error.code === WORKFLOW_RUN_PRESET_LIMIT_WAIT_V1
                    && await releaseGonePresetSlot(job, signal).catch(probeError => { onError(probeError); return false; }) && !signal.aborted) {
                    return await admitHostedPresetSandbox({ job });
                }
                throw error;
            });
            managedId = admitted.machine.id;
            if (ownsWorkflowComputer && admitted.machine.allocation === 'confirmed-absent') {
                throw new ManagedMachineNativeRefusal('resource_absent');
            }
            await setWait(null);
            if (signal.aborted) return;
            if (job.privateProvision) {
                const { arm, scheduledFor } = job.privateProvision;
                const binding = { homeId, managedId, runId: candidate.runId,
                    requesterAccountId: candidate.requesterAccountId, presetId: candidate.presetId, job, signal };
                let lease = await db.hostedSandboxLease.findUnique({ where: { managedMachineId: managedId } });
                if (!lease) {
                    if (admitted.machine.allocation !== 'unsubmitted') throw new SandboxCreditError('lease_unavailable');
                    const { funding: { size, teamId }, maxLeaseSeconds: maxSeconds } = arm;
                    const { managedId: managedMachineId } = binding;
                    const home = await loadHomeCompute();
                    lease = await inTx(async tx => {
                        const start = await requireHomeComputerStartInTx(tx, home, {
                            accountId: job.requesterAccountId, size, teamId, maxSeconds, now: clockNow(), mode: 'privateBroker',
                        });
                        return await reserveHomeComputerInTx(tx, managedMachineId, start);
                    }, sandboxReserveTx).catch((error: unknown) => {
                        reportRefusedComputeSpendingLimit(homeId, error);
                        throw error;
                    });
                }
                // Until creation begins the hold and records the hosted lifecycle, this Run owns its creation, retries and a
                // replay's wake. Afterwards the funded lifecycle sweep owns Start, Stop and the hold, and the Run only binds.
                if (admitted.machine.hostedLifecycle === undefined) {
                    if (!isHostedSandboxLeaseUsable(lease, clockNow().getTime())) throw new SandboxCreditError('lease_unavailable');
                    if (admitted.replayed && admitted.machine.enrolledMachineId && admitted.machine.desired === 'start'
                        && isManagedMachineObservedAsleep({ observation: admitted.machine.observation ?? null })) {
                        await wakeStoppedHostedMachine({ homeId, managedId, enrolledMachineId: admitted.machine.enrolledMachineId, signal });
                    }
                    if (lease.status === 'reserved') {
                        if (admitted.machine.allocation === 'unsubmitted' && !(await submitManagedAcquire({ homeId, managedId,
                            requestId: candidate.runId, expectedIntentRevision: admitted.machine.intentRevision }, { arm, scheduledFor })).submitted) {
                            throw new ManagedMachineError('intent_changed');
                        }
                        await provisionPrivateHostedPreset(job, lease, clockNow, signal);
                    }
                }
                if (await tryEmitReadyPlacementAndBind(binding) === 'bound') wake();
                return;
            }
            // The Run that claimed a stopped computer starts it, and hands over the sign-in below if that never happened.
            if (admitted.replayed && admitted.machine.enrolledMachineId && admitted.machine.desired === 'start'
                && isManagedMachineObservedAsleep({ observation: admitted.machine.observation ?? null })) {
                if (await tryEmitReadyPlacementAndBind({
                    homeId,
                    managedId: admitted.machine.id,
                    runId: candidate.runId,
                    requesterAccountId: candidate.requesterAccountId,
                    presetId: candidate.presetId,
                    job,
                    signal,
                }) === 'bound') {
                    // It is on, but this Home stopped before it could record the start.
                    if (await db.hostedSandboxLease.count({ where: { managedMachineId: admitted.machine.id } }) === 0) {
                        await inTx(tx => commitRestoredHostedMachineInTx(tx, { managedId: admitted.machine.id, startedAt: clockNow() }));
                    }
                    wake();
                    return;
                }
                if (signal.aborted) return;
                const existingLease = await db.hostedSandboxLease.findUnique({
                    where: { managedMachineId: admitted.machine.id },
                    select: { status: true, expiresAt: true },
                });
                if (existingLease && !isHostedSandboxLeaseUsable(existingLease, clockNow().getTime())) {
                    throw new SandboxCreditError('lease_unavailable');
                }
                // This Run's claim held hours already; they start to count with the computer.
                if (existingLease?.status === 'reserved') {
                    await startFundedHostedMachine(await db.managedMachine.findUniqueOrThrow({ where: { id: admitted.machine.id } }),
                        { signal, fetch: options.fetch ?? fetch, now: clockNow, onError, powering });
                } else await startClaimedMachine({ homeId, managedId: admitted.machine.id, enrolledMachineId: admitted.machine.enrolledMachineId, signal }).catch(async (error: unknown) => {
                    if (error instanceof ManagedMachineNativeRefusal) await withdrawHostedStart(admitted.machine, error);
                    throw error;
                });
                await fillPool(job, signal);
            }
            // A crash can separate enrollment from the guest's sign-in. A plain guest whose daemon already reported once keeps
            // its sign-in, so only the ordinary wake below applies to it.
            const enrolledMachineId = admitted.machine.enrolledMachineId;
            const mayResumeNativeEnrollment = enrolledMachineId && admitted.machine.desired === 'start'
                && (isHostedBootstrapLoginRetirement(admitted.machine.machineSetup)
                    ? await db.machine.count({ where: { id: enrolledMachineId, ...NEVER_REPORTED_MACHINE } }) === 1
                    : job.hostedEscrowArmingGrantId || await db.machine.count({ where: { id: enrolledMachineId, daemonStateVersion: 0,
                        signInId: { not: null }, accessClass: 'full' } }) === 1);
            const readyPlacement = mayResumeNativeEnrollment
                ? await inReadSnapshot(tx => readHostedPresetReadyPlacementInTx(tx, {
                    homeId, managedId: admitted.machine.id, runId: candidate.runId,
                })) : null;
            const resumeNativeEnrollment = Boolean(mayResumeNativeEnrollment) && !readyPlacement;
            if (!admitted.machine.enrolledMachineId || resumeNativeEnrollment) {
                await makeHostedComputer({ job, managed: admitted.machine, resume: resumeNativeEnrollment,
                    ...('presetContent' in admitted ? { presetContent: admitted.presetContent } : {}), signal,
                    assertCurrentInTx: async tx => {
                        await assertHostedPresetRunStillQueuedInTx(tx, { homeId, runId: candidate.runId,
                            requesterAccountId: candidate.requesterAccountId, presetId: candidate.presetId });
                    } });
                if (!enrolledMachineId && !job.hostedEscrowArmingGrantId) await fillPool(job, signal);
            }
            if (signal.aborted) return;
            if (await tryEmitReadyPlacementAndBind({
                homeId,
                managedId: admitted.machine.id,
                runId: candidate.runId,
                requesterAccountId: candidate.requesterAccountId,
                presetId: candidate.presetId,
                job,
                ...(readyPlacement ? { readyPlacement } : {}),
                signal,
            }) === 'bound') {
                wake();
                return;
            }
            // It was started and says nothing yet: look again until it does or its time is over.
            if (enrolledMachineId && await db.machine.count({ where: { id: enrolledMachineId, active: false, daemonStateVersion: { gt: 0 } } }) === 1) {
                if ((await readNeverConnected(managedId, candidate.runId))?.overdue) throw new ManagedMachineError('provider_unavailable');
                retryPending = true;
                scheduleRecovery();
            }
        } catch (error) {
            if (signal.aborted) return;
            onError(error);
            const gone = await settleIfGone(error);
            if (gone && !ownsWorkflowComputer) return await processJob(homeId, candidate, signal);
            let errorCode = gone ? 'resource_absent'
                : error instanceof HostedMachineGoneError ? undefined : readHostedCreationRefusalCode(error);
            const unheard = managedId ? await readNeverConnected(managedId, candidate.runId) : null;
            if (!errorCode && unheard?.overdue) errorCode = readOverdueCode(unheard, error);
            if (errorCode) {
                try {
                    const failed = await settleFailedStart(unheard?.row, errorCode, async tx => (await failAutomationRunWithoutContentInTx({
                        tx, runId: candidate.runId, accountId: candidate.requesterAccountId,
                        previousState: 'queued', errorCode, settleWorkflowCustody: true,
                        where: { revision: candidate.revision, claimedByMachineId: null, assignments: { none: {} } },
                        now: new Date(), tellPerson: true,
                    })).changed);
                    if (failed && managedId) {
                        considerLifecycleAt(await reapHostedPresetOrphans({ homeId, managedId, onSlotFreed: wakeForFreedSlot,
                            signal: controller.signal, fetch: options.fetch ?? fetch, retryDelayMs: recoveryDelayMs, providerRefusals,
                            destroyHostedMachine: options.destroyHostedMachine, now: clockNow }, onError));
                        scheduleRecovery();
                    }
                    return;
                } catch (settlementError) { onError(settlementError); }
            }
            await setWait(error instanceof ManagedMachineError && error.code === WORKFLOW_RUN_PRESET_LIMIT_WAIT_V1 ? error.code : null).catch(onError);
            retryPending = true;
            scheduleRecovery();
        }
    }

    /** The lease owns what to allocate. The encrypted snapshot is carried unchanged to Restricted enrollment. */
    async function allocateEncryptedHomeComputer(row: StoredManagedMachine, signal: AbortSignal): Promise<void> {
        if (row.allocation === 'bound') return;
        const { id: managedId, homeId, custodianAccountId: requesterAccountId, admittedActionRequestId: requestId } = row;
        const correlation = { homeId, requestId, managedId, expectedIntentRevision: row.intentRevision };
        const pinned = await inReadSnapshot(tx => readHomeComputerLeaseTargetInTx(tx, managedId));
        const launch = pinned && await readHomeComputerLeaseLaunch(pinned);
        const snapshot = readManagedOpaquePresetContent(row);
        if (!launch || !isJsonObject(launch.choices) || snapshot.content.t !== 'encrypted') throw new ManagedMachineError('provider_unavailable');
        await readPendingHostedSandboxReservation(managedId, clockNow);
        const { target, provider, policy, credential, account } = await openHostedProvider({
            managedId, requesterAccountId, requestId, pluginId: launch.provider.pluginId, localId: launch.provider.localId, credentialRef: { kind: 'home' },
        });
        signal.throwIfAborted();
        if (row.allocation === 'unsubmitted' && !(await submitManagedAcquire(correlation)).submitted) {
            throw new ManagedMachineError('intent_changed');
        }
        const { retention } = projectManagedMachine(row);
        const expectedPresetContentDigest = digestManagedControllerPresetContentV1(snapshot.content);
        await allocateHostedSandbox({
            ...policy, plugin: provider.PLUGIN, pluginId: provider.PLUGIN.manifest.id, localId: target.localId,
            managedId, requestId, choices: launch.choices, retention, machinePoolId: row.machinePoolId, signal, fetch: options.fetch ?? fetch,
            ...(provider.supportsHostedComputeOwnership ? { homeCompute: { homeId, connectionId: account.resourceId } } : {}),
            recoverUnreportedSubmission: row.allocation === 'may-exist',
            bindMaterializer: context => createHostedMachineMaterializer(target, provider, credential, context, account),
            async reportResult(nativeResult) {
                await reportManagedAcquire({ ...correlation, presetContent: snapshot.content,
                    result: projectManagedOpaquePresetAcquireResultV1(nativeResult),
                    ...(nativeResult.kind === 'bound' ? {
                        observation: { observedAt: Date.now(), availability: 'present', power: 'running' },
                    } : {}),
                }, { expectedPresetContentDigest,
                    ...(nativeResult.kind === 'bound' ? { homeProviderResource: nativeResult.resource } : {}),
                });
            },
        });
    }

    async function enrollEncryptedHomeComputer(home: Awaited<ReturnType<typeof readHostedHomeAddress>>, input: StoredManagedMachine,
        signal: AbortSignal): Promise<void> {
        const { id: managedId, homeId, custodianAccountId: accountId, admittedActionRequestId: requestId } = input;
        const attempt = { managedId, requestId, accountId };
        const { row, pinned } = await inReadSnapshot(async tx => {
            await assertHomeCreationPendingInTx(tx, homeId, managedId);
            const row = await tx.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
            const pinned = await readHomeComputerLeaseTargetInTx(tx, managedId);
            return { row, pinned };
        });
        const binding = readHostedForegroundPairingBinding(row);
        const preparePairing = async () => {
            const pairing = await inReadSnapshot(tx => prepareHostedForegroundPairingInTx(tx, attempt));
            if (pairing.status === 'declined') throw new ManagedMachineNativeRefusal(pairing.code);
            return pairing;
        };
        const retainedPairing = binding ? await preparePairing() : undefined;
        if (!pinned || !isJsonObject(pinned.resource)) throw new ManagedMachineNativeRefusal('provider_unavailable');
        const nativeResource = pinned.resource;
        const { target, provider, policy, credential, account } = await openHostedProvider({
            ...pinned.provider, managedId, requesterAccountId: accountId, requestId, credentialRef: { kind: 'home' },
        });
        const { nativeExecutor, service } = await openRetainedHostedNativeGuest({
            ...policy, plugin: provider.PLUGIN, pluginId: provider.PLUGIN.manifest.id, localId: target.localId,
            nativeResource, signal, fetch: options.fetch ?? fetch,
            bindMaterializer: context => createHostedMachineMaterializer(target, provider, credential, context, account),
            guest: {
                guestCli: readManagedAdmissionState(row.admittedInput).guestCli ?? readServerGuestCliIdentity(process.env),
                readHomeUrl: async () => home.applicationUrl,
                ...(row.enrolledMachineId || binding ? { installed: true } : {}),
            },
        });

        const pairing = retainedPairing ?? await preparePairing();
        if (pairing.status === 'prepare') {
            const { status: _status, ...hostedManagedPairing } = pairing;
            await runRemoteHomeEnrollmentFlow({
                executor: nativeExecutor, signal,
                homeTargetInput: { kind: 'descriptor', descriptor: home.descriptor, authority: 'trusted_enrollment' },
                managedEnrollment: { homeId, managedId, requestId, expectedIntentRevision: row.intentRevision },
                hostedManagedPairing, processIO: 'buffered',
                async approvePairingRequest(request) {
                    signal.throwIfAborted();
                    const packet = request.hostedManagedPairing;
                    if (!packet) throw new ManagedMachineNativeRefusal('provider_unavailable');
                    const { secretB64Url: secret, ...times } = request.pairing;
                    await inTx(tx => createHostedForegroundPairingInTx(tx, {
                        ...attempt, createdAtMs: pairing.createdAtMs, expiresAtMs: pairing.expiresAtMs,
                        pairing: { ...times, secret, publicKey: request.publicKey },
                        candidate: packet.installationBindingCandidate, claimSecretHash: packet.claimSecretHash,
                    }));
                },
            });
        }
        signal.throwIfAborted();
        await inTx(async tx => {
            await assertHomeCreationPendingInTx(tx, homeId, managedId);
            const enrolled = await tx.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
            if (!enrolled.enrolledMachineId) throw new ManagedMachineError('intent_changed');
            const lease = await tx.hostedSandboxLease.findUnique({ where: { managedMachineId: managedId } });
            if (lease?.status === 'running') return;
            if (!lease?.providerResourceId) throw new SandboxCreditError('lease_unavailable');
            await beginHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
                providerResourceId: lease.providerResourceId, resource: nativeResource, startedAt: clockNow() });
            await updateManagedHostedLifecycleInTx(tx, enrolled, { state: 'running', deleteAt: null }, { hostedStartSettled: true });
        });
        await startEnrolledHostedGuest({ executor: nativeExecutor, service, signal });
    }

    /** A person pressed for this computer. The Home makes it; the computer itself then finishes its setup and the Start it was given. */
    async function processHomeCreation(homeId: string, row: StoredManagedMachine, signal: AbortSignal): Promise<void> {
        const { id: managedId, custodianAccountId: requesterAccountId, admittedActionRequestId: requestId } = row;
        try {
            if (readManagedAdmissionState(row.admittedInput).homeFunding) {
                const home = await readHostedHomeAddress(process.env);
                if (home.descriptor.homeServerIdentityId !== homeId) throw new ManagedMachineNativeRefusal('admission_unavailable');
                await withHomeProviderFallback({ managedId, signal, assertCurrentInTx: tx => assertHomeCreationPendingInTx(tx, homeId, managedId) },
                    next => allocateEncryptedHomeComputer(next ?? row, signal));
                await enrollEncryptedHomeComputer(home, row, signal);
                return;
            }
            const job = await inReadSnapshot(tx => issueHostedPresetControllerJobCapabilityInTx(tx, { homeId, requesterAccountId, requestId, presetId: row.presetId! }));
            // A setup that failed or was stopped before turned it off.
            if (row.enrolledMachineId && isManagedMachineObservedAsleep(row)) {
                if (isHomeProvidedMachine(row)) await startFundedHostedMachine(row, { signal, fetch: options.fetch ?? fetch, now: clockNow, onError, powering });
                else await startClaimedMachine({ homeId, managedId, enrolledMachineId: row.enrolledMachineId, signal });
            }
            await makeHostedComputer({ job, managed: projectManagedMachine(row), machinePoolId: row.machinePoolId,
                presetContent: readManagedOpaquePresetContent(row), resume: row.enrolledMachineId !== null, signal, assertCurrentInTx: tx => assertHomeCreationPendingInTx(tx, homeId, managedId) });
        } catch (error) {
            if (signal.aborted) return;
            onError(error);
            let errorCode = readHostedCreationRefusalCode(error);
            const unheard = await readNeverConnected(managedId, requestId);
            if (!errorCode && unheard?.overdue) errorCode = readOverdueCode(unheard, error);
            if (errorCode) try {
                const reason = errorCode;
                await settleFailedStart(unheard?.row, reason, async tx => {
                    await assertHomeCreationPendingInTx(tx, homeId, managedId);
                    await settleManagedHomeCreationInTx(tx, managedId, reason, readManagedCurrentRequestId(row));
                    return true;
                });
                const deleteTryAt = await reapHostedPresetOrphans({ homeId, managedId, onSlotFreed: wakeForFreedSlot,
                    signal: controller.signal, fetch: options.fetch ?? fetch, retryDelayMs: recoveryDelayMs, providerRefusals,
                    destroyHostedMachine: options.destroyHostedMachine, now: clockNow }, onError);
                considerLifecycleAt(deleteTryAt);
                scheduleRecovery();
                return;
            } catch (settlementError) { onError(settlementError); }
            retryPending = true;
            scheduleRecovery();
            return;
        }
        if (!row.enrolledMachineId) await fillPoolAfter(row, signal);
    }

    function startRentalPass(homeId: string): void {
        if (rentalPass || controller.signal.aborted) return;
        const { full, runIds, machineIds } = pendingRentalScope;
        if (!full && runIds.size === 0 && machineIds.size === 0) return;
        pendingRentalScope = { full: false, runIds: new Set(), machineIds: new Set() };
        rentalPass = sweepHomeBrokerRentalLeases({
            homeId, signal: controller.signal, now: clockNow(), hearingSince, retryDelayMs: recoveryDelayMs,
            onSlotFreed: wakeForFreedSlot, onError, readRunEnds: readBrokerComputersOfEndedRuns,
            ...(full ? {} : { scope: { runIds: [...runIds], machineIds: [...machineIds] } }),
        }).then(considerLifecycleAt, error => {
            onError(error);
            considerLifecycleAt(Date.now() + recoveryDelayMs);
        }).finally(() => {
            rentalPass = null;
            startRentalPass(homeId);
            scheduleRecovery();
        });
    }

    async function drain(): Promise<void> {
        const homeId = await readCurrentServerIdentityId(process.env);
        if (controller.signal.aborted) return;
        const now = Date.now();
        if (!homeId) {
            if (inventoryNextAt <= now) inventoryNextAt = now + HOME_COMPUTE_INVENTORY_PERIOD_MS;
            return;
        }
        if (inventoryNextAt <= now && !inventoryPass) {
            inventoryNextAt = Number.POSITIVE_INFINITY;
            inventoryPass = runHomeComputeInventoryPass({ homeId, now, fetch: options.fetch ?? fetch, signal: controller.signal })
                .then(next => { inventoryNextAt = next; }, error => {
                    inventoryNextAt = now + HOME_COMPUTE_INVENTORY_PERIOD_MS;
                    onError(error);
                }).finally(() => { inventoryPass = null; scheduleRecovery(); });
        }
        const scanJobs = jobWakePending;
        jobWakePending = false;
        const runIds = [...changedRunIds];
        changedRunIds.clear();
        const stoppedIds = [...stoppedRunIds];
        stoppedRunIds.clear();
        const machineIds = new Set(changedMachineIds);
        changedMachineIds.clear();
        const scanLifecycle = fullLifecyclePending || (lifecycleNextAt !== undefined && lifecycleNextAt <= Date.now());
        fullLifecyclePending = false;
        const stoppedOrphanIds: string[] = [];
        if (!scanLifecycle) {
            for (const runIds of portableQueryChunks({ values: stoppedIds, bindingsPerValue: 1, fixedBindings: 4 })) {
                const computers = await db.managedMachine.findMany({ where: {
                    homeId, admittedActionRequestId: { in: [...runIds] },
                    OR: [{ enrolledMachineId: null }, { allocation: 'bound', desired: 'start', archivedAt: null }],
                }, select: { id: true, enrolledMachineId: true } });
                for (const { id, enrolledMachineId } of computers) {
                    if (enrolledMachineId) machineIds.add(enrolledMachineId);
                    else stoppedOrphanIds.push(id);
                }
            }
        }
        if (scanJobs || runIds.length > 0) {
        let creations: StoredManagedMachine[] | undefined;
        for (const legacy of (scanJobs ? [false, true] : [false])) {
            let after: Awaited<ReturnType<typeof readHostedPresetAutomationRunJobsInTx>>['next'];
            do {
                const page = await inReadSnapshot(async tx => {
                    creations ??= await readPendingHomeCreationsInTx(tx, { homeId, ...(scanJobs ? {} : { requestIds: runIds }) });
                    return await readHostedPresetAutomationRunJobsInTx(tx, { homeId, legacy, after, ...(scanJobs ? {} : { runIds }) });
                });
                for (const candidate of page.jobs) {
                    if (controller.signal.aborted) return;
                    if (jobs.has(candidate.runId)) continue;
                    const jobController = new AbortController();
                    const signal = AbortSignal.any([controller.signal, jobController.signal]);
                    const completion = processJob(homeId, candidate, signal).finally(() => { jobs.delete(candidate.runId); });
                    jobs.set(candidate.runId, { controller: jobController, completion });
                }
                after = page.next;
            } while (after && !controller.signal.aborted);
        }
        for (const row of creations ?? []) {
            const requestId = row.admittedActionRequestId;
            if (controller.signal.aborted) return;
            const currentJob = jobs.get(requestId);
            if (currentJob) {
                // A Start can arrive before the interrupted setup releases this slot.
                if (runIds.includes(requestId)) {
                    void currentJob.completion.catch(onError).then(() => wake({ kind: 'run', runId: requestId }));
                }
                continue;
            }
            const jobController = new AbortController();
            const completion = processHomeCreation(homeId, row, AbortSignal.any([controller.signal, jobController.signal])).finally(() => { jobs.delete(requestId); });
            jobs.set(requestId, { controller: jobController, completion });
        }
        }
        const onMachineReady = async (row: Readonly<{
            managedId: string;
            runId: string;
            requesterAccountId: string;
            presetId: string;
        }>) => {
            if (jobs.has(row.runId)) return;
            await tryEmitReadyPlacementAndBind({ homeId, ...row });
        };
        const sweep = (filterMachineIds?: readonly string[]) => runHostedLifecycleSweep({ homeId, hearingSince, signal: controller.signal,
            ...(filterMachineIds ? { machineIds: filterMachineIds } : {}), retryFailedBootstrapLogins: machineIds,
            activeRunIds: new Set(jobs.keys()),
            fetch: options.fetch ?? fetch, nextRenewAt, providerRefusals, guestUpdates, retryDelayMs: recoveryDelayMs,
            now: clockNow, readMachinePresence: options.readMachinePresence, stopHostedMachine: options.stopHostedMachine,
            wakeStoppedMachine: options.wakeStoppedMachine,
            destroyHostedMachine: options.destroyHostedMachine, changePower, powering, settleIfGone,
            onSlotFreed: wakeForFreedSlot, refillReleasedPool, onMachineReady, onError });
        if (scanLifecycle) lifecycleNextAt = undefined;
        const reap = (managedId?: string) => reapHostedPresetOrphans({ homeId, onSlotFreed: wakeForFreedSlot, activeRunIds: new Set(jobs.keys()),
                ...(managedId ? { managedId, cancelledRunOnly: true } : {}),
                signal: controller.signal, retryDelayMs: recoveryDelayMs, providerRefusals,
                fetch: options.fetch ?? fetch, destroyHostedMachine: options.destroyHostedMachine, now: clockNow }, onError);
        if (scanLifecycle) {
            considerLifecycleAt(await reap());
            considerLifecycleAt(await sweep());
        } else {
            for (const tryAt of await Promise.all(stoppedOrphanIds.map(id => reap(id)))) considerLifecycleAt(tryAt);
            if (machineIds.size > 0) considerLifecycleAt(await sweep([...machineIds]));
        }
        if (scanLifecycle) {
            pendingRentalScope.full = true;
            pendingRentalScope.runIds.clear();
            pendingRentalScope.machineIds.clear();
        } else if (!pendingRentalScope.full) {
            for (const id of stoppedIds) pendingRentalScope.runIds.add(id);
            for (const id of machineIds) pendingRentalScope.machineIds.add(id);
        }
        startRentalPass(homeId);
        if (scanLifecycle || machineIds.size > 0) {
            const now = Date.now();
            const resets = await inReadSnapshot(tx => readHomeUsageLimitResetsInTx(tx, { homeId, after: resetsStartedUntil,
                ...(scanLifecycle ? {} : { machineIds: [...machineIds] }) }));
            // The Home that looks at all computers starts them, each reset once. A failed start is not repeated: it could fail for ever.
            if (scanLifecycle) resetsStartedUntil = now;
            const due = resets.filter(({ resetAt }) => scanLifecycle && resetAt <= now);
            for (const reset of resets) if (!due.includes(reset)) considerLifecycleAt(reset.resetAt);
            await startSleeping(due.map(({ row }) => ({ row, targets: [] })), async ids => considerLifecycleAt(await sweep(ids)));
        }
        // After the hosted machine sweep, so work accepted while it was stopping finds it stopped.
        // Only new work asks: a computer that never takes its work isn't stopped and started for ever.
        const { recover, machineIds: acceptedWork } = pendingAcceptedWork;
        // Work for a computer that is being stopped or started is read again when that is done.
        pendingAcceptedWork = {
            recover: false,
            machineIds: new Set([...powering.keys()].filter(id => recover || acceptedWork.has(id))),
        };
        try {
            if (recover || acceptedWork.size > 0) {
                const waiting = await inReadSnapshot(tx => readHomeStartWakeTargetsInTx(tx, {
                    homeId, machineIds: [...acceptedWork], recover,
                }));
                await startSleeping(waiting, async ids => considerLifecycleAt(await sweep(ids)));
            }
        } catch (error) {
            pendingAcceptedWork.recover = true;
            for (const id of acceptedWork) pendingAcceptedWork.machineIds.add(id);
            throw error;
        }
    }

    function wake(hint?: HostedPresetWakeHint | Readonly<{ kind: 'inventory' }>): void {
        if (controller.signal.aborted) return;
        if (hint?.kind === 'run-stopped') {
            const job = jobs.get(hint.runId);
            if (job) {
                if (!job.controller.signal.aborted) {
                    job.controller.abort();
                    void job.completion.then(() => wake(hint), error => {
                        wake(hint);
                        onError(error);
                    });
                }
                return;
            }
            stoppedRunIds.add(hint.runId);
        }
        else if (hint?.kind === 'run') changedRunIds.add(hint.runId);
        else if (hint?.kind === 'machine') {
            changedMachineIds.add(hint.machineId);
            if (hint.acceptedWork) pendingAcceptedWork.machineIds.add(hint.machineId);
        }
        else if (hint?.kind === 'lifecycle') fullLifecyclePending = true;
        else if (hint?.kind !== 'inventory') jobWakePending = true;
        dirty = true;
        if (active) return;
        active = (async () => {
            do {
                dirty = false;
                try { await drain(); } catch (error) {
                    onError(error);
                    retryPending = true;
                    const now = Date.now();
                    const retryAt = now + recoveryDelayMs;
                    if (inventoryNextAt <= now) inventoryNextAt = retryAt;
                    if (lifecycleNextAt !== undefined && lifecycleNextAt <= now) lifecycleNextAt = undefined;
                    considerLifecycleAt(retryAt);
                }
            } while (dirty && !controller.signal.aborted);
        })().finally(() => {
            active = null;
            clearTimeout(deadline);
            deadline = undefined;
            scheduleRecovery();
            if (dirty) wake();
        });
    }

    async function settled(): Promise<void> {
        while (active || inventoryPass || rentalPass || jobs.size > 0 || powering.size > 0) {
            await Promise.all([active, inventoryPass, rentalPass, ...Array.from(jobs.values(), job => job.completion), ...powering.values()]);
        }
    }

    const unsubscribe = subscribeHostedPresetWake(hint => {
        // An API restart and a fresh subscription both recover accepted work whose commit wake was lost.
        if (hint === undefined) pendingAcceptedWork.recover = true;
        wake(hint);
    }, { redisEnabled: options.redisEnabled ?? false,
        redisClient: options.redisClient, onRedisAvailabilityChange(available) {
            redisAvailable = available;
            scheduleRecovery();
        } });
    wake();
    return {
        wake: () => { fullLifecyclePending = true; wake(); },
        settled,
        stop: async () => {
            controller.abort();
            scheduleRecovery();
            unsubscribe();
            await settled();
        },
    };
}
