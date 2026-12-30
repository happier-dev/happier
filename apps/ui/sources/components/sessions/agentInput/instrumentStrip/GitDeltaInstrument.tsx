import { Typography } from '@/constants/Typography';
import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { AnimatedNumber } from '@/components/instrument';
import { hapticsLight } from '@/components/ui/theme/haptics';
import { normalizeNodeForView } from '@/components/ui/rendering/normalizeNodeForView';
import { Text } from '@/components/ui/text/Text';
import type { SessionScmSummary } from '@/components/sessions/sourceControl/status/statusSummary';
import { t } from '@/text';

import { instrumentStripStyles, useInstrumentStripHitReach } from './instrumentStripStyles';
import { Icon } from '@/components/ui/icons/Icon';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

const formatAdded = (value: number) => `+${Math.trunc(value)}`;
const formatRemoved = (value: number) => `−${Math.trunc(value)}`;

export type GitDeltaInstrumentProps = Readonly<{
    git: SessionScmSummary;
    /** Narrow layout (<360px): drop the branch icon, keep the numbers. */
    compact: boolean;
    /** The line has no room for the numbers: only the branch mark shows, its label still says them. */
    markOnly?: boolean;
    onPress?: () => void;
    testID?: string;
}>;

/**
 * Session git ± instrument (relocated from the composer action row, F-UI-12).
 * Reuses the canonical `buildSessionScmSummary` data (via the model)
 * and `versionControl` theme colors; the odometer presentation is new.
 */
export const GitDeltaInstrument = React.memo(function GitDeltaInstrument(props: GitDeltaInstrumentProps) {
    const { theme } = useUnistyles();
    const hitReach = useInstrumentStripHitReach();
    const { git } = props;

    const addedColor = theme.colors.versionControl.added.foreground;
    const removedColor = theme.colors.versionControl.removed.foreground;

    const handlePress = React.useCallback(() => {
        hapticsLight();
        props.onPress?.();
    }, [props]);

    // Clean repo (T3.1 gate = "is a repo"): a lone branch icon, matching the old
    // composer chip — no numbers/labels for zero changes, and never empty.
    const isCleanRepo = !git.hasLineChanges && !git.hasAnyChanges;

    const accessibilityLabel = git.isComplete !== false && git.hasLineChanges
        ? t('instrument.git.linesLabel', { added: git.linesAdded, removed: git.linesRemoved })
        : isCleanRepo
            ? t('settings.sourceControl')
            : t('files.sourceControlStatus.changedFilesLabel', { count: git.changedFiles });

    const showBranchIcon = !props.compact || isCleanRepo || props.markOnly === true;

    const body = (
        <View style={instrumentStripStyles.instrumentSlot}>
            {showBranchIcon ? normalizeNodeForView(
                <Icon name="git-branch" size={14} color={theme.colors.text.secondary} />,
            ) : null}
            {isCleanRepo || props.markOnly ? null : git.isComplete !== false && git.hasLineChanges ? (
                <View style={instrumentStripStyles.instrumentSlot}>
                    {git.linesAdded > 0 ? (
                        <AnimatedNumber
                            value={git.linesAdded}
                            format={formatAdded}
                            emphasisPulse
                            emphasisColor={addedColor}
                            textStyle={{ ...Typography.variant('meta', 'semiBold'),  color: addedColor }}
                            testID="session-instrument-git-added"
                        />
                    ) : null}
                    {git.linesRemoved > 0 ? (
                        <AnimatedNumber
                            value={git.linesRemoved}
                            format={formatRemoved}
                            emphasisPulse
                            emphasisColor={removedColor}
                            textStyle={{ ...Typography.variant('meta', 'semiBold'),  color: removedColor }}
                            testID="session-instrument-git-removed"
                        />
                    ) : null}
                </View>
            ) : (
                <Text
                    style={[instrumentStripStyles.instrumentValueText, { color: theme.colors.text.secondary, fontWeight: '600' }]}
                    numberOfLines={1}
                >
                    {t('files.sourceControlStatus.changedFilesLabel', { count: git.changedFiles })}
                </Text>
            )}
        </View>
    );

    if (!props.onPress) {
        return (
            <View
                testID={props.testID ?? 'session-instrument-git'}
                accessible
                accessibilityLabel={accessibilityLabel}
            >
                {body}
            </View>
        );
    }

    return (
        <HappierPressable
            testID={props.testID ?? 'session-instrument-git'}
            accessibilityRole="button"
            accessibilityLabel={accessibilityLabel}
            onPress={handlePress}
            hitReach={hitReach}
            style={({ pressed }) => (pressed ? { opacity: motionTokens.press.opacity } : null)}
        >
            {body}
        </HappierPressable>
    );
});
