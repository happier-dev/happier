import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import {
    DEFAULT_BUILT_IN_PET_ID,
    resolveBuiltInPetPackage,
} from '@/components/pets/builtIns/builtInPetRegistry';
import { PetSprite } from '@/components/pets/render/PetSprite';
import { usePetAnimatedFrame } from '@/components/pets/render/usePetAnimatedFrame';
import { usePetSpritesheetSourceResult } from '@/components/pets/render/usePetSpritesheetSource';
import type { SelectedPetPackageSource } from '@/components/pets/source/resolveSelectedPetPackage';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useRuntimeActive } from '@/hooks/runtime/useRuntimeActive';
import { t } from '@/text';

const OVERVIEW_PREVIEW_SCALE = 0.45;

type PetsOverviewSectionProps = Readonly<{
    petName: string;
    petSource?: SelectedPetPackageSource | null;
    petsEnabled: boolean;
    desktopOverlayEnabled: boolean;
    showDesktopOverlayToggle: boolean;
    animationSpeeds?: Readonly<Record<string, unknown>>;
    onPetsEnabledChange: (enabled: boolean) => void;
    onDesktopOverlayEnabledChange: (enabled: boolean) => void;
}>;

export function PetsOverviewSection(props: PetsOverviewSectionProps): React.ReactElement {
    const { theme } = useUnistyles();
    const reducedMotion = useReducedMotionPreference();
    const runtimeActive = useRuntimeActive();
    const fallbackSource = React.useMemo<SelectedPetPackageSource>(
        () => ({ kind: 'builtIn', petId: DEFAULT_BUILT_IN_PET_ID }),
        [],
    );
    const spritesheet = usePetSpritesheetSourceResult(
        props.petSource ?? fallbackSource,
        DEFAULT_BUILT_IN_PET_ID,
        { fallbackOnError: false, fallbackWhileLoading: false },
    );
    const fallbackSpriteSource = resolveBuiltInPetPackage(DEFAULT_BUILT_IN_PET_ID).spritesheetSource;
    const frame = usePetAnimatedFrame({
        state: 'idle',
        reducedMotion,
        active: runtimeActive,
        animationSpeeds: props.animationSpeeds,
    });

    return (
        <ItemGroup title={t('settingsPets.overviewTitle')}>
            <View
                testID="settings-pets-overview"
                style={styles.overview}
            >
                <View
                    testID="settings-pets-overview-preview"
                    style={[
                        styles.previewStage,
                        { backgroundColor: theme.colors.surface.base, borderColor: theme.colors.border.default },
                    ]}
                >
                    <PetSprite
                        testID="settings-pets-overview-preview-sprite"
                        frame={frame}
                        spritesheetSource={spritesheet.source ?? fallbackSpriteSource}
                        scale={OVERVIEW_PREVIEW_SCALE}
                    />
                </View>
                <View style={styles.summary}>
                    <Text style={[styles.label, { color: theme.colors.text.secondary }]}>
                        {t('settingsPets.overviewCurrentPetLabel')}
                    </Text>
                    <Text
                        testID="settings-pets-overview-pet-name"
                        numberOfLines={2}
                        style={[styles.name, { color: theme.colors.text.primary }]}
                    >
                        {props.petName}
                    </Text>
                    <View style={styles.statusRow}>
                        <View
                            style={[
                                styles.statusDot,
                                {
                                    backgroundColor: props.petsEnabled
                                        ? theme.colors.status.connected
                                        : theme.colors.status.disconnected,
                                },
                            ]}
                        />
                        <Text style={[styles.statusText, { color: theme.colors.text.secondary }]}>
                            {props.petsEnabled
                                ? t('settingsPets.overviewStatusEnabled')
                                : t('settingsPets.overviewStatusHidden')}
                        </Text>
                    </View>
                </View>
            </View>
            <Item
                testID="settings-pets-overview-in-app-toggle"
                title={t('settingsPets.overviewInAppTitle')}
                subtitle={t('settingsPets.overviewInAppSubtitle')}
                icon={<Icon name="paw-print" size={24} color={theme.colors.accent.green} />}
                rightElement={(
                    <Switch
                        testID="settings-pets-overview-in-app-switch"
                        value={props.petsEnabled}
                        onValueChange={props.onPetsEnabledChange}
                    />
                )}
                showChevron={false}
            />
            {props.showDesktopOverlayToggle ? (
                <Item
                    testID="settings-pets-overview-desktop-toggle"
                    title={t('settingsPets.overviewDesktopTitle')}
                    subtitle={props.petsEnabled
                        ? t('settingsPets.overviewDesktopSubtitle')
                        : t('settingsPets.overviewDesktopRequiresPetsSubtitle')}
                    icon={<Icon name="desktop" size={24} color={theme.colors.accent.blue} />}
                    rightElement={(
                        <Switch
                            testID="settings-pets-overview-desktop-switch"
                            value={props.desktopOverlayEnabled}
                            disabled={!props.petsEnabled}
                            onValueChange={props.onDesktopOverlayEnabledChange}
                        />
                    )}
                    showChevron={false}
                />
            ) : null}
        </ItemGroup>
    );
}

const styles = StyleSheet.create({
    overview: {
        alignItems: 'center',
        flexDirection: 'row',
        gap: 16,
        paddingHorizontal: 16,
        paddingVertical: 14,
    },
    previewStage: {
        alignItems: 'center',
        borderRadius: 12,
        borderWidth: 1,
        height: 112,
        justifyContent: 'center',
        width: 112,
    },
    summary: {
        flex: 1,
        gap: 4,
        minWidth: 0,
    },
    label: {
        fontSize: 12,
        fontWeight: '600',
        letterSpacing: 0.2,
        textTransform: 'uppercase',
    },
    name: {
        fontSize: 18,
        fontWeight: '600',
    },
    statusRow: {
        alignItems: 'center',
        flexDirection: 'row',
        gap: 6,
        marginTop: 2,
    },
    statusDot: {
        borderRadius: 4,
        height: 8,
        width: 8,
    },
    statusText: {
        fontSize: 13,
    },
});
