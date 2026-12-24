import { BITBUCKET_CLOUD_API_BASE_URL, type BitbucketTriageApiClient } from './apiClient.js';
import type { BitbucketPullRequestEndpoint, BitbucketPullRequestEntry } from './entries.js';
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

/**
 * Bitbucket abbreviates the commits on a pull request, while publishing and Review pins name full ones. Each side is
 * read from the repository that holds it; a side Bitbucket cannot expand keeps the short form it reported.
 */
export async function withExactBitbucketCommits(
  client: BitbucketTriageApiClient, entry: BitbucketPullRequestEntry, signal?: AbortSignal,
): Promise<BitbucketPullRequestEntry> {
  const exact = async (endpoint: BitbucketPullRequestEndpoint | null, repository: string | null | undefined) => {
    if (!endpoint?.commitHash || !repository) return endpoint;
    const commitHash = await readExactBitbucketCommit(client, repository, endpoint.commitHash, signal);
    return commitHash === null ? endpoint : { ...endpoint, commitHash };
  };
  const [source, destination] = await Promise.all([
    exact(entry.source, entry.source?.repository?.repositoryKey),
    exact(entry.destination, entry.repository.repositoryKey),
  ]);
  return { ...entry, source, destination };
}
