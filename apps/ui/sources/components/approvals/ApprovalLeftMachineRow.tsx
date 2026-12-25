import * as React from 'react';
import { useRouter } from 'expo-router';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { describeManagedCreation, isManagedMachineListArchived } from '@/components/settings/machines/managed/managedCreationPresentation';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { Item } from '@/components/ui/lists/Item';
import { t } from '@/text';

import { readManagedLaunchName } from './approvalReferenceReading';

/**
 * The computer that an approved start made before it failed. It stays until somebody deletes it, so the request that
 * made it leads to its page, where Delete is. Nothing for any other request, and nothing once the computer is gone.
 */
export function ApprovalLeftMachineRow(props: Readonly<{
    request: ApprovalRequest;
    serverId: string | null;
    testID: string;
}>): React.ReactElement | null {
    const { request, serverId } = props;
    const router = useRouter();
    // The Home names a computer made for a start by that start's own request.
    const requestId = request.v === 2 && request.status === 'failed' && request.actionId === SESSION_SPAWN_NEW_ACTION_ID_V1
        ? request.executionOriginV1.requestId : null;
    const homes = React.useMemo(() => requestId && serverId ? [serverId] : [], [requestId, serverId]);
    const { machinesByServerId } = useManagedMachineInventory(homes);
    const machine = requestId && serverId ? machinesByServerId[serverId]?.find(row => row.creationRequestId === requestId) : undefined;
    if (!serverId || !machine || isManagedMachineListArchived(machine)) return null;
    const state = describeManagedCreation(machine);
    return (
        <Item
            testID={props.testID}
            title={t('newSession.managedMachine.title')}
            subtitle={joinHappierFacts(readManagedLaunchName(machine) ?? t('common.machine'), state.word ?? state.line)}
            subtitleLines={0}
            onPress={() => router.push(`/settings/machines/managed/${encodeURIComponent(machine.id)}?serverId=${encodeURIComponent(serverId)}` as never)}
        />
    );
}
