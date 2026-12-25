import axios from 'axios';
import fastify from 'fastify';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';
import nacl from 'tweetnacl';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1, ExternalActionExecutionAuthorizationV1Schema, sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { loadPromptLibraryCatalogV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1, PromptLibraryRowsListResponseV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { ConnectedAccountCatalogRowReadResponseV1Schema } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { HomeSessionDefaultsProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionCreationTargetPreparationRequestV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';
import { WorkflowAcceptedSnapshotV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { getResolvedContributionRegistryForPlugin } from '@/plugins/projection/registry/builtIn/snapshot';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import * as multiDaemon from '@/daemon/multiDaemon';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { prepareSessionCreationTarget } from '@/session/creation/prepareSessionCreationTarget';
import { configuration } from '@/configuration';
import { SpawnDaemonSessionRequestSchema } from '@/rpc/handlers/spawnSessionOptionsContract';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { commitActivePromptLibraryCatalog, getActiveAccountSettingsSnapshotLifetimeToken,
  resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { bootstrapAccountSettingsContext, resetInMemoryAccountSettingsContextForTests } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createMachineFixture, createPlainMachineRowFixture } from '../../../../ui/sources/dev/testkit/fixtures/machineFixtures';
import { createProductionDaemonWorkflowRuntime } from './daemonRuntime';
import { createWorkflowRunStorageTestkit, type WorkflowRunStorageTestkitOperation } from './workflowRunStorage.testkit';

const VERIFY = '/v1/actions/workflow.run.start/execution-authorization/verify';
const [accountId, machineId, serverId, home] = ['account-1', 'machine-1', 'srv_token_session', 'http://token-session.test'];
const installation = nacl.sign.keyPair();

beforeAll(async () => {
  await mkdir(dirname(configuration.installationIdentityFile), { recursive: true });
  await writeFile(configuration.installationIdentityFile, JSON.stringify({ version: 1, installationId: 'installation-1', createdAt: 1,
    publicKey: Buffer.from(installation.publicKey).toString('base64url'), privateKey: Buffer.from(installation.secretKey).toString('base64url') }), { mode: 0o600 });
  await (await pluginReloadController.acquireRuntimeRegistry({ resolveRuntimeRegistry: () =>
    resolveExecutablePluginRuntimeRegistry({ contributes: getResolvedContributionRegistryForPlugin('happier.agent.claude') }) })).release();
});
afterAll(async () => { await pluginReloadController.shutdown(); });
afterEach(() => {
  vi.restoreAllMocks();
  resetInMemoryAccountSettingsContextForTests();
  resetActiveAccountSettingsSnapshotForTests();
});

/** One accepted Run, started with an API token, whose only step is the Action that opens a Session. */
async function runWorkflow({ grant = API_TOKEN_FULL_GRANT_V1, tokenValid = true, custodianAccountId = accountId }: Readonly<{
  grant?: unknown; tokenValid?: boolean; custodianAccountId?: string }> = {}) {
  const runId = 'aa043ea1-8cbb-43bc-803d-462cefacb60b', credentialId = '8f250f0e-4f31-4f7d-8f68-61638b73b526';
  const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
    encryption: null, credentialProvenance: 'stored_session' as const };
  const app = fastify();
  const signed: string[] = [];
  const sent: Array<Readonly<{ method: string; request: unknown }>> = [];
  // Home knows a step only by its Session or its own Account Action; reads before a new Session are neither.
  app.addHook('onRequest', async (request, reply) => {
    if (request.url !== VERIFY && request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] === undefined) return;
    signed.push(request.url);
    if (request.url === VERIFY && tokenValid) return await reply.send({ ok: true });
    await reply.code(401).send({ error: 'invalid_token', ...(request.url === VERIFY ? {} : { authorizationRefusal: 'workflow_run_purpose' }) });
  });
  const features = registerAccountHomeHttp(app, { accountId, serverId,
    settings: { actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'session.spawn_new': ['agent'] } } } });
  app.post(VERIFY, async () => ({ ok: true }));
  app.post('/v2/sessions/lookup-by-tags', async () => ({ sessions: [] }));
  app.get('/v2/sessions/opened-session', async () => ({ session: createSessionRecordFixture({ id: 'opened-session', encryptionMode: 'plain',
    metadata: JSON.stringify({ host: 'computer', ...buildCommittedLaunchMetadata({ options: SpawnDaemonSessionRequestSchema.parse(sent[0]?.request),
      directory: tmpdir(), accountSettings: {} }) }) }) }));
  app.post('/v1/home/governance/get', async () => HomeSessionDefaultsProjectionV1Schema.parse({ homeDefaults: null }));
  app.get('/v1/account/entity-rows/connected-accounts/purposes', async () => ConnectedAccountCatalogRowReadResponseV1Schema.parse({
    status: 'present', revision: 1, content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } }));
  app.get(PROMPT_LIBRARY_ROWS_ROUTE_V1, async () => ({ status: 'listed', rows: [{ key: 'role-overrides', revision: 1,
    content: { t: 'plain', v: { key: 'role-overrides', value: { v: 1, overrides: {} } } } }] }));
  const actionInput = { executionTarget: { serverId, machineId }, directory: { kind: 'path', path: tmpdir() },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } };
  const definition = { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'open', actionId: 'session.spawn_new',
    input: Object.fromEntries(Object.entries(actionInput).map(([field, value]) => [field, { kind: 'literal', value }])) }] } as WorkflowDefinitionV1;
  const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-token-run-root', binding: {
    serverIdentityId: serverId, accountId, principalId: accountId, credentialId, grant, custodianAccountId, machineId,
    installationId: 'installation-1', actionId: 'workflow.run.start', requestId: 'run-request', requestEnvelopeDigest: 'a'.repeat(43),
    target: { kind: 'machine', machineId }, admittedMachineRole: 'manage' } });
  const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: WorkflowAcceptedSnapshotV1Schema.parse({
      startedBy: 'user', definition, authoredDefinition: definition, workDepth: 0, metadata: null, frozenChildren: {}, inputs: {}, machineId,
      materializedLeaves: [{ sourceKey: '$root', blockId: 'open', kind: 'action', actionId: 'session.spawn_new', selection: {},
        executionTarget: { kind: 'session' }, authoredWorkspace: { kind: 'inherit' }, actionInput,
        actionContract: { inputSchema: { type: 'object' }, outputSchema: { type: 'object' } } }],
      source: { kind: 'inline' }, executionTarget: { kind: 'session' },
      workspaceTarget: { project: { machineId, directory: tmpdir(), checkoutRootPath: tmpdir() } },
      origin: { kind: 'direct', actionPolicy: { authority: 'account_automation', approvalProfileId: null } },
      authorization: { principal: { kind: 'api', accountId, principalId: accountId, credentialId }, admittedPermissionCeiling: 'yolo',
        externalActionExecutionAuthorization: root } }) }));
  const storage = createWorkflowRunStorageTestkit({ accountId, machineId, runId, origin: { kind: 'direct' }, acceptedEnvelope });
  app.post('/v3/automations/runs/workflow-storage', async request => await storage.execute(request.body as WorkflowRunStorageTestkitOperation));
  app.get(`/v1/machines/${machineId}`, async () => ({ machine: createPlainMachineRowFixture({ id: machineId, accountId,
    machine: createMachineFixture({ id: machineId, activeAt: Date.now(),
      operationProtocolCapabilities: { sessionSpawn: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1 }) }) }));
  const unanswered: string[] = [];
  app.setNotFoundHandler(async (request, reply) => { unanswered.push(`${request.method} ${request.url}`); await reply.code(404).send({ error: 'not_found' }); });
  await app.ready();
  const restore = installAxiosFastifyAdapter({ app, origin: home });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(features));
  // The daemon process on this computer and its own socket are the boundary below the Session start.
  vi.spyOn(multiDaemon, 'resolveLiveDaemonControlTargetForServer').mockResolvedValue({ accountId, machineId } as never);
  const answer = async (method: string, request: unknown): Promise<unknown> => {
    if (method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT || method === RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE) {
      return await prepareSessionCreationTarget({ request: SessionCreationTargetPreparationRequestV1Schema.parse(request) });
    }
    if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
      return { protocolVersion: 1, projection: { v: 2, generation: 1, familiesById: {}, agentsById: { claude: { id: 'claude', title: 'Claude',
        capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } } } } };
    }
    if (method === RPC_METHODS.CAPABILITIES_DETECT) {
      return { protocolVersion: 1, results: { 'cli.claude': { ok: true, checkedAt: 1, data: { installed: true, version: null, latestVersion: null,
        update: { supported: false, command: null }, signIn: { status: 'signedIn', loginSupport: 'unsupported' }, platform: { supported: true },
        install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] } } } };
    }
    if (method !== RPC_METHODS.SPAWN_HAPPY_SESSION) throw new Error(`Unexpected Machine method: ${method}`);
    sent.push({ method, request });
    return { type: 'success', sessionId: 'opened-session',
      sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } };
  };
  vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(async ({ method, request }) => await answer(method, request) as never);
  vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async ({ method, request }) => await answer(method, request) as never);
  try {
    const run = await runWithServerHttpBaseUrl(home, async () => {
      const snapshot = await bootstrapAccountSettingsContext({ credentials, mode: 'blocking', refresh: 'force', honorAccountSettingsModeEnv: false });
      if (!snapshot.scopeKey) throw new Error('Missing Account settings');
      commitActivePromptLibraryCatalog({ scopeKey: snapshot.scopeKey, lifetimeToken: getActiveAccountSettingsSnapshotLifetimeToken(),
        catalog: await loadPromptLibraryCatalogV1({ mode: 'plain', material: null, readRows: async () =>
          PromptLibraryRowsListResponseV1Schema.parse((await axios.get(`${home}${PROMPT_LIBRARY_ROWS_ROUTE_V1}`)).data) }) });
      return await createProductionDaemonWorkflowRuntime({ credentials, accountId, serverId }).createCoordinatorForMachine({
        machineId, serverIdentityId: serverId,
        installationIdentity: { installationId: 'installation-1', privateKey: installation.secretKey },
        savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({ credentials, snapshot, serverHttpBaseUrl: home, isCurrent: async () => true }),
        machineAdmissionTransport: async () => { throw new Error('Unexpected message'); },
        machineActionDirectTargetTransport: { machineId, invoke: answer },
      })({ runId, attempt: 0, expectedRevision: storage.run().revision, acceptedEnvelope,
        accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } });
    });
    return { run, signed, sent, unanswered };
  } finally { restore(); await app.close(); }
}

it('opens the Session of an Action step with this computer’s own sign-in once Home says the full token is valid', async () => {
  const opened = await runWorkflow();
  expect(opened, JSON.stringify(opened)).toMatchObject({ run: { state: 'succeeded' }, signed: [VERIFY] });
  expect(JSON.stringify(opened.sent)).not.toContain('signed-token-run-root');
});

it('opens nothing once the token is revoked', async () => {
  expect(await runWorkflow({ tokenValid: false })).toMatchObject({ run: { state: 'failed', reason: 'credential_scope_denied' }, signed: [VERIFY], sent: [] });
});

it.each([
  ['a limited token without this Action', 'credential_scope_denied', { grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['workflow.run.start'] } } }],
  ['a limited token with this Action', 'target_unavailable', { grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['workflow.run.start', 'session.spawn_new'] } } }],
  ['a remote assistant', 'target_unavailable', { grant: { ...API_TOKEN_FULL_GRANT_V1, oauth: { resource: 'https://home.example/mcp', scope: 'mcp:tools' } } }],
  ['a Run on another person’s computer', 'target_unavailable', { custodianAccountId: 'machine-owner' }],
] as const)('never lends this computer’s sign-in to %s', async (_name, reason, options) => {
  const refused = await runWorkflow(options);
  expect(refused, JSON.stringify(refused)).toMatchObject({ run: { reason }, sent: [] });
  expect(refused.signed).not.toContain(VERIFY);
});
