import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { GithubStarStatusResultProtocolSchema, type GithubStarResultV1, type GithubStarStatusResultV1 } from '@happier-dev/plugin-sdk/protocol';

import { resolveGithubBoundApiClient, type GithubApiResponseV1 } from '../observations/githubApiClient.js';
import { GITHUB_API_ORIGIN } from '../observations/githubProviderContracts.js';

const starUrl = `${GITHUB_API_ORIGIN}/user/starred/happier-dev/happier`;

function unavailableResponse(response: GithubApiResponseV1): GithubStarResultV1 {
  if (response.status === 401 || response.status === 403) {
    return { status: 'web' };
  }
  return { status: 'unknown' };
}

function starOutcome(response: GithubApiResponseV1): GithubStarResultV1 {
  return response.status === 204 ? { status: 'starred' } : unavailableResponse(response);
}

function unavailable(context: PluginInvocationContext, error: unknown): GithubStarResultV1 {
  context.signal.throwIfAborted();
  const code = error instanceof Error ? Reflect.get(error, 'code') : undefined;
  return code === 'plugin_connected_account_native_unavailable' || code === 'github_credential_unavailable'
    ? { status: 'web' }
    : { status: 'unknown' };
}

export async function readGithubStarStatus(context: PluginInvocationContext): Promise<GithubStarStatusResultV1> {
  try {
    const { client, source } = await resolveGithubBoundApiClient(context);
    const identity = await client.request({ url: `${GITHUB_API_ORIGIN}/user`, method: 'GET' });
    if (identity.status !== 200) return unavailableResponse(identity);
    const account: unknown = JSON.parse(new TextDecoder().decode(identity.body));
    const login = account && typeof account === 'object' && 'login' in account ? account.login : undefined;
    const unstarred = GithubStarStatusResultProtocolSchema.safeParse({ status: 'unstarred', login, source });
    if (!unstarred.success) return { status: 'unknown' };
    const response = await client.request({ url: starUrl, method: 'GET' });
    return response.status === 404 ? unstarred.data : starOutcome(response);
  } catch (error) {
    return unavailable(context, error);
  }
}

export async function starHappierOnGithub(context: PluginInvocationContext): Promise<GithubStarResultV1> {
  try {
    const { client } = await resolveGithubBoundApiClient(context);
    return starOutcome(await client.request({ url: starUrl, method: 'PUT', body: new Uint8Array() }));
  } catch (error) {
    return unavailable(context, error);
  }
}
