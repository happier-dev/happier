import { EditorialFeaturePage } from '../r11/components/EditorialFeaturePage';
import { TEAM_PRICING_SUMMARY } from '../r11/data/cloudPlans';
import enterprise from '../r11/data/enterprise.js';

/** The published Team terms come from the plans catalogue, which only the prerender may read (r11/data/cloudPlans.ts). */
const TERMS = TEAM_PRICING_SUMMARY
    ? `<p>${TEAM_PRICING_SUMMARY} <a href="/plans#teams">Estimate your Team seats</a></p>`
    : '';
const page = {
    ...enterprise,
    sections: enterprise.sections.map((section: { id: string; html?: string }) =>
        section.id === 'get-started' ? { ...section, html: section.html?.replace('<!-- team terms -->', TERMS) } : section,
    ),
};

/** /enterprise in English: the company page with live scenes (r11/data/enterprise.js). The other languages keep EnterprisePage. */
export function R11EnterprisePage() {
    return <EditorialFeaturePage slug="enterprise" data={page} />;
}
