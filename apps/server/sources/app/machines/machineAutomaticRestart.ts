import { z } from 'zod';
import type { MachineAutomaticRestartReportV1 } from '@happier-dev/protocol/machines/maintenanceWindowV1';
import { recordMachineOutageNotice, reportMachineStartLimitInTx } from '@/app/activity/machineRestartNoticeOutages';
import { writeManagedComputerNoticeInTx } from '@/app/activity/writeManagedComputerNotice';
import { markAccountChanged, acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import { lockMachinePresenceInTx, type MachinePresenceRow } from '@/app/presence/persistMachinePresence';
import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { parseStoredMaintenancePolicy } from './machineMaintenancePolicy';

const prefix = 'machine-automatic-restart:';
const returnWindowMs = 10 * 60_000;
// Some native readers derive boot time from whole-second uptime.
const bootTimeResolutionMs = 2_000;
const receiptSchema = z.strictObject({
    machineId: z.string(), accountId: z.string(), installationId: z.string(), operationId: z.string(),
    bootedAt: z.number(), dueAt: z.number(),
});
export type AutomaticRestartReceipt = z.infer<typeof receiptSchema>;
type InstalledMachine = Pick<AutomaticRestartReceipt, 'machineId' | 'accountId' | 'installationId'>;
const accountPrefix = (accountId: string) => `${prefix}${encodeURIComponent(accountId)}:`;
const keyFor = (machine: InstalledMachine) => `${accountPrefix(machine.accountId)}${machine.machineId}`;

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

async function currentInstallationInTx(tx: Tx, source: InstalledMachine) {
    const row = await lockMachinePresenceInTx(tx, source.machineId);
    if (row?.accountId !== source.accountId || row.installationId !== source.installationId
        || row.revokedAt || row.replacedByMachineId) return null;
    return row;
}

async function settleMissedRestartInTx(tx: Tx, receipt: AutomaticRestartReceipt) {
    const now = await tx.machine.findUniqueOrThrow({ where: { id: receipt.machineId }, select: { maintenancePolicyV1: true } });
    const policy = parseStoredMaintenancePolicy(now.maintenancePolicyV1);
    if (await writeManagedComputerNoticeInTx(tx, receipt.accountId, { kind: 'host', topic: 'managed_computer',
        cause: 'missed_restart', target: { kind: 'machine', id: receipt.machineId } })) {
        await recordMachineOutageNotice(tx, receipt, 'missed', receipt.dueAt);
    }
    if (policy.grants.reboot !== 'automatic') return;
    await tx.machine.update({ where: { id: receipt.machineId }, data: {
        maintenancePolicyV1: { ...policy, grants: { ...policy.grants, reboot: 'ask' } },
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
        if (!pending || pending.operationId !== receipt.operationId || pending.dueAt !== receipt.dueAt) return;
        await tx.simpleCache.delete({ where: { key } });
        if (currentInstallation && !isPresent(currentInstallation)) await settleMissedRestartInTx(tx, pending);
    }, { transactionClass: 'artifact-create', isolationLevel: 'Serializable' });
}

export async function reportAutomaticMachineRestart(source: InstalledMachine, report: MachineAutomaticRestartReportV1):
    Promise<AutomaticRestartReceipt | true | null> {
    const key = keyFor(source);
    // Installed reconnect without a pending restart only reads this Machine's receipt key.
    if (report.phase !== 'dispatch' && report.phase !== 'start-limit'
        && !await db.simpleCache.findUnique({ where: { key }, select: { key: true } })) return true;
    return inTx(async tx => {
        await acquireAccountChangePublicationLocksInTx(tx, [source.accountId], { intent: 'exclusive' });
        const currentInstallation = await currentInstallationInTx(tx, source);
        if (!currentInstallation) return null;
        if (report.phase === 'start-limit') {
            await reportMachineStartLimitInTx(tx, source, report.occurredAt);
            return true;
        }
        const row = await tx.simpleCache.findUnique({ where: { key } });
        const stored = readReceipt(row?.value);
        const pending = stored?.installationId === source.installationId ? stored : null;
        if (report.phase === 'dispatch') {
            if (pending) return pending.operationId === report.operationId ? pending : null;
            const machine = await tx.machine.findUniqueOrThrow({ where: { id: source.machineId }, select: { maintenancePolicyV1: true } });
            if (parseStoredMaintenancePolicy(machine.maintenancePolicyV1).grants.reboot !== 'automatic') return null;
            const receipt: AutomaticRestartReceipt = { ...source, operationId: report.operationId, bootedAt: report.bootedAt,
                dueAt: Date.now() + returnWindowMs };
            const value = JSON.stringify(receipt);
            await tx.simpleCache.upsert({ where: { key }, create: { key, value }, update: { value } });
            return receipt;
        }
        if (!pending) return true;
        if (report.phase === 'cancel') {
            if (report.operationId === pending.operationId) await tx.simpleCache.delete({ where: { key } });
        } else if (report.bootedAt > pending.bootedAt + bootTimeResolutionMs) {
            await tx.simpleCache.delete({ where: { key } });
            if (report.bootedAt >= pending.dueAt) await settleMissedRestartInTx(tx, pending);
        }
        return true;
    }, { transactionClass: 'artifact-create', isolationLevel: 'Serializable' });
}
