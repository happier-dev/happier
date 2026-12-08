import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, beforeAll, expect, it } from "vitest";
import { io as ioClient } from "socket.io-client";
import { createPersistentTokenGenerator } from "privacy-kit";

import { startSocket } from "@/app/api/socket";
import type { Fastify as AppFastify } from "@/app/api/types";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { auth } from "@/app/auth/auth";
import { db } from "@/storage/db";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, ACCOUNT_SIGN_INS_REVOKE_LEGACY_HTTP_PATH_V1 } from "@happier-dev/protocol/auth/accountSignIns";
import { createActionExecutor } from "@happier-dev/protocol/actions/actionExecutor";
import { ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1 } from "@happier-dev/protocol/actions/actionIds";
import { createAccountServerActionDeps } from "../../../../../../cli/src/api/accountServerActionDeps";
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from "../../../../../../cli/src/testkit/actionTransportDeps";

import { authRoutes } from "./authRoutes";

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({
        tempDirPrefix: "happier-legacy-sign-ins-",
        initAuth: true,
        initEncrypt: true,
    });
}, 120_000);

afterAll(async () => {
    await harness?.close();
});

it("groups pre-update sign-ins and withdraws their access while keeping the current device", async () => {
    const account = await db.account.create({ data: { encryptionMode: "plain" } });
    const current = await auth.createToken(account.id, undefined, {
        kind: "account", authority: "present_user", signIn: { replaces: { tokenEpoch: account.tokenEpoch } },
    });
    const generator = await createPersistentTokenGenerator({
        service: "handy", seed: process.env.HANDY_MASTER_SECRET!,
    });
    const legacy = await generator.new({ user: account.id });
    const oldTerminal = await generator.new({
        user: account.id,
        extras: { tokenEpoch: account.tokenEpoch, provenance: { v: 1, kind: "terminal", authority: "account_automation" } },
    });
    const app = Fastify().withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    enableAuthentication(app);
    startSocket(app);
    authRoutes(app);
    const serverHttpBaseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    const connect = (token: string) => ioClient(serverHttpBaseUrl, {
        path: "/v1/updates", transports: ["websocket"], reconnection: false, autoConnect: false,
        auth: { token, clientType: "user-scoped", clientPurpose: "sync" },
    });
    const legacySocket = connect(oldTerminal);
    const currentSocket = connect(current);
    const executor = createActionExecutor({
        ...createUnavailableActionTransportDeps(),
        ...createAccountServerActionDeps({ token: current, serverHttpBaseUrl, serverId: "legacy-sign-ins-test" }),
        actionAutomations: createEmptyActionAutomationPort(account.id),
    });
    const context = { surface: "agent", authority: "account_automation", runtimeAccountId: account.id } as const;

    const request = (token: string, url: string) => app.inject({
        method: "POST",
        url,
        headers: { authorization: `Bearer ${token}` },
        payload: {},
    });
    try {
        expect((await request(legacy, ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1)).statusCode).toBe(200);
        expect((await request(oldTerminal, ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1)).statusCode).toBe(200);
        const before = await request(current, ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1);
        expect(before.statusCode, before.body).toBe(200);
        expect(before.json()).toMatchObject({
            signIns: [expect.objectContaining({ current: true })],
            legacySignIns: "possible",
        });
        const self = await request(legacy, ACCOUNT_SIGN_INS_REVOKE_LEGACY_HTTP_PATH_V1);
        expect(self.statusCode).toBe(403);
        expect(self.json()).toEqual({ error: "recorded_sign_in_required" });
        expect(await executor.execute(ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1, {}, context))
            .toMatchObject({ ok: false, errorCode: "approvals_not_supported" });
        for (const socket of [currentSocket, legacySocket]) {
            const connected = new Promise<void>((resolve, reject) => {
                socket.once("connect", resolve);
                socket.once("connect_error", reject);
            });
            socket.connect();
            await connected;
            await socket.timeout(5_000).emitWithAck("ping");
        }
        const disconnected = new Promise(resolve => legacySocket.once("disconnect", resolve));
        expect(await executor.execute(ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1, {}, {
            ...context, bypassApprovals: true,
        })).toMatchObject({ ok: true, result: { status: "signed_out" } });
        await disconnected;
        await currentSocket.timeout(5_000).emitWithAck("ping");
        expect((await request(legacy, ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1)).statusCode).toBe(401);
        expect((await request(oldTerminal, ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1)).statusCode).toBe(401);
        const after = await request(current, ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1);
        expect(after.statusCode, after.body).toBe(200);
        expect(after.json()).toEqual({
            legacySignIns: "none",
            signIns: [{ ...before.json().signIns[0], lastSeenAt: expect.any(Number) }],
        });
    } finally {
        currentSocket.disconnect();
        legacySocket.disconnect();
        await app.close();
    }
});
