import * as React from 'react';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet } from 'react-native-unistyles';

import { resolveTranscriptRhythmLayout, resolveTranscriptRunPitchPx } from '@/components/sessions/transcript/messageActions/messageActionNeighbourGap';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

/**
 * The "+N more" pressable shown while a group of tool calls is collapsed with hidden calls.
 * Shared between the whole-card ToolCallsGroupView, the per-unit expand row and a Script card's
 * inner-call rail. A leaf module, so a tool renderer can use it without importing the group chrome.
 */
export const ToolCallsGroupExpandMoreChrome = React.memo(function ToolCallsGroupExpandMoreChrome(props: Readonly<{
    hiddenCount: number;
    onExpand: () => void;
}>) {
    return (
        <HappierPressable
            testID="transcript-tool-calls-preview-more"
            onPress={props.onExpand}
            style={({ pressed }) => [
                styles.previewMore,
                pressed && styles.previewMorePressed,
            ]}
        >
            <Text style={styles.previewMoreText}>
                {t('session.toolCallsCollapsedPreviewMore', { count: props.hiddenCount })}
            </Text>
        </HappierPressable>
    );
});

// A run row: the run pitch, no padding of its own, and the whole row presses.
const styles = StyleSheet.create((theme, rt) => ({
    previewMore: {
        minHeight: resolveTranscriptRunPitchPx(resolveTranscriptRhythmLayout(rt.breakpoint)),
        justifyContent: 'center',
        alignSelf: 'stretch',
    },
    previewMorePressed: {
        opacity: motionTokens.press.opacitySubtle,
    },
    previewMoreText: {
        color: theme.colors.text.secondary,
        ...Typography.variant('body'),
    },
}));
