import { MACHINE_REPAIR_ACTION_IDS_V1 } from '@happier-dev/protocol/machines/managed/repairActionIdsV1';
import { registerManagedRepairActions } from '../machines/registerManagedRepairActions';
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from "@happier-dev/protocol/plans/happierCloudPlansCatalog";
import Fastify from "fastify";
import { Server } from "socket.io";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";
import { readRemoteMcpTestResponse, remoteMcpTestRequest } from "./remoteMcpTestWire";

import {
    getActionSpec,
    listActionSpecMcpToolBindings,
    PublicActionIdSchema,
} from "@happier-dev/protocol/actions/actionSpecs";
import {
    COMMUNITY_INDEX_ACTION_IDS_V1,
    SESSION_TRANSCRIPT_GET_ACTION_ID_V1,
    SESSION_SUBAGENTS_GET_ACTION_ID,
    SESSION_SUBAGENTS_LIST_ACTION_ID,
    SUPPORTER_RING_SET_ACTION_ID_V1,
    type ActionId,
} from "@happier-dev/protocol/actions/actionIds";
import {
    ACTION_POLICY_ACTION_IDS,
    ACTION_POLICY_GET_ACTION_ID,
    isApprovalRuleChangeActionId,
} from "@happier-dev/protocol/actions/actionPolicyActionIds";
import { BROWSER_BRIDGE_ACTION_IDS } from "@happier-dev/protocol/actions/actionIdsBrowser";
import { BrowserBridgeStatusResultV1Schema } from "@happier-dev/protocol/actions/browserBridgeActions";
import { SIDE_CHAT_ACTION_IDS } from "@happier-dev/protocol/actions/sideChatActionIds";
import { isActionExecutableFromStandaloneMcp } from "@happier-dev/protocol/actions/actionToolExposure";
import { isHomeDomainActionIdV1 } from "@happier-dev/protocol/actions/homeDomainActionFamily";
import { WORKFLOW_ACTION_IDS_V1, WorkflowActionOutputSchemasV1 } from "@happier-dev/protocol/workflows/actionsV1";
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1";
import { buildEmbedParentGrantV1, EmbedConfigV1Schema } from "@happier-dev/protocol/embed";
import { SessionTranscriptGetSemanticSuccessSchema } from "@happier-dev/protocol/actions/specs/session/transcript";
import { extractSemanticTranscriptItemFromDecryptedPayload } from "../../../../../../cli/src/session/services/transcript/extractSemanticTranscriptItem";
import { createActionExecutor, prepareExternalActionResponseEnvelopeV1 } from "@happier-dev/protocol/actions";
import {
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from "@happier-dev/protocol";
import { createPlainSessionOwnerMetadataEnvelopeV1 } from "@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1";
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1 } from "@happier-dev/protocol/reports/reportDigestActionV1";
import {
    MCP_PROTOCOL_VERSION_2025_11_25,
    MCP_PROTOCOL_VERSION_2026_07_28,
} from "@happier-dev/protocol/mcp/protocol2026V1";
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema } from "@happier-dev/protocol/auth/apiTokenGrant";
import { USAGE_PRICE_ACTION_IDS, USAGE_QUERY_ACTION_ID_V1 } from "@happier-dev/protocol/usage/usageActionIdsV1";
import {
    CommunityIndexFollowingV1Schema,
    CommunityIndexPublishInputV1Schema,
    RegistryAssetPackPayloadV1Schema,
} from "@happier-dev/protocol/registries";
import { UsageModelPriceCatalogSchema } from "@happier-dev/protocol/usage/usageModelPriceSchemas";

import { auth } from "@/app/auth/auth";
import { storePlainAccountSettingsDbValue } from "@/app/encryption/accountSettingsStorage";
import { registerAccountAvatarRoutes } from "@/app/api/routes/account/registerAccountAvatarRoutes";
import { registerAccountProfileRoute } from "@/app/api/routes/account/registerAccountProfileRoute";
import { registerAccountUsageRoutes } from "@/app/api/routes/account/registerAccountUsageRoutes";
import { registerAccountUsernameRoute } from "@/app/api/routes/account/registerAccountUsernameRoute";
import { registerSavedSecretResourceRoutes } from "@/app/api/routes/account/registerSavedSecretResourceRoutes";
import { homeDomainActionPathForMethod } from "@/app/api/routes/actions/homeDomainActionRoute";
import { registerAccountApiTokenManagementRoutes } from "@/app/api/routes/auth/registerAccountApiTokenManagementRoutes";
import { registerAccountSignInRoutes } from "@/app/api/routes/auth/registerAccountSignInRoutes";
import { connectConnectExternalRoutes } from "@/app/api/routes/connect/connectRoutes.connectExternal";
import { registerMachineDriveReachRoutes } from "@/app/api/routes/machines/registerMachineDriveReachRoutes";
import { registerMachineMaintenanceRoutes } from "@/app/api/routes/machines/registerMachineMaintenanceRoutes";
import { sessionRoutes } from "@/app/api/routes/session/sessionRoutes";
import { userRoutes } from "@/app/api/routes/user/userRoutes";
import type { Fastify as AppFastify } from "@/app/api/types";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import { createExternalActionDaemonDispatcher, type ExternalActionDaemonDispatcher } from "@/app/api/socket/externalActionDispatcher";
import { registerExternalActionRoutes } from "@/app/api/routes/actions/registerExternalActionRoutes";
import { registerHomeEconomicsRoutes } from "@/app/economics/homeEconomicsRoutes";
import { TEAM_SHARED_RESOURCES_SUMMARY_ACTION_ID_V1, TEAM_UPDATE_ACTION_ID_V1 } from "@happier-dev/protocol/teams/actionIdsV1";
import { PROJECT_SOURCE_LIST_ACTION_ID_V1, PROJECT_SOURCE_READ_ACTION_ID_V1 } from "@happier-dev/protocol/actions/specs/projectSourcesActionIdsV1";
import { projectSourceRoutes } from "@/app/api/routes/projects/projectSourceRoutes";
import { createProjectSourceInTx } from "@/app/projects/sources/projectSourceService";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { inTx } from "@/storage/inTx";
import { connect } from "../../../../../../../packages/sdk/src/index";
import { createAccountServerActionDeps } from "../../../../../../cli/src/api/accountServerActionDeps";
import { createCliProjectSourceActionDeps } from "../../../../../../cli/src/session/actions/projectSourceActionDeps";
import { registerReviewReadRoutes } from "@/app/reviews/readRoutes";
import { registerTeamRoutes } from "@/app/teams/registerTeamRoutes";
import { registerTeamMemberRoutes } from "@/app/teams/memberships/registerTeamMemberRoutes";
import { registerTeamBillingRoutes } from "@/app/billing/registerTeamBillingRoutes";
import { createPolarClient } from "@/app/billing/polarClient";
import { registerSupporterRoutes } from "@/app/billing/registerSupporterRoutes";
import { generateSupporterCode } from "@/app/billing/supporterRecords";
import { registerCommunityIndexRoutes } from "@/app/api/routes/communityIndex/registerCommunityIndexRoutes";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import {
    prepareCurrentE2eeAccountApiTokenLabel,
    preparePlainAccountApiTokenLabel,
} from "@/testkit/privateLabelFixture";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";

import { registerRemoteMcpRoutes } from "./registerRemoteMcpRoutes";

function createComposedParityApp(dispatch?: ExternalActionDaemonDispatcher): AppFastify {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    enableAuthentication(typed);
    registerCommunityIndexRoutes(typed);
    registerExternalActionRoutes(typed, dispatch ? { dispatch } : {});
    registerRemoteMcpRoutes(typed, dispatch ? { dispatch } : {});
    return typed;
}

/** One Action over MCP, without a computer. */
async function callMcpAction(app: AppFastify, token: string, actionId: ActionId, input: object) {
    const response = await app.inject(remoteMcpTestRequest({ method: "POST", url: "/mcp", headers: { authorization: `Bearer ${token}` },
        payload: { jsonrpc: "2.0", id: 1, method: "tools/call",
            params: { name: "action_execute", arguments: { actionId, input } } } }));
    const { result } = readRemoteMcpTestResponse(response) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    return { failed: result.isError === true, body: JSON.parse(result.content[0].text) };
}

describe("Cross-Surface Action Parity (Spec × External Remote MCP × HTTP API)", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-cross-surface-parity-",
            initAuth: true,
            initEncrypt: true,
            env: {
                AUTH_REQUIRED_LOGIN_PROVIDERS: "",
                AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: "0",
                HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: "1",
            },
        });
    }, 120_000);

    afterEach(async () => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        harness?.resetEnv();
    });

    afterAll(async () => {
        await harness?.close();
    });

    it("uses the issued Read-only bearer for a safe read and refuses file content", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const issue = async (grant: unknown) => auth.createApiToken({
            accountId: account.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Read-only Actions"),
            grant: ApiTokenGrantV1Schema.parse(grant),
        });
        const app = createComposedParityApp(createExternalActionDaemonDispatcher({ io: new Server() }));
        registerAccountUsageRoutes(app);
        const call = (token: string, actionId: ActionId, input: object, machineId?: string) => app.inject({
            method: "POST", url: `/v1/actions/${actionId}`,
            headers: { authorization: `Bearer ${token}` },
            payload: { v: 1, requestId: crypto.randomUUID(), input,
                ...(machineId ? { target: { kind: "machine", machineId } } : {}) },
        });

        try {
            const full = await issue(API_TOKEN_FULL_GRANT_V1);
            const fullList = await call(full.token, USAGE_PRICE_ACTION_IDS.get, {});
            expect(fullList.statusCode, fullList.body).toBe(200);
            expect(fullList.json()).toMatchObject({ execution: { ok: true } });

            const readOnly = ApiTokenGrantV1Schema.parse({
                ...API_TOKEN_FULL_GRANT_V1, approvalProfile: { profileId: "builtin:read_only" },
            });
            await auth.updateApiToken({ accountId: account.id, tokenId: full.tokenId, grant: readOnly });
            const reopened = await auth.listApiTokens(account.id, { tokenId: full.tokenId });
            expect(reopened).toMatchObject([{ tokenId: full.tokenId, grant: readOnly }]);
            const listed = await call(full.token, USAGE_PRICE_ACTION_IDS.get, {});
            expect(listed.statusCode, listed.body).toBe(200);
            expect(listed.json()).toMatchObject({ execution: { ok: true } });

            const refused = await call(full.token, "scm.file.read", {
                cwd: "/fixture", path: "README.md", selector: { commit: "a".repeat(40) },
            }, "fixture-machine");
            expect(refused.statusCode, refused.body).toBe(403);
            expect(refused.json()).toMatchObject({ error: "credential_scope_denied" });

            await auth.revokeApiToken({ accountId: account.id, tokenId: full.tokenId });
            const revoked = await call(full.token, USAGE_PRICE_ACTION_IDS.get, {});
            expect(revoked.statusCode, revoked.body).toBe(401);
        } finally {
            await app.close();
        }
    });

    it("keeps the transcript continuation when a visitor's Action answer omits an event", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: "plain", active: true, metadata: "{}" },
        });
        const embedConfig = EmbedConfigV1Schema.parse({
            v: 1, ui: { attachments: false }, newChat: null, organization: { folderId: null, tagIds: [] }, style: null,
        });
        const parent = await auth.createApiToken({
            accountId: owner.id, tokenId: crypto.randomUUID(), label: await preparePlainAccountApiTokenLabel(owner.id, "Chat"),
            embedConfig, grant: buildEmbedParentGrantV1({ send: false, approve: false, changeModel: false, models: null,
                permissionModes: null, sites: ["https://embed.test"], create: null }, embedConfig),
        });
        const accountKey = await auth.createApiToken({
            accountId: owner.id, tokenId: crypto.randomUUID(), label: await preparePlainAccountApiTokenLabel(owner.id, "Transcript"),
        });
        const actionId = SESSION_TRANSCRIPT_GET_ACTION_ID_V1;
        const extract = (id: string, seq: number, messageRole: "agent" | "event", decrypted: unknown, includeRaw: boolean) =>
            extractSemanticTranscriptItemFromDecryptedPayload({
                decrypted, row: { id, seq, createdAt: seq, messageRole }, index: seq - 1,
                options: { mode: "transcript", includeEvents: true, includeRaw },
            }).item;
        const event = { role: "agent", content: { type: "event", data: { type: "message", message: "Started helper helper-7" } } };
        const assistant = { role: "agent", content: { type: "text", text: "The answer" } };
        const page = {
            ok: true as const, sessionId: session.id, hasMore: true, nextCursor: "3",
            diagnostics: { rawRowsScanned: 3, pagesFetched: 1, scanLimitReached: false, payloadTruncations: 0 },
        };
        // Build the Machine's success payload at its semantic reader and replace only the remote delivery boundary.
        const app = createComposedParityApp(async ({ actionId: dispatchedAction, envelope }) => ({
            kind: "response",
            prepared: prepareExternalActionResponseEnvelopeV1({
                v: 1, actionId: dispatchedAction, requestId: envelope.requestId,
                execution: { ok: true, result: { ...page, items: [
                    extract("event-text", 1, "event", event, false),
                    extract("event-raw", 2, "event", event, true),
                    extract("answer", 3, "agent", assistant, false),
                ] } },
            }),
        }));
        registerAccountApiTokenManagementRoutes(app);
        sessionRoutes(app);
        const headers = (token: string) => ({
            authorization: `Bearer ${token}`,
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
        });
        const input = { sessionId: session.id, includeEvents: true };
        const callHttp = async (token: string) => {
            const response = await app.inject({
                method: "POST", url: `/v1/actions/${actionId}`, headers: headers(token),
                payload: { v: 1, requestId: crypto.randomUUID(), input },
            });
            expect(response.statusCode, response.body).toBe(200);
            const { execution } = response.json();
            expect(execution).toMatchObject({ ok: true });
            return SessionTranscriptGetSemanticSuccessSchema.parse(execution.result);
        };
        try {
            const endpoint = await app.listen({ port: 0, host: "127.0.0.1" });
            const sdk = connect({ endpoint, token: parent.token });
            const visitor = await sdk.embed.createCredential({ sessionId: session.id, expiresInSeconds: 600,
                embedPublicKey: Buffer.alloc(XWING_DRAFT11_PUBLIC_KEY_BYTES).toString("base64url") }).finally(() => sdk.close());

            await expect(callHttp(accountKey.token)).resolves.toMatchObject({ ...page, items: [
                { id: "event-text", text: "Started helper helper-7" },
                { id: "event-raw", raw: event },
                { id: "answer", text: "The answer" },
            ] });
            const http = await callHttp(visitor.token);
            const mcp = await callMcpAction(app, visitor.token, actionId, input);
            expect(mcp.failed, JSON.stringify(mcp.body)).toBe(false);
            expect([http, SessionTranscriptGetSemanticSuccessSchema.parse(mcp.body)]).toMatchObject([
                { ...page, items: [{ id: "answer", text: "The answer" }] },
                { ...page, items: [{ id: "answer", text: "The answer" }] },
            ]);
        } finally {
            await app.close();
        }
    });

    it("preserves browser bridge status and its refusal message over HTTP and remote MCP", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const pat = await auth.createApiToken({
            accountId: account.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Browser bridge parity"),
        });
        const actionId = "browser.bridge.status";
        const result = BrowserBridgeStatusResultV1Schema.parse({ status: "not_installed", attachedTabCount: 0 });
        const refusal = {
            ok: false as const,
            errorCode: "permission_denied",
            error: "This Machine does not belong to the requesting Account.",
        };
        // The socket to the daemon is the boundary. Both public ingress routes,
        // token admission and the real response projection run inside Fastify.
        const dispatch: ExternalActionDaemonDispatcher = async request => ({
            kind: "response",
            prepared: prepareExternalActionResponseEnvelopeV1({
                v: 1,
                actionId: request.actionId,
                requestId: request.envelope.requestId,
                execution: request.envelope.target?.kind === "machine" && request.envelope.target.machineId === "owned-machine"
                    ? { ok: true, result }
                    : refusal,
            }),
        });
        const app = createComposedParityApp(dispatch);
        const headers = {
            authorization: `Bearer ${pat.token}`,
            "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
        };
        const toolName = getActionSpec(actionId).bindings?.mcpToolName;
        const callMcp = async (args: object) => {
            const response = await app.inject(remoteMcpTestRequest({
                method: "POST", url: "/mcp", headers,
                payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: toolName, arguments: args } },
            }));
            expect(response.statusCode, response.body).toBe(200);
            return readRemoteMcpTestResponse(response) as { result: { isError?: boolean; content: Array<{ text: string }> } };
        };
        const callHttp = (machineId: string) => app.inject({
            method: "POST", url: `/v1/actions/${actionId}`, headers,
            payload: { v: 1, requestId: crypto.randomUUID(), target: { kind: "machine", machineId }, input: { machineId } },
        });
        try {
            const http = await callHttp("owned-machine");
            expect(http.statusCode).toBe(200);
            expect(BrowserBridgeStatusResultV1Schema.parse(http.json().execution.result)).toEqual(result);
            const mcp = await callMcp({ machineId: "owned-machine" });
            expect(mcp.result.isError).toBeUndefined();
            expect(JSON.parse(mcp.result.content[0].text)).toEqual(result);

            const deniedHttp = await callHttp("other-machine");
            expect(deniedHttp.statusCode).toBe(200);
            expect(deniedHttp.json().execution).toMatchObject(refusal);
            const deniedMcp = await callMcp({ machineId: "other-machine" });
            expect(deniedMcp.result.isError).toBe(true);
            expect(JSON.parse(deniedMcp.result.content[0].text)).toMatchObject({
                errorCode: refusal.errorCode,
                message: refusal.error,
            });

            const invalidMcp = await callMcp({ machineId: 7 });
            expect(invalidMcp.result.isError).toBe(true);
            expect(JSON.parse(invalidMcp.result.content[0].text)).toMatchObject({ errorCode: "invalid_parameters" });
        } finally {
            await app.close();
        }
    });

    it("verifies canonical spec, standalone MCP tools/list, and safety annotations across all landed 0.3 feature families", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const pat = await auth.createApiToken({
            accountId: account.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Parity"),
        });

        const app = createComposedParityApp();
        await app.ready();
        try {
            const queries = ["side_chat", "browser", "workflow", "store", "artifact_folder", "actions_", "community_", "action_execute"];
            const pages = await Promise.all(queries.map(async (query) => {
                const response = await app.inject(remoteMcpTestRequest({
                    method: "POST",
                    url: "/mcp",
                    headers: {
                        authorization: `Bearer ${pat.token}`,
                        "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                    },
                    payload: { jsonrpc: "2.0", id: 1, method: "tools/list", params: { query, compact: true } },
                }));
                expect(response.statusCode).toBe(200);
                return response.json().result.tools as Array<{
                    name: string;
                    annotations: { readOnlyHint: boolean; destructiveHint: boolean };
                }>;
            }));
            const byName = new Map(pages.flat().map((tool) => [tool.name, tool]));

            const expectedStandaloneMcpActions: ReadonlyArray<Readonly<{
                actionId: ActionId;
                toolName: string;
                readOnlyHint: boolean;
                destructiveHint: boolean;
            }>> = [
                ...Object.entries(SIDE_CHAT_ACTION_IDS).map(([operation, actionId]) => ({
                    actionId, toolName: `side_chat_${operation}`,
                    readOnlyHint: actionId === SIDE_CHAT_ACTION_IDS.list, destructiveHint: false,
                })),
                ...BROWSER_BRIDGE_ACTION_IDS.map(actionId => {
                    const spec = getActionSpec(actionId);
                    return {
                        actionId, toolName: actionId.replaceAll(".", "_"),
                        readOnlyHint: spec.sideEffectClass === "read" || spec.sideEffectClass === "none",
                        destructiveHint: spec.safety === "danger",
                    };
                }),
                // Workflows v2
                { actionId: "workflow.run.start", toolName: "workflow_run_start", readOnlyHint: false, destructiveHint: false },
                { actionId: "workflow.definition.edit", toolName: "workflow_definition_edit", readOnlyHint: false, destructiveHint: false },
                { actionId: "workflow.trigger.list", toolName: "workflow_trigger_list", readOnlyHint: true, destructiveHint: false },
                { actionId: "workflow.trigger.add", toolName: "workflow_trigger_add", readOnlyHint: false, destructiveHint: true },
                { actionId: "workflow.trigger.update", toolName: "workflow_trigger_update", readOnlyHint: false, destructiveHint: true },
                { actionId: "workflow.trigger.remove", toolName: "workflow_trigger_remove", readOnlyHint: false, destructiveHint: true },
                { actionId: "workflow.trigger.run_now", toolName: "workflow_trigger_run_now", readOnlyHint: false, destructiveHint: true },
                { actionId: "workflow.trigger.test", toolName: "workflow_trigger_test", readOnlyHint: true, destructiveHint: false },
                // Plan B Store publication (explicit mcp: true + canonical bindings.mcpToolName)
                { actionId: "store.publish", toolName: "store_publish", readOnlyHint: false, destructiveHint: true },
                { actionId: "store.listing.publish_version", toolName: "store_listing_publish_version", readOnlyHint: false, destructiveHint: true },
                { actionId: "store.listing.update_metadata", toolName: "store_listing_update_metadata", readOnlyHint: false, destructiveHint: true },
                { actionId: "store.withdraw", toolName: "store_withdraw", readOnlyHint: false, destructiveHint: true },
                // Plan B Folders
                { actionId: "artifact.folders.list", toolName: "artifact_folders_list", readOnlyHint: true, destructiveHint: false },
                { actionId: "artifact.folders.read", toolName: "artifact_folders_read", readOnlyHint: true, destructiveHint: false },
                { actionId: "artifact.folders.create", toolName: "artifact_folders_create", readOnlyHint: false, destructiveHint: false },
                { actionId: "artifact.folders.rename", toolName: "artifact_folders_rename", readOnlyHint: false, destructiveHint: false },
                { actionId: "artifact.folders.move", toolName: "artifact_folders_move", readOnlyHint: false, destructiveHint: false },
                { actionId: "artifact.folders.delete", toolName: "artifact_folders_delete", readOnlyHint: false, destructiveHint: false },
                { actionId: "artifact.folder.set", toolName: "artifact_folder_set", readOnlyHint: false, destructiveHint: false },
                { actionId: ACTION_POLICY_GET_ACTION_ID, toolName: "actions_policy_get", readOnlyHint: true, destructiveHint: false },
            ];

            for (const expected of expectedStandaloneMcpActions) {
                const spec = getActionSpec(expected.actionId);
                expect(PublicActionIdSchema.safeParse(expected.actionId).success, expected.actionId).toBe(true);
                expect(isActionExecutableFromStandaloneMcp(spec), expected.actionId).toBe(true);
                const tool = byName.get(expected.toolName);
                expect(tool, `missing ${expected.toolName} (${expected.actionId}) from POST /mcp tools/list`).toBeDefined();
                expect(tool?.annotations).toMatchObject({
                    readOnlyHint: expected.readOnlyHint,
                    destructiveHint: expected.destructiveHint,
                });
            }

            for (const actionId of ACTION_POLICY_ACTION_IDS.filter(isApprovalRuleChangeActionId)) {
                const spec = getActionSpec(actionId);
                expect(PublicActionIdSchema.safeParse(actionId).success, actionId).toBe(true);
                expect(spec).toMatchObject({ requiredAuthority: "present_user", permissionChanging: true });
                expect(byName.get(spec.bindings?.mcpToolName ?? ""), actionId).toMatchObject({
                    annotations: { readOnlyHint: false, destructiveHint: true },
                });
            }

            expect(byName.has("action_execute")).toBe(true);
            for (const [actionId, toolName] of [
                [COMMUNITY_INDEX_ACTION_IDS_V1.following, "community_following_list"],
                [COMMUNITY_INDEX_ACTION_IDS_V1.engagementRead, "store_listing_engagement_read"],
                [COMMUNITY_INDEX_ACTION_IDS_V1.use, "store_use"],
                [COMMUNITY_INDEX_ACTION_IDS_V1.like, "store_listing_like"],
                [COMMUNITY_INDEX_ACTION_IDS_V1.follow, "store_creator_follow"],
            ] as const) {
                const spec = getActionSpec(actionId);
                expect(isHomeDomainActionIdV1(actionId), actionId).toBe(true);
                expect(PublicActionIdSchema.safeParse(actionId).success, actionId).toBe(true);
                expect(spec.surfaces.mcp, actionId).toBe(true);
                expect(spec.bindings?.mcpToolName, actionId).toBe(toolName);
                expect(byName.has(toolName), `${toolName} in tools/list`).toBe(true);
            }

            const report = getActionSpec(COMMUNITY_INDEX_ACTION_IDS_V1.report);
            expect(report.requiredAuthority).toBe("present_user");
            expect(PublicActionIdSchema.safeParse(report.id).success).toBe(true);
            expect(report.surfaces).toMatchObject({ agent: true, mcp: true });
            expect(report.bindings?.mcpToolName).toBeUndefined();

            const appeal = getActionSpec(COMMUNITY_INDEX_ACTION_IDS_V1.appeal);
            expect(PublicActionIdSchema.safeParse(appeal.id).success).toBe(true);
            expect(appeal.surfaces).toMatchObject({ agent: true, mcp: true });
            expect(byName.has(appeal.bindings?.mcpToolName ?? "")).toBe(true);

            for (const operatorId of [
                COMMUNITY_INDEX_ACTION_IDS_V1.reports,
                COMMUNITY_INDEX_ACTION_IDS_V1.restrict,
                COMMUNITY_INDEX_ACTION_IDS_V1.restore,
                COMMUNITY_INDEX_ACTION_IDS_V1.dismiss,
            ]) {
                const spec = getActionSpec(operatorId);
                expect(isHomeDomainActionIdV1(operatorId), operatorId).toBe(true);
                expect(spec.surfaces).toMatchObject({ agent: false, mcp: true });
                expect(byName.has(spec.bindings?.mcpToolName ?? ""), operatorId).toBe(true);
            }

            // Record observed MCP binding parity for Store publication actions (surfaces.mcp: true)
            const mcpBindings = new Map(listActionSpecMcpToolBindings().map(([name, id]) => [id, name]));
            for (const pubActionId of [
                "store.publish",
                "store.listing.publish_version",
                "store.listing.update_metadata",
                "store.withdraw",
            ] as const) {
                const spec = getActionSpec(pubActionId);
                expect(isHomeDomainActionIdV1(pubActionId), pubActionId).toBe(true);
                expect(spec.surfaces.mcp, pubActionId).toBe(true);
                // If a named MCP tool binding exists, an explicit tools/list query should find it.
                const boundToolName = mcpBindings.get(pubActionId);
                if (boundToolName) {
                    expect(byName.has(boundToolName), `${boundToolName} in tools/list`).toBe(true);
                }
            }
        } finally {
            await app.close();
        }
    });

    it("asks before an operator's MCP purge and leaves published bytes intact while waiting", async () => {
        const operator = await db.account.create({ data: { encryptionMode: "plain", homeRole: "owner" } });
        const token = await auth.createToken(operator.id, undefined, { kind: "account", authority: "present_user", signIn: "new" });
        const headers = { authorization: `Bearer ${token}` };
        const slug = `purge-ask-${crypto.randomUUID()}`;
        const app = createComposedParityApp();
        try {
            const published = await app.inject({ method: "POST", url: "/v1/community-index/listings", headers, payload: {
                slug, version: "1", kind: "asset", title: "Wave", summary: "", markdownDescription: "", galleryKeys: [], tags: [],
                cover: null, category: null, license: "CC0-1.0", publisherByline: "Operator",
                payload: { kind: "asset", version: "1", itemType: "sticker", items: [{ id: "wave", label: "Wave", mediaType: "image/png",
                    contentBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMBsAAAAASUVORK5CYII=" }] },
            } });
            expect(published.statusCode, published.body).toBe(201);
            const before = await db.communityIndexVersion.findFirstOrThrow({ where: { listing: { slug } } });
            const asked = await app.inject(remoteMcpTestRequest({ method: "POST", url: "/mcp", headers,
                payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "action_execute", arguments: {
                    actionId: COMMUNITY_INDEX_ACTION_IDS_V1.purge, input: { slug, reason: "legal removal" },
                } } },
            }));
            expect(asked.statusCode, asked.body).toBe(200);
            expect(asked.json().result.isError).toBe(true);
            expect(JSON.parse(asked.json().result.content[0].text)).toMatchObject({ errorCode: "approval_required" });
            const unchanged = await db.communityIndexVersion.findUniqueOrThrow({ where: { id: before.id } });
            expect(Buffer.from(unchanged.payloadBytes)).toEqual(Buffer.from(before.payloadBytes));
            expect(unchanged.byteSize).toBe(before.byteSize);
            expect((await db.communityIndexListing.findUniqueOrThrow({ where: { slug } })).status).toBe("live");
        } finally { await app.close(); }
    });

    describe("Community Store Following admission", () => {
        const actionId = COMMUNITY_INDEX_ACTION_IDS_V1.following;
        const slug = "following-parity-listing";
        let app: AppFastify;
        let followerToken: string;
        let followerAccountId: string;
        let creatorAccountId: string;
        let grantedToken: string;
        let ungrantedToken: string;
        let outsiderToken: string;
        const headers = (token: string) => ({ authorization: `Bearer ${token}` });
        const native = (token: string) => app.inject({
            method: "GET", url: "/v1/community-index/following", headers: headers(token),
        });
        const http = (token: string) => app.inject({
            method: "POST", url: `/v1/actions/${actionId}`, headers: headers(token),
            payload: { v: 1, requestId: crypto.randomUUID(), input: {} },
        });
        const mcp = async (token: string, input: object = {}, id: ActionId = actionId) => {
            const response = await app.inject(remoteMcpTestRequest({
                method: "POST", url: "/mcp", headers: headers(token),
                payload: { jsonrpc: "2.0", id: 1, method: "tools/call",
                    params: { name: "action_execute", arguments: { actionId: id, input } } },
            }));
            expect(response.statusCode, response.body).toBe(200);
            const { result } = readRemoteMcpTestResponse(response) as {
                result: { isError?: boolean; content: [{ text: string }] };
            };
            return { isError: result.isError, value: JSON.parse(result.content[0].text) };
        };
        const readThroughHttp = async (token: string) => {
            const response = await http(token);
            expect(response.statusCode, response.body).toBe(200);
            const { execution } = response.json();
            expect(execution).toMatchObject({ ok: true });
            return CommunityIndexFollowingV1Schema.parse(execution.result);
        };
        const readThroughMcp = async (token: string) => {
            const result = await mcp(token);
            expect(result.isError).toBeUndefined();
            return CommunityIndexFollowingV1Schema.parse(result.value);
        };

        beforeAll(async () => {
            app = createComposedParityApp();
            const createAccount = () => db.account.create({ data: { encryptionMode: "plain" } });
            const publisher = await createAccount();
            const follower = await createAccount();
            const outsider = await createAccount();
            followerAccountId = follower.id;
            creatorAccountId = publisher.id;
            const person = (accountId: string) => auth.createToken(accountId, undefined, {
                kind: "account", authority: "present_user", signIn: "new",
            });
            const automation = async (accountId: string, id: ActionId) => (await auth.createApiToken({
                accountId, tokenId: crypto.randomUUID(),
                label: await preparePlainAccountApiTokenLabel(accountId, "Store Following parity"),
                grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [id] } }),
            })).token;
            followerToken = await person(follower.id);
            grantedToken = await automation(follower.id, actionId);
            ungrantedToken = await automation(follower.id, COMMUNITY_INDEX_ACTION_IDS_V1.engagementRead);
            outsiderToken = await automation(outsider.id, actionId);
            const publication = RegistryAssetPackPayloadV1Schema.parse({
                kind: "asset", version: "1", itemType: "icon",
                items: [{ id: "notes", label: "Notes", mediaType: "image/png", contentBase64: "AAAA" }],
            });
            const created = await app.inject({
                method: "POST", url: "/v1/community-index/listings", headers: headers(await person(publisher.id)),
                payload: CommunityIndexPublishInputV1Schema.parse({
                    slug, kind: publication.kind, title: "Release notes", summary: "", markdownDescription: "",
                    galleryKeys: [], tags: [], cover: null, category: null, license: "CC0-1.0", publisherByline: "Release author",
                    version: publication.version, payload: publication,
                }),
            });
            expect(created.statusCode, created.body).toBe(201);
            const followed = await app.inject({
                method: "POST", url: `/v1/community-index/creators/${publisher.id}/follow`,
                headers: headers(followerToken), payload: { following: true },
            });
            expect(followed.statusCode, followed.body).toBe(200);
        });

        afterAll(async () => { await app?.close(); });

        it("lets granted account automation read its populated Following list over HTTP Action and MCP", async () => {
            const direct = await native(followerToken);
            expect(direct.statusCode, direct.body).toBe(200);
            const expected = CommunityIndexFollowingV1Schema.parse(direct.json());
            expect(expected.listings.map(listing => listing.itemId)).toEqual([slug]);

            expect(await readThroughHttp(followerToken)).toEqual(expected);
            expect(await readThroughMcp(followerToken)).toEqual(expected);
            expect(await readThroughHttp(grantedToken)).toEqual(expected);
            expect(await readThroughMcp(grantedToken)).toEqual(expected);

            const rawToken = await native(grantedToken);
            expect(rawToken.statusCode, rawToken.body).toBe(403);
            expect(rawToken.json()).toEqual({ error: "present_user_required" });
            expect(await mcp(followerToken, { unexpected: true })).toMatchObject({
                isError: true, value: { errorCode: "invalid_parameters" },
            });
        });

        it("applies admitted Store engagement to the requester through HTTP Action and external MCP", async () => {
            const { use, like, follow, engagementRead } = COMMUNITY_INDEX_ACTION_IDS_V1;
            await db.account.update({
                where: { id: followerAccountId },
                data: { settings: storePlainAccountSettingsDbValue({
                    accountId: followerAccountId,
                    content: { t: "plain", v: { actionsSettingsV1: {
                        v: 1, approvalWaivedSurfaces: { [use]: ["api"], [like]: ["api"], [follow]: ["api", "mcp"] },
                    } } },
                }) },
            });
            const { token } = await auth.createApiToken({
                accountId: followerAccountId, tokenId: crypto.randomUUID(),
                label: await preparePlainAccountApiTokenLabel(followerAccountId, "Store engagement parity"),
                grant: ApiTokenGrantV1Schema.parse({
                    ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [use, like, follow, engagementRead] },
                }),
            });
            const execute = async (id: ActionId, input: object) => {
                const response = await app.inject({
                    method: "POST", url: `/v1/actions/${id}`, headers: headers(token),
                    payload: { v: 1, requestId: crypto.randomUUID(), input },
                });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({ execution: { ok: true, result: { recorded: true } } });
            };
            await execute(use, { slug });
            await execute(like, { slug, liked: true });
            expect(await mcp(token, { slug }, engagementRead))
                .toMatchObject({ value: { liked: true, following: true } });

            const unfollow = { accountId: creatorAccountId, following: false };
            const native = await app.inject({
                method: "POST", url: `/v1/community-index/creators/${creatorAccountId}/follow`,
                headers: headers(token), payload: { following: false },
            });
            expect(native.statusCode, native.body).toBe(403);
            expect(native.json()).toEqual({ error: "present_user_required" });
            expect((await readThroughHttp(grantedToken)).listings.map(listing => listing.itemId)).toEqual([slug]);

            expect(await mcp(grantedToken, unfollow, follow)).toMatchObject({
                isError: true, value: { errorCode: "credential_scope_denied" },
            });
            expect(await mcp(token, unfollow, follow)).toMatchObject({ value: { recorded: true } });
            expect((await readThroughHttp(grantedToken)).listings).toEqual([]);
            expect((await readThroughHttp(outsiderToken)).listings).toEqual([]);
            await execute(follow, { accountId: creatorAccountId, following: true });
            expect((await readThroughHttp(grantedToken)).listings.map(listing => listing.itemId)).toEqual([slug]);
        });

        it("refuses account automation without the Following grant over HTTP Action and MCP", async () => {
            const denied = await http(ungrantedToken);
            expect(denied.statusCode, denied.body).toBe(403);
            expect(denied.json()).toMatchObject({
                error: "credential_scope_denied", authorizationRefusal: "credential_action_admission",
            });
            expect(await mcp(ungrantedToken)).toMatchObject({
                isError: true, value: { errorCode: "credential_scope_denied" },
            });
        });

        it("keeps the follower's listings out of a different granted Account's HTTP Action and MCP results", async () => {
            expect((await readThroughHttp(outsiderToken)).listings).toEqual([]);
            expect((await readThroughMcp(outsiderToken)).listings).toEqual([]);
        });
    });

    it("preserves listing engagement refusals in native HTTP, Action HTTP, and external MCP", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const accountToken = await auth.createToken(account.id, undefined, {
            kind: "account", authority: "present_user", signIn: "new",
        });
        const { token: pat } = await auth.createApiToken({
            accountId: account.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Store engagement parity"),
        });
        const actionId = COMMUNITY_INDEX_ACTION_IDS_V1.engagementRead;
        const input = { slug: "absent-listing" };
        const app = createComposedParityApp();
        try {
            for (const { token, status, native, errorCode } of [
                { token: pat, status: 403, native: { error: "present_user_required" }, errorCode: "not_found" },
                { token: accountToken, status: 404, native: { status: "not_found" }, errorCode: "not_found" },
            ]) {
                const headers = { authorization: `Bearer ${token}` };
                const raw = await app.inject({
                    method: "GET", url: `/v1/community-index/listings/${input.slug}/engagement`, headers,
                });
                const http = await app.inject({
                    method: "POST", url: `/v1/actions/${actionId}`, headers,
                    payload: { v: 1, requestId: crypto.randomUUID(), input },
                });
                const mcp = await app.inject(remoteMcpTestRequest({
                    method: "POST", url: "/mcp", headers,
                    payload: { jsonrpc: "2.0", id: 1, method: "tools/call",
                        params: { name: "action_execute", arguments: { actionId, input } } },
                }));
                expect(raw.statusCode).toBe(status);
                expect(raw.json()).toEqual(native);
                expect(http.json().execution).toMatchObject({ ok: false, errorCode });
                expect(mcp.json().result.isError).toBe(true);
                expect(JSON.parse(mcp.json().result.content[0].text)).toMatchObject({ errorCode });
            }
        } finally {
            await app.close();
        }
    });

    it("reads Economics overview and CSV through MCP for the Home owner only", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain", homeRole: "owner" } });
        const admin = await db.account.create({ data: { encryptionMode: "plain", homeRole: "admin" } });
        const app = createComposedParityApp();
        registerHomeEconomicsRoutes(app, { HAPPIER_PLANS__CONFIG: "cloud" });
        await app.ready();
        try {
            for (const account of [owner, admin]) {
                const pat = await auth.createApiToken({
                    accountId: account.id, tokenId: crypto.randomUUID(),
                    label: await preparePlainAccountApiTokenLabel(account.id, "Economics parity"),
                });
                for (const [name, shape] of [
                    ["home_economics_overview_read", { revenue: [] }],
                    ["home_economics_csv_export", { fileName: "economics-2026-02-01-to-2026-03-01.csv", csv: expect.any(String) }],
                ] as const) {
                    const response = await app.inject(remoteMcpTestRequest({
                        method: "POST", url: "/mcp", headers: { authorization: `Bearer ${pat.token}` },
                        payload: { jsonrpc: "2.0", id: 1, method: "tools/call",
                            params: { name, arguments: { fromDay: "2026-02-01", toDay: "2026-03-01" } } },
                    }));
                    expect(response.statusCode, response.body).toBe(200);
                    const result = response.json().result;
                    expect(result, response.body).toBeDefined();
                    expect(JSON.parse(result.content[0].text)).toMatchObject(
                        account.id === owner.id ? shape : { errorCode: "home_governance_forbidden" },
                    );
                }
                const raw = await app.inject({ method: "POST", url: "/v1/home/economics/overview",
                    headers: { authorization: `Bearer ${pat.token}` },
                    payload: { fromDay: "2026-02-01", toDay: "2026-03-01" } });
                expect(raw.statusCode).toBe(403);
            }
        } finally {
            await app.close();
        }
    });

    it("serves the public Usage price catalog to a scoped E2EE PAT without a Machine", async () => {
        const { accountId } = await createRotatedE2eeAccount({ seed: 55 });
        const tokenId = crypto.randomUUID();
        const { token } = await auth.createApiToken({
            accountId,
            tokenId,
            label: await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, "Usage price parity"),
            grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
                actions: { families: [], ids: [USAGE_PRICE_ACTION_IDS.get, USAGE_QUERY_ACTION_ID_V1] } }),
        });
        const signed = await auth.createToken(accountId, undefined,
            { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
        const app = createComposedParityApp();
        registerAccountUsageRoutes(app);
        await app.ready();
        try {
            const pricePath = getActionSpec(USAGE_PRICE_ACTION_IDS.get).serverTransport!.path;
            const native = await app.inject({ method: "GET", url: pricePath,
                headers: { authorization: `Bearer ${signed}` } });
            expect(native.statusCode).toBe(200);
            const catalog = UsageModelPriceCatalogSchema.parse(native.json());
            const modelId = Object.keys(catalog.models)[0]!;
            const headers = { authorization: `Bearer ${token}` };
            const mcp = async (actionId: ActionId, input: object) => {
                const name = listActionSpecMcpToolBindings().find(([, id]) => id === actionId)?.[0];
                const response = await app.inject(remoteMcpTestRequest({ method: "POST", url: "/mcp", headers,
                    payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: input } } }));
                expect(response.statusCode).toBe(200);
                const { result } = response.json();
                return { isError: result.isError, value: JSON.parse(result.content[0].text) };
            };
            for (const [input, expected] of [
                [{}, { v: 1, modelCount: Object.keys(catalog.models).length, provenance: catalog.provenance }],
                [{ modelIds: [modelId] }, { ...catalog, models: { [modelId]: catalog.models[modelId] } }],
                [{ includeCatalog: true }, catalog],
            ] as const) {
                expect(await mcp(USAGE_PRICE_ACTION_IDS.get, input)).toEqual({ isError: undefined, value: expected });
                const response = await app.inject({ method: "POST", url: `/v1/actions/${USAGE_PRICE_ACTION_IDS.get}`, headers,
                    payload: { v: 1, requestId: crypto.randomUUID(), input } });
                expect(response.statusCode).toBe(200);
                expect(response.json()).toMatchObject({ execution: { ok: true, result: expected } });
            }
            expect(await mcp(USAGE_QUERY_ACTION_ID_V1, { queries: [{ period: { relative: "all" } }] })).toMatchObject({
                isError: true, value: { errorCode: "e2ee_machine_required" },
            });
        } finally {
            await app.close();
        }
    });

    it("returns the same clear read payloads from Home MCP and the Machine Action ports", async () => {
        vi.stubEnv("HAPPIER_FEATURE_TEAMS__ENABLED", "1");
        const { accountId } = await createRotatedE2eeAccount({ seed: 56 });
        const tokenId = crypto.randomUUID();
        const { token } = await auth.createApiToken({
            accountId, tokenId,
            label: await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, "Clear read parity"),
        });
        const machineBearer = await auth.createToken(accountId, undefined,
            { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
        const team = await db.team.create({ data: {
            name: "Clear read parity", memberships: { create: { accountId, role: "owner" } },
        } });
        const serverId = await getOrCreateServerIdentityId();
        const app = createComposedParityApp();
        projectSourceRoutes(app);
        registerTeamRoutes(app);
        registerAccountUsageRoutes(app);
        registerReviewReadRoutes(app);
        try {
            const origin = await app.listen({ host: "127.0.0.1", port: 0 });
            const deps = createAccountServerActionDeps({ token: machineBearer, serverId, serverIdentityId: serverId,
                serverHttpBaseUrl: origin });
            const executor = createActionExecutor({
                ...deps,
                ...createCliProjectSourceActionDeps({
                    serverHttpBaseUrl: origin,
                    admitAccount: selectedServerId => selectedServerId === serverId ? null
                        : { ok: false, errorCode: "action_target_mismatch", error: "action_target_mismatch" },
                    // The Machine credential is the transport boundary of this comparison.
                    resolveRequestHeaders: () => ({ authorization: `Bearer ${machineBearer}` }),
                }),
            });
            for (const { actionId, input, shape } of [
                { actionId: PROJECT_SOURCE_LIST_ACTION_ID_V1, input: { serverId }, shape: { sources: [] } },
                { actionId: "teams.list", input: { v: 1, scope: "member", archived: "active" },
                    shape: { items: [expect.objectContaining({ id: team.id })] } },
                { actionId: USAGE_PRICE_ACTION_IDS.get, input: {}, shape: { v: 1, modelCount: expect.any(Number) } },
                { actionId: "reviews.list", input: {}, shape: { items: [], cursor: null } },
            ] as const) {
                const home = await callMcpAction(app, token, actionId, input);
                expect(home, actionId).toMatchObject({ failed: false, body: shape });
                const machine = await executor.execute(actionId, input, {
                    surface: "mcp", authority: "present_user", serverId, serverIdentityId: serverId,
                    runtimeAccountId: accountId, actionRequestId: crypto.randomUUID(),
                });
                expect(machine, actionId).toEqual({ ok: true, result: home.body });
            }
        } finally {
            await app.close();
        }
    });

    it("serves admitted Team reads to a scoped PAT while preserving membership and native route authorization", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const outsider = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({ data: {
            name: "Team read parity",
            memberships: { create: { accountId: owner.id, role: "owner" } },
        } });
        const cases = [
            { actionId: "teams.list", input: { v: 1, scope: "member", archived: "active" } },
            { actionId: "teams.get", input: { v: 1, teamId: team.id } },
            { actionId: "teams.members.list", input: { v: 1, teamId: team.id, filter: "all" } },
        ] as const;
        const issuePat = async (accountId: string, ids: ActionId[]) => (await auth.createApiToken({
            accountId, tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(accountId, "Team read parity"),
            grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids } }),
        })).token;
        const ids = cases.map(row => row.actionId);
        const [ownerPat, outsiderPat, listOnlyPat, signedOwner] = await Promise.all([
            issuePat(owner.id, ids),
            issuePat(outsider.id, ids),
            issuePat(owner.id, ["teams.list"]),
            auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" }),
        ]);
        vi.stubEnv("HAPPIER_FEATURE_TEAMS__ENABLED", "1");
        const app = createComposedParityApp();
        registerTeamRoutes(app);
        registerTeamMemberRoutes(app);
        const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
        const invoke = (token: string, { actionId, input }: typeof cases[number]) => app.inject({
            method: "POST", url: `/v1/actions/${actionId}`, headers: bearer(token),
            payload: { v: 1, requestId: crypto.randomUUID(), input },
        });
        await app.ready();
        try {
            for (const row of cases) {
                const path = getActionSpec(row.actionId).serverTransport!.path;
                const signed = await app.inject({ method: "POST", url: path, headers: bearer(signedOwner), payload: row.input });
                expect(signed.statusCode, row.actionId).toBe(200);
                const admitted = await invoke(ownerPat, row);
                expect(admitted.statusCode, row.actionId).toBe(200);
                expect(admitted.json(), row.actionId).toMatchObject({ execution: { ok: true, result: signed.json() } });
                const nativePat = await app.inject({ method: "POST", url: path, headers: bearer(ownerPat), payload: row.input });
                expect(nativePat.statusCode, row.actionId).toBe(403);
                expect(nativePat.json(), row.actionId).toEqual({ error: "team_forbidden" });

                const outsiderRead = await invoke(outsiderPat, row);
                expect(outsiderRead.statusCode, row.actionId).toBe(200);
                expect(outsiderRead.json(), row.actionId).toMatchObject(row.actionId === "teams.list"
                    ? { execution: { ok: true, result: { items: [] } } }
                    : { execution: { ok: false, errorCode: "team_not_found" } });
                expect(outsiderRead.body, row.actionId).not.toContain(team.name);
            }
            const denied = await invoke(listOnlyPat, cases[1]);
            expect(denied.statusCode).toBe(403);
            expect(denied.json()).toMatchObject({
                error: "credential_scope_denied",
                authorizationRefusal: "credential_action_admission",
            });
        } finally {
            await app.close();
        }
    });

    it("opens Team shared counts through MCP only within a scoped PAT's Team and Action grant", async () => {
        vi.stubEnv("HAPPIER_FEATURE_TEAMS__ENABLED", "1");
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const outsider = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "Private Team counts", memberships: {
            create: { accountId: owner.id, role: "owner" },
        } } });
        const actionId = TEAM_SHARED_RESOURCES_SUMMARY_ACTION_ID_V1;
        const name = getActionSpec(actionId).bindings?.mcpToolName;
        const issue = async (accountId: string, ids: ActionId[]) => (await auth.createApiToken({
            accountId, tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(accountId, "Scoped Team reads"),
            grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids } }),
        })).token;
        const ownerPat = await issue(owner.id, [actionId]);
        const outsiderPat = await issue(outsider.id, [actionId]);
        const otherActionPat = await issue(owner.id, ["teams.list"]);
        const app = createComposedParityApp();
        registerTeamRoutes(app);
        await app.ready();
        const call = async (token: string) => {
            const response = await app.inject(remoteMcpTestRequest({ method: "POST", url: "/mcp",
                headers: { authorization: `Bearer ${token}` },
                payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: {
                    name, arguments: { v: 1, teamId: team.id },
                } },
            }));
            expect(response.statusCode, response.body).toBe(200);
            const wire = readRemoteMcpTestResponse(response) as { result: { content: { text: string }[] } };
            return JSON.parse(wire.result.content[0].text);
        };
        try {
            expect(await call(ownerPat)).toMatchObject({ teamId: team.id, kinds: expect.arrayContaining([
                { kind: "projectSources", count: 0, status: "available" },
            ]) });
            expect(await call(outsiderPat)).toMatchObject({ errorCode: "team_not_found" });
            expect(await call(otherActionPat)).toMatchObject({ errorCode: "credential_scope_denied" });
            const native = await app.inject({ method: "POST", url: getActionSpec(actionId).serverTransport!.path,
                headers: { authorization: `Bearer ${ownerPat}` }, payload: { v: 1, teamId: team.id } });
            expect(native.statusCode).toBe(403);
            expect(native.json()).toEqual({ error: "team_forbidden" });
        } finally {
            await app.close();
        }
    });

    it("opens Team Sources through the SDK Home route and preserves scope and typed visibility", async () => {
        vi.stubEnv("HAPPIER_FEATURE_TEAMS__ENABLED", "1");
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const outsider = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "Private SDK Team", memberships: {
            create: { accountId: owner.id, role: "owner" },
        } } });
        const serverId = await getOrCreateServerIdentityId();
        const teamRef = { kind: "team" as const, teamId: team.id };
        const created = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, name: "Team checkout Source", owner: teamRef, requestKey: crypto.randomUUID(), audience: [],
        }));
        const shared = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, name: "Separately shared Source", requestKey: crypto.randomUUID(),
            audience: [{ principal: teamRef, level: "view" }],
        }));
        if (!created.ok || !shared.ok) throw new Error("Expected both admitted Sources");
        const issue = async (accountId: string, ids: ActionId[]) => (await auth.createApiToken({
            accountId, tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(accountId, "Scoped SDK Team Source reads"),
            grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids } }),
        })).token;
        const read = PROJECT_SOURCE_READ_ACTION_ID_V1;
        const list = PROJECT_SOURCE_LIST_ACTION_ID_V1;
        const token = await issue(owner.id, [read, list]);
        const outsiderToken = await issue(outsider.id, [read, list]);
        const listOnly = await issue(owner.id, [list]);
        const app = createComposedParityApp();
        projectSourceRoutes(app);
        const endpoint = await app.listen({ host: "127.0.0.1", port: 0 });
        const sdk = connect({ endpoint, token });
        const otherSdk = connect({ endpoint, token: outsiderToken });
        const narrowSdk = connect({ endpoint, token: listOnly });
        const input = { serverId, sourceId: created.source.id };
        try {
            await expect.soft(sdk.actions.execute(read, input)).resolves.toMatchObject({ ok: true,
                source: { id: created.source.id, owner: teamRef } });
            await expect.soft(sdk.actions.execute(list, { serverId, sharedWithTeamId: team.id })).resolves
                .toMatchObject({ ok: true, sources: expect.arrayContaining([{ id: created.source.id }, { id: shared.source.id }]
                    .map(row => expect.objectContaining(row))) });
            await expect.soft(sdk.actions.execute(list, { serverId, audience: teamRef })).resolves
                .toMatchObject({ ok: true, sources: [expect.objectContaining({ id: shared.source.id })] });
            await expect.soft(otherSdk.actions.execute(read, input)).rejects.toMatchObject({ code: "source_unavailable" });
            await expect.soft(narrowSdk.actions.execute(read, input)).rejects.toMatchObject({ code: "credential_scope_denied" });
            const direct = await app.inject({ method: "GET",
                url: `/v1/projects/sources/${created.source.id}?serverId=${encodeURIComponent(serverId)}`,
                headers: { authorization: `Bearer ${token}` },
            });
            expect(direct.statusCode, direct.body).toBe(403);
            expect(direct.json()).toEqual({ error: "present_user_required" });
        } finally {
            await sdk.close();
            await otherSdk.close();
            await narrowSdk.close();
            await app.close();
        }
    });

    it("uses the existing Team update approval policy and owner authorization through MCP", async () => {
        vi.stubEnv("HAPPIER_FEATURE_TEAMS__ENABLED", "1");
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const member = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "Original Team", memberships: { create: [
            { accountId: owner.id, role: "owner" }, { accountId: member.id, role: "member" },
        ] } } });
        const actionId = TEAM_UPDATE_ACTION_ID_V1;
        const toolName = getActionSpec(actionId).bindings?.mcpToolName;
        if (!toolName) throw new Error("Expected a Team update tool binding");
        const issue = async (accountId: string, grant = ApiTokenGrantV1Schema.parse({
            ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] } })) => (await auth.createApiToken({ accountId,
            tokenId: crypto.randomUUID(), label: await preparePlainAccountApiTokenLabel(accountId, "Team update"), grant,
        })).token;
        const ownerPat = await issue(owner.id);
        const memberPat = await issue(member.id);
        const ownerFullPat = await issue(owner.id, API_TOKEN_FULL_GRANT_V1);
        const app = createComposedParityApp();
        registerTeamRoutes(app);
        await app.ready();
        const mcp = async (token: string, method: string, params: object = {}) => {
            const response = await app.inject(remoteMcpTestRequest({ method: "POST", url: "/mcp",
                headers: { authorization: `Bearer ${token}` }, payload: { jsonrpc: "2.0", id: 1, method, params },
            }));
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json().result, response.body).toBeDefined();
            return response.json().result;
        };
        const call = async (token: string, name: string, generic: boolean) => {
            const input = { v: 1, teamId: team.id, name };
            return JSON.parse((await mcp(token, "tools/call",
                generic
                    ? { name: "action_execute", arguments: { actionId, input } }
                    : { name: toolName, arguments: input },
            )).content[0].text);
        };
        const currentName = async () => (await db.team.findUniqueOrThrow({ where: { id: team.id } })).name;
        try {
            expect(await mcp(ownerPat, "tools/list", { query: toolName })).toMatchObject({ tools: expect.arrayContaining([
                expect.objectContaining({ name: toolName }),
            ]) });
            for (const generic of [false, true]) {
                const name = generic ? "Renamed by generic Action" : "Renamed by named tool";
                const priorName = await currentName();
                expect(await call(memberPat, name, generic)).toMatchObject({ errorCode: "team_forbidden" });
                expect(await currentName()).toBe(priorName);
                expect(await call(ownerPat, name, generic)).toMatchObject({ id: team.id, name });
                expect(await currentName()).toBe(name);
            }

            // Persist the owner's explicit preference through the same settings envelope used by admission.
            await db.account.update({ where: { id: owner.id }, data: {
                settings: JSON.stringify({ t: "plain", v: { actionsSettingsV1: {
                    v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ["mcp"] } },
                } } }),
            } });
            for (const generic of [false, true]) {
                const name = generic ? "Waiting for generic approval" : "Waiting for named approval";
                const approval = await call(ownerFullPat, name, generic);
                expect(approval).toMatchObject({ errorCode: "approval_required", details: {
                    artifactId: expect.any(String), status: "open",
                } });
                expect(await db.artifact.findUnique({ where: { id: approval.details.artifactId },
                    select: { accountId: true } })).toEqual({ accountId: owner.id });
                expect(await currentName()).toBe("Renamed by generic Action");
            }
            // Naming the Action for this token is the owner's yes, whatever their settings ask of a full token.
            expect(await call(ownerPat, "Renamed without a question", true)).toMatchObject({ name: "Renamed without a question" });
            expect(await currentName()).toBe("Renamed without a question");
        } finally {
            await app.close();
        }
    });

    it.each([
        { actionId: "session.access.grant.set", ingress: "named", scope: "selected" },
        { actionId: "session.access.grant.set", ingress: "generic", scope: "selected" },
        { actionId: "session.access.grant.remove", ingress: "named", scope: "selected" },
        { actionId: "session.access.grant.remove", ingress: "generic", scope: "selected" },
        { actionId: "session.access.grant.set", ingress: "named", scope: "different" },
        { actionId: "session.access.grant.set", ingress: "generic", scope: "different" },
    ] as const)(
        "checks $actionId for a hosted Session through $ingress remote MCP with $scope Session scope",
        async ({ actionId, ingress, scope }) => {
            vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
            vi.stubEnv("HAPPIER_FEATURE_TEAMS__ENABLED", "1");
            const owner = await db.account.create({ data: { encryptionMode: "plain" } });
            const recipient = await db.account.create({ data: { encryptionMode: "plain" } });
            await db.team.create({ data: { name: "Session access parity", memberships: { create: [
                { accountId: owner.id, role: "owner" }, { accountId: recipient.id, role: "member" },
            ] } } });
            const accountHeaders = async (accountId: string) => ({
                authorization: `Bearer ${await auth.createToken(accountId, undefined, {
                    kind: "account", authority: "present_user", signIn: "new",
                })}`,
                ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
            });
            const [ownerHeaders, recipientHeaders] = await Promise.all([
                accountHeaders(owner.id), accountHeaders(recipient.id),
            ]);
            const app = createComposedParityApp(createExternalActionDaemonDispatcher({ io: new Server() }));
            sessionRoutes(app);
            const toolName = getActionSpec(actionId).bindings?.mcpToolName;
            if (!toolName) throw new Error(`Missing named MCP binding for ${actionId}`);
            try {
                async function createHostedSession(): Promise<string> {
                    const created = await app.inject({ method: "POST", url: "/v1/sessions", headers: ownerHeaders,
                        payload: { tag: crypto.randomUUID(), metadataLayoutVersion: 1, encryptionMode: "plain",
                            sharedMetadata: { ciphertext: JSON.stringify({ v: 1 }) },
                            ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1({ v: 1 }), dataEncryptionKey: null, agentState: null },
                    });
                    expect(created.statusCode, created.body).toBe(200);
                    return created.json().session.id;
                }
                const sessionId = await createHostedSession();
                const grantedSessionId = scope === "selected" ? sessionId : await createHostedSession();
                const { token } = await auth.createApiToken({
                    accountId: owner.id, tokenId: crypto.randomUUID(),
                    label: await preparePlainAccountApiTokenLabel(owner.id, "Scoped Session access parity"),
                    grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1,
                        // Naming the Action answers its approval question; the token's own Ask first still asks.
                        actions: { families: [], ids: [actionId] }, actionPolicy: { [actionId]: { approvalRequiredSurfaces: ["mcp"] } },
                        targets: { sessions: [grantedSessionId], machines: [] } }),
                });
                const subject = { kind: "account", accountId: recipient.id };
                const setGrant = { sessionId, subject, accessLevel: "view", canApprovePermissions: false };
                const removesGrant = actionId === "session.access.grant.remove";
                const input = removesGrant ? { sessionId, subject } : setGrant;
                const recipientStatus = removesGrant ? 200 : 404;
                if (removesGrant) {
                    const seeded = await app.inject({ method: "POST", url: "/v2/sessions/access-grants/set",
                        headers: ownerHeaders, payload: setGrant });
                    expect(seeded.statusCode, seeded.body).toBe(200);
                    expect(seeded.json()).toMatchObject({ changed: true });
                }
                const readRecipient = () => app.inject({ method: "GET", url: `/v2/sessions/${sessionId}`,
                    headers: recipientHeaders });
                expect((await readRecipient()).statusCode).toBe(recipientStatus);
                const ownerArtifactCount = () => db.artifact.count({ where: { accountId: owner.id } });
                const artifactsBefore = await ownerArtifactCount();
                const params = ingress === "named" ? { name: toolName, arguments: input }
                    : { name: "action_execute", arguments: { actionId, input } };
                const result = await app.inject(remoteMcpTestRequest({ method: "POST", url: "/mcp",
                    headers: { authorization: `Bearer ${token}`, "mcp-protocol-version": MCP_PROTOCOL_VERSION_2025_11_25 },
                    payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params },
                }));
                expect(result.statusCode, result.body).toBe(200);
                const reply = readRemoteMcpTestResponse(result) as { result: { isError: boolean; content: Array<{ text: string }> } };
                expect(reply.result.isError).toBe(true);
                const refusal: { errorCode?: string; error?: string; details?: { artifactId?: string; status?: string } } =
                    JSON.parse(reply.result.content[0]!.text);
                if (scope === "different") {
                    expect.soft(refusal.errorCode ?? refusal.error).toBe("credential_scope_denied");
                    expect(await ownerArtifactCount()).toBe(artifactsBefore);
                } else {
                    expect.soft(refusal.errorCode ?? refusal.error).toBe("approval_required");
                    expect.soft(refusal.details).toMatchObject({ artifactId: expect.any(String), status: "open" });
                    if (refusal.details?.artifactId) {
                        expect(await db.artifact.findUnique({ where: { id: refusal.details.artifactId },
                            select: { accountId: true } })).toEqual({ accountId: owner.id });
                    }
                }
                expect((await readRecipient()).statusCode).toBe(recipientStatus);
            } finally {
                await app.close();
            }
        },
    );

    it("publishes Team billing Actions with role checks and approval through MCP", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const member = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "Team billing parity", memberships: { create: [
            { accountId: owner.id, role: "owner" }, { accountId: member.id, role: "member" },
        ] } } });
        const env = {
            POLAR_ACCESS_TOKEN: "polar_oat_team_parity_fixture",
            HAPPIER_PLANS__CONFIG: JSON.stringify({
                ...HAPPIER_CLOUD_PLANS_CONFIG_V1,
                teams: { freeSeats: 3, limitsFromPlanId: "plus", polarProductId: crypto.randomUUID(), seatPrices: [] },
            }),
            HAPPIER_FEATURE_PLANS__ENABLED: "1",
            HAPPIER_FEATURE_TEAMS__ENABLED: "1",
        };
        for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
        const fetchPolar = vi.fn<typeof fetch>(async input => {
            const url = new URL(String(input));
            expect(url.pathname).toBe("/v1/subscriptions/");
            expect(url.searchParams.get("metadata[team_id]")).toBe(team.id);
            return Response.json({ items: [], pagination: { total_count: 0, max_page: 1 } });
        });
        const polar = createPolarClient({ accessToken: env.POLAR_ACCESS_TOKEN, webhookSecret: null, baseUrl: "https://api.polar.sh" }, fetchPolar);
        const app = createComposedParityApp();
        registerTeamRoutes(app, env);
        registerTeamBillingRoutes(app, { env, polar, canVerifyCheckout: false });
        await app.ready();
        try {
            for (const account of [owner, member]) {
                const pat = await auth.createApiToken({
                    accountId: account.id, tokenId: crypto.randomUUID(),
                    label: await preparePlainAccountApiTokenLabel(account.id, "Team billing parity"),
                });
                const headers = { authorization: `Bearer ${pat.token}` };
                const mcp = async (method: string, params?: object) => {
                    const response = await app.inject(remoteMcpTestRequest({ method: "POST", url: "/mcp", headers,
                        payload: { jsonrpc: "2.0", id: 1, method, params } }));
                    expect(response.statusCode, response.body).toBe(200);
                    const result = response.json().result;
                    expect(result, response.body).toBeDefined();
                    return result;
                };
                const call = async (name: string, args: object) => JSON.parse(
                    (await mcp("tools/call", { name, arguments: { v: 1, ...args } })).content[0].text,
                );
                if (account.id === owner.id) {
                    const listed = (await mcp("tools/list", { query: "teams_", compact: true })).tools;
                    for (const [name, readOnly] of [
                        ["teams_seats_get", true], ["teams_usage_get", true],
                        ["teams_usage_shared_get", true], ["teams_usage_sharing_get", true],
                        ["teams_billing_cancel", false], ["teams_seat_requests_decide", false],
                    ] as const) {
                        const tool = listed.find((entry: { name: string }) => entry.name === name);
                        expect(tool, name).toMatchObject({ annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly } });
                    }
                    expect(await call("teams_seats_get", { teamId: team.id })).toMatchObject({ paidSeats: 0 });
                    expect(await call("teams_usage_get", { teamId: team.id })).toMatchObject({
                        quota: { meters: expect.any(Array) }, members: [],
                    });
                    // Reads as the person who owns the token.
                    expect(await call("teams_usage_shared_get", { teamId: team.id, firstDay: "2026-11-02", lastDay: "2026-11-02" })).toMatchObject({ members: expect.arrayContaining([
                        { accountId: member.id, sharing: { level: "none", includeOutside: false }, usage: null },
                    ]) });
                    expect(listed.find((entry: { name: string }) => entry.name === "teams_usage_sharing_set"))
                        .toMatchObject({ annotations: { readOnlyHint: false, destructiveHint: false } });
                    expect(await call("teams_billing_cancel", { teamId: team.id })).toMatchObject({ errorCode: "approval_required" });
                    expect(await call("teams_seat_requests_decide", {
                        teamId: team.id, requestId: "seat-request", decision: "approve",
                    })).toMatchObject({ errorCode: "approval_required" });
                    const raw = await app.inject({ method: "POST", url: "/v1/teams/billing/seats", headers,
                        payload: { v: 1, teamId: team.id } });
                    expect(raw.statusCode).toBe(403);
                } else {
                    expect(await call("teams_seats_get", { teamId: team.id })).toMatchObject({ errorCode: "team_forbidden" });
                    expect(await call("teams_usage_get", { teamId: team.id })).toMatchObject({ errorCode: "team_forbidden" });
                    expect(await call("teams_usage_shared_get", { teamId: team.id, firstDay: "2026-11-02", lastDay: "2026-11-02" })).toMatchObject({ errorCode: "team_forbidden" });
                    expect(await call("teams_usage_sharing_get", { teamId: team.id })).toMatchObject({ level: "none", includeOutside: false });
                    // A connected assistant sets its own person's choice; the owner's stays theirs.
                    expect(await call("teams_usage_sharing_set", { teamId: team.id, level: "totals", includeOutside: false }))
                        .toMatchObject({ level: "totals", includeOutside: false });
                    expect(await db.teamMembership.findMany({ where: { teamId: team.id }, orderBy: { role: "desc" },
                        select: { accountId: true, usageSharingLevel: true } })).toEqual(expect.arrayContaining([
                        { accountId: owner.id, usageSharingLevel: "none" }, { accountId: member.id, usageSharingLevel: "totals" },
                    ]));
                }
            }
            expect(fetchPolar).toHaveBeenCalledTimes(1);
        } finally {
            await app.close();
        }
    });

    it("runs the Account Actions a token names on the Home without a computer, and none of them for a full token", async () => {
        vi.stubEnv("HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED", "1");
        vi.stubEnv("HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME", "1");
        const allowed = ["account.name.set", "account.username.set", "account.avatar.remove", "friends.add"] as const;
        const account = await db.account.create({ data: { encryptionMode: "plain", name: "Before",
            avatar: { path: "public/avatars/before.png", width: 1, height: 1 },
            settings: JSON.stringify({ t: "plain", v: { actionsSettingsV1: {
                v: 1, approvalWaivedSurfaces: Object.fromEntries(allowed.map(id => [id, ["mcp"]])),
            } } }) } });
        const friend = await db.account.create({ data: { encryptionMode: "plain", username: `friend-${crypto.randomUUID().slice(0, 8)}` } });
        const { token } = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Account Actions"),
            grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [...allowed] } }) });
        const full = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Full access") });
        const headers = { authorization: `Bearer ${token}` };
        const app = createComposedParityApp();
        enableSchemaValidation(app);
        registerAccountProfileRoute(app);
        registerAccountUsernameRoute(app);
        registerAccountAvatarRoutes(app);
        await userRoutes(app);
        await app.ready();
        const call = (actionId: ActionId, args: object) => callMcpAction(app, token, actionId, args);
        const readAccount = () => db.account.findUniqueOrThrow({ where: { id: account.id },
            select: { name: true, username: true, avatar: true } });
        try {
            const username = `person-${crypto.randomUUID().slice(0, 8)}`;
            const untouched = await readAccount();
            for (const [actionId, input] of [["account.name.set", { name: "After" }], ["account.username.set", { username }],
                ["account.avatar.remove", {}], ["friends.add", { uid: friend.id }]] as const) {
                expect(await callMcpAction(app, full.token, actionId, input), actionId)
                    .toMatchObject({ failed: true, body: { errorCode: "present_user_required" } });
            }
            expect(await readAccount()).toEqual(untouched);
            expect(await db.userRelationship.count({ where: { fromUserId: account.id } })).toBe(0);

            expect(await call("account.name.set", { name: "After" })).toMatchObject({ failed: false });
            expect(await call("account.username.set", { username })).toMatchObject({ failed: false });
            expect(await call("account.avatar.remove", {})).toMatchObject({ failed: false });
            expect(await call("friends.add", { uid: friend.id })).toMatchObject({ failed: false, body: { user: { id: friend.id } } });
            expect(await readAccount()).toEqual({ name: "After", username, avatar: null });
            expect(await db.userRelationship.count({ where: { fromUserId: account.id, toUserId: friend.id } })).toBe(1);

            // The bare token still can't use the route.
            const direct = await app.inject({ method: "POST", url: "/v1/account/profile", headers, payload: { name: "Unasked" } });
            expect([direct.statusCode, direct.json()]).toEqual([403, { error: "present_user_required" }]);
            expect(await readAccount()).toMatchObject({ name: "After" });
        } finally {
            await app.close();
        }
    });

    it("refuses an Account Action the token doesn't name, although its route accepts admitted Actions", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain", name: "Before" } });
        const { token } = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Name only"),
            grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ["account.name.set"] } }) });
        const app = createComposedParityApp();
        registerAccountProfileRoute(app);
        registerAccountUsernameRoute(app);
        await app.ready();
        try {
            expect(await callMcpAction(app, token, "account.name.set", { name: "After" })).toMatchObject({ failed: false });
            expect(await callMcpAction(app, token, "account.username.set", { username: "not-named" })).toMatchObject({
                failed: true, body: { errorCode: "credential_scope_denied", reason: "action_not_granted" },
            });
            expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { name: true, username: true } }))
                .toEqual({ name: "After", username: null });
        } finally {
            await app.close();
        }
    });

    it("keeps the Actions only a signed-in person may run closed to a token without a computer, also when it names them", async () => {
        const machineId = crypto.randomUUID();
        const secret = { resourceId: "closed-secret", displayName: "Closed secret", kind: "token", accountGrants: [], teamGrants: [], groupGrants: [],
            encryptionMode: "plain", storedContent: { t: "plain", v: { v: 1, name: "Closed secret", kind: "token", value: "fixture" } } };
        const referenceCensus = { accountMode: "plain", profiles: { referenceGuardRevision: "absent", rows: [] } };
        const person = "present_user_required";
        // The Action API sends most of these to a computer; without one it asks for it.
        const closed: ReadonlyArray<readonly [ActionId, "GET" | "POST" | "PUT" | "DELETE", object, mcp?: string, api?: string]> = [
            ["secrets.shared.create", "POST", secret],
            ["secrets.shared.promote", "POST", { ...secret, expectedSettingsVersion: 0, nextSettings: { t: "plain", v: {} }, referenceCensus }],
            ["secrets.shared.update", "POST", { resourceId: secret.resourceId, expectedRevision: 1, displayName: "Renamed", kind: "token", toMode: "plain", storedContent: secret.storedContent }],
            ["secrets.shared.grants.set", "POST", { resourceId: secret.resourceId, expectedRevision: 1, accountGrants: [], teamGrants: [], groupGrants: [] }],
            ["secrets.shared.delete", "POST", { resourceId: secret.resourceId, expectedRevision: 1, expectedSettingsVersion: 0, referenceCensus }],
            ["machines.maintenance.set", "POST", { machineId, window: null, grants: { reboot: "automatic", osUpdates: "automatic", happierUpdates: "automatic" } }],
            ["machines.driveReach.get", "GET", { machineId }, person, person],
            ["machines.driveReach.set", "PUT", { machineId, rule: { kind: "any" } }],
            ["account.machineDriveReach.get", "GET", {}, person, person],
            ["account.machineDriveReach.set", "PUT", { rule: { kind: "any" } }],
            ["account.identity.disconnect", "DELETE", { provider: "mtls" }, "action_disabled", "credential_scope_denied"],
            ["account.signIns.list", "POST", {}, "action_disabled", "credential_scope_denied"],
            ["account.apiTokens.create", "POST", { tokenId: crypto.randomUUID(), label: "Another", grant: API_TOKEN_FULL_GRANT_V1 }, "action_disabled"],
            ["account.apiTokens.update", "POST", { tokenId: crypto.randomUUID(), label: "Another" }],
        ];
        const account = await db.account.create({ data: { encryptionMode: "plain",
            settings: JSON.stringify({ t: "plain", v: { actionsSettingsV1: {
                v: 1, approvalWaivedSurfaces: Object.fromEntries(closed.map(([id]) => [id, ["mcp", "api"]])),
            } } }) } });
        await db.machine.create({ data: { id: machineId, accountId: account.id, metadata: "{}" } });
        const { token } = await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Closed Actions"),
            grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: closed.map(([id]) => id) } }) });
        const app = createComposedParityApp(createExternalActionDaemonDispatcher({ io: new Server() }));
        registerSavedSecretResourceRoutes(app);
        registerMachineMaintenanceRoutes(app);
        registerMachineDriveReachRoutes(app);
        connectConnectExternalRoutes(app);
        registerAccountSignInRoutes(app);
        registerAccountApiTokenManagementRoutes(app);
        await app.ready();
        const readState = async () => ({
            account: await db.account.findUniqueOrThrow({ where: { id: account.id } }),
            machine: await db.machine.findUniqueOrThrow({ where: { accountId_id: { accountId: account.id, id: machineId } } }),
            secrets: await db.savedSecretResource.count(),
            tokens: await db.accountApiToken.count({ where: { accountId: account.id } }),
        });
        const before = await readState();
        try {
            for (const [actionId, method, input, mcpRefusal = person, apiRefusal = "target_required"] of closed) {
                expect(getActionSpec(actionId).inputSchema.safeParse(input).success, actionId).toBe(true);
                expect(await callMcpAction(app, token, actionId, input), actionId)
                    .toMatchObject({ failed: true, body: { errorCode: mcpRefusal } });
                const api = await app.inject({ method: "POST", url: `/v1/actions/${actionId}`, headers: { authorization: `Bearer ${token}` },
                    payload: { v: 1, requestId: crypto.randomUUID(), input } });
                expect(api.json().execution?.errorCode ?? api.json().error, `${actionId}: ${api.body}`).toBe(apiRefusal);
                const path = homeDomainActionPathForMethod(actionId, method);
                const { machineId: inPath, ...body } = input as { machineId?: string };
                const direct = await app.inject({ method, headers: { authorization: `Bearer ${token}` },
                    url: path.replace(":machineId", machineId).replace(":provider", "mtls"),
                    ...(method === "GET" ? {} : { payload: path.includes(":machineId") ? body : { ...body, ...(inPath ? { machineId } : {}) } }) });
                expect([direct.statusCode, direct.json()], actionId).toEqual([403, { error: person }]);
            }
            expect(await readState()).toEqual(before);
        } finally {
            await app.close();
        }
    });

    it("reports SSH repair not enrolled to a scoped API token and MCP", async () => {
        vi.stubEnv("HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN", "https://private-broker.invalid");
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const other = await db.account.create({ data: { encryptionMode: "plain" } });
        const machineId = crypto.randomUUID();
        await db.machine.create({ data: {
            id: machineId, accountId: account.id, metadata: "{}", kind: "persistent", installationId: crypto.randomUUID(),
        } });
        const actionId = MACHINE_REPAIR_ACTION_IDS_V1.get;
        const issue = async (accountId: string) => auth.createApiToken({
            accountId, tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(accountId, "Read SSH repair"),
            grant: ApiTokenGrantV1Schema.parse({
                ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] },
                targets: { sessions: [], machines: [machineId] },
            }),
        });
        const app = createComposedParityApp();
        registerManagedRepairActions(app);
        try {
            const { token } = await issue(account.id);
            expect(await callMcpAction(app, token, actionId, { machineId })).toMatchObject({
                failed: true, body: { errorCode: "management_off" },
            });
            const call = (token: string) => app.inject({
                method: "POST", url: `/v1/actions/${actionId}`, headers: { authorization: `Bearer ${token}` },
                payload: { v: 1, requestId: crypto.randomUUID(), input: { machineId } },
            });
            expect((await call(token)).json()).toMatchObject({ execution: { ok: false, errorCode: "management_off" } });
            expect((await call((await issue(other.id)).token)).json()).toMatchObject({
                execution: { ok: false, errorCode: "machine_access_denied" },
            });
        } finally {
            await app.close();
        }
    });

    it("keeps Supporter ring consent behind approval and the signed Account's eligibility", async () => {
        vi.stubEnv("HAPPIER_FEATURE_SUPPORTER__ENABLED", "1");
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const token = await auth.createToken(account.id, undefined, {
            signIn: "new", kind: "account", authority: "present_user",
        });
        const actionId = SUPPORTER_RING_SET_ACTION_ID_V1;
        const toolName = getActionSpec(actionId).bindings?.mcpToolName;
        const app = createComposedParityApp();
        registerSupporterRoutes(app, { billingConfigured: false });
        const headers = { authorization: `Bearer ${token}` };
        const readRing = async () => (await db.account.findUniqueOrThrow({
            where: { id: account.id }, select: { supporterRing: true },
        })).supporterRing;
        const mcp = async (method: string, params: object = {}) => {
            const response = await app.inject(remoteMcpTestRequest({
                method: "POST", url: "/mcp", headers,
                payload: { jsonrpc: "2.0", id: 1, method, params },
            }));
            expect(response.statusCode).toBe(200);
            return readRemoteMcpTestResponse(response);
        };
        const call = async (visible: boolean) => {
            const response = await mcp("tools/call", { name: toolName, arguments: { visible } }) as {
                result: { content: Array<{ text: string }> };
            };
            return JSON.parse(response.result.content[0].text);
        };
        try {
            const listed = await mcp("tools/list", { query: toolName });
            expect(listed).toMatchObject({ result: { tools: expect.arrayContaining([expect.objectContaining({ name: toolName })]) } });
            expect(await call(true)).toMatchObject({ errorCode: "approval_required" });
            expect(await readRing()).toBe(false);

            await db.account.update({
                where: { id: account.id },
                data: { settings: JSON.stringify({ t: "plain", v: { actionsSettingsV1: {
                    v: 1, approvalWaivedSurfaces: { [actionId]: ["mcp"] },
                } } }) },
            });
            const directRefusal = await app.inject({
                method: "PUT", url: "/v1/account/supporter/ring", headers, payload: { visible: true },
            });
            expect(directRefusal.statusCode).toBe(409);
            expect(await call(true)).toMatchObject({ errorCode: directRefusal.json().error });
            expect(await readRing()).toBe(false);

            await db.supporterRecord.create({ data: {
                accountId: account.id, code: generateSupporterCode(), kind: "supporter_once", number: 7, grantedAt: new Date(),
            } });
            expect(await call(true)).toEqual({ visible: true });
            expect(await readRing()).toBe(true);
            expect(await call(false)).toEqual({ visible: false });
            expect(await readRing()).toBe(false);
        } finally {
            await app.close();
        }
    });

    it("advertises both child reads and dispatches them to the exact parent Session", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const sessionId = crypto.randomUUID();
        const pat = await auth.createApiToken({
            accountId: account.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Child read parity"),
            grant: ApiTokenGrantV1Schema.parse({
                ...API_TOKEN_FULL_GRANT_V1,
                actions: { families: [], ids: [SESSION_SUBAGENTS_LIST_ACTION_ID, SESSION_SUBAGENTS_GET_ACTION_ID] },
                targets: { sessions: [sessionId], machines: [] },
            }),
        });
        const app = createComposedParityApp(async ({ actionId, envelope, principal }) => ({
            kind: "response",
            prepared: prepareExternalActionResponseEnvelopeV1({
                v: 1,
                actionId,
                requestId: envelope.requestId,
                execution: {
                    ok: true,
                    result: { actionId, target: envelope.target, accountId: principal.accountId, input: envelope.v === 1 ? envelope.input : null },
                },
            }),
        }));
        await app.ready();
        const mcp = async (method: string, params?: Record<string, unknown>, token = pat.token) =>
            await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: { authorization: `Bearer ${token}` },
                payload: { jsonrpc: "2.0", id: 1, method, params },
            }));
        try {
            const catalog = await mcp("tools/list", { query: "sessions_subagents_", compact: true });
            expect(catalog.statusCode).toBe(200);
            const names = new Set(catalog.json().result.tools.map((tool: { name: string }) => tool.name));
            expect(names.has("sessions_subagents_list")).toBe(true);
            expect(names.has("sessions_subagents_get")).toBe(true);
            for (const [actionId, name, args] of [
                [SESSION_SUBAGENTS_LIST_ACTION_ID, "sessions_subagents_list", { sessionId }],
                [SESSION_SUBAGENTS_GET_ACTION_ID, "sessions_subagents_get", { sessionId, entryId: "subagent_sidechain:child", toolId: "child" }],
            ] as const) {
                const read = await mcp("tools/call", { name, arguments: args });
                expect(read.statusCode).toBe(200);
                const result = read.json().result;
                expect(result?.isError).toBeUndefined();
                expect(JSON.parse(result.content[0].text)).toEqual({
                    actionId,
                    target: { kind: "session", sessionId },
                    accountId: account.id,
                    input: args,
                });
            }
        } finally {
            await app.close();
        }
    });

    it("lists the same Workflow Run membership over HTTP and remote MCP without a connected Machine", async () => {
        const actionId = "workflow.run.list";
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const pat = await auth.createApiToken({
            accountId: account.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Workflow Run membership parity"),
        });
        const app = createComposedParityApp();
        const toolName = getActionSpec(actionId).bindings?.mcpToolName;
        const input = { projection: "membership" };
        const callMcp = async (token: string, args: object) => {
            const response = await app.inject(remoteMcpTestRequest({
                method: "POST", url: "/mcp", headers: { authorization: `Bearer ${token}` },
                payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: toolName, arguments: args } },
            }));
            expect(response.statusCode).toBe(200);
            const { result } = readRemoteMcpTestResponse(response) as { result: { isError?: boolean; content: [{ text: string }] } };
            return { isError: result.isError, data: JSON.parse(result.content[0].text) };
        };
        const callHttp = (token: string, args: object, requestId = crypto.randomUUID()) => app.inject({
            method: "POST", url: `/v1/actions/${actionId}`, headers: { authorization: `Bearer ${token}` },
            payload: { v: 1, requestId, input: args },
        });
        try {
            const mcp = await callMcp(pat.token, input);
            expect(mcp.isError).toBeUndefined();
            const result = WorkflowActionOutputSchemasV1[actionId].parse(mcp.data);
            expect(result).toMatchObject({ projection: "membership", runs: [] });

            const requestId = crypto.randomUUID();
            const http = await callHttp(pat.token, input, requestId);
            expect(http.statusCode).toBe(200);
            expect(http.json()).toMatchObject({ v: 1, actionId, requestId, execution: { ok: true, result } });
            WorkflowActionOutputSchemasV1[actionId].parse(http.json().execution.result);

            const { accountId } = await createRotatedE2eeAccount({ seed: 58 });
            const tokenId = crypto.randomUUID();
            const encryptedPat = await auth.createApiToken({ accountId, tokenId,
                label: await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, "Workflow Run membership refusal") });
            const deniedHttp = await callHttp(encryptedPat.token, input);
            expect(deniedHttp.statusCode).toBe(200);
            const refusal = deniedHttp.json().execution;
            expect(refusal).toMatchObject({ ok: false, errorCode: "e2ee_machine_required" });
            const deniedMcp = await callMcp(encryptedPat.token, input);
            expect(deniedMcp.isError).toBe(true);
            expect(deniedMcp.data).toMatchObject({
                errorCode: refusal.errorCode, message: expect.any(String),
            });

            const invalidInput = { projection: "unsupported" };
            const invalidMcp = await callMcp(pat.token, invalidInput);
            expect(invalidMcp.isError).toBe(true);
            expect(invalidMcp.data).toMatchObject({ errorCode: "invalid_parameters" });
            const invalidHttp = await callHttp(pat.token, invalidInput);
            expect(invalidHttp.statusCode).toBe(200);
            expect(invalidHttp.json().execution).toMatchObject({
                ok: false, errorCode: invalidMcp.data.errorCode, details: invalidMcp.data.details,
            });
        } finally {
            await app.close();
        }
    });

    it("discovers every catalog Workflow Action through remote MCP without a hand-maintained tool list", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const pat = await auth.createApiToken({
            accountId: account.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Workflow tool discovery parity"),
        });
        const app = createComposedParityApp();
        try {
            const response = await app.inject(remoteMcpTestRequest({
                method: "POST", url: "/mcp",
                headers: { authorization: `Bearer ${pat.token}`, "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
                payload: { jsonrpc: "2.0", id: 1, method: "tools/list", params: { query: "workflow", compact: true } },
            }));
            expect(response.statusCode).toBe(200);
            const tools: Array<{ name: string; annotations: object }> = response.json().result.tools;
            const byName = new Map(tools.map(tool => [tool.name, tool.annotations]));
            for (const id of WORKFLOW_ACTION_IDS_V1) {
                const spec = getActionSpec(id);
                expect(PublicActionIdSchema.safeParse(id).success, id).toBe(true);
                expect(spec.surfaces, id).toMatchObject({ ui: true, cli: true, agent: true, mcp: true, api: true });
                expect(byName.get(spec.bindings?.mcpToolName ?? ""), id).toMatchObject({ destructiveHint: spec.safety === "danger" });
            }
        } finally {
            await app.close();
        }
    });

    it("lists and resolves Workflow starters with an encrypted Account PAT and no connected Machine", async () => {
        const { accountId } = await createRotatedE2eeAccount({ seed: 59 });
        const tokenId = crypto.randomUUID();
        const { token } = await auth.createApiToken({ accountId, tokenId,
            label: await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, "Workflow starter catalog parity") });
        const app = createComposedParityApp();
        const headers = { authorization: `Bearer ${token}` };
        const runOnBoth = async (actionId: ActionId, input: object) => {
            const mcp = await app.inject(remoteMcpTestRequest({
                method: "POST", url: "/mcp", headers,
                payload: { jsonrpc: "2.0", id: 1, method: "tools/call",
                    params: { name: getActionSpec(actionId).bindings?.mcpToolName, arguments: input } },
            }));
            expect(mcp.statusCode).toBe(200);
            const { result } = mcp.json();
            expect(result.isError).toBeUndefined();
            const value = getActionSpec(actionId).outputSchema?.parse(JSON.parse(result.content[0].text));
            const http = await app.inject({
                method: "POST", url: `/v1/actions/${actionId}`, headers,
                payload: { v: 1, requestId: crypto.randomUUID(), input },
            });
            expect(http.statusCode).toBe(200);
            expect(http.json().execution).toMatchObject({ ok: true, result: value });
            return value;
        };
        try {
            const catalog = await runOnBoth("workflow.starters.list", { query: "ask-once", limit: 1 });
            expect(catalog).toMatchObject({ examples: [expect.objectContaining({ key: "ask-once" })] });
            const resolved = await runOnBoth("workflow.starters.resolve", { key: "ask-once" });
            expect(resolved).toMatchObject({ status: "ready", example: { key: "ask-once" } });
            await expect(runOnBoth("workflow.starters.resolve", { key: "triage-session-questions" }))
                .resolves.toEqual({ status: "requires_session" });
        } finally {
            await app.close();
        }
    });

    it("executes Workflows v2, Folders, Side Chat, and Policy actions across External Remote MCP and HTTP API, and enforces present_user boundaries", async () => {
        const plainAccount = await db.account.create({ data: { encryptionMode: "plain" } });
        const plainPat = await auth.createApiToken({
            accountId: plainAccount.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(plainAccount.id, "Plain Parity"),
        });
        const plainAccountToken = await auth.createToken(plainAccount.id, undefined, {
            kind: "account",
            authority: "present_user",
            signIn: "new",
        });

        const dispatchedCalls: Array<{ actionId: string; input: unknown; target?: unknown }> = [];
        const dispatch: ExternalActionDaemonDispatcher = async (request) => {
            dispatchedCalls.push({ actionId: request.actionId, input: request.envelope.v === 1 ? request.envelope.input : undefined,
                ...(request.envelope.target === undefined ? {} : { target: request.envelope.target }) });
            return {
                kind: "response",
                prepared: prepareExternalActionResponseEnvelopeV1({
                    v: 1,
                    actionId: request.actionId,
                    requestId: request.envelope.requestId,
                    execution: {
                        ok: true,
                        result: {
                            dispatchedActionId: request.actionId,
                            echoedInput: request.envelope.v === 1 ? request.envelope.input : null,
                        },
                    },
                }),
            };
        };

        const app = createComposedParityApp(dispatch);
        await app.ready();
        try {
            // 1. External Remote MCP tools/call on plain account (2025-11-25 & 2026-07-28)
            const suiteStart = {
                runId: "11111111-1111-4111-8111-111111111111",
                source: { kind: "saved", definitionId: "22222222-2222-4222-8222-222222222222", revision: { headerVersion: 1, bodyVersion: 1 } },
                testSelection: { kind: "exact", tests: [{ blockId: "check" }] },
            };
            const cases: ReadonlyArray<Readonly<{
                toolName: string;
                actionId: ActionId;
                args: Record<string, unknown>;
                protocolVersion: string;
            }>> = [
                {
                    toolName: "reports_board_digest",
                    actionId: REPORTS_BOARD_DIGEST_ACTION_ID_V1,
                    args: { boardId: "board-1", machineId: "machine-1" },
                    protocolVersion: MCP_PROTOCOL_VERSION_2026_07_28,
                },
                {
                    toolName: "side_chat_list",
                    actionId: "ui.side_chat.list",
                    args: {},
                    protocolVersion: MCP_PROTOCOL_VERSION_2026_07_28,
                },
                {
                    toolName: "artifact_folders_list",
                    actionId: "artifact.folders.list",
                    args: { artifactIds: ["art_1", "art_2"] },
                    protocolVersion: MCP_PROTOCOL_VERSION_2026_07_28,
                },
                {
                    toolName: "workflow_run_start",
                    actionId: "workflow.run.start",
                    args: {
                        runId: "11111111-1111-4111-8111-111111111111",
                        source: {
                            kind: "inline",
                            definition: {
                                version: 1,
                                blocks: [{ kind: "step", id: "check", name: "Check", document: { text: "Check", references: [], attachments: [] } }],
                            },
                            testStep: {
                                fromOccurrencePath: { blockId: "check", scope: [] },
                                mockOutputs: [{ occurrencePath: { blockId: "check", scope: [] }, output: { status: "ok" } }],
                            },
                        },
                    },
                    protocolVersion: MCP_PROTOCOL_VERSION_2025_11_25,
                },
                {
                    toolName: "workflow_run_start",
                    actionId: "workflow.run.start",
                    args: suiteStart,
                    protocolVersion: MCP_PROTOCOL_VERSION_2025_11_25,
                },
                {
                    toolName: "actions_policy_get",
                    actionId: "actions.policy.get",
                    args: { profiles: true },
                    protocolVersion: MCP_PROTOCOL_VERSION_2026_07_28,
                },
            ];

            for (const testCase of cases) {
                const response = await app.inject(remoteMcpTestRequest({
                    method: "POST",
                    url: "/mcp",
                    headers: {
                        authorization: `Bearer ${plainPat.token}`,
                        "mcp-protocol-version": testCase.protocolVersion,
                    },
                    payload: {
                        jsonrpc: "2.0",
                        id: testCase.toolName,
                        method: "tools/call",
                        params: { name: testCase.toolName, arguments: testCase.args },
                    },
                }));
                expect(response.statusCode, testCase.toolName).toBe(200);
                const message = readRemoteMcpTestResponse(response) as {
                    result: { content: Array<{ text: string }>; isError?: boolean };
                };
                expect(message, response.body).toHaveProperty("result.content");
                const { result } = message;
                const parsed = JSON.parse(result.content[0].text);
                expect(result.isError, `${testCase.toolName}: ${parsed.errorCode ?? "success"}`).toBeUndefined();
                expect(parsed).toMatchObject({
                    dispatchedActionId: testCase.actionId,
                    echoedInput: testCase.args,
                });
            }
            expect(dispatchedCalls).toContainEqual({
                actionId: REPORTS_BOARD_DIGEST_ACTION_ID_V1,
                input: { boardId: "board-1", machineId: "machine-1" },
                target: { kind: "machine", machineId: "machine-1" },
            });

            const accountSettings = {
                where: { id: plainAccount.id },
                select: { settings: true, settingsVersion: true },
            } as const;
            const settingsBefore = await db.account.findUniqueOrThrow(accountSettings);
            const dispatchedBefore = dispatchedCalls.length;
            const policySetRefusal = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${plainPat.token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: {
                    jsonrpc: "2.0",
                    id: "policy-set",
                    method: "tools/call",
                    params: {
                        name: "actions_policy_set",
                        arguments: { actionId: "session.spawn_new", audience: "agent", mode: "ask_first" },
                    },
                },
            }));
            expect(policySetRefusal.statusCode).toBe(200);
            const policySetReply = readRemoteMcpTestResponse(policySetRefusal) as {
                result: { isError?: boolean; content: Array<{ text: string }> };
            };
            expect(policySetReply).toHaveProperty("result.isError", true);
            expect(JSON.parse(policySetReply.result.content[0].text)).toMatchObject({ errorCode: "present_user_required" });
            expect(dispatchedCalls).toHaveLength(dispatchedBefore);
            await expect(db.account.findUniqueOrThrow(accountSettings)).resolves.toEqual(settingsBefore);

            // E2EE online/offline and cross-person placement use the real dispatcher
            // in registerRemoteMcpRoutes.composed.integration.spec.ts.

            // 4. HTTP API: POST /v1/actions/:actionId for workflow.run.start, artifact.folders.list, ui.side_chat.list, actions.policy.get
            for (const [actionId, input] of [
                ["workflow.run.start", suiteStart],
                ["ui.side_chat.list", {}],
                ["artifact.folders.list", { artifactIds: ["art_1"] }],
                ["actions.policy.get", { profiles: true }],
            ] as const) {
                const httpResponse = await app.inject({
                    method: "POST",
                    url: `/v1/actions/${actionId}`,
                    headers: { authorization: `Bearer ${plainPat.token}` },
                    payload: { v: 1, requestId: crypto.randomUUID(), input },
                });
                expect(httpResponse.statusCode, `POST /v1/actions/${actionId}`).toBe(200);
                expect(httpResponse.json()).toMatchObject({
                    v: 1,
                    actionId,
                    execution: {
                        ok: true,
                        result: { dispatchedActionId: actionId, echoedInput: input },
                    },
                });
            }

            // 5. HTTP API: Plan B Community Index REST endpoint (GET /v1/community-index/following)
            const followingRes = await app.inject({
                method: "GET",
                url: "/v1/community-index/following",
                headers: { authorization: `Bearer ${plainAccountToken}` },
            });
            expect(followingRes.statusCode).toBe(200);
            expect(followingRes.json()).toEqual({ listings: [] });

            // And verify present_user guard on Community Index following route rejects API tokens
            const followingWithPat = await app.inject({
                method: "GET",
                url: "/v1/community-index/following",
                headers: { authorization: `Bearer ${plainPat.token}` },
            });
            expect(followingWithPat.statusCode).toBe(403);
            expect(followingWithPat.json()).toMatchObject({ error: "present_user_required" });
        } finally {
            await app.close();
        }
    });
});
