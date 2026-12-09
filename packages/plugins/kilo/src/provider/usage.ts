import type { ProviderUsageParser } from '@happier-dev/plugin-sdk/providers';

export const KILO_BALANCE_PARSER_ID = 'kilo-profile-balance';

/** Kilo's profile balance is the remaining credit amount, in dollars. */
export const parseKiloProfileBalance: ProviderUsageParser = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TypeError('Invalid Kilo balance response');
  const balance: unknown = Reflect.get(body, 'balance');
  if (balance == null) return { meters: [] };
  if (typeof balance !== 'number' || !Number.isFinite(balance)) throw new TypeError('Invalid Kilo credit balance');
  return { meters: [{ meterId: 'account-credits', label: 'Credits', remaining: balance,
    unit: 'usd', limitScope: 'account', source: 'provider_api', confidence: 'exact', status: 'ok' }] };
};
