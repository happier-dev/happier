import { admitAccountWritePolicy, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from '../../crypto/accountScopedCipher.js';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';
import { computeCanonicalDomainSeparatedKeyedDigest } from '../../crypto/canonicalDigest.js';
import { createActionExecutor } from '../../actions/actionExecutor.js';
import { ActionsSettingsV1Schema } from '../../actions/actionSettings.js';
import type { ApprovalRequest } from '../../approvals/approvalRequestV1.js';
import { executeReviewCommentTransportV1, executeReviewCommentCreateBatchTransportV1, buildReviewCommentCreateEquivalenceCommitmentV1, type ReviewCommentTransportContextV1, type ReviewCommentTransportRequestV1 } from './transport.js';
import {
  deriveReviewCommentStructuralMutationV1, ReviewCommentPrepareMutationRequestV1Schema,
  ReviewCommentCommitMutationRequestV1Schema, type ReviewCommentPreparedRecordV1,
} from './mutation.js';
import { openStoredReviewCommentV1, REVIEW_COMMENT_RESOURCE_COMMITMENT_DOMAIN_V1, splitReviewCommentV1, sealReviewCommentSensitiveEnvelopeV1, type StoredReviewCommentV1 } from './content.js';
import { ReviewCommentActionOutputSchemasV1, type ReviewCommentActionIdV1 } from './actions.js';
import { readReviewFindingChecksV1, type ReviewCommentV1 } from './v1.js';

const context: ReviewCommentTransportContextV1 = { accountId: 'account-1', mode: 'e2ee',
  writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
  material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(7) } };
const actor = { kind: 'user' as const, userId: 'account-1' };
const workspace = { machineId: 'machine-1', path: '/repo' };
const create = { workspace, anchor: { kind: 'file' as const, filePath: 'a.ts' },
  snapshot: { kind: 'none' as const, capturedAt: 1 }, body: 'PRIVATE-body', authorIntent: 'open' as const,
  clientMutationId: 'create-1', fingerprint: { normalizedMessageHash: 'public-dedupe', ruleId: 'PRIVATE-rule' },
  metadata: { tags: ['PRIVATE-tag'], taxonomyIds: ['PRIVATE-taxonomy'] } };

describe('canonical Review Comment client transport', () => {
  it('opens a candidate page concurrently while retaining source order and private filtering', async () => {
    let active = 0;
    let peak = 0;
    const resource = { reviewId: 'review-parallel', mode: 'plain' as const,
      open: async (envelope: StoredReviewCommentV1['sensitiveEnvelope']) => {
        active++; peak = Math.max(peak, active);
        await Promise.resolve();
        active--;
        if (envelope.t !== 'plain') throw new Error('Expected plain fixture');
        return envelope.v;
      },
      seal: async (value: unknown) => ({ t: 'plain' as const, v: value }),
      commitment: () => 'filter-identity' };
    const items = ['first', 'filtered', 'last'].map(id => {
      const split = splitReviewCommentV1({ v: 1, id, accountId: context.accountId, reviewId: resource.reviewId,
        anchor: create.anchor, snapshot: create.snapshot, body: id, bodyVersion: 1, edits: [], author: actor,
        state: 'open', flags: {}, dispositions: {}, threadId: id, transitions: [], createdAt: 1, updatedAt: 1,
        serverRevision: 1, metadata: { severity: id === 'filtered' ? 'warning' : 'error' } });
      return { v: 1, structural: split.structural, sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({ ...split, mode: 'plain' }) };
    });
    const result = await executeReviewCommentTransportV1({ actionId: 'reviews.comments.list',
      input: { reviewId: resource.reviewId, severity: 'error' }, actor, context: { accountId: context.accountId,
        mode: 'plain', material: null, resource }, randomBytes: length => new Uint8Array(length),
      request: async () => ({ items, cursor: null }) });
    expect(ReviewCommentActionOutputSchemasV1['reviews.comments.list'].parse(result).items.map(item => item.id)).toEqual(['first', 'last']);
    expect(peak).toBe(items.length);
  });

  it.each(['plain', 'e2ee'] as const)('reopens the checker answers and picture in a %s Review', async mode => {
    const reviewId = 'review-checks';
    const checker = { kind: 'workflow' as const, runId: 'verifier', executionRunId: 'checker-run' };
    const reviewer = { kind: 'executionRun' as const, runId: 'reviewer-run', agentId: 'codex' };
    const picture = { mediaId: 'browser-capture', mediaKind: 'image', width: 800, height: 600, sizeBytes: 37,
      file: { sessionId: 'try-it-session', storage: 'session', path: 'media/private-browser-picture.png',
        sha256: 'a'.repeat(64), mimeType: 'image/png' } };
    const tried = { kind: 'tried', evidence: { kind: 'test', testResultRef: 'Reload the saved filter',
      status: 'failed', summary: 'Reload the saved filter', expected: 'Saved filter', observed: 'All statuses', picture } };
    const checkedFinding = { bodyVersion: 1, expectedServerRevision: 1, comparison: { id: 'c'.repeat(64) } };
    let nonce = 0;
    const randomBytes = (length: number) => new Uint8Array(length).fill(++nonce);
    const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(19) };
    const resource: NonNullable<ReviewCommentTransportContextV1['resource']> = {
      reviewId, mode,
      open: async envelope => envelope.t === 'plain' ? envelope.v
        : openAccountScopedBlobCiphertext({ kind: 'review_comment_sensitive', material, ciphertext: envelope.c })?.value,
      seal: async value => mode === 'plain' ? { t: 'plain', v: value }
        : { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ kind: 'review_comment_sensitive',
            material, payload: value, writePolicy: context.writePolicy!, randomBytes }) },
      commitment: (purpose, input) => computeCanonicalDomainSeparatedKeyedDigest(material.machineKey,
        REVIEW_COMMENT_RESOURCE_COMMITMENT_DOMAIN_V1, [reviewId, purpose, input]),
    };
    const boundContext = { accountId: context.accountId, mode, material: null, resource };
    const scenarios = [
      { id: 'tried', disposition: 'suggest_fix', check: tried },
      { id: 'read', disposition: 'suggest_ignore', check: { kind: 'read' } },
      { id: 'bare', disposition: 'suggest_fix', check: { kind: 'tried' } },
      { id: 'partial', disposition: 'suggest_fix', check: { kind: 'tried', evidence: { kind: 'test', summary: 'Ran a reload' } } },
      { id: 'unknown', disposition: 'suggest_ignore' },
      { id: 'unknown-fix', disposition: 'suggest_fix' },
    ];
    const stored = new Map<string, StoredReviewCommentV1>();
    for (const { id } of scenarios) {
      const split = splitReviewCommentV1({ v: 1, id, accountId: context.accountId, reviewId,
        anchor: create.anchor, snapshot: create.snapshot, body: id, bodyVersion: 1, edits: [], author: actor,
        state: 'open', flags: {}, dispositions: {}, threadId: id, transitions: [], createdAt: 1, updatedAt: 1, serverRevision: 1 });
      const sensitiveEnvelope = mode === 'plain' ? sealReviewCommentSensitiveEnvelopeV1({ ...split, mode })
        : sealReviewCommentSensitiveEnvelopeV1({ ...split, mode, material, writePolicy: context.writePolicy!, randomBytes });
      stored.set(id, { v: 1, structural: split.structural, sensitiveEnvelope });
    }
    let prepared: readonly ReviewCommentPreparedRecordV1[] = [];
    type Appearance = NonNullable<ReviewCommentV1['appearances']>[number];
    const appearances = new Map<string, Appearance>();
    let creationAppearance: Appearance | undefined;
    let sequence = 0;
    const request = async ({ method, path, body }: ReviewCommentTransportRequestV1) => {
      if (mode === 'e2ee') expect(JSON.stringify(body ?? {})).not.toContain('private-browser-picture');
      if (method === 'get') return { items: [...stored.values()].map(item => {
        const appearance = appearances.get(item.structural.id);
        return appearance ? { ...item, structural: { ...item.structural, appearances: [appearance] } } : item;
      }), cursor: null };
      if (path.endsWith('/prepare')) {
        const input = ReviewCommentPrepareMutationRequestV1Schema.parse(body);
        creationAppearance = input.mutation.actionId === 'reviews.comments.create' ? input.mutation.input.appearance : undefined;
        expect(input.mutation.input).not.toHaveProperty('check');
        expect(input.mutation.input).not.toHaveProperty('finding');
        const result = deriveReviewCommentStructuralMutationV1({ mutation: input.mutation,
          accountId: context.accountId, actor: input.mutation.actionId === 'reviews.comments.create' ? reviewer : checker, current: [...stored.values()].map(item => item.structural),
          runtime: { now: () => 10 + sequence, createId: prefix => `${prefix}-${++sequence}` } });
        prepared = result.records.map((record): ReviewCommentPreparedRecordV1 => {
          const prior = stored.get(record.structural.id);
          return prior ? { ...record, previous: { structural: prior.structural,
            source: { v: 1, layout: 'canonical_v1', envelope: prior.sensitiveEnvelope } } } : record;
        });
        return { v: 1, receipt: 'receipt', request: input, ...result, records: prepared, replayed: false };
      }
      const commit = ReviewCommentCommitMutationRequestV1Schema.parse(body);
      const comments = commit.records.map(item => {
        const admitted = prepared.find(entry => entry.structural.id === item.commentId)!.structural;
        const record: StoredReviewCommentV1 = { v: 1, structural: admitted, sensitiveEnvelope: item.sensitiveEnvelope };
        stored.set(item.commentId, record);
        if (creationAppearance) appearances.set(item.commentId, creationAppearance);
        return record;
      });
      return { v: 1, comments, replayed: false, failed: [] };
    };

    for (const { id, ...answer } of scenarios) {
      await executeReviewCommentTransportV1({ actionId: 'reviews.comments.setDisposition', actor: checker,
        context: boundContext, randomBytes, request, checkedFinding, checkedRoundOrdinal: 3,
        input: { reviewId, commentId: id, expectedServerRevision: 1, reason: 'The current result supports the suggestion.', clientMutationId: `check-${id}`, ...answer } });
    }
    await executeReviewCommentTransportV1({ actionId: 'reviews.comments.create', actor: reviewer, request, randomBytes,
      context: boundContext, input: { ...create, reviewId, runId: reviewer.runId, findingId: 'reviewer-finding',
        appearance: { runId: reviewer.runId, roundOrdinal: 5, reviewerId: 'reviewer-slot' },
        finding: { id: 'reviewer-finding', title: 'Reload resets the saved selection', severity: 'high',
          category: 'correctness', summary: 'The browser returns to all statuses after reload.', test: tried.evidence } } });
    await executeReviewCommentTransportV1({ actionId: 'reviews.comments.create', actor: reviewer, request, randomBytes,
      context: boundContext, input: { ...create, reviewId, runId: reviewer.runId, findingId: 'reviewer-read',
        appearance: { runId: reviewer.runId, roundOrdinal: 5, reviewerId: 'reviewer-slot' },
        finding: { id: 'reviewer-read', title: 'The reset button keeps stale results', severity: 'high',
          category: 'correctness', summary: 'The results remain filtered after clearing the selection.' } } });
    const reopened = ReviewCommentActionOutputSchemasV1['reviews.comments.list'].parse(await executeReviewCommentTransportV1({
      actionId: 'reviews.comments.list', input: { reviewId, allPages: true }, context: boundContext, actor,
      randomBytes, request,
    }));
    expect(reopened.items.map(readReviewFindingChecksV1)).toMatchObject([
      [{ check: tried, comparison: checkedFinding.comparison, roundOrdinal: 3, by: checker }],
      [{ check: { kind: 'read' }, comparison: checkedFinding.comparison, roundOrdinal: 3, by: checker }],
      [{ check: { kind: 'read' }, comparison: checkedFinding.comparison, roundOrdinal: 3, by: checker }],
      [{ check: { kind: 'read' }, comparison: checkedFinding.comparison, roundOrdinal: 3, by: checker }],
      [],
      [],
      [{ check: tried, by: reviewer, roundOrdinal: 5, source: 'reviewer' }],
      [{ check: { kind: 'read' }, by: reviewer, roundOrdinal: 5, source: 'reviewer' }],
    ]);
  });

  it('fetches the first Review page before opening its deferred context and refuses mismatched context or continuation', async () => {
    const reviewId = 'review-deferred';
    const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(19) };
    const split = splitReviewCommentV1({ v: 1, id: 'comment', accountId: context.accountId, reviewId,
      anchor: create.anchor, snapshot: create.snapshot, body: 'Private finding', bodyVersion: 1, edits: [],
      author: actor, state: 'open', flags: {}, dispositions: {}, threadId: 'comment', transitions: [],
      createdAt: 1, updatedAt: 1, serverRevision: 1, metadata: { severity: 'error' } });
    const stored = { v: 1, structural: split.structural, sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({
      ...split, mode: 'e2ee', material, writePolicy: context.writePolicy!,
      randomBytes: length => new Uint8Array(length).fill(88),
    }) };
    const open = vi.fn(async (envelope: StoredReviewCommentV1['sensitiveEnvelope']) => {
      if (envelope.t !== 'encrypted') throw new Error('Expected encrypted fixture');
      return openAccountScopedBlobCiphertext({ kind: 'review_comment_sensitive', material, ciphertext: envelope.c })?.value;
    });
    const resource = { reviewId, mode: 'e2ee' as const, open,
      seal: async () => { throw new Error('Unexpected comment write'); },
      commitment: (purpose: string, input: string) => computeCanonicalDomainSeparatedKeyedDigest(material.machineKey,
        REVIEW_COMMENT_RESOURCE_COMMITMENT_DOMAIN_V1, [reviewId, purpose, input]),
    };
    const boundContext: ReviewCommentTransportContextV1 = { accountId: context.accountId, mode: resource.mode, material: null, resource };
    let releaseContext!: (value: ReviewCommentTransportContextV1) => void;
    const deferred = new Promise<ReviewCommentTransportContextV1>(resolve => { releaseContext = resolve; });
    const resolveContext = vi.fn(() => deferred);
    const queries: Record<string, unknown>[] = [];
    const read = (
      resolve: (id: string | undefined) => Promise<ReviewCommentTransportContextV1>,
      filePath = 'a.ts',
      cursor?: string,
    ) => executeReviewCommentTransportV1({
      actionId: 'reviews.comments.list', input: { reviewId, filePath, severity: 'error', cursor },
      actor, resolveContext: resolve, randomBytes: length => new Uint8Array(length),
      request: async ({ query }) => {
        queries.push(query ?? {});
        return { items: [stored], cursor: 'next-page' };
      },
    });
    const pending = read(resolveContext);
    try {
      expect(queries).toHaveLength(1);
      expect(queries[0]).toMatchObject({ reviewId, stored: true });
      expect(queries[0]).not.toHaveProperty('filePath');
      expect(queries[0]).not.toHaveProperty('severity');
      await vi.waitFor(() => expect(resolveContext).toHaveBeenCalledExactlyOnceWith(reviewId));
      expect(open).not.toHaveBeenCalled();
    } finally {
      releaseContext(boundContext);
      await pending.catch(() => {});
    }
    const first = ReviewCommentActionOutputSchemasV1['reviews.comments.list'].parse(await pending);
    expect(first.items).toMatchObject([{ id: 'comment', body: 'Private finding' }]);
    expect(first.cursor).toEqual(expect.any(String));
    expect(open).toHaveBeenCalledTimes(1);

    await expect(read(async () => ({ ...boundContext, resource: { ...resource, reviewId: 'another-review' } })))
      .rejects.toMatchObject({ code: 'review_comment_content_binding_mismatch' });
    expect(queries).toHaveLength(2);
    expect(open).toHaveBeenCalledTimes(1);

    await expect(read(async () => boundContext, 'other.ts', first.cursor!))
      .rejects.toMatchObject({ code: 'review_comment_invalid_filter' });
    expect(queries).toHaveLength(2);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('seals all batch findings and their event envelopes concurrently with ordered per-item results', async () => {
    let active = 0;
    let peak = 0;
    const resource = { reviewId: 'review-parallel', mode: 'plain' as const,
      open: async (envelope: StoredReviewCommentV1['sensitiveEnvelope']) => envelope.t === 'plain' ? envelope.v : null,
      seal: async (value: unknown) => {
        active++; peak = Math.max(peak, active);
        await Promise.resolve();
        active--;
        return { t: 'plain' as const, v: value };
      }, commitment: () => 'x'.repeat(43) };
    const prepared = new Map<string, ReviewCommentPreparedRecordV1[]>();
    const results = await executeReviewCommentCreateBatchTransportV1({
      items: Array.from({ length: 3 }, (_, index) => ({ actor, context: { accountId: context.accountId,
        mode: 'plain', material: null, resource }, input: { ...create, workspace: undefined,
          reviewId: resource.reviewId, body: `body-${index}`, clientMutationId: `parallel-${index}` } })),
      randomBytes: length => new Uint8Array(length), request: async ({ path, items }) => ({ items: items.map(({ body }, index) => {
        if (path.endsWith('/prepareBatch')) {
          const request = ReviewCommentPrepareMutationRequestV1Schema.parse(body);
          const derived = deriveReviewCommentStructuralMutationV1({ mutation: request.mutation,
            accountId: context.accountId, actor, current: [], runtime: { now: () => 1, createId: prefix => `${prefix}-${index}` } });
          prepared.set(`receipt-${index}`, derived.records);
          return { ok: true, value: { v: 1, receipt: `receipt-${index}`, request, records: derived.records, replayed: false, failed: [] } };
        }
        const commit = ReviewCommentCommitMutationRequestV1Schema.parse(body);
        return { ok: true, value: { v: 1, comments: commit.records.map(record => ({ v: 1,
          structural: prepared.get(commit.receipt)![0]!.structural, sensitiveEnvelope: record.sensitiveEnvelope })), replayed: false, failed: [] } };
      }) }) });
    expect(results.map(result => result.ok ? result.comment.body : result.errorCode)).toEqual(['body-0', 'body-1', 'body-2']);
    expect(peak).toBe(6);
  });
  it('seals every bulk transition record concurrently and keeps each event with its comment', async () => {
    let active = 0;
    let peak = 0;
    const resource = { reviewId: 'review-bulk', mode: 'plain' as const,
      open: async (envelope: StoredReviewCommentV1['sensitiveEnvelope']) => envelope.t === 'plain' ? envelope.v : null,
      seal: async (value: unknown) => {
        active++; peak = Math.max(peak, active);
        await Promise.resolve();
        active--;
        return { t: 'plain' as const, v: value };
      }, commitment: () => 'x'.repeat(43) };
    const previous = ['first', 'second', 'third'].map(id => splitReviewCommentV1({ v: 1, id,
      accountId: context.accountId, reviewId: resource.reviewId, anchor: create.anchor,
      snapshot: create.snapshot, body: id, bodyVersion: 1, edits: [], author: actor,
      state: 'open', flags: {}, dispositions: {}, threadId: id, transitions: [],
      createdAt: 1, updatedAt: 1, serverRevision: 1 }));
    let records: ReviewCommentPreparedRecordV1[] = [];
    const result = await executeReviewCommentTransportV1({ actionId: 'reviews.comments.bulkTransition', actor,
      context: { accountId: context.accountId, mode: 'plain', material: null, resource },
      input: { reviewId: resource.reviewId, commentIds: previous.map(item => item.structural.id),
        expectedServerRevisions: Object.fromEntries(previous.map(item => [item.structural.id, 1])),
        expectedState: 'open', toState: 'resolved', reason: 'Reviewed and fixed', clientMutationId: 'parallel-bulk' },
      randomBytes: length => new Uint8Array(length), request: async ({ path, body }) => {
        if (path.endsWith('/prepare')) {
          const request = ReviewCommentPrepareMutationRequestV1Schema.parse(body);
          let sequence = 0;
          const derived = deriveReviewCommentStructuralMutationV1({ mutation: request.mutation,
            accountId: context.accountId, actor, current: previous.map(item => item.structural),
            runtime: { now: () => 2, createId: prefix => `${prefix}-${++sequence}` } });
          records = derived.records.map(record => {
            const split = previous.find(item => item.structural.id === record.structural.id)!;
            return { ...record, previous: { structural: split.structural,
              source: { v: 1 as const, layout: 'canonical_v1' as const,
                envelope: sealReviewCommentSensitiveEnvelopeV1({ ...split, mode: 'plain' }) } } };
          });
          return { v: 1, receipt: 'bulk', request, ...derived, records, replayed: false };
        }
        const commit = ReviewCommentCommitMutationRequestV1Schema.parse(body);
        expect(commit.records.map(record => record.commentId)).toEqual(previous.map(item => item.structural.id));
        return { v: 1, comments: commit.records.map((record, index) => ({ v: 1,
          structural: records[index]!.structural, sensitiveEnvelope: record.sensitiveEnvelope })),
          failed: [], replayed: false, bulkActionId: 'parallel-bulk' };
      } });
    expect(result).toMatchObject({ updated: previous.map(item => ({ id: item.structural.id, body: item.sensitive.body, state: 'resolved' })) });
    expect(peak).toBe(previous.length * 2);
  });

  it('reads 51 comments in one request when draining a list', async () => {
    const ids = Array.from({ length: 51 }, (_, index) => `comment-${index}`);
    const stored = ids.map(id => {
      const split = splitReviewCommentV1({ v: 1, id, accountId: context.accountId, workspace,
        anchor: create.anchor, snapshot: create.snapshot, body: id, bodyVersion: 1, edits: [],
        author: actor, state: 'open', flags: {}, dispositions: {}, threadId: id, transitions: [],
        createdAt: 1, updatedAt: 1, serverRevision: 1 });
      return { v: 1, structural: split.structural,
        sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({ ...split, mode: 'plain' }) };
    });
    let requests = 0;
    const result = await executeReviewCommentTransportV1({
      actionId: 'reviews.comments.list', input: { workspace, allPages: true }, actor,
      context: { accountId: context.accountId, mode: 'plain', material: null },
      randomBytes: length => new Uint8Array(length),
      request: async ({ query }) => {
        requests++;
        const start = Number(query?.cursor ?? 0);
        const end = start + Number(query?.limit);
        return { items: stored.slice(start, end), cursor: end < stored.length ? String(end) : null };
      },
    });
    const page = ReviewCommentActionOutputSchemasV1['reviews.comments.list'].parse(result);
    expect(page.items.map(comment => comment.id)).toEqual(ids);
    expect(page.cursor).toBeNull();
    expect(requests).toBe(1);
  });

  it('resolves each Review context once across all candidate pages of a list request', async () => {
    const comment: ReviewCommentV1 = { v: 1, id: 'comment', accountId: context.accountId, workspace,
      anchor: create.anchor, snapshot: create.snapshot, body: 'Finding', bodyVersion: 1,
      edits: [], author: actor, state: 'open', flags: {}, dispositions: {}, threadId: 'comment',
      transitions: [], createdAt: 1, updatedAt: 1, serverRevision: 1 };
    const split = splitReviewCommentV1(comment);
    const stored = { v: 1, structural: split.structural, sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      ...split, mode: 'e2ee', material: context.material!, randomBytes: length => new Uint8Array(length).fill(88),
    }) };
    const resolved: (string | undefined)[] = [];
    const result = await executeReviewCommentTransportV1({ actionId: 'reviews.comments.list',
      input: { workspace, allPages: true }, actor, randomBytes: length => new Uint8Array(length),
      resolveContext: async reviewId => { resolved.push(reviewId); return context; },
      request: async ({ query }) => ({ items: [stored, stored], cursor: query?.cursor ? null : 'next' }),
    });
    expect(ReviewCommentActionOutputSchemasV1['reviews.comments.list'].parse(result).items).toHaveLength(4);
    expect(resolved).toEqual([undefined]);
  });
  it('filters finding severity independently of metadata severity and binds continuation to both', async () => {
    const stored = (id: string, findingSeverity: 'high' | 'low', severity: 'error' | 'warning'): StoredReviewCommentV1 => {
      const comment: ReviewCommentV1 = { v: 1, id, accountId: context.accountId, workspace,
        anchor: { kind: 'file', filePath: 'a.ts' }, snapshot: create.snapshot, body: id, bodyVersion: 1,
        edits: [], author: actor, state: 'open', flags: {}, dispositions: {}, threadId: id,
        findingSeverity, metadata: { severity }, transitions: [], createdAt: 1, updatedAt: 1, serverRevision: 1 };
      const split = splitReviewCommentV1(comment);
      return { v: 1, structural: split.structural, sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        ...split, mode: 'e2ee', material: context.material!, randomBytes: length => new Uint8Array(length).fill(88),
      }) };
    };
    const queries: Record<string, unknown>[] = [];
    const read = (findingSeverity: 'high' | 'low', cursor?: string) => executeReviewCommentTransportV1({
      actionId: 'reviews.comments.list', input: { workspace, findingSeverity, severity: 'error', ...(cursor ? { cursor } : {}) },
      context, actor, randomBytes: length => new Uint8Array(length), request: async ({ query }) => {
        queries.push(query ?? {});
        return { items: [stored('high-error', 'high', 'error'), stored('low-error', 'low', 'error'),
          stored('high-warning', 'high', 'warning')], cursor: 'next-candidates' };
      },
    }).then(result => ReviewCommentActionOutputSchemasV1['reviews.comments.list'].parse(result));
    const first = await read('high');
    expect(first.items.map(comment => comment.id)).toEqual(['high-error']);
    expect(queries[0]).toHaveProperty('findingSeverity', 'high');
    expect(queries[0]).not.toHaveProperty('severity');
    expect(first.cursor).toEqual(expect.any(String));
    await expect(read('low', first.cursor!)).rejects.toMatchObject({ code: 'review_comment_invalid_filter' });
    expect(queries).toHaveLength(1);
  });
  it.each(['plain', 'e2ee'] as const)('creates fifteen %s findings in two requests and preserves per-item refusals and content binding', async mode => {
    const batchContext = mode === 'plain' ? { ...context, mode, material: null } : context;
    const prepared = new Map<string, ReviewCommentPreparedRecordV1[]>();
    const paths: string[] = [];
    const results = await executeReviewCommentCreateBatchTransportV1({
      items: Array.from({ length: 15 }, (_, index) => ({ context: batchContext, actor,
        input: { ...create, clientMutationId: `create-${index}`, body: `PRIVATE-${index}` } })),
      randomBytes: length => new Uint8Array(length).fill(47),
      request: async ({ path, items }) => {
        paths.push(path);
        return { items: items.map(({ body }, index) => {
          if (path.endsWith('/prepareBatch')) {
            if (index === 1) return { ok: false, errorCode: 'review_comment_permission_denied', error: 'Refused' };
            const request = ReviewCommentPrepareMutationRequestV1Schema.parse(body);
            const derived = deriveReviewCommentStructuralMutationV1({ mutation: request.mutation,
              accountId: context.accountId, actor, current: [], runtime: { now: () => 1, createId: prefix => `${prefix}-${index}` } });
            prepared.set(`receipt-${index}`, derived.records);
            return { ok: true, value: { v: 1, receipt: `receipt-${index}`,
              request: index === 2 ? { ...request, contentCommitment: 'z'.repeat(43) } : request,
              records: derived.records, replayed: false, failed: [] } };
          }
          const commit = ReviewCommentCommitMutationRequestV1Schema.parse(body);
          return { ok: true, value: { v: 1, comments: commit.records.map(record => ({ v: 1,
            structural: prepared.get(commit.receipt)![0]!.structural,
            sensitiveEnvelope: commit.receipt === 'receipt-3'
              ? mode === 'e2ee' ? { t: 'plain', v: {} } : { t: 'encrypted', c: 'not-opened' }
              : record.sensitiveEnvelope })), replayed: false, failed: [] } };
        }) };
      },
    });
    expect(paths).toEqual(['/v1/reviews/comments/mutations/prepareBatch', '/v1/reviews/comments/mutations/commitBatch']);
    expect(results).toHaveLength(15);
    expect(results[1]).toEqual({ ok: false, errorCode: 'review_comment_permission_denied', error: 'Refused' });
    expect(results[2]).toEqual({ ok: false, errorCode: 'review_comment_content_binding_mismatch' });
    expect(results[3]).toEqual({ ok: false, errorCode: 'review_comment_encryption_mode_mismatch' });
    expect(results.filter(result => result.ok)).toHaveLength(12);
    expect(results[14]).toMatchObject({ ok: true, comment: { body: 'PRIVATE-14' } });
  });
  it.each([[], ['selected-1', 'selected-2']].map(commentIds => ({ commentIds })))('preserves selected finding sets through scalar HTTP query encoding: $commentIds', async ({ commentIds }) => {
    let queryString = '';
    await executeReviewCommentTransportV1({ actionId: 'reviews.comments.list', input: { workspace, commentIds },
      context, actor, randomBytes: length => new Uint8Array(length), request: async ({ query }) => {
        const search = new URLSearchParams();
        for (const [key, value] of Object.entries(query ?? {})) {
          if (Array.isArray(value)) for (const item of value) search.append(key, String(item));
          else search.append(key, String(value));
        }
        queryString = search.toString();
        return { items: [], cursor: null };
      } });
    expect(JSON.parse(new URLSearchParams(queryString).get('commentIds')!)).toEqual(commentIds);
  });
  it('opens only the demanded encrypted candidate page, keeping continuation when no private filter matches', async () => {
    const stored = (id: string, filePath: string): StoredReviewCommentV1 => {
      const comment: ReviewCommentV1 = { v: 1, id, accountId: context.accountId, workspace,
        anchor: { kind: 'file', filePath }, snapshot: create.snapshot, body: id, bodyVersion: 1,
        edits: [], author: actor, state: 'open', flags: {}, dispositions: {}, threadId: id,
        transitions: [], createdAt: 1, updatedAt: 1, serverRevision: 1 };
      const split = splitReviewCommentV1(comment);
      return { v: 1, structural: split.structural, sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        ...split, mode: 'e2ee', material: context.material!, randomBytes: (length) => new Uint8Array(length).fill(88),
      }) };
    };
    const requests: Record<string, unknown>[] = [];
    const read = (cursor?: string) => executeReviewCommentTransportV1({
      actionId: 'reviews.comments.list', input: { workspace, filePath: 'target.ts', limit: 2, ...(cursor ? { cursor } : {}) },
      context, actor, randomBytes: (length) => new Uint8Array(length), request: async ({ query }) => {
        requests.push(query ?? {});
        return query?.cursor ? { items: [stored('match', 'target.ts')], cursor: null }
          : { items: [stored('a', 'other.ts'), stored('b', 'elsewhere.ts')], cursor: 'next-candidates' };
      },
    }).then((result) => ReviewCommentActionOutputSchemasV1['reviews.comments.list'].parse(result));
    const first = await read();
    expect(first.items).toEqual([]);
    expect(first.cursor).toEqual(expect.any(String));
    expect(requests).toHaveLength(1);
    expect(requests[0]).not.toHaveProperty('filePath');
    const second = await read(first.cursor!);
    expect(second.items.map(({ id }) => id)).toEqual(['match']);
    expect(second.cursor).toBeNull();
    expect(requests).toHaveLength(2);
  });

  it('retains classic validation errors and issue paths for malformed stored responses', async () => {
    const result = executeReviewCommentTransportV1({
      actionId: 'reviews.comments.get', input: { commentId: 'comment-1' },
      context: { accountId: 'account-1', mode: 'plain', material: null }, actor,
      request: async () => ({ comment: null, extra: true }),
      randomBytes: (length) => new Uint8Array(length),
    });
    await expect(result).rejects.toBeInstanceOf(z.core.$ZodError);
    await expect(result).rejects.toMatchObject({ issues: [
      { code: 'invalid_union', path: ['comment'] },
      { code: 'unrecognized_keys', path: [], keys: ['extra'] },
    ] });
  });
  it('rejects a same-scope prepared previous record for another target before sealing or committing', async () => {
    const previous: ReviewCommentV1 = { v: 1, id: 'other-comment', accountId: context.accountId, workspace,
      anchor: create.anchor, snapshot: create.snapshot, body: 'Other private content', bodyVersion: 1, edits: [], author: actor,
      state: 'open', flags: {}, dispositions: {}, threadId: 'other-comment', transitions: [], createdAt: 1, updatedAt: 1, serverRevision: 1 };
    const split = splitReviewCommentV1(previous);
    const envelope = sealReviewCommentSensitiveEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), ...split, mode: 'e2ee', material: context.material!,
      randomBytes: (length) => new Uint8Array(length).fill(95) });
    let commits = 0;
    let prepared: ReviewCommentPreparedRecordV1 | undefined;
    const result = executeReviewCommentTransportV1({ actionId: 'reviews.comments.edit',
      input: { workspace, commentId: 'expected-comment', expectedServerRevision: 1, expectedBodyVersion: 1,
        nextBody: 'Caller intended update', clientMutationId: 'edit-1' }, context, actor,
      randomBytes: (length) => new Uint8Array(length).fill(96), request: async (request) => {
        if (request.path.endsWith('/prepare')) {
          const body = ReviewCommentPrepareMutationRequestV1Schema.parse(request.body);
          if (body.mutation.actionId !== 'reviews.comments.edit') throw new Error('Unexpected action');
          const mutation = { ...body.mutation, input: { ...body.mutation.input, commentId: previous.id } };
          const derived = deriveReviewCommentStructuralMutationV1({ mutation, accountId: context.accountId, actor,
            current: [split.structural], runtime: { now: () => 2, createId: (prefix) => `${prefix}-1` } });
          prepared = { ...derived.records[0]!, previous: { structural: split.structural,
            source: { v: 1, layout: 'canonical_v1', envelope } } };
          return { v: 1, receipt: 'receipt', request: body, records: [prepared], replayed: false, failed: [] };
        }
        commits++;
        const body = ReviewCommentCommitMutationRequestV1Schema.parse(request.body);
        return { v: 1, comments: [{ v: 1, structural: prepared!.structural,
          sensitiveEnvelope: body.records[0]!.sensitiveEnvelope }], replayed: false, failed: [] };
      },
    });
    await expect(result).rejects.toMatchObject({ code: 'review_comment_content_binding_mismatch' });
    expect(commits).toBe(0);
  });

  it('accepts an authorized late equivalent-create winner without rewriting its content or rebinding the fresh event', async () => {
    const semanticInput = { ...create, findingIdentity: 'a'.repeat(64), projectId: 'project-new', workspaceId: 'workspace-new' };
    const authorized = deriveReviewCommentStructuralMutationV1({ mutation: {
      actionId: 'reviews.comments.create', input: { workspace, anchorIndex: { kind: 'file' }, clientMutationId: 'create-1', authorIntent: 'open',
        findingIdentity: semanticInput.findingIdentity, projectId: semanticInput.projectId, workspaceId: semanticInput.workspaceId },
    }, accountId: context.accountId, actor, current: [], runtime: { now: () => 100, createId: (prefix) => `${prefix}-fresh` } }).records[0]!;
    const existing: ReviewCommentV1 = { v: 1, id: 'retained-comment', accountId: context.accountId, workspace,
      projectId: 'project-old', workspaceId: 'workspace-old', findingIdentity: semanticInput.findingIdentity,
      anchor: create.anchor, snapshot: create.snapshot, body: 'Retained content', bodyVersion: 1, edits: [], author: actor,
      state: 'open', flags: {}, dispositions: {}, threadId: 'retained-comment', transitions: [], createdAt: 1, updatedAt: 2, serverRevision: 5 };
    const split = splitReviewCommentV1(existing);
    const stored: StoredReviewCommentV1 = { v: 1, structural: split.structural,
      sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), ...split, mode: 'e2ee', material: context.material!,
        randomBytes: (length) => new Uint8Array(length).fill(91) }) };
    let sent: unknown;
    const execute = (record: StoredReviewCommentV1, replayAtPrepare = false) => executeReviewCommentTransportV1({ actionId: 'reviews.comments.create',
      input: semanticInput, context, actor, randomBytes: (length) => new Uint8Array(length).fill(92),
      request: async (request) => {
        if (request.path.endsWith('/prepare')) return { v: 1, receipt: 'receipt', request: request.body,
          records: replayAtPrepare ? [{ structural: record.structural, previous: { structural: record.structural,
            source: { v: 1, layout: 'canonical_v1', envelope: record.sensitiveEnvelope } } }] : [authorized],
          replayed: replayAtPrepare, failed: [] };
        sent = request.body;
        return { v: 1, comments: [record], replayed: true, failed: [] };
      },
    });
    await expect(execute(stored)).resolves.toEqual({ comment: existing, replayed: true });
    expect(ReviewCommentCommitMutationRequestV1Schema.parse(sent).records[0]?.commentId).toBe(authorized.structural.id);
    await expect(execute(stored, true)).resolves.toEqual({ comment: existing, replayed: true });
    expect(ReviewCommentCommitMutationRequestV1Schema.parse(sent).records).toEqual([]);
    await expect(execute({ ...stored, structural: { ...stored.structural, workspace: { ...workspace, path: '/other' } } })).rejects.toMatchObject({ code: 'review_comment_content_binding_mismatch' });
  });

  it('preserves a commit-time bulk CAS failure without accepting an unexplained missing row', async () => {
    const previous: ReviewCommentV1 = { v: 1, id: 'comment-1', accountId: context.accountId, workspace,
      anchor: create.anchor, snapshot: create.snapshot, body: create.body, bodyVersion: 1, edits: [], author: actor,
      state: 'open', flags: {}, dispositions: {}, threadId: 'comment-1', transitions: [], createdAt: 1, updatedAt: 1, serverRevision: 1 };
    const split = splitReviewCommentV1(previous);
    const envelope = sealReviewCommentSensitiveEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), ...split, mode: 'e2ee', material: context.material!,
      randomBytes: (length) => new Uint8Array(length).fill(93) });
    const input = { workspace, commentIds: [previous.id], expectedServerRevisions: { [previous.id]: 1 },
      expectedState: 'open', toState: 'resolved', reason: 'PRIVATE-resolution', clientMutationId: 'bulk-race' };
    const execute = (failures: unknown[]) => executeReviewCommentTransportV1({ actionId: 'reviews.comments.bulkTransition',
      input, context, actor, randomBytes: (length) => new Uint8Array(length).fill(94),
      request: async (request) => {
        if (request.path.endsWith('/prepare')) {
          const body = ReviewCommentPrepareMutationRequestV1Schema.parse(request.body);
          const result = deriveReviewCommentStructuralMutationV1({ mutation: body.mutation, accountId: context.accountId,
            actor, current: [split.structural], runtime: { now: () => 2, createId: (prefix) => `${prefix}-bulk` } });
          return { v: 1, receipt: 'receipt', request: body, ...result, replayed: false,
            records: result.records.map((record) => ({ ...record, previous: { structural: split.structural,
              source: { v: 1, layout: 'canonical_v1', envelope } } })) };
        }
        return { v: 1, comments: [], failed: failures, replayed: false, bulkActionId: 'review-comment-bulk-bulk' };
      },
    });
    const failures = [{ commentId: previous.id, errorCode: 'review_comment_conflict', error: 'Concurrent change' }];
    await expect(execute(failures)).resolves.toMatchObject({ updated: [], failed: failures });
    await expect(execute([])).rejects.toMatchObject({ code: 'review_comment_content_binding_mismatch' });
    await expect(execute([{ ...failures[0], commentId: 'unrelated' }])).rejects.toMatchObject({ code: 'review_comment_content_binding_mismatch' });
  });

  it('answers a repeated transition with the finding that already has that state and evidence, and refuses any other late one', async () => {
    const commit = { kind: 'commit' as const, sha: 'a'.repeat(40) };
    const repairer = { kind: 'agent' as const, agentId: 'opencode', sessionId: 'session-1' };
    const resolved: ReviewCommentV1 = { v: 1, id: 'comment-1', accountId: context.accountId, workspace,
      anchor: create.anchor, snapshot: create.snapshot, body: create.body, bodyVersion: 1, edits: [], author: actor,
      state: 'resolved', flags: {}, dispositions: {}, threadId: 'comment-1', createdAt: 1, updatedAt: 2, serverRevision: 2,
      transitions: [{ transitionId: 'transition-1', fromState: 'open', toState: 'resolved', transitionedAt: 2,
        transitionedBy: repairer, serverRevision: 2, clientMutationId: 'first', evidence: [commit] }] };
    const split = splitReviewCommentV1(resolved);
    const stored: StoredReviewCommentV1 = { v: 1, structural: split.structural, sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({
      ...split, mode: 'e2ee', material: context.material!, writePolicy: context.writePolicy!,
      randomBytes: length => new Uint8Array(length).fill(97) }) };
    let failed: unknown[] = [];
    const request = async ({ method, path, body }: { method: string; path: string; body?: unknown }) => {
      if (method === 'get') return { comment: stored };
      if (path.endsWith('/commit')) return { v: 1, comments: [], replayed: false, failed, bulkActionId: 'bulk' };
      const parsed = ReviewCommentPrepareMutationRequestV1Schema.parse(body);
      const derived = deriveReviewCommentStructuralMutationV1({ mutation: parsed.mutation, accountId: context.accountId,
        actor: repairer, current: [split.structural], runtime: { now: () => 3, createId: prefix => `${prefix}-late` } });
      failed = derived.failed;
      return { v: 1, receipt: 'receipt', request: parsed, replayed: false, ...derived };
    };
    const run = (actionId: 'reviews.comments.transition' | 'reviews.comments.bulkTransition', change: Record<string, unknown>) =>
      executeReviewCommentTransportV1({ actionId, context, actor: repairer, request, randomBytes: length => new Uint8Array(length).fill(98),
        input: { workspace, expectedState: 'open', toState: 'resolved', evidence: [commit], clientMutationId: 'again',
          ...(actionId === 'reviews.comments.transition' ? { commentId: resolved.id, expectedServerRevision: 1 }
            : { commentIds: [resolved.id], expectedServerRevisions: { [resolved.id]: 1 } }), ...change } });

    await expect(run('reviews.comments.transition', {})).resolves.toEqual({ comment: resolved });
    await expect(run('reviews.comments.bulkTransition', {})).resolves.toMatchObject({ updated: [resolved], failed: [] });

    for (const other of [{ evidence: [{ kind: 'commit', sha: 'b'.repeat(40) }] }, { toState: 'dismissed' }, { reviewTriageStatus: 'reject' }]) {
      await expect(run('reviews.comments.transition', other)).rejects.toMatchObject({ code: 'review_comment_conflict' });
      await expect(run('reviews.comments.bulkTransition', other)).resolves.toMatchObject({ updated: [],
        failed: [{ commentId: resolved.id, errorCode: 'review_comment_conflict' }] });
    }
  });

  it.each(['agent', 'mcp', 'cli', 'voice'] as const)('admits durable comment CRUD on %s and keeps sensitive fields off the real HTTP boundary', async (surface) => {
    const actor = surface === 'agent' || surface === 'mcp'
      ? { kind: 'agent' as const, agentId: 'codex', sessionId: 'session-1' }
      : { kind: 'user' as const, userId: context.accountId };
    const creation = { ...create, ...(actor.kind === 'agent' ? { sessionId: actor.sessionId } : {}) };
    const stored = new Map<string, StoredReviewCommentV1>();
    const wire: unknown[] = [];
    let prepared: readonly ReviewCommentPreparedRecordV1[] = [];
    let sequence = 0;
    let nonce = 0;
    let failures: unknown[] = [];
    let bulkActionId: string | undefined;
    const approvalRequests: ApprovalRequest[] = [];
    const executor = createActionExecutor({
      readActionsSettings: (actionContext) => actionContext.actionsSettings ?? ActionsSettingsV1Schema.parse({ v: 1 }),
      approvalsCreate: async ({ request }) => {
        approvalRequests.push(request);
        return { artifactId: 'comment-approval' };
      },
      reviewCommentAction: async ({ actionId, input, reviewCommentPrincipal }) => {
        if (actionId === 'reviews.comments.claimPublicationDispatch') throw new Error('Publication is not a comment CRUD operation');
        return executeReviewCommentTransportV1({
          actionId, input, context, actor: reviewCommentPrincipal?.actor ?? actor, randomBytes: (length) => new Uint8Array(length).fill(++nonce),
          request: async (request) => {
            wire.push(request);
            if (request.method === 'get') return request.path === '/v1/reviews/comments'
              ? { items: [...stored.values()], cursor: null }
              : { comment: stored.get(decodeURIComponent(request.path.split('/').at(-1)!)) };
            if (request.path.endsWith('/mutations/prepare')) {
              const body = ReviewCommentPrepareMutationRequestV1Schema.parse(request.body);
              const result = deriveReviewCommentStructuralMutationV1({ mutation: body.mutation, accountId: context.accountId,
                actor, current: [...stored.values()].map((item) => item.structural), runtime: { now: () => 100 + sequence,
                  createId: (prefix) => `${prefix}-${++sequence}` } });
              prepared = result.records.map((record) => {
                const previousId = body.mutation.actionId === 'reviews.comments.reply' ? body.mutation.input.parentCommentId : record.structural.id;
                const prior = stored.get(previousId);
                return { ...record, ...(prior ? { previous: { structural: prior.structural,
                  source: { v: 1 as const, layout: 'canonical_v1' as const, envelope: prior.sensitiveEnvelope } } } : {}) };
              });
              failures = result.failed;
              bulkActionId = result.bulkActionId;
              return { v: 1, receipt: 'receipt-1', request: body, records: prepared, replayed: false, failed: failures, bulkActionId };
            }
            const body = ReviewCommentCommitMutationRequestV1Schema.parse(request.body);
            const comments = body.records.map((item) => {
              const structural = prepared.find((candidate) => candidate.structural.id === item.commentId)!.structural;
              const record: StoredReviewCommentV1 = { v: 1, structural, sensitiveEnvelope: item.sensitiveEnvelope };
              expect(openStoredReviewCommentV1({ stored: record, mode: 'e2ee', material: context.material! }).status).toBe('available');
              stored.set(structural.id, record);
              return record;
            });
            return { v: 1, comments, replayed: false, failed: failures, bulkActionId };
          },
        });
      },
    });
    const actionContext = { surface, serverId: 'home', defaultSessionId: 'session-1',
      actionRequestId: `comment-create-${surface}`, actionCaller: { kind: 'host' as const },
      ...(actor.kind === 'agent' ? { reviewCommentPrincipal: { actor } } : {}),
    };
    // Where the person chose Ask first for a connected assistant, nothing is written before their yes.
    if (surface === 'mcp') {
      expect(await executor.execute('reviews.comments.create', creation, { ...actionContext, actionsSettings: ActionsSettingsV1Schema.parse({
        v: 1, actions: { 'reviews.comments.create': { approvalRequiredSurfaces: ['mcp'] } } }) })).toMatchObject({
        ok: true, result: { kind: 'approval_request_created', artifactId: 'comment-approval' },
      });
      expect(approvalRequests).toMatchObject([{ actionId: 'reviews.comments.create', actionArgs: creation, status: 'open' }]);
      expect(stored.size).toBe(0);
    }
    expect(await executor.execute('reviews.comments.create', creation, { ...actionContext,
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { 'reviews.comments.create': { enabled: false } } }),
    })).toMatchObject({ ok: false, errorCode: 'action_disabled' });
    expect(wire).toEqual([]);
    const run = async (actionId: Exclude<ReviewCommentActionIdV1, 'reviews.comments.claimPublicationDispatch'>, input: Record<string, unknown>) => {
      const result = await executor.execute(actionId, input, {
        ...actionContext,
        // Removing a comment asks everywhere; every other change needs no waiver.
        ...(actionId === 'reviews.comments.redact'
          ? { actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [actionId]: [surface] } }) } : {}),
      });
      if (!result.ok) throw new Error(result.errorCode);
      return result.result;
    };
    let { comment } = ReviewCommentActionOutputSchemasV1['reviews.comments.create'].parse(await run('reviews.comments.create', creation));
    expect(ReviewCommentActionOutputSchemasV1['reviews.comments.get'].parse(await run('reviews.comments.get', {
      commentId: comment.id,
    })).comment).toEqual(comment);
    expect(ReviewCommentActionOutputSchemasV1['reviews.comments.list'].parse(await run('reviews.comments.list', {
      workspace,
    })).items).toEqual([comment]);
    const input = () => ({ workspace, commentId: comment.id, expectedServerRevision: comment.serverRevision });
    comment = ReviewCommentActionOutputSchemasV1['reviews.comments.edit'].parse(await run('reviews.comments.edit', {
      ...input(), expectedBodyVersion: 1, nextBody: 'PRIVATE-edited', reason: 'PRIVATE-edit-reason', clientMutationId: 'edit-1',
    })).comment;
    expect(comment).toMatchObject({ body: 'PRIVATE-edited', bodyVersion: 2, edits: [{ previousBody: create.body, nextBody: 'PRIVATE-edited' }] });
    comment = ReviewCommentActionOutputSchemasV1['reviews.comments.attachEvidence'].parse(await run('reviews.comments.attachEvidence', {
      ...input(), evidence: [{ kind: 'reasoning', message: 'PRIVATE-evidence' }], clientMutationId: 'evidence-1',
    })).comment;
    comment = ReviewCommentActionOutputSchemasV1['reviews.comments.transition'].parse(await run('reviews.comments.transition', {
      ...input(), expectedState: 'open', toState: 'open', reviewTriageStatus: 'defer',
      reason: 'PRIVATE-defer', clientMutationId: 'transition-1',
    })).comment;
    comment = ReviewCommentActionOutputSchemasV1['reviews.comments.setDisposition'].parse(await run('reviews.comments.setDisposition', {
      ...input(), disposition: 'blocking', clientMutationId: 'disposition-1',
    })).comment;
    const reply = ReviewCommentActionOutputSchemasV1['reviews.comments.reply'].parse(await run('reviews.comments.reply', {
      workspace, parentCommentId: comment.id, expectedParentServerRevision: comment.serverRevision,
      body: 'PRIVATE-reply', clientMutationId: 'reply-1',
    }));
    expect(reply.parent).toEqual(comment);
    expect(reply.comment).toMatchObject({ body: 'PRIVATE-reply', parentCommentId: comment.id, threadId: comment.threadId });
    const bulk = ReviewCommentActionOutputSchemasV1['reviews.comments.bulkTransition'].parse(await run('reviews.comments.bulkTransition', {
      workspace, commentIds: [comment.id, 'missing'], expectedServerRevisions: { [comment.id]: comment.serverRevision, missing: 1 },
      expectedState: 'open', toState: 'resolved', reviewTriageStatus: 'accept', reason: 'PRIVATE-resolution', clientMutationId: 'bulk-1',
    }));
    expect(bulk.failed).toMatchObject([{ commentId: 'missing', errorCode: 'review_comment_not_found' }]);
    comment = bulk.updated[0]!;
    expect(comment).toMatchObject({ state: 'resolved', reviewTriageStatus: 'accept' });
    expect(comment.transitions.at(-1)).toMatchObject({ reviewTriageStatus: 'accept', bulkActionId: bulk.bulkActionId });
    comment = ReviewCommentActionOutputSchemasV1['reviews.comments.redact'].parse(await run('reviews.comments.redact', {
      ...input(), reason: 'PRIVATE-redaction', clientMutationId: 'redact-1',
    })).comment;
    expect(comment).toMatchObject({ body: '', edits: [], flags: { redacted: true }, tombstone: { reason: 'PRIVATE-redaction' } });
    // A group id is an intentional structural mutation field, unlike sensitive metadata payloads.
    const sensitiveBytes = JSON.stringify(wire).split('PRIVATE-new-group').join('authorized-group-id');
    expect(sensitiveBytes).not.toContain('PRIVATE-');
  });

  it('preserves equivalent-create retry equality while separating actors, modes and logical effects', () => {
    const bound = (input: Record<string, unknown>, owner = actor, crypto = context) => buildReviewCommentCreateEquivalenceCommitmentV1({ context: crypto, actor: owner, input });
    expect(bound(create)).toBe(bound({ ...create, clientMutationId: 'retry', snapshot: { ...create.snapshot, capturedAt: 200 } }));
    expect(bound(create)).not.toBe(bound({ ...create, body: 'changed' }));
    expect(bound(create)).not.toBe(bound(create, { ...actor, userId: 'another-user' }));
    expect(bound(create)).not.toBe(bound(create, actor, { ...context, mode: 'plain', material: null }));
  });

  it('rejects missing material before HTTP and binds content to Account and persisted mode', async () => {
    let requests = 0;
    const comment: ReviewCommentV1 = { v: 1, id: 'comment-1', accountId: context.accountId, workspace,
      anchor: create.anchor, snapshot: create.snapshot, body: create.body, bodyVersion: 1, edits: [], author: actor,
      state: 'open', flags: {}, dispositions: {}, threadId: 'comment-1', transitions: [], createdAt: 1, updatedAt: 1, serverRevision: 1 };
    const split = splitReviewCommentV1(comment);
    const stored: StoredReviewCommentV1 = { v: 1, structural: split.structural,
      sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({ ...split, mode: 'plain' }) };
    const get = (crypto: ReviewCommentTransportContextV1) => executeReviewCommentTransportV1({ actionId: 'reviews.comments.get',
      input: { commentId: comment.id }, context: crypto, actor, randomBytes: (length) => new Uint8Array(length),
      request: async () => { requests++; return { comment: stored }; } });
    await expect(get({ ...context, material: null })).rejects.toMatchObject({ code: 'review_comment_encryption_material_unavailable' });
    expect(requests).toBe(0);
    await expect(get(context)).rejects.toMatchObject({ code: 'review_comment_encryption_mode_mismatch' });
    await expect(get({ ...context, mode: 'plain', material: null })).resolves.toEqual({ comment });
    await expect(get({ ...context, accountId: 'other', mode: 'plain', material: null })).rejects.toMatchObject({ code: 'review_comment_content_binding_mismatch' });
  });
});
