import type { FastifyReply, FastifyRequest } from 'fastify';
import { makeHttpEntityTag, matchesHttpIfNoneMatch } from './httpEntityTag';

/**
 * Route-level Fastify `onSend` hook that hashes the already-serialized 200 JSON wire
 * string exactly once (avoiding double `JSON.stringify`) and short-circuits matching
 * conditional GETs with 304 (0 body bytes).
 */
export async function httpEntityTagOnSend(
    request: Pick<FastifyRequest, 'headers'>,
    reply: Pick<FastifyReply, 'statusCode' | 'header' | 'getHeader' | 'removeHeader' | 'code'>,
    payload: unknown,
): Promise<unknown> {
    if (reply.statusCode !== 200 || typeof payload !== 'string') return payload;
    const existing = reply.getHeader('etag');
    const resolvedEtag = typeof existing === 'string' ? existing : makeHttpEntityTag(payload);
    if (typeof existing !== 'string') reply.header('etag', resolvedEtag);
    if (matchesHttpIfNoneMatch(request.headers['if-none-match'], resolvedEtag)) {
        reply.code(304);
        reply.removeHeader('content-type');
        reply.removeHeader('content-length');
        return null;
    }
    return payload;
}
