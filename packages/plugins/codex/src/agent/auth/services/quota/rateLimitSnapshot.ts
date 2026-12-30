import { parseTimestampMs } from '@happier-dev/plugin-sdk';
import { DEFAULT_AGENT_RUNTIME_QUOTA_FRESHNESS_MS, buildUsageLimitRecoveryWaitingResult } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentAccountUsageMeter } from '@happier-dev/plugin-sdk/agents/runtime';
import {
  isConnectedServiceQuotaCreditMeter,
  readConnectedServiceQuotaMeterExhaustion,
  resolveConnectedAccountPlanLabel,
  resolveConnectedServiceQuotaMeterLabel,
} from '@happier-dev/plugin-sdk/connected-accounts';
import { CODEX_ACCOUNT_USAGE_PLAN_METADATA } from '../../../../connectedAccounts/planLabels.js';

export const CODEX_RATE_LIMIT_SNAPSHOT_STALE_AFTER_MS = DEFAULT_AGENT_RUNTIME_QUOTA_FRESHNESS_MS;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function readFiniteNumber(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || value.trim().length === 0)) return null;
  const numeric = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function parseProviderTimestampMs(value: unknown): number | null {
  if (typeof value === 'number') return parseTimestampMs(value);
  const numeric = readFiniteNumber(value);
  if (numeric !== null && numeric >= 0) {
    return parseTimestampMs(numeric);
  }
  const text = readString(value);
  if (!text) return null;
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function readUtilizationPct(value: unknown): number | null {
  const numeric = readFiniteNumber(value);
  if (numeric === null) return null;
  return Math.max(0, Math.min(100, numeric));
}

function readWindowDurationMs(record: Record<string, unknown>): number | null {
  const exactMs = readFiniteNumber(record.windowDurationMs ?? record.window_duration_ms);
  if (exactMs !== null && exactMs > 0) return Math.round(exactMs);
  const minutes = readFiniteNumber(
    record.windowDurationMins
      ?? record.window_duration_mins
      ?? record.windowMinutes
      ?? record.window_minutes,
  );
  if (minutes !== null && minutes > 0) return Math.round(minutes * 60_000);
  const seconds = readFiniteNumber(
    record.limitWindowSeconds
      ?? record.limit_window_seconds
      ?? record.windowSeconds
      ?? record.window_seconds,
  );
  return seconds !== null && seconds > 0 ? Math.round(seconds * 1_000) : null;
}

export function unwrapCodexRateLimitSnapshot(rawSnapshot: unknown): unknown {
  const record = isRecord(rawSnapshot) ? rawSnapshot : null;
  if (record && isRecord(record.rateLimits)) return record.rateLimits;
  if (record && isRecord(record.rate_limits)) return record.rate_limits;
  if (record && isRecord(record.rate_limit)) return record.rate_limit;
  return rawSnapshot;
}

const SESSION_WINDOW_MS = 5 * 60 * 60_000;
const WEEKLY_WINDOW_MS = 7 * 24 * 60 * 60_000;

function buildMeter(input: Readonly<{
  meterId: string;
  raw: unknown;
  providerLimitId: string;
  providerLimitLabel: string | null;
  modelId: string | null;
  windowLabel: string;
  scope: AgentAccountUsageMeter['scope'];
  source?: AgentAccountUsageMeter['source'];
}>): AgentAccountUsageMeter | null {
  const { meterId, raw } = input;
  const record = isRecord(raw) ? raw : null;
  if (!record) return null;
  const utilizationPct = readUtilizationPct(record.usedPercent ?? record.used_percent ?? record.utilizationPct ?? record.utilization_pct);
  const used = readFiniteNumber(record.used ?? record.usedTokens ?? record.used_tokens);
  const limit = readFiniteNumber(record.limit ?? record.tokenLimit ?? record.token_limit);
  const resetsAt = parseProviderTimestampMs(record.resetsAt ?? record.resets_at ?? record.resetAt ?? record.reset_at);
  const windowDurationMs = readWindowDurationMs(record);
  if (utilizationPct === null && used === null && limit === null && resetsAt === null) return null;
  const derivedRemainingPct = utilizationPct !== null
    ? Math.max(0, Math.min(100, 100 - utilizationPct))
    : used !== null && limit !== null && limit > 0
      ? Math.max(0, Math.min(100, ((limit - used) / limit) * 100))
      : null;
  const knownWindowId = windowDurationMs === SESSION_WINDOW_MS ? 'five_hour'
    : windowDurationMs === WEEKLY_WINDOW_MS ? 'seven_day' : null;
  const baseLabel = knownWindowId
    ? resolveConnectedServiceQuotaMeterLabel(knownWindowId)
    : input.windowLabel;
  return {
    meterId,
    label: input.providerLimitLabel ? `${input.providerLimitLabel} · ${baseLabel}` : baseLabel,
    used,
    limit,
    remainingPct: derivedRemainingPct,
    resetAtMs: resetsAt,
    providerLimitId: input.providerLimitId,
    ...(windowDurationMs !== null ? { windowDurationMs } : {}),
    modelId: input.modelId,
    unit: 'unknown',
    utilizationPct,
    resetsAt,
    status: 'ok',
    source: input.source ?? 'in_band_provider_snapshot',
    scope: input.scope,
    limitScope: 'account',
    confidence: utilizationPct !== null || (used !== null && limit !== null) ? 'exact' : 'unknown',
    details: {},
  };
}

function readNamedRateLimitMap(rawSnapshot: unknown): Record<string, unknown> | null {
  const envelope = isRecord(rawSnapshot) ? rawSnapshot : null;
  if (!envelope) return null;
  const value = envelope.rateLimitsByLimitId ?? envelope.rate_limits_by_limit_id;
  if (!isRecord(value) || Object.keys(value).length === 0) return null;
  return value;
}

function readNamedRateLimitMetadata(entry: Record<string, unknown>): Readonly<{
  source: Record<string, unknown>;
  providerLimitId: string | null;
  label: string | null;
  modelId: string | null;
}> {
  const source = isRecord(entry.rateLimits)
    ? entry.rateLimits
    : isRecord(entry.rate_limits)
      ? entry.rate_limits
      : isRecord(entry.rate_limit)
        ? entry.rate_limit
      : entry;
  return {
    source,
    providerLimitId: readString(
      entry.providerLimitId ?? entry.provider_limit_id ?? entry.limitId ?? entry.limit_id
      ?? entry.meteredFeature ?? entry.metered_feature
      ?? source.providerLimitId ?? source.provider_limit_id ?? source.limitId ?? source.limit_id,
    ),
    label: readString(
      entry.limitName ?? entry.limit_name ?? entry.displayName ?? entry.display_name ?? entry.name
      ?? source.limitName ?? source.limit_name ?? source.displayName ?? source.display_name ?? source.name,
    ),
    modelId: readString(
      entry.modelId ?? entry.model_id ?? source.modelId ?? source.model_id,
    ),
  };
}

/** Turns name the ordinary limit; the usage endpoint and older app-servers send the same limit unnamed. */
const CODEX_ORDINARY_LIMIT_ID = 'codex';

const ORDINARY_SESSION = { id: 'session', label: 'Session' } as const;
const ORDINARY_WEEKLY = { id: 'weekly', label: 'Weekly' } as const;

function readAllowanceWindow(allowance: CodexRateLimitAllowance, window: 'primary' | 'secondary'): unknown {
  return allowance.source[window] ?? allowance.source[`${window}_window`] ?? allowance.source[`${window}Window`];
}

/**
 * Names the ordinary limit's windows by their reported length: a plan with only a weekly window sends
 * it as primary. Windows of no or another length go by position, and the two never share a name.
 */
function nameOrdinaryWindows(primary: unknown, secondary: unknown) {
  const durationMs = (raw: unknown) => isRecord(raw) ? readWindowDurationMs(raw) : null;
  const primaryMs = durationMs(primary);
  const swapped = primaryMs === WEEKLY_WINDOW_MS
    || (primaryMs !== SESSION_WINDOW_MS && durationMs(secondary) === SESSION_WINDOW_MS);
  return swapped
    ? { primary: ORDINARY_WEEKLY, secondary: ORDINARY_SESSION }
    : { primary: ORDINARY_SESSION, secondary: ORDINARY_WEEKLY };
}

type CodexRateLimitAllowance = Readonly<{
  /** Null for the ordinary limit, however the provider sent it. */
  providerLimitId: string | null;
  label: string | null;
  modelId: string | null;
  source: Record<string, unknown>;
}>;

function collectCodexRateLimitAllowances(rawSnapshot: unknown): readonly CodexRateLimitAllowance[] {
  const root = isRecord(rawSnapshot) ? rawSnapshot : {};
  const allowances: CodexRateLimitAllowance[] = [];
  const seenProviderLimitIds = new Set<string>();
  const add = (value: unknown, fallbackProviderLimitId?: string | null): void => {
    const entry = isRecord(value) ? value : null;
    if (!entry) return;
    const metadata = readNamedRateLimitMetadata(entry);
    const providerLimitId = metadata.providerLimitId ?? readString(fallbackProviderLimitId) ?? CODEX_ORDINARY_LIMIT_ID;
    if (seenProviderLimitIds.has(providerLimitId)) return;
    seenProviderLimitIds.add(providerLimitId);
    allowances.push(providerLimitId === CODEX_ORDINARY_LIMIT_ID
      ? { ...metadata, providerLimitId: null, label: null }
      : { ...metadata, providerLimitId });
  };

  const named = readNamedRateLimitMap(rawSnapshot);
  if (named) {
    for (const providerLimitId of Object.keys(named).sort()) {
      add(named[providerLimitId], providerLimitId);
    }
  } else {
    add(readCodexRateLimitRecord(rawSnapshot));
  }

  for (const collection of [root.additionalRateLimits, root.additional_rate_limits]) {
    if (Array.isArray(collection)) {
      for (const entry of collection) add(entry);
      continue;
    }
    if (!isRecord(collection)) continue;
    for (const providerLimitId of Object.keys(collection).sort()) {
      add(collection[providerLimitId], providerLimitId);
    }
  }
  return allowances;
}

function readCodexRateLimitRecord(rawSnapshot: unknown): Record<string, unknown> {
  const unwrappedSnapshot = unwrapCodexRateLimitSnapshot(rawSnapshot);
  return isRecord(unwrappedSnapshot) ? unwrappedSnapshot : {};
}

export function readCodexRateLimitSnapshotPlanLabel(rawSnapshot: unknown): string | null {
  const raw = readCodexRateLimitRecord(rawSnapshot);
  const envelope = isRecord(rawSnapshot) ? rawSnapshot : {};
  const plan = readString(raw.planType ?? raw.plan_type ?? envelope.planType ?? envelope.plan_type);
  return resolveConnectedAccountPlanLabel(plan, CODEX_ACCOUNT_USAGE_PLAN_METADATA);
}

export function readCodexRateLimitSnapshotAccountLabel(rawSnapshot: unknown): string | null {
  const raw = readCodexRateLimitRecord(rawSnapshot);
  const envelope = isRecord(rawSnapshot) ? rawSnapshot : {};
  const account = isRecord(raw.account) ? raw.account : {};
  const envelopeAccount = isRecord(envelope.account) ? envelope.account : {};
  return readString(
    account.email
      ?? raw.email
      ?? raw.accountLabel
      ?? raw.account_label
      ?? envelopeAccount.email
      ?? envelope.email
      ?? envelope.accountLabel
      ?? envelope.account_label,
  );
}

function readBoolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

/**
 * Codex credits (`wham/usage` `credits`, app-server `rateLimits.credits`): the balance Codex spends
 * once the included windows are used up. Headroom comes from the credit facts themselves — a
 * positive balance or unlimited credits, with neither the overage limit nor a workspace spend
 * control reached. `rate_limit.allowed` is deliberately not consulted: whether it stays true while
 * credits pay is unverified. Accounts without any credits facility get no meter.
 */
function buildCodexCreditMeter(
  rawSnapshot: unknown,
  source: AgentAccountUsageMeter['source'] | undefined,
): AgentAccountUsageMeter | null {
  const root = isRecord(rawSnapshot) ? rawSnapshot : {};
  const nested = readCodexRateLimitRecord(rawSnapshot);
  const credits = isRecord(root.credits) ? root.credits : isRecord(nested.credits) ? nested.credits : null;
  if (!credits) return null;
  const hasCredits = readBoolean(credits.has_credits ?? credits.hasCredits) === true;
  const unlimited = readBoolean(credits.unlimited) === true;
  if (!hasCredits && !unlimited) return null;
  const balance = readFiniteNumber(credits.balance);
  const spendControl = isRecord(root.spend_control) ? root.spend_control
    : isRecord(root.spendControl) ? root.spendControl : null;
  // App-server `RateLimitSnapshot.spendControlReached` (null = unavailable; openai/codex@065e18b0
  // app-server-protocol/src/protocol/v2/account.rs:836-837).
  const blocked = readBoolean(credits.overage_limit_reached ?? credits.overageLimitReached) === true
    || readBoolean(spendControl?.reached) === true
    || readBoolean(root.spendControlReached ?? nested.spendControlReached) === true;
  return {
    meterId: 'credits',
    label: 'Credits',
    used: null,
    limit: null,
    remaining: unlimited ? null : balance,
    unit: 'credits',
    utilizationPct: null,
    resetsAt: null,
    isExhausted: blocked || (!unlimited && !(balance !== null && balance > 0)),
    status: 'ok',
    source: source ?? 'in_band_provider_snapshot',
    limitScope: 'account',
    confidence: 'exact',
    details: {},
  };
}

/** Native individualLimit is a spend cap, separate from the purchased credit balance. */
function buildCodexSpendMeter(
  allowance: CodexRateLimitAllowance,
  source: AgentAccountUsageMeter['source'] | undefined,
): AgentAccountUsageMeter | null {
  const spend = allowance.source.individualLimit ?? allowance.source.individual_limit;
  if (!isRecord(spend)) return null;
  const unit = spend.unit === 'usd' ? 'usd' : spend.unit === undefined || spend.unit === 'credit' ? 'credits' : null;
  const used = readFiniteNumber(spend.used);
  const limit = readFiniteNumber(spend.limit);
  const unlimited = spend.limit === 'unlimited';
  const resetsAt = parseProviderTimestampMs(spend.resetsAt ?? spend.resets_at);
  if (!unit || used === null || used < 0 || (!unlimited && (limit === null || limit < 0)) || resetsAt === null) return null;
  const reached = readBoolean(allowance.source.spendControlReached ?? allowance.source.spend_control_reached);
  // A rounded zero percentage cannot establish exhaustion. Preserve a percentage
  // for a capped meter when the backend also reports its explicit reached flag.
  const remainingPct = !unlimited && reached !== null
    ? readUtilizationPct(spend.remainingPercent ?? spend.remaining_percent)
    : null;
  const providerLimitId = allowance.providerLimitId ?? 'spend';
  const label = resolveConnectedServiceQuotaMeterLabel('spend');
  return {
    meterId: allowance.providerLimitId ? `${allowance.providerLimitId}:spend` : 'spend',
    providerLimitId,
    label: allowance.label ? `${allowance.label} · ${label}` : label,
    used,
    limit,
    remainingPct,
    utilizationPct: remainingPct === null ? null : 100 - remainingPct,
    resetAtMs: resetsAt,
    resetsAt,
    ...(reached === null ? {} : { isExhausted: reached }),
    ...(allowance.modelId ? { modelId: allowance.modelId } : {}),
    unit,
    status: 'ok',
    source: source ?? 'in_band_provider_snapshot',
    scope: 'monthly',
    limitScope: 'account',
    confidence: 'exact',
    details: { limitCategory: 'usage_limit' },
  };
}

function collectCodexRateLimitMeters(
  rawSnapshot: unknown,
  options: Readonly<{ source?: AgentAccountUsageMeter['source'] }> = {},
): readonly AgentAccountUsageMeter[] {
  const allowanceMeters = collectCodexRateLimitAllowances(rawSnapshot).flatMap((allowance) => {
    const raw = { primary: readAllowanceWindow(allowance, 'primary'), secondary: readAllowanceWindow(allowance, 'secondary') };
    const ordinary = nameOrdinaryWindows(raw.primary, raw.secondary);
    const windows = (['primary', 'secondary'] as const).flatMap((window) => {
      const meter = buildMeter({
        ...(allowance.providerLimitId
          ? { meterId: `${allowance.providerLimitId}:${window}`, providerLimitId: allowance.providerLimitId, windowLabel: window === 'primary' ? 'Primary' : 'Secondary', scope: window }
          : { meterId: ordinary[window].id, providerLimitId: ordinary[window].id, windowLabel: ordinary[window].label, scope: ordinary[window].id }),
        raw: raw[window],
        providerLimitLabel: allowance.label ?? allowance.providerLimitId,
        modelId: allowance.modelId,
        ...(options.source ? { source: options.source } : {}),
      });
      return meter ? [meter] : [];
    });
    const spend = buildCodexSpendMeter(allowance, options.source);
    return spend ? [...windows, spend] : windows;
  });
  const creditMeter = buildCodexCreditMeter(rawSnapshot, options.source);
  return creditMeter ? [...allowanceMeters, creditMeter] : allowanceMeters;
}

export function mapCodexRateLimitSnapshotToUsageMeters(
  rawSnapshot: unknown,
  options: Readonly<{ source?: AgentAccountUsageMeter['source'] }> = {},
): readonly AgentAccountUsageMeter[] {
  const meters = collectCodexRateLimitMeters(rawSnapshot, options);
  // A window measured as used up already explains the block; the others keep their own measurement and reset.
  if (readCodexOrdinaryUsageAllowed(rawSnapshot) !== false
    || meters.some(meter => isOrdinaryWindow(meter) && readConnectedServiceQuotaMeterExhaustion(meter) === true)) return meters;
  return meters.map(meter => isOrdinaryWindow(meter) ? { ...meter, isExhausted: true } : meter);
}

/**
 * The backend's own permission for ordinary included usage. The app-server's `ordinaryUsageAllowed`
 * is authoritative both ways ("clients must not infer recovery from percentages or reset times";
 * upstream app-server-protocol/src/protocol/v2/account.rs:370-373). `wham/usage` `rate_limit.allowed`
 * counts only as a block, because whether it stays true while credits pay is unverified. Null when
 * the snapshot carries neither, as older app-servers do.
 */
export function readCodexOrdinaryUsageAllowed(rawSnapshot: unknown): boolean | null {
  const root = isRecord(rawSnapshot) ? rawSnapshot : {};
  const explicit = readBoolean(root.ordinaryUsageAllowed ?? root.ordinary_usage_allowed);
  if (explicit !== null) return explicit;
  const rateLimit = isRecord(root.rate_limit) ? root.rate_limit : null;
  return readBoolean(rateLimit?.allowed) === false || readBoolean(rateLimit?.limit_reached) === true ? false : null;
}

/**
 * Usage-limit recovery readiness after the provider itself reported a limit: the backend's usage
 * permission when present, otherwise included windows only, because that provider verdict stays
 * authoritative over credit headroom.
 */
export function readCodexUsageLimitRecoveryResult(rawSnapshot: unknown, nowMs: number):
  | Readonly<{ status: 'ready' }>
  | ReturnType<typeof buildUsageLimitRecoveryWaitingResult> {
  return readCodexUsageLimitRecoveryEvidence(rawSnapshot, nowMs)?.result ?? { status: 'ready' };
}

/** A saved reset clears these windows only. */
const isOrdinaryWindow = ({ meterId }: AgentAccountUsageMeter) => meterId === ORDINARY_SESSION.id || meterId === ORDINARY_WEEKLY.id;

/** The live decision and the provider's absolute window identity for a native reset. */
export function readCodexUsageLimitRecoveryEvidence(rawSnapshot: unknown, nowMs: number): Readonly<{
  result: ReturnType<typeof readCodexUsageLimitRecoveryResult>;
  resetAtMs: number | null;
  exhaustedWindowsExpired: boolean;
}> | null {
  const allowed = readCodexOrdinaryUsageAllowed(rawSnapshot);
  if (allowed === true) return { result: { status: 'ready' }, resetAtMs: null, exhaustedWindowsExpired: false };
  // An account-wide refusal proves a block but does not identify which window needs a reset.
  const meters = collectCodexRateLimitMeters(rawSnapshot).filter(meter => !isConnectedServiceQuotaCreditMeter(meter));
  const exhaustion = meters.map(meter => ({ meter, exhausted: readConnectedServiceQuotaMeterExhaustion(meter) }));
  const blockers = exhaustion.filter(({ exhausted }) => exhausted === true).map(({ meter }) => meter);
  if (blockers.length === 0 && allowed !== false) {
    return exhaustion.some(({ exhausted }) => exhausted === false)
      ? { result: { status: 'ready' }, resetAtMs: null, exhaustedWindowsExpired: false } : null;
  }
  // A reset is named after the ordinary windows it clears; each of them must report an absolute reset time.
  const cleared = blockers.some(isOrdinaryWindow) ? blockers.filter(isOrdinaryWindow) : blockers;
  const resetAtMs = cleared.reduce<number | null>((latest, { resetsAt }) =>
    latest === null || resetsAt === null ? null : Math.max(latest, resetsAt), cleared[0]?.resetsAt ?? null);
  const exhaustedWindowsExpired = blockers.length > 0 && blockers.every(({ resetsAt }) => resetsAt !== null && resetsAt <= nowMs);
  return { result: buildUsageLimitRecoveryWaitingResult(blockers, nowMs), resetAtMs, exhaustedWindowsExpired };
}

/**
 * Whether a saved reset may be spent without asking: it must let the stopped work go on earlier. A reset restores
 * the ordinary windows, never the separate limit of one model or feature
 * (https://help.openai.com/en/articles/20001498-how-banked-resets-work-in-codex, read December 2026).
 * `providerLimitIds` may name the limit that stopped the work and the models in use. A separate limit counts only when
 * it is named there, or its model is.
 */
export function codexResetEndsStopEarlier(rawSnapshot: unknown, providerLimitIds: readonly string[], nowMs: number): boolean {
  // The limit of one model may carry its model only as a name, such as "GPT-5.3-Codex-Spark".
  const nameByLimitId = new Map(collectCodexRateLimitAllowances(rawSnapshot).map(({ providerLimitId, label }) => [providerLimitId, label?.toLowerCase()]));
  const usedUp = collectCodexRateLimitMeters(rawSnapshot).filter(meter => !isConnectedServiceQuotaCreditMeter(meter)
    && readConnectedServiceQuotaMeterExhaustion(meter) === true && !(meter.resetsAt !== null && meter.resetsAt <= nowMs));
  const isNamed = (id: string | null | undefined) => id != null && providerLimitIds.includes(id);
  const cleared = usedUp.filter(isOrdinaryWindow);
  const kept = usedUp.filter(meter => !isOrdinaryWindow(meter) && (isNamed(meter.providerLimitId) || isNamed(meter.modelId)
    || providerLimitIds.some(id => id.toLowerCase() === nameByLimitId.get(meter.providerLimitId ?? null))));
  const clearedUntil = Math.max(...cleared.map(({ resetsAt }) => resetsAt ?? Infinity));
  return cleared.length > 0 && kept.every(({ providerLimitId, resetsAt }) =>
    !isNamed(providerLimitId) && resetsAt !== null && resetsAt < clearedUntil);
}

export function readCodexRateLimitPlanType(rawSnapshot: unknown): string | null {
  const unwrappedSnapshot = unwrapCodexRateLimitSnapshot(rawSnapshot);
  const snapshot = isRecord(unwrappedSnapshot) ? unwrappedSnapshot : null;
  return readString(snapshot?.plan_type ?? snapshot?.planType);
}
