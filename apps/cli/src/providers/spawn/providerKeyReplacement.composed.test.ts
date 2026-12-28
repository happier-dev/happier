import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { accountSettingsParse, type SessionProviderBindingMetadataV1 } from '@happier-dev/protocol';
import { SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { ProviderConnectionsCatalogV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import * as persistence from '@/persistence';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { emptyAccountSettingsHistoryCaptureResponse } from '@/settings/accountSettings/emptyAccountSettingsHistoryCapture.testkit';
import { prepareDirectProviderLaunch } from '../lifecycle/prepareDirectLaunch';
import { refreshDemandedActiveProviderConnectionsCatalog } from '../settings/hydrate';
import { createRuntimeProviderSpawnAuthorizationAttempt } from './authorize';
import { OPENCODE_CONFIG_CONTENT_ENV_KEY } from '../../../../../packages/plugins/opencode/src/agent/providerBinding/adapter';

afterEach(() => {
  vi.restoreAllMocks();
  resetActiveAccountSettingsSnapshotForTests();
});

const accountCatalog = z.object({ revision: z.number(), catalog: ProviderConnectionsCatalogV1Schema });

it('uses the key saved by Account Replace at the next launch of a resumed or new OpenCode Session', async () => {
  // ProviderConnectionDetailScreen.test.tsx captures the Home writes when the
  // same handoff path is supplied to the UI run.
  const path = process.env.HAPPIER_TEST_PROVIDER_KEY_REPLACEMENT_HANDOFF
    ?? new URL('./providerKeyReplacement.fixture.json', import.meta.url);
  const fixture = z.object({
    ownerAccountId: z.string(),
    initial: accountCatalog,
    replacement: accountCatalog,
    resources: SavedSecretResourceMaterialsResponseV1Schema.shape.resources,
  }).parse(JSON.parse(await readFile(path, 'utf8')));
  const connection = fixture.initial.catalog.connections[0];
  if (!connection) throw new Error('Expected the App-authored Provider connection');

  const readCredentials = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(null);
  const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: ['happier.agent.opencode'] } });
  const credentials = {
    token: 'e30.' + Buffer.from(JSON.stringify({ sub: fixture.ownerAccountId })).toString('base64url') + '.fixture',
    encryption: null,
  };
  let current = fixture.initial;
  let boundaryError: unknown;
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json');
    const url = new URL(request.url ?? '/', 'http://localhost');
    try {
      if (url.pathname === '/v1/responses' && request.method === 'POST') {
        response.statusCode = request.headers.authorization === 'Bearer gateway-replacement-fixture' ? 200 : 401;
        response.end('{}');
        return;
      }
      switch (url.pathname) {
        case '/v1/account/encryption/currentness':
          response.end(JSON.stringify({ mode: 'plain', version: 1, settingsVersion: 1,
            signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
          return;
        case '/v1/account/profile':
          response.statusCode = 403;
          response.end(JSON.stringify({ error: 'forbidden' }));
          return;
        case '/v2/account/settings':
          response.end(JSON.stringify({ version: 1, content: { t: 'plain', v: {} } }));
          return;
        case '/v2/account/settings/history':
          response.end(JSON.stringify({ snapshots: [] }));
          return;
        case '/v1/account/entity-rows/provider-connections':
          response.end(JSON.stringify({ status: 'present', revision: current.revision, content: { t: 'plain', v: current.catalog } }));
          return;
        case SAVED_SECRET_RESOURCE_MATERIALS_ROUTE_V1: {
          const selected = url.searchParams.getAll('resourceIds');
          const resources = fixture.resources.filter(row => selected.length === 0 || selected.includes(row.resourceId));
          response.end(JSON.stringify({ resources }));
          return;
        }
        default: {
          const history = emptyAccountSettingsHistoryCaptureResponse(request.url ?? '');
          if (!history) throw new Error(`Unexpected Home boundary: ${request.method} ${url.pathname}`);
          response.statusCode = history.status;
          response.end(JSON.stringify(history.data));
        }
      }
    } catch (error) {
      boundaryError = error;
      response.statusCode = 500;
      response.end(JSON.stringify({ error: 'invalid-fixture-request' }));
    }
  });

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected loopback boundary');
    const origin = `http://127.0.0.1:${address.port}`;
    await runWithServerHttpBaseUrl(origin, async () => {
      readCredentials.mockResolvedValue(credentials);
      setActiveAccountSettingsSnapshot({
        source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 1, loadedAtMs: 1,
        scopeKey: resolveAccountSettingsScopeKey(credentials), settingsSecretsReadKeys: [],
        providerConnectionsCatalog: { status: 'ready', ...current },
      });
      await runtime.registry.acquireAgentCatalogEntry('opencode');

      const send = async (sessionId: string, previousBinding: SessionProviderBindingMetadataV1 | null) => {
        const scope = { kind: 'session' as const, sessionId };
        const selection = { v: 1 as const, updatedAt: 1,
          ref: { agentTargetKey: 'agent:happier.agent.opencode/opencode', providerConnectionId: connection.id, modelId: 'gpt-5' } };
        const launch = await prepareDirectProviderLaunch({
          selection, machineId: 'machine-a', agentId: 'opencode', backendTarget: { kind: 'backend', backendId: 'opencode' },
          scope, previousBinding, connectedServices: null, featureEnabled: true,
        }, {
          resolvePrerequisites: async () => ({ ok: true }),
          createAuthorizationAttempt: context => createRuntimeProviderSpawnAuthorizationAttempt({
            ...context, scope, sessionId, lease: runtime.lease, getAccountSettingsSnapshot: getActiveAccountSettingsSnapshot,
            resolveAddresses: async () => ['1.1.1.1'], materializationBaseDir: runtime.happyHomeDir,
          }),
        });
        expect(launch.ok ? launch.kind : launch.error).toBe('provider');
        if (!launch.ok || launch.kind !== 'provider') throw new Error('Expected external OpenCode launch');
        try {
          const nativeConfig = launch.environment[OPENCODE_CONFIG_CONTENT_ENV_KEY];
          if (!nativeConfig) throw new Error('Expected the OpenCode Provider config');
          const config = z.object({
            enabled_providers: z.tuple([z.string()]),
            provider: z.record(z.string(), z.object({ options: z.object({ baseURL: z.string(), apiKey: z.string() }) })),
          }).parse(JSON.parse(nativeConfig));
          const options = config.provider[config.enabled_providers[0]]?.options;
          expect(options?.baseURL).toBe('https://gateway.test/v1');
          const envKey = /^\{env:([A-Z_]+)\}$/.exec(options?.apiKey ?? '')?.[1];
          if (!envKey || !launch.environment[envKey]) throw new Error('Expected the Provider credential environment');
          // The stand-in consumes the launch config and environment at the Agent boundary.
          const response = await fetch(`${origin}/v1/responses`, {
            method: 'POST', headers: { authorization: `Bearer ${launch.environment[envKey]}` },
          });
          await response.arrayBuffer();
          return { status: response.status, binding: launch.bindingMetadata };
        } finally {
          await launch.cleanupOnExit?.();
        }
      };

      const before = await send('restarted-session', null);
      expect(before.status).toBe(401);
      current = fixture.replacement;
      // This is the refresh invoked by the daemon's Account change subscriber.
      await refreshDemandedActiveProviderConnectionsCatalog({ token: credentials.token });
      expect((await send('restarted-session', before.binding)).status).toBe(200);
      expect((await send('new-session', null)).status).toBe(200);
      expect(boundaryError).toBeUndefined();
    });
  } finally {
    await runtime.dispose();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
