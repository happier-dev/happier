import { isRecord } from '@happier-dev/plugin-sdk';
import { createManualTokenConnectedAccount, parseRetryAfterHeader, QuotaFetchError, type ConnectedAccountPortableRuntime, type ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';

import { OPENROUTER_KEY_LIMIT_ID, parseOpenRouterKeyUsage } from '../provider/usage/parsers.js';
import { OPENROUTER_KEY_USAGE_PATH, OPENROUTER_ORIGIN } from '../provider/contribution.js';

export const OPENROUTER_CONNECTED_ACCOUNT_ID = 'openrouter-api-key';

const keyUsageUrl = OPENROUTER_ORIGIN + OPENROUTER_KEY_USAGE_PATH;
const manualAccount = createManualTokenConnectedAccount({
  name: 'OpenRouter',
  keyDescription: 'an OpenRouter inference API key',
  codePrefix: 'openrouter',
  headers: [{ origin: OPENROUTER_ORIGIN, headerName: 'authorization', scheme: 'bearer' }],
  probe: {
    request: { url: keyUsageUrl, method: 'GET' },
    read(value) {
      if (!isRecord(value) || !isRecord(value.data) || typeof value.data.usage !== 'number') return undefined;
      if (value.data.is_management_key === true || value.data.is_provisioning_key === true) {
        return { status: 'rejected', diagnostic: { code: 'openrouter_inference_key_required', severity: 'error',
          message: 'Use an OpenRouter inference API key for model access.' } };
      }
      return { status: 'connected', credentialKind: 'token', displayName: 'OpenRouter API key', scopes: [] };
    },
  },
});

const keyExchangeUrl = OPENROUTER_ORIGIN + '/api/v1/auth/keys';

const authentication: ConnectedAccountRuntime['authentication'] = {
  modes: {
    ...manualAccount.runtime.authentication.modes,
    oauth: {
      kind: 'oauthAuthorizationCode',
      async begin(input) {
        const authorization = new URL('/auth', OPENROUTER_ORIGIN);
        if (input.callbackUrl) authorization.searchParams.set('callback_url', input.callbackUrl);
        authorization.searchParams.set('state', input.state);
        authorization.searchParams.set('code_challenge', input.pkce.challenge);
        authorization.searchParams.set('code_challenge_method', input.pkce.method);
        return { status: 'awaitingOAuthRedirect', authorizationUrl: authorization.href };
      },
      async complete(input, context, options) {
        const signal = options?.signal ? AbortSignal.any([context.signal, options.signal]) : context.signal;
        let payload: unknown;
        try {
          const response = await context.services.http.request({
            url: keyExchangeUrl, method: 'POST', redirect: 'error',
            headers: { 'content-type': 'application/json' },
            body: new TextEncoder().encode(JSON.stringify({
              code: input.code, code_verifier: input.pkceVerifier, code_challenge_method: 'S256',
            })),
          }, { signal });
          signal.throwIfAborted();
          if (response.status === 400 || response.status === 403) return {
            status: 'rejected', diagnostic: { code: 'connect_oauth_invalid_grant', severity: 'error',
              message: 'OpenRouter refused the sign-in code. Start sign-in again.' },
          };
          if (response.status === 200) payload = JSON.parse(new TextDecoder().decode(response.body));
        } catch { signal.throwIfAborted(); }
        if (!isRecord(payload) || typeof payload.key !== 'string' || !payload.key.trim() || /[\r\n]/u.test(payload.key)) return {
          status: 'outcomeUnknown', diagnostic: { code: 'openrouter_exchange_unconfirmed', severity: 'error',
            message: 'OpenRouter sign-in could not be confirmed. Start sign-in again.' },
        };
        try {
          await context.attemptCredentials.set('token', payload.key.trim(), { signal });
        } catch {
          signal.throwIfAborted();
          return { status: 'unavailable', diagnostic: { code: 'credential_storage_unavailable', severity: 'error',
            message: 'The OpenRouter key could not be saved. Try connecting again.' } };
        }
        signal.throwIfAborted();
        const accountId = typeof payload.user_id === 'string' ? payload.user_id.trim() : '';
        return {
          status: 'connected', credentialKind: 'token', accessMode: 'apiKey',
          displayName: 'OpenRouter API key', scopes: [],
          ...(accountId ? { providerIdentity: { accountId } } : {}),
        };
      },
      async cancel() {},
    },
  },
};

const quota: NonNullable<ConnectedAccountPortableRuntime['quota']> = async (context, options) => {
  const signal = options?.signal ? AbortSignal.any([context.signal, options.signal]) : context.signal;
  const credential = await manualAccount.portableRuntime.materialize?.({
    kind: 'httpHeaders', origin: OPENROUTER_ORIGIN, headerNames: ['authorization'],
  }, context, { signal });
  if (credential?.kind !== 'httpHeaders') throw new QuotaFetchError('OpenRouter inference key is unavailable', {
    quotaFetchErrorCode: 'missing_auth',
  });
  let response;
  try {
    response = await context.services.http.request({
      url: keyUsageUrl, method: 'GET', redirect: 'error', headers: credential.headers,
    }, { signal });
  } catch {
    signal.throwIfAborted();
    throw new QuotaFetchError('OpenRouter usage request failed', { quotaFetchErrorCode: 'network' });
  }
  signal.throwIfAborted();
  if (response.status !== 200 || response.finalUrl !== keyUsageUrl) {
    throw new QuotaFetchError('OpenRouter usage is unavailable', {
      status: response.status,
      quotaFetchErrorCode: response.status === 401 ? 'auth_failure'
        : response.status === 429 || response.status >= 500 ? 'provider_backoff' : 'network',
      ...parseRetryAfterHeader(response.headers['retry-after'], { nowMs: context.invokedAtMs }),
    });
  }
  try {
    const { meters } = parseOpenRouterKeyUsage(JSON.parse(new TextDecoder().decode(response.body)));
    return {
      observedAtMs: context.invokedAtMs,
      limits: meters.flatMap(({ providerLimitId, label, unit, used, limit, remaining, remainingPct, isExhausted, status }) =>
        providerLimitId === OPENROUTER_KEY_LIMIT_ID && (remaining != null || isExhausted === false)
          ? [{ id: providerLimitId, providerLimitId, label, unit, used, limit, remaining, remainingPct, isExhausted, status }] : []),
    };
  } catch {
    throw new QuotaFetchError('OpenRouter returned invalid usage', { quotaFetchErrorCode: 'malformed' });
  }
};

export const connectedApiKey: Readonly<{
  runtime: ConnectedAccountRuntime & Readonly<{ quota: typeof quota }>;
  portableRuntime: ConnectedAccountPortableRuntime;
}> = {
  runtime: { ...manualAccount.runtime, authentication, quota },
  portableRuntime: { ...manualAccount.portableRuntime, authentication },
};
