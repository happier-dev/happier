import { isManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { resolveWorkspaceSyncExecutionMachineIdV1 } from '@happier-dev/protocol/workspaces/workspaceSyncTopology';

import { useManagedMachineName } from '@/components/approvals/approvalReferenceReading';
import { describeManagedCheckoutPlace } from '@/components/projects/shell/projectCheckoutPlace';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { useMachineDisplayById } from '@/sync/domains/state/storage';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';

/**
 * Details chrome needs the selected Machine's name, not its runtime inventory. A folder on a server is named as in
 * the Project header: the server, and the Machine it is reached through.
 */
export function useWorkspaceDetailsMachineName(ref: WorkspaceRefV1): string {
    const managed = isManagedWorkspaceRefV2(ref) ? ref : null;
    const managedName = useManagedMachineName(managed ? ref.serverId : null, managed?.managedId ?? null);
    const machineId = resolveWorkspaceSyncExecutionMachineIdV1(ref);
    const machineName = useMachineDisplayById(machines => getMachineDisplayName(machines[machineId] ?? null) ?? machineId);
    if (!managed) return machineName;
    const { name, hint } = describeManagedCheckoutPlace({ controllerMachineId: machineId, managedName,
        machineNameParts: () => ({ name: machineName, hint: null }) }).machineNameParts;
    return [name, hint].filter(Boolean).join(' · ');
}
