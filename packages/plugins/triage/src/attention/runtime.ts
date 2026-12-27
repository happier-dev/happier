import { indexTriageAdmittedSourcesV1, readAccountDataSourceRecordsV1 } from '../corpus/configuration/accountDataSources.js';
import type { BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import { createCoalescedScheduler, mapWithConcurrency, sleepWithSignal } from '@happier-dev/plugin-sdk/async';
import type { PluginAccountCollectionForDefinition } from '@happier-dev/plugin-sdk/collections';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { buildTriageEntryRouteSegmentV1, TriageReadAttentionResultV1Schema, type TriageConfiguredSourceInstanceV1 } from '@happier-dev/triage-protocol/v1';
import { publishTriageAttentionV1 } from '@happier-dev/triage-sources/runtime';
import { type TriageAdmittedSourceV1 } from '../actions/listEntries.js';
import { CORPUS_SOURCE_INSTANCES_COLLECTION } from '../corpus/collections/definitions.js';
import { CORPUS_SOURCE_INSTANCES_INDEX_ID, CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../corpus/collections/ids.js';
import { projectActiveConfiguredSourceRows, readStoredActiveConfiguredSourceRows } from '../corpus/configuration/readConfiguredSourceRows.js';
import { TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1 } from '../targetedContributions.js';
import { requireTriageAccountStorage, TRIAGE_ACCOUNT_STORAGE_UNAVAILABLE_CODE } from '../requiredAccountStorage.js';
import { REVIEW_TRIAGE_SOURCE_V1 } from '@happier-dev/triage-protocol/v1';
import { REVIEW_ACCOUNT_DATA_INSTANCE_V1, readOneReviewAttentionV1, readUnresolvedReviewNoticesV1, type ReviewNoticeV1 } from '../reviews/source.js';
import { buildTriageQueueNoticeActivity, readTriageAttentionQueue } from './queue.js';

const TRIAGE_REVIEW_ATTENTION_CONCURRENCY = 4;
type Operation = NonNullable<TriageAdmittedSourceV1['operations']['readAttention']>;
type Feed = {
  revision: number;
  occurrenceId: string | undefined;
  controller: AbortController;
  running?: Promise<void>;
  cursor?: { v: 1; token: string };
};

async function reconcileReviewAttention(
  context: Pick<BackgroundServiceContext, 'services' | 'signal'>,
  reviewId: string,
  readNotice: () => ReviewNoticeV1 | undefined | Promise<ReviewNoticeV1 | undefined>,
  publish: (item: NonNullable<Awaited<ReturnType<typeof readOneReviewAttentionV1>>>) => Promise<unknown>,
) {
  context.signal.throwIfAborted();
  const item = await readOneReviewAttentionV1(reviewId, context);
  if (item) {
    await publish(item);
  } else if (item === null) {
    const notice = await readNotice();
    if (!notice) return;
    context.signal.throwIfAborted();
    await context.services.notifications.send({
      ...notice, clientRequestId: globalThis.crypto.randomUUID(), categoryId: 'source-attention', resolved: true,
    }, { signal: context.signal });
  }
}

async function followFeed(context: BackgroundServiceContext, instance: TriageConfiguredSourceInstanceV1, operation: Operation, feed: Feed,
  readQueue: () => ReturnType<typeof readTriageAttentionQueue>) {
  const signal = feed.controller.signal;
  const activeReviews = instance.instance.sourceInstanceId === REVIEW_ACCOUNT_DATA_INSTANCE_V1.sourceInstanceId
    ? new Set<string>() : undefined;
  while (!signal.aborted) {
    const result = TriageReadAttentionResultV1Schema.parse(await context.services.actions.executeAdmittedTargetedOperation(operation, {
      v: 1, instance, ...(feed.cursor === undefined ? {} : { cursor: feed.cursor }),
    }, { signal }));
    signal.throwIfAborted();
    if (result.kind === 'failed') {
      context.services.logger.warn('Triage attention source unavailable', { sourceInstanceId: instance.instance.sourceInstanceId, code: result.failure.code });
      // Without source retry evidence, rejoin at the next lifecycle invalidation.
      if (result.failure.retryNotBeforeMs === undefined) return;
      const delay = result.failure.retryNotBeforeMs - Date.now();
      if (delay > 0) await sleepWithSignal(delay, signal);
      continue;
    }
    const queue = result.items.some(item => !item.reviewAttention && item.noticeActivity?.kind !== 'review')
      ? await readQueue() : undefined;
    const publishItem = (
      entryRef: { source: typeof instance.instance.source } & (typeof result.items)[number]['localRef'],
      item: (typeof result.items)[number],
    ) => {
      signal.throwIfAborted();
      return publishTriageAttentionV1({ services: context.services, signal }, {
        entryRef, reason: item.reason, instance, notice: {
          clientRequestId: globalThis.crypto.randomUUID(), categoryId: 'source-attention',
          title: item.title, type: item.type, resolved: item.resolved,
          ...(item.reviewAttention ? { reviewAttention: item.reviewAttention } : {}),
          ...(!item.reviewAttention && { noticeActivity: buildTriageQueueNoticeActivity(instance, queue, item.noticeActivity) }),
          ...(item.reviewAttention && item.noticeActivity && { noticeActivity: item.noticeActivity }),
          page: { pageId: 'triage', subPath: buildTriageEntryRouteSegmentV1(entryRef) },
        },
      });
    };
    const itemChains = new Map<string, Promise<unknown>>();
    for (const item of result.items) {
      signal.throwIfAborted();
      activeReviews?.add(item.localRef.entryId);
      const entryRef = { source: instance.instance.source, ...item.localRef };
      const key = `${buildTriageEntryRouteSegmentV1(entryRef)}\0${item.reason}`;
      const previous = itemChains.get(key);
      itemChains.set(key, previous ? previous.then(() => publishItem(entryRef, item)) : publishItem(entryRef, item));
    }
    await Promise.all(itemChains.values());
    feed.cursor = result.cursor;
    if (result.nextPage) continue;
    if (activeReviews) {
      const noticeContext = { services: context.services, signal };
      const unresolved = await readUnresolvedReviewNoticesV1(noticeContext);
      const staleReviewIds = [...unresolved.keys()].filter(reviewId => !activeReviews.has(reviewId));
      await mapWithConcurrency(staleReviewIds, TRIAGE_REVIEW_ATTENTION_CONCURRENCY, async reviewId => {
        try {
          await reconcileReviewAttention(noticeContext, reviewId, () => unresolved.get(reviewId), async item => {
            if (item.resolved) await publishItem({ source: instance.instance.source, ...item.localRef }, item);
          });
        } catch (error) {
          if (signal.aborted) throw error;
          context.services.logger.warn('Review notice reconciliation unavailable');
        }
      }, { signal });
    }
    if (result.pollIntervalMs === undefined) return;
    await sleepWithSignal(result.pollIntervalMs, signal);
  }
}

/** The SDK owns adoption/lifetime. Only sources with a finite feed role join this loop. */
export async function runTriageAttention(context: BackgroundServiceContext): Promise<void> {
  type StoredSources = PluginAccountCollectionForDefinition<typeof CORPUS_SOURCE_INSTANCES_COLLECTION>;
  let rows: StoredSources | undefined;
  let configuration: ReturnType<StoredSources['watch']> | undefined;
  const reportStorageRefusal = (error: unknown): undefined => {
    if (!isPluginError(error) || !(
      error.code === TRIAGE_ACCOUNT_STORAGE_UNAVAILABLE_CODE || error.code === 'plugin_account_storage_unavailable' || error.code === 'collection_unavailable'
    )) throw error;
    if (!context.signal.aborted) context.services.logger.warn('Triage attention Account storage unavailable', { code: error.code });
  };
  const feeds = new Map<string, Feed>();
  const stop = () => { for (const feed of feeds.values()) feed.controller.abort(); };
  const observation = context.services.targetedContributions.observeForSelf(TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1, { onInvalidated: () => reconcile.trigger() });
  let queueRead: ReturnType<typeof readTriageAttentionQueue> | undefined;
  const readQueue = () => queueRead ??= readTriageAttentionQueue(context, options => observation.readCurrent(options))
    .finally(() => { queueRead = undefined; });
  const reconcile = createCoalescedScheduler({
    onError: () => { if (!context.signal.aborted) context.services.logger.warn('Triage attention source discovery failed'); },
    drain: async () => {
      const admitted = await observation.readCurrent({ signal: context.signal });
      const sources = indexTriageAdmittedSourcesV1(admitted.contributions);
      const stored = rows && await readStoredActiveConfiguredSourceRows(rows, { signal: context.signal }).catch(reportStorageRefusal);
      // Setup-free feeds use their admitted contribution even when the stored roster is unavailable.
      const configured = projectActiveConfiguredSourceRows(stored ?? [], {
        accountDataSources: readAccountDataSourceRecordsV1(sources),
      });
      const current = new Set<string>();
      const pendingStarts: Array<{
        id: string;
        record: (typeof configured.records)[number];
        operation: Operation;
        occurrenceId: string | undefined;
        cursor: Feed['cursor'];
      }> = [];
      const retiring: Array<Promise<void> | undefined> = [];
      for (const record of configured.records) {
        const contribution = sources.get(record.value.sourceQualifiedId);
        const operation = contribution?.operations.readAttention;
        if (!operation) continue;
        const id = record.value.configured.instance.sourceInstanceId;
        current.add(id);
        const occurrenceId = contribution.contributor.occurrenceId;
        const existing = feeds.get(id);
        const unchanged = existing?.revision === record.revision && existing.occurrenceId === occurrenceId;
        if (unchanged && existing.running) continue;
        if (existing) { existing.controller.abort(); retiring.push(existing.running); }
        pendingStarts.push({ id, record, operation, occurrenceId, cursor: unchanged ? existing.cursor : undefined });
      }
      const removedIds: string[] = [];
      for (const [id, feed] of feeds) if (!current.has(id)) {
        feed.controller.abort(); retiring.push(feed.running); removedIds.push(id);
      }
      if (retiring.length > 0) await Promise.all(retiring);
      for (const id of removedIds) feeds.delete(id);
      context.signal.throwIfAborted();
      for (const start of pendingStarts) {
        const controller = new AbortController();
        const feed: Feed = { revision: start.record.revision, occurrenceId: start.occurrenceId, controller, cursor: start.cursor };
        feed.running = followFeed(context, start.record.value.configured, start.operation, feed, readQueue).catch(() => {
          if (!controller.signal.aborted) context.services.logger.warn('Triage attention feed stopped', { sourceInstanceId: start.id });
        }).finally(() => { feed.running = undefined; });
        feeds.set(start.id, feed);
      }
    },
  });
  const reviewIds = new Set<string>();
  const reviewChanges = createCoalescedScheduler({
    onError: () => { if (!context.signal.aborted) context.services.logger.warn('Review attention unavailable'); },
    drain: async () => {
      const ids = [...reviewIds]; reviewIds.clear();
      let unresolved: ReturnType<typeof readUnresolvedReviewNoticesV1> | undefined;
      await mapWithConcurrency(ids, TRIAGE_REVIEW_ATTENTION_CONCURRENCY, async reviewId => {
        try {
          await reconcileReviewAttention(context, reviewId,
            async () => (await (unresolved ??= readUnresolvedReviewNoticesV1(context))).get(reviewId),
            async item => {
              context.signal.throwIfAborted();
              const entryRef = { source: REVIEW_TRIAGE_SOURCE_V1, ...item.localRef };
              await publishTriageAttentionV1(context, { entryRef, reason: item.reason,
                notice: { clientRequestId: globalThis.crypto.randomUUID(), categoryId: 'source-attention', title: item.title,
                  type: item.type, resolved: item.resolved,
                  ...(item.reviewAttention ? { reviewAttention: item.reviewAttention } : {}),
                  ...(item.noticeActivity ? { noticeActivity: item.noticeActivity } : {}),
                  page: { pageId: 'triage', subPath: buildTriageEntryRouteSegmentV1(entryRef) } } });
            });
        } catch (error) {
          if (context.signal.aborted) throw error;
          context.services.logger.warn('Review attention unavailable');
        }
      }, { signal: context.signal });
    },
  });
  const changed = context.services.events.host.subscribe({ eventId: '@happier/account/entities-invalidated', scope: { kind: 'account' } }, event => {
    if (!feeds.has(REVIEW_ACCOUNT_DATA_INSTANCE_V1.sourceInstanceId)) return;
    for (const id of event.payload.reviewIds ?? []) reviewIds.add(id);
    if (reviewIds.size > 0) reviewChanges.trigger();
  });
  const reconnected = context.services.events.host.subscribe({ eventId: '@happier/automation/event-sources-invalidated', scope: { kind: 'account' } }, event => {
    if (event.payload.reason === 'reconnect') reconcile.trigger();
  });
  context.signal.addEventListener('abort', stop, { once: true });
  try {
    try {
      rows = requireTriageAccountStorage(context).collection(CORPUS_SOURCE_INSTANCES_COLLECTION);
      configuration = rows.watch({ index: CORPUS_SOURCE_INSTANCES_INDEX_ID.byLifecycle,
        prefix: [CORPUS_SOURCE_INSTANCE_LIFECYCLE.active], order: 'asc' }, () => reconcile.trigger());
    } catch (error) {
      reportStorageRefusal(error);
    }
    await reconcile.flush();
    if (!context.signal.aborted) await new Promise<void>(resolve => context.signal.addEventListener('abort', () => resolve(), { once: true }));
  } finally {
    changed.dispose(); reconnected.dispose();
    const reviewing = reviewChanges.flush({ ifRunning: 'join' }); reviewChanges.dispose();
    stop(); const draining = reconcile.flush({ ifRunning: 'join' }); reconcile.dispose(); observation.dispose(); configuration?.dispose();
    context.signal.removeEventListener('abort', stop);
    await draining.catch(() => {});
    await reviewing.catch(() => {});
    await Promise.all([...feeds.values()].map(feed => feed.running));
  }
}
