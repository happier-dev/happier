import { BITBUCKET_CLOUD_API_BASE_URL, type BitbucketTriageApiClient } from './apiClient.js';
import { encodeBitbucketPathSegment, readBitbucketCommitOid, readBitbucketCommitPrefix, readBitbucketRepositoryKey } from './identity.js';

export async function readExactBitbucketCommit(client: BitbucketTriageApiClient, repository: string, revision: string, signal?: AbortSignal) {
  const full = readBitbucketCommitOid(revision);
  if (full !== null) return full;
  const repo = readBitbucketRepositoryKey(repository);
  const prefix = readBitbucketCommitPrefix(revision);
  if (!repo || !prefix) return null;
  const workspace = encodeBitbucketPathSegment(repo.workspaceSlug);
  const slug = encodeBitbucketPathSegment(repo.repositorySlug);
  const response = await client.requestJson({
    url: `${BITBUCKET_CLOUD_API_BASE_URL}/repositories/${workspace}/${slug}/commit/${encodeBitbucketPathSegment(prefix)}`,
    ...(signal ? { signal } : {}),
  });
  signal?.throwIfAborted();
  if (!response.ok) return null;
  const body = response.body;
  const oid = body && typeof body === 'object' && 'hash' in body ? readBitbucketCommitOid(body.hash) : null;
  return oid?.startsWith(prefix) ? oid : null;
}
