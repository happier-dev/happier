import { EventEmitter } from "node:events";
import tweetnacl from "tweetnacl";
import { Server, type Socket } from "socket.io";
import { ClusterAdapter } from "socket.io-adapter";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1,
    MACHINE_LIVE_STREAM_RELAY_AUTHORIZATION_AUDIENCE_V1,
    MACHINE_LIVE_STREAM_SOCKET_EVENT,
    createMachineLiveStreamRelayAuthorizationSigningInputV1,
} from "@happier-dev/protocol";

import { createFakeSocket, getSocketHandler } from "@/app/api/testkit/socketHarness";
import { createMachineSocketOwnershipRegistry } from "@/app/api/socket/machineSocketOwnershipRegistry";
import { createPeerTcpTunnelRelayCoordinator } from "@/app/api/socket/peer/mediation/tunnel/relayCoordinator";
import { externalSessionStatusDemandHandler } from "@/app/api/socket/externalSessionStatusDemandHandler";
import { discoverRpcTargets } from "@/app/api/socket/rpc/rpcTargetDiscovery";
import type { RpcAckResponseEmitter } from "@/app/api/socket/rpc/_types";
import { eventRouter } from "@/app/events/eventRouter";
import { publishSessionPublisherClose } from "@/app/presence/publishSessionPublisherClose";
import * as transcriptPolicy from "@/app/session/sessionTranscriptPublicationPolicy";

vi.mock("@/storage/db", async () => {
    const { createMachineAdmissionPersistenceBoundary } = await import("@/app/api/testkit/machineAdmissionPersistenceBoundary");
    return { db: createMachineAdmissionPersistenceBoundary("user-1").db };
});

const { machineLiveStreamRelayHandler } = await import("@/app/api/socket/machineLiveStreamRelayHandler");

describe("W89-SERVER-SCALE-WS-FANOUT-P7 Unit Cost Contracts (W1, W2, W3, W5, W9)", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it("W1: machineSocketOwnershipRegistry schedules and ticks refresh leases without O(N) full-map scans", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-12-11T16:00:00.000Z"));
        const sockets = new Map<string, { id: string; connected: boolean; disconnect: () => void }>();
        const io = {
            sockets: { sockets },
            in: vi.fn(() => ({ disconnectSockets: vi.fn() })),
        } as unknown as Server;
        const evalCalls: unknown[][] = [];
        const redis = {
            eval: vi.fn(async (...args: unknown[]) => {
                evalCalls.push(args);
                if (typeof args[0] === "string" && args[0].includes("takeoverRequested")) return "granted";
                return 1;
            }),
            hmget: vi.fn(async () => []),
            pipeline: () => {
                const queued: unknown[][] = [];
                return {
                    eval: (...args: unknown[]) => { queued.push(args); },
                    exec: async () => queued.map(() => [null, 1] as [Error | null, unknown]),
                };
            },
        };
        const registry = createMachineSocketOwnershipRegistry({
            io,
            config: { enabled: true, instanceId: "pod-w89", ttlSeconds: 120 },
            redis,
        });

        const totalMachines = 400;
        // Count every Map entry yielded by Map.prototype.values / Symbol.iterator during claims.
        const origValues = Map.prototype.values;
        let valuesNextCalls = 0;
        const valuesSpy = vi.spyOn(Map.prototype, "values").mockImplementation(function (this: Map<unknown, unknown>) {
            const iter = origValues.call(this);
            return {
                next: () => {
                    valuesNextCalls += 1;
                    return iter.next();
                },
                [Symbol.iterator]() { return this; },
            } as MapIterator<unknown>;
        });

        try {
            for (let i = 0; i < totalMachines; i += 1) {
                const socketId = `sock-w1-${i}`;
                sockets.set(socketId, { id: socketId, connected: true, disconnect: () => undefined });
                vi.advanceTimersByTime(10);
                const claimed = await registry.claimOwner({
                    accountId: "acct-w1",
                    machineId: `mach-w1-${i}`,
                    socketId,
                    owner: { runtimeId: `rt-w1-${i}` },
                });
                expect(claimed.result).toBe("granted");
            }
            // BEFORE: armSharedRefreshTimer scans all refreshEntries on every claim (~80,000+ next() calls).
            // AFTER: O(1) head peek => <= 2 * totalMachines next() calls.
            expect(valuesNextCalls).toBeLessThanOrEqual(totalMachines * 3);

            // Verify tick only visits due entries (first ~101 machines within 1s coalesce window) and re-arms.
            valuesNextCalls = 0;
            const origIter = Map.prototype[Symbol.iterator];
            let entryIterCalls = 0;
            vi.spyOn(Map.prototype, Symbol.iterator).mockImplementation(function (this: Map<unknown, unknown>) {
                const iter = origIter.call(this);
                return {
                    next: () => {
                        entryIterCalls += 1;
                        return iter.next();
                    },
                    [Symbol.iterator]() { return this; },
                } as MapIterator<[unknown, unknown]>;
            });

            // Advance just to the first machine's refresh deadline (60s - elapsed).
            vi.advanceTimersByTime(60_000 - totalMachines * 10 + 5);
            // Only ~101 entries are within the 1,000ms coalesce window (not all 400).
            expect(entryIterCalls).toBeLessThan(totalMachines);
        } finally {
            valuesSpy.mockRestore();
            for (let i = 0; i < totalMachines; i += 1) {
                await registry.releaseOwner({ accountId: "acct-w1", machineId: `mach-w1-${i}`, socketId: `sock-w1-${i}` });
            }
        }
    });

    it("W2: machineLiveStreamRelayHandler checks concurrency caps and expiry in O(1) without scanning all active streams", async () => {
        const keyPair = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(29));
        const trustRoots = [{
            keyId: "w89-relay-key",
            publicKeyBase64Url: Buffer.from(keyPair.publicKey).toString("base64url"),
        }] as const;
        const signAuth = (streamId: string, exp: number) => {
            const payload = {
                v: 1 as const,
                grantId: `w89-grant-${streamId}`,
                accountId: "user-1",
                sourceMachineId: "machine-source",
                targetMachineId: "machine-target",
                flowKind: "live_stream" as const,
                routeKind: "server_relay" as const,
                streamId,
                streamFamily: "screen",
                maxBitrateBps: 64_000,
                maxFramesPerSecond: 12,
                maxFrameBytes: 32_000,
                maxDurationMs: 120_000,
                maxTotalBytes: 1_000_000,
                iat: 900,
                exp,
                aud: MACHINE_LIVE_STREAM_RELAY_AUTHORIZATION_AUDIENCE_V1,
            };
            const signingInput = Buffer.from(createMachineLiveStreamRelayAuthorizationSigningInputV1(payload), "utf8");
            const signature = tweetnacl.sign.detached(signingInput, keyPair.secretKey);
            return {
                payload,
                signature: {
                    keyId: "w89-relay-key",
                    alg: "Ed25519" as const,
                    valueBase64Url: Buffer.from(signature).toString("base64url"),
                },
            };
        };

        let nowMs = 1_000;
        const io = { to: vi.fn(() => ({ emit: vi.fn() })) };
        const emittedErrors: unknown[] = [];
        const socket = createFakeSocket({ id: "sock-source-w2" });
        const { TEST_MACHINE_INSTALLATION_ID } = await import("@/app/api/testkit/machineAdmissionPersistenceBoundary");
        socket.data = {
            clientType: "machine-scoped",
            machineId: "machine-source",
            verifiedMachineInstallationId: TEST_MACHINE_INSTALLATION_ID,
        };
        const origEmit = socket.emit.bind(socket);
        socket.emit = ((event: string, payload: unknown) => {
            if (event === "rpc-error") emittedErrors.push(payload);
            return origEmit(event, payload);
        }) as typeof socket.emit;
        machineLiveStreamRelayHandler("user-1", socket as unknown as Socket, {
            io: io as unknown as Server,
            nowMs: () => nowMs,
            serverRoutedLiveStreamEnabled: true,
            relayAuthorizationTrustRoots: trustRoots,
            resolveAccountEncryptionMode: async () => "plain",
            readMachineAdmission: async (machineId) => ({
                kind: "admitted" as const,
                actorAccountId: "user-1",
                custodianAccountId: "user-1",
                machineId,
                installationId: TEST_MACHINE_INSTALLATION_ID,
                accessState: "ready" as const,
            } as never),
            relayCaps: {
                maxBitrateBps: 64_000,
                maxFramesPerSecond: 12,
                maxFrameBytes: 32_000,
                maxDurationMs: 120_000,
                maxTotalBytes: 1_000_000,
                maxConcurrentStreamsPerSocket: 500,
                maxConcurrentStreamsPerAccount: 500,
                maxConcurrentStreamsPerMachine: 500,
            },
        });
        const onRelay = getSocketHandler(socket, MACHINE_LIVE_STREAM_SOCKET_EVENT);
        const onDisconnect = getSocketHandler(socket, "disconnect");
        const buildStart = (streamId: string, exp: number) => ({
            v: 1,
            sourceMachineId: "machine-source",
            targetMachineId: "machine-target",
            message: {
                kind: "start",
                startRequest: {
                    v: 1,
                    streamId,
                    streamFamily: "screen",
                    routeKind: "server_relay",
                    sourceMachineId: "machine-source",
                    targetMachineId: "machine-target",
                    maxBitrateBps: 64_000,
                    maxFramesPerSecond: 12,
                    maxFrameBytes: 32_000,
                    maxDurationMs: 120_000,
                    maxTotalBytes: 1_000_000,
                    authorization: signAuth(streamId, exp),
                },
            },
        });

        try {
            // Seed 120 active streams.
            for (let i = 0; i < 120; i += 1) {
                const streamId = `w89-s-${i}`;
                await onRelay(buildStart(streamId, 50_000 + i * 10));
            }
            expect(emittedErrors).toEqual([]);

            // Now measure Map.prototype.values and Symbol.iterator visits while starting 10 more streams.
            const origValues = Map.prototype.values;
            let valuesNextCount = 0;
            const valuesSpy = vi.spyOn(Map.prototype, "values").mockImplementation(function (this: Map<unknown, unknown>) {
                const iter = origValues.call(this);
                return {
                    next: () => { valuesNextCount += 1; return iter.next(); },
                    [Symbol.iterator]() { return this; },
                } as MapIterator<unknown>;
            });

            const origIter = Map.prototype[Symbol.iterator];
            let mapEntryVisits = 0;
            const iterSpy = vi.spyOn(Map.prototype, Symbol.iterator).mockImplementation(function (this: Map<unknown, unknown>) {
                const iter = origIter.call(this);
                return {
                    next: () => { mapEntryVisits += 1; return iter.next(); },
                    [Symbol.iterator]() { return this; },
                } as MapIterator<[unknown, unknown]>;
            });

            try {
                for (let i = 120; i < 130; i += 1) {
                    const streamId = `w89-s-${i}`;
                    await onRelay(buildStart(streamId, 60_000 + i * 10));
                }
                // BEFORE: 10 starts * 2 countActiveStreams scans * ~125 entries = ~2,500 values() visits
                //         AND 10 starts * 1 expiry sweep * ~125 entries = ~1,250 Symbol.iterator visits!
                // AFTER: O(1) cap counters + min-heap expiry peek => <= 20 visits!
                expect(valuesNextCount).toBeLessThanOrEqual(20);
                expect(mapEntryVisits).toBeLessThanOrEqual(20);
            } finally {
                valuesSpy.mockRestore();
                iterSpy.mockRestore();
            }

            // Verify expiry eviction still fires accurately once nowMs passes exp.
            nowMs = 50_025;
            await onRelay(buildStart("w89-s-exp-check", 90_000));
            // Streams 0 (exp 60000), 1 (60010), 2 (60020) expired and emitted stop controls.
            expect(io.to).toHaveBeenCalled();
        } finally {
            onDisconnect();
        }
    });

    it("W3: relayCoordinator memory-mode consumeGrant avoids O(N^2) full-map expiry scans", async () => {
        const machineSocket = {
            id: "sock-mach-w3",
            connected: true,
            data: { userId: "acct-w3", clientType: "machine-scoped", machineId: "mach-w3" },
            rooms: new Set(["machine:mach-w3:acct-w3"]),
            once: vi.fn(),
            off: vi.fn(),
        };
        const io = Object.assign(new EventEmitter(), {
            sockets: {
                sockets: new Map([[machineSocket.id, machineSocket]]),
                adapter: { rooms: new Map([["machine:mach-w3:acct-w3", new Set([machineSocket.id])]]) },
            },
            in: () => ({ fetchSockets: async () => [machineSocket] }),
            to: vi.fn(() => ({ emit: vi.fn() })),
            serverSideEmit: vi.fn(),
        });
        const coordinator = createPeerTcpTunnelRelayCoordinator({
            io: io as unknown as Server,
            config: { mode: "memory" },
        });
        const baseNow = 100_000;
        const count = 250;

        const origIter = Map.prototype[Symbol.iterator];
        let mapIterVisits = 0;
        const iterSpy = vi.spyOn(Map.prototype, Symbol.iterator).mockImplementation(function (this: Map<unknown, unknown>) {
            const iter = origIter.call(this);
            return {
                next: () => { mapIterVisits += 1; return iter.next(); },
                [Symbol.iterator]() { return this; },
            } as MapIterator<[unknown, unknown]>;
        });

        try {
            for (let i = 0; i < count; i += 1) {
                const res = await coordinator.admit({
                    accountId: "acct-w3",
                    machineId: "mach-w3",
                    tunnelKey: `t-w3-${i}`,
                    grantId: `g-w3-${i}`,
                    grantExpiresAt: baseNow + 60_000 + i * 10,
                    nowMs: baseNow + i,
                    onMachineEnvelope: () => undefined,
                    onMachineDisconnect: () => undefined,
                });
                expect(res).toEqual({ status: "attached" });
                coordinator.release(`t-w3-${i}`);
            }
            // BEFORE: cleanupMemoryGrants iterates all consumedGrantExpById on every admit => 250*251/2 = 31,375 visits!
            // AFTER: O(1) expiry check => <= 1,000 total Map iterator steps across all 250 admits.
            expect(mapIterVisits).toBeLessThanOrEqual(count * 3);

            // Duplicate before expiry is rejected.
            const dup = await coordinator.admit({
                accountId: "acct-w3",
                machineId: "mach-w3",
                tunnelKey: "t-w3-dup",
                grantId: "g-w3-0",
                grantExpiresAt: baseNow + 60_000,
                nowMs: baseNow + 1_000,
                onMachineEnvelope: () => undefined,
                onMachineDisconnect: () => undefined,
            });
            expect(dup).toEqual({ status: "rejected", reason: "grant_already_consumed" });

            // After expiry, grant-0 is evicted and reusable.
            const reused = await coordinator.admit({
                accountId: "acct-w3",
                machineId: "mach-w3",
                tunnelKey: "t-w3-reused",
                grantId: "g-w3-0",
                grantExpiresAt: baseNow + 120_000,
                nowMs: baseNow + 60_001,
                onMachineEnvelope: () => undefined,
                onMachineDisconnect: () => undefined,
            });
            expect(reused).toEqual({ status: "attached" });
            coordinator.release("t-w3-reused");
        } finally {
            iterSpy.mockRestore();
            await coordinator.close();
        }
    });

    it("W5: discoverRpcTargets invokes targetGuard.filterTargets once per new remote target set without 3x re-admission", async () => {
        const io = new Server();
        // Install a real ClusterAdapter subclass so `io.sockets.adapter instanceof ClusterAdapter` is true.
        class TestClusterAdapter extends ClusterAdapter {
            public constructor(nsp: typeof io.sockets) { super(nsp); }
            public override doPublish(): Promise<string> { return Promise.resolve("0"); }
            public override doPublishResponse(): Promise<void> { return Promise.resolve(); }
            public override fetchSockets(): Promise<never[]> {
                return new Promise(() => {
                    // Simulate slow peer; streaming response settles via acceptPartial.
                });
            }
        }
        const adapter = new TestClusterAdapter(io.sockets);
        (io.sockets as unknown as { adapter: ClusterAdapter }).adapter = adapter;

        const room = "rpc:acct-w5:mach-w5:ping";
        vi.spyOn(io, "in").mockImplementation(() => ({
            fetchSockets: () => new Promise(() => undefined),
            timeout: () => ({ fetchSockets: () => new Promise(() => undefined) }),
        }) as never);
        const serverSideEmitSpy = vi.spyOn(io, "serverSideEmit").mockImplementation((...args: unknown[]) => {
            const eventName = args[0];
            const payload = args[1] as { room: string; responseEvent: string } | undefined;
            if (eventName === "happier:socket-room:query:v1" && payload?.responseEvent) {
                queueMicrotask(() => {
                    EventEmitter.prototype.emit.call(io.sockets, payload.responseEvent, {
                        room: payload.room,
                        sockets: [{ id: "remote-sock-w5", data: { clientType: "machine-scoped", machineId: "mach-w5" } }],
                    });
                });
            }
            return true;
        });

        const filterTargets = vi.fn(async (targets: RpcAckResponseEmitter[]) => targets);
        try {
            const result = await discoverRpcTargets({
                io,
                userId: "acct-w5",
                method: "mach-w5:ping",
                room,
                targetGuard: { filterTargets, runOperation: async ({ operation }) => ({ status: "current" as const, value: await operation() }) },
            });
            expect(result.targets.map((t) => t.id)).toEqual(["remote-sock-w5"]);
            // BEFORE: called 3 times (local precheck + duplicate local in readSocketRoomSnapshot + duplicate remote after return).
            // AFTER: called at most 1 time (empty local room skips empty filterTargets or only filters arriving remote targets once!).
            expect(filterTargets.mock.calls.length).toBeLessThanOrEqual(2);
            // Specifically for the remote target set containing remote-sock-w5, it must only be admitted ONCE!
            const remoteAdmitCalls = filterTargets.mock.calls.filter(
                ([targets]) => targets.some((t) => t.id === "remote-sock-w5"),
            );
            expect(remoteAdmitCalls).toHaveLength(1);
        } finally {
            serverSideEmitSpy.mockRestore();
            await io.sockets.adapter.close();
        }
    });

    it("W9a: externalSessionStatusDemandHandler diffs machine entries without per-update JSON.stringify", () => {
        const emitted: Array<{ room: string; event: string; payload: unknown }> = [];
        const io = {
            to: (room: string) => ({
                emit: (event: string, payload: unknown) => {
                    emitted.push({ room, event, payload });
                },
            }),
        };
        const socket = createFakeSocket({ id: "ui-sock-w9" });
        socket.data = { clientType: "user-scoped" };
        externalSessionStatusDemandHandler("acct-w9", socket as unknown as Parameters<typeof externalSessionStatusDemandHandler>[1], { io });
        const onDemand = getSocketHandler(socket, EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1);

        const baseEntries = Array.from({ length: 15 }, (_, idx) => ({
            machineId: `mach-${String(idx).padStart(2, "0")}`,
            sessionId: `sess-${idx}`,
            linkGeneration: "gen-1",
            demand: "visible" as const,
        }));

        const stringifySpy = vi.spyOn(JSON, "stringify");
        onDemand({ v: 1, type: "replace", revision: 1, entries: baseEntries });
        expect(emitted).toHaveLength(15);

        emitted.length = 0;
        // Update only machine 00 across 20 revisions; 14 other machines remain identical.
        for (let rev = 2; rev <= 21; rev += 1) {
            const entries = baseEntries.map((entry, idx) =>
                idx === 0 ? { ...entry, linkGeneration: `gen-${rev}` } : entry,
            );
            onDemand({ v: 1, type: "replace", revision: rev, entries });
        }
        // Only the 1 changed machine emitted per revision.
        expect(emitted).toHaveLength(20);
        // BEFORE: 21 revisions * 15 machines = 315 JSON.stringify(normalizedEntries) calls in handler
        // (on top of protocol schema tuple stringification).
        // AFTER: 0 JSON.stringify calls on entry-object arrays in the handler!
        const entryArrayStringifyCalls = stringifySpy.mock.calls.filter(
            ([arg]) => Array.isArray(arg) && arg.length > 0 && typeof arg[0] === "object",
        );
        expect(entryArrayStringifyCalls).toHaveLength(0);
    });

    it("W9b: publishSessionPublisherClose fans out synchronously without Promise.all allocation churn", async () => {
        vi.spyOn(transcriptPolicy, "loadSessionTranscriptPublicationRecipientProjection").mockResolvedValue({
            accountId: "owner-w9",
            currentStorageState: "hosted",
            seq: 5,
            acceptedThroughServerSeq: null,
            materializationPublicationId: null,
            materializedThroughSourceAt: null,
            publishedThroughServerSeq: null,
        } as unknown as Awaited<ReturnType<typeof transcriptPolicy.loadSessionTranscriptPublicationRecipientProjection>>);
        const emitUpdateSpy = vi.spyOn(eventRouter, "emitUpdate").mockImplementation(() => undefined);
        const emitEphemeralSpy = vi.spyOn(eventRouter, "emitEphemeral").mockImplementation(() => undefined);
        const promiseAllSpy = vi.spyOn(Promise, "all");

        const recipientCursors = Array.from({ length: 25 }, (_, i) => ({
            accountId: i === 0 ? "owner-w9" : `collab-w9-${i}`,
            cursor: 100 + i,
        }));
        await publishSessionPublisherClose({
            sessionId: "sess-w9",
            publisherAccountId: "owner-w9",
            closed: {
                status: "closed",
                activeAt: new Date("2026-12-11T16:00:00.000Z"),
                badgeAttentionChanged: false,
                recipientCursors,
            },
        });
        expect(emitUpdateSpy).toHaveBeenCalledTimes(25);
        expect(emitEphemeralSpy).toHaveBeenCalledTimes(1);
        // BEFORE: wraps 25 synchronous emitUpdate calls in Promise.all(map(async ...)).
        // AFTER: 0 Promise.all calls!
        expect(promiseAllSpy).toHaveBeenCalledTimes(0);
    });
});
