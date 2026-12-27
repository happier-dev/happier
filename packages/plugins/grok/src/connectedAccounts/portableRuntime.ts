import {
  parseConnectedAccountTokenEndpointFailure,
  requestDeviceGrantStep,
  type ConnectedAccountAuthenticationContext,
  type ConnectedAccountAuthCompletionResult,
  type ConnectedAccountRuntime,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { readXaiCredential, type XaiCredential } from './credential.js';
import { fetchXaiQuota, requestXaiBilling, CREDITS_URL } from './quota.js';
import { readXaiPolicyReason, xaiDiagnostic as diagnostic } from './failures.js';
import { serializeGrokSelectedAuth } from './nativeAuth.js';
import { GROK_XAI_CLIENT_ID, GROK_XAI_ISSUER, GROK_AUTH_PROVIDER_COMMAND_ENV, GROK_AUTH_PROVIDER_FILE, GROK_CONNECTED_ACCOUNT_MODE_ENV, XAI_SELECTED_API_KEY_ENV } from './service.js';

export const XAI_CREDENTIAL_KEY = 'xaiCredential';
const DEVICE_KEY = 'xaiDevice';
export const XAI_DEVICE_SCOPES = ['openid', 'profile', 'email', 'offline_access', 'grok-cli:access', 'api:access'] as const;
const SCOPE = XAI_DEVICE_SCOPES.join(' ');
const BASES = { 'api-key': 'https://api.x.ai/v1', subscription: 'https://cli-chat-proxy.grok.com/v1' } as const;
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid xAI response');
  return value as Record<string, unknown>;
}
function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Missing xAI response field');
  return value;
}
function endpoint(value: unknown): string {
  const url = new URL(text(value));
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid xAI endpoint');
  return url.href;
}
function parseToken(body: unknown, nowMs: number, previous?: XaiCredential): XaiCredential {
  const row = object(body);
  const expiresIn = row.expires_in;
  if (expiresIn !== undefined && (typeof expiresIn !== 'number' || !Number.isFinite(expiresIn) || expiresIn <= 0)) throw new Error('Invalid xAI token expiry');
  return {
    ...previous, mode: 'subscription', accessToken: text(row.access_token),
    ...(typeof row.refresh_token === 'string' ? { refreshToken: text(row.refresh_token) } : {}),
    ...(typeof expiresIn === 'number' ? { expiresAtMs: nowMs + expiresIn * 1000 } : { expiresAtMs: undefined }),
    ...(typeof row.token_type === 'string' ? { tokenType: row.token_type } : {}),
    ...(typeof row.scope === 'string' ? { scope: row.scope } : {}),
  };
}
type DeviceState = Readonly<{ deviceCode: string; tokenEndpoint: string; pollIntervalMs: number }>;
function parseDeviceState(value: string | null): DeviceState {
  const row = object(JSON.parse(value ?? 'null'));
  if (typeof row.pollIntervalMs !== 'number' || row.pollIntervalMs <= 0) throw new Error('Invalid xAI device interval');
  return { deviceCode: text(row.deviceCode), tokenEndpoint: endpoint(row.tokenEndpoint), pollIntervalMs: row.pollIntervalMs };
}
type XaiCredentialStore = ConnectedAccountAuthenticationContext['attemptCredentials'];
/**
 * The sealed xAI credential, plus its secrets under the canonical credential keys: the host's
 * transcript collector registers those, and cannot see a token inside the JSON value.
 */
async function writeXaiCredential(store: XaiCredentialStore, credential: XaiCredential, options?: Readonly<{ signal?: AbortSignal }>) {
  // A subscription also keeps a flat, refresh-free projection: what its access-only export lends.
  const flat: Readonly<Record<string, string | undefined>> = credential.mode === 'api-key' ? { apiKey: credential.accessToken } : {
    accessToken: credential.accessToken, refreshToken: credential.refreshToken,
    expiresAtMs: credential.expiresAtMs === undefined ? undefined : String(credential.expiresAtMs),
    issuer: credential.issuer, clientId: credential.clientId,
  };
  await Promise.all([
    store.set(XAI_CREDENTIAL_KEY, JSON.stringify(credential), options),
    ...XAI_FLAT_CREDENTIAL_KEYS.map((key) => {
      const value = flat[key];
      return value ? store.set(key, value, options) : store.delete(key, options);
    }),
  ]);
}
const XAI_FLAT_CREDENTIAL_KEYS = ['apiKey', 'accessToken', 'refreshToken', 'expiresAtMs', 'issuer', 'clientId'] as const;
/**
 * The stored credential. A Machine lent a subscription holds only the flat access projection
 * (no sealed JSON, no refresh token), which reads back as a subscription that cannot refresh.
 */
async function readStoredXaiCredentialText(store: Pick<XaiCredentialStore, 'get'>, options?: Readonly<{ signal?: AbortSignal }>): Promise<string> {
  const sealed = await store.get(XAI_CREDENTIAL_KEY, options);
  if (sealed !== null) return sealed;
  const [accessToken, expiresAtMs, issuer, clientId] = await Promise.all(
    (['accessToken', 'expiresAtMs', 'issuer', 'clientId'] as const).map(key => store.get(key, options)));
  const expiry = Number(expiresAtMs);
  return JSON.stringify({ mode: 'subscription', accessToken,
    ...(expiresAtMs !== null && Number.isFinite(expiry) ? { expiresAtMs: expiry } : {}),
    ...(issuer ? { issuer } : {}), ...(clientId ? { clientId } : {}) });
}
const readStoredXaiCredential = async (...stored: Parameters<typeof readStoredXaiCredentialText>): Promise<XaiCredential> =>
  readXaiCredential(await readStoredXaiCredentialText(...stored));
export async function saveCredential(credential: XaiCredential, context: ConnectedAccountAuthenticationContext): Promise<ConnectedAccountAuthCompletionResult> {
  await writeXaiCredential(context.attemptCredentials, credential);
  return { status: 'connected', credentialKind: credential.mode === 'api-key' ? 'token' : 'oauth',
    ...(credential.subject ? { providerIdentity: { accountId: credential.subject, ...(credential.email ? { email: credential.email } : {}) } } : {}),
    displayName: credential.email ?? (credential.mode === 'api-key' ? 'xAI paid API key' : 'xAI subscription'),
    scopes: credential.scope?.split(/\s+/).filter(Boolean) ?? [],
  };
}

export function createXaiPortableConnectedAccountRuntime(options: Readonly<{
  /** Prints GROK_AUTH_PROVIDER_FILE; only a Machine that starts Grok has one. */
  authProviderCommand?: string;
}> = {}): ConnectedAccountRuntime {
  const { authProviderCommand } = options;
  return {
    async testConnection(context, options) {
      const signal = options?.signal ?? context.signal;
      signal.throwIfAborted();
      // A store that can't be read is its own failure, not a sign-in to repeat.
      const stored = await readStoredXaiCredentialText(context.credentials, { signal });
      let credential: XaiCredential;
      try { credential = readXaiCredential(stored); }
      catch {
        return { status: 'needsReauth', code: 'xai_credentials_unavailable', reason: 'Reconnect xAI to test its connection.' };
      }
      let response;
      try {
        response = credential.mode === 'subscription'
          ? await requestXaiBilling({ http: context.services.http, accessToken: credential.accessToken, url: CREDITS_URL, signal })
          : await context.services.http.request({ url: `${BASES['api-key']}/models`, method: 'GET', redirect: 'error',
            headers: { Authorization: `Bearer ${credential.accessToken}`, Accept: 'application/json' } }, { signal });
      } catch {
        signal.throwIfAborted();
        return { status: 'networkUnavailable', code: 'xai_test_transport_unavailable', reason: 'xAI could not be reached.' };
      }
      signal.throwIfAborted();
      if (response.status >= 200 && response.status < 300) return { status: 'ok' };
      const policyReason = response.status === 403 ? readXaiPolicyReason(response.body) : undefined;
      return { status: response.status === 401 ? 'needsReauth' : response.status === 403 ? 'unsupported' : 'networkUnavailable',
        code: policyReason ?? `xai_test_http_${response.status}`,
        reason: policyReason === 'BLOCKED_REASON_NO_LOGS' ? 'xAI policy blocks this account connection check.' : `xAI returned HTTP ${response.status} for the connection check.` };
    },
    authentication: { modes: {
      'api-key': { kind: 'manual', async complete(input, context) {
        const key = input.fields.apiKey?.trim();
        if (!key) return { status: 'rejected', diagnostic: diagnostic('xai_api_key_missing') };
        return saveCredential({ mode: 'api-key', accessToken: key }, context);
      } },
      device: { kind: 'oauthDeviceCode', async begin(context, options) {
        const signal = options?.signal ?? context.signal;
        try {
          const response = await context.services.http.request({ url: `${GROK_XAI_ISSUER}/.well-known/openid-configuration`, method: 'GET', redirect: 'error' }, { signal });
          if (response.status !== 200) return { status: 'unavailable', diagnostic: diagnostic('xai_discovery_unavailable') };
          const discovery = object(JSON.parse(new TextDecoder().decode(response.body)));
          const deviceEndpoint = endpoint(discovery.device_authorization_endpoint);
          const tokenEndpoint = endpoint(discovery.token_endpoint);
          const result = await requestDeviceGrantStep({ http: context.services.http, url: deviceEndpoint,
            fields: { client_id: GROK_XAI_CLIENT_ID, scope: SCOPE }, pollIntervalMs: 5000,
            async parseSuccess(body) {
              const row = object(body);
              if (typeof row.expires_in !== 'number' || !Number.isFinite(row.expires_in) || row.expires_in <= 0) throw new Error('Invalid xAI device expiry');
              const interval = row.interval === undefined ? 5 : row.interval;
              if (typeof interval !== 'number' || !Number.isFinite(interval) || interval <= 0) throw new Error('Invalid xAI device interval');
              const pollIntervalMs = interval * 1000;
              const deviceCode = text(row.device_code);
              const verificationUri = endpoint(row.verification_uri);
              const userCode = text(row.user_code);
              const verificationUriComplete = row.verification_uri_complete === undefined ? undefined : endpoint(row.verification_uri_complete);
              await context.attemptCredentials.set(DEVICE_KEY, JSON.stringify({ deviceCode, tokenEndpoint, pollIntervalMs }), { signal });
              return { status: 'awaitingDeviceAuthorization' as const, verificationUri, userCode,
                ...(verificationUriComplete ? { verificationUriComplete } : {}),
                expiresAtMs: context.invokedAtMs + row.expires_in * 1000, pollIntervalMs };
            },
          }, { signal });
          return result.status === 'pending' ? { status: 'unavailable', diagnostic: diagnostic('xai_device_begin_invalid') } : result;
        } catch (error) {
          if (signal.aborted) throw error;
          return { status: 'unavailable', diagnostic: diagnostic('xai_discovery_invalid') };
        }
      }, async poll(context, options) {
        const signal = options?.signal ?? context.signal;
        const device = parseDeviceState(await context.attemptCredentials.get(DEVICE_KEY, { signal }));
        const result = await requestDeviceGrantStep({ http: context.services.http, url: device.tokenEndpoint,
          fields: { client_id: GROK_XAI_CLIENT_ID, device_code: device.deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' },
          pollIntervalMs: device.pollIntervalMs,
          async parseSuccess(body) {
            const credential: XaiCredential = { ...parseToken(body, context.invokedAtMs), issuer: GROK_XAI_ISSUER, tokenEndpoint: device.tokenEndpoint, clientId: GROK_XAI_CLIENT_ID };
            let identified = credential;
            try {
              const identity = await context.services.http.request({ url: `${GROK_XAI_ISSUER}/oauth2/userinfo`, method: 'GET', redirect: 'error', headers: { Authorization: `Bearer ${credential.accessToken}` } }, { signal });
              if (identity.status === 200) {
                const row = object(JSON.parse(new TextDecoder().decode(identity.body)));
                if (typeof row.sub === 'string' && row.sub) {
                  identified = { ...credential, subject: row.sub, ...(typeof row.email === 'string' ? { email: row.email } : {}) };
                }
              }
            } catch (error) {
              if (signal.aborted) throw error;
            }
            return saveCredential(identified, context);
          },
        }, { signal });
        if (result.status === 'pending' && result.retryAfterMs !== device.pollIntervalMs) {
          await context.attemptCredentials.set(DEVICE_KEY, JSON.stringify({ ...device, pollIntervalMs: result.retryAfterMs }), { signal });
        }
        return result;
      }, async cancel(context) { await context.attemptCredentials.delete(DEVICE_KEY); } },
    } },
    async status(context, options) {
      const credential = await readStoredXaiCredential(context.credentials, options);
      return { status: credential.expiresAtMs !== undefined && credential.expiresAtMs <= context.invokedAtMs ? 'expired' : 'connected',
        credentialKind: credential.mode === 'api-key' ? 'token' : 'oauth', ...(credential.expiresAtMs ? { expiresAt: credential.expiresAtMs } : {}) };
    },
    async refresh(context, options) {
      const signal = options?.signal ?? context.signal;
      const credential = await readStoredXaiCredential(context.credentials, { signal });
      if (credential.mode === 'api-key') return { status: 'connected', credentialKind: 'token' };
      if (!credential.refreshToken || !credential.clientId) return { status: 'unavailable', diagnostic: diagnostic('xai_refresh_unavailable') };
      try {
        let tokenEndpoint = credential.tokenEndpoint;
        if (!tokenEndpoint) {
          const discovery = await context.services.http.request({ url: `${credential.issuer ?? GROK_XAI_ISSUER}/.well-known/openid-configuration`, method: 'GET', redirect: 'error' }, { signal });
          if (discovery.status !== 200) return { status: 'unavailable', diagnostic: diagnostic('xai_refresh_discovery_unavailable') };
          tokenEndpoint = endpoint(object(JSON.parse(new TextDecoder().decode(discovery.body))).token_endpoint);
        }
        const response = await context.services.http.request({ url: tokenEndpoint, method: 'POST', redirect: 'error',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new TextEncoder().encode(new URLSearchParams({ grant_type: 'refresh_token', refresh_token: credential.refreshToken, client_id: credential.clientId }).toString()) }, { signal });
        if (response.status < 200 || response.status >= 300) {
          const failure = parseConnectedAccountTokenEndpointFailure(response);
          const policyReason = response.status === 403 ? readXaiPolicyReason(response.body) : undefined;
          return { status: failure.kind === 'invalid_grant' || failure.kind === 'invalid_client' ? 'reconnectRequired' : 'unavailable',
            diagnostic: { ...diagnostic(`xai_refresh_${policyReason ?? failure.providerErrorCode ?? response.status}`),
              details: { providerHttpStatus: response.status, credentialRefreshFailureKind: failure.kind } } };
        }
        const refreshed = parseToken(JSON.parse(new TextDecoder().decode(response.body)), context.invokedAtMs, { ...credential, tokenEndpoint });
        await writeXaiCredential(context.stagedCredentials, refreshed, { signal });
        return { status: 'connected', credentialKind: 'oauth', ...(refreshed.expiresAtMs ? { expiresAt: refreshed.expiresAtMs } : {}) };
      } catch (error) {
        if (signal.aborted) throw error;
        return { status: 'unavailable', diagnostic: diagnostic('xai_refresh_invalid') };
      }
    },
    async revoke() { return { status: 'remoteUnsupported' }; },
    async quota(context, options) {
      const credential = await readStoredXaiCredential(context.credentials, options);
      return fetchXaiQuota({ http: context.services.http, credential, signal: options?.signal ?? context.signal, nowMs: context.invokedAtMs });
    },
    async materialize(request, context, options) {
      const credential = await readStoredXaiCredential(context.credentials, options);
      // The tokens inside the stored JSON value, for records saved before the canonical keys existed.
      const secretValues = [credential.accessToken, ...(credential.refreshToken ? [credential.refreshToken] : [])];
      if (request.kind === 'environment') {
        const available: Readonly<Record<string, string>> = {
          [GROK_CONNECTED_ACCOUNT_MODE_ENV]: credential.mode,
          ...(credential.mode === 'api-key' ? { XAI_API_KEY: credential.accessToken, [XAI_SELECTED_API_KEY_ENV]: credential.accessToken } : {
            XAI_OAUTH_TOKEN: credential.accessToken,
            GROK_OAUTH2_ISSUER: credential.issuer ?? GROK_XAI_ISSUER,
            GROK_OAUTH2_CLIENT_ID: credential.clientId ?? GROK_XAI_CLIENT_ID,
            ...(authProviderCommand ? { [GROK_AUTH_PROVIDER_COMMAND_ENV]: authProviderCommand } : {}),
          }),
        };
        return { kind: 'environment', env: Object.fromEntries(request.keys.filter(key => key in available).map(key => [key, available[key]])), secretValues };
      }
      if (request.kind === 'files') {
        // Grok 1.x signs in from auth.json, 2.x through its sign-in command.
        const available: Readonly<Record<string, string>> = {
          'auth.json': serializeGrokSelectedAuth(credential, { nowMs: context.invokedAtMs }),
          // Empty for an API key, so a former subscription of this home leaves nothing behind.
          [GROK_AUTH_PROVIDER_FILE]: credential.mode === 'subscription'
            ? JSON.stringify({ access_token: credential.accessToken, issuer: credential.issuer ?? GROK_XAI_ISSUER }) : '',
        };
        return { kind: 'files', files: Object.fromEntries(request.fileIds.filter(id => id in available)
          .map(id => [id, new TextEncoder().encode(available[id])])), secretValues };
      }
      if (request.kind !== 'httpHeaders') throw new Error('Unsupported xAI materialization');
      const base = BASES[credential.mode];
      if (!Object.values(BASES).some(value => request.origin === new URL(value).origin)) throw new Error('xAI mode does not permit this origin');
      const available: Readonly<Record<string, string>> = { Authorization: `Bearer ${credential.accessToken}`,
        ...(credential.mode === 'subscription' ? { 'X-XAI-Token-Auth': 'xai-grok-cli' } : {}) };
      const wanted = new Set(request.headerNames.map(name => name.toLowerCase()));
      return { kind: 'httpHeaders', headers: Object.fromEntries(Object.entries(available).filter(([name]) => wanted.has(name.toLowerCase()))),
        ...(credential.expiresAtMs !== undefined ? { expiresAt: credential.expiresAtMs } : {}),
        facts: { mode: credential.mode, usingApi: credential.mode === 'api-key', base } };
    },
  };
}
export const xaiPortableConnectedAccountRuntime = createXaiPortableConnectedAccountRuntime();
