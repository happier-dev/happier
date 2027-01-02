import '../../../../../ui/sources/dev/vitestSetup';
import { isHostWrittenInput } from '@happier-dev/session-core/messages';
import { join } from 'node:path';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol';
import { createDaemonControlApp } from '@/daemon/controlServer';
import type { TrackedSession } from '@/daemon/types';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { authorizeConnectedServiceRuntimeAuthFailureSource, buildRuntimeGroupSwitchContinuation, handleConnectedServiceRuntimeAuthFailureForSession } from '../runtimeAuth/handleConnectedServiceRuntimeAuthFailureForSession';
import { createRecoveryIntentFileStore } from '../recoveryScheduler/recoveryIntentFileStore';
import type { RuntimeAuthRecoveryIntent } from '../runtimeAuth/RuntimeAuthRecoveryScheduler';
import { ConnectedServiceAuthGroupSwitchCoordinator, InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry, type ConnectedServiceAuthGroupSwitchState } from '../accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '../accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { buildConnectedServiceAuthGroupObservedFailureMemberState } from '../accountGroups/runtimeState/buildConnectedServiceAuthGroupObservedFailureMemberState';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deriveSessionInputActionRequestAttributionV1, readAccountChangeRefusalV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { CallerInputConstraintsV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { AgentPermissionIntentV1 } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { buildTrustedHostSessionInputAdmissionV1, projectSettledSessionInputMeta, readSessionInputAuthority, readSessionInputRequest, SessionInputAdmissionReceiptV1Schema, settleSessionInputRequest } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { createPendingMessageFixture } from '../../../../../ui/sources/dev/testkit/fixtures/transcriptFixtures';
import { pendingMessageAsUserText } from '../../../../../ui/sources/components/sessions/pending/pendingMessageUserText';
import { prepareUserTextMessageBody } from '../../../../../ui/sources/components/sessions/transcript/messageDisplayText';
import type { SessionMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { configuration } from '@/configuration';
import { installDaemonMachineAdmissionTransport } from '@/daemon/machineAdmissionTransport';
import type { CliActionMachineAdmissionTransport } from '@/session/actions/createCliActionExecutorFromCredentials';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { ConnectedServiceBindingsV2, SessionRuntimeIssueV1, SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import { buildUsageLimitIssueFingerprint } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { answerLatestTurnInputsRead, createLatestTurnProjectionFixture, createTurnFailureMarkerFixture, createTurnInputFixture } from '@/testkit/backends/latestTurnInputs';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { continueAccountQualifiedSessionAfterUsageLimitReset, continueSessionAfterUsageLimitReset, continueSingleAccountUsageLimitReset } from './continueSessionAfterUsageLimitReset';
import { ConnectedServiceRuntimeRegistry } from '../runtimeRegistry/registry';
import { createSessionConnectedServiceRuntimeAuthRefreshHandler } from '../sessionRuntimeAuthRefresh';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY } from '../connectedServiceChildEnvironment';
import { readQualifiedConnectedAccountCredentialIdentity, readQualifiedConnectedAccountCredentialMaterial } from '../qualifiedConnectedAccountEstablishedRuntimeOwner';
import { reportConnectedServiceRuntimeAuthFailureToDaemon } from '../runtimeAuth/reportConnectedServiceRuntimeAuthFailureToDaemon';
import { classifySelectedConnectedServiceRuntimeFailure, sanitizeConnectedServiceRuntimeFailureClassification } from '../runtimeAuth/sanitizeConnectedServiceRuntimeFailureClassification';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import type { AgentSessionRuntime, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { createClaudeRuntimeAuthIdentity } from '../../../../../../packages/plugins/claude/src/agent/auth/services/runtime/requestIdentity';
import { classifyClaudeConnectedServiceRuntimeAuthFailure } from '../../../../../../packages/plugins/claude/src/agent/auth/services/runtime/failure';
import { createPiAgentRuntime } from '../../../../../../packages/plugins/pi/src/agent/runtime/engine';
import { hostBoundaries } from '../../../../../../packages/plugins/pi/src/agent/runtime/nativeProcess.test-support';
import { PI_OPENAI_CODEX_REQUEST_AUTH_PURPOSE_ID } from '../../../../../../packages/plugins/pi/src/agent/auth/services/requestAuth/purposes';
import { PI_REQUEST_AUTH_CAPABILITY_PATH_ENV } from '../../../../../../packages/plugins/pi/src/agent/auth/services/requestAuth';
import type { ConnectedServiceRuntimeFailureClassification } from '../runtimeAuth/types';
import { createConnectedServiceContinuationMessageDispatcher } from './createConnectedServiceContinuationMessageDispatcher';
import { RuntimeAuthRecoveryScheduler } from '../runtimeAuth/RuntimeAuthRecoveryScheduler';
import { buildRuntimeAuthUsageLimitRecoveryProjection } from '../runtimeAuth/projection/connectedServiceRuntimeAuthRecoveryUsageLimitMetadata';
import { resolveRoutedUsageLimitRecoveryResumePromptMode } from '@/session/usageLimitRecoveryControls/resolveRoutedUsageLimitRecoveryResumePromptMode';
import { createConnectedServiceContinuationHandler, resolveConnectedServiceContinuationInterruptionForSwitch } from './switchRecovery';
import { USAGE_LIMIT_CONTINUATION_RESUME_PROMPT } from './continuationResumePrompt';

// HTTP is the process boundary. Keep issue validation, continuation identity,
// Session authoring, envelopes and ordinary Pending transport real.
const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
vi.mock('axios', async importOriginal => {
  const axios = await importOriginal<typeof import('axios')>();
  return { ...axios, default: Object.assign(axios.default, http) };
});

const sessionId = 'c123456789012345678901234';
const serviceId = 'happier.agent.claude/claude-subscription';
const ownerAccountId = 'owner-account';
const homeId = 'srv_continuation_home';
const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: ownerAccountId })).toString('base64url')}.sig`, encryption: null };
const issue: SessionRuntimeIssueV1 = {
  v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit',
  agentId: 'claude', agentTurnId: 'interrupted-turn', occurredAt: 100,
  usageLimit: { v: 1, resetAtMs: 200, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait',
    connectedService: { serviceId, profileId: 'account-1', groupId: null } },
};
const recovery: SessionUsageLimitRecoveryV1 = {
  v: 1, status: 'waiting', issueFingerprint: 'recovery-attempt', runtimeAuthRecoveryAttemptId: 'recovery-attempt',
  armedAtMs: 110, resetAtMs: 200, nextCheckAtMs: 200, attemptCount: 0, maxAttempts: 3,
  lastProbeError: null, resumePromptMode: 'standard',
  selectedAuth: { kind: 'profile', serviceId, profileId: 'account-1' },
};

const postedModes = () => http.post.mock.calls.map(([, body]) => body.deliveryMode);

function storedInput(accountId: string | null, seq = 4, stored: Partial<SessionMessageV1> = {}) {
  return createTurnInputFixture({ seq, ...(accountId ? { inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount', actorAccountId: accountId,
      sessionRelationship: accountId === ownerAccountId ? 'owner' : 'sharedEditor' } } : {}), ...stored });
}

function fixture(overrides: Partial<RawSessionRecord> = {}, turnInputs: readonly ReturnType<typeof storedInput>[] = [storedInput(ownerAccountId)]) {
  const selectedAuth = { ...recovery.selectedAuth, retiredSelectionField: true };
  const fixtureRecovery: SessionUsageLimitRecoveryV1 = { ...recovery, selectedAuth };
  const metadata = {
    machineId: 'this-machine',
    connectedServices: { v: 2, retiredBindingsField: true, bindingsByServiceId: {
      [serviceId]: { source: 'connected', selection: 'profile', profileId: 'account-1', retiredBindingField: true },
    } },
    sessionUsageLimitRecoveryV1: { ...fixtureRecovery, retiredRecoveryField: true },
  };
  const rawSession = createSessionRecordFixture({
    id: sessionId, active: true, encryptionMode: 'plain', metadata: JSON.stringify(metadata),
    latestTurnId: 'canonical-failed-turn', latestTurnStatus: 'failed', lastRuntimeIssue: issue,
    ...overrides,
  });
  http.get.mockImplementation(async (url: string) => {
    const turnRead = answerLatestTurnInputsRead(url, sessionId, rawSession.latestTurnId!, turnInputs);
    if (turnRead) return turnRead;
    if (url.endsWith(`/v1/sessions/${sessionId}/turns?turnIds=${rawSession.latestTurnId}`)) {
      return { status: 200, data: { v: 1, sessionId, updatedAt: 120, turns: [] } };
    }
    if (url.endsWith('/pending')) return { status: 200, data: { pending: [] } };
    if (url.includes('/messages/by-local-id/')) throw Object.assign(new Error('Not found'), { isAxiosError: true, response: { status: 404, data: { error: 'Message not found' } } });
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
    } };
    if (url.includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: rawSession } };
    throw new Error(`Unexpected read: ${url}`);
  });
  return { credentials, sessionId, rawSession, metadata, recovery, nowMs: 200, isCurrent: () => true };
}

describe('continueSessionAfterUsageLimitReset', () => {

  it.each(['stopped', 'predecessor', 'provider_capacity', 'newer_work', 'completed', 'cancelled', 'not_failed', 'archived', 'unknown_quota', 'exhausted_quota'] as const)(
    'keeps an adopted successor report under durable guarded admission (%s)', async projection => {
    const directory = await createTempDir('happier-adopted-report-');
    let now = 110;
    const input = fixture({ latestTurnId: 'interrupted-turn', latestTurnStatus: 'in_progress', lastRuntimeIssue: null,
      latestTurnStatusObservedAt: 100 });
    const revisionA = 'csr_aaaaaaaaaaaaaaaaaaaaaa';
    const revisionB = 'csr_bbbbbbbbbbbbbbbbbbbbbb';
    const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(123), startedBy: 'daemon', happySessionId: sessionId, pid: 123,
      activeTurnId: 'interrupted-turn', ...(projection === 'predecessor' ? { reattachedFromDiskMarker: true } : {}),
      spawnOptions: { directory, backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' }, connectedServices: {
        v: 2, bindingsByServiceId: { [serviceId]: { source: 'connected', selection: 'group', groupId: 'pool', profileId: 'A' } },
      } } };
    const classification: ConnectedServiceRuntimeFailureClassification = { kind: projection === 'provider_capacity' ? 'capacity' : 'plan',
      limitCategory: projection === 'provider_capacity' ? 'capacity' : 'plan_invalid',
      quotaScope: projection === 'provider_capacity' ? 'provider' : 'account', providerLimitId: 'fixture-plan',
      serviceId, groupId: 'pool', profileId: 'A', groupGeneration: 1,
      expectedCredentialRevision: projection === 'predecessor' ? null : revisionA,
      resetsAtMs: 604_800_000, planType: null, rateLimits: null, source: 'structured_provider_error' };
    let runtime = { serviceId, groupId: 'pool', profileId: 'A', generation: 1, credentialRevision: revisionA };
    let state: ConnectedServiceAuthGroupSwitchState = { serviceId, groupId: 'pool', activeProfileId: 'A', generation: 1,
      credentialRevision: revisionA, runtimeStateRevision: 0,
      policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, autoSwitch: true, strategy: 'priority', softSwitchRemainingPercent: 15 },
      members: ['A', 'B'].map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
      memberStatesByProfileId: new Map(['A', 'B'].map(profileId => [profileId, {
        quotaSnapshot: { capturedAtMs: now, staleAfterMs: 60_000, effectiveRemainingPercent: profileId === 'A' ? 10 : 80 },
      }])) };
    let commits = 0;
    const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
      leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(), nowMs: () => now,
      loadState: async () => state,
      commitSwitch: async value => { commits++; state = { ...state, activeProfileId: value.toProfileId,
        generation: state.generation + 1, credentialRevision: revisionB }; return state; },
      // Home CAS, provider apply and Home member-state persistence are system boundaries.
      applyGeneration: async value => { runtime = { ...runtime, profileId: value.activeProfileId!, generation: value.generation, credentialRevision: revisionB };
        return { ok: true, mode: 'hot_apply' }; },
      recordObservedFailureState: async value => {
        const memberStatesByProfileId = new Map(state.memberStatesByProfileId);
        const profileId = value.observedProfileId!;
        const existing = memberStatesByProfileId.get(profileId) ?? {};
        const observed = buildConnectedServiceAuthGroupObservedFailureMemberState({ existing, reason: value.reason,
          limitCategory: value.limitCategory, quotaScope: value.quotaScope, providerLimitId: value.providerLimitId,
          retryAtMs: value.resetsAtMs ?? null, cooldownMs: state.policy.cooldownMs,
          autoDisablePlanInvalidAccounts: state.policy.autoDisablePlanInvalidAccounts, planType: value.planType, observedAtMs: now });
        memberStatesByProfileId.set(profileId, { ...existing, ...observed });
        state = { ...state, memberStatesByProfileId };
      },
    });
    const consumed = new Set<string>();
    const sends: string[] = [];
    http.post.mockImplementation(async (_url: string, body: { localId: string }) => {
      sends.push(body.localId); const didWrite = !consumed.has(body.localId); consumed.add(body.localId);
      return { status: 200, data: { didWrite, terminal: false } };
    });
    let scheduler: RuntimeAuthRecoveryScheduler;
    const run = async (value: Parameters<NonNullable<Parameters<typeof createDaemonControlApp>[0]['handleConnectedServiceRuntimeAuthFailure']>>[0] & { recoveryInvocationSource?: 'scheduler_retry' }) => {
      const intent = scheduler.readForSession(sessionId)[0];
      return await handleConnectedServiceRuntimeAuthFailureForSession({ ...value, getChildren: () => [tracked],
        switchCoordinator: coordinator, resolveRegisteredRuntimeAuthFailureSource: async () => runtime,
        resolveCurrentRuntimeAuthFailureSource: async () => runtime,
        continueAfterRuntimeAuthSwitch: createConnectedServiceContinuationHandler({ credentials,
          interruptedOriginId: value.interruptedOriginId, resumePromptMode: 'standard', resolveInterruption: () => 'provider_failed_turn',
          ...(intent ? { runtimeAuthRecovery: { armedAtMs: intent.armedAtMs,
            isCurrent: () => scheduler.readForSession(sessionId).some(current => current.attemptId === value.interruptedOriginId
              && ['waiting', 'checking', 'resumed_awaiting_proof'].includes(current.status)),
            readActiveTurnId: () => tracked.activeTurnId ?? null } } : {}),
        }),
      });
    };
    const createScheduler = () => new RuntimeAuthRecoveryScheduler({ nowMs: () => now, jitterMs: () => 0,
      durableStore: createRecoveryIntentFileStore<RuntimeAuthRecoveryIntent>(join(directory, 'recoveries.json')),
      recover: value => run({ ...value, switchesThisTurn: value.switchesThisTurn ?? 0 }) });
    scheduler = createScheduler();
    const createApp = () => createDaemonControlApp({ getChildren: () => [tracked], machineId: 'machine', controlToken: 'token',
      stopSession: async () => ({ status: 'not_found' }), spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
      requestShutdown: () => {}, onHappySessionWebhook: () => {}, runtimeAuthRecoveryScheduler: scheduler,
      authorizeConnectedServiceRuntimeAuthFailure: value => authorizeConnectedServiceRuntimeAuthFailureSource({ ...value,
        getChildren: () => [tracked], resolveRegisteredRuntimeAuthFailureSource: async () => runtime,
        resolveCurrentRuntimeAuthFailureSource: async () => runtime }), handleConnectedServiceRuntimeAuthFailure: run });
    let app = createApp();
    const report = (reportId = 'adopted-A-report') => app.inject({ method: 'POST', url: '/connected-service-runtime-auth/failure',
      headers: { 'x-happier-daemon-token': 'token' }, payload: { sessionId, classification, reportId } });
    try {
      expect(await coordinator.switchBeforeTurn({ sessionId, serviceId, groupId: 'pool', reason: 'soft_threshold', observedProfileId: 'A' }))
        .toMatchObject({ status: 'switched', activeProfileId: 'B', generation: 2 });
      expect(input.rawSession.latestTurnStatus).toBe('in_progress');
      tracked.activeTurnId = projection === 'newer_work' ? 'new-user-turn' : 'interrupted-turn';
      const read = http.get.getMockImplementation()!;
      http.get.mockImplementation(async (url: string) => url.includes(`/v2/sessions/${sessionId}`)
        ? { status: 200, data: { session: { ...input.rawSession,
          latestTurnStatus: projection === 'not_failed' ? 'in_progress' : projection === 'completed' || projection === 'cancelled' ? projection : 'failed',
          latestTurnStatusObservedAt: projection === 'completed' || projection === 'cancelled' ? now + 1 : 100,
          archivedAt: projection === 'archived' ? now : null,
          lastRuntimeIssue: ['completed', 'cancelled', 'not_failed'].includes(projection) ? null : issue } } } : read(url));
      if (projection === 'unknown_quota' || projection === 'exhausted_quota') state = { ...state,
        memberStatesByProfileId: new Map([...state.memberStatesByProfileId, ['B', projection === 'unknown_quota' ? {} : {
          quotaSnapshot: { capturedAtMs: now, staleAfterMs: 60_000, effectiveRemainingPercent: 0,
            meters: [{ meterId: 'weekly', limitCategory: 'usage_limit', remainingPct: 0, resetAtMs: 180_000, providerLimitId: null }] },
        }]]) };
      const [response, duplicate] = await Promise.all([report(), report()]);
      expect(response.statusCode).toBe(200); expect(duplicate.json()).toEqual(response.json());
      expect(response.json()).toMatchObject({ ok: true, result: { status: 'recovery_retry_scheduled' },
        recoveryReceipt: { reportId: 'adopted-A-report', attemptId: expect.any(String) } });
      const initial = scheduler.readForSession(sessionId)[0]!;
      expect(initial).toMatchObject({ status: 'waiting', lastSettledTransition: 'scheduled',
        classification: { kind: classification.kind, serviceId, profileId: 'A', groupId: 'pool', groupGeneration: 1,
          resetsAtMs: classification.resetsAtMs, limitCategory: classification.limitCategory, quotaScope: classification.quotaScope } });
      expect(initial.classification.expectedCredentialRevision ?? null).toBe(classification.expectedCredentialRevision);
      expect(initial.nextRetryAtMs).toBe(1_110); expect(sends).toEqual([]);
      now = initial.nextRetryAtMs!; await scheduler.wake({ sessionId, reason: 'timer' });
      if (projection === 'unknown_quota' || projection === 'exhausted_quota') {
        const wait = scheduler.readForSession(sessionId)[0]!;
        expect(wait.status).toBe('waiting'); expect(sends).toEqual([]);
        expect(wait.lastError).toBe(projection === 'unknown_quota' ? 'quota_proof_unavailable' : 'no_eligible_member');
        expect(wait.nextRetryAtMs).toBe(projection === 'unknown_quota' ? now + 30_000 : 180_000);
        now = wait.nextRetryAtMs!; state = { ...state, memberStatesByProfileId: new Map([...state.memberStatesByProfileId,
          ['B', { quotaSnapshot: { capturedAtMs: now, staleAfterMs: 60_000, effectiveRemainingPercent: 80 } }]]) };
        await scheduler.wake({ sessionId, reason: 'timer' });
      }
      const shouldSend = !['newer_work', 'completed', 'cancelled', 'not_failed', 'archived'].includes(projection);
      expect(consumed.size).toBe(shouldSend ? 1 : 0);
      expect(state.memberStatesByProfileId.get('A')?.lastFailureKind).toBe(projection === 'provider_capacity' ? undefined : 'plan');
      expect(state.memberStatesByProfileId.get('B')?.lastFailureKind).toBeUndefined();
      const firstSends = sends.length;
      scheduler.dispose(); scheduler = createScheduler(); scheduler.hydratePassive(); await app.close(); app = createApp();
      await report(); expect(scheduler.readForSession(sessionId)[0]!.attemptId).toBe(initial.attemptId);
      await scheduler.wake({ sessionId, reason: 'manual' }); expect(consumed.size).toBe(shouldSend ? 1 : 0);
      if (shouldSend) {
        expect(scheduler.readForSession(sessionId)[0]).toMatchObject({ status: 'resumed_awaiting_proof',
          pendingTargetProfileId: 'B', pendingTargetGeneration: 2, pendingTargetCredentialRevision: revisionB });
        expect(new Set(sends).size).toBe(1); expect(sends.length).toBeGreaterThanOrEqual(firstSends);
        expect(await scheduler.markProviderOutcomeProofByIdentity({ sessionId, serviceId, groupId: 'pool', profileId: 'A',
          groupGeneration: 1, credentialRevision: revisionA, proofKind: 'provider_activity', observedAtMs: now })).toEqual([]);
        await scheduler.markProviderOutcomeProofByIdentity({ sessionId, serviceId, groupId: 'pool', profileId: 'B',
          groupGeneration: 2, credentialRevision: revisionB, proofKind: 'provider_activity', observedAtMs: now });
        expect(scheduler.readForSession(sessionId)[0]!.status).toBe('recovered');
        const settledSends = sends.length; await app.close(); app = createApp(); await report();
        await scheduler.wake({ sessionId, reason: 'manual' });
        expect(scheduler.readForSession(sessionId)[0]!.status).toBe('recovered'); expect(sends.length).toBe(settledSends);
        if (projection === 'stopped') {
          tracked.activeTurnId = 'next-interrupted-turn';
          const failedAtMs = now;
          const currentRead = http.get.getMockImplementation()!;
          http.get.mockImplementation(async (url: string) => url.includes(`/v2/sessions/${sessionId}`)
            ? { status: 200, data: { session: { ...input.rawSession, latestTurnId: tracked.activeTurnId,
              latestTurnStatus: 'failed', latestTurnStatusObservedAt: failedAtMs,
              lastRuntimeIssue: { ...issue, agentTurnId: tracked.activeTurnId, occurredAt: failedAtMs } } } }
            : currentRead(url));
          const fresh = await report('next-adopted-A-report');
          expect(fresh.json()).toMatchObject({ ok: true, result: { status: 'recovery_retry_scheduled' } });
          const next = scheduler.readForSession(sessionId)[0]!;
          expect(next.attemptId).not.toBe(initial.attemptId); expect(next.status).toBe('waiting');
          now = next.nextRetryAtMs!; await scheduler.wake({ sessionId, reason: 'timer' });
          expect(consumed.size).toBe(2);
        }
      }
      expect(commits).toBe(1);
    } finally { scheduler.dispose(); await app.close(); await removeTempDir(directory); }
  });

  it('reads the policy after a deferred account switch before sending its continuation', async () => {
    fixture();
    const read = http.get.getMockImplementation()!;
    let policyAvailable = false;
    let resumePromptMode: 'off' | 'standard' = 'off';
    http.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/continuation-policy')) {
        if (!policyAvailable) throw new Error('Home policy unavailable');
        return { data: { resumePromptMode } };
      }
      return read(url);
    });
    const options = { credentials, interruptedOriginId: 'interrupted-turn', resumePromptMode: 'standard' as const,
      resolveInterruption: () => 'provider_failed_turn' as const,
      resolveResumePromptMode: () => resolveRoutedUsageLimitRecoveryResumePromptMode({
        loadGroupPolicy: async () => (await http.get('/continuation-policy')).data,
      }),
    };
    const continueAfterSwitch = createConnectedServiceContinuationHandler(options);
    const switched = { sessionId, attemptId: 'deferred-switch', action: 'restart_requested' as const };
    await expect(continueAfterSwitch(switched)).rejects.toThrow('Home policy unavailable');
    expect(http.post).not.toHaveBeenCalled();
    policyAvailable = true;
    await continueAfterSwitch(switched);
    expect(http.post.mock.lastCall?.[1]).toMatchObject({ deliveryMode: 'queued_user_input_only' });
    resumePromptMode = 'standard';
    await continueAfterSwitch(switched);
    expect(http.post.mock.lastCall?.[1]).toMatchObject({ deliveryMode: 'continuation_if_no_queued_user_input' });
  });
  it.each([
    { observedAt: 90, ownMessage: true }, { observedAt: 150, ownMessage: true },
    // A background Run or a goal: only the row that closes the turn says whom it worked for, and it is late too.
    { observedAt: 90, ownMessage: false },
  ])('retains recovery until the same failed turn projects (observedAt=$observedAt, own message=$ownMessage)', async ({ observedAt, ownMessage }) => {
    const input = fixture({ latestTurnId: 'interrupted-turn', latestTurnStatus: 'in_progress',
      latestTurnStatusObservedAt: observedAt, lastRuntimeIssue: null }, ownMessage ? undefined : []);
    const classification: ConnectedServiceRuntimeFailureClassification = { kind: 'usage_limit', serviceId, groupId: 'pool', profileId: 'A',
      resetsAtMs: null, planType: null, rateLimits: null, source: 'structured_provider_error' };
    const dispatcher = createConnectedServiceContinuationMessageDispatcher({ credentials });
    const consumedIds = new Set<string>();
    // The server retains local-ID dedupe after a Pending row is consumed.
    http.post.mockImplementation(async (_url: string, body: { localId: string }) => {
      const didWrite = !consumedIds.has(body.localId);
      consumedIds.add(body.localId);
      return { status: 200, data: { didWrite, terminal: false } };
    });
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => 110,
      recover: async ({ interruptedOriginId }) => {
          await dispatcher.enqueueInterruptedOriginContinuation({ sessionId, attemptId: 'switch-B', interruptedOriginId: interruptedOriginId ?? 'durable-recovery-A',
            interruption: 'provider_failed_turn', resumePromptMode: 'standard',
            runtimeAuthRecovery: { armedAtMs: 110, isCurrent: () => true, readActiveTurnId: () => 'interrupted-turn' } });
        return { status: 'switch_attempted', result: { status: 'observed_generation', activeProfileId: 'B', generation: 2 } };
      },
    });
    try {
      await scheduler.enqueueHandlerFailure({ sessionId, classification, switchesThisTurn: 0,
        error: Object.assign(new Error('endpoint unavailable'), { code: 'ECONNRESET' }) });
      await scheduler.wake({ sessionId, reason: 'manual' });
      expect(http.post).not.toHaveBeenCalled();
      expect(scheduler.readForSession(sessionId)[0]).toMatchObject({ status: 'waiting' });
      const read = http.get.getMockImplementation()!;
      http.get.mockImplementation(async (url: string) => {
        if (url.includes(`/v2/sessions/${sessionId}/messages/by-local-id/`) && !ownMessage) {
          return { status: 200, data: { message: createTurnFailureMarkerFixture('interrupted-turn') } };
        }
        return url.includes(`/v2/sessions/${sessionId}`)
          ? { status: 200, data: { session: { ...input.rawSession, latestTurnStatus: 'failed', latestTurnStatusObservedAt: 150, lastRuntimeIssue: issue } } }
          : read(url);
      });
      await scheduler.wake({ sessionId, reason: 'manual' });
      await scheduler.wake({ sessionId, reason: 'manual' });
      expect(consumedIds.size).toBe(1);
      expect(scheduler.readForSession(sessionId)[0]).toMatchObject({ status: 'resumed_awaiting_proof' });
    } finally { scheduler.dispose(); }
  });

  it.each([
    { status: 'in_progress', observedAt: 150, failureAt: 100, activeTurn: 'new-user-turn', admitted: false },
    { status: 'completed', observedAt: 150, failureAt: 100, activeTurn: null, admitted: false },
    { status: 'failed', observedAt: 150, failureAt: 150, activeTurn: null, admitted: false },
    { status: 'failed', observedAt: 100, failureAt: 100, activeTurn: 'new-user-turn', admitted: false },
    { status: 'failed', observedAt: 150, failureAt: 100, activeTurn: 'interrupted-turn', admitted: true },
  ] as const)('protects newer consumed user work ($status/$activeTurn)', async ({ status, observedAt, failureAt, activeTurn, admitted }) => {
    fixture({ latestTurnId: 'interrupted-turn', latestTurnStatus: status, latestTurnStatusObservedAt: observedAt,
      lastRuntimeIssue: { ...issue, occurredAt: failureAt } });
    const dispatcher = createConnectedServiceContinuationMessageDispatcher({ credentials });
    const result = await dispatcher.enqueueInterruptedOriginContinuation({ sessionId, attemptId: 'switch-B', interruptedOriginId: 'durable-recovery-A',
      interruption: 'provider_failed_turn', resumePromptMode: 'standard',
      runtimeAuthRecovery: { armedAtMs: 110, isCurrent: () => true, readActiveTurnId: () => activeTurn } });
    expect(result.status).toBe(admitted ? 'enqueued' : 'suppressed_newer_user_input');
    expect(http.post).toHaveBeenCalledTimes(admitted ? 1 : 0);
  });
  beforeEach(() => {
    vi.resetAllMocks();
    http.post.mockResolvedValue({ status: 200, data: { didWrite: true, terminal: false } });
  });

  it('resumes once at reset after Pi reports a terminal ChatGPT limit on one connected account', async () => {
    const directory = await createTempDir('happier-pi-single-account-reset-');
    const pi = hostBoundaries();
    const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
    const piServiceId = 'happier.agent.codex/openai-codex';
    const profileId = 'account-1';
    const credentialRevision = 'csr_0123456789ABCDEFGHJKMNPQRS';
    const localId = 'pi-request';
    const turnId = 'native-turn-accepted';
    pi.getBinding.mockImplementation(async purpose => purpose === PI_OPENAI_CODEX_REQUEST_AUTH_PURPOSE_ID
      ? { purpose, service, account: { service, accountId: profileId }, target: { kind: 'account', displayName: 'Primary' } } : null);

    const { rawSession } = fixture({ latestTurnId: turnId, latestTurnStatus: 'in_progress', lastRuntimeIssue: null },
      [createTurnInputFixture({ localId })]);
    const metadata = { machineId: 'this-machine', connectedServices: { v: 2, bindingsByServiceId: {
      [piServiceId]: { source: 'connected', selection: 'profile', profileId },
    } } };
    rawSession.metadata = JSON.stringify(metadata);
    let nowMs = Date.now();
    const scheduler: RuntimeAuthRecoveryScheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs,
      recover: async () => ({ status: 'not_group_selection' }),
      continueAfterUsageLimitReset: (intent, context) => continueSingleAccountUsageLimitReset({
        intent, ...context, credentials, machineId: 'this-machine', scheduler, nowMs: () => nowMs,
        readAccount: async () => ({ providerAccountId: null, credentialRevision }),
        readActiveBinding: () => undefined,
      }),
    });
    let runtime: AgentSessionRuntime | undefined;
    try {
      runtime = await createPiAgentRuntime().sessions.open({
        kind: 'create', sessionId, cwd: directory,
        launchEnvironment: { values: { PI_CODING_AGENT_DIR: directory,
          [PI_REQUEST_AUTH_CAPABILITY_PATH_ENV]: join(directory, 'capability.json') }, unset: [] },
        configuration: {
          mode: { value: null, updatedAtMs: 0 },
          model: { value: 'openai-codex/gpt-5.5', updatedAtMs: 1, selectionSource: 'explicit' },
          permissionIntent: { value: 'read-only', updatedAtMs: 0 }, options: {},
        },
      }, pi.context);
      const events: AgentSessionRuntimeEvent[] = [];
      runtime.watch(event => events.push(event));
      await expect(runtime.send({ inputIds: [localId], input: { text: 'Do the work' },
        delivery: { kind: 'newTurn', turnId } })).resolves.toMatchObject({ status: 'admitted' });

      // Replay Pi's native process records. The refusal is first visible at message_start.
      const refusal = { role: 'assistant', provider: 'openai-codex', model: 'gpt-5.5',
        stopReason: 'error', content: [],
        errorMessage: 'You have hit your ChatGPT usage limit (plus plan). Try again in ~3 min.' };
      await pi.emit({ type: 'agent_start' });
      await pi.emit({ type: 'turn_start' });
      await pi.emit({ type: 'message_start', message: refusal });
      await pi.emit({ type: 'message_end', message: refusal });
      await pi.emit({ type: 'turn_end', message: refusal, toolResults: [] });
      await pi.emit({ type: 'agent_end', messages: [refusal] });
      await pi.emit({ type: 'agent_settled' });
      const failure = events.find(event => event.kind === 'turn-failed');
      if (!failure) throw new Error('Expected the terminal Pi turn failure');
      expect(failure.turnId).toBe(turnId);
      const failedIssue = classifyPrimarySessionRuntimeIssue({ provider: 'pi', cause: 'session_error',
        error: failure.diagnostic, occurredAt: failure.emittedAtMs, agentTurnId: failure.agentTurnId });
      expect(failedIssue).toMatchObject({ code: 'usage_limit',
        usageLimit: { connectedService: { serviceId: piServiceId } } });
      const classified = classifySelectedConnectedServiceRuntimeFailure(failure.diagnostic,
        [{ kind: 'profile', serviceId: piServiceId, profileId, credentialRevision }], [piServiceId]);
      if (!classified || !classified.resetsAtMs) throw new Error('Expected the selected account reset');
      const resetAtMs = classified.resetsAtMs;
      nowMs = failure.emittedAtMs;
      rawSession.latestTurnStatus = 'failed';
      rawSession.lastRuntimeIssue = failedIssue;
      const classification = { ...classified, runtimeIssueFingerprint: buildUsageLimitIssueFingerprint(failedIssue) };
      await reportConnectedServiceRuntimeAuthFailureToDaemon({
        sessionId, classification, inputLocalId: localId,
        notify: async report => {
          const accepted = sanitizeConnectedServiceRuntimeFailureClassification(report.classification);
          if (!accepted) throw new Error('Expected the daemon to read the classified failure');
          await scheduler.beginClassifiedFailure({ sessionId, classification: accepted, reportId: report.reportId,
            inputLocalId: report.inputLocalId });
          const intent = scheduler.readForSession(sessionId)[0]!;
          await scheduler.settleResultByKey({ sessionId, serviceId: piServiceId, profileId, groupId: null,
            expectedAttemptId: intent.attemptId, classificationFailureKind: 'usage_limit', classificationResetsAtMs: resetAtMs,
            result: { status: 'recovery_action_required', action: { kind: 'profile_action_required', reason: 'usage_limit' } } });
          return { ok: true };
        },
      });
      const waiting = scheduler.readForSession(sessionId)[0]!;
      expect(waiting).toMatchObject({ status: 'waiting', nextRetryAtMs: expect.any(Number), lastError: 'awaiting_limit_reset' });
      rawSession.metadata = JSON.stringify({ ...metadata,
        sessionUsageLimitRecoveryV1: buildRuntimeAuthUsageLimitRecoveryProjection(waiting) });
      expect(http.post).not.toHaveBeenCalled();

      nowMs = waiting.nextRetryAtMs!;
      await scheduler.wake({ sessionId, reason: 'timer' });
      expect(scheduler.readForSession(sessionId)[0]?.status).toBe('resumed_awaiting_proof');
      expect(http.post).toHaveBeenCalledWith(expect.stringContaining(`/v2/sessions/${sessionId}/pending`),
        expect.objectContaining({ requestedAction: { v: 1, kind: 'send_now' } }), expect.anything());
      await scheduler.wake({ sessionId, reason: 'timer' });
      expect(http.post).toHaveBeenCalledOnce();
    } finally {
      scheduler.dispose();
      await runtime?.dispose();
      await removeTempDir(directory);
    }
  });

  it.each(['before acceptance', 'after acceptance'] as const)(
    'follows the same single account reset for an input refused %s', async refusal => {
    const beforeAcceptance = refusal === 'before acceptance';
    const { rawSession, metadata } = fixture(beforeAcceptance
      ? { latestTurnId: null, latestTurnStatus: null, lastRuntimeIssue: null }
      : { latestTurnId: 'interrupted-turn' });
    const originalLocalId = 'failed-input';
    const classification: ConnectedServiceRuntimeFailureClassification = {
      kind: 'usage_limit', limitCategory: 'usage_limit', serviceId, profileId: 'account-1', groupId: null,
      resetsAtMs: 200, retryAfterMs: null, quotaScope: 'account', providerLimitId: null,
      action: null, planType: null, rateLimits: null, source: 'structured_provider_error',
      sourceProviderAccountId: 'quota-subject',
      ...(beforeAcceptance
        ? { rejectedInput: { localId: originalLocalId, occurredAt: 100 } }
        : { runtimeIssueFingerprint: 'usage-limit:claude:interrupted-turn:100:200' }),
    };
    let now = 110;
    const scheduler: RuntimeAuthRecoveryScheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => now,
      recover: async () => ({ status: 'waiting' }),
      continueAfterUsageLimitReset: (intent, context) => continueSingleAccountUsageLimitReset({
        intent, ...context, credentials, machineId: 'this-machine', scheduler, nowMs: () => now,
        readAccount: async () => ({ providerAccountId: 'quota-subject', credentialRevision: null }),
        readActiveBinding: () => undefined,
      }),
    });
    try {
      await scheduler.beginClassifiedFailure({ sessionId, classification, inputLocalId: originalLocalId,
        reportId: 'failed-input:100', usageLimitContinuation: !beforeAcceptance });
      const intent = scheduler.readForSession(sessionId)[0]!;
      expect(intent.inputContinuations).toHaveLength(1);
      await scheduler.settleResultByKey({
        sessionId, serviceId, profileId: classification.profileId, groupId: null,
        expectedAttemptId: intent.attemptId, classificationFailureKind: 'usage_limit', classificationResetsAtMs: 200,
        result: { status: 'recovery_action_required', action: { kind: 'profile_action_required', reason: 'usage_limit' } },
      });
      Object.assign(metadata.sessionUsageLimitRecoveryV1, {
        issueFingerprint: classification.runtimeIssueFingerprint ?? intent.attemptId, runtimeAuthRecoveryAttemptId: intent.attemptId,
      });
      rawSession.metadata = JSON.stringify(metadata);
      http.patch.mockResolvedValue({ status: 200, data: { ok: true, didUpdate: true, requestedAction: { v: 1, kind: 'enqueue' } } });
      now = 250;
      await scheduler.wake({ sessionId, reason: 'timer' });
      if (beforeAcceptance) {
        expect(http.post).not.toHaveBeenCalled();
        expect(http.patch).toHaveBeenCalledWith(
          expect.stringContaining(`/v2/sessions/${sessionId}/pending/${originalLocalId}/action`),
          { expectedQuotaRefusalAtMs: 100, requestedAction: { v: 1, kind: 'enqueue' } }, expect.anything(),
        );
      } else {
        expect(http.post).toHaveBeenCalledOnce();
        expect(http.patch).not.toHaveBeenCalled();
      }
      const acceptedLocalId = beforeAcceptance ? originalLocalId : http.post.mock.calls[0]?.[1]?.localId;
      expect(acceptedLocalId).toEqual(expect.any(String));
      expect(scheduler.readForSession(sessionId)[0]).toMatchObject({ status: 'resumed_awaiting_proof',
        inputContinuations: [{ localId: acceptedLocalId }] });
    } finally { scheduler.dispose(); }
  });

  it.each([
    { lateByMs: 3_000, firstAnswer: 'cannot_check', resultStatus: 'not_group_selection' },
    { lateByMs: 20_000, firstAnswer: 'unavailable', resultStatus: 'recovery_action_required' },
  ] as const)('releases the same refused input once when the account frees late ($lateByMs ms)', async ({
    lateByMs, firstAnswer, resultStatus,
  }) => {
    const resetAtMs = 100_000;
    const localId = 'refused-input';
    const { rawSession, metadata } = fixture({ latestTurnId: null, latestTurnStatus: null, lastRuntimeIssue: null });
    let nowMs = resetAtMs - 2_000;
    const providerAttempts: number[] = [];
    const quotaChecks: number[] = [];
    const providerReadyAtMs = resetAtMs + 4 * lateByMs;
    const scheduler: RuntimeAuthRecoveryScheduler = new RuntimeAuthRecoveryScheduler({
      nowMs: () => nowMs,
      recover: async () => ({ status: 'not_group_selection' }),
      continueAfterUsageLimitReset: (intent, context) => continueSingleAccountUsageLimitReset({
        intent, ...context, credentials, machineId: 'this-machine', scheduler, nowMs: () => nowMs,
        readAccount: async () => ({ providerAccountId: 'quota-subject', credentialRevision: null }),
        readActiveBinding: () => undefined,
        checkAccount: async () => {
          quotaChecks.push(nowMs);
          if (quotaChecks.length === 1) return firstAnswer;
          return nowMs < providerReadyAtMs ? 'waiting' : 'ready';
        },
      }),
    });
    const reportRefusal = async (occurredAt: number) => {
      const classification: ConnectedServiceRuntimeFailureClassification = {
        kind: 'usage_limit', limitCategory: 'usage_limit', serviceId, profileId: 'account-1', groupId: null,
        resetsAtMs: resetAtMs, retryAfterMs: null, quotaScope: 'account', providerLimitId: 'five_hour',
        action: null, planType: null, rateLimits: null, source: 'structured_provider_error',
        sourceProviderAccountId: 'quota-subject', rejectedInput: { localId, occurredAt },
      };
      const attempt = await scheduler.beginClassifiedFailure({ sessionId, classification, inputLocalId: localId,
        reportId: `${localId}:${occurredAt}`, usageLimitContinuation: false });
      expect(attempt.status).toBe('scheduled');
      const waiting = await scheduler.settleResultByKey({ sessionId, serviceId, profileId: classification.profileId, groupId: null,
        expectedAttemptId: attempt.attemptId, classificationFailureKind: 'usage_limit', classificationResetsAtMs: resetAtMs,
        result: resultStatus === 'not_group_selection' ? { status: resultStatus }
          : { status: resultStatus, action: { kind: 'profile_action_required', reason: 'usage_limit' } },
      });
      if (!waiting) throw new Error('Expected the new refusal to schedule a quota wait');
      rawSession.metadata = JSON.stringify({ ...metadata,
        sessionUsageLimitRecoveryV1: buildRuntimeAuthUsageLimitRecoveryProjection(waiting),
      });
    };
    http.patch.mockImplementation(async () => {
      providerAttempts.push(nowMs);
      return { status: 200, data: { ok: true, didUpdate: true, requestedAction: { v: 1, kind: 'enqueue' } } };
    });
    try {
      await reportRefusal(nowMs);
      expect(scheduler.readForSession(sessionId)[0]?.nextRetryAtMs).toBe(resetAtMs);
      nowMs = resetAtMs;
      await scheduler.wake({ sessionId, reason: 'timer' });
      expect(providerAttempts).toEqual([resetAtMs]);

      nowMs = resetAtMs + lateByMs;
      await reportRefusal(nowMs);
      const nextLookAtMs = resetAtMs + 2 * lateByMs;
      expect(scheduler.readForSession(sessionId)[0]?.nextRetryAtMs).toBe(nextLookAtMs);
      const readInputContinuation = () => scheduler.readInputContinuation({
        sessionId, inputLocalId: localId, failureOccurredAt: resetAtMs + lateByMs, signal: AbortSignal.timeout(1_000),
      });
      await expect(readInputContinuation()).resolves.toEqual({ kind: 'waiting' });

      nowMs = nextLookAtMs;
      await scheduler.wake({ sessionId, reason: 'timer' });
      expect(providerAttempts).toEqual([resetAtMs]);
      expect(scheduler.readForSession(sessionId)[0]?.nextRetryAtMs).toBe(providerReadyAtMs);

      nowMs = providerReadyAtMs;
      await scheduler.wake({ sessionId, reason: 'timer' });
      await scheduler.wake({ sessionId, reason: 'timer' });
      await expect(readInputContinuation()).resolves.toEqual({ kind: 'continued', localId });
      expect(quotaChecks).toEqual([resetAtMs, nextLookAtMs, providerReadyAtMs]);
      expect(providerAttempts).toEqual([resetAtMs, providerReadyAtMs]);
      expect(http.patch).toHaveBeenLastCalledWith(
        expect.stringContaining(`/v2/sessions/${sessionId}/pending/${localId}/action`),
        { expectedQuotaRefusalAtMs: resetAtMs + lateByMs, requestedAction: { v: 1, kind: 'enqueue' } }, expect.anything(),
      );
      expect(http.post).not.toHaveBeenCalled();
    } finally { scheduler.dispose(); }
  });

  it.each([true, false])('admits an ordinary send-now continuation with active projection=%s', async (active) => {
    const input = fixture({ active });
    expect(await continueSessionAfterUsageLimitReset(input)).toEqual({ status: 'continued' });
    expect(http.post).toHaveBeenCalledWith(expect.stringContaining(`/v2/sessions/${sessionId}/pending`),
      expect.objectContaining({ localId: expect.stringMatching(/^connected-service-continuation:/),
        requestedAction: { v: 1, kind: 'send_now' },
        content: { t: 'plain', v: expect.objectContaining({ role: 'user', content: {
          type: 'text', text: 'Usage limits are lifted. Continue where you left off.',
        } }) },
      }), expect.anything());
    expect(http.post).toHaveBeenCalledOnce();
    const [, sent] = http.post.mock.calls[0]!;
    expect(isHostWrittenInput({
      localId: sent.localId, meta: sent.content.v.meta, accountActor: { accountId: ownerAccountId },
    }, undefined, ownerAccountId)).toBe(true);
  });

  describe('whose turn stopped', () => {
    const guestAccountId = 'guest-account';
    const admitted = vi.fn<CliActionMachineAdmissionTransport>();
    let release = () => {};
    beforeEach(() => {
      admitted.mockImplementation(async request => ({ status: 'accepted', localId: request.localId }));
      release = installDaemonMachineAdmissionTransport({ serverId: configuration.activeServerId, transport: admitted });
      vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } })));
    });
    afterEach(() => { release(); vi.unstubAllGlobals(); });

    /** What the Session's process decides about a change to the owner's Account while it answers the input. */
    const refusalWhileAnswering = (input: ReturnType<typeof storedInput>) => readAccountChangeRefusalV1({
      runtimeAccountId: ownerAccountId, actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
      actionRequestAttributionV1: deriveSessionInputActionRequestAttributionV1({ requestRef: input.localId,
        persona: { serverId: homeId, sessionId }, messageRole: input.messageRole, inputAdmissionReceipt: input.inputAdmissionReceipt,
        inputAuthority: readSessionInputAuthority((input.content as { v: { meta?: unknown } }).v.meta, 'stored'), origin: null }),
    });

    it('keeps another person\u2019s refusals through one continuation and the next', async () => {
      const asked = storedInput(guestAccountId);
      expect(refusalWhileAnswering(asked)).toMatchObject({ errorCode: 'permission_denied' });
      let stopped = asked;
      for (const seq of [5, 6]) {
        admitted.mockClear();
        expect(await continueSessionAfterUsageLimitReset(fixture({}, [stopped]))).toEqual({ status: 'continued' });
        expect(http.post).not.toHaveBeenCalled();
        expect(admitted).toHaveBeenCalledOnce();
        const request = admitted.mock.calls[0]![0];
        expect(request).toMatchObject({ sessionId, targetMachineId: 'this-machine', requestedAction: { v: 1, kind: 'send_now' } });
        // The Session's process settles the admitted request into the authority its transcript keeps.
        const inputAdmissionReceipt = { v: 1, issuer: 'authenticatedMachine' } as const;
        const record = (request.content as { v: { meta: Record<string, unknown> } }).v;
        const inputRequest = readSessionInputRequest(record.meta, 'stored')!;
        const meta = projectSettledSessionInputMeta({ meta: record.meta, request: inputRequest, inputAdmissionReceipt, authority:
          settleSessionInputRequest({ request: inputRequest, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt }) });
        stopped = storedInput(null, seq, { localId: request.localId, content: { t: 'plain', v: { ...record, meta } }, inputAdmissionReceipt });
        expect(refusalWhileAnswering(stopped)).toMatchObject({ errorCode: 'permission_denied' });
      }
    });

    /** The stopped input as its Session keeps it: what it was admitted for, and the limits of whoever sent it. */
    const admittedInput = (accountId: string, ceiling: AgentPermissionIntentV1, limits: CallerInputConstraintsV1, seq = 4) => {
      const input = storedInput(accountId, seq, { localId: `asked-${seq}` });
      const inputAdmissionReceipt = { ...SessionInputAdmissionReceiptV1Schema.parse(input.inputAdmissionReceipt), callerInputConstraints: limits };
      const { request, provenance } = buildTrustedHostSessionInputAdmissionV1('ui');
      const meta = projectSettledSessionInputMeta({ meta: { happierProvenanceV1: provenance }, request, inputAdmissionReceipt,
        authority: settleSessionInputRequest({ request, currentSessionPermissionCeiling: ceiling, inputAdmissionReceipt }) });
      return { ...input, inputAdmissionReceipt, content: { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'Fix the build.' }, meta } } };
    };
    /** The one message it went on with: from this computer for another person, over the owner's own sign-in for the owner. */
    const sentOn = () => {
      const sent = [...admitted.mock.calls.map(([request]) => request), ...http.post.mock.calls.map(([, body]) => body)];
      expect(sent).toHaveLength(1);
      return { localId: sent[0].localId as string, record: (sent[0].content as { v: { meta: Record<string, unknown> } }).v };
    };
    const sharedModes: CallerInputConstraintsV1 = { models: null, permissionModes: ['read-only', 'plan', 'default', 'safe-yolo'] };

    it.each<[string, () => ReturnType<typeof storedInput>[], AgentPermissionIntentV1]>([
      ['another person\u2019s message', () => [admittedInput(guestAccountId, 'yolo', sharedModes)], 'safe-yolo'],
      ['another person\u2019s message in a Session that asked then', () => [admittedInput(guestAccountId, 'default', sharedModes)], 'default'],
      ['the owner\u2019s message with its own limit', () => [admittedInput(ownerAccountId, 'yolo', { models: null, permissionModes: ['read-only'] })], 'read-only'],
      ['two messages of one person, by the lower one', () => [admittedInput(guestAccountId, 'yolo', sharedModes), admittedInput(guestAccountId, 'default', sharedModes, 5)], 'default'],
    ])('goes on in the permission mode of %s, once and again', async (_case, asked, mode) => {
      let stopped = asked();
      for (const seq of [6, 7]) {
        admitted.mockClear();
        http.post.mockClear();
        expect(await continueSessionAfterUsageLimitReset(fixture({}, stopped))).toEqual({ status: 'continued' });
        const { localId, record } = sentOn();
        const inputAdmissionReceipt = { v: 1, issuer: 'authenticatedMachine' } as const;
        const inputRequest = readSessionInputRequest(record.meta, 'stored')!;
        const authority = settleSessionInputRequest({ request: inputRequest, currentSessionPermissionCeiling: 'yolo', inputAdmissionReceipt });
        expect(authority.permission.admittedPermissionCeiling).toBe(mode);
        const meta = projectSettledSessionInputMeta({ meta: record.meta, request: inputRequest, inputAdmissionReceipt, authority });
        stopped = [storedInput(null, seq, { localId, content: { t: 'plain', v: { ...record, meta } }, inputAdmissionReceipt })];
      }
    });

    it.each([[true, 'default'], [undefined, undefined]] as const)('goes on after an update of a followed Session that another person set: %s', async (followSetByAnotherPerson, mode) => {
      const original = { sourceSessionId: 'member', sourceTurn: { id: 'turn', status: 'failed' as const } };
      const asked = admittedInput(ownerAccountId, 'yolo', { models: null, permissionModes: null });
      const { callerInputConstraints: _limits, actorAccountId: _actor, sessionRelationship: _relationship, ...receipt } = asked.inputAdmissionReceipt;
      const stopped = { ...asked, inputAdmissionReceipt: { ...receipt, issuer: 'authenticatedMachine' as const,
        followDeliveryV1: { v: 1 as const, delivery: 'wake' as const, original, event: { kind: 'failed_or_stopped' as const } },
        ...(followSetByAnotherPerson ? { followSetByAnotherPerson } : {}) } };
      expect(await continueSessionAfterUsageLimitReset(fixture({}, [stopped]))).toEqual({ status: 'continued' });
      expect(readSessionInputRequest(sentOn().record.meta, 'stored')?.permission.requestedPermissionCeiling).toBe(mode);
    });

    it('starts only the message already waiting when the stopped one was limited to some models', async () => {
      http.post.mockResolvedValue({ status: 200, data: { didWrite: false, terminal: false, suppressed: true } });
      const asked = admittedInput(ownerAccountId, 'default', {
        models: [{ agentTargetKey: 'agent:claude', providerConnectionId: null, modelId: 'claude-haiku-5-5' }], permissionModes: null });
      expect(await continueSessionAfterUsageLimitReset(fixture({}, [asked]))).toMatchObject({ status: 'suppressed' });
      expect(postedModes()).toEqual(['queued_user_input_only']);
      expect(admitted).not.toHaveBeenCalled();
    });

    it('continues the owner\u2019s turn as the owner\u2019s own message', async () => {
      expect(await continueSessionAfterUsageLimitReset(fixture())).toEqual({ status: 'continued' });
      expect(http.post).toHaveBeenCalledOnce();
      expect(admitted).not.toHaveBeenCalled();
    });

    // Home restarts or misses the Session for a moment, just when the continuation looks whose turn stopped.
    it.each([
      ['the owner\u2019s turn, unreachable Home', ownerAccountId, 503],
      ['the owner\u2019s turn, Session not found', ownerAccountId, 404],
      ['another person\u2019s turn, Session not found', guestAccountId, 404],
    ] as const)('goes on at the next try after one failed read: %s', async (_case, accountId, status) => {
      const input = fixture({}, [storedInput(accountId)]);
      http.post.mockImplementation(async (_url, body) => ({ status: 200, data: body.deliveryMode === 'queued_user_input_only'
        ? { didWrite: false, terminal: false, suppressed: true } : { didWrite: true, terminal: false } }));
      const read = http.get.getMockImplementation()!;
      let failed = false;
      http.get.mockImplementation(async (url: string) => {
        if (failed || !new URL(url).pathname.endsWith(`/v2/sessions/${sessionId}`)) return read(url);
        failed = true;
        return { status, data: { error: 'Session not found' } };
      });
      await expect(continueSessionAfterUsageLimitReset(input)).rejects.toThrow();
      expect(failed).toBe(true);
      expect(http.post).not.toHaveBeenCalled();
      expect(await continueSessionAfterUsageLimitReset(input)).toEqual({ status: 'continued' });
    });

    it('keeps the owner as the sender of the message it goes on with, also after a guest typed', async () => {
      const input = fixture({}, [storedInput(ownerAccountId)]);
      const answer = http.get.getMockImplementation()!;
      http.get.mockImplementation(async (url: string) => url.includes('/messages?') && new URL(url).searchParams.get('role') === 'user'
        ? { status: 200, data: { messages: [storedInput(guestAccountId, 5), storedInput(ownerAccountId)], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null } } : answer(url));
      expect(await continueSessionAfterUsageLimitReset(input)).toEqual({ status: 'continued' });
      expect(http.post).toHaveBeenCalledOnce();
      expect(admitted).not.toHaveBeenCalled();
    });

    it.each(['reset', 'manual'] as const)('admits another person\u2019s continuation before the message already waiting (%s)', async route => {
      const stopped = admittedInput(guestAccountId, 'plan', sharedModes);
      const input = fixture({}, [stopped]);
      const read = http.get.getMockImplementation()!;
      http.get.mockImplementation(async (url: string) => url.endsWith('/pending')
        ? { status: 200, data: { pending: [{ localId: 'newer', status: 'queued', requestedAction: { v: 1, kind: 'enqueue' } }] } } : read(url));

      if (route === 'reset') {
        expect(await continueSessionAfterUsageLimitReset(input)).toEqual({ status: 'continued' });
      } else {
        const switched = createConnectedServiceContinuationHandler({
          credentials, resumePromptMode: 'standard', resolveInterruption: () => 'none',
        });
        expect(await switched({ sessionId, attemptId: 'by-hand', action: 'restart_requested',
          switchReason: 'manual', endedWait: recovery })).toMatchObject({ status: 'enqueued' });
      }
      expect(admitted).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        sessionId, requestedAction: { v: 1, kind: 'send_now' },
        localId: expect.stringMatching(/^connected-service-continuation:/),
      }), expect.anything());
      const { record } = sentOn();
      expect(readSessionInputRequest(record.meta, 'stored')).toMatchObject({
        actionRequestAttributionV1: { requester: { accountId: guestAccountId }, requestRef: stopped.localId },
        permission: { requestedPermissionCeiling: 'plan' },
      });
      // Only the priority continuation was admitted. The existing message was never started or rewritten.
      expect(http.post).not.toHaveBeenCalled();
    });

    it('continues another person\u2019s turn in their name while the queued message waits for helpers', async () => {
      const input = fixture({ runtimeActivityState: 'active', runtimeActivityActiveCount: 1, runtimeActivityObservedAt: 90, runtimeActivityRevision: 3 },
        [storedInput(guestAccountId)]);
      const read = http.get.getMockImplementation()!;
      http.get.mockImplementation(async (url: string) => url.endsWith('/pending')
        ? { status: 200, data: { pending: [{ localId: 'newer', status: 'queued', requestedAction: { v: 1, kind: 'enqueue' } }] } } : read(url));
      expect(await continueSessionAfterUsageLimitReset({ ...input, pendingQueueDeliveryTiming: 'after_runtime_idle' })).toEqual({ status: 'continued' });
      expect(admitted).toHaveBeenCalledOnce();
      expect(http.post).not.toHaveBeenCalled();
    });

    it.each([
      ['several people worked on the turn', [storedInput(ownerAccountId), storedInput(guestAccountId, 5)]],
      ['nothing says whom the turn worked for', []],
      ['somebody without an Account asked for the turn', [storedInput(ownerAccountId, 4, { inputAdmissionReceipt: { v: 1, issuer: 'authenticatedAccount',
        actorAccountId: ownerAccountId, sessionRelationship: 'owner', sentByEmbedVisitor: true } })]],
    ] as const)('adds no prompt when %s, and starts only the message already waiting', async (_case, inputs) => {
      http.post.mockResolvedValue({ status: 200, data: { didWrite: false, terminal: false, suppressed: true } });
      expect(await continueSessionAfterUsageLimitReset(fixture({}, inputs))).toMatchObject({ status: 'suppressed' });
      expect(postedModes()).toEqual(['queued_user_input_only']);
      expect(admitted).not.toHaveBeenCalled();
    });

    // A finished background Run, a Workflow step or a turn the Agent starts itself has no person's message.
    describe('without a person\u2019s message', () => {
      const requestOf = (requester: Readonly<{ serverId: string; accountId: string }> | null) => ({ requestRef: 'background-run',
        requester, persona: { serverId: homeId, sessionId }, origin: null });
      const stoppedWithoutMessage = (meta: Record<string, unknown>, inputs: readonly ReturnType<typeof storedInput>[] = [], stored: Partial<SessionMessageV1> = {},
        asked?: ReturnType<typeof storedInput>, session: Partial<RawSessionRecord> = {}) => {
        const input = fixture(session, inputs);
        // The Home stores nothing for this request; it only starts what is queued.
        const accept = http.post.getMockImplementation()!;
        http.post.mockImplementation(async (url, body) => body.deliveryMode === 'queued_user_input_only'
          ? { status: 200, data: { didWrite: false, terminal: false, suppressed: true } } : accept(url, body));
        const read = http.get.getMockImplementation()!;
        const row = { ...createTurnFailureMarkerFixture('canonical-failed-turn', meta), ...stored };
        http.get.mockImplementation(async (url: string) => {
          const message = [row, asked].find(candidate => candidate?.localId && url.endsWith(`/messages/by-local-id/${encodeURIComponent(candidate.localId)}`));
          return message ? { status: 200, data: { message } } : read(url);
        });
        return input;
      };

      it.each([
        ['is recorded nowhere else', []],
        ['is recorded as an event', [storedInput(null, 1, { messageRole: 'event' })]],
      ] as const)('continues the owner\u2019s work when its start %s', async (_case, inputs) => {
        expect(await continueSessionAfterUsageLimitReset(stoppedWithoutMessage({}, inputs))).toEqual({ status: 'continued' });
        expect(http.post).toHaveBeenCalledOnce();
        expect(admitted).not.toHaveBeenCalled();
      });

      it('continues a Run of the owner whose first message this computer delivered', async () => {
        // Home stamps a new Session's first message with the computer that delivered it; the Run names nobody.
        const asked = storedInput(null, 1, { localId: 'background-run', inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' } });
        const input = stoppedWithoutMessage({ actionRequestAttributionV1: requestOf(null) }, [], {}, asked);
        expect(await continueSessionAfterUsageLimitReset(input)).toEqual({ status: 'continued' });
        expect(http.post).toHaveBeenCalledOnce();
      });

      it('continues another person\u2019s work in their name', async () => {
        const actionRequestAttributionV1 = requestOf({ serverId: homeId, accountId: guestAccountId });
        expect(await continueSessionAfterUsageLimitReset(stoppedWithoutMessage({ actionRequestAttributionV1 }))).toEqual({ status: 'continued' });
        expect(http.post).not.toHaveBeenCalled();
        const meta = (admitted.mock.calls[0]![0].content as { v: { meta: Record<string, unknown> } }).v.meta;
        // What the work was asked with isn't stored here, so it goes on in the highest mode of a person who can't approve.
        expect(readSessionInputRequest(meta, 'stored')).toMatchObject({ actionRequestAttributionV1, permission: { requestedPermissionCeiling: 'safe-yolo' } });
      });

      it.each([
        ['another person\u2019s', guestAccountId, 'default', sharedModes, 'default'],
        ['the owner\u2019s', ownerAccountId, 'yolo', { models: null, permissionModes: ['read-only'] }, 'read-only'],
      ] as const)('goes on in the mode of the message that asked for %s work', async (_case, accountId, ceiling, limits, mode) => {
        const asked = { ...admittedInput(accountId, ceiling, { ...limits, permissionModes: limits.permissionModes && [...limits.permissionModes] }), localId: 'background-run' };
        const input = stoppedWithoutMessage({ actionRequestAttributionV1: requestOf({ serverId: homeId, accountId }) }, [], {}, asked);
        expect(await continueSessionAfterUsageLimitReset(input)).toEqual({ status: 'continued' });
        expect(readSessionInputRequest(sentOn().record.meta, 'stored')).toMatchObject({ permission: { requestedPermissionCeiling: mode } });
      });

      it('starts only what is queued when the message that asked for the owner\u2019s work was limited to some models', async () => {
        const asked = { ...admittedInput(ownerAccountId, 'default', { permissionModes: null,
          models: [{ agentTargetKey: 'agent:claude', providerConnectionId: null, modelId: 'claude-haiku-5-5' }] }), localId: 'background-run' };
        const input = stoppedWithoutMessage({ actionRequestAttributionV1: requestOf({ serverId: homeId, accountId: ownerAccountId }) }, [], {}, asked);
        expect(await continueSessionAfterUsageLimitReset(input)).toMatchObject({ status: 'suppressed' });
        expect(postedModes()).toEqual(['queued_user_input_only']);
      });

      it.each<[string, ReturnType<typeof storedInput>[], Partial<SessionMessageV1>]>([
        ['closing row', [], storedInput(guestAccountId)],
        ['starting event', [storedInput(guestAccountId, 1, { messageRole: 'event' })], {}],
      ])('doesn\u2019t take a %s another person sent for the Session\u2019s own', async (_case, inputs, { inputAdmissionReceipt }) => {
        expect(await continueSessionAfterUsageLimitReset(stoppedWithoutMessage({}, inputs, inputAdmissionReceipt ? { inputAdmissionReceipt } : {})))
          .toMatchObject({ status: 'suppressed' });
        expect(postedModes()).toEqual(['queued_user_input_only']);
      });

      // A schedule that names nobody, which the Session's process ran with the guest's limits because the guest typed last.
      it.each([
        { asGuest: true, hasOtherNamedCollaborator: true },
        // The guest's access ended since; their request is still in the conversation.
        { asGuest: true, hasOtherNamedCollaborator: false },
        { asGuest: false, hasOtherNamedCollaborator: false },
      ])('continues a schedule as it ran, for the guest: $asGuest, others can reach it: $hasOtherNamedCollaborator', async ({ hasOtherNamedCollaborator, asGuest }) => {
        const scheduled = storedInput(null, 6, { content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Check the build.' },
          meta: { happierProvenanceV1: { v: 1, kind: 'host', producer: 'sessionAction' } } } } });
        const input = stoppedWithoutMessage(asGuest ? { actionRequestAttributionV1: requestOf({ serverId: homeId, accountId: guestAccountId }) } : {},
          [scheduled], {}, undefined, { hasOtherNamedCollaborator });
        expect(await continueSessionAfterUsageLimitReset(input)).toEqual({ status: 'continued' });
        expect(http.post).toHaveBeenCalledTimes(asGuest ? 0 : 1);
        expect(admitted).toHaveBeenCalledTimes(asGuest ? 1 : 0);
        if (asGuest) expect(readSessionInputRequest((admitted.mock.calls[0]![0].content as { v: { meta: unknown } }).v.meta, 'stored'))
          .toMatchObject({ actionRequestAttributionV1: { requester: { serverId: homeId, accountId: guestAccountId } } });
      });

      it('adds no prompt when the person it worked for isn\u2019t known', async () => {
        const input = stoppedWithoutMessage({ actionRequestAttributionV1: requestOf(null) });
        expect(await continueSessionAfterUsageLimitReset(input)).toMatchObject({ status: 'suppressed' });
        expect(postedModes()).toEqual(['queued_user_input_only']);
        expect(admitted).not.toHaveBeenCalled();
      });
    });
  });

  // The handler the daemon gives a switch by hand, on real Session facts.
  it.each(['hot_applied', 'restart_requested'] as const)('goes on at once after a switch by hand ended a wait, as that wait was set (%s)', async action => {
    const switched = (endedWait?: SessionUsageLimitRecoveryV1) => createConnectedServiceContinuationHandler({ credentials,
      interruptedOriginId: null, resumePromptMode: 'standard', customResumePrompt: 'Pick up the work',
      resolveInterruption: input => resolveConnectedServiceContinuationInterruptionForSwitch({ ...input,
        interruptedSessionId: sessionId }),
    })({ sessionId, attemptId: 'by-hand', action, switchReason: 'manual', ...(endedWait ? { endedWait } : {}) });
    const prompts = () => http.post.mock.calls.map(([, body]) => [body.deliveryMode, body.requestedAction, body.content.v.content.text]);
    fixture({ active: action === 'hot_applied' });
    await switched();
    expect(prompts()).toEqual([]);
    await switched(recovery);
    expect(prompts()).toEqual([[undefined, { v: 1, kind: 'send_now' }, 'Continue where you left off']]);
    http.post.mockClear();
    await switched({ ...recovery, resumePromptMode: 'custom' });
    expect(prompts()).toEqual([[undefined, { v: 1, kind: 'send_now' }, 'Pick up the work']]);
    http.post.mockClear();
    await switched({ ...recovery, resumePromptMode: 'off' });
    expect(postedModes()).toEqual(['queued_user_input_only']);
    http.post.mockClear();
    const { metadata } = fixture();
    const cancelled = { metadata: JSON.stringify({ ...metadata,
      sessionUsageLimitRecoveryV1: { ...recovery, status: 'cancelled', nextCheckAtMs: null } }) };
    for (const moved of [cancelled, { archivedAt: 1 }, { latestTurnStatus: 'completed' as const }, { latestTurnStatus: 'in_progress' as const }]) {
      fixture(moved);
      await switched(recovery).catch(() => undefined);
    }
    expect(prompts()).toEqual([]);
  });

  describe.each([true, false])('after the sign-in that ended its Turn (still running: %s)', active => {
    const selection = (binding: ConnectedServiceBindingsV2['bindingsByServiceId'][string]): ConnectedServiceBindingsV2 =>
      ({ v: 2, bindingsByServiceId: { [serviceId]: binding } });
    const ownAccount = selection({ source: 'connected', selection: 'profile', profileId: 'account-1' });
    const signedOut = (groupId: string | null = null, profileId: string | null = 'account-1'): SessionRuntimeIssueV1 => ({
      ...issue, code: 'provider_endpoint_auth_required', source: 'auth_error',
      usageLimit: { ...issue.usageLimit!, resetAtMs: null, connectedService: { serviceId, profileId, groupId } },
      failureCause: { phase: 'authentication', failureReason: 'authentication_required', httpStatus: 401 },
    });
    const signInAgain = async (overrides: Partial<RawSessionRecord> = {}, previousBindings = ownAccount,
      { switchReason = 'manual' as 'manual' | 'automatic_runtime_failure', service = serviceId, resumePromptMode = 'standard' as 'standard' | 'off', waitingWithHelpers = false, rejectedInput = false,
        interruptedOriginId = null, replacement = waitingWithHelpers, cancelledTurn = false,
      }: { switchReason?: 'manual' | 'automatic_runtime_failure'; service?: import('@happier-dev/protocol').ConnectedAccountServiceKey; resumePromptMode?: 'standard' | 'off';
        waitingWithHelpers?: boolean; rejectedInput?: boolean; interruptedOriginId?: string | null; replacement?: boolean; cancelledTurn?: boolean } = {}) => {
      http.post.mockClear();
      const metadata = { ...fixture().metadata, sessionUsageLimitRecoveryV1: undefined };
      const { rawSession } = fixture({ active, lastRuntimeIssue: signedOut(), metadata: JSON.stringify(metadata),
        ...(cancelledTurn ? { latestTurnStatus: 'cancelled', lastRuntimeIssue: null } as const : {}), ...overrides });
      if (cancelledTurn) {
        const turnId = rawSession.latestTurnId!;
        const projection = createLatestTurnProjectionFixture(sessionId, turnId);
        const read = http.get.getMockImplementation()!;
        http.get.mockImplementation(async (url: string) => url.endsWith(`/turns?turnIds=${turnId}`)
          ? { status: 200, data: { ...projection, turns: [{ ...projection.turns[0], status: 'cancelled', lastRuntimeIssue: signedOut() }] } }
          : read(url));
      }
      if (waitingWithHelpers) {
        const read = http.get.getMockImplementation()!;
        http.get.mockImplementation(async (url: string) => url.endsWith('/pending')
          ? { status: 200, data: { pending: [{ localId: 'newer', status: 'queued', createdAt: 150,
            personMessageAt: 150, requestedAction: { v: 1, kind: 'enqueue' } }] } } : read(url));
        http.patch.mockImplementation(async (_url: string, body: { requestedAction: unknown }) => ({
          status: 200, data: { ok: true, didUpdate: true, requestedAction: body.requestedAction },
        }));
      }
      await createConnectedServiceContinuationHandler({ credentials, interruptedOriginId, resumePromptMode,
        ...(waitingWithHelpers ? { pendingQueueDeliveryTiming: 'after_runtime_idle' } as const : {}),
        ...(replacement ? { signInRepair: { refusedAt: 120, signal: new AbortController().signal,
            ...(rejectedInput ? { rejectedInput: { localId: 'refused', occurredAt: 120 } } : {}) } } as const : {}),
        resolveInterruption: input => resolveConnectedServiceContinuationInterruptionForSwitch({ ...input, interruptedSessionId: sessionId }),
      })({ sessionId, attemptId: 'signed-in', action: 'restart_requested', switchReason, previousBindings, serviceIds: new Set([service]) });
      return http.post.mock.calls.map(([, body]) => body);
    };
    const pool = selection({ source: 'connected', selection: 'group', groupId: 'pool-1' });

    it.each(['unchanged', 'changed'] as const)('admits a model pool continuation only while the model source is %s', async model => {
      const afterMove = selection({ source: 'connected', selection: 'group', groupId: 'pool-1', profileId: 'B' });
      const direct = selection({ source: 'connected', selection: 'profile', profileId: 'E' });
      const { rawSession, metadata } = fixture({ active, lastRuntimeIssue: signedOut('pool-1', 'A') });
      rawSession.metadata = JSON.stringify({ ...metadata, connectedServices: model === 'unchanged' ? direct : afterMove });
      let selectedModel = afterMove;
      const readingPolicy = Promise.withResolvers<void>();
      const policy = Promise.withResolvers<'standard'>();
      const modelSource = {
        readModelSourceSelection: async () => selectedModel.bindingsByServiceId[serviceId] ?? null,
      };
      const pending = createConnectedServiceContinuationHandler({
        credentials, interruptedOriginId: 'model-pool-refusal', resumePromptMode: 'standard', recoveryKind: 'auth_expired',
        resolveResumePromptMode: () => { readingPolicy.resolve(); return policy.promise; },
        resolveInterruption: () => 'provider_failed_turn',
        ...modelSource,
      })(buildRuntimeGroupSwitchContinuation({
        tracked: null, sessionId, serviceId, groupId: 'pool-1', activeProfileId: 'B', generation: 2, action: 'hot_applied',
      }));
      await readingPolicy.promise;
      if (model === 'changed') selectedModel = direct;
      policy.resolve('standard');
      await pending;
      expect(http.post).toHaveBeenCalledTimes(model === 'unchanged' ? 1 : 0);
    });

    it.runIf(active).each(['auth_expired', 'refresh_failed'] as const)(
      'continues a Turn refused by the pool before a waiting input (%s)', async recoveryKind => {
        const afterMove = selection({ source: 'connected', selection: 'group', groupId: 'pool-1', profileId: 'B' });
        const { rawSession, metadata } = fixture({ active, lastRuntimeIssue: {
          ...signedOut('pool-1', 'A'), failureCause: { phase: 'authentication', failureReason: recoveryKind },
        } });
        rawSession.metadata = JSON.stringify({ ...metadata, connectedServices: afterMove });
        http.post.mockImplementation(async (_url: string, body: { deliveryMode?: string }) => {
          // Home already has a waiting person input when the continuation arrives.
          const suppressed = body.deliveryMode === 'continuation_if_no_queued_user_input';
          return { status: 200, data: { didWrite: !suppressed, terminal: false, ...(suppressed ? { suppressed: true } : {}) } };
        });
        await expect(createConnectedServiceContinuationHandler({
          credentials, interruptedOriginId: 'refused-input', resumePromptMode: 'standard', recoveryKind,
          resolveInterruption: () => 'provider_failed_turn',
        })(buildRuntimeGroupSwitchContinuation({
          tracked: null, sessionId, serviceId, groupId: 'pool-1', activeProfileId: 'B', generation: 2, action: 'hot_applied',
        }))).resolves.toMatchObject({ status: 'enqueued', localId: expect.any(String) });
      },
    );

    it('sends one continuation when the person commits a choice after the automatic handoff reads the Session', async () => {
      const afterAutomaticCommit = selection({ source: 'connected', selection: 'group', groupId: 'pool-1', profileId: 'B' });
      const chosen = selection({ source: 'connected', selection: 'profile', profileId: 'E' });
      const { rawSession, metadata } = fixture({ active, lastRuntimeIssue: signedOut('pool-1', 'A') });
      rawSession.metadata = JSON.stringify({ ...metadata, connectedServices: afterAutomaticCommit });
      const readSession = Promise.withResolvers<void>();
      const sendSnapshot = Promise.withResolvers<void>();
      const read = http.get.getMockImplementation()!;
      let sessionReads = 0;
      http.get.mockImplementation(async (url: string) => {
        if (url.endsWith(`/v2/sessions/${sessionId}`) && ++sessionReads === 3) {
          // After resolving the sender, the handoff opens its own message target.
          const snapshot = { ...rawSession };
          readSession.resolve();
          await sendSnapshot.promise;
          return { status: 200, data: { session: snapshot } };
        }
        return read(url);
      });
      const automatic = createConnectedServiceContinuationHandler({
        credentials, interruptedOriginId: 'old-recovery-report', resumePromptMode: 'standard', recoveryKind: 'auth_expired',
        resolveInterruption: () => 'provider_failed_turn',
      })(buildRuntimeGroupSwitchContinuation({
        tracked: null, sessionId, serviceId, groupId: 'pool-1', activeProfileId: 'B', generation: 2, action: 'hot_applied',
      }));
      await readSession.promise;
      // Home commits E after the automatic handoff read the old pool, with no attempt yet.
      rawSession.metadata = JSON.stringify({ ...metadata, connectedServices: chosen });
      sendSnapshot.resolve();
      await automatic;

      // The chooser offers its own continuation for the same refused turn.
      const manual = await createConnectedServiceContinuationHandler({
        credentials, interruptedOriginId: null, resumePromptMode: 'standard',
        resolveInterruption: () => 'provider_failed_turn',
      })({ sessionId, attemptId: 'manual-E', action: 'hot_applied', switchReason: 'manual',
        serviceIds: new Set([serviceId]), previousBindings: afterAutomaticCommit });
      expect(manual?.status).toBe('enqueued');
      expect(http.post.mock.calls.map(([, body]) => body.localId)).toEqual([
        manual?.status === 'enqueued' ? manual.localId : undefined,
      ]);
    });

    it.runIf(active).each(['queued', 'discarded'] as const)(
      'keeps the first Continue with different prompt text only while it is unread (%s)', async status => {
      const afterMove = selection({ source: 'connected', selection: 'group', groupId: 'pool-1', profileId: 'B' });
      const { rawSession, metadata } = fixture({ active, lastRuntimeIssue: signedOut('pool-1', 'A') });
      rawSession.metadata = JSON.stringify({ ...metadata, sessionUsageLimitRecoveryV1: undefined });
      const read = http.get.getMockImplementation()!;
      let offeredLocalId: string | undefined;
      http.post.mockImplementation(async (_url: string, body: { localId: string }) => {
        offeredLocalId = body.localId;
        throw Object.assign(new Error('Different Continue text'), {
          isAxiosError: true, response: { status: 400, data: { code: 'session_input_idempotency_conflict' } },
        });
      });
      http.get.mockImplementation(async (url: string) => url.includes('/pending') && offeredLocalId
        ? { status: 200, data: { pending: [{ localId: offeredLocalId, status, createdAt: 150 }] } } : read(url));
      const choice = createConnectedServiceContinuationHandler({
        credentials, resumePromptMode: 'custom', customResumePrompt: 'Finish the previous request.',
        resolveInterruption: () => 'provider_failed_turn',
      })({ sessionId, attemptId: 'manual-E', action: 'hot_applied', switchReason: 'manual',
        serviceIds: new Set([serviceId]), previousBindings: afterMove });
      if (status === 'queued') await expect(choice).resolves.toMatchObject({ status: 'enqueued', localId: expect.any(String) });
      else await expect(choice).rejects.toThrow('continuation_prompt_send_failed');
      expect(http.post).toHaveBeenCalledTimes(1);
    });

    it('shows the recovery prompt while queued and after the Session records it', async () => {
      const [sent] = await signInAgain();
      const { localId, content: { v: record } } = sent;
      const pending = createPendingMessageFixture({ id: 'queued-recovery', localId, text: record.content.text, rawRecord: record });
      const normalized = normalizeRawMessage('committed-recovery', localId, 1, record);
      if (!normalized) throw new Error('Expected the recovery input to normalize');
      const [committed] = reducer(createReducer(), [normalized]).messages;
      if (committed?.kind !== 'user-text') throw new Error('Expected a committed user message');
      for (const message of [pendingMessageAsUserText(pending), committed]) {
        expect(prepareUserTextMessageBody(message, { ownerAccountId }).text).toBe('Continue where you left off');
      }
    });

    it('goes on once, with the account itself and with the pool it came from', async () => {
      const [sent, ...more] = await signInAgain();
      expect(more).toEqual([]);
      expect(sent).toMatchObject({ requestedAction: { v: 1, kind: 'send_now' },
        content: { v: { content: { text: 'Continue where you left off' } } } });
      // A second press, another tab, or a computer that restarted in between offers the same message.
      expect((await signInAgain()).map(body => body.localId)).toEqual([sent.localId]);
      expect(await signInAgain({ lastRuntimeIssue: signedOut('pool-1') }, pool)).toHaveLength(1);
      // An Agent whose Turn names no account: it ran on the one the Session had.
      for (const unnamed of [{ ...signedOut(), usageLimit: undefined }, signedOut(null, null)]) {
        expect(await signInAgain({ lastRuntimeIssue: unnamed })).toHaveLength(1);
      }
      // Codex says that its sign-in ran out or couldn't be renewed; the person does the same about it.
      for (const failureReason of ['auth_expired', 'refresh_failed'] as const) {
        expect(await signInAgain({ lastRuntimeIssue: { ...signedOut(), failureCause: { phase: 'authentication', failureReason } } })).toHaveLength(1);
      }
    });

    it('goes on again when the same account is refused in a later Turn', async () => {
      const [first] = await signInAgain();
      const [second, ...more] = await signInAgain({ latestTurnId: 'later-failed-turn' });
      expect(more).toEqual([]);
      expect(second.localId).not.toBe(first.localId);
      expect((await signInAgain({ latestTurnId: 'later-failed-turn' })).map(body => body.localId)).toEqual([second.localId]);
    });

    it('admits the interrupted Turn with priority when a newer message is queued', async () => {
      if (!active) {
        // Home accepted the prompt and owns waking this managed Session.
        http.post.mockImplementation(async (_url, body: { localId: string }) => ({
          status: 200, data: { didWrite: true, terminal: false, managedActivationLocalId: body.localId },
        }));
      }
      const prompts = await signInAgain({}, ownAccount, { waitingWithHelpers: true });
      expect(prompts).toEqual([expect.objectContaining({ requestedAction: { v: 1, kind: 'send_now' } })]);
      expect(prompts[0].deliveryMode).toBeUndefined();
    });

    it('sends the refused pool Turn before a newer message when the person switches during its first refusal', async () => {
      if (!active) http.post.mockImplementation(async (_url, body: { localId: string }) => ({
        status: 200, data: { didWrite: true, terminal: false, managedActivationLocalId: body.localId },
      }));
      const prompts = await signInAgain({ lastRuntimeIssue: signedOut('pool-1') }, pool, {
        waitingWithHelpers: true, replacement: false, interruptedOriginId: 'live-refusal-origin',
      });
      expect(prompts).toEqual([expect.objectContaining({ requestedAction: { v: 1, kind: 'send_now' } })]);
      expect(prompts[0].deliveryMode).toBeUndefined();
    });

    it.runIf(active)('continues the interrupted Turn ahead of waiting messages while helpers still run', async () => {
      const prompts = await signInAgain({ runtimeActivityState: 'active', runtimeActivityActiveCount: 1,
        runtimeActivityObservedAt: 140, runtimeActivityRevision: 3 }, ownAccount, { waitingWithHelpers: true });
      expect(http.patch).not.toHaveBeenCalled();
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toMatchObject({
        requestedAction: { v: 1, kind: 'send_now' },
        content: { v: { content: { text: 'Continue where you left off' } } },
      });
      expect(prompts[0].deliveryMode).toBeUndefined();
    });

    it('releases the exact unaccepted input before newer messages', async () => {
      if (!active) http.post.mockResolvedValue({ status: 200, data: { didWrite: false, terminal: false, suppressed: true } });
      const prompts = await signInAgain(
        { runtimeActivityState: 'active', runtimeActivityActiveCount: 1, runtimeActivityObservedAt: 140, runtimeActivityRevision: 3 },
        ownAccount,
        { waitingWithHelpers: true, rejectedInput: true },
      );
      expect(http.patch).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining(`/v2/sessions/${sessionId}/pending/refused/action`),
        { requestedAction: { v: 1, kind: 'enqueue' }, expectedQuotaRefusalAtMs: 120 },
        expect.anything(),
      );
      expect(prompts.map(body => body.deliveryMode)).toEqual(active ? [] : ['queued_user_input_only']);
    });

    it('only lets waiting messages go when the person switched the Continue message off', async () => {
      const prompts = await signInAgain({}, ownAccount, { resumePromptMode: 'off' });
      expect(prompts.map(body => body.deliveryMode)).toEqual(['queued_user_input_only']);
      expect(prompts[0]).not.toHaveProperty('resumeWhenAvailable');
    });

    it.runIf(!active)('lets Home start a Session whose Turn failed and that nobody stopped', async () => {
      const prompts = await signInAgain();
      expect(prompts).toEqual([expect.objectContaining({ requestedAction: { v: 1, kind: 'send_now' } })]);
      expect(prompts[0]).not.toHaveProperty('resumeWhenAvailable');
    });

    it.runIf(!active).each(['explicit Stop', 'cancelled Turn'] as const)(
      'keeps the refused Turn first in Pending after %s and a choice, without waking the Session', async stoppedBy => {
      const stopped = { ...fixture().metadata, sessionUsageLimitRecoveryV1: undefined,
        sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestId: 'stop', requestedAtMs: 120 } };
      const cancelledTurn = stoppedBy === 'cancelled Turn';
      const prompts = await signInAgain(cancelledTurn ? {} : { metadata: JSON.stringify(stopped) }, ownAccount, {
        waitingWithHelpers: true, replacement: false, cancelledTurn,
      });
      expect(prompts).toEqual([expect.objectContaining({
        requestedAction: { v: 1, kind: 'send_now' }, resumeWhenAvailable: false,
      })]);
      expect(prompts[0].deliveryMode).toBeUndefined();
      expect(http.post).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining(`/v2/sessions/${sessionId}/pending`), expect.anything(), expect.anything(),
      );
    });

    it('starts nothing that this very sign-in did not interrupt', async () => {
      const stopped = JSON.stringify({ ...fixture().metadata, sessionUsageLimitRecoveryV1: undefined,
        sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestId: 'stop', requestedAtMs: 120 } });
      for (const changed of [
        ...(active ? [{ metadata: stopped }] : []), { archivedAt: 1 }, { lastRuntimeIssue: issue }, { lastRuntimeIssue: null },
        { latestTurnStatus: 'completed' as const }, { latestTurnStatus: 'cancelled' as const }, { latestTurnStatus: 'in_progress' as const },
      ]) expect(await signInAgain(changed), JSON.stringify(changed)).toEqual([]);
      // The refusal of another account, a lent one (named or not), another service, and no act of the person.
      expect(await signInAgain({}, selection({ source: 'connected', selection: 'profile', profileId: 'account-2' }))).toEqual([]);
      expect(await signInAgain({ lastRuntimeIssue: signedOut('pool-2') }, pool)).toEqual([]);
      const lent: ConnectedServiceBindingsV2 = { v: 2, bindingsByServiceId: {
        [serviceId]: { source: 'team_resource', resourceId: 'lent', deliveryMode: 'brokered' } } };
      expect(await signInAgain({ lastRuntimeIssue: signedOut(null, null) }, lent)).toEqual([]);
      expect(await signInAgain({ lastRuntimeIssue: { ...signedOut(), usageLimit: undefined } }, lent)).toEqual([]);
      expect(await signInAgain({}, ownAccount, { service: 'happier.agent.codex/openai-codex' })).toEqual([]);
      expect(await signInAgain({}, ownAccount, { switchReason: 'automatic_runtime_failure' })).toEqual([]);
    });
  });

  it('uses the same Pending identity for a reset and a concurrent manual switch', async () => {
    const input = fixture();
    expect(await continueSessionAfterUsageLimitReset({ ...input, readiness: 'provider_ready' }))
      .toEqual({ status: 'continued' });
    const automatic = http.post.mock.calls[0]?.[1];
    expect(automatic).toMatchObject({ localId: expect.any(String) });
    input.rawSession.metadata = JSON.stringify({ ...input.metadata, connectedServices: {
      v: 2, bindingsByServiceId: { [serviceId]: { source: 'connected', selection: 'profile', profileId: 'account-2' } },
    } });
    const switched = createConnectedServiceContinuationHandler({
      credentials, resumePromptMode: 'standard', resolveInterruption: () => 'none',
    });
    await switched({ sessionId, attemptId: 'by-hand', action: 'restart_requested', switchReason: 'manual', endedWait: recovery });
    expect(http.post.mock.calls[1]?.[1]).toMatchObject({ localId: automatic.localId });
  });

  it('uses the requested prompt mode when a switch ends a wait', async () => {
    fixture({ active: true });
    const request = {
      credentials,
      interruptedOriginId: null,
      resumePromptMode: 'standard',
      explicitResumePromptMode: 'off',
      customResumePrompt: null,
      resolveInterruption: () => 'provider_failed_turn' as const,
    } as const;
    await createConnectedServiceContinuationHandler(request)({
      sessionId, attemptId: 'by-hand', action: 'hot_applied', switchReason: 'manual', endedWait: recovery,
    });
    expect(postedModes()).toEqual(['queued_user_input_only']);
  });

  it.each([0, 1_000, 4_000])('continues the same failed turn after a %i ms reset-clock change', async driftMs => {
    const resetAtMs = 1_800_000_120_000;
    const failedIssue = {
      ...issue, occurredAt: resetAtMs - 20_000,
      usageLimit: { ...issue.usageLimit!, resetAtMs: resetAtMs + driftMs },
    };
    const input = fixture({ lastRuntimeIssue: failedIssue });
    const armed = { ...recovery, armedAtMs: resetAtMs - 10_000, resetAtMs, nextCheckAtMs: resetAtMs };
    Object.assign(input.metadata.sessionUsageLimitRecoveryV1, armed);
    input.rawSession.metadata = JSON.stringify(input.metadata);

    expect(await continueSessionAfterUsageLimitReset({
      ...input, recovery: armed, nowMs: resetAtMs + 4_000, readiness: 'provider_ready',
    })).toEqual({ status: 'continued' });
    expect(http.post).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining(`/v2/sessions/${sessionId}/pending`),
      expect.objectContaining({ requestedAction: { v: 1, kind: 'send_now' } }),
      expect.anything(),
    );
  });

  it('uses the stored failure fingerprint when the reset changes again before Pending enqueue', async () => {
    const input = fixture({ lastRuntimeIssue: { ...issue, usageLimit: { ...issue.usageLimit!, resetAtMs: 1_200 } } });
    const armed = { ...recovery, runtimeAuthRecoveryAttemptId: undefined,
      issueFingerprint: 'usage-limit:claude:interrupted-turn:100:200' };
    Object.assign(input.metadata.sessionUsageLimitRecoveryV1, armed);
    input.rawSession.metadata = JSON.stringify(input.metadata);
    const get = http.get.getMockImplementation()!;
    http.get.mockImplementation(async (url: string) => {
      if (url.includes(`/v2/sessions/${sessionId}`)) {
        return { status: 200, data: { session: { ...input.rawSession,
          lastRuntimeIssue: { ...issue, usageLimit: { ...issue.usageLimit!, resetAtMs: 4_200 } },
        } } };
      }
      return get(url);
    });

    expect(await continueSessionAfterUsageLimitReset({
      ...input, recovery: armed, nowMs: 4_200, readiness: 'provider_ready',
    })).toEqual({ status: 'continued' });
    expect(http.post).toHaveBeenCalledOnce();
  });

  it('enqueues the connected Runtime Auth continuation when its admitted failure keeps a refreshed reset clock', async () => {
    const input = fixture({ lastRuntimeIssue: { ...issue, usageLimit: { ...issue.usageLimit!, resetAtMs: 1_200 } } });
    const firstFingerprint = 'usage-limit:claude:interrupted-turn:100:200';
    const classification: ConnectedServiceRuntimeFailureClassification = {
      kind: 'usage_limit', limitCategory: 'usage_limit', serviceId, profileId: 'account-1', groupId: null,
      resetsAtMs: 200, retryAfterMs: null, quotaScope: 'account', providerLimitId: null,
      action: null, planType: null, rateLimits: null, source: 'structured_provider_error',
      sourceProviderAccountId: 'quota-subject', runtimeIssueFingerprint: firstFingerprint,
    };
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => 110, recover: async () => ({}) });
    try {
      await scheduler.beginClassifiedFailure({ sessionId, classification, reportId: 'first-clock' });
      const stored = scheduler.readForSession(sessionId)[0]!;
      const armed = { ...recovery, issueFingerprint: firstFingerprint, runtimeAuthRecoveryAttemptId: stored.attemptId };
      Object.assign(input.metadata.sessionUsageLimitRecoveryV1, armed);
      input.rawSession.metadata = JSON.stringify(input.metadata);
      await scheduler.beginClassifiedFailure({ sessionId, reportId: 'refreshed-clock', classification: {
        ...classification, resetsAtMs: 1_200, runtimeIssueFingerprint: 'usage-limit:claude:interrupted-turn:100:1200',
      } });
      const result = await continueAccountQualifiedSessionAfterUsageLimitReset({
        continuation: { ...input, recovery: armed, nowMs: 1_200, readiness: 'provider_ready',
          isCurrent: () => scheduler.isCurrentUsageLimitContinuation(stored) },
        classification: stored.classification, readActiveBinding: () => undefined,
        readAccount: async () => ({ providerAccountId: 'quota-subject', credentialRevision: null }),
      });
      expect(result).toEqual({ status: 'continuation_enqueued', credentialRevision: null });
      expect(scheduler.readForSession(sessionId)[0]).toMatchObject({ attemptId: stored.attemptId,
        classification: { resetsAtMs: 1_200 } });
      expect(http.post).toHaveBeenCalledOnce();
    } finally { scheduler.dispose(); }
  });

  it.each([true, false])('reports the enqueued continuation with the refreshed credential when auth refreshes during Pending admission (known subject=%s)', async (knownSubject) => {
    const continuation = fixture();
    const revisionA = 'csr_0123456789ABCDEFGHJKMNPQRS';
    const revisionB = 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1';
    let storedRevision = revisionA;
    const registry = new ConnectedServiceRuntimeRegistry();
    registry.registerTarget({
      pid: 123, agentId: 'claude', sessionId, materializationKey: 'continuation-refresh-test',
      connectedServicesBindingsRaw: continuation.metadata.connectedServices,
      connectedServiceSelectionsEnv: { [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{
        kind: 'profile', serviceId, profileId: 'account-1', credentialRevision: revisionA,
      }]) },
    });
    const read = http.get.getMockImplementation()!;
    http.get.mockImplementation(async (url: string) => url.includes('/v4/connect/qualified/credential')
      ? { status: 200, data: {
        ref: { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: 'account-1' },
        authenticationModeId: 'oauth', revisionSemantics: 'revisioned', credentialRevision: storedRevision,
        configurationRevision: null, metadata: { scopes: [] },
        content: { t: 'plain', v: { v: 1, values: { accessToken: 'test-token', providerAccountId: 'quota-subject' } } },
      } } : read(url));
    const readAccount = async () => {
      const material = await readQualifiedConnectedAccountCredentialMaterial({
        credentials, account: { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: 'account-1' },
        getAccountEncryptionMode: async () => 'plain',
      });
      return material ? { providerAccountId: material.credential.values.providerAccountId ?? null,
        credentialRevision: material.snapshot.credentialRevision } : null;
    };
    // The plugin process/credential bridge is the only refresh boundary fixture.
    const refresh = createSessionConnectedServiceRuntimeAuthRefreshHandler({ registry,
      resolveDaemonAuthBridge: async () => ({ registration: { serviceId, refresh: async () => {
        storedRevision = revisionB;
        return { status: 'refreshed', result: { credentialRevision: revisionB } };
      } } }),
    });
    const account = await readAccount();
    if (!account) throw new Error('Expected qualified account fixture');
    http.post.mockImplementation(async () => {
      expect(await refresh({ sessionId, refreshAttemptId: 'accepted-during-pending',
        selection: { kind: 'profile', serviceId, profileId: 'account-1' }, expectedCredentialRevision: revisionA }))
        .toMatchObject({ ok: true, result: { status: 'refreshed' } });
      expect(registry.getBySessionId(sessionId)?.activeBindings[0]?.credentialRevision).toBe(revisionB);
      return { status: 200, data: { didWrite: true, terminal: false } };
    });
    const classification: ConnectedServiceRuntimeFailureClassification = {
      kind: 'usage_limit', limitCategory: 'usage_limit', serviceId, profileId: 'account-1', groupId: null,
      resetsAtMs: 200, retryAfterMs: null, quotaScope: 'account', providerLimitId: null,
      action: null, planType: null, rateLimits: null, source: 'structured_provider_error',
      expectedCredentialRevision: revisionA, ...(knownSubject ? { sourceProviderAccountId: 'quota-subject' } : {}),
    };
    const result = await continueAccountQualifiedSessionAfterUsageLimitReset({
      continuation, classification, readAccount,
      readActiveBinding: () => registry.getBySessionId(sessionId)?.activeBindings.find((binding) => binding.serviceId === serviceId),
    });
    expect(http.post).toHaveBeenCalledOnce();
    expect(result).toEqual({ status: 'continuation_enqueued', credentialRevision: revisionB });
  });

  it.each([
    { during: 'its token is refreshed', stored: {}, goesOn: true },
    { during: 'another organization of the same person signs in', stored: { organizationId: 'org-other' }, goesOn: false },
    { during: 'another account signs in', stored: { accountId: 'acct-other' }, goesOn: false },
  ])('knows the account the runner reported when, during the wait, $during', async ({ stored, goesOn }) => {
    const input = fixture();
    http.post.mockResolvedValue({ status: 200, data: { didWrite: true, terminal: false } });
    const revisionA = 'csr_0123456789ABCDEFGHJKMNPQRS';
    const read = http.get.getMockImplementation()!;
    // Every refresh and every sign-in writes a new revision; only the provider's identity says whose it is.
    http.get.mockImplementation(async (url: string) => url.includes('/v4/connect/qualified/credential')
      ? { status: 200, data: {
        ref: { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: 'account-1' },
        authenticationModeId: 'oauth', revisionSemantics: 'revisioned', credentialRevision: 'csr_ZYXWVUTSRQPONMLKJHGFEDCBA1',
        configurationRevision: null,
        metadata: { scopes: [], providerIdentity: { accountId: 'acct-1', email: null, organizationId: 'org-1', ...stored } },
        content: { t: 'plain', v: { v: 1, values: { accessToken: 'renewed-token' } } },
      } } : read(url));

    // The native home and the provider's refusal are the outside; Claude's identity and failure reading are real.
    const file = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
    const identity = createClaudeRuntimeAuthIdentity({ logger: { warn() {} },
      launchEnv: { HAPPIER_CONNECTED_SERVICE_SELECTIONS_JSON: JSON.stringify([{
        kind: 'profile', serviceId, profileId: 'account-1', credentialRevision: revisionA }]) },
      nativeHome: { readFiles: async () => ({
        '.claude.json': file({ oauthAccount: { accountUuid: 'acct-1', organizationUuid: 'org-1' } }),
        '.credentials.json': file({ claudeAiOauth: { accessToken: 'token-1', scopes: ['user:inference'] } }),
        '.happier-claude-connected-service-home.json': file({ v: 1, serviceId: 'claude-subscription',
          credentialProfileId: 'account-1', credentialCreatedAt: 1, credentialRevision: revisionA }),
      }) } as unknown as NonNullable<Parameters<typeof createClaudeRuntimeAuthIdentity>[0]['nativeHome']> });
    await identity.captureRequest();
    const usageLimit = { ...issue.usageLimit!, limitCategory: 'usage_limit' as const };
    const runtimeAuthClassification = classifyClaudeConnectedServiceRuntimeAuthFailure({
      ...identity.readFailure(100)!, error: null, normalizedDetails: { usageLimit } });
    if (!runtimeAuthClassification) throw new Error('Expected the Claude usage limit');
    let publish!: (event: AgentSessionRuntimeEvent) => void;
    const native: AgentSessionRuntime = { send: async () => ({ status: 'admitted' }),
      watch(listener) { publish = listener; return { dispose() {} }; }, dispose() {} };
    let failed: Extract<AgentSessionRuntimeEvent, { kind: 'turn-failed' }> | undefined;
    createNativeAgentSessionOperations(native, sessionId, undefined, undefined, undefined, undefined, undefined, {
      context: { agent: { id: 'claude' } } as AgentSessionRuntimeContext, cwd: '/repo', connectedAccounts: [],
      capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
      cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
    }).subscribeRuntimeEvents(event => {
      if (event.kind === 'turn-failed') failed = event;
    });
    publish({ kind: 'turn-start', sequence: 1, sessionId, emittedAtMs: 90, turnId: 'interrupted-turn', startedBy: 'provider' });
    publish({ kind: 'turn-failed', sequence: 2, sessionId, emittedAtMs: 100, turnId: 'interrupted-turn', diagnostic: {
      code: 'usage_limit', severity: 'error', details: JSON.parse(JSON.stringify({ v: 1, source: 'usage_limit', usageLimit, runtimeAuthClassification })) } });
    // What other people see of the failure never names the provider's organization or account.
    expect(JSON.stringify(classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: failed!.diagnostic, occurredAt: 100 })))
      .not.toMatch(/org-1|acct-1/u);

    let now = 110;
    const scheduler: RuntimeAuthRecoveryScheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => now, recover: async () => ({ status: 'waiting' }),
      continueAfterUsageLimitReset: async intent => await continueAccountQualifiedSessionAfterUsageLimitReset({
        continuation: { ...input, recovery: { ...recovery, issueFingerprint: intent.attemptId!, runtimeAuthRecoveryAttemptId: intent.attemptId! },
          nowMs: now, isCurrent: () => scheduler.isCurrentUsageLimitContinuation(intent) },
        classification: intent.classification, readActiveBinding: () => undefined,
        readAccount: async () => {
          const material = await readQualifiedConnectedAccountCredentialMaterial({ credentials,
            account: { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: 'account-1' },
            getAccountEncryptionMode: async () => 'plain' });
          return material && { ...readQualifiedConnectedAccountCredentialIdentity(material), requiresProviderOrganizationId: true };
        },
      }) });
    try {
      const classification = classifySelectedConnectedServiceRuntimeFailure(failed!.diagnostic,
        [{ kind: 'profile', serviceId, profileId: 'account-1' }], [serviceId]);
      await reportConnectedServiceRuntimeAuthFailureToDaemon({ sessionId, classification,
        notify: async body => {
          const sent = JSON.parse(JSON.stringify(body)) as { reportId: string; classification: ConnectedServiceRuntimeFailureClassification };
          await scheduler.beginClassifiedFailure({ sessionId, reportId: sent.reportId, classification: sent.classification });
          return { ok: true };
        } });
      const wait = scheduler.readForSession(sessionId)[0]!;
      Object.assign(input.metadata.sessionUsageLimitRecoveryV1, { issueFingerprint: wait.attemptId, runtimeAuthRecoveryAttemptId: wait.attemptId });
      input.rawSession.metadata = JSON.stringify(input.metadata);
      now = 250;
      await scheduler.wake({ sessionId, reason: 'timer' });
      expect(http.post.mock.calls.map(([, body]) => [body.deliveryMode, body.requestedAction]))
        .toEqual(goesOn ? [[undefined, { v: 1, kind: 'send_now' }]] : []);
      expect(scheduler.readForSession(sessionId).some(intent => intent.status === 'resumed_awaiting_proof')).toBe(goesOn);
    } finally { scheduler.dispose(); }
  });

  it('keeps the saved wait until the provider answers when the account check changes after the message was accepted', async () => {
    const input = fixture();
    let accepted = false;
    http.post.mockImplementation(async () => {
      accepted = true;
      return { status: 200, data: { didWrite: true, terminal: false } };
    });
    const classification: ConnectedServiceRuntimeFailureClassification = {
      kind: 'usage_limit', limitCategory: 'usage_limit', serviceId, profileId: 'account-1', groupId: null,
      resetsAtMs: 200, retryAfterMs: null, quotaScope: 'account', providerLimitId: null,
      action: null, planType: null, rateLimits: null, source: 'structured_provider_error',
      sourceProviderAccountId: 'quota-subject',
    };
    const scheduler = new RuntimeAuthRecoveryScheduler({ nowMs: () => 250, recover: async () => ({}),
      continueAfterUsageLimitReset: async () => await continueAccountQualifiedSessionAfterUsageLimitReset({
        continuation: input, classification, readActiveBinding: () => undefined,
        readAccount: async () => ({ providerAccountId: accepted ? null : 'quota-subject', credentialRevision: null }),
      }),
    });
    try {
      await scheduler.beginClassifiedFailure({ sessionId, classification, reportId: 'limited' });
      await scheduler.wake({ sessionId, reason: 'manual' });
      expect(accepted).toBe(true);
      expect(scheduler.readForSession(sessionId)).toEqual([expect.objectContaining({ status: 'resumed_awaiting_proof' })]);
    } finally { scheduler.dispose(); }
  });

  it('refuses a substituted quota account before checking the provider or admitting Pending', async () => {
    const classification: ConnectedServiceRuntimeFailureClassification = {
      kind: 'usage_limit', limitCategory: 'usage_limit', serviceId, profileId: 'account-1', groupId: null,
      resetsAtMs: 200, retryAfterMs: null, quotaScope: 'account', providerLimitId: null,
      action: null, planType: null, rateLimits: null, source: 'structured_provider_error',
      sourceProviderAccountId: 'quota-subject',
    };
    const checkAccount = vi.fn(async () => 'ready' as const);
    const result = await continueAccountQualifiedSessionAfterUsageLimitReset({
      continuation: { ...fixture(), checkAccount },
      classification,
      readActiveBinding: () => undefined,
      readAccount: async () => ({ providerAccountId: 'substituted', credentialRevision: null }),
    });
    expect(result).toEqual({ status: 'recovery_superseded', reason: 'usage_limit_reset_account_changed' });
    expect(checkAccount).not.toHaveBeenCalled();
    expect(http.post).not.toHaveBeenCalled();
  });

  it('refuses Pending when the quota account is substituted after a ready provider check', async () => {
    const classification: ConnectedServiceRuntimeFailureClassification = {
      kind: 'usage_limit', limitCategory: 'usage_limit', serviceId, profileId: 'account-1', groupId: null,
      resetsAtMs: 200, retryAfterMs: null, quotaScope: 'account', providerLimitId: null,
      action: null, planType: null, rateLimits: null, source: 'structured_provider_error',
      sourceProviderAccountId: 'quota-subject',
    };
    let providerAccountId = 'quota-subject';
    const result = await continueAccountQualifiedSessionAfterUsageLimitReset({
      continuation: { ...fixture(), checkAccount: async () => {
        providerAccountId = 'substituted';
        return 'ready';
      } },
      classification,
      readActiveBinding: () => undefined,
      readAccount: async () => ({ providerAccountId, credentialRevision: null }),
    });
    expect(result).toMatchObject({ status: 'recovery_superseded' });
    expect(http.post).not.toHaveBeenCalled();
  });

  it('does not admit an attempt cancelled during Session lookup', async () => {
    const input = fixture();
    let current = true;
    const read = http.get.getMockImplementation()!;
    http.get.mockImplementation(async (...args: unknown[]) => {
      const result = await read(...args);
      if (String(args[0]).includes(`/v2/sessions/${sessionId}`)) current = false;
      return result;
    });
    expect(await continueSessionAfterUsageLimitReset({ ...input, isCurrent: () => current }))
      .toMatchObject({ status: 'superseded' });
    expect(http.post).not.toHaveBeenCalled();
  });

  it.each([
    { latestTurnStatus: 'completed' as const },
    { latestTurnId: 'newer-canonical-turn' },
    { lastRuntimeIssue: { ...issue, agentTurnId: 'newer-turn', occurredAt: 120 } },
    { lastRuntimeIssue: { ...issue, usageLimit: { ...issue.usageLimit!, connectedService: {
      serviceId, profileId: 'account-2', groupId: null,
    } } } },
  ])('suppresses newer turn or account evidence found at admission: %j', async (fresh) => {
    const input = fixture();
    const read = http.get.getMockImplementation()!;
    http.get.mockImplementation(async (url: string) => url.includes(`/v2/sessions/${sessionId}`)
      ? { status: 200, data: { session: { ...input.rawSession, ...fresh } } } : read(url));
    expect(await continueSessionAfterUsageLimitReset(input)).toMatchObject({ status: 'suppressed' });
    expect(http.post).not.toHaveBeenCalled();
  });

  it('retains one Pending identity across retry without reconstructing the interrupted input', async () => {
    const input = fixture();
    await continueSessionAfterUsageLimitReset(input);
    http.post.mockResolvedValueOnce({ status: 200, data: { didWrite: false, terminal: false } });
    expect(await continueSessionAfterUsageLimitReset(input)).toEqual({ status: 'continued' });
    expect(http.post.mock.calls[1]?.[1]).toEqual(http.post.mock.calls[0]?.[1]);
  });

  it('honors Home suppression when the failed turn is cancelled during Pending admission', async () => {
    const input = fixture();
    http.post.mockResolvedValue({ status: 200, data: { didWrite: false, terminal: false, suppressed: true } });
    expect(await continueSessionAfterUsageLimitReset(input)).toMatchObject({ status: 'suppressed' });
  });

  describe('while helpers of the stopped turn still work', () => {
    const helpersWork = { runtimeActivityState: 'active', runtimeActivityActiveCount: 2, runtimeActivityObservedAt: 90, runtimeActivityRevision: 3 } as const;
    const noHelpers = { ...helpersWork, runtimeActivityState: 'idle', runtimeActivityActiveCount: 0 } as const;
    const queued = (kind: 'enqueue' | 'steer_if_active') => ({ localId: 'waiting-message', status: 'queued', createdAt: 95, requestedAction: { v: 1, kind } });
    const withQueue = (session: Partial<RawSessionRecord>, pending: readonly unknown[]) => {
      const input = fixture(session);
      const read = http.get.getMockImplementation()!;
      http.get.mockImplementation(async (url: string) => url.endsWith('/pending') ? { status: 200, data: { pending } } : read(url));
      return input;
    };

    it('goes on although a message waits for the helpers, once', async () => {
      const input = { ...withQueue(helpersWork, [queued('enqueue')]), pendingQueueDeliveryTiming: 'after_runtime_idle' as const };
      expect(await continueSessionAfterUsageLimitReset(input)).toEqual({ status: 'continued' });
      expect(await continueSessionAfterUsageLimitReset(input)).toEqual({ status: 'continued' });
      expect(http.post.mock.calls.map(([, body]) => [body.deliveryMode, body.requestedAction])).toEqual([
        [undefined, { v: 1, kind: 'send_now' }], [undefined, { v: 1, kind: 'send_now' }]]);
      expect(new Set(http.post.mock.calls.map(([, body]) => body.localId)).size).toBe(1);
    });

    it.each([
      ['the helpers are done', noHelpers, [queued('enqueue')], 'after_runtime_idle'],
      ['messages don\u2019t wait for helpers', helpersWork, [queued('enqueue')], 'after_foreground_ready'],
      ['the message may join the helpers\u2019 work', helpersWork, [queued('steer_if_active')], 'after_runtime_idle'],
      ['the Session is stopped', { ...helpersWork, active: false }, [queued('enqueue')], 'after_runtime_idle'],
      ['nothing is queued', helpersWork, [], 'after_runtime_idle'],
    ] as const)('asks Home for the continuation first and leaves any queued message in place when %s', async (_case, session, pending, pendingQueueDeliveryTiming) => {
      const input = withQueue(session, pending);
      // A conditional continuation would lose to the queued row at Home. The
      // exact send-now asks Home to start only the continuation, leaving the row under its existing policy.
      http.post.mockImplementation(async (_url, body) => {
        const suppressed = pending.length > 0 && body.deliveryMode !== undefined;
        return { status: 200, data: { didWrite: !suppressed, terminal: false, suppressed } };
      });
      expect(await continueSessionAfterUsageLimitReset({ ...input, pendingQueueDeliveryTiming })).toEqual({ status: 'continued' });
      expect(http.post).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining('/pending'),
        expect.objectContaining({
          localId: expect.stringMatching(/^connected-service-continuation:/),
          requestedAction: { v: 1, kind: 'send_now' },
          content: { t: 'plain', v: expect.objectContaining({
            role: 'user', content: { type: 'text', text: USAGE_LIMIT_CONTINUATION_RESUME_PROMPT },
          }) },
        }),
        expect.anything(),
      );
      expect(postedModes()).toEqual([undefined]);
    });

    it('goes on after an account switch, too', async () => {
      withQueue(helpersWork, [queued('enqueue')]);
      const result = await createConnectedServiceContinuationHandler({ credentials, interruptedOriginId: 'interrupted-turn', resumePromptMode: 'standard',
        pendingQueueDeliveryTiming: 'after_runtime_idle', resolveInterruption: () => 'provider_failed_turn',
      })({ sessionId, attemptId: 'switch', action: 'hot_applied', switchReason: 'automatic_runtime_failure' });
      expect(result).toMatchObject({ status: 'enqueued' });
      expect(postedModes()).toEqual([undefined]);
    });
  });

  it('honors continuation turned off during an owned usage-limit wait', async () => {
    const input = fixture();
    const currentRecovery = { ...recovery, resumePromptMode: 'custom' as const };
    input.metadata.sessionUsageLimitRecoveryV1 = { ...input.metadata.sessionUsageLimitRecoveryV1, ...recovery, resumePromptMode: 'off' };
    const read = http.get.getMockImplementation()!;
    const freshMetadata = { ...input.metadata, sessionUsageLimitRecoveryV1: { ...recovery, resumePromptMode: 'off' } };
    http.get.mockImplementation(async (url: string) => url.includes(`/v2/sessions/${sessionId}`)
      ? { status: 200, data: { session: { ...input.rawSession, metadata: JSON.stringify(freshMetadata) } } } : read(url));
    expect(await continueSessionAfterUsageLimitReset({ ...input, recovery: currentRecovery,
      customResumePrompt: 'Continue from the authoritative custom mode' })).toMatchObject({ status: 'disabled' });
    expect(postedModes()).toEqual(['queued_user_input_only']);
  });

  it('goes on with the choice given to Check now while the Home still shows the wait as off', async () => {
    const input = fixture();
    const read = http.get.getMockImplementation()!;
    const metadata = { ...input.metadata, sessionUsageLimitRecoveryV1: { ...recovery, resumePromptMode: 'off' as const } };
    http.get.mockImplementation(async (url: string) => url.includes(`/v2/sessions/${sessionId}`)
      ? { status: 200, data: { session: { ...input.rawSession, metadata: JSON.stringify(metadata) } } } : read(url));
    expect(await continueSessionAfterUsageLimitReset({ ...input, metadata, resolveResumePromptMode: async () => 'off',
      requestedResumePromptMode: 'standard' })).toEqual({ status: 'continued' });
  });

  it('reads current policy at continuation and leaves an unreadable policy retryable', async () => {
    const input = fixture();
    const read = http.get.getMockImplementation()!;
    let policyAvailable = false;
    http.get.mockImplementation(async (url: string) => {
      if (url.endsWith('/continuation-policy')) {
        if (!policyAvailable) throw new Error('Home policy unavailable');
        return { data: { resumePromptMode: 'off' } };
      }
      return read(url);
    });
    const continuation = { ...input, resolveResumePromptMode: () => resolveRoutedUsageLimitRecoveryResumePromptMode({
      loadGroupPolicy: async () => (await http.get('/continuation-policy')).data,
    }) };
    await expect(continueSessionAfterUsageLimitReset(continuation)).rejects.toThrow('Home policy unavailable');
    expect(http.post).not.toHaveBeenCalled();
    policyAvailable = true;
    expect(await continueSessionAfterUsageLimitReset(continuation)).toMatchObject({ status: 'disabled' });
    expect(postedModes()).toEqual(['queued_user_input_only']);
  });

  it('does not continue after the qualified Session account binding changes', async () => {
    const input = fixture();
    input.metadata.connectedServices.bindingsByServiceId[serviceId]!.profileId = 'replacement-account';
    expect(await continueSessionAfterUsageLimitReset(input)).toEqual({ status: 'superseded', reason: 'usage_limit_reset_binding_changed' });
    expect(http.post).not.toHaveBeenCalled();
  });

  it.each(['cancelled', 'exhausted', 'paused'] as const)('does not revive a terminal owned attempt: %s', async (status) => {
    const input = fixture();
    expect(await continueSessionAfterUsageLimitReset({ ...input, recovery: { ...recovery, status } }))
      .toMatchObject({ status: 'superseded' });
    expect(http.post).not.toHaveBeenCalled();
  });

  it.each([
    ['Resume the interrupted work', 'Resume the interrupted work'],
    ['', USAGE_LIMIT_CONTINUATION_RESUME_PROMPT],
    ['   ', USAGE_LIMIT_CONTINUATION_RESUME_PROMPT],
  ])('freezes custom continuation or its default before Pending custody (%j)', async (customResumePrompt, expectedPrompt) => {
    const input = fixture();
    const customRecovery = { ...recovery, resumePromptMode: 'custom' as const };
    input.metadata.sessionUsageLimitRecoveryV1 = { ...input.metadata.sessionUsageLimitRecoveryV1, ...customRecovery };
    await continueSessionAfterUsageLimitReset({ ...input, recovery: customRecovery,
      customResumePrompt });
    expect(http.post.mock.calls[0]?.[1]).toMatchObject({ content: { t: 'plain', v: { content: {
      type: 'text', text: expectedPrompt,
    } } } });
  });

  it('waits for the Home to confirm the message when the answer takes a moment', async () => {
    const input = fixture();
    // The HTTP client gives up at the request's own timeout, as axios does.
    http.post.mockImplementation(async (_url: string, _body: unknown, config: { timeout: number }) => {
      if (config.timeout < 200) throw new Error('timeout exceeded');
      return { status: 200, data: { didWrite: true, terminal: false } };
    });
    expect(await continueSessionAfterUsageLimitReset(input)).toEqual({ status: 'continued' });
  });

  it('does not report continued when Pending acceptance is unknown', async () => {
    const input = fixture();
    http.post.mockRejectedValue(new Error('acknowledgement lost'));
    await expect(continueSessionAfterUsageLimitReset(input)).rejects.toThrow('continuation_prompt_send_failed:timeout');
  });

  it('preserves already-admitted input when cancellation follows acceptance', async () => {
    const input = fixture();
    let current = true;
    http.post.mockImplementation(async () => {
      current = false;
      return { status: 200, data: { didWrite: true, terminal: false } };
    });
    const run = () => continueSessionAfterUsageLimitReset({ ...input, isCurrent: () => current });
    expect(await run()).toEqual({ status: 'continued' });
    expect(await run()).toMatchObject({ status: 'superseded' });
    expect(http.post).toHaveBeenCalledOnce();
  });

  it('uses the canonical failed turn when the issue has no native turn id', async () => {
    const input = fixture({ lastRuntimeIssue: { ...issue, agentTurnId: undefined } });
    expect(await continueSessionAfterUsageLimitReset(input)).toEqual({ status: 'continued' });
  });

  it('does not resurrect an old issue after a completed turn', async () => {
    expect(await continueSessionAfterUsageLimitReset(fixture({ latestTurnStatus: 'completed' })))
      .toMatchObject({ status: 'superseded' });
    expect(http.post).not.toHaveBeenCalled();
  });

  it.each([['archived', { archivedAt: 150 }], ['completed since', { latestTurnStatus: 'completed' }]] as const)(
    'does not ask the account about a Session that is %s', async (_name, session) => {
      const checkAccount = vi.fn(async () => 'waiting' as const);
      expect(await continueSessionAfterUsageLimitReset({ ...fixture(session), nowMs: 150, checkAccount })).toMatchObject({ status: 'superseded' });
      expect(checkAccount).not.toHaveBeenCalled();
    });

  it.each([
    ['ready', 200, 'continuation_enqueued'], ['waiting', 200, 'not_ready'], ['unavailable', 200, 'not_ready'],
    ['reconnect_required', 200, 'reconnect_required'], ['cannot_check', 200, 'not_ready'],
    ['ready', null, 'continuation_enqueued'], ['cannot_check', null, 'continuation_cancelled'], ['unavailable', null, 'not_ready'],
  ] as const)('lets the account answer %s decide before the reset (reset at %s)', async (answer, resetAtMs, status) => {
    const input = fixture({ lastRuntimeIssue: { ...issue, usageLimit: { ...issue.usageLimit!, resetAtMs } } });
    const waiting = { ...recovery, resetAtMs };
    input.metadata.sessionUsageLimitRecoveryV1 = { ...input.metadata.sessionUsageLimitRecoveryV1, resetAtMs };
    input.rawSession.metadata = JSON.stringify(input.metadata);
    expect(await continueAccountQualifiedSessionAfterUsageLimitReset({
      classification: { kind: 'usage_limit', limitCategory: 'usage_limit', serviceId, profileId: 'account-1', groupId: null,
        resetsAtMs: resetAtMs, retryAfterMs: null, quotaScope: 'account', providerLimitId: null, planType: null, rateLimits: null,
        source: 'structured_provider_error', sourceProviderAccountId: 'quota-subject' },
      readAccount: async () => ({ providerAccountId: 'quota-subject', credentialRevision: null }), readActiveBinding: () => undefined,
      continuation: { ...input, recovery: waiting, nowMs: 150, checkAccount: async () => answer },
    })).toMatchObject({ status });
    expect(http.post).toHaveBeenCalledTimes(status === 'continuation_enqueued' ? 1 : 0);
  });

  it('waits until the reset, then starts only the queued message when resume prompts are off', async () => {
    const input = fixture();
    expect(await continueSessionAfterUsageLimitReset({ ...input, nowMs: 199 })).toEqual({ status: 'not_ready' });
    expect(await continueSessionAfterUsageLimitReset({ ...input, nowMs: 199, recovery: { ...recovery, resumePromptMode: 'off' } }))
      .toEqual({ status: 'not_ready' });
    expect(http.post).not.toHaveBeenCalled();
    expect(await continueSessionAfterUsageLimitReset({ ...input, recovery: { ...recovery, resumePromptMode: 'off' } }))
      .toMatchObject({ status: 'disabled' });
    const unownedRecovery = { ...recovery, issueFingerprint: 'usage-limit:claude:interrupted-turn:100:200', runtimeAuthRecoveryAttemptId: undefined };
    input.metadata.sessionUsageLimitRecoveryV1 = { ...input.metadata.sessionUsageLimitRecoveryV1, ...unownedRecovery, resumePromptMode: 'off' };
    input.rawSession.metadata = JSON.stringify(input.metadata);
    expect(await continueSessionAfterUsageLimitReset({ ...input, recovery: unownedRecovery }))
      .toMatchObject({ status: 'disabled' });
    expect(postedModes()).toEqual(['queued_user_input_only', 'queued_user_input_only']);
    // The Session went on or was archived meanwhile: nothing is asked.
    expect(await continueSessionAfterUsageLimitReset({ ...fixture({ latestTurnStatus: 'completed' }), recovery: unownedRecovery }))
      .toMatchObject({ status: 'superseded' });
    expect(http.post).toHaveBeenCalledTimes(2);
    // An older Home doesn't know the request; the message stays queued and nothing is tried again.
    http.post.mockRejectedValue(Object.assign(new Error('Bad request'), { isAxiosError: true, response: { status: 400, data: { error: 'invalid-params' } } }));
    expect(await continueSessionAfterUsageLimitReset({ ...fixture(), recovery: { ...recovery, resumePromptMode: 'off' } }))
      .toMatchObject({ status: 'disabled' });
  });
});
