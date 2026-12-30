import { createHash } from 'node:crypto';
import { load, type CheerioAPI } from 'cheerio';
import { httpUrl } from './sites.js';
import { canonicalTargets, evidence, normalizedText } from './pageEvidence.js';

export { canonicalTargets, evidence } from './pageEvidence.js';

const segmentId = /^(.*)S:[\da-f]+$/i;
const placeholderId = /^(.*)P:[\da-f]+$/i;
const boundaryId = /^(.*)B:[\da-f]+$/i;

function restoreStreamedContent($: CheerioAPI) {
    const byId = new Map($('[id]').toArray().map(node => [node.attribs.id, node]));
    for (const script of $('script:not([src])')) {
        // Match literal instructions. Never execute the document's JavaScript.
        for (const [, instruction, first, second, styles] of $(script).text().matchAll(
            /"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|`(?:[^`\\]|\\[\s\S])*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*|(?:^|;)\s*\$(RS|RC|RR)\(\s*"([\w:.\-]+)"\s*,\s*"([\w:.\-]+)"\s*(?:,\s*(\[(?:[[\],\s]|"(?:[^"\\]|\\.)*")*\])\s*)?\)(?=\s*(?:;|$))/g,
        )) {
            if (!instruction || (instruction === 'RR') !== (styles !== undefined)) continue;
            const insertion = instruction === 'RS';
            const segmentKey = insertion ? first : second;
            const markerKey = insertion ? second : first;
            const segment = byId.get(segmentKey);
            const marker = byId.get(markerKey);
            const segmentPrefix = segmentId.exec(segmentKey)?.[1];
            const markerPrefix = (insertion ? placeholderId : boundaryId).exec(markerKey)?.[1];
            if (segmentPrefix === undefined || segmentPrefix !== markerPrefix || !segment?.parent || !marker?.parent
                || marker.name !== 'template' || !Object.hasOwn(segment.attribs, 'hidden') || $(segment).find(marker).length) continue;
            if (!insertion) {
                const start = marker.prev;
                if (start?.type !== 'comment' || start.data !== '$?' && start.data !== '$~') continue;
                let depth = 0;
                let end = marker.next;
                for (; end; end = end.next) {
                    if (end.type !== 'comment') continue;
                    if (end.data === '/$') {
                        if (depth === 0) break;
                        depth--;
                    } else if (/^\$(?:[?!~])?$/.test(end.data)) depth++;
                }
                if (!end) continue;
                for (let sibling = marker.next; sibling && sibling !== end;) {
                    const next = sibling.next;
                    $(sibling).remove();
                    sibling = next;
                }
                start.data = '$';
            }
            $(marker).replaceWith($(segment).contents());
            $(segment).remove();
            byId.delete(segmentKey);
            byId.delete(markerKey);
        }
    }
}

function structuredData($: CheerioAPI) {
    const types = new Set<string>();
    const schemaIssues = new Set<string>();
    let status: 'absent' | 'present' | 'invalid' = 'absent';
    for (const script of $('script[type="application/ld+json"]')) {
        try {
            const root: unknown = JSON.parse($(script).text());
            if (!root || typeof root !== 'object') { status = 'invalid'; continue; }
            if (status === 'absent') status = 'present';
            const pending = [root];
            while (pending.length) {
                const node = pending.pop();
                if (typeof node !== 'object' || node === null) continue;
                if (!Array.isArray(node) && '@type' in node) {
                    const type = node['@type'];
                    for (const entry of Array.isArray(type) ? type : [type]) {
                        if (typeof entry !== 'string') continue;
                        const kind = entry.replace(/^https?:\/\/schema\.org\//, '');
                        types.add(kind);
                        const fields = node as Record<string, unknown>;
                        const required = kind === 'Organization' ? ['name', 'sameAs']
                            : ['Article', 'NewsArticle', 'BlogPosting'].includes(kind) ? ['headline', 'author', 'datePublished']
                            : kind === 'Product' ? ['name'] : [];
                        for (const field of required) {
                            const value = fields[field];
                            const present = field === 'sameAs'
                                ? (Array.isArray(value) ? value : [value]).some(link => typeof link === 'string' && httpUrl(link))
                                : typeof value === 'string' ? Boolean(value.trim()) : Boolean(value);
                            if (!present) schemaIssues.add(kind + '.' + field);
                        }
                        if (kind === 'Product' && !fields.offers && !fields.review && !fields.aggregateRating) {
                            schemaIssues.add('Product.offers_or_reviews');
                        }
                    }
                }
                for (const child of Object.values(node)) pending.push(child);
            }
        } catch { status = 'invalid'; }
    }
    return { schemaTypes: [...types].sort(), jsonLd: status, schemaIssues: [...schemaIssues].sort() };
}

type DomEdge = Readonly<{
    sourceUrl: string; targetUrl: string; anchor: string | null; rel: readonly string[];
    nofollow: boolean; landmark: string | null; domPath: string; origin: 'raw';
}>;
export type CrawlDomEdge = DomEdge & (
    { kind: 'link' | 'resource' | 'canonical' } | { kind: 'hreflang'; language: string }
);

const IGNORED_LINK_ANCESTORS = new Set(['script', 'style', 'noscript']);
const LANDMARK_TAGS = new Set(['header', 'nav', 'main', 'aside', 'footer']);
const LANDMARK_ROLES = new Set(['banner', 'navigation', 'main', 'complementary', 'contentinfo']);

function documentEdges($: CheerioAPI, sourceUrl: string, documentUrl: string): CrawlDomEdge[] {
    const edges: CrawlDomEdge[] = [];
    const nodes = $('a[href], link[href], [src], video[poster], object[data]').toArray();
    type DomElement = (typeof nodes)[number];
    const paths = new Map<DomElement, string>();
    const positions = new Map<DomElement, number>();
    const ignoredCache = new Map<DomElement, boolean>();
    const landmarkCache = new Map<DomElement, string | null>();
    const isElementNode = (candidate: unknown): candidate is DomElement => (
        candidate !== null && typeof candidate === 'object' && 'attribs' in candidate
        && 'name' in candidate && typeof (candidate as { name: unknown }).name === 'string'
    );
    const parentElementOf = (node: DomElement): DomElement | null => (
        isElementNode(node.parent) ? node.parent : null
    );
    const isInsideIgnoredTag = (node: DomElement): boolean => {
        const trail: DomElement[] = [];
        let cursor: DomElement | null = node;
        let result = false;
        while (cursor !== null) {
            const cached = ignoredCache.get(cursor);
            if (cached !== undefined) {
                result = cached;
                break;
            }
            if (IGNORED_LINK_ANCESTORS.has(cursor.name)) {
                result = true;
                ignoredCache.set(cursor, true);
                break;
            }
            trail.push(cursor);
            cursor = parentElementOf(cursor);
        }
        for (const item of trail) ignoredCache.set(item, result);
        return result;
    };
    const resolveLandmarkName = (node: DomElement): string | null => {
        const trail: DomElement[] = [];
        let cursor: DomElement | null = node;
        let result: string | null = null;
        while (cursor !== null) {
            const cached = landmarkCache.get(cursor);
            if (cached !== undefined) {
                result = cached;
                break;
            }
            const role = cursor.attribs?.role;
            if (LANDMARK_TAGS.has(cursor.name) || (role !== undefined && LANDMARK_ROLES.has(role))) {
                result = role ?? cursor.name;
                landmarkCache.set(cursor, result);
                break;
            }
            trail.push(cursor);
            cursor = parentElementOf(cursor);
        }
        for (const item of trail) landmarkCache.set(item, result);
        return result;
    };
    const resolveDomPath = (node: DomElement): string => {
        const existing = paths.get(node);
        if (existing !== undefined) return existing;
        const missing: DomElement[] = [];
        let cursor: DomElement | null = node;
        let domPath = '';
        while (cursor !== null) {
            const knownPath = paths.get(cursor);
            if (knownPath !== undefined) {
                domPath = knownPath;
                break;
            }
            missing.push(cursor);
            cursor = parentElementOf(cursor);
        }
        for (let i = missing.length - 1; i >= 0; i -= 1) {
            const ancestor = missing[i]!;
            if (!positions.has(ancestor)) {
                const parent = ancestor.parent;
                if (parent && 'children' in parent && Array.isArray(parent.children)) {
                    const counts = new Map<string, number>();
                    for (const child of parent.children) {
                        if (!isElementNode(child)) continue;
                        const count = (counts.get(child.name) ?? 0) + 1;
                        counts.set(child.name, count);
                        positions.set(child, count);
                    }
                } else {
                    positions.set(ancestor, 1);
                }
            }
            const step = ancestor.name + ':nth-of-type(' + (positions.get(ancestor) ?? 1) + ')';
            domPath = domPath ? domPath + ' > ' + step : step;
            paths.set(ancestor, domPath);
        }
        return domPath;
    };
    for (const node of nodes) {
        const { href, src, poster, data } = node.attribs;
        const rawRel = node.attribs.rel;
        const rel = rawRel ? rawRel.trim().toLowerCase().split(/\s+/).filter(Boolean) : [];
        const language = node.attribs.hreflang?.trim().toLowerCase();
        const observations: ({ kind: 'link' | 'resource' | 'canonical'; targetUrl: string }
            | { kind: 'hreflang'; targetUrl: string; language: string })[] = [];
        if (href !== undefined && node.name === 'a' && !isInsideIgnoredTag(node)) {
            const target = httpUrl(href, documentUrl);
            if (target) observations.push({ kind: 'link', targetUrl: target.href });
        }
        if (href !== undefined && node.name === 'link') {
            if (rel.includes('canonical')) {
                for (const targetUrl of canonicalTargets([href], documentUrl)) observations.push({ kind: 'canonical', targetUrl });
            }
            if (rel.includes('alternate') && language) {
                const target = httpUrl(href, documentUrl);
                if (target) observations.push({ kind: 'hreflang', targetUrl: target.href, language });
            }
        }
        const resourceHref = node.name === 'link' && !rel.includes('canonical') && !(rel.includes('alternate') && language) ? href : undefined;
        for (const address of [resourceHref, src, node.name === 'video' ? poster : undefined, node.name === 'object' ? data : undefined]) {
            const target = address?.trim() ? httpUrl(address, documentUrl) : null;
            if (target) observations.push({ kind: 'resource', targetUrl: target.href });
        }
        if (!observations.length) continue;
        const landmarkName = resolveLandmarkName(node);
        const domPath = resolveDomPath(node);
        const nofollow = rel.includes('nofollow');
        let anchorText: string | null | undefined;
        for (const observation of observations) {
            if (observation.kind === 'link' && anchorText === undefined) {
                anchorText = evidence($(node).text());
            }
            edges.push({
                ...observation, sourceUrl, anchor: observation.kind === 'link' ? anchorText! : null,
                rel, nofollow, landmark: landmarkName,
                domPath, origin: 'raw',
            });
        }
    }
    return edges;
}

export function parsePage(html: string, url: string) {
    const $ = load(html);
    restoreStreamedContent($);
    $('[hidden], template').remove();
    const base = $('base[href]').first().attr('href');
    const documentUrl = (base && httpUrl(base, url)?.href) || url;
    const edges = documentEdges($, url, documentUrl);
    const canonicals = [...new Set(edges.flatMap(edge => edge.kind === 'canonical' ? [edge.targetUrl] : []))];
    const hreflang = edges.flatMap(edge => edge.kind === 'hreflang' ? [{ language: edge.language, url: edge.targetUrl }] : []);
    const meta = (name: string) => $(`meta[name="${name}" i]`).first().attr('content');
    const robotsMeta = $('meta[name="robots" i]').map((_, tag) => $(tag).attr('content')).get().join(', ') || null;
    const og = (property: string) => $(`meta[property="og:${property}" i]`).first().attr('content');
    const image = og('image');
    const schema = structuredData($);
    const hasScript = $('script:not([type="application/ld+json"])').length > 0;
    $('script, style, noscript').remove();
    const content = normalizedText($('main, article').first().text() || $('body').text())?.toLowerCase();
    const words = content?.match(/[\p{L}\p{N}]+/gu) ?? [];
    const votes = new Int32Array(32);
    if (words.length >= 5) {
        const shingles = new Set(words.slice(2).map((word, i) => words[i] + ' ' + words[i + 1] + ' ' + word));
        for (const shingle of shingles) {
            const hash = createHash('sha256').update(shingle).digest().readUInt32LE();
            for (let bit = 0; bit < 32; bit++) votes[bit] += (hash >>> bit) & 1 ? 1 : -1;
        }
    }
    const fingerprint = words.length >= 5
        ? votes.reduce((hash, vote, bit) => vote > 0 ? hash | (1 << bit) : hash, 0) : null;
    return {
        analysis: { canonicals, hreflang, edges, schemaIssues: schema.schemaIssues,
            contentDigest: content ? createHash('sha256').update(content).digest('hex') : null, fingerprint,
            emptyShell: !content && hasScript && $('body img, body video, body svg, body iframe, body canvas').length === 0 },
        title: normalizedText($('title').first().text()), metaDescription: normalizedText(meta('description')),
        canonicalUrl: canonicals.at(0) ?? null,
        h1: normalizedText($('h1').first().text()), robotsMeta,
        ogTitle: normalizedText(og('title')), ogDescription: normalizedText(og('description')),
        ogImage: image?.trim() ? httpUrl(image, documentUrl)?.href ?? null : null,
        schemaTypes: schema.schemaTypes, jsonLd: schema.jsonLd,
        links: edges.flatMap(edge => edge.kind === 'link' ? [edge.targetUrl] : []),
    };
}
