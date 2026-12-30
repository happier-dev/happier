// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';
import { captureMarkdownSelectionAnchor } from '../../../../../server/sources/app/api/routes/share/markdownReviewAnchors';
import { renderPortableMarkdownHtml } from '../portableMarkdownHtml';
import { locatePublicReviewPinInMarkdown } from './markdownSelectionSource';

describe('public Markdown entity selections', () => {
    it('shows written angle brackets to the guest as text, never as an element', () => {
        const article = document.createElement('article');
        article.innerHTML = renderPortableMarkdownHtml('&lt;img src=x onerror=alert(1)&gt; &amp;lt; `&lt;`', { headingTag: () => 'h2' });
        expect(article.querySelector('img')).toBeNull();
        expect(article.textContent).toBe('<img src=x onerror=alert(1)> &lt; &lt;');
    });

    it('reopens ranges starting or ending at decoded entities in the unchanged owner source', () => {
        const source = 'Sales &amp; Support &#x1F600; reviewed.';
        const visible = 'Sales & Support 😀 reviewed.';
        const article = document.createElement('article');
        article.innerHTML = renderPortableMarkdownHtml(source, { headingTag: () => 'h2' });
        document.body.append(article);
        try {
            const text = article.querySelector('p')!.firstChild!;
            expect(text.textContent).toBe(visible);
            for (const [display, original] of [
                ['Sales &', 'Sales &amp;'],
                ['& Support 😀', '&amp; Support &#x1F600;'],
                ['😀 reviewed', '&#x1F600; reviewed'],
            ] as const) {
                const range = document.createRange();
                const displayStart = visible.indexOf(display);
                range.setStart(text, displayStart);
                range.setEnd(text, displayStart + display.length);
                const selection = window.getSelection()!;
                selection.removeAllRanges();
                selection.addRange(range);
                const captured = captureMarkdownSelectionAnchor(article, selection)!;
                expect(captured.quote.exact).toBe(display);
                const start = source.indexOf(original);
                expect(locatePublicReviewPinInMarkdown(source, captured.anchor)).toEqual({ start, end: start + original.length });
            }
        } finally {
            article.remove();
        }
    });
});
