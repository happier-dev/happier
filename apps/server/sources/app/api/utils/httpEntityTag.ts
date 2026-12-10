import { createHash } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';

export function makeHttpEntityTag(bytes: string | Uint8Array): string {
    return `"${createHash('sha256').update(bytes).digest('hex')}"`;
}

export function matchesHttpIfNoneMatch(value: string | string[] | undefined, etag: string): boolean {
    const values = Array.isArray(value) ? value : [value ?? ''];
    return values.flatMap(value => value.split(',')).some(value => value.trim() === '*'
        || value.trim().replace(/^W\//, '') === etag.replace(/^W\//, ''));
}

/** Emit a strong content-exact ETag and short-circuit matching conditional GETs with 304 (0 body bytes). */
export function sendJsonWithHttpEntityTag<T>(
    request: Pick<FastifyRequest, 'headers'>,
    reply: Pick<FastifyReply, 'header' | 'code' | 'send'>,
    payload: T,
    etag?: string,
) {
    const resolvedEtag = etag ?? makeHttpEntityTag(JSON.stringify(payload));
    reply.header('etag', resolvedEtag);
    if (matchesHttpIfNoneMatch(request.headers['if-none-match'], resolvedEtag)) {
        return reply.code(304).send(undefined);
    }
    return reply.send(payload);
}
