import type { ConnectedAccountNameEntry, ConnectedAccountNamePresentation } from '@/sync/domains/connectedServices/qualifiedConnectedAccountTargetPresentation';
import type { ConnectedServiceQuotaAccountPresentation } from '@/hooks/server/connectedServices/useConnectedServiceQuotaSummaries';
import type { ConnectedAccountIdentityPresenter } from '@/hooks/ui/useConnectedAccountIdentityPrivacy';
import { t } from '@/text';
import { formatQualifiedQuotaRetryAtMs } from '@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore';
import { joinList } from '@/utils/text/joinList';

export type UsagePopoverRefresh = Readonly<{
    keys: readonly string[];
    loadingByKey?: Readonly<Record<string, boolean>>;
    refreshingByKey: Readonly<Record<string, boolean>>;
    errorsByKey: Readonly<Record<string, string | null>>;
    backoffRetryAtByKey?: Readonly<Partial<Record<string, number>>>;
    accountIdentities?: readonly ConnectedServiceQuotaAccountPresentation[];
    run(keys?: readonly string[]): Promise<void>;
}>;

/**
 * The Account's own list as the naming rule reads it. Every usage surface puts it before the rows it shows, so an account
 * without a name has the same number here as in Settings.
 */
export function usageAccountNameEntries(
    accounts: readonly ConnectedServiceQuotaAccountPresentation[],
    presentIdentity: ConnectedAccountIdentityPresenter,
): ConnectedAccountNameEntry[] {
    return accounts.map(account => ({
        key: account.key, serviceTitle: account.serviceLabel, userLabel: account.profileLabel, providerDisplayName: account.accountLabel,
        email: account.accountEmail, accountId: account.accountId, presentIdentity,
    }));
}

function summarizeFailedReads(
    refresh: UsagePopoverRefresh,
    names: ReadonlyMap<string, ConnectedAccountNamePresentation>,
    unavailableRowKeys: ReadonlySet<string>,
    identitiesHidden: boolean,
): string | null {
    const failedKeys = Object.keys(refresh.errorsByKey).filter(key => refresh.errorsByKey[key] != null);
    const count = failedKeys.length;
    if (count === 0) return null;
    if (identitiesHidden || count > 2) return t('sidebarFooter.usageRefreshFailedAccounts', { count });
    // Visible unavailable rows already show their own failure (USAGE-DESIGN-PASS-57 #21).
    const failuresWithoutRowStatus = failedKeys.filter(key => !unavailableRowKeys.has(key));
    if (failuresWithoutRowStatus.length === 0) return t('sidebarFooter.usageRefreshFailedAccounts', { count });

    // `names` covers every account, so one whose usage could not be read is still named.
    const labels = failuresWithoutRowStatus.flatMap(key => {
        const name = names.get(key);
        return name ? [name.inlineLabel ?? name.primaryLabel] : [];
    });
    return t('sidebarFooter.usageRefreshFailedAccounts', {
        count,
        ...(labels.length === failuresWithoutRowStatus.length ? { accounts: joinList(labels) } : {}),
    });
}

function presentFailedReads(
    refresh: UsagePopoverRefresh,
    names: ReadonlyMap<string, ConnectedAccountNamePresentation>,
    unavailableRowKeys: ReadonlySet<string>,
    identitiesHidden: boolean,
): string | null {
    const error = summarizeFailedReads(refresh, names, unavailableRowKeys, identitiesHidden);
    if (error === null || !refresh.backoffRetryAtByKey) return error;
    // The widened Refresh acts on all accounts, so its guidance uses the last active deadline.
    let retryAtMs = 0;
    for (const deadline of Object.values(refresh.backoffRetryAtByKey)) {
        if (deadline !== undefined && deadline > retryAtMs) retryAtMs = deadline;
    }
    return retryAtMs > 0 ? t('connectedServices.errors.quotaRefreshRetryAt', {
        error,
        time: formatQualifiedQuotaRetryAtMs(retryAtMs),
    }) : error;
}

/** The rail and widened Session share one presentation. A scoped Session has one account. */
export function summarizeUsagePopoverRefresh(input: Readonly<{
    refresh?: UsagePopoverRefresh;
    /** Undefined widens to all accounts. Null is a Session without a connected account. */
    accountKey?: string | null;
    names: ReadonlyMap<string, ConnectedAccountNamePresentation>;
    unavailableRowKeys: ReadonlySet<string>;
    identitiesHidden: boolean;
}>): Readonly<{ keys: readonly string[]; refreshing: boolean; error: string | null }> {
    const { refresh, accountKey } = input;
    if (!refresh) return { keys: [], refreshing: false, error: null };
    const keys = accountKey === undefined ? refresh.keys : refresh.keys.filter(key => key === accountKey);
    return {
        keys,
        refreshing: keys.some(key => refresh.refreshingByKey[key] === true || refresh.loadingByKey?.[key] === true),
        error: accountKey === undefined
            ? presentFailedReads(refresh, input.names, input.unavailableRowKeys, input.identitiesHidden)
            : accountKey === null ? null : refresh.errorsByKey[accountKey] ?? null,
    };
}
