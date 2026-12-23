import { StreamableHTTPClientTransport, ReadBuffer, serializeMessage } from "@modelcontextprotocol/client";
import type { Transport, JSONRPCMessage } from "@modelcontextprotocol/client";
import { Agent, fetch as fetchWithDispatcher } from 'undici';
import { createSessionHolderSocketPath, requireSessionHolderExecutablePath, spawnSessionHolderChild,
    type SessionHolderChild, type SessionHolderRole, type SessionHolderTarget } from '@/subprocess/supervision/sessionHolder';

import { redactTranscriptSecrets } from '@/api/session/client/transport/transcriptSecretRedaction';
import { SESSION_MCP_BEARER_ENV, type SessionMcpLocalContext } from './sessionMcpLocalContext';

type AgentTransportDiagnostics = Readonly<{ started: boolean; closed: boolean; exitCode: number | null;
    signalCode: string | null; lastRequestMethod?: string; stderr: string }>;

type BearerGatedSessionMcpServer = Readonly<{ url: string; localContext?: SessionMcpLocalContext }>;

/** The Authorization header the Happier-launched bridge presents (read from the server's private context). */
export function sessionMcpAuthorizationHeaders(server: BearerGatedSessionMcpServer): Readonly<{ authorization: string }> {
    if (!server.localContext) throw new Error('Session MCP server has no live bearer context');
    return { authorization: `Bearer ${server.localContext.bearerToken}` };
}

/** `fetch` that reaches the Session MCP server over its actual transport (Unix socket or loopback). */
export function sessionMcpTestFetch(server: BearerGatedSessionMcpServer): typeof fetch {
    const context = server.localContext;
    if (!context || !('socketPath' in context)) return fetch;
    const dispatcher = new Agent({ connect: { socketPath: context.socketPath } });
    return (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const { body, headers, ...options } = init ?? {};
        const response = await fetchWithDispatcher(String(input instanceof Request ? input.url : input), {
            ...options, body: body as string | undefined, headers: Array.from(new Headers(headers).entries()), dispatcher,
        });
        return new Response(response.body as ReadableStream | null, {
            status: response.status, statusText: response.statusText, headers: Array.from(response.headers.entries()),
        });
    }) as typeof fetch;
}

/** A real SDK client transport for a Session MCP server, authenticated like the Happier-launched bridge. */
export function sessionMcpTestTransport(server: BearerGatedSessionMcpServer, headers?: Readonly<Record<string, string>>): StreamableHTTPClientTransport {
    return new StreamableHTTPClientTransport(new URL(server.url), {
        requestInit: { headers: { ...headers, ...sessionMcpAuthorizationHeaders(server) } },
        fetch: sessionMcpTestFetch(server),
    });
}

/** Observe only JSON-RPC settlement metadata at the real transport boundary. */
export function observeSessionMcpTestTransport(transport: Transport) {
    const pending = new Map<string | number, string>();
    let lastResponse: Readonly<{ id: string | number; method?: string; kind: 'result' | 'error' }> | undefined;
    let lastNotificationMethod: string | undefined;
    const start = transport.start.bind(transport);
    const send = transport.send.bind(transport);
    transport.start = async () => {
        // Client.connect installs its callbacks before starting the transport.
        const onmessage = transport.onmessage;
        transport.onmessage = (message, extra) => {
            if ('id' in message && (typeof message.id === 'string' || typeof message.id === 'number')
                && !('method' in message)) {
                lastResponse = { id: message.id, method: pending.get(message.id), kind: 'error' in message ? 'error' : 'result' };
                pending.delete(message.id);
            } else if ('method' in message && !('id' in message)) lastNotificationMethod = message.method;
            onmessage?.(message, extra);
        };
        await start();
    };
    transport.send = async (message, options) => {
        if ('id' in message && 'method' in message) pending.set(message.id, message.method);
        await send(message, options);
    };
    return () => ({ pendingRequests: [...pending].map(([id, method]) => ({ id, method })), lastResponse, lastNotificationMethod });
}

/**
 * Launch a Session MCP launch config (`mcpServers.happier`) the way an Agent's tree does: under
 * a Session holder in the current Session, so the endpoint's Agent-tree peer check admits it.
 * Returns an SDK client transport over the launched relay's stdio. With `held`, the relay is the
 * Agent of a holder in that target (its environment comes from the target's launch preparation).
 */
export function sessionMcpAgentTransport(config: Readonly<{ command: string; args?: readonly string[]; env?: Readonly<Record<string, string>> }>,
    held?: Readonly<{ target: SessionHolderTarget; socketPath: string; role: SessionHolderRole }>): Transport & {
    readonly child: SessionHolderChild;
    readDiagnostics(): AgentTransportDiagnostics;
} {
    const child = spawnSessionHolderChild({ executablePath: held?.target.holderPath ?? requireSessionHolderExecutablePath(),
        socketPath: held?.socketPath ?? createSessionHolderSocketPath(), ...(held ? { target: held.target, role: held.role } : {}),
        command: config.command, args: [...(config.args ?? [])], env: { ...process.env, ...config.env } });
    const readBuffer = new ReadBuffer();
    let exited = false;
    let started = false;
    let startupError: Error | undefined;
    // The holder starts at construction; SDK connect may happen after its spawn event.
    // Retain the original refusal and consume the holder's sticky readiness owner.
    child.once('error', error => { startupError = error; });
    let lastRequestMethod: string | undefined;
    let stderr = '';
    const bearer = config.env?.[SESSION_MCP_BEARER_ENV];
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.once('close', () => { exited = true; });
    // The relay may exit (refused, no context) while a request is in flight: that is a close, not a crash.
    child.stdin.on('error', () => undefined);
    const transport: Transport & { child: SessionHolderChild; readDiagnostics(): AgentTransportDiagnostics } = {
        child,
        readDiagnostics: () => ({ started, closed: exited, exitCode: child.exitCode, signalCode: child.signalCode,
            lastRequestMethod, stderr: redactTranscriptSecrets(bearer ? stderr.replaceAll(bearer, '[redacted]') : stderr) }),
        async start() {
            await child.attached;
            if (startupError) throw startupError;
            started = true;
            child.stdout.on('data', (chunk: Buffer) => {
                readBuffer.append(chunk);
                for (let message = readBuffer.readMessage(); message; message = readBuffer.readMessage()) transport.onmessage?.(message);
            });
            child.once('exit', () => { exited = true; transport.onclose?.(); });
        },
        async send(message: JSONRPCMessage) {
            if (exited) throw new Error('Session MCP relay exited');
            if ('method' in message && 'id' in message) lastRequestMethod = message.method;
            await new Promise<void>((resolve, reject) => child.stdin.write(serializeMessage(message), error => error ? reject(error) : resolve()));
        },
        async close() {
            child.kill('SIGTERM');
        },
    };
    return transport;
}
