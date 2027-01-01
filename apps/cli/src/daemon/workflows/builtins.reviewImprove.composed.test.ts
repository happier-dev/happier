import { engine, otherEngine, workspace, harness } from './builtins.composed.testkit';
import { createSocketRpcAbortError } from '@happier-dev/sync-client';
import { z } from 'zod';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runWithRealGitScmRuntime } from '../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { type ActionExecutorContext, ReviewCommentV1Schema, type ReviewCommentV1 } from '@happier-dev/protocol';
import { runGit } from '@/scm/rpc/__tests__/testRpcHarness';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1 } from '../../../../../packages/plugins/scm-github/src/triage/contribution.js';
import { GITHUB_PLUGIN_ID } from '../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts.js';
import { prepareWorkflowAcceptedWorkspaceTarget } from './resolveWorkflowWorkspace';
import { ScmComparisonCaptureInputSchema, ScmComparisonCaptureOutputSchema } from '@happier-dev/protocol/scm/diffSummary';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {
  it.each([
    { scenario: 'zero automatic rounds', correction: 'zero', reviewRounds: 1, fixTurns: 0 },
    { scenario: 'a reopened Preset start with zero rounds', correction: 'birth', reviewRounds: 1, fixTurns: 0 },
    { scenario: 'nobody confirmed', correction: 'none', reviewRounds: 1, fixTurns: 0 },
    { scenario: 'work unchanged', correction: 'unchanged', reviewRounds: 1, fixTurns: 1 },
    { scenario: 'retained finding was addressed', correction: 'addressed', reviewRounds: 2, fixTurns: 1 },
    { scenario: 'acceptance was withdrawn during correction', correction: 'withdrawn', reviewRounds: 2, fixTurns: 1 },
    { scenario: 'limit reached', correction: 'limit', reviewRounds: 2, fixTurns: 1 },
    { scenario: 'limit reached and continuation leaves work unchanged', correction: 'limit-unchanged', reviewRounds: 2, fixTurns: 1 },
    { scenario: 'limit reached and another round changes reviewer options', correction: 'limit-options', reviewRounds: 2, fixTurns: 1 },
    { scenario: 'limit reached and changed reviewer options leave work unchanged', correction: 'limit-options-unchanged', reviewRounds: 2, fixTurns: 1 },
    { scenario: 'limit reached and a reviewer is retried', correction: 'limit-retry', reviewRounds: 2, fixTurns: 1 },
    { scenario: 'limit reached and the person resolves the finding', correction: 'limit-resolved', reviewRounds: 2, fixTurns: 1 },
    { scenario: 'two groups fix the same checkout without commits', correction: 'groups', reviewRounds: 2, fixTurns: 2 },
  ] as const)('reopens Improve after $scenario', async ({ correction, reviewRounds, fixTurns }) =>
    runWithScmAccountScope('improve-review', () => runWithRealGitScmRuntime(async () => {
      const cwd = await mkdtemp(join(tmpdir(), 'improve-review-'));
      onTestFinished(() => rm(cwd, { force: true, recursive: true }));
      runGit(cwd, ['init', '-b', 'main']);
      await writeFile(join(cwd, 'a.ts'), 'export const original = true;\n');
      runGit(cwd, ['add', 'a.ts']);
      runGit(cwd, ['-c', 'user.name=Review fixture', '-c', 'user.email=review@example.test', 'commit', '-m', 'Initial work']);
      await writeFile(join(cwd, 'a.ts'), 'export const original = false;\n');

      let reviewId = 'unassigned';
      const fixed = new Set<string>();
      const paths = correction === 'groups' ? ['left/a.ts', 'right/b.ts'] : ['a.ts'];
      for (const path of paths.filter(path => path.includes('/'))) {
        await mkdir(join(cwd, path.split('/')[0]!), { recursive: true });
        await writeFile(join(cwd, path), 'export const original = false;\n');
      }
      const initialHead = runGit(cwd, ['rev-parse', 'HEAD']).trim();
      const turns: string[] = [];
      const reviewsAtCorrection: number[] = [];
      const atLimit = correction.startsWith('limit');
      const reviewerCount = correction === 'limit-retry' ? 2 : 1;
      const changedOptions = correction === 'limit-options' || correction === 'limit-options-unchanged'
        ? { check: 'selected check' } : undefined;
      const replayLeavesWorkUnchanged = correction === 'limit-unchanged' || correction === 'limit-options-unchanged';
      const correctionComparisons: z.infer<typeof ScmComparisonCaptureInputSchema>[] = [];
      const page = new AbortController();
      let projectLimit = 1;
      const { resolveSessionBirthSettingsV1 } = await import('@happier-dev/protocol/teams/managedDefaults');
      const { buildCommittedLaunchMetadata } = await import('@happier-dev/agents/session/state/metadataWriters');
      const birth = correction === 'birth' ? resolveSessionBirthSettingsV1({
        nearer: [{ source: 'preset', settings: { automaticFixRounds: { maxRounds: 0 } } }],
        projectDefaults: { settings: { automaticFixRounds: { maxRounds: 1 } } },
        memberDefaults: { settings: { automaticFixRounds: { maxRounds: 4 } } },
      }, {}, { record: {} }) : undefined;
      const sourceMetadata = birth && JSON.parse(JSON.stringify(buildCommittedLaunchMetadata({ options: birth }).work));
      const h = harness({ projectDirectory: cwd, realReviewComparison: true, sourceMetadata,
        ...(correction === 'none' ? { onReviewCreated: () => {
          expect(h.launches).toHaveLength(0);
          page.abort(createSocketRpcAbortError());
        } } : {}),
        readReviewManagedDefaults: async () => ({
          projectDefaults: { settings: { automaticFixRounds: { maxRounds: projectLimit } } },
          memberDefaults: { settings: { automaticFixRounds: { maxRounds: 4 } } },
          teamDefaults: { team: {
            settings: { automaticFixRounds: { maxRounds: 7 } },
            ...(correction === 'limit-options' ? { fixedSettings: { automaticFixRounds: { maxRounds: 1 } } } : {}),
          }, groups: {} },
        }),
        prepareWorkspace: input => prepareWorkflowAcceptedWorkspaceTarget({ ...input,
          inspectLocation: async ({ candidatePath }) => ({
            inspection: { rootPath: runGit(candidatePath, ['rev-parse', '--show-toplevel']).trim() },
          }),
        }),
        observeReviewComparison: input => {
          if (!input.comparisonId && input.source?.kind === 'workingTree' && input.source.baseOid) correctionComparisons.push(input);
        },
        reviewCounts: { total: paths.length, needsDecision: correction === 'none' ? 1 : 0 },
        comments: () => paths.map((path, index) => ReviewCommentV1Schema.parse({
          v: 1, id: path, accountId: 'account', reviewId, findingId: path, findingIdentity: String(index).repeat(64),
          finding: { id: path, title: 'Unchecked input', filePath: path, severity: 'high', category: 'correctness',
            summary: 'Validate before reading.' }, workspace: { machineId: workspace.machineId, path: cwd },
          anchor: { kind: 'file', filePath: path }, snapshot: { kind: 'none', capturedAt: 1 }, body: 'Check the input.',
          bodyVersion: 1, edits: [], flags: {}, dispositions: {}, threadId: path, transitions: [],
          author: { kind: 'user', userId: 'account' },
          state: (correction === 'groups' || correction === 'limit-resolved') && fixed.has(path) ? 'resolved' : 'open',
          ...(correction === 'none' ? {} : { reviewTriageStatus: correction === 'withdrawn' && fixed.has(path) ? 'defer' : 'accept' }),
          serverRevision: 1, createdAt: 1, updatedAt: 1,
          ...(correction === 'addressed' || correction === 'withdrawn' ? { appearances: [{ roundOrdinal: 1, reviewerId: 'step-1-reviewer-1', runId: 'first-review' }] } : {}),
        })),
        session: async (_, input) => {
          if (correction === 'groups') {
            const path = paths[turns.length]!;
            expect(input.text).toContain(path);
            expect(input.text).not.toContain(paths[1 - turns.length]!);
            if (turns.length) expect(await readFile(join(cwd, turns[0]!), 'utf8')).toContain('fixed');
            turns.push(path);
            await writeFile(join(cwd, path), 'export const fixed = true;\n');
            fixed.add(path);
          }
          if (atLimit) {
            reviewsAtCorrection.push(h.launches.filter(({ request }) => request.intent === 'review').length);
            if (!replayLeavesWorkUnchanged || reviewsAtCorrection.length === 1) {
              await writeFile(join(cwd, 'a.ts'), 'export const original = ' + (reviewsAtCorrection.length + 1) + ';\n');
            }
          }
          if (correction === 'addressed' || correction === 'withdrawn') {
            await writeFile(join(cwd, 'a.ts'), 'export const original = 2;\n');
            fixed.add('a.ts');
          }
          return 'Finished the fix attempt.';
        },
      });
      const ui = { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'default',
        defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
        externalActionTarget: { kind: 'session', sessionId: 'origin' }, signal: page.signal } as const;
      const start = await h.executeAction('review.start', {
        sessionId: 'origin', cwd, scope: 'changes', instructions: 'Review the pending change.', then: 'improve',
        ...(correction === 'limit' || correction === 'birth' ? {} : { automaticFixRounds: correction === 'addressed' || correction === 'withdrawn'
          || correction === 'limit-options' ? 2 : correction === 'zero' ? 0 : 1 }),
        reviewers: [engine, otherEngine].slice(0, reviewerCount).map(engineId => ({ kind: 'engine', engineId })),
      }, ui);
      expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
      if (!start.ok) throw new Error('Review admission failed');
      const { run, reviewRound } = start.result as { run: { id: string }; reviewRound: { reviewId: string } };
      reviewId = reviewRound.reviewId;
      const outcome = await h.runRetained(run.id);
      const incomplete = h.store.list().filter(row => row.lifecycle !== 'completed')
        .map(row => ({ blockId: row.blockId, lifecycle: row.lifecycle, reason: row.reason, issues: row.validationIssues }));
      expect(outcome, JSON.stringify(incomplete)).toMatchObject({ state: 'succeeded' });
      if (correction === 'groups') {
        expect(turns).toEqual(paths);
        expect(correctionComparisons).toHaveLength(1);
        expect(runGit(cwd, ['rev-parse', 'HEAD']).trim()).toBe(initialHead);
      }
      const stopReason = correction === 'addressed' || correction === 'groups' ? 'confirmed_findings_fixed'
        : correction === 'none' ? 'nothing_confirmed'
          : correction === 'withdrawn' ? 'no_confirmed_findings' : null;
      if (stopReason) {
        const decision = { kind: 'decision', value: stopReason };
        expect(outcome.finalOutput).toEqual(decision);
        const opened = await h.executeAction('workflow.run.get', { runId: run.id, includeUsage: false },
          { surface: 'ui', serverId: 'home', authority: 'present_user' });
        expect(opened, JSON.stringify(opened)).toMatchObject({ ok: true, result: { run: { state: 'succeeded' }, result: decision } });
      }
      if (correction === 'zero' || correction === 'birth') {
        expect(outcome.finalOutput).toEqual({ kind: 'exhausted', rounds: 1 });
        const reopened = await h.executeAction('workflow.run.get', { runId: run.id, includeUsage: false },
          { surface: 'ui', serverId: 'home', authority: 'present_user' });
        expect(reopened).toMatchObject({ ok: true, result: { run: { state: 'succeeded' },
          result: { kind: 'exhausted', rounds: 1 } } });
      }
      if (atLimit) expect(outcome.finalOutput).toEqual({ kind: 'exhausted', rounds: 2 });
      if (correction === 'unchanged') expect(outcome.finalOutput).toEqual({ kind: 'decision', value: 'unchanged_work' });
      const rounds = (await h.readReview(reviewId))?.rounds;
      expect(rounds).toEqual(Array.from({ length: reviewRounds }, (_, i) =>
        expect.objectContaining({ ordinal: i + 1, state: 'completed', comparisonId: expect.any(String) })));
      expect(h.sessionInputs).toHaveLength(fixTurns);
      const turnPurposes = h.store.list().filter(row => row.runId === run.id && row.input?.turnPurpose)
        .map(row => ({ purpose: row.input?.turnPurpose, execution: row.execution }));
      expect(turnPurposes).toEqual(Array.from({ length: fixTurns }, () => ({
        purpose: 'improve_fix', execution: expect.objectContaining({ kind: 'session', sessionId: 'origin' }),
      })));
      const launchedReviewers = () => h.launches.filter(({ request }) => request.intent === 'review');
      const priorLaunchCount = reviewRounds * reviewerCount;
      expect(launchedReviewers()).toHaveLength(priorLaunchCount);

      if (atLimit) {
        projectLimit = 6;
        if (correction === 'limit-resolved') fixed.add('a.ts');
        const next = await h.executeAction('review.new_round', { runId: run.id, continuedReviewId: reviewId,
          ...(correction === 'limit-retry' ? { reviewerIds: ['step-1-reviewer-2'] } : {}),
          ...(changedOptions ? { reviewers: { 'step-1-reviewer-1': { kind: 'options', options: changedOptions } } } : {}),
        }, { ...ui, externalActionTarget: { kind: 'machine', machineId: workspace.machineId } });
        expect(next, JSON.stringify(next)).toMatchObject({ ok: true, result: { admission: 'created' } });
        if (!next.ok) throw new Error('Review continuation admission failed');
        const nextRunId = (next.result as { run: { id: string } }).run.id;
        await h.store.commitFrontier({ nextBlockOrdinal: 0 });
        const continued = await h.runRetained(nextRunId);
        expect(continued.state).toBe('succeeded');
        const reviewedAfterReplay = launchedReviewers().slice(priorLaunchCount);
        const reopened = (await h.readReview(reviewId))?.rounds;
        if (correction === 'limit-resolved') {
          expect(continued.finalOutput).toEqual({ kind: 'decision', value: 'no_confirmed_findings' });
          expect(reviewsAtCorrection).toEqual([1]);
          expect(reviewedAfterReplay).toHaveLength(0);
          expect(reopened).toEqual(rounds);
        } else if (correction === 'limit-retry') {
          expect(reviewsAtCorrection).toEqual([2]);
          expect(reviewedAfterReplay).toHaveLength(1);
          expect(reopened).toEqual([
            ...rounds!,
            expect.objectContaining({ ordinal: 3, state: 'completed', reviewerIds: ['step-1-reviewer-2'] }),
          ]);
        } else {
          expect(reviewsAtCorrection).toEqual([1, 2]);
          if (replayLeavesWorkUnchanged) {
            expect(continued.finalOutput).toEqual({ kind: 'decision', value: 'unchanged_work' });
            expect(reviewedAfterReplay).toHaveLength(0);
            expect(reopened).toEqual(rounds);
          } else {
            expect(continued.finalOutput).toMatchObject({ kind: 'exhausted' });
            expect(reviewedAfterReplay).toHaveLength(1);
            if (changedOptions) expect(reviewedAfterReplay[0]?.request.intentInput).toMatchObject({
              reviewers: [{ kind: 'engine', engineId: engine, options: changedOptions }],
            });
            expect(reopened).toEqual([
              ...rounds!,
              expect.objectContaining({ ordinal: 3, state: 'completed', comparisonId: expect.any(String) }),
            ]);
          }
        }
      }
    })));
  it.each([
    { interruption: 'the first correction fails', stop: false, state: 'interrupted', reason: 'session_input_failed' },
    { interruption: 'the person stops the active correction', stop: true, state: 'cancelled', reason: 'session_input_cancelled' },
  ] as const)('ends Improve when $interruption and leaves the second group untouched', async ({ stop, state, reason }) =>
    runWithScmAccountScope('improve-correction-interruption', () => runWithRealGitScmRuntime(async () => {
      const cwd = await mkdtemp(join(tmpdir(), 'improve-correction-interruption-'));
      onTestFinished(() => rm(cwd, { force: true, recursive: true }));
      const paths = ['left/input.ts', 'right/output.ts'];
      runGit(cwd, ['init', '-b', 'main']);
      for (const [index, path] of paths.entries()) {
        await mkdir(join(cwd, index === 0 ? 'left' : 'right'));
        await writeFile(join(cwd, path), 'export const original = true;\n');
      }
      runGit(cwd, ['add', ...paths]);
      runGit(cwd, ['-c', 'user.name=Review fixture', '-c', 'user.email=review@example.test', 'commit', '-m', 'Initial work']);
      for (const path of paths) await writeFile(join(cwd, path), 'export const original = false;\n');

      let findings: readonly ReviewCommentV1[] = [];
      const activeCorrection = Promise.withResolvers<string>();
      const stoppedInputs: { sessionId: string; localInputId: string }[] = [];
      const h = harness({
        projectDirectory: cwd, realReviewComparison: true, reviewCounts: { total: paths.length, needsDecision: 0 },
        comments: () => findings,
        observeSessionInput: async ({ sessionId, localId, signal, onInputMaterialized }) => {
          if (!stop) {
            await onInputMaterialized?.(1);
            return { ok: true, sessionId, localId, result: { kind: 'fulfilled', outcome: { kind: 'failed' } } };
          }
          if (stoppedInputs.some(input => input.localInputId === localId)) {
            return { ok: true, sessionId, localId, result: { kind: 'fulfilled', outcome: { kind: 'cancelled' } } };
          }
          expect(signal).toBeDefined();
          const stopped = Promise.withResolvers<void>();
          signal!.addEventListener('abort', () => stopped.resolve(), { once: true });
          await onInputMaterialized?.(1);
          activeCorrection.resolve(localId);
          await stopped.promise;
          return { ok: false, code: 'cancelled' };
        },
        originSessionInput: {
          withdraw: async () => 'dispatched',
          cancelDispatched: async input => { stoppedInputs.push(input); },
        },
      });
      const ui = { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'default' } as const;
      const start = await h.executeAction('review.start', {
        sessionId: 'origin', cwd, scope: 'changes', instructions: 'Review the pending change.', then: 'improve', automaticFixRounds: 1,
        reviewers: [{ kind: 'engine', engineId: engine }],
      }, { ...ui, defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
        externalActionTarget: { kind: 'session', sessionId: 'origin' } });
      expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
      if (!start.ok) throw new Error('Review admission failed');
      const { run, reviewRound: { reviewId } } = start.result as { run: { id: string; revision: number }; reviewRound: { reviewId: string } };
      findings = paths.map((path, index) => ReviewCommentV1Schema.parse({
        v: 1, id: path, accountId: 'account', reviewId, findingId: path, findingIdentity: String(index).repeat(64),
        finding: { id: path, title: 'Unchecked input', filePath: path, severity: 'high', category: 'correctness',
          summary: 'Validate before reading.' }, workspace: { machineId: workspace.machineId, path: cwd },
        anchor: { kind: 'file', filePath: path }, snapshot: { kind: 'none', capturedAt: 1 }, body: 'Check the input.',
        bodyVersion: 1, edits: [], flags: {}, dispositions: {}, threadId: path, transitions: [],
        author: { kind: 'user', userId: 'account' }, state: 'open', reviewTriageStatus: 'accept',
        serverRevision: 1, createdAt: 1, updatedAt: 1,
      }));
      const listFindings = () => h.executeAction('reviews.comments.list', { reviewId }, ui);
      const before = await listFindings();
      expect(before).toMatchObject({ ok: true, result: { items: findings } });
      const outcome = h.runRetained(run.id);
      if (stop) {
        const localInputId = await Promise.race([
          activeCorrection.promise,
          outcome.then(result => { throw new Error(`Improve ended before correction: ${JSON.stringify(result)}`); }),
        ]);
        await expect(h.executeAction('workflow.run.cancel', { runId: run.id, expectedRevision: run.revision }, ui))
          .resolves.toMatchObject({ ok: true, result: { intent: 'cancel_requested' } });
        await expect(outcome).resolves.toMatchObject({ state, reason });
        expect(stoppedInputs).toEqual([{ sessionId: 'origin', localInputId }]);
      } else {
        await expect(outcome).resolves.toMatchObject({ state, reason });
      }
      const correctionPrompts = [...new Set(h.sessionInputs.map(input => input.text))];
      expect(correctionPrompts).toEqual([expect.stringContaining(paths[0])]);
      expect(correctionPrompts[0]).not.toContain(paths[1]);
      expect((await h.readReview(reviewId))?.rounds).toEqual([expect.objectContaining({ ordinal: 1, state: 'completed' })]);
      expect(h.launches.filter(({ request }) => request.intent === 'review')).toHaveLength(1);
      await expect(listFindings()).resolves.toEqual(before);
    })));
  it('keeps Improve in its admitted Session when another editor changes the Review comparison placement', async () =>
    runWithScmAccountScope('improve-edited-placement', () => runWithRealGitScmRuntime(async () => {
      const directory = await mkdtemp(join(tmpdir(), 'improve-edited-placement-'));
      onTestFinished(() => rm(directory, { force: true, recursive: true }));
      const cwd = join(directory, 'admitted');
      const other = join(directory, 'other');
      const files = ['first.ts', 'second.ts'];
      for (const checkout of [cwd, other]) {
        await mkdir(checkout);
        runGit(checkout, ['init', '-b', 'main']);
        for (const file of files) await writeFile(join(checkout, file), 'export const original = true;\n');
        runGit(checkout, ['add', ...files]);
        runGit(checkout, ['-c', 'user.name=Review fixture', '-c', 'user.email=review@example.test', 'commit', '-m', 'Initial work']);
      }
      for (const file of files) await writeFile(join(cwd, file), 'export const original = false;\n');

      let reviewId = 'unassigned';
      let fixes = 0;
      const liveCaptures: { cwd: string; sessionId?: string; target?: ActionExecutorContext['externalActionTarget'] }[] = [];
      const h: ReturnType<typeof harness> = harness({
        projectDirectory: cwd, realReviewComparison: true,
        observeReviewComparison: (input, context) => {
          if (!input.comparisonId) liveCaptures.push({ cwd: input.cwd, sessionId: input.sessionId, target: context.externalActionTarget });
        },
        reviewCounts: () => ({ total: fixes < files.length ? 1 : 0, needsDecision: 0 }),
        comments: () => {
          const file = files[fixes];
          return file ? [ReviewCommentV1Schema.parse({
            v: 1, id: file, accountId: 'account', reviewId, findingId: file, findingIdentity: String(fixes).repeat(64),
            finding: { id: file, title: 'Unchecked input', filePath: file, severity: 'high', category: 'correctness',
              summary: 'Validate before reading.' }, workspace: { machineId: workspace.machineId, path: cwd },
            anchor: { kind: 'file', filePath: file }, snapshot: { kind: 'none', capturedAt: 1 }, body: 'Check the input.',
            bodyVersion: 1, edits: [], flags: {}, dispositions: {}, threadId: file, transitions: [],
            author: { kind: 'user', userId: 'account' }, state: 'open', reviewTriageStatus: 'accept',
            serverRevision: 1, createdAt: 1, updatedAt: 1,
          })] : [];
        },
        observeNativeStart: async (_sessionId, request) => {
          if (request.intent === 'review' && fixes === 1) moveStoredComparison(2);
        },
        session: async (_, input) => {
          const file = files[fixes++];
          if (!file) throw new Error('Unexpected third correction');
          expect(input.text).toContain(file);
          expect(input.text).not.toContain(files[fixes === 1 ? 1 : 0]);
          await writeFile(join(cwd, file), 'export const fixed = true;\n');
          if (fixes === 1) moveStoredComparison(1);
          return 'Finished the fix attempt.';
        },
      });
      function moveStoredComparison(ordinal: number) {
        h.editReviewBody(reviewId, body => ({ ...body, rounds: body.rounds.map(round => {
          if (round.ordinal !== ordinal || !round.comparisonCapture) return round;
          const capture = round.comparisonCapture;
          return { ...round, comparisonCapture: { target: { kind: 'machine', machineId: 'other-machine' },
            input: { ...capture.input, sessionId: 'other-session', cwd: other } } };
        }) }));
      }
      const start = await h.executeAction('review.start', {
        sessionId: 'origin', cwd, scope: 'changes', instructions: 'Review the pending change.', then: 'improve', automaticFixRounds: 2,
        reviewers: [{ kind: 'engine', engineId: engine }],
      }, { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'default',
        defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
        externalActionTarget: { kind: 'session', sessionId: 'origin' } });
      expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
      if (!start.ok) throw new Error('Review admission failed');
      const { run, reviewRound } = start.result as { run: { id: string }; reviewRound: { reviewId: string } };
      reviewId = reviewRound.reviewId;
      const outcome = await h.runRetained(run.id);
      const failures = h.store.list().filter(row => row.lifecycle === 'failed').map(row => ({ block: row.blockId, reason: row.reason }));
      expect(outcome, JSON.stringify(failures)).toMatchObject({
        state: 'succeeded', finalOutput: { kind: 'decision', value: 'no_confirmed_findings' },
      });
      expect((await h.readReview(reviewId))?.rounds.slice(0, 2).map(round => round.comparisonCapture)).toEqual(files.map(() =>
        expect.objectContaining({ target: { kind: 'machine', machineId: 'other-machine' },
          input: expect.objectContaining({ cwd: other, sessionId: 'other-session' }) })));
      expect(h.sessionInputs.map(input => input.sessionId)).toEqual(['origin', 'origin']);
      const comparisonPlacement = { cwd, sessionId: 'origin' };
      const retainedPlacement = { ...comparisonPlacement, target: { kind: 'machine', machineId: workspace.machineId } };
      expect(liveCaptures).toEqual([expect.objectContaining(comparisonPlacement), retainedPlacement, retainedPlacement]);
      for (const file of files) {
        expect(await readFile(join(cwd, file), 'utf8')).toContain('fixed');
        expect(await readFile(join(other, file), 'utf8')).toContain('original = true');
      }
    })));

  it('routes findings to their own Project and refuses a finding from another folder', async () =>
    runWithScmAccountScope('improve-projects', () => runWithRealGitScmRuntime(async () => {
      const parent = await mkdtemp(join(tmpdir(), 'improve-projects-'));
      onTestFinished(() => rm(parent, { force: true, recursive: true }));
      const projects = [join(parent, 'first'), join(parent, 'second')];
      for (const cwd of projects) {
        await mkdir(cwd);
        runGit(cwd, ['init', '-b', 'main']);
        await writeFile(join(cwd, 'shared.ts'), 'original\n');
        runGit(cwd, ['add', 'shared.ts']);
        runGit(cwd, ['-c', 'user.name=Review fixture', '-c', 'user.email=review@example.test', 'commit', '-m', 'Initial work']);
        await writeFile(join(cwd, 'shared.ts'), 'pending\n');
      }
      const fixFolders: string[] = [];
      const improve = async (cwd: string, findingFolder: string) => {
        let reviewId = 'unassigned';
        let pending = true;
        const h = harness({ projectDirectory: cwd, realReviewComparison: true, comments: () => pending ? [ReviewCommentV1Schema.parse({
          v: 1, id: 'finding', accountId: 'account', reviewId, findingId: 'finding', findingIdentity: 'a'.repeat(64),
          finding: { id: 'finding', title: 'Unchecked input', filePath: 'shared.ts', severity: 'high', category: 'correctness',
            summary: 'Validate before reading.' },
          workspace: { machineId: workspace.machineId, path: findingFolder },
          anchor: { kind: 'file', filePath: 'shared.ts' }, snapshot: { kind: 'none', capturedAt: 1 }, body: 'Check the input.',
          bodyVersion: 1, edits: [], flags: {}, dispositions: {}, threadId: 'finding', transitions: [],
          author: { kind: 'user', userId: 'account' }, state: 'open', reviewTriageStatus: 'accept',
          serverRevision: 1, createdAt: 1, updatedAt: 1,
        })] : [], session: async (_, fix) => {
          expect(fix.text).toContain('shared.ts');
          fixFolders.push(cwd);
          await writeFile(join(cwd, 'shared.ts'), 'fixed\n');
          pending = false;
          return 'Fixed';
        } });
        const start = await h.executeAction('review.start', {
          sessionId: 'origin', cwd, scope: 'changes', instructions: 'Review the pending change.', then: 'improve', automaticFixRounds: 1,
          reviewers: [{ kind: 'engine', engineId: engine }],
        }, { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'default',
          defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
          externalActionTarget: { kind: 'session', sessionId: 'origin' } });
        if (!start.ok) throw new Error(JSON.stringify(start));
        const admitted = start.result as { run: { id: string }; reviewRound: { reviewId: string } };
        reviewId = admitted.reviewRound.reviewId;
        const result = await h.runRetained(admitted.run.id);
        return { result, invocations: h.store.list() };
      };
      const refused = await improve(projects[0]!, projects[1]!);
      expect(refused.result).toMatchObject({ state: 'interrupted', reason: 'workspace_unavailable' });
      expect(fixFolders).toEqual([]);
      for (const project of projects) {
        const { result, invocations } = await improve(project, project);
        expect(result).toMatchObject({ state: 'succeeded' });
        expect(invocations).toContainEqual(expect.objectContaining({ blockId: 'fix-group', lifecycle: 'completed',
          workspace: expect.objectContaining({ descriptor: expect.objectContaining({ directory: project }) }) }));
      }
      expect(fixFolders).toEqual(projects);
    })));
  it('refuses Improve before correction when Review has no retained Git comparison', async () => {
    const h = harness({});
    const result = await h.executeAction('review.start', {
      sessionId: 'origin', scope: 'repository', instructions: 'Review the repository.', then: 'improve',
      reviewers: [{ kind: 'engine', engineId: engine }],
    }, { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'default',
      defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
      externalActionTarget: { kind: 'session', sessionId: 'origin' } });
    expect(result).toMatchObject({ ok: false, errorCode: 'workspace_unavailable', effectAttempted: false });
    expect(h.launches).toHaveLength(0);
  });
  it('refuses Improve before creating a Review when the comparison is in a nested folder of the Session', async () =>
    runWithScmAccountScope('improve-placement', () => runWithRealGitScmRuntime(async () => {
      const sessionDirectory = await mkdtemp(join(tmpdir(), 'improve-placement-'));
      onTestFinished(() => rm(sessionDirectory, { force: true, recursive: true }));
      const nestedDirectory = join(sessionDirectory, 'nested');
      await mkdir(nestedDirectory);
      runGit(sessionDirectory, ['init', '-b', 'main']);
      await writeFile(join(nestedDirectory, 'input.ts'), 'export const original = true;\n');
      runGit(sessionDirectory, ['add', 'nested/input.ts']);
      runGit(sessionDirectory, ['-c', 'user.name=Review fixture', '-c', 'user.email=review@example.test', 'commit', '-m', 'Initial work']);
      await writeFile(join(nestedDirectory, 'input.ts'), 'export const original = false;\n');

      const h = harness({ projectDirectory: sessionDirectory, realReviewComparison: true });
      const ui = { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'default',
        defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
        externalActionTarget: { kind: 'session', sessionId: 'origin' } } as const;
      const startImprove = (cwd: string) => h.executeAction('review.start', {
        sessionId: 'origin', cwd, scope: 'changes', instructions: 'Review the pending change.', then: 'improve',
        reviewers: [{ kind: 'engine', engineId: engine }],
      }, ui);
      const accepted = await startImprove(sessionDirectory);
      expect(accepted, JSON.stringify(accepted)).toMatchObject({ ok: true, result: { admission: 'created' } });
      if (!accepted.ok) throw new Error('Review admission failed');
      const { run } = accepted.result as { run: { id: string } };
      expect(await h.runRetained(run.id)).toMatchObject({ state: 'succeeded' });
      const created = h.readReviewTransportCounts().creates;
      expect(created).toBe(1);

      const refused = await startImprove(nestedDirectory);
      expect.soft(refused).toMatchObject({ ok: false, errorCode: 'workspace_unavailable', effectAttempted: false });
      expect(h.readReviewTransportCounts().creates).toBe(created);
    })));
  it.each([
    { layout: 'sibling linked checkout', compatible: false },
    { layout: 'nested linked checkout', compatible: false },
    { layout: 'subdirectory in the same checkout', compatible: true },
  ])('admits Improve with a saved comparison only in the same checkout ($layout)', async ({ layout, compatible }) =>
    runWithScmAccountScope('improve-worktree-placement', () => runWithRealGitScmRuntime(async () => {
      const directory = await mkdtemp(join(tmpdir(), 'improve-worktree-placement-'));
      onTestFinished(() => rm(directory, { force: true, recursive: true }));
      const origin = join(directory, 'origin');
      const nested = layout === 'nested linked checkout';
      const linked = join(nested ? origin : directory, 'linked');
      await mkdir(origin);
      runGit(origin, ['init', '-b', 'main']);
      await writeFile(join(origin, 'input.ts'), 'export const original = true;\n');
      runGit(origin, ['add', 'input.ts']);
      runGit(origin, ['-c', 'user.name=Review fixture', '-c', 'user.email=review@example.test', 'commit', '-m', 'Initial work']);
      if (compatible) await mkdir(join(origin, 'local'));
      else runGit(origin, ['worktree', 'add', '-b', 'linked', linked]);
      const sessionDirectory = compatible ? join(origin, 'local') : nested ? linked : origin;
      const comparisonDirectory = compatible || nested ? origin : linked;
      await writeFile(join(comparisonDirectory, 'input.ts'), 'export const original = false;\n');

      const h = harness({ projectDirectory: sessionDirectory, realReviewComparison: true });
      const ui = { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'default',
        defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
        externalActionTarget: { kind: 'session', sessionId: 'origin' } } as const;
      const source = { kind: 'workingTree', area: 'pending' } as const;
      const saved = await h.executeAction('scm.diffSummary.capture', { sessionId: 'origin', cwd: comparisonDirectory, source }, ui);
      expect(saved).toMatchObject({ ok: true, result: { success: true } });
      if (!saved.ok) throw new Error('Comparison capture failed');
      const comparison = ScmComparisonCaptureOutputSchema.parse(saved.result);
      if (!comparison.success) throw new Error('Comparison capture unavailable');
      const result = await h.executeAction('review.start', {
        sessionId: 'origin', cwd: sessionDirectory, scope: 'changes', instructions: 'Review the pending change.', then: 'improve',
        comparisonId: comparison.comparison.id, source, reviewers: [{ kind: 'engine', engineId: engine }],
      }, ui);
      if (compatible) {
        expect(result).toMatchObject({ ok: true, result: { admission: 'created' } });
        if (!result.ok) throw new Error('Review admission failed');
        const { run } = result.result as { run: { id: string } };
        expect(await h.runRetained(run.id)).toMatchObject({ state: 'succeeded' });
        expect(h.readReviewTransportCounts().creates).toBe(1);
      } else {
        expect.soft(result).toMatchObject({ ok: false, errorCode: 'workspace_unavailable', effectAttempted: false });
        expect(h.readReviewTransportCounts().creates).toBe(0);
      }
    })));
  it.each(['at the captured head', 'at another commit', 'with uncommitted changes', 'with only the comparison ID'] as const)(
    'admits Improve with a saved pull request only at its clean head (%s)', async (checkout) =>
      runWithScmAccountScope('improve-pull-request', () => runWithRealGitScmRuntime(async () => {
        const cwd = await mkdtemp(join(tmpdir(), 'improve-pull-request-'));
        onTestFinished(() => rm(cwd, { force: true, recursive: true }));
        runGit(cwd, ['init', '-b', 'main']);
        const git = (...args: string[]) => runGit(cwd, args).trim();
        const commit = async (path: string, text: string) => {
          await writeFile(join(cwd, path), text);
          git('add', path);
          git('-c', 'user.name=Review fixture', '-c', 'user.email=review@example.test', 'commit', '-m', path);
          return git('rev-parse', 'HEAD');
        };
        const before = await commit('input.ts', 'export const original = 0;\n');
        const head = await commit('input.ts', 'export const original = 1;\n');
        const locator = { providerId: 'github', repository: 'owner/repo', number: 17 };
        const source = { kind: 'pullRequest', locator: { ...locator, sourceAction: {
          action: { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_TRIAGE_DETAIL_ACTION_IDS_V1.listChangedFiles }, input: {},
        } } } as const;
        const captures: z.infer<typeof ScmComparisonCaptureInputSchema>[] = [];
        let reviewId = '';
        let fixSent = false;
        const h = harness({
          projectDirectory: cwd, realReviewComparison: true,
          prepareWorkspace: input => prepareWorkflowAcceptedWorkspaceTarget({ ...input,
            inspectLocation: async ({ candidatePath }) => ({
              inspection: { rootPath: runGit(candidatePath, ['rev-parse', '--show-toplevel']).trim() },
            }),
          }),
          observeReviewComparison: input => captures.push(input),
          readPullRequestComparisonPage: async ({ projection }) => projection === 'head'
            ? { kind: 'pullRequestHead', locator, headOid: head }
            : { kind: 'changedFiles', rows: [{ path: 'input.ts', status: 'modified', diffAvailable: true,
              evidence: { state: 'available', patch: '@@ -1 +1 @@\n-export const original = 0;\n+export const original = 1;\n' } }],
              omittedRowCount: 0, projectionTruncated: false,
              comparison: { locator, beforeOid: before, baseOid: before, headOid: head, totalFileCount: 1, enumeratedFileCount: 1,
                freshness: 'current', inventory: 'complete', content: 'complete', reasons: [] } },
          reviewCounts: { total: 1, needsDecision: 0 },
          comments: () => [ReviewCommentV1Schema.parse({
            v: 1, id: 'input.ts', accountId: 'account', reviewId, findingId: 'input.ts', findingIdentity: 'a'.repeat(64),
            finding: { id: 'input.ts', title: 'Unchecked input', filePath: 'input.ts', severity: 'high', category: 'correctness',
              summary: 'Validate before reading.' }, workspace: { machineId: workspace.machineId, path: cwd },
            anchor: { kind: 'file', filePath: 'input.ts' }, snapshot: { kind: 'none', capturedAt: 1 }, body: 'Check the input.',
            bodyVersion: 1, edits: [], flags: {}, dispositions: {}, threadId: 'input.ts', transitions: [],
            author: { kind: 'user', userId: 'account' }, state: fixSent ? 'resolved' : 'open', reviewTriageStatus: 'accept',
            serverRevision: 1, createdAt: 1, updatedAt: 1,
          })],
          session: async () => {
            await commit('fix.ts', 'export const fixed = true;\n');
            fixSent = true;
            return 'Finished the fix attempt.';
          },
        });
        const ui = { surface: 'ui', serverId: 'home', authority: 'present_user', callerPermissionMode: 'default',
          defaultSessionId: 'origin', defaultSessionMachineId: workspace.machineId,
          externalActionTarget: { kind: 'session', sessionId: 'origin' } } as const;
        const saved = await h.executeAction('scm.diffSummary.capture', { sessionId: 'origin', cwd, source }, ui);
        expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true, result: { success: true, comparison: { endpoints: { before, after: head } } } });
        if (!saved.ok) throw new Error('Comparison capture failed');
        const comparison = ScmComparisonCaptureOutputSchema.parse(saved.result);
        if (!comparison.success) throw new Error('Comparison capture unavailable');

        if (checkout === 'at another commit') await commit('other.ts', 'export const other = true;\n');
        if (checkout === 'with uncommitted changes') await writeFile(join(cwd, 'local.ts'), 'export const local = true;\n');
        const start = await h.executeAction('review.start', {
          sessionId: 'origin', cwd, scope: 'changes', instructions: 'Review the pull request.', then: 'improve',
          comparisonId: comparison.comparison.id, ...(checkout === 'with only the comparison ID' ? {} : { source }),
          automaticFixRounds: 2, reviewers: [{ kind: 'engine', engineId: engine }],
        }, ui);
        if (checkout === 'at another commit' || checkout === 'with uncommitted changes') {
          expect(start).toMatchObject({ ok: false, errorCode: 'workspace_unavailable', effectAttempted: false });
          expect(h.readReviewTransportCounts().creates).toBe(0);
          return;
        }

        expect(start, JSON.stringify(start)).toMatchObject({ ok: true, result: { admission: 'created' } });
        if (!start.ok) throw new Error('Review admission failed');
        const { run, reviewRound } = start.result as { run: { id: string }; reviewRound: { reviewId: string } };
        reviewId = reviewRound.reviewId;
        const outcome = await h.runRetained(run.id);
        expect(outcome, JSON.stringify(h.store.list().filter(row => row.lifecycle !== 'completed'))).toMatchObject({ state: 'succeeded' });
        expect(fixSent).toBe(true);
        expect(captures).toContainEqual(expect.objectContaining({ source: { kind: 'workingTree', area: 'both', baseOid: before } }));
        const rounds = (await h.readReview(reviewId))?.rounds;
        expect(rounds).toEqual([
          expect.objectContaining({ ordinal: 1, state: 'completed', comparisonId: comparison.comparison.id }),
          expect.objectContaining({ ordinal: 2, state: 'completed', comparisonId: expect.any(String) }),
        ]);
        const corrected = await h.executeAction('scm.diffSummary.capture', {
          sessionId: 'origin', cwd, comparisonId: rounds?.[1]?.comparisonId,
        }, ui);
        expect(corrected).toMatchObject({ ok: true, result: { success: true, comparison: {
          source: { kind: 'workingTree', baseOid: before }, endpoints: { before },
          inventory: { files: expect.arrayContaining([expect.objectContaining({ path: 'input.ts' }), expect.objectContaining({ path: 'fix.ts' })]) },
        } } });
      })));
});
