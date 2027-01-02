import axios from 'axios';
import fastify from 'fastify';
import tweetnacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';
import { createActionExecutor } from '@happier-dev/protocol';
import { InternalTaskActionIdSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { TaskResourceAddressV1Schema, TaskResourceSelectionV1Schema } from '@happier-dev/protocol/todos/taskResourceV1';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/automationRunCause';
import { buildAutomationPluginEventOccurrenceEvidenceV1, deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import type { BackgroundServiceContext, PluginCheckpointedEventSourceDefinitionV1 } from '@happier-dev/plugin-sdk/background-services';
import { PluginEventAutomationSetupResultV1Schema, type HostEvents } from '@happier-dev/plugin-sdk/events';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { PLUGIN_MANIFEST, TRIAGE_PLUGIN } from '../../../../../packages/plugins/triage/src/manifest';
import { createTaskEventSourceAdapter } from '../../../../../packages/plugins/triage/src/internalTasks/automationEvents';
import { TASK_EVENT_CHECKPOINTS } from '../../../../../packages/plugins/triage/src/internalTasks/eventCheckpoints';
import { createCliActionDeps } from './createCliActionDeps';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';
import { registerAccountHomeHttp } from './widgetApproval.testkit';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createDeferred } from '@/testkit/async/deferred';
import { createAccountScopedCryptoMaterialSnapshotV1, deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { encrypt, decryptResult, encodeBase64, decodeBase64 } from '@/api/encryption';
import { TaskResourceV1Schema, TaskResourceMutateRequestV1Schema, TaskAccessGrantSetRequestV1Schema } from '@happier-dev/protocol/actions/internalTaskActions';
import { TODO_LABEL_CATALOG_KEY_V1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { ApprovalRequestV2Schema, resolveApprovalExecutor, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { buildWorkflowActionContext, projectWorkflowPlanSave } from '@/daemon/workflows/workflowActionContext';
import { createHostApprovalOriginCurrentness } from './approvals/hostOriginCurrentness';
import { retainApiTokenDeploymentContentAccess } from '@/auth/apiTokenDeploymentCustody';
import { wrapApiTokenEncryptionAccessV1 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ExternalActionExecutionAuthorizationV1Schema, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { createCliTasksActionDeps } from './cliActionDeps/tasks';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { createAdmittedRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { prepareApiTokenDeploymentAccountProjection } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import type { StoredCredentials } from '@/persistence';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';

const scope = { serverId: 'task-home', accountId: 'task-account' };
const token = `header.${Buffer.from(JSON.stringify({ sub: scope.accountId })).toString('base64url')}.signature`;
const encode = (value: unknown) => Buffer.from(JSON.stringify({ t: 'plain', v: value })).toString('base64');
const decode = (value: string) => JSON.parse(Buffer.from(value, 'base64').toString()).v;
function unsupportedTaskResourceApi() {
  vi.spyOn(axios, 'request').mockImplementation(async configuration => ({ status: 404,
    data: { statusCode: 404, error: 'Not Found', message: `Route ${configuration.method}:${configuration.url} not found` } }));
}
afterEach(() => vi.restoreAllMocks());

it('runs share, collaborator read/edit/transition/link and next-request revoke through the public executor and real HTTP adapter', async () => {
  const app = fastify(), endpoint = 'http://shared-task.test';
  const features = registerAccountHomeHttp(app, { accountId: scope.accountId, serverId: scope.serverId });
  const peerToken = `header.${Buffer.from(JSON.stringify({ sub: 'peer' })).toString('base64url')}.signature`;
  let granted = false, resource = TaskResourceV1Schema.parse({ ownerAccountId: scope.accountId, taskId: 'shared', version: 1,
    content: { t: 'plain', v: { id: 'shared', title: 'Shared task', notes: 'Retain', done: false, createdAt: 1, updatedAt: 1 } },
    access: 'owner', encryptionMode: 'plain', encryptedDataKey: null });
  const path = `/v1/tasks/${scope.accountId}/shared`;
  const isPeer = (authorization: string | undefined) => authorization === `Bearer ${peerToken}`;
  app.get(path, async (request, reply) => isPeer(request.headers.authorization) && !granted
    ? reply.code(404).send({ error: 'task_not_found' }) : { ...resource, access: isPeer(request.headers.authorization) ? 'edit' : 'owner' });
  app.put(path, async (request, reply) => {
    if (isPeer(request.headers.authorization) && !granted) return reply.code(404).send({ error: 'task_not_found' });
    const mutation = TaskResourceMutateRequestV1Schema.parse(request.body);
    if (mutation.expectedVersion !== resource.version) return reply.code(409).send({ error: 'task_version_conflict' });
    resource = TaskResourceV1Schema.parse({ ...resource, content: mutation.content, version: resource.version + 1 });
    return { ...resource, access: isPeer(request.headers.authorization) ? 'edit' : 'owner' };
  });
  app.put(`${path}/grants`, async request => {
    const grant = TaskAccessGrantSetRequestV1Schema.parse(request.body);
    expect(grant).toEqual({ principal: { kind: 'account', accountId: 'peer' }, accessLevel: 'edit' });
    granted = true; return { changed: true };
  });
  app.delete(`${path}/grants`, async () => { granted = false; return { changed: true }; });
  app.get(`${path}/grants`, async () => ({ ownerAccountId: scope.accountId, taskId: 'shared', access: 'owner', grants: [] }));
  await app.ready();
  const restore = installAxiosFastifyAdapter({ app, origin: endpoint });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(features));
  const executor = (bearer: string) => createActionExecutor(createCliActionDeps({ token: bearer, credentials: { token: bearer, encryption: null },
    sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: scope.serverId, serverHttpBaseUrl: endpoint }));
  const owner = executor(token), peer = executor(peerToken), context = { surface: 'agent', authority: 'account_automation', bypassApprovals: true } as const;
  const address = { taskId: 'shared', ownerAccountId: scope.accountId }, viewerScope = { serverId: scope.serverId, accountId: 'peer' };
  try {
    expect(await owner.execute('tasks.internal.share', { scope, ...address, principal: { kind: 'account', accountId: 'peer' }, accessLevel: 'edit' }, context))
      .toMatchObject({ ok: true, result: { status: 'applied', todo: { ownerAccountId: scope.accountId } } });
    expect(await peer.execute('tasks.internal.read', address, context)).toMatchObject({ ok: true, result: { status: 'applied', scope: viewerScope, todo: { title: 'Shared task', access: 'edit' } } });
    expect(await peer.execute('tasks.internal.edit', { scope: viewerScope, ...address, fields: { title: 'Peer edit' } }, context)).toMatchObject({ ok: true, result: { status: 'applied' } });
    expect(await peer.execute('tasks.internal.transition', { scope: viewerScope, ...address, state: 'completed' }, context)).toMatchObject({ ok: true, result: { status: 'applied', todo: { done: true } } });
    expect(await peer.execute('tasks.internal.session.link', { scope: viewerScope, ...address, session: { ...viewerScope, sessionId: 'session' } }, context))
      .toMatchObject({ ok: true, result: { status: 'linked' } });
    expect(await owner.execute('tasks.internal.read', address, context)).toMatchObject({ ok: true, result: { status: 'applied', todo: { title: 'Peer edit', notes: 'Retain', done: true, linkedSessions: expect.any(Object) } } });
    expect(await owner.execute('tasks.internal.unshare', { scope, ...address, principal: { kind: 'account', accountId: 'peer' } }, context)).toMatchObject({ ok: true, result: { status: 'access', grants: [] } });
    expect(await peer.execute('tasks.internal.read', address, context)).toMatchObject({ ok: true, result: { status: 'refused', reason: 'task_not_found' } });
    expect(await peer.execute('tasks.internal.edit', { scope: viewerScope, ...address, fields: { title: 'Denied' } }, context)).toMatchObject({ ok: true, result: { status: 'refused', reason: 'task_not_found' } });
    expect(resource.content).toMatchObject({ t: 'plain', v: { title: 'Peer edit' } });
  } finally { restore(); await app.close(); }
});

it('verifies a Task PR handoff through SCM only for the bound Session and Run', async () => {
  const app = fastify(), endpoint = 'http://task-claim-result.test';
  const features = registerAccountHomeHttp(app, { accountId: scope.accountId, serverId: scope.serverId });
  const taskId = 'claimed-task', sessionId = 'claimant-session', runId = 'claimant-run';
  const path = `/v1/tasks/${scope.accountId}/${taskId}`;
  let resource = TaskResourceV1Schema.parse({ ownerAccountId: scope.accountId, taskId, version: 1,
    content: { t: 'plain', v: { id: taskId, title: 'Claimable task', done: false, state: 'unstarted', createdAt: 1, updatedAt: 1 } },
    access: 'owner', encryptionMode: 'plain', encryptedDataKey: null });
  app.get(path, async () => resource);
  app.get(`/v1/kv/${TODO_LABEL_CATALOG_KEY_V1}`, async (_request, reply) => reply.code(404).send({ error: 'not_found' }));
  app.put(path, async (request, reply) => {
    const mutation = TaskResourceMutateRequestV1Schema.parse(request.body);
    if (mutation.expectedVersion !== resource.version) return reply.code(409).send({ error: 'task_version_conflict' });
    resource = TaskResourceV1Schema.parse({ ...resource, content: mutation.content, version: resource.version + 1 });
    return resource;
  });
  await app.ready();
  const restore = installAxiosFastifyAdapter({ app, origin: endpoint });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(features));
  const url = 'https://github.com/org/repo/pull/7';
  const reads: unknown[] = [];
  const executor = createActionExecutor({ ...createCliActionDeps({ token, credentials: { token, encryption: null },
    sessionId, mode: 'plain', ctx: null, serverId: scope.serverId, serverHttpBaseUrl: endpoint }),
    async scmActionExecute({ actionId, input }) {
      reads.push({ actionId, input });
      return { success: true, pullRequest: { provider: { id: 'github', kind: 'github', displayName: 'GitHub',
        baseUrl: 'https://github.com' }, number: 7, title: 'Release notes',
        url, state: 'open', baseBranch: 'main', headBranch: 'release-notes' } };
    },
  });
  const input = { scope, taskId, expectedVersion: 2, state: 'ready_for_review',
    claim: { kind: 'result', report: 'Checked the release notes', branch: 'release-notes',
      finish: { kind: 'leave_in_review', prRef: { url } } } };
  const context = { surface: 'agent', authority: 'account_automation', bypassApprovals: true, defaultSessionId: sessionId,
    serverId: scope.serverId, runtimeAccountId: scope.accountId, approvalProfileId: null,
    actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } } as const;
  try {
    const read = await executor.execute('tasks.internal.read', { taskId }, context);
    expect(read, JSON.stringify(read)).toMatchObject({ ok: true, result: { status: 'applied', todo: { id: taskId } } });
    const take = { scope, taskId, expectedVersion: 1, state: 'started', claim: { kind: 'take' } };
    expect(await executor.execute('tasks.internal.transition', take, { ...context, actionCaller: { kind: 'host' } }))
      .toMatchObject({ ok: false, errorCode: 'task_claim_lost' });
    expect(await executor.execute('tasks.internal.transition', take, { ...context, runtimeRunId: runId }))
      .toMatchObject({ ok: true, result: { status: 'applied', todo: { state: 'started', version: 2, attemptBinding: { sessionId, runId } } } });
    expect(await executor.execute('tasks.internal.transition', input, { ...context, runtimeRunId: 'different-run' }))
      .toMatchObject({ ok: false, errorCode: 'task_claim_lost' });
    expect(resource.version).toBe(2);
    expect(reads).toHaveLength(0);
    const result = await executor.execute('tasks.internal.transition', input, { ...context, runtimeRunId: runId });
    expect(result, JSON.stringify(result))
      .toMatchObject({ ok: true, result: { status: 'applied', todo: { id: taskId, state: 'ready_for_review' } } });
    expect(reads).toMatchObject([{ actionId: 'scm.pullRequest.get', input: { sessionId, prReference: { url } } }]);
    expect(resource.content).toMatchObject({ t: 'plain', v: { state: 'ready_for_review', report: input.claim.report,
      branch: input.claim.branch, handoff: { kind: 'leave_in_review', taskId, prRef: { url }, attempt: { sessionId, runId } } } });
  } finally { restore(); await app.close(); }
});

it.each(['sequential', 'concurrent'])('recognizes a committed Task result in a fresh executor (%s delivery)', async delivery => {
  const app = fastify(), endpoint = 'http://cold-task-result.test';
  const features = registerAccountHomeHttp(app, { accountId: scope.accountId, serverId: scope.serverId });
  const taskId = 'cold-task', sessionId = 'claimant-session', runId = 'claimant-run';
  const path = `/v1/tasks/${scope.accountId}/${taskId}`;
  let resource = TaskResourceV1Schema.parse({ ownerAccountId: scope.accountId, taskId, version: 6,
    content: { t: 'plain', v: { id: taskId, title: 'Claimed task', done: false, state: 'started', createdAt: 1,
      updatedAt: 1, attemptBinding: { sessionId, runId }, runLink: { sessionId, runId },
      report: 'Previous check report', branch: 'previous-work' } },
    access: 'owner', encryptionMode: 'plain', encryptedDataKey: null });
  const racingWrites = createDeferred();
  let arrivals = 0;
  app.get(path, async () => resource);
  app.put(path, async (request, reply) => {
    const mutation = TaskResourceMutateRequestV1Schema.parse(request.body);
    if (delivery === 'concurrent' && mutation.expectedVersion === 6) {
      if (++arrivals === 2) racingWrites.resolve();
      await racingWrites.promise;
    }
    if (mutation.expectedVersion !== resource.version) return reply.code(409).send({ error: 'task_version_conflict' });
    resource = TaskResourceV1Schema.parse({ ...resource, content: mutation.content, version: resource.version + 1 });
    return resource;
  });
  await app.ready();
  const restore = installAxiosFastifyAdapter({ app, origin: endpoint });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(features));
  const createExecutor = () => createActionExecutor(createCliActionDeps({ token, credentials: { token, encryption: null },
    sessionId, mode: 'plain', ctx: null, serverId: scope.serverId, serverHttpBaseUrl: endpoint }));
  const input = { scope, taskId, expectedVersion: 6, state: 'ready_for_review', claim: { kind: 'result' } };
  const context = { surface: 'agent', authority: 'account_automation', bypassApprovals: true, defaultSessionId: sessionId,
    serverId: scope.serverId, runtimeAccountId: scope.accountId, approvalProfileId: null, runtimeRunId: runId,
    actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } } as const;
  const settled = { ok: true, result: { status: 'applied', todo: { id: taskId, state: 'ready_for_review', version: 7 } } };
  try {
    const runResult = () => createExecutor().execute('tasks.internal.transition', input, context);
    const initial = delivery === 'concurrent' ? await Promise.all([runResult(), runResult()]) : [await runResult()];
    for (const result of initial) {
      expect(result).toMatchObject(settled);
      expect(result).not.toHaveProperty('result.todo.settledClaim');
      // This result names no report or branch, so the earlier attempt's don't stay beside it.
      expect(result).not.toHaveProperty('result.todo.report');
      expect(result).not.toHaveProperty('result.todo.branch');
    }
    const saved = resource;
    expect(await runResult()).toMatchObject(settled);
    expect(await createExecutor().execute('tasks.internal.transition', input, { ...context, runtimeRunId: 'other-run' }))
      .toMatchObject({ ok: false, errorCode: 'task_claim_lost' });
    expect(await createExecutor().execute('tasks.internal.transition', { ...input, expectedVersion: 5 }, context))
      .toMatchObject({ ok: false, errorCode: 'task_version_conflict' });
    expect(await createExecutor().execute('tasks.internal.transition', { ...input, claim: { kind: 'result', report: 'Changed report' } }, context))
      .toMatchObject({ ok: false, errorCode: 'task_version_conflict' });
    expect(resource).toEqual(saved);
    expect(await createExecutor().execute('tasks.internal.edit', { scope, taskId, expectedVersion: 7, fields: { title: 'New title' } }, context))
      .toMatchObject({ ok: true, result: { status: 'applied', todo: { version: 8 } } });
    expect(await runResult()).toMatchObject({ ...settled, result: { ...settled.result,
      todo: { ...settled.result.todo, title: 'Claimed task' } } });
    expect(resource).toMatchObject({ version: 8, content: { t: 'plain', v: { title: 'New title' } } });
    expect(await createExecutor().execute('tasks.internal.transition', { ...input, expectedVersion: 7 }, context))
      .toMatchObject({ ok: false, errorCode: 'task_version_conflict' });
  } finally { restore(); await app.close(); }
});

it('takes and returns a Workflow Task as its admitted requester on another Account’s Machine', async () => {
  const app = fastify(), endpoint = 'http://requester-task.test';
  const installed = 'installed-account', taskId = 'requester-task', runId = 'workflow-run';
  const claimant = { sessionId: 'requester-session', runId };
  const features = registerAccountHomeHttp(app, { accountId: installed, serverId: scope.serverId });
  const path = `/v1/tasks/${scope.accountId}/${taskId}`;
  let resource = TaskResourceV1Schema.parse({ ownerAccountId: scope.accountId, taskId, version: 1,
    content: { t: 'plain', v: { id: taskId, title: 'Private Task', done: false, state: 'unstarted', createdAt: 1, updatedAt: 1 } },
    access: 'owner', encryptionMode: 'plain', encryptedDataKey: null });
  app.get(path, async (request, reply) => request.headers.authorization !== `Bearer ${token}`
    ? reply.code(404).send({ error: 'task_not_found' }) : resource);
  app.put(path, async (request, reply) => {
    if (request.headers.authorization !== `Bearer ${token}`) return reply.code(404).send({ error: 'task_not_found' });
    const mutation = TaskResourceMutateRequestV1Schema.parse(request.body);
    if (mutation.expectedVersion !== resource.version) return reply.code(409).send({ error: 'task_version_conflict' });
    resource = TaskResourceV1Schema.parse({ ...resource, content: mutation.content, version: resource.version + 1 });
    return resource;
  });
  await app.ready();
  const restore = installAxiosFastifyAdapter({ app, origin: endpoint });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(features));
  const machineId = 'shared-machine', installationId = 'installation', requestId = 'workflow-admission';
  const credentials = { token, encryption: null };
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'requester-admission', binding: {
    accountId: scope.accountId, custodianAccountId: installed, accountEncryptionMode: 'plain', serverIdentityId: scope.serverId,
    authentication: { kind: 'terminal', tokenEpoch: 1 }, actionId: 'workflow.run.start', requestId,
    machineId, installationId, admittedMachineRole: 'use', target: { kind: 'machine', machineId }, requestEnvelopeDigest: 'a'.repeat(43),
    sessionActionOrigin: { v: 1, sourceTurnId: 'turn', callerPermissionMode: 'default', requestId,
      caller: { kind: 'session', sessionId: claimant.sessionId, starterDepth: 0, turnDepth: 0 } },
    sessionActionSource: { machineId, installationId },
  } });
  const isCurrent = async () => true;
  const observation = acquireRequesterAccountEncryptionCurrentness({
    accountId: scope.accountId, token, serverBaseUrl: endpoint,
  });
  const admitted = createAdmittedRequesterAccountActionContext({
    input: { credentials, serverIdentityId: scope.serverId, serverHttpBaseUrl: endpoint, isCurrent },
    authorization: { ...authorization, requesterAccountProjection: {
      accountId: scope.accountId, serverId: scope.serverId, accountEncryptionMode: 'plain', isCurrent,
      readArtifact: async () => null, projectAccountRowCipher: { open: () => { throw new Error('Unexpected artifact read'); } },
    } },
    currentness: { mode: 'plain', version: 1, settingsVersion: 1, updatedAt: 1, signingKeyFingerprint: null,
      contentKeyFingerprint: null, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } },
    accountSettingsContext: null, observation, onRetire: () => observation.dispose(),
    savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({
      credentials, snapshot: null, serverHttpBaseUrl: endpoint, isCurrent,
    }),
  });
  const installedToken = `header.${Buffer.from(JSON.stringify({ sub: installed })).toString('base64url')}.signature`;
  const deps = createCliTasksActionDeps({ credentials: { token: installedToken, encryption: null }, serverId: scope.serverId }, {
    homeAccountId: installed, resolveServerRequestHeaders: () => ({ Authorization: `Bearer ${token}` }), todoHomeBaseUrl: endpoint,
    todoHomeServerId: scope.serverId, actionHomeId: scope.serverId, readWorkflowActionReplayPolicy: async () => null, readDeps: () => ({}),
  });
  const context = {
    ...buildWorkflowActionContext({ runId, authorization: {
      principal: { kind: 'session', sessionId: claimant.sessionId }, admittedPermissionCeiling: 'default',
    } }),
    serverId: scope.serverId, runtimeAccountId: installed,
    externalActionExecutionAuthorization: admitted.authorization,
  };
  const transition = (input: unknown, asRequester = true) => deps.internalTaskAction!({
    actionId: 'tasks.internal.transition', input, claimant,
    context: asRequester ? context : { ...context, externalActionExecutionAuthorization: authorization },
  });
  try {
    const taken = await transition({ taskId, ownerAccountId: scope.accountId, expectedVersion: 1, state: 'started',
      claim: { kind: 'take' }, start: {} });
    expect(taken, JSON.stringify(taken)).toMatchObject({ status: 'applied', scope, todo: { attemptBinding: claimant } });
    const returned = { taskId, ownerAccountId: scope.accountId, expectedVersion: 2, state: 'ready_for_review',
      claim: { kind: 'result', report: 'Requester work', branch: 'requester-branch' } };
    expect(await transition(returned)).toMatchObject({ status: 'applied', scope,
      todo: { state: 'ready_for_review', report: 'Requester work', branch: 'requester-branch' } });
    expect(resource).toMatchObject({ version: 3, content: { t: 'plain', v: { branch: 'requester-branch' } } });
    expect(await transition(returned, false)).toMatchObject({ status: 'refused', reason: 'task_scope_mismatch' });
  } finally { await observation.dispose(); restore(); await app.close(); }
});

it.each([
  { mode: 'plain', ask: false }, { mode: 'e2ee', ask: false },
  { mode: 'plain', ask: true }, { mode: 'e2ee', ask: true },
] as const)('saves a guest Workflow plan through the CLI Task port ($mode, Ask $ask)', async ({ mode, ask }) => {
  const app = fastify();
  const endpoint = `http://workflow-plan-${mode}-${ask}.test`;
  const installed = 'installed-account';
  const machineId = 'plan-machine', runId = 'plan-run', invocationRecordId = 'save-attempt';
  const requestId = 'start-plan-run', installationId = 'plan-installation';
  const machineKey = new Uint8Array(32).fill(29);
  const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
  const credentials: StoredCredentials = mode === 'e2ee'
    ? { token, encryption: { type: 'dataKey', publicKey, machineKey } } : { token, encryption: null };
  const contentKeyFingerprint = mode === 'e2ee'
    ? convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
      createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
        material: { type: 'dataKey', machineKey }, dataKeyPublicKey: publicKey }).contentPublicKeyFingerprint)
    : undefined;
  const features = registerAccountHomeHttp(app, { ...scope, encryptionMode: mode, contentKeyFingerprint });
  const rows = new Map<string, { key: string; version: number; value: string }>();
  const checkRequester = (authorization: string | undefined) => expect(authorization).toBe(`Bearer ${token}`);
  app.get('/v1/tasks', async request => {
    checkRequester(request.headers.authorization);
    return { tasks: [], selectionApplied: true };
  });
  app.get('/v1/kv/:key', async (request, reply) => {
    checkRequester(request.headers.authorization);
    const { key } = z.strictObject({ key: z.string() }).parse(request.params);
    return rows.get(key) ?? reply.code(404).send({ error: 'not_found' });
  });
  app.post('/v1/kv', async request => {
    checkRequester(request.headers.authorization);
    const { mutations } = z.strictObject({
      mutations: z.array(z.strictObject({ key: z.string(), version: z.number(), value: z.string() })),
    }).parse(request.body);
    const results = mutations.map(row => {
      expect(row.version).toBe(rows.get(row.key)?.version ?? -1);
      const saved = { ...row, version: row.version + 1 };
      rows.set(row.key, saved);
      return { key: saved.key, version: saved.version };
    });
    return { success: true, results };
  });
  await app.ready();
  const restore = installAxiosFastifyAdapter({ app, origin: endpoint });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(features));

  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'requester-admission', binding: {
    accountId: scope.accountId, custodianAccountId: installed, accountEncryptionMode: mode, serverIdentityId: scope.serverId,
    authentication: { kind: 'terminal', tokenEpoch: 1 }, actionId: 'workflow.run.start', requestId,
    machineId, installationId, admittedMachineRole: 'use', target: { kind: 'machine', machineId }, requestEnvelopeDigest: 'a'.repeat(43),
  } });
  const isCurrent = async () => true;
  const sockets = await createRequesterCurrentnessSocketHarness();
  const observation = acquireRequesterAccountEncryptionCurrentness({
    accountId: scope.accountId, token, serverBaseUrl: endpoint,
  });
  const admitted = createAdmittedRequesterAccountActionContext({
    input: { credentials, serverIdentityId: scope.serverId, serverHttpBaseUrl: endpoint, isCurrent },
    authorization: { ...authorization, requesterAccountProjection: {
      accountId: scope.accountId, serverId: scope.serverId, accountEncryptionMode: mode, isCurrent,
      readArtifact: async () => null, projectAccountRowCipher: { open: () => { throw new Error('Unexpected artifact read'); } },
    } },
    currentness: createAccountEncryptionCurrentnessFixture({ mode, contentKeyFingerprint: contentKeyFingerprint ?? null }),
    accountSettingsContext: null, observation, onRetire: () => observation.dispose(),
    savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({
      credentials, snapshot: null, serverHttpBaseUrl: endpoint, isCurrent,
    }),
  });
  const installedToken = `header.${Buffer.from(JSON.stringify({ sub: installed })).toString('base64url')}.signature`;
  const installedCredentials = { token: installedToken, encryption: null };
  const workspace = { machineId, workspaceRefId: 'project-b', directory: '/project-b', checkoutRootPath: '/project-b' };
  const actionId = 'tasks.internal.create' as const;
  const workflowPlanSave = projectWorkflowPlanSave({ actionId, runId, invocationRecordId, project: workspace,
    requesterAccountId: scope.accountId });
  const context = {
    ...buildWorkflowActionContext({ runId, invocationRecordId, workspace,
      origin: { kind: 'direct', originSessionId: 'origin-session',
        authenticatedStarterV1: { requestRef: requestId, requester: scope } },
      authorization: {
        principal: { kind: 'host' }, admittedPermissionCeiling: 'default',
        externalActionExecutionAuthorization: authorization,
      } }),
    serverId: scope.serverId, runtimeAccountId: scope.accountId, approvalProfileId: null, workflowPlanSave,
  };
  const taskPorts = createCliTasksActionDeps({ credentials: installedCredentials, serverId: scope.serverId }, {
    homeAccountId: installed, resolveServerRequestHeaders: context => ({
      Authorization: `Bearer ${context?.externalActionExecutionAuthorization ? token : installedToken}`,
    }), todoHomeBaseUrl: endpoint, todoHomeServerId: scope.serverId, actionHomeId: scope.serverId, readDeps: () => ({}),
    readWorkflowActionReplayPolicy: async replay => replay.actionCaller?.kind === 'workflowRun'
      && replay.actionCaller.runId === runId ? { workflowPlanSave } : null,
  });
  const input = { plan: { kind: 'workflow', title: 'Release checklist', tasks: [{ id: 'check', title: 'Check the logs' }] } };
  const saved = { status: 'plan_applied', scope, jobTaskId: expect.any(String),
    tasks: [{ planTaskId: 'check', taskId: expect.any(String) }] };
  try {
    if (ask) {
      const keys = installationKeyPairFixture();
      let approval: ApprovalRequestV2 | undefined;
      const daemon = createActionExecutor({
        ...createCliActionDeps({ token: installedToken, credentials: installedCredentials, sessionId: 'cli-global', mode: 'plain',
          ctx: null, serverId: scope.serverId, serverHttpBaseUrl: endpoint }),
        ...taskPorts,
        approvalRequestApprovedReplay: undefined,
        // The Home-to-daemon admission boundary provides the private requester ports again.
        prepareApprovalExecutionAuthorization: async ({ authorization: replay }) =>
          replay.token === authorization.token
            && replay.binding.accountId === scope.accountId && replay.binding.custodianAccountId === installed
            ? { authorization: admitted.authorization } : null,
        approvalsCreate: async ({ request }) => {
          approval = ApprovalRequestV2Schema.parse(request);
          return { artifactId: 'plan-approval' };
        },
        approvalsGet: async () => approval ?? null,
        approvalsUpdate: async ({ request, expectedStatus }) => {
          const result = decideApprovalRequestTransition(approval!, request, { expectedStatus });
          if (result.ok) approval = ApprovalRequestV2Schema.parse(request);
          return result;
        },
        isApprovalExecutionOriginCurrent: async ({ origin }) => origin.machineId === machineId
          && origin.accountId === scope.accountId && origin.caller.kind === 'workflowRun' && origin.caller.runId === runId,
      });
      const proposed = await daemon.execute(actionId, input, { ...context,
        externalActionExecutionAuthorization: admitted.authorization,
        signExternalActionApprovalInput: args => signExternalActionApprovalInputV1({
          authorizationToken: args.authorization.token, actionId: args.actionId, input: args.input, target: args.target,
          privateKey: keys.secretKey,
        }),
        actionRequestId: 'save-attempt', actionsSettings: normalizeActionsSettingsV1({ v: 1,
          actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } },
        }),
      });
      expect(proposed, JSON.stringify(proposed)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
      expect(rows.size).toBe(0);
      expect(resolveApprovalExecutor(approval!)).toEqual({ kind: 'daemon', machineId });
      const decided = await daemon.execute('approval.request.decide', { artifactId: 'plan-approval', decision: 'approve' }, {
        surface: 'ui', authority: 'present_user', serverId: scope.serverId, runtimeAccountId: scope.accountId,
        defaultSessionId: 'origin-session', actionCaller: { kind: 'host' },
      });
      expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { execution: { ok: true, result: saved } } });
    } else {
      const execute = (externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1) =>
        taskPorts.internalTaskAction!({ actionId, input, context: { ...context, externalActionExecutionAuthorization } });
      const written = await execute(admitted.authorization);
      expect(written, JSON.stringify(written)).toMatchObject(saved);
      expect(await execute(authorization)).toMatchObject({ status: 'refused', reason: 'task_scope_mismatch' });
    }
    const tasks = [...rows.values()].filter(row => row.key !== 'todo.index').map(row => mode === 'plain' ? decode(row.value) : (() => {
      const decrypted = decryptResult(machineKey, 'dataKey', decodeBase64(row.value));
      expect(decrypted.status).toBe('authenticated');
      if (decrypted.status !== 'authenticated') throw new Error('Expected requester-encrypted Task');
      return decrypted.value;
    })());
    expect(tasks).toHaveLength(2);
    expect(tasks).toContainEqual(expect.objectContaining({
      title: 'Check the logs', owner: scope.accountId, createdBy: scope.accountId, startWorkspaceRefId: workspace.workspaceRefId,
    }));
  } finally { await observation.dispose(); await sockets.close(); restore(); await app.close(); }
});

it('replays a Workflow Task result for the accepted origin Session and exact Run', async () => {
  const app = fastify(), endpoint = 'http://workflow-task-result.test';
  const features = registerAccountHomeHttp(app, { accountId: scope.accountId, serverId: scope.serverId });
  const taskId = 'workflow-task', sessionId = 'bound-session', runId = 'bound-workflow-run';
  const path = `/v1/tasks/${scope.accountId}/${taskId}`;
  let resource = TaskResourceV1Schema.parse({ ownerAccountId: scope.accountId, taskId, version: 1,
    content: { t: 'plain', v: { id: taskId, title: 'Claimed Workflow Task', done: false, state: 'started', createdAt: 1,
      updatedAt: 1, attemptBinding: { sessionId, runId } } },
    access: 'owner', encryptionMode: 'plain', encryptedDataKey: null });
  app.get(path, async () => resource);
  app.put(path, async (request, reply) => {
    const mutation = TaskResourceMutateRequestV1Schema.parse(request.body);
    if (mutation.expectedVersion !== resource.version) return reply.code(409).send({ error: 'task_version_conflict' });
    resource = TaskResourceV1Schema.parse({ ...resource, content: mutation.content, version: resource.version + 1 });
    return resource;
  });
  await app.ready();
  const restore = installAxiosFastifyAdapter({ app, origin: endpoint });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(features));
  const credentials = { token, encryption: null };
  const approvals = new Map<string, ApprovalRequestV2>();
  const executor = createActionExecutor({ ...createCliActionDeps({ token, credentials,
    sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: scope.serverId, serverHttpBaseUrl: endpoint }),
    approvalsCreate: async ({ request }) => {
      const artifactId = `finish-approval-${approvals.size}`;
      approvals.set(artifactId, ApprovalRequestV2Schema.parse(JSON.parse(JSON.stringify(request))));
      return { artifactId };
    },
    approvalsGet: async ({ artifactId }) => approvals.get(artifactId) ?? null,
    approvalsUpdate: async ({ artifactId, request, expectedStatus }) => {
      const previous = approvals.get(artifactId);
      if (!previous) throw new Error('Missing approval request');
      const result = decideApprovalRequestTransition(previous, request, { expectedStatus });
      if (result.ok) approvals.set(artifactId, ApprovalRequestV2Schema.parse(JSON.parse(JSON.stringify(request))));
      return result;
    },
    isApprovalExecutionOriginCurrent: createHostApprovalOriginCurrentness({ credentials, serverId: scope.serverId,
      serverApiUrl: endpoint, resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated', features }),
    }),
  });
  const input = { scope, taskId, expectedVersion: 1, state: 'ready_for_review', claim: { kind: 'result', report: 'Ready to inspect' } };
  const approvalSettings = normalizeActionsSettingsV1({ v: 1, actions: {
    'tasks.internal.transition': { approvalRequiredSurfaces: ['agent'] },
  } });
  const approveFinishFrom = async (originSessionId: string, workflowRunId = runId) => {
    const proposal = await executor.execute('tasks.internal.transition', input, {
      ...buildWorkflowActionContext({ runId: workflowRunId, authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
        origin: { kind: 'direct', originSessionId, authenticatedStarterV1: {
          requestRef: 'finish-request', requester: { serverId: scope.serverId, accountId: scope.accountId },
        } } }),
      serverId: scope.serverId, runtimeAccountId: scope.accountId, approvalProfileId: null,
      defaultSessionId: originSessionId, actionsSettings: approvalSettings,
      actionRequestId: `${workflowRunId}/${originSessionId}/0`,
    });
    expect(proposal, JSON.stringify(proposal)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    const artifactId = [...approvals.keys()].at(-1)!;
    return executor.execute('approval.request.decide', { artifactId, decision: 'approve' }, {
      surface: 'ui', authority: 'present_user', serverId: scope.serverId, runtimeAccountId: scope.accountId,
      defaultSessionId: sessionId, actionCaller: { kind: 'host' },
    });
  };
  try {
    expect(await approveFinishFrom('other-session')).toMatchObject({ ok: true, result: { execution: { ok: false, errorCode: 'task_claim_lost' } } });
    expect(await approveFinishFrom(sessionId, 'other-run')).toMatchObject({ ok: true, result: { execution: { ok: false, errorCode: 'task_claim_lost' } } });
    expect(resource.version).toBe(1);
    expect(await approveFinishFrom(sessionId)).toMatchObject({ ok: true, result: { execution: { ok: true,
      result: { status: 'applied', todo: { id: taskId, state: 'ready_for_review', report: 'Ready to inspect' } } } } });
    expect(resource.version).toBe(2);
  } finally { restore(); await app.close(); }
});

it('labels a new Backlog Task from its Created rule and keeps work for its Ready rule', async () => {
  const app = fastify(), endpoint = 'http://task-rule.test';
  const features = registerAccountHomeHttp(app, { accountId: scope.accountId, serverId: scope.serverId });
  const rows = new Map<string, { value: string; version: number }>();
  const row = (key: string) => rows.get(key);
  const items = (keys: string[]) => keys.flatMap(key => {
    const value = row(key);
    return value ? [{ key, ...value }] : [];
  });
  const resource = (taskId: string) => {
    const value = row(`todo.${taskId}`);
    return value && TaskResourceV1Schema.parse({ ownerAccountId: scope.accountId, taskId, version: value.version,
      content: { t: 'plain', v: decode(value.value) }, access: 'owner', encryptionMode: 'plain', encryptedDataKey: null });
  };
  app.get<{ Querystring: { keys?: string | string[] } }>('/v1/kv', async ({ query }) => ({
    items: items(query.keys === undefined ? [...rows.keys()] : [query.keys].flat()),
  }));
  app.get<{ Params: { key: string } }>('/v1/kv/:key', async ({ params }, reply) =>
    items([params.key])[0] ?? reply.code(404).send({ error: 'not_found' }));
  app.post('/v1/kv', async request => {
    const { mutations } = z.strictObject({ mutations: z.array(z.strictObject({ key: z.string(), value: z.string(), version: z.number() })) }).parse(request.body);
    return { success: true, results: mutations.map(({ key, value, version }) => {
      expect(row(key)?.version ?? -1).toBe(version);
      rows.set(key, { value, version: version + 1 });
      return { key, version: version + 1 };
    }) };
  });
  app.get<{ Querystring: { selection?: string } }>('/v1/tasks', async ({ query }) => {
    const selection = query.selection === undefined ? undefined : TaskResourceSelectionV1Schema.parse(JSON.parse(query.selection));
    const ids = selection?.tasks.filter(task => task.ownerAccountId === scope.accountId).map(task => task.taskId)
      ?? [...rows.keys()].filter(key => key.startsWith('todo.') && key !== 'todo.index' && key !== TODO_LABEL_CATALOG_KEY_V1)
        .map(key => key.slice('todo.'.length));
    return { tasks: ids.flatMap(id => resource(id) ?? []), ...(selection === undefined ? {} : { selectionApplied: true }) };
  });
  const path = `/v1/tasks/${scope.accountId}/:taskId`;
  app.get<{ Params: { taskId: string } }>(path, async ({ params }, reply) =>
    resource(params.taskId) ?? reply.code(404).send({ error: 'task_not_found' }));
  app.put<{ Params: { taskId: string } }>(path, async ({ params, body }, reply) => {
    const mutation = TaskResourceMutateRequestV1Schema.parse(body);
    const current = resource(params.taskId);
    if (!current || mutation.expectedVersion !== current.version) return reply.code(409).send({ error: 'task_version_conflict' });
    if (mutation.content.t !== 'plain') throw new Error('Expected a plain Task');
    rows.set(`todo.${params.taskId}`, { value: encode(mutation.content.v), version: current.version + 1 });
    return resource(params.taskId);
  });
  await app.ready();
  const restore = installAxiosFastifyAdapter({ app, origin: endpoint });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(features));
  const personSession = 'person-agent';
  const executor = createActionExecutor(createCliActionDeps({ token, credentials: { token, encryption: null },
    sessionId: personSession, mode: 'plain', ctx: null, serverId: scope.serverId, serverHttpBaseUrl: endpoint }));
  const agent = { surface: 'agent', authority: 'account_automation', bypassApprovals: true, defaultSessionId: personSession,
    serverId: scope.serverId, runtimeAccountId: scope.accountId, approvalProfileId: null,
    actionCaller: { kind: 'session', sessionId: personSession, starterDepth: 0, turnDepth: 0 } } as const;
  const actions = { async execute(id: string, input: unknown) {
    const result = await executor.execute(InternalTaskActionIdSchema.parse(id), input, agent);
    if (!result.ok) throw new Error(JSON.stringify(result));
    return result.result;
  } } as unknown as PluginServices['actions'];
  const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: TRIAGE_PLUGIN, services: { actions } });
  vi.useFakeTimers({ toFake: ['Date'] });
  const { collection } = createInMemoryAccountCollection({ definition: TASK_EVENT_CHECKPOINTS, pluginId: PLUGIN_MANIFEST.id });
  const materialization = { pluginId: PLUGIN_MANIFEST.id, machineId: 'machine', materializationId: 'triage' };
  const services = { actions, storage: { account: { collection: () => collection } } } as unknown as PluginServices;
  const watcher = {
    surface: 'background',
    plugin: { id: PLUGIN_MANIFEST.id, version: PLUGIN_MANIFEST.version },
    contribution: { id: 'task-event-watcher', qualifiedId: `${PLUGIN_MANIFEST.id}/backgroundServices/task-event-watcher` },
    invokedAtMs: Date.now(),
    services,
    signal: new AbortController().signal,
    materialization,
  } satisfies BackgroundServiceContext;
  const listeners = new Set<(event: { payload: unknown }) => Promise<void>>();
  const host = { subscribe(target: { eventId: string }, callback: (event: { payload: unknown }) => Promise<void>) {
    if (target.eventId === '@happier/account/entities-invalidated') listeners.add(callback);
    return { dispose() { listeners.delete(callback); } };
  } } as HostEvents;
  const notify = (taskId: string) => Promise.all([...listeners].map(listener =>
    listener({ payload: { entityIds: [], accountKvChanges: [{ keys: [`todo.${taskId}`] }] } })));
  const subscriptions: { dispose(): void }[] = [];
  const setup = async (localId: string): Promise<PluginCheckpointedEventSourceDefinitionV1> => {
    const source = PluginEventAutomationSetupResultV1Schema.parse(await kit.invokeAction(`${localId}/setup`, { v: 1, serverId: scope.serverId }));
    return { automationId: localId, triggerId: `${localId}-trigger`, triggerRevision: 1, sourceSelectorId: '318b21c0-cf9b-4bb3-9bc5-b675ef3b226e',
      eventRef: { pluginId: PLUGIN_MANIFEST.id, localId }, sourceInstanceId: source.sourceInstanceId,
      sourceContractVersion: source.sourceContractVersion, sourceConfig: source.sourceConfig,
      observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: materialization },
      filter: null, maximumObservationAgeMs: null };
  };
  const rule = (definition: PluginCheckpointedEventSourceDefinitionV1) => {
    const adapter = createTaskEventSourceAdapter(host, () => Date.now() + 1);
    subscriptions.push(adapter.subscribeWake!(async () => {}));
    const source = adapter.decode(definition);
    if (!source) throw new Error('Task source setup did not decode');
    const attempt = { context: watcher, definition, definitions: [definition], source, isCurrent: async () => true };
    return async () => {
      const reading = await adapter.observe(attempt);
      if (reading.checkpoint !== undefined) await adapter.save({ ...attempt, checkpoint: reading.checkpoint });
      return reading.observations.map(observed => {
        const { eventRef, occurredAt, occurrenceId, payload } = observed;
        const { automationId, triggerId, triggerRevision, sourceSelectorId } = definition;
        const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision, occurredAt,
          evidence: { eventRef, sourceSelectorId }, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId,
            evidence: buildAutomationPluginEventOccurrenceEvidenceV1({ eventRef, sourceSelectorId, occurredAt, occurrenceId, payload }) }) });
        // The workflow executor receives the accepted Run's cause from Home; exercise its real Action context and Task port.
        const context = { ...buildWorkflowActionContext({ runId: `run-${automationId}`, automationId, automationCause: cause,
          authorization: { principal: { kind: 'session', sessionId: `worker-${automationId}` }, admittedPermissionCeiling: 'default' } }),
          defaultSessionId: `worker-${automationId}`, serverId: scope.serverId, runtimeAccountId: scope.accountId, bypassApprovals: true };
        return { context, task: TaskResourceAddressV1Schema.parse(z.object({ task: z.unknown() }).parse(payload).task) };
      });
    };
  };
  try {
    const created = await setup('task-created'), ready = await setup('task-ready');
    const observeCreated = rule(created), observeReady = rule(ready);
    expect(await observeReady()).toEqual([]);
    vi.setSystemTime(Date.now() + 1_000);
    const saved = await executor.execute('tasks.internal.create', { fields: { title: 'Saved for later', state: 'backlog' } }, agent);
    expect(saved).toMatchObject({ ok: true, result: { status: 'applied', todo: { state: 'backlog' } } });
    const [opening, ...duplicate] = await observeCreated();
    expect(duplicate).toEqual([]);
    if (!opening) throw new Error('Expected a Task Created observation');
    const { task } = opening;
    expect(await executor.execute('tasks.internal.edit', { ...task, fields: { labels: ['reviewed'] } }, opening.context))
      .toMatchObject({ ok: true, result: { status: 'applied', todo: { state: 'backlog', labels: ['reviewed'] } } });
    await notify(task.taskId);
    expect(await observeCreated()).toEqual([]);
    expect(await observeReady()).toEqual([]);

    const start = () => executor.execute('tasks.internal.read', { ...task, start: {} }, opening.context);
    const take = async (context: typeof opening.context) => {
      const current = await executor.execute('tasks.internal.read', task, context);
      const { result: { todo: { version: expectedVersion } } } = z.object({
        result: z.object({ todo: z.object({ version: z.number() }) }),
      }).parse(current);
      return executor.execute('tasks.internal.transition', { ...task, expectedVersion, state: 'started', claim: { kind: 'take' } }, context);
    };
    const refused = { ok: false, errorCode: 'task_in_backlog' };
    const planStart = await start();
    const directTake = await take(opening.context);
    expect([planStart, directTake]).toMatchObject([refused, refused]);
    const unchanged = resource(task.taskId)?.content;
    expect(unchanged).toMatchObject({ t: 'plain', v: { state: 'backlog' } });
    expect(unchanged).not.toHaveProperty('v.attemptBinding');

    vi.setSystemTime(Date.now() + 1_000);
    expect(await executor.execute('tasks.internal.transition', { ...task, state: 'unstarted' }, agent))
      .toMatchObject({ ok: true, result: { status: 'applied' } });
    await notify(task.taskId);
    const [work, ...extra] = await observeReady();
    expect(extra).toEqual([]);
    expect(work?.task).toEqual(task);
    if (!work) throw new Error('Expected a Task Ready observation');
    expect(await take(work.context)).toMatchObject({ ok: true, result: { status: 'applied', todo: { state: 'started' } } });
    await notify(task.taskId);
    expect(await observeReady()).toEqual([]);

    const named = await executor.execute('tasks.internal.create', { fields: { title: 'Named by the person', state: 'backlog' } }, agent);
    const namedResult = z.object({ result: z.object({ todo: z.object({ id: z.string(), version: z.number() }) }) }).parse(named);
    expect(await executor.execute('tasks.internal.transition',
      { taskId: namedResult.result.todo.id, expectedVersion: namedResult.result.todo.version, state: 'started', claim: { kind: 'take' } }, agent))
      .toMatchObject({ ok: true, result: { status: 'applied', todo: { state: 'started' } } });
  } finally {
    subscriptions.forEach(subscription => subscription.dispose());
    vi.useRealTimers();
    await kit.dispose();
    restore();
    await app.close();
  }
});

it.each(['cli', 'agent'] as const)('persists personal reorder through the public %s executor without a Machine', async surface => {
  const app = fastify();
  const endpoint = 'http://task-reorder.test';
  const features = registerAccountHomeHttp(app, { accountId: scope.accountId, serverId: scope.serverId });
  const rows = new Map<string, { value: string; version: number }>([
    ['todo.index', { value: encode({ undoneOrder: ['first', 'second'], completedOrder: [] }), version: 1 }],
    ...['first', 'second'].map(id => [`todo.${id}`, { value: encode({ id, title: id, done: false, createdAt: 1, updatedAt: 1 }), version: 1 }] as const),
  ]);
  app.get('/v1/kv', async () => ({ items: [...rows].map(([key, row]) => ({ key, ...row })) }));
  app.get('/v1/kv/:key', async (request, reply) => {
    const { key } = z.strictObject({ key: z.string() }).parse(request.params);
    return rows.has(key) ? { key, ...rows.get(key)! } : reply.code(404).send({ error: 'not_found' });
  });
  app.post('/v1/kv', async (request, reply) => {
    const { mutations } = z.strictObject({ mutations: z.array(z.strictObject({ key: z.string(), value: z.string(), version: z.number() })) }).parse(request.body);
    const errors = mutations.filter(row => row.version !== (rows.get(row.key)?.version ?? -1)).map(row => ({
      key: row.key, error: 'version-mismatch', value: rows.get(row.key)?.value ?? null, version: rows.get(row.key)?.version ?? -1,
    }));
    if (errors.length) return reply.code(409).send({ success: false, errors });
    const results = mutations.map(row => { const version = row.version + 1; rows.set(row.key, { value: row.value, version }); return { key: row.key, version }; });
    return { success: true, results };
  });
  await app.ready();
  const restore = installAxiosFastifyAdapter({ app, origin: endpoint });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(features));
  const create = () => createCliActionExecutorFromCredentials({ credentials: { token, encryption: null, credentialProvenance: 'stored_session' },
    serverId: scope.serverId, serverIdentityId: scope.serverId, serverApiUrl: endpoint });
  // Approval policy is tested separately with real Artifacts; this host-private
  // waived context isolates the Account placement and raw KV/CAS contract.
  const context = { surface, authority: 'account_automation', bypassApprovals: true, runtimeAccountId: scope.accountId,
    serverId: scope.serverId, serverIdentityId: scope.serverId } as const;
  try {
    expect(await create().execute('tasks.internal.reorder', { scope, sourceId: 'second', position: { anchorId: 'first', placement: 'before' } }, context))
      .toMatchObject({ ok: true, result: { status: 'applied' } });
    expect(decode(rows.get('todo.index')!.value)).toMatchObject({ undoneOrder: ['second', 'first'] });
    expect(await create().execute('tasks.internal.list', {}, context))
      .toMatchObject({ ok: true, result: { status: 'ok', undoneOrder: ['second', 'first'] } });
  } finally { restore(); await app.close(); }
});

it('creates a Task in the admitted PAT Account without using the daemon Account', async () => {
  const accountId = 'tasks-requester';
  const serverIdentityId = 'srv_tasks-home';
  const endpoint = 'https://task-home.test';
  const machineKey = new Uint8Array(32).fill(29);
  const contentPublicKey = encodeBase64(tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey);
  const wrappingSecret = new Uint8Array(32).fill(7);
  const tokenId = '33333333-3333-4333-8333-333333333333';
  const contentKeyFingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
    createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
      material: { type: 'dataKey', machineKey }, dataKeyPublicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey
    }).contentPublicKeyFingerprint,
  );
  const target = { kind: 'machine', machineId: 'target-machine' } as const;
  const authorization: ExternalActionExecutionAuthorizationV1 = {
    v: 1, token: 'task-root-proof',
    binding: {
      accountId, principalId: accountId, credentialId: tokenId,
      grant: API_TOKEN_FULL_GRANT_V1, accountEncryptionMode: 'e2ee', serverIdentityId,
      machineId: target.machineId, custodianAccountId: scope.accountId, installationId: 'task-installation',
      actionId: 'action.invoke', contributedActionId: 'happier.triage/actions/tasks/create-v1',
      requestId: 'task-request', requestEnvelopeDigest: 'd'.repeat(43), target,
    },
    requesterHttpProjection: {
      accountId, serverId: scope.serverId, serverIdentityId, serverHttpBaseUrl: endpoint, accountEncryptionMode: 'e2ee',
      isCurrent: async () => true,
      createRequestHeaders: async () => ({ 'x-test-action-proof': 'task-root-proof' }),
    },
  };
  const encryptionAccess = wrapApiTokenEncryptionAccessV1({ context: { serverIdentityId, accountId, tokenId, contentPublicKey },
    wrappingSecret, contentPrivateKey: machineKey, randomBytes: length => new Uint8Array(length).fill(1) });
  vi.spyOn(axios, 'request').mockImplementation(async request => {
    expect(new URL(request.url!).pathname).toBe('/v1/auth/api-tokens/encryption-access');
    return { status: 200, data: { v: 1, accountId, tokenId, encryptionAccess } };
  });
  const retire = retainApiTokenDeploymentContentAccess(authorization, { contentPublicKey,
    wrappingSecret: encodeBase64(wrappingSecret, 'base64url') });
  const projection = await prepareApiTokenDeploymentAccountProjection(authorization);
  const mutations: Array<{ key: string; version: number; value: string }> = [];
  const observed: string[] = [];
  const checkRequest = (url: string, headers: unknown) => {
    const { origin, pathname } = new URL(url);
    expect(origin).toBe(endpoint);
    expect(headers).toMatchObject({ 'x-test-action-proof': 'task-root-proof' });
    expect(headers).not.toHaveProperty('Authorization');
    observed.push(pathname);
    return pathname;
  };
  vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    const path = checkRequest(url, config?.headers);
    if (path === '/v1/account/encryption/currentness') {
      return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee', contentKeyFingerprint }) };
    }
    expect(path).toBe('/v1/kv/todo.index');
    return { status: 404 };
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
    expect(checkRequest(url, config?.headers)).toBe('/v1/kv');
    mutations.push(...(body as { mutations: typeof mutations }).mutations);
    return { status: 200, data: { success: true, results: mutations.map(({ key }) => ({ key, version: 0 })) } };
  });
  try {
    expect(projection).not.toBeNull();
    const host = createCliActionDeps({ token, credentials: { token, encryption: null },
      sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: scope.serverId, serverIdentityId, serverHttpBaseUrl: endpoint });
    const result = await host.internalTaskAction!({ actionId: 'tasks.internal.create', input: { fields: { title: 'PAT Task' } },
      context: { surface: 'plugin', authority: 'account_automation', runtimeAccountId: accountId,
        externalActionExecutionAuthorization: authorization, externalActionTarget: target } });
    expect(result, JSON.stringify(result)).toMatchObject({ status: 'applied', scope: { serverId: serverIdentityId, accountId }, todo: { title: 'PAT Task' } });
    expect(observed).toContain('/v1/kv/todo.index');
    expect(mutations).toHaveLength(2);
    const task = mutations.find(mutation => mutation.key !== 'todo.index');
    expect(task?.key).toMatch(/^todo\./);
    expect(decryptResult(machineKey, 'dataKey', decodeBase64(task!.value))).toMatchObject({
      status: 'authenticated', value: { title: 'PAT Task' },
    });
  } finally { projection?.dispose(); retire(); }
});

it.each(['agent', 'cli'] as const)('creates Tasks through %s, rebasing atomic index changes and confirming a create whose reply was lost', async surface => {
  unsupportedTaskResourceApi();
  const rows = new Map<string, { value: string; version: number }>([
    ['todo.index', { value: encode({ undoneOrder: ['old'], completedOrder: [] }), version: 1 }],
    ['todo.old', { value: encode({ id: 'old', title: 'Predecessor task', done: false, createdAt: 1, updatedAt: 1 }), version: 1 }],
  ]);
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/currentness')) return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    if (parsed.pathname === '/v1/kv') return { status: 200, data: { items: [...rows].map(([key, row]) => ({ key, ...row })) } };
    const key = decodeURIComponent(parsed.pathname.slice('/v1/kv/'.length));
    return rows.has(key) ? { status: 200, data: { key, ...rows.get(key)! } } : { status: 404 };
  });
  let loseCreateResponse = false;
  let loseCreateRequest = false;
  let concurrentIndexChange = true;
  const post = vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => {
    const { mutations } = body as { mutations: { key: string; value: string; version: number }[] };
    if (loseCreateRequest) throw new Error('connection lost before acceptance');
    if (concurrentIndexChange && mutations.some(mutation => mutation.key === 'todo.index')) {
      concurrentIndexChange = false;
      rows.set('todo.index', { value: encode({ undoneOrder: ['concurrent', 'old'], completedOrder: [] }), version: 2 });
      rows.set('todo.concurrent', { value: encode({ id: 'concurrent', title: 'Concurrent task', done: false, createdAt: 2, updatedAt: 2 }), version: 1 });
    }
    const errors = mutations.filter(mutation => mutation.version !== (rows.get(mutation.key)?.version ?? -1))
      .map(mutation => ({ key: mutation.key, error: 'version-mismatch', value: rows.get(mutation.key)?.value ?? null, version: rows.get(mutation.key)?.version ?? -1 }));
    if (errors.length) return { status: 409, data: { success: false, errors } };
    const results = mutations.map(mutation => {
      const version = mutation.version + 1;
      rows.set(mutation.key, { value: mutation.value, version });
      return { key: mutation.key, version };
    });
    if (loseCreateResponse) throw new Error('response lost after acceptance');
    return { status: 200, data: { success: true, results } };
  });
  const executor = createActionExecutor(createCliActionDeps({ token, credentials: { token, encryption: null },
    sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: scope.serverId, serverHttpBaseUrl: 'https://task-home.test' }));
  const context = { surface, authority: 'account_automation', bypassApprovals: true } as const;
  expect(await executor.execute('tasks.internal.list', {}, context)).toMatchObject({ ok: true, result: { status: 'ok', scope,
    todos: [{ id: 'old', state: 'unstarted' }], undoneOrder: ['old'] } });
  expect(await executor.execute('tasks.internal.create', { fields: { title: 'New task', notes: 'Notes' } }, context))
    .toMatchObject({ ok: true, result: { status: 'refused', reason: 'task_conflict' } });
  // A known atomic refusal applied nothing. A fresh explicit invocation can now use the current index.
  const created = await executor.execute('tasks.internal.create', { fields: { title: 'New task', notes: 'Notes' } }, context);
  expect(created).toMatchObject({ ok: true, result: { status: 'applied', todo: { title: 'New task', notes: 'Notes', state: 'unstarted' } } });
  const index = decode(rows.get('todo.index')!.value);
  expect(index.undoneOrder.slice(0, 2)).toEqual(['concurrent', 'old']);
  expect(index.undoneOrder).toHaveLength(3);
  expect(await executor.execute('tasks.internal.transition', { scope, taskId: 'old', state: 'completed' }, context))
    .toMatchObject({ ok: true, result: { status: 'applied', todo: { done: true, state: 'completed' } } });
  expect(decode(rows.get('todo.index')!.value)).toMatchObject({ completedOrder: ['old'] });
  expect(await executor.execute('tasks.internal.edit', { scope, taskId: 'old', fields: { notes: 'Retained', title: 'Renamed' } }, context))
    .toMatchObject({ ok: true, result: { status: 'applied', todo: { done: true, state: 'completed', notes: 'Retained' } } });
  loseCreateResponse = true;
  const callsBefore = post.mock.calls.length;
  const rowsBefore = rows.size;
  // The re-read finds the Task under this call's own new id, so this write was accepted.
  expect(await executor.execute('tasks.internal.create', { fields: { title: 'Lost reply' } }, context))
    .toMatchObject({ ok: true, result: { status: 'applied', todo: { title: 'Lost reply', state: 'unstarted' } } });
  expect(post.mock.calls.length - callsBefore).toBe(1);
  expect(rows.size - rowsBefore).toBe(1);
  // An equal Task from an earlier press proves nothing about a write that never arrived.
  loseCreateRequest = true;
  expect(await executor.execute('tasks.internal.create', { fields: { title: 'Lost reply' } }, context))
    .toMatchObject({ ok: true, result: { status: 'uncertain' } });
  expect(post.mock.calls.length - callsBefore).toBe(2);
  expect(rows.size - rowsBefore).toBe(1);
});

it('fails explicit on mode disagreement and refuses cross-Account mutations before HTTP writes', async () => {
  unsupportedTaskResourceApi();
  vi.spyOn(axios, 'get').mockImplementation(async url => url.endsWith('/currentness')
    ? { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } }
    : { status: 200, data: { items: [{ key: 'todo.old', value: 'encrypted-predecessor-bytes', version: 1 }] } });
  const post = vi.spyOn(axios, 'post');
  const executor = createActionExecutor(createCliActionDeps({ token, credentials: { token, encryption: null },
    sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: scope.serverId, serverHttpBaseUrl: 'https://task-home.test' }));
  const context = { surface: 'agent', authority: 'account_automation', bypassApprovals: true } as const;
  expect(await executor.execute('tasks.internal.list', {}, context)).toMatchObject({ ok: true, result: { status: 'failed' } });
  expect(await executor.execute('tasks.internal.edit', { scope: { ...scope, accountId: 'other' }, taskId: 'old', fields: { title: 'No' } }, context))
    .toMatchObject({ ok: true, result: { status: 'refused', reason: 'task_scope_mismatch' } });
  expect(post).not.toHaveBeenCalled();
});

it('opens predecessor E2EE records and retains their encryption and bare Session links through a public edit', async () => {
  unsupportedTaskResourceApi();
  const secret = new Uint8Array(32).fill(7);
  const machineKey = deriveAccountMachineKeyFromRecoverySecret(secret);
  let version = 1;
  const fingerprint = convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
    createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret } }).contentPublicKeyFingerprint);
  let encoded = encodeBase64(encrypt(secret, 'legacy', { id: 'old', title: 'Encrypted predecessor', done: false,
    createdAt: 1, updatedAt: 1, linkedSessions: { 'bare-session': { title: 'Old Session', linkedAt: 1 } } }));
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(url).pathname;
    if (path.endsWith('/currentness')) return { status: 200, data: { mode: 'e2ee', version: 1, signingKeyFingerprint: 'signing-current', contentKeyFingerprint: fingerprint, updatedAt: 1 } };
    if (path === `/v1/kv/${TODO_LABEL_CATALOG_KEY_V1}`) return { status: 404 };
    const row = { key: 'todo.old', value: encoded, version };
    if (path === '/v1/kv') return { status: 200, data: { items: [row] } };
    if (path === '/v1/kv/todo.old') return { status: 200, data: row };
    throw new Error('An edit must not depend on the unrelated ordering record');
  });
  vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => {
    const mutations = (body as { mutations: { key: string; value: string; version: number }[] }).mutations;
    expect(mutations.map(row => row.key)).toEqual(['todo.old']);
    expect(mutations[0]!.version).toBe(version);
    encoded = mutations[0]!.value;
    expect(decryptResult(machineKey, 'dataKey', decodeBase64(encoded))).toMatchObject({ status: 'authenticated', value: {
      title: 'Encrypted predecessor', linkedSessions: { 'bare-session': { title: 'Old Session', linkedAt: 1 } },
    } });
    version += 1;
    return { status: 200, data: { success: true, results: [{ key: 'todo.old', version }] } };
  });
  const executor = createActionExecutor(createCliActionDeps({ token, credentials: { token, encryption: { type: 'legacy', secret } },
    sessionId: 'cli-global', mode: 'e2ee', ctx: { encryptionKey: secret, encryptionVariant: 'legacy' }, serverId: scope.serverId, serverHttpBaseUrl: 'https://task-home.test' }));
  const context = { surface: 'agent', authority: 'account_automation', bypassApprovals: true } as const;
  expect(await executor.execute('tasks.internal.list', {}, context)).toMatchObject({ ok: true, result: { status: 'ok', scope,
    todos: [{ id: 'old', title: 'Encrypted predecessor', state: 'unstarted' }] } });
  expect(version).toBe(1);
  expect(await executor.execute('tasks.internal.edit', { scope, taskId: 'old', fields: { notes: 'Private task note' } }, context))
    .toMatchObject({ ok: true, result: { status: 'applied' } });
  expect(version).toBe(2);
  expect(decryptResult(machineKey, 'dataKey', decodeBase64(encoded))).toMatchObject({ status: 'authenticated', value: {
    notes: 'Private task note', linkedSessions: { 'bare-session': { title: 'Old Session', linkedAt: 1 } },
  } });
});
