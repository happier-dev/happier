import diagnostics from 'node:diagnostics_channel';
import type { FastifyInstance } from 'fastify';

// Fastify answers a programming error with a plain 500, and the test then shows only that number.
// Every test server prints where such an error came from; errors a test throws on purpose are plain Errors.
diagnostics.channel('fastify.initialization').subscribe(message => {
    const { fastify } = message as { fastify: FastifyInstance };
    fastify.addHook('onError', async (request, _reply, error) => {
        if (error instanceof TypeError || error instanceof ReferenceError || error instanceof RangeError) {
            process.stderr.write(`[unexpected error] ${request.method} ${request.routeOptions.url ?? request.url}\n${error.stack}\n`);
        }
    });
});
