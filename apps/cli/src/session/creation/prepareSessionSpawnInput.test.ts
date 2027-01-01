import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { configuration, reloadConfiguration } from '@/configuration';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import {
  getActiveAccountSettingsSnapshotLifetimeToken,
  resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { commitDaemonLaunchSession } from '@/daemon/spawn/commitDaemonLaunchSession';
import { resolveSessionSpawnManagedDefaults } from './resolveSessionSpawnManagedDefaults';
import { prepareSessionMemoryInheritance, prepareSessionPromptStackInputs } from '@/agent/prompting/coding/sessionPromptStack';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ExternalActionExecutionAuthorizationV1Schema, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, projectExternalActionProjectSessionDefaultsAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { resolveManagedSessionDefaults } from '@happier-dev/protocol/teams/managedDefaults';
import { TeamSummaryV1Schema, resolveTeamAdmissionProjectionV1 } from '@happier-dev/protocol/teams/projections';
import { SESSION_MESSAGE_COLLECT_SETTING_ID } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { NO_TEAM_CAPABILITIES_V1 } from '@happier-dev/protocol/teams/capabilities';
import { ExternalActionRequesterInvocationV1Schema, projectExternalActionRequesterInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { SessionSpawnNewActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { resolveManagedAcquireReviewV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MANAGED_PRESET_ACQUIRE_ROUTING_PATH_V1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { createPrepareSessionSpawnInput } from './prepareSessionSpawnInput';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { readSessionCreationAccountSettingsContext } from './cliManagedSessionDefaultsContext';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { readExternalActionRequesterInvocation } from '@/api/externalActionExecutionAuthorization';
import { resolveSessionSpawnMultiProviderPool } from '@happier-dev/protocol/connect/multiProviderPoolV1';

// HTTP is the boundary. Preparation, context loading, custody and precedence stay real.
afterEach(() => vi.restoreAllMocks());

it('does not load fresh defaults while preparing an ordinary attached Session', async () => {
  const credentials = { token: 'requester-token', encryption: null, credentialProvenance: 'stored_session' as const };
  const readDefaults = vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { homeDefaults: null } });
  const operation = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://home.test',
    isCurrent: async () => true, snapshot: { settings: accountSettingsParse({}), settingsVersion: 0,
      loadedAtMs: 1, settingsSecretsReadKeys: [], source: 'network',
      scopeKey: resolveAccountSettingsScopeKey(credentials) } });
  const prepare = createPrepareSessionSpawnInput({ credentials, token: credentials.token, mode: 'plain',
    sessionId: 'parent-session', ctx: null, serverId: 'home', serverHttpBaseUrl: 'https://home.test',
    savedSecretOperationContext: operation,
  }, { serverId: 'home', serverHttpBaseUrl: 'https://home.test' }, {
    spawnConnectedServicesList: async () => { throw new Error('no connected-services intent'); },
  });
  const input = { executionTarget: { serverId: 'home', machineId: 'machine' },
    agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.muse', localId: 'muse' } },
    directory: { kind: 'path' as const, path: '/repo' } };
  const context = { surface: 'agent' as const, authority: 'account_automation' as const,
    defaultSessionId: 'parent-session',
    actionCaller: { kind: 'session' as const, sessionId: 'parent-session', starterDepth: 0, turnDepth: 0 } };
  await expect(prepare(input, context)).resolves.toMatchObject({ input });
  expect(readDefaults).not.toHaveBeenCalled();
  await prepare({ ...input, projectContext: { projectRef: { serverId: 'home', projectKey: 'selected' } } }, context);
  expect(readDefaults).toHaveBeenCalled();
});

it.each([
  { start: 'provider', afterMinutes: null, caller: 'cli', hasSnapshot: true, source: 'member', expected: null },
  { start: 'replay', afterMinutes: 7, caller: 'cli', hasSnapshot: true, source: 'member', expected: 7 },
  { start: 'replay', afterMinutes: 7, caller: 'own agent', hasSnapshot: true, source: 'member', expected: 7 },
  { start: 'provider', afterMinutes: undefined, caller: 'cli', hasSnapshot: true, source: 'default', expected: 2 },
  { start: 'provider', afterMinutes: undefined, caller: 'cli', hasSnapshot: false, source: 'default', expected: 2 },
  { start: 'replay', afterMinutes: 7, caller: 'another person through the agent', hasSnapshot: true, source: 'default', expected: 2 },
] as const)('uses the captured Account Collect choice without reading settings for a $start start ($caller, $afterMinutes, snapshot=$hasSnapshot)', async ({
  start, afterMinutes, caller, hasSnapshot, source, expected,
}) => {
  const accountId = 'starting-account';
  const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
  const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
  const home = { serverId: 'home', serverHttpBaseUrl: 'https://home.test' };
  const rawSettings = afterMinutes === undefined ? {} : { [SESSION_MESSAGE_COLLECT_SETTING_ID]: { afterMinutes } };
  const operation = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: home.serverHttpBaseUrl,
    isCurrent: async () => true, snapshot: hasSnapshot ? { settings: accountSettingsParse(rawSettings), rawSettings,
      settingsVersion: 3, loadedAtMs: 1, settingsSecretsReadKeys: [], source: 'network',
      scopeKey: resolveAccountSettingsScopeKey({ token: token }) } : null });
  const get = vi.spyOn(axios, 'get').mockRejectedValue(new Error('retained start must use its captured data'));
  const request = vi.spyOn(axios, 'request').mockRejectedValue(new Error('retained start must use its captured data'));
  const post = vi.spyOn(axios, 'post').mockRejectedValue(new Error('retained start must use its captured data'));
  const prepare = createPrepareSessionSpawnInput({ credentials, token, mode: 'plain', ctx: null,
    sessionId: '', ...home, savedSecretOperationContext: operation }, home, {
    spawnConnectedServicesList: async () => { throw new Error('no connected-services intent'); },
  });
  const prepared = await prepare({ executionTarget: { serverId: home.serverId, machineId: 'machine' },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    directory: { kind: 'path', path: '/repo' }, ...(start === 'provider' ? { configuration: {
      providerSessionResume: { kind: 'provider_session.v1', providerSessionId: 'native-conversation' },
      mode: { value: null, updatedAtMs: 1 }, model: { value: null, updatedAtMs: 1 },
      permissionIntent: { value: null, updatedAtMs: 1 }, options: {},
    } } : { sourceContext: { v: 1, kind: 'session_replay', sourceSessionId: 'source', forkPoint: { type: 'latest' } } }) },
  caller === 'cli' ? { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } }
    : { surface: 'agent', authority: 'account_automation', defaultSessionId: 'parent-session',
      actionCaller: { kind: 'session', sessionId: 'parent-session', starterDepth: 0, turnDepth: 0 },
      actionRequestAttributionV1: {
        requestRef: 'request',
        requester: { serverId: home.serverId, accountId: caller === 'own agent' ? accountId : 'another-account' },
        persona: { serverId: home.serverId, sessionId: 'parent-session' },
        origin: null,
      } });
  expect(prepared.defaults.sessionMessageCollect).toMatchObject({ source, value: { afterMinutes: expected } });
  expect(get).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

it.each([
  { managedBy: 'another computer', managing: { machineId: 'machine', installationId: 'installation' }, asks: 'machine' },
  { managedBy: 'no computer', managing: undefined, asks: 'own-machine' },
  { managedBy: 'no computer, for a Crew member in a Discussion', managing: undefined, asks: 'own-machine', member: {
    crewId: 'crew', crewRowId: 'reviewer', discussionParticipant: { discussionId: 'discussion', participantSlotId: 'slot' } } },
] as const)('asks for the new computer in the name of the Machine Pool that chose the preset (managed by $managedBy)', async ({ managing: controller, asks, ...start }) => {
  const home = { serverId: 'home', serverHttpBaseUrl: 'https://home.test' };
  const credentials = { token: 'requester-token', encryption: null, credentialProvenance: 'stored_session' as const };
  const operation = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: home.serverHttpBaseUrl,
    isCurrent: async () => true, snapshot: { settings: accountSettingsParse({}), settingsVersion: 0,
      loadedAtMs: 1, settingsSecretsReadKeys: [], source: 'network',
      scopeKey: resolveAccountSettingsScopeKey(credentials) } });
  const controllerAccess = { custodian: { accountId: 'owner' },
    installationMlDsa65PublicKey: Buffer.from(installationKeyPairFixture().publicKey).toString('base64url') };
  vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { homeDefaults: null } });
  vi.spyOn(axios, 'post').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/machines/presets/get') return { status: 200, data: { kind: 'found', preset: {
      id: 'preset', homeId: 'home', revision: 4, owner: { kind: 'account', accountId: 'owner' }, ...(controller ? { controller } : {}),
      contentEncryptionMode: 'plain', content: { t: 'plain', v: {} }, recipients: [] } } };
    if (controller && path === MANAGED_PRESET_ACQUIRE_ROUTING_PATH_V1) return { status: 200, data: { kind: 'resolved', controller, controllerAccess } };
    throw new Error(`Unexpected Home request ${path}`);
  });
  const prepare = createPrepareSessionSpawnInput({ credentials, token: credentials.token, mode: 'plain',
    sessionId: '', ctx: null, ...home, savedSecretOperationContext: operation, explicitMachineId: 'own-machine' }, home, {
    spawnConnectedServicesList: async () => { throw new Error('no connected-services intent'); },
  });
  const prepared = await prepare({ creationKey: SessionCreationKeyV1Schema.parse('pool-start'), directory: { kind: 'path', path: '/repo' },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.muse', localId: 'muse' } },
    sessionPlacement: { kind: 'preset', homeId: 'home', presetId: 'preset', poolId: 'pool', projectFiles: { kind: 'none' } },
    ...('member' in start ? start.member : {}),
  }, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } });
  // Without the Pool, the Home would start the computer and not count it toward the Pool's "At most".
  expect(prepared.defaults.managedPresetAcquisition?.selection)
    .toEqual({ kind: 'preset', homeId: 'home', id: 'preset', revision: 4, poolId: 'pool' });
  expect(resolveManagedAcquireReviewV1(prepared.defaults.managedPresetAcquisition!).controller).toEqual(controller);
  expect(prepared.input.executionTarget).toEqual({ serverId: 'home', machineId: asks });
});

it('starts a Crew row that names no Agent on the lead\'s Agent and Provider model', async () => {
  const credentials = { token: 'requester-token', encryption: null, credentialProvenance: 'stored_session' as const };
  vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { homeDefaults: null } });
  const operation = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://home.test',
    isCurrent: async () => true, snapshot: { settings: accountSettingsParse({}), settingsVersion: 0,
      loadedAtMs: 1, settingsSecretsReadKeys: [], source: 'network',
      scopeKey: resolveAccountSettingsScopeKey(credentials) } });
  const prepare = createPrepareSessionSpawnInput({ credentials, token: credentials.token, mode: 'plain',
    sessionId: 'lead', ctx: null, serverId: 'home', serverHttpBaseUrl: 'https://home.test',
    savedSecretOperationContext: operation,
  }, { serverId: 'home', serverHttpBaseUrl: 'https://home.test' }, {
    spawnConnectedServicesList: async () => { throw new Error('no connected-services intent'); },
  });
  const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
  const modelSelection = { v: 2 as const, updatedAt: 0, ref: { source: 'account_provider_connection' as const,
    agentTargetKey: 'agent:happier.agent.codex/codex' as const,
    providerConnectionId: ProviderConnectionIdSchema.parse('pc_lead'), modelId: 'lead-model' } };
  await expect(prepare({ crewRowId: 'deckhand' }, { surface: 'agent', authority: 'account_automation', defaultSessionId: 'lead',
    actionCaller: { kind: 'session', sessionId: 'lead', starterDepth: 0, turnDepth: 0 } }, {
    // A running Session's metadata names its built-in Agent this way.
    parent: { agentTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' }, modelSelection,
      executionTarget: { serverId: 'home', machineId: 'machine' },
      directory: { kind: 'path', path: '/repo' } } })).resolves.toMatchObject({ input: { agentTarget, modelSelection } });
});

it('uses the Account Machine selector when a named Project has no placement and the terminal has no local Machine', async () => {
  await withConfiguredDaemonTestHome({ prefix: 'project-session-machine-fallback-' }, async () => {
    const home = { serverId: 'home', serverHttpBaseUrl: 'https://home.test' };
    const credentials = { token: 'requester-token', encryption: null, credentialProvenance: 'stored_session' as const };
    const operation = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: home.serverHttpBaseUrl,
      isCurrent: async () => true, snapshot: { settings: accountSettingsParse({}), settingsVersion: 0,
        loadedAtMs: 1, settingsSecretsReadKeys: [], source: 'network',
        scopeKey: resolveAccountSettingsScopeKey(credentials) } });
    vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { homeDefaults: null } });
    const machine = (id: string) => ({ id, active: true, activeAt: Date.now(),
      managedMachineRef: null, revokedAt: null, replacedByMachineId: null });
    const machines = [machine('remote-one')];
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      if (url !== `${home.serverHttpBaseUrl}/v1/machines`) throw new Error(`Unexpected Machine inventory URL ${url}`);
      return { status: 200, data: machines };
    });
    const prepare = createPrepareSessionSpawnInput({ credentials, token: credentials.token, mode: 'plain',
      sessionId: '', ctx: null, ...home, savedSecretOperationContext: operation }, home, {
      spawnConnectedServicesList: async () => { throw new Error('no connected-services intent'); },
    });
    const input = { projectContext: { projectRef: { serverId: home.serverId, projectKey: 'selected' } },
      directory: { kind: 'path', path: '/repo' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.muse', localId: 'muse' } } } as const;
    const context = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } } as const;

    await expect(prepare(input, context)).resolves.toMatchObject({ input: {
      executionTarget: { serverId: home.serverId, machineId: 'remote-one' },
    } });

    machines.push(machine('remote-two'));
    await expect(prepare(input, context)).rejects.toMatchObject({
      errorCode: 'machine_selection_required', details: { candidates: ['remote-one', 'remote-two'] }, effectAttempted: false,
    });
  });
});

it.each([true, false])('uses the receiving Machine catalog to prepare a contributed Agent (listed: %s)', async listed => {
  const credentials = { token: 'requester-token', encryption: null, credentialProvenance: 'stored_session' as const };
  const home = { serverId: 'home', serverHttpBaseUrl: 'https://home.test' };
  const executionTarget = { serverId: 'home', machineId: 'plugin-machine' };
  const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'qa.w15-media', localId: 'native-media' } };
  const agentId = 'qa.w15-media/native-media';
  const response = DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
    protocolVersion: 1,
    projection: { v: 2, generation: 1, familiesById: {},
      agentsById: listed ? { [agentId]: { id: agentId, identity: agentTarget.identity, connectedAccounts: [{
        purpose: 'login', service: { pluginId: 'qa.w15-media', localId: 'media-service' }, materializationKinds: ['environment'],
      }] } } : {} },
  });
  const readMachine = vi.spyOn(machineRpc, 'callMachineRpc').mockResolvedValue(response);
  const input = { executionTarget, agentTarget, directory: { kind: 'path' as const, path: '/repo' },
    connectedServicesAuthIntent: { kind: 'native' as const } };
  vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { homeDefaults: null } });
  const operation = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: home.serverHttpBaseUrl,
    isCurrent: async () => true, snapshot: { settings: accountSettingsParse({}), settingsVersion: 0,
      loadedAtMs: 1, settingsSecretsReadKeys: [], source: 'network',
      scopeKey: resolveAccountSettingsScopeKey(credentials) } });
  const deps = createCliActionDeps({ credentials, token: credentials.token, mode: 'plain',
    sessionId: '', ctx: null, serverId: home.serverId, serverHttpBaseUrl: home.serverHttpBaseUrl,
    serverIdentityId: home.serverId, savedSecretOperationContext: operation });
  const prepared = deps.prepareSessionSpawnNewInput!(input, { surface: 'cli', authority: 'present_user' });
  if (listed) await expect(prepared).resolves.toMatchObject({ input: { executionTarget, agentTarget,
    connectedServices: { v: 2, bindingsByServiceId: { 'qa.w15-media/media-service': { source: 'native' } } } } });
  else await expect(prepared).rejects.toMatchObject({ message: 'target_unavailable',
    details: { reason: 'agent_contribution_unavailable' } });
  expect(readMachine).toHaveBeenCalledWith(expect.objectContaining({
    machineId: executionTarget.machineId, method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
    request: { machineId: executionTarget.machineId, selection: 'agents' },
  }));
});

it('selects the requester’s Connected Account for an Agent declared only by the receiving Machine', async () => {
  const requester = { token: 'remote-agent-requester', encryption: null, credentialProvenance: 'stored_session' as const };
  const home = { serverId: 'home', serverHttpBaseUrl: 'https://home.test' };
  const executionTarget = { serverId: home.serverId, machineId: 'plugin-machine' };
  const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'fixture.remote-agent', localId: 'helper' } };
  const agentId = 'fixture.remote-agent/helper';
  const service = { pluginId: 'fixture.remote-agent', localId: 'login' };
  const serviceId = 'fixture.remote-agent/login';
  vi.spyOn(machineRpc, 'callMachineRpc').mockResolvedValue(DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
    protocolVersion: 1,
    projection: { v: 2, generation: 1, familiesById: {}, agentsById: {
      [agentId]: { id: agentId, identity: agentTarget.identity, connectedAccounts: [{
        purpose: 'login', service, credentialKinds: ['token'], materializationKinds: ['environment'],
      }] },
    } },
  }));
  vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { homeDefaults: null } });
  let ambiguous = false;
  vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    if (path.includes('/connected-metadata/')) return { status: 200, data: { status: 'absent' } };
    expect(path).toBe('/v1/account/profile');
    expect(config?.headers?.Authorization).toBe(`Bearer ${requester.token}`);
    return { status: 200, data: { id: 'requester', connectedAccountsV4: [{
      ref: { service, accountId: 'work' }, status: 'connected', kind: 'token', authenticationModeId: 'token',
      revisionSemantics: 'legacy_unfenced', credentialRevision: null, configurationReady: true, configurationRevision: null,
    }], connectedAccountGroupsV4: ambiguous ? [{
      v: 1, ref: { service, groupId: 'work' }, displayName: 'Work group', incarnation: 'fixture-group',
      policy: { autoSwitch: false }, activeConnectedAccountId: 'work', generation: 1, runtimeStateRevision: 0,
      state: {}, createdAt: 1, updatedAt: 1, members: [{ v: 1, connectedAccountId: 'work', priority: 0,
        enabled: true, state: {}, createdAt: 1, updatedAt: 1 }],
    }] : [] } };
  });
  const operation = createInvocationSavedSecretOperationContextV1({ credentials: requester, serverHttpBaseUrl: home.serverHttpBaseUrl,
    isCurrent: async () => true, snapshot: { settings: accountSettingsParse({}), settingsVersion: 0,
      loadedAtMs: 1, settingsSecretsReadKeys: [], source: 'network',
      scopeKey: resolveAccountSettingsScopeKey({ token: requester.token }) } });
  const deps = createCliActionDeps({ credentials: requester, token: requester.token, mode: 'plain',
    sessionId: '', ctx: null, ...home, serverIdentityId: home.serverId, savedSecretOperationContext: operation });
  const input = { executionTarget, agentTarget, directory: { kind: 'path' as const, path: '/repo' } };
  const context = { surface: 'cli', authority: 'present_user' } as const;
  const shorthand = { kind: 'connected', id: 'work', selection: null, serviceId: null } as const;
  const bindings = { input: { connectedServices: { v: 2, bindingsByServiceId: {
    [serviceId]: { source: 'connected', selection: 'profile', profileId: 'work' },
  } } } };
  await expect(deps.prepareSessionSpawnNewInput!({ ...input,
    connectedServicesAuthIntent: { ...shorthand, selection: 'profile', serviceId },
  }, context)).resolves.toMatchObject(bindings);
  await expect(deps.prepareSessionSpawnNewInput!({ ...input, connectedServicesAuthIntent: shorthand }, context))
    .resolves.toMatchObject(bindings);
  ambiguous = true;
  await expect(deps.prepareSessionSpawnNewInput!({ ...input, connectedServicesAuthIntent: shorthand }, context))
    .rejects.toMatchObject({ errorCode: 'connected_service_auth_ambiguous', effectAttempted: false });
});

it.each([
  { unreadableTeam: false, manager: undefined, rawSettings: {}, source: 'default', afterMinutes: 2 },
  { unreadableTeam: false, manager: { sessionId: 'lead' }, rawSettings: { sessionMessageCollect: { afterMinutes: null } }, source: 'member', afterMinutes: null },
  { unreadableTeam: true, manager: { sessionId: 'lead' }, rawSettings: { sessionMessageCollect: { afterMinutes: 7 } }, source: 'team', afterMinutes: null },
])('carries the receiving Session’s $source collection choice without the Account snapshot (unreadable Team: $unreadableTeam)', async ({ unreadableTeam, manager, rawSettings, source, afterMinutes }) => {
  const credentials = { token: 'requester-token', encryption: null, credentialProvenance: 'stored_session' as const };
  const operation = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: 'https://home.test',
    isCurrent: async () => true, snapshot: { settings: accountSettingsParse(rawSettings), rawSettings: { ...rawSettings, usageLimitRecoveryPreference: 'wait' }, settingsVersion: 987654321,
      loadedAtMs: 1, settingsSecretsReadKeys: [], source: 'network',
      scopeKey: resolveAccountSettingsScopeKey(credentials) } });
  vi.spyOn(axios, 'request').mockImplementation(async config =>
    config.url?.endsWith('/v1/teams/get') ? { status: 404, data: { error: 'team_not_found' } }
      : { status: 200, data: { homeDefaults: null } });
  const prepare = createPrepareSessionSpawnInput({ credentials, token: credentials.token, mode: 'plain',
    sessionId: '', ctx: null, serverId: 'home', serverHttpBaseUrl: 'https://home.test', savedSecretOperationContext: operation,
  }, { serverId: 'home', serverHttpBaseUrl: 'https://home.test' }, {
    spawnConnectedServicesList: async () => { throw new Error('no connected-services intent'); },
  });
  const context = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
  const prepared = await prepare({ executionTarget: { serverId: 'home', machineId: 'machine' },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    directory: { kind: 'path', path: '/repo' }, ...(manager ? { manager } : {}),
    ...(unreadableTeam ? { primaryTeamId: 'unreadable-team' } : {}) }, context);
  if (unreadableTeam) expect(prepared.defaults.context.readFailures?.team).toMatchObject({ errorCode: 'team_not_found' });
  expect(readSessionCreationAccountSettingsContext(prepared.defaults)?.settingsVersion).toBe(987654321);

  SessionSpawnNewActionInputV2Schema.parse(prepared.input);
  const invocationInput = {
    actionId: 'session.spawn_new',
    context: { ...context, sessionCreationDefaults: prepared.defaults },
    account: { accountId: 'requester', serverId: 'home' },
    target: { kind: 'machine' as const, machineId: 'machine' },
  };
  const invocation = projectExternalActionRequesterInvocationV1(invocationInput);
  expect(invocation?.sessionCreationDefaults).toMatchObject({ multiProviderPool: null,
    sessionMessageCollect: unreadableTeam
      ? { status: 'unavailable', source }
      : { status: 'available', source, value: { afterMinutes } },
  });
  expect(invocation?.sessionCreationDefaults?.startSettingsApplied?.usageLimitRecoveryPreference?.usageLimitRecoveryDecision)
    .toMatchObject(unreadableTeam ? { status: 'unavailable', source: 'team' } : { status: 'available', value: 'wait' });
  expect(readSessionCreationAccountSettingsContext(invocation?.sessionCreationDefaults)).toBeUndefined();
  expect(JSON.stringify({ input: prepared.input, defaults: prepared.defaults })).not.toContain('987654321');
});

it('preserves the CLI requester’s pool when the receiving Machine has no local copy', async () => {
  const credentials = { token: 'requester-token', encryption: null, credentialProvenance: 'stored_session' as const };
  const home = { serverId: 'home', serverHttpBaseUrl: 'https://home.test' };
  const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
  const groupIds = ['first', 'second', 'third'];
  const operation = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: home.serverHttpBaseUrl,
    isCurrent: async () => true, snapshot: { settings: accountSettingsParse({ multiProviderPoolsV1: [{ id: 'my-pool', label: 'My pool',
      legs: groupIds.map(groupId => ({ group: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId },
        fallback: { agentTarget, modelId: 'test-model' } })), models: [],
    }] }), settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], source: 'network',
      scopeKey: resolveAccountSettingsScopeKey(credentials) } });
  const readDefaults = vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { homeDefaults: null } });
  const inventory = { spawnConnectedServicesList: async () => { throw new Error('Pool admission uses its pinned groups'); } };
  const context = { surface: 'cli' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } };
  const origin = createPrepareSessionSpawnInput({ credentials, token: credentials.token, mode: 'plain', ctx: null,
    ...home, sessionId: 'parent-session', savedSecretOperationContext: operation }, home, inventory);
  const input = { multiProviderPoolId: 'my-pool', executionTarget: { serverId: 'home', machineId: 'machine' },
    agentTarget, directory: { kind: 'path' as const, path: '/repo' } };
  const prepared = await origin(input, context);
  const { sessionCreationDefaults } = ExternalActionRequesterInvocationV1Schema.parse(
    readExternalActionRequesterInvocation({ ...context, sessionCreationDefaults: prepared.defaults }),
  );
  if (!sessionCreationDefaults) throw new Error('Expected the protected origin pool');
  readDefaults.mockClear().mockRejectedValue(new Error('Receiver must use the protected defaults'));
  const receiver = createPrepareSessionSpawnInput({ credentials: { ...credentials, token: 'custodian-token' },
    token: 'custodian-token', mode: 'plain', ctx: null, ...home, sessionId: '' }, home, inventory);
  const received = await receiver(prepared.input, { ...context, sessionCreationDefaults });
  const pool = resolveSessionSpawnMultiProviderPool({ settings: accountSettingsParse({}),
    poolId: input.multiProviderPoolId, poolSnapshot: received.defaults.multiProviderPool, authoredProviderBinding: false });
  expect(pool.kind === 'pool' ? Array.from(pool.routes, route => route.groupId) : pool).toEqual(groupIds);
  expect(readDefaults).not.toHaveBeenCalled();

  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'root-proof', binding: {
    accountId: 'requester', custodianAccountId: 'custodian', accountEncryptionMode: 'plain',
    authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: 'home',
    machineId: 'machine', installationId: 'installed', actionId: 'session.spawn_new', requestId: 'spawn',
    target: { kind: 'machine', machineId: 'machine' }, requestEnvelopeDigest: 'a'.repeat(43),
  } });
  await expect(receiver(prepared.input, {
    surface: 'rpc', authority: 'account_automation', externalActionExecutionAuthorization: authorization,
    externalActionTarget: authorization.binding.target,
  })).rejects.toMatchObject({
    message: 'target_unavailable',
    details: { reason: 'multi_provider_pool_unavailable' },
  });
  expect(readDefaults).not.toHaveBeenCalled();
});

it('preserves the auth authoring refusal for a native Codex target with a Muse shorthand and flat model', async () => {
  const credentials = { token: 'requester-token', encryption: null, credentialProvenance: 'stored_session' as const };
  const home = { serverId: 'home', serverHttpBaseUrl: 'https://home.test' };
  const operation = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl: home.serverHttpBaseUrl,
    isCurrent: async () => true, snapshot: { settings: accountSettingsParse({}), settingsVersion: 0,
      loadedAtMs: 1, settingsSecretsReadKeys: [], source: 'network',
      scopeKey: resolveAccountSettingsScopeKey(credentials) } });
  vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { homeDefaults: null } });
  const listInventory = vi.fn(async () => ({ items: [{ serviceId: 'happier.agent.muse/muse-account',
    profiles: [{ profileId: 'muse-contributor' }] }] }));
  const prepare = createPrepareSessionSpawnInput({ credentials, token: credentials.token, mode: 'plain',
    sessionId: '', ctx: null, ...home, savedSecretOperationContext: operation,
  }, home, { spawnConnectedServicesList: listInventory });
  await expect(prepare({ executionTarget: { serverId: 'home', machineId: 'machine' },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    directory: { kind: 'path', path: '/repo' },
    connectedServicesAuthIntent: { kind: 'connected', serviceId: null, selection: null, id: 'muse-contributor' },
    modelSelection: { v: 1, updatedAt: 123, ref: { agentTargetKey: 'agent:happier.agent.codex/codex',
      providerConnectionId: null, modelId: 'meta/muse-spark-1.3-contributor' } },
  }, { surface: 'cli', authority: 'present_user' })).rejects.toMatchObject({
    message: 'connected_service_auth_not_found:cs:muse-contributor',
    ok: false, errorCode: 'connected_service_auth_not_found', effectAttempted: false,
    failureCause: { phase: 'session.spawn_new.auth_authoring', errorClass: 'Error',
      errorCode: 'connected_service_auth_not_found', httpStatus: null },
  });
  expect(listInventory).toHaveBeenCalledTimes(1);
});

it.each(['machine', 'preset', 'unavailable-team', 'automatic', 'authored-model'] as const)('prepares public no-box defaults while preserving private preset custody (%s)', async placement => {
  const token = `e30.${Buffer.from(JSON.stringify({ sub: 'custodian' })).toString('base64url')}.signature`;
  const keys = installationKeyPairFixture();
  const projectContext = { projectRef: { serverId: 'home', projectKey: 'private' }, sourceRef: { serverId: 'home', sourceId: 'selected' } };
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'root-proof', binding: {
    accountId: 'requester', principalId: 'requester', credentialId: 'pat', grant: API_TOKEN_FULL_GRANT_V1,
    accountEncryptionMode: 'e2ee', custodianAccountId: 'custodian', serverIdentityId: 'home',
    machineId: 'machine', installationId: 'installed', actionId: 'session.spawn_new', requestId: 'birth',
    target: { kind: 'machine', machineId: 'machine' }, requestEnvelopeDigest: 'a'.repeat(43),
    projectSessionDefaultsAdmission: projectExternalActionProjectSessionDefaultsAdmissionV1('session.spawn_new', { projectContext }),
  } });
  const reads: string[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async () => { throw new Error('private Account GET is unavailable without requester custody'); });
  vi.spyOn(axios, 'post').mockImplementation(async () => { throw new Error('private Account POST is unavailable without requester custody'); });
  vi.spyOn(axios, 'request').mockImplementation(async config => {
    const url = new URL(String(config.url));
    const path = url.pathname + url.search;
    reads.push(url.pathname);
    const headers = config.headers;
    expect(Object.keys(headers ?? {}).map(name => name.toLowerCase())).not.toContain('authorization');
    const effectActionId = url.pathname === '/v1/teams/get' ? 'teams.get'
      : url.pathname === '/v1/home/governance/get' ? 'home.governance.get' : 'projects.sources.read';
    expect(verifyExternalActionMachineRequestV1({ authorizationToken: authorization.token, effectActionId,
      target: authorization.binding.target, installationId: 'installed', requestId: 'birth',
      method: String(config.method).toUpperCase(), path, ...(config.data === undefined ? {} : { body: config.data }),
      publicKey: keys.publicKey, signature: String(headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]) })).toBe(true);
    if (url.pathname === '/v1/projects/sources/selected') return { status: 200, data: { ok: true,
      source: { id: 'selected', name: 'Shared', revision: 1, owner: { kind: 'team', teamId: 'team' },
        audience: [], createdByAccountId: 'owner' }, canManage: false,
      sessionDefaults: { revision: 1, defaults: { approvalProfileId: 'project-profile',
        ...(placement === 'preset' ? { placement: { kind: 'preset', homeId: 'home', presetId: 'shared-preset' } } : {}),
        defaultAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } } } } };
    if (placement === 'unavailable-team' && url.pathname === '/v1/teams/get') {
      return { status: 404, data: { error: 'team_not_found' } };
    }
    if (url.pathname === '/v1/home/governance/get') throw new Error('optional Home is unreachable');
    if (url.pathname === '/v1/teams/get') return { status: 200, data: TeamSummaryV1Schema.parse({
      id: 'team', name: 'Team', description: null, logo: null, archivedAt: null, recovery: null,
      policy: { v: 1, sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed',
        defaultSessionHistoryAccess: 'from_membership', admissionMode: 'invite_only', authenticationPolicy: null,
        managedDefaults: { team: { approvalProfileId: 'team-profile', modelByAgentTargetKey: {
          'agent:happier.agent.codex/codex': { v: 2, updatedAt: 7, ref: { source: 'team_resource',
            teamId: 'team', resourceId: 'model-resource', expectedResourceRevision: 3, deliveryMode: 'brokered',
            agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'muse-spark-1.3-contributor' },
        } } }, groups: {} }, homeDefaults: null },
      managedDefaultsGroupIds: [], viewerRole: 'member', capabilities: { ...NO_TEAM_CAPABILITIES_V1, viewTeam: true },
      admission: resolveTeamAdmissionProjectionV1(), counts: null }) };
    throw new Error(`Unexpected HTTP read ${path}`);
  });
  const prepare = createPrepareSessionSpawnInput({ credentials: { token, encryption: null }, token, mode: 'plain',
    sessionId: '', ctx: null, rawSession: {}, serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.test',
    externalActionMachineInstallationId: 'installed', externalActionMachineRequestPrivateKey: keys.secretKey,
  }, { serverId: 'home', serverHttpBaseUrl: 'https://home.test' }, {
    spawnConnectedServicesList: async () => { throw new Error('no connected-services intent'); },
  });
  const preparation = prepare({ ...(placement !== 'preset' ? { executionTarget: { serverId: 'home', machineId: 'machine' } } : {}),
    directory: { kind: 'path', path: '/repo' }, projectContext,
    ...(placement === 'automatic' || placement === 'authored-model' ? { configuration: {
      mode: { value: null, updatedAtMs: 1 }, permissionIntent: { value: null, updatedAtMs: 1 }, options: {},
      model: { value: placement === 'automatic' ? null : 'my-model', updatedAtMs: 7, selectionSource: 'explicit' },
    } } : {}) }, { surface: 'rpc', authority: 'account_automation', externalActionExecutionAuthorization: authorization,
    externalActionTarget: authorization.binding.target });
  if (placement === 'preset') {
    await expect(preparation).rejects.toMatchObject({ errorCode: 'client_required' });
    expect(reads).toEqual(['/v1/projects/sources/selected', '/v1/teams/get']);
    return;
  }
  const prepared = await preparation;
  expect(prepared.input.agentTarget).toMatchObject({ identity: { localId: 'codex' } });
  if (placement === 'automatic' || placement === 'authored-model') {
    expect(prepared.input.modelSelection).toBeUndefined();
    expect(prepared.input.configuration).toMatchObject({ model: {
      value: placement === 'automatic' ? null : 'my-model', selectionSource: 'explicit',
    } });
  } else if (placement !== 'unavailable-team') expect(prepared.input.modelSelection).toEqual({ v: 2, updatedAt: 7, ref: { source: 'team_resource',
      teamId: 'team', resourceId: 'model-resource', expectedResourceRevision: 3, deliveryMode: 'brokered',
      agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'muse-spark-1.3-contributor' } });
  expect(prepared.defaults.context.personalProjectDefaults).toBeNull();
  expect(resolveManagedSessionDefaults({ ...prepared.defaults.context, agentTargetKey: '' }).approvalProfileId)
    .toMatchObject({ value: 'project-profile', source: 'project', teamOrGroupDerived: true });
  expect(reads).toEqual(['/v1/projects/sources/selected', '/v1/teams/get',
    ...(placement === 'unavailable-team' ? ['/v1/home/governance/get'] : [])]);
  if (placement === 'unavailable-team') {
    expect(prepared.defaults.unavailableDefaults).toMatchObject([
      { errorCode: 'team_not_found' }, { errorCode: 'defaults_unavailable', effectAttempted: false },
    ]);
    const invocation = ExternalActionRequesterInvocationV1Schema.parse({ caller: { kind: 'host' }, surface: 'rpc',
      authority: 'account_automation', sessionCreationDefaults: prepared.defaults });
    expect(invocation.sessionCreationDefaults?.unavailableDefaults).toEqual(prepared.defaults.unavailableDefaults);
  }
});


it.each(['pat', 'daemon'] as const)('prepares no-Project creation without requester-private reads (%s)', async kind => {
  const token = `e30.${Buffer.from(JSON.stringify({ sub: 'custodian' })).toString('base64url')}.signature`;
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'root-proof', binding: {
    accountId: 'requester', principalId: 'requester', credentialId: 'pat', grant: API_TOKEN_FULL_GRANT_V1,
    accountEncryptionMode: 'plain', custodianAccountId: 'custodian', serverIdentityId: 'home',
    machineId: 'machine', installationId: 'installed', actionId: 'session.spawn_new', requestId: 'birth',
    target: { kind: 'machine', machineId: 'machine' }, requestEnvelopeDigest: 'a'.repeat(43),
  } });
  vi.spyOn(axios, 'get').mockRejectedValue(new Error('private read forbidden'));
  vi.spyOn(axios, 'post').mockRejectedValue(new Error('private write forbidden'));
  vi.spyOn(axios, 'request').mockRejectedValue(new Error('Home admin read forbidden'));
  const prepare = createPrepareSessionSpawnInput({ credentials: { token, encryption: null }, token, mode: 'plain',
    sessionId: '', ctx: null, rawSession: {}, serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.test',
  }, { serverId: 'home', serverHttpBaseUrl: 'https://home.test' }, {
    spawnConnectedServicesList: async () => { throw new Error('no auth intent'); },
  });
  const prepared = await prepare({ executionTarget: { serverId: 'home', machineId: 'machine' },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    directory: { kind: 'path', path: '/repo' }, primaryTeamId: 'unavailable-team' }, { surface: 'rpc', authority: 'account_automation',
    ...(kind === 'pat' ? { externalActionExecutionAuthorization: authorization, externalActionTarget: authorization.binding.target } : {}) });
  expect(prepared.input.executionTarget).toEqual({ serverId: 'home', machineId: 'machine' });
  expect(prepared.defaults.context.homeDefaults).toBeNull();
  expect(prepared.defaults.context.primaryTeamId).toBe('unavailable-team');
  expect(prepared.defaults.context.teamDefaults).toBeNull();
  expect(axios.request).not.toHaveBeenCalled();
  expect(axios.get).not.toHaveBeenCalled();
  expect(axios.post).not.toHaveBeenCalled();
});

it('inherits signed Account Home defaults without a Project selection or requester box', async () => {
  const keys = installationKeyPairFixture();
  const token = 'machine-custodian-token';
  const target = { kind: 'machine', machineId: 'machine' } as const;
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'root-proof', binding: {
    accountId: 'requester', authentication: { kind: 'account', tokenEpoch: 0 },
    accountEncryptionMode: 'e2ee', custodianAccountId: 'custodian', serverIdentityId: 'home',
    machineId: target.machineId, installationId: 'installed', actionId: 'session.spawn_new', requestId: 'birth',
    target, requestEnvelopeDigest: 'a'.repeat(43),
  } });
  vi.spyOn(axios, 'request').mockImplementation(async config => {
    const path = new URL(String(config.url)).pathname;
    expect(path).toBe('/v1/home/governance/get');
    expect(config.data).toEqual({ projection: 'session_defaults' });
    expect(Object.keys(config.headers ?? {}).map(name => name.toLowerCase())).not.toContain('authorization');
    expect(verifyExternalActionMachineRequestV1({ authorizationToken: authorization.token, effectActionId: 'home.governance.get',
      target, installationId: 'installed', requestId: 'birth', method: String(config.method).toUpperCase(),
      path, body: config.data, publicKey: keys.publicKey,
      signature: String(config.headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]) })).toBe(true);
    return { status: 200, data: { homeDefaults: { approvalProfileId: 'home-profile', subagentsCrewId: 'home-list', settings: { usageLimitRecoveryPreference: 'ask' } } } };
  });
  const prepare = createPrepareSessionSpawnInput({ credentials: { token, encryption: null }, token, mode: 'plain',
    sessionId: '', ctx: null, rawSession: {}, serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: 'https://home.test',
    externalActionMachineInstallationId: 'installed', externalActionMachineRequestPrivateKey: keys.secretKey,
  }, { serverId: 'home', serverHttpBaseUrl: 'https://home.test' }, {
    spawnConnectedServicesList: async () => { throw new Error('no connected-services intent'); },
  });
  let defaultSubagentsList: Promise<unknown> | undefined;
  const prepared = await prepare({ executionTarget: { serverId: 'home', machineId: target.machineId },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    directory: { kind: 'path', path: '/repo' } }, { surface: 'rpc', authority: 'account_automation',
    externalActionExecutionAuthorization: authorization, externalActionTarget: target }, undefined, undefined,
    readList => { defaultSubagentsList = readList(); });
  expect(prepared.defaults.unavailableDefaults ?? []).toEqual([]);
  expect(resolveManagedSessionDefaults({ ...prepared.defaults.context, agentTargetKey: '' }).approvalProfileId)
    .toMatchObject({ value: 'home-profile', source: 'home' });
  expect(prepared.defaults.startSettingsApplied?.usageLimitRecoveryPreference).toMatchObject({ value: 'ask', source: 'home' });
  expect(await defaultSubagentsList).toEqual({ crewId: 'home-list', source: { kind: 'home' } });
});

it('carries the native Session issuer’s inherited Project permission into signed spawn defaults', async () => {
  const channel = await createRequesterCurrentnessSocketHarness();
  try {
    const serverHttpBaseUrl = 'https://session-defaults.test';
    const requesterToken = 'session-requester-token';
    const daemonToken = 'daemon-custodian-token';
    const target = { kind: 'machine', machineId: 'machine' } as const;
    const projectRef = { serverId: 'home', projectKey: 'selected-project' };
    const origin = { v: 1, caller: { kind: 'session', sessionId: 'parent', starterDepth: 0, turnDepth: 0 },
      sourceTurnId: 'turn', callerPermissionMode: null, requestId: 'spawn' };
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-authorization', binding: {
      accountId: 'requester', custodianAccountId: 'custodian', accountEncryptionMode: 'plain',
      authentication: { kind: 'terminal', tokenEpoch: 1 }, serverIdentityId: 'home',
      machineId: target.machineId, installationId: 'installed', target, actionId: 'session.spawn_new',
      requestId: origin.requestId, requestEnvelopeDigest: 'a'.repeat(43), sessionActionOrigin: origin,
      sessionActionSource: { machineId: target.machineId, installationId: 'installed' },
      projectSessionDefaultsAdmission: { projectRef },
    } });
    const keys = installationKeyPairFixture();
    const key = { kind: 'project-session-defaults', ...projectRef };
    const checkoutKey = { kind: 'workspace-ref', serverId: 'home', id: 'checkout' };
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      expect(config?.headers?.Authorization).toBe(`Bearer ${requesterToken}`);
      return { status: 200, data: String(url).endsWith('/currentness')
        ? { mode: 'plain', version: 0, settingsVersion: 0, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }
        : { mode: 'plain', updatedAt: 1 } };
    });
    const readRow = vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
      expect(config?.headers?.Authorization).toBe(`Bearer ${requesterToken}`);
      if (String(url).endsWith('/list')) return projectAccountRowsReadHttpResponse([
        { key: checkoutKey, revision: 1, content: { t: 'plain', v: { key: checkoutKey, value: { id: 'checkout', serverId: 'home',
          machineId: 'machine', rootPath: '/home/ana/code/storefront', projectKey: 'selected-project', createdAtMs: 1 } } } },
      ], String(url), body);
      expect(url).toBe(`${serverHttpBaseUrl}/v1/account/project-rows/read`);
      expect(body).toEqual({ key });
      return { status: 200, data: { status: 'present', row: { key, revision: 0,
        content: { t: 'plain', v: { key, value: { approvalProfileId: 'personal-profile', subagentsCrewId: 'personal-list',
          permissionModeByAgentTargetKey: { 'agent:happier.agent.codex/codex': 'read-only' } } } } } } };
    });
    vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: { homeDefaults: { approvalProfileId: 'home-profile' } } });
    const authorization = await projectRequesterAccountActionAuthorization({ authorization: root, serverIdentityId: 'home',
      bootstrap: { credentials: { token: requesterToken, encryption: null }, serverHttpBaseUrl,
        attribution: { serverId: 'home', accountId: 'requester', machineId: 'machine', installationId: 'installed' },
        getBoundSessionId: () => 'parent', isCurrent: async () => true },
    });
    if (!authorization) throw new Error('Expected admitted Session requester transport');
    const prepare = createPrepareSessionSpawnInput({ credentials: { token: daemonToken, encryption: null },
      token: daemonToken, mode: 'plain', sessionId: 'parent', ctx: null, serverId: 'home',
      serverIdentityId: 'home', serverHttpBaseUrl,
      externalActionMachineInstallationId: 'installed', externalActionMachineRequestPrivateKey: keys.secretKey,
    }, { serverId: 'home', serverHttpBaseUrl }, {
      spawnConnectedServicesList: async () => { throw new Error('no connected-services intent'); },
    });
    let defaultSubagentsList: Promise<unknown> | undefined;
    const prepared = await prepare({ executionTarget: { serverId: 'home', machineId: target.machineId },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      directory: { kind: 'path', path: '/repo' }, projectContext: { projectRef } },
    { surface: 'mcp', authority: 'account_automation', externalActionExecutionAuthorization: authorization, externalActionTarget: target },
    undefined, undefined, readList => { defaultSubagentsList = readList(); });
    expect(resolveManagedSessionDefaults({ ...prepared.defaults.context, agentTargetKey: '' }).approvalProfileId)
      .toMatchObject({ value: 'personal-profile', source: 'personal-project' });
    expect(ExternalActionRequesterInvocationV1Schema.shape.sessionCreationDefaults.parse(prepared.defaults))
      .toMatchObject({ defaultPermissionMode: 'read-only' });
    // The list names the Project it came from, by the name the Project lists show, never by its internal key.
    expect(await defaultSubagentsList).toEqual({ crewId: 'personal-list', source: { kind: 'project_personal', name: 'storefront' } });
    expect(readRow.mock.calls.map(([url]) => String(url).split('/').at(-1))).toEqual(['read', 'list']);
  } finally {
    await channel.close();
  }
});

describe('W42-F Session Creation Critical-Path Hill-Climb Cost Contracts', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    reloadConfiguration();
    resetActiveAccountSettingsSnapshotForTests();
  });

  it('overlaps resolveAvailableAccountSettings with readProjectPlacement in commitDaemonLaunchSession (peakOverlap = 2)', async () => {
    await runWithServerHttpBaseUrl('https://commit-overlap-w42f.test', async () => {
      const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'u-commit' })).toString('base64url')}.signature`, encryption: null };
      let inFlight = 0;
      let peakOverlap = 0;
      let releaseGate!: () => void;
      const gate = new Promise<void>((r) => { releaseGate = r; });

      vi.spyOn(axios, 'get').mockImplementation(async (url) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v2/account/settings') {
          inFlight += 1;
          peakOverlap = Math.max(peakOverlap, inFlight);
          if (inFlight >= 2) releaseGate();
          await Promise.race([gate, new Promise((r) => setTimeout(r, 40))]);
          inFlight -= 1;
          return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } } as never;
        }
        if (path === '/v1/account/encryption/currentness') {
          return { status: 200, data: { mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } } as never;
        }
        return { status: 200, data: {} } as never;
      });

      const readProjectPlacement = async () => {
        inFlight += 1;
        peakOverlap = Math.max(peakOverlap, inFlight);
        if (inFlight >= 2) releaseGate();
        await Promise.race([gate, new Promise((r) => setTimeout(r, 40))]);
        inFlight -= 1;
        return { projectKey: 'proj-1', workspaceId: 'ws-1' };
      };

      const rawSession = {
        id: 'sess-w42f',
        seq: 0,
        encryptionMode: 'plain' as const,
        metadata: JSON.stringify({ path: '/repo', host: 'localhost' }),
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 0,
        dataEncryptionKey: null,
      };
      const committed = await commitDaemonLaunchSession({
        api: {
          getOrCreateSession: async () => ({
            id: 'sess-w42f',
            metadata: { path: '/repo', host: 'localhost' },
            sessionCreationOutcome: { disposition: 'created', sessionId: 'sess-w42f' },
            launchWitness: {
              rawSession,
              accountEncryptionMode: 'plain',
              openedBirth: false,
            },
          }) as never,
        },
        credentials,
        directory: '/repo',
        options: { directory: '/repo' } as never,
        readProjectPlacement,
      });
      expect(committed.ok).toBe(true);
      expect(peakOverlap).toBe(2);
    });
  });

  it('overlaps loadManagedSessionDefaultsContextV1 with bootstrapAccountSettingsContext in prepareSessionSpawnInput (peakOverlap = 2)', async () => {
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'u-prep' })).toString('base64url')}.signature`, encryption: null, credentialProvenance: 'stored_session' as const };
    let inFlight = 0;
    let peakOverlap = 0;
    let releaseGate!: () => void;
    const gate = new Promise<void>((r) => { releaseGate = r; });

    vi.spyOn(axios, 'request').mockImplementation(async () => {
      inFlight += 1;
      peakOverlap = Math.max(peakOverlap, inFlight);
      if (inFlight >= 2) releaseGate();
      await Promise.race([gate, new Promise((r) => setTimeout(r, 40))]);
      inFlight -= 1;
      return { status: 200, data: { homeDefaults: null } } as never;
    });
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v2/account/settings') {
        inFlight += 1;
        peakOverlap = Math.max(peakOverlap, inFlight);
        if (inFlight >= 2) releaseGate();
        await Promise.race([gate, new Promise((r) => setTimeout(r, 40))]);
        inFlight -= 1;
        return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } } as never;
      }
      if (path === '/v1/account/encryption/currentness') {
        return { status: 200, data: { mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } } as never;
      }
      return { status: 200, data: { snapshots: [] } } as never;
    });

    const prepare = createPrepareSessionSpawnInput(
      {
        credentials,
        token: credentials.token,
        mode: 'plain',
        sessionId: '',
        ctx: null,
        serverId: 'home',
        serverIdentityId: 'home',
        serverHttpBaseUrl: 'https://prep-overlap-w42f.test',
      },
      { serverId: 'home', serverHttpBaseUrl: 'https://prep-overlap-w42f.test' },
      { spawnConnectedServicesList: async () => { throw new Error('unexpected'); } },
    );
    const result = await prepare(
      {
        executionTarget: { serverId: 'home', machineId: 'm1' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        directory: { kind: 'path', path: '/repo' },
      },
      { surface: 'cli', authority: 'present_user' },
    );
    expect(result.input.executionTarget).toEqual({ serverId: 'home', machineId: 'm1' });
    expect(peakOverlap).toBe(2);
  });

  it('overlaps readPurposeCatalog with loadManagedSessionDefaultsContextV1 in resolveSessionSpawnManagedDefaults (peakOverlap = 2)', async () => {
    let inFlight = 0;
    let peakOverlap = 0;
    let releaseGate!: () => void;
    const gate = new Promise<void>((r) => { releaseGate = r; });

    const resolved = await resolveSessionSpawnManagedDefaults(
      {
        executionTarget: { serverId: 'home', machineId: 'm1' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      },
      {
        agentId: 'codex',
        accountSettings: {},
        organizationPolicy: { status: 'absent' },
        readPurposeCatalog: async () => {
          inFlight += 1;
          peakOverlap = Math.max(peakOverlap, inFlight);
          if (inFlight >= 2) releaseGate();
          await Promise.race([gate, new Promise((r) => setTimeout(r, 40))]);
          inFlight -= 1;
          return { status: 'ready', revision: 1, record: { key: 'purposes', value: { v: 1, bindings: [] } } } as never;
        },
        readHome: async () => {
          inFlight += 1;
          peakOverlap = Math.max(peakOverlap, inFlight);
          if (inFlight >= 2) releaseGate();
          await Promise.race([gate, new Promise((r) => setTimeout(r, 40))]);
          inFlight -= 1;
          return { homeDefaults: null };
        },
        readSource: async () => ({ ok: false, error: 'not_found' }),
      },
    );
    expect(resolved.connectedServices.v).toBe(2);
    expect(peakOverlap).toBe(2);
  });

  it('overlaps account prompt-library demand with project prompt-stack resolution in prepareSessionPromptStackInputs (peakOverlap = 2)', async () => {
    await runWithServerHttpBaseUrl('https://prompt-overlap-w42f.test', async () => {
      const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'u-prompt' })).toString('base64url')}.signature`, encryption: null };
      const scopeKey = resolveAccountSettingsScopeKey(credentials);
      setActiveAccountSettingsSnapshot({
        scopeKey,
        source: 'network',
        settings: accountSettingsParse({}),
        rawSettings: {},
        settingsVersion: 1,
        loadedAtMs: 1,
        settingsSecretsReadKeys: [],
      });
      const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();

      let inFlight = 0;
      let peakOverlap = 0;
      let releaseGate!: () => void;
      const gate = new Promise<void>((r) => { releaseGate = r; });

      vi.spyOn(axios, 'get').mockImplementation(async (url) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/account/encryption/currentness') {
          return { status: 200, data: { mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } } as never;
        }
        if (path === '/v1/account/entity-rows/prompt-library') {
          inFlight += 1;
          peakOverlap = Math.max(peakOverlap, inFlight);
          if (inFlight >= 2) releaseGate();
          await Promise.race([gate, new Promise((r) => setTimeout(r, 40))]);
          inFlight -= 1;
          return {
            status: 200,
            data: {
              status: 'listed',
              rows: PromptLibraryCatalogKeyV1Schema.options.map((key) => ({
                key,
                revision: 1,
                content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) },
              })),
            },
          } as never;
        }
        return { status: 200, data: {} } as never;
      });

      const projectPreparation = {
        resolve: async () => {
          inFlight += 1;
          peakOverlap = Math.max(peakOverlap, inFlight);
          if (inFlight >= 2) releaseGate();
          await Promise.race([gate, new Promise((r) => setTimeout(r, 40))]);
          inFlight -= 1;
          return { entries: [], projectKey: null, skillMigration: { status: 'ready' as const } };
        },
        assertCurrent: async () => undefined,
      };

      const prepared = await prepareSessionPromptStackInputs({
        credentials,
        metadata: {},
        machineId: 'm1',
        directory: '/repo',
        accountContext: { scopeKey, lifetimeToken, settings: null },
        projectPreparation,
      });
      expect(prepared.projectEntries).toEqual([]);
      expect(peakOverlap).toBe(2);
    });
  });

  it('batches 10 attached memory doc header reads into 1 single batch HTTP request in prepareSessionMemoryInheritance', async () => {
    vi.stubEnv('HAPPIER_SERVER_URL', 'https://mem-inherit-w42f.test');
    vi.stubEnv('HAPPIER_WEBAPP_URL', 'https://mem-inherit-w42f.test');
    reloadConfiguration();
    const serverId = configuration.activeServerId;
    await runWithServerHttpBaseUrl('https://mem-inherit-w42f.test', async () => {
      const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'u-mem' })).toString('base64url')}.signature`, encryption: null };
      let artifactHeaderHttpCalls = 0;

      vi.spyOn(axios, 'get').mockImplementation(async (url) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/account/encryption' || path === '/v1/account/encryption/mode') {
          return { status: 200, data: { mode: 'plain', updatedAt: 1 } } as never;
        }
        if (path === '/v1/account/encryption/currentness') {
          return { status: 200, data: { mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } } as never;
        }
        return { status: 200, data: {} } as never;
      });
      vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/artifacts/read') {
          artifactHeaderHttpCalls += 1;
          const ids = ((body as { artifactIds?: string[] })?.artifactIds ?? []);
          return {
            status: 200,
            data: {
              projection: 'headers',
              items: ids.map((id) => ({
                artifactId: id,
                ok: true,
                artifact: {
                  id,
                  ownerAccountId: 'u-mem',
                  access: 'owner',
                  encryptionMode: 'plain',
                  header: encodePlainArtifactStoredContent({ v: 1, kind: 'memory_doc.v1', title: id }),
                  headerVersion: 1,
                  bodyVersion: 1,
                  publicAudience: 'none',
                  dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                  seq: 1,
                  createdAt: 1,
                  updatedAt: 1,
                },
              })),
            },
          } as never;
        }
        return { status: 200, data: {} } as never;
      });

      const entries = Array.from({ length: 10 }, (_, idx) => ({
        id: `mem-${idx}`,
        ref: { kind: 'doc', artifactId: `art-${idx}` },
        placement: 'system_append',
        enabled: true,
      }));
      const inherited = await prepareSessionMemoryInheritance({
        credentials,
        serverId,
        metadata: { work: { v: 1, promptStack: entries } },
      });
      expect(inherited.promptStack.map((e) => e.id)).toEqual(entries.map((e) => e.id));
      expect(artifactHeaderHttpCalls).toBe(1);
    });
  });
});
