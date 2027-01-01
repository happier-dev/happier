import { deriveWorkflowReplacementId } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { WORKFLOW_PRESET_MANAGED_BY_OTHER_MEMBER } from '@happier-dev/protocol/workflows/workflowOperationErrorCodeV1';
import { readDeclaredHostedRetentionForProvider } from '@/app/workers/hostedMachineProvisionerTargets';
import { resolveWorkflowRunPresetMachine } from './managedMachineProjection';
import { randomBytes } from 'node:crypto';
import { acceptHostedTermsOptInInTx } from '@/app/legal/termsAcceptance';
import { openHostedArmedWorkflowPresetCopyInTx } from '@/app/automations/automationArmingGrant';
import { sealMadeComputerCredential } from './madeComputerCredential';
import { readSavedSecretAudienceRecipientEnvelopeCensusInTx } from '@/app/encryption/savedSecretRecipientEnvelopeCensus';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { readSessionPresetControllerV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { ExternalActionSessionPresetAcquisitionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { MANAGED_ACQUIRE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { ManagedMachinePresetV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { canHomeStartManagedMachine, isManagedMachineObservedAsleep, isStoredOpaquePresetMachine, projectManagedMachineFull, projectManagedMachineOpaque } from './managedMachineProjection';
import { ManagedAdmissionPresetContentV1Schema, resolveManagedAcquireReviewV1, managedWorkspaceAttachmentIdV1, type ManagedAdmissionInputV1, type ManagedAdmissionOutputV1, type ManagedAdmissionPresetContentV1, type ManagedPresetAcquireInputWithoutRevisionV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ManagedMachinePresetStoredContentV1Schema, resolveManagedMachinePresetAcquireOverrideV1, sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { ManagedBrokerRentalRefusal, requireManagedBrokerRentalPress, submitManagedBrokerRental } from './managedBrokerRental';
import { readManualBrokerRentalWorkflowInTx } from '@/app/automations/manualBrokerRentalWorkflow';
import { reportRefusedComputeSpendingLimit } from '@/app/sandboxes/computeNotices';
import { homeComputerContent, loadHomeCompute, requireHomeComputerStartInTx, reserveHomeComputerInTx } from '@/app/sandboxes/homeComputeProviders';
import { sandboxReserveTx } from '@/app/sandboxes/sandboxLedger';
import { ManagedMachineFullV1Schema, type ManagedControllerV1, type ManagedMachineV1, type ValidatedLaunchSnapshotV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { managedMachineSetupHasWorkV1 } from '@happier-dev/cli-common/machines/managed/presetAcquire';
import { createManagedConfigurationFactsV1Schema, ManagedConfigurationFactsV1ReadSchema } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';
import { createPluginJsonSchemaZodValueAdapter } from "@happier-dev/protocol/plugins/actions/json-schema-validation";
import { db, isPrismaUniqueConstraintError } from "@/storage/db";
import { isMachineRetainedWakeEligibleV1, resolveHomeMadeMachineRetentionV1, resolveMachineRetentionNativeIntentV1, resolveMachineRetentionPolicyV1 } from "@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1";
import type { RetentionCapabilitiesV1 } from "@happier-dev/protocol/machines/managed/providerFactsV1";
import { isMachineProvisionerWorkspaceAttachmentV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { readInputPath } from '@happier-dev/protocol/inputs';
import {
    ManagedMachineError, invalidateManagedMachineInTx, publishManagedMachinePolicyChangeInTx,
    requireManagedControllerInTx, requireManagedHomeInTx, sameManagedInput,
    type ManagedDeclaration,
    createManagedMachineDeclaredSchema,
    readManagedAcquisitionIdentity,
    requireReviewedManagedOneOffEnrollment,
    projectManagedAcquisitionComputeInput,
    projectManagedAcquisitionComputeIdentity,
    readManagedEnrollmentAccountId,
    readManagedAdmissionState,
    readManagedAcquisitionDigest,
    readManagedOpaquePresetContent,
    storeOpaquePresetLaunch,
    acquireManagedMachinePublicationAccountsInTx,
    readManagedProjectionFactsInTx,
    resolveManagedDeclarationInTx,
} from "./managedRows";
import { readWorkflowStepSessionCreationKey } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { acquireWorkflowRunOwnerPublicationLocksInTx } from '@/app/workflows/acquireWorkflowPublicationLocksInTx';
import { readAdmittedWorkflowPoolFunding } from '@/app/automations/automationRunPresetPlacement';
import { requireMachinePoolPresetPlaceInTx } from '../pools/machinePoolPresetMembers';
import { hasMachinePresetAcquireCapacityInTx, requireCapturedMachinePresetAccessInTx, resolveMachinePresetForAcquireInTx, validateManagedLaunchInTx } from "./machinePresetService";
import { sealHostedTeardownCopyDataKey } from './hostedMachineCleanup';
import { findAndClaimStoppedHostedPresetMachineInTx, findReusableHostedPresetMachineCandidateInTx } from './hostedPresetController';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { Prisma } from '@prisma/client';
import type { TeamOperationAuthenticationContext } from "@/app/teams/actorContext";
import { afterTx, inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { canHomeCreateFromPresetContentV1, isHomeManagedPreset } from '@happier-dev/protocol/machines/managed/homeCreationV1';
import { readManagedEnrollmentAccessInTx } from './restrictedControllerEnrollment';
import { AUTOMATION_RUN_RELEASED_STATES } from '@/app/automations/automationTypes';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { readManagedAcquireRunStartV1, type ManagedAcquireStartV1 } from '@happier-dev/protocol/machines/managed/agentStartV1';
import type { ExternalActionRetainedWorkflowRootV1 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { bindManagedCreationScopeRetentionInTx } from './managedCreationBirth';
import { workerLeaseActiveWhere } from '@/app/workers/workerLeaseContract';
import { readServerGuestCliChannel, readServerGuestCliIdentity } from '@/app/runtime/serverRelease';

/** Admission evidence comes from the write owner, never an absent-row read. */
export class ExternalActionAdmissionUnexpectedError extends Error {
    constructor(readonly cause: unknown, readonly admissionCommitted: boolean | null) {
        super('Unexpected Action admission failure');
    }
}

type OpaquePresetContent = ManagedAdmissionPresetContentV1;

/** Keep acquire aligned with the opaque admission carrier and its retained sealed name override. */
type ManagedAcquireAdmissionResult = ManagedAdmissionOutputV1;

type PresetAcquireInput = Extract<ManagedAdmissionInputV1['input'], { selection: { kind: 'preset' } }>;
type AcquireInput = ManagedAdmissionInputV1['input'] | ManagedPresetAcquireInputWithoutRevisionV1;
type AdmissionInputWithoutPresetRevision = Omit<ManagedAdmissionInputV1, 'input'> & { input: ManagedPresetAcquireInputWithoutRevisionV1 };

function isPresetAcquire(input: AcquireInput): input is PresetAcquireInput | ManagedPresetAcquireInputWithoutRevisionV1 {
    return input.selection.kind === 'preset';
}

function withSelectedPresetRevision(input: AcquireInput, revision: number | null): ManagedAdmissionInputV1['input'] {
    if (!isPresetAcquire(input)) return input;
    const selectedRevision = input.selection.revision ?? revision;
    if (selectedRevision === null) throw new ManagedMachineError('request_conflict');
    return { ...input, selection: { ...input.selection, revision: selectedRevision } };
}

/** Explicit reviewed policy still receives the sole resolver's native qualification. */
export function qualifyManagedAcquisitionPolicy(input: Pick<ReturnType<typeof resolveManagedAcquireReviewV1>, "retention" | "wakeOnAcceptedMessage">, declaration: Pick<ManagedDeclaration, "billing" | "retention">, selectedCapabilities?: RetentionCapabilitiesV1) {
    return resolveMachineRetentionPolicyV1({ billing: declaration.billing, nativeCapabilities: selectedCapabilities ?? declaration.retention, machineOverride: input });
}

type ReusableManagedRequesterScope = Readonly<{
    homeId: string;
    custodianAccountId: string;
    presetId: string;
    presetConfigurationRevision: number;
    requesterAccountId: string;
}>;

function reusableManagedRequesterWhere(input: ReusableManagedRequesterScope & Readonly<{ pressedWorkflow?: Prisma.AutomationRunWhereInput }>): Prisma.ManagedMachineWhereInput {
    const criteria: Prisma.ManagedMachineWhereInput = {
        homeId: input.homeId, custodianAccountId: input.custodianAccountId,
        presetId: input.presetId, presetConfigurationRevision: input.presetConfigurationRevision,
        creationState: 'active', archivedAt: null, desired: 'start',
        birthSessions: { none: { archivedAt: null } },
    };
    if (input.pressedWorkflow) return {
        ...criteria, allocation: { in: ['unsubmitted', 'may-exist', 'bound'] },
        birthRuns: { none: input.pressedWorkflow },
        AND: [{ admittedInput: jsonPathEquals(['computeInput', 'reuse'], true) },
            { admittedInput: jsonPathEquals(['enrollmentAccountId'], input.requesterAccountId) }],
        OR: [{ enrolledMachineId: null }, { enrolledMachine: { accountId: input.requesterAccountId,
            accessClass: 'restricted', active: true, revokedAt: null, replacedByMachineId: null, managedActivityKind: 'idle',
            automationClaimedRuns: { none: input.pressedWorkflow } } }],
    };
    return {
        ...criteria, allocation: 'bound',
        OR: [{ lastSessionStartedAt: { not: null } },
            { birthSessions: { some: { archivedAt: { not: null } } } },
            { admittedInput: jsonPathEquals(['resourceBoundSessionEnded'], true) }],
        AND: [{ admittedInput: jsonPathEquals(['acquisitionMode'], 'resource-bound') },
            { admittedInput: jsonPathEquals(['reuseIdle'], true) },
            { admittedInput: jsonPathEquals(['enrollmentAccountId'], input.requesterAccountId) },
            { retention: jsonPathEquals(['kind'], 'until-delete') }],
    };
}

/** The shared-kept admission reuses the oldest requester-bound idle row on the exact installation. */
export async function findReusableManagedRequesterTargetInTx(tx: Tx,
    input: ReusableManagedRequesterScope & Readonly<{ controller: ManagedControllerV1; pressedWorkflow?: Prisma.AutomationRunWhereInput }>) {
    const rows = await tx.managedMachine.findMany({
        where: { ...reusableManagedRequesterWhere(input),
            controllerMachineId: input.controller.machineId, controllerInstallationId: input.controller.installationId },
        select: { id: true, admittedInput: true },
        orderBy: { createdAt: 'asc' },
    });
    const selected = rows.find(row => !readManagedAdmissionState(row.admittedInput).workflowRunId);
    return selected ? await tx.managedMachine.findUnique({ where: { id: selected.id } }) : null;
}

/** Pool locality reads that same idle-row scope for its qualified controllers without allocating. */
export async function findReusableManagedRequesterTargetsInTx(tx: Tx,
    input: ReusableManagedRequesterScope & Readonly<{ controllers: readonly ManagedControllerV1[] }>) {
    const installationByMachine = new Map(input.controllers.map(controller => [controller.machineId, controller.installationId]));
    const result = new Map<string, string>();
    // Reserve fixed binds for the scope, birth-session predicates, JSON paths and Prisma pagination.
    for (const ids of portableQueryChunks({ values: [...installationByMachine.keys()], bindingsPerValue: 1, fixedBindings: 24 })) {
        const rows = await tx.managedMachine.findMany({
            where: { ...reusableManagedRequesterWhere(input), controllerMachineId: { in: [...ids] } },
            select: { id: true, controllerMachineId: true, controllerInstallationId: true, admittedInput: true },
            orderBy: { createdAt: 'asc' },
        });
        for (const row of rows) {
            if (!readManagedAdmissionState(row.admittedInput).workflowRunId
                && row.controllerMachineId && row.controllerInstallationId === installationByMachine.get(row.controllerMachineId)
                && !result.has(row.controllerMachineId)) {
                result.set(row.controllerMachineId, row.id);
            }
        }
    }
    return result;
}

/**
 * Retains the admitted compute request before the controller can submit native IO.
 * The route's existing signed Action authority derives custody; caller input
 * never selects an Account. Replays are pure reads of the existing allocation.
 */
export function workflowRunSandboxClaimWhere(runId: string, requesterAccountId: string, machineId: string): Prisma.AutomationRunWhereInput {
    return { id: runId, accountId: requesterAccountId, claimedByMachineId: machineId,
        leaseExpiresAt: workerLeaseActiveWhere(new Date()), finishedAt: null, workflowCustodyState: 'pending',
        workflowAcceptedSnapshotEnvelope: { not: null } };
}

type ManagedAcquireParams = Readonly<{
    custodianAccountId: string;
    requesterAccountId: string;
    /** Exact Start from the verified App root. */
    personStartDigest?: string;
    /** Verified Home binding; fresh delegated admission cannot inherit Session-source authority. */
    managedAcquireDelegation?: true;
    /** Exact scope consumed from a verified reviewed Session child, never request input. */
    sessionPresetAcquisition?: ExternalActionSessionPresetAcquisitionV1;
    /** Installed controller selected a preset through its Machine policy on the verified Session child. */
    machinePolicySandbox?: true;
    workflowRunControllerId?: string;
    workflowPoolWorker?: Readonly<{ runId: string; machineId: string }>;
    authentication?: TeamOperationAuthenticationContext;
    /** Original transport, derived by the route from its verified Workflow root. */
    workflowRoot?: ExternalActionRetainedWorkflowRootV1;
    /** Home makes the computer itself where it can read and pay for the Preset. The person's own App leaves the Start with it; an Agent's computer starts the Session itself, and waits for this computer. */
    homeCreation?: Readonly<{ agentStart?: ManagedAcquireStartV1; required?: true; keepReady?: true }>;
}> & (Readonly<{ input: ManagedAdmissionInputV1; hostedPreset?: false }>
    | Readonly<{ input: AdmissionInputWithoutPresetRevision; hostedPreset?: false; homeCreation: Readonly<{ required: true; keepReady: true }> }>
    | Readonly<{ input: AdmissionInputWithoutPresetRevision; hostedPreset: true; hostedEscrowArmingGrantId?: string; privateProvisionAllocationId?: string;
        hostedWorkflowComputer?: NonNullable<ReturnType<typeof resolveWorkflowRunPresetMachine>>;
        hostedPresetRevision?: number; fundingTransaction?: Tx }>);

export type ResolvedManagedAcquirePreset = Extract<Awaited<ReturnType<typeof resolveMachinePresetForAcquireInTx>>, { kind: 'ready' }>;

type ManagedBrokerRentalPressContext = Readonly<{
    signal: AbortSignal;
    resolveHomeConnectionDescriptor?(): Promise<HomeConnectionDescriptorV1 | undefined>;
}>;

export async function admitManagedAcquire(params: ManagedAcquireParams & Readonly<{
    requestEnvelopeDigest: string; brokerRentalPress?: ManagedBrokerRentalPressContext;
}>) {
    return await admitManagedAcquireWithScope(params);
}

function requireControllerPresetFunding(content: OpaquePresetContent['content']): void {
    const stored = ManagedMachinePresetStoredContentV1Schema.safeParse(content).data;
    if (stored?.t === 'plain' && stored.v.funding?.kind === 'home') {
        throw new ManagedMachineError('acquisition_disabled');
    }
}

function requirePresetAcquirePolicy(retention: ReturnType<typeof resolveManagedAcquireReviewV1>['retention'],
    wakeOnAcceptedMessage: boolean | undefined, delegated: boolean) {
    if (retention === undefined || wakeOnAcceptedMessage === undefined) {
        throw new ManagedMachineError(delegated ? 'permission_denied' : 'invalid_request');
    }
    return { retention, wakeOnAcceptedMessage };
}

/** A saved trigger has the Preset's policy and no controller-authored fallback before allocation. */
export async function assertScheduledManagedPresetSetupInTx(tx: Tx, input: Readonly<{
    selected: ResolvedManagedAcquirePreset; accountId: string;
}>): Promise<void> {
    const { selected, accountId } = input;
    requireControllerPresetFunding(selected.presetContent.content);
    requirePresetAcquirePolicy(selected.preset.retention, selected.preset.wakeOnAcceptedMessage, selected.delegated);
    await requireScheduledManagedPresetEnrollmentInTx(tx, {
        custodianAccountId: selected.custodianAccountId, enrollmentAccountId: accountId,
    });
}

/** The saved occurrence needs the ordinary guest to sign in unattended with Full access. */
async function requireScheduledManagedPresetEnrollmentInTx(tx: Tx, input: Readonly<{
    custodianAccountId: string; enrollmentAccountId: string;
}>): Promise<void> {
    const access = await readManagedEnrollmentAccessInTx(tx, { kind: 'controllerPreset', ...input });
    if (access.accessClass !== 'full' || access.unattendedSignIn !== 'full') {
        throw new ManagedMachineError('full_access_required');
    }
}

/** A saved occurrence uses its admitted Preset and the same allocation as a press. */
export async function admitScheduledManagedPresetInTx(tx: Tx, input: Readonly<{ accountId: string; runId: string;
    selected: ResolvedManagedAcquirePreset; poolId?: string }>): Promise<string> {
    const { selected, poolId } = input;
    const { homeId, id, revision, controller } = selected.preset;
    if (!controller) throw new ManagedMachineError('controller_unavailable');
    const result = await admitManagedAcquireWithScope({
        requesterAccountId: input.accountId,
        custodianAccountId: selected.custodianAccountId,
        managedAcquireDelegation: true,
        input: { requestId: input.runId, continuationPresent: false,
            input: { selection: { kind: 'preset', homeId, id, revision, ...(poolId ? { poolId } : {}) },
                controller } },
    }, { tx, selected });
    return result.machine.id;
}

export async function admitWorkflowPoolWorker(params: Readonly<{
    accountId: string; runId: string; machineId: string; requestId: string; poolId: string;
    preset: { homeId: string; id: string; revision: number };
}>): Promise<ManagedAcquireAdmissionResult> {
    return await admitManagedAcquireWithScope({
        requesterAccountId: params.accountId, custodianAccountId: params.accountId, homeCreation: { required: true },
        workflowPoolWorker: { runId: params.runId, machineId: params.machineId },
        input: { requestId: params.requestId, continuationPresent: false,
            input: { selection: { kind: 'preset', ...params.preset, poolId: params.poolId } } },
    });
}

async function admitManagedAcquireWithScope(params: ManagedAcquireParams & Readonly<{
    requestEnvelopeDigest?: string; brokerRentalPress?: ManagedBrokerRentalPressContext;
}>,
    scheduled?: Readonly<{ tx: Tx; selected: ResolvedManagedAcquirePreset }>): Promise<ManagedAcquireAdmissionResult> {
    let transactionStarted = false;
    try {
        const request = params.input;
        const brokerRental = isPresetAcquire(request.input) ? request.input.brokerRental : undefined;
        if (brokerRental && (!params.brokerRentalPress || scheduled || params.hostedPreset)) {
            throw new ManagedMachineError('acquisition_disabled');
        }
        const keepReady = params.homeCreation?.keepReady;
        if ('keepReady' in request.input && request.input.keepReady
            && (!keepReady || request.continuationPresent || request.reuseIdle || request.acquisitionMode || 'reuse' in request.input)) {
            throw new ManagedMachineError('invalid_request');
        }
        const review = params.hostedPreset ? { homeId: params.input.input.selection.homeId, controller: undefined,
            retention: undefined, wakeOnAcceptedMessage: undefined } : resolveManagedAcquireReviewV1(params.input.input);
        const admittedSessionPreset = params.sessionPresetAcquisition !== undefined
            && sameManagedInput(params.sessionPresetAcquisition.selection, request.input.selection)
            && sameManagedInput(readSessionPresetControllerV1(params.sessionPresetAcquisition), review.controller);
        const crossAccount = params.custodianAccountId !== params.requesterAccountId;
        const ownControllerStart = !crossAccount && review.controller ? params.personStartDigest : undefined;
        if (ownControllerStart && ownControllerStart !== computeActionInputApprovalDigestV1(MANAGED_ACQUIRE_ACTION_ID_V1, {
            input: request.input, continuationPresent: request.continuationPresent,
        })) {
            throw new ManagedMachineError('request_conflict');
        }
        if (brokerRental && (crossAccount || review.controller)) throw new ManagedMachineError('permission_denied');
        const attaching = request.input.selection.kind === 'one-off' && request.input.selection.attachWorkspace === true;
        const prepared = request.preparedAttachment;
        if (attaching ? !prepared || !review.controller || request.continuationPresent
            || request.acquisitionMode || request.input.creationScopeRetention || prepared.resource.origin === 'created'
            : prepared !== undefined) throw new ManagedMachineError('permission_denied');
        const custodianPolicyPreset = crossAccount && request.acquisitionMode === 'resource-bound' && params.machinePolicySandbox === true;
        if (request.acquisitionMode && (!isPresetAcquire(request.input) || !review.controller
            || crossAccount && !admittedSessionPreset && !custodianPolicyPreset)) {
            throw new ManagedMachineError('invalid_request');
        }
        if (!review.controller && params.custodianAccountId !== params.requesterAccountId) throw new ManagedMachineError('permission_denied');
        const oneOff = isPresetAcquire(request.input) ? undefined : request.input;
        const controllerlessOneOff = oneOff && !review.controller && !attaching ? oneOff : undefined;
        const oneOffSetup = controllerlessOneOff?.reviewedFacts?.setup;
        const oneOffSetupContent = oneOff?.oneOffSetupContent;
        const hasOneOffSetup = oneOffSetupContent !== undefined || managedMachineSetupHasWorkV1(oneOffSetup);
        const requireOneOffSetupMode = async (tx: Tx) => {
            if (oneOffSetupContent === undefined && oneOffSetup === undefined) return;
            if (!controllerlessOneOff || oneOffSetupContent !== undefined && oneOffSetup !== undefined) {
                throw new ManagedMachineError('invalid_request');
            }
            const account = await tx.account.findUnique({
                where: { id: params.requesterAccountId }, select: { encryptionMode: true },
            });
            if (account?.encryptionMode !== (oneOffSetupContent === undefined ? 'plain' : 'e2ee')) {
                throw new ManagedMachineError('invalid_request');
            }
        };
        // The Workflow continuation retains its original transport for private
        // retry comparison; an E2EE transport remains ciphertext at Home.
        const projectAdmittedInput = (presetRevision: number | null = null, replay = false) => {
            const computeInput = projectManagedAcquisitionComputeInput(withSelectedPresetRevision(request.input, presetRevision));
            return {
                computeInput: projectNativeJsonValueForTransport(replay ? projectManagedAcquisitionComputeIdentity(computeInput) : computeInput),
                continuation: request.continuationPresent && params.requestEnvelopeDigest ? { requestEnvelopeDigest: params.requestEnvelopeDigest,
                    ...(params.workflowRoot ? { workflowRoot: projectNativeJsonValueForTransport(params.workflowRoot) } : {}) } : null,
                ...(request.acquisitionMode ? { acquisitionMode: request.acquisitionMode } : {}),
                ...(request.reuseIdle ? { reuseIdle: true as const } : {}),
            };
        };
        const hostedEscrowArmingGrantId = params.hostedPreset ? params.hostedEscrowArmingGrantId : undefined;
        const privateAllocationId = params.hostedPreset ? params.privateProvisionAllocationId : undefined;
        if (privateAllocationId && hostedEscrowArmingGrantId) throw new ManagedMachineError('request_conflict');
        const openHostedEscrowCopy = async (tx: Tx) => {
            if (!params.hostedPreset || !hostedEscrowArmingGrantId) return null;
            const copy = await openHostedArmedWorkflowPresetCopyInTx(tx, {
                accountId: params.requesterAccountId, runId: request.requestId,
                homeId: review.homeId, presetId: params.input.input.selection.id, armingGrantId: hostedEscrowArmingGrantId, forNewComputer: true,
            });
            if (!copy) throw new ManagedMachineError('automation_rearm_required');
            return copy;
        };
        const claim = params.workflowRunControllerId
            ? workflowRunSandboxClaimWhere(request.requestId, params.requesterAccountId, params.workflowRunControllerId)
            : undefined;
        const poolWorker = params.workflowPoolWorker;
        const readPoolWorkerRun = async (tx: Tx) => poolWorker && await tx.automationRun.findFirst({
            where: { ...workflowRunSandboxClaimWhere(poolWorker.runId, params.requesterAccountId, poolWorker.machineId),
                workflowInvocations: { none: { parentRecordId: null, lifecycle: 'cancel_requested' } } },
            select: { admittedPresetPlacement: true },
        });
        const requirePoolWorkerRun = async (tx: Tx) => {
            if (!poolWorker) return;
            const run = await readPoolWorkerRun(tx);
            const invocationId = request.requestId.slice(readWorkflowStepSessionCreationKey(poolWorker.runId, '').length);
            if (!run || readWorkflowStepSessionCreationKey(poolWorker.runId, invocationId) !== request.requestId
                || !await tx.workflowRunInvocation.findFirst({
                    where: { id: invocationId, runId: poolWorker.runId, parentRecordId: { not: null },
                        lifecycle: { in: ['pending', 'waiting_for_capacity', 'admitting'] } },
                    select: { id: true },
                })) throw new ManagedMachineError('permission_denied');
            return readAdmittedWorkflowPoolFunding(run.admittedPresetPlacement);
        };
        const existingAdmission = async (tx: Tx) => {
            await requireOneOffSetupMode(tx);
            const existing = await tx.managedMachine.findUnique({ where: { homeId_admittedActionRequestId: { homeId: review.homeId, admittedActionRequestId: request.requestId } } });
            if (claim && !await tx.automationRun.findFirst({
                where: { ...claim, managedCreationId: existing?.id ?? null }, select: { id: true },
            })) throw new ManagedMachineError('permission_denied');
            if (!existing) return null;
            if (poolWorker && readManagedAdmissionState(existing.admittedInput).workflowRunId !== poolWorker.runId) {
                throw new ManagedMachineError('request_conflict');
            }
            if (existing.custodianAccountId !== params.custodianAccountId
                || readManagedEnrollmentAccountId(existing) !== params.requesterAccountId) throw new ManagedMachineError("request_conflict");
            requireReviewedManagedOneOffEnrollment(existing);
            const acquisition = readManagedAcquisitionIdentity(existing.admittedInput);
            if (!sameManagedInput(acquisition, projectAdmittedInput(existing.presetRevision, true))) throw new ManagedMachineError("request_conflict");
            if (controllerlessOneOff) {
                const retainedFacts = ManagedConfigurationFactsV1ReadSchema.safeParse(existing.reviewedFacts);
                if (!sameManagedInput(retainedFacts.data?.setup, oneOffSetup)) throw new ManagedMachineError('request_conflict');
            }
            const retainedAdmission = readManagedAdmissionState(existing.admittedInput);
            const retainedDigest = readManagedAcquisitionDigest(retainedAdmission);
            if ((privateAllocationId && existing.id !== privateAllocationId)
                || ((retainedDigest || hostedEscrowArmingGrantId || privateAllocationId) && retainedDigest !== params.requestEnvelopeDigest)) {
                throw new ManagedMachineError("request_conflict");
            }
            if (!retainedAdmission.workflowRunId) await openHostedEscrowCopy(tx);
            if (isStoredOpaquePresetMachine(existing)) {
                const presetContent = readManagedOpaquePresetContent(existing);
                const machine = projectManagedMachineOpaque(existing);
                return { machine, presetContent,
                    ...(retainedAdmission.presetContentOverride ? { presetContentOverride: retainedAdmission.presetContentOverride } : {}),
                    replayed: true };
            }
            const machine = projectManagedMachineFull(existing);
            return { machine, replayed: true };
        };
        // Home may already have retained custody before dispatching to the controller.
        // Re-admission is a read, so unrelated publication must not prevent the
        // controller from accepting an operation for that durable allocation.
        const fundingTransaction = params.hostedPreset ? params.fundingTransaction : undefined;
        const retained = scheduled || fundingTransaction ? undefined : await db.managedMachine.findUnique({ where: { homeId_admittedActionRequestId: { homeId: review.homeId, admittedActionRequestId: request.requestId } }, select: { id: true, ...(brokerRental ? { admittedInput: true } : {}) } });
        const replay = () => inReadSnapshot(async tx => {
            await requireManagedHomeInTx(tx, review.homeId);
            await requirePoolWorkerRun(tx);
            const existing = await existingAdmission(tx);
            if (!existing) throw new ManagedMachineError("managed_not_found");
            return existing;
        }, { transactionClass: 'managed-machine-acquire-replay' });
        if (retained) {
            if (!brokerRental || readManagedAdmissionState(retained.admittedInput).brokerRentalAnswer) return replay();
            await replay();
        } else if (brokerRental && isPresetAcquire(request.input)) {
            await requireManagedBrokerRentalPress({ job: brokerRental, homeId: review.homeId, accountId: params.requesterAccountId,
                requestId: request.requestId, funding: request.input.homeFunding,
                resolveHomeConnectionDescriptor: params.brokerRentalPress?.resolveHomeConnectionDescriptor });
        }
        // Serialize capacity and cursor publication without excluding ordinary
        // KEY SHARE content admission (including provider-usage record work).
        // Account authority changes still take the conflicting exclusive intent.
        const homeCompute = !brokerRental && !privateAllocationId && (params.hostedPreset || params.homeCreation) ? await loadHomeCompute(undefined, true) : undefined;
        // The preset's funding is resolved inside admission. Share reservation isolation whenever this transaction can place a Home hold.
        const reservesHomeCompute = homeCompute !== undefined;
        const execute = async (tx: Tx, brokerRentalManagedId?: string): Promise<ManagedAcquireAdmissionResult> => {
            const declarationInput = isPresetAcquire(request.input) ? undefined
                : { homeId: review.homeId, custodianAccountId: params.custodianAccountId, controller: review.controller,
                    provider: request.input.selection.launch.provider };
            const projection = declarationInput ? await readManagedProjectionFactsInTx(tx, [declarationInput]) : undefined;
            const attachmentDeclaration = attaching && declarationInput ? projection?.declarationFor(declarationInput) : undefined;
            await acquireManagedMachinePublicationAccountsInTx(tx, { controllerMachineId: review.controller?.machineId },
                { intent: 'serializing', additionalAccountIds: [params.requesterAccountId, params.custodianAccountId] });
            if (poolWorker) await acquireWorkflowRunOwnerPublicationLocksInTx(tx, {
                accountId: params.requesterAccountId, runId: poolWorker.runId,
            });
            const poolFunding = await requirePoolWorkerRun(tx);
            if (!scheduled) await requireManagedControllerInTx(tx, { homeId: review.homeId, custodianAccountId: params.custodianAccountId, controller: review.controller });
            const existing = await existingAdmission(tx);
            if (existing) {
                if (brokerRentalManagedId) {
                    if (existing.machine.id !== brokerRentalManagedId) throw new ManagedMachineError('request_conflict');
                    if (existing.machine.creationState !== 'active') throw new ManagedMachineError('enrollment_retired');
                }
                return existing;
            }
            // Capture the Home's guest release for enrollment and for deferred alpha installs.
            const guestCli = !attaching && (request.acquisitionMode !== 'resource-bound' || readServerGuestCliChannel() === 'alpha')
                ? readServerGuestCliIdentity()
                : undefined;
            if (isPresetAcquire(request.input)) {
                const escrowCopy = await openHostedEscrowCopy(tx);
                const requestedReuse = !params.hostedPreset && params.input.input.selection.kind === 'preset' && 'reuse' in params.input.input;
                const snapshot = admittedSessionPreset ? params.sessionPresetAcquisition?.admission : undefined;
                if (snapshot) await requireCapturedMachinePresetAccessInTx(tx, { accountId: params.requesterAccountId,
                    custodianAccountId: params.custodianAccountId, preset: snapshot.preset, delegated: snapshot.delegated });
                const selected = scheduled?.selected ?? (snapshot ? { kind: 'ready' as const,
                    preset: ManagedMachinePresetV1Schema.parse({ ...snapshot.preset, ...snapshot.presetContent }),
                    presetContent: snapshot.presetContent, custodianAccountId: params.custodianAccountId,
                    delegated: snapshot.delegated,
                } : await resolveMachinePresetForAcquireInTx(tx, {
                    ...(custodianPolicyPreset || escrowCopy || privateAllocationId ? { accountId: params.custodianAccountId, accountOwned: true }
                        : { accountId: params.requesterAccountId, authentication: params.authentication }),
                    ...request.input.selection, boundController: review.controller,
                    ...(params.hostedPreset && params.hostedPresetRevision !== undefined ? { revision: params.hostedPresetRevision } : {}),
                    ...(params.hostedPreset && !escrowCopy && !privateAllocationId ? { hosted: true } : {}),
                    ...(request.reuseIdle || requestedReuse || keepReady ? { checkCapacity: false } : {}) }));
                if (selected.kind === "conflict") throw new ManagedMachineError("request_conflict");
                if (selected.kind === "refused") throw new ManagedMachineError(selected.code);
                if (selected.delegated && params.managedAcquireDelegation !== true && !admittedSessionPreset) throw new ManagedMachineError('permission_denied');
                const machinePoolId = request.input.selection.poolId;
                const fundedPreset = poolFunding?.poolId === machinePoolId && poolFunding?.homeId === review.homeId
                    ? poolFunding?.presets.find(member => member.presetId === selected.preset.id) : undefined;
                if (poolWorker && (!fundedPreset || selected.preset.owner.kind !== 'account'
                    || selected.preset.owner.accountId !== params.requesterAccountId)) throw new ManagedMachineError('permission_denied');
                const runStart = readManagedAcquireRunStartV1(params.homeCreation?.agentStart);
                const handRunId = request.input.workflowRunId;
                if (handRunId && (machinePoolId || keepReady || claim
                    || (runStart ? runStart.workflowRun.runId !== handRunId : request.continuationPresent))) throw new ManagedMachineError('invalid_request');
                const workflowComputer = poolWorker && fundedPreset ? { runId: poolWorker.runId, effect: fundedPreset.effect }
                    : params.hostedPreset ? params.hostedWorkflowComputer
                    : resolveWorkflowRunPresetMachine(selected.preset, machinePoolId || keepReady || claim
                        ? undefined : scheduled ? request.requestId : handRunId ?? runStart?.workflowRun.runId);
                if (workflowComputer && handRunId && request.requestId !== deriveWorkflowReplacementId([
                    'workflow.run.computer', handRunId, JSON.stringify(['preset', review.homeId, selected.preset.id]),
                ])) throw new ManagedMachineError('request_conflict');
                const reuse = requestedReuse && !workflowComputer;
                if (((scheduled || snapshot) && !request.reuseIdle && !keepReady
                    || workflowComputer && (request.reuseIdle || requestedReuse)) && !await hasMachinePresetAcquireCapacityInTx(tx, {
                    homeId: review.homeId, id: selected.preset.id, maximum: selected.preset.simultaneousLimit?.maximum ?? null,
                })) throw new ManagedMachineError('preset_limit_reached');
                const controller = selected.preset.controller ?? (request.acquisitionMode ? review.controller : undefined);
                if (!sameManagedInput(controller, review.controller)) throw new ManagedMachineError("controller_retired");
                if (request.acquisitionMode && selected.custodianAccountId !== params.custodianAccountId) throw new ManagedMachineError('permission_denied');
                const preset = { id: selected.preset.id, revision: selected.preset.revision,
                    setupRevision: selected.preset.setupRevision ?? 0,
                    configurationRevision: selected.preset.configurationRevision ?? 0 } as const;
                if (keepReady) {
                    if (!machinePoolId) throw new ManagedMachineError('invalid_request');
                    await requireMachinePoolPresetPlaceInTx(tx, { accountId: params.requesterAccountId,
                        poolId: machinePoolId, presetId: preset.id, keepReady });
                    if (!await hasMachinePresetAcquireCapacityInTx(tx, { homeId: review.homeId,
                        id: preset.id, maximum: selected.preset.simultaneousLimit?.maximum ?? null })) {
                        throw new ManagedMachineError('preset_limit_reached');
                    }
                }
                let presetContent = ManagedAdmissionPresetContentV1Schema.parse(selected.presetContent);
                if (privateAllocationId && selected.preset.contentEncryptionMode !== 'e2ee') {
                    throw new ManagedMachineError('automation_rearm_required');
                }
                if (escrowCopy) {
                    if (selected.preset.contentEncryptionMode !== 'e2ee' || escrowCopy.revision !== preset.revision
                        || escrowCopy.setupRevision !== preset.setupRevision) {
                        throw new ManagedMachineError('automation_rearm_required');
                    }
                    const identity = escrowCopy.content.enrollmentIdentity;
                    if (identity?.kind === 'dedicatedDaemonUser' && identity.adminAccessAtCreation === 'ask') {
                        throw new ManagedMachineError('admission_unavailable');
                    }
                    const census = await readSavedSecretAudienceRecipientEnvelopeCensusInTx(tx, {
                        ownerAccountId: selected.custodianAccountId,
                    });
                    const copyDataKey = decodeBase64(escrowCopy.copyDataKey);
                    try {
                        presetContent = ManagedAdmissionPresetContentV1Schema.parse(await sealManagedMachinePresetContentV1({
                            homeId: review.homeId, presetId: preset.id, mode: 'e2ee', content: escrowCopy.content,
                            recipientCensus: census.recipients, copyDataKey, randomBytes, actor: null,
                        }));
                    } finally {
                        copyDataKey.fill(0);
                    }
                }
                const requester = params.hostedPreset || params.homeCreation || workflowComputer ? await tx.account.findUnique({
                    where: { id: params.requesterAccountId }, select: { status: true, encryptionMode: true } }) : null;
                if (brokerRental?.input.workflow && !await readManualBrokerRentalWorkflowInTx(tx, {
                    workflow: brokerRental.input.workflow, accountId: params.requesterAccountId, homeId: review.homeId,
                    brokerId: brokerRental.press.request.brokerId, presetId: selected.preset.id,
                })) throw new ManagedMachineError('request_conflict');
                const homeFunding = request.input.homeFunding;
                if (workflowComputer && requester?.encryptionMode === 'e2ee') {
                    if (crossAccount) throw new ManagedMachineError(WORKFLOW_PRESET_MANAGED_BY_OTHER_MEMBER);
                    if (homeFunding || escrowCopy?.content.funding?.kind === 'home') throw new ManagedMachineError('acquisition_disabled');
                }
                const signedPlainRental = brokerRental !== undefined && brokerRental.input.renterEncryptionPublicKey === undefined
                    && requester?.encryptionMode === 'plain' && presetContent.content.t === 'plain';
                if (homeFunding && (!params.homeCreation || params.homeCreation.required || params.hostedPreset
                    || params.homeCreation.agentStart || request.continuationPresent || request.acquisitionMode || request.reuseIdle
                    || controller || selected.preset.controllerPoolId || reuse
                    || selected.preset.owner.kind !== 'account' || selected.custodianAccountId !== params.requesterAccountId
                    || (!signedPlainRental && (requester?.encryptionMode !== 'e2ee' || presetContent.content.t !== 'encrypted'))
                    || request.input.presetContentOverride || request.input.retention !== undefined
                    || request.input.wakeOnAcceptedMessage !== undefined || request.input.creationScopeRetention !== undefined)) {
                    throw new ManagedMachineError('acquisition_disabled');
                }
                const plainContent = (params.hostedPreset || params.homeCreation) && presetContent.content.t === 'plain'
                    ? ManagedMachinePresetStoredContentV1Schema.parse(presetContent.content) : undefined;
                if (signedPlainRental && (!homeFunding || plainContent?.t !== 'plain'
                    || !sameManagedInput(plainContent.v.funding, homeFunding))) throw new ManagedMachineError('request_conflict');
                const plainHomeCreation = !brokerRental && !params.hostedPreset && params.homeCreation && !controller && requester?.encryptionMode === 'plain'
                    && plainContent?.t === 'plain' && canHomeCreateFromPresetContentV1(plainContent.v)
                    ? { pending: true as const, ...(params.homeCreation.agentStart
                        ? { agentStart: projectNativeJsonValueForTransport(workflowComputer && runStart
                            ? { ...runStart, ownComputer: true } : params.homeCreation.agentStart) } : {}) } : undefined;
                const homeCreation = homeFunding && !brokerRental ? { pending: true as const } : plainHomeCreation;
                // A computer waits for this one, so one that nobody would make is refused instead of kept.
                if ((params.homeCreation?.required || runStart) && (!homeCreation || !isHomeManagedPreset(selected.preset))) throw new ManagedMachineError('controller_unavailable');
                const restrictedTeamWorkflowPreset = reuse && !homeCreation && !homeFunding
                    && !machinePoolId && !request.acquisitionMode && !request.continuationPresent && !scheduled
                    && !selected.preset.controllerPoolId && selected.preset.owner.kind === 'team' && selected.delegated && controller
                    && (await readManagedEnrollmentAccessInTx(tx, { kind: 'controllerPreset',
                        custodianAccountId: selected.custodianAccountId, enrollmentAccountId: params.requesterAccountId,
                    })).unattendedSignIn === 'restricted';
                if (reuse && !restrictedTeamWorkflowPreset) {
                    // The Home's own computers are shared by the hosted allocation owner.
                    if (!homeCreation) throw new ManagedMachineError('invalid_request');
                    const free = await findReusableHostedPresetMachineCandidateInTx(tx, { homeId: review.homeId,
                        requesterAccountId: params.requesterAccountId, presetId: preset.id, runId: request.requestId });
                    const row = free && await tx.managedMachine.findUniqueOrThrow({ where: { id: free.managedId } });
                    // One paid by credits comes back only with a hold a scheduled Run takes; nobody could wake it here.
                    // Asleep, it starts a Run itself once the Home has woken it, like a new one. One that is on gets the Run from the page at once,
                    // and one paid by credits once that page has woken it.
                    if (row && canHomeStartManagedMachine(row) && (free.neverReported
                        || runStart && free.fundingSource !== 'home_provider' && isManagedMachineObservedAsleep(row))) {
                        // Its setup never ended, so the Home takes it up again for this request.
                        const claimed = await findAndClaimStoppedHostedPresetMachineInTx(tx, { homeId: review.homeId, requesterAccountId: params.requesterAccountId,
                            presetId: preset.id, runId: request.requestId, selection: { ...free.selection, eligible: free.selection.eligible.slice(0, 1) },
                            press: { ...projectAdmittedInput(preset.revision), requestEnvelopeDigest: params.requestEnvelopeDigest, homeCreation } });
                        if (!claimed) throw new ManagedMachineError('request_conflict');
                        afterTx(tx, () => emitHostedPresetWake(free.neverReported ? { kind: 'run', runId: request.requestId }
                            : { kind: 'machine', machineId: claimed.enrolledMachineId }));
                        const taken = await tx.managedMachine.findUniqueOrThrow({ where: { id: claimed.managedId } });
                        return { machine: projectManagedMachineOpaque(taken), presetContent: readManagedOpaquePresetContent(taken), replayed: false };
                    }
                    if (row && canHomeStartManagedMachine(row)) {
                        return { machine: projectManagedMachineOpaque(row), presetContent: readManagedOpaquePresetContent(row), replayed: true };
                    }
                    if (!await hasMachinePresetAcquireCapacityInTx(tx, { homeId: review.homeId, id: preset.id,
                        maximum: selected.preset.simultaneousLimit?.maximum ?? null })) throw new ManagedMachineError('preset_limit_reached');
                }
                const hostedContent = params.hostedPreset || plainHomeCreation ? plainContent : undefined;
                // Nobody else makes a computer the Home provides, and it can't finish one for an encrypted Account.
                if (!hostedContent && !brokerRental) requireControllerPresetFunding(presetContent.content);
                const hostedPresetFacts = escrowCopy?.content ?? (hostedContent?.t === 'plain' ? hostedContent.v : undefined);
                const homeProvided = fundedPreset?.funding ?? homeFunding ?? (!privateAllocationId && hostedPresetFacts?.funding?.kind === 'home' ? hostedPresetFacts.funding : undefined);
                if (homeProvided && !homeFunding && hostedContent?.t !== 'plain') throw new ManagedMachineError('acquisition_disabled');
                const hostedProviderSecretRef = hostedPresetFacts?.hostedProviderSecretRef;
                if (hostedProviderSecretRef) await acceptHostedTermsOptInInTx(tx, {
                    accountId: params.requesterAccountId, context: 'provider_key_attachment', additionalContexts: ['cloud_machine'],
                    env: params.authentication?.env ?? process.env,
                });
                const requestedOverride = request.input.presetContentOverride;
                if (requestedOverride && !escrowCopy && requestedOverride.content.t !== presetContent.content.t) {
                    throw new ManagedMachineError('account_mode_mismatch');
                }
                if (homeCreation && requestedOverride) {
                    // No device opens this computer's Preset later, so its own name is taken over here.
                    const named = ManagedMachinePresetStoredContentV1Schema.parse(requestedOverride.content);
                    if (named.t !== 'plain' || hostedContent?.t !== 'plain'
                        || !resolveManagedMachinePresetAcquireOverrideV1({ baseContent: hostedContent.v, overrideContent: named.v })) {
                        throw new ManagedMachineError('invalid_request');
                    }
                    presetContent = { ...presetContent, content: named };
                }
                const homeStart = homeProvided && !brokerRental ? await requireHomeComputerStartInTx(tx, homeCompute!, {
                    accountId: params.requesterAccountId, ...homeProvided, now: new Date(),
                    encryptedStart: homeFunding !== undefined }) : undefined;
                if (workflowComputer && workflowComputer.effect !== 'keep') {
                    const content = ManagedMachinePresetStoredContentV1Schema.parse(presetContent.content);
                    const provider = homeStart?.provider.launch.provider ?? hostedPresetFacts?.launch?.provider
                        ?? (content.t === 'plain' ? content.v.launch?.provider : undefined);
                    // The keyholding host checks an opaque BYO preset before native submission.
                    if (provider || content.t === 'plain') {
                        const capabilities = controller && provider ? (await resolveManagedDeclarationInTx(tx, {
                            homeId: review.homeId, custodianAccountId: selected.custodianAccountId, controller, provider,
                        }))?.retention
                            : await readDeclaredHostedRetentionForProvider(provider);
                        if (!resolveMachineRetentionNativeIntentV1(workflowComputer.effect, capabilities?.supportedIntents ?? [])) {
                            throw new ManagedMachineError('native_intent_unsupported');
                        }
                    }
                }
                if (homeStart && !homeFunding) {
                    const chosen = ManagedMachinePresetStoredContentV1Schema.parse(presetContent.content);
                    if (chosen.t !== 'plain') throw new ManagedMachineError('account_mode_mismatch');
                    presetContent = { ...presetContent, content: homeComputerContent(fundedPreset ? { ...chosen.v, funding: fundedPreset.funding } : chosen.v, homeStart.provider.launch) };
                }
                const presetContentOverride = escrowCopy ? { content: presetContent.content } : homeCreation ? undefined : requestedOverride;
                // The reviewed Machine policy owns the lifetime of its shared-kept Session guest.
                const sharedKeptRetention = params.machinePolicySandbox && (request.reuseIdle || params.workflowRunControllerId)
                    && review.retention?.kind === 'until-delete' ? review.retention : undefined;
                // New Session can review a different policy for this computer. Scheduled starts
                // use the preset, and an admitted delegate cannot replace its custodian's rule.
                const reviewedSessionPolicy = request.continuationPresent && !params.workflowRoot && !params.workflowRunControllerId
                    && !crossAccount && !selected.delegated && selected.preset.owner.kind === 'account'
                    && selected.preset.owner.accountId === params.requesterAccountId ? review : undefined;
                const configuredRetention = sharedKeptRetention ?? reviewedSessionPolicy?.retention ?? selected.preset.retention
                    ?? (selected.delegated ? request.presetPolicy?.retention : review.retention ?? request.presetPolicy?.retention);
                // The hosted sweep consumes the retention admitted on the Machine.
                // What a person chose for this computer comes before the Preset's own quiet stop.
                const projectedRetention = params.hostedPreset || homeCreation || brokerRental
                    ? resolveHomeMadeMachineRetentionV1(configuredRetention, params.hostedPreset || reuse || !configuredRetention ? selected.preset.stopWhenQuiet : undefined)
                    : configuredRetention;
                const projectedWake = reviewedSessionPolicy?.wakeOnAcceptedMessage ?? selected.preset.wakeOnAcceptedMessage
                    ?? (selected.delegated ? request.presetPolicy?.wakeOnAcceptedMessage : review.wakeOnAcceptedMessage ?? request.presetPolicy?.wakeOnAcceptedMessage)
                    ?? ((params.hostedPreset || homeCreation || brokerRental) && projectedRetention !== undefined ? isMachineRetainedWakeEligibleV1(projectedRetention) : undefined);
                const { retention, wakeOnAcceptedMessage } = requirePresetAcquirePolicy(projectedRetention, projectedWake, selected.delegated);
                if (selected.delegated && ((review.retention !== undefined && !sameManagedInput(review.retention, retention))
                    || (review.wakeOnAcceptedMessage !== undefined && review.wakeOnAcceptedMessage !== wakeOnAcceptedMessage))) {
                    throw new ManagedMachineError('permission_denied');
                }
                if (request.presetPolicy && (!sameManagedInput(request.presetPolicy.retention, retention)
                    || request.presetPolicy.wakeOnAcceptedMessage !== wakeOnAcceptedMessage)) throw new ManagedMachineError('permission_denied');
                if (restrictedTeamWorkflowPreset) {
                    const activeRun = { state: { notIn: [...AUTOMATION_RUN_RELEASED_STATES] } };
                    const idle = await findReusableManagedRequesterTargetInTx(tx, {
                        homeId: review.homeId, custodianAccountId: selected.custodianAccountId,
                        controller, presetId: preset.id, presetConfigurationRevision: preset.configurationRevision,
                        requesterAccountId: params.requesterAccountId, pressedWorkflow: activeRun,
                    });
                    if (idle) return { machine: { ...projectManagedMachineOpaque(idle), creationRequestId: idle.admittedActionRequestId },
                        presetContent: readManagedOpaquePresetContent(idle), replayed: true };
                    if (!await hasMachinePresetAcquireCapacityInTx(tx, { homeId: review.homeId,
                        id: preset.id, maximum: selected.preset.simultaneousLimit?.maximum ?? null })) {
                        throw new ManagedMachineError('preset_limit_reached');
                    }
                }
                if (request.reuseIdle && !workflowComputer) {
                    if (retention.kind !== 'until-delete' || request.input.creationScopeRetention) throw new ManagedMachineError('invalid_request');
                    // Selection is optimistic. Session birth locks this exact row and
                    // excludes an incumbent nonarchived Session before guest execution.
                    // A never-born resource remains owned by its creating request's Retry.
                    const idle = await findReusableManagedRequesterTargetInTx(tx, {
                        homeId: review.homeId, custodianAccountId: selected.custodianAccountId,
                        controller: controller!, presetId: preset.id,
                        presetConfigurationRevision: preset.configurationRevision,
                        requesterAccountId: params.requesterAccountId,
                    });
                    if (idle) {
                        const { resourceBoundSessionEnded, ...admission } = readManagedAdmissionState(idle.admittedInput);
                        if (resourceBoundSessionEnded) {
                            await tx.managedMachine.update({ where: { id: idle.id }, data: { admittedInput: admission }, select: { id: true } });
                            await publishManagedMachinePolicyChangeInTx(tx, idle, [params.requesterAccountId]);
                        }
                        return { machine: projectManagedMachineOpaque(idle),
                            presetContent: readManagedOpaquePresetContent(idle), replayed: true };
                    }
                    if (!await hasMachinePresetAcquireCapacityInTx(tx, { homeId: review.homeId,
                        id: preset.id, maximum: selected.preset.simultaneousLimit?.maximum ?? null })) {
                        throw new ManagedMachineError('preset_limit_reached');
                    }
                }
                if (machinePoolId && !keepReady) await requireMachinePoolPresetPlaceInTx(tx, { accountId: params.requesterAccountId,
                    poolId: machinePoolId, presetId: preset.id });
                if (params.hostedPreset || homeCreation || brokerRental) {
                    if (requester?.status !== 'active') throw new ManagedMachineError('permission_denied');
                    await acceptHostedTermsOptInInTx(tx, { accountId: params.requesterAccountId, context: 'cloud_machine', env: process.env });
                }
                if (scheduled) await requireScheduledManagedPresetEnrollmentInTx(tx, {
                    custodianAccountId: selected.custodianAccountId, enrollmentAccountId: params.requesterAccountId,
                });
                const creationScopeRetention = workflowComputer
                    ? workflowComputer.effect === 'keep' ? undefined : { effect: workflowComputer.effect, source: {
                        kind: 'run' as const, source: { kind: 'workflow_run' as const, runId: workflowComputer.runId },
                    } }
                    : request.input.creationScopeRetention;
                const admittedInput = { ...projectAdmittedInput(preset.revision),
                    ...(ownControllerStart && !selected.delegated && selected.preset.owner.kind === 'account'
                        && selected.preset.owner.accountId === params.requesterAccountId && !homeProvided && !homeCreation
                        ? { controllerFullEnrollment: true as const } : {}),
                    ...(guestCli ? { guestCli } : {}),
                    enrollmentAccountId: params.requesterAccountId,
                    ...(workflowComputer ? { workflowRunId: workflowComputer.runId } : {}),
                    ...(creationScopeRetention ? { creationScopeRetention } : {}),
                    ...(params.requestEnvelopeDigest ? { requestEnvelopeDigest: params.requestEnvelopeDigest } : {}),
                    ...(presetContentOverride ? { presetContentOverride } : {}),
                    ...(homeCreation ? { homeCreation } : {}),
                    ...(homeFunding ? { homeFunding } : {}),
                };
                // The key it is made with, which the Home compares with later.
                const currentKey = hostedProviderSecretRef ? await tx.savedSecretResource.findUnique({
                    where: { id: hostedProviderSecretRef.resourceId }, select: { revision: true } }) : null;
                let row = await tx.managedMachine.create({ data: {
                    ...((privateAllocationId || brokerRentalManagedId) ? { id: privateAllocationId ?? brokerRentalManagedId } : {}),
                    homeId: review.homeId, custodianAccountId: selected.custodianAccountId,
                    controllerMachineId: controller?.machineId ?? null, controllerInstallationId: controller?.installationId ?? null,
                    admittedActionRequestId: request.requestId, admittedInput,
                    presetId: preset.id, presetRevision: preset.revision, presetConfigurationRevision: preset.configurationRevision,
                    presetSetupRevision: preset.setupRevision,
                    ...(machinePoolId ? { machinePoolId } : {}),
                    // The historical column is non-null; its value is an
                    // opaque envelope, never a launch snapshot.
                    launch: storeOpaquePresetLaunch({
                        contentEncryptionMode: selected.preset.contentEncryptionMode,
                        ...presetContent,
                        ...(selected.preset.controllerPoolId ? { controllerPoolId: selected.preset.controllerPoolId } : {}),
                    }),
                    ...(hostedProviderSecretRef ? { bootstrapCredentialRef: { kind: 'shared_resource', ...hostedProviderSecretRef,
                        ...(currentKey ? { resourceRevision: currentKey.revision } : {}) } } : {}),
                    retention, wakeOnAcceptedMessage,
                } });
                if (claim) {
                    const linked = await tx.automationRun.updateMany({
                        where: { ...claim, managedCreationId: null }, data: { managedCreationId: row.id },
                    });
                    if (linked.count !== 1) throw new ManagedMachineError('permission_denied');
                    await bindManagedCreationScopeRetentionInTx(tx, row, { kind: 'run', source: { kind: 'workflow_run', runId: request.requestId } });
                }
                if (params.hostedPreset && workflowComputer) {
                    const linked = await tx.automationRun.updateMany({
                        where: { id: workflowComputer.runId, accountId: params.requesterAccountId, state: 'queued',
                            managedCreationId: null, claimedByMachineId: null, assignments: { none: {} } },
                        data: { managedCreationId: row.id },
                    });
                    if (linked.count !== 1) throw new ManagedMachineError('request_conflict');
                }
                // A pressed Home rental can belong to a Pool, but Restricted enrollment cannot take its later work.
                if (!params.hostedPreset && (runStart || (reuse && !restrictedTeamWorkflowPreset || (machinePoolId && !homeFunding && !scheduled)) && !request.continuationPresent && !plainHomeCreation?.agentStart)
                    && (await readManagedEnrollmentAccessInTx(tx, row)).accessClass !== 'full') throw new ManagedMachineError('full_access_required');
                if (homeStart) await reserveHomeComputerInTx(tx, row.id, homeStart);
                if (escrowCopy) {
                    const copyDataKey = decodeBase64(escrowCopy.copyDataKey);
                    try {
                        row = await tx.managedMachine.update({ where: { id: row.id }, data: {
                            admittedInput: { ...admittedInput, hostedTeardownCopyDataKeySealed: sealHostedTeardownCopyDataKey(row, copyDataKey),
                                ...(escrowCopy.hostedWakeCredential ? { hostedWakeCredentialSealed: sealMadeComputerCredential(row, escrowCopy.hostedWakeCredential) } : {}) },
                        } });
                    } finally {
                        copyDataKey.fill(0);
                    }
                }
                await invalidateManagedMachineInTx(tx, row);
                if (homeCreation) afterTx(tx, () => emitHostedPresetWake({ kind: 'run', runId: request.requestId }));
                const machine = projectManagedMachineOpaque(row);
                return { machine, presetContent,
                    ...(presetContentOverride ? { presetContentOverride } : {}),
                    replayed: false };
            }
            let launch: ValidatedLaunchSnapshotV1;
            let declaration: ManagedDeclaration;
            launch = request.input.selection.launch;
            // The attached guest's read-only native roles already spent the selected
            // credential through custody. Home uses the declared schemas and binds
            // the row here without the enrolled launch/credential read under lock.
            const qualified = attaching ? attachmentDeclaration
                : (await validateManagedLaunchInTx(tx, { accountId: params.requesterAccountId, authentication: params.authentication },
                    { homeId: review.homeId, controller: review.controller, launch }, request.input.reviewedFacts, projection?.declarationBodies)).declaration;
            if (!qualified) {
                // Native preparation can finish before the controller's declaration claim reaches Home.
                throw new ManagedMachineError(attaching ? 'provider_unavailable' : 'invalid_request');
            }
            if (qualified.schemaVersion !== launch.schemaVersion) throw new ManagedMachineError('invalid_request');
            declaration = qualified;
            if (attaching !== isMachineProvisionerWorkspaceAttachmentV1(declaration.provisioner, launch.choices)) {
                throw new ManagedMachineError('invalid_request');
            }
            if (!review.controller && request.input.reviewedFacts?.provisioner?.id !== launch.provider.localId) throw new ManagedMachineError('invalid_request');
            const parsedFacts = attaching || request.input.reviewedFacts === undefined ? undefined
                : createManagedConfigurationFactsV1Schema(createPluginJsonSchemaZodValueAdapter(declaration.launchSchema)).safeParse(request.input.reviewedFacts);
            if (parsedFacts && !parsedFacts.success) throw new ManagedMachineError("invalid_request");
            // Retained native authority comes from admission's declaration, not requester presentation facts.
            const reviewedFacts = parsedFacts?.success ? { ...parsedFacts.data, provisioner: declaration.provisioner,
                ...(review.controller ? { retentionCapabilities: declaration.retention, billing: declaration.billing } : {}) } : undefined;
            const policy = attaching ? { retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: false }
                : qualifyManagedAcquisitionPolicy(review, declaration, reviewedFacts?.retentionCapabilities);
            const scopeChoice = request.input.creationScopeRetention;
            if (scopeChoice && !resolveMachineRetentionNativeIntentV1(scopeChoice.effect, declaration.retention.supportedIntents)) {
                throw new ManagedMachineError('invalid_request');
            }
            const creationScopeRetention = scopeChoice ? { ...scopeChoice,
                ...(policy.retention.kind === 'unused' && policy.retention.afterMs > 0 ? { afterMs: policy.retention.afterMs } : {}) } : undefined;
            if (reviewedFacts && (!sameManagedInput(reviewedFacts.launch, launch)
                || !sameManagedInput(reviewedFacts.controller, review.controller)
                || !sameManagedInput(reviewedFacts.retention, policy.retention)
                || reviewedFacts.wakeOnAcceptedMessage !== policy.wakeOnAcceptedMessage
                || reviewedFacts.preset !== undefined)) {
                throw new ManagedMachineError("invalid_request");
            }
            const candidate = {
                id: prepared ? managedWorkspaceAttachmentIdV1(review.homeId, params.custodianAccountId, request.requestId) : "admission",
                homeId: review.homeId, custodianAccountId: params.custodianAccountId,
                enrollmentAccountId: params.requesterAccountId,
                launch, controller: review.controller,
                enrollmentIdentity: request.input.enrollmentIdentity,
                allocation: prepared ? 'bound' : 'unsubmitted', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 0,
                ...(prepared ? { resource: prepared.resource, workspaceAttachment: prepared.platform } : {}),
                retention: policy.retention, wakeOnAcceptedMessage: policy.wakeOnAcceptedMessage,
                ...(reviewedFacts ? { reviewedFacts } : {}),
                ...(hasOneOffSetup ? { machineSetup: { setup: {}, state: 'pending' as const } } : {}),
            };
            const declared = createManagedMachineDeclaredSchema(declaration.launchSchema, declaration.resourceSchema);
            const parsed = declared.safeParse(candidate);
            if (!parsed.success) {
                if (prepared) throw new ManagedMachineError('resource_mismatch');
                throw parsed.error;
            }
            const canonical = ManagedMachineFullV1Schema.parse(parsed.data);
            const identityPaths = declaration.provisioner.workspaceAttachment?.resourceIdentityPaths;
            if (prepared && identityPaths && canonical.controller) {
                const resourceIdentity = identityPaths.map(path => {
                    const value = readInputPath(prepared.resource.value, path);
                    if (!(typeof value === 'string' && value.length > 0) && typeof value !== 'number') {
                        throw new ManagedMachineError('resource_mismatch');
                    }
                    return { resource: jsonPathEquals(['value', ...path.split('.')], value) };
                });
                // Native custody proved this workspace anew. Reuse only an active attachment
                // of the same origin and credential selection, under the Account publication lock.
                const retained = await tx.managedMachine.findMany({ where: {
                    homeId: canonical.homeId, custodianAccountId: canonical.custodianAccountId,
                    controllerMachineId: canonical.controller.machineId,
                    controllerInstallationId: canonical.controller.installationId,
                    presetId: null, allocation: 'bound', creationState: 'active', archivedAt: null,
                    AND: [
                        { resource: jsonPathEquals(['contributionRef', 'pluginId'], launch.provider.pluginId) },
                        { resource: jsonPathEquals(['contributionRef', 'localId'], launch.provider.localId) },
                        { resource: jsonPathEquals(['schemaVersion'], launch.schemaVersion) },
                        ...resourceIdentity,
                    ],
                }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
                for (const row of retained) {
                    if (readManagedEnrollmentAccountId(row) !== params.requesterAccountId
                        || !readManagedAdmissionState(row.admittedInput).workspaceAttachment) continue;
                    const machine = projectManagedMachineFull(row);
                    if (sameManagedInput(machine.launch.credentials ?? [], launch.credentials ?? [])) return { machine, replayed: true };
                }
            }
            const row = await tx.managedMachine.create({ data: {
                ...(prepared ? { id: canonical.id } : {}),
                homeId: canonical.homeId, custodianAccountId: canonical.custodianAccountId,
                controllerMachineId: canonical.controller?.machineId ?? null, controllerInstallationId: canonical.controller?.installationId ?? null,
                admittedActionRequestId: request.requestId, admittedInput: { ...projectAdmittedInput(),
                    ...(ownControllerStart ? { controllerFullEnrollment: true as const } : {}),
                    ...(guestCli ? { guestCli } : {}),
                    ...(!canonical.reviewedFacts ? { acquireProvisioner: {
                        provisioner: declaration.provisioner, accountAcquire: declaration.accountAcquire,
                    } } : {}),
                    enrollmentAccountId: params.requesterAccountId,
                    ...(creationScopeRetention ? { creationScopeRetention } : {}),
                    ...(params.requestEnvelopeDigest ? { requestEnvelopeDigest: params.requestEnvelopeDigest } : {}),
                    ...(canonical.workspaceAttachment ? { workspaceAttachment: canonical.workspaceAttachment } : {}),
                    },
                launch: canonical.launch, retention: canonical.retention, wakeOnAcceptedMessage: canonical.wakeOnAcceptedMessage,
                ...(canonical.resource ? { allocation: 'bound', resource: canonical.resource } : {}),
                ...(canonical.reviewedFacts ? { reviewedFacts: canonical.reviewedFacts } : {}),
                ...(canonical.machineSetup ? { machineSetup: canonical.machineSetup } : {}),
            } });
            await invalidateManagedMachineInTx(tx, row);
            const machine = projectManagedMachineFull(row);
            return { machine, replayed: false };
        };
        if (brokerRental && params.brokerRentalPress) {
            transactionStarted = true;
            await submitManagedBrokerRental({ job: brokerRental, homeId: review.homeId, accountId: params.requesterAccountId,
                requestId: request.requestId, signal: params.brokerRentalPress.signal,
                admitInTx: async (tx, managedId) => { await execute(tx, managedId); } });
            const result = await replay();
            return { ...result, replayed: Boolean(retained) };
        }
        const callerTransaction = scheduled?.tx ?? fundingTransaction;
        if (callerTransaction) {
            transactionStarted = true;
            return await execute(callerTransaction);
        }
        // Entering this owner can submit a write even if Prisma later rejects its
        // COMMIT acknowledgement. Its rollback attempt may also fail silently.
        transactionStarted = true;
        try {
            return await inTx(execute, reservesHomeCompute ? sandboxReserveTx : { transactionClass: 'managed-machine-acquire' });
        }
        catch (error) {
            reportRefusedComputeSpendingLimit(review.homeId, error);
            // A concurrent retry may win the database correlation. Readmit the
            // retained canonical input through the same read-only replay owner.
            if (!isPrismaUniqueConstraintError(error)) throw error;
            const existing = await db.managedMachine.findUnique({ where: { homeId_admittedActionRequestId: { homeId: review.homeId, admittedActionRequestId: request.requestId } } });
            if (!existing) throw error;
            return await replay();
        }
    } catch (error) {
        // Preserve the transaction/domain error owners and their proven rollback
        // classifications. Only this pre-write path adds admission evidence.
        if (transactionStarted || error instanceof ManagedMachineError || error instanceof ManagedBrokerRentalRefusal) throw error;
        throw new ExternalActionAdmissionUnexpectedError(error, false);
    }
}
