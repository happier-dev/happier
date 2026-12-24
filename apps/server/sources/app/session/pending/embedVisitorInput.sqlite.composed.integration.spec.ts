import Fastify from "fastify";
import { decodeBase64 } from "privacy-kit";
import type { Socket } from "socket.io";
import tweetnacl from "tweetnacl";
import { computeExternalActionRequestEnvelopeDigestV1, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER, SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1,
    SessionPendingEnqueueByMachineRequestV1Schema, signExternalActionMachineRpcRequestV1 } from "@happier-dev/protocol";
import { randomUUID } from "node:crypto";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deriveSessionInputActionRequestAttributionV1, readAccountChangeRefusalV1, readCommitNameRefusalV1, readHostingAccountRefusalV1,
    type ActionRequestAttributionV1 } from "@happier-dev/protocol/actions/actionRequestAttributionV1";
import { ACCOUNT_API_TOKEN_CHILDREN_CREATE_HTTP_PATH_V1, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1 } from "@happier-dev/protocol/auth/accountApiTokens";
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema, isPermissionModeGrantedV1, type ApiTokenGrantV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import { deriveSessionCreationTagV1 } from "@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1";
import { buildSessionSpawnInitialInputLocalIdV1 } from "@happier-dev/protocol/sessions/messages/spawnedFirstTurn";
import { readSessionInputAuthority } from "@happier-dev/protocol/sessions/messages/sessionInputAdmission";

import { registerAccountApiTokenManagementRoutes } from "@/app/api/routes/auth/registerAccountApiTokenManagementRoutes";
import { sessionPendingRoutes } from "@/app/api/routes/session/pendingRoutes";
import { sessionRoutes } from "@/app/api/routes/session/sessionRoutes";
import { machineUpdateHandler } from "@/app/api/socket/machineUpdateHandler";
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from "@/app/api/socket/machineSocketInstallationProof";
import { createAuthenticatedFakeSocket, createSocketRoomDiscoveryHarness, getSocketHandler } from "@/app/api/testkit/socketHarness";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { auth } from "@/app/auth/auth";
import { projectSessionInputAdmissionReceipt } from "@/app/session/messages/sessionInputAdmission";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { plainPrivateLabel, preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";
import { createPermissionModeQueueState } from "../../../../../cli/src/agent/runtime/createPermissionModeQueueState";
import { runWithServerHttpBaseUrl } from "../../../../../cli/src/api/client/serverHttpBaseUrl";
import type { UserMessage } from "../../../../../cli/src/api/types";
import { readLastStoredTypedSender } from "../../../../../cli/src/session/services/transcript/typedSender";
import { createMutableApiSessionClientFixture } from "../../../../../cli/src/testkit/backends/sessionFixtures";
import { createTestMetadata } from "../../../../../cli/src/testkit/backends/sessionMetadata";
import { installAxiosFastifyAdapter } from "../../../../../cli/src/testkit/http/axiosAdapter";

const ORIGIN = "https://embed-visitor-input.test";
const app = () => {
    const created = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
    created.setValidatorCompiler(validatorCompiler);
    created.setSerializerCompiler(serializerCompiler);
    enableAuthentication(created);
    registerAccountApiTokenManagementRoutes(created);
    sessionPendingRoutes(created);
    sessionRoutes(created);
    return created;
};

describe("whose request a message is, by the sign-in it came with", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-embed-visitor-", initAuth: true, initEncrypt: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: "", HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional" } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    async function open() {
        const serverId = await getOrCreateServerIdentityId();
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: deriveSessionCreationTagV1({ callerCreationNamespace: "test", creationKey: randomUUID() }), metadata: "{}", encryptionMode: "plain", currentStorageState: "hosted" } });
        const home = app();
        const person = await auth.createToken(owner.id, undefined, { signIn: { replaces: { tokenEpoch: 0 } }, kind: "account", authority: "present_user" });
        const token = async (grant: Partial<ApiTokenGrantV1>, embed = false) => await auth.createApiToken({ accountId: owner.id, tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(owner.id, "Key"), grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, ...grant }),
            ...(embed ? { embedConfig: { v: 1 as const, ui: { attachments: true }, newChat: null, organization: { folderId: null, tagIds: [] }, style: null } } : {}) });
        const sends = { actions: { families: [], ids: ["session.message.send", "session.transcript.get"] }, targets: { sessions: [session.id], machines: [] } };
        /** What the page hands to its visitor: the Home mints it from the Embed's own key. */
        const visitor = async (grant: Partial<ApiTokenGrantV1> = {}) => {
            const parent = await token({ ...sends, ...grant }, true);
            const child = await home.inject({ method: "POST", url: ACCOUNT_API_TOKEN_CHILDREN_CREATE_HTTP_PATH_V1,
                headers: { authorization: `Bearer ${parent.token}` }, payload: { tokenId: randomUUID(), label: plainPrivateLabel("Visitor"),
                    expiresAt: new Date(Date.now() + 600_000).toISOString(), grant: parent.grant } });
            expect(child.statusCode, child.body).toBe(200);
            return child.json().token as string;
        };
        /** Sends through the Home and gives the message as the Session's own process gets it. */
        const send = async (credential: string, meta: Record<string, unknown> = {}): Promise<UserMessage> => {
            const localId = randomUUID();
            const response = await home.inject({ method: "POST", url: `/v2/sessions/${session.id}/pending`,
                headers: { authorization: `Bearer ${credential}`, "x-happier-account-stored-content-protocol": "2" },
                payload: { localId, messageRole: "user", content: { t: "plain", v: { role: "user", content: { type: "text", text: localId }, meta } } } });
            expect(response.statusCode, response.body).toBe(200);
            const row = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId } } });
            const { inputAdmissionReceipt } = projectSessionInputAdmissionReceipt(row.inputAdmissionReceipt, { nativeAdmission: true });
            const persona = { serverId, sessionId: session.id };
            return { role: "user", localId, content: { type: "text", text: localId }, meta, inputAdmissionReceipt,
                callerInputConstraints: inputAdmissionReceipt?.callerInputConstraints,
                actionRequestAttributionV1: deriveSessionInputActionRequestAttributionV1({ requestRef: localId, persona, messageRole: "user",
                    inputAdmissionReceipt, inputAuthority: readSessionInputAuthority(meta, "stored"),
                    origin: { kind: "session", session: persona, messageId: localId } }) } as UserMessage;
        };
        /** The Session's process: its real intake, queue and turn rule. */
        const startProcess = () => {
            let receive: ((message: UserMessage) => unknown) | undefined;
            const client = createMutableApiSessionClientFixture({ sessionId: session.id, metadata: createTestMetadata({}), overrides: {
                onUserMessage: handler => { receive = handler; }, createdHere: false, ownAccountId: owner.id,
                readLastTypedSender: async () => await runWithServerHttpBaseUrl(ORIGIN, () => readLastStoredTypedSender({ mode: "plain", ctx: null,
                    token: person, sessionId: session.id, ownAccountId: owner.id, readServerIdentityId: () => serverId })) } });
            const state = createPermissionModeQueueState({ session: client, agentTargetKey: "agent:happier.agent.codex/codex", initialPermissionMode: "default" });
            return {
                /** Who the turn of this message is for. */
                turnOf: async (message: UserMessage) => {
                    receive!(message);
                    const batch = await state.messageQueue.waitForMessagesAndGetAsString();
                    return await state.turnRequester.resolve(batch!.message);
                },
                /** Who the turn is for that the Agent starts by itself, such as after a schedule or a finished Run. */
                ownTurn: async () => await state.turnRequester.resolve({ text: "", localId: randomUUID(), hostContextOnly: {} as never }),
            };
        };
        const refusals = (turn: ActionRequestAttributionV1 | undefined) => {
            const context = { runtimeAccountId: owner.id, actionCaller: { kind: "session" as const, sessionId: session.id },
                ...(turn ? { actionRequestAttributionV1: turn } : {}) };
            return { account: readAccountChangeRefusalV1(context) !== null, hosting: readHostingAccountRefusalV1(context) !== null,
                commitName: readCommitNameRefusalV1(context) !== null };
        };
        /** The message as the Session's transcript keeps it once a turn took it. */
        const store = async (message: UserMessage, seq: number) => {
            const pending = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId: message.localId! } } });
            await db.sessionMessage.create({ data: { sessionId: session.id, seq, localId: message.localId!, messageRole: "user", content: pending.content as never,
                authorAccountId: pending.authorAccountId, inputAdmissionReceipt: pending.inputAdmissionReceipt as never } });
        };
        return { id: session.id, tag: session.tag, ownerId: owner.id, person, token, sends, visitor, send, startProcess, refusals, store, home };
    }

    const refused = { account: true, hosting: true, commitName: true };
    const open_ = { account: false, hosting: false, commitName: false };

    it("gives a visitor of an Embed no more than a guest, whatever their message says about itself", async () => {
        const session = await open();
        const visitor = await session.visitor();
        const process = session.startProcess();
        for (const meta of [{}, { happierProvenanceV1: { v: 1, kind: "happierApp", actor: { kind: "owner" } } }, { happierProvenanceV1: { v: 1, kind: "cli" } }]) {
            const message = await session.send(visitor, meta);
            expect(session.refusals(await process.turnOf(message)), JSON.stringify(meta)).toEqual(refused);
            expect(session.refusals(await process.ownTurn()), "a turn the Agent starts by itself").toEqual(refused);
        }
        await session.home.close();
    });

    it("keeps those limits after a restart, until the owner types", async () => {
        const session = await open();
        const uninstall = installAxiosFastifyAdapter({ app: session.home as never, origin: ORIGIN });
        try {
            const first = session.startProcess();
            expect(session.refusals(await first.turnOf(await session.send(session.person)))).toEqual(open_);
            const visited = await session.send(await session.visitor());
            await first.turnOf(visited);
            await session.store(visited, 1);
            const restarted = session.startProcess();
            expect(session.refusals(await restarted.ownTurn())).toEqual(refused);
            const typed = await session.send(session.person);
            expect(session.refusals(await restarted.turnOf(typed))).toEqual(open_);
            expect(session.refusals(await restarted.ownTurn())).toEqual(open_);
        } finally { uninstall(); await session.home.close(); }
    });

    it("leaves a visitor the permission modes the Embed's owner allows, and the same limits in each", async () => {
        const session = await open();
        const allows = (message: UserMessage, mode: "bypassPermissions" | "default") => isPermissionModeGrantedV1(
            message.callerInputConstraints ?? { models: null, permissionModes: null }, mode);
        const process = session.startProcess();
        const any = await session.send(await session.visitor(), { permissionMode: "bypassPermissions" });
        expect([allows(any, "default"), allows(any, "bypassPermissions")]).toEqual([true, true]);
        expect(session.refusals(await process.turnOf(any))).toEqual(refused);
        const named = await session.send(await session.visitor({ permissionModes: ["default"] }));
        expect([allows(named, "default"), allows(named, "bypassPermissions")]).toEqual([true, false]);
        expect(session.refusals(await process.turnOf(named))).toEqual(refused);
        await session.home.close();
    });

    it("counts what the owner's computer passes on for a visitor as the visitor's", async () => {
        const session = await open();
        const visitor = await session.visitor();
        const principal = await auth.verifyPat(visitor);
        if (!principal.ok) throw new Error("The visitor's token is not current");
        const keys = tweetnacl.sign.keyPair();
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: session.ownerId, installationId: randomUUID(),
            installationPublicKey: new Uint8Array(keys.publicKey), active: true, metadata: encodePlainMachineStoredContent({ host: "host", platform: "linux",
                happyCliVersion: "test", homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER), operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1 } });
        await db.accessKey.create({ data: { accountId: session.ownerId, machineId: machine.id, sessionId: session.id, data: "opaque" } });
        await db.session.update({ where: { id: session.id }, data: { active: true, createdByApiTokenId: principal.credentialId } });
        const socket = Object.assign(createAuthenticatedFakeSocket({ nsp: { server: createSocketRoomDiscoveryHarness(async () => []) },
            data: { clientType: "machine-scoped", machineId: machine.id, authAuthority: "present_user",
                [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId } }), { handshake: { auth: { token: session.person } } });
        machineUpdateHandler(session.ownerId, socket as unknown as Socket, { operationSocketBatchLimits: { ok: true,
            limits: { maxItems: 200, maxSerializedBytes: 524_288 } }, resolveCurrentSessionMachine: async () => machine.id });
        const target = { kind: "session" as const, sessionId: session.id };
        const pass = async (signed: boolean, localId: string = randomUUID()) => {
            const request = SessionPendingEnqueueByMachineRequestV1Schema.parse({ v: 1, sessionId: session.id, targetMachineId: machine.id, localId,
                content: { t: "plain", v: { role: "user", content: { type: "text", text: "hi" } } }, requestedAction: { v: 1, kind: "enqueue" } });
            const requestId = randomUUID();
            const effect = { target, effectActionId: "session.message.send" as const, installationId: machine.installationId! };
            const authorization = signed ? await auth.mintExternalActionExecutionAuthorization({ accountId: session.ownerId, principalId: principal.principalId,
                credentialId: principal.credentialId, grant: principal.grant, serverIdentityId: await getOrCreateServerIdentityId(), machineId: machine.id,
                actionId: "session.message.send", requestId, target,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input: { message: "hi" } }) }) : null;
            let response: unknown;
            await getSocketHandler(socket, SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1)({ ...request, ...(authorization ? { externalAction: { v: 1, authorization,
                ...effect, machineSignature: signExternalActionMachineRpcRequestV1({ ...effect, authorizationToken: authorization.token, requestId,
                    event: SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1, method: SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1, params: request,
                    privateKey: keys.secretKey }) } } : {}) }, (value: unknown) => { response = value; });
            expect(response).toMatchObject({ result: { status: "accepted", localId } });
            return (await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId } } })).inputAdmissionReceipt;
        };
        // What the computer sends there itself is its own Agent's work, which names whom it is for.
        expect(await pass(false)).not.toHaveProperty("sentByAnotherPerson");
        // The message the visitor began the chat with is theirs, also when it arrives after others.
        expect(await pass(false, buildSessionSpawnInitialInputLocalIdV1({ sessionCreationTag: session.tag })))
            .toMatchObject({ issuer: "authenticatedMachine", sentByAnotherPerson: true });
        expect(await pass(true)).toMatchObject({ issuer: "authenticatedMachine", sentByAnotherPerson: true });
        await session.home.close();
    });

    it("counts a waiting message as the visitor's once the visitor rewrote it", async () => {
        const session = await open();
        const typed = await session.send(session.person);
        const rewritten = await session.home.inject({ method: "PATCH", url: `/v2/sessions/${session.id}/pending/${typed.localId}`,
            headers: { authorization: `Bearer ${await session.visitor()}`, "x-happier-account-stored-content-protocol": "2" },
            payload: { content: { t: "plain", v: { role: "user", content: { type: "text", text: "other words" }, meta: {} } } } });
        expect(rewritten.statusCode, rewritten.body).toBe(200);
        const row = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId: typed.localId! } } });
        expect(typed.inputAdmissionReceipt).not.toHaveProperty("sentByAnotherPerson");
        expect(row.inputAdmissionReceipt).toMatchObject({ sentByAnotherPerson: true });
        await session.home.close();
    });

    it("ends the visitors' credentials when the owner's key stops being an Embed's", async () => {
        const session = await open();
        const visitor = await session.visitor();
        const embed = await db.accountApiToken.findFirstOrThrow({ where: { accountId: session.ownerId, parentTokenId: null } });
        const update = async (embedConfig: unknown) => {
            const response = await session.home.inject({ method: "POST", url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
                headers: { authorization: `Bearer ${session.person}` }, payload: { tokenId: embed.id, embedConfig } });
            expect(response.statusCode, response.body).toBe(200);
        };
        await update({ v: 1, ui: { attachments: false }, newChat: null, organization: { folderId: null, tagIds: [] }, style: null });
        expect(session.refusals(await session.startProcess().turnOf(await session.send(visitor)))).toEqual(refused);
        await update(null);
        const after = await session.home.inject({ method: "POST", url: `/v2/sessions/${session.id}/pending`,
            headers: { authorization: `Bearer ${visitor}`, "x-happier-account-stored-content-protocol": "2" },
            payload: { localId: randomUUID(), messageRole: "user", content: { t: "plain", v: { role: "user", content: { type: "text", text: "hi" }, meta: {} } } } });
        expect(after.statusCode, after.body).toBe(401);
        await session.home.close();
    });

    it("keeps the owner's own API tokens the owner's", async () => {
        const session = await open();
        const process = session.startProcess();
        for (const grant of [{}, session.sends]) {
            const message = await session.send((await session.token(grant)).token);
            expect(session.refusals(await process.turnOf(message))).toEqual(open_);
            expect(message.inputAdmissionReceipt).not.toHaveProperty("verifiedPresentUser");
        }
        await session.home.close();
    });
});
