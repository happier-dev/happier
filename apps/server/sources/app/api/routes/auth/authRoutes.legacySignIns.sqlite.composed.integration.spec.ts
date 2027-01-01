import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, beforeAll, expect, it } from "vitest";
import { decodeProtectedHeader } from "jose";
import { io as ioClient } from "socket.io-client";
import { createReleasedTokenGenerator } from "../../../../../../../packages/privacy-kit/src/modules/tokens/releasedToken.testkit";

import { startSocket } from "@/app/api/socket";
import type { Fastify as AppFastify } from "@/app/api/types";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { RefreshCredentialBootstrapRefusedError } from "@/app/auth/refreshCredentials";
import { inTx } from "@/storage/inTx";
import { revokeMachineInTx } from "@/app/machines/machineMutations";
import { resolveApiHotEndpointRateLimit } from "@/app/api/utils/apiRateLimitCatalog";
import { auth } from "@/app/auth/auth";
import { db } from "@/storage/db";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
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
    const generator = await createReleasedTokenGenerator({
        service: "handy", seed: process.env.HANDY_MASTER_SECRET!,
    });
    const legacy = await generator.new({ user: account.id });
    const oldTerminal = await generator.new({
        user: account.id,
        extras: { session: "old-terminal" },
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
    const context = { surface: "cli", authority: "present_user", runtimeAccountId: account.id } as const;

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

/** A restarted Home keeps its database and secrets and derives its keys again. */
async function restartHomeAuth(): Promise<void> {
    Object.assign(auth, new (auth.constructor as new () => typeof auth)());
    await auth.init();
}

it("exchanges each stored 0.2 sign-in of one Account by itself, also after a restart", async () => {
    const account = await db.account.create({ data: { encryptionMode: "plain" } });
    const generator = await createReleasedTokenGenerator({ service: "handy", seed: process.env.HANDY_MASTER_SECRET! });
    const [firstStored, secondStored] = [await generator.new({ user: account.id }), await generator.new({ user: account.id })];
    const app = Fastify().withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    enableAuthentication(app);
    authRoutes(app);
    const exchange = async (token: string) => {
        const response = await app.inject({ method: "POST", url: "/v1/auth/refresh/bootstrap", headers: { authorization: `Bearer ${token}` } });
        expect(response.statusCode, response.body).toBe(200);
        const issued: string = response.json().token;
        expect(decodeProtectedHeader(issued).alg).toBe("HS256");
        return issued;
    };
    try {
        const first = await exchange(firstStored);
        await restartHomeAuth();
        expect(await auth.verifyTokenForRoute(secondStored)).toMatchObject({ userId: account.id, legacy: true });
        const second = await exchange(secondStored);
        const signInIds = await Promise.all([first, second].map(async token => (await auth.verifyToken(token))?.signIn?.id));
        expect(signInIds).toEqual([expect.any(String), expect.any(String)]);
        expect(new Set(signInIds).size).toBe(2);
        expect(await db.accountSignIn.count({ where: { accountId: account.id } })).toBe(2);
    } finally { await app.close(); }
});

it("ends a carried-over pairing and its upgraded sign-in when its Machine is removed", async () => {
    const account = await db.account.create({ data: { encryptionMode: "plain" } });
    const machine = await db.machine.create({ data: { id: "machine-carried", accountId: account.id, metadata: "{}" } });
    const peer = await db.machine.create({ data: { id: "machine-carried-peer", accountId: account.id, metadata: "{}" } });
    // Seed the released 0.2 storage boundary, including on the pre-port RED tree.
    await db.$executeRawUnsafe('CREATE TABLE IF NOT EXISTS "TerminalSignInMachine" ("accountId" TEXT NOT NULL, "terminalSignInId" TEXT NOT NULL, "machineId" TEXT NOT NULL, "endedAt" DATETIME, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY ("accountId", "terminalSignInId", "machineId"))');
    for (const id of [machine.id, peer.id]) {
        await db.$executeRawUnsafe('INSERT INTO "TerminalSignInMachine" ("accountId", "terminalSignInId", "machineId") VALUES (?, ?, ?)', account.id, "carried-pairing", id);
    }
    const generator = await createReleasedTokenGenerator({ service: "handy", seed: process.env.HANDY_MASTER_SECRET! });
    const token = await generator.new({ user: account.id, extras: { session: "carried-pairing" } });
    const other = await generator.new({ user: account.id, extras: { session: "other-pairing" } });
    expect(await auth.verifyTokenForRoute(token)).not.toBeNull();
    const app = Fastify().withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    enableAuthentication(app);
    authRoutes(app);
    try {
        let pairingWrites = 0;
        const stop = observeSqliteRequests({ before(request) {
            if (request.model === "TerminalSignInMachine" && (request.action === "upsertOne" || request.action === "createMany")) pairingWrites++;
        } });
        const upgraded = await app.inject({ method: "POST", url: "/v1/auth/refresh/bootstrap", headers: { authorization: `Bearer ${token}` } })
            .finally(stop);
        expect(upgraded.statusCode, upgraded.body).toBe(200);
        const upgradedSignInId = (await auth.verifyTokenForRoute(upgraded.json().token))?.signIn?.id;
        if (!upgradedSignInId) throw new Error("Expected a verified upgraded sign-in");
        expect(await db.terminalSignInMachine.findMany({
            where: { accountId: account.id, terminalSignInId: upgradedSignInId, endedAt: null },
            select: { machineId: true }, orderBy: { machineId: "asc" },
        })).toEqual([{ machineId: machine.id }, { machineId: peer.id }]);
        expect(await inTx(tx => revokeMachineInTx(tx, { accountId: account.id, machineId: machine.id }))).toMatchObject({ ok: true });
        expect(await auth.verifyTokenForRoute(token)).toBeNull();
        expect(await auth.verifyTokenForRoute(upgraded.json().token)).toBeNull();
        expect(await auth.verifyTokenForRoute(other)).not.toBeNull();
        // The mint transaction must also refuse a bearer verified before Remove.
        await expect(inTx(tx => auth.createRefreshableTokenInTx(tx, account.id, { session: "carried-pairing" }, {
            kind: "terminal", authority: "account_automation", signIn: { replaces: { tokenEpoch: 0 } },
        }))).rejects.toBeInstanceOf(RefreshCredentialBootstrapRefusedError);
        const retry = await app.inject({ method: "POST", url: "/v1/auth/refresh/bootstrap", headers: { authorization: `Bearer ${token}` } });
        expect(retry.statusCode).toBe(401);
        expect(retry.json()).toEqual({ error: "invalid_refresh_credential" });
        expect(pairingWrites).toBe(1);
    } finally { await app.close(); }
});

it.each([
    { source: "manual", revoked: false },
    { source: "automatic", revoked: false },
    { source: "automatic", revoked: true },
])("keeps a carried-over pairing only for a live automatic replacement ($source, revoked: $revoked)", async ({ source, revoked }) => {
    const account = await db.account.create({ data: { encryptionMode: "plain" } });
    const replacement = await db.machine.create({ data: { id: `machine-replacement-${source}-${revoked}`, accountId: account.id, metadata: "{}", revokedAt: revoked ? new Date() : null } });
    const old = await db.machine.create({ data: { id: `machine-old-${source}-${revoked}`, accountId: account.id, metadata: "{}", replacedByMachineId: replacement.id, replacementSource: source } });
    await db.$executeRawUnsafe('CREATE TABLE IF NOT EXISTS "TerminalSignInMachine" ("accountId" TEXT NOT NULL, "terminalSignInId" TEXT NOT NULL, "machineId" TEXT NOT NULL, "endedAt" DATETIME, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY ("accountId", "terminalSignInId", "machineId"))');
    for (const id of [old.id, replacement.id]) await db.$executeRawUnsafe('INSERT INTO "TerminalSignInMachine" ("accountId", "terminalSignInId", "machineId") VALUES (?, ?, ?)', account.id, "replacement-pairing", id);
    const generator = await createReleasedTokenGenerator({ service: "handy", seed: process.env.HANDY_MASTER_SECRET! });
    const token = await generator.new({ user: account.id, extras: { session: "replacement-pairing" } });
    expect(await auth.verifyTokenForRoute(token)).not.toBeNull();
    await inTx(tx => revokeMachineInTx(tx, { accountId: account.id, machineId: old.id }));
    if (source === "automatic" && !revoked) expect(await auth.verifyTokenForRoute(token)).not.toBeNull();
    else expect(await auth.verifyTokenForRoute(token)).toBeNull();
});

it("isolates Sign out everywhere budgets while ordinary routes retain the Account budget", async () => {
    const account = await db.account.create({ data: { encryptionMode: "plain" } });
    const first = await auth.createToken(account.id, undefined, { kind: "account", authority: "present_user", signIn: { replaces: { tokenEpoch: 0 } } });
    const second = await auth.createToken(account.id, undefined, { kind: "account", authority: "present_user", signIn: { replaces: { tokenEpoch: 0 } } });
    const env = { HAPPIER_API_RATE_LIMITS_ENABLED: "1" };
    // Use the existing catalog boundary so this also detects missing route policy.
    const ordinary = resolveApiHotEndpointRateLimit(env, "machines");
    const signOut = resolveApiHotEndpointRateLimit(env, "auth.signOutEverywhere" as Parameters<typeof resolveApiHotEndpointRateLimit>[1]);
    expect(signOut).not.toBe(false);
    if (!ordinary || !signOut || !ordinary.keyGenerator || !signOut.keyGenerator) throw new Error("Missing rate-limit policy");
    const request = (token: string) => ({ ip: "192.0.2.1", headers: { authorization: `Bearer ${token}` } });
    expect(await ordinary.keyGenerator(request(first))).toBe(await ordinary.keyGenerator(request(second)));
    const before = await signOut.keyGenerator(request(first));
    expect(before).not.toBe(await signOut.keyGenerator(request(second)));
    const generator = await createReleasedTokenGenerator({ service: "handy", seed: process.env.HANDY_MASTER_SECRET! });
    const paired = await generator.new({ user: account.id, extras: { session: "rate-pairing-a", tokenEpoch: 0 } });
    const sibling = await generator.new({ user: account.id, extras: { session: "rate-pairing-b", tokenEpoch: 0 } });
    const pairingKey = await signOut.keyGenerator(request(paired));
    expect(pairingKey).not.toBe(await signOut.keyGenerator(request(sibling)));
    expect(await ordinary.keyGenerator(request(paired))).toBe(await ordinary.keyGenerator(request(sibling)));
    // Keep the pairing selector identical so omitting the epoch cannot pass.
    await db.account.update({ where: { id: account.id }, data: { tokenEpoch: 1 } });
    const renewed = await generator.new({ user: account.id, extras: { session: "rate-pairing-a", tokenEpoch: 1 } });
    expect(await auth.verifyTokenForRoute(renewed)).not.toBeNull();
    expect(pairingKey).not.toBe(await signOut.keyGenerator(request(renewed)));
});


it("withdraws earlier Upgraded devices while keeping the upgraded device in hand", async () => {
    const account = await db.account.create({ data: { encryptionMode: "plain" } });
    const options = { kind: "account", authority: "present_user", signIn: { replaces: { tokenEpoch: 0 } } } as const;
    const current = await auth.createToken(account.id, undefined, options);
    const earlier = await auth.createToken(account.id, undefined, options);
    const sid = (await auth.verifyToken(current))?.signIn?.id;
    if (!sid) throw new Error("Missing upgraded sign-in");
    expect(await auth.verifyToken(earlier)).not.toBeNull();
    expect(await auth.signOutLegacySignIns(account.id, sid)).toBe(true);
    expect(await auth.verifyToken(earlier)).toBeNull();
    expect(await auth.verifyToken(current)).not.toBeNull();
});
