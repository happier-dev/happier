// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest';
import {
    captureMarkdownSelectionAnchor,
    createMarkdownReviewAnchorsV1,
    decodeMarkdownTextQuoteAnchor,
    encodeMarkdownTextQuoteAnchor,
    type MarkdownTextQuoteAnchorV1,
} from './markdownReviewAnchors';

function createArticle(html: string): HTMLElement {
    document.body.innerHTML = '';
    const article = document.createElement('article');
    article.innerHTML = html;
    document.body.appendChild(article);
    return article;
}

function selectText(startNode: Node, startOffset: number, endNode: Node, endOffset: number): Selection {
    const range = document.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    return selection;
}

describe('markdownReviewAnchors', () => {
    it('captures a portable text_quote anchor with prefix/suffix context and round-trips through ArtifactReviewAnchorV1', () => {
        const article = createArticle('<p>Deployments should stay reversible and easy to audit.</p>');
        const textNode = article.querySelector('p')!.firstChild!;
        const start = 'Deployments should stay '.length;
        const end = start + 'reversible'.length;
        const selection = selectText(textNode, start, textNode, end);

        const captured = captureMarkdownSelectionAnchor(article, selection);
        expect(captured).not.toBeNull();
        expect(captured!.quote.kind).toBe('text_quote');
        expect(captured!.quote.exact).toBe('reversible');
        expect(captured!.quote.prefix).toContain('should stay ');
        expect(captured!.quote.suffix).toContain(' and easy to audit.');
        expect(captured!.label).toBe('On "reversible"');

        // Encoded pin satisfies ArtifactReviewAnchorV1 / DiscussionPublicReviewPinV1Schema bounds.
        expect(captured!.anchor.frameId).toBe('text_quote');
        expect(captured!.anchor.nodeId.length).toBeGreaterThan(0);
        expect(captured!.anchor.x).toBeGreaterThanOrEqual(0);
        expect(captured!.anchor.x).toBeLessThanOrEqual(1);
        expect(captured!.anchor.y).toBeGreaterThanOrEqual(captured!.anchor.x);
        expect(captured!.anchor.y).toBeLessThanOrEqual(1);

        expect(decodeMarkdownTextQuoteAnchor(captured!.anchor)).toEqual(captured!.quote);
    });

    it('describes matching quotes as On "<exact>" and returns null when text is no longer found', () => {
        const article = createArticle('<h1>Release notes</h1><p>Guest review works on Markdown documents.</p>');
        const anchors = createMarkdownReviewAnchorsV1(article);

        const quote: MarkdownTextQuoteAnchorV1 = {
            kind: 'text_quote',
            exact: 'Markdown documents',
            prefix: 'works on ',
            suffix: '.',
        };
        const pin = encodeMarkdownTextQuoteAnchor(quote);

        expect(anchors.describe(pin)).toBe('On "Markdown documents"');
        expect(anchors.describe(quote)).toBe('On "Markdown documents"');

        const missing: MarkdownTextQuoteAnchorV1 = { kind: 'text_quote', exact: 'deleted paragraph text' };
        expect(anchors.describe(encodeMarkdownTextQuoteAnchor(missing))).toBeNull();
        expect(anchors.describe(missing)).toBeNull();

        anchors.dispose();
    });

    it('disambiguates repeated occurrences using prefix/suffix and spans inline markup cleanly on reveal', () => {
        const article = createArticle(
            '<p>First <strong>check</strong> before ship.</p><p>Second <em>check</em> after rollback.</p>',
        );
        const scrollIntoView = vi.fn();
        Element.prototype.scrollIntoView = scrollIntoView;

        const anchors = createMarkdownReviewAnchorsV1(article);
        const secondCheck: MarkdownTextQuoteAnchorV1 = {
            kind: 'text_quote',
            exact: 'check',
            prefix: 'Second ',
            suffix: ' after rollback.',
        };
        const pin = encodeMarkdownTextQuoteAnchor(secondCheck);

        anchors.reveal(pin);
        const marks = article.querySelectorAll('mark[data-markdown-review-highlight]');
        expect(marks).toHaveLength(1);
        expect(marks[0]!.textContent).toBe('check');
        expect(marks[0]!.closest('em')).not.toBeNull();
        expect(scrollIntoView).toHaveBeenCalledTimes(1);

        // Revealing a second quote spanning across inline elements replaces the previous highlight cleanly.
        const crossInline: MarkdownTextQuoteAnchorV1 = {
            kind: 'text_quote',
            exact: 'First check before',
        };
        anchors.reveal(encodeMarkdownTextQuoteAnchor(crossInline));
        const nextMarks = article.querySelectorAll('mark[data-markdown-review-highlight]');
        expect(nextMarks.length).toBeGreaterThanOrEqual(1);
        expect([...nextMarks].map(node => node.textContent).join('')).toBe('First check before');
        // Previous highlight in <em> is unwrapped cleanly without losing text.
        expect(article.querySelector('em')!.textContent).toBe('check');

        // Revealing a missing quote clears highlights and does not throw.
        anchors.reveal(encodeMarkdownTextQuoteAnchor({ kind: 'text_quote', exact: 'nonexistent phrase' }));
        expect(article.querySelectorAll('mark[data-markdown-review-highlight]')).toHaveLength(0);

        anchors.dispose();
        expect(article.textContent).toBe('First check before ship.Second check after rollback.');
    });

    it('offers an interactive Comment on selection pick button when onPick is provided and cleans up on abort', () => {
        const article = createArticle('<p>Select any phrase to pin a guest comment.</p>');
        const controller = new AbortController();
        const onPick = vi.fn();
        const anchors = createMarkdownReviewAnchorsV1(article, { onPick, signal: controller.signal });

        const textNode = article.querySelector('p')!.firstChild!;
        const start = 'Select '.length;
        const end = start + 'any phrase'.length;
        selectText(textNode, start, textNode, end);
        article.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));

        const pickButton = document.querySelector<HTMLButtonElement>('button[data-markdown-review-pick]');
        expect(pickButton).not.toBeNull();
        expect(pickButton!.hidden).toBe(false);

        pickButton!.click();
        expect(onPick).toHaveBeenCalledTimes(1);
        const [pin, label, quote] = onPick.mock.calls[0]!;
        expect(pin.frameId).toBe('text_quote');
        expect(label).toBe('On "any phrase"');
        expect(quote.exact).toBe('any phrase');
        expect(pickButton!.hidden).toBe(true);

        controller.abort();
        expect(document.querySelector('button[data-markdown-review-pick]')).toBeNull();
        anchors.dispose();
    });

    it('caches normalized document text and resolved anchor descriptions across panel redraws', () => {
        const article = createArticle(
            '<h1>Architecture</h1><p>First paragraph with alpha.</p><p>Second paragraph with beta.</p>',
        );
        const walkerSpy = vi.spyOn(document, 'createTreeWalker');
        const anchors = createMarkdownReviewAnchorsV1(article);

        const alphaPin = encodeMarkdownTextQuoteAnchor({ kind: 'text_quote', exact: 'alpha' });
        const betaPin = encodeMarkdownTextQuoteAnchor({ kind: 'text_quote', exact: 'beta' });
        const missingPin = encodeMarkdownTextQuoteAnchor({ kind: 'text_quote', exact: 'removed' });

        // First pass populates cached text once and caches each anchor description.
        expect(anchors.describe(alphaPin)).toBe('On "alpha"');
        expect(anchors.describe(betaPin)).toBe('On "beta"');
        expect(anchors.describe(missingPin)).toBeNull();
        expect(walkerSpy).toHaveBeenCalledTimes(1);

        // Subsequent redraws reuse cached descriptions without re-walking the DOM.
        for (let redraw = 0; redraw < 5; redraw += 1) {
            expect(anchors.describe(alphaPin)).toBe('On "alpha"');
            expect(anchors.describe(betaPin)).toBe('On "beta"');
            expect(anchors.describe(missingPin)).toBeNull();
        }
        expect(walkerSpy).toHaveBeenCalledTimes(1);

        anchors.dispose();
        walkerSpy.mockRestore();
    });

    it('ignores selections outside the Markdown container', () => {
        const article = createArticle('<p>Inside article.</p>');
        const outside = document.createElement('p');
        outside.textContent = 'Outside article.';
        document.body.appendChild(outside);

        const selection = selectText(outside.firstChild!, 0, outside.firstChild!, 7);
        expect(captureMarkdownSelectionAnchor(article, selection)).toBeNull();
    });
});
