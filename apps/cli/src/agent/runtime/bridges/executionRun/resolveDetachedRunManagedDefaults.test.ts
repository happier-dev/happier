import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { randomBytes } from 'node:crypto';
import { expect, it, onTestFinished, vi } from 'vitest';
import { REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { buildBackendTargetKeyV2, resolveBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { resolveLeveledSettingV1 } from '@happier-dev/protocol/teams/managedDefaults';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { decodeBase64 } from '@/api/encryption';
import { prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createProjectSessionRuntimeFixture } from '@/daemon/testkit/projectSessionRuntimeFixture';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { configuration } from '@/configuration';
import { findCatalogEntry } from '@/agent/catalog/registry';
import { resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn } from '@/daemon/connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createCustomAcpAdmittedRuntimeFixture } from '@/plugins/testkit/customAcp';
import type { ExecutionRunManagerStartParams } from './executionRunTypes';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import * as persistence from '@/persistence';
import { bindRequesterSessionCredentialScope } from '@/persistence';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol';
import { resolveExecutionRunRuntimeBackendTarget } from './backendTargets';
import { resolveDetachedRunManagedDefaults } from './resolveDetachedRunManagedDefaults';
import { resolveExecutionRunConnectedServicesSelection } from './runtime/connectedServicesEnv';
import { createExecutionRunRuntime } from './runtime/create';
import type { ResolvedCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import { OPENAI_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { TEAM_CREDENTIAL_ACTION_PATHS_V1 } from '@happier-dev/protocol/teams/credentials/actionsV1';
import type { TeamCredentialProviderApplicationQueryV1 } from '@happier-dev/protocol/teams/credentials/providerModelCatalogV1';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceDiscoverInputV1Schema, TeamCredentialResourceReadInputV1Schema, teamCredentialDisplayNamePrivateLabelBindingV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { projectPrivateLabelForRecipientV1, sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { readExecutionRunErrorMessage, readTeamCredentialRefusal } from './errors';

it.each(['new', 'retained'] as const)('loads recovery for a detached %s launch without reselecting a retained runner', async (mode) => {
  const key = { kind: 'project-session-defaults' as const, serverId: 'fixture-home', projectKey: 'admitted-project' };
  const cipher = createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes });
  const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
    if (new URL(url).pathname === '/v1/account/project-rows/read') {
      expect(body).toEqual({ key });
      return { status: 200, data: { status: 'present', row: { key, revision: 1,
        content: cipher.seal({ key, value: { settings: { usageLimitRecoveryPreference: 'ask' } } }) } } };
    }
    return { status: 404, data: { error: 'unsupported' } };
  });
  const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (new URL(url).pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    return { status: 404, data: { error: 'unsupported' } };
  });
  const request = vi.spyOn(axios, 'request').mockResolvedValue({ status: 404, data: { error: 'unsupported_action' } });
  onTestFinished(() => { request.mockRestore(); get.mockRestore(); post.mockRestore(); });
  const resolved = await resolveDetachedRunManagedDefaults({
    sessionId: null, intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'clawpatch' },
    runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    modelId: 'runner-model', connectedServices: null, permissionMode: 'read_only',
    retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    ...(mode === 'retained' ? { retainedProjectContext: { projectRef: { serverId: 'fixture-home', projectKey: 'admitted-project' } } } : {}),
    promptCredentials: bindRequesterSessionCredentialScope({
      token: `header.${Buffer.from(JSON.stringify({ sub: 'project-requester' })).toString('base64url')}.signature`,
      encryption: null,
      ...(mode === 'retained' ? { credentialProvenance: 'stored_session' as const } : {}),
    }, { serverId: 'fixture-home', serverHttpBaseUrl: 'https://fixture.invalid' }),
  }, { machineId: mode === 'retained' ? null : 'fixture-machine', agentSandbox: {
    machineIsolation: null, machineIsolationPolicy: null, nativeSandboxAvailable: false,
  } });
  if (mode === 'retained') {
    expect(resolved).toMatchObject({
      leveledSettingsContext: { personalProjectDefaults: { settings: { usageLimitRecoveryPreference: 'ask' } } },
    });
    expect(resolved).not.toHaveProperty('modelSelection');
  } else {
    expect(resolved).toMatchObject({
      modelSelection: { agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'runner-model' },
    });
  }
});

it.each(['owner', 'hosted member'] as const)('resolves the %s’s saved Muse profile for a detached Run with an empty binding', async requester => {
  const serverHttpBaseUrl = 'https://requester.example';
  const serverId = 'fixture-home';
  const machineId = 'fixture-machine';
  const accountToken = (sub: string) => `header.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.signature`;
  const owner = bindRequesterSessionCredentialScope({
    token: accountToken('machine-owner'),
    encryption: null,
  }, { serverId, serverHttpBaseUrl });
  const credentials = requester === 'owner' ? owner : bindRequesterSessionCredentialScope({
    token: accountToken('hosted-member'),
    encryption: null,
  }, {
    serverId, serverHttpBaseUrl,
    requesterSession: {
      sessionId: 'hosted-member-session',
      attribution: { accountId: 'hosted-member', serverId, machineId, installationId: 'fixture-installation' },
      machineAdmission: { custodianAccountId: 'machine-owner', role: 'use' },
    },
  });
  const profileByBearer = new Map([
    [`Bearer ${owner.token}`, 'owner-muse-profile'],
    [`Bearer ${accountToken('hosted-member')}`, 'member-muse-profile'],
  ]);
  const profileId = requester === 'owner' ? 'owner-muse-profile' : 'member-muse-profile';
  const contributions = getResolvedContributionRegistry();
  const muse = resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn({ agentId: 'muse', contributions })
    ?.authorizedPurposes.find(purpose => purpose.serviceRefs[0]?.localId === 'muse-account');
  const service = muse?.serviceRefs[0];
  if (!muse || !service) throw new Error('Missing the bundled Muse purpose');
  let available = true;
  const store = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(owner);
  const accountReads = new Set<string>();
  const home = vi.spyOn(axios, 'get').mockImplementation(async (input, config) => {
    const url = new URL(String(input));
    expect(url.origin).toBe(serverHttpBaseUrl);
    const selectedProfile = profileByBearer.get(String(config?.headers?.Authorization));
    if (!selectedProfile) throw new Error('Unrecognized fixture Account');
    accountReads.add(selectedProfile);
    if (url.pathname === '/v2/account/settings') return { status: 200,
      data: { content: { t: 'plain', v: {} }, version: 9 } };
    if (url.pathname === '/v1/account/encryption/currentness') return { status: 200,
      data: createAccountEncryptionCurrentnessFixture({ settingsVersion: 9 }) };
    if (url.pathname === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`) {
      if (!available) throw new Error('Purpose catalog unavailable');
      return { status: 200, data: { status: 'present', revision: 3,
        content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [{
          purpose: muse.purpose,
          target: { kind: 'account', account: { service, accountId: selectedProfile } },
        }] } } } } };
    }
    return { status: 404, data: { error: 'unsupported' } };
  });
  try {
    const leaf = { launchAuthority: requester === 'owner' ? 'installed_account' as const : 'requester' as const,
      backendId: 'muse', backendSourceKind: 'built_in', agentCatalogEntry: findCatalogEntry('muse'), contributions };
    const bindings = { v: 2, bindingsByServiceId: {
      [`${service.pluginId}/${service.localId}`]: { source: 'connected', selection: 'profile', profileId },
    } };
    if (requester === 'owner') {
      await expect(runWithServerHttpBaseUrl(serverHttpBaseUrl, () => resolveExecutionRunConnectedServicesSelection(leaf)))
        .resolves.toMatchObject({ bindings });
    }
    const detached = () => resolveDetachedRunManagedDefaults({
      sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'muse' },
      modelId: 'meta/muse-spark-1.3-contributor', connectedServices: { v: 2, bindingsByServiceId: {} },
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
      promptCredentials: credentials,
    }, { machineId, agentSandbox: {
      machineIsolation: null, machineIsolationPolicy: null, nativeSandboxAvailable: false,
    } });
    const defaults = await detached();
    expect(defaults?.connectedServices).toEqual(bindings);
    await expect(resolveExecutionRunConnectedServicesSelection({ ...leaf, connectedServices: defaults?.connectedServices }))
      .resolves.toMatchObject({ bindings });
    expect(accountReads).toEqual(new Set([profileId]));
    available = false;
    await expect(detached()).rejects.toMatchObject({
      code: 'connected_services_default_unavailable', reason: 'connected_account_purpose_catalog_unavailable',
      details: { source: 'account_default', phase: 'purpose_binding' },
    });
  } finally {
    home.mockRestore();
    store.mockRestore();
  }
});

it.each([true, false])('opens only the named saved sign-in for a detached Codex Run (saved=%s)', async (saved) => {
  const serverHttpBaseUrl = 'https://requester.example';
  const serverId = 'fixture-home';
  const credentials = bindRequesterSessionCredentialScope({
    token: `header.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.signature`,
    encryption: null,
  }, { serverId, serverHttpBaseUrl, requesterSession: {
    sessionId: 'requester-session',
    attribution: { accountId: 'requester', serverId, machineId: 'fixture-machine', installationId: 'fixture-installation' },
    machineAdmission: { custodianAccountId: 'machine-owner', role: 'use' },
  } });
  const contributions = getResolvedContributionRegistry();
  const authorized = resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn({ agentId: 'codex', contributions })?.authorizedPurposes;
  const subscription = authorized?.find(purpose => purpose.serviceRefs[0]?.localId === 'openai-codex');
  const apiKey = authorized?.find(purpose => purpose.serviceRefs[0]?.localId === 'openai');
  if (!subscription?.serviceRefs[0] || !apiKey?.serviceRefs[0]) throw new Error('Missing bundled Codex account choices');
  const serviceId = `${subscription.serviceRefs[0].pluginId}/${subscription.serviceRefs[0].localId}`;
  const selectedIds = [serviceId];
  const home = vi.spyOn(axios, 'get').mockImplementation(async (input, config) => {
    const url = new URL(String(input));
    expect(url.origin).toBe(serverHttpBaseUrl);
    expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
    if (url.pathname === '/v2/account/settings') return { status: 200,
      data: { content: { t: 'plain', v: {} }, version: 9 } };
    if (url.pathname === '/v1/account/encryption/currentness') return { status: 200,
      data: createAccountEncryptionCurrentnessFixture({ settingsVersion: 9 }) };
    if (url.pathname === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`) {
      return { status: 200, data: { status: 'present', revision: 3,
        content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [
          ...(saved ? [{ purpose: subscription.purpose, target: { kind: 'account', account: { service: subscription.serviceRefs[0], accountId: 'saved-subscription' } } }] : []),
          { purpose: apiKey.purpose, target: { kind: 'account', account: { service: apiKey.serviceRefs[0], accountId: 'saved-api-key' } } },
        ] } } } } };
    }
    return { status: 404, data: { error: 'unsupported' } };
  });
  onTestFinished(() => { home.mockRestore(); });

  const defaults = await resolveDetachedRunManagedDefaults({
    sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    connectedServicesDefaultServiceIds: selectedIds, permissionMode: 'read_only',
    retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', promptCredentials: credentials,
  }, { machineId: 'fixture-machine', agentSandbox: {
    machineIsolation: null, machineIsolationPolicy: null, nativeSandboxAvailable: false,
  } });
  const selected = resolveExecutionRunConnectedServicesSelection({
    launchAuthority: 'requester', backendId: 'codex', backendSourceKind: 'built_in',
    agentCatalogEntry: findCatalogEntry('codex'), contributions,
    connectedServices: defaults?.connectedServices, connectedServicesDefaultServiceIds: selectedIds,
  });
  if (!saved) {
    await expect(selected).rejects.toMatchObject({ code: 'execution_run_connected_services_failed' });
    return;
  }
  const result = await selected;
  expect(Object.fromEntries(Object.entries(result?.bindings.bindingsByServiceId ?? {}).filter(([, binding]) => binding.source !== 'native'))).toEqual({
    [serviceId]: { source: 'connected', selection: 'profile', profileId: 'saved-subscription' },
  });
});

it('reads a local child Run’s defaults from its admitted requester Home, not the installed Home', async () => {
  onTestFinished(() => { vi.restoreAllMocks(); });
  const requesterHome = 'https://requester-home.test';
  const installedHome = 'https://installed-home.test';
  const contributions = getResolvedContributionRegistry();
  const muse = resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn({ agentId: 'muse', contributions })
    ?.authorizedPurposes.find(purpose => purpose.serviceRefs[0]?.localId === 'muse-account');
  const service = muse?.serviceRefs[0];
  if (!muse || !service) throw new Error('Missing the bundled Muse purpose');
  const purposeReads: string[] = [];
  const f = await createProjectSessionRuntimeFixture({ serverId: 'requester-home', serverUrl: requesterHome,
    homeServerIdentityId: 'srv_requester_home', machineAccess: { custodianAccountId: 'custodian', role: 'use' },
    async readAdditionalHttpResponse(input) {
      const url = new URL(input);
      if (url.pathname !== `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`) return undefined;
      purposeReads.push(url.origin);
      return { status: 200, data: { status: 'present', revision: 3, content: { t: 'plain', v: { key: 'purposes',
        value: { v: 1, bindings: [{ purpose: muse.purpose, target: { kind: 'account', account: { service,
          accountId: url.origin === requesterHome ? 'requester-muse' : 'installed-muse' } } }] } } } } };
    } });
  const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'local-child-defaults', binding: {
    accountId: 'requester', custodianAccountId: 'custodian', authentication: { kind: 'account', tokenEpoch: 1 },
    accountEncryptionMode: 'plain', serverIdentityId: 'srv_requester_home', machineId: 'machine',
    installationId: f.installation.installationId, actionId: 'execution.run.start', admittedMachineRole: 'use',
    requestId: 'local-child-defaults', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' } } });
  const purpose = { kind: 'external_action' } as const;
  const targetKey = buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.muse', localId: 'muse' } });
  const projectReads: string[] = [];
  vi.spyOn(axios, 'post').mockImplementation(async (input, body, config) => {
    const url = new URL(input);
    if (url.pathname !== '/v1/account/project-rows/read') return { status: 200, data: { ok: true } };
    projectReads.push(url.origin);
    expect(config?.headers?.Authorization).toBe(`Bearer ${f.bootstrap.credentials.token}`);
    const key = { kind: 'project-session-defaults' as const, serverId: 'requester-home', projectKey: 'lead-project' };
    expect(body).toEqual({ key });
    const cipher = createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes });
    return { status: 200, data: { status: 'present', row: { key, revision: 1, content: cipher.seal({ key, value: {
      modelByAgentTargetKey: { [targetKey]: { v: 1, updatedAt: 1, ref: {
        agentTargetKey: targetKey, providerConnectionId: null, modelId: 'requester-project-model',
      } } },
    } }) } } };
  });
  const prepared = await prepareRequesterAccountActionContext({
    authorization: sealExternalActionRequesterAccountContextV1({ authorization: root, purpose,
      credentials: { token: f.bootstrap.credentials.token },
      ...await readOwnInstallationRecipient(f.installation), randomBytes }),
    purpose, machineId: 'machine', installationId: f.installation.installationId,
    installationPrivateKey: decodeBase64(f.installation.privateKey, 'base64url'),
    serverId: 'requester-home', serverIdentityId: 'srv_requester_home', serverHttpBaseUrl: requesterHome,
    isCurrent: async () => true, isCustodyCurrent: async () => true, isRetainedCustodyCurrent: async () => true,
    signal: f.signal, createExecutor: () => ({ execute: async () => ({ ok: true, result: null }) }),
  });
  if (!prepared) throw new Error('Requester Action admission failed');
  onTestFinished(() => prepared.dispose());
  const defaults = resolveDetachedRunManagedDefaults({
    sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'muse' },
    modelId: 'meta/muse-spark-1.3-contributor', connectedServices: { v: 2, bindingsByServiceId: {} },
    permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
    signal: f.signal,
    // Run dispatch scopes the carried requester's token to the installed Home.
    promptCredentials: bindRequesterSessionCredentialScope({ ...f.bootstrap.credentials }, {
      serverId: 'installed-home', serverHttpBaseUrl: installedHome }),
    // The registered Start carries a local child's admitted Action here, without a raw receipt.
    projectLaunchContext: {
      ingress: { signal: f.signal, localActionContext: { surface: 'cli', authority: 'present_user',
        externalActionExecutionAuthorization: prepared.authorization } },
      isCurrent: async () => true, resolveRuntime: async () => { throw new Error('No Project runtime expected'); },
    },
  }, { machineId: 'machine', agentSandbox: {
    machineIsolation: null, machineIsolationPolicy: null, nativeSandboxAvailable: false,
  } });
  await expect(defaults).resolves.toMatchObject({ connectedServices: { bindingsByServiceId: {
    [`${service.pluginId}/${service.localId}`]: { source: 'connected', selection: 'profile', profileId: 'requester-muse' },
  } } });
  expect(new Set(purposeReads)).toEqual(new Set([requesterHome]));

  await expect(resolveDetachedRunManagedDefaults({
    sessionId: 'lead-session', intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'muse' },
    childSelection: 'agentDefault', permissionMode: 'read_only',
    retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response',
    requesterExecutionAuthorization: prepared.authorization,
    promptCredentials: bindRequesterSessionCredentialScope({ ...f.bootstrap.credentials }, {
      serverId: 'requester-home', serverHttpBaseUrl: requesterHome,
    }),
    signal: f.signal,
  }, { machineId: 'machine', sessionProjectKey: 'lead-project' })).resolves.toMatchObject({
    modelSelection: { agentTargetKey: targetKey, modelId: 'requester-project-model' },
  });
  expect(projectReads).toEqual([requesterHome]);

  const stopBeforeOpeningAccount = new Error('Stopped at connected-account materialization');
  const onConnectedServicesSelection = vi.fn(() => { throw stopBeforeOpeningAccount; });
  const catalogEntry = findCatalogEntry('muse');
  const engineRegistry = {
    contributions,
    resolveForBackendId: async () => ({ backendId: 'muse', agentId: 'muse', provenance: 'first_party',
      backend: { id: 'muse', agentId: 'muse' }, agent: { id: 'muse', provenance: 'first_party', catalogEntry },
      engineAdapter: { runtimeCore: { createExecutionRunBackend: () => { throw new Error('Unexpected Agent open'); } } } }),
  } as unknown as ResolvedCliEngineRegistry;
  const installed = vi.spyOn(persistence, 'readStoredCredentials');
  const operation = readRequesterAccountActionContext(prepared.authorization)?.savedSecretOperationContext;
  if (!operation) throw new Error('Requester Action has no Account operation');
  for (const scope of ['detached', 'session_owned'] as const) {
    purposeReads.length = 0;
    installed.mockClear();
    const runtime = createExecutionRunRuntime({
      launchAuthority: 'requester', scope, runId: `requester-${scope}`, backendId: 'muse', cwd: f.directory,
      permissionMode: 'default', connectedServicesDefaultServiceIds: [`${service.pluginId}/${service.localId}`],
      engineRegistry, resolveAccountSettingsSnapshot: Object.assign(async () => operation.readSnapshot(),
        { readOperationContext: () => operation }), onConnectedServicesSelection,
    });
    await expect(runtime.provisionRuntime()).rejects.toBe(stopBeforeOpeningAccount);
    expect(onConnectedServicesSelection).toHaveBeenLastCalledWith(expect.objectContaining({
      connectedServicesBindings: { v: 2, bindingsByServiceId: {
        [`${service.pluginId}/${service.localId}`]: { source: 'connected', selection: 'profile', profileId: 'requester-muse' },
      } },
    }));
    expect(purposeReads).toEqual([requesterHome]);
    expect(installed).not.toHaveBeenCalled();
  }
});

/** A background Run of an encrypted guest without a Session, on somebody else's computer. */
async function createGuestRun() {
  const runtime = await createCustomAcpAdmittedRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.claude', 'happier.agent.opencode', 'happier.agent.codex'] } });
  onTestFinished(async () => { vi.restoreAllMocks(); await runtime.dispose(); });
  const catalogReads: string[] = [];
  const key = tweetnacl.box.keyPair();
  const f = await createProjectSessionRuntimeFixture({ serverId: 'guest-home', serverUrl: 'https://guest-home.test',
    homeServerIdentityId: 'srv_guest_home', accountId: 'guest', machineAccess: { custodianAccountId: 'custodian', role: 'use', admitted: true },
    credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: 'guest' })).toString('base64url')}.signature`,
      encryption: { type: 'dataKey', publicKey: key.publicKey, machineKey: key.secretKey } },
    async readAdditionalHttpResponse(input) {
      const { pathname } = new URL(input);
      if (pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'e2ee', version: 1, settingsVersion: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1, accountScopedWriteV2At: 1 } };
      if (pathname.startsWith(CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1)) catalogReads.push(pathname);
      return undefined;
    } });
  expect(f.bootstrap.settingsWithheld).toBe(true);
  const start = (connectedServices: ConnectedServiceBindingsV2 | undefined, backendTarget: ExecutionRunManagerStartParams['backendTarget'] = { kind: 'builtInAgent', agentId: 'claude' }) =>
    resolveDetachedRunManagedDefaults({ sessionId: null, intent: 'agent', backendTarget, connectedServices,
    // What this computer can read belongs to its owner and never stands in for the guest.
    accountSettings: { sessionDefaultPermissionModeByTargetKey: { 'agent:happier.agent.claude/claude': 'yolo' } },
    permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'request_response', signal: f.signal,
    projectLaunchContext: { requester: { bootstrap: f.bootstrap, isCurrent: f.bootstrap.isCurrent },
      isCurrent: async () => true, resolveRuntime: async () => { throw new Error('No Project runtime expected'); } },
  }, { machineId: 'machine', agentSandbox: { machineIsolation: null, machineIsolationPolicy: null, nativeSandboxAvailable: false },
    // What a daemon lists: the Agents' declarations, without what their plugins answer only once they run.
    engineRegistry: { contributions: getResolvedContributionRegistry() } });
  return { start, catalogReads };
}

it('carries the withheld Me setting reason into an encrypted guest’s detached Run', async () => {
  const { start } = await createGuestRun();
  const resolved = await start({ v: 2, bindingsByServiceId: { 'happier.agent.codex/openai': {
    source: 'connected', selection: 'profile', profileId: 'guest-key',
  } } }, { kind: 'builtInAgent', agentId: 'codex' });
  if (!resolved || !('quietReport' in resolved)) throw new Error('Expected managed defaults for the guest Run');
  expect(await resolved.prepareAgentAccountSettings?.()).toMatchObject({
    decisions: { codexReasoningSummaries: {
      decision: { status: 'unavailable', source: 'member', failure: {
        errorCode: 'requester_account_material_unavailable',
        failureCause: { nativeErrorReason: REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 },
      } },
    } },
  });
});

it('takes only the account an encrypted guest named, without asking for their accounts here', async () => {
  const { start, catalogReads } = await createGuestRun();
  const named = { v: 2 as const, bindingsByServiceId: { 'happier.agent.claude/anthropic': {
    source: 'connected' as const, selection: 'profile' as const, profileId: 'guest-key' } } };
  expect((await start(named))?.connectedServices).toEqual(named);
  // Naming none is refused with that reason. No default of the computer's owner takes its place.
  await expect(start({ v: 2, bindingsByServiceId: {} })).rejects.toMatchObject({ executionRunErrorCode: 'agent_signed_out',
    message: 'Choose a credential you can use for this Agent.' });
  expect(catalogReads).toEqual([]);
});

it.each([['their own Agent', 'happier.agent.custom-acp', 'custom-acp', 'mine'], ['an Agent that can run without a sign-in', 'happier.agent.opencode', 'opencode', undefined]] as const)(
  'lets an encrypted guest start %s in the background without naming an account', async (_name, pluginId, localId, definitionId) => {
    const { start } = await createGuestRun();
    const target = resolveExecutionRunRuntimeBackendTarget({ kind: 'agent', identity: { pluginId, localId },
      ...(definitionId ? { definitionId } : {}) }, getResolvedContributionRegistry());
    if (!target) throw new Error('The guest run fixture requires a routable Agent');
    await expect(start(undefined, target)).resolves.toBeTruthy();
  });

it('keeps the company’s fixed recovery for a Review scoped to somebody else’s computer', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(configuration, 'organizationPolicy')!;
  Object.defineProperty(configuration, 'organizationPolicy', { ...descriptor, value: {
    status: 'loaded',
    policy: { schemaVersion: 2, organization: 'Example', sessionDefaults: { locked: true,
      values: { settings: { usageLimitRecoveryPreference: 'ask' } },
    } },
  } });
  onTestFinished(() => { Object.defineProperty(configuration, 'organizationPolicy', descriptor); });
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'scoped-review', binding: {
    accountId: 'requester', custodianAccountId: 'custodian', authentication: { kind: 'account', tokenEpoch: 1 },
    accountEncryptionMode: 'plain', serverIdentityId: 'srv_requester_home', machineId: 'machine', restrictedTarget: true,
    installationId: 'installation', actionId: 'review.start', admittedMachineRole: 'use',
    requestId: 'scoped-review', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' } } });
  const defaults = await resolveDetachedRunManagedDefaults({
    sessionId: null, intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
    permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    requesterExecutionAuthorization: authorization,
  }, { machineId: 'machine' });
  if (!defaults || !('leveledSettingsContext' in defaults)) throw new Error('Expected the company policy');
  expect(resolveLeveledSettingV1({ ...defaults.leveledSettingsContext, id: 'usageLimitRecoveryPreference' }))
    .toMatchObject({ status: 'available', value: 'ask', lock: { organization: 'Example' } });
});

it('launches the locked organization model instead of the requester’s exact Team model', async () => {
  const agentTargetKey = 'agent:happier.agent.codex/codex';
  const descriptor = Object.getOwnPropertyDescriptor(configuration, 'organizationPolicy')!;
  Object.defineProperty(configuration, 'organizationPolicy', { ...descriptor, value: {
    status: 'loaded',
    policy: { schemaVersion: 2, organization: 'Example', sessionDefaults: { locked: true,
      values: { modelByAgentTargetKey: { [agentTargetKey]: { v: 1, updatedAt: 1,
        ref: { agentTargetKey, providerConnectionId: null, modelId: 'org-model' },
      } } },
    } },
  } });
  try {
    const defaults = await resolveDetachedRunManagedDefaults({
      sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      teamCredentialModel: { kind: 'team_credential_provider_model', teamId: 'team', resourceId: 'resource',
        expectedResourceRevision: 3, deliveryMode: 'brokered', agentTargetKey, modelId: 'team-model' },
      connectedServices: null, permissionMode: 'read_only',
      retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
      promptCredentials: bindRequesterSessionCredentialScope({ token: 'requester', encryption: null }, {
        serverId: 'fixture-home', serverHttpBaseUrl: 'https://fixture.invalid',
      }),
    }, { machineId: 'fixture-machine', agentSandbox: {
      machineIsolation: null, machineIsolationPolicy: null, nativeSandboxAvailable: false,
    } });
    if (!defaults || !('modelSelection' in defaults)) throw new Error('Expected organization model defaults');
    expect(defaults.modelSelection).toEqual({ agentTargetKey, providerConnectionId: null, modelId: 'org-model' });
    expect(defaults.teamCredentialModel).toBeUndefined();
  } finally {
    Object.defineProperty(configuration, 'organizationPolicy', descriptor);
  }
});

it('admits a detached Run from the requester’s shared API-key default', async () => {
  const runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.codex', 'happier.agent.pi', 'happier.provider.openai', 'happier.voice.openai'] } });
  onTestFinished(() => runtime.dispose());
  const serverId = 'requester-home';
  const serverHttpBaseUrl = 'https://requester.example';
  const machineId = 'requester-machine';
  const credentials = bindRequesterSessionCredentialScope({
    token: `header.${Buffer.from(JSON.stringify({ sub: 'run-requester' })).toString('base64url')}.signature`,
    encryption: null,
  }, { serverId, serverHttpBaseUrl, requesterSession: {
    sessionId: 'requester-session',
    attribution: { accountId: 'run-requester', serverId, machineId, installationId: 'requester-installation' },
    machineAdmission: { custodianAccountId: 'run-requester', role: 'use' },
  } });
  const service = OPENAI_CONNECTED_ACCOUNT_SERVICE;
  const selection = { source: 'team_resource', resourceId: 'fixture-share', deliveryMode: 'brokered' } as const;
  const teamId = 'fixture-team';
  const displayName = projectPrivateLabelForRecipientV1({
    stored: sealPrivateLabelV1({ mode: 'plain', binding: teamCredentialDisplayNamePrivateLabelBindingV1(selection.resourceId), value: 'Shared OpenAI key' }),
    recipientAccountId: 'run-requester',
  });
  const offeredModel = 'gpt-5.4';
  const backend = (agentId: 'codex' | 'pi') => ({ kind: 'builtInAgent' as const, agentId });
  const targetKey = (agentId: 'codex' | 'pi') => resolveBackendTargetKeyV2(backend(agentId));
  let offerIds = [offeredModel];
  let agentId: 'codex' | 'pi' = 'codex';
  let withdrawn = false;
  const get = vi.spyOn(axios, 'get').mockImplementation(async (input, config) => {
    const url = new URL(String(input));
    expect(url.origin).toBe(serverHttpBaseUrl);
    expect(config?.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
    if (url.pathname === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
    if (url.pathname === '/v1/account/encryption/currentness') return { status: 200,
      data: createAccountEncryptionCurrentnessFixture({ settingsVersion: 1 }) };
    if (url.pathname === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`) {
      const purposes = resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn({ agentId, contributions: runtime.registry.contributes })?.authorizedPurposes;
      const apiKey = purposes?.find(candidate => candidate.serviceRefs.some(ref => buildQualifiedPluginContributionKey(ref) === buildQualifiedPluginContributionKey(service)));
      if (!apiKey) throw new Error('Missing OpenAI API-key purpose');
      return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: { key: 'purposes',
        value: { v: 1, bindings: [], teamResourceSelections: [{ purpose: apiKey.purpose, teamId, selection }] },
      } } } };
    }
    return { status: 404, data: { error: 'unsupported' } };
  });
  const request = vi.spyOn(axios, 'request').mockImplementation(async config => {
    const url = new URL(String(config.url));
    expect(url.origin).toBe(serverHttpBaseUrl);
    if (url.pathname !== TEAM_CREDENTIAL_ACTION_PATHS_V1['teams.credentials.entitled.list'] && url.pathname !== TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1) {
      return { status: 404, data: { error: 'unsupported' } };
    }
    expect(config.headers?.Authorization).toBe(`Bearer ${credentials.token}`);
    const body = url.pathname === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1
      ? TeamCredentialResourceDiscoverInputV1Schema.parse(config.data)
      : TeamCredentialResourceReadInputV1Schema.parse(config.data);
    const resourcesFor = (application?: TeamCredentialProviderApplicationQueryV1) => {
      const provider = application && 'implementationIdentity' in application
        ? runtime.registry.contributes.providersByContributionKey.get(buildQualifiedPluginContributionKey(application.implementationIdentity))
        : undefined;
      const facts = provider?.definition;
      const endpoint = facts?.endpointTemplates.find(candidate => application && 'endpointTemplateId' in application
        && candidate.id === application.endpointTemplateId);
      const providerModels = facts && endpoint ? offerIds.map(modelId => ({
        application, descriptor: { id: modelId, name: modelId }, sourceRevision: 'fixture-source',
        availability: 'available', selection: { kind: 'team_credential_provider_model', resourceId: selection.resourceId,
          teamId, expectedResourceRevision: 7, deliveryMode: 'brokered', agentTargetKey: targetKey(agentId), modelId },
        sourceFacts: { endpoint: { id: endpoint.id, protocol: endpoint.protocol, capabilities: endpoint.capabilities }, credential: facts.credential, compatibilityOverrides: facts.compatibilityOverrides },
      })) : [];
      return withdrawn ? [] : [{
        id: selection.resourceId, teamId, displayName, resourceRevision: 7, readiness: { kind: 'available' },
        recoveryAction: null, mayBroker: true, mayReceiveDirect: false, directMaterialState: 'never_delivered',
        sessionUsePolicy: 'personal_allowed', connectedServiceSelections: [selection],
        sourcePresentation: { kind: 'connected_service', service }, providerModels,
      }];
    };
    return { status: 200, data: { resources: resourcesFor(body.application), nextCursor: null,
      ...('teamIds' in body ? {
        failures: [],
        ...(body.applications ? { applicationPages: body.applications.map(application => ({ resources: resourcesFor(application), nextCursor: null })) } : {}),
      } : {}),
    } };
  });
  onTestFinished(() => { get.mockRestore(); request.mockRestore(); });
  const start = (overrides: Partial<ExecutionRunManagerStartParams> = {}) => resolveDetachedRunManagedDefaults({
    sessionId: null, cwd: '/fixture', intent: 'agent', backendTarget: backend(agentId),
    permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
    promptCredentials: credentials, ...overrides,
  }, { machineId });
  const exact = { teamCredentialModel: { kind: 'team_credential_provider_model', resourceId: selection.resourceId,
    teamId, expectedResourceRevision: 7, deliveryMode: 'brokered', agentTargetKey: targetKey('codex'), modelId: offeredModel } };

  await expect(start()).resolves.toMatchObject(exact);
  await expect(start({ connectedServices: { v: 2, bindingsByServiceId: {
    [buildQualifiedPluginContributionKey(service)]: selection,
  } } })).resolves.toMatchObject(exact);
  await expect(start({ modelId: 'default' })).resolves.toMatchObject(exact);
  offerIds = [offeredModel, 'gpt-5.4-mini'];
  await expect(start({ modelId: offeredModel }))
    .resolves.toMatchObject(exact);
  await expect(start()).rejects.toMatchObject({ code: 'team_credential_model_selection_required' });
  await expect(start({ connectedServices: null, modelId: offeredModel })).resolves.toMatchObject({
    modelSelection: { modelId: offeredModel }, teamCredentialModel: undefined,
    connectedServices: { v: 2, bindingsByServiceId: {} },
  });

  agentId = 'pi';
  const nativeModel = { agentTargetKey: targetKey(agentId), providerConnectionId: null, modelId: 'openai-codex/gpt-5.3-codex' } as const;
  const nativeLaunch = { modelSelection: nativeModel, teamCredentialModel: undefined };
  await expect(start({ modelSelection: nativeModel })).resolves.toMatchObject(nativeLaunch);
  withdrawn = true;
  const nativeWithUnusedShare = await start({ modelSelection: nativeModel, connectedServices: { v: 2, bindingsByServiceId: {
    [buildQualifiedPluginContributionKey(service)]: selection,
  } } });
  expect(nativeWithUnusedShare).toMatchObject(nativeLaunch);
  expect(nativeWithUnusedShare?.connectedServices).toEqual({ v: 2, bindingsByServiceId: {} });

  agentId = 'codex';
  const refusal = await start().catch(error => error);
  expect(readTeamCredentialRefusal(refusal)).toEqual({ code: 'session_team_credential_binding_rejected', reason: 'access_removed' });
  expect(readExecutionRunErrorMessage(refusal)).toBe('You no longer have access to this shared model. Choose another model.');
});
