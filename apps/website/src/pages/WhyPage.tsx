import { EditorialFeaturePage } from '../r11/components/EditorialFeaturePage';
import why from '../r11/data/why.js';
import { TOTAL } from '../r11/generated/actions-catalog.js';

/** The number of Actions comes from the catalogue, which is too large to send to the browser for one number. */
const fill = (html: string) => html.replaceAll('{actions}', TOTAL.toLocaleString('en-US'));
const page = {
    ...why,
    sections: why.sections.map((section: { html?: string }) => ({ ...section, html: section.html && fill(section.html) })),
};

/** /why: the reasons people switch and stay, with live scenes (r11/data/why.js). It exists in English only (routes.tsx). */
export function WhyPage() {
    return <EditorialFeaturePage slug="why" data={page} />;
}
