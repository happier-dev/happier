import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import nacl from 'tweetnacl';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';

const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () => (
  import('@/plugins/projection/registry/builtIn/locators.testkit')
));
vi.mock('node:fs', async (importOriginal) => (
  createBundledPluginPublicationFsFixture(await importOriginal<typeof import('node:fs')>())
));

// The daemon's control route is another process; it answers with a prepared home or refuses.
const requestHome = vi.hoisted(() => vi.fn<typeof import('@/daemon/controlClient')['requestExecutionRunConnectedServicesMaterialization']>());
vi.mock('@/daemon/controlClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  requestExecutionRunConnectedServicesMaterialization: requestHome,
  releaseExecutionRunConnectedServices: async () => ({ ok: true, released: true }),
}));

import { createActionExecutor, ExecutionRunStartResponseSchema } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { readInstallationXWingPublicKey } from '@/daemon/identity/readInstallationXWingPublicKey';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { projectActionWorkflowSelectionInputV1 } from '@happier-dev/protocol/actions/executor/agentStartAdmission';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { WorkflowRunSignInsV1Schema, sealWorkflowStartEnvironmentsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import type { AgentExecutionRunConversationEventV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { createNativeSessionBoundary } from './testkit/nativeSessionContext';
import { readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import { resolveDetachedRunManagedDefaults } from './resolveDetachedRunManagedDefaults';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { prepareRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { indexAgentRoutingIdsByContributionIdentity, readAgentRoutingIdForContributionIdentity } from '@/plugins/projection/registry/agentRoutingIdentity';
import { buildActionExecutorContextForRpc } from '@/rpc/handlers/_actionDispatchAdapter';
import { acquireExecutionRunRuntimeSnapshot } from '@/rpc/handlers/executionRuns/acquireExecutionRunRuntimeSnapshot';
import { createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR } from '@/daemon/spawn/spawnExplicitEnvKeysMarker';
import { createExecutionRunAccountSettingsSnapshotResolver } from '@/api/machine/resolveExecutionRunAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRecordV1Schema, AcpCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { ApiClient } from '@/api/api';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { createInstalledProjectFiniteRuntime } from '@/daemon/startup/createInstalledProjectFiniteRuntime';
import { readDaemonTerminalPtyConfig } from '@/terminal/pty/config';
import { createTerminalPtySessionManager } from '@/terminal/pty/sessions';
import { createProjectNativeIo } from '@/workspaces/projectSetup/projectNativeIo';
import { createProjectWorkerAdmission } from '@/workspaces/execution/projectWorkerAdmission';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { configuration } from '@/configuration';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { prepareRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { bindHeldWorkflowRun, writeCredentialsTokenOnly } from '@/persistence';
import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';
import { isInstalledAccountExecutionRun, isUnnamedOwnerExecutionRun } from './requesterScope';
import { registerOwnPresets, registerOwnSavedSecrets } from './testkit/presetHome';
import { runRequesterAttributionCase, withAdmittedSessionRun } from './testkit/admittedSessionRun.composed';
import { createRequesterAgentReads } from '@/session/creation/requesterAgentReads';
import { prepareCliRestrictedRunStartContentOmissions } from '@/session/creation/restrictedSessionStart';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

it.each(['attached', 'detached'] as const)('resumes a Run (%s) with the ordinary and secret Preset values after its controller closes', async scope => {
  const detached = scope === 'detached';
  let encryptedRequesterToken: string | undefined;
  let requesterSettingsUnavailable = false;
  let startContentOmissions: Awaited<ReturnType<typeof prepareCliRestrictedRunStartContentOmissions>>;
  await withAdmittedSessionRun({ resume: true, directOwner: true, machineRunOwner: detached,
    machineRunAgentIsolation: requester => ({
      requesterIdentity: { kind: 'isolated', requester, separationRequired: false }, read: () => undefined,
    }),
    registerHomeRoutes: home => {
      if (!detached) return;
      home.post('/v1/actions/:actionId/execution-authorization/verify', async () => ({ ok: true }));
      home.addHook('preValidation', async (request, reply) => {
        if (!encryptedRequesterToken || request.headers.authorization !== `Bearer ${encryptedRequesterToken}`) return;
        if (requesterSettingsUnavailable && request.url === '/v2/account/settings') {
          return reply.code(503).send({ error: 'settings_unavailable' });
        }
        if (request.url === '/v1/account/encryption') return reply.send({ mode: 'e2ee', updatedAt: 1 });
        if (request.url.startsWith('/v1/account/encryption/currentness')) return reply.send({ mode: 'e2ee', version: 1,
          signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
      });
    },
    run: async fixture => {
      const bridge = fixture.bridge!;
      const native = createNativeSessionBoundary();
      fixture.nativeOpen.mockImplementation(native.open);
      const detachedDisposals = vi.fn(async () => {});
      fixture.nativeDetachedOpen.mockImplementation(async () => {
        let publish: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
        return {
          watch(listener) {
            publish = listener;
            listener({ kind: 'provider-session-id', providerSessionId: 'original-preset-thread' });
            return { dispose() {} };
          },
          async send(request) {
            const turnId = request.delivery.turnId;
            publish?.({ kind: 'input-accepted', inputIds: request.inputIds, delivery: request.delivery });
            publish?.({ kind: 'turn-start', turnId, startedBy: 'host' });
            publish?.({ kind: 'message-delta', turnId, channel: 'assistant', text: JSON.stringify({ summary: 'Complete.', sections: [{ title: 'Steps', items: ['Review the change'] }] }) });
            publish?.({ kind: 'turn-complete', turnId });
            return { status: 'admitted' };
          },
          dispose: detachedDisposals,
        };
      });
      const agentId = readAgentRoutingIdForContributionIdentity(indexAgentRoutingIdsByContributionIdentity(
        fixture.admittedRuntime.registry.contributes.agents), fixture.agentIdentity);
      if (!agentId) throw new Error('Missing fixture Agent identity');
      const selection = { profileId: 'original-preset' };
      const receipt = encodeBase64(nacl.randomBytes(32));
      const endpoint = 'https://runner.example';
      const launchProfile = { id: selection.profileId, name: 'Original Preset', environmentVariables: [{ name: 'RUN_ENDPOINT', value: endpoint }],
        createdAt: 1, updatedAt: 1, version: '1.0.0', isBuiltIn: false };
      const startEnvironment = { selection, receipt, values: { PRESET_CHOICE: 'original-value' }, launchProfile };
      const requester = fixture.requesterWorkAttributionV1;
      const startAuthorization = async () => {
        encryptedRequesterToken = fixture.credentials.token;
        const installation = await readOrCreateInstallationIdentity();
        const purpose = { kind: 'external_action' } as const;
        const actionId = 'execution.run.start';
        const reads = { credentials: fixture.credentials, serverHttpBaseUrl: fixture.serverHttpBaseUrl,
          serverIdentityId: 'fixture-home', machineId: requester.machineId, isCurrent: async () => true };
        requesterSettingsUnavailable = true;
        try {
          startContentOmissions = await prepareCliRestrictedRunStartContentOmissions(reads, createRequesterAgentReads(reads).readOperation,
            { backendTarget: { kind: 'builtInAgent', agentId: 'codex' } });
        } finally {
          requesterSettingsUnavailable = false;
        }
        expect(startContentOmissions).toEqual(['skill', 'prompt_library', 'mcp_server', 'git_identity']);
        const requestId = 'preset-run-start';
        const signed = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-start', binding: {
          accountId: requester.accountId, custodianAccountId: 'other-account', admittedMachineRole: 'use',
          authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'e2ee', serverIdentityId: 'fixture-home',
          machineId: requester.machineId, installationId: installation.installationId, actionId, requestId,
          requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: requester.machineId }, fullRequesterStart: true,
        } });
        const authorization = sealExternalActionRequesterAccountContextV1({ authorization: signed, purpose, credentials: { token: fixture.credentials.token },
          transportMaterial: { type: 'dataKey', machineKey: nacl.randomBytes(32) },
          invocation: { caller: { kind: 'host' }, surface: 'cli', authority: 'present_user',
            requesterPolicy: { actionId, requestId, approvalRequired: false } },
          runSignIns: { defaultsByAgentTargetKey: {}, accounts: [], startEnvironments: [startEnvironment], startContentOmissions },
          ...await readOwnInstallationRecipient(installation), randomBytes: nacl.randomBytes });
        const custody = await prepareRequesterAccountActionContext({ authorization, purpose, machineId: requester.machineId,
          installationId: installation.installationId, installationPrivateKey: Buffer.from(installation.privateKey, 'base64url'),
          serverId: requester.serverId, serverIdentityId: 'fixture-home', serverHttpBaseUrl: fixture.serverHttpBaseUrl,
          isCurrent: async () => true, isCustodyCurrent: async () => true, isRetainedCustodyCurrent: async () => true,
          createExecutor: () => createActionExecutor({}) });
        if (!custody) throw new Error('The signed requester was not admitted');
        return custody.authorization;
      };
      const started = await bridge.start({
        sessionId: detached ? null : fixture.session.sessionId, launchProfileId: selection.profileId, intent: detached ? 'plan' : 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId }, instructions: 'Begin the work.',
        permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded',
        ioMode: 'request_response', modelSelection: null, connectedServices: null, promptCredentials: fixture.credentials,
        ...(detached ? { requesterWorkAttributionV1: requester, requesterExecutionAuthorization: await startAuthorization() } : {}),
      }, detached ? undefined : { heldStartEnvironment: startEnvironment });
      if (!detached) {
        await native.waitForInputs(1);
        native.complete();
      }
      await bridge.waitForTerminal(started.runId);
      const run = bridge.getPublic(started.runId);
      expect(run?.status, JSON.stringify(run?.error)).toBe('succeeded');
      expect(run?.startContentOmissions).toEqual(startContentOmissions);
      const opened = (index: number) => detached ? fixture.nativeDetachedOpen.mock.calls[index]?.[0] : native.opens[index];
      expect(opened(0)?.launchEnvironment?.values).toMatchObject({ PRESET_CHOICE: 'original-value', RUN_ENDPOINT: endpoint });
      if (detached) await vi.waitFor(() => expect(detachedDisposals).toHaveBeenCalledOnce());
      else await native.whenDisposed();
      const turn = { message: 'Continue the work.', resume: true } as const;
      expect(await bridge.send(started.runId, turn)).toMatchObject({ ok: false, errorCode: 'saved_secret_unavailable' });
      const replaced = await bridge.send(started.runId, { ...turn,
        startEnvironment: { ...startEnvironment, values: { PRESET_CHOICE: 'replacement-value' } } });
      expect(replaced, JSON.stringify(replaced)).toMatchObject({ ok: true });
      if (!detached) {
        await native.waitForInputs(2);
        native.complete();
      }
      await bridge.waitForTerminal(started.runId);
      expect(bridge.getPublic(started.runId)?.status).toBe('succeeded');
      expect(bridge.getPublic(started.runId)?.startContentOmissions).toEqual(startContentOmissions);
      expect(opened(1)).toMatchObject({ kind: 'resume', launchEnvironment: { values: { PRESET_CHOICE: 'replacement-value', RUN_ENDPOINT: endpoint } } });
    } });
});

const SAMPLE_NAMES = ['EXAMPLE_HOST_VALUE', 'OPENAI_API_KEY'] as const;

/** Compares names, not values. */
function readNames(environment: { values: Readonly<Record<string, string>>; unset: readonly string[] } | undefined) {
  if (!environment) throw new Error('The Agent received no launch environment');
  return {
    present: SAMPLE_NAMES.filter(name => Object.hasOwn(environment.values, name)),
    unset: SAMPLE_NAMES.filter(name => environment.unset.includes(name)),
    path: Object.hasOwn(environment.values, 'PATH'),
    caBundle: Object.hasOwn(environment.values, 'NODE_EXTRA_CA_CERTS'),
    noProxy: Object.hasOwn(environment.values, 'NO_PROXY'),
    agentHome: environment.values.EXAMPLE_AGENT_HOME ?? null,
  };
}

function stubEnvironment() {
  for (const name of SAMPLE_NAMES) vi.stubEnv(name, 'dummy-value');
  vi.stubEnv('NODE_EXTRA_CA_CERTS', '/etc/ssl/dummy-ca.pem');
  vi.stubEnv('NO_PROXY', 'localhost');
  vi.stubEnv('EXAMPLE_AGENT_HOME', '/machine-owner');
  requestHome.mockReset().mockImplementation(async input => ({ ok: true, result: { activationId: input.activationId ?? 'activation',
    env: { EXAMPLE_AGENT_HOME: '/requester' }, connectedServicesBindings: input.connectedServices } }) as never);
}

const PRESET = 'my-preset';
const SECRETS = { own: 'same-id', private: 'computer-owner-only' };
/** A first start imports the Agent's runtime. */
const SLOW = { timeout: 30_000 };

const lentChoice = { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'own' } } };
const lentTo = (agentTargetKey: string) => WorkflowRunSignInsV1Schema.parse({ defaultsByAgentTargetKey: { [agentTargetKey]: { v: 2, bindingsByServiceId: {
  'happier.agent.codex/openai-codex': { source: 'connected', selection: 'group', groupId: 'pool' } } } },
pools: [{ service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'pool', accountId: 'own' }], accounts: [{
  account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'own' },
  content: { kind: 'connectedService', authenticationModeId: 'oauth', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
    payload: { v: 1, values: { accessToken: 'lent-access' } } } }] });

/** The same id in both Accounts, so an Agent read from the wrong one shows by whose name it starts with. */
const agentsNamedFor = (script: string, owner: string) => AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [{ id: 'my-agent', name: 'my-agent', title: 'My Agent',
  launch: { kind: 'command', command: process.execPath, args: [script, owner] }, env: {}, createdAt: 1, updatedAt: 1,
  capabilities: { supportsLoadSession: true, supportsModes: 'no', supportsModels: 'unknown', supportsConfigOptions: 'unknown', promptImageSupport: 'no' } }] });

/** Notes whose Agent started and with which key, and tells that key in its answer. */
function writeOwnAgent(directory: string) {
  return writeAcpTestAgentScript({ dir: directory, fileName: 'my-agent.mjs', source: `
    import { appendFileSync } from 'node:fs';
    import { createInterface } from 'node:readline';
    appendFileSync(${JSON.stringify(join(directory, 'started-as'))}, process.argv[2] + ' ' + process.env.MY_AGENT_KEY + '\\n');
    if (process.env.WORKFLOW_PRESET) appendFileSync(${JSON.stringify(join(directory, 'workflow-preset-used'))}, process.env.WORKFLOW_PRESET + '\\n');
    for await (const line of createInterface({ input: process.stdin })) {
      const request = JSON.parse(line);
      if (request.id === undefined) continue;
      if (request.method === 'session/prompt') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: {
        sessionId: 'my-agent', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text',
          text: JSON.stringify({ summary: 'My key is ' + process.env.MY_AGENT_KEY + '.', sections: [] }) } } } }) + '\\n');
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: request.method === 'initialize'
        ? { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true } } : request.method === 'session/new' ? { sessionId: 'my-agent' }
        : request.method === 'session/prompt' ? { stopReason: 'end_turn' } : {} }) + '\\n');
    }` });
}

const filtered = { present: [], unset: [...SAMPLE_NAMES], path: true, caBundle: true, noProxy: true, agentHome: '/requester' };
const inherited = { present: [...SAMPLE_NAMES], unset: [], path: true, caBundle: true, noProxy: true, agentHome: '/machine-owner' };

it.each([
  { requesterKind: 'requester B', installedAccountId: 'account-a', encrypted: false, expected: filtered },
  // Their Account's key never reaches this computer, so nothing here can read the Preset their Crew row names.
  { requesterKind: 'requester B with an encrypted Account, from a Crew row', installedAccountId: 'account-a', encrypted: true, expected: filtered },
  { requesterKind: 'requester A', installedAccountId: undefined, encrypted: false, expected: inherited },
  { requesterKind: 'encrypted requester B, for an own Agent their device sent', installedAccountId: 'account-a', encrypted: true, ownAgent: 'sent', expected: filtered },
  { requesterKind: 'encrypted requester B, for a Workflow Run with an explicit Preset', installedAccountId: 'account-a', encrypted: true,
    ownAgent: 'sent with the Workflow', workflowPreset: 'explicit', expected: filtered },
  { requesterKind: 'encrypted requester B, for a held Workflow Run with an inherited Preset', installedAccountId: 'account-a', encrypted: true,
    ownAgent: 'sent with the Workflow', workflowPreset: 'inherited', expected: filtered },
  { requesterKind: 'encrypted requester B, for an own Agent nobody sent', installedAccountId: 'account-a', encrypted: true, ownAgent: 'not sent', expected: filtered },
])('resolves the launch environment of a detached Run for $requesterKind', async ({ installedAccountId, encrypted, ownAgent, workflowPreset, expected }) => {
  stubEnvironment();
  let answersEncrypted = false;
  let script = '';
  let guestToken = '';
  await withAdmittedSessionRun({ directOwner: true, machineRunOwner: true,
    ...(ownAgent ? { runtimePluginIds: ['happier.agent.custom-acp'], acpCatalog: (directory: string) => {
      script = writeOwnAgent(directory);
      return agentsNamedFor(script, 'guest');
    } } : {}),
    registerHomeRoutes: home => {
      registerOwnPresets(PRESET, 'PRESET_CHOICE')(home);
      registerOwnSavedSecrets(SECRETS, 'account-a')(home);
      home.addHook('preValidation', async (request, reply) => {
        if (guestToken && request.headers.authorization !== `Bearer ${guestToken}`) {
          if (request.url.startsWith('/v1/account/encryption/currentness')) return reply.send({ mode: 'plain', version: 1,
            signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
          if (request.url === ACP_CATALOG_ROWS_ROUTE_V1) return reply.send(AcpCatalogRowReadResponseV1Schema.parse({ status: 'present', revision: 1,
            content: { t: 'plain', v: agentsNamedFor(script, 'computer-owner') } }));
        }
        if (!answersEncrypted) return;
        if (request.url === '/v1/account/encryption') return reply.send({ mode: 'e2ee', updatedAt: 1 });
        if (request.url.startsWith('/v1/account/encryption/currentness')) return reply.send({ mode: 'e2ee', version: 1,
          signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
      });
    },
    // The launch runs without Agent isolation.
    machineRunAgentIsolation: requester => ({
      requesterIdentity: { kind: 'isolated', requester, separationRequired: installedAccountId !== undefined },
      read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) }),
    run: async fixture => {
    const requester = fixture.requesterWorkAttributionV1;
    const custodianAccountId = installedAccountId ?? requester.accountId;
    const agentId = readAgentRoutingIdForContributionIdentity(indexAgentRoutingIdsByContributionIdentity(
      fixture.admittedRuntime.registry.contributes.agents), fixture.agentIdentity)!;
    // The daemon signs in as the computer's own Account, whose Preset of the same id holds another value.
    const custodianToken = `header.${Buffer.from(JSON.stringify({ sub: custodianAccountId, session: 'computer-owner-terminal' })).toString('base64url')}.signature`;
    const custodianCredentials = { token: custodianToken, encryption: null };
    if (installedAccountId) setActiveAccountSettingsSnapshot({ ...getActiveAccountSettingsSnapshot()!,
      scopeKey: resolveAccountSettingsScopeKey(custodianCredentials) });
    answersEncrypted = encrypted;
    if (ownAgent) {
      guestToken = fixture.credentials.token;
      await writeCredentialsTokenOnly(custodianCredentials);
    }
    const accountSettings = createExecutionRunAccountSettingsSnapshotResolver({ machineId: requester.machineId,
      serverHttpBaseUrl: fixture.serverHttpBaseUrl, isOwnerCurrent: () => true, onSettings: () => {},
      // The computer itself, as its daemon knows it.
      readHostAgentExecutionContext: async () => ({ isolationEnabled: false, requesterIdentity: { kind: 'isolated', separationRequired: false,
        requester: { serverId: 'fixture-home', accountId: custodianAccountId, machineId: requester.machineId, installationId: (await readOrCreateInstallationIdentity()).installationId } } }),
      readCredentials: async () => installedAccountId ? custodianCredentials : fixture.credentials });
    const bridge = new ExecutionRunHostBridge({ parentProvider: agentId, cwd: fixture.directory, machineId: requester.machineId,
      sendAcp: async () => {}, runtimeAccountId: custodianAccountId,
      resolveAccountSettingsSnapshot: accountSettings,
      resolveExecutionRunProfileCatalog: () => acquireExecutionRunRuntimeSnapshot({ sessionId: null, machineId: requester.machineId }) });
    // This Agent signs in by itself, so a guest's start that names no account isn't refused. Its running plugin says so.
    const { registry } = fixture.admittedRuntime;
    const acquireEntry = registry.acquireAgentCatalogEntry!;
    vi.spyOn(registry, 'acquireAgentCatalogEntry').mockImplementation(async id => {
      const entry = await acquireEntry(id);
      return id !== agentId || !entry ? entry : { ...entry,
        getCliAuthSpec: async () => ({ binaryNames: [], isSafeForBackgroundChecks: true, observesLocalCredentials: true as const }),
        getConnectedServiceStateSharingDescriptor: async () => ({ providerId: agentId, providerSupportStatus: 'supported' as const,
          nativeHome: { environmentKey: 'EXAMPLE_AGENT_HOME', defaultRelativePath: '.example', materializedDirectoryName: 'example-home' },
          config: { supported: false, modes: [], entries: [] },
          state: { supported: false, modes: [], entries: [], symlinkUnavailableDegradePolicy: 'block_continuity' as const },
          authIsolation: { mode: 'materialized_home' as const, secretEntries: [] } }) };
    });
    const installation = await readOrCreateInstallationIdentity();
    const purpose = { kind: 'external_action' } as const;
    const signed = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-start', binding: {
      accountId: requester.accountId, custodianAccountId, admittedMachineRole: installedAccountId ? 'use' : 'manage',
      authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: encrypted ? 'e2ee' : 'plain', serverIdentityId: 'fixture-home',
      machineId: requester.machineId, installationId: installation.installationId, actionId: 'execution.run.start',
      requestId: 'detached-start', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: requester.machineId },
      ...(encrypted ? { fullRequesterStart: true } : {}),
    } });
    const lentToRun = lentTo(buildBackendTargetKeyV2({ kind: 'agent', identity: fixture.agentIdentity }));
    const recipient = await readOwnInstallationRecipient(installation);
    const seal = (brought: Partial<Parameters<typeof sealExternalActionRequesterAccountContextV1>[0]>) => sealExternalActionRequesterAccountContextV1({ authorization: signed, purpose, credentials: { token: fixture.credentials.token },
      ...(encrypted ? { ...brought,
        transportMaterial: { type: 'dataKey' as const, machineKey: nacl.randomBytes(32) },
        invocation: { caller: { kind: 'host' as const }, surface: 'cli' as const, authority: 'present_user' as const, requesterPolicy: {
          actionId: 'execution.run.start' as const, requestId: 'detached-start', approvalRequired: false } } } : {}),
      ...recipient, randomBytes: nacl.randomBytes });
    const admit = async (authorization: ReturnType<typeof seal>) => await prepareRequesterAccountActionContext({ authorization, purpose, machineId: requester.machineId,
      installationId: installation.installationId, installationPrivateKey: Buffer.from(installation.privateKey, 'base64url'),
      serverId: requester.serverId, serverIdentityId: 'fixture-home', serverHttpBaseUrl: fixture.serverHttpBaseUrl,
      isCurrent: async () => true, isCustodyCurrent: async () => true, isRetainedCustodyCurrent: async () => true,
      createExecutor: () => createActionExecutor({}) });
    const ownAgents = ownAgent ? [{ definition: agentsNamedFor(script, 'guest').definitions[0]!, secretEnvironment: { MY_AGENT_KEY: 'guest-agent-key' } }] : [];
    const custody = await admit(seal({ runSignIns: { ...lentToRun, ...(ownAgent === 'sent' ? { ownAgents } : {}) } }));
    if (!custody) throw new Error('The signed requester was not admitted');
    // The guest's device has already armed the Workflow. The child uses the installation-held copy.
    const workflowId = 'workflow';
    const heldProfileId = workflowPreset === 'explicit' ? 'explicit-preset' : 'inherited-preset';
    const holdWorkflow = async () => {
      const startEnvironments = await sealWorkflowStartEnvironmentsV1({
        environments: [{ selection: { profileId: heldProfileId }, values: { WORKFLOW_PRESET: heldProfileId } }],
        scope: { homeId: 'fixture-home', accountId: requester.accountId, runId: workflowId, installationId: installation.installationId },
        recipientXWingPublicKey: decodeBase64(await readInstallationXWingPublicKey(installation), 'base64url'),
        randomBytes: nacl.randomBytes,
      });
      const admittedAccount = readRequesterAccountActionContext(custody.authorization)!;
      const runDataKey = nacl.randomBytes(32);
      const prepared = await prepareRequesterSessionBootstrap({ admittedAccount,
        attribution: { ...requester, installationId: installation.installationId }, homeServerIdentityId: 'fixture-home',
        machineAdmission: { actorAccountId: requester.accountId, custodianAccountId }, ownRequestEvidence: { kind: 'admitted' }, verifyMachineAdmissionCurrent: async () => true,
        boundary: { serverId: requester.serverId, serverHttpBaseUrl: fixture.serverHttpBaseUrl, happyHomeDir: configuration.happyHomeDir },
        credentials: bindHeldWorkflowRun({ ...admittedAccount.credentials }, { runId: workflowId, birth: { runDataKey: encodeBase64(runDataKey),
          dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'workflow-run', contentRoot: nacl.randomBytes(32),
            dataKey: runDataKey, randomBytes: nacl.randomBytes })), launchFacts: { workDepthLimit: 3 },
          launchProfiles: [{ id: heldProfileId, name: heldProfileId, environmentVariables: [],
            createdAt: 1, updatedAt: 1, version: '1.0.0', isBuiltIn: false }],
          signIns: { ...lentToRun, ownAgents, startEnvironments } } }) });
      if (!prepared) throw new Error('The Workflow is not held');
      onTestFinished(async () => { await prepared.cleanupOnFailure(); });
      return { requesterSessionBootstrap: prepared.admitted };
    };
    const held = ownAgent === 'sent with the Workflow' ? await holdWorkflow() : {};
    const actions = createExecutionRunRpcActionExecutor({ manager: bridge, isExecutionRunsEnabled: () => true,
      policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
      context: { cwd: fixture.directory, sessionId: null, serverId: requester.serverId, serverUrl: fixture.serverHttpBaseUrl,
        runtimeAccountId: custodianAccountId, readPromptCredentials: () => fixture.credentials,
        // As the Machine host does: the launch keeps the signed starter.
        resolveProjectLaunchContext: async context => context.signal ? {
          ingress: { ...context, ...held, signal: context.signal, localActionContext: { ...context } },
          ...(held.requesterSessionBootstrap ? { requester: { bootstrap: held.requesterSessionBootstrap,
            isCurrent: held.requesterSessionBootstrap.isCurrent } } : {}),
          isCurrent: () => !context.signal!.aborted,
          resolveRuntime: async () => {
            if (!ownAgent || ownAgent === 'not sent') { if (ownAgent) return null; throw new Error('This Run has no Project'); }
            return await createInstalledProjectFiniteRuntime({ api: await ApiClient.create(custodianCredentials), credentials: custodianCredentials,
              externalActionAccountId: custodianAccountId, finiteServerId: requester.serverId, finiteServerHttpBaseUrl: fixture.serverHttpBaseUrl,
              registeredMachineId: requester.machineId, admission: createProjectWorkerAdmission({ machineId: requester.machineId,
                admissionDrain: createDaemonAdmissionDrain(),
                readPolicy: async () => ({ status: 'ready', policy: { accepting: true, runAtMost: 1 }, source: 'default', metadataVersion: 1 }) }),
              nativeIo: createProjectNativeIo({}), successHomeDir: join(fixture.directory, 'success'), isCurrent: async () => true,
              prepareBetween: async () => { throw new Error('No Workspace sync here'); }, resolveCurrentMachineExecutionOriginContext: async () => null,
            })({ operationRuntime: createHostActionOperationRuntime({ machineId: requester.machineId, resolveAccountId: async () => custodianAccountId,
              supportsCoreCancellation: () => true, custodyBinding: { serverId: requester.serverId, installationId: installation.installationId } }),
            terminalSessions: createTerminalPtySessionManager({ config: readDaemonTerminalPtyConfig({}).sessionManager,
              ptyProvider: { spawn: () => { throw new Error('No terminal here'); } } }) }, { ...context, signal: context.signal! });
          } } : null } });
    const start = (intent: 'plan' | 'review' | 'agent', secret: string = SECRETS.own, callerInputAuthorization = custody.authorization) => actions.execute('execution.run.start',
      projectActionWorkflowSelectionInputV1('execution.run.start', {
      sessionId: null, intent, ...(intent === 'review' ? { intentInput: { engineIds: [agentId], instructions: 'Review.', changeType: 'all' } } : {}), backendTarget: ownAgent ? { kind: 'configuredAcpBackend', backendId: 'my-agent' } : { kind: 'agent', identity: fixture.agentIdentity },
      instructions: 'Inspect.', permissionMode: 'read_only', retentionPolicy: intent === 'agent' ? 'resumable' : 'ephemeral', runClass: 'bounded',
      ioMode: 'request_response', modelSelection: null, connectedServices: null,
      ...(workflowPreset === 'explicit' ? { launchProfileId: heldProfileId } : ownAgent ? {} : { launchProfileId: PRESET }),
      ...(encrypted ? {} : { presetSecretReferences: { PRESET_SECRET: formatSharedSavedSecretRefV1(secret) } }),
    }, workflowPreset === 'inherited' ? { profileId: heldProfileId } : undefined), workflowPreset
      ? { ...buildWorkflowActionContext({ runId: workflowId, authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } }, requester),
        signal: new AbortController().signal,
        agentStartContext: {
          caller: { kind: 'originless', runId: workflowId, runDepth: 0 },
          baseline: { machineId: requester.machineId, directory: fixture.directory },
          callerPermissionCeiling: 'default', ledSubtreeSessionIds: [], workDepthLimit: 3, roles: {},
        } }
      : buildActionExecutorContextForRpc({ actionId: 'execution.run.start', serverId: requester.serverId,
      callerAuthority: 'present_user', callerInputAuthorization, localActionContext: { surface: 'rpc',
        ...(encrypted ? { startedCrewRunRow: { rowId: 'build', title: 'Build', job: 'Build it.' } } : {}) },
      signal: new AbortController().signal, machineAdmission: { actorAccountId: requester.accountId, custodianAccountId, machineId: requester.machineId,
        installationId: installation.installationId, role: installedAccountId ? 'use' : 'manage', encryptionMode: encrypted ? 'e2ee' : 'plain' },
      verifyMachineAdmissionCurrent: async () => true }));
    // Its findings would need a key that only a Review's own start brings.
    if (encrypted && !workflowPreset) {
      await expect(start('review')).resolves.toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable' });
      const reviewDataKey = nacl.randomBytes(32);
      const withReviewKey = await admit(seal({ reviewRunKey: { discussionId: 'discussion', reviewDataKey: encodeBase64(reviewDataKey),
        dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'discussion', contentRoot: nacl.randomBytes(32),
          dataKey: reviewDataKey, randomBytes: nacl.randomBytes })) } }));
      if (!withReviewKey) throw new Error('The Review with its key was not admitted');
      try { expect(await start('review', SECRETS.own, withReviewKey.authorization)).not.toMatchObject({ errorCode: 'requester_account_material_unavailable' }); }
      finally { await withReviewKey.dispose(); }
      // A Run that names no account works with the default the person's own device sent, not with one looked up here.
      // That default is a Pool, and the Run uses the account the Pool used at the start.
      const defaults = await resolveDetachedRunManagedDefaults({ sessionId: null, intent: 'plan',
        backendTarget: { kind: 'agent', identity: fixture.agentIdentity }, permissionMode: 'read_only', retentionPolicy: 'ephemeral',
        runClass: 'bounded', ioMode: 'request_response', projectLaunchContext: { isCurrent: async () => true,
          resolveRuntime: async () => { throw new Error('This Run has no Project'); },
          ingress: { signal: new AbortController().signal, localActionContext: { surface: 'cli', authority: 'present_user',
            externalActionExecutionAuthorization: custody.authorization } } },
      }, { machineId: requester.machineId, agentSandbox: { machineIsolation: null, machineIsolationPolicy: null, nativeSandboxAvailable: false } });
      expect(defaults?.connectedServices).toEqual(lentChoice);
    }
    // The computer's owner has this one; the person who starts the Run doesn't.
    if (installedAccountId && !encrypted) {
      const refused = await start('plan', SECRETS.private);
      expect(refused).toMatchObject({ ok: false, errorCode: 'provider_secret_missing' });
      expect(JSON.stringify(refused)).not.toContain('-secret');
      expect(bridge.listPublic()).toEqual([]);
    }
    const result = await start(ownAgent === 'sent' ? 'agent' : 'plan');
    if (!result.ok) throw new Error(`Start refused: ${JSON.stringify(result)}`);
    const { runId } = ExecutionRunStartResponseSchema.parse(result.result);
    try {
      if (ownAgent) {
        await vi.waitFor(() => expect(bridge.getPublic(runId)?.status).not.toBe('running'), SLOW);
        if (workflowPreset) {
          expect(await readFile(join(fixture.directory, 'workflow-preset-used'), 'utf8').catch(() => null),
            JSON.stringify(bridge.getPublic(runId)?.error)).toBe(heldProfileId + '\n');
        }
        // Never the computer owner's Agent of the same id. It has its key, and what it says about it is masked.
        expect({ startedAs: await readFile(join(fixture.directory, 'started-as'), 'utf8').catch(() => null), code: bridge.getPublic(runId)?.error?.code })
          .toEqual(ownAgent !== 'not sent' ? { startedAs: 'guest guest-agent-key\n', code: undefined } : { startedAs: null, code: 'own_agent_unavailable_on_machine' });
        expect(JSON.stringify([bridge.get(runId), await readRetainedExecutionRunRecord(runId)])).not.toContain('guest-agent-key');
        expect(Object.values(process.env)).not.toContain('guest-agent-key');
        // Nothing of the Agent stays after the Run, so reopening it says what helps, and the owner's Agent doesn't start instead.
        if (ownAgent === 'sent') {
          await bridge.waitForTerminal(runId);
          const later = await admit(seal({}));
          if (!later) throw new Error('The later message was not admitted');
          await expect(bridge.send(runId, { message: 'And now?', resume: true, projectLaunchContext: { isCurrent: () => true, resolveRuntime: async () => null,
            ingress: { signal: new AbortController().signal, callerInputAuthorization: later.authorization, localActionContext: { surface: 'rpc', authority: 'present_user' },
              machineAdmission: { actorAccountId: requester.accountId, custodianAccountId, machineId: requester.machineId, installationId: installation.installationId, role: 'use', encryptionMode: 'e2ee' } } } }))
            .resolves.toMatchObject({ ok: false, errorCode: 'own_agent_unavailable_on_machine', error: expect.stringContaining('Start a new Run') });
          await later.dispose();
          expect(await readFile(join(fixture.directory, 'started-as'), 'utf8')).toBe('guest guest-agent-key\n');
        }
        return;
      }
      if (encrypted) {
        await bridge.waitForTerminal(runId);
        expect(bridge.getPublic(runId)?.error?.code).toBe('profile_resume_unavailable');
        expect(fixture.nativeDetachedOpen).not.toHaveBeenCalled();
        return;
      }
      await vi.waitFor(() => expect(fixture.nativeDetachedOpen, JSON.stringify(bridge.getPublic(runId)?.error)).toHaveBeenCalledTimes(1), SLOW);
      expect(bridge.get(runId)?.requesterWorkAttributionV1?.accountId).toBe(requester.accountId);
      const { launchEnvironment } = fixture.nativeDetachedOpen.mock.calls[0]![0];
      expect(readNames(launchEnvironment)).toEqual(expected);
      expect(launchEnvironment?.values.PRESET_CHOICE).toBe(`${requester.accountId}-value`);
      expect(launchEnvironment?.values.PRESET_SECRET).toBe(`${requester.accountId}-secret`);
      expect(JSON.stringify(bridge.get(runId))).not.toContain(`${requester.accountId}-value`);
      expect(JSON.stringify([bridge.get(runId), await readRetainedExecutionRunRecord(runId)])).not.toContain(`${requester.accountId}-secret`);
    } finally {
      await bridge.stop(runId);
      await bridge.waitForTerminal(runId);
      await bridge.dispose();
      await custody.dispose();
      await accountSettings.dispose();
    }
  } });
});

it.each([
  { starter: 'requester B', other: true, chosen: [], expected: filtered },
  { starter: 'requester A', other: false, chosen: [], expected: inherited },
  { starter: 'requester B with Session values', other: true, chosen: SAMPLE_NAMES, expected: filtered },
  { starter: 'requester A with Session values', other: false, chosen: SAMPLE_NAMES, expected: inherited },
])('resolves the launch environment of a Session Run for $starter', async ({ other, chosen, expected }) => {
  stubEnvironment();
  vi.stubEnv(HAPPIER_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR, JSON.stringify(chosen));
  await withAdmittedSessionRun({ directOwner: true, run: async fixture => {
    const requester = other ? { ...fixture.requesterWorkAttributionV1, accountId: 'account-b' } : fixture.requesterWorkAttributionV1;
    const { runId } = await fixture.start({ requesterWorkAttributionV1: requester });
    try {
      await vi.waitFor(() => expect(fixture.nativeOpen, JSON.stringify(fixture.bridge!.getPublic(runId)?.error)).toHaveBeenCalledTimes(1), SLOW);
      expect(readNames(fixture.nativeOpen.mock.calls[0]![0].launchEnvironment)).toEqual(expected);
    } finally {
      await fixture.bridge!.stop(runId);
      await fixture.bridge!.waitForTerminal(runId);
    }
  } });
});

// A guest's Session is signed in as the guest, so its Run looks like the person's own. The daemon's
// private custody names whose computer it is. What the Session's process holds is already only the guest's.
it.each([
  { person: 'a guest', computerOwnerAccountId: 'computer-owner', expected: { ...inherited, agentHome: '/requester' } },
  { person: 'the computer\'s owner', computerOwnerAccountId: 'bob', expected: inherited },
])('starts a Run of $person in their own Session in their own Agent home', async ({ computerOwnerAccountId, expected }) => {
  stubEnvironment();
  await runRequesterAttributionCase('protected child', false, { directOwner: true, computerOwnerAccountId, run: async fixture => {
    const { runId } = await fixture.start({ requesterWorkAttributionV1: fixture.requesterWorkAttributionV1 });
    try {
      await vi.waitFor(() => expect(fixture.nativeOpen, JSON.stringify(fixture.bridge!.getPublic(runId)?.error)).toHaveBeenCalledTimes(1));
      expect(readNames(fixture.nativeOpen.mock.calls[0]![0].launchEnvironment)).toEqual(expected);
    } finally {
      await fixture.bridge!.stop(runId);
      await fixture.bridge!.waitForTerminal(runId);
    }
  } });
});

it.each([true, false])("starts a guest's own Agent in a Run of their Session on another person's computer only when their device sent it (sent: %s)", async sent => {
  stubEnvironment();
  let script = '';
  await runRequesterAttributionCase('protected child', false, { directOwner: true, computerOwnerAccountId: 'computer-owner', runtimePluginIds: ['happier.agent.custom-acp'],
    // This computer can't read the guest's own Agents.
    acpCatalog: directory => { script = writeOwnAgent(directory); return AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [] }); },
    readBroughtAgents: async ({ definitionId }) => ({ brought: sent && definitionId === 'my-agent'
      ? { accountId: 'bob', agents: [{ definition: agentsNamedFor(script, 'guest').definitions[0]!, secretEnvironment: { MY_AGENT_KEY: 'guest-agent-key' } }] } : null }),
    run: async fixture => {
      const { runId } = await fixture.start({ intent: 'plan', requesterWorkAttributionV1: fixture.requesterWorkAttributionV1, connectedServices: undefined,
        backendTarget: { kind: 'configuredAcpBackend', backendId: 'my-agent' } });
      const run = await fixture.bridge!.waitForTerminal(runId);
      expect({ startedAs: await readFile(join(fixture.directory, 'started-as'), 'utf8').catch(() => null), code: fixture.bridge!.getPublic(runId)?.error?.code }, JSON.stringify(run))
        .toEqual(sent ? { startedAs: 'guest guest-agent-key\n', code: undefined } : { startedAs: null, code: 'ACP_CATALOG_UNAVAILABLE' });
      expect(JSON.stringify([fixture.bridge!.get(runId), await readRetainedExecutionRunRecord(runId)])).not.toContain('guest-agent-key');
      expect(Object.values(process.env)).not.toContain('guest-agent-key');
    } });
});

it.each([
  { person: 'a guest', source: 'protected child', computerOwnerAccountId: 'computer-owner', value: 'bob-value' },
  { person: 'the computer\'s owner', source: 'ordinary accepted marker', computerOwnerAccountId: undefined, value: 'alice-value' },
] as const)('opens a Session Run of $person with the values of their own Preset', async ({ source, computerOwnerAccountId, value }) => {
  stubEnvironment();
  await runRequesterAttributionCase(source, false, { directOwner: true, registerHomeRoutes: registerOwnPresets(PRESET, 'PRESET_CHOICE'),
    ...(computerOwnerAccountId ? { computerOwnerAccountId } : {}), run: async fixture => {
      const { runId } = await fixture.start({ requesterWorkAttributionV1: fixture.requesterWorkAttributionV1, launchProfileId: PRESET });
      try {
        await vi.waitFor(() => expect(fixture.nativeOpen, JSON.stringify(fixture.bridge!.getPublic(runId)?.error)).toHaveBeenCalledTimes(1), SLOW);
        expect(fixture.nativeOpen.mock.calls[0]![0].launchEnvironment?.values.PRESET_CHOICE).toBe(value);
      } finally {
        await fixture.bridge!.stop(runId);
        await fixture.bridge!.waitForTerminal(runId);
      }
    } });
});

it('names the unreadable Preset without opening another person’s Run with the Session Account’s values', async () => {
  stubEnvironment();
  await withAdmittedSessionRun({ directOwner: true, registerHomeRoutes: registerOwnPresets(PRESET, 'PRESET_CHOICE'), run: async fixture => {
    const { runId } = await fixture.start({ launchProfileId: PRESET,
      requesterWorkAttributionV1: { ...fixture.requesterWorkAttributionV1, accountId: 'account-b' } });
    await fixture.bridge!.waitForTerminal(runId);
    expect(fixture.bridge!.getPublic(runId)?.error?.code).toBe('profile_resume_unavailable');
    expect(fixture.nativeOpen).not.toHaveBeenCalled();
  } });
});

it.each([
  { origin: 'names no Account', receipt: undefined, expected: inherited },
  { origin: 'has a receipt without an owner', receipt: 'writer', expected: { ...filtered, agentHome: null } },
  { origin: 'has the owner receipt', receipt: 'owner', expected: inherited },
  { origin: 'has the owner receipt and Machine admission', receipt: 'admitted owner', expected: inherited },
  { origin: 'names another person', receipt: 'admitted guest', expected: filtered },
] as const)('records the Account when a Session start $origin', async ({ receipt, expected }) => {
  stubEnvironment();
  await withAdmittedSessionRun({ directOwner: true, run: async fixture => {
    const { serverId, accountId, machineId, installationId } = fixture.requesterWorkAttributionV1;
    const { sessionId } = fixture.session;
    const bridge = fixture.bridge!;
    const actions = createExecutionRunRpcActionExecutor({ manager: bridge, isExecutionRunsEnabled: () => true,
      policy: resolveExecutionRunPolicy(),
      context: { cwd: fixture.directory, sessionId, machineId, serverId, serverUrl: fixture.serverHttpBaseUrl,
        runtimeAccountId: accountId, readPromptCredentials: () => fixture.credentials,
        readHomeServerIdentityId: () => 'fixture-home',
        readRequesterWorkAttributionV1: async () => fixture.requesterWorkAttributionV1 } });
    const result = await actions.execute('execution.run.start', {
      sessionId, intent: 'delegate', backendTarget: { kind: 'agent', identity: fixture.agentIdentity },
      instructions: 'Inspect.', permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded',
      ioMode: 'request_response', modelSelection: null, connectedServices: null,
    }, buildActionExecutorContextForRpc({ actionId: 'execution.run.start', defaultSessionId: sessionId, serverId,
      callerAuthority: 'present_user', runtimeAccountId: accountId,
      ...(receipt ? { rpcSessionAuthorization: { kind: 'session.write', sessionId,
        ...(receipt === 'writer' || receipt === 'admitted guest' ? {} : { authority: 'sessionOwner' as const }) } } : {}),
      ...(receipt === 'admitted owner' || receipt === 'admitted guest' ? { machineAdmission: {
        actorAccountId: receipt === 'admitted guest' ? 'account-b' : accountId, custodianAccountId: accountId,
        machineId, installationId, role: 'manage', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true } : {}) }));
    if (!result.ok) throw new Error(`Start refused: ${JSON.stringify(result)}`);
    const { runId } = ExecutionRunStartResponseSchema.parse(result.result);
    try {
      await vi.waitFor(() => expect(fixture.nativeOpen, JSON.stringify(bridge.getPublic(runId)?.error)).toHaveBeenCalledTimes(1));
      expect(readNames(fixture.nativeOpen.mock.calls[0]![0].launchEnvironment)).toEqual(expected);
      expect(bridge.get(runId)?.admittedAccountId).toBe(receipt === 'admitted guest' ? 'account-b' : expected === inherited ? accountId : null);
      expect(bridge.get(runId)?.launch?.actionRequestAttributionV1?.requester?.accountId)
        .toBe(receipt === 'admitted guest' ? 'account-b' : undefined);
    } finally {
      await bridge.stop(runId);
      await bridge.waitForTerminal(runId);
    }
  } });
});

const attribution = { serverId: 'home', machineId: 'machine', installationId: 'installation' };
const own = { requesterWorkAttributionV1: { ...attribution, accountId: 'account-a' } };

it('matches a Run to the installed Account by its retained requester', () => {
  const other = { ...attribution, accountId: 'account-b' };
  const matches = (run: Parameters<typeof isInstalledAccountExecutionRun>[0]['run']) =>
    isInstalledAccountExecutionRun({ run, installedAccountId: 'account-a' });
  expect(matches(own)).toBe(true);
  expect(matches({ admittedAccountId: 'account-a' })).toBe(true);
  expect(matches({ ...own, nativeRequester: null })).toBe(false);
  expect(matches({ ...own, admittedAccountId: null })).toBe(false);
  expect(matches({ requesterWorkAttributionV1: other })).toBe(false);
  expect(matches({ admittedAccountId: 'account-a', requesterWorkAttributionV1: other })).toBe(false);
  expect(matches({ ...own, nativeRequester: { kind: 'isolated', separationRequired: true, requester: other } })).toBe(false);
});

it('does not match a Run whose record names no Account', () => {
  expect(isInstalledAccountExecutionRun({ run: {}, installedAccountId: 'account-a' })).toBe(false);
  expect(isInstalledAccountExecutionRun({ run: undefined, installedAccountId: 'account-a' })).toBe(false);
  // The launch of a resumed Run names the person resuming it.
  expect(isInstalledAccountExecutionRun({ run: {}, installedAccountId: 'account-a', launch: { ingress: {
    machineAdmission: { actorAccountId: 'account-a', custodianAccountId: 'account-a', machineId: 'machine',
      installationId: 'installation', role: 'manage', encryptionMode: 'plain' } } } })).toBe(false);
});

it('matches no Run while the installed Account is unknown', () => {
  expect(isInstalledAccountExecutionRun({ run: {}, installedAccountId: undefined })).toBe(false);
  expect(isInstalledAccountExecutionRun({ run: own, installedAccountId: undefined })).toBe(false);
});

it('refuses a Run for another Account when its own home cannot be prepared', async () => {
  stubEnvironment();
  requestHome.mockResolvedValue({ ok: false, errorCode: 'requester_agent_credential_isolation_unavailable' } as never);
  await withAdmittedSessionRun({ directOwner: true, run: async fixture => {
    const { runId } = await fixture.start({ requesterWorkAttributionV1: { ...fixture.requesterWorkAttributionV1, accountId: 'account-b' } });
    await vi.waitFor(() => expect(fixture.bridge!.get(runId)?.status).not.toBe('running'));
    expect(fixture.bridge!.get(runId)?.error).toMatchObject({ code: 'requester_agent_credential_isolation_unavailable' });
    expect(fixture.nativeOpen).not.toHaveBeenCalled();
  } });
});

it('lists the only Runs without an Account that keep the Machine’s own Agent home', () => {
  const producers: Record<string, Parameters<typeof isUnnamedOwnerExecutionRun>[0]> = {
    'saved before the Account was recorded': {},
    'Session receipt that names no owner': { admittedAccountId: null, admittedWithoutAccount: 'session_receipt' },
    'admission that names no Account': { admittedAccountId: null },
    'saved requester without an Account stamp': { requesterWorkAttributionV1: { ...attribution, accountId: 'account-b' } },
    'refused native requester': { nativeRequester: null },
    'saved starter': { personStarterAccountId: 'account-b' },
    'no Run record': undefined,
  };
  expect(Object.keys(producers).filter(name => isUnnamedOwnerExecutionRun(producers[name])))
    .toEqual(['saved before the Account was recorded', 'Session receipt that names no owner']);
});
