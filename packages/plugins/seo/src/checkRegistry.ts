export type SeoFindingGroup = 'links' | 'rendering' | 'structuredData' | 'duplicates';

export type SeoSeverity = 'Critical' | 'Warning' | 'Info';

type SeoCheckDefinition = Readonly<{
    kind: 'fix' | 'review';
    severity: SeoSeverity;
    why: string;
    fix: string;
    crawlGroup: SeoFindingGroup | null;
}>;

/** A null Crawl group keeps the check in the general Audit list. */
export const SEO_CHECKS = {
    http_error: { kind: 'fix', severity: 'Critical', crawlGroup: 'links',
        why: 'An HTTP error can keep the URL from being indexed.', fix: 'Restore the intended page or redirect it to its replacement.' },
    broken_internal_link: { kind: 'review', severity: 'Warning', crawlGroup: 'links',
        why: 'Visitors and crawlers reach a missing page.', fix: 'Update the link on the source page.' },
    broken_canonical: { kind: 'fix', severity: 'Critical', crawlGroup: 'links',
        why: 'The preferred URL cannot be used.', fix: 'Point the canonical to the live preferred page.' },
    canonical_conflict: { kind: 'review', severity: 'Warning', crawlGroup: 'links',
        why: 'Multiple preferred URLs make the page identity ambiguous.', fix: 'Keep one canonical declaration.' },
    canonical_loop: { kind: 'review', severity: 'Warning', crawlGroup: 'links',
        why: 'The preferred URL chain has no final page.', fix: 'Point every member directly to the preferred page.' },
    redirect_chain: { kind: 'review', severity: 'Warning', crawlGroup: 'links',
        why: 'Each extra hop adds a network request.', fix: 'Redirect directly to the final URL.' },
    redirect_loop: { kind: 'review', severity: 'Warning', crawlGroup: 'links',
        why: 'A repeating redirect never reaches a page.', fix: 'Remove the cycle and keep a direct destination.' },
    orphan_page: { kind: 'review', severity: 'Warning', crawlGroup: 'links',
        why: 'The sitemap lists a page without a navigable path from other crawled pages.', fix: 'Link to it from a relevant page or remove it from the sitemap.' },
    hreflang_not_reciprocal: { kind: 'review', severity: 'Warning', crawlGroup: 'links',
        why: 'A language alternate lacks a matching return declaration.', fix: 'Add the return link on the alternate page.' },
    sitemap_mismatch: { kind: 'fix', severity: 'Warning', crawlGroup: 'links',
        why: 'The sitemap advertises a URL that fails, redirects, or excludes indexing.', fix: 'List only the live indexable destination.' },
    csr_empty_shell: { kind: 'review', severity: 'Warning', crawlGroup: 'rendering',
        why: 'The initial document has no visible text or media.', fix: 'Include the main content in the initial response where feasible.' },
    noindex: { kind: 'fix', severity: 'Critical', crawlGroup: 'rendering',
        why: 'The page tells crawlers to exclude it from the index.', fix: 'Remove the directive if the URL should be indexed.' },
    invalid_json_ld: { kind: 'fix', severity: 'Warning', crawlGroup: 'structuredData',
        why: 'A structured data block cannot be parsed.', fix: 'Correct its syntax in the publishing template.' },
    structured_data_fields: { kind: 'review', severity: 'Warning', crawlGroup: 'structuredData',
        why: 'The observed markup is missing fields relevant to its type.', fix: 'Add applicable fields from the actual page content.' },
    no_static_json_ld: { kind: 'review', severity: 'Info', crawlGroup: 'structuredData',
        why: 'The initial document contains no structured data block.', fix: 'Add relevant markup when it describes the page accurately.' },
    retired_schema: { kind: 'review', severity: 'Info', crawlGroup: 'structuredData',
        why: 'The detected markup no longer enables its previous search presentation.', fix: 'Keep it only when it serves another documented purpose.' },
    duplicate_content: { kind: 'review', severity: 'Warning', crawlGroup: 'duplicates',
        why: 'The crawled pages have identical normalized content.', fix: 'Give each page distinct content or consolidate equivalent URLs.' },
    near_duplicate_content: { kind: 'review', severity: 'Warning', crawlGroup: 'duplicates',
        why: 'The crawled pages have similar normalized content.', fix: 'Review whether these URLs serve distinct purposes.' },
    duplicate_title: { kind: 'fix', severity: 'Warning', crawlGroup: 'duplicates',
        why: 'Several pages use the same title.', fix: 'Write distinct titles that describe each page.' },
    duplicate_meta_description: { kind: 'fix', severity: 'Warning', crawlGroup: 'duplicates',
        why: 'Several pages share one summary.', fix: 'Write a page-specific summary where useful.' },
    page_inconclusive: { kind: 'review', severity: 'Info', crawlGroup: null,
        why: 'A temporary response prevented the crawl from observing the page.', fix: 'Retry when the host can serve the page.' },
    missing_title: { kind: 'fix', severity: 'Warning', crawlGroup: null,
        why: 'The page has no document title.', fix: 'Add a descriptive title in the page template.' },
    missing_meta_description: { kind: 'fix', severity: 'Warning', crawlGroup: null,
        why: 'The page has no supplied search summary.', fix: 'Add a concise summary specific to this page.' },
    missing_h1: { kind: 'fix', severity: 'Warning', crawlGroup: null,
        why: 'The page has no primary heading in the initial document.', fix: 'Add a heading that names the page topic.' },
    missing_og_card: { kind: 'review', severity: 'Info', crawlGroup: null,
        why: 'The shared link may lack a complete preview.', fix: 'Provide a title, description and representative image.' },
    ai_search_bot_blocked: { kind: 'fix', severity: 'Warning', crawlGroup: null,
        why: 'The robots rules block an AI search crawler.', fix: 'Review the matching user-agent rule against site policy.' },
    broken_llms_link: { kind: 'fix', severity: 'Warning', crawlGroup: null,
        why: 'A linked URL from the guidance file returned an error.', fix: 'Update or remove the broken reference.' },
    sitemap_inconclusive: { kind: 'review', severity: 'Info', crawlGroup: null,
        why: 'The crawl could not determine the sitemap contents.', fix: 'Check access and the sitemap response before retrying.' },
    llms_inconclusive: { kind: 'review', severity: 'Info', crawlGroup: null,
        why: 'The crawl could not read the guidance file.', fix: 'Check the file response and host availability.' },
} as const satisfies Readonly<Record<string, SeoCheckDefinition>>;

export type SeoCheckCode = keyof typeof SEO_CHECKS;
export type SeoCheckPolicy = Readonly<{
    code: string;
    enabled?: boolean;
    severity?: SeoSeverity;
}>;

export function isSeoCheckCode(code: string): code is SeoCheckCode {
    return Object.hasOwn(SEO_CHECKS, code);
}

export function seoCrawlGroup(code: string): SeoFindingGroup | null {
    return isSeoCheckCode(code) ? SEO_CHECKS[code].crawlGroup : null;
}
