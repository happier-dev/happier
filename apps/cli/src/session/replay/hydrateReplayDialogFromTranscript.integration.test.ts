import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import nacl from 'tweetnacl';

import { deriveAccountMachineKeyFromRecoverySecret, deriveBoxPublicKeyFromSeed, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { createReplayMessagesPage } from './replayMessagesFixture.testkit';

describe('hydrateReplayDialogFromTranscript (integration)', () => {
  let server: Server | null = null;
  let happyHomeDir = '';
  let envScope = createEnvKeyScope(['HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_HOME_DIR']);

  beforeEach(async () => {
    envScope = createEnvKeyScope(['HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_HOME_DIR']);
    happyHomeDir = await createTempDir('happier-cli-replay-hydrate-');
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => (error ? reject(error) : resolve()));
      });
    }
    server = null;
    if (happyHomeDir) {
      await removeTempDir(happyHomeDir);
    }
    envScope.restore();

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
  });

  it('hydrates plaintext sessions without session encryption materials', async () => {
    const sessionId = 'sess_plain_1';

    const sessionRow = {
      id: sessionId,
      seq: 1,
      createdAt: 1,
      updatedAt: 2,
      active: false,
      activeAt: 0,
      archivedAt: null,
      encryptionMode: 'plain',
      metadata: JSON.stringify({ flavor: 'claude', path: '/tmp' }),
      metadataVersion: 0,
      agentState: null,
      agentStateVersion: 0,
      pendingCount: 0,
      pendingVersion: 0,
      dataEncryptionKey: null,
      share: null,
    };

    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);

      if (req.method === 'GET' && url.pathname === `/v2/sessions/${sessionId}`) {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ session: sessionRow }));
        return;
      }

      if (req.method === 'GET' && url.pathname === `/v1/sessions/${sessionId}/messages`) {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify(createReplayMessagesPage({
            messages: [
              {
                seq: 1,
                createdAt: 1000,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'hello' } } },
              },
            ],
            hasMore: false,
          })),
        );
        return;
      }

      res.statusCode = 404;
      res.end();
    });

    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Failed to resolve replay hydrate server address');

    envScope.patch({
      HAPPIER_SERVER_URL: `http://127.0.0.1:${address.port}`,
      HAPPIER_WEBAPP_URL: 'http://127.0.0.1:3000',
      HAPPIER_HOME_DIR: happyHomeDir,
    });
    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();

    const { hydrateReplayDialogFromTranscript } = await import('./hydrateReplayDialogFromTranscript');

    const res = await hydrateReplayDialogFromTranscript({
      credentials: { token: 't', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      previousSessionId: sessionId,
      limit: 50,
    });

    expect(res).not.toBeNull();
    expect(res?.dialog?.[0]?.text).toBe('hello');
  });

  it.each(['dataKey', 'legacy'] as const)('hydrates encrypted sessions with %s credentials using the published session dataEncryptionKey', async (credentialKind) => {
    const sessionId = 'sess_enc_1';

    const dek = new Uint8Array(32).fill(3);
    const machineKeySeed = new Uint8Array(32).fill(8);
    const recipientPublicKey = credentialKind === 'legacy'
      ? nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(machineKeySeed)).publicKey
      : deriveBoxPublicKeyFromSeed(machineKeySeed);
    const envelope = sealEncryptedDataKeyEnvelopeV1({
      purpose: 'session',
      suite: 'legacy',
      dataKey: dek,
      recipientPublicKey,
      randomBytes: (length) => new Uint8Array(length).fill(5),
    });

    const { encodeBase64, encryptWithDataKey } = await import('@/api/encryption');
    const dataEncryptionKeyBase64 = encodeBase64(envelope, 'base64');
    const msgCiphertext = encodeBase64(
      encryptWithDataKey({ role: 'user', content: { type: 'text', text: 'hello' } }, dek),
      'base64',
    );

    const sessionRow = {
      id: sessionId,
      seq: 1,
      createdAt: 1,
      updatedAt: 2,
      active: false,
      activeAt: 0,
      archivedAt: null,
      metadata: 'b64',
      metadataVersion: 0,
      agentState: null,
      agentStateVersion: 0,
      pendingCount: 0,
      pendingVersion: 0,
      dataEncryptionKey: dataEncryptionKeyBase64,
      share: null,
    };

    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);

      if (req.method === 'GET' && url.pathname === `/v2/sessions/${sessionId}`) {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ session: sessionRow }));
        return;
      }

      if (req.method === 'GET' && url.pathname === `/v1/sessions/${sessionId}/messages`) {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify(createReplayMessagesPage({
            messages: [
              {
                seq: 1,
                createdAt: 1000,
                content: { t: 'encrypted', c: msgCiphertext },
              },
            ],
            hasMore: false,
          })),
        );
        return;
      }

      res.statusCode = 404;
      res.end();
    });

    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Failed to resolve replay hydrate server address');

    envScope.patch({
      HAPPIER_SERVER_URL: `http://127.0.0.1:${address.port}`,
      HAPPIER_WEBAPP_URL: 'http://127.0.0.1:3000',
      HAPPIER_HOME_DIR: happyHomeDir,
    });
    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();

    const { hydrateReplayDialogFromTranscript } = await import('./hydrateReplayDialogFromTranscript');

    const res = await hydrateReplayDialogFromTranscript({
      credentials: {
        token: 't',
        encryption: credentialKind === 'legacy' ? { type: 'legacy', secret: machineKeySeed } : {
          type: 'dataKey',
          publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed),
          machineKey: machineKeySeed,
        },
      },
      previousSessionId: sessionId,
      limit: 50,
    });

    expect(res).not.toBeNull();
    expect(res?.dialog?.[0]?.text).toBe('hello');
  });

  it('extracts session synopsis artifacts without including them in dialog', async () => {
    const sessionId = 'sess_plain_synopsis_1';

    const sessionRow = {
      id: sessionId,
      seq: 3,
      createdAt: 1,
      updatedAt: 2,
      active: false,
      activeAt: 0,
      archivedAt: null,
      encryptionMode: 'plain',
      metadata: JSON.stringify({ flavor: 'claude', path: '/tmp' }),
      metadataVersion: 0,
      agentState: null,
      agentStateVersion: 0,
      pendingCount: 0,
      pendingVersion: 0,
      dataEncryptionKey: null,
      share: null,
    };

    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);

      if (req.method === 'GET' && url.pathname === `/v2/sessions/${sessionId}`) {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ session: sessionRow }));
        return;
      }

      if (req.method === 'GET' && url.pathname === `/v1/sessions/${sessionId}/messages`) {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify(createReplayMessagesPage({
            messages: [
              {
                seq: 1,
                createdAt: 1000,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'hello' } } },
              },
              {
                seq: 2,
                createdAt: 2000,
                content: {
                  t: 'plain',
                  v: {
                    role: 'agent',
                    content: { type: 'text', text: '[memory]' },
                    meta: { happier: { kind: 'session_synopsis.v1', payload: { v: 1, seqTo: 2, updatedAtMs: 3, synopsis: 'SYNOPSIS_OK' } } },
                  },
                },
              },
              {
                seq: 3,
                createdAt: 3000,
                content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'reply' } } },
              },
            ],
            hasMore: false,
          })),
        );
        return;
      }

      res.statusCode = 404;
      res.end();
    });

    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Failed to resolve replay hydrate server address');

    envScope.patch({
      HAPPIER_SERVER_URL: `http://127.0.0.1:${address.port}`,
      HAPPIER_WEBAPP_URL: 'http://127.0.0.1:3000',
      HAPPIER_HOME_DIR: happyHomeDir,
    });
    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();

    const { hydrateReplayDialogFromTranscript } = await import('./hydrateReplayDialogFromTranscript');

    const res = await hydrateReplayDialogFromTranscript({
      credentials: { token: 't', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      previousSessionId: sessionId,
      limit: 50,
    });

    expect(res).not.toBeNull();
    expect(res?.synopsisText).toBe('SYNOPSIS_OK');
    expect(res?.dialog.map((v) => v.text)).toEqual(['hello', 'reply']);
  });

  it('respects caller max dialog limit when replaying large transcripts', async () => {
    const sessionId = 'sess_plain_limit_1';

    const sessionRow = {
      id: sessionId,
      seq: 220,
      createdAt: 1,
      updatedAt: 2,
      active: false,
      activeAt: 0,
      archivedAt: null,
      encryptionMode: 'plain',
      metadata: JSON.stringify({ flavor: 'claude', path: '/tmp' }),
      metadataVersion: 0,
      agentState: null,
      agentStateVersion: 0,
      pendingCount: 0,
      pendingVersion: 0,
      dataEncryptionKey: null,
      share: null,
    };

    const messages = Array.from({ length: 220 }, (_unused, index) => ({
      seq: index + 1,
      createdAt: index + 1,
      content: {
        t: 'plain',
        v: { role: 'user', content: { type: 'text', text: `message-${index + 1}` } },
      },
    }));

    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);

      if (req.method === 'GET' && url.pathname === `/v2/sessions/${sessionId}`) {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ session: sessionRow }));
        return;
      }

      if (req.method === 'GET' && url.pathname === `/v1/sessions/${sessionId}/messages`) {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(createReplayMessagesPage({ messages, hasMore: false })));
        return;
      }

      res.statusCode = 404;
      res.end();
    });

    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Failed to resolve replay hydrate server address');

    envScope.patch({
      HAPPIER_SERVER_URL: `http://127.0.0.1:${address.port}`,
      HAPPIER_WEBAPP_URL: 'http://127.0.0.1:3000',
      HAPPIER_HOME_DIR: happyHomeDir,
    });
    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();

    const { hydrateReplayDialogFromTranscript } = await import('./hydrateReplayDialogFromTranscript');

    const res = await hydrateReplayDialogFromTranscript({
      credentials: { token: 't', encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) } },
      previousSessionId: sessionId,
      limit: 220,
    });

    expect(res).not.toBeNull();
    expect(res?.dialog).toHaveLength(220);
    expect(res?.dialog?.[0]?.text).toBe('message-1');
    expect(res?.dialog?.[219]?.text).toBe('message-220');
  });
});
