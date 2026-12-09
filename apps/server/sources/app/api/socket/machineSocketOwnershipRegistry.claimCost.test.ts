import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Server, Socket } from "socket.io";

import { createMachineSocketOwnershipRegistry } from "./machineSocketOwnershipRegistry";

const logMock = vi.hoisted(() => vi.fn());
vi.mock("@/utils/logging/log", () => ({ log: logMock }));

function createIoStub() {
    const sockets = new Map<string, Socket>();
    return {
        sockets: { sockets },
        in: vi.fn((socketId: string) => ({
            disconnectSockets: vi.fn((disconnect: boolean) => {
                if (!disconnect) return;
                const socket = sockets.get(socketId);
                if (!socket) return;
                (socket as unknown as { connected?: boolean }).connected = false;
                const disconnectFn = (socket as unknown as { disconnect?: (close?: boolean) => void }).disconnect;
                disconnectFn?.call(socket, true);
            }),
        })),
    } as unknown as Server;
}

function setSocket(io: Server, socketId: string, connected: boolean): Socket {
    const disconnect = vi.fn((close?: boolean) => {
        if (close !== false) {
            (socket as unknown as { connected?: boolean }).connected = false;
        }
    });
    const socket = { connected, disconnect } as unknown as Socket;
    io.sockets.sockets.set(socketId, socket);
    return socket;
}

describe("machineSocketOwnershipRegistry Redis claimOwner RTT cost contract", () => {
    beforeEach(() => {
        logMock.mockReset();
    });

    it("uses 1 atomic Redis eval RTT (0 pre-claim hmget RTTs) for daemon runtimeId claims, self reclaims, and takeovers", async () => {
        const io = createIoStub();
        const oldSocket = setSocket(io, "socket-old", true);
        const manualSocket = setSocket(io, "socket-manual", true);
        setSocket(io, "socket-new", true);
        setSocket(io, "socket-takeover", true);

        const redisHmget = vi.fn().mockResolvedValue([null, null, null, null, null, null, null]);
        const redisEval = vi.fn()
            .mockResolvedValueOnce("granted")
            .mockResolvedValueOnce(["self", "socket-old"])
            .mockResolvedValueOnce(["takeover", "socket-manual"]);

        const registry = createMachineSocketOwnershipRegistry({
            io,
            config: { enabled: true, instanceId: "instance-1", ttlSeconds: 120 },
            redis: { eval: redisEval, hmget: redisHmget } as never,
        });

        try {
            // 1. Fresh claim with runtimeId -> 1 eval, 0 hmget.
            const granted = await registry.claimOwner({
                accountId: "acct-1",
                machineId: "machine-1",
                socketId: "socket-old",
                owner: { runtimeId: "runtime-1", startupSource: "manual", serviceManaged: false },
            });
            expect(granted).toEqual({ result: "granted" });
            expect(redisEval).toHaveBeenCalledTimes(1);
            expect(redisHmget).toHaveBeenCalledTimes(0);

            // Verify the Lua script itself returns prior existingSocketId atomically for self and takeover.
            const luaScript = String(redisEval.mock.calls[0]?.[0] ?? "");
            expect(luaScript).toContain("return {'self', existingSocketId}");
            expect(luaScript).toContain("return {'takeover', existingSocketId}");

            // 2. Self reclaim with runtimeId -> 1 eval, 0 hmget, disconnects old socket returned by Lua.
            const reclaimed = await registry.claimOwner({
                accountId: "acct-1",
                machineId: "machine-1",
                socketId: "socket-new",
                owner: { runtimeId: "runtime-1", startupSource: "manual", serviceManaged: false },
            });
            expect(reclaimed).toEqual({ result: "already-owned-by-self" });
            expect(oldSocket.disconnect).toHaveBeenCalledWith(true);
            expect(redisEval).toHaveBeenCalledTimes(2);
            expect(redisHmget).toHaveBeenCalledTimes(0);

            // 3. Cross-node takeover -> 1 eval, 0 hmget, disconnects prior socket returned by Lua.
            const takeover = await registry.claimOwner({
                accountId: "acct-1",
                machineId: "machine-2",
                socketId: "socket-takeover",
                owner: { runtimeId: "runtime-2", startupSource: "manual", serviceManaged: false, takeoverRequested: true },
            });
            expect(takeover).toEqual({ result: "takeover-granted" });
            expect(manualSocket.disconnect).toHaveBeenCalledWith(true);
            expect(redisEval).toHaveBeenCalledTimes(3);
            expect(redisHmget).toHaveBeenCalledTimes(0);
        } finally {
            await registry.releaseOwner({ accountId: "acct-1", machineId: "machine-1", socketId: "socket-new" });
            await registry.releaseOwner({ accountId: "acct-1", machineId: "machine-2", socketId: "socket-takeover" });
        }
    });
});
