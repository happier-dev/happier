import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { machineMetadataKeysFixture, machineRowKeysFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, McpServerCatalogRowMutationV1Schema, sealMcpServerCatalogContentV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { mcpPluginItemIdV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryRowMutationV1Schema, type PromptLibraryContentV1 } from '@happier-dev/protocol/prompts/library/promptLibrarySchemasV1';
import { pluginSkillIdV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import { beforeEach, describe, expect, it, onTestFailed, onTestFinished, vi } from 'vitest';
import { AxiosHeaders, type AxiosRequestConfig } from 'axios';
import tweetnacl from 'tweetnacl';

import { ApprovalRequestV2Schema, artifactIdScopeMatchesAccountV1, deriveAccountScopedArtifactIdV1, type ApprovalRequest, type ActionExecutorDeps } from '@happier-dev/protocol';
import { createPluginInstallationReviewFixture } from '@happier-dev/protocol/testing/pluginInstallationReviewFixture';
import { readPluginInstallApprovalPendingReview } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ArtifactBodyEnvelopeV1Schema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDaemonPluginRuntimeOwner } from '@/plugins/daemon/runtimeOwner';
import { executePluginDevLoopAction } from '@/plugins/devLoop/actions';
import { createPackedTestConnectedAccountsRuntime } from '@/plugins/daemon/packedTestConnectedAccounts';
import { createPluginReloadController } from '@/plugins/runtime/reload/controller';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createPluginRegistryStateStore } from '@/plugins/store/registry/currentState';
import { projectApprovalExecutionFailureV2 } from '@happier-dev/protocol/approvals/approvalExecutionFailure';
import { settleApprovalRequestReplayInputs } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import type { StoredCredentials } from '@/persistence';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityIntentReadActionOutputV1Schema,
  PluginAvailabilityIntentsListActionInputV1Schema, PluginAvailabilityIntentsListActionOutputV1Schema } from '@happier-dev/protocol/plugins/availability/actions';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createActionAutomationPortV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { normalizeActionExecutorThrownError, settleActionOutput } from '@happier-dev/protocol/actions/executor/resultProjection';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createDaemonApprovalExecutionOriginCurrentness, createDaemonApprovalExecutionOriginCurrentnessFromCredentials, createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { createCliActionDeps } from '../createCliActionDeps';
import { createCliActionExecutorFromCredentials } from '../createCliActionExecutorFromCredentials';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { sealAccountSettingsV2RawContent } from '@/settings/accountSettings/updateAccountSettingsV2WithRetry';
import { handlePluginsCommand } from '@/cli/commands/plugins';
import { createDaemonPluginDevelopmentReviewApprovalPublisher } from '@/plugins/daemon/developmentReviewApproval';
import { handleActionsCommand } from '@/cli/commands/actions';
import { captureConsoleJsonOutput } from '@/testkit/logger/captureOutput';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { updateSettings, writeCredentialsDataKey, writeCredentialsTokenOnly } from '@/persistence';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { getServerProfile } from '@/server/serverProfiles';
import { seedTestServerProfile } from '@/testkit/serverProfiles';
import * as daemonPublication from '@/daemon/multiDaemon';
import * as daemonHttp from '@/daemon/controlHttp';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { createTestNpmTarball } from '@/plugins/distribution/testkit/npmTarball';
import { AccountEncryptionModeResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { ExternalActionMachineBootstrapV1Schema, ExternalActionDaemonDispatchRequestSchema } from '@happier-dev/protocol/actions/externalActionApi';
import { AccountSelfProfileV1Schema } from '@happier-dev/protocol/account/profile';
import { ChangesResponseSchema } from '@happier-dev/protocol/changes';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { registerApprovalRpcHandlers } from '@/rpc/handlers/approvals';
import { registerExternalActionRpcHandler } from '@/rpc/handlers/externalAction';
import { verifyExternalActionExecutionAuthorizationCurrent } from '@/api/externalActionExecutionAuthorization';
import { fetchAccountProfile } from '@/api/accountProfile';
import { prepareInstalledRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createAccountEncryptionCurrentnessFixture, createAccountEncryptionCurrentnessRequestFixture, createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { installAxiosRequestMethodAdapter } from '@/testkit/http/axiosAdapter';
import { createExternalActionHomeProcessForTests } from '../../../../../server/sources/testkit/externalActionExecution.testkit.mjs';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';

import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createCliApprovalsArtifactStore } from './artifactStore';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

// Only the Account HTTP boundary is replaced; the real Artifact codec, header
// binding, approval parser, and lifecycle transition owner remain in the path.
const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), request: vi.fn(), defaults: {} }));
vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return { ...actual, default: { ...http, interceptors: actual.default.interceptors,
    getUri: actual.default.getUri, isAxiosError: actual.default.isAxiosError } };
});
// Process startup is outside this composed in-process daemon fixture.
vi.mock('@/daemon/ensureDaemon', () => ({ ensureDaemonRunningForSessionCommand: async () => undefined }));
vi.mock('@/configuration', () => ({ configuration: {
  apiServerUrl: 'http://plugin-approval.invalid', activeServerId: 'home-1',
  activeServerDir: '/tmp/happier-plugin-approval-test',
  settingsFile: '/tmp/happier-plugin-approval-test/settings.json',
  buildDefaultProfile: {},
  readHomeClientCertificateForUrl: () => undefined,
  organizationPolicy: { status: 'absent' },
} }));

const pendingChangeId = '00000000-0000-4000-8000-000000000051';
const rows = new Map<string, Record<string, unknown>>();
let accountMode: 'plain' | 'e2ee' = 'plain';
const machineKey = new Uint8Array(32).fill(7);
const accountToken = 'header.eyJzdWIiOiJhY2NvdW50LTEifQ.signature';
const terminalToken = `header.${Buffer.from(JSON.stringify({ sub: 'account-1', session: 'fixture-terminal' })).toString('base64url')}.signature`;
let token = accountToken;

function credentials(): StoredCredentials {
  return { token, encryption: accountMode === 'plain' ? null : {
    type: 'dataKey', publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey, machineKey,
    contentRoot: deriveAccountContentRootV2(machineKey),
  } };
}

/** The Home names itself and publishes this Account's own enrolled content key. */
function serveEnrolledAccountKey(custody = credentials(), homeId = 'srv_plugin_approval') {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ features: {},
    capabilities: { serverIdentity: { serverIdentityId: homeId } } })));
  onTestFinished(() => { vi.unstubAllGlobals(); });
  const enrolled = createAccountSealCurrentnessFixture(custody, homeId);
  const others = http.get.getMockImplementation()!;
  http.get.mockImplementation(async (url: string, config: unknown) =>
    new URL(url).pathname === '/v1/account/encryption/currentness'
      ? { status: 200, data: await enrolled } : others(url, config));
}

const mcpContribution = { mcp: { servers: [{ id: 'fixture-mcp', title: 'Fixture',
  kind: 'static', transport: { kind: 'http', url: 'https://mcp.example.test' } }] } };

function catalogWrites() {
  return http.post.mock.calls.filter(([url]) => new URL(url).pathname === MCP_SERVER_CATALOG_ROWS_ROUTE_V1);
}

function skillRuleWrites() {
  return http.post.mock.calls.filter(([url]) => new URL(url).pathname === `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/skill-rules`);
}

async function preparePluginDefaultsAccount(happyHomeDir: string, custody: StoredCredentials) {
  const serversDir = join(happyHomeDir, 'servers');
  const activeServerDir = join(serversDir, configuration.activeServerId);
  const previous = { happyHomeDir: configuration.happyHomeDir, serversDir: configuration.serversDir,
    activeServerDir: configuration.activeServerDir, privateKeyFile: configuration.privateKeyFile, settingsFile: configuration.settingsFile };
  Object.assign(configuration, { happyHomeDir, serversDir, activeServerDir, privateKeyFile: join(activeServerDir, 'access.key'),
    settingsFile: join(happyHomeDir, 'settings.json') });
  onTestFinished(() => {
    Object.assign(configuration, previous);
    resetActiveAccountSettingsSnapshotForTests();
  });
  if (custody.encryption?.type === 'dataKey') {
    await writeCredentialsDataKey({ token: custody.token, ...custody.encryption });
  } else {
    await writeCredentialsTokenOnly({ token: custody.token });
  }
  setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
    settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(custody) });

  const accountChanges = await createRequesterCurrentnessSocketHarness();
  onTestFinished(() => accountChanges.close());
  const readCurrentness = createAccountEncryptionCurrentnessRequestFixture(custody);
  const writePolicy = admitAccountWritePolicy({ mode: accountMode, accountScopedWriteV2At: null });
  const settings = sealAccountSettingsV2RawContent({ writePolicy, credentials: custody,
    raw: {}, envelopeKind: accountMode === 'plain' ? 'plain' : 'encrypted', randomBytes: length => new Uint8Array(length).fill(9) });
  const skillRulesPath = `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/skill-rules`;
  let skillRulesRevision = 1;
  let skillRules: PromptLibraryContentV1 = { t: 'plain', v: { key: 'skill-rules', value: { v: 1, rules: [] } } };
  let revision = 1;
  let content = sealMcpServerCatalogContentV1({ mode: accountMode,
    material: resolveCliAccountScopedCryptoMaterial(custody, 'exclude'),
    writePolicy,
    catalog: { v: 1, servers: [], bindings: [] } });
  const get = http.get.getMockImplementation()!;
  http.get.mockImplementation(async (url: string, ...args: unknown[]) => {
    const path = new URL(url).pathname;
    if (path === '/v1/account/encryption/currentness') {
      const { data } = await readCurrentness();
      return { status: 200, data: { ...data, settingsVersion: 1 } };
    }
    if (path === '/v2/changes') return { status: 200, data: { changes: [], nextCursor: 0 } };
    if (path === '/v2/account/settings') return { status: 200, data: { content: settings, version: 1 } };
    if (path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) return { status: 200, data: { status: 'present', revision, content } };
    if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: [
      { key: 'skill-rules', revision: skillRulesRevision, content: skillRules },
    ] } };
    return get(url, ...args);
  });
  const post = http.post.getMockImplementation()!;
  http.post.mockImplementation(async (url: string, body, ...args: unknown[]) => {
    const path = new URL(url).pathname;
    if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']) {
      const { pluginIds = [] } = PluginAvailabilityIntentsListActionInputV1Schema.parse(body);
      return { status: 200, data: PluginAvailabilityIntentsListActionOutputV1Schema.parse({
        availabilityCursor: 0, pluginIds, failedPluginIds: [],
        intentReads: pluginIds.map(pluginId => ({ pluginId, response: {
          availabilityCursor: 0, hostingCapability: { enabled: false }, intent: null, release: null,
          uiArtifacts: [], packageAssets: [], managedResources: [], managedResourcesReviewed: true,
        } })),
      }) };
    }
    if (path === skillRulesPath) {
      const mutation = PromptLibraryRowMutationV1Schema.parse(body);
      expect(mutation.expectedRevision).toBe(skillRulesRevision);
      if (!mutation.content) throw new Error('Expected a Skill rules write');
      skillRules = mutation.content;
      skillRulesRevision += 1;
      return { status: 200, data: { status: 'updated', revision: skillRulesRevision, cursor: skillRulesRevision } };
    }
    if (path !== MCP_SERVER_CATALOG_ROWS_ROUTE_V1) return post(url, body, ...args);
    const mutation = McpServerCatalogRowMutationV1Schema.parse(body);
    expect(mutation.expectedRevision).toBe(revision);
    if (!mutation.content) throw new Error('Expected an MCP catalog write');
    content = mutation.content;
    revision += 1;
    return { status: 200, data: { status: 'updated', revision, cursor: revision } };
  });
}

function expectPluginDefaultWrite(pluginId: string) {
  const writes = catalogWrites();
  expect(writes).toHaveLength(1);
  expect(writes[0]?.[1]).toMatchObject({
    content: accountMode === 'plain' ? { t: 'plain', v: { bindings: [
      { serverId: mcpPluginItemIdV1({ pluginId, localId: 'fixture-mcp' }), enabled: true, target: { t: 'allMachines' } },
    ] } } : { t: 'encrypted' },
  });
  expect(writes[0]?.[2]).toMatchObject({ headers: { Authorization: `Bearer ${token}` } });
}

function installRequest() {
  return ApprovalRequestV2Schema.parse({
    v: 2, actionId: 'plugins.install', status: 'open', summary: 'Review plugin install',
    createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'system' }, requestedSurface: 'cli',
    executionOriginV1: {
      v: 1, authority: 'account_automation', surface: 'cli', caller: { kind: 'host' },
      serverId: 'home-1', serverIdentityId: 'srv_plugin_approval', accountId: 'account-1',
      machineId: 'machine-1', target: { kind: 'machine', machineId: 'machine-1' },
      actionId: 'plugins.install', requestId: 'observer-request',
    },
    actionArgs: { kind: 'path', path: '/tmp/example' },
    preview: { pluginInstall: { pendingReview: {
      kind: 'reviewRequired', reviewKind: 'installation', pendingChangeId,
      reason: 'firstInstall', currentVersion: null, authorityExpansion: [],
      review: createPluginInstallationReviewFixture(),
    } } },
  });
}

function createStore() {
  const mode = accountMode;
  return createCliApprovalsArtifactStore({ credentials: credentials(), getAccountEncryptionMode: async () => mode });
}

function persist(body: Record<string, unknown>) {
  rows.set(String(body.id), { ...body, ownerAccountId: 'account-1', access: 'owner', encryptionMode: accountMode,
    headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
  return { status: 200, data: rows.get(String(body.id)) };
}

beforeEach(() => {
  accountMode = 'plain';
  token = accountToken;
  rows.clear();
  http.get.mockReset();
  http.post.mockReset();
  http.request.mockReset();
  http.get.mockImplementation(async (url: string) => {
    if (url.endsWith('/v1/account/encryption')) return { status: 200,
      data: AccountEncryptionModeResponseSchema.parse({ mode: accountMode, updatedAt: 0 }) };
    if (url.endsWith('/recipients')) {
      const artifactId = decodeURIComponent(url.split('/').at(-3)!);
      const artifact = rows.get(artifactId)!;
      return { status: 200, data: { artifactId, ownerAccountId: artifact.ownerAccountId, access: artifact.access,
        encryptionMode: artifact.encryptionMode, dataEncryptionKey: artifact.dataEncryptionKey,
        callerDataEncryptionKey: artifact.dataEncryptionKey, recipients: [] } };
    }
    const id = url.split('/').at(-1)!;
    return { status: rows.has(id) ? 200 : 404, data: rows.get(id) };
  });
  http.post.mockImplementation(async (url: string, body: Record<string, unknown>) => {
    if (url.endsWith('/v1/plugins/availability/intents/read')) {
      return { status: 200, data: PluginAvailabilityIntentReadActionOutputV1Schema.parse({
        availabilityCursor: 0, hostingCapability: { enabled: false }, intent: null, release: null,
        uiArtifacts: [], packageAssets: [], managedResources: [], managedResourcesReviewed: true,
      }) };
    }
    if (url.endsWith('/v1/artifacts/read')) return artifactReadResponse(body, id => rows.get(id) ?? null);
    if (url.endsWith('/v1/artifacts')) {
      if (!artifactIdScopeMatchesAccountV1({ artifactId: String(body.id), accountId: 'account-1', idScope: body.idScope }))
        return { status: 400, data: { error: 'Invalid parameters' } };
      if (rows.has(String(body.id))) return { status: 409, data: { error: 'conflict' } };
      return persist(body);
    }
    const id = url.split('/').at(-1)!;
    const row = rows.get(id)!;
    rows.set(id, { ...row, header: body.header, body: body.body,
      headerVersion: Number(row.headerVersion) + 1, bodyVersion: Number(row.bodyVersion) + 1 });
    return { status: 200, data: { success: true,
      headerVersion: Number(row.headerVersion) + 1, bodyVersion: Number(row.bodyVersion) + 1 } };
  });
});

describe('plugin install approval Artifact rejoin', () => {
  it('retains the first Before-check Run when another install request rejoins the open approval', async () => {
    const request = installRequest();
    const store = createStore();
    const runs: string[] = [];
    const selected = { automationId: 'install-check', triggerId: 'before', triggerRevision: 1,
      workflowId: 'install-check-workflow', workflowRevision: 1, ownerAccountId: 'account-1',
      actionIds: ['plugins.install'], phase: 'before', mode: 'wait', onFailure: 'ask' } as const;
    const port = createActionAutomationPortV1({ accountId: 'account-1',
      seed: async () => ({ v: 1, rows: [selected] }),
      // Home's Workflow admission is the Run boundary. Each admission returns a different Run.
      start: async () => {
        const runId = `run-${runs.length + 1}`;
        runs.push(runId);
        return { runs: [{ automationId: selected.automationId, triggerId: selected.triggerId, runId }], notices: [] };
      },
      settle: async () => {},
    });
    onTestFinished(() => port.dispose());
    const executor = createActionExecutor({
      ...store,
      // The daemon supplies its retained candidate and owns the install itself.
      pluginsDevLoopAction: async () => { throw new Error('Install must wait for the override'); },
      buildApprovalPreview: async () => request.preview,
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'plugins.install': ['cli'] } }),
      actionAutomations: { ...port, wait: async () => ({ state: 'failed' }) },
    });
    const context = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
      serverId: 'home-1', serverIdentityId: 'srv_plugin_approval', runtimeAccountId: 'account-1',
      externalActionTarget: { kind: 'machine', machineId: 'machine-1' } } as const;
    const invoke = (actionRequestId: string) => executor.execute('plugins.install',
      { kind: 'path', path: '/tmp/example', machineId: 'machine-1' }, { ...context, actionRequestId });
    const first = await invoke('initial-install');
    expect(first, JSON.stringify(first)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    if (!first.ok) throw new Error('The install did not enter review');
    const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(first.result);
    expect(await store.approvalsGet({ artifactId, serverId: 'home-1' })).toMatchObject({ status: 'open', automaticChecks: { phase: 'override',
      results: [{ runId: 'run-1', outcome: 'failed' }] } });
    const repeated = await invoke('retry-install');
    expect(repeated, JSON.stringify(repeated)).toMatchObject({ ok: true, result: { artifactId } });
    expect(runs).toEqual(['run-1']);
    expect(await store.approvalsGet({ artifactId, serverId: 'home-1' })).toMatchObject({ status: 'open', automaticChecks: { phase: 'override',
      results: [{ runId: 'run-1', outcome: 'failed' }] } });
  });

  it('uses the acknowledged plugin approval create without reading its own write', async () => {
    const store = createStore();
    const request = installRequest();
    const created = await store.approvalsCreate({ request, serverId: 'home-1' });
    expect(created.request).toEqual(request);
    // Two absence lookups cover the Account-scoped identity and retained legacy identity.
    expect(http.get.mock.calls.filter(([url]) => /\/v1\/artifacts\/[^/]+$/.test(String(url)))).toHaveLength(2);
    expect(await store.approvalsGet(created)).toEqual(request);
    expect(rows.size).toBe(1);
  });


  it('decides a Machine plugin install without adding an index subject to the matched header', async () => {
    token = terminalToken;
    const root = await mkdtemp(join(await realpath(tmpdir()), 'happier-plugin-approval-decide-'));
    const happyHomeDir = join(root, 'home');
    const pluginArchive = join(root, 'plugin.tgz');
    const pluginId = 'acme.approval-decide';
    const origin = { machineId: 'machine-1', serverIdentityId: 'srv_plugin_approval' };
    const serverId = 'home-1';
    const serverApiUrl = 'http://plugin-approval.invalid';
    const store = createStore();
    const reloadController = createPluginReloadController({ happyHomeDir });
    const owner = createDaemonPluginRuntimeOwner({
      happyHomeDir, reloadController, approvalStore: store, staleCandidateCleanup: 'disabled',
      connectedAccounts: createPackedTestConnectedAccountsRuntime({ happyHomeDir, pluginId }).owner,
      managedResourcePreflight: { credentials: credentials(), serverUrl: serverApiUrl,
        homeId: origin.serverIdentityId, controller: { machineId: origin.machineId, installationId: 'installation-1' } },
      resolveCurrentMachineExecutionOriginContext: async () => origin,
    });
    try {
      await preparePluginDefaultsAccount(happyHomeDir, credentials());
      await writeFile(pluginArchive, await createTestNpmTarball([
        { name: 'package/package.json', body: JSON.stringify({ name: '@acme/approval-decide', version: '1.0.0', keywords: ['happier-plugin'],
          files: ['.happier-plugin', 'skills'], happier: { manifest: '.happier-plugin/plugin.json' } }) },
        { name: 'package/.happier-plugin/plugin.json', body: JSON.stringify(createPluginManifestV2Fixture({
          id: pluginId, entrypoints: undefined, engines: undefined,
          contributes: { ...mcpContribution, skills: [{ id: 'fixture', directory: 'skills/fixture' }] },
        })) },
        { name: 'package/skills/fixture/SKILL.md', body: '---\nname: fixture\ndescription: Check a fixture\n---\nCheck the fixture.' },
      ]));
      const candidate = await owner.changeService.requestPluginChange(
        { kind: 'installArchive', locator: pluginArchive }, { retainReview: true });
      if (candidate.kind !== 'reviewRequired') throw new Error(JSON.stringify(candidate));
      const created = await store.approvalsCreate({ serverId, request: ApprovalRequestV2Schema.parse({
        ...installRequest(), actionArgs: { kind: 'archive', path: pluginArchive },
        preview: { pluginInstall: { pendingReview: candidate } },
      }) });
      expect(await store.approvalsGet(created)).toMatchObject({ status: 'open' });

      const daemonExecutor = createActionExecutor({
        ...createCliActionDeps({ token, credentials: credentials(), sessionId: 'cli-global', mode: 'plain', ctx: null,
          serverId, serverHttpBaseUrl: serverApiUrl, happyHomeDir, pluginChangeService: owner.changeService }),
        ...createStore(),
        isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentness({
          accountId: 'account-1', ...origin, serverId,
          resolveCurrentMachineExecutionOriginContext: async () => origin,
          resolveTarget: createDaemonExternalActionTargetResolver({ credentials: credentials() }),
          isAccountCurrent: async () => true, listAccountApiTokens: async () => ({ tokens: [] }),
        }),
      });
      const { RpcHandlerManager } = await import('@/api/rpc/RpcHandlerManager');
      const { registerApprovalRpcHandlers } = await import('@/rpc/handlers/approvals');
      const installationId = 'installation-1';
      const rpc = new RpcHandlerManager({ scopePrefix: origin.machineId, localMachineId: origin.machineId,
        encryptionMode: 'plain', logger: () => {}, authorizeRequest: (rpcRequest, source) =>
          authorizeMachineRpcRequest(rpcRequest, { machineId: origin.machineId,
            resolveCustodianAccountId: async () => 'account-1', resolveInstallationId: () => installationId,
            verifyMachineAdmission: async () => { throw new Error('Expected authenticated Home ingress'); },
          }, source) });
      registerApprovalRpcHandlers({ rpcHandlerManager: rpc, actionExecutor: daemonExecutor });
      let approvedHeader: Readonly<Record<string, unknown>> | undefined;
      const artifacts = createAccountArtifactStore({ credentials: credentials(), getAccountEncryptionMode: async () => 'plain' });
      const replay = vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async ({ machineId, method, request }) => {
        expect(machineId).toBe(origin.machineId);
        expect(method).toBe(RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED);
        expect(request).toEqual({ artifactId: created.artifactId });
        // The receiving daemon can predate Plugin Machine indexing. Its strict
        // subject binding expects this field to be absent on built-in installs.
        approvedHeader = (await artifacts.read(created.artifactId, { prepareRecipients: false }))?.header;
        const replayFrom = (actorAccountId: string) => rpc.handleRequest({ method: `${origin.machineId}:${method}`,
          params: request, callerAuthority: 'present_user', machineAdmission: { actorAccountId, custodianAccountId: 'account-1',
            machineId, installationId, role: 'manage', encryptionMode: 'plain' },
        }, undefined, 'authenticated_home_socket');
        expect(await replayFrom('another-account')).toMatchObject({
          ok: false, effectAttempted: false, errorCode: 'requester_account_material_unavailable',
        });
        expect(catalogWrites()).toHaveLength(0);
        expect(skillRuleWrites()).toHaveLength(0);
        return replayFrom('account-1');
      });
      try {
        const executor = createCliActionExecutorFromCredentials({ credentials: { ...credentials(),
          token: `header.${Buffer.from(JSON.stringify({ sub: 'account-1', tokenEpoch: 1,
            provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`,
          credentialProvenance: 'stored_session' }, serverId, serverApiUrl, serverIdentityId: origin.serverIdentityId });
        const result = await executor.execute('approval.request.decide', { artifactId: created.artifactId, decision: 'approve' },
          { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId, serverIdentityId: origin.serverIdentityId, runtimeAccountId: 'account-1', actionRequestId: 'decide-plugin-install' });
        expect(approvedHeader).toMatchObject({ approvalStatus: 'approved' });
        expect(approvedHeader).not.toHaveProperty('approvalSubjectKey');
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'executed' } });
      } finally {
        replay.mockRestore();
      }
      expect(await store.approvalsGet(created)).toMatchObject({ status: 'executed' });
      expect((await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins[pluginId]?.install.manifestVersion).toBe('1.0.0');
      expectPluginDefaultWrite(pluginId);
      const skillWrites = skillRuleWrites();
      expect(skillWrites).toHaveLength(1);
      expect(skillWrites[0]?.[1]).toMatchObject({ content: { t: 'plain', v: { key: 'skill-rules', value: { v: 1, rules: [
          expect.objectContaining({ skillId: pluginSkillIdV1({ pluginId, localId: 'fixture' }) }),
      ] } } } });
    } finally {
      await owner.changeService.shutdown();
      await reloadController.shutdown();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('replays a retained plugin install at its daemon without requiring a second admission', async () => {
    const store = createStore();
    const created = await store.approvalsCreate({ request: installRequest(), serverId: 'home-1' });
    // The remote Machine RPC is the boundary; Artifact custody and the CLI
    // approval executor retain their real parsing, decision and replay path.
    const replay = vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async params => {
      expect(params.machineId).toBe('machine-1');
      expect(params.method).toBe(RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED);
      expect(params.request).toEqual({ artifactId: created.artifactId });
      return { ok: false, errorCode: 'plugin_change_expired', error: 'plugin_change_expired', effectAttempted: false };
    });
    try {
      const executor = createCliActionExecutorFromCredentials({ credentials: { ...credentials(),
        token: `header.${Buffer.from(JSON.stringify({ sub: 'account-1', tokenEpoch: 1,
          provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`,
        credentialProvenance: 'stored_session' }, serverId: 'home-1',
        serverApiUrl: 'http://plugin-approval.invalid', serverIdentityId: 'srv_plugin_approval' });
      const result = await executor.execute('approval.request.decide', { artifactId: created.artifactId, decision: 'approve' },
        { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
          serverId: 'home-1', serverIdentityId: 'srv_plugin_approval', runtimeAccountId: 'account-1', actionRequestId: 'decide-retained' });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'failed',
        execution: { ok: false, errorCode: 'plugin_change_expired' } } });
      expect(replay).toHaveBeenCalledTimes(1);
      expect(await store.approvalsGet({ artifactId: created.artifactId, serverId: 'home-1' }))
        .toMatchObject({ status: 'failed', execution: { errorCode: 'plugin_change_expired' } });
    } finally { replay.mockRestore(); }
  });


  it.each(['same-access', 'same-access-asked', 'approve', 'changed-review', 'added-access-not-asked', 'unmatched-confirmation'] as const)('asks about an installed update only for added access or a saved Ask: %s', async outcome => {
    const addsAccess = outcome !== 'same-access' && outcome !== 'same-access-asked';
    const root = await mkdtemp(join(tmpdir(), 'happier-installed-update-confirmation-'));
    const happyHomeDir = join(root, 'home');
    const source = join(root, 'plugin.tgz');
    const pluginId = 'acme.confirmed-update';
    const store = createStore();
    await mkdir(happyHomeDir, { recursive: true });
    const writeCandidate = async (version: string) => writeFile(source, await createTestNpmTarball([
      { name: 'package/package.json', body: JSON.stringify({ name: '@acme/confirmed-update', version,
        keywords: ['happier-plugin'], files: ['.happier-plugin'], happier: { manifest: '.happier-plugin/plugin.json' } }) },
      { name: 'package/.happier-plugin/plugin.json', body: JSON.stringify(createPluginManifestV2Fixture({
        id: pluginId, version, entrypoints: undefined, engines: undefined,
        ...(addsAccess && version !== '1.0.0' ? { hostAccess: { optional: [], required: [{ id: 'project-sessions',
          capability: 'sessions', reason: 'Read project sessions', scope: { access: ['read'], projectIds: ['project-a'] } }] } } : {}),
      })) },
    ]));
    const reloadController = createPluginReloadController({ happyHomeDir });
    const owner = createDaemonPluginRuntimeOwner({ happyHomeDir, reloadController, staleCandidateCleanup: 'disabled',
      approvalStore: store,
      connectedAccounts: createPackedTestConnectedAccountsRuntime({ happyHomeDir, pluginId }).owner,
      managedResourcePreflight: { credentials: credentials(), serverUrl: 'http://plugin-approval.invalid',
        homeId: 'srv_plugin_approval', controller: { machineId: 'machine-1', installationId: 'installation-1' } },
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine-1', serverIdentityId: 'srv_plugin_approval' }),
    });
    const app = createDaemonControlApp({ machineId: 'machine-1', controlToken: 'test-control',
      getChildren: () => [], stopSession: async () => { throw new Error('Unexpected stop'); },
      spawnSession: async () => { throw new Error('Unexpected spawn'); }, requestShutdown: () => {},
      onHappySessionWebhook: () => {}, pluginChangeService: owner.changeService });
    // Substitute local HTTP only; the daemon routes and change owner stay real.
    const control = vi.spyOn(daemonHttp, 'daemonPost').mockImplementation(async (path, body) => {
      const response = await app.inject({ method: 'POST', url: path,
        headers: { 'x-happier-daemon-token': 'test-control' }, ...(body == null ? {} : { payload: body }) });
      return response.json();
    });
    try {
      await writeCandidate('1.0.0');
      const initial = await owner.changeService.requestPluginChange({ kind: 'installArchive', locator: source });
      if (initial.kind !== 'reviewRequired') throw new Error(JSON.stringify(initial));
      expect(await owner.changeService.decidePluginChange({ pendingChangeId: initial.pendingChangeId, decision: 'installAndTrust' }))
        .toMatchObject({ kind: 'committed' });
      await writeCandidate('1.1.0');
      const prepareOnComputer = vi.fn(owner.changeService.requestPluginChange);
      const deps = createCliActionDeps({ token, credentials: credentials(), sessionId: 'cli-global', mode: 'plain', ctx: null,
        serverId: 'home-1', serverHttpBaseUrl: 'http://plugin-approval.invalid', happyHomeDir,
        pluginChangeService: { ...owner.changeService, requestPluginChange: prepareOnComputer } });
      const executor = createActionExecutor({ ...deps, ...store });
      const input = { machineId: 'machine-1', source: { kind: 'installed', pluginId } };
      const context = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const },
        serverId: 'home-1', serverIdentityId: 'srv_plugin_approval', runtimeAccountId: 'account-1',
        actionRequestId: 'installed-update', interactivePresentation: 'unavailable' as const,
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
          ...(outcome === 'same-access-asked' ? { actions: { 'plugins.install': { approvalRequiredSurfaces: ['ui'] } } } : {}),
          ...(outcome === 'added-access-not-asked' ? { approvalWaivedSurfaces: { 'plugins.install': ['ui'] } } : {}) }) };
      const review = await executor.execute('plugins.install', input, context);
      if (outcome === 'same-access' || outcome === 'added-access-not-asked') {
        expect(review, JSON.stringify(review)).toMatchObject({ ok: true, result: { ok: true, outcome: 'applied' } });
        expect((await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins[pluginId]?.install.manifestVersion).toBe('1.1.0');
        expect(await owner.changeService.listPendingPluginChanges()).toEqual({ changes: [] });
        return;
      }
      expect(review, JSON.stringify(review)).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
      if (review.ok || !review.details || typeof review.details !== 'object'
        || !('reviewDigest' in review.details) || typeof review.details.reviewDigest !== 'string') throw new Error(JSON.stringify(review));
      expect((await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins[pluginId]?.install.manifestVersion).toBe('1.0.0');
      expect(prepareOnComputer).toHaveBeenCalledTimes(1);
      prepareOnComputer.mockClear();
      const confirmed = await executor.execute('plugins.install', input, { ...context,
        presentUserConfirmation: { actionId: 'plugins.install', accountId: 'account-1', serverId: 'srv_plugin_approval',
          requestId: outcome === 'unmatched-confirmation' ? 'another-request' : context.actionRequestId,
          inputDigest: computeActionInputApprovalDigestV1('plugins.install', input),
          reviewDigest: outcome !== 'changed-review' ? review.details.reviewDigest : '0'.repeat(64) },
      });
      if (outcome !== 'unmatched-confirmation') expect(prepareOnComputer).toHaveBeenCalledTimes(1);
      if (outcome === 'same-access-asked' || outcome === 'approve') {
        expect(confirmed, JSON.stringify(confirmed)).toMatchObject({ ok: true, result: { ok: true, outcome: 'applied' } });
        expect((await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins[pluginId]?.install.manifestVersion).toBe('1.1.0');
        expect(await owner.changeService.listPendingPluginChanges()).toEqual({ changes: [] });
      } else {
        expect(confirmed, JSON.stringify(confirmed)).toMatchObject({ ok: false, errorCode: 'action_interactive_review_required' });
        expect((await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins[pluginId]?.install.manifestVersion).toBe('1.0.0');
        const pending = await owner.changeService.listPendingPluginChanges();
        expect(pending.changes).toHaveLength(1);
      }
    } finally {
      control.mockRestore();
      await app.close();
      await owner.changeService.shutdown();
      await reloadController.shutdown();
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(['plain', 'e2ee'] as const)('reads persisted %s mode for cold install approval without a supplied mode', async mode => {
    accountMode = mode;
    if (mode === 'e2ee') serveEnrolledAccountKey();
    const store = createCliApprovalsArtifactStore({ credentials: credentials() });
    const created = await store.approvalsCreate({ request: installRequest(), serverId: 'home-1' });
    expect(await store.approvalsGet({ artifactId: created.artifactId, serverId: 'home-1' }))
      .toMatchObject({ actionId: 'plugins.install', status: 'open' });
    expect(rows.get(created.artifactId)).toMatchObject({ encryptionMode: mode });
  });

  it.each([401, 503, 'ECONNREFUSED'] as const)('retains Account mode read failure %s instead of diagnosing missing mode', async failure => {
    accountMode = 'e2ee';
    const store = createCliApprovalsArtifactStore({ credentials: credentials() });
    const originalGet = http.get.getMockImplementation()!;
    http.get.mockImplementation(async (...args) => {
      if (String(args[0]).endsWith('/v1/account/encryption')) {
        if (typeof failure === 'string') throw Object.assign(new Error('Connection refused'), { code: failure });
        return { status: failure, data: { error: 'unavailable' } };
      }
      return originalGet(...args);
    });
    await expect(store.approvalsCreate({ request: installRequest(), serverId: 'home-1' }))
      .rejects.toMatchObject(typeof failure === 'string' ? { code: failure } : { response: { status: failure } });
    expect(rows.size).toBe(0);
  });

  it.each(['archive', 'path', 'cold-dev', 'typed-dev'] as const)('installs %s from a saved Home through daemon review and one approval without a Machine flag', async (entry) => {
    const development = entry === 'cold-dev' || entry === 'typed-dev';
    const settingsVersion = development ? 1 : 2;
    accountMode = development ? 'e2ee' : 'plain';
    const root = await mkdtemp(join(tmpdir(), 'happier-saved-home-install-'));
    const happyHomeDir = join(root, 'home');
    const source = join(root, entry === 'archive' ? 'plugin.tgz' : entry === 'path' ? 'plugin' : 'plugin.mjs');
    const publicationErrors: Array<{ code?: string; branch?: string }> = [];
    const homeActions: Array<{ path: string; status?: number; error?: string }> = [];
    const controlPaths: string[] = [];
    const settingsLog = vi.spyOn(logger, 'infoFile');
    let settingsScopeRefusals: string[] = [];
    onTestFinished(() => {
      // The CLI envelope omits the Settings owner's internal refusal branch.
      settingsScopeRefusals = settingsLog.mock.calls.flatMap(([message, details]) =>
        message === '[accountSettings] Scope refused' && details && typeof details === 'object'
          && 'branch' in details && typeof details.branch === 'string' ? [details.branch] : []);
      settingsLog.mockRestore();
    });
    onTestFailed(() => console.info({ settingsScopeRefusals, publicationErrors, homeActions, controlPaths, approvals: rows.size }));
    let publications = 0;
    const pluginId = 'acme.saved-home-review';
    await mkdir(happyHomeDir, { recursive: true });
    if (entry === 'archive') await writeFile(source, await createTestNpmTarball([
      { name: 'package/package.json', body: JSON.stringify({ name: '@acme/saved-home-review', version: '1.0.0',
        keywords: ['happier-plugin'], files: ['.happier-plugin'], happier: { manifest: '.happier-plugin/plugin.json' } }) },
      { name: 'package/.happier-plugin/plugin.json', body: JSON.stringify(createPluginManifestV2Fixture({
        id: pluginId, version: '1.0.0', entrypoints: undefined, engines: undefined,
      })) },
    ]));
    if (entry === 'path') {
      await mkdir(join(source, '.happier-plugin'), { recursive: true });
      await writeFile(join(source, '.happier-plugin', 'plugin.json'), JSON.stringify(createPluginManifestV2Fixture({
        id: pluginId, entrypoints: undefined, engines: undefined,
      })));
    }
    if (development) {
      const manifest = createPluginManifestV2Fixture({ id: pluginId, version: '1.0.0', engines: undefined,
        entrypoints: undefined,
        ...(entry === 'typed-dev' ? {} : { hostAccess: { required: [{ id: 'ledger-api', capability: 'connectedAccounts', reason: 'Read reviewed ledger',
          scope: { serviceRefs: ['ledger-account'], operations: ['use'] } }], optional: [] },
        contributes: { connectedAccountDescriptors: [{ id: 'ledger-account', title: 'Ledger fixture', authentication: {
          defaultModeId: 'fixture', modes: [{ id: 'fixture', kind: 'manual', title: 'Fixture', outcomeReconciliation: 'none',
            fields: [{ id: 'key', title: 'Fixture key', schema: { type: 'string' }, secret: true }] }],
        } }] } }),
      });
      const activate = entry === 'cold-dev' ? `
        export function activate(api) {
          api.connectedAccounts.register('ledger-account', {
            authentication: { modes: { fixture: { kind: 'manual', async complete() { return { status: 'connected' }; } } } },
            async refresh() { return { status: 'connected' }; },
            async revoke() { return { status: 'remoteUnsupported' }; },
            async status() { return { status: 'connected' }; },
            async materialize() { return { kind: 'environment', env: {} }; },
          });
        }` : 'export function activate() {}';
      await writeFile(source, `export const manifest = ${JSON.stringify(manifest)};\n${activate}\n`);
    }
    const origin = { machineId: 'machine-1', serverIdentityId: 'srv_saved_home' };
    const installationIdentityFile = join(root, 'installation.json');
    const installation = await readOrCreateInstallationIdentity(installationIdentityFile);
    const encryption = accountMode === 'e2ee' ? {
      type: 'dataKey' as const, machineKey,
      publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey,
      contentRoot: deriveAccountContentRootV2(machineKey),
    } : null;
    const installationMlDsa65PublicKey = Buffer.from(readInstallationMlDsa65PublicKey(installation), 'base64url');
    const installationKeys = machineRowKeysFixture(installation, installation.installationId);
    const machineContentKey = new Uint8Array(32).fill(13);
    const machineContent = {
      metadata: createMachineContentCodec(encryption ? {
        encryptionKey: machineContentKey, encryptionVariant: 'dataKey',
      } : { encryptionMode: 'plain' }).encodeStored({
        host: 'Saved Home receiver', platform: process.platform, happyCliVersion: 'test',
        homeDir: root, happyHomeDir, ...machineMetadataKeysFixture(readInstallationMlDsa65PublicKey(installation)),
      }),
      dataEncryptionKey: encryption?.type === 'dataKey' ? Buffer.from(sealEncryptedDataKeyEnvelopeV1({
        purpose: 'machine',
        suite: 'legacy',
        dataKey: machineContentKey, recipientPublicKey: encryption.publicKey,
        randomBytes: length => new Uint8Array(length).fill(9),
      })).toString('base64') : MACHINE_PLAIN_DATA_KEY_MARKER,
    };
    const admissionBoundary = {
      machineId: origin.machineId,
      resolveCustodianAccountId: async () => 'account-1',
      resolveInstallationId: () => installation.installationId,
      verifyMachineAdmission: async () => {
        throw new Error('The installed receiver must consume the Home-issued Action admission');
      },
    };
    const rpc = new RpcHandlerManager({ scopePrefix: origin.machineId,
      localMachineId: origin.machineId, encryptionMode: 'plain',
      authorizeRequest: (request, source) => authorizeMachineRpcRequest(request, admissionBoundary, source) });
    const home = await createExternalActionHomeProcessForTests({
      ...origin, accountId: 'account-1', accountEncryptionMode: accountMode,
      // This command includes the person's --yes decision. The real issuer,
      // rather than a schema-shaped terminal grant, supplies that authority.
      ...(entry === 'cold-dev' ? {} : { authentication: 'present_user' as const }),
      installationId: installation.installationId, installationMlDsa65PublicKey, machineStoredContent: machineContent,
      dispatch: async (packet, { signal }) => {
        const request = ExternalActionDaemonDispatchRequestSchema.parse(packet.params);
        expect(request.executionAuthorization?.binding.accountEncryptionMode).toBe(accountMode);
        expect(request.envelope.v).toBe(encryption ? 2 : 1);
        return rpc.handleRequest({ ...packet, signal }, undefined, 'authenticated_home_socket');
      },
    });
    onTestFinished(() => home.close());
    const storedCredentials: StoredCredentials = { token: home.token, encryption, credentialProvenance: 'stored_session' };
    if (encryption) serveEnrolledAccountKey(storedCredentials, origin.serverIdentityId);
    const store = createCliApprovalsArtifactStore({ credentials: storedCredentials, getAccountEncryptionMode: async () => accountMode });
    const reloadController = createPluginReloadController({ happyHomeDir });
    const previousConfiguration = { happyHomeDir: configuration.happyHomeDir,
      settingsFile: configuration.settingsFile, serversDir: configuration.serversDir,
      activeServerDir: configuration.activeServerDir, installationIdentityFile: configuration.installationIdentityFile };
    const serversDir = join(happyHomeDir, 'servers');
    Object.assign(configuration, { happyHomeDir, settingsFile: join(happyHomeDir, 'settings.json'),
      serversDir, activeServerDir: join(serversDir, configuration.activeServerId), installationIdentityFile });
    onTestFinished(installAxiosRequestMethodAdapter());
    const accountChanges = await createRequesterCurrentnessSocketHarness();
    const canonical = await seedTestServerProfile({ id: 'env-home', homeId: origin.serverIdentityId,
      serverUrl: 'https://plugin-approval.invalid' });
    await updateSettings(settings => ({ ...settings, servers: { ...settings.servers, 'home-1': {
      id: 'home-1', name: 'Saved Home', serverUrl: canonical.serverUrl,
      localServerUrl: 'http://plugin-approval.invalid', webappUrl: canonical.serverUrl, createdAt: 1, updatedAt: 1,
    } } }));
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ features: {},
      capabilities: { serverIdentity: { serverIdentityId: origin.serverIdentityId } },
      homeConnectionDescriptor: canonical.homeConnectionDescriptor })));
    const owner = createDaemonPluginRuntimeOwner({ happyHomeDir, reloadController, staleCandidateCleanup: 'disabled',
      approvalStore: store, connectedAccounts: createPackedTestConnectedAccountsRuntime({ happyHomeDir, pluginId }).owner,
      readDaemonRights: () => ({ freshness: 'current', observation: { version: 1, observedAt: 1, daemonUid: 1000,
        daemonUsername: 'happier', daemonIdentity: 'nonRoot', rootEquivalentGroups: [], groupMembership: { state: 'current' },
        passwordlessSudoToRoot: 'denied', managedDropIn: 'absent', tailscaledOperator: { authorization: 'denied' } } }),
      managedResourcePreflight: { credentials: storedCredentials, serverUrl: 'http://plugin-approval.invalid',
        homeId: origin.serverIdentityId, controller: { machineId: origin.machineId, installationId: installation.installationId } },
      resolveCurrentMachineExecutionOriginContext: async () => origin,
      ...(development ? { publishDevelopmentReview: async (input: Parameters<ReturnType<typeof createDaemonPluginDevelopmentReviewApprovalPublisher>>[0]) => {
        try {
          await createDaemonPluginDevelopmentReviewApprovalPublisher({ credentials: storedCredentials, happyHomeDir, serverId: 'home-1',
            resolveCurrentMachineExecutionOriginContext: async () => origin })(input);
          publications += 1;
        } catch (error) {
          if (error && typeof error === 'object') {
            publicationErrors.push({
              code: 'code' in error && typeof error.code === 'string' ? error.code : undefined,
              branch: 'branch' in error && typeof error.branch === 'string' ? error.branch : undefined,
            });
          } else {
            publicationErrors.push({});
          }
          throw error;
        }
      } } : {}) });
    const isApprovalExecutionOriginCurrent = createDaemonApprovalExecutionOriginCurrentnessFromCredentials({
      credentials: storedCredentials, machineId: origin.machineId, serverId: 'home-1',
      serverApiUrl: 'http://plugin-approval.invalid', resolveCurrentMachineExecutionOriginContext: async () => origin,
    });
    if (!isApprovalExecutionOriginCurrent) throw new Error('Missing installed approval currentness owner');
    const replayExecutor = createActionExecutor({ ...createCliActionDeps({ token: storedCredentials.token,
      credentials: storedCredentials, sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: 'home-1',
      serverHttpBaseUrl: 'http://plugin-approval.invalid', happyHomeDir, pluginChangeService: owner.changeService }), ...store,
      isApprovalExecutionOriginCurrent });
    const daemonExecutor = createCliActionExecutorFromCredentials({ credentials: storedCredentials,
      serverId: 'home-1', serverApiUrl: 'http://plugin-approval.invalid', serverIdentityId: origin.serverIdentityId,
      happyHomeDir, pluginChangeService: owner.changeService,
      isApprovalExecutionOriginCurrent,
      pluginActionExecutionOwner: 'current_process' });
    registerExternalActionRpcHandler(rpc, {
      receivingCustody: testAccountActionCustody,
      machineId: origin.machineId, currentServerId: 'home-1', currentServerHttpBaseUrl: 'http://plugin-approval.invalid',
      resolveAccountId: async signal => (await fetchAccountProfile({ token: storedCredentials.token,
        projection: 'self', ...(signal ? { signal } : {}) })).id,
      resolveInstallationId: () => installation.installationId,
      verifyExecutionAuthorization: request => verifyExternalActionExecutionAuthorizationCurrent({ ...request,
        privateKey: installation.privateKey, installationId: installation.installationId,
        serverHttpBaseUrl: 'http://plugin-approval.invalid' }),
      resolveTarget: createDaemonExternalActionTargetResolver({ credentials: storedCredentials }),
      resolveEncryption: async () => encryption?.type === 'dataKey'
        ? { serverIdentityId: origin.serverIdentityId, material: encryption } : null,
      executor: daemonExecutor, externalActionMachineRequestPrivateKey: installation.privateKey,
      resolvePluginExecutionOriginContext: async () => origin,
      prepareRequesterAccountContext: async request => {
        const prepared = await prepareInstalledRequesterAccountActionContext({ ...request,
          ownCredentials: storedCredentials, purpose: request.purpose ?? { kind: 'external_action' },
          machineId: origin.machineId, serverId: 'home-1', serverHttpBaseUrl: 'http://plugin-approval.invalid',
          resolveCurrentMachineExecutionOriginContext: async () => origin,
          createExecutor: (admitted, receivingInstallation) => createCliActionExecutorFromCredentials({
            credentials: admitted.credentials, admittedAccountEncryptionMode: admitted.accountEncryptionCurrentness.mode,
            savedSecretOperationContext: admitted.savedSecretOperationContext,
            serverId: 'home-1', serverApiUrl: 'http://plugin-approval.invalid', serverIdentityId: origin.serverIdentityId,
            machineId: origin.machineId, happyHomeDir, pluginChangeService: owner.changeService,
            externalActionMachineRequestPrivateKey: receivingInstallation.privateKey,
            externalActionMachineInstallationId: receivingInstallation.installationId,
            isApprovalExecutionOriginCurrent, pluginActionExecutionOwner: 'current_process',
            actionsSettingsProvider: createActionSettingsProvider({
              getAccountSettings: () => admitted.accountSettingsContext!.settings,
            }),
          }),
        });
        if (entry === 'archive') {
          expect(prepared?.invocation).toMatchObject({ surface: 'cli', authority: 'present_user', caller: { kind: 'host' } });
        }
        return prepared;
      },
    });
    registerApprovalRpcHandlers({ rpcHandlerManager: rpc, actionExecutor: daemonExecutor });
    // Retained plugin reviews use the exact-Machine approval RPC for the
    // decision. The Home process fixture relays original Actions only.
    const replay = vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async request => {
      expect(request).toMatchObject({ machineId: origin.machineId, method: RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED });
      return rpc.handleRequest({ method: `${request.machineId}:${request.method}`, params: request.request,
        callerAuthority: 'present_user', machineAdmission: { actorAccountId: 'account-1', custodianAccountId: 'account-1',
          machineId: origin.machineId, installationId: installation.installationId, role: 'manage', encryptionMode: accountMode },
        ...(request.signal ? { signal: request.signal } : {}) }, undefined, 'authenticated_home_socket');
    });
    onTestFinished(() => { replay.mockRestore(); });
    // OS publication and local HTTP are the process boundaries. Keep CLI routing,
    // daemon ingress, candidate preparation, Artifact custody and execution real.
    const publication = vi.spyOn(daemonPublication, 'resolveLiveDaemonControlTargetForServer').mockImplementation(async serverId =>
      serverId === 'home-1' ? { pid: process.pid, httpPort: 1, controlToken: 'test-control',
        machineId: origin.machineId, accountId: 'account-1' } : null);
    const app = createDaemonControlApp({ machineId: origin.machineId, controlToken: 'test-control',
      getChildren: () => [], stopSession: async () => { throw new Error('Unexpected stop'); }, spawnSession: async () => { throw new Error('Unexpected spawn'); },
      requestShutdown: () => {}, onHappySessionWebhook: () => {}, pluginChangeService: owner.changeService,
      externalActionApi: { receivingCustody: testAccountActionCustody, currentServerId: 'home-1', currentAccountId: 'account-1', executor: daemonExecutor,
        resolveTarget: createDaemonExternalActionTargetResolver({ credentials: storedCredentials }),
        resolvePluginExecutionOriginContext: async () => origin, resolveInstallationId: () => installation.installationId,
        verifyPat: async () => { throw new Error('Unexpected PAT'); } } });
    const control = vi.spyOn(daemonHttp, 'daemonPost').mockImplementation(async (path, body) => {
      controlPaths.push(path);
      const response = await app.inject({ method: 'POST', url: path,
        headers: { 'x-happier-daemon-token': 'test-control' }, ...(body == null ? {} : { payload: body }) });
      return response.json();
    });
    const accountGet = http.get.getMockImplementation()!;
    const accountPost = http.post.getMockImplementation()!;
    const settingsContent = sealAccountSettingsV2RawContent({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      credentials: storedCredentials, raw: entry !== 'typed-dev'
        // The person wants these installs to ask, including after the development review rejoins the Action.
        ? { actionsSettingsV1: { v: 1, actions: { 'plugins.install': { approvalRequiredSurfaces: ['cli'] } } } } : {}, envelopeKind: encryption ? 'encrypted' : 'plain',
      randomBytes: length => new Uint8Array(length).fill(9),
    });
    http.get.mockImplementation(async (url: string, ...args: unknown[]) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200,
        data: AccountSelfProfileV1Schema.parse({ id: 'account-1' }) };
      if (!encryption && url.endsWith('/v1/account/encryption/currentness')) return { status: 200,
        data: createAccountEncryptionCurrentnessFixture({ mode: accountMode, settingsVersion }) };
      if (new URL(url).pathname === '/v2/changes') return { status: 200,
        data: ChangesResponseSchema.parse({ changes: [], nextCursor: 0 }) };
      if (url.endsWith('/v2/account/settings')) return { status: 200, data: { content: settingsContent, version: settingsVersion } };
      if (url.endsWith(`/v1/machines/${origin.machineId}`)) return { status: 200, data: {
        machine: { ...ExternalActionMachineBootstrapV1Schema.parse({ id: origin.machineId,
          managedMachineRef: null, active: true, revokedAt: null, replacedByMachineId: null,
          kind: 'persistent', installationId: installation.installationId, access: {
            custodian: { accountId: 'account-1', displayName: 'Fixture owner' }, role: 'manage',
            resourceMode: accountMode, accessState: 'ready',
          } }), ...machineContent, ...installationKeys },
      } };
      return accountGet(url, ...args);
    });
    http.post.mockImplementation(async (url: string, body: Record<string, unknown>, options?: AxiosRequestConfig) => {
      const path = new URL(url).pathname;
      if (path.startsWith('/v1/actions/')) {
        const action: (typeof homeActions)[number] = { path };
        homeActions.push(action);
        // Only transport is substituted: real Home authentication, issuance,
        // signature/currentness verification and socket relay reach the receiver.
        const headers: Record<string, string> = {};
        for (const [key, value] of new AxiosHeaders(options?.headers)) {
          if (typeof value === 'string') headers[key] = value;
        }
        const response = await home.request('POST', path, body, headers,
          options?.signal instanceof AbortSignal ? options.signal : undefined);
        action.status = response.status;
        if (response.data && typeof response.data === 'object' && 'error' in response.data
          && typeof response.data.error === 'string') action.error = response.data.error;
        return response;
      }
      const response = await accountPost(url, body, options);
      // The Artifact HTTP double owns persistence, so it also supplies Home's
      // commit notification at the write, including while an Action is waiting.
      if (response.status === 200 && (path === '/v1/artifacts'
        || path.startsWith('/v1/artifacts/') && typeof body.body === 'string')) {
        await accountChanges.hintAccountChange();
      }
      return response;
    });
    try {
      const output = captureConsoleJsonOutput<unknown>();
      try {
        if (development) {
          await handlePluginsCommand(['dev', source, '--json'], {
            actionExecutionDeps: { readCredentialsFn: async () => storedCredentials,
              readCredentialsForServerIdFn: async () => storedCredentials, getServerProfileFn: getServerProfile },
          });
          const result = output.json();
          expect(result, JSON.stringify({ result, homeActions, controlPaths, approvals: rows.size }))
            .toMatchObject({ ok: true, kind: 'plugins_install' });
          expect(publicationErrors).toEqual([]);
          expect(publications).toBeGreaterThan(0);
          expect(rows.size).toBe(1);
          const artifactId = [...rows.keys()][0]!;
          const approval = await store.approvalsGet({ artifactId, serverId: 'home-1' });
          if (entry === 'typed-dev') {
            // The typed command installed it, so the request the daemon had published asks for nothing any more.
            expect(result).toMatchObject({ data: { outcome: 'applied', change: { kind: 'committed', pluginId } } });
            expect(approval).toMatchObject({ status: 'canceled' });
            const registry = createPluginRegistryStateStore({ happyHomeDir });
            const beforeReload = await registry.readSnapshot();
            const reload = await executePluginDevLoopAction({ actionId: 'plugins.reload', input: { pluginId }, happyHomeDir }, {
              controlPluginDevelopment: (request, options) => owner.changeService.controlPluginDevelopment!(request, options?.signal),
            });
            expect(reload, JSON.stringify(reload)).toMatchObject({ ok: true, kind: 'plugins_reload',
              status: { plugins: [expect.objectContaining({ pluginId, phase: 'active' })] } });
            expect((await registry.readSnapshot()).revision).toBeGreaterThan(beforeReload.revision);
            return;
          }
          expect(result).toMatchObject({ data: { kind: 'approval_request_created', artifactId } });
          expect(approval).toMatchObject({ status: 'open',
            executionOriginV1: { ...origin, accountId: 'account-1' },
          });
          const review = readPluginInstallApprovalPendingReview(approval?.preview);
          if (!review) throw new Error('Expected the open approval to retain the daemon review');
          expect(await owner.changeService.statusPluginChange({ pendingChangeId: review.pendingChangeId })).toEqual(review);
          return;
        }
        const cliDeps = { readCredentialsFn: async () => storedCredentials,
          readCredentialsForServerIdFn: async () => storedCredentials, getServerProfileFn: getServerProfile };
        const installArgs = ['invoke', 'plugins.install', '--server-id', 'home-1', '--kind', entry, '--path', source];
        await handleActionsCommand([...installArgs, ...(entry === 'archive' ? ['--yes'] : []), '--json'], cliDeps);
        if (entry === 'path') {
          expect(output.json()).toMatchObject({ ok: true, data: { kind: 'approval_request_created' } });
        }
        const result = output.json();
        expect(result, JSON.stringify({ result, homeActions, controlPaths, approvals: rows.size }))
          .toMatchObject({ ok: true });
      } finally { output.restore(); process.exitCode = 0; }
      expect(rows.size).toBe(1);
      const artifactId = [...rows.keys()][0]!;
      expect(await store.approvalsGet({ artifactId, serverId: 'home-1' })).toMatchObject({ status: entry === 'path' ? 'open' : 'executed',
        executionOriginV1: { ...origin, accountId: 'account-1', target: { kind: 'machine', machineId: origin.machineId } } });
      const decision = () => replayExecutor.execute('approval.request.decide', { artifactId, decision: 'approve' }, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, runtimeAccountId: 'account-1',
        serverId: 'home-1', serverIdentityId: origin.serverIdentityId });
      const registry = createPluginRegistryStateStore({ happyHomeDir });
      if (entry === 'path') {
        expect((await registry.read()).plugins[pluginId]).toBeUndefined();
      } else {
        expect((await registry.read()).plugins[pluginId]?.install.manifestVersion).toBe('1.0.0');
      }
      expect(await decision()).toMatchObject({ ok: true, result: { status: 'executed' } });
      if (entry === 'archive') expect(replay).toHaveBeenCalledTimes(1);
      const installed = await registry.readSnapshot();
      expect(installed.state.plugins[pluginId]?.install.manifestVersion).toBe('1.0.0');
      if (entry === 'path') {
        const repeatedOutput = captureConsoleJsonOutput();
        try {
          await handlePluginsCommand(['install', source, '--json'], {
            actionExecutionDeps: { readCredentialsFn: async () => storedCredentials,
              readCredentialsForServerIdFn: async () => storedCredentials, getServerProfileFn: getServerProfile },
          });
          expect(repeatedOutput.json()).toMatchObject({ ok: true, data: { alreadyInstalled: true } });
        } finally { repeatedOutput.restore(); process.exitCode = 0; }
        expect(rows.size).toBe(1);
        expect(await owner.changeService.listPendingPluginChanges()).toEqual({ changes: [] });
        expect((await registry.readSnapshot()).revision).toBe(installed.revision);
      }
    } finally {
      control.mockRestore(); publication.mockRestore();
      vi.unstubAllGlobals();
      Object.assign(configuration, previousConfiguration);
      await app.close();
      await accountChanges.close();
      await owner.changeService.shutdown(); await reloadController.shutdown();
      await rm(root, { recursive: true, force: true });
    }
  }, 240_000); // Composed test starts a separate Home before invoking the CLI and daemon.
  it.each([['install', 'plain'], ['install', 'e2ee'], ['cancel', 'plain'], ['unmounted', 'plain']] as const)(
    'uses product confirmation for the exact Machine candidate: %s in %s', async (outcome, mode) => {
      accountMode = mode;
      if (outcome === 'install') token = terminalToken;
      const root = await mkdtemp(join(await realpath(tmpdir()), 'happier-plugin-approval-machines-'));
      const store = createStore();
      const pluginId = 'acme.machine-review';
      const serverIdentityId = 'srv_machine_review';
      if (outcome === 'install') await preparePluginDefaultsAccount(join(root, 'machine-a', 'home'), credentials());
      const machines = await Promise.all(['machine-a', 'machine-b'].map(async machineId => {
        const happyHomeDir = join(root, machineId, 'home');
        const source = join(root, machineId, 'plugin.tgz');
        await mkdir(happyHomeDir, { recursive: true });
        const writeCandidate = async (version: string) => writeFile(source, await createTestNpmTarball([
          { name: 'package/package.json', body: JSON.stringify({ name: '@acme/machine-review', version, keywords: ['happier-plugin'], files: ['.happier-plugin'],
            happier: { manifest: '.happier-plugin/plugin.json' } }) },
          { name: 'package/.happier-plugin/plugin.json', body: JSON.stringify(createPluginManifestV2Fixture({
            id: pluginId, version, entrypoints: undefined, engines: undefined,
            ...(outcome === 'install' ? { contributes: mcpContribution } : {}),
          })) },
        ]));
        await writeCandidate('1.0.0');
        const reloadController = createPluginReloadController({ happyHomeDir });
        const currentOrigin = { machineId, serverIdentityId };
        const owner = createDaemonPluginRuntimeOwner({ happyHomeDir, reloadController,
          staleCandidateCleanup: 'disabled', approvalStore: store,
          connectedAccounts: createPackedTestConnectedAccountsRuntime({ happyHomeDir, pluginId }).owner,
          managedResourcePreflight: { credentials: credentials(), serverUrl: 'http://plugin-approval.invalid',
            homeId: serverIdentityId, controller: { machineId, installationId: `installation-${machineId}` } },
          resolveCurrentMachineExecutionOriginContext: async () => currentOrigin,
        });
        const preparation = { calls: 0 };
        const deps = createCliActionDeps({ token, credentials: credentials(), sessionId: 'cli-global',
          mode: 'plain', ctx: null, serverId: 'home-1', serverHttpBaseUrl: 'http://plugin-approval.invalid', happyHomeDir,
          pluginChangeService: { ...owner.changeService, requestPluginChange: (...args) => {
            preparation.calls += 1;
            return owner.changeService.requestPluginChange(...args);
          } },
        });
        const reviews: string[] = [];
        // The mounted product presenter is the human UI boundary. Candidate
        // preparation and installation use the real owners.
        const presentUserActionConfirmation: NonNullable<ActionExecutorDeps['presentUserActionConfirmation']> = async ({ preview }) => {
          const candidate = readPluginInstallApprovalPendingReview(preview);
          if (!candidate) throw new Error('Missing daemon-evaluated review');
          expect(candidate.review.source).toMatchObject({ kind: 'archive', locator: source });
          expect(await owner.changeService.statusPluginChange({ pendingChangeId: candidate.pendingChangeId }))
            .toMatchObject({ kind: 'reviewRequired', pendingChangeId: candidate.pendingChangeId });
          expect((await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins[pluginId]).toBeUndefined();
          reviews.push(candidate.pendingChangeId);
          // Consent applies to the retained candidate, even if its source changes.
          if (outcome === 'install') await writeCandidate('2.0.0');
          return outcome === 'install';
        };
        const executor = createActionExecutor({ ...deps, ...store,
          ...(outcome === 'unmounted' ? {} : { presentUserActionConfirmation }),
        });
        const resumedExecutor = createActionExecutor({ ...deps, ...store,
          presentUserActionConfirmation: async params => {
            await presentUserActionConfirmation(params);
            return true;
          },
        });
        return { machineId, happyHomeDir, source, reloadController, owner, executor, resumedExecutor, reviews, preparation };
      }));
      try {
        for (const machine of machines) {
          const result = await machine.executor.execute('plugins.install', {
            kind: 'archive', path: machine.source, machineId: machine.machineId,
          }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: 'home-1', serverIdentityId, runtimeAccountId: 'account-1',
            actionRequestId: `install-${machine.machineId}` });
          expect(result, JSON.stringify(result)).toMatchObject(outcome === 'install'
            ? { ok: true, result: { ok: true, outcome: 'applied' } }
            : { ok: false, errorCode: outcome === 'unmounted' ? 'action_interactive_review_required' : 'approval_canceled' });
          expect(machine.reviews).toHaveLength(outcome === 'unmounted' ? 0 : 1);
          expect(machine.preparation.calls).toBe(1);
          expect((await createPluginRegistryStateStore({ happyHomeDir: machine.happyHomeDir }).read()).plugins[pluginId]?.install.manifestVersion)
            .toBe(outcome === 'install' ? '1.0.0' : undefined);
          if (outcome === 'unmounted') {
            const outstanding = await machine.owner.changeService.listPendingPluginChanges();
            expect(outstanding.changes).toHaveLength(1);
            const resumed = await machine.resumedExecutor.execute('plugins.install', {
              kind: 'archive', path: machine.source, machineId: machine.machineId,
            }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
              serverId: 'home-1', serverIdentityId, runtimeAccountId: 'account-1',
              actionRequestId: `resume-${machine.machineId}` });
            expect(resumed).toMatchObject({ ok: true, result: { ok: true, outcome: 'applied' } });
            expect(machine.reviews).toEqual([outstanding.changes[0]!.pendingChangeId]);
            expect(await machine.owner.changeService.listPendingPluginChanges()).toEqual({ changes: [] });
            expect((await createPluginRegistryStateStore({ happyHomeDir: machine.happyHomeDir }).read())
              .plugins[pluginId]?.install.manifestVersion).toBe('1.0.0');
          }
        }
        if (outcome !== 'unmounted') {
          expect(machines[0]!.reviews[0]).not.toBe(machines[1]!.reviews[0]);
          expect(await machines[1]!.owner.changeService.statusPluginChange({ pendingChangeId: machines[0]!.reviews[0]! }))
            .toEqual({ kind: 'expired' });
        }
        // Native product review must never manufacture an agent approval Artifact.
        expect(rows.size).toBe(0);
        if (outcome === 'install') expectPluginDefaultWrite(pluginId);
      } finally {
        for (const machine of machines) {
          await machine.owner.changeService.shutdown();
          await machine.reloadController.shutdown();
        }
        await rm(root, { recursive: true, force: true });
      }
    });

  it('rejoins an encrypted development approval stored under the historical current-rights key', async () => {
    accountMode = 'e2ee';
    serveEnrolledAccountKey();
    const origin = { machineId: 'machine-1', serverIdentityId: 'srv_plugin_approval' };
    const serverId = 'home-1';
    const observation = {
      version: 1, observedAt: 1, daemonUid: 1000, daemonUsername: 'happier', daemonIdentity: 'nonRoot',
      rootEquivalentGroups: [], groupMembership: { state: 'current' }, passwordlessSudoToRoot: 'denied',
      managedDropIn: 'absent', tailscaledOperator: { authorization: 'allowed' },
    } as const;
    const review = {
      kind: 'reviewRequired', reviewKind: 'installation', pendingChangeId, reason: 'firstInstall',
      currentVersion: null, authorityExpansion: [],
      review: createPluginInstallationReviewFixture({
        updateChannel: { kind: 'path', locator: '/tmp/example', development: true },
        daemonRights: { freshness: 'current', observation: { ...observation, rootEquivalentGroups: [] } },
      }),
    } as const;
    const request = ApprovalRequestV2Schema.parse({
      ...installRequest(),
      actionArgs: { kind: 'path', path: '/tmp/example', dev: true },
      preview: { pluginInstall: { pendingReview: review } },
    });
    const history = createAccountArtifactStore({ credentials: credentials(), getAccountEncryptionMode: async () => 'e2ee' });
    // Seed the exact historical identity through the real encrypted Artifact codec.
    const previousIdentity = createCanonicalJsonSigningInput(projectNativeJsonValueForTransport([
      'happier:development-install-approval:v1', origin.serverIdentityId, origin.machineId,
      review.reason, review.currentVersion, review.authorityExpansion,
      { ...review.review, daemonRights: { freshness: 'current', observation: { ...observation, observedAt: undefined } } },
    ]));
    const sourceId = await history.resolvePrivateSourceId(previousIdentity);
    const artifactId = deriveAccountScopedArtifactIdV1('account-1', sourceId);
    await history.create({ artifactId, idScope: { v: 1, sourceId },
      header: buildApprovalRequestArtifactHeaderV1(request, { legacyServerId: serverId }), body: JSON.stringify(request) });

    const afterRestart = createStore();
    const staleReview = {
      ...review, authorityExpansion: [],
      review: { ...review.review, daemonRights: {
        freshness: 'stale' as const, observation: { ...observation, observedAt: 2, rootEquivalentGroups: [] },
      } },
    };
    expect(await afterRestart.findOpenPluginDevelopmentApproval({ ...origin, review: staleReview })).toBe(pendingChangeId);
    const retry = ApprovalRequestV2Schema.parse({
      ...request,
      executionOriginV1: { ...request.executionOriginV1, requestId: 'restart-publisher' },
      preview: { pluginInstall: { pendingReview: staleReview } },
    });
    expect(await afterRestart.approvalsCreate({ request: retry, serverId })).toEqual({ artifactId, request });
    expect(await afterRestart.readPluginChangeApprovalRetirement({ ...origin, pendingReview: staleReview })).toBe(false);
    expect([...rows.keys()]).toEqual([artifactId]);
    expect(await afterRestart.findOpenPluginDevelopmentApproval({ ...origin, review: {
      ...staleReview, review: { ...staleReview.review, daemonRights: {
        freshness: 'stale',
        observation: { ...staleReview.review.daemonRights.observation, passwordlessSudoToRoot: 'allowed' },
      } },
    } })).toBeNull();
  });

  it('reuses an open development install approval when the daemon restores the same source', async () => {
    accountMode = 'e2ee';
    serveEnrolledAccountKey();
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-development-restored-approval-'));
    const pluginId = 'acme.restored-install-approval';
    const sourceRoot = join(happyHomeDir, 'plugins');
    const source = join(sourceRoot, 'ledger.ts');
    const resolveOrigin = async () => ({ machineId: 'machine-1', serverIdentityId: 'srv_plugin_approval' });
    const storedCredentials = credentials();
    const settingsContent = sealAccountSettingsV2RawContent({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      credentials: storedCredentials, raw: {}, envelopeKind: 'encrypted',
      randomBytes: length => new Uint8Array(length).fill(9),
    });
    const accountGet = http.get.getMockImplementation()!;
    http.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/v2/account/settings')) {
        return { status: 200, data: { content: settingsContent, version: 1 } };
      }
      return accountGet(url);
    });
    const approvalStore = createStore();
    const previousPaths = { happyHomeDir: configuration.happyHomeDir, settingsFile: configuration.settingsFile };
    Object.assign(configuration, { happyHomeDir, settingsFile: join(happyHomeDir, 'settings.json') });
    const publish = createDaemonPluginDevelopmentReviewApprovalPublisher({ credentials: storedCredentials,
      happyHomeDir, serverId: 'home-1', resolveCurrentMachineExecutionOriginContext: resolveOrigin });
    let publicationError: unknown;
    let stop: (() => Promise<void>) | undefined;
    const start = async () => {
      const reloadController = createPluginReloadController({ happyHomeDir });
      const owner = createDaemonPluginRuntimeOwner({ happyHomeDir, reloadController, staleCandidateCleanup: 'disabled',
        connectedAccounts: createPackedTestConnectedAccountsRuntime({ happyHomeDir, pluginId }).owner,
        approvalStore, resolveCurrentMachineExecutionOriginContext: resolveOrigin,
        publishDevelopmentReview: async input => {
          try { await publish(input); }
          catch (error) { publicationError = error; throw error; }
        } });
      stop = async () => {
        stop = undefined;
        await owner.changeService.shutdown();
        await reloadController.shutdown();
      };
      await owner.initialize();
      expect(publicationError).toBeUndefined();
      return owner;
    };
    try {
      await mkdir(sourceRoot);
      await writeFile(source, `export const manifest = ${JSON.stringify(createPluginManifestV2Fixture({
        id: pluginId, entrypoints: undefined, engines: undefined,
      }))}; export function activate() {}`);
      await start();
      expect(rows.size).toBe(1);
      const artifactId = [...rows.keys()][0]!;
      const approval = await approvalStore.approvalsGet({ artifactId, serverId: 'home-1' });
      expect(approval).toMatchObject({ status: 'open' });
      const review = readPluginInstallApprovalPendingReview(approval?.preview);
      if (!review) throw new Error('Expected the published installation review');
      await stop?.();

      const restartedDaemon = await start();
      expect([...rows.keys()]).toEqual([artifactId]);
      expect(await restartedDaemon.changeService.statusPluginChange({ pendingChangeId: review.pendingChangeId }))
        .toEqual(review);
    } finally {
      try {
        await stop?.();
      } finally {
        Object.assign(configuration, previousPaths);
        await rm(happyHomeDir, { recursive: true, force: true });
      }
    }
  });

  it('retries a rejected development install with the registered source revision', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-development-retired-review-'));
    const happyHomeDir = join(root, 'home');
    const entryPath = join(root, 'plugin.ts');
    const pluginId = 'acme.development-retirement';
    const store = createStore();
    const reloadController = createPluginReloadController({ happyHomeDir });
    const owner = createDaemonPluginRuntimeOwner({ happyHomeDir, staleCandidateCleanup: 'disabled', reloadController,
      connectedAccounts: createPackedTestConnectedAccountsRuntime({ happyHomeDir, pluginId }).owner,
      approvalStore: store,
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine-1', serverIdentityId: 'srv_plugin_approval' }),
    });
    try {
      await mkdir(happyHomeDir, { recursive: true });
      await writeFile(entryPath, `export const manifest = ${JSON.stringify(createPluginManifestV2Fixture({
        id: pluginId, entrypoints: undefined, engines: undefined,
      }))}; export function activate() {}`);
      await owner.initialize();
      const input = { kind: 'development' as const, sourceRootPath: entryPath };
      const first = await owner.changeService.requestPluginChange(input);
      expect(first, JSON.stringify(first)).toMatchObject({ kind: 'reviewRequired' });
      if (first.kind !== 'reviewRequired') throw new Error('Expected development review');
      const request = ApprovalRequestV2Schema.parse({ ...installRequest(), actionArgs: { path: entryPath, dev: true },
        preview: { pluginInstall: { pendingReview: first } } });
      const created = await store.approvalsCreate({ request, serverId: 'home-1' });
      const rejected = ApprovalRequestV2Schema.parse({ ...settleApprovalRequestReplayInputs(request), status: 'rejected', updatedAtMs: 2,
        decision: { kind: 'reject', decidedAtMs: 2 } });
      expect(await store.approvalsUpdate({ ...created, request: rejected, serverId: 'home-1' })).toEqual({ ok: true });
      const retry = await owner.changeService.requestPluginChange(input);
      expect(retry, JSON.stringify(retry)).toMatchObject({ kind: 'reviewRequired' });
      if (retry.kind !== 'reviewRequired') throw new Error('Expected fresh development review');
      expect(retry.pendingChangeId).not.toBe(first.pendingChangeId);
      const result = await owner.changeService.decidePluginChange({
        pendingChangeId: retry.pendingChangeId, decision: 'installAndTrust',
      });
      expect(result, JSON.stringify(result)).toMatchObject({ kind: 'committed', pluginId });
    } finally {
      await owner.changeService.shutdown();
      await reloadController.shutdown();
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([['rejected', 'plain'], ['canceled', 'plain'], ['withdrawn', 'plain'], ['expired_origin', 'plain'],
    ['superseded_source', 'plain'], ['expired_change', 'plain'], ['unknown_admission', 'plain'],
    ['approved', 'plain'], ['successor', 'plain'], ['canceled', 'e2ee']] as const)(
    'settles the exact %s approval candidate in %s through the real daemon and approval lifecycle', async (outcome, mode) => {
    accountMode = mode;
    if (mode === 'e2ee') serveEnrolledAccountKey();
    const root = await mkdtemp(join(tmpdir(), 'happier-plugin-approval-retirement-'));
    const pluginRoot = join(root, 'source');
    const happyHomeDir = join(root, 'home');
    const pluginId = 'acme.approval-retirement';
    const store = createStore();
    const reloadController = createPluginReloadController({ happyHomeDir });
    const owner = createDaemonPluginRuntimeOwner({ happyHomeDir, staleCandidateCleanup: 'disabled', reloadController,
      connectedAccounts: createPackedTestConnectedAccountsRuntime({ happyHomeDir, pluginId }).owner,
      approvalStore: store,
      managedResourcePreflight: { credentials: credentials(), serverUrl: 'http://plugin-approval.invalid',
        homeId: 'srv_plugin_approval', controller: { machineId: 'machine-1', installationId: 'installation-1' } },
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: 'machine-1', serverIdentityId: 'srv_plugin_approval' }),
    });
    try {
      const manifestPath = join(pluginRoot, '.happier-plugin', 'plugin.json');
      await mkdir(happyHomeDir, { recursive: true });
      await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
      await writeFile(manifestPath, JSON.stringify(createPluginManifestV2Fixture({ id: pluginId, entrypoints: undefined, engines: undefined })));
      const first = await owner.changeService.requestPluginChange({ kind: 'installPath', locator: pluginRoot });
      if (first.kind !== 'reviewRequired') throw new Error(`Expected first installation review: ${JSON.stringify(first)}`);
      expect(await owner.changeService.decidePluginChange({ pendingChangeId: first.pendingChangeId, decision: 'installAndTrust' }))
        .toMatchObject({ kind: 'committed', pluginId });
      await writeFile(manifestPath, JSON.stringify({ ...JSON.parse(await readFile(manifestPath, 'utf8')), version: '1.1.0' }));
      const candidate = await owner.changeService.requestPluginChange({ kind: 'installPath', locator: pluginRoot }, { retainReview: true });
      if (candidate.kind !== 'reviewRequired') throw new Error(`Expected retained update review: ${candidate.kind}`);
      const request = ApprovalRequestV2Schema.parse({ ...installRequest(), actionArgs: { kind: 'path', path: pluginRoot },
        preview: { pluginInstall: { pendingReview: candidate } } });
      const created = await store.approvalsCreate({ request, serverId: 'home-1' });
      let terminal = ApprovalRequestV2Schema.parse({ ...settleApprovalRequestReplayInputs(request),
        status: outcome === 'rejected' ? 'rejected' : 'canceled', updatedAtMs: 2,
        ...(outcome === 'rejected' ? { decision: { kind: 'reject', decidedAtMs: 2 } } : {}) });
      if (outcome !== 'rejected' && outcome !== 'canceled' && outcome !== 'successor') {
        const approved = ApprovalRequestV2Schema.parse({ ...request, status: 'approved', updatedAtMs: 2,
          decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2 } });
        expect(await store.approvalsUpdate({ ...created, request: approved, serverId: 'home-1' })).toEqual({ ok: true });
        // Existing approval owners record withdrawal as approval_canceled and
        // unavailable origin/source authority as approval_stale, not new states.
        terminal = ApprovalRequestV2Schema.parse({ ...settleApprovalRequestReplayInputs(approved),
          status: outcome === 'unknown_admission' ? 'outcome_unknown' : 'failed', updatedAtMs: 3,
          execution: projectApprovalExecutionFailureV2({ request: approved, executedAtMs: 3, effectAttempted: outcome === 'unknown_admission',
            failure: outcome === 'expired_change'
              ? { ok: false, errorCode: 'plugin_change_expired', error: 'plugin_change_expired' }
              : outcome === 'unknown_admission'
              ? { ok: false, errorCode: 'approval_execution_outcome_unknown', error: 'approval_execution_outcome_unknown',
                  details: { reasonCode: 'admission_unavailable' } }
              : outcome === 'withdrawn'
              ? { ok: false, errorCode: 'approval_canceled', error: 'approval_canceled' }
              : { ok: false, errorCode: 'approval_stale', error: 'approval_stale',
                  details: { reason: outcome === 'expired_origin' ? 'credential_expired' : 'plugin_source_changed' } } }),
        });
        if (outcome === 'approved') {
          expect(await owner.changeService.statusPluginChange({ pendingChangeId: candidate.pendingChangeId }))
            .toMatchObject({ kind: 'reviewRequired', pendingChangeId: candidate.pendingChangeId });
          const decision = { pendingChangeId: candidate.pendingChangeId, decision: 'installAndTrust' as const };
          const [applied, duplicate] = await Promise.all([
            owner.changeService.decidePluginChange(decision), owner.changeService.decidePluginChange(decision),
          ]);
          expect(applied).toMatchObject({ kind: 'committed', pluginId });
          expect(duplicate).toEqual(applied);
          expect((await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins[pluginId]?.install.manifestVersion).toBe('1.1.0');
          return;
        }
      }
      // Another client's real Artifact lifecycle write bypasses cliActionDeps.
      expect(await createStore().approvalsUpdate({ ...created, request: terminal, serverId: 'home-1' })).toEqual({ ok: true });
      if (outcome === 'expired_change' || outcome === 'unknown_admission') {
        const next = await owner.changeService.requestPluginChange({ kind: 'installPath', locator: pluginRoot }, { retainReview: true });
        expect(next).toMatchObject({ kind: 'reviewRequired' });
        if (next.kind !== 'reviewRequired') throw new Error('Expected fresh installation candidate');
        expect(next.pendingChangeId).not.toBe(candidate.pendingChangeId);
        const nextRequest = ApprovalRequestV2Schema.parse({ ...request,
          executionOriginV1: { ...request.executionOriginV1, requestId: 'retry-terminal-install' },
          preview: { pluginInstall: { pendingReview: next } } });
        const retry = await store.approvalsCreate({ request: nextRequest, serverId: 'home-1' });
        expect(await createStore().approvalsCreate({ request: nextRequest, serverId: 'home-1' })).toEqual(retry);
        expect(retry.artifactId).not.toBe(created.artifactId);
        const approvals = await Promise.all([...rows.keys()].map(artifactId => store.approvalsGet({ artifactId, serverId: 'home-1' })));
        expect(approvals.filter(approval => approval?.status === 'open')).toHaveLength(1);
        expect((await owner.changeService.listPendingPluginChanges()).changes).toMatchObject([{ pendingChangeId: next.pendingChangeId }]);
        expect(await owner.changeService.decidePluginChange({ pendingChangeId: next.pendingChangeId, decision: 'installAndTrust' }))
          .toMatchObject({ kind: 'committed', pluginId });
        expect((await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins[pluginId]?.install.manifestVersion).toBe('1.1.0');
        return;
      }
      if (outcome === 'successor') {
        const nextRequest = ApprovalRequestV2Schema.parse({ ...request,
          executionOriginV1: { ...request.executionOriginV1, requestId: 'fresh-owner-consent' } });
        const successor = await createStore().approvalsCreate({ request: nextRequest, serverId: 'home-1' });
        expect(successor.artifactId).not.toBe(created.artifactId);
        expect(await owner.changeService.statusPluginChange({ pendingChangeId: candidate.pendingChangeId }))
          .toMatchObject({ kind: 'reviewRequired', pendingChangeId: candidate.pendingChangeId });
        const approved = ApprovalRequestV2Schema.parse({ ...nextRequest, status: 'approved', updatedAtMs: 2,
          decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2 } });
        expect(await store.approvalsUpdate({ ...successor, request: approved, serverId: 'home-1' })).toEqual({ ok: true });
        expect(await owner.changeService.statusPluginChange({ pendingChangeId: candidate.pendingChangeId }))
          .toMatchObject({ kind: 'reviewRequired', pendingChangeId: candidate.pendingChangeId });
        expect(await owner.changeService.decidePluginChange({ pendingChangeId: candidate.pendingChangeId, decision: 'installAndTrust' }))
          .toMatchObject({ kind: 'committed', pluginId });
        expect((await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins[pluginId]?.install.manifestVersion).toBe('1.1.0');
        return;
      }
      if (outcome === 'canceled' && mode === 'plain') {
        const owned = rows.get(created.artifactId)!;
        for (const mismatch of ['account', 'home', 'machine', 'review', 'access'] as const) {
          const foreign = ApprovalRequestV2Schema.parse({ ...terminal,
            executionOriginV1: { ...terminal.executionOriginV1,
              ...(mismatch === 'account' ? { accountId: 'another-account' } : {}),
              ...(mismatch === 'home' ? { serverIdentityId: 'another-home' } : {}),
              ...(mismatch === 'machine' ? { machineId: 'another-machine', target: { kind: 'machine', machineId: 'another-machine' } } : {}) },
            ...(mismatch === 'review' ? { settledReceiptV1: settleApprovalRequestReplayInputs({ ...request,
              preview: { pluginInstall: { pendingReview: { ...candidate, review: { ...candidate.review, version: '9.0.0' } } } },
            }).settledReceiptV1 } : {}),
          });
          rows.set(created.artifactId, { ...owned,
            ...(mismatch === 'access' ? { ownerAccountId: 'another-account', access: 'view' } : {}),
            header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(foreign)),
            body: encodePlainArtifactStoredContent(ArtifactBodyEnvelopeV1Schema.parse({ body: JSON.stringify(foreign) })) });
          expect(await owner.changeService.statusPluginChange({ pendingChangeId: candidate.pendingChangeId }), mismatch)
            .toMatchObject({ kind: 'reviewRequired', pendingChangeId: candidate.pendingChangeId });
        }
        rows.set(created.artifactId, owned);
      }
      if (outcome === 'rejected') {
        // The next mutation must work even if no client opened status first.
        expect(await owner.changeService.requestPluginChange({ kind: 'uninstall', pluginId }))
          .toMatchObject({ kind: 'committed', pluginId });
        expect(await owner.changeService.statusPluginChange({ pendingChangeId: candidate.pendingChangeId }))
          .toMatchObject({ kind: 'terminal', result: { kind: 'cancelled' } });
        expect((await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins[pluginId]).toBeUndefined();
        return;
      }
      if (outcome === 'withdrawn') expect((await owner.changeService.listPendingPluginChanges()).changes).toEqual([]);
      if (outcome === 'expired_origin') {
        expect(await owner.changeService.statusPluginChange({ pendingChangeId: candidate.pendingChangeId }))
          .toMatchObject({ kind: 'terminal', result: { kind: 'cancelled' } });
        expect(await owner.changeService.decidePluginChange({ pendingChangeId: candidate.pendingChangeId, decision: 'installAndTrust' }))
          .toEqual({ kind: 'expired' });
      }
      if (outcome === 'superseded_source') {
        const next = await owner.changeService.requestPluginChange({ kind: 'installPath', locator: pluginRoot }, { retainReview: true });
        expect(next).toMatchObject({ kind: 'reviewRequired' });
        if (next.kind !== 'reviewRequired') throw new Error('Expected a fresh candidate for the next install');
        expect(next.pendingChangeId).not.toBe(candidate.pendingChangeId);
        await owner.changeService.decidePluginChange({ pendingChangeId: next.pendingChangeId, decision: 'cancel' });
      }
      const readsBeforeRetirement = http.get.mock.calls.length;
      expect(await owner.changeService.statusPluginChange({ pendingChangeId: candidate.pendingChangeId }))
        .toMatchObject({ kind: 'terminal', result: { kind: 'cancelled' } });
      // The terminal row and its absent successor, each looked up once under its scoped and its legacy id.
      if (mode === 'plain') expect(http.get.mock.calls.length - readsBeforeRetirement).toBe(outcome === 'canceled' ? 4 : 0);
      const readsAfterRetirement = http.get.mock.calls.length;
      await owner.changeService.statusPluginChange({ pendingChangeId: candidate.pendingChangeId });
      expect(http.get.mock.calls.length).toBe(readsAfterRetirement);
      expect((await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins[pluginId]?.install.manifestVersion).toBe('1.0.0');
      expect(await owner.changeService.decidePluginChange({ pendingChangeId: candidate.pendingChangeId, decision: 'installAndTrust' }))
        .toEqual({ kind: 'expired' });
      if (outcome === 'withdrawn') {
        expect(await owner.changeService.requestPluginChange({ kind: 'update', pluginId }))
          .toMatchObject({ kind: 'committed', pluginId });
      }
      expect(await owner.changeService.requestPluginChange({ kind: 'uninstall', pluginId }))
        .toMatchObject({ kind: 'committed', pluginId });
      expect((await createPluginRegistryStateStore({ happyHomeDir }).read()).plugins[pluginId]).toBeUndefined();
    } finally {
      await owner.changeService.shutdown();
      await reloadController.shutdown();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('refuses changed input and retains the terminal receipt for one install request identity', async () => {
    const store = createStore();
    const request = installRequest();
    const first = await store.approvalsCreate({ request, serverId: 'home-1' });
    await expect(store.approvalsCreate({ request: { ...request, actionArgs: { kind: 'path', path: '/tmp/other' } }, serverId: 'home-1' }))
      .rejects.toMatchObject({ code: 'approval_request_conflict' });
    const rejected = ApprovalRequestV2Schema.parse({ ...settleApprovalRequestReplayInputs(request), status: 'rejected', updatedAtMs: 2,
      decision: { kind: 'reject', decidedAtMs: 2 } });
    expect(await store.approvalsUpdate({ ...first, request: rejected, serverId: 'home-1' })).toEqual({ ok: true });
    const afterRestart = createStore();
    expect(await afterRestart.approvalsCreate({ request, serverId: 'home-1' })).toEqual({ artifactId: first.artifactId, request: rejected });
    await expect(afterRestart.approvalsCreate({ request: { ...request, actionArgs: { kind: 'path', path: '/tmp/other' } }, serverId: 'home-1' }))
      .rejects.toMatchObject({ code: 'approval_request_conflict' });
    expect(JSON.stringify(await afterRestart.approvalsGet({ artifactId: first.artifactId, serverId: 'home-1' })))
      .not.toContain('/tmp/other');
    // The finished install still says which source the person reviewed.
    expect(await afterRestart.approvalsGet({ artifactId: first.artifactId, serverId: 'home-1' }))
      .toMatchObject({ actionArgs: request.actionArgs });
    expect(rows.size).toBe(1);
  });

  it('rejoins the retained review across observers without replacing its approved body', async () => {
    const store = createStore();
    const request = installRequest();
    const first = await store.approvalsCreate({ request, serverId: 'home-1' });
    expect(first.artifactId).toBe(deriveAccountScopedArtifactIdV1('account-1', pendingChangeId));
    const approved = ApprovalRequestV2Schema.parse({ ...request, status: 'approved', updatedAtMs: 2,
      decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' } });
    expect(await store.approvalsUpdate({ ...first, request: approved, serverId: 'home-1' })).toEqual({ ok: true });
    const retained = { ...rows.get(first.artifactId) };
    const cliRequest = ApprovalRequestV2Schema.parse({ ...request,
      createdBy: { surface: 'cli' }, createdAtMs: 3, updatedAtMs: 3,
      executionOriginV1: { ...request.executionOriginV1, serverId: 'home-alias',
        authority: 'present_user', requestId: 'cli-request' } });
    expect(await createStore().approvalsCreate({ request: cliRequest, serverId: 'home-alias' }))
      .toEqual({ artifactId: first.artifactId, request: approved });
    expect(rows.size).toBe(1);
    expect(rows.get(first.artifactId)).toEqual(retained);
    expect(await store.approvalsGet({ ...first, serverId: 'home-1' })).toEqual(approved);
  });

  it.each([200, 409])('rejoins the winning Artifact after concurrent creation returns %s without another write', async status => {
    const store = createStore();
    const approved = ApprovalRequestV2Schema.parse({ ...installRequest(), status: 'approved', updatedAtMs: 2,
      decision: { kind: 'approve', decidedAtMs: 2 } });
    http.post.mockImplementationOnce(async (_url: string, body: Record<string, unknown>) => {
      const acknowledged = persist({ ...body,
        header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(approved)),
        body: encodePlainArtifactStoredContent(ArtifactBodyEnvelopeV1Schema.parse({ body: JSON.stringify(approved) })) });
      return status === 200 ? acknowledged : { status: 409, data: { error: 'conflict' } };
    });
    expect(await store.approvalsCreate({ request: installRequest(), serverId: 'home-1' }))
      .toEqual({ artifactId: deriveAccountScopedArtifactIdV1('account-1', pendingChangeId), request: approved });
    expect(rows.size).toBe(1);
    expect(http.post).toHaveBeenCalledTimes(1);
  });

  it.each(['rejected', 'executed', 'failed', 'outcome_unknown'] as const)(
    'creates a fresh approval after the retained review Artifact is %s', async (status) => {
      const store = createStore();
      const request = installRequest();
      const first = await store.approvalsCreate({ request, serverId: 'home-1' });
      if (status !== 'rejected') {
        const approved = ApprovalRequestV2Schema.parse({ ...request, status: 'approved', updatedAtMs: 2,
          decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' } });
        expect(await store.approvalsUpdate({ ...first, request: approved, serverId: 'home-1' })).toEqual({ ok: true });
        const executing = ApprovalRequestV2Schema.parse({ ...approved, status: 'executing', updatedAtMs: 3 });
        expect(await store.approvalsUpdate({ ...first, request: executing, serverId: 'home-1' })).toEqual({ ok: true });
      }
      const terminal = ApprovalRequestV2Schema.parse(status === 'rejected'
        ? { ...settleApprovalRequestReplayInputs(request), status, updatedAtMs: 2,
            decision: { kind: 'reject', decidedAtMs: 2 } }
        : { ...settleApprovalRequestReplayInputs(request), status, updatedAtMs: 4,
            decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' },
            execution: status === 'executed'
              ? { executedAtMs: 4, ok: true, result: { kind: 'committed' } }
              : { executedAtMs: 4, ok: false,
                  errorCode: status === 'failed' ? 'plugin_change_expired' : 'approval_execution_outcome_unknown',
                  error: status === 'failed' ? 'plugin_change_expired' : 'approval_execution_outcome_unknown' } });
      expect(await store.approvalsUpdate({ ...first, request: terminal, serverId: 'home-1' })).toEqual({ ok: true });

      const nextRequest = ApprovalRequestV2Schema.parse({
        ...request,
        createdAtMs: 5,
        updatedAtMs: 5,
        executionOriginV1: { ...request.executionOriginV1, requestId: `request-after-${status}` },
      });
      const next = await createStore().approvalsCreate({ request: nextRequest, serverId: 'home-1' });

      expect(next.artifactId).not.toBe(first.artifactId);
      expect(rows.size).toBe(2);
      expect(await store.approvalsGet({ ...first, serverId: 'home-1' })).toEqual(terminal);
      expect(await store.approvalsGet({ ...next, serverId: 'home-1' })).toEqual(nextRequest);
      const recreated = createStore();
      expect(await recreated.approvalsCreate({ request: nextRequest, serverId: 'home-1' })).toEqual(next);
      expect(await createStore().approvalsCreate({ request: nextRequest, serverId: 'home-1' })).toEqual(next);
      expect(rows.size).toBe(2);
    },
  );

  it('concurrent rejoin after terminal history creates one exact successor', async () => {
    const request = installRequest();
    const store = createStore();
    const first = await store.approvalsCreate({ request, serverId: 'home-1' });
    const rejected = ApprovalRequestV2Schema.parse({ ...settleApprovalRequestReplayInputs(request), status: 'rejected', updatedAtMs: 2,
      decision: { kind: 'reject', decidedAtMs: 2 } });
    expect(await store.approvalsUpdate({ ...first, request: rejected, serverId: 'home-1' })).toEqual({ ok: true });

    const nextRequest = ApprovalRequestV2Schema.parse({ ...request,
      executionOriginV1: { ...request.executionOriginV1, requestId: 'next-install-intent' } });
    const joined = await Promise.all([createStore(), createStore()].map(observer =>
      observer.approvalsCreate({ request: nextRequest, serverId: 'home-1' })));
    expect(joined[0]).toEqual(joined[1]);
    expect(rows.size).toBe(2);
    expect(await store.approvalsGet({ ...first, serverId: 'home-1' })).toEqual(rejected);
    expect(await store.approvalsGet({ ...joined[0]!, serverId: 'home-1' })).toEqual(nextRequest);
  });

  it('refuses a successor whose retained subject belongs to another Home', async () => {
    const request = installRequest();
    const store = createStore();
    const first = await store.approvalsCreate({ request, serverId: 'home-1' });
    const rejected = ApprovalRequestV2Schema.parse({ ...settleApprovalRequestReplayInputs(request), status: 'rejected', updatedAtMs: 2,
      decision: { kind: 'reject', decidedAtMs: 2 } });
    await store.approvalsUpdate({ ...first, request: rejected, serverId: 'home-1' });
    const nextRequest = ApprovalRequestV2Schema.parse({ ...request,
      executionOriginV1: { ...request.executionOriginV1, requestId: 'next-install-intent' } });
    const next = await createStore().approvalsCreate({ request: nextRequest, serverId: 'home-1' });
    const foreign = ApprovalRequestV2Schema.parse({ ...nextRequest,
      executionOriginV1: { ...nextRequest.executionOriginV1, serverIdentityId: 'other-home' } });
    const row = rows.get(next.artifactId)!;
    rows.set(next.artifactId, { ...row,
      header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(foreign)),
      body: encodePlainArtifactStoredContent(ArtifactBodyEnvelopeV1Schema.parse({ body: JSON.stringify(foreign) })) });

    await expect(createStore().approvalsCreate({ request: nextRequest, serverId: 'home-1' }))
      .rejects.toThrow('approval_request_subject_mismatch');
    expect(rows.size).toBe(2);
  });

  it('rejoins a host-origin install when the origin has no Machine', async () => {
    const original = installRequest();
    const { machineId: _machineId, target: _target, ...originWithoutMachine } = original.executionOriginV1;
    const request = ApprovalRequestV2Schema.parse({ ...original, executionOriginV1: originWithoutMachine });
    const store = createStore();
    const first = await store.approvalsCreate({ request, serverId: 'home-1' });
    const nextRequest = ApprovalRequestV2Schema.parse({ ...request,
      executionOriginV1: { ...request.executionOriginV1, requestId: 'host-origin-retry' } });

    expect(await store.approvalsCreate({ request: nextRequest, serverId: 'home-1' })).toEqual(first);
  });

  it.each(['review', 'machine', 'machine-absent-stored', 'machine-absent-incoming', 'home', 'local-profile', 'account', 'family', 'access'] as const)(
    'refuses to rejoin a pending id with a different %s', async (mismatch) => {
      const store = createStore();
      const original = installRequest();
      let origin = original.executionOriginV1;
      if (mismatch === 'local-profile') {
        const { serverIdentityId: _serverIdentityId, ...withoutHomeIdentity } = origin;
        origin = withoutHomeIdentity;
      }
      if (mismatch === 'machine-absent-stored') {
        const { machineId: _machineId, target: _target, ...withoutMachine } = origin;
        origin = withoutMachine;
      }
      const request = ApprovalRequestV2Schema.parse({ ...original, executionOriginV1: origin });
      const first = await store.approvalsCreate({ request, serverId: 'home-1' });
      if (mismatch === 'access') rows.get(first.artifactId)!.access = 'view';
      let next: ApprovalRequest = request;
      if (mismatch === 'review') next = ApprovalRequestV2Schema.parse({ ...request, preview: {
        pluginInstall: { pendingReview: { ...readPluginInstallApprovalPendingReview(request.preview),
          review: createPluginInstallationReviewFixture({ version: '2.0.0' }) } },
      } });
      if (mismatch === 'machine') next = ApprovalRequestV2Schema.parse({ ...request,
        executionOriginV1: { ...request.executionOriginV1, machineId: 'machine-2',
          target: { kind: 'machine', machineId: 'machine-2' } } });
      if (mismatch === 'machine-absent-stored') next = original;
      if (mismatch === 'machine-absent-incoming') next = ApprovalRequestV2Schema.parse({ ...request,
        executionOriginV1: { ...request.executionOriginV1, machineId: undefined, target: undefined } });
      if (mismatch === 'local-profile') next = ApprovalRequestV2Schema.parse({ ...request,
        executionOriginV1: { ...request.executionOriginV1, serverId: 'other-profile' } });
      if (mismatch === 'home') next = ApprovalRequestV2Schema.parse({ ...request,
        executionOriginV1: { ...request.executionOriginV1, serverIdentityId: 'other-home' } });
      if (mismatch === 'account') next = ApprovalRequestV2Schema.parse({ ...request,
        executionOriginV1: { ...request.executionOriginV1, accountId: 'other-account' } });
      if (mismatch === 'family') {
        rows.clear();
        const other = ApprovalRequestV2Schema.parse({ ...request, actionId: 'session.message.send',
          actionArgs: { sessionId: 'session-1', message: 'hello' },
          executionOriginV1: { ...request.executionOriginV1, actionId: 'session.message.send' } });
        await store.approvalsCreate({ request: other, serverId: 'home-1' });
        const row = [...rows.values()][0]!;
        rows.clear(); rows.set(pendingChangeId, { ...row, id: pendingChangeId });
      }
      const retained = [...rows.entries()].map(([id, row]) => [id, { ...row }]);
      const failure = await store.approvalsCreate({ request: next, serverId: 'home-1' }).then(
        () => null,
        (error: unknown) => settleActionOutput('plugins.install', { ok: false, ...normalizeActionExecutorThrownError(error) }),
      );
      expect(failure, JSON.stringify(failure && !failure.ok
        ? { ok: false, errorCode: failure.errorCode } : { ok: failure?.ok }))
        .toMatchObject({ ok: false, errorCode: 'subject_mismatch', error: 'approval_request_subject_mismatch' });
      const field = { review: 'pendingReview', machine: 'origin.machineId',
        'machine-absent-stored': 'origin.machineId', 'machine-absent-incoming': 'origin.machineId',
        home: 'origin.serverIdentityId', 'local-profile': 'origin.serverId', account: 'origin.accountId',
        family: 'artifact.family', access: 'artifact.access' }[mismatch];
      // Exact details also prove that no subject values, ids or secrets escaped.
      expect(failure && !failure.ok ? failure.details : undefined).toEqual({ mismatches: [{ field,
        existing: mismatch === 'machine-absent-stored' || mismatch === 'access' ? 'absent' : 'present',
        expected: mismatch === 'machine-absent-incoming' ? 'absent' : 'present',
      }] });
      expect([...rows.entries()]).toEqual(retained);
    },
  );
});
