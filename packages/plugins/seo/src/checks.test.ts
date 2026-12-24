import { expect, it } from 'vitest';
import { checkCrawlGraph } from './checks.js';
import { parsePage } from './html.js';

it('keeps the typed DOM observation with an internal link finding', () => {
    const sourceUrl = 'https://docs.example/';
    const targetUrl = new URL('/gone', sourceUrl).href;
    const metadata = '<link rel="canonical" href="/"><link rel="alternate" hreflang="fr" href="/fr">';
    const { links, ...page } = parsePage(
        '<html><head>' + metadata + '</head><body><nav><a href="/gone" rel="nofollow">Old docs</a></nav>' +
        '<main><img src="/diagram.png"></main></body></html>', sourceUrl);
    const fetched = { ...page, url: sourceUrl, statusCode: 200, fetchError: null, redirectUrl: null,
        inSitemap: false, canonicalStatus: null, ttfbMs: null, fetchedAt: 0 };
    const result = checkCrawlGraph({ pages: [fetched, { ...fetched, url: targetUrl, statusCode: 404, analysis: undefined }],
        links: links.map(target => ({ source_url: sourceUrl, target_url: target })), root: sourceUrl,
        complete: true, sitemapComplete: false });
    expect(page.analysis).toMatchObject({ edges: expect.arrayContaining([
        expect.objectContaining({ kind: 'canonical', targetUrl: sourceUrl }),
        expect.objectContaining({ kind: 'hreflang', language: 'fr', targetUrl: new URL('/fr', sourceUrl).href }),
        expect.objectContaining({ kind: 'resource', targetUrl: new URL('/diagram.png', sourceUrl).href }),
    ]) });
    expect(result.findings).toContainEqual(expect.objectContaining({ code: 'broken_internal_link', evidence: [
        { kind: 'link', sourceUrl, targetUrl, anchor: 'Old docs', rel: ['nofollow'], nofollow: true, landmark: 'nav',
            domPath: 'html:nth-of-type(1) > body:nth-of-type(1) > nav:nth-of-type(1) > a:nth-of-type(1)', origin: 'raw' },
    ] }));
});

it('follows observed redirects before it calls a language return link missing', () => {
    const root = 'https://docs.example/';
    const observed = (path: string, alternates: string[], redirect?: string) => {
        const url = new URL(path, root).href;
        const { links: _links, ...page } = parsePage('<html><head>' + alternates.map((href, index) =>
            `<link rel="alternate" hreflang="${['en', 'es', 'fr'][index]}" href="${href}">`).join('') +
            '</head><body>' + path + '</body></html>', url);
        return { ...page, url, statusCode: redirect ? 307 : 200, fetchError: null,
            redirectUrl: redirect ? new URL(redirect, root).href : null, inSitemap: false,
            canonicalStatus: null, ttfbMs: null, fetchedAt: 0, ...(redirect ? { analysis: undefined } : {}) };
    };
    const { findings } = checkCrawlGraph({ pages: [
        observed('/', ['/', '/es', '/fr']), observed('/es', [], '/es/'), observed('/fr', [], '/fr/'),
        observed('/es/', ['/', '/es', '/fr']), observed('/fr/', []),
    ], links: [], root, complete: true, sitemapComplete: false });
    expect(findings.filter(({ code }) => code === 'hreflang_not_reciprocal').map(({ urls }) => urls)).toEqual([
        [root, new URL('/fr/', root).href], [new URL('/es/', root).href, new URL('/fr/', root).href],
    ]);
});
