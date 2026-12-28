import { createHash } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { projectHttpAnswerForRequester } from '@/app/session/access/embedVisitorFailureProjection';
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

export type EntityTagHeaderReplyLike = Pick<FastifyReply, 'header'>
    & Partial<Pick<FastifyReply, 'getHeader'>>;

/**
 * Single canonical owner for conditional-GET ETag and Cache-Control policy.
 * Sets `ETag`, defaults `Cache-Control` to `private, no-cache` unless the route
 * already set an explicit policy (for example public `/v1/plans`), and evaluates
 * `If-None-Match`.
 */
export function applyHttpEntityTagPolicy(
    request: Pick<FastifyRequest, 'headers'>,
    reply: EntityTagHeaderReplyLike,
    tagOrBytes: Readonly<{ etag?: string; bytes?: string | Uint8Array }>,
): Readonly<{ etag: string; notModified: boolean }> {
    const existing = reply.getHeader?.('etag');
    const resolvedEtag = tagOrBytes.etag !== undefined
        ? tagOrBytes.etag
        : typeof existing === 'string'
            ? existing
            : makeHttpEntityTag(tagOrBytes.bytes ?? '');
    if (tagOrBytes.etag !== undefined || typeof existing !== 'string') {
        reply.header('etag', resolvedEtag);
    }
    if (reply.getHeader?.('cache-control') === undefined) {
        reply.header('cache-control', 'private, no-cache');
    }
    return {
        etag: resolvedEtag,
        notModified: matchesHttpIfNoneMatch(request.headers['if-none-match'], resolvedEtag),
    };
}

type EntityTagReplyLike = Pick<FastifyReply, 'header' | 'code' | 'send'>
    & Partial<Pick<FastifyReply, 'serialize' | 'type' | 'getHeader'>>;

/** Emit a strong content-exact ETag, canonical cache policy, and short-circuit matching conditional GETs with 304 (0 body bytes). */
export function sendJsonWithHttpEntityTag<T>(
    request: Pick<FastifyRequest, 'headers'> & Partial<Pick<FastifyRequest, 'apiTokenPrincipal' | 'externalActionExecutionAuthorized'>>,
    reply: EntityTagReplyLike,
    answer: T,
    answerEtag?: string,
) {
    const payload = projectHttpAnswerForRequester(request, answer);
    // A tag made from the full answer never names a reduced one.
    const etag = payload === answer ? answerEtag : undefined;
    if (etag !== undefined) {
        const { notModified } = applyHttpEntityTagPolicy(request, reply, { etag });
        if (notModified) {
            return reply.code(304).send(undefined);
        }
        return reply.send(payload);
    }
    if (typeof reply.serialize === 'function' && typeof reply.type === 'function') {
        const serialized = reply.serialize(payload);
        const hashInput = serialized instanceof ArrayBuffer ? new Uint8Array(serialized) : serialized;
        const { notModified } = applyHttpEntityTagPolicy(request, reply, { bytes: hashInput });
        if (notModified) {
            return reply.code(304).send(undefined);
        }
        return reply.type('application/json; charset=utf-8').send(serialized);
    }
    const serialized = readPreSerializedResponseJson(payload) ?? JSON.stringify(payload);
    const { notModified } = applyHttpEntityTagPolicy(request, reply, { bytes: serialized });
    if (notModified) {
        return reply.code(304).send(undefined);
    }
    return reply.send(payload);
}
