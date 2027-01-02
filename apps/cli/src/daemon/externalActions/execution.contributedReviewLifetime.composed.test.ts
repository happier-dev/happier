import { afterEach, expect, it, vi } from 'vitest';
import { readActionOperationTerminalResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createPlainProjectAccountRefRow, projectAccountRowsReadHttpResponse } from '@/workspaces/projectAccountRows.testkit';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createSessionRecordFixture, createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { ReviewHumanStateV1Schema } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { registerScmHandlers } from '@/rpc/handlers/scm';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { executeScmActionOperation } from '@/scm/actions/executeScmActionOperation';
import { createTestGitScmBackendRegistry } from '@/scm/rpc/__tests__/testRpcHarness';
import { createLocalScmRepositoryFixture } from '@/testkit/scm/scmBackendContractFixtures';
import { runWithRealGitScmRuntime } from '../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';
import { custodianId, homeId, machineId, onAnotherPersonsMachine, requesterId } from './anotherPersonsMachine.testkit';

afterEach(() => vi.restoreAllMocks());

const action = { pluginId: 'acme.review-lifetime', localId: 'start' };
const sessionId = 'c111111111111111111111111';
const reviewer = { kind: 'person', principal: { kind: 'account', accountId: requesterId }, required: true };
const credentials = { token: 'fixture', encryption: null };

/** The Machine's real local receiver for the comparison a running Review Action takes next. */
function createMachineReceiver(directory: string, arriving: () => void) {
  const resolveInstallationId = () => readInstallationIdentityIfExistsSync()?.installationId ?? null;
  const received: Array<Readonly<{ accountId?: string; token?: string }>> = [];
  const rpc = new RpcHandlerManager({
    scopePrefix: machineId, encryptionMode: 'plain', logger: () => {},
    authorizeRequest: request => {
      arriving();
      const authorization = request.localActionContext?.externalActionExecutionAuthorization;
      received.push({ accountId: authorization?.binding.accountId, token: authorization?.token });
      return authorizeMachineRpcRequest(request, {
        machineId, resolveHomeServerIdentityId: async () => homeId, resolveCustodianAccountId: async () => custodianId,
        resolveInstallationId, verifyMachineAdmission: async () => false,
      });
    },
  });
  const filesystem = createFilesystemEffectAdmission({
    resolveHomeServerIdentityId: async () => homeId,
    resolveHostIdentity: async () => ({ machineId, installationId: resolveInstallationId()!, custodianAccountId: custodianId }),
  });
  const registry = createTestGitScmBackendRegistry();
  registerScmHandlers(rpc, directory, {
    machineId, registry,
    actionExecutor: createActionExecutor({ scmActionExecute: input => executeScmActionOperation({
      ...input, actionContext: input.context, workingDirectory: directory, accessPolicy: { kind: 'osUser' }, registry,
      authorizeSession: async selected => selected === sessionId,
    }) }),
    selectWorkspaceSource: filesystem.selectWorkspaceSource,
    admitWorkspaceSource: filesystem.rpc,
    resolveRequester: filesystem.resolveRpcRequester,
  });
  return { received, invoke: rpc.invokeLocal.bind(rpc) };
}

it.each(['connected', 'disconnected', 'own-computer-disconnected', 'retired', 'retired-at-next-step', 'stopped', 'left-before-start'] as const)('uses the admitted requester for a contributed Review (%s)', mode => runWithRealGitScmRuntime(async () => {
  const directory = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-review-lifetime-' }).rootPath;
  const caller = new AbortController();
  const personId = mode === 'own-computer-disconnected' ? custodianId : requesterId;
  const callerLeaves = mode === 'disconnected' || mode === 'own-computer-disconnected';
  const readingProject = Promise.withResolvers<void>();
  const proceed = Promise.withResolvers<void>();
  let installationCurrent = true;
  const receiver = createMachineReceiver(directory, () => { if (mode === 'retired-at-next-step') installationCurrent = false; });
  const projectProofs: Array<string | undefined> = [];
  const metadata = buildSessionMetadataEnvelopeFields({
    writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
    credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
    metadata: { path: directory, host: 'fixture', machineId, workspaceId: 'project-checkout', projectId: 'account-project' },
    agentState: {},
  });
  const session = createSessionRecordFixture({ id: sessionId, share: null, active: false, encryptionMode: 'plain', metadataLayoutVersion: 1,
    metadata: metadata.sharedMetadata.ciphertext, metadataVersion: 0, ownerMetadata: metadata.ownerMetadata, agentState: metadata.agentState,
    ...(metadata.displayProjectionV1 ? { displayProjectionV1: metadata.displayProjectionV1 } : {}),
    effectiveAccess: createSessionNotificationContextFixture(sessionId).effectiveAccess });
  await onAnotherPersonsMachine({
    mode: 'plain', signerId: personId, mountInstalledExecutor: true, signedActionIds: ['action.invoke'], ask: async () => ({ request: {}, header: {} }),
    isInstallationCurrent: () => installationCurrent,
    invokeLocalMachineAction: receiver.invoke,
    plugins: [{
      manifest: createPluginManifestV2Fixture({ id: action.pluginId, contributes: { actions: [{
        id: action.localId, title: 'Start Review', scopes: ['global'], surfaces: ['ui'], placementBindings: [], confirmation: { title: 'Start Review' },
        execution: { target: 'daemon' }, dangerLevel: 'writesLocal',
        operation: { version: 1, visibility: 'activity', progress: 'indeterminate', cancellation: 'supported',
          presentation: { onStart: 'activity' } },
        inputSchema: { type: 'object', additionalProperties: false }, resultSchema: { type: 'object' },
      }] } }),
      files: { 'daemon.mjs': `
        export function activate(api) {
          api.actions.register('${action.localId}', async (_input, context) => {
            const step = async (name, input) => {
              try { return await context.services.actions.execute(name, input, { signal: context.signal }); }
              catch (error) {
                if (context.signal.aborted) throw context.signal.reason;
                return { refused: { code: error.code ?? error.rpcErrorCode ?? null, message: error.message, failureCause: error.data?.failureCause ?? error.failureCause ?? null } };
              }
            };
            const review = await step('review.start', ${JSON.stringify({
              sessionId, cwd: directory, scope: 'repository', instructions: 'Review the linked Session.', reviewers: [reviewer],
            })});
            const next = await step('scm.diffSummary.capture', ${JSON.stringify({
              cwd: directory, sessionId, source: { kind: 'workingTree' }, projection: { kind: 'index' },
            })});
            return { ...(review.refused ? { started: false, ...review.refused } : { started: true, reviewRound: review.reviewRound ?? null }),
              next: next.refused ?? { captured: next.success === true } };
          });
        }` },
    }],
    homeRoutes(app) {
      app.get(`/v2/sessions/${sessionId}`, async () => ({ session }));
      const row = createPlainProjectAccountRefRow({ id: 'project-checkout', serverId: homeId, machineId,
        rootPath: directory, projectKey: 'account-project', createdAtMs: 1 });
      app.post('/v1/account/project-rows/:operation', async ({ headers, url, body }) => {
        projectProofs.push(String(headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]));
        readingProject.resolve();
        await proceed.promise;
        return projectAccountRowsReadHttpResponse([row], url, body).data;
      });
      app.post<{ Params: { reviewId: string } }>('/v1/reviews/:reviewId/reviewers', async ({ params, body }) => {
        const { reviewId } = params;
        expect(body).toMatchObject({ roundOrdinal: 1, reviewers: [{ principal: reviewer.principal, required: true }] });
        return ReviewHumanStateV1Schema.parse({ reviewId, roundOrdinal: 1, requests: [{
          id: 'request', roundOrdinal: 1, principal: reviewer.principal, required: true, needsAccess: false,
        }], verdicts: [], needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you',
          needsYou: true, requestedVerdict: true, pendingDecisions: false, canSubmitVerdict: true } });
      });
    },
  }, async machine => {
    await updateMachineRegistration(() => ({ machineId, accountId: custodianId }));
    const sealed = await machine.sealAction('action.invoke', { action, input: {} }, 'manage', { confirmed: true });
    if (mode === 'left-before-start') {
      caller.abort(Object.assign(new Error('Caller disconnected'), { code: 'SOCKET_RPC_ABORTED' }));
      expect(await machine.deliver(sealed, caller.signal)).toMatchObject({ ok: false, errorCode: 'cancelled' });
      expect(machine.operations?.store.list({ accountId: personId, machineId }).items).toEqual([]);
      expect(projectProofs).toEqual([]);
      expect(receiver.received).toEqual([]);
      expect(machine.requests).not.toContain('POST /v1/artifacts');
      return;
    }
    const running = machine.deliver(sealed, caller.signal);
    try {
      await Promise.race([readingProject.promise, running.then(result => { throw new Error(JSON.stringify(result)); })]);
      const scope = { accountId: personId, machineId };
      const runtime = machine.operations;
      const snapshot = runtime?.store.list(scope).items.find(item => item.state === 'running' && item.actionId === buildQualifiedPluginContributionKey(action));
      expect(['accepted', 'running'], JSON.stringify({
        requests: machine.requests, operations: runtime?.store.list(scope).items,
      })).toContain(snapshot?.state);
      if (!runtime || !snapshot) throw new Error('Review Action was not admitted as an operation');
      expect(snapshot.actor).toEqual({ actorKind: 'person', accountId: personId });
      if (mode === 'retired') installationCurrent = false;
      if (callerLeaves) caller.abort(Object.assign(new Error('Caller disconnected'), { code: 'SOCKET_RPC_ABORTED' }));
      if (mode === 'stopped') expect(runtime.runner.cancel(scope, snapshot.operationId)).toMatchObject({ kind: 'requested' });
      proceed.resolve();
      const terminal = await runtime.runner.waitForCompletion(scope, snapshot.operationId);
      const result = terminal && readActionOperationTerminalResultV1(terminal);
      const response = await running;
      if (callerLeaves) expect(response).toMatchObject({ ok: false, errorCode: 'cancelled' });
      const evidence = JSON.stringify({ result, response, terminal, requests: machine.requests, projectProofs, received: receiver.received });
      if (mode === 'stopped') {
        expect(result, evidence).toMatchObject({ ok: false, errorCode: 'plugin_action_aborted' });
        expect(receiver.received).toEqual([]);
        expect(machine.requests).not.toContain('POST /v1/artifacts');
      } else if (mode === 'retired') {
        expect(result, evidence).toMatchObject({ ok: true, result: { started: false, code: 'project_association_unavailable',
          failureCause: { phase: 'session.accepted_workspace', errorClass: 'Error', errorCode: null, httpStatus: null },
          next: { code: 'not_authenticated' } } });
        expect(receiver.received).toEqual([]);
        expect(machine.requests).not.toContain('POST /v1/artifacts');
      } else {
        expect(result, evidence).toMatchObject({ ok: true, result: {
          started: true, reviewRound: { reviewId: expect.any(String), roundOrdinal: 1 },
          next: mode === 'retired-at-next-step' ? { failureCause: { phase: 'rpc.admission.machine_currentness' } } : { captured: true },
        } });
        // The next step is the same person's, not the computer owner's.
        expect(new Set(receiver.received.map(step => JSON.stringify(step)))).toEqual(
          new Set([JSON.stringify({ accountId: personId, token: sealed.authorization.token })]));
        expect(projectProofs).toEqual([sealed.authorization.token]);
        expect(machine.requests).toContain('POST /v1/artifacts');
      }
    } finally {
      proceed.resolve();
      await running;
    }
  });
}), 120_000);
