import { EventEmitter } from "node:events";

import { PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, type PeerTcpTunnelRelayEnvelope } from "@happier-dev/protocol";
import type { Redis } from "ioredis";
import { Server, type Socket } from "socket.io";
import { describe, expect, it, vi, type Mock } from "vitest";

import { getSocketRooms } from "@/app/api/socketRooms";
import { createMachineSocketOwnershipRegistry } from '@/app/api/socket/machineSocketOwnershipRegistry';
import { createPeerTcpTunnelRelayCoordinator } from "./relayCoordinator";

describe("createPeerTcpTunnelRelayCoordinator", () => {
    it.each(['memory', 'redis'] as const)("inspects only the exact Machine's local sockets in %s mode", async mode => {
        const io = new Server();
        const accountId = 'cost-account';
        const machineId = 'cost-machine';
        const inspectedSocketIds = new Set<string>();
        const values = io.sockets.sockets.values.bind(io.sockets.sockets);
        vi.spyOn(io.sockets.sockets, 'values').mockImplementation(function* (): ReturnType<typeof values> {
            for (const socket of values()) { inspectedSocketIds.add(socket.id); yield socket; }
            return undefined;
        });
        const get = io.sockets.sockets.get.bind(io.sockets.sockets);
        vi.spyOn(io.sockets.sockets, 'get').mockImplementation(id => {
            const socket = get(id);
            if (socket) inspectedSocketIds.add(id);
            return socket;
        });
        const addSocket = (id: string, targetMachineId: string) => {
            const data = { userId: accountId, clientType: 'machine-scoped', machineId: targetMachineId };
            // Socket.IO is the boundary; count identities read from its local inventory.
            const socket = Object.assign(new EventEmitter(), {
                id, connected: true,
                data,
                rooms: new Set(getSocketRooms({ userId: accountId, clientType: 'machine-scoped', machineId: targetMachineId })),
            });
            io.sockets.sockets.set(id, socket as unknown as Socket);
            io.sockets.adapter.addAll(id, socket.rooms);
            return socket;
        };
        for (let i = 0; i < 1000; i += 1) addSocket(`unrelated-${i}`, `unrelated-machine-${i}`);
        const target = addSocket('cost-target', machineId);
        const ownership = createMachineSocketOwnershipRegistry({ io, config: { enabled: false } });
        await ownership.claimOwner({ accountId, machineId, socketId: target.id, owner: {} });
        // Redis is the persistent boundary; grant reservation/commit and attachment stay real.
        const redis = Object.assign(new EventEmitter(), {
            status: 'ready', set: async () => 'OK', eval: async () => 1, disconnect: () => undefined,
        });
        const coordinator = createPeerTcpTunnelRelayCoordinator({ io, config: mode === 'memory'
            ? { mode }
            : { mode, createRelayAdmissionRedis: () => redis as unknown as Redis,
                readMachineSocketOwner: ownership.readOwner } });
        inspectedSocketIds.clear();
        try {
            expect(await coordinator.admit({ accountId, machineId, tunnelKey: 'cost-tunnel', grantId: 'cost-grant',
                grantExpiresAt: Date.now() + 60_000, nowMs: Date.now(),
                onMachineEnvelope: () => undefined, onMachineDisconnect: () => undefined,
            })).toEqual({ status: 'attached' });
            expect(inspectedSocketIds.size).toBe(1);
            expect(inspectedSocketIds.has(target.id)).toBe(true);
        } finally {
            await coordinator.close();
            await io.sockets.adapter.close();
        }
    });
    it("attaches only the installation admitted by the server, ignoring a still-connected predecessor", async () => {
        const accountId = 'installation-account';
        const machineId = 'installation-machine';
        const makeSocket = (id: string, verifiedMachineInstallationId: string) => Object.assign(new EventEmitter(), {
            id, connected: true, data: { userId: accountId, clientType: 'machine-scoped', machineId, verifiedMachineInstallationId },
            rooms: new Set(getSocketRooms({ userId: accountId, clientType: 'machine-scoped', machineId })),
        });
        const stale = makeSocket('stale-installation-socket', 'old-installation');
        const current = makeSocket('current-installation-socket', 'current-installation');
        const sockets = new Map([[stale.id, stale]]);
        const deliveredSocketIds: string[] = [];
        for (const socket of [stale, current]) {
            socket.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, () => { deliveredSocketIds.push(socket.id); });
        }
        // Socket.IO is the network boundary; grant consumption and attachment remain real.
        const rooms = new Map([...stale.rooms].map(room => [room, new Set([stale.id])]));
        const io = Object.assign(new EventEmitter(), { sockets: { sockets, adapter: { rooms } } });
        const coordinator = createPeerTcpTunnelRelayCoordinator({ io: io as unknown as Server, config: { mode: 'memory' } });
        const request = {
            accountId, machineId, expectedInstallationId: 'current-installation', tunnelKey: 'installation-tunnel', grantId: 'installation-grant',
            grantExpiresAt: 61_000, nowMs: 1000, onMachineEnvelope: () => undefined, onMachineDisconnect: () => undefined,
        };
        const envelope = {
            v: 1, scopeUserId: accountId, sender: { kind: 'user', socketId: 'viewer' }, recipient: { kind: 'machine', machineId },
            frame: { v: 1, kind: 'close', tunnelId: 'installation-tunnel', halfClose: false, reasonCode: 'test' },
        } as const satisfies PeerTcpTunnelRelayEnvelope;
        try {
            expect(await coordinator.admit(request)).toEqual({ status: 'rejected', reason: 'machine_unavailable' });
            sockets.set(current.id, current);
            for (const room of current.rooms) rooms.get(room)!.add(current.id);
            expect(await coordinator.admit(request)).toEqual({ status: 'attached' });
            expect(coordinator.routeOwnerEnvelope({ tunnelKey: request.tunnelKey, envelope })).toBe(true);
            expect(deliveredSocketIds).toEqual([current.id]);
        } finally {
            await coordinator.close();
        }
    });
    it("retains an admitted machine attachment until the consumer releases it", async () => {
        vi.useFakeTimers();
        const machineSocket = {
            connected: true,
            id: "socket_lifetime",
            data: { userId: "account_lifetime", clientType: "machine-scoped", machineId: "machine_lifetime" },
            rooms: new Set(getSocketRooms({ userId: "account_lifetime", clientType: "machine-scoped", machineId: "machine_lifetime" })),
            once: vi.fn(), off: vi.fn(), emit: vi.fn(),
        } as unknown as Socket;
        const io = {
            sockets: { sockets: new Map([[machineSocket.id, machineSocket]]),
                adapter: { rooms: new Map([...machineSocket.rooms].map(room => [room, new Set([machineSocket.id])])) } },
            on: vi.fn(), off: vi.fn(),
            in: () => ({ local: { fetchSockets: async () => [machineSocket] } }),
            to: () => ({ emit: vi.fn() }),
            serverSideEmit: vi.fn(),
        } as unknown as Server;
        const coordinator = createPeerTcpTunnelRelayCoordinator({ io, config: { mode: "memory" } });
        const envelope = {
            v: 1, scopeUserId: "account_lifetime", sender: { kind: "user", socketId: "viewer" },
            recipient: { kind: "machine", machineId: "machine_lifetime" },
            frame: { v: 1, kind: "close", tunnelId: "tunnel_lifetime", halfClose: false, reasonCode: "test" },
        } as const satisfies PeerTcpTunnelRelayEnvelope;
        try {
            const nowMs = Date.now();
            expect(await coordinator.admit({
                accountId: "account_lifetime", tunnelKey: "tunnel_lifetime", grantId: "grant_lifetime",
                grantExpiresAt: nowMs + 60_000, machineId: "machine_lifetime", nowMs,
                onMachineEnvelope: vi.fn(), onMachineDisconnect: vi.fn(),
            })).toEqual({ status: "attached" });
            await vi.advanceTimersByTimeAsync(300_001);
            expect(coordinator.routeMachineEnvelope({
                tunnelKey: "tunnel_lifetime", machineSocketId: machineSocket.id, envelope,
            })).toBe("local_exact");
            expect(coordinator.routeOwnerEnvelope({ tunnelKey: "tunnel_lifetime", envelope })).toBe(true);
            coordinator.release("tunnel_lifetime");
            expect(coordinator.routeOwnerEnvelope({ tunnelKey: "tunnel_lifetime", envelope })).toBe(false);
        } finally {
            await coordinator.close();
            vi.useRealTimers();
        }
    });

    it("does not consume a grant when close wins a pending Redis readiness wait", async () => {
        let redisStatus = "reconnecting";
        const set = vi.fn(async () => "OK" as const);
        const disconnect = vi.fn();
        const relayAdmissionRedis = Object.assign(new EventEmitter(), {
            set,
            disconnect,
            hmget: async () => ['socket-closing'],
        });
        Object.defineProperty(relayAdmissionRedis, "status", {
            get: () => redisStatus,
        });
        const accountId = "account-closing";
        const machineId = "machine-closing";
        const machineSocketId = "socket-closing";
        // The machine is reachable, so admission attaches provisionally and reaches the
        // grant step. Without a reachable machine this test could never observe the
        // readiness wait it is named for.
        const machineSocket = {
            connected: true,
            id: machineSocketId,
            data: { userId: accountId, clientType: "machine-scoped", machineId },
            rooms: new Set(getSocketRooms({
                userId: accountId,
                clientType: "machine-scoped",
                machineId,
            })),
            once: vi.fn(),
            off: vi.fn(),
        } as unknown as Socket;
        const io = {
            sockets: {
                sockets: new Map([[machineSocketId, machineSocket]]),
                adapter: { rooms: new Map([...machineSocket.rooms].map(room => [room, new Set([machineSocketId])])) },
            },
            on: vi.fn(),
            off: vi.fn(),
            in: vi.fn(() => ({
                local: { fetchSockets: vi.fn(async () => [machineSocket]) },
                timeout: vi.fn(() => ({ fetchSockets: vi.fn(async () => [machineSocket]) })),
            })),
            to: vi.fn(() => ({ emit: vi.fn() })),
            serverSideEmit: vi.fn(),
            serverSideEmitWithAck: vi.fn(async () => []),
        } as unknown as Server;
        const coordinator = createPeerTcpTunnelRelayCoordinator({
            io,
            config: {
                mode: "redis",
                createRelayAdmissionRedis: () => relayAdmissionRedis as unknown as Redis,
                readMachineSocketOwner: createMachineSocketOwnershipRegistry({ io,
                    config: { enabled: true, instanceId: 'closing' }, redis: relayAdmissionRedis as unknown as Redis }).readOwner,
            },
        });
        const nowMs = Date.now();
        const tunnelKey = "account-closing:machine:machine-closing:user:tunnel-closing";
        const admission = coordinator.admit({
            accountId,
            tunnelKey,
            grantId: "grant-closing",
            grantExpiresAt: nowMs + 60_000,
            machineId,
            nowMs,
            onMachineEnvelope: vi.fn(),
            onMachineDisconnect: vi.fn(),
        });

        await vi.waitFor(() => {
            expect(relayAdmissionRedis.listenerCount("ready")).toBe(1);
            expect(relayAdmissionRedis.listenerCount("end")).toBe(1);
        });
        const close = coordinator.close();
        redisStatus = "ready";
        relayAdmissionRedis.emit("ready");

        await expect(admission).resolves.toEqual({
            status: "rejected",
            reason: "cluster_unavailable",
        });
        // The provisional attachment is unwound synchronously by the losing admission,
        // so no owner survives the refused grant.
        expect(coordinator.routeOwnerEnvelope({
            tunnelKey,
            envelope: {} as unknown as PeerTcpTunnelRelayEnvelope,
        })).toBe(false);
        await expect(Promise.race([
            close.then(() => "closed" as const),
            new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 1_000)),
        ])).resolves.toBe("closed");
        expect(set).not.toHaveBeenCalled();
        expect(relayAdmissionRedis.listenerCount("ready")).toBe(0);
        expect(relayAdmissionRedis.listenerCount("end")).toBe(0);
    });

    it("acquires one canonical relay-admission connection and closes it exactly once", async () => {
        const disconnect = vi.fn();
        const off = vi.fn();
        const on = vi.fn();
        const relayAdmissionRedis = {
            disconnect,
            off,
            on,
            set: vi.fn(),
        };
        // Redis is the external boundary; this focused fake implements only the lifecycle used here.
        const createRelayAdmissionRedis = vi.fn(() => relayAdmissionRedis as unknown as Redis);
        const io = {
            sockets: {
                sockets: new Map(),
            },
            on: vi.fn(),
            off: vi.fn(),
            serverSideEmit: vi.fn(),
        } as unknown as Server;
        const coordinator = createPeerTcpTunnelRelayCoordinator({
            io,
            config: {
                mode: "redis",
                createRelayAdmissionRedis,
                readMachineSocketOwner: createMachineSocketOwnershipRegistry({ io, config: { enabled: false } }).readOwner,
            },
        });

        expect(createRelayAdmissionRedis).toHaveBeenCalledOnce();
        await coordinator.close();
        await coordinator.close();
        expect(disconnect).toHaveBeenCalledTimes(1);
    });

    it("shares one disconnect listener across active attachments on the exact machine socket", async () => {
        const accountId = "account-shared-machine-socket";
        const machineId = "machine-shared-machine-socket";
        const machineSocketId = "socket-shared-machine-socket";
        const machineSocket = Object.assign(new EventEmitter(), {
            connected: true,
            id: machineSocketId,
            data: {
                userId: accountId,
                clientType: "machine-scoped",
                machineId,
            },
            rooms: new Set(getSocketRooms({
                userId: accountId,
                clientType: "machine-scoped",
                machineId,
            })),
        });
        const io = {
            sockets: {
                sockets: new Map([[machineSocketId, machineSocket]]),
                adapter: { rooms: new Map([...machineSocket.rooms].map(room => [room, new Set([machineSocketId])])) },
            },
            on: vi.fn(),
            off: vi.fn(),
            in: vi.fn(() => ({
                local: {
                    fetchSockets: vi.fn(async () => [machineSocket]),
                },
            })),
            to: vi.fn(() => ({ emit: vi.fn() })),
            serverSideEmit: vi.fn(),
            serverSideEmitWithAck: vi.fn(async () => []),
        } as unknown as Server;
        const coordinator = createPeerTcpTunnelRelayCoordinator({
            io,
            config: { mode: "memory" },
        });
        const envelope = {
            v: 1,
            scopeUserId: accountId,
            sender: { kind: "machine", machineId },
            recipient: { kind: "user", socketId: "user-socket" },
            frame: {
                v: 1,
                kind: "abort",
                tunnelId: "tunnel-shared-machine-socket",
                reasonCode: "test",
            },
        } satisfies PeerTcpTunnelRelayEnvelope;
        const firstBatch = Array.from({ length: 12 }, (_, index) => ({
            tunnelKey: `${accountId}:machine:${machineId}:user:release-${index}`,
            onMachineDisconnect: vi.fn(),
        }));
        const disconnectBatch = Array.from({ length: 12 }, (_, index) => ({
            tunnelKey: `${accountId}:machine:${machineId}:user:disconnect-${index}`,
            onMachineDisconnect: vi.fn(),
        }));
        const admitBatch = async (
            batch: ReadonlyArray<Readonly<{
                tunnelKey: string;
                onMachineDisconnect: Mock;
            }>>,
            grantPrefix: string,
        ): Promise<void> => {
            for (const [index, attachment] of batch.entries()) {
                const nowMs = Date.now();
                await expect(coordinator.admit({
                    accountId,
                    tunnelKey: attachment.tunnelKey,
                    grantId: `${grantPrefix}-${index}`,
                    grantExpiresAt: nowMs + 60_000,
                    machineId,
                    nowMs,
                    onMachineEnvelope: vi.fn(),
                    onMachineDisconnect: attachment.onMachineDisconnect,
                })).resolves.toEqual({ status: "attached" });
            }
        };

        try {
            await admitBatch(firstBatch, "grant-release");
            expect(machineSocket.listenerCount("disconnect")).toBe(1);

            for (const attachment of firstBatch) {
                coordinator.release(attachment.tunnelKey);
            }
            expect(machineSocket.listenerCount("disconnect")).toBe(0);
            expect(firstBatch.every(({ onMachineDisconnect }) =>
                onMachineDisconnect.mock.calls.length === 0
            )).toBe(true);

            await admitBatch(disconnectBatch, "grant-disconnect");
            expect(machineSocket.listenerCount("disconnect")).toBe(1);

            machineSocket.emit("disconnect");
            machineSocket.emit("disconnect");

            expect(machineSocket.listenerCount("disconnect")).toBe(0);
            for (const attachment of disconnectBatch) {
                expect(attachment.onMachineDisconnect).toHaveBeenCalledOnce();
                expect(coordinator.routeMachineEnvelope({
                    tunnelKey: attachment.tunnelKey,
                    machineSocketId,
                    envelope,
                })).toBe("rejected");
                coordinator.release(attachment.tunnelKey);
            }
            expect(machineSocket.listenerCount("disconnect")).toBe(0);
        } finally {
            await coordinator.close();
            await coordinator.close();
        }
    });

    it("admits an exact local machine without waiting for an unavailable peer replica", async () => {
        const accountId = "account-local-survivor";
        const machineId = "machine-local-survivor";
        const machineSocketId = "socket-local-survivor";
        const rooms = new Set(getSocketRooms({
            userId: accountId,
            clientType: "machine-scoped",
            machineId,
        }));
        const machineSocket = {
            connected: true,
            id: machineSocketId,
            data: {
                userId: accountId,
                clientType: "machine-scoped",
                machineId,
            },
            rooms,
            once: vi.fn(),
            off: vi.fn(),
        } as unknown as Socket;
        const clusterFetchSockets = vi.fn(async () => {
            throw new Error("peer replica acknowledgement timed out");
        });
        const io = {
            sockets: {
                sockets: new Map([[machineSocketId, machineSocket]]),
                adapter: { rooms: new Map([...machineSocket.rooms].map(room => [room, new Set([machineSocketId])])) },
            },
            on: vi.fn(),
            off: vi.fn(),
            in: vi.fn(() => ({
                timeout: vi.fn(() => ({
                    fetchSockets: clusterFetchSockets,
                })),
            })),
            to: vi.fn(() => ({
                emit: vi.fn(),
            })),
            serverSideEmit: vi.fn(),
            serverSideEmitWithAck: vi.fn(),
        } as unknown as Server;
        const coordinator = createPeerTcpTunnelRelayCoordinator({
            io,
            config: { mode: "memory" },
        });
        const envelope = {
            v: 1,
            scopeUserId: accountId,
            sender: { kind: "machine", machineId },
            recipient: { kind: "user", socketId: "user-socket" },
            frame: {
                v: 1,
                kind: "abort",
                tunnelId: "tunnel-local-survivor",
                reasonCode: "test",
            },
        } satisfies PeerTcpTunnelRelayEnvelope;

        try {
            await expect(coordinator.admit({
                accountId,
                tunnelKey: `${accountId}:machine:${machineId}:user:tunnel-local-survivor`,
                grantId: "grant-local-survivor",
                grantExpiresAt: 60_000,
                machineId,
                nowMs: 1_000,
                onMachineEnvelope: vi.fn(),
                onMachineDisconnect: vi.fn(),
            })).resolves.toEqual({ status: "attached" });
            expect(clusterFetchSockets).not.toHaveBeenCalled();
            expect(coordinator.routeMachineEnvelope({
                tunnelKey: `${accountId}:machine:${machineId}:user:tunnel-local-survivor`,
                machineSocketId,
                envelope,
            })).toBe("local_exact");
        } finally {
            await coordinator.close();
        }
    });
    it("keeps a single-use grant spendable when the exact machine is not attachable", async () => {
        const accountId = "account-retry";
        const machineId = "machine-retry";
        const machineSocketId = "socket-retry";
        const rooms = new Set(getSocketRooms({
            userId: accountId,
            clientType: "machine-scoped",
            machineId,
        }));
        let machineAttached = false;
        const machineSocket = {
            get connected() {
                return machineAttached;
            },
            id: machineSocketId,
            data: {
                userId: accountId,
                clientType: "machine-scoped",
                machineId,
            },
            rooms,
            once: vi.fn(),
            off: vi.fn(),
        } as unknown as Socket;
        const io = {
            sockets: {
                sockets: new Map([[machineSocketId, machineSocket]]),
                adapter: { rooms: new Map([...machineSocket.rooms].map(room => [room, new Set([machineSocketId])])) },
            },
            on: vi.fn(),
            off: vi.fn(),
            in: vi.fn(() => ({
                timeout: vi.fn(() => ({
                    fetchSockets: vi.fn(async () => (machineAttached ? [machineSocket] : [])),
                })),
            })),
            to: vi.fn(() => ({ emit: vi.fn() })),
            serverSideEmit: vi.fn(),
            serverSideEmitWithAck: vi.fn(async () => []),
        } as unknown as Server;
        const coordinator = createPeerTcpTunnelRelayCoordinator({
            io,
            config: { mode: "memory" },
        });
        const admission = {
            accountId,
            tunnelKey: `${accountId}:machine:${machineId}:user:tunnel-retry`,
            grantId: "grant-retry",
            grantExpiresAt: 60_000,
            machineId,
            nowMs: 1_000,
        } as const;

        try {
            await expect(coordinator.admit({
                ...admission,
                onMachineEnvelope: vi.fn(),
                onMachineDisconnect: vi.fn(),
            })).resolves.toEqual({ status: "rejected", reason: "machine_unavailable" });

            machineAttached = true;

            // The grant was never spent, so the same authorization still admits once the
            // machine is reachable again.
            await expect(coordinator.admit({
                ...admission,
                onMachineEnvelope: vi.fn(),
                onMachineDisconnect: vi.fn(),
            })).resolves.toEqual({ status: "attached" });
        } finally {
            await coordinator.close();
        }
    });

    it("releases only its remote provisional Redis claim when exact attachment fails", async () => {
        const accountId = "account-remote-provisional";
        const machineId = "machine-remote-provisional";
        const machineSocketId = "socket-remote-provisional";
        const remoteMachineSocket = {
            id: machineSocketId,
            data: {
                userId: accountId,
                clientType: "machine-scoped",
                machineId,
            },
        } as unknown as Socket;
        const redisValues = new Map<string, string>();
        let remoteAttachmentAccepted = false;
        let replaceProvisionalClaimBeforeReject = false;
        const relayAdmissionRedis = Object.assign(new EventEmitter(), {
            hmget: async () => [machineSocketId],
            set: vi.fn(async (
                key: string,
                value: string,
            ): Promise<"OK" | null> => {
                if (redisValues.has(key)) return null;
                redisValues.set(key, value);
                return "OK";
            }),
            eval: vi.fn(async (
                script: string,
                _keyCount: number,
                key: string,
                expectedValue: string,
                nextValue?: string,
            ): Promise<number> => {
                if (redisValues.get(key) !== expectedValue) return 0;
                if (script.includes("redis.call('DEL'")) {
                    redisValues.delete(key);
                    return 1;
                }
                if (!nextValue) return 0;
                redisValues.set(key, nextValue);
                return 1;
            }),
            disconnect: vi.fn(),
        });
        Object.defineProperty(relayAdmissionRedis, "status", {
            get: () => "ready",
        });
        const serverSideEmit = vi.fn((event: string, raw: unknown) => {
            if (event !== 'happier:peer-tunnel:attach:v2') return;
            // Socket.IO is the transport boundary; deliver a correlated peer response.
            const request = raw as { replyEvent: string; attachmentId: string; ownerRouteId: string };
            if (!remoteAttachmentAccepted && replaceProvisionalClaimBeforeReject) {
                const claimKey = redisValues.keys().next().value;
                if (claimKey) redisValues.set(claimKey, "another-owner-provisional-claim");
            }
            queueMicrotask(() => io.emit(request.replyEvent, { attachmentId: request.attachmentId,
                ownerRouteId: request.ownerRouteId, peerRouteId: 'remote-peer', status: remoteAttachmentAccepted ? 'attached' : 'rejected' }));
        });
        const io = Object.assign(new EventEmitter(), {
            sockets: {
                sockets: new Map(),
            },
            in: vi.fn(() => ({
                local: { fetchSockets: vi.fn(async () => []) },
                timeout: vi.fn(() => ({ fetchSockets: vi.fn(async () => [remoteMachineSocket]) })),
            })),
            to: vi.fn(() => ({ emit: vi.fn() })),
            serverSideEmit,
        }) as unknown as Server;
        const coordinator = createPeerTcpTunnelRelayCoordinator({
            io,
            config: {
                mode: "redis",
                createRelayAdmissionRedis: () => relayAdmissionRedis as unknown as Redis,
                readMachineSocketOwner: createMachineSocketOwnershipRegistry({ io,
                    config: { enabled: true, instanceId: 'remote-test' }, redis: relayAdmissionRedis as unknown as Redis }).readOwner,
            },
        });
        const nowMs = Date.now();
        const admission = {
            accountId,
            tunnelKey: `${accountId}:machine:${machineId}:user:tunnel-remote-provisional`,
            grantId: "grant-remote-provisional",
            grantExpiresAt: nowMs + 60_000,
            machineId,
            nowMs,
        } as const;

        try {
            await expect(coordinator.admit({
                ...admission,
                onMachineEnvelope: vi.fn(),
                onMachineDisconnect: vi.fn(),
            })).resolves.toEqual({ status: "rejected", reason: "machine_unavailable" });

            remoteAttachmentAccepted = true;

            // An unattached remote recipient never makes the grant durably consumed.
            await expect(coordinator.admit({
                ...admission,
                onMachineEnvelope: vi.fn(),
                onMachineDisconnect: vi.fn(),
            })).resolves.toEqual({ status: "attached" });

            coordinator.release(admission.tunnelKey);
            redisValues.clear();
            remoteAttachmentAccepted = false;
            replaceProvisionalClaimBeforeReject = true;
            const replacedClaimAdmission = {
                ...admission,
                tunnelKey: `${accountId}:machine:${machineId}:user:tunnel-remote-provisional-replaced`,
                grantId: "grant-remote-provisional-replaced",
            };

            await expect(coordinator.admit({
                ...replacedClaimAdmission,
                onMachineEnvelope: vi.fn(),
                onMachineDisconnect: vi.fn(),
            })).resolves.toEqual({ status: "rejected", reason: "machine_unavailable" });

            replaceProvisionalClaimBeforeReject = false;
            remoteAttachmentAccepted = true;

            // Cleanup must compare the provisional value before deleting. A later claimant
            // therefore remains authoritative rather than being erased by this loser.
            await expect(coordinator.admit({
                ...replacedClaimAdmission,
                onMachineEnvelope: vi.fn(),
                onMachineDisconnect: vi.fn(),
            })).resolves.toEqual({ status: "rejected", reason: "grant_already_consumed" });
        } finally {
            await coordinator.close();
        }
    });

    it("keeps the winning owner route when a concurrent same-tunnel admission loses local attachment", async () => {
        const accountId = "account-same-tunnel";
        const machineId = "machine-same-tunnel";
        const machineSocketId = "socket-same-tunnel";
        const tunnelKey = `${accountId}:machine:${machineId}:user:tunnel-same`;
        const machineSocket = {
            connected: true,
            id: machineSocketId,
            data: {
                userId: accountId,
                clientType: "machine-scoped",
                machineId,
            },
            rooms: new Set(getSocketRooms({
                userId: accountId,
                clientType: "machine-scoped",
                machineId,
            })),
            once: vi.fn(),
            off: vi.fn(),
            emit: vi.fn(),
        } as unknown as Socket;
        const io = {
            sockets: {
                sockets: new Map([[machineSocketId, machineSocket]]),
                adapter: { rooms: new Map([...machineSocket.rooms].map(room => [room, new Set([machineSocketId])])) },
            },
            on: vi.fn(),
            off: vi.fn(),
            in: vi.fn(() => ({
                local: {
                    fetchSockets: vi.fn(async () => [machineSocket]),
                },
                timeout: vi.fn(() => ({ fetchSockets: vi.fn(async () => [machineSocket]) })),
            })),
            to: vi.fn(() => ({ emit: vi.fn() })),
            serverSideEmit: vi.fn(),
            serverSideEmitWithAck: vi.fn(async () => []),
        } as unknown as Server;
        const coordinator = createPeerTcpTunnelRelayCoordinator({
            io,
            config: { mode: "memory" },
        });

        try {
            const results = await Promise.all(["first", "second"].map(async (suffix) => await coordinator.admit({
                accountId,
                tunnelKey,
                grantId: `grant-same-tunnel-${suffix}`,
                grantExpiresAt: 60_000,
                machineId,
                nowMs: 1_000,
                onMachineEnvelope: vi.fn(),
                onMachineDisconnect: vi.fn(),
            })));

            expect(results.filter((result) => result.status === "attached")).toHaveLength(1);
            expect(results).toContainEqual({ status: "rejected", reason: "machine_unavailable" });
            expect(coordinator.routeOwnerEnvelope({
                tunnelKey,
                envelope: {} as PeerTcpTunnelRelayEnvelope,
            })).toBe(true);
        } finally {
            await coordinator.close();
        }
    });

    it("spends a single-use grant exactly once across concurrent admissions", async () => {
        const accountId = "account-once";
        const machineId = "machine-once";
        const machineSocketId = "socket-once";
        const rooms = new Set(getSocketRooms({
            userId: accountId,
            clientType: "machine-scoped",
            machineId,
        }));
        const machineSocket = {
            connected: true,
            id: machineSocketId,
            data: {
                userId: accountId,
                clientType: "machine-scoped",
                machineId,
            },
            rooms,
            once: vi.fn(),
            off: vi.fn(),
        } as unknown as Socket;
        const io = {
            sockets: {
                sockets: new Map([[machineSocketId, machineSocket]]),
                adapter: { rooms: new Map([...machineSocket.rooms].map(room => [room, new Set([machineSocketId])])) },
            },
            on: vi.fn(),
            off: vi.fn(),
            in: vi.fn(() => ({
                local: {
                    fetchSockets: vi.fn(async () => [machineSocket]),
                },
                timeout: vi.fn(() => ({
                    fetchSockets: vi.fn(async () => [machineSocket]),
                })),
            })),
            to: vi.fn(() => ({ emit: vi.fn() })),
            serverSideEmit: vi.fn(),
            serverSideEmitWithAck: vi.fn(async () => []),
        } as unknown as Server;
        const coordinator = createPeerTcpTunnelRelayCoordinator({
            io,
            config: { mode: "memory" },
        });

        try {
            const results = await Promise.all(["a", "b"].map(async (suffix) => await coordinator.admit({
                accountId,
                tunnelKey: `${accountId}:machine:${machineId}:user:tunnel-once-${suffix}`,
                grantId: "grant-once",
                grantExpiresAt: 60_000,
                machineId,
                nowMs: 1_000,
                onMachineEnvelope: vi.fn(),
                onMachineDisconnect: vi.fn(),
            })));

            expect(results.filter((result) => result.status === "attached")).toHaveLength(1);
            expect(results).toContainEqual({ status: "rejected", reason: "grant_already_consumed" });
        } finally {
            await coordinator.close();
        }
    });
});

it("forwards closing frames until remote disconnect settles and still detaches after a transport failure", async () => {
    const accountId = "relay-account";
    const localMachine = Object.assign(new EventEmitter(), {
        id: "local-socket",
        connected: true,
        rooms: new Set(getSocketRooms({ userId: accountId, clientType: "machine-scoped", machineId: "local-machine" })),
        data: { userId: accountId, clientType: "machine-scoped", machineId: "local-machine" },
    });
    const remotes = new Map(["a", "b"].map((suffix) => [`remote-${suffix}`, {
        id: `remote-${suffix}`,
        connected: true,
        data: { userId: accountId, clientType: "machine-scoped", machineId: `machine-${suffix}` },
    }]));
    const redisValues = new Map<string, string>();
    const redis = Object.assign(new EventEmitter(), {
        status: "ready",
        async set(key: string, value: string) {
            if (redisValues.has(key)) return null;
            redisValues.set(key, value);
            return "OK";
        },
        async eval(script: string, _keyCount: number, key: string, previous: string, next?: string) {
            if (redisValues.get(key) !== previous) return 0;
            if (script.includes("redis.call('DEL'")) redisValues.delete(key);
            else if (next !== undefined) redisValues.set(key, next);
            else return 0;
            return 1;
        },
        disconnect() {},
    });
    const attach = "happier:peer-tunnel:attach:v2";
    const detach = "happier:peer-tunnel:detach:v2";
    const disconnect = "happier:peer-tunnel:disconnect:v2";
    type PeerRequest = {replyEvent: string; attachmentId: string; ownerRouteId: string; targetRouteId?: string};
    let acknowledgeDisconnect: (() => void) | undefined;
    const sends: string[] = [];
    const emittedFrames: unknown[] = [];
    const bus = Object.assign(new EventEmitter(), {
        sockets: {sockets: new Map([[localMachine.id, localMachine]])},
        in: (room: string) => ({
            timeout: () => ({fetchSockets: async () => remotes.has(room) ? [remotes.get(room)] : []}),
        }),
        to: () => ({emit: (_event: string, payload: unknown) => emittedFrames.push(payload)}),
        serverSideEmit(event: string, request: PeerRequest) {
            const reply = (status: string, peerRouteId: string) => bus.emit(request.replyEvent, {
                attachmentId: request.attachmentId, ownerRouteId: request.ownerRouteId, peerRouteId, status,
            });
            if (event === attach) {
                queueMicrotask(() => reply("attached", "remote-machine-pod"));
            } else if (event === disconnect) {
                sends.push("disconnect");
                acknowledgeDisconnect = () => {
                    sends.push("disconnect-nack");
                    reply("rejected", "remote-owner-pod");
                };
            } else if (event === detach) {
                sends.push("detach");
                if (sends.filter((value) => value === "detach").length === 1) throw new Error("remote transport closed");
                queueMicrotask(() => {
                    sends.push("detach-ack");
                    reply("detached", "remote-machine-pod");
                });
            }
        },
    });
    const io = bus as unknown as Server;
    const coordinator = createPeerTcpTunnelRelayCoordinator({
        io,
        config: {
            mode: "redis",
            createRelayAdmissionRedis: () => redis as unknown as Redis,
            readMachineSocketOwner: async ({ machineId }) => ({
                socketId: machineId === "machine-a" ? "remote-a" : "remote-b",
                instanceId: "remote-machine-pod",
                runtimeId: "runtime",
            }),
        },
    });
    try {
        for (const suffix of ["a", "b"]) {
            const nowMs = Date.now();
            await expect(coordinator.admit({
                accountId,
                machineId: `machine-${suffix}`,
                tunnelKey: `tunnel-${suffix}`,
                grantId: `grant-${suffix}`,
                grantExpiresAt: nowMs + 60_000,
                nowMs,
                onMachineEnvelope: () => undefined,
                onMachineDisconnect: () => undefined,
            })).resolves.toEqual({ status: "attached" });
        }
        bus.emit(attach, {
            ownerRouteId: "remote-owner-pod",
            attachmentId: "incoming-attachment",
            accountId,
            tunnelKey: "incoming-tunnel",
            machineId: "local-machine",
            machineSocketId: localMachine.id,
        });
        expect(localMachine.listenerCount("disconnect")).toBe(1);
        let closed = false;
        const closing = coordinator.close().then(() => { closed = true; });
        await vi.waitFor(() => expect(acknowledgeDisconnect).toBeTypeOf("function"));
        const sentBeforeAck = sends.slice();
        const closedBeforeAck = closed;
        const envelope = {
            v: 1, scopeUserId: accountId, sender: { kind: "user", socketId: "viewer" },
            recipient: { kind: "machine", machineId: "machine-b" },
            frame: { v: 1, kind: "close", tunnelId: "tunnel-b", halfClose: false, reasonCode: "test" },
        } as const satisfies PeerTcpTunnelRelayEnvelope;
        const routedBeforeAck = coordinator.routeOwnerEnvelope?.({
            tunnelKey: "tunnel-b",
            envelope,
        });
        acknowledgeDisconnect?.();
        await closing;
        expect(closedBeforeAck).toBe(false);
        expect(sends.filter((value) => value === "detach")).toHaveLength(2);
        expect(sends.filter((value) => value === "detach-ack")).toHaveLength(1);
        expect(localMachine.listenerCount("disconnect")).toBe(0);
        expect(coordinator.routeOwnerEnvelope?.({
            tunnelKey: "tunnel-b",
            envelope,
        })).toBe(false);
        expect(sentBeforeAck).toEqual(["disconnect"]);
        expect(routedBeforeAck).toBe(true);
        expect(emittedFrames).toEqual([envelope]);
    } finally {
        acknowledgeDisconnect?.();
        await coordinator.close();
    }
});
