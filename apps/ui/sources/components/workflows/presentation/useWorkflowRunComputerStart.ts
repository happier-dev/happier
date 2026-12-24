import * as React from 'react';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { ManagedMachineReadSnapshotV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { readManagedLaunchName } from '@/components/approvals/approvalReferenceReading';
import type { ManagedMachineCreationProgress } from '@/components/settings/machines/managed/managedMachineCreation';
import { presentManagedCreationRun } from '@/components/settings/machines/managed/managedCreationProgressPresentation';
import { isManagedMachineResourceAbsent } from '@/components/settings/machines/managed/managedMachineResource';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { t } from '@/text';

/** What the Home's own row says about a computer it is still starting. Null once it is no longer on its way. */
function readComputerStartProgress(machine: ManagedMachineReadSnapshotV1): ManagedMachineCreationProgress | null {
    if (machine.creationState !== 'active' || machine.archivedAt !== undefined || machine.cleanup || machine.desired === 'delete'
        || isManagedMachineResourceAbsent(machine)) return null;
    const { id: managedId, enrolledMachineId: machineId, machineSetup } = machine;
    if (!machineId) return machine.allocation === 'bound' ? { kind: 'enrollment_pending', managedId } : { kind: 'acquiring', managedId };
    return machineSetup?.state === 'pending' || machineSetup?.state === 'running'
        ? { kind: 'setup_pending', managedId, machineId, state: machineSetup.state, machineSetup }
        : { kind: 'ready', managedId, machineId };
}

/**
 * What happens to the cloud computer a waiting Run needs ("Starting Always on · Install Happier"), from the Home's row of
 * the computer it makes for that Run, in the creation owner's words. Null for every other Run, and for a person the Home
 * does not tell which computer it is.
 */
export function useWorkflowRunComputerStart(serverId: string | null | undefined,
    run: Pick<WorkflowRunSummaryV1, 'id' | 'state' | 'machineId'> | null | undefined, active: boolean): string | null {
    const runId = active && serverId && run?.state === 'queued' && run.machineId === null ? run.id : null;
    const homes = React.useMemo(() => runId && serverId ? [serverId] : [], [runId, serverId]);
    const { machinesByServerId } = useManagedMachineInventory(homes);
    const machine = runId && serverId ? machinesByServerId[serverId]?.find(row => row.creationRequestId === runId) : undefined;
    if (!machine) return null;
    const progress = readComputerStartProgress(machine);
    const start = progress && presentManagedCreationRun(readManagedLaunchName(machine) ?? t('common.machine'), progress);
    return start ? joinHappierFacts(start.title, start.steps.find(step => step.state === 'running')?.label) : null;
}
