import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ServerConfigEntry } from '@happier-dev/protocol/serverConfig/serverConfigEntry';
import { readServerConfig } from '@happier-dev/protocol/serverConfig/serverConfigCodec';

import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';

/** Keep credentials on the calling Home and tie service exchanges to the request lifetime. */
export async function serveHomeMediaSource<T>(request: FastifyRequest, reply: FastifyReply,
    config: ServerConfigEntry & { type: 'string' }, unavailable: unknown,
    run: (key: string, signal: AbortSignal) => Promise<T>, format?: (result: T, reply: FastifyReply) => FastifyReply) {
    reply.header('Cache-Control', 'no-store');
    const key = readServerConfig(await readRequestHomeEnv(request), config);
    if (!key) return reply.code(404).send(unavailable);
    const disconnected = new AbortController();
    const abort = () => disconnected.abort();
    reply.raw.once('close', abort);
    try {
        const result = await run(key, AbortSignal.any([request.signal, disconnected.signal]));
        return format ? format(result, reply) : reply.send(result);
    } finally {
        reply.raw.off('close', abort);
    }
}
