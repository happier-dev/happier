/**
 * /tools/seo-geo-checklist: the items, the stored progress, and the prompt handed to a coding agent.
 * Ids are the localStorage contract: rename an item's words freely, never its id.
 */

export type ChecklistItem = { id: string; title: string; why: string };
export type ChecklistGroup = { id: string; title: string; items: ChecklistItem[] };

export const CHECKLIST_STORAGE_KEY = 'happier.tools.seoGeoChecklist.v1';

export const CHECKLIST: ChecklistGroup[] = [
    {
        id: 'crawl',
        title: 'Crawl & index',
        items: [
            { id: 'robots', title: 'robots.txt exists and blocks nothing you want found', why: 'One stray “Disallow: /” hides the whole site.' },
            { id: 'sitemap', title: 'XML sitemap lists every canonical page and is named in robots.txt', why: 'Crawlers find new and deep pages faster.' },
            { id: 'canonical', title: 'Every page has a self-referencing canonical URL', why: 'Query strings and trailing slashes stop splitting one page into many.' },
            { id: 'status', title: 'Missing pages return a real 404; redirects are single-hop 301s', why: 'Soft 404s and redirect chains waste crawl budget and lose links.' },
            { id: 'host', title: 'HTTPS everywhere, one host (www or apex), the other redirecting', why: 'Two hosts serving the same pages are duplicate content.' },
            { id: 'noindex', title: 'No stray noindex in production; previews and staging are noindexed', why: 'Easy to ship by mistake, in either direction.' },
        ],
    },
    {
        id: 'page',
        title: 'On-page',
        items: [
            { id: 'title', title: 'A unique <title> per page, about 50–60 characters, leading with the topic', why: 'Google cuts titles near 600 px on desktop.' },
            { id: 'description', title: 'A unique meta description per page, about 120–160 characters', why: 'It is your snippet when Google agrees it matches the query.' },
            { id: 'h1', title: 'One h1 per page that states what the page is about', why: 'Readers and parsers both take it as the page’s subject.' },
            { id: 'lang', title: '<html lang> is set, with hreflang alternates if you ship translations', why: 'Search engines serve the right language to the right reader.' },
            { id: 'alt', title: 'Meaningful alt text on content images, empty alt on decorative ones', why: 'Image search and screen readers rely on it.' },
            { id: 'links', title: 'Descriptive internal link text and no orphan pages', why: 'Anchor text tells crawlers what the target page is about.' },
        ],
    },
    {
        id: 'render',
        title: 'Rendering & speed',
        items: [
            { id: 'ssr', title: 'Main content is in the HTML response, not only rendered by client JavaScript', why: 'Many AI crawlers do not run JavaScript.' },
            { id: 'cwv', title: 'Core Web Vitals pass on mobile: LCP < 2.5 s, INP < 200 ms, CLS < 0.1', why: 'A ranking signal, and what real visitors feel.' },
            { id: 'images', title: 'Images have dimensions, lazy-load below the fold, and use WebP or AVIF', why: 'Images are usually the largest bytes and the main layout-shift cause.' },
            { id: 'mobile', title: 'Viewport meta is set and nothing scrolls sideways at 360 px', why: 'Google indexes the mobile version of your pages.' },
        ],
    },
    {
        id: 'schema',
        title: 'Structured data',
        items: [
            { id: 'org-schema', title: 'Organization JSON-LD with name, logo and sameAs profiles on the home page', why: 'Ties your site, GitHub and social profiles to one entity.' },
            { id: 'page-schema', title: 'Page-type JSON-LD where it fits: SoftwareApplication, Article, BreadcrumbList', why: 'Explicit facts instead of facts inferred from layout.' },
            { id: 'schema-valid', title: 'Structured data passes the Rich Results Test and the Schema.org validator', why: 'Invalid markup is ignored without warning.' },
        ],
    },
    {
        id: 'geo',
        title: 'GEO: AI answers',
        items: [
            { id: 'ai-bots', title: 'A deliberate rule for GPTBot, OAI-SearchBot, ClaudeBot, PerplexityBot and Google-Extended', why: 'Search-and-cite bots and training bots are separate choices.' },
            { id: 'llms-txt', title: 'An /llms.txt with a one-line summary and links to your most useful pages', why: 'A short, plain map an assistant can read in one request.' },
            { id: 'answer-first', title: 'Key pages answer their main question in the first paragraph, in plain words', why: 'Assistants tend to quote a passage, not a whole page.' },
            { id: 'facts', title: 'Concrete, quotable facts: versions, limits, prices, dates, comparisons in tables', why: 'Specific statements are easier to cite than marketing copy.' },
            { id: 'entity', title: 'The same product name and one-line description on site, docs, GitHub and profiles', why: 'One consistent description makes the product easier to identify and quote.' },
            { id: 'docs-public', title: 'Docs and changelog are public, crawlable HTML, not PDFs or behind a login', why: 'Most product questions are answered from docs.' },
            { id: 'fresh', title: 'Visible last-updated dates on docs and articles, matching dateModified', why: 'Tells readers, and anything quoting you, how current the page is.' },
        ],
    },
    {
        id: 'social',
        title: 'Sharing',
        items: [
            { id: 'og', title: 'Open Graph title, description and a 1200×630 image on every shareable page', why: 'Slack, Discord, LinkedIn and iMessage all read Open Graph.' },
            { id: 'x-card', title: 'twitter:card is set, summary_large_image when there is an image', why: 'X falls back to a small card without it.' },
            { id: 'icons', title: 'Favicon, apple-touch-icon and a web manifest', why: 'Google shows your favicon next to your results.' },
        ],
    },
    {
        id: 'launch',
        title: 'Launch & monitoring',
        items: [
            { id: 'search-console', title: 'Site verified in Google Search Console and Bing Webmaster Tools, sitemap submitted', why: 'Indexing and coverage errors show up here first.' },
            { id: 'referrals', title: 'Analytics can tell search and AI-assistant referrals apart', why: 'You cannot improve a channel you cannot see.' },
        ],
    },
];

export const CHECKLIST_ITEMS: ChecklistItem[] = CHECKLIST.flatMap((group) => group.items);

export type Progress = Record<string, true>;

const KNOWN_IDS = new Set(CHECKLIST_ITEMS.map((item) => item.id));

/** Stored progress, keeping only `true` values for ids that still exist. Anything unreadable is no progress. */
export function parseProgress(raw: string | null): Progress {
    if (!raw) return {};
    try {
        const value: unknown = JSON.parse(raw);
        if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
        const progress: Progress = {};
        for (const [id, done] of Object.entries(value)) if (done === true && KNOWN_IDS.has(id)) progress[id] = true;
        return progress;
    } catch {
        return {};
    }
}

/** The prompt for a coding agent working in the reader's repository: the unchecked items, or every item to verify. */
export function buildAuditPrompt(progress: Progress): string {
    const allDone = CHECKLIST_ITEMS.every((item) => progress[item.id]);
    const groups = CHECKLIST.map((group) => ({
        ...group,
        items: allDone ? group.items : group.items.filter((item) => !progress[item.id]),
    })).filter((group) => group.items.length > 0);

    const intro = allDone
        ? 'Verify that the website in this repository is ready for search engines (SEO) and AI answer engines (GEO). Every item below is marked done; confirm each one against the code and fix anything that is not actually in place.'
        : 'Audit the website in this repository for search engine (SEO) and AI answer engine (GEO) readiness, and fix what is missing.';

    return [
        intro,
        '',
        'For each item:',
        '1. Check the current state in the source, and in the built output if the site has a build step.',
        '2. Fix it if it is missing or wrong, following the conventions already used in this codebase.',
        '3. If it cannot be done in code (for example, verifying Search Console), say exactly what I need to do.',
        '',
        ...groups.flatMap((group) => [`## ${group.title}`, ...group.items.map((item) => `- ${item.title}`), '']),
        'Finish with a short report: what you changed, what was already fine, and what needs a person.',
    ].join('\n');
}
