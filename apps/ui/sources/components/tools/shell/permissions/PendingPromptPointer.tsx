import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ToolOutcomeStatus } from '@/components/tools/shell/presentation/ToolOutcomeStatus';
import { t } from '@/text';
import { useComposerTrayHolds } from './composerTrayHolds';

/**
 * A call whose permission or approval is answered elsewhere folds to this one quiet line. While the composer
 * tray right below holds that exact request it reads "Answering below" (lab session-orchestration A1), and the
 * tray has the one set of buttons; otherwise it reads "Waiting for your response". Someone who can't answer it
 * reads "Waiting for approval": nothing waits for them, and nothing below is theirs to answer.
 * `inset` follows the row it sits in: the activity-feed row or the tool card.
 */
export const PendingPromptPointer = React.memo(function PendingPromptPointer(props: Readonly<{
    testID: string;
    inset: 'timeline' | 'card';
    sessionId: string | null | undefined;
    requestId: string;
    /** Whether this person can answer it; left out, they can. */
    canAnswer?: boolean;
}>) {
    const canAnswer = props.canAnswer !== false;
    const answersBelow = useComposerTrayHolds(props.sessionId, props.requestId) && canAnswer;
    return (
        <View style={props.inset === 'timeline' ? styles.timeline : styles.card}>
            <ToolOutcomeStatus testID={props.testID}
                label={answersBelow ? t('tools.askUserQuestion.answeringBelow')
                    : canAnswer ? t('status.waitingForYourResponse') : t('session.sharing.permissionApprovalsDisabledTitle')}
                glyph={answersBelow ? 'arrow-down' : 'clock'} tone="quiet" />
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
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
