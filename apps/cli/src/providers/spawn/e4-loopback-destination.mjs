// Worker fixture only. Invoke at native Exec or final HTTP dial, after Provider admission.
/** @param {string} admittedBaseUrl @param {string} listenerUrl @returns {(url: string) => string} */
export function bindAccountMessagesLoopback(admittedBaseUrl, listenerUrl) {
    const base = new URL(admittedBaseUrl);
    const listener = new URL(listenerUrl);
    if (base.origin !== 'https://api.cloudflare.com' || base.username || base.password
        || base.search || base.hash) {
        throw new Error('E4 requires the admitted Cloudflare Account Messages base');
    }
    if (listener.protocol !== 'http:' || listener.hostname !== '127.0.0.1' || !listener.port
        || listener.username || listener.password || listener.pathname !== '/' || listener.search || listener.hash) {
        throw new Error('E4 requires the loopback receiver origin');
    }
    return sourceUrl => {
        const source = new URL(sourceUrl);
        if (source.origin !== base.origin || source.username || source.password || source.hash
            || (source.pathname !== base.pathname && !source.pathname.startsWith(`${base.pathname}/`))) {
            throw new Error('E4 refused a request outside the admitted Account Messages base');
        }
        const target = new URL(listener.origin);
        target.pathname = source.pathname;
        target.search = source.search;
        return target.href;
    };
}
