import { describe, expect, it } from 'vitest';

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
