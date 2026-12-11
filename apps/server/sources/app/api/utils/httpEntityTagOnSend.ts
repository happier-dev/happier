import type { FastifyReply, FastifyRequest } from 'fastify';
import { applyHttpEntityTagPolicy } from './httpEntityTag';

/**
 * Route-level Fastify `onSend` hook that hashes the already-serialized 200 JSON wire
 * string exactly once (avoiding double `JSON.stringify`), applies canonical cache policy,
 * and short-circuits matching conditional GETs with 304 (0 body bytes).
 */
export async function httpEntityTagOnSend(
    request: Pick<FastifyRequest, 'headers'>,
    reply: Pick<FastifyReply, 'statusCode' | 'header' | 'getHeader' | 'removeHeader' | 'code'>,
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
