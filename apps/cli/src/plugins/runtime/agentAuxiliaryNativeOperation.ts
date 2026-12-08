import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { resolveMachineAgentExecutionPlacementV1 } from '@happier-dev/protocol/machines/agentIsolationV1';
import {
    isHostAgentIsolationPolicyUnread,
    refuseIsolationNotReady,
    type HostAgentIsolationLaunchContext,
} from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { prepareRequesterNativeOperation } from '@/daemon/agentIsolation/prepareNativeOperation';
import { readSettledMachineIsolationPolicy } from '@/daemon/agentIsolation/sessionPreparation';
import { resolveAgentLaunchNativeEnvironment } from '@/daemon/agentIsolation/agentLaunchRuntime';
import type { RequesterWorkAttributionV1 } from '@/daemon/lifecycle/requesterWorkAttribution';

/** Auxiliary native reads own a finite lease, independently of any live Session. */
export async function prepareAgentAuxiliaryNativeOperation(input: Readonly<{
    machine: HostAgentIsolationLaunchContext;
    requester: RequesterWorkAttributionV1 | undefined;
    correlationId: string;
    signal: AbortSignal;
}>) {
    input.signal.throwIfAborted();
    const snapshot = await readSettledMachineIsolationPolicy({
        read: () => input.machine.read(),
        isUnread: isHostAgentIsolationPolicyUnread,
        awaitReadable: input.machine.awaitReadable,
        signal: input.signal,
    });
    input.signal.throwIfAborted();
    if (snapshot && isHostAgentIsolationPolicyUnread(snapshot)) {
        refuseIsolationNotReady(snapshot.status, 'agent_isolation_unavailable', 'exec');
    }
    // Auxiliary reads are daemon-managed (`separationRequired: false`): once a
    // readable Machine policy settles to daemon placement (isolation disabled),
    // no isolated native operation lease is needed.
    if (snapshot && resolveMachineAgentExecutionPlacementV1({ policy: snapshot, platform: process.platform }) === 'daemon') {
        return undefined;
    }
    const requester = input.requester;
    if (!requester) throw new PluginError({ code: 'agent_isolation_unavailable',
        message: 'Auxiliary Agent requester is unavailable', retryable: false,
        details: { reason: 'requester_authority_unavailable', phase: 'native_execution_preparation' } });
    let material: ReturnType<Parameters<typeof prepareRequesterNativeOperation>[0]['readMaterial']>;
    return await prepareRequesterNativeOperation({
        requesterIdentity: { kind: 'isolated', requester, separationRequired: false },
        signal: input.signal,
        readMaterial(identity) {
            material ??= { materializationKey: input.correlationId, selectedMaterials: [],
                environment: resolveAgentLaunchNativeEnvironment(identity.home) };
            return material;
        },
    }, { machine: input.machine, homeServerIdentityId: requester.serverId,
        machineId: requester.machineId, installationId: requester.installationId });
}
