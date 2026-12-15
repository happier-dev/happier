import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import {
    PET_ANIMATION_ROWS_V1,
    PET_ANIMATION_STATES_V1,
    type PetAnimationStateV1,
} from '@happier-dev/protocol';
import { DEFAULT_BUILT_IN_PET_ID, resolveBuiltInPetPackage } from '@/components/pets/builtIns/builtInPetRegistry';
import type { SelectedPetPackageSource } from '@/components/pets/source/resolveSelectedPetPackage';
import { PetSprite } from '@/components/pets/render/PetSprite';
import { usePetAnimatedFrame } from '@/components/pets/render/usePetAnimatedFrame';
import { usePetSpritesheetSourceResult } from '@/components/pets/render/usePetSpritesheetSource';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import type { TranslationKeyNoParams } from '@/text/i18n';
import { t } from '@/text';
import {
    PET_COMPANION_ANIMATION_SPEEDS_DEFAULT,
    normalizePetCompanionAnimationSpeed,
    resolvePetCompanionAnimationSpeed,
    type PetCompanionAnimationSpeeds,
} from '@/sync/domains/pets/companionAnimationSpeeds';

import { PetAnimationSpeedSlider } from './PetAnimationSpeedSlider';

const PREVIEW_LOOP_COUNT = 3;
const PREVIEW_SPRITE_SCALE = 0.5;

const ANIMATION_STATE_LABEL_KEYS = {
    idle: 'settingsPets.animationStateIdle',
    'running-right': 'settingsPets.animationStateRunningRight',
    'running-left': 'settingsPets.animationStateRunningLeft',
    waving: 'settingsPets.animationStateWaving',
    jumping: 'settingsPets.animationStateJumping',
    failed: 'settingsPets.animationStateFailed',
    waiting: 'settingsPets.animationStateWaiting',
    running: 'settingsPets.animationStateRunning',
    review: 'settingsPets.animationStateReview',
} satisfies Record<PetAnimationStateV1, TranslationKeyNoParams>;

type PetsAnimationSettingsSectionProps = Readonly<{
    animationSpeeds: PetCompanionAnimationSpeeds;
    selectedPetSource?: SelectedPetPackageSource | null;
    onAnimationSpeedChange: (state: PetAnimationStateV1, speed: number) => void;
}>;

function resolvePreviewDurationMs(state: PetAnimationStateV1, speed: number): number {
    const row = PET_ANIMATION_ROWS_V1.find((entry) => entry.state === state) ?? PET_ANIMATION_ROWS_V1[0];
    if (!row) return 0;
    const loopDurationMs = row.durationsMs.reduce((sum, value) => sum + value, 0) / Math.max(0.01, speed);
    return Math.round(loopDurationMs * PREVIEW_LOOP_COUNT);
}

export function PetsAnimationSettingsSection(props: PetsAnimationSettingsSectionProps): React.ReactElement {
    const { theme } = useUnistyles();
    const [selectedState, setSelectedState] = React.useState<PetAnimationStateV1>('idle');
    const [playing, setPlaying] = React.useState(false);
    const fallbackSource = React.useMemo<SelectedPetPackageSource>(
        () => ({ kind: 'builtIn', petId: DEFAULT_BUILT_IN_PET_ID }),
        [],
    );
    const previewSpritesheet = usePetSpritesheetSourceResult(
        props.selectedPetSource ?? fallbackSource,
        DEFAULT_BUILT_IN_PET_ID,
        { fallbackOnError: false, fallbackWhileLoading: false },
    );
    const fallbackSpriteSource = resolveBuiltInPetPackage(DEFAULT_BUILT_IN_PET_ID).spritesheetSource;
    const speed = resolvePetCompanionAnimationSpeed(props.animationSpeeds, selectedState);
    const activeSpeeds = React.useMemo<PetCompanionAnimationSpeeds>(() => {
        const source = props.animationSpeeds ?? PET_COMPANION_ANIMATION_SPEEDS_DEFAULT;
        const next = Object.fromEntries(
            PET_ANIMATION_STATES_V1.map((state) => [
                state,
                state === selectedState
                    ? speed
                    : resolvePetCompanionAnimationSpeed(source, state),
            ]),
        ) as Record<PetAnimationStateV1, number>;
        return next;
    }, [props.animationSpeeds, selectedState, speed]);
    const frame = usePetAnimatedFrame({
        state: selectedState,
        reducedMotion: false,
        active: playing,
        animationSpeeds: activeSpeeds,
    });
    const previewDurationMs = resolvePreviewDurationMs(selectedState, speed);

    React.useEffect(() => {
        if (!playing) return undefined;
        const timer = setTimeout(() => setPlaying(false), previewDurationMs);
        return () => clearTimeout(timer);
    }, [playing, previewDurationMs]);

    const selectPreviewState = React.useCallback((state: PetAnimationStateV1) => {
        setPlaying(false);
        setSelectedState(state);
    }, []);

    const rows = PET_ANIMATION_ROWS_V1;

    return (
        <ItemGroup
            title={t('settingsPets.animationTitle')}
            footer={t('settingsPets.animationSubtitle')}
        >
            <View testID="settings-pets-animation-preview" style={styles.previewSection}>
                <View
                    testID="settings-pets-animation-preview-sprite"
                    style={[
                        styles.previewStage,
                        { backgroundColor: theme.colors.surface.base, borderColor: theme.colors.border.default },
                    ]}
                >
                    <PetSprite
                        frame={frame}
                        spritesheetSource={previewSpritesheet.source ?? fallbackSpriteSource}
                        scale={PREVIEW_SPRITE_SCALE}
                    />
                </View>
                <View style={styles.previewControls}>
                    <Text style={[styles.previewTitle, { color: theme.colors.text.primary }]}>
                        {t('settingsPets.animationPreviewTitle')}
                    </Text>
                    <View style={styles.stateButtons}>
                        {PET_ANIMATION_STATES_V1.map((state) => {
                            const selected = state === selectedState;
                            return (
                                <Pressable
                                    key={state}
                                    testID={`settings-pets-animation-state-${state}`}
                                    accessibilityRole="radio"
                                    accessibilityState={{ selected }}
                                    onPress={() => selectPreviewState(state)}
                                    style={[
                                        styles.stateButton,
                                        {
                                            borderColor: selected
                                                ? theme.colors.button.primary.background
                                                : theme.colors.border.default,
                                            backgroundColor: selected
                                                ? theme.colors.surface.selected
                                                : theme.colors.surface.base,
                                        },
                                    ]}
                                >
                                    <Text style={{ color: theme.colors.text.primary }}>
                                        {t(ANIMATION_STATE_LABEL_KEYS[state])}
                                    </Text>
                                </Pressable>
                            );
                        })}
                    </View>
                    <Pressable
                        testID="settings-pets-animation-preview-toggle"
                        accessibilityRole="button"
                        accessibilityLabel={playing
                            ? t('settingsPets.animationPreviewStop')
                            : t('settingsPets.animationPreviewPlay')}
                        onPress={() => setPlaying((current) => !current)}
                        style={[
                            styles.playButton,
                            { backgroundColor: theme.colors.button.primary.background },
                        ]}
                    >
                        <Text style={{ color: theme.colors.button.primary.tint }}>
                            {playing
                                ? t('settingsPets.animationPreviewStop')
                                : t('settingsPets.animationPreviewPlay')}
                        </Text>
                    </Pressable>
                    <Text style={[styles.previewHint, { color: theme.colors.text.secondary }]}>
                        {t('settingsPets.animationPreviewHint')}
                    </Text>
                </View>
            </View>
            {rows.map((row, index) => (
                <PetAnimationSpeedSlider
                    key={row.state}
                    testID={`settings-pets-animation-speed-${row.state}`}
                    stateLabel={t(ANIMATION_STATE_LABEL_KEYS[row.state])}
                    value={resolvePetCompanionAnimationSpeed(props.animationSpeeds, row.state)}
                    onSelect={() => setSelectedState(row.state)}
                    onValueChange={(nextSpeed) => {
                        props.onAnimationSpeedChange(row.state, normalizePetCompanionAnimationSpeed(nextSpeed));
                    }}
                    showDivider={index < rows.length - 1}
                />
            ))}
        </ItemGroup>
    );
}

const styles = StyleSheet.create({
    previewSection: {
        alignItems: 'center',
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 16,
        paddingHorizontal: 16,
        paddingVertical: 14,
    },
    previewStage: {
        alignItems: 'center',
        borderWidth: 1,
        borderRadius: 10,
        height: 128,
        justifyContent: 'center',
        width: 128,
    },
    previewControls: {
        alignItems: 'flex-start',
        flex: 1,
        gap: 8,
        minWidth: 180,
    },
    previewTitle: {
        fontSize: 14,
        fontWeight: '600',
    },
    stateButtons: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 6,
    },
    stateButton: {
        borderRadius: 999,
        borderWidth: 1,
        paddingHorizontal: 10,
        paddingVertical: 5,
    },
    playButton: {
        borderRadius: 8,
        paddingHorizontal: 12,
        paddingVertical: 7,
    },
    previewHint: {
        fontSize: 12,
    },
});
