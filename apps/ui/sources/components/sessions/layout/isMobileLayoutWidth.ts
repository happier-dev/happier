import { useWindowWidthAtLeast } from '@/utils/platform/useViewportClass';

export const MOBILE_LAYOUT_WEB_BREAKPOINT_PX = 768;

export function isMobileLayoutWidth(windowWidth: number): boolean {
    return windowWidth < MOBILE_LAYOUT_WEB_BREAKPOINT_PX;
}

/**
 * Boolean mobile-layout threshold subscription backed by canonical `useWindowWidthAtLeast`,
 * re-rendering only when crossing `MOBILE_LAYOUT_WEB_BREAKPOINT_PX` rather than on soft-keyboard
 * height changes or within-side width resizes.
 */
export function useIsMobileLayoutWidth(): boolean {
    return !useWindowWidthAtLeast(MOBILE_LAYOUT_WEB_BREAKPOINT_PX);
}
