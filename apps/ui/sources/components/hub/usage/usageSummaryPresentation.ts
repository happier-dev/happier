import { resolveQuotaReadingExpiry } from '@/sync/domains/connectedServices/accountUsage/quotaReadingExpiry';
import type { ConnectedServiceAccountWithoutUsage, ConnectedServiceQuotaSummary } from '@/hooks/server/connectedServices/useConnectedServiceQuotaSummaries';
import type { UsageSummaryCacheV1 } from '@/sync/domains/state/warmCachePersistence';
import type { UsageAccountInput } from './usageByProvider';

export type UsageSummaryEntry = UsageSummaryCacheV1['entries'][number];

export type UsageSummary = Readonly<{
    entries: readonly UsageSummaryEntry[];
    /**
     * Every connected account for a per-provider reading (`groupUsageByProvider`): the shown
     * entries, plus, from this launch's read, the accounts still being read or with nothing to show.
     */
    accounts: readonly UsageAccountInput[];
    /** The oldest read time of the shown readings (epoch ms): Credentials' bound for every row; `null` when one is unknown. */
    asOf: number | null;
    /**
     * The newest read time among the readings shown with a meter (epoch ms), the Usage popover's header date; entries
     * that are meterless or have no read time neither date it nor blank it; `null` when no shown reading has one.
     */
    shownReadAt: number | null;
    /** When the first shown read goes stale (epoch ms), by its producer's window; `null` when none says. */
    staleAt: number | null;
    /** `live`: read in this launch; `lastKnown`: the device's saved value; `none`: nothing yet. */
    source: 'live' | 'lastKnown' | 'none';
}>;

const NOTHING: UsageSummary = Object.freeze({ entries: [], accounts: [], asOf: null, shownReadAt: null, staleAt: null, source: 'none' });

function toAccount(entry: UsageSummaryEntry, paceReading: UsageAccountInput['paceReading']): UsageAccountInput {
    return {
        key: entry.key,
        // A value saved before providers were grouped carries only its service's name.
        serviceGroupKey: entry.serviceGroupKey ?? entry.serviceLabel,
        serviceLabel: entry.serviceLabel,
        legacyServiceId: entry.legacyServiceId ?? null,
        accountLabel: entry.accountLabel ?? entry.profileLabel ?? null,
        ...(entry.profileLabel ? { profileLabel: entry.profileLabel } : {}),
        accountEmail: entry.accountEmail ?? null,
        accountId: entry.accountId ?? null,
        planLabel: entry.planLabel,
        fetchedAt: entry.fetchedAt ?? null,
        staleAt: readUsageSummaryEntryStaleAt(entry),
        state: 'ready',
        meters: entry.meters,
        ...(paceReading ? { paceReading } : {}),
    };
}

/** This launch's read as the value the device keeps, or null when nothing was read. */
export function buildUsageSummaryCache(summaries: readonly ConnectedServiceQuotaSummary[]): UsageSummaryCacheV1 | null {
    if (summaries.length === 0) return null;
    return {
        v: 1,
        entries: summaries.map((summary) => ({
            key: summary.key,
            fetchedAt: summary.fetchedAt,
            ...(summary.staleAfterMs !== undefined ? { staleAfterMs: summary.staleAfterMs } : {}),
            serviceLabel: summary.serviceLabel,
            serviceGroupKey: summary.serviceGroupKey,
            legacyServiceId: summary.legacyServiceId,
            ...(summary.accountLabel !== null ? { accountLabel: summary.accountLabel } : {}),
            accountEmail: summary.accountEmail,
            accountId: summary.accountId,
            profileLabel: summary.profileLabel,
            planLabel: summary.planLabel,
            meters: summary.meters.map((meter) => ({
                meterId: meter.meterId,
                label: meter.label,
                remainingPct: meter.remainingPct,
                resetsAt: meter.resetsAt,
                status: meter.status,
                ...(meter.reportedAmount ? { reportedAmount: meter.reportedAmount } : {}),
            })),
        })),
    };
}

/** What to show: this launch's read, else the device's saved value, plus the accounts without usage. */
export function buildUsageSummary(input: Readonly<{
    live: UsageSummaryCacheV1 | null;
    liveSummaries?: readonly ConnectedServiceQuotaSummary[];
    saved: UsageSummaryCacheV1 | null;
    accountsWithoutUsage: readonly ConnectedServiceAccountWithoutUsage[];
}>): UsageSummary {
    const shown = input.live ?? input.saved;
    const entries = shown?.entries ?? [];
    const readings = entries.filter(entry => entry.meters.length > 0);
    const readingKeys = new Set(readings.map(entry => entry.key));
    const pending = input.accountsWithoutUsage.filter(account => !readingKeys.has(account.key)).map((account): UsageAccountInput => ({
        key: account.key,
        serviceGroupKey: account.serviceGroupKey,
        serviceLabel: account.serviceLabel,
        legacyServiceId: account.legacyServiceId,
        accountLabel: account.accountLabel,
        ...(account.profileLabel ? { profileLabel: account.profileLabel } : {}),
        accountEmail: account.accountEmail,
        accountId: account.accountId,
        planLabel: null,
        fetchedAt: null,
        state: account.state,
        meters: [],
    }));
    if (!shown && pending.length === 0) return NOTHING;
    const pace = input.live && input.liveSummaries
        ? new Map(input.liveSummaries.map(summary => [summary.key, summary.paceReading])) : null;
    // Only a reading a surface shows dates it: an account that reports no usage is folded into a count, so its
    // last read (days old, perhaps) never dates the minute-old rows beside it (acceptance r227 #68).
    const pendingKeys = new Set(pending.map(account => account.key));
    return {
        entries,
        accounts: [...entries.filter(entry => !pendingKeys.has(entry.key))
            .map(entry => toAccount(entry, pace?.get(entry.key))), ...pending],
        asOf: readings.length > 0 && readings.every((entry) => entry.fetchedAt != null)
            ? Math.min(...readings.map((entry) => entry.fetchedAt!))
            : null,
        shownReadAt: readings.reduce<number | null>((newest, entry) => entry.fetchedAt == null
            ? newest : newest === null ? entry.fetchedAt : Math.max(newest, entry.fetchedAt), null),
        staleAt: resolveStaleAt(readings),
        source: input.live ? 'live' : input.saved ? 'lastKnown' : 'none',
    };
}

function readUsageSummaryEntryStaleAt(entry: UsageSummaryEntry): number | null {
    return entry.meters.length > 0 ? resolveQuotaReadingExpiry(entry.fetchedAt, entry.staleAfterMs) : null;
}

function resolveStaleAt(entries: readonly UsageSummaryEntry[]): number | null {
    let staleAt: number | null = null;
    for (const entry of entries) {
        const at = readUsageSummaryEntryStaleAt(entry);
        if (at !== null) staleAt = staleAt === null ? at : Math.min(staleAt, at);
    }
    return staleAt;
}
