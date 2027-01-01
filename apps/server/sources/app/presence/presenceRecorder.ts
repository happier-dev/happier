import type { ManagedActivityPresenceV1 } from '@happier-dev/protocol/machines/managed/activityDecisionV1';
import { afterTx, inTx, type Tx } from '@/storage/inTx';
import { lockMachinePresenceInTx, persistMachinePresence, type MachinePresenceRow } from './persistMachinePresence';
import { resolvePresenceTimeoutConfig, renewLocalMachinePresenceDeadline } from './timeout';
import { publishPresenceDeadline } from './presenceRedisQueue';
import { retainMachinePresenceTransitionInTx } from './machinePresenceTransitions';
import { recordMachineCaretakingRecoveryInTx } from './machineCaretaking';
import { db } from '@/storage/db';
import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import type { AccountChangePublication } from '@/app/changes/markAccountChanged';

export interface MachineAliveAdmission {
    recipientAccountIds: string[];
    wasOffline: boolean;
    lastActiveAt: Date;
    /** Nothing newer came from this connection, so what it says about the computer's use counts although another message renewed it first. */
    newestOfConnection?: boolean;
    /** This is the connect itself. It counts although another message of the new connection was stored first. */
    connected?: boolean;
    /** This Machine's publication already queued by the semantic writer. */
    accountChanges?: readonly AccountChangePublication[];
    /** Set when the containing semantic writer already persisted active/lastActiveAt atomically under the same lock. */
    presencePersisted?: boolean;
    /** This observation changed the admitted activity projection. */
    managedActivityTransition?: true;
    caretakingReturn?: true;
}

/** The containing semantic writer may share the same admitted observation. */
export async function recordMachineAliveInTx(
    tx: Tx,
    params: Readonly<{ accountId: string; machineId: string; timestamp: number; managedActivity?: ManagedActivityPresenceV1 | null }>,
    admitInTx: (tx: Tx, machine: MachinePresenceRow) => Promise<MachineAliveAdmission | null>,
    alreadyLockedRow?: MachinePresenceRow,
): Promise<MachineAliveAdmission | null> {
    const machine = await lockMachinePresenceInTx(tx, params.machineId, alreadyLockedRow);
    if (!machine) return null;
    const current = await admitInTx(tx, machine);
    // Admission may wait for authority or a row lock. An expired beat cannot
    // manufacture a recovery after that wait; future stored facts never regress.
    if (!current || !Number.isFinite(params.timestamp)
        || params.timestamp + resolvePresenceTimeoutConfig().machineTimeoutMs <= Date.now()) return null;
    if (params.timestamp < current.lastActiveAt.getTime()) {
        const newestActivity = current.newestOfConnection ? params.managedActivity ?? undefined : undefined;
        if (current.wasOffline || !newestActivity && !current.connected) return null;
        params = { ...params, timestamp: current.lastActiveAt.getTime(), managedActivity: newestActivity };
    }
    const presenceAlreadyCurrent = !current.wasOffline
        && params.timestamp === current.lastActiveAt.getTime()
        && params.managedActivity === undefined;
    const preserveIdleAnchor = !current.wasOffline && !current.connected;
    if (!current.presencePersisted && !presenceAlreadyCurrent
        && await persistMachinePresence(tx, params, undefined, preserveIdleAnchor) !== 1) return null;
    const activity = params.managedActivity;
    const activityTransition = activity && (activity.kind !== machine.managedActivityKind
        || activity.kind === 'idle' && (machine.managedActivityIdleSince == null
            || !preserveIdleAnchor && activity.since !== machine.managedActivityIdleSince.getTime()));
    let caretakingReturn = false;
    if (current.wasOffline) {
        await retainMachinePresenceTransitionInTx(tx, {
            machineId: params.machineId, active: true, occurredAt: params.timestamp,
            recipientAccountIds: current.recipientAccountIds,
        });
        caretakingReturn = await recordMachineCaretakingRecoveryInTx(tx, machine);
    }
    afterTx(tx, () => {
        renewLocalMachinePresenceDeadline({ ...params, lastActiveAt: new Date(params.timestamp) });
        if (current.wasOffline) {
            void publishPresenceDeadline({ kind: 'machine', accountId: params.accountId,
                id: params.machineId, activeAt: params.timestamp });
        }
        // A reconnect can make waiting work deliverable while retained presence is still online.
        if (current.wasOffline || current.connected) emitHostedPresetWake({ kind: 'machine', machineId: params.machineId });
    });
    if (!activityTransition && !caretakingReturn) return current;
    return { ...current, ...(activityTransition ? { managedActivityTransition: true } : {}),
        ...(caretakingReturn ? { caretakingReturn: true } : {}) };
}

export async function recordMachineAlive(
    params: Readonly<{ accountId: string; machineId: string; timestamp: number; managedActivity?: ManagedActivityPresenceV1 | null }>,
    admitInTx: (tx: Tx, machine: MachinePresenceRow) => Promise<MachineAliveAdmission | null>,
    currentPublisher?: Readonly<{ installationId: string | null }>,
): Promise<MachineAliveAdmission | null> {
    if (currentPublisher) {
        // Socket ingress already admitted ownership and local cancellation.
        // Lifecycle and installation are fenced by the monotonic write.
        if (Number.isFinite(params.timestamp)
            && params.timestamp + resolvePresenceTimeoutConfig().machineTimeoutMs > Date.now()
            && await persistMachinePresence(db, params, currentPublisher) === 1) {
            renewLocalMachinePresenceDeadline({ ...params, lastActiveAt: new Date(params.timestamp) });
            return {
                recipientAccountIds: [],
                wasOffline: false, lastActiveAt: new Date(params.timestamp),
            };
        }
        // Offline recovery and activity changes settle under the presence lock.
        // A refused/future observation reaches that same owner without renewal.
    }
    return await inTx(tx => recordMachineAliveInTx(tx, params, admitInTx));
}
