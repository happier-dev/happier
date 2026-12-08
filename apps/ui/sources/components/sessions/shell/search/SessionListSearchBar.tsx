import * as React from 'react';
import { Animated, Easing, Platform, Pressable, View, type LayoutChangeEvent, type TextStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { resolveItemGroupContentHorizontalInsetPx } from '@/components/ui/lists/itemGroupSpacing';
import { TextInput } from '@/components/ui/text/Text';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';

// Long and gentle enough to follow the magnifier out of the header: the curve leaves its origin
// visibly instead of covering most of the distance in the first frames.
const SEARCH_BAR_ENTER_MS = 460;
const SEARCH_BAR_ENTER_EASING = Easing.bezier(0.4, 0, 0.2, 1);
const SEARCH_FIELD_HEIGHT_PX = 28;
const SEARCH_BAR_BOTTOM_PADDING_PX = 8;
/** The bar's height before it is measured, so the list reserves its inset in the opening commit. */
export const SESSION_LIST_SEARCH_BAR_ESTIMATED_HEIGHT_PX = SEARCH_FIELD_HEIGHT_PX + SEARCH_BAR_BOTTOM_PADDING_PX;
/** Reveals the bar in place if the opening control cannot be measured (it unmounted, or never answers). */
const SEARCH_BAR_ORIGIN_MEASURE_TIMEOUT_MS = 150;
/** The field's magnifier centre, from the field's left edge: border, padding, half the 16px icon. */
const SEARCH_FIELD_ICON_CENTER_X_PX = 1 + 6 + 8;
/** The field starts as a box this wide around the travelling magnifier, then grows to full width. */
const SEARCH_FIELD_START_WIDTH_PX = SEARCH_FIELD_ICON_CENTER_X_PX * 2;

type WindowMeasurable = Readonly<{
    measureInWindow?: (callback: (x: number, y: number, width: number, height: number) => void) => void;
}>;

/** The control search was opened from; the bar rises from its position. */
export type SessionListSearchOrigin = WindowMeasurable | null;
const SEARCH_INPUT_CHROME_RESET_STYLE = {
    outline: 'none',
    outlineStyle: 'none',
    outlineWidth: 0,
    outlineColor: 'transparent',
    outlineOffset: 0,
    boxShadow: 'none',
    borderWidth: 0,
    borderColor: 'transparent',
    backgroundColor: 'transparent',
    appearance: 'none',
    WebkitAppearance: 'none',
} as unknown as TextStyle;

const stylesheet = StyleSheet.create((theme) => ({
    overlay: {
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        zIndex: 2,
    },
    // Edges line up with the list's cards; the list's own header spacing sits above.
    container: {
        paddingHorizontal: resolveItemGroupContentHorizontalInsetPx(),
        paddingBottom: SEARCH_BAR_BOTTOM_PADDING_PX,
    },
    backdrop: {
        ...StyleSheet.absoluteFillObject,
        backgroundColor: theme.colors.background.canvas,
    },
    field: {
        height: SEARCH_FIELD_HEIGHT_PX,
        flexDirection: 'row',
        alignItems: 'center',
        paddingLeft: 7,
        paddingRight: 9,
        gap: 5,
    },
    // The session list's compact search field, as it looked beside the section header's magnifier.
    // Drawn as its own layer so it can grow around the magnifier without stretching the content.
    fieldChrome: {
        ...StyleSheet.absoluteFillObject,
        borderRadius: 7,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        // A quiet control fill, shared with the storage tabs above; distinct from the canvas and the cards.
        backgroundColor: theme.colors.segmentedControl.trackBackground,
    },
    content: {
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
    },
    input: {
        flex: 1,
        minWidth: 0,
        height: 20,
        lineHeight: 20,
        padding: 0,
        margin: 0,
        color: theme.colors.text.primary,
    },
    // One fixed slot, so the input keeps its width while the busy indicator replaces the clear control.
    trailingSlot: {
        width: 18,
        height: 20,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
}));

/**
 * The session list's search field, pinned over the top of the list while search is open.
 *
 * It is a sibling of the virtualized list, never a row in it: filtering, recycling and rows
 * scrolling offscreen cannot unmount the focused input. The list reserves the bar's height with a
 * top inset (`useSessionListSearchInset`), so the first results sit below it.
 */
export const SessionListSearchBar = React.memo(function SessionListSearchBar(props: Readonly<{
    query: string;
    /** Focus on mount only when the reader opened search; a retained query must not steal focus. */
    autoFocus: boolean;
    trailingAccessory?: React.ReactNode;
    onQueryChange: (query: string) => void;
    onFocus: () => void;
    onClose: () => void;
    onLayout: (event: LayoutChangeEvent) => void;
    /** Opened from this control: the bar rises from it into place. Absent, it only fades in. */
    origin?: SessionListSearchOrigin;
}>) {
    const { onClose, onLayout, origin, trailingAccessory } = props;
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const reducedMotion = useReducedMotionPreference();
    const fieldRef = React.useRef<View>(null);
    const revealStartedRef = React.useRef(false);
    const showTrailingAccessory = trailingAccessory != null && trailingAccessory !== false;
    const hasQuery = props.query.trim().length > 0;

    // One progress value drives the whole entrance on the native driver. The travel distances are
    // measured once and set before it starts; until then the bar stays hidden, so no frame shows it
    // in place before the motion begins. The whole field travels from the opening magnifier; its
    // chrome widens around the magnifier on the way and its text fades in as it gains room.
    const motion = React.useMemo(() => {
        const progress = new Animated.Value(0);
        const shown = new Animated.Value(0);
        const fieldDx = new Animated.Value(0);
        const fieldDy = new Animated.Value(0);
        const chromeDx = new Animated.Value(0);
        const chromeScaleFrom = new Animated.Value(1);
        const remaining = Animated.subtract(1, progress);
        return {
            progress,
            shown,
            fieldDx,
            fieldDy,
            chromeDx,
            chromeScaleFrom,
            fieldTransform: [
                { translateX: Animated.multiply(fieldDx, remaining) },
                { translateY: Animated.multiply(fieldDy, remaining) },
            ],
            chromeTransform: [
                { translateX: Animated.multiply(chromeDx, remaining) },
                { scaleX: Animated.add(chromeScaleFrom, Animated.multiply(progress, Animated.subtract(1, chromeScaleFrom))) },
            ],
            chromeOpacity: progress.interpolate({ inputRange: [0, 0.25], outputRange: [0, 1], extrapolate: 'clamp' }),
            contentOpacity: progress.interpolate({ inputRange: [0.3, 0.9], outputRange: [0, 1], extrapolate: 'clamp' }),
        };
    }, []);

    const reveal = React.useCallback((travel: Readonly<{ dx: number; dy: number; fieldWidth: number }> | null) => {
        if (revealStartedRef.current) return;
        revealStartedRef.current = true;
        if (!travel) {
            motion.progress.setValue(1);
            Animated.timing(motion.shown, {
                toValue: 1,
                duration: reducedMotion ? 0 : SEARCH_BAR_ENTER_MS / 2,
                easing: SEARCH_BAR_ENTER_EASING,
                useNativeDriver: Platform.OS !== 'web',
            }).start();
            return;
        }
        // scaleX grows the chrome about its centre; shifting it by the shrunk half keeps its left
        // edge around the magnifier for the whole motion.
        const scaleFrom = Math.min(1, SEARCH_FIELD_START_WIDTH_PX / travel.fieldWidth);
        motion.fieldDx.setValue(travel.dx);
        motion.fieldDy.setValue(travel.dy);
        motion.chromeScaleFrom.setValue(scaleFrom);
        motion.chromeDx.setValue(-(travel.fieldWidth / 2) * (1 - scaleFrom));
        motion.shown.setValue(1);
        Animated.timing(motion.progress, {
            toValue: 1,
            duration: SEARCH_BAR_ENTER_MS,
            easing: SEARCH_BAR_ENTER_EASING,
            useNativeDriver: Platform.OS !== 'web',
        }).start();
    }, [motion, reducedMotion]);

    React.useEffect(() => {
        if (reducedMotion || !origin?.measureInWindow) {
            reveal(null);
            return;
        }
        const timeout = setTimeout(() => reveal(null), SEARCH_BAR_ORIGIN_MEASURE_TIMEOUT_MS);
        return () => clearTimeout(timeout);
    }, [origin, reducedMotion, reveal]);

    // One measurement of the opening control and one of the field, on the bar's first layout. The
    // list compensates the inset this layout adds, so the control stays where it was measured.
    const handleLayout = React.useCallback((event: LayoutChangeEvent) => {
        onLayout(event);
        if (revealStartedRef.current || reducedMotion || !origin?.measureInWindow) return;
        const field = fieldRef.current as unknown as WindowMeasurable | null;
        if (!field?.measureInWindow) {
            reveal(null);
            return;
        }
        // Both measurements in parallel: on web each one waits a macrotask.
        let originBox: readonly number[] | null = null;
        let fieldBox: readonly number[] | null = null;
        const settle = () => {
            if (!originBox || !fieldBox) return;
            const [originX, originY, originWidth, originHeight] = originBox;
            const [fieldX, fieldY, fieldWidth, fieldHeight] = fieldBox;
            const dx = (originX + originWidth / 2) - (fieldX + SEARCH_FIELD_ICON_CENTER_X_PX);
            const dy = (originY + originHeight / 2) - (fieldY + fieldHeight / 2);
            const measured = [dx, dy, fieldWidth].every(Number.isFinite) && fieldWidth > 0 && (originWidth > 0 || originHeight > 0);
            reveal(measured ? { dx, dy, fieldWidth } : null);
        };
        origin.measureInWindow((...box) => { originBox = box; settle(); });
        field.measureInWindow((...box) => { fieldBox = box; settle(); });
    }, [onLayout, origin, reducedMotion, reveal]);

    const handleKeyPress = React.useCallback((event: { nativeEvent?: { key?: string } }) => {
        if (event.nativeEvent?.key === 'Escape') onClose();
    }, [onClose]);

    return (
        <Animated.View style={[styles.overlay, { opacity: motion.shown }]}>
            <View testID="session-list-search-bar" onLayout={handleLayout} style={styles.container}>
                <Animated.View pointerEvents="none" style={[styles.backdrop, { opacity: motion.progress }]} />
                <Animated.View ref={fieldRef} style={[styles.field, { transform: motion.fieldTransform }]}>
                    <Animated.View
                        pointerEvents="none"
                        style={[styles.fieldChrome, { opacity: motion.chromeOpacity, transform: motion.chromeTransform }]}
                    />
                    <Icon name="magnifying-glass" size={16} color={theme.colors.accent.blue} />
                    <Animated.View style={[styles.content, { opacity: motion.contentOpacity }]}>
                        <TextInput
                            testID="session-list-search-input"
                            accessibilityLabel={t('sessionsList.searchSessions')}
                            placeholder={t('sessionsList.searchSessionsPlaceholder')}
                            placeholderTextColor={theme.colors.text.tertiary}
                            value={props.query}
                            onChangeText={props.onQueryChange}
                            onFocus={props.onFocus}
                            onKeyPress={handleKeyPress}
                            autoFocus={props.autoFocus}
                            returnKeyType="search"
                            autoCapitalize="none"
                            autoCorrect={false}
                            style={[styles.input, SEARCH_INPUT_CHROME_RESET_STYLE]}
                        />
                        <View testID="session-list-search-trailing-accessory" style={styles.trailingSlot}>
                            {showTrailingAccessory ? (
                                <View
                                    pointerEvents="none"
                                    accessibilityElementsHidden={true}
                                    importantForAccessibility="no-hide-descendants"
                                >
                                    {trailingAccessory}
                                </View>
                            ) : (
                                <Pressable
                                    testID="session-list-search-clear"
                                    accessibilityRole="button"
                                    accessibilityLabel={hasQuery ? t('common.clearSearch') : t('common.close')}
                                    onPress={onClose}
                                    hitSlop={10}
                                    style={styles.trailingSlot}
                                >
                                    <Icon name="x-circle" size={14} color={theme.colors.text.tertiary} />
                                </Pressable>
                            )}
                        </View>
                    </Animated.View>
                </Animated.View>
            </View>
        </Animated.View>
    );
});
