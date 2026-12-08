import { cloudflareFeatureReadPaths, cloudflareFeatureNames } from './permissions.js';
import { isPluginError, projectActionFailureCauseV1, withActionFailureDiagnostic } from '@happier-dev/plugin-sdk/errors';
import type { ConnectedAccountAuthCompletionResult, ConnectedAccountAuthenticationContext, ConnectedAccountReadContext } from '@happier-dev/plugin-sdk/connected-accounts';

export const CLOUDFLARE_API_ORIGIN = 'https://api.cloudflare.com';
type Context = ConnectedAccountAuthenticationContext | ConnectedAccountReadContext;
type Failure = Extract<ConnectedAccountAuthCompletionResult, { status: 'rejected' | 'unavailable' }>;
type Connected = Extract<ConnectedAccountAuthCompletionResult, { status: 'connected' }>;
export type VerifiedCloudflareToken = Readonly<{ status: 'verified'; identity: Connected; accountId: string; expiresAtMs?: number }>;

export function diagnostic(code: string, message: string) {
  return { code, severity: 'error' as const, message };
}


export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isCloudflareId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{32}$/iu.test(value);
}

/** Exact zone identity shared by Connect verification and admitted zone reads. */
export function cloudflareZoneIdentity(value: unknown, accountId: string, zoneId: string): Readonly<{ accountId: string; zoneId: string; name: string }> | null {
  return isObject(value) && value.id === zoneId && typeof value.name === 'string' && value.name.trim()
    && isObject(value.account) && value.account.id === accountId
    ? { accountId, zoneId, name: value.name } : null;
}

export function validToken(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !/\s/u.test(value);
}

function missingPermissions(message = 'Cloudflare refused access to the selected resource. Check the token access for this account or zone.'): Failure {
  return { status: 'rejected', diagnostic: diagnostic('cloudflare_missing_permissions', message) };
}

/** Cloudflare v4 error envelope entries; an unparseable body has none. */
function cloudflareErrors(body: Uint8Array): Record<string, unknown>[] {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(body));
    return isObject(value) && Array.isArray(value.errors) ? value.errors.filter(isObject) : [];
  } catch { return []; }
}

/** A Cloudflare v4 403 is a token refusal only with code 10000; any other 403 is unclassified. */
export function isCloudflareTokenRefusal(status: unknown, code: unknown): boolean {
  return status === 403 && (code === 10000 || code === '10000');
}

export function cloudflareRefused(response: Readonly<{ status: number; body: Uint8Array }>): boolean {
  return response.status === 403 && cloudflareErrors(response.body).some(error => isCloudflareTokenRefusal(response.status, error.code));
}

class ProbeFailure extends Error {
  constructor(readonly result: Failure) { super(result.diagnostic.code); }
}

function invalidResponse(): ProbeFailure {
  return new ProbeFailure({ status: 'unavailable',
    diagnostic: diagnostic('cloudflare_invalid_response', 'Cloudflare returned an invalid verification response. Try again.') });
}

async function read(context: Context, token: string, path: string, signal: AbortSignal, purpose: 'resource' | 'verification' = 'resource'): Promise<unknown> {
  signal.throwIfAborted();
  const url = `${CLOUDFLARE_API_ORIGIN}/client/v4${path}`;
  const response = await context.services.http.request({ url, method: 'GET', headers: { authorization: `Bearer ${token}` }, redirect: 'error' }, { signal });
  signal.throwIfAborted();
  if (response.status >= 300 && response.status < 400) throw new ProbeFailure({ status: 'unavailable', diagnostic: {
    ...diagnostic('cloudflare_http_redirect', 'Cloudflare refused the verification request with a redirect.'),
    details: { failureCause: projectActionFailureCauseV1({ response: { status: response.status } }, 'cloudflare.verification') },
  } });
  // Cloudflare reports a malformed Bearer token as 400 / 6003 → 6111, and a token
  // authentication or scope refusal as 403 / 10000. Any other 403 is unclassified.
  const errors = purpose === 'verification' && response.status === 400 ? cloudflareErrors(response.body) : [];
  const invalidAuthorization = errors.some(error => error.code === 6003
    && Array.isArray(error.error_chain) && error.error_chain.some(cause => isObject(cause) && cause.code === 6111));
  const refused = cloudflareRefused(response);
  if (response.status === 401 || invalidAuthorization || (purpose === 'verification' && refused)) {
    throw new ProbeFailure({ status: 'rejected', diagnostic: diagnostic('cloudflare_token_rejected', 'The Cloudflare token is invalid, expired or revoked.') });
  }
  if (refused || response.status === 404) throw new ProbeFailure(missingPermissions());
  if (response.status !== 200) throw new ProbeFailure({ status: 'unavailable', diagnostic: {
    ...diagnostic('cloudflare_http_error', 'Cloudflare refused verification. Check the provider status and this device’s network access, then retry.'),
    details: { failureCause: projectActionFailureCauseV1({ response: { status: response.status } }, 'cloudflare.verification') },
  } });
  let body: unknown;
  try { body = JSON.parse(new TextDecoder().decode(response.body)); }
  catch { throw invalidResponse(); }
  if (!isObject(body) || body.success !== true || !('result' in body)) throw invalidResponse();
  return body.result;
}

export async function verifyCloudflareToken(token: string, context: Context, signal: AbortSignal): Promise<VerifiedCloudflareToken | Failure> {
  signal.throwIfAborted();
  const accountId = context.configuration.values.accountId;
  if (!isCloudflareId(accountId)) return { status: 'rejected', diagnostic: diagnostic('cloudflare_invalid_configuration', 'Enter the Cloudflare account ID shown in the account dashboard.') };
  const zoneId = context.configuration.values.zoneId;
  if (zoneId !== undefined && !isCloudflareId(zoneId)) return { status: 'rejected', diagnostic: diagnostic('cloudflare_invalid_configuration', 'Enter the exact DNS zone ID, or leave it empty when DNS is not needed.') };
  const tokenOwner = context.configuration.values.tokenOwner ?? 'user';
  if (tokenOwner !== 'user' && tokenOwner !== 'account') return { status: 'rejected', diagnostic: diagnostic('cloudflare_invalid_configuration', 'Choose whether the API token belongs to a user or account.') };
  const selected = context.configuration.values.features ?? (zoneId === undefined ? [] : ['DNS']);
  if (!Array.isArray(selected) || selected.some(feature => typeof feature !== 'string' || !cloudflareFeatureNames.includes(feature))) {
    return { status: 'rejected', diagnostic: diagnostic('cloudflare_invalid_configuration', 'Choose the Cloudflare features to check.') };
  }
  const features = cloudflareFeatureNames.filter(feature => selected.includes(feature));
  if (features.includes('DNS') && !isCloudflareId(zoneId)) return { status: 'rejected', diagnostic: diagnostic('cloudflare_invalid_configuration', 'Enter the selected DNS zone ID.') };
  if (tokenOwner === 'account' && features.includes('Workers')) return { status: 'rejected', diagnostic: diagnostic('cloudflare_builds_user_token_required', 'Workers Builds requires a user-owned token.') };
  try {
    const base = `/accounts/${accountId}`;
    // The Builds API explicitly rejects account-owned API tokens. Workers uses
    // a user token; token ownership selects its documented verification endpoint.
    // https://developers.cloudflare.com/workers/ci-cd/builds/api-reference/
    const tokens = tokenOwner === 'account' ? `${base}/tokens` : '/user/tokens';
    const verified = await read(context, token, `${tokens}/verify`, signal, 'verification');
    if (!isObject(verified) || !isCloudflareId(verified.id)) throw invalidResponse();
    if (verified.status !== 'active') return { status: 'rejected', diagnostic: diagnostic('cloudflare_token_rejected', 'The Cloudflare token is not active. Create a new scoped token.') };
    let expiresAtMs: number | undefined;
    if (verified.expires_on !== undefined) {
      if (typeof verified.expires_on !== 'string' || !Number.isFinite(Date.parse(verified.expires_on))) throw invalidResponse();
      expiresAtMs = Date.parse(verified.expires_on);
      if (expiresAtMs <= Date.now()) return { status: 'rejected', diagnostic: diagnostic('cloudflare_token_rejected', 'The Cloudflare token has expired.') };
    }
    if (verified.not_before !== undefined && (typeof verified.not_before !== 'string' || !Number.isFinite(Date.parse(verified.not_before)) || Date.parse(verified.not_before) > Date.now())) {
      return { status: 'rejected', diagnostic: diagnostic('cloudflare_token_rejected', 'The Cloudflare token is not active yet.') };
    }
    // Account Details needs unrelated permissions for Pages, Tunnel and DNS tokens.
    // The configured account ID names the identity; selected reads establish access.
    // https://developers.cloudflare.com/api/resources/accounts/methods/get/
    // These finite reads establish only selected-resource readability. Cloudflare
    // remains the authority for deployment and other writes at their operation.
    // Cloudflare v4 scripts/projects/cloudflared list contracts checked 2026-11-04.
    const featurePaths = Object.entries(cloudflareFeatureReadPaths)
      .filter((entry): entry is [string, string] => entry[1] !== null && features.includes(entry[0]))
      .map(([, path]) => `${base}${path}`);
    const checkZone = features.includes('DNS') && isCloudflareId(zoneId);
    // The account's own name names the connection where this token may read Account Details; any refusal there keeps
    // the account ID, which the presenter masks (R3 D11). It runs beside the selected reads and never decides access.
    const accountName = read(context, token, base, signal).then(
      account => isObject(account) && typeof account.name === 'string' && account.name.trim() ? account.name.trim() : null,
      () => null);
    const probeResults = await Promise.allSettled([
      ...featurePaths.map(path => read(context, token, path, signal)),
      ...(checkZone ? [read(context, token, `/zones/${zoneId}`, signal)] : []),
    ]);
    signal.throwIfAborted();
    for (let i = 0; i < featurePaths.length; i++) {
      const settled = probeResults[i]!;
      if (settled.status === 'rejected') throw settled.reason;
    }
    if (checkZone) {
      const zoneSettled = probeResults[featurePaths.length]!;
      if (zoneSettled.status === 'rejected') throw zoneSettled.reason;
      if (!cloudflareZoneIdentity(zoneSettled.value, accountId, zoneId)) return missingPermissions();
    }
    return { status: 'verified', accountId, ...(expiresAtMs === undefined ? {} : { expiresAtMs }),
      identity: { status: 'connected', displayName: await accountName ?? accountId, providerIdentity: { accountId, email: null, organizationId: null }, scopes: features } };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ProbeFailure) return error.result;
    const failureCause = projectActionFailureCauseV1(error, 'cloudflare.verification', { allowUnknownErrorCode: isPluginError(error) });
    return withActionFailureDiagnostic({ status: 'unavailable', diagnostic: {
      ...diagnostic(failureCause.errorCode ?? 'action_failed',
        'Cloudflare verification failed on this device. Check its network access or connect from a Machine using the CLI.'),
      details: { failureCause },
    } }, { phase: 'cloudflare.verification', causeKind: 'native_failure', error: new Error(failureCause.errorClass) });
  }
}
