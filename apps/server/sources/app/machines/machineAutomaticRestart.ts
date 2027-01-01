import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { MachineAutomaticRestartReportV1, MachineMaintenanceAdmissionV1 } from '@happier-dev/protocol/machines/maintenanceWindowV1';
import { recordMachineOutageNotice, reportMachineStartLimitInTx, wasAutomaticRepairOutageReportedInTx } from '@/app/activity/machineRestartNoticeOutages';
import { writeManagedComputerNoticeInTx } from '@/app/activity/writeManagedComputerNotice';
import { markAccountChanged, acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import { lockMachinePresenceInTx, type MachinePresenceRow } from '@/app/presence/persistMachinePresence';
import { cancelLocalAutomaticRestartDeadline, isMachinePresenceFresh, scheduleLocalAutomaticRestartDeadline } from '@/app/presence/timeout';
import { readManagedRepairCapacityFailureInTx } from '@/app/plans/accountPlanEntitlement';
import { db } from '@/storage/db';
import { afterTx, inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { claimManagedRepairOccurrenceInTx, parseStoredMaintenancePolicy, readManagedRepairWindow, releaseUnsentMachineRebootInTx } from './machineMaintenancePolicy';
import type { ManagedRepairSshResult } from './managed/runManagedRepairSsh';

const prefix = 'machine-automatic-restart:';
// Keep the latest explicit miss visible until the daemon returns or a newer SSH repair begins.
const missedPrefix = 'machine-missed-explicit-repair:';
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
    error: MaintenanceRefusal | 'machine_unavailable' | 'daemon_online' | 'repair_unavailable' | 'management_off' | 'repair_in_progress' | 'service_failure_required';
}>;
type RepairAdmissionInput = Readonly<{
    source: ManagedRepairInstallation; setupId: string; atMs: number; automatic: boolean; signal: AbortSignal;
}>;
const accountPrefix = (accountId: string) => `${encodeURIComponent(accountId)}:`;
type MachineKey = Pick<ManagedRepairInstallation, 'accountId' | 'machineId'>;
const keyFor = (machine: MachineKey) => `${prefix}${accountPrefix(machine.accountId)}${machine.machineId}`;
const missedKeyFor = (machine: MachineKey) => `${missedPrefix}${accountPrefix(machine.accountId)}${machine.machineId}`;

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
    return tx.simpleCache.deleteMany({ where: { OR: [prefix, missedPrefix].map(kind => ({
        key: { startsWith: `${kind}${accountPrefix(accountId)}` },
    })) } });
}

async function currentInstallationInTx(tx: Tx, source: ManagedRepairInstallation) {
    const row = await lockMachinePresenceInTx(tx, source.machineId);
    return row?.accountId === source.accountId && row.installationId === source.installationId
        && !row.revokedAt && !row.replacedByMachineId ? row : null;
}

function readInstallationReceipt(source: ManagedRepairInstallation, value: string | undefined) {
    const receipt = readReceipt(value);
    return receipt?.installationId === source.installationId ? receipt : null;
}

async function readPendingInTx(tx: Tx, source: ManagedRepairInstallation) {
    const row = await tx.simpleCache.findUnique({ where: { key: keyFor(source) } });
    return readInstallationReceipt(source, row?.value);
}

async function readRestartReturns(reader: Pick<Tx, 'simpleCache'>, source: ManagedRepairInstallation) {
    const pendingKey = keyFor(source);
    const missedKey = missedKeyFor(source);
    const rows = await reader.simpleCache.findMany({ where: { key: { in: [pendingKey, missedKey] } } });
    const at = (key: string) => readInstallationReceipt(source, rows.find(row => row.key === key)?.value);
    return { pending: at(pendingKey), missed: at(missedKey) };
}

async function saveReceiptInTx(tx: Tx, receipt: AutomaticRestartReceipt, key = keyFor(receipt)) {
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

async function setMissedAutomaticRestartToAskInTx(tx: Tx, receipt: AutomaticRestartReceipt): Promise<boolean> {
    if (receipt.repair?.explicit) return false;
    const machine = await tx.machine.findUniqueOrThrow({ where: { id: receipt.machineId }, select: { maintenancePolicyV1: true } });
    const policy = parseStoredMaintenancePolicy(machine.maintenancePolicyV1);
    const job = receipt.repair?.kind === 'service' ? 'serviceRestart' : 'reboot';
    if (policy.grants[job] !== 'automatic') return false;
    await tx.machine.update({ where: { id: receipt.machineId }, data: {
        maintenancePolicyV1: { ...policy, grants: { ...policy.grants, [job]: 'ask' } },
    }, select: { id: true } });
    return true;
}

async function settleMissedRestartInTx(tx: Tx, receipt: AutomaticRestartReceipt, markMachine: boolean) {
    const changed = await setMissedAutomaticRestartToAskInTx(tx, receipt);
    if (await writeManagedComputerNoticeInTx(tx, receipt.accountId, { kind: 'host', topic: 'managed_computer',
        cause: 'missed_restart', target: { kind: 'machine', id: receipt.machineId } },
        changed ? { automaticRestartNowAsks: true } : undefined)) {
        await recordMachineOutageNotice(tx, receipt, 'missed', receipt.dueAt);
    }
    if (changed || markMachine) await markRestartMachineChangedInTx(tx, receipt);
}

async function tellAccountAboutAutomaticRepairReturnInTx(tx: Tx, receipt: AutomaticRestartReceipt) {
    if (!receipt.repair || receipt.repair.explicit) return;
    if (await wasAutomaticRepairOutageReportedInTx(tx, receipt, receipt.dueAt - returnWindowMs)) return;
    await writeManagedComputerNoticeInTx(tx, receipt.accountId, { kind: 'host', topic: 'managed_computer',
        cause: 'automatic_repair_completed', target: { kind: 'machine', id: receipt.machineId } });
}

async function markRestartMachineChangedInTx(tx: Tx, source: ManagedRepairInstallation) {
    await markAccountChanged(tx, { accountId: source.accountId, kind: 'machine', entityId: source.machineId });
}

function isProvenReturn(receipt: AutomaticRestartReceipt, bootedAt: number) {
    // When SSH loses the reply, only an authenticated boot after reboot admission settles the receipt.
    const priorBoot = receipt.bootedAt ?? receipt.dueAt - returnWindowMs;
    return receipt.repair?.kind === 'service' || bootedAt > priorBoot + bootTimeResolutionMs;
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
            const explicit = pending.repair?.explicit === true;
            if (explicit) await saveReceiptInTx(tx, pending, missedKeyFor(pending));
            await settleMissedRestartInTx(tx, pending, pending.repair !== undefined);
        } else if (currentInstallation && pending.repair?.readyWhileRunning) {
            await markRestartMachineChangedInTx(tx, pending);
        }
    }, { transactionClass: 'artifact-create', isolationLevel: 'Serializable' });
}

export async function readManagedRepairReturn(source: ManagedRepairInstallation): Promise<(AutomaticRestartReceipt & { missed?: true }) | null> {
    const { pending, missed } = await readRestartReturns(db, source);
    if (pending?.repair) return pending;
    return missed?.repair?.explicit ? { ...missed, missed: true } : null;
}

/** Called inside the same transaction that withdraws or replaces the SSH key under the Machine publication fence. */
export async function eraseManagedRepairReturnInTx(tx: Tx, source: ManagedRepairInstallation): Promise<void> {
    const { pending, missed } = await readRestartReturns(tx, source);
    if (pending?.repair) await deleteReceiptInTx(tx, pending);
    const removedMiss = await tx.simpleCache.deleteMany({ where: { key: missedKeyFor(source) } });
    if (pending?.repair || (missed?.repair?.explicit && removedMiss.count > 0)) {
        await markRestartMachineChangedInTx(tx, source);
    }
}

export async function eraseManagedRepairReturnsInTx(tx: Tx, accountId: string, machineIds: readonly string[]) {
    for (const chunk of portableQueryChunks({ values: [...new Set(machineIds)], bindingsPerValue: 2, fixedBindings: 2 })) {
        const rows = await tx.simpleCache.findMany({
            where: { key: { in: chunk.flatMap(machineId => [keyFor({ accountId, machineId }), missedKeyFor({ accountId, machineId })]) } },
            select: { key: true, value: true },
        });
        for (const row of rows) {
            const receipt = readReceipt(row.value);
            if (!receipt?.repair) continue;
            const cancelled = await tx.simpleCache.deleteMany({ where: row });
            if (cancelled.count && row.key === keyFor(receipt)) {
                afterTx(tx, () => cancelLocalAutomaticRestartDeadline(receipt.machineId, receipt.operationId));
            }
        }
    }
}

export async function reportAutomaticMachineRestart(source: ManagedRepairInstallation, report: MachineAutomaticRestartReportV1):
    Promise<AutomaticRestartReceipt | true | null> {
    const key = keyFor(source);
    // A reconnect with no restart to settle needs only a lookup of this Machine's receipt keys.
    if (report.phase !== 'dispatch' && report.phase !== 'start-limit'
        && !await db.simpleCache.findFirst({
            where: { key: { in: report.phase === 'ready' ? [key, missedKeyFor(source)] : [key] } }, select: { key: true },
        })) return true;
    return inTx(async tx => {
        await acquireAccountChangePublicationLocksInTx(tx, [source.accountId], { intent: 'exclusive' });
        if (!await currentInstallationInTx(tx, source)) return null;
        if (report.phase === 'start-limit') {
            await reportMachineStartLimitInTx(tx, source, report.occurredAt);
            return true;
        }
        const { pending, missed } = report.phase === 'ready'
            ? await readRestartReturns(tx, source) : { pending: await readPendingInTx(tx, source), missed: null };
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
        if (report.phase === 'cancel') {
            if (pending && !pending.repair && report.operationId === pending.operationId) {
                // All claims share the pending receipt under the Machine lock. A replay cannot release another claim.
                await releaseUnsentMachineRebootInTx(tx, pending);
                await deleteReceiptInTx(tx, pending);
            }
            return true;
        }
        const clearedMiss = missed !== null && isProvenReturn(missed, report.bootedAt);
        if (clearedMiss) await tx.simpleCache.delete({ where: { key: missedKeyFor(source) } });
        let returnedRepair = false;
        if (pending && isProvenReturn(pending, report.bootedAt)) {
            const repair = pending.repair;
            const returnedAt = repair?.kind === 'service' ? Date.now() : report.bootedAt;
            if (repair && returnedAt < pending.dueAt && isManagedRepairRunning(repair)) {
                // The daemon can connect before SSH returns. Keep the command's claim until it settles.
                if (!repair.readyWhileRunning) {
                    await saveReceiptInTx(tx, { ...pending, repair: { ...repair, readyWhileRunning: true } });
                }
            } else {
                await deleteReceiptInTx(tx, pending);
                if (returnedAt >= pending.dueAt && !repair?.readyWhileRunning) {
                    await settleMissedRestartInTx(tx, pending, clearedMiss || repair !== undefined);
                    return true;
                }
                await tellAccountAboutAutomaticRepairReturnInTx(tx, pending);
                returnedRepair = repair !== undefined;
            }
        }
        if (clearedMiss || returnedRepair) await markRestartMachineChangedInTx(tx, source);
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
        if (!automatic) {
            const failure = await readManagedRepairCapacityFailureInTx(tx, source.accountId, new Date(atMs));
            if (failure) return { ok: false, error: failure };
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
        await tx.simpleCache.deleteMany({ where: { key: missedKeyFor(source) } });
        await markRestartMachineChangedInTx(tx, source);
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

export async function recordManagedServiceRestartOutcome(
    receipt: AutomaticRestartReceipt, result: ManagedRepairSshResult | null, atMs: number,
    options: Readonly<{ definitivelyRefused?: boolean }> = {},
): Promise<void> {
    await inTx(async tx => {
        await acquireAccountChangePublicationLocksInTx(tx, [receipt.accountId], { intent: 'exclusive' });
        if (!await currentInstallationInTx(tx, receipt)) return;
        const pending = await readPendingInTx(tx, receipt);
        if (pending?.operationId !== receipt.operationId || pending.repair?.kind !== 'service' || pending.dueAt <= atMs) return;
        const sent = result !== null && !missedBeforeDelivery(result);
        if (pending.repair.readyWhileRunning || !sent) {
            await deleteReceiptInTx(tx, pending);
            if (sent) await tellAccountAboutAutomaticRepairReturnInTx(tx, pending);
            if (options.definitivelyRefused && !pending.repair.explicit && !pending.repair.readyWhileRunning) {
                await settleMissedRestartInTx(tx, pending, true);
            } else {
                await markRestartMachineChangedInTx(tx, pending);
            }
            return;
        }
        const restartOutcome = result.outcome === 'service_active' || result.outcome === 'service_failed' ? result.outcome : 'uncertain';
        await saveReceiptInTx(tx, { ...pending, bootedAt: result.bootedAt ?? null, repair: { ...pending.repair, restartOutcome } });
        if (restartOutcome === 'service_failed') await markRestartMachineChangedInTx(tx, pending);
    }, { transactionClass: 'artifact-create', isolationLevel: 'Serializable' });
}

export async function recordManagedRepairRebootOutcome(receipt: AutomaticRestartReceipt, result: ManagedRepairSshResult | null): Promise<void> {
    await inTx(async tx => {
        await acquireAccountChangePublicationLocksInTx(tx, [receipt.accountId], { intent: 'exclusive' });
        if (!await currentInstallationInTx(tx, receipt)) return;
        const pending = await readPendingInTx(tx, receipt);
        if (pending?.operationId !== receipt.operationId || pending.repair?.kind !== 'reboot') return;
        const sent = result !== null && !missedBeforeDelivery(result);
        if (pending.repair.readyWhileRunning || !sent) {
            await deleteReceiptInTx(tx, pending);
            if (sent) await tellAccountAboutAutomaticRepairReturnInTx(tx, pending);
            await markRestartMachineChangedInTx(tx, pending);
            return;
        }
        await saveReceiptInTx(tx, { ...pending, bootedAt: result.bootedAt ?? pending.bootedAt,
            repair: { ...pending.repair, rebootCommandFinished: true } });
    }, { transactionClass: 'artifact-create', isolationLevel: 'Serializable' });
}
