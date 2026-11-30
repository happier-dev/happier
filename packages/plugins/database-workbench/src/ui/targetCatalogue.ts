import { createCanonicalJsonSigningInput } from '@happier-dev/plugin-sdk';
import type { DatabaseDescriptorV1, DatabaseTargetsListInputV1 } from '@happier-dev/plugin-sdk/database';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { workbenchTargetKey } from '../targetIdentity.js';
import type { DatabaseTargets, WorkbenchClient } from './models.js';
import { databaseEngineName, databaseFacts } from './surface/engines.js';

export async function readTargetCatalogue(
    client: Pick<WorkbenchClient, 'targets' | 'machineDisplayName'>,
    scope: DatabaseTargetsListInputV1['scope'],
    signal: AbortSignal,
    descriptors: Map<string, DatabaseDescriptorV1>,
    selectedTarget?: DatabaseDescriptorV1,
): Promise<DatabaseTargets> {
    // An exact page already holds the descriptor from its target read.
    const result: Awaited<ReturnType<WorkbenchClient['targets']>> = selectedTarget
        ? { targets: [selectedTarget], completeness: { complete: true } }
        : await client.targets({ scope }, signal);
    const machineReads = new Map<string, ReturnType<NonNullable<WorkbenchClient['machineDisplayName']>>>();
    const targets = await Promise.all(result.targets.map(async descriptor => {
        const targetKey = workbenchTargetKey(descriptor.target);
        descriptors.set(targetKey, descriptor);
        const source = descriptor.target.kind === 'worktree' ? descriptor.target.source : undefined;
        const { serverId, machineId } = descriptor.placement;
        const machineKey = JSON.stringify([serverId, machineId]);
        if (client.machineDisplayName && !machineReads.has(machineKey)) {
            machineReads.set(machineKey, client.machineDisplayName({ serverId, machineId }, { signal }));
        }
        const machine = await machineReads.get(machineKey);
        return { targetKey, target: descriptor.target, name: descriptor.label, engineLabel: databaseEngineName(descriptor.engine),
            facts: databaseFacts(descriptor), connectedBy: source?.kind === 'service' ? null : descriptor.origin.label,
            endpointLabel: descriptor.endpointLabel ?? null, relationCount: null,
            machineLabel: machine?.status === 'ready' ? machine.displayName : null };
    }));
    return { targets, looked: result.dotenvFilesRead ?? [], completeness: result.completeness };
}

export function equivalentTargetCatalogue(previous: DatabaseTargets, next: DatabaseTargets): boolean {
    return createCanonicalJsonSigningInput(projectNativeJsonValueForTransport(previous)) ===
        createCanonicalJsonSigningInput(projectNativeJsonValueForTransport(next));
}
