import Fastify from "fastify";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";
import { describe, expect, it, vi } from "vitest";
import { remoteMcpTestRequest } from "./remoteMcpTestWire";

import { MCP_PROTOCOL_VERSION_2026_07_28 } from "@happier-dev/protocol/mcp/protocol2026V1";

import type { Fastify as AppFastify } from "@/app/api/types";

function createMinimalAuthedApp(): AppFastify {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    typed.decorate("authenticate", async (request: any) => {
        request.userId = "acct_gzip_cost_contract";
        request.authTokenKind = "account";
        request.authAuthority = "present_user";
    });
    return typed;
}

describe("registerRemoteMcpRoutes cold tool lookup", () => {
    it("resolves cold tools/call in O(1) without calling PublicActionIdSchema.safeParse across all bindings", async () => {
        vi.resetModules();
        const actionSpecsMod = await import("@happier-dev/protocol/actions/actionSpecs");
        const publicIdSpy = vi.spyOn(actionSpecsMod.PublicActionIdSchema, "safeParse");
        const { registerRemoteMcpRoutes: registerFresh } = await import("./registerRemoteMcpRoutes");
        const app = createMinimalAuthedApp();
        registerFresh(app);
        await app.ready();
        publicIdSpy.mockClear();

        try {
            const res = await app.inject(remoteMcpTestRequest({
                method: "POST",
                url: "/mcp",
                headers: { "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
                payload: {
                    jsonrpc: "2.0",
                    id: 1,
                    method: "tools/call",
                    params: { name: "nonexistent_tool_w50c", arguments: {} },
                },
            }));
            expect(res.statusCode).toBe(200);
            expect(res.json()).toMatchObject({ jsonrpc: "2.0", id: 1, error: { code: -32602 } });
            // Cold tools/call must NOT iterate & safeParse all 1,300+ bindings!
            expect(publicIdSpy).toHaveBeenCalledTimes(0);
        } finally {
            publicIdSpy.mockRestore();
            await app.close();
        }
    }, 60_000);
});
