import { describe, expect, it, vi } from 'vitest';

import {
    evaluateMarkdownRichEligibility,
    type EvaluateMarkdownRichEligibilityOptions,
} from '../markdownRichEligibility';

const BASE_OPTS: EvaluateMarkdownRichEligibilityOptions = {
    language: 'markdown',
    maxBytes: 256_000,
    htmlRoundTripMaxBytes: 50_000,
};

// Each test uses a unique document (via docCounter) so the bounded content-hash
// cache never returns a stale verdict from another case.
let docCounter = 0;

describe('evaluateMarkdownRichEligibility', () => {
    it('admits plain eligible markdown', () => {
        const raw = `# Hello ${docCounter++}\n\nSome **bold** text and a list:\n- a\n- b`;
        expect(evaluateMarkdownRichEligibility(raw, BASE_OPTS)).toEqual({ eligible: true });
    });


    it.each([
        ['| Fruit | Count |\n| --- | --- |\n| Pear | 2 |', 'pipe-tables'],
        ['> | Fruit | Count |\n> | --- | --- |\n> | Pear | 2 |', 'pipe-tables'],
        ['![Pear](fruit.png)', 'images'],
        ['- [![Pear](fruit.png)](menu.md)', 'images'],
        ['> ![Pear][picture]\n\n[picture]: fruit.png', 'images'],
        ['![Pear][]\n\n[Pear]: fruit.png', 'images'],
        ['![Pear]\n\n[Pear]: fruit.png', 'images'],
    ])('opens %s as raw Markdown', (source, reason) => {
        expect(evaluateMarkdownRichEligibility(source, BASE_OPTS)).toEqual({ eligible: false, reason });
    });

    it.each([
        'Pear | Plum in a sentence.',
        '\\![Pear](fruit.png)',
        'Inline `![Pear](fruit.png)` and `| Fruit |`.',
        '    | Fruit |\n    | --- |\n    ![Pear](fruit.png)',
        '~~~~\n| Fruit |\n| --- |\n![Pear](fruit.png)\n~~~~',
        '````md\n```\n| Fruit |\n| --- |\n![Pear](fruit.png)\n```\n````',
    ])('ignores pipes and image markers that are prose or code in %s', (source) => {
        expect(evaluateMarkdownRichEligibility(source, BASE_OPTS)).toEqual({ eligible: true });
    });

    it.each([
        ['task siblings inside an ordered list', '1. Prepare\n2. Verify:\n   - [x] Environment\n   - [ ] Permissions'],
        ['loose list', '- Setup\n\n- Run'],
        ['code inside a list', '- Run this:\n\n  ```sh\n  pnpm test\n  ```\n\n- Read the output.'],
        ['soft break', 'A long sentence\nwrapped in source.'],
        ['reference definition in list', 'Read [the guide][setup].\n\n- Setup\n\n  [setup]: https://example.test/guide'],
        ['reference definition in quote', 'Read [the guide][setup].\n\n> [setup]: https://example.test/guide'],
        ['named entity', 'Keep&nbsp;these together.'],
        ['dollar math', 'Use $x_i + y_i$ and $a*b*c$.'],
        ['GitHub alert', '> [!NOTE]\n> Keep the configuration file.'],
        ['README', '# Setup Kit\n\n{{edit}}\n\n## Install\n\n1. Run [the installer](https://example.test/install "Installer").\n2. Verify:\n   - [x] Environment\n   - [ ] Permissions\n\n> [!NOTE]\n> Run *locally* first.\n\n~~~sh\npnpm test\n~~~\n'],
        ['wrapped quote', '> A wrapped\n> quotation.'],
        ['wrapped list item', '- A wrapped\n  list item.'],
        ['wrapped alert', '> [!NOTE]\n> A wrapped\n> alert body.'],
        ['loose quoted list', '> - First item\n>\n> - Second item'],
        ['loose CRLF list', '- First item\r\n\r\n- Second item'],
        ['loose multi-paragraph item', '- First paragraph.\n\n  Second paragraph in the same item.'],
        ['display math', '$$\nx_i + y_i\n$$'],
        ['numeric math with an escape', 'Use $5 + \\$x_i$ here.'],
    ] as const)('opens %s in Raw', (name, source) => {
        expect(evaluateMarkdownRichEligibility(source, BASE_OPTS)).toEqual({
            eligible: false,
            reason: name.startsWith('reference definition') ? 'reference-links' : 'unsupported-formatting',
        });
    });

    it.each([
        'Use $HOME/$USER for the folder.',
        'Use $PATH:$HOME to extend the path.',
        'It costs $5 and $6 for the two files.',
        'Read [the guide](/guide "A title with $x_i$").',
    ])('leaves literal dollars in Rich (%s)', (source) => {
        expect(evaluateMarkdownRichEligibility(source, BASE_OPTS)).toEqual({ eligible: true });
    });

    it('admits supported Markdown beside ordinary punctuation and literal syntax', () => {
        const source = [
            '#### Fourth\n\n##### Fifth\n\n###### Sixth',
            'First paragraph.\n\nAnother paragraph has &amp; and ordinary &.',
            'Price: $5 per file or $7 for two. An escaped dollar: \\$x_i$.',
            'Use [a link](https://example.test/$a_b$) and **bold** or _italic_.',
            'Use `$x_i$`, `&nbsp;` and `multiline\ncode`.',
            'A hard break  \nand another\\\nfollowed by text.',
            'A Windows hard break  \r\nwith a next line.',
            '- First item\n- Second item',
            '1. Parent\n   - Ordinary child',
            '- [x] A top-level task\n- [ ] Another top-level task',
            '> An ordinary quote has [!NOTE] in the middle.',
            '> `[!NOTE]` appears in this quote.',
            '````md\n```\n> [!NOTE]\nKeep&nbsp;these and $x_i$.\n> [setup]: /guide\n```\n````',
        ].join('\n\n');
        expect(evaluateMarkdownRichEligibility(source, BASE_OPTS)).toEqual({ eligible: true });
    });

    it('blocks non-markdown languages as mdx', () => {
        const raw = `# Doc ${docCounter++}`;
        expect(evaluateMarkdownRichEligibility(raw, { ...BASE_OPTS, language: 'mdx' })).toEqual({
            eligible: false,
            reason: 'mdx',
        });
    });

    it('blocks a null language as mdx', () => {
        const raw = `# Doc ${docCounter++}`;
        expect(evaluateMarkdownRichEligibility(raw, { ...BASE_OPTS, language: null })).toEqual({
            eligible: false,
            reason: 'mdx',
        });
    });

    it('blocks oversize bodies measured in UTF-8 bytes', () => {
        const raw = `${'a'.repeat(20)} ${docCounter++}`;
        expect(evaluateMarkdownRichEligibility(raw, { ...BASE_OPTS, maxBytes: 10 })).toEqual({
            eligible: false,
            reason: 'too-large',
        });
    });

    it('strips frontmatter before applying the size gate', () => {
        // The frontmatter alone exceeds maxBytes; the body fits, so it stays eligible.
        const frontmatter = `---\nfiller: ${'x'.repeat(50)}\nn: ${docCounter++}\n---\n`;
        const raw = `${frontmatter}# Title\n\nshort body`;
        expect(evaluateMarkdownRichEligibility(raw, { ...BASE_OPTS, maxBytes: 40 })).toEqual({
            eligible: true,
        });
    });

    it('blocks reference-link definitions', () => {
        const raw = `# Doc ${docCounter++}\n\nSee [the site][ref].\n\n[ref]: https://example.com`;
        expect(evaluateMarkdownRichEligibility(raw, BASE_OPTS)).toEqual({
            eligible: false,
            reason: 'reference-links',
        });
    });

    it('blocks footnote definitions', () => {
        const raw = `# Doc ${docCounter++}\n\nText with a note.[^1]\n\n[^1]: The note.`;
        expect(evaluateMarkdownRichEligibility(raw, BASE_OPTS)).toEqual({
            eligible: false,
            reason: 'footnotes',
        });
    });

    it('ignores HTML that only appears inside code', () => {
        const raw = `# Doc ${docCounter++}\n\nExample:\n\n\`\`\`html\n<div class="x"><br></div>\n\`\`\`\n\nand inline \`<span>\`.`;
        // No adapter needed — the probe has no HTML once code is stripped.
        expect(evaluateMarkdownRichEligibility(raw, BASE_OPTS)).toEqual({ eligible: true });
    });

    it('ignores reference-link syntax that only appears inside code', () => {
        const raw = `# Doc ${docCounter++}\n\n\`\`\`\n[ref]: https://example.com\n\`\`\``;
        expect(evaluateMarkdownRichEligibility(raw, BASE_OPTS)).toEqual({ eligible: true });
    });

    it('admits HTML outside code when the web round-trip preserves it', () => {
        const raw = `# Doc ${docCounter++}\n\n<div class="note">hello</div>`;
        const htmlRoundTrip = vi.fn((body: string) => body); // perfectly preserving
        expect(evaluateMarkdownRichEligibility(raw, { ...BASE_OPTS, htmlRoundTrip })).toEqual({
            eligible: true,
        });
        expect(htmlRoundTrip).toHaveBeenCalledTimes(1);
    });

    it('blocks HTML outside code when the web round-trip drops it', () => {
        const raw = `# Doc ${docCounter++}\n\n<div class="note">hello</div>`;
        const htmlRoundTrip = vi.fn(() => '# Doc\n\nhello'); // HTML fragment gone
        expect(evaluateMarkdownRichEligibility(raw, { ...BASE_OPTS, htmlRoundTrip })).toEqual({
            eligible: false,
            reason: 'html-or-jsx',
        });
    });

    it('blocks HTML outside code when the web round-trip reorders the fragments', () => {
        const raw = `# Doc ${docCounter++}\n\n<a></a> middle <b></b>`;
        // Every fragment is still present, only in a different order.
        const htmlRoundTrip = vi.fn((body: string) => body.replace('<a></a> middle <b></b>', '<b></b> middle <a></a>'));
        expect(evaluateMarkdownRichEligibility(raw, { ...BASE_OPTS, htmlRoundTrip })).toEqual({
            eligible: false,
            reason: 'html-or-jsx',
        });
        expect(htmlRoundTrip).toHaveBeenCalledTimes(1);
    });

    it('blocks HTML outside code when the web round-trip fails (returns null)', () => {
        const raw = `# Doc ${docCounter++}\n\n<section>hi</section>`;
        const htmlRoundTrip = vi.fn(() => null);
        expect(evaluateMarkdownRichEligibility(raw, { ...BASE_OPTS, htmlRoundTrip })).toEqual({
            eligible: false,
            reason: 'html-or-jsx',
        });
    });

    it('blocks HTML on native (no adapter injected)', () => {
        const raw = `# Doc ${docCounter++}\n\n<div>native blocks this</div>`;
        expect(evaluateMarkdownRichEligibility(raw, BASE_OPTS)).toEqual({
            eligible: false,
            reason: 'html-or-jsx',
        });
    });

    it('blocks HTML on web when the body exceeds the round-trip budget (skips the round-trip)', () => {
        const big = `<div>${'x'.repeat(200)}</div>`;
        const raw = `# Doc ${docCounter++}\n\n${big}`;
        const htmlRoundTrip = vi.fn(() => raw);
        expect(
            evaluateMarkdownRichEligibility(raw, { ...BASE_OPTS, htmlRoundTripMaxBytes: 10, htmlRoundTrip }),
        ).toEqual({ eligible: false, reason: 'html-or-jsx' });
        // Round-trip is the expensive step — it must be skipped when over budget.
        expect(htmlRoundTrip).not.toHaveBeenCalled();
    });

    it('blocks HTML comments outside code', () => {
        const raw = `# Doc ${docCounter++}\n\n<!-- a comment -->`;
        expect(evaluateMarkdownRichEligibility(raw, BASE_OPTS)).toEqual({
            eligible: false,
            reason: 'html-or-jsx',
        });
    });

    it('caches the result by content hash (adapter only runs once for repeated input)', () => {
        const raw = `# Cached ${docCounter++}\n\n<div>x</div>`;
        const htmlRoundTrip = vi.fn((body: string) => body);
        const first = evaluateMarkdownRichEligibility(raw, { ...BASE_OPTS, htmlRoundTrip });
        const second = evaluateMarkdownRichEligibility(raw, { ...BASE_OPTS, htmlRoundTrip });

        expect(first).toEqual({ eligible: true });
        expect(second).toBe(first); // same cached object reference
        expect(htmlRoundTrip).toHaveBeenCalledTimes(1);
    });
});
