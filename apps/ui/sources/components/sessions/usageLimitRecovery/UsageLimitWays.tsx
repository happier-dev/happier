import * as React from 'react';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { formatAgentLikeIdForDisplay } from '@/agents/catalog/formatAgentLikeIdForDisplay';
import { WorkWays, type WorkWay } from '@/components/sessions/stayInCharge/WorkWays';
import { SelectionTiles } from '@/components/ui/forms/SelectionTiles';
import type { WorkProjection } from '@/components/sessions/work/workProjection';
import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import { buildUsageLimitWayPictures } from './usageLimitCrew';

/** An account the ones that stand still can go on with. `leftRatio` only where the account reports it. */
export type UsageLimitOtherAccount = Readonly<{ key: string; label: string; leftRatio: number | null; staleSince: number | null }>;

function formatHeadroomPercent(leftRatio: number): string {
    return leftRatio.toLocaleString(undefined, { style: 'percent', maximumFractionDigits: 0 });
}

function formatHeadroomAsOf(staleSince: number | null): string | null {
    return staleSince === null ? null : t('settingsOverview.asOf', { time: formatAsOfTime(staleSince) });
}

/** Behind "Use another account" on the limit card: go on now with another account, or wait, each drawn in time. */
export const UsageLimitWays = React.memo(function UsageLimitWays(props: Readonly<{
    projection: WorkProjection;
    leadAgentId: string | null;
    nowMs: number;
    /** Null when the provider gives no time. */
    resetAtMs: number | null;
    /** Those every one that stands still can use; null while they are read. */
    accounts: readonly UsageLimitOtherAccount[] | null;
    /** Null: none fits all of them, so the person goes to today's account chooser. */
    onUseAccount: (key: string | null) => void;
    /** Absent where Happier can't wait here. */
    onWait?: () => void;
}>) {
    const { projection, leadAgentId, nowMs, resetAtMs } = props;
    // An account with nothing left can't go on now.
    const accounts = React.useMemo(() => props.accounts?.filter(({ leftRatio }) => leftRatio !== 0) ?? null, [props.accounts]);
    const [chosen, setChosen] = React.useState<string | null>(null);
    // The one with the most left stands first in the person's choice; they can take any other.
    const suggested = React.useMemo(() => accounts?.reduce<UsageLimitOtherAccount | null>((best, account) =>
        !best || (account.leftRatio ?? -1) > (best.leftRatio ?? -1) ? account : best, null) ?? null, [accounts]);
    const account = accounts?.find(entry => entry.key === chosen) ?? suggested;
    const pictures = React.useMemo(() => buildUsageLimitWayPictures({ projection, leadAgentId, nowMs, resetAtMs }),
        [leadAgentId, nowMs, projection, resetAtMs]);
    const ways: WorkWay[] = [{
        key: 'account', title: t('stayInCharge.anotherTitle'), picture: pictures.another, primary: true, disabled: accounts === null,
        description: account && account.leftRatio !== null
            ? [
                t('stayInCharge.headroom', { account: account.label, percent: formatHeadroomPercent(account.leftRatio) }),
                formatHeadroomAsOf(account.staleSince),
            ].filter(Boolean).join(' ')
            : t('stayInCharge.anotherBody'),
        actionLabel: account ? t('stayInCharge.useAccount', { account: account.label }) : t('session.pendingActivation.actions.chooseAccount'),
        onPress: () => props.onUseAccount(account?.key ?? null),
        choice: accounts && accounts.length > 1 ? <SelectionTiles testIdPrefix="session-usageLimit-account" density="compact" maximumColumns={1} tileGap="tight"
            accessibilityLabel={t('stayInCharge.anotherTitle')} value={account?.key ?? null} onChange={key => { if (key) setChosen(key); }}
            options={accounts.map(entry => ({ id: entry.key, title: entry.label, note: entry.leftRatio === null ? undefined
                : joinHappierFacts(formatHeadroomPercent(entry.leftRatio), formatHeadroomAsOf(entry.staleSince)) }))} /> : undefined,
    }];
    if (props.onWait) ways.push({
        key: 'wait', title: t('stayInCharge.waitTitle'), picture: pictures.wait,
        description: resetAtMs !== null
            ? new Date(resetAtMs).toDateString() === new Date(nowMs).toDateString() ? t('stayInCharge.waitAt', { time: formatMoment(resetAtMs, nowMs) }) : t('stayInCharge.waitBy')
            : t('stayInCharge.waitUnknown', { agent: leadAgentId ? formatAgentLikeIdForDisplay(leadAgentId) : t('newSession.wizardSection.agent') }),
        actionLabel: resetAtMs !== null ? t('stayInCharge.waitUntil', { time: formatMoment(resetAtMs, nowMs) }) : t('stayInCharge.waitUnknownAction'),
        onPress: props.onWait,
    });
    return <WorkWays title={t('stayInCharge.waysTitle')} testID="session-usageLimit-ways" ways={ways} />;
});
