import type { Server, Socket } from 'socket.io';
import { ClusterAdapter } from 'socket.io-adapter';
import { z } from 'zod';

import {
    MACHINE_POOL_PRESSURE_CHANGE_EVENT_V1,
    MACHINE_POOL_PRESSURE_WATCH_EVENT_V1,
    MachinePoolPressureChangeV1Schema,
    MachinePoolPressureReplyV1Schema,
    machinePoolPressurePolicyKeyV1,
    type MachinePoolPressureChangeV1,
    type MachinePoolPressureWatchV1,
} from '@happier-dev/protocol/machines/pools/v1';
import { readVerifiedMachineSocketInstallationIdFromSocketData } from '@/app/api/socket/machineSocketInstallationProof';
import { resolveRpcForwardTimeoutMs } from '@/app/api/socket/rpc/rpcForwardTimeout';
import { readSocketRoomSnapshot, subscribeToSocketRoomJoins, type SocketRoomCarrier } from '@/app/api/socket/socketRoomDiscovery';
import { getMachineSocketRoom } from '@/app/api/socketRooms';

type MachineAddress = Readonly<{ accountId: string; machineId: string }>;
type RoomListener = (machineId: string) => void;
export type MachinePoolPressureSocket = Readonly<{
    id: string;
    data: unknown;
    timeout(ms: number, lifetime: { rejectOnDisconnect: true }): {
        emitWithAck(event: string, policy: MachinePoolPressureWatchV1): Promise<unknown>;
    };
}>;

type PolicyPresence = {
    policy: MachinePoolPressureWatchV1;
    full: boolean;
    observers: Set<RoomListener>;
    watch?: { socketId: string; pending?: Promise<void> };
    earlyChange?: { socketId: string; verdict: MachinePoolPressureChangeV1['verdict'] };
};

type MachinePresence = {
    policies: Map<string, PolicyPresence>;
    unsubscribe: () => void;
};

const clusterEvent = 'happier:machine-pool-pressure:change:v1';
const clusterChangeSchema = z.strictObject({
    accountId: z.string().min(1),
    machineId: z.string().min(1),
    socketId: z.string().min(1),
    change: MachinePoolPressureChangeV1Schema,
});

const transports = new WeakMap<object, ReturnType<typeof registerMachinePoolPressurePresence>>();

/** Projects the admitted, installed daemon from the existing presence census. */
export function readMachinePoolPressureSocket(carrier: SocketRoomCarrier): MachinePoolPressureSocket | null {
    return 'id' in carrier && typeof carrier.id === 'string'
        && 'timeout' in carrier && typeof carrier.timeout === 'function'
        && readVerifiedMachineSocketInstallationIdFromSocketData(carrier.data)
        ? { id: carrier.id, data: carrier.data, timeout: carrier.timeout.bind(carrier) } : null;
}

export function readMachinePoolPressureTransport(io: object) {
    return transports.get(io);
}

export function registerMachinePoolPressurePresence(io: Server, readOwner: (address: MachineAddress) => Promise<{ socketId: string } | null>) {
    const machines = new Map<string, MachinePresence>();
    const cluster = io.sockets.adapter instanceof ClusterAdapter;
    const timeoutMs = resolveRpcForwardTimeoutMs();

    function retire(room: string, machine: MachinePresence, policyKey: string, entry: PolicyPresence) {
        if (entry.full || entry.watch?.pending || entry.observers.size > 0) return;
        machine.policies.delete(policyKey);
        if (machine.policies.size > 0) return;
        machine.unsubscribe();
        machines.delete(room);
    }

    function receive(address: MachineAddress, socketId: string, change: MachinePoolPressureChangeV1) {
        const room = getMachineSocketRoom(address.accountId, address.machineId);
        const machine = machines.get(room);
        const policyKey = machinePoolPressurePolicyKeyV1(change);
        const entry = machine?.policies.get(policyKey);
        if (!machine || !entry) return;
        if (entry.watch?.socketId !== socketId) {
            // A peer can publish the edge while this Home is still selecting the current socket.
            entry.earlyChange = { socketId, verdict: change.verdict };
            return;
        }

        const wasFull = entry.full;
        entry.full = change.verdict === 'full';
        if (!entry.full) entry.watch = undefined;
        if (wasFull && !entry.full) {
            for (const listener of entry.observers) listener(address.machineId);
        }
        retire(room, machine, policyKey, entry);
    }

    if (cluster) io.on(clusterEvent, (payload: unknown) => {
        const parsed = clusterChangeSchema.safeParse(payload);
        if (parsed.success) receive(parsed.data, parsed.data.socketId, parsed.data.change);
    });

    async function watch(address: MachineAddress, socket: MachinePoolPressureSocket, entry: PolicyPresence, policyKey: string) {
        if (entry.watch?.socketId === socket.id) return entry.watch.pending;
        const current: NonNullable<PolicyPresence['watch']> = { socketId: socket.id };
        entry.watch = current;
        const data = socket.data as { machinePoolFullPolicies?: Record<string, true> };
        const reported = entry.earlyChange?.socketId === socket.id ? entry.earlyChange.verdict : undefined;
        entry.earlyChange = undefined;
        const projectedFull = Object.hasOwn(data.machinePoolFullPolicies ?? {}, policyKey);
        if (reported === 'room' && (entry.full || projectedFull)) {
            receive(address, socket.id, { ...entry.policy, verdict: reported });
            return;
        }
        if (reported === 'full' || projectedFull) {
            entry.full = true;
            return;
        }
        if (timeoutMs === null) return;
        const request: MachinePoolPressureWatchV1 = entry.full ? { ...entry.policy, reportRoom: true } : entry.policy;
        current.pending = (async () => {
            try {
                const raw = await socket
                    .timeout(timeoutMs, { rejectOnDisconnect: true })
                    .emitWithAck(MACHINE_POOL_PRESSURE_WATCH_EVENT_V1, request);
                const reply = MachinePoolPressureReplyV1Schema.safeParse(raw);
                if (!reply.success || reply.data === null || entry.watch !== current) return;
                receive(address, socket.id, { ...entry.policy, verdict: reply.data });
            } catch {
                // A missing observation cannot clear a retained full verdict.
            } finally {
                current.pending = undefined;
                if (entry.watch === current && !entry.full) entry.watch = undefined;
            }
        })();
        return current.pending;
    }

    async function currentSocket(address: MachineAddress, selected: ReadonlyMap<string, MachinePoolPressureSocket>) {
        if (selected.size === 0) return undefined;
        const owner = await readOwner(address);
        return owner ? selected.get(owner.socketId) : undefined;
    }

    function registerDaemon(socket: Socket, address: MachineAddress, isCurrent: () => Promise<boolean>) {
        if (!readVerifiedMachineSocketInstallationIdFromSocketData(socket.data)) return;
        const admitted = new Set<string>();
        let fullPolicies: Record<string, true> | undefined;
        socket.onAnyOutgoing((event, policy: MachinePoolPressureWatchV1) => {
            if (event === MACHINE_POOL_PRESSURE_WATCH_EVENT_V1) admitted.add(machinePoolPressurePolicyKeyV1(policy));
        });
        socket.on(MACHINE_POOL_PRESSURE_CHANGE_EVENT_V1, async (payload: unknown) => {
            const parsed = MachinePoolPressureChangeV1Schema.safeParse(payload);
            if (!parsed.success) return;
            const key = machinePoolPressurePolicyKeyV1(parsed.data);
            if (!admitted.has(key) || !await isCurrent() || !admitted.has(key)) return;
            if (parsed.data.verdict === 'full') {
                if (Object.hasOwn(fullPolicies ?? {}, key)) return;
                fullPolicies ??= {};
                fullPolicies[key] = true;
                socket.data.machinePoolFullPolicies = fullPolicies;
            } else {
                admitted.delete(key);
                if (fullPolicies) delete fullPolicies[key];
            }
            receive(address, socket.id, parsed.data);
            if (cluster) io.serverSideEmit(clusterEvent, { ...address, socketId: socket.id, change: parsed.data });
        });
    }

    function observe(address: MachineAddress, policy: MachinePoolPressureWatchV1, onRoom: RoomListener | undefined) {
        const room = getMachineSocketRoom(address.accountId, address.machineId);
        let machine = machines.get(room);
        if (!machine) {
            const policies = new Map<string, PolicyPresence>();
            machine = { policies, unsubscribe: subscribeToSocketRoomJoins(io, room, () => {
                if (![...policies.values()].some(entry => entry.full)) return;
                void (async () => {
                    const snapshot = await readSocketRoomSnapshot({ io, room });
                    const selected = new Map<string, MachinePoolPressureSocket>();
                    for (const carrier of snapshot.sockets) {
                        const socket = readMachinePoolPressureSocket(carrier);
                        if (socket) selected.set(socket.id, socket);
                    }
                    const socket = await currentSocket(address, selected);
                    if (!socket) return;
                    for (const [key, entry] of policies) {
                        if (entry.full) void watch(address, socket, entry, key);
                    }
                })().catch(() => { /* Keep retained full until an explicit verdict arrives. */ });
            }) };
            machines.set(room, machine);
        }
        const policyKey = machinePoolPressurePolicyKeyV1(policy);
        let entry = machine.policies.get(policyKey);
        if (!entry) {
            entry = { policy, full: false, observers: new Set() };
            machine.policies.set(policyKey, entry);
        }
        const observed = entry;
        const boundMachine = machine;
        const listener: RoomListener = machineId => onRoom?.(machineId);
        observed.observers.add(listener);

        return {
            async read(selected: ReadonlyMap<string, MachinePoolPressureSocket>) {
                const socket = await currentSocket(address, selected).catch(() => undefined);
                if (!socket) return observed.full;
                await watch(address, socket, observed, policyKey);
                return observed.full;
            },
            release() {
                if (observed.observers.delete(listener)) retire(room, boundMachine, policyKey, observed);
            },
        };
    }

    const transport = { observe, registerDaemon };
    transports.set(io, transport);
    return transport;
}
