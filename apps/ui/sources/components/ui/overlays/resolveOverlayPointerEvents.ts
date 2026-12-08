import { Platform, StyleSheet, type ViewStyle } from 'react-native';

export type OverlayPointerEvents = 'box-none' | 'none' | 'auto' | 'box-only';

// Register all pointerEvents modes with StyleSheet.create so react-native-web compiles
// `'box-none'` and `'box-only'` into atomic CSS rules (`pointer-events: none !important` +
// `> * { pointer-events: auto }`). An unregistered inline `{ pointerEvents: 'box-none' }`
// emits invalid CSS `pointer-events: box-none` which browsers ignore (leaving `auto`).
const WEB_POINTER_EVENT_STYLES = StyleSheet.create({
    auto: { pointerEvents: 'auto' },
    none: { pointerEvents: 'none' },
    'box-none': { pointerEvents: 'box-none' },
    'box-only': { pointerEvents: 'box-only' },
});

/**
 * React Native owns responder routing through the `pointerEvents` prop, while
 * react-native-web now owns the same behavior through `style.pointerEvents`.
 * Keep that platform seam here so overlay consumers do not choose divergent
 * web/native behavior (or reintroduce the deprecated RNW prop path).
 */
export function resolveOverlayPointerEvents(pointerEvents: OverlayPointerEvents): Readonly<{
    nativePointerEvents: OverlayPointerEvents | undefined;
    webStyle: ViewStyle | undefined;
}> {
    if (Platform.OS === 'web') {
        return {
            nativePointerEvents: undefined,
            webStyle: WEB_POINTER_EVENT_STYLES[pointerEvents],
        };
    }

    return {
        nativePointerEvents: pointerEvents,
        webStyle: undefined,
    };
}
