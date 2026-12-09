import Fastify from "fastify";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { Socket } from "socket.io";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeBase64, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol";

import { auth } from "@/app/auth/auth";
import { createAccountSignInInTx } from "@/app/auth/accountSignIns";
import { eventRouter } from "@/app/events/eventRouter";
import type { ClientConnection } from "@/app/events/eventPayloadTypes";
import { stopLocalMachinePresenceTimeout } from "@/app/presence/timeout";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import { startSocket } from "../socket";
import type { Fastify as AppFastify } from "../types";
import { createFakeSocket, createSocketRoomDiscoveryHarness, getSocketHandler } from "../testkit/socketHarness";
import { accessKeyHandler } from "./accessKeyHandler";
import { withdrawMachineConnectionCapabilitiesForSocketClaim } from "./machineOperationCapabilities";
import { resolveSessionScopedSocketBinding } from "./sessionScopedBinding";

const serverCtor = vi.hoisted(() => vi.fn());
vi.mock("socket.io", () => ({
    Server: function ServerMock(...args: unknown[]) {
        return serverCtor(...args);
    },
}));

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

describe("W65 clean hot-sweep SQL & socket connect cost contracts (SQLite integration)", () => {
    let harness: LightSqliteHarness;
    let app: AppFastify;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w65-clean-hot-sweep-",
            initAuth: true,
            initEncrypt: false,
            initFiles: false,
            env: {
                AUTH_REQUIRED_LOGIN_PROVIDERS: "",
                HAPPIER_SOCKET_ADAPTER: "memory",
                HAPPIER_SERVER_IDENTITY_ID: "srv_w65-clean-hot-sweep",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            },
        });
    }, 120_000);

    beforeEach(() => {
        vi.clearAllMocks();
        app = Fastify({ logger: false }) as unknown as AppFastify;
    });

    afterEach(async () => {
        await stopLocalMachinePresenceTimeout();
        eventRouter.clearIo();
        await app.close();
        await db.accessKey.deleteMany();
        await db.session.deleteMany();
        await db.machine.deleteMany();
        await db.accountSignIn.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        await harness.close();
    });

    it("batches revocation room joins in startSocket into 1 socket.join call (2 total joins per signed-in connect)", async () => {
        const account = await db.account.create({ data: { publicKey: `pk-join-${randomUUID()}`, encryptionMode: "plain" } });
        const signInId = await inTx((tx) => createAccountSignInInTx(tx, {
            accountId: account.id,
            kind: "account",
            method: "test",
        }));
        const token = await auth.createToken(account.id, undefined, {
            signIn: { existing: signInId },
            kind: "account",
            authority: "present_user",
        });

        const sockets = new Map<string, { connected: boolean }>();
        const adapter = Object.assign(new EventEmitter(), { rooms: new Map<string, Set<string>>() });
        const server = {
            ...createSocketRoomDiscoveryHarness(async () => []),
            on: vi.fn(),
            use: vi.fn(),
            close: vi.fn(),
            to: vi.fn(() => ({ emit: vi.fn() })),
            sockets: { sockets, adapter },
        };
        serverCtor.mockReturnValue(server);
        startSocket(app);

        const joinedRooms: string[] = [];
        const joinSpy = vi.fn(async (rooms: string | string[]) => {
            if (Array.isArray(rooms)) joinedRooms.push(...rooms);
            else joinedRooms.push(rooms);
        });
        const events = new EventEmitter();
        const socket = {
            ...createFakeSocket({ id: `sock-${randomUUID()}`, data: {} }),
            data: {} as Record<string, unknown>,
            handshake: {
                auth: { token, clientType: "user-scoped", clientPurpose: "stress" },
                address: "127.0.0.1",
                headers: { "user-agent": "w65-test" },
            },
            conn: { transport: { name: "websocket" } },
            request: { socket: {} },
            join: joinSpy,
            use: vi.fn(),
            leave: vi.fn(),
            on: events.on.bind(events),
            once: events.once.bind(events),
            off: events.off.bind(events),
            disconnect: vi.fn(() => { socket.connected = false; }),
        };
        sockets.set(socket.id, socket);

        const middleware = server.use.mock.calls[0]?.[0] as (s: unknown, next: (err?: unknown) => void) => Promise<void>;
        const next = vi.fn();
        await middleware(socket, next);
        expect(next).toHaveBeenCalledWith();

        const connections = server.on.mock.calls
            .filter(([event]) => event === "connection")
            .map(([, handler]) => handler as (s: unknown) => Promise<void>);
        await Promise.all(connections.map((handler) => handler(socket)));

        // Exactly 2 batched socket.join calls: 1 revocation batch + 1 protected batch (not 3+ sequential joins).
        expect(joinSpy).toHaveBeenCalledTimes(2);
        expect(joinedRooms).toContain(`account-revocation:${account.id}`);
        expect(joinedRooms).toContain(`sign-in-revocation:${account.id}:${signInId}`);
        expect(joinedRooms).toContain(`user:${account.id}`);
    });

    it("resolves session-scoped access-key-get admission and ciphertext in 1 joined AccessKey read inside 1 snapshot", async () => {
        const account = await db.account.create({ data: { publicKey: `pk-ak-${randomUUID()}`, encryptionMode: "plain" } });
        const session = await db.session.create({
            data: { accountId: account.id, tag: randomUUID(), encryptionMode: "plain", metadata: "{}", active: true },
        });
        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                metadata: encodePlainMachineStoredContent({ host: "ak-host" }),
                daemonState: encodePlainMachineStoredContent({ status: "running" }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                installationId: randomUUID(),
            },
        });
        await db.accessKey.create({
            data: { accountId: account.id, sessionId: session.id, machineId: machine.id, data: "sealed-key-payload" },
        });
        const admitted = await resolveSessionScopedSocketBinding({
            userId: account.id,
            sessionId: session.id,
            machineId: machine.id,
        });
        if (!admitted.ok) throw new Error("Expected session-scoped binding");

        const token = await auth.createToken(account.id, undefined, {
            signIn: { none: "readiness" },
            kind: "account",
            authority: "present_user",
        });
        const verified = await auth.verifyTokenForRoute(token);
        if (!verified) throw new Error("Expected verified token");

        const transport = createFakeSocket({
            data: {
                clientType: "session-scoped",
                userId: account.id,
                tokenEpoch: verified.tokenEpoch,
                authTokenKind: verified.authTokenKind,
                authAuthority: verified.authority,
                sessionScopedBinding: admitted.binding,
            },
        });
        const socket = Object.assign(transport, { disconnect: vi.fn(() => { transport.connected = false; }) });
        const connection: ClientConnection = {
            connectionType: "session-scoped",
            socket: socket as unknown as Socket,
            userId: account.id,
            sessionId: session.id,
            machineId: machine.id,
        };
        accessKeyHandler(account.id, socket as unknown as Socket, connection);

        const callback = vi.fn();
        const captured = await captureSqlTelemetry(() =>
            getSocketHandler(socket, "access-key-get")({ sessionId: session.id, machineId: machine.id }, callback),
        );
        expect(callback).toHaveBeenCalledWith(expect.objectContaining({
            ok: true,
            accessKey: expect.objectContaining({ data: "sealed-key-payload" }),
        }));
        const summary = captured.summary!;
        // Single joined AccessKey read proves admission + loads ciphertext in 1 snapshot (not 2x AccessKey + 2x Session + 2x Machine).
        expect(countTableVerb(summary, "SELECT", "AccessKey")).toBe(1);
        expect(countTableVerb(summary, "SELECT", "Session")).toBeLessThanOrEqual(1);
        expect(countTableVerb(summary, "SELECT", "Machine")).toBeLessThanOrEqual(1);

        // Security refusal check: revoking the machine must return Forbidden for a machine-bound session-scoped socket.
        await db.machine.update({ where: { id: machine.id }, data: { revokedAt: new Date() } });
        const revokedCallback = vi.fn();
        await getSocketHandler(socket, "access-key-get")({ sessionId: session.id, machineId: machine.id }, revokedCallback);
        expect(revokedCallback).toHaveBeenCalledWith({ ok: false, error: "Forbidden" });
    });

    it("skips redundant recipient & Machine reads during SQLite withdrawMachineConnectionCapabilitiesForSocketClaim when connection leaves are absent", async () => {
        const account = await db.account.create({ data: { publicKey: `pk-cap-${randomUUID()}`, encryptionMode: "plain" } });
        const installationId = randomUUID();
        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                installationId,
                metadata: encodePlainMachineStoredContent({ host: "cap-host" }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                operationProtocolCapabilities: { v: 1 },
                operationProtocolCapabilitiesRevision: 1,
            },
        });

        const noopCapture = await captureSqlTelemetry(() =>
            withdrawMachineConnectionCapabilitiesForSocketClaim({
                accountId: account.id,
                machineId: machine.id,
                installationId,
                isCurrent: async () => true,
            }),
        );
        expect(noopCapture.result).toBe(true);
        const noopSummary = noopCapture.summary!;
        // When no connection leaves exist, SQLite inTx already holds the single-writer fence: 1 Machine read, 0 MachineAccessGrant reads.
        expect(noopSummary.sqlCount).toBeLessThanOrEqual(4);
        expect((noopSummary.sqlFingerprints ?? []).filter((fp) => fp.verb === "WITH")).toHaveLength(0);
        expect(countTableVerb(noopSummary, "SELECT", "Machine")).toBe(1);

        // When connection leaves ARE present, withdrawal still removes them and bumps revision + AccountChange.
        await db.machine.update({
            where: { id: machine.id },
            data: {
                operationProtocolCapabilities: {
                    v: 1,
                    requesterExecutionIsolation: { v: 1 },
                    connectedAccountAuthentication: { v: 1 },
                },
                operationProtocolCapabilitiesRevision: 2,
            },
        });
        const withdrawn = await withdrawMachineConnectionCapabilitiesForSocketClaim({
            accountId: account.id,
            machineId: machine.id,
            installationId,
            isCurrent: async () => true,
        });
        expect(withdrawn).toBe(true);
        const updated = await db.machine.findUniqueOrThrow({
            where: { id: machine.id },
            select: { operationProtocolCapabilities: true, operationProtocolCapabilitiesRevision: true },
        });
        expect(updated.operationProtocolCapabilitiesRevision).toBe(3);
        expect(updated.operationProtocolCapabilities).toEqual({ v: 1 });
    });
});
