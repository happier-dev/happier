import Fastify from "fastify";
import { Server } from "socket.io";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";

import { API_TOKEN_FULL_GRANT_V1 } from "@happier-dev/protocol";
import { ACCOUNT_PLAN_GET_ACTION_ID } from "@happier-dev/protocol/actions/actionIds";
import { APPROVAL_ARTIFACT_KINDS_V1 } from "@happier-dev/protocol/approvals/approvalArtifactKindV1";
import { ApiTokenGrantV1Schema } from "@happier-dev/protocol/auth/apiTokenGrant";
import { PLUGIN_AVAILABILITY_INTENT_READ_ACTION_ID, PluginAvailabilityActionHttpPathsV1 } from "@happier-dev/protocol/plugins/availability/actions";
import { getActionSpec, listActionSpecMcpToolBindings, PublicActionIdSchema } from "@happier-dev/protocol/actions/actionSpecs";
import { isActionExecutableFromStandaloneMcp } from "@happier-dev/protocol/actions/actionToolExposure";
import { prepareExternalActionResponseEnvelopeV1 } from "@happier-dev/protocol/actions";
import {
    MCP_PROTOCOL_VERSION_2025_11_25,
    MCP_PROTOCOL_VERSION_2026_07_28,
    McpServerDiscoverResultSchema,
} from "@happier-dev/protocol/mcp/protocol2026V1";

import { registerWorkflowRunStorageRoutes } from "@/app/api/routes/automations/registerWorkflowRunStorageRoutes";
import { artifactsRoutes } from "@/app/api/routes/artifacts/artifactsRoutes";
import { registerDeploymentRoutes } from "@/app/api/routes/deployments/deploymentRoutes";
import { registerDiscussionRoutes } from "@/app/api/routes/discussions/registerDiscussionRoutes";
import { registerSessionDeleteRoute } from "@/app/api/routes/session/registerSessionDeleteRoute";
import { registerSessionListingRoutes } from "@/app/api/routes/session/registerSessionListingRoutes";
import { registerSessionOrganizationRoutes } from "@/app/api/routes/session/registerSessionOrganizationRoutes";
import { auth } from "@/app/auth/auth";
import { registerAccountPlanRoute } from "@/app/plans/registerAccountPlanRoute";
import { registerPluginAvailabilityRoutes } from "@/app/plugins/availability/routes";
import type { Fastify as AppFastify } from "@/app/api/types";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import {
    createExternalActionDaemonDispatcher,
    type ExternalActionDaemonDispatcher,
} from "@/app/api/socket/externalActionDispatcher";
import { createSessionPublisherPresence } from "@/app/presence/sessionPublisherPresence";
import { createDiscussion } from "@/app/discussions/mutations";
import { readSessionAccessAuthenticationFromRequest } from "@/app/session/access/sessionAccessAuthentication";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import {
    prepareE2eeAccountApiTokenLabel,
    preparePlainAccountApiTokenLabel,
} from "@/testkit/privateLabelFixture";

import { registerRemoteMcpRoutes } from "./registerRemoteMcpRoutes";

function createTestApp(dispatch?: ExternalActionDaemonDispatcher): AppFastify {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    enableAuthentication(typed);
    registerRemoteMcpRoutes(typed, dispatch ? { dispatch } : {});
    return typed;
}

function findMcpToolNameForActionId(actionId: string): string {
    const entry = listActionSpecMcpToolBindings().find(([, id]) => id === actionId);
    if (!entry) {
        throw new Error(`No MCP tool binding found for actionId: ${actionId}`);
    }
    return entry[0];
}

describe("registerRemoteMcpRoutes (integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-remote-mcp-",
            initAuth: true,
            initEncrypt: true,
            env: {
                AUTH_REQUIRED_LOGIN_PROVIDERS: "",
                AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: "0",
                HAPPIER_SERVER_IDENTITY_ID: "srv_mcp_test",
            },
        });
    }, 120_000);

    afterEach(async () => {
        vi.restoreAllMocks();
        harness.resetEnv();
        await db.artifact.deleteMany();
        await db.session.deleteMany();
        await db.machine.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        await harness.close();
    });

    it("serves the caller's Account plan over remote MCP with the same scope as HTTP", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain", supporterRing: true } });
        const other = await db.account.create({ data: { encryptionMode: "plain" } });
        const makeToken = async (actionId: string) => auth.createApiToken({
            accountId: account.id, tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Account plan parity"),
            grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] } }),
        });
        const allowed = await makeToken(ACCOUNT_PLAN_GET_ACTION_ID);
        const denied = await makeToken("projects.list");
        const app = createTestApp();
        registerAccountPlanRoute(app);
        const previousSupporter = process.env.HAPPIER_FEATURE_SUPPORTER__ENABLED;
        process.env.HAPPIER_FEATURE_SUPPORTER__ENABLED = "true";
        const headers = (token: string) => ({ authorization: `Bearer ${token}`, "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 });
        try {
            const name = findMcpToolNameForActionId(ACCOUNT_PLAN_GET_ACTION_ID);
            const callTool = (token: string, args: object) => app.inject({ method: "POST", url: "/mcp", headers: headers(token),
                payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } });
            const direct = await app.inject({ method: "GET", url: "/v1/account/plan", headers: headers(allowed.token) });
            expect(direct.statusCode, direct.body).toBe(200);
            expect(direct.json()).toMatchObject({ supporterRing: true });
            const remote = (await callTool(allowed.token, {})).json().result;
            expect(remote.isError).not.toBe(true);
            expect(JSON.parse(remote.content[0].text)).toEqual(direct.json());
            expect((await callTool(allowed.token, { accountId: other.id })).json().result.isError).toBe(true);
            expect((await callTool(denied.token, {})).json().result.isError).toBe(true);
            const refused = await app.inject({ method: "GET", url: "/v1/account/plan", headers: headers(denied.token) });
            expect(refused.statusCode, refused.body).toBe(403);
            expect(refused.json()).toMatchObject({ error: "credential_scope_denied" });
            const quota = await app.inject({ method: "GET", url: "/v1/account/plan?includeQuota=1", headers: headers(allowed.token) });
            expect(quota.statusCode, quota.body).toBe(403);
        } finally {
            if (previousSupporter === undefined) delete process.env.HAPPIER_FEATURE_SUPPORTER__ENABLED;
            else process.env.HAPPIER_FEATURE_SUPPORTER__ENABLED = previousSupporter;
            await app.close();
        }
    });

    it("returns the calling Account's exact writable Collection contract over HTTP and remote MCP", async () => {
        const actionId = PLUGIN_AVAILABILITY_INTENT_READ_ACTION_ID;
        const pluginId = "com.acme.availability";
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const other = await db.account.create({ data: { encryptionMode: "plain" } });
        const ref = { pluginId, collectionId: "items", schemaVersion: 33, contractDigest: "a".repeat(43) };
        for (const [accountId, writableRef] of [[account.id, ref], [other.id, { ...ref, schemaVersion: 32 }]] as const) {
            await db.accountPluginIntent.create({ data: { accountId, pluginId, desiredVersion: null,
                enabled: true, offlineUiHosting: "disabled", writableCollections: [writableRef] } });
        }
        const pat = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Availability parity"),
            grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] } }) });
        const denied = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Outside Availability scope"),
            grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ["projects.list"] } }) });
        const app = createTestApp();
        registerPluginAvailabilityRoutes(app);
        const headers = { authorization: `Bearer ${pat.token}`, "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 };
        const input = { pluginId, omitDeclarations: true };
        try {
            const direct = await app.inject({ method: "POST", url: PluginAvailabilityActionHttpPathsV1[actionId], headers, payload: input });
            expect(direct.statusCode, direct.body).toBe(200);
            expect(direct.json().intent.writableCollections).toEqual([ref]);
            const callTool = (args: object) => app.inject({ method: "POST", url: "/mcp", headers,
                payload: { jsonrpc: "2.0", id: 1, method: "tools/call",
                    params: { name: "account_plugins_availability_intent_read", arguments: args } } });
            const remote = await callTool(input);
            expect(remote.statusCode, remote.body).toBe(200);
            expect(JSON.parse(remote.json().result.content[0].text)).toEqual(direct.json());
            expect((await callTool({ ...input, accountId: other.id })).json().result.isError).toBe(true);
            const refused = await app.inject({ method: "POST", url: PluginAvailabilityActionHttpPathsV1[actionId],
                headers: { authorization: `Bearer ${denied.token}` }, payload: input });
            expect(refused.statusCode, refused.body).toBe(403);
            expect(refused.json()).toMatchObject({ error: "credential_scope_denied" });
        } finally {
            await app.close();
        }
    });

    describe("with Home Action routes and no connected Machine", () => {
        let app: AppFastify;
        let token: string;
        let io: Server;
        let accountId: string;

        beforeEach(async () => {
            const account = await db.account.create({ data: { encryptionMode: "plain" } });
            accountId = account.id;
            const pat = await auth.createApiToken({
                accountId: account.id,
                tokenId: crypto.randomUUID(),
                label: await preparePlainAccountApiTokenLabel(account.id, "Full PAT"),
            });
            token = pat.token;
            io = new Server();
            app = createTestApp(createExternalActionDaemonDispatcher({ io }));
            io.attach(app.server);
            registerSessionDeleteRoute(app);
            registerSessionListingRoutes(app);
            registerDiscussionRoutes(app);
            artifactsRoutes(app);
            registerWorkflowRunStorageRoutes(app);
            registerDeploymentRoutes(app);
            await app.ready();
        });

        afterEach(async () => {
            await io.close();
            await app.close();
        });

        async function call(actionId: string, input: Readonly<Record<string, unknown>>) {
            const response = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: { authorization: `Bearer ${token}` },
                payload: {
                    jsonrpc: "2.0",
                    id: 1,
                    method: "tools/call",
                    params: { name: findMcpToolNameForActionId(actionId), arguments: input },
                },
            });
            expect(response.statusCode).toBe(200);
            const { result } = response.json();
            return { isError: result.isError, value: JSON.parse(result.content[0].text) };
        }

        it("requires approval before looking up or deleting a Session", async () => {
            // No Session exists for this id. A refusal must come from admission, before the effect.
            expect(await call("session.delete", { sessionId: crypto.randomUUID() })).toMatchObject({
                isError: true,
                value: { errorCode: "approval_required" },
            });
        });

        it("applies the Account's MCP approval policy before Machine dispatch", async () => {
            await db.account.update({
                where: { id: accountId },
                data: { settings: JSON.stringify({ t: "plain", v: { actionsSettingsV1: {
                    v: 1, actions: { "session.open": { approvalRequiredSurfaces: ["mcp"] } },
                } } }) },
            });
            expect(await call("session.open", { sessionId: crypto.randomUUID() })).toMatchObject({
                isError: true,
                value: { errorCode: "approval_required" },
            });
        });

        it("lists the PAT Account's Sessions without a Machine", async () => {
            const other = await db.account.create({ data: { encryptionMode: "plain" } });
            const [own, foreign] = await Promise.all([accountId, other.id].map(ownerId => db.session.create({
                data: { accountId: ownerId, tag: crypto.randomUUID(), metadata: "{}", encryptionMode: "plain" },
            })));
            const result = await call("session.list", {});
            expect(result.isError).toBeUndefined();
            expect(result.value.sessions).toEqual([expect.objectContaining({ id: own!.id })]);
            expect(result.value.sessions).not.toContainEqual(expect.objectContaining({ id: foreign!.id }));
        });

        it("opens authorized plain Discussions without a Machine", async () => {
            const created = await createDiscussion({
                actorAccountId: accountId, authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: "present_user" }),
                request: {
                    creationLocalId: crypto.randomUUID(), titleContent: { t: "plain", v: { v: 1, title: "Test Discussion" } },
                    firstMessage: { localId: crypto.randomUUID(), mentionedAccountIds: [],
                        content: { t: "plain", v: { v: 1, parts: [{ t: "text", text: "First message" }] } } },
                },
            });
            if (!created.ok) throw new Error(created.error);
            expect(await call("discussion.list", {})).toMatchObject({
                value: { incomplete: false, discussions: [{ id: created.value.discussion.id, title: "Test Discussion" }] },
            });
        });

        it("keeps private approval artifacts behind their Action admission", async () => {
            expect(await call("artifact.list", { kind: APPROVAL_ARTIFACT_KINDS_V1.builtIn })).toMatchObject({
                isError: true,
                value: { errorCode: "artifact_kind_internal" },
            });
        });

        it.each([
            ["artifact.list", {}, "items"],
            ["workflow.run.list", {}, "runs"],
            ["deployments.environments.list", { serverId: "srv_mcp_test" }, "items"],
            ["action.spec.search", { query: "session", limit: 1 }, "actionSpecs"],
            ["action.spec.get", { id: "session.list", includeOutputSchema: false }, "actionSpec"],
        ] as const)("executes the Account read %s without a Machine", async (actionId, input, resultKey) => {
            const result = await call(actionId, input);
            expect(result.isError).toBeUndefined();
            expect(result.value).toHaveProperty(resultKey);
        });
    });

    it("serves public SEP-2127 server card at /.well-known/mcp/server-card.json and rejects GET /mcp with 405", async () => {
        const app = createTestApp();
        await app.ready();
        try {
            const cardResponse = await app.inject({
                method: "GET",
                url: "/.well-known/mcp/server-card.json",
                headers: { accept: "application/mcp-server-card+json", host: "home.happier.example" },
            });
            expect(cardResponse.statusCode).toBe(200);
            expect(cardResponse.headers["content-type"]).toContain("application/mcp-server-card+json");
            const card = cardResponse.json();
            expect(card).toMatchObject({
                $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
                description: expect.stringMatching(/^.{1,100}$/u),
                name: expect.stringMatching(/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/u),
                version: expect.any(String),
                remotes: [{
                    type: "streamable-http",
                    url: "http://home.happier.example/mcp",
                    supportedProtocolVersions: [
                        MCP_PROTOCOL_VERSION_2026_07_28,
                        MCP_PROTOCOL_VERSION_2025_11_25,
                    ],
                }],
            });
            const account = await db.account.create({ data: { encryptionMode: "plain" } });
            const token = await auth.createToken(account.id, undefined, {
                signIn: "new", kind: "account", authority: "present_user",
            });
            const discover = await app.inject({
                method: "POST",
                url: new URL(card.remotes[0].url).pathname,
                headers: {
                    authorization: `Bearer ${token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                    "mcp-method": "server/discover",
                },
                payload: {
                    jsonrpc: "2.0", id: 1, method: "server/discover",
                    params: { _meta: {
                        "io.modelcontextprotocol/protocolVersion": MCP_PROTOCOL_VERSION_2026_07_28,
                        "io.modelcontextprotocol/clientInfo": { name: "server-card-fixture", version: "1" },
                        "io.modelcontextprotocol/clientCapabilities": {},
                    } },
                },
            });
            expect(discover.statusCode, discover.body).toBe(200);
            expect(discover.json().result).toMatchObject({
                serverInfo: { name: card.name, version: card.version },
                supportedVersions: card.remotes[0].supportedProtocolVersions,
            });

            const getMcp = await app.inject({
                method: "GET",
                url: "/mcp",
            });
            expect(getMcp.statusCode).toBe(405);
            expect(getMcp.headers.allow).toBe("POST");
        } finally {
            await app.close();
        }
    });

    it("rejects unauthenticated and invalid Bearer tokens on POST /mcp with 401", async () => {
        const app = createTestApp();
        await app.ready();
        try {
            const missingAuth = await app.inject({
                method: "POST",
                url: "/mcp",
                payload: { jsonrpc: "2.0", id: 1, method: "server/discover" },
            });
            expect(missingAuth.statusCode).toBe(401);

            const invalidAuth = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: { authorization: "Bearer invalid-token-value" },
                payload: { jsonrpc: "2.0", id: 2, method: "server/discover" },
            });
            expect(invalidAuth.statusCode).toBe(401);
        } finally {
            await app.close();
        }
    });

    it("supports both 2025-11-25 initialize and 2026-07-28 stateless server/discover", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const pat = await auth.createApiToken({
            accountId: account.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Remote MCP"),
        });
        const app = createTestApp();
        await app.ready();
        try {
            const initResponse = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${pat.token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2025_11_25,
                },
                payload: {
                    jsonrpc: "2.0",
                    id: 1,
                    method: "initialize",
                    params: {
                        protocolVersion: MCP_PROTOCOL_VERSION_2025_11_25,
                        capabilities: {},
                        clientInfo: { name: "test-client-2025", version: "1.0.0" },
                    },
                },
            });
            expect(initResponse.statusCode).toBe(200);
            expect(initResponse.headers["mcp-protocol-version"]).toBe(MCP_PROTOCOL_VERSION_2025_11_25);
            expect(initResponse.json()).toMatchObject({
                jsonrpc: "2.0",
                id: 1,
                result: {
                    protocolVersion: MCP_PROTOCOL_VERSION_2025_11_25,
                    capabilities: { tools: expect.any(Object) },
                    serverInfo: { name: expect.any(String), version: expect.any(String) },
                },
            });

            const initializedNotification = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${pat.token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2025_11_25,
                },
                payload: {
                    jsonrpc: "2.0",
                    method: "notifications/initialized",
                },
            });
            expect(initializedNotification.statusCode).toBe(202);

            const discoverResponse = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${pat.token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: {
                    jsonrpc: "2.0",
                    id: 2,
                    method: "server/discover",
                },
            });
            expect(discoverResponse.statusCode).toBe(200);
            expect(discoverResponse.headers["mcp-protocol-version"]).toBe(MCP_PROTOCOL_VERSION_2026_07_28);
            const discoverJson = discoverResponse.json();
            expect(discoverJson.id).toBe(2);
            const parsedDiscover = McpServerDiscoverResultSchema.parse(discoverJson.result);
            expect(parsedDiscover.protocolVersion).toBe(MCP_PROTOCOL_VERSION_2026_07_28);
        } finally {
            await app.close();
        }
    });

    it("lists only standalone-eligible MCP actions with canonical safety annotations", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const pat = await auth.createApiToken({
            accountId: account.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Catalog"),
        });
        const app = createTestApp();
        await app.ready();
        try {
            const listResponse = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${pat.token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: {
                    jsonrpc: "2.0",
                    id: 10,
                    method: "tools/list",
                },
            });
            expect(listResponse.statusCode).toBe(200);
            const body = listResponse.json();
            const tools: Array<{
                name: string;
                description?: string;
                inputSchema: Record<string, unknown>;
                annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
            }> = body.result.tools;
            expect(tools.length).toBeGreaterThan(0);

            const actionIdByToolName = new Map(listActionSpecMcpToolBindings());
            for (const tool of tools) {
                const actionId = actionIdByToolName.get(tool.name);
                expect(actionId, `unknown tool ${tool.name}`).toBeDefined();
                const spec = getActionSpec(actionId!);
                expect(isActionExecutableFromStandaloneMcp(spec), spec.id).toBe(true);
                expect(spec.surfaces.mcp, spec.id).toBe(true);
                expect(PublicActionIdSchema.safeParse(spec.id).success, spec.id).toBe(true);
                expect(tool.inputSchema).toMatchObject({ type: "object" });
                expect(tool.annotations).toMatchObject({
                    readOnlyHint: spec.sideEffectClass === "none" || spec.sideEffectClass === "read",
                    destructiveHint: spec.safety === "danger",
                });
            }

            // Confirm no session-only non-root actions leak into tools/list.
            const nonStandaloneToolNames = listActionSpecMcpToolBindings()
                .filter(([, id]) => !isActionExecutableFromStandaloneMcp(getActionSpec(id)))
                .map(([name]) => name);
            const listedNames = new Set(tools.map((tool) => tool.name));
            for (const excludedName of nonStandaloneToolNames) {
                expect(listedNames.has(excludedName), excludedName).toBe(false);
            }
        } finally {
            await app.close();
        }
    });

    it("executes a real Action through ExternalActionDaemonDispatcher, enforces token scopes, and preserves typed approval_required", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const fullPat = await auth.createApiToken({
            accountId: account.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Full PAT"),
        });
        const scopedPat = await auth.createApiToken({
            accountId: account.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Scoped PAT"),
            grant: ApiTokenGrantV1Schema.parse({
                ...API_TOKEN_FULL_GRANT_V1,
                actions: { families: [], ids: ["projects.list"] },
                targets: null,
            }),
        });

        const dispatchedCalls: Array<{ actionId: string; accountId: string; input: unknown }> = [];
        const dispatch: ExternalActionDaemonDispatcher = async (req) => {
            dispatchedCalls.push({
                actionId: req.actionId,
                accountId: req.principal.accountId,
                input: req.envelope.v === 1 ? req.envelope.input : undefined,
            });
            if (req.actionId === "session.open") {
                return {
                    kind: "response",
                    prepared: prepareExternalActionResponseEnvelopeV1({
                        v: 1,
                        actionId: req.actionId,
                        requestId: req.envelope.requestId,
                        execution: {
                            ok: false,
                            errorCode: "approval_required",
                            error: "approval_required",
                            details: { approvalRequestId: "apr-123" },
                        },
                    }),
                };
            }
            return {
                kind: "response",
                prepared: prepareExternalActionResponseEnvelopeV1({
                    v: 1,
                    actionId: req.actionId,
                    requestId: req.envelope.requestId,
                    execution: {
                        ok: true,
                        result: req.actionId === "plugins.permissions.grants.list"
                            ? { grants: [], pendingRequests: [] }
                            : { projects: [{ id: "proj-1", name: "Happier" }] },
                    },
                }),
            };
        };

        const app = createTestApp(dispatch);
        await app.ready();
        try {
            const projectsListTool = findMcpToolNameForActionId("projects.list");
            const sessionOpenTool = findMcpToolNameForActionId("session.open");

            const okCall = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${fullPat.token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: {
                    jsonrpc: "2.0",
                    id: 20,
                    method: "tools/call",
                    params: {
                        name: projectsListTool,
                        arguments: {},
                    },
                },
            });
            expect(okCall.statusCode).toBe(200);
            const okBody = okCall.json();
            expect(okBody.result.isError).not.toBe(true);
            expect(JSON.parse(okBody.result.content[0].text)).toEqual({
                projects: [{ id: "proj-1", name: "Happier" }],
            });
            expect(dispatchedCalls).toHaveLength(1);
            expect(dispatchedCalls[0]).toMatchObject({
                actionId: "projects.list",
                accountId: account.id,
            });

            // Scoped token calling an ungranted Action fails closed before dispatch.
            const scopeDenied = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${scopedPat.token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: {
                    jsonrpc: "2.0",
                    id: 21,
                    method: "tools/call",
                    params: {
                        name: sessionOpenTool,
                        arguments: { sessionId: "sess-1" },
                    },
                },
            });
            expect(scopeDenied.statusCode).toBe(200);
            const scopeDeniedBody = scopeDenied.json();
            expect(scopeDeniedBody.result.isError).toBe(true);
            expect(JSON.parse(scopeDeniedBody.result.content[0].text)).toMatchObject({
                errorCode: "credential_scope_denied",
            });
            expect(dispatchedCalls).toHaveLength(1);

            // Typed approval_required refusal passes through unchanged.
            const approvalCall = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${fullPat.token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: {
                    jsonrpc: "2.0",
                    id: 22,
                    method: "tools/call",
                    params: {
                        name: sessionOpenTool,
                        arguments: { sessionId: "sess-1" },
                    },
                },
            });
            expect(approvalCall.statusCode).toBe(200);
            const approvalBody = approvalCall.json();
            expect(approvalBody.result.isError).toBe(true);
            expect(JSON.parse(approvalBody.result.content[0].text)).toMatchObject({
                errorCode: "approval_required",
                details: { approvalRequestId: "apr-123" },
            });

            const listPluginGrants = (token: string) => app.inject({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: {
                    jsonrpc: "2.0",
                    id: 23,
                    method: "tools/call",
                    params: { name: "plugins_permissions_grants_list", arguments: {} },
                },
            });
            const read = await listPluginGrants(fullPat.token);
            expect(read.json()).toMatchObject({
                result: { content: [{ type: "text" }] },
            });
            expect(JSON.parse(read.json().result.content[0].text)).toEqual({ grants: [], pendingRequests: [] });
            const refused = await listPluginGrants(scopedPat.token);
            expect(refused.json().result.isError).toBe(true);
            expect(JSON.parse(refused.json().result.content[0].text)).toMatchObject({ errorCode: "credential_scope_denied" });
        } finally {
            await app.close();
        }
    });

    it("serves Home catalog reads for E2EE Accounts and refuses protected reads and Session effects", async () => {
        const e2eeAccount = await db.account.create({
            data: {
                encryptionMode: "e2ee",
                ...createSignedAccountContentBinding(),
            },
        });
        const tokenId = crypto.randomUUID();
        const pat = await auth.createApiToken({
            accountId: e2eeAccount.id,
            tokenId,
            label: await prepareE2eeAccountApiTokenLabel(e2eeAccount.id, tokenId, "E2EE PAT"),
        });
        const dispatchSpy = vi.fn<ExternalActionDaemonDispatcher>();
        const app = createTestApp(dispatchSpy);
        await app.ready();
        try {
            const call = async (actionId: string, input: Record<string, unknown>) => {
                const response = await app.inject({
                    method: "POST",
                    url: "/mcp",
                    headers: {
                        authorization: `Bearer ${pat.token}`,
                        "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                    },
                    payload: {
                        jsonrpc: "2.0",
                        id: actionId,
                        method: "tools/call",
                        params: { name: findMcpToolNameForActionId(actionId), arguments: input },
                    },
                });
                expect(response.statusCode).toBe(200);
                const { result } = response.json();
                return { isError: result.isError, value: JSON.parse(result.content[0].text) };
            };

            expect(await call("action.spec.get", { id: "session.list", includeOutputSchema: false })).toEqual({
                isError: undefined,
                value: expect.objectContaining({ actionSpec: expect.objectContaining({ id: "session.list" }) }),
            });
            expect(await call("action.spec.search", { query: "session", limit: 1 })).toEqual({
                isError: undefined,
                value: { actionSpecs: [expect.objectContaining({ id: expect.any(String) })] },
            });
            for (const [actionId, input] of [
                ["session.list", {}],
                ["session.stop", { sessionId: "e2ee-session-1" }],
            ] as const) {
                expect(await call(actionId, input)).toMatchObject({
                    isError: true,
                    value: { errorCode: "e2ee_machine_required" },
                });
            }
            expect(dispatchSpy).not.toHaveBeenCalled();
        } finally {
            await app.close();
        }
    });

    it("preserves the native Home route's PAT authority decision for an E2EE Account", async () => {
        const account = await db.account.create({
            data: { encryptionMode: "e2ee", ...createSignedAccountContentBinding() },
        });
        const tokenId = crypto.randomUUID();
        const pat = await auth.createApiToken({
            accountId: account.id,
            tokenId,
            label: await prepareE2eeAccountApiTokenLabel(account.id, tokenId, "E2EE PAT"),
        });
        const app = createTestApp();
        registerSessionOrganizationRoutes(app);
        try {
            const response = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: { authorization: `Bearer ${pat.token}` },
                payload: {
                    jsonrpc: "2.0",
                    id: 31,
                    method: "tools/call",
                    params: { name: findMcpToolNameForActionId("session.sections.list"), arguments: {} },
                },
            });
            expect(response.statusCode).toBe(200);
            const { result } = response.json();
            expect(result.isError).toBe(true);
            expect(JSON.parse(result.content[0].text)).toMatchObject({
                errorCode: "present_user_required",
            });
        } finally {
            await app.close();
        }
    });

    it("refuses cross-Account resource access when Account B targets Account A's session", async () => {
        const accountA = await db.account.create({ data: { encryptionMode: "plain" } });
        const accountB = await db.account.create({ data: { encryptionMode: "plain" } });
        const sessionA = await db.session.create({
            data: {
                accountId: accountA.id,
                tag: crypto.randomUUID(),
                metadata: "{}",
                encryptionMode: "plain",
                active: true,
            },
        });
        const patB = await auth.createApiToken({
            accountId: accountB.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(accountB.id, "Account B PAT"),
        });

        const io = new Server();
        const realDispatcher = createExternalActionDaemonDispatcher({
            io,
            sessionPublisherPresence: createSessionPublisherPresence(),
        });
        const app = createTestApp(realDispatcher);
        io.attach(app.server);
        await app.ready();
        try {
            const sessionOpenTool = findMcpToolNameForActionId("session.open");
            const response = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${patB.token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: {
                    jsonrpc: "2.0",
                    id: 40,
                    method: "tools/call",
                    params: {
                        name: sessionOpenTool,
                        arguments: { sessionId: sessionA.id },
                    },
                },
            });
            expect(response.statusCode).toBe(200);
            const body = response.json();
            expect(body.result.isError).toBe(true);
            const parsedError = JSON.parse(body.result.content[0].text);
            expect(["target_unavailable", "credential_scope_denied", "source_access_denied"]).toContain(
                parsedError.errorCode,
            );
        } finally {
            await new Promise<void>((resolve) => {
                io.close(() => resolve());
            });
            await app.close();
        }
    });

    it("enforces immediate next-request 401 after API token revocation", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const tokenId = crypto.randomUUID();
        const pat = await auth.createApiToken({
            accountId: account.id,
            tokenId,
            label: await preparePlainAccountApiTokenLabel(account.id, "Revocable PAT"),
        });
        const app = createTestApp();
        await app.ready();
        try {
            const beforeRevoke = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${pat.token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: {
                    jsonrpc: "2.0",
                    id: 50,
                    method: "server/discover",
                },
            });
            expect(beforeRevoke.statusCode).toBe(200);

            const revoked = await auth.revokeApiToken({
                accountId: account.id,
                tokenId,
            });
            expect(revoked.revoked).toBe(true);

            const afterRevoke = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${pat.token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: {
                    jsonrpc: "2.0",
                    id: 51,
                    method: "server/discover",
                },
            });
            expect(afterRevoke.statusCode).toBe(401);
        } finally {
            await app.close();
        }
    });

    it("resolves nested Machine controller targets for O-MACH actions and enforces machine-scoped PAT grants", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineScopedPat = await auth.createApiToken({
            accountId: account.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Controller Scoped PAT"),
            grant: ApiTokenGrantV1Schema.parse({
                ...API_TOKEN_FULL_GRANT_V1,
                actions: {
                    families: [],
                    ids: ["machines.provisioners.check", "machines.managed.acquire"],
                },
                targets: {
                    machines: ["ctrl-allowed"],
                    sessions: [],
                },
            }),
        });

        const dispatchedCalls: Array<{
            actionId: string;
            target: unknown;
        }> = [];
        const dispatch: ExternalActionDaemonDispatcher = async (req) => {
            dispatchedCalls.push({
                actionId: req.actionId,
                target: req.envelope.target,
            });
            return {
                kind: "response",
                prepared: prepareExternalActionResponseEnvelopeV1({
                    v: 1,
                    actionId: req.actionId,
                    requestId: req.envelope.requestId,
                    execution: {
                        ok: true,
                        result: { ok: true },
                    },
                }),
            };
        };

        const app = createTestApp(dispatch);
        await app.ready();
        try {
            const provisionersCheckTool = findMcpToolNameForActionId("machines.provisioners.check");
            const managedAcquireTool = findMcpToolNameForActionId("machines.managed.acquire");

            const allowedCheck = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${machineScopedPat.token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: {
                    jsonrpc: "2.0",
                    id: 60,
                    method: "tools/call",
                    params: {
                        name: provisionersCheckTool,
                        arguments: {
                            homeId: "home-1",
                            controller: {
                                machineId: "ctrl-allowed",
                                installationId: "inst-allowed",
                            },
                            contribution: {
                                pluginId: "acme.compute",
                                localId: "cloud",
                            },
                        },
                    },
                },
            });
            expect(allowedCheck.statusCode).toBe(200);
            const allowedCheckBody = allowedCheck.json();
            expect(allowedCheckBody.result.isError, allowedCheckBody.result.content[0].text).not.toBe(true);
            expect(dispatchedCalls).toEqual([
                {
                    actionId: "machines.provisioners.check",
                    target: { kind: "machine", machineId: "ctrl-allowed" },
                },
            ]);

            const deniedCheck = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${machineScopedPat.token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: {
                    jsonrpc: "2.0",
                    id: 61,
                    method: "tools/call",
                    params: {
                        name: provisionersCheckTool,
                        arguments: {
                            homeId: "home-1",
                            controller: {
                                machineId: "ctrl-denied",
                                installationId: "inst-denied",
                            },
                            contribution: {
                                pluginId: "acme.compute",
                                localId: "cloud",
                            },
                        },
                    },
                },
            });
            expect(deniedCheck.statusCode).toBe(200);
            const deniedCheckBody = deniedCheck.json();
            expect(deniedCheckBody.result.isError).toBe(true);
            expect(JSON.parse(deniedCheckBody.result.content[0].text)).toMatchObject({
                errorCode: "credential_scope_denied",
            });
            expect(dispatchedCalls).toHaveLength(1);

            const allowedAcquire = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${machineScopedPat.token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: {
                    jsonrpc: "2.0",
                    id: 62,
                    method: "tools/call",
                    params: {
                        name: managedAcquireTool,
                        arguments: {
                            selection: { kind: "preset", homeId: "home-1", id: "preset-1", revision: 1 },
                            controller: {
                                machineId: "ctrl-allowed",
                                installationId: "inst-allowed",
                            },
                        },
                    },
                },
            });
            expect(allowedAcquire.statusCode).toBe(200);
            const allowedAcquireBody = allowedAcquire.json();
            expect(allowedAcquireBody.result.isError).toBe(true);
            const approvalPayload = JSON.parse(allowedAcquireBody.result.content[0].text) as {
                errorCode: string;
                details?: { artifactId?: string; approvalRequestId?: string };
            };
            expect(approvalPayload).toMatchObject({
                errorCode: "approval_required",
            });
            const artifactId = approvalPayload.details?.artifactId;
            expect(typeof artifactId).toBe("string");
            const artifactRow = await db.artifact.findUniqueOrThrow({
                where: { id: artifactId! },
                select: { body: true, dataEncryptionKey: true },
            });
            const { ApprovalRequestV2Schema } = await import("@happier-dev/protocol/approvals/approvalRequestV1");
            const { resolveApprovalExecutor } = await import("@happier-dev/protocol/approvals/resolveApprovalExecutor");
            const { decodePlainArtifactStoredContent } = await import("@happier-dev/protocol");
            const { openArtifactStoredContentBytes } = await import("@/app/artifacts/artifactStoredContent");
            const openedBody = openArtifactStoredContentBytes({
                accountId: account.id,
                artifactId: artifactId!,
                mode: "plain",
                field: "body",
                dataEncryptionKey: artifactRow.dataEncryptionKey,
                content: artifactRow.body,
            });
            expect(openedBody).not.toBeNull();
            const storedApproval = ApprovalRequestV2Schema.parse(
                decodePlainArtifactStoredContent(openedBody!),
            );
            expect(storedApproval.v).toBe(2);
            expect(storedApproval.executionOriginV1).toMatchObject({
                surface: "mcp",
                accountId: account.id,
                principalId: account.id,
                credentialId: machineScopedPat.tokenId,
            });
            const executor = resolveApprovalExecutor(storedApproval);
            expect(executor).not.toEqual({ kind: "unavailable", reason: "legacy_request" });
            expect(dispatchedCalls).toHaveLength(1);
        } finally {
            await app.close();
        }
    });
});
