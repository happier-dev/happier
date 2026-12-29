import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { MachineAutomaticRestartReportV1, MachineMaintenanceAdmissionV1 } from '@happier-dev/protocol/machines/maintenanceWindowV1';
import { recordMachineOutageNotice, reportMachineStartLimitInTx } from '@/app/activity/machineRestartNoticeOutages';
import { writeManagedComputerNoticeInTx } from '@/app/activity/writeManagedComputerNotice';
import { markAccountChanged, acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import { lockMachinePresenceInTx, type MachinePresenceRow } from '@/app/presence/persistMachinePresence';
import { cancelLocalAutomaticRestartDeadline, isMachinePresenceFresh, scheduleLocalAutomaticRestartDeadline } from '@/app/presence/timeout';
import { db } from '@/storage/db';
import { afterTx, inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { claimManagedRepairOccurrenceInTx, parseStoredMaintenancePolicy, readManagedRepairWindow } from './machineMaintenancePolicy';
import type { ManagedRepairSshResult } from './managed/runManagedRepairSsh';

const prefix = 'machine-automatic-restart:';
const returnWindowMs = 10 * 60_000;
// Some native readers derive boot time from whole-second uptime.
const bootTimeResolutionMs = 2_000;
const receiptSchema = z.strictObject({
    machineId: z.string(), accountId: z.string(), installationId: z.string(), operationId: z.string(),
    bootedAt: z.number().nullable(), dueAt: z.number(),
    repair: z.strictObject({
        kind: z.enum(['service', 'reboot']), setupId: z.string(),
        restartOutcome: z.enum(['service_active', 'service_failed', 'uncertain']).optional(),
        rebootCommandFinished: z.literal(true).optional(),
        explicit: z.literal(true).optional(),
        readyWhileRunning: z.literal(true).optional(),
    }).optional(),
});
export type AutomaticRestartReceipt = z.infer<typeof receiptSchema>;
export type ManagedRepairInstallation = Pick<AutomaticRestartReceipt, 'machineId' | 'accountId' | 'installationId'>;
type MaintenanceRefusal = Extract<MachineMaintenanceAdmissionV1, { admitted: false }>['reason'];
export type ManagedRepairAdmission = Readonly<{ ok: true; receipt: AutomaticRestartReceipt }> | Readonly<{
    ok: false;
    error: MaintenanceRefusal | 'machine_unavailable' | 'daemon_online' | 'repair_unavailable' | 'repair_in_progress' | 'service_failure_required';
}>;
type RepairAdmissionInput = Readonly<{
    source: ManagedRepairInstallation; setupId: string; atMs: number; automatic: boolean; signal: AbortSignal;
}>;
const accountPrefix = (accountId: string) => `${prefix}${encodeURIComponent(accountId)}:`;
const keyFor = (machine: Pick<ManagedRepairInstallation, 'accountId' | 'machineId'>) => `${accountPrefix(machine.accountId)}${machine.machineId}`;

function readReceipt(value: string | undefined): AutomaticRestartReceipt | null {
    if (!value) return null;
    try {
        const parsed = receiptSchema.safeParse(JSON.parse(value));
        return parsed.success ? parsed.data : null;
    } catch { return null; }
}

export async function* listAutomaticMachineRestartDeadlines(pageSize: number) {
    let after: string | undefined;
    while (true) {
        const rows: { key: string; value: string }[] = await db.simpleCache.findMany({
            where: { key: { startsWith: prefix, ...(after ? { gt: after } : {}) } },
            orderBy: { key: 'asc' }, take: pageSize, select: { key: true, value: true },
        });
        for (const { key, value } of rows) {
            const receipt = readReceipt(value);
            if (receipt && key === keyFor(receipt)) yield receipt;
        }
        if (rows.length < pageSize) return;
        after = rows.at(-1)?.key;
    }
}

export function eraseAutomaticMachineRestartsForAccountInTx(tx: Tx, accountId: string) {
    return tx.simpleCache.deleteMany({ where: { key: { startsWith: accountPrefix(accountId) } } });
}

async function currentInstallationInTx(tx: Tx, source: ManagedRepairInstallation) {
    const row = await lockMachinePresenceInTx(tx, source.machineId);
    return row?.accountId === source.accountId && row.installationId === source.installationId
        && !row.revokedAt && !row.replacedByMachineId ? row : null;
}

async function readPendingInTx(tx: Tx, source: ManagedRepairInstallation) {
    const row = await tx.simpleCache.findUnique({ where: { key: keyFor(source) } });
    const receipt = readReceipt(row?.value);
    return receipt?.installationId === source.installationId ? receipt : null;
}

async function saveReceiptInTx(tx: Tx, receipt: AutomaticRestartReceipt) {
    const key = keyFor(receipt);
    const value = JSON.stringify(receipt);
    await tx.simpleCache.upsert({ where: { key }, create: { key, value }, update: { value } });
}

async function deleteReceiptInTx(tx: Tx, pending: AutomaticRestartReceipt) {
    await tx.simpleCache.delete({ where: { key: keyFor(pending) } });
    afterTx(tx, () => cancelLocalAutomaticRestartDeadline(pending.machineId, pending.operationId));
}

function isManagedRepairRunning(repair: NonNullable<AutomaticRestartReceipt['repair']>) {
    return repair.kind === 'service' ? !repair.restartOutcome : !repair.rebootCommandFinished;
}

async function settleMissedRestartInTx(tx: Tx, receipt: AutomaticRestartReceipt) {
    if (await writeManagedComputerNoticeInTx(tx, receipt.accountId, { kind: 'host', topic: 'managed_computer',
        cause: 'missed_restart', target: { kind: 'machine', id: receipt.machineId } })) {
        await recordMachineOutageNotice(tx, receipt, 'missed', receipt.dueAt);
    }
    if (receipt.repair?.explicit) return;
    const machine = await tx.machine.findUniqueOrThrow({ where: { id: receipt.machineId }, select: { maintenancePolicyV1: true } });
    const policy = parseStoredMaintenancePolicy(machine.maintenancePolicyV1);
    const job = receipt.repair?.kind === 'service' ? 'serviceRestart' : 'reboot';
    if (policy.grants[job] !== 'automatic') return;
    await tx.machine.update({ where: { id: receipt.machineId }, data: {
        maintenancePolicyV1: { ...policy, grants: { ...policy.grants, [job]: 'ask' } },
    }, select: { id: true } });
    await markAccountChanged(tx, { accountId: receipt.accountId, kind: 'machine', entityId: receipt.machineId });
}

export async function expireAutomaticMachineRestart(
    receipt: AutomaticRestartReceipt,
    isPresent: (machine: MachinePresenceRow) => boolean,
): Promise<void> {
    await inTx(async tx => {
        await acquireAccountChangePublicationLocksInTx(tx, [receipt.accountId], { intent: 'exclusive' });
        const currentInstallation = await currentInstallationInTx(tx, receipt);
        const key = keyFor(receipt);
        const pending = readReceipt((await tx.simpleCache.findUnique({ where: { key } }))?.value);
        if (!pending || pending.operationId !== receipt.operationId || pending.dueAt !== receipt.dueAt || Date.now() < pending.dueAt) return;
        await deleteReceiptInTx(tx, pending);
        // An SSH repair settles from authenticated readiness. A live daemon may defer its own reboot and stay online.
        if (currentInstallation && !pending.repair?.readyWhileRunning && (pending.repair || !isPresent(currentInstallation))) {
            await settleMissedRestartInTx(tx, pending);
        }
    }, { transactionClass: 'artifact-create', isolationLevel: 'Serializable' });
}

export async function readManagedRepairReturn(source: ManagedRepairInstallation) {
    const receipt = readReceipt((await db.simpleCache.findUnique({ where: { key: keyFor(source) } }))?.value);
    return receipt?.installationId === source.installationId && receipt.repair ? receipt : null;
}

/** Called inside the same transaction that withdraws the SSH key under the Machine publication fence. */
export async function eraseManagedRepairReturnInTx(tx: Tx, source: ManagedRepairInstallation): Promise<void> {
    const pending = await readPendingInTx(tx, source);
    if (pending?.repair) await deleteReceiptInTx(tx, pending);
}

export async function eraseManagedRepairReturnsInTx(tx: Tx, accountId: string, machineIds: readonly string[]) {
    for (const chunk of portableQueryChunks({ values: [...new Set(machineIds)], bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await tx.simpleCache.findMany({
            where: { key: { in: chunk.map(machineId => keyFor({ accountId, machineId })) } },
            select: { key: true, value: true },
        });
        for (const row of rows) {
            const receipt = readReceipt(row.value);
            if (!receipt?.repair) continue;
            const cancelled = await tx.simpleCache.deleteMany({ where: row });
            if (cancelled.count) afterTx(tx, () => cancelLocalAutomaticRestartDeadline(receipt.machineId, receipt.operationId));
        }
    }
}

export async function reportAutomaticMachineRestart(source: ManagedRepairInstallation, report: MachineAutomaticRestartReportV1):
    Promise<AutomaticRestartReceipt | true | null> {
    const key = keyFor(source);
    // Installed reconnect without a pending restart only reads this Machine's receipt key.
    if (report.phase !== 'dispatch' && report.phase !== 'start-limit'
        && !await db.simpleCache.findUnique({ where: { key }, select: { key: true } })) return true;
    return inTx(async tx => {
        await acquireAccountChangePublicationLocksInTx(tx, [source.accountId], { intent: 'exclusive' });
        if (!await currentInstallationInTx(tx, source)) return null;
        if (report.phase === 'start-limit') {
            await reportMachineStartLimitInTx(tx, source, report.occurredAt);
            return true;
        }
        const pending = await readPendingInTx(tx, source);
        if (report.phase === 'dispatch') {
            if (pending) return !pending.repair && pending.operationId === report.operationId ? pending : null;
            const machine = await tx.machine.findUniqueOrThrow({ where: { id: source.machineId },
                select: { maintenancePolicyV1: true, repairRebootOccurrence: true } });
            const atMs = Date.now();
            const admission = readManagedRepairWindow(machine, 'reboot', atMs, true);
            if (!admission.admitted) return null;
            const claim = await claimManagedRepairOccurrenceInTx(tx, { ...source, job: 'reboot',
                occurrenceStartDate: admission.occurrenceStartDate });
            if (!claim.ok) return null;
            const receipt = { ...source, operationId: report.operationId, bootedAt: report.bootedAt,
                dueAt: atMs + returnWindowMs };
            await saveReceiptInTx(tx, receipt);
            return receipt;
        }
        if (!pending) return true;
        // An explicit reboot may lose the SSH reply with the old boot time. In that case
        // only an authenticated boot after admission can settle its receipt.
        const priorBoot = pending.bootedAt ?? pending.dueAt - returnWindowMs;
        if (report.phase === 'cancel') {
            if (report.operationId === pending.operationId) await deleteReceiptInTx(tx, pending);
        } else if (pending.repair?.kind === 'service' ||
            report.bootedAt > priorBoot + bootTimeResolutionMs) {
            const repair = pending.repair;
            const returnedAt = repair?.kind === 'service' ? Date.now() : report.bootedAt;
            if (repair && returnedAt < pending.dueAt && isManagedRepairRunning(repair)) {
                // The daemon can connect before SSH returns. Keep the command's claim until it settles.
                if (!repair.readyWhileRunning) {
                    await saveReceiptInTx(tx, { ...pending, repair: { ...repair, readyWhileRunning: true } });
                }
            } else {
                await deleteReceiptInTx(tx, pending);
                if (returnedAt >= pending.dueAt && !repair?.readyWhileRunning) await settleMissedRestartInTx(tx, pending);
            }
        }
        return true;
    }, { transactionClass: 'artifact-create', isolationLevel: 'Serializable' });
}

async function admitManagedRepair(input: RepairAdmissionInput, kind: 'service' | 'reboot'): Promise<ManagedRepairAdmission> {
    const { source, atMs, setupId, automatic, signal } = input;
    const result = await inTx<ManagedRepairAdmission>(async tx => {
        await acquireAccountChangePublicationLocksInTx(tx, [source.accountId], { intent: 'exclusive' });
        const presence = await currentInstallationInTx(tx, source);
        if (!presence) return { ok: false, error: 'machine_unavailable' };
        if (automatic && isMachinePresenceFresh(presence, atMs)) return { ok: false, error: 'daemon_online' };
        const machine = await tx.machine.findUniqueOrThrow({ where: { id: source.machineId }, select: {
            maintenancePolicyV1: true, repairServiceOccurrence: true, repairRebootOccurrence: true,
            repairCredential: { select: { installationId: true, setupId: true, hostKey: true, trustFailure: true } },
        } });
        if (machine.repairCredential?.installationId !== source.installationId
            || machine.repairCredential.setupId !== setupId || !machine.repairCredential.hostKey || machine.repairCredential.trustFailure !== null) {
            return { ok: false, error: 'repair_unavailable' };
        }
        const pending = await readPendingInTx(tx, source);
        const pendingRepair = pending?.repair;
        if (pending && (!pendingRepair || isManagedRepairRunning(pendingRepair))) {
            return { ok: false, error: 'repair_in_progress' };
        }
        let bootedAt: number | null = null;
        if (automatic) {
            if (kind === 'reboot') {
                if (pendingRepair?.kind !== 'service' || pendingRepair.explicit || pendingRepair.restartOutcome !== 'service_failed'
                    || pendingRepair.setupId !== setupId || !pending || pending.bootedAt === null || pending.dueAt <= atMs) {
                    return { ok: false, error: 'service_failure_required' };
                }
                bootedAt = pending.bootedAt;
            } else if (pending) {
                return { ok: false, error: 'repair_in_progress' };
            }
            const window = readManagedRepairWindow(machine, kind, atMs, true);
            if (!window.admitted) return { ok: false, error: window.reason };
            const claim = await claimManagedRepairOccurrenceInTx(tx, { ...source, job: kind,
                occurrenceStartDate: window.occurrenceStartDate });
            if (!claim.ok) return claim;
        }
        signal.throwIfAborted();
        const receipt = { ...source, operationId: randomUUID(), bootedAt, dueAt: atMs + returnWindowMs,
            repair: { kind, setupId, ...(automatic ? {} : { explicit: true as const }) } };
        await saveReceiptInTx(tx, receipt);
        return { ok: true, receipt };
    }, { transactionClass: 'artifact-create', isolationLevel: 'Serializable', signal });
    if (result.ok) scheduleLocalAutomaticRestartDeadline(result.receipt);
    return result;
}

export function beginManagedServiceRestart(input: RepairAdmissionInput): Promise<ManagedRepairAdmission> {
    return admitManagedRepair(input, 'service');
}

export function admitManagedRepairReboot(input: RepairAdmissionInput): Promise<ManagedRepairAdmission> {
    return admitManagedRepair(input, 'reboot');
}

function missedBeforeDelivery(result: ManagedRepairSshResult) {
    return result.outcome === 'host_key_changed' || result.outcome === 'authentication_failed'
        || result.outcome === 'ssh_unavailable' || result.outcome === 'custody_unavailable';
}

export async function recordManagedServiceRestartOutcome(receipt: AutomaticRestartReceipt, result: ManagedRepairSshResult | null, atMs: number): Promise<void> {
    await inTx(async tx => {
        await acquireAccountChangePublicationLocksInTx(tx, [receipt.accountId], { intent: 'exclusive' });
        if (!await currentInstallationInTx(tx, receipt)) return;
        const pending = await readPendingInTx(tx, receipt);
        if (pending?.operationId !== receipt.operationId || pending.repair?.kind !== 'service' || pending.dueAt <= atMs) return;
        if (pending.repair.readyWhileRunning || !result || missedBeforeDelivery(result)) {
            await deleteReceiptInTx(tx, pending);
            return;
        }
        const restartOutcome = result.outcome === 'service_active' || result.outcome === 'service_failed' ? result.outcome : 'uncertain';
        await saveReceiptInTx(tx, { ...pending, bootedAt: result.bootedAt ?? null, repair: { ...pending.repair, restartOutcome } });
    }, { transactionClass: 'artifact-create', isolationLevel: 'Serializable' });
}

export async function recordManagedRepairRebootOutcome(receipt: AutomaticRestartReceipt, result: ManagedRepairSshResult | null): Promise<void> {
    await inTx(async tx => {
        await acquireAccountChangePublicationLocksInTx(tx, [receipt.accountId], { intent: 'exclusive' });
        if (!await currentInstallationInTx(tx, receipt)) return;
        const pending = await readPendingInTx(tx, receipt);
        if (pending?.operationId !== receipt.operationId || pending.repair?.kind !== 'reboot') return;
        if (pending.repair.readyWhileRunning || !result || missedBeforeDelivery(result)) {
            await deleteReceiptInTx(tx, pending);
            return;
        }
        await saveReceiptInTx(tx, { ...pending, bootedAt: result.bootedAt ?? pending.bootedAt,
            repair: { ...pending.repair, rebootCommandFinished: true } });
    }, { transactionClass: 'artifact-create', isolationLevel: 'Serializable' });
}
