import type { IncomingMessage, ServerResponse } from 'node:http';
import type { McpServer } from '@/mcp/sdk/server';
import { toNodeHandler } from '@/mcp/sdk/node';
import { createMcpHttpHandler } from '@/mcp/sdk/protocolBoundary';

/** Disposable native MCP request servers; connection admission belongs to the endpoint. */
export function createStatelessMcpRequestHandler(input: Readonly<{
    signal?: AbortSignal;
    createServer(signal: AbortSignal): McpServer;
}>) {
    const requestCleanups = new Set<() => Promise<void>>();
    return {
        async handleRequest(req: IncomingMessage, res: ServerResponse) {
            const controller = new AbortController();
            const signal = input.signal ? AbortSignal.any([input.signal, controller.signal]) : controller.signal;
            const handler = createMcpHttpHandler(() => { signal.throwIfAborted(); return input.createServer(signal); });
            const cleanup = async () => { controller.abort(); requestCleanups.delete(cleanup); await handler.close(); };
            requestCleanups.add(cleanup);
            res.once('close', () => { void cleanup().catch(() => undefined); });
            try { await toNodeHandler(handler)(req, res); }
            catch {
                if (!res.headersSent) res.writeHead(500).end();
                await cleanup();
            }
        },
        async dispose() { await Promise.all([...requestCleanups].map(cleanup => cleanup())); },
    };
}
