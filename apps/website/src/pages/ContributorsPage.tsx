import { Island } from '../islands';
import { R11Layout } from '../r11/components/R11Layout';
import { R11PageBootIsland } from '../r11/components/R11PageBootIsland';
import { HTML } from '../r11/pages/html/contributors';

/** /contributors: the people whose code is in Happier, from Happy onward. English-only, like /supporters. */
export function ContributorsPage() {
    return (
        <R11Layout activeSlug="contributors" mood="daybreak">
            <link rel="stylesheet" href="/r11/styles/support.css" />
            <link rel="stylesheet" href="/r11/styles/supporters.css" />
            <div id="main" dangerouslySetInnerHTML={{ __html: HTML }} />
            <Island name="r11-page-boot" component={R11PageBootIsland} props={{ page: 'contributors' }} />
        </R11Layout>
    );
}
