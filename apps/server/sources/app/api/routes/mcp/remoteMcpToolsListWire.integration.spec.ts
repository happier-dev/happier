import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import Fastify from "fastify";
import { ZodTypeProvider } from "fastify-type-provider-zod";
import { describe, expect, it, vi } from "vitest";
import { remoteMcpTestRequest } from "./remoteMcpTestWire";

import {
    MCP_PROTOCOL_VERSION_2026_07_28,
} from "@happier-dev/protocol/mcp/protocol2026V1";

import type { Fastify as AppFastify } from "@/app/api/types";
import { enableApiCompression } from "@/app/api/utils/enableApiCompression";

import { registerRemoteMcpRoutes } from "./registerRemoteMcpRoutes";


// List discovery reads Account settings. Stub only the database boundary for this wire fixture.
vi.mock("@/storage/db", async (importOriginal) => ({
    ...await importOriginal<typeof import("@/storage/db")>(),
    db: { $queryRaw: async () => [{ encryptionMode: "plain", settings: null, encryptedSettings: null }] },
}));

interface WireToolShape {
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    annotations: {
        title?: string;
        readOnlyHint: boolean;
        destructiveHint: boolean;
    };
}

async function createAuthedMcpApp(options?: Readonly<{ withApiCompression?: boolean; requireBearer?: string }>): Promise<AppFastify> {
    const app = Fastify({ logger: false });
    enableSchemaValidation(app);
    if (options?.withApiCompression) {
        await enableApiCompression(app);
    }
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    typed.decorate("authenticate", async (request: any, reply: any) => {
        if (options?.requireBearer && request.headers.authorization !== `Bearer ${options.requireBearer}`) {
            reply.code(401).send({ error: "invalid_token" });
            return reply;
        }
        request.userId = "acct_w60_p6";
        request.authTokenKind = "account";
        request.authAuthority = "present_user";
    });
    registerRemoteMcpRoutes(typed, { oauth: { resolvePublicBaseUrl: () => "https://home.example" } });
    await typed.ready();
    return typed;
}

describe("Remote MCP /mcp tools/list wire compaction, HTTP compression and cursor pagination", () => {
    it("serves equivalent catalog pages through the SDK with identity, gzip and Brotli", async () => {
        const app = await createAuthedMcpApp({ withApiCompression: true });
        try {
            const list = (acceptEncoding: string, id: string | number) => app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: { "accept-encoding": acceptEncoding },
                payload: { jsonrpc: "2.0", id, method: "tools/list", params: { query: "session", limit: 50 } },
            }));
            const identity = await list("identity", 1);
            expect(identity.statusCode, identity.body).toBe(200);
            expect(identity.headers["content-encoding"]).toBeUndefined();
            const baseline = identity.json();
            expect(baseline.result.tools).toHaveLength(50);
            for (const [encoding, decompress] of [
                ["gzip", gunzipSync],
                ["br", brotliDecompressSync],
            ] as const) {
                const id = `request-"quoted"-日本語-${encoding}`;
                const compressed = await list(encoding, id);
                expect(compressed.statusCode).toBe(200);
                expect(compressed.headers["content-encoding"]).toBe(encoding);
                expect(compressed.rawPayload.byteLength).toBeLessThan(identity.rawPayload.byteLength);
                expect(JSON.parse(decompress(compressed.rawPayload).toString("utf8"))).toEqual({ ...baseline, id });
            }
        } finally {
            await app.close();
        }
    }, 60_000);

    it("losslessly compacts Draft-7 schema noise ($schema, empty required, default additionalProperties: true) while preserving additionalProperties: false", async () => {
        const app = await createAuthedMcpApp();
        try {
            const res = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: { "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
                payload: { jsonrpc: "2.0", id: 1, method: "tools/list", params: { query: "workflow_validate" } },
            }));
            expect(res.statusCode).toBe(200);
            const tools = (res.json() as { result: { tools: WireToolShape[] } }).result.tools;
            expect(tools).toContainEqual(expect.objectContaining({ name: "workflow_validate" }));

            const schemaDirectiveTools: string[] = [];
            let preservedLiteralSchemaProperties = 0;
            let emptyRequired = 0;
            let additionalTrue = 0;
            let additionalFalse = 0;
            const mapKeywords = new Set(["properties", "patternProperties", "dependentSchemas", "$defs", "definitions"]);
            const arrayKeywords = new Set(["anyOf", "oneOf", "allOf", "prefixItems"]);
            const childKeywords = new Set(["not", "if", "then", "else", "items", "contains", "additionalItems", "additionalProperties", "unevaluatedProperties", "unevaluatedItems", "propertyNames"]);
            let toolName = "";
            const walkSchemaNode = (node: unknown): void => {
                if (!node || typeof node !== "object" || Array.isArray(node)) return;
                const rec = node as Record<string, unknown>;
                if ("$schema" in rec) schemaDirectiveTools.push(toolName);
                if (Array.isArray(rec.required) && rec.required.length === 0) emptyRequired += 1;
                if (rec.additionalProperties === true) additionalTrue += 1;
                if (rec.additionalProperties === false) additionalFalse += 1;
                for (const [k, value] of Object.entries(rec)) {
                    if (mapKeywords.has(k) && value && typeof value === "object" && !Array.isArray(value)) {
                        for (const [propKey, propVal] of Object.entries(value as Record<string, unknown>)) {
                            if (k === "properties" && propKey === "$schema") preservedLiteralSchemaProperties += 1;
                            walkSchemaNode(propVal);
                        }
                    } else if (arrayKeywords.has(k) && Array.isArray(value)) {
                        value.forEach(walkSchemaNode);
                    } else if (childKeywords.has(k)) {
                        if (k === "items" && Array.isArray(value)) value.forEach(walkSchemaNode);
                        else walkSchemaNode(value);
                    }
                }
            };
            for (const tool of tools) {
                expect(tool.inputSchema).toMatchObject({ type: "object" });
                toolName = tool.name;
                walkSchemaNode(tool.inputSchema);
            }
            expect(schemaDirectiveTools).toEqual([]);
            expect(preservedLiteralSchemaProperties).toBeGreaterThan(0);
            expect(emptyRequired).toBe(0);
            expect(additionalTrue).toBe(0);
            expect(additionalFalse).toBeGreaterThan(0);
        } finally {
            await app.close();
        }
    }, 60_000);

    it("supports MCP-spec cursor/nextCursor pagination with stable query results, smaller pages, and typed errors for invalid params", async () => {
        const app = await createAuthedMcpApp({ withApiCompression: true });
        try {
            const fullRes = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: {
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                    "accept-encoding": "gzip",
                },
                payload: { jsonrpc: "2.0", id: "full", method: "tools/list", params: { query: "session" } },
            }));
            const fullTools = (JSON.parse(gunzipSync(fullRes.rawPayload).toString("utf8")) as {
                result: { tools: WireToolShape[] };
            }).result.tools;
            const fullGzipBytes = fullRes.rawPayload.byteLength;

            // Walk via cursor: "" (default page size 50)
            const collected: WireToolShape[] = [];
            let cursor: string | undefined = "";
            let pageCount = 0;
            let firstPageBrBytes = 0;
            while (cursor !== undefined) {
                const pageRes = await app.inject(remoteMcpTestRequest({
                    method: "POST",
                    url: "/mcp",
                    headers: {
                        "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                        "accept-encoding": "br, gzip",
                    },
                    payload: {
                        jsonrpc: "2.0",
                        id: `page-${pageCount}`,
                        method: "tools/list",
                        params: { cursor, ...(pageCount === 0 ? { query: "session" } : {}) },
                    },
                }));
                expect(pageRes.statusCode).toBe(200);
                expect(pageRes.headers["content-encoding"]).toBe("br");
                if (pageCount === 0) {
                    firstPageBrBytes = pageRes.rawPayload.byteLength;
                }
                const parsed = JSON.parse(brotliDecompressSync(pageRes.rawPayload).toString("utf8")) as {
                    jsonrpc: string;
                    id: string;
                    result: { resultType?: string; tools: WireToolShape[]; nextCursor?: string };
                };
                expect(parsed.id).toBe(`page-${pageCount}`);
                expect(parsed.result.resultType).toBeDefined();
                expect(parsed.result.tools.length).toBeGreaterThan(0);
                expect(parsed.result.tools.length).toBeLessThanOrEqual(50);
                collected.push(...parsed.result.tools);
                cursor = parsed.result.nextCursor;
                pageCount += 1;
                expect(pageCount).toBeLessThan(100);
            }

            expect(collected.map((t) => t.name)).toEqual(fullTools.map((t) => t.name));
            expect(new Set(collected.map((t) => t.name)).size).toBe(fullTools.length);
            expect(pageCount).toBeGreaterThan(1);
            expect(firstPageBrBytes).toBeLessThan(fullGzipBytes);

            // Fail-closed validation on invalid cursors and limits
            for (const badParams of [
                { cursor: "not-a-valid-cursor" },
                { cursor: "v1:99999999:50" },
                { limit: 0 },
                { limit: -10 },
                { limit: 1.5 },
                { limit: "50" },
            ]) {
                const badRes = await app.inject(remoteMcpTestRequest({
                    method: "POST",
                    url: "/mcp",
                    headers: { "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
                    payload: { jsonrpc: "2.0", id: "bad", method: "tools/list", params: badParams },
                }));
                expect(badRes.statusCode).toBe(200);
                expect(badRes.json()).toMatchObject({
                    jsonrpc: "2.0",
                    id: "bad",
                    error: { code: -32602 },
                });
            }
        } finally {
            await app.close();
        }
    }, 120_000);

    it("supports compact and query discovery via top-level params and _meta passthrough, and keeps 401 fail-closed", async () => {
        const app = await createAuthedMcpApp({ withApiCompression: true, requireBearer: "valid-pat" });
        try {
            // Unauthenticated request with br + cursor + compact still fails closed with 401
            const unauth = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: {
                    "accept-encoding": "br, gzip",
                    "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
                },
                payload: {
                    jsonrpc: "2.0",
                    id: "unauth",
                    method: "tools/list",
                    params: { cursor: "", compact: true },
                },
            }));
            expect(unauth.statusCode).toBe(401);

            const authHeaders = {
                authorization: "Bearer valid-pat",
                "accept-encoding": "br, gzip",
                "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28,
            };

            // Both formats advertise the same direct tools.
            const compactRes = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: authHeaders,
                payload: {
                    jsonrpc: "2.0",
                    id: "compact-all",
                    method: "tools/list",
                    params: { compact: true },
                },
            }));
            expect(compactRes.statusCode).toBe(200);
            expect(compactRes.headers["content-encoding"]).toBe("br");
            // Measured against the full list, so that a new Action doesn't break it.
            const fullRes = await app.inject(remoteMcpTestRequest({ method: "POST", url: "/mcp", headers: authHeaders,
                payload: { jsonrpc: "2.0", id: "full", method: "tools/list" } }));
            expect(fullRes.headers["content-encoding"]).toBe("br");
            expect(compactRes.rawPayload.byteLength).toBeLessThan(fullRes.rawPayload.byteLength);
            const compactJson = JSON.parse(brotliDecompressSync(compactRes.rawPayload).toString("utf8")) as {
                result: { tools: WireToolShape[]; nextCursor?: string };
            };
            const fullJson = JSON.parse(brotliDecompressSync(fullRes.rawPayload).toString("utf8")) as typeof compactJson;
            expect(compactJson.result.tools.map(tool => tool.name)).toEqual(fullJson.result.tools.map(tool => tool.name));
            expect(compactJson.result.nextCursor).toBeUndefined();
            for (const tool of compactJson.result.tools) {
                expect(tool.inputSchema).toEqual({ type: "object", properties: {} });
                expect(typeof tool.name).toBe("string");
                expect(typeof tool.description).toBe("string");
                expect(typeof tool.annotations.readOnlyHint).toBe("boolean");
            }

            // Query + limit via _meta passthrough (used by MCP SDK bridges)
            const filteredRes = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: authHeaders,
                payload: {
                    jsonrpc: "2.0",
                    id: "meta-query",
                    method: "tools/list",
                    params: {
                        cursor: "",
                        _meta: {
                            "happier/toolsList": {
                                query: "session",
                                limit: 15,
                                compact: true,
                            },
                        },
                    },
                },
            }));
            expect(filteredRes.statusCode).toBe(200);
            const filteredBody = filteredRes.headers["content-encoding"] === "br"
                ? brotliDecompressSync(filteredRes.rawPayload).toString("utf8")
                : filteredRes.body;
            const filteredJson = JSON.parse(filteredBody) as {
                result: { tools: WireToolShape[]; nextCursor?: string };
            };
            expect(filteredJson.result.tools.length).toBeGreaterThan(0);
            expect(filteredJson.result.tools.length).toBeLessThanOrEqual(15);
            for (const tool of filteredJson.result.tools) {
                const haystack = `${tool.name} ${tool.description} ${tool.annotations.title ?? ""}`.toLowerCase();
                expect(haystack).toContain("session");
                expect(tool.inputSchema).toEqual({ type: "object", properties: {} });
            }
        } finally {
            await app.close();
        }
    }, 120_000);
});
