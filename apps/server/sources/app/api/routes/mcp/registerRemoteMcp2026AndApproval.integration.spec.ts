import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listActionSpecMcpToolBindings } from "@happier-dev/protocol/actions/actionSpecs";
import {
    MCP_PROTOCOL_VERSION_2025_11_25,
    MCP_PROTOCOL_VERSION_2026_07_28,
    MCP_PROTOCOL_VERSION_META_KEY,
    MCP_RESULT_TYPE_COMPLETE,
    MCP_SERVER_INFO_META_KEY,
} from "@happier-dev/protocol/mcp/protocol2026V1";

import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { auth } from "@/app/auth/auth";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { registerRemoteMcpRoutes } from "./registerRemoteMcpRoutes";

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
    it("MCP-R1: returns supportedVersions and resultType on 2026-07-28 server/discover and tools/list while keeping 2025-11-25 clean", async () => {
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
        registerRemoteMcpRoutes(app as never, {});
        await app.ready();

        try {
            const discover = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: { jsonrpc: "2.0", id: 1, method: "server/discover", params: {} },
            });
            expect(discover.statusCode).toBe(200);
            expect(discover.json().result).toMatchObject({
                resultType: MCP_RESULT_TYPE_COMPLETE,
                supportedVersions: [MCP_PROTOCOL_VERSION_2026_07_28, MCP_PROTOCOL_VERSION_2025_11_25],
                protocolVersion: MCP_PROTOCOL_VERSION_2026_07_28,
                _meta: {
                    [MCP_SERVER_INFO_META_KEY]: {
                        name: "dev.happier/home-mcp",
                        title: "Happier Home MCP",
                        version: "0.3.0",
                    },
                },
            });

            const list2026 = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
            });
            expect(list2026.statusCode).toBe(200);
            expect(list2026.json().result.resultType).toBe(MCP_RESULT_TYPE_COMPLETE);
            expect(Array.isArray(list2026.json().result.tools)).toBe(true);

            // Protocol version carried via 2026 request _meta also negotiates 2026-07-28.
            const ping2026Meta = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: { authorization: `Bearer ${token}` },
                payload: {
                    jsonrpc: "2.0",
                    id: 21,
                    method: "ping",
                    params: { _meta: { [MCP_PROTOCOL_VERSION_META_KEY]: MCP_PROTOCOL_VERSION_2026_07_28 } },
                },
            });
            expect(ping2026Meta.statusCode).toBe(200);
            expect(ping2026Meta.headers["mcp-protocol-version"]).toBe(MCP_PROTOCOL_VERSION_2026_07_28);
            expect(ping2026Meta.json().result.resultType).toBe(MCP_RESULT_TYPE_COMPLETE);

            const list2025 = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: {
                    authorization: `Bearer ${token}`,
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2025_11_25,
                },
                payload: { jsonrpc: "2.0", id: 3, method: "tools/list", params: {} },
            });
            expect(list2025.statusCode).toBe(200);
            expect(list2025.json().result.resultType).toBeUndefined();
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
                        "projects.list": {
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
        registerRemoteMcpRoutes(app as never, {});
        await app.ready();

        try {
            const projectsListTool = findMcpToolNameForActionId("projects.list");
            const askRes = await app.inject({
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
                    params: { name: projectsListTool, arguments: {} },
                },
            });
            expect(askRes.statusCode).toBe(200);
            const askResult = askRes.json().result;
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

            // E2EE account remains strictly fail-closed
            const e2eeRes = await app.inject({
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
                    params: { name: projectsListTool, arguments: {} },
                },
            });
            expect(e2eeRes.statusCode).toBe(200);
            const e2eePayload = JSON.parse(e2eeRes.json().result.content[0].text);
            expect(e2eePayload.errorCode).toBe("e2ee_machine_required");
        } finally {
            await app.close();
        }
    });
});
