import { createHash } from 'node:crypto';
import { load, type CheerioAPI } from 'cheerio';
import { httpUrl } from './sites.js';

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

const normalizedText = (value: string | undefined) => value?.replace(/\s+/gu, ' ').trim() || null;
export const evidence = (value: string | undefined) => normalizedText(value)?.slice(0, 200) ?? null;

export function canonicalTargets(hrefs: readonly string[], documentUrl: string): string[] {
    return [...new Set(hrefs.flatMap(href => {
        const target = href.trim() ? httpUrl(href, documentUrl) : null;
        return target ? [target.href] : [];
    }))];
}

export function parsePage(html: string, url: string) {
    const $ = load(html);
    restoreStreamedContent($);
    $('[hidden], template').remove();
    const base = $('base[href]').first().attr('href');
    const documentUrl = (base && httpUrl(base, url)?.href) || url;
    const canonicals = canonicalTargets(
        $('link[rel~="canonical" i][href]').toArray().map(node => node.attribs.href), documentUrl,
    );
    const hreflang = $('link[rel~="alternate" i][hreflang][href]').toArray().flatMap(node => {
        const target = httpUrl(node.attribs.href, documentUrl);
        const language = node.attribs.hreflang.trim().toLowerCase();
        return target && language ? [{ language, url: target.href }] : [];
    });
    const meta = (name: string) => $(`meta[name="${name}" i]`).first().attr('content');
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
        analysis: { canonicals, hreflang, schemaIssues: schema.schemaIssues,
            contentDigest: content ? createHash('sha256').update(content).digest('hex') : null, fingerprint,
            emptyShell: !content && hasScript && $('body img, body video, body svg, body iframe, body canvas').length === 0 },
        title: normalizedText($('title').first().text()), metaDescription: normalizedText(meta('description')),
        canonicalUrl: canonicals.at(0) ?? null,
        h1: normalizedText($('h1').first().text()), robotsMeta: meta('robots') ?? null,
        ogTitle: normalizedText(og('title')), ogDescription: normalizedText(og('description')),
        ogImage: image?.trim() ? httpUrl(image, documentUrl)?.href ?? null : null,
        schemaTypes: schema.schemaTypes, jsonLd: schema.jsonLd,
        links: $('a[href]').toArray().flatMap(node => {
            const target = httpUrl(node.attribs.href, documentUrl);
            return target ? [target.href] : [];
        }),
    };
}
