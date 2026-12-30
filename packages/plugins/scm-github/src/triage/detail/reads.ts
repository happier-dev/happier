import type { TriageReviewPublicationHeadLineSpanV1 } from '@happier-dev/triage-sources/runtime';

import {
  decodeGithubJsonResponse,
  type GithubApiClientV1,
  type GithubApiResponseV1,
} from '../../observations/githubApiClient.js';
import {
  classifyGithubResponseFailure,
  classifyGithubTransportFailure,
  isGithubSuccessStatus,
} from '../errors.js';
import { buildGithubRepositoryKey, type GithubRepositoryRouteV1 } from '../locator.js';
import { decodeGithubPullRequestBody } from '../mapping/entry.js';
import { readGithubPullRequestReviewRevision } from '../get.js';
import { readValidatedGithubFollowUpPage } from '../scan/link.js';
import type { GithubTriageFailureV1 } from '../types.js';

import {
  GITHUB_DETAIL_BOUNDS_V1,
  projectGithubChangedFileHeadLineSpans,
  projectGithubChangedFileRows,
  projectGithubTimelineRows,
  type GithubPageProjectionV1,
  type GithubProjectedChangedFileRowV1,
  type GithubProjectedTimelineRowV1,
} from './projection.js';
import {
  GITHUB_CHANGED_FILES_CEILING_V1,
  buildGithubChangedFilesUrl,
  buildGithubComparisonUrl,
  buildGithubPullRequestUrl,
  buildGithubTimelineUrl,
  readGithubValidatedPageNumber,
  type GithubDetailPageRequestV1,
} from './routes.js';

/**
 * The bounded reads behind the four GitHub detail planes.
 *
 * Each one issues exactly one request per page, decodes it, projects it at the
 * boundary, and states where the walk stands. None of them retains a credential,
 * caches, or holds state between invocations: a mounted panel's position lives
 * in a source-minted continuation and nowhere else.
 *
 * `Link` is the only next-page proof accepted, and it is accepted only after
 * `scan/link.ts` proves the advertised URL is the SAME request with only `page`
 * advanced. What crosses back out is that page NUMBER, so the following request
 * is rebuilt from this source's own route template — the same collection (also
 * when GitHub advertises its admitted /repositories/{id} alias), without a
 * provider-controlled URL ever reaching a panel.
 *
 * Three walk outcomes are kept distinct because they are three different
 * answers, and the panels render them differently:
 *
 * - the collection ran out — the walk ended, and nothing is claimed about
 *   completeness beyond what was read;
 * - GitHub advertised a next page this source will not follow — the rows already
 *   read are kept and the walk is reported `incomplete: 'pagination'`;
 * - the changed-file walk reached GitHub's documented 3,000-file ceiling — the
 *   rows are kept and the walk is reported `incomplete: 'ceiling'`.
 */

export type GithubDetailReadResultV1<T> =
  | Readonly<{ ok: true; value: T }>
  | Readonly<{ ok: false; failure: GithubTriageFailureV1 }>;

/** Why a walk stopped with rows the reader can see but a collection it did not finish. */
export type GithubDetailIncompleteReasonV1 = 'pagination' | 'ceiling';

export type GithubDetailPageV1<TRow> = GithubPageProjectionV1<TRow> & Readonly<{
  /** The next page this source will request, or `null` when the walk stopped. */
  nextPage: number | null;
  incomplete: GithubDetailIncompleteReasonV1 | null;
}>;

const REQUEST_INVALID: GithubTriageFailureV1 = Object.freeze({
  class: 'unsupportedContract',
  code: 'github_detail_request_invalid',
});

const RESPONSE_SHAPE_INVALID: GithubTriageFailureV1 = Object.freeze({
  class: 'unsupportedContract',
  code: 'github_detail_response_invalid',
});

function failed<T>(failure: GithubTriageFailureV1): GithubDetailReadResultV1<T> {
  return Object.freeze({ ok: false as const, failure });
}

function succeeded<T>(value: T): GithubDetailReadResultV1<T> {
  return Object.freeze({ ok: true as const, value });
}

export type GithubDetailReadDependenciesV1 = Readonly<{
  client: Pick<GithubApiClientV1, 'request'>;
  now: () => number;
}>;

/**
 * Settles one response into a decoded body, or into the failure that response
 * actually is. A non-success status and an unreadable body are different facts
 * and stay different codes.
 */
function decodeBody(
  response: GithubApiResponseV1,
  nowMs: number,
): Readonly<{ ok: true; body: unknown }>
  | Readonly<{ ok: false; failure: GithubTriageFailureV1 }> {
  if (!isGithubSuccessStatus(response.status)) {
    return Object.freeze({
      ok: false as const,
      failure: classifyGithubResponseFailure(response, nowMs),
    });
  }
  try {
    return Object.freeze({ ok: true as const, body: decodeGithubJsonResponse(response) });
  } catch (error) {
    return Object.freeze({ ok: false as const, failure: classifyGithubTransportFailure(error) });
  }
}

/**
 * Reads the page this source will request next.
 *
 * A validated next page that does not ADVANCE is refused: a provider that keeps
 * advertising the page just read would otherwise make a panel walk it forever.
 */
function verifyNextPage(
  response: GithubApiResponseV1,
  requestedUrl: string,
  requestedPage: number,
  repositoryId?: string,
): Readonly<{ kind: 'ended' }>
  | Readonly<{ kind: 'next'; page: number }>
  | Readonly<{ kind: 'unusable' }> {
  const next = readValidatedGithubFollowUpPage(response.headers, requestedUrl, repositoryId);
  if (next.kind === 'ended') return Object.freeze({ kind: 'ended' as const });
  if (next.kind === 'invalid') return Object.freeze({ kind: 'unusable' as const });
  const page = readGithubValidatedPageNumber(next.url);
  return page === null || page <= requestedPage
    ? Object.freeze({ kind: 'unusable' as const })
    : Object.freeze({ kind: 'next' as const, page });
}

type PagedReadInput = GithubDetailPageRequestV1 & Readonly<{ repositoryId?: string }>;

async function readPagedCollection<TRow>(
  dependencies: GithubDetailReadDependenciesV1,
  input: Readonly<{
    url: string;
    page: number;
    repositoryId?: string;
    project: (body: unknown) => GithubPageProjectionV1<TRow>;
    /**
     * Stated only by the changed-file walk, which has a documented provider
     * maximum. The walk's fixed page geometry and this response's own RAW row
     * cardinality say where the collection actually reached: GitHub promises no
     * `Link` header past the maximum, so a walk that reaches it looks exactly
     * like an exhausted one and the boundary can never be read off a next page.
     */
    ceiling?: Readonly<{ limit: number; perPage: number }>;
  }>,
): Promise<GithubDetailReadResultV1<GithubDetailPageV1<TRow>>> {
  let response: GithubApiResponseV1;
  try {
    response = await dependencies.client.request({ url: input.url });
  } catch (error) {
    return failed(classifyGithubTransportFailure(error));
  }

  const decoded = decodeBody(response, dependencies.now());
  if (!decoded.ok) return failed(decoded.failure);
  if (!Array.isArray(decoded.body)) return failed(RESPONSE_SHAPE_INVALID);

  const projected = input.project(decoded.body);
  const next = verifyNextPage(response, input.url, input.page, input.repositoryId);
  const hasNext = next.kind === 'next';
  // The walk stops here when another page would begin past the documented
  // maximum, and it SAYS the collection is capped when either the rows this
  // response actually delivered reached that maximum or GitHub is still
  // offering a page this walk will never request. A short final page below the
  // maximum is a finished collection, not a capped one.
  const ceiling = input.ceiling;
  const ceilingStopsWalk = ceiling !== undefined && input.page * ceiling.perPage >= ceiling.limit;
  const ceilingReached = ceiling !== undefined
    && ceilingStopsWalk
    && (hasNext || (input.page - 1) * ceiling.perPage + decoded.body.length >= ceiling.limit);

  return succeeded(Object.freeze({
    rows: projected.rows,
    omittedRowCount: projected.omittedRowCount,
    projectionTruncated: projected.projectionTruncated,
    nextPage: hasNext && !ceilingStopsWalk ? next.page : null,
    incomplete: next.kind === 'unusable'
      ? ('pagination' as const)
      : ceilingReached ? ('ceiling' as const) : null,
  }));
}

/* ------------------------------------------------------------------- timeline */

export async function readGithubTimelinePage(
  input: PagedReadInput,
  dependencies: GithubDetailReadDependenciesV1,
): Promise<GithubDetailReadResultV1<GithubDetailPageV1<GithubProjectedTimelineRowV1>>> {
  let url: string;
  try {
    url = buildGithubTimelineUrl(input);
  } catch {
    return failed(REQUEST_INVALID);
  }
  return readPagedCollection(dependencies, {
    url,
    page: input.page,
    ...(input.repositoryId === undefined ? {} : { repositoryId: input.repositoryId }),
    project: (body) => projectGithubTimelineRows(body, GITHUB_DETAIL_BOUNDS_V1),
  });
}

/* -------------------------------------------------------------- changed files */

/**
 * One page of the changed-file walk.
 *
 * `GITHUB_CHANGED_FILES_CEILING_V1` is GitHub's own documented maximum, and this
 * is where the walk honours it. Once the pages read cover 3,000 files, the walk
 * stops even if GitHub still advertises a next page — and it SAYS so, because a
 * count that stops at a round number with no explanation reads as a defect in
 * this product rather than a limit of theirs. GitHub documents no `Link` past
 * that maximum, so the capped page usually arrives looking exhausted: the
 * reached position, not the next link, is what decides.
 */
export async function readGithubChangedFilesPage(
  input: PagedReadInput & Readonly<{ comparison?: true; filePath?: string }>,
  dependencies: GithubDetailReadDependenciesV1,
): Promise<GithubDetailReadResultV1<GithubDetailPageV1<GithubProjectedChangedFileRowV1>>> {
  let url: string;
  try {
    url = buildGithubChangedFilesUrl(input);
  } catch {
    return failed(REQUEST_INVALID);
  }
  return readPagedCollection(dependencies, {
    url,
    page: input.page,
    ...(input.repositoryId === undefined ? {} : { repositoryId: input.repositoryId }),
    ceiling: { limit: GITHUB_CHANGED_FILES_CEILING_V1, perPage: input.perPage },
    project: (body) => projectGithubChangedFileRows(
      input.filePath === undefined || !Array.isArray(body) ? body : body.filter((entry: unknown) =>
        typeof entry === 'object' && entry !== null && 'filename' in entry && entry.filename === input.filePath),
      GITHUB_DETAIL_BOUNDS_V1,
      true,
    ),
  });
}

export type GithubPullRequestComparisonEndpointsV1 = Readonly<{
  repositoryId: string;
  url?: string;
  title: string;
  baseOid: string;
  headOid: string;
  totalFileCount: number;
}>;

/** The PR body owns endpoint and repository identity; no display projection does. */
export async function readGithubPullRequestComparisonEndpoints(
  input: Readonly<{ route: GithubRepositoryRouteV1; entryNumber: string; repositoryId?: string }>,
  dependencies: GithubDetailReadDependenciesV1,
): Promise<GithubDetailReadResultV1<GithubPullRequestComparisonEndpointsV1>> {
  let response: GithubApiResponseV1;
  try { response = await dependencies.client.request({ url: buildGithubPullRequestUrl(input) }); }
  catch (error) { return failed(classifyGithubTransportFailure(error)); }
  const decoded = decodeBody(response, dependencies.now());
  if (!decoded.ok) return failed(decoded.failure);
  const view = decodeGithubPullRequestBody(decoded.body);
  if (view === null || view.number !== input.entryNumber || view.repositoryId === null
    || (input.repositoryId === undefined
      ? buildGithubRepositoryKey(view) !== buildGithubRepositoryKey(input.route)
      : view.repositoryId !== input.repositoryId)) return failed(RESPONSE_SHAPE_INVALID);
  const body = decoded.body as Readonly<Record<string, unknown>>;
  const revision = readGithubPullRequestReviewRevision(body, view.nativeRevision);
  const baseOid = revision?.baseSha;
  const headOid = revision?.headSha;
  const totalFileCount = body['changed_files'];
  if (typeof baseOid !== 'string' || !/^[a-f0-9]{40}$/u.test(baseOid)
    || typeof headOid !== 'string' || !/^[a-f0-9]{40}$/u.test(headOid)
    || typeof totalFileCount !== 'number' || !Number.isSafeInteger(totalFileCount) || totalFileCount < 0) return failed(RESPONSE_SHAPE_INVALID);
  return succeeded(Object.freeze({ repositoryId: view.repositoryId, baseOid, headOid, totalFileCount,
    title: view.title, ...(view.htmlUrl ? { url: view.htmlUrl } : {}) }));
}

/** The immutable comparison route owns the merge base and its first-page file evidence. */
export async function readGithubPullRequestComparison(
  input: Readonly<{ route: GithubRepositoryRouteV1; baseOid: string; headOid: string }>,
  dependencies: GithubDetailReadDependenciesV1,
): Promise<GithubDetailReadResultV1<Readonly<{ beforeOid: string; files: unknown }>>> {
  let response: GithubApiResponseV1;
  try { response = await dependencies.client.request({ url: buildGithubComparisonUrl(input) }); }
  catch (error) { return failed(classifyGithubTransportFailure(error)); }
  const decoded = decodeBody(response, dependencies.now());
  if (!decoded.ok) return failed(decoded.failure);
  if (typeof decoded.body !== 'object' || decoded.body === null || Array.isArray(decoded.body)) return failed(RESPONSE_SHAPE_INVALID);
  const body = decoded.body as Readonly<Record<string, unknown>>;
  const base = body['base_commit'];
  const mergeBase = body['merge_base_commit'];
  if (typeof base !== 'object' || base === null || Array.isArray(base)
    || (base as Readonly<Record<string, unknown>>)['sha'] !== input.baseOid
    || typeof mergeBase !== 'object' || mergeBase === null || Array.isArray(mergeBase)) return failed(RESPONSE_SHAPE_INVALID);
  const beforeOid = (mergeBase as Readonly<Record<string, unknown>>)['sha'];
  if (typeof beforeOid !== 'string' || !/^[a-f0-9]{40}$/u.test(beforeOid)) return failed(RESPONSE_SHAPE_INVALID);
  return succeeded({ beforeOid, files: body['files'] });
}

/** GitHub PR patches start at the merge base, not the base branch's current tip. */
export async function readGithubPullRequestComparisonBeforeOid(
  input: Readonly<{ route: GithubRepositoryRouteV1; baseOid: string; headOid: string }>,
  dependencies: GithubDetailReadDependenciesV1,
): Promise<GithubDetailReadResultV1<string>> {
  const comparison = await readGithubPullRequestComparison(input, dependencies);
  return comparison.ok ? succeeded(comparison.value.beforeOid) : comparison;
}

/** Prove the pinned head, and the base when supplied, are in the qualified PR's branch histories. */
export async function verifyGithubPullRequestComparisonMembership(
  input: Readonly<{
    route: GithubRepositoryRouteV1;
    head: { pinned: string; current: string };
    base?: { pinned: string; current: string };
  }>,
  dependencies: GithubDetailReadDependenciesV1,
): Promise<GithubDetailReadResultV1<boolean>> {
  const compare = (pin: string, tip: string) => pin === tip ? succeeded(pin)
    : readGithubPullRequestComparisonBeforeOid({ route: input.route, baseOid: pin, headOid: tip }, dependencies);
  const [base, head] = await Promise.all([
    input.base && compare(input.base.pinned, input.base.current),
    compare(input.head.pinned, input.head.current),
  ]);
  if (base && !base.ok) return base;
  if (!head.ok) return head;
  return succeeded((base === undefined || base.value === input.base?.pinned) && head.value === input.head.pinned);
}

/** One SHA-bound comparison read, followed by a check that this is still the target PR; null once the pull request moved on. */
export async function readGithubPublicationHeadLineEvidence(
  input: Readonly<{
    route: GithubRepositoryRouteV1;
    repositoryId: string;
    entryNumber: string;
    baseOid: string;
    headOid: string;
    paths: ReadonlySet<string>;
  }>,
  dependencies: GithubDetailReadDependenciesV1,
): Promise<GithubDetailReadResultV1<ReadonlyMap<string, readonly TriageReviewPublicationHeadLineSpanV1[]> | null>> {
  const comparison = await readGithubPullRequestComparison(input, dependencies);
  if (!comparison.ok) return comparison;
  const byPath = projectGithubChangedFileHeadLineSpans(comparison.value.files, input.paths);
  if (byPath.size !== input.paths.size || [...byPath.values()].some(spans => spans.length === 0)) {
    return succeeded(byPath);
  }

  const current = await readGithubPullRequestComparisonEndpoints(input, dependencies);
  if (!current.ok) return current;
  return succeeded(current.value.baseOid === input.baseOid && current.value.headOid === input.headOid
    ? byPath
    : null);
}

/* -------------------------------------------------------------------- reviews */
