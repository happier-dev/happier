import { t } from '@/text';
import { getMachineDisplayName, isMachineOnline } from '@/utils/sessions/machineUtils';
import type { MachineDisplayRenderable } from '@/sync/domains/machines/machineDisplayRenderable';
import { resolveMachineReachability, type MachineReachabilityScope } from '@/sync/domains/machines/reachability/machineReachability';
import { formatLastSeen } from '@/utils/sessions/sessionUtils';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { resolveManagedMachineWorkStatus, resolveWorkStatusTone, type WorkStatusPresentation } from '@/components/work/status/resolveWorkStatusTone';
import { isManagedMachineComingUp } from '@/components/settings/machines/managed/managedCreationPresentation';
import { readMachineActivity } from '@/sync/domains/machines/machineActivity';
import type { MachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import type { MachinePresenceV1 } from '@happier-dev/protocol/machines/machineReachabilityV1';

export type MachinePresenceLine = Readonly<{
    online: boolean;
    status: 'online' | 'offline' | 'unknown';
    /** Native retained power when known, otherwise ordinary connectivity/last-seen. */
    label: string;
}>;

type ManagedPresenceOverride = Pick<WorkStatusPresentation, 'state' | 'word'>;
export type MachineManagedPresence = Readonly<{
    online: ManagedPresenceOverride | null;
    offline: ManagedPresenceOverride | null;
}>;

/** Retain native status words, rather than the protected managed inventory row, in rendered rows. */
export function projectMachineManagedPresence(
    machine: Pick<MachinePresenceV1, 'revokedAt'> & Partial<Pick<MachinePresenceV1, 'active' | 'activeAt'>> & Readonly<{ id?: string }>
        & Partial<Pick<MachineDisplayRenderable, 'activity' | 'metadata' | 'managedMachineRef' | 'availability' | 'managedInputRuntime' | 'replacedByMachineId'>>,
    managedMachine?: ManagedMachineV1 | null,
    displayedName?: string | null,
    managedOperation?: Parameters<typeof resolveManagedMachineWorkStatus>[0]['managedOperation'],
    deletionController?: Parameters<typeof resolveManagedMachineWorkStatus>[0]['deletionController'],
): MachineManagedPresence | null {
    if (!managedMachine && !machine.managedInputRuntime?.state) return null;
    const nativeState = machine.managedInputRuntime?.state;
    const comingUp = !nativeState && managedMachine ? isManagedMachineComingUp(managedMachine, readMachineActivity({ active: false, ...machine }).activeAt) : false;
    const machineName = nativeState === 'starting' || comingUp
        ? displayedName ?? getMachineDisplayName({ ...machine, managedName: managedMachine?.launch?.name }, displayedName === null ? [] : undefined)
        : undefined;
    const read = (online: boolean): ManagedPresenceOverride | null => {
        const status = resolveManagedMachineWorkStatus({ online, managedMachine, managedOperation, deletionController, machineId: machine.id, revokedAt: machine.revokedAt,
            nativeState: comingUp && !online ? 'starting' : nativeState, machineName });
        return status ? { state: status.state, word: status.word } : null;
    };
    const online = read(true);
    const offline = read(false);
    return online || offline ? { online, offline } : null;
}

/** One presentation of the selected presence and native lifecycle facts, with its one recovery. */
export type MachineRuntimePresence = MachinePresenceLine & Readonly<{
    /** Presence is still answered, but this Home cannot reach the machine. */
    unreachableFromHome: boolean;
    nextAction: 'retry' | null;
    showStatus: boolean;
    /** Timestamp rendered as last seen in the selected label, if any. */
    lastSeenAt: number | null;
    /** The selected native lifecycle word, independent of daemon connectivity. */
    nativeWord?: string | null;
    /** That word's lifecycle state (`stopped` reads "Asleep"), so a reader can tell a state word from a reason. */
    nativeState?: string | null;
}>;

function presentMachinePresence(input: Readonly<{
    reachability: 'reachable' | 'unreachable' | 'unknown';
    presenceOnline: boolean | null;
    lastSeenAt: number | null;
    managed: ManagedPresenceOverride | null;
    nowMs?: number;
}>): MachineRuntimePresence {
    const online = input.reachability === 'reachable';
    const showLastSeen = input.reachability === 'unreachable' && input.presenceOnline === false;
    const word = input.reachability === 'unknown' ? '' : online ? t('settingsOverview.machineOnline')
        : showLastSeen ? t('settingsOverview.machineOffline', { lastSeen: formatLastSeen(input.lastSeenAt ?? 0, false, input.nowMs) })
            : t('settingsOverview.machineUnreachableFromHome');
    const presentation = input.managed ?? resolveWorkStatusTone({ kind: 'machine', facts: {
        online: input.reachability === 'unknown' ? null : online, word, needsYouCount: 0, runningSessionCount: 0,
    } });
    const resourceAbsent = presentation.state === 'resource_absent';
    return {
        online: online && !resourceAbsent,
        unreachableFromHome: !input.managed && input.reachability === 'unreachable' && !showLastSeen,
        status: resourceAbsent ? 'offline' : input.reachability === 'unknown' ? 'unknown' : online ? 'online' : 'offline',
        label: presentation.word,
        nativeWord: input.managed?.word ?? null,
        nativeState: input.managed?.state ?? null,
        nextAction: !input.managed && input.reachability === 'unreachable' ? 'retry' : null,
        showStatus: Boolean(input.managed) || input.reachability === 'unreachable',
        lastSeenAt: showLastSeen && !input.managed ? input.lastSeenAt : null,
    };
}

/** Project/Services consume the same words as machine rows, without retaining protected inventory. */
export function describeMachinePresenceSummary(summary: MachinePresenceSummary, nowMs?: number): MachineRuntimePresence {
    return presentMachinePresence({ reachability: summary.reachability,
        presenceOnline: summary.presenceOnline ?? null,
        lastSeenAt: summary.lastSeenAt ?? null,
        nowMs,
        managed: resolveManagedMachineWorkStatus({ online: summary.reachability === 'reachable',
            nativeState: summary.nativeState, machineName: summary.name ?? '' }),
    });
}

export function describeMachineRuntimePresence(
    machine: MachinePresenceV1 & Readonly<{ id?: string; presence?: null }>
        & Partial<Pick<MachineDisplayRenderable, 'activity' | 'metadata' | 'managedMachineRef' | 'availability' | 'managedInputRuntime' | 'replacedByMachineId'>>,
    nowMs?: number,
    managedPresence?: MachineManagedPresence | null,
    scope?: MachineReachabilityScope | null,
    connection?: 'reachable' | 'unreachable' | 'unknown',
): MachineRuntimePresence {
    if (machine.presence === null) return { online: false, status: 'unknown', label: '', unreachableFromHome: false, nextAction: null, showStatus: false, nativeWord: null, lastSeenAt: null };
    const activity = readMachineActivity(machine);
    // Keep the admitted row identity so the activity owner's unanswered presence is preserved.
    const reachability = connection ?? (machine.id
        ? resolveMachineReachability(scope, machine as MachinePresenceV1 & Readonly<{ id: string }>, nowMs)
        : 'unknown');
    const nativePresence = managedPresence ?? projectMachineManagedPresence(machine);
    return presentMachinePresence({ reachability, presenceOnline: isMachineOnline(machine, nowMs), nowMs,
        lastSeenAt: activity.activeAt ?? null,
        managed: nativePresence?.[reachability === 'reachable' ? 'online' : 'offline'] ?? null,
    });
}

/** Existing row API retains only the rendered line; recovery consumers use the same owner's full result. */
export function describeMachinePresenceLine(
    ...args: Parameters<typeof describeMachineRuntimePresence>
): MachinePresenceLine {
    const { online, status, label } = describeMachineRuntimePresence(...args);
    return { online, status, label };
}
