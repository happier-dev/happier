import type { FastifyReply, FastifyRequest } from 'fastify';
import { applyHttpEntityTagPolicy, makeHttpEntityTag } from './httpEntityTag';

type HttpEntityTagOnSendReply = Pick<FastifyReply, 'statusCode' | 'header' | 'getHeader' | 'removeHeader' | 'code'>;

export function appendHttpVaryHeader(
    reply: Pick<FastifyReply, 'header' | 'getHeader'>,
    ...headerNames: readonly string[]
): void {
    const existing = reply.getHeader('vary');
    const parts = (Array.isArray(existing) ? existing : existing ? [String(existing)] : [])
        .flatMap((value) => value.split(','))
        .map((value) => value.trim())
        .filter(Boolean);
    const seen = new Set(parts.map((value) => value.toLowerCase()));
    for (const name of headerNames) {
        const trimmed = name.trim();
        if (!trimmed) continue;
        const lower = trimmed.toLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
        parts.push(trimmed);
    }
    if (parts.length > 0) {
        reply.header('vary', parts.join(', '));
    }
}

/**
 * Route-level Fastify `onSend` hook that hashes the already-serialized 200 JSON wire
 * string exactly once (avoiding double `JSON.stringify`), applies canonical cache policy,
 * and short-circuits matching conditional GETs with 304 (0 body bytes).
 */
export async function httpEntityTagOnSend(
    request: Pick<FastifyRequest, 'headers'>,
    reply: HttpEntityTagOnSendReply,
    payload: unknown,
): Promise<unknown> {
    if (reply.statusCode !== 200 || typeof payload !== 'string') return payload;
    const { notModified } = applyHttpEntityTagPolicy(request, reply, { bytes: payload });
    if (notModified) {
        reply.code(304);
        reply.removeHeader('content-type');
        reply.removeHeader('content-length');
        return null;
    }
    return payload;
}

/**
 * Route-level Fastify `onSend` hook that binds a strong 200 JSON ETag to a caller-supplied
 * principal/scope discriminator and emits canonical `Vary` headers, preventing cross-principal
 * 304 responses even when two principals receive identical JSON bytes.
 */
export function createScopedHttpEntityTagOnSend<TRequest extends Pick<FastifyRequest, 'headers'>>(options: Readonly<{
    varyHeaders?: readonly string[];
    resolveScopeKey: (request: TRequest) => string | null | undefined;
}>): (request: TRequest, reply: HttpEntityTagOnSendReply, payload: unknown) => Promise<unknown> {
    return async function scopedHttpEntityTagOnSend(request, reply, payload) {
        if (reply.statusCode !== 200 || typeof payload !== 'string') return payload;
        const scopeKey = options.resolveScopeKey(request);
        if (!scopeKey) return payload;
        if (options.varyHeaders?.length) {
            appendHttpVaryHeader(reply, ...options.varyHeaders);
        }
        const etag = makeHttpEntityTag(`${scopeKey}\0${payload}`);
        const { notModified } = applyHttpEntityTagPolicy(request, reply, { etag });
        if (notModified) {
            reply.code(304);
            reply.removeHeader('content-type');
            reply.removeHeader('content-length');
            return null;
        }
        return payload;
    };
}

/**
 * Canonical authenticated Account-scoped `onSend` ETag hook.
 * Binds strong 200 JSON ETags to the request target URL, authenticated Account, and credential
 * principal (`userId`, token kind, authority, machine id, API-token principal/credential ids,
 * and ephemeral session-runner principal) with `Vary: Authorization` and
 * `Cache-Control: private, no-cache`, preventing cross-principal or cross-resource 304 responses
 * even when two callers receive identical JSON bytes.
 */
export function createAccountScopedHttpEntityTagOnSend(
    namespace: string,
    extraVaryHeaders: readonly string[] = [],
) {
    const normalizedExtraHeaders = extraVaryHeaders.map(header => header.toLowerCase());
    return createScopedHttpEntityTagOnSend({
        varyHeaders: ['Authorization', ...extraVaryHeaders],
        resolveScopeKey: (request) => {
            const authRequest = request as {
                url?: string;
                userId?: string;
                authTokenKind?: string;
                authAuthority?: string;
                authMachineId?: string | null;
                apiTokenPrincipal?: { principalId?: string; credentialId?: string };
                sessionRuntimePrincipal?: { sessionId?: string; machineId?: string };
            };
            if (!authRequest.userId) return null;
            return JSON.stringify([
                namespace,
                authRequest.url ?? null,
                authRequest.userId,
                authRequest.authTokenKind ?? null,
                authRequest.authAuthority ?? null,
                authRequest.authMachineId ?? null,
                authRequest.apiTokenPrincipal?.principalId ?? null,
                authRequest.apiTokenPrincipal?.credentialId ?? null,
                authRequest.sessionRuntimePrincipal?.sessionId ?? null,
                authRequest.sessionRuntimePrincipal?.machineId ?? null,
                ...normalizedExtraHeaders.map(header => request.headers[header] ?? null),
            ]);
        },
    });
}
