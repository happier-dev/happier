import { computeCanonicalDomainSeparatedDigest, PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { deploymentPreviewHeadNeedsRedeployV1 } from '@happier-dev/plugin-sdk/protocol';
import { normalizeScmHostingRepositoryIdentity, sameScmHostingRepositoryIdentity } from '@happier-dev/plugin-sdk/scm';
import { readTriageResponseHeaderV1 } from '@happier-dev/triage-protocol/v1';
import { GithubCiReadError } from '../actions/reads.js';
import { readValidatedGithubFollowUpPage } from '../triage/scan/link.js';
import { decodeGithubJsonResponse, type GithubApiClientV1 } from './githubApiClient.js';
import type { GithubRepositorySourceConfigV1 } from './githubProviderContracts.js';
import { githubRepositoryUrl } from './githubRepositoryResolution.js';
import { classifyGithubResponseFailure } from './githubResponseFailure.js';
import { normalizeGithubPullRequestLifecycle } from './githubWebhookNormalization.js';

import type { GithubAutomationEventSourceDefinitionV1 } from './githubAutomationEventObserver.js';

type Template = NonNullable<GithubAutomationEventSourceDefinitionV1['deploymentPreview']>;
type NormalizedPullRequest = NonNullable<ReturnType<typeof normalizeGithubPullRequestLifecycle>>;
type OpenPullRequest = Readonly<{ pullRequest: NormalizedPullRequest; updatedAtMs: number | null }>;
type HeadUpdate = Readonly<{
  pullRequest: NormalizedPullRequest;
  occurrenceId: string;
}>;

type OpenPullRequestList = Readonly<{
  pullRequests: ReadonlyMap<number, OpenPullRequest>;
  unreadableIds: ReadonlySet<string | null>;
}>;

export type GithubOpenPreviewPullRequestCacheV1 = Readonly<{
  etag: string;
  list: OpenPullRequestList;
}>;

export type GithubOpenPreviewPullRequestCacheBoxV1 = {
  current: GithubOpenPreviewPullRequestCacheV1 | null;
};

const OPEN_PREVIEW_PULL_REQUESTS_PAGE_SIZE = 100;

function openPullRequestsInitialUrl(repository: GithubRepositorySourceConfigV1): string {
  const url = new URL(`${githubRepositoryUrl(repository)}/pulls`);
  url.searchParams.set('state', 'open');
  url.searchParams.set('per_page', String(OPEN_PREVIEW_PULL_REQUESTS_PAGE_SIZE));
  return url.toString();
}

export async function readGithubPullRequest(client: GithubApiClientV1, repository: GithubRepositorySourceConfigV1, number: number): Promise<unknown> {
  const response = await client.request({ url: `${githubRepositoryUrl(repository)}/pulls/${number}` });
  if (response.status !== 200) throw new GithubCiReadError(classifyGithubResponseFailure(response, Date.now()));
  return decodeGithubJsonResponse(response);
}

/** Single-PR read for explicit enrollment checks (e.g. prepareGithubPreviewSourceRead). */
export async function readGithubSingleOpenPreviewPullRequest(
  client: GithubApiClientV1,
  repository: GithubRepositorySourceConfigV1,
  number: number,
  id: string,
): Promise<NormalizedPullRequest | null> {
  const identity = normalizeScmHostingRepositoryIdentity({
    kind: 'github', deployment: 'https://github.com', repository: repository.nameWithOwner,
  });
  if (!identity) return null;
  const value = await readGithubPullRequest(client, repository, number);
  if (typeof value !== 'object' || value === null || !('state' in value)) {
    throw new Error('GitHub pull request response is missing its state');
  }
  if (value.state === 'closed') return null;
  if (value.state !== 'open') throw new Error('GitHub pull request response has an unsupported state');
  const pullRequest = normalizeGithubPullRequestLifecycle(value, 'synchronize');
  return pullRequest?.number === number && pullRequest.id === id
    && sameScmHostingRepositoryIdentity(pullRequest.baseRepository, identity)
    ? pullRequest : null;
}

/** One paginated `/pulls?state=open` read per polling attempt (with `If-None-Match` -> `304` on idle), shared by lifecycle and serving-head reconciliation. */
export function createGithubOpenPreviewPullRequestReader(
  client: GithubApiClientV1,
  repository: GithubRepositorySourceConfigV1,
  options?: Readonly<{ cache?: GithubOpenPreviewPullRequestCacheBoxV1 }>,
) {
  let loadPromise: Promise<OpenPullRequestList> | undefined;

  async function loadOpenPullRequests(): Promise<OpenPullRequestList> {
    const cache = options?.cache;
    const cached = cache?.current ?? null;
    const pullRequests = new Map<number, OpenPullRequest>();
    const pullRequestIds = new Set<string>();
    const unreadableIds = new Set<string | null>();
    let url: string | null = openPullRequestsInitialUrl(repository);
    let pageCount = 0;
    let firstPageEtag: string | null = null;

    while (url !== null) {
      const ifNoneMatch = pageCount === 0 ? cached?.etag ?? null : null;
      const response = await client.request({
        url,
        ...(ifNoneMatch === null ? {} : { headers: { 'If-None-Match': ifNoneMatch } }),
      });
      if (response.status === 304) {
        if (ifNoneMatch === null || cached === null) {
          throw new Error('GitHub open pull requests returned an unvalidated 304');
        }
        return cached.list;
      }
      if (response.status !== 200) throw new GithubCiReadError(classifyGithubResponseFailure(response, Date.now()));
      const payload = decodeGithubJsonResponse(response);
      if (!Array.isArray(payload)) {
        throw new Error('GitHub open pull requests response is not an array');
      }
      for (const row of payload as readonly unknown[]) {
        const id = typeof row === 'object' && row !== null && 'id' in row
          && typeof row.id === 'number' && Number.isSafeInteger(row.id) && row.id > 0 ? String(row.id) : null;
        if (typeof row === 'object' && row !== null && 'state' in row && row.state === 'closed') continue;
        let pullRequest: NormalizedPullRequest | null = null;
        try {
          if (typeof row === 'object' && row !== null && 'state' in row && row.state === 'open') {
            pullRequest = normalizeGithubPullRequestLifecycle(row, 'synchronize');
          }
        } catch {
          // A single unreadable record does not invalidate the other rows in the completed walk.
        }
        if (!pullRequest || pullRequest.baseRepositoryId !== repository.repositoryId) {
          unreadableIds.add(id);
          continue;
        }
        if (pullRequests.has(pullRequest.number) || pullRequestIds.has(pullRequest.id)) {
          throw new Error('GitHub open pull requests returned duplicate pull requests');
        }
        pullRequestIds.add(pullRequest.id);
        const updatedAt = typeof row === 'object' && row !== null && 'updated_at' in row ? row.updated_at : undefined;
        const updatedAtMs = typeof updatedAt === 'string' ? Date.parse(updatedAt) : NaN;
        pullRequests.set(pullRequest.number, {
          pullRequest, updatedAtMs: Number.isSafeInteger(updatedAtMs) && updatedAtMs >= 0 ? updatedAtMs : null,
        });
      }
      if (pageCount === 0) {
        firstPageEtag = readTriageResponseHeaderV1(response.headers, 'etag');
      }
      pageCount += 1;
      const next = readValidatedGithubFollowUpPage(response.headers, url, repository.repositoryId);
      if (next.kind === 'invalid') {
        throw new Error('GitHub open pull requests returned an invalid next page');
      }
      url = next.kind === 'next' ? next.url : null;
    }

    const list = { pullRequests, unreadableIds };
    if (cache) {
      cache.current = pageCount === 1 && firstPageEtag !== null
        ? Object.freeze({ etag: firstPageEtag, list })
        : null;
    }
    return list;
  }

  const readAll = () => loadPromise ??= loadOpenPullRequests();
  return Object.assign(async (number: number, id: string) => {
    const { pullRequests, unreadableIds } = await readAll();
    const pullRequest = pullRequests.get(number)?.pullRequest;
    if (pullRequest?.id === id) return pullRequest;
    if (unreadableIds.has(id) || unreadableIds.has(null)) throw new Error('GitHub open pull request is unreadable');
    return null;
  }, { readAll });
}

/** The current pull attempt owns all of these reads. Ordinary repository Event sources do not have a template. */
export async function readGithubPreviewHeadUpdates(input: Readonly<{
  context: PluginInvocationContext;
  readOpenPullRequest: (number: number, id: string) => Promise<NormalizedPullRequest | null>;
  repository: GithubRepositorySourceConfigV1;
  templates: readonly Template[];
}>): Promise<ReadonlyMap<string, readonly HeadUpdate[]>> {
  const { context, repository } = input;
  const updates = new Map<string, HeadUpdate[]>();
  if (!input.templates.length) return updates;
  const identity = normalizeScmHostingRepositoryIdentity({
    kind: 'github', deployment: 'https://github.com', repository: repository.nameWithOwner,
  });
  if (identity === null) return updates;
  const templates = new Map(input.templates.map(template => [JSON.stringify([template.serverId, template.environmentId]), template]));
  const perTemplate = await Promise.all([...templates.entries()].map(async ([key, template]) => {
    const observations: HeadUpdate[] = [];
    let cursor: string | undefined;
    do {
      const page = await context.services.actions.execute('deployments.environments.list', {
        serverId: template.serverId, previewTemplateEnvironmentId: template.environmentId,
        projection: 'previewHead',
        ...(cursor ? { cursor } : {}),
      }, { signal: context.signal });
      if (isPluginActionApprovalRequestCreated(page)) throw new PluginError({ code: 'deployment_access_denied' });
      if (!page.ok) throw new PluginError({ code: page.error });
      if (page.coverage === 'partial') throw new PluginError({ code: 'deployment_unavailable' });
      const servingByEnvironment = new Map(page.servingDeployments?.map(receipt => [receipt.environmentId, receipt]));
      const eligible = page.items.flatMap((child) => {
        const serving = servingByEnvironment.get(child.id);
        if (child.purpose !== 'preview' || child.deletedAtMs !== undefined || child.serverId !== template.serverId
          || child.previewTemplateEnvironmentId !== template.environmentId || !serving
          || serving.operation === 'teardown' || serving.targetLinkId !== child.runtimeTargetLinkId || !serving.contentArtifactId) {
          return [];
        }
        return [{ child, serving }];
      });
      const pageObservations = await Promise.all(eligible.map(async ({ child, serving }): Promise<HeadUpdate | null> => {
        let head = serving.previewHead;
        if (head === undefined) {
          const result = await context.services.actions.execute('deployments.receipts.get', {
            serverId: template.serverId, environmentId: child.id, deploymentId: serving.id, projection: 'previewHead',
          }, { signal: context.signal });
          if (isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'deployment_access_denied' });
          if (!result.ok) throw new PluginError({ code: result.error });
          head = result.previewHead;
        }
        if (!head || head.templateEnvironmentId !== template.environmentId || head.pullRequestId !== child.previewPullRequestId
          || !sameScmHostingRepositoryIdentity(head.repository, identity)) return null;
        const pullRequest = await input.readOpenPullRequest(head.pullRequestNumber, head.pullRequestId);
        if (!pullRequest || !deploymentPreviewHeadNeedsRedeployV1(head.deployedSha, pullRequest.headSha)) return null;
        // Repeat the same occurrence until the serving Receipt changes. A later force-push
        // back to a previously used SHA is a new occurrence against the new serving Receipt.
        return {
          pullRequest,
          occurrenceId: computeCanonicalDomainSeparatedDigest('happier.github.preview-sync.v1',
            [repository.repositoryId, pullRequest.id, child.id, serving.id, pullRequest.headSha]),
        };
      }));
      for (const observation of pageObservations) {
        if (observation !== null) observations.push(observation);
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    return [key, observations] as const;
  }));
  for (const [key, observations] of perTemplate) {
    updates.set(key, observations);
  }
  return updates;
}
