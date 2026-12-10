import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { GithubStarStatusResultProtocolSchema, type GithubStarResultV1, type GithubStarStatusResultV1 } from '@happier-dev/plugin-sdk/protocol';

import { resolveGithubBoundApiClient, type GithubApiResponseV1 } from '../observations/githubApiClient.js';
import { GITHUB_API_ORIGIN } from '../observations/githubProviderContracts.js';

const starUrl = `${GITHUB_API_ORIGIN}/user/starred/happier-dev/happier`;

type GithubStarUnavailable = Readonly<{ status: 'web' | 'unknown' }>;

function unavailableResponse(response: GithubApiResponseV1): GithubStarUnavailable {
  if (response.status === 401 || response.status === 403) {
    return { status: 'web' };
  }
  return { status: 'unknown' };
}

function starOutcome(response: GithubApiResponseV1): GithubStarUnavailable | Readonly<{ status: 'starred' }> {
  return response.status === 204 ? { status: 'starred' } : unavailableResponse(response);
}

function unavailable(context: PluginInvocationContext, error: unknown): GithubStarUnavailable {
  context.signal.throwIfAborted();
  const code = error instanceof Error ? Reflect.get(error, 'code') : undefined;
  return code === 'plugin_connected_account_native_unavailable' || code === 'github_credential_unavailable'
    ? { status: 'web' }
    : { status: 'unknown' };
}

type BoundAccount =
  | Readonly<{ client: Awaited<ReturnType<typeof resolveGithubBoundApiClient>>['client']; account: Extract<GithubStarStatusResultV1, { status: 'unstarred' }> }>
  | Readonly<{ unavailable: GithubStarUnavailable }>;

/** The bound account's login, read from GitHub at the moment of use. */
async function readBoundAccount(context: PluginInvocationContext): Promise<BoundAccount> {
  const { client, source } = await resolveGithubBoundApiClient(context);
  const identity = await client.request({ url: `${GITHUB_API_ORIGIN}/user`, method: 'GET' });
  if (identity.status !== 200) return { unavailable: unavailableResponse(identity) };
  const account: unknown = JSON.parse(new TextDecoder().decode(identity.body));
  const login = account && typeof account === 'object' && 'login' in account ? account.login : undefined;
  const unstarred = GithubStarStatusResultProtocolSchema.safeParse({ status: 'unstarred', login, source });
  return unstarred.success && unstarred.data.status === 'unstarred'
    ? { client, account: unstarred.data } : { unavailable: { status: 'unknown' } };
}

export async function readGithubStarStatus(context: PluginInvocationContext): Promise<GithubStarStatusResultV1> {
  try {
    const bound = await readBoundAccount(context);
    if (!('account' in bound)) return bound.unavailable;
    const response = await bound.client.request({ url: starUrl, method: 'GET' });
    return response.status === 404 ? bound.account : starOutcome(response);
  } catch (error) {
    return unavailable(context, error);
  }
}

/** Stars only from the account the person was shown; GitHub logins compare case-insensitively. */
export async function starHappierOnGithub(expectedLogin: string, context: PluginInvocationContext): Promise<GithubStarResultV1> {
  try {
    const bound = await readBoundAccount(context);
    if (!('account' in bound)) return bound.unavailable;
    if (bound.account.login.toLowerCase() !== expectedLogin.toLowerCase()) {
      return { status: 'account_changed', login: bound.account.login, source: bound.account.source };
    }
    return starOutcome(await bound.client.request({ url: starUrl, method: 'PUT', body: new Uint8Array() }));
  } catch (error) {
    return unavailable(context, error);
  }
}
