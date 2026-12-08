import { QuotaFetchError, parseRetryAfterHeader } from '@happier-dev/plugin-sdk/connected-accounts';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import { ANTIGRAVITY_CONTROL_PLANE_USER_AGENT } from './client.js';

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function text(value: unknown): string { return typeof value === 'string' ? value.trim() : ''; }

/** The Google HTTP service and cancellation the entitlement read needs. */
type EntitlementContext = Readonly<{ services: Readonly<{ http: Pick<PluginServices['http'], 'request'> }>; signal: AbortSignal }>;

/**
 * The account's Code Assist entitlement (`loadCodeAssist`), read only for the verification link
 * of an account whose status the person consented to read. Failures throw `QuotaFetchError` codes.
 */
export async function loadAntigravityEntitlement(context: EntitlementContext, accessToken: string): Promise<Record<string, unknown> | null> {
  let response: Awaited<ReturnType<EntitlementContext['services']['http']['request']>>;
  try {
    response = await context.services.http.request({ url: 'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist', method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', 'User-Agent': ANTIGRAVITY_CONTROL_PLANE_USER_AGENT },
      body: new TextEncoder().encode(JSON.stringify({ metadata: { ideType: 'ANTIGRAVITY' } })), redirect: 'error' }, { signal: context.signal });
  } catch (error) {
    if (context.signal.aborted) throw error;
    throw new QuotaFetchError('antigravity_entitlement_network_failed', { quotaFetchErrorCode: 'network' });
  }
  if (response.status < 200 || response.status >= 300) {
    throw new QuotaFetchError('antigravity_entitlement_failed', { status: response.status,
      quotaFetchErrorCode: response.status === 401 ? 'auth_failure' : 'provider_backoff',
      ...parseRetryAfterHeader(response.headers['retry-after'], { nowMs: Date.now() }) });
  }
  try { return record(JSON.parse(new TextDecoder().decode(response.body))); }
  catch { throw new QuotaFetchError('antigravity_entitlement_malformed:response_not_json', { quotaFetchErrorCode: 'malformed' }); }
}

/** Code Assist reports an account Google must verify first (agy: "Verification required") as this ineligible-tier reason. */
export function awaitsAntigravityValidation(load: Record<string, unknown> | null): boolean {
  return validationTiers(load).length > 0;
}

function validationTiers(load: Record<string, unknown> | null): Record<string, unknown>[] {
  return Array.isArray(load?.ineligibleTiers)
    ? load.ineligibleTiers.map(record).filter((tier): tier is Record<string, unknown> => tier?.reasonCode === 'VALIDATION_REQUIRED')
    : [];
}

/** An https page on google.com or a google.com subdomain, without userinfo or port; anything else is `null`. */
export function readGoogleAccountLink(value: unknown): string | null {
  const raw = text(value);
  if (!URL.canParse(raw)) return null;
  const url = new URL(raw);
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  return host === 'google.com' || host.endsWith('.google.com') ? url.toString() : null;
}

/**
 * Google's verification page for an account awaiting validation (`ineligibleTiers[].validationUrl`,
 * observed as an accounts.google.com sign-in continuation), read through {@link readGoogleAccountLink}.
 */
export function readAntigravityValidationUrl(load: Record<string, unknown> | null): string | null {
  for (const tier of validationTiers(load)) {
    const url = readGoogleAccountLink(tier.validationUrl);
    if (url) return url;
  }
  return null;
}
