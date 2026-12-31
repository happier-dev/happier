import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import type { ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { readReviewTryItAddedExpectationV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import type { SessionMessageSendResultV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { WorkflowProgressEnvelopeV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';

import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { standardCleanup } from '@/dev/testkit';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
const { ReviewDetailHost } = await import('./ReviewDetailHost');
await import('../tryIt/ReviewTryItReport');

const runId = '33333333-3333-4333-8333-333333333333';
const rootId = '33333333-3333-4333-8333-333333333300';
const testers = ['qa', 'codex'];
const sessionOf = (reviewerId: string) => `session-${reviewerId}`;
const SENTENCE = 'Empty sidebar when nothing is saved';

type Sent = Readonly<{ sessionId: string; localId: string; message: string; messageMeta: { displayText: string } }>;
type ReadableArtifact = Extract<DecryptedArtifact, { isDecrypted: true }>;
type Round = ReviewArtifactV1['rounds'][number];
type Fixture = Awaited<ReturnType<typeof createSessionFilesViewFixture>>;
let fixture: Fixture | undefined;
afterEach(async () => { standardCleanup(); await fixture?.dispose(); fixture = undefined; });

/** One tester's running step, as its Workflow run stores it. */
function testerStep(reviewerId: string, index: number) {
  const id = `33333333-3333-4333-8333-33333333331${index}`;
  const row = createWorkflowInvocationIndexFixture({ id, runId, sequence: String(index + 1), parentRecordId: rootId, memberOrdinal: String(index),
    lifecycle: 'running', contentRevision: '1' });
  const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', blockKind: 'step',
    invocationPath: { blockId: reviewerId, scope: [] }, attempt: '0', logicalInvocationRecordId: id,
    execution: { kind: 'session', sessionId: sessionOf(reviewerId), localInputId: `input-${reviewerId}` } });
  return { row, envelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'invocation_progress', accountId: 'alice', runId, recordId: id, sequence: row.sequence,
      parentRecordId: row.parentRecordId, memberOrdinal: row.memberOrdinal, attempt: row.attempt }, progress })) };
}

/** `stored`: what the testers' Sessions keep, so a second page over the same Home reads what the first one sent. */
async function open(name: string, options: Readonly<{ access?: 'view'; stored?: Sent[]; refuse?: () => boolean }> = {}) {
  const reviewId = `adding-${name}`;
  const stored = options.stored ?? [];
  const steps = testers.map(testerStep);
  const home = await createSessionFilesViewFixture({ serverUrl: `https://adding-${name}.test`,
    sendMessage: async (payload): Promise<SessionMessageSendResultV1> => {
      const sent = payload as Sent;
      if (options.refuse?.()) return { status: 'rejected', code: 'session_input_unauthorized' };
      stored.push(sent);
      return { status: 'accepted', localId: sent.localId };
    },
    request: createSessionReadBatchFetchBoundary(async (url, init) => {
      const { pathname } = new URL(String(url));
      if (pathname === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
      const session = /^\/v[12]\/sessions\/(session-[a-z]+)(\/messages)?$/.exec(pathname);
      if (session && (init?.method ?? 'GET') === 'GET') return session[2]
        ? Response.json({ messages: stored.filter(sent => sent.sessionId === session[1]).map((sent, index) => ({ id: `m${index}`, seq: index + 1, localId: sent.localId,
          createdAt: 1, updatedAt: 1, messageRole: 'user', content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: sent.message }, meta: sent.messageMeta } } })), hasMore: false })
        : Response.json(createPlainSessionByIdResponseFixture({ ...createSessionFixture({ id: session[1]!, active: true,
          metadata: { path: '/workspace', machineId: 'm1', host: 'tester.local' } }), pendingCount: 0, pendingVersion: 0 }));
      if (pathname !== '/v3/automations/runs/workflow-storage') return Response.json({}, { status: 404 });
      const input = JSON.parse(String(init?.body)) as { operation?: string; progressEnvelopes?: boolean };
      if (input.operation !== 'invocations.list') return Response.json({}, { status: 404 });
      return Response.json({ invocations: steps.map(step => step.row), parentRevision: 1, ...(input.progressEnvelopes ? {
        keyCensus: WorkflowRunRecipientCensusResponseV1Schema.parse({ runId, ownerAccountId: 'alice', access: 'owner',
          encryptionMode: 'plain', dataEncryptionKey: null, callerDataEncryptionKey: null, visibleTeamId: null, recipients: [],
          ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        progressEnvelopesByInvocationId: Object.fromEntries(steps.map(step => [step.row.id, step.envelope])) } : {}) });
    }) });
  fixture = home;
  const { getStorage } = await import('@/sync/domains/state/storage');
  const { workflowRunRowFromSummary } = await import('@/sync/store/domains/workflowRuns');
  getStorage().getState().upsertWorkflowRuns([workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id: runId, ownerAccountId: 'alice', state: 'running', machineId: 'm1' }))]);
  const artifactOf = (round: Partial<Round>, bodyVersion: number): ReadableArtifact => ({ id: reviewId, sourceServerId: home.scope.serverId, title: 'Add saved filters', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Add saved filters' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'running', startedAt: 1, finishedAt: null, reviewerIds: testers, tryItReviewerIds: testers,
      reviewerDisplayNames: { qa: 'QA', codex: 'Codex' }, runs: [{ kind: 'workflow', runId }], ...round }] }),
    ownerAccountId: 'alice', access: options.access ?? 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion, seq: bodyVersion, createdAt: 1, updatedAt: bodyVersion });
  const page = (artifact: ReadableArtifact) => {
    home.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
    return <ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />;
  };
  const screen = await home.render(page(artifactOf({}, 1)));
  return { screen, stored, reviewId,
    settle: (round: Partial<Round>) => act(async () => { await screen.update(home.wrap(page(artifactOf({ state: 'completed', finishedAt: 2, ...round }, 2)))); }) };
}
type Opened = Awaited<ReturnType<typeof open>>;

async function openField({ screen }: Opened) {
  await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:tab:qa')).not.toBeNull());
  await screen.pressByTestIdAsync('review-detail:tab:qa');
  await screen.pressByTestIdAsync('review-try-it:add');
}
const input = ({ screen }: Opened) => screen.findByTestId('review-try-it:add-input')!;
const type = (opened: Opened, text: string) => act(async () => { input(opened).props.onChangeText(text); });
const enter = (opened: Opened) => act(async () => { input(opened).props.onSubmitEditing(); });

const reported = (reviewId: string, sent: Sent): Partial<Round> => {
  const { scenarioId, title } = readReviewTryItAddedExpectationV1({ reviewId, roundOrdinal: 1 }, { localId: sent.localId, displayText: sent.messageMeta.displayText })!;
  return { reviewerOutcomes: testers.map(reviewerId => ({ reviewerId, outcome: 'completed' as const, tryIt: { v: 1 as const, recordings: [], notCovered: [],
    targets: [{ targetId: 'desktop', kind: 'browser' as const }], scenarios: [{ scenarioId, title }],
    steps: [{ scenarioId, stepId: 'empty-1', targetId: 'desktop', occurrence: 1, attempt: 1, title: 'Open the sidebar', verdict: 'passed' as const, actions: [], moments: [] }] } })) };
};

it('gives every running tester an expectation, keeps it for a page opened again, and shows it in the report', async () => {
  const first = await open('both');
  await openField(first);
  await type(first, SENTENCE);
  await enter(first);
  await vi.waitFor(() => expect(first.stored.map(sent => sent.sessionId)).toEqual(testers.map(sessionOf)));
  // The same expectation for both, so their reports speak of one.
  expect(new Set(first.stored.map(sent => sent.localId)).size).toBe(1);
  expect(first.stored[0]!.messageMeta.displayText).toBe(SENTENCE);
  await vi.waitFor(() => expect(first.screen.getTextContent()).toContain(SENTENCE));
  expect(input(first).props.value).toBe('');
  await first.settle(reported(first.reviewId, first.stored[0]!));
  await vi.waitFor(() => expect(first.screen.findHostByTestId('review-try-it:outline')).not.toBeNull());
  expect(first.screen.getTextContent()).toContain(SENTENCE);
  expect(first.screen.findHostByTestId('review-try-it:added')).toBeNull();
  const stored = first.stored;
  await first.screen.unmount();
  standardCleanup();
  await fixture?.dispose();

  const second = await open('both', { stored });
  try {
    await vi.waitFor(() => expect(second.screen.findHostByTestId('review-detail:tab:qa')).not.toBeNull());
    await second.screen.pressByTestIdAsync('review-detail:tab:qa');
    await vi.waitFor(() => expect(second.screen.getTextContent().split(SENTENCE)).toHaveLength(2));
  } finally { await second.screen.unmount(); }
});

it('says that a sentence was not tried when the round ends first, whether it was sent or still being typed', async () => {
  const opened = await open('late');
  await openField(opened);
  await type(opened, SENTENCE);
  await enter(opened);
  await vi.waitFor(() => expect(opened.stored).toHaveLength(2));
  await type(opened, 'Works offline');
  await opened.settle({ state: 'failed', reviewerOutcomes: testers.map(reviewerId => ({ reviewerId, outcome: 'failed' as const })) });
  await vi.waitFor(() => expect(opened.screen.findHostByTestId('review-try-it:added-missed')).not.toBeNull());
  try {
    expect(opened.screen.getTextContent()).toContain(SENTENCE);
    expect(opened.screen.getTextContent()).toContain('Works offline');
    expect(opened.screen.findByTestId('review-try-it:add-input')).toBeNull();
  } finally { await opened.screen.unmount(); }
});

it('keeps a refused sentence in its field, and the second try is the same expectation', async () => {
  let refused = true;
  const opened = await open('refused', { refuse: () => refused });
  await openField(opened);
  await type(opened, SENTENCE);
  await enter(opened);
  try {
    await vi.waitFor(() => expect(opened.screen.findHostByTestId('review-try-it:add-input.error')).not.toBeNull());
    expect(input(opened).props.value).toBe(SENTENCE);
    refused = false;
    await enter(opened);
    await vi.waitFor(() => expect(input(opened).props.value).toBe(''));
    expect(opened.stored).toHaveLength(2);
  } finally { await opened.screen.unmount(); }
});

it('offers a reader no field', async () => {
  const { screen } = await open('reader', { access: 'view' });
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:tab:runs')).not.toBeNull());
    expect(screen.findHostByTestId('review-detail:tab:qa')).toBeNull();
  } finally { await screen.unmount(); }
});
