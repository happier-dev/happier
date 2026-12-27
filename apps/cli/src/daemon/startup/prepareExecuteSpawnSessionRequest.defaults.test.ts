import axios from 'axios';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { readBuiltInSessionPreset } from '@happier-dev/protocol/profiles/visibilityV1';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { ConnectedAccountCatalogRowReadResponseV1Schema, CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { SpawnDaemonSessionRequestSchema } from '@/rpc/handlers/spawnSessionOptionsContract';
import { configuration } from '@/configuration';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn } from '@/daemon/connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import * as persistence from '@/persistence';
import { validateEnvVarRecordStrict } from '@/terminal/runtime/envVarSanitization';
import { createInvocationSavedSecretOperationContextV1, type SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { ApiClient } from '@/api/api';
import { classifyPendingActivationSpawnResult } from '../sessions/activatePendingInactiveSession';
import { prepareExecuteSpawnSessionRequest } from './prepareExecuteSpawnSessionRequest';
import { executeSpawnSessionRequest } from './executeSpawnSessionRequest';
import { ConnectedServiceRuntimeRegistry } from '../connectedServices/runtimeRegistry/registry';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionCreationCorrespondenceV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { logger } from '@/ui/logger';
import { findCatalogEntry } from '@/agent/catalog/registry';
import { resolveExecutionRunConnectedServicesSelection } from '@/agent/runtime/bridges/executionRun/runtime/connectedServicesEnv';
import { AUTHORING_MEMORY_ROUTE_V1 } from '@happier-dev/protocol/account/authoringMemory';
import { PROFILE_ROWS_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { TeamCredentialResourceEntitledPageV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { AccountEncryptionModeResponseSchema } from '@happier-dev/protocol/account/encryptionMode';

const credentials = { token: 'default-binding-owner', encryption: null } as const;
const serverHttpBaseUrl = 'https://spawn-defaults.example';
const requesterHome = 'https://requester-home.example';
const teamId = 'team-a';
const teamPurposeSelection = { source: 'team_resource', resourceId: 'resource-a', deliveryMode: 'brokered' } as const;

function bindDistinctHomeRequester() {
  const accountId = 'requester';
  const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
  const serverId = 'requester-home';
  return persistence.bindRequesterSessionCredentialScope({ token, encryption: null }, {
    serverId, serverHttpBaseUrl: requesterHome,
    requesterSession: { sessionId: 'requester-session', attribution: {
      serverId, accountId, machineId: 'machine', installationId: 'installation',
    } },
  });
}

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;

beforeAll(async () => {
  runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.codex', 'happier.scm.forge.github'] } });
});
afterAll(async () => { await runtime?.dispose(); });
afterEach(() => {
  vi.restoreAllMocks();
  resetInMemoryAccountSettingsContextForTests();
  resetActiveAccountSettingsSnapshotForTests();
});

function installHome(purposeTarget: 'account' | 'group' | 'team' | 'empty' | 'unavailable', includeGitHub = false) {
  const scope = resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn({ agentId: 'codex',
    contributions: runtime.registry.contributes })?.authorizedPurposes.find(entry => entry.serviceRefs[0]?.localId === 'openai-codex');
  if (!scope?.serviceRefs[0]) throw new Error('Bundled Codex purpose unavailable');
  const service = scope.serviceRefs[0];
  setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), settingsVersion: 4,
    scopeKey: resolveAccountSettingsScopeKey(credentials), loadedAtMs: 1, settingsSecretsReadKeys: [] });
  vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
  // HTTP and persisted credentials are the only replaced boundaries. Agent
  // identity, purpose declaration, catalog admission and spawn preparation stay real.
  const get = vi.spyOn(axios, 'get').mockImplementation(async (input, config) => {
    const path = new URL(String(input)).pathname;
    if (path === '/v2/account/settings') return { status: 200, data: { version: 4, content: { t: 'plain', v: {} } } };
    if (path === '/v1/account/encryption/currentness') return { status: 200,
      data: createAccountEncryptionCurrentnessFixture({ settingsVersion: 4 }) };
    if (path === '/v1/account/encryption') return { status: 200,
      data: AccountEncryptionModeResponseSchema.parse({ mode: 'plain', updatedAt: 0 }) };
    if (path === `${AUTHORING_MEMORY_ROUTE_V1}/lastUsedProfile`) return { status: 200,
      data: { status: 'present', revision: 1, content: { t: 'plain', v: null } } };
    if (path.startsWith(PROFILE_ROWS_ROUTE_V1)) return { status: 503, data: { error: 'unavailable' } };
    if (path === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`) {
      if (purposeTarget === 'unavailable') throw new Error('Home unavailable');
      return { status: 200, data: ConnectedAccountCatalogRowReadResponseV1Schema.parse({ status: 'present', revision: 1461,
        content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: purposeTarget === 'empty' || purposeTarget === 'team' ? [] : [{
          purpose: scope.purpose, target: purposeTarget === 'account'
            ? { kind: 'account', account: { service, accountId: 'saved-account' } }
            : { kind: 'group', service, groupId: 'saved-group' },
        }, ...(includeGitHub ? [{
          purpose: { consumer: { pluginId: 'happier.scm.forge.github', localId: 'gh' }, purpose: 'github.cli' },
          target: { kind: 'account', account: { service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' },
            accountId: config?.headers?.Authorization === 'Bearer requester' ? 'requester-github' : 'installed-github' } },
        }] : [])], ...(purposeTarget === 'team' ? {
          teamResourceSelections: [{ purpose: scope.purpose, teamId, selection: teamPurposeSelection }],
        } : {}) } } } }) };
    }
    return { status: 404, data: { error: 'unsupported' } };
  });
  return { serviceKey: `${service.pluginId}/${service.localId}`, get, purpose: scope.purpose, service };
}

function prepare(connectedServices?: unknown, operationContext?: SavedSecretOperationContextV1, accountSettings?: Record<string, unknown>,
  teamCredentialBindings?: SpawnSessionOptions['teamCredentialBindings'], modelSelection?: SpawnSessionOptions['modelSelection'],
  launchCredentials: persistence.StoredCredentials = credentials) {
  // Exercise the exact daemon ingress schema, including released V1 native bindings.
  const options = SpawnDaemonSessionRequestSchema.parse({ directory: configuration.happyHomeDir, agentTarget,
    ...(connectedServices === undefined ? {} : { connectedServices }),
    ...(teamCredentialBindings === undefined ? {} : { teamCredentialBindings }),
    ...(modelSelection === undefined ? {} : { modelSelection }) });
  return runWithServerHttpBaseUrl(serverHttpBaseUrl, () => prepareExecuteSpawnSessionRequest({
    request: { options, credentials: launchCredentials, ...(operationContext ? { operationContext } : {}), ...(accountSettings ? { accountSettings } : {}) }, validateEnvVarRecordStrict,
  }));
}

// The waiting message brings no Machine admission, so the Home tells the guest's role as it is now.
async function prepareQueuedGuestReopen(choice: 'sandbox' | 'directly',
  place: Pick<SpawnSessionOptions, 'managedTargetPlacement'>, roleNow: 'manage' | 'use' | undefined,
  policyReadable = true) {
  installHome('empty');
  const sessions = choice === 'sandbox' ? { kind: 'sandbox', configuredSandboxId: 'container', lifecycle: 'fresh' } : { kind: 'directly' };
  return runWithServerHttpBaseUrl(serverHttpBaseUrl, () => prepareExecuteSpawnSessionRequest({
    request: { credentials,
      options: { directory: configuration.happyHomeDir, agentTarget, ...place,
        scopedSessionReopen: { sessionId: 'guest-session', waitingMessageId: 'waiting', requestedAt: 1, readMachineRole: async () => roleNow, requester: { homeServerIdentityId: 'home',
          attribution: { serverId: 'home', accountId: 'guest-account', machineId: 'machine-connected', installationId: 'install' } } } },
      readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: { isolationPolicyV1: policyReadable ? {
        configuredSandboxes: { container: { provisioner: { pluginId: 'happier.docker', localId: 'docker' }, presetId: 'default' } },
        workKinds: { sessions, botsChannels: { kind: 'directly' }, automationsWorkflows: { kind: 'directly' } },
      } : { invalid: true } } }),
    }, validateEnvVarRecordStrict,
  }));
}

it.each([
  ['Can-use on a Machine that requires a sandbox', 'sandbox', {}, 'use', false],
  ['Manage on a Machine that requires a sandbox', 'sandbox', {}, 'manage', true],
  ['no word from the Home on a Machine that requires a sandbox', 'sandbox', {}, undefined, false],
  ['a Machine that runs Sessions directly', 'directly', {}, 'use', true],
  ['the sandbox it ran in', 'sandbox', { managedTargetPlacement: { managedId: 'guest', workspaceRoot: '/project' } }, 'use', true],
] as const)('reopens a guest Session for a waiting message with %s', async (_where, choice, place, role, starts) => {
  const prepared = await prepareQueuedGuestReopen(choice, place, role);
  expect('type' in prepared ? prepared : 'starts').toEqual(starts ? 'starts'
    : expect.objectContaining({ type: 'error', errorDetail: expect.objectContaining({ code: 'target_unavailable' }) }));
});

it('preserves the unreadable isolation policy cause for a waiting guest message', async () => {
  const prepared = await prepareQueuedGuestReopen('sandbox', {}, 'use', false);
  expect(prepared).toMatchObject({ type: 'error', errorDetail: { code: 'machine_isolation_policy_unreadable' } });
  if (!('type' in prepared)) throw new Error('Expected the unreadable policy to refuse the start');
  expect(classifyPendingActivationSpawnResult(prepared, 'guest-session')).toMatchObject({
    status: 'rejected', failureDetails: { runtimeReason: 'machine_isolation_policy_unreadable' },
  });
});

function execute(options: SpawnSessionOptions, launchCredentials: persistence.StoredCredentials = credentials) {
  return runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => executeSpawnSessionRequest({
    options, credentials: launchCredentials, api: await ApiClient.create(launchCredentials),
    connectedServicesMaterializationBaseDir: configuration.happyHomeDir,
    connectedServiceRefreshCoordinator: null, connectedServiceQuotasCoordinator: null,
    connectedServiceRuntimeRegistry: new ConnectedServiceRuntimeRegistry(),
    trackedSessionsByKey: new Map(), spawnAwaiterByKey: new Map(), spawnResultResolverByKey: new Map(),
    spawnWebhookTimeoutByKey: new Map(), spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(),
    resolveCanonicalTrackedSessionId: () => '', onChildExited: () => {},
  }));
}

describe('fresh daemon spawn Account purpose defaults', () => {
  it('carries the Account default model into fresh native admission when no model was selected', async () => {
    installHome('unavailable');
    const modelSelection = { v: 1 as const, updatedAt: 7,
      ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'gpt-5.6-luna' } };
    const result = await prepare({ v: 2, bindingsByServiceId: {} }, undefined, {
      providerDefaultModelSelectionsByAgentTargetKeyV1: { [modelSelection.ref.agentTargetKey]: modelSelection },
    });
    expect(result).toMatchObject({ modelSelection });
  });

  it.each(['bound', 'cleared'] as const)('keeps a %s Team model slot ahead of the Account default', async form => {
    installHome('unavailable');
    const agentTargetKey = 'agent:happier.agent.codex/codex';
    const slot = { kind: 'provider_model' as const };
    const teamCredentialBindings: SpawnSessionOptions['teamCredentialBindings'] = form === 'bound'
      ? [{ v: 1, slot, resourceId: 'team-provider', teamId: 'team', expectedResourceRevision: 1, deliveryMode: 'brokered',
          providerModelSelection: { agentTargetKey, modelId: 'team-model' } }]
      : [{ v: 1, slot, resourceId: null }];
    const result = await prepare({ v: 2, bindingsByServiceId: {} }, undefined, {
      providerDefaultModelSelectionsByAgentTargetKeyV1: { [agentTargetKey]: { v: 1, updatedAt: 7,
        ref: { providerConnectionId: null, agentTargetKey, modelId: 'account-default' } } },
    }, teamCredentialBindings);
    expect(result).not.toHaveProperty('type');
    expect(result).toMatchObject({ teamCredentialBindings, modelSelection: undefined });
  });

  it('admits a Team purpose from the requester Home when the daemon has a different Home', async () => {
    const { get, purpose, service, serviceKey } = installHome('team');
    const requester = bindDistinctHomeRequester();
    const catalog = TeamCredentialResourceEntitledPageV1Schema.parse({ resources: [{
      id: teamPurposeSelection.resourceId, teamId, displayName: null, sourceOwnerDisplayName: null,
      resourceRevision: 7, readiness: { kind: 'available' }, recoveryAction: null,
      mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered',
      sessionUsePolicy: 'personal_allowed', providerModels: [], connectedServiceSelections: [teamPurposeSelection],
      sourcePresentation: { kind: 'connected_service', service },
    }], nextCursor: null });
    const readResource = vi.spyOn(axios, 'request').mockResolvedValue({ status: 200, data: catalog });

    const result = await prepare(undefined, undefined, undefined, undefined, undefined, requester);

    expect(readResource).toHaveBeenCalledWith(expect.objectContaining({
      method: 'POST', url: `${requesterHome}/v1/teams/credential-resources/entitled/list`,
      headers: expect.objectContaining({ Authorization: `Bearer ${requester.token}` }),
    }));
    expect(readResource).not.toHaveBeenCalledWith(expect.objectContaining({
      url: expect.stringContaining(serverHttpBaseUrl),
    }));
    expect(get).toHaveBeenCalledWith(`${requesterHome}${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`,
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: `Bearer ${requester.token}` }) }));
    expect(result).not.toHaveProperty('type');
    expect(result).toMatchObject({
      connectedServices: { bindingsByServiceId: { [serviceKey]: teamPurposeSelection } },
      teamCredentialBindings: [{ slot: { kind: 'connected_service_purpose', purpose },
        resourceId: teamPurposeSelection.resourceId, teamId, expectedResourceRevision: 7, deliveryMode: 'brokered' }],
    });
  });

  it.each(['qualified', 'sidecar'] as const)('preserves a %s Team model when ambient purpose defaults are unavailable', async form => {
    const { get } = installHome('unavailable');
    const providerModelSelection = { agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model' };
    const resource = { resourceId: 'team-provider', teamId: 'team', expectedResourceRevision: 1, deliveryMode: 'brokered' as const };
    const modelSelection = form === 'qualified' ? { v: 2 as const, updatedAt: 1,
      ref: { source: 'team_resource' as const, ...resource, ...providerModelSelection } } : undefined;
    const teamCredentialBindings = form === 'sidecar' ? [{ v: 1 as const, slot: { kind: 'provider_model' as const },
      ...resource, providerModelSelection }] : undefined;
    const requester = bindDistinctHomeRequester();
    const result = await prepare(undefined, undefined, undefined, teamCredentialBindings, modelSelection, requester);
    expect(result).not.toHaveProperty('type');
    expect(result).toMatchObject({ modelSelection });
    if (teamCredentialBindings) expect(result).toMatchObject({ teamCredentialBindings });
    expect(result).not.toHaveProperty('connectedServices');
    expect(result).toMatchObject({ connectedServicesDefaultWarning: {
      source: 'account_default', reason: 'connected_account_purpose_catalog_unavailable',
      catalogReason: 'unreachable',
    } });
    expect(get.mock.calls.filter(([url]) => String(url).endsWith('/purposes'))).toEqual([
      [`${requesterHome}${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`,
        expect.objectContaining({ headers: expect.objectContaining({ Authorization: `Bearer ${requester.token}` }) })],
    ]);
  });

  it('refuses an exact Team Run when the requester scope retires during the purpose read', async () => {
    const { get } = installHome('account', true);
    const requester = bindDistinctHomeRequester();
    let current = true;
    const respond = get.getMockImplementation();
    if (!respond) throw new Error('Home fixture unavailable');
    get.mockImplementation(async (input, config) => {
      const result = await respond(input, config);
      if (new URL(String(input)).pathname === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`) {
        expect(String(input)).toBe(`${requesterHome}${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`);
        expect(config?.headers).toMatchObject({ Authorization: `Bearer ${requester.token}` });
        current = false;
      }
      return result;
    });
    const operationContext = createInvocationSavedSecretOperationContextV1({ credentials: requester,
      serverHttpBaseUrl: requesterHome,
      snapshot: { source: 'network', settings: accountSettingsParse({}), settingsVersion: 4,
        scopeKey: resolveAccountSettingsScopeKey(requester), loadedAtMs: 1, settingsSecretsReadKeys: [] },
      isCurrent: async () => current });
    const onConnectedServicesDefaultWarning = vi.fn();

    await expect(runWithServerHttpBaseUrl(serverHttpBaseUrl, () => resolveExecutionRunConnectedServicesSelection({
      launchAuthority: 'requester',
      backendId: 'codex', backendSourceKind: 'built_in', agentCatalogEntry: findCatalogEntry('codex'),
      contributions: runtime.registry.contributes, operationContext, onConnectedServicesDefaultWarning,
      teamCredentialModel: { kind: 'team_credential_provider_model', teamId: 'team', resourceId: 'resource',
        expectedResourceRevision: 3, deliveryMode: 'brokered',
        agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model' },
    }))).rejects.toMatchObject({
      details: { reason: 'connected_account_purpose_catalog_unavailable', catalogReason: 'scope-retired' },
    });
    expect(current).toBe(false);
    expect(onConnectedServicesDefaultWarning).not.toHaveBeenCalled();
  });

  it.each([
    { mode: 'saved', named: false, unavailable: false },
    { mode: 'named', named: true, unavailable: false },
    { mode: 'unavailable saved', named: false, unavailable: true },
    { mode: 'unavailable named', named: true, unavailable: true },
  ])('uses only the requester’s purpose catalog for an exact Team Run ($mode)', async ({ named, unavailable }) => {
    const { get } = installHome(unavailable ? 'unavailable' : 'account', true);
    await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
      const requester = { token: 'requester', encryption: null } as const;
      const operationContext = createInvocationSavedSecretOperationContextV1({ credentials: requester, serverHttpBaseUrl,
        snapshot: { source: 'network', settings: accountSettingsParse({}), settingsVersion: 4,
          scopeKey: resolveAccountSettingsScopeKey(requester), loadedAtMs: 1, settingsSecretsReadKeys: [] },
        isCurrent: async () => true });
      const onConnectedServicesDefaultWarning = vi.fn();
      const result = resolveExecutionRunConnectedServicesSelection({
      launchAuthority: 'requester',
        backendId: 'codex', backendSourceKind: 'built_in', agentCatalogEntry: findCatalogEntry('codex'),
        contributions: runtime.registry.contributes, operationContext, onConnectedServicesDefaultWarning,
        ...(named ? { connectedServicesDefaultServiceIds: ['happier.scm.forge.github/github-account'] } : {}),
        teamCredentialModel: { kind: 'team_credential_provider_model', teamId: 'team', resourceId: 'resource',
          expectedResourceRevision: 3, deliveryMode: 'brokered',
          agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'team-model' },
      });
      if (unavailable && named) {
        await expect(result).rejects.toMatchObject({
          details: { reason: 'connected_account_purpose_catalog_unavailable', catalogReason: 'unreachable' },
        });
        expect(onConnectedServicesDefaultWarning).not.toHaveBeenCalled();
      } else if (unavailable) {
        await expect(result).resolves.toBeNull();
        expect(onConnectedServicesDefaultWarning).toHaveBeenCalledWith(expect.objectContaining({
          reason: 'connected_account_purpose_catalog_unavailable', catalogReason: 'unreachable',
        }));
      } else {
        const admitted = await result;
        expect(admitted?.bindings.bindingsByServiceId).toMatchObject({
          'happier.scm.forge.github/github-account': { source: 'connected', selection: 'profile', profileId: 'requester-github' },
        });
        expect(admitted?.bindings.bindingsByServiceId['happier.agent.codex/openai-codex']?.source).not.toBe('connected');
        expect(onConnectedServicesDefaultWarning).not.toHaveBeenCalled();
      }
      const purposeCalls = get.mock.calls.filter(([url]) => String(url).endsWith('/purposes'));
      expect(purposeCalls).toHaveLength(1);
      expect(purposeCalls[0]?.[1]?.headers?.Authorization).toBe('Bearer requester');
    });
  });

  it.each(['account', 'group'] as const)('admits the saved %s when a Voice/Action spawn omits its choice', async target => {
    const { serviceKey } = installHome(target);
    const result = await prepare();
    expect(result).toMatchObject({ connectedServices: { v: 2, bindingsByServiceId: {
      [serviceKey]: target === 'account'
        ? { source: 'connected', selection: 'profile', profileId: 'saved-account' }
        : { source: 'connected', selection: 'group', groupId: 'saved-group' },
    } }, connectedServicesUpdatedAt: expect.any(Number) });
    if ('type' in result) throw new Error('Expected admitted spawn');
    expect(SpawnDaemonSessionRequestSchema.parse({ directory: result.directory,
      connectedServices: result.connectedServices }).connectedServices).toEqual(result.connectedServices);
  });

  it.each([
    { v: 1, bindingsByServiceId: { 'openai-codex': { source: 'native' } } },
    { v: 2, bindingsByServiceId: {} },
    { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
      source: 'connected', selection: 'profile', profileId: 'explicit-account',
    } } },
    { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': {
      source: 'team_resource', resourceId: 'explicit-resource', deliveryMode: 'brokered',
    } } },
  ])('preserves explicit native/Session bindings without reading defaults (%j)', async connectedServices => {
    const { get } = installHome('unavailable');
    const result = await prepare(connectedServices);
    expect(result).not.toHaveProperty('type');
    expect(result).toMatchObject({ connectedServices: SpawnDaemonSessionRequestSchema.parse({
      directory: configuration.happyHomeDir, connectedServices,
    }).connectedServices });
    expect(get).not.toHaveBeenCalled();
  });

  it('keeps an admitted empty purpose catalog native', async () => {
    installHome('empty');
    const result = await prepare();
    expect(result).not.toHaveProperty('type');
    expect(result).not.toHaveProperty('connectedServices');
  });

  it('resolves requester defaults without replacing the custodian Account', async () => {
    const { serviceKey } = installHome('group');
    await runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
      const operationContext = createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl,
        snapshot: { source: 'network', settings: accountSettingsParse({}), settingsVersion: 4,
          scopeKey: resolveAccountSettingsScopeKey(credentials), loadedAtMs: 1, settingsSecretsReadKeys: [] },
        isCurrent: async () => true });
      const custodian = { source: 'network' as const, settings: accountSettingsParse({}), settingsVersion: 1,
        scopeKey: 'another-account', loadedAtMs: 1, settingsSecretsReadKeys: [] };
      setActiveAccountSettingsSnapshot(custodian);
      expect(await prepare(undefined, operationContext)).toMatchObject({ connectedServices: { bindingsByServiceId: {
        [serviceKey]: { source: 'connected', selection: 'group', groupId: 'saved-group' },
      } } });
      expect(getActiveAccountSettingsSnapshot()).toBe(custodian);
      expect(operationContext.readSnapshot()?.connectedPurposeCatalog).toMatchObject({ status: 'ready', revision: 1461 });
    });
  });

  it('carries default-admission refusal through the real daemon spawn composition before launch', async () => {
    installHome('unavailable');
    const beforeSessionRunnerLaunch = vi.fn(async () => false);
    const result = await execute({ directory: configuration.happyHomeDir, agentTarget, beforeSessionRunnerLaunch });
    expect(result).toMatchObject({ type: 'error', errorCode: 'SPAWN_VALIDATION_FAILED',
      errorMessage: 'connected_account_purpose_catalog_unavailable' });
    if (result.type !== 'error') throw new Error('Expected default-admission refusal');
    expect(SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure(result))).toMatchObject({
      type: 'error', code: 'spawn_failed', retryable: true,
      launchError: { code: 'connected_account_purpose_catalog_unavailable', failureCause: {
        code: 'connected_account_purpose_catalog_unavailable', phase: 'authentication',
        connectedServicesDefault: { v: 1, source: 'account_default',
          reason: 'connected_account_purpose_catalog_unavailable', phase: 'purpose_binding', catalogReason: 'unreachable' },
      } },
    });
    expect(beforeSessionRunnerLaunch).not.toHaveBeenCalled();
  });

  it('tells the person which command confirms the encryption change, and offers no useless retry', async () => {
    installHome('empty');
    const heldKeys = { ...credentials, encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) } };
    vi.mocked(persistence.readStoredCredentials).mockResolvedValue(heldKeys);
    const beforeSessionRunnerLaunch = vi.fn(async () => false);
    const result = await execute({ directory: configuration.happyHomeDir, agentTarget, beforeSessionRunnerLaunch }, heldKeys);
    if (result.type !== 'error') throw new Error('Expected the encryption change refusal');
    expect(result.errorMessage).toContain('happier auth keep-encryption-keys');
    const refusal = SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure(result));
    expect(refusal).toMatchObject({ type: 'error', code: 'spawn_failed', retryable: false, launchError: {
      code: 'account_mode_downgrade_unverified', message: expect.stringContaining('happier auth keep-encryption-keys'),
    } });
    expect(beforeSessionRunnerLaunch).not.toHaveBeenCalled();
  });

  it.each(['host admission', 'raw ingress'] as const)('keeps the built-in Work launch off the private Profile catalog (%s)', async source => {
    const { get } = installHome('empty');
    const work = readBuiltInSessionPreset('builtin:work');
    if (!work) throw new Error('Expected the built-in Work Preset');
    const profileId = source === 'host admission' ? work.id : 'caller-asserted-private';
    const directory = configuration.happyHomeDir;
    const connectedServices = { v: 2 as const, bindingsByServiceId: {} };
    const sessionCreationCorrespondence = SessionCreationCorrespondenceV1Schema.parse({
      v: 1,
      sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'admitted-preset' }),
      recipe: {
        execution: { machineId: 'machine', directory: { kind: 'path', path: directory } },
        organization: { folderId: null, tagIds: [] },
        agentTarget, profileId, requestedPermissionMode: 'read-only', connectedServices,
        modelSelection: null, agentModeId: null, configuration: null, capabilitySelection: null, transcriptStorage: null,
        terminal: null, agentSessionStartupInstructionsMarkerV1: null, checkout: null,
        admittedPresetSecretBindingsV1: { requirements: [], bindings: {} },
      },
    });
    const request = SpawnDaemonSessionRequestSchema.parse({ directory, agentTarget, profileId, connectedServices,
      sessionCreationTag: sessionCreationCorrespondence.sessionCreationTag, sessionCreationCorrespondence });
    const result = await execute({ ...request, ...(source === 'host admission' ? { spawnActionContext: {
      admittedPresetSecretBindingsV1: sessionCreationCorrespondence.recipe.admittedPresetSecretBindingsV1,
    } } : {}), beforeSessionRunnerLaunch: async () => false });
    const profileReads = get.mock.calls.filter(([url]) => new URL(String(url)).pathname.startsWith(PROFILE_ROWS_ROUTE_V1));
    if (source === 'raw ingress') {
      expect(profileReads).toEqual([]);
      expect(result).toMatchObject({ errorDetail: { code: 'invalid_params' } });
    } else {
      expect(profileReads).toEqual([]);
      expect(result).not.toMatchObject({ errorDetail: { code: 'profile_launch_unavailable' } });
    }
  });

  it('retains and logs the selected Profile when catalog admission refuses the real daemon spawn', async () => {
    installHome('empty');
    const profileId = 'foreign-default-profile';
    const info = vi.spyOn(logger, 'infoFile');
    const result = await execute({ directory: configuration.happyHomeDir, agentTarget, profileId,
      spawnActionContext: { admittedPresetSecretBindingsV1: { requirements: [], bindings: {} } },
      connectedServices: { v: 2, bindingsByServiceId: {} } });
    expect(result).toMatchObject({ type: 'error', errorCode: 'INVALID_REQUEST' });
    if (result.type !== 'error') throw new Error('Expected Profile refusal');
    expect(SessionSpawnNewResultV1Schema.parse(projectSessionSpawnFailure(result))).toMatchObject({
      type: 'error', code: 'spawn_failed', retryable: false,
      launchError: { code: 'profile_launch_unavailable', profileRefusal: {
        profileId, reason: 'profile_catalog_unavailable', catalogStatus: 'unavailable',
      } },
    });
    expect(info).toHaveBeenCalledWith('[DAEMON RUN] Profile launch refused', expect.objectContaining({
      profileId, reason: 'profile_catalog_unavailable', catalogStatus: 'unavailable',
    }));
  });
});
