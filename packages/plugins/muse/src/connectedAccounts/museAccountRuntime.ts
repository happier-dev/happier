const MUSE_ACCOUNT_UTF8_ENCODER = new TextEncoder();
const MUSE_ACCOUNT_UTF8_DECODER = new TextDecoder();
import { PluginError } from '@happier-dev/plugin-sdk';
import { requestDeviceGrantStep, type ConnectedAccountAuthCompletionResult, type ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { META_INFERENCE_HEADERS, META_API_KEY_ENV_KEY, MUSE_CODE_CREDENTIAL_ENV_KEY, MUSE_NATIVE_AUTH_FILE_ID } from './declarations.js';
import { buildMuseNativeAuth, museRecord, resolveMuseNativeAccessExpiryMs, type MuseNativeMetaAuth } from './nativeAuth.js';
import { parseMuseMintCompletionObservation, readMuseQuotaObservation } from './observations.js';

const CLIENT_ID = '1031625952748946';
const META_API_ORIGIN = 'https://api.meta.ai';
const META_HEADERS = { Accept: 'application/json', ...META_INFERENCE_HEADERS };
type AuthContext = Parameters<Extract<ConnectedAccountRuntime['authentication']['modes'][string], { kind: 'oauthDeviceCode' }>['poll']>[0];
type CredentialStore = AuthContext['attemptCredentials'];
type CredentialReader = Pick<CredentialStore, 'get'>;
type SignalOptions = Readonly<{ signal?: AbortSignal }>;

function diagnostic(code: string, reason: string, httpStatus?: number) {
  return { code, severity: 'error' as const, message: 'Muse account operation could not complete.', details: { reason, ...(httpStatus === undefined ? {} : { httpStatus }) } };
}
function nonBlank(value: unknown): value is string { return typeof value === 'string' && value.trim().length > 0; }
/**
 * Muse's stored keys are `accountToken` and `inferenceKey`. A build carrying 6d97291a310 wrote
 * them as `accessToken` and `apiKey`; reads accept that shape and every write returns to the original.
 */
const MUSE_REWRITTEN_KEYS = { accountToken: 'accessToken', inferenceKey: 'apiKey' } as const;
async function read(store: CredentialReader, key: string, options?: SignalOptions) {
  const rewritten = Object.hasOwn(MUSE_REWRITTEN_KEYS, key) ? MUSE_REWRITTEN_KEYS[key as keyof typeof MUSE_REWRITTEN_KEYS] : null;
  return await store.get(key, options) ?? (rewritten ? await store.get(rewritten, options) : null) ?? '';
}
/** Writes the original keys and drops the rewritten ones, so builds before and after 6d97291a310 read it. */
async function writeMuseSecret(store: CredentialStore, key: keyof typeof MUSE_REWRITTEN_KEYS, value: string, options?: SignalOptions) {
  await store.set(key, value, options);
  await store.delete(MUSE_REWRITTEN_KEYS[key], options);
}

/** The same sealed credential shapes serve health, explicit tests and native delivery. */
async function readMuseUsableCredentials(store: CredentialReader, options?: SignalOptions) {
  const [mode, key, storedExpiry] = await Promise.all([
    read(store, 'credentialMode', options), read(store, 'inferenceKey', options), store.get('expiresAtMs', options),
  ]);
  const expiry = storedExpiry ?? '';
  if (!mode) return null;
  if (key) return { mode, key, expiry };
  if (mode !== 'native') return null;
  const [token, mechanism] = await Promise.all(['accountToken', 'nativeMechanism'].map(name => read(store, name, options)));
  const deadline = Number(storedExpiry);
  return token && mechanism === '"oauth"'
    && (storedExpiry == null || (Number.isFinite(deadline) && deadline > Date.now()))
    ? { mode, key, expiry } : null;
}

/** Named fields remain in the host's existing sealed credential payload. */
export async function stageMuseNativeCredentials(store: CredentialStore, meta: MuseNativeMetaAuth, options?: SignalOptions): Promise<void> {
  await Promise.all([
    writeMuseSecret(store, 'accountToken', meta.access_token, options), writeMuseSecret(store, 'inferenceKey', meta.api_key, options),
    store.set('nativeApiBaseUrl', meta.api_base_url, options), store.set('nativeObtainedVia', meta.obtained_via, options),
    ...([
      ['nativeMechanism', meta.mechanism], ['nativeExpiresAt', meta.expires_at], ['nativeSubsActive', meta.subs_active],
      ['nativeUserEmail', meta.user_email], ['nativeUserFullName', meta.user_full_name],
    ] as const).map(([key, value]) => value === undefined ? store.delete(key, options) : store.set(key, JSON.stringify(value), options)),
  ]);
  const expiry = meta.mechanism === 'oauth' ? resolveMuseNativeAccessExpiryMs(meta.access_token) : null;
  // Device login already staged expires_in; an import without expiry must not invent it.
  if (expiry !== null) await store.set('expiresAtMs', String(expiry), options);
  await store.set('credentialMode', 'native', options);
}

async function readNativeMeta(store: CredentialReader, options?: SignalOptions): Promise<MuseNativeMetaAuth> {
  const [access_token, api_key, api_base_url, obtained_via, mechanism, expires_at, subs_active, user_email, user_full_name] = await Promise.all([
    'accountToken', 'inferenceKey', 'nativeApiBaseUrl', 'nativeObtainedVia', 'nativeMechanism', 'nativeExpiresAt',
    'nativeSubsActive', 'nativeUserEmail', 'nativeUserFullName',
  ].map(key => read(store, key, options)));
  // These values were parsed once at the HTTP/native-file boundary, then sealed by the host.
  return { access_token, api_key, api_base_url, obtained_via,
    ...(mechanism ? { mechanism: JSON.parse(mechanism) as string } : {}),
    ...(expires_at ? { expires_at: JSON.parse(expires_at) as number } : {}),
    ...(subs_active ? { subs_active: JSON.parse(subs_active) as boolean } : {}),
    ...(user_email ? { user_email: JSON.parse(user_email) as string | null } : {}),
    ...(user_full_name ? { user_full_name: JSON.parse(user_full_name) as string | null } : {}),
  };
}

export async function museAccountConnectedResult(store: CredentialReader, options?: SignalOptions): Promise<Extract<ConnectedAccountAuthCompletionResult, { status: 'connected' }>> {
  const [mode, mechanism, email] = await Promise.all([
    'credentialMode', 'nativeMechanism', 'nativeUserEmail',
  ].map(key => read(store, key, options)));
  const providerEmail = email ? JSON.parse(email) as string | null : null;
  const accountLogin = mode === 'native' && mechanism === '"oauth"';
  return { status: 'connected', credentialKind: accountLogin ? 'oauth' : 'token',
    accessMode: accountLogin ? 'subscription' : 'apiKey',
    displayName: 'Muse', scopes: [], ...(providerEmail ? { providerIdentity: { email: providerEmail } } : {}),
  };
}

async function mintAccountKey(context: AuthContext, options?: SignalOptions): Promise<ConnectedAccountAuthCompletionResult> {
  const signal = options?.signal ?? context.signal;
  await context.attemptCredentials.set('mintStarted', 'true', options);
  let response;
  try {
    response = await context.services.http.request({ url: `${META_API_ORIGIN}/muse-code/key`, method: 'POST', redirect: 'error',
      headers: { ...META_HEADERS, 'Content-Type': 'application/json', Authorization: `Bearer ${await read(context.attemptCredentials, 'accountToken', options)}` },
      body: MUSE_ACCOUNT_UTF8_ENCODER.encode('{}'),
    }, { signal });
  } catch (error) {
    signal.throwIfAborted();
    return { status: 'outcomeUnknown', diagnostic: diagnostic('connected_account_authentication_outcome_unknown', 'key_mint_transport') };
  }
  signal.throwIfAborted();
  if (response.status < 200 || response.status >= 300) {
    const failure = diagnostic('connected_account_authentication_failed', 'key_mint_http', response.status);
    return response.status >= 400 && response.status < 500 && response.status !== 429
      ? { status: 'rejected', diagnostic: failure }
      : { status: 'outcomeUnknown', diagnostic: failure };
  }
  let body: Record<string, unknown> | null;
  try { body = museRecord(JSON.parse(MUSE_ACCOUNT_UTF8_DECODER.decode(response.body))); } catch { body = null; }
  if (body?.require_payment === true || body?.is_subs_active === false) {
    return { status: 'rejected', diagnostic: diagnostic('connected_account_authentication_failed', body.require_payment === true ? 'payment_required' : 'subscription_inactive') };
  }
  if (!body || !nonBlank(body.api_key) || !nonBlank(body.base_url) || typeof body.is_subs_active !== 'boolean') {
    return { status: 'outcomeUnknown', diagnostic: diagnostic('connected_account_authentication_outcome_unknown', 'key_mint_response_invalid') };
  }
  const completionObservation = parseMuseMintCompletionObservation(body, Date.now());
  await stageMuseNativeCredentials(context.attemptCredentials, {
    access_token: await read(context.attemptCredentials, 'accountToken', options), api_key: body.api_key, api_base_url: body.base_url,
    mechanism: 'oauth', obtained_via: 'device_code', subs_active: body.is_subs_active,
    user_email: typeof body.user_email === 'string' ? body.user_email : null,
    user_full_name: typeof body.user_full_name === 'string' ? body.user_full_name : null,
  }, options);
  await Promise.all(['deviceCode', 'devicePollIntervalMs', 'mintStarted'].map(key => context.attemptCredentials.delete(key, options)));
  return { ...await museAccountConnectedResult(context.attemptCredentials, options), includesApiKey: true,
    ...(completionObservation ? { completionObservation } : {}) };
}

export const museConnectedAccountRuntime: ConnectedAccountRuntime = {
  authentication: { modes: {
    device: {
      kind: 'oauthDeviceCode',
      async begin(context, options) {
        const result = await requestDeviceGrantStep({ http: context.services.http,
          url: 'https://auth.meta.com/oidc/device/authorization/', fields: { client_id: CLIENT_ID }, headers: META_HEADERS,
          // RFC 8628 §3.2 supplies five seconds when the authorization response omits interval.
          pollIntervalMs: 5000,
          async parseSuccess(value) {
            const body = museRecord(value);
            if (!body || !nonBlank(body.device_code) || !nonBlank(body.user_code) || !nonBlank(body.verification_uri)
              || typeof body.expires_in !== 'number' || !Number.isFinite(body.expires_in) || body.expires_in <= 0
              || (body.interval !== undefined && (typeof body.interval !== 'number' || !Number.isFinite(body.interval) || body.interval <= 0))) {
              return { status: 'unavailable' as const, diagnostic: diagnostic('device_grant_response_invalid', 'device_authorization_response') };
            }
            const pollIntervalMs = (typeof body.interval === 'number' ? body.interval : 5) * 1000;
            await Promise.all([
              context.attemptCredentials.set('deviceCode', body.device_code, options),
              context.attemptCredentials.set('devicePollIntervalMs', String(pollIntervalMs), options),
            ]);
            return { status: 'awaitingDeviceAuthorization' as const, verificationUri: body.verification_uri,
              ...(nonBlank(body.verification_uri_complete) ? { verificationUriComplete: body.verification_uri_complete } : {}),
              userCode: body.user_code, expiresAtMs: Date.now() + body.expires_in * 1000, pollIntervalMs };
          },
        }, { signal: options?.signal ?? context.signal });
        return result.status === 'pending'
          ? { status: 'unavailable', diagnostic: diagnostic('device_grant_response_invalid', 'unexpected_begin_pending') } : result;
      },
      async poll(context, options) {
        const [credentialMode, mintStarted, deviceCode, interval] = await Promise.all(
          ['credentialMode', 'mintStarted', 'deviceCode', 'devicePollIntervalMs'].map(key => read(context.attemptCredentials, key, options)),
        );
        if (credentialMode) return museAccountConnectedResult(context.attemptCredentials, options);
        if (mintStarted) return { status: 'outcomeUnknown', diagnostic: diagnostic('connected_account_authentication_outcome_unknown', 'key_mint_interrupted') };
        if (!deviceCode || !interval) return { status: 'unavailable', diagnostic: diagnostic('device_grant_response_invalid', 'device_attempt_unavailable') };
        const result = await requestDeviceGrantStep({ http: context.services.http, url: 'https://auth.meta.com/oidc/device/token/',
          fields: { client_id: CLIENT_ID, grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: deviceCode },
          headers: META_HEADERS, pollIntervalMs: Number(interval),
          async parseSuccess(value): Promise<ConnectedAccountAuthCompletionResult> {
            const body = museRecord(value);
            if (!body || !nonBlank(body.access_token)) return { status: 'unavailable', diagnostic: diagnostic('device_grant_response_invalid', 'device_token_response') };
            await writeMuseSecret(context.attemptCredentials, 'accountToken', body.access_token, options);
            if (typeof body.expires_in === 'number' && Number.isFinite(body.expires_in) && body.expires_in >= 0) {
              await context.attemptCredentials.set('expiresAtMs', String(Date.now() + body.expires_in * 1000), options);
            }
            return mintAccountKey(context, options);
          },
        }, { signal: options?.signal ?? context.signal });
        if (result.status === 'pending') await context.attemptCredentials.set('devicePollIntervalMs', String(result.retryAfterMs), options);
        return result;
      },
      async cancel() {},
    },
    'api-key': {
      kind: 'manual',
      async complete(input, context, options) {
        if (!nonBlank(input.fields.apiKey)) return { status: 'rejected', diagnostic: diagnostic('connected_account_authentication_failed', 'missing_api_key') };
        await writeMuseSecret(context.attemptCredentials, 'inferenceKey', input.fields.apiKey.trim(), options);
        await context.attemptCredentials.set('credentialMode', 'manual', options);
        return { status: 'connected', credentialKind: 'token', displayName: 'Muse API key', scopes: [] };
      },
    },
  } },
  async refresh(context, options) {
    // Muse has no refresh grant: a usable login stays connected and an unusable one needs a reconnect.
    // A record in the 6d97291a310 shape is written back in the original keys here, so builds without
    // the dual read recover it without a reconnect.
    if (!await readMuseUsableCredentials(context.credentials, options)) {
      return { status: 'reconnectRequired', diagnostic: diagnostic('connected_account_refresh_unsupported', 'explicit_reconnect_required') };
    }
    const keys = Object.keys(MUSE_REWRITTEN_KEYS) as (keyof typeof MUSE_REWRITTEN_KEYS)[];
    const readPairs = await Promise.all(keys.map(async (key) => {
      const [moved, existing] = await Promise.all([
        context.credentials.get(MUSE_REWRITTEN_KEYS[key], options),
        context.credentials.get(key, options),
      ]);
      return { key, moved, existing };
    }));
    await Promise.all(
      readPairs
        .filter((pair): pair is { key: keyof typeof MUSE_REWRITTEN_KEYS; moved: string; existing: null } => pair.moved !== null && pair.existing === null)
        .map(({ key, moved }) => writeMuseSecret(context.stagedCredentials, key, moved, options)),
    );
    return museAccountConnectedResult(context.credentials, options);
  },
  async revoke() { return { status: 'remoteUnsupported' }; },
  async status(context, options) {
    if (!await readMuseUsableCredentials(context.credentials, options)) return { status: 'unavailable', diagnostic: diagnostic('plugin_connected_account_credentials_unavailable', 'credentials_missing') };
    // Account-token expiry is not the lifetime of the separately minted inference key.
    return museAccountConnectedResult(context.credentials, options);
  },
  async testConnection(context, options) {
    const signal = options?.signal ?? context.signal;
    signal.throwIfAborted();
    const credential = await readMuseUsableCredentials(context.credentials, { signal });
    if (!credential) return { status: 'needsReauth', code: 'muse_credentials_unavailable', reason: 'Reconnect Muse to test its connection.' };
    const { mode, key } = credential;
    // MSP usage/read is cached; usage/refresh acquires an inference key. Neither proves a read-only remote test for an access-only snapshot.
    if (!key) return { status: 'unsupported', code: 'muse_test_access_only_unsupported', reason: 'This shared Muse login contains an access token only. A remote connection test requires acquiring an inference key, which this read-only test does not do.' };
    const nativeBase = await read(context.credentials, 'nativeApiBaseUrl', { signal });
    const base = mode === 'native' ? nativeBase.replace(/\/+$/u, '') : `${META_API_ORIGIN}/v1`;
    // Meta's documented authenticated read is /v1/models; MSP usage/read is only a local cache.
    if (base !== `${META_API_ORIGIN}/v1`) return { status: 'unsupported', code: 'muse_test_endpoint_unsupported', reason: 'A connection check is not available for this Muse API server.' };
    let response;
    try {
      response = await context.services.http.request({ url: `${base}/models`, method: 'GET', redirect: 'error',
        headers: { ...META_HEADERS, Authorization: `Bearer ${key}` } }, { signal });
    } catch {
      signal.throwIfAborted();
      return { status: 'networkUnavailable', code: 'muse_test_transport_unavailable', reason: 'Muse could not be reached.' };
    }
    signal.throwIfAborted();
    if (response.status >= 200 && response.status < 300) return { status: 'ok' };
    return { status: response.status === 401 ? 'needsReauth' : 'networkUnavailable',
      code: `muse_test_http_${response.status}`, reason: `Muse returned HTTP ${response.status} for the connection check.` };
  },
  async quota() { return readMuseQuotaObservation(); },
  async materialize(request, context, options) {
    const credential = await readMuseUsableCredentials(context.credentials, options);
    if (!credential || (!credential.key && request.kind === 'httpHeaders')) throw new PluginError({ code: 'plugin_connected_account_credentials_unavailable', message: 'Muse credentials are unavailable; reconnect the account.' });
    const { mode, key, expiry } = credential;
    // Native Muse reads access-only login from its isolated home and acquires its own inference key.
    if (!key && request.kind === 'environment') return { kind: 'environment', env: {} };
    if (request.kind === 'environment') {
      const env: Record<string, string> = request.keys.includes(META_API_KEY_ENV_KEY) ? { [META_API_KEY_ENV_KEY]: key } : {};
      if (request.keys.includes(MUSE_CODE_CREDENTIAL_ENV_KEY)) {
        const mechanism = await read(context.credentials, 'nativeMechanism', options);
        if (mode !== 'native' || mechanism !== '"oauth"') return { kind: 'environment', env };
        const accessToken = await read(context.credentials, 'accountToken', options);
        if (!accessToken || (expiry && Number(expiry) <= Date.now())) {
          throw new PluginError({ code: 'plugin_connected_account_credentials_unavailable', message: 'The Muse account token is unavailable or expired; reconnect the account.' });
        }
        env[MUSE_CODE_CREDENTIAL_ENV_KEY] = JSON.stringify({ oauthAccessToken: accessToken, apiKey: key });
      }
      return { kind: 'environment', env };
    }
    if (request.kind === 'httpHeaders') {
      if (request.headerNames.some(name => !['authorization', 'x-api-version'].includes(name.toLowerCase()))) {
        throw new PluginError({ code: 'plugin_connected_account_materialization_unsupported', message: 'Muse does not support this credential destination.' });
      }
      const requested = new Set(request.headerNames.map(name => name.toLowerCase()));
      const headers: Record<string, string> = { ...(requested.has('authorization') ? { Authorization: `Bearer ${key}` } : {}), ...(requested.has('x-api-version') ? { ...META_INFERENCE_HEADERS } : {}) };
      return { kind: 'httpHeaders', headers };
    }
    const files: Record<string, Uint8Array> = {};
    if (mode === 'native' && expiry && Number(expiry) <= Date.now()) throw new PluginError({ code: 'plugin_connected_account_credentials_unavailable', message: 'The Muse account token has expired; reconnect the account.' });
    if (request.fileIds.includes(MUSE_NATIVE_AUTH_FILE_ID)) {
      const meta = mode === 'native' ? await readNativeMeta(context.credentials, options) : {
        access_token: key, api_key: key, api_base_url: `${META_API_ORIGIN}/v1`,
        mechanism: 'api_key', obtained_via: 'api_key',
      };
      if (!meta.access_token) throw new PluginError({ code: 'plugin_connected_account_credentials_unavailable', message: 'The Muse account token is unavailable; reconnect the account.' });
      if (!key) {
        const { api_key: _custodianInferenceKey, ...accessOnlyMeta } = meta;
        files[MUSE_NATIVE_AUTH_FILE_ID] = MUSE_ACCOUNT_UTF8_ENCODER.encode(JSON.stringify({ schema_version: 1, providers: { meta: accessOnlyMeta } }));
      } else {
        files[MUSE_NATIVE_AUTH_FILE_ID] = MUSE_ACCOUNT_UTF8_ENCODER.encode(JSON.stringify(buildMuseNativeAuth(meta)));
      }
    }
    return { kind: 'files', files };
  },
};

export const museAccountRuntimeDefinition = museConnectedAccountRuntime;
