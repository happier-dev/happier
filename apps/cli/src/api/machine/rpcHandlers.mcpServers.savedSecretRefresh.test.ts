import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { accountSettingsParse, FeaturesResponseSchema, formatSharedSavedSecretRefV1, sealAccountScopedBlobCiphertext,
  sealEncryptedDataKeyEnvelopeV1, sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DaemonMcpServersTestResponseSchema } from '@happier-dev/protocol/mcp/servers/daemonRpcV1';

import { bootstrapAccountSettingsContext, resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { resolveAccountSettingsCachePath } from '@/settings/accountSettings/accountSettingsCache';
import type { StoredCredentials } from '@/persistence';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerMachineMcpServersRpcHandlers } from './rpcHandlers.mcpServers';
import { createMcpOwnerRpcContext, MCP_TEST_HOME_ID } from './mcpServers.testkit';
import { createEnvKeyScope } from '@/testkit/env/envScope';

const randomBytes = (length: number) => new Uint8Array(length).fill(11);
// A real MCP process advertises a tool only if fresh secret material reached it.
const fixture = String.raw`
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  if (request.id === undefined) return;
  const result = request.method === 'initialize' ? {
    protocolVersion: request.params.protocolVersion, capabilities: { tools: {} },
    serverInfo: { name: 'saved-secret-fixture', version: '1.0.0' }
  } : { tools: process.env.API_KEY === 'newly-saved-private-value'
    ? [{ name: 'fresh_secret_received', inputSchema: { type: 'object' } }] : [] };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n');
});
`;

describe('rpcHandlers.mcpServers (saved secret refresh)', () => {
  const sourceEnvironment = createEnvKeyScope(['HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT']);
  beforeEach(() => { resetInMemoryAccountSettingsContextForTests();
    sourceEnvironment.patch({ HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1' }); });
  afterEach(() => { vi.restoreAllMocks(); resetInMemoryAccountSettingsContextForTests(); sourceEnvironment.restore(); });

  it.each(['plain', 'e2ee'] as const)('tests a draft with a %s secret saved after this computer read the Account', async mode => {
    const secret = new Uint8Array(32).fill(7);
    const credentials: StoredCredentials = { token: `saved-secret-${mode}`, encryption:
      mode === 'plain' ? null : { type: 'legacy', secret } };
    const settings = accountSettingsParse({});
    const settingsContent = mode === 'plain'
      ? { t: 'plain' as const, v: settings }
      : { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings',
        material: { type: 'legacy', secret }, payload: settings, randomBytes }) };
    const content = { v: 1 as const, name: 'New token', kind: 'apiKey' as const, value: 'newly-saved-private-value' };
    const resourceId = 'new-secret';
    const ref = formatSharedSavedSecretRefV1(resourceId);
    const resourceDataKey = new Uint8Array(32).fill(5);
    const resource = { resourceId, encryptionMode: mode,
      entry: { ref, source: 'shared_resource', relationship: 'owner', name: 'New token', kind: 'apiKey', ownerAccountId: 'owner',
        revision: 1, materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
      storedContent: mode === 'plain' ? sealSavedSecretResourceStoredContentV1({ resourceId, mode, content })
        : sealSavedSecretResourceStoredContentV1({ resourceId, mode, content, resourceDataKey, randomBytes }),
      recipientEnvelope: mode === 'plain' ? null : {
        encryptedDataKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'saved-secret', suite: 'legacy', dataKey: resourceDataKey,
          recipientPublicKey: tweetnacl.box.keyPair.fromSecretKey(resolveAccountContentSecretKey({ type: 'legacy', secret })).publicKey,
          randomBytes })).toString('base64'),
        recipientContentPublicKeyFingerprint: createAccountScopedCryptoMaterialSnapshotV1({
          accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret } }).contentPublicKeyFingerprint,
      } };
    const resources: unknown[] = [];
    // Only the Home's HTTP answers are substituted; the catalog refresh, decryption, materialization and probing stay real.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(FeaturesResponseSchema.parse({
      features: { sharing: { enabled: true, savedSecrets: { enabled: true } }, encryption: { plaintextStorage: { enabled: true } } },
    })), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources } };
      if (path === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 0 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode, version: 0, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 0 } };
      if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content: settingsContent } };
      throw new Error(`Unexpected MCP test HTTP path: ${path}`);
    });
    const bootstrap: typeof bootstrapAccountSettingsContext = input => bootstrapAccountSettingsContext({ ...input,
      honorAccountSettingsModeEnv: false, deps: { resolveCachePath: resolveAccountSettingsCachePath,
        readCache: async () => null, writeCache: async () => undefined,
        fetchFromServer: async () => ({ settingsVersion: 1, settingsContent }),
      } });
    await bootstrap({ credentials, mode: 'blocking', refresh: 'force' });
    resources.push(resource);
    const rpcHandlerManager = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain' });
    registerMachineMcpServersRpcHandlers({ rpcHandlerManager: { registerHandler(method, handler) {
      rpcHandlerManager.registerHandler(method, (raw, context) => handler(raw, createMcpOwnerRpcContext(context)));
    } } as Pick<RpcHandlerManager, 'registerHandler'> as RpcHandlerManager,
      deps: { hostHomeServerIdentityId: MCP_TEST_HOME_ID, readCredentials: async () => credentials, bootstrapAccountSettingsContext: bootstrap } });
    const result = DaemonMcpServersTestResponseSchema.parse(await rpcHandlerManager.invokeLocal(RPC_METHODS.DAEMON_MCP_SERVERS_TEST, {
      t: 'draft', machineId: 'machine', directory: tmpdir(), server: {
        id: 'draft', name: 'saved_secret_fixture', transport: 'stdio',
        stdio: { command: process.execPath, args: ['-e', fixture] },
        env: { API_KEY: { t: 'savedSecret', secretId: ref } }, createdAt: 1, updatedAt: 1,
      }, binding: null,
    }));
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, toolCount: 1,
      toolNamesSample: ['fresh_secret_received'] });
    expect(JSON.stringify(result)).not.toContain('newly-saved-private-value');
  });
});
