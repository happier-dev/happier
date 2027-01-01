import { tryReadGithubPositiveDecimal } from '../observations/githubProviderContracts.js';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { GithubTriageInvocationContext, GithubTriageObservationContext } from './invocation.js';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { isExternalActionResultWithinResponseEnvelopeLimitV1, type PluginActionReadObserver } from '@happier-dev/plugin-sdk/actions';
import {
  MAX_TRIAGE_TEXT_UTF8_BYTES_V1,
  projectTriageDisplayTextV1,
  TriageSourceCredentialInputsV1,
  TriagePullRequestStatusResultV1Schema,
  type TriagePullRequestStatusResultV1,
  type TriagePullRequestStatusV1,
  type TriageEntryStateV1,
  type TriageSourceFailureV1,
  type TriageConfiguredSourceCredentialInstanceV1,
} from '@happier-dev/triage-protocol/v1';
import {
  fitActionResultPageV1,
  fitActionResultSequenceV1,
} from '@happier-dev/triage-sources/projection/actionResultSequence';
import { hasExplicitMergeMessage } from '@happier-dev/triage-sources/runtime';

import { admitGithubDetailInvocation, admitGithubEntryInvocation, type GithubAdmittedInvocationV1 } from './admission.js';
import {
  GithubCapabilitiesInputV1Schema,
  GithubChangedFilesInputV1Schema,
  GithubChecksInputV1Schema,
  GithubFeedbackInputV1Schema,
  GithubOverviewActionInputV1Schema,
  GithubTimelineInputV1Schema,
  type GithubChangedFilesResultV1,
  type GithubCapabilitiesResultV1,
  type GithubChecksResultV1,
  type GithubFeedbackResultV1,
  type GithubOverviewActionResultV1,
  type GithubOverviewResultV1,
  type GithubTimelineResultV1,
} from './detail/contracts.js';
import type { GithubPullRequestOverviewV1 } from './detail/overview.js';
import { fitGithubPropertyChoices, githubPropertyChoicesEnvelopeFallback, readGithubPropertyChoices } from './detail/propertyChoices.js';
import { projectGithubRepositoryCapabilities } from './capabilities.js';
import {
  readGithubFeedbackConnection,
  type GithubFeedbackCommentV1,
} from './feedback.js';
import { buildGithubCollisionScope, readGithubRepositoryIdFromCollisionScope } from './identity.js';
import {
  decodeGithubDetailContinuation,
  encodeGithubDetailContinuation,
} from './detail/continuation.js';
import { fitGithubChangedFilesPage } from './detail/fitChangedFiles.js';
import {
  GITHUB_DETAIL_BOUNDS_V1,
  projectGithubCheckRows,
  projectGithubChangedFileRows,
  projectGithubDetailIdentifierV1,
  projectGithubDetailWebUrlV1,
} from './detail/projection.js';
import {
  readGithubChangedFilesPage,
  readGithubPullRequestComparison,
  verifyGithubPullRequestComparisonMembership,
  readGithubPullRequestComparisonEndpoints,
  readGithubPullRequestComparisonBeforeOid,
  readGithubTimelinePage,
  type GithubDetailPageV1,
} from './detail/reads.js';
import { toTriageFailure, toTriageFacts } from './mapping/protocol.js';
import { readGithubIssue, readGithubPullRequest, type GithubPullRequestReadV1 } from './get.js';
import { mapGithubMergeability } from './mapping/state.js';
import { GITHUB_COMPARE_FILE_CEILING_V1 } from './detail/routes.js';
import { createGithubRepositoryReader } from './repositories.js';
import { readGithubPullRequestChecks } from './checks.js';
import { readGithubCheckOutcomeV1, readGithubMergeCheckOutcomeV1 } from './checkOutcome.js';
import { buildGithubStateRowFactsV1 } from './mapping/facts.js';
import { readLatestGithubReviewsV1 } from './mapping/reviews.js';
import { classifyGithubTransportFailure, classifyGithubResponseFailure, GITHUB_ROUTE_BODY_MISMATCH_FAILURE } from './errors.js';
import { buildGithubApiUrl, buildGithubRepositoryKey, parseGithubRoutingToken } from './locator.js';
import { decodeGithubJsonResponse } from '../observations/githubApiClient.js';
import { withGithubReadCadence } from '../observations/githubChannelPollCadence.js';
import { getGithubConditionalChecksCache } from '../observations/githubConditionalRead.js';
import { readValidatedGithubFollowUpPage } from './scan/link.js';
import { GITHUB_MAX_PAGE_SIZE_V1 } from './types.js';
import { resolveGithubTriageInstance } from './operations.js';
import { GITHUB_CONNECTED_ACCOUNT_PURPOSE } from '../observations/githubProviderContracts.js';
import { buildGithubPullRequestOperationsV1 } from './pullRequestOperations.js';
import { projectGithubPullRequestFixResolution } from './pullRequestFixResolution.js';
import { readGithubDefaultMergeMessage } from './mutations/mergeMessage.js';

/**
 * The seven bound source-native detail operations.
 *
 * Each is the whole vertical for one Action invocation: it validates the
 * published input, admits the configured instance through the SAME rule `scan`
 * and `get` use, resolves the route from current source evidence, materializes
 * that exact account inside one request closure, and shapes the result into the
 * published contract. It owns no registry, no cache, no second route authority,
 * and it writes no configured state.
 *
 * The detail body invokes these; it never holds a credential, constructs a URL,
 * or sees a raw provider body. What crosses back is only what the boundary
 * projector copied.
 *
 * Every failure is a STATED outcome rather than an empty result. A timeline
 * refused for permission, a changed-file walk stopped at GitHub's documented
 * ceiling, and a pull request with no changed files at all are three different
 * answers, and each panel is given the one that is true.
 */

const INVALID_INPUT_FAILURE: TriageSourceFailureV1 = Object.freeze({
  class: 'unsupportedContract',
  code: 'github_detail_input_invalid',
});

const CONTINUATION_UNREADABLE_FAILURE: TriageSourceFailureV1 = Object.freeze({
  class: 'unsupportedContract',
  code: 'github_detail_continuation_unreadable',
});

/**
 * Resolves the page one paged detail read starts from.
 *
 * A continuation this source did not mint, or one minted under a different page
 * geometry, is refused rather than reinterpreted: resuming at a page number that
 * names different rows would silently skip or repeat part of the collection.
 */
function resolvePage(
  continuation: string | undefined,
  limit: number,
): Readonly<{ ok: true; page: number }> | Readonly<{ ok: false }> {
  if (continuation === undefined) return Object.freeze({ ok: true as const, page: 1 });
  const frontier = decodeGithubDetailContinuation(continuation);
  if (frontier === null || frontier.perPage !== limit) {
    return Object.freeze({ ok: false as const });
  }
  return Object.freeze({ ok: true as const, page: frontier.page });
}

function mintContinuation(nextPage: number | null, perPage: number): string | null {
  return nextPage === null
    ? null
    : encodeGithubDetailContinuation({ v: 1, page: nextPage, perPage });
}

type PagedShape<TRow> = Readonly<{
  rows: readonly TRow[];
  omittedRowCount: number;
  projectionTruncated: boolean;
  incomplete?: 'ceiling' | 'pagination';
  continuation?: string;
}>;

/** Shapes one settled page into the members every paged plane result shares. */
function shapePage<TRow>(
  page: GithubDetailPageV1<TRow>,
  perPage: number,
): PagedShape<TRow> {
  const continuation = mintContinuation(page.nextPage, perPage);
  // A next page this source cannot mint a token for ends the walk, and saying so
  // is the point: a silently dropped position reads as a finished collection.
  const incomplete = page.incomplete
    ?? (page.nextPage !== null && continuation === null ? 'pagination' : null);
  return Object.freeze({
    rows: page.rows,
    omittedRowCount: page.omittedRowCount,
    projectionTruncated: page.projectionTruncated,
    ...(incomplete === null ? {} : { incomplete }),
    ...(continuation === null ? {} : { continuation }),
  });
}

function unavailable(failure: TriageSourceFailureV1): Readonly<{
  kind: 'unavailable';
  failure: TriageSourceFailureV1;
}> {
  return Object.freeze({ kind: 'unavailable' as const, failure });
}

export async function readGithubCapabilities(
  input: unknown,
  context: GithubTriageInvocationContext,
): Promise<GithubCapabilitiesResultV1> {
  const parsed = GithubCapabilitiesInputV1Schema.safeParse(input);
  if (!parsed.success) return unavailable(INVALID_INPUT_FAILURE);
  const request = parsed.data;
  const admitted = await admitGithubDetailInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    admissibleKinds: ['pull-request', 'issue'],
  }, context);
  if (!admitted.ok) return unavailable(admitted.failure);
  return Object.freeze({
    kind: 'capabilities' as const,
    ...projectGithubRepositoryCapabilities(admitted.repository, admitted.kindId),
  });
}

/* -------------------------------------------------------------------- overview */

const ENTRY_ABSENT_FAILURE: TriageSourceFailureV1 = Object.freeze({
  class: 'unknown',
  code: 'github_entry_absent',
});

const ENTRY_NOT_OBSERVED_FAILURE: TriageSourceFailureV1 = Object.freeze({
  class: 'unknown',
  code: 'github_entry_not_observed',
});

const POSITIVE_DECIMAL_PATTERN = /^[1-9]\d*$/u;

type GithubChecksSurface = Awaited<ReturnType<typeof readGithubPullRequestChecks>>;

type PrefetchedChecksOutcome =
  | Readonly<{ ok: true; value: GithubChecksSurface }>
  | Readonly<{ ok: false; error: unknown; failure: TriageSourceFailureV1 }>;

type PrefetchedPullRequestChecksHandle = Readonly<{
  pullRequestNumber: number;
  promise: Promise<PrefetchedChecksOutcome>;
  cancel: () => void;
}>;

function parsePullRequestNumber(entryId: string): number | null {
  if (!POSITIVE_DECIMAL_PATTERN.test(entryId)) return null;
  const parsed = Number(entryId);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

/**
 * Starts the GraphQL checks rollup in parallel with `readGithubPullRequest` when
 * the PR number is known and the read has no conditional cache. Cache-enabled reads
 * collect their REST witnesses before reading GraphQL.
 * A child AbortController cancels the in-flight GraphQL read immediately if the
 * authoritative REST PR read fails or is absent.
 */
function startPrefetchedPullRequestChecks(
  admitted: AdmittedStatusEntry,
  options: Readonly<{ includeStatus?: boolean; includeOutput?: boolean }>,
): PrefetchedPullRequestChecksHandle | undefined {
  if (getGithubConditionalChecksCache(admitted.client) !== undefined) return undefined;
  const pullRequestNumber = parsePullRequestNumber(admitted.localRef.entryId);
  if (pullRequestNumber === null) return undefined;
  const repositoryId = readGithubRepositoryIdFromCollisionScope(admitted.localRef.collisionScope);
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(admitted.signal.reason);
  if (admitted.signal.aborted) controller.abort(admitted.signal.reason);
  else admitted.signal.addEventListener('abort', onParentAbort, { once: true });
  const dispose = () => admitted.signal.removeEventListener('abort', onParentAbort);
  const cancel = () => {
    dispose();
    if (!controller.signal.aborted) controller.abort();
  };
  const promise: Promise<PrefetchedChecksOutcome> = readGithubPullRequestChecks({
    route: admitted.route,
    repositoryId,
    includeStatus: options.includeStatus === true,
    includeOutput: options.includeOutput === true,
    observation: { pullRequestNumber, selection: 'all' },
  }, { client: admitted.client, now: Date.now, signal: controller.signal }).then(
    (value) => { dispose(); return { ok: true as const, value }; },
    (error: unknown) => { dispose(); return { ok: false as const, error, failure: toTriageFailure(classifyGithubTransportFailure(error)) }; },
  );
  return { pullRequestNumber, promise, cancel };
}

function projectSupersededGithubChecksSurface(
  surface: GithubChecksSurface,
  expectedHeadSha: string,
): GithubChecksSurface {
  const currentHeadSha = surface.observation?.currentHeadSha ?? null;
  const failure = surface.checkRunsFailure;
  return Object.freeze({
    state: 'unknown' as const,
    observations: Object.freeze([]),
    failingCount: null,
    runningCount: null,
    passingCount: null,
    checkRunsFailure: failure,
    commitStatusFailure: null,
    rowState: null,
    reviewDecision: null,
    ...(surface.observation === undefined ? {} : {
      observation: Object.freeze({
        ...surface.observation,
        headSha: expectedHeadSha,
        currentHeadSha,
        state: 'superseded' as const,
        complete: false,
        passed: false,
        ...(failure ? { failure } : {}),
      }),
    }),
  });
}

async function resolveOverlappedPullRequestChecks(
  admitted: AdmittedStatusEntry,
  read: GithubPullRequestReadV1,
  headRevision: string,
  pullRequestNumber: number,
  prefetchedChecks: PrefetchedPullRequestChecksHandle | undefined,
  options: Readonly<{
    repositoryId: string | null;
    includeStatus?: boolean;
    includeOutput?: boolean;
    dependencies: Readonly<{ client: AdmittedStatusEntry['client']; now: () => number; signal: AbortSignal }>;
  }>,
): Promise<PrefetchedChecksOutcome> {
  const currentRoute = read.observation.kind === 'present'
    ? parseGithubRoutingToken(read.observation.locator.routingToken) ?? admitted.route
    : admitted.route;
  const sameRoute = currentRoute.owner.toLowerCase() === admitted.route.owner.toLowerCase()
    && currentRoute.name.toLowerCase() === admitted.route.name.toLowerCase();
  const canUsePrefetch = prefetchedChecks !== undefined
    && sameRoute
    && prefetchedChecks.pullRequestNumber === pullRequestNumber;
  if (canUsePrefetch) {
    const outcome = await prefetchedChecks.promise;
    if (!outcome.ok) return outcome;
    const rawSurface = outcome.value;
    const currentHeadSha = rawSurface.observation?.currentHeadSha ?? null;
    if (currentHeadSha !== null && currentHeadSha !== headRevision) {
      return { ok: true as const, value: projectSupersededGithubChecksSurface(rawSurface, headRevision) };
    }
    return { ok: true as const, value: rawSurface };
  }
  prefetchedChecks?.cancel();
  try {
    const value = await readGithubPullRequestChecks({
      route: admitted.route,
      headSha: headRevision,
      repositoryId: options.repositoryId,
      includeStatus: options.includeStatus === true,
      includeOutput: options.includeOutput === true,
      observation: { pullRequestNumber, selection: 'all' },
    }, options.dependencies);
    return { ok: true as const, value };
  } catch (error) {
    return { ok: false as const, error, failure: toTriageFailure(classifyGithubTransportFailure(error)) };
  }
}

/** One exact entity read. A running PR rollup carries the cadence for its mounted reader. */
export async function readGithubOverview(
  input: unknown,
  context: GithubTriageInvocationContext,
): Promise<GithubOverviewActionResultV1> {
  const parsed = GithubOverviewActionInputV1Schema.safeParse(input);
  if (!parsed.success) return unavailable(INVALID_INPUT_FAILURE);
  if ('prepareMergeMessage' in parsed.data) {
    const request = parsed.data;
    if (request.stripAgentCoAuthorTrailers !== true || request.preparedMessage !== undefined || request.commitMessagePreview !== undefined
      || hasExplicitMergeMessage(request)) return unavailable(INVALID_INPUT_FAILURE);
    const admitted = await admitGithubEntryInvocation({ ...request, admissibleKinds: ['pull-request'] }, context);
    if (!admitted.ok) return unavailable(admitted.failure);
    const result = await readGithubDefaultMergeMessage({ route: admitted.route, localRef: admitted.localRef,
      headRevision: request.headRevision, mergeMethod: request.mergeMethod,
    }, { client: admitted.client, signal: admitted.signal, now: Date.now });
    return result.kind === 'headAdvanced' ? unavailable({ class: 'unknown', code: 'head_advanced' }) : result;
  }
  const request = parsed.data;
  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    admissibleKinds: ['pull-request', 'issue'],
  }, context);
  if (!admitted.ok) return unavailable(admitted.failure);

  const readDependencies = (client: typeof admitted.client) => Object.freeze({
    client,
    now: Date.now,
    signal: admitted.signal,
    repositories: createGithubRepositoryReader({ client, now: Date.now }),
  });
  // The GraphQL rollup is a fresh read. Reuse its response hints without adding REST witness requests.
  if (admitted.kindId === 'pull-request') return withGithubReadCadence(admitted.client, Date.now(), undefined, async (client, refreshAfterMs) => {
    const pullRequest = { ...admitted, client };
    const dependencies = readDependencies(client);
    const propertyChoicesRead = request.includePropertyChoices === true
      ? readGithubPropertyChoices({ route: admitted.route,
        repositoryId: readGithubRepositoryIdFromCollisionScope(admitted.localRef.collisionScope) }, client)
      : undefined;
    propertyChoicesRead?.catch(() => undefined);
    const pullRequestRead = readGithubPullRequest(
      admitted.localRef,
      admitted.route,
      dependencies.repositories,
      dependencies,
    );
    const prefetchedChecks = startPrefetchedPullRequestChecks(pullRequest, {
      includeStatus: true,
      includeOutput: true,
    });
    let read: GithubPullRequestReadV1;
    try {
      read = await pullRequestRead;
    } catch (error) {
      prefetchedChecks?.cancel();
      throw error;
    }
    if (read.observation.kind === 'unresolved') {
      prefetchedChecks?.cancel();
      return unavailable(toTriageFailure(read.observation.failure));
    }
    if (read.observation.kind === 'absent') {
      prefetchedChecks?.cancel();
      return unavailable(ENTRY_ABSENT_FAILURE);
    }
    if (read.observation.kind !== 'present' || read.overview === null) {
      prefetchedChecks?.cancel();
      return unavailable(ENTRY_NOT_OBSERVED_FAILURE);
    }
    const overview = read.overview;
    const projectOverview = (status: TriagePullRequestStatusV1,
      capabilities?: Extract<GithubCapabilitiesResultV1, { kind: 'capabilities' }>,
      surface?: Awaited<ReturnType<typeof readGithubPullRequestChecks>> | null): Extract<GithubOverviewResultV1, { kind: 'overview'; kindId: 'pull-request' }> => {
      const checks = status.checks;
      const required = checks?.rows.filter((row) => row.required === true) ?? [];
      const superseded = status.branch?.headRevision !== undefined
        && read.facts?.headRevision !== status.branch.headRevision;
      const countsKnown = checks !== null && checks.state === 'complete' && !checks.incomplete
        && checks.rows.every((row) => typeof row.required === 'boolean');
      const requiredState: NonNullable<GithubPullRequestOverviewV1['requiredChecks']>['state'] = superseded ? 'superseded' : checks?.state === 'none' ? 'none' : !countsKnown ? 'unknown'
        : required.length === 0 ? 'none' : required.some((row) => row.state === 'unknown') ? 'unknown'
          : required.some((row) => row.state === 'failed') ? 'failed' : required.some((row) => row.state === 'pending') ? 'pending'
            : required.every((row) => row.state === 'passed') ? 'passed' : 'neutral';
      const decision = status.review?.decision;
      // The detail's one checks answer: the same rollup read this status came from, with
      // exactly the rows the fitted status carries, so the envelope measures them once.
      const statusHead = read.facts?.headRevision;
      const includedChecks = new Set(checks?.rows.map((row) => row.id));
      const checkObservations = surface?.observations.filter((observation) =>
        includedChecks.has(projectGithubDetailIdentifierV1(observation.key)?.value ?? '')) ?? [];
      const projectedChecks = surface === undefined || surface === null || statusHead === null || statusHead === undefined ? null
        : projectGithubCheckRows(checkObservations, GITHUB_DETAIL_BOUNDS_V1);
      const checksView = projectedChecks === null || surface === undefined || surface === null || !statusHead ? undefined
        : projectGithubChecksView(surface, statusHead, projectedChecks.rows,
          projectedChecks.omittedRowCount + surface.observations.length - checkObservations.length,
          projectedChecks.projectionTruncated || checkObservations.length < surface.observations.length);
      return Object.freeze({
        kind: 'overview' as const,
        kindId: 'pull-request' as const,
        observedAtMs: status.observedAtMs,
        ...overview,
        ...(propertyChoicesRead === undefined ? {} : { propertyChoices: githubPropertyChoicesEnvelopeFallback() }),
        ...(surface?.nativePullRequest?.viewerSubscription === undefined ? {}
          : { viewerSubscription: surface.nativePullRequest.viewerSubscription }),
        pullRequestStatus: status,
        ...(capabilities === undefined ? {} : { capabilities }),
        ...(checksView === undefined ? {} : { checks: checksView }),
        ...(read.facts?.pullRequestId ? { pullRequestId: read.facts.pullRequestId } : {}),
        requiredChecks: {
          state: requiredState,
          failingCount: countsKnown && required.length > 0 ? required.filter((row) => row.state === 'failed').length : null,
          pendingCount: countsKnown && required.length > 0 ? required.filter((row) => row.state === 'pending').length : null,
        },
        reviewDecision: decision === 'changesRequested' ? 'changes-requested'
          : decision === 'reviewRequired' ? 'review-required' : decision ?? null,
      });
    };
    // One fitting walk measures the real outer response, including its exact
    // Markdown. Its required subset still comes from provider-labelled rows.
    const [acquired, propertyChoices] = await Promise.all([
      readGithubPullRequestStatusEvidenceForAdmittedEntry(pullRequest, read, {
        instance: request.instance,
        includeBranchRules: request.includeBranchRules === true, includeCheckOutput: true, projectEnvelope: projectOverview,
        readRefreshAfterMs: (_state, checks) => {
          const running = checks !== null && (checks.runningCount === null
            ? checks.observations.some(row => readGithubCheckOutcomeV1(row) === 'pending')
            : checks.runningCount > 0);
          return running ? refreshAfterMs() : undefined;
        },
        prefetchedChecks,
      }),
      propertyChoicesRead,
    ]);
    if (acquired.status.kind === 'unavailable') return acquired.status;
    const result = projectOverview(acquired.status, acquired.capabilities, acquired.surface);
    return propertyChoices === undefined ? result : fitGithubPropertyChoices(result, propertyChoices);
  });

  const dependencies = readDependencies(admitted.client);
  const read = await readGithubIssue(
    admitted.localRef,
    admitted.route,
    dependencies.repositories,
    dependencies,
  );
  if (read.observation.kind === 'unresolved') {
    return unavailable(toTriageFailure(read.observation.failure));
  }
  if (read.observation.kind === 'absent') return unavailable(ENTRY_ABSENT_FAILURE);
  if (read.observation.kind !== 'present' || read.overview === null) {
    return unavailable(ENTRY_NOT_OBSERVED_FAILURE);
  }
  return Object.freeze({
    kind: 'overview' as const,
    kindId: 'issue' as const,
    observedAtMs: Date.now(),
    ...read.overview,
  });
}

/* ------------------------------------------------------------------- timeline */

/** One bounded page of the event timeline of a pull request or an issue. */
export async function listGithubTimeline(
  input: unknown,
  context: GithubTriageInvocationContext,
): Promise<GithubTimelineResultV1> {
  const parsed = GithubTimelineInputV1Schema.safeParse(input);
  if (!parsed.success) return unavailable(INVALID_INPUT_FAILURE);
  const request = parsed.data;
  const position = resolvePage(request.continuation, request.limit);
  if (!position.ok) return unavailable(CONTINUATION_UNREADABLE_FAILURE);

  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    admissibleKinds: ['pull-request', 'issue'],
  }, context);
  if (!admitted.ok) return unavailable(admitted.failure);
  const expectedRepositoryId = readGithubRepositoryIdFromCollisionScope(admitted.localRef.collisionScope);
  if (expectedRepositoryId === null) return unavailable(INVALID_INPUT_FAILURE);

  // Overlap repository-identity verification with the timeline page read.
  // Any repository failure or repositoryId mismatch discards the page before returning.
  const dependencies = { client: admitted.client, now: Date.now };
  const [repoRead, page] = await Promise.all([
    createGithubRepositoryReader(dependencies).read(admitted.route),
    readGithubTimelinePage({
      route: admitted.route,
      repositoryId: expectedRepositoryId,
      entryNumber: admitted.entryNumber,
      perPage: request.limit,
      page: position.page,
    }, dependencies),
  ]);
  if (repoRead.kind !== 'readable') return unavailable(toTriageFailure(repoRead.failure));
  if (buildGithubCollisionScope(repoRead.repositoryId) !== admitted.localRef.collisionScope) {
    return unavailable(GITHUB_ROUTE_BODY_MISMATCH_FAILURE);
  }
  if (!page.ok) return unavailable(toTriageFailure(page.failure));

  return Object.freeze({
    kind: 'timeline' as const,
    ...shapePage(page.value, request.limit),
  });
}

/* -------------------------------------------------------------- changed files */

/** One bounded page of the changed files of a pull request. */
export async function listGithubChangedFiles(
  input: unknown,
  context: GithubTriageInvocationContext,
): Promise<GithubChangedFilesResultV1> {
  const parsed = GithubChangedFilesInputV1Schema.safeParse(input);
  if (!parsed.success) return unavailable(INVALID_INPUT_FAILURE);
  const request = parsed.data;
  if (request.filePath !== undefined && request.comparison !== undefined) return unavailable(INVALID_INPUT_FAILURE);
  if (request.comparison !== undefined && request.comparison !== true && request.continuation !== undefined) return unavailable(CONTINUATION_UNREADABLE_FAILURE);
  const position = resolvePage(request.continuation, request.limit);
  if (!position.ok) return unavailable(CONTINUATION_UNREADABLE_FAILURE);

  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    // An issue has no changed files, and answering with an empty page would be a
    // different claim from "this plane does not apply to this kind".
    admissibleKinds: ['pull-request'],
  }, context);
  if (!admitted.ok) return unavailable(admitted.failure);
  const expectedRepositoryId = readGithubRepositoryIdFromCollisionScope(admitted.localRef.collisionScope);
  if (expectedRepositoryId === null) return unavailable(INVALID_INPUT_FAILURE);

  const frontier = request.continuation === undefined ? null : decodeGithubDetailContinuation(request.continuation);
  if (request.comparison !== true && frontier?.comparison !== undefined) return unavailable(CONTINUATION_UNREADABLE_FAILURE);
  const dependencies = { client: admitted.client, now: Date.now };
  const endpointInput = { route: admitted.route, entryNumber: admitted.entryNumber, repositoryId: expectedRepositoryId };
  const binding = JSON.stringify([request.instance.instance, request.instance.binding, admitted.localRef, admitted.route]);
  const previous = frontier?.comparison;
  if (request.comparison === true && request.continuation !== undefined && (previous === undefined || previous.binding !== binding)) return unavailable(CONTINUATION_UNREADABLE_FAILURE);
  // This route has passed Account/repository admission; the metadata read proves
  // its PR number and repository id. Caller display fields are never this fact.
  const repository = buildGithubRepositoryKey(admitted.route);
  const number = Number(admitted.entryNumber);
  if (request.comparison !== undefined && (repository === null || !Number.isSafeInteger(number) || number < 1)) return unavailable(INVALID_INPUT_FAILURE);
  const pinnedComparison = typeof request.comparison === 'object' ? request.comparison : null;
  // Overlap the immutable pinned comparison read with PR metadata so pinned captures avoid
  // an extra serial GitHub round-trip; PR/membership failures discard the preloaded page.
  const [captured, preloadedPinnedComparison] = await Promise.all([
    request.comparison !== undefined
      ? readGithubPullRequestComparisonEndpoints(endpointInput, dependencies)
      : null,
    pinnedComparison !== null
      ? readGithubPullRequestComparison({ route: admitted.route, ...pinnedComparison }, dependencies)
      : null,
  ]);
  if (captured !== null && !captured.ok) return unavailable(toTriageFailure(captured.failure));
  // The reader's repository ID is an internal identity witness. Only comparison evidence crosses the Action boundary.
  const capturedEvidence = captured?.ok ? {
    baseOid: captured.value.baseOid, headOid: captured.value.headOid, totalFileCount: captured.value.totalFileCount,
    title: captured.value.title, ...(captured.value.url === undefined ? {} : { url: captured.value.url }),
  } : null;
  const locator = Object.freeze({ providerId: 'github' as const, repository: repository ?? '', number });
  if (captured?.ok && pinnedComparison !== null) {
    const pinned = pinnedComparison;
    const membership = await verifyGithubPullRequestComparisonMembership({
      route: admitted.route,
      base: { pinned: pinned.baseOid, current: captured.value.baseOid },
      head: { pinned: pinned.headOid, current: captured.value.headOid },
    }, dependencies);
    if (!membership.ok) return unavailable(toTriageFailure(membership.failure));
    if (!membership.value) return unavailable({ class: 'unsupportedContract', code: 'github_comparison_membership_mismatch' });
    const comparison = preloadedPinnedComparison!;
    if (!comparison.ok) return unavailable(toTriageFailure(comparison.failure));
    const { beforeOid, files } = comparison.value;
    if (!Array.isArray(files)) return unavailable({ class: 'unsupportedContract', code: 'github_comparison_files_unavailable' });
    const page = projectGithubChangedFileRows(files, GITHUB_DETAIL_BOUNDS_V1, true, GITHUB_COMPARE_FILE_CEILING_V1);
    // Compare returns at most 300 files. A full provider page cannot attest that no files were omitted.
    const providerLimitReached = files.length >= GITHUB_COMPARE_FILE_CEILING_V1;
    const reasons = [
      ...(providerLimitReached ? ['provider_file_limit'] : []),
      ...(page.omittedRowCount || page.projectionTruncated ? ['omitted_rows'] : []),
    ];
    return fitGithubChangedFilesPage({
      kind: 'changedFiles', ...page,
      comparison: { ...pinned, beforeOid, locator, title: captured.value.title,
        ...(captured.value.url === undefined ? {} : { url: captured.value.url }),
        totalFileCount: files.length, enumeratedFileCount: files.length, freshness: 'current',
        inventory: reasons.length === 0 ? 'complete' : 'incomplete',
        content: page.rows.every(row => row.evidence?.state === 'available') ? 'complete' : 'incomplete',
        reasons,
      },
    }, request.limit);
  }
  if (captured?.ok && request.comparison === 'head') {
    return Object.freeze({ kind: 'pullRequestHead', locator, headOid: captured.value.headOid });
  }
  if (capturedEvidence && previous !== undefined && (previous.baseOid !== capturedEvidence.baseOid || previous.headOid !== capturedEvidence.headOid || previous.totalFileCount !== capturedEvidence.totalFileCount)) {
    return Object.freeze({ kind: 'changedFiles', rows: Object.freeze([]), omittedRowCount: 0, projectionTruncated: false,
      comparison: Object.freeze({ ...capturedEvidence, locator, beforeOid: previous.beforeOid, baseOid: previous.baseOid, headOid: previous.headOid, totalFileCount: previous.totalFileCount,
        enumeratedFileCount: previous.enumeratedFileCount, freshness: 'stale', inventory: 'incomplete', content: previous.contentIncomplete ? 'incomplete' : 'complete', reasons: Object.freeze(['source_changed']) }),
    });
  }

  // Overlap repository-identity verification with the changed-files page read
  // when comparison did not already verify repositoryId via GET /pulls/{n}.
  // Any repositoryId mismatch discards the page before returning.
  const [repoRead, before, page] = await Promise.all([
    request.comparison === true
      ? null
      : createGithubRepositoryReader({ client: admitted.client, now: Date.now }).read(admitted.route),
    captured?.ok
      ? previous !== undefined ? { ok: true as const, value: previous.beforeOid }
        : readGithubPullRequestComparisonBeforeOid({ route: admitted.route, ...captured.value }, dependencies)
      : null,
    readGithubChangedFilesPage({
      route: admitted.route,
      repositoryId: expectedRepositoryId,
      entryNumber: admitted.entryNumber,
      perPage: request.limit,
      page: position.page,
      ...(request.comparison === true ? { comparison: true as const } : {}),
      ...(request.filePath === undefined ? {} : { filePath: request.filePath }),
    }, dependencies),
  ]);
  if (repoRead !== null) {
    if (repoRead.kind !== 'readable') return unavailable(toTriageFailure(repoRead.failure));
    if (buildGithubCollisionScope(repoRead.repositoryId) !== admitted.localRef.collisionScope) {
      return unavailable(GITHUB_ROUTE_BODY_MISMATCH_FAILURE);
    }
  }
  if (before !== null && !before.ok) return unavailable(toTriageFailure(before.failure));
  const endpoints = capturedEvidence && before?.ok ? { ...capturedEvidence, beforeOid: before.value } : null;

  if (!page.ok) {
    if (endpoints) return Object.freeze({ kind: 'changedFiles', rows: Object.freeze([]), omittedRowCount: 0, projectionTruncated: false,
      comparison: Object.freeze({ ...endpoints, locator, enumeratedFileCount: previous?.enumeratedFileCount ?? 0,
        freshness: 'unverified', inventory: 'incomplete', content: 'incomplete', reasons: Object.freeze(['page_failed']), failure: toTriageFailure(page.failure) }),
    });
    return unavailable(toTriageFailure(page.failure));
  }

  if (request.filePath !== undefined) {
    if (page.value.rows.length === 0) return unavailable({ class: 'transient', code: 'github_file_page_changed' });
    return fitGithubChangedFilesPage(Object.freeze({
      kind: 'changedFiles', rows: page.value.rows,
      omittedRowCount: page.value.omittedRowCount,
      projectionTruncated: page.value.projectionTruncated,
    }), request.limit);
  }

  if (endpoints) {
    const refreshed = await readGithubPullRequestComparisonEndpoints(endpointInput, dependencies);
    const freshness = !refreshed.ok ? 'unverified' as const
      : refreshed.value.baseOid !== endpoints.baseOid || refreshed.value.headOid !== endpoints.headOid || refreshed.value.totalFileCount !== endpoints.totalFileCount ? 'stale' as const : 'current' as const;
    const enumeratedFileCount = (previous?.enumeratedFileCount ?? 0) + page.value.rows.length + page.value.omittedRowCount;
    const reasons: string[] = [];
    if (page.value.nextPage !== null) reasons.push('pages_pending');
    if (page.value.incomplete !== null) reasons.push(page.value.incomplete);
    if (page.value.omittedRowCount > 0 || page.value.projectionTruncated || previous?.inventoryIncomplete) reasons.push('omitted_rows');
    if (page.value.nextPage === null && enumeratedFileCount !== endpoints.totalFileCount) reasons.push('file_count_mismatch');
    if (freshness !== 'current') reasons.push(freshness === 'stale' ? 'source_changed' : 'freshness_unverified');
    const inventory = reasons.length === 0 ? 'complete' as const : 'incomplete' as const;
    const contentIncomplete = previous?.contentIncomplete === true || page.value.rows.some((row) => row.evidence?.state !== 'available');
    const comparison = Object.freeze({ ...endpoints, locator, enumeratedFileCount, freshness, inventory,
      content: contentIncomplete ? 'incomplete' as const : 'complete' as const, reasons: Object.freeze(reasons),
      ...(!refreshed.ok ? { failure: toTriageFailure(refreshed.failure) } : {}),
    });
    const continuation = freshness === 'current' && page.value.nextPage !== null
      ? encodeGithubDetailContinuation({ v: 1, page: page.value.nextPage, perPage: request.limit, comparison: {
        binding, beforeOid: endpoints.beforeOid, baseOid: endpoints.baseOid, headOid: endpoints.headOid,
        totalFileCount: endpoints.totalFileCount, enumeratedFileCount,
        inventoryIncomplete: page.value.omittedRowCount > 0 || page.value.projectionTruncated || previous?.inventoryIncomplete === true,
        contentIncomplete,
      } }) : null;
    const result = Object.freeze({ kind: 'changedFiles' as const, rows: page.value.rows, omittedRowCount: page.value.omittedRowCount,
      projectionTruncated: page.value.projectionTruncated, comparison,
      ...(page.value.incomplete === null ? {} : { incomplete: page.value.incomplete }),
      ...(continuation === null ? {} : { continuation }),
    });
    return fitGithubChangedFilesPage(result, request.limit);
  }

  return fitGithubChangedFilesPage(Object.freeze({
    kind: 'changedFiles' as const,
    ...shapePage(page.value, request.limit),
  }), request.limit);
}

/* ------------------------------------------------------------------- feedback */

/** Reads one independently paged feedback connection; issues expose comments only. */
export async function readGithubFeedback(
  input: unknown,
  context: GithubTriageInvocationContext,
): Promise<GithubFeedbackResultV1> {
  const parsed = GithubFeedbackInputV1Schema.safeParse(input);
  if (!parsed.success) return unavailable(INVALID_INPUT_FAILURE);
  const request = parsed.data;

  if (request.connection === 'all' && request.cursor !== undefined) return unavailable(INVALID_INPUT_FAILURE);

  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    admissibleKinds: request.connection === 'comments'
      ? ['pull-request', 'issue']
      : ['pull-request'],
  }, context);
  if (!admitted.ok) return unavailable(admitted.failure);
  const repositoryId = readGithubRepositoryIdFromCollisionScope(admitted.localRef.collisionScope);
  if (repositoryId === null) return unavailable(INVALID_INPUT_FAILURE);

  const common = {
    route: admitted.route,
    repositoryId,
    number: admitted.entryNumber,
    cursor: request.cursor ?? null,
  };
  const connectionInput = admitted.kindId === 'issue'
    ? { ...common, kindId: 'issue' as const, connection: 'comments' as const }
    : request.connection === 'threadReplies'
      ? {
        ...common,
        kindId: 'pull-request' as const,
        connection: 'threadReplies' as const,
        threadId: request.threadId,
      }
      : {
        ...common,
        kindId: 'pull-request' as const,
        connection: request.connection,
      };
  const result = await readGithubFeedbackConnection(
    connectionInput,
    { client: admitted.client, now: Date.now, signal: admitted.signal },
  );

  if (result.kind === 'unavailable') return result;
  const shapeComment = (row: GithubFeedbackCommentV1) => ({
    id: row.id,
    ...(admitted.kindId === 'issue' && row.byViewer !== undefined ? { byViewer: row.byViewer } : {}),
    body: row.body,
    ...(row.author !== null ? { author: row.author } : {}),
    ...(row.createdAtMs !== null ? { createdAtMs: row.createdAtMs } : {}),
    ...(row.url !== null ? { url: row.url } : {}),
    ...(row.truncated === true ? { truncated: true as const } : {}),
    ...(row.editable === true ? { editable: true as const } : {}),
    ...(row.deletable === true ? { deletable: true as const } : {}),
    ...(row.suggestions ? { suggestions: row.suggestions } : {}),
    ...(row.bot === true ? { bot: true as const } : {}),
  });
  if (result.kind === 'all') {
    const projectedComments = result.comments.rows.map(shapeComment);
    const projectedThreads = result.threads.rows.map((row) => ({
      id: row.id,
      isResolved: row.isResolved,
      ...(row.firstReply === null ? {} : { firstReply: shapeComment(row.firstReply) }),
      replyCount: row.replyCount,
      replies: row.replies.map(shapeComment),
      ...(row.path === null ? {} : { path: row.path }),
      ...(row.line === null ? {} : { line: row.line }),
      ...(row.lines === undefined ? {} : { lines: row.lines }),
      ...(row.previousRepliesCursor === null ? {} : { previousRepliesCursor: row.previousRepliesCursor }),
      ...(row.truncated === true ? { truncated: true as const } : {}),
    }));
    const projectedReviews = result.reviews.rows.map((row) => ({
      id: row.id,
      body: row.body,
      state: row.state,
      ...(row.author === null ? {} : { author: row.author }),
      ...(row.submittedAtMs === null ? {} : { submittedAtMs: row.submittedAtMs }),
      ...(row.commitRevision === undefined ? {} : { commitRevision: row.commitRevision }),
      ...(row.url === null ? {} : { url: row.url }),
      ...(row.truncated === true ? { truncated: true as const } : {}),
      ...(row.editable === true ? { editable: true as const } : {}),
    }));
    const projectedRequests = result.requests.rows.map((row) => ({ ...row }));
    const lengths = [
      projectedComments.length,
      projectedThreads.length,
      projectedReviews.length,
      projectedRequests.length,
    ] as const;
    const totalRows = lengths[0] + lengths[1] + lengths[2] + lengths[3];
    const maxLen = Math.max(...lengths);

    /**
     * Exact drop counts `[comments, threads, reviews, requests]` after `dropCount`
     * iterations of dropping 1 item from the largest remaining bucket (ties broken
     * in bucket order `comments`, `threads`, `reviews`, `requests`).
     */
    const computeDropCounts = (dropCount: number): readonly [number, number, number, number] => {
      if (dropCount <= 0) return [0, 0, 0, 0];
      if (dropCount >= totalRows) return [lengths[0], lengths[1], lengths[2], lengths[3]];
      let loH = 0;
      let hiH = maxLen;
      while (loH < hiH) {
        const midH = Math.ceil((loH + hiH) / 2);
        const droppedAtMid = Math.max(0, lengths[0] - midH)
          + Math.max(0, lengths[1] - midH)
          + Math.max(0, lengths[2] - midH)
          + Math.max(0, lengths[3] - midH);
        if (droppedAtMid >= dropCount) loH = midH;
        else hiH = midH - 1;
      }
      const ceiling = loH;
      const baseDropped = Math.max(0, lengths[0] - (ceiling + 1))
        + Math.max(0, lengths[1] - (ceiling + 1))
        + Math.max(0, lengths[2] - (ceiling + 1))
        + Math.max(0, lengths[3] - (ceiling + 1));
      let extra = dropCount - baseDropped;
      const omitted: [number, number, number, number] = [0, 0, 0, 0];
      for (let i = 0; i < 4; i += 1) {
        const len = lengths[i]!;
        if (len >= ceiling + 1) {
          const targetLen = extra > 0 ? ceiling : ceiling + 1;
          if (extra > 0) extra -= 1;
          omitted[i] = len - targetLen;
        }
      }
      return omitted;
    };

    const cursors = {
      comments: result.comments.previousCursor ?? undefined,
      threads: result.threads.previousCursor ?? undefined,
      reviews: result.reviews.previousCursor ?? undefined,
      requests: result.requests.nextCursor ?? undefined,
      commentsOmitted: false,
      threadsOmitted: false,
      reviewsOmitted: false,
      requestsOmitted: false,
    };

    const buildAllAt = (dropCount: number) => {
      const [cOmit, tOmit, rOmit, qOmit] = computeDropCounts(dropCount);
      const cRows = cOmit === 0 ? projectedComments : projectedComments.slice(cOmit);
      const tRows = tOmit === 0 ? projectedThreads : projectedThreads.slice(tOmit);
      const rRows = rOmit === 0 ? projectedReviews : projectedReviews.slice(rOmit);
      const qRows = qOmit === 0 ? projectedRequests : projectedRequests.slice(0, projectedRequests.length - qOmit);
      return Object.freeze({
        kind: 'all' as const,
        comments: Object.freeze({
          rows: cRows,
          omittedRowCount: cOmit,
          projectionTruncated: cOmit > 0 || cRows.some((row) => row.truncated === true),
          ...(cursors.comments === undefined ? {} : { previousCursor: cursors.comments }),
          ...(cursors.commentsOmitted ? { incomplete: 'continuationUnavailable' as const } : {}),
        }),
        threads: Object.freeze({
          rows: tRows,
          omittedRowCount: tOmit,
          projectionTruncated: tOmit > 0 || tRows.some((row) => row.truncated === true),
          ...(cursors.threads === undefined ? {} : { previousCursor: cursors.threads }),
          ...(cursors.threadsOmitted ? { incomplete: 'continuationUnavailable' as const } : {}),
        }),
        reviews: Object.freeze({
          rows: rRows,
          ...(result.reviews.reviewDecision === null ? {} : { reviewDecision: result.reviews.reviewDecision }),
          omittedRowCount: rOmit,
          projectionTruncated: rOmit > 0 || rRows.some((row) => row.truncated === true),
          ...(cursors.reviews === undefined ? {} : { previousCursor: cursors.reviews }),
          ...(cursors.reviewsOmitted ? { incomplete: 'continuationUnavailable' as const } : {}),
        }),
        requests: Object.freeze({
          rows: qRows,
          omittedRowCount: qOmit,
          projectionTruncated: qOmit > 0 || qRows.some((row) => row.truncated === true),
          ...(cursors.requests === undefined ? {} : { nextCursor: cursors.requests }),
          ...(cursors.requestsOmitted ? { incomplete: 'continuationUnavailable' as const } : {}),
        }),
      });
    };

    let candidate = buildAllAt(0);
    if (!isExternalActionResultWithinResponseEnvelopeLimitV1(candidate)) {
      if (totalRows > 0) {
        let lo = 1;
        let hi = totalRows;
        let fitted: typeof candidate | null = null;
        while (lo <= hi) {
          const mid = (lo + hi) >>> 1;
          const probe = buildAllAt(mid);
          if (isExternalActionResultWithinResponseEnvelopeLimitV1(probe)) {
            fitted = probe;
            hi = mid - 1;
          } else {
            lo = mid + 1;
          }
        }
        candidate = fitted ?? buildAllAt(totalRows);
      }
      while (!isExternalActionResultWithinResponseEnvelopeLimitV1(candidate)) {
        if (cursors.comments !== undefined) {
          cursors.comments = undefined; cursors.commentsOmitted = true;
        } else if (cursors.threads !== undefined) {
          cursors.threads = undefined; cursors.threadsOmitted = true;
        } else if (cursors.reviews !== undefined) {
          cursors.reviews = undefined; cursors.reviewsOmitted = true;
        } else if (cursors.requests !== undefined) {
          cursors.requests = undefined; cursors.requestsOmitted = true;
        } else {
          break;
        }
        candidate = buildAllAt(totalRows);
      }
    }
    return candidate;
  }
  if (result.kind === 'requests') {
    return fitActionResultPageV1(
      result.rows,
      result.nextCursor ?? undefined,
      (rows, omittedRowCount, nextCursor, continuationOmitted) => Object.freeze({
        kind: 'requests' as const,
        rows: rows.map((row) => ({ ...row })),
        omittedRowCount,
        projectionTruncated: omittedRowCount > 0
          || rows.some((row) => row.truncated === true),
        ...(nextCursor === undefined ? {} : { nextCursor }),
        ...(continuationOmitted ? { incomplete: 'continuationUnavailable' as const } : {}),
      }),
    ).result;
  }
  if (result.kind === 'reviews') {
    const projectedRows = result.rows.map((row) => ({
        id: row.id,
        body: row.body,
        state: row.state,
        ...(row.author === null ? {} : { author: row.author }),
        ...(row.submittedAtMs === null ? {} : { submittedAtMs: row.submittedAtMs }),
        ...(row.commitRevision === undefined ? {} : { commitRevision: row.commitRevision }),
        ...(row.url === null ? {} : { url: row.url }),
        ...(row.truncated === true ? { truncated: true as const } : {}),
        ...(row.editable === true ? { editable: true as const } : {}),
      }));
    return fitActionResultPageV1(
      projectedRows,
      result.previousCursor ?? undefined,
      (rows, omittedRowCount, previousCursor, continuationOmitted) => Object.freeze({
        kind: 'reviews' as const,
        rows,
        ...(result.reviewDecision === null ? {} : { reviewDecision: result.reviewDecision }),
        omittedRowCount,
        projectionTruncated: omittedRowCount > 0
          || rows.some((row) => row.truncated === true),
        ...(previousCursor === undefined ? {} : { previousCursor }),
        ...(continuationOmitted ? { incomplete: 'continuationUnavailable' as const } : {}),
      }),
    ).result;
  }
  if (result.kind === 'threads') {
    const projectedRows = result.rows.map((row) => ({
        id: row.id,
        isResolved: row.isResolved,
        ...(row.firstReply === null ? {} : { firstReply: shapeComment(row.firstReply) }),
        replyCount: row.replyCount,
        replies: row.replies.map(shapeComment),
        ...(row.path === null ? {} : { path: row.path }),
        ...(row.line === null ? {} : { line: row.line }),
        ...(row.lines === undefined ? {} : { lines: row.lines }),
        ...(row.previousRepliesCursor === null ? {} : { previousRepliesCursor: row.previousRepliesCursor }),
        ...(row.truncated === true ? { truncated: true as const } : {}),
      }));
    return fitActionResultPageV1(
      projectedRows,
      result.previousCursor ?? undefined,
      (rows, omittedRowCount, previousCursor, continuationOmitted) => Object.freeze({
        kind: 'threads' as const,
        rows,
        omittedRowCount,
        projectionTruncated: omittedRowCount > 0
          || rows.some((row) => row.truncated === true),
        ...(previousCursor === undefined ? {} : { previousCursor }),
        ...(continuationOmitted ? { incomplete: 'continuationUnavailable' as const } : {}),
      }),
    ).result;
  }
  const projectedRows = result.rows.map(shapeComment);
  return fitActionResultPageV1(
    projectedRows,
    result.previousCursor ?? undefined,
    (rows, omittedRowCount, previousCursor, continuationOmitted): GithubFeedbackResultV1 => {
      const common = {
        rows,
        omittedRowCount,
        projectionTruncated: omittedRowCount > 0
          || rows.some((row) => row.truncated === true),
        ...(previousCursor === undefined ? {} : { previousCursor }),
        ...(continuationOmitted ? { incomplete: 'continuationUnavailable' as const } : {}),
      };
      return result.kind === 'threadReplies'
        ? Object.freeze({ kind: 'threadReplies' as const, threadId: result.threadId, ...common })
        : Object.freeze({ kind: 'comments' as const, ...common });
    },
  ).result;
}

/* --------------------------------------------------------------------- checks */

/** A pull request whose head cannot be read has no commit to ask about; it is not one with no checks. */
const HEAD_REVISION_UNREADABLE_FAILURE: TriageSourceFailureV1 = Object.freeze({
  class: 'unsupportedContract',
  code: 'github_head_revision_unreadable',
});

/**
 * The whole check surface of one pull request, at its current head revision.
 *
 * Agents, MCP and CLI read exactly the checks the UI states: this Action uses the
 * Overview's head-qualified GraphQL rollup (with per-check `isRequired` and output),
 * so there is one reader and one projector. Accepted tradeoff (P03-FORGE-GITHUB
 * batch 3): the rollup is slower at GitHub than the REST check-runs and status lists
 * (measured 1.67–1.76 s vs 0.80–1.02 s on one PR), and it carries only each check's
 * latest attempt, so earlier attempts are not listed, as in the UI. Do not add a
 * second reader for speed; the REST collection reader serves only the automation
 * event observer, which needs exact Check Run rows.
 */
export async function readGithubChecks(
  input: unknown,
  context: GithubTriageInvocationContext,
): Promise<GithubChecksResultV1> {
  const parsed = GithubChecksInputV1Schema.safeParse(input);
  if (!parsed.success) return unavailable(INVALID_INPUT_FAILURE);
  const request = parsed.data;

  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.routingToken,
    admissibleKinds: ['pull-request'],
  }, context);
  if (!admitted.ok) return unavailable(admitted.failure);

  // Check runs and statuses are keyed by commit, so the head is read now. The
  // canonical pull-request read is also this Action's one repository identity
  // proof: its body's numeric repository id must build this entry's collision
  // scope (a separate repository read only when the body omits it) before any
  // check collection is requested, exactly as for Overview and PR writes.
  const dependencies = { client: admitted.client, now: Date.now, signal: admitted.signal };
  const pullRequestRead = readGithubPullRequest(admitted.localRef, admitted.route,
    createGithubRepositoryReader(dependencies), dependencies);
  const prefetchedChecks = startPrefetchedPullRequestChecks(admitted, { includeOutput: true });
  let read: GithubPullRequestReadV1;
  try {
    read = await pullRequestRead;
  } catch (error) {
    prefetchedChecks?.cancel();
    throw error;
  }
  if (read.observation.kind === 'unresolved') {
    prefetchedChecks?.cancel();
    return unavailable(toTriageFailure(read.observation.failure));
  }
  if (read.observation.kind === 'absent') {
    prefetchedChecks?.cancel();
    return unavailable(ENTRY_ABSENT_FAILURE);
  }
  if (read.observation.kind !== 'present' || read.facts === null) {
    prefetchedChecks?.cancel();
    return unavailable(ENTRY_NOT_OBSERVED_FAILURE);
  }
  const headRevision = read.facts.headRevision;
  if (headRevision === null) {
    prefetchedChecks?.cancel();
    return unavailable(HEAD_REVISION_UNREADABLE_FAILURE);
  }
  // The same head-qualified rollup read, with each check's output, that the Overview
  // states as the detail's checks: one reader and one projector for agents and the UI.
  const checksOutcome = await resolveOverlappedPullRequestChecks(admitted, read, headRevision, read.facts.number, prefetchedChecks, {
    repositoryId: readGithubRepositoryIdFromCollisionScope(admitted.localRef.collisionScope),
    includeOutput: true,
    dependencies,
  });
  if (!checksOutcome.ok) throw checksOutcome.error;
  const surface = checksOutcome.value;
  const projected = projectGithubCheckRows(surface.observations, GITHUB_DETAIL_BOUNDS_V1);
  return fitActionResultSequenceV1(projected.rows, (rows, omittedByEnvelope) => Object.freeze({
    kind: 'checks' as const,
    ...projectGithubChecksView(surface, headRevision, rows, projected.omittedRowCount + omittedByEnvelope,
      projected.projectionTruncated || omittedByEnvelope > 0),
  })).result;
}

/** The one checks view projection, for the Checks Action and the Overview's own rollup read. */
function projectGithubChecksView(
  surface: Awaited<ReturnType<typeof readGithubPullRequestChecks>>,
  headRevision: string,
  rows: ReturnType<typeof projectGithubCheckRows>['rows'],
  omittedRowCount: number,
  projectionTruncated: boolean,
) {
  return Object.freeze({
    headRevision,
    state: surface.state,
    // The row-fact state this suite projects to, computed by `checks.ts` over
    // EVERY observation it read. Publishing it is what lets the detail surface
    // say what GitHub reports as wrong in the same words the list row uses,
    // without deriving a second answer from the bounded rows below.
    ...(surface.rowState === null ? {} : { rowState: surface.rowState }),
    rows,
    // A count is omitted rather than zeroed wherever a per-job breakdown is
    // unavailable: a rendered `0 failing` on a suite nobody could read is a
    // fabricated fact, not a conservative one.
    ...(surface.failingCount === null ? {} : { failingCount: surface.failingCount }),
    ...(surface.runningCount === null ? {} : { runningCount: surface.runningCount }),
    ...(surface.passingCount === null ? {} : { passingCount: surface.passingCount }),
    ...(surface.checkRunsFailure === null
      ? {}
      : { checkRunsFailure: toTriageFailure(surface.checkRunsFailure) }),
    ...(surface.commitStatusFailure === null
      ? {}
      : { commitStatusFailure: toTriageFailure(surface.commitStatusFailure) }),
    omittedRowCount,
    projectionTruncated,
  });
}

/* -------------------------------------------------------------------- reviews */

/** The host binds this declared purpose to the Action's exact configured source.
 * Observation admits that lifetime only; it does not acquire provider status or credentials. */
export const observeGithubPullRequestStatus: PluginActionReadObserver<JsonValue, GithubTriageObservationContext> = (input, _invalidate, context) => {
  context.signal.throwIfAborted();
  const parsed = TriageSourceCredentialInputsV1.readPullRequestStatus.safeParse(input);
  if (!parsed.success || !resolveGithubTriageInstance(parsed.data.instance).ok || parsed.data.localRef.kindId !== 'pull-request') {
    throw new PluginError({ code: 'plugin_action_read_observation_unavailable', message: 'The configured PR source cannot be observed.' });
  }
  if (context.services.connectedAccounts.watch === undefined) {
    // The Account host privately owns this captured purpose's retirement.
    return { dispose() {} };
  }
  let cleanup: Promise<void> | undefined;
  const subscription = context.services.connectedAccounts.watch(GITHUB_CONNECTED_ACCOUNT_PURPOSE, () => {
    // Metadata resync is not a PR status change. The host retires this exact
    // purpose's observer lifetime privately when its credential authority changes.
  });
  const cleanupSubscription = async () => { await subscription.dispose(); };
  const dispose = (): Promise<void> => {
    context.signal.removeEventListener('abort', onAbort);
    return cleanup ??= cleanupSubscription();
  };
  const onAbort = () => { void dispose().catch(() => {}); };
  context.signal.addEventListener('abort', onAbort, { once: true });
  if (context.signal.aborted) onAbort();
  return { dispose };
};

/** Detail-on-open summary; scan/get never fan out into these provider reads. */
export async function readGithubPullRequestStatus(
  input: unknown,
  context: GithubTriageInvocationContext,
): Promise<TriagePullRequestStatusResultV1> {
  const parsed = TriageSourceCredentialInputsV1.get.safeParse(input);
  if (!parsed.success) return unavailable(INVALID_INPUT_FAILURE);
  const request = parsed.data;
  const admitted = await admitGithubEntryInvocation({
    instance: request.instance,
    localRef: request.localRef,
    routingToken: request.lastKnownLocator?.routingToken ?? '',
    admissibleKinds: ['pull-request'],
  }, context);
  if (!admitted.ok) return unavailable(admitted.failure);
  return withGithubReadCadence(admitted.client, Date.now(), 'pullRequestStatus', (client, readRefreshAfterMs) =>
    readGithubPullRequestStatusForAdmittedEntry({ ...admitted, client }, undefined, {
      instance: request.instance, readRefreshAfterMs: state => state.presentation === 'active' ? readRefreshAfterMs() : undefined,
    }));
}

type AdmittedStatusEntry = Pick<Extract<GithubAdmittedInvocationV1, { ok: true }>, 'route' | 'localRef' | 'client' | 'signal'>;

type StatusBranchRules = NonNullable<NonNullable<TriagePullRequestStatusV1['merge']>['branchRules']>;

/** Active applicable rules explain the base branch; they never label check rows. */
async function readGithubBranchRulesForStatus(admitted: AdmittedStatusEntry, repositoryId: string, baseBranch: string): Promise<Readonly<{
  value: StatusBranchRules;
  queueRequired: true | null;
  upToDateRequired: true | null;
  projectionTruncated: boolean;
}>> {
  const rows: Array<StatusBranchRules['rows'][number]> = [];
  let queueRequired: true | null = null;
  let upToDateRequired: true | null = null;
  let projectionTruncated = false;
  let incomplete = false;
  const result = (state: StatusBranchRules['state'], failure?: TriageSourceFailureV1) => ({
    value: { state, rows, ...(failure === undefined ? {} : { failure }) },
    queueRequired, upToDateRequired, projectionTruncated,
  });
  const record = (value: unknown): Readonly<Record<string, unknown>> | null => value !== null
    && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : null;
  let url: string | null = `${buildGithubApiUrl(['repos', admitted.route.owner, admitted.route.name,
    'rules', 'branches', baseBranch])}?per_page=${GITHUB_MAX_PAGE_SIZE_V1}`;
  while (url !== null) {
    admitted.signal.throwIfAborted();
    const requestedUrl: string = url;
    let response;
    try { response = await admitted.client.request({ url: requestedUrl }); }
    catch (error) {
      admitted.signal.throwIfAborted();
      return result(rows.length === 0 ? 'unknown' : 'incomplete', toTriageFailure(classifyGithubTransportFailure(error)));
    }
    admitted.signal.throwIfAborted();
    if (response.status !== 200) return result(rows.length === 0 ? 'unknown' : 'incomplete',
      toTriageFailure(classifyGithubResponseFailure(response, Date.now())));
    let body: unknown;
    try { body = decodeGithubJsonResponse(response); }
    catch (error) { return result(rows.length === 0 ? 'unknown' : 'incomplete', toTriageFailure(classifyGithubTransportFailure(error))); }
    if (!Array.isArray(body)) return result(rows.length === 0 ? 'unknown' : 'incomplete',
      { class: 'unsupportedContract', code: 'github_branch_rules_invalid' });
    for (const raw of body) {
      const rule = record(raw);
      if (!rule || typeof rule.type !== 'string') { incomplete = true; continue; }
      const type = projectTriageDisplayTextV1(rule.type, MAX_TRIAGE_TEXT_UTF8_BYTES_V1);
      if (!type.value || type.truncated) { projectionTruncated = true; incomplete = true; continue; }
      const nativeRulesetId = typeof rule.ruleset_id === 'string' && rule.ruleset_id !== rule.ruleset_id.trim()
        ? null : tryReadGithubPositiveDecimal(rule.ruleset_id);
      const rulesetId = nativeRulesetId === null ? null : projectGithubDetailIdentifierV1(nativeRulesetId);
      if (rulesetId?.truncated) { projectionTruncated = true; incomplete = true; }
      const sourceUrl = projectGithubDetailWebUrlV1(record(record(rule._links)?.html)?.href);
      const parameters = record(rule.parameters);
      rows.push({ type: type.value,
        ...(rulesetId === null || rulesetId.truncated ? {} : { rulesetId: rulesetId.value }),
        ...(sourceUrl === null ? {} : { sourceUrl }),
        ...(rule.type === 'pull_request' ? { reviewThreadResolutionRequired:
          typeof parameters?.required_review_thread_resolution === 'boolean' ? parameters.required_review_thread_resolution : null,
        } : {}),
      });
      if (rule.type === 'merge_queue') queueRequired = true;
      // GitHub documents strictness as effective only with configured checks.
      if (rule.type === 'required_status_checks' && parameters?.strict_required_status_checks_policy === true
        && Array.isArray(parameters.required_status_checks) && parameters.required_status_checks.length > 0) upToDateRequired = true;
    }
    const next = readValidatedGithubFollowUpPage(response.headers, requestedUrl, repositoryId);
    if (next.kind === 'invalid') return result('incomplete', { class: 'unsupportedContract', code: 'github_branch_rules_link_invalid' });
    url = next.kind === 'next' ? next.url : null;
  }
  // Rulesets do not establish traditional branch protection or viewer exemptions.
  return result(incomplete ? 'incomplete' : 'complete');
}

type GithubPullRequestStatusReadOptionsV1 = Readonly<{ instance?: TriageConfiguredSourceCredentialInstanceV1;
  includeBranchRules?: boolean;
  /** The Overview's checks view needs each check's own output; status-only reads do not. */
  includeCheckOutput?: boolean;
  readRefreshAfterMs?: (state: TriageEntryStateV1, checks: GithubChecksSurface | null) => number | undefined;
  projectEnvelope?: (status: TriagePullRequestStatusV1, capabilities?: Extract<GithubCapabilitiesResultV1, { kind: 'capabilities' }>,
    surface?: Awaited<ReturnType<typeof readGithubPullRequestChecks>> | null) => unknown;
  /** Checks read already started in parallel with `readGithubPullRequest` by the caller. */
  prefetchedChecks?: PrefetchedPullRequestChecksHandle;
}>;

/** Public status and fresh writes consume the same acquisition as Overview. */
export async function readGithubPullRequestStatusForAdmittedEntry(
  admitted: AdmittedStatusEntry,
  freshRead?: GithubPullRequestReadV1,
  options: GithubPullRequestStatusReadOptionsV1 = {},
): Promise<TriagePullRequestStatusResultV1> {
  return (await readGithubPullRequestStatusEvidenceForAdmittedEntry(admitted, freshRead, options)).status;
}

/** One assembler; repository facts never travel through the generic status wire contract. */
async function readGithubPullRequestStatusEvidenceForAdmittedEntry(
  admitted: AdmittedStatusEntry,
  freshRead: GithubPullRequestReadV1 | undefined,
  options: GithubPullRequestStatusReadOptionsV1,
): Promise<Readonly<{ status: TriagePullRequestStatusResultV1;
  surface?: Awaited<ReturnType<typeof readGithubPullRequestChecks>> | null;
  capabilities?: Extract<GithubCapabilitiesResultV1, { kind: 'capabilities' }> }>> {
  const dependencies = { client: admitted.client, now: Date.now, signal: admitted.signal };
  let read: GithubPullRequestReadV1;
  let prefetchedChecks = options.prefetchedChecks;
  if (freshRead !== undefined) {
    read = freshRead;
  } else {
    const pullRequestRead = readGithubPullRequest(admitted.localRef, admitted.route,
      createGithubRepositoryReader(dependencies), dependencies);
    prefetchedChecks ??= startPrefetchedPullRequestChecks(admitted, {
      includeStatus: true,
      includeOutput: options.includeCheckOutput === true,
    });
    try {
      read = await pullRequestRead;
    } catch (error) {
      prefetchedChecks?.cancel();
      throw error;
    }
  }
  if (read.observation.kind === 'unresolved') {
    prefetchedChecks?.cancel();
    return { status: unavailable(toTriageFailure(read.observation.failure)) };
  }
  if (read.observation.kind === 'absent') {
    prefetchedChecks?.cancel();
    return { status: unavailable(ENTRY_ABSENT_FAILURE) };
  }
  if (read.observation.kind !== 'present' || read.overview === null || read.facts === null) {
    prefetchedChecks?.cancel();
    return { status: unavailable(ENTRY_NOT_OBSERVED_FAILURE) };
  }
  const pullRequestFacts = read.facts;
  const repositoryId = readGithubRepositoryIdFromCollisionScope(admitted.localRef.collisionScope);
  if (repositoryId === null) {
    prefetchedChecks?.cancel();
    return { status: unavailable(INVALID_INPUT_FAILURE) };
  }
  const baseBranch = read.overview.baseBranch;
  const readBranchRulesSafe = async (branch: string): Promise<
    | Readonly<{ kind: 'rules'; value: Awaited<ReturnType<typeof readGithubBranchRulesForStatus>> }>
    | Readonly<{ kind: 'unavailable'; failure: TriageSourceFailureV1 }>
  > => {
    try {
      const value = await readGithubBranchRulesForStatus(admitted, repositoryId, branch);
      if (value.value.failure?.class === 'authentication') return { kind: 'unavailable', failure: value.value.failure };
      return { kind: 'rules', value };
    } catch (error) {
      const failure = toTriageFailure(classifyGithubTransportFailure(error));
      if (admitted.signal.aborted || failure.class === 'authentication') return { kind: 'unavailable', failure };
      return {
        kind: 'rules',
        value: { value: { state: 'unknown', rows: [], failure }, queueRequired: null, upToDateRequired: null, projectionTruncated: false },
      };
    }
  };
  const preflightBranchRules = options.includeBranchRules === true && typeof baseBranch === 'string' && baseBranch.length > 0;
  const [checksOutcome, preflightRulesOutcome] = await Promise.all([
    pullRequestFacts.headRevision === null
      ? (prefetchedChecks?.cancel(), Promise.resolve({ ok: true as const, value: null }))
      : resolveOverlappedPullRequestChecks(admitted, read, pullRequestFacts.headRevision, pullRequestFacts.number, prefetchedChecks, {
        repositoryId,
        includeStatus: true,
        includeOutput: options.includeCheckOutput === true,
        dependencies,
      }),
    preflightBranchRules ? readBranchRulesSafe(baseBranch) : Promise.resolve(null),
  ]);
  let surface: Awaited<ReturnType<typeof readGithubPullRequestChecks>> | null;
  let requirementsFailure: TriageSourceFailureV1 | null = null;
  if (!checksOutcome.ok) {
    if (admitted.signal.aborted || checksOutcome.failure.class === 'authentication') return { status: unavailable(checksOutcome.failure) };
    // Requirements may be unreadable after exact PR admission. Preserve the
    // already-observed REST block/draft/conflict instead of erasing it.
    surface = null;
    requirementsFailure = checksOutcome.failure;
  } else {
    surface = checksOutcome.value;
  }
  if (admitted.signal.aborted) {
    return { status: unavailable(toTriageFailure(classifyGithubTransportFailure(admitted.signal.reason))) };
  }
  if (surface?.checkRunsFailure?.class === 'authentication') return { status: unavailable(toTriageFailure(surface.checkRunsFailure)) };
  requirementsFailure ??= surface?.checkRunsFailure ? toTriageFailure(surface.checkRunsFailure) : null;

  let projectionTruncated = false;
  const text = (value: string) => {
    const projected = projectTriageDisplayTextV1(value, MAX_TRIAGE_TEXT_UTF8_BYTES_V1);
    projectionTruncated ||= projected.truncated;
    return projected.value;
  };
  const title = read.overview.title === undefined ? undefined : text(read.overview.title) || undefined;
  const sourceUrl = projectGithubDetailWebUrlV1(read.overview.webUrl);
  type Status = Extract<TriagePullRequestStatusResultV1, { kind: 'status' }>;
  type CheckRow = NonNullable<Status['checks']>['rows'][number];
  type Reviewer = NonNullable<Status['review']>['reviewers'][number];
  const checkRows: CheckRow[] = [];
  for (const observation of surface?.observations ?? []) {
    const identifier = projectGithubDetailIdentifierV1(observation.key);
    const id = identifier?.value;
    projectionTruncated ||= identifier?.truncated === true;
    const name = text(observation.name);
    if (!id || !name || identifier?.truncated) { projectionTruncated = true; continue; }
    const state = readGithubMergeCheckOutcomeV1(observation);
    const detailsUrl = projectGithubDetailWebUrlV1(observation.detailsUrl);
    checkRows.push({ id, name, state, required: observation.required ?? null,
      ...(detailsUrl === null ? {} : { detailsUrl }),
      ...(observation.startedAtMs === null ? {} : { startedAtMs: observation.startedAtMs }),
      ...(observation.completedAtMs === null ? {} : { completedAtMs: observation.completedAtMs }),
    });
  }
  const reviewers = new Map<string, Reviewer>();
  const native = surface?.nativePullRequest;
  const fixSnapshot = projectGithubPullRequestFixResolution({ headRevision: read.facts.headRevision ?? '',
    draft: read.facts.draft, mergeable: read.facts.mergeable, mergeableState: read.facts.mergeableState, surface });
  let reviewIncomplete = native?.reviewIncomplete ?? true;
  if (native) {
    for (const [author, row] of readLatestGithubReviewsV1(native.reviews)) {
      const verb: Reviewer['verb'] | null = row.state === 'APPROVED' ? 'approved'
        : row.state === 'CHANGES_REQUESTED' ? 'changesRequested'
        : row.state === 'COMMENTED' ? 'commented'
        : row.state === 'DISMISSED' ? 'dismissed' : row.state === 'PENDING' ? 'pending' : null;
      const name = text(author);
      if (verb === null || !name) { reviewIncomplete = true; continue; }
      const id = projectGithubDetailIdentifierV1(`user:${author}`);
      if (id === null || id.truncated) { projectionTruncated = true; reviewIncomplete = true; continue; }
      reviewers.set(id.value, { id: id.value, name, verb });
    }
    for (const row of native.requests) {
      const name = text(row.subject);
      if (!name) { reviewIncomplete = true; continue; }
      const id = projectGithubDetailIdentifierV1(`${row.kind}:${row.subject}`);
      if (id === null || id.truncated) { projectionTruncated = true; reviewIncomplete = true; continue; }
      reviewers.set(id.value, { id: id.value, name, verb: 'pending' });
    }
  }
  const decision = surface?.reviewDecision ?? null;
  const facts = toTriageFacts(buildGithubStateRowFactsV1({
    reviewDecision: decision, checks: surface?.rowState ?? null,
  }));
  const nativeState = native?.mergeStateStatus === null || native?.mergeStateStatus === undefined ? null : text(native.mergeStateStatus) || null;
  const nativeMerge = mapGithubMergeability({ draft: read.facts.draft,
    mergeable: read.facts.mergeable, mergeable_state: read.facts.mergeableState });
  const structuralDraft = read.facts.draft || nativeState === 'DRAFT';
  const conflicts = fixSnapshot.conflicts === true;
  const stateAllowed = nativeState === 'CLEAN' || nativeState === 'HAS_HOOKS' || nativeState === 'UNSTABLE';
  const restBlocked = nativeMerge === 'blocked' && !stateAllowed;
  const superseded = surface?.observation?.state === 'superseded';
  const requiredCheckBlocker = surface?.observations.some((row) => {
    if (row.required !== true) return false;
    const outcome = readGithubMergeCheckOutcomeV1(row);
    return outcome === 'pending' || outcome === 'failed';
  }) ?? false;
  const reviewBlocker = decision === 'review-required' || decision === 'changes-requested';
  const knownBlocker = requiredCheckBlocker || reviewBlocker;
  let rules: Awaited<ReturnType<typeof readGithubBranchRulesForStatus>> | null = null;
  if (baseBranch && surface?.observation?.state !== 'superseded') {
    if (preflightRulesOutcome !== null) {
      if (preflightRulesOutcome.kind === 'unavailable') return { status: unavailable(preflightRulesOutcome.failure) };
      rules = preflightRulesOutcome.value;
    } else if (options.includeBranchRules === true || (!knownBlocker && !structuralDraft && !conflicts
      && (stateAllowed || nativeState === 'BLOCKED' || nativeState === 'BEHIND' || restBlocked))) {
      const outcome = await readBranchRulesSafe(baseBranch);
      if (outcome.kind === 'unavailable') return { status: unavailable(outcome.failure) };
      rules = outcome.value;
    }
  }
  const queueId = native?.queue ? projectGithubDetailIdentifierV1(native.queue.id) : null;
  const nodeId = projectGithubDetailIdentifierV1(read.facts.nodeId ?? native?.nodeId ?? '');
  projectionTruncated ||= queueId?.truncated === true || nodeId?.truncated === true;
  const head = text(read.overview.headBranch ?? '');
  const base = text(read.overview.baseBranch ?? '');
  const observedHead = projectGithubDetailIdentifierV1(surface?.observation?.currentHeadSha ?? read.facts.headRevision ?? '');
  projectionTruncated ||= observedHead?.truncated === true;
  const branch: Status['branch'] = head || base || observedHead !== null && !observedHead.truncated ? {
    ...(head ? { head } : {}),
    ...(base ? { base } : {}),
    ...(read.overview.fromFork ? { fromFork: read.overview.fromFork } : {}),
    ...(observedHead === null || observedHead.truncated ? {} : { headRevision: observedHead.value }),
    ...(read.overview.additions === undefined ? {} : { additions: read.overview.additions }),
    ...(read.overview.deletions === undefined ? {} : { deletions: read.overview.deletions }),
  } : null;
  const state = surface?.state === 'knownIncomplete' ? 'incomplete'
    : surface?.state === 'resolved' ? 'complete' : surface?.state ?? 'unknown';
  const checkIncomplete = state === 'incomplete' || state === 'unknown'
    || checkRows.length < (surface?.observations.length ?? 0);
  const reviewRows = [...reviewers.values()];
  const threadRows = fixSnapshot.threads.rows;
  const observedAtMs = Date.now();
  const entryState = read.observation.snapshot.state;
  const refreshAfterMs = options.readRefreshAfterMs?.(entryState, surface);
  const overview = read.overview;
  const headRevision = read.facts.headRevision ?? undefined;
  const repositoryKey = buildGithubRepositoryKey(admitted.route);
  const capabilities = projectGithubRepositoryCapabilities({
    kind: 'readable', repositoryId, repositoryKey,
    hasIssues: native?.repository.hasIssues ?? null, archived: native?.repository.archived ?? null,
    mergeSettings: native?.repository.mergeSettings ?? { merge: null, squash: null, rebase: null },
  }, 'pull-request');
  // These GraphQL fields are non-null booleans. An omitted/denied field cannot
  // prove parity with the repository read; its existing reader remains needed.
  const repository = native?.repository;
  const sharedCapabilities = repository !== undefined && typeof repository.hasIssues === 'boolean'
    && typeof repository.archived === 'boolean'
    && Object.values(repository.mergeSettings).every(value => typeof value === 'boolean')
    ? { kind: 'capabilities' as const, ...capabilities } : undefined;
  const { draft, autoMerge } = read.facts;
  const fitStatus = (rules: Awaited<ReturnType<typeof readGithubBranchRulesForStatus>> | null) => {
    const strictBehind = nativeState === 'BEHIND' && rules?.upToDateRequired === true;
    const blocked = nativeState === 'BLOCKED' || restBlocked
      || knownBlocker || strictBehind || rules?.queueRequired === true;
    const merge: Status['merge'] = {
      state: superseded ? 'unknown' : structuralDraft ? 'blocked' : conflicts ? 'conflicts' : blocked ? 'blocked'
        : stateAllowed && surface?.state !== 'unknown' && surface?.state !== 'knownIncomplete' ? 'mergeable' : 'unknown',
      blocker: superseded ? null : structuralDraft ? 'Draft pull request' : conflicts ? 'Merge conflicts'
        : requiredCheckBlocker ? 'Required checks have not passed' : reviewBlocker
          ? decision === 'changes-requested' ? 'Changes requested' : 'Review required'
          : strictBehind ? 'Branch must be up to date' : rules?.queueRequired === true ? 'Merge queue required'
            : blocked ? 'Blocked on GitHub' : null,
      draft: superseded ? null : draft, nativeState,
      conflicts: fixSnapshot.conflicts,
      nodeId: nodeId === null || nodeId.truncated ? null : nodeId.value,
      canMergeWithoutWaiting: native?.canMergeWithoutWaiting ?? null,
      viewerCanUpdate: native?.viewerCanUpdate ?? null,
      viewerCanEnableAutoMerge: native?.viewerCanEnableAutoMerge ?? null,
      viewerCanDisableAutoMerge: native?.viewerCanDisableAutoMerge ?? null,
      queueRequired: rules?.queueRequired ?? null,
      upToDateRequired: rules?.upToDateRequired ?? null,
      ...(native?.queue === null ? { queue: null } : queueId && !queueId.truncated && native?.queue
        ? { queue: { ...native.queue, id: queueId.value, state: native.queue.state === null ? null : text(native.queue.state) || null } } : {}),
      autoMerge: superseded ? null : autoMerge ?? null,
    };
    const rows = [
      ...checkRows.map((row) => ({ kind: 'check' as const, row })),
      ...reviewRows.map((row) => ({ kind: 'reviewer' as const, row })),
      ...threadRows.map((row) => ({ kind: 'thread' as const, row })),
      ...(rules?.value.rows.map((row) => ({ kind: 'branchRule' as const, row })) ?? []),
    ];
    return fitActionResultSequenceV1(rows, (included, omittedCount): Status => {
      const checks = included.flatMap((item) => item.kind === 'check' ? [item.row] : []);
      const includedReviewers = included.flatMap((item) => item.kind === 'reviewer' ? [item.row] : []);
      const threads = included.flatMap((item) => item.kind === 'thread' ? [item.row] : []);
      const status: Status = {
        kind: 'status', observedAtMs,
        ...(refreshAfterMs === undefined ? {} : { refreshAfterMs }),
        ...(title === undefined ? {} : { title }),
        ...(sourceUrl === null ? {} : { sourceUrl }),
        checks: { state, passed: surface?.passingCount ?? null, failed: surface?.failingCount ?? null,
          pending: surface?.runningCount ?? null,
          total: state === 'complete' || state === 'none' ? surface?.observations.length ?? null : null,
          rows: checks, incomplete: checkIncomplete || checks.length < checkRows.length,
          ...(requirementsFailure === null ? {} : { failure: requirementsFailure }),
        },
        review: { decision: decision === 'changes-requested' ? 'changesRequested'
          : decision === 'review-required' ? 'reviewRequired' : decision,
          reviewers: includedReviewers, incomplete: reviewIncomplete || includedReviewers.length < reviewRows.length,
          threads: { rows: threads,
            incomplete: fixSnapshot.threads.incomplete || requirementsFailure !== null || threads.length < threadRows.length,
            ...(requirementsFailure === null ? {} : { failure: requirementsFailure }),
          },
        },
        merge: rules === null ? merge : { ...merge, branchRules: { ...rules.value,
          rows: included.flatMap((item) => item.kind === 'branchRule' ? [item.row] : []),
          state: included.filter((item) => item.kind === 'branchRule').length < rules.value.rows.length ? 'incomplete' : rules.value.state,
        } }, branch, facts: facts.facts,
        ...(projectionTruncated || rules?.projectionTruncated || facts.dropped || omittedCount > 0 ? { projectionTruncated: true } : {}),
      };
      // Offers are sized with the same returned candidate. An omitted requirement
      // makes its acknowledgement incomplete before any bypass variant is emitted.
      if (options.instance !== undefined && !superseded && repositoryKey !== null) {
        const operations = buildGithubPullRequestOperationsV1({
          target: { instance: options.instance, localRef: admitted.localRef,
            routingToken: repositoryKey },
          state: entryState, headRevision, overview: { kindId: 'pull-request', ...overview }, capabilities, status,
        });
        if (operations !== undefined) return { ...status, operations };
      }
      return status;
    }, options.projectEnvelope === undefined ? undefined : status => options.projectEnvelope!(status, sharedCapabilities, surface));
  };
  let fitted = fitStatus(rules);
  // Only an offer that fits the response and would otherwise be shown needs this second read.
  if (rules === null && fitted.result.operations?.alternatives.some((option) => option.id === 'withoutWaiting')) {
    if (baseBranch) {
      const outcome = await readBranchRulesSafe(baseBranch);
      if (outcome.kind === 'unavailable') return { status: unavailable(outcome.failure) };
      fitted = fitStatus(outcome.value);
    } else {
      fitted = fitStatus({ value: { state: 'unknown', rows: [] }, queueRequired: null,
        upToDateRequired: null, projectionTruncated: false });
    }
  }
  return { status: TriagePullRequestStatusResultV1Schema.parse(fitted.result), surface,
    ...(sharedCapabilities === undefined ? {} : { capabilities: sharedCapabilities }) };
}
