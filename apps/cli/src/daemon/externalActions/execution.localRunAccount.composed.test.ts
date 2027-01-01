import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import type { Socket } from 'socket.io';
import { EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1, EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1 } from '@happier-dev/protocol/actions/externalActionApi';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import type { SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';
import { installationXWingPublicKeyFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createExternalActionDaemonDispatcher } from '../../../../server/sources/app/api/socket/externalActionDispatcher';
import { forwardRpcCall } from '../../../../server/sources/app/api/socket/rpc/forwardRpcCall';
import { registerExternalActionRoutes } from '../../../../server/sources/app/api/routes/actions/registerExternalActionRoutes';
import { machinesRoutes } from '../../../../server/sources/app/api/routes/machines/machinesRoutes';
import { qualifyCurrentAccountStoredContentSocket } from '../../../../server/sources/app/api/testkit/accountStoredContentCompatibility';
import { createAuthenticatedFakeSocket, createSocketRoomDiscoveryHarness } from '../../../../server/sources/app/api/testkit/socketHarness';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { auth } from '../../../../server/sources/app/auth/auth';
import { db } from '../../../../server/sources/storage/db';
import { createLightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { accountSettingsParse, FeaturesResponseSchema } from '@happier-dev/protocol';
import { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import type { ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createDaemonControlApp, type startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { readRetainedExecutionRunRecord, retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { readStoredCredentialsForServerId, writeDaemonState, writeStoredCredentialsForServerId } from '@/persistence';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// Replace only the fixture's OS listener publication. The test opens a real
// localhost listener with those same production daemon owners below.
vi.mock('@/daemon/controlServer', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlServer')>(),
  startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
    boundary.control = input;
    return { port: 43129, stop: async () => {} };
  },
}));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); boundary.control = null; });

it.each(['execution.run.get', 'execution.run.stop'] as const)(
  'keeps credential-derived owner access and refuses foreign retained Runs from the CLI on the installed Machine (%s)', async actionId => {
    const homeId = 'srv_local_run_account';
    const serverId = 'local-run-home';
    const homeOrigin = 'https://session-home.test';
    const home = await createLightSqliteHarness({ tempDirPrefix: 'local-run-home-', initAuth: true, initEncrypt: true, env: {
      HAPPIER_SERVER_IDENTITY_ID: homeId, AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true' } });
    onTestFinished(() => home.close());
    for (const id of ['requester', 'another-account']) await db.account.create({ data: { id, encryptionMode: 'plain' } });
    const credentials = {
      token: await auth.createToken('requester', undefined, { kind: 'account', authority: 'present_user', signIn: 'new' }),
      encryption: null, credentialProvenance: 'stored_session',
    } as const;
    vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
    const accountSettings = accountSettingsParse({ actionsSettingsV1: { v: 1, actions: {},
      approvalWaivedSurfaces: { 'execution.run.stop': ['cli', 'rpc'] } } });
    const nativeFetch = globalThis.fetch;
    const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
      credentials, accountActionCredentials: credentials, requesterCredentials: credentials,
      serverId, externalActionAccountId: 'requester', ordinaryAccountSession: true,
      homeServerIdentityId: homeId, accountSettings,
      machineAccess: { custodianAccountId: 'requester', role: 'manage' },
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId: 'machine' }),
    });
    const homeFetch = globalThis.fetch;
    // Keep daemon discovery on the actual loopback listener.
    vi.stubGlobal('fetch', ((input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      return url.hostname === '127.0.0.1' ? nativeFetch(input, init) : homeFetch(input, init);
    }) satisfies typeof fetch);
    const features = { status: 'ready' as const,
      features: FeaturesResponseSchema.parse({ features: { execution: { runs: { enabled: true } } } }) };
    h.machine.setRPCHandlers({ spawnSession: h.daemon.spawnSession, stopSession: h.daemon.stopSession, requestShutdown() {} }, {
      externalActionIngressOwner: h.daemon.externalActionIngressOwner,
      getServerFeaturesSnapshot: () => features, resolveServerFeaturesSnapshot: () => features,
    });
    const installationMlDsa65PublicKey = Buffer.from(readInstallationMlDsa65PublicKey(h.f.installation), 'base64url');
    await db.machine.create({ data: {
      id: 'machine', accountId: 'requester', active: true,
      metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test',
        homeDir: '/home/user', happyHomeDir: '/home/user/.happier' }),
      dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
      installationId: h.f.installation.installationId, installationMlDsa65PublicKey,
      installationXWingPublicKey: installationXWingPublicKeyFixture(installationMlDsa65PublicKey),
      operationProtocolCapabilitiesRevision: 1,
      operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } },
    } });
    const machineReceiver: unknown = Reflect.get(h.machine, 'rpcHandlerManager');
    if (!(machineReceiver instanceof RpcHandlerManager)) throw new Error('Missing installed Machine receiver');
    const computer = createAuthenticatedFakeSocket({
      id: 'requester-computer',
      data: { clientType: 'machine-scoped', userId: 'requester', machineId: 'machine',
        verifiedMachineInstallationId: h.f.installation.installationId },
      timeout: () => ({ emitWithAck: async (_event: string, packet: SocketRpcRequestPayload) => machineReceiver.handleRequest(packet) }),
    });
    qualifyCurrentAccountStoredContentSocket(computer);
    const io = createSocketRoomDiscoveryHarness(async room =>
      room === computer.id || room === `rpc:requester:machine:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`
        ? [computer as unknown as Socket] : []);
    const homeApp = createAuthenticatedTestApp({ authentication: 'real' });
    onTestFinished(() => homeApp.close());
    machinesRoutes(homeApp);
    registerExternalActionRoutes(homeApp, { dispatch: createExternalActionDaemonDispatcher({ io, forwardRpc: forwardRpcCall }) });
    onTestFinished(installAxiosFastifyAdapter({ app: homeApp, origin: homeOrigin, restoreSignedRequests: true }));
    const http = axios.create();
    const fixtureGet = vi.mocked(axios.get).getMockImplementation()!;
    const fixturePost = vi.mocked(axios.post).getMockImplementation()!;
    // Keep the installed daemon's Project and settings fixture. Let Home own
    // Machine inventory, Action authorization, and Action delivery.
    vi.mocked(axios.get).mockImplementation((url, ...args) =>
      new URL(url).pathname.startsWith('/v1/machines/') ? http.get(url, ...args) : fixtureGet(url, ...args));
    vi.mocked(axios.post).mockImplementation((url, ...args) => {
      const path = new URL(url).pathname;
      return path.startsWith(EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1) || path.startsWith('/v1/machines/')
        ? http.post(url, ...args) : fixturePost(url, ...args);
    });

    const run: ExecutionRunState = {
      runId: 'owner-run', callId: 'owner-call', sidechainId: 'owner-sidechain', sessionId: null,
      depth: 0, intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
      instructions: 'Retained private owner input', permissionMode: 'read_only', retentionPolicy: 'resumable',
      runClass: 'bounded', ioMode: 'request_response', status: 'cancelled', startedAtMs: 1, finishedAtMs: 2,
      requesterWorkAttributionV1: { serverId: homeId, accountId: 'requester', machineId: 'machine',
        installationId: h.f.installation.installationId },
    };
    await retainExecutionRunState(run);
    await retainExecutionRunState({ ...run, runId: 'foreign-run', callId: 'foreign-call', sidechainId: 'foreign-sidechain',
      requesterWorkAttributionV1: { ...run.requesterWorkAttributionV1!, accountId: 'another-account' } });
    const control = boundary.control;
    if (!control?.externalActionApi) throw new Error('Missing installed daemon Action ingress');
    // Requester Session setup may replace its own credential projection. Publish
    // the installed Account session used by this independent local CLI request.
    await writeStoredCredentialsForServerId(serverId, credentials);
    expect(control.externalActionApi.currentServerId).toBe(serverId);
    expect(control.externalActionApi.currentAccountId).toBe('requester');
    expect((await readStoredCredentialsForServerId(serverId))?.token === credentials.token).toBe(true);
    const controlToken = 'local-run-control';
    const app = createDaemonControlApp({ ...control, controlToken });
    try {
      await app.listen({ host: '127.0.0.1', port: 0 });
      const address = app.server.address();
      if (!address || typeof address === 'string') throw new Error('Missing local control listener');
      writeDaemonState({ pid: process.pid, startedAt: Date.now(), startedWithCliVersion: 'test',
        httpPort: address.port, controlToken, machineId: 'machine', accountId: 'requester' });
      const executor = createCliActionExecutorFromCredentials({ credentials, serverId,
        serverApiUrl: homeOrigin, serverIdentityId: homeId, machineId: 'machine', externalActionClient: true,
        readCredentials: async () => credentials,
        actionsSettingsProvider: createActionSettingsProvider({ accountSettings }),
      });
      let manager: ExecutionRunHostBridge | undefined;
      if (actionId === 'execution.run.stop') {
        // Observe recovery without replacing it. The real Get discovers the
        // installed bridge; seed already-admitted live work at that owner.
        const recovery = vi.spyOn(ExecutionRunHostBridge.prototype, 'getForRequest');
        const recoveredOwner = await executor.execute('execution.run.get', { sessionId: null, runId: 'owner-run' },
          { surface: 'cli', authority: 'present_user' });
        expect(recoveredOwner, JSON.stringify(recoveredOwner)).toMatchObject({ ok: true });
        const recovered = recovery.mock.contexts.find(context => context instanceof ExecutionRunHostBridge
          && context.get('owner-run'));
        if (!(recovered instanceof ExecutionRunHostBridge)) throw new Error('Missing installed Run bridge');
        manager = recovered;
        for (const runId of ['owner-run', 'foreign-run']) {
          // Recovery is per Run; load each one through its owner before reviving it.
          await manager.getForRequest(runId, null, undefined, { scopedWorkProof: undefined });
          const live = manager.get(runId);
          if (!live) throw new Error('Missing recovered Run');
          live.status = 'running';
          delete live.finishedAtMs;
          await retainExecutionRunState(live);
        }
      }
      const beforeForeign = await readRetainedExecutionRunRecord('foreign-run');
      // No requester identity or private custody enters the caller's input/context.
      const foreign = await executor.execute(actionId, { sessionId: null, runId: 'foreign-run' },
        { surface: 'cli', authority: 'present_user' });
      expect(foreign, JSON.stringify(foreign)).toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
      expect(await readRetainedExecutionRunRecord('foreign-run')).toEqual(beforeForeign);
      const owner = await executor.execute(actionId, { sessionId: null, runId: 'owner-run' },
        { surface: 'cli', authority: 'present_user' });
      expect(owner, JSON.stringify(owner)).toMatchObject(actionId === 'execution.run.get'
        ? { ok: true, result: { run: { runId: 'owner-run' } } } : { ok: true });
      if (actionId === 'execution.run.stop') {
        expect(await executor.execute('execution.run.get', { sessionId: null, runId: 'owner-run' },
          { surface: 'cli', authority: 'present_user' }))
          .toMatchObject({ ok: true, result: { run: { runId: 'owner-run', status: 'cancelled' } } });
        expect(manager?.get('foreign-run')?.status).toBe('running');
        expect(await readRetainedExecutionRunRecord('foreign-run')).toEqual(beforeForeign);
      }
    } finally { await app.close(); }
  },
);
