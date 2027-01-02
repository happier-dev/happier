// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest';
import {
    captureMarkdownSelectionAnchor,
    createMarkdownReviewAnchorsV1,
} from './markdownReviewAnchors';
import {
    decodeMarkdownTextQuoteAnchor,
    encodeMarkdownTextQuoteAnchor,
    type MarkdownTextQuoteAnchorV1,
} from '@happier-dev/protocol/artifacts/markdownTextQuoteAnchorV1';
import { createPublicShareReviewClient } from './publicShareReviewClient';
import { mountPublicShareReviewPanel } from './publicShareReviewPanel';
import { renderPublicShareViewerLandingHtml } from './publicShareViewerLanding';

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

    it('reopens a comment on the repeat it was written on when the text around every repeat is the same', () => {
        const row = '<p>Status: approved by the whole team this week.</p>';
        const article = createArticle(row.repeat(4));
        const paragraphs = [...article.querySelectorAll('p')];
        const anchors = createMarkdownReviewAnchorsV1(article);
        const start = 'Status: '.length;
        for (const chosen of [2, 1]) {
            const text = paragraphs[chosen]!.firstChild!;
            const { anchor } = captureMarkdownSelectionAnchor(article, selectText(text, start, text, start + 'approved'.length))!;
            anchors.reveal(anchor);
            expect(paragraphs.map(paragraph => paragraph.querySelectorAll('mark').length))
                .toEqual(paragraphs.map((_, index) => index === chosen ? 1 : 0));
            anchors.clearHighlight();
        }
        anchors.dispose();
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

    it('keeps the selection action in the reading viewport at both ends of a long Document', () => {
        const paragraphs = Array.from({ length: 100 }, (_, index) => `<p>Paragraph ${index}</p>`);
        const article = createArticle(paragraphs.join(''));
        const landing = new DOMParser().parseFromString(
            renderPublicShareViewerLandingHtml({ entryUrl: '/entry.js', delivery: 'isolated-origin' }), 'text/html',
        );
        const style = document.head.appendChild(landing.querySelector('style')!);
        const onPick = vi.fn();
        const anchors = createMarkdownReviewAnchorsV1(article, { onPick });
        try {
            for (const index of [0, paragraphs.length - 1]) {
                const text = article.children[index]!.firstChild!;
                selectText(text, 0, text, text.textContent!.length);
                article.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
                const pick = document.querySelector<HTMLButtonElement>('button[data-markdown-review-pick]')!;
                expect(pick.hidden).toBe(false);
                // jsdom does not lay out the long document. Check the browser's
                // viewport anchoring rule as well as dispatch of the selected quote.
                expect(getComputedStyle(pick).position).toBe('sticky');
                expect(getComputedStyle(pick).bottom).not.toBe('');
                pick.click();
                expect(onPick.mock.lastCall?.[2].exact).toBe(`Paragraph ${index}`);
            }
        } finally {
            anchors.dispose();
            style.remove();
        }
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

    it('takes the whole last paragraph when the browser ends its selection right after the text', () => {
        const article = createArticle('<p>First.</p><p>The lamp stays on until nine.</p>');
        const following = document.createElement('p');
        following.textContent = 'Comments';
        article.after(following);
        const last = article.lastElementChild!.firstChild!;

        expect(captureMarkdownSelectionAnchor(article, selectText(last, 0, following, 0))?.quote.exact)
            .toBe('The lamp stays on until nine.');
        // Words from outside the Document still are no quote of it.
        expect(captureMarkdownSelectionAnchor(article, selectText(last, 0, following.firstChild!, 4))).toBeNull();
    });

    it('ignores selections outside the Markdown container', () => {
        const article = createArticle('<p>Inside article.</p>');
        const outside = document.createElement('p');
        outside.textContent = 'Outside article.';
        document.body.appendChild(outside);

        const selection = selectText(outside.firstChild!, 0, outside.firstChild!, 7);
        expect(captureMarkdownSelectionAnchor(article, selection)).toBeNull();
    });

    it('selects text in shared Markdown, posts an anchored comment, reloads to reveal it, and degrades when edited away', async () => {
        const fragmentSecret = 'F'.repeat(43);
        const randomBytes = (length: number) => new Uint8Array(length).fill(9);
        const reviewOpen = {
            commentMode: 'open' as const,
            commentVisibility: 'everyone' as const,
            sealedDiscussionKey: null,
            email: { mode: 'plain' as const },
        };
        const storedComments: Array<{ id: string; mine: boolean; createdAt: number; content: unknown; reactions: [] }> = [];
        const fetchMock: typeof fetch = vi.fn(async (_input, init) => {
            const method = init?.method ?? 'GET';
            if (method === 'GET') {
                return new Response(JSON.stringify({ ...reviewOpen, comments: storedComments, nextBeforeSeq: null }));
            }
            if (method === 'POST') {
                const body = JSON.parse(String(init?.body)) as { content: unknown };
                const row = { id: `c-${storedComments.length + 1}`, mine: true, createdAt: Date.now(), content: body.content, reactions: [] as [] };
                storedComments.push(row);
                return new Response(JSON.stringify({ comment: row }));
            }
            return new Response(null, { status: 404 });
        }) as unknown as typeof fetch;

        const scrollIntoView = vi.fn();
        Element.prototype.scrollIntoView = scrollIntoView;

        const mountVisit = (markdownText: string) => {
            document.body.innerHTML = '';
            const reading = document.createElement('div');
            const pre = document.createElement('pre');
            pre.textContent = markdownText;
            reading.appendChild(pre);
            const panel = document.createElement('aside');
            document.body.append(reading, panel);
            const controller = new AbortController();
            const client = createPublicShareReviewClient({
                origin: 'https://share.preview.example.test',
                lookupId: 'lookup-md',
                guestSecret: 'g'.repeat(43),
                fragmentSecret,
                consent: false,
                encrypted: false,
                review: reviewOpen,
                fetch: fetchMock,
                randomBytes,
            });
            const reviewLayer = mountPublicShareReviewPanel(panel, {
                client,
                review: reviewOpen,
                encrypted: false,
                storage: null,
                signal: controller.signal,
            });
            const anchors = createMarkdownReviewAnchorsV1(pre, {
                onPick: reviewLayer.pick ? (anchor, label) => reviewLayer.pick?.(anchor, label) : undefined,
                signal: controller.signal,
            });
            reviewLayer.connect(anchors);
            return { pre, panel, anchors, controller };
        };

        // Visit 1: select text, click pick button, post anchored comment.
        const first = mountVisit('# Release Plan\n\nKeep deployments reversible and observable.');
        await vi.waitFor(() => expect(first.panel.querySelector('[data-comments-list]')?.getAttribute('aria-busy')).toBe('false'));

        const textNode = first.pre.firstChild!;
        const start = first.pre.textContent!.indexOf('reversible');
        selectText(textNode, start, textNode, start + 'reversible'.length);
        first.pre.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));

        const pickBtn = document.querySelector<HTMLButtonElement>('button[data-markdown-review-pick]');
        expect(pickBtn).not.toBeNull();
        expect(pickBtn!.hidden).toBe(false);
        pickBtn!.click();

        const contextText = first.panel.querySelector('[data-comments-context] span')?.textContent;
        expect(contextText).toBe('On "reversible"');

        const nameInput = first.panel.querySelector<HTMLInputElement>('input[type="text"]')!;
        const textarea = first.panel.querySelector<HTMLTextAreaElement>('textarea')!;
        nameInput.value = 'Sam';
        nameInput.dispatchEvent(new Event('input', { bubbles: true }));
        textarea.value = 'Let us verify rollback timing too.';
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        first.panel.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

        await vi.waitFor(() => expect(storedComments).toHaveLength(1));
        first.controller.abort();
        first.anchors.dispose();

        // Visit 2 (reload): anchored comment renders its quote label and clicking highlights/scrolls to it.
        const second = mountVisit('# Release Plan\n\nKeep deployments reversible and observable.');
        await vi.waitFor(() => expect(second.panel.querySelector('[data-comment-where]')?.textContent).toBe('On "reversible"'));
        second.panel.querySelector<HTMLElement>('[data-comment-thread]')!.click();
        const highlighted = second.pre.querySelectorAll('mark[data-markdown-review-highlight]');
        expect(highlighted).toHaveLength(1);
        expect(highlighted[0]!.textContent).toBe('reversible');
        expect(scrollIntoView).toHaveBeenCalledTimes(1);
        second.controller.abort();
        second.anchors.dispose();

        // Visit 3 (republished with quoted text removed): degrades cleanly to "On an earlier version".
        const third = mountVisit('# Release Plan\n\nEverything was rewritten.');
        await vi.waitFor(() => expect(third.panel.querySelector('[data-comment-where]')?.textContent).toBe('On an earlier version'));
        third.controller.abort();
        third.anchors.dispose();
    });

    it('degrades safely on minimal DOM boundaries and ships landing CSS for highlights and selection picks', () => {
        const minimalDoc = {
            createElement: (tag: string) => ({
                tag,
                type: '',
                textContent: '',
                hidden: false,
                setAttribute() {},
                addEventListener() {},
                remove() {},
            }),
        };
        const minimalContainer = {
            ownerDocument: minimalDoc,
            addEventListener() {},
        } as unknown as HTMLElement;

        const anchors = createMarkdownReviewAnchorsV1(minimalContainer, { onPick: () => {} });
        expect(() => anchors.dispose()).not.toThrow();

        const html = renderPublicShareViewerLandingHtml({ entryUrl: '/v1/public-share-viewer/entry.js', delivery: 'isolated-origin' });
        expect(html).toContain('data-markdown-review-highlight');
        expect(html).toContain('data-markdown-review-pick');
    });
});
