import { afterEach, describe, expect, it } from "vitest";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { brotliCompressSync, constants as zlibConstants } from "node:zlib";

import { connectRemoteMcpClient, createRemoteMcpOutputRedaction } from "./connectRemoteMcpClient";

describe("connectRemoteMcpClient Brotli wire negotiation & paginated tools/list (W60-P6)", () => {
    const servers: Array<ReturnType<typeof createServer>> = [];

    afterEach(async () => {
        for (const srv of servers.splice(0)) {
            await new Promise<void>((resolve) => srv.close(() => resolve()));
        }
    });

    it("advertises Accept-Encoding: br, gzip, deflate by default, transparently decodes Brotli tools/list pages, and does not treat accept-encoding as a redacted secret", async () => {
        const observedAcceptEncodings: string[] = [];
        const allTools = Array.from({ length: 120 }, (_, i) => ({
            name: `remote_tool_${String(i).padStart(3, "0")}`,
            description: `Description for remote tool ${i}`,
            inputSchema: { type: "object", properties: { value: { type: "string" } } },
        }));

        const server = createServer((req: IncomingMessage, res: ServerResponse) => {
            observedAcceptEncodings.push(String(req.headers["accept-encoding"] ?? ""));
            const chunks: Buffer[] = [];
            req.on("data", (chunk) => chunks.push(chunk));
            req.on("end", () => {
                const raw = Buffer.concat(chunks).toString("utf8");
                if (!raw) {
                    res.writeHead(202).end();
                    return;
                }
                const body = JSON.parse(raw);
                if (body.id === undefined) {
                    res.writeHead(202).end();
                    return;
                }
                let result: unknown;
                if (body.method === "initialize") {
                    result = {
                        protocolVersion: body.params.protocolVersion,
                        capabilities: { tools: {} },
                        serverInfo: { name: "happier-home-mcp", version: "0.3.0" },
                    };
                } else if (body.method === "tools/list") {
                    const offset = typeof body.params?.cursor === "string" && body.params.cursor.length > 0
                        ? Number(body.params.cursor)
                        : 0;
                    const page = allTools.slice(offset, offset + 50);
                    const nextCursor = offset + page.length < allTools.length ? String(offset + page.length) : undefined;
                    result = { tools: page, ...(nextCursor ? { nextCursor } : {}) };
                } else {
                    result = { content: [{ type: "text", text: "ok" }] };
                }
                const jsonBuf = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), "utf8");
                if (String(req.headers["accept-encoding"] ?? "").toLowerCase().includes("br")) {
                    const brBuf = brotliCompressSync(jsonBuf, {
                        params: {
                            [zlibConstants.BROTLI_PARAM_MODE]: zlibConstants.BROTLI_MODE_TEXT,
                            [zlibConstants.BROTLI_PARAM_QUALITY]: 4,
                        },
                    });
                    res.writeHead(200, {
                        "content-type": "application/json; charset=utf-8",
                        "content-encoding": "br",
                        "vary": "accept-encoding",
                    });
                    res.end(brBuf);
                } else {
                    res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
                    res.end(jsonBuf);
                }
            });
        });
        servers.push(server);
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const addr = server.address();
        if (!addr || typeof addr === "string") throw new Error("Expected TCP address");
        const url = `http://127.0.0.1:${addr.port}/mcp`;

        const redaction = createRemoteMcpOutputRedaction();
        const client = await connectRemoteMcpClient({
            transport: "http",
            url,
            headers: {},
            redactionValues: [],
        }, redaction);

        try {
            const collected: string[] = [];
            let cursor: string | undefined;
            do {
                const page = await client.listTools(cursor === undefined ? undefined : { cursor });
                collected.push(...page.tools.map((t) => t.name));
                cursor = page.nextCursor;
            } while (cursor !== undefined);

            expect(collected).toEqual(allTools.map((t) => t.name));
            expect(observedAcceptEncodings.length).toBeGreaterThanOrEqual(4);
            for (const header of observedAcceptEncodings) {
                expect(header.toLowerCase()).toContain("br");
                expect(header.toLowerCase()).toContain("gzip");
            }
            // Default accept-encoding must NOT pollute output redaction
            expect(redaction.redact("encoding br, gzip, deflate")).toBe("encoding br, gzip, deflate");
        } finally {
            await client.close();
        }
    });

    it("preserves explicit caller-configured Accept-Encoding header when provided", async () => {
        const observedAcceptEncodings: string[] = [];
        const server = createServer((req: IncomingMessage, res: ServerResponse) => {
            observedAcceptEncodings.push(String(req.headers["accept-encoding"] ?? ""));
            const chunks: Buffer[] = [];
            req.on("data", (chunk) => chunks.push(chunk));
            req.on("end", () => {
                const raw = Buffer.concat(chunks).toString("utf8");
                if (!raw) {
                    res.writeHead(202).end();
                    return;
                }
                const body = JSON.parse(raw);
                if (body.id === undefined) {
                    res.writeHead(202).end();
                    return;
                }
                const result = body.method === "initialize"
                    ? { protocolVersion: body.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "remote", version: "1" } }
                    : { tools: [] };
                res.writeHead(200, { "content-type": "application/json" });
                res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
            });
        });
        servers.push(server);
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
        const addr = server.address();
        if (!addr || typeof addr === "string") throw new Error("Expected TCP address");
        const url = `http://127.0.0.1:${addr.port}/mcp`;

        const redaction = createRemoteMcpOutputRedaction();
        const client = await connectRemoteMcpClient({
            transport: "http",
            url,
            headers: { "Accept-Encoding": "gzip" },
            redactionValues: [],
        }, redaction);

        try {
            await client.listTools();
            expect(observedAcceptEncodings.length).toBeGreaterThanOrEqual(2);
            for (const header of observedAcceptEncodings) {
                expect(header.toLowerCase()).toBe("gzip");
            }
        } finally {
            await client.close();
        }
    });
});
