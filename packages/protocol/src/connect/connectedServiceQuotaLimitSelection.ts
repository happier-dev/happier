import type {
  ConnectedServiceQuotaLimitSelectionV1,
  ConnectedServiceQuotaMeterV1,
} from './connectedServiceSchemas.js';

function readQuotaLimitIdentity(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** Resolves the stable allowance identity shared by policy authoring and enforcement. */
export function resolveConnectedServiceQuotaMeterLimitIdentity(
  meter: ConnectedServiceQuotaMeterV1,
): string {
  return readQuotaLimitIdentity(meter.providerLimitId) ?? meter.meterId;
}

/**
 * Provider credits are a pay-as-you-go balance the provider spends only once the included
 * allowances are used up (Codex `credits`, Claude `extra_usage`). They are classified from existing
 * fields so released readers need no new enum value: a `unit: 'credits'` meter that no adapter
 * categorized as an allowance (`details.limitCategory`). A credit meter is never an included
 * allowance: pools rank accounts by included limits first and treat credits as the fallback that
 * keeps an account usable.
 */
export function isConnectedServiceQuotaCreditMeter(
  meter: Partial<Pick<ConnectedServiceQuotaMeterV1, 'unit' | 'details'>>,
): boolean {
  return meter.unit === 'credits' && meter.details?.limitCategory === undefined;
}

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Whether a credit meter shows the provider will still bill requests to credits. A reported
 * exhaustion wins, followed by the remaining share of capped spend and the remaining balance.
 * A meter that only says "not exhausted" (unlimited credits) has headroom.
 */
export function hasConnectedServiceQuotaCreditHeadroom(meter: ConnectedServiceQuotaMeterV1): boolean {
  return isConnectedServiceQuotaCreditMeter(meter) && readConnectedServiceQuotaMeterExhaustion(meter) === false;
}

/** Reads the provider's exhaustion evidence, retaining unknown when a meter has no measurement. */
export function readConnectedServiceQuotaMeterExhaustion(meter: Partial<Pick<ConnectedServiceQuotaMeterV1,
  'isExhausted' | 'remaining' | 'remainingPct' | 'usedPct' | 'utilizationPct' | 'unit' | 'details' | 'status'>>): boolean | undefined {
  const remaining = finiteOrNull(meter.remaining);
  const remainingPct = finiteOrNull(meter.remainingPct);
  const utilizationPct = finiteOrNull(meter.utilizationPct);
  if (isConnectedServiceQuotaCreditMeter(meter)) {
    if (meter.status === 'unavailable') return undefined;
    if (meter.isExhausted === true) return true;
    const spendRemainingPct = remainingPct ?? (utilizationPct === null ? null : 100 - utilizationPct);
    if (spendRemainingPct !== null) return spendRemainingPct <= 0;
    return remaining === null ? meter.isExhausted : remaining <= 0;
  }
  if (meter.isExhausted !== undefined) return meter.isExhausted;
  if (remaining !== null) return remaining <= 0;
  if (remainingPct !== null) return remainingPct === 0;
  const usedPct = finiteOrNull(meter.usedPct) ?? utilizationPct;
  return usedPct === null ? undefined : usedPct === 100;
}

export type ConnectedServiceQuotaCreditSummary = Readonly<{
  /** True when any credit meter still has headroom. */
  available: boolean;
  /** Remaining credit balance when the provider reports one (Codex). */
  balance: number | null;
}>;

/** One summary of an account's provider credits; null when the account reports none. */
export function summarizeConnectedServiceQuotaCredits(
  meters: readonly ConnectedServiceQuotaMeterV1[],
): ConnectedServiceQuotaCreditSummary | null {
  const creditMeters = meters.filter(isConnectedServiceQuotaCreditMeter);
  if (creditMeters.length === 0) return null;
  const balances = creditMeters
    .map((meter) => finiteOrNull(meter.remaining))
    .filter((value): value is number => value !== null);
  return {
    available: creditMeters.some(hasConnectedServiceQuotaCreditHeadroom),
    balance: balances.length > 0 ? balances.reduce((total, value) => total + value, 0) : null,
  };
}

/**
 * Applies a Pool's selected provider allowance families without discarding account-level facts.
 * Credit meters are account-wide spend, not a selectable allowance, so every selection keeps them.
 */
export function selectConnectedServiceQuotaMetersForLimitSelection(
  meters: readonly ConnectedServiceQuotaMeterV1[],
  selection?: ConnectedServiceQuotaLimitSelectionV1,
): readonly ConnectedServiceQuotaMeterV1[] {
  if (!selection || selection.mode === 'all') return meters;
  const selectedIds = new Set(selection.providerLimitIds);
  return meters.filter((meter) => isConnectedServiceQuotaCreditMeter(meter) || selectedIds.has(
    resolveConnectedServiceQuotaMeterLimitIdentity(meter),
  ));
}

/**
 * Whether a quota window applies to the model a session runs: a single-model window matches that
 * exact model; a model-family window matches its families, and every family while the model's
 * family is unknown; any other window is an account fact unless it is declared model-scoped.
 */
export function isConnectedServiceQuotaMeterApplicableToModel(
  meter: Pick<ConnectedServiceQuotaMeterV1, 'modelId' | 'modelFamilies' | 'scope' | 'limitScope'>,
  model: Readonly<{ modelId: string | null; modelFamily: string | null }>,
): boolean {
  if (meter.modelId) return meter.modelId === model.modelId;
  if (meter.modelFamilies?.length) return model.modelFamily === null || meter.modelFamilies.includes(model.modelFamily);
  return meter.scope !== 'model' && meter.limitScope !== 'model';
}
