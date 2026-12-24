import { randomUUID } from "node:crypto";
import { io as ioClient } from "socket.io-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
    ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1,
    ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1,
    ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1,
} from "@happier-dev/protocol/auth/accountSignIns";
import { ACCOUNT_API_TOKENS_REVOKE_ALL_HTTP_PATH_V1, ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1 } from "@happier-dev/protocol/auth/accountApiTokens";
import {
    buildAccountStoredContentCompatibilitySocketAuthV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
    QualifiedConnectedAccountGroupRefSchema,
    QualifiedConnectedAccountRefSchema,
    encodeQualifiedConnectedAccountV4StructuredQueryValue,
    type QualifiedConnectedAccountGroupV4,
} from "@happier-dev/protocol";
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1, AccountNoticeArtifactBodyV1Schema, AccountNoticeArtifactHeaderV1Schema } from "@happier-dev/protocol/activity/usageNoticeArtifactV1";

import { auth } from "@/app/auth/auth";
import { startSocket } from "@/app/api/socket";
import { isPresentUserLiveApprovalOriginCaller } from "@/app/api/socket/rpc/liveApprovalOrigin";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { eventRouter } from "@/app/events/eventRouter";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { registerEphemeralRunnerRoutes } from "@/app/ephemeralRunner/routes";
import { registerPluginPermissionGrantRoutes } from "@/app/plugins/permissions/routes";
import { artifactsRoutes } from "../artifacts/artifactsRoutes";
import { connectConnectExternalRoutes } from "../connect/connectRoutes.connectExternal";
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from "../connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4";
import { machinesRoutes } from "../machines/machinesRoutes";
import { pushRoutes } from "../push/pushRoutes";
import { authRoutes } from "./authRoutes";

describe("a sign-in made for another person's computer", () => {
    let harness: LightSqliteHarness;
    let app: ReturnType<typeof createAuthenticatedTestApp>;
    let closeSockets: Awaited<ReturnType<typeof startSocket>>;
    let origin: string;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-other-computer-routes-", initAuth: true, initEncrypt: true });
        app = createAuthenticatedTestApp({ authentication: "real" });
        authRoutes(app); machinesRoutes(app); connectConnectExternalRoutes(app); registerPluginPermissionGrantRoutes(app);
        artifactsRoutes(app); pushRoutes(app);
        registerEphemeralRunnerRoutes(app, { ...process.env, HAPPIER_FEATURE_SESSIONS_EPHEMERAL_RUNNER__ENABLED: "1" });
        registerQualifiedConnectedAccountCredentialRoutesV4(app);
        closeSockets = startSocket(app);
        origin = await app.listen({ host: "127.0.0.1", port: 0 });
    }, 120_000);
    afterAll(async () => { await closeSockets?.(); await app?.close(); await harness?.close(); });

    const createPerson = async () => {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: "plain" } });
        return { accountId, app: await auth.createToken(accountId, undefined, { signIn: "new", kind: "account", authority: "present_user" }) };
    };
    const call = async (token: string, method: "GET" | "POST" | "DELETE", url: string, payload?: object) => {
        const response = await app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
        return { status: response.statusCode, body: response.json() };
    };
    const make = async (token: string, machineId: string) => {
        const { status, body } = await call(token, "POST", ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1, { machineId });
        expect(status).toBe(200);
        return body.token as string;
    };

    it("is listed once per computer and ended from the person's own sign-ins", async () => {
        const person = await createPerson();
        const [first, again, elsewhere] = [await make(person.app, "studio"), await make(person.app, "studio"), await make(person.app, "office")];
        const id = async (token: string) => (await auth.verifyToken(token))?.signIn?.id;
        expect(await id(again)).toBe(await id(first));
        const listed = (await call(person.app, "POST", ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, {})).body.signIns
            .filter((row: { current: boolean }) => !row.current);
        expect(listed).toHaveLength(2);
        expect(listed).toEqual(expect.arrayContaining(["studio", "office"].map(machineId =>
            expect.objectContaining({ kind: "terminal", method: "other_computer", machineId, current: false }))));

        await call(person.app, "POST", ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1, { signInId: await id(first) });
        expect((await call(first, "POST", ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, {})).status).toBe(401);
        expect((await call(elsewhere, "POST", ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, {})).status).toBe(200);
        expect((await call(person.app, "POST", "/v1/auth/sessions/sign-out-everywhere", {})).status).toBe(200);
        expect((await call(elsewhere, "POST", ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, {})).status).toBe(401);
    });

    it("reads the guest's own Connected Account and switches its pool using the computer sign-in", async () => {
        const [guest, owner] = await Promise.all([createPerson(), createPerson()]);
        const computerSignIn = await make(guest.app, "studio");
        const service = { pluginId: "example.connected-accounts", localId: "novel-service" };
        const poolRef = { service, groupId: "primary" };
        const primary = { service, accountId: "main" };
        const backup = { service, accountId: "backup" };
        const installPool = async (token: string, label: string) => {
            const save = async (ref: typeof primary) => {
                const result = await call(token, "POST", "/v4/connect/qualified/credential", {
                    ref, authenticationModeId: "api-key", expectedCredentialRevision: null,
                    content: { t: "plain", v: { token: `${label}-${ref.accountId}` } }, metadata: {},
                });
                expect(result.status, JSON.stringify(result.body)).toBe(200);
                return result.body;
            };
            const receipt = await save(primary);
            await save(backup);
            const created = await call(token, "POST", "/v4/connect/qualified/groups", { service, group: { groupId: poolRef.groupId } });
            expect(created.status, JSON.stringify(created.body)).toBe(200);
            let group: QualifiedConnectedAccountGroupV4 = created.body.group;
            for (const ref of [primary, backup]) {
                const added = await call(token, "POST", "/v4/connect/qualified/group/members", {
                    group: poolRef, connectedAccountId: ref.accountId, expectedGeneration: group.generation,
                    expectedIncarnation: group.incarnation, expectedRuntimeStateRevision: group.runtimeStateRevision,
                });
                expect(added.status, JSON.stringify(added.body)).toBe(200);
                group = added.body.group;
            }
            const selected = await call(token, "POST", "/v4/connect/qualified/group/active-account", {
                group: poolRef, connectedAccountId: primary.accountId, expectedGeneration: group.generation,
                expectedIncarnation: group.incarnation, expectedRuntimeStateRevision: group.runtimeStateRevision,
            });
            expect(selected.status, JSON.stringify(selected.body)).toBe(200);
            expect(selected.body.group.activeConnectedAccountId).toBe(primary.accountId);
            return { receipt, group: selected.body.group as QualifiedConnectedAccountGroupV4 };
        };
        const guestPool = await installPool(guest.app, "guest");
        await installPool(owner.app, "owner");

        const credentialQuery = encodeURIComponent(encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountRefSchema, primary));
        expect(await call(computerSignIn, "GET", `/v4/connect/qualified/credential?ref=${credentialQuery}`)).toMatchObject({
            status: 200, body: { ref: primary, content: { t: "plain", v: { token: "guest-main" } } },
        });
        expect(await call(computerSignIn, "POST", "/v4/connect/qualified/group/active-account", {
            group: poolRef, connectedAccountId: backup.accountId,
            expectedGeneration: guestPool.group.generation, expectedIncarnation: guestPool.group.incarnation,
            expectedRuntimeStateRevision: guestPool.group.runtimeStateRevision,
            expectedSource: { connectedAccountId: primary.accountId, credentialRevision: guestPool.receipt.credentialRevision,
                configurationRevision: guestPool.receipt.configurationRevision },
            overrideRuntimeCooldown: true, switchReason: "usage_limit",
        })).toMatchObject({ status: 200, body: { group: {
            activeConnectedAccountId: backup.accountId, state: { lastSwitchReason: "usage_limit" },
        } } });

        const poolQuery = encodeURIComponent(encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountGroupRefSchema, poolRef));
        expect(await call(guest.app, "GET", `/v4/connect/qualified/group?group=${poolQuery}`)).toMatchObject({
            status: 200, body: { group: { activeConnectedAccountId: backup.accountId } },
        });
        expect(await call(owner.app, "GET", `/v4/connect/qualified/group?group=${poolQuery}`)).toMatchObject({
            status: 200, body: { group: { activeConnectedAccountId: primary.accountId } },
        });
    });

    it("opens no other way into the Account and ends none", async () => {
        const person = await createPerson();
        const made = await make(person.app, "studio");
        const bytes32 = Buffer.alloc(32, 1).toString("base64url");
        const terminal = await auth.createToken(person.accountId, undefined, { signIn: "new", kind: "terminal", authority: "account_automation" });
        for (const [url, method, payload] of [
            [ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1, "POST", { machineId: "third" }],
            ["/v1/connect/external/github/params", "GET", undefined],
            ["/v1/machines", "POST", { id: randomUUID(), metadata: "{}" }],
            ["/v1/connect/external/github", "DELETE", undefined],
            [ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1, "POST", { tokenId: randomUUID() }],
            [ACCOUNT_API_TOKENS_REVOKE_ALL_HTTP_PATH_V1, "POST", {}],
            ["/v1/plugins/permissions/grants/grant", "POST", {}],
            ["/v1/plugins/permissions/grants/dismissRequest", "POST", {}],
            ["/v1/ephemeral-runners/activations", "POST", { v: 1, activationId: randomUUID(), draftId: randomUUID(),
                homeServerIdentityId: "srv_other_computer", activationSigningPublicKey: bytes32, authoringCommitment: bytes32,
                activationExpiresAt: null, workspace: { kind: "choose_on_endpoint" },
                artifact: { product: "happier-runner", version: "0.3.0", target: "linux-x64", sha256: "a".repeat(64) },
                endpointFactsRecipient: { mode: "plain", creatorAccountId: person.accountId } }],
        ] as const) {
            expect.soft({ url, ...await call(made, method, url, payload) })
                .toEqual({ url, status: 403, body: { error: "present_user_required" } });
            // The person's own computer keeps what it has.
            expect.soft((await call(terminal, method, url, payload)).body, url).not.toEqual({ error: "present_user_required" });
        }
        expect(await db.machine.count({ where: { accountId: person.accountId, signInId: (await auth.verifyToken(made))?.signIn?.id } })).toBe(0);
    });

    it("writes the person's Inbox entry and finds the devices of their App", async () => {
        const [person, owner] = [await createPerson(), await createPerson()];
        const made = await make(person.app, "studio");
        for (const [{ app: token }, device] of [[person, "ExponentPushToken[guest]"], [owner, "ExponentPushToken[owner]"]] as const) {
            expect((await call(token, "POST", "/v1/push-tokens", { token: device })).status).toBe(200);
        }
        const body = AccountNoticeArtifactBodyV1Schema.parse({ v: 1, type: "blocked", resolved: false,
            source: { kind: "plugin", pluginId: "example.notices", itemId: "crawl" } });
        const header = AccountNoticeArtifactHeaderV1Schema.parse({ ...body, kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1, title: "Regression", status: "open" });
        const id = randomUUID();
        expect((await call(made, "POST", "/v1/artifacts", { id, header: encodePlainArtifactStoredContent(header),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(body) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER })).status).toBe(200);
        expect(await call(person.app, "GET", `/v1/artifacts/${id}`)).toMatchObject({ status: 200, body: { access: "owner", header: encodePlainArtifactStoredContent(header) } });
        expect((await call(owner.app, "GET", `/v1/artifacts/${id}`)).status).toBe(404);
        expect((await call(made, "GET", "/v1/push-tokens")).body.tokens.map((row: { token: string }) => row.token)).toEqual(["ExponentPushToken[guest]"]);
    });

    it("is refused when its signed mark is incomplete or on another kind of sign-in", async () => {
        const { accountId } = await createPerson();
        const sign = (kind: "account" | "terminal", otherComputer: object) => auth.createToken(accountId, { otherComputer }, {
            signIn: "new", kind, authority: kind === "account" ? "present_user" : "account_automation" });
        expect(await auth.verifyToken(await sign("terminal", { v: 1, machineId: "studio" }))).toMatchObject({ authority: "account_automation" });
        expect(await auth.verifyToken(await sign("terminal", { v: 1 }))).toBeNull();
        expect(await auth.verifyToken(await sign("account", { v: 1, machineId: "studio" }))).toBeNull();
    });

    it("connects a socket with the same authority as its requests", async () => {
        const person = await createPerson();
        const made = await make(person.app, "studio");
        const connect = async (token: string) => {
            const socket = ioClient(origin, { path: "/v1/updates", transports: ["websocket"], reconnection: false, forceNew: true, auth: {
                token, clientType: "user-scoped",
                ...buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) } });
            await new Promise<void>((resolve, reject) => { socket.once("connect", resolve); socket.once("connect_error", reject); });
            await socket.timeout(10_000).emitWithAck("ping");
            const connection = [...eventRouter.getConnections(person.accountId) ?? []].find(candidate => candidate.socket.id === socket.id);
            if (!connection) throw new Error("Expected the connected socket");
            return { socket, presentUser: isPresentUserLiveApprovalOriginCaller(connection.socket) };
        };
        const [own, other] = [await connect(person.app), await connect(made)];
        try {
            expect([own.presentUser, other.presentUser]).toEqual([true, false]);
            const ended = new Promise(resolve => other.socket.once("disconnect", resolve));
            await call(person.app, "POST", ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1, { signInId: (await auth.verifyToken(made))?.signIn?.id });
            await ended;
            expect(own.socket.connected).toBe(true);
        } finally { own.socket.disconnect(); other.socket.disconnect(); }
    });
});
