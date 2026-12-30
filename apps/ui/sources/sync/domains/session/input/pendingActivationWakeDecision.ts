import { PENDING_INPUT_PROTOCOL_VERSION_V2 } from '@happier-dev/protocol/clientCompatibility/primitives';
import { isManagedMachineStartedOnlyByOwnDevicesV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';

import type { ServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { resolveMachineReachability, type MachineReachabilityScope } from '@/sync/domains/machines/reachability/machineReachability';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Machine, Session } from '@/sync/domains/state/storageTypes';

export function resolvePendingActivationWakeOwner(input: Readonly<{
    pendingInputProtocolVersion?: number | null;
    daemonPendingSessionActivationSupported?: boolean | null;
}>): 'daemon' | 'ui' {
    return input.pendingInputProtocolVersion !== undefined
        && input.pendingInputProtocolVersion !== null
        && input.pendingInputProtocolVersion >= PENDING_INPUT_PROTOCOL_VERSION_V2
        && input.daemonPendingSessionActivationSupported === true
        ? 'daemon'
        : 'ui';
}

/** A one-off computer an app created: the Home can't start it, so once it's paused only a device of its person can. */
export function isMachineStartedOnlyByOwnDevices(machine: Pick<Machine, 'managedInputRuntime'>): boolean {
    return isManagedMachineStartedOnlyByOwnDevicesV1(machine.managedInputRuntime);
}

/**
 * A one-off computer that is away: the Home can't start it, only a device of its person can. Its record may still say
 * "running", because the provider paused it and nobody has asked since.
 */
export function isMachineAwayUntilOwnDeviceStartsIt(scope: MachineReachabilityScope, machine: Machine): boolean {
    const runtime = machine.managedInputRuntime;
    return isMachineStartedOnlyByOwnDevices(machine)
        && (runtime?.nativeReady === true || runtime?.wakeState === 'asleep')
        && resolveMachineReachability(scope, machine) === 'unreachable';
}

/** Home's fact: this Machine runs the person's Sessions with its own sign-in, so the app sends it none. */
export function isMachineStartedByWaitingInput(machine: Pick<Machine, 'access'> | null | undefined): boolean {
    return machine?.access?.sessionStart === 'scoped';
}

export async function shouldDelegatePendingActivationToDaemon(input: Readonly<{
    session: Session;
    serverId?: string | null;
    machineId?: string | null;
    getServerFeaturesSnapshot: (params?: { serverId?: string }) => Promise<ServerFeaturesSnapshot>;
    getMachine: (machineId: string, serverId: string | null | undefined) => Machine | null | undefined;
}>): Promise<boolean> {
    const ownerMetadata = readSessionOwnerMetadataView(input.session);
    const machineId = typeof input.machineId === 'string' && input.machineId.trim().length > 0
        ? input.machineId.trim()
        : typeof ownerMetadata?.machineId === 'string'
            ? ownerMetadata.machineId.trim()
            : '';
    if (!machineId) return false;

    const serverId = input.serverId ?? input.session.serverId;
    const machine = input.getMachine(machineId, serverId);
    // Home already chose how this Session can start. The App has no start to issue alongside it.
    if (isMachineStartedByWaitingInput(machine)) return true;

    try {
        const snapshot = await input.getServerFeaturesSnapshot({
            ...(serverId ? { serverId } : {}),
        });
        if (snapshot.status !== 'ready') return false;
        return resolvePendingActivationWakeOwner({
            pendingInputProtocolVersion: snapshot.features.capabilities.session?.pendingInput?.protocolVersion,
            daemonPendingSessionActivationSupported:
                machine?.daemonState?.daemonPendingSessionActivationSupported,
        }) === 'daemon';
    } catch {
        return false;
    }
}
