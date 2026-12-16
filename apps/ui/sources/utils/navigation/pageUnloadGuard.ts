/**
 * Asks the browser to confirm closing or reloading the page while `hasUnsavedWork` says so. Returns its
 * removal. A host without page lifecycle events (native) has nothing to ask.
 */
export function installPageUnloadGuard(hasUnsavedWork: () => boolean): () => void {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {};
    const page = window;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
        if (!hasUnsavedWork()) return;
        event.preventDefault();
        event.returnValue = '';
    };
    page.addEventListener('beforeunload', handleBeforeUnload);
    return () => page.removeEventListener('beforeunload', handleBeforeUnload);
}
