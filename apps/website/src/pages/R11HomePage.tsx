import { Island } from '../islands';
import { R11Layout } from '../r11/components/R11Layout';
import { R11PageBootIsland } from '../r11/components/R11PageBootIsland';
import { HTML, STYLE } from '../r11/pages/html/home';

/** Home: the opening, the proof, the scenes (r11/home) and the closing dusk, all prerendered; pages/homeBoot.js starts them. */
export function R11HomePage() {
    return (
        <R11Layout activeSlug="home" mood="daybreak">
            <link rel="stylesheet" href="/r11/styles/intro.css" />
            <link rel="stylesheet" href="/r11/styles/components/home-tree.css" />
            <link rel="stylesheet" href="/r11/styles/components/home-scenes.css" />
            {STYLE ? <style dangerouslySetInnerHTML={{ __html: STYLE }} /> : null}
            <div id="main" dangerouslySetInnerHTML={{ __html: HTML }} />
            <Island name="r11-page-boot" component={R11PageBootIsland} props={{ page: 'home' }} />
        </R11Layout>
    );
}
