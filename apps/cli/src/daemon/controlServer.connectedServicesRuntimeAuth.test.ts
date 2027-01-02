import { describe, expect, it, vi } from 'vitest';
import { buildUsageLimitIssueFingerprint, ConnectedServiceCredentialRevisionV1Schema, ExternalActionExecutionAuthorizationBindingV1Schema, SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol';
import { resolveSessionBirthSettingsV1 } from '@happier-dev/protocol/teams/managedDefaults';
import { buildTurnSignInReportId } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { createDaemonControlApp } from './controlServer';
import { RuntimeAuthRecoveryScheduler } from './connectedServices/runtimeAuth/RuntimeAuthRecoveryScheduler';
import { handleConnectedServiceRuntimeAuthFailure } from './connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailure';
import type { ConnectedServiceRuntimeFailureClassification } from './connectedServices/runtimeAuth/types';
import { ConnectedServiceAuthGroupSwitchCoordinator, InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry } from './connectedServices/accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { ConnectedServiceRuntimeRegistry } from './connectedServices/runtimeRegistry/registry';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY } from './connectedServices/connectedServiceChildEnvironment';
import { authorizeConnectedServiceRuntimeAuthFailureSource, handleConnectedServiceRuntimeAuthFailureForSession } from './connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailureForSession';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from './connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import type { ConnectedServiceAuthGroupSwitchState } from './connectedServices/accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { readConnectedServiceRuntimeAuthFailureSourceBinding } from './connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailure';
import { resolveRoutedUsageLimitRecoveryResumePromptMode } from '@/session/usageLimitRecoveryControls/resolveRoutedUsageLimitRecoveryResumePromptMode';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { createRuntimeAuthRecoverySchedulerForDaemon } from './connectedServices/runtimeAuth/createRuntimeAuthRecoverySchedulerForDaemon';
import { createConnectedServiceContinuationMessageDispatcher } from './connectedServices/continuation/createConnectedServiceContinuationMessageDispatcher';
import { resolveConnectedServiceContinuationOriginId } from './connectedServices/continuation/switchRecovery';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import type { TrackedSession } from './types';
import { daemonPost } from './controlHttp';
import { controlDaemonScopedRuntimeAuthUsageLimitWait } from './controlClient';
import { keepScopedSessionAutomaticUsageLimitWait } from './sessionEncryption/requesterSessionAccountContextCustody';
import { writeSessionMarker } from './sessionRegistry';
import { reportConnectedServiceRuntimeAuthFailureToDaemon } from './connectedServices/runtimeAuth/reportConnectedServiceRuntimeAuthFailureToDaemon';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { readSessionUsageLimitWaitFromMetadata, type SessionSharedUsageLimitWaitV1 } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { registerSessionControlHandlers } from '@/rpc/handlers/sessionControls';
import type { Metadata } from '@/api/types';
import type { RpcHandler } from '@/api/rpc/types';

describe('registered runtime-auth failure recovery', () => {
  it.each([
    ['restricted', 'continue', 'e2ee'], ['full', 'continue', 'e2ee'], ['full', 'session_stopped', 'e2ee'],
    ['full', 'provider_access_withdrawn', 'e2ee'], ['full', 'ask', 'e2ee'], ['full', 'pool', 'e2ee'],
    ['full', 'wrong_account', 'e2ee'], ['full', 'restart', 'e2ee'], ['restricted', 'continue', 'plain'],
    ['full', 'check_and_resume', 'e2ee'], ['restricted', 'cancel_wait', 'e2ee'],
    ['full', 'admitted_ask', 'e2ee'], ['full', 'admitted_wait', 'e2ee'], ['full', 'admitted_inherit', 'e2ee'], ['full', 'start_request_wait', 'e2ee'],
  ] as const)('holds a %s guest’s own lent account input through failure intake (%s, %s guest on another Account’s computer)', async (access, outcome, accountMode) => {
    const failureOccurredAt = 10_000;
    let nowMs = failureOccurredAt;
    const resetAtMs = nowMs + 60_000;
    const sessionId = `${access}-guest`;
    const serviceId = 'happier.agent.codex/openai-codex';
    const credentialRevision = ConnectedServiceCredentialRevisionV1Schema.parse('csr_abcdefghijklmnopqrstuv');
    const inputLocalId = 'original';
    const tracked: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(112), pid: 112, startedBy: 'daemon', happySessionId: sessionId,
      scopedSessionRequester: {
        attribution: { accountId: 'guest', serverId: 'home', machineId: `${access}-machine`, installationId: 'installation' },
        homeServerIdentityId: 'home',
        start: { v: 1, token: 'signed-launch', binding: ExternalActionExecutionAuthorizationBindingV1Schema.parse({
          serverIdentityId: 'home', accountId: 'guest', authentication: { kind: 'account', tokenEpoch: 1 },
          accountEncryptionMode: accountMode, machineId: `${access}-machine`, installationId: 'installation', custodianAccountId: 'owner',
          actionId: 'session.spawn_new', requestId: 'start', requestEnvelopeDigest: 'a'.repeat(43),
          target: { kind: 'machine', machineId: `${access}-machine` },
          restrictedTarget: true,
          ...(accountMode === 'e2ee' ? { restrictedSessionSpawnCodec: true, restrictedSpawnBeforeActionSelection: [] } : {}),
        }) },
        startValues: accountMode === 'plain' || outcome === 'ask' ? {}
          : outcome === 'start_request_wait' ? { sessionStartSettings: { startSettingsApplied: resolveSessionBirthSettingsV1({
            nearer: [{ source: 'request', settings: { usageLimitRecoveryPreference: 'wait' } }],
          }, {}, { record: {} }).startSettingsApplied ?? {} } }
          : { automaticUsageLimitWait: outcome !== 'admitted_wait' },
      },
      sessionGrantConnectedAccountAccess: new Map([[serviceId, {
        profileId: 'guest-account', credentialRevision, expiresAtMs: resetAtMs + 60_000,
      }]]),
    };
    if (accountMode === 'plain') {
      // A plain scoped start has no sealed preferences. Deliver the guest's opt-in through daemon custody.
      await withConfiguredDaemonTestHome({ prefix: 'happier-plain-guest-quota-' }, async ({ homeDir }) => {
        await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: tracked.pid, happySessionId: sessionId,
          scopedSessionRequester: tracked.scopedSessionRequester, respawn: { version: 1, directory: homeDir } });
        expect(await keepScopedSessionAutomaticUsageLimitWait(tracked, true)).toBe(true);
      });
    }
    if (outcome === 'start_request_wait') {
      await withConfiguredDaemonTestHome({ prefix: 'happier-nearer-guest-quota-' }, async ({ homeDir }) => {
        await writeSessionMarker({ trackingKey: tracked.trackingKey, pid: tracked.pid, happySessionId: sessionId,
          scopedSessionRequester: tracked.scopedSessionRequester, respawn: { version: 1, directory: homeDir } });
        expect(await keepScopedSessionAutomaticUsageLimitWait(tracked, true)).toBe(true);
        expect(await keepScopedSessionAutomaticUsageLimitWait(tracked, false)).toBe(true);
      });
    }
    const recover = (input: Readonly<{ sessionId: string; classification: ConnectedServiceRuntimeFailureClassification }>) =>
      handleConnectedServiceRuntimeAuthFailureForSession({ ...input, getChildren: () => [tracked], switchesThisTurn: 0,
        nowMs: () => nowMs, switchCoordinator: null });
    const admittedLocalId = 'interrupted-input-continuation';
    const activeServerDir = await createTempDir('happier-guest-quota-');
    const startScheduler = (): RuntimeAuthRecoveryScheduler => createRuntimeAuthRecoverySchedulerForDaemon({
      activeServerDir, nowMs: () => nowMs, jitterMs: () => 0, recover,
      continueAfterUsageLimitReset: async intent => {
        expect(intent.profileId).toBe('guest-account');
        if (nowMs < resetAtMs) return { status: 'not_ready' };
        // Pending admission is a transport boundary here. The Home test
        // exercises placement, authorization, idempotency, and priority.
        expect(await scheduler.recordInputContinuation({ sessionId, attemptId: intent.attemptId!, localId: admittedLocalId })).toBe(true);
        return { status: 'continuation_enqueued', credentialRevision };
      },
    });
    let scheduler = startScheduler();
    const completeModelSourceRuntimeAuthFailure = vi.fn(async (input: { classification?: ConnectedServiceRuntimeFailureClassification }) => input.classification ?? null);
    const startApp = () => createDaemonControlApp({
      getChildren: () => [tracked], machineId: `${access}-machine`, controlToken: 'token',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {},
      authorizeConnectedServiceRuntimeAuthFailure: input => authorizeConnectedServiceRuntimeAuthFailureSource({
        ...input, getChildren: () => [tracked], nowMs: () => nowMs,
        withOrdinarySourceResolvers: async () => { throw new Error('The installed Account was selected'); },
      }),
      handleConnectedServiceRuntimeAuthFailure: recover,
      completeModelSourceRuntimeAuthFailure,
      runtimeAuthRecoveryScheduler: scheduler,
      commitRuntimeAuthUsageLimitWait: async () => { throw new Error('Home cannot hold this guest’s queue'); },
    });
    let app = startApp();
    const controller = new AbortController();
    const progress: unknown[] = [];
    let metadata: Metadata = {
      path: '/repo', host: 'guest-host', homeDir: '/home/guest', happyHomeDir: '/home/guest/.happier',
      happyLibDir: '/home/guest/.happier/lib', happyToolsDir: '/home/guest/.happier/tools',
    };
    let released = false;
    const daemonTarget = () => {
      const address = app.server.address();
      if (!address || typeof address === 'string') throw new Error('Missing daemon control address');
      return { pid: process.pid, httpPort: address.port, controlToken: 'token' };
    };
    const issueFingerprint = buildUsageLimitIssueFingerprint({
      v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', agentId: 'codex', occurredAt: failureOccurredAt, source: 'usage_limit',
    });
    const admittedPreference = outcome === 'admitted_ask' ? 'ask'
      : outcome === 'admitted_wait' || outcome === 'wrong_account' ? 'wait'
        : outcome === 'admitted_inherit' ? 'inherit' : undefined;
    const runReport = async (localId: string, reportId: string) => {
      if (!app.server.listening) await app.listen({ host: '127.0.0.1', port: 0 });
      return reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId, inputLocalId: localId, signal: controller.signal,
        createReportId: () => reportId,
        ...(outcome === 'restart' ? { modelSourceFailure: { runtimeIssueFingerprint: issueFingerprint, turnId: 'failed-turn' } } : {}),
        notify: (body, options) => daemonPost('/connected-service-runtime-auth/failure', {
          ...body, ...(admittedPreference ? { usageLimitRecoveryPreference: admittedPreference } : {}),
        }, {
          ...options, target: daemonTarget(),
        }),
        onScopedWaitScheduled: (event, attemptId) => { progress.push({ event, attemptId }); },
        onScopedWaitPresentation: (wait: SessionSharedUsageLimitWaitV1 | null) => {
          if (wait) metadata = { ...metadata, usageLimitWaitV1: wait };
          else delete metadata.usageLimitWaitV1;
        },
        classification: { kind: 'usage_limit', quotaScope: 'account', serviceId,
          profileId: outcome === 'wrong_account' ? 'installed-account' : 'guest-account',
          runtimeIssueFingerprint: issueFingerprint,
          expectedCredentialRevision: credentialRevision, groupId: outcome === 'pool' ? 'guest-pool' : null,
          resetsAtMs: resetAtMs, planType: null, rateLimits: null, source: 'structured_provider_error',
        },
      }).then(result => { released = true; return result; });
    };
    try {
      const reportId = `runtime-auth-report:${access}-guest`;
      const report = runReport(inputLocalId, reportId);
      if (outcome === 'ask' || outcome === 'admitted_ask' || outcome === 'pool' || outcome === 'wrong_account') {
        await vi.waitFor(() => expect(released || progress.length > 0).toBe(true));
        expect(progress).toEqual([]);
        await expect(report).resolves.toMatchObject({ ok: true, result: { status: 'not_classified' } });
        expect(progress).toEqual([]);
        expect(scheduler.readForSession(sessionId)).toEqual([]);
        return;
      }
      await vi.waitFor(() => expect(progress).toEqual([{
        event: expect.objectContaining({ status: 'retry_scheduled', nextRetryAtMs: resetAtMs, profileId: 'guest-account' }),
        attemptId: `runtime-auth-attempt:${access}-guest`,
      }]));
      expect(released).toBe(false);
      expect(scheduler.readForSession(sessionId)).toEqual([expect.objectContaining({
        status: 'waiting', nextRetryAtMs: resetAtMs, profileId: 'guest-account',
      })]);
      if (outcome === 'check_and_resume' || outcome === 'cancel_wait') {
        const wait = readSessionUsageLimitWaitFromMetadata(metadata);
        expect(wait).toMatchObject({ status: 'waiting', nextCheckAtMs: resetAtMs,
          runtimeAuthRecoveryAttemptId: `runtime-auth-attempt:${access}-guest` });
        expect(metadata).not.toHaveProperty('sessionUsageLimitRecoveryV1');
        const handlers = new Map<string, RpcHandler>();
        registerSessionControlHandlers({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
          sessionId, getSessionMetadata: () => metadata, isUsageLimitRecoveryEnabled: () => true,
          controlScopedRuntimeAuthUsageLimitWait: request => controlDaemonScopedRuntimeAuthUsageLimitWait(request, { target: daemonTarget() }),
        });
        if (outcome === 'cancel_wait') {
          const cancel = handlers.get(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL)!;
          const cancelledAttempt = { sessionId, issueFingerprint: wait!.issueFingerprint, armedAtMs: wait!.armedAtMs,
            runtimeAuthRecoveryAttemptId: wait!.runtimeAuthRecoveryAttemptId };
          await expect(cancel({ ...cancelledAttempt, runtimeAuthRecoveryAttemptId: 'earlier-attempt' }))
            .resolves.toMatchObject({ ok: false });
          expect(released).toBe(false);
          await expect(cancel(cancelledAttempt)).resolves.toMatchObject({ ok: true, status: 'cancelled' });
          await expect(report).resolves.toMatchObject({ ok: true, result: { kind: 'ended', reason: 'usage_limit_recovery_cancelled' } });
        } else {
          const check = handlers.get(SESSION_RPC_METHODS.SESSION_USAGE_LIMIT_CHECK_NOW)!;
          await expect(check({ sessionId: 'someone-else' })).resolves.toMatchObject({ ok: false });
          await expect(check({ sessionId })).resolves.toMatchObject({ ok: true, status: 'waiting' });
          expect(released).toBe(false);
          nowMs = resetAtMs;
          await expect(check({ sessionId, resumePromptMode: 'off' })).resolves.toMatchObject({ ok: true, status: 'resumed' });
          await expect(report).resolves.toMatchObject({ ok: true, result: { kind: 'continued', localId: admittedLocalId } });
        }
        expect(readSessionUsageLimitWaitFromMetadata(metadata)).toBeNull();
      } else if (outcome === 'restart') {
        const requester = tracked.scopedSessionRequester!;
        tracked.scopedSessionRequester = { ...requester, startValues: { ...requester.startValues, automaticUsageLimitWait: false } };
        scheduler.dispose();
        await expect(report).resolves.toMatchObject({ handled: false, report: { error: expect.any(String) } });
        await app.close();
        scheduler = startScheduler();
        app = startApp();
        expect(scheduler.readForSession(sessionId)).toEqual([expect.objectContaining({ status: 'waiting' })]);
        nowMs++;
        released = false;
        progress.length = 0;
        await expect(runReport('different-input', reportId)).resolves.toMatchObject({
          ok: true, result: { status: 'not_classified' },
        });
        expect(progress).toEqual([]);
        released = false;
        completeModelSourceRuntimeAuthFailure.mockClear();
        const repeatedFailure = runReport(inputLocalId, reportId);
        await vi.waitFor(() => expect(progress).toEqual([
          { event: expect.objectContaining({ status: 'retry_scheduled', nextRetryAtMs: resetAtMs }), attemptId: `runtime-auth-attempt:${access}-guest` },
        ]));
        expect(released).toBe(false);
        nowMs = resetAtMs;
        await scheduler.wake({ sessionId, reason: 'manual' });
        await expect(repeatedFailure).resolves.toMatchObject({ ok: true, result: { kind: 'continued', localId: admittedLocalId } });
        expect(completeModelSourceRuntimeAuthFailure).not.toHaveBeenCalled();
      } else if (outcome === 'continue' || outcome === 'admitted_wait' || outcome === 'admitted_inherit' || outcome === 'start_request_wait') {
        nowMs = resetAtMs;
        await scheduler.wake({ sessionId, reason: 'manual' });
        await expect(report).resolves.toMatchObject({ ok: true, result: { kind: 'continued', localId: admittedLocalId } });
      } else {
        await scheduler.cancel({ sessionId, reason: outcome });
        await expect(report).resolves.toMatchObject({ ok: true, result: { kind: 'ended', reason: outcome } });
      }
    } finally {
      controller.abort();
      scheduler.dispose();
      await app.close();
      await removeTempDir(activeServerDir);
    }
  });

  it('settles the question when a model-source report has no connected-service binding', async () => {
    const source = {};
    const recover = async () => ({ status: 'noop' as const });
    const scheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => 1_000,
      recover,
      readInputReportSource: () => source,
    });
    const app = createDaemonControlApp({
      getChildren: () => [], machineId: 'machine', controlToken: 'token',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {},
      handleConnectedServiceRuntimeAuthFailure: recover,
      runtimeAuthRecoveryScheduler: scheduler,
      completeModelSourceRuntimeAuthFailure: () => null,
    });
    const sessionId = 'model-refusal';
    const inputLocalId = 'original';
    const read = new AbortController();
    try {
      const result = scheduler.readInputContinuation({
        sessionId, inputLocalId, failureOccurredAt: 100, signal: read.signal,
      }).catch(() => 'aborted');
      const response = await app.inject({
        method: 'POST',
        url: '/connected-service-runtime-auth/failure',
        headers: { 'x-happier-daemon-token': 'token' },
        payload: { sessionId, inputLocalId, reportId: 'model-source-failure',
          modelSourceFailure: { runtimeIssueFingerprint: buildUsageLimitIssueFingerprint({
            v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', agentId: 'codex', occurredAt: 100, source: 'usage_limit',
          }) } },
      });
      expect(response.json()).toMatchObject({ ok: true, result: { status: 'not_applicable' } });
      await expect(Promise.race([result, new Promise(resolve => setImmediate(() => resolve('pending')))]))
        .resolves.toEqual({ kind: 'none' });
    } finally {
      read.abort();
      scheduler.dispose();
      await app.close();
    }
  });

  it.each(['plan', 'usage_limit', 'rate_limit'] as const)('does not admit model-scoped %s to account recovery', async kind => {
    const recover = (input: Readonly<{ sessionId: string; classification: ConnectedServiceRuntimeFailureClassification }>) =>
      handleConnectedServiceRuntimeAuthFailure({ ...input, switchesThisTurn: 0, switchCoordinator: null,
        selection: { kind: 'profile', serviceId: input.classification.serviceId, profileId: 'primary' } });
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => Date.now(), recover });
    const app = createDaemonControlApp({ getChildren: () => [], machineId: 'machine', controlToken: 'token',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {},
      runtimeAuthRecoveryScheduler: scheduler, handleConnectedServiceRuntimeAuthFailure: recover });
    try {
      const response = await app.inject({ method: 'POST', url: '/connected-service-runtime-auth/failure',
        headers: { 'x-happier-daemon-token': 'token' }, payload: { sessionId: 'model-refusal',
          classification: { kind, serviceId: 'happier.agent.codex/openai-codex', profileId: 'primary', groupId: null,
            quotaScope: 'model', providerLimitId: 'gpt-6.1-sol', resetsAtMs: null, planType: null, rateLimits: null,
            source: 'structured_provider_error' } } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ ok: true, result: { status: 'not_classified', reason: 'model_recovery_required' } });
      expect(response.json().recoveryReceipt).toBeUndefined();
      expect(scheduler.readForSession('model-refusal')).toEqual([]);
    } finally { scheduler.dispose(); await app.close(); }
  });
  it.each([... [null, 'csr_aaaaaaaaaaaaaaaaaaaaaa'].flatMap(commitRevision =>
    (['aligned', 'newer_same_account', 'lagging'] as const).map(observation => ({ commitRevision, observation })),
  ), { commitRevision: null, observation: 'unproven_then_registered' as const }])('settles verified recipient activity despite $observation observation (commit=$commitRevision)', async ({ commitRevision, observation }) => {
    const serviceId = 'happier.agent.codex/openai-codex';
    const actualRevision = 'csr_bbbbbbbbbbbbbbbbbbbbbb';
    const tracked = { trackingKey: legacyPidSessionTrackingKey(123), startedBy: 'daemon' as const, happySessionId: 'actual-revision', pid: 123 };
    let current: ConnectedServiceAuthGroupSwitchState = { serviceId, groupId: 'pool', activeProfileId: 'A', generation: 1,
      credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, autoSwitch: true, strategy: 'priority' },
      members: ['A', 'B'].map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
      memberStatesByProfileId: new Map([['B', { quotaSnapshot: { capturedAtMs: 1_000, staleAfterMs: 60_000, effectiveRemainingPercent: 60 } }]]),
    };
    let runtime = { serviceId, groupId: 'pool', profileId: 'A', generation: 1, credentialRevision: current.credentialRevision ?? null };
    const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs: () => 1_000,
      loadState: async () => current,
      commitSwitch: async ({ toProfileId }) => current = { ...current, activeProfileId: toProfileId, generation: 2, credentialRevision: commitRevision },
      // Home CAS and provider application are boundaries; result mapping and proof settlement remain real.
      applyGeneration: async () => {
        current = observation === 'lagging'
          ? { ...current, activeProfileId: 'A', generation: 1, credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa' }
          : { ...current, credentialRevision: observation === 'aligned' || observation === 'unproven_then_registered' ? actualRevision : 'csr_cccccccccccccccccccccc' };
        runtime = { ...runtime, profileId: 'B', generation: 2, credentialRevision: actualRevision };
        if (observation === 'unproven_then_registered') return { ok: true, mode: 'restart_resume' };
        return { ok: true, mode: 'hot_apply', verificationByServiceId: { [serviceId]: {
          status: 'verified', proofStrength: 'exact', providerAccountId: 'provider-B', credentialRevision: actualRevision,
          generationApplication: { serviceId, groupId: 'pool', profileId: 'B', generation: 2, credentialRevision: actualRevision,
            credentialFingerprint: 'fixture-provider-B' },
        } } };
      },
    });
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => 1_000, jitterMs: () => 0,
      recover: input => handleConnectedServiceRuntimeAuthFailureForSession({ ...input, getChildren: () => [tracked],
        switchCoordinator: coordinator, resolveRegisteredRuntimeAuthFailureSource: async () => runtime }),
    });
    try {
      const classification: ConnectedServiceRuntimeFailureClassification = { kind: 'usage_limit', limitCategory: 'usage_limit', quotaScope: 'account',
        serviceId, groupId: 'pool', profileId: 'A', groupGeneration: 1, expectedCredentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
        resetsAtMs: null, planType: null, rateLimits: null, source: 'structured_provider_error' };
      await scheduler.beginClassifiedFailure({ reportId: 'runtime-auth-report:actual-revision',
        sessionId: tracked.happySessionId, classification, switchesThisTurn: 0 });
      await scheduler.wake({ sessionId: tracked.happySessionId, reason: 'manual' });
      expect(scheduler.readForSession(tracked.happySessionId)[0]).toMatchObject({ status: 'resumed_awaiting_proof',
        pendingTargetProfileId: 'B', pendingTargetGeneration: 2,
        pendingTargetCredentialRevision: observation === 'unproven_then_registered' ? null : actualRevision });
      if (observation === 'unproven_then_registered') {
        expect(await scheduler.markProviderOutcomeProofByIdentity({ sessionId: tracked.happySessionId, proofKind: 'provider_activity',
          serviceId, groupId: 'pool', profileId: 'B', groupGeneration: 2, credentialRevision: actualRevision, observedAtMs: 1_001 })).toEqual([]);
        // The existing retry owner can reconstruct a target from the now-registered
        // recipient; null itself never admits the activity as a wildcard.
        await scheduler.wake({ sessionId: tracked.happySessionId, reason: 'manual' });
        expect(scheduler.readForSession(tracked.happySessionId)[0]).toMatchObject({ pendingTargetCredentialRevision: actualRevision });
      }
      expect(await scheduler.markProviderOutcomeProofByIdentity({ sessionId: tracked.happySessionId, proofKind: 'provider_activity',
        serviceId, groupId: 'pool', profileId: 'B', groupGeneration: 2, credentialRevision: actualRevision, observedAtMs: 1_001 }))
        .toEqual([expect.objectContaining({ status: 'recovered' })]);
      expect(scheduler.readForSession(tracked.happySessionId)[0]).toMatchObject({ status: 'recovered' });
    } finally { scheduler.dispose(); }
  });
  it.each([[undefined, 'standard'], ['off', 'off']] as const)('starts recovery when the pool that says how to continue cannot be read (report says %s)', async (reported, expected) => {
    const handled: unknown[] = [];
    const app = createDaemonControlApp({ getChildren: () => [], machineId: 'machine', controlToken: 'token',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {},
      resolveConnectedServiceRuntimeAuthResumePromptMode: async () => { throw new Error('Home policy unavailable'); },
      handleConnectedServiceRuntimeAuthFailure: async ({ resumePromptMode }) => { handled.push(resumePromptMode); return { status: 'noop' }; },
    });
    try {
      const response = await app.inject({ method: 'POST', url: '/connected-service-runtime-auth/failure',
        headers: { 'x-happier-daemon-token': 'token' }, payload: { sessionId: 'waiting', ...(reported ? { resumePromptMode: reported } : {}),
          classification: { kind: 'usage_limit', serviceId: 'happier.agent.codex/openai-codex', profileId: 'primary', groupId: 'pool',
            resetsAtMs: null, planType: null, rateLimits: null, source: 'structured_provider_error' } } });
      expect(response.json()).toMatchObject({ ok: true, result: { status: 'noop' } });
      expect(handled).toEqual([expected]);
    } finally { await app.close(); }
  });
  it.each(['hot_apply', 'spawn_next_turn', 'quota_reset', 'credential_refresh_same_daemon', 'credential_refresh_replacement', 'interrupted_hot_apply', 'interrupted_spawn_next_turn'] as const)(
    'keeps one consumed Pending identity across recovery replay (%s)', async scenario => {
    const interrupted = scenario.startsWith('interrupted_');
    let releaseInitial = () => {};
    const initialAcknowledgement = new Promise<void>(resolve => { releaseInitial = resolve; });
    const credentialRefresh = scenario.startsWith('credential_refresh');
    const quotaReset = scenario === 'quota_reset' || credentialRefresh;
    const mode = scenario.endsWith('spawn_next_turn') ? 'spawn_next_turn' : 'hot_apply';
    const directory = await createTempDir('happier-recovery-origin-');
    const serviceId = 'happier.agent.codex/openai-codex';
    const credentials = { token: 'test', encryption: null };
    const consumed = new Set<string>();
    const sends: string[] = [];
    const recoveries: unknown[] = [];
    let resets = 0;
    let applications = 0;
    const tracked = { trackingKey: legacyPidSessionTrackingKey(123), startedBy: 'daemon' as const, happySessionId: 'stopped', pid: 123 };
    let current: ConnectedServiceAuthGroupSwitchState = { serviceId, groupId: 'pool', activeProfileId: 'A', generation: 1,
      credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, autoSwitch: true, strategy: 'priority',
        autoUseQuotaResetsWhenExhausted: quotaReset },
      members: (quotaReset ? ['A'] : ['A', 'B']).map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
      memberStatesByProfileId: new Map([[quotaReset ? 'A' : 'B', {
        quotaSnapshot: { capturedAtMs: 1_000, staleAfterMs: 60_000, effectiveRemainingPercent: quotaReset ? 0 : 60,
          ...(quotaReset ? { meters: [{ meterId: 'weekly', limitCategory: 'usage_limit' as const,
            remainingPct: 0, resetAtMs: null, providerLimitId: 'weekly' }] } : {}),
        },
      }]]),
    };
    let runtime = { serviceId, groupId: 'pool', profileId: 'A', generation: 1, credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa' };
    const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs: () => 1_000,
      loadState: async () => current,
      consumeAvailableRecoveryCreditForProfile: async () => {
        resets++;
        current = { ...current, memberStatesByProfileId: new Map([['A', {
          quotaSnapshot: { capturedAtMs: 1_000, staleAfterMs: 60_000, effectiveRemainingPercent: 60 },
        }]]) };
        return { ok: true, snapshot: null, receipt: { status: 'consumed', idempotencyKey: 'reset:A' } };
      },
      commitSwitch: async ({ toProfileId }) => current = { ...current, activeProfileId: toProfileId, generation: 2, credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb' },
      applyGeneration: async () => { applications++;
        if (!quotaReset) runtime = { ...runtime, profileId: 'B', generation: 2, credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb' };
        return { ok: true, mode }; },
    });
    const recover = async (input: { sessionId: string; switchesThisTurn?: number; classification: ConnectedServiceRuntimeFailureClassification;
      interruptedOriginId?: string; recoveryInvocationSource?: 'scheduler_retry' }) => {
      const dispatcher = createConnectedServiceContinuationMessageDispatcher({ credentials,
        // Durable Pending is the network boundary; consumed IDs outlive both daemon instances.
        sendMessage: async ({ localId }) => { if (!localId) throw new Error('Missing Pending identity');
          sends.push(localId); consumed.add(localId);
          if (interrupted && sends.length === 1) await initialAcknowledgement;
          return { ok: true, sessionId: input.sessionId, localId, waited: false,
            admissionResult: { status: 'accepted', localId } }; },
      });
      const result = await handleConnectedServiceRuntimeAuthFailureForSession({ ...input, getChildren: () => [tracked], switchCoordinator: coordinator,
        resolveRegisteredRuntimeAuthFailureSource: async () => runtime,
        continueAfterRuntimeAuthSwitch: async ({ attemptId }) => {
          const origin = resolveConnectedServiceContinuationOriginId({ source: input.recoveryInvocationSource ?? 'daemon_report',
            activeTurnId: 'different-new-user-turn', reportId: input.interruptedOriginId });
          if (!origin) throw new Error('Missing continuation origin');
          await dispatcher.enqueueInterruptedOriginContinuation({ sessionId: input.sessionId, attemptId, interruptedOriginId: origin,
            interruption: 'provider_failed_turn', resumePromptMode: 'standard' });
        },
      });
      recoveries.push(result);
      return result;
    };
    const makeScheduler = () => createRuntimeAuthRecoverySchedulerForDaemon({ activeServerDir: directory,
      nowMs: () => 1_000, jitterMs: () => 0, recover });
    const first = makeScheduler();
    let replacement: RuntimeAuthRecoveryScheduler | undefined;
    let pendingIntake: Promise<unknown> | undefined;
    const app = createDaemonControlApp({ getChildren: () => [tracked], machineId: 'machine', controlToken: 'token',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {}, runtimeAuthRecoveryScheduler: first,
      handleConnectedServiceRuntimeAuthFailure: recover });
    try {
      const classification: ConnectedServiceRuntimeFailureClassification = {
        kind: 'usage_limit', limitCategory: 'usage_limit', quotaScope: 'account', serviceId, groupId: 'pool', profileId: 'A',
        groupGeneration: 1, expectedCredentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', resetsAtMs: null,
        planType: null, rateLimits: null, source: 'structured_provider_error' };
      if (quotaReset) {
        await first.enqueueHandlerFailure({ reportId: 'runtime-auth-report:consumed-origin', sessionId: 'stopped',
          classification, switchesThisTurn: 0, error: Object.assign(new Error('offline'), { code: 'ECONNRESET' }) });
        await first.wake({ sessionId: 'stopped', reason: 'manual' });
        expect(resets).toBe(1);
      } else {
        pendingIntake = app.inject({
          method: 'POST',
          url: '/connected-service-runtime-auth/failure',
          headers: { 'x-happier-daemon-token': 'token' },
          payload: { reportId: 'runtime-auth-report:consumed-origin', sessionId: 'stopped', classification },
        }).then(response => expect(response.statusCode).toBe(200));
        if (interrupted) await vi.waitFor(() => expect(sends).toHaveLength(1));
        else await pendingIntake;
      }
      expect(first.readForSession('stopped')[0]).toMatchObject(interrupted
        ? { status: 'waiting', lastSettledTransition: 'working', nextRetryAtMs: null }
        : { status: 'resumed_awaiting_proof' });
      expect(sends).toHaveLength(1);
      const originalAttemptId = first.readForSession('stopped')[0]?.attemptId;
      if (interrupted) {
        first.hydrate();
        first.hydrate();
        await new Promise(resolve => setTimeout(resolve, 10));
        expect(sends).toHaveLength(1);
      }
      if (credentialRefresh) {
        runtime = { ...runtime, credentialRevision: 'csr_cccccccccccccccccccccc' };
        current = { ...current, credentialRevision: runtime.credentialRevision };
      }
      if (quotaReset) current = { ...current, memberStatesByProfileId: new Map([['A', {
        quotaSnapshot: { capturedAtMs: 1_000, staleAfterMs: 60_000, effectiveRemainingPercent: 60 },
      }]]) };
      if (scenario === 'credential_refresh_same_daemon') {
        await first.wake({ sessionId: 'stopped', reason: 'manual' });
      } else {
        first.dispose();
        replacement = makeScheduler();
        expect(sends).toHaveLength(1);
        if (interrupted) {
          replacement.hydrate();
          replacement.hydrate();
          await vi.waitFor(() => {
            const intent = replacement!.readForSession('stopped')[0];
            expect(intent, JSON.stringify({ lastError: intent?.lastError })).toMatchObject({ status: 'resumed_awaiting_proof' });
          });
        } else await replacement.wake({ sessionId: 'stopped', reason: 'manual' });
      }
      expect(sends).toHaveLength(2);
      if (credentialRefresh) expect(recoveries.at(-1)).toMatchObject({ status: 'credential_refreshed',
        generation: 1, pendingProviderOutcome: true });
      expect(consumed.size).toBe(1);
      if (credentialRefresh) expect(applications).toBe(1);
      if (quotaReset) expect(resets).toBe(1);
      expect((replacement ?? first).readForSession('stopped')[0]).toMatchObject({ status: 'resumed_awaiting_proof', attemptId: originalAttemptId });
    } finally {
      first.dispose(); replacement?.dispose(); releaseInitial(); await pendingIntake;
      await app.close(); await removeTempDir(directory);
    }
  });
  it('keeps each refused Turn attached to its report when two Sessions join one pool move', async () => {
    const serviceId = 'happier.agent.codex/openai-codex';
    const reports = [
      { sessionId: 'moves-pool', failedTurnId: 'first-refused-turn', inputLocalId: 'first-refused-input' },
      { sessionId: 'joins-move', failedTurnId: 'second-refused-turn', inputLocalId: 'second-refused-input' },
    ] as const;
    const commitStarted = Promise.withResolvers<void>();
    const joining = Promise.withResolvers<void>();
    const finishCommit = Promise.withResolvers<void>();
    let state: ConnectedServiceAuthGroupSwitchState = {
      serviceId, groupId: 'pool', activeProfileId: 'work', generation: 1,
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority', autoSwitch: true },
      members: ['work', 'backup'].map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
      memberStatesByProfileId: new Map([['work', { credentialHealthStatus: 'needs_reauth' }]]),
    };
    const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(),
      nowMs: () => 1_000,
      loadState: async () => state,
      commitSwitch: async ({ toProfileId }) => {
        commitStarted.resolve();
        await finishCommit.promise;
        return state = { ...state, activeProfileId: toProfileId, generation: state.generation + 1 };
      },
      applyGeneration: async () => ({ ok: true, mode: 'hot_apply' }),
    });
    const recovered: Array<[string, string | undefined, string | undefined]> = [];
    const app = createDaemonControlApp({
      getChildren: () => [], machineId: 'machine', controlToken: 'token',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {},
      handleConnectedServiceRuntimeAuthFailure: async ({ sessionId, classification, inputLocalId }, failedTurnId) => {
        const move = coordinator.switchAfterClassifiedFailure({
          sessionId, serviceId, groupId: 'pool', reason: classification.kind ?? 'unknown',
          observedProfileId: classification.profileId, observedGroupGeneration: classification.groupGeneration ?? undefined,
        });
        if (sessionId === reports[1].sessionId) joining.resolve();
        const result = await move;
        recovered.push([sessionId, inputLocalId, failedTurnId]);
        return { status: 'switch_attempted', result };
      },
    });
    const report = (input: typeof reports[number]) => reportConnectedServiceRuntimeAuthFailureToDaemon({
      ...input,
      createReportId: () => buildTurnSignInReportId(input.failedTurnId),
      classification: { kind: 'refresh_failed', serviceId, profileId: 'work', groupId: 'pool',
        groupGeneration: 1, resetsAtMs: null, planType: null, rateLimits: null, source: 'structured_provider_error' },
      notify: async payload => (await app.inject({ method: 'POST', url: '/connected-service-runtime-auth/failure',
        headers: { 'x-happier-daemon-token': 'token' }, payload })).json(),
    });
    const moving = report(reports[0]);
    try {
      await Promise.race([commitStarted.promise, moving.then(response => {
        throw new Error('Expected work to switch: ' + JSON.stringify(response.result));
      })]);
      const joined = report(reports[1]);
      await Promise.race([joining.promise, joined]);
      finishCommit.resolve();
      const [moved, followed] = await Promise.all([moving, joined]);
      expect(moved.result).toMatchObject({ result: { status: 'switched', activeProfileId: 'backup', generation: 2 } });
      expect(followed.result).toMatchObject({ result: { status: 'observed_generation', activeProfileId: 'backup', generation: 2 } });
      expect(recovered).toHaveLength(2);
      expect(recovered).toEqual(expect.arrayContaining(reports.map(input => [input.sessionId, input.inputLocalId, input.failedTurnId])));
    } finally { finishCommit.resolve(); await moving; await app.close(); }
  });

  it.each([1, undefined])('defers adopted late reports to scheduler custody (generation=%s)', async groupGeneration => {
    const serviceId = 'happier.agent.codex/openai-codex';
    const tracked = { trackingKey: legacyPidSessionTrackingKey(124), startedBy: 'daemon' as const, happySessionId: 'late-report', pid: 124 };
    const current: ConnectedServiceAuthGroupSwitchState = { serviceId, groupId: 'pool', activeProfileId: 'B', generation: 2,
      credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb', policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2,
      members: [{ profileId: 'B', priority: 0, enabled: true, createdAtMs: 1 }],
      memberStatesByProfileId: new Map([['B', { quotaSnapshot: { capturedAtMs: 1_000, staleAfterMs: 60_000, effectiveRemainingPercent: 60 } }]]),
    };
    const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs: () => 1_000,
      loadState: async () => current,
      commitSwitch: async () => { throw new Error('A late report must not select another account'); },
      applyGeneration: async () => { throw new Error('The registered target is already adopted'); },
    });
    const sends: string[] = [];
    const resolveRegisteredRuntimeAuthFailureSource = async () => ({ serviceId, groupId: 'pool', profileId: 'B', generation: 2,
      credentialRevision: 'csr_bbbbbbbbbbbbbbbbbbbbbb' });
    const recover = async (input: Omit<Parameters<NonNullable<Parameters<typeof createDaemonControlApp>[0]['handleConnectedServiceRuntimeAuthFailure']>>[0], 'switchesThisTurn'> & { switchesThisTurn?: number }) =>
      await handleConnectedServiceRuntimeAuthFailureForSession({ ...input, getChildren: () => [tracked],
        switchCoordinator: coordinator, resolveRegisteredRuntimeAuthFailureSource,
        continueAfterRuntimeAuthSwitch: async ({ attemptId }) => { sends.push(attemptId); },
      });
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => 1_000, jitterMs: () => 0, recover });
    const app = createDaemonControlApp({ getChildren: () => [tracked], machineId: 'machine', controlToken: 'token',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {}, runtimeAuthRecoveryScheduler: scheduler,
      authorizeConnectedServiceRuntimeAuthFailure: input => authorizeConnectedServiceRuntimeAuthFailureSource({ ...input,
        getChildren: () => [tracked], resolveRegisteredRuntimeAuthFailureSource }),
      handleConnectedServiceRuntimeAuthFailure: recover,
    });
    const classification: ConnectedServiceRuntimeFailureClassification = { kind: 'usage_limit', limitCategory: 'usage_limit',
      quotaScope: 'account', serviceId, groupId: 'pool', profileId: 'A', groupGeneration,
      expectedCredentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', resetsAtMs: null,
      planType: null, rateLimits: null, source: 'structured_provider_error' };
    try {
      const response = await app.inject({ method: 'POST', url: '/connected-service-runtime-auth/failure',
        headers: { 'x-happier-daemon-token': 'token' },
        payload: { reportId: 'runtime-auth-report:late-report', sessionId: tracked.happySessionId, classification } });
      expect(response.json()).toMatchObject({ ok: true, result: { status: 'recovery_retry_scheduled' },
        recoveryReceipt: { reportId: 'runtime-auth-report:late-report', attemptId: expect.any(String) } });
      expect(scheduler.readForSession(tracked.happySessionId)).toEqual([expect.objectContaining({ status: 'waiting',
        lastSettledTransition: 'scheduled', nextRetryAtMs: 2_000 })]);
      expect(sends).toEqual([]);
      // Only the admitted scheduler retry can continue on the proven current target.
      await scheduler.wake({ sessionId: tracked.happySessionId, reason: 'manual' });
      expect(sends).toHaveLength(1);
      expect(scheduler.readForSession(tracked.happySessionId)[0]).toMatchObject({ status: 'resumed_awaiting_proof',
        pendingTargetProfileId: 'B', pendingTargetGeneration: 2 });
    } finally { scheduler.dispose(); await app.close(); }
  });
  it('retires a native-login report before arming any daemon recovery attempt', async () => {
    const tracked = { trackingKey: legacyPidSessionTrackingKey(224), startedBy: 'daemon' as const, pid: 224, happySessionId: 'native-login', spawnOptions: { directory: '/project' } };
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: Date.now,
      recover: async () => { throw new Error('Native login has no daemon Account attempt'); } });
    const app = createDaemonControlApp({ getChildren: () => [tracked], machineId: 'machine', controlToken: 'token',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {}, runtimeAuthRecoveryScheduler: scheduler,
      authorizeConnectedServiceRuntimeAuthFailure: input => authorizeConnectedServiceRuntimeAuthFailureSource({ ...input,
        getChildren: () => [tracked], resolveRegisteredRuntimeAuthFailureSource: async () => null }),
      handleConnectedServiceRuntimeAuthFailure: input => handleConnectedServiceRuntimeAuthFailureForSession({ ...input,
        getChildren: () => [tracked], switchCoordinator: null }),
    });
    try {
      const response = await app.inject({ method: 'POST', url: '/connected-service-runtime-auth/failure',
        headers: { 'x-happier-daemon-token': 'token' }, payload: { reportId: 'runtime-auth-report:native-login', sessionId: tracked.happySessionId,
          classification: { kind: 'usage_limit', serviceId: 'happier.agent.codex/openai-codex', profileId: null, groupId: null,
            quotaScope: 'account', resetsAtMs: null, planType: null, rateLimits: null, source: 'structured_provider_error' } } });
      expect(response.json()).toEqual({ ok: true, result: { status: 'not_applicable', reason: 'no_connected_service_binding' } });
      expect(scheduler.readForSession(tracked.happySessionId)).toEqual([]);
    } finally { scheduler.dispose(); await app.close(); }
  });
  it.each([
    { bothExhausted: false, hasReset: true },
    { bothExhausted: true, hasReset: true },
    { bothExhausted: true, hasReset: false },
  ])('publishes the pool wait before acknowledging an unattributed refusal ($bothExhausted, reset=$hasReset)', async ({ bothExhausted, hasReset }) => {
    const serviceId = 'happier.agent.codex/openai-codex';
    const tracked = { trackingKey: legacyPidSessionTrackingKey(223), startedBy: 'daemon' as const, pid: 223, happySessionId: 'provider-started-pool', spawnOptions: { directory: '/project' } };
    const sourceBinding = { serviceId, groupId: 'pool', profileId: 'primary', generation: 1,
      credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa' };
    const now = Date.now();
    const resetsAtMs = hasReset ? now + 60_000 : null;
    const projectionStarted = Promise.withResolvers<'projection'>();
    const homeCommitted = Promise.withResolvers<void>();
    let state: ConnectedServiceAuthGroupSwitchState = { serviceId, groupId: 'pool', activeProfileId: 'primary',
      generation: 1, runtimeStateRevision: 0,
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority', autoSwitch: true },
      members: [{ profileId: 'primary', priority: 1, createdAtMs: 1, enabled: true },
        { profileId: 'backup', priority: 2, createdAtMs: 2, enabled: true }],
      memberStatesByProfileId: new Map((bothExhausted ? ['primary', 'backup'] : ['primary']).map(id => [id, hasReset
        ? { exhaustedUntilMs: resetsAtMs }
        : { quotaSnapshot: { capturedAtMs: now, staleAfterMs: 60_000, effectiveRemainingPercent: 0, exhausted: true } }])),
    };
    const observedMembers: Array<string | null | undefined> = [];
    const applied: Array<string | null> = [];
    // Home group storage/CAS and Session generation application are genuine boundaries.
    const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({ leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(),
      nowMs: Date.now, loadState: async () => state,
      recordObservedFailureState: async input => { observedMembers.push(input.observedProfileId); },
      commitSwitch: async ({ toProfileId }) => (state = { ...state, activeProfileId: toProfileId, generation: 2 }),
      applyGeneration: async input => { applied.push(input.activeProfileId); return { ok: true, mode: 'hot_apply' }; },
    });
    const authorize = (input: { sessionId: string; classification: ConnectedServiceRuntimeFailureClassification | null }) =>
      authorizeConnectedServiceRuntimeAuthFailureSource({ ...input, getChildren: () => [tracked],
        resolveRegisteredRuntimeAuthFailureSource: async () => sourceBinding });
    const recover = async (input: Parameters<typeof handleConnectedServiceRuntimeAuthFailureForSession>[0]) =>
      await handleConnectedServiceRuntimeAuthFailureForSession(input);
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: Date.now, jitterMs: () => 0,
      recover: async input => recover({ ...input, getChildren: () => [tracked], switchCoordinator: coordinator,
        resolveRegisteredRuntimeAuthFailureSource: async () => sourceBinding }) });
    const app = createDaemonControlApp({ getChildren: () => [tracked], machineId: 'machine', controlToken: 'token',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {}, runtimeAuthRecoveryScheduler: scheduler,
      authorizeConnectedServiceRuntimeAuthFailure: authorize,
      commitRuntimeAuthUsageLimitWait: async intent => {
        expect(intent).toMatchObject({ status: 'waiting', nextRetryAtMs: resetsAtMs });
        projectionStarted.resolve('projection');
        await homeCommitted.promise;
      },
      handleConnectedServiceRuntimeAuthFailure: input => recover({ ...input, getChildren: () => [tracked], switchCoordinator: coordinator }),
    });
    try {
      const report = app.inject({ method: 'POST', url: '/connected-service-runtime-auth/failure',
        headers: { 'x-happier-daemon-token': 'token' }, payload: { reportId: 'runtime-auth-report:provider-goal',
          sessionId: tracked.happySessionId, classification: { kind: 'usage_limit', serviceId, profileId: null, groupId: null,
            quotaScope: 'account', resetsAtMs: null, planType: null, rateLimits: null, source: 'structured_provider_error' } } });
      if (bothExhausted) {
        expect(await Promise.race([projectionStarted.promise, report.then(() => 'response')])).toBe('projection');
      }
      homeCommitted.resolve();
      const response = await report;
      expect(response.statusCode).toBe(200);
      if (bothExhausted) {
        expect(response.json()).toMatchObject({ ok: true, recoveryReceipt: { reportId: 'runtime-auth-report:provider-goal' } });
        expect(state.activeProfileId).toBe('primary');
        expect(applied).toEqual([]);
        expect(scheduler.readForSession(tracked.happySessionId)[0]).toMatchObject({ status: 'waiting', nextRetryAtMs: resetsAtMs });
        return;
      }
      expect(response.json()).toMatchObject({ ok: true, result: { status: 'switch_attempted', result: { status: 'switched' } },
        recoveryReceipt: { reportId: 'runtime-auth-report:provider-goal' } });
      expect(state.activeProfileId).toBe('backup');
      expect(observedMembers.every(member => member === null)).toBe(true);
      expect(applied).toEqual(['backup']);
      expect(scheduler.readForSession(tracked.happySessionId)).toEqual([expect.objectContaining({
        profileId: null, classification: expect.objectContaining({ profileId: null, groupId: 'pool' }),
      })]);
    } finally { homeCommitted.resolve(); scheduler.dispose(); await app.close(); }
  });
  it('resolves group continuation policy after evidence-only Session failure receives its current binding', async () => {
    const serviceId = 'happier.agent.claude/claude-subscription';
    const tracked = { trackingKey: legacyPidSessionTrackingKey(222), startedBy: 'daemon' as const, pid: 222, happySessionId: 'evidence-session', spawnOptions: { directory: '/project' } };
    const registry = new ConnectedServiceRuntimeRegistry();
    registry.registerTarget({ pid: tracked.pid, sessionId: tracked.happySessionId, agentId: 'claude',
      connectedServicesBindingsRaw: { v: 2, bindingsByServiceId: { [serviceId]: { source: 'connected', selection: 'group', groupId: 'current-pool' } } },
      connectedServiceSelectionsEnv: { [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{ kind: 'group', serviceId,
        groupId: 'current-pool', activeProfileId: 'current-member', fallbackProfileId: 'old', generation: 7,
        credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS' }]) } });
    const unexpectedGroupEffect = async (): Promise<never> => { throw new Error('Capacity must not switch Accounts'); };
    const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({ leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(),
      nowMs: () => 1_000, loadState: unexpectedGroupEffect, commitSwitch: unexpectedGroupEffect, applyGeneration: unexpectedGroupEffect });
    const app = createDaemonControlApp({ getChildren: () => [tracked], machineId: 'machine', controlToken: 'token',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {},
      authorizeConnectedServiceRuntimeAuthFailure: input => authorizeConnectedServiceRuntimeAuthFailureSource({ ...input, getChildren: () => [tracked],
        resolveRegisteredRuntimeAuthFailureSource: async () => readConnectedServiceRuntimeAuthFailureSourceBinding(registry.getBySessionId(tracked.happySessionId)!, serviceId) }),
      resolveConnectedServiceRuntimeAuthResumePromptMode: ({ classification, explicit }) => resolveRoutedUsageLimitRecoveryResumePromptMode({ explicit,
        accountSettings: { resumePromptMode: 'standard' },
        loadGroupPolicy: async () => classification.groupId === 'current-pool' ? { resumePromptMode: 'off' } : null }),
      handleConnectedServiceRuntimeAuthFailure: input => handleConnectedServiceRuntimeAuthFailure({ ...input,
        selection: registry.getBySessionId(tracked.happySessionId)!.connectedServiceSelections[0]!, switchCoordinator: coordinator }),
    });
    try {
      const response = await app.inject({ method: 'POST', url: '/connected-service-runtime-auth/failure',
        headers: { 'x-happier-daemon-token': 'token' }, payload: { sessionId: tracked.happySessionId,
          classification: { kind: 'capacity', serviceId, profileId: null, groupId: null, limitCategory: 'capacity', quotaScope: 'provider',
            resetsAtMs: null, planType: null, rateLimits: null, source: 'structured_provider_error' } } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ ok: true, resumePromptMode: 'off' });
    } finally { await app.close(); }
  });
  it('arms the exact token-qualified profile quota attempt through the registered failure route', async () => {
    const nowMs = Date.now();
    const resetAtMs = nowMs + 60_000;
    const unexpectedGroupEffect = async (): Promise<never> => { throw new Error('Unexpected group recovery effect'); };
    const switchCoordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs: () => nowMs,
      loadState: unexpectedGroupEffect,
      commitSwitch: unexpectedGroupEffect, applyGeneration: unexpectedGroupEffect,
    });
    const recover = async (input: Readonly<{ sessionId: string; classification: ConnectedServiceRuntimeFailureClassification; switchesThisTurn?: number }>) =>
      await handleConnectedServiceRuntimeAuthFailure({ ...input,
        selection: { kind: 'profile', serviceId: input.classification.serviceId, profileId: 'primary' },
        switchCoordinator,
      });
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => nowMs, jitterMs: () => 0, recover });
    const app = createDaemonControlApp({
      getChildren: () => [], machineId: 'machine', stopSession: async () => ({ status: 'not_found' as const }),
      spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {}, controlToken: 'token',
      runtimeAuthRecoveryScheduler: scheduler, handleConnectedServiceRuntimeAuthFailure: recover,
    });
    try {
      const response = await app.inject({ method: 'POST', url: '/connected-service-runtime-auth/failure',
        headers: { 'x-happier-daemon-token': 'token' }, payload: {
          reportId: 'runtime-auth-report:qualified-profile-quota', sessionId: 'qualified-profile-quota',
          classification: { kind: 'usage_limit', serviceId: 'happier.agent.codex/openai-codex',
            profileId: 'primary', groupId: null, quotaScope: 'account', resetsAtMs: resetAtMs,
            sourceProviderAccountId: 'same-provider-account', failingAccessTokenFingerprint: 'quota-token-fingerprint',
            expectedCredentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', planType: null, rateLimits: null,
            source: 'structured_provider_error' },
        } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ ok: true, recoveryReceipt: {
        attemptId: 'runtime-auth-attempt:qualified-profile-quota',
      } });
      expect(scheduler.readForSession('qualified-profile-quota')).toEqual([
        expect.objectContaining({ status: 'waiting', nextRetryAtMs: resetAtMs, attemptCount: 1,
          attemptId: 'runtime-auth-attempt:qualified-profile-quota', classification: expect.objectContaining({
            failingAccessTokenFingerprint: 'quota-token-fingerprint',
          }) }),
      ]);
    } finally { scheduler.dispose(); await app.close(); }
  });
});
