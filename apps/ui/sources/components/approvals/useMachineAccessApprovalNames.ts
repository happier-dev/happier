import * as React from 'react';

import { readActionApprovalSubject } from './actionApprovalPresentation';
import { useApprovalPrincipalName } from './approvalPrincipalReading';
import { useApprovalReferenceReading } from './approvalReferenceReading';
import { isMachineAccessApproval, readMachineAccessApprovalPrincipal, type MachineAccessApprovalNames } from './machineAccessApproval';

/** The Machine and the recipient of a sharing request, through the same readers as its Details. */
export function useMachineAccessApprovalNames(request: Readonly<{ actionId: string; actionArgs?: unknown }>, serverId: string | null,
): MachineAccessApprovalNames | undefined {
    const { actionId, actionArgs } = request;
    const { machine, principal } = React.useMemo(() => isMachineAccessApproval(actionId)
        ? { machine: readActionApprovalSubject({ actionId, actionArgs }), principal: readMachineAccessApprovalPrincipal({ actionId, actionArgs }) }
        : { machine: undefined, principal: undefined }, [actionId, actionArgs]);
    const reading = useApprovalReferenceReading(machine, '', serverId);
    const { name } = useApprovalPrincipalName(principal, serverId);
    const machineName = reading.named && !reading.resolving ? reading.text : null;
    return React.useMemo(() => isMachineAccessApproval(actionId) ? { machine: machineName, principal: name } : undefined, [actionId, machineName, name]);
}
