/**
 * The free tools, in the order the /tools index and every tool page's "More free tools" list show them.
 * One record per tool: the routes (src/routes.tsx), the index and the cross-links all read it.
 */
export type ToolSlug = 'llms-txt' | 'serp-preview' | 'schema-generator' | 'seo-geo-checklist';

export type Tool = {
    slug: ToolSlug;
    /** Card and link label. */
    name: string;
    /** One line under the name on cards. */
    short: string;
    /** The tool page's h1 and lede. */
    h1: string;
    lede: string;
    /** A DOT_ICONS key (engines/doticon.js) for the index card. */
    icon: string;
};

export const TOOLS: readonly Tool[] = [
    {
        slug: 'llms-txt',
        name: 'llms.txt & AI robots.txt generator',
        short: 'Write an llms.txt and choose, crawler by crawler, which AI bots may read your site.',
        h1: 'llms.txt and AI robots.txt generator',
        lede: 'Write an llms.txt for your site and decide which AI crawlers may read it. Both files update as you type, ready to copy or download.',
        icon: 'bot',
    },
    {
        slug: 'serp-preview',
        name: 'SERP & social card preview',
        short: 'See your title and description in Google, and your link on X, LinkedIn, Discord and Open Graph apps.',
        h1: 'SERP and social card preview',
        lede: 'See how a page looks in Google on desktop and mobile, and as a shared link. Lengths are measured in pixels, the way Google cuts them.',
        icon: 'search',
    },
    {
        slug: 'schema-generator',
        name: 'JSON-LD schema generator',
        short: 'Valid structured data for software, organizations, articles, FAQs and breadcrumbs.',
        h1: 'JSON-LD schema generator',
        lede: 'Fill in a form, get valid schema.org JSON-LD for SoftwareApplication, Organization, Article, FAQPage or BreadcrumbList, ready to paste.',
        icon: 'markdown',
    },
    {
        slug: 'seo-geo-checklist',
        name: 'SEO & GEO launch checklist',
        short: 'What search engines and AI assistants need before launch, with a prompt to fix the gaps in your repo.',
        h1: 'SEO and GEO launch checklist',
        lede: 'Everything search engines and AI assistants need from your site before launch. Tick what is done, then copy a prompt that has a coding agent fix the rest.',
        icon: 'check',
    },
];

export function toolFor(slug: ToolSlug): Tool {
    const tool = TOOLS.find((candidate) => candidate.slug === slug);
    if (!tool) throw new Error(`No tool '${slug}'`);
    return tool;
}
