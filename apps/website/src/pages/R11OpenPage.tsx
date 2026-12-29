import { OPEN_COPY } from '../data/openCopy';
import { LIMIT_CHANGES } from '../r11/data/limitChanges';
import { EditorialFeaturePage } from '../r11/components/EditorialFeaturePage';
import { CATALOG, money, planTeaserPrice } from '../r11/data/cloudPlans';
import open from '../r11/data/open.js';
import { FINANCES_PUBLISHED } from '../r11/engines/publicFinances.js';
import { limitLogHTML, moneyPlaceHTML } from '../r11/pages/html/open';

type Section = { id: string; html?: string; items?: ReadonlyArray<readonly [string, string]> };

/** The prices come from the plans catalogue, which only the prerender may read (r11/data/cloudPlans.ts). */
const plus = planTeaserPrice('plus', 'en');
const FILL: Record<string, string> = {
    '{cloud}': plus === null ? OPEN_COPY.happierCloudStaysFreeTo : OPEN_COPY.ifYouWouldRatherNot.replace('{plusPrice}', plus),
    '{supporterPrice}': money(CATALOG.addOns.supporterPack.minimumAmountMinor, 'en'),
    '{companyPrice}': money(CATALOG.addOns.companySupporterPass.amountMinor, 'en'),
    '{limits}': limitLogHTML(LIMIT_CHANGES),
};
const fill = (text: string) => Object.entries(FILL).reduce((out, [key, value]) => out.replaceAll(key, value), text);

/** The page's data with its prices in it. Where the money goes follows the funding once a month is published, and not before. */
export function openPage(financesPublished: boolean = FINANCES_PUBLISHED) {
    const sections = (open.sections as Section[]).map((section) => ({
        ...section,
        ...(section.html ? { html: fill(section.html) } : {}),
        ...(section.items ? { items: section.items.map(([q, a]) => [q, fill(a)]) } : {}),
    }));
    if (financesPublished) {
        sections.splice(sections.findIndex((section) => section.id === 'funding') + 1, 0, { type: 'custom', id: 'money', title: OPEN_COPY.whereTheMoneyGoes, lede: `<span data-money-line>${OPEN_COPY.costsAndIncomeInUs}</span>`, html: `<link rel="stylesheet" href="/r11/styles/open.css">${moneyPlaceHTML()}` } as Section);
    }
    return { ...open, sections };
}

/** /open in English: the hut on the pass (r11/data/open.js). The other languages keep OpenPage. */
export function R11OpenPage() {
    return <EditorialFeaturePage slug="open" data={openPage()} />;
}
