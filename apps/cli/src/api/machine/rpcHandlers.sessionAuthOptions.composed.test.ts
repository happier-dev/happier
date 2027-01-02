import axios from 'axios';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionConnectedServiceAuthSwitchOptionsResultSchema } from '@happier-dev/protocol/connect/sessionConnectedServiceAuthSwitch';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceDiscoveryPageV1Schema,
  TeamCredentialResourceEntitledPageV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { MultiProviderPoolPinV1Schema } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import { QualifiedConnectedAccountGroupRefSchema, QualifiedConnectedAccountGroupV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { applyModelIntentSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';

import type { RpcHandler } from '@/api/rpc/types';
import { createSessionConnectedServiceAuthOptionsReader } from '@/daemon/connectedServices/sessionAuthSwitch/readSessionConnectedServiceAuthOptions';
import { createRequesterSessionAccountContextCustody } from '@/daemon/sessionEncryption/requesterSessionAccountContextCustody';
import { admitRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { createRequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/createRequesterSessionRuntimeContext';
import { createRequesterSessionControlRuntimeFixture } from '@/daemon/testkit/requesterSessionControlRuntimeFixture';
import { createProviderAccountUsageStore } from '@/daemon/connectedServices/accountUsage/store';
import { ConnectedServiceRuntimeRegistry } from '@/daemon/connectedServices/runtimeRegistry/registry';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { mintSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '@/daemon/types';
import { teamSummaryFixture } from '../../../../ui/sources/dev/testkit/fixtures/teamFixtures';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { registerMachineRpcHandlers } from './rpcHandlers';

const accountId = 'owner';
const machineId = 'machine-1';
const serverId = 'home-1';
const serverHttpBaseUrl = 'https://muse-route-options.test';
const service = { pluginId: 'happier.agent.muse', localId: 'muse-account' };
const serviceId = buildQualifiedPluginContributionKey(service);
const teamSelection = {
  source: 'team_resource', resourceId: 'team-route', deliveryMode: 'direct',
  disclosedMember: { service, accountId: 'team-member' },
} as const;
const team = teamSummaryFixture();

afterEach(() => { vi.restoreAllMocks(); resetActiveAccountSettingsSnapshotForTests(); });

it.each([
  { sessionId: 'auth-failed-stopped', active: false, teamScoped: false },
  { sessionId: 'healthy-running', active: true, teamScoped: false },
  { sessionId: 'team-stopped', active: false, teamScoped: true },
  { sessionId: 'pinned-stopped', active: false, teamScoped: true, pinned: true },
])('returns admitted routes for $sessionId through the Machine and Account owners', async ({ sessionId, active, teamScoped, pinned }) => {
  const credentials = { token: 'test-token', encryption: null } as const;
  const profileSelection = { source: 'connected', selection: 'profile', profileId: active ? 'subscription' : 'invalid-key' } as const;
  const connectedServices = { v: 2, bindingsByServiceId: { [serviceId]: teamScoped ? teamSelection : profileSelection } } as const;
  const pin = MultiProviderPoolPinV1Schema.parse({ v: 1, activeLegIndex: 0, pool: {
    id: 'muse-pool', label: 'Pinned plan', models: [], legs: ['current', 'unmapped'].map(groupId => ({ group: { service, groupId } })),
  } });
  const metadata = { machineId, path: '/test/workspace', host: 'test', flavor: 'muse', connectedServices,
    ...(pinned ? { multiProviderPoolPinV1: pin } : {}) };
  const signal = new AbortController().signal;
  setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 1,
    loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
  const teamRoutes = TeamCredentialResourceDiscoveryPageV1Schema.parse({ resources: teamScoped ? [{
    id: teamSelection.resourceId, teamId: team.id, resourceRevision: 7, displayName: null,
    readiness: { kind: 'available' }, recoveryAction: null, mayBroker: false, mayReceiveDirect: true,
    directMaterialState: 'never_delivered', sessionUsePolicy: 'team_visibility_required',
    connectedServiceSelections: [teamSelection], providerModels: [],
    sourcePresentation: { kind: 'connected_service', service },
  }] : [], nextCursor: null, failures: [] });
  // Home HTTP is the only external boundary. No live runner, provider or control server is installed.
  vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    const path = new URL(String(url)).pathname;
    // Coalesced Session and encryption reads own their transport cancellation.
    if (path === `/v2/sessions/${sessionId}`) expect(config?.signal).toBeInstanceOf(AbortSignal);
    else if (path !== '/v1/account/encryption/currentness') expect(config?.signal).toBe(signal);
    if (path === '/v1/account/profile') return { status: 200, data: { id: accountId,
      connectedAccountsV4: [
        { ref: { service, accountId: 'subscription' }, status: 'connected', kind: 'oauth', displayName: 'Subscription', authenticationModeId: 'device',
          configurationReady: true, configurationRevision: null, revisionSemantics: 'legacy_unfenced', credentialRevision: null },
        ...(active ? [{ ref: { service, accountId: 'private-work' }, status: 'connected', kind: 'oauth',
          displayName: 'switch@example.test', providerIdentity: { email: 'switch@example.test' }, authenticationModeId: 'device',
          configurationReady: true, configurationRevision: null, revisionSemantics: 'legacy_unfenced', credentialRevision: null }] : []),
        { ref: { service, accountId: 'invalid-key' }, status: 'needs_reauth', kind: 'token', displayName: 'Invalid key', authenticationModeId: 'api-key',
          configurationReady: true, configurationRevision: null, revisionSemantics: 'legacy_unfenced', credentialRevision: null },
      ],
    } };
    if (path.endsWith('/connected-metadata/presentation')) return { status: 200, data: { status: 'present', revision: 1,
      content: { t: 'plain', v: { v: 1, entries: [
        { v: 1, subject: { kind: 'account', account: { service, accountId: 'subscription' } }, label: 'My subscription' },
      ] } } } };
    if (path.endsWith('/connected-metadata/acknowledgements')) return { status: 200, data: { status: 'present', revision: 1,
      content: { t: 'plain', v: { v: 1, entries: [] } } } };
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    } };
    if (!active && path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session: {
      id: sessionId, active, seq: 0, activeAt: 1, createdAt: 1, updatedAt: 1, dataEncryptionKey: null,
      metadata: JSON.stringify(metadata), metadataVersion: 1, agentState: null, agentStateVersion: 0, encryptionMode: 'plain',
      ...(teamScoped ? { primaryTeamId: team.id } : {}),
    } } };
    throw new Error(`Unexpected Home GET ${path}`);
  });
  vi.spyOn(axios, 'request').mockImplementation(async (config) => {
    expect(config.signal).toBe(signal);
    const path = new URL(String(config.url)).pathname;
    if (path === '/v1/teams/list') return { status: 200, data: { items: teamScoped ? [team] : [], nextCursor: null } };
    if (path === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1) {
      expect(config.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
      expect(config.data).toMatchObject({ teamIds: teamScoped ? [team.id] : [],
        includeAccountShares: true, executionMachineId: machineId });
      return { status: 200, data: teamRoutes };
    }
    throw new Error(`Unexpected Home POST ${path}`);
  });
  const trackedSessions = new Map<TrackedSession['trackingKey'], TrackedSession>();
  if (active) {
    const trackingKey = mintSessionTrackingKey();
    trackedSessions.set(trackingKey, {
      trackingKey, pid: 1, startedBy: 'daemon', happySessionId: sessionId,
      happySessionMetadataFromLocalWebhook: metadata,
    });
  }
  const { withSessionAccountContext } = createRequesterSessionAccountContextCustody({
    trackedSessions, externalActionAccountId: accountId, machineId, serverId, isRetired: () => false,
  });
  const handlers = new Map<string, RpcHandler>();
  const registration = registerMachineRpcHandlers({
    rpcHandlerManager: { registerHandler: (method, handler) => handlers.set(method, handler as RpcHandler) },
    handlers: { spawnSession: async () => { throw new Error('The options read started a runner'); },
      stopSession: async () => { throw new Error('The options read stopped a runner'); }, requestShutdown() {} },
    deps: { currentMachineId: machineId, readSessionConnectedServiceAuthOptions: createSessionConnectedServiceAuthOptionsReader({
      credentials, serverId, requesterCustodyServerId: serverId, serverHttpBaseUrl, machineId,
      findTrackedSession: id => [...trackedSessions.values()].find(item => item.happySessionId === id),
      withSessionAccountContext, isRetired: () => false,
    }) },
  });
  try {
    const handler = handlers.get(RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_OPTIONS);
    if (!handler) throw new Error('Expected the Machine options handler');
    const request = { sessionId, ...(pinned ? { includeManualPinnedLegs: true } : {}) };
    const context = {
      signal, authorization: { kind: 'session.read', sessionId },
      machineAdmission: { actorAccountId: accountId, custodianAccountId: accountId, machineId,
        installationId: 'test-installation', role: 'manage', encryptionMode: 'plain' },
    } as const;
    const result = SessionConnectedServiceAuthSwitchOptionsResultSchema.parse(await handler(request, context));
    if (!result.ok) throw new Error(result.errorCode);
    expect(result.options.map(option => option.label)).toEqual(teamScoped ? ['My subscription', 'Team credential']
      : active ? ['My subscription', expect.stringContaining('switch@example.test')] : ['My subscription']);
    expect(result.options[0]?.routing.bindings.bindingsByServiceId[serviceId])
      .toEqual({ source: 'connected', selection: 'profile', profileId: 'subscription' });
    if (teamScoped) expect(result.options[1]?.routing).toMatchObject({
      bindings: { bindingsByServiceId: { [serviceId]: teamSelection } },
      teamCredentialBindings: [{ resourceId: teamSelection.resourceId, expectedResourceRevision: 7, deliveryMode: 'direct' }],
      teamVisibilityGrantConsent: { teamId: team.id },
    });
    if (active) {
      const conversation = SessionConnectedServiceAuthSwitchOptionsResultSchema.parse(
        await handler({ ...request, conversationLabels: true }, context),
      );
      expect(conversation).toMatchObject({ ok: true, options: [{ label: 'My subscription' }, {
        routing: { bindings: { bindingsByServiceId: { [serviceId]: {
          source: 'connected', selection: 'profile', profileId: 'private-work',
        } } } },
      }] });
      expect(JSON.stringify(conversation)).not.toContain('@');
      expect(JSON.stringify(result)).toContain('switch@example.test');
    }
    if (pinned) {
      expect(result).toHaveProperty('manualPinnedLegs', { label: pin.pool.label, agentId: 'muse', choices: [] });
      expect(await handler(request, { ...context, authorization: { kind: 'session.read', sessionId: 'another-session' } }))
        .toEqual({ ok: false, errorCode: 'forbidden' });
      expect(await handler(request, { ...context, machineAdmission: { ...context.machineAdmission, actorAccountId: 'another-person' } }))
        .toEqual({ ok: false, errorCode: 'requester_session_not_current' });
    }
  } finally { await registration.dispose(); }
});

it('projects eligible Team legs under one requester defaults read and shared group evidence', async () => {
  const sessionId = 'guest-session';
  const actor = 'team-recipient';
  const jwt = (id: string) => `e30.${Buffer.from(JSON.stringify({ sub: id, tokenEpoch: 1,
    provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
  const credentials = { token: jwt(accountId), encryption: null } as const;
  const requesterToken = jwt(actor);
  const targetService = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
  const targetServiceId = buildQualifiedPluginContributionKey(targetService);
  const targetSelection = { source: 'team_resource', resourceId: 'codex-team', deliveryMode: 'brokered' } as const;
  const source = { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.muse } as const;
  const target = { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex } as const;
  const targetModel = (modelId: string) => ({ agentTarget: target, modelId });
  const group = { service: targetService, groupId: 'shared-target' };
  const usableModel = 'gpt-test';
  const blockedModel = 'gpt-blocked';
  const pin = MultiProviderPoolPinV1Schema.parse({ v: 1, activeLegIndex: 0, pool: {
    id: 'guest-pool', label: 'Guest plan', models: [[{ agentTarget: source, modelId: 'muse-test' }, targetModel(usableModel), null, null, null]],
    legs: [
      { group: { service, groupId: 'current' } },
      { group, fallback: targetModel(blockedModel) },
      { group, fallback: targetModel(blockedModel) },
      { group, fallback: targetModel(usableModel) },
      { group: { service: targetService, groupId: 'unmapped' } },
    ],
  } });
  const metadata = applyModelIntentSessionMetadata({ machineId, path: '/test/workspace', host: 'test',
    flavor: 'muse', multiProviderPoolPinV1: pin }, {
    v: 1, updatedAt: 1, selection: { agentTargetKey: buildBackendTargetKeyV2(source), providerConnectionId: null, modelId: 'muse-test' },
  });
  const groupRow = QualifiedConnectedAccountGroupV4Schema.parse({ v: 1, ref: group, incarnation: 'target-group-row',
    displayName: 'Shared pool', activeConnectedAccountId: null, activeTeamCredentialMemberKey: 'borrowed',
    generation: 1, runtimeStateRevision: 1, state: {}, createdAt: 1, updatedAt: 1,
    policy: { v: 2, strategy: 'priority', autoSwitch: false }, members: [{
      v: 1, memberKey: 'borrowed', teamCredential: { teamId: team.id, resourceId: targetSelection.resourceId },
      state: { modelUnavailableUntilMsByModelId: { [blockedModel]: Date.UTC(2100, 0, 1) } },
      priority: 1, enabled: true, createdAt: 1, updatedAt: 1,
    }],
  });
  const resources = TeamCredentialResourceEntitledPageV1Schema.parse({ resources: [{
    id: targetSelection.resourceId, teamId: team.id, resourceRevision: 7, displayName: null,
    readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
    directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
    connectedServiceSelections: [targetSelection], providerModels: [], sourcePresentation: { kind: 'connected_service', service: targetService },
  }], nextCursor: null });
  const unnamed = (id: string) => ({ ref: { service, accountId: id }, status: 'connected', kind: 'oauth', authenticationModeId: 'device',
    configurationReady: true, configurationRevision: null, revisionSemantics: 'legacy_unfenced', credentialRevision: null });
  let labelsAvailable = true;
  const labelReads: string[] = [];
  const groupReads: string[] = [];
  const sessionReads: string[] = [];
  const purposeReads: string[] = [];
  let teamResourceReads = 0;
  let admitTeam = true;
  let teamWitnesses = 0;
  const requesterAuthorization = `Bearer ${requesterToken}`;
  vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    const address = new URL(String(url));
    const authorization = config?.headers?.Authorization;
    if (address.pathname === '/v1/account/profile') return { status: 200, data: {
      id: authorization === requesterAuthorization ? actor : accountId,
      connectedAccountsV4: [unnamed('acct_first'), unnamed('acct_labelled'), unnamed('acct_third')],
    } };
    if (address.pathname.endsWith('/connected-metadata/presentation')) {
      labelReads.push(String(authorization));
      if (!labelsAvailable) return { status: 503, data: { error: 'unavailable' } };
      // Each person has their own names: the requester's must not be replaced by the installed Account's.
      const [named, label] = authorization === requesterAuthorization ? ['acct_labelled', 'Mine'] : ['acct_first', 'Theirs'];
      return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1,
        entries: [{ v: 1, subject: { kind: 'account', account: { service, accountId: named } }, label }] } } } };
    }
    if (address.pathname.endsWith('/connected-metadata/acknowledgements')) {
      return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, entries: [] } } } };
    }
    if (address.pathname === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ settingsVersion: 1 }) };
    if (address.pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    if (address.pathname === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
    if (address.pathname === '/v2/changes') return { status: 200, data: { changes: [], nextCursor: 0 } };
    if (address.pathname === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`) {
      expect(authorization).toBe(requesterAuthorization);
      purposeReads.push(String(authorization));
      return { status: 200, data: { status: 'present', revision: 1,
        content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } } };
    }
    if (address.pathname === `/v2/sessions/${sessionId}`) {
      sessionReads.push(String(authorization));
      expect(authorization).toBe(requesterAuthorization);
      return { status: 200, data: { session: {
        id: sessionId, active: false, seq: 0, activeAt: 1, createdAt: 1, updatedAt: 1, dataEncryptionKey: null,
        metadata: JSON.stringify(metadata), metadataVersion: 1, agentState: null, agentStateVersion: 0, encryptionMode: 'plain',
      } } };
    }
    if (address.pathname === '/v4/connect/qualified/group') {
      expect(authorization).toBe(requesterAuthorization);
      const readGroup = QualifiedConnectedAccountGroupRefSchema.parse(JSON.parse(address.searchParams.get('group') ?? '{}'));
      groupReads.push(readGroup.groupId);
      expect(readGroup).toEqual(group);
      return { status: 200, data: { group: groupRow } };
    }
    return { status: 404, data: { error: 'unsupported' } };
  });
  vi.spyOn(axios, 'request').mockImplementation(async config => {
    const path = new URL(String(config.url)).pathname;
    if (path === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1) {
      expect(config.headers?.Authorization).toBe(requesterAuthorization);
      expect(config.data).toMatchObject({ teamIds: [team.id], executionMachineId: machineId });
      teamResourceReads++;
      return { status: 200, data: TeamCredentialResourceDiscoveryPageV1Schema.parse({ ...resources, failures: [] }) };
    }
    if (path === '/v1/teams/list' || path === '/v1/teams/credential-resources/entitled/list') {
      expect(config.headers?.Authorization).toBe(requesterAuthorization);
      if (path.endsWith('entitled/list')) teamResourceReads++;
      return { status: 200, data: path.endsWith('entitled/list') ? resources : { items: [team], nextCursor: null } };
    }
    return { status: 404, data: { error: 'unsupported' } };
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
    expect(new URL(String(url)).pathname).toBe(`/v2/sessions/${sessionId}/agent-transition/team-bindings/validate`);
    expect(config?.headers?.Authorization).toBe(requesterAuthorization);
    expect(body).toMatchObject({ bindings: [{ resourceId: targetSelection.resourceId, expectedResourceRevision: 7, deliveryMode: 'brokered' }] });
    teamWitnesses++;
    return admitTeam ? { status: 200, data: { ok: true } }
      : { status: 409, data: { code: 'session_team_credential_binding_rejected', reason: 'resource_unavailable' } };
  });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ features: {}, capabilities: {} }), {
    status: 200, headers: { 'content-type': 'application/json' },
  }));
  resetServerFeaturesClientForTests();
  const channel = await createRequesterCurrentnessSocketHarness();
  const directory = await mkdtemp(join(tmpdir(), 'pinned-session-options-'));
  const registry = new ConnectedServiceRuntimeRegistry();
  const trackedSessions = new Map<TrackedSession['trackingKey'], TrackedSession>();
  const machineAdmission = { actorAccountId: actor, custodianAccountId: accountId, machineId,
    installationId: 'test-installation', role: 'use', encryptionMode: 'plain' } as const;
  const context = { signal: new AbortController().signal, authorization: { kind: 'session.read', sessionId },
    machineAdmission, verifyMachineAdmissionCurrent: async () => true } as const;
  let requester: Awaited<ReturnType<typeof createRequesterSessionRuntimeContext>> = null;
  let host: Awaited<ReturnType<typeof createRequesterSessionControlRuntimeFixture>> | undefined;
  let plugin: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
  let admitted: Awaited<ReturnType<typeof admitRequesterSessionBootstrap>> = null;
  try {
    plugin = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, runtimeOptions: { pluginIds: ['happier.agent.codex', 'happier.agent.muse'] } });
    host = await createRequesterSessionControlRuntimeFixture({ happyHomeDir: directory, activeServerDir: directory, serverId,
      serverHttpBaseUrl, machineId, custodianAccountId: accountId, credentials, connectedServicesMaterializationBaseDir: join(directory, 'materialized'),
      registry, trackedSessions, getRequester: () => requester, resolveQualifiedConnectedAccountV4Support: () => 'advertised' });
    admitted = await admitRequesterSessionBootstrap({ bootstrap: { v: 1, disposition: 'ordinary_requester', credentials: { token: requesterToken } },
      boundary: { serverId, serverHttpBaseUrl, happyHomeDir: directory }, context, existingSessionId: sessionId });
    if (!admitted) throw new Error('Requester admission failed');
    await channel.settleTransport();
    requester = await createRequesterSessionRuntimeContext({ bootstrap: admitted.admitted, providerAccountUsageStore: createProviderAccountUsageStore(),
      activeServerDir: directory, connectedServicesMaterializationBaseDir: join(directory, 'materialized'),
      resolveQualifiedConnectedAccountV4Support: () => 'advertised',
      coordinatorInput: { machineId, machineIdProvider: () => machineId, runtimeId: 'runtime', happyHomeDir: directory,
        logger: { debug() {}, info() {}, warn() {} }, processEnv: {
          HAPPIER_CONNECTED_SERVICES_REFRESH_ENABLED: '0', HAPPIER_CONNECTED_SERVICES_QUOTAS_ENABLED: '0',
        }, trackedSessionsByKey: trackedSessions, connectedServiceRuntimeRegistry: registry,
        connectedServiceAuthGroupPreTurnSwitchCoordinator: host.runtime.connectedServiceAuthGroupPreTurnSwitchCoordinator },
    });
    if (!requester) throw new Error('Requester runtime failed');
    const read = host.runtime.readSessionConnectedServiceAuthOptions;
    setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 1,
      loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
    const readNames = async (from: typeof context | undefined) => {
      labelReads.length = 0;
      const answer = await read(sessionId, from);
      if (!answer.ok) throw new Error(answer.errorCode);
      return answer.options.map(option => option.label).filter(label => label !== 'Native sign-in');
    };
    expect(await readNames(context)).toEqual(['Muse account', 'Mine', 'Muse account 2']);
    expect(labelReads).toEqual([requesterAuthorization]);
    labelsAvailable = false;
    expect(await readNames(context)).toEqual(['Muse account', 'Muse account', 'Muse account']);
    labelsAvailable = true;
    sessionReads.length = 0;
    const startupPurposeReads = purposeReads.length;
    const startupTeamResourceReads = teamResourceReads;
    const result = await read(sessionId, context, true);
    if (!result.ok) throw new Error(`The requester option read failed with ${result.errorCode} after ${sessionReads.length} Session reads`);
    expect(result).toMatchObject({ ok: true, manualPinnedLegs: {
      agentId: 'muse', label: 'Guest plan', choices: [
        { legIndex: 1, serviceId: targetServiceId }, { legIndex: 3, serviceId: targetServiceId },
      ],
    } });
    expect(sessionReads).toEqual([requesterAuthorization]);
    expect(groupReads).toEqual([group.groupId]);
    expect({ purposeReads: purposeReads.length - startupPurposeReads, teamResourceReads: teamResourceReads - startupTeamResourceReads, teamWitnesses })
      .toEqual({ purposeReads: 1, teamResourceReads: 2, teamWitnesses: 1 });
    const other = { ...context, machineAdmission: { ...machineAdmission, actorAccountId: 'other-person' } };
    await expect(read(sessionId, other, true)).resolves.toEqual({ ok: false, errorCode: 'requester_session_not_current' });
    expect(sessionReads).toHaveLength(1);
    expect(groupReads).toHaveLength(1);
    expect(purposeReads).toHaveLength(startupPurposeReads + 1);
    expect(teamResourceReads).toBe(startupTeamResourceReads + 2);
    expect(teamWitnesses).toBe(1);
    admitTeam = false;
    await expect(read(sessionId, context, true)).resolves.toMatchObject({ ok: true, manualPinnedLegs: { choices: [] } });
    expect(groupReads).toEqual([group.groupId, group.groupId]);
    expect(purposeReads).toHaveLength(startupPurposeReads + 2);
    expect(teamResourceReads).toBe(startupTeamResourceReads + 4);
    expect(teamWitnesses).toBe(2);
  } finally {
    await requester?.dispose();
    if (!requester) await admitted?.cleanupOnFailure();
    await host?.dispose();
    await plugin?.dispose();
    await channel.close();
    resetServerFeaturesClientForTests();
    await rm(directory, { recursive: true, force: true });
  }
}, 120_000);
