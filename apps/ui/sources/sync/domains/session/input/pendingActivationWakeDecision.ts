import { PENDING_INPUT_PROTOCOL_VERSION_V2 } from '@happier-dev/protocol/clientCompatibility/primitives';

import type { ServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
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

/** Home's fact: this Machine runs the person's Sessions with its own sign-in, so the app sends it none. */
export function isMachineStartedByWaitingInput(machine: Pick<Machine, 'access'> | null | undefined): boolean {
    return machine?.access?.sessionStart === 'scoped';
}

export async function shouldDelegatePendingActivationToDaemon(input: Readonly<{
    session: Session;
    serverId?: string | null;
    machineId?: string | null;
    getServerFeaturesSnapshot: (params?: { serverId?: string }) => Promise<ServerFeaturesSnapshot>;
    getMachine: (machineId: string) => Machine | null | undefined;
}>): Promise<boolean> {
    const ownerMetadata = readSessionOwnerMetadataView(input.session);
    const machineId = typeof input.machineId === 'string' && input.machineId.trim().length > 0
        ? input.machineId.trim()
        : typeof ownerMetadata?.machineId === 'string'
            ? ownerMetadata.machineId.trim()
            : '';
    if (!machineId) return false;

    try {
        const serverId = input.serverId ?? input.session.serverId;
        const snapshot = await input.getServerFeaturesSnapshot({
            ...(serverId ? { serverId } : {}),
        });
        if (snapshot.status !== 'ready') return false;
        return resolvePendingActivationWakeOwner({
            pendingInputProtocolVersion: snapshot.features.capabilities.session?.pendingInput?.protocolVersion,
            daemonPendingSessionActivationSupported:
                input.getMachine(machineId)?.daemonState?.daemonPendingSessionActivationSupported,
        }) === 'daemon';
    } catch {
        return false;
    }
}
