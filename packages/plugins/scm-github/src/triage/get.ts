import { isExternalActionResultWithinResponseEnvelopeLimitV1 } from '@happier-dev/plugin-sdk/actions';
import { projectTriageDisplayTextV1, readTriageResponseHeaderV1 } from '@happier-dev/triage-protocol/v1';
import type { SessionInputForgeEvidenceV1 } from '@happier-dev/plugin-sdk/sessions';
import { GithubMergeMethodV1Schema, type GithubMergeMethodV1 } from './mutations/contracts.js';

import {
  decodeGithubJsonResponse,
  type GithubApiClientV1,
  type GithubApiResponseV1,
} from '../observations/githubApiClient.js';
import { GITHUB_API_ORIGIN, tryReadGithubPositiveDecimal } from '../observations/githubProviderContracts.js';

import {
  classifyGithubResponseFailure,
  classifyGithubTransportFailure,
  GITHUB_MISSING_LOCATOR_FAILURE,
  GITHUB_ROUTE_BODY_MISMATCH_FAILURE,
  isGithubSuccessStatus,
} from './errors.js';
import { buildGithubCollisionScope, buildGithubEntryLocalRef, readGithubRepositoryIdFromCollisionScope } from './identity.js';
import { buildGithubApiUrl, buildGithubRepositoryKey, parseGithubRoutingToken, type GithubRepositoryRouteV1 } from './locator.js';
import {
  decodeGithubIssueBody,
  decodeGithubPullRequestBody,
  projectGithubEntry,
  type GithubRawEntityViewV1,
} from './mapping/entry.js';
import { mapGithubMergeability } from './mapping/state.js';
import { buildGithubStateRowFactsV1 } from './mapping/facts.js';
import { readGithubChecksConditionBatch } from './checksCondition.js';
import { projectGithubChecksRowState } from './checks.js';
import {
  readGithubEntryMetadataFields,
  projectGithubIssueOverview,
  projectGithubPullRequestOverview,
  projectGithubPullRequestPreviewHead,
  readGithubNamedMembers,
  readGithubPullRequestReviewRevision,
  type GithubIssueOverviewV1,
  type GithubPullRequestOverviewV1,
} from './detail/overview.js';
import { fitGithubTaskFieldChoices, readGithubPropertyChoices } from './detail/propertyChoices.js';
import { createGithubRepositoryReader, type GithubRepositoryReaderV1 } from './repositories.js';
import { projectGithubRepositoryCapabilities } from './capabilities.js';
import { readGithubIssueRelations } from './relations.js';
import { readGithubNativeSecurityAlert } from './securityAlerts/reads.js';
import { projectGithubSecurityAlertDispatchEvidence } from './securityAlerts/dispatchEvidence.js';
import type {
  GithubTriageEntryLocalRefV1,
  GithubTriageEntrySnapshotV1,
  GithubTriageFailureV1,
  GithubTriageObservationV1,
  GithubTriageReviewRevisionV1,
} from './types.js';

/**
 * This reader owns absence conclusions and fails closed. A successful native
 * issue-deletion payload is reduced here too; a masked 404 is not deletion proof.
 *
 * The ref says WHICH entry; the locator says WHERE TO KNOCK. A locator can be stale —
 * that is what a locator is — so a bare `200` never proves that the requested route
 * still holds the requested entry: both the number and the repository scope are
 * validated against the response before anything is called `present`.
 *
 * Recording a permission-masked `404` as `absent` tells a fork contributor "there is no
 * pull request" when there is one they cannot see. That row decides a user-visible
 * outcome, so the ladders below are endpoint-specific and conservative.
 */

export type GithubGetInputV1 = Readonly<{
  localRef: GithubTriageEntryLocalRefV1;
  /** The last-known routing token from the newest source observation. */
  routingToken: unknown;
  /** The detail will offer task edits: also read the repository's people and labels. */
  includeTaskFieldChoices?: true;
  /** A link's title and state: the entry's own response, without its relations, checks, viewer or detail. */
  summaryOnly?: true;
}>;

export type GithubGetDependenciesV1 = Readonly<{
  client: GithubApiClientV1;
  now: () => number;
  signal: AbortSignal;
  repositories?: GithubRepositoryReaderV1;
  /** Whose read this is, for a caller that shows it. Without it the observation says nothing about the viewer. */
  readViewerLogin?: () => Promise<string | null>;
}>;

function unresolved(
  localRef: GithubTriageEntryLocalRefV1,
  failure: GithubTriageFailureV1,
  requestId?: string,
): GithubTriageObservationV1 {
  return Object.freeze({ kind: 'unresolved', localRef,
    failure: requestId === undefined || failure.requestId !== undefined
      ? failure : Object.freeze({ ...failure, requestId }),
  });
}

/** An observation that carries no pull-request facts, because none were read. */
function observed(observation: GithubTriageObservationV1): GithubPullRequestReadV1 {
  return Object.freeze({ observation, facts: null, overview: null });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

type GithubEntryRedirectDestinationV1 = Readonly<{
  /** The destination repository path, or `null` for the numeric destination form. */
  route: GithubRepositoryRouteV1 | null;
  /** The repository id the numeric destination form asserts, or `null` for a path. */
  repositoryId: string | null;
  number: string;
  url: string;
}>;

const POSITIVE_DECIMAL_PATTERN = /^[1-9][0-9]*$/u;

/**
 * Resolves `Location` against the requested API URL and accepts ONLY a same-origin
 * `https://api.github.com` destination in the requested entry collection with no
 * user information, query, or fragment. The two issue destination forms are:
 *
 *  - `/repos/{owner}/{repo}/issues/{number}`, which must differ from the requested
 *    route; and
 *  - `/repositories/{repositoryId}/issues/{number}`, the numeric form observed on
 *    2026-09-05 from `GET /repos/zeit/next.js/issues/98287`, which answered `301`
 *    with `Location: https://api.github.com/repositories/70107786/issues/98287` at
 *    `X-GitHub-Api-Version: 2026-03-10`. Refusing that grammar refuses the only
 *    recovery a renamed repository's entries have.
 *
 * Both numbers are positive decimals. Cross-origin, malformed, wrong-collection, same-route
 * and second redirects are refused, and credentials are never forwarded to them.
 * Neither form is an identity: the destination body and a read of that exact
 * destination repository still have to agree before anything is projected.
 */
function validateGithubEntryRedirect(input: Readonly<{
  collection: 'issues' | 'pulls';
  location: string | null;
  requestedUrl: string;
  requestedRoute: GithubRepositoryRouteV1;
  requestedNumber: string;
}>): GithubEntryRedirectDestinationV1 | null {
  if (input.location === null) return null;
  let url: URL;
  try {
    url = new URL(input.location, input.requestedUrl);
  } catch {
    return null;
  }
  if (url.origin !== GITHUB_API_ORIGIN) return null;
  if (url.username || url.password || url.search || url.hash) return null;

  const segments = url.pathname.split('/').filter((segment) => segment.length > 0);

  if (segments.length === 4) {
    const [repositories, repositoryId, collection, number] = segments;
    if (repositories !== 'repositories' || collection !== input.collection) return null;
    if (repositoryId === undefined || number === undefined) return null;
    if (!POSITIVE_DECIMAL_PATTERN.test(repositoryId)) return null;
    if (!POSITIVE_DECIMAL_PATTERN.test(number)) return null;
    return Object.freeze({
      route: null,
      repositoryId,
      number,
      url: url.toString(),
    });
  }

  if (segments.length !== 5) return null;
  const [repos, owner, name, collection, number] = segments;
  if (repos !== 'repos' || collection !== input.collection) return null;
  if (owner === undefined || name === undefined || number === undefined) return null;
  if (!POSITIVE_DECIMAL_PATTERN.test(number)) return null;

  const sameRoute = owner.toLowerCase() === input.requestedRoute.owner.toLowerCase()
    && name.toLowerCase() === input.requestedRoute.name.toLowerCase()
    && number === input.requestedNumber;
  if (sameRoute) return null;

  return Object.freeze({
    route: Object.freeze({ owner, name }),
    repositoryId: null,
    number,
    url: url.toString(),
  });
}

async function readRepositoryId(
  repositories: GithubRepositoryReaderV1,
  route: GithubRepositoryRouteV1,
  bodyRepositoryId: string | null,
): Promise<Readonly<{ kind: 'resolved'; repositoryId: string }>
  | Readonly<{ kind: 'failed'; failure: GithubTriageFailureV1 }>> {
  if (bodyRepositoryId !== null) {
    return Object.freeze({ kind: 'resolved', repositoryId: bodyRepositoryId });
  }
  const read = await repositories.read(route);
  return read.kind === 'readable'
    ? Object.freeze({ kind: 'resolved', repositoryId: read.repositoryId })
    : Object.freeze({ kind: 'failed', failure: read.failure });
}

/**
 * The private confirming read behind every `absent`, and its THREE outcomes.
 *
 * A bare `404`/`410` is permission-masked, so absence needs a `200` on the
 * repository with the SAME credential to distinguish "gone" from "you cannot see
 * it". Readability alone is not enough: `owner/name` is a mutable PATH, and a
 * repository can be renamed, deleted or recreated under it. A `200` from a
 * different occupant of the same path proves nothing about the repository this
 * entry belongs to, so `reassigned` is kept apart from `confirmed` — folding it
 * in is how a stale locator manufactures an authoritative absence.
 *
 * The comparison is against the collision scope built by the ONE identity owner,
 * so absence and presence agree on what "the same repository" means.
 */
type GithubRepositoryConfirmationV1 = 'confirmed' | 'reassigned' | 'unreadable';

async function confirmRepositoryIdentity(
  repositories: GithubRepositoryReaderV1,
  route: GithubRepositoryRouteV1,
  collisionScope: string,
): Promise<GithubRepositoryConfirmationV1> {
  const read = await repositories.read(route);
  if (read.kind !== 'readable') return 'unreadable';
  return buildGithubCollisionScope(read.repositoryId) === collisionScope
    ? 'confirmed'
    : 'reassigned';
}

/** The exact native read also supplies dispatch evidence without a second provider acquisition. */
export async function runGithubTriageGet(
  input: GithubGetInputV1,
  dependencies: GithubGetDependenciesV1,
): Promise<Readonly<{ observation: GithubTriageObservationV1; dispatchEvidence?: SessionInputForgeEvidenceV1 }>> {
  // A pin retains identity, not provider routing. Ask GitHub for the current
  // locator by its immutable repository id, then use the ordinary exact ladder.
  // Malformed supplied locators remain refusals rather than alternate routing.
  let preloadedPullRequestRead: GithubPullRequestReadV1 | undefined;
  if (input.routingToken == null) {
    const repositoryId = readGithubRepositoryIdFromCollisionScope(input.localRef.collisionScope);
    if (repositoryId === null) return { observation: unresolved(input.localRef, GITHUB_MISSING_LOCATOR_FAILURE, dependencies.client.requestId) };
    const repositories = dependencies.repositories ?? createGithubRepositoryReader({ client: dependencies.client, now: dependencies.now });
    const pullRequestUrl = input.localRef.kindId === 'pull-request'
      ? buildGithubApiUrl(['repositories', repositoryId, 'pulls', input.localRef.entryId])
      : null;
    const [repository, pullRequestRead] = await Promise.all([
      repositories.read({ repositoryId }),
      pullRequestUrl === null
        ? Promise.resolve(undefined)
        : readGithubPullRequest(input.localRef, null, repositories, dependencies, pullRequestUrl),
    ]);
    if (repository.kind !== 'readable') return { observation: unresolved(input.localRef, repository.failure, dependencies.client.requestId) };
    if (repository.repositoryId !== repositoryId) return { observation: unresolved(input.localRef, GITHUB_ROUTE_BODY_MISMATCH_FAILURE, dependencies.client.requestId) };
    if (repository.repositoryKey === null) return { observation: unresolved(input.localRef, GITHUB_MISSING_LOCATOR_FAILURE, dependencies.client.requestId) };
    input = { ...input, routingToken: repository.repositoryKey };
    dependencies = { ...dependencies, repositories };
    preloadedPullRequestRead = pullRequestRead;
  }
  if (input.localRef.kindId !== 'dependabot-alert' && input.localRef.kindId !== 'code-scanning-alert') {
    return { observation: await readGithubNonAlertTriageGet(input, dependencies, preloadedPullRequestRead) };
  }
  const route = parseGithubRoutingToken(input.routingToken);
  if (route === null) return { observation: unresolved(input.localRef, GITHUB_MISSING_LOCATOR_FAILURE, dependencies.client.requestId) };
  const repositories = dependencies.repositories ?? createGithubRepositoryReader({ client: dependencies.client, now: dependencies.now });
  const repository = await repositories.read(route);
  if (repository.kind !== 'readable') return { observation: unresolved(input.localRef, repository.failure, dependencies.client.requestId) };
  const read = await readGithubNativeSecurityAlert({ localRef: input.localRef, route,
    repositoryId: repository.repositoryId, repositoryKey: repository.repositoryKey ?? `${route.owner}/${route.name}` }, dependencies);
  return read.kind === 'readable'
    ? { observation: read.observation, dispatchEvidence: projectGithubSecurityAlertDispatchEvidence(read.alert) }
    : { observation: unresolved(input.localRef, read.failure, dependencies.client.requestId) };
}

/** The viewer's part in an exactly read entry, from the people that read names; the list learns it from its lanes. */
async function observeGithubViewer(
  read: Pick<GithubPullRequestReadV1, 'observation'> & Readonly<{ overview: GithubPullRequestOverviewV1 | GithubIssueReadV1['overview'] }>,
  viewerLogin: Promise<string | null> | undefined,
): Promise<GithubTriageObservationV1> {
  const { observation, overview } = read;
  const login = observation.kind === 'present' && overview !== null ? await viewerLogin : null;
  if (observation.kind !== 'present' || overview === null || login == null) return observation;
  // GitHub logins compare case-insensitively.
  const isViewer = (name: string | undefined) => name?.toLowerCase() === login.toLowerCase();
  const reviewers = 'requestedReviewers' in overview ? overview.requestedReviewers ?? [] : [];
  return Object.freeze({ ...observation, viewer: Object.freeze({ accountName: `@${login}`, involvement: Object.freeze([
    ...(isViewer(overview.author) ? ['author' as const] : []),
    ...(overview.assignees?.some(isViewer) ? ['assignee' as const] : []),
    ...(reviewers.some((reviewer) => reviewer.kind === 'user' && isViewer(reviewer.subject)) ? ['reviewRequested' as const] : []),
  ]) }) });
}

async function readGithubNonAlertTriageGet(
  input: GithubGetInputV1,
  dependencies: GithubGetDependenciesV1,
  preloadedPullRequestRead?: GithubPullRequestReadV1,
): Promise<GithubTriageObservationV1> {
  const route = parseGithubRoutingToken(input.routingToken);
  if (route === null) {
    // No outbound call: a path is never guessed from identity, display text or a remote.
    return unresolved(input.localRef, GITHUB_MISSING_LOCATOR_FAILURE, dependencies.client.requestId);
  }
  const repositories = dependencies.repositories
    ?? createGithubRepositoryReader({ client: dependencies.client, now: dependencies.now });
  if (input.summaryOnly === true && (input.localRef.kindId === 'pull-request' || input.localRef.kindId === 'issue')) {
    const read = input.localRef.kindId === 'issue'
      ? await readGithubIssue(input.localRef, route, repositories, dependencies)
      : preloadedPullRequestRead ?? await readGithubPullRequest(input.localRef, route, repositories, dependencies);
    return read.observation;
  }
  // Beside the entry's own read, so knowing the viewer adds no wait of its own.
  const viewerLogin = dependencies.readViewerLogin?.();

  if (input.localRef.kindId === 'pull-request') {
    const parsedNumber = Number(input.localRef.entryId);
    const canOverlapPullRequestWave = preloadedPullRequestRead === undefined
      && POSITIVE_DECIMAL_PATTERN.test(input.localRef.entryId)
      && Number.isSafeInteger(parsedNumber)
      && parsedNumber >= 1;
    let read: GithubPullRequestReadV1;
    let prefetchedChecks: Awaited<ReturnType<typeof readGithubChecksConditionBatch>>[number] | undefined;
    let prefetchedRepository: Awaited<ReturnType<typeof repositories.read>> | undefined;
    if (canOverlapPullRequestWave) {
      const [prRead, [checksResult], repoResult] = await Promise.all([
        readGithubPullRequest(input.localRef, route, repositories, dependencies),
        readGithubChecksConditionBatch([{
          route, pullRequestNumber: parsedNumber, depth: 'counts',
        }], dependencies),
        repositories.read(route),
      ]);
      read = prRead;
      prefetchedChecks = checksResult;
      prefetchedRepository = repoResult;
    } else {
      read = preloadedPullRequestRead ?? await readGithubPullRequest(input.localRef, route, repositories, dependencies);
    }
    read = { ...read, observation: await observeGithubViewer(read, viewerLogin) };
    if (read.observation.kind !== 'present' || read.facts?.headRevision == null) return read.observation;
    const currentRoute = parseGithubRoutingToken(read.observation.locator.routingToken) ?? route;
    const sameRoute = currentRoute.owner.toLowerCase() === route.owner.toLowerCase()
      && currentRoute.name.toLowerCase() === route.name.toLowerCase();
    let checks: Awaited<ReturnType<typeof readGithubChecksConditionBatch>>[number] | undefined;
    let repository: Awaited<ReturnType<typeof repositories.read>>;
    if (canOverlapPullRequestWave && sameRoute && prefetchedRepository !== undefined) {
      checks = prefetchedChecks;
      repository = prefetchedRepository;
    } else {
      // The opened detail needs the same head-qualified counts the list shows, not
      // context pages. Reuse the invocation-local repository reader in parallel so
      // initial PR detailData carries overview + capabilities without extra serial RTTs.
      const [[freshChecks], freshRepository] = await Promise.all([
        readGithubChecksConditionBatch([{
          route: currentRoute, pullRequestNumber: read.facts.number, headSha: read.facts.headRevision, depth: 'counts',
        }], dependencies),
        repositories.read(currentRoute),
      ]);
      checks = freshChecks;
      repository = freshRepository;
    }
    const rawSurface = checks?.surface;
    const headSuperseded = rawSurface?.observation?.currentHeadSha != null
      && rawSurface.observation.currentHeadSha !== read.facts.headRevision;
    const surface = headSuperseded ? undefined : rawSurface;
    const facts = buildGithubStateRowFactsV1({
      reviewDecision: surface?.reviewDecision ?? null,
      checks: surface == null ? 'unavailable' : projectGithubChecksRowState(surface),
    });
    const baseObservation = Object.freeze({ ...read.observation, snapshot: Object.freeze({
      ...read.observation.snapshot, rowFacts: Object.freeze([...read.observation.snapshot.rowFacts, ...facts]),
    }) });
    if (read.overview === null) return baseObservation;
    const observedAtMs = dependencies.now();
    const detailData = Object.freeze({
      overview: Object.freeze({
        kind: 'overview' as const,
        kindId: 'pull-request' as const,
        observedAtMs: Number.isSafeInteger(observedAtMs) ? observedAtMs : Date.now(),
        ...read.overview,
        ...(surface?.reviewDecision === undefined ? {} : { reviewDecision: surface.reviewDecision }),
      }),
      capabilities: repository.kind === 'readable'
        ? Object.freeze({ kind: 'capabilities' as const, ...projectGithubRepositoryCapabilities(repository, 'pull-request') })
        : Object.freeze({ kind: 'unavailable' as const, failure: repository.failure }),
    });
    const complete = Object.freeze({ ...baseObservation, detailData });
    return isExternalActionResultWithinResponseEnvelopeLimitV1(complete) ? complete : baseObservation;
  }
  if (input.localRef.kindId !== 'issue') return unresolved(input.localRef, { class: 'unsupportedContract', code: 'github_detail_kind_unsupported' }, dependencies.client.requestId);
  const read = await readGithubIssue(input.localRef, route, repositories, dependencies);
  const observation = await observeGithubViewer(read, viewerLogin);
  if (observation.kind !== 'present') return observation;
  const currentRoute = parseGithubRoutingToken(observation.locator.routingToken);
  if (currentRoute === null) return observation;
  // Reuse the invocation-local repository reader in parallel with relations and
  // field choices so capability metadata does not wait for relation pagination.
  const [relations, fieldChoices, repository] = await Promise.all([
    readGithubIssueRelations(input.localRef, currentRoute, repositories, dependencies, observation.snapshot.relations?.children),
    input.includeTaskFieldChoices === true
      ? readGithubPropertyChoices({ route: currentRoute, repositoryId: readGithubRepositoryIdFromCollisionScope(input.localRef.collisionScope) }, dependencies.client)
      : undefined,
    repositories.read(currentRoute),
  ]);
  const detailData = read.overview === null ? undefined : Object.freeze({
    overview: Object.freeze({ kind: 'overview' as const, kindId: 'issue' as const,
      observedAtMs: dependencies.now(), ...read.overview }),
    capabilities: repository.kind === 'readable'
      ? Object.freeze({ kind: 'capabilities' as const, ...projectGithubRepositoryCapabilities(repository, 'issue') })
      : Object.freeze({ kind: 'unavailable' as const, failure: repository.failure }),
  });
  const complete = Object.freeze({
    ...observation,
    ...(detailData === undefined ? {} : { detailData }),
    ...(relations === undefined ? {} : { snapshot: Object.freeze({ ...observation.snapshot, relations }) }),
  });
  return fieldChoices === undefined ? complete : fitGithubTaskFieldChoices(complete, fieldChoices);
}

/**
 * The provider facts a write decision rests on, read from the SAME response the
 * observation is projected from.
 *
 * They are typed rather than re-derived from the projected snapshot because a
 * write must not branch on presentation text: `nativeLabel` is GitHub's own word
 * for the reader, and reading `'Merged'` back out of it to decide whether to
 * merge would make a display string a precondition.
 */
export type GithubPullRequestSourceTipV1 = Readonly<{
  owner: string;
  name: string;
  cloneUrl: string;
  branch: string;
  sourceHeadSha: string;
}>;

export type GithubPullRequestFactsV1 = GithubIssueFactsV1 & Readonly<{
  /** Database identity used by retained pull-request lifecycle events. */
  pullRequestId: string | null;
  /** The validated provider pull-request number from this reread. */
  number: number;
  /** GitHub's own `state`, trimmed: `open` or `closed`. */
  state: string | null;
  merged: boolean;
  draft: boolean;
  /** GitHub's provider-computed `mergeable_state`, when it stated one. */
  mergeableState: string | null;
  /** Native mergeability is unknown while GitHub computes it. */
  mergeable: boolean | null;
  /** The head commit this read observed, or `null` when the response carried none. */
  headRevision: string | null;
  /** The three revisions the public source snapshot can project after this one read. */
  reviewRevision: GithubTriageReviewRevisionV1 | null;
  /** The writable fork/branch facts, never reconstructed from the target repository. */
  sourceTip: GithubPullRequestSourceTipV1 | null;
  /**
   * GitHub's own GraphQL global node id for this pull request, as REST publishes
   * it on `node_id`.
   *
   * It is read from the SAME response the observation is projected from, because
   * a transition GitHub exposes only over GraphQL — draft → ready for review —
   * must address the exact entity this read validated. Rereading it separately
   * would be a second answer to "which pull request is this", which is the one
   * question a write must not get two answers to.
   */
  nodeId: string | null;
  /** Same REST response: null means unavailable, not a disabled request. */
  autoMerge?: Readonly<{ enabled: boolean | null; method: GithubMergeMethodV1 | null }> | null;
}>;

export type GithubPullRequestReadV1 = Readonly<{
  observation: GithubTriageObservationV1;
  /** Present only when the observation is `present`. */
  facts: GithubPullRequestFactsV1 | null;
  /** Exact display facts copied from the same provider response. */
  overview: GithubPullRequestOverviewV1 | null;
}>;

export { readGithubPullRequestReviewRevision } from './detail/overview.js';

function readGithubPullRequestSourceTip(
  raw: Readonly<Record<string, unknown>>,
  reviewRevision: GithubTriageReviewRevisionV1,
): GithubPullRequestSourceTipV1 | null {
  const head = isRecord(raw.head) ? raw.head : null;
  const repository = head !== null && isRecord(head.repo) ? head.repo : null;
  const owner = repository !== null && isRecord(repository.owner)
    ? readNonEmptyString(repository.owner.login)
    : null;
  const name = repository === null ? null : readNonEmptyString(repository.name);
  const cloneUrl = repository === null ? null : readNonEmptyString(repository.clone_url);
  const branch = head === null ? null : readNonEmptyString(head.ref);
  const sourceHeadSha = head === null ? null : readNonEmptyString(head.sha);
  if (
    owner === null
    || name === null
    || cloneUrl === null
    || branch === null
    || sourceHeadSha === null
    || sourceHeadSha !== reviewRevision.headSha
  ) {
    return null;
  }
  return Object.freeze({ owner, name, cloneUrl, branch, sourceHeadSha });
}

function readGithubPullRequestFacts(
  raw: Readonly<Record<string, unknown>>,
  headRevision: string | null,
  number: number,
): GithubPullRequestFactsV1 {
  const mergedAt = typeof raw.merged_at === 'string' ? raw.merged_at.trim() : '';
  const reviewRevision = readGithubPullRequestReviewRevision(raw, headRevision);
  const autoMergeMethod = isRecord(raw.auto_merge)
    ? GithubMergeMethodV1Schema.safeParse(raw.auto_merge.merge_method)
    : null;
  return Object.freeze({
    ...readGithubIssueFacts(raw),
    pullRequestId: tryReadGithubPositiveDecimal(raw.id),
    number,
    // GitHub publishes both; either one alone is enough to prove the merge happened,
    // and requiring both would report an already-merged pull request as unmerged.
    merged: raw.merged === true || mergedAt !== '',
    draft: raw.draft === true,
    mergeableState: readNonEmptyString(raw.mergeable_state),
    mergeable: typeof raw.mergeable === 'boolean' ? raw.mergeable : null,
    headRevision,
    reviewRevision,
    sourceTip: reviewRevision === null ? null : readGithubPullRequestSourceTip(raw, reviewRevision),
    autoMerge: raw.auto_merge === null ? { enabled: false, method: null }
      : isRecord(raw.auto_merge) ? { enabled: true,
        method: autoMergeMethod?.success === true ? autoMergeMethod.data : null }
        : null,
  } satisfies GithubPullRequestFactsV1);
}

/**
 * The ONE authoritative read of one pull request.
 *
 * `get` consumes its observation; every pull-request write consumes the same
 * observation AND the typed facts its precondition rests on. A second reader
 * would be a second answer to "what does GitHub currently say about this entry",
 * which is exactly the question a write must not get two answers to.
 */
export async function readGithubPullRequest(
  localRef: GithubTriageEntryLocalRefV1,
  route: GithubRepositoryRouteV1 | null,
  repositories: GithubRepositoryReaderV1,
  dependencies: GithubGetDependenciesV1,
  overrideUrl?: string,
  options?: Readonly<{ followRepositoryRename: true }>,
): Promise<GithubPullRequestReadV1> {
  const url = overrideUrl ?? buildGithubApiUrl(['repos', route!.owner, route!.name, 'pulls', localRef.entryId]);
  const mismatch = () => observed(unresolved(localRef, GITHUB_ROUTE_BODY_MISMATCH_FAILURE, dependencies.client.requestId));
  // Detail reads share the ordinary GET with check revalidation. Review admission
  // needs the redirect response so it can resolve the old locator before dispatch.
  const redirectRoute = options?.followRepositoryRename === true ? route : null;
  let destination: GithubEntryRedirectDestinationV1 | null = null;
  let response: GithubApiResponseV1;
  try {
    response = redirectRoute === null
      ? await dependencies.client.request({ url })
      : await dependencies.client.requestWithoutFollowingRedirects({ url });
    if (response.status === 301 && redirectRoute !== null) {
      destination = validateGithubEntryRedirect({
        collection: 'pulls',
        location: readTriageResponseHeaderV1(response.headers, 'location'),
        requestedUrl: url,
        requestedRoute: redirectRoute,
        requestedNumber: localRef.entryId,
      });
      // A repository rename preserves both parts of the pull request's identity.
      if (destination === null || destination.number !== localRef.entryId
        || (destination.repositoryId !== null
          && destination.repositoryId !== readGithubRepositoryIdFromCollisionScope(localRef.collisionScope))) return mismatch();
      response = await dependencies.client.request({ url: destination.url });
    }
  } catch (error) {
    return observed(unresolved(localRef, classifyGithubTransportFailure(error), dependencies.client.requestId));
  }

  if (response.status === 404) {
    // Repository metadata can remain readable when the credential cannot
    // read pull requests. The repository lookup can establish that the path
    // was reassigned, but cannot establish that the pull request is absent.
    const confirmation = route === null || destination !== null
      ? 'unreadable'
      : await confirmRepositoryIdentity(
        repositories,
        route,
        localRef.collisionScope,
      );
    return observed(unresolved(
      localRef,
      confirmation === 'reassigned'
        ? GITHUB_ROUTE_BODY_MISMATCH_FAILURE
        : classifyGithubResponseFailure(response, dependencies.now()),
      dependencies.client.requestId,
    ));
  }
  if (!isGithubSuccessStatus(response.status)) {
    return observed(unresolved(
      localRef,
      classifyGithubResponseFailure(response, dependencies.now()),
      dependencies.client.requestId,
    ));
  }

  let body: unknown;
  try {
    body = decodeGithubJsonResponse(response);
  } catch (error) {
    return observed(unresolved(localRef, classifyGithubTransportFailure(error), dependencies.client.requestId));
  }
  const view = decodeGithubPullRequestBody(body);
  if (view === null || view.number !== localRef.entryId) return mismatch();
  if (destination?.route != null
    && buildGithubRepositoryKey(destination.route) !== buildGithubRepositoryKey(view)) return mismatch();
  const number = Number(view.number);
  if (!Number.isSafeInteger(number) || number < 1) {
    return mismatch();
  }
  const resolved = route === null
    ? (view.repositoryId !== null
      ? Object.freeze({ kind: 'resolved' as const, repositoryId: view.repositoryId })
      : Object.freeze({ kind: 'failed' as const, failure: GITHUB_ROUTE_BODY_MISMATCH_FAILURE }))
    : await readRepositoryId(repositories, view, view.repositoryId);
  if (resolved.kind === 'failed') return observed(unresolved(localRef, resolved.failure, dependencies.client.requestId));

  const observedRef = buildGithubEntryLocalRef({
    kindId: 'pull-request',
    repositoryId: resolved.repositoryId,
    nativeItemId: view.number,
  });
  if (observedRef === null || observedRef.collisionScope !== localRef.collisionScope) {
    return mismatch();
  }

  const record = isRecord(body) ? body : {};
  const projection = projectGithubEntry(view, resolved.repositoryId, {
    mergeability: mapGithubMergeability(record),
    additionsDeletions: readAdditionsDeletions(record),
  });
  if (projection === null) {
    return observed(unresolved(localRef, GITHUB_ROUTE_BODY_MISMATCH_FAILURE, dependencies.client.requestId));
  }

  const facts = readGithubPullRequestFacts(record, view.nativeRevision, number);
  const overview = projectGithubPullRequestOverview(record);
  const branches = readGithubPullRequestBranches(overview);
  const previewHead = facts.reviewRevision === null ? undefined : projectGithubPullRequestPreviewHead(number, overview.headBranch);
  // The same exact members the issue read carries: the Triage detail leads a PR with them, as it leads an issue.
  const labels = readGithubNamedMembers(record.labels, 'name', 'exact');
  const assignees = readGithubNamedMembers(record.assignees, 'login', 'exact');
  const taskFields = {
    ...(facts.body === null ? {} : { body: facts.body }),
    ...(labels === null ? {} : { labelIds: [...labels] }),
    ...(assignees === null ? {} : { assigneeIds: [...assignees] }),
  };
  return Object.freeze({
    observation: Object.freeze({
      kind: 'present' as const,
      localRef: projection.localRef,
      locator: projection.locator,
      snapshot: facts.reviewRevision === null && branches === null && facts.pullRequestId === null
        ? projection.snapshot
        : Object.freeze({
          ...projection.snapshot,
          ...(facts.reviewRevision === null ? {} : { reviewRevision: facts.reviewRevision }),
          ...(facts.pullRequestId === null ? {} : { previewKey: facts.pullRequestId }),
          ...(previewHead === undefined ? {} : { previewHead }),
          ...(branches === null ? {} : { branches: branches.value }),
          ...(branches?.truncated === true ? { projectionTruncated: true } : {}),
        }),
      viewer: Object.freeze({ involvement: Object.freeze([]) }),
      ...(Object.keys(taskFields).length === 0 ? {} : { taskFields: Object.freeze(taskFields) }),
    }),
    facts,
    overview,
  });
}

/**
 * The head → base branch names the detail header says, from the overview this read already
 * projected (one reader of `head.ref`/`base.ref`). Both or neither: half a pair names no merge.
 */
function readGithubPullRequestBranches(
  overview: GithubPullRequestOverviewV1,
): Readonly<{ value: NonNullable<GithubTriageEntrySnapshotV1['branches']>; truncated: boolean }> | null {
  if (overview.headBranch === undefined || overview.baseBranch === undefined) return null;
  const head = projectTriageDisplayTextV1(overview.headBranch);
  const base = projectTriageDisplayTextV1(overview.baseBranch);
  if (head.value === '' || base.value === '') return null;
  return { value: Object.freeze({ head: head.value, base: base.value }), truncated: head.truncated || base.truncated };
}

/**
 * The provider facts an ISSUE write decision rests on, read from the SAME response
 * the observation is projected from.
 *
 * They are typed rather than re-derived from the projected snapshot for the same
 * reason the pull-request facts are: a write must not branch on presentation text.
 * `labels` and `assignees` are GitHub's own names and logins, untouched — a delta
 * confirms the exact members it named against exactly what GitHub reported.
 */
export type GithubIssueFactsV1 = Readonly<{
  /** Native GraphQL identity from the same validated REST entity. */
  nodeId: string | null;
  title: string | null;
  body: string | null;
  /** GitHub's own `state`, trimmed: `open` or `closed`. */
  state: string | null;
  /** GitHub's own close classification; null while open or when omitted. */
  stateReason: string | null;
  labels: readonly string[];
  assignees: readonly string[];
  milestoneNumber: number | null | undefined;
  issueType: string | null | undefined;
  locked: boolean | null;
  lockReason: string | null;
}>;

export type GithubIssueReadV1 = Readonly<{
  observation: GithubTriageObservationV1;
  /** Present only when the observation is `present`. */
  facts: GithubIssueFactsV1 | null;
  /** Exact display facts copied from the same provider response. */
  overview: GithubIssueOverviewV1 | null;
}>;

/** Positive native deletion acknowledgement, never inferred from a subsequent masked 404. */
export function projectGithubIssueDeletion(
  localRef: GithubTriageEntryLocalRefV1, payload: unknown,
): Extract<GithubTriageObservationV1, { kind: 'absent' }> | null {
  if (!isRecord(payload) || !isRecord(payload.repository)
    || String(payload.repository.databaseId) !== readGithubRepositoryIdFromCollisionScope(localRef.collisionScope)) return null;
  return { kind: 'absent', localRef };
}

/** Reads one string member off each element of a GitHub actor/label collection. */
function readNamedMembers(value: unknown, member: string): readonly string[] {
  return readGithubNamedMembers(value, member) ?? Object.freeze([]);
}

function readGithubIssueFacts(raw: Readonly<Record<string, unknown>>): GithubIssueFactsV1 {
  const metadata = readGithubEntryMetadataFields(raw);
  return Object.freeze({
    nodeId: readNonEmptyString(raw.node_id),
    title: typeof raw.title === 'string' ? raw.title : null,
    body: typeof raw.body === 'string' ? raw.body : raw.body === null ? '' : null,
    state: typeof raw.state === 'string' && raw.state.trim() ? raw.state.trim() : null,
    stateReason: typeof raw.state_reason === 'string' && raw.state_reason.trim()
      ? raw.state_reason.trim()
      : null,
    // GitHub publishes a label as an object with a `name`, and the same field as a
    // bare string on some legacy payloads. Both are read, because a delta that
    // silently saw no labels would report every removal as already satisfied.
    labels: readGithubNamedMembers(raw.labels, 'name', 'membership') ?? Object.freeze([]),
    assignees: readNamedMembers(raw.assignees, 'login'),
    milestoneNumber: metadata.milestoneNumber,
    issueType: metadata.issueType,
    locked: metadata.locked ?? null,
    lockReason: metadata.lockReason ?? null,
  });
}

function observedIssue(observation: GithubTriageObservationV1): GithubIssueReadV1 {
  return Object.freeze({ observation, facts: null, overview: null });
}

/** Shared metadata uses the canonical entity reader for its admitted kind. */
export async function readGithubEntryMetadata(
  localRef: GithubTriageEntryLocalRefV1,
  route: GithubRepositoryRouteV1,
  repositories: GithubRepositoryReaderV1,
  dependencies: GithubGetDependenciesV1,
): Promise<GithubIssueReadV1> {
  return localRef.kindId === 'pull-request'
    ? readGithubPullRequest(localRef, route, repositories, dependencies)
    : readGithubIssue(localRef, route, repositories, dependencies);
}

/**
 * The ONE authoritative read of one issue.
 *
 * `get` consumes its observation; every issue write consumes the same observation
 * AND the typed facts its precondition rests on. A second reader would be a second
 * answer to "what does GitHub currently say about this entry", which is exactly the
 * question a write must not get two answers to.
 */
export async function readGithubIssue(
  localRef: GithubTriageEntryLocalRefV1,
  route: GithubRepositoryRouteV1,
  repositories: GithubRepositoryReaderV1,
  dependencies: GithubGetDependenciesV1,
): Promise<GithubIssueReadV1> {
  const input: GithubGetInputV1 = Object.freeze({ localRef, routingToken: null });
  const url = buildGithubApiUrl([
    'repos',
    route.owner,
    route.name,
    'issues',
    input.localRef.entryId,
  ]);
  let response: GithubApiResponseV1;
  try {
    response = await dependencies.client.requestWithoutFollowingRedirects({ url });
  } catch (error) {
    return observedIssue(unresolved(input.localRef, classifyGithubTransportFailure(error), dependencies.client.requestId));
  }

  if (response.status === 301) {
    // Two different things arrive as `301`. A transfer renumbers the entry, so the
    // successor — not this route — is what a later read or write must address, and no
    // facts travel with it. A rename keeps the entry and moves only its path, so the
    // destination response IS this entry and is projected as present.
    return await followIssueTransfer(input, route, url, response, repositories, dependencies);
  }
  if (response.status === 410) {
    // `410` is the status that actually means deleted, and the confirming repository
    // read is the private proof that this credential could have seen it AND that the
    // path still holds this entry's own repository.
    const confirmation = await confirmRepositoryIdentity(
      repositories,
      route,
      input.localRef.collisionScope,
    );
    if (confirmation === 'confirmed') {
      return observedIssue(Object.freeze({ kind: 'absent', localRef: input.localRef }));
    }
    return observedIssue(unresolved(
      input.localRef,
      confirmation === 'reassigned'
        ? GITHUB_ROUTE_BODY_MISMATCH_FAILURE
        : classifyGithubResponseFailure(response, dependencies.now()),
      dependencies.client.requestId,
    ));
  }
  if (response.status === 404) {
    // Transferred OR deleted into a repository this credential cannot read. The old
    // repository reading `200` says NOTHING about the credential's authority at the
    // transfer destination, so a `404` here is compatible with a live issue — it stays
    // unresolved, and no repository read is issued because none can change the arm. A
    // later scan may supply a new locator; only the validated `301` names a successor.
    return observedIssue(unresolved(
      input.localRef,
      classifyGithubResponseFailure(response, dependencies.now()),
      dependencies.client.requestId,
    ));
  }
  if (!isGithubSuccessStatus(response.status)) {
    return observedIssue(unresolved(
      input.localRef,
      classifyGithubResponseFailure(response, dependencies.now()),
      dependencies.client.requestId,
    ));
  }

  let body: unknown;
  try {
    body = decodeGithubJsonResponse(response);
  } catch (error) {
    return observedIssue(unresolved(input.localRef, classifyGithubTransportFailure(error), dependencies.client.requestId));
  }
  const view = decodeGithubIssueBody(body, route);
  if (view === null || view.kindId !== 'issue') {
    return observedIssue(unresolved(input.localRef, GITHUB_ROUTE_BODY_MISMATCH_FAILURE, dependencies.client.requestId));
  }
  if (view.number !== input.localRef.entryId) {
    return observedIssue(unresolved(input.localRef, GITHUB_ROUTE_BODY_MISMATCH_FAILURE, dependencies.client.requestId));
  }
  const resolved = route === null
    ? (view.repositoryId !== null
      ? Object.freeze({ kind: 'resolved' as const, repositoryId: view.repositoryId })
      : Object.freeze({ kind: 'failed' as const, failure: GITHUB_ROUTE_BODY_MISMATCH_FAILURE }))
    : await readRepositoryId(repositories, route, view.repositoryId);
  if (resolved.kind === 'failed') {
    return observedIssue(unresolved(input.localRef, resolved.failure, dependencies.client.requestId));
  }
  if (buildGithubCollisionScope(resolved.repositoryId) !== input.localRef.collisionScope) {
    // An unrelated occupant of a recreated old path is not transfer evidence.
    return observedIssue(unresolved(input.localRef, GITHUB_ROUTE_BODY_MISMATCH_FAILURE, dependencies.client.requestId));
  }

  return projectIssuePresent(input.localRef, view, resolved.repositoryId, body, dependencies.client.requestId);
}

/**
 * The ONE present projection an issue read produces, from whichever response
 * proved this entry: the direct `200`, or the `200` behind a validated `301`.
 *
 * Both callers have the same evidence at this point — a decoded view whose number
 * and repository identity were validated — so they must publish the same locator,
 * snapshot and facts. A second projection at the redirect path is how the two
 * would drift.
 */
function projectIssuePresent(
  localRef: GithubTriageEntryLocalRefV1,
  view: GithubRawEntityViewV1,
  repositoryId: string,
  body: unknown,
  requestId?: string,
): GithubIssueReadV1 {
  const projection = projectGithubEntry(view, repositoryId);
  if (projection === null) {
    return observedIssue(unresolved(localRef, GITHUB_ROUTE_BODY_MISMATCH_FAILURE, requestId));
  }
  const record = isRecord(body) ? body : {};
  const facts = readGithubIssueFacts(record);
  const labels = readGithubNamedMembers(record.labels, 'name', 'exact');
  const assignees = readGithubNamedMembers(record.assignees, 'login', 'exact');
  return Object.freeze({
    observation: Object.freeze({
      kind: 'present' as const,
      localRef: projection.localRef,
      locator: projection.locator,
      snapshot: projection.snapshot,
      viewer: Object.freeze({ involvement: Object.freeze([]) }),
      taskFields: {
        ...(facts.title === null ? {} : { title: facts.title }),
        ...(facts.body === null ? {} : { body: facts.body }),
        ...(labels === null ? {} : { labelIds: [...labels] }),
        ...(assignees === null ? {} : { assigneeIds: [...assignees] }),
      },
    }),
    facts,
    overview: projectGithubIssueOverview(record),
  });
}

async function followIssueTransfer(
  input: GithubGetInputV1,
  route: GithubRepositoryRouteV1,
  requestedUrl: string,
  response: GithubApiResponseV1,
  repositories: GithubRepositoryReaderV1,
  dependencies: GithubGetDependenciesV1,
): Promise<GithubIssueReadV1> {
  const mismatch = (): GithubIssueReadV1 => observedIssue(
    unresolved(input.localRef, GITHUB_ROUTE_BODY_MISMATCH_FAILURE, dependencies.client.requestId),
  );
  const destination = validateGithubEntryRedirect({
    collection: 'issues',
    location: readTriageResponseHeaderV1(response.headers, 'location'),
    requestedUrl,
    requestedRoute: route,
    requestedNumber: input.localRef.entryId,
  });
  if (destination === null) return mismatch();

  // Followed exactly ONCE, through the ordinary client: a second redirect is refused by
  // that client's `redirect: 'error'` rather than chased.
  let destinationResponse: GithubApiResponseV1;
  try {
    destinationResponse = await dependencies.client.request({ url: destination.url });
  } catch (error) {
    return observedIssue(unresolved(input.localRef, classifyGithubTransportFailure(error), dependencies.client.requestId));
  }
  if (!isGithubSuccessStatus(destinationResponse.status)) {
    return observedIssue(unresolved(
      input.localRef,
      classifyGithubResponseFailure(destinationResponse, dependencies.now()),
      dependencies.client.requestId,
    ));
  }

  let destinationBody: unknown;
  try {
    destinationBody = decodeGithubJsonResponse(destinationResponse);
  } catch (error) {
    return observedIssue(unresolved(input.localRef, classifyGithubTransportFailure(error), dependencies.client.requestId));
  }
  const destinationView = decodeGithubIssueBody(destinationBody, destination.route);
  if (destinationView === null || destinationView.kindId !== 'issue') return mismatch();
  // Compared against the DESTINATION route's own number — never the old issue number,
  // because a transfer may renumber.
  if (destinationView.number !== destination.number) return mismatch();

  // The destination body's own repository is the locator, and whatever the redirect
  // asserted about it has to agree: a named destination names an `owner/name`, and the
  // numeric destination names a repository id. Either disagreeing is the same
  // `route-body-mismatch` a bare `200` scope mismatch is.
  const destinationRoute: GithubRepositoryRouteV1 = Object.freeze({
    owner: destinationView.owner,
    name: destinationView.name,
  });
  if (destination.route !== null
    && (destination.route.owner.toLowerCase() !== destinationRoute.owner.toLowerCase()
      || destination.route.name.toLowerCase() !== destinationRoute.name.toLowerCase())) {
    return mismatch();
  }
  const resolved = await readRepositoryId(
    repositories,
    destinationRoute,
    destinationView.repositoryId,
  );
  if (resolved.kind === 'failed') return observedIssue(unresolved(input.localRef, resolved.failure, dependencies.client.requestId));
  if (destination.repositoryId !== null && destination.repositoryId !== resolved.repositoryId) {
    return mismatch();
  }

  const successor = buildGithubEntryLocalRef({
    kindId: 'issue',
    repositoryId: resolved.repositoryId,
    nativeItemId: destination.number,
  });
  if (successor === null) return mismatch();

  // §3.4a: a redirect that lands on the SAME entry is a repository rename, so the
  // answer is this entry at a refreshed locator. `merged` naming an entry as its own
  // successor is not recovery — presence folding treats merged as unresolved, so the
  // row would stay stuck at a path that no longer exists.
  if (successor.collisionScope === input.localRef.collisionScope
    && successor.entryId === input.localRef.entryId) {
    return projectIssuePresent(
      input.localRef,
      destinationView,
      resolved.repositoryId,
      destinationBody,
      dependencies.client.requestId,
    );
  }

  return observedIssue(Object.freeze({ kind: 'merged', localRef: input.localRef, successor }));
}

function readAdditionsDeletions(
  raw: Readonly<Record<string, unknown>>,
): Readonly<{ additions: number; deletions: number }> | null {
  const additions = raw.additions;
  const deletions = raw.deletions;
  if (typeof additions !== 'number' || !Number.isSafeInteger(additions)) return null;
  if (typeof deletions !== 'number' || !Number.isSafeInteger(deletions)) return null;
  return Object.freeze({ additions, deletions });
}
