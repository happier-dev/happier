import * as React from 'react';
import type { LayoutChangeEvent, View } from 'react-native';
import { readHappierVisibleLayoutWidth } from '@happier-dev/plugin-ui/presentation/pageMetrics';

export type WidthBeforePaint = Readonly<{
    /** `null` until the element was measured; a hidden one keeps its last width. */
    width: number | null;
    ref: React.RefObject<View | null>;
    onLayout: (event: LayoutChangeEvent) => void;
}>;

/**
 * An element's own width, already for the first frame the person sees. `onLayout` alone answers after that frame: a page
 * that arranges itself by its width would be drawn once, and on a busy computer for a while, in the wrong arrangement.
 *
 * `arrangement` names what else changes the element's width in the same render (a column beside it that moves below):
 * the element is then read again before that frame too. It isn't read on every render, because a width that changes the
 * page's height can bring the scrollbar in and out, which would never come to rest inside one frame.
 */
export function useWidthBeforePaint(arrangement?: string | boolean): WidthBeforePaint {
    const ref = React.useRef<View>(null);
    const [width, setWidth] = React.useState<number | null>(null);
    const read = React.useCallback((measured: number) => {
        const visible = readHappierVisibleLayoutWidth(Math.round(measured));
        if (visible !== null) setWidth(visible);
    }, []);
    React.useLayoutEffect(() => {
        // React Native's hosts and the browser's elements both answer `offsetWidth` at once, which no portable type names.
        read((ref.current as Partial<Pick<HTMLElement, 'offsetWidth'>> | null)?.offsetWidth ?? 0);
    }, [arrangement, read]);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => read(event.nativeEvent.layout.width), [read]);
    return { width, ref, onLayout };
}
