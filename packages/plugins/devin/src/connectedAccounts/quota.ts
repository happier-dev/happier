import { parseRetryAfterHeader, QuotaFetchError, type ConnectedAccountPortableRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { DEVIN_DEFAULT_API_SERVER, devinApiBase } from './nativeCredentials.js';

const USER_STATUS_PATH = '/exa.seat_management_pb.SeatManagementService/GetUserStatus';
// GetUserStatus answers 400 without numeric ideVersion and extensionVersion values.
const DEVIN_CLIENT_VERSION = '3000.17.16';
const DAY_MS = 24 * 60 * 60 * 1000;

function object(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function readText(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

function readLimit(id: 'daily' | 'weekly', percent: unknown, reset: unknown) {
  const resetSeconds = typeof reset === 'number' || typeof reset === 'string' ? Number(reset) : NaN;
  const resetsAtMs = Math.round(resetSeconds * 1000);
  // Devin omits zero-valued fields, so a quota that has a reset time but no percent is used up.
  const remainingPct = percent === undefined && resetsAtMs > 0 ? 0 : percent;
  if (typeof remainingPct !== 'number' || !Number.isFinite(remainingPct) || remainingPct < 0 || remainingPct > 100) return [];
  return [{
    id,
    label: id === 'daily' ? 'Daily' : 'Weekly',
    providerLimitId: `devin_${id}_quota`,
    remainingPct,
    utilizationPct: 100 - remainingPct,
    ...(Number.isSafeInteger(resetsAtMs) && resetsAtMs > 0 ? { resetsAtMs } : {}),
    windowDurationMs: (id === 'daily' ? 1 : 7) * DAY_MS,
  }];
}

function decodeUserStatus(body: Uint8Array) {
  try {
    const raw: unknown = JSON.parse(new TextDecoder().decode(body));
    const root = object(raw);
    const user = object(root?.userStatus) ?? root;
    const plan = object(user?.planStatus) ?? object(root?.planStatus);
    if (!plan || !readText(user?.userId)) return null;
    const planInfo = object(plan.planInfo);
    const hideDailyQuota = planInfo?.hideDailyQuota === true;
    const daily = hideDailyQuota ? [] : readLimit('daily', plan.dailyQuotaRemainingPercent, plan.dailyQuotaResetAtUnix);
    // Devin Max can report its one visible quota in the daily field.
    const weekly = hideDailyQuota && plan.weeklyQuotaRemainingPercent === undefined && plan.dailyQuotaRemainingPercent !== undefined
      ? readLimit('weekly', plan.dailyQuotaRemainingPercent, plan.weeklyQuotaResetAtUnix ?? plan.dailyQuotaResetAtUnix)
      : readLimit('weekly', plan.weeklyQuotaRemainingPercent, plan.weeklyQuotaResetAtUnix);
    return {
      planLabel: readText(planInfo?.planName),
      providerOrganizationId: readText(user?.teamId),
      limits: [...daily, ...weekly],
    };
  } catch {
    return null;
  }
}

export const readDevinAccountQuota: NonNullable<ConnectedAccountPortableRuntime['quota']> = async (context, options) => {
  const signal = options?.signal ?? context.signal;
  signal.throwIfAborted();
  const mode = await context.credentials.get('credentialMode', { signal });
  const tokenKey = mode === 'session' ? 'sessionToken'
    : mode === 'enterprise' ? 'seatToken'
      : mode === 'personal-access-token' ? 'personalAccessToken' : null;
  if (!tokenKey) {
    throw new QuotaFetchError('Devin usage requires a Devin account credential.', { quotaFetchErrorCode: 'missing_auth' });
  }
  const [token, configuredServer] = await Promise.all([
    context.credentials.get(tokenKey, { signal }),
    context.credentials.get('apiServerUrl', { signal }),
  ]);
  if (!token) {
    throw new QuotaFetchError('The selected Devin credential is unavailable.', { quotaFetchErrorCode: 'missing_auth' });
  }
  const server = devinApiBase(configuredServer ?? (mode === 'enterprise' ? null : DEVIN_DEFAULT_API_SERVER));
  if (!server) {
    throw new QuotaFetchError('Devin requires a valid HTTPS API endpoint.', { quotaFetchErrorCode: 'malformed' });
  }
  let response;
  try {
    response = await context.services.http.request({
      url: new URL(USER_STATUS_PATH, server).href,
      method: 'POST',
      redirect: 'error',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1' },
      body: new TextEncoder().encode(JSON.stringify({
        metadata: {
          apiKey: token,
          ideName: 'devin-cli',
          ideType: 'chisel',
          ideVersion: DEVIN_CLIENT_VERSION,
          extensionName: 'chisel',
          extensionVersion: DEVIN_CLIENT_VERSION,
          locale: 'en-US',
        },
      })),
    }, { signal });
  } catch {
    signal.throwIfAborted();
    throw new QuotaFetchError('Devin user status request could not be completed.', { quotaFetchErrorCode: 'network' });
  }
  if (response.status < 200 || response.status >= 300) {
    throw new QuotaFetchError(`Devin user status failed (${response.status}).`, {
      status: response.status,
      retryAfterMs: parseRetryAfterHeader(response.headers['retry-after'], { nowMs: context.invokedAtMs }).retryAfterMs,
      quotaFetchErrorCode: response.status === 401 || response.status === 403 ? 'auth_failure' : 'provider_backoff',
    });
  }
  const facts = decodeUserStatus(response.body);
  if (!facts) throw new QuotaFetchError('Devin user status response is malformed.', { quotaFetchErrorCode: 'malformed' });
  return { ...facts, observedAtMs: context.invokedAtMs };
};
