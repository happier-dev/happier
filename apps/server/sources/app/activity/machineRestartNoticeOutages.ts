import { createHash } from 'node:crypto';

import { isActiveHomeAccountStatus } from '@happier-dev/protocol/home/governance';

import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import { inTx, type Tx } from '@/storage/inTx';
import { parseStoredMachinePresenceTransitions } from '@/app/presence/machinePresenceTransitions';
import { managedComputerNoticeAccountPrefix } from './managedComputerNoticeEpisodes';
import { writeManagedComputerNoticeInTx } from './writeManagedComputerNotice';

type MachineNoticeIdentity = Readonly<{ machineId: string; accountId: string }>;
type PriorNotice = 'missed' | 'offline';
type NoticeMarker = PriorNotice | 'start-limit';

function markerKey(machine: MachineNoticeIdentity, marker: NoticeMarker): string {
    return managedComputerNoticeAccountPrefix(machine.accountId)
        + createHash('sha256').update(JSON.stringify(['restart-outage', machine.machineId, marker])).digest('hex');
}

/** Keep only the most recent covered outage for each Machine and actual delivery path. */
export async function recordMachineOutageNotice(
    store: Pick<Tx, 'simpleCache'>, machine: MachineNoticeIdentity, marker: PriorNotice, timestamp: number,
): Promise<void> {
    const key = markerKey(machine, marker);
    const value = String(timestamp);
    await store.simpleCache.upsert({ where: { key }, create: { key, value }, update: { value } });
}

/** The authenticated ready handler already holds the installed Machine and publication locks. */
export async function reportMachineStartLimitInTx(tx: Tx, machine: MachineNoticeIdentity, occurredAt: number): Promise<void> {
    const { createdAt, presenceTransitions } = await tx.machine.findUniqueOrThrow({ where: { id: machine.machineId },
        select: { createdAt: true, presenceTransitions: true } });
    if (occurredAt < createdAt.getTime()) return;

    const cursor = markerKey(machine, 'start-limit');
    const markers = await tx.simpleCache.findMany({
        where: { key: { in: [cursor, markerKey(machine, 'missed'), markerKey(machine, 'offline')] } },
        select: { key: true, value: true },
    });
    const readTime = (key: string) => Number(markers.find(marker => marker.key === key)?.value ?? 0);
    if (occurredAt <= readTime(cursor)) return;
    const presence = parseStoredMachinePresenceTransitions(presenceTransitions);
    const recoveryAt = presence?.online?.occurredAt ?? 0;
    // The first heartbeat can reach the Home before the journal report. In that case
    // use the offline transition it just ended to exclude notices from earlier outages.
    const outageStart = occurredAt <= recoveryAt ? presence?.offline?.occurredAt ?? recoveryAt : recoveryAt;
    const alreadyTold = markers.some(marker => marker.key !== cursor && Number(marker.value) >= outageStart);
    if (!alreadyTold && !await writeManagedComputerNoticeInTx(tx, machine.accountId, {
        kind: 'host', topic: 'managed_computer', cause: 'repeated_restarts',
        target: { kind: 'machine', id: machine.machineId },
    })) return;
    const value = String(occurredAt);
    await tx.simpleCache.upsert({ where: { key: cursor }, create: { key: cursor, value }, update: { value } });
}

export async function recordSubmittedMachineOfflineNotice(machine: MachineNoticeIdentity, timestamp: number): Promise<void> {
    await inTx(async tx => {
        // Expo can accept after Account erasure. Serialize the cache write with retirement.
        await acquireAccountChangePublicationLocksInTx(tx, [machine.accountId]);
        const account = await tx.account.findUnique({ where: { id: machine.accountId }, select: { status: true } });
        if (account && isActiveHomeAccountStatus(account.status)) await recordMachineOutageNotice(tx, machine, 'offline', timestamp);
    });
}
