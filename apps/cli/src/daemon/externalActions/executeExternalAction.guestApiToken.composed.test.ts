import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { installationXWingPublicKeyFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomBytes, randomUUID } from 'node:crypto';
import axios from 'axios';
import type { Socket } from 'socket.io';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import {
  FeaturesResponseSchema,
  openWorkflowProgressStoredEnvelopeV1,
  parseWorkflowStoredContentEnvelopeV1,
  sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  sealWorkflowCheckpointStoredEnvelopeV1,
  sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
  validateWorkflowDefinition,
} from '@happier-dev/protocol';
import { WORKFLOW_RUN_RESUME_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER } from '@happier-dev/protocol/actions/externalActionHttpTransportV1';
import { dispatchOriginalAccountAction } from '@/api/externalActionExecutionAuthorization';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1 } from '@happier-dev/protocol/actions/externalActionApi';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import type { SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';

import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createExternalActionDaemonDispatcher } from '../../../../server/sources/app/api/socket/externalActionDispatcher';
import { qualifyCurrentAccountStoredContentSocket } from '../../../../server/sources/app/api/testkit/accountStoredContentCompatibility';
import { createAuthenticatedFakeSocket, createSocketRoomDiscoveryHarness } from '../../../../server/sources/app/api/testkit/socketHarness';
import { registerExternalActionRoutes } from '../../../../server/sources/app/api/routes/actions/registerExternalActionRoutes';
import { accountRoutes } from '../../../../server/sources/app/api/routes/account/accountRoutes';
import { registerPluginAvailabilityRoutes } from '../../../../server/sources/app/plugins/availability/routes';
import { registerAccountSignInRoutes } from '../../../../server/sources/app/api/routes/auth/registerAccountSignInRoutes';
import { machinesRoutes } from '../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { registerWorkflowRunStorageRoutes } from '../../../../server/sources/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import { sessionRoutes } from '../../../../server/sources/app/api/routes/session/sessionRoutes';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { auth } from '../../../../server/sources/app/auth/auth';
import { db } from '../../../../server/sources/storage/db';
import { inTx } from '../../../../server/sources/storage/inTx';
import { createLightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '../../../../server/sources/testkit/machineAccessGrant.testkit';
import { preparePlainAccountApiTokenLabel } from '../../../../server/sources/testkit/privateLabelFixture';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// The private OS listener is the boundary; the installed ingress and executor factory stay real.
vi.mock('@/daemon/controlServer', () => ({ startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
  boundary.control = input;
  return { port: 43129, stop: async () => {} };
} }));

const homeId = 'srv_guest_api_token';
const workflowRequester = 'workflow-requester';
const origin = 'https://session-home.test';
const pluginId = 'acme.project-launch';
const reader = definePlugin({
  id: pluginId, version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
  hostAccess: { required: [{ id: 'sessions', capability: 'sessions', reason: 'Read the selected Session', scope: { access: ['read'] } }], optional: [] },
  actions: { read: {
    title: 'Read Session', surfaces: ['cli', 'agent'], dangerLevel: 'safe', hostAccess: ['sessions'],
    inputSchema: defineProtocolObject({ sessionId: defineProtocolString() }, { policy: 'closed' }),
    async run(input, context) { return { found: await context.services.sessions.get(input.sessionId) !== null }; },
  } },
});

/** Home and the owner's computer with the owner's plugin on it, each person with their own API key.
 * The computer knows that its owner is encrypted by the keys it holds, whatever Home says. */
async function fixture(options: Readonly<{ owner?: true; guest?: true; workflows?: true }> = {}) {
  onTestFinished(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); boundary.control = null; });
  const home = await createLightSqliteHarness({ tempDirPrefix: 'guest-api-token-', initAuth: true, initEncrypt: true, env: {
    HAPPIER_SERVER_IDENTITY_ID: homeId, AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
    HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true' } });
  onTestFinished(() => home.close());
  const people = options.workflows ? ['machine-owner', workflowRequester, 'stranger']
    : ['machine-owner', 'requester', 'can-use', 'stranger'];
  for (const id of people) await db.account.create({ data: { id, encryptionMode: 'plain' } });
  const signIn = async (accountId: string) => ({ encryption: accountId === 'machine-owner' && options.owner
    ? { type: 'dataKey' as const, publicKey: randomBytes(32), machineKey: randomBytes(32) } : null,
    token: await auth.createToken(accountId, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' }) });
  const owner = await signIn('machine-owner');
  const agents = createPluginManifestV2Fixture({ id: pluginId, contributes: { agents: [{ id: 'agent', title: 'Project launch Agent',
    runtime: { kind: 'custom' }, primary: 'sessions', capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }] } });
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, {
    manifest: { ...agents, ...reader.manifest, engines: agents.engines, contributes: { ...reader.manifest.contributes, ...agents.contributes } },
    files: { 'agent.mjs': `export function factory() { return { sessions: { open() { throw new Error('No Agent opens here'); } } }; }`,
      'daemon.mjs': `import { factory } from './agent.mjs';
        export function activate(api) { api.agents.register('agent', factory, {
          sessionRunnerFactory: { module: './agent.mjs', export: 'factory', runtimeApiVersion: 1 } }); }` },
    instantiateCommittedModule: module => ({ ...module, activate: async api => { await module.activate(api); await reader.activate(api); } }),
  }, undefined, {
    credentials: owner, accountActionCredentials: owner, requesterCredentials: options.workflows ? owner : await signIn('requester'),
    ...(options.workflows ? {
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated',
        features: FeaturesResponseSchema.parse({ features: { workflows: { enabled: true }, automations: { enabled: true } } }) }),
    } : {}),
    externalActionAccountId: 'machine-owner', ordinaryAccountSession: true, homeServerIdentityId: homeId,
    machineAccess: { custodianAccountId: 'machine-owner', role: 'manage' },
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId: 'machine' }),
  });
  await db.machine.create({ data: { id: 'machine', accountId: 'machine-owner', active: true,
    metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
      homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }),
    dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'), operationProtocolCapabilitiesRevision: 1,
    installationId: h.f.installation.installationId, installationPublicKey: Buffer.from(h.f.installation.publicKey, 'base64url'), installationMlDsa65PublicKey: Buffer.from(readInstallationMlDsa65PublicKey(h.f.installation), 'base64url'), installationXWingPublicKey: installationXWingPublicKeyFixture(Buffer.from(readInstallationMlDsa65PublicKey(h.f.installation), 'base64url')),
    operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
  const machineGrants = options.workflows
    ? [[workflowRequester, 'admin'], ['stranger', 'admin']] as const
    : [['requester', 'admin'], ['can-use', 'view']] as const;
  for (const [accountId, level] of machineGrants) {
    expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: 'machine-owner', machineId: 'machine',
      principal: { kind: 'account', accountId }, level }))).toMatchObject({ kind: 'saved' });
  }
  const sessions = new Map<string, string>();
  for (const accountId of people) sessions.set(accountId, (await db.session.create({ data: { accountId, tag: randomUUID(), encryptionMode: 'plain',
    metadata: JSON.stringify({ t: 'plain', v: { path: '/work', host: 'controller', machineId: 'machine' } }) } })).id);

  // Socket.IO is the transport boundary between Home and the computer.
  const manager: unknown = Reflect.get(h.machine, 'rpcHandlerManager');
  if (!(manager instanceof RpcHandlerManager)) throw new Error('Missing installed Machine receiver');
  const computer = createAuthenticatedFakeSocket({ id: 'owner-computer', data: { clientType: 'machine-scoped', userId: 'machine-owner',
    machineId: 'machine', verifiedMachineInstallationId: h.f.installation.installationId },
  timeout: () => ({ emitWithAck: async (_event: string, packet: SocketRpcRequestPayload) => manager.handleRequest(packet) }) });
  qualifyCurrentAccountStoredContentSocket(computer as unknown as Socket);
  const io = createSocketRoomDiscoveryHarness(async room =>
    room === computer.id || room === `rpc:machine-owner:machine:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}` ? [computer as unknown as Socket] : []);
  const app = createAuthenticatedTestApp({ authentication: 'real' });
  onTestFinished(() => app.close());
  const requests: { bearer: string; url: string }[] = [];
  app.addHook('onRequest', async request => { requests.push({ bearer: String(request.headers.authorization ?? ''), url: `${request.method} ${request.url}` }); });
  sessionRoutes(app);
  accountRoutes(app);
  const workflowResponses: { operation: 'get' | 'invocations.recover'; actor: string; signed: boolean; status: number }[] = [];
  if (options.workflows) {
    machinesRoutes(app);
    registerAccountSignInRoutes(app);
    registerWorkflowRunStorageRoutes(app);
    app.addHook('onResponse', async (request, reply) => {
      if (request.url !== WORKFLOW_RUN_STORAGE_HTTP_PATH || !request.body
          || typeof request.body !== 'object' || !('operation' in request.body)) return;
      const { operation } = request.body;
      if (operation === 'get' || operation === 'invocations.recover') {
        workflowResponses.push({ operation, actor: request.userId,
          signed: typeof request.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER] === 'string', status: reply.statusCode });
      }
    });
  }
  registerPluginAvailabilityRoutes(app);
  registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({ io }) });
  onTestFinished(installAxiosFastifyAdapter({ app, origin }));
  const http = axios.create();
  vi.mocked(axios.get).mockImplementation((...args) => http.get(...args));
  vi.mocked(axios.post).mockImplementation((...args) => http.post(...args));
  vi.mocked(axios.request).mockImplementation(config => http.request(config));

  const ownerExecutor = h.daemon.externalActionIngressOwner?.executor;
  if (!ownerExecutor) throw new Error('Missing installed ingress');
  const ownerExecute = vi.spyOn(ownerExecutor, 'execute');
  const createKey = async (accountId: string) => {
    const key = await auth.createApiToken({ accountId, tokenId: randomUUID(),
      label: await preparePlainAccountApiTokenLabel(accountId, 'Shared computer') });
    if (options.guest) await db.account.update({ where: { id: accountId }, data: { encryptionMode: 'e2ee' } });
    return key;
  };
  const call = async (token: string, actionId: string, input: unknown, machineId: string | null = 'machine') => {
    const response = await app.inject({ method: 'POST', url: `${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${actionId}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { v: 1, requestId: randomUUID(), ...(machineId ? { target: { kind: 'machine', machineId } } : {}), input } });
    return { status: response.statusCode, body: response.json() as Record<string, unknown> };
  };
  const readSession = (token: string, accountId: string, machineId?: string) => call(token, 'action.invoke',
    { action: { pluginId, localId: 'read' }, input: { sessionId: sessions.get(accountId) } }, machineId);
  return { createKey, call, readSession, ownerExecute, signIn, workflowResponses, sessions,
    readByOwner: () => requests.splice(0).filter(({ bearer }) => bearer === `Bearer ${owner.token}`).map(({ url }) => url) };
}

it('runs a guest\'s API key on the computer they manage as the guest, never as its owner', async () => {
  const f = await fixture();
  const guest = await f.createKey('requester');
  f.readByOwner();
  const own = await f.readSession(guest.token, 'requester');
  expect(own, JSON.stringify(own)).toMatchObject({ status: 200, body: { execution: { ok: true, result: { found: true } } } });
  // The owner's Session answers as one that doesn't exist.
  const foreign = await f.readSession(guest.token, 'machine-owner');
  expect(foreign, JSON.stringify(foreign)).toMatchObject({ status: 200, body: { execution: { ok: true, result: { found: false } } } });
  // Work of the computer's own code would run as its owner's system user, so a key can't ask for it.
  const local: unknown[] = [];
  for (const actionId of ['session.list', 'skills.list'] as const) local.push((await f.call(guest.token, actionId, {})).body);
  expect(local, JSON.stringify(local)).toMatchObject([
    { actionId: 'session.list', execution: { ok: false, errorCode: 'requester_account_context_unavailable' } },
    { actionId: 'skills.list', execution: { ok: false, errorCode: 'requester_account_context_unavailable' } },
  ]);
  expect(f.ownerExecute).not.toHaveBeenCalled();
  // The computer's own sign-in asks one thing: whether its owner's Account is plain. It reads nothing for the guest.
  expect(f.readByOwner().filter(url => !['GET /v1/account/profile?projection=self', 'GET /v1/account/encryption/currentness'].includes(url))).toEqual([]);

  // Can use runs no plugin code there, and says which access is missing.
  const canUse = await f.readSession((await f.createKey('can-use')).token, 'can-use');
  expect(JSON.stringify(canUse)).toContain('machine_manage_required');
  expect(JSON.stringify(canUse)).not.toContain('target_not_local');
  // Without access the computer answers like one that doesn't exist.
  const strangerKey = await f.createKey('stranger');
  const refused = await f.readSession(strangerKey.token, 'stranger');
  const missing = await f.readSession(strangerKey.token, 'stranger', 'no-such-machine');
  const withoutRequest = ({ status, body }: typeof refused) => ({ status, body: JSON.stringify(body).replace(/[0-9a-f-]{36}/gu, 'id') });
  expect(refused.body.execution, JSON.stringify(refused)).toEqual({ ok: false, errorCode: 'target_not_local', error: 'target_not_local' });
  expect(withoutRequest(refused)).toEqual(withoutRequest(missing));

  await auth.revokeApiToken({ accountId: 'requester', tokenId: guest.tokenId });
  expect((await f.readSession(guest.token, 'requester')).status).toBe(401);
  expect(f.ownerExecute).not.toHaveBeenCalled();
}, 180_000);

it('starts nothing for a guest\'s API key while the computer\'s owner is encrypted, and says so', async () => {
  const f = await fixture({ owner: true });
  const guest = await f.createKey('requester');
  const refused = await f.readSession(guest.token, 'requester');
  expect(refused.body, JSON.stringify(refused)).toMatchObject({ execution: { ok: false, errorCode: 'requester_account_context_unavailable',
    error: expect.stringContaining('encrypted Account'), effectAttempted: false } });
  // What the owner's Agents did on this computer isn't read out on Home's word either.
  const history = await f.call(guest.token, 'machines.localHistory.sessions.list', { serverId: homeId, machineId: 'machine' });
  expect(history.body, JSON.stringify(history)).toMatchObject({ execution: { ok: false, errorCode: 'requester_account_context_unavailable',
    error: expect.stringContaining('encrypted Account'), effectAttempted: false } });
  // Their own Account's Actions need no computer.
  const own = await f.call(guest.token, 'session.folders.list', {}, null);
  expect(own, JSON.stringify(own)).toMatchObject({ status: 200, body: { execution: { ok: true } } });
  expect(f.ownerExecute).not.toHaveBeenCalled();
}, 180_000);

it('answers an encrypted guest\'s API key without their content', async () => {
  const f = await fixture({ guest: true });
  const guest = await f.createKey('requester');
  const content = await f.readSession(guest.token, 'requester');
  expect(JSON.stringify(content.body)).toContain('client_required');
  expect(f.ownerExecute).not.toHaveBeenCalled();
}, 180_000);

it('continues a guest’s Workflow with new input over signed HTTP and refuses another Machine manager', async () => {
  const f = await fixture({ workflows: true });
  const accountId = workflowRequester;
  const machineId = 'machine';
  const runId = randomUUID();
  const rootId = randomUUID();
  const invocationId = randomUUID();
  const workspace = { machineId, directory: '/work', checkoutRootPath: '/work' };
  const definition = validateWorkflowDefinition({ version: 1,
    defaults: { agentTarget: { kind: 'agent', identity: { pluginId, localId: 'agent' } } }, blocks: ['Original input'] }).normalizedDefinition!;
  const blockId = definition.blocks[0]!.id;
  // This Run is already interrupted when the person asks to Continue.
  const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
    mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId },
    acceptedSnapshot: { definition, authoredDefinition: definition, startedBy: 'user', workDepth: 0, metadata: null, frozenChildren: {},
      materializedLeaves: [{ sourceKey: '$root', blockId, kind: 'step', selection: definition.defaults ?? {},
        authoredWorkspace: { kind: 'inherit' }, executionTarget: { kind: 'session' } }],
      source: { kind: 'inline' }, inputs: {}, machineId, executionTarget: { kind: 'session' }, workspaceTarget: { project: workspace },
      origin: { kind: 'direct' }, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } } },
  }));
  const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
    mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId, runId },
    checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId,
      nextSequence: '2', frontier: { nextBlockOrdinal: 0, paused: false } },
  }));
  const now = new Date();
  const { installationId } = await db.machine.findUniqueOrThrow({ where: { id: machineId } });
  await db.automationRun.create({ data: {
    id: runId, accountId, linkedAccountId: accountId, originKind: 'direct', causeKind: null, state: 'interrupted', revision: 2,
    scheduledAt: now, dueAt: now, workflowCustodyState: 'pending', workflowAcceptedSnapshotEnvelope: acceptedEnvelope,
    workflowCheckpointEnvelope: checkpointEnvelope,
    assignments: { create: { machineId, priority: 0, admittedMachineInstallationId: installationId, admittedMachineRole: 'manage' } },
  } });
  for (const [id, parentRecordId, sequence, lifecycle] of [
    [rootId, null, 0n, 'running'],
    [invocationId, rootId, 1n, 'failed'],
  ] as const) {
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
      mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: id,
        sequence: sequence.toString(), parentRecordId, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: parentRecordId ? 'step' : 'root',
        invocationPath: { blockId: parentRecordId ? blockId : '$root', scope: [] }, attempt: '0', logicalInvocationRecordId: id,
        ...(parentRecordId ? { workspace: { descriptor: workspace },
          execution: { kind: 'session_ready' as const, sessionId: f.sessions.get(accountId)! } } : {}) },
    }));
    await db.workflowRunInvocation.create({ data: { id, runId, parentRecordId, sequence, memberOrdinal: 0n, lifecycle, contentEnvelope } });
  }

  const replacementInput = { document: { text: 'Use the revised input', references: [], attachments: [] }, input: [] };
  const continueRun = async (person: string) => dispatchOriginalAccountAction({
    actionId: WORKFLOW_RUN_RESUME_ACTION_ID_V1, requestId: randomUUID(), target: { kind: 'machine', machineId },
    credentials: await f.signIn(person), serverHttpBaseUrl: origin, serverIdentityId: homeId, authority: 'present_user',
    input: { mode: 'recover', runId, expectedRevision: 2, invocations: [
      { kind: 'continue', invocation: { recordId: invocationId }, conversation: 'fresh_agent', input: replacementInput },
    ] },
  });

  const denied = await continueRun('stranger');
  expect(denied, JSON.stringify(denied)).toMatchObject({ ok: false, errorCode: 'run_not_found' });
  await expect(db.automationRun.findUniqueOrThrow({ where: { id: runId } })).resolves.toMatchObject({ revision: 2, state: 'interrupted' });
  expect(f.workflowResponses).toContainEqual({ operation: 'get', actor: 'stranger', signed: true, status: 404 });
  expect(f.workflowResponses.filter(({ operation }) => operation === 'invocations.recover')).toEqual([]);

  const result = await continueRun(accountId);
  expect(result, JSON.stringify({ result, workflowResponses: f.workflowResponses })).toMatchObject({ ok: true, result: { intent: 'resumed', run: { id: runId, revision: 3 } } });
  expect(f.workflowResponses.filter(({ operation }) => operation === 'invocations.recover')).toEqual([
    { operation: 'invocations.recover', actor: accountId, signed: true, status: 200 },
  ]);
  await expect(db.workflowRunInvocation.findUniqueOrThrow({ where: { id: invocationId } })).resolves.toMatchObject({ lifecycle: 'superseded' });
  const stored = await db.workflowRunInvocation.findFirstOrThrow({ where: { runId, parentRecordId: rootId, attempt: 1n } });
  expect(openWorkflowProgressStoredEnvelopeV1({
    mode: 'plain', envelope: parseWorkflowStoredContentEnvelopeV1(stored.contentEnvelope)!,
    binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: stored.id, parentRecordId: stored.parentRecordId,
      memberOrdinal: stored.memberOrdinal.toString(), sequence: stored.sequence.toString(), attempt: stored.attempt.toString() },
  })).toMatchObject({ kind: 'available', content: {
    previousAttemptRecordId: invocationId, input: replacementInput,
    recovery: { conversation: 'fresh_agent', input: { kind: 'replacement', value: replacementInput } },
  } });
}, 180_000);
