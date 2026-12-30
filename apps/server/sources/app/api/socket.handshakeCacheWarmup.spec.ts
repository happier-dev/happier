import Fastify from "fastify";
import { randomUUID } from "node:crypto";
import { SESSION_RETENTION_COPY_DELETE_PATH_V1 } from "@happier-dev/protocol/retention/sessionLeavingV1";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { auth } from "@/app/auth/auth";
import { registerSessionDeleteRoute } from "@/app/api/routes/session/registerSessionDeleteRoute";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { createSessionPublisherPresence } from "@/app/presence/sessionPublisherPresence";
import { eventRouter } from "@/app/events/eventRouter";
import * as metrics from "@/app/monitoring/metrics/index";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { startSocket } from "./socket";
import { createFakeSocket, createSocketRoomDiscoveryHarness } from "./testkit/socketHarness";
import type { Fastify as AppFastify } from "./types";

const serverCtor = vi.hoisted(() => vi.fn());
// Socket.IO is the transport boundary; authentication and binding stay real.
vi.mock("socket.io", () => ({
    Server: function ServerMock(...args: unknown[]) {
        return serverCtor(...args);
    },
}));

function createHandshakeServer() {
    const server = { ...createSocketRoomDiscoveryHarness(async () => []), on: vi.fn(), use: vi.fn(), close: vi.fn(), to: vi.fn(() => ({ emit: vi.fn() })) };
    serverCtor.mockReturnValue(server);
    return server;
}

describe("startSocket session handshake", () => {
    let harness: LightSqliteHarness;
    let app: AppFastify;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-handshake-warmup-", initAuth: true });
    }, 120_000);

    beforeEach(() => {
        vi.clearAllMocks();
        harness.resetEnv({ AUTH_REQUIRED_LOGIN_PROVIDERS: undefined, HAPPIER_SOCKET_ADAPTER: "memory" });
        app = Fastify({ logger: false }) as unknown as AppFastify;
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        eventRouter.clearIo();
        await app.close();
    });

    afterAll(async () => { await harness.close(); });

    async function runHandshake(ids: { sessionId: string; machineId: string } = { sessionId: "warmup-session", machineId: "warmup-machine" }) {
        const account = await db.account.create({ data: { publicKey: `warmup-${randomUUID()}` } });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
        const server = createHandshakeServer();
        startSocket(app);
        const middleware = server.use.mock.calls[0]?.[0] as
            (socket: Record<string, unknown>, next: (error?: unknown) => void) => Promise<void>;
        const socket = {
            ...createFakeSocket({ id: "warmup-socket" }),
            handshake: { auth: { token, clientType: "session-scoped", ...ids }, headers: {} },
            conn: { transport: { name: "websocket" } },
            data: {} as Record<string, unknown>,
        };
        return { account, middleware, socket };
    }

    it('retains handshake labels only on ordinary app sync sockets and projects reconnect discovery', async () => {
        const { selectRpcTarget } = await import('./socket/rpc/rpcTargetSelection');
        for (const [clientPurpose, deviceLabel, expected] of [
            ['sync', '  My  phone  ', 'My phone'], ['sync', 'x'.repeat(121), 'x'.repeat(120)], ['sync', null, null],
            ['scoped-rpc', 'Not an app', null], ['sync', 42, null],
        ] as const) {
            const { middleware, socket } = await runHandshake();
            Object.assign(socket.handshake.auth, { clientType: 'user-scoped', clientPurpose, deviceLabel });
            const next = vi.fn();
            await middleware(socket, next);
            expect(next).toHaveBeenCalledWith();
            expect(socket.data.rpcDeviceLabel ?? null).toBe(expected);
            const target = { id: 'app', data: socket.data, timeout: () => ({ emitWithAck: async () => null }) };
            expect(selectRpcTarget({ targets: [target], answeringClient: { requireSingle: true, includeCandidates: true } }))
                .toMatchObject({ type: 'target', clients: [{ id: 'app', deviceLabel: expected }] });
        }
    });

    // Admission trims the handshake ids. socket.data carries the admitted ones, the same ids its rooms
    // use, so no later reader of socket.data can key a Session-scoped socket by the raw handshake.
    it("stores the admitted Session and Machine ids on a Session-scoped socket, not the raw handshake ids", async () => {
        const sessionId = `trim-session-${randomUUID()}`;
        const machineId = `trim-machine-${randomUUID()}`;
        const { account, middleware, socket } = await runHandshake({ sessionId: ` ${sessionId} `, machineId: `${machineId} ` });
        Object.assign(socket.handshake.auth, { deviceLabel: 'Not an app' });
        await db.session.create({ data: { id: sessionId, tag: sessionId, accountId: account.id, metadata: "{}", active: true } });
        await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: "{}", active: true } });
        await db.accessKey.create({ data: { accountId: account.id, sessionId, machineId, data: "key" } });
        const next = vi.fn();

        await middleware(socket, next);
        expect(socket.data.rpcDeviceLabel).toBeNull();

        expect(next).toHaveBeenCalledWith();
        expect(socket.data).toMatchObject({ sessionId, machineId });
    });

    it("admits a valid machine-bound Session and records its handshake stages", async () => {
        const { account, middleware, socket } = await runHandshake();
        const lastActiveAt = new Date("2026-04-19T18:00:00.000Z");
        await db.session.create({ data: { id: "warmup-session", tag: "warmup-session", accountId: account.id, metadata: "{}", active: true, lastActiveAt } });
        await db.machine.create({ data: { id: "warmup-machine", accountId: account.id, metadata: "{}", active: true, lastActiveAt } });
        await db.accessKey.create({ data: { accountId: account.id, sessionId: "warmup-session", machineId: "warmup-machine", data: "key" } });
        const stages = vi.spyOn(metrics, "recordSocketAuthHandshakeStageDuration");
        const next = vi.fn();

        await middleware(socket, next);

        expect(next).toHaveBeenCalledWith();
        expect(socket.data.sessionScopedBinding).toEqual({ sessionId: "warmup-session", machineId: "warmup-machine", proof: "machine-access-key" });
        for (const stage of ["verify-token", "login-eligibility", "session-binding"]) {
            expect(stages).toHaveBeenCalledWith(expect.objectContaining({ clientType: "session-scoped", transport: "websocket", stage, result: "ok" }));
        }
    });

    it("removes the Home copy immediately after an active publisher reconnects and closes", async () => {
        const sessionId = `close-session-${randomUUID()}`;
        const machineId = `close-machine-${randomUUID()}`;
        const { account, middleware, socket } = await runHandshake({ sessionId, machineId });
        await db.session.create({ data: { id: sessionId, tag: sessionId, accountId: account.id, metadata: "{}", active: true,
            seq: 1, messages: { create: { seq: 1, content: { t: "encrypted", c: "transcript-row" } } } } });
        await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: "{}", active: true } });
        await db.accessKey.create({ data: { accountId: account.id, sessionId, machineId, data: "key" } });
        const next = vi.fn();
        await middleware(socket, next);
        expect(next).toHaveBeenCalledWith();
        const presence = createSessionPublisherPresence();
        expect(await presence.registerPublisher({ socket, binding: { accountId: account.id, sessionId, machineId },
            completeActivitySnapshot: { state: "idle", activeCount: 0 } })).toMatchObject({ status: "registered" });

        await withAuthenticatedTestApp(api => registerSessionDeleteRoute(api), async api => {
            const remove = () => api.inject({ method: "DELETE", url: SESSION_RETENTION_COPY_DELETE_PATH_V1.replace(":sessionId", sessionId),
                headers: { "x-test-user-id": account.id } });
            expect((await remove()).statusCode).toBe(409);
            expect(await presence.closePublisher({ socket })).toMatchObject({ status: "closed" });
            expect((await db.session.findUniqueOrThrow({ where: { id: sessionId } })).active).toBe(false);
            expect((await remove()).statusCode).toBe(200);
            expect(await db.sessionMessage.count({ where: { sessionId } })).toBe(0);
        });
    });

    it("rejects a session-scoped handshake with upstream_error when binding lookup throws", async () => {
        const { middleware, socket } = await runHandshake();
        vi.spyOn(db.accessKey, "findUnique").mockRejectedValueOnce({ code: "P2037" });
        const exceptions = vi.spyOn(metrics, "recordSocketAuthHandshakeException");
        const stages = vi.spyOn(metrics, "recordSocketAuthHandshakeStageDuration");
        const next = vi.fn();

        await middleware(socket, next);

        expect(next).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: "upstream_error", data: { error: "upstream_error", statusCode: 503 } }));
        expect(socket.data.sessionScopedBinding).toBeUndefined();
        expect(exceptions).toHaveBeenCalledWith({ clientType: "session-scoped", transport: "websocket", stage: "session-binding", classification: "prisma-p2037" });
        expect(stages).toHaveBeenCalledWith(expect.objectContaining({ clientType: "session-scoped", transport: "websocket", stage: "session-binding", result: "error" }));
    });
});
