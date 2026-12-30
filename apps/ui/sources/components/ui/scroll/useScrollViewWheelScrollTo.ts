import * as React from 'react';
import { Platform } from 'react-native';

import { useIsInsideModalBoundary } from '@/modal/context/ModalBoundaryContext';

type ScrollToOptions = Readonly<{
    y: number;
    animated?: boolean;
}>;

type ScrollToCapable = Readonly<{
    scrollTo: (options: ScrollToOptions) => void;
    getScrollableNode?: () => unknown;
}>;

export type ScrollViewWheelScrollHandlers = Readonly<{
    onScroll: (event: any) => void;
    onWheel: (event: any) => void;
}>;

export function useScrollViewWheelScrollTo(
    scrollRef: React.RefObject<ScrollToCapable | null>,
    options: Readonly<{
        enabled?: boolean;
        onScroll?: (event: any) => void;
        onWheel?: (event: any) => void;
    }> = {},
): ScrollViewWheelScrollHandlers {
    const scrollYRef = React.useRef(0);
    const isInsideModalBoundary = useIsInsideModalBoundary();
    const enabled = options.enabled ?? isInsideModalBoundary;
    const onScrollOption = options.onScroll;
    const onWheelOption = options.onWheel;

    const onScroll = React.useCallback((event: any) => {
        if (enabled) {
            scrollYRef.current = event?.nativeEvent?.contentOffset?.y ?? 0;
        }
        onScrollOption?.(event);
    }, [enabled, onScrollOption]);

    const onWheel = React.useCallback((event: any) => {
        onWheelOption?.(event);
        if (!enabled) return;
        if (Platform.OS !== 'web') return;

        const deltaY = event?.deltaY;
        if (typeof deltaY !== 'number' || Number.isNaN(deltaY)) return;

        if (event?.cancelable) {
            event?.preventDefault?.();
        }
        event?.stopPropagation?.();
        const scrollView = scrollRef.current;
        const node = scrollView?.getScrollableNode?.();
        const scrollTop = node && typeof node === 'object' && 'scrollTop' in node && typeof node.scrollTop === 'number'
            ? node.scrollTop
            : scrollYRef.current;
        const nextScrollY = Math.max(0, scrollTop + deltaY);
        scrollYRef.current = nextScrollY;
        scrollView?.scrollTo({ y: nextScrollY, animated: false });
    }, [enabled, onWheelOption, scrollRef]);

    return { onScroll, onWheel };
}
