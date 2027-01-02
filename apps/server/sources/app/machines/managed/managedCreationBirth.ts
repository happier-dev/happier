import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { buildManagedSessionBirthProofPayloadV1, type ManagedSessionBirthProofV1, type SessionManagedCreationV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { SESSION_MANAGED_TARGET_BUSY_CODE } from '@happier-dev/protocol/spawnSession';
import { afterTx, type Tx } from '@/storage/inTx';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import type { Prisma } from '@prisma/client';
import { admitsManagedTargetInTx, cancelManagedCreationInTx, isManagedMachineCreator } from './managedRead';
import type { ManagedMachineBirthSourceV1 } from '@happier-dev/protocol/machines/managed/birthSourceV1';
import { publishPresetSessionUse } from './machinePresetService';
import { readHeldRunStart, readManagedAdmissionState, readManagedBrokerRental, invalidateManagedMachineInTx, lockManagedCreationResourceInTx, publishManagedMachinePolicyChangeInTx,
    type StoredManagedMachine, isCurrentMachineManagedEnrollment, ManagedMachineError, readManagedCurrentRequestId, readManagedEnrollmentAccountId, readManagedController, resolveManagedMachineRoleInTx, sameManagedInput } from './managedRows';

/** Optimistic shared selection lost to an incumbent birth; the caller may acquire again. */
export class ManagedCreationBusyError extends Error {
    constructor() { super(SESSION_MANAGED_TARGET_BUSY_CODE); this.name = 'ManagedCreationBusyError'; }
}

/** Call only while holding the resource lock through the containing Session write. */
async function requireVacantManagedSessionTargetInTx(tx: Tx, managedId: string, restoringSessionId?: string): Promise<void> {
    const incumbent = await tx.session.findFirst({
        where: { managedCreationId: managedId, archivedAt: null, ...(restoringSessionId ? { id: { not: restoringSessionId } } : {}) },
        select: { id: true },
    });
    if (incumbent) throw new ManagedCreationBusyError();
}

/** Fresh Session/Run birth binds the admitted creator or controller access to the exact guest. */
export async function validateManagedCreationBirthInTx(tx: Tx, input: Readonly<{
    accountId: string;
    birth: SessionManagedCreationV1;
    executionMachineId?: string;
    workflowRunId?: string;
    inPlace?: Readonly<{ machineId: string; installationId: string; custodianAccountId: string }> | null;
    signedCommitter?: Readonly<{ machineId: string; installationId: string; custodianAccountId: string }>;
}>): Promise<StoredManagedMachine | false> {
    const { birth, signedCommitter } = input;
    let resource: StoredManagedMachine | null;
    if (input.inPlace) {
        // In-place birth always locks this row through the containing Session-create commit;
        // lock before reading so ManagedMachine is fetched once instead of twice.
        await lockManagedCreationResourceInTx(tx, birth.managedId);
        resource = await tx.managedMachine.findUnique({ where: { id: birth.managedId } });
    } else {
        resource = await tx.managedMachine.findUnique({ where: { id: birth.managedId } });
        if (resource && readManagedAdmissionState(resource.admittedInput).acquisitionMode === 'resource-bound') {
            // The same row is locked through the containing Session-create commit.
            // Re-read current lifecycle facts after waiting for a prior birth/writer.
            await lockManagedCreationResourceInTx(tx, resource.id);
            resource = await tx.managedMachine.findUnique({ where: { id: resource.id } });
        }
    }
    if (!resource || resource.homeId !== birth.homeId
        || birth.homeId !== await readCurrentServerIdentityId(process.env, tx)
        || !sameManagedInput(readManagedController(resource), birth.controller)
        || resource.creationState !== 'active' || resource.allocation !== 'bound'
        || resource.archivedAt !== null) return false;
    const admission = readManagedAdmissionState(resource.admittedInput);
    if (input.workflowRunId !== undefined && admission.workflowRunId === input.workflowRunId
        && admission.creationScopeRetention?.endedAt !== undefined) return false;
    if (input.inPlace !== undefined) {
        const installation = input.inPlace;
        if (!installation || resource.desired === 'delete' || resource.custodianAccountId !== installation.custodianAccountId
            || (input.executionMachineId !== undefined && input.executionMachineId !== installation.machineId)
            || resource.controllerMachineId !== installation.machineId || resource.controllerInstallationId !== installation.installationId
            || !await admitsManagedTargetInTx(tx, resource, { requesterAccountId: input.accountId })) return false;
        // Explicit reuse keeps the retained workspace and its original lifecycle source.
        return resource;
    }
    const creator = isManagedMachineCreator(resource, input.accountId);
    if (admission.acquisitionMode === 'resource-bound') {
        // Acquisition already admitted custody: a Can-use member's guest keeps the controller's Account
        // as custodian and records the member as its requester, so the birth belongs to that requester.
        if (!creator || !resource.controllerMachineId
            || input.executionMachineId !== undefined && resource.controllerMachineId !== input.executionMachineId
            || signedCommitter && (resource.controllerMachineId !== signedCommitter.machineId
                || resource.controllerInstallationId !== signedCommitter.installationId
                || resource.custodianAccountId !== signedCommitter.custodianAccountId)) return false;
        await requireVacantManagedSessionTargetInTx(tx, resource.id);
        return resource;
    }
    if (!resource.enrolledMachineId
        || input.executionMachineId !== undefined && resource.enrolledMachineId !== input.executionMachineId
        || signedCommitter && (resource.enrolledMachineId !== signedCommitter.machineId
            || readManagedEnrollmentAccountId(resource) !== signedCommitter.custodianAccountId)) return false;
    // The scope choice belongs to the admitted creator's birth, never to a
    // controller recipient's broader ability to create an ordinary Session.
    if (admission.creationScopeRetention && !creator) return false;
    return creator || await resolveManagedMachineRoleInTx(tx, resource, input.accountId) ? resource : false;
}


/** Authenticate the installation once and reuse it for both launch placement and preset usage. */
export async function readSignedSessionBirthInTx(tx: Tx, accountId: string,
    input: ManagedSessionBirthProofV1 & { body: unknown }): Promise<Readonly<{
        machineId: string;
        installationId: string;
        custodianAccountId: string;
        preset: Pick<StoredManagedMachine, 'id' | 'homeId' | 'presetId' | 'admittedInput'> | null;
    }> | null> {
    const machine = await tx.machine.findUnique({
        where: { id: input.machineId },
        select: {
            accountId: true, revokedAt: true, replacedByMachineId: true, installationId: true, installationMlDsa65PublicKey: true,
            managedResource: { select: { id: true, homeId: true, presetId: true, admittedInput: true,
                custodianAccountId: true, archivedAt: true, allocation: true, creationState: true } },
        },
    });
    if (!machine?.installationId || !machine.installationMlDsa65PublicKey || machine.revokedAt || machine.replacedByMachineId) return null;
    const payload = buildManagedSessionBirthProofPayloadV1({ accountId, machineId: input.machineId,
        installationId: machine.installationId, body: input.body });
    if (!verifyMachineInstallationProof({ payload, proof: input.proof, publicKey: machine.installationMlDsa65PublicKey })) return null;
    const row = machine.managedResource;
    const preset = row?.presetId && row.archivedAt === null && row.allocation === 'bound' && row.creationState === 'active'
        && isCurrentMachineManagedEnrollment(row, machine, await readCurrentServerIdentityId(process.env, tx)) ? row : null;
    return { machineId: input.machineId, installationId: machine.installationId, custodianAccountId: machine.accountId, preset };
}

/** A Home-made computer owes its press nothing more: it is set up and its Session or Run exists, or `errorCode` says why not. */
export async function settleManagedHomeCreationInTx(tx: Tx, managedId: string, errorCode?: string, expectedRequestId?: string,
    expectedCreationRequestId?: string): Promise<void> {
    await lockManagedCreationResourceInTx(tx, managedId);
    const row = await tx.managedMachine.findUniqueOrThrow({ where: { id: managedId } });
    if (expectedRequestId !== undefined && readManagedCurrentRequestId(row) !== expectedRequestId) {
        throw new ManagedMachineError('intent_changed');
    }
    if (expectedCreationRequestId !== undefined && row.admittedActionRequestId !== expectedCreationRequestId) {
        throw new ManagedMachineError('request_conflict');
    }
    await settleManagedHomeCreationRowInTx(tx, row, errorCode);
}

async function settleManagedHomeCreationRowInTx(tx: Tx, row: StoredManagedMachine, errorCode?: string): Promise<void> {
    const { homeCreation, ...admitted } = readManagedAdmissionState(row.admittedInput);
    if (homeCreation?.errorCode === 'creation_canceled') return;
    const settled = await tx.managedMachine.update({ where: { id: row.id }, data: {
        // One made for a Run is the Preset's from now on, like those the Home makes for its own Runs.
        admittedInput: { ...admitted, ...(errorCode ? { homeCreation: { errorCode, ...(readHeldRunStart(homeCreation?.agentStart) ? { agentStart: homeCreation?.agentStart } : {}) } }
            : admitted.computeInput && 'reuse' in admitted.computeInput ? {} : { homeCreation: {} }) },
    } });
    await invalidateManagedMachineInTx(tx, settled);
}

/** A held press and its Run admission share the same commit boundary as Stop. */
export async function settleHeldRunStartInTx(tx: Tx, machineId: string, runId: string,
    continuation?: Readonly<{ managedId: string; creationRequestId: string }>): Promise<boolean> {
    const resource = await tx.managedMachine.findUnique({ where: { enrolledMachineId: machineId }, select: { id: true, admittedInput: true } });
    if (!resource) return !continuation;
    if (continuation ? continuation.managedId !== resource.id
        : readHeldRunStart(readManagedAdmissionState(resource.admittedInput).homeCreation?.agentStart)?.workflowRun.runId !== runId) {
        return !continuation;
    }
    await lockManagedCreationResourceInTx(tx, resource.id);
    const row = await tx.managedMachine.findUniqueOrThrow({ where: { id: resource.id } });
    const { homeCreation } = readManagedAdmissionState(row.admittedInput);
    if (row.enrolledMachineId !== machineId || (continuation && row.admittedActionRequestId !== continuation.creationRequestId)
        || readHeldRunStart(homeCreation?.agentStart)?.workflowRun.runId !== runId) return false;
    if (homeCreation?.errorCode === 'creation_canceled') return false;
    await settleManagedHomeCreationRowInTx(tx, row);
    return true;
}

/** Usage belongs to the retained allocation and advances only with a committed fresh Session. */
export async function recordManagedPresetSessionBirthInTx(tx: Tx,
    row: Pick<StoredManagedMachine, 'id' | 'homeId' | 'presetId' | 'admittedInput'>, createdAt: Date): Promise<void> {
    const { presetId, homeId } = row;
    if (!presetId) return;
    const advanced = await tx.managedMachine.updateMany({
        where: { id: row.id, OR: [{ lastSessionStartedAt: null }, { lastSessionStartedAt: { lt: createdAt } }] },
        data: { lastSessionStartedAt: createdAt },
    });
    if (advanced.count) afterTx(tx, () => publishPresetSessionUse({ homeId, presetId }));
}

/** The successful birth admission supplies its exact resource; do not re-authorize it. */
export async function bindManagedCreationScopeRetentionInTx(tx: Tx, row: StoredManagedMachine, source: ManagedMachineBirthSourceV1): Promise<void> {
    const admission = readManagedAdmissionState(row.admittedInput);
    const scope = admission.creationScopeRetention;
    if (scope && !scope.source) {
        await tx.managedMachine.update({ where: { id: row.id }, data: {
            admittedInput: { ...admission, creationScopeRetention: { ...scope, source } },
        }, select: { id: true } });
        await invalidateManagedMachineInTx(tx, row);
    }
    // This birth names the creation, so it is the one the press asked for.
    if (admission.homeCreation?.pending) await settleManagedHomeCreationInTx(tx, row.id);
}

/** A Broker makes a computer for one Run. It has no other work, so it is not needed once the person stops that Run. */
export async function hasOwnBrokerComputerInTx(tx: Tx, run: Readonly<{ id: string; managedCreationId: string | null }>): Promise<boolean> {
    if (!run.managedCreationId) return false;
    const row = await tx.managedMachine.findUnique({ where: { id: run.managedCreationId },
        select: { admittedActionRequestId: true, admittedInput: true } });
    return row?.admittedActionRequestId === run.id && readManagedAdmissionState(row.admittedInput).privateProvisionBroker !== undefined;
}

type ScheduledManagedCreationAccounts = Readonly<{ custodianAccountId: string } | { requesterAccountId: string }>;

function scheduledManagedCreationRunOriginWhere(accounts: ScheduledManagedCreationAccounts): Prisma.AutomationRunWhereInput {
    const delegated = 'custodianAccountId' in accounts ? { accountId: { not: accounts.custodianAccountId } }
        : { accountId: accounts.requesterAccountId, managedCreation: { is: { custodianAccountId: { not: accounts.requesterAccountId } } } };
    return {
        originKind: 'automation',
        OR: [
            { triggerId: { not: null } },
            { causeKind: 'manual', causeInvokedByOwner: true,
                admittedPresetPlacement: jsonPathEquals(['kind'], 'controller'), ...delegated },
        ],
    };
}

export function scheduledManagedCreationRunWhere(accounts: ScheduledManagedCreationAccounts): Prisma.AutomationRunWhereInput {
    return {
        ...scheduledManagedCreationRunOriginWhere(accounts),
        state: 'queued',
        claimedByMachineId: null,
        assignments: { none: {} },
    };
}

/** Follow the existing allocation link. This read never opens the starter's Workflow. */
export function readScheduledManagedCreationRunInTx(tx: Pick<Tx, 'automationRun'>, row: StoredManagedMachine,
    options?: Readonly<{ afterEnrollment?: true } | { ended: true }>) {
    return tx.automationRun.findFirst({
        where: {
            ...(options && 'ended' in options
                ? { ...scheduledManagedCreationRunOriginWhere(row), finishedAt: { not: null } }
                : options?.afterEnrollment && row.enrolledMachineId ? scheduledManagedCreationRunOriginWhere(row)
                : scheduledManagedCreationRunWhere(row)),
            id: row.admittedActionRequestId,
            managedCreationId: row.id,
            accountId: readManagedEnrollmentAccountId(row),
        },
        select: { id: true, accountId: true, automationId: true, triggerId: true, workflowCustodyState: true },
    });
}

/** Release workers acquired for this parent, including allocations that have not enrolled. */
export async function endWorkflowPoolManagedCreationScopesInTx(tx: Tx, input: Readonly<{
    runId: string; accountId: string; rootManagedId: string | null; endedAt: number; pendingOnly?: true;
}>): Promise<void> {
    const source = { kind: 'run' as const, source: { kind: 'workflow_run' as const, runId: input.runId } };
    const workers = await tx.managedMachine.findMany({
        where: {
            ...(input.rootManagedId ? { id: { not: input.rootManagedId } } : {}),
            custodianAccountId: input.accountId,
            archivedAt: null,
            creationState: 'active',
            machinePoolId: { not: null },
            admittedInput: jsonPathEquals(['workflowRunId'], input.runId),
        },
        orderBy: { id: 'asc' },
        select: { id: true },
    });
    for (const worker of workers) {
        await applyManagedCreationScopeEndInTx(tx, {
            managedId: worker.id, accountId: input.accountId, source, endedAt: input.endedAt,
            endPoolWorker: input.pendingOnly ? 'pending' : 'all',
        });
    }
}

/** Session/Run owners emit or withdraw their end; submitted native effects retain their settlement owner. */
export async function applyManagedCreationScopeEndInTx(tx: Tx, input: Readonly<{
    managedId: string | null; accountId: string; source: ManagedMachineBirthSourceV1; endedAt: number | null;
    accountErasure?: boolean;
    cancelled?: boolean;
    onlyWorkflowBirth?: true;
    endPoolWorker?: 'pending' | 'all';
    failedBeforeStart?: boolean;
    refusedStart?: Readonly<{ homeId: string; publisherMachineId: string; manualBrokerRental?: true }>;
}>): Promise<true | void> {
    if (!input.managedId) return;
    // Serialize the admission write with birth and merge in any earlier controller update.
    await lockManagedCreationResourceInTx(tx, input.managedId);
    const row = await tx.managedMachine.findUnique({ where: { id: input.managedId } });
    if (!row || row.creationState !== 'active' || row.archivedAt !== null) return;
    const { resourceBoundSessionEnded, ...admission } = readManagedAdmissionState(row.admittedInput);
    if (input.source.kind === 'session' && input.endedAt === null && admission.acquisitionMode === 'resource-bound') {
        await requireVacantManagedSessionTargetInTx(tx, row.id, input.source.sessionId);
    }
    if (admission.enrollmentAccountId !== input.accountId) return;
    const ownsWorkflowBirth = input.source.kind === 'run' && input.source.source.kind === 'workflow_run'
        && admission.workflowRunId === input.source.source.runId;
    if (input.onlyWorkflowBirth && !ownsWorkflowBirth) return;
    if (input.endPoolWorker && (!ownsWorkflowBirth || !row.machinePoolId
        || (row.enrolledMachineId !== null && (input.endPoolWorker === 'pending'
            || !sameManagedInput(admission.creationScopeRetention?.source, input.source))))) return;
    // The guest may report a refusal even if its attempted birth carried an incomplete controller binding.
    // Only the allocation's exact admitted Run, enrollment Account and signed guest can end this way.
    const manualRental = input.refusedStart?.manualBrokerRental ? readManagedBrokerRental(admission) : undefined;
    const ownsManualRental = input.source.kind === 'run' && input.source.source.kind === 'workflow_run'
        && row.admittedActionRequestId === input.source.source.runId && row.allocation === 'bound'
        && manualRental?.press.request.operationId === input.source.source.runId
        && manualRental.input.workflow !== undefined && manualRental.input.retention.kind === 'run';
    if (input.refusedStart && (!(input.refusedStart.manualBrokerRental ? ownsManualRental : ownsWorkflowBirth)
        || row.homeId !== input.refusedStart.homeId || row.enrolledMachineId !== input.refusedStart.publisherMachineId)) return;
    if (input.endedAt !== null && ownsWorkflowBirth) {
        if ((input.cancelled || input.endPoolWorker) && row.enrolledMachineId === null) {
            await cancelManagedCreationInTx(tx, row, input.accountId, row.intentRevision, {});
            return true;
        }
        if (input.failedBeforeStart) return;
    }
    if (input.endedAt !== null && input.source.kind === 'run' && input.source.source.kind === 'workflow_run'
        && input.source.source.runId === row.admittedActionRequestId && row.enrolledMachineId === null
        && row.controllerMachineId !== null && row.custodianAccountId !== input.accountId
        && admission.acquisitionMode !== 'resource-bound'
        && await readScheduledManagedCreationRunInTx(tx, row, { ended: true })) {
        await cancelManagedCreationInTx(tx, row, input.accountId, row.intentRevision, {});
        return;
    }
    // A Broker's computer goes when the Run it was made for has ended.
    if (admission.privateProvisionBroker && input.source.kind === 'run' && row.enrolledMachineId !== null) {
        const machineId = row.enrolledMachineId;
        afterTx(tx, () => emitHostedPresetWake({ kind: 'machine', machineId }));
    }
    const scope = admission.creationScopeRetention ?? (ownsManualRental
        ? { source: input.source, effect: 'stop' as const, endedAt: undefined } : undefined);
    const release = input.source.kind === 'session' && input.endedAt !== null
        && admission.acquisitionMode === 'resource-bound' && row.custodianAccountId !== input.accountId
        && !resourceBoundSessionEnded
        && !await tx.automationRun.findFirst({ where: { id: row.admittedActionRequestId,
            managedCreationId: row.id, accountId: input.accountId }, select: { id: true } })
        && !await tx.session.findFirst({ where: { id: { not: input.source.sessionId },
            accountId: input.accountId, managedCreationId: row.id, archivedAt: null },
            select: { id: true } });
    const reopen = input.source.kind === 'session' && input.endedAt === null && resourceBoundSessionEnded;
    // Account erasure owns enrolled resource disposition and preserves the resource-bound release path.
    const changedScope = (!input.accountErasure || admission.acquisitionMode === 'resource-bound')
        && scope && sameManagedInput(scope.source, input.source)
        && (input.endedAt === null ? scope.endedAt !== undefined : scope.endedAt === undefined)
        ? scope : undefined;
    if (!release && !reopen && !changedScope) return input.cancelled && ownsWorkflowBirth ? true : undefined;
    const { endedAt: _previousEnd, ...retainedScope } = changedScope ?? {};
    await tx.managedMachine.update({ where: { id: row.id }, data: {
        ...(changedScope ? { intentRevision: { increment: 1 } } : {}),
        admittedInput: { ...admission, ...(!reopen && (release || resourceBoundSessionEnded) ? { resourceBoundSessionEnded: true } : {}),
            ...(changedScope ? { creationScopeRetention: { ...retainedScope,
                ...(input.endedAt === null ? {} : { endedAt: input.endedAt }) } } : {}) },
    }, select: { id: true } });
    if (changedScope) {
        await invalidateManagedMachineInTx(tx, row);
        if (row.enrolledMachineId && row.controllerMachineId === null) {
            const machineId = row.enrolledMachineId;
            afterTx(tx, () => emitHostedPresetWake({ kind: 'machine', machineId }));
        }
    } else await publishManagedMachinePolicyChangeInTx(tx, row, [input.accountId, row.custodianAccountId]);
    if (input.cancelled && ownsWorkflowBirth) return true;
}

/** Exact non-content birth lookup shared by the public read and retention edit admission. */
export async function readManagedCreationBirthInTx(tx: Tx, input: Readonly<{ accountId: string; managedId: string }>): Promise<Readonly<{ source: ManagedMachineBirthSourceV1; endedAt?: number }> | null> {
    const where = { accountId: input.accountId, managedCreationId: input.managedId };
    const runs = await tx.automationRun.findMany({ where, select: { id: true, finishedAt: true }, take: 2 });
    if (runs.length === 1) return { source: { kind: 'run' as const, source: { kind: 'workflow_run' as const, runId: runs[0]!.id } },
        ...(runs[0]!.finishedAt ? { endedAt: runs[0]!.finishedAt.getTime() } : {}) };
    const sessions = await tx.session.findMany({ where: { ...where, managedCreationInPlace: false },
        select: { id: true, archivedAt: true }, take: 2 });
    return sessions.length === 1 ? { source: { kind: 'session' as const, sessionId: sessions[0]!.id },
        ...(sessions[0]!.archivedAt ? { endedAt: sessions[0]!.archivedAt.getTime() } : {}) } : null;
}
