import { EventEmitter } from "node:events";
import { PeerTcpTunnelRelayEnvelopeSchema } from "@happier-dev/protocol/machines/peer/mediation/tunnel/relay";
import type { Server } from "socket.io";
import { describe, expect, it, vi } from "vitest";

import { createPeerTcpTunnelRelayCoordinator } from "./relayCoordinator";

describe("relayCoordinator multi-replica non-owner cost contracts (W31-G)", () => {
    it("skips PeerTcpTunnelRelayEnvelopeSchema.safeParse on non-owner pods receiving foreign FRAME_EVENT broadcasts", async () => {
        const io = Object.assign(new EventEmitter(), {
            sockets: { sockets: new Map(), adapter: { rooms: new Map() } },
            to: vi.fn(() => ({ emit: vi.fn() })),
            serverSideEmit: vi.fn(),
        });
        const coordinator = createPeerTcpTunnelRelayCoordinator({
            io: io as unknown as Server,
            config: { mode: "memory" },
        });
        const safeParseSpy = vi.spyOn(PeerTcpTunnelRelayEnvelopeSchema, "safeParse");
        try {
            // Simulate 100 cross-pod TCP tunnel data frames belonging to remote owner pods.
            for (let i = 0; i < 100; i += 1) {
                io.emit("happier:peer-tunnel:frame:v1", {
                    attachmentId: `foreign-attachment-${i}`,
                    ownerRouteId: `foreign-owner-route-${i}`,
                    machineSocketId: `machine-socket-${i}`,
                    envelope: {
                        v: 1,
                        scopeUserId: "acct-1",
                        sender: { kind: "machine", machineId: "m1" },
                        recipient: { kind: "user", socketId: "u1" },
                        frame: { v: 1, kind: "data", tunnelId: "t1", seq: i, dataBase64: "AAAA" },
                    },
                });
            }

            // Non-owner pods must reject on ownerRouteId BEFORE running Zod validation.
            expect(safeParseSpy).toHaveBeenCalledTimes(0);
        } finally {
            safeParseSpy.mockRestore();
            await coordinator.close();
        }
    });

    it("never emits serverSideEmit DETACH_EVENT in single-replica memory mode", async () => {
        const serverSideEmit = vi.fn();
        const io = Object.assign(new EventEmitter(), {
            sockets: { sockets: new Map(), adapter: { rooms: new Map() } },
            to: vi.fn(() => ({ emit: vi.fn() })),
            serverSideEmit,
        });
        const coordinator = createPeerTcpTunnelRelayCoordinator({
            io: io as unknown as Server,
            config: { mode: "memory" },
        });
        try {
            // Even when admission fails cleanly, memory mode must never broadcast DETACH_EVENT.
            const result = await coordinator.admit({
                accountId: "acct-mem",
                machineId: "missing-machine",
                tunnelKey: "mem-tunnel",
                grantId: "mem-grant",
                grantExpiresAt: Date.now() + 60_000,
                nowMs: Date.now(),
                onMachineEnvelope: () => undefined,
                onMachineDisconnect: () => undefined,
            });
            expect(result).toEqual({ status: "rejected", reason: "machine_unavailable" });
            expect(serverSideEmit).toHaveBeenCalledTimes(0);
        } finally {
            await coordinator.close();
        }
    });
});
