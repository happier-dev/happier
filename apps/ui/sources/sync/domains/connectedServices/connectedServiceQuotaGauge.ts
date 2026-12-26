import type {
    ConnectedServiceQuotaMeterV1,
    ConnectedServiceQuotaLimitSelectionV1,
    ConnectedServiceQuotaRecoveryCreditsV1,
    ConnectedServiceQuotaSnapshotV1} from '@happier-dev/protocol/connect/connected-service-schemas';
import type {
    SessionRuntimeIssueV1,
} from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { QualifiedConnectedAccountQuotaSnapshotV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { isConnectedServiceQuotaObservationFresh } from '@happier-dev/protocol/connect/quotaObservationTime';
import type { ProviderAccountUsagePaceReading } from '@happier-dev/protocol/connect/deriveProviderAccountUsagePace';
import { readBuiltInLegacyConnectedAccountServiceKeyIngress, readBuiltInLegacyConnectedServiceIdForQualifiedService } from '@happier-dev/protocol/connect/connected-service-bindings';
import { readConnectedServiceLimitCategoryV1 } from '@happier-dev/protocol/connect/connected-service-limit-category';
import { isConnectedServiceQuotaMeterApplicableToModel } from '@happier-dev/protocol/connect/connectedServiceQuotaLimitSelection';
import { resolveConnectedServiceQuotaMeterLabel } from '@happier-dev/protocol/connect/connectedServiceQuotaMeterLabel';

import { getAgentCore, resolveAgentIdFromFlavor } from '@happier-dev/agents';
import { clampQuotaPct, deriveQuotaMeterValues, selectLeastRemainingQuotaMeter as selectLeastRemainingQuota } from './deriveQuotaUtilizationPct';
import { isConnectedServiceQuotaMeterPercentRankable, selectComparableConnectedServiceQuotaMeters, readConnectedServiceQuotaMeterLimitCategory } from '@happier-dev/protocol/connect/connectedServiceComparableQuota';
import {
    resolveQuotaTone,
} from './resolveQuotaTone';
import type { ConnectedAccountIdentityPresenter } from './maskAccountEmail';
import { formatResetCountdown } from './formatResetCountdown';
import { isConnectedServiceQuotaMeterVisible } from './connectedServiceQuotaMeterVisibility';
import { presentConnectedServiceQuotaReportedAmount, type ConnectedServiceQuotaReportedAmount } from './accountUsage/presentProviderConnectionUsage';

import { resolveQuotaGaugeWindowModes, type ConnectedServiceQuotaGaugeWindowMode } from './quotaGaugeWindows';
import { projectConnectedServiceQuotaSnapshotForLimitSelection } from './projectConnectedServiceQuotaSnapshotForLimitSelection';
import { readQuotaResetOffers } from './connectedServiceQuotaResetOffers';
import { readConnectedServiceQuotaObservation } from './presentConnectedServiceQuotaFreshness';
import { resolveConnectedServiceUsageModelFamily } from './connectedServiceRegistry';
export type { ConnectedServiceQuotaGaugeWindowMode } from './quotaGaugeWindows';
export { isConnectedServiceQuotaMeterPercentRankable, selectComparableConnectedServiceQuotaMeters } from '@happier-dev/protocol/connect/connectedServiceComparableQuota';

export type ConnectedServiceQuotaGaugeTone = 'neutral' | 'warning' | 'critical';

type ConnectedServiceQuotaGaugeWindow = 'session' | 'daily' | 'weekly';

/** One composer ring. Its number is the remaining percent, like the main gauge. */
export type ConnectedServiceQuotaGaugeRing = Readonly<{
    meterId: string;
    label: string;
    usedPct: number;
    ringValueLabel: string;
    /** Remaining-first value text, e.g. "18% left". */
    valueLabel: string;
    tone: ConnectedServiceQuotaGaugeTone;
}>;

export type ConnectedServiceQuotaRecoveryCreditSummary = Readonly<{
    availableCount: number;
    nextExpiresAtMs: number | null;
    providerCreditId: string | null;
}>;

export type ConnectedServiceQuotaGaugeMeterRow = Readonly<{
    meterId: string;
    label: string;
    remainingPct: number | null;
    usedPct: number | null;
    detailRightSemantics: 'remaining';
    detailRightLabel: string;
    usedLimitSemantics: 'used' | null;
    usedLimitLabel: string | null;
    resetLabel: string | null;
    /** When the window resets (epoch ms), when the provider reports it. */
    resetsAt: number | null;
    tone: ConnectedServiceQuotaGaugeTone;
    reportedAmount?: ConnectedServiceQuotaReportedAmount;
    status?: ConnectedServiceQuotaMeterV1['status'];
}>;

export type ConnectedServiceQuotaGaugeLabelFormatter = Readonly<{
    remaining: (params: Readonly<{ percent: string }>) => string;
    remainingWithReset: (params: Readonly<{ percent: string; reset: string }>) => string;
    used: (params: Readonly<{ used: string; limit: string }>) => string;
    durationNow: () => string;
    durationOutdated: () => string;
    durationDaysHours: (params: Readonly<{ days: number; hours: number }>) => string;
    durationHoursMinutes: (params: Readonly<{ hours: number; minutes: number }>) => string;
    durationHours: (params: Readonly<{ hours: number }>) => string;
    durationMinutes: (params: Readonly<{ minutes: number }>) => string;
}>;

export type ConnectedServiceQuotaGaugeViewModel = Readonly<{
    /** Legacy service identity when the snapshot carried one; null for qualified (V4) snapshots. */
    serviceId: string | null;
    providerDisplayName: string | null;
    activeAccountDisplayLabel: string | null;
    remainingPct: number;
    usedPct: number;
    primaryValueSemantics: 'remaining';
    valueLabel: string;
    ringValueLabel: string;
    badgeLabel: string;
    /** The independently selected headline window ("Number" setting), even when its ring is not drawn. */
    ringValueWindowLabel: string;
    /** That window's remaining value as written beside the ring ("60% left"). */
    ringValueText: string;
    scopePrefix: string | null;
    detailRightLabel: string;
    usedLimitLabel: string | null;
    resetLabel: string | null;
    /** Tone of the center number's window. */
    tone: ConnectedServiceQuotaGaugeTone;
    isStale: boolean;
    /** When the shown observation was read, once its provider lifetime expires. */
    expiredAsOf?: number;
    effectiveMeter: ConnectedServiceQuotaMeterV1;
    allMeterRows: readonly ConnectedServiceQuotaGaugeMeterRow[];
    paceReading?: ProviderAccountUsagePaceReading;
    /** Global windows followed by reliable favorites of the active account. */
    usageRings: readonly ConnectedServiceQuotaGaugeRing[];
    recoveryCreditSummary: ConnectedServiceQuotaRecoveryCreditSummary | null;
}>;

// Tone boundaries come from the single canonical owner (`resolveQuotaTone`); the
// gauge maps them onto its own `neutral | warning | critical` vocabulary below.
const RUNTIME_ISSUE_QUOTA_PROJECTION_STALE_AFTER_MS = 30_000;
const RUNTIME_ISSUE_NATIVE_PROFILE_ID = 'native';
const RUNTIME_ISSUE_PROJECTION_PROFILE_ID = 'runtime';

function meterNameTokens(meter: Pick<ConnectedServiceQuotaMeterV1, 'meterId' | 'label'>): ReadonlySet<string> {
    return new Set(`${meter.meterId} ${meter.label}`.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The usage window a meter measures: from its reported duration when present (Codex), otherwise
 * from its name (Claude `five_hour` / `seven_day_*`). Weekly names are checked before daily ones
 * because `seven_day` also carries a `day` token.
 */
function resolveConnectedServiceQuotaMeterWindow(
    meter: Pick<ConnectedServiceQuotaMeterV1, 'meterId' | 'label' | 'windowDurationMs'>,
): ConnectedServiceQuotaGaugeWindow | null {
    const durationMs = meter.windowDurationMs;
    if (typeof durationMs === 'number' && durationMs > 0) {
        if (durationMs < DAY_MS) return 'session';
        if (durationMs < 2 * DAY_MS) return 'daily';
        if (durationMs < 8 * DAY_MS) return 'weekly';
        return null;
    }
    const tokens = meterNameTokens(meter);
    if (tokens.has('weekly') || tokens.has('week') || tokens.has('seven')) return 'weekly';
    if (tokens.has('daily') || tokens.has('day')) return 'daily';
    if (tokens.has('session') || tokens.has('hour') || tokens.has('5h')) return 'session';
    return null;
}

export function resolveConnectedServiceQuotaMeterScopePrefix(
    meter: Pick<ConnectedServiceQuotaMeterV1, 'meterId' | 'label' | 'windowDurationMs'>,
): string | null {
    const window = resolveConnectedServiceQuotaMeterWindow(meter);
    if (window === 'daily') return 'd.';
    if (window === 'weekly') return 'w.';
    return null;
}

/**
 * Window length used to nest concentric rings, longer periods outside. A reported
 * duration wins; a named family stands in for its upper bound; unknown periods stay outermost.
 */
function quotaWindowNestingDurationMs(meter: ConnectedServiceQuotaMeterV1): number {
    if (typeof meter.windowDurationMs === 'number' && meter.windowDurationMs > 0) return meter.windowDurationMs;
    const window = resolveConnectedServiceQuotaMeterWindow(meter);
    return window === 'session' ? DAY_MS : window === 'daily' ? 2 * DAY_MS : window === 'weekly' ? 8 * DAY_MS : Number.MAX_SAFE_INTEGER;
}

/** The candidate with the least remaining included quota; meters without a measurable percentage are skipped. */
function selectLeastRemainingQuotaMeter(
    candidates: readonly ConnectedServiceQuotaMeterV1[],
): { meter: ConnectedServiceQuotaMeterV1; remainingPct: number } | null {
    return selectLeastRemainingQuota(candidates, meter => deriveQuotaMeterValues(meter).remainingPct);
}

function meterMatchesWindowMode(
    meter: ConnectedServiceQuotaMeterV1,
    windowMode: ConnectedServiceQuotaGaugeWindowMode,
): boolean {
    if (windowMode === 'most_constrained') return true;
    if (windowMode === 'daily' || windowMode === 'weekly' || windowMode === 'session') {
        return resolveConnectedServiceQuotaMeterWindow(meter) === windowMode;
    }
    return meterNameTokens(meter).has(windowMode) || meter.meterId.toLowerCase() === windowMode;
}

function formatNumber(value: number): string {
    return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(1)));
}

export function summarizeConnectedServiceQuotaRecoveryCredits(
    recoveryCredits: ConnectedServiceQuotaRecoveryCreditsV1 | null | undefined,
    nowMs: number,
): ConnectedServiceQuotaRecoveryCreditSummary | null {
    if (!recoveryCredits) return null;

    const offers = readQuotaResetOffers(recoveryCredits, nowMs);
    if (offers.availableCount === 0) return null;
    let nextExpiresAtMs: number | null = null;
    for (const { expiresAtMs } of offers.eligible) {
        if (typeof expiresAtMs === 'number' && Number.isFinite(expiresAtMs)) {
            nextExpiresAtMs = nextExpiresAtMs === null ? expiresAtMs : Math.min(nextExpiresAtMs, expiresAtMs);
        }
    }
    return { availableCount: offers.availableCount, nextExpiresAtMs, providerCreditId: offers.identified[0]?.id ?? null };
}

/**
 * A Session whose current failure is classified as something other than usage keeps its gauge quiet:
 * a red "0% left" beside a credential or configuration failure points at the wrong cause. The
 * failure's owner classifies it (`usage` from the usage-limit recovery owner, `other` from the
 * delivery-state presenter); the gauge only applies the answer.
 */
export function quietQuotaGaugeForSessionFailure(
    viewModel: ConnectedServiceQuotaGaugeViewModel,
    failure: 'usage' | 'other' | null,
): ConnectedServiceQuotaGaugeViewModel {
    if (failure !== 'other') return viewModel;
    if (viewModel.tone === 'neutral' && viewModel.usageRings.every((ring) => ring.tone === 'neutral')) return viewModel;
    return {
        ...viewModel,
        tone: 'neutral',
        usageRings: viewModel.usageRings.map((ring) => ring.tone === 'neutral' ? ring : { ...ring, tone: 'neutral' }),
    };
}

/** The gauge's vocabulary for the one quota tone owner's answer; a healthy gauge stays quiet. */
function resolveTone(remainingPct: number | null): ConnectedServiceQuotaGaugeTone {
    const tone = resolveQuotaTone(remainingPct);
    if (tone === 'danger') return 'critical';
    if (tone === 'warning') return 'warning';
    return 'neutral';
}

function buildMeterRow(
    meter: ConnectedServiceQuotaMeterV1,
    nowMs: number,
    formatter: ConnectedServiceQuotaGaugeLabelFormatter,
): ConnectedServiceQuotaGaugeMeterRow | null {
    const { usedPct, remainingPct, used, limit } = deriveQuotaMeterValues(meter);
    const remainingLabel = remainingPct === null ? '—' : `${Math.round(remainingPct)}%`;
    const resetLabel = formatResetCountdown(nowMs, meter.resetAtMs ?? meter.resetsAt, formatter);
    const reportedAmount = presentConnectedServiceQuotaReportedAmount(meter);
    return {
        meterId: meter.meterId,
        label: resolveConnectedServiceQuotaMeterLabel(meter.meterId, meter.label),
        remainingPct,
        usedPct,
        detailRightSemantics: 'remaining',
        detailRightLabel: resetLabel
            ? formatter.remainingWithReset({ percent: remainingLabel, reset: resetLabel })
            : formatter.remaining({ percent: remainingLabel }),
        usedLimitSemantics: typeof used === 'number' && typeof limit === 'number'
            ? 'used'
            : null,
        usedLimitLabel: typeof used === 'number' && typeof limit === 'number'
            ? formatter.used({ used: formatNumber(used), limit: formatNumber(limit) })
            : null,
        resetLabel,
        resetsAt: meter.resetAtMs ?? meter.resetsAt ?? null,
        tone: resolveTone(remainingPct),
        ...(reportedAmount === undefined ? {} : { reportedAmount }),
        ...(meter.status === 'estimated' ? { status: meter.status } : {}),
    };
}

/**
 * Both quota snapshot shapes share one gauge. Qualified refs and retained scalar
 * service ids select the same declaration for model-family classification.
 *
 * Accepting that identity as OPTIONAL lets the qualified (V4) snapshot — declared
 * as `ConnectedServiceQuotaSnapshotV1.omit({ serviceId, profileId }).extend({ ref })`
 * — flow through this one gauge owner instead of forking a parallel one.
 */
export type ConnectedServiceQuotaGaugeSnapshotInput =
    Omit<ConnectedServiceQuotaSnapshotV1, 'serviceId' | 'profileId'>
    & Partial<Pick<ConnectedServiceQuotaSnapshotV1, 'profileId'>>
    & Readonly<{ serviceId?: string }>
    & Partial<Pick<QualifiedConnectedAccountQuotaSnapshotV4, 'ref'>>;

export function computeConnectedServiceQuotaGaugeViewModel(_params: Readonly<{
    snapshot: ConnectedServiceQuotaGaugeSnapshotInput | null;
    /** Freshness already decided by the provider account read, when available. */
    isStale?: boolean;
    activeModelId?: string | null;
    windowMode: ConnectedServiceQuotaGaugeWindowMode;
    windowModes?: readonly ConnectedServiceQuotaGaugeWindowMode[] | null;
    /** Independent preference for the remaining percentage printed in the rings. */
    numberWindowMode?: ConnectedServiceQuotaGaugeWindowMode;
    /** Extra favorites from the account currently used by the session. */
    additionalMeterIds?: readonly string[];
    /** Null means the bound Pool policy has not loaded yet. */
    quotaLimitSelection?: ConnectedServiceQuotaLimitSelectionV1 | null;
    nowMs: number;
    formatter: ConnectedServiceQuotaGaugeLabelFormatter;
    providerDisplayName?: string | null;
    activeAccountDisplayLabel?: string | null;
    presentIdentity?: ConnectedAccountIdentityPresenter;
}>): ConnectedServiceQuotaGaugeViewModel | null {
    if (_params.quotaLimitSelection === null) return null;
    const selectedSnapshot = projectConnectedServiceQuotaSnapshotForLimitSelection(_params.snapshot, _params.quotaLimitSelection);
    if (!selectedSnapshot) return null;
    // Account windows remain account facts. A model reading is eligible only for its exact active
    // identity, a model-family window only for its declared families.
    const activeModelId = _params.activeModelId?.trim() || null;
    const activeModel = {
        modelId: activeModelId,
        modelFamily: resolveConnectedServiceUsageModelFamily(selectedSnapshot.ref?.service ?? selectedSnapshot.serviceId, activeModelId),
    };
    const snapshot = _params.activeModelId === undefined ? selectedSnapshot : {
        ...selectedSnapshot,
        meters: selectedSnapshot.meters.filter(meter => isConnectedServiceQuotaMeterApplicableToModel(meter, activeModel)),
    };
    const params = { ..._params, snapshot };

    const rankableMeters = selectComparableConnectedServiceQuotaMeters(params.snapshot.meters);
    const allMeterRows = rankableMeters
        .map((meter) => buildMeterRow(meter, params.nowMs, params.formatter))
        .filter((row): row is ConnectedServiceQuotaGaugeMeterRow => row !== null);
    if (allMeterRows.length === 0) return null;

    const windowModes = resolveQuotaGaugeWindowModes(params.windowModes, params.windowMode);
    const selectedMeters = windowModes.flatMap((mode) => {
        const matching = rankableMeters.filter((meter) => meterMatchesWindowMode(meter, mode));
        // Preserve the predecessor single-window fallback; explicit multi-selections omit missing windows.
        const selected = selectLeastRemainingQuotaMeter(matching.length || params.windowModes?.length ? matching : rankableMeters);
        return selected ? [selected] : [];
    });
    // Favorites append to global windows after Pool filtering; dedupe shared meters.
    for (const meterId of params.additionalMeterIds ?? []) {
        if (selectedMeters.some(({ meter }) => meter.meterId === meterId)) continue;
        const meter = params.snapshot.meters.find((candidate) => candidate.meterId === meterId
            && isConnectedServiceQuotaMeterPercentRankable(candidate));
        const row = meter ? buildMeterRow(meter, params.nowMs, params.formatter) : null;
        if (meter && row?.usedPct !== null && row?.remainingPct != null) {
            selectedMeters.push({ meter, remainingPct: row.remainingPct });
        }
    }
    const effectiveMeter = selectedMeters[0]?.meter;
    const effectiveRemainingPct = selectedMeters[0]?.remainingPct;
    if (!effectiveMeter || effectiveRemainingPct === undefined) return null;

    const selectedRow = buildMeterRow(effectiveMeter, params.nowMs, params.formatter);
    if (!selectedRow || selectedRow.usedPct === null) return null;

    const snapshotMeters = params.snapshot.meters;
    const displayedMeterRows = [...new Set(selectedMeters.map(({ meter }) => meter.meterId))].flatMap((meterId) => {
        // Every selected window shares the numeric reliability gate.
        const meter = snapshotMeters.find((candidate) => candidate.meterId === meterId
            && isConnectedServiceQuotaMeterPercentRankable(candidate));
        const row = meter ? buildMeterRow(meter, params.nowMs, params.formatter) : null;
        return meter && row && row.usedPct !== null && row.remainingPct !== null
            ? [{ meter, row: { ...row, usedPct: row.usedPct, remainingPct: row.remainingPct } }] : [];
    });
    // Details retain useful usage/rate windows in the Pool-selected snapshot.
    // The comparable numeric family alone selects the main composer ring.
    for (const meter of snapshotMeters) {
        const category = readConnectedServiceQuotaMeterLimitCategory(meter);
        if ((category && !['usage_limit', 'rate_limit'].includes(category))
            || allMeterRows.some((existing) => existing.meterId === meter.meterId)) continue;
        const row = buildMeterRow(meter, params.nowMs, params.formatter);
        if (row && isConnectedServiceQuotaMeterVisible(meter, params.nowMs, params.additionalMeterIds)) allMeterRows.push(row);
    }

    const selectedWindowPrefix = windowModes[0] === 'most_constrained'
        ? null
        : resolveConnectedServiceQuotaMeterScopePrefix(effectiveMeter);
    const roundedRemaining = Math.round(effectiveRemainingPct);
    // The center number follows its own window; "most constrained" and an unreported
    // window use the lowest drawn ring, so the default never names an undrawn limit.
    // Drawn favorites join the explicit candidates because they may sit outside the comparable unit group.
    const numberWindowMode = params.numberWindowMode;
    const drawnMeters = selectedMeters.map(({ meter }) => meter);
    const center = !numberWindowMode
        ? selectedMeters[0]
        : (numberWindowMode === 'most_constrained' ? null : selectLeastRemainingQuotaMeter(
            [...rankableMeters, ...drawnMeters].filter((meter) => meterMatchesWindowMode(meter, numberWindowMode)),
        )) ?? selectLeastRemainingQuotaMeter(drawnMeters) ?? selectedMeters[0];
    const centerRow = (center.meter === effectiveMeter ? selectedRow : buildMeterRow(center.meter, params.nowMs, params.formatter)) ?? selectedRow;
    const centerRemaining = Math.round(center.remainingPct);
    const remainingValueLabel = params.formatter.remaining({ percent: `${roundedRemaining}%` });
    const { observedAtMs } = readConnectedServiceQuotaObservation(params.snapshot);
    const isStale = params.isStale ?? (observedAtMs !== null && !isConnectedServiceQuotaObservationFresh({
        observedAtMs, maxAgeMs: params.snapshot.staleAfterMs, nowMs: params.nowMs,
    }));
    return {
        serviceId: params.snapshot.serviceId ?? null,
        providerDisplayName: params.providerDisplayName ?? null,
        activeAccountDisplayLabel: params.activeAccountDisplayLabel ?? (params.presentIdentity
            ? params.presentIdentity({ label: params.snapshot.accountLabel, labelKind: 'providerName' }).label
            : params.snapshot.accountLabel ?? null),
        remainingPct: effectiveRemainingPct,
        usedPct: selectedRow.usedPct,
        primaryValueSemantics: 'remaining',
        valueLabel: remainingValueLabel,
        ringValueLabel: String(centerRemaining),
        ringValueWindowLabel: centerRow.label,
        ringValueText: params.formatter.remaining({ percent: `${centerRemaining}%` }),
        badgeLabel: selectedWindowPrefix ? `${selectedWindowPrefix} ${remainingValueLabel}` : remainingValueLabel,
        scopePrefix: selectedWindowPrefix,
        detailRightLabel: selectedRow.detailRightLabel,
        usedLimitLabel: selectedRow.usedLimitLabel,
        resetLabel: selectedRow.resetLabel,
        tone: centerRow.tone,
        isStale,
        ...(isStale ? { expiredAsOf: params.snapshot.fetchedAt } : {}),
        effectiveMeter: effectiveMeter.label === selectedRow.label
            ? effectiveMeter
            : { ...effectiveMeter, label: selectedRow.label },
        allMeterRows,
        usageRings: displayedMeterRows.sort((a, b) => quotaWindowNestingDurationMs(b.meter) - quotaWindowNestingDurationMs(a.meter)).map(({ row }) => {
            const ringRemaining = Math.round(row.remainingPct);
            return {
                meterId: row.meterId,
                label: row.label,
                usedPct: row.usedPct,
                ringValueLabel: String(ringRemaining),
                valueLabel: params.formatter.remaining({ percent: `${ringRemaining}%` }),
                tone: row.tone,
            };
        }),
        recoveryCreditSummary: summarizeConnectedServiceQuotaRecoveryCredits(params.snapshot.recoveryCredits, params.nowMs),
    };
}

/**
 * The released scalar quota identity behind a runtime-issue service reference.
 *
 * Runtime issues carry canonical qualified Connected Account service keys (the
 * ingress upgrades released bare ids), while `ConnectedServiceQuotaSnapshotV1`
 * is a released scalar union. Translate through the provenance-named Protocol
 * mapping and return `null` for a novel external service that has no released
 * scalar member — never emit a qualified key as a scalar snapshot identity.
 */
function readReleasedQuotaServiceId(
    serviceId: string | undefined,
): ConnectedServiceQuotaSnapshotV1['serviceId'] | null {
    if (!serviceId) return null;
    const qualifiedKey = readBuiltInLegacyConnectedAccountServiceKeyIngress(serviceId);
    const service = qualifiedKey ? parseQualifiedPluginContributionKey(qualifiedKey) : null;
    return service ? readBuiltInLegacyConnectedServiceIdForQualifiedService(service) : null;
}

function resolveRuntimeIssueQuotaServiceId(issue: SessionRuntimeIssueV1): ConnectedServiceQuotaSnapshotV1['serviceId'] | null {
    // A present reference names the exact service. Without a released scalar
    // identity this corridor cannot represent it, and substituting the Agent's
    // default service would credit the wrong account (fail closed).
    const refServiceId = issue.usageLimit?.quotaSnapshotRef?.serviceId;
    if (refServiceId) return readReleasedQuotaServiceId(refServiceId);
    const connectedServiceId = issue.usageLimit?.connectedService?.serviceId;
    if (connectedServiceId) return readReleasedQuotaServiceId(connectedServiceId);

    const agentId = resolveAgentIdFromFlavor(issue.agentId);
    if (!agentId) return null;
    return readReleasedQuotaServiceId(getAgentCore(agentId).connectedServices?.supportedServiceIds[0]);
}

function resolveRuntimeIssueQuotaProfileId(issue: SessionRuntimeIssueV1): string {
    const profileId = issue.usageLimit?.quotaSnapshotRef?.profileId?.trim();
    if (profileId) return profileId;
    const connectedProfileId = issue.usageLimit?.connectedService?.profileId?.trim();
    if (connectedProfileId) return connectedProfileId;
    const connectedGroupId = issue.usageLimit?.connectedService?.groupId?.trim();
    if (connectedGroupId) return connectedGroupId;
    return issue.usageLimit?.quotaSnapshotRef || issue.usageLimit?.connectedService
        ? RUNTIME_ISSUE_PROJECTION_PROFILE_ID
        : RUNTIME_ISSUE_NATIVE_PROFILE_ID;
}

export function deriveConnectedServiceQuotaSnapshotFromRuntimeIssue(
    issue: SessionRuntimeIssueV1 | null | undefined,
): ConnectedServiceQuotaSnapshotV1 | null {
    const usageLimit = issue?.usageLimit;
    if (!usageLimit) return null;
    const runtimeLimitCategory = readConnectedServiceLimitCategoryV1(usageLimit.limitCategory);
    if (runtimeLimitCategory && !['usage_limit', 'rate_limit'].includes(runtimeLimitCategory)) return null;

    const serviceId = resolveRuntimeIssueQuotaServiceId(issue);
    if (!serviceId) return null;

    const windows = usageLimit.allWindows && usageLimit.allWindows.length > 0
        ? usageLimit.allWindows
        : usageLimit.effectiveMeterId && typeof usageLimit.effectiveRemainingPct === 'number'
            ? [{
                meterId: usageLimit.effectiveMeterId,
                scope: usageLimit.effectiveMeterId,
                remainingPct: usageLimit.effectiveRemainingPct,
                resetAtMs: usageLimit.resetAtMs ?? undefined,
                status: 'ok',
            }]
            : typeof usageLimit.utilization === 'number' && Number.isFinite(usageLimit.utilization)
                ? [{
                    meterId: usageLimit.providerLimitId ?? usageLimit.effectiveMeterId ?? 'usage_limit',
                    scope: usageLimit.providerLimitId ?? usageLimit.effectiveMeterId ?? usageLimit.quotaScope,
                    remainingPct: clampQuotaPct(100 - usageLimit.utilization),
                    resetAtMs: usageLimit.resetAtMs ?? undefined,
                    status: 'ok',
                }]
            : [];
    const meters: ConnectedServiceQuotaMeterV1[] = windows
        .map((window): ConnectedServiceQuotaMeterV1 | null => {
            if (typeof window.remainingPct !== 'number' || !Number.isFinite(window.remainingPct)) return null;
            const remainingPct = clampQuotaPct(window.remainingPct);
            return {
                meterId: window.meterId,
                label: window.scope ?? window.meterId,
                used: null,
                limit: null,
                remainingPct,
                resetAtMs: typeof window.resetAtMs === 'number' ? window.resetAtMs : null,
                unit: 'unknown',
                utilizationPct: clampQuotaPct(100 - remainingPct),
                resetsAt: typeof window.resetAtMs === 'number' ? window.resetAtMs : null,
                status: window.status === 'ok' || window.status === undefined ? 'ok' : 'unavailable',
                confidence: 'exact',
                details: {
                    limitCategory: runtimeLimitCategory ?? 'usage_limit',
                },
            };
        })
        .filter((meter): meter is ConnectedServiceQuotaMeterV1 => meter !== null);

    if (meters.length === 0) return null;

    const providerId = issue.agentId?.trim() || null;
    const evidence = usageLimit.providerLimitId
        ? {
            kind: 'runtime_usage_limit',
            observedAtMs: issue.occurredAt,
            providerLimitId: usageLimit.providerLimitId,
        }
        : {
            kind: 'runtime_usage_limit',
            observedAtMs: issue.occurredAt,
        };

    return {
        v: 1,
        serviceId,
        profileId: resolveRuntimeIssueQuotaProfileId(issue),
        fetchedAt: usageLimit.quotaSnapshotRef?.fetchedAtMs ?? issue.occurredAt,
        staleAfterMs: RUNTIME_ISSUE_QUOTA_PROJECTION_STALE_AFTER_MS,
        planLabel: usageLimit.planType ?? null,
        accountLabel: null,
        ...(providerId ? { providerId } : {}),
        source: 'runtime_event',
        confidence: 'exact',
        evidence,
        meters,
    };
}

function snapshotsIdentifySameQuotaProfile(
    left: ConnectedServiceQuotaSnapshotV1,
    right: ConnectedServiceQuotaSnapshotV1,
): boolean {
    return left.serviceId === right.serviceId && left.profileId === right.profileId;
}

function withRecoveryCredits(
    snapshot: ConnectedServiceQuotaSnapshotV1,
    recoveryCredits: ConnectedServiceQuotaRecoveryCreditsV1 | null | undefined,
): ConnectedServiceQuotaSnapshotV1 {
    if (!recoveryCredits || snapshot.recoveryCredits) return snapshot;
    return { ...snapshot, recoveryCredits };
}

function quotaSnapshotFetchedAtMs(snapshot: ConnectedServiceQuotaSnapshotV1): number {
    return snapshot.fetchedAtMs ?? snapshot.fetchedAt;
}

export function selectConnectedServiceSessionProviderUsageSnapshot(params: Readonly<{
    connectedServiceSnapshot: ConnectedServiceQuotaSnapshotV1 | null;
    recoveryCredits?: ConnectedServiceQuotaRecoveryCreditsV1 | null;
    runtimeIssue: SessionRuntimeIssueV1 | null | undefined;
}>): ConnectedServiceQuotaSnapshotV1 | null {
    const runtimeIssueQuotaSnapshot = deriveConnectedServiceQuotaSnapshotFromRuntimeIssue(params.runtimeIssue);
    if (!runtimeIssueQuotaSnapshot) return params.connectedServiceSnapshot;
    const connectedSnapshot = params.connectedServiceSnapshot;
    const runtimeProfileId = (params.runtimeIssue?.usageLimit?.quotaSnapshotRef
        ?? params.runtimeIssue?.usageLimit?.connectedService)?.profileId?.trim();
    // Runtime issues can outlive a credential change. Compare timestamps only within the same login.
    if (connectedSnapshot && (
        !runtimeProfileId
        || runtimeIssueQuotaSnapshot.profileId !== runtimeProfileId
        || !snapshotsIdentifySameQuotaProfile(runtimeIssueQuotaSnapshot, connectedSnapshot)
        || quotaSnapshotFetchedAtMs(runtimeIssueQuotaSnapshot) < quotaSnapshotFetchedAtMs(connectedSnapshot)
    )) {
        return connectedSnapshot;
    }
    const recoveryCredits = connectedSnapshot ? connectedSnapshot.recoveryCredits : params.recoveryCredits;
    return withRecoveryCredits(runtimeIssueQuotaSnapshot, recoveryCredits);
}
