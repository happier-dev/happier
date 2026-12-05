import * as React from 'react';

import { useMachinePresenceSnapshot, type MachinePresenceTarget } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { createMachineFleetPresenceCounts, resolveMachineFleetPresence } from '@/sync/domains/machines/reachability/machineReachability';
import { readMachineActivity } from '@/sync/domains/machines/machineActivity';
import { captureServerProfileScopeResolver } from '@/sync/domains/server/serverProfiles';
import { describeMachineRuntimePresence } from '@/utils/sessions/machinePresenceLine';
import { reconcileStableRows } from '@/hooks/session/reconcileStableRows';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { selectMachineFleet, selectVisibleMachineInventory } from '@/sync/domains/machines/identity/filterVisibleMachines';
import { getStorage, useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { resolveMachinesForActiveServerFromState } from '@/sync/store/domains/machines/resolveMachinesForActiveServerFromState';
import type { ActiveSelectionMachineGroup } from '../hooks/useActiveSelectionMachineGroups';
import { useManagedMachineActionOperations } from '@/sync/domains/actionOperations/useActionOperations';
import type { ActionOperationManagedMachineQuery } from '@/sync/domains/actionOperations/qualifiedActionOperation';
import { readManagedInstallationPrompt } from '../managed/managedCreationPresentation';
import { useHomeManagedMachineMembershipSource, type ManagedMachineMembershipInput } from '../managed/useManagedMachineInventory';

import { buildMachineCollection, reconcileMachineCollection, managedMachineConsentKey, machineCollectionRowKey, selectMachineCollectionMembership, type MachineCollection, type MachineCollectionRow } from './machineCollectionModel';

/** Structural inventory changes rebuild the collection; presence belongs to its visible leaves. */
export function useMachineCollection(input: Omit<Parameters<typeof buildMachineCollection>[0], 'nowMs' | 'creationOperations' | 'awaitingConsent'>): MachineCollection {
    const language = usePreferredLanguage();
    const { groups, groupedByHome, query, managedByServerId, managedFirstAnswerPending, presetsByServerId, teamNamesByServerId } = input;
    const receiptQueries = React.useMemo(() => {
        const queries = new Map<string, ActionOperationManagedMachineQuery>();
        for (const group of groups) for (const machine of managedByServerId?.[group.serverId] ?? []) {
            queries.set(managedMachineConsentKey(group.serverId, machine.id), {
                serverId: group.serverId, accountId: group.accountScope?.accountId ?? null,
                machineId: machine.controller?.machineId ?? '', managedId: machine.id, managedMachine: machine,
                homeId: machine.homeId, enrolledMachineId: machine.enrolledMachineId,
            });
        }
        return queries;
    }, [groups, managedByServerId]);
    const creationOperations = useManagedMachineActionOperations(receiptQueries);
    const awaitingConsent = React.useMemo(() => {
        const awaiting = new Set<string>();
        for (const [key, operation] of creationOperations) {
            if (readManagedInstallationPrompt(operation)) awaiting.add(key);
        }
        return awaiting;
    }, [creationOperations]);
    const published = React.useRef<MachineCollection | null>(null);
    // The collection is rebuilt from its inputs; rows are reconciled by key against the one published last,
    // so every consumer (index, rail, popover) sees one new row for one changed Machine.
    return React.useMemo(() => {
        published.current = reconcileMachineCollection(published.current, buildMachineCollection({
            groups, groupedByHome, query, managedByServerId, managedFirstAnswerPending, presetsByServerId, teamNamesByServerId, awaitingConsent, creationOperations, nowMs: Date.now(),
        }));
        return published.current;
    }, [language, groups, groupedByHome, query, managedByServerId, managedFirstAnswerPending, presetsByServerId, teamNamesByServerId, awaitingConsent, creationOperations]);
}

/** Row badges and aggregate badges share the same canonical presence projection. */
export function useMachineCollectionPresenceRows<Row extends MachineCollectionRow>(rows: readonly Row[], showLastSeen = false): readonly Row[] {
    type PresenceMachine = NonNullable<MachineCollectionRow['presenceSource']>['machine'];
    const rowIndices = React.useMemo(() => {
        const byMachine = new Map<PresenceMachine, number[]>();
        for (const [index, row] of rows.entries()) {
            if (!row.presenceSource) continue;
            const machine = row.presenceSource.machine;
            const indices = byMachine.get(machine);
            if (indices) indices.push(index);
            else byMachine.set(machine, [index]);
        }
        return byMachine;
    }, [rows]);
    const readMachines = React.useMemo(() => {
        const machines = [...rowIndices.keys()];
        return () => machines;
    }, [rowIndices]);
    const previous = React.useRef<readonly Row[]>(rows);
    const readSnapshot = React.useMemo(() => {
        let current = previous.current;
        return (nowMs: number, changedActivity?: ReadonlySet<PresenceMachine>) => {
            const resolveScopeId = captureServerProfileScopeResolver();
            const projectRow = (row: Row): Row => {
                const source = row.presenceSource;
                if (!source) return row;
                const connection = resolveMachineFleetPresence(source.scope, source.machine, nowMs, resolveScopeId);
                const fleetPresence = row.fleetPresence?.member === connection.member && row.fleetPresence.online === connection.online
                    && row.fleetPresence.reachability === connection.reachability ? row.fleetPresence : connection;
                const presence = describeMachineRuntimePresence(source.machine, nowMs, source.managedPresence, source.scope, fleetPresence.reachability);
                const presenceWord = presence.showStatus ? presence.label : undefined;
                const activeAt = showLastSeen && row.kind === 'machine' && presence.status === 'offline'
                    ? readMachineActivity(source.machine).activeAt : undefined;
                const lastSeenAt = typeof activeAt === 'number' && activeAt > 0 ? activeAt : undefined;
                return row.fleetPresence === fleetPresence && row.online === presence.online && row.status === presence.status
                    && row.presence === presence.label && row.presenceWord === presenceWord && row.lastSeenAt === lastSeenAt
                    ? row : { ...row, fleetPresence, online: presence.online, status: presence.status, presence: presence.label, presenceWord, lastSeenAt };
            };
            if (changedActivity) {
                let next: Row[] | undefined;
                for (const machine of changedActivity) {
                    for (const index of rowIndices.get(machine) ?? []) {
                        const before = current[index]!;
                        const row = projectRow(before);
                        if (row === before) continue;
                        next ??= current.slice();
                        next[index] = row;
                    }
                }
                if (next) current = next;
            } else {
                current = reconcileStableRows(current, rows.map(projectRow), machineCollectionRowKey);
            }
            previous.current = current;
            return current;
        };
    }, [rowIndices, rows, showLastSeen]);
    const targets = React.useMemo(() => rows.flatMap(row => row.presenceSource?.machine.id
        ? [{ serverId: row.serverId, machineIds: [row.presenceSource.machine.id] }] : []), [rows]);
    return useMachinePresenceSnapshot(readMachines, readSnapshot, targets);
}

export function useMachineCollectionRowPresence(row: MachineCollectionRow): MachineCollectionRow {
    const rows = React.useMemo(() => [row], [row]);
    return useMachineCollectionPresenceRows(rows)[0]!;
}

type CollectionPresenceGroup = Pick<ActiveSelectionMachineGroup, 'serverId' | 'accountScope' | 'machines'>;
type CollectionPresenceSource = Omit<CollectionPresenceGroup, 'machines'> & {
    readMachines: () => CollectionPresenceGroup['machines'];
    machineIds?: readonly string[];
};

function useMachineCollectionPresence(
    sources: readonly CollectionPresenceSource[],
    readManaged: (serverId: string) => ManagedMachineMembershipInput,
    subscribeToMembership?: (listener: () => void) => () => void,
) {
    const readMembership = React.useMemo(() => {
        const readers = sources.map(source => {
            let previous: { machines: CollectionPresenceGroup['machines']; enrolled: CollectionPresenceGroup['machines'];
                managed: ManagedMachineMembershipInput['machines'];
                accountScope: CollectionPresenceSource['accountScope']; count: number } | undefined;
            return () => {
                const managed = readManaged(source.serverId);
                if (managed.firstAnswerPending) return [];
                const machines = source.readMachines();
                if (previous?.machines === machines && previous.managed === managed.machines) return [previous];
                const selected = selectMachineCollectionMembership(machines, managed.machines);
                previous = { machines, managed: managed.machines, enrolled: selectMachineFleet(selected.currentEnrolled),
                    accountScope: source.accountScope, count: selected.count };
                return [previous];
            };
        });
        return () => readers.flatMap(read => read());
    }, [sources, readManaged]);
    const readMachines = React.useCallback(() => readMembership().flatMap(home => home.enrolled), [readMembership]);
    const readSnapshot = React.useMemo(() => {
        type Machine = CollectionPresenceGroup['machines'][number];
        type Enrollment = Readonly<{ machine: Machine; accountScope: CollectionPresenceGroup['accountScope'] }>;
        const rows = new Map<Machine, Enrollment[]>();
        const tally = createMachineFleetPresenceCounts<Enrollment>();
        let total = 0;
        return (nowMs: number, changedActivity?: ReadonlySet<Machine>) => {
            const resolveScopeId = captureServerProfileScopeResolver();
            const update = (row: Enrollment) => tally.update(row, resolveMachineFleetPresence(row.accountScope, row.machine, nowMs, resolveScopeId));
            if (changedActivity) {
                for (const machine of changedActivity) for (const row of rows.get(machine) ?? []) update(row);
            } else {
                rows.clear();
                tally.reset();
                total = 0;
                for (const { accountScope, enrolled, count } of readMembership()) {
                    total += count;
                    for (const machine of enrolled) {
                        const row = { machine, accountScope };
                        const existing = rows.get(machine);
                        if (existing) existing.push(row);
                        else rows.set(machine, [row]);
                        update(row);
                    }
                }
            }
            // Retained history and standalone creations have no current connection to classify.
            const { online, offline } = tally.read();
            return { online, offline, unknown: total - online - offline };
        };
    }, [readMembership]);
    const targets = React.useMemo((): readonly MachinePresenceTarget[] => sources.map(source => ({
        serverId: source.serverId, machineIds: source.machineIds,
    })), [sources]);
    const areEqual = React.useCallback((left: ReturnType<typeof readSnapshot>, right: ReturnType<typeof readSnapshot>) =>
        left.online === right.online && left.offline === right.offline && left.unknown === right.unknown, []);
    return useMachinePresenceSnapshot(readMachines, readSnapshot, targets, areEqual, undefined, subscribeToMembership);
}

/** Badge reachability is a projection of the same membership as the collection. */
export function useMachineFleetPresence(
    groups: readonly CollectionPresenceGroup[],
    managedByServerId?: Parameters<typeof buildMachineCollection>[0]['managedByServerId'],
    managedFirstAnswerPending = false,
) {
    const sources = React.useMemo(() => groups.map(group => ({
        serverId: group.serverId, accountScope: group.accountScope,
        readMachines: () => group.machines, machineIds: group.machines.map(machine => machine.id),
    })), [groups]);
    const readManaged = React.useCallback((serverId: string) => ({
        machines: managedByServerId?.[serverId], firstAnswerPending: managedFirstAnswerPending,
    }), [managedByServerId, managedFirstAnswerPending]);
    return useMachineCollectionPresence(sources, readManaged);
}

/** This Home's badges need membership and reachability without building collection rows. */
export function useHomeMachineCollectionPresence() {
    const scope = useActiveServerAccountScope();
    const membership = useHomeManagedMachineMembershipSource(scope?.serverId);
    const store = getStorage();
    // The closed rail and Settings leaf subscribe to the count, so metadata and heartbeat-only
    // changes cannot redraw them. Resolve the same exact Home for both enrollment and managed inventory.
    const sources = React.useMemo(() => scope ? [{
        serverId: scope.serverId, accountScope: scope,
        readMachines: () => selectVisibleMachineInventory(resolveMachinesForActiveServerFromState(store.getState(), scope)),
    }] : [], [scope, store]);
    return useMachineCollectionPresence(sources, membership.read, membership.subscribe);
}
