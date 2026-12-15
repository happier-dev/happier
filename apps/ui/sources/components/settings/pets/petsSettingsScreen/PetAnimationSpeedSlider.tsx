import * as React from 'react';
import { View, type GestureResponderEvent, type LayoutChangeEvent, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Typography } from '@/constants/Typography';
import { Text } from '@/components/ui/text/Text';
import {
    PET_COMPANION_ANIMATION_SPEED_MAX,
    PET_COMPANION_ANIMATION_SPEED_MIN,
    PET_COMPANION_ANIMATION_SPEED_STEP,
    formatPetCompanionAnimationSpeed,
    normalizePetCompanionAnimationSpeed,
    resolvePetCompanionAnimationSpeedFromTrackPosition,
} from '@/sync/domains/pets/companionAnimationSpeeds';

type PetAnimationSpeedSliderProps = Readonly<{
    stateLabel: string;
    value: number;
    testID: string;
    onValueChange: (value: number) => void;
    onSelect?: () => void;
    showDivider?: boolean;
}>;

function readLocationX(event: GestureResponderEvent): number | null {
    const locationX = event.nativeEvent.locationX;
    return typeof locationX === 'number' && Number.isFinite(locationX) ? locationX : null;
}

export function PetAnimationSpeedSlider(props: PetAnimationSpeedSliderProps): React.ReactElement {
    const { theme } = useUnistyles();
    const [trackWidth, setTrackWidth] = React.useState(0);
    const value = normalizePetCompanionAnimationSpeed(props.value);
    const progress = (value - PET_COMPANION_ANIMATION_SPEED_MIN)
        / (PET_COMPANION_ANIMATION_SPEED_MAX - PET_COMPANION_ANIMATION_SPEED_MIN);
    const formattedValue = formatPetCompanionAnimationSpeed(value);

    const updateFromEvent = React.useCallback((event: GestureResponderEvent) => {
        const locationX = readLocationX(event);
        if (locationX == null) return;
        props.onSelect?.();
        props.onValueChange(resolvePetCompanionAnimationSpeedFromTrackPosition({
            locationX,
            trackWidth,
        }));
    }, [props, trackWidth]);

    const handleTrackLayout = React.useCallback((event: LayoutChangeEvent) => {
        setTrackWidth(event.nativeEvent.layout.width);
    }, []);

    const nudge = React.useCallback((direction: 1 | -1) => {
        props.onSelect?.();
        const next = value + (direction * PET_COMPANION_ANIMATION_SPEED_STEP);
        props.onValueChange(normalizePetCompanionAnimationSpeed(next));
    }, [props, value]);

    return (
        <View
            testID={props.testID}
            accessibilityRole="adjustable"
            accessibilityLabel={`${props.stateLabel}: ${formattedValue}`}
            accessibilityValue={{
                min: Math.round(PET_COMPANION_ANIMATION_SPEED_MIN * 100),
                max: Math.round(PET_COMPANION_ANIMATION_SPEED_MAX * 100),
                now: Math.round(value * 100),
            }}
            accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
            onAccessibilityAction={(event) => {
                if (event.nativeEvent.actionName === 'increment') nudge(1);
                if (event.nativeEvent.actionName === 'decrement') nudge(-1);
            }}
            style={styles.row}
        >
            <View style={styles.header}>
                <Text numberOfLines={1} style={[styles.title, { color: theme.colors.text.primary }]}>
                    {props.stateLabel}
                </Text>
                <Text
                    testID={`${props.testID}-value`}
                    style={[styles.value, { color: theme.colors.text.secondary }]}
                >
                    {formattedValue}
                </Text>
            </View>
            <View
                testID={`${props.testID}-track`}
                onLayout={handleTrackLayout}
                onStartShouldSetResponder={() => true}
                onMoveShouldSetResponder={() => true}
                onResponderGrant={updateFromEvent}
                onResponderMove={updateFromEvent}
                style={[
                    styles.trackHitbox,
                    props.showDivider === false ? styles.lastRowPadding : null,
                ]}
            >
                <View style={[styles.track, { backgroundColor: theme.colors.border.default }]}>
                    <View
                        testID={`${props.testID}-fill`}
                        style={[
                            styles.fill,
                            {
                                width: `${Math.round(progress * 100)}%`,
                                backgroundColor: theme.colors.button.primary.background,
                            },
                        ]}
                    />
                    <View
                        testID={`${props.testID}-thumb`}
                        style={[
                            styles.thumb,
                            {
                                left: `${Math.round(progress * 100)}%`,
                                backgroundColor: theme.colors.button.primary.background,
                                borderColor: theme.colors.surface.base,
                            },
                        ]}
                    />
                </View>
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    row: {
        paddingHorizontal: 16,
        paddingTop: 10,
        paddingBottom: 6,
        gap: 4,
    } satisfies ViewStyle,
    header: {
        alignItems: 'center',
        flexDirection: 'row',
        gap: 14,
        justifyContent: 'space-between',
    },
    title: {
        ...Typography.default('semiBold'),
        fontSize: 14,
        lineHeight: 20,
    },
    value: {
        ...Typography.default('semiBold'),
        fontSize: 13,
        fontVariant: ['tabular-nums'],
        lineHeight: 18,
    },
    trackHitbox: {
        height: 32,
        justifyContent: 'center',
    },
    lastRowPadding: {
        paddingBottom: 2,
    },
    track: {
        borderRadius: 999,
        height: 6,
        overflow: 'visible',
        position: 'relative',
    },
    fill: {
        borderRadius: 999,
        height: 6,
    },
    thumb: {
        borderRadius: 12,
        borderWidth: 3,
        height: 24,
        marginLeft: -12,
        marginTop: -9,
        position: 'absolute',
        top: 0,
        width: 24,
    },
});
