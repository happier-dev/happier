import { isPluginError } from '@happier-dev/plugin-sdk';
import { noindex } from './crawler.js';
import { readAuditSnapshot } from './history.js';
import { checkCrawlGraph, type Finding } from './checks.js';

type Snapshot = NonNullable<Awaited<ReturnType<typeof readAuditSnapshot>>>;
const retiredSchemas = new Set(['FAQPage', 'HowTo', 'SearchAction']);

export function auditCrawl(snapshot: Snapshot) {
    const findings: Finding[] = [];
    const fix = (code: string, message: string, urls: string[], severity: Finding['severity'] = 'Warning') =>
        findings.push({ kind: 'fix', code, message, urls, severity });
    const review = (code: string, message: string, urls: string[], severity: Finding['severity'] = 'Info') =>
        findings.push({ kind: 'review', code, message, urls, severity });
    const byTitle = new Map<string, string[]>();
    const byDescription = new Map<string, string[]>();
    for (const page of snapshot.pages) {
        const { url, statusCode, title, metaDescription, h1, ogTitle, ogDescription, ogImage, jsonLd, schemaTypes } = page;
        if (page.fetchError === 'inconclusive') {
            review('page_inconclusive', 'The host rate-limited the request or was temporarily unavailable.', [url]);
            continue;
        }
        if (statusCode !== null && statusCode >= 400) fix('http_error', `HTTP ${statusCode}`, [url], 'Critical');
        if (page.inSitemap && ((statusCode ?? 0) >= 300 || noindex(page.robotsMeta))) {
            fix('sitemap_mismatch', 'The sitemap lists a page that redirects, fails, or excludes indexing.', [url]);
        }
        if (statusCode === null || statusCode < 200 || statusCode >= 300) continue;
        if (noindex(page.robotsMeta)) fix('noindex', 'The page excludes indexing.', [url], 'Critical');
        if (page.canonicalUrl && (page.canonicalStatus !== null && page.canonicalStatus >= 400
            && ![429, 503].includes(page.canonicalStatus) || !/^https?:\/\//i.test(page.canonicalUrl))) {
            fix('broken_canonical', 'The canonical URL is invalid or returned an error.', [url], 'Critical');
        }
        if (!title) fix('missing_title', 'The page has no title.', [url]);
        else if (byTitle.has(title)) byTitle.get(title)!.push(url);
        else byTitle.set(title, [url]);
        if (!metaDescription) fix('missing_meta_description', 'The page has no meta description.', [url]);
        else if (byDescription.has(metaDescription)) byDescription.get(metaDescription)!.push(url);
        else byDescription.set(metaDescription, [url]);
        if (!h1) fix('missing_h1', 'The page has no H1.', [url]);
        if (!ogTitle || !ogDescription || !ogImage) review('missing_og_card', 'The social preview is missing an Open Graph title, description, or image.', [url]);
        if (jsonLd === 'absent') review('no_static_json_ld', 'Static JSON-LD was not detected in initial HTML.', [url]);
        if (jsonLd === 'invalid') fix('invalid_json_ld', 'A static JSON-LD block could not be parsed.', [url]);
        for (const type of schemaTypes) if (retiredSchemas.has(type)) {
            review('retired_schema', `${type} no longer produces its former rich result in Google Search.`, [url]);
        }
    }
    for (const urls of byTitle.values()) if (urls.length > 1) fix('duplicate_title', 'Pages share the same title.', urls);
    for (const urls of byDescription.values()) if (urls.length > 1) fix('duplicate_meta_description', 'Pages share the same meta description.', urls);
    for (const bot of snapshot.robots?.bots ?? []) if ((bot.purpose === 'ai_search' || String(bot.purpose) === 'search') && !bot.allowed) {
        fix('ai_search_bot_blocked', `${bot.agent} is blocked by robots.txt.`, [snapshot.crawl.servingUrl]);
    }
    if (snapshot.llms?.brokenLinks.length) fix('broken_llms_link', 'Links in llms.txt returned errors.', snapshot.llms.brokenLinks);
    if (snapshot.crawl.sitemapStatus === 'inconclusive') review('sitemap_inconclusive', 'Sitemap discovery was inconclusive.', [snapshot.crawl.servingUrl]);
    if (snapshot.llms?.status === 'inconclusive') review('llms_inconclusive', 'The llms.txt probe was inconclusive.', [snapshot.crawl.servingUrl]);
    const detailPruned = snapshot.pages.length < snapshot.crawl.pagesTotal;
    const graph = checkCrawlGraph({ pages: snapshot.pages, links: snapshot.links, root: snapshot.crawl.servingUrl,
        complete: !detailPruned && !snapshot.crawl.truncated && !snapshot.pages.some(page => page.fetchError || (page.statusCode ?? 0) >= 500),
        sitemapComplete: snapshot.crawl.sitemapStatus === 'present' });
    return { crawl: snapshot.crawl, robots: snapshot.robots,
        llms: snapshot.llms && { ...snapshot.llms, experimental: true as const },
        detailPruned, graphCoverage: graph.graphCoverage, findings: [...findings, ...graph.findings] };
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
