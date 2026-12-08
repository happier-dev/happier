export type SeoFindingGroup = 'links' | 'rendering' | 'structuredData' | 'duplicates';

type SeoCheckDefinition = Readonly<{
    kind: 'fix' | 'review';
    severity: 'Critical' | 'Warning' | 'Info';
    crawlGroup: SeoFindingGroup | null;
}>;

/** A null Crawl group keeps the check in the general Audit list. */
export const SEO_CHECKS = {
    http_error: { kind: 'fix', severity: 'Critical', crawlGroup: 'links' },
    broken_internal_link: { kind: 'review', severity: 'Warning', crawlGroup: 'links' },
    broken_canonical: { kind: 'fix', severity: 'Critical', crawlGroup: 'links' },
    canonical_conflict: { kind: 'review', severity: 'Warning', crawlGroup: 'links' },
    canonical_loop: { kind: 'review', severity: 'Warning', crawlGroup: 'links' },
    redirect_chain: { kind: 'review', severity: 'Warning', crawlGroup: 'links' },
    redirect_loop: { kind: 'review', severity: 'Warning', crawlGroup: 'links' },
    orphan_page: { kind: 'review', severity: 'Warning', crawlGroup: 'links' },
    hreflang_not_reciprocal: { kind: 'review', severity: 'Warning', crawlGroup: 'links' },
    sitemap_mismatch: { kind: 'fix', severity: 'Warning', crawlGroup: 'links' },
    csr_empty_shell: { kind: 'review', severity: 'Warning', crawlGroup: 'rendering' },
    noindex: { kind: 'fix', severity: 'Critical', crawlGroup: 'rendering' },
    invalid_json_ld: { kind: 'fix', severity: 'Warning', crawlGroup: 'structuredData' },
    structured_data_fields: { kind: 'review', severity: 'Warning', crawlGroup: 'structuredData' },
    no_static_json_ld: { kind: 'review', severity: 'Info', crawlGroup: 'structuredData' },
    retired_schema: { kind: 'review', severity: 'Info', crawlGroup: 'structuredData' },
    duplicate_content: { kind: 'review', severity: 'Warning', crawlGroup: 'duplicates' },
    near_duplicate_content: { kind: 'review', severity: 'Warning', crawlGroup: 'duplicates' },
    duplicate_title: { kind: 'fix', severity: 'Warning', crawlGroup: 'duplicates' },
    duplicate_meta_description: { kind: 'fix', severity: 'Warning', crawlGroup: 'duplicates' },
    page_inconclusive: { kind: 'review', severity: 'Info', crawlGroup: null },
    missing_title: { kind: 'fix', severity: 'Warning', crawlGroup: null },
    missing_meta_description: { kind: 'fix', severity: 'Warning', crawlGroup: null },
    missing_h1: { kind: 'fix', severity: 'Warning', crawlGroup: null },
    missing_og_card: { kind: 'review', severity: 'Info', crawlGroup: null },
    ai_search_bot_blocked: { kind: 'fix', severity: 'Warning', crawlGroup: null },
    broken_llms_link: { kind: 'fix', severity: 'Warning', crawlGroup: null },
    sitemap_inconclusive: { kind: 'review', severity: 'Info', crawlGroup: null },
    llms_inconclusive: { kind: 'review', severity: 'Info', crawlGroup: null },
} as const satisfies Readonly<Record<string, SeoCheckDefinition>>;

export type SeoCheckCode = keyof typeof SEO_CHECKS;

export function seoCrawlGroup(code: string): SeoFindingGroup | null {
    return Object.hasOwn(SEO_CHECKS, code) ? SEO_CHECKS[code as SeoCheckCode].crawlGroup : null;
}
