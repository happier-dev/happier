import type { HttpService } from '@happier-dev/plugin-sdk/http';
import type { ScmHostingRepositoryIdentityV1 } from '@happier-dev/plugin-sdk/scm';
import { GITHUB_API_ORIGIN } from '../observations/githubProviderContracts.js';
import { createGithubRequestHeaders } from '../observations/githubRequestHeaders.js';
import { readGithubOverviewTargetV1 } from './overview.js';

/** Resolve a branch visible to the Home through the same GitHub reader used from a Machine. */
export async function readPublicGithubBranchHead(
  repository: ScmHostingRepositoryIdentityV1,
  branch: string,
  http: Pick<HttpService, 'request'>,
  signal: AbortSignal,
): Promise<string | undefined> {
  const request = ({ url }: { url: string }) => {
    if (new URL(url).origin !== GITHUB_API_ORIGIN) throw new RangeError('Unsupported GitHub API origin');
    return http.request({ url, method: 'GET', headers: createGithubRequestHeaders({}), redirect: 'manual' }, { signal });
  };
  const ref = branch.startsWith('refs/heads/') ? branch : `refs/heads/${branch}`;
  try {
    return (await readGithubOverviewTargetV1({ request, requestWithoutFollowingRedirects: request }, repository, ref)).headSha;
  } catch {
    signal.throwIfAborted();
    return undefined;
  }
}
