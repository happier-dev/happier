import * as React from 'react';
import { Animated } from 'react-native';
import ReanimatedAnimated, {
    cancelAnimation,
    useAnimatedStyle,
    useSharedValue,
    withTiming,
} from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { SelectionListBackChip } from './SelectionListBackChip';
import { selectionListTestId } from './_shared';
import { Icon } from '@/components/ui/icons/Icon';

const SEARCH_ICON_SIZE = 16;
const LEADING_SWAP_DURATION_MS = 180;
const LEADING_WIDTH_SEARCH_PX = 24;
const LEADING_WIDTH_BACK_CHIP_PX = 96;
/** The chip without a parent name: its 14 px arrow between its 8 px sides. */
const LEADING_WIDTH_BACK_ARROW_PX = 30;

export const SELECTION_LIST_SEARCH_GLYPH_SLOT_INSET_PX = (LEADING_WIDTH_SEARCH_PX - SEARCH_ICON_SIZE) / 2;

const stylesheet = StyleSheet.create(() => ({
    leadingSlot: {
        marginRight: 8,
        alignItems: 'center',
        justifyContent: 'center',
    },
    leadingSearchIcon: {
        width: SEARCH_ICON_SIZE,
        height: SEARCH_ICON_SIZE,
        alignItems: 'center',
        justifyContent: 'center',
    },
    leadingBackWrap: {
        flexShrink: 1,
    },
}));

export type SelectionListSearchHeaderLeadingSlotProps = Readonly<{
    canPop: boolean;
    backLabel?: string;
    onPopStep?: () => void;
    reducedMotion: boolean;
    rootTestID?: string;
}>;

export const SelectionListSearchHeaderLeadingSlot = React.memo(function SelectionListSearchHeaderLeadingSlot(
    props: SelectionListSearchHeaderLeadingSlotProps,
): React.ReactElement {
    const { theme } = useUnistyles();
    const styles = stylesheet;
    const [searchOpacity] = React.useState(() => new Animated.Value(props.canPop ? 0 : 1));
    const [backOpacity] = React.useState(() => new Animated.Value(props.canPop ? 1 : 0));
    const lastCanPopRef = React.useRef<boolean>(props.canPop);
    const targetWidth = !props.canPop ? LEADING_WIDTH_SEARCH_PX
        : props.backLabel ? LEADING_WIDTH_BACK_CHIP_PX : LEADING_WIDTH_BACK_ARROW_PX;
    const leadingWidth = useSharedValue(targetWidth);

    React.useLayoutEffect(() => {
        if (leadingWidth.value === targetWidth) return;
        leadingWidth.value = props.reducedMotion ? targetWidth : withTiming(targetWidth, { duration: LEADING_SWAP_DURATION_MS });
    }, [props.reducedMotion, targetWidth, leadingWidth]);
    React.useEffect(() => () => cancelAnimation(leadingWidth), [leadingWidth]);

    React.useEffect(() => {
        if (lastCanPopRef.current === props.canPop) return undefined;
        lastCanPopRef.current = props.canPop;
        if (props.reducedMotion) {
            searchOpacity.setValue(props.canPop ? 0 : 1);
            backOpacity.setValue(props.canPop ? 1 : 0);
            return undefined;
        }
        const animation = Animated.parallel([
            Animated.timing(searchOpacity, {
                toValue: props.canPop ? 0 : 1,
                duration: LEADING_SWAP_DURATION_MS,
                useNativeDriver: true,
            }),
            Animated.timing(backOpacity, {
                toValue: props.canPop ? 1 : 0,
                duration: LEADING_SWAP_DURATION_MS,
                useNativeDriver: true,
            }),
        ]);
        animation.start();
        return () => animation.stop();
    }, [props.canPop, props.reducedMotion, searchOpacity, backOpacity]);

    const leadingAnimatedStyle = useAnimatedStyle(() => ({
        width: props.reducedMotion ? targetWidth : leadingWidth.value,
    }), [leadingWidth, props.reducedMotion, targetWidth]);

    const handlePopStep = React.useCallback(() => {
        props.onPopStep?.();
    }, [props.onPopStep]);

    return (
        <ReanimatedAnimated.View
            testID={selectionListTestId(props.rootTestID, 'leading', 'animator')}
            style={[styles.leadingSlot, leadingAnimatedStyle]}
        >
            {!props.canPop ? (
                <Animated.View
                    testID={selectionListTestId(props.rootTestID, 'leading', 'search-icon')}
                    style={[styles.leadingSearchIcon, { opacity: searchOpacity }]}
                >
                    <Icon name="magnifying-glass" size={SEARCH_ICON_SIZE} color={theme.colors.text.secondary} />
                </Animated.View>
            ) : (
                <Animated.View style={[styles.leadingBackWrap, { opacity: backOpacity }]}>
                    <SelectionListBackChip
                        label={props.backLabel ?? ''}
                        onPress={handlePopStep}
                        testID={selectionListTestId(props.rootTestID, 'leading', 'back-chip')}
                    />
                </Animated.View>
            )}
        </ReanimatedAnimated.View>
    );
});
