import { describe, expect, it, vi } from 'vitest';
import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import { runTriageAttention } from '../attention/runtime.js';
import { TRIAGE_PLUGIN } from '../manifest.js';
import { REVIEW_DESCRIPTOR_V1 } from './contribution.js';
import { readReviewAttentionV1 } from './source.js';
import { reviewTriageRouteV1, type TriageReadAttentionInputV1 } from '@happier-dev/triage-protocol/v1';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';

type Notice = Parameters<PluginInvocationContext['services']['notifications']['send']>[0];

describe('Review attention invalidation', () => {
  it.each([
    { change: 'settled', trigger: 'reconnect', retires: true },
    { change: 'withdrawn', trigger: 'connected invalidation', retires: true },
    { change: 'deleted', trigger: 'reconnect', retires: true },
    { change: '503', trigger: 'reconnect', retires: false },
    { change: 'offline', trigger: 'connected invalidation', retires: false },
    { change: 'list approval', trigger: 'reconnect', retires: false },
    { change: 'detail approval', trigger: 'connected invalidation', retires: false },
    { change: 'sign-in required', trigger: 'connected invalidation', retires: false },
  ])('reconciles an open notice after $change on $trigger', async ({ change, trigger, retires }) => {
    vi.useFakeTimers();
    const { watchableCollections } = createTestkitCorpusCollections();
    const listeners = new Map<string, (event: { payload: unknown }) => Promise<void>>();
    const notices: Notice[] = [];
    const reviewReads: unknown[] = [];
    const reviewHeaderReads: string[][] = [];
    const controller = new AbortController();
    const accountId = '3160a9b5-f765-45be-a43f-70ebc630c6db';
    const counts = { total: 0, needsDecision: 0 };
    let hasDebt = true;
    const review = (reviewId: string, requestedVerdict: boolean) => ({
      reviewId, subjectKind: 'comparison', state: 'completed', counts,
      needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: requestedVerdict,
        requestedVerdict, pendingDecisions: false, canSubmitVerdict: reviewId === 'owed' },
    });
    const context = { signal: controller.signal, services: {
      storage: { account: { collection: () => watchableCollections.sourceInstances } },
      events: { host: { subscribe: (target: { eventId: string }, listener: (event: { payload: unknown }) => Promise<void>) => {
        listeners.set(target.eventId, listener); return { dispose() {} };
      } } },
      targetedContributions: { observeForSelf: () => ({ readCurrent: async () => ({ contributions: [{
        contributor: { pluginId: 'happier.triage', contributionId: 'reviews' },
        descriptor: REVIEW_DESCRIPTOR_V1, operations: { readAttention: { role: 'readAttention' } },
      }] }), dispose() {} }) },
      actions: {
        executeAdmittedTargetedOperation: async (_operation: unknown, input: TriageReadAttentionInputV1) => readReviewAttentionV1(input, context),
        execute: async (id: string, input: { scope?: string; cursor?: string; artifactIds?: string[]; reviewIds?: string[] }) => {
          if (id === 'reviews.list') {
            reviewReads.push(input);
            if (input.scope === 'needsYou') return { items: hasDebt ? [review('owed', true)] : [], cursor: null };
            if (input.reviewIds) {
              expect(input.reviewIds).toEqual(['owed']);
              if (change === '503') throw new PluginError({ code: 'home_unavailable', details: { status: 503 } });
              if (change === 'offline') throw new TypeError('fetch failed');
              if (change === 'list approval') return { kind: 'approval_request_created', artifactId: 'approval', actionId: id };
              return { items: change === 'settled' ? [review('owed', false)] : [], cursor: null };
            }
            return input.cursor ? { items: [review('owed', hasDebt)], cursor: null }
              : { items: [review('clean', false)], cursor: 'next' };
          }
          if (id === 'artifact.list' && input.artifactIds) {
            reviewHeaderReads.push(input.artifactIds);
            return { items: input.artifactIds.map(artifactId => ({ artifactId, header: { title: artifactId } })) };
          }
          if (id === 'artifact.list') {
            const opened = notices.at(-1);
            return { items: opened && !opened.resolved ? [{ artifactId: 'notice', ownerAccountId: accountId, access: 'owner', publicAudience: 'none',
              header: { v: 1, kind: 'account_notice.v1', title: 'owed', status: 'open', type: 'decision', resolved: false,
                source: { kind: 'plugin', pluginId: 'happier.triage', itemId: opened.itemId },
                page: { pageId: 'triage', subPath: reviewTriageRouteV1('owed') } },
            }] : [] };
          }
          if (id === 'review.get') {
            if (change === 'detail approval') return { kind: 'approval_request_created', artifactId: 'approval', actionId: id };
            if (hasDebt || change === 'settled') return { review: review('owed', hasDebt), reviewHeader: { title: 'owed' }, human: { needsYou: review('owed', hasDebt).needsYou } };
            const details = change === 'sign-in required' ? { error: 'review_not_found', signInTeamId: 'team' } : { error: 'review_not_found' };
            throw new PluginError({ code: 'review_not_found', details });
          }
          throw new Error(`Unexpected Action ${id}`);
        },
      }, notifications: { send: async (notice: Notice) => { notices.push(notice); return { deliveries: [], replayed: false }; } },
      logger: { warn() {} },
    } } as unknown as BackgroundServiceContext;
    const running = runTriageAttention(context);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(reviewReads).toEqual([expect.objectContaining({ scope: 'needsYou' })]);
      expect(reviewHeaderReads).toEqual([['owed']]);
      expect(notices).toEqual([expect.objectContaining({ title: 'owed', resolved: false })]);
      hasDebt = false;
      if (trigger === 'reconnect') {
        await listeners.get('@happier/automation/event-sources-invalidated')?.({ payload: { reason: 'reconnect' } });
      } else {
        await listeners.get('@happier/account/entities-invalidated')?.({ payload: { reviewIds: ['owed'] } });
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(reviewReads.at(-1)).toMatchObject({ reviewIds: ['owed'] });
      expect(notices).toHaveLength(retires ? 2 : 1);
      expect(notices.at(-1)).toMatchObject({ itemId: notices[0]?.itemId, title: 'owed', type: 'decision',
        page: notices[0]?.page, resolved: retires });
    } finally { controller.abort(); await running; vi.useRealTimers(); }
  });

  it.each([
    { storage: 'ready', refusal: undefined },
    { storage: 'unbound', refusal: 'triage_account_storage_unavailable' },
    { storage: 'collection refused', refusal: 'collection_unavailable' },
  ])('publishes and settles the same Review notice with Account storage $storage', async ({ storage, refusal }) => {
    vi.useFakeTimers();
    const { watchableCollections } = createTestkitCorpusCollections();
    const sourceInstances = watchableCollections.sourceInstances;
    const storageRefusals: string[] = [];
    const listeners = new Map<string, (event: { payload: unknown }) => Promise<void>>();
    const calls: string[] = [];
    const notices: Notice[] = [];
    const requester = { actorKind: 'person', accountId: 'd71dfd69-e2d9-4f92-8453-d4fd74f8f2b1' } as const;
    let requestedBy: typeof requester | undefined = requester;
    let needsYou = true;
    let requestedVerdict = true;
    const facts = () => ({ reviewId: 'review-a', roundOrdinal: 1, reason: 'review_needs_you' as const,
      needsYou, requestedVerdict, pendingDecisions: needsYou && !requestedVerdict, canSubmitVerdict: true });
    const counts = { total: 3, needsDecision: 1, findingsBySeverity: { blocker: 1, medium: 2 }, blockingCount: 1 };
    const controller = new AbortController();
    const context = { signal: controller.signal, services: {
      storage: storage === 'unbound' ? {} : { account: { collection: () => ({ ...sourceInstances, query: async (...args: Parameters<typeof sourceInstances.query>) => {
        // The Home Collection transport refuses its roster, independent of signed Review reads.
        if (storage === 'collection refused') throw new PluginError({ code: 'collection_unavailable' });
        return sourceInstances.query(...args);
      } }) } },
      events: { host: { subscribe: (target: { eventId: string }, listener: (event: { payload: unknown }) => Promise<void>) => {
        listeners.set(target.eventId, listener); return { dispose() {} };
      } } },
      targetedContributions: { observeForSelf: () => ({ readCurrent: async () => ({ contributions: [{
        contributor: { pluginId: 'happier.triage', contributionId: 'reviews' },
        descriptor: REVIEW_DESCRIPTOR_V1, operations: { readAttention: { role: 'readAttention' } },
      }] }), dispose() {} }) },
      actions: {
        // Admission and host Actions are transport boundaries; the real source
        // derives both initial and invalidated attention from Review owner facts.
        executeAdmittedTargetedOperation: async (_operation: unknown, input: TriageReadAttentionInputV1) => {
          calls.push('list'); return readReviewAttentionV1(input, context);
        },
        execute: async (id: string, input: { reviewIds?: string[]; artifactIds?: string[] }) => {
          if (id === 'artifact.list') return { items: input.artifactIds ? [{ artifactId: 'review-a',
            ownerAccountId: '5e3a0581-6f3d-4e73-bf40-383db0be6c3e',
            header: { v: 1, kind: 'review.v1', reviewId: 'review-a', title: 'Review title',
              ...(requestedBy ? { requestedBy } : {}) },
          }] : [] };
          if (id === 'reviews.list') {
            if (input.reviewIds) calls.push(`${id}:${input.reviewIds.join(',')}`);
            return { items: needsYou || input.reviewIds
              ? [{ reviewId: 'review-a', subjectKind: 'comparison', counts, needsYou: facts() }] : [], cursor: null };
          }
          throw new Error(`Unexpected Action ${id}`);
        },
      }, notifications: { send: async (notice: Notice) => {
        notices.push(notice); return { deliveries: [], replayed: false };
      } }, logger: { warn(_message: string, fields?: { code?: string }) {
        if (fields?.code) storageRefusals.push(fields.code);
      } },
    } } as unknown as BackgroundServiceContext;
    const kit = await createPluginTestkit({ manifest: TRIAGE_PLUGIN.manifest, module: TRIAGE_PLUGIN });
    const runner = kit.registration('backgroundServices', 'attention');
    if (!runner) throw new Error('Review attention producer is not registered');
    const running = runner(context);
    void running.catch(() => {});
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toEqual(['list']);
      expect(notices).toHaveLength(1);
      expect(storageRefusals).toEqual(refusal === undefined ? [] : [refusal]);
      expect(notices[0]).toMatchObject({ type: 'decision', resolved: false, title: 'Review title',
        reviewAttention: { requestedVerdict: true, subjectKind: 'comparison', requestedBy: requester },
        noticeActivity: { kind: 'review', findingsBySeverity: { blocker: 1, medium: 2 }, blockingCount: 1, verdictOwed: true } });
      await listeners.get('@happier/account/entities-invalidated')?.({ payload: { entityIds: ['unrelated'] } });
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toEqual(['list']);
      expect(notices).toHaveLength(1);
      requestedVerdict = false;
      await listeners.get('@happier/account/entities-invalidated')?.({ payload: { entityIds: ['review-a'], reviewIds: ['review-a'] } });
      await vi.advanceTimersByTimeAsync(0);
      expect(notices).toHaveLength(2);
      expect(notices[1]).toMatchObject({ itemId: notices[0]?.itemId, page: notices[0]?.page,
        type: 'decision', resolved: false, reviewAttention: { requestedVerdict: false, subjectKind: 'comparison', requestedBy: requester },
        noticeActivity: { kind: 'review', findingsBySeverity: { blocker: 1, medium: 2 }, blockingCount: 1, verdictOwed: false } });
      requestedBy = undefined;
      await listeners.get('@happier/account/entities-invalidated')?.({ payload: { entityIds: ['review-a'], reviewIds: ['review-a'] } });
      await vi.advanceTimersByTimeAsync(0);
      expect(notices).toHaveLength(3);
      expect(notices[2]).toMatchObject({ itemId: notices[0]?.itemId, resolved: false,
        reviewAttention: { requestedVerdict: false, subjectKind: 'comparison' } });
      expect(notices[2]?.reviewAttention).not.toHaveProperty('requestedBy');
      needsYou = false;
      await listeners.get('@happier/account/entities-invalidated')?.({ payload: { entityIds: ['review-a'], reviewIds: ['review-a'] } });
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toEqual(['list', 'reviews.list:review-a', 'reviews.list:review-a', 'reviews.list:review-a']);
      expect(notices).toHaveLength(4);
      expect(notices[3]).toMatchObject({ itemId: notices[0]?.itemId, page: notices[0]?.page,
        type: 'decision', resolved: true, noticeActivity: { verdictOwed: false, result: 'settled' } });
      expect(notices[3]).not.toHaveProperty('reviewAttention');
      await listeners.get('@happier/automation/event-sources-invalidated')?.({ payload: { reason: 'reconnect' } });
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toEqual(['list', 'reviews.list:review-a', 'reviews.list:review-a', 'reviews.list:review-a', 'list']);
      expect(notices.at(-1)).toMatchObject({ itemId: notices[0]?.itemId, resolved: true });
      expect(notices).toHaveLength(4);
    } finally { controller.abort(); await running.catch(() => {}); await kit.dispose(); vi.useRealTimers(); }
  });

  it('bounds concurrent exact Review list calls during reconnect notice reconciliation and invalidation bursts', async () => {
    vi.useFakeTimers();
    const { watchableCollections } = createTestkitCorpusCollections();
    const listeners = new Map<string, (event: { payload: unknown }) => Promise<void>>();
    const notices: Notice[] = [];
    const warnings: string[] = [];
    const controller = new AbortController();
    const accountId = '3160a9b5-f765-45be-a43f-70ebc630c6db';
    const counts = { total: 0, needsDecision: 0 };
    const staleIds = Array.from({ length: 8 }, (_, idx) => `stale-${idx}`);
    const burstIds = Array.from({ length: 8 }, (_, idx) => `burst-${idx}`);
    let inFlight = 0;
    let maxInFlight = 0;
    let totalReads = 0;
    const settledReview = (reviewId: string) => ({
      reviewId, subjectKind: 'comparison', state: 'completed', counts,
      needsYou: { reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: false,
        requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: true },
    });
    const context = { signal: controller.signal, services: {
      storage: { account: { collection: () => watchableCollections.sourceInstances } },
      events: { host: { subscribe: (target: { eventId: string }, listener: (event: { payload: unknown }) => Promise<void>) => {
        listeners.set(target.eventId, listener); return { dispose() {} };
      } } },
      targetedContributions: { observeForSelf: () => ({ readCurrent: async () => ({ contributions: [{
        contributor: { pluginId: 'happier.triage', contributionId: 'reviews' },
        descriptor: REVIEW_DESCRIPTOR_V1, operations: { readAttention: { role: 'readAttention' } },
      }] }), dispose() {} }) },
      actions: {
        executeAdmittedTargetedOperation: async (_operation: unknown, input: TriageReadAttentionInputV1) => readReviewAttentionV1(input, context),
        execute: async (id: string, input: { reviewIds?: string[]; artifactIds?: string[] }) => {
          if (id === 'reviews.list' && !input.reviewIds) return { items: [], cursor: null };
          if (id === 'artifact.list' && input.artifactIds) {
            return { items: input.artifactIds.map(artifactId => ({ artifactId, header: { title: artifactId } })) };
          }
          if (id === 'artifact.list') {
            return {
              items: staleIds.map((reviewId, idx) => ({
                artifactId: `notice-${idx}`,
                ownerAccountId: accountId,
                access: 'owner',
                publicAudience: 'none',
                header: {
                  v: 1, kind: 'account_notice.v1', title: reviewId, status: 'open', type: 'decision', resolved: false,
                  source: { kind: 'plugin', pluginId: 'happier.triage', itemId: `item-${reviewId}` },
                  page: { pageId: 'triage', subPath: reviewTriageRouteV1(reviewId) },
                },
              })),
            };
          }
          const reviewId = input.reviewIds?.[0];
          if (id === 'reviews.list' && reviewId) {
            totalReads += 1;
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            try {
              await new Promise<void>(resolve => setTimeout(resolve, 10));
              if (reviewId === 'stale-3' || reviewId === 'burst-1') throw new Error('transient read error');
              return { items: [settledReview(reviewId)], cursor: null };
            } finally {
              inFlight -= 1;
            }
          }
          throw new Error(`Unexpected Action ${id}`);
        },
      },
      notifications: { send: async (notice: Notice) => { notices.push(notice); return { deliveries: [], replayed: false }; } },
      logger: { warn(msg: string) { warnings.push(msg); } },
    } } as unknown as BackgroundServiceContext;

    const running = runTriageAttention(context);
    try {
      // Phase 1: initial/reconnect stale review notice reconciliation (8 stale notices, 1 transient error).
      await vi.advanceTimersByTimeAsync(100);
      expect(totalReads).toBe(8);
      expect(maxInFlight).toBeGreaterThanOrEqual(2);
      expect(maxInFlight).toBeLessThanOrEqual(4);
      expect(warnings).toContain('Review notice reconciliation unavailable');
      expect(notices.filter(n => n.resolved)).toHaveLength(7);

      // Phase 2: invalidation burst with 8 reviewIds (1 early transient error on burst-1) must stay bounded (<= 4)
      // and still read/publish queued siblings beyond the concurrency window (burst-4..7).
      maxInFlight = 0;
      totalReads = 0;
      notices.length = 0;
      warnings.length = 0;
      await listeners.get('@happier/account/entities-invalidated')?.({ payload: { entityIds: burstIds, reviewIds: burstIds } });
      await vi.advanceTimersByTimeAsync(100);
      expect(totalReads).toBe(8);
      expect(maxInFlight).toBeGreaterThanOrEqual(2);
      expect(maxInFlight).toBeLessThanOrEqual(4);
      expect(warnings).toContain('Review attention unavailable');
      expect(notices).toHaveLength(7);
    } finally { controller.abort(); await running; vi.useRealTimers(); }
  });
});
