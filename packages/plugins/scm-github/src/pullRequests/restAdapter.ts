import type {
  HostingProviderPullRequestCheckoutReferenceInput as ScmHostingProviderPullRequestCheckoutReferenceInput,
  HostingProviderPullRequestCheckoutReferenceMetadata as ScmHostingProviderPullRequestCheckoutReferenceMetadata,
  HostingProviderPullRequestCreateInput as ScmHostingProviderPullRequestCreateInput,
  HostingProviderPullRequestGetInput as ScmHostingProviderPullRequestGetInput,
  HostingProviderPullRequestListInput as ScmHostingProviderPullRequestListInput,
  HostingProviderRuntimeServices as ScmHostingProviderRuntimeServices,
} from '@happier-dev/plugin-sdk/scm/hosting';
import type {
  ScmHostingProviderRef,
  ForgeHttpErrorContext as ScmForgeHttpErrorContext,
  ForgeHttpFetcher as ScmForgeHttpFetcher,
  ForgeHttpResponse as ScmForgeHttpResponse } from '@happier-dev/plugin-sdk/scm/hosting';
import type {
  ScmPullRequestState,
  ScmPullRequestSummary,
} from '@happier-dev/plugin-sdk/scm';
import { ScmCommitOidSchema } from '@happier-dev/plugin-sdk/scm';
import type { ConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';

import { createGithubRequestHeaders } from '../observations/githubRequestHeaders.js';
import { readGithubDecodedResponseFacts, type GithubApiMethodV1 } from '../observations/githubApiClient.js';
import { requestGithubAccountForgeJsonV1, requestGithubAccountForgeResponseV1 } from '../observations/githubForgeHttpFetcher.js';
import {
  classifyGithubResponseFacts,
  isGithubInaccessibleResourceFailure,
  type GithubResponseFailureV1,
} from '../observations/githubResponseFailure.js';
import { sendGithubGraphqlRequest } from '../triage/mutations/graphql.js';
import { GITHUB_API_ORIGIN } from '../observations/githubProviderContracts.js';
import {
  readGithubChangedFilesPage, readGithubPullRequestComparisonEndpoints, verifyGithubPullRequestComparisonMembership,
  type GithubDetailReadDependenciesV1,
} from '../triage/detail/reads.js';
import { GITHUB_CHANGED_FILES_PAGE_SIZE_V1 } from '../triage/detail/routes.js';
import { parseGithubRoutingToken } from '../triage/locator.js';

import { resolveGithubCheckoutReferenceFromPullRequest } from './checkoutReference.js';
import {
  createGithubAuthRequiredError,
  createGithubCommandFailedError,
  createGithubNotFoundError,
  createGithubRateLimitedError,
} from './errors.js';
import { mapGithubPullRequest, readGithubString } from './mapping.js';

type GithubRestResponse = ScmForgeHttpResponse;

export type GithubRestFetcher = ScmForgeHttpFetcher;

export type GithubRestTokenResolution =
  | Readonly<{
    kind: 'available';
    token: string;
    profileKey?: string;
    account?: ConnectedAccountRef;
  }>
  | Readonly<{
    kind: 'missing';
    reason: string;
  }>;

export type GithubRestTokenResolver = (input: Readonly<{
  providerId: string;
  host: string;
  provider: ScmHostingProviderRef;
  runtimeServices?: ScmHostingProviderRuntimeServices;
  signal?: AbortSignal;
}>) => Promise<GithubRestTokenResolution>;

export type GithubRestPullRequestAdapter = Readonly<{
  getPullRequestAuthProfileKey(input: Readonly<{ provider: ScmHostingProviderRef }>): string | null;
  listPullRequests(input: ScmHostingProviderPullRequestListInput): Promise<readonly ScmPullRequestSummary[]>;
  getPullRequest(input: ScmHostingProviderPullRequestGetInput): Promise<ScmPullRequestSummary | null>;
  readPullRequestChangedPaths(input: Readonly<{
    provider: ScmHostingProviderRef;
    number: number;
    headSha: string;
    runtimeServices?: ScmHostingProviderRuntimeServices;
    signal?: AbortSignal;
  }>): Promise<Readonly<{ complete: true; paths: readonly string[] }> | Readonly<{ complete: false }>>;
  createPullRequest(input: ScmHostingProviderPullRequestCreateInput): Promise<ScmPullRequestSummary>;
  resolvePullRequestCheckoutReference(
    input: ScmHostingProviderPullRequestCheckoutReferenceInput
  ): Promise<ScmHostingProviderPullRequestCheckoutReferenceMetadata>;
}>;

const GITHUB_DOT_COM_HOST = 'github.com';

const MERGED_COMMIT_QUERY = `query PullRequestMergeCommit($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { mergeCommit { oid } }
  }
}`;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function defaultRuntimeTokenResolver(input: Parameters<GithubRestTokenResolver>[0]): Promise<GithubRestTokenResolution> {
  const resolver = input.runtimeServices?.resolveScmHostingTokenMaterialization;
  if (!resolver) {
    return { kind: 'missing', reason: 'credential_unavailable' };
  }
  const result = await resolver({
    kind: 'scm_hosting_token',
    providerId: input.providerId,
    host: input.host,
    provider: input.provider,
  }, input.signal ? { signal: input.signal } : undefined);
  if (result.kind !== 'available') {
    return { kind: 'missing', reason: result.reason };
  }
  return {
    kind: 'available',
    token: result.token,
    ...(result.profileKey ? { profileKey: result.profileKey } : {}),
    ...(result.account ? { account: result.account } : {}),
  };
}

function defaultFetcher(url: string, init?: RequestInit): Promise<GithubRestResponse> {
  return fetch(url, init);
}

function resolveProviderHost(provider: ScmHostingProviderRef): string {
  try {
    const parsed = new URL(provider.baseUrl);
    if (
      parsed.protocol !== 'https:'
      || parsed.username
      || parsed.password
      || parsed.port
      || parsed.pathname.replace(/\/+$/, '') !== ''
      || parsed.search
      || parsed.hash
    ) {
      return '';
    }
    return parsed.hostname.toLowerCase();
  } catch {
    return '';
  }
}

function requireNameWithOwner(provider: ScmHostingProviderRef): string {
  const value = provider.nameWithOwner?.trim();
  if (!value) {
    throw createGithubCommandFailedError('GitHub repository owner/name is unavailable');
  }
  return value.split('/').map((segment) => encodeURIComponent(segment)).join('/');
}

function readNameWithOwnerSegments(nameWithOwner: string | undefined): readonly [string, string] | null {
  const value = nameWithOwner?.trim();
  if (!value) return null;
  const segments = value.split('/');
  if (segments.length !== 2 || !segments[0]?.trim() || !segments[1]?.trim()) return null;
  return [segments[0].trim().toLowerCase(), segments[1].trim().toLowerCase()];
}

function apiBaseUrl(provider: ScmHostingProviderRef): string {
  const host = resolveProviderHost(provider);
  if (!host) {
    throw createGithubAuthRequiredError('GitHub requires a valid HTTPS repository origin');
  }
  return host === GITHUB_DOT_COM_HOST ? 'https://api.github.com' : `https://${host}/api/v3`;
}

function pullsUrl(input: ScmHostingProviderPullRequestListInput): string {
  const params = new URLSearchParams({
    state: mapGithubRestState(input.state),
  });
  if (input.base) params.set('base', input.base);
  if (input.head) {
    if (input.head.includes(':')) {
      params.set('head', input.head);
    } else {
      const repository = readNameWithOwnerSegments(input.headRepositoryNameWithOwner ?? input.provider.nameWithOwner);
      if (!repository) throw createGithubCommandFailedError('GitHub head repository owner/name is unavailable');
      params.set('head', `${repository[0]}:${input.head}`);
    }
  }
  return `${apiBaseUrl(input.provider)}/repos/${requireNameWithOwner(input.provider)}/pulls?${params.toString()}`;
}

function pullUrl(input: Readonly<{ provider: ScmHostingProviderRef; number: number }>): string {
  return `${apiBaseUrl(input.provider)}/repos/${requireNameWithOwner(input.provider)}/pulls/${input.number}`;
}

function repositoryUrl(provider: ScmHostingProviderRef): string {
  return `${apiBaseUrl(provider)}/repos/${requireNameWithOwner(provider)}`;
}

function mapGithubRestState(state: ScmPullRequestState | undefined): string {
  if (state === 'closed' || state === 'merged') return 'closed';
  return 'open';
}

function buildHeaders(token: string): Record<string, string> {
  return createGithubRequestHeaders({ authorization: `Bearer ${token}` });
}

async function resolveToken(
  provider: ScmHostingProviderRef,
  resolver: GithubRestTokenResolver,
  runtimeServices?: ScmHostingProviderRuntimeServices,
  signal?: AbortSignal,
): Promise<Readonly<{ token: string; profileKey?: string; account?: ConnectedAccountRef }>> {
  const host = resolveProviderHost(provider);
  if (!host) {
    throw createGithubAuthRequiredError('GitHub requires a valid HTTPS repository origin');
  }
  const result = await resolver({
    providerId: provider.id,
    host,
    provider,
    ...(runtimeServices ? { runtimeServices } : {}),
    ...(signal ? { signal } : {}),
  });
  if (result.kind !== 'available' || !result.token.trim()) {
    throw createGithubAuthRequiredError();
  }
  return {
    token: result.token.trim(),
    ...(result.profileKey ? { profileKey: result.profileKey } : {}),
    ...(result.account ? { account: result.account } : {}),
  };
}

/**
 * Names the shared GitHub classifier's answer in the SCM operation vocabulary.
 * The ladder itself lives with the other GitHub consumers: restating it here is
 * how an exhausted rate limit — GitHub's own `403` with `x-ratelimit-remaining:
 * 0` — came to be reported as a credential failure that sends the owner to
 * reconnect a working account.
 */
function mapGithubPullRequestFailure(failure: GithubResponseFailureV1, message: string): Error {
  return failure.class === 'rateLimit'
    ? createGithubRateLimitedError(failure.retryNotBeforeMs)
    : failure.class === 'authentication' || failure.class === 'permission'
      ? createGithubAuthRequiredError('GitHub pull request authentication failed')
      : isGithubInaccessibleResourceFailure(failure)
        ? createGithubNotFoundError()
        : createGithubCommandFailedError(message);
}

function mapGithubRestError(context: ScmForgeHttpErrorContext): Error {
  const now = Date.now();
  const facts = readGithubDecodedResponseFacts({
    status: context.status,
    headers: context.response.headers,
    body: context.body,
  });
  const failure = classifyGithubResponseFacts(facts, now);
  // A withheld permission stays an authentication repair here: the owner fixes it
  // by reconnecting an account whose scopes cover the operation.
  const error = mapGithubPullRequestFailure(failure,
    [`GitHub REST request failed with status ${context.status || context.statusText}`, ...facts.messages].join('. '));
  // A definite client rejection cannot have created a PR. Transport loss,
  // server errors and HTTP request timeout retain uncertain-effect semantics.
  return Object.assign(error, {
    effectNotApplied: context.status >= 400 && context.status < 500 && context.status !== 408,
  });
}

function readPullRequestNumberFromProviderUrl(provider: ScmHostingProviderRef, url: string): number | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== resolveProviderHost(provider)) return null;
    const nameWithOwner = readNameWithOwnerSegments(provider.nameWithOwner);
    if (!nameWithOwner) return null;
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length < 4) return null;
    if (segments[0]?.toLowerCase() !== nameWithOwner[0] || segments[1]?.toLowerCase() !== nameWithOwner[1]) return null;
    if (segments[2] !== 'pull') return null;
    const number = Number(segments[3]);
    return Number.isInteger(number) && number > 0 ? number : null;
  } catch {
    return null;
  }
}

function readReferenceNumber(input: ScmHostingProviderPullRequestGetInput): number | null {
  const reference = input.reference as Readonly<{
    number?: unknown;
    url?: unknown;
  }>;
  if (typeof reference.number === 'number') return reference.number;
  if (typeof reference.url === 'string') return readPullRequestNumberFromProviderUrl(input.provider, reference.url);
  return null;
}

function providerAuthProfileScopeKey(provider: ScmHostingProviderRef): string {
  return [
    provider.id,
    provider.kind,
    provider.baseUrl,
    provider.nameWithOwner ?? '',
  ].join('\0');
}

export function createGithubRestAdapter(params?: Readonly<{
  fetcher?: GithubRestFetcher;
  resolveToken?: GithubRestTokenResolver;
}>): GithubRestPullRequestAdapter {
  const fetcher = params?.fetcher ?? defaultFetcher;
  const tokenResolver = params?.resolveToken ?? defaultRuntimeTokenResolver;
  const profileKeyByProvider = new Map<string, string | null>();
  const adapterLifetime = {};

  async function resolveRequestAuth(
    provider: ScmHostingProviderRef,
    runtimeServices?: ScmHostingProviderRuntimeServices,
    signal?: AbortSignal,
  ) {
    const auth = await resolveToken(provider, tokenResolver, runtimeServices, signal);
    profileKeyByProvider.set(providerAuthProfileScopeKey(provider), auth.profileKey ?? null);
    return auth;
  }

  async function requestJson(
    provider: ScmHostingProviderRef,
    url: string,
    init?: Readonly<{ method?: GithubApiMethodV1; body?: string }>,
    runtimeServices?: ScmHostingProviderRuntimeServices,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const auth = await resolveRequestAuth(provider, runtimeServices, signal);
    return requestGithubAccountForgeJsonV1({
      url,
      ...init,
      ...(signal ? { signal } : {}),
      headers: buildHeaders(auth.token),
      auth,
      executionOrigin: new URL(apiBaseUrl(provider)).origin,
      lifetime: adapterLifetime,
      fetcher,
      mapError: mapGithubRestError,
    });
  }

  async function detailReadDependencies(input: Readonly<{
    provider: ScmHostingProviderRef; runtimeServices?: ScmHostingProviderRuntimeServices; signal?: AbortSignal;
  }>): Promise<GithubDetailReadDependenciesV1> {
    const apiBase = apiBaseUrl(input.provider);
    const executionOrigin = new URL(apiBase).origin;
    const auth = await resolveRequestAuth(input.provider, input.runtimeServices, input.signal);
    return {
      now: Date.now,
      client: {
        request: ({ url }) => {
          const { pathname, search } = new URL(url, GITHUB_API_ORIGIN);
          return requestGithubAccountForgeResponseV1({
            url: `${apiBase}${pathname}${search}`,
            auth, executionOrigin, headers: buildHeaders(auth.token), lifetime: adapterLifetime, fetcher,
            ...(input.signal ? { signal: input.signal } : {}),
          });
        },
      },
    };
  }

  const readPullRequestChangedPaths: GithubRestPullRequestAdapter['readPullRequestChangedPaths'] = async input => {
    const route = parseGithubRoutingToken(input.provider.nameWithOwner);
    if (apiBaseUrl(input.provider) !== GITHUB_API_ORIGIN || route === null) return { complete: false };
    const dependencies = await detailReadDependencies(input);
    const pull = { route, entryNumber: String(input.number) };
    const before = await readGithubPullRequestComparisonEndpoints(pull, dependencies);
    input.signal?.throwIfAborted();
    if (!before.ok || before.value.headOid !== input.headSha.toLowerCase()) return { complete: false };
    const { repositoryId, baseOid, headOid, totalFileCount } = before.value;
    const currentPaths = new Set<string>();
    const paths = new Set<string>();
    let page: number | null = 1;
    while (page !== null) {
      const read = await readGithubChangedFilesPage({
        ...pull, repositoryId, page, perPage: GITHUB_CHANGED_FILES_PAGE_SIZE_V1,
      }, dependencies);
      input.signal?.throwIfAborted();
      if (!read.ok || read.value.incomplete !== null || read.value.omittedRowCount !== 0) return { complete: false };
      for (const row of read.value.rows) {
        if (currentPaths.has(row.path) || (row.status === 'renamed' && row.previousPath === undefined)) {
          return { complete: false };
        }
        currentPaths.add(row.path);
        paths.add(row.path);
        if (row.previousPath !== undefined) paths.add(row.previousPath);
      }
      page = read.value.nextPage;
    }
    if (currentPaths.size !== totalFileCount) return { complete: false };
    const after = await readGithubPullRequestComparisonEndpoints({ ...pull, repositoryId }, dependencies);
    input.signal?.throwIfAborted();
    if (!after.ok || after.value.headOid !== headOid || after.value.baseOid !== baseOid
      || after.value.totalFileCount !== totalFileCount) return { complete: false };
    return { complete: true, paths: [...paths] };
  };

  async function readMergedCommitSha(input: ScmHostingProviderPullRequestGetInput, number: number): Promise<string | null> {
    const repository = readNameWithOwnerSegments(input.provider.nameWithOwner);
    if (repository === null) return null;
    const auth = await resolveRequestAuth(input.provider, input.runtimeServices, input.signal);
    const result = await sendGithubGraphqlRequest({
      query: MERGED_COMMIT_QUERY,
      variables: { owner: repository[0], name: repository[1], number },
      apiBaseUrl: apiBaseUrl(input.provider),
      readOnlyGraphql: true,
    }, {
      now: Date.now,
      client: {
        request: (request) => requestGithubAccountForgeResponseV1({
          url: request.url,
          method: request.method,
          headers: { ...buildHeaders(auth.token), ...request.headers },
          ...(request.body === undefined ? {} : { body: new TextDecoder().decode(request.body) }),
          ...(input.signal ? { signal: input.signal } : {}),
          readOnlyGraphql: request.readOnlyGraphql,
          auth,
          executionOrigin: new URL(apiBaseUrl(input.provider)).origin,
          lifetime: adapterLifetime,
          fetcher,
        }),
      },
    });
    if (!result.ok) {
      input.signal?.throwIfAborted();
      throw mapGithubPullRequestFailure(result.failure, 'GitHub merge commit read failed');
    }
    const rawRepository = result.data.repository;
    const pullRequest = isRecord(rawRepository) ? rawRepository.pullRequest : null;
    const mergeCommit = isRecord(pullRequest) ? pullRequest.mergeCommit : null;
    return isRecord(mergeCommit) ? readGithubString(mergeCommit.oid) : null;
  }

  async function getPullRequest(input: ScmHostingProviderPullRequestGetInput): Promise<ScmPullRequestSummary | null> {
    const number = readReferenceNumber(input);
    if (number) {
      const raw = await requestJson(input.provider, pullUrl({ provider: input.provider, number }), { method: 'GET' }, input.runtimeServices, input.signal);
      const pullRequest = mapGithubPullRequest(input.provider, raw);
      if (pullRequest?.state !== 'merged') return pullRequest;
      // GitHub can report a merged REST PR with merge_commit_sha: null while
      // GraphQL still exposes the authoritative mergeCommit (SWEEP-A1 PR1).
      const mergeCommitSha = pullRequest.mergeCommitSha ?? await readMergedCommitSha(input, number);
      if (mergeCommitSha === null) return pullRequest;
      const merged = pullRequest.mergeCommitSha ? pullRequest : { ...pullRequest, mergeCommitSha };
      const pin = ScmCommitOidSchema.safeParse(input.reference.returnedHeadSha);
      const { headSha } = merged;
      if (!pin.success || !headSha || pin.data === headSha) return merged;
      const route = parseGithubRoutingToken(input.provider.nameWithOwner);
      if (route === null) throw createGithubCommandFailedError('GitHub pull request comparison is unavailable');
      const membership = await verifyGithubPullRequestComparisonMembership({
        route, head: { pinned: pin.data, current: headSha },
      }, await detailReadDependencies(input));
      input.signal?.throwIfAborted();
      if (!membership.ok) throw mapGithubPullRequestFailure(membership.failure, 'GitHub pull request comparison failed');
      return { ...merged, mergeCommitSha, containsReturnedHead: membership.value };
    }
    const reference = input.reference as Readonly<{ headBranch?: unknown }>;
    if (typeof reference.headBranch === 'string') {
      const matches = await listPullRequests({
        provider: input.provider,
        head: reference.headBranch,
        state: 'open',
        ...(input.runtimeServices ? { runtimeServices: input.runtimeServices } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
      });
      return matches[0] ?? null;
    }
    return null;
  }

  async function listPullRequests(input: ScmHostingProviderPullRequestListInput): Promise<readonly ScmPullRequestSummary[]> {
    const raw = await requestJson(input.provider, pullsUrl(input), { method: 'GET' }, input.runtimeServices, input.signal);
    return (Array.isArray(raw) ? raw : [])
      .map((item) => mapGithubPullRequest(input.provider, item))
      .filter((item): item is ScmPullRequestSummary => item !== null);
  }

  return Object.freeze({
    getPullRequestAuthProfileKey(input) {
      return profileKeyByProvider.get(providerAuthProfileScopeKey(input.provider)) ?? null;
    },
    listPullRequests,
    getPullRequest,
    readPullRequestChangedPaths,
    async createPullRequest(input) {
      const raw = await requestJson(
        input.provider,
        `${apiBaseUrl(input.provider)}/repos/${requireNameWithOwner(input.provider)}/pulls`,
        {
          method: 'POST',
          body: JSON.stringify({
            base: input.base,
            head: input.head,
            title: input.title,
            body: input.body ?? '',
            ...(input.draft ? { draft: true } : {}),
          }),
        },
        input.runtimeServices,
        input.signal,
      );
      const pullRequest = mapGithubPullRequest(input.provider, raw);
      if (!pullRequest) throw createGithubCommandFailedError('GitHub returned an invalid pull request payload');
      return pullRequest;
    },
    async resolvePullRequestCheckoutReference(input) {
      const pullRequest = await getPullRequest(input);
      if (!pullRequest) throw createGithubNotFoundError();
      return resolveGithubCheckoutReferenceFromPullRequest(pullRequest);
    },
  });
}
