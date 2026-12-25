import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { bindApiSessionSocketMock, createSealedRpcSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';

import { emptyAccountSettingsHistoryCaptureResponse } from '@/settings/accountSettings/emptyAccountSettingsHistoryCapture.testkit';
import tweetnacl from 'tweetnacl';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';

const { mockIo } = vi.hoisted(() => ({ mockIo: vi.fn() }));
vi.mock('socket.io-client', () => ({ io: mockIo }));

const TOKEN = `header.${Buffer.from(JSON.stringify({ sub: 'account' })).toString('base64url')}.signature`;

describe('happier session run action (integration)', () => {
  const envKeys = ['HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_HOME_DIR'] as const;
  let envScope = createEnvKeyScope(envKeys);
  let server: Server | null = null;
  let happyHomeDir = '';

  beforeEach(async () => {
    happyHomeDir = await createTempDir('happier-cli-session-run-action-');

    const sessionId = 'sess_integration_run_action_123';
    const dek = new Uint8Array(32).fill(3);
    const machineKeySeed = new Uint8Array(32).fill(8);
    const recipientPublicKey = tweetnacl.box.keyPair.fromSecretKey(machineKeySeed).publicKey;
    const envelope = sealEncryptedDataKeyEnvelopeV1({
      purpose: 'session',
      suite: 'legacy',
      dataKey: dek,
      recipientPublicKey,
      randomBytes: (length) => new Uint8Array(length).fill(5),
    });

    const { encodeBase64: encodeBase64Session, encryptWithDataKey } = await import('@/api/encryption');
    const metadataCiphertext = encodeBase64Session(encryptWithDataKey({ path: '/tmp' }, dek), 'base64');
    const dataEncryptionKeyBase64 = encodeBase64Session(envelope, 'base64');

    const { createAccountEncryptionCurrentnessRequestFixture } = await import('@/testkit/backends/sessionFixtures');
    const { data: currentness } = await createAccountEncryptionCurrentnessRequestFixture({ token: TOKEN,
      encryption: { type: 'dataKey', publicKey: recipientPublicKey, machineKey: new Uint8Array(32).fill(8) } })();

    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
      if (req.method === 'GET' && url.pathname === `/v2/sessions/${sessionId}`) {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            session: {
              id: sessionId,
              seq: 1,
              createdAt: 1,
              updatedAt: 2,
              active: false,
              activeAt: 0,
              metadata: metadataCiphertext,
              metadataVersion: 0,
              agentState: null,
              agentStateVersion: 0,
              pendingCount: 0,
              pendingVersion: 0,
              dataEncryptionKey: dataEncryptionKeyBase64,
              share: null,
            },
          }),
        );
        return;
      }
      const answer = url.pathname === '/v2/account/settings' ? { version: 0, content: null }
        : url.pathname === '/v2/account/settings/history' ? { snapshots: [] }
        : url.pathname === '/v1/account/entity-rows/notification-channels' ? { status: 'absent', revision: 0 }
        : url.pathname === '/v1/account/saved-secrets/resources/materials' ? { resources: [] }
        : emptyAccountSettingsHistoryCaptureResponse(url.pathname)?.data;
      if (req.method === 'GET' && answer) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(answer));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/v1/account/encryption/currentness') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(currentness));
        return;
      }
      res.statusCode = 404;
      res.end();
    });

    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Failed to resolve integration server address');

    process.env.HAPPIER_SERVER_URL = `http://127.0.0.1:${address.port}`;
    process.env.HAPPIER_WEBAPP_URL = 'http://127.0.0.1:3000';
    process.env.HAPPIER_HOME_DIR = happyHomeDir;

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();

    const socket = createSealedRpcSocketStub(dek, ({ method, params }) => {
      expect(method).toBe(`${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_ACTION}`);
      const request = params as { runId: string; actionId: string };
      expect(request.runId).toBe('run_1');
      if (request.actionId === 'review.triage') {
        expect(request).toMatchObject({ actionId: 'review.triage', input: { accept: ['f1'] } });
        return { ok: true, updatedToolResult: { ok: true } };
      }
      expect(request.actionId).toBe('voice_agent.welcome');
      expect(request).not.toHaveProperty('input');
      return { ok: true, assistantText: 'Hello from welcome' };
    });
    bindApiSessionSocketMock(mockIo, socket);
  });

  afterEach(async () => {
    if (server) await new Promise<void>((resolve, reject) => server!.close((e) => (e ? reject(e) : resolve())));
    server = null;
    if (happyHomeDir) {
      await removeTempDir(happyHomeDir);
      happyHomeDir = '';
    }

    envScope.restore();
    envScope = createEnvKeyScope(envKeys);

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
  });

  it('returns a session_run_action JSON envelope', async () => {
    const { handleSessionCommand } = await import('../index');

    const output = captureConsoleJsonOutput();

    try {
      const machineKeySeed = new Uint8Array(32).fill(8);
      await handleSessionCommand(
        ['run', 'action', 'sess_integration_run_action_123', 'run_1', 'review.triage', '--input-json', '{"accept":["f1"]}', '--json'],
        {
          readCredentialsFn: async () => ({
            token: TOKEN,
            encryption: { type: 'dataKey', publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKeySeed).publicKey, machineKey: machineKeySeed },
          }),
        },
      );

      const parsed = output.json();
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('session_run_action');
      expect(parsed.data?.sessionId).toBe('sess_integration_run_action_123');
      expect(parsed.data?.runId).toBe('run_1');
      expect(parsed.data?.actionId).toBe('review.triage');
      expect(parsed.data?.updatedToolResult).toEqual({ ok: true });
    } finally {
      output.restore();
    }
  });

  it('allows execution run actions without --input-json when the action input is optional', async () => {
    const { handleSessionCommand } = await import('../index');

    const output = captureConsoleJsonOutput();

    try {
      const machineKeySeed = new Uint8Array(32).fill(8);
      await handleSessionCommand(
        ['run', 'action', 'sess_integration_run_action_123', 'run_1', 'voice_agent.welcome', '--json'],
        {
          readCredentialsFn: async () => ({
            token: TOKEN,
            encryption: { type: 'dataKey', publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKeySeed).publicKey, machineKey: machineKeySeed },
          }),
        },
      );

      const parsed = output.json();
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('session_run_action');
      expect(parsed.data?.sessionId).toBe('sess_integration_run_action_123');
      expect(parsed.data?.runId).toBe('run_1');
      expect(parsed.data?.actionId).toBe('voice_agent.welcome');
      expect(parsed.data?.assistantText).toBe('Hello from welcome');
    } finally {
      output.restore();
    }
  });

  it('returns execution_run_invalid_action_input for malformed --input-json', async () => {
    const { handleSessionCommand } = await import('../index');

    const output = captureConsoleJsonOutput();

    try {
      const machineKeySeed = new Uint8Array(32).fill(8);
      await handleSessionCommand(
        ['run', 'action', 'sess_integration_run_action_123', 'run_1', 'review.triage', '--input-json', '{bad', '--json'],
        {
          readCredentialsFn: async () => ({
            token: TOKEN,
            encryption: { type: 'dataKey', publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKeySeed).publicKey, machineKey: machineKeySeed },
          }),
        },
      );

      const parsed = output.json();
      expect(parsed.ok).toBe(false);
      expect(parsed.kind).toBe('session_run_action');
      expect(parsed.error?.code).toBe('execution_run_invalid_action_input');
    } finally {
      output.restore();
    }
  });
});
