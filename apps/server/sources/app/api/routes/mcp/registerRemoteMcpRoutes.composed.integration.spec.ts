import Fastify from "fastify";
import { once } from "node:events";
import { createHash, randomBytes } from "node:crypto";
import { Server } from "socket.io";
import { io as connectSocket } from "socket.io-client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";
import { remoteMcpTestRequest } from "./remoteMcpTestWire";

import { API_TOKEN_FULL_GRANT_V1, decodeBase64, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol";
import { ACCOUNT_PLAN_GET_ACTION_ID, SESSION_PERMISSION_RESPOND_ACTION_ID_V1, SESSION_STATUS_GET_ACTION_ID_V1, SESSION_USER_ACTION_ANSWER_ACTION_ID_V1, WORKFLOW_DEFINITION_CREATE_ACTION_ID_V1, WORKFLOW_DEFINITION_GET_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from "@happier-dev/protocol/actions/actionIds";
import { ACTION_EXECUTE_TOOL_NAME } from "@happier-dev/protocol/actions/actionInvokeInput";
import { ActionsSettingsV1Schema } from "@happier-dev/protocol/actions/actionSettings";
import { RPC_METHODS } from "@happier-dev/protocol/rpc/methods";
import { projectSessionAccessCapabilitiesV1 } from "@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1";
import type { AgentState } from "@happier-dev/session-core/state";
import { findSessionStatusPendingRequestIndex, listPendingRequests, projectSessionStatusPendingRequestsV1 } from "@happier-dev/session-core/pending";
import { buildSessionUserActionAnswerMap, buildSessionPermissionRespondRpcParamsV1 } from "@happier-dev/protocol/sessions/permissions/respondRpcParamsV1";
import { DISCUSSION_HTTP_PATHS_V1 } from "@happier-dev/protocol/discussions/api";
import { APPROVAL_ARTIFACT_KINDS_V1 } from "@happier-dev/protocol/approvals/approvalArtifactKindV1";
import { ApiTokenGrantV1Schema, isActionWithheldFromApiTokensV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import { normalizeAccountFollowNotificationChoiceV1 } from "@happier-dev/protocol/sessions/follow/accountFollow";
import { PLUGIN_AVAILABILITY_INTENT_READ_ACTION_ID, PluginAvailabilityActionHttpPathsV1 } from "@happier-dev/protocol/plugins/availability/actions";
import { getActionSpec, listActionSpecMcpToolBindings, listDefaultDirectMcpToolActionIds, PublicActionIdSchema } from "@happier-dev/protocol/actions/actionSpecs";
import { isActionExecutableFromStandaloneMcp } from "@happier-dev/protocol/actions/actionToolExposure";
import { createActionExecutor, createWorkflowDefinitionActions, ExternalActionDaemonDispatchRequestSchema, normalizeWorkflowActionThrownError, prepareExternalActionResponseEnvelopeV1, type WorkflowDefinitionArtifactOperations } from "@happier-dev/protocol/actions";
import { WorkflowDefinitionCreateRequestV1Schema } from "@happier-dev/protocol/workflows/actionsV1";
import { SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS, SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from "@happier-dev/protocol/socketRpc";
import {
    MCP_PROTOCOL_VERSION_2025_11_25,
    MCP_PROTOCOL_VERSION_2026_07_28,
    MCP_SERVER_INFO_META_KEY,
} from "@happier-dev/protocol/mcp/protocol2026V1";

import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/storage/artifactStoredContent";
import { prepareReviewVerdictTransportInputV1, ReviewHumanActionStateV1Schema, ReviewHumanStateV1Schema } from "@happier-dev/protocol/reviews/reviewHumanV1";

import { encodeBase64 as encodeCliBase64, encryptWithDataKey } from "../../../../../../cli/src/api/encryption";
import { createRpcHandlerManager } from "../../../../../../cli/src/api/rpc/RpcHandlerManager";
import { computeExternalActionSocketRpcRequestDigestV1 } from "@happier-dev/protocol/actions/externalActionExecutionAuthorization";
import { BasePermissionHandler } from "../../../../../../cli/src/agent/permissions/BasePermissionHandler";
import { createMutableApiSessionClientFixture } from "../../../../../../cli/src/testkit/backends/sessionFixtures";
import { createEmptyActionAutomationPort } from "../../../../../../cli/src/testkit/actionTransportDeps";
import { setArtifactAccessGrantInTx } from "@/app/artifacts/artifactAccessService";
import { registerReviewHumanRoutes } from "@/app/reviews/reviewHumanRoutes";
import { inTx } from "@/storage/inTx";
import { makeShareEligibleForTest } from "@/testkit/shareEligibility.testkit";
import { registerWorkflowRunStorageRoutes } from "@/app/api/routes/automations/registerWorkflowRunStorageRoutes";
import { registerExternalActionRoutes } from "@/app/api/routes/actions/registerExternalActionRoutes";
import { registerSessionArchiveRoutes } from "@/app/api/routes/session/registerSessionArchiveRoutes";
import { artifactsRoutes } from "@/app/api/routes/artifacts/artifactsRoutes";
import { registerDeploymentRoutes } from "@/app/api/routes/deployments/deploymentRoutes";
import { registerDiscussionRoutes } from "@/app/api/routes/discussions/registerDiscussionRoutes";
import { registerSessionFollowSourceRoutes } from "@/app/api/routes/session/registerSessionFollowSourceRoutes";
import { registerSessionFollowRoutes } from "@/app/api/routes/session/registerSessionFollowRoutes";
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
    EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1,
    type ExternalActionDaemonDispatcher,
} from "@/app/api/socket/externalActionDispatcher";
import { buildRpcMethodRoom } from "@/app/api/socket/rpc/rpcMethodRoom";
import { currentAccountStoredContentCompatibilityHeaders, qualifyCurrentAccountStoredContentSocket } from "@/app/api/testkit/accountStoredContentCompatibility";
import { createSessionPublisherPresence } from "@/app/presence/sessionPublisherPresence";
import { createDiscussion } from "@/app/discussions/mutations";
import { eventRouter } from "@/app/events/eventRouter";
import { readSessionAccessAuthenticationFromRequest } from "@/app/session/access/sessionAccessAuthentication";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";
import {
    prepareCurrentE2eeAccountApiTokenLabel,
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
            const callTool = (token: string, args: object) => app.inject(remoteMcpTestRequest({ method: "POST", url: "/mcp", headers: headers(token),
                payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } }));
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
            const callTool = (args: object) => app.inject(remoteMcpTestRequest({ method: "POST", url: "/mcp", headers,
                payload: { jsonrpc: "2.0", id: 1, method: "tools/call",
                    params: { name: "account_plugins_availability_intent_read", arguments: args } } }));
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
        let dispatch: ReturnType<typeof vi.fn<ExternalActionDaemonDispatcher>>;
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
            dispatch = vi.fn(createExternalActionDaemonDispatcher({ io }));
            app = createTestApp(dispatch);
            io.attach(app.server);
            registerSessionDeleteRoute(app);
            registerSessionFollowRoutes(app);
            registerSessionFollowSourceRoutes(app);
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
            const response = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: { authorization: `Bearer ${token}` },
                payload: {
                    jsonrpc: "2.0",
                    id: 1,
                    method: "tools/call",
                    params: { name: findMcpToolNameForActionId(actionId), arguments: input },
                },
            }));
            expect(response.statusCode).toBe(200);
            const { result } = response.json();
            return { isError: result.isError, value: JSON.parse(result.content[0].text) };
        }

        it("requires approval before looking up or deleting a Session", async () => {
            // No Session exists for this id. A refusal must come from admission, before the effect.
            const response = await call("session.delete", { sessionId: crypto.randomUUID() });
            expect(response).toMatchObject({
                isError: true,
                value: { errorCode: "approval_required", details: {
                    approvalRequestId: expect.any(String), artifactId: expect.any(String), status: "open",
                } },
            });
            expect(response.value.details.approvalRequestId).toBe(response.value.details.artifactId);
        });

        it("leaves Machine approval policy to the receiver when the target is unavailable", async () => {
            await db.account.update({
                where: { id: accountId },
                data: { settings: JSON.stringify({ t: "plain", v: { actionsSettingsV1: {
                    v: 1, actions: { "session.open": { approvalRequiredSurfaces: ["mcp"] } },
                } } }) },
            });
            expect(await call("session.open", { sessionId: crypto.randomUUID() })).toMatchObject({
                isError: true,
                value: { errorCode: "target_unavailable" },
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

        it("paginates Sessions in activity order even when an older Session is pinned", async () => {
            const [older, newer] = await Promise.all([1000, 2000].map(activity => db.session.create({
                data: { accountId, tag: crypto.randomUUID(), metadata: "{}", encryptionMode: "plain",
                    meaningfulActivityAt: new Date(activity) },
            })));
            await db.sessionPin.create({ data: { accountId, sessionId: older!.id } });

            const first = await call("session.list", { limit: 1 });
            expect(first).toMatchObject({ value: {
                sessions: [expect.objectContaining({ id: newer!.id })], hasNext: true, nextCursor: expect.any(String),
            } });
            expect(await call("session.list", { limit: 1, cursor: first.value.nextCursor })).toMatchObject({ value: {
                sessions: [expect.objectContaining({ id: older!.id })], hasNext: false,
            } });
        });

        it("lists exactly the Sessions a limited connection was given", async () => {
            const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId, installationId: crypto.randomUUID(),
                metadata: encodePlainMachineStoredContent({ host: "own", platform: "linux", happyCliVersion: "test", homeDir: "/home/own", happyHomeDir: "/home/own/.happier" }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, "base64"), metadataVersion: 1 } });
            // Newest first. The one that was not given is the newest, is pinned and waits for its person.
            const [withheld, second, first, held] = await Promise.all([4000, 3000, 2000, 1000].map((activity, index) => db.session.create({
                data: { accountId, tag: crypto.randomUUID(), metadata: "{}", encryptionMode: "plain", meaningfulActivityAt: new Date(activity),
                    ...(index === 0 ? { pendingPermissionRequestCount: 1, pendingRequestObservedAt: new Date() } : {}) } })));
            await db.sessionPin.create({ data: { accountId, sessionId: withheld!.id } });
            await db.accessKey.create({ data: { accountId, machineId: machine.id, sessionId: held!.id, data: "opaque" } });
            await db.session.update({ where: { id: held!.id }, data: { runtimeMachineTarget: { homeId: "srv_mcp_test", accountId,
                sessionId: held!.id, machineId: machine.id, installationId: machine.installationId! } } });
            const targets = { sessions: [first!.id, second!.id], machines: [machine.id] };
            const connect = async (actionIds: string[], limits: object = targets) => {
                token = (await auth.createApiToken({ accountId, tokenId: crypto.randomUUID(),
                    label: await preparePlainAccountApiTokenLabel(accountId, "Limited"),
                    grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: actionIds }, targets: limits }) })).token;
            };
            const list = async () => {
                const seen: string[] = [];
                for (let cursor: string | undefined; ;) {
                    const page = await call("session.list", { limit: 1, ...(cursor ? { cursor } : {}) });
                    expect(page.isError, JSON.stringify(page.value)).toBeUndefined();
                    seen.push(...page.value.sessions.map((session: { id: string }) => session.id));
                    if (!page.value.hasNext) return seen;
                    cursor = page.value.nextCursor;
                }
            };
            await connect(["session.list", "artifact.list"]);
            expect(await list()).toEqual([second!.id, first!.id, held!.id]);
            // Other collections keep their rule.
            expect(await call("artifact.list", {})).toMatchObject({ isError: true, value: { reason: "target_required" } });
            await db.session.delete({ where: { id: second!.id } });
            await db.machine.update({ where: { id: machine.id }, data: { revokedAt: new Date() } });
            expect(await list()).toEqual([first!.id]);
            await connect(["session.list"], { sessions: [first!.id], machines: [] });
            expect(await list()).toEqual([first!.id]);
            await connect(["machines.list"]);
            expect(await call("session.list", {})).toMatchObject({ isError: true, value: { errorCode: "credential_scope_denied", reason: "action_not_granted" } });
            expect(dispatch).not.toHaveBeenCalled();
            await db.accessKey.deleteMany();
        });

        it("says why a list that needs a computer wasn't read", async () => {
            const connect = async (targets: object | null) => {
                token = (await auth.createApiToken({ accountId, tokenId: crypto.randomUUID(), label: await preparePlainAccountApiTokenLabel(accountId, "Lists"),
                    grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ["secrets.list", "workflow.trigger.list"] }, targets }) })).token;
            };
            dispatch.mockResolvedValue({ kind: "placement_error", code: "target_required" });
            // Nothing is out of its reach: it only has to say which computer.
            await connect(null);
            expect(await call("secrets.list", {})).toMatchObject({ isError: true, value: { errorCode: "target_required", retryWith: "machineId" } });
            for (const targets of [{ sessions: [], machines: ["given", "second"] }, { sessions: ["any"], machines: [] }]) {
                await connect(targets);
                for (const [actionId, input] of [["secrets.list", {}], ["workflow.trigger.list", { scope: "account_all" }]] as const) {
                    expect.soft(await call(actionId, input), actionId).toMatchObject({ isError: true, value: { errorCode: "credential_scope_denied",
                        message: "This connection is not allowed to use that Action. You can change its access in Settings, API tokens." } });
                }
            }
        });

        it("asks one of the given computers for a limited connection's List machines", async () => {
            const [given, second, other] = await Promise.all([1000, 2000, 3000].map(at => db.machine.create({ data: { id: crypto.randomUUID(), accountId,
                installationId: crypto.randomUUID(), metadata: "opaque", active: true, lastActiveAt: new Date(at),
                operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } })));
            const connect = async (targets: object | null) => {
                token = (await auth.createApiToken({ accountId, tokenId: crypto.randomUUID(), label: await preparePlainAccountApiTokenLabel(accountId, "Limited"),
                    grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ["machines.list"] }, targets }) })).token;
            };
            dispatch.mockResolvedValue({ kind: "placement_error", code: "target_unavailable" });
            await connect({ sessions: [], machines: [given!.id, second!.id] });
            await call("machines.list", {});
            expect(dispatch.mock.calls.map(([request]) => request.envelope.target)).toEqual([{ kind: "machine", machineId: second!.id }]);
            await db.machine.updateMany({ where: { id: { in: [given!.id, second!.id] } }, data: { active: false } });
            expect(await call("machines.list", {})).toMatchObject({ isError: true, value: { errorCode: "target_unavailable" } });
            await connect({ sessions: ["any"], machines: [] });
            expect(await call("machines.list", {})).toMatchObject({ isError: true, value: { errorCode: "credential_scope_denied", reason: "target_required",
                message: "This connection is not allowed to use that Action. You can change its access in Settings, API tokens." } });
            expect(dispatch).toHaveBeenCalledOnce();
            expect(other!.active).toBe(true);
        });

        it("lists plain Discussions over HTTP and MCP when Conversations are available", async () => {
            const created = await createDiscussion({
                actorAccountId: accountId, authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: "present_user" }),
                request: {
                    creationLocalId: crypto.randomUUID(), titleContent: { t: "plain", v: { v: 1, title: "Test Discussion" } },
                    firstMessage: { localId: crypto.randomUUID(), mentionedAccountIds: [],
                        content: { t: "plain", v: { v: 1, parts: [{ t: "text", text: "First message" }] } } },
                },
            });
            if (!created.ok) throw new Error(created.error);
            const listDirectly = () => app.inject({ method: "GET", url: DISCUSSION_HTTP_PATHS_V1.collection,
                headers: { authorization: `Bearer ${token}` } });
            const listed = await listDirectly();
            expect(listed.statusCode).toBe(200);
            expect(listed.json()).toMatchObject({ discussions: [{ id: created.value.discussion.id }] });
            expect(await call("discussion.list", {})).toMatchObject({
                value: { incomplete: false, discussions: [{ id: created.value.discussion.id, title: "Test Discussion" }] },
            });

            vi.stubEnv("HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED", "0");
            try {
                const unavailable = await listDirectly();
                expect(unavailable.statusCode).toBe(404);
                expect(unavailable.json()).toEqual({ error: "discussions_unavailable" });
                expect(await call("discussion.list", {})).toMatchObject({
                    isError: true, value: { errorCode: "discussions_unavailable" },
                });
            } finally {
                vi.unstubAllEnvs();
            }
        });

        it("reads and changes Follow defaults on the admitted Account with no Machine", async () => {
            vi.stubEnv("HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED", "1");
            try {
                const defaults = { assigned: true, direct: false, team: false, group: false };
                const updated = { ...defaults, direct: true };
                expect(await call("follow.preferences.get", {})).toMatchObject({ isError: undefined, value: defaults });
                expect(await call("follow.preferences.set", updated)).toMatchObject({ isError: undefined, value: updated });
                expect(await call("follow.preferences.get", {})).toMatchObject({ isError: undefined, value: updated });
                expect(dispatch).not.toHaveBeenCalled();
            } finally {
                vi.unstubAllEnvs();
            }
        });

        it("serves personal Follow lists and delivery mutes to a token limited to them", async () => {
            vi.stubEnv("HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED", "1");
            try {
                const session = await db.session.create({
                    data: { accountId, tag: crypto.randomUUID(), metadata: "{}", encryptionMode: "plain" },
                });
                token = (await auth.createApiToken({
                    accountId, tokenId: crypto.randomUUID(),
                    label: await preparePlainAccountApiTokenLabel(accountId, "Personal Follow"),
                    grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, followsApprovalSettings: true, actions: {
                        families: [], ids: ["follow.list", "session.delivery.mute.list", "session.delivery.mute.set", "session.delivery.mute.remove"],
                    } }),
                })).token;
                const receiver = { kind: "account" };
                const scope = { kind: "sender_session", sessionId: session.id };
                expect(await call("follow.list", { direction: "following", receiver, source: { kind: "session", sessionId: session.id } }))
                    .toMatchObject({ isError: undefined, value: { follows: [], coverage: "complete" } });
                expect(await call("session.delivery.mute.set", { receiver, scope })).toMatchObject({ isError: undefined, value: { changed: true } });
                expect(await call("session.delivery.mute.list", { receiver })).toMatchObject({ isError: undefined, value: { scopes: [scope] } });
                expect(await call("session.delivery.mute.remove", { receiver, scope })).toMatchObject({ isError: undefined, value: { changed: true } });
                expect(await call("follow.get", { receiver, source: { kind: "session", sessionId: session.id } })).toMatchObject({ isError: true });
                expect(dispatch).not.toHaveBeenCalled();
            } finally {
                vi.unstubAllEnvs();
            }
        });

        it("reads Follow and delivery mutes only for the PAT's granted Session", async () => {
            vi.stubEnv("HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED", "1");
            try {
                const session = await db.session.create({
                    data: { accountId, tag: crypto.randomUUID(), metadata: "{}", encryptionMode: "plain" },
                });
                const other = await db.session.create({
                    data: { accountId, tag: crypto.randomUUID(), metadata: "{}", encryptionMode: "plain" },
                });
                token = (await auth.createApiToken({
                    accountId, tokenId: crypto.randomUUID(),
                    label: await preparePlainAccountApiTokenLabel(accountId, "One Session Follow"),
                    grant: ApiTokenGrantV1Schema.parse({
                        ...API_TOKEN_FULL_GRANT_V1,
                        targets: { sessions: [session.id], machines: [] },
                        actions: { families: [], ids: ["follow.list", "session.delivery.mute.list"] },
                    }),
                })).token;
                const receiver = (sessionId: string) => ({ kind: "session", sessionId });
                expect.soft(await call("follow.list", { direction: "following", receiver: receiver(session.id) }))
                    .toMatchObject({ isError: undefined, value: { follows: [], sources: [], rules: [], coverage: "partial" } });
                expect.soft(await call("follow.list", { direction: "followers", source: receiver(session.id) }))
                    .toMatchObject({ isError: undefined, value: { peopleCount: 0 } });
                expect.soft(await call("session.delivery.mute.list", { receiver: receiver(session.id) }))
                    .toMatchObject({ isError: undefined, value: { scopes: [] } });
                const denied = (reason: string) => ({ isError: true, value: { errorCode: "credential_scope_denied", reason } });
                expect.soft(await call("follow.list", { direction: "following", receiver: receiver(other.id) })).toMatchObject(denied("target_not_granted"));
                expect.soft(await call("follow.list", { direction: "followers", source: receiver(other.id) })).toMatchObject(denied("target_not_granted"));
                expect.soft(await call("session.delivery.mute.list", { receiver: receiver(other.id) })).toMatchObject(denied("target_not_granted"));
                expect.soft(await call("follow.list", { direction: "following", receiver: { kind: "account" } })).toMatchObject(denied("target_required"));
                expect.soft(await call("session.delivery.mute.list", { receiver: { kind: "account" } })).toMatchObject(denied("target_required"));
                expect(dispatch).not.toHaveBeenCalled();
            } finally {
                vi.unstubAllEnvs();
            }
        });

        it("requires a signed-in device to list documents returned for selected leads", async () => {
            expect(await call("artifact.list", { returned: { sessionIds: ["chosen-lead"] } })).toMatchObject({
                isError: true,
                value: { errorCode: "client_required" },
            });
            expect(dispatch).not.toHaveBeenCalled();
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
            const discover = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: new URL(card.remotes[0].url).pathname,
                headers: {
                    authorization: `Bearer ${token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: {
                    jsonrpc: "2.0", id: 1, method: "server/discover",
                },
            }));
            expect(discover.statusCode, discover.body).toBe(200);
            expect(discover.json().result).toMatchObject({
                _meta: { [MCP_SERVER_INFO_META_KEY]: { name: card.name, version: card.version } },
                supportedVersions: [MCP_PROTOCOL_VERSION_2026_07_28],
            });

            const getMcp = await app.inject({
                method: "GET",
                url: "/mcp",
            });
            expect(getMcp.statusCode).toBe(405);
            expect(getMcp.headers.allow).toBe("POST");
            const deleteMcp = await app.inject({ method: "DELETE", url: "/mcp" });
            expect(deleteMcp.statusCode).toBe(405);
            expect(deleteMcp.headers.allow).toBe("POST");
        } finally {
            await app.close();
        }
    });

    it("rejects unauthenticated and invalid Bearer tokens on POST /mcp with 401", async () => {
        const app = createTestApp();
        await app.ready();
        try {
            const missingAuth = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                payload: { jsonrpc: "2.0", id: 1, method: "server/discover" },
            }));
            expect(missingAuth.statusCode).toBe(401);

            const invalidAuth = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: { authorization: "Bearer invalid-token-value" },
                payload: { jsonrpc: "2.0", id: 2, method: "server/discover" },
            }));
            expect(invalidAuth.statusCode).toBe(401);
        } finally {
            await app.close();
        }
    });

    describe("Home MCP tool discovery", () => {
        async function createCatalogProbe(encryptionMode: "plain" | "e2ee" = "plain") {
            const account = await db.account.create({ data: { encryptionMode } });
            const app = createTestApp();
            registerSessionOrganizationRoutes(app);
            const authorization = `Bearer ${await auth.createToken(account.id, undefined, { signIn: "new", kind: "account", authority: "present_user" })}`;
            const request = async (method: string, params = {}, bearer = authorization) => {
                const response = await app.inject(remoteMcpTestRequest({
                    method: "POST", url: "/mcp",
                    headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: bearer },
                    payload: { jsonrpc: "2.0", id: 1, method, params },
                }));
                expect(response.statusCode).toBe(200);
                expect(response.json().error).toBeUndefined();
                return response.json().result;
            };
            return { account, app, request };
        }

        it("lists the shared defaults, honors current plain settings and keeps query discovery", async () => {
            const { account, app, request } = await createCatalogProbe();
            try {
                const first = await request("tools/list");
                const directNames = listDefaultDirectMcpToolActionIds("mcp")
                    .filter(id => getActionSpec(id).surfaces.mcp)
                    .map(findMcpToolNameForActionId);
                expect.soft(first.tools.map((tool: { name: string }) => tool.name).sort())
                    .toEqual(["action_execute", "session_request_show", ...directNames].sort());
                for (const name of ["session_status_get", "session_transcript_get", "session_wait_idle", "machines_list", "projects_list"]) {
                    expect.soft(first.tools).toContainEqual(expect.objectContaining({ name,
                        annotations: expect.objectContaining({ readOnlyHint: true }) }));
                }

                const promotedName = findMcpToolNameForActionId("session.folders.list");
                await db.account.update({ where: { id: account.id }, data: { settings: JSON.stringify({ t: "plain",
                    v: { actionsSettingsV1: { v: 1, actions: {
                        "session.folders.list": { toolExposureModes: { mcp: "direct" } },
                        "session.list": { toolExposureModes: { mcp: "discoverable_only" } },
                    } } } }) } });
                const changed = await request("tools/list");
                expect.soft(changed.tools).toContainEqual(expect.objectContaining({ name: promotedName }));
                expect.soft(changed.tools).not.toContainEqual(expect.objectContaining({ name: "session_list" }));
                const searched = await request("tools/list", { query: "session_list", compact: true });
                expect(searched.tools).toContainEqual(expect.objectContaining({ name: "session_list" }));
            } finally {
                await app.close();
            }
        });

        it("uses the defaults when Account settings are encrypted", async () => {
            const { account, app, request } = await createCatalogProbe("e2ee");
            try {
                await db.account.update({ where: { id: account.id }, data: { settings: "opaque-encrypted-settings" } });
                const listed = await request("tools/list");
                const directNames = listDefaultDirectMcpToolActionIds("mcp")
                    .filter(id => getActionSpec(id).surfaces.mcp)
                    .map(findMcpToolNameForActionId);
                expect(listed.tools.map((tool: { name: string }) => tool.name).sort())
                    .toEqual(["action_execute", "session_request_show", ...directNames].sort());
            } finally {
                await app.close();
            }
        });

        it("finds deployment Actions on a token bound to an Environment", async () => {
            const { account, app, request } = await createCatalogProbe();
            try {
                const pat = await auth.createApiToken({
                    accountId: account.id, tokenId: crypto.randomUUID(),
                    label: await preparePlainAccountApiTokenLabel(account.id, "Environment catalog"),
                    grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
                        actions: { families: [], ids: ["deployments.deploy"] },
                        targets: { sessions: [], machines: [], environments: ["staging"] } }),
                });
                const bearer = `Bearer ${pat.token}`;
                const name = findMcpToolNameForActionId("deployments.deploy");
                const queried = await request("tools/list", { query: name, compact: true }, bearer);
                expect(queried.tools).toContainEqual(expect.objectContaining({ name }));
                const described = await request("tools/call", {
                    name: "action_spec_get", arguments: { id: "deployments.deploy" },
                }, bearer);
                expect(JSON.parse(described.content[0].text).actionSpec.id).toBe("deployments.deploy");
            } finally {
                await app.close();
            }
        });

        it("keeps a granted Session read that needs its target and hides ungranted Actions in discovery", async () => {
            const { account, app, request } = await createCatalogProbe();
            try {
                const session = await db.session.create({ data: {
                    accountId: account.id, tag: crypto.randomUUID(), encryptionMode: "plain", metadata: "{}",
                } });
                const pat = await auth.createApiToken({
                    accountId: account.id, tokenId: crypto.randomUUID(),
                    label: await preparePlainAccountApiTokenLabel(account.id, "Session catalog"),
                    grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
                        actions: { families: [], ids: ["session.status.get"] },
                        targets: { sessions: [session.id], machines: [] } }),
                });
                const bearer = `Bearer ${pat.token}`;
                const listed = await request("tools/list", {}, bearer);
                expect.soft(listed.tools).toContainEqual(expect.objectContaining({ name: "session_status_get" }));
                expect.soft(listed.tools).not.toContainEqual(expect.objectContaining({ name: "session_message_send" }));
                const queried = await request("tools/list", { query: "session" }, bearer);
                expect.soft(queried.tools).toContainEqual(expect.objectContaining({ name: "session_status_get" }));
                expect.soft(queried.tools).not.toContainEqual(expect.objectContaining({ name: "session_message_send" }));
                const call = async (name: string, args: object) => {
                    const result = await request("tools/call", { name, arguments: args }, bearer);
                    return { ...result, value: JSON.parse(result.content[0].text) };
                };
                expect((await call("action_spec_search", { query: "session.status.get" })).value.actionSpecs)
                    .toContainEqual(expect.objectContaining({ id: "session.status.get" }));
                expect((await call("action_spec_search", { query: "session.message.send" })).value.actionSpecs)
                    .not.toContainEqual(expect.objectContaining({ id: "session.message.send" }));
                expect(await call("action_spec_get", { id: "session.status.get" })).not.toHaveProperty("isError", true);
                expect(await call("action_spec_get", { id: "session.message.send" }))
                    .toMatchObject({ isError: true, value: { errorCode: "credential_scope_denied" } });
            } finally {
                await app.close();
            }
        });

        it.each(["Home MCP", "stdio MCP Action HTTP", "API Action HTTP"])("uses the same Session grant for tools, Action search and specs through %s", async (entry) => {
            const { account, app, request } = await createCatalogProbe();
            try {
                if (entry !== "Home MCP") registerExternalActionRoutes(app, { dispatch: async () => { throw new Error("Unexpected Machine dispatch for a Home catalog read"); } });
                const session = await db.session.create({ data: {
                    accountId: account.id, tag: crypto.randomUUID(), encryptionMode: "plain", metadata: "{}",
                } });
                const mint = async (grant: Parameters<typeof auth.createApiToken>[0]["grant"]) => {
                    const { token } = await auth.createApiToken({
                        accountId: account.id, tokenId: crypto.randomUUID(),
                        label: await preparePlainAccountApiTokenLabel(account.id, "Scoped Action discovery"),
                        grant,
                    });
                    return `Bearer ${token}`;
                };
                const limits = ApiTokenGrantV1Schema.parse({
                    ...API_TOKEN_FULL_GRANT_V1,
                    approve: true,
                    actions: { families: [], ids: ["projects.list", "account.apiTokens.list", "follow.list", "session.status.get"] },
                    targets: { sessions: [session.id], machines: [] },
                });
                const scoped = await mint(limits);
                const cannotDecide = await mint({ ...limits, approve: false });
                const full = await mint(API_TOKEN_FULL_GRANT_V1);
                const call = async (bearer: string, method: "search" | "get", args: object) => {
                    if (entry === "Home MCP") {
                        const result = await request("tools/call", { name: `action_spec_${method}`, arguments: args }, bearer);
                        return { isError: result.isError === true, value: JSON.parse(result.content[0].text) };
                    }
                    // The saved-token stdio client dispatches this Action envelope with the MCP surface claim.
                    const response = await app.inject({
                        method: "POST", url: `/v1/actions/action.spec.${method}`,
                        headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: bearer },
                        payload: { v: 1, ...(entry === "stdio MCP Action HTTP" ? { surface: "mcp" } : {}), requestId: crypto.randomUUID(), input: args },
                    });
                    expect(response.statusCode).toBe(200);
                    const { execution } = response.json();
                    return { isError: !execution.ok, value: execution.ok ? execution.result : execution };
                };

                if (entry === "Home MCP") {
                    const listed = await request("tools/list", {}, scoped);
                    expect(listed.tools).toContainEqual(expect.objectContaining({ name: "session_status_get" }));
                    expect(listed.tools).not.toContainEqual(expect.objectContaining({ name: "projects_list" }));
                }
                for (const id of ["session.status.get", "follow.list"]) {
                    expect((await call(scoped, "search", { query: id })).value.actionSpecs)
                        .toContainEqual(expect.objectContaining({ id }));
                    expect((await call(scoped, "get", { id })).value.actionSpec).toMatchObject({ id });
                }
                const decide = "approval.request.decide";
                const searchIds = async (bearer: string) => (await call(bearer, "search", { query: decide })).value.actionSpecs
                    .map((spec: { id: string }) => spec.id);
                expect.soft(await searchIds(scoped)).toContain(decide);
                expect.soft((await call(scoped, "get", { id: decide })).value.actionSpec).toMatchObject({ id: decide });
                expect.soft(await searchIds(cannotDecide)).not.toContain(decide);
                expect.soft(await call(cannotDecide, "get", { id: decide }))
                    .toMatchObject({ isError: true, value: { errorCode: "credential_scope_denied", details: { reason: "action_not_granted" } } });
                expect((await call(full, "search", { query: "projects.list" })).value.actionSpecs)
                    .toContainEqual(expect.objectContaining({ id: "projects.list" }));
                expect((await call(full, "get", { id: "projects.list" })).value.actionSpec)
                    .toMatchObject({ id: "projects.list" });

                for (const id of ["projects.list", "account.apiTokens.list"]) {
                    const { value: { actionSpecs } } = await call(scoped, "search", { query: id });
                    expect.soft(actionSpecs.map((spec: { id: string }) => spec.id), id).not.toContain(id);
                    const { isError, value: { errorCode, details } } = await call(scoped, "get", { id });
                    expect.soft({ isError, errorCode, reason: details?.reason }, id)
                        .toEqual({ isError: true, errorCode: "credential_scope_denied", reason: "target_not_granted" });
                }
            } finally {
                await app.close();
            }
        });

        it("lists only Actions whose effect fits a granted Session or Machine target", async () => {
            const { account, app, request } = await createCatalogProbe();
            try {
                const session = await db.session.create({ data: {
                    accountId: account.id, tag: crypto.randomUUID(), encryptionMode: "plain", metadata: "{}",
                } });
                const machine = await db.machine.create({ data: {
                    id: crypto.randomUUID(), accountId: account.id, installationId: crypto.randomUUID(), metadata: "opaque",
                } });
                const makeBearer = async (targets: { sessions: string[]; machines: string[] }) => {
                    const pat = await auth.createApiToken({
                        accountId: account.id, tokenId: crypto.randomUUID(),
                        label: await preparePlainAccountApiTokenLabel(account.id, "Targeted catalog"),
                        grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
                            actions: { families: [], ids: ["projects.list", "session.status.get", "machines.provisioners.list"] },
                            targets }),
                    });
                    return `Bearer ${pat.token}`;
                };
                const sessionBearer = await makeBearer({ sessions: [session.id], machines: [] });
                const sessionTools = (await request("tools/list", {}, sessionBearer)).tools;
                expect.soft(sessionTools).toContainEqual(expect.objectContaining({ name: "session_status_get" }));
                expect.soft(sessionTools).toContainEqual(expect.objectContaining({ name: "session_request_show" }));
                expect.soft(sessionTools).not.toContainEqual(expect.objectContaining({ name: "projects_list" }));
                const query = { query: "machines_provisioners_list", compact: true };
                expect.soft((await request("tools/list", query, sessionBearer)).tools).toEqual([]);

                const machineBearer = await makeBearer({ sessions: [], machines: [machine.id] });
                const machineTools = (await request("tools/list", {}, machineBearer)).tools;
                expect.soft(machineTools).toContainEqual(expect.objectContaining({ name: "session_status_get" }));
                expect.soft(machineTools).not.toContainEqual(expect.objectContaining({ name: "projects_list" }));
                expect((await request("tools/list", query, machineBearer)).tools)
                    .toContainEqual(expect.objectContaining({ name: "machines_provisioners_list" }));
            } finally {
                await app.close();
            }
        });

        it("serves a named Folder read from an older tool list", async () => {
            const { app, request } = await createCatalogProbe();
            try {
                const result = await request("tools/call", { name: findMcpToolNameForActionId("session.folders.list"), arguments: {} });
                expect(result).not.toHaveProperty("isError", true);
                expect(JSON.parse(result.content[0].text)).toMatchObject({ folders: [] });
            } finally {
                await app.close();
            }
        });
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
            const listResponse = await app.inject(remoteMcpTestRequest({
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
            }));
            expect(listResponse.statusCode).toBe(200);
            const body = listResponse.json();
            const tools: Array<{
                name: string;
                description?: string;
                inputSchema: Record<string, unknown>;
                annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
            }> = body.result.tools;
            expect(tools.length).toBeGreaterThan(0);

            expect(tools.find(tool => tool.name === "action_execute")).toMatchObject({
                inputSchema: { type: "object", required: ["actionId"], properties: { machineId: { type: "string" } } },
            });
            const actionIdByToolName = new Map(listActionSpecMcpToolBindings());
            actionIdByToolName.set("session_request_show", SESSION_STATUS_GET_ACTION_ID_V1);
            for (const tool of tools) {
                if (tool.name === "action_execute") continue;
                const actionId = actionIdByToolName.get(tool.name);
                expect(actionId, `unknown tool ${tool.name}`).toBeDefined();
                const spec = getActionSpec(actionId!);
                expect(isActionExecutableFromStandaloneMcp(spec), spec.id).toBe(true);
                expect(spec.surfaces.mcp, spec.id).toBe(true);
                expect(PublicActionIdSchema.safeParse(spec.id).success, spec.id).toBe(true);
                expect(isActionWithheldFromApiTokensV1(spec.id), spec.id).toBe(false);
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

    it("offers a static Session request card on the authenticated MCP route", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const pat = await auth.createApiToken({
            accountId: account.id, tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Session request card"),
            grant: API_TOKEN_FULL_GRANT_V1,
        });
        const app = createTestApp();
        const resourceUri = "ui://happier/session-request-card.html";
        const call = (method: string, params: Record<string, unknown> = {}, token?: string) =>
            app.inject(remoteMcpTestRequest({
                method: "POST", url: "/mcp",
                headers: { ...(token ? { authorization: `Bearer ${token}` } : {}),
                    ...(method === "initialize" ? { "mcp-protocol-version": MCP_PROTOCOL_VERSION_2025_11_25 } : {}) },
                payload: { jsonrpc: "2.0", id: 1, method, params },
            }));
        try {
            const initialized = await call("initialize", {
                protocolVersion: MCP_PROTOCOL_VERSION_2025_11_25,
                capabilities: {}, clientInfo: { name: "card-test", version: "1.0" },
            }, pat.token);
            expect(initialized.statusCode, initialized.body).toBe(200);
            const tools = await call("tools/list", {}, pat.token);
            expect(tools.statusCode).toBe(200);
            const listed = tools.json().result.tools;
            expect(listed.find((tool: { name: string }) => tool.name === "session_status_get")).toBeDefined();
            expect(listed.find((tool: { name: string }) => tool.name === "session_request_show")).toMatchObject({
                _meta: { ui: { resourceUri } },
            });
            expect(listed.find((tool: { name: string }) => tool.name === "session_status_get")).not.toHaveProperty("_meta.ui.resourceUri");
            expect((await call("resources/read", { uri: resourceUri })).statusCode).toBe(401);
            const resources = await call("resources/list", {}, pat.token);
            expect(resources.json().result.resources).toEqual(expect.arrayContaining([
                expect.objectContaining({ uri: resourceUri, mimeType: "text/html;profile=mcp-app" }),
            ]));
            const resource = await call("resources/read", { uri: resourceUri }, pat.token);
            expect(resource.json().result.contents).toEqual([
                expect.objectContaining({ uri: resourceUri, mimeType: "text/html;profile=mcp-app", text: expect.stringContaining('<main id="card"') }),
            ]);
        } finally {
            await app.close();
        }
    });

    it("answers the pictured Session question through the live request owner and refreshes the same occurrence", async () => {
        const answerAction = SESSION_USER_ACTION_ANSWER_ACTION_ID_V1;
        const settings = ActionsSettingsV1Schema.parse({ v: 1 });
        const allowed = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [answerAction]: ["mcp"] } });
        let machineSettings = settings;
        const account = await db.account.create({ data: {
            encryptionMode: "plain",
            settings: JSON.stringify({ t: "plain", v: { actionsSettingsV1: settings } }),
        } });
        const machine = await db.machine.create({ data: {
            id: crypto.randomUUID(), accountId: account.id, installationId: crypto.randomUUID(),
            metadata: "{}", active: true,
        } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: crypto.randomUUID(), encryptionMode: "plain", metadata: "{}", active: true,
        } });
        const makeToken = async (grant: unknown) => auth.createApiToken({
            accountId: account.id, tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Session request"),
            grant: ApiTokenGrantV1Schema.parse(grant),
        });
        const writer = await makeToken(API_TOKEN_FULL_GRANT_V1);
        const reader = await makeToken({ ...API_TOKEN_FULL_GRANT_V1,
            actions: { families: [], ids: [SESSION_STATUS_GET_ACTION_ID_V1] },
            targets: { sessions: [session.id], machines: [] },
        });
        const sessionRpc = createRpcHandlerManager({
            scopePrefix: session.id, localMachineId: machine.id, encryptionMode: "plain",
            encryptionKey: new Uint8Array(32), encryptionVariant: "dataKey", logger: () => {},
        });
        const host = createMutableApiSessionClientFixture({ sessionId: session.id, overrides: { rpcHandlerManager: sessionRpc } });
        const turnId = "turn-1";
        class RequestHost extends BasePermissionHandler {
            protected getLogPrefix(): string { return "[Session request card]"; }
        }
        const handler = new RequestHost(host);
        const requestId = "rollout-choice";
        const prompt = { questions: [{ question: "Which rollout?", options: [
            { label: "Canary", description: "Limits the first wave" }, { label: "All users" },
        ] }] };
        const dispatch: ExternalActionDaemonDispatcher = async ({ actionId, envelope, principal }) => {
            if (envelope.v !== 1 || (actionId !== SESSION_STATUS_GET_ACTION_ID_V1 && actionId !== answerAction)) {
                throw new Error("Expected a plain Session status or answer");
            }
            const executor = createActionExecutor({
                actionAutomations: createEmptyActionAutomationPort(account.id),
                sessionStatusGet: async ({ pendingRequest, includePendingRequestPresentation }) => {
                    const requests = listPendingRequests({
                        sessionId: session.id, active: true, agentState: host.getAgentStateSnapshot() ?? null,
                        actionConfirmations: null, presentationCompletedRequests: null, projected: null,
                    });
                    const pendingRequests = projectSessionStatusPendingRequestsV1(requests, includePendingRequestPresentation);
                    const selected = pendingRequest && pendingRequests[findSessionStatusPendingRequestIndex(requests, pendingRequest)];
                    return { ok: true, session: {
                        id: session.id, active: true, createdAt: 1, updatedAt: 2, activeAt: 1, encryption: null,
                        machineId: machine.id, host: "Dev box", title: "Prepare the launch",
                        effectiveAccess: { v: 1, level: "owner", sources: [],
                            capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
                    }, pendingRequests, ...(selected ? { triggeringPendingRequest: selected } : {}) };
                },
                sessionUserActionAnswer: async ({ sessionId, requestId, turnId, requestCreatedAt, answers }) => {
                    if (!("grant" in principal)) throw new Error("Expected an assistant grant");
                    const method = `${sessionId}:${RPC_METHODS.SESSION_USER_ACTION_ANSWER}`;
                    const params = { id: requestId, approved: true, turnId, requestCreatedAt, answers: buildSessionUserActionAnswerMap(answers) };
                    const callId = crypto.randomUUID();
                    const target = { kind: "session" as const, sessionId };
                    // Model the authenticated Home-to-Session relay using its issuer
                    // and exact transported input. The receiving RPC and request owner are real.
                    const callerInputAuthorization = await auth.mintExternalActionExecutionAuthorization({
                        serverIdentityId: "srv_mcp_test", accountId: principal.accountId,
                        principalId: principal.principalId, credentialId: principal.credentialId, grant: principal.grant,
                        machineId: machine.id, actionId: answerAction, target, requestId: callId,
                        requestEnvelopeDigest: computeExternalActionSocketRpcRequestDigestV1({ method, target, params, requestId: callId }),
                    });
                    const result: unknown = await sessionRpc.handleRequest({
                        method, params, requestId: callId, callerAuthority: principal.authority, callerInputAuthorization,
                        authorization: { kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_PERMISSION_RESPOND, sessionId,
                            actor: { kind: "accountUser", accountId: principal.accountId, relationship: "owner" } },
                    }, undefined, "authenticated_home_socket");
                    return result ?? { ok: true };
                },
            });
            const execution = await executor.execute(actionId, envelope.input, {
                surface: "mcp", authority: principal.authority, runtimeAccountId: principal.accountId, actionsSettings: machineSettings,
                actionCaller: { kind: "host" }, refuseOnApprovalRequired: true,
                ...("grant" in principal ? { externalActionCredential: principal } : {}),
            });
            return { kind: "response", prepared: prepareExternalActionResponseEnvelopeV1({
                v: 1, actionId, requestId: envelope.requestId, execution,
            }) };
        };
        const app = createTestApp(dispatch);
        const call = async (name: string, args: object, bearer = writer.token) => {
            const response = await app.inject(remoteMcpTestRequest({
                method: "POST", url: "/mcp", headers: { authorization: `Bearer ${bearer}` },
                payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
            }));
            expect(response.statusCode, response.body).toBe(200);
            return response.json().result;
        };
        const view = (args = {}, bearer?: string) => call("session_request_show", { sessionId: session.id, ...args }, bearer);
        try {
            expect(await view({ sessionId: { selector: "workers" } })).toMatchObject({ isError: true });
            expect(await view()).toMatchObject({ structuredContent: { kind: null, state: "nothing_waiting", canAnswer: false } });
            const publishedQuestion = {
                kind: "user_action" as const, tool: "AskUserQuestion", arguments: prompt, createdAt: Date.now(), turnId,
                questionV1: { mode: "wait" as const, lasting: false },
                questionKind: "money" as const, currentHandler: { kind: "person" as const },
            };
            host.updateAgentState((state: AgentState) => ({ ...state, requests: { [requestId]: publishedQuestion } }));
            machineSettings = allowed;
            expect((await view()).structuredContent).toMatchObject({ kind: "question", canAnswer: false });
            host.updateAgentState((state: AgentState) => ({ ...state, requests: { [requestId]: { ...publishedQuestion, questionKind: "wording" } } }));
            const exactAnswer = { actionId: answerAction, input: { sessionId: session.id, requestId, turnId,
                requestCreatedAt: publishedQuestion.createdAt, answers: [{ question: "Which rollout?", values: ["Canary"] }] } };
            machineSettings = settings;
            const asking = await call(ACTION_EXECUTE_TOOL_NAME, exactAnswer);
            expect(JSON.parse(asking.content[0].text)).toMatchObject({ errorCode: "approval_required" });
            const readOnly = (await view()).structuredContent;
            expect(readOnly).toMatchObject({ kind: "question", canAnswer: false });
            expect(readOnly).not.toHaveProperty("request");
            expect(readOnly.questions[0].choices[0]).not.toHaveProperty("value");

            machineSettings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
                [answerAction]: { approvalRequiredSurfaces: ["mcp"] },
            } });
            expect((await view()).structuredContent).toMatchObject({ kind: "question", canAnswer: false });
            machineSettings = allowed;
            const read = await view();
            const card = read.structuredContent;
            expect(card).toMatchObject({
                kind: "question", canAnswer: true, session: { id: session.id, title: "Prepare the launch" },
                computer: { name: "Dev box", online: true },
                request: { requestId, turnId, requestCreatedAt: expect.any(Number) },
                questions: [{ key: "Which rollout?", text: "Which rollout?", choices: [
                    { value: "Canary", title: "Canary", reason: "Limits the first wave" },
                    { value: "All users", title: "All users", reason: null },
                ] }],
            });
            const url = new URL(card.url);
            expect(url.pathname).toBe(`/session/${session.id}`);
            expect(url.searchParams.get("serverId")).toBeTruthy();
            const plain = await call("session_status_get", { sessionId: session.id });
            expect(JSON.parse(read.content[0].text)).toEqual(JSON.parse(plain.content[0].text));
            expect(plain.structuredContent).toBeUndefined();
            const readonly = (await view({}, reader.token)).structuredContent;
            expect(readonly).toMatchObject({ kind: "question", canAnswer: false });
            expect(readonly.request).toBeUndefined();
            expect(readonly.questions[0].choices[0].value).toBeUndefined();
            machineSettings = ActionsSettingsV1Schema.parse({ ...allowed, actions: { [answerAction]: { enabled: false } } });
            const disabled = (await view()).structuredContent;
            expect(disabled).toMatchObject({ kind: "question", canAnswer: false });
            expect(disabled).not.toHaveProperty("request");
            machineSettings = allowed;

            const answer = { actionId: answerAction, input: { sessionId: session.id, ...card.request,
                answers: [{ question: card.questions[0].key, values: [card.questions[0].choices[0].value] }] } };
            const denied = await call(ACTION_EXECUTE_TOOL_NAME, answer, reader.token);
            expect(denied.isError).toBe(true);
            expect(JSON.parse(denied.content[0].text)).toMatchObject({ errorCode: "present_user_required" });
            expect(host.getAgentStateSnapshot()?.requests?.[requestId]).toBeDefined();

            // A second provider request shares AgentState with the live question.
            host.updateAgentState((state: AgentState) => ({
                ...state,
                requests: {
                    ...state.requests,
                    "edit-permission": { kind: "permission", tool: "Edit", arguments: { file_path: "/fixture.txt" }, createdAt: 1 },
                },
            }));
            expect((await view()).structuredContent).toMatchObject({ kind: "several", canAnswer: false });
            expect((await view({ pendingRequest: card.refresh })).structuredContent).toMatchObject({ kind: "question", request: card.request });
            const sent = await call(ACTION_EXECUTE_TOOL_NAME, answer);
            expect(JSON.parse(sent.content[0].text)).toEqual({ ok: true });
            expect(host.getAgentStateSnapshot()?.completedRequests?.[requestId]).toMatchObject({
                decision: "approved", structuredAnswersV1: { "Which rollout?": ["Canary"] },
            });

            const permission = (await view()).structuredContent;
            expect(permission).toMatchObject({ kind: "permission", canAnswer: false });
            expect(permission).not.toHaveProperty("request");
            expect(permission).not.toHaveProperty("questions");
            const retried = await call(ACTION_EXECUTE_TOOL_NAME, answer);
            expect(retried.isError).toBe(true);
            expect(JSON.parse(retried.content[0].text)).toMatchObject({ requestId });
            expect((await view({ pendingRequest: card.refresh })).structuredContent).toMatchObject({
                kind: null, state: "closed", canAnswer: false,
            });
        } finally {
            await handler.abortPendingRequestsAndFlush();
            await host.close();
            await app.close();
        }
    });

    it("answers a pending Session permission request through action_execute", async () => {
        const actionId = SESSION_PERMISSION_RESPOND_ACTION_ID_V1;
        const requestId = "pending-edit";
        const settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [actionId]: ["mcp"] } });
        const account = await db.account.create({ data: {
            encryptionMode: "plain",
            settings: JSON.stringify({ t: "plain", v: { actionsSettingsV1: settings } }),
        } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: crypto.randomUUID(), encryptionMode: "plain", metadata: "{}", active: true,
        } });
        const pat = await auth.createApiToken({
            accountId: account.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Session permissions"),
            grant: ApiTokenGrantV1Schema.parse({
                ...API_TOKEN_FULL_GRANT_V1,
                actions: { families: [], ids: [actionId] },
                targets: { sessions: [session.id], machines: [] },
                approve: true,
            }),
        });

        const host = createMutableApiSessionClientFixture({ sessionId: session.id });
        class PermissionHost extends BasePermissionHandler {
            protected getLogPrefix(): string { return "[Session permission test]"; }
            request() { return this.requestPermissionDecision(requestId, "Edit", { file_path: "/fixture.txt" }); }
        }
        const permissionHost = new PermissionHost(host);
        const dispatch: ExternalActionDaemonDispatcher = async ({ actionId: dispatchedAction, envelope, principal }) => {
            if (dispatchedAction !== actionId || envelope.v !== 1) {
                throw new Error("Expected a plain Session permission Action request");
            }
            expect(envelope.target).toEqual({ kind: "session", sessionId: session.id });
            // The Machine is in process. Deliver the admitted request to the registered Session RPC.
            const executor = createActionExecutor({
                sessionPermissionRespond: async ({ sessionId, requestId, turnId, requestCreatedAt, decision }) => {
                    const result: unknown = await host.rpcHandlerManager.handleRequest({
                        method: `${sessionId}:${RPC_METHODS.SESSION_PERMISSION_RESPOND}`,
                        params: buildSessionPermissionRespondRpcParamsV1({
                            id: requestId ?? "", ...(turnId ? { turnId } : {}),
                            ...(requestCreatedAt === undefined ? {} : { requestCreatedAt }), decision,
                        }),
                        callerAuthority: principal.authority,
                        authorization: { kind: actionId, sessionId,
                            actor: { kind: "accountUser", accountId: principal.accountId, relationship: "owner" } },
                    }, undefined, "authenticated_home_socket");
                    return result ?? { ok: true };
                },
            });
            const execution = await executor.execute(dispatchedAction, envelope.input, {
                surface: "mcp", authority: principal.authority, runtimeAccountId: principal.accountId, actionsSettings: settings,
            });
            return { kind: "response", prepared: prepareExternalActionResponseEnvelopeV1({
                v: 1, actionId: dispatchedAction, requestId: envelope.requestId, execution,
            }) };
        };
        const app = createTestApp(dispatch);
        const pending = permissionHost.request();
        const settled = Promise.allSettled([pending]);
        try {
            const readPending = () => host.getAgentStateSnapshot()?.requests?.[requestId];
            await expect.poll(readPending).toBeDefined();
            const request = readPending()!;
            const response = await app.inject(remoteMcpTestRequest({
                method: "POST", url: "/mcp", headers: { authorization: `Bearer ${pat.token}` },
                payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: {
                    name: ACTION_EXECUTE_TOOL_NAME,
                    arguments: { actionId, input: { sessionId: session.id, requestId, requestCreatedAt: request.createdAt, decision: "deny" } },
                } },
            }));
            expect(response.statusCode).toBe(200);
            const { result } = response.json();
            expect(JSON.parse(result.content[0].text)).toEqual({ ok: true });
            await expect(pending).resolves.toMatchObject({ decision: "denied" });
            expect(readPending()).toBeUndefined();
            expect(host.getAgentStateSnapshot()?.completedRequests?.[requestId]).toMatchObject({ status: "denied" });
        } finally {
            await permissionHost.abortPendingRequestsAndFlush();
            await settled;
            await host.close();
            await app.close();
        }
    });

    it("projects dispatcher responses and enforces Home token scopes", async () => {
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
                        result: { projects: [{ id: "proj-1", name: "Happier" }] },
                    },
                }),
            };
        };

        const app = createTestApp(dispatch);
        await app.ready();
        try {
            const projectsListTool = findMcpToolNameForActionId("projects.list");
            const sessionOpenTool = findMcpToolNameForActionId("session.open");

            const okCall = await app.inject(remoteMcpTestRequest({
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
            }));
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

            // Typed approval_required refusal passes through unchanged.
            const approvalCall = await app.inject(remoteMcpTestRequest({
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
            }));
            expect(approvalCall.statusCode).toBe(200);
            const approvalBody = approvalCall.json();
            expect(approvalBody.result.isError).toBe(true);
            expect(JSON.parse(approvalBody.result.content[0].text)).toMatchObject({
                errorCode: "approval_required",
                details: { approvalRequestId: "apr-123" },
            });

        } finally {
            await app.close();
        }
    });

    it("serves Home catalog reads for E2EE Accounts and refuses protected Home reads and offline Session effects", async () => {
        const { accountId } = await createRotatedE2eeAccount({ seed: 36 });
        const tokenId = crypto.randomUUID();
        const pat = await auth.createApiToken({
            accountId,
            tokenId,
            label: await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, "E2EE PAT"),
        });
        const io = new Server({ transports: ["websocket"] });
        const app = createTestApp(createExternalActionDaemonDispatcher({ io }));
        io.attach(app.server);
        await app.ready();
        try {
            const call = async (actionId: string, input: Record<string, unknown>) => {
                const response = await app.inject(remoteMcpTestRequest({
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
                }));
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
                    value: {
                        errorCode: "e2ee_machine_required",
                    },
                });
            }
        } finally {
            await new Promise<void>(resolve => io.close(() => resolve()));
            await app.close();
        }
    });

    it("saves and reads an encrypted Review's reviewers without its sealed verdict comments", async () => {
        const { accountId: ownerId } = await createRotatedE2eeAccount({ seed: 41 });
        const alice = await db.account.create({ data: { encryptionMode: "e2ee" } });
        const bob = await db.account.create({ data: { encryptionMode: "e2ee" } });
        const outsider = await db.account.create({ data: { encryptionMode: "plain" } });
        await makeShareEligibleForTest(ownerId, [alice.id, bob.id]);
        const reviewId = crypto.randomUUID();
        const resourceKey = randomBytes(32);
        const seal = (value: unknown) => encryptWithDataKey(value, resourceKey);
        await db.artifact.create({ data: { id: reviewId, accountId: ownerId,
            header: Buffer.from(seal({ kind: "review.v1", reviewId, title: "Review" })), body: Buffer.from(seal({ body: "{}" })),
            dataEncryptionKey: randomBytes(80),
            reviewMetadata: { create: { subjectKind: "comparison", sourceKind: "direct", state: "completed",
                currentRoundOrdinal: 1, startedAt: new Date(1), finishedAt: new Date(2) } } } });
        for (const { id } of [alice, bob]) {
            expect(await inTx(tx => setArtifactAccessGrantInTx(tx, { actorAccountId: ownerId, artifactId: reviewId,
                principal: { kind: "account", accountId: id }, accessLevel: "view" }))).toMatchObject({ ok: true });
        }
        const homeUrl = "https://home.happier.example";
        harness.resetEnv({ HAPPIER_PUBLIC_SERVER_URL: homeUrl });
        const oauthGrant = { ...API_TOKEN_FULL_GRANT_V1, oauth: { resource: `${homeUrl}/mcp`, scope: "mcp:tools" } };
        const app = createTestApp();
        registerReviewHumanRoutes(app);
        const person = (accountId: string) => ({ principal: { kind: "account" as const, accountId }, required: true });
        const asPerson = async (accountId: string, path: string, payload: object, id = reviewId) => {
            const token = await auth.createToken(accountId, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
            const response = await app.inject({ method: "POST", url: `/v1/reviews/${id}/${path}`,
                headers: { authorization: `Bearer ${token}` }, payload });
            expect(response.statusCode, response.body).toBe(200);
            return ReviewHumanStateV1Schema.parse(response.json());
        };
        const call = async (token: string, actionId: string, input: object) => {
            const response = await app.inject(remoteMcpTestRequest({ method: "POST", url: "/mcp",
                headers: { authorization: `Bearer ${token}` },
                payload: { jsonrpc: "2.0", id: 1, method: "tools/call",
                    params: { name: findMcpToolNameForActionId(actionId), arguments: input } } }));
            expect(response.statusCode, response.body).toBe(200);
            const { result } = response.json();
            return { body: response.body, isError: result.isError, value: JSON.parse(result.content[0].text) };
        };
        try {
            let state = await asPerson(ownerId, "reviewers", { roundOrdinal: 1, reviewers: [ownerId, alice.id, bob.id].map(person) });
            const sealed: string[] = [];
            const answers = [
                { accountId: alice.id, verdict: "request_changes" as const, body: "private-alice-comment" },
                { accountId: bob.id, verdict: "approve" as const, body: "private-bob-comment" },
                { accountId: ownerId, verdict: "comment" as const },
            ];
            for (const { accountId, ...answer } of answers) {
                const { reviewId: _reviewId, ...payload } = await prepareReviewVerdictTransportInputV1({ reviewId, roundOrdinal: 1, ...answer },
                    { accountId, state, seal: async value => {
                        const c = encodeCliBase64(seal(value));
                        sealed.push(c);
                        return { t: "encrypted", c };
                    } });
                state = await asPerson(accountId, "verdicts", payload);
            }
            expect(sealed).toHaveLength(2);
            const tokenId = crypto.randomUUID();
            const mcpToken = await auth.createApiToken({ accountId: ownerId, tokenId, grant: oauthGrant,
                label: await prepareCurrentE2eeAccountApiTokenLabel(ownerId, tokenId, "Review reviewers") });

            const saved = await call(mcpToken.token, "review.reviewers.set", { reviewId, roundOrdinal: 1, reviewers: [alice.id, bob.id].map(person) });
            // The requested change is durable, so the person must never read it as a failure.
            expect((await db.reviewRequestedReviewer.findMany({ where: { reviewId } })).map(row => row.principalKey).sort(),
                saved.isError ? saved.value.errorCode : undefined)
                .toEqual([alice.id, bob.id].map(id => `account:${id}`).sort());
            const read = await call(mcpToken.token, "review.human.get", { reviewId });
            for (const result of [saved, read]) {
                expect(result.isError, result.body).toBeUndefined();
                const opened = ReviewHumanActionStateV1Schema.parse(result.value);
                expect(opened.requests.map(request => request.principal)).toEqual(
                    expect.arrayContaining([alice.id, bob.id].map(accountId => ({ kind: "account", accountId }))));
                const byPerson = new Map(opened.verdicts.map(verdict => [verdict.accountId, verdict]));
                const locked = { status: "locked", reason: "encryption_material_unavailable" };
                expect(byPerson.get(alice.id)).toMatchObject({ verdict: "request_changes", bodyState: locked });
                expect(byPerson.get(bob.id)).toMatchObject({ verdict: "approve", bodyState: locked });
                // No comment was written here, which must stay distinct from one this Home can't open.
                expect(byPerson.get(ownerId)).toMatchObject({ verdict: "comment" });
                expect(byPerson.get(ownerId)).not.toHaveProperty("bodyState");
                for (const secret of [...sealed, "private-alice-comment", "private-bob-comment"]) expect(result.body).not.toContain(secret);
            }

            // The Review's own mode decides: this encrypted Account still reads a plain Review shared with it.
            const plainReviewId = crypto.randomUUID();
            await makeShareEligibleForTest(outsider.id, ownerId);
            await db.artifact.create({ data: { id: plainReviewId, accountId: outsider.id,
                header: Buffer.from("{}"), body: Buffer.from("{}"), dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER, "base64"),
                reviewMetadata: { create: { subjectKind: "comparison", sourceKind: "direct", state: "completed",
                    currentRoundOrdinal: 1, startedAt: new Date(1), finishedAt: new Date(2) } } } });
            expect(await inTx(tx => setArtifactAccessGrantInTx(tx, { actorAccountId: outsider.id, artifactId: plainReviewId,
                principal: { kind: "account", accountId: ownerId }, accessLevel: "view" }))).toMatchObject({ ok: true });
            await asPerson(outsider.id, "reviewers", { roundOrdinal: 1, reviewers: [person(outsider.id)] }, plainReviewId);
            await asPerson(outsider.id, "verdicts", { roundOrdinal: 1, verdict: "approve", content: { t: "plain", v: {
                reviewId: plainReviewId, roundOrdinal: 1, accountId: outsider.id, revision: 1, body: "Shared plain comment" } } }, plainReviewId);
            const plainRead = await call(mcpToken.token, "review.human.get", { reviewId: plainReviewId });
            expect(plainRead.value, plainRead.body).toMatchObject({ verdicts: [{ verdict: "approve", body: "Shared plain comment" }] });

            const outsiderMcpToken = await auth.createApiToken({ accountId: outsider.id, tokenId: crypto.randomUUID(), grant: oauthGrant,
                label: await preparePlainAccountApiTokenLabel(outsider.id, "Outsider") });
            for (const [actionId, input] of [
                ["review.human.get", { reviewId }],
                ["review.reviewers.set", { reviewId, roundOrdinal: 1, reviewers: [] }],
            ] as const) {
                expect(await call(outsiderMcpToken.token, actionId, input)).toMatchObject({ isError: true, value: { errorCode: "review_not_found" } });
            }
            expect(await db.reviewRequestedReviewer.count({ where: { reviewId } })).toBe(2);
        } finally { await app.close(); }
    });

    it.each(["named MCP", "generic MCP"] as const)("executes the Folder lifecycle without a Machine via %s", async (surface) => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const session = await db.session.create({
            data: { accountId: account.id, tag: crypto.randomUUID(), encryptionMode: "plain", active: false,
                metadata: JSON.stringify({ machineId: "machine", path: "/other-project" }) },
        });
        const projectSession = await db.session.create({
            data: { accountId: account.id, tag: crypto.randomUUID(), encryptionMode: "plain", active: false,
                metadata: "{}", projectKey: "folder-project" },
        });
        const checkoutSession = await db.session.create({
            data: { accountId: account.id, tag: crypto.randomUUID(), encryptionMode: "plain", active: false,
                metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }),
                ownerMetadata: JSON.stringify({ t: "plain", v: { v: 1, workspace: { machineId: "machine", path: "/checkout" } } }) },
        });
        const activeSession = await db.session.create({
            data: { accountId: account.id, tag: crypto.randomUUID(), encryptionMode: "plain", active: true, metadata: "{}" },
        });
        const ids = [
            "session.folders.create", "session.folders.list", "session.folders.update", "session.folders.reorder",
            "session.folders.delete", "session.folders.archive", "session.folder.set", "session.archive",
        ];
        const pat = await auth.createApiToken({
            accountId: account.id, tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Folder lifecycle"),
            grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids } }),
        });
        const app = createTestApp();
        registerSessionOrganizationRoutes(app);
        registerSessionArchiveRoutes(app);
        registerExternalActionRoutes(app);
        async function call(actionId: string, input: object, token = pat.token) {
            const response = await app.inject(remoteMcpTestRequest({
                method: "POST", url: "/mcp", headers: { ...currentAccountStoredContentCompatibilityHeaders, authorization: `Bearer ${token}` },
                payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: surface === "generic MCP"
                    ? { name: "action_execute", arguments: { actionId, input } }
                    : { name: findMcpToolNameForActionId(actionId), arguments: input } },
            }));
            expect(response.statusCode).toBe(200);
            const { result } = response.json();
            return JSON.parse(result.content[0].text);
        }
        try {
            const project = { t: "workspaceRef", serverId: "srv_mcp_test", workspaceRefId: "folder-project" };
            const created = await call("session.folders.create", { name: "Project", project });
            expect(created).toMatchObject({ folder: { folderId: expect.any(String), project } });
            const parentId = created.folder.folderId;
            const child = await call("session.folders.create", { name: "Child", parentId });
            expect(child).toMatchObject({ folder: { folderId: expect.any(String), parentId, project } });
            const childId = child.folder.folderId;
            expect(await call("session.folder.set", { sessionIds: [session.id], folderId: childId }))
                .toMatchObject({ errorCode: "folder_project_mismatch" });
            expect(await call("session.folder.set", { sessionIds: [projectSession.id], folderId: childId }))
                .toEqual({ results: [{ sessionId: projectSession.id, ok: true, folderId: childId, previousFolderId: null }] });
            expect(await call("session.folder.set", { sessionIds: [projectSession.id], folderId: parentId }))
                .toEqual({ results: [{ sessionId: projectSession.id, ok: true, folderId: parentId, previousFolderId: childId }] });
            expect(await call("session.folders.update", { folderId: childId, name: "Renamed" }))
                .toMatchObject({ folder: { displayState: { status: "available", value: { name: "Renamed" } } } });
            const checkoutProject = { t: "workspaceScope", serverId: "srv_mcp_test", machineId: "machine", rootPath: "/checkout" };
            const checkout = await call("session.folders.create", { name: "Checkout", project: checkoutProject });
            expect(checkout).toMatchObject({ folder: { folderId: expect.any(String), project: checkoutProject } });
            expect(await call("session.folder.set", { sessionIds: [checkoutSession.id], folderId: checkout.folder.folderId }))
                .toEqual({ results: [{ sessionId: checkoutSession.id, ok: true, folderId: checkout.folder.folderId, previousFolderId: null }] });
            const section = await call("session.folders.create", { name: "Section" });
            const sectionId = section.folder.folderId;
            const nestedSection = await call("session.folders.create", { name: "Nested", parentId: sectionId });
            const nestedId = nestedSection.folder.folderId;
            expect(await call("session.folder.set", { entityKind: "workflow", entityId: "other", folderId: sectionId }))
                .toMatchObject({ errorCode: "present_user_required" });
            // A PAT has no Workflow target in its grant: the Organization owner refuses it here as on the batch route.
            expect(await db.organizationFolderAssignment.count({ where: { accountId: account.id, entityKind: "workflow" } })).toBe(0);
            expect(await call("session.folder.set", { sessionIds: [session.id], folderId: sectionId }))
                .toEqual({ results: [{ sessionId: session.id, ok: true, folderId: sectionId, previousFolderId: null }] });
            expect(await call("session.folder.set", { sessionIds: [projectSession.id, activeSession.id], folderId: nestedId }))
                .toMatchObject({ results: [
                    { sessionId: projectSession.id, ok: true, folderId: nestedId },
                    { sessionId: activeSession.id, ok: true, folderId: nestedId },
                ] });
            expect(await call("session.folders.reorder", { folderId: childId, beforeFolderId: null }))
                .toMatchObject({ folderId: childId, sortKey: expect.any(String) });
            const folderOnlyPat = await auth.createApiToken({
                accountId: account.id, tokenId: crypto.randomUUID(),
                label: await preparePlainAccountApiTokenLabel(account.id, "Folder archive without Session archive"),
                grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
                    actions: { families: [], ids: ["session.folders.archive"] } }),
            });
            const archiveInjections = vi.spyOn(app, "inject");
            const publishUpdate = vi.spyOn(eventRouter, "emitUpdate");
            try {
                expect(await call("session.folders.archive", { folderId: sectionId }, folderOnlyPat.token))
                    .toEqual({ archivedSessionIds: [], failures: expect.arrayContaining([session, projectSession, activeSession]
                        .map(({ id }) => ({ sessionId: id, code: "forbidden" }))), unknownSessionIds: [] });
                expect(await db.session.count({ where: { accountId: account.id, archivedAt: { not: null } } })).toBe(0);
                const archive = await call("session.folders.archive", { folderId: sectionId });
                expect(archive).toEqual({ archivedSessionIds: expect.arrayContaining([session.id, projectSession.id]),
                    failures: [{ sessionId: activeSession.id, code: "session_active" }], unknownSessionIds: [] });
                const archived = await db.session.findMany({
                    where: { accountId: account.id, archivedAt: { not: null } },
                    select: { id: true, archivedAt: true },
                });
                expect(archived.map(row => row.id).sort()).toEqual([session.id, projectSession.id].sort());
                await vi.waitFor(() => {
                    for (const { id, archivedAt } of archived) {
                        expect(publishUpdate).toHaveBeenCalledWith(expect.objectContaining({ userId: account.id,
                            recipientFilter: { type: "all-interested-in-session", sessionId: id },
                            payload: expect.objectContaining({ body: expect.objectContaining({
                                t: "update-session", id, archivedAt: archivedAt!.getTime(),
                            }) }),
                        }));
                    }
                });
                const injectCalls: ReadonlyArray<readonly unknown[]> = archiveInjections.mock.calls;
                const archiveRequests = injectCalls.filter(([options]) => options !== null && typeof options === "object"
                    && "method" in options && options.method === "POST"
                    && "url" in options && typeof options.url === "string" && options.url.endsWith("/archive"));
                expect(archiveRequests).toHaveLength(0);
            } finally {
                archiveInjections.mockRestore();
                publishUpdate.mockRestore();
            }
            const list = await call("session.folders.list", {});
            expect(list).toMatchObject({ folders: expect.arrayContaining([expect.objectContaining({ folderId: childId, parentId, project })]) });
            const http = await app.inject({
                method: "POST", url: "/v1/actions/session.folders.list", headers: { authorization: `Bearer ${pat.token}` },
                payload: { v: 1, requestId: crypto.randomUUID(), input: {} },
            });
            expect(http.json()).toMatchObject({ execution: { ok: true, result: list } });
            expect(await call("session.folders.archive", { folderId: "missing" })).toMatchObject({ errorCode: "folder_not_found" });
            expect(await call("session.folders.delete", { folderId: childId }))
                .toMatchObject({ folderId: childId, removed: true, affectedAssignmentCount: 0 });
        } finally {
            await app.close();
        }
    });

    it("says that only a Machine can answer a Folder Action for an E2EE Account", async () => {
        const { accountId } = await createRotatedE2eeAccount({ seed: 37 });
        const tokenId = crypto.randomUUID();
        const pat = await auth.createApiToken({
            accountId,
            tokenId,
            label: await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, "E2EE PAT"),
        });
        const app = createTestApp();
        registerSessionOrganizationRoutes(app);
        const call = async (params: object) => {
            const response = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: { authorization: `Bearer ${pat.token}` },
                payload: { jsonrpc: "2.0", id: 31, method: "tools/call", params },
            }));
            expect(response.statusCode).toBe(200);
            const { result } = response.json();
            expect(result.isError).toBe(true);
            return JSON.parse(result.content[0].text);
        };
        try {
            const named = await call({ name: findMcpToolNameForActionId("session.folders.list"), arguments: {} });
            expect(named).toMatchObject({ errorCode: "e2ee_machine_required" });
            expect(named).not.toHaveProperty("retryWith");
            // action_execute has a field for the Machine, so it says so.
            expect(await call({ name: "action_execute", arguments: { actionId: "session.folders.list", input: {} } }))
                .toMatchObject({ errorCode: "e2ee_machine_required", retryWith: "machineId" });
        } finally {
            await app.close();
        }
    });

    it("dispatches E2EE OAuth MCP calls to the online Machine, refuses another person, and reports offline placement", async () => {
        // MCP-E2EE-DISPATCH-1213: ORCH replaces the unconditional online E2EE refusal.
        const io = new Server({ transports: ["websocket"] });
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
        enableAuthentication(typed);
        const dispatch = createExternalActionDaemonDispatcher({ io });
        const clientId = "https://claude.ai/oauth/mcp/client-metadata.json";
        const redirectUri = "https://claude.ai/api/mcp/auth_callback";
        harness.resetEnv({ HAPPIER_PUBLIC_SERVER_URL: "https://home.happier.example" });
        registerRemoteMcpRoutes(typed, { dispatch, oauth: { fetchClientMetadata: async () => ({
            client_id: clientId, client_name: "Claude.ai", redirect_uris: [redirectUri],
            grant_types: ["authorization_code"], response_types: ["code"], token_endpoint_auth_method: "none",
        }) } });
        registerExternalActionRoutes(typed, { dispatch });
        io.attach(app.server);
        let daemon: ReturnType<typeof connectSocket> | undefined;
        try {
            const { accountId } = await createRotatedE2eeAccount({ seed: 41 });
            const installationId = crypto.randomUUID();
            const machine = await db.machine.create({ data: {
                id: crypto.randomUUID(), accountId, installationId, metadata: "opaque-machine-content",
                active: true, operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
            } });
            const joined = new Promise<void>((resolve, reject) => io.once("connection", socket => {
                socket.data.clientType = "machine-scoped";
                socket.data.userId = accountId;
                socket.data.machineId = machine.id;
                socket.data.verifiedMachineInstallationId = installationId;
                qualifyCurrentAccountStoredContentSocket(socket);
                Promise.resolve(socket.join(buildRpcMethodRoom({ userId: accountId,
                    method: `${machine.id}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}` }))).then(resolve, reject);
            }));
            const disconnected = new Promise<void>(resolve => io.once("connection", socket => {
                socket.once("disconnect", () => resolve());
            }));
            const address = await app.listen({ port: 0, host: "127.0.0.1" });
            const received: Array<ReturnType<typeof ExternalActionDaemonDispatchRequestSchema.parse>> = [];
            daemon = connectSocket(address, { transports: ["websocket"], reconnection: false, autoConnect: false });
            // Substitute only the remote daemon process; Home placement and authorization stay real.
            daemon.on(SOCKET_RPC_EVENTS.REQUEST, (packet: SocketRpcRequestPayload, acknowledge: (response: unknown) => void) => {
                const request = ExternalActionDaemonDispatchRequestSchema.parse(packet.params);
                received.push(request);
                acknowledge({ kind: "response", body: new TextEncoder().encode(prepareExternalActionResponseEnvelopeV1({
                    v: 1, actionId: request.actionId, requestId: request.envelope.requestId,
                    execution: request.actionId === "machines.setup.remove"
                        ? { ok: true, result: { kind: "approval_request_created", artifactId: "machine-approval", actionId: request.actionId } }
                        : { ok: true, result: { admittedTargetConfirmed: true } },
                }).body) });
            });
            const connected = once(daemon, "connect");
            daemon.connect();
            await Promise.all([connected, joined]);
            const oauthToken = async (personId: string,
                grant: ReturnType<typeof ApiTokenGrantV1Schema.parse> = API_TOKEN_FULL_GRANT_V1,
                encryptedContent?: "via_home") => {
                const bearer = await auth.createToken(personId, undefined, { kind: "account", authority: "present_user", signIn: "new" });
                const verifier = "mcp-e2ee-dispatch-pkce-verifier-1213-abcdefghijklmnopqrstuvwxyz";
                const authorization = await app.inject({ method: "POST", url: "/oauth/mcp/authorize",
                    headers: { authorization: `Bearer ${bearer}` }, payload: {
                        decision: "approve", response_type: "code", client_id: clientId, redirect_uri: redirectUri,
                        code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
                        scope: "mcp:tools", resource: "https://home.happier.example/mcp", grant,
                        // Home forwards the person's proof unchecked; the daemon checks it.
                        ...(encryptedContent ? { encrypted_content: encryptedContent, encrypted_content_proof: "p".repeat(43),
                            token_id: crypto.randomUUID() } : {}),
                    } });
                expect(authorization.statusCode, authorization.body).toBe(200);
                const token = await app.inject({ method: "POST", url: "/oauth/mcp/token",
                    headers: { "content-type": "application/x-www-form-urlencoded" }, payload: new URLSearchParams({
                        grant_type: "authorization_code", code: authorization.json().code, redirect_uri: redirectUri,
                        client_id: clientId, code_verifier: verifier, resource: "https://home.happier.example/mcp",
                    }).toString() });
                expect(token.statusCode).toBe(200);
                return token.json().access_token as string;
            };
            const callUntargeted = async (bearer: string, actionId = "artifact.list", input: object = {}) => {
                const response = await app.inject(remoteMcpTestRequest({ method: "POST", url: "/mcp",
                    headers: { authorization: `Bearer ${bearer}` }, payload: { jsonrpc: "2.0", id: 1, method: "tools/call",
                        params: { name: "action_execute", arguments: { actionId, input } } } }));
                expect(response.statusCode, response.body).toBe(200);
                const { result } = response.json();
                return { isError: result.isError, payload: JSON.parse(result.content[0].text) };
            };
            const token = await oauthToken(accountId, { ...API_TOKEN_FULL_GRANT_V1,
                targets: { machines: [machine.id], sessions: [] } });
            const actionId = "machines.provisioners.check";
            const input = { homeId: "srv_mcp_test", controller: { machineId: machine.id, installationId },
                contribution: { pluginId: "acme.compute", localId: "cloud" } };
            const call = async (bearer: string, generic = false, action: {
                actionId: Parameters<typeof getActionSpec>[0]; input: unknown;
            } = { actionId, input }) => {
                const response = await app.inject(remoteMcpTestRequest({ method: "POST", url: "/mcp",
                    headers: { authorization: `Bearer ${bearer}` }, payload: { jsonrpc: "2.0", id: 1, method: "tools/call",
                        params: generic ? { name: "action_execute", arguments: { ...action, machineId: machine.id } }
                            : { name: findMcpToolNameForActionId(action.actionId), arguments: action.input } } }));
                expect(response.statusCode).toBe(200);
                const { result } = response.json();
                return { isError: result.isError, payload: JSON.parse(result.content[0].text) };
            };
            // Same E2EE Account, Machine and input work through the existing HTTP ingress first.
            const patId = crypto.randomUUID();
            const pat = await auth.createApiToken({ accountId, tokenId: patId,
                label: await prepareCurrentE2eeAccountApiTokenLabel(accountId, patId, "HTTP dispatch control") });
            const control = await app.inject({ method: "POST", url: `/v1/actions/${actionId}`,
                headers: { authorization: `Bearer ${pat.token}` }, payload: {
                    v: 1, requestId: crypto.randomUUID(), target: { kind: "machine", machineId: machine.id }, input,
                } });
            expect(control.json()).toMatchObject({ execution: { ok: true, result: { admittedTargetConfirmed: true } } });
            for (const generic of [false, true]) {
                expect(await call(token, generic)).toEqual({ isError: undefined, payload: { admittedTargetConfirmed: true } });
                expect(received.at(-1)).toMatchObject({ executionAuthorization: { binding: {
                    accountId, machineId: machine.id, homeMcp: true,
                } } });
            }
            // Ask belongs to the receiving Machine, which can read the person's E2EE policy.
            for (const bearer of [token, pat.token]) {
                for (const generic of [false, true]) {
                    expect.soft(await call(bearer, generic, { actionId: "machines.setup.remove", input: {
                        homeId: "srv_mcp_test", machineId: machine.id, sources: [{ kind: "direct", setup: {} }],
                        desiredRevision: 2, removeItemKeys: ["owned-item"], removalPlans: [],
                    } })).toEqual({ isError: true, payload: { errorCode: "approval_required", error: "approval_required",
                        details: { approvalRequestId: "machine-approval", artifactId: "machine-approval", status: "open" } } });
                }
            }
            const foreign = await db.account.create({ data: { encryptionMode: "plain" } });
            expect(await call(await oauthToken(foreign.id))).toMatchObject({ isError: true,
                payload: { errorCode: "target_not_local" } });
            // Exercise grant admission at the real shared dispatcher, including named tools.
            for (const grant of [
                { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ["projects.list"] } },
                { ...API_TOKEN_FULL_GRANT_V1, targets: { machines: [crypto.randomUUID()], sessions: [] } },
            ]) {
                const denied = await oauthToken(accountId, ApiTokenGrantV1Schema.parse(grant));
                for (const generic of [false, true]) {
                    expect(await call(denied, generic)).toMatchObject({ isError: true,
                        payload: { errorCode: "credential_scope_denied" } });
                }
            }
            expect(received).toHaveLength(7);

            // `token` is limited to this one Machine, so one document opens there, as if it named it (act464). The list of
            // all documents isn't in its limits.
            expect(await callUntargeted(token)).toMatchObject({ isError: true, payload: { errorCode: "credential_scope_denied" } });
            expect(await callUntargeted(token, "artifact.get", { artifactId: "document" })).toEqual({ isError: undefined, payload: { admittedTargetConfirmed: true } });
            expect(received).toHaveLength(8);
            // Without the person's consent and without one granted Machine, Home still refuses their encrypted
            // list and no Machine is asked.
            expect(await callUntargeted(await oauthToken(accountId))).toMatchObject({ isError: true,
                payload: { errorCode: "e2ee_machine_required" } });
            expect(await callUntargeted(pat.token)).toMatchObject({ isError: true, payload: { errorCode: "e2ee_machine_required" } });
            expect(received).toHaveLength(8);
            // With it, one of their own online Machines answers a call that names none, once.
            const consented = await oauthToken(accountId, API_TOKEN_FULL_GRANT_V1, "via_home");
            expect(await callUntargeted(consented)).toEqual({ isError: undefined, payload: { admittedTargetConfirmed: true } });
            expect(received).toHaveLength(9);
            expect(received.at(-1)).toMatchObject({ actionId: "artifact.list", executionAuthorization: { binding: {
                accountId, custodianAccountId: accountId, machineId: machine.id, homeMcp: true,
                grant: { oauth: { encryptedContent: "via_home", encryptedContentProof: "p".repeat(43) } },
            } } });
            // A connection limited to another Machine doesn't widen to this one.
            const elsewhere = await oauthToken(accountId, ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
                targets: { machines: [crypto.randomUUID()], sessions: [] } }), "via_home");
            expect(await callUntargeted(elsewhere)).toMatchObject({ isError: true, payload: { errorCode: "e2ee_machine_required" } });
            // The consent of someone this Machine is shared with never picks it for a call that names no Machine.
            const guest = await createRotatedE2eeAccount({ seed: 42 });
            await db.machineGrant.create({ data: { principalKind: "account", machineId: machine.id, accountId: guest.accountId,
                accessLevel: "admin", createdByAccountId: accountId } });
            const guestConsented = await oauthToken(guest.accountId, API_TOKEN_FULL_GRANT_V1, "via_home");
            expect(await callUntargeted(guestConsented)).toMatchObject({ isError: true, payload: { errorCode: "e2ee_machine_required" } });
            expect(received).toHaveLength(9);
            // Home answers a Follow change itself, but can't read in these saved settings whether the person wants to be
            // asked: their own Machine takes it.
            await db.account.updateMany({ where: { id: { in: [accountId, guest.accountId] } }, data: { settings: "opaque-encrypted-settings" } });
            const followed = await db.session.create({ data: { accountId, tag: crypto.randomUUID(), metadata: "opaque", encryptionMode: "e2ee" } });
            const follow = (bearer: string) => call(bearer, false, { actionId: "follow.set", input: {
                receiver: { kind: "account" }, source: { kind: "session", sessionId: followed.id },
                policy: normalizeAccountFollowNotificationChoiceV1({ notificationLevel: "important", includeInVoice: false }),
            } });
            expect(await follow(consented)).toEqual({ isError: undefined, payload: { admittedTargetConfirmed: true } });
            expect(received).toHaveLength(10);
            expect(received.at(-1)).toMatchObject({ actionId: "follow.set", executionAuthorization: { binding: {
                accountId, custodianAccountId: accountId, machineId: machine.id, homeMcp: true,
            } } });
            // So do Follow defaults and a Session's tags, on the first call.
            const defaultsAction = { actionId: "follow.preferences.set",
                input: { assigned: true, direct: true, team: false, group: false } } as const;
            const defaults = (bearer: string) => call(bearer, false, defaultsAction);
            const tag = (bearer: string) => call(bearer, false, { actionId: "session.tags.set", input: { sessionIds: [followed.id], tagIds: [] } });
            for (const change of [defaults, tag]) expect.soft(await change(consented)).toEqual({ isError: undefined, payload: { admittedTargetConfirmed: true } });
            // Folder names and a new tag's name are encrypted, so their computer handles those too.
            const folders = (bearer: string) => call(bearer, false, { actionId: "session.folders.list", input: {} });
            const newTag = (bearer: string) => call(bearer, false, { actionId: "session.tags.create",
                input: { tagKey: "repairs", sortKey: null, display: { t: "plain", v: { name: "Repairs" } } } });
            for (const act of [folders, newTag]) expect.soft(await act(consented)).toEqual({ isError: undefined, payload: { admittedTargetConfirmed: true } });
            // The computer can't carry this one to Home, so it isn't sent there.
            const homeOnly = await callUntargeted(consented, "account.machineDriveReach.set", { rule: null });
            expect.soft(homeOnly).toMatchObject({ isError: true, payload: { errorCode: "e2ee_machine_required" } });
            expect.soft(homeOnly.payload).not.toHaveProperty("retryWith");
            expect.soft(received.slice(10).map(({ actionId: sent }) => sent))
                .toEqual(["follow.preferences.set", "session.tags.set", "session.folders.list", "session.tags.create"]);
            // A connection limited to another Machine doesn't reach Home either.
            expect.soft(await follow(elsewhere)).toMatchObject({ isError: true, payload: { errorCode: "credential_scope_denied" } });
            for (const bearer of [guestConsented, await oauthToken(accountId)]) for (const act of [follow, folders, newTag]) {
                expect.soft(await act(bearer)).toMatchObject({ isError: true, payload: { errorCode: "e2ee_machine_required" } });
            }
            expect(received).toHaveLength(14);
            daemon.disconnect();
            await disconnected;
            await db.machine.update({ where: { id: machine.id }, data: { active: false } });
            expect(await call(token)).toMatchObject({ isError: true, payload: { errorCode: "e2ee_machine_required" } });
            expect(await callUntargeted(consented)).toMatchObject({ isError: true, payload: { errorCode: "e2ee_machine_required" } });
            for (const change of [follow, tag, folders, newTag]) {
                expect(await change(consented)).toMatchObject({ isError: true, payload: { errorCode: "e2ee_machine_required" } });
            }
            const namedDefaults = await defaults(consented);
            expect(namedDefaults).toMatchObject({ isError: true, payload: { errorCode: "e2ee_machine_required" } });
            expect(namedDefaults.payload).not.toHaveProperty("retryWith");
            expect(await callUntargeted(consented, defaultsAction.actionId, defaultsAction.input)).toMatchObject({
                isError: true, payload: { errorCode: "e2ee_machine_required", retryWith: "machineId" },
            });
            expect(received).toHaveLength(14);
        } finally {
            daemon?.disconnect();
            await new Promise<void>(resolve => io.close(() => resolve()));
            await app.close();
        }
    });

    it("runs named Account-placed tools on the chosen or only granted Machine and never guesses one", async () => {
        // ORCH-RUNTIME act464: named tools take action_execute's optional machineId.
        const io = new Server({ transports: ["websocket"] });
        const app = Fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
        enableAuthentication(typed);
        registerRemoteMcpRoutes(typed, { dispatch: createExternalActionDaemonDispatcher({ io }) });
        io.attach(app.server);
        let daemon: ReturnType<typeof connectSocket> | undefined;
        try {
            const { accountId } = await createRotatedE2eeAccount({ seed: 43 });
            const installationId = crypto.randomUUID();
            const machine = await db.machine.create({ data: {
                id: crypto.randomUUID(), accountId, installationId, metadata: "opaque-machine-content",
                active: true, operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
            } });
            const joined = new Promise<void>((resolve, reject) => io.once("connection", socket => {
                socket.data.clientType = "machine-scoped";
                socket.data.userId = accountId;
                socket.data.machineId = machine.id;
                socket.data.verifiedMachineInstallationId = installationId;
                qualifyCurrentAccountStoredContentSocket(socket);
                Promise.resolve(socket.join(buildRpcMethodRoom({ userId: accountId,
                    method: `${machine.id}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}` }))).then(resolve, reject);
            }));
            const address = await app.listen({ port: 0, host: "127.0.0.1" });
            const received: Array<ReturnType<typeof ExternalActionDaemonDispatchRequestSchema.parse>> = [];
            daemon = connectSocket(address, { transports: ["websocket"], reconnection: false, autoConnect: false });
            // Substitute only the remote daemon process; Home placement and authorization stay real.
            daemon.on(SOCKET_RPC_EVENTS.REQUEST, (packet: SocketRpcRequestPayload, acknowledge: (response: unknown) => void) => {
                const request = ExternalActionDaemonDispatchRequestSchema.parse(packet.params);
                received.push(request);
                acknowledge({ kind: "response", body: new TextEncoder().encode(prepareExternalActionResponseEnvelopeV1({
                    v: 1, actionId: request.actionId, requestId: request.envelope.requestId,
                    execution: { ok: true, result: { readOn: request.envelope.target } },
                }).body) });
            });
            const connected = once(daemon, "connect");
            daemon.connect();
            await Promise.all([connected, joined]);
            const pat = async (owner: string, grant: ReturnType<typeof ApiTokenGrantV1Schema.parse>, plain = false) => {
                const tokenId = crypto.randomUUID();
                const label = plain ? await preparePlainAccountApiTokenLabel(owner, tokenId, "Named MCP placement")
                    : await prepareCurrentE2eeAccountApiTokenLabel(owner, tokenId, "Named MCP placement");
                return (await auth.createApiToken({ accountId: owner, tokenId, label, grant })).token;
            };
            const input = { serverId: "srv_mcp_test", environmentId: "env_named_mcp" };
            const call = async (bearer: string, actionId: Parameters<typeof getActionSpec>[0], args: object, generic = false) => {
                const response = await app.inject(remoteMcpTestRequest({ method: "POST", url: "/mcp",
                    headers: { authorization: `Bearer ${bearer}` }, payload: { jsonrpc: "2.0", id: 1, method: "tools/call",
                        params: generic ? { name: "action_execute", arguments: { actionId, input: args } }
                            : { name: findMcpToolNameForActionId(actionId), arguments: args } } }));
                expect(response.statusCode).toBe(200);
                const { result } = response.json();
                return { isError: result.isError, payload: JSON.parse(result.content[0].text) };
            };
            const full = await pat(accountId, API_TOKEN_FULL_GRANT_V1);
            const onMachine = { isError: undefined, payload: { readOn: { kind: "machine", machineId: machine.id } } };
            for (const actionId of ["deployments.environments.get", "deployments.domains.list"] as const) {
                // An unrestricted token without a Machine is told how to recover; no Machine is guessed.
                expect(await call(full, actionId, input)).toMatchObject({ isError: true,
                    payload: { errorCode: "e2ee_machine_required", retryWith: "machineId" } });
                // The chosen Machine admits it with the same binding as action_execute; the
                // selector is not part of the Action input.
                expect(await call(full, actionId, { ...input, machineId: machine.id })).toEqual(onMachine);
                expect(received.at(-1)).toMatchObject({ actionId, executionAuthorization: { binding: {
                    accountId, machineId: machine.id, homeMcp: true,
                } } });
                expect(received.at(-1)!.envelope.input).toEqual(input);
            }
            expect(received).toHaveLength(2);
            // A token scoped to exactly one Machine defaults to it.
            const scoped = await pat(accountId, ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
                targets: { machines: [machine.id], sessions: [] } }));
            expect(await call(scoped, "deployments.environments.get", input)).toEqual(onMachine);
            expect(received).toHaveLength(3);
            // A multi-Machine grant needs an explicit target. Preserve the grant owner's refusal and make no dispatch.
            const anotherMachine = await db.machine.create({ data: {
                id: crypto.randomUUID(), accountId, installationId: crypto.randomUUID(), active: false, metadata: "opaque-machine-content",
            } });
            const twoMachines = await pat(accountId, ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
                targets: { machines: [machine.id, anotherMachine.id], sessions: [] } }));
            const noSelection = await call(twoMachines, "deployments.environments.get", input);
            expect(noSelection).toEqual(await call(twoMachines, "deployments.environments.get", input, true));
            expect(noSelection).toMatchObject({ isError: true, payload: { errorCode: "credential_scope_denied" } });
            expect(received).toHaveLength(3);
            expect(await call(twoMachines, "deployments.environments.get", { ...input, machineId: machine.id })).toEqual(onMachine);
            // A Machine outside the grant gets the typed grant refusal before any receiver runs.
            const elsewhere = await pat(accountId, ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
                targets: { machines: [crypto.randomUUID()], sessions: [] } }));
            expect(await call(elsewhere, "deployments.environments.get", { ...input, machineId: machine.id }))
                .toMatchObject({ isError: true, payload: { errorCode: "credential_scope_denied" } });
            expect(received).toHaveLength(4);
            // An Action's own machineId stays its operand: an invalid input is refused before placement.
            expect(await call(full, "machines.activity.list", { machineId: machine.id, limit: "many" }))
                .toMatchObject({ isError: true, payload: { errorCode: "invalid_parameters" } });
            expect(received).toHaveLength(4);
            // Plain Accounts keep Home's own read, even for a token limited to one Machine.
            const plain = await db.account.create({ data: { encryptionMode: "plain" } });
            for (const grant of [API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
                targets: { machines: [crypto.randomUUID()], sessions: [] } })]) {
                const bearer = await pat(plain.id, grant, true);
                const named = await call(bearer, "deployments.environments.get", input);
                expect(named).toEqual(await call(bearer, "deployments.environments.get", input, true));
                expect(named.payload).not.toHaveProperty("retryWith");
                expect(named.payload.errorCode).not.toBe("e2ee_machine_required");
            }
            expect(received).toHaveLength(4);

            const pluginGrantList = "plugins.permissions.grants.list";
            const selectedActions = await pat(accountId, ApiTokenGrantV1Schema.parse({
                ...API_TOKEN_FULL_GRANT_V1,
                actions: { families: [], ids: ["deployments.environments.get"] },
                targets: { machines: [machine.id], sessions: [] },
            }));
            expect(await call(selectedActions, "deployments.environments.get", input)).toEqual(onMachine);
            expect(await call(full, pluginGrantList, { machineId: machine.id })).toEqual(onMachine);
            const beforeRefusal = received.length;
            expect(await call(selectedActions, pluginGrantList, { machineId: machine.id }))
                .toMatchObject({ isError: true, payload: { errorCode: "credential_scope_denied" } });
            expect(received).toHaveLength(beforeRefusal);
        } finally {
            daemon?.disconnect();
            await new Promise<void>(resolve => io.close(() => resolve()));
            await app.close();
        }
    });

    it("dispatches admitted Workflow Machine and Project targets in parity with HTTP", async () => {
        const io = new Server({ transports: ["websocket"] });
        const dispatch = createExternalActionDaemonDispatcher({ io });
        const app = createTestApp(dispatch);
        registerExternalActionRoutes(app, { dispatch });
        io.attach(app.server);
        let daemon: ReturnType<typeof connectSocket> | undefined;
        try {
            const plain = await db.account.create({ data: { encryptionMode: "plain" } });
            const installationId = crypto.randomUUID();
            const machine = await db.machine.create({ data: {
                id: crypto.randomUUID(), accountId: plain.id, installationId,
                metadata: encodePlainMachineStoredContent({ host: "mcp-fixture", platform: "linux", happyCliVersion: "test" }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, "base64"),
                active: true,
                operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1,
            } });
            const pat = await auth.createApiToken({
                accountId: plain.id, tokenId: crypto.randomUUID(),
                label: await preparePlainAccountApiTokenLabel(plain.id, "Plain remote MCP"),
            });
            const { accountId: e2eeId } = await createRotatedE2eeAccount({ seed: 39 });
            const e2eeTokenId = crypto.randomUUID();
            const e2eePat = await auth.createApiToken({
                accountId: e2eeId, tokenId: e2eeTokenId,
                label: await prepareCurrentE2eeAccountApiTokenLabel(e2eeId, e2eeTokenId, "E2EE remote MCP"),
            });
            const daemonMethod = `${machine.id}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`;
            const joined = new Promise<void>((resolve, reject) => io.once("connection", (socket) => {
                socket.data.clientType = "machine-scoped";
                socket.data.userId = plain.id;
                socket.data.machineId = machine.id;
                socket.data.verifiedMachineInstallationId = installationId;
                qualifyCurrentAccountStoredContentSocket(socket);
                Promise.resolve(socket.join(buildRpcMethodRoom({ userId: plain.id, method: daemonMethod }))).then(resolve, reject);
            }));
            const address = await app.listen({ port: 0, host: "127.0.0.1" });
            daemon = connectSocket(address, { transports: ["websocket"], reconnection: false, autoConnect: false });
            const received: Array<ReturnType<typeof ExternalActionDaemonDispatchRequestSchema.parse>> = [];
            let dropNextReply = false;
            const contributedId = "acme.design/actions/freeze";
            const createAction = WORKFLOW_DEFINITION_CREATE_ACTION_ID_V1;
            const storedWorkflow: { artifact: Awaited<ReturnType<WorkflowDefinitionArtifactOperations["read"]>> } = { artifact: null };
            const workflowDefinitions = createWorkflowDefinitionActions({
                artifactStore: {
                    list: async () => ({ items: [] }),
                    read: async id => storedWorkflow.artifact?.artifactId === id ? storedWorkflow.artifact : null,
                    create: async request => {
                        storedWorkflow.artifact = { ...request, ownerAccountId: plain.id, access: "owner",
                            updatedAt: 1, revision: { headerVersion: 1, bodyVersion: 1 } };
                    },
                    update: async () => { throw new Error("Unexpected Artifact update"); },
                    delete: async () => { throw new Error("Unexpected Artifact deletion"); },
                },
                encodeListCursor: row => row.artifactId,
                saveWorkflowSchedule: async () => {
                    throw Object.assign(new Error("Schedule already exists"), { code: "automation_create_conflict", status: 409 });
                },
            });
            // The socket stands in for the daemon, using the real Workflow owner for the save.
            daemon.on(SOCKET_RPC_EVENTS.REQUEST, async (packet: SocketRpcRequestPayload, acknowledge: (response: unknown) => void) => {
                const dispatch = ExternalActionDaemonDispatchRequestSchema.parse(packet.params);
                received.push(dispatch);
                if (dropNextReply) {
                    daemon?.disconnect();
                    return;
                }
                const definition = { id: contributedId };
                const requestId = dispatch.envelope.requestId;
                const execution = dispatch.actionId === createAction
                    ? await workflowDefinitions.create(WorkflowDefinitionCreateRequestV1Schema.parse(dispatch.envelope.input), undefined, {
                        surface: "ui", authority: "present_user", runtimeAccountId: plain.id, actionCaller: { kind: "host" },
                    }).then(result => ({ ok: true as const, result }), (error: unknown) => ({
                        ...normalizeWorkflowActionThrownError(error, undefined, false, createAction),
                        requestId,
                    }))
                    : { ok: true as const, result: dispatch.actionId === "action.spec.search" ? { actionSpecs: [definition] }
                        : dispatch.actionId === "action.spec.get" ? { actionSpec: definition }
                        : { admittedTargetConfirmed: true } };
                const prepared = prepareExternalActionResponseEnvelopeV1({ v: 1, actionId: dispatch.actionId, requestId, execution });
                acknowledge({ kind: "response", body: new TextEncoder().encode(prepared.body) });
            });
            const connected = once(daemon, "connect");
            daemon.connect();
            await Promise.all([connected, joined]);
            const actionId = "machines.provisioners.check";
            const tool = findMcpToolNameForActionId(actionId);
            const input = {
                homeId: "srv_mcp_test",
                controller: { machineId: machine.id, installationId },
                contribution: { pluginId: "acme.compute", localId: "cloud" },
            };
            const call = async (token: string, name = tool, args: object = input) => {
                const request = remoteMcpTestRequest({
                    method: "POST", url: "/mcp", headers: { authorization: `Bearer ${token}` },
                    payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
                });
                const response = await fetch(address + "/mcp", {
                    method: "POST",
                    headers: new Headers({ ...Object.fromEntries(Object.entries(request.headers ?? {}).map(
                        ([name, value]) => [name, String(value)],
                    )), "content-type": "application/json" }),
                    body: JSON.stringify(request.payload),
                });
                const body = await response.text();
                expect(response.status, body).toBe(200);
                const { result } = JSON.parse(body);
                return { isError: result.isError, payload: JSON.parse(result.content[0].text) };
            };
            expect(await call(pat.token)).toEqual({ isError: undefined, payload: { admittedTargetConfirmed: true } });
            expect(received).toMatchObject([{
                actionId,
                envelope: { v: 1, target: { kind: "machine", machineId: machine.id }, input },
                executionAuthorization: { binding: { accountId: plain.id, machineId: machine.id } },
            }]);

            expect(await call(e2eePat.token)).toMatchObject({
                isError: true, payload: { errorCode: "target_not_local" },
            });
            expect(received).toHaveLength(1);

            const contributed = { actionId: contributedId, machineId: machine.id, input: { frame: "a" } };
            const limited = await auth.createApiToken({
                accountId: plain.id, tokenId: crypto.randomUUID(),
                label: await preparePlainAccountApiTokenLabel(plain.id, "Exact Action remote MCP"),
                grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
                    actions: { families: [], ids: [contributedId] },
                }),
            });
            expect(await call(limited.token, "action_execute", contributed)).toEqual({
                isError: undefined, payload: { admittedTargetConfirmed: true },
            });
            expect(received.at(-1)).toMatchObject({
                actionId: "action.invoke",
                envelope: { v: 1, target: { kind: "machine", machineId: machine.id },
                    input: { action: { pluginId: "acme.design", localId: "freeze" }, input: { frame: "a" } } },
                executionAuthorization: { binding: { accountId: plain.id, credentialId: expect.any(String),
                    contributedActionId: contributedId, homeMcp: true } },
            });
            expect(await call(limited.token, "action_execute", { ...contributed, actionId: "acme.design/actions/delete" })).toMatchObject({
                isError: true, payload: { errorCode: "credential_scope_denied" },
            });
            expect(await call(e2eePat.token, "action_execute", contributed)).toMatchObject({
                isError: true, payload: { errorCode: "target_not_local" },
            });
            const foreign = await db.account.create({ data: { encryptionMode: "plain" } });
            const foreignPat = await auth.createApiToken({
                accountId: foreign.id, tokenId: crypto.randomUUID(),
                label: await preparePlainAccountApiTokenLabel(foreign.id, "Foreign Account remote MCP"),
            });
            expect(await call(foreignPat.token, "action_execute", contributed)).toMatchObject({
                isError: true, payload: { errorCode: "target_not_local" },
            });
            expect(received).toHaveLength(2);

            expect(await call(limited.token, "action_execute", {
                actionId: "action.spec.search", machineId: machine.id, input: { query: "freeze" },
            })).toEqual({ isError: undefined, payload: { actionSpecs: [{ id: contributedId }] } });
            expect(await call(limited.token, "action_execute", {
                actionId: "action.spec.get", machineId: machine.id, input: { id: contributedId },
            })).toEqual({ isError: undefined, payload: { actionSpec: { id: contributedId } } });
            expect(received.slice(2)).toMatchObject([
                { actionId: "action.spec.search", executionAuthorization: { binding: { homeMcp: true } } },
                { actionId: "action.spec.get", executionAuthorization: { binding: { homeMcp: true } } },
            ]);

            const workflowActionId = WORKFLOW_DEFINITION_GET_ACTION_ID_V1;
            const otherMachine = await db.machine.create({ data: {
                id: crypto.randomUUID(), accountId: plain.id, installationId: crypto.randomUUID(),
                metadata: machine.metadata, dataEncryptionKey: machine.dataEncryptionKey,
                active: true, operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1,
            } });
            const workflowPat = await auth.createApiToken({
                accountId: plain.id, tokenId: crypto.randomUUID(),
                label: await preparePlainAccountApiTokenLabel(plain.id, "Exact Workflow Machine parity"),
                grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
                    actions: { families: [], ids: [workflowActionId] },
                    targets: { machines: [machine.id], sessions: [] },
                }),
            });
            const callBoth = async (machineId?: string) => {
                const input = { definitionId: crypto.randomUUID() };
                const http = await app.inject({
                    method: "POST", url: `/v1/actions/${workflowActionId}`,
                    headers: { authorization: `Bearer ${workflowPat.token}` },
                    payload: { v: 1, requestId: crypto.randomUUID(), input,
                        ...(machineId ? { target: { kind: "machine", machineId } } : {}) },
                });
                const mcp = await call(workflowPat.token, "action_execute", {
                    actionId: workflowActionId, input, ...(machineId ? { machineId } : {}),
                });
                return { http: http.json(), mcp };
            };
            const selected = await callBoth(machine.id);
            expect(selected.http.execution).toEqual({ ok: true, result: { admittedTargetConfirmed: true } });
            expect(selected.mcp).toEqual({ isError: undefined, payload: selected.http.execution.result });
            const denied = await callBoth(otherMachine.id);
            expect(denied.http.error).toBe("credential_scope_denied");
            expect(denied.mcp).toMatchObject({ isError: true, payload: { errorCode: denied.http.error } });
            const absent = await callBoth();
            expect(absent.http.execution).toMatchObject({ ok: false, errorCode: "target_required" });
            expect(absent.mcp).toMatchObject({ isError: true, payload: { errorCode: absent.http.execution.errorCode } });
            expect(received.slice(4)).toMatchObject([
                { actionId: workflowActionId, envelope: { target: { kind: "machine", machineId: machine.id } } },
                { actionId: workflowActionId, envelope: { target: { kind: "machine", machineId: machine.id } },
                    executionAuthorization: { binding: { homeMcp: true } } },
            ]);

            const startAction = WORKFLOW_RUN_START_ACTION_ID_V1;
            const startTool = findMcpToolNameForActionId(startAction);
            const saved = { kind: "saved", definitionId: crypto.randomUUID(), revision: { headerVersion: 1, bodyVersion: 2 } };
            const startInput = () => ({ runId: crypto.randomUUID(), source: saved });
            const startPat = await auth.createApiToken({
                accountId: plain.id, tokenId: crypto.randomUUID(),
                label: await preparePlainAccountApiTokenLabel(plain.id, "Exact Workflow Project parity"),
                grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
                    actions: { families: [], ids: [startAction] },
                    targets: { machines: [machine.id], sessions: [] },
                }),
            });
            const projectTarget = { machineId: machine.id, directory: "/workspace/saved-workflow", workspaceRefId: "workspace-one" };
            const inputFromHttp = startInput();
            const httpStart = await app.inject({
                method: "POST", url: `/v1/actions/${startAction}`,
                headers: { authorization: `Bearer ${startPat.token}` },
                payload: { v: 1, requestId: crypto.randomUUID(), input: inputFromHttp,
                    target: { kind: "machine", machineId: machine.id, project: projectTarget } },
            });
            const started = { admittedTargetConfirmed: true };
            expect(httpStart.json().execution, httpStart.body).toEqual({ ok: true, result: started });

            const inputFromNamed = startInput();
            const { runId: _unnamed, ...inputFromGeneric } = startInput();
            expect.soft(await call(startPat.token, startTool, { ...inputFromNamed, projectTarget }))
                .toEqual({ isError: undefined, payload: started });
            expect.soft(await call(startPat.token, "action_execute", { actionId: startAction, input: inputFromGeneric, projectTarget }))
                .toEqual({ isError: undefined, payload: started });
            expect.soft(received.slice(6)).toMatchObject([inputFromHttp, inputFromNamed, { runId: expect.any(String), ...inputFromGeneric }].map(input => ({
                actionId: startAction,
                envelope: { input, target: { kind: "machine", machineId: machine.id, project: projectTarget } },
                executionAuthorization: { binding: { accountId: plain.id, machineId: machine.id } },
            })));

            const beforeRejected = received.length;
            expect.soft(await call(startPat.token, startTool, { ...startInput(),
                projectTarget: { ...projectTarget, machineId: otherMachine.id },
            })).toMatchObject({ isError: true, payload: { errorCode: "credential_scope_denied" } });
            expect.soft(await call(startPat.token, "action_execute", { actionId: startAction, input: startInput(),
                machineId: machine.id, projectTarget: { ...projectTarget, machineId: otherMachine.id },
            })).toMatchObject({ isError: true, payload: { errorCode: "invalid_parameters" } });
            expect(received).toHaveLength(beforeRejected);

            const createPat = await auth.createApiToken({
                accountId: plain.id, tokenId: crypto.randomUUID(),
                label: await preparePlainAccountApiTokenLabel(plain.id, "Workflow author"),
                grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
                    actions: { families: [], ids: [createAction] },
                }),
            });
            const definitionId = crypto.randomUUID();
            const failure = await call(createPat.token, "action_execute", {
                actionId: createAction, machineId: machine.id, input: {
                    definitionId, metadata: { title: "Review" },
                    definition: { version: 1,
                        defaults: { agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.claude", localId: "claude" } } },
                        blocks: [{ kind: "step", id: "prompt", document: { text: "Review", references: [], attachments: [] },
                            input: [], result: { kind: "text" } }],
                    },
                    schedule: { project: { machineId: machine.id, directory: "/workspace" }, triggers: [{
                        triggerId: crypto.randomUUID(),
                        trigger: { kind: "schedule", enabled: true,
                            schedule: { kind: "interval", scheduleExpr: null, everyMs: 60_000, timezone: null } },
                    }] },
                },
            });
            expect.soft(failure).toMatchObject({ isError: true, payload: {
                errorCode: "currentness_conflict", effectAttempted: true,
                requestId: received.at(-1)?.envelope.requestId,
                workflowScheduleRecovery: { definitionId },
                failureCause: { phase: createAction, errorClass: "Error", errorCode: "automation_create_conflict", httpStatus: 409 },
            } });

            expect(storedWorkflow.artifact?.artifactId).toBe(definitionId);
            expect(received).toHaveLength(beforeRejected + 1);

            const socket = [...io.sockets.sockets.values()][0]!;
            const disconnected = once(socket, "disconnect");
            dropNextReply = true;
            const unknown = await call(pat.token);
            await disconnected;
            expect(received).toHaveLength(beforeRejected + 2);
            expect.soft(unknown).toMatchObject({
                isError: true, payload: { errorCode: "action_outcome_unknown",
                    requestId: received.at(-1)?.envelope.requestId,
                    diagnostic: { reason: "daemon_acknowledgement_lost" } },
            });
            expect(await call(pat.token)).toMatchObject({
                isError: true, payload: { errorCode: "machine_offline", details: { reason: "machine_offline" } },
            });
            expect(await call(foreignPat.token)).toMatchObject({
                isError: true, payload: { errorCode: "target_not_local" },
            });
            expect(received).toHaveLength(beforeRejected + 2);
        } finally {
            daemon?.disconnect();
            await io.close();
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
            const response = await app.inject(remoteMcpTestRequest({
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
            }));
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
            const beforeRevoke = await app.inject(remoteMcpTestRequest({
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
            }));
            expect(beforeRevoke.statusCode).toBe(200);

            const revoked = await auth.revokeApiToken({
                accountId: account.id,
                tokenId,
            });
            expect(revoked.revoked).toBe(true);

            const afterRevoke = await app.inject(remoteMcpTestRequest({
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
            }));
            expect(afterRevoke.statusCode).toBe(401);
        } finally {
            await app.close();
        }
    });

    it("projects Machine account catalogs in the Home MCP tool reply and preserves a Machine refusal", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const pat = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Catalog reader"), grant: API_TOKEN_FULL_GRANT_V1 });
        const actionId = "connectedServices.catalog.list";
        const service = { pluginId: "happier.agent.codex", localId: "openai-codex" };
        const ref = { service, accountId: "work" };
        const described = {
            status: "described", service, occurrenceId: "fixture-generation", sourceCustody: { kind: "host" },
            descriptor: { id: service.localId, title: "Codex", authentication: {
                defaultModeId: "manual", modes: [{ id: "manual", kind: "manual", outcomeReconciliation: "none",
                    fields: [{ id: "input", title: "Input", schema: { type: "string" }, secret: false }] }],
            } },
            accounts: [{ ref, status: "connected", authenticationModeId: "manual", configurationReady: true,
                configurationRevision: null, revisionSemantics: "legacy_unfenced", credentialRevision: null,
                displayName: "catalog@example.test", providerIdentity: { email: "catalog@example.test" } }],
        };
        const refused = { status: "unavailable", code: "fixture_service_unavailable" };
        let machineResult: unknown = described;
        const dispatch: ExternalActionDaemonDispatcher = async req => {
            expect(req.envelope.target).toEqual({ kind: "machine", machineId: "catalog-machine" });
            return { kind: "response", prepared: prepareExternalActionResponseEnvelopeV1({ v: 1,
                actionId: req.actionId, requestId: req.envelope.requestId, execution: { ok: true, result: machineResult },
            }) };
        };
        const app = createTestApp(dispatch);
        await app.ready();
        try {
            const read = async () => {
                const response = await app.inject(remoteMcpTestRequest({ method: "POST", url: "/mcp",
                    headers: { authorization: `Bearer ${pat.token}`, "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
                    payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: {
                        name: ACTION_EXECUTE_TOOL_NAME, arguments: { actionId, input: { service, machineId: "catalog-machine" } },
                    } },
                }));
                expect(response.statusCode).toBe(200);
                const result = response.json().result;
                expect(result?.isError, result?.content?.[0]?.text).not.toBe(true);
                return result.content[0].text as string;
            };
            const answer = await read();
            expect(JSON.parse(answer)).toMatchObject({ status: "described", accounts: [{ ref, status: "connected" }] });
            expect(answer).not.toContain("@");
            machineResult = refused;
            expect(JSON.parse(await read())).toEqual(refused);
        } finally {
            await app.close();
        }
    });

    it("resolves nested Machine controller targets for O-MACH reads", async () => {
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

            const allowedCheck = await app.inject(remoteMcpTestRequest({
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
            }));
            expect(allowedCheck.statusCode).toBe(200);
            const allowedCheckBody = allowedCheck.json();
            expect(allowedCheckBody.result.isError, allowedCheckBody.result.content[0].text).not.toBe(true);
            expect(dispatchedCalls).toEqual([
                {
                    actionId: "machines.provisioners.check",
                    target: { kind: "machine", machineId: "ctrl-allowed" },
                },
            ]);

        } finally {
            await app.close();
        }
    });
});
