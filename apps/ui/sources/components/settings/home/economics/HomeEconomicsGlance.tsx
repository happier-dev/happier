import * as React from 'react';

import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FactStrip, type FactStripFact } from '@/components/ui/lists/FactStrip';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useDeviceType } from '@/utils/platform/responsive';
import { getPreferredLanguage, t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import { useHomeEconomicsOverview } from './HomeAdministrationEconomicsScreen';
import { buildHomeEconomicsStatement, listHomeEconomicsMonths } from './homeEconomicsStatement';
import { useHomeEconomicsAnalysis } from './useHomeEconomicsAnalysis';

/** The statement facts the console Overview leads with; the rest of the statement stays on Economics. */
const GLANCE_FACTS = ['net-revenue', 'operating-profit'] as const;

/**
 * The console Overview's look at this month's money (lab `aeConsole-O`): net revenue, paying accounts and operating
 * profit from the Economics reads, with the way into Economics. It reads only for an owner of a Home that sells plans
 * and says nothing when that Home keeps no economics; Economics itself owns every failed and empty state.
 */
export function HomeEconomicsGlance(props: Readonly<{ context: HomeAdministrationContext; onOpen: () => void }>) {
    const { context } = props;
    const phone = useDeviceType() === 'phone';
    const month = React.useMemo(() => listHomeEconomicsMonths(Date.now())[0]!, []);
    const enabled = context.projection.capabilities.manageHomeSettings;
    const { state } = useHomeEconomicsOverview(context.scope, month, enabled);
    const analysis = useHomeEconomicsAnalysis(context.scope, month, 'overview', enabled);
    const read = state.read;
    if (!enabled || (read !== null && read.kind !== 'ready')) return null;
    const statement = read?.kind === 'ready' ? buildHomeEconomicsStatement(read.period) : null;
    const pending = ' ';
    const paying = analysis.read?.kind === 'ready' ? analysis.read.period.accountsWithPositiveRevenue : null;
    const statementFact = (key: (typeof GLANCE_FACTS)[number], label: string): FactStripFact => {
        const fact = statement?.facts.find((entry) => entry.key === key);
        return { key, label, value: fact?.value ?? pending, detail: fact?.detail, ...(fact?.tone ? { tone: fact.tone } : {}) };
    };
    const facts: FactStripFact[] = [
        statementFact('net-revenue', t('homeGovernance.economics.netRevenue')),
        {
            key: 'paying',
            label: t('homeGovernance.economics.colPaying'),
            // A view this Home cannot read yet shows a dash, as the statement does for a figure it cannot give.
            value: paying !== null ? formatWithCachedNumberFormatter(paying, getPreferredLanguage())
                : analysis.read === null || analysis.loading ? pending : '\u2014',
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
            <FactStrip facts={facts} layout="columns" divided narrow={phone} reserveDetail />
        </ItemGroup>
    );
}
