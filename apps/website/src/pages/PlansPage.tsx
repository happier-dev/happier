import { CATALOG } from '../r11/data/cloudPlans';
import { useI18n } from '../i18n';
import { useSiteData } from '../i18n/siteData';
import { Island } from '../islands';
import { R11Layout } from '../r11/components/R11Layout';
import { R11PageBootIsland } from '../r11/components/R11PageBootIsland';
import { renderPlans } from '../r11/pages/html/plans';

export function PlansPage() {
    const { locale } = useI18n();
    const { plansCopy } = useSiteData();
    const copy = plansCopy.PLANS_COPY;
    return (
        <R11Layout activeSlug="plans" mood="daybreak">
            <link rel="stylesheet" href="/r11/styles/support.css" />
            <link rel="stylesheet" href="/r11/styles/plans.css" />
            <link rel="stylesheet" href="/r11/styles/plans-r11.css" />
            {locale === 'en' ? <link rel="stylesheet" href="/r11/styles/shared/plans-scenes.css" /> : null}
            <div id="main" data-page-copy={JSON.stringify({
                compareEveryLimit: copy.compareEveryLimit,
                hideComparison: copy.hideComparison,
                betaFull: copy.betaFull,
                teamBetaFull: copy.teamBetaFull,
                activeOne: copy.activeOne,
                activeOther: copy.activeOther,
                paidSeats: copy.paidSeats,
                freeSeats: copy.freeSeats,
            })} dangerouslySetInnerHTML={{ __html: renderPlans(CATALOG.analytics, copy, locale) }} />
            <Island name="r11-page-boot" component={R11PageBootIsland} props={{ page: 'plans' }} />
        </R11Layout>
    );
}
