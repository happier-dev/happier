import { describe, expect, it } from 'vitest';

import { buildJsonLd, jsonLdScript, richResultGaps } from './jsonLd';

describe('buildJsonLd', () => {
    it('builds a SoftwareApplication with offer and rating, dropping empty fields', () => {
        expect(
            buildJsonLd('SoftwareApplication', {
                name: 'Acme',
                description: '',
                applicationCategory: 'DeveloperApplication',
                operatingSystem: 'macOS, Windows, Linux',
                url: 'https://acme.dev',
                price: '0',
                priceCurrency: 'USD',
                ratingValue: '4.8',
                ratingCount: '120',
            }),
        ).toEqual({
            '@context': 'https://schema.org',
            '@type': 'SoftwareApplication',
            name: 'Acme',
            applicationCategory: 'DeveloperApplication',
            operatingSystem: 'macOS, Windows, Linux',
            url: 'https://acme.dev',
            offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
            aggregateRating: { '@type': 'AggregateRating', ratingValue: '4.8', ratingCount: '120' },
        });
    });

    it('builds an Organization with sameAs profiles from lines', () => {
        expect(
            buildJsonLd('Organization', { name: 'Acme', url: 'https://acme.dev', logo: '', sameAs: 'https://github.com/acme\n\n https://x.com/acme ' }),
        ).toEqual({
            '@context': 'https://schema.org',
            '@type': 'Organization',
            name: 'Acme',
            url: 'https://acme.dev',
            sameAs: ['https://github.com/acme', 'https://x.com/acme'],
        });
    });

    it('builds an Article with author and publisher nodes', () => {
        const node = buildJsonLd('Article', {
            headline: 'Hello',
            authorName: 'Ada',
            authorUrl: '',
            publisherName: 'Acme',
            publisherLogo: 'https://acme.dev/logo.png',
            datePublished: '2026-12-01',
        });
        expect(node).toMatchObject({
            '@type': 'Article',
            headline: 'Hello',
            author: { '@type': 'Person', name: 'Ada' },
            publisher: { '@type': 'Organization', name: 'Acme', logo: { '@type': 'ImageObject', url: 'https://acme.dev/logo.png' } },
            datePublished: '2026-12-01',
        });
        expect(node).not.toHaveProperty('dateModified');
    });

    it('builds FAQPage and BreadcrumbList from rows, skipping incomplete rows', () => {
        expect(
            buildJsonLd('FAQPage', {}, [
                { a: 'Is it free?', b: 'Yes.' },
                { a: 'Half', b: '' },
            ]),
        ).toEqual({
            '@context': 'https://schema.org',
            '@type': 'FAQPage',
            mainEntity: [{ '@type': 'Question', name: 'Is it free?', acceptedAnswer: { '@type': 'Answer', text: 'Yes.' } }],
        });
        expect(
            buildJsonLd('BreadcrumbList', {}, [
                { a: 'Home', b: 'https://acme.dev/' },
                { a: '', b: '' },
                { a: 'Docs', b: 'https://acme.dev/docs' },
            ]),
        ).toEqual({
            '@context': 'https://schema.org',
            '@type': 'BreadcrumbList',
            itemListElement: [
                { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://acme.dev/' },
                { '@type': 'ListItem', position: 2, name: 'Docs', item: 'https://acme.dev/docs' },
            ],
        });
    });
});

describe('jsonLdScript', () => {
    it('wraps valid JSON in a script tag and escapes < so the tag cannot be closed early', () => {
        const script = jsonLdScript({ '@type': 'Thing', name: '</script><b>' });
        expect(script.startsWith('<script type="application/ld+json">\n')).toBe(true);
        expect(script).not.toContain('</script><b>');
        const json = script.replace('<script type="application/ld+json">\n', '').replace(/\n<\/script>$/, '');
        expect(JSON.parse(json)).toEqual({ '@type': 'Thing', name: '</script><b>' });
    });
});

describe('richResultGaps', () => {
    it('names what Google needs for a software rich result', () => {
        expect(richResultGaps('SoftwareApplication', { name: 'Acme' }, [])).toEqual(['price', 'a rating (value and count)']);
        expect(richResultGaps('SoftwareApplication', { name: 'Acme', price: '0', ratingValue: '5', ratingCount: '3' }, [])).toEqual([]);
    });
    it('needs two complete breadcrumb items and a headline for an Article', () => {
        expect(richResultGaps('BreadcrumbList', {}, [{ a: 'Home', b: 'https://acme.dev' }])).toEqual(['at least two complete items']);
        expect(richResultGaps('Article', {}, [])).toEqual(['headline']);
        expect(richResultGaps('Organization', {}, [])).toEqual(['name']);
    });
});
