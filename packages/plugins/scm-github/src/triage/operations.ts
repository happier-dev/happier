import type { GithubTriageInvocationContext } from './invocation.js';
import { isRecord } from '@happier-dev/plugin-sdk';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/plugin-sdk/scm';
import { isExternalActionResultWithinResponseEnvelopeLimitV1 } from '@happier-dev/plugin-sdk/actions';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { deriveTriageConfiguredSourceInstanceDigestV1, admitForgeRequestUrl, executeTriageReviewWorkspaceActionV1 } from '@happier-dev/triage-sources/runtime';
import {
  TriageSourceCredentialInputsV1,
  TriageSourceCredentialBindingV1Schema,
  TriageListInstancesInputV1Schema,
  TriageSourceScopeUnitV1Schema,
  encodeTriagePagingTokenV1,
  decodeTriagePagingTokenV1,
  type TriageListScopeUnitsResultV1,
  type TriageConfiguredSourceInstanceV1,
  type TriageGetResultV1,
  type TriageListInstancesResultV1,
  type TriagePrepareReviewWorkspaceResultV1,
  type TriageScanResultV1,
  type TriageScanInputV1,
  type TriageSourceFailureV1,
  type TriageVerifyReviewWorkspaceInputV1,
  type TriageVerifyReviewWorkspaceResultV1,
} from '@happier-dev/triage-protocol/v1';

import {
  createGithubListedAccountApiClient,
  createGithubNativeApiClient,
  type GithubApiClientV1,
} from '../observations/githubApiClient.js';
import { GITHUB_PLUGIN_ID, GITHUB_API_ORIGIN } from '../observations/githubProviderContracts.js';
import { GITHUB_RESPONSE_FAILURE_CODE } from '../observations/githubResponseFailure.js';
import { GITHUB_SCM_HOSTING_PROVIDER_ID } from '../adapter.js';

import {
  decodeGithubTriageConfiguration,
  readGithubTriageSortFields,
  GITHUB_TRIAGE_DEPLOYMENT_BASE_URL_V1,
  type GithubTriageConfigurationV1,
} from './configuration.js';
import {
  GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1,
  GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1,
  readGithubTriageKindId,
} from './contribution.js';
import { classifyGithubTransportFailure, GITHUB_MISSING_LOCATOR_FAILURE, GITHUB_ROUTE_BODY_MISMATCH_FAILURE } from './errors.js';
import {
  readGithubPullRequest,
  runGithubTriageGet,
  type GithubPullRequestSourceTipV1,
} from './get.js';
import { listGithubTriageInstances, readGithubViewerLogin } from './instances.js';
import { buildGithubRepositoryKey, parseGithubRoutingToken } from './locator.js';
import {
  buildGithubPullRequestComparisonSourceV1,
  toTriageFailure,
  toTriageLocalRef,
  toTriageGetResult,
  toTriageScanEvidence,
  toTriageScanObservation,
} from './mapping/protocol.js';
import { createGithubRepositoryReader, readGithubRepositoryDirectoryPage } from './repositories.js';
import { buildGithubCollisionScope } from './identity.js';
import { runGithubTriageScan } from './scan/scan.js';
import { withGithubSecurityAlertDispatchEvidence } from './securityAlerts/dispatchEvidence.js';
import { scanGithubForgeWithAlerts } from './securityAlerts/scan.js';
import { verifyGithubPullRequestComparisonMembership } from './detail/reads.js';
import { GITHUB_MAX_PAGE_SIZE_V1, type GithubTriageEntryLocalRefV1 } from './types.js';

/**
 * The GitHub source operations, expressed in the published source ABI.
 *
 * This module is the ONLY Triage boundary in this plugin. Everything below it is
 * GitHub's own vertical — the shared REST client, the five-lane scan, the
 * endpoint-specific `get` ladders — and everything above it is the strict public
 * contract. Materialized credentials and provider-native bags stay inside the
 * client construction below. A get result can route the configured, value-free
 * account reference through its transient comparison source; it is not persisted
 * in the corpus observation.
 */

export type GithubTriageOperationDependenciesV1 = Readonly<{
  /** Injected clock. A provider-directed retry instant is evidence, never a guess. */
  now?: () => number;
}>;

const INVALID_INPUT_FAILURE: TriageSourceFailureV1 = Object.freeze({
  class: 'unsupportedContract',
  code: 'github_operation_input_invalid',
});

const FOREIGN_BINDING_FAILURE: TriageSourceFailureV1 = Object.freeze({
  class: 'unsupportedContract',
  code: 'github_instance_binding_foreign',
});

function readScmWorkspaceVerification(value: unknown): Readonly<{
  targetPath: string;
  sourceHeadSha: string;
}> | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Readonly<Record<string, unknown>>;
  return typeof record.targetPath === 'string' && typeof record.sourceHeadSha === 'string'
    ? Object.freeze({ targetPath: record.targetPath, sourceHeadSha: record.sourceHeadSha })
    : null;
}

export type GithubResolvedTriageInstanceV1 =
  | Readonly<{ ok: true; configuration: GithubTriageConfigurationV1 }>
  | Readonly<{ ok: false; failure: TriageSourceFailureV1 }>;

type ResolvedInstance = GithubResolvedTriageInstanceV1;

/**
 * Accepts only a configured instance whose binding names this source's declared
 * purpose, then decodes its own configuration bytes. A configured instance bound to
 * another purpose is not this source's to reauthorize.
 *
 * It is exported because the source-native detail reads need exactly this
 * admission and must not grow a second, similar-but-different one: the authority
 * an invocation carries is one decision, made here.
 */
export function resolveGithubTriageInstance(
  instance: TriageConfiguredSourceInstanceV1,
): GithubResolvedTriageInstanceV1 {
  return resolveInstance(instance);
}

function resolveInstance(instance: Pick<TriageConfiguredSourceInstanceV1, 'binding' | 'configuration'>): ResolvedInstance {
  if (instance.binding.purpose !== GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1.purpose) {
    return Object.freeze({ ok: false as const, failure: FOREIGN_BINDING_FAILURE });
  }
  const decoded = decodeGithubTriageConfiguration(instance.configuration.token);
  return decoded.ok
    ? Object.freeze({ ok: true as const, configuration: decoded.configuration })
    : Object.freeze({ ok: false as const, failure: toTriageFailure(decoded.failure) });
}

/**
 * Materializes the exact configured account for this invocation. The client is the
 * one credential holder and retains nothing beyond the call.
 *
 * Exported for the same reason as the admission above: every GitHub Triage read,
 * including the seven source-native detail planes, materializes its account
 * through this one seam.
 */
export async function openGithubTriageClient(
  instance: TriageConfiguredSourceInstanceV1,
  context: GithubTriageInvocationContext,
): Promise<
  | Readonly<{ ok: true; client: GithubApiClientV1 }>
  | Readonly<{ ok: false; failure: TriageSourceFailureV1 }>
> {
  return openClient(instance, context);
}

async function openClient(
  instance: Pick<TriageConfiguredSourceInstanceV1, 'binding'>,
  context: GithubTriageInvocationContext,
): Promise<
  | Readonly<{ ok: true; client: GithubApiClientV1 }>
  | Readonly<{ ok: false; failure: TriageSourceFailureV1 }>
> {
  try {
    const binding = TriageSourceCredentialBindingV1Schema.safeParse(instance.binding);
    if (!binding.success) return Object.freeze({ ok: false as const, failure: FOREIGN_BINDING_FAILURE });
    return Object.freeze({
      ok: true as const,
      client: 'account' in binding.data
        ? await createGithubListedAccountApiClient(context, binding.data.account)
        : await createGithubNativeApiClient(context, binding.data.service),
    });
  } catch (error) {
    return Object.freeze({
      ok: false as const,
      failure: toTriageFailure(classifyGithubTransportFailure(error, context.requestId)),
    });
  }
}

/**
 * Resolves the one GitHub route from the newest source locator.
 *
 * Configuration scopes scans; it is not evidence that one exact entry belongs
 * to that repository. Exact get and workspace preparation therefore fail closed
 * when the selected observation carries no usable route instead of guessing
 * from the configured scan scope.
 */
export async function listGithubTriageScopeUnits(input: unknown, context: GithubTriageInvocationContext): Promise<TriageListScopeUnitsResultV1> {
  const { repositories: _repositories, ...result } = await readGithubTriageScopeDirectory(input, context);
  return result;
}

/** Retain decoded repository facts for creation places without another provider read. */
export async function readGithubTriageScopeDirectory(input: unknown, context: GithubTriageInvocationContext): Promise<
  TriageListScopeUnitsResultV1 & { repositories?: Extract<Awaited<ReturnType<typeof readGithubRepositoryDirectoryPage>>, { kind: 'page' }>['repositories'] }
> {
  const parsed = TriageSourceCredentialInputsV1.listScopeUnits.safeParse(input);
  if (!parsed.success) return { kind: 'failed', failure: INVALID_INPUT_FAILURE };
  const { draft, mode, cursor } = parsed.data;
  const resolved = resolveInstance(draft);
  if (!resolved.ok) return { kind: 'failed', failure: resolved.failure };
  const { selection, units = [] } = resolved.configuration;
  if (mode === 'configured') return { kind: 'page', status: 'complete', selection,
    sortFields: readGithubTriageSortFields(resolved.configuration),
    units: selection.kind === 'all' ? [] : selection.unitIds.map((id) => units.find((unit) => unit.id === id)
      ?? { id, label: id }) };
  const query = parsed.data.query?.trim() ?? '';
  const first = new URL(query === '' ? '/user/repos' : '/search/repositories', GITHUB_API_ORIGIN);
  first.searchParams.set('per_page', String(GITHUB_MAX_PAGE_SIZE_V1));
  if (query !== '') first.searchParams.set('q', query);
  const admits = (candidate: unknown): candidate is string => {
    if (typeof candidate !== 'string' || admitForgeRequestUrl(candidate, GITHUB_API_ORIGIN) === null) return false;
    const url = new URL(candidate);
    if (url.pathname !== first.pathname || !/^[1-9][0-9]*$/u.test(url.searchParams.get('page') ?? '')) return false;
    url.searchParams.delete('page'); url.searchParams.sort();
    const expected = new URL(first); expected.searchParams.sort();
    return url.search === expected.search;
  };
  let url = first.toString();
  if (cursor !== undefined) {
    const retained = decodeTriagePagingTokenV1(cursor.token);
    if (retained === null || retained.v !== 1 || retained.query !== query || retained.localInstanceKey !== draft.localInstanceKey
      || !pluginJsonValuesEqual(retained.binding, draft.binding) || !admits(retained.url)) return { kind: 'failed', failure: INVALID_INPUT_FAILURE };
    url = retained.url;
  }
  const opened = await openClient(draft, context);
  if (!opened.ok) return { kind: 'failed', failure: opened.failure };
  try {
    const page = await readGithubRepositoryDirectoryPage({ client: opened.client, url, now: () => context.invokedAtMs });
    if (page.kind === 'failed' && page.failure.class !== 'rateLimit') {
      return { kind: 'failed', failure: toTriageFailure(page.failure) };
    }
    // GitHub's repository search ranks by words and leaves forks and unindexed repositories out.
    // A name typed as owner/name is read directly, so it is always the first choice.
    const typed = cursor === undefined ? parseGithubRoutingToken(query) : null;
    const exact = typed === null ? null
      : await createGithubRepositoryReader({ client: opened.client, now: () => context.invokedAtMs }).read(typed);
    if (page.kind === 'failed' && exact?.kind !== 'readable') {
      return { kind: 'failed', failure: toTriageFailure(page.failure) };
    }
    const searchRepositories = page.kind === 'page' ? page.repositories : [];
    const repositories = exact?.kind !== 'readable' ? searchRepositories
      : [exact, ...searchRepositories.filter(repository => repository.repositoryId !== exact.repositoryId)];
    const projected = repositories.map(repository => {
      return TriageSourceScopeUnitV1Schema.safeParse({
        id: repository.repositoryKey, label: repository.repositoryKey, collisionScope: buildGithubCollisionScope(repository.repositoryId),
      });
    });
    const listed = projected.flatMap((unit) => unit?.success ? [unit.data] : []);
    if (page.kind === 'failed') return {
      kind: 'page', status: 'partial', selection, units: listed, failure: toTriageFailure(page.failure), repositories,
    };
    const next = page.nextUrl;
    const nextToken = next !== null && admits(next) ? encodeTriagePagingTokenV1({
      v: 1, binding: draft.binding, localInstanceKey: draft.localInstanceKey, query, url: next,
    }) : null;
    const incomplete = listed.length !== repositories.length || page.partial || next !== null;
    return {
      ...(incomplete
        ? { kind: 'page' as const, status: 'partial' as const, selection, units: listed, ...(nextToken === null ? {} : { nextCursor: { v: 1 as const, token: nextToken } }) }
        : { kind: 'page' as const, status: 'complete' as const, selection, units: listed }),
      repositories,
    };
  } catch (error) {
    context.signal.throwIfAborted();
    return { kind: 'failed', failure: toTriageFailure(classifyGithubTransportFailure(error)) };
  }
}

function resolveGithubTriageRoutingToken(
  lastKnownLocator: Readonly<{ routingToken?: unknown }> | undefined,
): string | null {
  const observedRoute = parseGithubRoutingToken(lastKnownLocator?.routingToken);
  return observedRoute === null ? null : buildGithubRepositoryKey(observedRoute);
}

function isGithubPullRequestEntryRef(entryRef: Readonly<{
  source: Readonly<{ pluginId: string; localId: string }>;
  kindId: string;
}>): boolean {
  return entryRef.source.pluginId === GITHUB_PLUGIN_ID
    && entryRef.source.localId === GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1
    && entryRef.kindId === 'pull-request';
}

function hasSameGithubLocalRef(
  left: GithubTriageEntryLocalRefV1,
  right: GithubTriageEntryLocalRefV1,
): boolean {
  return left.kindId === right.kindId
    && left.collisionScope === right.collisionScope
    && left.entryId === right.entryId;
}

const GIT_OBJECT_ID_PATTERN = /^[0-9a-fA-F]{7,64}$/u;

/**
 * Projects only the editable source-side facts GitHub returned from its one
 * current PR reread. The target/base repository and GitHub's synthetic PR ref
 * never enter this boundary.
 */
function toGithubReviewWorkspaceSourceTip(
  source: GithubPullRequestSourceTipV1,
): Readonly<{
  repository: Readonly<{
    kind: 'github';
    deployment: string;
    repository: string;
  }>;
  cloneUrl: string;
  branch: string;
  sourceHeadSha: string;
  fetchRef: string;
}> | null {
  // The source endpoint says which clone URL it means. It must at least agree
  // with the GitHub deployment it declares; a malformed or cross-origin URL is
  // not repaired into a guessed remote.
  let cloneUrl: URL;
  try {
    cloneUrl = new URL(source.cloneUrl);
  } catch {
    return null;
  }
  if (
    cloneUrl.origin !== GITHUB_TRIAGE_DEPLOYMENT_BASE_URL_V1
    || cloneUrl.username
    || cloneUrl.password
    || cloneUrl.search
    || cloneUrl.hash
    || buildGithubRepositoryKey({ owner: source.owner, name: source.name }) === null
    || !GIT_OBJECT_ID_PATTERN.test(source.sourceHeadSha)
  ) {
    return null;
  }
  return Object.freeze({
    repository: Object.freeze({
      kind: 'github' as const,
      deployment: GITHUB_TRIAGE_DEPLOYMENT_BASE_URL_V1,
      repository: `${source.owner}/${source.name}`,
    }),
    // Keep the provider-returned URL rather than constructing an equivalent
    // path: the generic SCM owner proves it matches a local source remote.
    cloneUrl: source.cloneUrl,
    branch: source.branch,
    sourceHeadSha: source.sourceHeadSha,
    fetchRef: `refs/heads/${source.branch}`,
  });
}

function mapGithubReviewWorkspaceMaterializationFailure(
  errorCode: string,
): Extract<
  TriagePrepareReviewWorkspaceResultV1,
  Readonly<{ kind: 'workspaceMismatch' | 'unavailable' }>
> {
  switch (errorCode) {
    case 'NOT_REPOSITORY':
    case 'INVALID_PATH':
    case 'REMOTE_NOT_FOUND':
      return Object.freeze({ kind: 'workspaceMismatch' as const });
    case SCM_OPERATION_ERROR_CODES.REMOTE_AUTH_REQUIRED:
      return Object.freeze({ kind: 'unavailable' as const, reason: 'account' as const,
        failure: { class: 'authentication' as const, code: errorCode } });
    default:
      return Object.freeze({ kind: 'unavailable' as const, reason: 'scmResolver' as const });
  }
}

type GithubReviewWorkspaceRequestV1 = Readonly<{
  instance: TriageVerifyReviewWorkspaceInputV1['instance'];
  entryRef: TriageVerifyReviewWorkspaceInputV1['entryRef'];
  lastKnownLocator: TriageVerifyReviewWorkspaceInputV1['lastKnownLocator'];
  observed: TriageVerifyReviewWorkspaceInputV1['observed'];
}>;

type GithubAuthorizedReviewWorkspaceV1 =
  | Readonly<{
    kind: 'authorized';
    sourceTip: NonNullable<ReturnType<typeof toGithubReviewWorkspaceSourceTip>>;
    targetRepository?: NonNullable<ReturnType<typeof toGithubReviewWorkspaceSourceTip>>['repository'];
    pullRequest: Readonly<{ number: number; title?: string }>;
    comparisonSource?: NonNullable<ReturnType<typeof buildGithubPullRequestComparisonSourceV1>>;
  }>
  | Readonly<{ kind: 'unavailable'; reason: 'account'; failure: TriageSourceFailureV1 }>
  | Readonly<{ kind: 'refused'; reason: 'instanceMoved' | 'pullRequestMoved' | 'observedHeadMoved' }>;

/** One provider authority path shared by initial preparation and final verification. */
async function authorizeGithubReviewWorkspace(
  request: GithubReviewWorkspaceRequestV1,
  context: GithubTriageInvocationContext,
  dependencies: GithubTriageOperationDependenciesV1,
): Promise<GithubAuthorizedReviewWorkspaceV1> {
  if (!isGithubPullRequestEntryRef(request.entryRef)) {
    return Object.freeze({ kind: 'refused' as const, reason: 'pullRequestMoved' as const });
  }
  const resolved = resolveInstance(request.instance);
  if (!resolved.ok) {
    return Object.freeze({ kind: 'refused' as const, reason: 'instanceMoved' as const });
  }
  const routingToken = resolveGithubTriageRoutingToken(request.lastKnownLocator);
  const route = routingToken === null ? null : parseGithubRoutingToken(routingToken);
  if (route === null) {
    return Object.freeze({ kind: 'refused' as const, reason: 'pullRequestMoved' as const });
  }
  const localRef: GithubTriageEntryLocalRefV1 = Object.freeze({
    kindId: 'pull-request',
    collisionScope: request.entryRef.collisionScope,
    entryId: request.entryRef.entryId,
  });
  const opened = await openClient(request.instance, context);
  context.signal.throwIfAborted();
  if (!opened.ok) return Object.freeze({ kind: 'unavailable' as const, reason: 'account' as const, failure: opened.failure });

  const reread = await readGithubPullRequest(
    localRef,
    route,
    createGithubRepositoryReader({
      client: opened.client,
      now: dependencies.now ?? (() => context.invokedAtMs),
    }),
    {
      client: opened.client,
      now: dependencies.now ?? (() => context.invokedAtMs),
      signal: context.signal,
    },
  );
  context.signal.throwIfAborted();
  if (reread.observation.kind === 'unresolved'
    && reread.observation.failure.code !== GITHUB_ROUTE_BODY_MISMATCH_FAILURE.code) {
    return { kind: 'unavailable', reason: 'account', failure: toTriageFailure(reread.observation.failure) };
  }
  if (
    reread.observation.kind !== 'present'
    || reread.facts === null
    || !hasSameGithubLocalRef(reread.observation.localRef, localRef)
    || reread.facts.reviewRevision === null
    || reread.facts.sourceTip === null
  ) {
    return Object.freeze({ kind: 'refused' as const, reason: 'pullRequestMoved' as const });
  }
  const revision = reread.facts.reviewRevision;
  const observed = request.observed;
  const revisionMoved = revision.baseSha !== observed.baseSha || revision.headSha !== observed.headSha
    || revision.nativeRevision !== observed.nativeRevision;
  if (observed.pinnedOccurrence === true) {
    if (observed.nativeRevision !== observed.headSha || !GIT_OBJECT_ID_PATTERN.test(observed.baseSha)
      || !GIT_OBJECT_ID_PATTERN.test(observed.headSha)) {
      return { kind: 'refused', reason: 'observedHeadMoved' };
    }
    const membership = await verifyGithubPullRequestComparisonMembership({
      route,
      base: { pinned: observed.baseSha, current: revision.baseSha },
      head: { pinned: observed.headSha, current: revision.headSha },
    }, { client: opened.client, now: dependencies.now ?? (() => context.invokedAtMs) });
    context.signal.throwIfAborted();
    if (!membership.ok) return { kind: 'unavailable', reason: 'account', failure: toTriageFailure(membership.failure) };
    if (!membership.value) return { kind: 'refused', reason: 'observedHeadMoved' };
  } else if (revisionMoved) {
    return Object.freeze({ kind: 'refused' as const, reason: 'observedHeadMoved' as const });
  }
  const sourceRepository = reread.facts.sourceTip;
  const sourceTip = toGithubReviewWorkspaceSourceTip(sourceRepository);
  if (sourceTip === null) {
    return Object.freeze({ kind: 'refused' as const, reason: 'pullRequestMoved' as const });
  }
  const comparisonSource = observed.pinnedOccurrence !== true ? null : buildGithubPullRequestComparisonSourceV1({
    instance: request.instance, localRef, routingToken, revision: observed,
  });
  return Object.freeze({
    kind: 'authorized' as const,
    ...(buildGithubRepositoryKey(sourceRepository) !== buildGithubRepositoryKey(route)
      ? { targetRepository: { ...sourceTip.repository, repository: `${route.owner}/${route.name}` } }
      : {}),
    sourceTip: comparisonSource === null ? sourceTip : {
      ...sourceTip, sourceHeadSha: observed.headSha, fetchRef: observed.headSha,
      // Different admitted heads may run concurrently on the same selected repository.
      branch: `review/pr-${reread.facts.number}/${observed.headSha}`,
    },
    ...(comparisonSource === null ? {} : { comparisonSource }),
    pullRequest: Object.freeze({ number: reread.facts.number,
      ...(reread.facts.title === null ? {} : { title: reread.facts.title }) }),
  });
}

export async function listGithubTriageInstancesOperation(
  input: unknown,
  context: GithubTriageInvocationContext,
  dependencies: GithubTriageOperationDependenciesV1 = {},
): Promise<TriageListInstancesResultV1> {
  const parsed = TriageListInstancesInputV1Schema.safeParse(input);
  if (!parsed.success) {
    return Object.freeze({ kind: 'failed' as const, failure: INVALID_INPUT_FAILURE });
  }
  return await listGithubTriageInstances(
    context,
    { now: dependencies.now ?? (() => context.invokedAtMs) },
  );
}

type GithubPublicScanPageV1 = Extract<TriageScanResultV1, Readonly<{ kind: 'page' }>>;

/** Final Action-envelope settlement for one source-minted GitHub scan page. */
export function settleGithubTriageScanPage(
  observations: GithubPublicScanPageV1['observations'],
  evidence: GithubPublicScanPageV1['evidence'],
  continuationToken: string,
): TriageScanResultV1 {
  const pageResult: TriageScanResultV1 = Object.freeze({
    kind: 'page' as const,
    observations,
    evidence,
    continuation: Object.freeze({ v: 1 as const, token: continuationToken }),
  });
  if (isExternalActionResultWithinResponseEnvelopeLimitV1(pageResult)) return pageResult;

  return Object.freeze({
    kind: 'complete' as const,
    observations,
    evidence: Object.freeze({
      kind: 'partial' as const,
      reason: 'continuation-unavailable' as const,
      ...(evidence.kind === 'partial' && evidence.failure !== undefined ? { failure: evidence.failure } : {}),
      ...(evidence.kind === 'partial' && evidence.omittedItemCount !== undefined
        ? { omittedItemCount: evidence.omittedItemCount }
        : {}),
    }),
  });
}

export async function scanGithubTriageSource(
  input: unknown,
  context: GithubTriageInvocationContext,
  dependencies: GithubTriageOperationDependenciesV1 = {},
): Promise<TriageScanResultV1> {
  const parsed = TriageSourceCredentialInputsV1.scan.safeParse(input);
  if (!parsed.success) {
    return Object.freeze({ kind: 'failed' as const, failure: INVALID_INPUT_FAILURE });
  }
  const scanInput = parsed.data;
  const resolved = resolveInstance(scanInput.instance);
  if (!resolved.ok) {
    return Object.freeze({ kind: 'failed' as const, failure: resolved.failure });
  }
  if (scanInput.sort !== undefined && !readGithubTriageSortFields(resolved.configuration).includes(scanInput.sort.field)) {
    return { kind: 'failed', failure: { class: 'unsupportedContract', code: 'unsupported-sort' } };
  }
  const opened = await openClient(scanInput.instance, context);
  if (!opened.ok) {
    return Object.freeze({ kind: 'failed' as const, failure: opened.failure });
  }

  const now = dependencies.now ?? (() => context.invokedAtMs);
  const repositories = createGithubRepositoryReader({ client: opened.client, now });
  const scanForge = async (page: TriageScanInputV1['page']): Promise<TriageScanResultV1> => {
    const result = await runGithubTriageScan({
      page: page.kind === 'initial' ? { kind: 'initial', limit: page.limit }
        : { kind: 'continuation', token: page.continuation.token },
      repositoryKeys: resolved.configuration.selection.kind === 'selected' ? resolved.configuration.selection.unitIds : null,
      scopeKey: deriveTriageConfiguredSourceInstanceDigestV1(scanInput.instance),
        ...(scanInput.query?.trim() ? { query: scanInput.query.trim() } : {}),
      ...(scanInput.sort === undefined ? {} : { sort: scanInput.sort }),
      ...(scanInput.completed?.kindIds.includes('issue') ? { completedSinceMs: scanInput.completed.sinceMs } : {}),
    }, { client: opened.client, now, signal: context.signal });
    if (result.kind === 'failed') return { kind: 'failed', failure: toTriageFailure(result.failure) };
    const observations = result.observations.map(toTriageScanObservation);
    const evidence = toTriageScanEvidence(result.evidence, result.laneFailures[0]);
    return result.kind === 'complete' ? { kind: 'complete', observations, evidence }
      : settleGithubTriageScanPage(observations, evidence, result.continuation);
  };
  const result = await scanGithubForgeWithAlerts({ instance: scanInput.instance, configuration: resolved.configuration,
    page: scanInput.page, client: opened.client, repositories, now, signal: context.signal, scanForge,
    ...(scanInput.sort === undefined ? {} : { sort: scanInput.sort }),
    ...(scanInput.query?.trim() ? { query: scanInput.query.trim() } : {}),
    ...(scanInput.completed?.kindIds.includes('issue') ? { completedSinceMs: scanInput.completed.sinceMs } : {}) });
  return result.kind === 'page' ? settleGithubTriageScanPage(result.observations, result.evidence, result.continuation.token) : result;
}

export async function getGithubTriageEntry(
  input: unknown,
  context: GithubTriageInvocationContext,
  dependencies: GithubTriageOperationDependenciesV1 = {},
): Promise<TriageGetResultV1> {
  const parsed = TriageSourceCredentialInputsV1.get.safeParse(input);
  if (!parsed.success) {
    // A `get` cannot report an unresolved observation without a valid local ref, so
    // an unparseable input is refused rather than answered about an unknown entry.
    throw new Error('github_triage_get_input_invalid');
  }
  const getInput = parsed.data;
  const unresolved = (failure: TriageSourceFailureV1): TriageGetResultV1 => Object.freeze({
    kind: 'unresolved' as const,
    localRef: getInput.localRef,
    failure: context.requestId === undefined || failure.requestId !== undefined
      ? failure : Object.freeze({ ...failure, requestId: context.requestId }),
  });
  const kindId = readGithubTriageKindId(getInput.localRef.kindId);
  const localRef: GithubTriageEntryLocalRefV1 | null = kindId === null ? null : Object.freeze({
    kindId,
    collisionScope: getInput.localRef.collisionScope,
    entryId: getInput.localRef.entryId,
  });
  if (localRef === null) {
    return unresolved({ class: 'unsupportedContract', code: 'github_kind_undeclared' });
  }

  const resolved = resolveInstance(getInput.instance);
  if (!resolved.ok) {
    return unresolved(resolved.failure);
  }
  // Use the observed locator when supplied. A locator-free pin resolves the
  // current repository at the source's exact-get owner, never from scan configuration.
  const routingToken = resolveGithubTriageRoutingToken(getInput.lastKnownLocator);
  if (routingToken === null && getInput.lastKnownLocator !== undefined) {
    return unresolved(toTriageFailure(GITHUB_MISSING_LOCATOR_FAILURE));
  }

  const opened = await openClient(getInput.instance, context);
  if (!opened.ok) {
    return unresolved(opened.failure);
  }

  const read = await runGithubTriageGet({ localRef, routingToken,
    ...(getInput.includeTaskFieldChoices === true ? { includeTaskFieldChoices: true as const } : {}),
    ...(getInput.summaryOnly === true ? { summaryOnly: true as const } : {}) }, {
    client: opened.client,
    now: dependencies.now ?? (() => context.invokedAtMs),
    signal: context.signal,
    readViewerLogin: () => readGithubViewerLogin(opened.client),
  });
  const result = toTriageGetResult(read.observation, getInput.instance);
  if (result.kind === 'unresolved') {
    return unresolved(localRef.kindId === 'issue' && result.failure.code === GITHUB_RESPONSE_FAILURE_CODE.notFound
      ? { ...result.failure, class: 'permission' }
      : result.failure);
  }
  return result.kind === 'present' && read.dispatchEvidence !== undefined
    ? withGithubSecurityAlertDispatchEvidence(result, read.dispatchEvidence)
    : result;
}

/**
 * Reauthorizes and rereads one selected GitHub pull request before it invokes
 * exactly one source-neutral local materialization action. GitHub owns all
 * provider/currentness facts above; generic SCM owns every filesystem, remote,
 * fetch and worktree decision below.
 */
export async function prepareGithubTriageReviewWorkspace(
  input: unknown,
  context: GithubTriageInvocationContext,
  dependencies: GithubTriageOperationDependenciesV1 = {},
): Promise<TriagePrepareReviewWorkspaceResultV1> {
  const parsed = TriageSourceCredentialInputsV1.prepareReviewWorkspace.safeParse(input);
  if (!parsed.success) return Object.freeze({ kind: 'unsupported' as const });
  const preparation = parsed.data;

  context.signal.throwIfAborted();
  if (preparation.workspace === undefined) {
    // No local state was selected, so no credential, network, local-SCM or
    // fallback path may be touched.
    return Object.freeze({ kind: 'workspaceRequired' as const });
  }
  if (!isGithubPullRequestEntryRef(preparation.entryRef)) {
    return Object.freeze({ kind: 'unsupported' as const });
  }
  const authorized = await authorizeGithubReviewWorkspace(preparation, context, dependencies);
  if (authorized.kind !== 'authorized') return authorized;

  const materialized = await executeTriageReviewWorkspaceActionV1({
    actions: context.services.actions,
    signal: context.signal,
    request: {
      cwd: preparation.workspace.rootPath,
      displayName: authorized.sourceTip.branch,
      sourceTip: authorized.sourceTip,
      ...(authorized.targetRepository ? { targetRepository: authorized.targetRepository } : {}),
      ...('account' in preparation.instance.binding ? { connectedAccount: {
        providerId: GITHUB_SCM_HOSTING_PROVIDER_ID,
        account: preparation.instance.binding.account,
      } } : {}),
    },
  });
  if (materialized === null) {
    return Object.freeze({ kind: 'unavailable' as const, reason: 'scmResolver' as const });
  }
  if (!materialized.success) {
    return mapGithubReviewWorkspaceMaterializationFailure(materialized.errorCode);
  }
  if ('verification' in materialized) {
    return Object.freeze({ kind: 'unavailable' as const, reason: 'scmResolver' as const });
  }
  return Object.freeze({
    kind: 'prepared' as const,
    repositoryPath: materialized.targetPath,
    branch: materialized.branchName,
    created: materialized.created,
    currentness: materialized.currentness,
    // The source transports the exact reread reference. Generic SCM/Reviews
    // remains the one parser and validity owner for the reference grammar.
    pullRequest: authorized.pullRequest,
    ...(authorized.comparisonSource === undefined ? {} : { comparisonSource: authorized.comparisonSource }),
  });
}

/**
 * Reauthorizes the exact provider revision and then asks the canonical SCM
 * owner to resolve the prepared or accepted checkout's local HEAD. Verification is
 * a read arm of the incumbent materialization Action: it never fetches, moves,
 * recreates, or substitutes a workspace.
 */
export async function verifyGithubTriageReviewWorkspace(
  input: unknown,
  context: GithubTriageInvocationContext,
  dependencies: GithubTriageOperationDependenciesV1 = {},
): Promise<TriageVerifyReviewWorkspaceResultV1> {
  const parsed = TriageSourceCredentialInputsV1.verifyReviewWorkspace.safeParse(input);
  if (!parsed.success) {
    return Object.freeze({ kind: 'refused' as const, reason: 'pullRequestMoved' as const });
  }
  const verification = parsed.data;
  context.signal.throwIfAborted();

  const authorized = await authorizeGithubReviewWorkspace(verification, context, dependencies);
  if (authorized.kind !== 'authorized') return authorized;
  if (
    !('kind' in verification.prepared)
    // Display metadata can change without moving the selected pull request.
    && authorized.pullRequest.number !== (isRecord(verification.prepared.pullRequest)
      ? verification.prepared.pullRequest.number : undefined)
  ) {
    return Object.freeze({ kind: 'refused' as const, reason: 'pullRequestMoved' as const });
  }

  const localResult = await executeTriageReviewWorkspaceActionV1({
    actions: context.services.actions,
    signal: context.signal,
    request: {
      cwd: verification.workspace.rootPath,
      displayName: authorized.sourceTip.branch,
      sourceTip: authorized.sourceTip,
      verification: { targetPath: verification.prepared.repositoryPath },
    },
  });
  if (localResult === null) {
    return Object.freeze({ kind: 'unavailable' as const, reason: 'scmResolver' as const });
  }
  if (!localResult.success) {
    return mapGithubReviewWorkspaceMaterializationFailure(localResult.errorCode);
  }
  if (!('verification' in localResult)) {
    return Object.freeze({ kind: 'unavailable' as const, reason: 'scmResolver' as const });
  }
  const resolved = readScmWorkspaceVerification(localResult.verification);
  if (resolved === null) {
    return Object.freeze({ kind: 'unavailable' as const, reason: 'scmResolver' as const });
  }
  if (resolved.targetPath !== verification.prepared.repositoryPath) {
    return Object.freeze({ kind: 'workspaceMismatch' as const });
  }
  if (resolved.sourceHeadSha.toLowerCase() !== authorized.sourceTip.sourceHeadSha.toLowerCase()) {
    return Object.freeze({ kind: 'refused' as const, reason: 'observedHeadMoved' as const });
  }
  return Object.freeze({ kind: 'verified' as const, pullRequest: authorized.pullRequest });
}
