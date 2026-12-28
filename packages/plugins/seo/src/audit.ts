import { isPluginError } from '@happier-dev/plugin-sdk';
import { noindex } from './robots.js';
import type { readAuditSnapshot } from './crawlRepository.js';
import { checkCrawlGraph, seoFindingFor, type Finding } from './checks.js';
import { SEO_CHECKS, isSeoCheckCode, type SeoCheckPolicy } from './checkRegistry.js';
import { analyzeLinkGraph } from './analyzeLinkGraph.js';

type Snapshot = NonNullable<Awaited<ReturnType<typeof readAuditSnapshot>>>;
const retiredSchemas = new Set(['FAQPage', 'HowTo', 'SearchAction']);

export function auditCrawl(snapshot: Snapshot, rules: readonly SeoCheckPolicy[] = []) {
    const findings: Finding[] = [];
    const report = (...input: Parameters<typeof seoFindingFor>) => findings.push(seoFindingFor(...input));
    const byTitle = new Map<string, string[]>();
    const byDescription = new Map<string, string[]>();
    for (const page of snapshot.pages) {
        const { url, statusCode, title, metaDescription, h1, ogTitle, ogDescription, ogImage, jsonLd, schemaTypes } = page;
        if (page.fetchError === 'inconclusive') {
            report('page_inconclusive', 'The host rate-limited the request or was temporarily unavailable.', [url]);
            continue;
        }
        if (statusCode !== null && statusCode >= 400) report('http_error', `HTTP ${statusCode}`, [url]);
        if (page.inSitemap && ((statusCode ?? 0) >= 300 || noindex(page.robotsMeta))) {
            report('sitemap_mismatch', 'The sitemap lists a page that redirects, fails, or excludes indexing.', [url]);
        }
        if (statusCode === null || statusCode < 200 || statusCode >= 300) continue;
        // Only HTML is analyzed. A linked file, such as a PDF, has no title or description to judge.
        if (!page.analysis) continue;
        if (noindex(page.robotsMeta)) report('noindex', 'The page excludes indexing.', [url]);
        if (page.canonicalUrl && (page.canonicalStatus !== null && page.canonicalStatus >= 400
            && ![429, 503].includes(page.canonicalStatus) || !/^https?:\/\//i.test(page.canonicalUrl))) {
            report('broken_canonical', 'The canonical URL is invalid or returned an error.', [url]);
        }
        if (!title) report('missing_title', 'The page has no title.', [url]);
        else if (byTitle.has(title)) byTitle.get(title)!.push(url);
        else byTitle.set(title, [url]);
        if (!metaDescription) report('missing_meta_description', 'The page has no meta description.', [url]);
        else if (byDescription.has(metaDescription)) byDescription.get(metaDescription)!.push(url);
        else byDescription.set(metaDescription, [url]);
        if (!h1) report('missing_h1', 'The page has no H1.', [url]);
        if (!ogTitle || !ogDescription || !ogImage) report('missing_og_card', 'The social preview is missing an Open Graph title, description, or image.', [url]);
        if (jsonLd === 'absent') report('no_static_json_ld', 'Static JSON-LD was not detected in initial HTML.', [url]);
        if (jsonLd === 'invalid') report('invalid_json_ld', 'A static JSON-LD block could not be parsed.', [url]);
        for (const type of schemaTypes) if (retiredSchemas.has(type)) {
            report('retired_schema', `${type} no longer produces its former rich result in Google Search.`, [url]);
        }
    }
    for (const urls of byTitle.values()) if (urls.length > 1) report('duplicate_title', 'Pages share the same title.', urls);
    for (const urls of byDescription.values()) if (urls.length > 1) report('duplicate_meta_description', 'Pages share the same meta description.', urls);
    for (const bot of snapshot.robots?.bots ?? []) if ((bot.purpose === 'ai_search' || String(bot.purpose) === 'search') && !bot.allowed) {
        report('ai_search_bot_blocked', `${bot.agent} is blocked by robots.txt.`, [snapshot.crawl.servingUrl]);
    }
    if (snapshot.llms?.brokenLinks.length) report('broken_llms_link', 'Links in llms.txt returned errors.', snapshot.llms.brokenLinks);
    // A sitemap longer than the crawl's limits was read as far as they allow; the crawl already says that it stopped early.
    const readToLimit = snapshot.crawl.truncated && snapshot.pages.some(page => page.inSitemap);
    if (snapshot.crawl.sitemapStatus === 'inconclusive' && !readToLimit) report('sitemap_inconclusive', 'Sitemap discovery was inconclusive.', [snapshot.crawl.servingUrl]);
    if (snapshot.llms?.status === 'inconclusive') report('llms_inconclusive', 'The llms.txt probe was inconclusive.', [snapshot.crawl.servingUrl]);
    const detailPruned = snapshot.pages.length < snapshot.crawl.pagesTotal;
    const graph = checkCrawlGraph({ pages: snapshot.pages, links: snapshot.links, root: snapshot.crawl.servingUrl,
        complete: !detailPruned && !snapshot.crawl.truncated && !snapshot.pages.some(page => page.fetchError || (page.statusCode ?? 0) >= 500),
        sitemapComplete: snapshot.crawl.sitemapStatus === 'present' });
    const policy = new Map(rules.map(rule => [rule.code, rule]));
    const byUrl = new Map(snapshot.pages.map(page => [page.url, page]));
    const occurrences = [...findings, ...graph.findings].flatMap(finding => {
        const rule = policy.get(finding.code);
        if (rule?.enabled === false) return [];
        const guidance = isSeoCheckCode(finding.code) ? SEO_CHECKS[finding.code] : undefined;
        const evidence = finding.evidence ?? finding.urls.flatMap(url => {
            const page = byUrl.get(url);
            return page ? [{ kind: 'page' as const, url, statusCode: page.statusCode }] : [];
        });
        return [{ ...finding, severity: rule?.severity ?? finding.severity, evidence,
            ...(guidance ? { guidance: { why: guidance.why, fix: guidance.fix } } : {}) }];
    });
    const analysis = {
        status: graph.graphCoverage.status === 'observed' ? 'done' as const : 'partial' as const,
        edgeEvidenceComplete: snapshot.pages.filter(page => page.analysis).every(
            page => page.analysis?.edges !== undefined && !page.analysis.edgesTruncated,
        ),
        pages: snapshot.links ? analyzeLinkGraph([...byUrl.keys()], graph.root, snapshot.links) : [],
    };
    return { crawl: snapshot.crawl, robots: snapshot.robots,
        llms: snapshot.llms && { ...snapshot.llms, experimental: true as const },
        detailPruned, graphCoverage: graph.graphCoverage, analysis, findings: occurrences };
}

export type AuditSourceError = { source: string; code: string };

export async function collectAuditSource<T>(
    source: string, failures: AuditSourceError[], signal: AbortSignal, read: () => T | Promise<T>,
): Promise<T | undefined> {
    try {
        signal.throwIfAborted();
        return await read();
    } catch (error) {
        signal.throwIfAborted();
        failures.push({ source, code: isPluginError(error) ? error.code : 'seo_audit_source_failed' });
        return undefined;
    }
}
