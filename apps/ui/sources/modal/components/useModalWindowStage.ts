import { useWindowDimensions, type ViewStyle } from 'react-native';

import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';

/**
 * The style that lets raw (chrome-less) modal content cover the whole window.
 *
 * The modal host centres its child inside the safe area. Content that draws its own full-screen
 * stage (the Supporter thank-you, a floating corner preview) sizes itself to the window and shifts
 * back by half the inset difference, so it lines up with the window edges on every device.
 */
export function useModalWindowStage(): Readonly<{
    style: ViewStyle;
    width: number;
    height: number;
    insets: ReturnType<typeof useChromeSafeAreaInsets>;
}> {
    const { width, height } = useWindowDimensions();
    const insets = useChromeSafeAreaInsets();
    return {
        width,
        height,
        insets,
        style: {
            width,
            height,
            transform: [
                { translateX: (insets.right - insets.left) / 2 },
                { translateY: (insets.bottom - insets.top) / 2 },
            ],
        },
    };
}
