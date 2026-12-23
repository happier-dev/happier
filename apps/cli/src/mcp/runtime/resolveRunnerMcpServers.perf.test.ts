import { afterEach, describe, expect, it, vi } from 'vitest';
import { chmod, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { codeModeStdioServer, createCodeModePermissionFixture, openCodeModeMcpFixture } from './codeModeMcp.testkit';
import { connectSessionMcpClient } from './sessionMcpLocalClient';
import { startBridgeRequestAuth, startTestMcpHttpServer } from '../bridges/remoteMcpBridge.testkit';
import type { PluginMcpPreparation } from './pluginMcpPort';
import { resolveRunnerMcpServers } from './resolveRunnerMcpServers';
import { accountSettingsParse, FeaturesResponseSchema } from '@happier-dev/protocol';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { clearActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot, type ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

const capabilityResolutionCounts = vi.hoisted(() => ({ calls: 0 }));
const refreshHook = vi.hoisted(() => ({
  beforeRefresh: null as null | (() => Promise<void>),
  calls: 0,
}));

vi.mock('../servers/resolveSessionCapabilitiesForDirectory', async importOriginal => {
  const actual = await importOriginal<typeof import('../servers/resolveSessionCapabilitiesForDirectory')>();
  return {
    ...actual,
    resolveSessionCapabilitiesForDirectory: ((...args: Parameters<typeof actual.resolveSessionCapabilitiesForDirectory>) => {
      capabilityResolutionCounts.calls += 1;
      return actual.resolveSessionCapabilitiesForDirectory(...args);
    }) as typeof actual.resolveSessionCapabilitiesForDirectory,
  };
});

vi.mock('@/settings/secrets/hydrateSavedSecretCatalog', async importOriginal => {
  const actual = await importOriginal<typeof import('@/settings/secrets/hydrateSavedSecretCatalog')>();
  return {
    ...actual,
    refreshSavedSecretCatalogAdmissionForOperation: (async (...args: Parameters<typeof actual.refreshSavedSecretCatalogAdmissionForOperation>) => {
      refreshHook.calls += 1;
      if (refreshHook.beforeRefresh) await refreshHook.beforeRefresh();
      return actual.refreshSavedSecretCatalogAdmissionForOperation(...args);
    }) as typeof actual.refreshSavedSecretCatalogAdmissionForOperation,
  };
});

afterEach(() => {
  capabilityResolutionCounts.calls = 0;
  refreshHook.calls = 0;
  refreshHook.beforeRefresh = null;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('resolveRunnerMcpServers startup cost contracts (CM-B1 / CM-B2)', () => {
  it('CM-B2: does not re-run resolveSessionCapabilitiesForDirectory when native discovery finds colliding names', async () => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const discoverNativeServers = vi.fn(async () => [{
      provider: 'claude' as const,
      name: 'records',
      transport: 'stdio' as const,
      stdio: { command: 'native-records', args: [] },
      envKeys: [],
      enabled: true,
      loadedInHappierSessions: true,
      source: { kind: 'user' as const, path: '/fixture/native.json' },
    }]);
    const preparation: PluginMcpPreparation = {
      preparationId: 'prep-1',
      items: [],
      discoverNativeServers,
      materialize: async servers => servers.map(server => ({ name: server.name, transport: server.transport })),
      dispose: async () => undefined,
    };
    const fixture = await openCodeModeMcpFixture({
      featureEnabled: false,
      servers: [codeModeStdioServer('records', ['count'])],
      profile: { agentId: 'claude', agentAcceptsUserMcp: true },
      session: {
        getPluginMcpPort: () => ({
          prepare: async () => preparation,
        }),
      },
    });
    try {
      expect(discoverNativeServers).toHaveBeenCalledTimes(1);
      // Must NOT re-run full resolveSessionCapabilitiesForDirectory (realpathSync + reach)
      // when native discovery returns colliding server names.
      expect(capabilityResolutionCounts.calls).toBe(1);
      // Colliding wire name must still be disambiguated!
      expect(Object.keys(fixture.profile.mcpServers)).not.toContain('records');
      expect(Object.keys(fixture.profile.mcpServers).some(name => name.includes('records'))).toBe(true);
    } finally {
      await fixture.close();
    }
  });

  it('CM-B1: defers OAuth requestAuthPort.open for non-strict on_demand servers until first call and retires on close', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-cm-b1-oauth-'));
    await chmod(root, 0o700);
    const rootA = await mkdtemp(join(root, 'a-'));
    const rootB = await mkdtemp(join(root, 'b-'));
    await chmod(rootA, 0o700);
    await chmod(rootB, 0o700);
    const tls = await createEphemeralTlsServerFixture();
    const previousCa = getCACertificates('default');
    setDefaultCACertificates([...previousCa, await readFile(tls.caCertificatePath, 'utf8')]);
    const remoteA = await startTestMcpHttpServer(() => true, tls, () => ({
      content: [{ type: 'text', text: 'ok-a' }],
    }));
    const remoteB = await startTestMcpHttpServer(() => true, tls, () => ({
      content: [{ type: 'text', text: 'ok-b' }],
    }));
    const authA = await startBridgeRequestAuth(rootA, remoteA.url, { 'x-secret-a': 'secret-a-value' });
    const authB = await startBridgeRequestAuth(rootB, remoteB.url, { 'x-secret-b': 'secret-b-value' });
    const openedIds: Array<{ serverId: string; materializationId: string }> = [];
    const closedIds: string[] = [];
    const requestAuthOpen = vi.fn(async (req: { serverId: string; resource: string; materializationId: string }) => {
      openedIds.push({ serverId: req.serverId, materializationId: req.materializationId });
      return req.serverId === 'oauth_a'
        ? { capabilityFile: authA.capabilityFile, resource: remoteA.url }
        : { capabilityFile: authB.capabilityFile, resource: remoteB.url };
    });
    const requestAuthClose = vi.fn(async (req: { materializationId: string }) => {
      closedIds.push(req.materializationId);
    });
    const { permission, getActiveTurnAdmissionWitness } = createCodeModePermissionFixture();
    const fixture = await openCodeModeMcpFixture({
      featureEnabled: true,
      servers: [
        {
          id: 'oauth_a', name: 'oauth_a', transport: 'http',
          remote: { url: remoteA.url, headers: {}, auth: { kind: 'oauth' } },
          env: {}, createdAt: 1, updatedAt: 1,
          tools: { default: 'allow_all', overrides: {}, loading: 'on_demand' },
        },
        {
          id: 'oauth_b', name: 'oauth_b', transport: 'http',
          remote: { url: remoteB.url, headers: {}, auth: { kind: 'oauth' } },
          env: {}, createdAt: 1, updatedAt: 1,
          tools: { default: 'allow_all', overrides: {}, loading: 'on_demand' },
        },
      ],
      profile: { mcpPermissionHandler: permission },
      session: {
        getActiveTurnAdmissionWitness,
        getMcpRequestAuthPort: () => ({ open: requestAuthOpen, close: requestAuthClose }),
      },
    });
    const connection = await connectSessionMcpClient(fixture.profile.sessionMcpContext!);
    try {
      // K -> 0 eager requestAuthPort.open calls at startup for unused on_demand OAuth servers!
      expect(requestAuthOpen).toHaveBeenCalledTimes(0);
      expect(fixture.profile.codeMode?.onDemandServers).toEqual(['oauth_a', 'oauth_b']);

      // First call to oauth_a opens ONLY oauth_a's request-auth capability lazily.
      const res = await connection.client.callTool({
        name: 'tools_call',
        arguments: { source: 'oauth_a', tool: 'echo', args: { text: 'hi' } },
      });
      expect(res.structuredContent).toMatchObject({ ok: true });
      expect(requestAuthOpen).toHaveBeenCalledTimes(1);
      expect(openedIds.map(item => item.serverId)).toEqual(['oauth_a']);
    } finally {
      await connection.close();
      await fixture.close();
      await permission.reset();
      await authA.stop();
      await authB.stop();
      remoteA.stop();
      remoteB.stop();
      setDefaultCACertificates(previousCa);
      await tls.cleanup();
      await rm(root, { recursive: true, force: true });
    }
    // Closing the session retires the lazily opened capability exactly once.
    expect(requestAuthClose).toHaveBeenCalledTimes(1);
    expect(closedIds).toEqual([openedIds[0]!.materializationId]);
  });

  it('CM-B1: defers temp launcher file creation for non-strict on_demand stdio servers until first call and cleans up on close', async () => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const launcherTmpDir = await mkdtemp(join(tmpdir(), 'happier-cm-b1-stdio-'));
    await chmod(launcherTmpDir, 0o700);
    const { permission, getActiveTurnAdmissionWitness } = createCodeModePermissionFixture();
    const fixture = await openCodeModeMcpFixture({
      featureEnabled: true,
      servers: [
        {
          ...codeModeStdioServer('stdio_a', ['ping']),
          env: { CUSTOM_FLAG: { t: 'literal', v: 'alpha' } },
          tools: { default: 'allow_all', overrides: {}, loading: 'on_demand' },
        },
        {
          ...codeModeStdioServer('stdio_b', ['pong']),
          env: { CUSTOM_FLAG: { t: 'literal', v: 'beta' } },
          tools: { default: 'allow_all', overrides: {}, loading: 'on_demand' },
        },
      ],
      profile: { mcpPermissionHandler: permission, tmpDir: launcherTmpDir },
      session: { getActiveTurnAdmissionWitness },
    });
    const connection = await connectSessionMcpClient(fixture.profile.sessionMcpContext!);
    try {
      // K -> 0 eager temp launcher files at startup for unused on_demand stdio servers!
      expect(await readdir(launcherTmpDir)).toEqual([]);
      expect(fixture.profile.codeMode?.onDemandServers).toEqual(['stdio_a', 'stdio_b']);

      // First call to stdio_a materializes ONLY stdio_a lazily.
      const res = await connection.client.callTool({
        name: 'tools_call',
        arguments: { source: 'stdio_a', tool: 'ping', args: { namespace: 'ns', key: 'k' } },
      });
      expect(res.structuredContent).toMatchObject({ ok: true });
      expect((await readdir(launcherTmpDir)).length).toBe(1);
    } finally {
      await connection.close();
      await fixture.close();
      await permission.reset();
    }
    // Closing the session cleans up the lazily written temp launcher file.
    expect(await readdir(launcherTmpDir)).toEqual([]);
    await rm(launcherTmpDir, { recursive: true, force: true });
  });

  it('CM-B1: preserves strictMode fail-closed eager validation for on_demand OAuth servers', async () => {
    const requestAuthOpen = vi.fn(async () => {
      throw Object.assign(new Error('sign in required'), { code: 'mcp_sign_in_required' });
    });
    const credentials = { token: 'strict-cm-b1-token', encryption: null, credentialProvenance: 'stored_session' as const };
    const serverUrl = 'https://strict-cm-b1.example.test';
    const features = FeaturesResponseSchema.parse({ features: { sessions: { enabled: true, codeMode: { enabled: true } } }, capabilities: {} });
    const session = {
      sessionId: 'strict-session',
      getServerBinding: () => ({ serverId: 'strict-home', serverUrl }),
      getServerFeaturesSnapshot: () => ({ status: 'ready' as const, provenance: 'authenticated' as const, features }),
      getMetadataSnapshot: () => ({ path: process.cwd(), host: 'fixture-host', machineId: 'fixture-machine' }),
      rpcHandlerManager: new RpcHandlerManager({ scopePrefix: 'strict-session', encryptionMode: 'plain' }),
      updateMetadata: () => undefined,
      enqueueSessionEventCommitted: async () => ({ persisted: true, delivered: true }),
      getMcpRequestAuthPort: () => ({ open: requestAuthOpen, close: async () => undefined }),
    };
    const snapshot: ActiveAccountSettingsSnapshot = {
      source: 'network',
      settings: accountSettingsParse({ mcpServersStrictMode: true }),
      rawSettings: {},
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: runWithServerHttpBaseUrl(serverUrl, () => resolveAccountSettingsScopeKeyForToken(credentials.token)),
      mcpServerCatalog: {
        status: 'ready',
        authority: 'active',
        revision: 1,
        diagnostics: [],
        catalog: {
          v: 1,
          strictMode: true,
          servers: [{
            id: 'strict_oauth', name: 'strict_oauth', transport: 'http',
            remote: { url: 'https://strict.example.test/mcp', headers: {}, auth: { kind: 'oauth' } },
            env: {}, createdAt: 1, updatedAt: 1,
            tools: { default: 'allow_all', overrides: {}, loading: 'on_demand' },
          }],
          bindings: [{
            id: 'b-strict', serverId: 'strict_oauth', enabled: true, target: { t: 'allMachines' }, createdAt: 1, updatedAt: 1,
          }],
        },
      },
    };
    setActiveAccountSettingsSnapshot(snapshot);
    try {
      await expect(runWithServerHttpBaseUrl(serverUrl, () => resolveRunnerMcpServers({
        credentials,
        accountSettings: snapshot.settings,
        accountSettingsSnapshot: snapshot,
        session: session as never,
        machineId: 'fixture-machine',
        directory: process.cwd(),
        localWorkflow: true,
        includeHappierMcpServer: false,
      }))).rejects.toThrow('mcp_sign_in_required');
      expect(requestAuthOpen).toHaveBeenCalledTimes(1);
    } finally {
      clearActiveAccountSettingsSnapshot();
    }
  });

  it('CM-B2: overlaps discoverNativeServers with refreshSavedSecretCatalogAdmissionForOperation via Promise.all', async () => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    let releaseRefresh!: () => void;
    let releaseNative!: () => void;
    const refreshEntered = new Promise<void>(resolve => { releaseRefresh = resolve; });
    const nativeEntered = new Promise<void>(resolve => { releaseNative = resolve; });
    let overlapped = false;

    refreshHook.beforeRefresh = async () => {
      releaseRefresh();
      await nativeEntered;
      overlapped = true;
      throw Object.assign(new Error('overlap_verified'), { code: 'overlap_verified' });
    };

    const discoverNativeServers = vi.fn(async () => {
      releaseNative();
      await refreshEntered;
      return [];
    });
    const preparation: PluginMcpPreparation = {
      preparationId: 'prep-overlap',
      items: [],
      discoverNativeServers,
      materialize: async servers => servers.map(server => ({ name: server.name, transport: server.transport })),
      dispose: async () => undefined,
    };

    await expect(Promise.race([
      openCodeModeMcpFixture({
        featureEnabled: false,
        servers: [{
          ...codeModeStdioServer('secret_server', ['ping']),
          env: { API_KEY: { t: 'savedSecret', secretId: 'happier:shared-secret:v1:shared-key' } },
        }],
        profile: { agentId: 'claude', agentAcceptsUserMcp: true, includeHappierMcpServer: false },
        session: {
          getPluginMcpPort: () => ({ prepare: async () => preparation }),
        },
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('serial_refresh_discovery_deadlock')), 1500)),
    ])).rejects.toThrow('overlap_verified');
    expect(overlapped).toBe(true);
    expect(refreshHook.calls).toBe(1);
    expect(discoverNativeServers).toHaveBeenCalledTimes(1);
  });
});
