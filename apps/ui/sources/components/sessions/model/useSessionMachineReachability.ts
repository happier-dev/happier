import * as React from 'react';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useMachinePresenceSummary } from './useMachinePresenceSummary';
import {
    resolveSessionMachineReachability,
    type SessionMachineReachability,
} from '@/components/sessions/model/resolveSessionMachineReachability';
import { useSessionMachineDisplayIdentity, useSessionMachineTarget } from '@/components/sessions/model/useSessionMachineTarget';
import { describeMachinePresenceSummary } from '@/utils/sessions/machinePresenceLine';

export type SleepingComputer = Readonly<{ wakesOnAnswer: boolean }>;
const WAKES_ON_ANSWER: SleepingComputer = Object.freeze({ wakesOnAnswer: true });
const STAYS_ASLEEP: SleepingComputer = Object.freeze({ wakesOnAnswer: false });

export function useSessionReachableMachineTarget(sessionId: string, serverId?: string | null): { machineId: string; basePath: string } | null {
    const resolvedSessionId = normalizeSessionId(sessionId);
    return useSessionMachineTarget(resolvedSessionId, serverId);
}

export function useSessionMachineReachability(sessionId: string, serverId?: string | null, observedSession?: Session | null): Readonly<{
    machineReachable: boolean;
    machineOnline: boolean;
    machineRpcTargetAvailable: boolean;
    machineReachability: SessionMachineReachability;
    /** The machine's last heartbeat, said only while it is unreachable: the honest time of the last known state. */
    machineLastSeenAt: number | null;
    /** A created machine's native power word ("Asleep", "Starting") with its name; null when there is none to say. */
    machinePower: Readonly<{ machineName: string | null; word: string }> | null;
    /** The created computer sleeps, and whether an accepted answer wakes it, as its Home says; null while it doesn't sleep. */
    sleepingComputer: SleepingComputer | null;
}> {
    const machineTarget = useSessionReachableMachineTarget(sessionId, serverId);
    const observedMetadata = React.useMemo(() => observedSession === undefined || observedSession === null ? undefined
        : readSessionOwnerMetadataView(observedSession) ?? undefined, [observedSession]);
    const displayIdentity = useSessionMachineDisplayIdentity(sessionId, serverId, observedMetadata);
    const resolvedMachineId = (observedMetadata === undefined
        ? machineTarget?.machineId ?? displayIdentity.machineId
        : displayIdentity.machineId) || null;

    const presence = useMachinePresenceSummary(serverId, resolvedMachineId);
    const machineKnown = presence.machineIsKnown ?? presence.reachability !== 'unknown';
    const machineOnline = presence.reachability === 'reachable';

    const machineReachable = resolveSessionMachineReachability({
        machineIsKnown: machineKnown,
        machineIsOnline: machineOnline,
    });
    const machineReachability = presence.reachability;

    const machineRpcTargetAvailable = Boolean(machineTarget?.basePath && machineTarget.machineId === resolvedMachineId && machineReachable);

    const machineLastSeenAt = presence.lastSeenAt ?? null;
    // The same presence owner the Machines rail and picker read: native lifecycle words only, never connectivity.
    const machinePowerWord = describeMachinePresenceSummary(presence).nativeWord ?? null;
    const machineName = presence.name;
    const machinePower = React.useMemo(() => machinePowerWord ? { machineName, word: machinePowerWord } : null,
        [machineName, machinePowerWord]);

    const sleepingComputer = presence.nativeState !== 'asleep' || machineOnline ? null
        : presence.asleepWake === 'onSend' ? WAKES_ON_ANSWER : STAYS_ASLEEP;

    return React.useMemo(() => ({
        machineReachable,
        machineOnline,
        machineRpcTargetAvailable,
        machineReachability,
        machineLastSeenAt,
        machinePower,
        sleepingComputer,
    }), [machineReachability, machineReachable, machineRpcTargetAvailable, machineOnline, machineLastSeenAt, machinePower, sleepingComputer]);
}
