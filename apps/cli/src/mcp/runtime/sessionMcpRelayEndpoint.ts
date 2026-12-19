import type { IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';
import type { Readable, Writable } from 'node:stream';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { MCP_SUBSCRIPTION_ID_META_KEY } from '@happier-dev/protocol/mcp/protocol2026V1';

import { bindToHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { logger } from '@/ui/logger';
import { createMcpWatchSession, type McpWatchSession } from '@/mcp/resources/watchSubscriptions';
import type { ForwardingMcpUpstreamKind } from '@/mcp/bridges/forwardingMcpServer';
import type { OutboundMcpListen } from '@/mcp/bridges/outboundMcpTransport';
import { attachDualMcpProtocolBoundary } from '@/mcp/sdk/protocolBoundary';

/**
 * Agent relays (`happier-session-holder mcp-relay`, the stdio MCP server every Agent launches)
 * reach the Session MCP endpoint (the Session's Unix socket, or the Windows 127.0.0.1 port) with
 * one HTTP upgrade (`Upgrade: happier-mcp-relay`, the endpoint's bearer, optionally the Agent's
 * tool-name budget). After `101` the connection carries MCP stdio framing (newline-delimited
 * JSON-RPC) and is one MCP session served here in the host: no per-Session bridge process.
 *
 * A relay is admitted by the host's one connection admission: on Unix, a kernel-proven peer in this
 * Session's Agent tree (the Agent-visible context carries no bearer); otherwise the bearer.
 */
export const SESSION_MCP_RELAY_UPGRADE = 'happier-mcp-relay';
const TOOL_NAME_MAX_LENGTH_HEADER = 'x-happier-tool-name-max-length';

function readToolNameMaxLength(request: IncomingMessage): number | undefined | null {
    const raw = request.headers[TOOL_NAME_MAX_LENGTH_HEADER];
    if (raw === undefined) return undefined;
    const value = typeof raw === 'string' && /^\d{1,6}$/u.test(raw) ? Number(raw) : NaN;
    return Number.isSafeInteger(value) && value > 0 ? value : null;
}

export type SessionMcpRelayHost = Readonly<{
    /** The endpoint's connection admission (bearer, or on Unix the Agent-tree peer proof). */
    admit: (socket: Socket, authorization: string | undefined) => Promise<boolean>;
    /** One fresh request server for the current admitted catalog (the same owner HTTP requests use). */
    createRequestServer: (input: Readonly<{ kind: ForwardingMcpUpstreamKind; watchSession: McpWatchSession }>) => Promise<McpServer>;
    forwardResources?: boolean | 'read';
    lifetimeSignal: AbortSignal;
    sessionId?: string;
}>;

/** A relay upgrade no Session admits: a bare 401, never an MCP byte. */
export function refuseSessionMcpRelayUpgrade(socket: Socket): void {
    logger.debug('[happierMCP] Session MCP relay refused');
    socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    socket.destroySoon();
}

/** Admit one relay upgrade and serve its connection as an MCP session in this process. */
export async function serveSessionMcpRelayUpgrade(
    request: IncomingMessage,
    socket: Socket,
    head: Buffer,
    host: SessionMcpRelayHost,
): Promise<void> {
    socket.on('error', () => undefined);
    const toolNameMaxLength = readToolNameMaxLength(request);
    if (String(request.headers.upgrade ?? '').toLowerCase() !== SESSION_MCP_RELAY_UPGRADE || toolNameMaxLength === null
        || host.lifetimeSignal.aborted || !(await host.admit(socket, request.headers.authorization))) {
        refuseSessionMcpRelayUpgrade(socket);
        return;
    }
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: ${SESSION_MCP_RELAY_UPGRADE}\r\nConnection: Upgrade\r\n\r\n`);
    if (head.byteLength > 0) socket.unshift(head);
    await serveSessionMcpRelayConnection({ input: socket, output: socket, close: () => socket.destroy(),
        isClosed: () => socket.destroyed, onClose: listener => socket.once('close', listener) },
        toolNameMaxLength === undefined ? {} : { toolNameMaxLength }, host);
    socket.resume();
}

/** One relay connection after its upgrade: the MCP stdio bytes both ways. */
export type SessionMcpRelayConnection = Readonly<{
    input: Readable;
    output: Writable;
    close(): void;
    isClosed(): boolean;
    onClose(listener: () => void): void;
}>;

/**
 * Serves one admitted relay connection as an MCP session in this process: a relay upgrade on this
 * endpoint, or a relay an Agent in a target started, which its holder admitted from its own Agent
 * tree and carries on the Session's holder channel (`registerSessionMcpRelayAcceptor`).
 */
export async function serveSessionMcpRelayConnection(
    connection: SessionMcpRelayConnection,
    options: Readonly<{ toolNameMaxLength?: number }>,
    host: Omit<SessionMcpRelayHost, 'admit'>,
): Promise<void> {
    const { toolNameMaxLength } = options;
    if (host.lifetimeSignal.aborted) { connection.close(); return; }
    const sessionId = host.sessionId;
    const acceptedAt = sessionId === undefined ? undefined : performance.now();
    const [{ Client }, { InMemoryTransport }, { StdioServerTransport }, { createForwardingMcpServer },
        { createLazyMcpJsonSchemaValidator }, { InitializeResultSchema, isJSONRPCResultResponse }] = await Promise.all([
        import('@modelcontextprotocol/sdk/client/index.js'),
        import('@modelcontextprotocol/sdk/inMemory.js'),
        import('@modelcontextprotocol/sdk/server/stdio.js'),
        import('@/mcp/bridges/forwardingMcpServer'),
        import('@/mcp/sdk/lazyJsonSchemaValidator'),
        import('@modelcontextprotocol/sdk/types.js'),
    ]);
    // Either lifetime can end while the SDK modules load, before handlers are attached.
    if (connection.isClosed()) return;
    if (host.lifetimeSignal.aborted) { connection.close(); return; }
    const watchSession = createMcpWatchSession();
    // Relay bytes arrive on the connection's socket, whose callbacks run outside the hosted Session
    // scope after an HTTP upgrade (Node does not carry async context into post-upgrade socket data).
    // Each request runs in the scope that admitted this connection, so its Session reads (authority
    // path, environment) are this Session's, never the host process's.
    const upstream = bindToHostedSessionScope(async <T>(operation: (client: Client) => Promise<T>,
        kind: ForwardingMcpUpstreamKind): Promise<T> => {
        const mcp = await host.createRequestServer({ kind, watchSession });
        const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
        const client = new Client(
            { name: 'happier-session-relay', version: '1' },
            { jsonSchemaValidator: createLazyMcpJsonSchemaValidator() },
        );
        try {
            await mcp.connect(serverSide);
            await client.connect(clientSide);
            return await operation(client);
        } finally {
            await client.close().catch(() => undefined);
            await Promise.resolve(mcp.close()).catch(() => undefined);
        }
    });
    const listen: OutboundMcpListen = bindToHostedSessionScope(async (params, listenOptions) => {
        const [{ createOutboundMcpStdioTransport }, mcp] = await Promise.all([
            import('@/mcp/bridges/outboundMcpTransport'),
            host.createRequestServer({ kind: 'read', watchSession }),
        ]);
        const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
        const transport = createOutboundMcpStdioTransport(clientSide, {
            clientInfo: { name: 'happier-session-relay', version: '1' },
            capabilities: {},
            signal: listenOptions.signal,
        });
        attachDualMcpProtocolBoundary(mcp);
        try {
            await mcp.connect(serverSide);
            await transport.start();
            return await transport.listen(params, listenOptions);
        } finally {
            await transport.close().catch(() => undefined);
            await Promise.resolve(mcp.close()).catch(() => undefined);
        }
    });
    const server = createForwardingMcpServer({
        upstream,
        listen,
        ...(toolNameMaxLength === undefined ? {} : { toolNameMaxLength }),
        forwardResources: host.forwardResources ?? true,
    });
    watchSession.attachNotificationStream(async (uri, watchOptions) => {
        if (host.lifetimeSignal.aborted || connection.isClosed()) return;
        const subscriptionId = watchOptions?.subscriptionId;
        if (subscriptionId === undefined) {
            await server.server.sendResourceUpdated({ uri });
            return;
        }
        await server.server.notification({ method: 'notifications/resources/updated',
            params: { uri, _meta: { [MCP_SUBSCRIPTION_ID_META_KEY]: subscriptionId } } }, { relatedRequestId: subscriptionId });
    });
    watchSession.attachListChangedStream?.(async (method, watchOptions) => {
        if (host.lifetimeSignal.aborted || connection.isClosed()) return;
        const subscriptionId = watchOptions?.subscriptionId;
        if (subscriptionId === undefined) return;
        await server.server.notification({ method,
            params: { _meta: { [MCP_SUBSCRIPTION_ID_META_KEY]: subscriptionId } } }, { relatedRequestId: subscriptionId });
    });
    let closed = false;
    const close = () => {
        if (closed) return;
        closed = true;
        host.lifetimeSignal.removeEventListener('abort', close);
        connection.close();
        void server.close().catch(() => undefined);
        void watchSession.close().catch(() => undefined);
    };
    connection.onClose(close);
    host.lifetimeSignal.addEventListener('abort', close, { once: true });
    const transport = new StdioServerTransport(connection.input, connection.output);
    if (acceptedAt !== undefined) {
        const send = transport.send.bind(transport);
        let initializeReplyLogged = false;
        transport.send = async message => {
            await send(message);
            if (!initializeReplyLogged && isJSONRPCResultResponse(message) && InitializeResultSchema.safeParse(message.result).success) {
                initializeReplyLogged = true;
                logger.infoFile('[happierMCP] Startup phase', {
                    phase: 'relay_initialize_reply',
                    sessionId,
                    durationMs: Math.round(performance.now() - acceptedAt),
                });
            }
        };
    }
    await server.connect(transport);
}
