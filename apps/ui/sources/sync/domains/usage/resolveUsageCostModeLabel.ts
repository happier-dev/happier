import { t } from '@/text';
import type { UsageCostMode } from '@/sync/api/account/usageAnalytics';

/** Labels for witnessed money facts; selection remains at the Protocol cost owner. */
export function usageCostKindPhrase(
    kind: string,
    appCalls = false,
    reportedForm: 'caption' | 'title' = 'caption',
): string {
    switch (kind) {
        case 'api_equivalent':
        case 'provider_reported_api_equivalent': return t('usage.board.page.kindApiEquivalent');
        case 'invoice': return t('usage.board.page.kindInvoice');
        case 'reported':
        case 'provider_reported':
            if (appCalls) return t('usage.board.page.factReportedByProvider');
            return t(reportedForm === 'title' ? 'usage.board.page.factReported' : 'usage.board.page.kindReported');
        case 'estimated':
        case 'pricing_estimate': return t('usage.board.page.kindEstimated');
        case 'unpriced': return t('usage.board.page.kindUnpriced');
        default: return t('usage.board.page.kindMixed');
    }
}

/** The short name printed by both the cost lead and the page's basis selector. */
export function usageCostBasisLabel(kind: string, appCalls: boolean): string {
    if (kind === 'api_equivalent' || kind === 'provider_reported_api_equivalent') {
        return t('usage.board.page.basisApiEquivalent');
    }
    const phrase = usageCostKindPhrase(kind, appCalls);
    return phrase.charAt(0).toUpperCase() + phrase.slice(1);
}

/**
 * The basis chip's one short word beside the money (82 #5): the page's basis selector already says the whole basis, so
 * the chip names it shortly and its Details say the rest. Sentence case; never truncated.
 */
export function usageCostBasisChipLabel(kind: string, appCalls: boolean): string {
    switch (kind) {
        case 'api_equivalent':
        case 'provider_reported_api_equivalent': return t('usage.board.page.basisApiEquivalent');
        case 'invoice': return t('usage.board.page.basisInvoice');
        case 'reported':
        case 'provider_reported': return appCalls ? t('usage.board.page.factReportedByProvider') : t('usage.reported');
        case 'estimated':
        case 'pricing_estimate': return t('usage.estimated');
        case 'unpriced': return t('usage.board.page.basisUnpriced');
        default: return t('usage.board.page.basisMixed');
    }
}

/**
 * The page's basis selector (`selectorKind`, null where none shows) already names this basis in the chip's own word,
 * as for API-equivalent money: the chip would only repeat it, so the view leaves it out (82 #5).
 */
export function usageCostBasisChipRepeatsSelector(kind: string, appCalls: boolean, selectorKind: string | null): boolean {
    return selectorKind !== null && usageCostBasisChipLabel(kind, appCalls) === usageCostBasisLabel(selectorKind, appCalls);
}

/**
 * The page's basis selector (`selectorKind`, null where none shows) already names this money's whole basis: an amount
 * in that basis is bare, because the selector says it once for the view (design clarity 1203 #9).
 */
export function usageCostBasisRepeatsSelector(kind: string, selectorKind: string | null): boolean {
    return selectorKind !== null && usageCostBasisLabel(kind, false) === usageCostBasisLabel(selectorKind, false);
}

export function resolveUsageCostModeLabel(input: Readonly<{
    availableCostModes: readonly UsageCostMode[];
    mode: UsageCostMode;
}>): string {
    if (input.availableCostModes.length === 1 && input.availableCostModes[0] === 'auto') {
        return t('usage.auto');
    }

    if (input.mode === 'reported') {
        return t('usage.reported');
    }
    if (input.mode === 'estimated') {
        return t('usage.estimated');
    }
    if (input.mode === 'api_equivalent') {
        return t('usage.board.page.factApiEquivalent');
    }
    return t('usage.auto');
}
