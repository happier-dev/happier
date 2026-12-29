import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:https';

import { Agent, getGlobalDispatcher, setGlobalDispatcher } from 'undici/index.js';
import { expect, it } from 'vitest';
import { z } from 'zod/mini';

import { createEphemeralTlsServerFixture } from '../../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';

import { BROKER_SESSIONS_PATH } from './privateBrokerSessionContract';
import { submitPrivateBrokerRequestWithStatus } from './submitPrivateBrokerOperation';

it('distinguishes a refused connection from losing the reply after the Broker received a request', async () => {
    const tls = await createEphemeralTlsServerFixture();
    const [cert, key, ca] = await Promise.all([
        readFile(tls.leafCertificatePath), readFile(tls.privateKeyPath), readFile(tls.caCertificatePath),
    ]);
    const received = Promise.withResolvers<string>();
    const server = createServer({ cert, key }, (request, reply) => {
        let body = '';
        request.setEncoding('utf8');
        request.on('data', chunk => { body += chunk; });
        request.once('error', received.reject);
        request.once('end', () => {
            received.resolve(body);
            reply.destroy();
        });
    });
    const previous = getGlobalDispatcher();
    const agent = new Agent({ connect: { ca } });
    setGlobalDispatcher(agent);
    try {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Expected TCP address');
        const env = {
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: 'https://127.0.0.1:' + address.port,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: 'fixture-token',
        };
        const input = { fixture: true };
        const schema = z.strictObject({ ok: z.literal(true) });
        const submit = () => submitPrivateBrokerRequestWithStatus(BROKER_SESSIONS_PATH, input, schema, AbortSignal.timeout(5_000), env);
        await expect(submit()).resolves.toMatchObject({ status: 409, body: { errorCode: 'broker_operation_outcome_uncertain' } });
        await expect(received.promise).resolves.toBe(JSON.stringify(input));

        await new Promise<void>(resolve => server.close(() => resolve()));
        await expect(submit()).resolves.toMatchObject({ status: 503, body: { errorCode: 'broker_operation_unavailable' } });
    } finally {
        setGlobalDispatcher(previous);
        server.closeAllConnections();
        await Promise.all([agent.destroy(), new Promise<void>(resolve => server.close(() => resolve())), tls.cleanup()]);
    }
});
