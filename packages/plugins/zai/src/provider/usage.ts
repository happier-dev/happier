import type { ProviderUsageParser } from '@happier-dev/plugin-sdk/providers';

const CODING_PLAN_WINDOWS = [
  { unit: 3, number: 5, meterId: 'coding-plan-5-hour', label: '5-hour quota' },
  { unit: 6, number: 1, meterId: 'coding-plan-weekly', label: 'Weekly quota' },
] as const;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Invalid Z.AI Coding Plan quota response');
  }
  return value as Record<string, unknown>;
}

/** Z.AI's Coding Plan usage query reports elapsed quota as a percentage per window. */
export const parseZaiCodingPlanQuota: ProviderUsageParser = (body) => {
  const response = record(body);
  if (response.code !== 200) {
    throw new TypeError('Invalid Z.AI Coding Plan quota response');
  }
  const { limits: wireLimits } = record(response.data);
  if (!Array.isArray(wireLimits)) throw new TypeError('Invalid Z.AI Coding Plan quota limits');
  const limits = wireLimits.map(record);
  return {
    meters: CODING_PLAN_WINDOWS.flatMap(({ unit, number, meterId, label }) => {
      const limit = limits.find(row => row.type === 'CREDIT_LIMIT' && row.unit === unit && row.number === number);
      if (!limit) return [];
      const { percentage, nextResetTime } = limit;
      if (typeof percentage !== 'number' || !Number.isFinite(percentage) || percentage < 0 || percentage > 100) {
        throw new TypeError('Invalid Z.AI Coding Plan quota percentage');
      }
      if (nextResetTime != null && (typeof nextResetTime !== 'number' || !Number.isSafeInteger(nextResetTime) || nextResetTime < 0)) {
        throw new TypeError('Invalid Z.AI Coding Plan quota reset');
      }
      return [{
        meterId, label, unit: 'unknown', used: null, limit: null,
        utilizationPct: percentage, resetsAt: nextResetTime ?? null,
        status: 'ok', source: 'provider_api', confidence: 'exact', limitScope: 'account', details: {},
      }];
    }),
  };
};
