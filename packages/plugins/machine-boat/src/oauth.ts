import {
  buildOAuthAuthorizationCodeForm,
  buildOAuthAuthorizationCodeUrl,
  publicOAuthClientUnavailable,
  requestOAuthEndpoint,
  type ConnectedAccountAuthenticationModeRuntime,
  type ConnectedAccountCredentialStore,
  type ConnectedAccountReadContext,
  type ConnectedAccountRuntime,
} from '@happier-dev/plugin-sdk/connected-accounts';

const issuer = 'https://boat.dev';
const oauthBase = issuer + '/api/boat/oauth2';

export const boatOAuthScopes = [
  'account.read', 'sandbox.read', 'sandbox.create', 'sandbox.update', 'sandbox.stop', 'sandbox.resume',
  'sandbox.fork', 'sandbox.delete', 'ssh', 'exec', 'file.write', 'snapshot.read', 'snapshot.write',
] as const;

const CREDENTIAL_TOKEN_RE = /^[^\s\p{Cc}]+$/u;
const BEARER_TYPE_RE = /^Bearer$/iu;

type BoatGrantPayload = Readonly<{
  token_type: string;
  access_token: string;
  refresh_token: string;
  expires_in: number;
  scope?: string;
}>;

function parseGrantResponse(value: unknown): BoatGrantPayload | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const obj = value as Record<string, unknown>;
  const { token_type, access_token, refresh_token, expires_in, scope } = obj;
  if (typeof token_type !== 'string' || !BEARER_TYPE_RE.test(token_type)) return null;
  if (typeof access_token !== 'string' || !CREDENTIAL_TOKEN_RE.test(access_token)) return null;
  if (typeof refresh_token !== 'string' || !CREDENTIAL_TOKEN_RE.test(refresh_token)) return null;
  if (typeof expires_in !== 'number' || !Number.isInteger(expires_in) || expires_in <= 0) return null;
  if (scope !== undefined && typeof scope !== 'string') return null;
  return scope === undefined
    ? { token_type, access_token, refresh_token, expires_in }
    : { token_type, access_token, refresh_token, expires_in, scope };
}

function diagnostic(suffix: string, message: string) {
  return { code: 'boat_oauth_' + suffix, severity: 'error' as const, message };
}

const reconnect = { status: 'rejected', diagnostic: diagnostic('reconnect_required',
  'Boat did not grant a usable connection. Sign in with Boat again.') } as const;
const unavailable = { status: 'unavailable', diagnostic: diagnostic('unavailable',
  'Boat sign-in is temporarily unavailable. Try again.') } as const;
const exchangeUnknown = { status: 'outcomeUnknown', diagnostic: diagnostic('exchange_unknown',
  'Boat did not confirm the token exchange. Reconnect before trying again.') } as const;

function operationSignal(context: { signal: AbortSignal }, options?: { signal?: AbortSignal }) {
  return options?.signal ? AbortSignal.any([context.signal, options.signal]) : context.signal;
}

function connected(expiresAt: number, scope: string) {
  return { status: 'connected' as const, displayName: 'Boat', expiresAt, scopes: scope.split(/\s+/u).filter(Boolean) };
}

function coversScopes(scope: string, requiredScopes: string) {
  const granted = new Set(scope.split(/\s+/u).filter(Boolean));
  return requiredScopes.split(/\s+/u).filter(Boolean).every(value => granted.has(value));
}

async function exchange(
  context: Pick<ConnectedAccountReadContext, 'services'>,
  store: ConnectedAccountCredentialStore,
  form: URLSearchParams,
  signal: AbortSignal,
  previous?: Readonly<{ refreshToken: string; scope: string | null }>,
  requiredScopes?: string,
) {
  let response;
  try {
    response = await requestOAuthEndpoint(context.services.http, oauthBase + '/token', signal, { form });
  } catch {
    signal.throwIfAborted();
    return exchangeUnknown;
  }
  if ([400, 401, 403].includes(response.status)) return reconnect;
  if (response.status >= 500) return exchangeUnknown;
  if (response.status !== 200) return unavailable;

  let body: unknown;
  try { body = JSON.parse(new TextDecoder().decode(response.body)); }
  catch { return reconnect; }
  const grant = parseGrantResponse(body);
  // A successful Boat refresh always spends the previous refresh grant.
  if (!grant || grant.refresh_token === previous?.refreshToken) return reconnect;
  const scope = grant.scope ?? previous?.scope;
  if (scope === undefined || scope === null) return reconnect;
  if (requiredScopes && !coversScopes(scope, requiredScopes)) return reconnect;
  const expiresAt = Date.now() + grant.expires_in * 1_000;
  if (!Number.isSafeInteger(expiresAt)) return reconnect;
  await Promise.all([
    store.set('token', grant.access_token, { signal }),
    store.set('refreshToken', grant.refresh_token, { signal }),
    store.set('expiresAtMs', String(expiresAt), { signal }),
    store.set('scope', scope, { signal }),
  ]);
  return connected(expiresAt, scope);
}

export const boatOAuthMode: Extract<ConnectedAccountAuthenticationModeRuntime, { kind: 'oauthAuthorizationCode' }> = {
  kind: 'oauthAuthorizationCode',
  async begin(input, context, options) {
    const signal = operationSignal(context, options);
    const client = await context.configuration.getPublicOAuthClient?.({ signal });
    signal.throwIfAborted();
    if (!client) return publicOAuthClientUnavailable('Boat', 'boat_oauth_public_client_unavailable',
      'This Home does not offer Sign in with Boat. Connect with an API key instead.');
    const authorizationUrl = buildOAuthAuthorizationCodeUrl(oauthBase + '/authorize', input, client);
    if (!authorizationUrl) return reconnect;
    await Promise.all([
      context.attemptCredentials.set('oauthClientId', client.clientId, { signal }),
      context.attemptCredentials.set('requiredScopes', client.scopes.join(' '), { signal }),
    ]);
    return { status: 'awaitingOAuthRedirect', authorizationUrl, issuer };
  },
  async complete(input, context, options) {
    const signal = operationSignal(context, options);
    const [clientId, requiredScopes] = await Promise.all([
      context.attemptCredentials.get('oauthClientId', { signal }),
      context.attemptCredentials.get('requiredScopes', { signal }),
    ]);
    if (!clientId || !input.pkceVerifier) return reconnect;
    return exchange(context, context.attemptCredentials, buildOAuthAuthorizationCodeForm(input, clientId), signal, undefined, requiredScopes ?? undefined);
  },
  async cancel() {},
};

export const boatOAuthStatus: ConnectedAccountRuntime['status'] = async (context, options) => {
  const signal = operationSignal(context, options);
  const [rawExpiresAt, scope, requiredScopes] = await Promise.all([
    context.credentials.get('expiresAtMs', { signal }),
    context.credentials.get('scope', { signal }),
    context.credentials.get('requiredScopes', { signal }),
  ]);
  const expiresAt = Number(rawExpiresAt);
  if (requiredScopes && scope && !coversScopes(scope, requiredScopes)) {
    return { ...reconnect, status: 'reconnectRequired' };
  }
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0 || scope === null) return { ...reconnect, status: 'reconnectRequired' };
  return expiresAt <= Date.now() ? { status: 'expired' } : connected(expiresAt, scope);
};

export const refreshBoatOAuth: ConnectedAccountRuntime['refresh'] = async (context, options) => {
  const signal = operationSignal(context, options);
  const [clientId, refreshToken, scope, requiredScopes] = await Promise.all([
    context.credentials.get('oauthClientId', { signal }),
    context.credentials.get('refreshToken', { signal }),
    context.credentials.get('scope', { signal }),
    context.credentials.get('requiredScopes', { signal }),
  ]);
  if (!clientId || !refreshToken) return { ...reconnect, status: 'reconnectRequired' };
  const result = await exchange(context, context.stagedCredentials, new URLSearchParams({
    grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken,
  }), signal, { refreshToken, scope }, requiredScopes ?? undefined);
  return result.status === 'rejected' ? { ...result, status: 'reconnectRequired' } : result;
};

export const revokeBoatOAuth: ConnectedAccountRuntime['revoke'] = async (context, options) => {
  const signal = operationSignal(context, options);
  const manual = { status: 'remoteUnsupported', diagnostic: diagnostic('manual_revoke_required',
    'Disconnect Happier under OAuth apps in the Boat dashboard.') } as const;
  try {
    const token = await context.credentials.get('refreshToken', { signal });
    if (!token) return manual;
    const response = await requestOAuthEndpoint(context.services.http, oauthBase + '/revoke', signal, {
      form: new URLSearchParams({ token }),
    });
    if (response.status >= 200 && response.status < 300) return { status: 'remoteRevoked' };
    if ([400, 401, 403, 404].includes(response.status)) return manual;
  } catch { signal.throwIfAborted(); }
  return { status: 'outcomeUnknown', diagnostic: diagnostic('revocation_unknown',
    'Boat did not confirm revocation. Check OAuth apps in the Boat dashboard.') };
};
