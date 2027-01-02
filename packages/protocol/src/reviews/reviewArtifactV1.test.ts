import { describe, expect, it } from 'vitest';
import { createReviewRecordPortV1, openReviewArtifactV1, projectReviewRoundQualityV1, REVIEW_ARTIFACT_KIND_V1, ReviewArtifactBodyV1Schema, ReviewRoundComparisonCaptureV1Schema, type ReviewArtifactV1, type ReviewArtifactTransportV1 } from './reviewArtifactV1.js';
import { buildScmComparisonIdentity } from '../scm/comparison.js';
import { projectReviewResultEvidenceV1 } from './reviewListV1.js';
import { presentReviewRoundQualityV1 } from './reviewQualityPresentationV1.js';
import { ReviewReviewerOutcomeV1Schema } from './reviewPublicationEvidence.js';
import { ArtifactJsonCreateHttpInputV1Schema } from '../artifacts/artifactMutationHttpV1.js';
import { createActionExecuteFailureError } from '../actions/actionExecutionResult.js';
import { REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1 } from '../actions/actionIds.js';
import { dispatchReviewBeforeAfterV1 } from '../actions/executor/review/beforeAfter.js';

function fixture() {
  let row: Awaited<ReturnType<ReviewArtifactTransportV1['read']>> = null;
  let writes = 0;
  const transport: ReviewArtifactTransportV1 = {
    read: async () => row,
    create: async input => {
      writes++;
      row = { ...input, revision: { headerVersion: 1, bodyVersion: 1 } };
      return row;
    },
    update: async input => {
      if (!row || input.expectedRevision.bodyVersion !== row.revision.bodyVersion) return { ok: false, errorCode: 'version_mismatch' };
      writes++;
      row = { ...row, header: input.header, body: input.body,
        revision: { headerVersion: row.revision.headerVersion + 1, bodyVersion: row.revision.bodyVersion + 1 } };
      return { ok: true, revision: row.revision };
    },
  };
  return { records: createReviewRecordPortV1(transport), transport, writes: () => writes };
}

describe('durable Review rounds', () => {
  it('preserves the Review opener refusal before a comparison starts any effects', async () => {
    const f = fixture();
    const failureCause = { phase: 'artifacts.read', errorClass: 'Error', errorCode: 'artifact_encryption_material_unavailable',
      httpStatus: 409, nativeErrorReason: 'recipient_key_unavailable' } as const;
    const refusal = { ok: false, errorCode: 'artifact_encryption_material_unavailable',
      error: 'artifact_encryption_material_unavailable', failureCause } as const;
    f.transport.read = async () => { throw createActionExecuteFailureError(refusal); };
    const result = await dispatchReviewBeforeAfterV1(REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1,
      { reviewId: 'shared-review', roundOrdinal: 1, reviewerId: 'tester', baseUrl: 'http://base.test/' },
      { reviewRecords: () => f.records }, {}, async () => { throw new Error('Review read should precede child execution'); });
    expect(result).toMatchObject({ ok: false, errorCode: refusal.errorCode, failureCause, effectAttempted: false });
    expect(f.writes()).toBe(0);
  });

  it('admits a comparison only for editors and keeps its link on the addressed tester', async () => {
    const f = fixture();
    const address = { reviewId: 'comparison-review', roundOrdinal: 1, reviewerId: 'tester' };
    const tryIt = { v: 1, targets: [], scenarios: [], steps: [], recordings: [], notCovered: [] };
    const header = { kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: address.reviewId, title: 'Review' };
    const body = JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2,
      reviewerIds: ['tester'], runs: [], reviewerOutcomes: [{ reviewerId: 'tester', outcome: 'completed', tryIt }],
    }] });
    await f.records.start({ reviewId: address.reviewId, title: 'Review', subjectKind: 'repository',
      sourceKind: 'direct', reviewerIds: ['tester'], startedAt: 1, initialState: 'completed' });
    const row = (await f.transport.read(address.reviewId))!;
    await f.transport.update({ artifactId: address.reviewId, header, body, expectedRevision: row.revision });
    const read = f.transport.read;
    let access: 'view' | 'edit' = 'view';
    f.transport.read = async id => { const row = await read(id); return row && { ...row, access }; };
    const comparison = { runId: 'base-run', baseUrl: 'http://base.test/' };
    let starts = 0;
    const start = async () => {
      starts++;
      return { ok: true as const, comparison: { ...comparison, baseUrl: 'http://base.test/?private=query#fragment' } };
    };
    await expect(f.records.startTryItComparison(address, start)).rejects.toMatchObject({ code: 'artifact_view_only' });
    expect(starts).toBe(0);
    access = 'edit';
    expect(await f.records.startTryItComparison(address, start)).toEqual({ ok: true, comparison });
    expect((await createReviewRecordPortV1(f.transport).read(address.reviewId))?.rounds[0]?.reviewerOutcomes?.[0]?.tryIt)
      .toEqual({ ...tryIt, comparison });
    expect((await f.transport.read(address.reviewId))?.body).not.toContain('private=query');
    expect(starts).toBe(1);
  });

  it('reopens a persisted reviewer summary written before extensions were added', () => {
    const artifactId = 'legacy-review';
    const legacySummary = {
      reviewerId: 'original-reviewer',
      runRef: { runId: 'original-run', callId: 'original-call', backendId: 'roborev' },
      overviewMarkdown: 'Checked the captured change.',
      questions: [{ id: 'q1', text: 'Which callers use this change?', status: 'answered' }],
      assumptions: [{ id: 'a1', text: 'The captured base is authoritative.' }],
    };
    const artifact = openReviewArtifactV1({
      artifactId,
      header: { kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: artifactId, title: 'Legacy Review' },
      body: JSON.stringify({ v: 1, rounds: [{
        ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2,
        reviewerIds: [legacySummary.reviewerId], runs: [], reviewerQuestionSummaries: [legacySummary],
      }] }),
    });
    expect(artifact.rounds[0]?.reviewerQuestionSummaries).toStrictEqual([legacySummary]);
  });

  it('opens a stored Review whose header has a field from a newer version', () => {
    const artifactId = '14a4d33e-bb33-4d50-a24b-6fd4f7fb21c2';
    const artifact = openReviewArtifactV1({ artifactId, body: JSON.stringify({ v: 1, rounds: [] }),
      header: { kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: artifactId, title: 'Review', addedLater: { value: 1 } } });
    expect(artifact).toEqual({ kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: artifactId, title: 'Review', rounds: [] });
  });

  it.each([{ kind: 'branch', base: 'main', head: 'feature' }, { kind: 'commit', commit: 'abc123' }] as const)(
    'persists a cold $kind subject from the creation capture across later rounds', async source => {
      const f = fixture();
      const comparisonId = 'a'.repeat(64);
      const start = { reviewId: 'captured-subject', title: 'Review', subjectKind: 'comparison' as const,
        sourceKind: 'direct' as const, reviewerIds: [], startedAt: 1, initialState: 'completed' as const };
      await f.records.start({ ...start, comparisonId, comparisonCapture: {
        target: { kind: 'machine', machineId: 'source-machine' },
        input: { cwd: '/checkout', source, comparisonId },
      } });
      await f.records.start({ ...start, newRound: true, startedAt: 2 });
      expect((await f.transport.read(start.reviewId))?.header).toMatchObject({ comparisonSubjectKind: source.kind });
      expect(await f.records.read(start.reviewId)).toMatchObject({ comparisonSubjectKind: source.kind });
    },
  );
  it.each(['completed', 'cancelled'] as const)('retains the admitted workflow when a replay immediately settles as %s', async outcome => {
    const f = fixture();
    const input = { reviewId: 'replay-review', title: 'Review', subjectKind: 'repository' as const,
      sourceKind: 'direct' as const, reviewerIds: [], startedAt: 1 };
    const initial = await f.records.start({ ...input, workflowRunId: 'first-workflow' });
    await f.records.settle({ ...initial.reviewRound, outcome: 'completed', finishedAt: 2, runs: [] });
    const replay = await f.records.start({ ...input, startedAt: 3, newRound: true, workflowRunId: 'replay-workflow' });
    await f.records.settle({ ...replay.reviewRound, outcome, finishedAt: 4, runs: [] });
    expect((await f.records.read(input.reviewId))?.rounds).toMatchObject([
      { ordinal: 1, state: 'completed', runs: [{ kind: 'workflow', runId: 'first-workflow' }] },
      { ordinal: 2, state: outcome, runs: [{ kind: 'workflow', runId: 'replay-workflow' }] },
    ]);
  });

  it('keeps implementation runs on the Review without replacing its round Workflow', async () => {
    const f = fixture();
    const input = { reviewId: 'implemented-review', title: 'Review', subjectKind: 'repository' as const,
      sourceKind: 'direct' as const, reviewerIds: [], startedAt: 1, workflowRunId: 'review-workflow' };
    await f.records.start(input);
    await f.records.linkImplementationRun(input.reviewId, 'implementation');
    await f.records.linkImplementationRun(input.reviewId, 'implementation');
    expect(await f.records.read(input.reviewId)).toMatchObject({
      implementationRunIds: ['implementation'],
      rounds: [{ runs: [{ kind: 'workflow', runId: 'review-workflow' }] }],
    });
    expect(f.writes()).toBe(2);
    await f.records.start({ ...input, newRound: true, startedAt: 3, workflowRunId: 'second-round' });
    expect(await f.records.read(input.reviewId)).toMatchObject({
      implementationRunIds: ['implementation'],
      rounds: [{ runs: [{ runId: 'review-workflow' }] }, { runs: [{ runId: 'second-round' }] }],
    });
  });

  it('retries an implementation link against the Review that won the revision race', async () => {
    const f = fixture();
    const input = { reviewId: 'racing-link', title: 'Review', subjectKind: 'repository' as const,
      sourceKind: 'direct' as const, reviewerIds: [], startedAt: 1 };
    await f.records.start(input);
    const update = f.transport.update;
    let raced = false;
    f.transport.update = async change => {
      if (!raced) {
        raced = true;
        await f.records.linkImplementationRun(input.reviewId, 'competing-implementation');
      }
      return update(change);
    };
    await f.records.linkImplementationRun(input.reviewId, 'implementation');
    expect((await f.records.read(input.reviewId))?.implementationRunIds).toEqual([
      'competing-implementation', 'implementation',
    ]);
  });

  it('links the committed Workflow using the start revision without reading the Review again', async () => {
    const f = fixture();
    const input = { reviewId: 'linked-review', title: 'Review', subjectKind: 'repository' as const,
      sourceKind: 'direct' as const, reviewerIds: ['one'], startedAt: 1 };
    const { reviewRound, updateHandle } = await f.records.start(input);
    f.transport.read = async () => { throw new Error('Linkage must reuse the start result'); };
    await f.records.linkWorkflowRun({ ...input, ...reviewRound, workflowRunId: 'workflow', updateHandle });
    expect(f.writes()).toBe(2);
  });
  it('links the original Workflow when the first round has already settled', async () => {
    const f = fixture();
    const updates: Array<Parameters<ReviewArtifactTransportV1['update']>[0]> = [];
    const update = f.transport.update;
    f.transport.update = async input => {
      const result = await update(input);
      if (result.ok) updates.push(input);
      return result;
    };
    const input = { reviewId: 'quick-review', title: 'Review', subjectKind: 'repository' as const,
      sourceKind: 'direct' as const, reviewerIds: [], startedAt: 1, roundWorkflowRunId: 'workflow' };
    const { reviewRound, updateHandle } = await f.records.start(input);
    await f.records.settle({ ...reviewRound, outcome: 'completed', finishedAt: 2, runs: [] });
    const settled = await f.transport.read(input.reviewId);
    await f.records.linkWorkflowRun({ ...input, ...reviewRound, workflowRunId: 'workflow', updateHandle });
    expect(updates.at(-1)).toMatchObject({ expectedRevision: settled?.revision, body: settled?.body,
      reviewMetadata: { workflowRunId: 'workflow', currentRoundOrdinal: reviewRound.roundOrdinal } });
    expect((await f.records.read(input.reviewId))?.rounds[0]).toMatchObject({
      state: 'completed', finishedAt: 2, runs: [{ kind: 'workflow', runId: 'workflow' }],
    });
  });
  it('settles when the receipt link wins the Artifact revision race', async () => {
    const f = fixture();
    const input = { reviewId: 'running-review', title: 'Review', subjectKind: 'repository' as const,
      sourceKind: 'direct' as const, reviewerIds: ['one'], startedAt: 1 };
    const { reviewRound, updateHandle } = await f.records.start(input);
    const run = { kind: 'execution' as const, runId: 'actual-run', machineId: 'review-machine', sessionId: 'review-session' };
    const update = f.transport.update;
    f.transport.update = async patch => {
      f.transport.update = update;
      // The creator commits the Start receipt while the terminal writer holds revision one.
      await f.records.linkExecutionRun({ ...reviewRound, run, updateHandle });
      return update(patch);
    };
    await f.records.settle({ ...reviewRound, outcome: 'completed', finishedAt: 3, runs: [run],
      reviewerOutcomes: [{ key: 'one', runId: run.runId, outcome: 'completed', materialization: { kind: 'complete' } }] });
    expect((await f.records.read(input.reviewId))?.rounds[0]).toMatchObject({
      state: 'completed', finishedAt: 3, runs: [run], reviewerOutcomes: [{ runId: run.runId, outcome: 'completed' }],
    });
  });
  it.each([{ sameRun: true }, { sameRun: false }])(
    'accepts a concurrent terminal incumbent only for the already-linked Run (same Run: $sameRun)', async ({ sameRun }) => {
      const f = fixture();
      const { reviewRound, updateHandle } = await f.records.start({ reviewId: 'running-review', title: 'Review',
        subjectKind: 'repository', sourceKind: 'direct', reviewerIds: ['one'], startedAt: 1 });
      const run = { kind: 'execution' as const, runId: 'attached-run', machineId: 'review-machine', sessionId: 'review-session' };
      await f.records.linkExecutionRun({ ...reviewRound, run, updateHandle });
      const incumbent = sameRun ? run : { ...run, sessionId: 'different-session' };
      const read = f.transport.read;
      let settlementReads = 0;
      f.transport.read = (...args) => {
        settlementReads += 1;
        return read(...args);
      };
      const update = f.transport.update;
      let updates = 0;
      const conflicts: string[] = [];
      f.transport.update = async patch => {
        if (++updates === 1) {
          // Both writers reach the persistence boundary with the same already-linked revision.
          await f.records.settle({ ...reviewRound, outcome: 'completed', finishedAt: 3, runs: [incumbent],
            reviewerOutcomes: [{ key: 'one', runId: incumbent.runId, outcome: 'completed', materialization: { kind: 'complete' } }] });
        }
        const result = await update(patch);
        if (!result.ok) conflicts.push(result.errorCode);
        return result;
      };
      const stale = await f.records.settle({ ...reviewRound, outcome: 'failed', finishedAt: 4, runs: [run] })
        .then(round => ({ round }), (error: unknown) => ({ errorCode: error instanceof Error && 'code' in error ? error.code : null }));
      f.transport.read = read;
      const persisted = (await f.records.read(reviewRound.reviewId))?.rounds[0];
      expect(persisted).toMatchObject({ state: 'completed', finishedAt: 3, runs: [incumbent] });
      expect(conflicts).toEqual(['version_mismatch']);
      expect(updates).toBe(2);
      expect(stale).toEqual(sameRun ? { round: persisted } : { errorCode: 'version_mismatch' });
      expect(settlementReads).toBeLessThanOrEqual(3);
    });
  it.each([
    { caseName: 'same Run, Machine and Session', matches: true, candidate: (run: { kind: 'execution'; runId: string; machineId: string; sessionId: string }) => run },
    { caseName: 'different Run', matches: false, candidate: (run: { kind: 'execution'; runId: string; machineId: string; sessionId: string }) => ({ ...run, runId: 'different-run' }) },
    { caseName: 'different Machine', matches: false, candidate: (run: { kind: 'execution'; runId: string; machineId: string; sessionId: string }) => ({ ...run, machineId: 'different-machine' }) },
    { caseName: 'different Session', matches: false, candidate: (run: { kind: 'execution'; runId: string; machineId: string; sessionId: string }) => ({ ...run, sessionId: 'different-session' }) },
  ])('accepts a fresh terminal incumbent only for the already-linked $caseName', async ({ matches, candidate }) => {
    const f = fixture();
    const { reviewRound, updateHandle } = await f.records.start({ reviewId: 'terminal-review', title: 'Review',
      subjectKind: 'repository', sourceKind: 'direct', reviewerIds: [], startedAt: 1 });
    const run = { kind: 'execution' as const, runId: 'linked-run', machineId: 'review-machine', sessionId: 'review-session' };
    await f.records.linkExecutionRun({ ...reviewRound, run, updateHandle });
    await f.records.settle({ ...reviewRound, outcome: 'completed', finishedAt: 3, runs: [run] });
    const persisted = (await f.records.read(reviewRound.reviewId))?.rounds[0];
    const writesBeforeRetry = f.writes();

    const retry = await f.records.settle({ ...reviewRound, outcome: 'failed', finishedAt: 4, runs: [candidate(run)] })
      .then(round => ({ round }), (error: unknown) => ({ errorCode: error instanceof Error && 'code' in error ? error.code : null }));

    expect(retry).toEqual(matches ? { round: persisted } : { errorCode: 'version_mismatch' });
    expect(f.writes()).toBe(writesBeforeRetry);
  });
  it('creates a completed person-only round in one write accepted by the Artifact request contract', async () => {
    const f = fixture();
    const create = f.transport.create;
    f.transport.create = async input => {
      const request = ArtifactJsonCreateHttpInputV1Schema.parse({ id: input.artifactId,
        header: JSON.stringify(input.header), body: input.body, dataEncryptionKey: '', reviewMetadata: input.reviewMetadata });
      expect(request.reviewMetadata).toMatchObject({ state: 'completed', startedAt: 1, finishedAt: 1 });
      return create(input);
    };
    const { reviewRound } = await f.records.start({ reviewId: 'd71dfd69-e2d9-4f92-8453-d4fd74f8f2b1', title: 'Review', subjectKind: 'repository',
      sourceKind: 'direct', reviewerIds: [], startedAt: 1, initialState: 'completed' });
    expect((await f.records.read(reviewRound.reviewId))?.rounds).toMatchObject([
      { ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 1, runs: [] },
    ]);
    expect(f.writes()).toBe(1);
  });
  it.each([undefined, 'owning-workflow'])('corrects failed initial admission only with its original revision (Workflow: %s)', async workflowRunId => {
    const f = fixture();
    const input = { reviewId: 'initial-admission', title: 'Review', subjectKind: 'repository' as const,
      sourceKind: 'direct' as const, reviewerIds: [], startedAt: 1, initialState: 'completed' as const, workflowRunId };
    const { reviewRound, updateHandle } = await f.records.start(input);
    expect(await f.records.settle({ ...reviewRound, outcome: 'failed', finishedAt: 2, runs: [] }))
      .toMatchObject({ state: 'completed' });
    expect(await f.records.settle({ ...reviewRound, updateHandle, outcome: 'failed', finishedAt: 2, runs: [] }))
      .toMatchObject({ state: 'failed' });
    await expect(f.records.settle({ ...reviewRound, updateHandle, outcome: 'cancelled', finishedAt: 3, runs: [] }))
      .rejects.toMatchObject({ code: 'version_mismatch' });
    expect((await f.records.read(reviewRound.reviewId))?.rounds[0]).toMatchObject({ state: 'failed',
      runs: workflowRunId ? [{ kind: 'workflow', runId: workflowRunId }] : [],
    });
  });
  it('creates a fresh Review without a preliminary read and reads only a create conflict for replay', async () => {
    const f = fixture();
    const read = f.transport.read;
    const create = f.transport.create;
    let reads = 0;
    f.transport.read = async (...args) => { reads++; return read(...args); };
    f.transport.create = async input => {
      if (await read(input.artifactId)) throw Object.assign(new Error('conflict'), { code: 'conflict' });
      return create(input);
    };
    const input = { reviewId: 'fresh-review', title: 'Review', subjectKind: 'repository' as const,
      sourceKind: 'direct' as const, reviewerIds: [], startedAt: 1 };
    expect((await f.records.start(input)).reviewRound).toEqual({ reviewId: input.reviewId, roundOrdinal: 1 });
    expect(reads).toBe(0);
    expect((await f.records.start(input)).reviewRound).toEqual({ reviewId: input.reviewId, roundOrdinal: 1 });
    expect(reads).toBe(1);
    expect(f.writes()).toBe(1);
    f.transport.create = async () => { throw Object.assign(new Error('refused'), { code: 'permission_denied' }); };
    await expect(f.records.start({ ...input, reviewId: 'refused' })).rejects.toMatchObject({ code: 'permission_denied' });
    expect(reads).toBe(1);
  });
  it('updates through one admitted operation when the Artifact transport supplies it', async () => {
    const f = fixture();
    const input = { reviewId: 'scoped-review', title: 'Review', subjectKind: 'repository' as const,
      sourceKind: 'direct' as const, reviewerIds: [], startedAt: 1 };
    const { reviewRound: binding } = await f.records.start(input);
    const read = f.transport.read;
    const update = f.transport.update;
    f.transport.withUpdate = async (artifactId, operation, options) => operation(await read(artifactId, options), update);
    f.transport.read = async () => { throw new Error('Mutation bypassed its admitted operation'); };
    expect(await f.records.settle({ ...binding, outcome: 'completed', finishedAt: 2, runs: [] }))
      .toMatchObject({ ordinal: 1, state: 'completed' });
    const next = await f.records.start({ ...input, startedAt: 3, newRound: true });
    expect(next.reviewRound).toMatchObject({ roundOrdinal: 2 });
    await f.records.linkWorkflowRun({ ...input, ...next.reviewRound, workflowRunId: 'workflow', updateHandle: next.updateHandle });
    expect(await read(input.reviewId)).toMatchObject({ body: expect.stringContaining('"ordinal":2') });
  });
  it('keeps successful same-id create incumbents as the binding and subsequent link basis', async () => {
    const f = fixture();
    const input = { reviewId: 'incumbent-review', title: 'Retained', subjectKind: 'repository' as const,
      sourceKind: 'direct' as const, reviewerIds: [], startedAt: 1 };
    await f.records.start(input);
    await f.records.start({ ...input, startedAt: 2, newRound: true });
    const incumbent = await f.transport.read(input.reviewId);
    if (!incumbent) throw new Error('missing incumbent fixture');
    f.transport.create = async () => incumbent;
    const replay = await f.records.start({ ...input, title: 'Replacement', startedAt: 3 });
    expect(replay.reviewRound.roundOrdinal).toBe(2);
    await f.records.linkWorkflowRun({ ...input, ...replay.reviewRound, workflowRunId: 'workflow', updateHandle: replay.updateHandle });
    expect(await f.transport.read(input.reviewId)).toMatchObject({ header: incumbent.header, body: incumbent.body });
  });

  it('keeps the original requester through settlement and a new round started by its custodian, while older records stay unknown', async () => {
    const f = fixture();
    const start = { reviewId: 'requester-review', title: 'Working tree changes', subjectKind: 'comparison' as const,
      sourceKind: 'direct' as const, reviewerIds: [], startedAt: 1 };
    const requestedBy = { actorKind: 'person' as const, accountId: 'd71dfd69-e2d9-4f92-8453-d4fd74f8f2b1' };
    const { reviewRound: first } = await f.records.start({ ...start, requestedBy });
    await f.records.settle({ ...first, outcome: 'completed', finishedAt: 2, runs: [] });
    await f.records.start({ ...start, startedAt: 3, newRound: true,
      requestedBy: { actorKind: 'person', accountId: '5e3a0581-6f3d-4e73-bf40-383db0be6c3e' } });
    expect(await f.records.read(start.reviewId)).toMatchObject({ requestedBy, rounds: [
      { ordinal: 1, state: 'completed' }, { ordinal: 2, state: 'running' },
    ] });
    const historical = fixture();
    await historical.records.start(start);
    await historical.records.start({ ...start, startedAt: 3, newRound: true, requestedBy });
    expect(await historical.records.read(start.reviewId)).not.toHaveProperty('requestedBy');
  });
  it('retains admitted reviewer identities across a selected retry without copying omitted reviewers', async () => {
    const f = fixture();
    const start = { reviewId: 'named-session-review', title: 'Review', subjectKind: 'repository' as const,
      sourceKind: 'workflow' as const, reviewerIds: ['reviewer-1', 'reviewer-2'], startedAt: 1 };
    await f.records.start({ ...start, reviewerDisplayNames: { 'reviewer-1': 'Security double-check', 'reviewer-2': 'Claude' },
      reviewerAgentIds: { 'reviewer-1': 'review.plugin/reviewer', 'reviewer-2': 'happier.agent.claude/claude' } });
    const { reviewRound: retry } = await f.records.start({ ...start, reviewerIds: ['reviewer-1'], startedAt: 2, newRound: true });
    await f.records.settle({ ...retry, outcome: 'cancelled', finishedAt: 3, runs: [] });
    const round = (await f.records.read(start.reviewId))?.rounds[1];
    expect(round?.reviewerDisplayNames).toEqual({ 'reviewer-1': 'Security double-check' });
    expect(round?.reviewerAgentIds).toEqual({ 'reviewer-1': 'review.plugin/reviewer' });
    expect(round?.reviewerOutcomes).toEqual([{ reviewerId: 'reviewer-1', displayName: 'Security double-check', agentId: 'review.plugin/reviewer', outcome: 'cancelled' }]);
    await f.records.start({ ...start, startedAt: 4, newRound: true, reviewerDisplayNames: { 'reviewer-1': 'Renamed reviewer' },
      reviewerAgentIds: { 'reviewer-1': 'other.plugin/reviewer' } });
    expect((await f.records.read(start.reviewId))?.rounds[2]?.reviewerDisplayNames)
      .toEqual({ 'reviewer-1': 'Renamed reviewer', 'reviewer-2': 'Claude' });
    expect((await f.records.read(start.reviewId))?.rounds[2]?.reviewerAgentIds)
      .toEqual({ 'reviewer-1': 'other.plugin/reviewer', 'reviewer-2': 'happier.agent.claude/claude' });
  });
  it.each(['execution', 'workflow'] as const)('takes the result of a %s Run whose start had counted as failed', async kind => {
    const f = fixture();
    const start = { reviewId: 'late-run-review', title: 'Review', subjectKind: 'repository' as const, sourceKind: 'direct' as const,
      reviewerIds: ['one'], startedAt: 1, ...(kind === 'workflow' ? { roundWorkflowRunId: 'late-run' } : {}) };
    const { reviewRound } = await f.records.start(start);
    await f.records.settle({ ...reviewRound, outcome: 'failed', finishedAt: 2, runs: [],
      reviewerOutcomes: [{ key: 'one', outcome: 'launch_failed', errorCode: 'no_answer' }] });
    const late = { ...reviewRound, outcome: 'completed' as const, finishedAt: 5,
      runs: [kind === 'workflow' ? { kind, runId: 'late-run' } : { kind, runId: 'late-run', machineId: 'machine' }],
      reviewerOutcomes: [{ key: 'one', runId: 'late-run', outcome: 'completed' as const, reviewOutcome: 'complete' as const,
        materialization: { kind: 'complete' as const } }] };
    await f.records.settle(late);
    expect((await f.records.read(start.reviewId))?.rounds).toMatchObject([{ state: 'completed', finishedAt: 5, runs: [{ runId: 'late-run' }] }]);
    // What a Run brought stands.
    await f.records.settle({ ...late, outcome: 'failed', finishedAt: 6, reviewerOutcomes: [{ key: 'one', runId: 'late-run', outcome: 'failed' }] });
    expect((await f.records.read(start.reviewId))?.rounds[0]).toMatchObject({ state: 'completed', finishedAt: 5 });
  });
  it('drops the name of a reviewer another engine replaced', async () => {
    const f = fixture();
    const start = { reviewId: 'changed-reviewer-review', title: 'Review', subjectKind: 'repository' as const,
      sourceKind: 'workflow' as const, reviewerIds: ['reviewer-1', 'reviewer-2'], startedAt: 1 };
    const { reviewRound } = await f.records.start({ ...start, reviewerDisplayNames: { 'reviewer-1': 'Fix the sign-in', 'reviewer-2': 'Claude' },
      reviewerAgentIds: { 'reviewer-1': 'happier.agent.claude/claude', 'reviewer-2': 'happier.agent.claude/claude' },
      reviewerEngineIds: { 'reviewer-2': 'claude' } });
    await f.records.settle({ ...reviewRound, outcome: 'cancelled', finishedAt: 2, runs: [] });
    // The Session's place goes to Claude itself, Claude's place to a tool that is no Agent.
    await f.records.start({ ...start, startedAt: 3, newRound: true, reviewerAgentIds: { 'reviewer-1': 'happier.agent.claude/claude' },
      reviewerEngineIds: { 'reviewer-1': 'claude', 'reviewer-2': 'coderabbit' } });
    const round = (await f.records.read(start.reviewId))?.rounds[1];
    expect(round?.reviewerDisplayNames).toBeUndefined();
    expect(round?.reviewerAgentIds).toEqual({ 'reviewer-1': 'happier.agent.claude/claude' });
  });
  it('retains the pinned capture address for each round independently of execution history', async () => {
    const f = fixture();
    const comparisonCapture = { target: { kind: 'machine' as const, machineId: 'source-machine' }, input: {
      cwd: '/original/worktree', sessionId: 'capture-namespace', source: { kind: 'workingTree' as const }, comparisonId: 'a'.repeat(64),
    } };
    const { comparisonId: _pin, ...unboundCapture } = comparisonCapture.input;
    expect(ReviewRoundComparisonCaptureV1Schema.safeParse({ ...comparisonCapture, input: unboundCapture }).success).toBe(false);
    expect(ReviewRoundComparisonCaptureV1Schema.safeParse({ ...comparisonCapture,
      input: { ...comparisonCapture.input, projection: { kind: 'index' } } }).success).toBe(false);
    const start = { reviewId: 'captured-review', title: 'Review', subjectKind: 'comparison' as const,
      sourceKind: 'workflow' as const, reviewerIds: [], startedAt: 1,
      comparisonId: comparisonCapture.input.comparisonId, comparisonCapture };
    const { reviewRound: binding } = await f.records.start(start);
    await f.records.settle({ ...binding, outcome: 'completed', finishedAt: 2, runs: [] });
    const nextCapture = { ...comparisonCapture, input: { ...comparisonCapture.input, comparisonId: 'b'.repeat(64) } };
    await f.records.start({ ...start, startedAt: 3, newRound: true, comparisonId: nextCapture.input.comparisonId,
      comparisonCapture: nextCapture });
    expect((await f.records.read(start.reviewId))?.rounds).toMatchObject([
      { ordinal: 1, comparisonId: comparisonCapture.input.comparisonId, comparisonCapture },
      { ordinal: 2, comparisonId: nextCapture.input.comparisonId, comparisonCapture: nextCapture },
    ]);
  });
  it.each(['start', 'settle'] as const)('surfaces the Artifact CAS conflict during %s without silently retrying', async operation => {
    const f = fixture();
    const input = { reviewId: 'review-cas', title: 'Review', subjectKind: 'comparison' as const,
      sourceKind: 'direct' as const, reviewerIds: ['one'], startedAt: 1 };
    const { reviewRound: binding } = await f.records.start(input);
    const update = f.transport.update;
    let attempts = 0;
    // The Artifact transport is the persistence boundary. A second attempt could succeed,
    // but a new round must remain a visible conflict rather than choosing another ordinal.
    f.transport.update = async request => ++attempts === 1 ? { ok: false, errorCode: 'version_mismatch' } : update(request);
    await expect(operation === 'start' ? f.records.start({ ...input, newRound: true })
      : f.records.settle({ ...binding, outcome: 'completed', finishedAt: 2, runs: [] }))
      .rejects.toMatchObject({ code: 'version_mismatch' });
    expect(attempts).toBe(1);
    expect((await f.records.read(binding.reviewId))?.rounds).toHaveLength(1);
    expect((await f.records.read(binding.reviewId))?.rounds[0]?.state).toBe('running');
  });

  it('uses Artifact failures for an absent resource or an invalid round', async () => {
    const f = fixture();
    await expect(f.records.start({ reviewId: 'missing', title: 'Review', subjectKind: 'repository',
      sourceKind: 'direct', reviewerIds: ['one'], startedAt: 1, newRound: true }))
      .rejects.toMatchObject({ code: 'artifact_not_found' });
    expect(f.writes()).toBe(0);
    const settlement = { reviewId: 'missing', roundOrdinal: 1, outcome: 'completed' as const, finishedAt: 2, runs: [] };
    await expect(f.records.settle(settlement)).rejects.toMatchObject({ code: 'artifact_not_found' });
    await f.records.start({ reviewId: 'present', title: 'Review', subjectKind: 'comparison', sourceKind: 'direct',
      reviewerIds: [], startedAt: 1 });
    await expect(f.records.settle({ ...settlement, reviewId: 'present', roundOrdinal: 2 }))
      .rejects.toMatchObject({ code: 'invalid-params' });
  });

  it.each([
    { name: 'complete empty output', expected: ['one'], outcomes: [{ key: 'one', outcome: 'completed', materialization: { kind: 'complete' } }], state: 'completed' },
    { name: 'failed empty output', expected: ['one'], outcomes: [{ key: 'one', outcome: 'failed' }], state: 'failed' },
    { name: 'missing reviewer', expected: ['one', 'two'], outcomes: [{ key: 'one', outcome: 'completed', materialization: { kind: 'complete' } }], state: 'partial' },
    { name: 'missing all results', expected: ['one'], outcomes: [], state: 'failed' },
    { name: 'partial publication', expected: ['one'], outcomes: [{ key: 'one', outcome: 'completed', materialization: { kind: 'partial', errorCode: 'write_failed' } }], state: 'partial' },
    { name: 'missing publication', expected: ['one'], outcomes: [{ key: 'one', outcome: 'completed' }], state: 'failed' },
    { name: 'partial reviewer output', expected: ['one'], outcomes: [{ key: 'one', outcome: 'completed', reviewOutcome: 'partial', materialization: { kind: 'complete' } }], state: 'partial' },
    { name: 'human-only round', expected: [], outcomes: [], state: 'completed' },
  ])('settles $name from the admitted roster and host evidence', async ({ expected, outcomes, state }) => {
    const f = fixture();
    const { reviewRound: binding } = await f.records.start({ reviewId: 'review-coverage', title: 'Review', subjectKind: 'repository',
      sourceKind: 'workflow', reviewerIds: expected, startedAt: 10 });
    await f.records.settle({ ...binding, outcome: 'completed', finishedAt: 20,
      reviewerOutcomes: outcomes.map(outcome => ReviewReviewerOutcomeV1Schema.parse(outcome)), runs: [{ kind: 'workflow', runId: 'workflow-run' }] });
    expect((await f.records.read(binding.reviewId))?.rounds[0]?.state).toBe(state);
    expect(f.writes()).toBe(2);
  });

  it('does not let a claimed completion bypass missing host receipts', async () => {
    const f = fixture();
    const { reviewRound: binding } = await f.records.start({ reviewId: 'review-no-receipts', title: 'Review', subjectKind: 'repository',
      sourceKind: 'workflow', reviewerIds: ['one'], startedAt: 10 });
    await f.records.settle({ ...binding, outcome: 'completed', finishedAt: 20, runs: [] });
    expect((await f.records.read(binding.reviewId))?.rounds[0]?.state).toBe('failed');
  });

  it.each(['failed', 'cancelled'] as const)('preserves completed reviewer evidence when the Workflow is %s', async outcome => {
    const f = fixture();
    const { reviewRound: binding } = await f.records.start({ reviewId: 'stopped-workflow', title: 'Review', subjectKind: 'repository',
      sourceKind: 'workflow', reviewerIds: ['finished', 'refused'], startedAt: 10 });
    const round = await f.records.settle({ ...binding, outcome, finishedAt: 20, runs: [], reviewerOutcomes: [
      { key: 'finished', outcome: 'completed', reviewOutcome: 'complete', materialization: { kind: 'complete' },
        quality: { score: 4, rationale: 'Reviewed successfully.' } },
      { key: 'refused', outcome: 'launch_failed', errorCode: 'agent_isolation_unavailable' },
    ] });
    expect(round.state).toBe('partial');
    expect(round.reviewerOutcomes).toMatchObject([{ reviewerId: 'finished', outcome: 'completed' },
      { reviewerId: 'refused', outcome: 'failed', reason: { run: 'launch_failed', errorCode: 'agent_isolation_unavailable' } }]);
    expect(round.reviewerQuality).toMatchObject([{ reviewerId: 'finished', score: 4 }]);
    expect(projectReviewRoundQualityV1(round, 'median')).toBeNull();
    await f.records.settle({ ...binding, outcome: 'failed', finishedAt: 30, runs: [] });
    expect((await f.records.read(binding.reviewId))?.rounds[0]).toEqual(round);
  });

  it('keeps the worst quality and one summary for a tester at two sizes', async () => {
    const f = fixture();
    const { reviewRound } = await f.records.start({ reviewId: 'split-quality', title: 'Review', subjectKind: 'repository',
      sourceKind: 'workflow', reviewerIds: ['qa'], startedAt: 1 });
    const round = await f.records.settle({ ...reviewRound, outcome: 'completed', finishedAt: 2, runs: [], reviewerOutcomes: [
      { key: 'qa', targetId: 'phone', outcome: 'completed', quality: { score: 2, rationale: 'Phone has regressions.' },
        questionSummary: { runRef: { runId: 'split-run', callId: 'phone', backendId: 'codex' },
          questions: [{ id: 'q1', text: 'Which phone sizes are supported?', status: 'open' }], assumptions: [] } },
      { key: 'qa', targetId: 'desktop', outcome: 'completed', quality: { score: 5, rationale: 'Desktop works.' },
        questionSummary: { runRef: { runId: 'split-run', callId: 'desktop', backendId: 'codex' },
          questions: [{ id: 'q1', text: 'Is the desktop keyboard shortcut documented?', status: 'open' }], assumptions: [] } },
    ] });
    expect(round.reviewerQuality).toMatchObject([{ reviewerId: 'qa', score: 2, rationale: 'Phone has regressions.' }]);
    expect(round.reviewerQuestionSummaries).toMatchObject([{ reviewerId: 'qa', questions: [
      { text: 'Which phone sizes are supported?' }, { text: 'Is the desktop keyboard shortcut documented?' },
    ] }]);
  });

  it('opens settled quality for each admitted reviewer without inventing scores for old or missing evidence', async () => {
    const f = fixture();
    const start = { reviewId: 'quality-review', title: 'Review', subjectKind: 'repository' as const,
      sourceKind: 'workflow' as const, reviewerIds: ['one', 'two', 'legacy'],
      reviewerDisplayNames: { one: 'GPT-6.1', two: 'Claude Opus' }, startedAt: 1 };
    const { reviewRound: binding } = await f.records.start(start);
    const one = { score: 2, rationale: 'A regression remains.' };
    const two = { score: 5, rationale: 'The change has complete coverage.' };
    const outcomes = [
      { key: 'one', quality: one }, { key: 'unadmitted', quality: { score: 1, rationale: 'Outside the roster.' } },
      { key: 'two', quality: two }, { key: 'legacy' },
    ].map(outcome => ReviewReviewerOutcomeV1Schema.parse({ ...outcome, outcome: 'completed',
      reviewOutcome: 'complete', materialization: { kind: 'complete' } }));
    await f.records.settle({ ...binding, outcome: 'completed', finishedAt: 2, runs: [],
      reviewerOutcomes: outcomes });
    await f.records.start({ ...start, startedAt: 3, newRound: true });
    const rounds = (await f.records.read(binding.reviewId))?.rounds;
    expect(rounds).toMatchObject([
      { ordinal: 1, state: 'completed', medianQualityScore: 3.5, reviewerQuality: [{ reviewerId: 'one', displayName: 'GPT-6.1', ...one }, { reviewerId: 'two', displayName: 'Claude Opus', ...two }] },
      { ordinal: 2, state: 'running' },
    ]);
    expect(projectReviewRoundQualityV1(rounds?.[0], 'lowest')?.score).toBe(2);
    const median = projectReviewRoundQualityV1(rounds?.[0], 'median');
    expect(median?.score).toBe(3.5);
    expect(presentReviewRoundQualityV1(median)).toEqual({
      aggregation: 'median', displayScore: 3, reviewers: [{ reviewerId: 'one', displayName: 'GPT-6.1', ...one }, { reviewerId: 'two', displayName: 'Claude Opus', ...two }],
    });
    expect(presentReviewRoundQualityV1(projectReviewRoundQualityV1(rounds?.[0], 'lowest'))?.displayScore).toBe(2);
    expect(presentReviewRoundQualityV1(null)).toBeNull();
    expect(projectReviewRoundQualityV1(rounds?.[1], 'lowest')).toBeNull();
  });

  it('persists each admitted reviewer outcome and timing once at settlement; older rounds stay aggregate only', async () => {
    const f = fixture();
    const start = { reviewId: 'outcome-review', title: 'Review', subjectKind: 'repository' as const,
      sourceKind: 'workflow' as const, reviewerIds: ['fast', 'slow', 'thin', 'absent'],
      reviewerDisplayNames: { fast: 'Codex', slow: 'Claude' }, startedAt: 10 };
    const { reviewRound: binding } = await f.records.start(start);
    const outcomes = [
      { key: 'fast', runId: 'run-fast', outcome: 'completed', reviewOutcome: 'complete', materialization: { kind: 'complete' }, startedAt: 11, finishedAt: 40 },
      { key: 'slow', runId: 'run-slow', outcome: 'failed', errorCode: 'execution_run_failed', startedAt: 12, finishedAt: 90 },
      { key: 'thin', outcome: 'completed', reviewOutcome: 'partial', materialization: { kind: 'complete' } },
      { key: 'unadmitted', outcome: 'completed', reviewOutcome: 'complete', materialization: { kind: 'complete' } },
    ].map(outcome => ReviewReviewerOutcomeV1Schema.parse(outcome));
    await f.records.settle({ ...binding, outcome: 'completed', finishedAt: 100, runs: [], reviewerOutcomes: outcomes });
    const round = (await f.records.read(binding.reviewId))?.rounds[0];
    expect(round?.state).toBe('partial');
    expect(round?.reviewerOutcomes).toEqual([
      { reviewerId: 'fast', displayName: 'Codex', outcome: 'completed', runId: 'run-fast', startedAt: 11, finishedAt: 40 },
      { reviewerId: 'slow', displayName: 'Claude', outcome: 'failed', runId: 'run-slow', startedAt: 12, finishedAt: 90,
        reason: { run: 'failed', errorCode: 'execution_run_failed' } },
      { reviewerId: 'thin', outcome: 'partial', reason: { run: 'completed', reviewOutcome: 'partial' } },
      { reviewerId: 'absent', outcome: 'failed' },
    ]);
    const { reviewRound: cancelled } = await f.records.start({ ...start, startedAt: 200, newRound: true });
    await f.records.settle({ ...cancelled, outcome: 'cancelled', finishedAt: 210, runs: [] });
    expect((await f.records.read(binding.reviewId))?.rounds[1]?.reviewerOutcomes?.map(row => row.outcome))
      .toEqual(['cancelled', 'cancelled', 'cancelled', 'cancelled']);
    const legacy = { v: 1, rounds: [{ ordinal: 1, state: 'partial', startedAt: 1, finishedAt: 2, reviewerIds: ['a', 'b'], runs: [] }] };
    expect(ReviewArtifactBodyV1Schema.parse(legacy).rounds[0]?.reviewerOutcomes).toBeUndefined();
  });

  it('keeps a typed reason for each reviewer that did not finish, from its settled receipt', async () => {
    const f = fixture();
    const { reviewRound: binding } = await f.records.start({ reviewId: 'reason-review', title: 'Review', subjectKind: 'repository',
      sourceKind: 'workflow', reviewerIds: ['limited', 'stopped', 'unlaunched', 'thin', 'done', 'silent'], startedAt: 1 });
    const outcomes = [
      { key: 'limited', outcome: 'failed', errorCode: 'execution_run_failed', runtimeIssueV1: { v: 1, scope: 'primary_session',
        status: 'failed', code: 'usage_limit_reached', source: 'usage_limit', occurredAt: 5, sanitizedPreview: 'Limit reached' } },
      { key: 'stopped', outcome: 'cancelled' },
      { key: 'unlaunched', outcome: 'launch_failed', errorCode: 'review_engine_unavailable' },
      { key: 'thin', outcome: 'completed', reviewOutcome: 'partial', materialization: { kind: 'complete' } },
      { key: 'done', outcome: 'completed', reviewOutcome: 'complete', materialization: { kind: 'complete' } },
    ].map(outcome => ReviewReviewerOutcomeV1Schema.parse(outcome));
    await f.records.settle({ ...binding, outcome: 'completed', finishedAt: 9, runs: [], reviewerOutcomes: outcomes });
    const rows = (await f.records.read(binding.reviewId))?.rounds[0]?.reviewerOutcomes;
    expect(rows?.map(row => [row.reviewerId, row.outcome, row.reason])).toEqual([
      ['limited', 'failed', { run: 'failed', errorCode: 'execution_run_failed', runtimeIssue: { source: 'usage_limit', code: 'usage_limit_reached' } }],
      ['stopped', 'cancelled', { run: 'cancelled' }],
      ['unlaunched', 'failed', { run: 'launch_failed', errorCode: 'review_engine_unavailable' }],
      ['thin', 'partial', { run: 'completed', reviewOutcome: 'partial' }],
      ['done', 'completed', undefined],
      ['silent', 'failed', undefined],
    ]);
  });

  it('retains an addressable completed Review with zero findings and does not republish a terminal retry', async () => {
    const f = fixture();
    const { reviewRound: binding } = await f.records.start({ reviewId: 'review-1', title: 'Review', subjectKind: 'comparison',
      sourceKind: 'direct', reviewerIds: ['engine'], startedAt: 10, comparisonId: 'comparison-1' });
    const terminal = { ...binding, outcome: 'completed' as const, finishedAt: 20,
      reviewerOutcomes: [{ key: 'engine', outcome: 'completed' as const, materialization: { kind: 'complete' as const } }],
      runs: [{ kind: 'execution' as const, runId: 'run-1', machineId: 'machine-1', sessionId: 'session-1' }] };
    await f.records.settle(terminal);
    await f.records.settle(terminal);
    expect(await f.records.read('review-1')).toMatchObject({ rounds: [{ ordinal: 1, comparisonId: 'comparison-1',
      state: 'completed', runs: [{ runId: 'run-1' }] }] });
    expect(await f.records.read('review-1')).not.toHaveProperty('metadata');
    expect(f.writes()).toBe(2);
  });

  it('keeps a completed Workflow-backed round when its reviewer cannot reopen for another round', async () => {
    const f = fixture();
    const start = { reviewId: 'review-1', title: 'Review', subjectKind: 'repository' as const,
      sourceKind: 'workflow' as const, reviewerIds: ['engine'], startedAt: 10 };
    const { reviewRound: binding } = await f.records.start({ ...start, workflowRunId: 'workflow-run-1' });
    const run = { kind: 'execution' as const, runId: 'run-1', machineId: 'machine-1', sessionId: 'session-1' };
    const completed = await f.records.settle({
      ...binding, outcome: 'completed', finishedAt: 20, runs: [run],
      reviewerOutcomes: [{ key: 'engine', runId: run.runId, outcome: 'completed', materialization: { kind: 'complete' } }],
    });
    expect(completed.runs).toEqual([{ kind: 'workflow', runId: 'workflow-run-1' }, run]);
    await f.records.start({ ...start, startedAt: 30, newRound: true });

    const failedReplay = {
      ...binding, outcome: 'failed' as const, finishedAt: 40, runs: [run],
      reviewerOutcomes: [{ key: 'engine', runId: run.runId, outcome: 'failed' as const }],
    };
    await expect(f.records.settle(failedReplay)).resolves.toEqual(completed);
    await expect(f.records.settle({ ...failedReplay, runs: [{ ...run, machineId: 'machine-2' }] }))
      .rejects.toMatchObject({ code: 'version_mismatch' });
    expect(await f.records.read(start.reviewId)).toMatchObject({
      rounds: [completed, { ordinal: 2, state: 'running' }],
    });
    expect(f.writes()).toBe(3);
  });

  it.each(['before', 'after'] as const)(
    'takes the result of a resumed Run that arrives %s its earlier loss is stored', async order => {
    const f = fixture();
    const { reviewRound: binding } = await f.records.start({ reviewId: 'review-1', title: 'Review', subjectKind: 'comparison',
      sourceKind: 'direct', reviewerIds: ['engine'], startedAt: 10 });
    const settle = (outcome: 'failed' | 'completed', finishedAt: number, runId = 'run-1') => f.records.settle({ ...binding, outcome, finishedAt,
      reviewerOutcomes: [{ key: 'engine', runId, outcome, ...(outcome === 'completed' ? { materialization: { kind: 'complete' as const } } : {}) }],
      runs: [{ kind: 'execution', runId, machineId: 'machine-1' }] });
    const [first, second] = order === 'after' ? ['failed', 'completed'] as const : ['completed', 'failed'] as const;
    await settle(first, first === 'failed' ? 20 : 30);
    await settle(second, second === 'failed' ? 20 : 30);
    expect(await f.records.read('review-1')).toMatchObject({ rounds: [{ state: 'completed', finishedAt: 30 }] });
  });

  it('keeps a failed round when another Run brings a result', async () => {
    const f = fixture();
    const { reviewRound: binding } = await f.records.start({ reviewId: 'review-1', title: 'Review', subjectKind: 'comparison',
      sourceKind: 'direct', reviewerIds: ['engine'], startedAt: 10 });
    const settle = (outcome: 'failed' | 'completed', runId: string) => f.records.settle({ ...binding, outcome, finishedAt: 20,
      reviewerOutcomes: [{ key: 'engine', runId, outcome }], runs: [{ kind: 'execution', runId, machineId: 'machine-1' }] });
    await settle('failed', 'run-1');
    await expect(settle('completed', 'run-2')).rejects.toMatchObject({ code: 'version_mismatch' });
    expect(await f.records.read('review-1')).toMatchObject({ rounds: [{ state: 'failed' }] });
  });

  it.each(['failed', 'cancelled'] as const)('retains workflow %s separately from a clean result', async outcome => {
    const f = fixture();
    const { reviewRound: binding } = await f.records.start({ reviewId: 'review-1', title: 'Review', subjectKind: 'repository',
      sourceKind: 'workflow', workflowId: 'workflow-1', reviewerIds: ['engine'], startedAt: 10 });
    await f.records.settle({ ...binding, outcome, finishedAt: 20, runs: [{ kind: 'workflow', runId: 'workflow-run-1' }] });
    expect(await f.records.read('review-1')).toMatchObject({ rounds: [{ state: outcome, runs: [{ kind: 'workflow', runId: 'workflow-run-1' }] }] });
  });

  it('settles a workflow once with all run evidence and preserves history when a new round starts', async () => {
    const f = fixture();
    const start = { reviewId: 'review-1', title: 'Review', subjectKind: 'comparison' as const, sourceKind: 'direct' as const,
      reviewerIds: ['one', 'two'], startedAt: 10 };
    const { reviewRound: binding } = await f.records.start(start);
    const quality = { score: 5, rationale: 'This reviewer found no issues.' };
    await f.records.settle({ ...binding, outcome: 'partial', finishedAt: 21,
      reviewerOutcomes: [{ key: 'one', outcome: 'completed', materialization: { kind: 'complete' }, quality },
        { key: 'two', outcome: 'failed' }],
      runs: [{ kind: 'workflow', runId: 'workflow-1' }, { kind: 'execution', machineId: 'machine-1', runId: 'one' },
        { kind: 'execution', machineId: 'machine-2', runId: 'two' }] });
    expect(f.writes()).toBe(2);
    const { reviewRound: next } = await f.records.start({ ...start, startedAt: 30, comparisonId: 'new-code', newRound: true });
    expect(next).toEqual({ reviewId: 'review-1', roundOrdinal: 2 });
    const rounds = (await f.records.read('review-1'))?.rounds;
    expect(rounds).toMatchObject([
      { ordinal: 1, state: 'partial', reviewerQuality: [{ reviewerId: 'one', ...quality }] },
      { ordinal: 2, comparisonId: 'new-code', state: 'running' },
    ]);
    expect(projectReviewRoundQualityV1(rounds?.[0], 'lowest')).toBeNull();
    expect(projectReviewRoundQualityV1(rounds?.[0], 'median')).toBeNull();
    const { describeReviewRoundQualityV1 } = await import('./reviewArtifactV1.js');
    expect(describeReviewRoundQualityV1(rounds?.[0], 'median')).toEqual({
      quality: null, unavailableReason: 'partial', reviewers: [{ reviewerId: 'one', ...quality }],
    });
    expect(rounds?.[0]).not.toHaveProperty('results');
  });
});

describe('exact Review round evidence', () => {
  const subject = { comparisonId: 'a'.repeat(64), source: { kind: 'pullRequest' as const, locator: {
    providerId: 'github', repository: 'example/original', number: 17,
    baseOid: 'b'.repeat(40), headOid: 'c'.repeat(40),
  } } };
  const address = { reviewId: 'review', roundOrdinal: 1 };
  const facts = { roundOrdinal: 1, requiredRepliesSettled: true, changesRequested: false, hasOpenFinding: false };
  function open(coverage?: ReviewArtifactV1['rounds'][number]['subjectCoverage']) {
    return openReviewArtifactV1({
      artifactId: address.reviewId,
      header: { kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: address.reviewId, title: 'Review' },
      body: JSON.stringify({ v: 1, rounds: [{
        ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: ['reviewer'], runs: [],
        comparisonId: subject.comparisonId, reviewedHead: subject.source.locator.headOid,
        comparisonCapture: { target: { kind: 'machine', machineId: 'machine' },
          input: { cwd: '/repo', comparisonId: subject.comparisonId, source: { kind: 'pullRequest',
            locator: { providerId: 'github', repository: 'example/original', number: 17 } } } },
        subjectCoverage: coverage,
      }, { ordinal: 2, state: 'running', startedAt: 3, finishedAt: null, reviewerIds: ['reviewer'], runs: [] }] }),
    });
  }

  it('disambiguates matching PR numbers and uses the addressed round when a newer round is running', () => {
    const record = open();
    const input = { address, record, admitted: true, facts, subject };
    expect(projectReviewResultEvidenceV1(input)).toMatchObject({ kind: 'checked', outcome: 'completed', coverage: null });
    expect(projectReviewResultEvidenceV1({ ...input, subject: { ...subject, source: { ...subject.source,
      locator: { ...subject.source.locator, repository: 'example/sibling' } } } })).toMatchObject({ kind: 'unknown' });
    expect(projectReviewResultEvidenceV1({ ...input, subject: { ...subject, source: { ...subject.source,
      locator: { ...subject.source.locator, headOid: 'd'.repeat(40) } } } })).toMatchObject({ kind: 'changed' });
    expect(projectReviewResultEvidenceV1({ address: { ...address, roundOrdinal: 2 }, record, admitted: true }))
      .toMatchObject({ kind: 'reported' });
    expect(projectReviewResultEvidenceV1({ ...input, admitted: false, record: null }))
      .toEqual(projectReviewResultEvidenceV1({ ...input, admitted: false }));
  });

  it('distinguishes a new working-tree comparison from a different checkout', () => {
    const record = open();
    const [round] = record.rounds;
    const source = { kind: 'workingTree' as const };
    const local = { machineId: 'machine', cwd: '/repo' };
    const comparisonCapture = { target: { kind: 'machine' as const, machineId: local.machineId },
      input: { cwd: local.cwd, source, comparisonId: subject.comparisonId } };
    const input = { address, admitted: true, facts, record: { ...record, rounds: [{ ...round!, comparisonCapture }] } };
    const later = { comparisonId: 'f'.repeat(64), source, local };
    expect(projectReviewResultEvidenceV1({ ...input, subject: later })).toMatchObject({ kind: 'changed' });
    expect(projectReviewResultEvidenceV1({ ...input, subject: { ...later, local: { ...local, cwd: '/sibling' } } }))
      .toMatchObject({ kind: 'unknown' });
  });

  it('does not verify a local comparison captured on another Machine at the same path', () => {
    const source = { kind: 'workingTree' as const };
    const cwd = '/repo';
    const comparisonId = buildScmComparisonIdentity({ source, repositoryRootPath: cwd });
    const record = open({ scope: 'whole', filesRead: 10, totalFiles: 10, independent: true });
    const round = record.rounds[0]!;
    const input = {
      address, admitted: true, facts,
      record: { ...record, rounds: [{ ...round, comparisonId, comparisonCapture: {
        target: { kind: 'machine' as const, machineId: 'original' },
        input: { cwd, source, comparisonId },
      } }] },
    };
    expect(projectReviewResultEvidenceV1({ ...input, subject: { comparisonId, source, local: { machineId: 'original', cwd } } }))
      .toMatchObject({ kind: 'verified' });
    expect(projectReviewResultEvidenceV1({ ...input, subject: { comparisonId, source, local: { machineId: 'other', cwd } } }))
      .toMatchObject({ kind: 'unknown' });
  });

  it('retains measured coverage and verifies only an independent whole round with settled replies and findings', () => {
    const whole = { scope: 'whole' as const, filesRead: 10, totalFiles: 10, independent: true };
    const input = { address, admitted: true, subject, facts, record: open(whole) };
    expect(projectReviewResultEvidenceV1(input)).toMatchObject({ kind: 'verified', coverage: { filesRead: 10, totalFiles: 10 } });
    expect(projectReviewResultEvidenceV1({ ...input, record: open({ totalFiles: 10, lineChanges: { additions: 14, deletions: 6 } }) }))
      .toMatchObject({ kind: 'checked', coverage: null });
    expect(projectReviewResultEvidenceV1({ ...input, record: open({ ...whole, scope: 'partial', filesRead: 2 }) }))
      .toMatchObject({ kind: 'checked', coverage: { filesRead: 2, totalFiles: 10 } });
    expect(projectReviewResultEvidenceV1({ ...input, record: open({ ...whole, independent: false }) })).toMatchObject({ kind: 'checked' });
    for (const veto of [{ requiredRepliesSettled: false }, { changesRequested: true }, { hasOpenFinding: true }, { hasOpenFinding: null }, { roundOrdinal: 2 }]) {
      expect(projectReviewResultEvidenceV1({ ...input, facts: { ...facts, ...veto } })).toMatchObject({ kind: 'checked' });
    }
  });
});
