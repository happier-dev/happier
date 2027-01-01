import type { VerifiedEphemeralSessionRunnerPrincipal } from '@happier-dev/protocol/ephemeralRunner/principal';
import type { MachinePoolPressureWatchV1 } from '@happier-dev/protocol/machines/pools/v1';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';

import type { RestrictedSocketAdmission } from '@/app/api/socket/restrictedSocketAdmission';
import { getMachineSocketRoom, getUserMachinesSocketRoom } from "@/app/api/socketRooms";
import { readSocketRoomSnapshot, type SocketRoomDiscoveryServer, type SocketRoomSnapshot } from '@/app/api/socket/socketRoomDiscovery';
import { readMachinePoolPressureSocket, readMachinePoolPressureTransport, type MachinePoolPressureSocket } from './machinePoolPressurePresence';

export type MachineDaemonPresenceSocketServer = SocketRoomDiscoveryServer;
export type ReadMachineDaemonPresence = (input: Readonly<{
    accountId: string;
    machineIds?: readonly string[];
}>) => Promise<MachineDaemonPresenceInventory>;
export type MachineDaemonPresenceSource =
    | Readonly<{ io: MachineDaemonPresenceSocketServer }>
    | Readonly<{ readMachinePresence: ReadMachineDaemonPresence }>;

export interface MachineScopedSocketIdentity {
    readonly accountId: string;
    readonly machineId: string;
}

export type MachineDaemonPresenceInventory =
    | Readonly<{ state: "known" | "partial"; machineIds: ReadonlySet<string>; queriedMachineIds?: ReadonlySet<string> }>
    | Readonly<{ state: "unavailable" }>;

export function classifyMachineDaemonPresence(
    inventory: MachineDaemonPresenceInventory, machineId: string,
): 'connected' | 'disconnected' | 'unknown' {
    if (inventory.state !== 'unavailable' && inventory.queriedMachineIds && !inventory.queriedMachineIds.has(machineId)) return 'unknown';
    if (inventory.state !== 'unavailable' && inventory.machineIds.has(machineId)) return 'connected' as const;
    return inventory.state === 'known' ? 'disconnected' as const : 'unknown' as const;
}

/** Reads the authenticated Machine-scoped address, including restricted Runners. */
export function readMachineScopedSocketIdentity(socketData: unknown): MachineScopedSocketIdentity | null {
    if (!socketData || typeof socketData !== "object" || Array.isArray(socketData)) {
        return null;
    }

    const data = socketData as Record<string, unknown>;
    if (data.clientType !== "machine-scoped") {
        return null;
    }
    if (typeof data.userId !== "string" || data.userId.length === 0) {
        return null;
    }
    if (typeof data.machineId !== "string" || data.machineId.length === 0) {
        return null;
    }

    return { accountId: data.userId, machineId: data.machineId };
}

/** Ordinary daemon presence excludes a Runner's Session-bound Machine runtime. */
export function readMachineDaemonSocketIdentity(socketData: unknown): MachineScopedSocketIdentity | null {
    const identity = readMachineScopedSocketIdentity(socketData);
    if (!identity) return null;
    const restricted = (socketData as Record<string, unknown>).ephemeralRunnerAdmission;
    return restricted && typeof restricted === 'object' && 'kind' in restricted && restricted.kind === 'machine-runtime'
        ? null : identity;
}

/**
 * Takes one adapter-aware snapshot of the Account's Machine room, or the demanded Machine rooms.
 * Exact room selection excludes unrelated daemons before transport. Partial observations prove
 * only the returned identities; a missing identity remains unknown until the census completes.
 */
export async function getMachineDaemonPresenceInventory(params: Readonly<{
    accountId: string;
    io: MachineDaemonPresenceSocketServer;
    machineIds?: readonly string[];
}>): Promise<MachineDaemonPresenceInventory> {
    return readMachineRoomPresence(params, readMachineDaemonSocketIdentity);
}

/** Observes policy-specific pressure alongside one exact, authorized Machine census. */
export async function observeMachinePoolPressure(params: Readonly<{
    io: MachineDaemonPresenceSocketServer;
    accountId: string;
    machineIds: readonly string[];
    policy: MachinePoolPressureWatchV1;
    onRoom?: (machineId: string) => void;
}>) {
    const transport = readMachinePoolPressureTransport(params.io);
    const observed = new Map([...new Set(params.machineIds)].flatMap(machineId => transport
        ? [[machineId, transport.observe({ accountId: params.accountId, machineId }, params.policy, params.onRoom)] as const]
        : []));
    const read = async () => {
        const socketsByMachine = new Map<string, Map<string, MachinePoolPressureSocket>>();
        const presence = await readMachineRoomPresence(params, readMachineDaemonSocketIdentity, (socket, machineId) => {
            if (!observed.has(machineId)) return;
            const daemon = readMachinePoolPressureSocket(socket);
            if (!daemon) return;
            let selected = socketsByMachine.get(machineId);
            if (!selected) {
                selected = new Map();
                socketsByMachine.set(machineId, selected);
            }
            selected.set(daemon.id, daemon);
        });
        const fullMachineIds = new Set<string>();
        await Promise.all([...observed].map(async ([machineId, observation]) => {
            const sockets = socketsByMachine.get(machineId);
            if (sockets && await observation.read(sockets)) fullMachineIds.add(machineId);
        }));
        return { presence, fullMachineIds };
    };
    return { ...await read(), read, release: () => {
        for (const observation of observed.values()) observation.release();
    } };
}

/** A reviewed Runner open uses the exact verified admission already stored by the Socket. */
export async function getRunnerMachineRuntimePresence(params: Readonly<{
    io: MachineDaemonPresenceSocketServer;
    principal: VerifiedEphemeralSessionRunnerPrincipal;
}>): Promise<MachineDaemonPresenceInventory> {
    const { io, principal } = params;
    return readMachineRoomPresence({ io, accountId: principal.accountId, machineIds: [principal.machineId] }, data => {
        const identity = readMachineScopedSocketIdentity(data);
        if (!identity) return null;
        const { ephemeralRunnerAdmission } = data as { ephemeralRunnerAdmission?: RestrictedSocketAdmission };
        return ephemeralRunnerAdmission?.kind === 'machine-runtime'
            && pluginJsonValuesEqual(ephemeralRunnerAdmission.principal, principal) ? identity : null;
    });
}

async function readMachineRoomPresence(params: Readonly<{
    accountId: string;
    io: MachineDaemonPresenceSocketServer;
    machineIds?: readonly string[];
}>, readIdentity: (data: unknown) => MachineScopedSocketIdentity | null,
    observeSocket?: (socket: SocketRoomSnapshot['sockets'][number], machineId: string) => void,
): Promise<MachineDaemonPresenceInventory> {
    const queriedMachineIds = params.machineIds === undefined ? undefined : new Set(params.machineIds);
    if (queriedMachineIds?.size === 0) return { state: 'known', machineIds: new Set(), queriedMachineIds };
    let snapshot: SocketRoomSnapshot;
    try {
        const rooms = queriedMachineIds && [...queriedMachineIds].map(machineId => getMachineSocketRoom(params.accountId, machineId));
        // The ordinary inventory room excludes ephemeral runners by membership; exact
        // Machine rooms also carry runners, whose authenticated admission is filtered below.
        snapshot = await readSocketRoomSnapshot({ io: params.io,
            room: rooms ? rooms.length === 1 ? rooms[0]! : rooms : getUserMachinesSocketRoom(params.accountId) });
    } catch {
        return { state: "unavailable" };
    }

    const machineIds = new Set<string>();
    for (const socket of snapshot.sockets) {
        const identity = readIdentity(socket.data);
        if (identity?.accountId === params.accountId && (!queriedMachineIds || queriedMachineIds.has(identity.machineId))) {
            machineIds.add(identity.machineId);
            observeSocket?.(socket, identity.machineId);
        }
    }

    if (!snapshot.complete && machineIds.size === 0) return { state: 'unavailable' };
    return { state: snapshot.complete ? 'known' : 'partial', machineIds,
        ...(queriedMachineIds ? { queriedMachineIds } : {}) };
}
