import { useI18n } from '../i18n';
import { useSiteData } from '../i18n/siteData';
import { Island } from '../islands';
import { R11Layout } from '../r11/components/R11Layout';
import { R11PageBootIsland } from '../r11/components/R11PageBootIsland';
import { renderOpen } from '../r11/pages/html/open';

export function OpenPage() {
    const { locale } = useI18n();
    const { openCopy } = useSiteData();
    const copy = openCopy.OPEN_COPY;
    return (
        <R11Layout activeSlug="open" mood="daybreak">
            <link rel="stylesheet" href="/r11/styles/support.css" />
            <link rel="stylesheet" href="/r11/styles/open.css" />
            <div id="main" data-page-copy={JSON.stringify({
                planetLabel: copy.planetLabel,
                planetUnknown: copy.planetUnknown,
                planetEmpty: copy.planetEmpty,
                planetOne: copy.planetOne,
                planetOther: copy.planetOther,
                planetHover: copy.planetHover,
                supporterNumber: copy.supporterNumber,
                publishMonthly: copy.publishMonthly,
                financeLead: copy.financeLead,
                financeScope: copy.financeScope,
                servers: copy.servers,
                aiTools: copy.aiTools,
                everything: copy.everything,
                covered: copy.covered,
                serversCovered: copy.serversCovered,
                contributions: copy.contributions,
                teamSeats: copy.teamSeats,
                currencyConversion: copy.currencyConversion,
                estimatedCoverage: copy.estimatedCoverage,
                incomePaysServers: copy.incomePaysServers,
                providerEarnings: copy.providerEarnings,
                estimated: copy.estimated,
                operatingCosts: copy.operatingCosts,
                monthly: copy.monthly,
                monthsAhead: copy.monthsAhead,
                chartLabel: copy.chartLabel,
                aiToolsBuild: copy.aiToolsBuild,
                everythingElse: copy.everythingElse,
                paidToScale: copy.paidToScale,
                month: copy.month,
                totalCosts: copy.totalCosts,
                income: copy.income,
                everyPartOfHappierIs: copy.everyPartOfHappierIs,
            })} dangerouslySetInnerHTML={{ __html: renderOpen(copy, locale) }} />
            <Island name="r11-page-boot" component={R11PageBootIsland} props={{ page: 'open' }} />
        </R11Layout>
    );
}
