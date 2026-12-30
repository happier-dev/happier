import type { UsageAccountingMetadata, UsageAnalyticsTokens, UsageObservationCost, UsageObservationTokens, UsageTokenCategories } from './usageAnalyticsContracts.js';
import { readUsageSelectedCostMissing, resolveEffectiveUsageCostUsd, resolveUsageCostBasis, vendorApiEquivalentUsageCostSource, type UsageCostMode, type UsageSelectedCostBasis, type UsageSelectedCostMissing } from './usageCostFacts.js';
import { addUsageMoney, createUsageMoneyAccumulator, hasUsageMoneyProvenance, readUsageMoney, usageMoneyToNumber, withUsageMoney, type ExactUsageMoney } from './usageMoney.js';

export function createEmptyUsageTokens(): UsageObservationTokens {
    return { input: null, output: null, reasoning: null, cacheRead: null, cacheWrite: null, total: null };
}

export function createEmptyUsageCost(currency = 'USD'): UsageObservationCost {
    return { reportedUsd: null, estimatedUsd: null, invoiceUsd: null, billingContext: 'unknown', costSource: 'none', currency };
}

/** NULL means not measured; zero is an admitted measurement. */
export function addUsageMeasurements(left: number | null, right: number | null): number | null {
    return left === null ? right : right === null ? left : left + right;
}

/** Sums the reported parts. This is a lower bound only when the parts are disjoint. */
export function sumKnownUsageTokenParts(tokens: Readonly<Partial<UsageObservationTokens>>): number | null {
    return [tokens.input, tokens.output, tokens.reasoning, tokens.cacheRead, tokens.cacheWrite]
        .reduce<number | null>((sum, value) => addUsageMeasurements(sum, value ?? null), null);
}

/** Resolve declared overlaps once while the contribution still has its producer evidence. */
export function projectDeclaredUsageMeasuredTokens(
    tokens: UsageObservationTokens,
    accounting: Pick<UsageAccountingMetadata, 'inputIncludesCache' | 'outputIncludesReasoning'> | null | undefined,
): UsageAnalyticsTokens {
    if (tokens.total !== null || (accounting?.inputIncludesCache !== true && accounting?.outputIncludesReasoning !== true)) return tokens;

    const combine = (whole: number | null, part: number | null, included: boolean | undefined) =>
        included && whole !== null && part !== null ? Math.max(whole, part) : addUsageMeasurements(whole, part);
    const cache = addUsageMeasurements(tokens.cacheRead, tokens.cacheWrite);
    const input = combine(tokens.input, cache, accounting.inputIncludesCache);
    const output = combine(tokens.output, tokens.reasoning, accounting.outputIncludesReasoning);
    const total = addUsageMeasurements(input, output);
    return total === null ? tokens : { ...tokens, measured: { total, fromParts: true } };
}

/**
 * Preserve a resolved measurement or the reported aggregate. Undeclared contributions retain
 * the sum of their reported parts. fromParts identifies a total derived from parts and
 * carries through presentation folds; only the raw total is the provider's aggregate.
 */
export function resolveUsageMeasuredTokens(tokens: Readonly<Pick<UsageAnalyticsTokens, 'total' | 'measured'>
    & Partial<UsageObservationTokens>>): Readonly<{ total: number | null; fromParts: boolean }> {
    if (tokens.measured) return tokens.measured;
    if (tokens.total !== null) return { total: tokens.total, fromParts: false };
    const total = sumKnownUsageTokenParts(tokens);
    return { total, fromParts: total !== null };
}

/** Presentation fold only: reconciliation continues to add raw provider counters. */
export function addUsageMeasuredTokens(left: UsageAnalyticsTokens, right: UsageAnalyticsTokens): UsageAnalyticsTokens {
    const raw = addUsageTokens(left, right);
    if (!left.measured && !right.measured && left.total !== null && right.total !== null) return raw;
    const a = resolveUsageMeasuredTokens(left);
    const b = resolveUsageMeasuredTokens(right);
    const total = addUsageMeasurements(a.total, b.total);
    return total !== null && (a.fromParts || b.fromParts)
        ? { ...raw, measured: { total, fromParts: true } } : raw;
}

/** Descending presentation order retains unknown values after every measured value. */
export function compareUsageMeasurementsDescending(left: number | null, right: number | null): number {
    return left === null ? right === null ? 0 : 1 : right === null ? -1 : right - left;
}

const usageTokenFields = ['input', 'output', 'reasoning', 'cacheRead', 'cacheWrite', 'total'] as const;

export function addUsageTokens(left: UsageObservationTokens, right: UsageObservationTokens): UsageObservationTokens {
    const total = createEmptyUsageTokens();
    const hasExactOperands = hasUsageMoneyProvenance(left) || hasUsageMoneyProvenance(right);
    let exact: Partial<Record<typeof usageTokenFields[number], ExactUsageMoney>> | undefined;
    for (const field of usageTokenFields) {
        const a = left[field];
        const b = right[field];
        const sum = addUsageMeasurements(a, b);
        total[field] = sum;
        if (sum === null || (!hasExactOperands && Number.isSafeInteger(a ?? 0)
            && Number.isSafeInteger(b ?? 0) && Number.isSafeInteger(sum))) continue;
        exact ??= {};
        exact[field] = a === null ? readUsageMoney(right, field, b!) : b === null ? readUsageMoney(left, field, a)
            : addUsageMoney(readUsageMoney(left, field, a), readUsageMoney(right, field, b));
    }
    return exact ? withUsageMoney(total, exact) : total;
}

export function addUsageTokenCategories(left: UsageTokenCategories, right: UsageTokenCategories): UsageTokenCategories {
    const longCacheWrite = (left.longCacheWrite ?? 0) + (right.longCacheWrite ?? 0);
    const total: UsageTokenCategories = addUsageTokens(left, right);
    if (longCacheWrite > 0) total.longCacheWrite = longCacheWrite;
    return total;
}

/** Fold raw monetary operands before publishing their public numeric representation. */
export function aggregateUsageCosts(costs: Iterable<UsageObservationCost>): UsageObservationCost {
    let accumulator: ReturnType<typeof createUsageCostAccumulator> | undefined;
    for (const cost of costs) {
        if (accumulator) accumulator.add(cost);
        else accumulator = createUsageCostAccumulator(cost);
    }
    return accumulator?.value() ?? createEmptyUsageCost();
}

/** A pricing group keeps exact operands, rather than an array of event-shaped costs. */
export function createUsageCostAccumulator(initial: UsageObservationCost) {
    const fields = ['reportedUsd', 'estimatedUsd', 'invoiceUsd'] as const;
    const money = new Map<typeof fields[number], ReturnType<typeof createUsageMoneyAccumulator>>();
    const breakdownMoney = new Map<string, ReturnType<typeof createUsageMoneyAccumulator>>();
    let vendorEquivalent: ReturnType<typeof createUsageMoneyAccumulator> | undefined;
    const addAmounts = (cost: UsageObservationCost): boolean => {
        let hasMoney = false;
        for (const field of fields) {
            const value = cost[field];
            if (value == null) continue;
            hasMoney = true;
            const operand = readUsageMoney(cost, field, value);
            if (field === 'reportedUsd' && cost.costSource === vendorApiEquivalentUsageCostSource) {
                if (vendorEquivalent) vendorEquivalent.add(operand);
                else vendorEquivalent = createUsageMoneyAccumulator(operand);
                continue;
            }
            const accumulator = money.get(field);
            if (accumulator) accumulator.add(operand);
            else money.set(field, createUsageMoneyAccumulator(operand));
        }
        const breakdown = cost.breakdown;
        if (breakdown) for (const [key, value] of Object.entries(breakdown)) {
            hasMoney = true;
            const amount = readUsageMoney(breakdown, key, value);
            const accumulated = breakdownMoney.get(key);
            if (accumulated) accumulated.add(amount);
            else breakdownMoney.set(key, createUsageMoneyAccumulator(amount));
        }
        return hasMoney;
    };
    addAmounts(initial);
    let { billingContext, costSource, currency } = initial;
    return { add(cost: UsageObservationCost) {
        const hadMoney = money.size > 0 || breakdownMoney.size > 0 || vendorEquivalent !== undefined;
        if (!addAmounts(cost)) return;
        if (!hadMoney) {
            ({ billingContext, costSource, currency } = cost);
        } else {
            if (billingContext !== cost.billingContext) billingContext = 'unknown';
            if (costSource !== cost.costSource) costSource = 'none';
            if (currency !== cost.currency) currency = 'MIXED';
        }
    }, value(): UsageObservationCost {
        const amounts = Object.fromEntries([...money].map(([field, value]) => [field, value.value()] as const));
        // Keep the historical field for homogeneous vendor operands. Mixed
        // results expose vendor money through their separately sourced facts.
        if (costSource === vendorApiEquivalentUsageCostSource && vendorEquivalent) amounts.reportedUsd = vendorEquivalent.value();
        const breakdownAmounts = Object.fromEntries([...breakdownMoney].map(([key, value]) => [key, value.value()] as const));
        const breakdown = Object.keys(breakdownAmounts).length
            ? withUsageMoney(Object.fromEntries(Object.entries(breakdownAmounts).map(([key, value]) => [key, usageMoneyToNumber(value)])), breakdownAmounts) : undefined;
        return withUsageMoney({ reportedUsd: amounts.reportedUsd ? usageMoneyToNumber(amounts.reportedUsd) : null,
            estimatedUsd: amounts.estimatedUsd ? usageMoneyToNumber(amounts.estimatedUsd) : null,
            invoiceUsd: amounts.invoiceUsd ? usageMoneyToNumber(amounts.invoiceUsd) : null, billingContext, costSource, currency, breakdown }, amounts);
    } };
}

export function addUsageCost(left: UsageObservationCost, right: UsageObservationCost): UsageObservationCost {
    return aggregateUsageCosts([left, right]);
}

// Distinguish the initial zero accumulator from an already unpriced population.
// This aggregation-only evidence never enters the serialized contract.
export const usageCostAggregationBasis = Symbol('usageCostAggregationBasis');
export type AggregatedUsageCost = UsageObservationCost & { [usageCostAggregationBasis]?: {
    mode: UsageCostMode; available: boolean; selected?: UsageSelectedCostBasis; covered?: boolean; missing?: UsageSelectedCostMissing;
} };

/** Selected monetary state, after population-level overlap has been resolved.
 * A missing contribution carries its reason. Empty and covered operands remain neutral.
 */
export interface UsageSelectedCostAccumulator {
    available: boolean;
    selected: UsageSelectedCostBasis | null;
    missing?: UsageSelectedCostMissing;
}

export function createEmptyUsageSelectedCost(): UsageSelectedCostAccumulator {
    return { available: true, selected: null };
}

export function selectResolvedUsageCost(cost: UsageObservationCost, mode: UsageCostMode): UsageSelectedCostAccumulator {
    const state = (cost as AggregatedUsageCost)[usageCostAggregationBasis];
    if (state?.covered) return createEmptyUsageSelectedCost();
    const admitted = state?.mode === mode ? state : undefined;
    const selected = resolveUsageCostBasis(cost, mode);
    const missing = readUsageSelectedCostMissing(cost, mode, selected);
    return { available: admitted?.available ?? true, selected, ...(missing ? { missing } : {}) };
}

/** Merge already-selected partitions without re-reading raw facts or resolving overlap. */
export function mergeUsageSelectedCosts(left: UsageSelectedCostAccumulator, right: UsageSelectedCostAccumulator,
    mode: UsageCostMode): UsageSelectedCostAccumulator {
    return publishSelectedCost(mergeSelectedCostOperands(selectedCostOperands(left), selectedCostOperands(right), mode));
}

type SelectedCostOperands = Readonly<{ available: boolean; basis: Omit<UsageSelectedCostBasis, 'amountUsd'> | null; amount?: ExactUsageMoney; missing?: UsageSelectedCostMissing }>;
type SelectedCostEvidence = Pick<SelectedCostOperands, 'available' | 'basis' | 'missing'>;
function selectedCostOperands(state: UsageSelectedCostAccumulator): SelectedCostOperands {
    const basis = state.selected;
    return { available: state.available, basis, ...(state.missing ? { missing: state.missing } : {}),
        ...(basis ? { amount: readUsageMoney(basis, 'amountUsd', basis.amountUsd) } : {}) };
}
function mergeSelectedCostOperands(left: SelectedCostOperands, right: SelectedCostOperands, mode: UsageCostMode): SelectedCostOperands {
    const evidence = mergeSelectedCostEvidence(left, right, mode);
    return { ...evidence, ...(evidence.basis ? { amount: !left.basis ? right.amount : !right.basis ? left.amount
        : addUsageMoney(left.amount!, right.amount!) } : {}) };
}
function mergeSelectedCostEvidence(left: SelectedCostEvidence, right: SelectedCostEvidence, mode: UsageCostMode): SelectedCostEvidence {
    const missing = right.missing === 'unpriced' ? right.missing : left.missing ?? right.missing;
    const evidence = missing ? { missing } : {};
    if (!left.available || !right.available) return { available: false, basis: null, ...evidence };
    if (!left.basis) return { ...right, ...evidence };
    if (!right.basis) return { ...left, ...evidence };
    const a = left.basis;
    const b = right.basis;
    const sameBasis = a.kind === b.kind
        && (a.source === vendorApiEquivalentUsageCostSource) === (b.source === vendorApiEquivalentUsageCostSource);
    if (a.currency !== b.currency || mode !== 'auto' && !sameBasis) return { available: false, basis: null, ...evidence };
    return { available: true, ...evidence,
        basis: { kind: sameBasis ? a.kind : 'mixed', currency: a.currency,
            source: sameBasis && a.source === b.source ? a.source : 'best_available' } };
}
function publishSelectedCost(state: SelectedCostOperands): UsageSelectedCostAccumulator {
    // A zero-token tariff identity is not evidence that an unpriced request was free.
    const basis = state.missing && state.basis?.source === 'no_tokens' ? null : state.basis;
    return { available: state.available, ...(state.missing ? { missing: state.missing } : {}), selected: basis ? withUsageMoney({ ...basis,
        ...(state.missing ? { partial: true as const } : {}), amountUsd: usageMoneyToNumber(state.amount!) }, { amountUsd: state.amount! }) : null };
}

/** Prepare one exact selection for every display group that consumes the same contribution. */
export function readUsageSelectedCostOperand(cost: UsageObservationCost, mode: UsageCostMode): SelectedCostOperands {
    return selectedCostOperands(selectResolvedUsageCost(cost, mode));
}

function foldSelectedUsageCost(mode: UsageCostMode, initial: SelectedCostOperands) {
    let evidence: SelectedCostEvidence = initial;
    const money = createUsageMoneyAccumulator(initial.amount ?? { units: 0n, scale: 0 });
    return { addSelection(operand: SelectedCostOperands): void {
        evidence = mergeSelectedCostEvidence(evidence, operand, mode);
        if (evidence.available && operand.amount) money.add(operand.amount);
    }, exactValue(): SelectedCostOperands {
        return evidence.basis ? { ...evidence, amount: money.value() } : evidence;
    } };
}

/** Work displays only the selected total. The raw and API partitions belong to the full cost projection. */
export function createUsageSelectedCostFold(mode: UsageCostMode) {
    const { addSelection, exactValue } = foldSelectedUsageCost(mode, { available: true, basis: null });
    return { addSelection, value: () => publishSelectedCost(exactValue()) };
}

type UsageContributionCostRow = { id?: string; cost: UsageObservationCost };

function admitUsageReportedTotalScope(rows: readonly UsageContributionCostRow[]) {
    const scopedTotals: Array<{ id: string; members: readonly string[] }> = [];
    for (const row of rows) {
        const members = row.cost.reportedTotalContributionIds;
        if (members && row.id) scopedTotals.push({ id: row.id, members });
    }
    if (scopedTotals.length === 0) return undefined;
    const ids = new Set<string>();
    for (const { id } of rows) if (id) ids.add(id);
    const completeTotals = new Map<string, ReadonlySet<string>>();
    reports: for (const { id, members } of scopedTotals) {
        const scope = new Set<string>();
        for (const member of members) {
            if (!ids.has(member)) continue reports;
            scope.add(member);
        }
        completeTotals.set(id, scope);
    }
    return completeTotals;
}

/** Resolve whole-total overlap only within the actual selected population, including bucket/Work subsets. */
export function resolveUsageContributionCosts(rows: readonly UsageContributionCostRow[], mode: UsageCostMode): UsageObservationCost[] {
    return resolveCostsWithReportedTotalScope(rows, mode,
        mode === 'auto' || mode === 'reported' ? admitUsageReportedTotalScope(rows) : undefined);
}

/** Money modes share report membership in the same admitted population. */
export function* resolveUsageContributionCostsByMode<Mode extends UsageCostMode>(rows: readonly UsageContributionCostRow[],
    modes: readonly Mode[]): Generator<readonly [Mode, UsageObservationCost[]], void, void> {
    const totals = modes.some(mode => mode === 'auto' || mode === 'reported') ? admitUsageReportedTotalScope(rows) : undefined;
    for (const mode of modes) yield [mode, resolveCostsWithReportedTotalScope(rows, mode, totals)];
}

function resolveCostsWithReportedTotalScope(rows: readonly UsageContributionCostRow[], mode: UsageCostMode,
    completeTotals: ReadonlyMap<string, ReadonlySet<string>> | undefined): UsageObservationCost[] {
    if (mode === 'estimated') return rows.map(row => {
        // A scoped money-only report is not another estimated-token population.
        if (!row.cost.reportedTotalContributionIds || row.cost.estimatedUsd !== 0) return row.cost;
        const cost: AggregatedUsageCost = { ...row.cost, [usageCostAggregationBasis]: { mode, available: true, covered: true } };
        return cost;
    });
    if (!completeTotals?.size || (mode !== 'auto' && mode !== 'reported')) return rows.map(row => row.cost);
    return rows.map(row => {
        const total = row.cost.reportedTotalId && completeTotals.get(row.cost.reportedTotalId);
        if (total && row.id && total.has(row.id)) {
            const cost: AggregatedUsageCost = { ...row.cost, [usageCostAggregationBasis]: { mode, available: true, covered: true } };
            return cost;
        }
        if (row.id && completeTotals.has(row.id)) {
            const { reportedTotalContributionIds: _scope, ...raw } = row.cost;
            const selected = resolveUsageCostBasis(raw, mode);
            const vendorOutsideReported = mode === 'reported' && raw.costSource === vendorApiEquivalentUsageCostSource;
            const cost: AggregatedUsageCost = { ...row.cost, [usageCostAggregationBasis]: { mode,
                available: selected !== null || vendorOutsideReported,
                ...(vendorOutsideReported ? { missing: 'basis_unavailable' as const } : {}),
                ...(selected ? { selected } : {}) } };
            return cost;
        }
        return row.cost;
    });
}

export function aggregateUsageContributionCosts(rows: readonly { id?: string; cost: UsageObservationCost }[], mode: UsageCostMode): AggregatedUsageCost {
    if (rows.length === 0) return { ...createEmptyUsageCost(), reportedUsd: 0, estimatedUsd: 0, invoiceUsd: 0,
        effectiveUsd: 0, selectedBasis: { mode, value: null } };
    return aggregateUsageCostPartitions(resolveUsageContributionCosts(rows, mode), mode);
}

/** Already-admitted partitions retain their selected scope; do not resolve it again. */
export function aggregateUsageCostPartitions(costs: readonly UsageObservationCost[], mode: UsageCostMode): AggregatedUsageCost {
    return aggregateResolvedUsageCosts(createEmptyUsageCost(), costs, mode);
}

/** Hosts may service I/O between already-admitted monetary operands. */
export function* aggregateUsageCostPartitionsSteps(costs: readonly UsageObservationCost[], mode: UsageCostMode,
    shouldYield: () => boolean = () => true): Generator<void, AggregatedUsageCost, void> {
    return yield* aggregateResolvedUsageCostsSteps(createEmptyUsageCost(), costs, mode, shouldYield);
}

export function addUsageCostForMode(left: UsageObservationCost, right: UsageObservationCost, mode: UsageCostMode): AggregatedUsageCost {
    return aggregateResolvedUsageCosts(left, [right], mode);
}

/** Fold admitted exact operands; materialize public numbers/provenance once per output, not per row. */
function aggregateResolvedUsageCosts(initial: UsageObservationCost, costs: readonly UsageObservationCost[], mode: UsageCostMode): AggregatedUsageCost {
    const steps = aggregateResolvedUsageCostsSteps(initial, costs, mode);
    let next = steps.next();
    while (!next.done) next = steps.next();
    return next.value;
}

/** Fold selected/API facts in witnessed order; a grouping owner may supply its complete observed total. */
export function createUsageCostPartitionAccumulator(initial: UsageObservationCost, mode: UsageCostMode,
    observedCost?: () => UsageObservationCost) {
    let hasOperands = false;
    const fields = ['reportedUsd', 'estimatedUsd', 'invoiceUsd'] as const;
    const initialState = (initial as AggregatedUsageCost)[usageCostAggregationBasis];
    const identity = !initialState && initial.costSource === 'none' && initial.apiEquivalentUsd === undefined
        && fields.every(field => initial[field] == null);
    let raw = identity ? undefined : createUsageCostAccumulator(initial);
    let api = initial.apiEquivalentUsd === undefined ? undefined : createUsageMoneyAccumulator(readUsageMoney(initial, 'apiEquivalentUsd', initial.apiEquivalentUsd));
    let pricingSource = initial.pricingSource;
    const initialSelection = identity && initial.selectedBasis === undefined
        ? createEmptyUsageSelectedCost() : selectResolvedUsageCost(initial, mode);
    const selected = foldSelectedUsageCost(mode, selectedCostOperands(initialSelection));
    // Compact operands carry the producer's selection after private report identities are removed.
    return { add(input: UsageObservationCost, admittedSelection?: UsageSelectedCostAccumulator): void {
        hasOperands = true;
        // Snapshot once before raw and selected exact arithmetic share the operand.
        const cost = { ...input };
        if (!observedCost) {
            if (raw) raw.add(cost);
            else raw = createUsageCostAccumulator(cost);
        }
        if (cost.apiEquivalentUsd !== undefined) {
            const operand = readUsageMoney(cost, 'apiEquivalentUsd', cost.apiEquivalentUsd);
            if (api) {
                api.add(operand);
                if (pricingSource !== cost.pricingSource) pricingSource = 'effective_model_prices';
            } else {
                api = createUsageMoneyAccumulator(operand);
                pricingSource = cost.pricingSource;
            }
        }
        const right = selectedCostOperands(admittedSelection ?? selectResolvedUsageCost(cost, mode));
        selected.addSelection(right);
    }, value(): AggregatedUsageCost {
        if (!hasOperands) return initial;
        const observed = observedCost ? observedCost() : raw!.value();
        const exactApi = api?.value();
        const exactSelection = selected.exactValue();
        const exactSelected = exactSelection.basis ? exactSelection.amount : undefined;
        const published = publishSelectedCost(exactSelection);
        const selectedBasis = published.selected;
        return withUsageMoney({ ...observed,
            ...(exactApi === undefined ? {} : { apiEquivalentUsd: usageMoneyToNumber(exactApi), pricingSource }),
            ...(selectedBasis ? { effectiveUsd: selectedBasis.amountUsd } : {}),
            [usageCostAggregationBasis]: { mode, available: published.available,
                ...(published.missing ? { missing: published.missing } : {}), ...(selectedBasis ? { selected: selectedBasis } : {}) } },
            { ...(exactApi === undefined ? {} : { apiEquivalentUsd: exactApi }), ...(exactSelected ? { effectiveUsd: exactSelected } : {}) });
    } };
}

function* aggregateResolvedUsageCostsSteps(initial: UsageObservationCost, costs: readonly UsageObservationCost[], mode: UsageCostMode,
    shouldYield?: () => boolean): Generator<void, AggregatedUsageCost, void> {
    if (!costs.length) return initial;
    const accumulator = createUsageCostPartitionAccumulator(initial, mode);
    for (const input of costs) {
        accumulator.add(input);
        if (shouldYield?.()) yield;
    }
    return accumulator.value();
}

export function withEffectiveUsageCost(cost: UsageObservationCost, mode: UsageCostMode): UsageObservationCost {
    const basis = resolveUsageCostBasis(cost, mode);
    const amount = basis?.amountUsd ?? resolveEffectiveUsageCostUsd(cost, mode);
    const { effectiveUsd: _previous, ...raw } = cost;
    return amount === null ? raw : withUsageMoney({ ...raw, effectiveUsd: amount },
        { effectiveUsd: basis ? readUsageMoney(basis, 'amountUsd', amount) : readUsageMoney(cost, 'effectiveUsd', amount) });
}
