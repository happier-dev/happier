// @vitest-environment jsdom

import { encodeMarkdownTextQuoteAnchor, locateQuoteRangeInText } from '@happier-dev/protocol/artifacts/markdownTextQuoteAnchorV1';
import { describe, expect, it } from 'vitest';

import { captureMarkdownSelectionAnchor } from '../../../../../server/sources/app/api/routes/share/markdownReviewAnchors';
import { renderPublicTextHtml } from '../../artifacts/publicTextHtml';

import { locatePublicReviewPinInMarkdown, mapMarkdownSourceToRenderedRange, mapRenderedSelectionToMarkdownSource } from './markdownSelectionSource';

const markdown = [
  '# Runbook',
  '',
  'A replay shows one row. A replay shows **one** row.',
  '',
  '- **Retrying…** Pending retries show “Retrying…”.',
  '1. Check the dashboard.',
].join('\n');

/** What a browser puts in the body's text: no block separators, list marks drawn as glyphs. */
const rendered =
  'RunbookA replay shows one row. A replay shows one row.•Retrying… Pending retries show “Retrying…”.1.Check the dashboard.';

function select(text: string, occurrence = 0) {
  let start = -1;
  for (let index = 0; index <= occurrence; index++)
    start = rendered.indexOf(text, start + 1);
  return { start, end: start + text.length };
}

describe('mapRenderedSelectionToMarkdownSource', () => {
  it('round-trips an original continuation through a rendered passage selection', () => {
    const markdown = '- 😀 Planning\r\n  checkpoint\r\n- checkpoint later';
    const rendered = '•😀 Planning checkpoint•checkpoint later';
    const start = rendered.indexOf('checkpoint');
    const end = start + 'checkpoint'.length;
    const sourceStart = markdown.indexOf('checkpoint');
    expect(mapRenderedSelectionToMarkdownSource({ markdown, rendered, start, end }))
      .toEqual({ start: sourceStart, end: sourceStart + 'checkpoint'.length });
    expect(mapMarkdownSourceToRenderedRange({ markdown, rendered, start: sourceStart, end: sourceStart + 'checkpoint'.length }))
      .toEqual({ start, end });
  });

  it('maps a selection by its position, so a repeated phrase resolves to the one selected', () => {
    const second = mapRenderedSelectionToMarkdownSource({
      markdown,
      rendered,
      ...select('A replay shows one row.', 1),
    });
    expect(second).toEqual({
      start: markdown.lastIndexOf('A replay shows'),
      end: markdown.lastIndexOf('row.') + 4,
    });
    expect(markdown.slice(second!.start, second!.end)).toBe(
      'A replay shows **one** row.',
    );
    const first = mapRenderedSelectionToMarkdownSource({
      markdown,
      rendered,
      ...select('A replay shows one row.', 0),
    });
    expect(markdown.slice(first!.start, first!.end)).toBe(
      'A replay shows one row.',
    );
  });

  it('skips glyphs the renderer draws but the source does not have', () => {
    const range = mapRenderedSelectionToMarkdownSource({
      markdown,
      rendered,
      ...select('Check the dashboard'),
    });
    expect(markdown.slice(range!.start, range!.end)).toBe(
      'Check the dashboard',
    );
  });

  it('keeps inline markup a selection crosses inside the source range', () => {
    const range = mapRenderedSelectionToMarkdownSource({
      markdown,
      rendered,
      ...select('Retrying… Pending'),
    });
    expect(markdown.slice(range!.start, range!.end)).toBe(
      'Retrying…** Pending',
    );
  });

  it('refuses a selection it cannot place exactly', () => {
    expect(
      mapRenderedSelectionToMarkdownSource({
        markdown,
        rendered: 'Something else entirely',
        start: 0,
        end: 9,
      }),
    ).toBeNull();
    expect(
      mapRenderedSelectionToMarkdownSource({
        markdown,
        rendered,
        start: 4,
        end: 4,
      }),
    ).toBeNull();
    expect(
      mapRenderedSelectionToMarkdownSource({
        markdown,
        rendered,
        start: 8,
        end: 9,
      }),
    ).toBeNull();
  });
});
describe('native block selections within the full Doc grammar', () => {
  it('maps the second reference label in its admitted source window without losing document link definitions', () => {
    const markdown = '# Earlier\n\n[shown][ref] and [shown][ref].\n\n[ref]: https://example.test';
    const rendered = '\nshown and shown.\n';
    const start = rendered.lastIndexOf('shown');
    const input = { markdown, rendered, start, end: start + 5,
      sourceRange: { start: markdown.indexOf('[shown]'), end: markdown.indexOf('\n\n[ref]') } };
    expect(mapRenderedSelectionToMarkdownSource(input)).toEqual({ start: markdown.lastIndexOf('[shown]') + 1, end: markdown.lastIndexOf('[shown]') + 6 });
  });
});

describe('mapMarkdownSourceToRenderedRange', () => {
  it('places a stored source passage on the rendered occurrence it came from, never a repeated phrase', () => {
    const start = markdown.lastIndexOf('A replay shows');
    const end = markdown.lastIndexOf('row.') + 4;
    expect(mapMarkdownSourceToRenderedRange({ markdown, rendered, start, end })).toEqual(select('A replay shows one row.', 1));
    const first = markdown.indexOf('A replay shows');
    expect(mapMarkdownSourceToRenderedRange({ markdown, rendered, start: first, end: first + 'A replay shows one row.'.length }))
      .toEqual(select('A replay shows one row.', 0));
  });

  it('round-trips a selection, including inline markup it crosses', () => {
    const range = mapRenderedSelectionToMarkdownSource({ markdown, rendered, ...select('Retrying… Pending') })!;
    expect(mapMarkdownSourceToRenderedRange({ markdown, rendered, ...range })).toEqual(select('Retrying… Pending'));
  });

  it('reports nothing when the rendered text does not carry the passage', () => {
    expect(mapMarkdownSourceToRenderedRange({ markdown, rendered: 'Something else entirely', start: 10, end: 20 })).toBeNull();
    expect(mapMarkdownSourceToRenderedRange({ markdown, rendered, start: 3, end: 3 })).toBeNull();
  });
});

describe('locatePublicReviewPinInMarkdown', () => {
    const pin = (exact: string, context: Readonly<{ prefix?: string; suffix?: string }>, x: number) =>
        encodeMarkdownTextQuoteAnchor({ kind: 'text_quote', exact, ...context }, { start: x, end: x, totalLength: 1 });
    const markdown = '# Plan\n\n- **Open** every day\n- Closed in May\n\nWe are *open every* day.';

    it('finds words marked across list items and emphasis, and the occurrence the guest meant', () => {
        const across = locatePublicReviewPinInMarkdown(markdown, pin('every day\n\nClosed', {}, 0.2))!;
        expect(markdown.slice(across.start, across.end)).toBe('every day\n- Closed');
        const second = locatePublicReviewPinInMarkdown(markdown, pin('every day', { prefix: 'We are open ' }, 0.9))!;
        expect(second.start).toBeGreaterThan(markdown.indexOf('We are'));
        // Told apart by nothing but where they stand.
        expect(locatePublicReviewPinInMarkdown('Same. Same.', pin('Same.', {}, 0.5))).toEqual({ start: 6, end: 11 });
    });

    it('keeps a quote that ends in bracketed words which are no link', () => {
        const source = 'Read the [guide][handbook] first [optional].\n\n[handbook]: https://example.test/guide';
        const captured = pin('guide first [optional].', { prefix: 'Read the ' }, 0.2);
        expect(locatePublicReviewPinInMarkdown(source, captured)).toEqual({
            start: source.indexOf('guide'),
            end: source.indexOf('[optional].') + '[optional].'.length,
        });
    });

    it('detaches an edited quote when two words have become one', () => {
        const quote = { kind: 'text_quote', exact: 'now here', prefix: 'We are ', suffix: '.' } as const;
        const captured = encodeMarkdownTextQuoteAnchor(quote, { start: 7, end: 15, totalLength: 16 });
        const edited = 'We are nowhere.';
        expect(locateQuoteRangeInText(edited, quote, captured.x)).toBeNull();
        expect(locatePublicReviewPinInMarkdown('We are **now** here.', captured)).toEqual({ start: 9, end: 19 });
        expect(locatePublicReviewPinInMarkdown(edited, captured)).toBeNull();
    });

    it('maps a public quote whose adjacent list items contribute no separator to the selected text', () => {
        const source = '- **Open** every day\n- Closed in May';
        const captured = pin('every dayClosed', { prefix: 'Open ', suffix: ' in May' }, 0.2);
        const range = locatePublicReviewPinInMarkdown(source, captured);
        expect(range && source.slice(range.start, range.end)).toBe('every day\n- Closed');
    });

    const flatListSource = '- now\n- here\n\nWalk to nowhere.';
    const nestedListSource = '- Alpha\n  - Beta\n\nGamma.';
    it.each([
        {
            label: 'across adjacent list items',
            source: flatListSource,
            from: 'firstItem', start: 0,
            to: 'secondItem', end: 'here'.length,
            exact: 'nowhere',
            sourceQuote: 'now\n- here',
        },
        {
            label: 'within the later paragraph',
            source: flatListSource,
            from: 'paragraph', start: 'Walk to '.length,
            to: 'paragraph', end: 'Walk to nowhere'.length,
            exact: 'nowhere',
            sourceQuote: 'nowhere',
        },
        {
            label: 'across adjacent list items and into the following paragraph',
            source: flatListSource,
            from: 'firstItem', start: 0,
            to: 'paragraph', end: 'Walk to nowhere.'.length,
            exact: 'nowhere\nWalk to nowhere.',
            sourceQuote: 'now\n- here\n\nWalk to nowhere.',
        },
        {
            label: 'across a list item and its nested item',
            source: nestedListSource,
            from: 'firstItem', start: 0,
            to: 'secondItem', end: 'Beta'.length,
            exact: 'AlphaBeta',
            sourceQuote: 'Alpha\n  - Beta',
        },
        {
            label: 'from a nested list item into the following paragraph',
            source: nestedListSource,
            from: 'secondItem', start: 0,
            to: 'paragraph', end: 'Gamma.'.length,
            exact: 'Beta\nGamma.',
            sourceQuote: 'Beta\n\nGamma.',
        },
        {
            label: 'across a list item, its nested item, and the following paragraph',
            source: nestedListSource,
            from: 'firstItem', start: 0,
            to: 'paragraph', end: 'Gamma.'.length,
            exact: 'AlphaBeta\nGamma.',
            sourceQuote: 'Alpha\n  - Beta\n\nGamma.',
        },
    ] as const)('places a public selection $label', ({ source, from, start, to, end, exact, sourceQuote }) => {
        const container = document.createElement('article');
        container.innerHTML = renderPublicTextHtml(source);
        const items = container.querySelectorAll('li');
        expect(items[0]!.contains(items[1]!)).toBe(source === nestedListSource);
        const nodes = {
            firstItem: items[0]!.firstChild!,
            secondItem: items[1]!.firstChild!,
            paragraph: container.querySelector('p')!.firstChild!,
        };
        const selection = document.getSelection()!;
        const range = document.createRange();
        range.setStart(nodes[from], start);
        range.setEnd(nodes[to], end);
        document.body.append(container);
        selection.removeAllRanges();
        selection.addRange(range);
        try {
            const captured = captureMarkdownSelectionAnchor(container, selection)!;
            expect(captured?.quote.exact).toBe(exact);
            const sourceStart = source.indexOf(sourceQuote);
            expect(locatePublicReviewPinInMarkdown(source, captured.anchor))
                .toEqual({ start: sourceStart, end: sourceStart + sourceQuote.length });
        } finally {
            selection.removeAllRanges();
            container.remove();
        }
    });

    it('keeps a word selected with the spaces around it at its own place', () => {
        const source = '**day** other today day\n\n- another an an\n- no nowhere\n- nowhere where\n- a\n\n**today another** here where\n\n**a** now';
        const container = document.createElement('article');
        container.innerHTML = renderPublicTextHtml(source);
        document.body.append(container);
        const bold = [...container.querySelectorAll('strong')].find(node => node.textContent === 'today another')!;
        const range = document.createRange();
        range.setStart(bold.firstChild!, 'today'.length);
        range.setEnd(bold.nextSibling!, 1);
        const selection = document.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        try {
            const captured = captureMarkdownSelectionAnchor(container, selection)!;
            expect(captured.quote.exact).toBe(' another ');
            const start = source.indexOf('today another') + 'today '.length;
            expect(locatePublicReviewPinInMarkdown(source, captured.anchor)).toEqual({ start, end: start + 'another'.length });
        } finally {
            selection.removeAllRanges();
            container.remove();
        }
    });

    it('has no place for words that left the text or a pin of another kind', () => {
        expect(locatePublicReviewPinInMarkdown(markdown, pin('Closed in June', {}, 0.5))).toBeNull();
        expect(locatePublicReviewPinInMarkdown(markdown, { frameId: 'page', nodeId: 'headline', x: 0, y: 0 })).toBeNull();
    });
});
