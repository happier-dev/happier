import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";
import { describe, expect, it, vi } from "vitest";

import { MCP_PROTOCOL_VERSION_2026_07_28 } from "@happier-dev/protocol/mcp/protocol2026V1";

import type { Fastify as AppFastify } from "@/app/api/types";
import { registerRemoteMcpRoutes } from "./registerRemoteMcpRoutes";

function createMinimalAuthedApp(): AppFastify {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    typed.decorate("authenticate", async (request: any) => {
        request.userId = "acct_utf8_cost_contract";
        request.authTokenKind = "account";
        request.authAuthority = "present_user";
    });
    return typed;
}

describe("registerRemoteMcpRoutes W47-A UTF-8 Buffer cost & byte-exact parity contracts", () => {
    it("serves warm tools/list as a pre-encoded UTF-8 Buffer with byte-exact JSON-RPC parity and zero large string re-encoding", async () => {

        const app = createMinimalAuthedApp();
        const observedPayloads: unknown[] = [];
        app.addHook("onSend", async (_request, _reply, payload) => {
            observedPayloads.push(payload);
            return payload;
        });
        registerRemoteMcpRoutes(app);
        await app.ready();

        try {
            // Cold request populates the cached catalog and pre-encoded UTF-8 buffer once.
            const coldRes = await app.inject({
                method: "POST",
                url: "/mcp",
                headers: { "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
                payload: { jsonrpc: "2.0", id: "cold-warmup", method: "tools/list" },
            });
            expect(coldRes.statusCode).toBe(200);
            expect(coldRes.headers["content-type"]).toBe("application/json; charset=utf-8");
            expect(coldRes.headers["cache-control"]).toBe("no-store");
            expect(coldRes.headers["mcp-protocol-version"]).toBe(MCP_PROTOCOL_VERSION_2026_07_28);
            const baselineTools = (coldRes.json() as { result: { tools: unknown[] } }).result.tools;
            expect(baselineTools.length).toBeGreaterThan(500);

            // Warm requests across all JSON-RPC id shapes must send raw Buffer bytes with zero large UTF-8 string encoding.
            const testCases = ([
                42,
                "req-warm-ascii",
                "req-\"quoted\"-\\-🚀-日本語",
                null,
            ] as Array<string | number | null>).map((id) => ({
                id,
                expectedUtf8: Buffer.from(
                    JSON.stringify({
                        jsonrpc: "2.0",
                        id,
                        result: { tools: baselineTools },
                    }),
                    "utf8",
                ),
            }));
            observedPayloads.length = 0;
            const bufferFromSpy = vi.spyOn(Buffer, "from");
            try {
                for (const { id, expectedUtf8 } of testCases) {
                    const res = await app.inject({
                        method: "POST",
                        url: "/mcp",
                        headers: { "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
                        payload: { jsonrpc: "2.0", id, method: "tools/list" },
                    });
                    expect(res.statusCode).toBe(200);
                    expect(res.headers["content-type"]).toBe("application/json; charset=utf-8");
                    expect(res.headers["cache-control"]).toBe("no-store");
                    expect(res.headers["mcp-protocol-version"]).toBe(MCP_PROTOCOL_VERSION_2026_07_28);
                    expect(Buffer.compare(res.rawPayload, expectedUtf8)).toBe(0);
                }

                expect(observedPayloads).toHaveLength(testCases.length);
                for (const payload of observedPayloads) {
                    expect(Buffer.isBuffer(payload)).toBe(true);
                }

                // Warm path must only UTF-8 encode the tiny JSON-RPC prefix, never the multi-MB tools payload.
                const largeStringEncodes = bufferFromSpy.mock.calls.filter(
                    ([input]) => typeof input === "string" && input.length > 10_000,
                );
                expect(largeStringEncodes).toHaveLength(0);
            } finally {
                bufferFromSpy.mockRestore();
            }
        } finally {
            await app.close();
        }
    }, 120_000);
});
