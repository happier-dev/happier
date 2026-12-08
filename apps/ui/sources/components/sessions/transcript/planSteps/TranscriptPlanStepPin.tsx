import * as React from 'react';
import { View } from 'react-native';
import { HAPPIER_PAGE_METRICS, HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { TranscriptTopBannerSlot } from '@/components/sessions/transcript/TranscriptTopBannerSlot';
import { TRANSCRIPT_FOLD_GUTTER_PX } from '@/components/sessions/transcript/fold/TranscriptFoldHeader';
import type { TranscriptPlanStepUnitItem } from '@/components/sessions/transcript/turnGrouping/buildTranscriptTurnUnits';
import { useTranscriptRowAboveViewport } from '@/components/sessions/transcript/viewport/visibility/transcriptLeadingRowStore';
import { ActivitySpinner, iconMatchedSpinnerSize } from '@/components/ui/feedback/ActivitySpinner';
import { WordCrossFade } from '@/components/ui/motion/WordCrossFade';
import { SurfaceRim } from '@/components/ui/surfaces/SurfaceRim';
import { Text } from '@/components/ui/text/Text';
import { workStatusGlyphColor } from '@/components/work/status/workStatusTreatment';
import { Typography } from '@/constants/Typography';
import { shadowLevelStyle } from '@/shadowElevation';
import { t } from '@/text';

const MARK_SIZE_PX = 16;

/**
 * The step in progress, held at the top of the transcript while its own header is scrolled away (#993): its mark,
 * title and place in the plan, in the transcript's one top banner slot. A new step swaps its title in place; the
 * pin leaves when the header comes back into view or the turn ends. Pressing it brings the header back.
 */
export const TranscriptPlanStepPin = React.memo(function TranscriptPlanStepPin(props: Readonly<{
    sessionId: string;
    /** The running turn's active step header and its row index; null hides the pin. */
    step: TranscriptPlanStepUnitItem | null;
    sourceIndex: number | null;
    onPress: (step: TranscriptPlanStepUnitItem) => void;
}>) {
    const headerAbove = useTranscriptRowAboveViewport(props.sessionId, props.step ? props.sourceIndex : null);
    if (!props.step || !headerAbove) return null;
    return <TranscriptPlanStepPinBanner step={props.step} onPress={props.onPress} />;
});

function TranscriptPlanStepPinBanner(props: Readonly<{
    step: TranscriptPlanStepUnitItem;
    onPress: (step: TranscriptPlanStepUnitItem) => void;
}>) {
    const { theme } = useUnistyles();
    const { step, onPress } = props;
    const position = t('session.transcript.planStepPosition', { step: step.position, total: step.total });
    return (
        <TranscriptTopBannerSlot testID="transcript-plan-step-pin">
            <View style={styles.material}>
                <HappierPressable
                    testID="transcript-plan-step-pin-button"
                    accessibilityRole="button"
                    accessibilityLabel={t('session.transcript.planStepPinA11y', { title: step.title, position })}
                    onPress={() => onPress(step)}
                    style={({ pressed }) => [styles.row, pressed && styles.pressed]}
                >
                    <View style={styles.gutter}>
                        <ActivitySpinner size={iconMatchedSpinnerSize(MARK_SIZE_PX)} color={workStatusGlyphColor(theme.colors, 'neutral')} />
                    </View>
                    <WordCrossFade wordKey={step.stepId} style={styles.titleSlot}>
                        <Text style={styles.title} numberOfLines={1}>{step.title}</Text>
                    </WordCrossFade>
                    <Text style={styles.position} numberOfLines={1}>{position}</Text>
                </HappierPressable>
                <SurfaceRim role="floating" radius={theme.parts.composer.radius} border="modal" />
            </View>
        </TranscriptTopBannerSlot>
    );
}

const styles = StyleSheet.create((theme) => ({
    // The slot's floating banner material (`WarningActionBanner` floating): opaque fill, rim, low elevation.
    material: {
        borderRadius: theme.parts.composer.radius,
        backgroundColor: theme.colors.edge.floatingFill,
        ...shadowLevelStyle(theme.colors.shadowLevels[2]),
    },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        minHeight: HAPPIER_PAGE_METRICS.controlHeightPx,
        paddingVertical: theme.space.s4,
        paddingHorizontal: theme.space.s12,
        borderRadius: theme.parts.composer.radius,
    },
    pressed: {
        backgroundColor: theme.colors.surface.pressedOverlay,
    },
    gutter: {
        width: TRANSCRIPT_FOLD_GUTTER_PX,
        alignItems: 'center',
        justifyContent: 'center',
    },
    titleSlot: {
        flex: 1,
        minWidth: 0,
    },
    title: {
        color: theme.colors.text.primary,
        ...Typography.variant('body', 'semiBold'),
    },
    position: {
        color: theme.colors.text.tertiary,
        ...Typography.variant('meta'),
        ...Typography.tabular(),
    },
}));
