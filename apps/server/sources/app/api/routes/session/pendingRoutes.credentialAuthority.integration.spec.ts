import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol";
import { buildSessionAgentTransitionDividerLocalId } from "@happier-dev/protocol/sessions/agentTransitionDivider";
import { isPermissionModeGrantedV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import { NON_BYPASSING_SESSION_PERMISSION_MODES } from "@happier-dev/protocol/runtime/permissionIntentV1";
import { SESSION_PERMISSION_MODES } from "@happier-dev/protocol/sessions/metadata/sessionPermissionModes";

import { auth } from "@/app/auth/auth";
import { createMaterializedEphemeralRunnerFixture } from "@/app/ephemeralRunner/materializedRunner.testkit";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { db } from "@/storage/db";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { sessionPendingRoutes } from "./pendingRoutes";
import { preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";

function createApp() {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>();
    enableAuthentication(typed);
    sessionPendingRoutes(typed);
    return app;
}

function headers(token: string) {
    return { authorization: `Bearer ${token}`, "x-happier-account-stored-content-protocol": "2" };
}

function content(text: string) {
    return { t: "plain" as const, v: { role: "user", content: { type: "text", text } } };
}

describe("Pending HTTP credential authority (integration)", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-pending-credential-authority-",
            initAuth: true,
            initEncrypt: true,
            env: {
                AUTH_REQUIRED_LOGIN_PROVIDERS: "",
                AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: "0",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            },
        });
    }, 120_000);
    afterAll(async () => { if (harness) await harness.close(); });

    it.each(["plain", "e2ee"] as const)("keeps owner %s enqueue in Pending for a stopped Session on an offline Machine", async (encryptionMode) => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode } });
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: account.id, installationId: randomUUID(), active: false,
            metadata: encryptionMode === "plain" ? encodePlainMachineStoredContent({}) : "{}",
            ...(encryptionMode === "plain" ? { dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64") } : {}),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const sessionId = randomUUID();
        const target = { homeId: await getOrCreateServerIdentityId(), accountId: account.id, sessionId,
            machineId: machine.id, installationId: machine.installationId! };
        await db.session.create({ data: { id: sessionId, accountId: account.id, tag: randomUUID(), metadata: "{}",
            encryptionMode, active: false, runtimeMachineTarget: target } });
        await db.accessKey.create({ data: { accountId: account.id, sessionId, machineId: machine.id, data: "fixture-access" } });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
        const localId = randomUUID();
        const payload = encryptionMode === "plain" ? content("Owner input") : { t: "encrypted", c: "fixture-ciphertext" };
        const app = createApp();
        try {
            const response = await app.inject({ method: "POST", url: `/v2/sessions/${sessionId}/pending`, headers: headers(token),
                payload: { localId, content: payload, requestedAction: { v: 1, kind: "enqueue" } } });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ didWrite: true, pending: { localId } });
            expect(await db.sessionPendingMessage.findMany({ where: { sessionId } })).toMatchObject([
                { localId, content: payload, status: "queued", requestedAction: { v: 1, kind: "enqueue" },
                    inputAdmissionReceipt: { issuer: "authenticatedAccount", admittedTarget: target } },
            ]);
            expect(await db.session.findUniqueOrThrow({ where: { id: sessionId } })).toMatchObject({
                active: false, pendingCount: 1, pendingActivationRequestId: null,
            });
        } finally { await app.close(); }
    });

    it("validates enqueue and withdrawal bodies before Pending admission", async () => {
        const fixture = await createMaterializedEphemeralRunnerFixture();
        const app = createApp();
        const session = `/v2/sessions/${fixture.sessionId}`;
        const executionRun = `${session}/execution-runs/${randomUUID()}`;
        const localId = randomUUID();
        const body = { localId, content: content("Input") };
        const runBody = { ...body, v: 1, targetMachineId: randomUUID() };
        try {
            for (const [url, payload] of [
                [`${session}/pending`, { ...body, requestedAction: { v: 1, kind: "unknown" } }],
                [`${session}/pending`, { ...body, requestEqualityEvidenceV1: { kind: "e2eeTag", tag: "A".repeat(43) } }],
                [`${executionRun}/pending`, { ...runBody, requestedAction: { v: 1, kind: "unknown" } }],
                [`${executionRun}/pending`, { ...runBody, requestEqualityEvidenceV1: { kind: "e2eeTag", tag: "A".repeat(43) } }],
                [`${session}/pending/${localId}/withdraw`, { reason: "unknown" }],
            ] as const) {
                const response = await app.inject({ method: "POST", url, headers: headers(fixture.accountToken), payload });
                expect(response.statusCode, response.body).toBe(400);
                expect(response.json()).toMatchObject({ code: "FST_ERR_VALIDATION" });
            }
            const dividerId = buildSessionAgentTransitionDividerLocalId(localId);
            for (const [url, payload] of [
                [`${session}/pending`, { ...body, localId: dividerId }],
                [`${executionRun}/pending`, { ...runBody, localId: dividerId }],
            ] as const) {
                const response = await app.inject({ method: "POST", url, headers: headers(fixture.accountToken), payload });
                expect(response.statusCode, response.body).toBe(400);
                expect(response.json()).toEqual({ error: "invalid-params" });
            }
            expect(await db.sessionPendingMessage.count({ where: { sessionId: fixture.sessionId } })).toBe(0);
        } finally { await app.close(); }
    });

    it("admits bound Runner mutations as shared-editor input, never owner activation", async () => {
        // The canonical route contract binds the ordinary runtime to its exact
        // Session; the Session owner, not a transport operation allowlist,
        // decides the resulting capability and input relationship.
        const fixture = await createMaterializedEphemeralRunnerFixture({ sessionActive: false });
        const app = createApp();
        const base = `/v2/sessions/${fixture.sessionId}/pending`;
        const localId = randomUUID();
        try {
            const enqueue = await app.inject({ method: "POST", url: base, headers: headers(fixture.token),
                payload: { localId, content: content("Runner input"), requestedAction: { v: 1, kind: "enqueue" } } });
            expect(enqueue.statusCode, enqueue.body).toBe(200);
            expect((await db.sessionPendingMessage.findUniqueOrThrow({
                where: { sessionId_localId: { sessionId: fixture.sessionId, localId } },
            })).inputAdmissionReceipt).toEqual({
                v: 1, issuer: "authenticatedAccount", actorAccountId: fixture.accountId, sessionRelationship: "sharedEditor",
                callerInputConstraints: {
                    models: null,
                    permissionModes: SESSION_PERMISSION_MODES.filter(mode =>
                        !isPermissionModeGrantedV1({ models: null, permissionModes: ["yolo"] }, mode)),
                },
            });

            const action = await app.inject({ method: "PATCH", url: `${base}/${localId}/action`, headers: headers(fixture.token),
                payload: { requestedAction: { v: 1, kind: "send_now" }, resumeWhenAvailable: true } });
            expect(action.statusCode, action.body).toBe(200);
            expect((await db.session.findUniqueOrThrow({ where: { id: fixture.sessionId } })).pendingActivationRequestId).toBeNull();

            const update = await app.inject({ method: "PATCH", url: `${base}/${localId}`, headers: headers(fixture.token),
                payload: { content: content("Changed Runner input") } });
            expect(update.statusCode, update.body).toBe(200);
            expect((await db.sessionPendingMessage.findUniqueOrThrow({
                where: { sessionId_localId: { sessionId: fixture.sessionId, localId } },
            })).content).toEqual(content("Changed Runner input"));

            const discard = await app.inject({ method: "POST", url: `${base}/${localId}/discard`, headers: headers(fixture.token),
                payload: { reason: "manual" } });
            expect(discard.statusCode, discard.body).toBe(200);
            expect((await db.sessionPendingMessage.findUniqueOrThrow({
                where: { sessionId_localId: { sessionId: fixture.sessionId, localId } },
            })).status).toBe("discarded");
            const deletion = await app.inject({ method: "DELETE", url: `${base}/${localId}`, headers: headers(fixture.token) });
            expect(deletion.statusCode, deletion.body).toBe(200);
            expect(await db.sessionPendingMessage.count({ where: { sessionId: fixture.sessionId } })).toBe(0);
        } finally { await app.close(); }
    });

    it("rejects sibling targets and unbound operations, while retaining present-user access", async () => {
        const fixture = await createMaterializedEphemeralRunnerFixture();
        const sibling = await db.session.create({ data: {
            accountId: fixture.accountId, tag: randomUUID(), metadata: "{}", encryptionMode: "plain",
        } });
        const app = createApp();
        const localId = randomUUID();
        const base = `/v2/sessions/${fixture.sessionId}/pending`;
        try {
            const enqueue = await app.inject({ method: "POST", url: base, headers: headers(fixture.accountToken),
                payload: { localId, content: content("Owner input") } });
            expect(enqueue.statusCode, enqueue.body).toBe(200);
            const snapshot = await db.sessionPendingMessage.findMany({ where: { sessionId: fixture.sessionId } });
            for (const operation of [
                { method: "GET", suffix: "" },
                { method: "POST", suffix: "", payload: { localId, content: content("Wrong Session") } },
                { method: "PATCH", suffix: `/${localId}`, payload: { content: content("Wrong Session") } },
                { method: "PATCH", suffix: `/${localId}/action`, payload: { requestedAction: { v: 1, kind: "send_now" } } },
                { method: "DELETE", suffix: `/${localId}` },
                { method: "POST", suffix: `/${localId}/discard`, payload: { reason: "manual" } },
            ] as const) {
                const response = await app.inject({ method: operation.method,
                    url: `/v2/sessions/${sibling.id}/pending${operation.suffix}`, headers: headers(fixture.token),
                    ...("payload" in operation ? { payload: operation.payload } : {}) });
                expect(response.statusCode, response.body).toBe(403);
                expect(response.json()).toEqual({ error: "present_user_required" });
            }
            const reorder = { method: "POST" as const, url: `${base}/reorder`, payload: { orderedLocalIds: [localId] } };
            const denied = await app.inject({ ...reorder, headers: headers(fixture.token) });
            expect(denied.statusCode, denied.body).toBe(403);
            expect(denied.json()).toEqual({ error: "present_user_required" });
            expect(await db.sessionPendingMessage.findMany({ where: { sessionId: fixture.sessionId } })).toEqual(snapshot);
            expect(await db.sessionPendingMessage.count({ where: { sessionId: sibling.id } })).toBe(0);
            const allowed = await app.inject({ ...reorder, headers: headers(fixture.accountToken) });
            expect(allowed.statusCode, allowed.body).toBe(200);
        } finally { await app.close(); }
    });

    it.each([
        ["Runner", "enqueue"],
        ["Runner", "send_now"],
        ["shared editor", "send_now"],
    ] as const)("does not borrow an existing owner's receipt for %s %s activation", async (caller, kind) => {
        const fixture = await createMaterializedEphemeralRunnerFixture({ sessionActive: false });
        let mutationToken = fixture.token;
        if (caller === "shared editor") {
            const editor = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
            await db.session.update({ where: { id: fixture.sessionId }, data: { currentStorageState: "hosted" } });
            await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: fixture.sessionId, createdByAccountId: fixture.accountId,
                accountId: editor.id, accessLevel: "edit", canApprovePermissions: false } });
            mutationToken = await auth.createToken(editor.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
        }
        const app = createApp();
        const localId = randomUUID();
        const base = `/v2/sessions/${fixture.sessionId}/pending`;
        try {
            const enqueue = await app.inject({ method: "POST", url: base, headers: headers(fixture.accountToken),
                payload: { localId, content: content("Owner queued input") } });
            expect(enqueue.statusCode, enqueue.body).toBe(200);
            const originalReceipt = (await db.sessionPendingMessage.findUniqueOrThrow({
                where: { sessionId_localId: { sessionId: fixture.sessionId, localId } },
            })).inputAdmissionReceipt;
            expect(originalReceipt).toMatchObject({ sessionRelationship: "owner" });

            const runner = await app.inject({ method: "PATCH", url: `${base}/${localId}/action`, headers: headers(mutationToken),
                payload: { requestedAction: { v: 1, kind }, resumeWhenAvailable: true } });
            expect(runner.statusCode, runner.body).toBe(200);
            expect((await db.sessionPendingMessage.findUniqueOrThrow({
                where: { sessionId_localId: { sessionId: fixture.sessionId, localId } },
            })).inputAdmissionReceipt).toEqual(originalReceipt);
            expect((await db.session.findUniqueOrThrow({ where: { id: fixture.sessionId } })).pendingActivationRequestId).toBeNull();

            const owner = await app.inject({ method: "PATCH", url: `${base}/${localId}/action`, headers: headers(fixture.accountToken),
                payload: { requestedAction: { v: 1, kind }, resumeWhenAvailable: true } });
            expect(owner.statusCode, owner.body).toBe(200);
            expect((await db.session.findUniqueOrThrow({ where: { id: fixture.sessionId } })).pendingActivationRequestId).toBe(localId);
        } finally { await app.close(); }
    });

    it("decides Session access once for a granted PAT: no Session read beyond the present-user request", async () => {
        const fixture = await createMaterializedEphemeralRunnerFixture();
        const base = `/v2/sessions/${fixture.sessionId}/pending`;
        const grant = ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
            actions: { families: [], ids: ["session.message.send"] },
            targets: { sessions: [fixture.sessionId], machines: [] },
        });
        const pat = await auth.createApiToken({ accountId: fixture.accountId, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(fixture.accountId, "Single decision"), grant });
        const app = createApp();
        const sessionReads = async (token: string) => {
            const reads: string[] = [];
            const stop = observeSqliteRequests({ before: request => {
                if (request.model === "Session" && request.action.startsWith("find")) reads.push(request.action);
            } });
            try {
                const response = await app.inject({ method: "POST", url: base, headers: headers(token),
                    payload: { localId: randomUUID(), content: content("Counted input") } });
                expect(response.statusCode, response.body).toBe(200);
            } finally { stop(); }
            return reads.length;
        };
        try {
            const presentUser = await sessionReads(fixture.accountToken);
            expect(await sessionReads(pat.token)).toBe(presentUser);
        } finally { await app.close(); }
    });

    it("admits a limited token's message to a Run for the Session owner and keeps its limits in the receipt", async () => {
        const fixture = await createMaterializedEphemeralRunnerFixture();
        const sessionId = fixture.sessionId;
        await db.machine.update({ where: { id: fixture.machineId }, data: {
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2, 3] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        await db.session.update({ where: { id: sessionId }, data: { currentStorageState: "hosted", active: true,
            runtimeMachineTarget: { homeId: await getOrCreateServerIdentityId(), accountId: fixture.accountId,
                sessionId, machineId: fixture.machineId, installationId: fixture.installationId },
        } });
        const editor = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        await db.sessionGrant.create({ data: { principalKind: "account", sessionId, createdByAccountId: fixture.accountId,
            accountId: editor.id, accessLevel: "edit", canApprovePermissions: false } });
        const mint = async (accountId: string, grant: Partial<typeof API_TOKEN_FULL_GRANT_V1>) => (await auth.createApiToken({
            accountId, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(accountId, "Run input"),
            grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, ...grant }),
        })).token;
        const readOnly = { permissionModes: ["read-only" as const] };
        const app = createApp();
        const base = `/v2/sessions/${sessionId}/execution-runs/run-a/pending`;
        const send = async (token: string, localId = randomUUID(), namesMachine = true) => ({ localId, response: await app.inject({ method: "POST", url: base,
            headers: headers(token), payload: { v: 1, localId, ...(namesMachine ? { targetMachineId: fixture.machineId } : {}), messageRole: "user",
                content: { t: "plain", v: { role: "user", content: { type: "text", text: "Run input" },
                    meta: { happier: { kind: "participant_message.v1", payload: { recipient: { kind: "execution_run", runId: "run-a" } } } } } } } }) });
        const receiptOf = async (localId: string) => (await db.sessionPendingMessage.findUniqueOrThrow({
            where: { sessionId_localId: { sessionId, localId } } }));
        try {
            const limited = await send(await mint(fixture.accountId, readOnly));
            expect(limited.response.statusCode, limited.response.body).toBe(200);
            expect(await receiptOf(limited.localId)).toMatchObject({ targetExecutionRunId: "run-a", inputAdmissionReceipt: {
                issuer: "authenticatedAccount", sessionRelationship: "owner",
                callerInputConstraints: { models: null, permissionModes: ["read-only"] },
            } });

            const models = [{ agentTargetKey: "agent:other:agent", providerConnectionId: null, modelId: "other-model" }];
            const modelLimited = await send(await mint(editor.id, { models }));
            expect(modelLimited.response.statusCode, modelLimited.response.body).toBe(200);
            expect(await receiptOf(modelLimited.localId)).toMatchObject({ targetExecutionRunId: "run-a", inputAdmissionReceipt: {
                sessionRelationship: "sharedEditor",
                callerInputConstraints: { models, permissionModes: NON_BYPASSING_SESSION_PERMISSION_MODES },
            } });

            // In a collaborator's receipt a token's permission modes can't be told from what sharing allows.
            const collaborator = await send(await mint(editor.id, readOnly));
            expect(collaborator.response.statusCode, collaborator.response.body).toBe(403);
            const withoutSend = await send(await mint(fixture.accountId, { actions: { families: [], ids: ["session.transcript.get"] } }));
            expect(withoutSend.response.statusCode, withoutSend.response.body).toBe(403);
            const runner = await send(fixture.token);
            expect(runner.response.statusCode, runner.response.body).toBe(403);
            expect(await db.sessionPendingMessage.count({ where: { sessionId } })).toBe(2);

            const person = await auth.createToken(editor.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
            const editorInput = await send(person, randomUUID(), false);
            expect(editorInput.response.statusCode, editorInput.response.body).toBe(200);
            expect(await receiptOf(editorInput.localId)).toMatchObject({ targetExecutionRunId: 'run-a', inputAdmissionReceipt: {
                actorAccountId: editor.id, sessionRelationship: 'sharedEditor',
            } });
            await db.sessionGrant.updateMany({ where: { sessionId, accountId: editor.id }, data: { accessLevel: 'view' } });
            expect((await send(person, randomUUID(), false)).response.statusCode).toBe(403);
            await db.sessionGrant.deleteMany({ where: { sessionId, accountId: editor.id } });
            expect((await send(person, randomUUID(), false)).response.statusCode).toBe(404);
            expect(await db.sessionPendingMessage.count({ where: { sessionId } })).toBe(3);
        } finally { await app.close(); }
    });

    it("enforces PAT Action and target grants independently of Runner admission and rechecks revocation", async () => {
        const fixture = await createMaterializedEphemeralRunnerFixture();
        const base = `/v2/sessions/${fixture.sessionId}/pending`;
        const sibling = await db.session.create({ data: {
            accountId: fixture.accountId, tag: randomUUID(), metadata: "{}", encryptionMode: "plain",
        } });
        const grant = ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
            actions: { families: [], ids: ["session.message.send", "session.transcript.get"] },
            targets: { sessions: [fixture.sessionId], machines: [] },
        });
        const allowedPat = await auth.createApiToken({ accountId: fixture.accountId, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(fixture.accountId, "Pending input"), grant });
        const deniedPat = await auth.createApiToken({ accountId: fixture.accountId, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(fixture.accountId, "Read only"),
            grant: { ...grant, actions: { families: [], ids: ["session.transcript.get"] } } });
        const app = createApp();
        const localId = randomUUID();
        try {
            const denied = await app.inject({ method: "POST", url: base, headers: headers(deniedPat.token),
                payload: { localId, content: content("Denied input") } });
            expect(denied.statusCode, denied.body).toBe(403);
            expect(denied.json()).toEqual({ error: "credential_scope_denied" });
            expect(await db.sessionPendingMessage.count({ where: { sessionId: fixture.sessionId } })).toBe(0);
            const wrongTarget = await app.inject({ method: "POST", url: `/v2/sessions/${sibling.id}/pending`,
                headers: headers(allowedPat.token), payload: { localId, content: content("Wrong target") } });
            expect(wrongTarget.statusCode, wrongTarget.body).toBe(403);
            expect(wrongTarget.json()).toEqual({ error: "credential_scope_denied" });
            expect(await db.sessionPendingMessage.count({ where: { sessionId: sibling.id } })).toBe(0);
            const allowed = await app.inject({ method: "POST", url: base, headers: headers(allowedPat.token),
                payload: { localId, content: content("Granted input") } });
            expect(allowed.statusCode, allowed.body).toBe(200);
            const read = await app.inject({ method: "GET", url: base, headers: headers(fixture.token) });
            expect(read.statusCode, read.body).toBe(200);
            expect(read.json().pending).toEqual([expect.objectContaining({ localId })]);

            await db.accessKey.deleteMany({ where: { accountId: fixture.accountId, sessionId: fixture.sessionId, machineId: fixture.machineId } });
            const revoked = await app.inject({ method: "POST", url: base, headers: headers(fixture.token),
                payload: { localId: randomUUID(), content: content("Revoked input") } });
            expect(revoked.statusCode, revoked.body).toBe(401);
            expect(revoked.json()).toEqual({ error: "invalid_token" });
            expect(await db.sessionPendingMessage.count({ where: { sessionId: fixture.sessionId } })).toBe(1);
        } finally { await app.close(); }
    });
});
