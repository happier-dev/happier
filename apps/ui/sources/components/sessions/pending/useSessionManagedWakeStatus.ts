import * as React from 'react';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { readManagedWakeAuthorization } from '@/sync/domains/pending/managedWakeProjection';
import { useMachinePresenceSummaries, type MachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import type { UiSessionManagedWakeFacts } from '@/sync/domains/session/attention/runtimePresentation';

const EMPTY_MACHINE_IDS: readonly string[] = Object.freeze([]);

function areManagedWakeMachineSummariesEqual(
    left: readonly MachinePresenceSummary[],
    right: readonly MachinePresenceSummary[],
): boolean {
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i += 1) {
        if (left[i]?.nativeState !== right[i]?.nativeState || left[i]?.nativeReady !== right[i]?.nativeReady) {
            return false;
        }
    }
    return true;
}

/** A mounted row reads its exact Home Machine projection, never pending bodies or protected inventory. */
export function useSessionManagedWakeStatus(session: SessionListRenderableSession | null, serverId: string | null | undefined): UiSessionManagedWakeFacts | null {
    const authorization = session ? readManagedWakeAuthorization(session) : null;
    const machineId = authorization?.managedWakeTargetV1?.enrolledMachineId;
    const machineIds = React.useMemo(() => (machineId ? [machineId] : EMPTY_MACHINE_IDS), [machineId]);
    const machine = useMachinePresenceSummaries(serverId, machineIds, undefined, areManagedWakeMachineSummariesEqual)[0];
    const activationStatus = authorization?.status ?? null;
    const nativeState = machine?.nativeState;
    const nativeReady = machine?.nativeReady;
    return React.useMemo(
        () => (activationStatus !== null && typeof nativeReady === 'boolean'
            ? { managedWakeMachine: { state: nativeState, nativeReady, activationStatus } }
            : null),
        [activationStatus, nativeReady, nativeState],
    );
}
