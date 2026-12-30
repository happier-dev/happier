import type { PageEditorPreviewReply } from './preview';
import type { PageEditorPoint } from './types';

/** Says which part the visitor's pointer is over, one answer for each part it reaches. */
export function createPageHover(document: Document) {
    const window = document.defaultView!;
    const events = new window.AbortController();
    let point: PageEditorPoint | null = null;
    let under: Element | null = null;
    let answered: Element | null = null;
    let settle: ((element: Element | null) => void) | undefined;

    function reach(element: Element | null) {
        under = element;
        if (under === answered || !settle) return;
        const answer = settle;
        settle = undefined;
        answered = under;
        answer(under);
    }

    const { signal } = events;
    window.addEventListener('mousemove', event => {
        point = { x: event.clientX, y: event.clientY };
        reach(document.elementFromPoint(point.x, point.y));
    }, { capture: true, passive: true, signal });
    // What scrolls away takes its frame along until the pointer moves again.
    window.addEventListener('scroll', () => reach(null), { capture: true, passive: true, signal });
    document.addEventListener('mouseleave', () => reach(null), { signal });

    return {
        async next(read: (point: PageEditorPoint) => PageEditorPreviewReply): Promise<PageEditorPreviewReply> {
            settle?.(null);
            const reached = new Promise<Element | null>(resolve => { settle = resolve; });
            reach(under);
            const element = await reached;
            if (signal.aborted) return { kind: 'unavailable' };
            const reply = element && point ? read(point) : null;
            return reply?.kind === 'picked' ? reply : { kind: 'noElement' };
        },
        dispose() {
            events.abort();
            settle?.(null);
            settle = undefined;
        },
    };
}
