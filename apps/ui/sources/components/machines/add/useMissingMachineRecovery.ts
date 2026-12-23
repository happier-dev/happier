import * as React from 'react';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

import { machineCollectionHref, managedMachineConsentKey } from '@/components/settings/machines/collection/machineCollectionModel';
import { describeManagedCreation, isManagedMachineListArchived } from '@/components/settings/machines/managed/managedCreationPresentation';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import type { ActionOperationManagedMachineQuery } from '@/sync/domains/actionOperations/qualifiedActionOperation';
import { useManagedMachineActionOperations } from '@/sync/domains/actionOperations/useActionOperations';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';

import { presentMachineAddSheet } from './presentMachineAddSheet';

export type MissingMachineRecovery = Readonly<{
    /** Said instead of "add a machine" once a cloud machine is on its way, or when making it stopped. */
    sentence?: string;
    action: Readonly<{ label: string; onPress: () => void }>;
}>;

/**
 * The way forward on a page that needs a machine while its Home has none: the one Connect a machine sheet over that
 * page (your own machine, or one created in the cloud), then the made machine's own state. That state is the Home's
 * record, so leaving and coming back reads the same; the page itself continues when the machine joins.
 */
export function useMissingMachineRecovery(input: Readonly<{ serverId: string | null; missing: boolean }>): MissingMachineRecovery {
    const { serverId, missing } = input;
    const router = useRouter();
    const { binding } = useServerCredentialAccountScopeBinding(missing ? serverId : null);
    const accountId = binding?.accountId ?? null;
    const { machinesByServerId } = useManagedMachineInventory(React.useMemo(() => missing && serverId ? [serverId] : [], [missing, serverId]));
    const pending = React.useMemo(() => missing && serverId
        ? machinesByServerId[serverId]?.filter(machine => !machine.enrolledMachineId && !isManagedMachineListArchived(machine)) ?? []
        : [], [machinesByServerId, missing, serverId]);
    const operations = useManagedMachineActionOperations(React.useMemo(() => new Map(serverId ? pending.map(machine => [
        managedMachineConsentKey(serverId, machine.id), {
            serverId, accountId, machineId: machine.controller?.machineId ?? '', managedId: machine.id, managedMachine: machine,
            homeId: machine.homeId,
        } satisfies ActionOperationManagedMachineQuery] as const) : []), [accountId, pending, serverId]));
    return React.useMemo(() => {
        const made = serverId ? pending.map(machine => {
            const creation = describeManagedCreation(machine, { operation: operations.get(managedMachineConsentKey(serverId, machine.id)) ?? null });
            const onItsWay = !creation.banner && (creation.tone === 'pending' || creation.tone === 'neutral');
            return { machine, onItsWay, line: creation.line };
        }) : [];
        const current = made.find(candidate => candidate.onItsWay) ?? made[0];
        if (serverId && current) {
            const href = machineCollectionHref({ kind: 'managed', managedId: current.machine.id, serverId });
            return {
                sentence: current.onItsWay
                    ? t('addFlows.cloudMachineBeingSetUp', { machine: current.machine.launch?.name ?? t('common.machine') }) : current.line,
                action: { label: t('runs.openMachine'), onPress: () => { runGuardedNavigation(() => router.push(href as never)); } },
            };
        }
        return { action: { label: t('settings.addMachine'), onPress: () => {
            presentMachineAddSheet({ purpose: 'machine', ...(serverId ? { serverId } : {}), onUseMachine: () => {},
                ...(serverId && accountId ? { createConfiguration: { serverId, accountId, preset: null, startsSession: false } } : {}) });
        } } };
    }, [accountId, operations, pending, router, serverId]);
}
