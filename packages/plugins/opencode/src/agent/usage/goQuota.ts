import { z } from 'zod';
import { QuotaFetchError, readConnectedAccountQuotaHttp, type ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { createMachineProvisionerApiKeyAccount } from '@happier-dev/plugin-sdk/machine-provisioners';

export const OPEN_CODE_GO_ACCOUNT_ID = 'opencode-go';
export const OPEN_CODE_GO_ORIGIN = 'https://opencode.ai';
const usageUrl = `${OPEN_CODE_GO_ORIGIN}/inference/go/v1/usage`;
const subscriptionRequiredCode = 'opencode_go_subscription_required';
const entitlementError = z.object({ type: z.literal('error'), error: z.object({ type: z.literal('EntitlementError') }) });
const usageEnvelope = z.object({ usage: z.record(z.string(), z.unknown()) });
const usageWindow = z.object({
  status: z.enum(['ok', 'rate-limited']),
  percent: z.number().int().min(0).max(100),
  resetsAt: z.iso.datetime({ offset: true }),
});

const windows = [
  { id: 'rolling', label: '5-hour allowance', windowDurationMs: 5 * 60 * 60 * 1_000 },
  { id: 'weekly', label: 'Weekly allowance', scope: 'weekly' },
  { id: 'monthly', label: 'Monthly allowance', scope: 'monthly' },
] as const;

function readLimits(payload: unknown) {
  const parsed = usageEnvelope.safeParse(payload);
  if (!parsed.success) return [];
  return windows.flatMap(window => {
    const { id } = window;
    const meter = usageWindow.safeParse(parsed.data.usage[id]);
    if (!meter.success) return [];
    const { percent, resetsAt, status } = meter.data;
    return [{ ...window, unit: 'unknown' as const, utilizationPct: percent, resetsAtMs: Date.parse(resetsAt),
      isExhausted: status === 'rate-limited' }];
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
    rejection: (status, payload) => status === 403 && entitlementError.safeParse(payload).success
      ? { status: 'rejected', diagnostic: { code: subscriptionRequiredCode, severity: 'error',
        message: 'This key cannot read an OpenCode Go subscription. Confirm the subscription and key in OpenCode Console.' } }
      : undefined,
  },
});

export const openCodeGoQuotaRuntime: ConnectedAccountRuntime = {
  ...goAccount.runtime,
  async quota(context, options) {
    const signal = options?.signal ? AbortSignal.any([context.signal, options.signal]) : context.signal;
    let credential;
    try {
      credential = await goAccount.runtime.materialize({ kind: 'httpHeaders', origin: OPEN_CODE_GO_ORIGIN,
        headerNames: ['Authorization'] }, context, { signal });
    } catch {
      signal.throwIfAborted();
      throw new QuotaFetchError('OpenCode Go API key is unavailable.', { quotaFetchErrorCode: 'missing_auth' });
    }
    if (credential.kind !== 'httpHeaders') {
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
          return entitlementError.safeParse(error).success ? subscriptionRequiredCode : undefined;
        } catch { return undefined; }
      },
    });
    const limits = readLimits(payload);
    if (limits.length === 0) throw new QuotaFetchError('OpenCode Go returned no readable allowance.', { quotaFetchErrorCode: 'malformed' });
    return { observedAtMs: context.invokedAtMs, limits };
  },
};
