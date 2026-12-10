import type {
  ConnectedAccountAuthenticationContext,
  ConnectedAccountMaterialization,
  ConnectedAccountPortableReadContext,
  ConnectedAccountRuntime,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { DEVIN_DEFAULT_API_SERVER, DEVIN_NATIVE_FILE, DEVIN_NATIVE_GENERATION, DEVIN_SESSION_METADATA, DEVIN_SESSION_PREFIX, devinApiBase as apiBase, parseDevinNativeCredentials, serializeDevinSelectedCredentials } from './nativeCredentials.js';

type ReadContext = Parameters<ConnectedAccountRuntime['status']>[0];
const sessionPrefix = DEVIN_SESSION_PREFIX;
export const DEVIN_PERSONAL_ACCESS_TOKEN_MODE = 'personal-access-token';
export const DEVIN_PERSONAL_ACCESS_TOKEN_KEY = 'personalAccessToken';
const credentialKeys: Readonly<Record<string, string>> = Object.freeze({
  session: 'sessionToken',
  enterprise: 'seatToken',
  [DEVIN_PERSONAL_ACCESS_TOKEN_MODE]: DEVIN_PERSONAL_ACCESS_TOKEN_KEY,
});

function credentialKey(mode: string | null): string | null {
  return mode && Object.hasOwn(credentialKeys, mode) ? credentialKeys[mode] : null;
}

function diagnostic(code: string, message: string) { return { code, message, severity: 'error' as const }; }
function text(value: unknown): string { return typeof value === 'string' ? value.trim() : ''; }
function object(body: Uint8Array): Record<string, unknown> | null {
  try { const value: unknown = JSON.parse(new TextDecoder().decode(body));
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}
function normalizeSession(value: unknown): string | null {
  const token = text(value);
  if (token.startsWith(sessionPrefix) && token.length > sessionPrefix.length) return token;
  return token.startsWith('eyJ') && token.split('.').length === 3 ? sessionPrefix + token : null;
}
async function save(context: ConnectedAccountAuthenticationContext, values: Readonly<Record<string, string>>, signal: AbortSignal) {
  await Promise.all(Object.entries(values).map(([key, value]) => context.attemptCredentials.set(key, value, { signal })));
}
async function localHealth(context: ReadContext, options?: { signal?: AbortSignal }) {
  const mode = await context.credentials.get('credentialMode', options);
  const key = credentialKey(mode);
  if (!key) return {
    status: 'unavailable' as const, diagnostic: diagnostic('credentials_unavailable', 'The selected Devin credential mode is unsupported.'),
  };
  const token = await context.credentials.get(key, options);
  return token ? { status: 'connected' as const, credentialKind: mode === 'session' ? 'oauth' as const : 'token' as const, scopes: [] } : {
    status: 'unavailable' as const, diagnostic: diagnostic('credentials_unavailable', 'The selected Devin credential is unavailable.'),
  };
}

async function requestProfile(context: Pick<ConnectedAccountPortableReadContext, 'services'>, token: string, signal: AbortSignal) {
  return context.services.http.request({ url: 'https://api.devin.ai/v3/self', method: 'GET', redirect: 'error',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } }, { signal });
}

export async function testDevinConnection(
  context: Pick<ConnectedAccountPortableReadContext, 'credentials' | 'services' | 'signal'>,
  options?: Readonly<{ signal?: AbortSignal }>,
): ReturnType<NonNullable<ConnectedAccountRuntime['testConnection']>> {
  const signal = options?.signal ?? context.signal;
  signal.throwIfAborted();
  const [mode, sessionToken, seatToken, personalAccessToken, rawNativeMetadata] = await Promise.all([
    context.credentials.get('credentialMode', { signal }),
    context.credentials.get('sessionToken', { signal }),
    context.credentials.get('seatToken', { signal }),
    context.credentials.get(DEVIN_PERSONAL_ACCESS_TOKEN_KEY, { signal }),
    context.credentials.get('nativeMetadata', { signal }),
  ]);
  const tokenByKey: Readonly<Record<string, string | null>> = {
    sessionToken, seatToken, [DEVIN_PERSONAL_ACCESS_TOKEN_KEY]: personalAccessToken,
  };
  const key = credentialKey(mode);
  const token = key ? tokenByKey[key] ?? null : null;
  if (!token) return { status: 'needsReauth', code: 'devin_credentials_unavailable', reason: 'Reconnect Devin to test its connection.' };
  if (mode === 'enterprise') return { status: 'unsupported', code: 'devin_seat_test_unsupported', reason: 'A read-only connection check is not available for Devin enterprise seat credentials.' };
  if (mode === 'session') {
    const metadata = object(new TextEncoder().encode(rawNativeMetadata ?? '{}'));
    if (metadata?.devin_api_url !== undefined && metadata.devin_api_url !== 'https://api.devin.ai') return { status: 'unsupported', code: 'devin_test_endpoint_unsupported', reason: 'A connection check is not available for this Devin API server.' };
  }
  let response;
  try { response = await requestProfile(context, token, signal); }
  catch {
    signal.throwIfAborted();
    return { status: 'networkUnavailable', code: 'devin_test_transport_unavailable', reason: 'Devin could not be reached.' };
  }
  signal.throwIfAborted();
  if (response.status < 200 || response.status >= 300) {
    return { status: response.status === 401 ? 'needsReauth' : response.status === 403 ? 'unsupported' : 'networkUnavailable',
      code: `devin_test_http_${response.status}`, reason: `Devin returned HTTP ${response.status} for the connection check.` };
  }
  if (mode === DEVIN_PERSONAL_ACCESS_TOKEN_MODE && object(response.body)?.principal_type !== 'pat_user') {
    return { status: 'needsReauth', code: 'devin_personal_access_token_required', reason: 'Connect a Devin personal access token to use this account.' };
  }
  return { status: 'ok' };
}

/** Devin's exchange adapter; attempts, PKCE/state validation and settlement remain host-owned. */
export function createDevinConnectedAccountRuntime(): ConnectedAccountRuntime {
  return {
    authentication: { modes: {
      'browser-session': {
        kind: 'oauthAuthorizationCode',
        async begin(input) {
          const query = new URLSearchParams({ prompt: 'select_account', code_challenge: input.pkce.challenge, code_challenge_method: input.pkce.method });
          if (input.callbackUrl) query.set('redirect_uri', input.callbackUrl);
          else query.set('cli_pkce_marker', '1');
          if (input.state) query.set('state', input.state);
          return { status: 'awaitingOAuthRedirect', authorizationUrl: `https://app.devin.ai/auth/cli/continue?${query}` };
        },
        async complete(input, context, options) {
          const signal = options?.signal ?? context.signal;
          let response: Awaited<ReturnType<typeof context.services.http.request>>;
          try {
            response = await context.services.http.request({ url: 'https://api.devin.ai/auth/cli/token', method: 'POST', redirect: 'error',
              headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
              body: new TextEncoder().encode(JSON.stringify({ code: input.code, code_verifier: input.pkceVerifier })),
            }, { signal });
          } catch (error) {
            if (signal.aborted) throw error;
            return { status: 'outcomeUnknown', diagnostic: diagnostic('exchange_unavailable', 'Devin token exchange did not return a response.') };
          }
          const body = object(response.body);
          if (response.status < 200 || response.status >= 300) {
            // No documented Devin rejection shape establishes a terminal grant failure.
            return { status: 'outcomeUnknown', diagnostic: diagnostic('exchange_unavailable', `Devin token exchange returned HTTP ${response.status}.`) };
          }
          const token = normalizeSession(body?.token);
          if (!token) return { status: 'outcomeUnknown', diagnostic: diagnostic('unsupported_session', 'Devin returned an unsupported session representation.') };
          let profile: Record<string, unknown> | null = null;
          try {
            const result = await requestProfile(context, token, signal);
            if (result.status >= 200 && result.status < 300) profile = object(result.body);
          } catch (error) { if (signal.aborted) throw error; }
          await save(context, { sessionToken: token, credentialMode: 'session', apiServerUrl: DEVIN_DEFAULT_API_SERVER, nativeGeneration: DEVIN_NATIVE_GENERATION, nativeMetadata: JSON.stringify(DEVIN_SESSION_METADATA) }, signal);
          const accountId = text(profile?.user_id), organizationId = text(profile?.org_id);
          return { status: 'connected', credentialKind: 'oauth', displayName: text(profile?.user_name) || 'Devin', scopes: [],
            ...(accountId ? { providerIdentity: { accountId, ...(organizationId ? { organizationId } : {}) } } : {}),
          };
        },
        async cancel() {},
      },
      'enterprise-seat': {
        kind: 'manual',
        async complete(input, context, options) {
          const token = text(input.fields.seatToken), base = apiBase(input.fields.apiServerUrl);
          if (!token || token.startsWith(sessionPrefix) || !base) return {
            status: 'rejected', diagnostic: diagnostic('invalid_manual_input', 'Provide a native enterprise seat credential and its HTTPS API server URL.'),
          };
          await save(context, { seatToken: token, credentialMode: 'enterprise', apiServerUrl: base, nativeGeneration: DEVIN_NATIVE_GENERATION, nativeMetadata: '{}' }, options?.signal ?? context.signal);
          return { status: 'connected', credentialKind: 'token', displayName: 'Devin enterprise', scopes: [] };
        },
      },
      [DEVIN_PERSONAL_ACCESS_TOKEN_MODE]: {
        kind: 'manual',
        async complete(input, context, options) {
          const signal = options?.signal ?? context.signal;
          signal.throwIfAborted();
          const token = text(input.fields[DEVIN_PERSONAL_ACCESS_TOKEN_KEY]);
          if (!/^cog_\S+$/u.test(token)) return {
            status: 'rejected', diagnostic: diagnostic('invalid_manual_input', 'Provide a Devin personal access token that starts with cog_.'),
          };
          await save(context, { [DEVIN_PERSONAL_ACCESS_TOKEN_KEY]: token, credentialMode: DEVIN_PERSONAL_ACCESS_TOKEN_MODE }, signal);
          return { status: 'connected', credentialKind: 'token', displayName: 'Devin', scopes: [] };
        },
      },
    } },
    testConnection: testDevinConnection,
    async status(context, options) { return localHealth(context, options); },
    async refresh(context, options) {
      return { ...await localHealth(context, options), status: 'unavailable',
        diagnostic: diagnostic('refresh_unsupported', 'Devin has no characterized refresh grant. Reconnect if the credential is rejected.') };
    },
    async revoke() { return { status: 'remoteUnsupported' }; },
    async materialize(request, context, options): Promise<ConnectedAccountMaterialization> {
      if (request.kind === 'files' && request.fileIds.some(id => id !== DEVIN_NATIVE_FILE)) {
        throw new PluginError({ code: 'unsupported', message: 'The requested Devin credential destination is unsupported.' });
      }
      const isFiles = request.kind === 'files';
      const [mode, rawApiServerUrl, sessionToken, seatToken, patToken, nativeGeneration, rawNativeMetadata] = await Promise.all([
        context.credentials.get('credentialMode', options),
        context.credentials.get('apiServerUrl', options),
        context.credentials.get('sessionToken', options),
        context.credentials.get('seatToken', options),
        isFiles ? context.credentials.get(DEVIN_PERSONAL_ACCESS_TOKEN_KEY, options) : Promise.resolve(null),
        isFiles ? context.credentials.get('nativeGeneration', options) : Promise.resolve(null),
        isFiles ? context.credentials.get('nativeMetadata', options) : Promise.resolve(null),
      ]);
      if (mode === DEVIN_PERSONAL_ACCESS_TOKEN_MODE) {
        if (request.kind !== 'files') throw new PluginError({ code: 'unsupported', message: 'A Devin personal access token uses the native Devin launch.' });
        if (!request.fileIds.includes(DEVIN_NATIVE_FILE)) return { kind: 'files', files: {} };
        if (!patToken) throw new PluginError({ code: 'credentials_unavailable', message: 'The selected Devin credential is unavailable.' });
        return { kind: 'files', files: { [DEVIN_NATIVE_FILE]: serializeDevinSelectedCredentials({
          token: patToken, apiServerUrl: DEVIN_DEFAULT_API_SERVER, metadata: DEVIN_SESSION_METADATA,
        }) } };
      }
      const base = apiBase(rawApiServerUrl);
      if ((mode !== 'session' && mode !== 'enterprise') || !base) throw new PluginError({ code: 'unsupported', message: 'The selected Devin credential mode or API server is unsupported.' });
      if (request.kind === 'httpHeaders' && (request.origin !== new URL(base).origin || request.headerNames.some(name => name !== 'authorization'))) {
        throw new PluginError({ code: 'unsupported', message: 'The selected Devin API server does not match this gateway delivery target. Use its native route.' });
      }
      const token = mode === 'session' ? sessionToken : seatToken;
      if (!token) throw new PluginError({ code: 'credentials_unavailable', message: 'The selected Devin credential is unavailable.' });
      if (request.kind === 'environment') {
        // The native environment driver addresses these API servers; custom servers retain native-file delivery.
        if (base !== DEVIN_DEFAULT_API_SERVER && base !== 'https://server.enterprise.windsurf.com') {
          throw new PluginError({ code: 'unsupported', message: 'Use native credential files for the selected Devin API server.' });
        }
        return { kind: 'environment', env: Object.fromEntries(request.keys.filter(key => key === 'DEVIN_API_KEY').map(key => [key, token])) };
      }
      if (request.kind === 'files') {
        if (nativeGeneration !== DEVIN_NATIVE_GENERATION) {
          throw new PluginError({ code: 'unsupported', message: 'The selected Devin native credential generation is unsupported. Reconnect or import it again.' });
        }
        let metadata: unknown;
        try { metadata = JSON.parse(rawNativeMetadata ?? '{}'); } catch {}
        const native = metadata && typeof metadata === 'object' && !Array.isArray(metadata)
          ? parseDevinNativeCredentials({ ...metadata, windsurf_api_key: token, api_server_url: base }) : null;
        if (!native || native.mode !== mode) throw new PluginError({ code: 'unsupported', message: 'The selected Devin native credential mode is unsupported.' });
        return { kind: 'files', files: { [DEVIN_NATIVE_FILE]: serializeDevinSelectedCredentials(native) } };
      }
      // Pinned executor PrepareRequest uses this exact wire form; it is not RFC Basic base64.
      return { kind: 'httpHeaders', headers: { authorization: `Basic ${token}-${token}` },
        facts: { mode, base_url: base, device_seed: context.account.accountId } };
    },
  };
}
export const devinConnectedAccountRuntime = createDevinConnectedAccountRuntime();
