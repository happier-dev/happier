import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FactStrip, type FactStripFact } from '@/components/ui/lists/FactStrip';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useDeviceType } from '@/utils/platform/responsive';
import { getPreferredLanguage, t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import { fetchHomeEconomicsOverview } from '@/sync/api/home/apiHomeEconomics';

import { HomeEconomicsPeriodNotice, HomeEconomicsReadNotice } from './HomeEconomicsReadNotice';
import { buildHomeEconomicsStatement } from './homeEconomicsStatement';
import { useHomeEconomicsCalendar } from './useHomeEconomicsCalendar';
import { useHomeEconomicsRead } from './useHomeEconomicsRead';

/** The statement facts the console Overview leads with; the rest of the statement stays on Economics. */
const GLANCE_FACTS = ['net-revenue', 'operating-profit'] as const;

/**
 * The console Overview's look at this month's money (lab `aeConsole-O`): net revenue, paying accounts and operating
 * profit from the one Economics read, with the way into Economics. It reads only for an owner of a Home that sells plans
 * and says nothing when that Home keeps no economics; Economics handles cold read failures, and the glance marks a failed refresh beside retained figures.
 */
export function HomeEconomicsGlance(props: Readonly<{ context: HomeAdministrationContext; onOpen: () => void }>) {
    const { context } = props;
    const phone = useDeviceType() === 'phone';
    const { months, presented, refresh } = useHomeEconomicsCalendar();
    const month = months[0]!;
    const enabled = context.projection.capabilities.manageHomeSettings;
    const overview = useHomeEconomicsRead(context.scope, month, enabled && presented, fetchHomeEconomicsOverview, { refreshCalendar: refresh });
    const { read } = overview;
    if (!enabled || (read !== null && read.kind !== 'ready')) return null;
    const statement = read?.kind === 'ready' ? buildHomeEconomicsStatement(read.period) : null;
    const pending = ' ';
    const paying = read?.kind === 'ready' ? read.period.accountsWithPositiveRevenue : undefined;
    const statementFact = (key: (typeof GLANCE_FACTS)[number], label: string): FactStripFact => {
        const fact = statement?.facts.find((entry) => entry.key === key);
        return { key, label, value: fact?.value ?? pending, detail: fact?.detail, ...(fact?.tone ? { tone: fact.tone } : {}) };
    };
    const facts: FactStripFact[] = [
        statementFact('net-revenue', t('homeGovernance.economics.netRevenue')),
        {
            key: 'paying',
            label: t('homeGovernance.economics.colPaying'),
            // A Home that does not count them yet shows a dash, as the statement does for a figure it cannot give.
            value: paying !== undefined ? formatWithCachedNumberFormatter(paying, getPreferredLanguage())
                : read === null ? pending : '\u2014',
        },
        statementFact('operating-profit', t('homeGovernance.economics.operatingProfit')),
    ];
    return (
        <ItemGroup
            testID="home-overview-economics"
            title={t('homeGovernance.overviewPage.economicsGlance', { home: context.homeName || t('homeGovernance.title'), month: month.label })}
            actionLayout="trailing"
            action={<RoundButton size="small" display="inverted" testID="home-overview-economics.open"
                title={t('homeGovernance.overviewPage.openEconomics')} onPress={props.onOpen} />}
        >
            {overview.refreshFailed ? <HomeEconomicsReadNotice {...overview} month={month} testID="home-overview-economics" /> : null}
            <HomeEconomicsPeriodNotice status={read?.kind === 'ready' ? read.period.periodStatus : undefined} />
            <FactStrip facts={facts} layout="columns" divided narrow={phone} reserveDetail />
        </ItemGroup>
    );
}
