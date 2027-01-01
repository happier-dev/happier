import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { installationXWingPublicKeyFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import axios from 'axios';
import type { Socket } from 'socket.io';
import { beforeEach, afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { ACTION_EXECUTE_TOOL_NAME } from '@happier-dev/protocol/actions/actionInvokeInput';
import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1 } from '@happier-dev/protocol/actions/externalActionApi';
import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { ExecutionRunGetResponseSchema, ExecutionRunListResponseSchema, FeaturesResponseSchema } from '@happier-dev/protocol';

import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createDaemonControlApp, type startDaemonControlServer } from '@/daemon/controlServer';
import { readRetainedExecutionRunRecords, retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { writeDaemonState } from '@/persistence';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createExternalActionDaemonDispatcher } from '../../../../server/sources/app/api/socket/externalActionDispatcher';
import { forwardRpcCall } from '../../../../server/sources/app/api/socket/rpc/forwardRpcCall';
import { createAuthenticatedFakeSocket, createSocketRoomDiscoveryHarness } from '../../../../server/sources/app/api/testkit/socketHarness';
import { qualifyCurrentAccountStoredContentSocket } from '../../../../server/sources/app/api/testkit/accountStoredContentCompatibility';
import { registerExternalActionRoutes } from '../../../../server/sources/app/api/routes/actions/registerExternalActionRoutes';
import { registerRemoteMcpRoutes } from '../../../../server/sources/app/api/routes/mcp/registerRemoteMcpRoutes';
import { MCP_OAUTH_DEFAULT_SCOPE } from '../../../../server/sources/app/api/routes/mcp/registerRemoteMcpOAuthRoutes';
import { readRemoteMcpTestResponse, remoteMcpTestRequest } from '../../../../server/sources/app/api/routes/mcp/remoteMcpTestWire';
import { accountRoutes } from '../../../../server/sources/app/api/routes/account/accountRoutes';
import { registerPluginAvailabilityRoutes } from '../../../../server/sources/app/plugins/availability/routes';
import { machinesRoutes } from '../../../../server/sources/app/api/routes/machines/machinesRoutes';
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

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null,
  computer: null as RpcHandlerManager | null }));
// The private OS listener is the boundary; Home's routes, the installed ingress, executor and Run handlers stay real.
vi.mock('@/daemon/controlServer', async original => ({ ...await original<typeof import('@/daemon/controlServer')>(),
  startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
    boundary.control = input;
    return { port: 43130, stop: async () => {} };
  } }));
// The computer's question to itself goes out through Home's socket relay; the installed handler answers it here.
vi.mock('@/session/transport/rpc/machineRpc', async original => {
  const actual = await original<typeof import('@/session/transport/rpc/machineRpc')>();
  const relay = (call: typeof actual.callMachineRpc): typeof actual.callMachineRpc => async input =>
    input.method === RPC_METHODS.CAPABILITIES_DESCRIBE && boundary.computer
      ? await boundary.computer.invokeLocal(input.method, input.request) : await call(input);
  return { ...actual, callMachineRpc: relay(actual.callMachineRpc), callExactMachineRpc: relay(actual.callExactMachineRpc) };
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); boundary.control = null; boundary.computer = null; });

const homeId = 'srv_own_token_run';
const homeOrigin = 'https://session-home.test';
const pluginId = 'acme.project-launch';

/** Home and a computer, with one Account signed in there and one guest who manages it. */
async function fixture(installedAccountId: 'owner' | 'guest' = 'owner') {
  const sharedAccountId = installedAccountId === 'owner' ? 'guest' : 'owner';
  const home = await createLightSqliteHarness({ tempDirPrefix: 'own-token-run-', initAuth: true, initEncrypt: true, env: {
    HAPPIER_SERVER_IDENTITY_ID: homeId, AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
    HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true' } });
  onTestFinished(() => home.close());
  for (const id of ['owner', 'guest']) await db.account.create({ data: { id, encryptionMode: 'plain' } });
  const credentials = { encryption: null,
    token: await auth.createToken(installedAccountId, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' }) };
  const features = { status: 'ready' as const, features: FeaturesResponseSchema.parse({ features: { execution: { runs: { enabled: true } } } }) };
  const nativeFetch = globalThis.fetch;
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, {
    manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: { agents: [{ id: 'agent', title: 'Token Agent',
      runtime: { kind: 'custom' }, primary: 'sessions', capabilities: { sessions: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true,
        executionRunContext: { versions: [1] } } } }] } }),
    files: { 'daemon.mjs': `import { factory } from './agent.mjs'; export function activate(api) {
      api.agents.register('agent', factory, { sessionRunnerFactory: { module: './agent.mjs', export: 'factory', runtimeApiVersion: 1 } }); }`,
      'agent.mjs': `async function open(_request, context) { let listener; return {
        watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
        async send(input) { const turnId = input.delivery.turnId;
          listener?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
          listener?.({ kind: 'turn-start', turnId, startedBy: 'host' });
          const finish = text => { listener?.({ kind: 'message-delta', turnId, channel: 'assistant', text });
            listener?.({ kind: 'turn-complete', turnId }); };
          if (!JSON.stringify(input).includes('Ask before writing')) finish('token run finished');
          else void context.services.interactions.requestApproval({ kind: 'approval', title: 'Allow write?',
            subject: { kind: 'tool', name: 'Write', input: { path: 'a.txt' } },
            nativeChoices: { requirementId: turnId, source: 'native', choices: [
              { id: 'allow-once', label: 'Allow once', decision: 'approved', scope: 'once', response: { approved: true } },
            ] } }).then(answer => finish(JSON.stringify(answer)), error => finish(String(error)));
          return { status: 'admitted' }; },
        async cancel() { return { status: 'notRunning' }; }, async dispose() { listener = undefined; }
      }; }
      export function factory() { return { sessions: { open } }; }` },
  }, undefined, {
    credentials, accountActionCredentials: credentials, requesterCredentials: credentials, ordinaryAccountSession: true,
    agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
    externalActionAccountId: installedAccountId, homeServerIdentityId: homeId, machineAccess: { custodianAccountId: installedAccountId, role: 'manage' },
    resolveServerFeaturesSnapshot: () => features,
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId: 'machine' }),
  });
  const homeFetch = globalThis.fetch;
  vi.stubGlobal('fetch', ((input, init) => new URL(input instanceof Request ? input.url : String(input)).hostname === '127.0.0.1'
    ? nativeFetch(input, init) : homeFetch(input, init)) satisfies typeof fetch);
  const owner = h.daemon.externalActionIngressOwner;
  if (!owner) throw new Error('Missing installed external Action owner');
  h.machine.setRPCHandlers({ spawnSession: h.daemon.spawnSession, stopSession: h.daemon.stopSession, requestShutdown() {} }, {
    externalActionIngressOwner: owner, getServerFeaturesSnapshot: () => features, resolveServerFeaturesSnapshot: () => features,
  });
  if (!boundary.control) throw new Error('Missing daemon control owner');
  const control = createDaemonControlApp(boundary.control);
  await control.listen({ host: '127.0.0.1', port: 0 });
  onTestFinished(() => control.close());
  const address = control.server.address();
  if (!address || typeof address === 'string') throw new Error('Missing daemon listener');
  writeDaemonState({ pid: process.pid, startedAt: Date.now(), startedWithCliVersion: 'test',
    httpPort: address.port, controlToken: boundary.control.controlToken, machineId: 'machine', accountId: installedAccountId });
  await db.machine.create({ data: { id: 'machine', accountId: installedAccountId, active: true,
    metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
      homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }),
    dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'), operationProtocolCapabilitiesRevision: 1,
    installationId: h.f.installation.installationId, installationPublicKey: Buffer.from(h.f.installation.publicKey, 'base64url'), installationMlDsa65PublicKey: Buffer.from(readInstallationMlDsa65PublicKey(h.f.installation), 'base64url'), installationXWingPublicKey: installationXWingPublicKeyFixture(Buffer.from(readInstallationMlDsa65PublicKey(h.f.installation), 'base64url')),
    operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
  expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: installedAccountId, machineId: 'machine',
    principal: { kind: 'account', accountId: sharedAccountId }, level: 'admin' }))).toMatchObject({ kind: 'saved' });

  // Socket.IO is the transport boundary between Home and the computer.
  const manager: unknown = Reflect.get(h.machine, 'rpcHandlerManager');
  if (!(manager instanceof RpcHandlerManager)) throw new Error('Missing installed Machine receiver');
  boundary.computer = manager;
  const computer = createAuthenticatedFakeSocket({ id: 'owner-computer', data: { clientType: 'machine-scoped', userId: installedAccountId,
    machineId: 'machine', verifiedMachineInstallationId: h.f.installation.installationId },
  timeout: () => ({ emitWithAck: async (_event: string, packet: SocketRpcRequestPayload) => manager.handleRequest(packet) }) });
  qualifyCurrentAccountStoredContentSocket(computer);
  const io = createSocketRoomDiscoveryHarness(async room =>
    room === computer.id || room === `rpc:${installedAccountId}:machine:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}` ? [computer as unknown as Socket] : []);
  const app = createAuthenticatedTestApp({ authentication: 'real' });
  onTestFinished(() => app.close());
  sessionRoutes(app);
  accountRoutes(app);
  machinesRoutes(app);
  registerPluginAvailabilityRoutes(app);
  const dispatch = createExternalActionDaemonDispatcher({ io, forwardRpc: forwardRpcCall });
  registerExternalActionRoutes(app, { dispatch });
  registerRemoteMcpRoutes(app, { dispatch, oauth: { resolvePublicBaseUrl: () => homeOrigin } });
  const postProjects = vi.mocked(axios.post).getMockImplementation()!;
  onTestFinished(installAxiosFastifyAdapter({ app, origin: 'https://session-home.test' }));
  const http = axios.create();
  vi.mocked(axios.get).mockImplementation((...args) => http.get(...args));
  // Project trust and folder rows keep the fixture's empty Home rows.
  vi.mocked(axios.post).mockImplementation((...args) => /\/project-(?:trust|rows)\//u.test(String(args[0])) ? postProjects(...args) : http.post(...args));
  vi.mocked(axios.request).mockImplementation(config => http.request(config));

  const createToken = async (accountId: string, grant?: ApiTokenGrantV1) => auth.createApiToken({ accountId, tokenId: randomUUID(),
    label: await preparePlainAccountApiTokenLabel(accountId, 'Background work'), ...(grant ? { grant } : {}) });
  const call = async (token: string, actionId: string, input: Readonly<Record<string, unknown>>) => {
    const response = await app.inject({ method: 'POST', url: `${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${actionId}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { v: 1, requestId: randomUUID(), target: { kind: 'machine', machineId: 'machine' }, input } });
    return { status: response.statusCode, body: response.json() as Record<string, unknown> };
  };
  const callMcp = async (token: string, actionId: string, input: Readonly<Record<string, unknown>>) => {
    const response = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp',
      headers: { authorization: `Bearer ${token}` },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: ACTION_EXECUTE_TOOL_NAME, arguments: { actionId, machineId: 'machine', input } } } }));
    expect(response.statusCode).toBe(200);
    const result = readRemoteMcpTestResponse(response) as { result?: { content?: Array<{ text: string }> } };
    expect(result.result?.content).toMatchObject([{ text: expect.any(String) }]);
    return JSON.parse(result.result!.content![0]!.text) as Record<string, unknown>;
  };
  const answerByMcp = (token: string, input: Readonly<Record<string, unknown>>) =>
    callMcp(token, 'execution.run.permission.respond', input);
  const request = { sessionId: null, cwd: h.cwd, intent: 'task', instructions: 'Say it',
    backendTarget: { kind: 'agent', identity: { pluginId, localId: 'agent' } }, permissionMode: 'read_only',
    retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' };
  const start = (token: string, options?: Readonly<Record<string, unknown>>) => call(token, 'execution.run.start', { ...request, ...options });
  const ensureOrStart = (token: string) => call(token, 'execution.run.ensure_or_start', { sessionId: null, start: request });
  /** The same request from the person's own app: Home names them to the computer, and no token is involved. */
  const asPerson = (accountId: string, method: string, input: Readonly<Record<string, unknown>>) => manager.invokeLocal(method, input, {
    rpcContext: { callerAuthority: 'present_user', machineAdmission: { kind: 'admitted', actorAccountId: accountId, custodianAccountId: installedAccountId,
      machineId: 'machine', installationId: h.f.installation.installationId, role: 'manage' } } } as Parameters<typeof manager.invokeLocal>[2]);
  return { createToken, start, ensureOrStart, call, callMcp, answerByMcp, asPerson, installationId: h.f.installation.installationId };
}

it('starts a Run without a Session from the person\'s own full API token, and finishes it after the token ends', async () => {
  const f = await fixture();
  const token = await f.createToken('owner');
  const started = await f.start(token.token);
  expect(started, JSON.stringify(started)).toMatchObject({ status: 200, body: { execution: { ok: true, result: { runId: expect.any(String) } } } });
  const { runId } = (started.body as { execution: { result: { runId: string } } }).execution.result;
  await auth.revokeApiToken({ accountId: 'owner', tokenId: token.tokenId });
  await expect.poll(async () => (await readRetainedExecutionRunRecords()).map(({ state }) =>
    ({ runId: state.runId, status: state.status, accountId: state.admittedAccountId })), { timeout: 60_000 })
    .toEqual([{ runId, status: 'succeeded', accountId: 'owner' }]);
  // A revoked token starts nothing more.
  expect((await f.start(token.token)).status).toBe(401);
  expect(await readRetainedExecutionRunRecords()).toHaveLength(1);
}, 180_000);

it('also starts it when the request ensures a Run and names none', async () => {
  const f = await fixture();
  const ensured = await f.ensureOrStart((await f.createToken('owner')).token);
  expect(ensured, JSON.stringify(ensured)).toMatchObject({ status: 200,
    body: { execution: { ok: true, result: { created: true, runId: expect.any(String) } } } });
  await expect.poll(async () => (await readRetainedExecutionRunRecords()).map(({ state }) => state.status), { timeout: 60_000 }).toEqual(['succeeded']);
}, 180_000);

it.each([
  { name: 'a token made for Sessions with one Agent', account: 'owner', reason: 'run_agent_start_not_granted',
    grant: { ...API_TOKEN_FULL_GRANT_V1, create: { machineId: 'machine', agentTargetKey: `agent:${pluginId}/agent`, directory: 'managed' as const,
      placement: { folderId: null, tagIds: [] } } } },
  { name: 'a token limited to other Actions', account: 'owner', reason: 'credential_scope_denied',
    grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['execution.run.get' as const] } } },
  { name: 'a token limited to another computer', account: 'owner', reason: 'credential_scope_denied',
    grant: { ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [], machines: ['another-machine'] } } },
  { name: 'a token limited to another model', account: 'owner', reason: 'model_not_granted',
    grant: { ...API_TOKEN_FULL_GRANT_V1, models: [{ agentTargetKey: `agent:${pluginId}/agent`, providerConnectionId: null, modelId: 'other' }] } },
  { name: 'a token limited to another permission mode', account: 'owner', reason: 'permission_mode_not_granted',
    grant: { ...API_TOKEN_FULL_GRANT_V1, permissionModes: ['plan' as const] } },
  { name: 'a full token of a guest who manages the computer', account: 'guest', reason: 'Not available on someone else’s computer yet.' },
])('starts nothing without a Session for $name', async ({ account, grant, reason }) => {
  const f = await fixture();
  const token = await f.createToken(account, grant);
  const refused = await f.start(token.token);
  expect(JSON.stringify(refused)).toContain(reason);
  expect(await readRetainedExecutionRunRecords()).toEqual([]);
}, 180_000);

const running = { intent: 'agent', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming' };
const readExecution = (answer: Readonly<{ body: Record<string, unknown> }>) =>
  (answer.body as { execution?: { ok: boolean; result?: Record<string, unknown> } }).execution;

it('reads, continues and stops the person\'s own background Run with a full API token', async () => {
  const f = await fixture();
  const token = (await f.createToken('owner')).token;
  const started = await f.start(token, running);
  const runId = readExecution(started)?.result?.runId;
  expect(runId, JSON.stringify(started)).toEqual(expect.any(String));
  const call = async (actionId: string, input: Readonly<Record<string, unknown>> = {}) => {
    const answer = await f.call(token, actionId, { sessionId: null, ...input });
    expect(answer, `${actionId} ${JSON.stringify(answer)}`).toMatchObject({ status: 200, body: { execution: { ok: true } } });
    return readExecution(answer)!.result!;
  };
  expect(await call('execution.run.get', { runId })).toMatchObject({ run: { runId } });
  expect(await call('execution.run.list')).toMatchObject({ runs: [{ runId }] });
  await call('execution.run.ensure', { runId });
  await call('execution.run.send', { runId, message: 'Once more' });
  await call('execution.run.stop', { runId });
  await expect.poll(async () => (await readRetainedExecutionRunRecords()).map(({ state }) => state.status), { timeout: 60_000 })
    .toEqual(['cancelled']);
}, 180_000);

it('answers a permission request of the person\'s own background Run only with a full API token that may approve', async () => {
  const f = await fixture();
  const token = async (grant?: Partial<ApiTokenGrantV1>) => (await f.createToken('owner', { ...API_TOKEN_FULL_GRANT_V1, ...grant })).token;
  const [plain, approving] = [await token(), await token({ approve: true })];
  const started = await f.start(plain, { ...running, permissionMode: 'default', instructions: 'Ask before writing' });
  const runId = readExecution(started)?.result?.runId;
  expect(runId, JSON.stringify(started)).toEqual(expect.any(String));
  const readRun = async () => readExecution(await f.call(plain, 'execution.run.get', { sessionId: null, runId }))?.result?.run as {
    attention?: { requests?: Array<{ requestId: string }> }; inputTurns?: { last?: { state: string } } };
  await expect.poll(async () => (await readRun()).attention?.requests?.length, { timeout: 60_000 }).toBe(1);
  const { requestId } = (await readRun()).attention!.requests![0]!;
  const answer = async (withToken: string) => await f.call(withToken, 'execution.run.permission.respond', { runId, requestId, approved: true });

  for (const refused of [plain, await token({ approve: true, permissionModes: ['default'] })]) {
    expect(JSON.stringify(await answer(refused))).toContain('present_user_required');
  }
  expect((await readRun()).attention?.requests).toMatchObject([{ requestId }]);
  expect(readExecution(await answer(approving)), 'the token may approve').toMatchObject({ ok: true });
  await expect.poll(async () => (await readRun()).inputTurns?.last?.state, { timeout: 60_000 }).toBe('completed');
  expect((await readRun()).attention?.requests ?? []).toEqual([]);

  // Somebody else's Run stays theirs.
  const own = (await readRetainedExecutionRunRecords()).find(({ state }) => state.runId === runId)!.state;
  const theirs = `run_${randomUUID()}`;
  await retainExecutionRunState({ ...own, runId: theirs, admittedAccountId: 'guest', personStarterAccountId: undefined }, undefined,
    { serverId: homeId, accountId: 'guest', machineId: 'machine', installationId: f.installationId });
  expect((await f.call(approving, 'execution.run.permission.respond', { runId: theirs, requestId, approved: true })).body)
    .toMatchObject({ execution: { ok: false, errorCode: 'execution_run_not_found' } });
}, 180_000);

it('lets an OAuth assistant discover and answer its Account’s background Run permission over MCP', async () => {
  const f = await fixture();
  const oauth = { resource: `${homeOrigin}/mcp`, scope: MCP_OAUTH_DEFAULT_SCOPE };
  const oauthToken = async (grant: Partial<ApiTokenGrantV1>) =>
    (await f.createToken('owner', { ...API_TOKEN_FULL_GRANT_V1, oauth, ...grant })).token;
  const personToken = (await f.createToken('owner')).token;
  const approveOff = await oauthToken({});
  const limited = await oauthToken({ approve: true, permissionModes: ['default'] });
  const approving = await oauthToken({ approve: true });
  const actionLimited = await oauthToken({ actions: { families: [], ids: ['execution.run.get'] } });
  const readOnly = await oauthToken({ approvalProfile: { profileId: READ_ONLY_APPROVAL_PROFILE_ID } });
  const read = (token: string, action: 'list' | 'get' | 'wait', input: Readonly<Record<string, unknown>> = {}) =>
    f.callMcp(token, `execution.run.${action}`, { sessionId: null, ...input });

  for (const style of ['approved', 'nativeChoice'] as const) {
    const started = await f.start(personToken, { ...running, permissionMode: 'default', instructions: 'Ask before writing' });
    const expectedId = readExecution(started)?.result?.runId;
    expect(expectedId).toEqual(expect.any(String));
    const list = await read(approving, 'list');
    expect(list, JSON.stringify(list)).toMatchObject({ runs: expect.any(Array) });
    const listed = ExecutionRunListResponseSchema.parse(list).runs.find(run => run.runId === expectedId);
    expect(listed).toBeDefined();
    const runId = listed!.runId;
    const waited = await read(approving, 'wait', { runId, condition: 'needs_attention', timeoutSeconds: 30 });
    expect(waited).toMatchObject({ ok: true, disposition: 'needs_attention', result: { run: { runId } } });
    const getRun = async () => ExecutionRunGetResponseSchema.parse(await read(approving, 'get', { runId })).run;
    const request = (await getRun()).attention?.requests?.[0];
    expect(request).toBeDefined();
    const { requestId, nativeChoices } = request!;
    const choice = nativeChoices?.choices.find(option => option.id === 'allow-once');
    expect(choice).toBeDefined();
    const answer = { runId, requestId, ...(style === 'approved' ? { approved: true } : {
      nativeChoice: { requirementId: nativeChoices!.requirementId, choiceId: choice!.id },
    }) };

    if (style === 'approved') {
      for (const connection of [approveOff, limited]) {
        expect(await read(connection, 'list')).toMatchObject({ runs: expect.arrayContaining([expect.objectContaining({ runId })]) });
        expect(await read(connection, 'get', { runId })).toMatchObject({ run: { runId } });
        expect(await read(connection, 'wait', { runId, condition: 'needs_attention', timeoutSeconds: 30 })).toMatchObject({
          ok: true, disposition: 'needs_attention',
        });
        expect(await f.answerByMcp(connection, answer)).toMatchObject({ errorCode: 'present_user_required' });
      }
      expect(await read(actionLimited, 'get', { runId })).toMatchObject({ run: { runId } });
      expect(await read(actionLimited, 'list')).toMatchObject({ errorCode: 'credential_scope_denied' });
      expect(await read(readOnly, 'list')).toMatchObject({ runs: expect.arrayContaining([expect.objectContaining({ runId })]) });
      expect(await read(readOnly, 'get', { runId })).toMatchObject({ run: { runId } });
      expect(await read(readOnly, 'wait', { runId, condition: 'needs_attention', timeoutSeconds: 30 })).toMatchObject({
        ok: true, disposition: 'needs_attention',
      });
      expect(await f.call(approving, 'execution.run.permission.respond', answer))
        .toMatchObject({ status: 403, body: { error: 'present_user_required' } });
    }
    expect(await f.answerByMcp(approving, answer), style).toEqual({ ok: true });
    await expect.poll(async () => (await getRun()).inputTurns?.last?.state, { timeout: 60_000 }).toBe('completed');
    expect((await getRun()).attention?.requests ?? []).toEqual([]);
  }

  const terminalRunId = readExecution(await f.start(personToken))?.result?.runId;
  expect(terminalRunId).toEqual(expect.any(String));
  const terminal = async () => (await readRetainedExecutionRunRecords()).find(({ state }) => state.runId === terminalRunId)?.state;
  await expect.poll(async () => (await terminal())?.status, { timeout: 60_000 }).toBe('succeeded');
  const own = (await terminal())!;
  const guestRunId = `run_${randomUUID()}`;
  await retainExecutionRunState({ ...own, runId: guestRunId, admittedAccountId: 'guest', personStarterAccountId: undefined }, undefined,
    { serverId: homeId, accountId: 'guest', machineId: 'machine', installationId: f.installationId });
  expect(await f.answerByMcp(approving, { runId: guestRunId, requestId: randomUUID(), approved: true }))
    .toMatchObject({ errorCode: 'execution_run_not_found' });
  expect(ExecutionRunListResponseSchema.parse(await read(approving, 'list')).runs.map(run => run.runId)).not.toContain(guestRunId);
  expect(await read(approving, 'get', { runId: guestRunId })).toMatchObject({ errorCode: 'execution_run_not_found' });
  expect(await read(approving, 'wait', { runId: guestRunId })).toMatchObject({ errorCode: 'execution_run_not_found' });
  expect(await f.asPerson('guest', 'execution.run.get', { sessionId: null, runId: guestRunId }))
    .toMatchObject({ run: { runId: guestRunId } });
}, 180_000);

it('returns Run not found when another Account’s OAuth assistant answers from its own computer', async () => {
  const f = await fixture('guest');
  const oauth = { resource: `${homeOrigin}/mcp`, scope: MCP_OAUTH_DEFAULT_SCOPE };
  const person = (await f.createToken('guest')).token;
  const runId = readExecution(await f.start(person))?.result?.runId;
  expect(runId).toEqual(expect.any(String));
  const readStoredRun = async () => (await readRetainedExecutionRunRecords()).find(({ state }) => state.runId === runId)?.state;
  await expect.poll(async () => (await readStoredRun())?.status, { timeout: 60_000 }).toBe('succeeded');
  const own = (await readStoredRun())!;

  const foreignRunId = `run_${randomUUID()}`;
  await retainExecutionRunState({ ...own, runId: foreignRunId, admittedAccountId: 'owner', personStarterAccountId: undefined }, undefined,
    { serverId: homeId, accountId: 'owner', machineId: 'machine', installationId: f.installationId });
  expect(await f.asPerson('owner', 'execution.run.get', { sessionId: null, runId: foreignRunId }))
    .toMatchObject({ run: { runId: foreignRunId } });

  const other = (await f.createToken('guest', { ...API_TOKEN_FULL_GRANT_V1, approve: true, oauth })).token;
  const response = { requestId: randomUUID(), approved: true };
  expect(await f.answerByMcp(other, { ...response, runId })).toMatchObject({ errorCode: 'execution_run_not_allowed' });
  const reads = await f.callMcp(other, 'execution.run.list', { sessionId: null });
  expect(ExecutionRunListResponseSchema.parse(reads).runs.map(run => run.runId)).toEqual([runId]);
  expect(await f.callMcp(other, 'execution.run.get', { sessionId: null, runId: foreignRunId }))
    .toMatchObject({ errorCode: 'execution_run_not_found' });
  expect(await f.callMcp(other, 'execution.run.wait', { sessionId: null, runId: foreignRunId }))
    .toMatchObject({ errorCode: 'execution_run_not_found' });
  for (const refusedRunId of [`run_${randomUUID()}`, foreignRunId]) {
    expect(await f.answerByMcp(other, { ...response, runId: refusedRunId }))
      .toMatchObject({ errorCode: 'execution_run_not_found' });
  }
}, 180_000);

it('refuses to read or stop a background Run with a token revoked after the start', async () => {
  const f = await fixture();
  const token = await f.createToken('owner');
  const runId = readExecution(await f.start(token.token, running))?.result?.runId;
  expect(runId).toEqual(expect.any(String));
  await auth.revokeApiToken({ accountId: 'owner', tokenId: token.tokenId });
  for (const actionId of ['execution.run.get', 'execution.run.stop']) {
    expect((await f.call(token.token, actionId, { sessionId: null, runId })).status, actionId).toBe(401);
  }
  expect((await readRetainedExecutionRunRecords()).map(({ state }) => state.status)).toEqual(['running']);
}, 180_000);

it('lets a limited token start, read, continue and stop background Runs within its rules', async () => {
  const f = await fixture();
  const token = async (grant: Partial<ApiTokenGrantV1>) => (await f.createToken('owner', { ...API_TOKEN_FULL_GRANT_V1, ...grant })).token;
  const limited = await token({ permissionModes: ['read-only'], targets: { sessions: [], machines: ['machine'] },
    actions: { families: [], ids: ['start', 'get', 'list', 'send', 'stop'].map(name => `execution.run.${name}`) } });
  const started = await f.start(limited, running);
  const runId = readExecution(started)?.result?.runId;
  expect(runId, JSON.stringify(started)).toEqual(expect.any(String));
  for (const [actionId, input] of [['get', { runId }], ['list', {}], ['send', { runId, message: 'Once more' }]] as const) {
    const answer = await f.call(limited, `execution.run.${actionId}`, { sessionId: null, ...input });
    expect(readExecution(answer), `${actionId} ${JSON.stringify(answer)}`).toMatchObject({ ok: true });
  }
  // A token that may not start this Run may not continue it either.
  const planner = await token({ permissionModes: ['plan'] });
  expect(JSON.stringify(await f.call(planner, 'execution.run.send', { sessionId: null, runId, message: 'Go on' }))).toContain('permission_mode_not_granted');
  // Rules that tie new Sessions to one Agent say nothing about a background Run.
  const bound = await token({ create: { machineId: 'machine', agentTargetKey: `agent:${pluginId}/agent`, directory: 'managed',
    placement: { folderId: null, tagIds: [] } } });
  const refused = JSON.stringify(await f.call(bound, 'execution.run.stop', { sessionId: null, runId }));
  expect(refused).toContain('Let the token create Sessions with any Agent');
  expect(refused).not.toContain('noRunCreated');
  expect((await readRetainedExecutionRunRecords()).map(({ state }) => state.status)).toEqual(['running']);

  expect(readExecution(await f.call(limited, 'execution.run.stop', { sessionId: null, runId }))).toMatchObject({ ok: true });
  await expect.poll(async () => (await readRetainedExecutionRunRecords()).map(({ state }) => state.status), { timeout: 60_000 })
    .toEqual(['cancelled']);
}, 180_000);

it('gives a full API token the same answer about another person\'s background Run as that person\'s own app', async () => {
  const f = await fixture();
  const token = (await f.createToken('owner')).token;
  const started = await f.start(token);
  const runId = readExecution(started)?.result?.runId as string;
  await expect.poll(async () => (await readRetainedExecutionRunRecords()).map(({ state }) => state.status), { timeout: 60_000 }).toEqual(['succeeded']);
  const own = (await readRetainedExecutionRunRecords())[0]!.state;
  const theirs = { ...own, runId: `run_${randomUUID()}`, admittedAccountId: 'guest', personStarterAccountId: undefined };
  await retainExecutionRunState(theirs, undefined, { serverId: homeId, accountId: 'guest', machineId: 'machine', installationId: f.installationId });

  // The computer decides whose Run it is: the guest sees it, the computer's owner doesn't.
  expect(await f.asPerson('guest', 'execution.run.get', { sessionId: null, runId: theirs.runId })).toMatchObject({ run: { runId: theirs.runId } });
  expect(await f.asPerson('owner', 'execution.run.get', { sessionId: null, runId: theirs.runId })).toMatchObject({ errorCode: 'execution_run_not_found' });
  for (const [actionId, input] of [['get', {}], ['wait', {}], ['ensure', {}], ['send', { message: 'Once more' }], ['stop', {}]] as const) {
    const refused = await f.call(token, `execution.run.${actionId}`, { sessionId: null, runId: theirs.runId, ...input });
    expect(refused.body, actionId).toMatchObject({ execution: { ok: false, errorCode: 'execution_run_not_found' } });
  }
  const listed = readExecution(await f.call(token, 'execution.run.list', { sessionId: null }))?.result?.runs as Array<{ runId: string }>;
  expect(listed.map(run => run.runId)).toEqual([runId]);
}, 180_000);
