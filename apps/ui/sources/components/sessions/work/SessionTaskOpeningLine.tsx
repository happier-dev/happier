import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { Icon } from '@/components/ui/icons/Icon';
import { useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import { NO_SESSION_TASK_LINKS, OnTaskPageContext, PresentedSessionTaskItemsContext } from './sessionWorkTaskItems';

const TITLE = '\ue000';

/**
 * Where a Session's work for a Task begins: which Task it is (lab agents-at-work, story 11). Only a reader who can open the
 * Task has it in their items. A Session that works for several Tasks names none here; its header lists them all.
 */
export const SessionTaskOpeningLine = React.memo(function SessionTaskOpeningLine({ sessionId }: Readonly<{ sessionId: string }>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const column = useLayoutMaxWidthStyle();
    const shared = React.useContext(PresentedSessionTaskItemsContext);
    const onTaskPage = React.useContext(OnTaskPageContext);
    const [task, another] = (shared?.sessionId === sessionId ? shared.links : NO_SESSION_TASK_LINKS).filter(link => link.works);
    if (!task || another || onTaskPage) return null;
    const [before, after] = t('sessionWork.cameBack.person.forTheTask', { title: TITLE }).split(TITLE);
    return <View testID="transcript-session-task" style={[styles.row, column]}>
        <View style={styles.glyph}><Icon name="check-square" size={16} color={theme.colors.text.secondary} /></View>
        <Text variant="meta" style={styles.words}>
            {before}<Text testID="transcript-session-task-open" variant="meta" emphasis="semiBold" accessibilityRole="link"
                onPress={() => router.push(task.href as never)} style={styles.link}>{task.title}</Text>{after}
        </Text>
    </View>;
});

// As the line in a Discussion that leads to the Task made from it (DiscussionTaskResult).
const styles = StyleSheet.create((theme) => ({
    row: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8, width: '100%', alignSelf: 'center', paddingHorizontal: theme.space.s16, paddingBottom: 22 },
    glyph: { width: 16, height: Typography.variant('meta').lineHeight, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
    words: { flex: 1, minWidth: 0, color: theme.colors.text.secondary },
    link: { color: theme.colors.text.secondary, textDecorationLine: 'underline', textDecorationColor: theme.colors.border.strong },
}));
