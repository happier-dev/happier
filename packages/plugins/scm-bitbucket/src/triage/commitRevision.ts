import { BITBUCKET_CLOUD_API_BASE_URL, type BitbucketTriageApiClient } from './apiClient.js';
import type { BitbucketPullRequestEndpoint, BitbucketPullRequestEntry } from './entries.js';
import type { BitbucketTriageFailure } from './failures.js';
import { encodeBitbucketPathSegment, readBitbucketCommitOid, readBitbucketCommitPrefix, readBitbucketRepositoryKey } from './identity.js';

export async function readExactBitbucketCommitOutcome(
  client: BitbucketTriageApiClient,
  repository: string | null,
  revision: string,
  signal?: AbortSignal,
): Promise<Readonly<{ ok: true; oid: string | null }> | Readonly<{ ok: false; failure: BitbucketTriageFailure }>> {
  const full = readBitbucketCommitOid(revision);
  if (full !== null) return { ok: true, oid: full };
  const repo = readBitbucketRepositoryKey(repository);
  const prefix = readBitbucketCommitPrefix(revision);
  if (!repo || !prefix) return { ok: true, oid: null };
  const workspace = encodeBitbucketPathSegment(repo.workspaceSlug);
  const slug = encodeBitbucketPathSegment(repo.repositorySlug);
  const response = await client.requestJson({
    url: `${BITBUCKET_CLOUD_API_BASE_URL}/repositories/${workspace}/${slug}/commit/${encodeBitbucketPathSegment(prefix)}`,
    ...(signal ? { signal } : {}),
  });
  signal?.throwIfAborted();
  if (!response.ok) return { ok: false, failure: response.failure };
  const body = response.body;
  const oid = body && typeof body === 'object' && 'hash' in body ? readBitbucketCommitOid(body.hash) : null;
  return { ok: true, oid: oid?.startsWith(prefix) ? oid : null };
}

export async function readExactBitbucketCommit(client: BitbucketTriageApiClient, repository: string, revision: string, signal?: AbortSignal) {
  const outcome = await readExactBitbucketCommitOutcome(client, repository, revision, signal);
  return outcome.ok ? outcome.oid : null;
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
