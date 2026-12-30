import { once } from 'node:events';
import { createServer } from 'node:http';
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';

import credentialAxios, { accountServiceCredentialAxios } from './credentialAxios';

const authorization = 'Bearer fixture-request-authorization';
const body = 'fixture-private-request-body';

describe.each([
  { scope: 'Home', client: credentialAxios },
  { scope: 'account service', client: accountServiceCredentialAxios },
])('$scope request errors', ({ client }) => {
  it.each(['refused connection', 'HTTP 500', 'cancelled'] as const)('keeps request details out of %s output', async failure => {
    const controller = new AbortController();
    const server = createServer((request, response) => {
      request.resume();
      request.once('end', () => {
        if (failure === 'cancelled') controller.abort();
        else response.writeHead(500, { 'Content-Type': 'application/json' }).end('{"error":"fixture_failure"}');
      });
    });
    const close = async () => {
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    };
    const listening = once(server, 'listening');
    server.listen(0, '127.0.0.1');
    await listening;
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture listener');
    try {
      if (failure === 'refused connection') await close();
      const error: unknown = await client.post(`http://127.0.0.1:${address.port}/request`, body, {
        headers: { Authorization: authorization },
        signal: controller.signal,
      }).catch((error: unknown) => error);

      expect(client.isAxiosError(error)).toBe(true);
      if (!client.isAxiosError(error)) throw new Error('Expected an HTTP client error');
      expect(error.config?.headers.get('Authorization')).toBe(authorization);
      expect(error.config?.data).toBe(body);
      expect(error.request).toBeDefined();
      if (failure === 'HTTP 500') {
        expect(error.response?.status).toBe(500);
        expect(error.response?.data).toEqual({ error: 'fixture_failure' });
        expect(error.response?.config).toBe(error.config);
        expect(error.response?.request).toBe(error.request);
      } else if (failure === 'cancelled') {
        expect(client.isCancel(error)).toBe(true);
      } else {
        expect(error.code).toBe('ECONNREFUSED');
        expect(error.cause).toMatchObject({ code: 'ECONNREFUSED' });
      }

      for (const printed of [inspect(error, { depth: 10 }), JSON.stringify(error)]) {
        expect(printed.includes(authorization)).toBe(false);
        expect(printed.includes(body)).toBe(false);
      }
    } finally {
      if (server.listening) await close();
    }
  });
});
