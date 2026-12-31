import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { readMachineShareExecution } from '@/components/sharing/machines/machineShareTrust';
import { useServerScopedMachine } from '@/sync/store/hooks';
import { readActionApprovalSubject } from './actionApprovalPresentation';
import { useApprovalPrincipalName } from './approvalPrincipalReading';
import { useApprovalReferenceReading } from './approvalReferenceReading';
import { isMachineAccessApproval, readMachineAccessApprovalPrincipal, type MachineAccessApprovalNames } from './machineAccessApproval';

/** The Machine and the recipient of a sharing request, through the same readers as its Details, and how that Machine runs other people's work. */
export function useMachineAccessApprovalNames(request: Readonly<{ actionId: string; actionArgs?: unknown }>, serverId: string | null,
): MachineAccessApprovalNames | undefined {
    const { actionId, actionArgs } = request;
    const { machine, principal } = React.useMemo(() => isMachineAccessApproval(actionId)
        ? { machine: readActionApprovalSubject({ actionId, actionArgs }), principal: readMachineAccessApprovalPrincipal({ actionId, actionArgs }) }
        : { machine: undefined, principal: undefined }, [actionId, actionArgs]);
    const reading = useApprovalReferenceReading(machine, '', serverId);
    const { name } = useApprovalPrincipalName(principal, serverId);
    const execution = useServerScopedMachine(serverId, machine?.kind === 'machine' ? machine.id : null, useShallow(readMachineShareExecution));
    const machineName = reading.named && !reading.resolving ? reading.text : null;
    return React.useMemo(() => isMachineAccessApproval(actionId) ? { machine: machineName, principal: name, execution } : undefined,
        [actionId, machineName, name, execution]);
}
