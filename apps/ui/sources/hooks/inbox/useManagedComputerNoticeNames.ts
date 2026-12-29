import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { readAdmittedManagedEnrollmentName, subscribeAdmittedManagedEnrollmentName } from '@/components/settings/machines/managed/managedMachineInventorySnapshotReader';
import type { AccountNoticeArtifact } from '@/sync/domains/artifacts/usageNoticeArtifacts';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { getServerProfileById, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { useServerScopedMachineRecordSelection } from '@/sync/store/hooks';
import { readMachineName, readManagedMachineNameReference } from '@/utils/sessions/machineDisplayNames';

export function useManagedComputerNoticeNames(notices: readonly AccountNoticeArtifact[]): ReadonlyMap<AccountNoticeArtifact, string> {
    const targets = React.useMemo(() => notices.flatMap(notice => {
        const { source } = notice.header;
        const { ownerAccountId, sourceServerId } = notice.artifact;
        if (!ownerAccountId || !sourceServerId || source.kind !== 'host' || source.topic !== 'managed_computer'
            || source.cause === 'spending_limit' || source.target.kind === 'provider') return [];
        const serverId = resolveServerProfileScopeIdForIdentifier(sourceServerId) || sourceServerId;
        return [{ notice, target: source.target, scope: { serverId, accountId: ownerAccountId } }];
    }), [notices]);
    const machineTargets = React.useMemo(() => targets.flatMap(({ scope, target }) =>
        target.kind === 'machine' ? [{ serverId: scope.serverId, machineId: target.id }] : []), [targets]);
    const machines = useServerScopedMachineRecordSelection(machineTargets, state => machineTargets.map(({ serverId, machineId }) => {
        const machine = resolveServerScopedMachine(state, serverId, machineId);
        // An Inbox sentence may show an explicit display name or launch name, never a hostname.
        return readMachineName(machine && { ...machine, metadata: { displayName: machine.metadata?.displayName } })
            ?? readManagedMachineNameReference(machine);
    }), true);
    const requests = React.useMemo(() => {
        let machineIndex = 0;
        return targets.map(({ target, scope }) => {
            if (target.kind === 'machine') {
                const name = machines[machineIndex++];
                if (typeof name === 'string') return name;
                return name?.homeId ? { scope, homeId: name.homeId, managedId: name.managedId, enrolledMachineId: target.id }
                    : undefined;
            }
            const homeId = getServerProfileById(scope.serverId)?.serverIdentityId;
            return homeId ? { scope, homeId, managedId: target.id } : undefined;
        });
    }, [targets, machines]);
    const subscribe = React.useCallback((listener: () => void) => {
        const releases = requests.flatMap(request => request && typeof request !== 'string'
            ? [subscribeAdmittedManagedEnrollmentName(request, listener)] : []);
        return () => { for (const release of releases) release(); };
    }, [requests]);
    const readNames = useShallow(() => requests.map(request => request && typeof request !== 'string'
        ? readAdmittedManagedEnrollmentName(request) : request));
    const snapshot = () => readNames(undefined);
    const names = React.useSyncExternalStore(subscribe, snapshot, snapshot);
    return React.useMemo(() => new Map(targets.flatMap(({ notice }, index) => {
        const name = names[index];
        return name ? [[notice, name] as const] : [];
    })), [targets, names]);
}
