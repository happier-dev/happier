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
const caretakingMarkerPrefix = 'caretaking:';

function markerKey(machine: MachineNoticeIdentity, marker: NoticeMarker): string {
    return managedComputerNoticeAccountPrefix(machine.accountId)
        + createHash('sha256').update(JSON.stringify(['restart-outage', machine.machineId, marker])).digest('hex');
}

/** Keep only the most recent covered outage for each Machine and actual delivery path. */
export async function recordMachineOutageNotice(
    store: Pick<Tx, 'simpleCache'>, machine: MachineNoticeIdentity, marker: PriorNotice | 'caretaking', timestamp: number,
): Promise<void> {
    const key = markerKey(machine, marker === 'caretaking' ? 'offline' : marker);
    const value = marker === 'caretaking' ? caretakingMarkerPrefix + timestamp : String(timestamp);
    await store.simpleCache.upsert({ where: { key }, create: { key, value }, update: { value } });
}

function readCaretakingOutageStart(value: string | undefined): number | undefined {
    return value?.startsWith(caretakingMarkerPrefix) ? Number(value.slice(caretakingMarkerPrefix.length)) : undefined;
}

/** Account and Machine admission already belong to the automatic repair transaction. */
export async function wasAutomaticRepairOutageReportedInTx(tx: Tx, machine: MachineNoticeIdentity, startedAt: number): Promise<boolean> {
    const marker = await tx.simpleCache.findUnique({ where: { key: markerKey(machine, 'offline') }, select: { value: true } });
    const coveredOutage = readCaretakingOutageStart(marker?.value);
    if (coveredOutage === undefined) return false;
    const { presenceTransitions } = await tx.machine.findUniqueOrThrow({ where: { id: machine.machineId },
        select: { presenceTransitions: true } });
    const presence = parseStoredMachinePresenceTransitions(presenceTransitions);
    if (presence?.offline?.occurredAt !== coveredOutage) return false;
    const online = presence.online;
    // The first heartbeat may already have closed this outage. A repair admitted
    // after that recovery belongs to a later outage, even before its first offline observation.
    if (online && online.revision > presence.offline.revision) return startedAt <= online.occurredAt;
    return !online || startedAt >= online.occurredAt;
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
    const alreadyTold = markers.some(marker => marker.key !== cursor
        && (readCaretakingOutageStart(marker.value) ?? Number(marker.value)) >= outageStart);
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
