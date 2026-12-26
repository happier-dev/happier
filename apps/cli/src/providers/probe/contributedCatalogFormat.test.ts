import { describe, expect, it, vi } from 'vitest';

import { definePlugin } from '@happier-dev/plugin-sdk';
import {
  AccountSettingsSchema,
  createProviderProbeRequestFingerprintV1,
  DEFAULT_PROVIDER_SETTINGS_V1,
  ProviderConnectionIdSchema,
  ProviderContributionV1Schema,
  ProviderSettingsV1Schema,
} from '@happier-dev/protocol';
import { splitProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { PLUGIN_MANIFEST as cloudflareManifest, activate as activateCloudflare } from '../../../../../packages/plugins/cloudflare-ai-gateway/src/manifest';
import { PLUGIN_MANIFEST as vercelManifest, activate as activateVercel } from '../../../../../packages/plugins/vercel-ai-gateway/src/manifest';
import vercelCatalog from '../../../../../packages/plugins/vercel-ai-gateway/src/provider/catalog/fixtures/catalog.json';
import { PLUGIN_MANIFEST as ollamaManifest, activate as activateOllama } from '../../../../../packages/plugins/ollama/src/manifest';
import { PLUGIN_MANIFEST as lmstudioManifest, activate as activateLmstudio } from '../../../../../packages/plugins/lmstudio/src/manifest';
import { PLUGIN_MANIFEST as kiloManifest } from '../../../../../packages/plugins/kilo/src/manifest';
import { PLUGIN_MANIFEST as openrouterManifest, activate as activateOpenRouter } from '../../../../../packages/plugins/openrouter/src/manifest';
import { CLAUDE_PLUGIN, PLUGIN_MANIFEST as claudeManifest } from '../../../../../packages/plugins/claude/src/manifest';
import { parseProviderCatalogResponse } from './parsers';
import { createProviderLocalCatalogFallbackRunner } from './localCommand';
import { resolveProviderConnectionForMachine } from '../registry/resolve';
import { resolveProviderSourceCatalog } from '../registry/sourceFacts';
import { createRuntimeProviderProbeAuthorizationPort } from '../spawn/probePort';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createRuntimeProviderServices } from './runtimeServices';

import {
  createProviderProbeHttpClient,
  type ProviderProbeTransport,
} from './client';
import { homeSavedSecretFixture, publishHomeSavedSecrets } from '@/settings/secrets/savedSecretCatalog.testkit';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';

/**
 * A synthetic third-party Provider plugin: it declares a catalog wire format
 * Happier does not bundle and contributes that format's implementation through
 * the ordinary `providers` contribution family. Nothing here is reachable only
 * to a bundled plugin.
 */
const acmePlugin = definePlugin({
  id: 'acme.models',
  version: '1.0.0',
  displayName: 'Acme Models',
  engines: { happier: '^0.3.0' },
  runtime: { apiVersion: 1 },
  entrypoints: { daemon: './daemon.mjs' },
  providers: {
    acme: {
      declaration: {
        v: 1,
        name: 'Acme',
        kind: 'cloud',
        endpointTemplates: [{
          id: 'acme-openai-chat',
          protocol: 'openai-chat',
          baseUrl: 'https://api.acme.example/v1',
          capabilities: {
            streaming: 'supported',
            toolRoundTrips: 'supported',
            statefulResponses: 'unsupported',
            reasoningControls: 'unknown',
          },
        }],
        catalog: {
          source: 'probe',
          manualModelPolicy: 'allowed',
          probes: [{
            endpointTemplateId: 'acme-openai-chat',
            path: '/v1/catalog',
            parser: 'acme-catalog-v3',
          }],
        },
      },
      catalogParsers: {
        'acme-catalog-v3': (body: unknown) => ({
          models: (body as { catalog: readonly { slug: string; title: string; window: number }[] })
            .catalog.map((entry) => ({
              id: entry.slug,
              name: entry.title,
              contextWindowTokens: entry.window,
            })),
        }),
      },
    },
  },
});

const CATALOG_BODY = JSON.stringify({
  catalog: [
    { slug: 'acme/sonnet', title: 'Acme Sonnet', window: 200_000 },
    { slug: 'acme/haiku', title: 'Acme Haiku', window: 64_000 },
  ],
});

describe('externally contributed Provider catalog format', () => {
  it('uses the bound OpenRouter key to read the routing-filtered catalog and preserves a returned preset ID', async () => {
    const provider = ProviderContributionV1Schema.parse(openrouterManifest.contributes.providers?.[0]);
    if (provider.catalog.source !== 'probe') throw new Error('Expected the OpenRouter catalog probe');
    const probe = provider.catalog.probes[0]!;
    const endpoint = provider.endpointTemplates.find(candidate => candidate.id === probe.endpointTemplateId);
    if (!endpoint?.baseUrl) throw new Error('Expected the hosted OpenRouter endpoint');
    const token = 'fixture-routing-key';
    const destinations: Array<{ url: string; authorization: string | undefined }> = [];
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      transport: async request => {
        destinations.push({ url: request.url, authorization: request.headers.authorization });
        return { status: 200, headers: { 'content-type': 'application/json' },
          body: Buffer.from(JSON.stringify({ data: [
            { id: 'openrouter/auto' }, { id: 'vendor/approved-model', context_length: 128_000 },
            { id: '@preset/review-fixture', name: 'Review fixture', context_length: 128_000 },
          ] })) };
      },
    });
    const plugin = await createPluginTestkit({ manifest: openrouterManifest, module: { activate: activateOpenRouter } });
    try {
      const { catalog } = await client.getCatalog({
        endpointUrl: endpoint.baseUrl, path: probe.path, parser: probe.parser, publicHeaders: {},
        contributedCatalogParsers: plugin.registration('providers', provider.id)?.catalogParsers,
        credentialPolicy: 'required', authorizeDestination: async () => {},
        resolveCredential: async () => ({
          credential: { kind: 'httpHeader', name: 'authorization', value: `Bearer ${token}` },
          containsSensitiveValue: value => value.includes(token), close: () => {},
        }),
      });
      expect(destinations).toEqual([{ url: 'https://openrouter.ai/api/v1/models/user', authorization: `Bearer ${token}` }]);
      expect(catalog.models).toEqual([
        { id: 'openrouter/auto' }, { id: 'vendor/approved-model', contextWindowTokens: 128_000 },
        { id: '@preset/review-fixture', name: 'Review fixture', contextWindowTokens: 128_000 },
      ]);
    } finally { await plugin.dispose(); }
  });

  it.each(['empty', 'populated', 'denied', 'unavailable', 'missing-count'] as const)('refreshes OpenRouter models and the %s saved preset listing with the connection key', async mode => {
    await withTempDir('openrouter-preset-catalog-', async happyHomeDir => {
      const provider = ProviderContributionV1Schema.parse(openrouterManifest.contributes.providers?.[0]);
      const identity = { pluginId: openrouterManifest.id, localId: provider.id };
      const contributionKey = `${identity.pluginId}/${identity.localId}`;
      const connectionId = ProviderConnectionIdSchema.parse('pc_openrouter');
      const machineId = 'machine-a';
      const registry = { providersByContributionKey: new Map([[contributionKey, { definition: provider, pluginId: identity.pluginId,
        identity, provenance: 'first_party' as const, source: { kind: 'bundled' as const },
      }]]) };
      const ungranted = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1, connections: [{
        v: 1, id: connectionId, source: { kind: 'contribution', contributionKey }, deployment: { kind: 'external' }, role: 'named',
        displayName: 'OpenRouter', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1,
      }] });
      const address = '93.184.216.34';
      const resolved = resolveProviderConnectionForMachine({
        connectionId, machineId, providerSettings: ungranted, registry,
        dnsEvidenceByEndpointUrl: new Map(provider.endpointTemplates.map(endpoint => [endpoint.baseUrl!, [address]])),
      });
      if (resolved.status !== 'resolved') throw new Error('Expected the OpenRouter connection');
      const token = 'fixture-openrouter-bearer';
      const savedKey = homeSavedSecretFixture({ resourceId: 'openrouter-fixture-secret', name: 'OpenRouter', value: token });
      const { catalog } = splitProviderSettingsV1(ProviderSettingsV1Schema.parse({ ...ungranted,
        accountGrants: [{ v: 1, connectionId, confirmedAt: 1, connectionSecurityFingerprint: resolved.record.connectionSecurityFingerprint }],
        secretBindingsByConnectionId: { [connectionId]: { account: { apiKey: savedKey.ref } } },
      }));
      const settings = AccountSettingsSchema.parse({});
      const calls: string[] = [];
      const response = (body: unknown, status = 200) =>
        ({ status, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(body)) });
      const resolveAddresses = async () => [address];
      const client = createProviderProbeHttpClient({ resolveAddresses, transport: async request => {
        expect(request.headers.authorization).toBe(`Bearer ${token}`);
        const url = new URL(request.url);
        expect(url.origin).toBe('https://openrouter.ai');
        calls.push(url.pathname + url.search);
        if (url.pathname === '/api/v1/models/user') {
          return response({ data: [{ id: 'model-a' }] });
        }
        expect(url.pathname).toBe('/api/v1/presets');
        if (mode === 'denied') {
          return response({ error: { code: 403, message: 'A management key is required to list presets' } }, 403);
        }
        if (mode === 'empty') return response({ data: [], total_count: 0 });
        if (mode === 'unavailable') return response({ error: { code: 503 } }, 503);
        if (mode === 'missing-count') return response({ data: [] });
        const presetFields = {
          creator_user_id: 'user_preset_catalog_fixture',
          workspace_id: '650e8400-e29b-41d4-a716-446655440000',
          designated_version_id: null,
          created_at: '2026-04-04T10:00:00Z',
          updated_at: '2026-04-05T10:00:00Z',
          status_updated_at: null,
        };
        if (url.searchParams.get('offset') === '1') {
          return response({ data: [
            {
              ...presetFields, id: '36ed43eb-914c-4378-9bf9-a576e55683d1',
              slug: 'fixture', name: 'Fixture preset', status: 'active', description: 'Reviews pull requests',
            },
            {
              ...presetFields, id: '36ed43eb-914c-4378-9bf9-a576e55683d2',
              slug: 'no-description', name: 'No description', status: 'active', description: null,
            },
          ], total_count: 3 });
        }
        return response({ data: [{
          ...presetFields, id: '36ed43eb-914c-4378-9bf9-a576e55683d3',
          slug: 'old-fixture', name: 'Archived preset', status: 'archived', description: 'Archived code review preset',
          updated_at: '2026-04-06T10:00:00Z', status_updated_at: '2026-04-06T10:00:00Z',
        }], total_count: 3 });
      } });
      const plugin = await createPluginTestkit({ manifest: openrouterManifest, module: { activate: activateOpenRouter } });
      try {
        const parsersByFormat = plugin.registration('providers', provider.id)?.catalogParsers;
        publishHomeSavedSecrets({ token: 'openrouter-preset-fixture', secrets: [savedKey],
          snapshot: { source: 'network', settings, settingsSecretsReadKeys: [], settingsVersion: 1, loadedAtMs: 1,
            savedSecretResources: [savedKey.resource], scopeKey: resolveAccountSettingsScopeKeyForToken('openrouter-preset-fixture'),
            providerConnectionsCatalog: { status: 'ready', revision: 1, catalog } } });
        const service = createRuntimeProviderServices({ machineId, happyHomeDir, registry, client, resolveAddresses,
          getAccountSettingsSnapshot: getActiveAccountSettingsSnapshot,
          resolveContributedCatalogParsers: async () => parsersByFormat ? { pluginId: identity.pluginId, parsersByFormat } : null,
          featureGate: { isEnabled: () => true },
        });
        expect(await service.probe({ connectionId, machineId }, 'manual_refresh')).toMatchObject({
          status: 'success',
          models: [{ id: 'model-a' }, ...(mode === 'populated' ? [
            { id: '@preset/fixture', name: 'Fixture preset', description: 'Reviews pull requests' },
            { id: '@preset/no-description', name: 'No description' },
          ] : [])],
        });
        expect(calls).toEqual([
          '/api/v1/models/user', '/api/v1/presets', ...(mode === 'populated' ? ['/api/v1/presets?offset=1'] : []),
        ]);
      } finally {
        vi.restoreAllMocks();
        resetActiveAccountSettingsSnapshotForTests();
        await plugin.dispose();
      }
    });
  });

  it('offers Kilo Gateway routing tiers through its public models probe', async () => {
    const provider = ProviderContributionV1Schema.parse(kiloManifest.contributes.providers?.find(row => row.id === 'kilo-gateway'));
    if (provider.catalog.source !== 'probe') throw new Error('Expected the Kilo Gateway catalog probe');
    const probe = provider.catalog.probes[0]!;
    const endpoint = provider.endpointTemplates.find(candidate => candidate.id === probe.endpointTemplateId);
    if (!endpoint?.baseUrl) throw new Error('Expected a hosted Kilo Gateway');
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      transport: async request => {
        expect(request.url).toBe('https://ai-gateway.kilo.ai/api/v1/models');
        expect(request.headers.authorization).toBeUndefined();
        return { status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ data: [
          { id: 'kilo-auto/frontier', name: 'Kilo Auto Frontier' },
          { id: 'kilo-auto/efficient', name: 'Kilo Auto Efficient' },
          { id: 'kilo-auto/free', name: 'Kilo Auto Free', context_length: 0 },
          { id: 'kilo-auto/small', name: 'Kilo Auto Small' },
          { id: 'anthropic/claude-sonnet-4.6', name: 'Claude Sonnet 4.6', context_length: 1_000_000 },
        ] })) };
      },
    });
    const { catalog } = await client.getCatalog({ endpointUrl: endpoint.baseUrl, path: probe.path, parser: probe.parser,
      publicHeaders: {}, authorizeDestination: async () => {} });
    expect(catalog.models.map(model => model.id)).toEqual([
      'kilo-auto/frontier', 'kilo-auto/efficient', 'kilo-auto/free', 'kilo-auto/small', 'anthropic/claude-sonnet-4.6',
    ]);
    expect(catalog.models.find(model => model.id === 'kilo-auto/free')?.contextWindowTokens).toBeUndefined();
    expect(catalog.models.find(model => model.id === 'anthropic/claude-sonnet-4.6')?.contextWindowTokens).toBe(1_000_000);
  });

  it('uses the saved Kilo key only for its configured organization catalog', async () => {
    const provider = ProviderContributionV1Schema.parse(kiloManifest.contributes?.providers?.[0]);
    const endpoint = provider.endpointTemplates[0]!;
    const endpointUrl = endpoint.baseUrl!;
    const contributionKey = `${kiloManifest.id}/${provider.id}`;
    const connectionId = ProviderConnectionIdSchema.parse('pc_kilo');
    const registry = { providersByContributionKey: new Map([[contributionKey, { definition: provider, pluginId: kiloManifest.id,
      identity: { pluginId: kiloManifest.id, localId: provider.id }, provenance: 'first_party' as const, source: { kind: 'bundled' as const },
    }]]) };
    const connectionFor = (organization: string | undefined) => {
      const settings = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1, connections: [{
        v: 1, id: connectionId, source: { kind: 'contribution', contributionKey }, deployment: { kind: 'external' }, role: 'named',
        displayName: 'Kilo Gateway', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1,
        ...(organization === undefined ? {} : { endpointOverrides: [{ endpointTemplateId: endpoint.id, baseUrl: endpointUrl,
          publicHeaders: { 'x-kilocode-organizationid': organization } }] }),
      }] });
      const connection = resolveProviderConnectionForMachine({
        connectionId, machineId: 'machine-a', providerSettings: settings, registry,
        dnsEvidenceByEndpointUrl: new Map([[endpointUrl, ['93.184.216.34']]]),
      });
      if (connection.status !== 'resolved') throw new Error('Expected the Kilo Gateway connection');
      const source = resolveProviderSourceCatalog(connection.record);
      return { settings, record: connection.record, paths: source.source === 'probe' ? source.probes.map(probe => probe.path) : [] };
    };
    expect(connectionFor(undefined).paths).toEqual(['/api/v1/models']);
    expect(connectionFor('.').paths).toEqual([]);
    const organization = connectionFor('12345678-4321-4321-4321-123456789abc');
    expect(organization.paths).toEqual([
      '/api/v1/organizations/12345678-4321-4321-4321-123456789abc/models',
    ]);

    const accountSettings = AccountSettingsSchema.parse({});
    const savedKey = homeSavedSecretFixture({ resourceId: 'kilo-test-secret', name: 'Kilo', value: 'catalog-fixture' });
    const granted = ProviderSettingsV1Schema.parse({ ...organization.settings,
      accountGrants: [{ v: 1, connectionId, confirmedAt: 1,
        connectionSecurityFingerprint: organization.record.connectionSecurityFingerprint }],
      secretBindingsByConnectionId: { [connectionId]: { account: { apiKey: savedKey.ref } } },
    });
    const authorization = createRuntimeProviderProbeAuthorizationPort({ registry,
      getAccountSettingsSnapshot: () => ({ source: 'network', settings: accountSettings, settingsVersion: 1,
        loadedAtMs: 1, settingsSecretsReadKeys: [], savedSecretResources: [savedKey.resource], scopeKey: 'kilo-catalog-fixture',
        providerConnectionsCatalog: { status: 'ready', revision: 1, catalog: splitProviderSettingsV1(granted).catalog } }),
      resolveAddresses: async () => ['93.184.216.34'],
    });
    const request = (path: string) => ({ connectionId, machineId: 'machine-a', endpointTemplateId: endpoint.id,
      endpointUrl, protocol: endpoint.protocol, path, parser: 'openai-models' as const,
      probeRequestFingerprint: createProviderProbeRequestFingerprintV1({ method: 'GET', endpointUrl, path,
        parser: 'openai-models', publicHeaders: organization.record.endpoints[0]!.publicHeaders }),
    });
    expect(await authorization.authorize(request('/api/v1/models'))).toMatchObject({
      ok: false, error: { code: 'provider_probe_authorization_invalid' },
    });
    const admitted = await authorization.authorize(request(organization.paths[0]!));
    if (!admitted.ok || !admitted.credentialRef) throw new Error('Expected the organization catalog secret reference');
    const opened = await authorization.resolveCredential(admitted.credentialRef);
    try { expect(opened).toMatchObject({ ok: true, lease: { credential: { value: 'Bearer catalog-fixture' } } }); }
    finally { if (opened.ok) opened.lease.close(); }
  });

  it('normalizes Claude catalog labels and preserves advertised reasoning through its declared parser (01E)', async () => {
    const plugin = await createPluginTestkit({ manifest: claudeManifest, module: { activate: CLAUDE_PLUGIN.activate } });
    try {
      const parsers = plugin.registration('providers', 'anthropic')?.catalogParsers;
      expect(parsers).toBeDefined();
      const provider = ProviderContributionV1Schema.parse(claudeManifest.contributes.providers?.find(row => row.id === 'anthropic'));
      if (!('probes' in provider.catalog)) throw new Error('Expected Claude dynamic catalog');
      const result = parseProviderCatalogResponse(provider.catalog.probes[0]!.parser, { data: [{
        id: 'claude-future-6', display_name: 'Claude Future 6', max_input_tokens: 1_000_000,
        capabilities: { effort: { supported: true, high: { supported: true }, xhigh: { supported: true } } },
      }] }, parsers);
      expect(result.models).toEqual([expect.objectContaining({
        id: 'claude-future-6', name: 'Future 6', contextWindowTokens: 1_000_000,
        capabilities: { reasoningControls: 'supported' },
        modelOptions: [expect.objectContaining({ id: 'reasoning_effort', options: [
          { value: 'high', name: 'High' }, { value: 'xhigh', name: 'XHigh' },
        ] })],
      })]);
    } finally { await plugin.dispose(); }
  });

  it('preserves native model capabilities, identities and load states for Ollama and LM Studio (01E)', async () => {
    const ollama = await createPluginTestkit({ manifest: ollamaManifest, module: { activate: activateOllama } });
    const lmstudio = await createPluginTestkit({ manifest: lmstudioManifest, module: { activate: activateLmstudio } });
    try {
      const ollamaParsers = ollama.registration('providers', 'ollama')?.catalogParsers;
      const lmstudioParsers = lmstudio.registration('providers', 'lmstudio')?.catalogParsers;
      expect(ollamaParsers).toBeDefined();
      expect(lmstudioParsers).toBeDefined();
      expect(parseProviderCatalogResponse('ollama-tags', { models: [
        { model: 'coding:latest', capabilities: ['completion', 'tools', 'thinking'] },
        { model: 'embedding:latest', capabilities: ['embedding'] },
      ] }, ollamaParsers).models).toEqual([{ id: 'coding:latest', capabilities: {
        toolRoundTrips: 'supported', reasoningControls: 'supported',
      } }]);
      expect(parseProviderCatalogResponse('lmstudio-native-models', { models: [
        { key: 'coding-model', display_name: 'Coding Model', type: 'llm', loaded_instances: [{}],
          max_context_length: 131072, capabilities: { trained_for_tool_use: true,
            reasoning: { allowed_options: ['low', 'medium', 'high'], default: 'medium' } } },
        { key: 'unloaded-model', type: 'llm', loaded_instances: [] },
        { key: 'embedding-model', type: 'embedding' },
        { key: 'decision-model', type: 'decision' },
      ] }, lmstudioParsers)).toEqual({ models: [
        { id: 'coding-model', name: 'Coding Model', contextWindowTokens: 131072,
          capabilities: { toolRoundTrips: 'supported', reasoningControls: 'supported' },
          modelOptions: [{ id: 'reasoning_effort', name: 'Thinking', currentValue: 'medium', type: 'select',
            options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] }],
        }, { id: 'unloaded-model' },
      ], loadStates: [
        { modelId: 'coding-model', loadState: 'loaded' }, { modelId: 'unloaded-model', loadState: 'unloaded' },
      ] });
      const fallback = createProviderLocalCatalogFallbackRunner({ runner: { runSystemTool: async () => ({
        ok: true, exitCode: 0, stdout: 'NAME ID SIZE MODIFIED\ncoding:latest abc 4GB now\n', stderr: '',
      }) } });
      const provider = ProviderContributionV1Schema.parse(ollamaManifest.contributes.providers?.[0]);
      if (!provider.discovery?.catalogFallback) throw new Error('Expected Ollama command fallback');
      expect(await fallback.run({ descriptor: provider.discovery.catalogFallback,
        endpointUrl: 'http://127.0.0.1:11434', contributedCatalogParsers: ollamaParsers,
      })).toEqual({ status: 'success', models: [{ id: 'coding:latest', name: 'coding:latest' }] });
    } finally {
      await ollama.dispose();
      await lmstudio.dispose();
    }
  });

  it('reads the direct Ollama Cloud catalog through its activated Provider', async () => {
    const plugin = await createPluginTestkit({ manifest: ollamaManifest, module: { activate: activateOllama } });
    try {
      const provider = ProviderContributionV1Schema.parse(ollamaManifest.contributes.providers?.find(row => row.id === 'ollama-cloud'));
      if (provider.catalog.source !== 'probe') throw new Error('Expected the direct cloud catalog');
      const probe = provider.catalog.probes[0]!;
      const endpoint = provider.endpointTemplates.find(candidate => candidate.id === probe.endpointTemplateId);
      if (!endpoint?.baseUrl) throw new Error('Expected a hosted catalog endpoint');
      const requests: string[] = [];
      const client = createProviderProbeHttpClient({
        resolveAddresses: async () => ['93.184.216.34'],
        transport: async request => {
          requests.push(request.url);
          expect(request.headers.authorization).toBeUndefined();
          return {
            status: 200, headers: { 'content-type': 'application/json' },
            body: Buffer.from(JSON.stringify({ models: [
              { model: 'gemma4:31b', capabilities: ['completion', 'tools', 'thinking'] },
              { model: 'embed-model', capabilities: ['embedding'] },
            ] })),
          };
        },
      });
      const result = await client.getCatalog({
        endpointUrl: endpoint.baseUrl, path: probe.path, parser: probe.parser,
        publicHeaders: {}, contributedCatalogParsers: plugin.registration('providers', provider.id)?.catalogParsers,
        authorizeDestination: async () => {},
      });
      expect(requests).toEqual(['https://ollama.com/api/tags']);
      expect(result.catalog.models).toEqual([{
        id: 'gemma4:31b', capabilities: { toolRoundTrips: 'supported', reasoningControls: 'supported' },
      }]);
    } finally { await plugin.dispose(); }
  });

  it('reads Cloudflare account catalog pages and retains text-model IDs and context limits', async () => {
    const plugin = await createPluginTestkit({ manifest: cloudflareManifest, module: { activate: activateCloudflare } });
    try {
      const provider = ProviderContributionV1Schema.parse(cloudflareManifest.contributes?.providers?.find(entry => entry.id === 'cloudflare-ai-gateway'));
      const endpointUrl = 'https://api.cloudflare.com/client/v4/accounts/sample/ai/v1';
      const pluginId = cloudflareManifest.id;
      const contributionKey = `${pluginId}/${provider.id}`;
      const connectionId = ProviderConnectionIdSchema.parse('pc_cloudflare');
      const connection = resolveProviderConnectionForMachine({
        connectionId, machineId: 'machine-a',
        providerSettings: { ...DEFAULT_PROVIDER_SETTINGS_V1, connections: [{
          v: 1, id: connectionId, source: { kind: 'contribution', contributionKey }, deployment: { kind: 'external' }, role: 'named',
          displayName: 'Cloudflare', displayNameMode: 'automatic', revision: 1, createdAt: 1, updatedAt: 1,
          endpointOverrides: [{ endpointTemplateId: 'cloudflare-chat', baseUrl: endpointUrl,
            publicHeaders: { 'cf-aig-gateway-id': 'gateway' } }],
        }] },
        registry: { providersByContributionKey: new Map([[contributionKey, { definition: provider, pluginId,
          identity: { pluginId, localId: provider.id }, provenance: 'first_party', source: { kind: 'bundled' },
        }]]) },
        dnsEvidenceByEndpointUrl: new Map([[endpointUrl, ['93.184.216.34']]]),
      });
      if (connection.status !== 'resolved') throw new Error('Expected the Cloudflare account connection');
      const source = resolveProviderSourceCatalog(connection.record);
      const probe = source.source === 'probe' ? source.probes[0] : undefined;
      if (!probe) throw new Error('Expected the materialized Cloudflare catalog probe');
      const requests: string[] = [];
      const client = createProviderProbeHttpClient({
        resolveAddresses: async () => ['93.184.216.34'],
        transport: async request => {
          const url = new URL(request.url);
          requests.push(url.pathname + url.search);
          const page = Number(url.searchParams.get('page'));
          const result = page === 1
            ? [{ model_id: 'openai/gpt-4.1', name: 'GPT-4.1', task: 'Text Generation', context_length: 1_047_576,
                max_output_tokens: 32_768, request_formats: ['responses', 'chat-completions', 'model-specific-future-format', 'responses', null] },
              { model_id: 'example/embed', name: 'Embed', task: 'Text Embeddings' }]
            : [{ model_id: '@cf/example/text', name: 'Text', task: 'Text Generation', context_length: null,
              max_output_tokens: '32768', request_formats: { responses: true } }];
          return { status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({
            success: true, result, result_info: { page, count: result.length, total_count: 3, per_page: 100 },
          })) };
        },
      });
      const { catalog } = await client.getCatalog({ endpointUrl, path: probe.path,
        parser: probe.parser, contributedCatalogParsers: plugin.registration('providers', provider.id)?.catalogParsers,
        publicHeaders: {}, authorizeDestination: async () => {} });
      expect(requests).toEqual([
        '/client/v4/accounts/sample/ai/catalog/models?page=1&per_page=100',
        '/client/v4/accounts/sample/ai/catalog/models?page=2&per_page=100',
      ]);
      expect(catalog.models).toEqual([
        { id: 'openai/gpt-4.1', name: 'GPT-4.1', contextWindowTokens: 1_047_576,
          maxOutputTokens: 32_768, requestProtocols: ['openai-responses', 'openai-chat'] },
        { id: '@cf/example/text', name: 'Text' },
      ]);
    } finally { await plugin.dispose(); }
  });

  it('dispatches the Gateway plugin parser through activation and the real HTTP catalog consumer', async () => {
    const testkit = await createPluginTestkit({ manifest: vercelManifest, module: { activate: activateVercel } });
    try {
      const parsers = testkit.registration('providers', 'vercel-ai-gateway')?.catalogParsers;
      const provider = ProviderContributionV1Schema.parse(vercelManifest.contributes?.providers?.[0]);
      if (provider.catalog.source !== 'probe') throw new Error('Gateway must declare a probed catalog');
      const probe = provider.catalog.probes[0]!;
      const endpoint = provider.endpointTemplates.find(candidate => candidate.id === probe.endpointTemplateId)!;
      if (!endpoint.baseUrl) throw new Error('Gateway must declare a catalog endpoint URL');
      const token = 'synthetic-vercel-key';
      const requests: Array<{ url: string; authorization: string | undefined }> = [];
      const client = createProviderProbeHttpClient({
        resolveAddresses: async () => ['93.184.216.34'],
        transport: async request => {
          requests.push({ url: request.url, authorization: request.headers.authorization });
          return { status: 200, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(vercelCatalog)) };
        },
      });
      const result = await client.getCatalog({ endpointUrl: endpoint.baseUrl, path: probe.path, parser: probe.parser,
        publicHeaders: endpoint.publicHeaders ?? {}, credentialPolicy: 'required',
        resolveCredential: async () => ({
          credential: { kind: 'httpHeader', name: 'authorization', value: `Bearer ${token}` },
          containsSensitiveValue: value => value.includes(token), close: () => {},
        }), contributedCatalogParsers: parsers,
        authorizeDestination: async () => {} });
      expect(requests).toEqual([{ url: 'https://ai-gateway.vercel.sh/v1/models', authorization: `Bearer ${token}` }]);
      expect(result.catalog.models.map(model => model.id)).toEqual(['openai/gpt-5', 'anthropic/claude-sonnet-4', 'vmc/team-model']);
      expect(result.catalog.models[0]).toMatchObject({ contextWindowTokens: 400000,
        capabilities: { reasoningControls: 'supported', toolRoundTrips: 'supported' },
        modelOptions: [{ id: 'reasoning_effort', currentValue: 'high' }] });
    } finally {
      await testkit.dispose();
    }
  });

  it('parses a third-party Provider catalog end to end', async () => {
    const testkit = await createPluginTestkit({
      manifest: acmePlugin.manifest,
      module: { activate: acmePlugin.activate },
    });
    const registered = testkit.registration('providers', 'acme');
    await testkit.dispose();

    const contributedCatalogParsers = registered?.catalogParsers;
    expect(contributedCatalogParsers).toBeDefined();
    expect(registered?.managedRuntime).toBeUndefined();

    const transport: ProviderProbeTransport = async () => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: Buffer.from(CATALOG_BODY),
    });
    const client = createProviderProbeHttpClient({
      resolveAddresses: async () => ['93.184.216.34'],
      transport,
    });
    const request = {
      endpointUrl: 'https://api.acme.example/v1',
      path: '/v1/catalog',
      parser: 'acme-catalog-v3',
      publicHeaders: {},
      authorizeDestination: async () => {},
    } as const;

    const result = await client.getCatalog({ ...request, contributedCatalogParsers });
    expect(result.catalog.models).toEqual([
      { id: 'acme/sonnet', name: 'Acme Sonnet', contextWindowTokens: 200_000 },
      { id: 'acme/haiku', name: 'Acme Haiku', contextWindowTokens: 64_000 },
    ]);

    // The same declaration without its contributing plugin reports a typed
    // unavailable rather than reinterpreting the body with a bundled parser.
    await expect(client.getCatalog(request)).rejects.toMatchObject({
      code: 'provider_contribution_unavailable',
    });
  });
});
