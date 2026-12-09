import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";
import { describe, expect, it, vi } from "vitest";

import { MCP_PROTOCOL_VERSION_2026_07_28 } from "@happier-dev/protocol/mcp/protocol2026V1";

import type { Fastify as AppFastify } from "@/app/api/types";
import type { ExternalActionDaemonDispatcher } from "@/app/api/socket/externalActionDispatcher";

function createMinimalAuthedApp(dispatch?: ExternalActionDaemonDispatcher): AppFastify {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    typed.decorate("authenticate", async (request: any) => {
        request.userId = "acct_cost_contract";
        request.authTokenKind = "account";
        request.authAuthority = "present_user";
    });
    return typed;
}

describe("registerRemoteMcpRoutes catalog cost contracts", () => {
    it("resolves tools/call without eagerly compiling JSON schemas for the full tools/list catalog", async () => {
        vi.resetModules();
        const freshJsonSchemaMod = await import("@happier-dev/protocol/actions/actionInputJsonSchema");
        const freshActionSpecsMod = await import("@happier-dev/protocol/actions/actionSpecs");
        // Warm protocol's own static ActionSpec registry & family normalization before spying
        // so we measure only Remote MCP's catalog schema compilation cost.
        freshActionSpecsMod.listActionSpecs();
        freshActionSpecsMod.listActionSpecMcpToolBindings();
        const schemaSpy = vi.spyOn(freshJsonSchemaMod, "zodSchemaToJsonSchemaObject");
        const { registerRemoteMcpRoutes } = await import("./registerRemoteMcpRoutes");

        const dispatch: ExternalActionDaemonDispatcher = vi.fn(async () => ({
            kind: "placement_error" as const,
            code: "target_unavailable" as const,
        }));
        const app = createMinimalAuthedApp(dispatch);
        registerRemoteMcpRoutes(app, { dispatch });
        await app.ready();
        // Exclude Fastify route-registration schema compilation; measure only request handling.
        schemaSpy.mockClear();

        try {
            const res = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: { "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
                payload: {
                    jsonrpc: "2.0",
                    id: 1,
                    method: "tools/call",
                    params: {
                        name: "nonexistent_tool_for_cost_check",
                        arguments: {},
                    },
                },
            });
            expect(res.statusCode).toBe(200);
            expect(res.json()).toMatchObject({
                jsonrpc: "2.0",
                id: 1,
                error: { code: -32602 },
            });
            // Cold tools/call lookup must NOT pay full-catalog JSON-schema compilation.
            expect(schemaSpy).toHaveBeenCalledTimes(0);

            // Calling tools/list afterward lazily builds the compacted schema catalog.
            const listRes = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: { "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
                payload: {
                    jsonrpc: "2.0",
                    id: 2,
                    method: "tools/list",
                },
            });
            expect(listRes.statusCode).toBe(200);
            expect(schemaSpy.mock.calls.length).toBeGreaterThan(500);
        } finally {
            schemaSpy.mockRestore();
            await app.close();
        }
    }, 60_000);

    it("compacts tools/list via reused:'ref', honors surfaceBindings.mcp.inputSchema, and serves warm calls from pre-serialized JSON", async () => {
        vi.resetModules();
        const { registerRemoteMcpRoutes } = await import("./registerRemoteMcpRoutes");

        const app = createMinimalAuthedApp();
        registerRemoteMcpRoutes(app);
        await app.ready();

        try {
            const coldRes = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: { "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
                payload: {
                    jsonrpc: "2.0",
                    id: "req-cold",
                    method: "tools/list",
                },
            });
            expect(coldRes.statusCode).toBe(200);
            const coldBytes = Buffer.byteLength(coldRes.body, "utf8");
            // Before reused:'ref', tools/list was ~15.2 MB (two schemas alone > 7.2 MB).
            expect(coldBytes).toBeLessThan(7_000_000);

            const coldJson = coldRes.json() as {
                jsonrpc: string;
                id: string;
                result: { tools: Array<{ name: string; inputSchema: Record<string, unknown> }> };
            };
            expect(coldJson.id).toBe("req-cold");
            expect(coldJson.result.tools.length).toBeGreaterThan(500);

            // Previously 4.27 MB and 2.98 MB due to inline schema explosion.
            const connectedCfg = coldJson.result.tools.find(
                (t) => t.name === "connected_services_configuration_replace",
            );
            const secretsPromote = coldJson.result.tools.find(
                (t) => t.name === "secrets_shared_promote",
            );
            expect(connectedCfg).toBeDefined();
            expect(secretsPromote).toBeDefined();
            expect(Buffer.byteLength(JSON.stringify(connectedCfg), "utf8")).toBeLessThan(200_000);
            expect(Buffer.byteLength(JSON.stringify(secretsPromote), "utf8")).toBeLessThan(200_000);

            // Honors spec.surfaceBindings.mcp.inputSchema (session_message_send omits internal observeSessionCommit).
            const sendMsg = coldJson.result.tools.find((t) => t.name === "session_message_send");
            expect(sendMsg).toBeDefined();
            const sendMsgProps = (sendMsg!.inputSchema.properties ?? {}) as Record<string, unknown>;
            expect(sendMsgProps).not.toHaveProperty("observeSessionCommit");

            // Warm call must not re-stringify tool objects (pre-serialized wire JSON).
            const stringifySpy = vi.spyOn(JSON, "stringify");
            try {
                const warmRes = await app.inject({
                    method: "POST",
                    url: "/mcp",
                    headers: { "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
                    payload: {
                        jsonrpc: "2.0",
                        id: 42,
                        method: "tools/list",
                    },
                });
                expect(warmRes.statusCode).toBe(200);
                expect(warmRes.headers["content-type"]).toContain("application/json");
                const warmJson = warmRes.json() as { id: number; result: { tools: unknown[] } };
                expect(warmJson.id).toBe(42);
                expect(warmJson.result.tools.length).toBe(coldJson.result.tools.length);
                // JSON.stringify should never be invoked on the large tools array or full result object.
                const stringifiedLargePayload = stringifySpy.mock.calls.some(([arg]) => {
                    if (Array.isArray(arg) && arg.length > 50) return true;
                    if (arg && typeof arg === "object" && "result" in arg) return true;
                    return false;
                });
                expect(stringifiedLargePayload).toBe(false);
            } finally {
                stringifySpy.mockRestore();
            }
        } finally {
            await app.close();
        }
    }, 60_000);

    it("yields to the event loop during cold tools/list materialization and coalesces concurrent cold callers", async () => {
        vi.resetModules();
        const freshJsonSchemaMod = await import("@happier-dev/protocol/actions/actionInputJsonSchema");
        const freshActionSpecsMod = await import("@happier-dev/protocol/actions/actionSpecs");
        freshActionSpecsMod.listActionSpecs();
        freshActionSpecsMod.listActionSpecMcpToolBindings();
        const schemaSpy = vi.spyOn(freshJsonSchemaMod, "zodSchemaToJsonSchemaObject");
        const { registerRemoteMcpRoutes } = await import("./registerRemoteMcpRoutes");

        const app = createMinimalAuthedApp();
        registerRemoteMcpRoutes(app);
        await app.ready();
        schemaSpy.mockClear();

        try {
            let coldSettled = false;
            let eventLoopTurnsDuringColdBuild = 0;
            const probe = () => {
                if (coldSettled) return;
                eventLoopTurnsDuringColdBuild += 1;
                setImmediate(probe);
            };
            const first = app.inject({
                method: "POST",
                url: "/mcp",
                headers: { "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
                payload: { jsonrpc: "2.0", id: "cold-1", method: "tools/list" },
            });
            const second = app.inject({
                method: "POST",
                url: "/mcp",
                headers: { "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
                payload: { jsonrpc: "2.0", id: "cold-2", method: "tools/list" },
            });
            setImmediate(probe);
            const [res1, res2] = await Promise.all([first, second]);
            coldSettled = true;

            expect(res1.statusCode).toBe(200);
            expect(res2.statusCode).toBe(200);
            const tools1 = (res1.json() as { result: { tools: unknown[] } }).result.tools;
            const tools2 = (res2.json() as { result: { tools: unknown[] } }).result.tools;
            expect(tools1.length).toBeGreaterThan(500);
            expect(tools2.length).toBe(tools1.length);
            // Cold materialization must yield cooperatively across chunks instead of starving the event loop.
            expect(eventLoopTurnsDuringColdBuild).toBeGreaterThanOrEqual(5);
            // Concurrent cold callers must coalesce onto one single-flight build, never compiling schemas twice.
            expect(schemaSpy.mock.calls.length).toBeLessThanOrEqual(tools1.length);
        } finally {
            schemaSpy.mockRestore();
            await app.close();
        }
    }, 60_000);
});
