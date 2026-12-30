import type { PageEditorRect } from './types';

type Selection = {
    id: string;
    element: Element;
    address: string;
    rect: PageEditorRect;
    viewportHeight: number | null;
    settle?: (rect: PageEditorRect | null) => void;
};

function sameRect(a: PageEditorRect, b: PageEditorRect): boolean {
    return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export function createPageSelectionRect(document: Document, onClear: () => void) {
    const window = document.defaultView!;
    const navigation: EventTarget | undefined = Reflect.get(window, 'navigation');
    let active: Selection | null = null;

    function clear(id?: string) {
        if (!active || (id && active.id !== id)) return;
        const previous = active;
        active = null;
        previous.settle?.(null);
        onClear();
    }

    function follow(id: string): Promise<PageEditorRect | null> | null {
        const selection = active;
        if (!selection || selection.id !== id || selection.settle) return null;
        const { element, address } = selection;
        const isCurrent = () => element.isConnected && element.ownerDocument === document && window.location.href === address;

        return new Promise(resolve => {
            const events = new window.AbortController();
            const checkDocument = () => { if (!isCurrent()) clear(id); };
            const pageLeft = () => clear(id);
            const read = () => {
                if (!isCurrent()) {
                    clear(id);
                    return;
                }
                let bounds = element.getBoundingClientRect();
                const previousHeight = selection.viewportHeight;
                if (previousHeight !== null) {
                    const viewportHeight = window.innerHeight;
                    selection.viewportHeight = viewportHeight;
                    const previous = selection.rect;
                    const wasVisible = previous.y < previousHeight && previous.y + previous.height > 0;
                    if (viewportHeight < previousHeight && wasVisible && (bounds.top < 0 || bounds.bottom > viewportHeight)) {
                        // The sheet that made the page shorter lies over its last strip with round corners.
                        element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
                        bounds = element.getBoundingClientRect();
                    }
                }
                const { x, y, width, height } = bounds;
                const rect = { x, y, width, height };
                if (sameRect(rect, selection.rect)) return;
                selection.rect = rect;
                selection.settle?.(rect);
            };
            const size = new window.ResizeObserver(read);
            const mutations = new window.MutationObserver(checkDocument);
            selection.settle = rect => {
                selection.settle = undefined;
                events.abort();
                size.disconnect();
                mutations.disconnect();
                resolve(rect);
            };
            const { signal } = events;
            window.addEventListener('scroll', read, { capture: true, signal });
            window.addEventListener('resize', read, { signal });
            window.addEventListener('pagehide', pageLeft, { signal });
            navigation?.addEventListener('currententrychange', checkDocument, { signal });
            size.observe(element, { box: 'border-box' });
            mutations.observe(document, { childList: true, subtree: true });
            // A change can occur between two managed evaluations.
            read();
        });
    }

    return {
        pick(id: string, element: Element, rect: PageEditorRect, keepVisibleOnResize = false) {
            active = {
                id, element, rect, address: window.location.href,
                viewportHeight: keepVisibleOnResize ? window.innerHeight : null,
            };
        },
        element(id: string) {
            return active?.id === id && active.element.isConnected && active.address === window.location.href ? active.element : null;
        },
        clear,
        follow,
    };
}
