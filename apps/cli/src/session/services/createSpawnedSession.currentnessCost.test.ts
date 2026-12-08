import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

import {
  createCredentialAccountEncryptionCurrentness,
  readAccountEncryptionCurrentnessForRead,
  registerConnectedAccountEncryptionCurrentness,
} from '@/api/client/accountEncryptionCurrentnessObservation';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createSpawnedSession } from './createSpawnedSession';

describe('createSpawnedSession post-spawn currentness cost contract', () => {
  let closeServer: (() => Promise<void>) | null = null;

  afterEach(async () => {
    await closeServer?.();
    closeServer = null;
  });

  it('reuses held live Account encryption currentness observation (0 extra HTTP GETs) for read-only post-spawn settlement', async () => {
    const accountId = 'acct-spawn-cost';
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.sig`;
    const currentnessResponse = {
      mode: 'plain' as const,
      version: 1,
      signingKeyFingerprint: null,
      contentKeyFingerprint: null,
      updatedAt: 1,
    };

    let currentnessGets = 0;
    let sessionGets = 0;
    const server = createServer((req, res) => {
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      const send = (status: number, body: unknown) => {
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(body));
      };
      if (pathname === '/v1/account/encryption/currentness') {
        currentnessGets += 1;
        return send(200, currentnessResponse);
      }
      if (pathname === '/v2/sessions/sess-cost-1') {
        sessionGets += 1;
        return send(200, {
          session: createSessionRecordFixture({
            id: 'sess-cost-1',
            encryptionMode: 'plain',
            metadata: JSON.stringify({ path: '/tmp/work', host: 'test' }),
            dataEncryptionKey: null,
          }),
        });
      }
      return send(404, { error: 'not_found' });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    closeServer = async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    };
    const serverBaseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const held = createCredentialAccountEncryptionCurrentness({
      accountId,
      serverBaseUrl,
      readToken: () => token,
    });
    held.connected({ refresh: false });
    const unregister = registerConnectedAccountEncryptionCurrentness({ accountId, token, serverBaseUrl }, held);

    try {
      await runWithServerHttpBaseUrl(serverBaseUrl, async () => {
        // Prime the live connected observation once (simulating an already-connected daemon).
        await readAccountEncryptionCurrentnessForRead({ token, serverBaseUrl });
        expect(currentnessGets).toBe(1);

        const result = await createSpawnedSession({
          credentials: { token, encryption: null },
          machineId: 'machine-cost-1',
          directory: '/tmp/work',
          machineActionTransport: async () => ({
            type: 'success',
            sessionId: 'sess-cost-1',
            sessionCreationOutcome: {
              disposition: 'created',
              organizationPlacement: { folderId: null, tagIds: [] },
            },
          }),
        });
        expect(result.sessionId).toBe('sess-cost-1');
        expect(result.session?.id).toBe('sess-cost-1');
        expect(sessionGets).toBe(1);
        // With a live held Account encryption observation and no legacyMetadataLabel write,
        // createSpawnedSession must NOT issue a redundant GET /v1/account/encryption/currentness.
        expect(currentnessGets).toBe(1);
      });
    } finally {
      unregister();
    }
  });
});
