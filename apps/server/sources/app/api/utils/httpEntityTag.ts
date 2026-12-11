import { createHash } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { readPreSerializedResponseJson } from './enableSchemaValidation';

export function makeHttpEntityTag(bytes: string | Uint8Array): string {
    return `"${createHash('sha256').update(bytes).digest('hex')}"`;
}

function stripWeakPrefix(tag: string): string {
    return tag.charCodeAt(0) === 0x57 && tag.charCodeAt(1) === 0x2f ? tag.slice(2) : tag;
}

export function matchesHttpIfNoneMatch(value: string | string[] | undefined, etag: string): boolean {
    if (!value) return false;
    if (typeof value === 'string') {
        if (value === etag || value === '*') return true;
        if (value.indexOf(',') === -1) {
            const trimmed = value.trim();
            if (trimmed === '*') return true;
            return stripWeakPrefix(trimmed) === stripWeakPrefix(etag);
        }
        const normalizedEtag = stripWeakPrefix(etag);
        const parts = value.split(',');
        for (let i = 0; i < parts.length; i += 1) {
            const trimmed = parts[i]!.trim();
            if (trimmed === '*' || stripWeakPrefix(trimmed) === normalizedEtag) return true;
        }
        return false;
    }
    const normalizedEtag = stripWeakPrefix(etag);
    for (let i = 0; i < value.length; i += 1) {
        const entry = value[i];
        if (!entry) continue;
        if (entry === etag || entry === '*') return true;
        const parts = entry.split(',');
        for (let j = 0; j < parts.length; j += 1) {
            const trimmed = parts[j]!.trim();
            if (trimmed === '*' || stripWeakPrefix(trimmed) === normalizedEtag) return true;
        }
    }
    return false;
}

type EntityTagReplyLike = Pick<FastifyReply, 'header' | 'code' | 'send'> & Partial<Pick<FastifyReply, 'serialize' | 'type'>>;

/** Emit a strong content-exact ETag and short-circuit matching conditional GETs with 304 (0 body bytes). */
export function sendJsonWithHttpEntityTag<T>(
    request: Pick<FastifyRequest, 'headers'>,
    reply: EntityTagReplyLike,
    payload: T,
    etag?: string,
) {
    if (etag !== undefined) {
        reply.header('etag', etag);
        if (matchesHttpIfNoneMatch(request.headers['if-none-match'], etag)) {
            return reply.code(304).send(undefined);
        }
        return reply.send(payload);
    }
    if (typeof reply.serialize === 'function' && typeof reply.type === 'function') {
        const serialized = reply.serialize(payload);
        const hashInput = serialized instanceof ArrayBuffer ? new Uint8Array(serialized) : serialized;
        const resolvedEtag = makeHttpEntityTag(hashInput);
        reply.header('etag', resolvedEtag);
        if (matchesHttpIfNoneMatch(request.headers['if-none-match'], resolvedEtag)) {
            return reply.code(304).send(undefined);
        }
        return reply.type('application/json; charset=utf-8').send(serialized);
    }
    const serialized = readPreSerializedResponseJson(payload) ?? JSON.stringify(payload);
    const resolvedEtag = makeHttpEntityTag(serialized);
    reply.header('etag', resolvedEtag);
    if (matchesHttpIfNoneMatch(request.headers['if-none-match'], resolvedEtag)) {
        return reply.code(304).send(undefined);
    }
    return reply.send(payload);
}
