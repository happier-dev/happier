import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { accountSettingsParse, buildQualifiedPluginContributionKey, SPAWN_SESSION_ERROR_CODES, type SessionRuntimeIssueV1, type SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import type { AgentSessionOpenRequest, AgentSessionRuntimeContext, AgentSessionSendRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import { afterAll, expect, it, vi } from 'vitest';

import { createPiAgentRuntime } from '../../../../../../packages/plugins/pi/src/agent/runtime/engine';
import { hostBoundaries } from '../../../../../../packages/plugins/pi/src/agent/runtime/nativeProcess.test-support';
import { PI_OPENAI_CODEX_REQUEST_AUTH_PURPOSE_ID, PI_QUALIFIED_CONNECTED_ACCOUNT_PURPOSES } from '../../../../../../packages/plugins/pi/src/agent/auth/services/qualifiedPurposes';
import { PI_REQUEST_AUTH_CAPABILITY_PATH_ENV } from '../../../../../../packages/plugins/pi/src/agent/auth/services/requestAuth';
import { ConnectedServiceAuthGroupSwitchCoordinator, InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry, type ConnectedServiceAuthGroupSwitchState } from '@/daemon/connectedServices/accountGroups/switching/ConnectedServiceAuthGroupSwitchCoordinator';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { recoverConnectedServiceRuntimeFailure } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailure';
import { authorizeConnectedServiceRuntimeAuthFailureSource, handleConnectedServiceRuntimeAuthFailureForSession } from '@/daemon/connectedServices/runtimeAuth/handleConnectedServiceRuntimeAuthFailureForSession';
import { ConnectedServiceTemporaryThrottleRetryScheduler } from '@/daemon/connectedServices/runtimeAuth/temporaryThrottleRetryScheduler';
import { createRecoveringAgentSessionRuntime } from '@/agent/runtime/bridges/executionRun/hostRuntime/recovery';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { registerRunnerTerminationHandlers } from '@/agent/runtime/lifecycle/runnerTerminationHandlers';
import { createNativeAgentSessionInteractionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { runPermissionModePromptLoop } from '@/agent/runtime/runPermissionModePromptLoop';
import { runSessionLoopLifecycle } from '@/agent/runtime/session/loop/lifecycle';
import { readDeclaredCatalogConnectedAccountServiceIds } from '@/agent/catalog/registry';
import { HAPPIER_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY, serializeSessionConnectedServicesBindingsForEnv } from '@/agent/runtime/sessionConnectedServicesBindingsEnv';
import { buildConnectedServiceAuthGroupObservedFailureMemberState } from '@/daemon/connectedServices/accountGroups/runtimeState/buildConnectedServiceAuthGroupObservedFailureMemberState';
import { createLifecycleParams, createMetadata, resolveEmptyLifecyclePromptPlan } from '@/agent/runtime/session/loop/lifecycle.testkit';
import { HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY, serializeConnectedServiceChildSelectionValues } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { createDeferred } from '@/testkit/async/deferred';
import { installEmptyProjectAccountRowsHttpBoundary } from '@/testkit/http/projectAccountRows';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveBackendEngineAdapterResolution } from './engineRegistry';
import { createDaemonControlApp } from '@/daemon/controlServer';
import { SessionMessageContentSchema, UserMessageSchema } from '@/api/types';
import type { enqueuePendingQueueV2MessageViaHttp } from '@/api/session/pendingQueueV2Transport';
import { continueSingleAccountUsageLimitReset } from '@/daemon/connectedServices/continuation/continueSessionAfterUsageLimitReset';
import { GENERIC_CONTINUATION_RESUME_PROMPT, USAGE_LIMIT_CONTINUATION_RESUME_PROMPT } from '@/daemon/connectedServices/continuation/continuationResumePrompt';
import { answerLatestTurnInputsRead, createTurnInputFixture } from '@/testkit/backends/latestTurnInputs';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createConnectedServiceContinuationMessageDispatcher } from '@/daemon/connectedServices/continuation/createConnectedServiceContinuationMessageDispatcher';
import { resolveConnectedServiceContinuationOriginId } from '@/daemon/connectedServices/continuation/switchRecovery';
import { RuntimeAuthRecoveryScheduler } from '@/daemon/connectedServices/runtimeAuth/RuntimeAuthRecoveryScheduler';
import { buildRuntimeAuthUsageLimitRecoveryProjection } from '@/daemon/connectedServices/runtimeAuth/projection/connectedServiceRuntimeAuthRecoveryUsageLimitMetadata';
import { checkRuntimeAuthUsageLimitRecovery } from '@/daemon/connectedServices/runtimeAuth/checkRuntimeAuthUsageLimitRecovery';
import { createSessionUsageLimitRecoveryRuntime } from '@/session/usageLimitRecoveryControls/createSessionUsageLimitRecoveryRuntime';
import { mergeUsageLimitRecoveryFieldIntoMetadata } from '@/session/usageLimitRecoveryControls/mergeUsageLimitRecoveryFieldIntoMetadata';
import { routeRuntimeAuthUsageLimitRecoveryCheckNow } from '@/session/usageLimitRecoveryControls/runtimeAuthUsageLimitRecoveryControl';
import { classifySelectedConnectedServiceRuntimeFailure } from '@/daemon/connectedServices/runtimeAuth/sanitizeConnectedServiceRuntimeFailureClassification';

const { notify, outbox } = vi.hoisted(() => ({ notify: vi.fn(), outbox: { path: '' } }));
vi.mock('@/daemon/controlClient', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  notifyDaemonConnectedServiceRuntimeAuthFailure: notify,
}));
vi.mock('@/configuration', async importOriginal => {
  const actual = await importOriginal<typeof import('@/configuration')>();
  return { ...actual, configuration: Object.create(actual.configuration, {
    activeServerDir: { get: () => outbox.path || actual.configuration.activeServerDir },
  }) };
});

const openai = PI_QUALIFIED_CONNECTED_ACCOUNT_PURPOSES.find(row => row.purpose === 'openai-api-key')!;
const anthropic = PI_QUALIFIED_CONNECTED_ACCOUNT_PURPOSES.find(row => row.purpose === 'anthropic-api-key')!;
const chatgpt = PI_QUALIFIED_CONNECTED_ACCOUNT_PURPOSES.find(row => row.purpose === PI_OPENAI_CODEX_REQUEST_AUTH_PURPOSE_ID)!;
const otherServiceId = buildQualifiedPluginContributionKey(anthropic.service);
const providerSessionId = '01a221eb-92f1-724c-a468-7d220e4cf02d';

afterAll(() => pluginReloadController.shutdown());

it.each([
  { scope: 'session', status: 403, solo: false },
  { scope: 'session', status: 429, solo: false },
  { scope: 'session', status: 403, solo: true },
  { scope: 'session', status: 429, solo: true },
  { scope: 'run', status: 429, solo: false },
  { scope: 'session', status: 429, solo: false, control: 'check' },
  { scope: 'session', status: 429, solo: false, control: 'resume' },
  { scope: 'session', status: 429, solo: false, control: 'check', reverseBindings: true },
  { scope: 'session', status: 429, solo: false, control: 'resume', reverseBindings: true },
  { scope: 'session', status: 429, solo: false, timed: true },
  { scope: 'session', status: 429, solo: false, timed: true, oneMemberPool: true },
  { scope: 'session', status: 429, solo: false, timed: true, oneMemberPool: true, control: 'resume now' },
  { scope: 'session', status: 429, solo: false, timed: true, oneMemberPool: true, duringWait: 'new input' },
  { scope: 'session', status: 429, solo: false, timed: true, oneMemberPool: true, duringWait: 'stop' },
  { scope: 'session', status: 429, solo: true, timed: true },
  { scope: 'session', status: 429, solo: false, shortThrottle: true },
  { scope: 'session', status: 429, solo: false, subscription: true, reverseBindings: true },
] as const)('recovers a Pi $scope after HTTP $status (single account: $solo, control: $control, timed: $timed, one-member pool: $oneMemberPool, during wait: $duringWait, subscription: $subscription, reverse bindings: $reverseBindings, short throttle: $shortThrottle)', async row => {
  const { scope, status, solo } = row;
  const control = 'control' in row ? row.control : undefined;
  const timed = 'timed' in row && row.timed;
  const oneMemberPool = 'oneMemberPool' in row && row.oneMemberPool;
  const duringWait = 'duringWait' in row ? row.duringWait : undefined;
  const shortThrottle = 'shortThrottle' in row && row.shortThrottle;
  const simulateTime = timed || shortThrottle;
  const subscription = 'subscription' in row && row.subscription;
  const selectedPurpose = subscription ? chatgpt : openai;
  const serviceId = buildQualifiedPluginContributionKey(selectedPurpose.service);
  const provider = selectedPurpose.native.providerId;
  const model = subscription ? chatgpt.native.startupModel : 'gpt-4.1-nano';
  const cwd = await mkdtemp(join(tmpdir(), 'happier-pi-pool-'));
  const signal = new AbortController().signal;
  const restoreHttp = installEmptyProjectAccountRowsHttpBoundary();
  outbox.path = cwd;
  const sessionId = 'pi-pool-session';
  const runId = 'pi-pool-run';
  const groupId = 'openai-pool';
  const nowMs = control || simulateTime ? () => Date.now() : () => 1_000;
  const retrySeconds = 75;
  const revision = 'csr_abcdefghijklmnopqrstuv';
  let expectedResetAtMs: number | undefined;
  let pool: ConnectedServiceAuthGroupSwitchState = {
    serviceId, groupId, activeProfileId: 'primary', generation: 1,
    ...(oneMemberPool ? { credentialRevision: revision } : {}),
    policy: { ...DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, strategy: 'priority', autoSwitch: true },
    members: (oneMemberPool ? ['primary'] : ['primary', 'backup'])
      .map((profileId, priority) => ({ profileId, priority, enabled: true, createdAtMs: 1 })),
    memberStatesByProfileId: new Map(),
  };
  const coordinator = new ConnectedServiceAuthGroupSwitchCoordinator({
    leases: new InMemoryConnectedServiceAuthGroupSwitchLeaseRegistry(),
    nowMs, loadState: async () => pool,
    ...(oneMemberPool ? { probeQuotaSnapshotsForGroup: async ({ profileIds }) => ({
      status: 'complete' as const, requestedProfileCount: profileIds.length,
      completedProfileCount: profileIds.length, readProfileCount: 0, profilesWithoutQuotaReader: profileIds,
    }) } : {}),
    ...(control || oneMemberPool ? { recordObservedFailureState: async failure => {
      const profileId = failure.observedProfileId;
      if (!profileId) throw new Error('Missing refused pool member');
      const observed = buildConnectedServiceAuthGroupObservedFailureMemberState({
        ...failure, existing: pool.memberStatesByProfileId.get(profileId) ?? {},
        cooldownMs: pool.policy.cooldownMs, planType: failure.planType,
        observedAtMs: failure.replayedFailureObservedAtMs ?? nowMs(),
      });
      pool = { ...pool, memberStatesByProfileId: new Map(pool.memberStatesByProfileId).set(profileId, observed) };
    } } : {}),
    commitSwitch: async ({ toProfileId }) => (pool = { ...pool, activeProfileId: toProfileId, generation: pool.generation + 1 }),
    applyGeneration: async () => ({ ok: true, mode: 'restart_resume' }),
  });
  const selection = { kind: 'group', serviceId, groupId, activeProfileId: 'primary', fallbackProfileId: oneMemberPool ? 'primary' : 'backup',
    generation: 1, policy: null, credentialRevision: revision } as const;
  const singleSelection = { kind: 'profile', serviceId, profileId: 'primary', credentialRevision: revision } as const;
  const otherSelection = { ...selection, serviceId: otherServiceId, groupId: 'unrelated-pool' };
  const identity = { plugin: { id: 'happier.agent.pi', version: '0.0.0' }, agent: { id: 'pi' } };
  const runtime = await createPiAgentRuntime({ ...identity, signal });
  if (!runtime.sessions) throw new Error('Pi does not provide Session operations');
  const sessions = runtime.sessions;
  const configuration = { model: { value: `${provider}/${model}`, updatedAtMs: 1 }, mode: { value: null, updatedAtMs: 0 },
    permissionIntent: { value: 'read-only' as const, updatedAtMs: 0 }, options: {} };

  const request = { cwd, configuration, sessionId,
    launchEnvironment: { values: { PI_CODING_AGENT_DIR: cwd }, unset: [] } };
  const initialRequest = { ...request, kind: 'create' as const };
  const processes: ReturnType<typeof hostBoundaries>[] = [];

  // Pi's RPC process and credential store are the boundaries. The native runtime
  // prepares the login from its actual qualified model purpose on every open.
  const capabilityPath = (profileId: string) => join(cwd, `${profileId}-capability.json`);
  async function open(openRequest: AgentSessionOpenRequest) {
    const process = hostBoundaries(signal, { sessionId: providerSessionId,
      sessionFile: join(cwd, 'native.jsonl'), messageCount: 1, model: { id: model, provider } });
    const accounts = {
      ...process.context.services.connectedAccounts,
      async getBinding(purpose) {
        const row = [selectedPurpose, anthropic].find(item => item.purpose === purpose);
        if (!row || (scope === 'session' && row !== selectedPurpose)) return null;
        const accountId = row === selectedPurpose ? pool.activeProfileId! : 'anthropic-profile';
        return { purpose, service: row.service, account: { service: row.service, accountId },
          target: { kind: 'account', displayName: accountId } };
      },
      async materialize(purpose) {
        const env: Record<string, string> = purpose === openai.purpose
          ? { OPENAI_API_KEY: `test-${pool.activeProfileId}` }
          : { ANTHROPIC_API_KEY: 'test-unrelated' };
        return { kind: 'environment', env };
      },
    } satisfies AgentSessionRuntimeContext['services']['connectedAccounts'];
    const context = { ...process.context, ...identity, services: { ...process.context.services, connectedAccounts: accounts } };
    const conversation = await sessions.open(subscription ? { ...openRequest, launchEnvironment: {
      values: { ...openRequest.launchEnvironment?.values, [PI_REQUEST_AUTH_CAPABILITY_PATH_ENV]: capabilityPath(pool.activeProfileId!) },
      unset: openRequest.launchEnvironment?.unset ?? [],
    } } : openRequest, context);
    processes.push(process);
    return { conversation, process, context };
  }

  const prompt = (turnId: string, text: string): AgentSessionSendRequest => ({
    inputIds: [turnId], input: { text }, delivery: { kind: 'newTurn', turnId },
  });
  async function emitThrottledAttempt(process: ReturnType<typeof hostBoundaries>, remainingSeconds: number) {
    const message = {
      role: 'assistant', provider, model, content: [], stopReason: 'error',
      errorMessage: `429 ${JSON.stringify({
        error: { code: 'rate_limit_exceeded', message: `Rate limit reached for gpt-4.1 on requests per minute. Please try again in ${remainingSeconds}s.` },
        headers: { 'retry-after': String(remainingSeconds) },
      })}`,
    };
    await process.emit({ type: 'message_end', message });
    await process.emit({ type: 'turn_end', message });
    await process.emit({ type: 'agent_end', messages: [message] });
  }
  async function exhaust(process: ReturnType<typeof hostBoundaries>) {
    await process.emit({ type: 'agent_start' });
    if (!timed) {
      const errorMessage = subscription
        ? 'You have hit your ChatGPT usage limit (plus plan). Try again in ~3 min.'
        : `${status} {"error":{"code":"insufficient_quota","message":"Your inference allowance is depleted."}}`;
      await process.emit({ type: 'message_end', message: { role: 'assistant', provider, model, content: [], stopReason: 'error', errorMessage } });
      await process.emit({ type: 'agent_end', willRetry: false });
      return;
    }
    const firstRefusalAtMs = nowMs();
    expectedResetAtMs = firstRefusalAtMs + retrySeconds * 1_000;
    const delaysMs = [2_000, 4_000, 8_000];
    let elapsedMs = 0;
    for (const [attempt, delayMs] of [...delaysMs, undefined].entries()) {
      vi.setSystemTime(firstRefusalAtMs + elapsedMs);
      await emitThrottledAttempt(process, retrySeconds - elapsedMs / 1_000);
      if (delayMs === undefined) break;
      await process.emit({ type: 'auto_retry_start', attempt: attempt + 1, maxAttempts: delaysMs.length, delayMs });
      elapsedMs += delayMs;
    }
    expect(notify).not.toHaveBeenCalled();
    await process.emit({ type: 'auto_retry_end', success: false });
    expect(notify).not.toHaveBeenCalled();
    await process.emit({ type: 'agent_settled' });
  }
  async function answer(process: ReturnType<typeof hostBoundaries>, text = 'backup answered') {
    await process.emit({ type: 'agent_start' });
    await process.emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } });
    await process.emit({ type: 'agent_end', willRetry: false });
  }
  const promptRecords = (process: ReturnType<typeof hostBoundaries>) => process.write.mock.calls.flatMap(([value]) => (
    isJsonObject(value) && value.type === 'prompt' ? [value.message] : []
  ));
  const expectSelectedLaunch = (process: ReturnType<typeof hostBoundaries>, profileId: string) => {
    const launch = process.spawn.mock.calls[0]![0].launch;
    if (subscription) {
      expect(launch.env?.[PI_REQUEST_AUTH_CAPABILITY_PATH_ENV]).toBe(capabilityPath(profileId));
      expect(launch.env?.OPENAI_API_KEY).toBeUndefined();
    } else {
      expect(launch.env?.OPENAI_API_KEY).toBe(`test-${profileId}`);
    }
    return launch;
  };
  const expectResumedLaunch = (process: ReturnType<typeof hostBoundaries>, profileId = 'backup') => {
    const launch = expectSelectedLaunch(process, profileId);
    const args = launch.args ?? [];
    const sessionArg = args.indexOf('--session');
    expect(args.slice(sessionArg, sessionArg + 2))
      .toEqual(['--session', providerSessionId]);
  };

  let dispose: (() => Promise<void>) | undefined;
  let fixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
  let closeDaemon: (() => Promise<void>) | undefined;
  let scenarioError: unknown;
  try {
    if (simulateTime) vi.useFakeTimers({ toFake: ['Date'] });
    const first = await open(initialRequest);
    dispose = () => Promise.resolve(first.conversation.dispose());
    expectSelectedLaunch(first.process, 'primary');

    if (scope === 'run') {
      const scheduler = new ConnectedServiceTemporaryThrottleRetryScheduler({
        nowMs, store: { read: () => null, write() {} },
        resume: async () => { throw new Error('Pool exhaustion must select the backup'); },
      });
      const run = createRecoveringAgentSessionRuntime({
        session: first.conversation, request: initialRequest, signal,
        openSession: async resume => (await open(resume)).conversation,
        async recover({ diagnostic, interruptedOriginId, signal: recoverySignal }) {
          const classification = classifySelectedConnectedServiceRuntimeFailure(diagnostic, [otherSelection, selection], [otherServiceId, serviceId]);
          if (!classification) return { status: 'failed' };
          const result = await recoverConnectedServiceRuntimeFailure({
            scope: { kind: 'run', runId }, selection, classification, switchCoordinator: coordinator,
            temporaryThrottleScheduler: scheduler, signal: recoverySignal, nowMs, isCurrent: () => !recoverySignal.aborted,
            continuation: { interruptedOriginId, recoveryKind: classification.kind,
              resumePromptMode: 'standard', customResumePrompt: null },
          });
          return result.status === 'continue' && result.rematerialize
            ? { status: 'continue', input: result.input, prepareResume: async () => request.launchEnvironment }
            : { status: 'failed' };
        },
      });
      const outcomes: Array<{ kind: string; turnId: string }> = [];
      const replies: string[] = [];
      const watch = run.watch(event => {
        if (event.kind === 'message-delta') replies.push(event.text);
        if (event.kind === 'turn-complete' || event.kind === 'turn-failed') outcomes.push(event);
      });
      dispose = async () => { watch.dispose(); scheduler.dispose(); await run.dispose(); };
      await expect(run.send(prompt('first', 'Start'))).resolves.toMatchObject({ status: 'admitted' });
      await exhaust(first.process);
      await expect.poll(() => processes[1] && promptRecords(processes[1])).toEqual(['Continue where you left off']);
      const backup = processes[1]!;
      expectResumedLaunch(backup);
      await answer(backup);
      await expect.poll(() => outcomes).toMatchObject([{ kind: 'turn-complete', turnId: 'first' }]);
      expect(replies).toEqual(['backup answered']);
    } else {
      fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
        runtimeOptions: { pluginIds: ['happier.agent.pi'] } });
      const engine = await resolveBackendEngineAdapterResolution('pi', { runtimeRegistry: fixture.registry });
      if (!engine) throw new Error('Pi is unavailable in the admitted catalog');
      const { catalogEntry } = engine.agent;
      const tracked = { trackingKey: legacyPidSessionTrackingKey(114), pid: 114, startedBy: 'daemon' as const, happySessionId: sessionId };
      // Observe the daemon's handoff to Pending at the transport boundary.
      const continueAfterRuntimeAuthSwitch = vi.fn();
      const enable = vi.fn(async () => { throw new Error('Hard exhaustion cannot arm the throttle scheduler'); });
      notify.mockImplementation(async ({ sessionId: id, classification }) => ({ ok: true,
        result: await handleConnectedServiceRuntimeAuthFailureForSession({
          getChildren: () => [tracked], sessionId: id, nowMs, switchCoordinator: coordinator, classification,
          continueAfterRuntimeAuthSwitch, temporaryThrottleRecovery: { enable },
          resolveRegisteredRuntimeAuthFailureSource: async () =>
            ({ serviceId, groupId: solo ? null : groupId, profileId: 'primary', generation: solo ? null : 1, credentialRevision: revision }),
        }),
      }));
      const serviceIds = [...readDeclaredCatalogConnectedAccountServiceIds(catalogEntry)];
      expect(serviceIds).toContain(serviceId);
      expect(serviceIds.length).toBeGreaterThan(1);
      if ('reverseBindings' in row && row.reverseBindings) serviceIds.reverse();
      const selectedBinding = solo
        ? { source: 'connected' as const, selection: 'profile' as const, profileId: 'primary' }
        : { source: 'connected' as const, selection: 'group' as const, groupId };
      const connectedServices = { v: 2 as const, bindingsByServiceId: Object.fromEntries(serviceIds.map(id => [
        id, id === serviceId ? selectedBinding : { source: 'native' as const },
      ])) };
      let storedMetadata = { ...createMetadata(), machineId: 'machine', path: cwd, happyHomeDir: cwd, connectedServices };
      const recordedWaits: SessionUsageLimitRecoveryV1[] = [];
      let latestFailure: SessionRuntimeIssueV1 | undefined;
      let latestCompletedTurnAtMs: number | null = null;
      const observeMetadata = (metadata: typeof storedMetadata) => {
        storedMetadata = metadata;
        const wait = storedMetadata.sessionUsageLimitRecoveryV1;
        if (wait) recordedWaits.push(wait);
      };
      const waitRuntime = control && createSessionUsageLimitRecoveryRuntime({
        sessionId, getMetadata: () => storedMetadata, updateMetadata: async update => observeMetadata(update(storedMetadata) as typeof storedMetadata),
        readContext: async () => null, currentMachineId: null, runRequest: operation => operation(),
        isFeatureEnabled: async () => true, nowMs,
        getAccountSettings: () => accountSettingsParse({ usageLimitRecoverySettingsV1: { v: 1, mode: 'auto_wait' } }),
      });

      async function startSession(native: Awaited<ReturnType<typeof open>>, sendText: string, userMessageSeq: number, localId = `pi-input-${userMessageSeq}`) {
        const base = createLifecycleParams({ sessionId, policyAgentId: 'pi', runPermissionModePromptLoopFn: runPermissionModePromptLoop });
        const metadata = storedMetadata;
        if (waitRuntime || duringWait === 'new input') vi.mocked(base.session.enqueueSessionTurnMutation!).mockImplementation(async mutation => {
          if (mutation.action === 'complete') latestCompletedTurnAtMs = mutation.observedAt;
          if (mutation.action !== 'fail') return;
          latestFailure = mutation.issue;
          await waitRuntime?.observeFailure(mutation.issue);
        });
        base.session.getProjectKey = () => null;
        const operations = createNativeAgentSessionInteractionOperations({
          session: native.conversation, sessionId, cwd,
          context: native.context,
          capabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true },
        });
        const transcript = vi.mocked(base.session.enqueueAgentMessageCommitted!);
        transcript.mockImplementation(async () => ({
          persisted: true, delivered: true, committedSequence: transcript.mock.calls.length,
        }));
        const ready = createDeferred<() => void>();
        const environment = {
          [HAPPIER_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY]: serializeSessionConnectedServicesBindingsForEnv(connectedServices)!,
          [HAPPIER_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: serializeConnectedServiceChildSelectionValues([
            solo ? singleSelection : { ...selection, activeProfileId: pool.activeProfileId!, generation: pool.generation },
          ])!,
        };
        const running = runInHostedSessionScope({ environment }, () => runSessionLoopLifecycle({
          ...base, agentCatalogEntry: catalogEntry, runtime: operations, hookRuntime: operations,
          runtimeDirectory: cwd, runtimeMetadata: metadata,
          resolveFreshSessionSystemPrompt: resolveEmptyLifecyclePromptPlan,
          deps: { ...base.deps, registerRunnerTerminationHandlersFn: registration => {
            const handlers = registerRunnerTerminationHandlers({ ...registration, processLifecycleOwnership: 'caller' });
            ready.resolve(() => { handlers.requestTermination({ kind: 'killSession' }); });
            return handlers;
          } },
        }));
        void running.catch(error => ready.reject(error));
        const stop = await ready.promise;
        const send = (text: string, seq: number, inputId = `pi-input-${seq}`) => {
          base.permissionModeState.messageQueue.push({ text, localId: inputId, userMessageSeq: seq }, { permissionMode: 'default' });
        };
        send(sendText, userMessageSeq, localId);
        return { send, transcript, mutations: vi.mocked(base.session.enqueueSessionTurnMutation!), async stop() { stop(); await running; await operations.resetOrDisposeRuntime(); } };
      }
      async function expectAnswer(
        running: Awaited<ReturnType<typeof startSession>>,
        process: ReturnType<typeof hostBoundaries>,
        text = 'backup answered',
        transcriptStart = 0,
      ) {
        await answer(process, text);
        await expect.poll(() => running.mutations.mock.calls.filter(([mutation]) => mutation.action === 'complete')).toHaveLength(1);
        const replies = new Map(running.transcript.mock.calls.slice(transcriptStart).flatMap(([, message, options]) =>
          message.type === 'message' ? [[options.localId, message.message] as const] : []));
        expect([...replies.values()]).toEqual([text]);
      }

      if (control || simulateTime) {
        const getChildren = () => [tracked];
        const resolveSource = async () => ({ serviceId, groupId: solo ? null : groupId,
          profileId: pool.activeProfileId!, generation: solo ? null : pool.generation, credentialRevision: revision });
        const pending = createDeferred<{ text: string; localId: string }>();
        const dispatchedInputs: Array<{ text: string; localId: string }> = [];
        const continuationProfiles: string[] = [];
        const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'owner-account' })).toString('base64url')}.sig`, encryption: null };
        const dispatcher = createConnectedServiceContinuationMessageDispatcher({
          credentials,
          sendMessage: async ({ message, localId }) => {
            if (!localId) throw new Error('Missing Pending identity');
            // Home admits each Pending local ID once, including retries of the same continuation.
            const admitted = dispatchedInputs.find(input => input.localId === localId);
            if (admitted) {
              expect(admitted.text).toBe(message);
            } else {
              dispatchedInputs.push({ text: message, localId });
              pending.resolve({ text: message, localId });
            }
            return { ok: true, sessionId, localId, waited: false };
          },
        });
        type DaemonAuthFailureInput = Parameters<NonNullable<Parameters<typeof createDaemonControlApp>[0]['handleConnectedServiceRuntimeAuthFailure']>>[0];
        const handleFailure = (input: Omit<Parameters<typeof handleConnectedServiceRuntimeAuthFailureForSession>[0],
          'getChildren' | 'nowMs' | 'switchCoordinator'> & Pick<DaemonAuthFailureInput, 'interruptedOriginId' | 'resumePromptMode'>) =>
          handleConnectedServiceRuntimeAuthFailureForSession({
            ...input, getChildren, nowMs, switchCoordinator: coordinator, resolveRegisteredRuntimeAuthFailureSource: resolveSource,
            continueAfterRuntimeAuthSwitch: async ({ attemptId, activeProfileId }) => {
              continuationProfiles.push(activeProfileId);
              const interruptedOriginId = resolveConnectedServiceContinuationOriginId({
                source: input.recoveryInvocationSource ?? 'daemon_report',
                activeTurnId: null, reportId: input.interruptedOriginId,
              });
              if (!interruptedOriginId) throw new Error('Missing continuation origin');
              await dispatcher.enqueueInterruptedOriginContinuation({
                sessionId, attemptId, interruptedOriginId, interruption: 'provider_failed_turn',
                resumePromptMode: input.resumePromptMode ?? 'standard',
              });
            },
          });
        const resetContinuations: Array<Awaited<ReturnType<typeof continueSingleAccountUsageLimitReset>>> = [];
        const scheduler: RuntimeAuthRecoveryScheduler = new RuntimeAuthRecoveryScheduler({
          nowMs, recover: handleFailure,
          // Home projects completed turns from the runner's published turn mutations.
          ...(duringWait === 'new input' ? { readLatestTurnAtMs: async () => latestCompletedTurnAtMs } : {}),
          ...(timed && solo ? {
            continueAfterUsageLimitReset: async (intent, context) => {
              const result = await continueSingleAccountUsageLimitReset({
                intent, ...context, credentials, machineId: 'machine', scheduler, nowMs,
                readAccount: async () => ({ providerAccountId: null, credentialRevision: revision }),
                readActiveBinding: () => undefined,
              });
              resetContinuations.push(result);
              return result;
            },
          } : {}),
        });
        const app = createDaemonControlApp({
          getChildren, machineId: 'machine', controlToken: 'token', runtimeAuthRecoveryScheduler: scheduler,
          stopSession: async () => ({ status: 'not_found' }),
          spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
          requestShutdown: () => {}, onHappySessionWebhook: () => {},
          authorizeConnectedServiceRuntimeAuthFailure: input => authorizeConnectedServiceRuntimeAuthFailureSource({
            ...input, getChildren, resolveRegisteredRuntimeAuthFailureSource: resolveSource,
          }),
          handleConnectedServiceRuntimeAuthFailure: handleFailure,
          commitRuntimeAuthUsageLimitWait: async attempt => {
            const projection = buildRuntimeAuthUsageLimitRecoveryProjection(attempt);
            if (!projection) throw new Error('Missing daemon wait');
            observeMetadata(mergeUsageLimitRecoveryFieldIntoMetadata({
              latestMetadata: storedMetadata, candidateMetadata: { sessionUsageLimitRecoveryV1: projection },
            }) as typeof storedMetadata);
          },
        });
        closeDaemon = async () => { scheduler.dispose(); await app.close(); };
        notify.mockImplementation(async payload => {
          const result = await app.inject({ method: 'POST', url: '/connected-service-runtime-auth/failure',
            headers: { 'x-happier-daemon-token': 'token' }, payload });
          return result.json();
        });
        const primary = await startSession(first, 'Start', 1);
        dispose = async () => { waitRuntime && waitRuntime.dispose(); await primary.stop(); };
        await expect.poll(() => promptRecords(first.process)).toEqual(['Start']);
        if (shortThrottle) {
          const refusalAtMs = nowMs();
          const delayMs = 2_000;
          await first.process.emit({ type: 'agent_start' });
          await emitThrottledAttempt(first.process, 119);
          await first.process.emit({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs });
          const settlements = () => primary.mutations.mock.calls.flatMap(([mutation]) =>
            mutation.action === 'complete' || mutation.action === 'fail' || mutation.action === 'cancel' ? [mutation.action] : []);
          expect(settlements()).toEqual([]);
          expect(notify).not.toHaveBeenCalled();

          vi.setSystemTime(refusalAtMs + delayMs);
          await expectAnswer(primary, first.process, 'primary answered after retry');
          await first.process.emit({ type: 'auto_retry_end', success: true });
          await first.process.emit({ type: 'agent_settled' });
          expect(settlements()).toEqual(['complete']);
          expect(promptRecords(first.process)).toEqual(['Start']);
          expect(processes).toHaveLength(1);
          expect(pool).toMatchObject({ activeProfileId: 'primary', generation: 1 });
          expect(notify).not.toHaveBeenCalled();
          expect(scheduler.read(sessionId)).toBeNull();
          expect(storedMetadata.sessionUsageLimitRecoveryV1).toBeUndefined();
          expect(dispatchedInputs).toEqual([]);
          return;
        }
        await exhaust(first.process);
        if (timed) {
          await expect.poll(() => primary.mutations.mock.calls.find(([mutation]) => mutation.action === 'fail')?.[0])
            .toMatchObject({ issue: { source: 'usage_limit', usageLimit: {
              resetAtMs: expectedResetAtMs,
              connectedService: { serviceId, profileId: 'primary', groupId: solo ? null : groupId },
            } } });
          await expect.poll(() => notify.mock.calls.at(-1)?.[0]).toMatchObject({
            sessionId, classification: { kind: 'usage_limit', resetsAtMs: expectedResetAtMs, quotaScope: 'account',
              serviceId, profileId: 'primary', groupId: solo ? null : groupId },
          });
        }
        if (timed && solo) {
          await expect(notify.mock.results.at(-1)?.value).resolves.toMatchObject({ ok: true });
          const wait = scheduler.read(sessionId);
          expect(wait).toMatchObject({ status: 'waiting', profileId: 'primary', groupId: null, classification: { resetsAtMs: expectedResetAtMs } });
          expect(wait?.nextRetryAtMs).toBeGreaterThanOrEqual(expectedResetAtMs!);
          expect(storedMetadata.sessionUsageLimitRecoveryV1).toMatchObject({
            status: 'waiting', selectedAuth: { kind: 'profile', serviceId, profileId: 'primary' }, nextCheckAtMs: wait?.nextRetryAtMs,
          });
          expect(recordedWaits.map(wait => wait.selectedAuth.kind)).not.toContain('native');
          const failure = primary.mutations.mock.calls.find(([mutation]) => mutation.action === 'fail')?.[0];
          if (failure?.action !== 'fail' || !wait?.nextRetryAtMs) throw new Error('Missing Pi failure or reset time');
          // The daemon owns this connected account's wait. Home receives its projection
          // and the runner's failure as distinct writes.
          expect(storedMetadata.sessionUsageLimitRecoveryV1).toEqual(buildRuntimeAuthUsageLimitRecoveryProjection(wait));
          const rawSession = createSessionRecordFixture({
            id: sessionId, active: true, encryptionMode: 'plain',
            latestTurnId: failure.turnId, latestTurnStatus: 'failed', latestTurnStatusObservedAt: failure.observedAt,
            lastRuntimeIssue: failure.issue, metadata: JSON.stringify(storedMetadata),
          });
          const projectRead = vi.mocked(axios.get).getMockImplementation()!;
          const projectPost = vi.mocked(axios.post).getMockImplementation()!;
          const inputs = [createTurnInputFixture({ localId: 'pi-input-1', seq: 1 })];
          vi.mocked(axios.get).mockImplementation(async (url, config) => {
            const turnRead = answerLatestTurnInputsRead(url, sessionId, failure.turnId, inputs);
            if (turnRead) return turnRead;
            if (url.endsWith('/v1/account/encryption/currentness')) {
              return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
            }
            if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: rawSession } };
            if (url.endsWith('/pending')) return { status: 200, data: { pending: [] } };
            if (url.includes('/messages/by-local-id/')) {
              throw Object.assign(new Error('Message not found'), { isAxiosError: true, response: { status: 404 } });
            }
            return await projectRead(url, config);
          });
          const admittedInputs: Array<{ text: string; localId: string }> = [];
          vi.mocked(axios.post).mockImplementation(async (url, input: unknown, config) => {
            if (!url.endsWith(`/v2/sessions/${sessionId}/pending`)) return await projectPost(url, input, config);
            const body = input as Parameters<typeof enqueuePendingQueueV2MessageViaHttp>[0]['body'];
            expect(body.requestedAction).toEqual({ v: 1, kind: 'send_now' });
            if (!('content' in body)) throw new Error('Expected plain Pending input');
            const content = SessionMessageContentSchema.parse(body.content);
            if (content.t !== 'plain') throw new Error('Expected a plain Pending message');
            admittedInputs.push({ text: UserMessageSchema.parse(content.v).content.text, localId: body.localId });
            return { status: 200, data: { didWrite: true, terminal: false } };
          });
          await expect(scheduler.wake({ sessionId, reason: 'timer' })).resolves.toEqual({ status: 'waiting' });
          expect(resetContinuations).toEqual([{ status: 'not_ready' }]);
          expect(admittedInputs).toEqual([]);
          vi.setSystemTime(wait.nextRetryAtMs);
          const reset = await scheduler.wake({ sessionId, reason: 'timer' });
          await scheduler.wake({ sessionId, reason: 'timer' });
          expect(resetContinuations, `Daemon wake: ${reset.status}`).toEqual([
            { status: 'not_ready' },
            { status: 'continuation_enqueued', credentialRevision: revision },
          ]);
          expect(admittedInputs).toEqual([{ text: USAGE_LIMIT_CONTINUATION_RESUME_PROMPT, localId: expect.any(String) }]);
          await primary.stop();
          const restored = await open({ ...request, kind: 'resume', providerSessionId });
          expectResumedLaunch(restored.process, 'primary');
          const resumed = await startSession(restored, admittedInputs[0]!.text, 2, admittedInputs[0]!.localId);
          dispose = async () => { waitRuntime && waitRuntime.dispose(); await resumed.stop(); };
          await expect.poll(() => promptRecords(restored.process)).toEqual([USAGE_LIMIT_CONTINUATION_RESUME_PROMPT]);
          await expectAnswer(resumed, restored.process, 'primary answered');
          expect(pool.activeProfileId).toBe('primary');
          expect(processes).toHaveLength(2);
          expect(promptRecords(first.process)).toEqual(['Start']);
          return;
        }
        if (oneMemberPool) {
          await expect(notify.mock.results.at(-1)?.value).resolves.toMatchObject({
            result: { status: 'switch_attempted', result: { status: 'no_eligible_member' } },
          });
          expect(scheduler.read(sessionId)).toMatchObject({
            status: 'waiting', groupId, profileId: 'primary', nextRetryAtMs: expectedResetAtMs,
          });
          expect(storedMetadata.sessionUsageLimitRecoveryV1).toMatchObject({
            status: 'waiting', selectedAuth: { kind: 'group', serviceId, groupId, profileId: 'primary' },
            nextCheckAtMs: expectedResetAtMs,
          });
          const resetAtMs = expectedResetAtMs!;
          vi.setSystemTime(resetAtMs - 1);
          await scheduler.wake({ sessionId, reason: 'timer' });
          expect(dispatchedInputs).toEqual([]);

          if (duringWait === 'stop') {
            await expect(scheduler.cancel({ sessionId, reason: 'session_stopped' })).resolves.toMatchObject({ status: 'cancelled' });
            await primary.stop();
            dispose = undefined;
            vi.setSystemTime(resetAtMs);
            await scheduler.wake({ sessionId, reason: 'timer' });
            expect(continuationProfiles).toEqual([]);
            expect(dispatchedInputs).toEqual([]);
            expect(promptRecords(first.process)).toEqual(['Start']);
            expect(processes).toHaveLength(1);
            return;
          }

          if (duringWait === 'new input') {
            primary.send('A new question', 2);
            await expect.poll(() => promptRecords(first.process)).toEqual(['Start', 'A new question']);
            vi.setSystemTime(resetAtMs);
            await expectAnswer(primary, first.process, 'The new answer', primary.transcript.mock.calls.length);
            await scheduler.wake({ sessionId, reason: 'timer' });
            await scheduler.wake({ sessionId, reason: 'timer' });
            expect(continuationProfiles).toEqual([]);
            expect(dispatchedInputs).toEqual([]);
            expect(promptRecords(first.process)).toEqual(['Start', 'A new question']);
            expect(processes).toHaveLength(1);
            return;
          }

          if (control === 'resume now') {
            await routeRuntimeAuthUsageLimitRecoveryCheckNow({
              sessionId, metadata: storedMetadata, currentIssue: latestFailure,
              checkRuntimeAuthUsageLimitRecovery: request => checkRuntimeAuthUsageLimitRecovery({ scheduler, ...request }),
            });
            expect(nowMs()).toBeLessThan(resetAtMs);
          } else {
            vi.setSystemTime(resetAtMs);
            await scheduler.wake({ sessionId, reason: 'timer' });
            await scheduler.wake({ sessionId, reason: 'timer' });
          }
          expect(new Set(continuationProfiles)).toEqual(new Set(['primary']));
          expect(dispatchedInputs).toEqual([{ text: GENERIC_CONTINUATION_RESUME_PROMPT, localId: expect.any(String) }]);

          await primary.stop();
          const restored = await open({ ...request, kind: 'resume', providerSessionId });
          expectResumedLaunch(restored.process, 'primary');
          const input = dispatchedInputs[0]!;
          const resumed = await startSession(restored, input.text, 2, input.localId);
          dispose = resumed.stop;
          await expect.poll(() => promptRecords(restored.process)).toEqual([GENERIC_CONTINUATION_RESUME_PROMPT]);
          await expectAnswer(resumed, restored.process, 'primary answered');
          expect(pool).toMatchObject({ activeProfileId: 'primary', generation: 1 });
          expect(processes).toHaveLength(2);
          expect(promptRecords(first.process)).toEqual(['Start']);
          return;
        }
        await expect.poll(() => pool.activeProfileId).toBe('backup');
        await expect(notify.mock.results.at(-1)?.value).resolves.toMatchObject({
          result: { status: 'switch_attempted', result: { status: 'switched' } },
        });
        await primary.stop();
        const backup = await open({ ...request, kind: 'resume', providerSessionId });
        expectResumedLaunch(backup.process);
        const firstContinuation = await pending.promise;
        const replacement = await startSession(backup, firstContinuation.text, 2, firstContinuation.localId);
        dispose = async () => { waitRuntime && waitRuntime.dispose(); await replacement.stop(); };
        await expect.poll(() => promptRecords(backup.process)).toEqual(['Continue where you left off']);
        if (timed) {
          expect(nowMs()).toBeLessThan(expectedResetAtMs!);
          await expectAnswer(replacement, backup.process);
          expect(continuationProfiles).toEqual(['backup']);
          expect(dispatchedInputs).toHaveLength(1);
          expect(processes).toHaveLength(2);
          expect(promptRecords(first.process)).toEqual(['Start']);
          return;
        }
        await exhaust(backup.process);
        await expect.poll(() => scheduler.read(sessionId)).toMatchObject({
          status: 'waiting', groupId, profileId: 'backup', lastError: 'no_eligible_member', nextRetryAtMs: null,
        });
        await expect.poll(() => storedMetadata.sessionUsageLimitRecoveryV1).toMatchObject({
          status: 'waiting', selectedAuth: { kind: 'group', serviceId, groupId, profileId: 'backup' },
          runtimeAuthRecoveryAttemptId: expect.any(String),
        });
        expect(recordedWaits.map(wait => wait.selectedAuth.kind)).not.toContain('native');
        if (control === 'resume') {
          const cancelled = await scheduler.cancel({ sessionId });
          expect(cancelled?.status).toBe('cancelled');
          const projection = buildRuntimeAuthUsageLimitRecoveryProjection(cancelled!);
          observeMetadata(mergeUsageLimitRecoveryFieldIntoMetadata({
            latestMetadata: storedMetadata, candidateMetadata: { sessionUsageLimitRecoveryV1: projection },
          }) as typeof storedMetadata);
        }
        // The account owner reports that the last selected key is usable again.
        const memberStatesByProfileId = new Map(pool.memberStatesByProfileId);
        memberStatesByProfileId.set('backup', { quotaSnapshot: {
          capturedAtMs: nowMs(), staleAfterMs: 60_000, effectiveRemainingPercent: 100,
        } });
        pool = { ...pool, memberStatesByProfileId };
        const result = await routeRuntimeAuthUsageLimitRecoveryCheckNow({
          sessionId, metadata: storedMetadata, currentIssue: latestFailure,
          waitAgain: control === 'resume',
          checkRuntimeAuthUsageLimitRecovery: request => checkRuntimeAuthUsageLimitRecovery({ scheduler, ...request }),
        });
        expect({ result, continuationProfiles, inputs: dispatchedInputs.map(input => input.text) }).toEqual({
          result: expect.objectContaining({ ok: true }), continuationProfiles: ['backup', 'backup'],
          inputs: ['Continue where you left off', 'Continue where you left off'],
        });
        await replacement.stop();
        const restored = await open({ ...request, kind: 'resume', providerSessionId });
        expectResumedLaunch(restored.process);
        const input = dispatchedInputs[1]!;
        const resumed = await startSession(restored, input.text, 3, input.localId);
        dispose = async () => { waitRuntime && waitRuntime.dispose(); await resumed.stop(); };
        await expect.poll(() => promptRecords(restored.process)).toEqual(['Continue where you left off']);
        await expectAnswer(resumed, restored.process);
        expect(pool.activeProfileId).toBe('backup');
        expect(processes).toHaveLength(3);
        return;
      }

      const active = await startSession(first, 'Start', 1);
      dispose = async () => { waitRuntime && waitRuntime.dispose(); await active.stop(); };
      await expect.poll(() => promptRecords(first.process)).toEqual(['Start']);
      await exhaust(first.process);
      await expect.poll(() => active.mutations.mock.calls.find(([mutation]) => mutation.action === 'fail')?.[0])
        .toMatchObject({ issue: { source: 'usage_limit' } });
      await expect.poll(() => notify.mock.calls.at(-1)?.[0]).toMatchObject({
        sessionId, classification: { kind: 'usage_limit', serviceId, groupId: solo ? null : groupId,
          ...(solo ? {} : { groupGeneration: 1 }), profileId: 'primary', quotaScope: 'account' },
      });
      if (solo) {
        await expect(notify.mock.results.at(-1)?.value).resolves.toMatchObject({
          result: { status: 'recovery_action_required', action: { kind: 'profile_action_required', reason: 'usage_limit' } },
        });
        expect(enable).not.toHaveBeenCalled();
        expect(continueAfterRuntimeAuthSwitch).not.toHaveBeenCalled();
        expect(promptRecords(first.process)).toEqual(['Start']);
        expect(processes).toHaveLength(1);
        return;
      }
      await expect(notify.mock.results.at(-1)?.value).resolves.toMatchObject({
        result: { status: 'switch_attempted', result: { status: 'switched', activeProfileId: 'backup' } },
      });
      expect(continueAfterRuntimeAuthSwitch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        sessionId, switchReason: 'automatic_runtime_failure',
      }));
      await active.stop();
      dispose = undefined;
      // The daemon restart is the process boundary. It loads the same Pi conversation.
      const next = await open({ ...request, kind: 'resume', providerSessionId });
      expectResumedLaunch(next.process);
      const resumed = await startSession(next, 'Next message', 2);
      dispose = resumed.stop;
      await expect.poll(() => promptRecords(next.process)).toEqual(['Next message']);
      await expectAnswer(resumed, next.process);
    }
    expect(processes).toHaveLength(2);
    expect(promptRecords(first.process)).toEqual(['Start']);
    expect(pool.activeProfileId).toBe('backup');
  } catch (error) {
    scenarioError = error;
    throw error;
  } finally {
    const cleanupErrors: unknown[] = [];
    for (const cleanup of [dispose, closeDaemon, () => fixture?.dispose()]) {
      try {
        await cleanup?.();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    notify.mockReset();
    if (simulateTime) vi.useRealTimers();
    outbox.path = '';
    restoreHttp();
    await rm(cwd, { force: true, recursive: true });
    if (cleanupErrors.length) {
      throw new AggregateError(cleanupErrors, 'Pi test cleanup failed', { cause: scenarioError });
    }
  }
});
