/**
 * The four detail reads behind the Sentry detail body.
 *
 * `readSentryIssueProjection` is the only owner of the public issue HTTP request
 * for the detail body (`SENTRY.md` §4.3). It accepts a closed,
 * consumer-qualified projection and selects it **at the response parser**, so an
 * Overview caller can never retain a tag value or an activity record and a Tags
 * caller can never receive a broad issue object. The raw body stays inside this
 * call frame; only a boundary projection leaves it.
 *
 * The two paged reads follow Sentry's own cursor pagination, but only after
 * verifying it. A `Link` header's `rel="next"` is a provider-controlled absolute
 * URL: it can name another issue, another route, or the page just read. These
 * modules therefore never treat it as a position to request. They accept its
 * `cursor` only when the URL still addresses this exact route and the provider
 * itself says the page has results, and the caller then constructs the next
 * request. No provider URL crosses the Action boundary or reaches a panel.
 *
 * An absent `Link` ends the walk WITHOUT claiming the collection was exhausted,
 * and says which of those two happened: a page that ended the walk and a page
 * that stopped short of it are different answers, and a panel that cannot tell
 * them apart renders a truncated list exactly like a complete one.
 *
 * `readSentryEventProjection` is the fourth, and the only one that touches a whole
 * event body. It is the sole HTTP, parser and projection owner for both the
 * representative occurrence and an exact selected one, and what leaves it is only the
 * allow-listed projection (§7.2a, §8.3).
 */

import type {
  SentryApiClientV1,
} from '../api/sentryApiClient.js';
import {
  advanceCursorCycleWalkV1,
  type CursorCycleWalkV1,
} from '@happier-dev/triage-sources/runtime';
import { classifySentryFailure } from '../api/sentryFailure.js';
import { decodeSentryResponse as decodeBody } from '../api/sentryResponse.js';
import { readSentryAssignee, readSentryIssueAssignment, type SentryAssigneeV1, type SentryIssueAssignmentProjectionV1 } from './assignment.js';
import { readSentryNextPageRelation } from '../api/sentryLinkHeader.js';
import {
  buildSentryIssueEventUrl,
  buildSentryIssueEventsUrl,
  buildSentryIssueTagsUrl,
  buildSentryIssueUrl,
  buildSentryTagValuesUrl,
  type SentryEventSelectorV1,
} from '../api/sentryRoutes.js';
import {
  admitSentryIssueResponseIdentity,
  mapSentryIssueState,
} from '../entries/sentryIssueMapping.js';
import {
  isSentryNumericId,
  type SentryInvokedInstanceV1,
} from '../instances/sentryCollisionScope.js';
import {
  projectSentryEventForDisplay,
  type SentryEventProjectionV1,
} from '../privacy/sentryEventProjection.js';
import {
  SENTRY_FAILURE_CODES,
  type SentryFailureV1,
} from '../sentryContracts.js';
import type { SentryDetailIncompleteReasonV1 } from '../ui/detail/panelState.js';

import {
  SENTRY_DETAIL_BOUNDS_V1,
  projectSentryActivity,
  projectSentryEventRows,
  projectSentryEventTrend,
  projectSentryIssueTags,
  projectSentryReleaseAssociation,
  projectSentryTagValueRows,
  type SentryActivityProjectionV1,
  type SentryEventTrendPointV1,
  type SentryProjectedEventRowV1,
  type SentryProjectedReleaseV1,
  type SentryProjectedTagV1,
  type SentryProjectedTagValueV1,
} from './detailProjection.js';

export type { SentryEventTrendPointV1 } from './detailProjection.js';

export type SentryDetailReadResultV1<T> =
  | Readonly<{ ok: true; value: T }>
  | Readonly<{ ok: false; failure: SentryFailureV1 }>;

function failed<T>(failure: SentryFailureV1, requestId?: string): SentryDetailReadResultV1<T> {
  return Object.freeze({
    ok: false as const,
    failure: failure.requestId || !requestId ? failure : Object.freeze({ ...failure, requestId }),
  });
}

function requestInvalid<T>(): SentryDetailReadResultV1<T> {
  return failed(Object.freeze({
    class: 'unsupportedContract' as const,
    code: SENTRY_FAILURE_CODES.responseUnparseable,
  }));
}


/**
 * Where a detail walk stands after one page: continuing, genuinely finished, or
 * stopped short of the collection with the reason it stopped.
 *
 * The three outcomes were one `string | null` until it was measured: five
 * distinct situations — including an absent `Link` header, which is NOT a
 * finished walk — all collapsed into "no next cursor", and the panel then
 * rendered a truncated list exactly like a complete one. The reason names are
 * the SCAN plane's own (`scan/scanIssuesPage.ts`), because the same cursor means
 * the same thing on both planes.
 */
export type SentryNextPageV1 =
  | Readonly<{ kind: 'next'; walk: CursorCycleWalkV1 }>
  | Readonly<{ kind: 'end' }>
  | Readonly<{ kind: 'stoppedShort'; reason: SentryDetailIncompleteReasonV1 }>;

const WALK_END: SentryNextPageV1 = Object.freeze({ kind: 'end' as const });

function stoppedShort(reason: SentryDetailIncompleteReasonV1): SentryNextPageV1 {
  return Object.freeze({ kind: 'stoppedShort' as const, reason });
}

/**
 * Reads the provider's advertised next cursor, or states why this source will
 * not follow it.
 */
function verifyNextCursor(
  headers: Readonly<Record<string, string>>,
  expectedPath: string,
  position: CursorCycleWalkV1 | null,
): SentryNextPageV1 {
  const relation = readSentryNextPageRelation(headers);
  // An absent header is not a finished walk, and it is also not a reason to
  // discard the rows already read. The walk stops and the panel says so.
  if (relation.kind === 'headerAbsent') return stoppedShort('paginationHeaderAbsent');
  // Neither is pagination metadata this source cannot read: only `results="false"`
  // is Sentry stating the collection ended.
  if (relation.kind === 'unusable') return stoppedShort('paginationCursorMalformed');
  if (relation.kind === 'exhausted') return WALK_END;
  // Non-progress is "this walk has been here already", not merely "this page
  // pointed at itself". The shared cycle owner watches the position that
  // produced this response AND one earlier saved position, so the one-step
  // repeat stays caught and an `A → B → A` alternation — invisible to a
  // comparison that can only see the current request — is caught with it,
  // without evidence whose width grows with every "Load more".
  const advanced = advanceCursorCycleWalkV1(position, relation.cursor);
  if (advanced.kind === 'revisited') {
    return stoppedShort('paginationCursorNotAdvancing');
  }
  let url: URL;
  try {
    url = new URL(relation.url);
  } catch {
    return stoppedShort('paginationCursorMalformed');
  }
  return url.pathname === expectedPath
    ? Object.freeze({ kind: 'next' as const, walk: advanced.walk })
    : stoppedShort('paginationCursorMalformed');
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readCountText(value: unknown): string | null {
  if (typeof value === 'string' && /^\d+$/u.test(value.trim())) return value.trim();
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  return null;
}

function readUserCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function readTimestampMs(value: unknown): number | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/* ------------------------------------------------------------ issue read */

/** The Tier-A live summary the detail root holds for every panel that needs it. */
export type SentryIssueOverviewProjectionV1 = Readonly<{
  kind: 'overview';
  assignee?: SentryAssigneeV1 | null;
  nativeStateLabel?: string;
  statePresentation: 'active' | 'resolved' | 'suppressed' | 'closed' | 'unknown';
  eventCount?: string;
  userCount?: number;
  firstSeenAtMs?: number;
  lastSeenAtMs?: number;
  firstRelease?: SentryProjectedReleaseV1;
  lastRelease?: SentryProjectedReleaseV1;
  /** The last 24 hours of events, hourly, as the issue read states them. */
  eventTrend?: readonly SentryEventTrendPointV1[];
  /** The last 14 days of events, daily, as the issue read states them. */
  eventTrend14d?: readonly SentryEventTrendPointV1[];
}>;

export type SentryIssueTagsProjectionResultV1 = Readonly<{
  kind: 'tags';
  tags: readonly SentryProjectedTagV1[];
  omittedTagCount: number;
  projectionTruncated: boolean;
}>;

export type SentryIssueActivityProjectionResultV1 = Readonly<{
  kind: 'activity';
  activity: SentryActivityProjectionV1;
}>;

export type SentryIssueProjectionV1 =
  | SentryIssueOverviewProjectionV1
  | SentryIssueTagsProjectionResultV1
  | SentryIssueAssignmentProjectionV1
  | SentryIssueActivityProjectionResultV1;

export type SentryIssueProjectionKindV1 = SentryIssueProjectionV1['kind'];

export type SentryIssueReadInputV1 = Readonly<{
  instance: SentryInvokedInstanceV1;
  entryId: string;
  projection: SentryIssueProjectionKindV1;
  nowMs: number;
}>;

export function projectIssueOverview(body: Readonly<Record<string, unknown>>, nowMs: number): SentryIssueOverviewProjectionV1 {
  const assignee = readSentryAssignee(body['assignedTo']);
  const state = mapSentryIssueState(body['status'], body['substatus']);
  const eventCount = readCountText(body['count']);
  const userCount = readUserCount(body['userCount']);
  const firstSeenAtMs = readTimestampMs(body['firstSeen']);
  const lastSeenAtMs = readTimestampMs(body['lastSeen']);
  const firstRelease = projectSentryReleaseAssociation(
    body['firstRelease'],
    SENTRY_DETAIL_BOUNDS_V1,
  );
  const lastRelease = projectSentryReleaseAssociation(
    body['lastRelease'],
    SENTRY_DETAIL_BOUNDS_V1,
  );
  const eventTrend = projectSentryEventTrend(body['stats'], '24h');
  const fortnightStartMs = nowMs - 14 * 24 * 60 * 60 * 1000;
  const eventTrend14d = projectSentryEventTrend(body['stats'], '14d')
    ?? projectSentryEventTrend(body['stats'], '30d')?.filter(({ atMs }) => atMs >= fortnightStartMs && atMs <= nowMs);
  return Object.freeze({
    kind: 'overview' as const,
    ...(assignee === undefined ? {} : { assignee }),
    ...(state.nativeLabel === '' ? {} : { nativeStateLabel: state.nativeLabel }),
    statePresentation: state.presentation,
    ...(eventCount === null ? {} : { eventCount }),
    ...(userCount === null ? {} : { userCount }),
    ...(firstSeenAtMs === null ? {} : { firstSeenAtMs }),
    ...(lastSeenAtMs === null ? {} : { lastSeenAtMs }),
    ...(firstRelease === null ? {} : { firstRelease }),
    ...(lastRelease === null ? {} : { lastRelease }),
    ...(eventTrend === null ? {} : { eventTrend }),
    ...(eventTrend14d?.length ? { eventTrend14d } : {}),
  });
}

export async function readSentryIssueProjection(
  client: SentryApiClientV1,
  input: SentryIssueReadInputV1,
): Promise<SentryDetailReadResultV1<SentryIssueProjectionV1>> {
  let url: string;
  try {
    url = buildSentryIssueUrl({ instance: input.instance, entryId: input.entryId });
  } catch {
    return requestInvalid();
  }

  const outcome = await client.request({ url, operation: 'issue' });
  if (outcome.kind === 'failed') return failed(outcome.failure);
  const decoded = decodeBody(outcome.response, 'issue', input.nowMs);
  if (!decoded.ok) return failed(decoded.failure);
  if (!isRecord(decoded.body)) {
    return failed(classifySentryFailure({ kind: 'unparseable', operation: 'issue' }), outcome.response.requestId);
  }
  const body = decoded.body;

  // The same comparison the canonical `get` makes, through the same owner
  // (`SENTRY.md` §4.1). A detail read has no `merged` arm to report a successor
  // with, so the honest answer is a stated refusal rather than another issue's
  // state rendered beneath this entry's identity.
  const identity = admitSentryIssueResponseIdentity(body, input.entryId);
  if (identity.kind === 'unreadable') {
    return failed(classifySentryFailure({ kind: 'unparseable', operation: 'issue' }), outcome.response.requestId);
  }
  if (identity.kind === 'superseded') {
    return failed(Object.freeze({
      class: 'unknown' as const,
      code: SENTRY_FAILURE_CODES.issueIdentityMismatch,
    }), outcome.response.requestId);
  }

  switch (input.projection) {
    case 'assignment':
      return { ok: true, value: await readSentryIssueAssignment(client, { instance: input.instance, body, nowMs: input.nowMs }) };
    case 'overview':
      return Object.freeze({ ok: true as const, value: projectIssueOverview(body, input.nowMs) });
    case 'tags': {
      let tags = projectSentryIssueTags(body['tags'], SENTRY_DETAIL_BOUNDS_V1);
      // Real Sentry Cloud omits `topValues` on GET /issues/{id}/; enrich once from /issues/{id}/tags/ (fail-soft).
      if (tags.tags.length > 0 && tags.tags.every((tag) => tag.topValues.length === 0)) {
        try {
          const tagsUrl = buildSentryIssueTagsUrl({ instance: input.instance, entryId: input.entryId });
          const tagsOutcome = await client.request({ url: tagsUrl, operation: 'tagValues' });
          if (tagsOutcome.kind === 'response') {
            const decodedTags = decodeBody(tagsOutcome.response, 'tagValues', input.nowMs);
            if (decodedTags.ok && Array.isArray(decodedTags.body)) {
              const enriched = projectSentryIssueTags(decodedTags.body, SENTRY_DETAIL_BOUNDS_V1);
              if (enriched.tags.some((tag) => tag.topValues.length > 0)) tags = enriched;
            }
          }
        } catch {
          // Fail soft: retain the base issue.tags projection.
        }
      }
      return Object.freeze({
        ok: true as const,
        value: Object.freeze({
          kind: 'tags' as const,
          tags: tags.tags,
          omittedTagCount: tags.omittedTagCount,
          projectionTruncated: tags.projectionTruncated,
        }),
      });
    }
    case 'activity':
      return Object.freeze({
        ok: true as const,
        value: Object.freeze({
          kind: 'activity' as const,
          activity: projectSentryActivity(body['activity'], SENTRY_DETAIL_BOUNDS_V1),
        }),
      });
  }
}

/* --------------------------------------------------------------- event page */

export type SentryEventsPageV1 = Readonly<{
  rows: readonly SentryProjectedEventRowV1[];
  omittedRowCount: number;
  projectionTruncated: boolean;
  /** Where the walk stands: continuing, ended, or stopped short with its reason. */
  nextPage: SentryNextPageV1;
}>;

export type SentryEventsPageInputV1 = Readonly<{
  instance: SentryInvokedInstanceV1;
  entryId: string;
  limit: number;
  /** The reader's explicit spread choice, frozen for this whole walk (§7.4). */
  sample: boolean;
  /**
   * Where this walk stands: the position to request and the earlier one its
   * cycle probe is watching. `null` on the first page, which has requested none.
   */
  position: CursorCycleWalkV1 | null;
  nowMs: number;
}>;

export async function readSentryIssueEventsPage(
  client: SentryApiClientV1,
  input: SentryEventsPageInputV1,
): Promise<SentryDetailReadResultV1<SentryEventsPageV1>> {
  let url: string;
  try {
    url = buildSentryIssueEventsUrl({
      instance: input.instance,
      entryId: input.entryId,
      perPage: input.limit,
      sample: input.sample,
      ...(input.position === null ? {} : { cursor: input.position.cursor }),
    });
  } catch {
    return requestInvalid();
  }

  const outcome = await client.request({ url, operation: 'issueEvents' });
  if (outcome.kind === 'failed') return failed(outcome.failure);
  const decoded = decodeBody(outcome.response, 'issueEvents', input.nowMs);
  if (!decoded.ok) return failed(decoded.failure);
  if (!Array.isArray(decoded.body)) {
    return failed(classifySentryFailure({ kind: 'unparseable', operation: 'issueEvents' }), outcome.response.requestId);
  }

  const projected = projectSentryEventRows(decoded.body, SENTRY_DETAIL_BOUNDS_V1);
  return Object.freeze({
    ok: true as const,
    value: Object.freeze({
      rows: projected.rows,
      omittedRowCount: projected.omittedRowCount,
      projectionTruncated: projected.projectionTruncated,
      nextPage: verifyNextCursor(
        outcome.response.headers,
        new URL(url).pathname,
        input.position,
      ),
    }),
  });
}

/* ----------------------------------------------------------- tag value page */

export type SentryTagValuesPageV1 = Readonly<{
  rows: readonly SentryProjectedTagValueV1[];
  omittedRowCount: number;
  projectionTruncated: boolean;
  /** Where the walk stands: continuing, ended, or stopped short with its reason. */
  nextPage: SentryNextPageV1;
}>;

export type SentryTagValuesPageInputV1 = Readonly<{
  instance: SentryInvokedInstanceV1;
  entryId: string;
  tagKey: string;
  limit: number;
  /**
   * Where this walk stands: the position to request and the earlier one its
   * cycle probe is watching. `null` on the first page, which has requested none.
   */
  position: CursorCycleWalkV1 | null;
  nowMs: number;
}>;

export async function readSentryTagValuesPage(
  client: SentryApiClientV1,
  input: SentryTagValuesPageInputV1,
): Promise<SentryDetailReadResultV1<SentryTagValuesPageV1>> {
  let url: string;
  try {
    url = buildSentryTagValuesUrl({
      instance: input.instance,
      entryId: input.entryId,
      tagKey: input.tagKey,
      perPage: input.limit,
      ...(input.position === null ? {} : { cursor: input.position.cursor }),
    });
  } catch {
    return requestInvalid();
  }

  const outcome = await client.request({ url, operation: 'tagValues' });
  if (outcome.kind === 'failed') return failed(outcome.failure);
  const decoded = decodeBody(outcome.response, 'tagValues', input.nowMs);
  if (!decoded.ok) return failed(decoded.failure);
  if (!Array.isArray(decoded.body)) {
    return failed(classifySentryFailure({ kind: 'unparseable', operation: 'tagValues' }), outcome.response.requestId);
  }

  const projected = projectSentryTagValueRows(decoded.body, SENTRY_DETAIL_BOUNDS_V1);
  return Object.freeze({
    ok: true as const,
    value: Object.freeze({
      rows: projected.rows,
      omittedRowCount: projected.omittedRowCount,
      projectionTruncated: projected.projectionTruncated,
      nextPage: verifyNextCursor(
        outcome.response.headers,
        new URL(url).pathname,
        input.position,
      ),
    }),
  });
}

/* ------------------------------------------------------------ selected event */

export type SentryEventReadInputV1 = Readonly<{
  instance: SentryInvokedInstanceV1;
  entryId: string;
  selector: SentryEventSelectorV1;
  nowMs: number;
}>;

/**
 * The sole owner of the selected-event request, parse and projection.
 *
 * The raw body never leaves this call frame. It is decoded here, handed straight to
 * `projectSentryEventForDisplay`, and only the allow-listed projection is returned — so
 * a controller, a panel, a log line and an Action result all see the same bounded value
 * and none of them can reach past it (`SENTRY.md` §7.2a, §8.3).
 *
 * `llmFormat` is unrepresentable on this path: the route builds no query string at all,
 * so the additive prose rendering §8.5 refuses cannot be requested even by mistake.
 */
export async function readSentryEventProjection(
  client: SentryApiClientV1,
  input: SentryEventReadInputV1,
): Promise<SentryDetailReadResultV1<SentryEventProjectionV1>> {
  let url: string;
  try {
    url = buildSentryIssueEventUrl({
      instance: input.instance,
      entryId: input.entryId,
      selector: input.selector,
    });
  } catch {
    return requestInvalid();
  }

  const outcome = await client.request({ url, operation: 'event' });
  if (outcome.kind === 'failed') return failed(outcome.failure);
  const decoded = decodeBody(outcome.response, 'event', input.nowMs);
  if (!decoded.ok) return failed(decoded.failure);

  // The issue-scoped route alone cannot establish response membership after a
  // merge. Admit the public event's groupID before either selected or
  // representative evidence can reach detail or Composer consumers.
  if (!isRecord(decoded.body) || typeof decoded.body.groupID !== 'string'
    || !isSentryNumericId(decoded.body.groupID)) {
    return failed(classifySentryFailure({ kind: 'unparseable', operation: 'event' }), outcome.response.requestId);
  }
  if (decoded.body.groupID !== input.entryId) {
    return failed(Object.freeze({
      class: 'unknown' as const,
      code: SENTRY_FAILURE_CODES.issueIdentityMismatch,
    }), outcome.response.requestId);
  }

  // The projector validates the evidence shape: an invalid body is a refused
  // read, never a successful occurrence with nothing in it.
  const projection = projectSentryEventForDisplay(decoded.body);
  if (projection === null) {
    return failed(classifySentryFailure({ kind: 'unparseable', operation: 'event' }), outcome.response.requestId);
  }
  // The exact event selector is an identity claim, not only a route hint. A
  // provider/proxy body for another valid event must never publish beneath the
  // selected occurrence's heading. `representative` deliberately remains
  // provider-chosen and therefore has no caller-authored id to compare.
  if (input.selector.kind === 'event' && projection.eventId !== input.selector.eventId) {
    return failed(classifySentryFailure({ kind: 'unparseable', operation: 'event' }), outcome.response.requestId);
  }

  return Object.freeze({ ok: true as const, value: projection });
}
