import type { TriageListSortV1 } from '@happier-dev/triage-protocol/v1';
import {
  decodeTriagePagingTokenV1,
  encodeTriagePagingTokenV1,
} from '@happier-dev/triage-protocol/v1';

import {
  readGithubScanStickyReason,
  GITHUB_SEARCH_RESULT_CEILING_V1,
  type GithubScanStickyReasonV1,
} from '../types.js';

import { projectGithubSearchContinuationItem } from '../mapping/entry.js';
import { validateGithubSearchNextUrl } from './link.js';
import {
  githubScanLaneScopes,
  githubScanMaxPagesPerLane,
  githubScanNativePageSize,
  githubScanSortedStreamCount,
  readGithubScanWalkHealth,
  type GithubScanInvocationFrontierV1,
  type GithubScanLaneFrontierV1,
} from './frontier.js';
import { GITHUB_SCAN_LANE_ORDER_V1, type GithubScanLaneIdV1 } from './query.js';

/**
 * The strict versioned codec for this source's OWN scan continuation bytes.
 *
 * `CONTRACT.md` §5.1: the token is source-private, lives only inside one in-memory scan
 * invocation, and is copied back by the target without being parsed or granted authority.
 * It therefore carries exactly the invocation-local lane frontier — the page geometry, the
 * next round-robin lane, the walk's sticky health reason names, and each lane's validated
 * provider next URL — and no credential,
 * authorization header, account ref, viewer identity, delivered-id history, or target timestamp. Ordered walks also retain
 * at most one native page of unshown rows per query in this existing token.
 *
 * It is emphatically not a durable checkpoint. Nothing reads it but this module, nothing
 * writes it but this module, and the walk it resumes claims no window, epoch, or
 * currentness: GitHub search sorts on a mutating `updated` field, so a resumed page is the
 * next page of a moving set, never a proof about what changed.
 *
 * The bounded JSON envelope is the protocol's (`encodeTriagePagingTokenV1` /
 * `decodeTriagePagingTokenV1`); what stays here is the frontier record inside it and
 * every field check that decides what this walk may resume from.
 *
 * The lane QUERY is deliberately absent from the token. It is rebuilt at decode from the
 * exact configured instance, and each stored next URL must revalidate against that rebuilt
 * query — so a token minted for one configured instance can never redirect a walk running
 * against another.
 */

const CONTINUATION_VERSION = 2;

type LaneRecord = Readonly<{
  laneId: GithubScanLaneIdV1;
  nextUrl: string | null;
  pagesConsumed: number;
  ended: boolean;
  repositoryIndex: number | null;
  pending?: readonly unknown[];
  scopeIndex?: number;
}>;

export type GithubScanResumeV1 = Readonly<{
  scanLimit: number;
  groupIndex: number;
  nextLaneIndex: number;
  walkHealth: readonly GithubScanStickyReasonV1[];
  lanes: readonly Readonly<{
    frontier: GithubScanLaneFrontierV1;
    pagesConsumed: number;
    ended: boolean;
    repositoryIndex: number | null;
    pending?: readonly unknown[];
    scopeIndex?: number;
    laneId?: GithubScanLaneIdV1;
  }>[];
}>;

/**
 * Projects the live frontier into its token. `null` means the walk cannot be resumed —
 * the caller then settles `complete` with `partial { continuation-unavailable }` rather
 * than presenting a truncated walk as a finished one.
 */
export function encodeGithubScanContinuation(
  frontier: GithubScanInvocationFrontierV1,
  completedSinceMs?: number,
): string | null {
  const lanes: LaneRecord[] = frontier.lanes.map((lane) => ({
    laneId: lane.laneId,
    nextUrl: lane.frontier.kind === 'next' ? lane.frontier.nextUrl : null,
    pagesConsumed: lane.pagesConsumed,
    ended: lane.ended,
    repositoryIndex: lane.repositoryIndex,
    ...(frontier.sort === undefined ? {} : { pending: lane.pending.map(projectGithubSearchContinuationItem), scopeIndex: lane.scopeIndex }),
  }));
  return encodeTriagePagingTokenV1({
    v: CONTINUATION_VERSION,
    scopeKey: frontier.scopeKey,
    groupIndex: frontier.groupIndex,
    ...(completedSinceMs === undefined ? {} : { completedSinceMs }),
    scanLimit: frontier.scanLimit,
    nativePageSize: frontier.nativePageSize,
    nextLaneIndex: frontier.nextLaneIndex,
    // Names only, in the one declared order, and never a count: a walk-level omission
    // total would double-count against the per-call `omittedItemCount` the target
    // checks against this page's own limit.
    walkHealth: readGithubScanWalkHealth(frontier),
    lanes,
  });
}

/**
 * Decodes a continuation this same source produced, against the exact configured
 * instance the resumed call names. Anything else — another version, an unknown field
 * shape, a geometry that does not derive from the bound limit, a reordered lane set, a
 * next URL that does not revalidate against the rebuilt lane query — is rejected, and the
 * caller reports `unsupportedContract` so the next attempt starts again at `initial`.
 */
export function decodeGithubScanContinuation(
  token: string,
  expected: Readonly<{
    buildLaneQuery: (laneId: GithubScanLaneIdV1, repositoryKeys: readonly string[] | null) => string;
    repositoryGroups?: readonly (readonly string[] | null)[];
    scopeKey?: string;
    sort?: TriageListSortV1;
    completedSinceMs?: number;
  }>,
): GithubScanResumeV1 | null {
  const record = decodeTriagePagingTokenV1(token);
  if (record === null || record.v !== CONTINUATION_VERSION) return null;
  if (record.scopeKey !== (expected.scopeKey ?? '')) return null;
  if (record.completedSinceMs !== expected.completedSinceMs) return null;

  const scanLimit = readCount(record.scanLimit, 1);
  if (scanLimit === null) return null;
  // The geometry is DERIVED, never trusted: a token claiming a wider native page than the
  // bound limit allows would raise this walk's ceiling above the admitted page size.
  const nativePageSize = githubScanNativePageSize(scanLimit, expected.sort === undefined ? 1
    : githubScanSortedStreamCount(expected.repositoryGroups));
  if (record.nativePageSize !== nativePageSize) return null;

  const groups = expected.repositoryGroups ?? [null];
  const groupIndex = readCount(record.groupIndex, 0);
  if (groupIndex === null || groupIndex >= groups.length) return null;
  const scopes = githubScanLaneScopes(groups, groupIndex, expected.sort);
  const laneCount = GITHUB_SCAN_LANE_ORDER_V1.length * scopes.length;
  const nextLaneIndex = readCount(record.nextLaneIndex, 0);
  if (nextLaneIndex === null || nextLaneIndex >= laneCount) return null;

  const walkHealth = readWalkHealth(record.walkHealth);
  if (walkHealth === null) return null;

  const raw = record.lanes;
  if (!Array.isArray(raw) || (expected.sort === undefined && raw.length !== laneCount)) return null;

  const lanes: GithubScanResumeV1['lanes'][number][] = [];
  for (const [index, entry] of raw.entries()) {
    const lane = readRecord(entry);
    const scopeIndex = expected.sort === undefined ? groupIndex : readCount(lane?.scopeIndex, 0);
    if (scopeIndex === null || scopeIndex >= groups.length) return null;
    const laneId = expected.sort === undefined ? GITHUB_SCAN_LANE_ORDER_V1[index]
      : GITHUB_SCAN_LANE_ORDER_V1.find(id => id === lane?.laneId);
    const repositoryKeys = groups[scopeIndex] ?? null;
    if (laneId === undefined || lane === null || lane.laneId !== laneId) return null;
    if (typeof lane.ended !== 'boolean') return null;
    if (expected.sort !== undefined && (!Array.isArray(lane.pending) || lane.pending.length > nativePageSize)) return null;
    const pending = expected.sort === undefined ? [] : lane.pending as unknown[];
    const repositoryIndex = lane.repositoryIndex === null ? null : readCount(lane.repositoryIndex, 0);
    if (lane.repositoryIndex !== null && (repositoryIndex === null || repositoryKeys === null || repositoryIndex >= repositoryKeys.length)) return null;
    const pagesConsumed = readCount(lane.pagesConsumed, 0);
    if (pagesConsumed === null || pagesConsumed > GITHUB_SEARCH_RESULT_CEILING_V1) return null;

    if (lane.nextUrl === null) {
      // No next URL and not ended means the lane never started. A lane that consumed
      // pages and has no next URL is a finished lane, and must say so.
      if (!lane.ended && pagesConsumed !== 0) return null;
      lanes.push({ frontier: { kind: 'initial' }, pagesConsumed, ended: lane.ended, repositoryIndex, pending, laneId, ...(expected.sort === undefined ? {} : { scopeIndex }) });
      continue;
    }
    if (typeof lane.nextUrl !== 'string') return null;
    let perPage: number;
    try { perPage = Number(new URL(lane.nextUrl).searchParams.get('per_page')); }
    catch { return null; }
    if (perPage > nativePageSize) return null;
    const validated = validateGithubSearchNextUrl(lane.nextUrl, {
      laneQuery: expected.buildLaneQuery(laneId, repositoryIndex === null ? repositoryKeys : [repositoryKeys![repositoryIndex]!]),
      perPage,
      ...(expected.sort === undefined ? {} : { sort: expected.sort }),
    });
    // One consumed page advances the frontier past page 1. A token that points
    // at that page again (or any earlier page) cannot make progress and would
    // otherwise replay rows until the provider ceiling fired.
    if (validated === null || validated.page <= pagesConsumed
      || (!lane.ended && pagesConsumed >= githubScanMaxPagesPerLane(perPage))) return null;
    lanes.push({
      frontier: { kind: 'next', nextUrl: validated.url },
      pagesConsumed,
      ended: lane.ended,
      repositoryIndex,
      pending,
      laneId,
      ...(expected.sort === undefined ? {} : { scopeIndex }),
    });
  }

  if (expected.sort !== undefined) {
    // Every configured native lane is either its original grouped query or all of
    // that group's repository members after the existing 422/ceiling decomposition.
    const membersByScopeAndLane = new Map<string, GithubScanResumeV1['lanes'][number][]>();
    for (const lane of lanes) {
      const bucketKey = `${lane.scopeIndex}\0${lane.laneId}`;
      let bucket = membersByScopeAndLane.get(bucketKey);
      if (bucket === undefined) {
        bucket = [];
        membersByScopeAndLane.set(bucketKey, bucket);
      }
      bucket.push(lane);
    }
    for (const [scopeIndex, scope] of groups.entries()) for (const laneId of GITHUB_SCAN_LANE_ORDER_V1) {
      const members = membersByScopeAndLane.get(`${scopeIndex}\0${laneId}`) ?? [];
      if (members.length === 1 && members[0]?.repositoryIndex === null) continue;
      if (scope === null || members.length !== scope.length) return null;
      const seen = new Uint8Array(scope.length);
      for (const lane of members) {
        const repoIndex = lane.repositoryIndex;
        if (repoIndex === null || repoIndex < 0 || repoIndex >= scope.length || seen[repoIndex] === 1) return null;
        seen[repoIndex] = 1;
      }
    }
  }

  // A continuation whose every lane has ended describes a walk that was already complete.
  // Honouring it would answer a page request with a settled walk's leftovers.
  if ((expected.sort !== undefined || groupIndex + 1 === groups.length) && lanes.every((lane) => lane.ended && (lane.pending?.length ?? 0) === 0)) return null;

  return Object.freeze({
    scanLimit,
    groupIndex,
    nextLaneIndex,
    walkHealth,
    lanes: Object.freeze(lanes),
  });
}

/**
 * An unrecognized or repeated reason name is a token this source did not mint at this
 * version. Dropping it silently would erase a caveat the walk already established.
 */
function readWalkHealth(raw: unknown): readonly GithubScanStickyReasonV1[] | null {
  if (!Array.isArray(raw)) return null;
  const reasons: GithubScanStickyReasonV1[] = [];
  for (const entry of raw) {
    const reason = readGithubScanStickyReason(entry);
    if (reason === null || reasons.includes(reason)) return null;
    reasons.push(reason);
  }
  return Object.freeze(reasons);
}

function readRecord(raw: unknown): Readonly<Record<string, unknown>> | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  return raw as Readonly<Record<string, unknown>>;
}

function readCount(raw: unknown, minimum: number): number | null {
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < minimum) return null;
  return raw;
}
