import { agentTarget, engine, workspace, builtin, accepted, harness } from './builtins.composed.testkit';
import { registerTranscriptSecret, TRANSCRIPT_SECRET_REDACTED } from '@/api/session/client/transport/transcriptSecretRedaction';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { ScmComparisonCaptureOutputSchema } from '@happier-dev/protocol/scm/diffSummary';
import { ReviewRoundBindingV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import * as reviewComposition from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {
  it.each([
    { paths: ['src/api.ts'], url: 'https://ledger.example.test', skip: /no UI files/i },
    { paths: ['src/App.vue'], url: 'https://ledger.example.test', skip: undefined },
    { paths: ['src/api.ts', 'src/App.vue'], url: 'https://ledger.example.test', skip: undefined, signInMissing: true },
    { paths: ['src/App.vue'], url: undefined, skip: /no app address/i },
  ])('settles the habit after capturing $paths with address $url', async ({ paths, url, skip, signInMissing }) => {
    const prompts: string[] = [];
    const startCommand = 'pnpm dev --port 5173';
    const keyValue = 'fixture-ledger-key-that-must-be-masked';
    onTestFinished(registerTranscriptSecret(keyValue));
    const tester = { kind: 'model', launch: { executionTarget: { serverId: 'home', machineId: workspace.machineId },
      directory: { kind: 'path', path: workspace.directory }, agentTarget, permissionMode: 'yolo' } };
    const h = harness({
      reviewCounts: { total: 0, needsDecision: 0 },
      scmComparison: async capture => {
        const source = capture.source!;
        expect(source).toMatchObject({ kind: 'turnCheckpoint', sessionId: 'origin', turnId: 'turn-j5' });
        const id = 'c'.repeat(64);
        return ScmComparisonCaptureOutputSchema.parse({ success: true, comparison: { id, source,
          repository: { rootPath: capture.cwd }, endpoints: {}, inventory: { state: 'complete', reasons: [],
            files: paths.map(path => ({ path, changeKind: 'modified', binary: false, generated: false, lockfile: false,
              evidence: { state: 'available', unifiedDiff: '' }, occurrences: [] })) } },
          metadata: { source, sourceKey: id } });
      },
      freshSessionId: 'habit-tester',
      sessionInputEnqueue: async request => {
        prompts.push(request.text);
        return { status: 'accepted', localId: 'habit-tester-input' };
      },
      readTryItView: async () => ({ recordings: [], actions: [] }),
      session: id => {
        expect(id).toBe('step-2-reviewer-1');
        return { reviewOutcome: 'complete', summary: 'Tried the change', findings: [], questions: [], assumptions: [],
          tryIt: { scenarios: [{ scenarioId: 'app', title: 'App', steps: [
            { stepId: 'open', title: 'Open the app', targetId: 'laptop', requestIds: [],
              ...(signInMissing ? { verdict: 'could_not_do', reason: 'No usable sign-in' } : { verdict: 'passed' }) },
          ] }], notCovered: [], ...(!signInMissing ? {
            howToTry: `Started with ${startCommand}. Signed in with LEDGER_TEST_PASSWORD. Used key ${keyValue}.`,
          } : {}) } };
      },
    });
    const definition = reviewComposition.bindReviewWorkflowTurnScopeV1(builtin('review-and-converge'),
      { sessionId: 'origin', turnId: 'turn-j5' });
    const run = await h.runAccepted(await accepted(definition, {
      reviewers: [{ kind: 'engine', engineId: engine }], testers: [tester],
      tryIt: { ...(url ? { app: { url } } : {}), targets: [{ targetId: 'laptop', kind: 'browser' }] },
    }));
    expect(run, JSON.stringify(h.store.list())).toMatchObject({ state: 'succeeded' });
    const prepared = h.store.list().find(row => row.blockId === 'prepare')?.result as { reviewRound?: unknown } | undefined;
    const binding = ReviewRoundBindingV1Schema.parse(prepared?.reviewRound);
    const round = (await h.readReview(binding.reviewId))?.rounds[0];
    const reviewerIds = skip ? ['step-1-reviewer-1'] : ['step-1-reviewer-1', 'step-2-reviewer-1'];
    expect(round).toMatchObject({ state: 'completed', reviewerIds });
    expect(round?.reviewerOutcomes?.map(outcome => outcome.reviewerId).sort()).toEqual(reviewerIds);
    expect(prompts).toHaveLength(skip ? 0 : 1);
    if (skip) {
      expect(prepared).toMatchObject({ skippedReviewers: { 'step-2-reviewer-1': true } });
      expect(round?.summary).toMatch(skip);
    } else {
      expect(prompts[0]).toContain(url);
      expect(prompts[0]).toMatch(/nobody is waiting/i);
      const outcome = round?.reviewerOutcomes?.find(item => item.reviewerId === 'step-2-reviewer-1');
      if (signInMissing) {
        expect(outcome?.tryIt).not.toHaveProperty('howToTry');
      } else {
        expect(outcome?.tryIt?.howToTry).toEqual(
          `Started with ${startCommand}. Signed in with LEDGER_TEST_PASSWORD. Used key ${TRANSCRIPT_SECRET_REDACTED}.`,
        );
        expect(JSON.stringify(outcome?.tryIt)).not.toContain(keyValue);
      }
      expect(outcome?.tryIt?.steps).toMatchObject(signInMissing
        ? [{ verdict: 'could_not_do', reason: 'No usable sign-in' }]
        : [{ verdict: 'passed' }]);
    }
  });
});
