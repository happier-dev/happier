import { isPluginActionApprovalRequestCreated, type DeploymentsActionResultById } from '@happier-dev/plugin-sdk/actions';
import type { DeploymentTargetFindPreviewInputV1ProtocolSchema } from '@happier-dev/plugin-sdk';
import type { GithubTriageInvocationContext } from './invocation.js';
import type { GithubRepositoryRouteV1 } from './locator.js';
import { buildGithubPreviewEnvironmentQueryV1 } from './previewQuery.js';
import { selectCurrentPreviewEnvironmentsV1 } from '@happier-dev/plugin-sdk/protocol';

type Environment = Extract<DeploymentsActionResultById['deployments.environments.list'], { ok: true }>['items'][number];
type NativePreviewHead = Pick<ReturnType<typeof DeploymentTargetFindPreviewInputV1ProtocolSchema.parse>,
  'pullRequestNumber' | 'headBranch' | 'headSha'>;

export async function readGithubNativePreviews(serverId: string, route: GithubRepositoryRouteV1, pullRequestId: string,
  findPreview: NativePreviewHead, context: GithubTriageInvocationContext) {
  const { previewRepository, previewPullRequestIds } = buildGithubPreviewEnvironmentQueryV1(serverId, route, [pullRequestId]);
  const page = await context.services.actions.execute('deployments.environments.list', {
    serverId, previewRepository, previewPullRequestIds, projection: 'findPreview',
    findPreview: { pullRequests: [{ key: pullRequestId, ...findPreview }] },
  }, { signal: context.signal });
  if (isPluginActionApprovalRequestCreated(page)) return { ok: false as const, error: 'deployment_unavailable' };
  if (page.ok) return { ok: true as const, links: page.nativePreviews ?? [] };
  // A pre-findPreview host can reject the projection before it reaches any provider.
  if (page.error === 'deployment_invalid' || page.error === 'invalid_parameters') return { ok: true as const, links: [] };
  return page;
}

/** Public reads and publication consume the same current child for each template target.
 * The Home orders retained children; an active child supersedes its older tombstone. */
export async function readGithubPreviewEnvironments(serverId: string, route: GithubRepositoryRouteV1, pullRequestId: string,
  context: GithubTriageInvocationContext, includeNativePreviewAvailability?: true): Promise<Readonly<{ ok: true; items: readonly Environment[]; nativePreviewAvailable?: true }>
    | Readonly<{ ok: false; error: string }>> {
  const items: Environment[] = [];
  let nativePreviewAvailable: true | undefined;
  let cursor: string | undefined;
  do {
    const query = { ...buildGithubPreviewEnvironmentQueryV1(serverId, route, [pullRequestId]), ...(cursor ? { cursor } : {}) };
    const read = (withAvailability?: true) => context.services.actions.execute('deployments.environments.list', {
      ...query, ...(withAvailability ? { includeNativePreviewAvailability: withAvailability } : {}),
    }, { signal: context.signal });
    let page = await read(includeNativePreviewAvailability);
    // Older Action hosts and Homes can reject the optional field before reading anything.
    if (includeNativePreviewAvailability && !isPluginActionApprovalRequestCreated(page) && !page.ok
      && (page.error === 'deployment_invalid' || page.error === 'invalid_parameters')) {
      includeNativePreviewAvailability = undefined;
      page = await read();
    }
    if (isPluginActionApprovalRequestCreated(page)) return { ok: false, error: 'deployment_unavailable' };
    if (!page.ok) return page;
    if (page.coverage === 'partial') return { ok: false, error: 'deployment_unavailable' };
    items.push(...page.items);
    nativePreviewAvailable ??= page.nativePreviewAvailable;
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return { ok: true, items: selectCurrentPreviewEnvironmentsV1(items), nativePreviewAvailable };
}
