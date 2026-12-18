import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';

import { DEFAULT_CATALOG_AGENT_ID } from '@/backends/types';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import {
  bindApiSessionSocketMock,
  createApiSessionSocketStub,
  type ApiSessionSocketStub,
} from '@/testkit/backends/apiSessionSocketHarness';
import { deriveBoxPublicKeyFromSeed, sealEncryptedDataKeyEnvelopeV1, AIBackendProfileSchema, type AIBackendProfile } from '@happier-dev/protocol';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';
import { clearDaemonStateForTests, writeDaemonState } from '@/persistence';
import { createPendingFirstInput } from '@/daemon/spawn/pendingFirstInput';
import { SESSION_CREATE_USAGE } from './create/parseSessionCreateSpawnOptions';

const { mockIo } = vi.hoisted(() => ({
  mockIo: vi.fn(),
}));

vi.mock('socket.io-client', () => ({
  io: mockIo,
}));

describe('happier session create (integration)', () => {
  function expectSpawnFirstInput(
    body: Record<string, unknown> | null,
    backendTarget: Readonly<{ kind: 'builtInAgent'; agentId: string }>,
    text = 'Plan the refactor',
  ): void {
    const spawnNonce = typeof body?.spawnNonce === 'string' ? body.spawnNonce : '';
    expect(spawnNonce).not.toBe('');
    expect(body).toEqual(expect.objectContaining({
      directory: process.cwd(),
      backendTarget,
      spawnNonce,
      pendingFirstInput: createPendingFirstInput({ text, spawnNonce }),
    }));
    expect(body).not.toHaveProperty('initialPrompt');
  }

  const envKeys = [
    'HAPPIER_SERVER_URL',
    'HAPPIER_PUBLIC_SERVER_URL',
    'HAPPIER_LOCAL_SERVER_URL',
    'HAPPIER_WEBAPP_URL',
    'HAPPIER_ACTIVE_SERVER_ID',
    'HAPPIER_HOME_DIR',
    'HAPPIER_SESSION_ID',
    'HAPPIER_STACK_INVOKED_CWD',
    'HAPPIER_SESSION_REQUESTED_DIRECTORY',
    'HAPPIER_SESSION_SOCKET_CONNECT_TIMEOUT_MS',
  ] as const;
  let envScope = createEnvKeyScope(envKeys);
  let server: Server | null = null;
  let happyHomeDir = '';
  let machineKeySeed: Uint8Array;
  let observedInitialMessageRpc = false;
  let observedSpawnBody: Record<string, unknown> | null = null;
  let spawnCount = 0;
  let sessionGetAttempts = 0;
  let sessionGetNotFoundUntil = 0;
  let callerSessionGetAttempts = 0;
  let callerPermissionMode: 'default' | 'safe-yolo' | 'yolo' = 'yolo';
  let sessionSocket: ApiSessionSocketStub;
  let profiles: AIBackendProfile[];
  let settingsVersion: number;
  let connectedCodexProfile: boolean;

  beforeEach(async () => {
    profiles = [];
    settingsVersion = 1;
    connectedCodexProfile = false;
    happyHomeDir = await createTempDir('happier-cli-session-create-');

    const sessionId = 'sess_integration_create_123';
    machineKeySeed = new Uint8Array(32).fill(8);
    const recipientPublicKey = deriveBoxPublicKeyFromSeed(machineKeySeed);
    const dek = new Uint8Array(32).fill(3);
    const envelope = sealEncryptedDataKeyEnvelopeV1({
      dataKey: dek,
      recipientPublicKey,
      randomBytes: (length) => new Uint8Array(length).fill(5),
    });
    const { decodeBase64, decryptWithDataKey, encodeBase64, encryptWithDataKey } = await import('@/api/encryption');

    let metadataCiphertext = encodeBase64(
      encryptWithDataKey({ path: process.cwd(), host: 'spawn-host' }, dek),
      'base64',
    );
    let metadataVersion = 0;
    observedInitialMessageRpc = false;
    observedSpawnBody = null;
    spawnCount = 0;
    sessionGetAttempts = 0;
    sessionGetNotFoundUntil = 0;
    callerSessionGetAttempts = 0;
    callerPermissionMode = 'yolo';

    server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
      if (req.method === 'GET' && url.pathname === '/v2/account/settings') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ version: settingsVersion, content: { t: 'plain', v: { profiles } } }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/v1/features') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ features: { connectedServices: { enabled: true } }, capabilities: {} }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/v1/account/profile') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({
          id: 'acct_session_create',
          connectedServicesV2: connectedCodexProfile
            ? [{ serviceId: 'openai-codex', profiles: [{ profileId: 'work-auth', status: 'connected' }] }]
            : [],
        }));
        return;
      }

      if (req.method === 'POST' && url.pathname === `/spawn-session`) {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(Buffer.from(c));
        observedSpawnBody = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        spawnCount += 1;

        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ success: true, sessionId }));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/spawn-session/resolve') {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const { spawnNonce } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(typeof spawnNonce === 'string' && spawnNonce === observedSpawnBody?.spawnNonce
          ? { success: true, status: 'success', sessionId }
          : { success: true, status: 'not_found' }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/v2/sessions/sess_integration_caller_123') {
        callerSessionGetAttempts += 1;
        const callerMetadataCiphertext = encodeBase64(
          encryptWithDataKey({
            path: process.cwd(),
            host: 'spawn-host',
            permissionMode: callerPermissionMode,
            permissionModeUpdatedAt: 10,
          }, dek),
          'base64',
        );
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({
          session: {
            id: 'sess_integration_caller_123',
            seq: 1,
            createdAt: 1,
            updatedAt: 2,
            active: true,
            activeAt: 2,
            archivedAt: null,
            metadata: callerMetadataCiphertext,
            metadataVersion: 0,
            agentState: null,
            agentStateVersion: 0,
            pendingCount: 0,
            pendingVersion: 0,
            dataEncryptionKey: encodeBase64(envelope, 'base64'),
            share: null,
          },
        }));
        return;
      }

      if (req.method === 'GET' && url.pathname === `/v2/sessions/${sessionId}`) {
        sessionGetAttempts += 1;
        if (sessionGetAttempts <= sessionGetNotFoundUntil) {
          res.statusCode = 404;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ error: 'Not found', path: url.pathname, message: 'Not found' }));
          return;
        }
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            session: {
              id: sessionId,
              seq: 1,
              createdAt: 1,
              updatedAt: 2,
              active: true,
              activeAt: 2,
              archivedAt: null,
              metadata: metadataCiphertext,
              metadataVersion,
              agentState: null,
              agentStateVersion: 0,
              pendingCount: 0,
              pendingVersion: 0,
              dataEncryptionKey: encodeBase64(envelope, 'base64'),
              share: null,
            }
          }),
        );
        return;
      }

      if (req.method === 'PATCH' && url.pathname === `/v2/sessions/${sessionId}`) {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(Buffer.from(c));
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          metadata?: { ciphertext?: unknown; expectedVersion?: unknown };
        };
        const metadata = body.metadata;
        if (!metadata || typeof metadata.ciphertext !== 'string' || metadata.expectedVersion !== metadataVersion) {
          res.statusCode = 200;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({
            success: false,
            error: 'version-mismatch',
            metadata: { version: metadataVersion, value: metadataCiphertext },
          }));
          return;
        }

        const decrypted = decryptWithDataKey(decodeBase64(metadata.ciphertext, 'base64'), dek);
        expect(decrypted?.summary?.text).toBe('My Title');
        expect(decrypted?.tag).toBe('MyTag');
        metadataCiphertext = metadata.ciphertext;
        metadataVersion += 1;
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ success: true, metadata: { version: metadataVersion } }));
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
      throw new Error('Failed to resolve session control integration test server address');
    }

    process.env.HAPPIER_SERVER_URL = `http://127.0.0.1:${address.port}`;
    process.env.HAPPIER_WEBAPP_URL = 'http://127.0.0.1:3000';
    process.env.HAPPIER_HOME_DIR = happyHomeDir;
    envScope.patch({
      HAPPIER_PUBLIC_SERVER_URL: undefined,
      HAPPIER_LOCAL_SERVER_URL: undefined,
      HAPPIER_ACTIVE_SERVER_ID: undefined,
      HAPPIER_STACK_INVOKED_CWD: undefined,
      HAPPIER_SESSION_REQUESTED_DIRECTORY: undefined,
    });

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();

    writeDaemonState({
      pid: process.pid,
      httpPort: address.port,
      startedAt: Date.now(),
      startedWithCliVersion: 'test',
      controlToken: 'test-token',
    });

    sessionSocket = createApiSessionSocketStub({
      emit: async (event: string, args: unknown[]) => {
        if (event === 'update-metadata') {
          const [data, callback] = args as [any, ((value: unknown) => void) | undefined];
          const decrypted = decryptWithDataKey(decodeBase64(String(data?.metadata ?? ''), 'base64'), dek);
          expect(decrypted?.summary?.text).toBe('My Title');
          expect(decrypted?.tag).toBe('MyTag');
          metadataCiphertext = String(data.metadata);
          metadataVersion = 1;
          callback?.({ result: 'success', version: metadataVersion, metadata: metadataCiphertext });
          return;
        }

        if (event === SOCKET_RPC_EVENTS.CALL) {
          const [, callback] = args as [any, ((value: unknown) => void) | undefined];
          observedInitialMessageRpc = true;
          callback?.({ ok: true });
          return;
        }

        if (event === 'message') {
          const [, callback] = args as [any, ((value: unknown) => void) | undefined];
          callback?.({ ok: true, id: 'm1', seq: 1, localId: 'local-1' });
          return;
        }
      },
    });
    bindApiSessionSocketMock(mockIo, sessionSocket);
  });

  afterEach(async () => {
    await clearDaemonStateForTests();
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => (error ? reject(error) : resolve()));
      });
    }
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

  it.each([
    { defaultBackendTargetKey: 'agent:codex', explicit: [], expected: { kind: 'builtInAgent', agentId: 'codex' } },
    { defaultBackendTargetKey: 'acpBackend:review-bot', explicit: [], expected: { kind: 'configuredAcpBackend', backendId: 'review-bot' } },
    { defaultBackendTargetKey: 'acpBackend:review-bot', explicit: ['--backend', 'agent:claude'], expected: { kind: 'builtInAgent', agentId: 'claude' } },
  ])('uses the profile target through real spawn transport ($defaultBackendTargetKey, explicit=$explicit)', async ({ defaultBackendTargetKey, explicit, expected }) => {
    profiles = [AIBackendProfileSchema.parse({ id: 'work', name: 'Work profile', defaultBackendTargetKey })];
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['create', '--launch-profile', 'WORK PROFILE', ...explicit, '--json'], {
        readCredentialsFn: async () => ({ token: 'token_test', encryption: {
          type: 'dataKey', publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed), machineKey: machineKeySeed,
        } }),
      });
      expect(output.json()).toMatchObject({ ok: true, kind: 'session_create' });
      expect(observedSpawnBody).toMatchObject({ backendTarget: expected, profileId: 'work' });
    } finally {
      output.restore();
    }
  });

  it.each([
    { profileIds: [], message: 'Unknown profile' },
    { profileIds: ['work-1', 'work-2'], message: 'Ambiguous profile name' },
  ])('refuses an unresolved profile name before dispatching a spawn ($message)', async ({ profileIds, message }) => {
    profiles = profileIds.map(id => AIBackendProfileSchema.parse({ id, name: 'Work' }));
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['create', '--backend', 'claude', '--launch-profile', 'Work', '--json'], {
        readCredentialsFn: async () => ({ token: 'token_test', encryption: {
          type: 'dataKey', publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed), machineKey: machineKeySeed,
        } }),
      });
      expect(output.json()).toMatchObject({
        ok: false, kind: 'session_create', error: { code: 'invalid_arguments', message: expect.stringContaining(message) },
      });
      expect(observedSpawnBody).toBeNull();
    } finally {
      output.restore();
    }
  });

  it('uses the refreshed account settings when a profile is added after the cache is populated', async () => {
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleJsonOutput();
    const deps = {
      readCredentialsFn: async () => ({ token: 'token_test', encryption: {
        type: 'dataKey' as const, publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed), machineKey: machineKeySeed,
      } }),
    };
    try {
      await handleSessionCommand(['create', '--json'], deps);
      expect(output.json()).toMatchObject({ ok: true, kind: 'session_create' });
      output.logs.length = 0;
      profiles = [AIBackendProfileSchema.parse({ id: 'new-work', name: 'New work profile' })];
      settingsVersion += 1;

      await handleSessionCommand(['create', '--launch-profile', 'New work profile', '--json'], deps);
      expect(output.json()).toMatchObject({ ok: true, kind: 'session_create' });
      expect(observedSpawnBody).toMatchObject({ profileId: 'new-work' });
    } finally {
      output.restore();
    }
  });

  it('recovers a previous spawn attempt after its original profile and auth selections change', async () => {
    profiles = [AIBackendProfileSchema.parse({ id: 'work', name: 'Old profile name', defaultBackendTargetKey: 'agent:codex' })];
    connectedCodexProfile = true;
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleJsonOutput();
    const deps = {
      readCredentialsFn: async () => ({ token: 'token_test', encryption: {
        type: 'dataKey' as const, publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed), machineKey: machineKeySeed,
      } }),
    };
    const argv = [
      'create', '--launch-profile', 'Old profile name', '--auth', 'cs:openai-codex:profile:work-auth',
      '--spawn-attempt-id', 'profile-attempt', '--json',
    ];
    try {
      await handleSessionCommand(argv, deps);
      expect(output.json()).toMatchObject({ ok: true, kind: 'session_create' });
      expect(observedSpawnBody).toMatchObject({
        profileId: 'work',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        connectedServices: { bindingsByServiceId: { 'openai-codex': { source: 'connected', profileId: 'work-auth' } } },
      });
      output.logs.length = 0;
      profiles = [AIBackendProfileSchema.parse({ id: 'work', name: 'Renamed profile' })];
      settingsVersion += 1;
      connectedCodexProfile = false;

      await handleSessionCommand([...argv, '--resume-spawn-attempt'], deps);
      expect(output.json()).toMatchObject({
        ok: true, kind: 'session_create', data: { session: { id: 'sess_integration_create_123' } },
      });
      expect(spawnCount).toBe(1);
    } finally {
      output.restore();
    }
  });

  it('returns a session_create JSON envelope and marks created=true when tag does not exist', async () => {
    const { handleSessionCommand } = await import('./index');
    envScope.patch({ HAPPIER_SESSION_ID: 'sess_integration_caller_123' });

    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand([
        'create',
        '--tag', 'MyTag',
        '--title', 'My Title',
        '--prompt', 'Plan the refactor',
        '--permission-mode', 'yolo',
        '--json',
      ], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed),
            machineKey: machineKeySeed,
          },
        }),
      });

      const parsed = output.json();
      expect(parsed.v).toBe(1);
      expect(parsed.ok, JSON.stringify(parsed)).toBe(true);
      expect(parsed.kind).toBe('session_create');
      expect(parsed.data?.created).toBe(true);
      expect(parsed.data?.session?.id).toBe('sess_integration_create_123');
      expect(parsed.data?.session?.tag).toBe('MyTag');
      expect(parsed.data?.session?.title).toBe('My Title');
      expect(parsed.data?.session?.active).toBe(true);
      expect(parsed.data?.session?.encryption?.type).toBe('dataKey');
      // The explicit title rides with the first input so the runner seeds it before the first turn.
      expectSpawnFirstInput(observedSpawnBody, {
        kind: 'builtInAgent',
        agentId: DEFAULT_CATALOG_AGENT_ID,
      }, 'TITLE: My Title\nPlan the refactor');
      expect(observedSpawnBody).toEqual(expect.objectContaining({ permissionMode: 'yolo' }));
      expect(callerSessionGetAttempts).toBeGreaterThan(0);
      expect(observedInitialMessageRpc).toBe(false);
    } finally {
      output.restore();
    }
  });

  it('treats ambient session permission as an inherited default, not direct-CLI authority', async () => {
    const { handleSessionCommand } = await import('./index');
    envScope.patch({ HAPPIER_SESSION_ID: 'sess_integration_caller_123' });
    callerPermissionMode = 'safe-yolo';
    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand([
        'create',
        '--permission-mode', 'yolo',
        '--json',
      ], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed),
            machineKey: machineKeySeed,
          },
        }),
      });

      expect(output.json()).toMatchObject({
        v: 1,
        ok: true,
        kind: 'session_create',
        data: { created: true },
      });
      expect(callerSessionGetAttempts).toBeGreaterThan(0);
      expect(observedSpawnBody).toEqual(expect.objectContaining({ permissionMode: 'yolo' }));
    } finally {
      output.restore();
    }
  });

  it('retries fetching the spawned session until it becomes visible on the server', async () => {
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleJsonOutput();
    sessionGetNotFoundUntil = 1;

    try {
      await handleSessionCommand(['create', '--tag', 'MyTag', '--title', 'My Title', '--prompt', 'Plan the refactor', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed),
            machineKey: machineKeySeed,
          },
        }),
      });

      const parsed = output.json();
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('session_create');
      expect(parsed.data?.session?.id).toBe('sess_integration_create_123');
      expect(sessionGetAttempts).toBeGreaterThan(1);
    } finally {
      output.restore();
    }
  });

  it('returns success when create-time title metadata falls back after a session socket connect timeout', async () => {
    const { handleSessionCommand } = await import('./index');
    envScope.patch({ HAPPIER_SESSION_SOCKET_CONNECT_TIMEOUT_MS: '1' });
    sessionSocket.connect.mockImplementation(() => sessionSocket);

    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(['create', '--tag', 'MyTag', '--title', 'My Title', '--prompt', 'Plan the refactor', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed),
            machineKey: machineKeySeed,
          },
        }),
      });

      const parsed = output.json();
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('session_create');
      expect(parsed.data?.session?.id).toBe('sess_integration_create_123');
      expect(parsed.data?.session?.tag).toBe('MyTag');
      expect(parsed.data?.session?.title).toBe('My Title');
      expect(sessionSocket.connect).toHaveBeenCalled();
    } finally {
      output.restore();
    }
  });

  it('accepts --message as an alias for the initial prompt', async () => {
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(['create', '--tag', 'MyTag', '--title', 'My Title', '--message', 'Plan the refactor', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed),
            machineKey: machineKeySeed,
          },
        }),
      });

      const parsed = output.json();
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('session_create');
      // The explicit title rides with the first input so the runner seeds it before the first turn.
      expectSpawnFirstInput(observedSpawnBody, {
        kind: 'builtInAgent',
        agentId: DEFAULT_CATALOG_AGENT_ID,
      }, 'TITLE: My Title\nPlan the refactor');
      expect(observedInitialMessageRpc).toBe(false);
    } finally {
      output.restore();
    }
  });

  it('accepts --agent as a single-target alias for the spawned backend target', async () => {
    const { handleSessionCommand } = await import('./index');

    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(['create', '--agent', 'codex', '--prompt', 'Plan the refactor', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed),
            machineKey: machineKeySeed,
          },
        }),
      });

      const parsed = output.json();
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('session_create');
      expectSpawnFirstInput(observedSpawnBody, { kind: 'builtInAgent', agentId: 'codex' });
    } finally {
      output.restore();
    }
  });

  it('accepts legacy --no-load-existing flag (ignored)', async () => {
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(['create', '--tag', 'MyTag', '--title', 'My Title', '--no-load-existing', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed),
            machineKey: machineKeySeed,
          },
        }),
      });

      const parsed = output.json();
      expect(parsed.ok).toBe(true);
      expect(parsed.kind).toBe('session_create');
      expect(observedSpawnBody).toEqual(expect.objectContaining({
        directory: process.cwd(),
        backendTarget: { kind: 'builtInAgent', agentId: DEFAULT_CATALOG_AGENT_ID },
        spawnNonce: expect.any(String),
      }));
    } finally {
      output.restore();
    }
  });

  it('rejects multi-backend csv input for the single-target create wrapper', async () => {
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleJsonOutput();

    try {
      await handleSessionCommand(['create', '--backend', 'claude,codex', '--json'], {
        readCredentialsFn: async () => ({
          token: 'token_test',
          encryption: {
            type: 'dataKey',
            publicKey: deriveBoxPublicKeyFromSeed(machineKeySeed),
            machineKey: machineKeySeed,
          },
        }),
      });

      const parsed = output.json();
      expect(parsed.ok).toBe(false);
      expect(parsed.kind).toBe('session_create');
      expect(parsed.error?.code).toBe('invalid_arguments');
      expect(parsed.error?.message).toBe(`Usage: ${SESSION_CREATE_USAGE}`);
    } finally {
      output.restore();
    }
  });
});
