import { createHash, randomBytes, randomUUID } from "node:crypto";
import { encodeArtifactKindV1 } from "@happier-dev/protocol/artifacts/artifactKindV1";
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from "@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1";
import { sealAccountRecipientDataKey } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";
import { readCurrentAccountResourceRecipientsInTx } from "@/app/encryption/accountContentKeyAdmission";
import { inReadSnapshot } from "@/storage/inTx";
import { sealSessionDataKeyBundleV0 } from "@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";
import { prepareCurrentE2eeAccountApiTokenLabel } from "@/testkit/privateLabelFixture";
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, buildApprovalProfileArtifactHeaderV1, type ApprovalProfileArtifactV1 } from "@happier-dev/protocol/actions/approvalProfileArtifactV1";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from "@happier-dev/protocol/storage/artifactStoredContent";
import { createArtifact, updateArtifact } from "@/app/artifacts/artifactWriteService";
import { registerAccountApiTokenManagementRoutes } from "@/app/api/routes/auth/registerAccountApiTokenManagementRoutes";
import { ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, AccountApiTokensUpdateActionOutputV1Schema } from "@happier-dev/protocol/auth/accountApiTokens";
import { registerAccountUsageRoutes } from "@/app/api/routes/account/registerAccountUsageRoutes";
import { USAGE_PRICE_ACTION_IDS } from "@happier-dev/protocol/usage/usageActionIdsV1";
import { registerWorkflowRunStorageRoutes } from "@/app/api/routes/automations/registerWorkflowRunStorageRoutes";
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema } from "@happier-dev/protocol/auth/apiTokenGrant";
import { changesRoutes } from "@/app/api/routes/changes/changesRoutes";
import { sealPrivateLabelV1 } from "@happier-dev/protocol/crypto/privateLabelV1";
import { ACTION_EXECUTE_TOOL_NAME } from "@happier-dev/protocol/actions/actionInvokeInput";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listActionSpecMcpToolBindings } from "@happier-dev/protocol/actions/actionSpecs";
import { StoredApprovalRequestSchema } from "@happier-dev/protocol/approvals/approvalRequestV1";
import { ArtifactHttpReadV1Schema } from "@happier-dev/protocol/artifacts/artifactAccessV1";
import { ArtifactBodyEnvelopeV1StoredSchema } from "@happier-dev/protocol/artifacts/artifactBinaryV1";
import {
    MCP_PROTOCOL_VERSION_2025_11_25,
    MCP_PROTOCOL_VERSION_2026_07_28,
    MCP_RESULT_TYPE_COMPLETE,
    MCP_SERVER_INFO_META_KEY,
} from "@happier-dev/protocol/mcp/protocol2026V1";
import { decodePlainArtifactStoredContent } from "@happier-dev/protocol/storage/artifactStoredContent";

import { artifactsRoutes } from "@/app/api/routes/artifacts/artifactsRoutes";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { auth } from "@/app/auth/auth";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { registerRemoteMcpRoutes } from "./registerRemoteMcpRoutes";
import { readRemoteMcpTestResponse, remoteMcpTestRequest } from "./remoteMcpTestWire";

let harness: LightSqliteHarness;

beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: "happier-remote-mcp-2026-approval-",
        initAuth: true,
        initEncrypt: true,
    });
}, 120_000);

afterAll(async () => {
    await harness?.close();
});

function findMcpToolNameForActionId(actionId: string): string {
    for (const [toolName, id] of listActionSpecMcpToolBindings()) {
        if (id === actionId) return toolName;
    }
    throw new Error(`No MCP tool binding found for actionId=${actionId}`);
}

describe("Remote /mcp 2026 wire alignment (MCP-R1) & durable Ask approval (MCP-R6)", () => {
    it("serves independent legacy SSE and modern JSON calls with SDK protocol validation", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-r1-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const token = await auth.createToken(account.id, undefined, {
            signIn: "new",
            kind: "account",
            authority: "present_user",
        });
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app as never);
        registerRemoteMcpRoutes(app as never);
        const headers = { authorization: `Bearer ${token}` };

        try {
            const legacyHeaders = { ...headers, "mcp-protocol-version": MCP_PROTOCOL_VERSION_2025_11_25 };
            const initialize = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: legacyHeaders,
                payload: {
                    jsonrpc: "2.0",
                    id: 1,
                    method: "initialize",
                    params: {
                        protocolVersion: MCP_PROTOCOL_VERSION_2025_11_25,
                        clientInfo: { name: "test-client-2025", version: "1" },
                        capabilities: {},
                    },
                },
            }));
            expect(initialize.statusCode, initialize.body).toBe(200);
            expect(initialize.headers["content-type"]).toMatch(/^text\/event-stream/u);
            expect(initialize.headers["mcp-session-id"]).toBeUndefined();
            expect(readRemoteMcpTestResponse(initialize)).toMatchObject({
                id: 1,
                result: { protocolVersion: MCP_PROTOCOL_VERSION_2025_11_25, capabilities: { tools: {} } },
            });

            const initialized = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: legacyHeaders,
                payload: { jsonrpc: "2.0", method: "notifications/initialized" },
            }));
            expect(initialized.statusCode).toBe(202);
            expect(initialized.body).toBe("");

            const listParams = { _meta: { "happier/toolsList": { limit: 1 } } };
            const legacyList = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: legacyHeaders,
                payload: { jsonrpc: "2.0", id: 2, method: "tools/list", params: listParams },
            }));
            expect(legacyList.statusCode, legacyList.body).toBe(200);
            expect(legacyList.headers["mcp-session-id"]).toBeUndefined();
            const legacyMessage = readRemoteMcpTestResponse(legacyList) as { result: { tools: unknown[] } };
            expect(legacyMessage.result.tools).toHaveLength(1);
            expect(legacyMessage.result).not.toHaveProperty("resultType");

            const callParams = { name: findMcpToolNameForActionId("session.list"), arguments: {} };
            const legacyCall = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: legacyHeaders,
                payload: { jsonrpc: "2.0", id: 3, method: "tools/call", params: callParams },
            }));
            expect(legacyCall.statusCode, legacyCall.body).toBe(200);
            const legacyCallMessage = readRemoteMcpTestResponse(legacyCall);
            expect(legacyCallMessage).toMatchObject({
                id: 3,
                result: { content: [{ type: "text" }] },
            });

            expect(legacyCallMessage).not.toHaveProperty("result.isError");

            const discover = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers,
                payload: { jsonrpc: "2.0", id: 4, method: "server/discover" },
            }));
            expect(discover.statusCode, discover.body).toBe(200);
            expect(discover.headers["content-type"]).toMatch(/^application\/json/u);
            expect(discover.headers["mcp-session-id"]).toBeUndefined();
            expect(discover.json().result).toMatchObject({
                resultType: MCP_RESULT_TYPE_COMPLETE,
                supportedVersions: [MCP_PROTOCOL_VERSION_2026_07_28],
                _meta: {
                    [MCP_SERVER_INFO_META_KEY]: {
                        name: "dev.happier/home-mcp",
                        title: "Happier Home MCP",
                        version: "0.3.0",
                    },
                },
            });

            const modernList = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers,
                payload: { jsonrpc: "2.0", id: 5, method: "tools/list", params: listParams },
            }));
            expect(modernList.statusCode, modernList.body).toBe(200);
            expect(modernList.json().result).toMatchObject({
                resultType: MCP_RESULT_TYPE_COMPLETE,
                tools: legacyMessage.result.tools,
            });

            const modernCall = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers,
                payload: { jsonrpc: "2.0", id: 6, method: "tools/call", params: callParams },
            }));
            expect(modernCall.statusCode, modernCall.body).toBe(200);
            expect(modernCall.json().result).toMatchObject({
                resultType: MCP_RESULT_TYPE_COMPLETE,
                content: [{ type: "text" }],
            });

            expect(modernCall.json().result.isError).toBeUndefined();

            const withoutEnvelope = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: {
                    ...headers,
                    accept: "application/json, text/event-stream",
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                    "mcp-method": "server/discover",
                },
                payload: { jsonrpc: "2.0", id: 8, method: "server/discover" },
            });
            expect(withoutEnvelope.statusCode).toBe(400);
            expect(withoutEnvelope.json()).toMatchObject({ id: 8, error: { code: -32602 } });
        } finally {
            await app.close();
        }
    });

    it("MCP-R6: creates a durable approval_request.v1 Artifact with original requester context when Ask triggers on /mcp, and stays fail-closed on E2EE", async () => {
        const plainAccount = await db.account.create({
            data: { publicKey: `pk-r6-plain-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const plainSettings = JSON.stringify({
            t: "plain",
            v: {
                actionsSettingsV1: {
                    v: 1,
                    actions: {
                        "discussion.list": {
                            approvalRequiredSurfaces: ["mcp"],
                        },
                    },
                },
            },
        });
        await db.account.update({
            where: { id: plainAccount.id },
            data: { settings: plainSettings },
        });
        const plainToken = await auth.createToken(plainAccount.id, undefined, {
            signIn: "new",
            kind: "account",
            authority: "present_user",
        });

        const e2eeAccount = await db.account.create({
            data: { publicKey: `pk-r6-e2ee-${randomUUID()}`, encryptionMode: "e2ee" },
            select: { id: true },
        });
        const e2eeToken = await auth.createToken(e2eeAccount.id, undefined, {
            signIn: "new",
            kind: "account",
            authority: "present_user",
        });

        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app as never);
        artifactsRoutes(app as never);
        registerRemoteMcpRoutes(app as never, {});
        await app.ready();

        try {
            const discussionListTool = findMcpToolNameForActionId("discussion.list");
            const ask = () => app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${plainToken}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: {
                    jsonrpc: "2.0",
                    id: 10,
                    method: "tools/call",
                    params: { name: discussionListTool, arguments: {} },
                },
            }));
            await db.$executeRawUnsafe(`CREATE TRIGGER refuse_mcp_approval_insert BEFORE INSERT ON "Artifact"
                BEGIN SELECT RAISE(ABORT, 'injected approval storage failure'); END`);
            const failed = await (async () => {
                try {
                    return await ask();
                } finally {
                    await db.$executeRawUnsafe('DROP TRIGGER refuse_mcp_approval_insert');
                }
            })();
            expect(failed.statusCode).toBe(200);
            const failedResult = failed.json().result;
            expect(failedResult).toMatchObject({ resultType: MCP_RESULT_TYPE_COMPLETE, isError: true });
            expect(JSON.parse(failedResult.content[0].text)).toMatchObject({ errorCode: "internal" });
            expect(await db.artifact.count({ where: { accountId: plainAccount.id, approvalState: "open" } })).toBe(0);

            const askRes = await ask();
            expect(askRes.statusCode).toBe(200);
            const askMessage = askRes.json();
            expect(askMessage, JSON.stringify({
                errorCode: askMessage.error?.code,
                errorMessage: askMessage.error?.message,
            })).toHaveProperty("result");
            const askResult = askMessage.result;
            expect(askResult.resultType).toBe(MCP_RESULT_TYPE_COMPLETE);
            expect(askResult.isError).toBe(true);
            const payload = JSON.parse(askResult.content[0].text);
            expect(payload.errorCode).toBe("approval_required");
            expect(typeof payload.details?.approvalRequestId).toBe("string");
            expect(payload.details.artifactId).toBe(payload.details.approvalRequestId);
            expect(payload.details.status).toBe("open");

            // Verify durable Artifact persisted in DB under the requester Account
            const artifact = await db.artifact.findUnique({
                where: { id: payload.details.artifactId },
                select: { id: true, accountId: true, kind: true },
            });
            expect(artifact).not.toBeNull();
            expect(artifact!.accountId).toBe(plainAccount.id);

            const readRes = await app.inject({
                method: "GET",
                url: `/v1/artifacts/${payload.details.artifactId}`,
                headers: { authorization: `Bearer ${plainToken}` },
            });
            expect(readRes.statusCode, readRes.body).toBe(200);
            const read = ArtifactHttpReadV1Schema.parse(readRes.json());
            const storedBodyResult = ArtifactBodyEnvelopeV1StoredSchema.safeParse(
                decodePlainArtifactStoredContent(read.body),
            );
            expect(storedBodyResult.success, JSON.stringify({
                issues: storedBodyResult.success
                    ? []
                    : storedBodyResult.error.issues.slice(0, 3).map((issue) => ({
                        code: issue.code,
                        path: issue.path,
                        message: issue.message,
                    })),
            })).toBe(true);
            if (!storedBodyResult.success) {
                throw new Error("Approval Artifact body envelope assertion did not halt the test");
            }
            const storedBody = storedBodyResult.data;
            if (typeof storedBody.body !== "string") {
                throw new Error("Approval Artifact body must contain the stored approval JSON");
            }
            const storedApproval = StoredApprovalRequestSchema.parse(JSON.parse(storedBody.body));
            expect(storedApproval).toMatchObject({
                v: 2,
                status: "open",
                actionId: "discussion.list",
                requestedSurface: "mcp",
                createdBy: { surface: "mcp" },
                executionOriginV1: {
                    v: 1,
                    authority: "present_user",
                    surface: "mcp",
                    accountId: plainAccount.id,
                    actionId: "discussion.list",
                    requestId: payload.details.artifactId,
                },
            });

            // E2EE account remains strictly fail-closed
            const e2eeRes = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${e2eeToken}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: {
                    jsonrpc: "2.0",
                    id: 11,
                    method: "tools/call",
                    params: { name: discussionListTool, arguments: {} },
                },
            }));
            expect(e2eeRes.statusCode).toBe(200);
            const e2eeMessage = e2eeRes.json();
            expect(e2eeMessage, JSON.stringify({
                errorCode: e2eeMessage.error?.code,
                errorMessage: e2eeMessage.error?.message,
            })).toHaveProperty("result");
            const e2eePayload = JSON.parse(e2eeMessage.result.content[0].text);
            expect(e2eePayload.errorCode).toBe("e2ee_machine_required");
        } finally {
            await app.close();
        }
    });
    it("applies OAuth credential scope and Ask to both named and generic Home tools", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const presentUser = await auth.createToken(account.id, undefined, {
            signIn: "new", kind: "account", authority: "present_user",
        });
        const clientId = "https://assistant.example/client.json";
        const redirectUri = "https://assistant.example/callback";
        const verifier = randomBytes(32).toString("base64url");
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app as never);
        registerRemoteMcpRoutes(app as never, {
            oauth: { fetchClientMetadata: async () => ({ client_id: clientId, redirect_uris: [redirectUri] }) },
        });
        registerAccountApiTokenManagementRoutes(app as never);
        changesRoutes(app as never);
        artifactsRoutes(app as never);
        registerAccountUsageRoutes(app as never);
        registerWorkflowRunStorageRoutes(app as never);
        try {
            const action = { allowed: "artifact.list", omitted: USAGE_PRICE_ACTION_IDS.get, ask: "workflow.run.list" } as const;
            const call = async (bearer: string, actionId: string, named: boolean) => {
                const response = await app.inject(remoteMcpTestRequest({
                    method: "POST",
                    url: "/mcp",
                    headers: { authorization: `Bearer ${bearer}`, "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
                    payload: {
                        jsonrpc: "2.0", id: 1, method: "tools/call",
                        params: named
                            ? { name: findMcpToolNameForActionId(actionId), arguments: {} }
                            : { name: ACTION_EXECUTE_TOOL_NAME, arguments: { actionId, input: {} } },
                    },
                }));
                expect(response.statusCode).toBe(200);
                const result = response.json().result;
                expect(result.resultType).toBe(MCP_RESULT_TYPE_COMPLETE);
                return { isError: result.isError ?? false, body: JSON.parse(result.content[0].text), challenge: response.headers["www-authenticate"] };
            };
            const profileId = randomUUID();
            const profile = { kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, profile: { name: "Assistant scope", unlistedDefault: "off",
                actions: { [action.allowed]: { enabled: true }, [action.ask]: { approvalRequiredSurfaces: ["mcp"] } } } } satisfies ApprovalProfileArtifactV1;
            const plainly = (value: unknown) => Buffer.from(encodePlainArtifactStoredContent(value), "base64");
            const profileWrite = await createArtifact({ actorUserId: account.id, artifactId: profileId,
                header: plainly(buildApprovalProfileArtifactHeaderV1(profile)),
                body: plainly({ body: JSON.stringify(profile) }), dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, "base64") });
            if (!profileWrite.ok) throw new Error("Could not create the approval profile");
            const profileRevision = { headerVersion: profileWrite.artifact.headerVersion, bodyVersion: profileWrite.artifact.bodyVersion };
            expect((await call(presentUser, action.allowed, true)).isError).toBe(false);
            expect(await call(presentUser, action.omitted, false)).toMatchObject({
                isError: false, body: { v: 1, modelCount: expect.any(Number) },
            });
            expect(await call(presentUser, action.ask, true)).toMatchObject({ isError: false });

            const approved = await app.inject({
                method: "POST", url: "/oauth/mcp/authorize",
                headers: { authorization: `Bearer ${presentUser}` },
                payload: {
                    decision: "approve", client_id: clientId, redirect_uri: redirectUri,
                    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
                    code_challenge_method: "S256",
                    grant: {
                        ...API_TOKEN_FULL_GRANT_V1, approve: false,
                        approvalProfile: { profileId, profileRevision },
                        actions: { families: [], ids: [action.allowed, action.ask] },
                        actionPolicy: { [action.ask]: { approvalRequiredSurfaces: ["mcp"] } },
                    },
                },
            });
            expect(approved.statusCode).toBe(200);
            const token = await app.inject({
                method: "POST", url: "/oauth/mcp/token",
                headers: { "content-type": "application/x-www-form-urlencoded" },
                payload: new URLSearchParams({
                    grant_type: "authorization_code", code: approved.json().code,
                    client_id: clientId, redirect_uri: redirectUri, code_verifier: verifier,
                }).toString(),
            });
            expect(token.statusCode).toBe(200);
            const { access_token: bearer, token_id: tokenId } = token.json<{ access_token: string; token_id: string }>();
            for (const named of [true, false]) {
                expect((await call(bearer, action.allowed, named)).isError).toBe(false);
                expect(await call(bearer, action.omitted, named)).toMatchObject({
                    isError: true,
                    body: { errorCode: "credential_scope_denied", message: expect.stringMatching(/\S/) },
                });
                const ask = await call(bearer, action.ask, named);
                expect(ask).toMatchObject({
                    isError: true,
                    body: { errorCode: "approval_required", error: "approval_required" },
                });
                expect(ask.body.details).toEqual({
                    artifactId: expect.any(String), approvalRequestId: ask.body.details.artifactId, status: "open",
                });
                const artifact = await db.artifact.findUniqueOrThrow({ where: { id: ask.body.details.artifactId } });
                expect(artifact.accountId).toBe(account.id);
            }

            const boundOAuth = ApiTokenGrantV1Schema.parse((await db.accountApiToken.findUniqueOrThrow({ where: { id: tokenId } })).accessGrant).oauth;
            const ordinaryTokenId = randomUUID();
            const ordinaryToken = await auth.createApiToken({ accountId: account.id, tokenId: ordinaryTokenId,
                label: sealPrivateLabelV1({ mode: "plain", binding: { entity: "account_api_token", field: "label", id: ordinaryTokenId }, value: "API control" }) });
            const cursor = (token: string) => app.inject({ method: "GET", url: "/v2/cursor", headers: { authorization: `Bearer ${token}` } });
            expect((await cursor(ordinaryToken.token)).statusCode).toBe(200);
            expect((await cursor(bearer)).statusCode).toBe(403);

            const narrowedProfile = { ...profile, profile: { ...profile.profile, actions: {
                [action.ask]: { approvalRequiredSurfaces: ["mcp"] },
            } } };
            const edit = await updateArtifact({ actorUserId: account.id, artifactId: profileId,
                body: { expectedVersion: profileRevision.bodyVersion, bytes: plainly({ body: JSON.stringify(narrowedProfile) }) } });
            if (!edit.ok || !edit.body) throw new Error("The approval profile rules were not saved");
            // The save takes the Action away at once and leaves the other as it was.
            expect(await call(bearer, action.allowed, true)).toMatchObject({ isError: true, body: { errorCode: "credential_scope_denied" } });
            expect(await call(bearer, action.ask, true)).toMatchObject({ isError: true, body: { errorCode: "approval_required" } });
            expect((await cursor(ordinaryToken.token)).statusCode).toBe(200);

            const forgedOAuth = { scope: "mcp:tools", resource: "https://different-home.example/mcp" };
            const saveGrant = (tokenId: string, grant: unknown) => app.inject({
                method: "POST",
                url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
                headers: { authorization: `Bearer ${presentUser}` },
                payload: { tokenId, grant },
            });
            const tryAddOAuth = await saveGrant(ordinaryTokenId, { ...API_TOKEN_FULL_GRANT_V1, oauth: forgedOAuth });
            expect(tryAddOAuth.statusCode).toBe(403);
            expect((await cursor(ordinaryToken.token)).statusCode).toBe(200);

            const editGrant = {
                ...API_TOKEN_FULL_GRANT_V1, approve: false,
                approvalProfile: { profileId, profileRevision: { ...profileRevision, bodyVersion: edit.body.version } },
                actions: { families: [], ids: [action.ask] },
                actionPolicy: { [action.ask]: { approvalRequiredSurfaces: ["mcp"] } },
            };
            const tryReplaceOAuth = await saveGrant(tokenId, { ...editGrant, oauth: forgedOAuth });
            expect(tryReplaceOAuth.statusCode).toBe(403);
            const updated = await saveGrant(tokenId, editGrant);
            expect(updated.statusCode).toBe(200);
            const narrowed = AccountApiTokensUpdateActionOutputV1Schema.parse(updated.json()).apiToken;
            expect(narrowed.tokenId).toBe(tokenId);
            expect(narrowed.grant.oauth).toEqual(boundOAuth);
            expect((await cursor(bearer)).statusCode).toBe(403);
            expect(await call(bearer, action.ask, true)).toMatchObject({ isError: true,
                body: { errorCode: "approval_required", details: { artifactId: expect.any(String), status: "open" } },
            });
            expect(await call(bearer, action.allowed, true)).toMatchObject({
                isError: true, body: { errorCode: "credential_scope_denied" },
            });
            const { oauth: _oauth, ...choiceWithoutOAuth } = narrowed.grant;
            const renewedUpdate = await app.inject({ method: "POST", url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
                headers: { authorization: `Bearer ${presentUser}` }, payload: { tokenId, grant: choiceWithoutOAuth } });
            expect(renewedUpdate.statusCode).toBe(200);
            expect(AccountApiTokensUpdateActionOutputV1Schema.parse(renewedUpdate.json()).apiToken.grant.oauth).toEqual(boundOAuth);
            expect((await cursor(bearer)).statusCode).toBe(403);
        } finally {
            await app.close();
        }
    });

    it("keeps the encrypted Account connection and embed key after a profile rename", async () => {
        const homeUrl = "https://home.happier.example";
        const { accountId } = await createRotatedE2eeAccount();
        const person = await auth.createToken(accountId, undefined, { signIn: "new", kind: "account", authority: "present_user" });
        const headers = { authorization: `Bearer ${person}`, ...buildAccountStoredContentCompatibilityHttpHeadersV1(
            CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
        ) };
        const profileId = randomUUID();
        const profile = { kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, profile: { name: "Before", unlistedDefault: "off",
            actions: { [USAGE_PRICE_ACTION_IDS.get]: { enabled: true } } } } satisfies ApprovalProfileArtifactV1;
        const dataKey = randomBytes(32);
        const recipient = (await inReadSnapshot(tx => readCurrentAccountResourceRecipientsInTx(tx, [accountId]))).get(accountId)?.recipient;
        if (!recipient) throw new Error("Expected the current Account Artifact recipient");
        const envelope = await sealAccountRecipientDataKey({ recipient: { kind: "other", recipient },
            purpose: "artifact", dataKey, randomBytes });
        const sealProfile = async (value: ApprovalProfileArtifactV1) => ({
            header: Buffer.from(await sealSessionDataKeyBundleV0(buildApprovalProfileArtifactHeaderV1(value), dataKey)),
            body: Buffer.from(await sealSessionDataKeyBundleV0({ body: JSON.stringify(value) }, dataKey)),
        });
        const kind = encodeArtifactKindV1({ kind: "other", kindHint: APPROVAL_PROFILE_ARTIFACT_KIND_V1 });
        const created = await createArtifact({ actorUserId: accountId, artifactId: profileId, kind,
            ...await sealProfile(profile), dataEncryptionKey: Buffer.from(envelope.encryptedDataKey, "base64"),
            expectedOwnerContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint });
        if (!created.ok) throw new Error(`Could not create encrypted profile: ${created.error}`);
        const revision = { headerVersion: created.artifact.headerVersion, bodyVersion: created.artifact.bodyVersion };
        const rootGrant = { ...API_TOKEN_FULL_GRANT_V1,
            approvalProfile: { profileId, profileRevision: revision }, actions: { families: [], ids: [USAGE_PRICE_ACTION_IDS.get] },
            oauth: { resource: `${homeUrl}/mcp`, scope: "mcp:tools" },
        } satisfies ReturnType<typeof ApiTokenGrantV1Schema.parse>;
        const rootId = randomUUID();
        const childId = randomUUID();
        const label = (id: string, value: string) => prepareCurrentE2eeAccountApiTokenLabel(accountId, id, value);
        const root = await auth.createApiToken({ accountId, tokenId: rootId, grant: rootGrant, label: await label(rootId, "Assistant") });
        await auth.createApiToken({ accountId, tokenId: childId, parentTokenId: rootId, grant: rootGrant,
            label: await label(childId, "Embed"), expiresAt: new Date(Date.now() + 60_000) });
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app as never);
        registerRemoteMcpRoutes(app as never, { oauth: { resolvePublicBaseUrl: () => homeUrl } });
        registerAccountUsageRoutes(app as never);
        registerAccountApiTokenManagementRoutes(app as never);
        artifactsRoutes(app as never);
        const callTool = async () => {
            const response = await app.inject(remoteMcpTestRequest({
                method: "POST", url: "/mcp",
                headers: { authorization: `Bearer ${root.token}`, "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
                payload: { jsonrpc: "2.0", id: 1, method: "tools/call",
                    params: { name: findMcpToolNameForActionId(USAGE_PRICE_ACTION_IDS.get), arguments: {} } },
            }));
            expect(response.statusCode, response.body).toBe(200);
            return response.json().result;
        };
        const assertToolWorks = async () => {
            const result = await callTool();
            expect(result.isError).not.toBe(true);
            expect(JSON.parse(result.content[0].text)).toMatchObject({ v: 1, modelCount: expect.any(Number) });
        };
        const writeProfile = async (value: ApprovalProfileArtifactV1, precondition: typeof revision, classification = "") => {
            const sealed = await sealProfile(value);
            return app.inject({ method: "POST", url: `/v1/artifacts/${profileId}${classification}`,
                headers,
                payload: { kind, header: sealed.header.toString("base64"), body: sealed.body.toString("base64"),
                    expectedHeaderVersion: precondition.headerVersion, expectedBodyVersion: precondition.bodyVersion },
            });
        };
        try {
            await assertToolWorks();
            const renamed = { ...profile, profile: { ...profile.profile, name: "After", description: "A new description" } };
            const response = await writeProfile(renamed, revision, "?approvalProfileRulesChange=none");
            expect(response.statusCode, response.body).toBe(200);
            const saved = response.json<typeof revision & { success: boolean }>();
            expect(saved.success).toBe(true);
            await assertToolWorks();
            expect(await db.accountApiToken.findUnique({ where: { id: childId }, select: { parentTokenId: true } }))
                .toEqual({ parentTokenId: rootId });

            const labelChange = await app.inject({
                method: "POST", url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
                headers, payload: { tokenId: rootId, label: await label(rootId, "Renamed connection") },
            });
            expect(labelChange.statusCode, labelChange.body).toBe(200);
            expect(AccountApiTokensUpdateActionOutputV1Schema.parse(labelChange.json()).apiToken).toMatchObject({
                labelSource: "person", activeChildCount: 1,
            });
            await assertToolWorks();

            const widened = { ...renamed, profile: { ...renamed.profile, actions: { ...renamed.profile.actions, "session.list": { enabled: true } } } };
            const added = await writeProfile(widened, saved, "?approvalProfileRulesChange=added");
            expect(added.json().success, added.body).toBe(true);
            await assertToolWorks();

            // The Home can't read what this save removed, so the connection stops until the app brings the new rules.
            const narrowed = { ...renamed, profile: { ...renamed.profile, actions: {} } };
            const unclassified = await writeProfile(narrowed, added.json());
            expect(unclassified.statusCode, unclassified.body).toBe(200);
            expect(unclassified.json().success).toBe(true);
            const stopped = await callTool();
            expect([stopped.isError, JSON.parse(stopped.content[0].text).errorCode]).toEqual([true, "credential_grant_updating"]);
            expect(await db.accountApiToken.findUnique({ where: { id: childId } })).toBeNull();
        } finally {
            await app.close();
        }
    });

});
