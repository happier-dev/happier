import fastify from 'fastify';
import nacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';

import { createActionExecutor, type ActionExecutorDeps, type ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions';
import { accountSettingsParse } from '@happier-dev/protocol';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { REVIEW_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, ExternalActionExecutionAuthorizationV1Schema,
  type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { openAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { ReviewRoundBindingV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';

import { createReviewRunCommentService } from '@/agent/executionRuns/profiles/review/reviewComments';
import { createRetainedRunRestartState } from '@/agent/runtime/bridges/executionRun/testkit/retainedRunRestartState.testkit';
import type { HomeReadConnection } from '@/api/client/retryHomeOperation';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { createActionOperationSnapshotPublisher } from '@/api/machine/actionOperationSnapshotPublisher';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { projectRequesterAccountActionAuthorization } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createDeferred } from '@/testkit/async/deferred';
import { createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';

import { resolveCliAgentStartContextV1 } from './resolveCliAgentStartContextV1';
import { createCliActionDeps } from './createCliActionDeps';
import { registerAccountArtifactRoutes, registerAccountHomeHttp } from './widgetApproval.testkit';

it.each([
  { name: 'reopens the failed Review and publishes the terminal operation', scenario: 'refusal', mode: 'plain' },
  { name: 'reopens the encrypted Review and accepts the late reviewer result', scenario: 'late', mode: 'e2ee' },
  { name: 'repeats a Session requester currentness check after Home reconnects', scenario: 'agent', mode: 'plain' },
  { name: 'ends the operation when Home refuses the Session requester', scenario: 'withdrawal', mode: 'plain' },
] as const)('$name', async ({ scenario, mode }) => {
  const agent = scenario === 'agent' || scenario === 'withdrawal';
  const accountId = agent ? 'agent-requester' : 'review-requester';
  const serverId = 'review-home';
  const serverIdentityId = 'srv_stable-review-home';
  const machineId = 'review-machine';
  const installationId = 'review-installation';
  const sessionId = 'review-session';
  const tokenFor = (actor: string) => `test.${Buffer.from(JSON.stringify({ sub: actor })).toString('base64url')}.fixture`;
  const token = tokenFor(accountId);
  const credentials = { token, encryption: mode === 'plain' ? null : { type: 'legacy' as const, secret: new Uint8Array(32).fill(37) } };
  const home = fastify();
  const currentness = mode === 'e2ee' ? await createAccountSealCurrentnessFixture(credentials, serverIdentityId) : undefined;
  let unavailable = false;
  let withdrawn = false;
  let failedWrites = 0;
  let failedCurrentnessReads = 0;
  let recoveredCurrentnessReads = 0;
  let refusedCurrentnessReads = 0;
  const effectAuthorization: unknown[] = [];
  home.addHook('onRequest', async (request, reply) => {
    const path = request.url.split('?')[0];
    if (path === '/v1/account/encryption/currentness' && request.headers.authorization === `Bearer ${token}`) {
      if (agent && unavailable) {
        failedCurrentnessReads++;
        return reply.code(503).send({ error: 'server_restarting' });
      }
      if (withdrawn) {
        refusedCurrentnessReads++;
        return reply.code(403).send({ error: 'access_denied' });
      }
      if (!unavailable && failedCurrentnessReads > 0) recoveredCurrentnessReads++;
    }
  });
  const features = registerAccountHomeHttp(home, { accountId, serverId: serverIdentityId, encryptionMode: mode,
    contentKeyFingerprint: currentness?.contentKeyFingerprint ?? undefined, sealRecipient: currentness });
  home.addHook('preValidation', async (request, reply) => {
    if (request.raw.method !== 'POST' || !request.url.startsWith('/v1/artifacts')
      || !request.body || typeof request.body !== 'object' || !('reviewMetadata' in request.body)) return;
    if (unavailable) {
      failedWrites++;
      return reply.code(503).send({ error: 'server_restarting' });
    }
    effectAuthorization.push({ proof: request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER],
      bearer: request.headers.authorization });
  });
  home.get('/v1/features', async () => features);
  home.get('/v1/features/authenticated', async () => features);
  const stored = registerAccountArtifactRoutes(home, accountId, { encryptionMode: mode });
  const serverHttpBaseUrl = await home.listen({ host: '127.0.0.1', port: 0 });
  const waiting = createDeferred<void>();
  const processLifetime = new AbortController();
  const caller = new AbortController();
  type State = ReturnType<HomeReadConnection['read']>;
  let state: State = { phase: 'online', lastConnectedAt: 1 };
  const listeners = new Set<(value: State) => void>();
  const homeReadConnection: HomeReadConnection = {
    read: () => state,
    subscribe(listener) {
      listeners.add(listener);
      listener(state);
      waiting.resolve();
      return () => { listeners.delete(listener); };
    },
  };
  const refusalCode = scenario === 'late' ? 'action_outcome_unknown' : 'provider_auth_required';
  const launch = vi.fn<NonNullable<ActionExecutorDeps['executionRunStart']>>(async () => {
    unavailable = true;
    state = { ...state, phase: 'offline' };
    return { ok: false, errorCode: refusalCode, error: refusalCode,
      details: { executionRunStart: { v: 1, runCreation: scenario === 'late' ? 'outcomeUnknown' : 'noRunCreated' } } };
  });
  try {
    let authorization: ExternalActionExecutionAuthorizationV1 | null = null;
    if (agent) {
      const target = { kind: 'machine' as const, machineId };
      const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-proved-review', binding: {
        accountId, custodianAccountId: 'computer-account', authentication: { kind: 'account', tokenEpoch: 0 },
        serverIdentityId, machineId, installationId, accountEncryptionMode: mode,
        actionId: REVIEW_START_ACTION_ID_V1, requestId: 'review-action', requestEnvelopeDigest: 'a'.repeat(43), target,
        sessionActionSource: { machineId, installationId },
        sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
          sourceTurnId: 'review-turn', callerPermissionMode: 'default', requestId: 'review-action' },
      } });
      const account = await projectRequesterAccountActionAuthorization({ authorization: root, serverIdentityId, bootstrap: {
        credentials, serverHttpBaseUrl, attribution: { serverId, accountId, machineId, installationId },
        getBoundSessionId: () => sessionId, isCurrent: async () => true,
      } });
      if (!account) throw new Error('Missing admitted Session requester');
      authorization = await projectExternalActionRequesterHttpAuthorization({ authorization: account, serverId, serverIdentityId,
        serverHttpBaseUrl, target, installationId, privateKey: nacl.sign.keyPair().secretKey, rootAdmitted: true });
      if (!authorization?.requesterHttpProjection) throw new Error('Missing Session requester HTTP projection');
    }

    const cli = createCliActionDeps({ credentials, token, serverId, serverIdentityId,
      serverHttpBaseUrl, sessionId: 'cli-global', mode: 'plain', ctx: null, admittedAccountEncryptionMode: mode,
      resolveServerFeaturesSnapshot: async () => ({ status: 'ready', features, provenance: 'authenticated',
        observedServerUrl: serverHttpBaseUrl }),
      reviewSettlementHome: { connection: homeReadConnection, signal: processLifetime.signal } });
    const diagnostics = vi.fn();
    const agentStartContext = agent ? resolveCliAgentStartContextV1({ sessionId, machineId, directory: '/repo',
      backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      metadata: {}, starterDepth: 0, turnDepth: 0, callerPermissionMode: 'default', settings: accountSettingsParse({}), roles: {} }) : undefined;
    if (agentStartContext && 'ok' in agentStartContext) throw new Error('Missing admitted Agent start context');
    const executor = createActionExecutor({
      actionAutomations: cli.actionAutomations,
      reviewRecords: cli.reviewRecords,
      exchangeReviewSettlementAfterHomeReconnect: cli.exchangeReviewSettlementAfterHomeReconnect,
      recordActionOutputDiagnostic: diagnostics,
      sessionStatusGet: async ({ sessionId }) => ({ session: { id: sessionId, createdAt: 1, updatedAt: 1,
        active: true, activeAt: 1, encryption: null, path: '/repo', machineId } }),
      reviewEnginesList: async () => ({ items: [{ value: 'codex', label: 'Codex' }] }),
      executionRunStart: launch,
    });
    const operationId = 'review-operation';
    const terminalPush = createDeferred<ActionOperationSnapshotV1>();
    const publishSnapshot = createActionOperationSnapshotPublisher({ readAccountId: () => accountId, serverBaseUrl: serverHttpBaseUrl,
      readCredentials: async () => credentials, publishContent(content) {
        const value = content.t === 'plain' ? content.v : content.t === 'encrypted' && credentials.encryption
          ? openAccountScopedBlobCiphertext({ kind: 'action_operation_snapshot', material: credentials.encryption, ciphertext: content.c })?.value
          : undefined;
        const snapshot = ActionOperationSnapshotV1Schema.safeParse(value);
        if (snapshot.success && (snapshot.data.state === 'succeeded' || snapshot.data.state === 'failed')) terminalPush.resolve(snapshot.data);
      } });
    const runtime = createHostActionOperationRuntime({ serverId, machineId, resolveAccountId: async () => accountId,
      generateOperationId: () => operationId, publishSnapshot });
    const input = { sessionId, scope: 'repository', instructions: 'Review.',
      reviewers: [{ kind: 'engine', engineId: 'codex' }] };
    const request = { actionId: 'external.review-fixture/start', title: 'Review pull request', requestId: 'review-action', input,
      operation: { version: 1, visibility: 'activity', progress: 'indeterminate', cancellation: 'unsupported', presentation: { onStart: 'activity' } } as const,
      execute: async ({ signal }: Readonly<{ signal: AbortSignal }>) => executor.execute(REVIEW_START_ACTION_ID_V1, input, {
        surface: agent ? 'agent' : 'ui', signal: agent ? signal : caller.signal,
        ...(authorization ? { externalActionExecutionAuthorization: authorization,
          callerPermissionMode: 'default', agentStartContext,
          actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } } : {}),
      }),
    };
    const result = runtime.observePluginExecution(request);
    if (await Promise.race([result.then(() => 'returned'), waiting.promise.then(() => 'waiting')]) !== 'waiting') {
      throw new Error(`The Action returned without waiting for Home: ${JSON.stringify(await result)}`);
    }
    expect(await runtime.handlers.getV2({ operationId })).toMatchObject({ kind: 'found', operation: { state: 'running' } });
    if (agent) expect(failedCurrentnessReads).toBeGreaterThan(0);
    else expect(failedWrites).toBeGreaterThanOrEqual(8);
    if (scenario === 'late') caller.abort();
    unavailable = false;
    withdrawn = scenario === 'withdrawal';
    state = { phase: 'online', lastConnectedAt: 2 };
    for (const listener of listeners) listener(state);
    const answer = await result;
    expect(answer).toMatchObject({ ok: true, result: { results: [{ ok: false, errorCode: refusalCode }] } });
    if (!answer.ok) throw new Error('Missing native review result');
    const binding = ReviewRoundBindingV1Schema.parse((answer.result as { reviewRound: unknown }).reviewRound);
    const records = cli.reviewRecords?.({});
    if (!records) throw new Error('Missing real Review port');
    const reopened = await records.read(binding.reviewId);
    expect(await runtime.handlers.getV2({ operationId, waitForTerminal: true })).toMatchObject({
      kind: 'found', operation: { state: 'succeeded' },
    });
    expect(await terminalPush.promise).toMatchObject({ operationId, state: 'succeeded' });
    expect(await runtime.observePluginExecution(request)).toEqual(answer);
    if (withdrawn) {
      expect(refusedCurrentnessReads).toBeGreaterThan(0);
      expect(reopened?.rounds).toEqual([expect.objectContaining({ state: 'running' })]);
      expect(diagnostics).toHaveBeenCalledWith(expect.objectContaining({ phase: 'action.review.settle_unlaunched' }));
      expect(effectAuthorization).toHaveLength(1);
    } else {
      expect(reopened?.rounds).toEqual([expect.objectContaining({ state: 'failed',
        reviewerOutcomes: [expect.objectContaining({ reason: expect.objectContaining({ errorCode: refusalCode }) })] })]);
      expect(diagnostics).not.toHaveBeenCalled();
      if (agent) {
        expect(recoveredCurrentnessReads).toBeGreaterThan(0);
        expect(effectAuthorization).toHaveLength(2);
      }
    }
    if (agent) {
      for (const write of effectAuthorization) {
        expect(write).toEqual({ proof: 'home-proved-review', bearer: undefined });
      }
    }
    if (scenario === 'late') {
      const intentInput = launch.mock.calls[0]?.[1].intentInput;
      expect(stored.read(binding.reviewId)).toMatchObject({ encryptionMode: 'e2ee' });
      const runId = 'already-started-run';
      const reviewer = createReviewRunCommentService({ cwd: '/repo', scope: { workspace: { machineId, path: '/repo' } },
        reviewRecords: records, execute: async () => { throw new Error('This review has no findings'); } });
      await reviewer.settleRound({ ...createRetainedRunRestartState('/repo', sessionId, 'ephemeral'),
        runId, intent: 'review', runClass: 'bounded', status: 'succeeded', finishedAtMs: Date.now(), intentInput,
        latestToolResult: { materialization: { kind: 'complete' } } });
      expect(await records.read(binding.reviewId)).toMatchObject({
        rounds: [{ state: 'completed', runs: [{ runId }], reviewerOutcomes: [{ runId, outcome: 'completed' }] }],
      });
    }
    expect(launch).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(0);
  } finally {
    processLifetime.abort();
    home.server.closeAllConnections();
    await home.close();
  }
}, 25_000);
