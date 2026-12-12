import { describe, expect, it } from 'vitest';

import { parseMarkdownSpans, splitPlainTextWithAutoLinks } from './parseMarkdownSpans';

function plainSpanTexts(res: ReturnType<typeof parseMarkdownSpans>) {
  return res.map((s) => ({ text: s.text, url: s.url, styles: s.styles }));
}

describe('parseMarkdownSpans (auto-link)', () => {
  it('auto-links plain https:// URLs in text', () => {
    const spans = plainSpanTexts(parseMarkdownSpans('see https://example.com now', false));
    expect(spans).toEqual([
      { text: 'see ', url: null, styles: [] },
      { text: 'https://example.com', url: 'https://example.com', styles: [] },
      { text: ' now', url: null, styles: [] },
    ]);
  });

  it('auto-links plain www. URLs and normalizes to https', () => {
    const spans = plainSpanTexts(parseMarkdownSpans('go to www.example.com', false));
    expect(spans).toEqual([
      { text: 'go to ', url: null, styles: [] },
      { text: 'www.example.com', url: 'https://www.example.com', styles: [] },
    ]);
  });

  it('trims trailing punctuation from auto-links', () => {
    const spans = plainSpanTexts(parseMarkdownSpans('see (https://example.com), ok', false));
    expect(spans).toEqual([
      { text: 'see (', url: null, styles: [] },
      { text: 'https://example.com', url: 'https://example.com', styles: [] },
      { text: '),', url: null, styles: [] },
      { text: ' ok', url: null, styles: [] },
    ]);
  });

  it('keeps balanced parentheses in URLs with surrounding punctuation', () => {
    const url = 'https://example.test/Mercury_(planet)';
    const text = `(${url}),`;
    for (const spans of [parseMarkdownSpans(text, false), splitPlainTextWithAutoLinks(text)]) {
      expect(spans).toEqual([
        { text: '(', url: null, styles: [] },
        { text: url, url, styles: [] },
        { text: '),', url: null, styles: [] },
      ]);
    }
  });

  it('links a whole inline code URL and keeps its code style', () => {
    const spans = plainSpanTexts(parseMarkdownSpans('`https://example.com`', false));
    expect(spans).toEqual([
      { text: 'https://example.com', url: 'https://example.com', styles: ['code'] },
    ]);
  });

  it('auto-links bare URLs inside bold and italic spans', () => {
    expect(plainSpanTexts(parseMarkdownSpans('Open **http://100.70.22.127:8766**.', false))).toEqual([
      { text: 'Open ', url: null, styles: [] },
      { text: 'http://100.70.22.127:8766', url: 'http://100.70.22.127:8766', styles: ['bold'] },
      { text: '.', url: null, styles: [] },
    ]);

    expect(plainSpanTexts(parseMarkdownSpans('*https://example.com*', false))).toEqual([
      { text: 'https://example.com', url: 'https://example.com', styles: ['italic'] },
    ]);
  });

  it('keeps bracketed query keys and port numbers in bare link destinations', () => {
    const url = 'http://example.test:8766/search?items[0]=1&selected[]=true';
    const inputs = [
      parseMarkdownSpans(`(${url}),`, false),
      parseMarkdownSpans(`**${url}**`, false),
      parseMarkdownSpans(`*${url}*`, false),
      splitPlainTextWithAutoLinks(url),
    ];
    for (const spans of inputs) {
      expect(spans.filter((span) => span.url !== null).map((span) => span.url)).toEqual([url]);
    }
  });

  it('keeps neighboring explicit links and code out of the bare URL', () => {
    const url = 'https://example.test/search?items[0]=1';
    const input = `**${url}[doc](https://happier.dev) \`https://example.test\`**`;
    expect(parseMarkdownSpans(input, false)).toEqual([
      { text: url, url, styles: ['bold'] },
      { text: 'doc', url: 'https://happier.dev', styles: ['bold'] },
      { text: ' ', url: null, styles: ['bold'] },
      { text: 'https://example.test', url: 'https://example.test', styles: ['bold', 'code'] },
    ]);
  });

  it('ends a bare Markdown URL before adjacent emphasis', () => {
    const url = 'https://example.test/path';
    const markdown = `${url},**recommended**`;
    expect(parseMarkdownSpans(markdown, false)).toEqual([
      { text: url, url, styles: [] },
      { text: ',', url: null, styles: [] },
      { text: 'recommended', url: null, styles: ['bold'] },
    ]);
    expect(splitPlainTextWithAutoLinks(`${url}/a*b*c`)).toEqual([
      { text: `${url}/a*b*c`, url: `${url}/a*b*c`, styles: [] },
    ]);
  });

  it('normalizes code-span destinations without consuming visible punctuation', () => {
    expect(plainSpanTexts(parseMarkdownSpans('**``www.example.com/a_(b)?items[0]=1.,``**', false))).toEqual([
      { text: 'www.example.com/a_(b)?items[0]=1.,', url: 'https://www.example.com/a_(b)?items[0]=1', styles: ['bold', 'code'] },
    ]);
  });

  it('keeps commands and unsupported schemes literal and preserves explicit destinations', () => {
    expect(plainSpanTexts(parseMarkdownSpans('`curl https://example.com` `ftp://example.com` [`https://example.com`](mailto:test@example.com)', false))).toEqual([
      { text: 'curl https://example.com', url: null, styles: ['code'] },
      { text: ' ', url: null, styles: [] },
      { text: 'ftp://example.com', url: null, styles: ['code'] },
      { text: ' ', url: null, styles: [] },
      { text: 'https://example.com', url: 'mailto:test@example.com', styles: ['code'] },
    ]);
  });
});
