import { Island } from '../islands';
import { R11Layout } from '../r11/components/R11Layout';
import { R11PageBootIsland } from '../r11/components/R11PageBootIsland';
import { HTML } from '../r11/pages/html/supporters';

export function SupportersPage() {
    return (
        <R11Layout activeSlug="supporters" mood="daybreak">
            <link rel="stylesheet" href="/r11/styles/support.css" />
            <link rel="stylesheet" href="/r11/styles/supporters.css" />
            <link rel="stylesheet" href="/r11/styles/shared/supporters-scene.css" />
            <div id="main" dangerouslySetInnerHTML={{ __html: HTML }} />
            <Island name="r11-page-boot" component={R11PageBootIsland} props={{ page: 'supporters' }} />
        </R11Layout>
    );
}
