import type { ProviderUsageParser } from '@happier-dev/plugin-sdk/providers';

type UsageMeter = ReturnType<ProviderUsageParser>['meters'][number];

const source = { status: 'ok', source: 'provider_api', confidence: 'exact', limitScope: 'account', details: {} } as const;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Invalid Ollama Cloud balance response');
  }
  return value as Record<string, unknown>;
}

function amount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError('Invalid Ollama Cloud balance amount');
  }
  return value;
}

function resetTime(value: unknown): number {
  const timestamp = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) {
    throw new TypeError('Invalid Ollama Cloud balance reset');
  }
  return timestamp;
}

function legacyWindow(meterId: string, label: string, value: unknown): UsageMeter {
  const window = record(value);
  const remainingPct = amount(window.remaining_percent);
  if (remainingPct < 0 || remainingPct > 100) {
    throw new TypeError('Invalid Ollama Cloud remaining percentage');
  }
  return { ...source, meterId, label, unit: 'unknown', used: null, limit: null,
    remainingPct, utilizationPct: null, resetsAt: resetTime(window.resets_at) };
}

/** https://docs.ollama.com/api/balance */
export const parseOllamaCloudBalance: ProviderUsageParser = (body) => {
  const response = record(body);
  const included = record(response.included);
  const purchased = record(response.purchased);
  const meters: UsageMeter[] = 'allowance_usd' in included
    ? [{
        ...source, meterId: 'included-credits', label: 'Included credits', unit: 'usd', used: null,
        remaining: amount(included.balance_usd), limit: amount(included.allowance_usd),
        utilizationPct: null, resetsAt: resetTime(record(included.period).until),
      }]
    : [
        legacyWindow('included-session', 'Session quota', included.session),
        legacyWindow('included-weekly', 'Weekly quota', included.weekly),
      ];
  return { meters, accountCredits: { remaining: amount(purchased.balance_usd) } };
};
