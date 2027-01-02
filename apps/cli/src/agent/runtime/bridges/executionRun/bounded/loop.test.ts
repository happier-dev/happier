import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ReviewCommentV1Schema } from '@happier-dev/protocol/reviews/comments/v1';

import type { ExecutionRunBackendController } from '@/agent/executionRuns/controllers/types';
import { createReviewRunCommentService } from '@/agent/executionRuns/profiles/review/reviewComments';
import type { ReviewCommentActionExecutor } from '@/agent/reviews/comments/executor';
import type { FinishExecutionRun } from '../executionRunFinishRun';
import type { ExecutionRunHostRuntime } from '../executionRunHostRuntime';
import type { ExecutionRunState } from '../executionRunTypes';
import { finishExecutionRun } from '../finishExecutionRun';
import { ExecutionBudgetRegistry } from '@/daemon/executionBudget/ExecutionBudgetRegistry';
import { executeBoundedBackendRun } from './loop';
import { composeExecutionRunWorkerUpdate } from '../executionRunWorkerUpdate';
import { renderWorkerUpdatePromptBlockV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import type { AgentRuntime, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { createFiniteExecutionRunHostRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { createNativeAgentExecutionRunHostRuntime, createNativeAgentSessionInteractionHostRuntime } from '../nativeAgentExecutionRun';
import { createNativeSessionBoundary, createVoiceSessionContextLease } from '../testkit/nativeSessionContext';
import { projectRetainedExecutionRunState, RetainedExecutionRunRecordSchema } from '../retainedState';
import { ExecutionRunErrorSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { projectExecutionRunPublicState } from '../publicState';
import { createExecutionRunDiagnosticError, createExecutionRunProviderRefusal, projectExecutionRunError } from '../errors';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { createExecutionRunTranscriptCustodyError, type ExecutionRunTranscriptPublisher } from '../executionRunTranscriptPublisher';
import type { ACPMessageData, ACPProvider } from '@/api/session/sessionMessageTypes';
import { cancelCurrentExecutionRunTurn } from '../cancelCurrentExecutionRunTurn';
import { createExecutionRunOccurrenceWitnessRegistry } from '../runOccurrenceWitness';
import { reloadConfiguration } from '@/configuration';
import { readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import { createExecutionRunControllerMessageHandler } from '../messages/sessionStateEmission';
import { observeRetainedExecutionRunTurns } from '../pending/retainedExecutionRunInputDelivery';
import { enqueueExecutionRunMarkerWrite, writeExecutionRunActivityMarker } from '../activityMarkers';

function createController(backend: ExecutionRunHostRuntime, runtimeId: string): ExecutionRunBackendController {
  let resolveTerminal!: () => void;
  const terminalPromise = new Promise<void>((resolve) => {
    resolveTerminal = resolve;
  });
  return {
    kind: 'backend',
    controllerOccurrenceId: `controller-${runtimeId}`,
    backend,
    backendSupportsResume: false,
    runtimeId,
    buffer: '',
    sidechainStreamBuffer: '',
    sidechainStreamKey: '',
    streamWriter: null,
    cancelled: false,
    turnCount: 0,
    turnEpoch: 0,
    turnInFlight: false,
    turnCancelReason: null,
    turnCancelEpoch: null,
    admittedLiveInterventions: [],
    admittedLiveInterventionsSignal: null,
    lastMarkerWriteAtMs: 0,
    terminalPromise,
    resolveTerminal,
  };
}

function createRuntime(params: Partial<ExecutionRunHostRuntime>): ExecutionRunHostRuntime {
    return {
        async readResumeSupport() {
            return false;
    },
    async provisionRuntime() {
      return { runtimeId: 'child_session_1' };
    },
    async deliverInput() { return { status: 'admitted' }; },
    getRuntimeLifetimeSignal: () => new AbortController().signal,
    async cancel() {},
    subscribeMessages() {
      return () => {};
    },
    async dispose() {},
        ...params,
    };
}

describe('executeBoundedBackendRun', () => {
    it.each(['question', 'usage limit'] as const)('keeps waiting after the %s settles first', async first => {
      const completedTurn = Promise.withResolvers<void>();
      let changed = Promise.withResolvers<void>();
      let questionOpen = true;
      const runId = 'both-waits';
      const ctrl = createController(createRuntime({
        readPendingPermissionRequests: () => questionOpen ? [{ requestId: 'question', holdsBoundedRun: true }] : [],
        waitForTurnCompletion: () => completedTurn.promise,
      }), 'runtime');
      ctrl.recoveryWait = { turnId: 'turn', display: { status: 'waiting', reason: 'usage_limit',
        resetAtMs: null, nextCheckAtMs: null } };
      const terminal = Promise.withResolvers<Parameters<FinishExecutionRun>[1]>();
      const parked = Promise.withResolvers<void>();
      const parkedAgain = Promise.withResolvers<void>();
      let watching = parked;
      const run = executeBoundedBackendRun({
        runId, callId: 'call', sidechainId: 'side', startedAtMs: 1, controllers: new Map([[runId, ctrl]]),
        params: { sessionId: 'session', intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
          instructions: 'Inspect the workspace.', permissionMode: 'default', retentionPolicy: 'ephemeral',
          runClass: 'bounded', ioMode: 'request_response' },
        parentProvider: 'codex', sendAcp: async () => {}, getNowMs: Date.now, boundedTimeoutMs: null,
        waitForStateChange() {
          watching.resolve();
          return changed.promise;
        },
        finishRun: async (_runId, end) => { terminal.resolve(end); },
      });
      const publishChange = () => {
        changed.resolve();
        changed = Promise.withResolvers<void>();
      };
      const settle = (which: typeof first) => {
        if (which === 'question') questionOpen = false;
        else delete ctrl.recoveryWait;
        publishChange();
      };
      ctrl.buffer = JSON.stringify({ summary: 'Result from the completed turn.', deliverables: [] });
      completedTurn.resolve();
      try {
        expect(await Promise.race([parked.promise.then(() => 'waiting'), terminal.promise])).toBe('waiting');
        watching = parkedAgain;
        settle(first);
        expect(await Promise.race([parkedAgain.promise.then(() => 'waiting'), terminal.promise])).toBe('waiting');
        settle(first === 'question' ? 'usage limit' : 'question');
        await expect(terminal.promise).resolves.toMatchObject({ status: 'succeeded', summary: 'Result from the completed turn.' });
      } finally {
        questionOpen = false;
        delete ctrl.recoveryWait;
        publishChange();
        await run;
      }
    });

    it.each(['invalid result', 'invalid result of a message', 'person stops', 'Agent cancels after tool refusal'] as const)('settles the attached Delegate after %s', async ending => {
      const boundary = createNativeSessionBoundary(undefined, undefined, 'providerCancelled');
      const state: ExecutionRunState = {
        runId: 'delegate-repair', callId: 'delegate-call', sidechainId: 'delegate-side', sessionId: 'session',
        depth: 0, intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
        instructions: 'Check the links.', permissionMode: 'default', retentionPolicy: 'ephemeral',
        runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 0,
      };
      const host = createNativeAgentSessionInteractionHostRuntime({
        runtime: { sessions: { open: boundary.open } },
        lease: { pluginId: 'acme.boundary', pluginVersion: '1.0.0', agentId: 'acme.boundary/default',
          localAgentId: 'default', occurrenceId: 'delegate-repair-fixture', isCurrent: () => true },
        options: { cwd: process.cwd(), runId: state.runId, scope: 'session_owned', backendId: 'acme.boundary/default',
          permissionMode: 'default', start: { intent: 'delegate', runClass: 'bounded', retentionPolicy: 'ephemeral' } },
        sessionCapabilities: { open: ['create'], delivery: ['newTurn'], cancel: true },
        createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({ services, signal, async dispose() {} }),
      });
      const { runtimeId } = await host.provisionRuntime();
      const ctrl = createController(ending === 'Agent cancels after tool refusal'
        ? { ...host, toolNormalizationSource: { protocol: 'acp', agent: { pluginId: 'acme.boundary', localId: 'default' } } } : host, runtimeId);
      const runs = new Map([[state.runId, state]]);
      const controllers = new Map([[state.runId, ctrl]]);
      const sendAcp = async () => {};
      const unsubscribe = host.subscribeMessages(createExecutionRunControllerMessageHandler({
        ctrl, runId: state.runId, sidechainId: state.sidechainId, computeSidechainStreamText: text => text,
        sendAcp, parentProvider: 'codex', runs, backendSupportsResume: false, getNowMs: Date.now, writeActivityMarker: async () => {},
      }));
      let now = 1_000;
      let stopObserving = () => {};
      let signalReplyAttempt!: () => void;
      const replyAttempted = new Promise<void>(resolve => { signalReplyAttempt = resolve; });
      let releaseReply!: () => void;
      const homeReply = new Promise<void>(resolve => { releaseReply = resolve; });
      const witness = createExecutionRunOccurrenceWitnessRegistry(controllers);
      const occurrence = witness.register({
        ...state, controller: ctrl, runtimeLifetimeSignal: host.getRuntimeLifetimeSignal(),
        readActiveTurnAdmissionWitness: () => null,
      });
      const run = executeBoundedBackendRun({
        ...state, params: {
          ...state,
          ...(ending === 'invalid result' ? {} : { localInputId: 'delegated-task' }),
          ...(ending.startsWith('invalid result') ? { resultContract: { kind: 'json' as const, schema: { type: 'object' as const } } } : {}),
        }, runs, controllers, sendAcp, parentProvider: 'codex', getNowMs: () => now, boundedTimeoutMs: null,
        attachFollowUpInput: () => {
          stopObserving = observeRetainedExecutionRunTurns({ controller: ctrl, runId: state.runId }).dispose;
        },
        publishInputReply: async () => { if (ending === 'invalid result') { signalReplyAttempt(); await homeReply; } },
        finishRun: async (runId, next, toolResult, structuredMeta) => {
          await finishExecutionRun({ runId, next, toolResult, structuredMeta, runs, controllers, budgetRegistry: null,
            parentProvider: 'codex', sendAcp, terminalMarkerWritePromises: new Map(), enqueueMarkerWrite: async () => {} });
        },
      });
      try {
        await boundary.waitForInputs(1);
        if (ending === 'person stops' || ending === 'Agent cancels after tool refusal') {
          if (ending === 'person stops') {
            await expect(cancelCurrentExecutionRunTurn({
              runId: state.runId, occurrenceId: occurrence.occurrence.occurrenceId, turnId: ctrl.currentInputTurn!.turnId,
              runs, controllers, occurrenceReader: witness.reader,
            })).resolves.toMatchObject({ ok: true, status: 'requested' });
          } else {
            // The ACP prompt returns cancelled after the tool request is refused.
            boundary.cancelled();
          }
          await Promise.race([boundary.waitForInputs(2), run]);
          if (boundary.inputs.length === 2) boundary.complete('Unexpected repair.');
          await run;
          expect(runs.get(state.runId)).toMatchObject({
            status: 'cancelled', inputTurns: { last: { state: 'cancelled', inputIds: ['delegated-task'] } },
          });
          expect(runs.get(state.runId)?.error).toBeUndefined();
          expect(boundary.inputs).toHaveLength(1);
          return;
        }
        boundary.complete('The tool checked the links.');
        await Promise.race([boundary.waitForInputs(2), run]);
        expect(boundary.inputs).toHaveLength(2);
        now = 9_000;
        boundary.complete('The links work.');
        if (ending === 'invalid result of a message') {
          await run;
          expect(ctrl.lastInputTurn).toMatchObject({ state: 'failed', inputIds: ['delegated-task'],
            error: { code: 'invalid_output' }, result: { value: 'The links work.' } });
        } else {
          await Promise.race([run, replyAttempted]);
        }
        const failed = runs.get(state.runId)!;
        expect(failed).toMatchObject({ status: 'failed', finishedAtMs: 9_000, error: { code: 'invalid_output' } });
        if (ending === 'invalid result') {
          if (failed.sessionId === null) throw new Error('Expected the failed Run to belong to its Session');
          const launchedHere = composeExecutionRunWorkerUpdate({
            ...failed, launch: { launchOrigin: { kind: 'session', sessionId: failed.sessionId } },
          }, 'delegate-failed-here');
          expect(renderWorkerUpdatePromptBlockV1(launchedHere!.update).split('The links work.')).toHaveLength(2);
          const report = composeExecutionRunWorkerUpdate({
            ...failed, notifyParentOnCompletion: true,
            resumeHandle: { kind: 'provider_session.v1', backendTarget: { kind: 'backend', backendId: state.backendId, sourceKind: 'built_in' }, providerSessionId: 'private-resume-id' },
          }, 'delegate-failed');
          if (report?.update.workerKind !== 'execution_run') throw new Error('Expected an Execution Run update');
          expect(report.update.executionRunOutcome).toEqual({ error: {
            code: 'invalid_output', message: expect.stringContaining('The links work.'),
          } });
          expect(renderWorkerUpdatePromptBlockV1(report!.update).split('The links work.')).toHaveLength(2);
        }
      } finally {
        releaseReply();
        await run;
        stopObserving();
        unsubscribe();
        await host.dispose();
      }
    });

    it.each([
      { selectedModelSupportsStructuredOutput: true, returnsSchemaEcho: false, stopped: false, withNotice: false, terminalWriteFails: false },
      { selectedModelSupportsStructuredOutput: false, returnsSchemaEcho: false, stopped: false, withNotice: false, terminalWriteFails: false },
      { selectedModelSupportsStructuredOutput: false, returnsSchemaEcho: true, stopped: false, withNotice: false, terminalWriteFails: false },
      { selectedModelSupportsStructuredOutput: false, returnsSchemaEcho: false, stopped: true, withNotice: false, terminalWriteFails: false },
      { selectedModelSupportsStructuredOutput: false, returnsSchemaEcho: false, stopped: false, withNotice: true, terminalWriteFails: false },
      { selectedModelSupportsStructuredOutput: false, returnsSchemaEcho: false, stopped: false, withNotice: true, terminalWriteFails: true },
    ])('settles native Review output (native schema=$selectedModelSupportsStructuredOutput, schema echo=$returnsSchemaEcho, stopped=$stopped, notice=$withNotice, terminal write fails=$terminalWriteFails)', async ({
      selectedModelSupportsStructuredOutput, returnsSchemaEcho, stopped, withNotice, terminalWriteFails,
    }) => {
      const boundary = createNativeSessionBoundary(undefined, undefined, 'providerCancelled');
      const sessionId = 'review-schema-session';
      const state: ExecutionRunState = {
        runId: 'review-schema-run', callId: 'review-schema-call', sidechainId: 'review-schema-side', sessionId,
        depth: 0, intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
        instructions: 'Review the changed code', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
        runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 0,
      };
      const finding = { id: 'f1', title: 'The result always returns zero', severity: 'blocker', category: 'correctness',
        filePath: 'line_total.py', startLine: 3, endLine: 3, summary: 'Nonzero inputs still return zero.',
        whyItMatters: 'Ordinary prices are wrong.', evidence: 'The function returns zero.',
        confidence: 0.99, suggestion: 'Multiply the inputs.', patch: null };
      const finiteFinish = Promise.withResolvers<void>();
      const finiteOpened = Promise.withResolvers<void>();
      const host = withNotice ? createNativeAgentExecutionRunHostRuntime({
        runtime: { executionRuns: { open(request, context) {
          if (request.kind !== 'create') throw new Error('Expected a new Review');
          finiteOpened.resolve();
          return createFiniteExecutionRunHostRuntime({
            request, signal: context.signal,
            unsupportedSendDiagnostic: { code: 'unsupported', severity: 'error' },
            mapFailure: () => ({ code: 'native_failed', severity: 'error' }),
            async execute({ emit }) {
              await finiteFinish.promise;
              emit({ kind: 'output-delta', channel: 'assistant', text: JSON.stringify({
                reviewOutcome: 'partial', summary: 'Review complete', overviewMarkdown: 'The provider limited the review before all files were checked.',
                findings: [finding], questions: [], assumptions: [],
              }) });
              return { status: 'complete', diagnostic: { code: 'coderabbit_rate_limit', severity: 'error',
                details: { source: 'usage_limit', usageLimit: { retryAfterMs: 270_000 } } } };
            },
          });
        } } },
        lease: { pluginId: 'acme.boundary', pluginVersion: '1.0.0', agentId: 'acme.boundary/default',
          localAgentId: 'default', occurrenceId: 'review-notice-fixture', isCurrent: () => true },
        options: { cwd: process.cwd(), runId: state.runId, scope: 'detached', backendId: 'acme.boundary/default',
          permissionMode: 'read_only', start: { intent: 'review', runClass: 'bounded', retentionPolicy: 'ephemeral' } },
        supportsResume: false,
      }) : createNativeAgentSessionInteractionHostRuntime({
        runtime: { sessions: { open: boundary.open } },
        lease: { pluginId: 'acme.boundary', pluginVersion: '1.0.0', agentId: 'acme.boundary/default',
          localAgentId: 'default', occurrenceId: 'review-schema-fixture', isCurrent: () => true },
        options: { cwd: process.cwd(), runId: state.runId, scope: 'session_owned', backendId: 'acme.boundary/default',
          permissionMode: 'read_only', selectedModelSupportsStructuredOutput,
          start: { intent: 'review', runClass: 'bounded', retentionPolicy: 'ephemeral' } },
        sessionCapabilities: { open: ['create'], delivery: ['newTurn'], cancel: true },
        createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({ services, signal, async dispose() {} }),
      });
      const { runtimeId } = await host.provisionRuntime();
      const ctrl = createController(host, runtimeId);
      const runs = new Map([[state.runId, state]]);
      const controllers = new Map([[state.runId, ctrl]]);
      // Substitute the Home batch transport and keep finding materialization real.
      const createBatch: NonNullable<ReviewCommentActionExecutor['createBatch']> = async items => items.map(({ input }) => {
        const { eventEnvelope, clientMutationId, authorIntent, appearance, ...content } = input;
        const id = `saved-${content.findingId}`;
        return { ok: true, replayed: false, comment: ReviewCommentV1Schema.parse({ ...content, v: 1, id, threadId: id,
          accountId: 'review-account', bodyVersion: 1, author: { kind: 'agent', agentId: 'codex', sessionId },
          state: 'proposed', flags: {}, dispositions: {}, edits: [], transitions: [], createdAt: 1, updatedAt: 1, serverRevision: 1 }) };
      });
      const reviewComments = createReviewRunCommentService({ cwd: process.cwd(),
        scope: { workspace: { machineId: 'review-machine', path: process.cwd() } },
        execute: Object.assign(async () => { throw new Error('Expected batched Review comment publication'); }, { createBatch }),
      });
      const witness = createExecutionRunOccurrenceWitnessRegistry(controllers);
      const occurrence = witness.register({
        ...state, controller: ctrl, runtimeLifetimeSignal: host.getRuntimeLifetimeSignal(),
        readActiveTurnAdmissionWitness: () => null,
      });
      const sent: ACPMessageData[] = [];
      const sendAcp: ExecutionRunTranscriptPublisher = async (_provider, message) => {
        if (terminalWriteFails && message.type === 'tool-result') throw createExecutionRunTranscriptCustodyError();
        sent.push(message);
      };
      const unsubscribe = host.subscribeMessages(createExecutionRunControllerMessageHandler({
        ctrl, runId: state.runId, sidechainId: state.sidechainId,
        computeSidechainStreamText: text => text, sendAcp: async () => {}, parentProvider: 'codex', runs,
        backendSupportsResume: false, getNowMs: Date.now, writeActivityMarker: async () => {},
      }));
      const run = executeBoundedBackendRun({
        ...state, params: stopped ? { ...state, localInputId: 'review-input' } : state,
        runs, controllers, sendAcp, parentProvider: 'codex', getNowMs: Date.now, boundedTimeoutMs: null,
        finishRun: async (runId, next, toolResult, structuredMeta) => {
          await finishExecutionRun({ runId, next, toolResult, structuredMeta, runs, controllers, budgetRegistry: null,
            parentProvider: 'codex', sendAcp, terminalMarkerWritePromises: new Map(),
            enqueueMarkerWrite: async () => {}, reviewComments });
        },
      });
      try {
        if (withNotice) {
          await Promise.race([finiteOpened.promise, run]);
          finiteFinish.resolve();
          await run;
          const completed = runs.get(state.runId);
          expect(completed?.status, completed?.summary).toBe('succeeded');
          expect(completed?.summary).toBe('Review complete');
          expect(completed?.structuredMeta).toMatchObject({ kind: 'review_findings.v2', payload: { reviewOutcome: 'partial',
            findings: [expect.objectContaining({ id: finding.id, title: finding.title })], commentIds: ['saved-f1'] },
          });
          if (!terminalWriteFails) {
            const parentResult = sent.find(message => message.type === 'tool-result');
            expect(parentResult).toMatchObject({ callId: state.callId, output: { status: 'succeeded' } });
            expect(parentResult).not.toHaveProperty('isError');
          }
          expect(completed?.error?.code).toBe(terminalWriteFails ? 'execution_run_transcript_custody_unavailable' : 'coderabbit_rate_limit');
          return;
        }
        await boundary.waitForInputs(1);
        const input = boundary.inputs[0].input;
        if (selectedModelSupportsStructuredOutput) {
          expect(input).toHaveProperty('outputSchema.properties.findings');
          expect(input).toHaveProperty('outputSchema.properties.reviewOutcome');
          expect(input).not.toHaveProperty('outputSchema.properties.runRef');
          expect(input).toHaveProperty('outputSchema.properties.findings.items.additionalProperties', false);
          expect(input).toHaveProperty('outputSchema.properties.findings.items.properties.suggestion.anyOf',
            [expect.objectContaining({ type: 'string' }), { type: 'null' }]);
          expect(input).not.toHaveProperty('outputSchema.properties.findings.items.properties.comment');
          expect(input).not.toHaveProperty('outputSchema.properties.findings.items.properties.extensions');
        } else {
          expect(input).not.toHaveProperty('outputSchema');
        }
        if (stopped) {
          const validReview = JSON.stringify({ reviewOutcome: 'complete', summary: 'Review complete',
            overviewMarkdown: '', findings: [finding], questions: [], assumptions: [] });
          boundary.emit({ kind: 'message-delta', text: '{"findings":[' + JSON.stringify(finding) });
          await expect(cancelCurrentExecutionRunTurn({
            runId: state.runId, occurrenceId: occurrence.occurrence.occurrenceId, turnId: ctrl.currentInputTurn!.turnId,
            runs, controllers, occurrenceReader: witness.reader,
          })).resolves.toMatchObject({ ok: true, status: 'requested' });
          await Promise.race([boundary.waitForInputs(2), run]);
          if (boundary.inputs.length === 2) boundary.complete(validReview);
          await run;
          expect(boundary.inputs).toHaveLength(1);
          expect(runs.get(state.runId)).toMatchObject({
            status: 'cancelled', summary: 'Cancelled',
            inputTurns: { last: { state: 'cancelled', inputIds: ['review-input'] } },
            structuredMeta: { kind: 'review_findings.v2', payload: { reviewOutcome: 'partial', findings: [expect.objectContaining({ id: finding.id, title: finding.title })] } },
          });
          expect(runs.get(state.runId)?.inputTurns?.current).toBeUndefined();
          const parentResult = sent.find(message => message.type === 'tool-result');
          expect(parentResult).toMatchObject({ callId: state.callId, output: { status: 'cancelled' } });
          expect(parentResult).not.toHaveProperty('isError');
          return;
        }
        if (returnsSchemaEcho) {
          // Captured from OpenCode 2.6.4 with MiMo-V2.6-Flash Free. The outer
          // object is copied from the prompt, but its properties are Review values.
          const properties = {
            reviewOutcome: 'complete', quality: { score: 1, rationale: 'The result is always zero.' },
            summary: 'The changed function always returns zero.',
            overviewMarkdown: 'The previous implementation multiplied quantity by unit price.',
            findings: [{ id: 'f1', title: 'The result always returns zero', severity: 'blocker', category: 'correctness',
              filePath: 'j6_line_total.py', startLine: 3, endLine: 3, summary: 'Nonzero inputs still return zero.',
              whyItMatters: 'Ordinary prices are wrong.', evidence: 'The function returns zero.',
              confidence: 0.99, suggestion: 'Multiply the inputs.', patch: '-    return 0\n+    return quantity * unit_price' }],
            questions: [], assumptions: [{ id: 'a1', text: 'Inputs are integers.', findingIds: ['f1'] },
              { id: 'a2', text: 'The function contract still applies.', findingIds: ['f1'] }],
          };
          const capturedResponse = JSON.stringify({ $schema: 'http://json-schema.org/draft-07/schema#', type: 'object',
            properties, required: Object.keys(properties) });
          boundary.complete(capturedResponse);
          await Promise.race([boundary.waitForInputs(2), run]);
          // The live repair returned the same envelope. Settle that turn in the
          // regression too so the status, rather than a timeout, distinguishes RED.
          if (boundary.inputs.length === 2) boundary.complete(capturedResponse);
          await run;
          expect(runs.get(state.runId)).toMatchObject({ status: 'succeeded',
            structuredMeta: { kind: 'review_findings.v2', payload: { ...properties, commentIds: ['saved-f1'] } } });
          expect(boundary.inputs).toHaveLength(1);
          return;
        }

        boundary.complete('I inspected the code.');
        await Promise.race([boundary.waitForInputs(2), run]);
        expect(boundary.inputs).toHaveLength(2);
        boundary.complete(JSON.stringify({
          reviewOutcome: 'complete', summary: 'Review complete', overviewMarkdown: 'No actionable defects found',
          findings: [], questions: [], assumptions: [],
        }));
        await run;
        expect(runs.get(state.runId)).toMatchObject({ status: 'succeeded',
          structuredMeta: { kind: 'review_findings.v2', payload: { summary: 'Review complete', findings: [] } } });
      } finally {
        finiteFinish.resolve();
        unsubscribe();
        await host.dispose();
      }
    });
    it.each([
      { completionDelayMs: 99, status: 'succeeded' },
      { completionDelayMs: 102, status: 'timeout' },
    ] as const)('retains native work at its authored boundary: $status', async ({ completionDelayMs, status }) => {
      const directory = await mkdtemp(join(tmpdir(), 'happier-run-boundary-'));
      vi.stubEnv('HAPPIER_HOME_DIR', directory);
      reloadConfiguration();
      vi.useFakeTimers({ now: 0 });
      // The canonical fixture controls only the external Agent SDK. Native
      // adaptation, message handling, terminalization and filesystem custody stay real.
      const boundary = createNativeSessionBoundary();
      const host = createNativeAgentSessionInteractionHostRuntime({
        runtime: { sessions: { open: boundary.open } },
        lease: { pluginId: 'acme.boundary', pluginVersion: '1.0.0', agentId: 'acme.boundary/default',
          localAgentId: 'default', occurrenceId: 'boundary-fixture', isCurrent: () => true },
        options: { cwd: directory, runId: 'boundary-run', scope: 'session_owned', backendId: 'acme.boundary/default',
          permissionMode: 'read_only', start: { intent: 'agent', runClass: 'bounded', retentionPolicy: 'ephemeral' } },
        sessionCapabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
        createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({ services, signal, async dispose() {} }),
      });
      const { runtimeId } = await host.provisionRuntime();
      const ctrl = createController(host, runtimeId);
      const state: ExecutionRunState = {
        runId: 'boundary-run', callId: 'boundary-call', sidechainId: 'boundary-side', sessionId: null, depth: 0,
        intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
        instructions: 'work', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
        runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 0,
      };
      const runs = new Map([[state.runId, state]]);
      const controllers = new Map([[state.runId, ctrl]]);
      const markerWriteChains = new Map<string, Promise<void>>();
      const enqueueMarkerWrite = (runId: string, write: () => Promise<void>) =>
        enqueueExecutionRunMarkerWrite({ markerWriteChains, runId, write });
      const unsubscribe = host.subscribeMessages(createExecutionRunControllerMessageHandler({
        ctrl, runId: state.runId, sidechainId: state.sidechainId,
        computeSidechainStreamText: text => text, sendAcp: async () => {}, parentProvider: 'codex', runs,
        backendSupportsResume: false, getNowMs: Date.now,
        writeActivityMarker: (runId, nowMs, opts) => writeExecutionRunActivityMarker({
          runId, nowMs, opts, runs, controllers, enqueueMarkerWrite,
        }),
      }));
      const run = executeBoundedBackendRun({
        ...state, params: state, runs, controllers, sendAcp: async () => {},
        parentProvider: 'codex', getNowMs: Date.now, boundedTimeoutMs: 100,
        finishRun: async (runId, next, toolResult, structuredMeta) => {
          await finishExecutionRun({ runId, next, toolResult, structuredMeta, runs, controllers,
            budgetRegistry: null, parentProvider: 'codex', sendAcp: async () => {}, enqueueMarkerWrite,
            terminalMarkerWritePromises: new Map() });
        },
      });
      let completionTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await boundary.waitForInputs(1);
        completionTimer = setTimeout(() => boundary.complete('Completed work'), completionDelayMs);
        await vi.advanceTimersByTimeAsync(101);
        expect(runs.get(state.runId)?.status).toBe(status);
        await run;
        const retained = await readRetainedExecutionRunRecord(state.runId);
        expect(retained?.state.status).toBe(status);
        if (status === 'succeeded') expect(retained?.state.latestToolResult).toBe('Completed work');
        else expect(retained?.state.error?.code).toBe('provider_inactivity_timeout');
      } finally {
        clearTimeout(completionTimer);
        await vi.runAllTimersAsync();
        await run;
        unsubscribe();
        await host.dispose();
        vi.useRealTimers();
        vi.unstubAllEnvs();
        reloadConfiguration();
        await rm(directory, { recursive: true, force: true });
      }
    });

    it.each(['succeeded', 'cancelled'] as const)('clears an inherited typed failure when terminal commit is %s', async status => {
      const state: ExecutionRunState = { runId: 'run-stale-issue', callId: 'call', sidechainId: 'side', sessionId: null,
        depth: 0, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
        instructions: 'work', permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded',
        ioMode: 'request_response', status: 'running', startedAtMs: 0,
        // Exact-input observers may publish a failed turn before Run terminalization; Stop can win the commit.
        error: projectExecutionRunError(createExecutionRunDiagnosticError({ code: 'provider_usage_exhausted', severity: 'error',
          details: { runtimeAuthClassification: { kind: 'usage_limit', serviceId: 'openai-codex',
            source: 'structured_provider_error', resetsAtMs: 42_000 } } }, 20)),
      };
      const runs = new Map([[state.runId, state]]);
      await finishExecutionRun({ runId: state.runId, next: { status, finishedAtMs: 30 }, toolResult: { output: status },
        runs, controllers: new Map(), budgetRegistry: null, parentProvider: 'codex', sendAcp: async () => {},
        terminalMarkerWritePromises: new Map(), enqueueMarkerWrite: async () => {} });
      expect(runs.get(state.runId)?.status).toBe(status);
      expect(projectExecutionRunPublicState(runs.get(state.runId)!).error).toBeUndefined();
      expect(projectRetainedExecutionRunState(runs.get(state.runId)!).error).toBeUndefined();
    });

    it.each([42_000, null])('retains the native usage-limit failure with reported reset %s', async resetAtMs => {
      let emit: ((event: AgentSessionRuntimeEvent) => void) | undefined;
      // Installed Agent execution is the external boundary; admission, terminalization and readers stay real.
      const runtime: AgentRuntime = { sessions: { async open(sessionRequest) { return {
        async send(request) {
          emit!({ sessionId: sessionRequest.sessionId, sequence: 1, emittedAtMs: 10, kind: 'input-accepted',
            inputIds: request.inputIds, delivery: request.delivery });
          emit!({ sessionId: sessionRequest.sessionId, sequence: 2, emittedAtMs: 10, kind: 'turn-start',
            turnId: request.delivery.turnId, startedBy: 'host' });
          emit!({ sessionId: sessionRequest.sessionId, sequence: 3, emittedAtMs: 20, kind: 'turn-failed',
            turnId: request.delivery.turnId, diagnostic: { code: 'provider_usage_exhausted', severity: 'error',
              details: { runtimeAuthClassification: { kind: 'usage_limit', serviceId: 'openai-codex',
                quotaScope: 'account', source: 'structured_provider_error',
                ...(resetAtMs === null ? {} : { resetsAtMs: resetAtMs }) } } } });
          return { status: 'admitted' as const };
        },
        watch(listener) { emit = listener; return { dispose() {} }; }, async dispose() {},
      }; } } };
      const host = createNativeAgentSessionInteractionHostRuntime({ runtime,
        lease: { pluginId: 'acme.limit', pluginVersion: '1.0.0', agentId: 'acme.limit/default',
          localAgentId: 'default', occurrenceId: 'limit-fixture', isCurrent: () => true },
        options: { cwd: '/repo', runId: 'run-limit', scope: 'session_owned', backendId: 'acme.limit/default',
          permissionMode: 'read_only', start: { intent: 'agent', runClass: 'bounded', retentionPolicy: 'ephemeral' } },
        sessionCapabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
        createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({ services, signal, async dispose() {} }),
      });
      const state: ExecutionRunState = { runId: 'run-limit', callId: 'call-limit', sidechainId: 'side-limit', sessionId: null,
        depth: 0, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
        instructions: 'work', permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded',
        ioMode: 'request_response', status: 'running', startedAtMs: 0 };
      const provisioned = await host.provisionRuntime();
      const controllers = new Map([[state.runId, createController(host, provisioned.runtimeId)]]);
      const runs = new Map([[state.runId, state]]);
      await executeBoundedBackendRun({ ...state, params: state, runs, controllers, parentProvider: 'codex',
        sendAcp: async () => {}, getNowMs: () => 30, boundedTimeoutMs: null,
        finishRun: async (runId, next, toolResult, structuredMeta) => {
          await finishExecutionRun({ runId, next, toolResult, structuredMeta, runs, controllers, budgetRegistry: null,
            parentProvider: 'codex', sendAcp: async () => {}, terminalMarkerWritePromises: new Map(),
            enqueueMarkerWrite: async () => {} });
        },
      });
      const finished = runs.get(state.runId)!;
      expect(finished, JSON.stringify(finished.error)).toMatchObject({ status: 'failed', error: { code: 'provider_usage_exhausted',
        runtimeIssueV1: { source: 'usage_limit', usageLimit: { resetAtMs } } } });
      const recovered = RetainedExecutionRunRecordSchema.parse(JSON.parse(JSON.stringify({ ownerPid: 1,
        terminalEventId: 'terminal-limit', state: projectRetainedExecutionRunState(finished) })));
      expect(recovered.state.error).toEqual(finished.error);
      expect(ExecutionRunErrorSchema.parse(projectExecutionRunPublicState(finished).error)).toEqual(finished.error);
    });

    it.each([
      {
        intent: 'plan',
        invalid: { sections: [{ title: 'T'.repeat(201), items: ['I'.repeat(2001)] }] },
        corrected: { sections: [{ title: 'Steps', items: ['Check the links'] }] },
      },
      {
        intent: 'delegate',
        invalid: { deliverables: [{ id: 'links', title: 'T'.repeat(401) }] },
        corrected: { deliverables: [{ id: 'links', title: 'Checked the links' }] },
      },
    ] as const)('repairs an out-of-bounds $intent result once', async ({ intent, invalid, corrected }) => {
      const state: ExecutionRunState = {
        runId: 'structured-run', callId: 'structured-call', sidechainId: 'structured-side', sessionId: null,
        depth: 0, intent, backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
        instructions: 'Check the links.', permissionMode: 'default', retentionPolicy: 'ephemeral',
        runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 0,
      };
      const replies = [
        { summary: 'Links checked', ...invalid },
        { summary: 'Links checked', ...corrected },
      ];
      let turns = 0;
      const runtime = createRuntime({
        async deliverInput() {
          controller.buffer = JSON.stringify(replies[turns++] ?? {});
          return { status: 'admitted' };
        },
        async waitForTurnCompletion() {},
      });
      const controller = createController(runtime, 'structured-runtime');
      const controllers = new Map([[state.runId, controller]]);
      const runs = new Map([[state.runId, state]]);
      const sendAcp = async () => {};
      await executeBoundedBackendRun({
        ...state, params: state, runs, controllers, sendAcp, parentProvider: 'codex',
        getNowMs: () => 1, boundedTimeoutMs: null,
        finishRun: async (runId, next, toolResult, structuredMeta) => {
          await finishExecutionRun({ runId, next, toolResult, structuredMeta, runs, controllers, budgetRegistry: null,
            parentProvider: 'codex', sendAcp, terminalMarkerWritePromises: new Map(), enqueueMarkerWrite: async () => {} });
        },
      });
      expect(runs.get(state.runId)).toMatchObject({
        status: 'succeeded', structuredMeta: { payload: { summary: 'Links checked', ...corrected } },
      });
      expect(turns).toBe(2);
    });

    it('retains the exact initial Agent result after bounded controller settlement', async () => {
      const runId = 'run-agent-result';
      let ctrl!: ExecutionRunBackendController;
      const runtime = createRuntime({
        async deliverInput() {
          ctrl.buffer = '{"changed":true}';
          return { status: 'admitted' as const };
        },
        async waitForTurnCompletion() {},
      });
      ctrl = createController(runtime, 'child-agent-result');
      const state: ExecutionRunState = {
        runId, callId: 'call-agent-result', sidechainId: 'side-agent-result', sessionId: null, depth: 0,
        intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
        instructions: 'implement', permissionMode: 'workspace_write', retentionPolicy: 'ephemeral',
        runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 0,
      };
      const runs = new Map([[runId, state]]);
      await executeBoundedBackendRun({
        runId, callId: state.callId, sidechainId: state.sidechainId, startedAtMs: 0,
        params: {
          ...state,
          localInputId: 'workflow-input-1',
          resultContract: {
            kind: 'json',
            schema: { type: 'object', properties: { changed: { type: 'boolean' } } },
          },
        },
        runs,
        controllers: new Map([[runId, ctrl]]),
        sendAcp: async () => {}, parentProvider: 'codex', getNowMs: () => 1,
        boundedTimeoutMs: null, finishRun: async () => {},
      });
      expect(runs.get(runId)?.inputTurns).toMatchObject({
        last: {
          inputIds: ['workflow-input-1'], state: 'completed',
          result: { kind: 'json', value: { changed: true } },
        },
      });
    });

    it("keeps a decision's reason with the decision", async () => {
      const answer = { decision: 'stop', reason: 'Every check is green.' };
      let ctrl!: ExecutionRunBackendController;
      ctrl = createController(createRuntime({
        async deliverInput() {
          ctrl.buffer = JSON.stringify(answer);
          return { status: 'admitted' as const };
        },
        async waitForTurnCompletion() {},
      }), 'child-decision');
      const state: ExecutionRunState = {
        runId: 'run-decision', callId: 'call-decision', sidechainId: 'side-decision', sessionId: null, depth: 0,
        intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
        instructions: 'Decide whether to go on.', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
        runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 0,
      };
      const runs = new Map([[state.runId, state]]);
      await executeBoundedBackendRun({
        ...state, params: { ...state, localInputId: 'step', resultContract: { kind: 'decision', decisions: ['continue', 'stop'] } },
        runs, controllers: new Map([[state.runId, ctrl]]), sendAcp: async () => {}, parentProvider: 'codex', getNowMs: () => 1,
        boundedTimeoutMs: null, finishRun: async () => {},
      });
      const result = runs.get(state.runId)?.inputTurns?.last?.result;
      expect(result).toEqual({ kind: 'decision', value: expect.any(String) });
      expect(JSON.parse(result?.kind === 'decision' ? result.value : 'null')).toEqual(answer);
    });

    it.each([
      { status: 'failed', summary: 'The account reached its limit.', error: { code: 'provider_usage_exhausted', message: 'The account reached its limit.' } },
      { status: 'timeout', summary: 'The Run took too long.', error: { code: 'execution_run_timeout', message: 'The Run took too long.' } },
      { status: 'cancelled', summary: 'Stopped by the person.', error: undefined },
    ] as const)('keeps why a Run ended ($status) when its last row could not be stored', async ({ status, summary, error }) => {
      const state: ExecutionRunState = {
        runId: `run-${status}`, callId: 'call', sidechainId: 'side', sessionId: 'session', depth: 0,
        intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
        instructions: 'Check the links.', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
        runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 0,
      };
      const runs = new Map([[state.runId, state]]);
      // The caller still learns that the conversation lacks the row.
      await expect(finishExecutionRun({ runId: state.runId, next: { status, summary, finishedAtMs: 1, ...(error ? { error } : {}) },
        toolResult: { output: { status, summary } }, runs, controllers: new Map(), budgetRegistry: null, parentProvider: 'codex',
        sendAcp: async () => { throw createExecutionRunTranscriptCustodyError(); }, terminalMarkerWritePromises: new Map(),
        enqueueMarkerWrite: async () => {},
      })).rejects.toMatchObject({ code: 'execution_run_transcript_custody_unavailable' });
      expect(runs.get(state.runId)).toMatchObject({ status, summary,
        error: error ?? { code: 'execution_run_transcript_custody_unavailable' } });
    });

    it('keeps the rejected provider account out of a shared tool result', async () => {
      const state: ExecutionRunState = {
        runId: 'private-refusal', callId: 'call', sidechainId: 'side', sessionId: 'session', depth: 0,
        intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
        instructions: 'Check the links.', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
        runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 0,
      };
      const target = { kind: 'account' as const, account: {
        service: { pluginId: 'fixture.provider', localId: 'api-key' }, accountId: 'private-provider-account',
      } };
      const error = {
        ...projectExecutionRunError(createExecutionRunProviderRefusal(
          createProviderErrorV1('provider_endpoint_unauthorized', { connectedAccountTarget: target }),
        )),
        failureCause: { phase: 'provider.request', errorClass: 'HttpStatusError' as const,
          errorCode: null, nativeErrorCode: 'provider_endpoint_unauthorized', httpStatus: 401, connectedAccountTarget: target },
      };
      const summary = 'The provider account could not sign in.';
      const runs = new Map([[state.runId, state]]);
      const sendAcp = vi.fn(async (_provider: ACPProvider, _message: ACPMessageData) => {});
      await finishExecutionRun({ runId: state.runId, next: { status: 'failed', summary, finishedAtMs: 1, error },
        toolResult: { output: { status: 'failed', summary, runId: state.runId, callId: state.callId, error } },
        runs, controllers: new Map(), budgetRegistry: null, parentProvider: 'codex', sendAcp,
        terminalMarkerWritePromises: new Map(), enqueueMarkerWrite: async () => {},
      });
      const row = sendAcp.mock.calls.map(([, message]) => message).find(message => message.type === 'tool-result');
      expect(row).toMatchObject({ output: { status: 'failed', error: { code: 'provider_endpoint_unauthorized' } } });
      expect(JSON.stringify(row)).not.toContain(target.account.accountId);
      expect(JSON.stringify(runs.get(state.runId)?.latestToolResult)).not.toContain(target.account.accountId);
      expect(runs.get(state.runId)?.error?.failureCause).toMatchObject({ connectedAccountTarget: target });
    });

    it.each([
      { refused: 'the answer to a message', notice: undefined },
      { refused: 'the last line', notice: undefined },
      { refused: 'the last line with an Agent notice', notice: { code: 'codex_output_limit' } },
    ])('keeps a finished answer when storing $refused is refused once', async ({ refused, notice }) => {
      const text = JSON.stringify({ summary: 'The links are fine.', deliverables: [] });
      const state: ExecutionRunState = {
        runId: 'run-kept', callId: 'call-kept', sidechainId: 'side-kept', sessionId: 'session-kept', depth: 0,
        intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
        instructions: 'Check the links.', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
        runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 0,
      };
      let ctrl!: ExecutionRunBackendController;
      ctrl = createController(createRuntime({
        async deliverInput() {
          ctrl.buffer = text;
          return { status: 'admitted' as const };
        },
        async waitForTurnCompletion() {
          if (refused === 'the answer to a message') ctrl.lastInputTurn = { turnId: 'message-turn', inputIds: ['message'], state: 'completed' };
          return notice;
        },
      }), 'child-kept');
      const runs = new Map([[state.runId, state]]);
      const controllers = new Map([[state.runId, ctrl]]);
      let refusals = 0;
      const refuseOnce = async () => { if (refusals++ === 0) throw createExecutionRunTranscriptCustodyError(); };
      const stored: string[] = [];
      const sendAcp: Parameters<typeof executeBoundedBackendRun>[0]['sendAcp'] = async (_provider, body) => {
        if (body.type === 'message') await refuseOnce();
        stored.push(body.type);
      };
      await executeBoundedBackendRun({
        ...state, params: state, runs, controllers, sendAcp, parentProvider: 'codex', getNowMs: () => 1, boundedTimeoutMs: null,
        ...(refused === 'the answer to a message' ? { publishInputReply: refuseOnce } : {}),
        finishRun: async (runId, next, toolResult, structuredMeta) => {
          await finishExecutionRun({ runId, next, toolResult, structuredMeta, runs, controllers, budgetRegistry: null,
            parentProvider: 'codex', sendAcp, terminalMarkerWritePromises: new Map(), enqueueMarkerWrite: async () => {} });
        },
      });
      expect(refusals).toBe(1);
      expect(runs.get(state.runId)).toMatchObject({ status: 'succeeded', summary: 'The links are fine.',
        error: { code: 'execution_run_transcript_custody_unavailable' } });
      // The result row, which the store took again, is written as for any finished Run.
      expect(stored).toEqual(['tool-result']);
    });

    it('does not resume an interrupted replacement after its job timed out', async () => {
      let releaseCancel!: () => void;
      const cancellation = new Promise<void>((resolve) => { releaseCancel = resolve; });
      const deliverInput = vi.fn(async () => ({ status: 'admitted' as const }));
      const runtime = createRuntime({
        deliverInput, cancel: () => cancellation,
        waitForTurnCompletion: () => new Promise<void>(() => {}),
      });
      const ctrl = createController(runtime, 'child-timeout-replacement');
      const runId = 'run-timeout-replacement';
      const state: ExecutionRunState = {
        runId, callId: 'call', sidechainId: 'side', sessionId: 'session-parent', depth: 0,
        intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
        instructions: 'review', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
        runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 0,
      };
      const controllers = new Map([[runId, ctrl]]);
      const runs = new Map([[runId, state]]);
      ctrl.admittedLiveInterventions.push({ message: 'replacement', delivery: 'interrupt', resolve() {}, reject() {} });
      const run = executeBoundedBackendRun({
        runId, callId: 'call', sidechainId: 'side', startedAtMs: 0,
        params: {
          sessionId: 'session-parent', intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
          instructions: 'review', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
          runClass: 'bounded', ioMode: 'request_response',
        },
        controllers, sendAcp: async () => {},
        parentProvider: 'codex', getNowMs: () => 1, boundedTimeoutMs: 1,
        finishRun: async (id, next, toolResult, structuredMeta) => {
          await finishExecutionRun({
            runId: id, next, toolResult, structuredMeta, runs, controllers, budgetRegistry: null,
            parentProvider: 'codex', sendAcp: async () => {}, terminalMarkerWritePromises: new Map(),
            // Persistence is external; host terminalization remains real.
            enqueueMarkerWrite: async () => {},
          });
        },
      });
      try {
        await run;
        expect(runs.get(runId)?.status).toBe('timeout');
        releaseCancel();
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(deliverInput).toHaveBeenCalledOnce();
      } finally {
        releaseCancel();
      }
    });

    it('publishes timeout and retires host custody while provider cancellation never settles', async () => {
      const cancel = vi.fn(() => new Promise<void>(() => {}));
      const runtime = createRuntime({
        cancel,
        waitForTurnCompletion: () => new Promise<void>(() => {}),
      });
      const runId = 'run-stalled-cancel';
      const ctrl = createController(runtime, 'child-stalled-cancel');
      const controllers = new Map([[runId, ctrl]]);
      const state: ExecutionRunState = {
        runId, callId: 'call-stalled-cancel', sidechainId: 'side-stalled-cancel',
        sessionId: 'parent-session', depth: 0, intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
        instructions: 'review', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
        runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 0,
      };
      const runs = new Map([[runId, state]]);
      const budgetRegistry = new ExecutionBudgetRegistry();
      expect(budgetRegistry.tryAcquireExecutionRun(runId)).toBe(true);
      let terminal = false;
      void ctrl.terminalPromise.then(() => { terminal = true; });
      const run = executeBoundedBackendRun({
        ...state, params: state, controllers, parentProvider: 'codex', getNowMs: () => 10,
        boundedTimeoutMs: 1, sendAcp: async () => {},
        finishRun: async (id, next, toolResult, structuredMeta) => {
          await finishExecutionRun({
            runId: id, next, toolResult, structuredMeta, runs, controllers, budgetRegistry,
            parentProvider: 'codex', sendAcp: async () => {}, terminalMarkerWritePromises: new Map(),
            // Marker persistence is the external boundary; terminal state, budget
            // release and controller settlement use their real owners.
            enqueueMarkerWrite: async () => {},
          });
        },
      });
      await vi.waitFor(() => expect(runs.get(runId)?.status).toBe('timeout'));
      await run;
      expect(cancel).toHaveBeenCalledWith('child-stalled-cancel');
      expect(terminal).toBe(true);
      expect(controllers.has(runId)).toBe(false);
      expect(budgetRegistry.tryAcquireExecutionRun('next-run')).toBe(true);
    });

    it('fails a refused typed input without waiting for a turn that was not admitted', async () => {
      const waitForTurnCompletion = vi.fn(async () => undefined);
      const failureCause = { phase: 'provider.input', errorClass: 'TypeError', errorCode: 'input_refused', httpStatus: 429 };
      const runtime = createRuntime({
        async deliverInput() {
          return { status: 'rejected', diagnostic: { code: 'input_refused', severity: 'error',
            message: 'PRIVATE_BOUNDED_READMISSION_BODY', details: { failureCause } }, retryable: false };
        },
        waitForTurnCompletion,
      });
      const ctrl = createController(runtime, 'child-refused');
      const rejectAdmission = vi.fn<(error: Error) => void>();
      const rejectQueued = vi.fn<(error: Error) => void>();
      const finishRun = vi.fn<FinishExecutionRun>(async () => {
        // A send may reach the controller while the terminal result is being published.
        ctrl.admittedLiveInterventions.push({ message: 'follow up', delivery: 'steer_if_supported', resolve() {}, reject: rejectQueued });
      });
      await executeBoundedBackendRun({
        runId: 'run-refused', callId: 'call-refused', sidechainId: 'side-refused', startedAtMs: 0,
        params: {
          sessionId: 'session-parent', intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
          instructions: 'review', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
          runClass: 'bounded', ioMode: 'request_response',
        },
        controllers: new Map([['run-refused', ctrl]]), sendAcp: async () => {},
        parentProvider: 'codex', getNowMs: () => 1, boundedTimeoutMs: null, finishRun,
        initialInputAdmission: { resolve: () => undefined, reject: rejectAdmission, checkpointInputWork: async () => {} },
      });
      expect(rejectAdmission).toHaveBeenCalledWith(expect.objectContaining({ executionRunErrorCode: 'input_refused' }));
      expect(rejectAdmission.mock.calls[0]?.[0].message).not.toContain('PRIVATE_BOUNDED_READMISSION_BODY');
      expect(projectExecutionRunError(rejectAdmission.mock.calls[0]?.[0])).toMatchObject({ code: 'input_refused', failureCause });
      expect(projectExecutionRunError(rejectQueued.mock.calls[0]?.[0])).toMatchObject({ code: 'input_refused', failureCause });
      expect(waitForTurnCompletion).not.toHaveBeenCalled();
      expect(finishRun).toHaveBeenCalledWith('run-refused',
        expect.objectContaining({ status: 'failed', error: expect.objectContaining({ code: 'input_refused' }) }),
        expect.anything());
    });

    it('classifies an untyped post-invocation steer throw as outcome unknown', async () => {
      let completeTurn!: () => void;
      const turnCompletion = new Promise<void>((resolve) => {
        completeTurn = resolve;
      });
      let rejectSteer!: (error: Error) => void;
      const steerRejected = new Promise<Error>((resolve) => {
        rejectSteer = resolve;
      });
      const steerInput = vi.fn(async () => {
        throw new Error('provider response stream disconnected');
      });
      const runtime = createRuntime({
        steerInput,
        waitForTurnCompletion: async () => await turnCompletion,
      });
      const ctrl = createController(runtime, 'child-ambiguous-steer');
      ctrl.admittedLiveInterventions.push({
        message: 'effectful steer',
        delivery: 'steer_if_supported',
        resolve() {},
        reject: rejectSteer,
      });
      const execution = executeBoundedBackendRun({
        runId: 'run-ambiguous-steer',
        callId: 'call-ambiguous-steer',
        sidechainId: 'side-ambiguous-steer',
        startedAtMs: 0,
        params: {
          sessionId: null,
          intent: 'delegate',
          backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
          instructions: 'keep working',
          permissionMode: 'read_only',
          retentionPolicy: 'ephemeral',
          runClass: 'bounded',
          ioMode: 'request_response',
        },
        controllers: new Map([['run-ambiguous-steer', ctrl]]),
        sendAcp: async () => {},
        parentProvider: 'codex',
        getNowMs: () => 1,
        boundedTimeoutMs: null,
        finishRun: async () => {},
      });

      const error = await steerRejected;
      expect(error).toMatchObject({
        executionRunErrorCode: 'execution_run_send_outcome_unknown',
      });
      expect(ctrl.turnCancelReason).toBe('outcome_unknown');
      expect(ctrl.turnCancelEpoch).toBe(ctrl.turnEpoch);
      expect(steerInput).toHaveBeenCalledOnce();

      completeTurn();
      await execution;
    });

    it.each([false, true])('admits waiting follow-ups in order only for a bounded Run without a fixed result (fixed=%s)', async fixed => {
      const firstTurn = Promise.withResolvers<{ code: string }>();
      const firstNotice = { code: 'codex_output_limit' };
      let observeCancel!: () => void;
      const cancellation = new Promise<'cancelled'>(resolve => { observeCancel = () => resolve('cancelled'); });
      const cancel = vi.fn(async () => { observeCancel(); });
      const deliverInput = vi.fn<ExecutionRunHostRuntime['deliverInput']>(async () => ({ status: 'admitted' }));
      const waitForTurnCompletion = vi.fn<NonNullable<ExecutionRunHostRuntime['waitForTurnCompletion']>>(async () => {})
        .mockReturnValueOnce(firstTurn.promise);
      const ctrl = createController(createRuntime({ deliverInput, waitForTurnCompletion, cancel }), 'bounded-wait');
      const firstReply = new Promise<Error | null>((resolve) => {
        ctrl.admittedLiveInterventions.push({
          message: 'follow-up', delivery: 'steer_if_supported', resolve: () => resolve(null), reject: resolve,
        });
      });
      const extraReply = new Promise<Error | null>((resolve) => {
        ctrl.admittedLiveInterventions.push({
          message: 'second follow-up', delivery: 'prompt', resolve: () => resolve(null), reject: resolve,
        });
      });
      let thirdReply: Promise<Error | null> | undefined;
      const finishRun = vi.fn<FinishExecutionRun>(async () => {});
      const run = executeBoundedBackendRun({
        runId: 'bounded-wait', callId: 'call', sidechainId: 'side', startedAtMs: 0,
        params: {
          sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
          instructions: 'initial task', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
          runClass: 'bounded', ioMode: 'request_response',
          ...(fixed ? { intentInput: { resultContract: { kind: 'text' } } } : {}),
        },
        controllers: new Map([['bounded-wait', ctrl]]), sendAcp: async () => {},
        parentProvider: 'codex', getNowMs: () => 1, boundedTimeoutMs: null, finishRun,
      });
      try {
        if (fixed) {
          expect(await Promise.race([extraReply, cancellation])).toMatchObject({ executionRunErrorCode: 'execution_run_busy' });
          expect(await firstReply).toMatchObject({ executionRunErrorCode: 'execution_run_busy' });
        } else {
          // Another message arriving in the same turn joins the ones that already wait.
          thirdReply = new Promise<Error | null>((resolve) => {
            ctrl.admittedLiveInterventions.push({
              message: 'third follow-up', delivery: 'prompt', resolve: () => resolve(null), reject: resolve,
            });
          });
          ctrl.admittedLiveInterventionsSignal?.resolve();
          ctrl.admittedLiveInterventionsSignal = null;
          await new Promise<void>(resolve => setImmediate(resolve));
        }
        expect(deliverInput).toHaveBeenCalledOnce();
        expect(cancel).not.toHaveBeenCalled();
      } finally {
        firstTurn.resolve(firstNotice);
        await run;
      }
      if (!fixed) expect(await Promise.all([firstReply, extraReply, thirdReply])).toEqual([null, null, null]);
      expect(finishRun.mock.calls[0]?.[1]).toMatchObject({ status: 'succeeded' });
      expect(finishRun.mock.calls[0]?.[1].error).toEqual(fixed ? firstNotice : undefined);
      expect(deliverInput.mock.calls.map(([, input]) => input.text)).toEqual(fixed
        ? [expect.stringContaining('initial task')]
        : [expect.stringContaining('initial task'), 'follow-up', 'second follow-up', 'third follow-up']);
    });

    it('allows retry after a typed pre-effect steer rejection', async () => {
      let completeTurn!: () => void;
      const turnCompletion = new Promise<void>((resolve) => {
        completeTurn = resolve;
      });
      const steerInput = vi.fn()
        .mockResolvedValueOnce({
          status: 'rejected' as const,
          diagnostic: { code: 'provider_busy', severity: 'error' as const, message: 'PRIVATE_BOUNDED_STEER_BODY' },
          retryable: true,
        })
        .mockResolvedValueOnce({ status: 'admitted' as const });
      const runtime = createRuntime({
        steerInput,
        waitForTurnCompletion: async () => await turnCompletion,
      });
      const ctrl = createController(runtime, 'child-retryable-steer');
      const enqueue = (message: string): Promise<Error | null> => new Promise((resolve) => {
        ctrl.admittedLiveInterventions.push({
          message,
          delivery: 'steer',
          resolve: () => resolve(null),
          reject: (error) => resolve(error),
        });
        ctrl.admittedLiveInterventionsSignal?.resolve();
        ctrl.admittedLiveInterventionsSignal = null;
      });
      const first = enqueue('first attempt');
      const execution = executeBoundedBackendRun({
        runId: 'run-retryable-steer',
        callId: 'call-retryable-steer',
        sidechainId: 'side-retryable-steer',
        startedAtMs: 0,
        params: {
          sessionId: null,
          intent: 'delegate',
          backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
          instructions: 'keep working',
          permissionMode: 'read_only',
          retentionPolicy: 'ephemeral',
          runClass: 'bounded',
          ioMode: 'request_response',
        },
        controllers: new Map([['run-retryable-steer', ctrl]]),
        sendAcp: async () => {},
        parentProvider: 'codex',
        getNowMs: () => 1,
        boundedTimeoutMs: null,
        finishRun: async () => {},
      });

      const refused = await first;
      expect(refused).toMatchObject({ executionRunErrorCode: 'provider_busy' });
      expect(refused?.message).not.toContain('PRIVATE_BOUNDED_STEER_BODY');
      expect(ctrl.turnCancelReason).toBeNull();
      await expect(enqueue('safe retry')).resolves.toBeNull();
      expect(steerInput).toHaveBeenCalledTimes(2);

      completeTurn();
      await execution;
    });

    it('preserves a structured review preflight failure as the canonical failed run result', async () => {
      const runtimeId = 'child_session_review_preflight';
      let ctrl!: ExecutionRunBackendController;
      const runtime = createRuntime({
        async deliverInput() {
          ctrl.buffer = JSON.stringify({
            status: 'failed',
            error: { code: 'deepsec_confirmation_required' },
            summary: 'DeepSec review requires confirmation.',
            overviewMarkdown: 'DeepSec review requires confirmation before launch.',
            findings: [],
            warning: { status: 'requires_confirmation', costClass: 'expensive' },
          });
          return { status: 'admitted' };
        },
        async waitForTurnCompletion() {},
      });
      ctrl = createController(runtime, runtimeId);
      const finishRun = vi.fn<FinishExecutionRun>();

      await executeBoundedBackendRun({
        runId: 'run_review_preflight_1',
        callId: 'subagent_run_review_preflight_1',
        sidechainId: 'subagent_run_review_preflight_1',
        startedAtMs: 0,
        params: {
          sessionId: 'parent_session_review_preflight',
          intent: 'review',
          backendTarget: { kind: 'builtInAgent', agentId: 'deepsec' },
          instructions: 'review it',
          permissionMode: 'read_only',
          retentionPolicy: 'ephemeral',
          runClass: 'bounded',
          ioMode: 'request_response',
        },
        controllers: new Map([['run_review_preflight_1', ctrl]]),
        sendAcp: async () => {},
        parentProvider: 'deepsec',
        getNowMs: () => 1,
        boundedTimeoutMs: null,
        finishRun,
      });

      expect(finishRun).toHaveBeenCalledWith(
        'run_review_preflight_1',
        expect.objectContaining({
          status: 'failed',
          summary: 'DeepSec review requires confirmation.',
          error: {
            code: 'deepsec_confirmation_required',
            message: 'DeepSec review requires confirmation.',
          },
        }),
        expect.objectContaining({
          output: expect.objectContaining({
            status: 'failed',
            error: { code: 'deepsec_confirmation_required' },
          }),
          isError: true,
        }),
        expect.objectContaining({
          kind: 'review_findings.v2',
          payload: expect.objectContaining({
            warning: { status: 'requires_confirmation', costClass: 'expensive' },
          }),
        }),
      );
    });

    it('keeps waiting past the bounded timeout when runtime liveness reports active work', async () => {
    const runtimeId = 'child_session_liveness_active';
    let ctrl!: ExecutionRunBackendController;
    const probeTurnLiveness = vi.fn(async () => ({
      active: true,
      reason: 'provider_turn_active',
    }));
    const cancel = vi.fn(async () => {});
    const runtime = createRuntime({
      async deliverInput() {
        ctrl.buffer = JSON.stringify({ findings: [], summary: 'ok' });
        return { status: 'admitted' };
      },
      cancel,
      async waitForTurnCompletion() {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 30);
        });
      },
    });
    Object.assign(runtime, { probeTurnLiveness });
    ctrl = createController(runtime, runtimeId);
    const finishRun = vi.fn<FinishExecutionRun>();

    await executeBoundedBackendRun({
      runId: 'run_liveness_active_1',
      callId: 'subagent_run_liveness_active_1',
      sidechainId: 'subagent_run_liveness_active_1',
      startedAtMs: 0,
      params: {
        sessionId: 'parent_session_liveness_active',
        intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        instructions: 'review it',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
      controllers: new Map([['run_liveness_active_1', ctrl]]),
      sendAcp: async () => {},
      parentProvider: 'codex',
      getNowMs: () => 1,
      boundedTimeoutMs: 10,
      finishRun,
    });

    expect(probeTurnLiveness).toHaveBeenCalledWith(runtimeId);
    expect(cancel).not.toHaveBeenCalled();
        expect(finishRun).toHaveBeenCalledWith(
            'run_liveness_active_1',
            expect.objectContaining({ status: 'succeeded' }),
            expect.objectContaining({
                output: expect.objectContaining({ status: 'succeeded' }),
            }),
            expect.objectContaining({ kind: 'review_findings.v2' }),
        );
    });

    it('times out when the bounded wait elapses without backend liveness proof', async () => {
        const runtimeId = 'child_session_no_liveness_proof';
        const cancel = vi.fn(async () => {});
        const runtime = createRuntime({
            cancel,
            async waitForTurnCompletion() {
                await new Promise<void>(() => {});
            },
        });
        const ctrl = createController(runtime, runtimeId);
        const finishRun = vi.fn<FinishExecutionRun>();
        await executeBoundedBackendRun({
            runId: 'run_no_liveness_proof_1',
            callId: 'subagent_run_no_liveness_proof_1',
            sidechainId: 'subagent_run_no_liveness_proof_1',
            startedAtMs: 0,
            params: {
                sessionId: 'parent_session_no_liveness_proof',
                intent: 'review',
                backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
                instructions: 'review it',
                permissionMode: 'read_only',
                retentionPolicy: 'ephemeral',
                runClass: 'bounded',
                ioMode: 'request_response',
            },
            controllers: new Map([['run_no_liveness_proof_1', ctrl]]),
            sendAcp: async () => {},
            parentProvider: 'codex',
            getNowMs: () => 1,
            boundedTimeoutMs: 10,
            finishRun,
        });

        expect(cancel).toHaveBeenCalledWith(runtimeId);
        expect(finishRun).toHaveBeenCalledWith(
            'run_no_liveness_proof_1',
            expect.objectContaining({
                status: 'timeout',
                error: expect.objectContaining({ code: 'provider_inactivity_timeout',
                    runtimeIssueV1: expect.objectContaining({ status: 'failed', code: 'provider_inactivity_timeout' }) }),
            }),
            expect.objectContaining({
                output: expect.objectContaining({
                    status: 'timeout',
                    error: expect.objectContaining({ code: 'provider_inactivity_timeout' }),
                }),
                isError: true,
            }),
        );
    });

    it('classifies typed provider wait timeouts as execution-run timeouts', async () => {
    const runtimeId = 'child_session_typed_provider_timeout';
    const livenessProbe = { active: false, reason: 'provider_idle' };
    const providerTimeout = Object.assign(new Error('Timed out after 250ms'), {
      executionRunErrorCode: 'provider_inactivity_timeout',
      livenessProbe,
    });
    const cancel = vi.fn(async () => {});
    const runtime = createRuntime({
      cancel,
      async waitForTurnCompletion() {
        throw providerTimeout;
      },
    });
    const ctrl = createController(runtime, runtimeId);
    const finishRun = vi.fn<FinishExecutionRun>();

    await executeBoundedBackendRun({
      runId: 'run_typed_provider_timeout_1',
      callId: 'subagent_run_typed_provider_timeout_1',
      sidechainId: 'subagent_run_typed_provider_timeout_1',
      startedAtMs: 0,
      params: {
        sessionId: 'parent_session_typed_provider_timeout',
        intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        instructions: 'review it',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
      controllers: new Map([['run_typed_provider_timeout_1', ctrl]]),
      sendAcp: async () => {},
      parentProvider: 'codex',
      getNowMs: () => 1,
      boundedTimeoutMs: 250,
      finishRun,
    });

    expect(cancel).toHaveBeenCalledWith(runtimeId);
    expect(finishRun).toHaveBeenCalledWith(
      'run_typed_provider_timeout_1',
      expect.objectContaining({
        status: 'timeout',
        error: expect.objectContaining({ code: 'provider_inactivity_timeout' }),
      }),
      expect.objectContaining({
        output: expect.objectContaining({
          status: 'timeout',
          error: expect.objectContaining({ code: 'provider_inactivity_timeout' }),
          livenessProbe,
        }),
        isError: true,
      }),
    );
  });

  it('preserves a non-timeout typed controller failure in the terminal result', async () => {
    const runtimeId = 'child_session_output_limit';
    const outputLimit = Object.assign(new Error('Execution-run task output exceeded the configured limit.'), {
      executionRunErrorCode: 'execution_run_output_limit_exceeded',
    });
    const runtime = createRuntime({
      async waitForTurnCompletion() {
        throw outputLimit;
      },
    });
    const ctrl = createController(runtime, runtimeId);
    const finishRun = vi.fn<FinishExecutionRun>();

    await executeBoundedBackendRun({
      runId: 'run_output_limit_1',
      callId: 'subagent_run_output_limit_1',
      sidechainId: 'subagent_run_output_limit_1',
      startedAtMs: 0,
      params: {
        sessionId: null,
        intent: 'task',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        instructions: 'produce output',
        permissionMode: 'read_only',
        retentionPolicy: 'ephemeral',
        runClass: 'bounded',
        ioMode: 'request_response',
      },
      controllers: new Map([['run_output_limit_1', ctrl]]),
      sendAcp: async () => {},
      parentProvider: 'codex',
      getNowMs: () => 1,
      boundedTimeoutMs: null,
      finishRun,
    });

    expect(finishRun).toHaveBeenCalledWith(
      'run_output_limit_1',
      expect.objectContaining({
        status: 'failed',
        error: expect.objectContaining({ code: 'execution_run_output_limit_exceeded' }),
      }),
      expect.objectContaining({
        output: expect.objectContaining({
          status: 'failed',
          error: expect.objectContaining({ code: 'execution_run_output_limit_exceeded' }),
        }),
        isError: true,
      }),
    );
  });
});
