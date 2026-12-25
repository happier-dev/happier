import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { z } from 'zod/mini';
import type { AGENT_SESSION_MCP_CONTEXT_FILE_ENV } from '@happier-dev/plugin-sdk/agents/runtime';

/** The SDK declares the name for the plugins; repeated here so that every `happier` start stays free of the SDK. */
export const SESSION_MCP_CONTEXT_FILE_ENV: typeof AGENT_SESSION_MCP_CONTEXT_FILE_ENV = 'HAPPIER_SESSION_MCP_CONTEXT_FILE';

/** Detection selects transport only. The Session MCP owner decides authority. */
export function hasSessionMcpContext(): boolean {
  return Boolean(process.env[SESSION_MCP_CONTEXT_FILE_ENV]);
}

/** The relay's registration bearer, carried in its MCP client config env, never the Agent env. */
export const SESSION_MCP_BEARER_ENV = 'HAPPIER_SESSION_MCP_BEARER';
/** Routing identity only: the target holder still admits the relay by its Agent-tree proof. */
export const SESSION_MCP_REGISTRATION_ENV = 'HAPPIER_SESSION_MCP_REGISTRATION_ID';

/** Session tool metadata shared by the client and its owning host endpoint. */
export const SESSION_MCP_TOOL_SOURCES_META_KEY = 'happier/tool-sources';
export const SESSION_MCP_TOOL_SOURCE_META_KEY = 'happier/tool-source';
export const SESSION_MCP_TOOL_WARNINGS_META_KEY = 'happier/tool-warnings';
export const SESSION_MCP_ACTION_REQUEST_ID_META_KEY = 'happier/action-request-id';
/** Host-to-daemon selected relay only. Never forwarded to a selected MCP server. */
export const SESSION_MCP_ADMITTED_TURN_META_KEY = 'happier/admitted-mcp-tool-turn';
export const SESSION_MCP_APPROVAL_SETTINGS_META_KEY = 'happier/mcp-approval-settings';
export const SESSION_MCP_CODE_MODE_CAPABILITY = 'happier/code-mode';
/** Present while somebody other than the Session's own Account asked for the running turn. Read at connect, so it is current. */
export const SESSION_MCP_GUEST_TURN_CAPABILITY = 'happier/guest-turn';
/** The Session's own Account and its Home: a guest can own a Session on somebody else's computer. */
export const SESSION_MCP_ACCOUNT_CAPABILITY = 'happier/session-account';

export function readSessionMcpToolCallId(
  metadata: Readonly<Record<string, unknown>> | undefined,
  nativeKey?: string,
): string | undefined {
  const nativeId = nativeKey ? metadata?.[nativeKey] : undefined;
  if (typeof nativeId === 'string' && nativeId.trim()) return nativeId.trim();
  const bridgeId = metadata?.['happier/tool-call-id'];
  return typeof bridgeId === 'string' && bridgeId.trim() ? bridgeId.trim() : undefined;
}

/** Unix-socket transport (and Agent isolation). Windows has its loopback endpoint and, for commands in the Agent's shell, a named pipe. */
export function supportsSessionMcpLocalTransport(): boolean {
    return process.platform !== 'win32';
}

export type SessionMcpSocketFailure =
    | Readonly<{ errno: 'EPERM' | 'EACCES'; reason: 'socket_denied' }>
    | Readonly<{ errno: 'ENOENT' | 'ECONNREFUSED'; reason: 'socket_absent' }>;

export class SessionMcpUnavailableError extends Error {
    readonly code: 'mcp_socket_access_unavailable' | 'not_authenticated';
    readonly phase?: 'context_read' | 'client_connect';
    readonly httpStatus?: number;
    readonly socketFailure?: SessionMcpSocketFailure;
    constructor(code: 'mcp_socket_access_unavailable' | 'not_authenticated' = 'mcp_socket_access_unavailable',
        diagnostic?: Readonly<{ phase: 'context_read' | 'client_connect'; httpStatus?: number; socketFailure?: SessionMcpSocketFailure }>) {
        // MCP forwards Error.message to the native client. Keep that projection
        // content-free: never include the context path, bearer or response body.
        super([diagnostic?.phase, diagnostic?.httpStatus === undefined ? undefined
            : `httpStatus=${diagnostic.httpStatus}`, code].filter(Boolean).join(' '));
        this.code = code;
        this.phase = diagnostic?.phase;
        this.httpStatus = diagnostic?.httpStatus;
        this.socketFailure = diagnostic?.socketFailure;
        this.name = 'SessionMcpUnavailableError';
    }
}

/** What a person reads when a command in an Agent's shell can't reach the Agent's Session. */
export const AGENT_SHELL_SESSION_UNANSWERED = "This runs in an Agent's shell, but the Agent's Session doesn't answer, so Happier can't tell who asked for it. If you typed it yourself, use a new terminal.";

/** No Session MCP transport reaches this caller (a detached run, a process outside a Session); not an authentication verdict. */
export function sessionActionTransportUnavailable(): Readonly<{ ok: false; errorCode: 'action_transport_unavailable'; error: string }> {
    return { ok: false, errorCode: 'action_transport_unavailable', error: 'No Session Action transport is available for this caller.' };
}

export const SessionMcpBearerTokenSchema = z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/u));
export const SessionMcpRegistrationIdSchema = z.string().check(z.regex(/^[a-f0-9]{64}$/u));

/**
 * Host-private transient authority; no public SDK or persisted representation. A Unix socket
 * (owner-only, optionally granted to an isolated uid) where the platform supports it; otherwise
 * (Windows) a 127.0.0.1 endpoint. The bearer admits out-of-tree consumers (plugin services); the
 * Unix socket also admits this Session's Agent tree by kernel peer proof without it.
 */
export const SessionMcpLocalContextSchema = z.union([
    z.strictObject({
        v: z.literal(1),
        socketPath: z.string().check(z.refine(isAbsolute)),
        bearerToken: SessionMcpBearerTokenSchema,
    }),
    z.strictObject({
        v: z.literal(1),
        url: z.string().check(z.refine(value => /^http:\/\/127\.0\.0\.1:\d{1,5}\/?$/u.test(value))),
        bearerToken: SessionMcpBearerTokenSchema,
    }),
]);
export type SessionMcpLocalContext = Readonly<z.infer<typeof SessionMcpLocalContextSchema>>;

/** Selects this registration without carrying its host-private bearer into a target. */
export function sessionMcpRegistrationId(context: SessionMcpLocalContext): string {
    return createHash('sha256').update(context.bearerToken).digest('hex');
}

/**
 * The context an Agent can read (`HAPPIER_SESSION_MCP_CONTEXT_FILE`, isolated launch material):
 * the endpoint only. A context still carrying a bearer (an out-of-tree consumer's copy) parses.
 */
export const SessionMcpAgentContextSchema = z.union([
    z.strictObject({
        v: z.literal(1),
        socketPath: z.string().check(z.refine(isAbsolute)),
        bearerToken: z.optional(SessionMcpBearerTokenSchema),
    }),
    z.strictObject({
        v: z.literal(1),
        url: z.string().check(z.refine(value => /^http:\/\/127\.0\.0\.1:\d{1,5}\/?$/u.test(value))),
        /** Windows: the same endpoint through a pipe that proves the caller's process, so a command needs no bearer. */
        pipePath: z.optional(z.string().check(z.refine(value => value.startsWith('\\\\.\\pipe\\')))),
        bearerToken: z.optional(SessionMcpBearerTokenSchema),
    }),
]);
export type SessionMcpAgentContext = Readonly<z.infer<typeof SessionMcpAgentContextSchema>>;

/** The single projection from the host context to what the Agent may read: no bearer. */
export function agentVisibleSessionMcpContext(context: SessionMcpLocalContext, pipePath?: string): SessionMcpAgentContext {
    return 'socketPath' in context ? Object.freeze({ v: 1, socketPath: context.socketPath })
        : Object.freeze({ v: 1, url: context.url, ...(pipePath ? { pipePath } : {}) });
}
