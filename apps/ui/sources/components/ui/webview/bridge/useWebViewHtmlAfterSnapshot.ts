import * as React from 'react';

/**
 * The HTML an editor's web view shows. New HTML (another theme or font size) reloads
 * the page, and the page may hold typed text it hasn't reported yet, so the page is
 * read first and replaced after its answer. A page that doesn't answer is replaced too.
 */
export function useWebViewHtmlAfterSnapshot(
    html: string,
    readyRef: Readonly<React.RefObject<boolean>>,
    requestSnapshot: () => Promise<unknown>,
): string {
    const [shownHtml, setShownHtml] = React.useState(html);
    React.useEffect(() => {
        if (html === shownHtml) return;
        if (!readyRef.current) {
            setShownHtml(html);
            return;
        }
        let cancelled = false;
        const show = () => { if (!cancelled) setShownHtml(html); };
        void requestSnapshot().then(show, show);
        return () => { cancelled = true; };
    }, [html, shownHtml, readyRef, requestSnapshot]);
    return shownHtml;
}
