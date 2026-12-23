import axios from 'axios';
import { vi } from 'vitest';
import { MachinePublishedRowV1Schema, type MachinePublishedRowV1 } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import {
    MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1,
    MachineReadBatchRequestV1Schema,
    MachineReadBatchResponseV1Schema,
} from '@happier-dev/protocol/machines/machineReadBatchV1';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';

import type { ApiMachineClient } from '@/api/apiMachine';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { RpcHandlerConfig } from '@/api/rpc/types';
import type { MachineActionDirectTargetTransport } from '@/session/actions/cliActionDeps/types';
import { createApiSessionSocketStub } from './backends/apiSessionSocketHarness';

/** Complete plain Machine publication for exact-GET and batch HTTP fixtures. */
export function createPlainPublishedMachineFixture(
    machine: Pick<MachinePublishedRowV1, 'id'> & Partial<MachinePublishedRowV1>,
): MachinePublishedRowV1 {
    return MachinePublishedRowV1Schema.parse({
        managedMachineRef: null, metadata: null, metadataVersion: 1,
        daemonState: null, daemonStateVersion: 0, revokedAt: null, replacedByMachineId: null,
        storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        ...machine,
    });
}

/** Publishes one exact Machine through Home's body-free action bootstrap projection. */
export function installMachineActionBootstrapBatchFixture(machine: Readonly<Pick<MachinePublishedRowV1,
    'id' | 'operationProtocolCapabilities' | 'operationProtocolCapabilitiesRevision'>>) {
    return vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
        const path = new URL(String(url)).pathname;
        if (path !== '/v1/machines/read-batch' || config?.headers?.Accept !== MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1) {
            throw new Error(`Unexpected Machine action bootstrap POST ${path}`);
        }
        const { machineIds } = MachineReadBatchRequestV1Schema.parse(body);
        return { status: 200, data: MachineReadBatchResponseV1Schema.parse({ results: [...new Set(machineIds)].map(machineId =>
            machineId === machine.id ? { machineId, status: 'found', machine: createPlainPublishedMachineFixture(machine) }
                : { machineId, status: 'not_found' },
        ) }) };
    });
}

/** Installed local Machine RPC boundary beside an in-process Session transport. */
export function createLocalMachineActionTransportFixture(machineId: string): MachineActionDirectTargetTransport {
    return { machineId, invoke: async method => { throw new Error(`Unexpected local Machine RPC: ${method}`); } };
}

/** Socket.IO network boundary for the real Machine client and its composed owners. */
export function createApiMachineSocketFixture(options: {
    emitWithAck?: (event: string, payload: unknown) => Promise<unknown> | unknown;
} = {}) {
    return createApiSessionSocketStub({
        emitWithAck: async (event, payload) => {
            if (options.emitWithAck) return await options.emitWithAck(event, payload);
            if (event === 'machine-update-state' && payload && typeof payload === 'object') {
                return { result: 'success', version: 1,
                    daemonState: Reflect.get(payload, 'daemonState') };
            }
            if (event === 'machine-update-metadata' && payload && typeof payload === 'object') {
                return { result: 'success', version: 1,
                    metadata: Reflect.get(payload, 'metadata') };
            }
            return { result: 'success', version: 1 };
        },
    });
}

/** Keep background Account sockets from consuming the Machine reconnect sequence. */
export function bindApiMachineSocketSequenceMock(
    mockIo: ReturnType<typeof vi.fn>,
    sockets: readonly [ReturnType<typeof createApiMachineSocketFixture>, ...ReturnType<typeof createApiMachineSocketFixture>[]],
): void {
    const [firstSocket, ...remainingSockets] = sockets;
    const fallback = remainingSockets[remainingSockets.length - 1] ?? firstSocket;
    let nextMachineSocket = 0;
    mockIo.mockReset();
    mockIo.mockImplementation((_endpoint: unknown, options?: Readonly<{ auth?: Readonly<{ clientType?: string }> }>) => {
        if (options?.auth?.clientType === 'machine-scoped') return sockets[nextMachineSocket++] ?? fallback;
        return createApiMachineSocketFixture();
    });
}

/** Bind the RPC namespace and the physical receiver to the same installed Machine. */
export function createInstalledMachineRpcFixture(machineId: string,
    admission: Pick<RpcHandlerConfig, 'authorizeRequest' | 'prepareRequesterAccountContext'> = {},
) {
    return new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain', ...admission });
}

/** Machine socket subscriptions and shutdown are the bootstrap transport boundary. */
export function createApiMachineTransportFixture() {
    const roleRpcHandlerManager = createInstalledMachineRpcFixture('machine');
    return {
        onUpdate: vi.fn<ApiMachineClient['onUpdate']>(() => () => {}),
        onAccountSettingsVersionHint: vi.fn<ApiMachineClient['onAccountSettingsVersionHint']>(() => () => {}),
        onAccountProjectRowsChanged: vi.fn<ApiMachineClient['onAccountProjectRowsChanged']>(() => () => {}),
        onSessionFollowRulesChanged: vi.fn<ApiMachineClient['onSessionFollowRulesChanged']>(() => () => {}),
        onAutomationEventSourcesInvalidated: vi.fn<ApiMachineClient['onAutomationEventSourcesInvalidated']>(() => () => {}),
        onHealthCheckHeartbeatReceived: vi.fn<ApiMachineClient['onHealthCheckHeartbeatReceived']>(() => () => {}),
        onAutomationWorkInvalidated: vi.fn<ApiMachineClient['onAutomationWorkInvalidated']>(() => () => {}),
        onPendingSessionActivationHint: vi.fn<ApiMachineClient['onPendingSessionActivationHint']>(() => () => {}),
        onSessionDeletedChange: vi.fn<ApiMachineClient['onSessionDeletedChange']>(() => () => {}),
        onSessionChanged: vi.fn<ApiMachineClient['onSessionChanged']>(() => () => {}),
        onSessionChangePage: vi.fn<ApiMachineClient['onSessionChangePage']>(() => () => {}),
        onSessionAccessRevoked: vi.fn<ApiMachineClient['onSessionAccessRevoked']>(() => () => {}),
        onSessionAccessReset: vi.fn<ApiMachineClient['onSessionAccessReset']>(() => () => {}),
        onSessionTranscriptRevised: vi.fn<ApiMachineClient['onSessionTranscriptRevised']>(() => () => {}),
        onSessionArchivedStateChange: vi.fn<ApiMachineClient['onSessionArchivedStateChange']>(() => () => {}),
        onConnectionStateChange: vi.fn<ApiMachineClient['onConnectionStateChange']>(() => () => {}),
        onMachineTransferEnvelope: vi.fn<ApiMachineClient['onMachineTransferEnvelope']>(() => () => {}),
        onMachineLiveStreamRelayEnvelope: vi.fn<ApiMachineClient['onMachineLiveStreamRelayEnvelope']>(() => () => {}),
        onPeerTcpTunnelRelayEnvelope: vi.fn<ApiMachineClient['onPeerTcpTunnelRelayEnvelope']>(() => () => {}),
        shutdown: vi.fn<ApiMachineClient['shutdown']>(async () => {}),
        // Split Machine roles register their RPC families on the client's real handler registry.
        getMachineRoleRpcHandlerManager: vi.fn<ApiMachineClient['getMachineRoleRpcHandlerManager']>(() => roleRpcHandlerManager),
        getMachineMetadataSnapshot: vi.fn<ApiMachineClient['getMachineMetadataSnapshot']>(() => ({ status: 'unavailable' })),
    };
}
