export type NativeMemoryPressureReason = 'memory_warning' | 'background';

export type NativeMemoryPressureShedder = Readonly<{
    id: string;
    triggers?: readonly NativeMemoryPressureReason[];
    shed: (reason: NativeMemoryPressureReason) => void | Promise<void>;
}>;

const NOOP_DISPOSE = () => {};

/** Native-only on iOS/Android; web exports omit native shedders (mermaidWebViewRuntime, pdfjsWebViewRuntime, codemirrorWebViewRuntime, tiptapWebViewRuntime, xtermWebViewRuntime, stream WebView html, expo-image). */
export function registerNativeMemoryPressureShedder(_shedder: NativeMemoryPressureShedder): () => void {
    return NOOP_DISPOSE;
}

/** Native-only on iOS/Android; web exports omit default native cache shedders and their static assets. */
export function installDefaultNativeMemoryPressureShedders(): () => void {
    return NOOP_DISPOSE;
}
