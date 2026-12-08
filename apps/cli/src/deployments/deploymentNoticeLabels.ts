import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { listCurrentAccountMachines } from '@/api/machine/resolveCurrentAccountMachineTarget';
import { logger } from '@/ui/logger';

/** Machine metadata decoding and display-name precedence stay with the Machine owner. */
export async function readDeploymentNoticeMachineLabels(
    input: Omit<Parameters<typeof listCurrentAccountMachines>[0], 'machineIds'> & Readonly<{ machineIds: readonly string[] }>,
): Promise<Map<string, string>> {
    const machineIds = [...new Set(input.machineIds)];
    if (machineIds.length === 0) return new Map();
    try {
        const machines = await listCurrentAccountMachines({ ...input, machineIds });
        return new Map(machines.filter(machine => machine.label !== machine.id).map(machine => [machine.id, machine.label]));
    } catch (error) {
        if (!input.signal?.aborted) logger.warnLocalFile('[deploymentHealth] Machine names unavailable', {
            failureCause: projectActionFailureCauseV1(error, 'deployment.notice.machine_labels', { allowUnknownErrorCode: false }),
        });
        return new Map();
    }
}
