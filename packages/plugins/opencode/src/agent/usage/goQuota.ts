import type { PluginAccountApi } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountPortableRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { QuotaFetchError, readConnectedAccountQuotaHttp, type ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { createMachineProvisionerApiKeyAccount } from '@happier-dev/plugin-sdk/machine-provisioners';

export const OPEN_CODE_GO_ACCOUNT_ID = 'opencode-go';
export const OPEN_CODE_GO_ORIGIN = 'https://opencode.ai';
const usageUrl = `${OPEN_CODE_GO_ORIGIN}/inference/go/v1/usage`;
const subscriptionRequiredCode = 'opencode_go_subscription_required';
const ISO_DATETIME_OFFSET_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEntitlementError(value: unknown): boolean {
  return isPlainRecord(value)
    && value.type === 'error'
    && isPlainRecord(value.error)
    && value.error.type === 'EntitlementError';
}

function parseUsageWindow(value: unknown): Readonly<{ status: 'ok' | 'rate-limited'; percent: number; resetsAtMs: number }> | null {
  if (!isPlainRecord(value)) return null;
  const { status, percent, resetsAt } = value;
  if (status !== 'ok' && status !== 'rate-limited') return null;
  if (typeof percent !== 'number' || !Number.isInteger(percent) || percent < 0 || percent > 100) return null;
  if (typeof resetsAt !== 'string' || !ISO_DATETIME_OFFSET_RE.test(resetsAt)) return null;
  const resetsAtMs = Date.parse(resetsAt);
  if (!Number.isFinite(resetsAtMs)) return null;
  return { status, percent, resetsAtMs };
}

const windows = [
  { id: 'rolling', label: '5-hour allowance', windowDurationMs: 5 * 60 * 60 * 1_000 },
  { id: 'weekly', label: 'Weekly allowance', scope: 'weekly' },
  { id: 'monthly', label: 'Monthly allowance', scope: 'monthly' },
] as const;

function readLimits(payload: unknown) {
  if (!isPlainRecord(payload) || !isPlainRecord(payload.usage)) return [];
  const usage = payload.usage;
  return windows.flatMap(window => {
    const meter = parseUsageWindow(usage[window.id]);
    if (!meter) return [];
    return [{ ...window, unit: 'unknown' as const, utilizationPct: meter.percent, resetsAtMs: meter.resetsAtMs,
      isExhausted: meter.status === 'rate-limited' }];
  });
}

const goAccount = createMachineProvisionerApiKeyAccount({
  name: 'OpenCode Go',
  keyDescription: 'an API key from an OpenCode Go subscription',
  codePrefix: 'opencode_go',
  purpose: 'go-usage',
  methods: ['GET'],
  headers: [{ origin: OPEN_CODE_GO_ORIGIN, headerName: 'Authorization', scheme: 'bearer' }],
  probe: {
    request: { url: usageUrl, method: 'GET' },
    read: payload => readLimits(payload).length
      ? { status: 'connected', credentialKind: 'token', displayName: 'OpenCode Go', scopes: [] }
      : undefined,
    rejection: (status, payload) => status === 403 && isEntitlementError(payload)
      ? { status: 'rejected', diagnostic: { code: subscriptionRequiredCode, severity: 'error',
        message: 'This key cannot read an OpenCode Go subscription. Confirm the subscription and key in OpenCode Console.' } }
      : undefined,
  },
});

const readOpenCodeGoQuota: NonNullable<ConnectedAccountPortableRuntime['quota']> = async (context, options) => {
  const signal = options?.signal ? AbortSignal.any([context.signal, options.signal]) : context.signal;
  let credential;
  try {
    credential = await goAccount.portableRuntime.materialize?.({ kind: 'httpHeaders', origin: OPEN_CODE_GO_ORIGIN,
      headerNames: ['Authorization'] }, context, { signal });
  } catch {
    signal.throwIfAborted();
    throw new QuotaFetchError('OpenCode Go API key is unavailable.', { quotaFetchErrorCode: 'missing_auth' });
  }
  if (credential?.kind !== 'httpHeaders') {
    throw new QuotaFetchError('OpenCode Go API key is unavailable.', { quotaFetchErrorCode: 'missing_auth' });
  }
  const payload = await readConnectedAccountQuotaHttp({
    request: () => context.services.http.request({ url: usageUrl, method: 'GET', redirect: 'error', headers: credential.headers }, { signal }),
    serviceName: 'OpenCode Go',
    observedAtMs: context.invokedAtMs,
    signal,
    readProviderCode: response => {
      if (response.status !== 403) return undefined;
      try {
        const error: unknown = JSON.parse(new TextDecoder().decode(response.body));
        return isEntitlementError(error) ? subscriptionRequiredCode : undefined;
      } catch { return undefined; }
    },
  });
  const limits = readLimits(payload);
  if (limits.length === 0) throw new QuotaFetchError('OpenCode Go returned no readable allowance.', { quotaFetchErrorCode: 'malformed' });
  return { observedAtMs: context.invokedAtMs, limits };
};

export const openCodeGoQuotaRuntime: ConnectedAccountRuntime = { ...goAccount.runtime, quota: readOpenCodeGoQuota };

export const openCodeGoAccountAuthentication: ConnectedAccountPortableRuntime = {
  authentication: openCodeGoQuotaRuntime.authentication,
  quota: readOpenCodeGoQuota,
};

export function activate(api: PluginAccountApi): void {
  api.connectedAccounts.register(OPEN_CODE_GO_ACCOUNT_ID, openCodeGoAccountAuthentication);
}
