import type { TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';
import type { GithubBoundApiClientV1 } from './githubApiClient.js';

/** Say which login GitHub refused: the source this invocation selected, and the name GitHub gives it. */
export async function nameRefusedGithubSignIn<T>(result: T, bound: GithubBoundApiClientV1 | undefined): Promise<T> {
  if (bound === undefined || typeof result !== 'object' || result === null || !('failure' in result)) return result;
  const failure = result.failure as TriageSourceFailureV1 | undefined;
  if (failure?.class !== 'permission') return result;
  const login = await (await import('../triage/instances.js')).readGithubViewerLogin(bound.client);
  return { ...result, failure: { ...failure, signIn: {
    kind: bound.source === 'gh' ? 'machine' : 'account', ...(login === null ? {} : { login }),
  } } } as T;
}
