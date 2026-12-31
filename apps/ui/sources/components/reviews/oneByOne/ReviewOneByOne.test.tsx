import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import {
  ReviewCommentCommitMutationRequestV1Schema,
  ReviewCommentPrepareMutationRequestV1Schema,
  deriveReviewCommentStructuralMutationV1,
} from '@happier-dev/protocol/reviews/comments/mutation';
import type { StoredReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/content';
import { REVIEW_INSTRUCTIONS_PROJECT_CONTEXT_ENTRY_ID_V1 } from '@happier-dev/protocol/projects/projectContextV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { ServerReachabilityOfflineError } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import {
  createSessionFilesViewFixture,
  installSessionFilesViewBoundaries,
  prepareSessionFilesViewTestkit,
} from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { buildReviewCommentFixture, storePlainReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { applyProjectAccountRowsFixture, createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';

// The connection itself is the boundary: this fixture's Home counts as connected, and a test says when it stops answering.
vi.mock('@/sync/runtime/orchestration/connectionManager', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/sync/runtime/orchestration/connectionManager')>();
  const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
  return { ...actual, getAppliedActiveServerSnapshot: () => getActiveServerSnapshot(),
    getAppliedActiveServerId: () => getActiveServerSnapshot().serverId, isAppliedActiveServerRuntimeAvailable: () => true };
});
let width = 390;
installSessionFilesViewBoundaries({
  platformOS: 'web',
  reactNativeOverrides: { useWindowDimensions: () => ({ width, height: 844, scale: 2, fontScale: 1 }) },
});
await prepareSessionFilesViewTestkit();
const { ReviewDetailHost } = await import('@/components/reviews/detail/ReviewDetailHost');
await import('@/components/reviews/finding/ReviewFindingBody');
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => {
  standardCleanup();
  await fixture?.dispose();
  fixture = undefined;
  width = 390;
});

const FINDINGS = [
  ['blocker-one', 'blocker', 'The parcel goes to the wrong city'],
  ['blocker-two', 'blocker', 'Swedish customers cannot pay'],
  ['should-one', 'high', 'The message stays English'],
  ['small-one', 'nit', 'Two words for one thing'],
  ['small-two', 'nit', 'A name is too long'],
  ['small-three', 'nit', 'One comment is out of date'],
] as const;

/** The Home's side of a Review: it keeps the decisions it was sent, so a reopened Review reads them back. */
async function openReview(reviewId: string, withSecondRound = false,
    input: readonly (readonly [string, (typeof FINDINGS)[number][1], string])[] = FINDINGS) {
  const findings = input.map(([id, severity, title], index) =>
    buildReviewCommentFixture({ id, threadId: id, reviewId, accountId: 'alice', state: 'open', roundOrdinal: 1, findingIdentity: (index + 1).toString(16).padStart(64, '0'),
      workspace: { machineId: 'm1', path: '/repo/current' },
      anchor: { kind: 'line', filePath: 'src/shop.ts', line: 9 },
      snapshot: { kind: 'text', beforeContext: ['const code = order.postcode'], selectedLines: [`const ${id.replace('-', '_')} = Number(code)`], afterContext: [],
        selectedLinesHash: 'a'.repeat(64), contextWindowHash: 'b'.repeat(64), capturedAt: 1, fileLength: 9, source: 'workingTree', isUncommitted: true,
        isUntracked: false, truncated: false, hasBidiControls: false, likelyMinified: false },
      finding: { id: `finding-${id}`, title, summary: `Why ${title}`, severity, category: 'correctness', filePath: 'src/shop.ts', startLine: 9 } }));
  const stored = new Map<string, StoredReviewCommentV1>(findings.map(comment => [comment.id, storePlainReviewCommentFixture(comment)]));
  if (withSecondRound) {
    const id = 'other-round';
    stored.set(id, storePlainReviewCommentFixture(buildReviewCommentFixture({
      id, threadId: id, reviewId, accountId: 'alice', state: 'open', roundOrdinal: 2, reviewTriageStatus: 'accept',
      findingIdentity: 'a'.repeat(64), workspace: { machineId: 'm1', path: '/repo/other' },
      finding: { id, title: 'The other round has its own correction', summary: 'Only round two', severity: 'high', category: 'correctness', filePath: 'src/shop.ts' },
    })));
  }
  let prepared: ReturnType<typeof deriveReviewCommentStructuralMutationV1>['records'] = [];
  let saves = 0;
  let made = 0;
  let bulk: { bulkActionId?: string } = {};
  let answers = true;
  let lostBy: 'request' | 'connection' = 'request';
  let losesReply = false;
  let refuses = false;
  let refusesSaves = false;
  let losesReads = 0;
  let reads = 0;
  let projectRows: Parameters<typeof createPlainProjectAccountRowListFixture>[0] = {};
  const open = await createSessionFilesViewFixture({ serverUrl: `https://${reviewId}.test`, request: async (url, init) => {
    if (!answers) throw lostBy === 'request' ? new TypeError('Failed to fetch') : new ServerReachabilityOfflineError('server_unreachable');
    const requestUrl = new URL(String(url));
    const path = requestUrl.pathname;
    if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture(projectRows));
    if (path === '/v1/reviews/history/list') return Response.json({ matches: [] });
    if (refuses && path.startsWith('/v1/reviews')) return Response.json({ error: 'forbidden' }, { status: 403 });
    if (path === '/v1/reviews/comments') {
      reads += 1;
      if (losesReads > 0) { losesReads -= 1; throw new TypeError('Failed to fetch'); }
      const selected = requestUrl.searchParams.get('commentIds');
      const ids: string[] | null = selected ? JSON.parse(selected) : null;
      return Response.json({ items: [...stored.values()].filter(item => !ids || ids.includes(item.structural.id)), cursor: null });
    }
    if (path.startsWith('/v1/reviews/comments/') && init?.method !== 'POST') {
      const comment = stored.get(decodeURIComponent(path.split('/').at(-1)!));
      return comment ? Response.json({ comment }) : Response.json({}, { status: 404 });
    }
    if (path.endsWith('/mutations/prepare')) {
      if (refusesSaves) return Response.json({ error: 'database_transaction_conflict_exhausted', statusCode: 503 }, { status: 503 });
      const request = ReviewCommentPrepareMutationRequestV1Schema.parse(JSON.parse(String(init?.body)));
      const { mutation } = request;
      const ids = mutation.actionId === 'reviews.comments.bulkTransition' ? mutation.input.commentIds
        : 'commentId' in mutation.input ? [mutation.input.commentId] : [];
      const current = ids.map(id => stored.get(id)!);
      const now = ++saves;
      bulk = mutation.actionId === 'reviews.comments.bulkTransition' ? { bulkActionId: `bulk-${now}` } : {};
      prepared = deriveReviewCommentStructuralMutationV1({ mutation, accountId: 'alice', actor: { kind: 'user', userId: 'alice' },
        current: current.map(item => item.structural), runtime: { now: () => now, createId: prefix => `${prefix}-${now}-${++made}` } })
        .records.map(record => {
          const previous = stored.get(record.structural.id)!;
          return { ...record, previous: { structural: previous.structural,
            source: { v: 1 as const, layout: 'canonical_v1' as const, envelope: previous.sensitiveEnvelope } } };
        });
      return Response.json({ v: 1, receipt: 'receipt', request, records: prepared, replayed: false, failed: [], ...bulk });
    }
    if (path.endsWith('/mutations/commit')) {
      const { records } = ReviewCommentCommitMutationRequestV1Schema.parse(JSON.parse(String(init?.body)));
      const comments = records.map(record => ({ v: 1 as const, sensitiveEnvelope: record.sensitiveEnvelope,
        structural: prepared.find(item => item.structural.id === record.commentId)!.structural }));
      for (const comment of comments) stored.set(comment.structural.id, comment);
      if (losesReply) { losesReply = false; answers = false; throw new TypeError('Failed to fetch'); }
      return Response.json({ v: 1, comments, replayed: false, failed: [], ...bulk });
    }
    return Response.json({}, { status: 404 });
  } });
  // The fixture answers this check itself; a Home that is away doesn't.
  const { pushRuntimeFetchOverlay } = await import('@/utils/system/runtimeFetch');
  pushRuntimeFetchOverlay(next => async (url, init) => {
    if (!answers && new URL(String(url)).pathname === '/v1/auth/ping') throw new TypeError('Failed to fetch');
    return next(url, init);
  });
  fixture = open;
  let secondRound = withSecondRound ? 'completed' : null as 'running' | 'failed' | 'completed' | null;
  const artifactOf = (reviewId: string) => ({ id: reviewId, sourceServerId: open.scope.serverId, title: 'Checkout for Norway', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Checkout for Norway' },
    body: JSON.stringify({ v: 1, rounds: [
      { ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] },
      ...(secondRound ? [{ ordinal: 2, state: secondRound, startedAt: 3, finishedAt: secondRound === 'running' ? null : 4, reviewerIds: [], runs: [] }] : []),
    ] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } satisfies DecryptedArtifact);
  const artifact = artifactOf(reviewId);
  open.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const decision = (id: string) => stored.get(id)!.structural.reviewTriageStatus;
  const pushChangesFromAnotherPerson = async () => {
    const [fixed, rejected] = findings;
    const changed = [
      storePlainReviewCommentFixture({ ...fixed!, state: 'resolved', serverRevision: 2 }),
      storePlainReviewCommentFixture({ ...rejected!, reviewTriageStatus: 'reject', serverRevision: 2,
        transitions: [...rejected!.transitions, { transitionId: 'remote-answer', toState: 'open', reviewTriageStatus: 'reject',
          transitionedAt: 2, transitionedBy: { kind: 'user', userId: 'bob' }, serverRevision: 2 }] }),
      storePlainReviewCommentFixture(buildReviewCommentFixture({
        id: 'arrival', reviewId, accountId: 'alice', state: 'open', roundOrdinal: 1, findingIdentity: 'a'.repeat(64),
        finding: { id: 'arrival', title: 'The cart loses its coupon', summary: 'A new blocker', severity: 'blocker', category: 'correctness' },
      })),
    ];
    for (const comment of changed) stored.set(comment.structural.id, comment);
    await act(async () => publishHomeAccountChange(open.scope.serverId, [reviewId], {
      changeKinds: ['artifact'], artifactKinds: ['review.v1'], feedPageConsumed: true,
      reviewCommentChanges: changed.map(({ structural }) => ({
        reviewId, commentId: structural.id, serverRevision: structural.serverRevision, state: structural.state,
        reviewTriageStatus: structural.reviewTriageStatus,
      })),
    }));
  };
  const setHomeAnswers = async (next: boolean, { changed = true } = {}) => {
    answers = next;
    await act(async () => {
      open.storage.getState().setEndpointConnectivity({ status: next ? 'online' : 'offline', reason: null, attempt: 0, nextRetryAt: null,
        lastConnectedAt: null, lastDisconnectedAt: null, lastErrorMessage: null });
      if (changed) publishHomeAccountChange(open.scope.serverId, undefined, { changeKinds: ['artifact'], artifactKinds: ['review.v1'] });
    });
  };
  /** The Home stops answering before its connection notices. */
  const dropHome = (by: typeof lostBy = 'request') => { answers = false; lostBy = by; };
  const reread = async () => act(async () => publishHomeAccountChange(open.scope.serverId, undefined, { changeKinds: ['artifact'], artifactKinds: ['review.v1'] }));
  let show: (id: string) => void = () => {};
  let showRounds: () => void = () => {};
  /** Reviewers read the work once more while the walk is open; what they found comes with the round. */
  const pushSecondRound = async (state: NonNullable<typeof secondRound>) => {
    secondRound = state;
    if (state === 'completed') {
      const id = 'round-two';
      stored.set(id, storePlainReviewCommentFixture(buildReviewCommentFixture({ id, threadId: id, reviewId, accountId: 'alice', state: 'open', roundOrdinal: 2,
        findingIdentity: 'c'.repeat(64), finding: { id, title: 'The total forgets the discount', summary: 'New in round two', severity: 'high', category: 'correctness', filePath: 'src/shop.ts' } })));
      await act(async () => publishHomeAccountChange(open.scope.serverId, [reviewId], { changeKinds: ['artifact'], artifactKinds: ['review.v1'], feedPageConsumed: true,
        reviewCommentChanges: [{ reviewId, commentId: id, serverRevision: 1, state: 'open' }] }));
    }
    await act(async () => showRounds());
  };
  function Page(props: { oneByOne: boolean; focus?: string }) {
    const [id, setId] = React.useState(reviewId);
    show = setId;
    const [rounds, setRounds] = React.useState(0);
    showRounds = () => setRounds(current => current + 1);
    const shown = React.useMemo(() => id === reviewId && rounds === 0 ? artifact : { ...artifactOf(id), bodyVersion: 1 + rounds, seq: 1 + rounds }, [id, rounds]);
    return <ReviewDetailHost artifact={shown} bodyState="ready" onRetry={() => {}} roundOrdinal={1} oneByOne={props.oneByOne} focusThreadId={props.focus} />;
  }
  /** The Home stores the next answer, and the connection breaks before its reply is back. */
  const loseNextReply = () => { losesReply = true; };
  const refuse = async () => { refuses = true; await reread(); };
  /** This Account has the reviewed folder as a Project whose review instructions already hold one line. */
  const haveProject = (entry: Readonly<{ enabled: boolean }> = { enabled: true }) => {
    const scope = { serverId: open.scope.serverId, accountId: 'alice' };
    const workspaceRef = { id: 'wr_shop', serverId: scope.serverId, machineId: 'm1', rootPath: '/repo/current', projectKey: 'shop', createdAtMs: 1 };
    open.artifacts.replaceStoredRow({ id: 'instructions', ownerAccountId: 'alice', access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
      header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_doc.v2', title: 'Review instructions' }),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, markdown: 'Speak plainly.', createdAtMs: 1, updatedAtMs: 1 }) }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, createdAt: 1, updatedAt: 1, seq: 1 });
    projectRows = { workspaceRefs: [workspaceRef], organizations: [{ key: { kind: 'project-organization', serverId: scope.serverId, projectKey: 'shop' }, revision: 1, value: { promptStack: [
      { id: REVIEW_INSTRUCTIONS_PROJECT_CONTEXT_ENTRY_ID_V1, ref: { kind: 'doc', artifactId: 'instructions' }, enabled: entry.enabled, placement: 'system_append' }] } }] };
    applyProjectAccountRowsFixture(open.storage, projectRows);
  };
  const instructions = () => { const body = open.artifacts.readPlainBody('instructions'); return body ? JSON.parse(body).markdown as string : null; };
  /** Somebody else owns the instructions now; this person can only read them. */
  const takeInstructionsAway = () => {
    open.artifacts.replaceStoredRow({ ...open.artifacts.read('instructions')!, ownerAccountId: 'bob' });
    open.artifacts.seedAccountGrant('instructions', 'alice', 'view');
  };
  return { pushSecondRound, haveProject, instructions, takeInstructionsAway, mutations: () => saves, showOther: async (id: string) => act(async () => show(id)), reread, loseNextReply, refuse, decision, pushChangesFromAnotherPerson, setHomeAnswers, dropHome, render: (oneByOne: boolean, focus?: string) => open.render(<Page oneByOne={oneByOne} focus={focus} />),
    refuseSaves: (next: boolean) => { refusesSaves = next; }, loseReads: (count: number) => { losesReads = count; reads = 0; }, reads: () => reads };
}

it('walks the undecided findings, stops after the blockers and goes on there when it is opened again', async () => {
  const review = await openReview('walk-review');
  let screen = await review.render(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-one')).not.toBeNull());
  // One finding at a time, with the four answers.
  expect(screen.findHostByTestId('review-one:card:blocker-two')).toBeNull();
  for (const answer of ['accept', 'reject', 'defer', 'ask']) expect(screen.findHostByTestId(`review-one:${answer}`)).not.toBeNull();

  await screen.pressByTestIdAsync('review-one:accept');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-two')).not.toBeNull());
  await vi.waitFor(() => expect(review.decision('blocker-one')).toBe('accept'));

  // Leaving in the middle keeps the first answer; the next walk starts at the first undecided finding.
  await screen.unmount();
  screen = await review.render(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-two')).not.toBeNull());
  expect(screen.findHostByTestId('review-one:card:blocker-one')).toBeNull();

  await screen.pressByTestIdAsync('review-one:reject');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:stop')).not.toBeNull());
  expect(screen.findHostByTestId('review-one:left:should-one')).not.toBeNull();
  await screen.pressByTestIdAsync('review-one:go-on');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:should-one')).not.toBeNull());
  await screen.pressByTestIdAsync('review-one:defer');
  // Small remarks stand together as lines, never as cards.
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:small')).not.toBeNull());
  expect(screen.findHostByTestId('review-one:small:small-two')).not.toBeNull();
  expect(screen.findHostByTestId('review-one:card:small-one')).toBeNull();
  expect(screen.getTextContent()).toContain(t('reviewOneByOne.smallHint'));
  expect(screen.getTextContent()).toContain('shop.ts:9');
  await screen.pressByTestIdAsync('review-one:reject');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:last')).not.toBeNull());
  expect(['blocker-two', 'should-one', 'small-one', 'small-two'].map(review.decision)).toEqual(['reject', 'defer', 'reject', 'reject']);
  // Only the finding chosen for a fix goes into the message.
  expect(screen.findHostByTestId('review-one:chosen:blocker-one')).not.toBeNull();
  expect(screen.findHostByTestId('review-one:chosen:blocker-two')).toBeNull();
  await screen.unmount();
});

it('shows one small remark as a card of its own and takes it into the message', async () => {
  const review = await openReview('walk-one-small', false, FINDINGS.filter(([id]) => id === 'should-one' || id === 'small-one'));
  const screen = await review.render(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:should-one')).not.toBeNull());
  await screen.pressByTestIdAsync('review-one:reject');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:small-one')).not.toBeNull());
  expect(screen.getTextContent()).toContain(t('reviewOneByOne.position', { current: 2, total: 2 }));
  await vi.waitFor(() => expect(screen.getTextContent()).toContain('const small_one = Number(code)'));
  expect(screen.findHostByTestId('review-one:ask')).not.toBeNull();
  await screen.pressByTestIdAsync('review-one:accept');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:chosen:small-one')).not.toBeNull());
  // Pressing it there opens its card again.
  await screen.pressByTestIdAsync('review-one:chosen:small-one');
  expect(screen.findHostByTestId('review-one:card:small-one')).not.toBeNull();
  await screen.unmount();
});

it('takes back the last answer and shows that finding again', async () => {
  const review = await openReview('walk-undo');
  const screen = await review.render(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-one')).not.toBeNull());
  await screen.pressByTestIdAsync('review-one:reject');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:undo')?.props.accessibilityState?.disabled).toBe(false));
  await screen.pressByTestIdAsync('review-one:undo');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-one')).not.toBeNull());
  expect(review.decision('blocker-one')).not.toBe('reject');
  await screen.unmount();
});

it('offers the walk on the findings list', async () => {
  const review = await openReview('walk-entry');
  const screen = await review.render(false);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-findings:one-by-one')).not.toBeNull());
  await screen.unmount();
});

it('previews the chosen findings in their folder when another round has accepted findings', async () => {
  const review = await openReview('walk-round-scope', true);
  const screen = await review.render(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-one')).not.toBeNull());
  await screen.pressByTestIdAsync('review-one:accept');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-two')).not.toBeNull());
  await screen.pressByTestIdAsync('review-one:reject');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:stop')).not.toBeNull());
  await screen.pressByTestIdAsync('review-one:later');
  await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('reviewOneByOne.fixesIn', { folder: 'current' })));
  expect(screen.findHostByTestId('review-one:chosen:blocker-one')).not.toBeNull();
  expect(screen.findHostByTestId('review-one:chosen:other-round')).toBeNull();
  // What the person adds stays with the message while they choose more for it.
  act(() => screen.changeTextByTestId('review-one:add', 'Keep the old address format.'));
  await screen.pressByTestIdAsync('review-one:go-through');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:should-one')).not.toBeNull());
  await screen.pressByTestIdAsync('review-one:accept');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:small')).not.toBeNull());
  await screen.pressByTestIdAsync('review-one:reject');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:chosen:should-one')).not.toBeNull());
  expect(screen.findHostByTestId('review-one:add')?.props.value).toBe('Keep the old address format.');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:send')?.props.accessibilityState?.disabled).not.toBe(true));
  await screen.unmount();
});

it('can keep walking when the current finding is fixed elsewhere, and only adds new findings by choice', async () => {
  const review = await openReview('walk-live-changes');
  const screen = await review.render(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-one')).not.toBeNull());
  await review.pushChangesFromAnotherPerson();
  await vi.waitFor(() => expect(screen.findHostByTestId('one-by-one.add-arrived')).not.toBeNull());
  expect(screen.findHostByTestId('review-one:undo')).toBeNull();
  expect(screen.findHostByTestId('review-one:card:arrival')).toBeNull();
  await screen.pressByTestIdAsync('one-by-one.add-arrived');
  expect(screen.findHostByTestId('review-one:go-on')).not.toBeNull();
  await screen.pressByTestIdAsync('review-one:go-on');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:arrival')).not.toBeNull());
  await screen.pressByTestIdAsync('review-one:reject');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:stop')).not.toBeNull());
  await screen.pressByTestIdAsync('review-one:later');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:done')).not.toBeNull());
  expect(screen.findHostByTestId('review-one:send')).toBeNull();
  await screen.unmount();
});

it('offers a round that settles during the walk, says at the end which round the message is about, and opens it only when asked', async () => {
  const review = await openReview('walk-newer-round', false, FINDINGS.slice(0, 2));
  const screen = await review.render(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-one')).not.toBeNull());
  for (const state of ['running', 'failed'] as const) {
    await review.pushSecondRound(state);
    // With several rounds the walk names its own.
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.round', { round: 1 })));
    expect(screen.findHostByTestId('review-one:newer')).toBeNull();
  }
  await screen.pressByTestIdAsync('review-one:accept');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-two')).not.toBeNull());
  await review.pushSecondRound('completed');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:newer')).not.toBeNull());
  // The open card stays, with the answers given before it.
  expect(screen.findHostByTestId('review-one:card:blocker-two')).not.toBeNull();
  expect(screen.getTextContent()).toContain(t('reviewOneByOne.newerRound', { round: 2 }));
  expect(screen.getTextContent()).toContain(t('reviewOneByOne.newerHint', { round: 1 }));
  await screen.pressByTestIdAsync('review-one:reject');
  // The last card offers it as an answer, and the message can go out all the same.
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:look-newer')).not.toBeNull());
  expect(screen.findHostByTestId('review-one:newer')).toBeNull();
  expect(screen.getTextContent()).toContain(t('reviewOneByOne.fromRound', { count: 1, round: 1 }));
  expect(screen.getTextContent()).toContain(t('reviewOneByOne.sendAllTheSame', { count: 1 }));
  expect(screen.findHostByTestId('review-one:chosen:round-two')).toBeNull();
  await screen.pressByTestIdAsync('review-one:look-newer');
  // The new round starts with its own findings, undecided, and offers nothing newer.
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:round-two')).not.toBeNull());
  expect(screen.findHostByTestId('review-one:undo')).toBeNull();
  expect(screen.findHostByTestId('review-one:newer')).toBeNull();
  expect(review.decision('round-two')).toBeUndefined();
  expect(['blocker-one', 'blocker-two'].map(review.decision)).toEqual(['accept', 'reject']);
  await screen.unmount();
});

it('ends a walk with what was put off, not with everything decided', async () => {
  const review = await openReview('walk-later-end', false, FINDINGS.slice(2, 3));
  const screen = await review.render(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:should-one')).not.toBeNull());
  await screen.pressByTestIdAsync('review-one:defer');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:done')).not.toBeNull());
  await vi.waitFor(() => expect(review.decision('should-one')).toBe('defer'));
  expect(screen.getTextContent()).toContain(t('reviewOneByOne.later', { count: 1 }));
  expect(screen.getTextContent()).not.toContain(t('reviewOneByOne.allDecided'));
  await screen.unmount();
});

it('leads to the newer round when nothing of the older one is to be fixed', async () => {
  const review = await openReview('walk-newer-nothing', false, FINDINGS.slice(0, 1));
  const screen = await review.render(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-one')).not.toBeNull());
  await screen.pressByTestIdAsync('review-one:reject');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:done')).not.toBeNull());
  await review.pushSecondRound('completed');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:look-newer')).not.toBeNull());
  expect(screen.findHostByTestId('review-one:send')).toBeNull();
  expect(screen.findHostByTestId('review-one:done')).toBeNull();
  await screen.unmount();
});

it('keeps the open card when its Home stops answering, and goes on there once it answers again', async () => {
  const review = await openReview('walk-offline');
  const screen = await review.render(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-one')).not.toBeNull());
  const disabled = (id: string) => screen.findHostByTestId(`review-one:${id}`)?.props.accessibilityState?.disabled === true;
  // The first answer still goes out; the Home is already gone.
  review.dropHome();
  await screen.pressByTestIdAsync('review-one:accept');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-two')).not.toBeNull());
  await review.setHomeAnswers(false);
  await vi.waitFor(() => expect(screen.findHostByTestId('home-unreachable')).not.toBeNull());
  expect(screen.findHostByTestId('review-one:card:blocker-two')).not.toBeNull();
  expect(screen.findHostByTestId('review-detail:comments-retry')).toBeNull();
  // The line above says it once: neither the lost answer nor the finding's history repeats it.
  const expectSaidOnce = () => {
    for (const again of ['errors.networkError', 'settingsPlugins.targetSelection.unreachableThisHome'] as const) expect(screen.getTextContent()).not.toContain(t(again));
    expect(screen.findHostByTestId('review-finding-seen-retry:blocker-two')).toBeNull();
  };
  expectSaidOnce();
  for (const answer of ['accept', 'reject', 'defer', 'ask']) expect(disabled(answer)).toBe(true);

  await review.setHomeAnswers(true);
  await vi.waitFor(() => expect(disabled('accept')).toBe(false));
  expect(screen.findHostByTestId('review-one:card:blocker-two')).not.toBeNull();
  expect(screen.findHostByTestId('home-unreachable')).toBeNull();
  await vi.waitFor(expectSaidOnce);
  // The answer that didn't get through is still open, and the next one is kept.
  expect(review.decision('blocker-one')).not.toBe('accept');
  await screen.pressByTestIdAsync('review-one:reject');
  await vi.waitFor(() => expect(review.decision('blocker-two')).toBe('reject'));
  await screen.unmount();
});

it('counts the findings the same way in words and in bars, and shows the lines each one is about', async () => {
  const review = await openReview('walk-position');
  const screen = await review.render(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-one')).not.toBeNull());
  const bars = () => ['decided', 'aside', 'current', 'open'].flatMap(state => screen.findAllHostsByTestId(`review-one:bar:${state}`).map(() => state));
  const at = (current: number) => {
    expect(screen.getTextContent()).toContain(t('reviewOneByOne.position', { current, total: FINDINGS.length }));
    expect(bars()).toHaveLength(FINDINGS.length);
  };
  at(1);
  expect(bars()).toEqual(['current', 'open', 'open', 'open', 'open', 'open']);
  await vi.waitFor(() => expect(screen.getTextContent()).toContain('const blocker_one = Number(code)'));
  await screen.pressByTestIdAsync('review-one:accept');
  await screen.pressByTestIdAsync('review-one:reject');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:stop')).not.toBeNull());
  await screen.pressByTestIdAsync('review-one:go-on');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:should-one')).not.toBeNull());
  at(3);
  expect(bars()).toEqual(['decided', 'aside', 'current', 'open', 'open', 'open']);
  // A decided finding's bar leads back to it; one that is still to come has nothing to press.
  expect(screen.findHostByTestId('review-one:bar-press:small-one')).toBeNull();
  await screen.pressByTestIdAsync('review-one:bar-press:blocker-two');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-two')).not.toBeNull());
  expect(screen.findHostByTestId('review-one:reject')?.props['aria-pressed']).toBe(true);
  await screen.unmount();
});

it('does not count an answer as saved while its reply is missing', async () => {
  const review = await openReview('walk-lost-reply');
  const screen = await review.render(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-one')).not.toBeNull());
  review.loseNextReply();
  await screen.pressByTestIdAsync('review-one:accept');
  await vi.waitFor(() => expect(review.decision('blocker-one')).toBe('accept'));
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-two')).not.toBeNull());
  await vi.waitFor(() => expect(screen.findAllHostsByTestId('review-one:bar:decided')).toHaveLength(0));
  // The Home had stored it after all: what it says on the next read counts.
  await review.setHomeAnswers(true);
  await vi.waitFor(() => expect(screen.findAllHostsByTestId('review-one:bar:decided')).toHaveLength(1));
  await screen.unmount();
});

it('says that the Review can no longer be read instead of leaving the old card alone', async () => {
  const review = await openReview('walk-refused');
  const screen = await review.render(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-one')).not.toBeNull());
  await review.refuse();
  await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:comments-retry')).not.toBeNull());
  await screen.unmount();
});

it('never shows the card of one Review on another while the Home is away', async () => {
  const review = await openReview('walk-first');
  const screen = await review.render(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-one')).not.toBeNull());
  await review.setHomeAnswers(false);
  await vi.waitFor(() => expect(screen.findHostByTestId('home-unreachable')).not.toBeNull());
  await review.showOther('walk-second');
  expect(screen.findHostByTestId('review-one:card:blocker-one')).toBeNull();
  await screen.unmount();
});

it('reopens the message with the text and findings that were being edited', async () => {
  const review = await openReview('walk-resume-message');
  let screen = await review.render(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-one')).not.toBeNull());
  await screen.pressByTestIdAsync('review-one:accept');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-two')).not.toBeNull());
  await screen.pressByTestIdAsync('review-one:reject');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:stop')).not.toBeNull());
  await screen.pressByTestIdAsync('review-one:later');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:send')?.props.accessibilityState?.disabled).toBe(false));
  act(() => screen.changeTextByTestId('review-one:add', 'Keep the old address format.'));
  await review.pushChangesFromAnotherPerson();
  await vi.waitFor(() => expect(screen.findHostByTestId('one-by-one.add-arrived')).not.toBeNull());
  expect(screen.findHostByTestId('review-one:chosen:blocker-one')).not.toBeNull();
  expect(screen.findHostByTestId('review-one:add')?.props.value).toBe('Keep the old address format.');
  await screen.unmount();

  screen = await review.render(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:add')?.props.value).toBe('Keep the old address format.'));
  expect(screen.findHostByTestId('review-one:chosen:blocker-one')).not.toBeNull();
  expect(screen.findHostByTestId('review-one:chosen:blocker-two')).toBeNull();
  expect(screen.findHostByTestId('review-one:chosen:arrival')).toBeNull();
  await screen.unmount();
});

it('saves one decision for two quick presses on the last finding and can undo it', async () => {
  const review = await openReview('walk-last-quick-answer', false, [FINDINGS[0]]);
  const screen = await review.render(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-one')).not.toBeNull());
  await act(async () => {
    screen.pressByTestId('review-one:accept');
    screen.pressByTestId('review-one:accept');
  });
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:chosen:blocker-one')).not.toBeNull());
  expect(review.decision('blocker-one')).toBe('accept');
  expect(review.mutations()).toBe(1);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:undo')?.props.accessibilityState?.disabled).toBe(false));
  await screen.pressByTestIdAsync('review-one:undo');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-one')).not.toBeNull());
  expect(review.decision('blocker-one')).not.toBe('accept');
  await screen.unmount();
});

it('keeps a single current card and an aggregate progress indicator for 200 findings', async () => {
  const extra = Array.from({ length: 198 }, (_, i) => [`more-${i}`, 'high', `Finding ${i}`] as const);
  const review = await openReview('walk-200', false, [FINDINGS[0], FINDINGS[1], ...extra]);
  const screen = await review.render(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-one')).not.toBeNull());
  const progress = (current: number) => {
    expect(screen.findHostByTestId('review-one:bars')?.props.accessibilityRole).toBe('progressbar');
    expect(screen.findHostByTestId('review-one:bars')?.props.accessibilityLabel).toBe(t('welcome.stepProgressAccessibilityLabel', { current, total: 200 }));
    expect(screen.findHostByTestId('review-one:card:more-197')).toBeNull();
  };
  progress(1);
  await screen.pressByTestIdAsync('review-one:accept');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-two')).not.toBeNull());
  await vi.waitFor(() => progress(2));
  await review.pushChangesFromAnotherPerson();
  await vi.waitFor(() => expect(screen.findHostByTestId('one-by-one.add-arrived')).not.toBeNull());
  expect(screen.findHostByTestId('review-one:card:blocker-two')).not.toBeNull();
  expect(screen.findHostByTestId('review-one:card:arrival')).toBeNull();
  progress(2);
  await screen.unmount();
});

/** Leaves every finding of a short walk, which ends on the last card. */
async function leaveAll(review: Awaited<ReturnType<typeof openReview>>, ids: readonly string[]) {
  const screen = await review.render(true);
  for (const id of ids) {
    await vi.waitFor(() => expect(screen.findHostByTestId(`review-one:card:${id}`)).not.toBeNull());
    await screen.pressByTestIdAsync('review-one:reject');
  }
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:last')).not.toBeNull());
  await vi.waitFor(() => expect(ids.map(review.decision)).toEqual(ids.map(() => 'reject')));
  return screen;
}
type WalkScreen = Awaited<ReturnType<typeof leaveAll>>;
const openLeaveKind = async (screen: WalkScreen) => {
  await vi.waitFor(() => {
    const link = screen.findHostByTestId('review-one:leave-kind');
    expect(link).not.toBeNull();
    expect(link?.props.accessibilityState?.disabled).not.toBe(true);
  });
  await screen.pressByTestIdAsync('review-one:leave-kind');
};
const ONE = FINDINGS.filter(([id]) => id === 'should-one');
const TWO = FINDINGS.filter(([id]) => id === 'should-one' || id === 'small-one');

it('writes a left finding into the review instructions in the words the person gave it, and leads to them', async () => {
  const review = await openReview('walk-leave-kind', false, ONE);
  review.haveProject();
  const screen = await leaveAll(review, ['should-one']);
  await openLeaveKind(screen);
  expect(screen.findHostByTestId('review-one:leave-kind-draft')?.props.value).toBe(t('reviewOneByOne.leaveKindProposal', { title: 'The message stays English' }));
  expect(screen.getTextContent()).toContain(t('reviewOneByOne.leaveKindForYou'));
  // One rule stays one line.
  act(() => screen.changeTextByTestId('review-one:leave-kind-draft', 'Leave messages\nin English.'));
  await screen.pressByTestIdAsync('review-one:leave-kind-save');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:leave-kind-saved')).not.toBeNull());
  expect(review.instructions()).toBe('Speak plainly.\nLeave messages in English.');
  await screen.pressByTestIdAsync('review-one:leave-kind-context');
  const { useRouter } = await import('expo-router');
  expect(vi.mocked(useRouter().push)).toHaveBeenLastCalledWith(expect.stringMatching(/^\/projects\/wr_shop\/context\?/));
  await screen.unmount();
});

it('asks which one is meant when several findings were left', async () => {
  const review = await openReview('walk-leave-kind-several', false, TWO);
  review.haveProject();
  const screen = await leaveAll(review, ['should-one', 'small-one']);
  await openLeaveKind(screen);
  await vi.waitFor(async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(screen.findHostByTestId('review-one:leave-kind:small-one')).not.toBeNull();
  });
  await screen.pressByTestIdAsync('review-one:leave-kind:small-one');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:leave-kind-draft')?.props.value)
    .toBe(t('reviewOneByOne.leaveKindProposal', { title: 'Two words for one thing' })));
  await screen.unmount();
});

it('keeps the sentence and says why when it could not be saved', async () => {
  const review = await openReview('walk-leave-kind-refused', false, ONE);
  review.haveProject();
  const screen = await leaveAll(review, ['should-one']);
  await openLeaveKind(screen);
  act(() => screen.changeTextByTestId('review-one:leave-kind-draft', 'Leave messages in English.'));
  review.takeInstructionsAway();
  await screen.pressByTestIdAsync('review-one:leave-kind-save');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:leave-kind-refused')).not.toBeNull());
  expect(screen.getTextContent()).toContain(t('contextPages.project.refused'));
  expect(screen.findHostByTestId('review-one:leave-kind-draft')?.props.value).toBe('Leave messages in English.');
  expect(screen.findHostByTestId('review-one:leave-kind-context')).not.toBeNull();
  expect(review.instructions()).toBe('Speak plainly.');
  await screen.unmount();
});

it('says that the instructions are turned off and leads to them instead of taking a sentence', async () => {
  const review = await openReview('walk-leave-kind-off', false, ONE);
  review.haveProject({ enabled: false });
  const screen = await leaveAll(review, ['should-one']);
  await openLeaveKind(screen);
  expect(screen.getTextContent()).toContain(t('reviewOneByOne.leaveKindOff'));
  expect(screen.findHostByTestId('review-one:leave-kind-context')).not.toBeNull();
  expect(screen.findHostByTestId('review-one:leave-kind-draft')).toBeNull();
  await screen.unmount();
});

it('offers nothing to keep when the reviewed folder is no Project here', async () => {
  const review = await openReview('walk-leave-kind-no-project', false, ONE);
  const screen = await leaveAll(review, ['should-one']);
  expect(screen.findHostByTestId('review-one:rest')).not.toBeNull();
  expect(screen.findHostByTestId('review-one:leave-kind')).toBeNull();
  await screen.unmount();
});

const NOT_SAVED = 'review-findings:choice-not-saved';
const expectWithin = (screen: { findAllHostsByTestId: (id: string) => { parent: unknown }[] }, place: string, count = 1) => {
  const said = screen.findAllHostsByTestId(NOT_SAVED);
  expect(said).toHaveLength(count);
  const places = said.map(node => {
    for (let at = node as { parent: unknown; props?: { testID?: string } } | null; at; at = at.parent as typeof at) if (at.props?.testID === place) return place;
    return 'elsewhere';
  });
  expect(places).toContain(place);
};

it.each([
  { name: 'in the list', wide: 1440, press: 'review-finding-triage:blocker-two:reject', place: 'review-finding:blocker-two' },
  { name: 'on its own page', wide: 390, press: 'review-detail:decision:reject', place: 'review-detail:finding-page' },
])('says $name that the connection lost a choice, and still says it after the Home answers', async ({ name, wide, press, place }) => {
  width = wide;
  const review = await openReview(`choice-lost-${name.replaceAll(' ', '-')}`);
  const screen = await review.render(false, 'blocker-two');
  await vi.waitFor(() => expect(screen.findHostByTestId(press)).not.toBeNull());
  review.dropHome();
  await screen.pressByTestIdAsync(press);
  await vi.waitFor(() => expectWithin(screen, place));
  await review.setHomeAnswers(false);
  // The page names the unreachable Home once; the finding says only what became of its choice.
  await vi.waitFor(() => expect(screen.findAllHostsByTestId('home-unreachable')).toHaveLength(1));
  expectWithin(screen, place);
  expect(screen.getTextContent()).not.toContain(t('settingsPlugins.targetSelection.unreachableThisHome'));
  expect(screen.findHostByTestId('review-detail:comments-retry')).toBeNull();

  await review.setHomeAnswers(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('home-unreachable')).toBeNull());
  expectWithin(screen, place);
  // Nothing was sent again by itself.
  expect(review.mutations()).toBe(0);
  await screen.pressByTestIdAsync('review-findings:choice-retry');
  await vi.waitFor(() => expect(review.decision('blocker-two')).toBe('reject'));
  await vi.waitFor(() => expect(screen.findHostByTestId(NOT_SAVED)).toBeNull());
  await screen.unmount();
});

it('says each choice the Home refused to save at its own finding, opened or not, until the person chooses otherwise', async () => {
  width = 1440;
  const review = await openReview('choice-refused');
  const screen = await review.render(false, 'blocker-one');
  const decide = (id: string, decision: string) => screen.pressByTestIdAsync(`review-finding-triage:${id}:${decision}`);
  const toggle = (id: string) => screen.pressByTestIdAsync(`review-finding-toggle:${id}`);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-finding-triage:blocker-one:reject')).not.toBeNull());
  review.refuseSaves(true);
  await decide('blocker-one', 'reject');
  await vi.waitFor(() => expectWithin(screen, 'review-finding:blocker-one'));
  await toggle('blocker-two');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-finding-triage:blocker-two:reject')).not.toBeNull());
  await decide('blocker-two', 'defer');
  await vi.waitFor(() => expectWithin(screen, 'review-finding:blocker-two', 2));
  review.refuseSaves(false);
  await decide('blocker-two', 'accept');
  await vi.waitFor(() => expect(review.decision('blocker-two')).toBe('accept'));
  await vi.waitFor(() => expect(screen.findAllHostsByTestId(NOT_SAVED)).toHaveLength(1));
  expect(review.decision('blocker-one')).not.toBe('reject');
  await screen.unmount();
});

it('names the finding whose choice was lost while the next card is shown', async () => {
  const review = await openReview('walk-choice-refused');
  const screen = await review.render(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-one')).not.toBeNull());
  review.refuseSaves(true);
  await screen.pressByTestIdAsync('review-one:accept');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-two')).not.toBeNull());
  await vi.waitFor(() => expect(screen.findAllHostsByTestId(NOT_SAVED)).toHaveLength(1));
  expect(screen.getTextContent()).toContain(FINDINGS[0][2]);
  review.refuseSaves(false);
  await screen.pressByTestIdAsync('review-findings:choice-retry');
  await vi.waitFor(() => expect(review.decision('blocker-one')).toBe('accept'));
  await vi.waitFor(() => expect(screen.findHostByTestId(NOT_SAVED)).toBeNull());
  await screen.unmount();
});

// The request itself breaks, or the connection already knows that its Home is gone and doesn't send it.
it.each(['request', 'connection'] as const)('reads the findings again by itself once after the %s lost them, and otherwise says in words what is missing', async by => {
  width = 1440;
  const review = await openReview(`read-lost-${by}`);
  const screen = await review.render(false, 'blocker-one');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-finding-triage:blocker-one:reject')).not.toBeNull());
  review.dropHome(by);
  await review.reread();
  await review.setHomeAnswers(false);
  await vi.waitFor(() => expect(screen.findHostByTestId('home-unreachable')).not.toBeNull());
  expect(screen.findHostByTestId('review-detail:comments-retry')).toBeNull();
  // Nothing changed meanwhile, so no change asks for the findings: the lost read itself has to come back.
  await review.setHomeAnswers(true, { changed: false });
  await vi.waitFor(() => {
    expect(screen.findHostByTestId('home-unreachable')).toBeNull();
    expect(screen.findHostByTestId('review-detail:comments-retry')).toBeNull();
  });
  // A Home that answers but keeps losing this read is the person's to ask again; the opened finding stays.
  review.loseReads(99);
  await review.reread();
  await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('runPage.review.findingsUnavailable')));
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 600)); });
  await settle();
  const asked = review.reads();
  await settle();
  expect(review.reads()).toBe(asked);
  expect(screen.findHostByTestId('review-finding-triage:blocker-one:reject')).not.toBeNull();
  review.loseReads(0);
  await screen.pressByTestIdAsync('review-detail:comments-retry');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:comments-retry')).toBeNull());
  await screen.unmount();
});
