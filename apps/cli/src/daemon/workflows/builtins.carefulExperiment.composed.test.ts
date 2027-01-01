import { agentTarget, engine, workspace, credentials, builtin, accepted, harness } from './builtins.composed.testkit';
import axios from 'axios';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { runGit } from '@/scm/rpc/__tests__/testRpcHarness';
import { workflowInvocationKey, type WorkflowCoordinatorInvocation } from './coordinator';
import { createGitWorkflowWorkspaceTestDependencies } from './workflowWorkspace.testkit';
import { buildSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { deriveWorkflowSessionCreationTag } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { createProductionWorkflowSessionContextReader } from './workflowSessionContext';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {

  it.each([
    { scenario: 'past a rejected try' },
    { scenario: 'past a rejected try after restart', restart: true },
    { scenario: 'without a foreign Session when replay starts a new round', replayCut: 'what-counts-now' },
    { scenario: 'without a foreign Session when replay starts at the builder', replayCut: 'build' },
    { scenario: 'without a Session after a failed builder', builderFails: true },
  ])('carries the Careful conversation $scenario', async ({ restart, replayCut, builderFails }) => {
    const directory = await mkdtemp(join(tmpdir(), 'careful-conversation-'));
    onTestFinished(() => rm(directory, { force: true, recursive: true }));
    runGit(directory, ['init', '-b', 'main']);
    const commit = async (cwd: string, value: string) => {
      await writeFile(join(cwd, 'version.txt'), value);
      runGit(cwd, ['add', 'version.txt']);
      runGit(cwd, ['-c', 'user.name=Builder', '-c', 'user.email=builder@example.test', 'commit', '-m', value]);
      return runGit(cwd, ['rev-parse', 'HEAD']).trim();
    };
    const original = await commit(directory, 'original');
    const git = createGitWorkflowWorkspaceTestDependencies();
    const turns: Array<{ sessionId: string; directory: string; basis: string; content: string; revision: string }> = [];
    const transcripts = new Map<string, string>();
    const sessionBirths = new Map<string, { runId: string; creationKey: string }>();
    const serverId = 'home';
    const runId = '00000000-0000-4000-8000-000000000ecb';
    const replayRunId = '00000000-0000-4000-8000-000000000ecc';
    let activeRunId = runId;
    const conversation = ['The proxy sends both requests even with a warm cache.', 'The cached branch still needs a regional key.'];
    const prompts = new Map<string, string>();
    const modelId = 'careful-builder-model';
    const steering = 'Keep cold requests out of the currency cache.';
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      const { pathname } = new URL(url);
      if (pathname === '/v1/account/encryption/currentness') {
        return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null,
          contentKeyFingerprint: null, updatedAt: 1 } };
      }
      const [, sessionId, resource] = /^\/v[12]\/sessions\/([^/]+)(?:\/(turns|messages))?$/.exec(pathname) ?? [];
      const turn = turns.find(candidate => candidate.sessionId === sessionId);
      if (!sessionId || !turn) throw new Error(`Unexpected Session read: ${url}`);
      if (resource === 'turns') return { status: 200, data: { v: 1, sessionId, updatedAt: 3, turns: [
        { turnId: sessionId, initiator: 'workflow', status: 'completed', startedAt: 1, updatedAt: 3,
          transcriptAnchors: { startSeqInclusive: 1, endSeqInclusive: 3, startUserMessageSeq: 1 } },
      ] } };
      if (resource === 'messages') return { status: 200, data: { messages: [
        { id: 'prompt', seq: 1, createdAt: 1, messageRole: 'user',
          content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: prompts.get(sessionId) } } } },
        ...(sessionId === turns[0]?.sessionId ? [{ id: 'steering', seq: 2, createdAt: 2, messageRole: 'user',
          content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: steering } } } }] : []),
        { id: 'reply', seq: 3, createdAt: 3, messageRole: 'agent',
          content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: transcripts.get(sessionId) } } } },
      ], hasMore: false } };
      const birth = sessionBirths.get(sessionId)!;
      return { status: 200, data: { session: createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain',
        metadata: JSON.stringify({ machineId: workspace.machineId, path: turn.directory,
          sessionCreationCorrespondenceV1: buildSessionCreationCorrespondence({
            identity: { sessionCreationTag: deriveWorkflowSessionCreationTag(serverId, birth.runId, birth.creationKey) },
            recipe: { agentTarget, organization: { folderId: null, tagIds: [] },
              execution: { machineId: workspace.machineId, directory: { kind: 'path', path: turn.directory } } },
          }),
        }) }) } };
    });
    onTestFinished(() => get.mockRestore());
    const lessons = ['Keep the two currencies separate.', 'Keep the fallback outside the warmed path.', 'Keep the narrow cache.'];
    let interruption = new AbortController();
    let evaluations = 0;
    let sessionNumber = 0;
    const snapshotReadsDuringSettlement: string[] = [];
    const h = harness({
      onWorkflowRunRead: requestId => {
        if (requestId && h.store.list().some(row => row.blockId === 'settle-candidate'
          && row.execution?.kind === 'action' && row.execution.actionRequestId === requestId)) {
          snapshotReadsDuringSettlement.push(requestId);
        }
      },
      projectDirectory: directory,
      originalCommittedRevision: original,
      workspaceScm: git,
      bypassCommandApprovals: true,
      freshSessionId: () => `careful-session-${++sessionNumber}`,
      onFreshSessionStart: () => {},
      // The Session starts with its model; the first input doesn't repeat it.
      onFreshSessionCreated: (sessionId, creationKey, startedModelId) => {
        expect(startedModelId).toBe(modelId);
        sessionBirths.set(sessionId, { runId: activeRunId, creationKey });
      },
      onInvocationCommitted: row => {
        if (row.blockId === 'evaluate' && row.lifecycle === 'completed' && ++evaluations === 2 && restart) interruption.abort();
        if (row.blockId === 'build' && row.lifecycle === 'completed'
          && turns.length === (builderFails || (replayCut && activeRunId === runId) ? 2 : 3)) interruption.abort();
      },
      session: async (id, _input, step) => {
        expect(id).toBe('build');
        expect(step.execution.agentTarget).toEqual(agentTarget);
        const checkout = step.workspace.directory;
        const index = turns.length;
        const basis = runGit(checkout, ['rev-parse', 'HEAD']).trim();
        const content = await readFile(join(checkout, 'version.txt'), 'utf8');
        const revision = builderFails && index === 0 ? basis : await commit(checkout, ['kept', 'rejected', 'third'][index]!);
        const sessionId = `careful-session-${sessionNumber}`;
        turns.push({ sessionId, directory: checkout, basis, content, revision });
        transcripts.set(sessionId, conversation[index] ?? 'The narrow cache works.');
        return builderFails && index === 0 ? { invalidBuilderResult: true }
          : { idea: `Idea ${index}`, change: `Change ${index}`, lesson: lessons[index] };
      },
      sessionContext: createProductionWorkflowSessionContextReader({ credentials, machineId: workspace.machineId, originSessionId: undefined,
        runSessions: { get runId() { return activeRunId; }, serverId,
          readSteps: async (): Promise<readonly WorkflowCoordinatorInvocation[]> => h.store.list() },
      }),
      sessionInputEnqueue: async request => {
        prompts.set(request.sessionId, request.text);
        return { status: 'accepted', localId: `careful-input-${request.sessionId}` };
      },
      machineCommandRun: async (_command, context) => {
        const cwd = context.browserRequestRulesRun?.workspace.directory;
        if (!cwd) throw new Error('No measurement checkout');
        const revision = runGit(cwd, ['rev-parse', 'HEAD']).trim();
        const value = revision === original ? 10 : [6, 8, 4][turns.findIndex(turn => turn.revision === revision)];
        if (value === undefined) throw new Error(`Unexpected measurement of ${revision}`);
        return { exitCode: 0, stdout: '', stderr: '', report: { revision, environment: 'browser', runner: workspace.machineId,
          reading: { kind: 'value', measure: 'p95', subject: 'price', unit: 's',
            period: { from: 0, to: 1 }, value, coverage: 'complete' } } };
      },
    });
    const snapshot = await accepted(builtin('improve-through-experiments'), {
      objective: 'Reduce price page latency', measurement: './latency-suite',
      conditions: [{ kind: 'measure', id: 'speed', name: 'Page latency', measure: 'p95', unit: 's',
        subject: 'price', comparator: 'lt', target: '1', precision: 2, mustStay: false, proof: 'self' }],
      mode: 'keep_trying', boldness: 'careful', maxTries: 3, maxElapsedMs: 3_600_000,
    }, false, false, {
      workspaceTarget: { project: { ...workspace, directory, checkoutRootPath: directory } },
      roleOverrides: [{ roleId: 'builder', engine: { agentTargetKey: engine, modelId } }],
    });
    const start = () => h.runAccepted(snapshot, false, runId, interruption.signal);
    if (restart) {
      await expect(start()).rejects.toThrow('runtime_interrupted');
      expect(turns).toHaveLength(2);
      interruption = new AbortController();
    }
    await expect(restart ? h.runRetained(runId, interruption) : start()).rejects.toThrow('runtime_interrupted');
    if (replayCut) {
      expect(turns).toHaveLength(2);
      const cut = h.store.list().filter(row => row.blockId === replayCut).at(-1)!;
      const root = workflowInvocationKey({ runId, blockId: '$root', scope: [], attempt: 0 });
      const facts = await Promise.all([...new Set([root, ...h.store.list().map(row => row.recordId)])].map(async id => {
        const { index, progress } = (await h.store.readInvocationBindingRow(id))!;
        const { attempt, blockKind, invocationPath, frame, container, result, reason, reading, wait } = progress;
        return { index, progress: { attempt, blockKind, invocationPath,
          ...(frame === undefined ? {} : { frame }),
          ...(container === undefined ? {} : { container }),
          ...(reason === undefined ? {} : { reason: { code: reason.code } }),
          ...(reading === undefined ? {} : { reading }),
          ...(wait?.waitEndsAt === undefined ? {} : { wait: { waitEndsAt: wait.waitEndsAt, dateOnly: wait.dateOnly } }),
          ...(result === undefined || index.lifecycle !== 'completed' ? {} : { result }),
        } };
      }));
      await h.store.commitFrontier({ nextBlockOrdinal: 0 });
      activeRunId = replayRunId;
      interruption = new AbortController();
      const replay = h.runAccepted({ ...snapshot, executionSeed: { kind: 'replay', fromOccurrencePath: cut.path,
        source: { seededFromRunId: runId, sourceAttemptId: cut.recordId, definition: snapshot.authoredDefinition,
          frozenChildren: snapshot.frozenChildren, inputs: snapshot.inputs, facts },
        },
      }, false, replayRunId, interruption.signal);
      const outcome = await replay.catch(error => error);
      const replayedBuilders = h.store.list().filter(row => row.runId === replayRunId && row.blockId === 'build');
      expect(replayedBuilders.map(row => ({ lifecycle: row.lifecycle, reason: row.reason })), outcome instanceof Error ? outcome.message : JSON.stringify(outcome))
        .toEqual([{ lifecycle: 'completed', reason: undefined }]);
      expect(outcome).toMatchObject({ message: 'runtime_interrupted' });
      const next = turns[2]!;
      expect(next.basis).toBe(turns[0]!.revision);
      expect(prompts.get(next.sessionId)).toContain(lessons[0]);
      expect(prompts.get(next.sessionId)).not.toContain(conversation[0]);
      expect(prompts.get(next.sessionId)).not.toContain(steering);
      return;
    }
    const builds = h.store.list().filter(row => row.blockId === 'build');
    if (builderFails) {
      expect(builds.map(row => row.lifecycle)).toEqual(['failed', 'completed']);
      const evaluation = h.store.list().find(row => row.blockId === 'evaluate');
      expect(evaluation).toMatchObject({ lifecycle: 'completed', result: { outcome: 'miss' } });
      expect(evaluation?.result).not.toHaveProperty('builderSessionId');
      expect(turns[1]?.basis).toBe(original);
      expect(prompts.get(turns[1]!.sessionId)).not.toContain(conversation[0]);
      return;
    }
    expect(builds.map(row => row.lifecycle)).toEqual(['completed', 'completed', 'completed']);
    // Only the gain needs a Run snapshot to settle the independent measurement check.
    expect(snapshotReadsDuringSettlement).toHaveLength(1);
    const evaluationsByRound = h.store.list().filter(row => row.blockId === 'evaluate');
    expect(evaluationsByRound.map(row => ({ lifecycle: row.lifecycle, reason: row.reason, result: row.result }))).toMatchObject([
      { lifecycle: 'completed', result: { outcome: 'gain', builderSessionId: turns[0]?.sessionId } },
      { lifecycle: 'completed', result: { outcome: 'miss', builderSessionId: turns[1]?.sessionId } },
    ]);
    expect(turns.map(turn => turn.content)).toEqual(['original', 'kept', 'kept']);
    expect(turns.map(turn => turn.basis)).toEqual([original, turns[0]?.revision, turns[0]?.revision]);
    expect(new Set(turns.map(turn => turn.directory)).size).toBe(3);
    expect(new Set(turns.map(turn => turn.sessionId)).size).toBe(3);
    expect(runGit(turns[1]!.directory, ['rev-parse', 'HEAD']).trim()).toBe(turns[1]!.revision);
    const [first, second, third] = turns.map(turn => prompts.get(turn.sessionId));
    expect(first).not.toContain(conversation[0]);
    expect(second).toContain(conversation[0]);
    expect(second).toContain(steering);
    expect(second).toContain(lessons[0]);
    expect(third).toContain(conversation[1]);
    expect(third).toContain(lessons[1]);
    expect(third).not.toContain(conversation[0]);
    expect(first).toContain(`This worktree starts at ${original}.`);
    expect(second).toContain(`This worktree starts at ${turns[0]!.revision}.`);
    expect(second).not.toContain('earlier changes are absent');
    expect(third).toContain(`This worktree starts at ${turns[0]!.revision}. Your earlier changes are absent from this worktree.`);
  }, 120_000);

  it('carries one consolidated older experiment lesson and the recent lessons in full', async () => {
    const olderSummary = 'Cache keys must distinguish currencies and tax regions.';
    const lessons = [
      'Do not share cached prices across currencies. This also applies to the summary.',
      'Do not share cached prices across regions. Regional tax is part of the price.',
      'The collection page can avoid repeating the same query. Prefetching does not help.',
      'Batching prices reduces round trips. It requires a batch query.',
      'The warm path can use a smaller index. The index covers published prices only.',
    ];
    const builderInputs: string[] = [];
    let sample = 0;
    const h = harness({
      originalCommittedRevision: 'a'.repeat(40),
      bypassCommandApprovals: true,
      workspaceScm: {
        verifyRecordedWorkspace: async () => 'available',
        realizeWorktree: async ({ displayName }) => ({
          directory: '/repo/worktrees/' + displayName, checkoutRootPath: '/repo/worktrees/' + displayName, branchName: displayName,
        }),
      },
      session: async (id, input) => {
        if (id === 'check-candidate') return { answers: [] };
        expect(id).toBe('build');
        const index = builderInputs.push(input.text) - 1;
        return { idea: `Idea ${index}`, change: `Change ${index}`, lesson: lessons[index],
          ...(input.text.includes('Return that sentence in olderLessons') && index >= 2 ? { olderLessons: olderSummary } : {}) };
      },
      machineCommandRun: async () => {
        const index = Math.min(sample++, 5);
        return { exitCode: 0, stdout: '', stderr: '', report: { revision: (index + 10).toString(16).repeat(40),
          environment: 'browser', runner: workspace.machineId, reading: { kind: 'value', measure: 'p95',
            subject: 'price', unit: 's', period: { from: 0, to: 1 }, value: 10 - index, coverage: 'complete' } } };
      },
    });

    const outcome = await h.run(builtin('improve-through-experiments'), {
      objective: 'Reduce price page latency', measurement: './latency-suite',
      conditions: [{ kind: 'measure', id: 'speed', name: 'Page latency', measure: 'p95', unit: 's',
        subject: 'price', comparator: 'lt', target: '1', precision: 2, mustStay: false, proof: 'self' }],
      mode: 'keep_trying', boldness: 'careful', maxTries: 5, maxElapsedMs: 3_600_000,
    });

    expect(outcome).toMatchObject({ state: 'succeeded' });
    expect(builderInputs[3]).toContain(lessons[1]);
    expect(builderInputs[4]).toContain(olderSummary);
    expect(builderInputs[4]).toContain(lessons[2]);
    expect(builderInputs[4]).toContain(lessons[3]);
    expect(builderInputs[4]).not.toContain('Do not share cached prices across currencies');
    expect(builderInputs[4]).not.toContain('Do not share cached prices across regions');
  }, 120_000);
});
