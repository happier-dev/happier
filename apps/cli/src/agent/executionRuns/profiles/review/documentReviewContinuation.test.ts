import axios from 'axios';
import { x25519 } from '@noble/curves/ed25519';
import tweetnacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';

import { withArtifactExcerptV1 } from '@happier-dev/protocol/artifacts/artifactExcerptV1';
import { REVIEW_COMMENT_PRINCIPAL_HEADER_V1, ReviewCommentActionInputSchemasV1,
  ReviewCommentActionOutputSchemasV1, ReviewCommentPrincipalHeaderV1Schema } from '@happier-dev/protocol/reviews/comments/actions';
import { ReviewCommentCommitMutationRequestV1Schema, ReviewCommentPrepareMutationRequestV1Schema } from '@happier-dev/protocol/reviews/comments/mutation';
import { buildReviewTriageTransitionRequestV1 } from '@happier-dev/protocol/reviews/comments/triageTransition';
import { ReviewCommentMutationBatchRequestV1Schema } from '@happier-dev/protocol/reviews/comments/transport';
import { prepareReviewRoundV1 } from '@happier-dev/protocol/reviews/prepareReviewRoundV1';
import { materializeReviewDocumentEditionV1 } from '@happier-dev/protocol/reviews/reviewKindsV1';
import { reviewReviewerIdsForStartV1, ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';

import { createCliReviewCommentActionExecutorForReview, type ReviewCommentActionExecutor } from '@/agent/reviews/comments/executor';
import type { ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { createInMemoryReviewRecordPortV1 } from '../../../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { createReviewCommentOperations } from '../../../../../../server/sources/app/reviews/comments/operations';
import { createInMemoryReviewCommentStore } from '../../../../../../server/sources/app/reviews/comments/store';
import { initEncrypt } from '../../../../../../server/sources/modules/encrypt';
import { documentFindingVersion, placeDocumentFindings, projectDocumentReviewFindings } from '../../../../../../ui/sources/components/artifacts/review/documentFindings';
import { countOpenReviewFindings, projectReviewFindingRoots, readReviewFindingStanding } from '../../../../../../ui/sources/components/reviews/finding/reviewFindingRoots';
import { createReviewRunCommentService } from './reviewComments';

const accountId = 'account-1';
const reviewId = 'release-review';
const workspace = { machineId: 'machine-1', path: '/repo' };
const signingKey = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(7));

afterEach(() => vi.restoreAllMocks());

async function setup(mode: 'plain' | 'e2ee') {
  await initEncrypt('document-review-continuation-test');
  const records = createInMemoryReviewRecordPortV1();
  const comments = createInMemoryReviewCommentStore();
  let id = 0;
  const operations = createReviewCommentOperations(comments, { now: () => 10 + id, createId: prefix => `${prefix}-${++id}` });
  const machineKey = new Uint8Array(32).fill(37);
  const credentials = { token: 'token-1', encryption: mode === 'e2ee'
    ? { type: 'dataKey' as const, machineKey, publicKey: x25519.getPublicKey(machineKey) } : null };
  const key = await createResourceDataKey({ suite: 'legacy', purpose: 'artifact', credentials, mode });
  const encode = (value: unknown) => key.mode === 'plain' ? encodePlainArtifactStoredContent(value)
    : encodeBase64(encryptWithDataKey(value, key.dataKey));
  const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => mode });

  // Replace HTTP authentication and Artifact storage. Reads and mutations still pass
  // through the CLI resource codec and canonical server Review Comment store.
  const principal = (boundReviewId: string, header?: unknown) => {
    const signed = typeof header === 'string'
      ? ReviewCommentPrincipalHeaderV1Schema.parse(JSON.parse(Buffer.from(header, 'base64url').toString('utf8')))
      : undefined;
    return {
      accountId, actor: signed?.actor ?? { kind: 'user' as const, userId: accountId }, currentIntent: signed?.currentIntent,
      signedMachineId: workspace.machineId, storageMode: mode,
      reviewAccess: { reviewId: boundReviewId, ownerAccountId: accountId, level: 'owner' as const, encryptionMode: mode,
        currentRoundOrdinal: records.readMetadata(boundReviewId)?.currentRoundOrdinal },
    };
  };
  vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    const path = new URL(url).pathname;
    if (path === '/v1/reviews/comments') {
      const { stored: _stored, ...query } = (config?.params ?? {}) as Record<string, unknown>;
      const input = ReviewCommentActionInputSchemasV1['reviews.comments.list'].parse(query);
      return { status: 200, data: await operations.listStored({ ...principal(input.reviewId!), input }) };
    }
    const artifactId = path.split('/').at(-1)!;
    expect(path).toBe(`/v1/artifacts/${artifactId}`);
    return { status: 200, data: { id: artifactId, ownerAccountId: accountId, access: 'owner', publicAudience: 'none',
      encryptionMode: mode, dataEncryptionKey: key.dataEncryptionKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: encode({ title: 'Release Review' }), body: encode({ body: '{}' }),
      headerVersion: 1, bodyVersion: 1,
      seq: 1, createdAt: 1, updatedAt: 1 } };
  });
  const receipts = new Map<string, string>();
  vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/prepareBatch')) {
      const { items } = ReviewCommentMutationBatchRequestV1Schema.parse(body);
      const admitted = items.map(item => {
        const input = ReviewCommentPrepareMutationRequestV1Schema.parse(item.input);
        if (input.mutation.actionId !== 'reviews.comments.create') throw new Error('Expected a create');
        return { input, principal: principal(input.mutation.input.reviewId!, item.principalHeader) };
      });
      const prepared = await operations.prepareCreateBatch(admitted);
      prepared.forEach((result, index) => {
        if (result.ok) receipts.set(result.value.receipt, admitted[index]!.principal.reviewAccess.reviewId);
      });
      return { status: 200, data: { items: prepared } };
    }
    if (path.endsWith('/commitBatch')) {
      const { items } = ReviewCommentMutationBatchRequestV1Schema.parse(body);
      return { status: 200, data: { items: await operations.commitCreateBatch(items.map(item => {
        const input = ReviewCommentCommitMutationRequestV1Schema.parse(item.input);
        return { input, principal: principal(receipts.get(input.receipt)!, item.principalHeader) };
      })) } };
    }
    const header = config?.headers?.[REVIEW_COMMENT_PRINCIPAL_HEADER_V1];
    if (path.endsWith('/prepare')) {
      const input = ReviewCommentPrepareMutationRequestV1Schema.parse(body);
      return { status: 200, data: await operations.prepareMutation({ ...principal(reviewId, header), input }) };
    }
    expect(path).toBe('/v1/reviews/comments/mutations/commit');
    const input = ReviewCommentCommitMutationRequestV1Schema.parse(body);
    return { status: 200, data: await operations.commitMutation({ ...principal(reviewId, header), input }) };
  });
  const transport = createCliReviewCommentActionExecutorForReview({
    accountId, store, resolvePrincipalSigningContext: async () => ({
      machineId: workspace.machineId, installationId: 'installation-1',
      privateKeyBase64Url: Buffer.from(signingKey.secretKey).toString('base64url'),
    }),
  });
  const authorizationHeaders = async () => ({ Authorization: 'Bearer token-1' });
  const execute: ReviewCommentActionExecutor = (actionId, input, options) => transport(actionId, input, { ...options, authorizationHeaders });
  execute.createBatch = (items, options) => transport.createBatch!(items, { ...options, authorizationHeaders });
  return { records, comments, execute, owner: createReviewRunCommentService({ cwd: workspace.path, scope: { workspace }, execute }) };
}

it.each(['plain', 'e2ee'] as const)('reopens the same roots against the next saved Document edition (%s)', async mode => {
  const { records, comments, execute, owner } = await setup(mode);
  const artifactId = 'release-notes';
  const reviewer = { kind: 'engine' as const, engineId: 'claude' as const };
  const exactQuote = 'Restart the controller.';
  const explicitQuote = 'Enter the access code.';
  const toolQuote = 'Check the backup.';
  const removedQuote = 'Remove the lock.';
  const firstText = `# Instructions\n\n${exactQuote}\n\n${explicitQuote}\n\n${toolQuote}\n\n${removedQuote}`;
  const currentText = `# Before you begin\n\n${toolQuote}\n\n${explicitQuote}\n\nA new paragraph.\n\n${exactQuote}`;
  const edition = async (id: string, bodyVersion: number, body: string) => {
    const result = await materializeReviewDocumentEditionV1({ artifactId: id }, { id, revision: { headerVersion: 1, bodyVersion },
      header: withArtifactExcerptV1({ title: 'Release notes' }, body), body }, { serverId: 'home-a' });
    if (!result.ok) throw new Error(result.errorCode);
    return result;
  };
  const first = await edition(artifactId, 1, firstText);
  const current = await edition(artifactId, 2, currentText);
  const foreign = await edition('another-document', 1, firstText);
  const reviewInput = ReviewStartInputSchema.parse({ scope: 'document', subject: first.subject, instructions: 'Review the release notes.', reviewers: [reviewer] });
  const [reviewerId] = reviewReviewerIdsForStartV1(reviewInput);
  const start = (id: string, document: typeof first) => records.start({ reviewId: id, title: 'Release notes',
    subjectKind: 'document', subject: document.subject, sourceKind: 'workflow', workflowRunId: `${id}-workflow`,
    reviewerIds: [reviewerId!], startedAt: 1 });
  const roundOne = await start(reviewId, first);
  const otherReview = await start('other-review', foreign);
  const finding = (id: string, title: string, evidence?: string) =>
    ({ id, title, summary: title, evidence, severity: 'high' as const, category: 'correctness' as const });
  const exact = finding('exact', 'Document the safe restart', exactQuote);
  const explicit = finding('explicit', 'Explain which code to enter', explicitQuote);
  const keyed = { ...finding('keyed', 'Explain what to check on the backup', toolQuote), toolFindingKey: 'docs:backup:verification' };
  const removed = finding('removed', 'Explain which lock to remove', removedQuote);
  const unanchored = finding('whole', 'Identify the intended audience');
  const save = (review: typeof roundOne.reviewRound, saved: typeof first, entries: readonly (typeof exact & {
    earlierFindingId?: string; toolFindingKey?: string;
  })[]) => {
    const runId = `${review.reviewId}-run-${review.roundOrdinal}`;
    const run: ExecutionRunState = { runId, callId: runId, sidechainId: runId, sessionId: null, depth: 0,
      intent: 'review', backendId: 'claude', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      instructions: reviewInput.instructions, permissionMode: 'read_only', retentionPolicy: 'ephemeral',
      runClass: 'bounded', ioMode: 'request_response', status: 'running', startedAtMs: 1,
      intentInput: { subject: saved.subject, reviewDocumentEdition: saved.edition, reviewReviewerId: reviewerId },
    };
    return owner.materialize({ run, review, reviewedFingerprint: null, findings: entries });
  };
  const initial = await save(roundOne.reviewRound, first, [exact, explicit, keyed, removed, unanchored]);
  expect(initial).toMatchObject({ status: 'materialized', failures: [] });
  const [exactId, explicitId, toolId, removedId, wholeId] = initial.commentIds;
  const other = await save(otherReview.reviewRound, foreign, [{ ...finding('other', 'Specific to the other document', exactQuote),
    toolFindingKey: 'docs:other:verification' }]);
  expect(other.status).toBe('materialized');
  const stored = await comments.getSource({ accountId, commentId: exactId!, reviewAccess: { reviewId, ownerAccountId: accountId, level: 'owner', encryptionMode: mode } });
  expect(stored?.source).toMatchObject({ layout: 'canonical_v1', envelope: { t: mode === 'plain' ? 'plain' : 'encrypted' } });
  if (mode === 'e2ee') expect(JSON.stringify(stored)).not.toContain(exactQuote);
  await execute('reviews.comments.transition', buildReviewTriageTransitionRequestV1({
    comment: initial.comments[0]!.comment, decision: 'reject', clientMutationId: 'leave-the-restart-finding',
  }));
  const [workflowRunId, nextWorkflowRunId] = [`${reviewId}-workflow`, `${reviewId}-next-workflow`];
  await records.settle({ ...roundOne.reviewRound, outcome: 'completed', finishedAt: 50, reviewerOutcomes: [{ key: reviewerId!, outcome: 'completed', materialization: { kind: 'complete' } }], runs: [{ kind: 'workflow', runId: workflowRunId }] });
  const listComments = (input: unknown) => execute('reviews.comments.list', input);
  const next = await prepareReviewRoundV1({ reviewInput: { ...reviewInput, subject: current.subject },
    reviewRound: roundOne.reviewRound, previousRoundContext: { runId: workflowRunId } }, {
    reviewRecords: records, previousReview: (await records.read(reviewId))!, workflowRunId: nextWorkflowRunId,
    sourceKind: 'workflow', startedAt: 60, listComments, captureComparison: async () => { throw new Error('Unexpected SCM capture'); },
  });
  const continued = await save(next.reviewRound, current, [
    { ...exact, id: 'exact-again' },
    { ...finding('explicit-again', 'Name the access credential', explicitQuote), earlierFindingId: explicitId },
    { ...keyed, ...finding('keyed-again', 'Specify how to verify the backup', toolQuote) },
    { ...unanchored, id: 'whole-again' },
    { ...finding('new', 'Identify the audience for the new paragraph', 'A new paragraph.'),
      earlierFindingId: other.commentIds[0], toolFindingKey: 'docs:other:verification' },
  ]);
  expect(continued).toMatchObject({ status: 'materialized', failures: [] });
  await records.settle({ ...next.reviewRound, outcome: 'completed', finishedAt: 90, reviewerOutcomes: [{ key: reviewerId!, outcome: 'completed', materialization: { kind: 'complete' } }], runs: [{ kind: 'workflow', runId: nextWorkflowRunId }] });
  const items = ReviewCommentActionOutputSchemasV1['reviews.comments.list'].parse(await listComments({
    reviewId, includeHistory: true, allPages: true,
  })).items;
  const { rounds } = (await records.read(reviewId))!;
  const round = rounds[1]!;
  expect(round).toMatchObject({ state: 'completed', subject: { bodyVersion: current.edition.revision.bodyVersion } });
  const context = { ...round, reviewId, roundOrdinal: round.ordinal };
  const { rows } = projectReviewFindingRoots(reviewId, items, round.ordinal);
  const placed = placeDocumentFindings({ comments: rows.map(row => row.comment),
    versionOf: comment => documentFindingVersion(comment, artifactId, rounds), source: currentText, revision: current.edition.revision });

  // Assert both projections before checking how the reviewer received the earlier IDs.
  const document = projectDocumentReviewFindings(items, { reviewId, round, rounds }, {});
  expect({ reportedOpen: document.openHere, documentOpen: document.stillOpen.length, counted: countOpenReviewFindings(rows.map(({ comment }) => readReviewFindingStanding(comment, context, rounds))).open,
    exactInMargin: placed.filter(item => item.passage?.quote === exactQuote).map(item => item.comment.id) })
    .toEqual({ reportedOpen: 4, documentOpen: 4, counted: 4, exactInMargin: [exactId] });
  expect(continued.commentIds.slice(0, 4)).toEqual([exactId, explicitId, toolId, wholeId]);
  expect(continued.commentIds[4]).not.toBe(other.commentIds[0]);
  expect(rows).toHaveLength(6);
  expect(document.reported).toEqual(new Set(continued.commentIds));
  expect(next.earlierFindings?.map(item => item.id)).toEqual(expect.arrayContaining([exactId, explicitId, toolId, removedId, wholeId]));
  const restart = placed.find(item => item.comment.id === exactId)!;
  expect(restart).toMatchObject({ version: 1, location: { state: 'relocated', range: { start: currentText.indexOf(exactQuote) } } });
  expect(readReviewFindingStanding(restart.comment, context, rounds)).toMatchObject({ appearance: 'still_there', decision: 'reject' });
  expect(readReviewFindingStanding(rows.find(row => row.rowId === removedId)!.comment, context, rounds).appearance).toBe('looks_addressed');
});
