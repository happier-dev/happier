import type { ConnectedServiceQuotaRecoveryCreditV1, ConnectedServiceQuotaRecoveryCreditsV1,
  ConnectedServiceQuotaRecoveryCreditDetailsByIdV1 } from '@happier-dev/plugin-sdk/connected-accounts';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';
import type { AgentAccountUsageMeter } from '@happier-dev/plugin-sdk/agents/runtime';
import { readClaudeUsageModelFamily } from '../../../../connectedAccounts/usageModelFamilies.js';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Contract basis: can1357/oh-my-pi ca18a903c5d7c946c26c728a66d3a9151f0c26b1,
// packages/ai/src/usage/claude-reset.ts, plus an authenticated October 2026 usage read.
function timestamp(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  const result = typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(result) || result < 0) throw new Error('Malformed Claude reset timestamp');
  return result;
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) throw new Error('Malformed Claude reset count');
  return value;
}

export function parseClaudeQuotaResets(payload: unknown, now: number): Readonly<{
  recoveryCredits: ConnectedServiceQuotaRecoveryCreditsV1;
  recoveryCreditDetails: ConnectedServiceQuotaRecoveryCreditDetailsByIdV1;
}> | undefined {
  if (!isRecord(payload)) throw new Error('Malformed Claude reset response');
  const cedar = payload.cedar_ember;
  const juniper = payload.juniper_tide;
  // Plain usage includes null blocks until the program query evaluates them.
  if (cedar == null && juniper == null) return undefined;
  const credits: ConnectedServiceQuotaRecoveryCreditV1[] = [];
  const recoveryCreditDetails: ConnectedServiceQuotaRecoveryCreditDetailsByIdV1 = {};
  let availableCount = 0;
  let totalCount: number | undefined = isRecord(cedar) && Array.isArray(cedar.grants) ? 0 : undefined;
  if (cedar != null) {
    if (!isRecord(cedar) || typeof cedar.eligible !== 'boolean'
      || (cedar.grants !== undefined && !Array.isArray(cedar.grants))) throw new Error('Malformed Claude Cedar status');
    const cooldownUntil = timestamp(cedar.cooldown_until);
    for (const raw of cedar.grants ?? []) {
      if (!isRecord(raw) || typeof raw.id !== 'string' || !raw.id.trim()
        || (raw.usable_now !== undefined && typeof raw.usable_now !== 'boolean')
        || (raw.paused !== undefined && typeof raw.paused !== 'boolean')
        || (raw.use_requires_limit !== undefined && typeof raw.use_requires_limit !== 'boolean')
        || !Array.isArray(raw.clears) || raw.clears.some((value) => typeof value !== 'string')) throw new Error('Malformed Claude Cedar grant');
      const remaining = count(raw.resets_left);
      if (raw.resets_total === undefined) totalCount = undefined;
      else {
        const total = count(raw.resets_total);
        if (total < remaining) throw new Error('Malformed Claude Cedar balance');
        if (totalCount !== undefined) totalCount += total;
      }
      const grantedAtMs = timestamp(raw.starts_at);
      const expiresAtMs = timestamp(raw.ends_at);
      const expired = expiresAtMs !== null && expiresAtMs <= now;
      // next_grant_id is the provider's default suggestion, not an exclusive selection: Claude Code
      // 2.1.319 offers every grant whose own usable_now is true (verified against a November 2026 read).
      const available = cedar.eligible && raw.usable_now === true
        && raw.paused !== true && remaining > 0 && !expired
        && (grantedAtMs === null || grantedAtMs <= now) && (cooldownUntil === null || cooldownUntil <= now);
      if (available) availableCount += remaining;
      recoveryCreditDetails[raw.id] = { remainingCount: remaining, appliesToProviderLimitIds: raw.clears,
        ...(available ? {} : { unavailableReason: expired ? 'expired' : remaining === 0 ? 'consumed'
          : !cedar.eligible ? 'ineligible' : raw.paused === true ? 'paused'
            : cooldownUntil !== null && cooldownUntil > now ? 'cooldown'
              : grantedAtMs !== null && grantedAtMs > now ? 'not_started'
                : 'provider_unavailable' }) };
      credits.push({ id: raw.id, kind: 'quota_reset', providerResetType: 'cedar_ember',
        status: expired ? 'expired' : remaining === 0 ? 'redeemed' : available ? 'available' : 'unknown',
        title: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : null,
        description: typeof raw.description === 'string' && raw.description.trim() ? raw.description.trim() : null,
        ...(raw.clears.length === 1 ? { appliesToProviderLimitId: raw.clears[0] } : {}), grantedAtMs, expiresAtMs });
    }
  }
  if (juniper != null) {
    if (!isRecord(juniper) || typeof juniper.eligible !== 'boolean'
      || (juniper.available !== undefined && typeof juniper.available !== 'boolean')) throw new Error('Malformed Claude Juniper status');
    if (juniper.arm === 'reset') {
      const expiresAtMs = timestamp(juniper.weekly_resets_at);
      const cooldownUntil = timestamp(juniper.next_available_at);
      const available = juniper.eligible && juniper.available === true && (expiresAtMs === null || expiresAtMs > now)
        && (cooldownUntil === null || cooldownUntil <= now);
      if (available) availableCount += 1;
      // resets_per_week is an allowance, not an issued historical balance.
      totalCount = undefined;
      recoveryCreditDetails.juniper_tide = { remainingCount: available ? 1 : 0, appliesToProviderLimitIds: ['five_hour'],
        ...(available ? {} : { unavailableReason: !juniper.eligible ? 'ineligible'
          : expiresAtMs !== null && expiresAtMs <= now ? 'expired'
            : cooldownUntil !== null && cooldownUntil > now ? 'cooldown' : 'provider_unavailable' }) };
      credits.push({ id: 'juniper_tide', kind: 'quota_reset', providerResetType: 'juniper_tide',
        status: available ? 'available' : 'unknown', appliesToProviderLimitId: 'five_hour',
        title: typeof juniper.label === 'string' && juniper.label.trim() ? juniper.label.trim() : null,
        description: typeof juniper.description === 'string' && juniper.description.trim() ? juniper.description.trim() : null, expiresAtMs });
    }
  }
  const expirations = credits.filter((credit) => credit.status === 'available').flatMap((credit) => credit.expiresAtMs == null ? [] : [credit.expiresAtMs]);
  return { recoveryCredits: { availableCount, ...(totalCount === undefined ? {} : { totalCount }),
    source: 'provider_api', confidence: 'exact', credits, nextExpiresAtMs: expirations.length ? Math.min(...expirations) : null },
    recoveryCreditDetails };
}

/** Grants, the exhausted list and runtime events name the Fable limit differently than its usage window. */
const FABLE_LIMIT = { meterId: 'seven_day_fable', grantName: 'seven_day_overage_included', modelFamilies: ['fable'] } as const;

/** The usage window that a runtime event means by its limit name. */
export function readClaudeLimitMeterId(name: string): string {
  return name === FABLE_LIMIT.grantName ? FABLE_LIMIT.meterId : name;
}

type ClaudeLimit = Readonly<{ names: readonly string[]; grantNames: readonly string[]; resetsAtMs: number | null; modelFamilies?: readonly string[] }>;

/** Null when one of the times isn't known: the account is then not known to work again at any time. */
function latestResetAtMs(limits: readonly ClaudeLimit[]): number | null {
  return limits.reduce<number | null>((latest, { resetsAtMs }) =>
    latest === null || resetsAtMs === null ? null : Math.max(latest, resetsAtMs), 0);
}

/**
 * The saved resets that may be spent without asking: each clears a limit that stopped the work, and the account
 * works earlier for it. What it leaves used up must end before the limits that stopped the work would have ended
 * by themselves. `providerLimitIds` may name a limit and the models in use; without a limit, all that hold up the work
 * count.
 */
export function selectClaudeResetsForLimits(input: Readonly<{
  payload: unknown;
  inventory: NonNullable<ReturnType<typeof parseClaudeQuotaResets>>;
  meters: readonly AgentAccountUsageMeter[];
  providerLimitIds: readonly string[];
  now: number;
}>): NonNullable<ReturnType<typeof parseClaudeQuotaResets>> & Readonly<{ limitResetAtMsByCreditId: Readonly<Record<string, number | null>> }> {
  const { payload, inventory, providerLimitIds, now } = input;
  const cedar = isRecord(payload) && isRecord(payload.cedar_ember) ? payload.cedar_ember : null;
  // Bought credits are not a limit that a reset or time clears.
  const creditNames = input.meters.filter(meter => meter.unit === 'credits').map(meter => meter.providerLimitId ?? meter.meterId);
  const reported = (Array.isArray(cedar?.exhausted) ? cedar.exhausted : [])
    .filter((id): id is string => typeof id === 'string' && id !== '' && !creditNames.includes(id));
  const limits = input.meters.filter(meter => meter.unit !== 'credits').map(meter => {
    const grantNames = [meter.providerLimitId ?? meter.meterId, ...(meter.meterId === FABLE_LIMIT.meterId ? [FABLE_LIMIT.grantName] : [])];
    return { names: [meter.meterId, ...grantNames], grantNames, resetsAtMs: meter.resetsAt, modelFamilies: meter.modelFamilies,
      // A limit whose reset time has passed is over, whatever this answer still says.
      usedUp: (meter.resetsAt === null || meter.resetsAt > now)
        && ((meter.utilizationPct !== null && meter.utilizationPct >= 100) || grantNames.some(name => reported.includes(name))) };
  });
  const usedUp: readonly ClaudeLimit[] = [...limits.filter(limit => limit.usedUp),
    ...reported.filter(name => !limits.some(limit => limit.grantNames.includes(name)))
      .map(name => ({ names: [name], grantNames: [name], resetsAtMs: null,
        ...(name === FABLE_LIMIT.grantName ? { modelFamilies: FABLE_LIMIT.modelFamilies } : {}) }))];
  const clears = (id: string | null | undefined): readonly string[] => (id ? inventory.recoveryCreditDetails[id]?.appliesToProviderLimitIds : null) ?? [];
  const isNamed = (limit: Pick<ClaudeLimit, 'names'>) => limit.names.some(name => providerLimitIds.includes(name));
  const families = providerLimitIds.map(readClaudeUsageModelFamily);
  // The limit of one model holds up only work known to use that model, or work that it stopped by name.
  const blocking = usedUp.filter(limit => !limit.modelFamilies || isNamed(limit) || limit.modelFamilies.some(family => families.includes(family)));
  const knowsNamed = [...limits, ...usedUp, ...inventory.recoveryCredits.credits.map(credit => ({ names: clears(credit.id) }))].some(isNamed);
  const stopping = knowsNamed ? blocking.filter(isNamed) : blocking;
  const worksAgainAtMs = latestResetAtMs(stopping);
  const freeing: ConnectedServiceQuotaRecoveryCreditV1[] = [];
  const shortening: ConnectedServiceQuotaRecoveryCreditV1[] = [];
  const limitResetAtMsByCreditId: Record<string, number | null> = {};
  for (const credit of inventory.recoveryCredits.credits) {
    const cleared = clears(credit.id);
    const isLeft = (limit: ClaudeLimit) => !limit.grantNames.some(name => cleared.includes(name));
    if (!credit.id || credit.status !== 'available' || stopping.every(isLeft)) continue;
    limitResetAtMsByCreditId[credit.id] = latestResetAtMs(usedUp.filter(limit => !isLeft(limit)));
    const left = blocking.filter(isLeft);
    const leftUntilMs = latestResetAtMs(left);
    if (left.length === 0) freeing.push(credit);
    else if (leftUntilMs !== null && worksAgainAtMs !== null && leftUntilMs < worksAgainAtMs) shortening.push(credit);
  }
  const credits = freeing.length ? freeing : shortening;
  return { ...inventory, limitResetAtMsByCreditId, recoveryCredits: { ...inventory.recoveryCredits, credits,
    availableCount: credits.reduce((sum, credit) => sum + ((credit.id ? inventory.recoveryCreditDetails[credit.id]?.remainingCount : null) ?? 0), 0) } };
}

/** UUID form of the daemon's account-scoped operation identity; no server retry guarantee is assumed. */
export function claudeResetRequestId(idempotencyKey: string): string {
  const hex = computeSha256HexDigest(idempotencyKey).slice(0, 32);
  const variant = ((Number.parseInt(hex.charAt(16), 16) & 0x03) | 0x08).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20)}`;
}
