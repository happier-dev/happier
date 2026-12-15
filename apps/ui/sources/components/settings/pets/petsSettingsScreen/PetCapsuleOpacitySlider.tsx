import * as React from 'react';
import { View, type GestureResponderEvent, type LayoutChangeEvent, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Typography } from '@/constants/Typography';
import { Text } from '@/components/ui/text/Text';
import {
    PET_COMPANION_CAPSULE_OPACITY_MAX,
    PET_COMPANION_CAPSULE_OPACITY_MIN,
    normalizePetCompanionCapsuleOpacity,
    petCompanionCapsuleOpacityToPercent,
    resolvePetCompanionCapsuleOpacityFromTrackPosition,
} from '@/sync/domains/pets/companionCapsuleOpacity';
import { t } from '@/text';

type PetCapsuleOpacitySliderProps = Readonly<{
    value: number;
    onValueChange: (value: number) => void;
}>;

function readLocationX(event: GestureResponderEvent): number | null {
    const locationX = event.nativeEvent.locationX;
    return typeof locationX === 'number' && Number.isFinite(locationX) ? locationX : null;
}

export function PetCapsuleOpacitySlider(props: PetCapsuleOpacitySliderProps): React.ReactElement {
    const { theme } = useUnistyles();
    const [trackWidth, setTrackWidth] = React.useState(0);
    const value = normalizePetCompanionCapsuleOpacity(props.value);
    const progress = (value - PET_COMPANION_CAPSULE_OPACITY_MIN)
        / (PET_COMPANION_CAPSULE_OPACITY_MAX - PET_COMPANION_CAPSULE_OPACITY_MIN);
    const percent = petCompanionCapsuleOpacityToPercent(value);

    const updateFromEvent = React.useCallback((event: GestureResponderEvent) => {
        const locationX = readLocationX(event);
        if (locationX == null) return;
        props.onValueChange(resolvePetCompanionCapsuleOpacityFromTrackPosition({
            locationX,
            trackWidth,
        }));
    }, [props, trackWidth]);

    const handleTrackLayout = React.useCallback((event: LayoutChangeEvent) => {
        setTrackWidth(event.nativeEvent.layout.width);
    }, []);

    return (
        <View
            testID="settings-pets-desktop-overlay-capsule-opacity"
            accessibilityRole="adjustable"
            accessibilityLabel={t('settingsPets.desktopOverlayCapsuleOpacityTitle')}
            accessibilityValue={{ min: 0, max: 100, now: percent, text: `${percent}%` }}
            style={styles.row}
        >
            <View style={styles.header}>
                <View style={styles.copy}>
                    <Text numberOfLines={1} style={[styles.title, { color: theme.colors.text.primary }]}>
                        {t('settingsPets.desktopOverlayCapsuleOpacityTitle')}
                    </Text>
                    <Text numberOfLines={2} style={[styles.subtitle, { color: theme.colors.text.secondary }]}>
                        {t('settingsPets.desktopOverlayCapsuleOpacitySubtitle')}
                    </Text>
                </View>
                <Text
                    testID="settings-pets-desktop-overlay-capsule-opacity-value"
                    style={[styles.value, { color: theme.colors.text.secondary }]}
                >
                    {`${percent}%`}
                </Text>
            </View>
            <View
                testID="settings-pets-desktop-overlay-capsule-opacity-track"
                onLayout={handleTrackLayout}
                onStartShouldSetResponder={() => true}
                onMoveShouldSetResponder={() => true}
                onResponderGrant={updateFromEvent}
                onResponderMove={updateFromEvent}
                style={styles.trackHitbox}
            >
                <View style={[styles.track, { backgroundColor: theme.colors.border.default }]}>
                    <View
                        testID="settings-pets-desktop-overlay-capsule-opacity-fill"
                        style={[
                            styles.fill,
                            {
                                width: `${Math.round(progress * 100)}%`,
                                backgroundColor: theme.colors.button.primary.background,
                            },
                        ]}
                    />
                    <View
                        testID="settings-pets-desktop-overlay-capsule-opacity-thumb"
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
        paddingTop: 12,
        paddingBottom: 10,
        gap: 8,
    } satisfies ViewStyle,
    header: {
        alignItems: 'center',
        flexDirection: 'row',
        gap: 14,
        justifyContent: 'space-between',
    },
    copy: {
        flex: 1,
        minWidth: 0,
    },
    title: {
        ...Typography.default('semiBold'),
        fontSize: 15,
        lineHeight: 20,
    },
    subtitle: {
        ...Typography.default('regular'),
        fontSize: 13,
        lineHeight: 18,
    },
    value: {
        ...Typography.default('semiBold'),
        fontSize: 13,
        fontVariant: ['tabular-nums'],
        lineHeight: 18,
    },
    trackHitbox: {
        height: 36,
        justifyContent: 'center',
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
