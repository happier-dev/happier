import { Island } from '../islands';
import { R11Layout } from '../r11/components/R11Layout';
import { R11PageBootIsland } from '../r11/components/R11PageBootIsland';
import { HTML, STYLE } from '../r11/pages/html/why';
import { MORE_HTML } from '../r11/pages/html/why-more';

/** The feature-page reasons sit before "An app you'll enjoy", so the honest minuses and the total still close the page. */
const TASTE = HTML.indexOf('<section class="r" id="taste"');
const PAGE_HTML = TASTE > 0 ? HTML.slice(0, TASTE) + MORE_HTML + '\n\n  ' + HTML.slice(TASTE) : HTML + MORE_HTML;

export function WhyPage() {
    return (
        <R11Layout activeSlug="why" mood="daybreak">
            <link rel="stylesheet" href="/r11/styles/support.css" />
            <link rel="stylesheet" href="/r11/styles/why.css" />
            <link rel="stylesheet" href="/r11/styles/editorial.css" />
            {STYLE ? <style dangerouslySetInnerHTML={{ __html: STYLE }} /> : null}
            <div id="main" dangerouslySetInnerHTML={{ __html: PAGE_HTML }} />
            <Island name="r11-page-boot" component={R11PageBootIsland} props={{ page: 'why' }} />
        </R11Layout>
    );
}
