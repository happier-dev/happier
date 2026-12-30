import { resolveAccountRemoteAlertPolicyCurrentness } from '@happier-dev/protocol/account/settings/accountRemoteAlertPolicy';
import type { MachineCaretakingObservationV1 } from '@happier-dev/protocol/machines/machinePresenceTransitionsV1';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { isPersistentMachine } from '@happier-dev/protocol/machines/machineKind';
import { z } from 'zod/mini';

import { recordMachineOutageNotice } from '@/app/activity/machineRestartNoticeOutages';
import { writeManagedComputerNoticeInTx } from '@/app/activity/writeManagedComputerNotice';
import { retireAccountNoticeInTx } from '@/app/artifacts/artifactWriteService';
import { invalidateMachineProjectionInTx } from '@/app/changes/markAccountChanged';
import { listInactiveManagedServerEnrollmentMachines, managedServerEnrollmentKey } from '@/app/plans/accountPlanEntitlement';
import { db } from '@/storage/db';
import type { Tx } from '@/storage/inTx';

import type { MachinePresenceRow } from './persistMachinePresence';
import { parseStoredMachinePresenceTransitions } from './machinePresenceTransitions';

const enrolledValue = 'alwaysOn';
const pendingValue = 'caretaking:disconnected';
type Enrollment = Readonly<{ key: string; value: string }>;

export function listPendingMachineCaretaking(pageSize: number) {
    return listInactiveManagedServerEnrollmentMachines(db, pendingValue, pageSize);
}

export function isPendingMachineCaretaking(enrollment: Enrollment | null): enrollment is Enrollment & { value: typeof pendingValue } {
    return enrollment?.value === pendingValue;
}

export async function retainPendingMachineCaretakingInTx(tx: Tx, enrollment: Enrollment): Promise<void> {
    await tx.simpleCache.updateMany({ where: enrollment, data: { value: pendingValue } });
}
const outageSchema = z.object({
    downSince: z.number(), toldAt: z.nullable(z.number()), lastLookedAt: z.number(), noticeId: z.optional(z.string()),
});

function readOutage(value: string) {
    if (value === enrolledValue || value === pendingValue) return null;
    try {
        const parsed = outageSchema.safeParse(JSON.parse(value));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** A read of the owner's enrollment row supplies the watch and its latest settled outage. */
export function readMachineCaretakingObservation(
    machine: Pick<MachinePresenceRow, 'active' | 'lastActiveAt'>,
    enrollmentValue: string,
): MachineCaretakingObservationV1 {
    const outage = machine.active ? null : readOutage(enrollmentValue);
    return {
        watching: true,
        downSince: outage?.downSince ?? null,
        toldAt: outage?.toldAt ?? null,
        lastLookedAt: outage?.lastLookedAt ?? machine.lastActiveAt.getTime(),
    };
}

export async function readMachineCaretakingEnrollment(tx: Pick<Tx, 'simpleCache'>, machine: Pick<MachinePresenceRow, 'id' | 'accountId' | 'kind'>) {
    if (!isPersistentMachine(machine)) return null;
    return tx.simpleCache.findUnique({ where: { key: managedServerEnrollmentKey(machine.accountId, machine.id) },
        select: { key: true, value: true } });
}

async function wantsCaretakingNotice(tx: Tx, machine: MachinePresenceRow) {
    const account = await tx.account.findUnique({ where: { id: machine.accountId },
        select: { remoteAlertPolicy: true, settingsVersion: true } });
    if (!account) return false;
    const current = resolveAccountRemoteAlertPolicyCurrentness(account.remoteAlertPolicy, account.settingsVersion);
    return current.status === 'current' && current.policy.events.machine_offline.enabled
        && current.policy.machineOffline.machineIds.includes(machine.id);
}

/** The presence deadline owns maturity. Its locked Machine serializes outage and return. */
export async function recordMachineCaretakingOutageInTx(
    tx: Tx, machine: MachinePresenceRow, enrollment: Enrollment,
    downSince?: number,
): Promise<boolean> {
    if (readOutage(enrollment.value)) return false;
    const alreadyOffline = downSince === undefined;
    if (alreadyOffline) {
        const { presenceTransitions } = await tx.machine.findUniqueOrThrow({ where: { id: machine.id }, select: { presenceTransitions: true } });
        downSince = parseStoredMachinePresenceTransitions(presenceTransitions)?.offline?.occurredAt;
    }
    if (downSince === undefined) return false;
    const lastLookedAt = Date.now();
    const tell = await wantsCaretakingNotice(tx, machine);
    const noticeId = tell ? await writeManagedComputerNoticeInTx(tx, machine.accountId, {
        kind: 'host', topic: 'managed_computer', cause: 'went_offline', target: { kind: 'machine', id: machine.id },
    }) : null;
    const toldAt = noticeId ? lastLookedAt : null;
    if (noticeId) {
        await recordMachineOutageNotice(tx, { accountId: machine.accountId, machineId: machine.id }, 'caretaking', downSince);
    }
    await tx.simpleCache.updateMany({ where: enrollment, data: { value: JSON.stringify({ downSince, toldAt, lastLookedAt, noticeId: noticeId ?? undefined }) } });
    if (alreadyOffline) {
        await invalidateMachineProjectionInTx(tx, { accountId: machine.accountId, machineId: machine.id });
    }
    return tell;
}

/** Clear the episode on the admitted online transition and give a told outage one return. */
export async function recordMachineCaretakingRecoveryInTx(tx: Tx, machine: MachinePresenceRow): Promise<boolean> {
    const enrollment = await readMachineCaretakingEnrollment(tx, machine);
    if (!enrollment) return false;
    const outage = readOutage(enrollment.value);
    if (!outage && !isPendingMachineCaretaking(enrollment)) return false;
    await tx.simpleCache.updateMany({ where: enrollment, data: { value: enrolledValue } });
    if (!outage || outage.toldAt === null) return false;
    if (outage.noticeId) {
        await retireAccountNoticeInTx(tx, machine.accountId, outage.noticeId,
            deriveArtifactStoredKindV1({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 }));
    }
    if (!await wantsCaretakingNotice(tx, machine)) return false;
    await writeManagedComputerNoticeInTx(tx, machine.accountId, {
        kind: 'host', topic: 'managed_computer', cause: 'back_online', target: { kind: 'machine', id: machine.id },
    });
    return true;
}
