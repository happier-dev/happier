import type { OpenableContentRef, RenderContext } from '@happier-dev/plugin-sdk/ui';

/** Follow the mounted file's invalidations. The reader still decides whether its edition changed. */
export function watchWorkspaceDocument(
    { hostApi, signal }: Pick<RenderContext, 'hostApi' | 'signal'>,
    ref: OpenableContentRef,
    listener: () => void,
): () => void {
    const controller = new AbortController();
    let release: (() => void) | undefined;
    const stop = () => {
        signal.removeEventListener('abort', stop);
        controller.abort();
        const dispose = release;
        release = undefined;
        dispose?.();
    };
    if (signal.aborted) return stop;
    signal.addEventListener('abort', stop, { once: true });
    void hostApi.watchOpenableContent(ref, () => {
        if (!controller.signal.aborted) listener();
    }, { signal: controller.signal }).then(subscription => {
        if (controller.signal.aborted) void subscription.dispose();
        else release = () => { void subscription.dispose(); };
    }, stop);
    return stop;
}
