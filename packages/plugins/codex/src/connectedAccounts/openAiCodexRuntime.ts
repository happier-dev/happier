import { PluginError } from '@happier-dev/plugin-sdk';
import {
  parseConnectedAccountTokenEndpointFailure,
  QuotaFetchError,
  type ConnectedAccountReadContext,
  type ConnectedAccountPortableRuntime,
  type ConnectedAccountAuthenticationContext as PluginConnectedAccountAuthenticationContext,
  type ConnectedAccountHealthResult as PluginConnectedAccountHealthResult,
  type ConnectedAccountRuntime as PluginConnectedAccountRuntime,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { OPENAI_CODEX_OAUTH_PROFILE } from './openAiCodexProfile.js';
import { CODEX_CLOUD_ORIGIN } from './service.js';

import { buildCodexCloudAuthFile } from '../agent/auth/services/openai/cloud/authFile.js';
import {
  buildCodexAuthorizationUrl,
  extractOpenAiAccountIdFromIdToken,
  readOpenAiIdentityFromIdToken,
  readCodexAccessTokenExpiresAtMs,
  resolveCodexTokenExpiresAtMs,
} from '../agent/auth/services/openai/cloud/oauth.js';
import {
  beginCodexDeviceAuthorization,
  pollCodexDeviceAuthorization,
} from '../agent/auth/services/openai/cloud/device.js';
import {
  OPENAI_CODEX_DEFAULT_USAGE_URL,
  createOpenAiCodexQuotaFetchError,
  parseOpenAiCodexConnectedAccountQuotaLimits,
} from '../agent/auth/services/quota/openaiFetcher.js';
import { mapCodexRateLimitResetCredits } from '../agent/auth/services/quota/rateLimitResetCredits.js';
import { CODEX_RATE_LIMIT_SNAPSHOT_STALE_AFTER_MS, codexResetEndsStopEarlier, readCodexRateLimitSnapshotPlanLabel, readCodexUsageLimitRecoveryEvidence } from '../agent/auth/services/quota/rateLimitSnapshot.js';
import { fetchCodexSubscription, OPENAI_CODEX_DEFAULT_SUBSCRIPTION_URL } from '../agent/auth/services/quota/subscription.js';
import {
  CODEX_RESET_CREDIT_WINDOW_UNAVAILABLE,
  consumeCodexRateLimitResetCredit,
  fetchCodexRateLimitResetCredits,
} from '../agent/auth/services/quota/rateLimitResetCreditsClient.js';

const ACCESS_TOKEN_KEY = 'accessToken';
const REFRESH_TOKEN_KEY = 'refreshToken';
const ID_TOKEN_KEY = 'idToken';
const PROVIDER_ACCOUNT_ID_KEY = 'providerAccountId';
const EXPIRES_AT_MS_KEY = 'expiresAtMs';
const LAST_REFRESH_AT_MS_KEY = 'lastRefreshAtMs';
const DEVICE_AUTH_ID_KEY = 'deviceAuthId';
const DEVICE_USER_CODE_KEY = 'deviceUserCode';
const DEVICE_POLL_INTERVAL_MS_KEY = 'devicePollIntervalMs';
const CODEX_AUTH_FILE_ID = 'auth.json';
const OPENAI_CODEX_OAUTH_TOKEN_ENV_KEY = 'OPENAI_CODEX_OAUTH_TOKEN';
const OPENAI_API_ORIGIN = 'https://api.openai.com';
const CHATGPT_API_ORIGIN = 'https://chatgpt.com';
const CODEX_SCOPES = OPENAI_CODEX_OAUTH_PROFILE.scopes;

type CodexTokens = Readonly<{
  accessToken: string;
  refreshToken: string;
  idToken: string;
  providerAccountId: string;
  expiresAtMs: number | null;
}>;
type CredentialStore = PluginConnectedAccountAuthenticationContext['attemptCredentials'];
type ConnectedAccountCredentialReader =
  Parameters<PluginConnectedAccountRuntime['status']>[0]['credentials'];

function diagnostic(code: string, message: string,
  credentialRefreshFailureKind?: ReturnType<typeof parseConnectedAccountTokenEndpointFailure>['kind'], providerHttpStatus?: number,
  providerErrorCode?: ReturnType<typeof parseConnectedAccountTokenEndpointFailure>['providerErrorCode']) {
  return { code, severity: 'error' as const, message,
    ...(credentialRefreshFailureKind === undefined && providerHttpStatus === undefined ? {} : { details: {
      ...(credentialRefreshFailureKind === undefined ? {} : { credentialRefreshFailureKind }),
      ...(providerHttpStatus === undefined ? {} : { providerHttpStatus }),
      ...(providerErrorCode === undefined ? {} : { providerErrorCode }),
    } }),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isExactOrigin(value: string, expected: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.origin === value && parsed.origin === expected;
  } catch {
    return false;
  }
}

function parseResponseBody(body: Uint8Array): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(body));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readCredentialExpiresAtMs(accessToken: string, storedExpiry: string): number | null {
  const expiresAt = Number(storedExpiry);
  return Number.isFinite(expiresAt) && expiresAt > 0
    ? expiresAt : readCodexAccessTokenExpiresAtMs(accessToken);
}

export async function writeCodexConnectedAccountTokens(
  store: CredentialStore,
  tokens: CodexTokens,
  options?: Readonly<{ signal?: AbortSignal }>,
): Promise<void> {
  await Promise.all([
    store.set(ACCESS_TOKEN_KEY, tokens.accessToken, options),
    store.set(REFRESH_TOKEN_KEY, tokens.refreshToken, options),
    store.set(ID_TOKEN_KEY, tokens.idToken, options),
    store.set(PROVIDER_ACCOUNT_ID_KEY, tokens.providerAccountId, options),
    tokens.expiresAtMs === null
      ? store.delete(EXPIRES_AT_MS_KEY, options)
      : store.set(EXPIRES_AT_MS_KEY, String(tokens.expiresAtMs), options),
    store.set(LAST_REFRESH_AT_MS_KEY, String(Date.now()), options),
  ]);
}

async function readCredential(
  credentials: ConnectedAccountCredentialReader,
  key: string,
  options?: Readonly<{ signal?: AbortSignal }>,
): Promise<string> {
  return (await credentials.get(key, options))?.trim() ?? '';
}

async function exchangeTokens(
  params: Readonly<{
    body: URLSearchParams;
    fallbackRefreshToken?: string;
    fallbackIdToken?: string;
    fallbackProviderAccountId?: string;
  }>,
  context: Pick<PluginConnectedAccountAuthenticationContext, 'services' | 'signal'>,
  options?: Readonly<{ signal?: AbortSignal }>,
): Promise<
  | Readonly<{ status: 'success'; tokens: CodexTokens }>
  | Readonly<{ status: 'rejected'; diagnostic: ReturnType<typeof diagnostic> }>
  | Readonly<{ status: 'unavailable'; diagnostic: ReturnType<typeof diagnostic> }>
  | Readonly<{ status: 'outcomeUnknown'; diagnostic: ReturnType<typeof diagnostic> }>
> {
  const signal = options?.signal ?? context.signal;
  let response: Awaited<ReturnType<typeof context.services.http.request>>;
  try {
    response = await context.services.http.request({
      url: OPENAI_CODEX_OAUTH_PROFILE.tokenUrl,
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new TextEncoder().encode(params.body.toString()),
      redirect: 'error',
    }, { signal });
  } catch (error) {
    if (signal.aborted) throw error;
    return {
      status: 'outcomeUnknown',
      diagnostic: diagnostic(
        'openai_codex_oauth_outcome_unknown',
        'OpenAI Codex did not return a conclusive OAuth result.',
      ),
    };
  }
  if (response.status >= 400 && response.status < 500 && response.status !== 429) {
    const failure = parseConnectedAccountTokenEndpointFailure(response);
    return {
      status: 'rejected',
      diagnostic: diagnostic(
        'openai_codex_oauth_rejected',
        'OpenAI rejected the Codex OAuth request.',
        failure.kind,
        response.status,
        failure.providerErrorCode,
      ),
    };
  }
  if (response.status < 200 || response.status >= 300) {
    return {
      status: 'outcomeUnknown',
      diagnostic: diagnostic(
        'openai_codex_oauth_outcome_unknown',
        'OpenAI Codex did not return a conclusive OAuth result.',
        undefined, response.status,
      ),
    };
  }
  const body = parseResponseBody(response.body);
  const freshIdToken = readString(body?.id_token);
  const idToken = freshIdToken || params.fallbackIdToken || '';
  const accessToken = readString(body?.access_token) || freshIdToken;
  const refreshToken = readString(body?.refresh_token) || params.fallbackRefreshToken || '';
  let providerAccountId = params.fallbackProviderAccountId ?? '';
  try {
    providerAccountId = idToken
      ? extractOpenAiAccountIdFromIdToken(idToken) || providerAccountId
      : providerAccountId;
  } catch {
    providerAccountId = params.fallbackProviderAccountId ?? '';
  }
  if (!accessToken || !refreshToken || !idToken) {
    return {
      status: 'outcomeUnknown',
      diagnostic: diagnostic(
        'openai_codex_oauth_response_invalid',
        'OpenAI Codex returned an incomplete OAuth result.',
        undefined,
        response.status,
      ),
    };
  }
  return {
    status: 'success',
    tokens: {
      accessToken,
      refreshToken,
      idToken,
      providerAccountId,
      expiresAtMs: resolveCodexTokenExpiresAtMs({ accessToken, expiresIn: body?.expires_in, now: Date.now() }),
    },
  };
}

export function codexConnectedAccountResult(tokens: CodexTokens) {
  const identity = readOpenAiIdentityFromIdToken(tokens.idToken);
  return {
    status: 'connected' as const,
    credentialKind: 'oauth' as const,
    ...(tokens.expiresAtMs === null ? {} : { expiresAt: tokens.expiresAtMs }),
    ...((tokens.providerAccountId || identity.email) ? {
      providerIdentity: {
        ...(tokens.providerAccountId ? { accountId: tokens.providerAccountId } : {}),
        ...(identity.email ? { email: identity.email } : {}),
      },
    } : {}),
    displayName: identity.name ?? identity.email ?? 'ChatGPT',
    scopes: CODEX_SCOPES,
  };
}

async function readHealth(
  credentials: ConnectedAccountCredentialReader,
  options?: Readonly<{ signal?: AbortSignal }>,
): Promise<PluginConnectedAccountHealthResult> {
  const [accessToken, expiresAtValue, idToken] = await Promise.all([
    readCredential(credentials, ACCESS_TOKEN_KEY, options),
    readCredential(credentials, EXPIRES_AT_MS_KEY, options),
    readCredential(credentials, ID_TOKEN_KEY, options),
  ]);
  const expiresAt = readCredentialExpiresAtMs(accessToken, expiresAtValue);
  if (!accessToken) {
    return {
      status: 'unavailable',
      diagnostic: diagnostic(
        'openai_codex_credentials_unavailable',
        'OpenAI Codex credentials are unavailable; reconnect the account.',
      ),
    };
  }
  const identity = readOpenAiIdentityFromIdToken(idToken);
  const displayName = identity.name ?? identity.email ?? 'ChatGPT';
  if (expiresAt !== null && expiresAt <= Date.now()) {
    return {
      status: 'expired',
      credentialKind: 'oauth',
      expiresAt,
      displayName,
      scopes: CODEX_SCOPES,
      diagnostic: diagnostic(
        'openai_codex_access_token_expired',
        'The OpenAI Codex access token has expired.',
      ),
    };
  }
  return {
    status: 'connected',
    credentialKind: 'oauth',
    ...(expiresAt === null ? {} : { expiresAt }),
    displayName,
    scopes: CODEX_SCOPES,
  };
}

async function readCurrentAccessMaterial(
  credentials: ConnectedAccountCredentialReader,
  options?: Readonly<{ signal?: AbortSignal }>,
): Promise<Readonly<{ accessToken: string; expiresAt: number | null }>> {
  const [accessToken, expiresAtValue] = await Promise.all([
    readCredential(credentials, ACCESS_TOKEN_KEY, options),
    readCredential(credentials, EXPIRES_AT_MS_KEY, options),
  ]);
  const expiresAt = readCredentialExpiresAtMs(accessToken, expiresAtValue);
  if (
    !accessToken
    || (expiresAt !== null && expiresAt <= Date.now())
  ) {
    throw new Error('OpenAI Codex connected-account credentials are unavailable');
  }
  return { accessToken, expiresAt };
}

async function readCodexConnectedAccountUsage(
  http: ConnectedAccountReadContext['services']['http'],
  accessToken: string,
  providerAccountId: string | null,
  signal: AbortSignal,
) {
  const response = await http.request({
    url: OPENAI_CODEX_DEFAULT_USAGE_URL,
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(providerAccountId
        ? { 'ChatGPT-Account-Id': providerAccountId }
        : {}),
      Accept: 'application/json',
    },
    redirect: 'error',
  }, { signal });
  if (response.status < 200 || response.status >= 300) {
    throw createOpenAiCodexQuotaFetchError(response, Date.now());
  }
  return parseResponseBody(response.body);
}

const readCodexQuota: NonNullable<ConnectedAccountPortableRuntime['quota']> = async (context, options) => {
  const signal = options?.signal ?? context.signal;
  const [accessToken, providerAccountId] = await Promise.all([
    readCredential(context.credentials, ACCESS_TOKEN_KEY, options),
    readCredential(context.credentials, PROVIDER_ACCOUNT_ID_KEY, options),
  ]);
  if (!accessToken) {
    throw new Error('OpenAI Codex connected-account credentials are unavailable');
  }
  const payload = await readCodexConnectedAccountUsage(context.services.http, accessToken, providerAccountId, signal);
  const planLabel = readCodexRateLimitSnapshotPlanLabel(payload);
  const observedAtMs = Date.now();
  const subscription = await fetchCodexSubscription({
    accessToken,
    accountId: providerAccountId,
    now: observedAtMs,
    staleAfterMs: CODEX_RATE_LIMIT_SNAPSHOT_STALE_AFTER_MS,
    subscriptionUrl: OPENAI_CODEX_DEFAULT_SUBSCRIPTION_URL,
    signal,
    runtimeFetch: context.services.http,
  });
  return {
    observedAtMs,
    ...(planLabel ? { planLabel } : {}),
    subscription,
    limits: parseOpenAiCodexConnectedAccountQuotaLimits(payload),
  };
};

const readCodexRecoveryCreditInventory: NonNullable<ConnectedAccountPortableRuntime['recoveryCredits']>['read'] = async (context, options) => {
  const rawResetCredits = await fetchCodexRateLimitResetCredits({
    accessToken: (await readCurrentAccessMaterial(context.credentials, options)).accessToken,
    accountId: await readCredential(context.credentials, PROVIDER_ACCOUNT_ID_KEY, options),
    runtimeFetch: context.services.http,
    signal: options?.signal ?? context.signal,
  });
  const mapped = mapCodexRateLimitResetCredits({ rawResetCredits });
  if (!mapped) throw new Error('OpenAI reset-credit fetch returned an invalid response');
  return {
    observedAtMs: Date.now(),
    availableCount: mapped.availableCount,
    credits: mapped.credits.map((credit) => ({
      providerCreditId: credit.id,
      status: credit.status === 'available' ? 'available' as const : 'unavailable' as const,
      ...(credit.expiresAtMs !== undefined ? { expiresAtMs: credit.expiresAtMs } : {}),
    })),
  };
};

const openAiCodexRuntimeDefinition: PluginConnectedAccountRuntime = {
  authentication: {
    modes: {
      oauth: {
        kind: 'oauthAuthorizationCode',
        async begin(input) {
          return {
            status: 'awaitingOAuthRedirect',
            authorizationUrl: buildCodexAuthorizationUrl({
              redirectUri: input.callbackUrl,
              state: input.state,
              challenge: input.pkce.challenge,
            }),
          };
        },
        async complete(input, context, options) {
          const exchanged = await exchangeTokens({
            body: new URLSearchParams({
              grant_type: 'authorization_code',
              client_id: OPENAI_CODEX_OAUTH_PROFILE.clientId,
              code: input.code,
              code_verifier: input.pkceVerifier,
              redirect_uri: input.callbackUrl,
            }),
          }, context, options);
          if (exchanged.status !== 'success') return exchanged;
          await writeCodexConnectedAccountTokens(context.attemptCredentials, exchanged.tokens, options);
          return codexConnectedAccountResult(exchanged.tokens);
        },
        async cancel() {},
      },
      device: {
        kind: 'oauthDeviceCode',
        async begin(context, options) {
          const signal = options?.signal ?? context.signal;
          const authorization = await beginCodexDeviceAuthorization({
            http: context.services.http,
            now: Date.now(),
            signal,
          });
          await Promise.all([
            context.attemptCredentials.set(DEVICE_AUTH_ID_KEY, authorization.deviceAuthId, options),
            context.attemptCredentials.set(DEVICE_USER_CODE_KEY, authorization.userCode, options),
            context.attemptCredentials.set(DEVICE_POLL_INTERVAL_MS_KEY, String(authorization.pollIntervalMs), options),
          ]);
          return {
            status: 'awaitingDeviceAuthorization',
            verificationUri: authorization.verificationUrl,
            userCode: authorization.userCode,
            expiresAtMs: authorization.expiresAtMs,
            pollIntervalMs: authorization.pollIntervalMs,
          };
        },
        async poll(context, options) {
          const [deviceAuthId, userCode, pollIntervalValue] = await Promise.all([
            readCredential(context.attemptCredentials, DEVICE_AUTH_ID_KEY, options),
            readCredential(context.attemptCredentials, DEVICE_USER_CODE_KEY, options),
            readCredential(context.attemptCredentials, DEVICE_POLL_INTERVAL_MS_KEY, options),
          ]);
          const pollIntervalMs = Number(pollIntervalValue);
          if (!deviceAuthId || !userCode || !Number.isFinite(pollIntervalMs)) {
            return {
              status: 'unavailable',
              diagnostic: diagnostic(
                'openai_codex_device_transaction_unavailable',
                'The OpenAI Codex device authorization attempt is unavailable.',
              ),
            };
          }
          const result = await pollCodexDeviceAuthorization({
            http: context.services.http,
            now: Date.now(),
            signal: options?.signal ?? context.signal,
            deviceAuthId,
            userCode,
            pollIntervalMs,
          });
          if (result.status === 'pending') return result;
          const tokens: CodexTokens = {
            accessToken: result.tokens.access_token,
            refreshToken: result.tokens.refresh_token,
            idToken: result.tokens.id_token,
            providerAccountId: result.tokens.account_id,
            expiresAtMs: result.tokens.expires_at ?? null,
          };
          await writeCodexConnectedAccountTokens(context.attemptCredentials, tokens, options);
          return codexConnectedAccountResult(tokens);
        },
        async cancel() {},
      },
    },
  },
  async refresh(context, options) {
    const refreshToken = await readCredential(context.credentials, REFRESH_TOKEN_KEY, options);
    if (!refreshToken) {
      return {
        status: 'reconnectRequired',
        diagnostic: diagnostic(
          'openai_codex_refresh_token_unavailable',
          'The OpenAI Codex refresh token is unavailable; reconnect the account.',
        ),
      };
    }
    const [idToken, providerAccountId] = await Promise.all([
      readCredential(context.credentials, ID_TOKEN_KEY, options),
      readCredential(context.credentials, PROVIDER_ACCOUNT_ID_KEY, options),
    ]);
    const exchanged = await exchangeTokens({
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: OPENAI_CODEX_OAUTH_PROFILE.clientId,
        refresh_token: refreshToken,
      }),
      fallbackRefreshToken: refreshToken,
      fallbackIdToken: idToken,
      fallbackProviderAccountId: providerAccountId,
    }, context, options);
    if (exchanged.status === 'rejected') {
      return {
        status: exchanged.diagnostic.details?.credentialRefreshFailureKind === 'invalid_grant'
          ? 'reconnectRequired' : 'outcomeUnknown',
        diagnostic: exchanged.diagnostic,
      };
    }
    if (exchanged.status !== 'success') return exchanged;
    await writeCodexConnectedAccountTokens(context.stagedCredentials, exchanged.tokens, options);
    return codexConnectedAccountResult(exchanged.tokens);
  },
  async revoke() {
    return { status: 'remoteUnsupported' };
  },
  async status(context, options) {
    return readHealth(context.credentials, options);
  },
  quota: readCodexQuota,
  recoveryCredits: {
    read: readCodexRecoveryCreditInventory,
    async consume(request, context, options) {
      const signal = options?.signal ?? context.signal;
      const { accessToken } = await readCurrentAccessMaterial(context.credentials, options);
      const providerAccountId = await readCredential(context.credentials, PROVIDER_ACCOUNT_ID_KEY, options);
      // The live limit identifies the reset, so read it before every spend.
      const payload = await readCodexConnectedAccountUsage(context.services.http, accessToken, providerAccountId, signal)
        .catch((error: unknown) => {
          if (error instanceof QuotaFetchError) {
            throw new QuotaFetchError(error.message, { ...error, recoveryCreditConsumeOutcomeUnknown: false });
          }
          throw new QuotaFetchError('OpenAI Codex usage could not be read before reset.', {
            quotaFetchErrorCode: 'network', recoveryCreditConsumeOutcomeUnknown: false,
          });
        });
      if (!payload) {
        throw new QuotaFetchError('OpenAI Codex returned malformed usage before reset.', {
          quotaFetchErrorCode: 'malformed', recoveryCreditConsumeOutcomeUnknown: false,
        });
      }
      const limit = readCodexUsageLimitRecoveryEvidence(payload, Date.now());
      const exhausted = limit !== null && limit.result.status !== 'ready';
      // Automatic recovery sends the ids of the stopped limit and the models, as far as they are known.
      // Only a person may use a reset before the limit is reached, or when the work stays stopped.
      if (request.providerLimitIds !== undefined) {
        if (!exhausted) return { status: 'nothing_to_reset' };
        // The pool asks its next account.
        if (!codexResetEndsStopEarlier(payload, request.providerLimitIds, Date.now())) return { status: 'not_available' };
      }
      if (exhausted && limit.resetAtMs === null) {
        throw new QuotaFetchError(CODEX_RESET_CREDIT_WINDOW_UNAVAILABLE.message, {
          quotaFetchErrorCode: 'malformed', providerCode: CODEX_RESET_CREDIT_WINDOW_UNAVAILABLE.code,
          recoveryCreditConsumeOutcomeUnknown: false,
        });
      }

      const outcome = await consumeCodexRateLimitResetCredit({
        accessToken,
        accountId: providerAccountId,
        runtimeFetch: context.services.http,
        signal,
        limitResetAtMs: limit?.resetAtMs ?? null,
        fallbackIdempotencyKey: request.idempotencyKey,
        providerCreditId: request.providerCreditId,
      });
      switch (outcome.code) {
        case 'reset': return { status: 'consumed' };
        case 'already_redeemed': return { status: 'already_consumed' };
        case 'no_credit': return { status: 'not_available' };
        case 'nothing_to_reset': return { status: 'nothing_to_reset' };
      }
    },
  },
  async materialize(request, context, options) {
    if (request.kind === 'environment') {
      const env: Record<string, string> = {};
      if (request.keys.includes(OPENAI_CODEX_OAUTH_TOKEN_ENV_KEY)) {
        const { accessToken } = await readCurrentAccessMaterial(
          context.credentials,
          options,
        );
        env[OPENAI_CODEX_OAUTH_TOKEN_ENV_KEY] = accessToken;
      }
      return { kind: 'environment', env };
    }
    if (request.kind === 'httpHeaders') {
      const cloud = isExactOrigin(request.origin, CODEX_CLOUD_ORIGIN);
      if (
        !cloud && !isExactOrigin(request.origin, OPENAI_API_ORIGIN)
        && !isExactOrigin(request.origin, CHATGPT_API_ORIGIN)
      ) {
        throw new Error('OpenAI Codex connected accounts cannot materialize credentials for this origin');
      }
      const { accessToken, expiresAt } = await readCurrentAccessMaterial(context.credentials, options);
      const requestedNames = new Set(
        request.headerNames.map((name) => name.toLowerCase()),
      );
      if (
        requestedNames.size !== request.headerNames.length
        || !requestedNames.has('authorization')
        || (cloud && !requestedNames.has('chatgpt-account-id'))
        || [...requestedNames].some((name) =>
          name !== 'authorization' && name !== 'chatgpt-account-id')
      ) {
        throw new Error('OpenAI Codex connected accounts received an unsupported HTTP-header request');
      }
      const headers: Record<string, string> = {};
      if (requestedNames.has('authorization')) {
        headers.Authorization = `Bearer ${accessToken}`;
      }
      if (requestedNames.has('chatgpt-account-id')) {
        const providerAccountId = await readCredential(
          context.credentials,
          PROVIDER_ACCOUNT_ID_KEY,
          options,
        );
        if (providerAccountId) {
          headers['ChatGPT-Account-Id'] = providerAccountId;
        } else if (cloud) {
          throw new PluginError({ code: 'provider_endpoint_auth_required',
            message: 'Reconnect the selected ChatGPT account to list Codex Cloud environments.', effectAttempted: false });
        }
      }
      return { kind: 'httpHeaders', headers, ...(expiresAt === null ? {} : { expiresAt }) };
    }
    if (request.kind !== 'files') {
      throw new Error('OpenAI Codex connected accounts support native credential-file materialization only');
    }
    const files: Record<string, Uint8Array> = {};
    if (!request.fileIds.includes(CODEX_AUTH_FILE_ID)) return { kind: 'files', files };
    // All native-file fields use the same admitted revision. Keep each host
    // currentness fence while avoiding sequential independent transport waits.
    const [accessToken, idToken, providerAccountId, lastRefreshValue] = await Promise.all([
      readCredential(context.credentials, ACCESS_TOKEN_KEY, options),
      readCredential(context.credentials, ID_TOKEN_KEY, options),
      readCredential(context.credentials, PROVIDER_ACCOUNT_ID_KEY, options),
      readCredential(context.credentials, LAST_REFRESH_AT_MS_KEY, options),
    ]);
    if (!accessToken) {
      throw new Error('OpenAI Codex connected-account credentials are unavailable');
    }
    const lastRefreshAt = Number(lastRefreshValue);
    const lastRefreshIso = new Date(
      Number.isFinite(lastRefreshAt) && lastRefreshAt > 0 ? lastRefreshAt : 0,
    ).toISOString();
    files[CODEX_AUTH_FILE_ID] = new TextEncoder().encode(JSON.stringify(
      buildCodexCloudAuthFile({
        accessToken,
        idToken: idToken || null,
        accountId: providerAccountId || null,
        lastRefreshIso,
      }),
    ));
    return { kind: 'files', files };
  },
};

export const openAiCodexConnectedAccountRuntime: PluginConnectedAccountRuntime = Object.freeze(
  openAiCodexRuntimeDefinition,
);

export const openAiCodexAccountRuntime: ConnectedAccountPortableRuntime = {
  authentication: openAiCodexConnectedAccountRuntime.authentication,
  materialize: openAiCodexConnectedAccountRuntime.materialize,
  quota: readCodexQuota,
  recoveryCredits: { read: readCodexRecoveryCreditInventory },
};
