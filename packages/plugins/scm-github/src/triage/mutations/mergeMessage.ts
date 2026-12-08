import { TriagePreparedMergeMessageV1Schema, type TriagePreparedMergeMessageV1, type TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';
import { MERGE_MESSAGE_STRIPPING_UNAVAILABLE } from '@happier-dev/triage-sources/runtime';

import { GITHUB_ROUTE_BODY_MISMATCH_FAILURE } from '../errors.js';
import { buildGithubCollisionScope } from '../identity.js';
import type { GithubRepositoryRouteV1 } from '../locator.js';
import type { GithubTriageEntryLocalRefV1 } from '../types.js';
import { githubMergeControlsMessageV1, type GithubMergeMethodV1 } from './contracts.js';
import { sendGithubGraphqlRequest } from './graphql.js';

const GITHUB_MERGE_MESSAGE_QUERY = `query GithubMergeMessage($owner: String!, $name: String!, $number: Int!, $method: PullRequestMergeMethod!) {
  repository(owner: $owner, name: $name) {
    fullDatabaseId
    pullRequest(number: $number) {
      headRefOid
      isMergeQueueEnabled
      isInMergeQueue
      viewerMergeHeadlineText(mergeType: $method)
      viewerMergeBodyText(mergeType: $method)
    }
  }
}`;

type MergeMessageRead = Readonly<{ kind: 'mergeMessage'; message: TriagePreparedMergeMessageV1 }>
  | Readonly<{ kind: 'headAdvanced' }>
  | Readonly<{ kind: 'unavailable'; failure: TriageSourceFailureV1 }>;

const UNAVAILABLE = { kind: 'unavailable', failure: MERGE_MESSAGE_STRIPPING_UNAVAILABLE } as const;

/** One read binds the selected method and the exact head to the immutable repository identity. */
export async function readGithubDefaultMergeMessage(
  input: Readonly<{ route: GithubRepositoryRouteV1; localRef: GithubTriageEntryLocalRefV1;
    headRevision: string; mergeMethod: GithubMergeMethodV1 }>,
  dependencies: Parameters<typeof sendGithubGraphqlRequest>[1] & Readonly<{ signal: AbortSignal }>,
): Promise<MergeMessageRead> {
  if (!githubMergeControlsMessageV1(input.mergeMethod)) return UNAVAILABLE;
  const result = await sendGithubGraphqlRequest({ query: GITHUB_MERGE_MESSAGE_QUERY,
    variables: { ...input.route, number: Number(input.localRef.entryId), method: input.mergeMethod.toUpperCase() },
    readOnlyGraphql: true,
  }, dependencies);
  dependencies.signal.throwIfAborted();
  if (!result.ok) return { kind: 'unavailable', failure: result.failure };
  const repository = result.data.repository;
  if (typeof repository !== 'object' || repository === null || !('fullDatabaseId' in repository)) return UNAVAILABLE;
  if (buildGithubCollisionScope(repository.fullDatabaseId) !== input.localRef.collisionScope) {
    return { kind: 'unavailable', failure: GITHUB_ROUTE_BODY_MISMATCH_FAILURE };
  }
  const pullRequest = 'pullRequest' in repository ? repository.pullRequest : undefined;
  if (typeof pullRequest !== 'object' || pullRequest === null || !('headRefOid' in pullRequest)
    || typeof pullRequest.headRefOid !== 'string') return UNAVAILABLE;
  if (pullRequest.headRefOid !== input.headRevision) return { kind: 'headAdvanced' };
  if (!githubMergeControlsMessageV1(input.mergeMethod,
    'isMergeQueueEnabled' in pullRequest && pullRequest.isMergeQueueEnabled === true,
    'isInMergeQueue' in pullRequest && pullRequest.isInMergeQueue === true)) return UNAVAILABLE;
  const parsed = TriagePreparedMergeMessageV1Schema.safeParse({
    commitTitle: 'viewerMergeHeadlineText' in pullRequest ? pullRequest.viewerMergeHeadlineText : undefined,
    commitMessage: 'viewerMergeBodyText' in pullRequest ? pullRequest.viewerMergeBodyText : undefined,
  });
  return parsed.success ? { kind: 'mergeMessage', message: parsed.data } : UNAVAILABLE;
}
