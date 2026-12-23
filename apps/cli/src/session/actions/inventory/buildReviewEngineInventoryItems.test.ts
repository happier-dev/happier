import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountSettingsSchema, buildBackendTargetKeyV2, PluginAgentContributionV2Schema, type ActionExecutorDeps } from '@happier-dev/protocol';
import { AcpCatalogRecordV1Schema, type AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';

import { projectManifestAgentContribution } from '@/plugins/projection/registry/projectManifestAgentContribution';
import { readReviewNarratorOptions } from '@happier-dev/protocol/inputs/inputOptions';
import { readAgentTargetReadinessV1 } from '@happier-dev/protocol/actions/executor/agents/agentBackendReadiness';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { REVIEW_IMPORT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createInMemoryReviewRecordPortV1 } from '../../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { ExecutionRunStartRequestSchema } from '@happier-dev/protocol/execution/runs/startRequest';
import { parseBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildExecutionRunProfileCatalog } from '@/agent/executionRuns/profiles/intentRegistry';
import { resolveMuseModelCapabilities } from '../../../../../../packages/plugins/muse/src/modelFacts';

const registryMocks = vi.hoisted(() => ({
  getReloadState: vi.fn<() => { activeRegistry: object | null }>(() => ({ activeRegistry: null })),
  isRuntimeRegistryCurrent: vi.fn(() => true),
}));

vi.mock('@/plugins/runtime/reload/singleton', () => ({
  pluginReloadController: {
    getState: registryMocks.getReloadState,
    isRuntimeRegistryCurrent: registryMocks.isRuntimeRegistryCurrent,
  },
}));

import { buildReviewEngineInventory, buildReviewEngineInventoryItems as buildReviewInventory } from './buildReviewEngineInventoryItems';
const emptyCatalog = { status: 'ready', revision: 1, record: { v: 1, definitions: [] } } satisfies AcpCatalogSnapshotV1;
const buildReviewEngineInventoryItems = (params: Parameters<typeof buildReviewInventory>[0]) => buildReviewInventory({
  acpCatalogSnapshot: emptyCatalog, ...params,
});

function runCapableAgent(id: 'claude' | 'codex' | 'coderabbit' | 'deepsec') {
  const { pluginId, localId } = BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[id];
  return projectManifestAgentContribution({
    pluginId, provenance: 'first_party', source: { kind: 'bundled' },
    definition: PluginAgentContributionV2Schema.parse({ id: localId, title: id, primary: 'executionRuns',
      runtime: { kind: 'custom' }, capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true } } }),
  });
}

function reviewRegistry(agents: readonly ReturnType<typeof projectManifestAgentContribution>[]) {
  return { agentDefinitionsById: new Map(agents.map(agent => [agent.id, agent])), executionRunProfiles: [] };
}

describe('buildReviewEngineInventoryItems', () => {
  it.each([false, true])('admits a saved Review import without its native launcher subject to Account policy (disabled: %s)', async disabled => {
    const agent = projectManifestAgentContribution({
      pluginId: 'acme.review', provenance: 'external', source: { kind: 'path' },
      definition: PluginAgentContributionV2Schema.parse({ id: 'reviewer', title: 'Reviewer',
        primary: 'executionRuns', runtime: { kind: 'custom' },
        capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true } } }),
    });
    const profileCatalog = buildExecutionRunProfileCatalog([{
      pluginId: 'acme.review', sourceCustody: { kind: 'managed', immutableGenerationId: 'saved-review', installSource: 'archive' },
      definition: { id: 'review', intent: 'review', title: 'Saved review', promptAsset: 'prompt', compatibleAgents: ['reviewer'],
        defaults: { retention: 'ephemeral', runClass: 'bounded', io: 'streaming' }, metadata: { savedReviewImport: true } },
    }], { resolveAgentIdentity: id => id === agent.id || id === 'reviewer' ? agent.identity ?? null : null });
    const readNativeOfferedModel = vi.fn(async () => undefined);
    const inventory: Parameters<typeof buildReviewEngineInventory>[0] = {
      acpCatalogSnapshot: emptyCatalog, profileCatalog,
      registrySnapshot: { agentDefinitionsById: new Map([[agent.id, agent]]), executionRunProfiles: [] },
      readReadiness: async () => ['notInstalled'],
      readNativeOfferedModel,
    };
    const records = createInMemoryReviewRecordPortV1();
    const executor = createActionExecutor({
      reviewRecords: () => records,
      reviewEnginesList: async args => buildReviewEngineInventory({ ...inventory, ...args,
        ...(disabled ? { accountSettings: AccountSettingsSchema.parse({ backendEnabledByTargetKey: {
          [buildBackendTargetKeyV2({ kind: 'agent', identity: agent.identity! })]: false,
        } }) } : {}),
      }),
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: 'review-machine' }),
      executionRunStart: async () => ({ runId: 'import-run', callId: 'import-call', sidechainId: 'import-call' }),
    });
    const launchInventory = await buildReviewEngineInventory(inventory);
    expect(launchInventory.items[0]).toMatchObject({ available: false, unavailableCode: 'notInstalled',
      capabilities: { savedReviewImport: true } });
    const machine = { machineId: 'review-machine', serverId: 'review-home' };
    const options = await executor.execute('action.options.resolve', {
      actionId: REVIEW_IMPORT_ACTION_ID_V1, fieldPath: 'engineId', machine, includeDisabled: true,
    }, { surface: 'cli', authority: 'present_user', serverId: machine.serverId });
    expect(options).toMatchObject({ ok: true, result: { options: [disabled
      ? { label: 'Reviewer', disabled: true } : { label: 'Reviewer' }] } });
    expect(readNativeOfferedModel).not.toHaveBeenCalled();
    const outcome = await executor.execute(REVIEW_IMPORT_ACTION_ID_V1, { engineId: agent.id, document: '{"findings":[]}' }, {
      surface: 'cli', authority: 'present_user', runtimeAccountId: 'requester', executionRunTargetMachineId: 'review-machine',
    });
    expect(outcome).toMatchObject(disabled ? { ok: false, errorCode: 'account_disabled' }
      : { ok: true, result: { results: [{ ok: true, result: { runId: 'import-run' } }] } });
  });

  it('projects declared runner targets and Provider protocols without replacing standard Agent readiness', async () => {
    const runnerAgents = [{
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      providerProtocols: ['openai-responses'],
    }];
    const engine = projectManifestAgentContribution({
      pluginId: 'acme.review', provenance: 'external', source: { kind: 'path' },
      definition: PluginAgentContributionV2Schema.parse({
        id: 'panel', title: 'Panel', primary: 'executionRuns', runtime: { kind: 'custom' },
        capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true } },
        runnerAgents, runnerSelection: 'perMember',
      }),
    });
    const items = await buildReviewEngineInventoryItems({
      registrySnapshot: { agentDefinitionsById: new Map([[engine.id, engine]]), executionRunProfiles: [] },
      readReadiness: async () => ['notInstalled'],
    });
    expect(items[0]).toMatchObject({ runnerAgents, runnerSelection: 'perMember', readiness: 'notInstalled', available: false });
  });

  it.each([false, true])('reads readiness only for the requested reviewer roster (empty %s)', async empty => {
    const agents = ['selected', 'unrelated'].map(id => projectManifestAgentContribution({
      pluginId: 'acme.review', provenance: 'external', source: { kind: 'path' },
      definition: PluginAgentContributionV2Schema.parse({ id, title: id, primary: 'executionRuns', runtime: { kind: 'custom' },
        capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true } } }),
    }));
    const selected = agents[0]!;
    const requested = empty ? [] : [selected.id];
    const readinessReads: string[][] = [];
    const inventory = await buildReviewEngineInventory({
      acpCatalogSnapshot: emptyCatalog,
      registrySnapshot: { agentDefinitionsById: new Map(agents.map(agent => [agent.id, agent])), executionRunProfiles: [] },
      engineIds: requested,
      readReadiness: async targets => { readinessReads.push([...targets]); return targets.map(() => 'ready' as const); },
    });
    expect(inventory.items.map(item => item.engineId)).toEqual(requested);
    expect(readinessReads).toEqual(empty ? [] : [[inventory.items[0]!.value]]);
  });

  it.each([true, false])('admits an explicitly connected Pi reviewer while preserving executable prerequisites (installed %s)', async installed => {
    const agent = projectManifestAgentContribution({ pluginId: 'happier.agent.pi', provenance: 'first_party', source: { kind: 'bundled' },
      definition: PluginAgentContributionV2Schema.parse({ id: 'pi', title: 'Pi', primary: 'sessions', runtime: { kind: 'custom' },
        capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }),
    });
    const machinesAgentsList: NonNullable<ActionExecutorDeps['machinesAgentsList']> = async () => ({ items: [{ agentId: agent.id, title: 'Pi', installed, version: null, latestVersion: null,
      update: { supported: false, command: null }, signIn: { status: 'signedOut', required: true, loginSupport: 'login_terminal' },
      platform: { supported: true }, install: { available: true, mode: 'manual', sizeBytes: null, guideUrl: null }, dependencies: [] }] });
    const inventory = await buildReviewEngineInventory({ acpCatalogSnapshot: emptyCatalog,
      registrySnapshot: { agentDefinitionsById: new Map([[agent.id, agent]]), executionRunProfiles: [] },
      readReadiness: targets => readAgentTargetReadinessV1({ machinesAgentsList,
        agentsConnectedDefaultRoutesRead: async () => ({ [agent.id]: 'native' as const }),
      }, 'machine-1', targets.map(parseBackendTargetKeyV2), {}),
    });
    const requests: ReturnType<typeof ExecutionRunStartRequestSchema.parse>[] = [];
    const records = createInMemoryReviewRecordPortV1();
    const executor = createActionExecutor({ reviewRecords: () => records, reviewEnginesList: async () => inventory,
      executionRunStart: async (_sessionId, input) => { requests.push(ExecutionRunStartRequestSchema.parse(input));
        return { runId: 'pi-review', callId: 'pi-call', sidechainId: 'pi-sidechain' }; },
    });
    const connectedServices = { v: 2 as const, bindingsByServiceId: { 'happier.agent.muse/muse-account': {
      source: 'connected' as const, selection: 'profile' as const, profileId: 'ca_13007abc-ac59-4acb-a4d4-1bfa5dce1538',
    } } };
    const result = await executor.execute('review.start', { sessionId: 'pi-session', scope: 'repository',
      instructions: 'Review the repository.', permissionMode: 'read-only', reviewers: [{ kind: 'engine', engineId: agent.id, connectedServices }],
    }, { surface: 'ui' });
    expect(result).toMatchObject({ ok: true, result: { results: [installed ? { ok: true } : { ok: false, errorCode: 'notInstalled' }] } });
    expect(inventory.items[0]?.readiness).toBe(installed ? 'needsSignIn' : 'notInstalled');
    expect(requests.map(request => request.connectedServices)).toEqual(installed ? [connectedServices] : []);
  });

  it.each([undefined, 201])('preserves the requested roster size without an implicit ceiling (limit %s)', async limit => {
    const agents = Array.from({ length: 202 }, (_, index) => projectManifestAgentContribution({
      pluginId: 'acme.review', provenance: 'external', source: { kind: 'path' },
      definition: PluginAgentContributionV2Schema.parse({ id: `reviewer-${index}`, title: `Reviewer ${index}`,
        primary: 'executionRuns', runtime: { kind: 'custom' },
        capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true } } }),
    }));
    const items = await buildReviewEngineInventoryItems({
      limit,
      registrySnapshot: { agentDefinitionsById: new Map(agents.map(agent => [agent.id, agent])), executionRunProfiles: [] },
    });
    expect(items.map(item => item.engineId)).toEqual(agents.slice(0, limit).map(agent => agent.id));
  });

  it('projects optional start consent from the selected profile option without deciding whether it is required', async () => {
    const agent = projectManifestAgentContribution({
      pluginId: 'acme.review', provenance: 'external', source: { kind: 'path' },
      definition: PluginAgentContributionV2Schema.parse({ id: 'reviewer', title: 'Reviewer',
        primary: 'executionRuns', runtime: { kind: 'custom' },
        capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true } } }),
    });
    const profileSourceCustody = { kind: 'managed', immutableGenerationId: 'cost-profile', installSource: 'archive' } as const;
    const profileCatalog = buildExecutionRunProfileCatalog(['costly', 'ordinary'].map(id => ({
      pluginId: 'acme.review', sourceCustody: profileSourceCustody,
      definition: { id, intent: 'review' as const, title: id, promptAsset: 'prompt', compatibleAgents: ['reviewer'],
        defaults: { retention: 'ephemeral' as const, runClass: 'bounded' as const, io: 'streaming' as const },
        ...(id === 'costly' ? {
          metadata: { reviewCostConsentOption: 'acceptCost' },
          optionsSchema: { type: 'object' as const, additionalProperties: false as const, properties: {
            acceptCost: { type: 'boolean' as const, title: 'Accept estimate', description: 'This review may be expensive.' },
          } },
        } : {}),
      },
    })), { resolveAgentIdentity: id => id === agent.id ? agent.identity ?? null : null });
    const inventory = await buildReviewEngineInventory({
      acpCatalogSnapshot: emptyCatalog, profileCatalog,
      registrySnapshot: { agentDefinitionsById: new Map([[agent.id, agent]]), executionRunProfiles: [] },
      profileSelections: [{ engineId: agent.id, profileId: 'acme.review/ordinary', profileSourceCustody }],
    });
    expect(inventory.items[0]).toHaveProperty('costConsent', {
      optionKey: 'acceptCost', title: 'Accept estimate', description: 'This review may be expensive.',
    });
    expect(inventory.selectionItems?.[0]).not.toHaveProperty('costConsent');
  });

  it('preserves repository-only profiles and generic repository reviewers through inventory selection', async () => {
    const agents = ['generic', 'clawpatch'].map(id => projectManifestAgentContribution({
      pluginId: 'acme.review', provenance: 'external', source: { kind: 'path' },
      definition: PluginAgentContributionV2Schema.parse({ id, title: id, primary: 'executionRuns', runtime: { kind: 'custom' },
        capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true } } }),
    }));
    const registrySnapshot = { agentDefinitionsById: new Map(agents.map(agent => [agent.id, agent])), executionRunProfiles: [] };
    const profileCatalog = buildExecutionRunProfileCatalog([{ pluginId: 'acme.review',
      sourceCustody: { kind: 'managed', immutableGenerationId: 'repository-profile', installSource: 'archive' }, definition: {
      id: 'clawpatch', title: 'clawpatch', intent: 'review', compatibleAgents: ['clawpatch'], promptAsset: 'prompt',
      metadata: { reviewScopes: ['repository'] },
      defaults: { retention: 'ephemeral', runClass: 'bounded', io: 'requestResponse' },
    } }], { resolveAgentIdentity: id => agents.find(agent => agent.id === id)?.identity ?? null });
    const list = (scope?: 'repository' | 'paths', includeDisabled = false) => buildReviewEngineInventory({
      acpCatalogSnapshot: emptyCatalog, registrySnapshot, profileCatalog, includeDisabled, ...(scope ? { scope } : {}),
    });
    const all = await list();
    expect(all.items.map(item => item.engineId)).toEqual(agents.map(agent => agent.id));
    expect(all.items.find(item => item.engineId === agents[1]!.id)?.reviewScopes).toEqual(['repository']);
    expect((await list('repository')).items.map(item => item.engineId)).toEqual(agents.map(agent => agent.id));
    expect((await list('paths')).items.map(item => item.engineId)).toEqual([agents[0]!.id]);
    const unavailable = await buildReviewEngineInventory({ acpCatalogSnapshot: emptyCatalog, registrySnapshot, profileCatalog,
      scope: 'paths', includeDisabled: true });
    expect(unavailable.items.find(item => item.engineId === agents[1]!.id)).toMatchObject({
      enabled: false, available: false, unavailableCode: 'review_scope_unsupported', reviewScopes: ['repository'],
    });
  });

  beforeEach(() => {
    registryMocks.getReloadState.mockReturnValue({ activeRegistry: null });
    registryMocks.isRuntimeRegistryCurrent.mockReturnValue(true);
  });

  it('returns the default and selected profile capabilities through Review engine discovery', async () => {
    const agent = projectManifestAgentContribution({
      pluginId: 'acme.review', provenance: 'external', source: { kind: 'path' },
      definition: PluginAgentContributionV2Schema.parse({ id: 'reviewer', title: 'Reviewer',
        primary: 'executionRuns', runtime: { kind: 'custom' },
        capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true } } }),
    });
    const profileSourceCustody = { kind: 'managed', immutableGenerationId: 'transcript-profile', installSource: 'archive' } as const;
    const profileCatalog = buildExecutionRunProfileCatalog(['native-cli', 'text-review'].map(id => ({
      pluginId: 'acme.review', sourceCustody: profileSourceCustody,
      definition: { id, intent: 'review' as const, title: id, promptAsset: 'prompt', compatibleAgents: ['reviewer'],
        defaults: { retention: 'ephemeral' as const, runClass: 'bounded' as const, io: 'streaming' as const },
        ...(id === 'native-cli' ? { metadata: { reviewInstructionsInput: 'unsupported', reviewScopes: ['worktree'], savedReviewImport: true } } : {}) },
    })), { resolveAgentIdentity: id => id === agent.id ? agent.identity ?? null : null });
    const inventoryInput = {
      acpCatalogSnapshot: emptyCatalog,
      registrySnapshot: { agentDefinitionsById: new Map([[agent.id, agent]]), executionRunProfiles: [] },
      profileCatalog,
      profileSelections: [{ engineId: agent.id, profileId: 'acme.review/text-review', profileSourceCustody }],
    };
    const executor = createActionExecutor({ reviewEnginesList: async args => buildReviewEngineInventory({ ...inventoryInput, ...args }) });
    const action = await executor.execute('review.engines.list', { sessionId: 'review-session', profileSelections: inventoryInput.profileSelections }, {
      surface: 'cli', authority: 'present_user',
    });
    if (!action.ok) throw new Error(action.errorCode);
    expect(action).toMatchObject({ ok: true, result: {
      items: [{ profileId: 'acme.review/native-cli', capabilities: { sessionTranscript: false, savedReviewImport: true } }],
      selectionItems: [{ profileId: 'acme.review/text-review', capabilities: { sessionTranscript: true } }],
    } });
    expect(action.result).not.toHaveProperty('selectionItems.0.capabilities.savedReviewImport');
    const stale = { engineId: agent.id, profileId: 'acme.review/text-review',
      profileSourceCustody: { ...profileSourceCustody, immutableGenerationId: 'previous-generation' } };
    const mixed = await executor.execute('review.engines.list', {
      sessionId: 'review-session', includeDisabled: true,
      profileSelections: [stale, ...inventoryInput.profileSelections],
    }, { surface: 'cli', authority: 'present_user' });
    expect(mixed).toMatchObject({ ok: true, result: {
      items: [{ profileId: 'acme.review/native-cli', enabled: true }],
      selectionItems: [
        { ...stale, enabled: false, unavailableCode: 'execution_run_profile_stale' },
        { ...inventoryInput.profileSelections[0], enabled: true },
      ],
    } });
    const scopedInventory = await buildReviewEngineInventory({
      acpCatalogSnapshot: emptyCatalog, scope: 'paths', profileCatalog,
      registrySnapshot: { agentDefinitionsById: new Map([[agent.id, agent]]), executionRunProfiles: [] },
      profileSelections: [{ engineId: agent.id, profileId: 'acme.review/text-review', profileSourceCustody }],
    });
    expect(scopedInventory.items).toEqual([]);
    expect(scopedInventory.selectionItems).toEqual([expect.objectContaining({ profileId: 'acme.review/text-review',
      reviewScopes: ['worktree', 'paths', 'repository'] })]);
  });

  it.each([false, true])('reports actual Machine prerequisites and distinguishes an unreadable observation (%s)', async unreadable => {
    const agents = ['ready-agent', 'setup-agent'].map(id => projectManifestAgentContribution({
      pluginId: 'acme.review', provenance: 'external', source: { kind: 'path' },
      definition: PluginAgentContributionV2Schema.parse({ id, title: id, primary: 'sessions', runtime: { kind: 'custom' },
        capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }),
    }));
    const machinesAgentsList = vi.fn<NonNullable<ActionExecutorDeps['machinesAgentsList']>>(async () => {
      if (unreadable) throw new Error('Machine readiness reply unavailable');
      return { items: agents.map((agent, index) => ({
        agentId: agent.id, title: agent.id, installed: index === 0, version: null, latestVersion: null,
        update: { supported: false, command: null }, signIn: { status: 'signedIn', loginSupport: 'unsupported' },
        platform: { supported: true }, install: { available: true, mode: 'manual', sizeBytes: null, guideUrl: null }, dependencies: [],
      })) };
    });
    const inventoryInput = {
      registrySnapshot: { agentDefinitionsById: new Map(agents.map(agent => [agent.id, agent])), executionRunProfiles: [] },
      readReadiness: (targets: readonly string[]) => readAgentTargetReadinessV1({ machinesAgentsList }, 'machine-1', targets.map(parseBackendTargetKeyV2), {}),
    };
    const executor = createActionExecutor({ reviewEnginesList: args => buildReviewEngineInventory({ ...inventoryInput, ...args }) });
    const context = { surface: 'cli', authority: 'present_user' } as const;
    const result = await executor.execute('review.engines.list', { sessionId: 'review-session', includeDisabled: true }, context);
    expect(result).toMatchObject({ ok: true, result: { items: unreadable ? agents.map(agent => ({
      engineId: agent.id, enabled: false, available: false, readiness: 'unknown', unavailableCode: 'unknown',
    })) : [
      expect.objectContaining({ engineId: agents[0]!.id, available: true, readiness: 'ready' }),
      expect.objectContaining({ engineId: agents[1]!.id, available: false, readiness: 'notInstalled', unavailableCode: 'notInstalled' }),
    ] } });
    const decoderInventory = await executor.execute('review.engines.list', {
      sessionId: 'review-session', requireNativeStartReadiness: false,
    }, context);
    expect(decoderInventory).toMatchObject({ ok: true, result: { items: agents.map(agent => ({ engineId: agent.id, enabled: true })) } });
    expect(machinesAgentsList).toHaveBeenCalledTimes(1);

    // The Run start owns the prerequisites: an unreadable observation never refuses the Review.
    const executionRunStart = vi.fn<NonNullable<ActionExecutorDeps['executionRunStart']>>(async () => ({
      ok: true, runId: 'run-1', callId: 'call-1', sidechainId: 'side-1' }));
    const starter = createActionExecutor({ reviewEnginesList: args => buildReviewEngineInventory({ ...inventoryInput, ...args }), executionRunStart });
    const started = await starter.execute('review.start', { sessionId: 'review-session', scope: 'repository', cwd: '/repo',
      instructions: 'Review.', reviewers: [{ kind: 'engine', engineId: agents[0]!.id }],
      reviewRound: { reviewId: 'review-1', roundOrdinal: 1 } }, context);
    expect(started).toMatchObject({ ok: true, result: { results: [expect.objectContaining({ ok: true })] } });
    expect(executionRunStart).toHaveBeenCalledTimes(1);
  });

  it('projects the Account model resolved by the Run launch owner and omits the bare Agent default', async () => {
    const claude = runCapableAgent('claude');
    const codex = runCapableAgent('codex');
    const claudeTarget = buildBackendTargetKeyV2({ kind: 'agent', identity: claude.identity! });
    const accountSettings = AccountSettingsSchema.parse({ providerDefaultModelSelectionsByAgentTargetKeyV1: {
      [claudeTarget]: { v: 1, updatedAt: 1, ref: {
        agentTargetKey: claudeTarget, providerConnectionId: null, modelId: 'account-review-model',
      } },
    } });
    const items = await buildReviewEngineInventoryItems({ registrySnapshot: reviewRegistry([claude, codex]), accountSettings });
    expect(items.find(item => item.engineId === 'claude')).toMatchObject({ launchModelId: 'account-review-model' });
    expect(items.find(item => item.engineId === 'codex')).not.toHaveProperty('launchModelId');
    expect(items.find(item => item.engineId === 'codex')?.value).toBe(buildBackendTargetKeyV2({ kind: 'agent', identity: codex.identity! }));
  });

  it.each([undefined, false])('reads the native narration catalog only when requested (%s)', async includeNarrationCapabilities => {
    const registrySnapshot = reviewRegistry([runCapableAgent('codex')]);
    const probe = vi.fn(async ({ modelId }: { modelId: string }) => modelId === 'default'
      ? { id: modelId, name: 'Default', capabilities: { structuredOutput: 'supported' as const } } : undefined);
    const items = await buildReviewEngineInventoryItems({ registrySnapshot, includeNarrationCapabilities, readNativeOfferedModel: probe });
    expect(probe).toHaveBeenCalledTimes(includeNarrationCapabilities === false ? 0 : 1);
    expect(items).toMatchObject([{ engineId: 'codex', capabilities: { structuredNarration: includeNarrationCapabilities !== false } }]);
    expect(items[0]).not.toHaveProperty('launchModelId');
  });

  it.each([
    ['muse-spark-1.3-contributor', null, null, true],
    ['muse-spark-1.3', null, null, false],
    ['muse-spark-1.3-contributor', 'pc_fixture', null, true],
    ['muse-spark-1.3', 'pc_fixture', null, false],
    ['responses-only', 'pc_fixture', 'openai-chat', false],
    ['responses-only', 'pc_fixture', 'openai-responses', true],
  ] as const)('offers narration for selected model %s on connection %s and protocol %s', async (modelId, providerConnectionId, protocol, structuredNarration) => {
    const agent = projectManifestAgentContribution({
      pluginId: 'happier.agent.muse', provenance: 'first_party', source: { kind: 'bundled' },
      definition: PluginAgentContributionV2Schema.parse({
        id: 'muse', title: 'Muse', primary: 'sessions', runtime: { kind: 'custom' },
        capabilities: { sessions: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true } },
      }),
    });
    const targetKey = buildBackendTargetKeyV2({ kind: 'agent', identity: agent.identity! });
    const offeredModel = (offeredId: string) => ({
      id: offeredId, name: offeredId,
      ...(protocol ? { apiCapabilities: { openaiResponses: { structuredOutput: 'supported' as const } } }
        : { capabilities: resolveMuseModelCapabilities(offeredId) }),
    });
    const input = {
      accountSettings: AccountSettingsSchema.parse({ providerDefaultModelSelectionsByAgentTargetKeyV1: {
        [targetKey]: { v: 1, updatedAt: 1, ref: { agentTargetKey: targetKey, modelId, providerConnectionId } },
      } }),
      registrySnapshot: { agentDefinitionsById: new Map([[agent.id, agent]]), executionRunProfiles: [] },
      readNativeOfferedModel: vi.fn(async ({ modelId: offeredId }: { modelId: string }) => offeredModel(offeredId)),
      readProviderOfferedModel: vi.fn(async (ref: { providerConnectionId: string | null; modelId: string }) =>
        ref.providerConnectionId === 'pc_fixture'
          ? { model: offeredModel(ref.modelId), endpointProtocol: protocol ?? 'openai-chat' } : undefined),
    };
    const executor = createActionExecutor({
      reviewEnginesList: async args => buildReviewEngineInventory({ acpCatalogSnapshot: emptyCatalog, ...input, ...args }),
    });
    const machineId = 'review-machine';
    const context = { surface: 'ui', authority: 'present_user', externalActionTarget: { kind: 'machine', machineId } } as const;
    const target = { sessionId: null, machineId };
    const native = await executor.execute('review.engines.list', target, context);
    expect(native).toMatchObject({ ok: true, result: { items: [
      { engineId: agent.id, launchModelId: modelId, capabilities: { structuredNarration, sessionTranscript: true } },
    ] } });
    expect(input.readNativeOfferedModel).toHaveBeenCalledTimes(providerConnectionId === null ? 1 : 0);
    expect(input.readProviderOfferedModel).toHaveBeenCalledTimes(providerConnectionId === null ? 0 : 1);
    input.readNativeOfferedModel.mockClear();
    input.readProviderOfferedModel.mockClear();
    const saved = await executor.execute('review.engines.list', { ...target, requireNativeStartReadiness: false }, context);
    expect(saved).toMatchObject({ ok: true, result: { items: [{ engineId: agent.id, capabilities: { structuredNarration: false } }] } });
    expect(input.readNativeOfferedModel).not.toHaveBeenCalled();
    expect(input.readProviderOfferedModel).not.toHaveBeenCalled();
  });

  it('projects review engines from cold bundled Agent manifests without executable runtimes', async () => {
    expect(await buildReviewEngineInventoryItems({ engineIds: ['coderabbit', 'deepsec'] })).toEqual([
      expect.objectContaining({ engineId: 'coderabbit', value: buildBackendTargetKeyV2({
        kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.coderabbit,
      }), label: 'CodeRabbit' }),
      expect.objectContaining({ engineId: 'deepsec', value: buildBackendTargetKeyV2({
        kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.deepsec,
      }), label: 'DeepSec' }),
    ]);
  });

  it('admits enabled Agents with execution-run create support regardless of provenance or primary runtime', async () => {
    const sessions = (['claude', 'codex', 'opencode'] as const).map(id => projectManifestAgentContribution({
      pluginId: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[id].pluginId,
      provenance: 'first_party', source: { kind: 'bundled' },
      definition: PluginAgentContributionV2Schema.parse({ id, title: id, primary: 'sessions',
        runtime: { kind: 'custom' }, capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }),
    }));
    const external = (id: string, open: 'create' | 'resume') => projectManifestAgentContribution({
      pluginId: 'acme.review', provenance: 'external', source: { kind: 'path' },
      definition: PluginAgentContributionV2Schema.parse({ id, title: id, primary: 'executionRuns',
        runtime: { kind: 'custom' }, capabilities: { executionRuns: { open: [open], checkpoint: open === 'resume', stop: true } } }),
    });
    const reviewer = external('plugin-reviewer', 'create');
    const registrySnapshot = reviewRegistry([...sessions, reviewer, external('resume-only', 'resume')]);
    expect((await buildReviewEngineInventoryItems({ registrySnapshot })).map((item) => item.engineId)).toEqual([
      'claude', 'codex', 'opencode', reviewer.id,
    ]);
    expect((await buildReviewEngineInventoryItems({
      registrySnapshot,
      accountSettings: AccountSettingsSchema.parse({
        backendEnabledByTargetKey: {
          [buildBackendTargetKeyV2({ kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex })]: false,
          [buildBackendTargetKeyV2({ kind: 'backend', backendId: reviewer.id })]: false,
        },
      }),
    })).map((item) => item.engineId)).toEqual(['claude', 'opencode']);
  });

  it('projects Session-only and configured ACP reviewers with real catalog readiness and Account exclusions', async () => {
    const contribution = projectManifestAgentContribution({
      pluginId: 'happier.agent.custom-acp', provenance: 'first_party', source: { kind: 'bundled' },
      definition: PluginAgentContributionV2Schema.parse({ id: 'custom-acp', title: 'Custom ACP Agent',
        primary: 'sessions', runtime: { kind: 'custom' }, capabilities: { sessions: {
          open: ['create'], delivery: ['newTurn'], cancel: true,
        } } }),
    });
    const sessionAgent = projectManifestAgentContribution({
      pluginId: 'acme.review', provenance: 'external', source: { kind: 'path' },
      definition: PluginAgentContributionV2Schema.parse({ id: 'session-reviewer', title: 'Session reviewer',
        primary: 'sessions', runtime: { kind: 'custom' }, capabilities: { sessions: {
          open: ['create'], delivery: ['newTurn'], cancel: true,
        } } }),
    });
    const registrySnapshot = { agentDefinitionsById: new Map([contribution, sessionAgent].map(agent => [agent.id, agent])),
      executionRunProfiles: [] };
    const profileCatalog = buildExecutionRunProfileCatalog([]);
    // Machine inventory is the external OS/process observation; projection and readiness remain real.
    const machinesAgentsList: NonNullable<ActionExecutorDeps['machinesAgentsList']> = async () => ({ items: [
      { agentId: sessionAgent.id, installed: true },
      { agentId: contribution.id, definitionId: 'review-bot', installed: false },
    ].map(target => ({ ...target, title: target.agentId, version: null, latestVersion: null,
      update: { supported: false, command: null }, signIn: { status: 'signedIn', loginSupport: 'unsupported' },
      platform: { supported: true }, install: { available: true, mode: 'manual', sizeBytes: null, guideUrl: null }, dependencies: [],
    })) });
    const readReadiness = (targets: readonly string[]) => readAgentTargetReadinessV1({ machinesAgentsList },
      'machine-1', targets.map(parseBackendTargetKeyV2), {});
    const acpCatalogSnapshot = { status: 'ready', revision: 3, record: AcpCatalogRecordV1Schema.parse({
      v: 1, definitions: [{
        id: 'review-bot', name: 'review-bot', title: 'Review Bot', launch: { kind: 'command' as const, command: 'review-bot', args: [] },
         env: {}, capabilities: { supportsLoadSession: false, supportsModes: 'unknown', supportsModels: 'unknown',
          supportsConfigOptions: 'unknown', promptImageSupport: 'unknown' }, createdAt: 1, updatedAt: 1,
      }],
    }) } satisfies AcpCatalogSnapshotV1;
    const targetKey = buildBackendTargetKeyV2({
      kind: 'backend', backendId: 'review-bot', configuredBackendId: 'review-bot', sourceKind: 'configured',
    });
    const accountSettings = AccountSettingsSchema.parse({ providerDefaultModelSelectionsByAgentTargetKeyV1: {
      [targetKey]: { v: 1, updatedAt: 1, ref: { agentTargetKey: targetKey, providerConnectionId: null, modelId: 'configured-review-model' } },
    } });

    const params = { registrySnapshot, profileCatalog, acpCatalogSnapshot, readReadiness, accountSettings };
    const inventory = await buildReviewEngineInventory(params);
    expect(inventory.items).toEqual([
      expect.objectContaining({ engineId: sessionAgent.id, label: 'Session reviewer', enabled: true,
        available: true, readiness: 'ready' }),
      expect.objectContaining({ engineId: targetKey, value: targetKey, label: 'Review Bot', enabled: false,
        available: false, readiness: 'notInstalled', unavailableCode: 'notInstalled',
        capabilities: { structuredNarration: false, sessionTranscript: true }, launchModelId: 'configured-review-model' }),
    ]);
    const sessionTargetKey = buildBackendTargetKeyV2({ kind: 'agent', identity: sessionAgent.identity! });
    const disabledSettings = AccountSettingsSchema.parse({ ...accountSettings,
      backendEnabledByTargetKey: { [targetKey]: false, [sessionTargetKey]: false } });
    expect((await buildReviewEngineInventory({ ...params, accountSettings: disabledSettings })).items).toEqual([]);
    const disabled = await buildReviewEngineInventory({ ...params, accountSettings: disabledSettings, includeDisabled: true });
    expect(disabled.items).toEqual([
      expect.objectContaining({ engineId: sessionAgent.id, enabled: false, available: false, unavailableCode: 'account_disabled' }),
      expect.objectContaining({ engineId: targetKey, enabled: false, available: false, unavailableCode: 'account_disabled' }),
    ]);
  });

  it('labels an installed external review Agent with its own declared title', async () => {
    const contribution = projectManifestAgentContribution({ pluginId: 'acme.review', provenance: 'external', source: { kind: 'path' },
      definition: PluginAgentContributionV2Schema.parse({ id: 'reviewer', title: 'Acme Reviewer', primary: 'sessions',
        runtime: { kind: 'custom' }, capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }),
    });
    const registrySnapshot = reviewRegistry([contribution]);
    const targetKey = buildBackendTargetKeyV2({ kind: 'agent', identity: contribution.identity! });
    const accountSettings = AccountSettingsSchema.parse({ providerDefaultModelSelectionsByAgentTargetKeyV1: {
      [targetKey]: { v: 1, updatedAt: 1, ref: { agentTargetKey: targetKey, providerConnectionId: null, modelId: 'external-review-model' } },
    } });
    expect(await buildReviewEngineInventoryItems({ registrySnapshot, accountSettings })).toEqual([
      expect.objectContaining({ engineId: 'acme.review/reviewer', label: 'Acme Reviewer', launchModelId: 'external-review-model' }),
    ]);
  });

  it('projects an external review Agent that only the current runtime registry knows about', async () => {
    const contribution = projectManifestAgentContribution({ pluginId: 'acme.review', provenance: 'external', source: { kind: 'path' },
      definition: PluginAgentContributionV2Schema.parse({ id: 'reviewer', title: 'Acme Reviewer', primary: 'executionRuns',
        runtime: { kind: 'custom' }, capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true } } }),
    });
    registryMocks.getReloadState.mockReturnValue({
      activeRegistry: { contributes: reviewRegistry([contribution]) },
    });

    expect(await buildReviewEngineInventoryItems({})).toEqual([
      expect.objectContaining({ engineId: contribution.id, label: 'Acme Reviewer' }),
    ]);
  });

  it('keeps the manifest Agent title when the CLI tool declares its own name', async () => {
    const contribution = projectManifestAgentContribution({ pluginId: 'acme.review', provenance: 'external', source: { kind: 'path' },
      definition: PluginAgentContributionV2Schema.parse({ id: 'reviewer', title: 'Acme Reviewer', primary: 'executionRuns',
        runtime: { kind: 'custom' }, capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true } },
        cli: { displayName: 'Acme Reviewer CLI', executable: { binaryName: 'acme-reviewer', sourcePreference: 'system-first' },
          install: { managed: null, manual: { kind: 'none' } }, auth: { support: 'unsupported', loginLaunches: [] } },
      }),
    });
    expect(await buildReviewEngineInventoryItems({ registrySnapshot: reviewRegistry([contribution]) })).toEqual([
      expect.objectContaining({ engineId: contribution.id, label: 'Acme Reviewer' }),
    ]);
  });

  it('hides a profile that declares exact paths unsupported for a paths scope', async () => {
    const profileCatalog = buildExecutionRunProfileCatalog([
      { id: 'review', intent: 'review', title: 'Review', promptAsset: 'prompt', compatibleAgents: ['coderabbit'],
        metadata: { reviewScopes: ['worktree'] }, defaults: { retention: 'ephemeral', runClass: 'bounded', io: 'requestResponse' } },
      { id: 'paths-review', intent: 'review', title: 'Paths review', promptAsset: 'prompt', compatibleAgents: ['coderabbit'],
        metadata: { reviewScopes: ['worktree', 'paths'] }, defaults: { retention: 'resumable', runClass: 'bounded', io: 'requestResponse' } },
    ]);
    const registrySnapshot = reviewRegistry([runCapableAgent('coderabbit'), runCapableAgent('deepsec')]);
    const buildSelectedInventory = (params: Parameters<typeof buildReviewEngineInventoryItems>[0] = {}) =>
      buildReviewEngineInventoryItems({ profileCatalog, registrySnapshot, ...params });

    expect((await buildSelectedInventory({ scope: 'paths' })).map((item) => item.engineId)).toEqual(['deepsec']);
    expect((await buildSelectedInventory()).map((item) => item.engineId)).toEqual(['coderabbit', 'deepsec']);
    expect(await buildSelectedInventory()).toEqual([
      expect.objectContaining({ engineId: 'coderabbit', profileId: 'review', reviewScopes: ['worktree'], retentionPolicy: 'ephemeral', available: true }),
      expect.objectContaining({ engineId: 'deepsec', reviewScopes: ['worktree', 'paths', 'repository'], retentionPolicy: 'resumable', available: true }),
    ]);
    expect(readReviewNarratorOptions({ items: await buildSelectedInventory() })).toContainEqual(
      expect.objectContaining({ retentionPolicy: 'ephemeral' }),
    );
    expect(await buildSelectedInventory({ includeDisabled: true, accountSettings: AccountSettingsSchema.parse({
      backendEnabledByTargetKey: { 'agent:happier.review.coderabbit/coderabbit': false },
    }) })).toContainEqual(expect.objectContaining({ engineId: 'coderabbit', enabled: false, available: false,
      unavailableCode: 'account_disabled', reviewScopes: ['worktree'] }));
  });
});
