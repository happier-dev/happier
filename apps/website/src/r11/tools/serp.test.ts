import { describe, expect, it } from 'vitest';

import { buildMetaTags, displayUrl, truncateToWidth } from './serp';

/** One unit per character: makes the pixel budget a character budget for the test. */
const perChar = (text: string) => text.length;

describe('truncateToWidth', () => {
    it('returns text that fits unchanged', () => {
        expect(truncateToWidth('short title', 20, perChar)).toEqual({ text: 'short title', truncated: false });
    });

    it('cuts at the last whole word that fits with an ellipsis, like Google', () => {
        expect(truncateToWidth('The quick brown fox jumps', 14, perChar)).toEqual({ text: 'The quick …', truncated: true });
    });

    it('cuts mid-word when one word is longer than the budget', () => {
        expect(truncateToWidth('Supercalifragilistic', 8, perChar)).toEqual({ text: 'Superca…', truncated: true });
    });
});

describe('displayUrl', () => {
    it('renders a Google-style breadcrumb from a URL', () => {
        expect(displayUrl('https://www.acme.dev/docs/getting-started/')).toEqual({ host: 'acme.dev', crumbs: ['docs', 'getting-started'] });
    });
    it('tolerates a missing scheme and junk', () => {
        expect(displayUrl('acme.dev/a')).toEqual({ host: 'acme.dev', crumbs: ['a'] });
        expect(displayUrl('')).toEqual({ host: 'example.com', crumbs: [] });
    });
});

describe('buildMetaTags', () => {
    it('emits title, description, Open Graph and X tags, escaping HTML', () => {
        const tags = buildMetaTags({
            title: 'Fast & "safe" <builds>',
            description: 'Ship it.',
            url: 'https://acme.dev/',
            siteName: 'Acme',
            image: 'https://acme.dev/og.png',
        });
        expect(tags).toContain('<title>Fast &amp; &quot;safe&quot; &lt;builds&gt;</title>');
        expect(tags).toContain('<meta name="description" content="Ship it." />');
        expect(tags).toContain('<link rel="canonical" href="https://acme.dev/" />');
        expect(tags).toContain('<meta property="og:image" content="https://acme.dev/og.png" />');
        expect(tags).toContain('<meta name="twitter:card" content="summary_large_image" />');
    });

    it('exports absolute canonical and Open Graph URLs for the scheme-less preview', () => {
        const url = ' example.com/docs ';
        const tags = buildMetaTags({ title: '', description: '', url, siteName: '', image: '' });
        expect(displayUrl(url)).toEqual({ host: 'example.com', crumbs: ['docs'] });
        expect(tags).toContain('<link rel="canonical" href="https://example.com/docs" />');
        expect(tags).toContain('<meta property="og:url" content="https://example.com/docs" />');
    });

    it('omits tags for empty fields and uses a small X card without an image', () => {
        const tags = buildMetaTags({ title: 'T', description: '', url: '', siteName: '', image: '' });
        expect(tags).not.toContain('og:image');
        expect(tags).not.toContain('name="description"');
        expect(tags).not.toContain('canonical');
        expect(tags).toContain('content="summary"');
    });
});
