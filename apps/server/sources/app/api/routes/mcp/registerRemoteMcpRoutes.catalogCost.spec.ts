import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import Fastify from "fastify";
import { ZodTypeProvider } from "fastify-type-provider-zod";
import { describe, expect, it, vi } from "vitest";
import { remoteMcpTestRequest } from "./remoteMcpTestWire";

// Transform the route graph before entering timed cases. Each probe reloads it to reset the catalog.
import "./registerRemoteMcpRoutes";

import { MCP_PROTOCOL_VERSION_2026_07_28 } from "@happier-dev/protocol/mcp/protocol2026V1";

import { getActionSpec, listActionSpecMcpToolBindings, listDefaultDirectMcpToolActionIds } from "@happier-dev/protocol/actions/actionSpecs";
import { ACTION_EXECUTE_TOOL_NAME } from "@happier-dev/protocol/actions/actionInvokeInput";

import type { Fastify as AppFastify } from "@/app/api/types";
import type { ExternalActionDaemonDispatcher } from "@/app/api/socket/externalActionDispatcher";


// List discovery reads Account settings. Stub only the database boundary for this wire fixture.
vi.mock("@/storage/db", async (importOriginal) => ({
    ...await importOriginal<typeof import("@/storage/db")>(),
    db: { $queryRaw: async () => [{ encryptionMode: "plain", settings: null, encryptedSettings: null }] },
}));

function expectedDefaultToolNames() {
    const namesById = new Map(listActionSpecMcpToolBindings().map(([name, id]) => [id, name]));
    const directNames = listDefaultDirectMcpToolActionIds("mcp")
        .filter(id => getActionSpec(id).surfaces.mcp)
        .map(id => namesById.get(id));
    return [ACTION_EXECUTE_TOOL_NAME, "session_request_show", ...directNames].sort();
}

function createMinimalAuthedApp(dispatch?: ExternalActionDaemonDispatcher): AppFastify {
    const app = Fastify({ logger: false });
    enableSchemaValidation(app);
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    typed.decorate("authenticate", async (request: any) => {
        request.userId = "acct_cost_contract";
        request.authTokenKind = "account";
        request.authAuthority = "present_user";
    });
    return typed;
}

async function createColdCatalogProbe(dispatch?: ExternalActionDaemonDispatcher) {
    vi.resetModules();
    const jsonSchemaModule = await import("@happier-dev/protocol/actions/actionInputJsonSchema");
    const schemaSpy = vi.spyOn(jsonSchemaModule, "zodSchemaToJsonSchemaObject");
    const { registerRemoteMcpRoutes } = await import("./registerRemoteMcpRoutes");
    const app = createMinimalAuthedApp();
    registerRemoteMcpRoutes(app, dispatch ? { dispatch } : undefined);
    await app.ready();
    schemaSpy.mockClear();
    return { app, schemaSpy };
}

function requestToolsList(app: AppFastify, params: Record<string, unknown>) {
    return app.inject(remoteMcpTestRequest({
        method: "POST",
        url: "/mcp",
        payload: { jsonrpc: "2.0", id: "catalog", method: "tools/list", params },
    }));
}

type ListedToolsResponse = {
    jsonrpc: string;
    id: string;
    result: {
        tools: Array<{ name: string; inputSchema: { properties?: Record<string, unknown> } }>;
        nextCursor?: string;
    };
};

describe("registerRemoteMcpRoutes catalog cost contracts", () => {
    it("resolves tools/call without eagerly compiling JSON schemas for the full tools/list catalog", async () => {
        const dispatch: ExternalActionDaemonDispatcher = vi.fn(async () => ({
            kind: "placement_error" as const,
            code: "target_unavailable" as const,
        }));
        const { app, schemaSpy } = await createColdCatalogProbe(dispatch);

        try {
            const res = await app.inject(remoteMcpTestRequest({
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
            }));
            expect(res.statusCode).toBe(200);
            expect(res.json()).toMatchObject({
                jsonrpc: "2.0",
                id: 1,
                error: { code: -32602 },
            });
            // Cold tools/call lookup must NOT pay full-catalog JSON-schema compilation.
            expect(schemaSpy).toHaveBeenCalledTimes(0);

            // Calling tools/list afterward lazily builds the compacted schema catalog.
            const listRes = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: { "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
                payload: {
                    jsonrpc: "2.0",
                    id: 2,
                    method: "tools/list",
                },
            }));
            expect(listRes.statusCode).toBe(200);
            const tools = listRes.json<ListedToolsResponse>().result.tools;
            expect(tools.map(tool => tool.name).sort()).toEqual(expectedDefaultToolNames());
            expect(schemaSpy.mock.calls.length).toBeLessThanOrEqual(tools.length);
        } finally {
            schemaSpy.mockRestore();
            await app.close();
        }
    }, 60_000);

    it("serves a cold compact catalog without materializing any full JSON Schemas", async () => {
        const { app, schemaSpy } = await createColdCatalogProbe();
        try {
            const response = await requestToolsList(app, { compact: true });
            expect(response.statusCode).toBe(200);
            const payload = response.json<ListedToolsResponse>();
            expect(payload).toMatchObject({ jsonrpc: "2.0", id: "catalog" });
            expect(payload.result.tools.map(tool => tool.name).sort()).toEqual(expectedDefaultToolNames());
            expect(payload.result.nextCursor).toBeUndefined();
            for (const tool of payload.result.tools) {
                expect(tool.inputSchema).toEqual({ type: "object", properties: {} });
            }
            expect(schemaSpy).toHaveBeenCalledTimes(0);
        } finally {
            schemaSpy.mockRestore();
            await app.close();
        }
    }, 60_000);

    it("materializes only the selected page of full JSON Schemas on a cold filtered request", async () => {
        const { app, schemaSpy } = await createColdCatalogProbe();
        try {
            const response = await requestToolsList(app, { query: "session_message", limit: 1 });
            expect(response.statusCode).toBe(200);
            const payload = response.json<ListedToolsResponse>();
            expect(payload).toMatchObject({ jsonrpc: "2.0", id: "catalog", result: { nextCursor: expect.any(String) } });
            expect(payload.result.tools).toHaveLength(1);
            const [tool] = payload.result.tools;
            expect(tool).toMatchObject({
                name: "session_message_send",
                inputSchema: { type: "object", anyOf: expect.any(Array) },
            });
            expect(schemaSpy).toHaveBeenCalledTimes(payload.result.tools.length);
        } finally {
            schemaSpy.mockRestore();
            await app.close();
        }
    }, 60_000);

    it("keeps the default wire payload small and projects the public message inputs", async () => {
        vi.resetModules();
        const { registerRemoteMcpRoutes } = await import("./registerRemoteMcpRoutes");

        const app = createMinimalAuthedApp();
        registerRemoteMcpRoutes(app);
        await app.ready();

        try {
            const coldRes = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: { "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
                payload: {
                    jsonrpc: "2.0",
                    id: "req-cold",
                    method: "tools/list",
                },
            }));
            expect(coldRes.statusCode).toBe(200);
            const coldBytes = Buffer.byteLength(coldRes.body, "utf8");
            const coldJson = coldRes.json() as {
                jsonrpc: string;
                id: string;
                result: { tools: Array<{ name: string; inputSchema: Record<string, unknown> }> };
            };
            expect(coldJson.id).toBe("req-cold");
            expect(coldJson.result.tools.map(tool => tool.name).sort()).toEqual(expectedDefaultToolNames());
            // Measured at 105,390 bytes on a plain Account with the default direct set.
            expect(coldBytes).toBeLessThan(115_000);

            const send = coldJson.result.tools.find((tool) => tool.name === "session_message_send");
            expect(send?.inputSchema).toMatchObject({ type: "object" });
            const branches = send?.inputSchema.anyOf as Array<{ properties: Record<string, unknown> }>;
            expect(branches).toHaveLength(2);
            expect(branches.find(branch => "message" in branch.properties)?.properties).toHaveProperty("idempotencyKey");
            expect(branches).toContainEqual(expect.objectContaining({
                properties: expect.objectContaining({ kind: expect.objectContaining({ const: "sessionSubagentCommand" }) }),
            }));
            for (const { properties } of branches) {
                for (const field of ["source", "attachments", "toolAnswerDelivery", "observeSessionCommit", "homePictureUploadIds", "launch"]) {
                    expect(properties).not.toHaveProperty(field);
                }
            }
        } finally {
            await app.close();
        }
    }, 60_000);

    it("advertises the Machine selector for account tools that need Machine routing", async () => {
        const { app } = await createColdCatalogProbe();
        try {
            const readToolProperties = async (query: string) => {
                const res = await app.inject(remoteMcpTestRequest({
                    method: "POST",
                    url: "/mcp",
                    headers: { "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
                    payload: { jsonrpc: "2.0", id: query, method: "tools/list", params: { query } },
                }));
                expect(res.statusCode).toBe(200);
                const tool = res.json<ListedToolsResponse>().result.tools.find((entry) => entry.name === query);
                expect(tool?.inputSchema).toHaveProperty("properties");
                return tool?.inputSchema.properties;
            };
            const selector = (await readToolProperties("action_execute"))?.machineId;
            expect(selector).toBeDefined();
            expect(await readToolProperties("deployments_environments_get")).toHaveProperty("machineId", selector);
            expect(await readToolProperties("deployments_domains_list")).toHaveProperty("machineId", selector);
            expect(await readToolProperties("usage_prices_get")).not.toHaveProperty("machineId");
            expect(await readToolProperties("action_spec_search")).not.toHaveProperty("machineId");
        } finally {
            await app.close();
        }
    }, 60_000);

    it("yields to the event loop during cold tools/list materialization and coalesces concurrent cold callers", async () => {
        const { app, schemaSpy } = await createColdCatalogProbe();

        try {
            let coldSettled = false;
            let eventLoopTurnsDuringColdBuild = 0;
            const probe = () => {
                if (coldSettled) return;
                eventLoopTurnsDuringColdBuild += 1;
                setImmediate(probe);
            };
            const first = app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: { "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
                payload: { jsonrpc: "2.0", id: "cold-1", method: "tools/list", params: { query: "session" } },
            }));
            const second = app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: { "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
                payload: { jsonrpc: "2.0", id: "cold-2", method: "tools/list", params: { query: "session" } },
            }));
            setImmediate(probe);
            const [res1, res2] = await Promise.all([first, second]);
            coldSettled = true;

            expect(res1.statusCode).toBe(200);
            expect(res2.statusCode).toBe(200);
            const tools1 = (res1.json() as { result: { tools: unknown[] } }).result.tools;
            const tools2 = (res2.json() as { result: { tools: unknown[] } }).result.tools;
            expect(tools1.length).toBeGreaterThan(32);
            expect(tools2.length).toBe(tools1.length);
            // Cold materialization must yield cooperatively across chunks instead of starving the event loop.
            expect(eventLoopTurnsDuringColdBuild).toBeGreaterThanOrEqual(5);
            // Concurrent callers reuse completed projections, including across yields.
            expect(schemaSpy.mock.calls.length).toBeLessThanOrEqual(tools1.length);
        } finally {
            schemaSpy.mockRestore();
            await app.close();
        }
    }, 60_000);
});
