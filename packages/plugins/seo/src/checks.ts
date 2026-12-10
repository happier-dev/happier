import type { Page } from './crawler.js';
import type { CrawlDomEdge } from './html.js';
import { SEO_CHECKS, type SeoCheckCode } from './checkRegistry.js';
import { defineContributionProtocol } from '@happier-dev/plugin-sdk/contributions';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';

const text = defineProtocolString({ minLength: 1 });
export { dataForSeoKeywordIdeasRef, seoRedirectSuggestionsRef } from './seoActionIds.js';
export const redirectSuggestionResult = defineProtocolObject({ suggestions: defineProtocolArray(defineProtocolObject({
    source: text, destination: defineProtocolUnion([text, defineProtocolLiteral(null)]),
}, { policy: 'closed' })) }, { policy: 'closed' });

export const seoFinding = defineProtocolObject({
    code: text, kind: defineProtocolUnion([defineProtocolLiteral('fix'), defineProtocolLiteral('review')]),
    severity: defineProtocolUnion([defineProtocolLiteral('Critical'), defineProtocolLiteral('Warning'), defineProtocolLiteral('Info')]),
    message: text, urls: defineProtocolArray(text),
}, { policy: 'closed' });
type PageEvidence = { kind: 'page'; url: string; statusCode: number | null };
export type Finding = ReturnType<typeof seoFinding.parse> & {
    evidence?: readonly (CrawlDomEdge | PageEvidence)[];
    guidance?: { why: string; fix: string };
};

export function seoFindingFor(code: SeoCheckCode, message: string, urls: string[]): Finding {
    const { kind, severity } = SEO_CHECKS[code];
    return { code, kind, severity, message, urls };
}
const metric = defineProtocolUnion([defineProtocolNumber(), defineProtocolLiteral(null)]);
export const keywordMetric = defineProtocolObject({ volume: metric, difficulty: metric }, { policy: 'closed' });
export type KeywordMetric = ReturnType<typeof keywordMetric.parse>;
export const seoChecksProtocol = defineContributionProtocol({
    id: 'happier.seo/checks', version: 1,
    operations: { audit: {
        required: true,
        input: { kind: 'protocolDefined', schema: defineProtocolObject({ siteId: text, baseUrl: text, crawlId: text }, { policy: 'closed' }) },
        resultSchema: defineProtocolObject({ findings: defineProtocolArray(seoFinding) }, { policy: 'closed' }),
        action: { surfaces: ['plugin'], dangerLevel: 'safe' },
    }, keywordMetric: {
        required: false,
        input: { kind: 'protocolDefined', schema: defineProtocolObject({ keyword: text }, { policy: 'closed' }) },
        resultSchema: defineProtocolObject({ metric: defineProtocolUnion([keywordMetric, defineProtocolLiteral(null)]) }, { policy: 'closed' }),
        action: { surfaces: ['plugin'], dangerLevel: 'safe' },
    } },
});

type CrawlEdge = { source_url: string; target_url: string };

export function checkCrawlGraph(input: {
    pages: readonly Page[]; links?: readonly CrawlEdge[]; root: string; complete: boolean; sitemapComplete: boolean;
}) {
    const { pages, links, complete, sitemapComplete, root } = input;
    const findings: Finding[] = [];
    function report(code: SeoCheckCode, message: string, urls: string[]) {
        findings.push(seoFindingFor(code, message, urls));
    }
    const byUrl = new Map(pages.map(page => [page.url, page]));
    const targetsWithInbound = new Set<string>();
    const linkObservations = new Map<string, Map<string, CrawlDomEdge[]>>();
    let unobservedTargets = 0;
    for (const { source_url: source, target_url: target } of links ?? []) {
        const sourcePage = byUrl.get(source);
        if (!sourcePage) continue;
        if (source !== target) targetsWithInbound.add(target);
        const page = byUrl.get(target);
        if (!page || page.fetchError || page.statusCode === null) unobservedTargets++;
        else if (page.statusCode === 404 || page.statusCode === 410) {
            let observations = linkObservations.get(source);
            if (!observations) {
                observations = new Map();
                for (const edge of sourcePage.analysis?.edges ?? []) {
                    if (edge.kind !== 'link') continue;
                    const matches = observations.get(edge.targetUrl) ?? [];
                    matches.push(edge);
                    observations.set(edge.targetUrl, matches);
                }
                linkObservations.set(source, observations);
            }
            const finding = seoFindingFor('broken_internal_link', 'An internal link points to a missing page.', [source, target]);
            const evidence = observations.get(target);
            findings.push(evidence ? { ...finding, evidence } : finding);
        }
    }

    const redirects = new Map<string, string>();
    const canonicals = new Map<string, string>();
    const alternates = new Map(pages.filter(page => page.analysis).map(page => [
        page.url, new Set(page.analysis!.hreflang.map(link => link.url)),
    ]));
    const duplicates = new Map<string, string[]>();
    const fingerprints = new Map<number, { url: string; digest: string }>();
    const nearDuplicates: { url: string; digest: string; fingerprint: number }[] = [];
    for (const page of pages) {
        const { url, analysis, redirectUrl, canonicalUrl } = page;
        if (redirectUrl) redirects.set(url, redirectUrl);
        if (canonicalUrl && canonicalUrl !== url) canonicals.set(url, canonicalUrl);
        if (!analysis) continue;
        if (links && complete && sitemapComplete && page.inSitemap && url !== root && !targetsWithInbound.has(url)) {
            report('orphan_page', 'No other crawled page links to this sitemap page.', [url]);
        }
        if (analysis.canonicals.length > 1) {
            report('canonical_conflict', 'The document declares more than one canonical target.', [url, ...analysis.canonicals]);
        }
        const checkedAlternates = new Set<string>();
        for (const alternate of analysis.hreflang) {
            if (checkedAlternates.has(alternate.url) || alternate.url === url) continue;
            checkedAlternates.add(alternate.url);
            const returnLinks = alternates.get(alternate.url);
            if (returnLinks && !returnLinks.has(url)) {
                report('hreflang_not_reciprocal', 'The observed language alternate has no return link.', [url, alternate.url]);
            }
        }
        if (analysis.emptyShell) report('csr_empty_shell', 'Initial HTML has scripts but no visible text or media.', [url]);
        if (analysis.schemaIssues.length) {
            report('structured_data_fields', 'Review structured data fields: ' + analysis.schemaIssues.join(', '), [url]);
        }
        const { contentDigest: digest, fingerprint } = analysis;
        if (!digest) continue;
        const group = duplicates.get(digest) ?? [];
        group.push(url);
        duplicates.set(digest, group);
        if (fingerprint !== null) {
            fingerprints.set(fingerprint, { url, digest });
            nearDuplicates.push({ url, digest, fingerprint });
        }
    }
    for (const urls of duplicates.values()) {
        if (urls.length > 1) report('duplicate_content', 'Pages have identical normalized content.', urls);
    }
    const nearPairs = new Set<string>();
    for (const { url, digest, fingerprint } of nearDuplicates) {
        // Compare equal and one-bit neighboring fingerprints via lookup, with no all-pairs scan.
        for (let bit = -1; bit < 32; bit++) {
            const match = fingerprints.get(bit < 0 ? fingerprint : fingerprint ^ (1 << bit));
            if (!match || match.digest === digest) continue;
            const first = url <= match.url ? url : match.url;
            const second = url <= match.url ? match.url : url;
            const pair = `${first.length}:${first}|${second}`;
            const urls = [first, second];
            if (!nearPairs.has(pair)) {
                nearPairs.add(pair);
                report('near_duplicate_content', 'Pages have similar normalized content.', urls);
            }
            break;
        }
    }

    for (const [kind, relations] of [['redirect', redirects], ['canonical', canonicals]] as const) {
        const settled = new Set<string>();
        for (const source of relations.keys()) {
            const path = new Map<string, number>();
            let url: string | undefined = source;
            while (url && !settled.has(url) && relations.has(url) && !path.has(url)) {
                path.set(url, path.size);
                url = relations.get(url);
            }
            if (url && path.has(url)) {
                report(`${kind}_loop`, 'The observed ' + kind + ' targets form a loop.', [...path.keys()].slice(path.get(url)));
            }
            for (const visited of path.keys()) settled.add(visited);
        }
    }
    for (const [source, firstHop] of redirects) {
        const secondHop = redirects.get(firstHop);
        if (secondHop && new Set([source, firstHop, secondHop]).size === 3) {
            report('redirect_chain', 'The crawl observed multiple redirect hops.', [source, firstHop, secondHop]);
        }
    }
    return { findings, graphCoverage: {
        status: links && complete && unobservedTargets === 0 ? 'observed' as const : 'incomplete' as const,
        unobservedTargets,
    } };
}
