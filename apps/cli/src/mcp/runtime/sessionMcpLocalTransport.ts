import { createLocalMcpBearer } from './localMcpBearer';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { createServer as createNetServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { logger } from '@/ui/logger';
import { createOwnerOnlyLocalEndpoint, type OwnerOnlyLocalEndpoint } from '@/utils/ipc/ownerOnlyLocalEndpoint';
import { createSessionNativeDirectory, grantExactUidPathAccess } from '@/utils/fs/unixPathAccess';
import { registerTranscriptSecret } from '@/api/session/client/transport/transcriptSecretRedaction';
import { agentVisibleSessionMcpContext, SessionMcpUnavailableError, SESSION_MCP_CONTEXT_FILE_ENV, supportsSessionMcpLocalTransport,
    type SessionMcpLocalContext } from './sessionMcpLocalContext';
export { SessionMcpLocalContextSchema, SessionMcpUnavailableError, SESSION_MCP_CONTEXT_FILE_ENV, supportsSessionMcpLocalTransport,
    type SessionMcpLocalContext } from './sessionMcpLocalContext';

export type SessionMcpLocalTransportOptions = Readonly<{ agentUid: number; runtimeRoot?: string }>;
export type SessionMcpLocalTransport = Readonly<{
    readonly localContext: SessionMcpLocalContext | undefined;
    contextFilePath?: string;
    /** HTTP base URL clients use; the socket transport's SDK URL is nominal. */
    readonly url: string | undefined;
    authenticate: (authorization: string | undefined) => boolean;
    /** The caller's process, where the listener itself proves it (the Windows pipe). */
    peerPid?: (socket: Socket) => number | undefined;
    listen: (server: Server) => Promise<void>;
    retire: () => Promise<void>;
}>;

export async function prepareSessionMcpLocalTransport(options: SessionMcpLocalTransportOptions): Promise<SessionMcpLocalTransport> {
    if (!supportsSessionMcpLocalTransport() || !Number.isSafeInteger(options.agentUid) || options.agentUid < 0
        || (options.runtimeRoot !== undefined && !isAbsolute(options.runtimeRoot))) {
        throw new SessionMcpUnavailableError();
    }
    const sameIdentity = options.agentUid === process.getuid?.();
    if (!sameIdentity && process.platform !== 'linux') throw new SessionMcpUnavailableError();
    const directory = await createSessionNativeDirectory({ uid: options.agentUid, prefix: 'happier-mcp-',
        access: '--x', runtimeRoot: options.runtimeRoot })
        .catch(() => { throw new SessionMcpUnavailableError(); });
    const bearer = createLocalMcpBearer();
    const localContext: Extract<SessionMcpLocalContext, Readonly<{ socketPath: string }>> = Object.freeze({
        v: 1, socketPath: join(directory.path, 'mcp.sock'), bearerToken: bearer.token,
    });
    let retired = false;
    let contextFilePath: string | undefined;
    let front: Server | undefined;
    const retire = async () => {
        retired = true;
        bearer.retire();
        front?.close();
        await directory.dispose();
    };
    try {
        return {
            get localContext() { return retired ? undefined : localContext; },
            get contextFilePath() { return contextFilePath; },
            get url() { return retired ? undefined : 'http://localhost/mcp'; },
            authenticate: bearer.authenticate,
            listen: async (server: Server) => {
                // The endpoint admits an Agent relay by its connection's kernel peer, which the
                // custody helper reads from the socket's descriptor. Under Bun (shipped hosts) a
                // `node:http` server's own sockets carry none, so every relay was refused; a `node:net`
                // front accepts each connection and hands that same socket to the HTTP server.
                const listener = createNetServer(socket => { server.emit('connection', socket); });
                front = listener;
                try {
                    await new Promise<void>((resolve, reject) => {
                        listener.once('error', reject);
                        listener.listen(localContext.socketPath, () => {
                            listener.off('error', reject);
                            resolve();
                        });
                    });
                    await chmod(localContext.socketPath, 0o600);
                    if (!sameIdentity) {
                        await grantExactUidPathAccess({ path: localContext.socketPath, uid: options.agentUid,
                            access: 'rw-', directory: false, kind: 'socket' });
                    } else {
                        // Isolated launches publish through the single Agent-launch frame.
                        // A same-UID Session uses this owner's private transient directory. The
                        // Agent can read this file, so it names the socket only: the endpoint
                        // admits the Agent tree by kernel peer proof.
                        contextFilePath = join(directory.path, 'session-mcp.json');
                        await writeFile(contextFilePath, JSON.stringify(agentVisibleSessionMcpContext(localContext)), { mode: 0o600, flag: 'wx' });
                    }
                } catch {
                    await new Promise<void>(resolve => server.close(() => resolve()));
                    await retire();
                    throw new SessionMcpUnavailableError();
                }
            },
            retire,
        };
    } catch {
        await retire();
        throw new SessionMcpUnavailableError();
    }
}

/**
 * Where no Unix socket transport exists (Windows), the Session MCP listens on 127.0.0.1, which
 * every local process and OS user can reach. The bearer is the admission there; it reaches the relay
 * through its MCP client config env (`SESSION_MCP_BEARER_ENV`), and the transcript writer redacts it
 * while it is live. A command in the Agent's shell has no bearer: it uses this OS user's own named
 * pipe to the same server, which proves the caller's process as the Unix socket does. The context
 * file the Agent reads names both ways in and no bearer.
 */
export async function prepareSessionMcpLoopbackTransport(): Promise<SessionMcpLocalTransport> {
    const directory = await mkdtemp(join(tmpdir(), 'happier-mcp-')).catch(() => { throw new SessionMcpUnavailableError(); });
    const bearer = createLocalMcpBearer();
    const unregisterTranscriptSecret = registerTranscriptSecret(bearer.token);
    let localContext: SessionMcpLocalContext | undefined;
    let retired = false;
    let contextFilePath: string | undefined;
    let pipe: OwnerOnlyLocalEndpoint | undefined;
    const retire = async () => {
        retired = true;
        unregisterTranscriptSecret();
        bearer.retire();
        await pipe?.remove();
        await rm(directory, { recursive: true, force: true });
    };
    /** Without the pipe the Agent's own tools still work; its shell commands are refused, never the person's. */
    const listenOnPipe = async (server: Server): Promise<string | undefined> => {
        if (process.platform !== 'win32') return undefined;
        const endpoint = createOwnerOnlyLocalEndpoint({ windowsPipePrefix: 'happier-session-mcp-',
            endpointPath: `\\\\.\\pipe\\happier-session-mcp-${randomBytes(16).toString('hex')}` });
        try {
            await endpoint.listen(server);
            pipe = endpoint;
            return endpoint.endpointPath;
        } catch (error) {
            logger.warnLocalFile('[mcp] Commands in the Agent\'s shell cannot reach this Session', { reason: error instanceof Error ? error.name : typeof error });
            return undefined;
        }
    };
    return {
        get localContext() { return retired ? undefined : localContext; },
        get contextFilePath() { return contextFilePath; },
        get url() { return retired || !localContext || !('url' in localContext) ? undefined : localContext.url; },
        authenticate: bearer.authenticate,
        peerPid: socket => pipe?.peerPid(socket),
        listen: async (server: Server) => {
            try {
                await chmod(directory, 0o700);
                const port = await new Promise<number>((resolve, reject) => {
                    server.once('error', reject);
                    server.listen(0, '127.0.0.1', () => {
                        server.off('error', reject);
                        resolve((server.address() as AddressInfo).port);
                    });
                });
                localContext = Object.freeze({ v: 1, url: `http://127.0.0.1:${port}`, bearerToken: bearer.token });
                contextFilePath = join(directory, 'session-mcp.json');
                await writeFile(contextFilePath, JSON.stringify(agentVisibleSessionMcpContext(localContext, await listenOnPipe(server))), { mode: 0o600, flag: 'wx' });
            } catch {
                await new Promise<void>(resolve => server.close(() => resolve()));
                await retire();
                throw new SessionMcpUnavailableError();
            }
        },
        retire,
    };
}
