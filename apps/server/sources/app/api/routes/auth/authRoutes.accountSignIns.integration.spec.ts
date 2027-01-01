import { installationKeyPairFixture } from "../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit";
import { machineRegistrationKeys } from "../../../../testkit/machineRegistrationKeys.testkit";
import { signMachineInstallationProof } from "@happier-dev/protocol/machines/identity/installationProof";
import { createTerminalPairingClaim } from "@/testkit/terminalPairingHome.testkit";
import { createDeferred } from '@/testkit/createDeferred';
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { Expo } from "expo-server-sdk";
import { io as ioClient } from "socket.io-client";
import { Server as SocketServer } from "socket.io";
import { box } from "tweetnacl";
import { decodeBase64, encodeBase64 } from "privacy-kit";

import { startSocket } from "@/app/api/socket";
import { getSignInRevocationSocketRoom } from "@/app/api/socketRooms";
import type { Fastify as AppFastify } from "@/app/api/types";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { auth } from "@/app/auth/auth";
import { artifactsRoutes } from "@/app/api/routes/artifacts/artifactsRoutes";
import { machinesRoutes } from "@/app/api/routes/machines/machinesRoutes";
import { listAccountSignIns } from "@/app/auth/accountSignIns";
import { db } from "@/storage/db";
import { createDbMaintenanceClient, createDefaultPrismaClient, onDbClientQuery } from "@/storage/prismaClientConstruction";
import { observePrismaRequests } from "@/testkit/observeSqliteRequests";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, AccountSignInsListOutputSchema } from "@happier-dev/protocol/auth/accountSignIns";
import {
    buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from "@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1";
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from "@happier-dev/protocol/machines/machineStoredContent";
import { AccountNoticeArtifactHeaderV1Schema, AccountNoticePushDataV1Schema, readAccountNoticeArtifactV1 } from "@happier-dev/protocol/activity/usageNoticeArtifactV1";
import { ArtifactBodyEnvelopeV1StoredSchema } from "@happier-dev/protocol/artifacts/artifactBinaryV1";
import { decodePlainArtifactStoredContent, openEncryptedDataKeyEnvelopeV1, openSessionDataKeyBundleV0 } from "@happier-dev/protocol";
import { sealTerminalProvisioningV3TokenOnlyPayload } from "@happier-dev/protocol/crypto/terminalProvisioningV2";

import { authRoutes } from "./authRoutes";
import { changesRoutes } from "../changes/changesRoutes";
import { ACCOUNT_SIGN_INS_ACCOUNT_CHANGE_ENTITY_ID_V1, ChangesResponseSchema } from "@happier-dev/protocol/changes";

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
let deviceListSelects: number | undefined;

beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({
        tempDirPrefix: "happier-account-sign-ins-",
        initAuth: true,
        initEncrypt: true,
        onPostgresStatement: ({ query }) => {
            if (deviceListSelects !== undefined && /^\s*SELECT\b[\s\S]*\bFROM\s+(?:"public"\.)?"Account(?:SignIn)?"/iu.test(query)) {
                deviceListSelects++;
            }
        },
    });
}, 120_000);

afterAll(async () => {
    await harness?.close();
});

it.each(["plain", "e2ee", "quota"] as const)("publishes the new sign-in push with %s notice storage, without repeating it on re-mint", async storage => {
    const keys = storage === "e2ee" ? box.keyPair() : null;
    const account = await db.account.create({ data: keys ? {
        encryptionMode: "e2ee", ...createSignedAccountContentBinding(keys.publicKey),
    } : { encryptionMode: "plain" } });
    const initial = await auth.createToken(account.id, undefined, {
        kind: "account", authority: "present_user", signIn: { replaces: { tokenEpoch: account.tokenEpoch } },
    });
    const token = `ExponentPushToken[account-sign-in-${storage}]`;
    await db.accountPushToken.create({ data: { accountId: account.id, token, clientServerUrl: "https://home.example" } });
    const send = vi.spyOn(Expo.prototype, "sendPushNotificationsAsync")
        .mockImplementation(async messages => messages.map(() => ({ status: "ok", id: "test-ticket" })));
    const app = Fastify().withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    enableAuthentication(app);
    artifactsRoutes(app);
    const readNotices = async () => {
        const result = await app.inject({ method: "GET", url: "/v1/artifacts", headers: { authorization: `Bearer ${initial}` } });
        expect(result.statusCode, result.body).toBe(200);
        return result.json<{ id: string; header: string; dataEncryptionKey: string }[]>();
    };
    try {
        expect(await readNotices()).toEqual([]);
        if (storage === 'quota') vi.stubEnv("HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES", "1");
        await auth.createToken(account.id, undefined, {
            kind: "account", authority: "present_user", signIn: "new", signInMethod: "email_password",
        });
        const { signIns: rows } = await listAccountSignIns(account.id, undefined);
        const signIn = rows.find(row => row.method === "email_password");
        if (!signIn) throw new Error("Expected the new signed-in device");
        await auth.createToken(account.id, undefined, {
            kind: "account", authority: "present_user", signIn: { existing: signIn.id },
        });
        await expect.poll(() => send.mock.calls.flatMap(([messages]) => messages)).toEqual([
            expect.objectContaining({ to: token }),
        ]);
        const created = await readNotices();
        if (storage === 'quota') {
            expect(created).toEqual([]);
            expect(send.mock.calls[0][0][0].data).toBeUndefined();
        } else {
            expect(created).toHaveLength(1);
            const [artifact] = created;
            const detail = await app.inject({ method: "GET", url: `/v1/artifacts/${artifact.id}`, headers: { authorization: `Bearer ${initial}` } });
            expect(detail.statusCode, detail.body).toBe(200);
            const stored = detail.json<{ header: string; body: string; dataEncryptionKey: string }>();
            let rawHeader: unknown;
            let rawBody: unknown;
            if (keys) {
                const key = openEncryptedDataKeyEnvelopeV1({
                    envelope: decodeBase64(stored.dataEncryptionKey), recipientSecretKeyOrSeed: keys.secretKey,
                });
                if (!key) throw new Error("The notice key must open with the Account content key");
                const header = await openSessionDataKeyBundleV0(decodeBase64(stored.header), key);
                const body = await openSessionDataKeyBundleV0(decodeBase64(stored.body), key);
                if (header.status !== "authenticated" || body.status !== "authenticated") throw new Error("The notice did not authenticate");
                rawHeader = header.value;
                rawBody = body.value;
            } else {
                rawHeader = decodePlainArtifactStoredContent(stored.header);
                rawBody = decodePlainArtifactStoredContent(stored.body);
            }
            const { body } = ArtifactBodyEnvelopeV1StoredSchema.parse(rawBody);
            expect(readAccountNoticeArtifactV1({ header: rawHeader, body })).toMatchObject({ signInId: signIn.id });
            const data = AccountNoticePushDataV1Schema.parse(send.mock.calls[0][0][0].data);
            expect(data).toMatchObject({ accountId: account.id, artifactId: artifact.id });
        }
    } finally {
        vi.unstubAllEnvs();
        send.mockRestore();
        await app.close();
    }
});

it("lists and signs out only the caller's devices, closes their live access, and keeps terminal re-poll credential-free", async () => {
    async function createAccount() {
        return await db.account.create({ data: { publicKey: randomBytes(32).toString("hex"), encryptionMode: "plain" } });
    }
    const own = await createAccount();
    const other = await createAccount();
    const mint = (account: { id: string; tokenEpoch: number }) => auth.createToken(account.id, undefined, {
        kind: "account",
        authority: "present_user",
        signIn: { replaces: { tokenEpoch: account.tokenEpoch } },
    });
    const current = await mint(own);
    const outsider = await mint(other);
    const app = Fastify().withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    enableAuthentication(app);
    startSocket(app);
    authRoutes(app);
    changesRoutes(app);
    artifactsRoutes(app);
    const request = (token: string, action: "list" | "revoke" | "revoke-legacy" | "logout", payload: object) =>
        app.inject({
            method: "POST",
            url: `/v1/account/sign-ins/${action}`,
            headers: { authorization: `Bearer ${token}` },
            payload,
        });
    const readChanges = async (token: string, after = 0) => {
        const response = await app.inject({
            method: "GET",
            url: `/v2/changes?after=${after}`,
            headers: { authorization: `Bearer ${token}` },
        });
        expect(response.statusCode, response.body).toBe(200);
        return ChangesResponseSchema.parse(response.json());
    };
    const ownCursor = (await readChanges(current)).nextCursor;
    const outsiderCursor = (await readChanges(outsider)).nextCursor;
    const target = await mint(own);
    const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    const socket = ioClient(baseUrl, {
        path: "/v1/updates",
        transports: ["websocket"],
        reconnection: false,
        autoConnect: false,
        auth: { token: target, clientType: "user-scoped", clientPurpose: "sync", deviceLabel: "Spare phone" },
    });
    let activityWrites = 0;
    const stopObserving = observePrismaRequests(db, { before: event => {
        if (event.model === "AccountSignIn" && event.action === "updateMany") activityWrites++;
    } });
    const send = vi.spyOn(Expo.prototype, "sendPushNotificationsAsync")
        .mockImplementation(async messages => messages.map(() => ({ status: "ok", id: "test-ticket" })));
    async function connectAndConfirmAdmission() {
        const connected = new Promise<void>((resolve, reject) => {
            socket.once("connect", resolve);
            socket.once("connect_error", reject);
        });
        socket.connect();
        await connected;
        await socket.timeout(5_000).emitWithAck("ping");
    }
    try {
        await connectAndConfirmAdmission();
        const result = await request(current, "list", {});
        expect(result.statusCode, result.body).toBe(200);
        const { signIns } = AccountSignInsListOutputSchema.parse(result.json());
        expect(signIns).toEqual([
            expect.objectContaining({ id: expect.any(String), current: true }),
            expect.objectContaining({ id: expect.any(String), current: false }),
        ]);
        const signInId = signIns[1].id;
        const creation = await readChanges(current, ownCursor);
        expect(creation.changes.filter(change => change.kind === "account" && change.entityId === ACCOUNT_SIGN_INS_ACCOUNT_CHANGE_ENTITY_ID_V1))
            .toHaveLength(1);
        const forbidden = await request(outsider, "revoke", { signInId });
        expect(forbidden.statusCode).toBe(404);
        expect(forbidden.json()).toEqual({ error: "sign_in_not_found" });
        expect((await request(target, "list", {})).statusCode).toBe(200);

        await expect.poll(async () => {
            const response = await request(current, "list", {});
            const { signIns: rows } = AccountSignInsListOutputSchema.parse(response.json());
            return rows.find(row => row.id === signInId);
        }).toMatchObject({ label: "Spare phone", lastSeenAt: expect.any(Number) });

        for (let index = 0; index < 10; index++) expect((await request(target, "list", {})).statusCode).toBe(200);
        for (let index = 0; index < 2; index++) {
            socket.disconnect();
            await connectAndConfirmAdmission();
        }
        expect(activityWrites).toBe(1);

        const disconnected = new Promise<void>(resolve => { socket.once("disconnect", () => resolve()); });
        expect((await request(current, "revoke", { signInId })).statusCode).toBe(200);
        await disconnected;
        expect((await readChanges(current, creation.nextCursor)).changes
            .filter(change => change.kind === "account" && change.entityId === ACCOUNT_SIGN_INS_ACCOUNT_CHANGE_ENTITY_ID_V1)).toHaveLength(1);
        expect((await readChanges(outsider, outsiderCursor)).changes).toEqual([]);
        const refused = new Promise<void>((resolve, reject) => {
            socket.once("connect", () => reject(new Error("The revoked sign-in reconnected")));
            socket.once("connect_error", () => resolve());
        });
        socket.connect();
        await refused;
        expect((await request(target, "list", {})).statusCode).toBe(401);
        expect((await request(current, "list", {})).json().signIns).toEqual([signIns[0]]);
        const phone = "ExponentPushToken[account-terminal-test]";
        await db.accountPushToken.create({ data: { accountId: own.id, token: phone } });
        const { publicKey } = box.keyPair();
        const publicKeyBase64 = encodeBase64(publicKey);
        const { claimSecret, claimSecretHash } = createTerminalPairingClaim();
        const poll = () => app.inject({ method: "POST", url: "/v1/auth/request",
            payload: { publicKey: publicKeyBase64, supportsV2: true, claimSecretHash } });
        const pending = await poll();
        expect(pending.json()).toMatchObject({ state: "requested" });
        const approved = await app.inject({
            method: "POST",
            url: "/v1/auth/response",
            headers: { authorization: `Bearer ${current}` },
            payload: {
                publicKey: publicKeyBase64,
                response: encodeBase64(new Uint8Array(sealTerminalProvisioningV3TokenOnlyPayload({
                    terminalEphemeralPublicKey: publicKey,
                    pairingSecret: new Uint8Array(randomBytes(32)),
                    createdAtMs: Date.now(),
                    expiresAtMs: Date.now() + 60_000,
                    randomBytes: length => new Uint8Array(randomBytes(length)),
                }))),
                responseKind: "tokenOnly",
            },
        });
        expect(approved.statusCode, approved.body).toBe(200);
        const claim = () => app.inject({ method: "POST", url: "/v1/auth/request/claim",
            payload: { publicKey: publicKeyBase64, claimSecret } });
        const claimed = await claim();
        const terminal = claimed.json();
        expect(terminal).toMatchObject({ state: "authorized", token: expect.any(String) });
        const terminalList = await request(terminal.token, "list", {});
        expect(terminalList.statusCode).toBe(200);
        const terminalSignIn = AccountSignInsListOutputSchema.parse(terminalList.json()).signIns[0];
        expect(terminalSignIn).toMatchObject({ kind: "terminal", current: true });
        expect((await request(terminal.token, "logout", {})).statusCode).toBe(200);
        const rePoll = await poll();
        expect(rePoll.statusCode).toBe(200);
        expect(Object.keys(rePoll.json())).toEqual(["state"]);
        expect(rePoll.json<{ state: string }>().state).toBe("authorized");
        const reClaim = await claim();
        expect(reClaim.statusCode).toBe(410);
        expect(reClaim.json()).toEqual({ error: "consumed" });
        expect((await request(terminal.token, "list", {})).statusCode).toBe(401);
        await expect.poll(() => send.mock.calls.flatMap(([messages]) => messages)).toEqual([
            expect.objectContaining({ to: phone }),
        ]);
        const notices = await app.inject({ method: "GET", url: "/v1/artifacts", headers: { authorization: `Bearer ${current}` } });
        expect(notices.statusCode, notices.body).toBe(200);
        const inventory = notices.json<{ id: string; header: string }[]>();
        expect(inventory).toHaveLength(1);
        expect(AccountNoticeArtifactHeaderV1Schema.parse(decodePlainArtifactStoredContent(inventory[0].header)).signInId).toBe(terminalSignIn.id);
        expect(AccountNoticePushDataV1Schema.parse(send.mock.calls[0][0][0].data).artifactId).toBe(inventory[0].id);

        const beforeLegacyRevoke = (await readChanges(current)).nextCursor;
        expect((await request(current, "list", {})).json().legacySignIns).toBe("possible");
        expect((await request(current, "revoke-legacy", {})).json()).toEqual({ status: "signed_out" });
        expect((await request(current, "list", {})).json().legacySignIns).toBe("none");
        const legacyRevoke = await readChanges(current, beforeLegacyRevoke);
        expect(legacyRevoke.changes.filter(change => change.kind === "account"
            && change.entityId === ACCOUNT_SIGN_INS_ACCOUNT_CHANGE_ENTITY_ID_V1)).toHaveLength(1);
        expect((await request(current, "revoke-legacy", {})).json()).toEqual({ status: "signed_out" });
        expect((await readChanges(current, legacyRevoke.nextCursor)).changes.filter(change => change.kind === "account"
            && change.entityId === ACCOUNT_SIGN_INS_ACCOUNT_CHANGE_ENTITY_ID_V1)).toEqual([]);

        expect((await request(current, "logout", {})).statusCode).toBe(200);
        expect((await request(current, "list", {})).statusCode).toBe(401);
        expect((await request(outsider, "list", {})).statusCode).toBe(200);
    } finally {
        send.mockRestore();
        stopObserving();
        socket.disconnect();
        await app.close();
    }
});

it("reports the opt-in access class of the caller's current live Machine sign-in", async () => {
    const account = await db.account.create({ data: { encryptionMode: "plain" } });
    const approver = await auth.createToken(account.id, undefined, {
        kind: "account", authority: "present_user", signIn: "new",
    });
    const app = Fastify().withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    enableAuthentication(app);
    authRoutes(app);
    machinesRoutes(app);

    const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
    const optedIn = `${ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1}?includeCurrentSignInMachineAccess=1`;
    const list = async (token: string, url = optedIn) => {
        const response = await app.inject({ method: "POST", url, headers: bearer(token), payload: {} });
        expect(response.statusCode, response.body).toBe(200);
        return { body: response.body, output: AccountSignInsListOutputSchema.parse(response.json()) };
    };

    try {
        const { publicKey } = box.keyPair();
        const publicKeyBase64 = encodeBase64(publicKey);
        const claimSecret = randomBytes(32);
        const request = await app.inject({
            method: "POST", url: "/v1/auth/request",
            payload: { publicKey: publicKeyBase64, supportsV2: true,
                claimSecretHash: createHash("sha256").update(claimSecret).digest("base64url") },
        });
        expect(request.statusCode, request.body).toBe(200);
        const approved = await app.inject({
            method: "POST", url: "/v1/auth/response", headers: bearer(approver),
            payload: {
                publicKey: publicKeyBase64, responseKind: "tokenOnly",
                response: encodeBase64(new Uint8Array(sealTerminalProvisioningV3TokenOnlyPayload({
                    terminalEphemeralPublicKey: publicKey,
                    pairingSecret: new Uint8Array(randomBytes(32)),
                    createdAtMs: Date.now(),
                    expiresAtMs: Date.now() + 60_000,
                    randomBytes: length => new Uint8Array(randomBytes(length)),
                }))),
            },
        });
        expect(approved.statusCode, approved.body).toBe(200);
        const claimed = await app.inject({
            method: "POST", url: "/v1/auth/request/claim",
            payload: { publicKey: publicKeyBase64, claimSecret: claimSecret.toString("base64url") },
        });
        expect(claimed.statusCode, claimed.body).toBe(200);
        const terminal = claimed.json<{ token: string }>().token;
        expect((await list(terminal)).output).not.toHaveProperty("currentSignInMachineAccess");

        const machineId = randomUUID();
        const installationId = randomUUID();
        const installation = installationKeyPairFixture();
        const registration = await app.inject({
            method: "POST", url: "/v1/machines",
            headers: { ...bearer(terminal),
                ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) },
            payload: {
                id: machineId, metadata: encodePlainMachineStoredContent({ host: "terminal", platform: "linux" }),
                dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, installationId,
                ...machineRegistrationKeys(installation),
                installationProof: signMachineInstallationProof({
                    payload: { version: 1, ...machineRegistrationKeys(installation), machineId, installationId, accountId: account.id },
                    privateKey: installation.secretKey,
                }),
            },
        });
        expect(registration.statusCode, registration.body).toBe(200);

        const ordinary = await list(terminal, ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1);
        expect(ordinary.output.signIns[0]).toMatchObject({ kind: "terminal", current: true, machineId });
        expect(ordinary.output).not.toHaveProperty("currentSignInMachineAccess");
        const ownerView = (await list(approver)).output;
        expect(ownerView.signIns).toContainEqual(expect.objectContaining({ machineId, current: false }));
        expect(ownerView).not.toHaveProperty("currentSignInMachineAccess");

        const full = (await list(terminal)).output;
        expect(full).toHaveProperty("currentSignInMachineAccess", "full");
        expect(ordinary.body).toBe(JSON.stringify({ signIns: full.signIns, legacySignIns: full.legacySignIns }));

        const outsider = await db.account.create({ data: { encryptionMode: "plain" } });
        await db.machine.update({ where: { id: machineId }, data: { accountId: outsider.id } });
        expect((await list(terminal)).output).not.toHaveProperty("currentSignInMachineAccess");

        await db.machine.update({ where: { id: machineId }, data: { accountId: account.id, accessClass: "restricted" } });
        expect((await list(terminal)).output).toHaveProperty("currentSignInMachineAccess", "restricted");

        await db.machine.update({ where: { id: machineId }, data: { replacedByMachineId: randomUUID() } });
        expect((await list(terminal)).output).not.toHaveProperty("currentSignInMachineAccess");
        await db.machine.update({ where: { id: machineId }, data: { replacedByMachineId: null, revokedAt: new Date() } });
        expect((await list(terminal)).output).not.toHaveProperty("currentSignInMachineAccess");
    } finally {
        await app.close();
    }
});

it("does not admit handlers when the sign-in is revoked before its socket joins the eviction room", async () => {
    const account = await db.account.create({ data: { encryptionMode: "plain" } });
    const mint = () => auth.createToken(account.id, undefined, {
        kind: "account", authority: "present_user", signIn: "new",
    });
    const current = await mint();
    const target = await mint();
    const app = Fastify().withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    enableAuthentication(app);
    startSocket(app);
    authRoutes(app);
    const list = await app.inject({
        method: "POST", url: "/v1/account/sign-ins/list",
        headers: { authorization: `Bearer ${target}` }, payload: {},
    });
    expect(list.statusCode, list.body).toBe(200);
    const signIn = AccountSignInsListOutputSchema.parse(list.json()).signIns.find(device => device.current);
    if (!signIn) throw new Error("The target needs an individual sign-in");
    const signInId = signIn.id;
    const io = app.machineDaemonPresence;
    if (!(io instanceof SocketServer)) throw new Error("Expected the live Socket.IO server");
    const adapter = io.sockets.adapter;
    const addAll = adapter.addAll;
    const joining = createDeferred<void>();
    const releaseJoin = createDeferred<void>();
    const room = getSignInRevocationSocketRoom(account.id, signInId);
    adapter.addAll = function (socketId, rooms) {
        if (!rooms.has(room)) return addAll.call(this, socketId, rooms);
        joining.resolve();
        return releaseJoin.promise.then(() => addAll.call(this, socketId, rooms));
    };

    const serverUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    const socket = ioClient(serverUrl, {
        path: "/v1/updates", transports: ["websocket"], autoConnect: false, reconnection: false,
        auth: { token: target, clientType: "user-scoped", clientPurpose: "sync" },
    });
    try {
        const disconnected = new Promise<"disconnected">(resolve => {
            socket.once("disconnect", () => resolve("disconnected"));
        });
        socket.connect();
        await joining.promise;
        expect(adapter.rooms.has(room)).toBe(false);
        const response = await app.inject({
            method: "POST", url: "/v1/account/sign-ins/revoke",
            headers: { authorization: `Bearer ${current}` }, payload: { signInId },
        });
        expect(response.statusCode, response.body).toBe(200);
        const acknowledged = socket.timeout(5_000).emitWithAck("ping").then(
            () => "handler_usable" as const,
            () => disconnected,
        );
        releaseJoin.resolve();
        expect(await Promise.race([disconnected, acknowledged])).toBe("disconnected");
    } finally {
        releaseJoin.resolve();
        adapter.addAll = addAll;
        socket.disconnect();
        await app.close();
        // The isolated database harness also disposes the notices written by these sign-ins.
    }
});

it("reads the device inventory with one statement at 3 and 60 rows", async () => {
    const account = await db.account.create({ data: { encryptionMode: "plain" } });
    try {
        let inserted = 0;
        for (const count of [3, 60]) {
            await db.accountSignIn.createMany({ data: Array.from({ length: count - inserted }, () => ({
                accountId: account.id, kind: "account",
            })) });
            inserted = count;
            const readsInTransaction: boolean[] = [];
            const stopObserving = observePrismaRequests(db, { before: request => {
                const query = request.args && typeof request.args === "object" && "query" in request.args ? request.args.query : undefined;
                const inventoryRead = request.action === "findMany" && (request.model === "AccountSignIn" || request.model === "Machine");
                const inventorySql = request.action === "queryRaw" && typeof query === "string"
                    && /^\s*SELECT\b[\s\S]*\b(?:FROM|JOIN)\s+["`]?(?:AccountSignIn|Machine)\b/i.test(query);
                if (inventoryRead || inventorySql) {
                    readsInTransaction.push(request.transactionId !== undefined);
                }
            } });
            try {
                expect((await listAccountSignIns(account.id, undefined)).signIns).toHaveLength(count);
                expect(readsInTransaction).toEqual([false]);
            } finally {
                stopObserving();
            }
        }
    } finally {
        await db.account.delete({ where: { id: account.id } });
    }
});

it.skipIf(process.env.HAPPIER_DB_PROVIDER !== "postgres" || !process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID)(
    "reads Device Sign-Ins in one PostgreSQL SELECT after credential admission, even with no recorded devices",
    async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const tokenOptions = { kind: "account", authority: "present_user" } as const;
        const legacy = await auth.createToken(account.id, undefined, { ...tokenOptions, signIn: { none: "readiness" } });
        const app = Fastify().withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app);
        authRoutes(app);
        const list = async (token: string) => {
            deviceListSelects = 0;
            try {
                const result = await app.inject({ method: "POST", url: "/v1/account/sign-ins/list",
                    payload: {}, headers: { authorization: `Bearer ${token}` } });
                expect(result.statusCode).toBe(200);
                return { response: AccountSignInsListOutputSchema.parse(result.json()), selects: deviceListSelects };
            } finally {
                deviceListSelects = undefined;
            }
        };
        try {
            const empty = await list(legacy);
            expect(empty.response).toEqual({ signIns: [], legacySignIns: "sign_in_required" });
            const current = await auth.createToken(account.id, undefined, {
                ...tokenOptions, signIn: { replaces: { tokenEpoch: account.tokenEpoch } },
            });
            await db.accountSignIn.createMany({ data: Array.from({ length: 119 }, () => ({ accountId: account.id, kind: "account" })) });
            const populated = await list(current);
            expect(populated.response).toMatchObject({ legacySignIns: "possible", signIns: [
                expect.objectContaining({ current: true }), ...Array.from({ length: 119 }, () => expect.objectContaining({ current: false })),
            ] });
            const revoked = await app.inject({ method: "POST", url: "/v1/account/sign-ins/revoke-legacy",
                payload: {}, headers: { authorization: `Bearer ${current}` } });
            expect(revoked.statusCode).toBe(200);
            const after = await list(current);
            expect(after.response).toEqual({ ...populated.response, legacySignIns: "none" });
            expect([empty.selects, populated.selects, after.selects]).toEqual([2, 2, 2]);
        } finally {
            await app.close();
            await db.account.delete({ where: { id: account.id } });
        }
    },
);

const credentialCostProvider = process.env.HAPPIER_DB_PROVIDER ?? "sqlite";
const credentialCostDatabase = process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID
    && (credentialCostProvider === "postgres" || credentialCostProvider === "mysql") ? credentialCostProvider : "sqlite";

it(
    "joins the signed credential projection in one statement",
    async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const statements: string[] = [];
        const observeSelect = (query: string) => {
            if (/^select /iu.test(query.trimStart())) statements.push(query);
        };
        const client = credentialCostDatabase === "postgres"
            ? createDefaultPrismaClient(undefined, "postgres", { onDriverStatement: ({ query }) => observeSelect(query) }).client
            : await createDbMaintenanceClient(credentialCostDatabase, undefined, { log: [{ emit: "event", level: "query" }] });
        if (credentialCostDatabase !== "postgres") onDbClientQuery(client, ({ query }) => observeSelect(query));
        try {
            for (const kind of ["account", "terminal"] as const) {
                const lastSeenAt = new Date("2025-01-01T12:30:00.000Z");
                const signIn = await db.accountSignIn.create({ data: { kind, accountId: account.id, lastSeenAt } });
                const terminal = kind === "terminal" ? { extras: { session: signIn.id } } : undefined;
                statements.length = 0;
                await expect(auth.isSignedCredentialCurrent(client, {
                    accountId: account.id, tokenEpoch: 0, signInId: signIn.id, terminal,
                })).resolves.toMatchObject({ signIn: { id: signIn.id, lastSeenAt } });
                expect(statements).toHaveLength(1);
                await expect(auth.isSignedCredentialCurrent(client, {
                    accountId: account.id, tokenEpoch: 1, signInId: signIn.id, terminal,
                })).resolves.toBeNull();
                await expect(auth.isSignedCredentialCurrent(client, {
                    accountId: signIn.id, tokenEpoch: 0, signInId: signIn.id, terminal,
                })).resolves.toBeNull();
            }
        } finally {
            await client.$disconnect();
            await db.account.delete({ where: { id: account.id } });
        }
    },
);
