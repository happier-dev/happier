import { describe, expect, it, vi } from 'vitest';

import { matchSpokenSpawnModelOptions, projectSpokenSpawnModelChoices } from './inputOptions.js';
import { decodeVoiceAssistantActions } from '../voice/actions.js';
import { createActionExecutor, type ActionExecutorDeps } from '../actions/actionExecutor.js';
import { PUBLIC_ACTION_OUTPUT_SCHEMAS } from '../actions/actionSpecs.js';
import { resolveMachineAgentTeamCredentialDemandV1 } from '../teams/credentials/teamCredentialModelCatalogV1.js';
import { openPrivateLabelV1 } from '../crypto/privateLabelV1.js';
import { NO_TEAM_CAPABILITIES_V1 } from '../teams/capabilities.js';
import { createProviderErrorV1 } from '../providers/errors.js';
import { TeamCredentialResourceDiscoverInputV1Schema } from '../teams/credentials/resourceV1.js';

const TEAM = { id: 'team-1', name: 'Team', description: null, logo: null,
  archivedAt: null, recovery: null, viewerRole: 'member', capabilities: NO_TEAM_CAPABILITIES_V1,
  counts: null, admission: { historyChoice: { admin: 'choice', member: 'choice', guest: 'hidden' } },
  policy: { v: 1, sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed',
    defaultSessionHistoryAccess: 'from_membership', admissionMode: 'invite_only', authenticationPolicy: null } };

const CODEX = 'agent:happier.agent.codex/codex';
const BROKER = { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' };
const APPLICATION = { agentTargetKey: CODEX, implementationIdentity: BROKER, endpointTemplateId: 'responses', protocol: 'openai-responses' };
const DIRECT_RESPONSES = { kind: 'custom_direct', agentTargetKey: CODEX, protocol: 'openai-responses' };
const DIRECT_CHAT = { kind: 'custom_direct', agentTargetKey: CODEX, protocol: 'openai-chat' };

const projection = {
  agentsById: {
    codex: { id: 'codex', identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
      providerRequirements: { acceptsProtocols: ['openai-responses'] },
      connectedAccounts: [{ service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' } }] },
  },
  familiesById: { providers: { entriesById: {
    'happier.provider.cliproxyapi/cliproxyapi': { id: 'happier.provider.cliproxyapi/cliproxyapi', provenance: 'first_party',
      definition: { endpointTemplates: [{ id: 'responses', protocol: 'openai-responses' }, { id: 'chat', protocol: 'openai-chat' }],
        managedRuntime: { endpointTemplateIds: ['responses', 'chat'] } } },
  } } },
} as any;

const resource = (id: string, service: { pluginId: string; localId: string }, availability = 'available') => ({
  id, teamId: 'team-1', displayName: { content: { t: 'plain', v: `${id} account` }, recipientEnvelope: null }, resourceRevision: 1, sourceOwnerDisplayName: 'Ada',
  readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
  directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed', connectedServiceSelections: [],
  sourcePresentation: { kind: 'connected_service', service },
  providerModels: [{ selection: { kind: 'team_credential_provider_model', teamId: 'team-1', resourceId: id,
    expectedResourceRevision: 1, deliveryMode: 'brokered', agentTargetKey: CODEX, modelId: `${id}-model` },
  descriptor: { id: `${id}-model`, name: `${id} model` }, application: APPLICATION, sourceRevision: 'source-1', availability }],
});

function discoveryPage(input: unknown, resources: readonly ReturnType<typeof resource>[], nextCursor: string | null = null) {
  const { application, applications } = TeamCredentialResourceDiscoverInputV1Schema.parse(input);
  return { nextCursor, failures: [], resources: application && 'implementationIdentity' in application ? resources : [],
    ...(applications ? { applicationPages: applications.map(query => ({
      nextCursor, resources: 'implementationIdentity' in query ? resources : [],
    })) } : {}) };
}

describe('teams.credential_models.available', () => {
  it('derives the plugin-backed and custom Direct applications an Agent accepts on the Machine', () => {
    const demand = resolveMachineAgentTeamCredentialDemandV1(projection, CODEX);
    expect(demand).toMatchObject({ requirements: { acceptsProtocols: ['openai-responses'] }, applications: [APPLICATION, DIRECT_RESPONSES],
      connectedServiceKeys: ['happier.agent.codex/openai-codex'] });
    expect(resolveMachineAgentTeamCredentialDemandV1(projection, 'agent:happier.agent.claude/claude'))
      .toEqual({ requirements: null, applications: [], connectedServiceKeys: null });
  });

  function spokenCatalog(versions: readonly string[]) {
    const muse = resource('muse', { pluginId: 'happier.agent.muse', localId: 'muse-account' });
    const modelId = (version: string) => version ? `muse-spark-${version}` : 'muse-model';
    const ref = (version: string) => ({ source: 'team_resource', teamId: 'team-1', resourceId: 'muse', expectedResourceRevision: 1,
      deliveryMode: 'brokered', agentTargetKey: CODEX, modelId: modelId(version) });
    const [model] = muse.providerModels;
    muse.providerModels = versions.map(version => ({ ...model,
      selection: { ...model.selection, modelId: modelId(version) },
      descriptor: { id: modelId(version), name: version ? `Muse Spark ${version}` : 'Muse model' },
    }));
    const births: unknown[] = [];
    const executor = createActionExecutor({
      sessionSpawnNew: async request => { births.push(request.admittedInput);
        return { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' }; },
      agentsModelsList: async () => ({ items: [{ id: 'native', name: 'Native' }], source: 'dynamic' }),
      resolveSessionSpawnAgentInventorySelection: async () => ({ backendTargetKey: CODEX }),
      machinePluginProjectionRead: async () => projection,
      homeDomainAction: async ({ actionId, input }) => actionId === 'teams.list'
        ? { items: [TEAM], nextCursor: null } : discoveryPage(input, [muse]),
      providerActionExecute: async () => ({ ok: true, result: { status: 'success', agentTargetKey: CODEX, groups: [],
        teamCredentialResources: [muse] } }),
    });
    return { executor, births, ref };
  }

  const spokenSpawnInput = {
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    executionTarget: { serverId: 'home', machineId: 'm1' },
    directory: { kind: 'managed' },
    initialInput: { text: 'Write exactly yellow to the requested file.' },
  } as const;
  const spokenSpawnContext = { surface: 'voice', authority: 'present_user', serverId: 'home', actionRequestId: 'spoken-model-request' } as const;

  it('round-trips all three source-qualified labels to their original model selections', () => {
    const label = 'Shared Model';
    const options = [
      { label, value: 'native-model' },
      { label, value: { agentTargetKey: CODEX, providerConnectionId: 'personal-connection', modelId: 'personal-model' } },
      { label, value: { source: 'team_resource', teamId: 'team-1', resourceId: 'credential', expectedResourceRevision: 1,
        deliveryMode: 'brokered', agentTargetKey: CODEX, modelId: 'team-model' } },
    ];
    const choices = projectSpokenSpawnModelChoices(options);
    expect(choices).toEqual([{ label: 'Shared Model Native' }, { label: 'Shared Model Personal' }, { label: 'Shared Model Team' }]);
    expect(choices.map(choice => matchSpokenSpawnModelOptions(options, choice.label))).toEqual(options.map(option => [option]));
  });

  it('admits two Team credential resources for the same spoken model label and refuses to guess', async () => {
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const resources = ['first', 'second'].map(id => {
      const item = resource(id, service);
      const [model] = item.providerModels;
      return { ...item, providerModels: [{ ...model,
        descriptor: { id: 'shared-model', name: 'Shared Model' },
        selection: { ...model.selection, modelId: 'shared-model' },
      }] };
    });
    const spawn = vi.fn<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>(async () => ({ type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' }));
    const executor = createActionExecutor({
      sessionSpawnNew: spawn,
      agentsModelsList: async () => ({ items: [{ id: 'native-shared-id', label: 'Shared Model' }, { id: 'other-id', label: 'Other Model' }], source: 'dynamic' }),
      resolveSessionSpawnAgentInventorySelection: async () => ({ backendTargetKey: CODEX }),
      machinePluginProjectionRead: async () => projection,
      homeDomainAction: async ({ actionId, input }) => actionId === 'teams.list'
        ? { items: [TEAM], nextCursor: null } : discoveryPage(input, resources),
      providerActionExecute: async () => ({ ok: true, result: { status: 'success', agentTargetKey: CODEX, groups: [],
        teamCredentialResources: resources } }),
    });
    const candidates = resources.map(item => ({ label: 'Shared Model', value: {
      source: 'team_resource', resourceId: item.id, teamId: item.teamId, modelId: 'shared-model',
    } }));
    const run = (spokenModelName: string) => executor.execute('session.spawn_new',
      { ...spokenSpawnInput, spokenModelName }, spokenSpawnContext);
    expect(await run('Shared Model')).toMatchObject({
      ok: false, errorCode: 'provider_model_ambiguous', details: { candidates: expect.arrayContaining([...candidates.map(candidate => expect.objectContaining({
        ...candidate, value: expect.objectContaining(candidate.value),
      })), { label: 'Other Model', value: 'other-id' }]) },
    });
    expect(await run('Shared Model Team')).toMatchObject({
      ok: false, errorCode: 'provider_model_ambiguous', details: { candidates: expect.arrayContaining([...candidates.map(candidate => expect.objectContaining({
        ...candidate, value: expect.objectContaining(candidate.value),
      })), { label: 'Other Model', value: 'other-id' }]) },
    });
    expect(spawn).not.toHaveBeenCalled();
    expect(await run('Shared Model Native')).toMatchObject({ ok: true });
    expect(spawn.mock.calls[0]?.[0].admittedInput).toMatchObject({
      modelSelection: { ref: { providerConnectionId: null, modelId: 'native-shared-id' } },
    });
  });

  it.each([
    { query: 'Muse Spark 1.2', versions: ['1.2', '1.2.3'], matched: '1.2', errorCode: null },
    { query: 'Muse Spark', versions: ['1.2', '1.3'], matched: null, errorCode: 'provider_model_ambiguous' },
    { query: 'Muse Spark 1.2', versions: ['1.2.3'], matched: null, errorCode: 'provider_model_not_found' },
  ])('spawns a Voice child only after the spoken model "$query" resolves uniquely ($errorCode)', async ({ query, versions, matched, errorCode }) => {
    const { executor, births, ref } = spokenCatalog(versions);
    const decoded = decodeVoiceAssistantActions([{ t: 'spawnSession', args: { ...spokenSpawnInput, spokenModelName: query } }]);
    expect(decoded.actions).toHaveLength(1);
    const result = await executor.execute('session.spawn_new', decoded.actions[0]!.args, spokenSpawnContext);

    if (matched) {
      expect(result).toMatchObject({ ok: true, result: { type: 'pending' } });
      expect(births).toMatchObject([{ modelSelection: { v: 2, ref: ref(matched), updatedAt: expect.any(Number) } }]);
      expect(births[0]).not.toHaveProperty('spokenModelName');
    } else {
      expect(result).toMatchObject({ ok: false, errorCode,
        details: { candidates: expect.arrayContaining(versions.map(version => expect.objectContaining({ value: ref(version) }))) } });
      expect(births).toEqual([]);
    }
  });

  it.each([
    { query: 'Musee model', versions: [''], matches: [''] },
    { query: 'unrelated model', versions: [''], matches: [] },
    { query: 'muse-spark-1.2', versions: ['1.2.3'], matches: [] },
    { query: 'muse-spark-1.2', versions: ['1.2', '1.2.3'], matches: ['1.2'] },
    { query: 'muse spark', versions: ['1.2', '1.3'], matches: ['1.2', '1.3'] },
    { query: 'muse-spark-1.2.3', versions: ['1.2'], matches: [] },
    { query: '1.2', versions: ['0.1.2'], matches: [] },
  ])('resolves spoken spawn model "$query" with versions $versions', async ({ query, versions, matches }) => {
    const { executor, ref } = spokenCatalog(versions);
    const result = await executor.execute('action.options.resolve', {
      actionId: 'session.spawn_new', fieldPath: 'modelSelection', query, draftInput: spokenSpawnInput,
    }, spokenSpawnContext);
    if (matches.length > 0) {
      expect(result).toMatchObject({ ok: true, result: { options: matches.map(version => ({ value: ref(version) })) } });
    } else {
      expect(result).toMatchObject({ ok: false, errorCode: 'provider_model_not_found',
        details: { candidates: expect.arrayContaining(versions.map(version => expect.objectContaining({ value: ref(version) }))) } });
    }
  });

  it('offers the Team credential models the Session Machine can run for an installed Agent signed out natively', async () => {
    const homeCalls: unknown[] = [];
    const homeDomainAction = vi.fn(async ({ actionId, input }: { actionId: string; input: unknown }) => {
      homeCalls.push([actionId, input]);
      if (actionId === 'teams.list') return { items: [TEAM], nextCursor: null };
      return discoveryPage(input, [
        resource('codex', { pluginId: 'happier.agent.codex', localId: 'openai-codex' }),
        resource('muse', { pluginId: 'happier.agent.muse', localId: 'muse-account' }),
        { ...resource('other-endpoint', { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }),
          providerModels: resource('other-endpoint', { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }).providerModels
            .map(model => ({ ...model, application: { ...APPLICATION, endpointTemplateId: 'not-supported' } })) },
      ]);
    });
    const providerActionExecute = vi.fn(async (request: any) => ({ ok: true as const, result: { status: 'success', agentTargetKey: CODEX, groups: [],
      teamCredentialResources: request.input.teamCredentialResources } }));
    const deps = { privateLabelOpen: async (request: Parameters<NonNullable<ActionExecutorDeps['privateLabelOpen']>>[0]) => openPrivateLabelV1(request), machinePluginProjectionRead: vi.fn(async () => projection), homeDomainAction, providerActionExecute,
      agentsBackendsList: async () => ({ items: [{ targetKey: CODEX, label: 'Codex', enabled: true }] }),
      machinesAgentsList: async () => ({ items: [{ agentId: 'codex', title: 'Codex', installed: true, version: '1', latestVersion: null,
        update: { supported: false, command: null }, signIn: { status: 'signedOut', loginSupport: 'login_terminal' },
        platform: { supported: true }, install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [],
      }] }),
      agentsConnectedDefaultRoutesRead: async () => ({ codex: 'native' }),
    } as unknown as ActionExecutorDeps;
    const executor = createActionExecutor(deps);
    const input = { actionId: 'subagents.delegate.start', sessionId: 's1' };
    const context = { surface: 'ui', authority: 'present_user', defaultSessionId: 's1', defaultSessionMachineId: 'm1' } as const;
    const agents = await executor.execute('action.options.resolve', { ...input, fieldPath: 'backendTargetKeys' }, context);
    expect(agents.ok).toBe(true);
    if (!agents.ok) throw new Error(agents.errorCode);
    const { options: agentChoices } = PUBLIC_ACTION_OUTPUT_SCHEMAS['action.options.resolve'].parse(agents.result);
    const codexChoice = agentChoices.find(option => option.value === CODEX);
    expect(codexChoice).toMatchObject({ description: expect.any(String) });
    expect(codexChoice?.disabled ?? false).toBe(false);
    if (!codexChoice || codexChoice.disabled) throw new Error('Team model picker requires a selectable Agent');

    const result = await executor.execute('action.options.resolve', { ...input, fieldPath: 'teamCredentialModel',
      draftInput: { backendTargetKeys: [codexChoice.value] },
    }, context);

    expect(result).toMatchObject({ ok: true });
    const options = (result as any).result.options;
    expect(options.map((option: any) => [option.label, option.disabled === true])).toEqual([['codex model', false], ['muse model', false]]);
    expect(JSON.parse(options[0].value)).toMatchObject({ kind: 'team_credential_provider_model', resourceId: 'codex', modelId: 'codex-model' });
    expect(homeCalls.filter(([id]: any) => id === 'teams.credentials.entitled.list'))
      .toEqual([['teams.credentials.entitled.list', { teamIds: ['team-1'], includeAccountShares: true, applications: [APPLICATION, DIRECT_RESPONSES], executionMachineId: 'm1' }]]);
    expect(providerActionExecute.mock.calls[0]?.[0]).toMatchObject({ actionId: 'providers.models.projection',
      input: { machineId: 'm1', agentTargetKey: CODEX } });
  });

  it.each([
    { owner: 'Team directory', errorCode: 'team_authentication_required' },
    { owner: 'Team credential discovery', errorCode: 'team_authentication_required' },
    { owner: 'Machine model projection', errorCode: 'provider_endpoint_unreachable' },
  ])('preserves $owner refusal in explicit Team model options', async ({ owner, errorCode }) => {
    const shared = resource('codex', { pluginId: 'happier.agent.codex', localId: 'openai-codex' });
    const executor = createActionExecutor({
      machinePluginProjectionRead: async () => projection,
      homeDomainAction: async ({ actionId, input }) => {
        if (actionId === 'teams.list') {
          return owner === 'Team directory' ? { ok: false, errorCode, error: errorCode } : { items: [TEAM], nextCursor: null };
        }
        return owner === 'Team credential discovery'
          ? { ...discoveryPage(input, []), failures: [{ teamId: TEAM.id, error: errorCode }] }
          : discoveryPage(input, owner === 'Team directory' ? [] : [shared]);
      },
      providerActionExecute: async () => ({ ok: true, result: {
        status: 'error', error: createProviderErrorV1('provider_endpoint_unreachable'),
      } }),
    });
    expect(await executor.execute('action.options.resolve', {
      optionsSourceId: 'teams.credential_models.available',
      draftInput: { machineId: 'm1', backendTargetKey: CODEX },
    }, { surface: 'ui', authority: 'present_user', serverId: 'home' })).toMatchObject({ ok: false, errorCode });
  });

  const readExplicitOptions = (executor: ReturnType<typeof createActionExecutor>) => executor.execute('action.options.resolve', {
    optionsSourceId: 'teams.credential_models.available',
    draftInput: { machineId: 'm1', backendTargetKey: CODEX },
  }, { surface: 'ui', authority: 'present_user', serverId: 'home' });

  it.each([
    { home: 'current', supportsBatch: true },
    { home: 'legacy', supportsBatch: false },
  ])('reads one Team discovery request per candidate page across the selected applications on a $home Home', async ({ supportsBatch }) => {
    const agent = projection.agentsById.codex;
    const machine = { ...projection, agentsById: { codex: { ...agent,
      providerRequirements: { acceptsProtocols: ['openai-responses', 'openai-chat'] },
    } } };
    const chat = { ...APPLICATION, endpointTemplateId: 'chat', protocol: 'openai-chat' };
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const discovery: unknown[] = [];
    const executor = createActionExecutor({
      machinePluginProjectionRead: async () => machine,
      homeDomainAction: async ({ actionId, input }) => {
        if (actionId === 'teams.list') return { items: [TEAM], nextCursor: null };
        const { application, applications, cursor, ...selection } = TeamCredentialResourceDiscoverInputV1Schema.parse(input);
        expect(selection).toMatchObject({ teamIds: [TEAM.id], executionMachineId: 'm1' });
        discovery.push({ application, applications, cursor, includeAccountShares: selection.includeAccountShares });
        if (applications && !supportsBatch) {
          return { ok: false, errorCode: 'invalid_resource_input', error: 'invalid_resource_input' };
        }
        const nextCursor = cursor ? null : 'next-candidate-page';
        const pageFor = (selected: NonNullable<typeof application>) => {
          if (!('implementationIdentity' in selected)) return { nextCursor, resources: [] };
          const entry = resource(selected.endpointTemplateId, service);
          return { nextCursor, resources: cursor ? [] : [{ ...entry, providerModels: entry.providerModels
            .map(model => ({ ...model, application: selected })) }] };
        };
        const failures = cursor ? [{ teamId: TEAM.id, error: 'not_found_or_not_visible' }] : [];
        return applications
          ? { nextCursor, failures, resources: [], applicationPages: applications.map(pageFor) }
          : { ...pageFor(application!), failures };
      },
      providerActionExecute: async ({ input }) => ({ ok: true, result: { status: 'success', agentTargetKey: CODEX, groups: [],
        teamCredentialResources: input && 'teamCredentialResources' in input ? input.teamCredentialResources : [],
      } }),
    });

    await expect(readExplicitOptions(executor)).resolves.toMatchObject({ ok: true, result: {
      options: [{ label: 'responses model' }, { label: 'chat model' }],
      teamCatalogFailureCause: { errorCode: 'not_found_or_not_visible' },
    } });
    expect(discovery).toMatchObject(supportsBatch ? [
      { applications: [APPLICATION, chat, DIRECT_RESPONSES, DIRECT_CHAT], cursor: undefined, includeAccountShares: true },
      { applications: [APPLICATION, chat, DIRECT_RESPONSES, DIRECT_CHAT], cursor: 'next-candidate-page', includeAccountShares: true },
    ] : [
      { applications: [APPLICATION, chat, DIRECT_RESPONSES, DIRECT_CHAT], cursor: undefined, includeAccountShares: true },
      { applications: [APPLICATION, chat, DIRECT_RESPONSES, DIRECT_CHAT], cursor: undefined, includeAccountShares: undefined },
      { application: APPLICATION, cursor: undefined },
      { application: APPLICATION, cursor: 'next-candidate-page' },
      { application: chat, cursor: undefined },
      { application: chat, cursor: 'next-candidate-page' },
      { application: DIRECT_RESPONSES, cursor: undefined },
      { application: DIRECT_RESPONSES, cursor: 'next-candidate-page' },
      { application: DIRECT_CHAT, cursor: undefined },
      { application: DIRECT_CHAT, cursor: 'next-candidate-page' },
    ]);
  });

  it.each([
    { stage: 'directory', errorCode: 'team_authentication_required', expected: 'qualified' },
    { stage: 'discovery', errorCode: 'team_authentication_required', expected: 'qualified' },
    { stage: 'discovery', errorCode: 'cancelled', expected: 'cancelled' },
  ])('settles an accepted first page when $stage then returns $errorCode', async ({ stage, errorCode, expected }) => {
    const shared = resource('codex', { pluginId: 'happier.agent.codex', localId: 'openai-codex' });
    const providerActionExecute = vi.fn<NonNullable<ActionExecutorDeps['providerActionExecute']>>(async ({ input }) => {
      const resources = input && 'teamCredentialResources' in input ? input.teamCredentialResources : undefined;
      return { ok: true, result: { status: 'success', agentTargetKey: CODEX, groups: [], teamCredentialResources: resources } };
    });
    const executor = createActionExecutor({
      machinePluginProjectionRead: async () => projection,
      homeDomainAction: async ({ actionId, input }) => {
        if (input && typeof input === 'object' && 'cursor' in input) return { ok: false, errorCode, error: errorCode };
        if (actionId === 'teams.list') return { items: [TEAM], nextCursor: stage === 'directory' ? 'directory-next' : null };
        return discoveryPage(input, [shared], stage === 'discovery' ? 'discovery-next' : null);
      },
      providerActionExecute,
    });
    const outcome = await readExplicitOptions(executor);
    if (expected === 'cancelled') {
      expect(outcome).toMatchObject({ ok: false, errorCode: 'cancelled' });
      expect(providerActionExecute).not.toHaveBeenCalled();
    } else {
      expect(outcome).toMatchObject({ ok: true, result: { options: [{ label: 'codex model' }] } });
    }
  });

  it.each([
    { stage: 'directory', response: {}, expected: 'invalid_response' },
    { stage: 'discovery', response: {}, expected: 'invalid_response' },
    { stage: 'discovery', response: { resources: [], nextCursor: null, failures: [] }, expected: 'empty' },
    { stage: 'projection', response: { status: 'success', agentTargetKey: CODEX, groups: [] }, expected: 'provider_rpc_response_invalid' },
    { stage: 'projection', response: { status: 'success', agentTargetKey: CODEX, groups: [], teamCredentialResources: [] }, expected: 'empty' },
  ])('distinguishes $stage outcome $expected from missing or malformed data', async ({ stage, response, expected }) => {
    const shared = resource('codex', { pluginId: 'happier.agent.codex', localId: 'openai-codex' });
    const executor = createActionExecutor({
      machinePluginProjectionRead: async () => projection,
      homeDomainAction: async ({ actionId, input }) => {
        if (actionId === 'teams.list') return stage === 'directory' ? response : { items: [TEAM], nextCursor: null };
        if (stage === 'discovery') return expected === 'empty' ? discoveryPage(input, []) : response;
        return discoveryPage(input, stage === 'directory' ? [] : [shared]);
      },
      providerActionExecute: async () => ({ ok: true, result: response }),
    });
    expect(await readExplicitOptions(executor)).toMatchObject(expected === 'empty'
      ? { ok: true, result: { options: [] } }
      : { ok: false, errorCode: expected });
  });
});
