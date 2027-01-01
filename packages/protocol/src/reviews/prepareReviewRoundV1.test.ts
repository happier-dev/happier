import { describe, expect, it } from 'vitest';

import { prepareReviewHumanRoundV1, prepareReviewRoundV1, preparedReviewTitleV1 } from './prepareReviewRoundV1.js';
import { createReviewRecordPortV1 } from './reviewArtifactV1.js';
import { createInMemoryReviewRecordPortV1 } from './reviewArtifactV1.testkit.js';
import { reviewReviewerIdsForStartV1, reviewTryItReviewerIdsForStartV1, ReviewStartInputSchema, type ReviewStartInput } from './reviewStart.js';
import type { ScmComparison, ScmComparisonSource } from '../scm/comparison.js';

const oid = (digit: string) => digit.repeat(40);
const changedFile: ScmComparison['inventory']['files'][number] = { path: 'a.ts', changeKind: 'modified', binary: false, generated: false,
  lockfile: false, evidence: { state: 'available', unifiedDiff: '' }, occurrences: [] };
const start = (input: Record<string, unknown>) =>
  ReviewStartInputSchema.parse({
    instructions: 'Review it.',
    reviewers: [{ kind: 'engine', engineId: 'codex' }],
    ...input,
  });

it('records the Run a detached comparison Review came from at creation', async () => {
  const source = { kind: 'revisionRange', baseOid: oid('1'), headOid: oid('2') } as const;
  const comparison: ScmComparison = { id: 'a'.repeat(64), source, repository: { rootPath: '/repo' },
    endpoints: { before: source.baseOid, after: source.headOid },
    inventory: { state: 'complete', files: [changedFile], reasons: [] } };
  const writes: unknown[] = [];
  const reviewRecords = createReviewRecordPortV1({
    read: async () => null,
    create: async input => {
      writes.push(input.reviewMetadata);
      return { artifactId: input.artifactId, body: input.body, header: input.header, revision: { headerVersion: 1, bodyVersion: 1 } };
    },
    update: async () => { throw new Error('Expected to create a Review'); },
  });
  const result = await prepareReviewRoundV1({
    reviewInput: start({ target: { kind: 'detached' }, originRunId: 'experiment-run' }), comparison,
    reviewStart: { reviewId: 'review', subjectKind: 'comparison', sourceKind: 'direct', reviewerIds: ['codex'] },
  }, { reviewRecords, startedAt: 1, captureComparison: async () => comparison });

  expect(writes).toEqual([expect.objectContaining({ originRunId: 'experiment-run' })]);
  expect(writes[0]).not.toHaveProperty('workflowRunId');
  expect(result.updateHandle?.reviewMetadata).not.toHaveProperty('originRunId');
});

it('records the owning Task from a returned Document Review start', async () => {
  const reviewRecords = createInMemoryReviewRecordPortV1();
  const subject = { kind: 'document', artifactId: 'draft', bodyVersion: 4 } as const;
  const owningTask = { ownerAccountId: 'owner', taskId: 'write-the-draft' };
  const reviewInput = start({ scope: 'document', target: { kind: 'detached' }, subject, owningTask });
  await prepareReviewRoundV1({ reviewInput,
    reviewStart: { reviewId: 'document-review', subjectKind: 'document', subject, sourceKind: 'direct', reviewerIds: ['codex'] },
  }, { reviewRecords, startedAt: 1, captureComparison: async () => { throw new Error('No comparison here'); } });

  expect(reviewRecords.readMetadata('document-review')?.owningTask).toEqual(owningTask);
  expect((await reviewRecords.read('document-review'))?.rounds[0]?.subject).toEqual(subject);
});

it('retains the captured PR head and size per round, including a person-only reround', async () => {
  const records = createInMemoryReviewRecordPortV1();
  const source = { kind: 'pullRequest', locator: { providerId: 'github', repository: 'owner/repo', number: 17 } } as const;
  const cwd = '/repo';
  const comparison: ScmComparison = { id: 'a'.repeat(64), source, repository: { rootPath: cwd },
    endpoints: { before: oid('1'), after: oid('2') }, inventory: { state: 'complete', files: [
      { ...changedFile, linesAdded: 10, linesRemoved: 1 },
      { ...changedFile, path: 'b.ts', linesAdded: 4, linesRemoved: 2 },
      { ...changedFile, path: 'c.ts', linesAdded: 0, linesRemoved: 3 },
    ], reasons: [] } };
  const { reviewRound, updateHandle } = await prepareReviewRoundV1({
    reviewInput: start({}), comparison,
    reviewStart: { reviewId: 'pr', subjectKind: 'comparison', sourceKind: 'direct', reviewerIds: [], initialState: 'completed',
      comparisonCapture: { target: { kind: 'machine', machineId: 'machine' }, input: { cwd, source, comparisonId: comparison.id } } },
  }, { reviewRecords: records, startedAt: 1, captureComparison: async () => comparison });
  expect(reviewRound).toEqual({ reviewId: 'pr', roundOrdinal: 1 });
  const first = await records.read('pr');
  expect(first?.rounds[0]).toMatchObject({ reviewedHead: oid('2') });
  expect(records.readMetadata('pr')?.subjectKind).toBe('pull_request');
  expect(updateHandle?.header).not.toHaveProperty('reviewedHead');

  await prepareReviewHumanRoundV1(first!, { reviewRecords: records, startedAt: 2,
    captureComparison: async () => ({ ...comparison, endpoints: { after: oid('3') }, inventory: {
      ...comparison.inventory, files: [{ ...changedFile, linesAdded: 2, linesRemoved: 0 }],
    } }) });
  await prepareReviewHumanRoundV1((await records.read('pr'))!, { reviewRecords: records, startedAt: 3,
    captureComparison: async () => ({ ...comparison, endpoints: {}, inventory: {
      ...comparison.inventory, files: [{ ...changedFile, linesAdded: 2 }],
    } }) });
  await prepareReviewHumanRoundV1((await records.read('pr'))!, { reviewRecords: records, startedAt: 4,
    captureComparison: async () => ({ ...comparison, inventory: {
      state: 'incomplete', files: comparison.inventory.files.slice(0, 1), reasons: ['paged index'],
    } }) });
  const reopened = await records.read('pr');
  expect(reopened?.rounds[0]).toMatchObject({ reviewedHead: oid('2') });
  expect(reopened?.rounds[1]).toMatchObject({ reviewedHead: oid('3') });
  expect(reopened?.rounds[2]).not.toHaveProperty('reviewedHead');
  expect(reopened?.rounds.map(round => round.subjectCoverage)).toEqual([
    { totalFiles: 3, lineChanges: { additions: 14, deletions: 6 } },
    { totalFiles: 1, lineChanges: { additions: 2, deletions: 0 } },
    { totalFiles: 1 },
    undefined,
  ]);
  expect(records.readMetadata('pr')?.subjectKind).toBe('pull_request');
});

it.each<[ScmComparisonSource, string | undefined]>([
  [{ kind: 'branch', head: 'topic', base: 'main' }, oid('2')],
  [{ kind: 'commit', commit: oid('2') }, oid('2')],
  [{ kind: 'workingTree', area: 'both' }, undefined],
])('records the exact committed version without treating a working tree as one (%j)', async (source, reviewedHead) => {
  const records = createInMemoryReviewRecordPortV1();
  const comparison: ScmComparison = { id: 'a'.repeat(64), source, repository: { rootPath: '/repo' },
    endpoints: { before: oid('1'), after: oid('2') }, inventory: { state: 'complete', files: [changedFile], reasons: [] } };
  await prepareReviewRoundV1({ reviewInput: start({}), comparison,
    reviewStart: { reviewId: 'round', subjectKind: 'comparison', sourceKind: 'direct', reviewerIds: [] } },
  { reviewRecords: records, startedAt: 1, captureComparison: async () => comparison });
  expect((await records.read('round'))?.rounds[0]?.reviewedHead).toBe(reviewedHead);
});

it.each([['failed_only', 1], ['everything', 0]] as const)('a habit’s testers try %s again on a change without UI files', async (tryItScope, tried) => {
  const records = createInMemoryReviewRecordPortV1();
  const comparison: ScmComparison = { id: 'a'.repeat(64), source: { kind: 'commit', commit: oid('2') }, repository: { rootPath: '/repo' },
    endpoints: { before: oid('1'), after: oid('2') }, inventory: { state: 'complete', files: [changedFile], reasons: [] } };
  const reviewInput = start({ source: comparison.source, habitTryIt: { testers: [{ kind: 'model', targetIds: ['desktop'], launch: {
    executionTarget: { serverId: 'home', machineId: 'machine' }, directory: { kind: 'path', path: '/repo' },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, permissionMode: 'read-only' } }],
  tryIt: { targets: [{ targetId: 'desktop', kind: 'browser' }], app: { url: 'http://localhost:5173' } } } });
  const roster = reviewReviewerIdsForStartV1(reviewInput);
  const testers = reviewTryItReviewerIdsForStartV1(reviewInput);
  const { reviewRound } = await prepareReviewRoundV1({ reviewInput, comparison,
    reviewStart: { reviewId: 'habit', subjectKind: 'comparison', sourceKind: 'workflow', reviewerIds: roster } },
  { reviewRecords: records, startedAt: 1, captureComparison: async () => comparison });
  const prepared = await prepareReviewRoundV1({ reviewInput, reviewRound, comparison, previousRoundContext: { tryItScope } }, {
    startedAt: 2, cwd: '/repo', captureComparison: async () => comparison, reviewRecords: { ...records, async start(input) {
      const { retryFailedTryIt, ...round } = input;
      const started = await records.start(round);
      return retryFailedTryIt ? { ...started, tryItRetry: Object.fromEntries(input.reviewerIds.filter(id => testers.includes(id))
        .map(id => [id, [{ scenarioId: 'rename', targetId: 'desktop', title: 'Renaming', steps: [] }]])) } : started;
    } },
  });
  expect(testers.filter(id => !prepared.skippedReviewers?.[id])).toHaveLength(tried);
  // Only what failed is tried: the reviewers of the code stay out of that round.
  expect(roster.filter(id => !testers.includes(id) && prepared.skippedReviewers?.[id])).toHaveLength(tried);
});

it.each(['Agents', 'a person'])('starts no later round by %s when all changes are gone', async by => {
  const records = createInMemoryReviewRecordPortV1();
  const source = { kind: 'workingTree', area: 'pending' } as const;
  const target = { kind: 'machine', machineId: 'machine' } as const;
  const comparison = (state: ScmComparison['inventory']['state'], files: ScmComparison['inventory']['files']): ScmComparison => ({
    id: 'a'.repeat(64), source, repository: { rootPath: '/repo' }, endpoints: {}, inventory: { state, files, reasons: [] } });
  const reviewInput = start({ source });
  const initial = comparison('complete', [changedFile]);
  const { reviewRound } = await prepareReviewRoundV1({ reviewInput, comparison: initial,
    reviewStart: { reviewId: 'gone', subjectKind: 'comparison', sourceKind: 'direct', reviewerIds: by === 'Agents' ? ['codex'] : [],
      initialState: 'completed', comparisonCapture: { target, input: { cwd: '/repo', source, comparisonId: initial.id } } },
  }, { reviewRecords: records, startedAt: 1, captureComparison: async () => initial });
  const again = async (captured: ScmComparison) => {
    const deps = { reviewRecords: records, startedAt: 2, captureComparison: async () => captured };
    return by === 'Agents'
      ? await prepareReviewRoundV1({ reviewInput, reviewRound, previousRoundContext: {} }, { ...deps, cwd: '/repo', comparisonTarget: target })
      : await prepareReviewHumanRoundV1((await records.read('gone'))!, deps);
  };
  await expect(again(comparison('complete', []))).rejects.toMatchObject({ rpcErrorCode: 'no_changes_in_scope' });
  expect((await records.read('gone'))?.rounds).toHaveLength(1);
  // A list that couldn't be read to its end says nothing about whether changes exist.
  if (by === 'a person') await again(comparison('incomplete', []));
  await again({ ...initial, inventory: { ...initial.inventory, files: [{ ...changedFile, linesAdded: 4, linesRemoved: 1 }] } });
  expect((await records.read('gone'))?.rounds.at(-1)?.subjectCoverage).toEqual({ totalFiles: 1, lineChanges: { additions: 4, deletions: 1 } });
  expect((await records.read('gone'))?.rounds.length).toBe(by === 'Agents' ? 2 : 3);
});

it('continues the latest Review round of the selected Workflow Run', async () => {
  const reviewRecords = createInMemoryReviewRecordPortV1();
  const reviewInput = start({ scope: 'repository' });
  const reviewerIds = reviewReviewerIdsForStartV1(reviewInput);
  const review = { reviewId: 'improved', sourceKind: 'workflow', subjectKind: 'repository',
    title: 'Review', reviewerIds, startedAt: 1 } as const;
  const { reviewRound } = await reviewRecords.start({ ...review, workflowRunId: 'prior-improve' });
  await reviewRecords.start({ ...review, workflowRunId: 'prior-improve',
    newRound: true, partialTranscriptReviewerIds: reviewerIds });
  await reviewRecords.start({ ...review, workflowRunId: 'unrelated', newRound: true });

  const next = await prepareReviewRoundV1({
    reviewInput, reviewRound, previousRoundContext: { runId: 'prior-improve' },
  }, {
    reviewRecords, workflowRunId: 'another-improve', startedAt: 2,
    captureComparison: async () => { throw new Error('No comparison here'); },
  });
  const reopened = await reviewRecords.read(review.reviewId);
  expect(next.reviewRound).toEqual({ reviewId: review.reviewId, roundOrdinal: 4 });
  expect(reopened?.rounds.at(-1)).toMatchObject({ partialTranscriptReviewerIds: reviewerIds });
});

it('says how to continue a Review that Agents took part in', async () => {
  const records = createInMemoryReviewRecordPortV1();
  await prepareReviewRoundV1({ reviewInput: start({}),
    reviewStart: { reviewId: 'agents', subjectKind: 'repository', sourceKind: 'direct', reviewerIds: ['codex'], initialState: 'running' },
  }, { reviewRecords: records, startedAt: 1, captureComparison: async () => { throw new Error('No comparison here'); } });
  await expect(prepareReviewHumanRoundV1((await records.read('agents'))!, { reviewRecords: records, startedAt: 2,
    captureComparison: async () => { throw new Error('No comparison here'); } }))
    .rejects.toMatchObject({ rpcErrorCode: 'invalid_parameters', message: expect.stringContaining('runId') });
});

it('names the testers of each round that has some', async () => {
  const records = createInMemoryReviewRecordPortV1();
  const agent = (sessionId: string) => ({ kind: 'session', session: { serverId: 'home', sessionId } });
  const review = { kind: 'review', instructions: 'Review.', reviewers: [agent('reads')] };
  const tried = start({ scope: 'repository', steps: [review, { kind: 'try', instructions: 'Rename a filter.', reviewers: [agent('tries')],
    tryIt: { app: { url: 'http://localhost:5173' }, targets: [{ targetId: 'desktop', kind: 'browser' }] } }] });
  const deps = { reviewRecords: records, startedAt: 1, captureComparison: async () => { throw new Error('No comparison here'); } };
  const open = (reviewId: string, reviewInput: ReviewStartInput) => prepareReviewRoundV1({ reviewInput,
    reviewStart: { reviewId, subjectKind: 'repository', sourceKind: 'direct', reviewerIds: reviewReviewerIdsForStartV1(reviewInput) } }, deps);
  const { reviewRound } = await open('tried', tried);
  await prepareReviewRoundV1({ reviewInput: tried, reviewRound, previousRoundContext: {} }, deps);
  await prepareReviewRoundV1({ reviewInput: tried, reviewRound, previousRoundContext: { reviewerIds: ['step-1-reviewer-1'] } }, deps);
  const rounds = (await records.read('tried'))!.rounds;
  expect(rounds.map(round => round.tryItReviewerIds)).toEqual([['step-2-reviewer-1'], ['step-2-reviewer-1'], undefined]);

  await open('read', start({ scope: 'repository', steps: [review] }));
  expect((await records.read('read'))!.rounds[0]).not.toHaveProperty('tryItReviewerIds');
});

describe('preparedReviewTitleV1', () => {
  it.each<[string, ScmComparisonSource, string]>([
    [
      'a pull request by its repository path, without the server a GitLab key names',
      { kind: 'pullRequest', locator: { providerId: 'gitlab', repository: 'https://gitlab.example.test:8443/group/sub/project', number: 7 } },
      '#7 · group/sub/project',
    ],
    [
      'a commit by its short id',
      { kind: 'commit', commit: oid('3') },
      '3333333 · reviews',
    ],
    [
      'the working tree by its folder first, since every such Review is of working tree changes',
      { kind: 'workingTree', area: 'pending' },
      'reviews · Working tree changes',
    ],
    [
      'a detached branch head by its short id',
      { kind: 'branch', head: oid('3'), base: 'main' },
      '3333333 · reviews',
    ],
    [
      'a named branch by its name',
      { kind: 'branch', head: 'review-topic', base: 'main' },
      'review-topic · reviews',
    ],
    [
      'a revision range by its short ids',
      { kind: 'revisionRange', baseOid: oid('1'), headOid: oid('2') },
      '1111111 → 2222222 · reviews',
    ],
  ])('names %s and the project it is in', (_case, source, title) => {
    expect(
      preparedReviewTitleV1(
        start({ cwd: '/home/alice/work/reviews' }),
        undefined,
        source,
      ),
    ).toBe(title);
  });

  it.each([
    [
      'a POSIX working folder',
      '/tmp/reviews-qa/.dev/worktree/qa5-selected-proposals',
      'qa5-selected-proposals',
    ],
    [
      'a Windows working folder',
      'C:\\Users\\alice\\work\\billing\\',
      'billing',
    ],
  ])(
    'names %s by its folder name, never its absolute path',
    (_case, cwd, title) => {
      expect(preparedReviewTitleV1(start({ cwd, scope: 'repository' }))).toBe(
        title,
      );
    },
  );

  it('names a Session-only Review by the folder its admission resolved', () => {
    expect(
      preparedReviewTitleV1(
        start({ sessionId: 'session', scope: 'repository' }),
        undefined,
        undefined,
        '/home/alice/work/billing',
      ),
    ).toBe('billing');
  });

  it.each<[string, ScmComparisonSource, string]>([
    ['a commit at HEAD by its resolved short id', { kind: 'commit', commit: 'HEAD' }, '4f2a91c'],
    ['a commit relative to HEAD by its resolved short id', { kind: 'commit', commit: 'HEAD~1' }, '4f2a91c'],
    ['a commit named by its branch as branch @ short id', { kind: 'commit', commit: 'main' }, 'main @ 4f2a91c'],
    ['a commit named by an abbreviated id by its short id alone', { kind: 'commit', commit: '4f2a91' }, '4f2a91c'],
    ['a branch comparison at HEAD by its resolved short id', { kind: 'branch', head: 'HEAD', base: 'main' }, '4f2a91c'],
    ['a named branch comparison by its name', { kind: 'branch', head: 'review-topic', base: 'main' }, 'review-topic'],
  ])('names %s from the captured comparison, never the symbolic ref', (_case, source, title) => {
    const comparison: ScmComparison = { id: 'c'.repeat(64), source, repository: { rootPath: '/repo' },
      endpoints: { before: oid('1'), after: `4f2a91c${'0'.repeat(33)}` }, inventory: { state: 'complete', files: [], reasons: [] } };
    expect(preparedReviewTitleV1(start({ cwd: '/repo' }), comparison)).toBe(`${title} · repo`);
  });

  it.each([
    ['its branch', 'refs/heads/feature/access', 'feature/access · Working tree changes · repo'],
    ['its folder on a detached head', null, 'repo · Working tree changes'],
    ['one name when branch and folder share it, as in a worktree', 'refs/heads/repo', 'repo · Working tree changes'],
  ])('leads the working tree with %s', (_case, ref, title) => {
    const comparison: ScmComparison = { id: 'c'.repeat(64), source: { kind: 'workingTree' }, repository: { rootPath: '/repo' },
      endpoints: {}, commitTarget: { headOid: oid('1'), ref }, inventory: { state: 'complete', files: [], reasons: [] } };
    expect(preparedReviewTitleV1(start({ cwd: '/repo' }), comparison)).toBe(title);
  });

  it('leads a pull request with its number and title, its repository last', () => {
    const comparison: ScmComparison = { id: 'c'.repeat(64),
      source: { kind: 'pullRequest', locator: { providerId: 'github', repository: 'acme/billing', number: 22 } },
      repository: { rootPath: '/repo' }, endpoints: {}, pullRequest: { baseOid: oid('1'), title: 'Support line discounts' },
      inventory: { state: 'complete', files: [], reasons: [] } };
    expect(preparedReviewTitleV1(start({ cwd: '/repo' }), comparison)).toBe('#22 Support line discounts · acme/billing');
  });

  it('shortens a head ref that is a full commit id', () => {
    expect(
      preparedReviewTitleV1(
        start({ cwd: '/repo', scope: 'repository', headRef: oid('9') }),
      ),
    ).toBe('9999999');
  });

  it('names a whole-repository Review without any folder in words', () => {
    expect(
      preparedReviewTitleV1(
        start({ sessionId: 'session', scope: 'repository' }),
      ),
    ).toBe('Whole repository');
  });
});
