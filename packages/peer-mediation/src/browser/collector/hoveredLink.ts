export const BROWSER_HOVERED_LINK_BINDING = '__happierHoveredLink';

/** Observes the destination the page actually presents to a mouse pointer. */
export function buildBrowserHoveredLinkScript(report: string, enabled = true): string {
    return `(() => {
        const key = '__happierStopHoveredLink';
        globalThis[key]?.();
        if (!${enabled}) return;
        const report = ${report};
        let destination = null;
        const linkFor = node => node instanceof Element ? node.closest('a[href], area[href]') : null;
        const publish = link => {
            let next = null;
            if (link) {
                try {
                    const url = new URL(link.getAttribute('href'), link.baseURI);
                    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) next = url.href;
                } catch { /* An unresolved destination is unknown. */ }
            }
            if (next === destination) return;
            destination = next;
            report(next);
        };
        const enter = event => {
            if (event.isTrusted && event.pointerType === 'mouse') {
                for (const node of event.composedPath()) {
                    const link = linkFor(node);
                    if (link) { publish(link); return; }
                }
                publish(null);
            }
        };
        const leave = event => {
            if (event.isTrusted && event.pointerType === 'mouse') publish(linkFor(event.relatedTarget));
        };
        const clear = () => publish(null);
        window.addEventListener('pointerover', enter, true);
        window.addEventListener('pointerout', leave, true);
        window.addEventListener('blur', clear);
        window.addEventListener('pagehide', clear);
        globalThis[key] = () => {
            window.removeEventListener('pointerover', enter, true);
            window.removeEventListener('pointerout', leave, true);
            window.removeEventListener('blur', clear);
            window.removeEventListener('pagehide', clear);
            delete globalThis[key];
        };
    })(); true;`;
}
