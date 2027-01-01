import type { ManagedControllerV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { ManagedWakeTargetV1 } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import { classifyMachineAvailabilityState, readMachineOnlineAvailabilityDiagnostic } from '@/app/machines/machineStateGuards';
import { lockMachinePresenceInTx } from '@/app/presence/persistMachinePresence';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { isManagedMachineObservedAsleep, isHomeRunManagedMachine, isStoredOpaquePresetMachine } from './managedMachineProjection';
import {
    hasBoundManagedLifecycle, readManagedAdmissionState, readManagedController, readManagedEnrollmentAccountId,
    readManagedLaunchReadableByHome, readManagedProjectionFactsInTx, readStoredOpaquePresetLaunch,
    sameManagedInput, type StoredManagedMachine,
} from './managedRows';

const managedWakeInstallationSelect = {
    id: true, accountId: true, installationId: true, installationMlDsa65PublicKey: true, accessClass: true,
    active: true, revokedAt: true, replacedByMachineId: true, kind: true,
} as const;

type WakeInstallation = Readonly<{
    id: string; accountId: string; installationId: string | null; installationMlDsa65PublicKey: Uint8Array | null;
    accessClass: string; active: boolean; revokedAt: Date | null; replacedByMachineId: string | null; kind: string;
}>;

export function isOnlineFullWakeInstallation(machine: WakeInstallation, accountId: string): boolean {
    return machine.accountId === accountId && machine.kind === 'persistent' && machine.accessClass === 'full'
        && !!machine.installationId && !!machine.installationMlDsa65PublicKey
        && classifyMachineAvailabilityState(machine) === 'available' && !readMachineOnlineAvailabilityDiagnostic(machine, true);
}

function canMoveSleepingManagedMachine(row: StoredManagedMachine): boolean {
    const observation = row.observation as { availability?: unknown; storage?: unknown } | null;
    const admission = readManagedAdmissionState(row.admittedInput);
    return row.archivedAt === null && row.creationState === 'active' && row.allocation === 'bound'
        && !!row.enrolledMachineId && hasBoundManagedLifecycle(row) && row.wakeOnAcceptedMessage
        && readManagedEnrollmentAccountId(row) === row.custodianAccountId
        && row.machinePoolId === null && !isHomeRunManagedMachine(row)
        && !admission.submittedEffect && (row.desired === 'stop' || row.desired === 'suspend')
        && observation?.availability === 'present' && observation.storage !== 'lost' && isManagedMachineObservedAsleep(row)
        && (!isStoredOpaquePresetMachine(row) || !readStoredOpaquePresetLaunch(row.launch).controllerPoolId);
}

async function readOfflineWakeManagerInTx(tx: Tx, row: StoredManagedMachine, claim = false) {
    const incumbent = readManagedController(row);
    if (!incumbent || !canMoveSleepingManagedMachine(row)) return undefined;
    const machine = claim ? await lockMachinePresenceInTx(tx, incumbent.machineId)
        : await tx.machine.findUnique({ where: { id: incumbent.machineId }, select: managedWakeInstallationSelect });
    return isOfflineWakeManager(row, incumbent, machine) ? incumbent : undefined;
}

function isOfflineWakeManager(row: StoredManagedMachine, incumbent: ManagedControllerV1,
    machine: Omit<WakeInstallation, 'accessClass' | 'installationMlDsa65PublicKey'> | null | undefined): boolean {
    return !!machine && machine.accountId === row.custodianAccountId && machine.installationId === incumbent.installationId
        && classifyMachineAvailabilityState(machine) === 'available' && !!readMachineOnlineAvailabilityDiagnostic(machine, true);
}

function wakeCandidate(row: StoredManagedMachine, incumbent: ManagedControllerV1, candidate: WakeInstallation) {
    if (!isOnlineFullWakeInstallation(candidate, row.custodianAccountId)
        || candidate.id === incumbent.machineId || candidate.id === row.enrolledMachineId) return [];
    const launch = readManagedLaunchReadableByHome(row);
    if (!launch && !(isStoredOpaquePresetMachine(row) && readStoredOpaquePresetLaunch(row.launch).content.t === 'encrypted')) return [];
    const controller = { machineId: candidate.id, installationId: candidate.installationId! };
    const declarationInput = launch && { homeId: row.homeId, custodianAccountId: row.custodianAccountId,
        controller, provider: launch.provider, schemaVersion: launch.schemaVersion };
    return [{ rowId: row.id, machineId: candidate.id, declarationInput }];
}

async function readEligibleWakeCandidatesInTx(tx: Tx, candidates: readonly ReturnType<typeof wakeCandidate>[number][]) {
    const declarations = await readManagedProjectionFactsInTx(tx, candidates.flatMap(candidate =>
        candidate.declarationInput ? [candidate.declarationInput] : []));
    return candidates.filter(({ declarationInput }) => {
        if (!declarationInput) return true;
        const declaration = declarations.declarationFor(declarationInput);
        return declaration?.schemaVersion === declarationInput.schemaVersion && declaration.billing.location === 'cloud'
            && !!declaration.actions.inspect && !!declaration.actions.power;
    });
}

export async function readManagedWakeTakeoverRecipientsInTx(tx: Tx, row: StoredManagedMachine): Promise<string[]> {
    const incumbent = await readOfflineWakeManagerInTx(tx, row);
    if (!incumbent) return [];
    const machines = await tx.machine.findMany({
        where: { accountId: row.custodianAccountId, kind: 'persistent', accessClass: 'full', active: true },
        select: managedWakeInstallationSelect,
    });
    const candidates = machines.flatMap(machine => wakeCandidate(row, incumbent, machine));
    return (await readEligibleWakeCandidatesInTx(tx, candidates)).map(candidate => candidate.machineId);
}

/** Only verified waiting inputs reach this batched read. */
export async function readManagedWakeOffersInTx(tx: Tx, rows: readonly StoredManagedMachine[], candidate: WakeInstallation) {
    const movable = rows.flatMap(row => {
        const incumbent = canMoveSleepingManagedMachine(row) && readManagedController(row);
        return incumbent ? [{ row, incumbent }] : [];
    });
    const incumbents = new Map<string, WakeInstallation>();
    for (const ids of portableQueryChunks({ values: [...new Set(movable.map(({ incumbent }) => incumbent.machineId))],
        bindingsPerValue: 1, fixedBindings: 1 })) {
        for (const machine of await tx.machine.findMany({ where: { id: { in: [...ids] } }, select: managedWakeInstallationSelect })) {
            incumbents.set(machine.id, machine);
        }
    }
    const candidates = movable.flatMap(({ row, incumbent }) => isOfflineWakeManager(row, incumbent, incumbents.get(incumbent.machineId))
        ? wakeCandidate(row, incumbent, candidate) : []);
    return new Set((await readEligibleWakeCandidatesInTx(tx, candidates)).map(offer => offer.rowId));
}

export function matchesManagedWakeTakeoverTarget(row: StoredManagedMachine, target: ManagedWakeTargetV1): boolean {
    return target.origin.kind === 'session-input' && target.homeId === row.homeId && target.managedId === row.id
        && target.enrolledMachineId === row.enrolledMachineId && target.expectedIntentRevision === row.intentRevision
        && !!target.controller && sameManagedInput(target.controller, readManagedController(row));
}

export async function canTakeManagedWakeInTx(tx: Tx, row: StoredManagedMachine, target: ManagedWakeTargetV1,
    controller: ManagedControllerV1, options: { candidate?: WakeInstallation; claim?: true } = {}): Promise<boolean> {
    if (!matchesManagedWakeTakeoverTarget(row, target)) return false;
    const incumbent = await readOfflineWakeManagerInTx(tx, row, options.claim);
    if (!incumbent) return false;
    if (options.claim) await lockMachinePresenceInTx(tx, controller.machineId);
    const installation = options.candidate ?? await tx.machine.findUnique({ where: { id: controller.machineId }, select: managedWakeInstallationSelect });
    if (!installation || installation.id !== controller.machineId || installation.installationId !== controller.installationId) return false;
    return (await readEligibleWakeCandidatesInTx(tx, wakeCandidate(row, incumbent, installation))).length > 0;
}
