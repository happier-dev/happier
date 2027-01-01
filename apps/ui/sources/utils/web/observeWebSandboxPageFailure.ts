import { isDesktopHost } from '@/utils/platform/desktopHost';

/** Failed iframe navigations can report load. Read the browser's record for this exact same-origin document. */
export function observeWebSandboxPageFailure(url: string, onError: () => void): (() => void) | undefined {
    if (isDesktopHost() || typeof PerformanceObserver === 'undefined') return undefined;
    const observer = new PerformanceObserver((list) => {
        const record = (list.getEntriesByName(url) as PerformanceResourceTiming[])[0];
        if (!record) return;
        observer.disconnect();
        // Browsers without responseStatus leave it undefined.
        if (record.responseStatus === 0 || record.responseStatus >= 400) onError();
    });
    observer.observe({ type: 'resource', buffered: true });
    return () => observer.disconnect();
}
