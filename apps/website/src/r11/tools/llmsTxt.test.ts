import { describe, expect, it } from 'vitest';

import { AI_BOTS, buildLlmsTxt, buildRobotsTxt, parseLinkLines } from './llmsTxt';

describe('llms.txt', () => {
    it('follows the llmstxt.org shape: H1, blockquote summary, H2 link sections, Optional last', () => {
        const text = buildLlmsTxt({
            name: 'Acme Docs',
            summary: 'Acme is a build tool for monorepos.',
            details: 'Use the quickstart first.',
            sections: [
                { title: 'Docs', links: parseLinkLines('Quickstart | https://acme.dev/start | Install and first build\nAPI | https://acme.dev/api') },
                { title: 'Optional', links: parseLinkLines('Blog | https://acme.dev/blog') },
            ],
        });
        expect(text).toBe(
            [
                '# Acme Docs',
                '',
                '> Acme is a build tool for monorepos.',
                '',
                'Use the quickstart first.',
                '',
                '## Docs',
                '',
                '- [Quickstart](https://acme.dev/start): Install and first build',
                '- [API](https://acme.dev/api)',
                '',
                '## Optional',
                '',
                '- [Blog](https://acme.dev/blog)',
                '',
            ].join('\n'),
        );
    });

    it('drops empty sections and blank or URL-less link lines', () => {
        const links = parseLinkLines('\n  \nNo url here\n | https://x.dev/a\nB | https://x.dev/b\n');
        expect(links).toEqual([
            { title: 'https://x.dev/a', url: 'https://x.dev/a', note: '' },
            { title: 'B', url: 'https://x.dev/b', note: '' },
        ]);
        const text = buildLlmsTxt({ name: 'X', summary: '', details: '', sections: [{ title: 'Empty', links: [] }] });
        expect(text).toBe('# X\n');
    });

    it('keeps a summary on one blockquote line', () => {
        expect(buildLlmsTxt({ name: 'X', summary: 'one\ntwo', details: '', sections: [] })).toBe('# X\n\n> one two\n');
    });
});

describe('robots.txt', () => {
    it('gives every offered bot its own group in catalog order, then the default group and sitemap', () => {
        const text = buildRobotsTxt({
            bots: { GPTBot: 'block', ClaudeBot: 'allow', PerplexityBot: 'allow', 'OAI-SearchBot': 'allow', 'Google-Extended': 'block' },
            privatePaths: ['/admin', 'drafts/'],
            sitemapUrl: 'https://acme.dev/sitemap.xml',
        });
        expect(text).toBe(
            [
                'User-agent: GPTBot',
                'Disallow: /',
                '',
                'User-agent: OAI-SearchBot',
                'Disallow: /admin',
                'Disallow: /drafts/',
                '',
                'User-agent: ClaudeBot',
                'Disallow: /admin',
                'Disallow: /drafts/',
                '',
                'User-agent: PerplexityBot',
                'Disallow: /admin',
                'Disallow: /drafts/',
                '',
                'User-agent: Google-Extended',
                'Disallow: /',
                '',
                'User-agent: *',
                'Disallow: /admin',
                'Disallow: /drafts/',
                '',
                'Sitemap: https://acme.dev/sitemap.xml',
                '',
            ].join('\n'),
        );
    });

    it('offers exactly the five AI crawlers, each with a stated purpose', () => {
        expect(AI_BOTS.map((bot) => bot.token)).toEqual(['GPTBot', 'OAI-SearchBot', 'ClaudeBot', 'PerplexityBot', 'Google-Extended']);
        for (const bot of AI_BOTS) expect(bot.purpose.length).toBeGreaterThan(20);
    });

    it('blocks the root for both named crawlers and the wildcard without a conflicting allow', () => {
        const text = buildRobotsTxt({ bots: { GPTBot: 'block' }, privatePaths: ['/'], sitemapUrl: '' });
        const groups = text.trim().split('\n\n');
        expect(groups).toHaveLength(AI_BOTS.length + 1);
        for (const group of groups) expect(group.split('\n').slice(1)).toEqual(['Disallow: /']);
    });

    it('omits the Sitemap line when no sitemap is given', () => {
        const text = buildRobotsTxt({ bots: {}, privatePaths: [], sitemapUrl: ' ' });
        expect(text).not.toContain('Sitemap:');
        expect(text.startsWith('User-agent: GPTBot\nAllow: /\n')).toBe(true);
    });
});
