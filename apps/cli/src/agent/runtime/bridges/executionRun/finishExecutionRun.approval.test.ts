import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createActionExecutor, type ApprovalRequest } from '@happier-dev/protocol';
import { ExecutionRunGetResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { ReviewCommentV1Schema } from '@happier-dev/protocol/reviews/comments/v1';
import { ReviewCommentActionInputSchemasV1, ReviewCommentActionOutputSchemasV1 } from '@happier-dev/protocol/reviews/comments/actions';

import { configuration, reloadConfiguration } from '@/configuration';
import { resolveReleaseRingScopedBasename } from '@/cli/runtime/publicReleaseChannel';
import { gcExecutionRunMarkers, readRetainedExecutionRunRecord, retainExecutionRunState } from '@/daemon/executionRunRegistry';
import type { ExecutionRunController } from '@/agent/executionRuns/controllers/types';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { borrowExecutionRunRuntimeTurn } from './hostRuntime/borrowedTurn';
import { finishExecutionRun } from './finishExecutionRun';
import { projectExecutionRunPublicState } from './publicState';
import { createExecutionRunOccurrenceWitnessRegistry, projectExecutionRunInputTurns } from './runOccurrenceWitness';
import { settleExecutionRunController } from './settleExecutionRunController';
import type { ExecutionRunState } from './executionRunTypes';
import { createTestExecutionRunHostRuntime } from './testkit';
import type { AgentExecutionRunConversationEventV1, AgentExecutionRunOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import { createNativeAgentExecutionRunHostRuntime, createNativeAgentSessionExecutionRunHostRuntime, createNativeAgentSessionInteractionHostRuntime } from './nativeAgentExecutionRun';
import { createNativeSessionBoundary, createVoiceSessionContextLease } from './testkit/nativeSessionContext';

let directory: string;
let priorHome: string | undefined;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'happier-run-approval-'));
  priorHome = process.env.HAPPIER_HOME_DIR;
  process.env.HAPPIER_HOME_DIR = directory;
  reloadConfiguration();
});
afterEach(() => {
  if (priorHome === undefined) delete process.env.HAPPIER_HOME_DIR;
  else process.env.HAPPIER_HOME_DIR = priorHome;
  reloadConfiguration();
  rmSync(directory, { recursive: true, force: true });
});

function controllerFixture(occurrenceId: string, kind: ExecutionRunController['kind']): ExecutionRunController {
  const common = { controllerOccurrenceId: occurrenceId, cancelled: false, lastMarkerWriteAtMs: 0,
    terminalPromise: Promise.resolve(), resolveTerminal: () => {} };
  return kind === 'voice_agent' ? {
    ...common, kind, voiceAgentId: 'run', transcript: { persistenceMode: 'ephemeral', epoch: 0 },
    externalStreamIdByInternal: new Map(), internalStreamIdByExternal: new Map(),
    pendingTranscriptTurnByExternalStreamId: new Map(), terminalReadByExternalStreamId: new Map(), readInFlightByExternalStreamId: new Map(),
  } : {
    ...common, kind, backend: createTestExecutionRunHostRuntime(), backendSupportsResume: false, runtimeId: 'native-run',
    buffer: '', sidechainStreamBuffer: '', sidechainStreamKey: 'stream', streamWriter: null,
    turnCount: 0, turnEpoch: 0, turnInFlight: false, turnCancelReason: null, turnCancelEpoch: null,
    admittedLiveInterventions: [], admittedLiveInterventionsSignal: null,
  };
}

describe('terminal Run approval occurrence custody', () => {
  it.each([
    { kind: 'backend', status: 'succeeded', replacement: false },
    { kind: 'backend', status: 'failed', replacement: false },
    { kind: 'backend', status: 'cancelled', replacement: false },
    { kind: 'voice_agent', status: 'succeeded', replacement: false },
    { kind: 'backend', status: 'succeeded', replacement: true },
    { kind: 'voice_agent', status: 'succeeded', replacement: true },
  ] as const)('replays $kind/$status approval once after its Run settles, even after a later occurrence (replacement=$replacement)', async ({ kind, status, replacement }) => {
    const run: ExecutionRunState = {
      runId: 'run', callId: 'call', sidechainId: 'sidechain', sessionId: 'session', depth: 0,
      intent: kind === 'voice_agent' ? 'voice_agent' : 'delegate', backendId: 'codex',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, instructions: 'Propose an edit',
      permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
      status: 'running', startedAtMs: 1,
    };
    const runs = new Map([[run.runId, run]]);
    const controllers = new Map([[run.runId, controllerFixture('original-occurrence', kind)]]);
    const registry = createExecutionRunOccurrenceWitnessRegistry(controllers);
    const register = () => {
      const controller = controllers.get(run.runId)!;
      const lifetime = new AbortController();
      const registration = registry.register({ runId: run.runId, sidechainId: run.sidechainId, controller,
        runtimeLifetimeSignal: lifetime.signal, readActiveTurnAdmissionWitness: () => null });
      controller.releaseSessionInputAttachment = async () => { registration.dispose(); };
      return lifetime;
    };
    const lifetime = register();
    let approval: ApprovalRequest | null = null;
    let body = 'Original finding';
    let effects = 0;
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      // Artifact persistence, Home authorization and the comment service are system boundaries.
      approvalsCreate: async ({ request }) => { approval = structuredClone(request); return { artifactId: 'approval' }; },
      approvalsGet: async () => structuredClone(approval),
      approvalsUpdate: async ({ request }) => { approval = structuredClone(request); return { ok: true }; },
      isApprovalExecutionOriginCurrent: async () => true,
      executionRunGet: async () => {
        const current = runs.get(run.runId)!;
        const inputTurns = projectExecutionRunInputTurns({ runId: run.runId, retained: current.inputTurns,
          controller: controllers.get(run.runId), reader: registry.reader });
        return ExecutionRunGetResponseSchema.parse({ run: projectExecutionRunPublicState({ ...current, inputTurns }) });
      },
      reviewCommentAction: async ({ input }) => {
        const nextBody = ReviewCommentActionInputSchemasV1['reviews.comments.edit'].parse(input).nextBody;
        if (typeof nextBody === 'string') body = nextBody;
        else if (nextBody.t === 'plain' && typeof nextBody.v === 'string') body = nextBody.v;
        else throw new Error('Expected the plain comment-edit boundary');
        effects += 1;
        return ReviewCommentActionOutputSchemasV1['reviews.comments.edit'].parse({ comment: ReviewCommentV1Schema.parse({
          v: 1, id: 'comment', accountId: 'account', workspace: { machineId: 'machine', path: '/workspace' }, sessionId: 'session',
          anchor: { kind: 'file', filePath: 'a.ts' }, snapshot: { kind: 'none', capturedAt: 1 }, body,
          bodyVersion: 2, edits: [], author: { kind: 'plugin', pluginId: 'acme.external-review' }, state: 'open', flags: {},
          dispositions: {}, threadId: 'comment', transitions: [], createdAt: 1, updatedAt: 2, serverRevision: 2,
        }) });
      },
    });
    await expect(executor.execute('reviews.comments.edit', {
      workspace: { machineId: 'machine', path: '/workspace' }, commentId: 'comment',
      expectedServerRevision: 1, expectedBodyVersion: 1, nextBody: 'Approved edit', clientMutationId: 'edit',
    }, {
      surface: 'agent', authority: 'account_automation', serverId: 'home', serverIdentityId: 'srv_home',
      actionRequestId: 'request', defaultSessionId: 'session', defaultSessionMachineId: 'machine',
      runtimeRunId: run.runId, runtimeRunOccurrenceId: 'original-occurrence',
      actionCaller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 },
      reviewCommentPrincipal: { actor: { kind: 'agent', agentId: 'acme.external/agent', sessionId: 'session' } },
    })).resolves.toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(approval).toMatchObject({ executionOriginV1: { runId: run.runId, runOccurrenceId: 'original-occurrence' } });
    expect(body).toBe('Original finding');

    if (replacement) {
      controllers.set(run.runId, controllerFixture('replacement-occurrence', kind));
      register();
    }
    // Native failure/Stop can retire live authority before host terminal publication.
    if (status !== 'succeeded') lifetime.abort();
    await finishExecutionRun({ runId: run.runId, next: { status, finishedAtMs: 2 }, toolResult: { output: 'Finished' },
      runs, controllers, budgetRegistry: null, parentProvider: 'codex', sendAcp: async () => {},
      enqueueMarkerWrite: async (_id, write) => { await write(); }, terminalMarkerWritePromises: new Map() });
    const controller = controllers.get(run.runId)!;
    await settleExecutionRunController({ runId: run.runId, controller, controllers });
    expect(controllers.size).toBe(0);
    expect(registry.reader.readCurrentRunOccurrence(run.runId)).toBeNull();
    // Read the producer's sealed persisted state through its actual restart reader.
    const retained = await readRetainedExecutionRunRecord(run.runId);
    expect(retained?.state.status).toBe(status);
    // Source identity survives independently of optional parent-report custody.
    expect(retained?.state).toMatchObject({ terminalOccurrenceId: expect.any(String) });
    runs.set(run.runId, retained!.state);
    const decide = () => executor.execute('approval.request.decide', { artifactId: 'approval', decision: 'approve' }, {
      surface: 'cli', authority: 'present_user', serverId: 'home', serverIdentityId: 'srv_home',
      runtimeAccountId: 'account', actionCaller: { kind: 'host' },
    });
    const decision = await decide();
    // The exact reviewed edit is approved; a later Run occurrence does not withdraw it.
    expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
    expect(body).toBe('Approved edit');
    expect(effects).toBe(1);
    await decide();
    expect(effects).toBe(1);
  });
});

describe('terminal Run transcript mapping', () => {
  it('keeps only Run-owned terminal identity after visibility state expires', async () => {
    const runDirectory = join(directory, 'tmp', resolveReleaseRingScopedBasename('daemon-execution-runs', configuration.publicReleaseRing));
    const mappingDirectory = join(runDirectory, 'transcript-map-v1');
    const readMappings = () => existsSync(mappingDirectory)
      ? readdirSync(mappingDirectory).map(name => JSON.parse(readFileSync(join(mappingDirectory, name), 'utf8')))
      : [];

    const run: ExecutionRunState = {
      runId: 'independent-run', callId: 'call', sidechainId: 'sidechain', sessionId: 'parent-happier-id', depth: 0,
      intent: 'delegate', backendId: 'codex', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      instructions: 'Fixture input must stay in the sealed record', permissionMode: 'read_only',
      retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 1,
    };
    const controller = controllerFixture('run-occurrence', 'backend');
    if (controller.kind !== 'backend') throw new Error('Expected the backend fixture');
    const finish = async (state: ExecutionRunState, vendorSessionId: string, borrowed = false) => {
      const backend = createTestExecutionRunHostRuntime({ providerSessionId: vendorSessionId });
      const runtime = borrowed ? borrowExecutionRunRuntimeTurn(backend, 'another-live-runtime', () => true, async () => {}) : backend;
      await retainExecutionRunState(state);
      const runs = new Map([[state.runId, state]]);
      const controllers = new Map([[state.runId, { ...controller, backend: runtime, backendSupportsResume: true }]]);
      const pendingWrites = new Map<string, Promise<void>>();
      await finishExecutionRun({ runId: state.runId, next: { status: 'succeeded', finishedAtMs: 2 },
        toolResult: { output: 'Fixture output must stay in the sealed record' }, runs, controllers, budgetRegistry: null,
        parentProvider: 'codex', sendAcp: async () => {}, enqueueMarkerWrite: async (_id, write) => { await write(); },
        terminalMarkerWritePromises: pendingWrites });
    };

    await retainExecutionRunState(run);
    expect(readMappings()).toEqual([]);
    await finish(run, 'independent-vendor-id');
    await finish({ ...run, runId: 'retained-run', retentionPolicy: 'resumable' }, 'retained-vendor-id');
    await finish({ ...run, runId: 'borrowed-run' }, 'borrowed-vendor-id', true);
    await finish({ ...run, runId: 'detached-without-parent', sessionId: null }, 'unparented-vendor-id');

    await gcExecutionRunMarkers({ nowMs: 25_200_001, terminalTtlMs: 21_600_000, expiredEphemeralRunsOnly: true,
      isPidAlive: () => true, isPidSafeHappyProcess: () => true });
    expect(await readRetainedExecutionRunRecord(run.runId)).toBeNull();
    expect(readMappings()).toEqual(expect.arrayContaining([
      { parentSessionId: 'parent-happier-id', runId: 'independent-run', backend: 'codex',
        vendorSessionId: 'independent-vendor-id', completedAt: 2, retained: false },
      { parentSessionId: 'parent-happier-id', runId: 'retained-run', backend: 'codex',
        vendorSessionId: 'retained-vendor-id', completedAt: 2, retained: true },
    ]));
    expect(readMappings()).toHaveLength(2);
  });
});

describe('native Run transcript custody', () => {
  it.each(['finite', 'interaction', 'conversation'] as const)('maps only independently created vendor ids from the %s Run open', async (adapter) => {
    const parentVendor = 'main-vendor';
    const mappingDirectory = join(directory, 'tmp',
      resolveReleaseRingScopedBasename('daemon-execution-runs', configuration.publicReleaseRing), 'transcript-map-v1');
    const readMappings = (): { runId: string; vendorSessionId: string }[] => existsSync(mappingDirectory)
      ? readdirSync(mappingDirectory).map(name => JSON.parse(readFileSync(join(mappingDirectory, name), 'utf8')))
      : [];
    const createHost = adapter === 'finite' ? createNativeAgentSessionExecutionRunHostRuntime : createNativeAgentSessionInteractionHostRuntime;
    for (const [kind, vendorId, expectMapping] of [
      ['create', 'created-vendor', true], ['resume', parentVendor, false],
      ['fork', 'child-vendor', true], ['fork', parentVendor, false],
    ] as const) {
      const runId = adapter + '-' + kind + '-' + vendorId;
      const boundary = createNativeSessionBoundary(() => vendorId);
      const controller = controllerFixture('occurrence-' + runId, 'backend');
      if (controller.kind !== 'backend') throw new Error('Expected the backend fixture');
      const fork = kind === 'fork' ? {
        source: { sessionId: 'parent-happier', cwd: directory, providerSessionId: parentVendor },
        onOpened() {}, async prepareReplay() { throw new Error('Unexpected fork fallback'); },
      } : undefined;
      const opens: AgentExecutionRunOpenRequest[] = [];
      const conversation = {
        async openConversation(request: AgentExecutionRunOpenRequest) {
          opens.push(request);
          let listener: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
          return {
            watch(next: (event: AgentExecutionRunConversationEventV1) => void) {
              listener = next;
              next({ kind: 'provider-session-id', providerSessionId: vendorId });
              return { dispose() { listener = undefined; } };
            },
            async send(input: import('@happier-dev/plugin-sdk/agents/runtime').AgentSessionSendRequest) {
              listener?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
              listener?.({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
              listener?.({ kind: 'turn-complete', turnId: input.delivery.turnId });
              return { status: 'admitted' as const };
            },
            async dispose() {},
          };
        },
      };
      const lease = { pluginId: 'acme.agent', pluginVersion: '1.0.0', agentId: 'acme.agent/default',
        localAgentId: 'default', occurrenceId: runId, isCurrent: () => true };
      const backend = adapter === 'conversation' ? createNativeAgentExecutionRunHostRuntime({
        runtime: { sessions: { executionRunContextV1: conversation, async open() { throw new Error('Unexpected Session open'); } } },
        executionRunContextV1: conversation, retainedConversation: true, ...(fork ? { sessionFork: fork } : {}),
        lease, supportsResume: true,
        options: { cwd: directory, runId, scope: 'detached', backendId: lease.agentId, permissionMode: 'read_only',
          start: { intent: 'side_question', runClass: 'long_lived', retentionPolicy: 'resumable' } },
      }) : createHost({
        runtime: { sessions: { open: boundary.open } },
        lease,
        options: { cwd: directory, runId, scope: 'session_owned', backendId: lease.agentId, permissionMode: 'read_only',
          start: { intent: 'side_question', ...(fork ? { sideQuestionNativeFork: fork } : {}) } },
        supportsResume: true,
        sessionCapabilities: { open: ['create', 'resume', 'fork'], delivery: ['newTurn'], cancel: false },
        createSessionContext: ({ services, signal }) => createVoiceSessionContextLease({ services, signal, async dispose() {} }),
      });
      const state: ExecutionRunState = { runId, callId: 'call', sidechainId: 'side', sessionId: 'parent-happier', depth: 0,
        intent: 'delegate', backendId: 'codex', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
        instructions: 'Fixture input', permissionMode: 'read_only', retentionPolicy: kind === 'resume' ? 'resumable' : 'ephemeral',
        runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 1 };
      try {
        const { runtimeId } = await backend.provisionRuntime(kind === 'resume' ? { resumeRuntimeId: parentVendor }
          : kind === 'fork' && adapter === 'finite' ? undefined : { initialPrompt: 'Open the owned fixture' });
        if (kind === 'fork' && adapter === 'finite') {
          await backend.deliverInput(runtimeId, { text: 'Open the fork input' });
        }
        if (kind !== 'resume' && adapter !== 'conversation') {
          boundary.complete('Completed input');
          await backend.waitForTurnCompletion?.();
        }
        expect((adapter === 'conversation' ? opens : boundary.opens).map(request => request.kind)).toEqual([kind]);
        await finishExecutionRun({ runId, next: { status: 'succeeded', finishedAtMs: 2 }, toolResult: { output: 'Finished' },
          runs: new Map([[runId, state]]), controllers: new Map([[runId, { ...controller, backend, runtimeId, backendSupportsResume: true }]]),
          budgetRegistry: null, parentProvider: 'codex', sendAcp: async () => {},
          enqueueMarkerWrite: async (_id, write) => { await write(); }, terminalMarkerWritePromises: new Map() });
      } finally { await backend.dispose(); }
      expect(readMappings().find(row => row.runId === runId)?.vendorSessionId).toBe(expectMapping ? vendorId : undefined);
    }
    expect(readMappings().map(row => row.vendorSessionId).sort()).toEqual(['child-vendor', 'created-vendor']);
  });
});
