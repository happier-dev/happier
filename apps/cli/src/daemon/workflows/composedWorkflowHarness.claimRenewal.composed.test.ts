import './composedWorkflowHarnessCases.composed.testkit';
import { accountId, currentness, leafLabel, type LeafOutcome, machineId, openRowProgress, projectDirectory, readSessionReadiness, retainedConversationDefaults, rowFor, sealDirectAccepted, sessionId, sessionInputBoundary, step, workflowDaemonProcess, writeSessionReadiness } from './composedWorkflowHarness.composed.testkit';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { randomUUID } from 'node:crypto';
import { AutomationV3WorkerClaimResponseSchema, openWorkflowFinalResultStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1, type WorkflowDefinitionV1 } from '@happier-dev/protocol';
import { executeClaimedRun } from '@/daemon/automation/automationRunExecutor';
import { startAutomationWorker } from '@/daemon/automation/automationWorker';
import { startConnectedAutomationWorker } from '@/daemon/automation/automationWorker.testkit';
import { createAutomationClaimClient } from '@/daemon/automation/automationClaimClient';
import { createWorkflowRunCommittedNotificationHandler } from '@/notifications/activity/dispatchWorkflowRunUpdateNotification';
import { WORKFLOW_CANCEL_REQUESTED_ABORT_REASON } from './coordinator';
import { createWorkflowRunRecoveryReader } from './recovery';
import { createWorkflowRunStorageTestkit, type WorkflowRunStorageTestkit } from './workflowRunStorage.testkit';


describe('composed Workflow front door and claimed execution', () => {

  it.each<{
    expectedState: 'paused' | 'interrupted';
    outcomes: Readonly<Record<string, LeafOutcome>>;
    pauseAfter: string | null;
  }>([
    { expectedState: 'paused', outcomes: {}, pauseAfter: 'first' },
    { expectedState: 'interrupted', outcomes: { first: 'failed' }, pauseAfter: null },
  ])('preserves recoverable custody after a $expectedState parent commit with origin delivery enabled', async ({ expectedState, outcomes, pauseAfter }) => {
    const runId = expectedState === 'paused'
      ? '13131313-1313-4313-8313-131313131313'
      : '14141414-1414-4414-8414-141414141414';
    const directory = await projectDirectory();
    const definition: WorkflowDefinitionV1 = {
      version: 1,
      inputs: [],
      defaults: retainedConversationDefaults(),
      blocks: [step('first'), step('must-not-run')],
      finalOutput: { kind: 'result', producer: { blockId: 'must-not-run', scope: { kind: 'current' } }, path: [] },
    };
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory, deliverResult: true });
    const kit = createWorkflowRunStorageTestkit({
      runId,
      machineId,
      origin: { kind: 'direct', originSessionId: sessionId },
      acceptedEnvelope,
      originDeliveryAckRevision: 0,
    });
    const sessionInput = sessionInputBoundary(outcomes, {
      onObserve: async (label) => {
        if (label === pauseAfter) kit.requestControl('pause_requested');
      },
    });
    const coordinate = workflowDaemonProcess({ storage: kit, sessionInput, directory });

    const coordinated = await coordinate({
      runId,
      attempt: 0,
      expectedRevision: 0,
      accountCurrentness: currentness,
      acceptedEnvelope,
    } as never);
    expect(coordinated, JSON.stringify({ observedInputs: sessionInput.observe.mock.calls.map(([request]) => request.localId) }))
      .toMatchObject({ state: expectedState });

    if (expectedState === 'interrupted') {
      expect(openRowProgress(kit, rowFor(kit, 'first')!).reason).toEqual({
        code: 'session_input_failed', message: 'Provider rejected the required step input',
      });
      expect(rowFor(kit, 'must-not-run')).toBeUndefined();
    }
    expect(kit.run()).toMatchObject({
      state: expectedState,
      workflowCustodyState: 'pending',
      originDeliveryAckRevision: 0,
    });
  });

  it('keeps an admitted Session input through a transient heartbeat error and subsequent confirmed renewal', async () => {
    const directory = await projectDirectory();
    vi.useFakeTimers();
    let finish = () => {};
    try {
      const runId = '12121212-1212-4212-8212-121212121212';
      const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [step('active')] };
      const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' },
        acceptedEnvelope: await sealDirectAccepted({ runId, definition, directory }) });
      let observationStarted = () => {};
      const started = new Promise<void>(resolve => { observationStarted = resolve; });
      const resultReady = new Promise<void>(resolve => { finish = resolve; });
      const sessionInput = sessionInputBoundary();
      let inputSignal: AbortSignal | undefined;
      sessionInput.observe.mockImplementationOnce(async request => {
        inputSignal = request.signal;
        observationStarted();
        await resultReady;
        return { ok: true, sessionId, localId: request.localId, result: { kind: 'final_text', text: 'completed after renewal' } };
      });
      let renewals = 0;
      let renewedAfterFailure = false;
      const running = executeClaimedRun({ machineId, heartbeatMs: 1_000, leaseDurationMs: 30_000,
        claimClient: { heartbeatRun: async () => {
          if (++renewals === 2) throw Object.assign(new Error('lost heartbeat response'), { code: 'ECONNABORTED' });
          if (renewals > 2) renewedAfterFailure = true;
          return Date.now() + 30_000;
        }, failRun: async () => { throw new Error('An admitted direct Run cannot be failed through Automation settlement'); } },
        coordinateWorkflowRun: workflowDaemonProcess({ storage: kit, sessionInput, directory }),
        claimed: { protocol: 'v3', automation: null, accountCurrentness: currentness,
          run: { id: runId, automationId: null, attempt: 0, leaseExpiresAt: Date.now() + 30_000, revision: kit.run().revision, origin: { kind: 'direct' },
            workflowAcceptedSnapshotEnvelope: kit.acceptedEnvelope()!, triggerId: null } },
      });
      await started;
      await vi.advanceTimersByTimeAsync(3_000);
      expect(inputSignal?.aborted).toBe(false);
      expect(renewedAfterFailure).toBe(true);
      finish();
      await running;
      expect(kit.run().state).toBe('succeeded');
      expect(sessionInput.enqueue).toHaveBeenCalledOnce();
      expect(sessionInput.cancel).not.toHaveBeenCalled();
    } finally { finish(); vi.useRealTimers(); }
  });

  it.each([
    { entry: 'executor', order: 'before' },
    { entry: 'executor', order: 'after' },
    { entry: 'worker', order: 'before' },
    { entry: 'worker', order: 'after' },
  ] as const)('settles the same Workflow claim through the $entry when renewal is refused $order the terminal answer', async ({ entry, order }) => {
    vi.stubEnv('HAPPIER_AUTOMATION_HEARTBEAT_MS', '10');
    onTestFinished(() => vi.unstubAllEnvs());
    const directory = await projectDirectory();
    const runId = randomUUID();
    const definition: WorkflowDefinitionV1 = {
      version: 1, inputs: [], defaults: retainedConversationDefaults(), blocks: [step('work')],
      finalOutput: { kind: 'result', producer: { blockId: 'work', scope: { kind: 'current' } }, path: [] },
    };
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory, deliverResult: true });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId,
      origin: { kind: 'direct', originSessionId: sessionId }, acceptedEnvelope });
    const renewalStarted = Promise.withResolvers<void>();
    const renewalMayReturn = Promise.withResolvers<void>();
    const terminalCommitted = Promise.withResolvers<void>();
    const terminalMayReturn = Promise.withResolvers<void>();
    const noticeStarted = Promise.withResolvers<void>();
    const noticeMayReturn = Promise.withResolvers<void>();
    const coordinated = Promise.withResolvers<void>();
    const recoveryRequests: unknown[] = [];
    const storage: Pick<WorkflowRunStorageTestkit, 'execute'> = {
      execute: async (operation, options) => {
        if (operation.operation === 'recovery.list') {
          if (operation.runId) recoveryRequests.push(operation.runId);
          return { candidates: [] };
        }
        const response = await kit.execute(operation, options);
        if (operation.operation === 'transition' && operation.state === 'succeeded') {
          terminalCommitted.resolve();
          if (order === 'before') await terminalMayReturn.promise;
        }
        return response;
      },
    };
    const dispatch = vi.fn(async () => {
      noticeStarted.resolve();
      await noticeMayReturn.promise;
    });
    const sessionInput = sessionInputBoundary({}, { onObserve: async () => await renewalStarted.promise });
    const coordinate = workflowDaemonProcess({ storage, sessionInput, directory, onCommittedTransition:
      createWorkflowRunCommittedNotificationHandler({ dispatch }) });
    const claimed = AutomationV3WorkerClaimResponseSchema.parse({ run: {
      id: runId, automationId: null, attempt: 1, leaseExpiresAt: Date.now() + 120_000, revision: kit.run().revision,
      recipeKind: 'workflow-v2', triggerRetired: false, origin: { kind: 'direct' }, triggerId: null,
      workflowAcceptedSnapshotEnvelope: acceptedEnvelope,
    }, automation: null, accountCurrentness: currentness });
    let sentClaim = false;
    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      if (url.endsWith('/v3/automations/worker/assignments')) return { data: { assignments: [],
        settings: { maxActiveRunsPerMachine: 1 } } };
      if (url.endsWith('/v3/automations/worker/run-lifecycle')) return { data: { sources: [] } };
      return await readSessionReadiness(url);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      if (url.endsWith(`/runs/${runId}/heartbeat`)) {
        renewalStarted.resolve();
        await renewalMayReturn.promise;
        expect(kit.run().state).toBe('succeeded');
        throw Object.assign(new Error('Home refused renewal'), { isAxiosError: true,
          response: { status: 404, data: { error: 'automation_run_not_found_or_not_claimed' } } });
      }
      if (!url.endsWith('/v3/automations/runs/claim')) return await writeSessionReadiness(url, body);
      if (sentClaim) return { data: { run: null, automation: null, accountCurrentness: null } };
      sentClaim = true;
      return { data: claimed };
    });
    const recover = createWorkflowRunRecoveryReader({
      accountId, machineId, storage,
      resolveAccountEncryption: async () => ({ kind: 'available', witness: currentness }),
      reconcileInvocation: async () => { throw new Error('A settled Run has no invocation to recover'); },
    });
    const worker = entry === 'worker' ? startConnectedAutomationWorker(startAutomationWorker, {
      token: 'token', credentials: { token: 'token', encryption: null }, machineId,
      coordinateWorkflowRun: async (claim) => {
        const result = await coordinate(claim);
        coordinated.resolve();
        return result;
      },
      recoverWorkflowRuns: async (id, _requester, signal) => { await recover('control', signal, id); },
    }) : undefined;
    let execution: ReturnType<typeof executeClaimedRun> | undefined;
    const flushResponses = () => new Promise<void>(resolve => setImmediate(resolve));
    try {
      if (worker) {
        await worker.refreshAssignments();
        worker.handleServerUpdate({ id: runId, seq: 1, createdAt: 1, body: {
          t: 'automation-run-updated', runId, automationId: null, state: 'queued', scheduledAt: 1,
          startedAt: null, finishedAt: null, updatedAt: 1, machineId: null, targetMachineId: machineId,
        } });
      } else {
        const claimClient = createAutomationClaimClient({ token: 'token', createPublisherHeader: async () => null });
        const payload = await claimClient.claimRun({ machineId, leaseDurationMs: 120_000 });
        if (!payload.run) throw new Error('Expected the direct Run claim');
        execution = executeClaimedRun({ machineId, claimClient, claimed: payload, heartbeatMs: 10,
          leaseDurationMs: 120_000, coordinateWorkflowRun: coordinate });
      }

      await terminalCommitted.promise;
      if (order === 'after') await noticeStarted.promise;
      renewalMayReturn.resolve();
      await flushResponses();
      terminalMayReturn.resolve();
      await noticeStarted.promise;
      noticeMayReturn.resolve();
      if (worker) {
        await coordinated.promise;
        await flushResponses();
      }
      const result = await execution;

      expect(kit.run()).toMatchObject({ state: 'succeeded', workflowCustodyState: 'settled' });
      expect(openWorkflowFinalResultStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'final_result', accountId, runId },
        envelope: parseWorkflowStoredContentEnvelopeV1(kit.resultEnvelope()!),
      })).toMatchObject({ kind: 'available' });
      expect(sessionInput.enqueue).toHaveBeenCalledOnce();
      expect(sessionInput.cancel).not.toHaveBeenCalled();
      expect(dispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        event: { topic: 'workflow_run_update', runId, updateKind: 'completed' },
      }));
      if (worker) expect(recoveryRequests).toEqual([]);
      else expect(result).toEqual({ custodySettled: true });
    } finally {
      renewalMayReturn.resolve();
      terminalMayReturn.resolve();
      noticeMayReturn.resolve();
      await worker?.stop();
    }
  });

  it('stops Workflow execution when Home refuses renewal before the terminal commit', async () => {
    const directory = await projectDirectory();
    const runId = randomUUID();
    const definition: WorkflowDefinitionV1 = { version: 1, inputs: [], defaults: retainedConversationDefaults(),
      blocks: [step('active'), step('must-not-admit')] };
    const acceptedEnvelope = await sealDirectAccepted({ runId, definition, directory });
    const kit = createWorkflowRunStorageTestkit({ runId, machineId, origin: { kind: 'direct' }, acceptedEnvelope });
    const inputStarted = Promise.withResolvers<void>();
    const sessionInput = sessionInputBoundary();
    sessionInput.observe.mockImplementationOnce(async ({ signal }) => {
      inputStarted.resolve();
      if (!signal?.aborted) await new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), { once: true }));
      return { ok: false, code: 'cancelled' };
    });
    const result = await executeClaimedRun({ machineId, heartbeatMs: 10, leaseDurationMs: 120_000,
      claimClient: { heartbeatRun: async () => {
        await inputStarted.promise;
        expect(kit.run().state).toBe('running');
        throw { response: { status: 404, data: { error: 'automation_run_not_found_or_not_claimed' } } };
      }, failRun: async () => { throw new Error('An admitted direct Run cannot be failed through Automation settlement'); } },
      coordinateWorkflowRun: workflowDaemonProcess({ storage: kit, sessionInput, directory }),
      claimed: { protocol: 'v3', automation: null, accountCurrentness: currentness,
        run: { id: runId, automationId: null, attempt: 1, leaseExpiresAt: Date.now() + 120_000, revision: kit.run().revision,
          origin: { kind: 'direct' }, workflowAcceptedSnapshotEnvelope: acceptedEnvelope, triggerId: null } },
    });
    expect(result).toEqual({ custodySettled: false });
    expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['active']);
    expect(kit.calls).not.toContainEqual(expect.objectContaining({ operation: 'transition', state: 'succeeded' }));
  });

  it('propagates a pushed persisted Stop into the exact Session leaf once', async () => {
    const directory = await projectDirectory();
    const workerLifetime = new AbortController();
    try {
      const runId = '12121212-1212-4212-8212-121212121212';
      const definition: WorkflowDefinitionV1 = {
        version: 1, inputs: [], defaults: retainedConversationDefaults(),
        blocks: [step('active'), step('must-not-admit')],
      };
      const kit = createWorkflowRunStorageTestkit({
        runId, machineId, origin: { kind: 'direct' },
        acceptedEnvelope: await sealDirectAccepted({ runId, definition, directory }),
      });
      let observationStarted!: () => void;
      const started = new Promise<void>((resolve) => { observationStarted = resolve; });
      const sessionInput = sessionInputBoundary();
      sessionInput.cancel.mockImplementationOnce(async () => {
        expect(kit.run()).toMatchObject({ workflowCustodyState: 'pending' });
        return { kind: 'turn_cancel_requested' as const };
      });
      sessionInput.observe.mockImplementationOnce(async (request) => {
        observationStarted();
        await new Promise<void>((resolve) => request.signal?.addEventListener('abort', () => resolve(), { once: true }));
        return { ok: false as const, code: 'cancelled' };
      });
      // The stop request has no terminal input result yet; retain exact custody.
      sessionInput.observe.mockImplementationOnce(async () => ({ ok: false as const, code: 'session_input_result_read_failed' }));
      const claimClient = {
        startRun: vi.fn(),
        heartbeatRun: vi.fn(async (request: { leaseDurationMs: number }) => Date.now() + request.leaseDurationMs),
        succeedRun: vi.fn(), failRun: vi.fn(),
      };
      const running = executeClaimedRun({
        machineId, claimClient, signal: workerLifetime.signal,
        heartbeatMs: 1_000, leaseDurationMs: 120_000,
        coordinateWorkflowRun: workflowDaemonProcess({ storage: kit, sessionInput, directory }) as never,
        claimed: {
          protocol: 'v3', automation: null, accountCurrentness: currentness,
          run: { id: runId, automationId: null, attempt: 0, leaseExpiresAt: Date.now() + 120_000, revision: kit.run().revision, origin: { kind: 'direct' }, workflowAcceptedSnapshotEnvelope: kit.acceptedEnvelope()!, triggerId: null },
        } as never,
      });
      await started;
      // The worker consumes the server's pushed Stop and aborts the active
      // claim; lease renewal no longer polls persisted Workflow control.
      kit.requestControl('cancel_requested');
      workerLifetime.abort(WORKFLOW_CANCEL_REQUESTED_ABORT_REASON);
      await expect(running).resolves.toEqual({ custodySettled: false });

      expect(sessionInput.cancel).toHaveBeenCalledOnce();
      expect(sessionInput.cancel).toHaveBeenCalledWith(expect.objectContaining({ sessionId, localId: 'active' }));
      expect(sessionInput.enqueue.mock.calls.map(([request]) => leafLabel(request.text))).toEqual(['active']);
      expect(rowFor(kit, 'active')?.lifecycle).toBe('cancel_requested');
      expect(rowFor(kit, 'must-not-admit')).toBeUndefined();
      // The parent ends authored work while terminal recovery retains the exact
      // unresolved child stop. Ending the Run must not claim physical custody settled.
      const settlements = kit.calls.filter((operation) => operation.operation === 'transition' && operation.state !== 'running');
      expect(settlements).toEqual([expect.objectContaining({ state: 'cancelled',
        invocationTransitions: [expect.objectContaining({ lifecycle: 'cancelled' })],
      })]);
      expect(settlements[0]).not.toHaveProperty('custodyState');
      expect(kit.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: 'pending' });
    } finally {
      workerLifetime.abort();
    }
  });
});
