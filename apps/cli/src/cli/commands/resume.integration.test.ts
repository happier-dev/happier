import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  deriveBoxPublicKeyFromSeed,
  sealEncryptedDataKeyEnvelopeV1,
} from '@happier-dev/protocol';
import type { SessionAttachSecret } from '@/agent/runtime/sessionAttach';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

const { callMachineRpc } = vi.hoisted(() => ({ callMachineRpc: vi.fn() }));
vi.mock('@/session/transport/rpc/machineRpc', () => ({ callMachineRpc }));

describe('happier resume command (integration)', () => {
  const originalServerUrl = process.env.HAPPIER_SERVER_URL;
  const originalWebappUrl = process.env.HAPPIER_WEBAPP_URL;
  const originalHomeDir = process.env.HAPPIER_HOME_DIR;
  const originalAttachFile = process.env.HAPPIER_SESSION_ATTACH_FILE;
  const originalAccountSettingsMode = process.env.HAPPIER_ACCOUNT_SETTINGS_MODE;
  let server: Server | null = null;
  let serverUrl = '';
  let happyHomeDir = '';
  let requestCount = 0;
  let lastAuthHeader: string | null = null;

  beforeEach(async () => {
    callMachineRpc.mockReset();
    requestCount = 0;
    lastAuthHeader = null;
    happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-cli-resume-'));
    process.env.HAPPIER_ACCOUNT_SETTINGS_MODE = 'never';

    const sessionId = 'sess_integration_123';
    const dek = new Uint8Array(32).fill(3);
    const machineKeySeed = new Uint8Array(32).fill(8);
    const recipientPublicKey = deriveBoxPublicKeyFromSeed(machineKeySeed);
    const envelope = sealEncryptedDataKeyEnvelopeV1({
      dataKey: dek,
      recipientPublicKey,
      randomBytes: (length) => new Uint8Array(length).fill(5),
    });

    const { encodeBase64, encryptWithDataKey } = await import('@/api/encryption');
    const metadataCiphertext = encodeBase64(
      encryptWithDataKey(
        {
          path: '/tmp/happier-resume-integration',
          machineId: 'resume-machine',
          flavor: 'claude',
          claudeSessionId: 'claude_vendor_session_1',
        },
        dek,
      ),
      'base64',
    );

    const dataEncryptionKeyBase64 = encodeBase64(envelope, 'base64');

    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
      if (req.method === 'GET' && url.pathname === `/v2/sessions/${sessionId}`) {
        requestCount += 1;
        lastAuthHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : null;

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

      res.statusCode = 404;
      res.end();
    });

    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to resolve resume integration test server address');
    }

    serverUrl = `http://127.0.0.1:${address.port}`;
    process.env.HAPPIER_SERVER_URL = serverUrl;
    process.env.HAPPIER_WEBAPP_URL = 'http://127.0.0.1:3000';
    process.env.HAPPIER_HOME_DIR = happyHomeDir;

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => (error ? reject(error) : resolve()));
      });
    }
    server = null;

    if (happyHomeDir) {
      await rm(happyHomeDir, { recursive: true, force: true });
    }

    if (originalServerUrl === undefined) delete process.env.HAPPIER_SERVER_URL;
    else process.env.HAPPIER_SERVER_URL = originalServerUrl;
    if (originalWebappUrl === undefined) delete process.env.HAPPIER_WEBAPP_URL;
    else process.env.HAPPIER_WEBAPP_URL = originalWebappUrl;
    if (originalHomeDir === undefined) delete process.env.HAPPIER_HOME_DIR;
    else process.env.HAPPIER_HOME_DIR = originalHomeDir;
    if (originalAttachFile === undefined) delete process.env.HAPPIER_SESSION_ATTACH_FILE;
    else process.env.HAPPIER_SESSION_ATTACH_FILE = originalAttachFile;
    if (originalAccountSettingsMode === undefined) delete process.env.HAPPIER_ACCOUNT_SETTINGS_MODE;
    else process.env.HAPPIER_ACCOUNT_SETTINGS_MODE = originalAccountSettingsMode;

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
  });

  it('fetches encrypted session, decrypts metadata, and passes attach file to the agent handler', async () => {
    const { handleResumeCommand } = await import('./resume');
    const { readSessionAttachFromEnv } = await import('@/agent/runtime/sessionAttach');

    const token = 'token_test';
    const machineKeySeed = new Uint8Array(32).fill(8);

    let observedAgentId: string | null = null;
    let observedArgs: string[] | null = null;
    let observedAttach: SessionAttachSecret | null = null;
    let observedChdir: string | null = null;

    await handleResumeCommand(['sess_integration_123'], {
      readCredentialsFn: async () => ({
        token,
        encryption: {
          type: 'dataKey',
          publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed),
          machineKey: machineKeySeed,
        },
      }),
      resolveAgentHandlerFn: async (agentId) => {
        observedAgentId = agentId;
        return async (context) => {
          observedArgs = context.args;
          const attach = await readSessionAttachFromEnv();
          expect(attach).not.toBeNull();
          observedAttach = attach;
        };
      },
      chdirFn: (nextDir) => {
        observedChdir = nextDir;
      },
    });

    expect(requestCount).toBe(1);
    expect(lastAuthHeader).toBe(`Bearer ${token}`);
    expect(observedChdir).toBe('/tmp/happier-resume-integration');
    expect(observedAgentId).toBe('claude');
    expect(observedArgs).toEqual([
      'claude',
      '--existing-session',
      'sess_integration_123',
      '--resume',
      'claude_vendor_session_1',
      '--started-by',
      'terminal',
    ]);
    if (!observedAttach) {
      throw new Error('Expected attach payload to be present');
    }
    expect(observedAttach).toEqual({ encryptionMode: 'e2ee', encryptionVariant: 'dataKey', encryptionKey: new Uint8Array(32).fill(3) });
    expect(process.env.HAPPIER_SESSION_ATTACH_FILE).toBeUndefined();
  });

  it.each(['accepts', 'rejects'] as const)('uses only the daemon when it %s the background resume', async (outcome) => {
    const { handleResumeCommand } = await import('./resume');
    callMachineRpc.mockImplementation(async ({ method }) => {
      if (method === RPC_METHODS.SPAWN_HAPPY_SESSION) {
        return outcome === 'accepts'
          ? { type: 'success', sessionId: 'sess_integration_123' }
          : { type: 'error', errorMessage: 'Test daemon rejected the resume' };
      }
      if (method === RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE) {
        return { status: 'success', sessionId: 'sess_integration_123' };
      }
      throw new Error(`Unexpected RPC: ${method}`);
    });
    const machineKeySeed = new Uint8Array(32).fill(8);
    const launchForeground = vi.fn(async () => async () => {});

    const args = outcome === 'accepts'
      ? ['sess_integration_123', '--background']
      : ['--background', 'sess_integration_123'];
    const resume = handleResumeCommand(args, {
      readCredentialsFn: async () => ({
        token: 'token_test',
        encryption: {
          type: 'dataKey',
          publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed),
          machineKey: machineKeySeed,
        },
      }),
      resolveAgentHandlerFn: launchForeground,
      chdirFn: () => {},
    });

    if (outcome === 'accepts') {
      await resume;
      expect(callMachineRpc).toHaveBeenCalledWith(expect.objectContaining({
        method: RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE,
      }));
    } else {
      await expect(resume).rejects.toThrow('Test daemon rejected the resume');
    }

    expect(callMachineRpc).toHaveBeenCalledWith(expect.objectContaining({
      machineId: 'resume-machine',
      method: RPC_METHODS.SPAWN_HAPPY_SESSION,
      request: expect.objectContaining({ type: 'resume-session', sessionId: 'sess_integration_123' }),
    }));
    expect(launchForeground).not.toHaveBeenCalled();
  });
});
