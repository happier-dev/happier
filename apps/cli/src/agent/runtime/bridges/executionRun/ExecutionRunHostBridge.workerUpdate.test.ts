import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, rename, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { readArtifactWorkspaceFile } from '@/session/actions/publishArtifactFromWorkspaceFile';
import { renderWorkerUpdatePromptBlockV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExecutionRunState } from './executionRunTypes';
import { configuration, reloadConfiguration } from '@/configuration';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { acknowledgeExecutionRunWorkerUpdate, gcExecutionRunMarkers, isExecutionRunResultWaitingForSession, isExecutionRunTerminalDeliveredToParent, readPendingExecutionRunWorkerUpdates, readRetainedExecutionRunRecord, retainExecutionRunState, retainExecutionRunWorkerUpdate } from '@/daemon/executionRunRegistry';
import type { RpcHandler } from '@/api/rpc/types';
import { registerExecutionRunHandlers } from '@/rpc/handlers/executionRuns';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ActionRequestAttributionV1Schema } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { ExecutionRunFollowFrontierResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { ExecutionRunResumeHandleSchema } from '@happier-dev/protocol/execution/runs/startRequest';
import { deriveExecutionRunWorkerUpdateLocalId } from './executionRunWorkerUpdate';
import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';
import { finishExecutionRun } from './finishExecutionRun';
import { stopExecutionRun } from './executionRunStop';
import { VoiceAgentManager } from '@/agent/voice/agent/VoiceAgentManager';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import type { ExecutionRunBackendController, ExecutionRunController } from '@/agent/executionRuns/controllers/types';
import { createTestExecutionRunHostRuntime } from './testkit/runtime';
import { resolveExecutionRunLifecycle } from './resolveExecutionRunLifecycle';
import { settleExecutionRunController } from './settleExecutionRunController';
import { buildExecutionRunTranscriptCall, createCommittedExecutionRunTranscriptPublisher } from './executionRunTranscriptPublisher';
import { writeExecutionRunActivityMarker } from './activityMarkers';
import { createHostWorkerUpdatePublication } from '@/agent/runtime/session/contextOnly/hostWorkerUpdatePublication';
import { createRuntimeSessionClientDurableMutationOutbox } from '@/api/session/client/transport/mutations/createRuntimeSessionClientDurableMutationOutbox';
import { loadSessionClientDurableMutationOutbox, resolveSessionClientDurableMutationOutboxPath } from '@/api/session/client/transport/mutations/sessionClientDurableMutationPersistence';
import { createTranscriptMessageAppendMutation, type SessionClientDurableMutationSocket } from '@/api/session/client/transport/mutations/sessionClientDurableMutationTypes';
import { createApiSessionClientFixture, createMockSession, createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { ApiSessionClient } from '@/api/session/sessionClient';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { io } from 'socket.io-client';
import { createApiSessionSocketStub, createSessionTranscriptHomeStub } from '@/testkit/backends/apiSessionSocketHarness';
import { FeaturesResponseSchema, SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1 } from '@happier-dev/protocol';
import type { WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { DelegateProfile } from '@/agent/executionRuns/profiles/delegate/DelegateProfile';
import type { FollowPolicyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';

const filesystemBoundary = vi.hoisted(() => ({
  beforeLink: null as null | ((path: unknown) => Promise<void>),
  onOpen: null as null | ((path: unknown, handle: import('node:fs/promises').FileHandle) => void),
  onWriteFile: null as null | ((path: unknown) => void),
}));

// Preserve real file handles and all registry logic while controlling one competing OS read.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    link: async (...args: Parameters<typeof actual.link>) => {
      await filesystemBoundary.beforeLink?.(args[1]);
      return actual.link(...args);
    },
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      filesystemBoundary.onWriteFile?.(args[0]);
      return actual.writeFile(...args);
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      filesystemBoundary.onOpen?.(args[0], handle);
      return handle;
    },
  };
});

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'happier-worker-update-'));
  vi.stubEnv('HAPPIER_HOME_DIR', directory);
  vi.stubEnv('HAPPIER_PUBLIC_RELEASE_CHANNEL', undefined);
  vi.stubEnv('HAPPIER_RELEASE_RING', undefined);
  vi.stubEnv('HAPPIER_RELEASE_CHANNEL', undefined);
  filesystemBoundary.beforeLink = null;
  filesystemBoundary.onOpen = null;
  filesystemBoundary.onWriteFile = null;
  reloadConfiguration();
});
afterEach(() => {
  vi.unstubAllEnvs();
  filesystemBoundary.beforeLink = null;
  filesystemBoundary.onOpen = null;
  filesystemBoundary.onWriteFile = null;
  reloadConfiguration();
  rmSync(directory, { recursive: true, force: true });
});

async function createBridge() {
  return new ExecutionRunHostBridge({
    parentProvider: 'acme.parent', cwd: directory, happyHomeDir: directory,
    sendAcp: async () => {},
  });
}

async function readNaturalWorkerUpdate(bridge: ExecutionRunHostBridge, signal: AbortSignal) {
  return (await bridge.prepareWorkerUpdates('parent_session', { signal }))[0] ?? null;
}

/** Real terminal owner state and disk custody; no internal runtime factory is mocked. */
async function retainTerminalRun(finalText: unknown = 'The requested change is implemented.', ciphertextOverride?: string,
  status: 'succeeded' | 'failed' | 'cancelled' = 'succeeded', runReportPolicy?: FollowPolicyV1,
  runClass: ExecutionRunState['runClass'] = 'bounded', parentRunId?: string,
  launch?: ExecutionRunState['launch']) {
  const run: ExecutionRunState = {
    runId: 'retained-run', callId: 'call-1', sidechainId: 'side-1', sessionId: 'parent_session', depth: 0,
    intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'acme.actual' }, backendId: 'acme.actual',
    effectiveEngine: { agentId: 'acme.actual', modelId: 'actual-model' },
    instructions: 'Implement the change.', permissionMode: 'read_only', retentionPolicy: 'resumable',
    runClass, ioMode: 'request_response', notifyParentOnCompletion: true,
    ...(runReportPolicy ? { runReportPolicy } : {}),
    ...(parentRunId ? { parentRunId } : {}),
    ...(launch ? { launch } : {}),
    status: 'running', startedAtMs: 1,
  };
  const runs = new Map([[run.runId, run]]);
  await finishExecutionRun({
    runId: run.runId, next: { status, finishedAtMs: 2 }, toolResult: { output: finalText },
    runs, controllers: new Map(), budgetRegistry: null, parentProvider: 'acme.parent', sendAcp: async () => {},
    enqueueMarkerWrite: async (_runId, write) => { await write(); }, terminalMarkerWritePromises: new Map(),
  });
  if (ciphertextOverride) {
    const markerDir = join(directory, 'tmp', 'daemon-execution-runs');
    const entry = readdirSync(markerDir).find((name) => name.startsWith('worker-update-') && name.endsWith('.sealed'));
    if (!entry) throw new Error('Expected the retained terminal custody file');
    writeFileSync(join(markerDir, entry), ciphertextOverride);
  }
  return runs.get(run.runId)!;
}

async function createCompletionJournal(sessionId: string, socket: SessionClientDurableMutationSocket | null) {
  const outbox = createRuntimeSessionClientDurableMutationOutbox({ token: 'test', sessionId, flushOnReady: false,
    getSocket: () => socket, requestReconnect: () => undefined });
  await outbox.setSessionSyncPendingInputServerContract({ mode: 'session_sync_v2_pending_input_v1',
    runtimeActivity: 'v2', pendingInput: 'v1', publisherAuthority: 'indeterminate', sessionConnectionEpoch: 1,
    socket: {}, transcriptTransport: { mode: 'session_transcript_observation_v1' } });
  const session = createApiSessionClientFixture();
  // Keep the real session journal and vary only the transcript transport and file boundary.
  session.enqueueAgentMessageCommitted = async (_provider, body, options) => outbox.enqueueTranscriptMessage(
    createTranscriptMessageAppendMutation({ sessionId, localId: options.localId, content: JSON.stringify(body),
      messageRole: body.type === 'event' ? 'event' : 'agent', createdAt: 1, provenance: options.provenance }),
    { ...options },
  );
  return { session, outbox };
}

function createFinishingRun(sessionId: string, overrides: Partial<ExecutionRunState> = {}) {
  const run: ExecutionRunState = { runId: 'finishing-run', callId: 'finishing-call', sidechainId: 'finishing-sidechain',
    sessionId, depth: 0, intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
    instructions: 'Complete the work.', permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded',
    ioMode: 'request_response', status: 'running', startedAtMs: 1, ...overrides };
  return { runId: run.runId, runs: new Map([[run.runId, run]]), next: { status: 'succeeded', finishedAtMs: 2 } as const,
    toolResult: { output: { status: 'succeeded' } }, controllers: new Map<string, ExecutionRunController>(),
    budgetRegistry: null, parentProvider: 'codex',
    enqueueMarkerWrite: async (_runId: string, write: () => Promise<void>) => { await write(); },
    terminalMarkerWritePromises: new Map<string, Promise<void>>() };
}

describe('Session-owned Run completion and transcript custody', () => {
  it('keeps an ended Run’s selected result off the old lead after reopening when Home has not accepted it', async () => {
    const sessionId = 'parent_session';
    const fixture = createFinishingRun(sessionId, {
      admittedAccountId: 'owner', retentionPolicy: 'resumable', notifyParentOnCompletion: true,
      launch: { launchOrigin: { kind: 'session', sessionId } },
    });
    await finishExecutionRun({ ...fixture, toolResult: { output: 'The result belongs to the successor.' }, sendAcp: async () => {} });
    const registry = await import('@/daemon/executionRunRegistry');
    await expect(registry.handoverRetainedExecutionRunResult({
      runId: fixture.runId, sessionId, recipientSessionId: 'successor', expectedRecipientSessionId: sessionId,
      ownerAccountId: 'owner', claimReturn: () => () => {}, checkPreviousReturn: async () => 'openable',
    })).resolves.toMatchObject({ ok: true });
    const restarted = await createBridge();
    expect(await restarted.takeWorkerUpdate(sessionId, new AbortController().signal)).toBeNull();
    expect(await readPendingExecutionRunWorkerUpdates()).toMatchObject([{ update: { workerId: fixture.runId } }]);
  });

  it('records an existing edition even when the Delegate reports no workspace files', async () => {
    const sessionId = 'returned-artifact-session';
    const artifact = { kind: 'artifact', artifactId: 'published-page', bodyVersion: 3 };
    const fixture = createFinishingRun(sessionId, {
      notifyParentOnCompletion: true, launch: { launchOrigin: { kind: 'session', sessionId } },
    });
    const answer = DelegateProfile.onBoundedComplete({ start: fixture.runs.get(fixture.runId)!, finishedAtMs: 2,
      rawText: JSON.stringify({ summary: 'Returned a page.', deliverables: [], evidence: [artifact] }) });
    const recordReturn = vi.fn(async (_input: unknown) => ({ ok: true }));
    await finishExecutionRun({ ...fixture, sendAcp: async () => {}, toolResult: { output: answer.toolResultOutput },
      structuredMeta: answer.structuredMeta,
      reportArtifacts: () => ({
        publish: async () => { throw new Error('Unexpected file publication'); },
        publishItem: async () => { throw new Error('Unexpected returned item'); },
        recordReturn,
      }),
    });
    expect(recordReturn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      artifactId: artifact.artifactId, bodyVersion: artifact.bodyVersion,
      returned: expect.objectContaining({ by: { kind: 'execution_run', id: fixture.runId, sessionId }, forSessionId: sessionId }),
    }));
    expect(await readPendingExecutionRunWorkerUpdates()).toMatchObject([{ update: { deliverables: [artifact] } }]);
  });

  it('delivers the copy limit refusal for a returned file to the attached Run lead', async () => {
    const sessionId = 'returned-file-session';
    const file = { kind: 'workspace_file', sessionId, path: 'return.md' };
    vi.stubEnv('HAPPIER_FILES_DOWNLOAD_MAX_FILE_BYTES', '64');
    reloadConfiguration();
    writeFileSync(join(directory, file.path), 'a'.repeat(65));
    const fixture = createFinishingRun(sessionId, {
      notifyParentOnCompletion: true, launch: { launchOrigin: { kind: 'session', sessionId } },
    });
    const answer = DelegateProfile.onBoundedComplete({ start: fixture.runs.get(fixture.runId)!, finishedAtMs: 2,
      rawText: JSON.stringify({ summary: 'Returned a file.', deliverables: [], evidence: [file] }) });
    await finishExecutionRun({ ...fixture, next: { ...fixture.next, summary: answer.summary },
      sendAcp: async () => {}, structuredMeta: answer.structuredMeta, toolResult: { output: answer.toolResultOutput },
      reportArtifacts: () => ({
        publish: async ({ path }) => {
          await readArtifactWorkspaceFile({ caller: { sessionId, machineId: 'machine', directory }, path });
          return { artifactId: 'artifact-from-home', revision: { bodyVersion: 1 } };
        },
        publishItem: async () => { throw new Error('Unexpected returned item'); },
        recordReturn: async () => { throw new Error('Unexpected existing Artifact'); },
      }),
    });
    const [delivery] = await readPendingExecutionRunWorkerUpdates();
    expect(delivery?.update.deliverables).toEqual([{ ...file, notKept: { code: 'download_too_large' } }]);
    expect(renderWorkerUpdatePromptBlockV1(delivery!.update)).toContain('"notKept":{"code":"download_too_large"}');
  });

  it('ends a pending file publication on lifecycle cancellation and still retains the Run outcome', async () => {
    const sessionId = 'returned-file-session';
    const file = { kind: 'workspace_file', sessionId, path: 'return.md' };
    const fixture = createFinishingRun(sessionId, {
      notifyParentOnCompletion: true, launch: { launchOrigin: { kind: 'session', sessionId } },
    });
    const answer = DelegateProfile.onBoundedComplete({ start: fixture.runs.get(fixture.runId)!, finishedAtMs: 2,
      rawText: JSON.stringify({ summary: 'Returned a file.', deliverables: [], evidence: [file] }) });
    const stop = new AbortController();
    const publishing = Promise.withResolvers<void>();
    const pending = finishExecutionRun({ ...fixture, next: { ...fixture.next, summary: answer.summary },
      sendAcp: async () => {}, structuredMeta: answer.structuredMeta, toolResult: { output: answer.toolResultOutput },
      reportPublicationSignal: stop.signal,
      reportArtifacts: () => ({
        publish: () => {
          publishing.resolve();
          return new Promise(() => {});
        },
        publishItem: async () => { throw new Error('Unexpected returned item'); },
        recordReturn: async () => { throw new Error('Unexpected existing Artifact'); },
      }),
    });
    expect(await Promise.race([publishing.promise.then(() => 'publishing'), pending.then(() => 'settled')])).toBe('publishing');
    stop.abort(Object.assign(new Error('Home closed'), { code: 'transport_closed' }));
    await expect(pending).resolves.toBe(true);
    expect(fixture.runs.get(fixture.runId)).toMatchObject({ status: 'succeeded', summary: 'Returned a file.' });
    expect(await readPendingExecutionRunWorkerUpdates()).toMatchObject([{ update: {
      deliverables: [{ ...file, notKept: { code: 'transport_closed' } }],
    } }]);
  });

  it('uses the first kept edition in the terminal envelope and WorkerUpdate when settlement is repeated', async () => {
    const sessionId = 'returned-file-session';
    const file = { kind: 'workspace_file', sessionId, path: 'return.md' };
    const kept = { kind: 'artifact', artifactId: 'kept-result', bodyVersion: 1, sourcePath: file.path };
    const editions = new Map<string, { artifactId: string; revision: { bodyVersion: number }; body: string }>();
    let workspaceBody = 'first edition';
    // Artifact storage is the only substituted boundary. A publication with a
    // fresh identity would create another entry using the changed file.
    const publishReportFile = async (_run: ExecutionRunState, _input: { path: string }, publication: { eventId: string }) => {
      const existing = editions.get(publication.eventId);
      if (existing) return existing;
      const edition = { artifactId: editions.size ? 'duplicate-result' : kept.artifactId,
        revision: { bodyVersion: 1 }, body: workspaceBody };
      editions.set(publication.eventId, edition);
      return edition;
    };
    const settle = async () => {
      const fixture = createFinishingRun(sessionId, { notifyParentOnCompletion: true, runReportPolicy: { preset: 'everything' },
        launch: { launchOrigin: { kind: 'session', sessionId } } });
      const completed = DelegateProfile.onBoundedComplete({ start: fixture.runs.get(fixture.runId)!, finishedAtMs: 2,
        rawText: JSON.stringify({ summary: 'Returned a file.', deliverables: [], evidence: [file] }) });
      const transcript: unknown[] = [];
      await finishExecutionRun({ ...fixture, next: { ...fixture.next, summary: completed.summary },
        reportArtifacts: () => ({
          publish: (input, publication) => publishReportFile(fixture.runs.get(fixture.runId)!, input, publication),
          publishItem: async () => { throw new Error('Unexpected returned item'); },
          recordReturn: async () => { throw new Error('Unexpected existing Artifact'); },
        }),
        toolResult: { output: completed.toolResultOutput }, structuredMeta: completed.structuredMeta,
        sendAcp: async (_provider, body, options) => {
          if (body.type === 'tool-result') transcript.push(options?.meta?.happier);
        } });
      expect(transcript).toMatchObject([{ payload: { workerReport: { deliverables: [kept] } } }]);
      const retained = await readRetainedExecutionRunRecord(fixture.runId);
      expect(retained?.state.structuredMeta).toMatchObject({ payload: { workerReport: { deliverables: [kept] } } });
      expect(await readPendingExecutionRunWorkerUpdates()).toMatchObject([{ update: { deliverables: [kept] } }]);
    };
    await settle();
    workspaceBody = 'changed edition';
    await settle();
    expect([...editions.values()]).toEqual([{ artifactId: kept.artifactId, revision: { bodyVersion: 1 }, body: 'first edition' }]);
  });


  it('lets Stop join the completion that is acquiring local transcript custody', async () => {
    const bridge = await createBridge();
    const fixture = createFinishingRun('stop-during-custody', { runClass: 'long_lived' });
    const args = {
      ...fixture,
      runs: Reflect.get(bridge, 'runs') as Map<string, ExecutionRunState>,
      controllers: Reflect.get(bridge, 'controllers') as Map<string, ExecutionRunController>,
      terminalMarkerWritePromises: Reflect.get(bridge, 'terminalMarkerWritePromises') as Map<string, Promise<void>>,
    };
    args.runs.set(args.runId, fixture.runs.get(args.runId)!);
    const { runtime } = createTestExecutionRunHostRuntime();
    const controller: ExecutionRunBackendController = {
      kind: 'backend', controllerOccurrenceId: 'running-occurrence', backend: runtime, backendSupportsResume: true,
      runtimeId: 'native', buffer: '', sidechainStreamBuffer: '', sidechainStreamKey: '', streamWriter: null,
      cancelled: false, turnCount: 1, turnEpoch: 1, turnInFlight: false, turnCancelReason: null, turnCancelEpoch: null,
      admittedLiveInterventions: [], admittedLiveInterventionsSignal: null, lastMarkerWriteAtMs: 0,
      terminalPromise: Promise.resolve(), resolveTerminal: () => {},
    };
    args.controllers.set(args.runId, controller);
    const appending = Promise.withResolvers<void>();
    const persisted = Promise.withResolvers<void>();
    const settle = (next: Parameters<typeof finishExecutionRun>[0]['next'], output: Parameters<typeof finishExecutionRun>[0]['toolResult']) =>
      finishExecutionRun({ ...args, next, toolResult: output, sendAcp: async () => {
        appending.resolve();
        await persisted.promise;
      } });
    const natural = settle(args.next, args.toolResult);
    try {
      await appending.promise;
      expect.soft(args.runs.get(args.runId)?.status).toBe('running');
      expect.soft(resolveExecutionRunLifecycle(args.runs.get(args.runId)!, controller).projection.state).toBe('recovering');
      await expect(bridge.send(args.runId, { message: 'A new turn' })).resolves.toMatchObject({
        ok: false, errorCode: 'execution_run_not_allowed',
      });
      const stopped = stopExecutionRun({ ...args, getNowMs: () => 3,
        voiceAgentManager: new VoiceAgentManager({ createRuntime: () => { throw new Error('Unexpected Voice runtime'); } }),
        finishRun: async (_runId, next, output) => { await settle(next, output); },
      });
      await new Promise<void>(resolve => setImmediate(resolve));
      persisted.resolve();
      await expect(natural).resolves.toBe(true);
      await expect(stopped).resolves.toEqual({ ok: true, status: 'succeeded', outcome: 'already_finished' });
    } finally {
      persisted.resolve();
      await natural;
      await runtime.dispose();
    }
  });

  it('settles a finished Run whose final row is refused once and recovers observed output without replaying that row', async () => {
    const sessionId = 'terminal-custody';
    const { session, outbox } = await createCompletionJournal(sessionId, null);
    const path = resolveSessionClientDurableMutationOutboxPath(sessionId);
    const args = createFinishingRun(sessionId);
    const append = session.enqueueAgentMessageCommitted;
    const appendProviderReply = (localId: string) => append('codex', { type: 'message', message: 'Observed native reply' }, {
      localId, provenance: { kind: 'non_dependent', source: 'sidechain' },
    });
    let statusAtAppend: ExecutionRunState['status'] | undefined;
    const publisher = createCommittedExecutionRunTranscriptPublisher({ readParentToolNormalizationSource: () => null,
      enqueueAgentMessageCommitted: (...message) => {
        statusAtAppend = args.runs.get(args.runId)?.status;
        return append(...message);
      } });
    try {
      await expect(appendProviderReply('known-good')).resolves.toMatchObject({ persisted: true });
      // Move the existing test-only file aside through the real filesystem boundary.
      await rename(path, `${path}.saved`);
      await mkdir(path);
      await expect(appendProviderReply('observed-during-failure')).rejects.toThrow();
      await expect(finishExecutionRun({ ...args, sendAcp: publisher })).resolves.toBe(true);
      const state = args.runs.get(args.runId);
      expect(state).toMatchObject({ status: 'succeeded', error: { code: 'execution_run_transcript_custody_unavailable' } });
      expect.soft(statusAtAppend).toBe('running');
      await rmdir(path);
      await expect(appendProviderReply('recovery-trigger')).resolves.toMatchObject({ persisted: true });
      const rows = await loadSessionClientDurableMutationOutbox(sessionId);
      const ids = rows.flatMap(row => row.kind === 'transcript_message_append' ? [row.payload.localId] : []);
      expect(ids).toEqual(['known-good', 'observed-during-failure', 'recovery-trigger']);
    } finally {
      await rmdir(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      });
      await outbox.close();
    }
  });

  it('reports what a delegated Run delivered, not only its summary, and marks what did not fit', async () => {
    const report = async (deliverables: unknown[]) => {
      const args = createFinishingRun('delegated-answer', { notifyParentOnCompletion: true, runReportPolicy: { preset: 'everything' } });
      const completed = DelegateProfile.onBoundedComplete({ start: args.runs.get(args.runId)!, finishedAtMs: 2,
        rawText: JSON.stringify({ summary: 'Wrote two release-note lines.', deliverables }) });
      const updates: WorkerUpdateV1[] = [];
      await finishExecutionRun({ ...args, next: { ...args.next, summary: completed.summary }, sendAcp: async () => {},
        toolResult: { output: completed.toolResultOutput }, structuredMeta: completed.structuredMeta,
        onWorkerUpdateRetained: retained => { updates.push(retained.update); } });
      return updates[0];
    };
    const update = await report([
      { id: 'tides', title: 'Tides', details: "Today's tides show on opening." },
      { id: 'harbour', title: 'Harbour saved' },
    ]);
    expect(update?.result).toBe("Wrote two release-note lines.\n\n**Tides**\n\nToday's tides show on opening.\n\n**Harbour saved**");
    expect(update).not.toHaveProperty('truncated');
    const long = await report([{ id: 'long', title: 'Long', details: 'x'.repeat(9_000) }]);
    expect(long?.result).toHaveLength(8_000);
    expect(long?.truncated).toBe(true);
  });

  it('keeps evidence and next steps when the delegate summary exceeds the parent report budget', async () => {
    const args = createFinishingRun('delegated-answer', { notifyParentOnCompletion: true, runReportPolicy: { preset: 'everything' } });
    const summary = 'Long answer. '.repeat(750);
    const deliverables = [{ kind: 'check_outcome', name: 'Verification', outcome: 'passed' }];
    const nextStep = 'Review the result';
    const deviations = 'Used a local fixture';
    const completed = DelegateProfile.onBoundedComplete({ start: args.runs.get(args.runId)!, finishedAtMs: 2,
      rawText: JSON.stringify({ summary, deliverables: [{ id: 'report', title: 'Result' }], evidence: deliverables, nextStep, deviations }) });
    const updates: WorkerUpdateV1[] = [];
    await finishExecutionRun({ ...args, next: { ...args.next, summary: completed.summary }, sendAcp: async () => {},
      toolResult: { output: completed.toolResultOutput }, structuredMeta: completed.structuredMeta,
      onWorkerUpdateRetained: retained => { updates.push(retained.update); } });
    expect(args.runs.get(args.runId)?.structuredMeta?.payload).toMatchObject({ summary });
    expect(updates[0]).toMatchObject({ deliverables, nextStep, deviations, truncated: true,
      result: summary.slice(0, 8_000 - JSON.stringify(deliverables).length) });
    expect(completed.structuredMeta?.payload).toMatchObject({
      workerReport: { summary: summary.slice(0, 8_000 - JSON.stringify(deliverables).length - nextStep.length - deviations.length) },
    });
  });

  it.each([
    { scenario: 'without an Agent notice', notice: undefined },
    { scenario: 'with an Agent notice', notice: { code: 'codex_output_limit' } },
  ])('rewrites a refused final transcript row $scenario', async ({ notice }) => {
    const sessionId = 'answer-kept';
    const { session, outbox } = await createCompletionJournal(sessionId, null);
    const path = resolveSessionClientDurableMutationOutboxPath(sessionId);
    const answer = { status: 'succeeded', summary: 'The links are fine.' };
    const fixture = createFinishingRun(sessionId, { notifyParentOnCompletion: true, runReportPolicy: { preset: 'everything' } });
    const args = { ...fixture, next: { ...fixture.next, summary: answer.summary, error: notice }, toolResult: { output: answer } };
    const publisher = createCommittedExecutionRunTranscriptPublisher({ readParentToolNormalizationSource: () => null,
      enqueueAgentMessageCommitted: session.enqueueAgentMessageCommitted });
    const parentReports: unknown[] = [];
    let host: ExecutionRunHostBridge | undefined;
    try {
      // A folder in the outbox file's place refuses every write to it.
      await mkdir(path, { recursive: true });
      await finishExecutionRun({ ...args, sendAcp: publisher,
        onWorkerUpdateRetained: report => { parentReports.push(report.update); } });
      const kept = { status: 'succeeded', summary: answer.summary, latestToolResult: answer,
        error: { code: 'execution_run_transcript_custody_unavailable' } };
      expect.soft(args.runs.get(args.runId)).toMatchObject(kept);
      expect.soft((await readRetainedExecutionRunRecord(args.runId))?.state).toMatchObject(kept);
      expect.soft(parentReports).toEqual([expect.objectContaining({ ownerState: 'succeeded', result: answer.summary })]);

      // The Session's next host writes the missing row, so the call in the conversation ends too.
      await rmdir(path);
      const results: unknown[] = [];
      host = new ExecutionRunHostBridge({ parentProvider: 'codex', cwd: directory, happyHomeDir: directory,
        sendAcp: async (provider, body, options) => {
          const admission = await publisher(provider, body, options);
          if (body.type === 'tool-result') results.push({ localId: options?.localId, body });
          return admission;
        } });
      host.setWorkerUpdatePublisher(sessionId, async () => {});
      await vi.waitFor(() => expect(results).toEqual([{ localId: args.runs.get(args.runId)!.terminalOccurrenceId,
        body: expect.objectContaining({ callId: args.runs.get(args.runId)!.callId, output: answer }) }]));
    } finally {
      await host?.dispose();
      await rmdir(path).catch(() => {}); // Already gone unless an expectation above failed.
      await outbox.close();
    }
  });

  it('holds the Follow terminal occurrence until its exact parent report is readable', async () => {
    vi.stubEnv('HAPPIER_EXPERIMENTAL_EXECUTION_RUNS', '1');
    const sessionId = 'parent_session';
    const fixture = createFinishingRun(sessionId, { intent: 'side_question', notifyParentOnCompletion: true,
      runReportPolicy: { preset: 'everything' } });
    await retainExecutionRunState(fixture.runs.get(fixture.runId)!);
    const bridge = await createBridge();
    const handlers = new Map<string, RpcHandler>();
    const registeredManagers: ExecutionRunHostBridge[] = [];
    const registration = registerExecutionRunHandlers({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
      onManagerCreated: manager => { registeredManagers.push(manager); },
      sessionId: null, cwd: directory, machineId: 'owner-machine', parentProvider: 'daemon.executionRuns', sendAcp: async () => {},
      getServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
        features: { execution: { runs: { enabled: true } } },
      }) }),
    });
    const readFollowFrontier = () => handlers.get(SESSION_RPC_METHODS.EXECUTION_RUN_FOLLOW_FRONTIER)!({
      sessionId, runId: fixture.runId,
    });
    const reachedPublication = Promise.withResolvers<void>();
    const releasePublication = Promise.withResolvers<void>();
    filesystemBoundary.beforeLink = async path => {
      if (typeof path !== 'string' || !basename(path).startsWith('worker-update-')) return;
      reachedPublication.resolve();
      await releasePublication.promise;
    };
    const completion = finishExecutionRun({ ...fixture, sendAcp: async () => {} });
    try {
      await Promise.race([reachedPublication.promise, completion.then(() => {
        throw new Error('Finalization did not attempt the parent report publication');
      })]);
      expect(await readNaturalWorkerUpdate(bridge, new AbortController().signal)).toBeNull();
      // This is the machine RPC called by Home to select the exact Follow Wake.
      expect(await readFollowFrontier()).toMatchObject({ status: 'running', terminalEventId: null });

      releasePublication.resolve();
      await expect(completion).resolves.toBe(true);
      const frontier = ExecutionRunFollowFrontierResponseSchema.parse(await readFollowFrontier());
      expect(frontier).toMatchObject({ status: 'succeeded', terminalEventId: expect.any(String) });
      const report = await readNaturalWorkerUpdate(bridge, new AbortController().signal);
      expect(report?.localId).toBe(deriveExecutionRunWorkerUpdateLocalId(frontier.terminalEventId!));
      report?.acknowledgeAccepted();
      expect(await readNaturalWorkerUpdate(bridge, new AbortController().signal)).toBeNull();
      expect((await readRetainedExecutionRunRecord(fixture.runId))?.terminalEventId).toBeUndefined();
      expect(await readFollowFrontier()).toMatchObject(frontier);
    } finally {
      releasePublication.resolve();
      try { await completion; } finally {
        registration.dispose();
        await Promise.all([bridge, ...registeredManagers].map(manager => manager.dispose()));
      }
    }
  });

  // The guest's Session host signs in as the guest, on a computer that belongs to somebody else.
  it.each([
    { person: 'computer owner', accountId: 'owner', notifyParentOnCompletion: true },
    { person: 'guest', accountId: 'guest', notifyParentOnCompletion: true },
    { person: 'guest without a parent report', accountId: 'guest', notifyParentOnCompletion: false },
    { person: 'computer owner whose answer was finished', accountId: 'owner', notifyParentOnCompletion: true,
      answer: { finishedAtMs: 9, summary: 'Finished answer.', latestToolResult: { status: 'succeeded', summary: 'Finished answer.' } } },
  ])('ends the call of a Run whose host was lost in the Session of the $person', async ({ accountId, notifyParentOnCompletion, answer }) => {
    const sessionId = 'lost-run-session';
    const home = createSessionTranscriptHomeStub();
    const { session, outbox } = await createCompletionJournal(sessionId, { connected: true, emit() {},
      emitWithAck: async (event, payload) => home.answer(event, payload) });
    const rows: { localId: string; body: { type: string; callId?: string; isError?: boolean; output?: unknown } }[] = [];
    const sendAcp = createCommittedExecutionRunTranscriptPublisher({ readParentToolNormalizationSource: () => null,
      enqueueAgentMessageCommitted: async (provider, body, options) => {
        const admission = await session.enqueueAgentMessageCommitted(provider, body, options);
        rows.push({ localId: options.localId, body });
        return admission;
      } });
    const results = () => rows.filter(row => row.body.type === 'tool-result');
    const requesterWorkAttributionV1 = { serverId: 'home', accountId, machineId: 'owner-machine', installationId: 'installation' };
    const lost = createFinishingRun(sessionId, { runId: 'lost-run', callId: 'lost-call', retentionPolicy: 'resumable',
      requesterWorkAttributionV1, notifyParentOnCompletion, ...answer }).runs;
    // Neither a Run of another Session nor a side question that was never shown has a call here.
    const elsewhere = createFinishingRun('another-session', { runId: 'other-run', callId: 'other-call', requesterWorkAttributionV1 }).runs;
    const hidden = createFinishingRun(sessionId, { runId: 'hidden-run', callId: 'hidden-call', intent: 'side_question', requesterWorkAttributionV1 }).runs;
    const openHost = () => new ExecutionRunHostBridge({ parentProvider: 'codex', cwd: directory, happyHomeDir: directory, sendAcp });
    const hosts: ExecutionRunHostBridge[] = [];
    try {
      await sendAcp('codex', buildExecutionRunTranscriptCall(lost.get('lost-run')!));
      for (const runs of [lost, elsewhere, hidden]) for (const runId of runs.keys()) {
        await writeExecutionRunActivityMarker({ runId, nowMs: 10, opts: { force: true }, runs, controllers: new Map(),
          enqueueMarkerWrite: async (_id, write) => { await write(); } });
      }
      await gcExecutionRunMarkers({ nowMs: 20, terminalTtlMs: 1_000, isPidAlive: () => false, isPidSafeHappyProcess: () => false });

      hosts.push(openHost());
      hosts[0]!.setWorkerUpdatePublisher(sessionId, async () => {});
      await vi.waitFor(() => expect(results()).toEqual([{ localId: expect.any(String), body: expect.objectContaining({
        callId: 'lost-call', ...(answer ? { output: answer.latestToolResult } : { isError: true,
          output: expect.objectContaining({ status: 'failed', runId: 'lost-run', errorCode: 'execution_run_host_lost' }) }) }) }]));
      expect(results()[0]?.body.isError).toBe(answer ? undefined : true);

      // The next host repeats the same row, which Home stores once.
      hosts.push(openHost());
      // While a lost Run is being continued, its old error stays until the Agent answers. Its call is open again.
      (Reflect.get(hosts[1]!, 'runs') as Map<string, ExecutionRunState>).set('continued-run', {
        ...createFinishingRun(sessionId).runs.get('finishing-run')!, runId: 'continued-run', callId: 'continued-call',
        terminalOccurrenceId: 'host-loss:continued-run', error: { code: 'execution_run_host_lost', message: 'Host lost' } });
      hosts[1]!.setWorkerUpdatePublisher(sessionId, async () => {});
      await vi.waitFor(() => expect(results()).toHaveLength(2));
      expect(results()[1]).toEqual(results()[0]);
    } finally {
      await Promise.all(hosts.map(host => host.dispose()));
      await outbox.close();
    }
  });

  it('settles the child after its exact WorkerUpdate is durable while Home acknowledgement is held', async () => {
    const sessionId = 'worker-update-custody';
    const home = createSessionTranscriptHomeStub();
    const acknowledgement = Promise.withResolvers<void>();
    const offered: string[] = [];
    const { session, outbox } = await createCompletionJournal(sessionId, { connected: true, emit() {},
      async emitWithAck(event, payload) {
        if (event === SESSION_TRANSCRIPT_OBSERVATION_EVENT_V1) {
          const localId = (payload as { localId: string }).localId;
          offered.push(localId);
          if (localId.startsWith('execution-run-worker-update:')) await acknowledgement.promise;
        }
        return home.answer(event, payload);
      } });
    const binding = createHostWorkerUpdatePublication({ getSession: () => session, agentId: 'codex' });
    let publish: Parameters<typeof session.subscribeExecutionRunWorkerUpdates>[0] | undefined;
    session.subscribeExecutionRunWorkerUpdates = listener => { publish = listener; return () => { publish = undefined; }; };
    binding.bind(session);
    let completion: Promise<boolean> | undefined;
    try {
      await expect(session.enqueueAgentMessageCommitted('codex', { type: 'message', message: 'Before completion' }, {
        localId: 'known-good', provenance: { kind: 'non_dependent', source: 'external' },
      })).resolves.toMatchObject({ delivered: true });
      let finished = false;
      completion = finishExecutionRun({ ...createFinishingRun(sessionId, { intent: 'side_question', notifyParentOnCompletion: true,
        runReportPolicy: { preset: 'everything' } }), sendAcp: async () => { throw new Error('Unexpected public tool result'); },
        onWorkerUpdateRetained: event => publish?.(event) }).then(result => { finished = true; return result; });
      await vi.waitFor(() => expect(offered[1]).toMatch(/^execution-run-worker-update:/u));
      const cardId = offered[1];
      expect(await loadSessionClientDurableMutationOutbox(sessionId)).toEqual([
        expect.objectContaining({ kind: 'transcript_message_append', payload: expect.objectContaining({ localId: cardId }) }),
      ]);
      await vi.waitFor(() => expect(finished).toBe(true));
      acknowledgement.resolve();
      await outbox.flush('flush');
      expect(offered).toEqual(['known-good', cardId]);
      expect(await loadSessionClientDurableMutationOutbox(sessionId)).toEqual([]);
    } finally {
      acknowledgement.resolve();
      try { await completion; } finally { binding.dispose(); await outbox.close(); }
    }
  });
});

describe('execution-run retained WorkerUpdate inbox custody', () => {
  it.each([true, false])('uses a nested Run’s selected recipient only after its starter ends (%s)', async starterAlive => {
    const sessionId = 'parent_session';
    const starter = createFinishingRun(sessionId, { runId: 'starter', callId: 'starter-call', sidechainId: 'starter-sidechain',
      admittedAccountId: 'owner', retentionPolicy: 'resumable', launch: { launchOrigin: { kind: 'session', sessionId } } });
    const report = createFinishingRun(sessionId, { runId: 'helper', callId: 'helper-call', sidechainId: 'helper-sidechain',
      admittedAccountId: 'owner', retentionPolicy: 'resumable', notifyParentOnCompletion: true, parentRunId: starter.runId });
    const enqueueToStarter = vi.fn(async ({ localId }: { localId?: string }) => {
      if (!localId) throw new Error('Expected retained input identity');
      return { status: 'accepted', localId } as const;
    });
    const session = createMutableApiSessionClientFixture({ sessionId, overrides: { enqueueSessionUserMessageWithDisposition: enqueueToStarter } });
    const bridge = new ExecutionRunHostBridge({
      parentProvider: 'codex', cwd: directory, happyHomeDir: directory, sendAcp: async () => {},
      sessionInteractionHost: { session, machineId: 'machine',
        permissionHandler: new ProviderEnforcedPermissionHandler(session, { logPrefix: '[Return fixture]' }) },
    });
    const runs = Reflect.get(bridge, 'runs') as Map<string, ExecutionRunState>;
    const controllers = Reflect.get(bridge, 'controllers') as Map<string, ExecutionRunController>;
    const { runtime } = createTestExecutionRunHostRuntime();
    const terminal = Promise.withResolvers<void>();
    const controller: ExecutionRunBackendController = {
      kind: 'backend', controllerOccurrenceId: 'active-starter', backend: runtime, backendSupportsResume: true,
      runtimeId: null, buffer: '', sidechainStreamBuffer: '', sidechainStreamKey: '', streamWriter: null,
      cancelled: false, turnCount: 1, turnEpoch: 1, turnInFlight: false, turnCancelReason: null, turnCancelEpoch: null,
      admittedLiveInterventions: [], admittedLiveInterventionsSignal: null, lastMarkerWriteAtMs: 0,
      terminalPromise: terminal.promise, resolveTerminal: terminal.resolve,
    };
    const state = starter.runs.get(starter.runId)!;
    runs.set(state.runId, starterAlive ? state : { ...state, status: 'succeeded', finishedAtMs: 2 });
    if (starterAlive) controllers.set(state.runId, controller);
    else await retainExecutionRunState(runs.get(state.runId)!);
    const signal = new AbortController().signal;
    try {
      await finishExecutionRun({ ...report, toolResult: { output: 'The helper result.' }, sendAcp: async () => {} });
      const { handoverRetainedExecutionRunResult } = await import('@/daemon/executionRunRegistry');
      await expect(handoverRetainedExecutionRunResult({ runId: report.runId, sessionId, recipientSessionId: 'successor',
        expectedRecipientSessionId: sessionId, ownerAccountId: 'owner', claimReturn: () => () => {},
        checkPreviousReturn: async () => 'openable',
      })).resolves.toMatchObject({ ok: true });
      expect(await bridge.takeWorkerUpdate(sessionId, signal)).toBeNull();
      if (starterAlive) {
        expect(enqueueToStarter).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          recipient: { kind: 'execution_run', runId: starter.runId }, text: expect.stringContaining('The helper result.'),
        }));
        expect(await readPendingExecutionRunWorkerUpdates()).toEqual([]);
      } else {
        expect(enqueueToStarter).not.toHaveBeenCalled();
        expect(await readPendingExecutionRunWorkerUpdates()).toMatchObject([{ update: { workerId: report.runId } }]);
      }
    } finally {
      terminal.resolve();
      await bridge.dispose();
    }
  });

  it.each([
    {
      source: 'team_credential', code: 'session_team_credential_binding_rejected',
      teamCredential: { v: 1, resourceId: 'selected-credential', reasonCode: 'model_not_allowed' },
    },
    {
      source: 'agent_session_error', code: 'project_setup_step_failed',
      failureCause: {
        code: 'project_setup_step_failed', phase: 'client_start', failureReason: 'unknown',
        finiteCommandFailure: { exitCode: 23, signal: null },
      },
    },
    {
      source: 'agent_session_error', code: 'agent_startup_rpc_rejected',
      failureCause: {
        phase: 'client_start', failureReason: 'unclassified_provider_error',
        actionCause: { phase: 'capabilities.preflight.models', errorClass: 'TypeError', errorCode: 'ECONNRESET',
          httpStatus: null },
      },
    },
  ] as const)('retains the $code diagnostics in the parent transcript report', async diagnostics => {
    const sessionId = 'parent_session';
    const failure: NonNullable<ExecutionRunState['error']> = {
      code: diagnostics.code, message: diagnostics.code,
      runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', occurredAt: 2, ...diagnostics },
    };
    const fixture = createFinishingRun(sessionId, { launch: { launchOrigin: { kind: 'session', sessionId } } });
    await finishExecutionRun({ ...fixture, next: { status: 'failed', finishedAtMs: 2, error: failure },
      toolResult: { output: { status: 'failed', error: failure } }, sendAcp: async () => {} });

    const bridge = await createBridge();
    try {
      const report = await bridge.takeWorkerUpdate(sessionId, new AbortController().signal);
      expect(report?.update.runtimeIssueV1).toMatchObject(diagnostics);
      report?.acknowledgeAccepted();
    } finally {
      await bridge.dispose();
    }
  });

  it('preserves the required Codex MCP server cause in the parent transcript report', async () => {
    const sessionId = 'parent_session';
    const actionCause = {
      phase: 'codex.required_mcp_server_startup', errorClass: 'JsonRpcApplicationError',
      errorCode: '-32603', nativeErrorReason: 'reports', httpStatus: null,
    } as const;
    const diagnostic = 'error creating thread: Fatal error: Failed to initialize session: required MCP servers failed to initialize: reports: handshaking with MCP server failed';
    const failure: NonNullable<ExecutionRunState['error']> = {
      code: 'agent_startup_rpc_rejected', message: diagnostic,
      runtimeIssueV1: {
        v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
        code: 'agent_startup_rpc_rejected', agentId: 'codex', occurredAt: 2,
        failureCause: {
          code: 'agent_startup_rpc_rejected', retryable: false, phase: 'thread_open',
          failureReason: 'unclassified_provider_error', providerErrorCode: -32603,
          providerErrorMessage: diagnostic, actionCause,
        },
      },
    };
    const fixture = createFinishingRun(sessionId, {
      intent: 'agent', retentionPolicy: 'resumable', notifyParentOnCompletion: true,
    });
    await finishExecutionRun({ ...fixture, next: { status: 'failed', finishedAtMs: 2, error: failure },
      toolResult: { output: { status: 'failed', error: failure } }, sendAcp: async () => {} });

    const bridge = await createBridge();
    try {
      const report = await bridge.takeWorkerUpdate(sessionId, new AbortController().signal);
      expect(report?.update.runtimeIssueV1?.failureCause).toMatchObject({
        actionCause, providerErrorMessage: expect.stringContaining('handshaking with MCP server failed'),
      });
      expect(report?.update.result).toBeUndefined();
      report?.acknowledgeAccepted();
    } finally {
      await bridge.dispose();
    }
  });
  it('tells the parent transcript why a Team credential refused the Run', async () => {
    const sessionId = 'parent_session';
    const failure: NonNullable<ExecutionRunState['error']> = {
      code: 'session_team_credential_binding_rejected', message: 'session_team_credential_binding_rejected',
      details: { reason: 'model_not_allowed' },
    };
    const fixture = createFinishingRun(sessionId, { launch: { launchOrigin: { kind: 'session', sessionId } } });
    await finishExecutionRun({ ...fixture, next: { status: 'failed', finishedAtMs: 2, error: failure },
      toolResult: { output: { status: 'failed', error: failure } }, sendAcp: async () => {} });
    const bridge = await createBridge();
    try {
      const report = await bridge.takeWorkerUpdate(sessionId, new AbortController().signal);
      expect(report?.update.runtimeIssueV1).toMatchObject({ code: failure.code, failureCause: { providerErrorCode: 'model_not_allowed' } });
      report?.acknowledgeAccepted();
    } finally {
      await bridge.dispose();
    }
  });

  it.each(['succeeded', 'failed', 'cancelled', 'timeout'] as const)('wakes the launching Session with the %s Run outcome and its resume handle', async status => {
    const sessionId = 'parent_session';
    const resumeHandle = ExecutionRunResumeHandleSchema.parse({
      kind: 'provider_session.v1', backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      providerSessionId: 'provider-checkpoint',
    });
    const failure = status === 'failed' || status === 'timeout' ? {
      code: 'usage_limit', message: 'Vendor diagnostic with private path',
      runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit', code: 'usage_limit', occurredAt: 2 },
    } as const : undefined;
    const fixture = createFinishingRun(sessionId, {
      retentionPolicy: 'resumable', resumeHandle, runClass: 'long_lived',
      launch: { launchOrigin: { kind: 'session', sessionId } }, runReportPolicy: { preset: 'quiet' },
    });
    await finishExecutionRun({ ...fixture, next: { status, finishedAtMs: 2, error: failure },
      toolResult: { output: failure ? { status, error: failure } : { summary: 'Last authored summary' } }, sendAcp: async () => {} });
    const bridge = await createBridge();
    const signal = new AbortController().signal;
    expect(await bridge.takeWorkerUpdate('unrelated_session', signal)).toBeNull();
    const notice = await bridge.takeWorkerUpdate(sessionId, signal);
    expect(notice?.update).toMatchObject({
      workerId: fixture.runId, ownerState: status, result: failure ? 'Usage limit reached' : 'Last authored summary',
      executionRunOutcome: { resumeHandle, ...(failure ? { error: { code: 'usage_limit', message: 'Usage limit reached' } } : {}) },
    });
    expect(JSON.stringify(notice)).not.toContain('Vendor diagnostic with private path');
    notice!.acknowledgeAccepted();
    expect(await bridge.takeWorkerUpdate(sessionId, signal)).toBeNull();
  });

  it.each([false, true])('honors parent reporting %s without losing the child conversation result', async (notifyParentOnCompletion) => {
    const sessionId = 'parent_session';
    const fixture = createFinishingRun(sessionId, {
      intent: 'agent', runClass: 'long_lived', ioMode: 'streaming', retentionPolicy: 'resumable',
      notifyParentOnCompletion, launch: { launchOrigin: { kind: 'session', sessionId } },
    });
    const output = { summary: 'Child conversation result' };
    await finishExecutionRun({ ...fixture, toolResult: { output }, sendAcp: async () => {} });
    expect((await readRetainedExecutionRunRecord(fixture.runId))?.state.latestToolResult).toEqual(output);
    const bridge = await createBridge();
    const update = await bridge.takeWorkerUpdate(sessionId, new AbortController().signal);
    if (notifyParentOnCompletion) expect(update?.update.result).toBe(output.summary);
    else expect(update).toBeNull();
  });

  it('leaves the Session alone when a side question asked beside it is answered', async () => {
    const sessionId = 'parent_session';
    await finishExecutionRun({ ...createFinishingRun(sessionId, { intent: 'side_question', retentionPolicy: 'resumable',
      notifyParentOnCompletion: true, launch: { launchOrigin: { kind: 'session', sessionId } } }), sendAcp: async () => {} });
    expect(await (await createBridge()).takeWorkerUpdate(sessionId, new AbortController().signal)).toBeNull();
  });

  it('wakes its Session after a restart under the person whose turn started the Run', async () => {
    const attribution = ActionRequestAttributionV1Schema.parse({ requestRef: 'turn', requester: { serverId: 'home', accountId: 'contributor' },
      persona: { serverId: 'home', sessionId: 'parent_session' }, origin: null });
    const workPermissionAuthority = { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'safe-yolo' } as const;
    await retainTerminalRun(undefined, undefined, 'failed', undefined, undefined, undefined,
      { actionRequestAttributionV1: attribution, workPermissionAuthority });
    const restarted = await createBridge();
    expect(await restarted.takeWorkerUpdate('parent_session', new AbortController().signal))
      .toMatchObject({ kind: 'worker_update', actionRequestAttributionV1: attribution, causalPermissionAuthority: workPermissionAuthority });
  });

  it.each([
    { policy: { preset: 'everything' }, status: 'succeeded', outcome: 'answer', retainedBeforeChange: false },
    { policy: { preset: 'quiet' }, status: 'succeeded', outcome: 'answer', retainedBeforeChange: false },
    { policy: { preset: 'custom', events: { finished: { delivery: 'off' } } }, status: 'succeeded', outcome: 'answer', retainedBeforeChange: false },
    { policy: { preset: 'quiet' }, status: 'succeeded', outcome: 'answer', retainedBeforeChange: true },
    { policy: { preset: 'quiet' }, status: 'cancelled', outcome: 'cancelled', retainedBeforeChange: false },
  ] satisfies { policy: FollowPolicyV1; status: 'succeeded' | 'cancelled'; outcome: 'answer' | 'cancelled'; retainedBeforeChange: boolean }[])(
    'keeps a $status completion addressed to its parent Run with $policy.preset observer policy, retained earlier=$retainedBeforeChange',
    async ({ policy, status, outcome, retainedBeforeChange }) => {
    const attribution = ActionRequestAttributionV1Schema.parse({ requestRef: 'child-start',
      requester: { serverId: 'home', accountId: 'contributor' },
      persona: { serverId: 'home', sessionId: 'parent_session' }, origin: null });
    const starter = createFinishingRun('parent_session', { runId: 'parent-run', status: 'succeeded', finishedAtMs: 2,
      admittedAccountId: attribution.requester!.accountId, retentionPolicy: 'resumable', resumeHandle: ExecutionRunResumeHandleSchema.parse({
        kind: 'provider_session.v1', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, providerSessionId: 'starter-provider',
      }) });
    await retainExecutionRunState(starter.runs.get(starter.runId)!);
    const requestLocalId = 'original-person-request';
    await expect(retainTerminalRun('Result for the parent Run', undefined, status,
      policy, 'bounded', 'parent-run', {
        actionRequestAttributionV1: attribution,
        launchOrigin: { kind: 'session', sessionId: 'parent_session', startedBy: { requestLocalId } },
      })).resolves.toMatchObject({ status });
    const retained = await readRetainedExecutionRunRecord('retained-run');
    expect(retained?.state).toMatchObject({ parentRunId: 'parent-run' });
    await expect(isExecutionRunResultWaitingForSession('parent_session')).resolves.toBe(false);
    const [current] = await readPendingExecutionRunWorkerUpdates();
    expect([current]).toMatchObject([
      { sessionId: 'parent_session', parentRunId: 'parent-run', wakeParent: true, update: { workerId: 'retained-run' } },
    ]);
    const terminalEventId = retained?.terminalEventId;
    if (!current || !terminalEventId) throw new Error('Expected retained completion custody');
    const report = retainedBeforeChange ? { ...current, wakeParent: false } : current;
    if (retainedBeforeChange) {
      await acknowledgeExecutionRunWorkerUpdate(current);
      await retainExecutionRunWorkerUpdate(report);
    }
    type Admit = NonNullable<ConstructorParameters<typeof ExecutionRunHostBridge>[0]['sessionInteractionHost']>['session']['enqueueSessionUserMessageWithDisposition'];
    const admitted = new Set<string>();
    // The Home commits Pending but the first response is lost. Reopening the CLI must keep the original input identity.
    const enqueueSessionUserMessageWithDisposition = vi.fn<NonNullable<Admit>>(async ({ localId }) => {
      if (!localId) throw new Error('Expected stable completion identity');
      if (admitted.has(localId)) return { status: 'alreadyAccepted', localId };
      admitted.add(localId);
      return { status: 'outcomeUnknown', localId, code: 'settlement_unavailable' };
    });
    const session = createMutableApiSessionClientFixture({ sessionId: 'parent_session',
      overrides: { enqueueSessionUserMessageWithDisposition } });
    const open = () => new ExecutionRunHostBridge({
      parentProvider: 'acme.parent', cwd: directory, happyHomeDir: directory, sendAcp: async () => {},
      sessionInteractionHost: { session, machineId: 'machine',
        permissionHandler: new ProviderEnforcedPermissionHandler(session, { logPrefix: '[Return fixture]' }) },
    });
    const signal = new AbortController().signal;
    const first = open();
    try {
      expect(await first.takeWorkerUpdate('parent_session', signal)).toBeNull();
      expect(await readPendingExecutionRunWorkerUpdates()).toEqual([report]);
    } finally { await first.dispose(); }
    const reopened = open();
    try {
      expect((await readRetainedExecutionRunRecord('retained-run'))?.state.launch?.launchOrigin)
        .toMatchObject({ kind: 'session', sessionId: 'parent_session', startedBy: { requestLocalId } });
      expect(await reopened.prepareWorkerUpdates('parent_session', { signal })).toEqual([]);
      expect(await readPendingExecutionRunWorkerUpdates()).toEqual([]);
      expect(admitted).toEqual(new Set([report.localId]));
      const returnedAnswer = {
        startedWork: { kind: 'execution_run', sessionId: 'parent_session', runId: 'retained-run', localId: report.localId },
        requestSessionId: 'parent_session', requestLocalId, outcome, delivery: 'wake',
      };
      expect(enqueueSessionUserMessageWithDisposition.mock.calls).toEqual([
        [expect.objectContaining({ localId: report.localId, recipient: { kind: 'execution_run', runId: 'parent-run' },
          requestedAction: { v: 2, kind: 'recover_execution_run' },
          inputAdmission: { provenance: { v: 1, kind: 'host', producer: 'sessionAction' },
            request: expect.objectContaining({ actionRequestAttributionV1: attribution, returnedAnswer }) },
          text: expect.stringContaining('Result for the parent Run') })],
        [expect.objectContaining({ localId: report.localId, recipient: { kind: 'execution_run', runId: 'parent-run' },
          inputAdmission: expect.objectContaining({ request: expect.objectContaining({ returnedAnswer }) }) })],
      ]);
      await expect(isExecutionRunTerminalDeliveredToParent({
        runId: 'retained-run', sessionId: 'parent_session', terminalEventId,
      })).resolves.toBe(false);
    } finally { await reopened.dispose(); }
  });

  it.each([
    { starterAccountId: 'session-owner', canReturn: true },
    { starterAccountId: 'another-person', canReturn: false },
  ])('returns a guest Run result on a borrowed machine only to the same requester ($starterAccountId)', async ({ starterAccountId, canReturn }) => {
    const sessionId = 'parent_session';
    const attribution = ActionRequestAttributionV1Schema.parse({ requestRef: 'guest-helper-start',
      requester: { serverId: 'guest-home', accountId: 'session-owner' },
      persona: { serverId: 'guest-home', sessionId }, origin: null });
    const starter = createFinishingRun(sessionId, { runId: 'guest-starter', status: 'succeeded', finishedAtMs: 2,
      admittedAccountId: starterAccountId, retentionPolicy: 'resumable', resumeHandle: ExecutionRunResumeHandleSchema.parse({
        kind: 'provider_session.v1', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, providerSessionId: 'guest-starter-provider',
      }) });
    await retainExecutionRunState(starter.runs.get(starter.runId)!);
    const answer = 'Result in the guest Run';
    await retainTerminalRun(answer, undefined, 'succeeded', { preset: 'quiet' }, 'bounded', 'guest-starter', {
      actionRequestAttributionV1: attribution,
      launchOrigin: { kind: 'session', sessionId },
    });
    // The guest owns the encrypted Session. This process has the foreign Machine's
    // bearer and the guest Session key. Only the network transport is a stand-in.
    const transportSocket = createApiSessionSocketStub({ connected: false });
    const session = new ApiSessionClient('foreign-machine-bearer', createMockSession({ id: sessionId }), {
      transport: {
        serverId: 'guest-home', serverUrl: 'https://guest-home.test',
        sessionDetailProof: { 'x-happier-session-detail-proof': 'guest-session-proof' },
        createSessionSocketTransport: () => ({
          socket: Object.defineProperties(io({ autoConnect: false }), Object.getOwnPropertyDescriptors(transportSocket)),
          transport: createSocketTransportAdapter(transportSocket),
        }),
      },
      metadataAuthority: { kind: 'shared_editor' },
      durableMutationDeliveryInitiallyActive: false,
    });
    const returnAdmission = vi.spyOn(session, 'enqueueSessionUserMessageWithDisposition');
    const host = new ExecutionRunHostBridge({
      parentProvider: 'acme.parent', cwd: directory, happyHomeDir: directory, sendAcp: async () => {},
      sessionInteractionHost: { session, machineId: 'foreign-machine',
        permissionHandler: new ProviderEnforcedPermissionHandler(session, { logPrefix: '[Guest Run fixture]' }) },
    });
    try {
      const report = await host.takeWorkerUpdate(sessionId, new AbortController().signal);
      if (canReturn) {
        expect(report).toBeNull();
        expect(returnAdmission).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          recipient: { kind: 'execution_run', runId: 'guest-starter' },
          inputAdmission: expect.objectContaining({
            request: expect.objectContaining({ actionRequestAttributionV1: attribution }),
          }),
          text: expect.stringContaining(answer),
        }));
      } else {
        expect(returnAdmission).not.toHaveBeenCalled();
      }
      await expect(host.getForRequest('retained-run', sessionId, undefined, { scopedWorkProof: undefined })).resolves.toMatchObject({
        status: 'succeeded', latestToolResult: answer,
      });
    } finally {
      await host.dispose();
      await session.close();
    }
  });

  it.each([true, false])('keeps an exact return waiting while its succeeded starter retires the previous controller (exit verified: %s)', async (exitVerified) => {
    const starter = createFinishingRun('parent_session', { runId: 'retiring-starter',
      resumeHandle: ExecutionRunResumeHandleSchema.parse({
        kind: 'provider_session.v1', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, providerSessionId: 'starter-provider',
      }), retentionPolicy: 'resumable' });
    const enqueueSessionUserMessageWithDisposition = vi.fn(async ({ localId }: { localId?: string }) => {
      if (!localId) throw new Error('Expected stable completion identity');
      return { status: 'accepted', localId } as const;
    });
    const session = createMutableApiSessionClientFixture({ sessionId: 'parent_session',
      overrides: { enqueueSessionUserMessageWithDisposition } });
    const bridge = new ExecutionRunHostBridge({
      parentProvider: 'acme.parent', cwd: directory, happyHomeDir: directory, sendAcp: async () => {},
      sessionInteractionHost: { session, machineId: 'machine',
        permissionHandler: new ProviderEnforcedPermissionHandler(session, { logPrefix: '[Return fixture]' }) },
    });
    const runs = Reflect.get(bridge, 'runs') as Map<string, ExecutionRunState>;
    const controllers = Reflect.get(bridge, 'controllers') as Map<string, ExecutionRunController>;
    const { runtime } = createTestExecutionRunHostRuntime();
    const terminal = Promise.withResolvers<void>();
    const controller: ExecutionRunBackendController = {
      kind: 'backend', controllerOccurrenceId: 'retiring-occurrence', backend: {
        ...runtime, stopOwnedProcesses: async () => {
          if (!exitVerified) throw new Error('Could not verify process exit');
        },
      }, backendSupportsResume: true,
      runtimeId: 'native', buffer: '', sidechainStreamBuffer: '', sidechainStreamKey: '', streamWriter: null,
      cancelled: false, turnCount: 1, turnEpoch: 1, turnInFlight: false, turnCancelReason: null, turnCancelEpoch: null,
      admittedLiveInterventions: [], admittedLiveInterventionsSignal: null, lastMarkerWriteAtMs: 0,
      terminalPromise: terminal.promise, resolveTerminal: terminal.resolve,
    };
    runs.set(starter.runId, starter.runs.get(starter.runId)!);
    controllers.set(starter.runId, controller);
    const markerStarted = Promise.withResolvers<void>();
    const releaseMarker = Promise.withResolvers<void>();
    const finished = finishExecutionRun({ ...starter, runs, controllers, sendAcp: async () => {},
      enqueueMarkerWrite: async (_runId, write) => {
        markerStarted.resolve();
        await releaseMarker.promise;
        await write();
      },
    });
    const signal = new AbortController().signal;
    try {
      await markerStarted.promise;
      expect(runs.get(starter.runId)?.status).toBe('succeeded');
      await retainTerminalRun('Child completed during controller retirement', undefined, 'succeeded', undefined, 'bounded', starter.runId);
      const report = expect.objectContaining({ parentRunId: starter.runId, localId: expect.any(String) });
      await bridge.prepareWorkerUpdates('parent_session', { signal });
      expect(await readPendingExecutionRunWorkerUpdates()).toEqual([report]);
      expect(enqueueSessionUserMessageWithDisposition).not.toHaveBeenCalled();

      releaseMarker.resolve();
      await finished;
      await settleExecutionRunController({ runId: starter.runId, controller, controllers });
      if (!exitVerified) {
        expect(controllers.get(starter.runId)).toBe(controller);
        expect(await readPendingExecutionRunWorkerUpdates()).toEqual([report]);
        expect(enqueueSessionUserMessageWithDisposition).not.toHaveBeenCalled();
        return;
      }
      await vi.waitFor(() => expect(enqueueSessionUserMessageWithDisposition).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        recipient: { kind: 'execution_run', runId: starter.runId }, requestedAction: { v: 2, kind: 'recover_execution_run' },
      })));
      await vi.waitFor(async () => expect(await readPendingExecutionRunWorkerUpdates()).toEqual([]));
    } finally {
      releaseMarker.resolve();
      await finished;
      await bridge.dispose();
    }
  });

  it('settles a return once and keeps the result inspectable when the exact starter was stopped before the report', async () => {
    const starter = createFinishingRun('parent_session', { runId: 'stopped-starter', retentionPolicy: 'resumable' });
    const state = starter.runs.get(starter.runId)!;
    const enqueueSessionUserMessageWithDisposition = vi.fn();
    const session = createMutableApiSessionClientFixture({ sessionId: 'parent_session',
      overrides: { enqueueSessionUserMessageWithDisposition } });
    const open = () => new ExecutionRunHostBridge({
      parentProvider: 'acme.parent', cwd: directory, happyHomeDir: directory, sendAcp: async () => {},
      sessionInteractionHost: { session, machineId: 'machine',
        permissionHandler: new ProviderEnforcedPermissionHandler(session, { logPrefix: '[Return fixture]' }) },
    });
    const bridge = open();
    try {
      (bridge as unknown as { runs: Map<string, ExecutionRunState> }).runs.set(starter.runId, state);
      expect(await bridge.stop(starter.runId, state)).toMatchObject({ ok: true, status: 'cancelled' });
      await retainTerminalRun('Result after Stop', undefined, 'succeeded', { preset: 'everything' }, 'bounded', starter.runId);
      expect(await readPendingExecutionRunWorkerUpdates()).toEqual([expect.objectContaining({ parentRunId: starter.runId })]);
      expect(await bridge.prepareWorkerUpdates('parent_session', { signal: new AbortController().signal })).toEqual([]);
      expect(await readPendingExecutionRunWorkerUpdates()).toEqual([]);
    } finally { await bridge.dispose(); }
    for (let restart = 0; restart < 2; restart += 1) {
      const restarted = open();
      try {
        expect(await restarted.prepareWorkerUpdates('parent_session', { signal: new AbortController().signal })).toEqual([]);
        expect(await readPendingExecutionRunWorkerUpdates()).toEqual([]);
        expect((await readRetainedExecutionRunRecord('retained-run'))?.state.latestToolResult).toBe('Result after Stop');
      } finally { await restarted.dispose(); }
    }
    expect(enqueueSessionUserMessageWithDisposition).not.toHaveBeenCalled();
  });

  it('retains the complete large result and its public byte-size metadata', async () => {
    const result = 'é'.repeat(1_250_001);
    await retainTerminalRun(result);
    expect((await readRetainedExecutionRunRecord('retained-run'))?.state.latestToolResult).toBe(result);
    const markerDirectory = join(directory, 'tmp', 'daemon-execution-runs');
    const markerName = readdirSync(markerDirectory).find(name => name.startsWith('run-') && name.endsWith('.json'));
    if (!markerName) throw new Error('Expected terminal run marker');
    const marker: unknown = JSON.parse(readFileSync(join(markerDirectory, markerName), 'utf8'));
    expect(marker).toMatchObject({ resultSizeBytes: Buffer.byteLength(result, 'utf8') });
  });

  it('surfaces a visibility-marker failure while retaining the completed parent input', async () => {
    const diskFull = Object.assign(new Error('Fixture marker storage is full'), { code: 'ENOSPC' });
    let failed = false;
    filesystemBoundary.onWriteFile = path => {
      if (!failed && typeof path === 'string' && /^run-.*\.json\.tmp-/u.test(basename(path))) {
        failed = true;
        throw diskFull;
      }
    };
    await expect(retainTerminalRun('Result retained before marker failure')).rejects.toBe(diskFull);
    expect((await readRetainedExecutionRunRecord('retained-run'))?.state).toMatchObject({
      status: 'succeeded', latestToolResult: 'Result retained before marker failure',
    });
    const bridge = await createBridge();
    try {
      const pending = await bridge.prepareWorkerUpdates('parent_session', { signal: new AbortController().signal });
      expect(pending.map(item => item.update.result)).toEqual(['Result retained before marker failure']);
    } finally {
      await bridge.dispose();
    }
  });

  it('reads each sealed completion once across repeated intake and discovers a later completion', async () => {
    await retainTerminalRun('First result', undefined, 'succeeded', { preset: 'quiet' });
    const openedUpdates: string[] = [];
    filesystemBoundary.onOpen = (path) => {
      if (typeof path === 'string' && basename(path).startsWith('worker-update-') && path.endsWith('.sealed')) openedUpdates.push(path);
    };
    const bridge = await createBridge();
    const signal = new AbortController().signal;
    const first = await bridge.prepareWorkerUpdates('parent_session', { signal });
    expect(first.map(item => item.update.result)).toEqual(['First result']);
    const firstPath = openedUpdates[0];
    let publicationAttempts = 0;
    let publishedId: string | undefined;
    const unbind = bridge.setWorkerUpdatePublisher('parent_session', async item => {
      if (++publicationAttempts === 1) throw new Error('Transient transcript transport failure');
      publishedId = item.localId;
    });
    for (let i = 0; i < 5; i += 1) {
      await bridge.prepareWorkerUpdates('parent_session', { signal });
      expect(await bridge.takeWorkerUpdate('parent_session', signal)).toBeNull();
      const waiting = new AbortController();
      const changed = bridge.waitForWorkerUpdateChange('parent_session', waiting.signal);
      // Join recovery through the public intake boundary before aborting its quiet wait.
      await bridge.prepareWorkerUpdates('parent_session', { signal });
      waiting.abort();
      expect(await changed).toBe(false);
    }
    expect(publishedId).toBe(first[0]?.localId);
    expect(openedUpdates.filter(path => path === firstPath)).toHaveLength(1);
    await retainTerminalRun('Later external result');
    const both = await bridge.prepareWorkerUpdates('parent_session', { signal });
    expect(both.map(item => item.update.result).sort()).toEqual(['First result', 'Later external result']);
    expect(openedUpdates.filter(path => path === firstPath)).toHaveLength(1);
    expect(new Set(openedUpdates).size).toBe(2);
    expect(openedUpdates).toHaveLength(2);
    both.find(item => item.update.result === 'First result')!.acknowledgeAccepted();
    expect((await bridge.prepareWorkerUpdates('parent_session', { signal })).map(item => item.update.result))
      .toEqual(['Later external result']);
    const later = both.find(item => item.update.result === 'Later external result')!;
    const registry = await import('@/daemon/executionRunRegistry');
    expect(await registry.acknowledgeExecutionRunWorkerUpdate({ sessionId: 'parent_session', localId: later.localId,
      update: later.update })).toBe(true);
    expect(await bridge.prepareWorkerUpdates('parent_session', { signal })).toEqual([]);
    unbind();
  });

  it('retains a separate exact terminal occurrence after parent report suppression and ACK', async () => {
    const { readRetainedExecutionRunRecord } = await import('@/daemon/executionRunRegistry');
    await retainTerminalRun('Unselected for parent', undefined, 'succeeded', { preset: 'custom', events: {} });
    const unselected = await readRetainedExecutionRunRecord('retained-run');
    expect(unselected?.state.terminalOccurrenceId).toEqual(expect.any(String));
    expect(unselected).not.toHaveProperty('terminalEventId');
    await retainTerminalRun('Selected for parent', undefined, 'failed', { preset: 'everything' });
    const selected = await readRetainedExecutionRunRecord('retained-run');
    expect(selected?.state.terminalOccurrenceId).toEqual(expect.any(String));
    expect(selected?.state.terminalOccurrenceId).not.toBe(unselected?.state.terminalOccurrenceId);
    const bridge = await createBridge();
    const update = await bridge.takeWorkerUpdate('parent_session', new AbortController().signal);
    expect(update).not.toBeNull();
    update!.acknowledgeAccepted();
    await bridge.prepareWorkerUpdates('parent_session', { signal: new AbortController().signal });
    const accepted = await readRetainedExecutionRunRecord('retained-run');
    expect(accepted?.state.terminalOccurrenceId).toBe(selected?.state.terminalOccurrenceId);
    expect(accepted).not.toHaveProperty('terminalEventId');
  });
  it('retains each run creation policy across restart and uses it for report selection and wake', async () => {
    await retainTerminalRun({ summary: 'Quiet failure' }, undefined, 'failed', { preset: 'quiet' });
    let bridge = await createBridge();
    const signal = new AbortController().signal;
    expect(await bridge.takeWorkerUpdate('parent_session', signal)).toBeNull();
    const [quiet] = await bridge.prepareWorkerUpdates('parent_session', { signal });
    expect(quiet?.update.result).toBe('Quiet failure');
    quiet!.acknowledgeAccepted();
    await bridge.prepareWorkerUpdates('parent_session', { signal });
    await retainTerminalRun('Interrupting success', undefined, 'succeeded', { preset: 'everything' });
    bridge = await createBridge();
    const awake = await bridge.takeWorkerUpdate('parent_session', signal);
    expect(awake?.update.result).toBe('Interrupting success');
    awake!.acknowledgeAccepted();
    await bridge.prepareWorkerUpdates('parent_session', { signal });
    await retainTerminalRun('Unselected success', undefined, 'succeeded', { preset: 'custom', events: {} });
    bridge = await createBridge();
    expect(await bridge.takeWorkerUpdate('parent_session', signal)).toBeNull();
    expect(await bridge.prepareWorkerUpdates('parent_session', { signal })).toEqual([]);
    const { readRetainedExecutionRunRecord } = await import('@/daemon/executionRunRegistry');
    expect(await readRetainedExecutionRunRecord('retained-run')).not.toHaveProperty('terminalEventId');
  });
  it('wakes once for a settled bounded worker and reports long-lived success on a natural turn', async () => {
    await retainTerminalRun('Bounded report');
    const bridge = await createBridge();
    const signal = new AbortController().signal;
    const bounded = await bridge.takeWorkerUpdate('parent_session', signal);
    expect(bounded?.update.result).toBe('Bounded report');
    expect(await bridge.takeWorkerUpdate('parent_session', signal)).toBeNull();
    const waitingOnTakenReport = new AbortController();
    const repeated = bridge.waitForWorkerUpdateChange('parent_session', waitingOnTakenReport.signal);
    // Join recovery before settling the waiter to expose an immediately repeated wake.
    const retained = await bridge.prepareWorkerUpdates('parent_session', { signal });
    waitingOnTakenReport.abort();
    expect(await repeated).toBe(false);
    expect(retained.map(item => item.localId)).toEqual([bounded?.localId]);
    expect(await bounded?.recheckAdmission(signal)).toBe(true);

    await retainTerminalRun('Successful report', undefined, 'succeeded', { preset: 'important' }, 'long_lived');
    expect(await bridge.takeWorkerUpdate('parent_session', signal)).toBeNull();
    const quiet = await bridge.prepareWorkerUpdates('parent_session', { signal });
    expect(quiet.map(item => item.update.result)).toEqual(['Bounded report', 'Successful report']);
    await retainTerminalRun({ summary: 'Failed report' }, undefined, 'failed');
    expect(await bridge.waitForWorkerUpdateChange('parent_session', signal)).toBe(true);
    const wake = await bridge.takeWorkerUpdate('parent_session', signal);
    expect(wake?.update).toMatchObject({ ownerState: 'failed', result: 'Failed report' });
    expect(await bridge.takeWorkerUpdate('parent_session', signal)).toBeNull();
    bounded!.acknowledgeAccepted();
    wake!.acknowledgeAccepted();
    const remaining = await bridge.prepareWorkerUpdates('parent_session', { signal });
    expect(remaining.map(item => item.update.result)).toEqual(['Successful report']);
    const waiting = new AbortController();
    const changed = bridge.waitForWorkerUpdateChange('parent_session', waiting.signal);
    waiting.abort();
    expect(await changed).toBe(false);
  });

  it('does not interpret a foreign-workspace final result as scoped deliverables', async () => {
    const finalResult = { summary: 'Foreign file', deliverables: [{ kind: 'workspace_file', sessionId: 'foreign', path: 'result.md' }] };
    await retainTerminalRun(finalResult);
    const bridge = await createBridge();
    const update = (await readNaturalWorkerUpdate(bridge, new AbortController().signal))?.update;
    expect(update).not.toHaveProperty('deliverables');
    expect(update?.result).toBe(finalResult.summary);
  });
  it('projects a follow-up summary while keeping the full result inspectable through its Run', async () => {
    const result = { status: 'succeeded', summary: 'The cursor skips the first page.', runId: 'retained-run' };
    const run = await retainTerminalRun(result);
    const bridge = await createBridge();
    const update = (await readNaturalWorkerUpdate(bridge, new AbortController().signal))?.update;
    expect(update).toMatchObject({ result: 'The cursor skips the first page.', canInspect: true,
      transcriptPointer: { kind: 'execution_run', sessionId: 'parent_session', runId: 'retained-run' } });
    expect(run.latestToolResult).toEqual(result);
  });
  it('carries scoped deliverables from the final profile result through completion and restart', async () => {
    const deliverables = [{ kind: 'workspace_file', sessionId: 'parent_session', path: 'docs/result.md' }, { kind: 'artifact', artifactId: 'document-1' }];
    await retainTerminalRun({ summary: 'Ready for review', deliverables });
    const bridge = await createBridge();
    expect((await readNaturalWorkerUpdate(bridge, new AbortController().signal))?.update).toMatchObject({ result: 'Ready for review', deliverables });
    const restarted = await createBridge();
    expect((await readNaturalWorkerUpdate(restarted, new AbortController().signal))?.update).toMatchObject({ result: 'Ready for review', deliverables });
  });
  it('pulls the scoped retained result without consuming it and keeps pending custody private through GC', async () => {
    const run = await retainTerminalRun();
    const bridge = await createBridge();
    const signal = new AbortController().signal;
    const input = await readNaturalWorkerUpdate(bridge, signal);
    expect(input).toMatchObject({ update: {
      workerKind: 'execution_run', workerId: run.runId, ownerState: 'succeeded',
      result: 'The requested change is implemented.', engine: { agentId: 'acme.actual', modelId: 'actual-model' },
    } });
    expect((await readNaturalWorkerUpdate(bridge, signal))?.localId).toBe(input?.localId);
    if (!input) throw new Error('Expected the retained worker input');
    const prepared = await bridge.prepareWorkerUpdates('parent_session', { signal });
    expect(prepared).toHaveLength(1);
    expect(prepared[0]?.localId).toBe(input.localId);
    expect((await readNaturalWorkerUpdate(bridge, signal))?.localId).toBe(input.localId);
    expect(await bridge.takeWorkerUpdate('different_session', signal)).toBeNull();
    const markerEntry = `run-${createHash('sha256').update(JSON.stringify([run.runId])).digest('hex')}.json`;
    expect(readFileSync(join(directory, 'tmp', 'daemon-execution-runs', markerEntry), 'utf8')).not.toContain('The requested change');
    const markerDir = join(directory, 'tmp', 'daemon-execution-runs');
    const custodyEntry = readdirSync(markerDir).find((name) => name.startsWith('worker-update-') && name.endsWith('.sealed'));
    if (!custodyEntry) throw new Error('Expected protected terminal custody');
    expect(readFileSync(join(markerDir, custodyEntry), 'utf8')).not.toContain('The requested change');
    if (process.platform !== 'win32') {
      expect(statSync(join(markerDir, custodyEntry)).mode & 0o777).toBe(0o600);
    }
    const { listExecutionRunMarkers, gcExecutionRunMarkers } = await import('@/daemon/executionRunRegistry');
    expect((await listExecutionRunMarkers())[0]).not.toHaveProperty('pendingWorkerUpdateCiphertext');
    expect(await gcExecutionRunMarkers({
      nowMs: 1_800_000_000_000, terminalTtlMs: 0,
      isPidAlive: () => false, isPidSafeHappyProcess: () => false,
    })).toEqual({ removedRunIds: [] });
  });

  it('redelivers retained terminal state across restart until acceptance ACK reaches disk', async () => {
    const run = await retainTerminalRun();
    const registry = await import('@/daemon/executionRunRegistry');
    const [pending] = await registry.readPendingExecutionRunWorkerUpdates();
    if (!pending) throw new Error('Expected retained terminal observation');
    const markerDir = join(directory, 'tmp', 'daemon-execution-runs');
    const entry = readdirSync(markerDir).find((name) => name.startsWith('worker-update-') && name.endsWith('.sealed'));
    if (!entry) throw new Error('Expected terminal custody');
    const storage = await readOrCreateDeviceLocalSecretStorage({ path: configuration.deviceLocalSecretKeyFile });
    writeFileSync(join(markerDir, entry), storage.sealJson({ purpose: 'execution_run_worker_update', value: {
      ...pending, future: true, update: { ...pending.update, future: true,
        engine: { ...pending.update.engine, future: true }, transcriptPointer: { ...pending.update.transcriptPointer, future: true } },
    } }));
    // A retry compares known immutable custody, never echoes additive stored fields.
    await registry.retainExecutionRunWorkerUpdate(pending);
    const bridge = await createBridge();
    const signal = new AbortController().signal;
    const original = await readNaturalWorkerUpdate(bridge, signal);
    const restarted = await createBridge();
    const replay = await readNaturalWorkerUpdate(restarted, signal);
    expect(replay?.localId).toBe(original?.localId);
    expect(replay?.update.workerId).toBe(run.runId);
    expect(JSON.stringify(replay?.update)).not.toContain('future');
    replay?.acknowledgeAccepted();
    expect(await readNaturalWorkerUpdate(restarted, signal)).toBeNull();
    const afterAck = await createBridge();
    expect(await readNaturalWorkerUpdate(afterAck, signal)).toBeNull();
  });

  it('retains each same-run completion across restart and ACKs only the accepted observation', async () => {
    await retainTerminalRun('First accepted run result');
    await retainTerminalRun('Second accepted run result');
    const bridge = await createBridge();
    const signal = new AbortController().signal;
    const prepared = await bridge.prepareWorkerUpdates('parent_session', { signal });
    expect(prepared.map((input) => input.update.result).sort()).toEqual([
      'First accepted run result', 'Second accepted run result',
    ]);
    expect(new Set(prepared.map((input) => input.localId)).size).toBe(2);

    const accepted = prepared.find((input) => input.update.result === 'First accepted run result');
    if (!accepted) throw new Error('Expected the first pending completion');
    accepted.acknowledgeAccepted();
    expect((await readNaturalWorkerUpdate(bridge, signal))?.update.result).toBe('Second accepted run result');

    const restarted = await createBridge();
    expect((await readNaturalWorkerUpdate(restarted, signal))?.update.result).toBe('Second accepted run result');
  });

  it('keeps pending completion custody when the daemon removes its public run marker', async () => {
    const run = await retainTerminalRun();
    const { removeExecutionRunMarker, listExecutionRunMarkers } = await import('@/daemon/executionRunRegistry');
    await removeExecutionRunMarker(run.runId);
    expect(await listExecutionRunMarkers()).toEqual([]);
    const bridge = await createBridge();
    const signal = new AbortController().signal;
    const pending = await readNaturalWorkerUpdate(bridge, signal);
    expect(pending?.update.result).toBe('The requested change is implemented.');
    pending?.acknowledgeAccepted();
    expect(await readNaturalWorkerUpdate(bridge, signal)).toBeNull();
    const restarted = await createBridge();
    expect(await readNaturalWorkerUpdate(restarted, signal)).toBeNull();
  });

  it('does not replay an accepted observation when another completion publishes during its ACK', async () => {
    let pauseRead = false;
    let oldCustodyPath = '';
    let readReached!: () => void;
    let releaseRead!: () => void;
    const reached = new Promise<void>((resolve) => { readReached = resolve; });
    const released = new Promise<void>((resolve) => { releaseRead = resolve; });
    // Pause a real filesystem read after its bytes are obtained, as another process's ACK deletes custody.
    filesystemBoundary.onOpen = (path, handle) => {
      if (pauseRead && path === oldCustodyPath) {
        pauseRead = false;
        const originalRead = handle.readFile.bind(handle);
        vi.spyOn(handle, 'readFile').mockImplementation(async (...readArgs) => {
          const contents = await originalRead(...readArgs);
          readReached();
          await released;
          return contents;
        });
      }
    };
    try {
      const run = await retainTerminalRun('Previously completed result');
      const bridge = await createBridge();
      const signal = new AbortController().signal;
      const accepted = await readNaturalWorkerUpdate(bridge, signal);
      if (!accepted) throw new Error('Expected retained input');
      const markerDir = join(directory, 'tmp', 'daemon-execution-runs');
      const entry = readdirSync(markerDir).find((name) => name.startsWith('worker-update-') && name.endsWith('.sealed'));
      if (!entry) throw new Error('Expected old completion custody');
      oldCustodyPath = join(markerDir, entry);

      // Seed the real bridge's owner state; provider runtime construction is outside this recovery test.
      const runs = Reflect.get(bridge, 'runs') as Map<string, ExecutionRunState>;
      runs.set(run.runId, { ...run, status: 'running' });
      const finish = Reflect.get(bridge, 'finishRun') as (
        runId: string, next: { status: 'succeeded'; finishedAtMs: number }, result: { output: string },
      ) => Promise<void>;
      pauseRead = true;
      const finishing = finish.call(bridge, run.runId, { status: 'succeeded', finishedAtMs: 3 }, { output: 'Newly completed result' });
      const snapshotPaused = await Promise.race([reached.then(() => true), finishing.then(() => false)]);
      pauseRead = false;
      accepted.acknowledgeAccepted();
      const afterAck = await bridge.prepareWorkerUpdates('parent_session', { signal });
      expect(afterAck.map((input) => input.update.result)).toEqual(snapshotPaused ? [] : ['Newly completed result']);
      releaseRead();
      await finishing;
      const pending = await bridge.prepareWorkerUpdates('parent_session', { signal });
      expect(pending.map((input) => input.update.result)).toEqual(['Newly completed result']);
    } finally {
      releaseRead();
      filesystemBoundary.onOpen = null;
    }
  });

  it('keeps an over-bound result inspectable through its transcript pointer', async () => {
    const run = await retainTerminalRun('result '.repeat(1_500));
    const bridge = await createBridge();
    const input = await readNaturalWorkerUpdate(bridge, new AbortController().signal);
    expect(input?.update).toMatchObject({ truncated: true, transcriptPointer: { kind: 'execution_run', sessionId: 'parent_session', runId: run.runId } });
    expect(input?.update.result?.length).toBe(8_000);
  });

  it('keeps corrupt sealed custody retained rather than disclosing or collecting it', async () => {
    await retainTerminalRun('Private retained output', 'invalid-sealed-payload');
    const bridge = await createBridge();
    const signal = new AbortController().signal;
    expect(await bridge.takeWorkerUpdate('parent_session', signal)).toBeNull();
    const { gcExecutionRunMarkers } = await import('@/daemon/executionRunRegistry');
    expect(await gcExecutionRunMarkers({
      nowMs: 1_800_000_000_000, terminalTtlMs: 0,
      isPidAlive: () => false, isPidSafeHappyProcess: () => false,
    })).toEqual({ removedRunIds: [] });
    await retainTerminalRun('Private retained output');
    const repaired = await createBridge();
    expect((await readNaturalWorkerUpdate(repaired, signal))?.update.result).toBe('Private retained output');
  });
});
