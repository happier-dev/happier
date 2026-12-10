import {
  buildOAuthAuthorizationCodeForm,
  buildOAuthAuthorizationCodeUrl,
  publicOAuthClientUnavailable,
  requestOAuthEndpoint,
} from '@happier-dev/plugin-sdk/connected-accounts';
import {
  isPluginError,
  projectActionFailureCauseV1,
  withActionFailureDiagnostic,
} from '@happier-dev/plugin-sdk/errors';
import type {
  ConnectedAccountAuthCompletionResult,
  ConnectedAccountAuthenticationContext,
  ConnectedAccountAuthenticationModeRuntime,
  ConnectedAccountCredentialStore,
  ConnectedAccountHealthResult,
  ConnectedAccountMutationContext,
  ConnectedAccountReadContext,
  ConnectedAccountRuntime,
} from '@happier-dev/plugin-sdk/connected-accounts';
import type { HttpResponse } from '@happier-dev/plugin-sdk/http';
import {
  type Choice,
  diagnostic,
  listTeams,
  object,
  offerProject,
  origin,
  parseBody,
  probe,
  projectChoiceKey,
  settleScope,
  scopeOf,
  stageToken,
  teamField,
  unlistedScopeFields,
  validToken,
} from './probe.js';

/**
 * Sign in with Vercel as a public PKCE client (token endpoint auth `none`):
 * every grant sends `client_id` only. Contract read 2026-11-18 from
 * https://vercel.com/.well-known/openid-configuration and
 * https://vercel.com/docs/sign-in-with-vercel. Access tokens last 1 h and
 * refresh tokens rotate; `prompt=consent` forces consent again.
 */
export const VERCEL_OAUTH_ISSUER = 'https://vercel.com';
const tokenUrl = `${origin}/login/oauth/token`;
const userinfoUrl = `${origin}/login/oauth/userinfo`;
const revokeUrl = `${origin}/login/oauth/token/revoke`;
export const vercelOAuthScopes = ['openid', 'offline_access'] as const;

type Context =
  | ConnectedAccountAuthenticationContext
  | ConnectedAccountReadContext;
type Failure = Extract<
  ConnectedAccountAuthCompletionResult,
  { status: 'rejected' | 'unavailable' | 'outcomeUnknown' }
>;
type Identity = Readonly<{ subject: string; email: string | null }>;

class OAuthFailure extends Error {
  constructor(readonly result: Failure) {
    super(result.diagnostic.code);
  }
}
function reconnect(
  message = 'Vercel rejected this sign-in. Reconnect the account.',
): Failure {
  return {
    status: 'rejected',
    diagnostic: diagnostic('vercel_oauth_reconnect_required', message),
  };
}
function unavailable(): Failure {
  return {
    status: 'unavailable',
    diagnostic: diagnostic(
      'vercel_oauth_unavailable',
      'Vercel could not verify this sign-in. Try again.',
    ),
  };
}
function signalOf(context: Pick<Context, 'signal'>, signal?: AbortSignal) {
  return signal ? AbortSignal.any([context.signal, signal]) : context.signal;
}

/** Completion, refresh and revocation use the client that issued the grant. */
async function retainedClientId(
  context: Context,
  store: Pick<ConnectedAccountCredentialStore, 'get'>,
  signal: AbortSignal,
): Promise<string> {
  if (context.configuration.target.modeId !== 'oauth')
    throw new OAuthFailure(reconnect());
  const retained = await store.get('oauthClientId', { signal });
  signal.throwIfAborted();
  if (!validToken(retained))
    throw new OAuthFailure(
      reconnect('Reconnect Vercel to restore the sign-in client.'),
    );
  return retained;
}

async function identify(
  context: Context,
  token: string,
  signal: AbortSignal,
): Promise<Identity> {
  const response = await requestOAuthEndpoint(context.services.http, userinfoUrl, signal, { token });
  if (response.status === 401 || response.status === 403)
    throw new OAuthFailure(reconnect());
  if (response.status !== 200) throw new OAuthFailure(unavailable());
  const body = parseBody(response);
  if (!object(body) || !validToken(body.sub))
    throw new OAuthFailure(unavailable());
  return {
    subject: body.sub,
    email:
      typeof body.email === 'string' && body.email.trim() ? body.email : null,
  };
}

async function exchange(
  context: Context,
  form: URLSearchParams,
  signal: AbortSignal,
  previousRefresh?: string,
) {
  let response: HttpResponse;
  try {
    response = await requestOAuthEndpoint(context.services.http, tokenUrl, signal, { form });
  } catch (error) {
    signal.throwIfAborted();
    // A rotated refresh grant may be spent before a reply is lost.
    const failureCause = projectActionFailureCauseV1(
      error,
      'vercel.oauth.exchange',
      { allowUnknownErrorCode: isPluginError(error) },
    );
    throw new OAuthFailure(
      withActionFailureDiagnostic(
        {
          status: 'outcomeUnknown',
          diagnostic: {
            ...diagnostic(
              failureCause.errorCode ?? 'action_failed',
              'Vercel did not confirm the sign-in. Reconnect before trying again.',
            ),
            details: { failureCause },
          },
        },
        {
          phase: 'vercel.oauth.exchange',
          causeKind: 'native_failure',
          error: new Error(failureCause.errorClass),
        },
      ),
    );
  }
  const body = parseBody(response);
  const receivedAtMs = Date.now();
  if (
    response.status === 401 ||
    (object(body) &&
      typeof body.error === 'string' &&
      [
        'invalid_grant',
        'invalid_client',
        'unauthorized_client',
        'access_denied',
      ].includes(body.error))
  )
    throw new OAuthFailure(reconnect());
  if (response.status !== 200) throw new OAuthFailure(unavailable());
  const refreshToken =
    object(body) && body.refresh_token === undefined
      ? previousRefresh
      : object(body)
        ? body.refresh_token
        : null;
  if (
    !object(body) ||
    typeof body.token_type !== 'string' ||
    body.token_type.toLowerCase() !== 'bearer' ||
    !validToken(body.access_token) ||
    typeof body.expires_in !== 'number' ||
    !Number.isSafeInteger(body.expires_in) ||
    body.expires_in <= 0
  )
    throw new OAuthFailure(unavailable());
  // Refresh is what keeps a sign-in usable past one hour.
  if (!validToken(refreshToken)) {
    throw new OAuthFailure({
      status: 'rejected',
      diagnostic: diagnostic(
        'vercel_oauth_refresh_grant_missing',
        'Vercel did not grant offline access to Happier. Reconnect, or connect with an access token.',
      ),
    });
  }
  return {
    token: body.access_token,
    refreshToken,
    expiresAtMs: receivedAtMs + body.expires_in * 1000,
  };
}

type Grant = Awaited<ReturnType<typeof exchange>>;
async function stage(
  store: ConnectedAccountCredentialStore,
  grant: Grant,
  clientId: string,
  identity: Identity | null,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  await Promise.all(
    Object.entries({
      refreshToken: grant.refreshToken,
      expiresAtMs: String(grant.expiresAtMs),
      oauthClientId: clientId,
      ...(identity
        ? {
            subject: identity.subject,
            ...(identity.email ? { email: identity.email } : {}),
          }
        : {}),
    }).map(([key, value]) => store.set(key, value, { signal })),
  );
  signal.throwIfAborted();
}

function failure(error: unknown, signal: AbortSignal): Failure {
  signal.throwIfAborted();
  if (error instanceof OAuthFailure) return error.result;
  const failureCause = projectActionFailureCauseV1(error, 'vercel.oauth', {
    allowUnknownErrorCode: isPluginError(error),
  });
  return withActionFailureDiagnostic(
    {
      status: 'unavailable',
      diagnostic: {
        ...diagnostic(
          failureCause.errorCode ?? 'action_failed',
          'Vercel sign-in failed on this device. Check its network access and reconnect.',
        ),
        details: { failureCause },
      },
    },
    {
      phase: 'vercel.oauth',
      causeKind: 'native_failure',
      error: new Error(failureCause.errorClass),
    },
  );
}

async function retainedIdentity(
  store: Pick<ConnectedAccountCredentialStore, 'get'>,
  signal: AbortSignal,
): Promise<Identity> {
  const [subject, email] = await Promise.all([
    store.get('subject', { signal }),
    store.get('email', { signal }),
  ]);
  signal.throwIfAborted();
  if (!validToken(subject))
    throw new OAuthFailure(
      reconnect('Reconnect Vercel to restore this sign-in.'),
    );
  return { subject, email };
}

/** Attach the person's identity to the exact scope verified by the probe. */
function signedIn(
  result: Exclude<ConnectedAccountAuthCompletionResult, { status: 'configurationRequired' }>,
  identity: Identity,
  expiresAt?: number,
) {
  if (result.status !== 'connected') {
    return result.status === 'rejected' &&
      result.diagnostic.code === 'vercel_invalid_token'
      ? reconnect(
          'Vercel access has expired or been revoked. Reconnect this account.',
        )
      : result;
  }
  return {
    ...result,
    providerIdentity: {
      accountId: identity.subject,
      email: identity.email,
      organizationId: result.providerIdentity?.organizationId ?? null,
    },
    ...(expiresAt === undefined ? {} : { expiresAt }),
  };
}

type Configuration = Extract<ConnectedAccountAuthCompletionResult, { status: 'configurationRequired' }>;
type Connected = Extract<ConnectedAccountAuthCompletionResult, { status: 'connected' }>;

/**
 * `/v2/teams` lists memberships, not grants: each listed team is probed with
 * `GET /v2/teams/{id}` and only teams the grant can read are offered. A team
 * whose probe could not answer stays offered; its choice is probed again.
 */
async function chooseGrantedTeam(
  token: string,
  context: ConnectedAccountAuthenticationContext,
  signal: AbortSignal,
): Promise<Failure | Configuration | Readonly<{ status: 'chosen'; team: Choice; result: Connected }>> {
  const listed = await listTeams(token, context, signal);
  if (listed === 'unlisted') return { status: 'configurationRequired', fields: unlistedScopeFields };
  if ('status' in listed) return listed;
  const probes = await Promise.all(listed.map((team) => probe(token, { teamId: team.id }, context, signal, true)));
  const invalid = probes.find((result) => result.status === 'rejected' && result.diagnostic.code === 'vercel_invalid_token');
  if (invalid && invalid.status !== 'connected') return invalid;
  const candidates = listed.flatMap((team, index) => probes[index]!.status === 'rejected' ? [] : [{ team, result: probes[index]! }]);
  if (candidates.length === 0) {
    return { status: 'rejected', diagnostic: diagnostic('vercel_oauth_team_not_granted',
      'Happier was not granted any of your Vercel teams. Reconnect and choose a team on the Vercel consent screen.') };
  }
  const only = candidates.length === 1 ? candidates[0]! : null;
  if (!only || only.result.status !== 'connected' || !context.stageAccountConfiguration) {
    return { status: 'configurationRequired', fields: [teamField(candidates.map((candidate) => candidate.team))] };
  }
  try {
    await context.stageAccountConfiguration({ fields: [teamField([only.team])],
      values: { ...context.configuration.values, teamId: only.team.id } });
  } catch (error) {
    signal.throwIfAborted();
    return { status: 'unavailable', diagnostic: { ...diagnostic('vercel_configuration_unavailable', 'The Vercel team could not be saved. Try the connection again.'),
      details: { failureCause: projectActionFailureCauseV1(error, 'machine.account.stage_configuration') } } };
  }
  return { status: 'chosen', team: only.team, result: only.result };
}

export const vercelOAuthMode: Extract<
  ConnectedAccountAuthenticationModeRuntime,
  { kind: 'oauthAuthorizationCode' }
> = {
  kind: 'oauthAuthorizationCode',
  async begin(input, context, options) {
    const signal = signalOf(context, options?.signal);
    signal.throwIfAborted();
    try {
      if (context.configuration.target.modeId !== 'oauth')
        return reconnect();
      const selected = await context.configuration.getPublicOAuthClient?.({ signal });
      signal.throwIfAborted();
      if (!selected || !validToken(selected.clientId)) {
        return publicOAuthClientUnavailable('Vercel', 'vercel_oauth_public_client_unavailable');
      }
      if (!vercelOAuthScopes.every(scope => selected.scopes.includes(scope))) {
        return publicOAuthClientUnavailable('Vercel', 'vercel_oauth_public_client_unavailable');
      }
      // Owner ruling 2026-11-18: ask for consent only when reconnecting.
      const authorizationUrl = buildOAuthAuthorizationCodeUrl(
        `${VERCEL_OAUTH_ISSUER}/oauth/authorize`,
        input,
        { ...selected, scopes: [...vercelOAuthScopes] },
        context.attempt.kind === 'reconnect' ? 'consent' : undefined,
      );
      if (authorizationUrl === null)
        return reconnect('Restart the connection with its PKCE challenge.');
      await context.attemptCredentials.set('oauthClientId', selected.clientId, { signal });
      signal.throwIfAborted();
      return { status: 'awaitingOAuthRedirect', authorizationUrl, issuer: VERCEL_OAUTH_ISSUER };
    } catch (error) {
      return failure(error, signal);
    }
  },
  async complete(input, context, options) {
    const signal = signalOf(context, options?.signal);
    signal.throwIfAborted();
    try {
      const clientId = await retainedClientId(
        context,
        context.attemptCredentials,
        signal,
      );
      if (!validToken(input.pkceVerifier))
        return reconnect('Restart the connection with its PKCE verifier.');
      const grant = await exchange(
        context,
        buildOAuthAuthorizationCodeForm(input, clientId),
        signal,
      );
      const identifyPromise = identify(context, grant.token, signal);
      identifyPromise.catch(() => {});
      if (context.configuration.values.teamId === undefined) {
        // Never a default team: only teams this grant can read are offered; the grant stays in this attempt's custody.
        const chosenPromise = chooseGrantedTeam(grant.token, context, signal);
        chosenPromise.catch(() => {});
        const identity = await identifyPromise;
        const chosen = await chosenPromise;
        if (chosen.status !== 'chosen' && chosen.status !== 'configurationRequired')
          return signedIn(chosen, identity);
        const staged = await stageToken(context, grant.token, signal);
        if (staged) return staged;
        await stage(
          context.attemptCredentials,
          grant,
          clientId,
          identity,
          signal,
        );
        if (chosen.status === 'configurationRequired') return chosen;
        const offered = await offerProject(context, grant.token, chosen.team.id, chosen.team, signal);
        if (offered?.status === 'configurationRequired') return offered;
        return signedIn(offered ?? chosen.result, identity);
      }
      const probePromise = probe(
        grant.token,
        scopeOf(context),
        context,
        signal,
        true,
      );
      probePromise.catch(() => {});
      const identity = await identifyPromise;
      const result = await probePromise;
      if (result.status !== 'connected') return signedIn(result, identity);
      const staged = await stageToken(context, grant.token, signal);
      if (staged) return staged;
      await stage(
        context.attemptCredentials,
        grant,
        clientId,
        identity,
        signal,
      );
      return signedIn(result, identity);
    } catch (error) {
      return failure(error, signal);
    }
  },
  // Continues a discovered team choice with the grant already staged in this attempt.
  async reconcile(context, options) {
    const signal = signalOf(context, options?.signal);
    signal.throwIfAborted();
    try {
      const [token, expiry] = await Promise.all([
        context.attemptCredentials.get('token', { signal }),
        context.attemptCredentials.get('expiresAtMs', { signal }),
      ]);
      if (
        !validToken(token) ||
        expiry === null ||
        !(Number(expiry) > Date.now())
      )
        throw new OAuthFailure(reconnect('Sign in with Vercel again.'));
      const identity = await retainedIdentity(
        context.attemptCredentials,
        signal,
      );
      const scope = scopeOf(context);
      // Validate the scope before reading the choice marker. Reading it registers
      // its team ID for redaction, and the probe requires the exact response URL.
      const checked = await probe(token, scope, context, signal, true);
      const settled = await settleScope(context, token, scope, checked, signal);
      return settled.status === 'configurationRequired' ? settled : signedIn(settled, identity);
    } catch (error) {
      return failure(error, signal);
    }
  },
  // The host owns cancellation and discards attempt custody; no remote transaction exists before the code exchange.
  async cancel() {},
};

export async function vercelOAuthStatus(
  context: ConnectedAccountReadContext,
  options?: { signal?: AbortSignal },
): Promise<ConnectedAccountHealthResult> {
  const signal = signalOf(context, options?.signal);
  signal.throwIfAborted();
  try {
    const [token, expiry] = await Promise.all([
      context.credentials.get('token', { signal }),
      context.credentials.get('expiresAtMs', { signal }),
    ]);
    signal.throwIfAborted();
    const expiresAt = Number(expiry);
    if (
      !validToken(token) ||
      expiry === null ||
      !Number.isSafeInteger(expiresAt)
    )
      throw new OAuthFailure(
        reconnect('Reconnect Vercel to restore this sign-in.'),
      );
    if (expiresAt <= Date.now()) return { status: 'expired' };
    const identityPromise = retainedIdentity(context.credentials, signal);
    const probePromise = probe(token, scopeOf(context), context, signal, true);
    identityPromise.catch(() => {});
    probePromise.catch(() => {});
    const identity = await identityPromise;
    const result = signedIn(await probePromise, identity, expiresAt);
    if (result.status === 'connected') return result;
    return {
      status: result.status === 'rejected' ? 'reconnectRequired' : 'unavailable',
      diagnostic: result.diagnostic,
    };
  } catch (error) {
    const result = failure(error, signal);
    return {
      status:
        result.status === 'rejected' ? 'reconnectRequired' : 'unavailable',
      diagnostic: result.diagnostic,
    };
  }
}

/** Runs under the refresh coordinator's lease; one token call and the rotated pair staged. */
export async function refreshVercelOAuth(
  context: ConnectedAccountMutationContext,
  options?: { signal?: AbortSignal },
): ReturnType<ConnectedAccountRuntime['refresh']> {
  const signal = signalOf(context, options?.signal);
  signal.throwIfAborted();
  try {
    if (context.configuration.target.modeId !== 'oauth')
      throw new OAuthFailure(reconnect());
    const [clientId, refresh, subject, email] = await Promise.all([
      context.credentials.get('oauthClientId', { signal }),
      context.credentials.get('refreshToken', { signal }),
      context.credentials.get('subject', { signal }),
      context.credentials.get('email', { signal }),
    ]);
    signal.throwIfAborted();
    if (!validToken(clientId))
      throw new OAuthFailure(
        reconnect('Reconnect Vercel to restore the sign-in client.'),
      );
    if (!validToken(refresh))
      throw new OAuthFailure(
        reconnect('Reconnect Vercel to restore offline access.'),
      );
    if (!validToken(subject))
      throw new OAuthFailure(
        reconnect('Reconnect Vercel to restore this sign-in.'),
      );
    const identity: Identity = { subject, email };
    const grant = await exchange(
      context,
      new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: clientId,
        refresh_token: refresh,
      }),
      signal,
      refresh,
    );
    await Promise.all([
      context.stagedCredentials.set('token', grant.token, { signal }),
      stage(context.stagedCredentials, grant, clientId, null, signal),
      context.stagedCredentials.delete(projectChoiceKey, { signal }),
    ]);
    const scope = scopeOf(context);
    return {
      status: 'connected',
      credentialKind: 'oauth',
      expiresAt: grant.expiresAtMs,
      scopes: [],
      providerIdentity: {
        accountId: identity.subject,
        email: identity.email,
        organizationId: scope?.teamId ?? null,
      },
    };
  } catch (error) {
    const result = failure(error, signal);
    return result.status === 'rejected'
      ? { status: 'reconnectRequired' as const, diagnostic: result.diagnostic }
      : result;
  }
}

export async function revokeVercelOAuth(
  context: ConnectedAccountReadContext,
  options?: { signal?: AbortSignal },
): ReturnType<ConnectedAccountRuntime['revoke']> {
  const signal = signalOf(context, options?.signal);
  signal.throwIfAborted();
  const manual = {
    status: 'remoteUnsupported' as const,
    diagnostic: diagnostic(
      'vercel_oauth_manual_revoke_required',
      'Remove Happier from the authorized applications in your Vercel account settings at https://vercel.com/account.',
    ),
  };
  try {
    if (context.configuration.target.modeId !== 'oauth')
      throw new OAuthFailure(reconnect());
    const [clientId, token] = await Promise.all([
      context.credentials.get('oauthClientId', { signal }),
      context.credentials.get('refreshToken', { signal }),
    ]);
    signal.throwIfAborted();
    if (!validToken(clientId))
      throw new OAuthFailure(
        reconnect('Reconnect Vercel to restore the sign-in client.'),
      );
    if (!validToken(token)) return manual;
    const response = await requestOAuthEndpoint(context.services.http, revokeUrl, signal, {
      form: new URLSearchParams({
        token,
        token_type_hint: 'refresh_token',
        client_id: clientId,
      }),
    });
    if (response.status === 200) return { status: 'remoteRevoked' };
    if ([400, 401, 403].includes(response.status)) return manual;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof OAuthFailure) return manual;
  }
  return {
    status: 'outcomeUnknown',
    diagnostic: diagnostic(
      'vercel_oauth_revocation_unknown',
      'Vercel did not confirm revocation. Check your authorized applications before retrying.',
    ),
  };
}
