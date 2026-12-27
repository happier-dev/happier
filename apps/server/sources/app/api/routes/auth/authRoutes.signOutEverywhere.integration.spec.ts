import { PASSWORD_ENVELOPE_WRITER_PROFILE_V1 } from "@happier-dev/protocol/auth/accountPasswordCredential";
import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { ZodTypeProvider } from "fastify-type-provider-zod";
import { io as ioClient } from "socket.io-client";
import { AccountSessionsSignOutEverywhereServerOutputV1Schema } from "@happier-dev/protocol/auth/accountSessions";
import { ACCOUNT_ERASURE_HTTP_PATH_V1 } from "@happier-dev/protocol/auth/accountErasure";
import { ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1 } from "@happier-dev/protocol/auth/accountApiTokens";
import { ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1, ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1, ACCOUNT_SIGN_INS_REVOKE_LEGACY_HTTP_PATH_V1 } from "@happier-dev/protocol/auth/accountSignIns";
import { ACCOUNT_EMAIL_CHANGE_REQUEST_PATH_V1, ACCOUNT_PASSWORD_CHANGE_PATH_V1 } from "@happier-dev/protocol/auth/accountSecurity";
import { encodeBase64 } from "@happier-dev/protocol";
import { signMachineInstallationProof } from "@happier-dev/protocol/machines/identity/installationIdentity";
import { buildMachineScopedSocketAuth } from "@happier-dev/protocol/machines/ownership/daemonOwnership";
import tweetnacl from "tweetnacl";

import { auth } from "@/app/auth/auth";
import { startSocket } from "@/app/api/socket";
import type { Fastify as AppFastify } from "@/app/api/types";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { db } from "@/storage/db";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";

import { authRoutes } from "./authRoutes";
import { preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";

const SIGN_OUT_EVERYWHERE_PATH = "/v1/auth/sessions/sign-out-everywhere";

function createTestApp() {
    const app = Fastify({ logger: false });
    enableSchemaValidation(app);
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    enableAuthentication(typed);
    startSocket(typed);
    authRoutes(typed);
    return typed;
}

async function waitForSocketConnection(socket: ReturnType<typeof ioClient>): Promise<void> {
    await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
            socket.off("connect", onConnect);
            socket.off("connect_error", onConnectError);
        };
        const onConnect = () => {
            cleanup();
            resolve();
        };
        const onConnectError = (error: unknown) => {
            cleanup();
            reject(error);
        };
        socket.on("connect", onConnect);
        socket.on("connect_error", onConnectError);
    });
}

async function waitForSocketConnectionRejection(socket: ReturnType<typeof ioClient>): Promise<void> {
    await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
            socket.off("connect", onConnect);
            socket.off("connect_error", onConnectError);
        };
        const onConnect = () => {
            cleanup();
            reject(new Error("Socket connected with an epoch-revoked token"));
        };
        const onConnectError = () => {
            cleanup();
            resolve();
        };
        socket.on("connect", onConnect);
        socket.on("connect_error", onConnectError);
    });
}

async function waitForSocketReady(socket: ReturnType<typeof ioClient>): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await new Promise<void>((resolve, reject) => {
        socket.timeout(5_000).emit("ping", (error: unknown) => {
            if (error) {
                reject(error);
                return;
            }
            resolve();
        });
    });
}

async function waitForSocketDisconnect(socket: ReturnType<typeof ioClient>): Promise<void> {
    await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
            cleanup();
            reject(new Error("Timed out waiting for Socket.IO disconnect"));
        }, 10_000);
        const cleanup = () => {
            clearTimeout(timeout);
            socket.off("disconnect", onDisconnect);
        };
        const onDisconnect = () => {
            cleanup();
            resolve();
        };
        socket.on("disconnect", onDisconnect);
    });
}

describe("authRoutes (sign out everywhere) (integration)", () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: "happier-auth-sign-out-everywhere-",
            initAuth: true,
            env: {
                AUTH_REQUIRED_LOGIN_PROVIDERS: "",
                AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: "0",
            },
        });
    }, 120_000);

    afterEach(async () => {
        harness.resetEnv();
        await db.session.deleteMany();
        await db.machine.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        await harness.close();
    });

    it("bumps the authenticated Account epoch, immediately rejects its warmed signed token, and retains its API tokens", async () => {
        const account = await db.account.create({
            data: { publicKey: "sign-out-everywhere-owner" },
            select: { id: true },
        });
        const token = await auth.createToken(account.id, undefined, { signIn: "new", kind: "account", authority: "present_user" });
        const pat = await auth.createApiToken({
            accountId: account.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Retained by sign out everywhere"),
        });
        const app = createTestApp();
        await app.ready();

        try {
            const warmed = await app.inject({
                method: "GET",
                url: "/v1/auth/ping",
                headers: { authorization: `Bearer ${token}` },
            });
            expect(warmed.statusCode).toBe(200);

            const response = await app.inject({
                method: "POST",
                url: SIGN_OUT_EVERYWHERE_PATH,
                headers: { authorization: `Bearer ${token}` },
                payload: {},
            });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toEqual({ status: "signed_out" });

            await expect(db.account.findUniqueOrThrow({
                where: { id: account.id },
                select: { tokenEpoch: true },
            })).resolves.toEqual({ tokenEpoch: 1 });

            const rejected = await app.inject({
                method: "GET",
                url: "/v1/auth/ping",
                headers: { authorization: `Bearer ${token}` },
            });
            expect(rejected.statusCode).toBe(401);

            await expect(auth.verifyToken(pat.token)).resolves.toMatchObject({
                userId: account.id,
                authTokenKind: "api_token",
                authority: "account_automation",
            });
        } finally {
            await app.close();
        }
    });

    it("refuses a PAT, unbound terminal, or caller-supplied Account id for sign out everywhere", async () => {
        const account = await db.account.create({
            data: { publicKey: "sign-out-everywhere-present-user" },
            select: { id: true },
        });
        const [signedToken, pat, unboundTerminal] = await Promise.all([
            auth.createToken(account.id, undefined, { signIn: "new", kind: "account", authority: "present_user" }),
            auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, "Automation cannot sign out") }),
            auth.createToken(account.id, undefined, { signIn: "new", kind: "terminal", authority: "account_automation" }),
        ]);
        const app = createTestApp();
        await app.ready();

        try {
            const [automationResponse, terminalResponse, retargetResponse] = await Promise.all([
                app.inject({
                    method: "POST",
                    url: SIGN_OUT_EVERYWHERE_PATH,
                    headers: { authorization: `Bearer ${pat.token}` },
                    payload: { revokeApiTokens: true },
                }),
                app.inject({
                    method: "POST",
                    url: SIGN_OUT_EVERYWHERE_PATH,
                    headers: { authorization: `Bearer ${unboundTerminal}` },
                    payload: { revokeApiTokens: true },
                }),
                app.inject({
                    method: "POST",
                    url: SIGN_OUT_EVERYWHERE_PATH,
                    headers: { authorization: `Bearer ${signedToken}` },
                    payload: { accountId: "other-account" },
                }),
            ]);

            expect(automationResponse.statusCode).toBe(403);
            expect(automationResponse.json()).toEqual({ error: "present_user_required" });
            expect(terminalResponse.statusCode).toBe(403);
            expect(terminalResponse.json()).toEqual({ error: "present_user_required" });
            expect(retargetResponse.statusCode).toBe(400);
            expect(retargetResponse.json()).toEqual({ error: "invalid_request" });
            await expect(db.account.findUniqueOrThrow({
                where: { id: account.id },
                select: { tokenEpoch: true },
            })).resolves.toEqual({ tokenEpoch: 0 });
        } finally {
            await app.close();
        }
    });

    it("lets a Machine sign out itself while preserving the Account and its other sign-ins", async () => {
        const account = await db.account.create({ data: { publicKey: "machine-account-security", encryptionMode: "plain" } });
        const ownerToken = await auth.createToken(account.id, undefined, { signIn: "new", kind: "account", authority: "present_user" });
        const machineToken = await auth.createToken(account.id, undefined, { signIn: "new", kind: "terminal", authority: "account_automation" });
        const ownerSignIn = (await auth.verifyToken(ownerToken))?.signIn;
        const machineSignIn = (await auth.verifyToken(machineToken))?.signIn;
        if (!ownerSignIn || !machineSignIn) throw new Error("Expected recorded sign-ins for both credentials");
        await db.machine.create({ data: {
            id: "account-security-machine",
            accountId: account.id,
            signInId: machineSignIn.id,
            metadata: "{}",
        } });
        const app = createTestApp();
        await app.ready();
        const post = (url: string, payload: object) => app.inject({
            method: "POST", url, payload, headers: { authorization: `Bearer ${machineToken}` },
        });
        try {
            const label = await preparePlainAccountApiTokenLabel(account.id, "Account Security policy");
            const tokenId = crypto.randomUUID();
            const interactive = await app.inject({
                method: "POST",
                url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
                headers: { authorization: `Bearer ${ownerToken}` },
                payload: { tokenId, label },
            });
            expect(interactive.statusCode).toBe(200);
            const machinePing = await app.inject({
                method: "GET", url: "/v1/auth/ping", headers: { authorization: `Bearer ${machineToken}` },
            });
            expect(machinePing.statusCode).toBe(200);
            const responses = await Promise.all([
                post(ACCOUNT_PASSWORD_CHANGE_PATH_V1, {
                    v: 1, kind: "plain", expectedCredentialRevision: 1,
                    currentAuthKey: Buffer.alloc(32, 1).toString("base64url"),
                    newPasswordKey: { authKey: Buffer.alloc(32, 2).toString("base64url"),
                        kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: Buffer.alloc(16, 3).toString("base64url") } },
                }),
                post(ACCOUNT_EMAIL_CHANGE_REQUEST_PATH_V1, { v: 1, email: "machine@example.test" }),
                post(ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1, { signInId: ownerSignIn.id }),
                post(ACCOUNT_SIGN_INS_REVOKE_LEGACY_HTTP_PATH_V1, {}),
                post(ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, { tokenId, label }),
                post(ACCOUNT_ERASURE_HTTP_PATH_V1, {}),
            ]);
            expect(responses.map((response) => response.statusCode)).toEqual(responses.map(() => 403));
            expect(responses.map((response) => response.json())).toEqual(
                Array.from({ length: responses.length }, () => ({ error: "present_user_required" })),
            );
            // Its own CLI may create a token, because the Machine has full access to the Account.
            expect((await post(ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, { tokenId: crypto.randomUUID(), label })).statusCode).toBe(200);
            const everywhere = await post(SIGN_OUT_EVERYWHERE_PATH, { revokeApiTokens: true });
            expect(everywhere.statusCode).toBe(403);
            expect(everywhere.json()).toEqual({ error: "present_user_required" });

            const logout = await post(ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1, {});
            expect(logout.statusCode).toBe(200);
            await expect(auth.verifyToken(machineToken)).resolves.toBeNull();
            await expect(auth.verifyToken(ownerToken)).resolves.toMatchObject({ userId: account.id });
        } finally {
            await app.close();
        }
    });

    it.each([false, true])("disconnects signed sockets and revokes API-token access only when requested (%s)", async (revokeApiTokens) => {
        const account = await db.account.create({
            data: { publicKey: "sign-out-everywhere-socket-owner" },
            select: { id: true },
        });
        const machineToken = await auth.createToken(account.id, undefined, { signIn: "new", kind: "terminal", authority: "account_automation" });
        const machineSignInId = (await auth.verifyToken(machineToken))?.signIn?.id;
        if (!machineSignInId) throw new Error("Missing fixture Machine sign-in");
        const installationId = crypto.randomUUID();
        const installationKeys = tweetnacl.sign.keyPair();
        const machine = await db.machine.create({
            data: {
                id: "sign-out-everywhere-machine",
                accountId: account.id,
                signInId: machineSignInId,
                installationId,
                installationPublicKey: new Uint8Array(installationKeys.publicKey),
                metadata: "metadata",
                metadataVersion: 1,
                daemonState: null,
                daemonStateVersion: 0,
                active: false,
            },
            select: { id: true },
        });
        const token = await auth.createToken(account.id, undefined, { signIn: "new", kind: "account", authority: "present_user" });
        const session = await db.session.create({
            data: { accountId: account.id, tag: crypto.randomUUID(), metadata: "{}", encryptionMode: "plain" },
        });
        const pat = await auth.createApiToken({
            accountId: account.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Automation socket"),
            expiresAt: new Date(Date.now() + 60_000),
            grant: {
                v: 1, actions: { families: ["session_transcripts"], ids: [] },
                targets: { sessions: [session.id], machines: [] }, approve: false,
                origins: [], models: null, permissionModes: null, create: null,
            },
        });
        const app = createTestApp();
        await app.listen({ port: 0, host: "127.0.0.1" });
        const address = app.server.address();
        const port = typeof address === "object" && address ? address.port : null;
        if (!port) {
            await app.close();
            throw new Error("Failed to bind socket server");
        }

        const userSocket = ioClient(`http://127.0.0.1:${port}`, {
            path: "/v1/updates",
            transports: ["websocket"],
            reconnection: false,
            autoConnect: false,
            auth: { token },
        });
        const machineSocket = ioClient(`http://127.0.0.1:${port}`, {
            path: "/v1/updates",
            transports: ["websocket"],
            reconnection: false,
            autoConnect: false,
            auth: buildMachineScopedSocketAuth({ token: machineToken, machineId: machine.id, installationId,
                installationPublicKey: encodeBase64(installationKeys.publicKey, "base64url"),
                installationProof: signMachineInstallationProof({ privateKey: installationKeys.secretKey,
                    payload: { version: 1, accountId: account.id, machineId: machine.id, installationId } }) }),
        });
        const patSocket = ioClient(`http://127.0.0.1:${port}`, {
            path: "/v1/updates",
            transports: ["websocket"],
            reconnection: false,
            autoConnect: false,
            auth: { token: pat.token, clientType: "session-scoped", sessionId: session.id },
        });

        try {
            const userConnected = waitForSocketConnection(userSocket);
            const machineConnected = waitForSocketConnection(machineSocket);
            const patConnected = waitForSocketConnection(patSocket);
            userSocket.connect();
            machineSocket.connect();
            patSocket.connect();
            await Promise.all([userConnected, machineConnected, patConnected]);
            await Promise.all([waitForSocketReady(userSocket), waitForSocketReady(machineSocket), waitForSocketReady(patSocket)]);

            const userDisconnected = waitForSocketDisconnect(userSocket);
            const machineDisconnected = waitForSocketDisconnect(machineSocket);
            const patDisconnected = waitForSocketDisconnect(patSocket);
            const response = await app.inject({
                method: "POST",
                url: SIGN_OUT_EVERYWHERE_PATH,
                headers: { authorization: `Bearer ${token}` },
                payload: { revokeApiTokens },
            });

            expect(response.statusCode).toBe(200);
            expect(AccountSessionsSignOutEverywhereServerOutputV1Schema.parse(response.json())).toEqual({ status: "signed_out" });
            await Promise.all([userDisconnected, machineDisconnected, patDisconnected]);
            expect(userSocket.connected).toBe(false);
            expect(machineSocket.connected).toBe(false);
            if (revokeApiTokens) {
                await expect(auth.verifyToken(pat.token)).resolves.toBeNull();
                const patRejected = waitForSocketConnectionRejection(patSocket);
                patSocket.connect();
                await patRejected;
            } else {
                await expect(auth.verifyToken(pat.token)).resolves.toMatchObject({ userId: account.id, authTokenKind: "api_token" });
                const patReconnected = waitForSocketConnection(patSocket);
                patSocket.connect();
                await patReconnected;
                await waitForSocketReady(patSocket);
            }

            const oldTokenReconnect = ioClient(`http://127.0.0.1:${port}`, {
                path: "/v1/updates",
                transports: ["websocket"],
                reconnection: false,
                autoConnect: false,
                auth: { token },
            });
            try {
                const rejected = waitForSocketConnectionRejection(oldTokenReconnect);
                oldTokenReconnect.connect();
                await rejected;
            } finally {
                oldTokenReconnect.close();
            }

            await expect(db.account.findUniqueOrThrow({
                where: { id: account.id },
                select: { tokenEpoch: true },
            })).resolves.toEqual({ tokenEpoch: 1 });
        } finally {
            userSocket.close();
            machineSocket.close();
            patSocket.close();
            await app.close();
        }
    }, 30_000);
});
