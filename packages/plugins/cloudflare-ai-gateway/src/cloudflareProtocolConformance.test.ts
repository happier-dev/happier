import { describe, expect, it } from 'vitest';
import type { AgentProviderBindingMaterializeInput } from '@happier-dev/plugin-sdk/agents/runtime';
import { ProviderContributionV1Schema } from '@happier-dev/plugin-sdk/providers';
import { resolveEffectiveProviderEndpointV1 } from '../../../protocol/src/providers/connections/effectiveEndpointV1.js';
import { ProviderConnectionV1Schema } from '@happier-dev/protocol/providers/connections/v1';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, ProviderConnectionsCatalogV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { projectAccountProviderModelsV1 } from '@happier-dev/protocol/providers/catalog/accountModelProjectionV1';
import { resolveProviderBindingCompatibilityWithFingerprintV1, selectProviderRuntimeCredentialTransportV1 } from '@happier-dev/protocol/providers/binding-compatibility';
import { PLUGIN_MANIFEST as CODEX_MANIFEST } from '../../codex/src/manifest.js';
import { PLUGIN_MANIFEST as CLAUDE_MANIFEST } from '../../claude/src/manifest.js';
import { CODEX_PROVIDER_BINDING_ADAPTER_V1 as adapter } from '../../codex/src/agent/providerBinding/adapter.js';
import { PLUGIN_MANIFEST as OPENCODE_MANIFEST } from '../../opencode/src/manifest.js';
import {
  OPENCODE_CONFIG_CONTENT_ENV_KEY,
  OPENCODE_PROVIDER_BINDING_ADAPTER_V1 as openCodeAdapter,
} from '../../opencode/src/agent/providerBinding/adapter.js';
import { DROID_PLUGIN } from '../../droid/src/manifest.js';
import { PLUGIN_MANIFEST as KILO_MANIFEST } from '../../kilo/src/manifest.js';
import { PLUGIN_MANIFEST as COPILOT_MANIFEST } from '../../copilot/src/manifest.js';
import { PLUGIN_MANIFEST as FX_MANIFEST } from '../../fx/src/manifest.js';
import { PLUGIN_MANIFEST as GEMINI_MANIFEST } from '../../gemini/src/manifest.js';
import { CLOUDFLARE_AI_GATEWAY_PROVIDER_CONTRIBUTION as declaration } from './provider/contribution.js';
import { PLUGIN_MANIFEST as CLOUDFLARE_MANIFEST } from './manifest.js';
import { KILO_PROVIDER_BINDING_ADAPTER_V1 as kiloAdapter } from '../../kilo/src/agent/providerBinding/adapter.js';

const agentTargetKey = 'agent:happier.agent.codex/codex';
const agent = CODEX_MANIFEST.contributes.agents[0]!.providerRequirements!;
const contributionKey = 'happier.provider.cloudflare-ai-gateway/cloudflare-ai-gateway';
const model = { id: 'gpt-5.1', name: 'Manual native OpenAI model' };
const baseUrl = 'https://gateway.ai.cloudflare.com/v1/account/gateway/openai';
const policies = { 'cf-aig-collect-log': 'false', 'cf-aig-no-wholesale': 'true', 'cf-aig-skip-cache': 'true' };
const source = () => ProviderContributionV1Schema.parse(declaration);
const requestHandling = {
  'cf-aig-request-timeout': '5000',
  'cf-aig-max-attempts': '3',
  'cf-aig-retry-delay': '1000',
  'cf-aig-backoff': 'exponential',
};
const routingMetadata = { 'cf-aig-metadata': '{"tier":"trial"}' };
const responseCacheLifetime = { 'cf-aig-cache-ttl': '3600' };

it.each([
  ['cloudflare-ai-gateway', 'cloudflare-anthropic', 'anthropic'],
  ['cloudflare-ai-gateway', 'cloudflare-responses', 'openai'],
  ['cloudflare-ai-gateway-openrouter', 'cloudflare-openrouter-chat', 'openrouter'],
])('exposes native request handling on %s/%s', (providerId, endpointId, vendor) => {
  const provider = ProviderContributionV1Schema.parse(CLOUDFLARE_MANIFEST.contributes.providers.find(row => row.id === providerId));
  const endpoint = provider.endpointTemplates.find(row => row.id === endpointId);
  if (!endpoint) throw new Error('Expected the Cloudflare provider-native endpoint');
  const providerUrl = `https://gateway.ai.cloudflare.com/v1/account/gateway/${vendor}`;
  const headers = { ...requestHandling, ...routingMetadata, ...responseCacheLifetime };
  for (const header of Object.keys(headers)) {
    expect(endpoint.publicHeaderHints?.[header]).toBeDefined();
    expect(endpoint.publicHeaders?.[header]).toBeUndefined();
  }
  const nativeConnection = ProviderConnectionV1Schema.parse({ ...connection(),
    source: { kind: 'contribution', contributionKey: `${CLOUDFLARE_MANIFEST.id}/${providerId}` },
    endpointOverrides: [{ endpointTemplateId: endpointId, baseUrl: providerUrl, publicHeaders: headers }],
  });
  expect(resolveEffectiveProviderEndpointV1({ connection: nativeConnection, template: endpoint }))
    .toMatchObject({ baseUrl: providerUrl, ready: true, publicHeaders: { ...policies, ...headers } });
});

it.each(['openai-chat', 'openai-responses', 'anthropic'] as const)('uses the account bearer and gateway routing controls for %s', protocol => {
  const providerId = protocol === 'openai-chat' ? 'cloudflare-ai-gateway' : 'cloudflare-ai-gateway-account';
  const provider = ProviderContributionV1Schema.parse(CLOUDFLARE_MANIFEST.contributes.providers.find(row => row.id === providerId));
  const endpoint = provider.endpointTemplates.find(row => row.protocol === protocol);
  if (!endpoint) throw new Error('Expected the Cloudflare account wire family');
  const accountUrl = 'https://api.cloudflare.com/client/v4/accounts/account/ai/v1';
  const routing = {
    'cf-aig-allowed-providers': 'google-vertex-ai,anthropic',
    'cf-aig-provider-order': 'google-vertex-ai',
    'cf-aig-provider-sort': 'price',
    ...requestHandling,
    ...routingMetadata,
    ...responseCacheLifetime,
  };
  const headers = { 'cf-aig-gateway-id': 'gateway', ...routing };
  for (const header of Object.keys(routing)) expect(endpoint.publicHeaderHints?.[header]).toBeDefined();
  for (const header of Object.keys(routing)) expect(endpoint.publicHeaders?.[header]).toBeUndefined();
  const accountConnection = ProviderConnectionV1Schema.parse({ ...connection(),
    source: { kind: 'contribution', contributionKey: `${CLOUDFLARE_MANIFEST.id}/${provider.id}` },
    endpointOverrides: [{ endpointTemplateId: endpoint.id, baseUrl: accountUrl, publicHeaders: headers }],
  });
  expect(resolveEffectiveProviderEndpointV1({ connection: accountConnection, template: endpoint }))
    .toMatchObject({ baseUrl: accountUrl, ready: true, publicHeaders: { ...policies, ...headers } });
  const transport = provider.credential?.transports.find(row => row.protocols.includes(protocol));
  expect(transport).toMatchObject({ destination: { name: 'authorization', format: 'bearer' } });
  expect(transport?.additionalCredentials ?? []).toEqual([]);
});

it.each([
  ['openai-chat', OPENCODE_MANIFEST],
  ['openai-responses', CODEX_MANIFEST],
  ['anthropic', CLAUDE_MANIFEST],
] as const)('offers Cloudflare Auto Router controls on the account %s route', (protocol, manifest) => {
  const providerId = protocol === 'openai-chat' ? 'cloudflare-ai-gateway' : 'cloudflare-ai-gateway-account';
  const provider = ProviderContributionV1Schema.parse(CLOUDFLARE_MANIFEST.contributes.providers.find(row => row.id === providerId));
  const endpoint = provider.endpointTemplates.find(row => row.protocol === protocol);
  const target = manifest.contributes.agents[0]!;
  if (!endpoint || !target.providerRequirements) throw new Error('Expected the Agent and account wire family');

  const alias = { id: 'cloudflare/auto', name: 'Cloudflare Auto Router' };
  const { result } = resolveProviderBindingCompatibilityWithFingerprintV1({
    agentTargetKey: `agent:${manifest.id}/${target.id}`,
    agent: target.providerRequirements,
    adapterVersion: 1,
    endpoints: [endpoint],
    credential: provider.credential,
    model: alias,
  });
  expect(result).toMatchObject({ status: 'experimental', selectedProtocol: protocol });
  expect(endpoint.publicHeaderHints).toHaveProperty('cf-aig-allowed-models');
  expect(endpoint.publicHeaderHints).toHaveProperty('cf-aig-allowed-providers');
  expect(endpoint.publicHeaderHints).toHaveProperty('cf-aig-no-session-affinity');
  expect(endpoint.publicHeaders).not.toHaveProperty('cf-aig-no-session-affinity');
});

it('admits published Cloudflare dynamic routes only on the account Chat wire', () => {
  const model = { id: 'dynamic/support', name: 'Support route' };
  const account = ProviderContributionV1Schema.parse(CLOUDFLARE_MANIFEST.contributes.providers.find(row => row.id === 'cloudflare-ai-gateway-account'));
  const native = source();
  const cases = [
    { agent: OPENCODE_MANIFEST, contribution: native, expected: 'experimental' },
    { agent: CODEX_MANIFEST, contribution: account, expected: 'incompatible' },
    { agent: CLAUDE_MANIFEST, contribution: account, expected: 'incompatible' },
  ];
  for (const { agent, contribution, expected } of cases) {
    const target = agent.contributes.agents[0]!;
    if (!target.providerRequirements) throw new Error('Expected the Agent Provider requirements');
    const { result } = resolveProviderBindingCompatibilityWithFingerprintV1({
      agentTargetKey: `agent:${agent.id}/${target.id}`,
      agent: target.providerRequirements,
      adapterVersion: 1,
      endpoints: contribution.endpointTemplates,
      credential: contribution.credential,
      model,
    });
    expect(result.status, agent.id).toBe(expected);
    if (expected === 'experimental') expect(result).toMatchObject({ selectedProtocol: 'openai-chat' });
  }
});

it('binds Cloudflare Auto Router on its documented compatibility Chat gateway', async () => {
  const provider = ProviderContributionV1Schema.parse(CLOUDFLARE_MANIFEST.contributes.providers.find(row => row.id === 'cloudflare-ai-gateway-auto-router'));
  const endpoint = provider.endpointTemplates[0];
  const model = 'staticModels' in provider.catalog ? provider.catalog.staticModels.find(row => row.id === 'cloudflare/auto') : undefined;
  const target = OPENCODE_MANIFEST.contributes.agents[0]!;
  if (!endpoint || !model || !provider.credential || !target.providerRequirements) throw new Error('Expected the Auto Router Chat route');
  const agentTargetKey = `agent:${OPENCODE_MANIFEST.id}/${target.id}`;
  const contributionKey = `${CLOUDFLARE_MANIFEST.id}/${provider.id}`;
  const baseUrl = 'https://gateway.ai.cloudflare.com/v1/account/gateway/compat';
  const filters = { 'cf-aig-allowed-models': 'anthropic/*', 'cf-aig-allowed-providers': 'anthropic',
    ...routingMetadata, ...responseCacheLifetime, 'cf-aig-skip-cache': 'false' };
  for (const header of [...Object.keys(routingMetadata), ...Object.keys(responseCacheLifetime)]) {
    expect(endpoint.publicHeaderHints?.[header]).toBeDefined();
    expect(endpoint.publicHeaders?.[header]).toBeUndefined();
  }
  const routeConnection = ProviderConnectionV1Schema.parse({ ...connection(), source: { kind: 'contribution', contributionKey },
    endpointOverrides: [{ endpointTemplateId: endpoint.id, baseUrl, publicHeaders: filters }] });
  const effective = resolveEffectiveProviderEndpointV1({ connection: routeConnection, template: endpoint });
  expect(() => resolveEffectiveProviderEndpointV1({
    connection: { ...routeConnection, endpointOverrides: [{ endpointTemplateId: endpoint.id, baseUrl: baseUrl.replace('/compat', '/openrouter') }] },
    template: endpoint,
  })).toThrow(TypeError);
  const compatible = resolveProviderBindingCompatibilityWithFingerprintV1({
    agentTargetKey, agent: target.providerRequirements, adapterVersion: openCodeAdapter.adapterVersion,
    endpoints: provider.endpointTemplates, credential: provider.credential, model,
  });
  expect(compatible.result).toMatchObject({ status: 'experimental', selectedProtocol: 'openai-chat' });
  const transport = selectProviderRuntimeCredentialTransportV1({
    agent: target.providerRequirements, protocol: endpoint.protocol, transports: provider.credential.transports,
  });
  if (!transport || !effective.baseUrl) throw new Error('The saved connection cannot admit Auto Router');
  const prepared = openCodeAdapter.prepare({ v: 1, connectionId: routeConnection.id, agentTargetKey });
  const output = await openCodeAdapter.materialize({ v: 1, prepared,
    binding: { v: 1, agentTargetKey, contributionKey, selection: { connectionId: routeConnection.id, model },
      endpoint: { endpointTemplateId: endpoint.id, protocol: endpoint.protocol, normalizedUrl: effective.baseUrl, publicHeaders: effective.publicHeaders },
      compatibilityFingerprint: compatible.compatibilityFingerprint, runtimeCredentialTransport: transport },
    credential: { kind: 'apiKey', transport, value: 'fixture-cloudflare-gateway-key' },
  });
  if (output.kind !== 'spawnEnv') throw new Error('Expected OpenCode launch environment');
  const config = output.env.find(row => row.name === 'OPENCODE_CONFIG_CONTENT')?.value;
  if (!config) throw new Error('Expected admitted OpenCode config');
  expect(config).not.toContain('fixture-cloudflare-gateway-key');
  expect(JSON.parse(config)).toMatchObject({
    model: `${prepared.adapterBindingKey}/cloudflare/auto`,
    provider: { [prepared.adapterBindingKey!]: { options: {
      baseURL: baseUrl, headers: { ...filters, 'cf-aig-authorization': 'Bearer {env:HAPPIER_OPENCODE_PROVIDER_API_KEY}' },
    } } },
  });
});

it('binds two independent keys for Cloudflare’s native OpenRouter Chat route', async () => {
  const provider = CLOUDFLARE_MANIFEST.contributes.providers.find(row => row.id === 'cloudflare-ai-gateway-openrouter');
  expect(provider, 'Cloudflare must offer its provider-native OpenRouter route').toBeDefined();
  if (!provider?.credential) throw new Error('Missing OpenRouter gateway credential declaration');
  const endpoint = provider.endpointTemplates[0]!;
  const baseUrl = 'https://gateway.ai.cloudflare.com/v1/account/gateway/openrouter';
  const selectedModel = { id: 'vendor/model:free', name: 'Free model' };
  const contributionKey = `${CLOUDFLARE_MANIFEST.id}/${provider.id}`;
  const routeConnection = ProviderConnectionV1Schema.parse({ ...connection(),
    source: { kind: 'contribution', contributionKey }, endpointOverrides: [{ endpointTemplateId: endpoint.id, baseUrl }] });
  const effective = resolveEffectiveProviderEndpointV1({ connection: routeConnection, template: endpoint });
  expect(effective).toMatchObject({ baseUrl, ready: true, publicHeaders: policies });
  const wrongOrigin = { ...routeConnection, endpointOverrides: [{ endpointTemplateId: endpoint.id, baseUrl: 'https://openrouter.ai/api/v1' }] };
  expect(() => resolveEffectiveProviderEndpointV1({ connection: wrongOrigin, template: endpoint })).toThrow(TypeError);

  const target = 'agent:happier.agent.kilo/kilo';
  const agent = KILO_MANIFEST.contributes.agents[0]!.providerRequirements!;
  const compatibility = resolveProviderBindingCompatibilityWithFingerprintV1({ agentTargetKey: target,
    agent, adapterVersion: kiloAdapter.adapterVersion, endpoints: provider.endpointTemplates,
    credential: provider.credential, model: selectedModel });
  expect(compatibility.result).toMatchObject({ status: 'experimental', selectedProtocol: 'openai-chat' });
  const transport = selectProviderRuntimeCredentialTransportV1({ agent, protocol: endpoint.protocol, transports: provider.credential.transports });
  expect(transport).toMatchObject({ destination: { name: 'Authorization', format: 'bearer' },
    additionalCredentials: [{ slotId: 'gatewayToken', destination: { name: 'cf-aig-authorization', format: 'bearer' } }] });
  if (!transport || !effective.baseUrl) throw new Error('Missing routed OpenRouter binding');
  const prepared = kiloAdapter.prepare({ v: 1, connectionId: routeConnection.id, agentTargetKey: target });
  const output = await kiloAdapter.materialize({ v: 1, prepared,
    binding: { v: 1, agentTargetKey: target, contributionKey, selection: { connectionId: routeConnection.id, model: selectedModel },
      endpoint: { endpointTemplateId: endpoint.id, protocol: endpoint.protocol, normalizedUrl: effective.baseUrl,
        publicHeaders: effective.publicHeaders }, compatibilityFingerprint: compatibility.compatibilityFingerprint,
      runtimeCredentialTransport: transport },
    credential: { kind: 'apiKey', transport, value: 'fixture-openrouter-key',
      additionalCredentials: [{ slotId: 'gatewayToken', value: 'fixture-cloudflare-key' }] } });
  if (output.kind !== 'spawnEnv') throw new Error('Expected Kilo environment');
  const env = Object.fromEntries(output.env.map(row => [row.name, row.value]));
  const config = env.KILO_CONFIG_CONTENT!;
  expect(config).not.toContain('fixture-');
  const expanded = JSON.parse(config.replace(/\{env:([^}]+)\}/gu, (_, name: string) => env[name] ?? ''));
  expect(expanded).toMatchObject({ model: `${prepared.adapterBindingKey}/${selectedModel.id}`,
    provider: { [prepared.adapterBindingKey!]: { options: { baseURL: baseUrl, apiKey: 'fixture-openrouter-key',
      headers: { ...policies, 'cf-aig-authorization': 'Bearer fixture-cloudflare-key' } } } } });
});
const connection = () => ProviderConnectionV1Schema.parse({ v: 1, id: 'pc_cloudflare_conformance',
  source: { kind: 'contribution', contributionKey }, role: 'default', displayName: 'Cloudflare AI Gateway', displayNameMode: 'automatic',
  revision: 1, createdAt: 1, updatedAt: 1,
  endpointOverrides: [{ endpointTemplateId: 'cloudflare-responses', baseUrl }] });
function responses() {
  const endpoint = source().endpointTemplates.find(row => row.id === 'cloudflare-responses');
  expect(endpoint, 'The proven fixed native Responses family must be contributed').toBeDefined();
  if (!endpoint) throw new Error('Missing Responses endpoint');
  return endpoint;
}
function compatibility(selectedModel = model) {
  const provider = source();
  return resolveProviderBindingCompatibilityWithFingerprintV1({ agentTargetKey, agent, adapterVersion: adapter.adapterVersion,
    endpoints: provider.endpointTemplates, credential: provider.credential, model: selectedModel,
    compatibilityOverrides: provider.compatibilityOverrides });
}

describe('Cloudflare fixed native Responses conformance', () => {
  it('does not offer gateway-only Responses to native drivers that cannot preserve its authentication contract', () => {
    const provider = source();
    expect(DROID_PLUGIN.manifest.contributes?.agents?.[0]?.providerRequirements).toBeUndefined();
    for (const manifest of [OPENCODE_MANIFEST, KILO_MANIFEST, COPILOT_MANIFEST, FX_MANIFEST, GEMINI_MANIFEST]) {
      const target = manifest.contributes.agents[0]!;
      const requirements = target.providerRequirements;
      if (!requirements) throw new Error('Expected the real Agent declaration');
      const result = resolveProviderBindingCompatibilityWithFingerprintV1({ agentTargetKey: `agent:${manifest.id}/${target.id}`,
        agent: requirements, adapterVersion: 1, endpoints: provider.endpointTemplates,
        credential: provider.credential, model, compatibilityOverrides: provider.compatibilityOverrides });
      expect(result.result.status, `${manifest.id} gateway-only Responses`).toBe('incompatible');
    }
  });
  it('resolves the exact admitted family into the real Codex configuration without upstream auth or model rewriting', async () => {
    const provider = source();
    const endpoint = responses();
    const existing = connection();
    const aliasHeader = 'cf-aig-byok-alias';
    expect(endpoint.publicHeaderHints?.[aliasHeader]).toBeDefined();
    expect(resolveEffectiveProviderEndpointV1({ connection: existing, template: endpoint }).publicHeaders)
      .not.toHaveProperty(aliasHeader);
    const effective = resolveEffectiveProviderEndpointV1({ template: endpoint,
      connection: { ...existing, endpointOverrides: [{ endpointTemplateId: endpoint.id, baseUrl,
        publicHeaders: { [aliasHeader]: 'qa-key' } }] } });
    expect(effective).toMatchObject({ baseUrl, ready: true, publicHeaders: { ...policies, [aliasHeader]: 'qa-key' } });
    const selected = compatibility();
    expect(selected.result).toMatchObject({ status: 'experimental', selectedProtocol: 'openai-responses' });
    const transport = selectProviderRuntimeCredentialTransportV1({ agent, protocol: endpoint.protocol,
      transports: provider.credential!.transports });
    expect(transport).toMatchObject({ destination: { kind: 'httpHeader', name: 'cf-aig-authorization', format: 'bearer' } });
    expect(transport?.additionalCredentials ?? []).toEqual([]);
    if (!transport || !effective.baseUrl) throw new Error('Missing admitted binding');
    const input: AgentProviderBindingMaterializeInput = { v: 1,
      prepared: adapter.prepare({ v: 1, connectionId: connection().id, agentTargetKey }),
      binding: { v: 1, agentTargetKey, contributionKey, selection: { connectionId: connection().id, model },
        endpoint: { endpointTemplateId: endpoint.id, protocol: endpoint.protocol,
          normalizedUrl: effective.baseUrl, publicHeaders: effective.publicHeaders },
        compatibilityFingerprint: selected.compatibilityFingerprint, runtimeCredentialTransport: transport },
      credential: { kind: 'apiKey', transport, value: 'cf-u2-synthetic-token' } };
    const output = await adapter.materialize(input);
    expect(output.kind).toBe('engineConfig');
    if (output.kind !== 'engineConfig') throw new Error('Expected Codex configuration');
    expect(output.engineConfig.config).toMatchObject({ [`model_providers.${input.prepared.adapterBindingKey}`]: {
      base_url: baseUrl, wire_api: 'responses', requires_openai_auth: false, supports_websockets: false,
      http_headers: { ...policies, [aliasHeader]: 'qa-key' }, env_http_headers: { 'cf-aig-authorization': 'HAPPIER_CODEX_PROVIDER_API_KEY' },
    } });
    expect(JSON.stringify(output.engineConfig)).not.toContain('cf-u2-synthetic-token');
    expect(output.env).toEqual(expect.arrayContaining([
      { name: 'HAPPIER_CODEX_PROVIDER_API_KEY', value: 'Bearer cf-u2-synthetic-token', source: 'provider' },
      { name: 'OPENAI_API_KEY', value: null, source: 'provider' },
      { name: 'CODEX_API_KEY', value: null, source: 'provider' },
    ]));
    expect(input.binding.selection.model.id).toBe('gpt-5.1');
  });

  it('refuses account/Chat/Workers AI wire ids and wrong-family addresses without selecting another credential', () => {
    responses();
    for (const id of ['openai/gpt-5.1', '@cf/openai/gpt-oss-120b', 'claude-sonnet-4-5']) {
      expect(compatibility({ id, name: id }).result.status).toBe('incompatible');
    }
    for (const url of ['https://api.cloudflare.com/client/v4/accounts/account/ai/v1',
      'https://gateway.ai.cloudflare.com/v1/account/gateway/anthropic', `${baseUrl}/compat`, `${baseUrl}?key=public`]) {
      const wrong = { ...connection(), endpointOverrides: [{ endpointTemplateId: 'cloudflare-responses', baseUrl: url }] };
      expect(() => resolveEffectiveProviderEndpointV1({ connection: wrong, template: responses() })).toThrow();
    }
    const provider = source();
    const transport = provider.credential!.transports.find(row => row.protocols.includes('openai-responses'))!;
    expect(() => selectProviderRuntimeCredentialTransportV1({ agent, protocol: 'openai-responses',
      transports: [...provider.credential!.transports, { ...transport, id: 'ambiguous-responses' }] })).toThrow(/Multiple/);
  });

  it('keeps manual models and declared reasoning controls across reload, with no probe or invented authentication result', () => {
    responses();
    const provider = source();
    expect(provider.catalog.manualModelPolicy).toBe('allowed');
    expect(provider.usageSources ?? []).toEqual([]);
    const catalog = ProviderConnectionsCatalogV1Schema.parse(JSON.parse(JSON.stringify({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [connection()],
      manualModelsByConnectionId: { [connection().id]: [{ id: model.id, addedAt: 1, reasoningEffortLevels: ['low', 'medium', 'high'] }] } })));
    const projection = projectAccountProviderModelsV1({ catalog,
      definitions: [{ contributionKey, definition: provider, provenance: 'first_party' }], agent,
      request: { agentTargetKey, mode: 'management' } });
    expect(projection.status).toBe('success');
    if (projection.status !== 'success') throw new Error('Expected Account model projection');
    expect(projection.groups[0]?.rows).toHaveLength(1);
    expect(projection.groups[0]?.rows[0]).toMatchObject({ ref: { modelId: 'gpt-5.1' }, confidence: 'account_unverified',
      compatibility: { result: { status: 'experimental', selectedProtocol: 'openai-responses' }, confirmed: false },
      endpointHealth: 'not_checked', sources: { manual: true, probe: false } });
    expect(projection.groups[0]?.rows[0]?.descriptor.modelOptions?.[0]?.options?.map(row => row.value)).toEqual(['low', 'medium', 'high']);
  });
});

describe('Cloudflare fixed account Chat conformance', () => {
  const chatTarget = 'agent:happier.agent.opencode/opencode';
  const chatAgent = OPENCODE_MANIFEST.contributes.agents[0]!.providerRequirements!;
  const chatModel = { id: 'custom/support-fast', name: 'Support alias' };
  const chatBaseUrl = 'https://api.cloudflare.com/client/v4/accounts/account/ai/v1';
  function chat() {
    const endpoint = source().endpointTemplates.find(row => row.id === 'cloudflare-chat');
    expect(endpoint, 'The natively characterized account Chat family must be contributed').toBeDefined();
    if (!endpoint) throw new Error('Missing account Chat endpoint');
    return endpoint;
  }
  function chatConnection() {
    return ProviderConnectionV1Schema.parse({ ...connection(), endpointOverrides: [{
      endpointTemplateId: 'cloudflare-chat', baseUrl: chatBaseUrl, publicHeaders: { 'cf-aig-gateway-id': 'gateway' },
    }] });
  }
  function chatCompatibility(selectedModel = chatModel) {
    const provider = source();
    return resolveProviderBindingCompatibilityWithFingerprintV1({ agentTargetKey: chatTarget, agent: chatAgent,
      adapterVersion: openCodeAdapter.adapterVersion, endpoints: provider.endpointTemplates,
      credential: provider.credential, model: selectedModel, compatibilityOverrides: provider.compatibilityOverrides });
  }

  it('retains the gateway alias and bearer policy through Account reload and the real OpenCode materializer', async () => {
    const provider = source();
    const endpoint = chat();
    const effective = resolveEffectiveProviderEndpointV1({ connection: chatConnection(), template: endpoint });
    expect(effective).toMatchObject({ ready: true, baseUrl: chatBaseUrl,
      publicHeaders: { ...policies, 'cf-aig-gateway-id': 'gateway' } });
    const selected = chatCompatibility();
    expect(selected.result).toMatchObject({ status: 'experimental', selectedProtocol: 'openai-chat' });
    const transport = selectProviderRuntimeCredentialTransportV1({ agent: chatAgent, protocol: endpoint.protocol,
      transports: provider.credential!.transports });
    expect(transport).toMatchObject({ destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } });
    expect(transport?.additionalCredentials ?? []).toEqual([]);
    if (!transport || !effective.baseUrl) throw new Error('Missing admitted Chat binding');
    const prepared = openCodeAdapter.prepare({ v: 1, connectionId: connection().id, agentTargetKey: chatTarget });
    const output = await openCodeAdapter.materialize({ v: 1, prepared,
      binding: { v: 1, agentTargetKey: chatTarget, contributionKey,
        selection: { connectionId: connection().id, model: chatModel },
        endpoint: { endpointTemplateId: endpoint.id, protocol: endpoint.protocol,
          normalizedUrl: effective.baseUrl, publicHeaders: effective.publicHeaders },
        compatibilityFingerprint: selected.compatibilityFingerprint, runtimeCredentialTransport: transport },
      credential: { kind: 'apiKey', transport, value: 'cf-u2-chat-synthetic-token' } });
    if (output.kind !== 'spawnEnv') throw new Error('Expected OpenCode launch environment');
    const configContent = output.env.find(row => row.name === OPENCODE_CONFIG_CONTENT_ENV_KEY)?.value;
    if (!configContent) throw new Error('Expected admitted OpenCode configuration');
    const config = JSON.parse(configContent);
    expect(config).toMatchObject({ model: `${prepared.adapterBindingKey}/${chatModel.id}`, provider: {
      [prepared.adapterBindingKey!]: { npm: '@ai-sdk/openai-compatible',
        options: { baseURL: chatBaseUrl, apiKey: '{env:HAPPIER_OPENCODE_PROVIDER_API_KEY}',
          headers: { ...policies, 'cf-aig-gateway-id': 'gateway' } },
        models: { [chatModel.id]: { name: chatModel.name } } },
    } });
    expect(configContent).not.toContain('cf-u2-chat-synthetic-token');
    expect(output.env).toContainEqual({ name: 'HAPPIER_OPENCODE_PROVIDER_API_KEY', value: 'cf-u2-chat-synthetic-token', source: 'provider' });
    const catalog = ProviderConnectionsCatalogV1Schema.parse(JSON.parse(JSON.stringify({
      ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [chatConnection()],
      manualModelsByConnectionId: { [connection().id]: [{ id: chatModel.id, addedAt: 1 }] },
    })));
    const projection = projectAccountProviderModelsV1({ catalog,
      definitions: [{ contributionKey, definition: provider, provenance: 'first_party' }], agent: chatAgent,
      request: { agentTargetKey: chatTarget, mode: 'management' } });
    expect(projection).toMatchObject({ status: 'success', groups: [{ rows: [{
      ref: { modelId: chatModel.id }, confidence: 'account_unverified', endpointHealth: 'not_checked',
      compatibility: { confirmed: false, result: { status: 'experimental', selectedProtocol: 'openai-chat' } },
    }] }] });
    expect(provider.usageSources ?? []).toEqual([]);
  });

  it('refuses native wire ids, missing routing policy, wrong-family URLs and ambiguous Chat transports', () => {
    const endpoint = chat();
    for (const id of ['gpt-4.1', 'claude-sonnet-4-5']) {
      expect(chatCompatibility({ id, name: id }).result.status).toBe('incompatible');
    }
    for (const baseUrl of ['https://gateway.ai.cloudflare.com/v1/account/gateway/openai',
      `${chatBaseUrl}/compat`, `${chatBaseUrl}?gateway=gateway`]) {
      expect(() => resolveEffectiveProviderEndpointV1({ template: endpoint, connection: {
        ...chatConnection(), endpointOverrides: [{ endpointTemplateId: endpoint.id, baseUrl,
          publicHeaders: { 'cf-aig-gateway-id': 'gateway' } }],
      } })).toThrow();
    }
    const missingGateway = resolveEffectiveProviderEndpointV1({ template: endpoint, connection: {
      ...chatConnection(), endpointOverrides: [{ endpointTemplateId: endpoint.id, baseUrl: chatBaseUrl }],
    } });
    expect(missingGateway.ready).toBe(false);
    const provider = source();
    const transport = provider.credential!.transports.find(row => row.protocols.includes('openai-chat'))!;
    expect(() => selectProviderRuntimeCredentialTransportV1({ agent: chatAgent, protocol: 'openai-chat',
      transports: [...provider.credential!.transports, { ...transport, id: 'ambiguous-chat' }] })).toThrow(/Multiple/);
  });
});
