import { Island } from '../islands';
import { R11Layout } from '../r11/components/R11Layout';
import { SupporterCodeIsland } from '../r11/components/SupporterCodeIsland';

/**
 * /thanks — Polar's success URL after a website checkout (0.2 ThanksPage, its words). noindex, English only, and no
 * analytics: its client entry mounts the islands without starting them (src/entries/thanks.tsx). The code comes from
 * local storage, never from the query string, so a shared link shows nothing personal.
 */
export function ThanksPage() {
    return (
        <R11Layout activeSlug="supporters" mood="daybreak">
            <link rel="stylesheet" href="/r11/styles/support.css" />
            <link rel="stylesheet" href="/r11/styles/supporters.css" />
            <div id="main">
                <section className="wrap plainhero thanks-page" data-sky="ember" aria-labelledby="th-h">
                    <h1 className="h1" id="th-h">Thank you for supporting Happier.</h1>
                    <p className="lede">Open Happier on this device to add the Supporter Pack to your account.</p>
                    <Island name="supporter-code" component={SupporterCodeIsland} />
                </section>
            </div>
        </R11Layout>
    );
}
