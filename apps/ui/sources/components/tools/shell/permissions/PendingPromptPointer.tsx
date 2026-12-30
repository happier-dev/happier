import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ToolOutcomeStatus } from '@/components/tools/shell/presentation/ToolOutcomeStatus';
import { Icon } from '@/components/ui/icons/Icon';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { Text } from '@/components/ui/text/Text';
import { workStatusGlyphColor } from '@/components/work/status/workStatusTreatment';
import { t } from '@/text';

/** The amber mark of a call that waits for the person; on a transcript row it takes the tool icon's place. */
export function PendingPromptDot() {
    const { theme } = useUnistyles();
    return <View testID="pending-prompt-dot"><StatusDot color={workStatusGlyphColor(theme.colors, 'attention')} size={7} /></View>;
}

/**
 * A call whose permission or approval is answered elsewhere says so in one amber line, "Waiting for you" (lab
 * t3-composer-approvals-links-1201 `ca-needrow`); the composer has the one set of buttons. Someone who can't answer
 * it reads "Waiting for approval": nothing waits for them.
 * `line` stands at the end of a transcript row, whose icon is the dot; `timeline` and `card` are a line of their own.
 */
export const PendingPromptPointer = React.memo(function PendingPromptPointer(props: Readonly<{
    testID: string;
    inset: 'line' | 'timeline' | 'card';
    /** Whether this person can answer it; left out, they can. */
    canAnswer?: boolean;
}>) {
    const { theme } = useUnistyles();
    const label = t('session.transcriptNavigation.waitingForYou');
    const content = props.canAnswer === false ? (
        <ToolOutcomeStatus testID={props.testID} label={t('session.sharing.permissionApprovalsDisabledTitle')} glyph="clock" tone="quiet" />
    ) : (
        <View testID={props.testID} accessible accessibilityLabel={label} style={styles.waiting}>
            {props.inset === 'line' ? null : <PendingPromptDot />}
            <Text variant="meta" emphasis="medium" style={styles.waitingText} numberOfLines={1}>{label}</Text>
            {props.inset === 'line' ? <Icon name="caret-right" size={12} color={theme.colors.text.secondary} /> : null}
        </View>
    );
    return props.inset === 'line' ? content : <View style={props.inset === 'timeline' ? styles.timeline : styles.card}>{content}</View>;
});

const styles = StyleSheet.create((theme) => ({
    waiting: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: theme.space.s8,
        minWidth: 0,
    },
    waitingText: {
        color: theme.colors.state.attention.textForeground,
        flexShrink: 1,
    },
    timeline: {
        paddingLeft: theme.space.s24,
        paddingRight: theme.space.s10,
        paddingBottom: theme.space.s8,
        alignItems: 'flex-start',
    },
    card: {
        paddingHorizontal: theme.space.s12,
        paddingBottom: theme.space.s10,
        alignItems: 'flex-start',
    },
}));
