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
import { homeId, machineId, onAnotherPersonsMachine, requesterId } from './anotherPersonsMachine.testkit';

afterEach(() => vi.restoreAllMocks());

const action = { pluginId: 'acme.review-lifetime', localId: 'start' };
const sessionId = 'c111111111111111111111111';
const directory = '/accepted/project';
const reviewer = { kind: 'person', principal: { kind: 'account', accountId: requesterId }, required: true };
const credentials = { token: 'fixture', encryption: null };

it.each(['connected', 'disconnected', 'retired', 'stopped'] as const)('uses the admitted requester for a contributed Review (%s)', async mode => {
  const caller = new AbortController();
  const readingProject = Promise.withResolvers<void>();
  const proceed = Promise.withResolvers<void>();
  let installationCurrent = true;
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
    mode: 'plain', mountInstalledExecutor: true, signedActionIds: ['action.invoke'], ask: async () => ({ request: {}, header: {} }),
    isInstallationCurrent: () => installationCurrent,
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
            try {
              const result = await context.services.actions.execute('review.start', ${JSON.stringify({
              sessionId, cwd: directory, scope: 'repository', instructions: 'Review the linked Session.', reviewers: [reviewer],
            })}, { signal: context.signal });
              return { started: true, reviewRound: result.reviewRound ?? null };
            } catch (error) {
              if (context.signal.aborted) throw context.signal.reason;
              return { started: false, code: error.code ?? null, message: error.message, failureCause: error.data?.failureCause ?? null };
            }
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
    const sealed = await machine.sealAction('action.invoke', { action, input: {} }, 'manage', { confirmed: true });
    const running = machine.deliver(sealed, caller.signal);
    try {
      await Promise.race([readingProject.promise, running.then(result => { throw new Error(JSON.stringify(result)); })]);
      const scope = { accountId: requesterId, machineId };
      const runtime = machine.operations;
      const snapshot = runtime?.store.list(scope).items.find(item => item.state === 'running' && item.actionId === buildQualifiedPluginContributionKey(action));
      expect(['accepted', 'running'], JSON.stringify({
        requests: machine.requests, operations: runtime?.store.list(scope).items,
      })).toContain(snapshot?.state);
      if (!runtime || !snapshot) throw new Error('Review Action was not admitted as an operation');
      expect(snapshot.actor).toEqual({ actorKind: 'person', accountId: requesterId });
      if (mode === 'retired') installationCurrent = false;
      if (mode === 'disconnected') caller.abort(Object.assign(new Error('Caller disconnected'), { code: 'SOCKET_RPC_ABORTED' }));
      if (mode === 'stopped') expect(runtime.runner.cancel(scope, snapshot.operationId)).toMatchObject({ kind: 'requested' });
      proceed.resolve();
      const terminal = await runtime.runner.waitForCompletion(scope, snapshot.operationId);
      const result = terminal && readActionOperationTerminalResultV1(terminal);
      const response = await running;
      if (mode === 'disconnected') expect(response).toMatchObject({ ok: false, errorCode: 'cancelled' });
      const evidence = JSON.stringify({ result, response, terminal, requests: machine.requests, projectProofs });
      if (mode === 'stopped') {
        expect(result, evidence).toMatchObject({ ok: false, errorCode: 'plugin_action_aborted' });
        expect(machine.requests).not.toContain('POST /v1/artifacts');
      } else if (mode === 'retired') {
        expect(result, evidence).toMatchObject({ ok: true, result: { started: false, code: 'project_association_unavailable',
          failureCause: { phase: 'session.accepted_workspace', errorClass: 'Error', errorCode: null, httpStatus: null } } });
        expect(machine.requests).not.toContain('POST /v1/artifacts');
      } else {
        expect(result, evidence).toMatchObject({ ok: true, result: {
          started: true, reviewRound: { reviewId: expect.any(String), roundOrdinal: 1 },
        } });
        expect(projectProofs).toEqual([sealed.authorization.token]);
        expect(machine.requests).toContain('POST /v1/artifacts');
      }
    } finally {
      proceed.resolve();
      await running;
    }
  });
}, 120_000);
