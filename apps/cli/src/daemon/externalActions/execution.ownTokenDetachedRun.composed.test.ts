import { randomUUID } from 'node:crypto';
import axios from 'axios';
import type { Socket } from 'socket.io';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1 } from '@happier-dev/protocol/actions/externalActionApi';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { FeaturesResponseSchema } from '@happier-dev/protocol';

import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createDaemonControlApp, type startDaemonControlServer } from '@/daemon/controlServer';
import { readRetainedExecutionRunRecords } from '@/daemon/executionRunRegistry';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { writeDaemonState } from '@/persistence';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createExternalActionDaemonDispatcher } from '../../../../server/sources/app/api/socket/externalActionDispatcher';
import { forwardRpcCall } from '../../../../server/sources/app/api/socket/rpc/forwardRpcCall';
import { createAuthenticatedFakeSocket, createSocketRoomDiscoveryHarness } from '../../../../server/sources/app/api/testkit/socketHarness';
import { qualifyCurrentAccountStoredContentSocket } from '../../../../server/sources/app/api/testkit/accountStoredContentCompatibility';
import { registerExternalActionRoutes } from '../../../../server/sources/app/api/routes/actions/registerExternalActionRoutes';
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
const pluginId = 'acme.project-launch';

/** Home and a computer, with one Account signed in there and one guest who manages it. */
async function fixture() {
  const home = await createLightSqliteHarness({ tempDirPrefix: 'own-token-run-', initAuth: true, initEncrypt: true, env: {
    HAPPIER_SERVER_IDENTITY_ID: homeId, AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
    HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true' } });
  onTestFinished(() => home.close());
  for (const id of ['owner', 'guest']) await db.account.create({ data: { id, encryptionMode: 'plain' } });
  const credentials = { encryption: null,
    token: await auth.createToken('owner', undefined, { kind: 'account', authority: 'present_user', signIn: 'new' }) };
  const features = { status: 'ready' as const, features: FeaturesResponseSchema.parse({ features: { execution: { runs: { enabled: true } } } }) };
  const nativeFetch = globalThis.fetch;
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, {
    manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: { agents: [{ id: 'agent', title: 'Token Agent',
      runtime: { kind: 'custom' }, primary: 'sessions', capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true,
        executionRunContext: { versions: [1] } } } }] } }),
    files: { 'daemon.mjs': `import { factory } from './agent.mjs'; export function activate(api) {
      api.agents.register('agent', factory, { sessionRunnerFactory: { module: './agent.mjs', export: 'factory', runtimeApiVersion: 1 } }); }`,
      'agent.mjs': `async function open() { let listener; return {
        watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
        async send(input) { const turnId = input.delivery.turnId;
          listener?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
          listener?.({ kind: 'turn-start', turnId, startedBy: 'host' });
          listener?.({ kind: 'message-delta', turnId, channel: 'assistant', text: 'token run finished' });
          listener?.({ kind: 'turn-complete', turnId }); return { status: 'admitted' }; },
        async cancel() { return { status: 'notRunning' }; }, async dispose() { listener = undefined; }
      }; }
      export function factory() { return { sessions: { open } }; }` },
  }, undefined, {
    credentials, accountActionCredentials: credentials, requesterCredentials: credentials, ordinaryAccountSession: true,
    agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
    externalActionAccountId: 'owner', homeServerIdentityId: homeId, machineAccess: { custodianAccountId: 'owner', role: 'manage' },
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
    httpPort: address.port, controlToken: boundary.control.controlToken, machineId: 'machine', accountId: 'owner' });
  await db.machine.create({ data: { id: 'machine', accountId: 'owner', active: true,
    metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
      homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }),
    dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'), operationProtocolCapabilitiesRevision: 1,
    installationId: h.f.installation.installationId, installationPublicKey: Buffer.from(h.f.installation.publicKey, 'base64url'),
    operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
  expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: 'owner', machineId: 'machine',
    principal: { kind: 'account', accountId: 'guest' }, level: 'admin' }))).toMatchObject({ kind: 'saved' });

  // Socket.IO is the transport boundary between Home and the computer.
  const manager: unknown = Reflect.get(h.machine, 'rpcHandlerManager');
  if (!(manager instanceof RpcHandlerManager)) throw new Error('Missing installed Machine receiver');
  boundary.computer = manager;
  const computer = createAuthenticatedFakeSocket({ id: 'owner-computer', data: { clientType: 'machine-scoped', userId: 'owner',
    machineId: 'machine', verifiedMachineInstallationId: h.f.installation.installationId },
  timeout: () => ({ emitWithAck: async (_event: string, packet: SocketRpcRequestPayload) => manager.handleRequest(packet) }) });
  qualifyCurrentAccountStoredContentSocket(computer);
  const io = createSocketRoomDiscoveryHarness(async room =>
    room === computer.id || room === `rpc:owner:machine:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}` ? [computer as unknown as Socket] : []);
  const app = createAuthenticatedTestApp({ authentication: 'real' });
  onTestFinished(() => app.close());
  sessionRoutes(app);
  accountRoutes(app);
  machinesRoutes(app);
  registerPluginAvailabilityRoutes(app);
  registerExternalActionRoutes(app, { dispatch: createExternalActionDaemonDispatcher({ io, forwardRpc: forwardRpcCall }) });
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
  const request = { sessionId: null, cwd: h.cwd, intent: 'task', instructions: 'Say it',
    backendTarget: { kind: 'agent', identity: { pluginId, localId: 'agent' } }, permissionMode: 'read_only',
    retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' };
  const start = (token: string) => call(token, 'execution.run.start', request);
  const ensureOrStart = (token: string) => call(token, 'execution.run.ensure_or_start', { sessionId: null, start: request });
  return { createToken, start, ensureOrStart };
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
  { name: 'a limited token', account: 'owner', reason: 'run_agent_start_not_granted',
    grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['execution.run.start' as const] }, approve: false } },
  { name: 'a full token of a guest who manages the computer', account: 'guest', reason: 'Not available on someone else’s computer yet.' },
])('starts nothing without a Session for $name', async ({ account, grant, reason }) => {
  const f = await fixture();
  const token = await f.createToken(account, grant);
  const refused = await f.start(token.token);
  expect(JSON.stringify(refused)).toContain(reason);
  expect(await readRetainedExecutionRunRecords()).toEqual([]);
}, 180_000);
