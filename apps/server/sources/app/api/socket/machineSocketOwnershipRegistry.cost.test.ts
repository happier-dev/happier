import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

describe("machineSocketOwnershipRegistry background timer & Redis batching cost contract", () => {
    beforeEach(() => {
        logMock.mockReset();
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("uses 1 shared timer and 1 pipelined Redis round-trip for 100 connected machines (0 timers at idle)", async () => {
        const io = createIoStub();
        const redisEval = vi.fn().mockResolvedValue("granted");
        const redisHmget = vi.fn().mockResolvedValue([null, null, null, null, null, null, null]);
        let pipelineExecCount = 0;
        let pipelineEvalCommands = 0;
        const redisPipeline = vi.fn(() => {
            const queued: Array<unknown[]> = [];
            const chain = {
                eval: (...args: unknown[]) => {
                    queued.push(args);
                    pipelineEvalCommands += 1;
                    return chain;
                },
                exec: async () => {
                    pipelineExecCount += 1;
                    return queued.map(() => [null, 1] as [Error | null, unknown]);
                },
            };
            return chain;
        });

        const registry = createMachineSocketOwnershipRegistry({
            io,
            config: { enabled: true, instanceId: "instance-1", ttlSeconds: 120 },
            redis: {
                eval: redisEval,
                hmget: redisHmget,
                pipeline: redisPipeline,
            } as never,
        });

        expect(vi.getTimerCount()).toBe(0);

        const MACHINE_COUNT = 100;
        for (let i = 0; i < MACHINE_COUNT; i += 1) {
            setSocket(io, `socket-${i}`, true);
            const claim = await registry.claimOwner({
                accountId: "acct-1",
                machineId: `machine-${i}`,
                socketId: `socket-${i}`,
                owner: {},
            });
            expect(claim).toEqual({ result: "granted" });
        }

        // 1 shared timer for all 100 connected machines instead of 100 per-machine setIntervals.
        expect(vi.getTimerCount()).toBe(1);

        redisEval.mockClear();
        pipelineExecCount = 0;
        pipelineEvalCommands = 0;

        // Advance one refresh cycle (ttlSeconds / 2 = 60_000ms).
        await vi.advanceTimersByTimeAsync(60_000);

        // All 100 refreshes execute in 1 pipelined Redis round-trip instead of 100 separate eval RTTs.
        expect(pipelineExecCount).toBe(1);
        expect(pipelineEvalCommands).toBe(MACHINE_COUNT);
        expect(redisEval).toHaveBeenCalledTimes(0);

        // Releasing all owners returns to 0 active timers at idle.
        redisEval.mockResolvedValue(1);
        for (let i = 0; i < MACHINE_COUNT; i += 1) {
            await registry.releaseOwner({
                accountId: "acct-1",
                machineId: `machine-${i}`,
                socketId: `socket-${i}`,
            });
        }
        expect(vi.getTimerCount()).toBe(0);
    });

    it("revokes only the machine whose pipelined refresh reported lease loss while keeping siblings connected", async () => {
        const io = createIoStub();
        const keptSocket = setSocket(io, "socket-keep", true);
        const lostSocket = setSocket(io, "socket-lost", true);
        const redisEval = vi.fn().mockResolvedValue("granted");
        const redisHmget = vi.fn().mockResolvedValue([null, null, null, null, null, null, null]);
        const redisPipeline = vi.fn(() => {
            const queued: Array<{ key: string }> = [];
            const chain = {
                eval: (_script: unknown, _numKeys: unknown, key: string) => {
                    queued.push({ key });
                    return chain;
                },
                exec: async () => queued.map(({ key }) => [
                    null,
                    key.endsWith(":machine-lost") ? 0 : 1,
                ] as [Error | null, unknown]),
            };
            return chain;
        });

        const registry = createMachineSocketOwnershipRegistry({
            io,
            config: { enabled: true, instanceId: "instance-1", ttlSeconds: 4 },
            redis: {
                eval: redisEval,
                hmget: redisHmget,
                pipeline: redisPipeline,
            } as never,
        });

        await registry.claimOwner({ accountId: "acct-1", machineId: "machine-keep", socketId: "socket-keep", owner: {} });
        await registry.claimOwner({ accountId: "acct-1", machineId: "machine-lost", socketId: "socket-lost", owner: {} });

        await vi.advanceTimersByTimeAsync(2_000);
        await Promise.resolve();

        expect(lostSocket.disconnect).toHaveBeenCalledWith(true);
        expect(keptSocket.disconnect).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(1);

        await registry.releaseOwner({ accountId: "acct-1", machineId: "machine-keep", socketId: "socket-keep" });
        expect(vi.getTimerCount()).toBe(0);
    });
});
