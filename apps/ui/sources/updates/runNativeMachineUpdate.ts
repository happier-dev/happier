import { getInstallablesRegistryEntries } from '@/capabilities/installablesRegistry';
import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';

import type { UpdateItem } from './items/updateItem';

export async function runNativeMachineUpdate(item: UpdateItem, execute: ReturnType<typeof useMountedActionExecution>['execute']) {
    if (item.action.kind !== 'run') return;
    if (item.subject.kind === 'agent-cli') {
        await execute('machines.agents.install', { machineId: item.machineId, agentId: item.subject.agentId,
            intent: 'update', consent: { vendorRecipe: true } });
    } else if (item.subject.kind === 'installable') {
        const key = item.subject.key;
        const entry = getInstallablesRegistryEntries().find(candidate => candidate.key === key);
        if (entry) await execute('machines.capabilities.install', { machineId: item.machineId,
            capabilityId: entry.capabilityId, method: 'upgrade' });
    }
}
