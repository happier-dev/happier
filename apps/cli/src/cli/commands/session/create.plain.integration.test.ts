import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import {
  bindApiSessionSocketMock,
  createAvailableSessionSpawnMachineSnapshot,
  createApiSessionSocketStub,
} from '@/testkit/backends/apiSessionSocketHarness';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';
import { clearDaemonStateForTestTeardown, writeDaemonState } from '@/persistence';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

const { mockIo } = vi.hoisted(() => ({
  mockIo: vi.fn(),
}));

vi.mock('socket.io-client', () => ({
  io: mockIo,
}));

describe('happier session create --auth on an unencrypted Account (integration)', () => {
  const envKeys = ['HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_HOME_DIR'] as const;
  let envScope = createEnvKeyScope(envKeys);
  let server: Server | null = null;
  let happyHomeDir = '';
  let observedHttpRequests: string[] = [];
  let observedRpcMethods: string[] = [];
  let ambiguousConnectedSelector = false;
  const accountId = 'selector-transport-account';
  // The real creation owner requires an Account-scoped retry namespace.
  const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 1,
    provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
  const codexService = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
  const codexServiceKey = `${codexService.pluginId}/${codexService.localId}`;
  const inventoryPaths = [
    '/v1/account/entity-rows/connected-metadata/presentation',
    '/v1/account/entity-rows/connected-metadata/acknowledgements',
  ];
  // Only these reads are the search for a saved account; the start reads the others anyway.
  const inventoryRequests = () => observedHttpRequests.filter(request => inventoryPaths.some(path => request === `GET ${path}`));
  const expectedInventoryRequests = () => inventoryPaths.map(path => `GET ${path}`).sort();
  const spawnRequests = () => observedRpcMethods.filter(method => (
    method === `machine_integration:${RPC_METHODS.SPAWN_HAPPY_SESSION}`
    || method === `machine_integration:${RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE}`
  ));

  beforeEach(async () => {
    happyHomeDir = await createTempDir('happier-cli-session-create-plain-');
    observedHttpRequests = [];
    observedRpcMethods = [];
    ambiguousConnectedSelector = false;
    resetActiveAccountSettingsSnapshotForTests();

    server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
      observedHttpRequests.push(`${req.method} ${url.pathname}`);

      // Only the Home transport is substituted: the CLI inventory Action,
      // catalog readers, schema projections and selector remain real.
      if (req.method === 'GET' && url.pathname === '/v1/account/profile') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(AccountProfileSchema.parse({
          id: accountId,
          connectedAccountsV4: [{
            ref: { service: codexService, accountId: ambiguousConnectedSelector ? 'codex-pool' : 'codex1' },
            status: 'connected', authenticationModeId: 'oauth', kind: 'oauth',
            revisionSemantics: 'legacy_unfenced', credentialRevision: null,
            configurationReady: true, configurationRevision: null, scopes: [],
          }],
          connectedAccountGroupsV4: [{
            v: 1, ref: { service: codexService, groupId: 'codex-pool' },
            incarnation: 'selector-group', displayName: 'Codex pool',
            policy: { autoSwitch: false }, activeConnectedAccountId: 'codex1',
            generation: 1, runtimeStateRevision: 0, state: {}, createdAt: 1, updatedAt: 1,
            members: [{ v: 1, connectedAccountId: 'codex1', priority: 100, enabled: true,
              state: {}, createdAt: 1, updatedAt: 1 }],
          }],
        })));
        return;
      }

      if (req.method === 'GET' && inventoryPaths.includes(url.pathname)) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, entries: [] } } }));
        return;
      }

      if (req.method === 'GET' && url.pathname.startsWith('/v1/features')) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: 'srv_create_plain' } } }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/v2/account/settings') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ version: 1, content: { t: 'plain', v: {} } }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/v2/account/settings/history') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ snapshots: [] }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/v1/account/encryption') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ mode: 'plain', updatedAt: 1 }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/v1/machines/machine_integration') {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ machine: {
          ...createAvailableSessionSpawnMachineSnapshot('machine_integration'), active: true, kind: 'persistent',
          access: { custodian: { accountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
        } }));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/v2/sessions/lookup-by-tags') {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ sessions: [] }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/v1/account/encryption/currentness') {
        res.statusCode = 200;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({
          mode: 'plain',
          version: 1,
          signingKeyFingerprint: null,
          contentKeyFingerprint: null,
          updatedAt: 1,
        }));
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

    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();

    writeDaemonState({
      pid: process.pid,
      httpPort: address.port,
      startedAt: Date.now(),
      startedWithCliVersion: 'test',
      controlToken: 'test-token',
    });

    const socket = createApiSessionSocketStub({
      emit: (event: string, args: unknown[]) => {
        const call = args[0];
        if (event === SOCKET_RPC_EVENTS.CALL && call && typeof call === 'object' && 'method' in call && typeof call.method === 'string') {
          observedRpcMethods.push(call.method);
        }
      },
    });
    bindApiSessionSocketMock(mockIo, socket);
  });

  afterEach(async () => {
    resetActiveAccountSettingsSnapshotForTests();
    await clearDaemonStateForTestTeardown();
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

  async function createWithAuth(auth: string) {
    const { handleSessionCommand } = await import('./index');
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand(['create', '--machine-id', 'machine_integration', '--agent', 'codex', '--auth', auth, '--json'], {
        readCredentialsFn: async () => ({ token, encryption: null, credentialProvenance: 'stored_session' }),
      });
      return output.json();
    } finally {
      output.restore();
    }
  }

  it('retains shorthand ambiguity without dispatching a spawn', async () => {
    ambiguousConnectedSelector = true;
    const parsed = await createWithAuth('cs:codex-pool');
    expect(parsed.ok).toBe(false);
    expect(parsed.error?.message).toContain(`connected_service_auth_ambiguous:cs:${codexServiceKey}:profile:codex-pool,cs:${codexServiceKey}:group:codex-pool`);
    expect(inventoryRequests().sort()).toEqual(expectedInventoryRequests());
    expect(spawnRequests()).toEqual([]);
  });

  it('refuses an unsupported qualified service without inventory or spawn transport', async () => {
    const parsed = await createWithAuth('cs:unsupported-service:group:codex-pool');
    expect(parsed.ok).toBe(false);
    expect(parsed.error?.message).toContain('connected_service_auth_not_found');
    expect(inventoryRequests()).toEqual([]);
    expect(spawnRequests()).toEqual([]);
  });
});
