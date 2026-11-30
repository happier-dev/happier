import { Island } from '../islands';
import { R11Layout } from '../r11/components/R11Layout';
import { R11PageBootIsland } from '../r11/components/R11PageBootIsland';
import { HTML } from '../r11/pages/html/plans';

export function PlansPage() {
    return (
        <R11Layout activeSlug="plans" mood="daybreak">
            <link rel="stylesheet" href="/r11/styles/support.css" />
            <link rel="stylesheet" href="/r11/styles/plans.css" />
            <link rel="stylesheet" href="/r11/styles/plans-r11.css" />
            <div id="main" dangerouslySetInnerHTML={{ __html: HTML }} />
            <Island name="r11-page-boot" component={R11PageBootIsland} props={{ page: 'plans' }} />
        </R11Layout>
    );
}
