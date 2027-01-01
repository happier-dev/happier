import { createHash } from "node:crypto";
import http from "node:http";
import net from "node:net";

import {
    createPeerTcpTunnelRelayAuthorizationSigningInputV2,
    decodePeerTcpTunnelBinaryFrameV2,
    encodePeerTcpTunnelBinaryFrameV2,
    PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
    PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT,
    type PeerTcpTunnelRelayEnvelope,
} from "@happier-dev/protocol";
import { createAdapter } from "@socket.io/redis-streams-adapter";
import { Redis } from "ioredis";
import { Server } from "socket.io";
import { ClusterAdapter, MessageType, type ClusterMessage } from 'socket.io-adapter';
import { io as createClient, type Socket as ClientSocket } from "socket.io-client";
import { deriveMlDsa65PublicKey, signMlDsa65 } from "@happier-dev/protocol/crypto/mlDsa65";
import { afterEach, describe, expect, it, vi } from "vitest";

import { startRedisAdapterRecoveryCluster } from "@/testkit/redisAdapterRecoveryCluster";
import { createPeerMediationViewerSocketOwnershipVerifier } from '@/app/api/socket/viewerSocketOwnership';
import { createMachineSocketOwnershipRegistry } from '@/app/api/socket/machineSocketOwnershipRegistry';
import { registerSocketRoomDiscovery } from '@/app/api/socket/socketRoomDiscovery';

import { getSocketRooms } from "@/app/api/socketRooms";
import { readRedisStreamsAdapterOptionsFromEnv } from "@/config/socketAdapter";
import { resolveRedisAdapterValidationRedisUrl } from "../../../../../../../scripts/resolveRedisAdapterValidationRedisUrl";

import { createPeerTcpTunnelRelayCoordinator } from "./relayCoordinator";
import type { PeerTcpTunnelRelayCoordinator } from "./relayCoordinator";
import { TEST_MACHINE_INSTALLATION_ID } from '../../../../testkit/machineAdmissionPersistenceBoundary';

vi.mock('@/storage/db', async () => {
    const { createMachineAdmissionPersistenceBoundary } = await import('../../../../testkit/machineAdmissionPersistenceBoundary');
    return { db: createMachineAdmissionPersistenceBoundary('relay-cluster-account').db };
});

vi.mock('@/storage/prisma', async (importOriginal) => {
    const sqlite = await importOriginal<typeof import('@/storage/prisma')>();
    const { db } = await import('@/storage/db');
    return { ...sqlite, withSqliteReadSnapshot: db.$transaction };
});

const ACCOUNT_ID = "relay-cluster-account";
const MACHINE_ID = "relay-cluster-machine";
const SOCKET_PATH = "/v1/updates";
const ownershipByIo = new WeakMap<Server, ReturnType<typeof createMachineSocketOwnershipRegistry>>();
const admissionRedisByIo = new WeakMap<Server, Redis>();
const relayKeyPair = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(29)), secretKey: new Uint8Array(32).fill(29) };
const relayAuthorizationTrustRoots = [{
    keyId: "relay-cluster-key",
    publicKey: Buffer.from(relayKeyPair.publicKey).toString("base64url"),
}] as const;

type RedisMemoryInstance = Awaited<
    ReturnType<typeof resolveRedisAdapterValidationRedisUrl>
>["redisMemory"];

type StartedCluster = Readonly<{
    ioA: Server;
    ioB: Server;
    redisA: Redis;
    redisB: Redis;
    redisMemory: RedisMemoryInstance;
    coordinatorA: PeerTcpTunnelRelayCoordinator;
    coordinatorB: PeerTcpTunnelRelayCoordinator;
    portA: number;
    portB: number;
    partitionRedisA(): void;
    healRedisA(): Promise<void>;
    close(): Promise<void>;
}>;

type RedisPartitionProxy = Readonly<{
    redisUrl: string;
    partition(): void;
    heal(): void;
    close(): Promise<void>;
}>;

type ProductRedisModule = typeof import("@/storage/redis/redis");

type RestartableProductCluster = Readonly<{
    ioA: Server;
    ioB: Server;
    redisA: Redis;
    redisB: Redis;
    coordinatorA: PeerTcpTunnelRelayCoordinator;
    coordinatorB: PeerTcpTunnelRelayCoordinator;
    portA: number;
    portB: number;
    restartRedis(): Promise<void>;
    waitForGrantReservationBeforeAdapterRecovery(grantId: string): Promise<void>;
    waitForAdapterRecovery(): Promise<void>;
    close(): Promise<void>;
}>;

async function listen(server: http.Server | net.Server): Promise<number> {
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    if (address && typeof address === "object") return address.port;
    throw new Error("Failed to determine relay cluster test port");
}

async function closeServer(server: http.Server | net.Server): Promise<void> {
    await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function startRedisPartitionProxy(redisUrl: string): Promise<RedisPartitionProxy> {
    const upstreamUrl = new URL(redisUrl);
    const upstreamHost = upstreamUrl.hostname;
    const upstreamPort = Number(upstreamUrl.port || "6379");
    const sockets = new Set<net.Socket>();
    let partitioned = false;
    const server = net.createServer((client) => {
        if (partitioned) {
            client.destroy();
            return;
        }
        const upstream = net.createConnection({
            host: upstreamHost,
            port: upstreamPort,
        });
        sockets.add(client);
        sockets.add(upstream);
        const destroyPair = (): void => {
            sockets.delete(client);
            sockets.delete(upstream);
            client.destroy();
            upstream.destroy();
        };
        client.once("error", destroyPair);
        upstream.once("error", destroyPair);
        client.once("close", destroyPair);
        upstream.once("close", destroyPair);
        client.pipe(upstream);
        upstream.pipe(client);
    });
    const proxyPort = await listen(server);
    const proxyUrl = new URL(redisUrl);
    proxyUrl.hostname = "127.0.0.1";
    proxyUrl.port = String(proxyPort);
    return {
        redisUrl: proxyUrl.toString(),
        partition: () => {
            partitioned = true;
            for (const socket of [...sockets]) socket.destroy();
        },
        heal: () => {
            partitioned = false;
        },
        close: async () => {
            for (const socket of [...sockets]) socket.destroy();
            await closeServer(server);
        },
    };
}

type RegisterRelayModule = typeof import("./registerRelay");

async function loadIsolatedRegisterRelayModule(): Promise<RegisterRelayModule> {
    vi.resetModules();
    return await import("./registerRelay.js");
}

function registerRelayServer(
    io: Server,
    redis: Redis,
    registerRelay: RegisterRelayModule,
    relayCaps: Readonly<{
        maxIdleMs?: number;
        maxDurationMs?: number;
    }> = {},
    createRelayAdmissionRedis: () => Redis = () => {
        const relayAdmission = redis.duplicate({
            enableOfflineQueue: false,
            maxRetriesPerRequest: 0,
            retryStrategy: (attempt: number) => Math.min(attempt * 50, 2_000),
            socketTimeout: 2_000,
        });
        return relayAdmission;
    },
): PeerTcpTunnelRelayCoordinator {
    const ownership = createMachineSocketOwnershipRegistry({ io, redis, config: { enabled: true, instanceId: String(io.httpServer.address()) } });
    ownershipByIo.set(io, ownership);
    const coordinator = createPeerTcpTunnelRelayCoordinator({
        io,
        config: { mode: "redis", createRelayAdmissionRedis: () => {
            const client = createRelayAdmissionRedis();
            admissionRedisByIo.set(io, client);
            return client;
        }, readMachineSocketOwner: ownership.readOwner },
    });
    io.use((socket, next) => {
        if (socket.handshake.auth.clientType !== 'machine-scoped') return next();
        void (async () => {
            // The auth boundary admits secondary sockets solely for the existing injection tests;
            // they cannot replace the real registry's chosen owner.
            const runtimeId = socket.handshake.auth.runtimeId;
            if (typeof runtimeId === 'string' || !await ownership.readOwner({ accountId: ACCOUNT_ID, machineId: MACHINE_ID })) {
                await ownership.claimOwner({ accountId: ACCOUNT_ID, machineId: MACHINE_ID, socketId: socket.id,
                    owner: typeof runtimeId === 'string' ? { runtimeId } : {} });
            }
            socket.once('disconnect', () => { void ownership.releaseOwner({ accountId: ACCOUNT_ID, machineId: MACHINE_ID, socketId: socket.id }); });
            next();
        })().catch(next);
    });
    io.on("connection", (socket) => {
        const clientType = socket.handshake.auth.clientType === "machine-scoped"
            ? "machine-scoped"
            : "user-scoped";
        const machineId = clientType === "machine-scoped" ? MACHINE_ID : undefined;
        socket.data.userId = ACCOUNT_ID;
        socket.data.clientType = clientType;
        if (machineId) {
            socket.data.machineId = machineId;
            socket.data.verifiedMachineInstallationId = TEST_MACHINE_INSTALLATION_ID;
        }
        void socket.join(getSocketRooms({
            userId: ACCOUNT_ID,
            clientType,
            ...(machineId ? { machineId } : {}),
        }));
        registerRelay.registerPeerTcpTunnelRelaySocketHandler(ACCOUNT_ID, socket, {
            io,
            serverRoutedEnabled: true,
            allowedPorts: [3000],
            relayAuthorizationTrustRoots,
            coordinator,
            ...relayCaps,
        });
    });
    return coordinator;
}

async function startCluster(relayCaps: Readonly<{
    maxIdleMs?: number;
    maxDurationMs?: number;
}> = {}): Promise<StartedCluster> {
    const { redisUrl, redisMemory } = await resolveRedisAdapterValidationRedisUrl({
        env: process.env,
    });
    const redisAProxy = await startRedisPartitionProxy(redisUrl);
    const redisA = new Redis(redisAProxy.redisUrl);
    const redisB = new Redis(redisUrl);
    redisA.on("error", () => {
        // Expected while the integration harness severs this replica's Redis path.
    });
    const httpA = http.createServer();
    const httpB = http.createServer();
    const ioA = new Server(httpA, {
        path: SOCKET_PATH,
        transports: ["websocket"],
        serveClient: false,
        adapter: createAdapter(redisA, readRedisStreamsAdapterOptionsFromEnv({})),
    });
    const ioB = new Server(httpB, {
        path: SOCKET_PATH,
        transports: ["websocket"],
        serveClient: false,
        adapter: createAdapter(redisB, readRedisStreamsAdapterOptionsFromEnv({})),
    });
    registerSocketRoomDiscovery(ioA);
    registerSocketRoomDiscovery(ioB);
    const registerRelayA = await loadIsolatedRegisterRelayModule();
    const registerRelayB = await loadIsolatedRegisterRelayModule();
    const coordinatorA = registerRelayServer(ioA, redisA, registerRelayA, relayCaps);
    const coordinatorB = registerRelayServer(ioB, redisB, registerRelayB, relayCaps);
    const portA = await listen(httpA);
    const portB = await listen(httpB);
    return {
        ioA,
        ioB,
        redisA,
        redisB,
        redisMemory,
        coordinatorA,
        coordinatorB,
        portA,
        portB,
        partitionRedisA: () => redisAProxy.partition(),
        healRedisA: async () => {
            redisAProxy.heal();
            // The grant check and the replica's subscriber have their own connections, each back on its own clock.
            // Until then a new tunnel is refused with "route_unavailable", as during the partition.
            const admission = admissionRedisByIo.get(ioA);
            await waitForCondition(() => redisA.status === "ready" && (!admission || admission.status === "ready"));
            await vi.waitFor(async () => {
                const sockets = await ioA.timeout(500).fetchSockets();
                expect(sockets.some(socket => !ioA.sockets.sockets.has(socket.id))).toBe(true);
            }, { timeout: 6_000 });
        },
        close: async () => {
            await ioA.close();
            await coordinatorA.close();
            await ioB.close();
            await coordinatorB.close();
            await closeServer(httpA);
            await closeServer(httpB);
            if (redisA.status === "ready") {
                await redisA.quit();
            } else {
                redisA.disconnect(false);
            }
            await redisB.quit();
            await redisAProxy.close();
            await redisMemory?.stop();
        },
    };
}

async function startRestartableProductCluster(): Promise<RestartableProductCluster> {
    const resolvedRedis = await resolveRedisAdapterValidationRedisUrl({
        env: {} as NodeJS.ProcessEnv,
    });
    if (!resolvedRedis.redisMemory) {
        throw new Error("Redis restart integration requires an embedded Redis instance");
    }
    const { redisUrl, redisMemory } = resolvedRedis;
    const originalRedisUrl = process.env.REDIS_URL;

    const loadProductRedisModule = async (): Promise<ProductRedisModule> => {
        process.env.REDIS_URL = redisUrl;
        vi.resetModules();
        return await import("@/storage/redis/redis");
    };
    const redisModuleA = await loadProductRedisModule();
    const redisA = redisModuleA.getRedisSocketClusterClient();
    // Production hands the adapter its own view of the same root client so the
    // reader/subscriber duplicates are independently instrumented.
    const adapterRedisA = redisModuleA.getRedisSocketClusterAdapterClient();
    const relayAdmissionRedisA = redisModuleA.createRedisSocketClusterRelayAdmissionClient();
    const redisModuleB = await loadProductRedisModule();
    const redisB = redisModuleB.getRedisSocketClusterClient();
    const adapterRedisB = redisModuleB.getRedisSocketClusterAdapterClient();
    const relayAdmissionRedisB = redisModuleB.createRedisSocketClusterRelayAdmissionClient();
    if (originalRedisUrl === undefined) {
        delete process.env.REDIS_URL;
    } else {
        process.env.REDIS_URL = originalRedisUrl;
    }

    const httpA = http.createServer();
    const httpB = http.createServer();
    const ioA = new Server(httpA, {
        path: SOCKET_PATH,
        transports: ["websocket"],
        serveClient: false,
        adapter: createAdapter(adapterRedisA, readRedisStreamsAdapterOptionsFromEnv({})),
    });
    const ioB = new Server(httpB, {
        path: SOCKET_PATH,
        transports: ["websocket"],
        serveClient: false,
        adapter: createAdapter(adapterRedisB, readRedisStreamsAdapterOptionsFromEnv({})),
    });
    registerSocketRoomDiscovery(ioA);
    registerSocketRoomDiscovery(ioB);
    const registerRelayA = await loadIsolatedRegisterRelayModule();
    const registerRelayB = await loadIsolatedRegisterRelayModule();
    const coordinatorA = registerRelayServer(
        ioA,
        redisA,
        registerRelayA,
        {},
        () => relayAdmissionRedisA,
    );
    const coordinatorB = registerRelayServer(
        ioB,
        redisB,
        registerRelayB,
        {},
        () => relayAdmissionRedisB,
    );
    const portA = await listen(httpA);
    const portB = await listen(httpB);

    const waitForRedisReady = async (redis: Redis): Promise<void> => {
        await waitForCondition(() => redis.status === "ready", 15_000);
    };

    return {
        ioA,
        ioB,
        redisA,
        redisB,
        coordinatorA,
        coordinatorB,
        portA,
        portB,
        restartRedis: async () => {
            await redisMemory.stop();
            await new Promise<void>((resolve) => setTimeout(resolve, 1_000));
            await redisMemory.start();
            if (redisA.status === "ready") {
                throw new Error("Redis adapter recovered before the restart probe could exercise admission isolation");
            }
        },
        waitForGrantReservationBeforeAdapterRecovery: async (grantId) => {
            const verifier = new Redis(redisUrl, {
                enableOfflineQueue: false,
                lazyConnect: true,
                maxRetriesPerRequest: 0,
            });
            const grantDigest = createHash("sha256").update(grantId, "utf8").digest("hex");
            const grantKey = `peer-tunnel-relay-grant:v1:${grantDigest}`;
            try {
                await verifier.connect();
                const deadline = Date.now() + 4_000;
                while (Date.now() < deadline) {
                    if (redisA.status === "ready") {
                        throw new Error("Adapter recovered before the dedicated admission client reserved the grant");
                    }
                    if (await verifier.exists(grantKey) === 1) return;
                    await new Promise<void>((resolve) => setTimeout(resolve, 20));
                }
                throw new Error("Dedicated admission client did not reserve the grant before adapter recovery");
            } finally {
                if (verifier.status === "ready") {
                    await verifier.quit();
                } else {
                    verifier.disconnect(false);
                }
            }
        },
        waitForAdapterRecovery: async () => {
            await Promise.all([
                waitForRedisReady(redisA),
                waitForRedisReady(redisB),
            ]);
        },
        close: async () => {
            await ioA.close();
            await coordinatorA.close();
            await ioB.close();
            await coordinatorB.close();
            if (httpA.listening) await closeServer(httpA);
            if (httpB.listening) await closeServer(httpB);
            redisModuleA.closeRedisSocketClusterClient();
            redisModuleB.closeRedisSocketClusterClient();
            await redisMemory.stop();
        },
    };
}

async function connectClient(port: number, clientType: "user-scoped" | "machine-scoped", runtimeId?: string): Promise<ClientSocket> {
    const socket = createClient(`http://127.0.0.1:${port}`, {
        path: SOCKET_PATH,
        transports: ["websocket"],
        timeout: 5_000,
        auth: { clientType, ...(runtimeId ? { runtimeId } : {}) },
    });
    await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out connecting relay cluster client")), 6_000);
        socket.once("connect", () => {
            clearTimeout(timer);
            resolve();
        });
        socket.once("connect_error", (error) => {
            clearTimeout(timer);
            reject(error);
        });
    });
    return socket;
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 6_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (predicate()) return;
        await new Promise<void>((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("Timed out waiting for relay cluster condition");
}

function createOpenEnvelope(input: Readonly<{
    tunnelId: string;
    grantId: string;
    relaySocketId: string;
    issuedAt?: number;
    expiresAt?: number;
    maxIdleMs?: number;
    maxDurationMs?: number;
}>): PeerTcpTunnelRelayEnvelope {
    const now = input.issuedAt ?? Date.now();
    const destination = { host: "127.0.0.1", port: 3000 } as const;
    const payload = {
        v: 2,
        grantId: input.grantId,
        accountId: ACCOUNT_ID,
        targetMachineId: MACHINE_ID,
        flowKind: "voice_media",
        applicationKind: "speech_transcription",
        applicationAttemptId: `attempt_${input.tunnelId}`,
        applicationAuthorityDigest: `sha256:${"ab".repeat(32)}`,
        routeKind: "server_relay",
        tunnelId: input.tunnelId,
        relaySocketId: input.relaySocketId,
        destination,
        capProfileId: "interactive",
        maxFrameBytes: 64 * 1024,
        maxIdleMs: input.maxIdleMs ?? 30_000,
        maxDurationMs: input.maxDurationMs ?? 300_000,
        maxTotalBytes: 64 * 1024 * 1024,
        iat: now,
        exp: input.expiresAt ?? now + 300_000,
        aud: "happier-tcp-tunnel-relay-authorization",
    } as const;
    return {
        v: 1,
        scopeUserId: ACCOUNT_ID,
        sender: { kind: "user", socketId: input.relaySocketId },
        recipient: { kind: "machine", machineId: MACHINE_ID },
        frame: {
            v: 1,
            kind: "open",
            open: {
                v: 1,
                kind: "open",
                tunnelId: input.tunnelId,
                targetMachineId: MACHINE_ID,
                routeKind: "server_relay",
                selectedEncoding: PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
                destination,
                relayAuthorization: {
                    payload,
                    signature: {
                        keyId: "relay-cluster-key",
                        alg: "ml-dsa-65",
                        valueBase64Url: Buffer.from(signMlDsa65(
                            new TextEncoder().encode(
                                createPeerTcpTunnelRelayAuthorizationSigningInputV2(payload),
                            ),
                            relayKeyPair.secretKey,
                        )).toString("base64url"),
                    },
                },
            },
        },
    };
}

function createMachineDataEnvelope(input: Readonly<{
    tunnelId: string;
    userSocketId: string;
    payload: string;
}>): PeerTcpTunnelRelayEnvelope {
    const payload = new TextEncoder().encode(input.payload);
    return {
        v: 2,
        scopeUserId: ACCOUNT_ID,
        sender: { kind: "machine", machineId: MACHINE_ID },
        recipient: { kind: "user", socketId: input.userSocketId },
        encoding: PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
        frame: encodePeerTcpTunnelBinaryFrameV2({
            header: {
                version: 2,
                kind: "data",
                tunnelId: input.tunnelId,
                direction: "daemon_to_client",
                sequence: 0,
                payloadLength: payload.byteLength,
            },
            payload,
        }),
    };
}

function createUserDataEnvelope(input: Readonly<{
    tunnelId: string;
    payload: string;
}>): PeerTcpTunnelRelayEnvelope {
    const payload = new TextEncoder().encode(input.payload);
    return {
        v: 2,
        scopeUserId: ACCOUNT_ID,
        sender: { kind: "user" },
        recipient: { kind: "machine", machineId: MACHINE_ID },
        encoding: PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
        frame: encodePeerTcpTunnelBinaryFrameV2({
            header: {
                version: 2,
                kind: "data",
                tunnelId: input.tunnelId,
                direction: "client_to_daemon",
                sequence: 0,
                payloadLength: payload.byteLength,
            },
            payload,
        }),
    };
}

function decodeBinaryDataEnvelope(
    envelope: PeerTcpTunnelRelayEnvelope,
): Readonly<{ tunnelId: string; payload: Uint8Array }> | null {
    if (envelope.v !== 2) return null;
    const decoded = decodePeerTcpTunnelBinaryFrameV2({
        frame: envelope.frame,
        maxHeaderBytes: 64 * 1024,
        maxPayloadBytes: Number.MAX_SAFE_INTEGER,
    });
    if (!decoded.ok || decoded.header.kind !== "data") return null;
    return { tunnelId: decoded.header.tunnelId, payload: decoded.payload };
}

function isBinaryDataEnvelopeForTunnel(envelope: PeerTcpTunnelRelayEnvelope, tunnelId: string): boolean {
    return decodeBinaryDataEnvelope(envelope)?.tunnelId === tunnelId;
}

function isBinaryTerminalEnvelopeForTunnel(
    envelope: PeerTcpTunnelRelayEnvelope,
    tunnelId: string,
    kind: "close" | "abort",
): boolean {
    if (envelope.v !== 2) return false;
    const decoded = decodePeerTcpTunnelBinaryFrameV2({
        frame: envelope.frame,
        maxHeaderBytes: 64 * 1024,
        maxPayloadBytes: 0,
    });
    return decoded.ok && decoded.header.kind === kind && decoded.header.tunnelId === tunnelId;
}

function createMachineTerminalEnvelope(input: Readonly<{
    tunnelId: string;
    userSocketId: string;
    kind: "close" | "abort";
}>): PeerTcpTunnelRelayEnvelope {
    return {
        v: 2,
        scopeUserId: ACCOUNT_ID,
        sender: { kind: "machine", machineId: MACHINE_ID },
        recipient: { kind: "user", socketId: input.userSocketId },
        encoding: PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
        frame: encodePeerTcpTunnelBinaryFrameV2({
            header: input.kind === "close"
                ? {
                    version: 2,
                    kind: "close",
                    tunnelId: input.tunnelId,
                    halfClose: false,
                    reasonCode: "machine_closed",
                    payloadLength: 0,
                }
                : {
                    version: 2,
                    kind: "abort",
                    tunnelId: input.tunnelId,
                    reasonCode: "machine_aborted",
                    payloadLength: 0,
                },
        }),
    };
}

describe("peer tunnel relay Redis adapter integration", () => {
    const clusters: Array<Readonly<{ close(): Promise<void> }>> = [];
    const clients: ClientSocket[] = [];

    afterEach(async () => {
        vi.restoreAllMocks();
        while (clients.length > 0) clients.pop()?.disconnect();
        while (clusters.length > 0) await clusters.pop()?.close();
    });

    async function startSilentPeerCluster() {
        const cluster = await startRedisAdapterRecoveryCluster({ nodeCount: 3 });
        const [nodeA, nodeB, nodeC] = cluster.nodes;
        const coordinatorA = registerRelayServer(nodeA.io, nodeA.redis, await loadIsolatedRegisterRelayModule());
        const coordinatorB = registerRelayServer(nodeB.io, nodeB.redis, await loadIsolatedRegisterRelayModule());
        clusters.push({ close: () => cluster.close(async () => {
            await coordinatorA.close();
            await coordinatorB.close();
        }) });
        const adapter = nodeC!.io.sockets.adapter;
        if (!(adapter instanceof ClusterAdapter)) throw new Error('Expected real cluster adapter');
        // Hold only the external transport ingress. This peer remains subscribed/countable.
        const receiver = adapter as unknown as { onMessage(message: ClusterMessage, offset?: string): void };
        const original = receiver.onMessage.bind(receiver);
        vi.spyOn(receiver, 'onMessage').mockImplementation((message, offset) => {
            if (message.type !== MessageType.FETCH_SOCKETS && message.type !== MessageType.SERVER_SIDE_EMIT) original(message, offset);
        });
        const user = await connectClient(nodeA.port, 'user-scoped');
        const machine = await connectClient(nodeB.port, 'machine-scoped');
        clients.push(user, machine);
        return { nodeA, nodeB, coordinatorA, coordinatorB, user, machine };
    }

    it('accepts only the exact remote viewer with a silent unrelated peer', async () => {
        const { nodeA, nodeB, user, machine } = await startSilentPeerCluster();
        const verify = createPeerMediationViewerSocketOwnershipVerifier(nodeB.io);
        expect(await verify({ accountId: ACCOUNT_ID, socketId: user.id! })).toBe(true);
        expect(await verify({ accountId: 'wrong-account', socketId: user.id! })).toBe(false);
        expect(await verify({ accountId: ACCOUNT_ID, socketId: machine.id! })).toBe(false);
        const id = user.id!;
        const disconnected = new Promise<void>(resolve => nodeA.io.sockets.sockets.get(id)!.once('disconnect', () => resolve()));
        user.disconnect();
        await disconnected;
        expect(await verify({ accountId: ACCOUNT_ID, socketId: id })).toBe(false);
    });

    it('admits the exact remote machine despite a silent unrelated peer', async () => {
        const { coordinatorA, coordinatorB } = await startSilentPeerCluster();
        const nowMs = Date.now();
        const disconnected = vi.fn();
        expect(await coordinatorA.admit({ accountId: ACCOUNT_ID, machineId: MACHINE_ID,
            expectedInstallationId: TEST_MACHINE_INSTALLATION_ID, tunnelKey: 'silent-admission', grantId: 'silent-admission-grant',
            nowMs, grantExpiresAt: nowMs + 60_000, onMachineEnvelope: () => undefined, onMachineDisconnect: disconnected,
        })).toEqual({ status: 'attached' });
        let closed = false;
        const closing = coordinatorB.close().then(() => { closed = true; });
        await vi.waitFor(() => expect(closed).toBe(true));
        await closing;
        expect(disconnected).toHaveBeenCalledOnce();
    });

    it('refuses a changed installation and retains the grant for the proven owner with a silent unrelated peer', async () => {
        const { nodeA, nodeB, machine, coordinatorA } = await startSilentPeerCluster();
        const machineSocket = nodeB.io.sockets.sockets.get(machine.id!)!;
        const nowMs = Date.now();
        const request = { accountId: ACCOUNT_ID, machineId: MACHINE_ID, expectedInstallationId: TEST_MACHINE_INSTALLATION_ID,
            tunnelKey: 'installation-check', grantId: 'installation-check-grant', nowMs, grantExpiresAt: nowMs + 60_000,
            onMachineEnvelope: () => undefined, onMachineDisconnect: () => undefined };
        const sendToReplica = vi.spyOn(nodeA.io, 'serverSideEmit');
        machineSocket.data.verifiedMachineInstallationId = 'replaced-installation';
        expect(await coordinatorA.admit(request)).toEqual({ status: 'rejected', reason: 'machine_unavailable' });
        expect(sendToReplica).toHaveBeenCalledWith('happier:peer-tunnel:attach:v2', expect.objectContaining({
            machineSocketId: machine.id,
        }));
        machineSocket.data.verifiedMachineInstallationId = TEST_MACHINE_INSTALLATION_ID;
        expect(await coordinatorA.admit(request)).toEqual({ status: 'attached' });
        expect(await coordinatorA.admit({ ...request, tunnelKey: 'installation-reuse' }))
            .toEqual({ status: 'rejected', reason: 'grant_already_consumed' });
    });

    it('unwinds a late attachment reply and releases only its provisional grant with a silent unrelated peer', async () => {
        const { nodeA, coordinatorA, coordinatorB, machine, user } = await startSilentPeerCluster();
        const adapter = nodeA.io.sockets.adapter;
        const receiver = adapter as unknown as { onMessage(message: ClusterMessage, offset?: string): void };
        const original = receiver.onMessage.bind(receiver);
        const held: Array<() => void> = [];
        const hold = vi.spyOn(receiver, 'onMessage').mockImplementation((message, offset) => {
            if (message.type === MessageType.SERVER_SIDE_EMIT && typeof message.data.packet[0] === 'string'
                && message.data.packet[0].startsWith('happier:peer-tunnel:response:')) held.push(() => original(message, offset));
            else original(message, offset);
        });
        const nowMs = Date.now();
        const request = { accountId: ACCOUNT_ID, machineId: MACHINE_ID, expectedInstallationId: TEST_MACHINE_INSTALLATION_ID,
            tunnelKey: 'late-attachment', grantId: 'late-grant', nowMs, grantExpiresAt: nowMs + 60_000,
            onMachineEnvelope: () => undefined, onMachineDisconnect: () => undefined };
        expect(await coordinatorA.admit(request)).toEqual({ status: 'rejected', reason: 'cluster_unavailable' });
        expect(held).toHaveLength(1);
        const envelope = createMachineDataEnvelope({ tunnelId: 'late-attachment', userSocketId: user.id!, payload: 'probe' });
        await vi.waitFor(() => expect(coordinatorB.routeMachineEnvelope({ tunnelKey: request.tunnelKey, machineSocketId: machine.id!, envelope })).toBe('rejected'));
        hold.mockRestore();
        held.forEach(deliver => deliver());
        expect(coordinatorA.routeOwnerEnvelope({ tunnelKey: request.tunnelKey, envelope })).toBe(false);
        expect(await coordinatorA.admit(request)).toEqual({ status: 'attached' });
    });

    it('uses the registry owner among duplicate sockets and refuses owner loss during attachment with a silent unrelated peer', async () => {
        const { nodeA, nodeB, coordinatorA, machine } = await startSilentPeerCluster();
        const other = await connectClient(nodeB.port, 'machine-scoped');
        clients.push(other);
        const nowMs = Date.now();
        const request = { accountId: ACCOUNT_ID, machineId: MACHINE_ID, expectedInstallationId: TEST_MACHINE_INSTALLATION_ID,
            tunnelKey: 'exact-registry-owner', grantId: 'exact-registry-grant', nowMs, grantExpiresAt: nowMs + 60_000,
            onMachineEnvelope: () => undefined, onMachineDisconnect: () => undefined };
        expect(await coordinatorA.admit(request)).toEqual({ status: 'attached' });
        coordinatorA.release(request.tunnelKey);
        const registry = ownershipByIo.get(nodeB.io)!;
        expect((await registry.readOwner({ accountId: ACCOUNT_ID, machineId: MACHINE_ID }))?.socketId).toBe(machine.id);
        // Delay the external reply until the canonical lease has been withdrawn.
        const receiver = nodeA.io.sockets.adapter as unknown as { onMessage(message: ClusterMessage, offset?: string): void };
        const original = receiver.onMessage.bind(receiver);
        let releaseReply: (() => void) | undefined;
        const hold = vi.spyOn(receiver, 'onMessage').mockImplementation((message, offset) => {
            if (message.type === MessageType.SERVER_SIDE_EMIT && typeof message.data.packet[0] === 'string'
                && message.data.packet[0].startsWith('happier:peer-tunnel:response:')) releaseReply = () => original(message, offset);
            else original(message, offset);
        });
        const admission = coordinatorA.admit({ ...request, tunnelKey: 'lost-owner', grantId: 'lost-owner-grant' });
        await vi.waitFor(() => expect(releaseReply).toBeTypeOf('function'));
        await registry.releaseOwner({ accountId: ACCOUNT_ID, machineId: MACHINE_ID, socketId: machine.id! });
        hold.mockRestore();
        releaseReply!();
        expect(await admission).toEqual({ status: 'rejected', reason: 'machine_unavailable' });
    });

    it('refuses ownership withdrawn while the grant commit is in flight with a silent unrelated peer', async () => {
        const { nodeA, nodeB, coordinatorA, coordinatorB, machine, user } = await startSilentPeerCluster();
        const redis = admissionRedisByIo.get(nodeA.io)!;
        const evalCommand = redis.eval.bind(redis);
        let releaseCommit!: () => void;
        const commitGate = new Promise<void>(resolve => { releaseCommit = resolve; });
        let commitPending = false;
        // Delay only the genuine Redis command response, preserving the real compare-and-commit.
        const hold = vi.spyOn(redis, 'eval').mockImplementation(async (...args) => {
            const result = await evalCommand(...args);
            if (String(args[0]).includes("redis.call('SET'")) {
                commitPending = true;
                await commitGate;
            }
            return result;
        });
        const nowMs = Date.now();
        const tunnelKey = 'commit-currentness';
        const admission = coordinatorA.admit({ accountId: ACCOUNT_ID, machineId: MACHINE_ID,
            expectedInstallationId: TEST_MACHINE_INSTALLATION_ID, tunnelKey, grantId: 'commit-currentness-grant',
            nowMs, grantExpiresAt: nowMs + 60_000, onMachineEnvelope: () => undefined, onMachineDisconnect: () => undefined });
        try {
            await vi.waitFor(() => expect(commitPending).toBe(true));
            await ownershipByIo.get(nodeB.io)!.releaseOwner({ accountId: ACCOUNT_ID, machineId: MACHINE_ID, socketId: machine.id! });
        } finally {
            releaseCommit();
            hold.mockRestore();
        }
        expect(await admission).toEqual({ status: 'rejected', reason: 'machine_unavailable' });
        const envelope = createMachineDataEnvelope({ tunnelId: tunnelKey, userSocketId: user.id!, payload: 'withdrawn' });
        await vi.waitFor(() => expect(coordinatorB.routeMachineEnvelope({ tunnelKey, machineSocketId: machine.id!, envelope })).toBe('rejected'));
    });

    it('opens once, streams, refuses grant reuse and settles both exact owners with a silent unrelated peer', async () => {
        const { nodeB, user, machine, coordinatorA, coordinatorB } = await startSilentPeerCluster();
        const adapter = nodeB.io.sockets.adapter;
        if (!(adapter instanceof ClusterAdapter)) throw new Error('Expected real cluster adapter');
        const receiver = adapter as unknown as { onMessage(message: ClusterMessage, offset?: string): void };
        const receive = receiver.onMessage.bind(receiver);
        const censusRequests: ClusterMessage[] = [];
        vi.spyOn(receiver, 'onMessage').mockImplementation((message, offset) => {
            if (message.type === MessageType.FETCH_SOCKETS ||
                (message.type === MessageType.SERVER_SIDE_EMIT && message.data.packet[0] === 'happier:socket-room:query:v1')) {
                censusRequests.push(message);
                return;
            }
            receive(message, offset);
        });
        const machineFrames: PeerTcpTunnelRelayEnvelope[] = [];
        const userFrames: PeerTcpTunnelRelayEnvelope[] = [];
        machine.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, frame => machineFrames.push(frame));
        user.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, frame => userFrames.push(frame));
        const open = async (tunnelId: string, grantId = `grant-${tunnelId}`) => {
            user.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createOpenEnvelope({ tunnelId, grantId, relaySocketId: user.id! }));
            await waitForCondition(() => censusRequests.length > 0 || machineFrames.some(frame =>
                frame.v === 1 && frame.frame.kind === 'open' && frame.frame.open.tunnelId === tunnelId));
            expect(censusRequests.map(message => message.type)).toEqual([]);
        };
        await open('silent-stream');
        user.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createUserDataEnvelope({ tunnelId: 'silent-stream', payload: 'outbound' }));
        machine.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createMachineDataEnvelope({ tunnelId: 'silent-stream', userSocketId: user.id!, payload: 'inbound' }));
        await waitForCondition(() => machineFrames.some(frame => isBinaryDataEnvelopeForTunnel(frame, 'silent-stream'))
            && userFrames.some(frame => isBinaryDataEnvelopeForTunnel(frame, 'silent-stream')));
        machine.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createMachineTerminalEnvelope({ tunnelId: 'silent-stream', userSocketId: user.id!, kind: 'close' }));
        await waitForCondition(() => userFrames.some(frame => isBinaryTerminalEnvelopeForTunnel(frame, 'silent-stream', 'close')));
        user.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createOpenEnvelope({ tunnelId: 'reuse-denied', grantId: 'grant-silent-stream', relaySocketId: user.id! }));
        await waitForCondition(() => userFrames.some(frame => frame.v === 1 && frame.frame.kind === 'abort'
            && frame.frame.tunnelId === 'reuse-denied' && frame.frame.reasonCode === 'relay_authorization_invalid'));
        expect(machineFrames.filter(frame => frame.v === 1 && frame.frame.kind === 'open')).toHaveLength(1);
        await open('silent-cancel');
        user.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, {
            v: 2, scopeUserId: ACCOUNT_ID, sender: { kind: 'user', socketId: user.id! }, recipient: { kind: 'machine', machineId: MACHINE_ID },
            encoding: PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
            frame: encodePeerTcpTunnelBinaryFrameV2({ header: { version: 2, kind: 'abort', tunnelId: 'silent-cancel', reasonCode: 'user_cancelled', payloadLength: 0 } }),
        } satisfies PeerTcpTunnelRelayEnvelope);
        await waitForCondition(() => machineFrames.some(frame => isBinaryTerminalEnvelopeForTunnel(frame, 'silent-cancel', 'abort')));
        await open('silent-detach');
        let closed = false;
        const closing = coordinatorA.close().then(() => { closed = true; });
        await vi.waitFor(() => expect(closed).toBe(true));
        await closing;
        expect(coordinatorB.routeMachineEnvelope({ tunnelKey: `${ACCOUNT_ID}:machine:${MACHINE_ID}:user:silent-detach`, machineSocketId: machine.id!,
            envelope: createMachineDataEnvelope({ tunnelId: 'silent-detach', userSocketId: user.id!, payload: 'closed' }) })).toBe('rejected');
    });

    it("opens through the canonical Redis owner after same-runtime reclaim on one replica", async () => {
        const cluster = await startCluster();
        clusters.push(cluster);
        const user = await connectClient(cluster.portA, "user-scoped");
        const oldMachine = await connectClient(cluster.portB, "machine-scoped", "reconnect-runtime");
        clients.push(user, oldMachine);
        const oldSocketId = oldMachine.id!;
        const machine = await connectClient(cluster.portB, "machine-scoped", "reconnect-runtime");
        clients.push(machine);
        const ownership = ownershipByIo.get(cluster.ioB)!;
        const identity = { accountId: ACCOUNT_ID, machineId: MACHINE_ID };
        expect(await ownership.readOwner(identity)).toMatchObject({ socketId: machine.id, runtimeId: "reconnect-runtime" });
        await ownership.releaseOwner({ ...identity, socketId: oldSocketId });
        expect(await ownership.readOwner(identity)).toMatchObject({ socketId: machine.id });
        await waitForCondition(() => !oldMachine.connected);
        const machineFrames: PeerTcpTunnelRelayEnvelope[] = [];
        machine.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, frame => machineFrames.push(frame));
        user.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createOpenEnvelope({
            tunnelId: "same-runtime-reclaim", grantId: "same-runtime-reclaim-grant", relaySocketId: user.id!,
        }));
        await waitForCondition(() => machineFrames.some(frame => frame.v === 1 && frame.frame.kind === "open"));
        expect(machineFrames.filter(frame => frame.v === 1 && frame.frame.kind === "open")).toHaveLength(1);
    });

    it.each(["restart", "silent partition"] as const)("recovers cross-node tunnel attachment and binary payloads after Redis %s", async (failure) => {
        const cluster = await startRedisAdapterRecoveryCluster();
        const [nodeA, nodeB] = cluster.nodes;
        const coordinatorA = registerRelayServer(nodeA.io, nodeA.redis, await loadIsolatedRegisterRelayModule());
        const coordinatorB = registerRelayServer(nodeB.io, nodeB.redis, await loadIsolatedRegisterRelayModule());
        const user = await connectClient(nodeA.port, "user-scoped");
        let machine = await connectClient(nodeB.port, "machine-scoped", "recovery-runtime");
        const machineFrames: PeerTcpTunnelRelayEnvelope[] = [];
        const userFrames: PeerTcpTunnelRelayEnvelope[] = [];
        machine.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, (frame) => machineFrames.push(frame));
        user.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, (frame) => userFrames.push(frame));
        try {
            const userId = user.id;
            const machineId = machine.id;
            const assertTunnel = async (phase: string) => {
                const tunnelId = `recovery-${phase}`;
                user.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createOpenEnvelope({
                    tunnelId, grantId: `grant-${phase}`, relaySocketId: user.id!,
                }));
                await waitForCondition(() => machineFrames.some((frame) => frame.v === 1
                    && frame.frame.kind === "open" && frame.frame.open.tunnelId === tunnelId));
                const bytes = new Uint8Array([0, 255, 128, 1, 13, 10, 254]);
                for (const direction of ["client_to_daemon", "daemon_to_client"] as const) {
                    const fromUser = direction === "client_to_daemon";
                    const sent: PeerTcpTunnelRelayEnvelope = {
                        v: 2,
                        scopeUserId: ACCOUNT_ID,
                        sender: fromUser ? { kind: "user", socketId: user.id! } : { kind: "machine", machineId: MACHINE_ID },
                        recipient: fromUser ? { kind: "machine", machineId: MACHINE_ID } : { kind: "user", socketId: user.id! },
                        encoding: PEER_TCP_TUNNEL_BINARY_FRAME_ENCODING_V2,
                        frame: encodePeerTcpTunnelBinaryFrameV2({
                            header: { version: 2, kind: "data", tunnelId, direction, sequence: 0, payloadLength: bytes.byteLength },
                            payload: bytes,
                        }),
                    };
                    const frames = fromUser ? machineFrames : userFrames;
                    const previousCount = frames.length;
                    (fromUser ? user : machine).emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, sent);
                    await waitForCondition(() => frames.slice(previousCount).some((frame) => frame.v === 2));
                    const received = frames.slice(previousCount).find((frame) => frame.v === 2);
                    expect(received).toMatchObject({ v: 2, sender: sent.sender, recipient: sent.recipient });
                    if (!received || received.v !== 2) throw new Error("Expected binary envelope");
                    expect(new Uint8Array(received.frame)).toEqual(new Uint8Array(sent.frame));
                }
            };
            await assertTunnel("before");
            await cluster.recover(failure);
            expect(user.id).toBe(userId);
            const ownership = ownershipByIo.get(nodeB.io)!;
            const identity = { accountId: ACCOUNT_ID, machineId: MACHINE_ID };
            if (failure === "restart") {
                // Disposable Redis has no persistence; surviving transport is not ownership.
                expect(await ownership.readOwner(identity)).toBeNull();
                // Reclaim on the still-connected socket before reconnecting the same runtime.
                await ownership.claimOwner({ ...identity, socketId: machine.id!, owner: { runtimeId: "recovery-runtime" } });
                const replacement = await connectClient(nodeB.port, "machine-scoped", "recovery-runtime");
                await waitForCondition(() => !machine.connected);
                machine.disconnect();
                machine = replacement;
                machine.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, frame => machineFrames.push(frame));
                expect(machine.id).not.toBe(machineId);
            } else {
                expect(machine.id).toBe(machineId);
            }
            expect(await ownership.readOwner(identity)).toMatchObject({ socketId: machine.id });
            await assertTunnel("after");
        } finally {
            user.disconnect();
            machine.disconnect();
            await cluster.close(async () => {
                await coordinatorA.close();
                await coordinatorB.close();
            });
        }
    }, 60_000);

    it("fails closed before OPEN when the owner replica loses Redis transport and preserves one global winner after recovery", async () => {
        const cluster = await startCluster();
        clusters.push(cluster);
        const userA = await connectClient(cluster.portA, "user-scoped");
        const userB = await connectClient(cluster.portB, "user-scoped");
        const machine = await connectClient(cluster.portB, "machine-scoped");
        clients.push(userA, userB, machine);

        const userAFrames: PeerTcpTunnelRelayEnvelope[] = [];
        const userBFrames: PeerTcpTunnelRelayEnvelope[] = [];
        const machineFrames: PeerTcpTunnelRelayEnvelope[] = [];
        userA.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, (value) => userAFrames.push(value));
        userB.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, (value) => userBFrames.push(value));
        machine.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, (value) => machineFrames.push(value));

        cluster.partitionRedisA();
        expect(userA.connected).toBe(true);
        expect(userB.connected).toBe(true);
        expect(machine.connected).toBe(true);

        const grantId = "partition-before-open-global-grant";
        const unavailableTunnelId = "partition-before-open-unavailable";
        const unavailableOpen = createOpenEnvelope({
            tunnelId: unavailableTunnelId,
            grantId,
            relaySocketId: userA.id!,
        });
        userA.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, unavailableOpen);

        await waitForCondition(() => userAFrames.some((frame) =>
            frame.v === 1
            && frame.frame.kind === "abort"
            && frame.frame.tunnelId === unavailableTunnelId
            && frame.frame.reasonCode === "route_unavailable",
        ));
        expect(machineFrames.filter((frame) =>
            frame.v === 1
            && frame.frame.kind === "open"
            && frame.frame.open.tunnelId === unavailableTunnelId,
        )).toHaveLength(0);

        await cluster.healRedisA();
        userA.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, unavailableOpen);
        await waitForCondition(() => machineFrames.some((frame) =>
            frame.v === 1
            && frame.frame.kind === "open"
            && frame.frame.open.tunnelId === unavailableTunnelId,
        ));
        userA.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, unavailableOpen);
        userB.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createOpenEnvelope({
            tunnelId: "partition-before-open-duplicate",
            grantId,
            relaySocketId: userB.id!,
        }));
        await waitForCondition(() => userBFrames.some((frame) =>
            frame.v === 1
            && frame.frame.kind === "abort"
            && frame.frame.tunnelId === "partition-before-open-duplicate"
            && frame.frame.reasonCode === "relay_authorization_invalid",
        ));
        await new Promise<void>((resolve) => setTimeout(resolve, 100));
        expect(userAFrames.filter((frame) =>
            frame.v === 1
            && frame.frame.kind === "abort"
            && frame.frame.tunnelId === unavailableTunnelId,
        ).map((frame) => frame.v === 1 && frame.frame.kind === "abort"
            ? frame.frame.reasonCode
            : "unexpected")).toEqual([
            "route_unavailable",
            "tunnel_id_already_open",
        ]);
        expect(machineFrames.filter((frame) =>
            frame.v === 1
            && frame.frame.kind === "open"
            && frame.frame.open.tunnelId === unavailableTunnelId,
        )).toHaveLength(1);
        expect(userBFrames.filter((frame) =>
            frame.v === 1
            && frame.frame.kind === "abort"
            && frame.frame.tunnelId === "partition-before-open-duplicate"
            && frame.frame.reasonCode === "relay_authorization_invalid",
        )).toHaveLength(1);
    });

    it("terminalizes an admitted cross-replica tunnel once during Redis transport partition without reroute or resurrection", async () => {
        const cluster = await startCluster({
            maxIdleMs: 250,
            maxDurationMs: 2_000,
        });
        clusters.push(cluster);
        const user = await connectClient(cluster.portA, "user-scoped");
        const machine = await connectClient(cluster.portB, "machine-scoped");
        clients.push(user, machine);

        const userFrames: PeerTcpTunnelRelayEnvelope[] = [];
        const machineFrames: PeerTcpTunnelRelayEnvelope[] = [];
        user.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, (value) => userFrames.push(value));
        machine.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, (value) => machineFrames.push(value));

        const tunnelId = "partition-after-attachment";
        user.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createOpenEnvelope({
            tunnelId,
            grantId: "partition-after-attachment-grant",
            relaySocketId: user.id!,
            maxIdleMs: 250,
            maxDurationMs: 2_000,
        }));
        await waitForCondition(() => machineFrames.some((frame) =>
            frame.v === 1
            && frame.frame.kind === "open"
            && frame.frame.open.tunnelId === tunnelId,
        ));

        cluster.partitionRedisA();
        expect(user.connected).toBe(true);
        expect(machine.connected).toBe(true);
        user.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createUserDataEnvelope({
            tunnelId,
            payload: "must-not-cross-partition",
        }));
        await new Promise<void>((resolve) => setTimeout(resolve, 100));
        expect(machineFrames.filter((frame) => isBinaryDataEnvelopeForTunnel(frame, tunnelId))).toHaveLength(0);

        await waitForCondition(() => userFrames.some((frame) =>
            frame.v === 1
            && frame.frame.kind === "abort"
            && frame.frame.tunnelId === tunnelId
            && frame.frame.reasonCode === "relay_cap_exceeded",
        ));
        await new Promise<void>((resolve) => setTimeout(resolve, 300));
        expect(userFrames.filter((frame) =>
            frame.v === 1
            && frame.frame.kind === "abort"
            && frame.frame.tunnelId === tunnelId
            && frame.frame.reasonCode === "relay_cap_exceeded",
        )).toHaveLength(1);

        await cluster.healRedisA();
        await waitForCondition(() => cluster.coordinatorB.routeMachineEnvelope({
            tunnelKey: `${ACCOUNT_ID}:machine:${MACHINE_ID}:user:${tunnelId}`,
            machineSocketId: machine.id!,
            envelope: createMachineDataEnvelope({
                tunnelId,
                userSocketId: user.id!,
                payload: "release-probe",
            }),
        }) === "rejected");
        machine.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createMachineDataEnvelope({
            tunnelId,
            userSocketId: user.id!,
            payload: "must-not-resurrect-after-heal",
        }));
        await new Promise<void>((resolve) => setTimeout(resolve, 200));
        expect(userFrames.filter((frame) => isBinaryDataEnvelopeForTunnel(frame, tunnelId))).toHaveLength(0);
        expect(userFrames.filter((frame) =>
            frame.v === 1
            && frame.frame.kind === "abort"
            && frame.frame.tunnelId === tunnelId
            && frame.frame.reasonCode === "relay_cap_exceeded",
        )).toHaveLength(1);

        const freshTunnelId = "partition-after-attachment-fresh";
        user.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createOpenEnvelope({
            tunnelId: freshTunnelId,
            grantId: "partition-after-attachment-fresh-grant",
            relaySocketId: user.id!,
        }));
        user.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createUserDataEnvelope({
            tunnelId: freshTunnelId,
            payload: "fresh-after-heal",
        }));
        await waitForCondition(() => machineFrames.some((frame) =>
            isBinaryDataEnvelopeForTunnel(frame, freshTunnelId),
        ));
    });

    it("reserves before adapter recovery, refuses lost ownership, then routes OPEN after machine reconnect", async () => {
        const cluster = await startRestartableProductCluster();
        clusters.push(cluster);
        const user = await connectClient(cluster.portA, "user-scoped");
        const machine = await connectClient(cluster.portB, "machine-scoped", "product-recovery-runtime");
        clients.push(user, machine);

        const machineFrames: PeerTcpTunnelRelayEnvelope[] = [];
        const userFrames: PeerTcpTunnelRelayEnvelope[] = [];
        machine.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, (value) => machineFrames.push(value));
        user.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, (value) => userFrames.push(value));

        const beforeRestartTunnelId = "redis-restart-before";
        user.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createOpenEnvelope({
            tunnelId: beforeRestartTunnelId,
            grantId: "redis-restart-before-grant",
            relaySocketId: user.id!,
        }));
        await waitForCondition(() => machineFrames.some((frame) =>
            frame.v === 1
            && frame.frame.kind === "open"
            && frame.frame.open.tunnelId === beforeRestartTunnelId,
        ));

        await cluster.restartRedis();
        expect(user.connected).toBe(true);
        expect(machine.connected).toBe(true);

        const expiredTunnelId = "redis-restart-expired";
        user.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createOpenEnvelope({
            tunnelId: expiredTunnelId,
            grantId: "redis-restart-expired-grant",
            relaySocketId: user.id!,
            issuedAt: Date.now() - 2_000,
            expiresAt: Date.now() - 1_000,
        }));
        await waitForCondition(() => userFrames.some((frame) =>
            frame.v === 1
            && frame.frame.kind === "abort"
            && frame.frame.tunnelId === expiredTunnelId
            && frame.frame.reasonCode === "relay_authorization_invalid",
        ));

        const afterRestartTunnelId = "redis-restart-after";
        const afterRestartGrantId = "redis-restart-after-grant";
        user.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createOpenEnvelope({
            tunnelId: afterRestartTunnelId,
            grantId: afterRestartGrantId,
            relaySocketId: user.id!,
        }));
        await cluster.waitForGrantReservationBeforeAdapterRecovery(afterRestartGrantId);
        await cluster.waitForAdapterRecovery();
        await waitForCondition(() => userFrames.some(frame => frame.v === 1 && frame.frame.kind === "abort"
            && frame.frame.tunnelId === afterRestartTunnelId && frame.frame.reasonCode === "route_unavailable"));
        expect(await ownershipByIo.get(cluster.ioB)!.readOwner({ accountId: ACCOUNT_ID, machineId: MACHINE_ID })).toBeNull();
        const replacement = await connectClient(cluster.portB, "machine-scoped", "product-recovery-runtime");
        clients.push(replacement);
        replacement.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, frame => machineFrames.push(frame));
        await waitForCondition(() => !machine.connected);
        user.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createOpenEnvelope({
            tunnelId: "redis-restart-reconnected",
            grantId: "redis-restart-reconnected-grant",
            relaySocketId: user.id!,
        }));
        await waitForCondition(() => machineFrames.some((frame) =>
            frame.v === 1
            && frame.frame.kind === "open"
            && frame.frame.open.tunnelId === "redis-restart-reconnected",
        ), 30_000);

        expect(machineFrames.filter((frame) =>
            frame.v === 1
            && frame.frame.kind === "open"
            && frame.frame.open.tunnelId === "redis-restart-reconnected",
        )).toHaveLength(1);
        expect(userFrames.filter((frame) =>
            frame.v === 1
            && frame.frame.kind === "abort"
            && frame.frame.tunnelId === expiredTunnelId
            && frame.frame.reasonCode === "relay_authorization_invalid",
        )).toHaveLength(1);
    }, 120_000);

    it("keeps admission, machine frames, and recipient disconnect settlement on the user replica", async () => {
        const cluster = await startCluster();
        clusters.push(cluster);
        const userA = await connectClient(cluster.portA, "user-scoped");
        const userB = await connectClient(cluster.portB, "user-scoped");
        const machine = await connectClient(cluster.portB, "machine-scoped");
        clients.push(userA, userB, machine);

        const machineFrames: PeerTcpTunnelRelayEnvelope[] = [];
        const userAFrames: PeerTcpTunnelRelayEnvelope[] = [];
        const userBFrames: PeerTcpTunnelRelayEnvelope[] = [];
        machine.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, (value) => machineFrames.push(value));
        userA.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, (value) => userAFrames.push(value));
        userB.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, (value) => userBFrames.push(value));

        userA.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createOpenEnvelope({
            tunnelId: "duplicate-a",
            grantId: "one-global-grant",
            relaySocketId: userA.id!,
        }));
        userB.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createOpenEnvelope({
            tunnelId: "duplicate-b",
            grantId: "one-global-grant",
            relaySocketId: userB.id!,
        }));

        await waitForCondition(() => {
            const opens = machineFrames.filter((frame) => frame.v === 1 && frame.frame.kind === "open").length;
            const rejected = [...userAFrames, ...userBFrames].filter((frame) =>
                frame.v === 1
                && frame.frame.kind === "abort"
                && frame.frame.reasonCode === "relay_authorization_invalid",
            ).length;
            return opens + rejected >= 2;
        });
        expect(machineFrames.filter((frame) => frame.v === 1 && frame.frame.kind === "open")).toHaveLength(1);
        expect([...userAFrames, ...userBFrames].filter((frame) =>
            frame.v === 1
            && frame.frame.kind === "abort"
            && frame.frame.reasonCode === "relay_authorization_invalid",
        )).toHaveLength(1);

        const immediateTunnelId = "immediate-open-data";
        userA.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createOpenEnvelope({
            tunnelId: immediateTunnelId,
            grantId: "immediate-open-data-grant",
            relaySocketId: userA.id!,
        }));
        userA.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createUserDataEnvelope({
            tunnelId: immediateTunnelId,
            payload: "queued-behind-attachment",
        }));
        await waitForCondition(() => machineFrames.some((frame) =>
            isBinaryDataEnvelopeForTunnel(frame, immediateTunnelId),
        ));
        const immediateKinds = machineFrames
            .flatMap((frame): Array<"open" | "data"> => {
                if (frame.v === 1 && frame.frame.kind === "open"
                    && frame.frame.open.tunnelId === immediateTunnelId) return ["open"];
                return isBinaryDataEnvelopeForTunnel(frame, immediateTunnelId) ? ["data"] : [];
            });
        expect(immediateKinds).toEqual(["open", "data"]);

        const exactSocketTunnelId = "exact-machine-socket";
        userA.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createOpenEnvelope({
            tunnelId: exactSocketTunnelId,
            grantId: "exact-machine-socket-grant",
            relaySocketId: userA.id!,
        }));
        await waitForCondition(() => machineFrames.some((frame) =>
            frame.v === 1
            && frame.frame.kind === "open"
            && frame.frame.open.tunnelId === exactSocketTunnelId,
        ));
        const replacementMachine = await connectClient(cluster.portB, "machine-scoped");
        clients.push(replacementMachine);
        const replacementMachineFrames: PeerTcpTunnelRelayEnvelope[] = [];
        replacementMachine.on(
            PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT,
            (value) => replacementMachineFrames.push(value),
        );
        userA.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createUserDataEnvelope({
            tunnelId: exactSocketTunnelId,
            payload: "exact-recipient-only",
        }));
        await waitForCondition(() => machineFrames.some((frame) =>
            isBinaryDataEnvelopeForTunnel(frame, exactSocketTunnelId),
        ));
        await new Promise<void>((resolve) => setTimeout(resolve, 100));
        expect(replacementMachineFrames.filter((frame) =>
            isBinaryDataEnvelopeForTunnel(frame, exactSocketTunnelId),
        )).toHaveLength(0);

        userA.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createUserDataEnvelope({
            tunnelId: exactSocketTunnelId,
            payload: "x".repeat(70 * 1024),
        }));
        await waitForCondition(() => machineFrames.some((frame) =>
            frame.v === 1
            && frame.frame.kind === "abort"
            && frame.frame.tunnelId === exactSocketTunnelId
            && frame.frame.reasonCode === "relay_cap_exceeded",
        ));
        await new Promise<void>((resolve) => setTimeout(resolve, 100));
        expect(replacementMachineFrames.filter((frame) =>
            frame.v === 1
            && frame.frame.kind === "abort"
            && frame.frame.tunnelId === exactSocketTunnelId,
        )).toHaveLength(0);
        replacementMachine.disconnect();

        const frameTunnelId = "machine-frame";
        userA.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createOpenEnvelope({
            tunnelId: frameTunnelId,
            grantId: "machine-frame-grant",
            relaySocketId: userA.id!,
        }));
        await waitForCondition(() => machineFrames.some((frame) =>
            frame.v === 1 && frame.frame.kind === "open" && frame.frame.open.tunnelId === frameTunnelId,
        ));
        machine.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createMachineDataEnvelope({
            tunnelId: frameTunnelId,
            userSocketId: userA.id!,
            payload: "remote-machine-frame",
        }));
        await waitForCondition(() => userAFrames.some((frame) =>
            isBinaryDataEnvelopeForTunnel(frame, frameTunnelId),
        ));

        const disconnectTunnelId = "recipient-disconnect-before-frame";
        userA.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createOpenEnvelope({
            tunnelId: disconnectTunnelId,
            grantId: "recipient-disconnect-grant",
            relaySocketId: userA.id!,
        }));
        await waitForCondition(() => machineFrames.some((frame) =>
            frame.v === 1
            && frame.frame.kind === "open"
            && frame.frame.open.tunnelId === disconnectTunnelId,
        ));
        machine.disconnect();
        await waitForCondition(() => userAFrames.some((frame) =>
            frame.v === 1
            && frame.frame.kind === "abort"
            && frame.frame.tunnelId === disconnectTunnelId
            && frame.frame.reasonCode === "relay_socket_disconnected",
        ));
        expect(userAFrames.filter((frame) =>
            frame.v === 1
            && frame.frame.kind === "abort"
            && frame.frame.tunnelId === disconnectTunnelId
            && frame.frame.reasonCode === "relay_socket_disconnected",
        )).toHaveLength(1);
    });

    it("continues same-replica exact machine ingress once and rejects replacement terminal injection", async () => {
        const cluster = await startCluster();
        clusters.push(cluster);
        const user = await connectClient(cluster.portA, "user-scoped");
        const machine = await connectClient(cluster.portA, "machine-scoped");
        clients.push(user, machine);

        const userFrames: PeerTcpTunnelRelayEnvelope[] = [];
        const machineFrames: PeerTcpTunnelRelayEnvelope[] = [];
        user.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, (value) => userFrames.push(value));
        machine.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, (value) => machineFrames.push(value));

        const tunnelId = "same-replica-exact";
        user.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createOpenEnvelope({
            tunnelId,
            grantId: "same-replica-exact-grant",
            relaySocketId: user.id!,
        }));
        await waitForCondition(() => machineFrames.some((frame) =>
            frame.v === 1 && frame.frame.kind === "open" && frame.frame.open.tunnelId === tunnelId,
        ));

        const adapter = cluster.ioA.sockets.adapter;
        if (!(adapter instanceof ClusterAdapter)) throw new Error('Expected real cluster adapter');
        const publisher = adapter as unknown as { doPublish(message: ClusterMessage): Promise<string> };
        const publish = vi.spyOn(publisher, 'doPublish');
        user.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createUserDataEnvelope({
            tunnelId,
            payload: 'same-replica-outbound',
        }));
        await waitForCondition(() => machineFrames.some(frame => isBinaryDataEnvelopeForTunnel(frame, tunnelId)));
        const outbound = machineFrames.filter(frame => isBinaryDataEnvelopeForTunnel(frame, tunnelId));
        expect(outbound).toHaveLength(1);
        expect(new TextDecoder().decode(decodeBinaryDataEnvelope(outbound[0]!)?.payload)).toBe('same-replica-outbound');
        const relayBroadcasts = publish.mock.calls.filter(([message]) => {
            if (message.type !== MessageType.BROADCAST) return false;
            const packet = message.data.packet;
            return typeof packet === 'object' && packet !== null && 'data' in packet
                && Array.isArray(packet.data) && packet.data[0] === PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT;
        });
        expect(relayBroadcasts).toHaveLength(0);

        machine.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createMachineDataEnvelope({
            tunnelId,
            userSocketId: user.id!,
            payload: "same-replica-once",
        }));
        await waitForCondition(() => userFrames.some((frame) =>
            isBinaryDataEnvelopeForTunnel(frame, tunnelId),
        ));
        expect(userFrames.filter((frame) => isBinaryDataEnvelopeForTunnel(frame, tunnelId))).toHaveLength(1);

        const replacement = await connectClient(cluster.portA, "machine-scoped");
        clients.push(replacement);
        replacement.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createMachineDataEnvelope({
            tunnelId,
            userSocketId: user.id!,
            payload: "replacement-data",
        }));
        replacement.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createMachineTerminalEnvelope({
            tunnelId,
            userSocketId: user.id!,
            kind: "close",
        }));
        replacement.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createMachineTerminalEnvelope({
            tunnelId,
            userSocketId: user.id!,
            kind: "abort",
        }));
        await new Promise<void>((resolve) => setTimeout(resolve, 150));

        const relayedData = userFrames
            .map(decodeBinaryDataEnvelope)
            .filter((frame): frame is NonNullable<typeof frame> => frame?.tunnelId === tunnelId);
        expect(relayedData).toHaveLength(1);
        expect(new TextDecoder().decode(relayedData[0]?.payload)).toBe("same-replica-once");

        machine.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createMachineTerminalEnvelope({
            tunnelId,
            userSocketId: user.id!,
            kind: "close",
        }));
        await waitForCondition(() => userFrames.some((frame) =>
            isBinaryTerminalEnvelopeForTunnel(frame, tunnelId, "close"),
        ));
        expect(userFrames.filter((frame) =>
            isBinaryTerminalEnvelopeForTunnel(frame, tunnelId, "close"),
        )).toHaveLength(1);

        replacement.disconnect();
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
        const disconnectTunnelId = "same-replica-owner-disconnect";
        user.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createOpenEnvelope({
            tunnelId: disconnectTunnelId,
            grantId: "same-replica-owner-disconnect-grant",
            relaySocketId: user.id!,
        }));
        await waitForCondition(() => machineFrames.some((frame) =>
            frame.v === 1
            && frame.frame.kind === "open"
            && frame.frame.open.tunnelId === disconnectTunnelId,
        ));
        const disconnectReplacement = await connectClient(cluster.portA, "machine-scoped");
        clients.push(disconnectReplacement);
        const disconnectReplacementFrames: PeerTcpTunnelRelayEnvelope[] = [];
        disconnectReplacement.on(
            PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT,
            (value) => disconnectReplacementFrames.push(value),
        );

        user.disconnect();
        await waitForCondition(() => machineFrames.some((frame) =>
            frame.v === 1
            && frame.frame.kind === "abort"
            && frame.frame.tunnelId === disconnectTunnelId
            && frame.frame.reasonCode === "relay_socket_disconnected",
        ));
        await new Promise<void>((resolve) => setTimeout(resolve, 100));
        expect(disconnectReplacementFrames.filter((frame) =>
            frame.v === 1
            && frame.frame.kind === "abort"
            && frame.frame.tunnelId === disconnectTunnelId,
        )).toHaveLength(0);
    });

    it("awaits remote attachment cleanup before the owner coordinator closes", async () => {
        const cluster = await startCluster();
        clusters.push(cluster);
        const user = await connectClient(cluster.portA, "user-scoped");
        const machine = await connectClient(cluster.portB, "machine-scoped");
        clients.push(user, machine);

        const machineFrames: PeerTcpTunnelRelayEnvelope[] = [];
        machine.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, (value) => machineFrames.push(value));
        const tunnelId = "owner-shutdown";
        const open = createOpenEnvelope({
            tunnelId,
            grantId: "owner-shutdown-grant",
            relaySocketId: user.id!,
        });
        user.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, open);
        await waitForCondition(() => machineFrames.some((frame) =>
            frame.v === 1 && frame.frame.kind === "open" && frame.frame.open.tunnelId === tunnelId,
        ));

        await cluster.coordinatorA.close();

        expect(cluster.coordinatorB.routeMachineEnvelope({
            tunnelKey: `${ACCOUNT_ID}:machine:${MACHINE_ID}:user:${tunnelId}`,
            machineSocketId: machine.id!,
            envelope: createMachineDataEnvelope({
                tunnelId,
                userSocketId: user.id!,
                payload: "must-not-route-after-owner-close",
            }),
        })).toBe("rejected");
    });

    it("terminalizes a remote attachment once when its owner replica shuts down gracefully", async () => {
        const cluster = await startCluster();
        clusters.push(cluster);
        const user = await connectClient(cluster.portA, "user-scoped");
        const machine = await connectClient(cluster.portB, "machine-scoped");
        clients.push(user, machine);

        const machineFrames: PeerTcpTunnelRelayEnvelope[] = [];
        machine.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, (value) => machineFrames.push(value));

        const tunnelId = "owner-replica-shutdown";
        user.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createOpenEnvelope({
            tunnelId,
            grantId: "owner-replica-shutdown-grant",
            relaySocketId: user.id!,
        }));
        await waitForCondition(() => machineFrames.some((frame) =>
            frame.v === 1
            && frame.frame.kind === "open"
            && frame.frame.open.tunnelId === tunnelId,
        ));

        // Mirror the production owner-replica shutdown lifecycle.
        await cluster.ioA.close();
        await cluster.coordinatorA.close();

        await waitForCondition(() => machineFrames.some((frame) =>
            frame.v === 1
            && frame.frame.kind === "abort"
            && frame.frame.tunnelId === tunnelId
            && frame.frame.reasonCode === "relay_socket_disconnected",
        ));
        expect(cluster.coordinatorB.routeMachineEnvelope({
            tunnelKey: `${ACCOUNT_ID}:machine:${MACHINE_ID}:user:${tunnelId}`,
            machineSocketId: machine.id!,
            envelope: createMachineDataEnvelope({
                tunnelId,
                userSocketId: user.id!,
                payload: "must-not-reroute-after-owner-shutdown",
            }),
        })).toBe("rejected");

        const survivingUser = await connectClient(cluster.portB, "user-scoped");
        clients.push(survivingUser);
        const survivingTunnelId = "surviving-replica-after-owner-shutdown";
        survivingUser.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createOpenEnvelope({
            tunnelId: survivingTunnelId,
            grantId: "surviving-replica-after-owner-shutdown-grant",
            relaySocketId: survivingUser.id!,
        }));
        await waitForCondition(() => machineFrames.some((frame) =>
            frame.v === 1
            && frame.frame.kind === "open"
            && frame.frame.open.tunnelId === survivingTunnelId,
        ));
        survivingUser.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createUserDataEnvelope({
            tunnelId: survivingTunnelId,
            payload: "surviving-replica-remains-usable",
        }));
        await waitForCondition(() => machineFrames.some((frame) =>
            isBinaryDataEnvelopeForTunnel(frame, survivingTunnelId),
        ));
        await new Promise<void>((resolve) => setTimeout(resolve, 100));
        expect(machineFrames.filter((frame) =>
            frame.v === 1
            && frame.frame.kind === "abort"
            && frame.frame.tunnelId === tunnelId
            && frame.frame.reasonCode === "relay_socket_disconnected",
        )).toHaveLength(1);
    });

    it("notifies the remote owner exactly once when the machine replica shuts down gracefully", async () => {
        const cluster = await startCluster();
        clusters.push(cluster);
        const user = await connectClient(cluster.portA, "user-scoped");
        const machine = await connectClient(cluster.portB, "machine-scoped");
        clients.push(user, machine);

        const userFrames: PeerTcpTunnelRelayEnvelope[] = [];
        const machineFrames: PeerTcpTunnelRelayEnvelope[] = [];
        user.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, (value) => userFrames.push(value));
        machine.on(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, (value) => machineFrames.push(value));

        const tunnelId = "machine-replica-shutdown";
        user.emit(PEER_TCP_TUNNEL_RELAY_SOCKET_EVENT, createOpenEnvelope({
            tunnelId,
            grantId: "machine-replica-shutdown-grant",
            relaySocketId: user.id!,
        }));
        await waitForCondition(() => machineFrames.some((frame) =>
            frame.v === 1 && frame.frame.kind === "open" && frame.frame.open.tunnelId === tunnelId,
        ));

        await cluster.ioB.close();
        await cluster.coordinatorB.close();

        await waitForCondition(() => userFrames.some((frame) =>
            frame.v === 1
            && frame.frame.kind === "abort"
            && frame.frame.tunnelId === tunnelId
            && frame.frame.reasonCode === "relay_socket_disconnected",
        ));
        expect(userFrames.filter((frame) =>
            frame.v === 1
            && frame.frame.kind === "abort"
            && frame.frame.tunnelId === tunnelId
            && frame.frame.reasonCode === "relay_socket_disconnected",
        )).toHaveLength(1);
    });
});
