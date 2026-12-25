import { Island } from '../islands';
import { R11Layout } from '../r11/components/R11Layout';
import { R11PageBootIsland } from '../r11/components/R11PageBootIsland';
import { HTML, STYLE } from '../r11/pages/html/home';

/**
 * Happier 0.3 Home page (evolved from R10 Home with ?intro=1 living intro,
 * orbiting planet + Antigravity mark, tightened hero H1, and live R11 routes).
 */
export function R11HomePage() {
    return (
        <R11Layout activeSlug="home" mood="daybreak">
            <link rel="stylesheet" href="/r11/styles/r6.css" />
            <link rel="stylesheet" href="/r11/styles/intro.css" />
            <link rel="stylesheet" href="/r11/styles/day-strip.css" />
            <link rel="stylesheet" href="/r11/styles/components/home-tree.css" />
            <link rel="stylesheet" href="/r11/styles/components/step-rail.css" />
            <link rel="stylesheet" href="/r11/styles/components/journey-figs.css" />
            {STYLE ? <style dangerouslySetInnerHTML={{ __html: STYLE }} /> : null}
            <div id="main" dangerouslySetInnerHTML={{ __html: HTML }} />
            <Island name="r11-page-boot" component={R11PageBootIsland} props={{ page: 'home' }} />
        </R11Layout>
    );
}
