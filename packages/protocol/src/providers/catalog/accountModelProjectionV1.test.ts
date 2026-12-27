import { describe, expect, it } from 'vitest';
import { DEEPSEEK_PROVIDER_CONTRIBUTION } from '../../../../plugins/deepseek/src/provider/contribution.js';
import { KILO_GATEWAY_PROVIDER_CONTRIBUTION } from '../../../../plugins/kilo/src/provider/contribution.js';
import { ProviderContributionV1Schema } from '../contributions/v1.js';
import { ProviderConnectionV1Schema } from '../connections/v1.js';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } from '../connections/connectionRowsV1.js';
import type { AgentProviderRequirementsV1 } from '../compatibility/v1.js';
import { projectAccountProviderCatalogCountsV1, projectAccountProviderConnectionModelsV1, projectAccountProviderModelsV1 } from './accountModelProjectionV1.js';
import { serializeModelVisibilityRefV1 } from '../selection/v1.js';
import { DaemonProviderModelProjectionResponseV1Schema } from '../../rpc/providers.js';
import { resolveProviderBindingCompatibilityWithFingerprintV1 } from '../compatibility/resolve.js';
import { projectProviderModelReasoningForAgent, readProviderReasoningEffortOption } from './reasoningEffort.js';

const agentTargetKey = 'agent:happier.agent.claude/claude';
const agent: AgentProviderRequirementsV1 = {
  acceptsProtocols: ['anthropic'], required: { streaming: true, toolRoundTrips: true },
  credentialSupport: { supportsNoAuth: true, apiKeyTransports: [{ protocol: 'anthropic',
    destination: { kind: 'httpHeader', names: ['x-api-key'], formats: ['raw'] } }] },
  authIsolation: { suppressConnectedServiceIds: ['claude-subscription'], ownedEnvKeys: [] },
  materialization: 'spawnEnv', applyPolicy: 'live', supportsFreeformModelIds: true,
};
const connection = ProviderConnectionV1Schema.parse({ v: 1, id: 'pc_deepseek',
  source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
  role: 'named', displayName: 'Work', displayNameMode: 'custom', revision: 3, createdAt: 1, updatedAt: 2 });
const definitions = [{ contributionKey: 'happier.provider.deepseek/deepseek',
  definition: ProviderContributionV1Schema.parse(DEEPSEEK_PROVIDER_CONTRIBUTION), provenance: 'first_party' as const }];
const staticDeepSeekModelIds = DEEPSEEK_PROVIDER_CONTRIBUTION.catalog.staticModels.map(model => model.id);
const catalog = { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, connections: [connection],
  manualModelsByConnectionId: { pc_deepseek: [{ id: 'private-model', name: 'Private', addedAt: 2 }] } };
const request = { agentTargetKey, mode: 'management' as const };

describe('Account Provider model projection', () => {
  it('requires a Machine for native Agent inventory with selected Connected Account bindings', () => {
    const result = projectAccountProviderModelsV1({ catalog, definitions, agent, request: {
      agentTargetKey,
      mode: 'native_inventory',
      connectedServices: { v: 2, bindingsByServiceId: {
        'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'profile', profileId: 'work' },
      } },
    } });
    expect(result).toMatchObject({ status: 'error', error: { code: 'provider_machine_unavailable' } });
  });

  it('offers the native Kilo Responses route when the Account has the selected credential slot', () => {
    const contributionKey = 'happier.agent.kilo/kilo-gateway';
    const kiloConnection = ProviderConnectionV1Schema.parse({ ...connection, id: 'pc_kilo',
      source: { kind: 'contribution', contributionKey } });
    const definition = ProviderContributionV1Schema.parse(KILO_GATEWAY_PROVIDER_CONTRIBUTION);
    const model = { id: 'vendor/private-model', name: 'Private', addedAt: 2 };
    const project = (bindings: typeof catalog.secretBindingsByConnectionId) => projectAccountProviderModelsV1({
      catalog: { ...catalog, connections: [kiloConnection], manualModelsByConnectionId: { [kiloConnection.id]: [model] },
        secretBindingsByConnectionId: bindings },
      definitions: [{ contributionKey, definition, provenance: 'first_party' }],
      agent: { ...agent, acceptsProtocols: ['openai-responses'],
        credentialSupport: { supportsNoAuth: false, apiKeyTransports: [{ protocol: 'openai-responses',
          destination: { kind: 'httpHeader', names: ['authorization'], formats: ['bearer'] } }] } },
      request: { agentTargetKey: 'agent:happier.agent.pi/pi', sourceConnectionId: kiloConnection.id },
    });
    const account = project({ [kiloConnection.id]: { account: { apiKey: 'secret-account' } } });
    expect(account).toMatchObject({ status: 'success', groups: [{ rows: [
      { ref: { modelId: model.id }, confidence: 'account_unverified', compatibility: { confirmed: true } },
    ] }] });
    for (const bindings of [{}, { [kiloConnection.id]: { byMachineId: { 'machine-a': { apiKey: 'secret-machine' } } } },
      { [kiloConnection.id]: { account: { billingKey: 'secret-billing' } } }]) {
      expect(project(bindings)).toMatchObject({ status: 'success', groups: [] });
    }
  });

  it('does not offer Provider effort that the model explicitly disables', () => {
    const model = { id: 'disabled', name: 'Disabled', capabilities: { reasoningControls: 'unsupported' as const },
      modelOptions: [{ id: 'reasoning_effort', name: 'Thinking', type: 'select', currentValue: 'high',
        options: [{ value: 'high', name: 'High' }] }] };
    expect(projectProviderModelReasoningForAgent(model, { supportsReasoningEffort: true }).modelOptions).toBeUndefined();
  });
  it('offers declared model effort only when the selected Agent can apply it', () => {
    const withEffort = { ...catalog, manualModelsByConnectionId: { pc_deepseek: [
      { id: 'private-model', addedAt: 2, reasoningEffortLevels: ['low', 'high', 'max'] as ['low', 'high', 'max'] },
    ] } };
    for (const supportsReasoningEffort of [false, true]) {
      const result = projectAccountProviderModelsV1({ catalog: withEffort, definitions,
        agent: { ...agent, ...(supportsReasoningEffort ? { supportsReasoningEffort: true as const } : {}) }, request });
      expect(result.status).toBe('success');
      if (result.status !== 'success') throw new Error('Expected projection');
      const model = result.groups.flatMap(group => group.rows).find(row => row.ref.modelId === 'private-model')?.descriptor;
      expect(model?.modelOptions?.find(option => option.id === 'reasoning_effort')?.options?.map(option => option.value))
        .toEqual(supportsReasoningEffort ? ['low', 'high', 'max'] : undefined);
    }
  });
  it('lists a manual model with the reasoning levels it declares', () => {
    const declared = { ...catalog, manualModelsByConnectionId: { pc_deepseek: [
      { id: 'private-model', addedAt: 2, reasoningEffortLevels: ['low', 'high'] as ['low', 'high'] },
      { id: 'plain-model', addedAt: 3 },
    ] } };
    const rows = projectAccountProviderConnectionModelsV1({ catalog: declared, connection, source: definitions[0]!.definition });
    expect(readProviderReasoningEffortOption(rows.find(row => row.id === 'private-model')!.descriptor!)?.options?.map(option => option.value))
      .toEqual(['low', 'high']);
    expect(rows.find(row => row.id === 'plain-model')!.descriptor).toBeUndefined();
  });
  it('summarizes the same static/manual membership and per-model visibility as Account management', () => {
    const sourceCatalog = definitions[0]!.definition.catalog;
    const duplicateStaticId = ('staticModels' in sourceCatalog ? sourceCatalog.staticModels : [])[0]!.id;
    const hiddenRef = serializeModelVisibilityRefV1({ scope: 'allAgents', providerConnectionId: connection.id, modelId: duplicateStaticId });
    const countedCatalog = { ...catalog,
      connections: [connection, { ...connection, id: 'pc_missing', source: { kind: 'contribution' as const, contributionKey: 'missing.provider/source' } }],
      manualModelsByConnectionId: { [connection.id]: [
        { id: duplicateStaticId, name: 'Manual override', addedAt: 2 }, { id: 'private-model', name: 'Private', addedAt: 2 },
      ] }, modelVisibilityByRef: { [hiddenRef]: 'hidden' as const },
      modelPickerVisibilityByConnectionId: { [connection.id]: false },
    };
    const rows = projectAccountProviderConnectionModelsV1({ catalog: countedCatalog, connection, source: definitions[0]!.definition });
    expect(rows).toHaveLength(3);
    expect(rows.find(row => row.id === duplicateStaticId)).toMatchObject({ source: 'manual', visibility: 'hidden_all_agents' });
    expect(projectAccountProviderCatalogCountsV1({ catalog: countedCatalog, definitions })).toEqual({
      [connection.id]: { shown: 2, total: 3 },
    });
    expect(projectAccountProviderCatalogCountsV1({ catalog: countedCatalog, definitions: [] })).toEqual({});
    expect(projectAccountProviderCatalogCountsV1({ catalog: { ...countedCatalog, manualModelsByConnectionId: {}, modelVisibilityByRef: {} }, definitions }))
      .toEqual({ [connection.id]: { shown: 2, total: 2 } });
  });
  it('names no number for a Provider whose models are asked from its address, instead of none', () => {
    const probed = [{ contributionKey: 'happier.agent.kilo/kilo-gateway', provenance: 'first_party' as const,
      definition: ProviderContributionV1Schema.parse(KILO_GATEWAY_PROVIDER_CONTRIBUTION) }];
    const kilo = ProviderConnectionV1Schema.parse({ ...connection, id: 'pc_kilo',
      source: { kind: 'contribution', contributionKey: 'happier.agent.kilo/kilo-gateway' } });
    const unasked = { ...catalog, connections: [kilo], manualModelsByConnectionId: {} };
    expect(projectAccountProviderCatalogCountsV1({ catalog: unasked, definitions: probed })).toEqual({});
    expect(projectAccountProviderCatalogCountsV1({ definitions: probed, catalog: { ...unasked,
      manualModelsByConnectionId: { pc_kilo: [{ id: 'private-model', name: 'Private', addedAt: 2 }] } } }))
      .toEqual({ pc_kilo: { shown: 1, total: 1 } });
  });
  it('shows real compatible static/manual models without machine, grant, probe, or confirmation', () => {
    const result = projectAccountProviderModelsV1({ catalog, definitions, agent, request });
    expect(result.status).toBe('success');
    if (result.status !== 'success') return;
    expect(DaemonProviderModelProjectionResponseV1Schema.safeParse(result).success).toBe(true);
    expect(result.groups[0]?.rows.map(row => row.ref.modelId)).toEqual([...staticDeepSeekModelIds, 'private-model']);
    expect(result.groups[0]?.authorization.authorized).toBe(false);
    for (const row of result.groups[0]!.rows) {
      expect(row.compatibility.result.status).toBe('experimental');
      expect(row.compatibility.confirmed).toBe(true);
      const runtimeCompatibility = resolveProviderBindingCompatibilityWithFingerprintV1({ agentTargetKey,
        endpoints: definitions[0]!.definition.endpointTemplates, credential: definitions[0]!.definition.credential,
        agent, model: row.descriptor, adapterVersion: 1 });
      expect(row.compatibility.compatibilityFingerprint).not.toBe(runtimeCompatibility.compatibilityFingerprint);
      expect(row.endpointHealth).toBe('not_checked');
      expect(row.loadState).toBe('unknown');
      expect(row.sources.probe).toBe(false);
      expect(row.confidence).toBe('account_unverified');
    }
  });
  it('keeps incompatible and unavailable Agent declarations out, using actual protocol requirements', () => {
    const incompatible: AgentProviderRequirementsV1 = { ...agent, acceptsProtocols: ['openai-responses'] };
    const result = projectAccountProviderModelsV1({ catalog, definitions, agent: incompatible, request });
    expect(result).toMatchObject({ status: 'success', groups: [] });
    expect(projectAccountProviderModelsV1({ catalog, definitions, agent: null, request }))
      .toMatchObject({ status: 'error', error: { code: 'provider_agent_runtime_unsupported' } });
  });
  it('shares source and per-model visibility while retaining the exact current hidden ref', () => {
    const hiddenCatalog = { ...catalog, modelPickerVisibilityByConnectionId: { pc_deepseek: false } };
    const input = { catalog: hiddenCatalog, definitions, agent, request: { agentTargetKey } };
    expect(projectAccountProviderModelsV1(input)).toMatchObject({ status: 'success', groups: [], hiddenSources: [{ modelCount: 3 }] });
    expect(projectAccountProviderModelsV1({ ...input, request: { agentTargetKey,
      currentSelection: { agentTargetKey, providerConnectionId: connection.id, modelId: 'private-model' } } }))
      .toMatchObject({ status: 'success', groups: [{ rows: [{ ref: { modelId: 'private-model' } }] }] });
  });
  it('retains a two-sided freeform selection and reports missing source intent without native fallback', () => {
    const currentSelection = { agentTargetKey, providerConnectionId: connection.id, modelId: 'unlisted-model' };
    const input = { catalog, definitions, agent, request: { agentTargetKey, currentSelection } };
    const result = projectAccountProviderModelsV1(input);
    expect(result).toMatchObject({ status: 'success', currentSelectionRecovery: null,
      groups: [{ rows: expect.arrayContaining([expect.objectContaining({ ref: currentSelection,
        descriptor: { id: 'unlisted-model', name: 'unlisted-model' },
        sources: { manual: false, static: false, probe: false }, confidence: 'account_unverified',
        compatibility: expect.any(Object), endpointHealth: 'not_checked',
        catalog: expect.objectContaining({ stale: true, selectionRecovery: true }),
        loadState: 'unknown', visibility: 'visible' })]) }] });
    expect(projectAccountProviderModelsV1({ ...input, definitions: [] })).toMatchObject({ status: 'success',
      currentSelectionRecovery: { kind: 'contribution_unavailable', ref: currentSelection,
        error: { code: 'provider_contribution_unavailable', connectionId: connection.id } } });
    expect(projectAccountProviderModelsV1({ ...input, catalog: { ...catalog, connections: [] } })).toMatchObject({ status: 'success',
      currentSelectionRecovery: { kind: 'connection_missing', ref: currentSelection,
        error: { code: 'provider_connection_not_found', connectionId: connection.id } } });
    expect(projectAccountProviderModelsV1({ ...input, agent: { ...agent, supportsFreeformModelIds: false } })).toMatchObject({ status: 'success',
      currentSelectionRecovery: { kind: 'model_not_found', ref: currentSelection,
        error: { code: 'provider_model_not_found', connectionId: connection.id } } });
  });
  it('preserves source-off when every model is retained as a favorite, default or current selection', () => {
    const refs = [...staticDeepSeekModelIds, 'private-model'].map(modelId => ({
      agentTargetKey, providerConnectionId: connection.id, modelId,
    }));
    const input = { catalog: { ...catalog, modelPickerVisibilityByConnectionId: { pc_deepseek: false } },
      definitions, agent, defaultsByAgentTargetKey: { [agentTargetKey]: { v: 1 as const, ref: refs[1]!, updatedAt: 1 } },
      request: { agentTargetKey, currentSelection: refs[0], favoriteSelections: [refs[2]!] } };
    const result = projectAccountProviderModelsV1(input);
    expect(result).toMatchObject({ status: 'success', groups: [{ rows: expect.any(Array) }],
      hiddenSources: [{ connectionId: connection.id, modelCount: 0 }] });
    expect(DaemonProviderModelProjectionResponseV1Schema.safeParse(result).success).toBe(true);
    if (result.status === 'success') expect(result.groups[0]?.rows).toHaveLength(3);
    expect(projectAccountProviderModelsV1({ ...input,
      catalog: { ...input.catalog, modelPickerVisibilityByConnectionId: { pc_deepseek: true } } }))
      .toMatchObject({ status: 'success', hiddenSources: [] });
  });
});
