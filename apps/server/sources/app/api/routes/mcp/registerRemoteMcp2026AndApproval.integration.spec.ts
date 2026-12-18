import { randomUUID } from "node:crypto";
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
            const askRes = await app.inject(remoteMcpTestRequest({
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
});
