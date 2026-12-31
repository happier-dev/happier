import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { SESSION_UPDATE_POST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { readArtifactReturnedV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { SessionUpdatePostInputV1Schema, SessionUpdatePostOutputV1Schema, type SessionUpdatePostInputV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { ARTIFACT_UPLOAD_PATH_V1 } from '@happier-dev/transfers';

import { appendExecutionRunControllerHostBarrier } from '@/agent/executionRuns/controllers/failureSignal';
import { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import { awaitHomeUntilExecutionRunEnds } from '@/agent/runtime/bridges/executionRun/executionRunTranscriptPublisher';
import type { ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import type { ExecutionRunBackendController, ExecutionRunController } from '@/agent/executionRuns/controllers/types';
import { settleExecutionRunController } from '@/agent/runtime/bridges/executionRun/settleExecutionRunController';
import { createTestExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/testkit/runtime';
import { DelegateProfile } from '@/agent/executionRuns/profiles/delegate/DelegateProfile';
import { requestExplicitRunnerStop } from '@/agent/runtime/session/loop/runnerRuntimeDisposal';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createPlainAccountArtifactHttpBoundary, readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createExecutionRunReportArtifacts } from '@/api/session/client/executionRuns/createExecutionRunReportArtifacts';
import { reloadConfiguration } from '@/configuration';
import { readPendingExecutionRunWorkerUpdates } from '@/daemon/executionRunRegistry';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { createWorkflowStepReportPublication, createWorkflowStepReportSettlement } from '@/daemon/workflows/workflowStepReports';
import { dispatchActionFromRpc } from '@/rpc/handlers/_actionDispatchAdapter';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

const sessionId = 'c123456789012345678901234';
const leadId = 'c987654321098765432109876';
const runId = 'returned-run';
const accountId = 'worker-requester';
const installAccountId = 'installed-account';
const machineId = 'report-machine';
const projectKey = 'worker-project';
const homeId = 'srv_return_home';
const homeUrl = 'https://return-home.test';
const filePaths = ['first.txt', 'second.txt', 'third.txt'];
const report = {
  summary: 'The files are ready.',
  deliverables: filePaths.map(path => ({ kind: 'workspace_file' as const, sessionId, path, title: path })),
};

function checksFor(path: string) {
  return [
    { name: `Opened ${path}`, outcome: 'passed' as const },
    { name: `Compared ${path} with the inputs`, outcome: 'failed' as const },
  ];
}

const reportWithChecks = {
  ...report,
  deliverables: report.deliverables.map(file => ({ ...file, checks: checksFor(file.path) })),
};

describe('Stop while keeping a worker report', () => {
  let directory: string;
  let home: ReturnType<typeof createPlainAccountArtifactHttpBoundary>;
  let originalPost: NonNullable<ReturnType<ReturnType<typeof createPlainAccountArtifactHttpBoundary>['writes']['getMockImplementation']>>;
  let committed: { report: SessionUpdatePostInputV1; eventId?: string }[];

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'report-file-stop-'));
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    reloadConfiguration();
    home = createPlainAccountArtifactHttpBoundary(accountId);
    originalPost = home.writes.getMockImplementation()!;
    const readHome = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation((url, config) => {
      if (new URL(url).pathname === `/v2/sessions/${sessionId}`) {
        expect(new URL(url).origin).toBe(homeUrl);
        const row = createSessionRecordFixture({
          id: sessionId, encryptionMode: 'plain', metadata: JSON.stringify({ machineId, path: directory }),
        });
        return Promise.resolve({ status: 200, data: { session: { ...row, manager: { sessionId: leadId }, projectKey } } });
      }
      return readHome(url, config);
    });
    committed = [];
    await updateMachineRegistration(() => ({ machineId, accountId }));
    await Promise.all(filePaths.map(path => writeFile(join(directory, path), `accepted bytes of ${path}`)));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    reloadConfiguration();
    await rm(directory, { recursive: true, force: true });
  });

  function setupHome(accepted: number) {
    const seen = new Set<string>();
    const arrived = Promise.withResolvers<void>();
    const wireClosed = Promise.withResolvers<void>();
    const pendingReceipts: Promise<void>[] = [];
    home.writes.mockImplementation(async (url, input, config) => {
      const { pathname, origin } = new URL(url);
      if (pathname !== '/v1/artifacts' && pathname !== ARTIFACT_UPLOAD_PATH_V1) return originalPost(url, input, config);
      expect(origin).toBe(homeUrl);
      const mutation = readCarrierMutation(input);
      const header = decodePlainArtifactStoredContent(String(mutation.header));
      const title = String(Reflect.get(Object(header), 'title'));
      const index = filePaths.indexOf(title);
      expect(index).toBeGreaterThanOrEqual(0);
      seen.add(title);
      const receipt = index < accepted ? await originalPost(url, input, config) : undefined;
      if (seen.size === filePaths.length && home.rows.size === accepted) arrived.resolve();
      // Earlier writes have returned their receipt. The rest are held before
      // acceptance, or after the last commit with its receipt still on the wire.
      if (index >= accepted || (accepted === filePaths.length && index === accepted - 1)) {
        const pending = Promise.withResolvers<void>();
        pendingReceipts.push(pending.promise);
        await wireClosed.promise;
        pending.resolve();
        if (!receipt) throw new Error('Connection closed before Home accepted the request');
      }
      return receipt!;
    });
    return { arrived: arrived.promise, close: async () => {
      wireClosed.resolve();
      await Promise.all(pendingReceipts);
    } };
  }

  function sessionActionParams() {
    return {
      token: home.credentials.token, credentials: home.credentials, sessionId, mode: 'plain' as const, ctx: null,
      admittedAccountEncryptionMode: 'plain' as const, serverId: 'return-home', serverIdentityId: homeId,
      serverHttpBaseUrl: homeUrl, getCurrentSessionMetadata: () => ({ machineId, path: directory }),
      getCurrentSessionProjectKey: () => projectKey,
      // Session transcript transport is a separate boundary from Artifact HTTP.
      postSessionUpdate: async (content: SessionUpdatePostInputV1, eventId?: string) => {
        committed.push({ report: content, eventId });
        return { persisted: true, localId: eventId ?? 'worker-report' };
      },
    };
  }

  function startSessionReport(signal: AbortSignal) {
    return createCliActionDeps(sessionActionParams()).sessionUpdatePost!({ ...report,
      context: { surface: 'agent', actionRequestId: 'same-report', defaultSessionId: sessionId, signal,
        actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } },
    });
  }

  function startRunReport(
    hostWork?: Promise<void>,
    answerReport: SessionUpdatePostInputV1 = report,
    homeReply?: Promise<void>,
  ) {
    const terminalRows: unknown[] = [];
    const stopping = Promise.withResolvers<void>();
    const bridge = new ExecutionRunHostBridge({
      parentProvider: 'codex', cwd: directory, happyHomeDir: directory,
      reportArtifacts: createExecutionRunReportArtifacts({ sessionActionParams: sessionActionParams(),
        runtimeAccountId: installAccountId, readOwnerAccountCredentials: async () => home.credentials }),
      sendAcp: async (_provider, body, options) => {
        if (body.type === 'tool-result') terminalRows.push(options?.meta?.happier);
      },
    });
    // Begin at the provider's completed-answer handoff. The real bridge owns
    // publication, cancellation, terminal custody and recovery from disk.
    const run: ExecutionRunState = {
      runId, callId: 'completed-answer', sidechainId: 'sidechain', sessionId, depth: 0, intent: 'delegate',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
      instructions: 'Return files', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
      runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 1,
      notifyParentOnCompletion: true, runReportPolicy: { preset: 'everything' },
      launch: { cwd: directory, launchOrigin: { kind: 'session', sessionId: leadId },
        actionRequestAttributionV1: { requestRef: 'requester-input', requester: { serverId: 'return-home', accountId },
          persona: { serverId: 'return-home', sessionId }, origin: null } },
    };
    const runs = Reflect.get(bridge, 'runs') as Map<string, ExecutionRunState>;
    runs.set(runId, run);
    const rawText = JSON.stringify({ summary: answerReport.summary, deliverables: [], evidence: answerReport.deliverables });
    const answer = DelegateProfile.onBoundedComplete({ start: run, finishedAtMs: 2, rawText });
    const finish = Reflect.get(bridge, 'finishRun') as import('@/agent/runtime/bridges/executionRun/executionRunFinishRun').FinishExecutionRun;
    const { runtime } = createTestExecutionRunHostRuntime();
    const finishedAnswer = {
      state: { summary: answer.summary, structuredMeta: answer.structuredMeta, finishedAtMs: 2, latestToolResult: answer.toolResultOutput },
      settled: Promise.withResolvers<void>(),
    };
    const controller: ExecutionRunBackendController = {
      kind: 'backend', controllerOccurrenceId: 'running-occurrence', backend: runtime, backendSupportsResume: true,
      runtimeId: 'native', buffer: '', sidechainStreamBuffer: '', sidechainStreamKey: '', streamWriter: null,
      cancelled: false, turnCount: 1, turnEpoch: 1, turnInFlight: false, turnCancelReason: null, turnCancelEpoch: null,
      admittedLiveInterventions: [], admittedLiveInterventionsSignal: null, lastMarkerWriteAtMs: 0,
      terminalPromise: Promise.resolve(), resolveTerminal: () => {},
      ...(hostWork ? {
        boundedInput: {
          prepareNextTurn: async input => input,
          keepFinishedAnswer: () => {},
          attachment: {
            release: async () => {},
            awaitInputAdmission: async () => 'accepted' as const,
            endHomeAdmissionWait: () => stopping.resolve(),
          },
        },
        lastInputTurn: { turnId: 'earlier-turn', inputIds: ['earlier-input'], state: 'completed' },
      } : { finishedAnswer }),
    };
    const controllers = Reflect.get(bridge, 'controllers') as Map<string, ExecutionRunController>;
    controllers.set(runId, controller);
    if (hostWork) controller.pendingHostBarrier = appendExecutionRunControllerHostBarrier(controller, hostWork);
    const settled = (async () => {
      if (homeReply) await awaitHomeUntilExecutionRunEnds(controller, homeReply);
      await finish.call(bridge, runId, { status: 'succeeded', finishedAtMs: 2, summary: answer.summary },
        { output: answer.toolResultOutput }, answer.structuredMeta);
    })().finally(async () => {
      finishedAnswer.settled.resolve();
      await settleExecutionRunController({ runId, controller, controllers });
    });
    return { bridge, terminalRows, settled, stopping: stopping.promise, runs, controllers };
  }

  async function expectStored(
    accepted: number,
    kind: 'session' | 'execution_run',
    workerChecks?: typeof checksFor,
  ) {
    expect(home.rows.size).toBe(accepted);
    const store = createAccountArtifactStore({ credentials: home.credentials, serverIdentityId: homeId,
      getAccountEncryptionMode: async () => 'plain' });
    const titles = [];
    for (const id of home.rows.keys()) {
      const item = await runWithServerHttpBaseUrl(homeUrl, () => store.read(id, { includeSharedAudience: false, prepareRecipients: false }));
      expect(item).toMatchObject({ revision: { bodyVersion: 1 }, header: { projectKey } });
      const header = item?.header;
      if (!header) throw new Error('Accepted address could not be opened');
      const title = String(header.title);
      expect(item.body).toBe(`accepted bytes of ${title}`);
      expect(readArtifactReturnedV1(header)).toMatchObject({
        by: { kind, id: kind === 'session' ? sessionId : runId }, forSessionId: leadId,
      });
      if (workerChecks) {
        expect(item.revision.headerVersion).toBe(1);
        expect(item.provenance?.checks?.items).toEqual(workerChecks(title));
      }
      titles.push(title);
    }
    expect(titles.sort()).toEqual(filePaths.slice(0, accepted).sort());
  }

  it('uses the edition returned by a Session post in a Workflow report with one stored Artifact', async () => {
    const executor = createActionExecutor(createCliActionDeps(sessionActionParams()));
    const sourcePath = 'reports/first.txt';
    await mkdir(join(directory, 'reports'));
    await writeFile(join(directory, sourcePath), 'accepted bytes of first.txt');
    const missing = report.deliverables[1]!;
    await rm(join(directory, missing.path));
    const receipt = await executor.execute(SESSION_UPDATE_POST_ACTION_ID_V1, {
      summary: report.summary, deliverables: [{ ...report.deliverables[0]!, path: sourcePath }, missing],
    }, {
      surface: 'agent', authority: 'account_automation', actionRequestId: 'same-report', defaultSessionId: sessionId,
      actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
    });
    const [artifactId] = home.rows.keys();
    const edition = { kind: 'artifact', artifactId, bodyVersion: 1, title: 'first.txt', sourcePath };
    if (!receipt.ok) throw new Error('The worker update was refused');
    const { deliverables, filesNotKept } = SessionUpdatePostOutputV1Schema.parse(receipt.result);
    expect(deliverables).toEqual([edition]);
    expect(filesNotKept).toEqual([{ path: missing.path, code: 'ENOENT' }]);
    expect(committed).toMatchObject([{ report: { deliverables: [edition, { ...missing, notKept: { code: 'ENOENT' } }] } }]);
    const repost = SessionUpdatePostInputV1Schema.parse({ summary: report.summary, deliverables });
    await rm(join(directory, sourcePath));

    const settle = createWorkflowStepReportSettlement(createWorkflowStepReportPublication({
      credentials: home.credentials, accountId, machineId, serverId: 'return-home',
      serverIdentityId: homeId, serverHttpBaseUrl: homeUrl,
    }));
    expect(await runWithServerHttpBaseUrl(homeUrl, () => settle({
      step: { kind: 'step', id: 'report', document: { text: 'Report', references: [], attachments: [] },
        input: [], result: { kind: 'text' } },
      result: JSON.stringify(repost), directory, runId, recordId: 'report-step', sessionId,
    }))).toContain(`first.txt, version 1 (Artifact ${artifactId})`);
    await expectStored(1, 'session');

    const legacyReceipt = await dispatchActionFromRpc({
      executor, actionId: SESSION_UPDATE_POST_ACTION_ID_V1, input: { summary: report.summary, deliverables },
      callerAuthority: 'present_user', defaultSessionId: sessionId,
      localActionContext: { actionRequestId: 'legacy-report' },
    });
    if (!legacyReceipt.ok) throw new Error('The RPC update was refused');
    expect(legacyReceipt.result).toEqual({ sessionId, localId: expect.any(String), persisted: true });
    await expectStored(1, 'session');
  });

  it('says of a file which a stopped Workflow step was still keeping that it may be kept', async () => {
    const network = setupHome(1);
    const stop = new AbortController();
    const settle = createWorkflowStepReportSettlement(createWorkflowStepReportPublication({
      credentials: home.credentials, accountId, machineId, serverId: 'return-home',
      serverIdentityId: homeId, serverHttpBaseUrl: homeUrl,
    }));
    const keep = () => runWithServerHttpBaseUrl(homeUrl, () => settle({
      step: { kind: 'step', id: 'report', document: { text: 'Report', references: [], attachments: [] },
        input: [], result: { kind: 'text' } },
      result: JSON.stringify(report), directory, runId, recordId: 'report-step', sessionId, signal: stop.signal,
    }));
    const kept = keep();
    try {
      await network.arrived;
      stop.abort('workflow_cancel_requested');
      const text = String(await kept);
      expect(text.split('\n').at(-1)).toBe('Stopped before second.txt and third.txt were confirmed. Those that were kept are under Came back.');
      expect(text).not.toContain('Not kept');
      // Nothing was sent for a step that starts keeping after Stop.
      const late = String(await keep());
      expect(late.split('\n').at(-1)).toMatch(/^Not kept\. They are still on that computer: .*second\.txt, third\.txt$/u);
      expect(late).not.toContain('confirmed');
    } finally {
      await network.close();
      await kept;
    }
  });

  it.each([0, 1, 3])('stops the Session with %i files accepted and no report admission', async accepted => {
    const network = setupHome(accepted);
    const turn = new AbortController();
    const completion = startSessionReport(turn.signal).then(result => ({ result }), error => ({ error }));
    let state: 'running' | 'stopped' = 'running';
    const stop = () => requestExplicitRunnerStop({
      retireUndispatchedInput: () => {},
      abortActiveTurn: async () => turn.abort(),
      disposeRuntime: async () => {},
      requestTermination: event => { if (event.kind === 'killSession') state = 'stopped'; },
    });
    try {
      expect(await Promise.race([network.arrived.then(() => 'held'), completion])).toBe('held');
      await stop();
      expect(state).toBe('stopped');
      await expect(completion).resolves.toEqual({ error: turn.signal.reason });
      await network.close();
      await stop();
      await expect(startSessionReport(turn.signal)).rejects.toMatchObject({ name: 'AbortError' });
      expect(committed).toEqual([]);
      await expectStored(accepted, 'session');
    } finally {
      await network.close();
      await completion;
    }
  });

  it.each([0, 1, 3])('stops the attached Run with %i files accepted and no report admission', async accepted => {
    const network = setupHome(accepted);
    const { bridge, settled, terminalRows } = startRunReport(undefined, reportWithChecks);
    const restarted = new ExecutionRunHostBridge({ parentProvider: 'codex', cwd: directory, happyHomeDir: directory,
      sendAcp: async (_provider, body, options) => { if (body.type === 'tool-result') terminalRows.push(options?.meta?.happier); } });
    try {
      expect(await Promise.race([network.arrived.then(() => 'held'), settled.then(() => 'finished')])).toBe('held');
      await expect(bridge.stop(runId)).resolves.toMatchObject({ ok: true, status: 'cancelled' });
      await settled;
      await network.close();
      await expect(bridge.stop(runId)).resolves.toMatchObject({ ok: true, status: 'cancelled', outcome: 'already_finished' });
      await expect(restarted.stop(runId)).resolves.toMatchObject({ ok: true, status: 'cancelled', outcome: 'already_finished' });
      const updates = await readPendingExecutionRunWorkerUpdates();
      expect(updates).toMatchObject([{ update: { ownerState: 'cancelled' } }]);
      expect(updates[0]?.update.deliverables).toBeUndefined();
      expect(terminalRows).toHaveLength(1);
      await expectStored(accepted, 'execution_run', checksFor);
    } finally {
      await network.close();
      await settled;
      await bridge.dispose();
      await restarted.dispose();
    }
  });

  it('keeps the existing edition openable when Home refuses to record a return', async () => {
    const store = createAccountArtifactStore({ credentials: home.credentials, serverIdentityId: homeId,
      getAccountEncryptionMode: async () => 'plain' });
    const { artifactId } = await runWithServerHttpBaseUrl(homeUrl, () =>
      store.create({ header: { title: 'The result' }, body: 'Already saved', savedBy: { kind: 'person', accountId } }));
    const edition = { kind: 'artifact' as const, artifactId, bodyVersion: 1, title: 'The result' };
    home.writes.mockImplementation((url, input, config) =>
      new URL(url).pathname === `/v1/artifacts/${artifactId}`
        ? Promise.resolve({ status: 403, data: { error: 'artifact_access_forbidden' } })
        : originalPost(url, input, config));

    const receipt = await createCliActionDeps(sessionActionParams()).sessionUpdatePost!({ ...report, deliverables: [edition],
      context: { surface: 'agent', actionRequestId: 'refused-return', defaultSessionId: sessionId,
        actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } },
    });

    expect(committed.map(({ report }) => report.deliverables)).toEqual([
      [{ ...edition, notKept: { code: 'artifact_access_forbidden' } }],
    ]);
    // The worker reads the same reason as the person, in an answer that otherwise stays a success.
    expect(SessionUpdatePostOutputV1Schema.parse(receipt)).toEqual({ sessionId, localId: expect.any(String), persisted: true,
      deliverables: [{ ...edition, notKept: { code: 'artifact_access_forbidden' } }] });
    const saved = await runWithServerHttpBaseUrl(homeUrl, () =>
      store.read(artifactId, { includeSharedAudience: false, prepareRecipients: false }));
    expect(saved).toMatchObject({ body: 'Already saved', revision: { headerVersion: 1, bodyVersion: 1 } });
    expect(readArtifactReturnedV1(saved?.header)).toBeNull();
  });

  it('stops an attached Run while recording an existing edition', async () => {
    const store = createAccountArtifactStore({ credentials: home.credentials, serverIdentityId: homeId,
      getAccountEncryptionMode: async () => 'plain' });
    const { artifactId } = await runWithServerHttpBaseUrl(homeUrl, () =>
      store.create({ header: { title: 'Existing result' }, body: 'Already saved', savedBy: { kind: 'person', accountId } }));
    const arrived = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const readHome = vi.mocked(axios.get).getMockImplementation()!;
    vi.mocked(axios.get).mockImplementation(async (url, config) => {
      if (new URL(url).pathname === `/v1/artifacts/${artifactId}`) {
        arrived.resolve();
        await release.promise;
      }
      return readHome(url, config);
    });

    const { bridge, settled } = startRunReport(undefined, { summary: report.summary,
      deliverables: [{ kind: 'artifact', artifactId, bodyVersion: 1, checks: checksFor('Existing result') }] });
    try {
      expect(await Promise.race([arrived.promise.then(() => 'held'), settled.then(() => 'finished')])).toBe('held');
      await expect(bridge.stop(runId)).resolves.toMatchObject({ ok: true, status: 'cancelled' });
      await settled;
      expect(await readPendingExecutionRunWorkerUpdates()).toMatchObject([{ update: { ownerState: 'cancelled' } }]);
      release.resolve();
      const entry = await runWithServerHttpBaseUrl(homeUrl, () =>
        store.read(artifactId, { includeSharedAudience: false, prepareRecipients: false }));
      if (!entry?.header) throw new Error('The saved Artifact has no header');
      expect(entry).toMatchObject({
        body: 'Already saved',
        revision: { headerVersion: 1, bodyVersion: 1 },
        provenance: { savedBy: { kind: 'person', accountId } },
      });
      expect(entry.provenance?.checks).toBeUndefined();
      expect(readArtifactReturnedV1(entry.header)).toBeNull();
      expect(home.rows.size).toBe(1);
    } finally {
      release.resolve();
      await settled;
      await bridge.dispose();
    }
  });

  it('keeps a completed pull request answer when Stop ends the wait for Home', async () => {
    const homeReply = Promise.withResolvers<void>();
    const pullRequest = { kind: 'pull_request' as const, url: 'https://example.test/pulls/42' };
    const { bridge, settled, runs } = startRunReport(undefined, {
      summary: 'The pull request is ready.', deliverables: [pullRequest],
    }, homeReply.promise);
    try {
      expect(runs.get(runId)?.status).toBe('running');
      await expect(bridge.stop(runId)).resolves.toMatchObject({
        ok: true, status: 'succeeded', outcome: 'already_finished',
      });
      await settled;
      expect(await readPendingExecutionRunWorkerUpdates()).toMatchObject([{ update: {
        ownerState: 'succeeded', deliverables: [pullRequest],
      } }]);
    } finally {
      homeReply.resolve();
      await settled;
      await bridge.dispose();
    }
  });

  it('keeps all three editions when Stop arrives after the Run report is finished', async () => {
    const { bridge, settled } = startRunReport(undefined, reportWithChecks);
    try {
      await settled;
      await expect(bridge.stop(runId)).resolves.toMatchObject({ ok: true, status: 'succeeded', outcome: 'already_finished' });
      const updates = await readPendingExecutionRunWorkerUpdates();
      expect(updates).toHaveLength(1);
      expect(updates[0]?.update.deliverables).toEqual(filePaths.map(sourcePath => expect.objectContaining({
        kind: 'artifact', artifactId: expect.any(String), bodyVersion: 1, sourcePath,
      })));
      expect(updates[0]?.update.deliverables?.map(item => item.kind === 'artifact' && home.rows.has(item.artifactId)))
        .toEqual([true, true, true]);
      await expectStored(3, 'execution_run', checksFor);
    } finally {
      await bridge.dispose();
    }
  });

  it('stops a Run whose approval profile changes while the finishing controller retires', async () => {
    const network = setupHome(0);
    const hostWork = Promise.withResolvers<void>();
    const { bridge, settled, stopping, runs, controllers } = startRunReport(hostWork.promise);
    try {
      expect(await Promise.race([network.arrived.then(() => 'held'), settled.then(() => 'finished')])).toBe('held');
      const beforeStop = runs.get(runId)!;
      const stopped = bridge.stop(runId, beforeStop);
      await stopping;
      await expect(bridge.applyAction(runId, {
        actionId: 'approval_profile.set', input: { approvalProfileId: 'custom:read-only' },
      })).resolves.toMatchObject({ ok: true });
      await settled;
      expect(controllers.has(runId)).toBe(false);
      expect(runs.get(runId)).toMatchObject({ status: 'running', approvalProfileId: 'custom:read-only' });
      expect(runs.get(runId)).not.toBe(beforeStop);
      hostWork.resolve();
      await expect(stopped).resolves.toMatchObject({ ok: true, status: 'cancelled' });
      await expect(bridge.stop(runId)).resolves.toMatchObject({ ok: true, status: 'cancelled', outcome: 'already_finished' });
      await expectStored(0, 'execution_run');
    } finally {
      hostWork.resolve();
      await network.close();
      await settled;
      await bridge.dispose();
    }
  });

  it('keeps the Run answer when its Session closes during file publication', async () => {
    const network = setupHome(0);
    const { bridge, settled } = startRunReport();
    try {
      expect(await Promise.race([network.arrived.then(() => 'held'), settled.then(() => 'finished')])).toBe('held');
      await bridge.dispose('session_closed');
      expect(await readPendingExecutionRunWorkerUpdates()).toMatchObject([{ update: {
        ownerState: 'succeeded',
        result: expect.stringContaining(report.summary),
        deliverables: report.deliverables.map(file => ({ ...file, notKept: { code: 'cancelled' } })),
      } }]);
    } finally {
      await network.close();
      await settled;
      await bridge.dispose();
    }
  });
});
