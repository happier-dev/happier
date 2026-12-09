import { EventEmitter } from "node:events";
import { Server, type Socket } from "socket.io";
import { ClusterAdapter } from "socket.io-adapter";
import { describe, expect, it, vi } from "vitest";

import {
    hasLocalSocketRoom,
    readSocketRoomSnapshot,
    registerSocketRoomDiscovery,
} from "./socketRoomDiscovery";
import { discoverRpcTargets, readMachineRpcTargetPresence } from "./rpc/rpcTargetDiscovery";

class MinimalClusterAdapter extends ClusterAdapter {
    public constructor(nsp: unknown) {
        super(nsp as never);
    }
    public override doPublish(): Promise<string> {
        return Promise.resolve("");
    }
    public override doPublishResponse(): Promise<void> {
        return Promise.resolve();
    }
    public override serverCount(): Promise<number> {
        return Promise.resolve(5);
    }
}

function createClusterServerWithStubbedFetch(fetchedSockets: readonly unknown[] = []) {
    const io = new Server();
    const adapter = new MinimalClusterAdapter(io.sockets);
    (io.sockets as unknown as { adapter: ClusterAdapter }).adapter = adapter;

    const serverSideEmit = vi.spyOn(io, "serverSideEmit").mockImplementation(() => true as never);
    const fetchSockets = vi.fn(async () => fetchedSockets as never);
    vi.spyOn(io, "in").mockImplementation(() => ({
        fetchSockets,
        timeout: () => ({ fetchSockets }),
    }) as never);

    return { io, adapter, serverSideEmit, fetchSockets };
}

describe("socketRoomDiscovery multi-replica scatter-gather cost contracts (W31-G)", () => {
    it("skips redundant QUERY_EVENT serverSideEmit broadcast when requireComplete is true", async () => {
        const { io, serverSideEmit, fetchSockets } = createClusterServerWithStubbedFetch([
            { id: "remote-sock-1", data: { clientType: "machine-scoped", machineId: "m1" } },
        ]);

        try {
            const snapshot = await readSocketRoomSnapshot({
                io,
                room: "machine:m1:acct-1",
                timeoutMs: 1_000,
                requireComplete: true,
            });

            expect(snapshot.complete).toBe(true);
            expect(snapshot.sockets).toHaveLength(1);
            expect(fetchSockets).toHaveBeenCalledTimes(1);
            // Complete-only census must NOT issue the second QUERY_EVENT cluster broadcast.
            expect(serverSideEmit).toHaveBeenCalledTimes(0);
        } finally {
            await io.sockets.adapter.close();
        }
    });

    it("does not emit QUERY_EVENT during discoverRpcTargets with requireSingle or readMachineRpcTargetPresence", async () => {
        const { io, serverSideEmit, fetchSockets } = createClusterServerWithStubbedFetch([]);

        try {
            const singleTarget = await discoverRpcTargets({
                io,
                userId: "acct-1",
                method: "m1:testMethod",
                answeringClient: { requireSingle: true },
                fetchTimeoutMs: 1_000,
            });
            expect(singleTarget.methodRoomEmpty).toBe(true);
            expect(fetchSockets).toHaveBeenCalledTimes(1);
            expect(serverSideEmit).toHaveBeenCalledTimes(0);

            const presence = await readMachineRpcTargetPresence({
                io,
                userId: "acct-1",
                method: "m1:testMethod",
                fetchTimeoutMs: 1_000,
                machineAdmission: {
                    machineId: "m1",
                    custodianAccountId: "acct-1",
                } as never,
            });
            expect(presence).toBe("disconnected");
            expect(fetchSockets).toHaveBeenCalledTimes(2);
            expect(serverSideEmit).toHaveBeenCalledTimes(0);
        } finally {
            await io.sockets.adapter.close();
        }
    });

    it("preserves QUERY_EVENT streaming fallback when acceptPartial is provided", async () => {
        const { io, serverSideEmit, fetchSockets } = createClusterServerWithStubbedFetch([]);

        try {
            const snapshot = await readSocketRoomSnapshot({
                io,
                room: "rpc:acct-1:m1:method",
                timeoutMs: 1_000,
                acceptPartial: async (sockets) => sockets.length > 0,
            });
            expect(snapshot.complete).toBe(true);
            expect(fetchSockets).toHaveBeenCalledTimes(1);
            expect(serverSideEmit).toHaveBeenCalledTimes(1);
        } finally {
            await io.sockets.adapter.close();
        }
    });

    it("checks local room membership in O(1) without touching io.sockets.sockets on empty pods receiving QUERY_EVENT", async () => {
        const { io, serverSideEmit } = createClusterServerWithStubbedFetch([]);
        registerSocketRoomDiscovery(io);

        const socketGetSpy = vi.spyOn(io.sockets.sockets, "get");
        try {
            expect(hasLocalSocketRoom(io, "rpc:acct-1:missing")).toBe(false);
            // Fire 200 cluster-wide QUERY_EVENT broadcasts for rooms absent on this pod.
            // Socket.IO's ClusterAdapter delivers server-side events through Namespace#_onServerSideEmit.
            for (let i = 0; i < 200; i += 1) {
                EventEmitter.prototype.emit.call(io.sockets, "happier:socket-room:query:v1", {
                    room: `rpc:acct-1:absent-${i}`,
                    responseEvent: `happier:socket-room:response:00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
                });
            }

            expect(socketGetSpy).toHaveBeenCalledTimes(0);
            expect(serverSideEmit).toHaveBeenCalledTimes(0);

            // When a room IS present locally, the responder still answers.
            const localSocket = { id: "local-sock-1", connected: true, data: { clientType: "machine-scoped" } } as unknown as Socket;
            io.sockets.sockets.set(localSocket.id, localSocket);
            io.sockets.adapter.rooms.set("rpc:acct-1:present", new Set([localSocket.id]));
            expect(hasLocalSocketRoom(io, "rpc:acct-1:present")).toBe(true);

            EventEmitter.prototype.emit.call(io.sockets, "happier:socket-room:query:v1", {
                room: "rpc:acct-1:present",
                responseEvent: "happier:socket-room:response:11111111-1111-4111-8111-111111111111",
            });
            expect(serverSideEmit).toHaveBeenCalledTimes(1);
        } finally {
            await io.sockets.adapter.close();
        }
    });
});
