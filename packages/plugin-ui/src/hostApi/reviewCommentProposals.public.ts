import * as React from 'react';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type {
  ReviewCommentSnapshotV1,
  ReviewCommentV1,
} from '@happier-dev/plugin-sdk/reviews';

import { usePluginHostApi } from './context.js';
import { useLivePluginResourceProjection } from './index.public.js';
import type { HappierReviewFindingWindow } from '../components/ReviewSummaryHost.js';
import type { PluginUiResourceProjection } from './resourceStore.js';

const utf8Decoder = new TextDecoder();
const proposalWindowProjection: PluginUiResourceProjection<HappierReviewFindingWindow & Readonly<{ loadingMore?: boolean; loadMoreFailed?: boolean }>> = {
  decode: content => JSON.parse(utf8Decoder.decode(content.bytes)),
};
const selectSnapshot = <T,>(snapshot: T): T => snapshot;
const EMPTY_PROPOSALS: readonly ReviewCommentProposalWithBodyV1[] = Object.freeze([]);
const EMPTY_LINKED_SESSION_IDS: readonly string[] = Object.freeze([]);
const EMPTY_READY_READ: ReviewCommentProposalReadV1 = Object.freeze({ status: 'ready', proposals: EMPTY_PROPOSALS });

export type ReviewCommentProposalWithBodyV1 = Omit<ReviewCommentV1, 'body' | 'snapshot'> & Readonly<{
  body: string;
  snapshot: ReviewCommentSnapshotV1;
}>;

export type ReviewCommentProposalReadV1 = Readonly<{
  status: 'loading' | 'ready' | 'failed';
  proposals: readonly ReviewCommentProposalWithBodyV1[];
  /** Requests the next candidate page from the selected Review or linked Sessions. */
  loadMore?: () => void;
}>;

export type ReviewCommentProposalQueryV1 = Readonly<{
  /** The admitted Review is the exact publication scope when present. */
  reviewId?: string;
  linkedSessionIds: readonly string[];
  entry:
    | Readonly<{ kind: 'pullRequest'; url?: string }>
    | Readonly<{ kind: 'issue'; id: string }>;
}>;

function hasPublishableContent(
  proposal: ReviewCommentV1,
): proposal is ReviewCommentProposalWithBodyV1 {
  return typeof proposal.body === 'string'
    && proposal.body.trim().length > 0
    && typeof proposal.snapshot === 'object'
    && proposal.snapshot !== null
    && 'kind' in proposal.snapshot;
}

/**
 * Reads proposed canonical Review comments linked to one exact provider entry.
 *
 * Review-scoped reads observe the canonical host Resource, sharing its window and continuation.
 * Legacy Session reads use the Reviews Action: this hook requests
 * one candidate page per linked Session,
 * deduplicates the same comment linked through several Sessions,
 * aborts on unmount/query replacement, and persists nothing. Provider surfaces then build only their
 * provider-specific frozen publication plans from the returned canonical comments. Continuation is
 * explicit even when a page has no matching comments for this entry.
 */
export function useReviewCommentProposalsForEntry(
  query: ReviewCommentProposalQueryV1,
): ReviewCommentProposalReadV1 {
  const host = usePluginHostApi();
  const exactEntry = query.entry.kind !== 'pullRequest' || query.entry.url !== undefined;
  const resource = useLivePluginResourceProjection(
    { hostRead: 'reviews.comments.list', input: { reviewId: query.reviewId ?? '' } },
    proposalWindowProjection, selectSnapshot,
    { enabled: query.reviewId !== undefined && exactEntry },
  );
  const [state, setState] = React.useState<ReviewCommentProposalReadV1>({
    status: 'loading',
    proposals: [],
  });
  const reviewId = query.reviewId;
  const rawLinkedSessionIds = reviewId === undefined ? query.linkedSessionIds : EMPTY_LINKED_SESSION_IDS;
  const linkedSessionIdsRef = React.useRef<readonly string[]>(EMPTY_LINKED_SESSION_IDS);
  if (
    linkedSessionIdsRef.current !== rawLinkedSessionIds
    && (linkedSessionIdsRef.current.length !== rawLinkedSessionIds.length
      || linkedSessionIdsRef.current.some((id, index) => id !== rawLinkedSessionIds[index]))
  ) {
    linkedSessionIdsRef.current = rawLinkedSessionIds.length === 0 ? EMPTY_LINKED_SESSION_IDS : [...rawLinkedSessionIds];
  }
  const stableLinkedSessionIds = linkedSessionIdsRef.current;

  const entryRef = React.useRef<ReviewCommentProposalQueryV1['entry']>(query.entry);
  if (entryRef.current !== query.entry && !sameStrictJsonValue(entryRef.current, query.entry, { omitUndefinedObjectMembers: true })) {
    entryRef.current = query.entry;
  }
  const stableEntry = entryRef.current;

  React.useEffect(() => {
    if (reviewId !== undefined) return;
    let current = true;
    const cancellation = new AbortController();
    const linkedSessionIds = stableLinkedSessionIds;
    const entry = stableEntry;

    const byId = new Map<string, ReviewCommentProposalWithBodyV1>();
    const cursors = new Map(linkedSessionIds.map(scopeId => [scopeId, undefined as string | undefined]));
    let pending = false;
    const readNext = async () => {
      if (!current || pending || cursors.size === 0) return;
      pending = true;
      setState(previous => ({ ...previous, status: 'loading' }));
      try {
        // Pull-request links are canonically matched by their provider URL. If this projection has
        // no URL, there is no exact identity to query against; returning an honest empty read avoids
        // both a fuzzy provider match and needless Session scans.
        if (entry.kind === 'pullRequest' && entry.url === undefined) {
          if (current) setState({ status: 'ready', proposals: [] });
          return;
        }
        const batch = [...cursors.entries()];
        const outcomes = await Promise.allSettled(
          batch.map(async ([scopeId, cursor]) => {
            const page = await host.executeAction('reviews.comments.list', {
              sessionId: scopeId,
              states: ['proposed'],
              taxonomyIds: [],
              includeHistory: false,
              // The canonical Reviews request schema admits at most 200 rows per page.
              limit: 200,
              ...(cursor === undefined ? {} : { cursor }),
            }, { signal: cancellation.signal });
            return { scopeId, cursor, page };
          }),
        );
        if (!current) return;
        let hasError = false;
        let firstError: unknown;
        for (const outcome of outcomes) {
          if (outcome.status === 'rejected') {
            if (!hasError) {
              hasError = true;
              firstError = outcome.reason;
            }
            continue;
          }
          const { scopeId, cursor, page } = outcome.value;
          for (const proposal of page.items) {
            if (hasPublishableContent(proposal) && proposal.linkedRefs?.some((ref) => (
              entry.kind === 'pullRequest'
                ? ref.kind === 'pullRequest' && ref.url === entry.url
                : ref.kind === 'issue' && ref.id === entry.id
            ))) {
              byId.set(proposal.id, proposal);
            }
          }
          const next = page.cursor ?? undefined;
          if (next === undefined || next === cursor) cursors.delete(scopeId);
          else cursors.set(scopeId, next);
        }
        if (hasError) throw firstError;
        if (current) {
          setState({ status: 'ready', proposals: Object.freeze([...byId.values()]),
            ...(cursors.size === 0 ? {} : { loadMore }) });
        }
      } catch {
        if (current) setState({ status: 'failed', proposals: Object.freeze([...byId.values()]), loadMore });
      } finally {
        pending = false;
      }
    };
    const loadMore = () => { void readNext(); };
    // A retained proposal belongs to the prior exact query. Never attach it to a new entry.
    setState({ status: 'loading', proposals: [] });
    if (cursors.size === 0) setState({ status: 'ready', proposals: [] });
    else loadMore();

    return () => {
      current = false;
      cancellation.abort();
    };
  }, [host, reviewId, stableEntry, stableLinkedSessionIds]);

  const window = resource.value.value;
  const resourceError = resource.value.error;
  const resourceRefresh = resource.refresh;
  const hasCursor = Boolean(window?.cursor);
  const windowComments = window?.comments;
  const resourceProposals = React.useMemo<readonly ReviewCommentProposalWithBodyV1[]>(() => {
    if (reviewId === undefined || !exactEntry || !windowComments || windowComments.length === 0) {
      return EMPTY_PROPOSALS;
    }
    const entry = stableEntry;
    const filtered = windowComments.filter((proposal): proposal is ReviewCommentProposalWithBodyV1 =>
      proposal.state === 'proposed' && hasPublishableContent(proposal) && Boolean(proposal.linkedRefs?.some(ref =>
        entry.kind === 'pullRequest' ? ref.kind === 'pullRequest' && ref.url === entry.url
          : ref.kind === 'issue' && ref.id === entry.id)));
    return filtered.length === 0 ? EMPTY_PROPOSALS : Object.freeze(filtered);
  }, [exactEntry, reviewId, stableEntry, windowComments]);
  const resourceLoadMore = React.useCallback(() => {
    void resourceRefresh({ continuation: hasCursor }).catch(() => {});
  }, [hasCursor, resourceRefresh]);
  const resourceRead = React.useMemo<ReviewCommentProposalReadV1>(() => {
    const failed = Boolean(resourceError) || window?.status === 'failed' || window?.loadMoreFailed;
    const status: ReviewCommentProposalReadV1['status'] = failed ? 'failed'
      : !window || window.status === 'idle' || window.status === 'loading' || window.loadingMore
        ? 'loading' : 'ready';
    return Object.freeze({
      status,
      proposals: resourceProposals,
      ...(failed || hasCursor ? { loadMore: resourceLoadMore } : {}),
    });
  }, [hasCursor, resourceError, resourceLoadMore, resourceProposals, window]);

  if (reviewId === undefined) return state;
  if (!exactEntry) return EMPTY_READY_READ;
  return resourceRead;
}
