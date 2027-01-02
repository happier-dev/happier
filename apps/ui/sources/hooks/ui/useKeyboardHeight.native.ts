import { Platform } from 'react-native';
import { useKeyboardState } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAppShellBottomInset } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { resolveKeyboardHeightWithinScaffold } from '@/components/sessions/keyboardAvoidance/composerKeyboardGeometry';

/**
 * Passive settled keyboard-height signal for chrome visibility and non-frame-critical layout.
 *
 * Do not use this hook for chat/session composer positioning or keyboard animation.
 * Composer surfaces should consume the session keyboard scaffold so Reanimated/RNKC
 * can own frame-accurate movement without React renders during the keyboard transition.
 */
function selectVisibleKeyboardHeight(state: Readonly<{ isVisible: boolean; height: number }>): number {
    return state.isVisible ? state.height : 0;
}

function selectKeyboardOpen(state: Readonly<{ isVisible: boolean; height: number }>): boolean {
    return state.isVisible && state.height > 0;
}

/**
 * Boolean soft-keyboard visibility signal for chrome that only hides/shows while the keyboard is open.
 * Skips `useSafeAreaInsets()` and avoids re-renders on keyboard height adjustments while open.
 */
export function useKeyboardOpen(): boolean {
    const selected = useKeyboardState(selectKeyboardOpen) as
        | boolean
        | Readonly<{ isVisible: boolean; height: number }>;
    return typeof selected === 'boolean'
        ? selected
        : Boolean(selected?.isVisible && selected.height > 0);
}

export function useKeyboardHeight(relativeTo: 'window' | 'layout' = 'window'): number {
    const safeArea = useSafeAreaInsets();
    const shellBottomInset = useAppShellBottomInset();
    const selected = useKeyboardState(selectVisibleKeyboardHeight) as
        | number
        | Readonly<{ isVisible: boolean; height: number }>;
    const visibleHeight = typeof selected === 'number'
        ? selected
        : (selected?.isVisible ? selected.height : 0);

    if (visibleHeight <= 0) return 0;

    // `react-native-keyboard-controller`'s `height` includes the bottom inset on iOS.
    // Android edge-to-edge keyboard height does not include it, so subtracting would under-report.
    const nativeDeduction = Platform.OS === 'ios' && shellBottomInset === 0 ? safeArea.bottom : 0;
    const layoutDeduction = relativeTo === 'layout' ? shellBottomInset : 0;
    return resolveKeyboardHeightWithinScaffold(visibleHeight, nativeDeduction + layoutDeduction);
}
