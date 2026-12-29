import { describe, expect, it, vi } from 'vitest';

import * as markdownSyntax from '../markdown/markdownSyntax';

import { parseMarkdown } from '../markdown/parseMarkdown';
import { artifactDocumentMarkdown } from './artifactCodeLanguage';
import { renderPublicTextHtml } from './publicTextHtml';

describe('renderPublicTextHtml', () => {
    it('reads a prose document as Markdown under the page title, without markup or actionable unsafe links', () => {
        const html = renderPublicTextHtml('# Plan\n\n- one\n  - nested\n- two\n\n<img src=x onerror=alert(1)> [go](javascript:alert(2))',
            { title: 'Plan.md', mime: undefined });
        expect(html).toContain('<h2>Plan</h2>');
        expect(html).toContain('<ul><li>one<ul><li>nested</li></ul></li><li>two</li></ul>');
        expect(html).not.toMatch(/<img|href/u);
    });

    it('renders titled links with balanced destinations in prose and tables', () => {
        const link = '[Plant](https://example.com/wiki/Plant_(botany)?a=1&b=2 "Background")';
        const expected = '<a href="https://example.com/wiki/Plant_(botany)?a=1&amp;b=2"';
        const html = renderPublicTextHtml(`${link} [plain](http://example.com/path_(part) "Details")\n\n| Topic |\n| --- |\n| ${link} |`);
        expect(html.split(expected)).toHaveLength(3);
        expect(html.match(/>Plant<\/a>/g)).toHaveLength(2);
        expect(html).toContain(' plain</p>');
        expect(html).not.toContain('Background');
    });

    it('links only HTTPS reference destinations in the public document', () => {
        const html = renderPublicTextHtml(
            '[safe][] [web][http] [a [b]][script] [undefined]\n\n'
            + '[safe]: https://example.test/guide\n[http]: http://example.test/\n[script]: javascript:alert(1)',
        );
        expect(html).toBe('<p><a href="https://example.test/guide" target="_blank" rel="noopener noreferrer">safe</a>'
            + ' [web][http] [a [b]][script] [undefined]</p>\n'
            + '<p>[http]: http://example.test/</p>\n<p>[script]: javascript:alert(1)</p>');
    });

    it('preserves the sources list while hiding only the HTTPS definitions resolved by links in the prose or table', () => {
        const html = renderPublicTextHtml(
            '[first][used] [web][http] [local][file] `example [do not use][4]`\n\n'
            + '| Topic |\n| --- |\n| [in the table][table] |\n\n'
            + 'Sources:\n\n[1]: https://a.org\n[2]: http://b.org\n'
            + '[used]: https://a.org\n[table]: https://example.test/table\n[4]: https://example.test/literal\n'
            + '[http]: http://example.test/prose\n[file]: file:///docs/guide.md',
        );
        expect(html).toContain('>first</a>');
        expect(html).toContain('>in the table</a>');
        expect(html).not.toContain('[used]:');
        expect(html).not.toContain('[table]:');
        expect(html).toContain('Sources:');
        expect(html).toContain('[1]:');
        expect(html).toContain('[2]: http://b.org');
        expect(html).toContain('[4]:');
        expect(html).toContain('[web][http] [local][file]');
        expect(html).toContain('[http]: http://example.test/prose');
        expect(html).toContain('[file]: file:///docs/guide.md');
        expect(html).not.toMatch(/href="(?:http:|file:)/u);
    });

    it.each(['Range [0, 10) is in ', 'Note [draft: see '])('links the reference after literal brackets in %s', prefix => {
        const address = 'https://example.test/spec';
        const html = renderPublicTextHtml(`${prefix}[the spec][n].\n\n[n]: ${address}`);
        expect(html).toContain(`${prefix}<a href="${address}"`);
        expect(html).toContain('>the spec</a>.');
        expect(html).not.toContain('[n]:');
    });

    it.each([
        ['See [the user\nguide] now.', 'the user guide'],
        ['[the user\nguide][n]', 'n'],
    ])('keeps the source address visible or linked when the reference spans lines in %j', (prose, label) => {
        const address = 'https://example.test/guide';
        const html = renderPublicTextHtml(`${prose}\n\n[${label}]: ${address}`);
        expect(html).toContain(address);
    });

    it('keeps bracketed prose and footnotes visible and out of reference destinations', () => {
        const html = renderPublicTextHtml(
            '[owner][Alice] [task][TODO] [footnote][^safe] [report][good]\n\n'
            + '[Alice]: hello\n[TODO]: later\n[^1]: Note\n[^safe]: <https://example.test/footnote>\n[good]: <https://example.test/report>',
        );
        expect(html).toContain('[owner][Alice] [task][TODO] [footnote][^safe]');
        expect(html).toContain('>report</a>');
        expect(html).toContain('[Alice]: hello');
        expect(html).toContain('[TODO]: later');
        expect(html).toContain('[^1]: Note');
        expect(html).toContain('[^safe]:');
        expect(html).not.toContain('>footnote</a>');
        expect(html).not.toContain('[good]:');
    });

    it('does bounded grammar work for nested pairs that already contain a defined reference', () => {
        const parse = vi.spyOn(markdownSyntax, 'parseMarkdownSyntax');
        try {
            for (const depth of [40, 800]) {
                parse.mockClear();
                const html = renderPublicTextHtml('['.repeat(depth) + 'a' + '][n]'.repeat(depth)
                    + '\n\n[n]: https://example.test/\n\n[outer [word]][n]');
                expect(parse.mock.calls.length, `at nesting depth ${depth}`).toBeLessThanOrEqual(10);
                expect(html).toContain('>outer [word]</a>');
            }
        } finally {
            parse.mockRestore();
        }
    });

    it('keeps a mixed list as one list that goes on counting', () => {
        expect(renderPublicTextHtml('1. Cut\n2. Check\n   - build\n   - tests\n3. Ship\n\n- after', { title: 'Steps.md', mime: undefined })).toBe(
            '<ol><li>Cut</li><li>Check<ul><li>build</li><li>tests</li></ul></li><li>Ship</li></ol><ul><li>after</li></ul>');
        expect(renderPublicTextHtml('4. Four\n5. Five', { title: 'Steps.md', mime: undefined })).toBe('<ol start="4"><li>Four</li><li>Five</li></ol>');
    });

    it('reads code and emphasis inside table cells, as a message does in the app', () => {
        expect(renderPublicTextHtml('| Type | Example |\n| --- | --- |\n| **Fix** | `bugfix/login` |')).toContain(
            '<td><strong>Fix</strong></td><td><code>bugfix/login</code></td>');
    });

    it('keeps literal fences, headings and links inside one code block in both readers', () => {
        const body = "cat <<'EOF'\n````\n# Literal heading\n\n[link](https://example.test)\nEOF";
        expect(parseMarkdown(artifactDocumentMarkdown(body, 'Shell'))).toEqual([
            expect.objectContaining({ type: 'code-block', content: body }),
        ]);
        expect(renderPublicTextHtml(body, { title: 'setup.sh', mime: undefined })).toBe(
            "<pre><code>cat &lt;&lt;&#39;EOF&#39;\n````\n# Literal heading\n\n[link](https://example.test)\nEOF</code></pre>",
        );
    });

    it('reads a code document as code, as its own page does', () => {
        expect(renderPublicTextHtml('# not a heading', { title: 'setup.py', mime: undefined })).toBe('<pre><code># not a heading</code></pre>');
    });
});
