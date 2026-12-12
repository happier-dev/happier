import type { InjectOptions, LightMyRequestResponse } from "fastify";

import {
    MCP_PROTOCOL_VERSION_2025_11_25,
    MCP_PROTOCOL_VERSION_2026_07_28,
    MCP_PROTOCOL_VERSION_META_KEY,
} from "@happier-dev/protocol/mcp/protocol2026V1";

type RpcMessage = Readonly<{
    jsonrpc: "2.0";
    id?: string | number;
    method: string;
    params?: Record<string, unknown>;
}>;

export function remoteMcpTestRequest(
    options: Omit<InjectOptions, "payload"> & { payload: RpcMessage },
): InjectOptions {
    const { headers, payload, ...http } = options;
    const version = headers?.["mcp-protocol-version"] ?? MCP_PROTOCOL_VERSION_2026_07_28;
    const requestHeaders = {
        accept: "application/json, text/event-stream",
        ...headers,
        "mcp-protocol-version": version,
    };
    if (version === MCP_PROTOCOL_VERSION_2025_11_25) {
        return { ...http, headers: requestHeaders, payload };
    }
    const meta = payload.params?._meta;
    const name = payload.params?.name;
    return {
        ...http,
        headers: {
            ...requestHeaders,
            "mcp-method": payload.method,
            ...(payload.method === "tools/call" && typeof name === "string" ? { "mcp-name": name } : {}),
        },
        payload: {
            ...payload,
            params: {
                ...payload.params,
                _meta: {
                    [MCP_PROTOCOL_VERSION_META_KEY]: version,
                    "io.modelcontextprotocol/clientInfo": { name: "happier-test-client", version: "1.0.0" },
                    "io.modelcontextprotocol/clientCapabilities": {},
                    ...(typeof meta === "object" && meta !== null ? meta : {}),
                },
            },
        },
    };
}

export function readRemoteMcpTestResponse(response: LightMyRequestResponse): unknown {
    if (!String(response.headers["content-type"]).startsWith("text/event-stream")) {
        return response.json();
    }
    const data = response.body.split(/\r?\n/u).find((line) => line.startsWith("data: "));
    if (data === undefined) throw new Error("Missing MCP response in SSE stream");
    return JSON.parse(data.slice("data: ".length));
}
