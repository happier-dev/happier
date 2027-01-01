import { randomUUID } from 'node:crypto';

import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { readRpcErrorCode, RPC_ERROR_CODES } from '@happier-dev/protocol/rpc/errors';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import axios from 'axios';
import { io } from 'socket.io-client';
import { expect, it, onTestFinished } from 'vitest';

import { requestOtherComputerSignIn } from '@/api/accountSignInForOtherComputer';
import { buildCurrentCliClientCompatibilitySocketAuth } from '@/api/clientCompatibility/cliClientCompatibility';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { authorizeMachineRpcRequest, verifyMachineRpcAdmissionCurrent } from '@/api/machine/machineRpcAuthorization';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createDaemonApprovalExecutionOriginCurrentness } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { callExactMachineRpc } from '@/session/transport/rpc/machineRpc';

import { registerApprovalRpcHandlers } from './approvals';

const fixtureSource = new URL('../../../../../packages/tests/src/testkit/actionExecutorBoundary.ts', import.meta.url).href;
const { createActionExecutorBoundaryFixture }: {
  createActionExecutorBoundaryFixture(overrides: Partial<ActionExecutorDeps>): ActionExecutorDeps;
} = await import(fixtureSource);

const actionId = 'session.message.send';
const actionArgs = { sessionId: 'another-session', message: 'Do this' };

/** The person's own computer behind a real Home: its relay, Artifact rows, approval handlers and origin check are all real. */
async function createOwnComputer() {
  const { createDeploymentSocketHome } = await import('../../../../server/sources/testkit/deploymentSocketHome.testkit.mjs');
  const home = await createDeploymentSocketHome();
  onTestFinished(() => home.close());
  const { accountId, serverId, machineId, installationId, baseUrl, token, daemonToken } = home;
  if (!daemonToken) throw new Error('Missing the CLI login');
  const store = createCliApprovalsArtifactStore({ serverId, serverIdentityId: serverId, serverHttpBaseUrl: baseUrl,
    credentials: { token: daemonToken, encryption: null, credentialProvenance: 'stored_session' } });
  const ran: string[] = [];
  const executor = createActionExecutor(createActionExecutorBoundaryFixture({ approvalsGet: store.approvalsGet, approvalsUpdate: store.approvalsUpdate,
    sessionSendMessage: async ({ message }) => { ran.push(message); return { status: 'accepted', localId: 'sent' }; },
    isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentness({ accountId, machineId, serverId,
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId: serverId }),
      resolveTarget: async ({ target }) => target,
      isAccountCurrent: async () => true, listAccountApiTokens: async () => ({ tokens: [] }) }),
  }));
  const currentAccount = { accountId, serverId, serverIdentityId: serverId };
  const computer = new RpcHandlerManager({ scopePrefix: machineId, localMachineId: machineId, encryptionMode: 'plain', logger: () => {},
    authorizeRequest: request => authorizeMachineRpcRequest(request, { machineId,
      resolveCustodianAccountId: async () => accountId, resolveInstallationId: () => installationId,
      verifyMachineAdmission: input => verifyMachineRpcAdmissionCurrent({ ...input,
        privateKey: home.keys.secretKey, daemonToken, serverHttpBaseUrl: baseUrl }) }) });
  registerApprovalRpcHandlers({ rpcHandlerManager: computer, actionExecutor: { ...executor,
    replayApprovedApprovalRequest: (args, ingress) => executor.replayApprovedApprovalRequest({ ...args, currentAccount }, ingress) } });
  const socket = io(baseUrl, { path: '/v1/updates', transports: ['websocket'], autoConnect: false, reconnection: false,
    auth: { token: daemonToken, clientType: 'machine-scoped', machineId, installationId,
      installationMlDsa65PublicKey: encodeBase64(home.keys.publicKey, 'base64url'),
      installationProof: signMachineInstallationProof({ payload: { version: 1, installationId, machineId, accountId },
        privateKey: home.keys.secretKey }),
      ...buildCurrentCliClientCompatibilitySocketAuth('daemon') } });
  onTestFinished(() => { socket.close(); });
  socket.on(SOCKET_RPC_EVENTS.REQUEST, (request, acknowledge) => {
    void runWithServerHttpBaseUrl(baseUrl, () => computer.handleRequest(request, undefined, 'authenticated_home_socket')).then(acknowledge);
  });
  socket.on('connect', () => computer.onSocketConnect(socket));
  socket.on('disconnect', () => computer.onSocketDisconnect());
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
    socket.connect();
  });
  const methods = [RPC_METHODS.APPROVAL_REQUEST_DECIDE, RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED];
  expect(await computer.waitForRegisteredHandlers(methods, { timeoutMs: 10_000 })).toEqual({ status: 'ready' });

  return {
    daemonToken, ran,
    signInFor: (computerId: string) => requestOtherComputerSignIn(token, { machineId: computerId, serverHttpBaseUrl: baseUrl }),
    ownMachineId: machineId,
    /** Writes the row the way any holder of this sign-in can: a plain Artifact that says what it likes. */
    writeApproved: async (signIn: string) => {
      const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'approved', createdAtMs: 1, updatedAtMs: 2, createdBy: { surface: 'system' },
        requestedSurface: 'cli', approval: { flow: 'deferred', result: 'required' }, actionId, actionArgs, summary: 'Send a message',
        decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2, decidingAccountId: accountId },
        executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' }, serverId, serverIdentityId: serverId,
          accountId, machineId, sessionId: actionArgs.sessionId, target: { kind: 'session', sessionId: actionArgs.sessionId }, actionId, requestId: randomUUID() } });
      const id = randomUUID();
      const written = await axios.post(`${baseUrl}/v1/artifacts`, { id, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(request)),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(request) }) },
      { headers: { Authorization: `Bearer ${signIn}` }, validateStatus: () => true });
      expect(written.status, JSON.stringify(written.data)).toBe(200);
      return id;
    },
    status: async (artifactId: string) => (await runWithServerHttpBaseUrl(baseUrl,
      () => store.approvalsGet({ artifactId, serverId: null })) as { status?: string } | null)?.status,
    ask: async (signIn: string, method: string, request: Readonly<Record<string, unknown>>) => {
      try {
        return await callExactMachineRpc({ credentials: { token: signIn, encryption: null }, serverUrl: baseUrl, machineId, method, request, timeoutMs: 30_000 });
      } catch (error) {
        if (readRpcErrorCode(error) !== RPC_ERROR_CODES.FORBIDDEN) throw error;
        return { refused: (error as { failureCause?: { errorCode?: string } }).failureCause?.errorCode ?? RPC_ERROR_CODES.FORBIDDEN };
      }
    },
  };
}

it("doesn't run what another person's computer marked as allowed on the person's own computer", async () => {
  const own = await createOwnComputer();
  const other = await own.signInFor('someone-elses-computer');
  for (const [method, input, refused] of [
    [RPC_METHODS.APPROVAL_REQUEST_DECIDE, { decision: 'approve' }, RPC_ERROR_CODES.FORBIDDEN],
    [RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED, {}, 'present_user_required'],
  ] as const) {
    const artifactId = await own.writeApproved(other);
    const answer = await own.ask(other, method, { artifactId, ...input });
    expect.soft({ method, ran: own.ran.splice(0), status: await own.status(artifactId), answer })
      .toEqual({ method, ran: [], status: 'approved', answer: { refused } });
  }
}, 120_000);

it('still runs it for the computer the sign-in was made for, and for the own terminal', async () => {
  const own = await createOwnComputer();
  for (const signIn of [await own.signInFor(own.ownMachineId), own.daemonToken]) {
    const artifactId = await own.writeApproved(signIn);
    const answer = await own.ask(signIn, RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED, { artifactId });
    expect.soft({ ran: own.ran.splice(0).length, status: await own.status(artifactId), answer })
      .toMatchObject({ ran: 1, status: 'executed', answer: { ok: true } });
  }
}, 120_000);
