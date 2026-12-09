import { createServer } from 'node:http';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { deriveRestrictedSpawnSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';

import { postSessionCreationRequest } from './sessionCreation';

const binding = {
  serverIdentityId: 'home', accountId: 'requester', custodianAccountId: 'custodian',
  actionId: 'session.spawn_new', requestId: 'request', requestEnvelopeDigest: 'a'.repeat(64), machineId: 'machine', installationId: 'installation',
} as const;

describe('installed Restricted Session birth', () => {
  it('signs and sends the admitted spawn tag in place of the ordinary creation tag', async () => {
    const received: unknown[] = [];
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      received.push(JSON.parse(Buffer.concat(chunks).toString()));
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    }).listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing fixture address');
      const signed: unknown[] = [];
      const request = {
        serverUrl: `http://127.0.0.1:${address.port}`, token: 'fixture-installed',
        body: { tag: 'ordinary-tag', metadataLayoutVersion: 1 }, restrictedSpawn: binding,
        authorizeRequest: ({ body }: { body?: unknown }) => { signed.push(body); return {}; },
      };
      await postSessionCreationRequest(request);
      const expected = { tag: deriveRestrictedSpawnSessionCreationTagV1(binding), metadataLayoutVersion: 1 };
      expect(received).toEqual([expected]);
      expect(signed).toEqual([expected]);
    } finally {
      server.close();
      server.closeAllConnections();
    }
  });
});
