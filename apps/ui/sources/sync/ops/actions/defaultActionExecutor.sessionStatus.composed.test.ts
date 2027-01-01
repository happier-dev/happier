import { afterAll, afterEach, beforeEach, expect, it } from 'vitest';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import {
  createHydratedPlainMachineFixture, createPlainMachineRowFixture, createReadyMachineAgentInventoryFixture,
} from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { redactVoiceActionExecutionResultForProvider } from '@/voice/context/redactVoiceToolResult';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { SessionStatusActionResultV1Schema } from '@happier-dev/protocol/sessions/control/contract';
import { SessionReadBatchRequestV1Schema, SessionReadBatchResponseV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { machineAgentInventoryStore } from '@/agents/machineAgents/machineAgentInventoryStore';
import { serverAccountScopedResourceKey } from '@/sync/domains/scope/serverAccountScope';
import { UNSUPPORTED_AGENT_SESSION_CAPABILITIES } from '@happier-dev/agents';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { SessionModelSelectionV2Schema, sessionModelSelectionV2TeamBindingIntent } from '@happier-dev/protocol/providers/selection/v2';
import { TeamCredentialResourceCatalogEntryV1Schema } from '@happier-dev/protocol/teams';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createProviderModelProjectionFixture } from '@/dev/testkit/harness/providerSettingsHarness';
import { readAccountAgentProviderRequirements, readAccountAgentQualifiedConnectedAccounts, readAccountProviderDeclarations, resolveAccountAgentTeamCredentialDemand } from '@/providers/catalog/accountProviderDeclarations';
import { createAccountProviderActionExecuteV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { parseProviderActionRequestV1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { refreshProviderCatalog } from '@/sync/engine/settings/providerCatalogEngine';
import { getProviderCatalogSnapshot } from '@/sync/store/settings/providerCatalogSnapshot';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';

import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { teamCredentialCatalogEntryFixture, teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { BUNDLED_ACCOUNT_PROVIDER_DECLARATIONS, BUNDLED_CANONICAL_AGENT_DECLARATIONS } from '@/agents/registry/generatedBundledPluginEntries';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

const homes = createHomeGovernanceHarness();
const httpBoundary = { ...homes, request: createSessionReadBatchFetchBoundary(homes.request) };
const network = await installSessionOpsNetworkBoundary();
installHomeGovernanceBoundaries(httpBoundary);
const { createVoiceToolHandlers } = await import('@/voice/tools/handlers');
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
const { getStorage } = await import('@/sync/domains/state/storage');
const initial = getStorage().getState();
beforeEach(async () => { network.resetRequests(); await homes.reset(); installHomeGovernanceBoundaries(httpBoundary); });
afterEach(() => { getStorage().setState(initial, true); standardCleanup(); });
afterAll(() => network.dispose());

it.each([
  { deliveryMode: 'brokered', resourceId: 'resource-1', teamId: 'team-1', revision: 2, ready: true },
  { deliveryMode: 'brokered', resourceId: 'resource-1', teamId: 'team-1', revision: 2, ready: true, extraFailedTeam: 'other-team' },
  { deliveryMode: 'brokered', resourceId: 'resource-1', teamId: 'team-1', revision: 4, ready: true },
  { deliveryMode: 'direct', resourceId: 'resource-1', teamId: 'team-1', revision: 4, ready: true },
  { deliveryMode: 'brokered', resourceId: 'other-resource', teamId: 'team-1', revision: 4, ready: false },
  { deliveryMode: 'brokered', resourceId: 'resource-1', teamId: 'other-team', revision: 4, ready: false },
  { deliveryMode: 'vendor-native', resourceId: 'resource-1', teamId: 'team-1', revision: 4, ready: false },
] as const)('projects retained Team model readiness from the accepted $deliveryMode $teamId/$resourceId revision $revision (extra failure $extraFailedTeam)', async (testCase) => {
  const { deliveryMode, resourceId, teamId, revision, ready } = testCase;
  const extraFailedTeam = 'extraFailedTeam' in testCase ? testCase.extraFailedTeam : null;
  const serverUrl = 'https://team-model-status.test';
  const serverId = await homes.addHome({ name: 'Team route', serverUrl, accountId: 'alice', currentAccount: true });
  const machineId = 'team-model-machine';
  const agentTargetKey = 'agent:happier.agent.codex/codex';
  const machine = createHydratedPlainMachineFixture({ id: machineId, accountId: 'alice', machine: { activeAt: Date.now() } });
  await publishMachineInventoryForTest({ serverId, accountId: 'alice' }, [machine]);
  homes.answer(serverId, `/v1/machines/${machineId}`, {
    body: { machine: createPlainMachineRowFixture({ id: machineId, accountId: 'alice', machine }) },
  });
  const inventory = createReadyMachineAgentInventoryFixture([{ agentId: 'codex', title: 'Codex' }]);
  const providerRequirements = readAccountAgentProviderRequirements(agentTargetKey, { kind: 'account' });
  if (!providerRequirements) throw new Error('Expected bundled Codex Provider requirements');
  network.respond(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, {
    protocolVersion: 1, projection: { ...inventory.projection, agentsById: {
      codex: { ...inventory.projection.agentsById.codex, identity: { pluginId: 'happier.agent.codex', localId: 'codex' }, providerRequirements },
    } },
  });
  network.respond(RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST, { jobs: [] });
  network.respond('capabilities.detect', inventory.capabilities);
  const retained = SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 1, ref: {
    source: 'team_resource', resourceId: 'resource-1', teamId: 'team-1', expectedResourceRevision: 2,
    deliveryMode, agentTargetKey, modelId: 'shared-model',
  } });
  const accepted = sessionModelSelectionV2TeamBindingIntent(SessionModelSelectionV2Schema.parse({
    ...retained, ref: { ...retained.ref, resourceId, teamId, expectedResourceRevision: revision },
  }));
  const session = createSessionFixture({ id: 'team-model-session', metadata: {
    ...createSessionFixture().metadata!, machineId, flavor: 'codex', modelSelectionIntentV2: retained,
  } });
  const response = createPlainSessionByIdResponseFixture(session);
  homes.answer(serverId, `/v2/sessions/${session.id}`, { body: { session: { ...response.session,
    acceptedTeamCredentialBinding: accepted, effectiveAccess: { ...response.session.effectiveAccess!, primaryTeamId: extraFailedTeam ?? 'team-1' },
  } } });
  const provider = { pluginId: 'happier.provider.muse', localId: 'muse' };
  const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
    id: resourceId, teamId, resourceRevision: revision,
    displayName: { content: { t: 'plain', v: 'Shared models' }, recipientEnvelope: null },
    readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: deliveryMode === 'direct',
    directMaterialState: deliveryMode === 'direct' ? 'current' : 'never_delivered',
    sessionUsePolicy: 'personal_allowed', connectedServiceSelections: [],
    sourcePresentation: { kind: 'provider', provider: { identity: provider, definitionRevision: 1 } },
    providerModels: [{
      descriptor: { id: 'shared-model', name: 'Shared model' }, sourceRevision: 'source-current', availability: 'available',
      selection: { kind: 'team_credential_provider_model', resourceId, teamId, expectedResourceRevision: revision,
        deliveryMode, agentTargetKey, modelId: 'shared-model' },
      application: { agentTargetKey, implementationIdentity: provider, endpointTemplateId: 'responses', protocol: 'openai-responses' },
    }],
  });
  const entitledRequest = bindHomeDomainActionHttpRequestV1('teams.credentials.entitled.list', { teamIds: ['team-1'], resourceIds: ['resource-1'] });
  homes.answer(serverId, `${entitledRequest.method} ${entitledRequest.path}`, { select: input => ({
    body: { resources: input && typeof input === 'object' && 'teamIds' in input && Array.isArray(input.teamIds)
      && input.teamIds.includes(teamId) && 'resourceIds' in input && Array.isArray(input.resourceIds)
      && input.resourceIds.includes(resourceId) ? [resource] : [], nextCursor: null,
      failures: extraFailedTeam ? [{ teamId: extraFailedTeam, error: 'forbidden' }] : [] },
  }) });
  const result = await createDefaultActionExecutor().execute('session.status.get', { sessionId: session.id, readiness: true },
    { surface: 'ui', serverId, expectedAccountId: 'alice' });
  expect(result, JSON.stringify({ result, rpcMethods: network.requests.map(request => request.method),
    homePaths: homes.requests.map(request => request.path) })).toMatchObject({ ok: true, result: { readiness: {
    status: ready ? 'ready' : 'unknown', cause: ready ? null : 'credential',
    credential: { kind: 'team', teamId: 'team-1', resourceId: 'resource-1', readiness: ready ? { kind: 'available' } : null },
  } } });
  expect(homes.requests.filter(request => request.path === entitledRequest.path).map(request => request.input)).toEqual([
    expect.objectContaining({ teamIds: [...new Set(['team-1', teamId, ...(extraFailedTeam ? [extraFailedTeam] : [])])],
      resourceIds: [...new Set(['resource-1', resourceId])] }),
  ]);
});

it.each([
  ['files-only', ['workspace_only']],
  ['both', ['conversation_only', 'conversation_and_workspace']],
  ['none', []],
  ['unpublished', undefined],
] as const)('says before a rewind what the opened Agent can take back: %s', async (id, rollbackModes) => {
  const serverId = await homes.addHome({ name: 'Rewind', serverUrl: 'https://rewind-status.test', accountId: 'alice', currentAccount: true });
  const session = createSessionFixture({ id, encryptionMode: 'plain', access: createSessionAccessFixture('owner'),
    metadata: { ...createSessionFixture().metadata, flavor: 'external/agent',
      runtimeDescriptorV1: { v: 1, agentId: 'external/agent', agent: {} },
      agentRuntimeCapabilitiesV1: { sessionCapabilities: UNSUPPORTED_AGENT_SESSION_CAPABILITIES,
        ...(rollbackModes ? { rollbackModes: [...rollbackModes] } : {}) } } });
  homes.answer(serverId, `/v2/sessions/${id}`, { body: createPlainSessionByIdResponseFixture(session) });
  const result = await createDefaultActionExecutor().execute('session.status.get', { sessionId: id },
    { surface: 'ui', serverId, expectedAccountId: 'alice' });
  expect(result.ok).toBe(true);
  if (result.ok) expect(Reflect.get(SessionStatusActionResultV1Schema.parse(result.result), 'rollbackModes')).toEqual(rollbackModes);
});

it('keeps supported, native unsupported and unknown compact evidence distinct in the public status Action', async () => {
  const serverId = await homes.addHome({ name: 'Compact', serverUrl: 'https://compact-status.test', accountId: 'alice', currentAccount: true });
  for (const [id, publication, expected] of [
    ['supported', { sessionCapabilities: { ...UNSUPPORTED_AGENT_SESSION_CAPABILITIES, compaction: { events: true, manual: true } } }, 'supported'],
    ['unsupported', { sessionCapabilities: UNSUPPORTED_AGENT_SESSION_CAPABILITIES }, 'unsupported'],
    ['unknown', undefined, 'unknown'],
  ] as const) {
    const session = createSessionFixture({ id, encryptionMode: 'plain', access: createSessionAccessFixture('owner'),
      metadata: { ...createSessionFixture().metadata, flavor: 'external/agent',
        runtimeDescriptorV1: { v: 1, agentId: 'external/agent', agent: {} },
        ...(publication ? { agentRuntimeCapabilitiesV1: publication } : {}) } });
    homes.answer(serverId, `/v2/sessions/${id}`, { body: createPlainSessionByIdResponseFixture(session) });
    const result = await createDefaultActionExecutor().execute('session.status.get', { sessionId: id },
      { surface: 'ui', serverId, expectedAccountId: 'alice' });
    expect(result).toMatchObject({ ok: true, result: { compaction: { status: expected } } });
    if (result.ok) expect(SessionStatusActionResultV1Schema.parse(result.result)).toEqual(result.result);
  }
  expect(homes.requests.filter(request => request.path.startsWith('/v1/machines'))).toHaveLength(0);
});

it.each(['scalar', 'addressed'] as const)('projects the %s status Action for Voice according to permission sharing', async mode => {
  const serverUrl = 'https://pending-status.test';
  const serverId = await homes.addHome({ name: 'Pending', serverUrl, accountId: 'alice', currentAccount: true });
  const addressed = mode === 'addressed';
  const argumentsFixture = { text: 'Check the fixture' };
  const nativeChoices = { requirementId: 'requirement-1', source: 'native-agent', choices: [
    { id: 'approve-one', label: 'Approve once', decision: 'approved' as const, scope: 'once' as const,
      response: { approved: true as const, decision: 'approved' as const } },
  ] };
  const observedAt = Date.now();
  const managedSessions = { total: 1, working: 0, needsYou: 1, stalled: 0, finished: 0, attentionPrimary: 'permission_required' } as const;
  const session = createSessionFixture({ id: 'pending-session', active: true, encryptionMode: 'plain',
    activeAt: observedAt, latestTurnStatus: 'waiting', latestTurnStatusObservedAt: observedAt, managedSessions,
    access: createSessionAccessFixture('owner'),
    metadata: { ...createSessionFixture().metadata!, summary: { text: 'Maple Session', updatedAt: 1 } },
    agentState: { controlledByUser: false, requests: { 'request-1': { tool: 'native-tool', kind: 'permission',
      turnId: 'turn-1', arguments: argumentsFixture, createdAt: 1, nativeChoices } } } });
  homes.answer(serverId, `/v2/sessions/${session.id}`, { body: createPlainSessionByIdResponseFixture(session) });
  const target = { serverId, sessionId: session.id };
  const actionId = 'session.status.get';
  const executor = createDefaultActionExecutor({
    // The test Home serves exact Session references over the same HTTP boundary as the status read.
    resolveSessionReference: async ({ context, sessionId }) => {
      if (context.serverId !== serverId || sessionId !== session.id) return { kind: 'none' };
      const response = await httpBoundary.request(new URL(`/v2/sessions/${sessionId}`, serverUrl).href, {
        headers: { Authorization: `Bearer ${createAccountTokenForTests('alice', { currentAccount: true })}` },
      });
      return response?.ok ? { kind: 'unique', address: { serverId, sessionId } } : { kind: 'none' };
    },
  });
  const result = await executor.execute(actionId,
    { sessionId: addressed ? { selector: 'sessions', addresses: [target] } : session.id },
    { surface: 'voice', serverId, expectedAccountId: 'alice' });
  const envelope = (leaf: unknown) => addressed
    ? { ok: true, result: { kind: 'fanout', results: [{ target, result: leaf }] } }
    : leaf;
  const leaf = { ok: true, result: { session: { id: session.id, title: 'Maple Session', latestTurnStatus: 'waiting' },
    awareness: { managedSessions },
    pendingRequests: [{ requestId: 'request-1', turnId: 'turn-1', kind: 'permission', tool: 'native-tool',
      arguments: argumentsFixture, nativeChoices }],
    agentState: { controlledByUser: false, pendingRequestsCount: 1 } } };
  expect(result, JSON.stringify(result)).toMatchObject(envelope(leaf));
  if (!addressed && result.ok) expect(SessionStatusActionResultV1Schema.parse(result.result)).toEqual(result.result);
  const prefs = { shareFilePaths: true, shareSessionSummary: true, shareRecentMessages: true, shareDeviceInventory: true };
  expect(redactVoiceActionExecutionResultForProvider(actionId, result, { ...prefs, sharePermissionRequests: true })).toEqual(result);
  const projected = redactVoiceActionExecutionResultForProvider(actionId, result, { ...prefs, sharePermissionRequests: false });
  expect(projected).toMatchObject(envelope({ ok: true, result: {
    session: leaf.result.session, awareness: { managedSessions }, agentState: { controlledByUser: false },
  } }));
  expect(JSON.stringify(projected)).not.toMatch(/pendingRequests|native-tool|Check the fixture|approve-one/);
  const withoutSummary = redactVoiceActionExecutionResultForProvider(actionId, result,
    { ...prefs, sharePermissionRequests: false, shareSessionSummary: false });
  expect(JSON.stringify(withoutSummary)).not.toContain('Maple Session');
});

it('projects only the exact pending occurrence and honors Voice permission sharing', async () => {
  const serverUrl = 'https://pending-occurrence.test';
  const serverId = await homes.addHome({ name: 'Pending', serverUrl, accountId: 'alice', currentAccount: true });
  const request = { requestId: 'request-1', turnId: 'turn-1' };
  const session = createSessionFixture({ id: 'pending-occurrence', active: true, encryptionMode: 'plain',
    access: createSessionAccessFixture('owner'),
    agentState: { requests: { [request.requestId]: { tool: 'AskUserQuestion', kind: 'user_action',
      turnId: request.turnId, createdAt: 200, arguments: { questions: [{ id: 'answer', question: 'Which colour?' }] } } } } });
  homes.answer(serverId, `/v2/sessions/${session.id}`, { body: createPlainSessionByIdResponseFixture(session) });
  const actionId = 'session.status.get';
  const executor = createDefaultActionExecutor();
  const context = { surface: 'ui', serverId, expectedAccountId: 'alice' } as const;
  const read = (requestCreatedAt: number) => executor.execute(actionId,
    { sessionId: session.id, pendingRequest: { ...request, requestCreatedAt } }, context);
  const older = await read(100);
  expect(older).toMatchObject({ ok: true, result: { pendingRequests: [expect.objectContaining(request)] } });
  expect(older).not.toHaveProperty('result.triggeringPendingRequest');
  const current = await read(200);
  expect(current).toMatchObject({ ok: true, result: { triggeringPendingRequest: request } });
  const byIdAndTurn = await executor.execute(actionId, { sessionId: session.id, pendingRequest: request }, context);
  expect(byIdAndTurn).toMatchObject({ ok: true, result: { triggeringPendingRequest: request } });
  expect(byIdAndTurn).not.toHaveProperty('result.selectedPendingQuestionCreatedAt');
  const voice = redactVoiceActionExecutionResultForProvider(actionId, current,
    { shareFilePaths: true, shareSessionSummary: true, sharePermissionRequests: false });
  expect(voice).toMatchObject({ ok: true });
  expect(voice).not.toHaveProperty('result.triggeringPendingRequest');
  expect(JSON.stringify(voice)).not.toContain('Which colour?');
});

it.each([[true, true], [false, true], [true, false], [false, false]])('uses the pending mark to select live or retained delivery (secret %s, active %s)', async (isSecret, active) => {
  const serverId = await homes.addHome({ name: 'Question delivery', serverUrl: `https://question-delivery-${isSecret}-${active}.test`,
    accountId: 'alice', currentAccount: true });
  const sessionId = 'question-delivery';
  const requestId = 'ask';
  const turnId = 'turn-1';
  const requestCreatedAt = 200;
  const session = createSessionFixture({ id: sessionId, active, encryptionMode: 'plain',
    access: createSessionAccessFixture('owner'), agentState: { requests: {
      [requestId]: { kind: 'user_action', tool: 'AskUserQuestion', turnId, createdAt: requestCreatedAt,
        arguments: { questions: [{ id: 'phrase', question: 'Enter the access phrase?', isSecret }] } },
    } } });
  homes.answer(serverId, `/v2/sessions/${sessionId}`, { body: createPlainSessionByIdResponseFixture(session) });
  getStorage().setState({ sessions: { [sessionId]: session } });
  const features = createRootLayoutFeaturesResponse();
  features.capabilities.session.pendingInput = { protocolVersion: 6 };
  homes.answer(serverId, '/v1/features', { body: features });
  homes.answer(serverId, '/v1/features/authenticated', { body: features });
  network.respond(RPC_METHODS.SESSION_USER_ACTION_ANSWER, { ok: true });
  const outcome = await createDefaultActionExecutor().execute('session.user_action.answer', {
    sessionId, requestId, turnId, requestCreatedAt, answers: [{ question: 'phrase', values: ['fixture phrase'] }],
  }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId, expectedAccountId: 'alice' });
  expect(outcome).toMatchObject({ ok: true });
  const rpc = await network.waitForRpcRequest(request => request.method === RPC_METHODS.SESSION_USER_ACTION_ANSWER);
  expect(rpc.payload).toMatchObject({ id: requestId, answers: { phrase: ['fixture phrase'] } });
  const calls = network.socketBoundaries.flatMap(({ socket }) => socket.emitWithAck.mock.calls);
  const envelope = calls.find(([event, payload]) => event === SOCKET_RPC_EVENTS.CALL
    && typeof payload === 'object' && payload !== null && 'method' in payload
    && payload.method === `${sessionId}:${RPC_METHODS.SESSION_USER_ACTION_ANSWER}`)?.[1];
  expect(envelope).toBeDefined();
  if (isSecret) expect(envelope).not.toHaveProperty('pendingAnswerLocalId');
  else expect(envelope).toHaveProperty('pendingAnswerLocalId', expect.any(String));
});

it('projects only admitted native selections through the exact-Home status Action', async () => {
  const serverId = await homes.addHome({ name: 'Controls', serverUrl: 'https://control-status.test', accountId: 'alice', currentAccount: true });
  for (const [role, layout] of [['owner', 1], ['view', 1], ['view', 0]] as const) {
    const session = createSessionFixture({ id: `controls-${role}-${layout}`, encryptionMode: 'plain', access: createSessionAccessFixture(role),
      metadata: { ...createSessionFixture().metadata!, flavor: 'opencode',
        sessionModelsV1: { v: 1, agentId: 'opencode', updatedAt: 12, currentModelId: 'test/selected',
          availableModels: [{ id: 'test/selected', name: 'Selected', modelOptions: [
            { id: 'reasoning_effort', name: 'Reasoning', type: 'select', currentValue: 'low' },
          ] }] },
        sessionModesV2: { v: 2, agentId: 'opencode', updatedAt: 12, currentModeId: 'plan', availableModes: [] },
        work: { sessionStartSettingsV1: { automaticFixRounds: { value: { maxRounds: 0 }, source: 'preset' } } },
      } });
    const response = createPlainSessionByIdResponseFixture(session);
    const record = layout === 0
      ? { ...response.session, metadataLayoutVersion: 0, metadata: JSON.stringify(session.metadata) }
      : response.session;
    homes.answer(serverId, `/v2/sessions/${session.id}`, { body: { session: record } });
    const fixRounds: Array<number | null> = [];
    const result = await createDefaultActionExecutor().execute('session.status.get', { sessionId: session.id },
      { surface: 'ui', serverId, expectedAccountId: 'alice', captureSessionAutomaticFixRounds: rounds => { fixRounds.push(rounds); } });
    // Somebody else's Session: the ordinary rounds, never the owner's private choice.
    expect(fixRounds).toEqual([role === 'owner' ? 0 : 3]);
    expect(result).toMatchObject({ ok: true, result: { session: { id: session.id } } });
    if (!result.ok) throw new Error('Expected status result');
    const status = SessionStatusActionResultV1Schema.parse(result.result);
    if (role === 'owner') {
      expect(status).toHaveProperty('observedControls', { model: { id: 'test/selected', reasoningEffort: 'low' }, modeId: 'plan' });
    } else {
      expect(status).not.toHaveProperty('observedControls');
    }
  }
  expect(homes.requests.filter(request => request.path.startsWith('/v1/machines'))).toHaveLength(0);
});

it('WF44 reaches exact managed-subtree proof through the default Action executor and denies a detached target', async () => {
  // This scenario serves the exact batch route itself; the legacy scalar
  // fixture adapter deliberately synthesizes batches without forwarding it.
  installHomeGovernanceBoundaries(homes);
  const serverId = await homes.addHome({ name: 'Managed', serverUrl: 'https://managed.test', accountId: 'alice', currentAccount: true });
  const session = createSessionFixture({ id: 'managed-child', encryptionMode: 'plain', access: createSessionAccessFixture('owner') });
  const callerSession = createSessionFixture({ id: 'lead', encryptionMode: 'plain', access: createSessionAccessFixture('owner') });
  const context = { surface: 'agent' as const, serverId, expectedAccountId: 'alice', defaultSessionId: 'lead',
    sessionListAccess: 'led_subtree' as const, authority: 'account_automation' as const,
    actionCaller: { kind: 'session' as const, sessionId: 'lead', starterDepth: 0, turnDepth: 0 },
    agentStartContext: { caller: { kind: 'session' as const, sessionId: 'lead', starterDepth: 0, turnDepth: 0 },
      baseline: { machineId: 'machine', directory: '/repo' }, roles: {}, callerPermissionCeiling: 'default' as const,
      ledSubtreeSessionIds: [], workDepthLimit: 4 } };
  homes.answer(serverId, '/v2/sessions/read-batch', { select: input => {
    const demand = SessionReadBatchRequestV1Schema.parse(input);
    const target = demand.sessionIds[0] === callerSession.id ? callerSession : session;
    return { body: SessionReadBatchResponseV1Schema.parse({ results: [{ sessionId: target.id,
      detail: { status: 200, body: createPlainSessionByIdResponseFixture(target) },
      ...(demand.includeTurns !== false ? { turns: { status: 200, body: { v: 1, sessionId: target.id, updatedAt: 1, turns: [] } } } : {}),
    }] }) };
  } });
  // Status fetches the helpers-out snapshot after the exact subtree proof.
  const snapshotPath = `/v2/sessions/${session.id}`;
  homes.answer(serverId, `GET ${snapshotPath}`, { body: createPlainSessionByIdResponseFixture(session) });
  const snapshots = () => homes.requests.filter(request => request.method === 'GET'
    && new URL(request.path, request.serverUrl).pathname === snapshotPath);
  const executor = createDefaultActionExecutor();
  const result = await executor.execute('session.status.get', { sessionId: session.id }, context);
  expect(result, JSON.stringify(result))
    .toMatchObject({ ok: true, result: { session: { id: session.id } } });
  const proofs = homes.requests.filter(request => request.path === '/v2/sessions/read-batch')
    .map(request => SessionReadBatchRequestV1Schema.parse(request.input)).filter(demand => demand.underSessionId !== undefined);
  const expectedProof = { sessionIds: [session.id], underSessionId: 'lead', accessProjectionVersion: 1,
    includeSnapshot: true, includeTurns: false, includeMessages: false };
  // The exact subtree observation admits this invocation once.
  expect(proofs).toEqual([expectedProof]);
  expect(snapshots().map(request => new URL(request.path, request.serverUrl).searchParams.get('includeHelpersOut')))
    .toEqual(['1']);
  homes.answer(serverId, '/v2/sessions/read-batch', { select: input => {
    const demand = SessionReadBatchRequestV1Schema.parse(input);
    return { body: { results: [demand.sessionIds[0] === callerSession.id
      ? { sessionId: callerSession.id, detail: { status: 200, body: createPlainSessionByIdResponseFixture(callerSession) } }
      : { sessionId: session.id, detail: { status: 404, body: { error: 'not_found' } } }] } };
  } });
  expect(await executor.execute('session.status.get', { sessionId: session.id }, context))
    .toMatchObject({ ok: false, details: { cause: 'target_outside_led_subtree' } });
  expect(homes.requests.filter(request => request.path === '/v2/sessions/read-batch')
    .map(request => SessionReadBatchRequestV1Schema.parse(request.input)).filter(demand => demand.underSessionId !== undefined))
    .toEqual([expectedProof, expectedProof]);
  expect(snapshots()).toHaveLength(1);
  expect(homes.requests.some(request => request.path === '/v2/sessions/query')).toBe(false);
});

it.each(['ui', 'voice'] as const)('reads configured versus denied invocation through the registered exact-Home %s status Action without Machine work', async surface => {
  const serverId = await homes.addHome({ name: 'Readiness', serverUrl: 'https://readiness.test', accountId: 'alice', currentAccount: true });
  const session = createSessionFixture({ id: 'status-session', encryptionMode: 'plain', access: createSessionAccessFixture('view') });
  homes.answer(serverId, `/v2/sessions/${session.id}`, { body: createPlainSessionByIdResponseFixture(session) });
  const input = { sessionId: session.id, readiness: true };
  const result = surface === 'ui'
    ? await createDefaultActionExecutor().execute('session.status.get', input, { surface, serverId, expectedAccountId: 'alice' })
    : JSON.parse(await createVoiceToolHandlers({ resolveSessionId: () => null }).action_execute!(
      { actionId: 'session.status.get', input }, { serverId }));
  expect(result).toMatchObject({ ok: true, result: { session: { id: session.id },
    readiness: { v: 1, configured: true, status: 'unavailable', cause: 'invocation' } } });
  if (result.ok) expect(SessionStatusActionResultV1Schema.parse(result.result)).toEqual(result.result);
  expect(homes.requests.filter(request => request.path.startsWith('/v1/machines'))).toHaveLength(0);
});

it.each([true, false])('returns Team model options to the Voice provider only if inventory sharing is %s', async shareDeviceInventory => {
  const serverId = await homes.addHome({ name: 'Voice inventory', serverUrl: 'https://voice-inventory.test',
    accountId: 'alice', currentAccount: true });
  const voice = { ...settingsDefaults.voice, privacy: { ...settingsDefaults.voice.privacy, shareDeviceInventory } };
  getStorage().getState().applySettingsLocal({ voice });
  homes.answer(serverId, 'GET /v2/account/settings', { body: { version: 1, content: { t: 'plain', v: { voice } } } });
  const features = createRootLayoutFeaturesResponse();
  tryWriteServerEnabledBitInPlace(features, 'voice', true);
  tryWriteServerEnabledBitInPlace(features, 'teams', true);
  homes.answer(serverId, '/v1/features', { body: features });
  homes.answer(serverId, '/v1/features/authenticated', { body: features });

  const machineId = 'voice-model-machine';
  const machine = createHydratedPlainMachineFixture({ id: machineId, accountId: 'alice', machine: { activeAt: Date.now() } });
  await publishMachineInventoryForTest({ serverId, accountId: 'alice' }, [machine]);
  homes.answer(serverId, `/v1/machines/${machineId}`, {
    body: { machine: createPlainMachineRowFixture({ id: machineId, accountId: 'alice', machine }) },
  });
  const agent = BUNDLED_CANONICAL_AGENT_DECLARATIONS.codex;
  const provider = Object.values(BUNDLED_ACCOUNT_PROVIDER_DECLARATIONS).find(
    row => row.contributionKey === 'happier.provider.cliproxyapi/cliproxyapi',
  );
  if (!agent || !provider) throw new Error('Missing bundled Voice model fixture declarations');
  const inventory = createReadyMachineAgentInventoryFixture([{ agentId: 'codex', title: 'Codex' }]);
  const agentProjection = {
    protocolVersion: 1, projection: { ...inventory.projection,
      agentsById: { codex: { ...inventory.projection.agentsById.codex, identity: agent.identity,
        providerRequirements: agent.providerRequirements } },
      familiesById: { providers: { family: 'providers', entriesById: {
        [provider.contributionKey]: { id: provider.contributionKey, pluginId: 'happier.provider.cliproxyapi',
          sourceKind: 'path', provenance: provider.provenance, definition: provider.definition },
      } } },
    },
  };
  const team = teamSummaryFixture();
  const directory = bindHomeDomainActionHttpRequestV1('teams.list', { v: 1, scope: 'member', archived: 'active' });
  homes.answer(serverId, `${directory.method} ${directory.path}`, { body: { items: [team], nextCursor: null } });
  const discovery = bindHomeDomainActionHttpRequestV1('teams.credentials.entitled.list', { teamIds: [team.id] });
  const agentTargetKey = 'agent:happier.agent.codex/codex';
  const application = resolveAccountAgentTeamCredentialDemand(agentTargetKey, { kind: 'account' }).applications
    .find(candidate => 'implementationIdentity' in candidate);
  if (!application) throw new Error('Missing built-in Codex broker application');
  const resourceId = 'team-credential-model-resource';
  const modelId = 'team-inventory-model';
  const modelLabel = 'Team inventory model';
  const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
    ...teamCredentialCatalogEntryFixture({ id: resourceId, teamId: team.id, displayName: 'Shared models' }),
    sourcePresentation: { kind: 'provider', provider: { identity: application.implementationIdentity, definitionRevision: 1 } },
    providerModels: [{
      descriptor: { id: modelId, name: modelLabel }, sourceRevision: 'current', availability: 'available',
      selection: { kind: 'team_credential_provider_model', resourceId, teamId: team.id, expectedResourceRevision: 1,
        deliveryMode: 'brokered', agentTargetKey, modelId },
      application,
    }],
  });
  homes.answer(serverId, `${discovery.method} ${discovery.path}`, { select: input => {
    const applications = input && typeof input === 'object' && 'applications' in input && Array.isArray(input.applications)
      ? input.applications : [];
    const page = { resources: [resource], nextCursor: null };
    return { body: { ...page, failures: [], ...(applications.length ? { applicationPages: applications.map(() => page) } : {}) } };
  } });

  const machineResponses = new Map<string, unknown>([
    [RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, agentProjection],
    [RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST, { jobs: [] }],
    ['capabilities.detect', inventory.capabilities],
    [RPC_METHODS.CAPABILITIES_INVOKE, { ok: true, result: { source: 'dynamic', supportsFreeform: false,
      availableModels: [{ id: 'native-model', name: 'Native Model' }] } }],
  ]);
  network.setRpcAckResponder(async ({ method, payload }) => {
    if (method === RPC_METHODS.DAEMON_PROVIDERS_MODEL_PROJECTION) {
      const resources = payload && typeof payload === 'object' && 'teamCredentialResources' in payload
        && Array.isArray(payload.teamCredentialResources) ? payload.teamCredentialResources : [];
      return { ok: true, result: createProviderModelProjectionFixture({
        agentTargetKey, groups: [], teamCredentialResources: resources,
      }) };
    }
    return machineResponses.has(method)
      ? { ok: true, result: machineResponses.get(method) }
      : { ok: false, error: 'RPC method not found', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND };
  });

  const { createDefaultRealtimeToolBarrier } = await import('@/voice/tools/defaultRealtimeToolBarrier');
  const submitted: unknown[] = [];
  const barrier = createDefaultRealtimeToolBarrier({ resolveSessionId: () => null, currentServerId: serverId,
    submitResults: async (_responseId, results) => { submitted.push(...results); },
    continueResponse: async () => {},
  });
  try {
    await barrier.run({ responseId: 'response-1', calls: [{
      v: 1, responseId: 'response-1', callId: 'call-1', toolName: 'action_execute', order: 0,
      arguments: { actionId: ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, input: {
        actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, fieldPath: 'modelSelection', draftInput: {
          agentTarget: { kind: 'agent', identity: agent.identity }, executionTarget: { serverId, machineId },
        },
      } },
    }] });
    expect(submitted).toMatchObject([shareDeviceInventory ? {
      output: { ok: true, result: { options: expect.arrayContaining([{ label: modelLabel }]) } },
    } : { output: { ok: false, errorCode: 'privacy_disabled' } }]);
    expect(JSON.stringify(submitted)).not.toContain(resourceId);
    if (!shareDeviceInventory) expect(JSON.stringify(submitted)).not.toContain(modelLabel);
  } finally { barrier.dispose(); }
});

it('retains the requested credential operation without borrowing the viewing Account setup', async () => {
  const serverId = await homes.addHome({ name: 'Readiness', serverUrl: 'https://readiness.test', accountId: 'bob', currentAccount: true });
  const session = createSessionFixture({ id: 'shared-bot', encryptionMode: 'plain', access: createSessionAccessFixture('view') });
  homes.answer(serverId, `/v2/sessions/${session.id}`, { body: createPlainSessionByIdResponseFixture(session) });
  const result = await createDefaultActionExecutor().execute('session.status.get', { sessionId: session.id, readiness: true,
    operation: 'credential', credentialPurpose: { consumer: { pluginId: 'acme.external', localId: 'helper' }, purpose: 'outside-write' } },
  { surface: 'ui', serverId, expectedAccountId: 'bob' });
  expect(result).toMatchObject({ ok: true, result: { readiness: {
    operation: 'credential', credential: { kind: 'unknown' }, status: 'unavailable', cause: 'invocation',
  } } });
  if (result.ok) expect(SessionStatusActionResultV1Schema.parse(result.result)).toEqual(result.result);
  expect(homes.requests.filter(request => request.path === '/v1/account/profile')).toHaveLength(0);
});

it('reads a Session for a Home the Action context names by profile id and the Account scope by its portable id', async () => {
  // A widget's picked Session is qualified by the portable Home id, while the caller's context carries the device profile id.
  const serverId = await homes.addHome({ name: 'Portable', serverUrl: 'https://portable.test', serverIdentityId: 'srv_status_portable', accountId: 'alice', currentAccount: true });
  const session = createSessionFixture({ id: 'portable-session', encryptionMode: 'plain', access: createSessionAccessFixture('view') });
  homes.answer(serverId, `/v2/sessions/${session.id}`, { body: createPlainSessionByIdResponseFixture(session) });
  const result = await createDefaultActionExecutor().execute('session.status.get', { sessionId: session.id },
    { surface: 'ui', serverId, expectedAccountId: 'alice' });
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { session: { id: session.id } } });
});

it.each(['accepted', 'personal', 'recipient', 'missing'] as const)('reads %s checkout context from the captured secondary Home without changing the focused Account', async scenario => {
  const serverId = await homes.addHome({ name: 'Secondary checkout', serverUrl: 'https://secondary-checkout.test',
    serverIdentityId: 'srv_secondary_checkout', accountId: 'alice', currentAccount: true, active: false });
  const focusedScope = { serverId: 'focused-home', accountId: 'focused-other-account' };
  getStorage().setState({ profileScope: focusedScope, projectAccountRows: null });
  const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'alice' };
  const checkout = { id: 'checkout', serverId: scope.serverId, machineId: 'checkout-machine', rootPath: '/work/project', createdAtMs: 1,
    source: { sourceId: 'private-project-source', revision: 1 },
    repositoryIdentity: { kind: 'github' as const, deployment: 'https://github.com', repository: 'acme/private-project' } };
  homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: createPlainProjectAccountRowListFixture({ workspaceRefs: [checkout] }) });
  const session = createSessionFixture({ id: 'secondary-checkout-session', encryptionMode: 'plain',
    ownerAccountId: scenario === 'recipient' ? 'another-owner' : 'alice',
    access: createSessionAccessFixture(scenario === 'recipient' ? 'view' : 'owner'),
    metadata: { ...createSessionFixture().metadata!, flavor: 'codex', machineId: checkout.machineId,
      path: scenario === 'personal' ? '/work/personal' : checkout.rootPath,
      ...(scenario === 'personal' ? {} : { workspaceId: scenario === 'missing' ? 'missing-checkout' : checkout.id }) } });
  homes.answer(serverId, `/v2/sessions/${session.id}`, { body: createPlainSessionByIdResponseFixture(session) });
  const executor = createDefaultActionExecutor();
  const context = { surface: 'ui' as const, serverId, expectedAccountId: 'alice' };
  const ordinary = await executor.execute('session.status.get', { sessionId: session.id }, context);
  expect(ordinary).toMatchObject({ ok: true, result: { session: { id: session.id } } });
  expect(ordinary).not.toHaveProperty('result.projectContextSource');
  expect(homes.requests.some(request => request.path.includes('/project-rows'))).toBe(false);
  const result = await executor.execute('session.status.get', { sessionId: session.id, includeAcceptedWorkspace: true }, context);
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { projectContextSource: {
    kind: scenario === 'accepted' ? 'source' : scenario === 'personal' ? 'personal' : 'unavailable',
  } } });
  if (scenario === 'accepted') expect(result).toMatchObject({ result: { projectContextSource: { sourceId: checkout.source.sourceId },
    acceptedWorkspace: { checkout: { serverId: scope.serverId, workspaceId: checkout.id }, repository: checkout.repositoryIdentity } } });
  else {
    expect(result).not.toHaveProperty('result.acceptedWorkspace');
    expect(JSON.stringify(result)).not.toContain(checkout.source.sourceId);
    expect(JSON.stringify(result)).not.toContain(checkout.repositoryIdentity.repository);
  }
  expect(homes.requests.filter(request => request.path.includes('/project-rows'))).toMatchObject([{
    serverId, serverUrl: 'https://secondary-checkout.test', token: createAccountTokenForTests('alice', { currentAccount: true }),
  }]);
  expect(getStorage().getState().profileScope).toEqual(focusedScope);
  expect(getStorage().getState().projectAccountRows).toBeNull();
  expect(network.requests).toHaveLength(0);
});

it.each(['accepted', 'recipient', 'unavailable'] as const)('projects %s checkout proof only on an explicit status read', async scenario => {
  const serverId = await homes.addHome({ name: 'Checkout', serverUrl: 'https://checkout-status.test', accountId: 'alice', currentAccount: true });
  const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'alice' };
  getStorage().setState({ profileScope: scope });
  const checkout = { id: 'checkout', serverId: scope.serverId, machineId: 'checkout-machine', rootPath: '/work/project', createdAtMs: 1,
    source: { sourceId: 'project-source', revision: 1 },
    repositoryIdentity: { kind: 'github' as const, deployment: 'https://github.com', repository: 'acme/project' } };
  homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: createPlainProjectAccountRowListFixture({
    workspaceRefs: scenario === 'unavailable' ? [] : [checkout],
  }) });
  const session = createSessionFixture({ id: 'checkout-session', encryptionMode: 'plain', ownerAccountId: scenario === 'recipient' ? 'other' : 'alice',
    access: createSessionAccessFixture(scenario === 'recipient' ? 'view' : 'owner'),
    metadata: { ...createSessionFixture().metadata!, flavor: 'codex', machineId: checkout.machineId, path: checkout.rootPath, workspaceId: checkout.id } });
  homes.answer(serverId, `/v2/sessions/${session.id}`, { body: createPlainSessionByIdResponseFixture(session) });
  const executor = createDefaultActionExecutor();
  const ordinary = await executor.execute('session.status.get', { sessionId: session.id }, { surface: 'ui', serverId, expectedAccountId: 'alice' });
  expect(ordinary).not.toHaveProperty('result.acceptedWorkspace');
  expect(ordinary).not.toHaveProperty('result.projectContextSource');
  if (scenario === 'recipient') expect(ordinary).not.toHaveProperty('result.agentTarget');
  else expect(ordinary).toMatchObject({ result: {
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
  } });
  const result = await executor.execute('session.status.get', { sessionId: session.id, includeAcceptedWorkspace: true },
    { surface: 'ui', serverId, expectedAccountId: 'alice' });
  expect(result).toMatchObject({ ok: true, result: { session: { id: session.id } } });
  if (scenario === 'accepted') expect(result).toMatchObject({ result: { projectContextSource: { kind: 'source', sourceId: 'project-source' }, acceptedWorkspace: {
    checkout: { serverId: scope.serverId, workspaceId: checkout.id, machineId: checkout.machineId, rootPath: checkout.rootPath }, repository: checkout.repositoryIdentity,
  } } });
  else {
    expect(result).not.toHaveProperty('result.acceptedWorkspace');
    expect(result).toMatchObject({ result: { projectContextSource: { kind: 'unavailable' } } });
  }
  expect(homes.requests.filter(request => request.path.includes('/project-rows'))).toHaveLength(1);
});


it('checks the stopped Session’s saved Provider route while its Agent is signed out', async () => {
  const serverId = await homes.addHome({ name: 'Provider route', serverUrl: 'https://provider-status.test', accountId: 'alice', currentAccount: true });
  const machineId = 'provider-machine';
  const agentTargetKey = 'agent:happier.agent.claude/claude';
  const connectionId = 'pc_session_zai';
  const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'alice' };
  let catalog = DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1;
  let revision = 1;
  const providerAction = createAccountProviderActionExecuteV1({ assertCurrent() {}, now: () => 1,
    readCatalog: async () => ({ status: 'ready', revision, catalog }),
    writeCatalog: async input => {
      catalog = input.catalog;
      revision += 1;
      return { status: 'updated' };
    },
    readDefinitions: async () => readAccountProviderDeclarations({ kind: 'account' }),
  });
  const publishCatalog = async () => {
    homes.answer(serverId, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, { body: { status: 'present', revision, content: { t: 'plain', v: catalog } } });
    await refreshProviderCatalog(scope);
    expect(getProviderCatalogSnapshot(scope)?.catalog).toMatchObject({ status: 'ready', revision });
  };
  expect(await providerAction(parseProviderActionRequestV1('providers.connections.create_contribution', {
    action: 'createContribution', connectionId, contributionKey: 'happier.provider.zai/zai', displayName: 'Z.AI',
    savedSecretId: formatSharedSavedSecretRefV1('zai-key'), enable: true,
  }), {})).toMatchObject({ ok: true });
  await publishCatalog();
  const machine = createHydratedPlainMachineFixture({ id: machineId, accountId: 'alice', machine: { activeAt: Date.now() } });
  await publishMachineInventoryForTest({ serverId, accountId: 'alice' }, [machine]);
  homes.answer(serverId, `/v1/machines/${machineId}`, {
    body: { machine: createPlainMachineRowFixture({ id: machineId, accountId: 'alice', machine }) },
  });
  const inventory = createReadyMachineAgentInventoryFixture([{ agentId: 'claude', title: 'Claude' }]);
  const providerRequirements = readAccountAgentProviderRequirements(agentTargetKey, { kind: 'account' });
  if (!providerRequirements) throw new Error('Expected bundled Claude Provider requirements');
  network.respond(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, {
    protocolVersion: 1, projection: { ...inventory.projection, agentsById: {
      claude: { ...inventory.projection.agentsById.claude, identity: { pluginId: 'happier.agent.claude', localId: 'claude' }, providerRequirements,
        connectedAccounts: readAccountAgentQualifiedConnectedAccounts(agentTargetKey, { kind: 'account' }) },
    } },
  });
  network.respond(RPC_METHODS.DAEMON_AGENTS_INSTALL_LIST, { jobs: [] });
  network.respond('capabilities.detect', { protocolVersion: 1, results: { 'cli.claude': { ok: true, checkedAt: 1, data: {
    agentId: 'claude', title: 'Claude', installed: true, version: '1.0.0', latestVersion: null, update: { supported: false, command: null },
    signIn: { status: 'signedOut', loginSupport: 'login_terminal' }, platform: { supported: true }, dependencies: [],
    install: { available: false, mode: 'manual', sizeBytes: null, guideUrl: null },
    isLoggedIn: false, authStatus: { state: 'logged_out', checkedAt: 1 },
  } } } });
  const read = async (id: string, modelSelectionIntentV2?: ReturnType<typeof SessionModelSelectionV2Schema.parse>) => {
    const session = createSessionFixture({ id, active: false, encryptionMode: 'plain', access: createSessionAccessFixture('owner'), metadata: {
      ...createSessionFixture().metadata!, machineId, flavor: 'claude', connectedServices: { v: 2, bindingsByServiceId: {} }, ...(modelSelectionIntentV2 ? { modelSelectionIntentV2 } : {}) } });
    homes.answer(serverId, `/v2/sessions/${id}`, { body: createPlainSessionByIdResponseFixture(session) });
    return createDefaultActionExecutor().execute('session.status.get', { sessionId: id, readiness: true },
      { surface: 'ui', serverId, expectedAccountId: 'alice' });
  };
  expect(await read('native-session')).toMatchObject({ ok: true, result: { readiness: { status: 'unavailable', cause: 'agent' } } });
  const modelSelection = SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 1, ref: {
    source: 'account_provider_connection', agentTargetKey, providerConnectionId: connectionId, modelId: 'glm-5' } });
  expect(await read('provider-session', modelSelection))
    .toMatchObject({ ok: true, result: { readiness: { status: 'ready', cause: null } } });
  expect(await providerAction(parseProviderActionRequestV1('providers.connections.enabled.set', {
    action: 'setEnabled', scope: 'account', connectionId, enabled: false,
  }), {})).toMatchObject({ ok: true });
  await publishCatalog();
  expect(await read('provider-session', modelSelection))
    .toMatchObject({ ok: true, result: { readiness: { status: 'unknown', cause: 'agent' } } });
});

it('reads qualified configured ACP facts for a Session declaring the bare Agent id', async () => {
  const serverId = await homes.addHome({ name: 'ACP', serverUrl: 'https://acp-status.test', accountId: 'alice', currentAccount: true });
  const machineId = 'acp-machine';
  const definitionId = 'qa-foldseed-acp';
  const session = createSessionFixture({ id: 'acp-status', encryptionMode: 'plain', access: createSessionAccessFixture('owner'),
    metadata: { ...createSessionFixture().metadata, machineId,
      runtimeDescriptorV1: { v: 1, agentId: 'custom-acp', agent: { definitionId } },
      acpConfiguredBackendV1: { v: 1, updatedAt: 1, backendId: definitionId, title: 'Foldseed' } } });
  homes.answer(serverId, `/v2/sessions/${session.id}`, { body: createPlainSessionByIdResponseFixture(session) });
  const key = serverAccountScopedResourceKey({ serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'alice' }, 'machine-agents', machineId);
  machineAgentInventoryStore.publish(key, { status: 'ready', lastCheckedAt: 1, items: [{
    agentId: 'happier.agent.custom-acp/custom-acp', definitionId, title: 'Foldseed', installed: true,
    version: null, latestVersion: null, update: { supported: false, command: null },
    signIn: { status: 'unknown', loginSupport: 'unsupported' }, platform: { supported: true }, dependencies: [],
    install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null },
  }] });
  const result = await createDefaultActionExecutor().execute('session.status.get', { sessionId: session.id, readiness: true },
    { surface: 'ui', serverId, expectedAccountId: 'alice' });
  expect(result).toMatchObject({ ok: true, result: { readiness: { agent: { agentId: 'happier.agent.custom-acp/custom-acp', definitionId } } } });
});
