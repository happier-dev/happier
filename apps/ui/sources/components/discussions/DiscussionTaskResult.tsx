import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ClippedMarkdown } from '@/components/markdown/MarkdownExcerpt';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

/** Posted, a result stays small: its first lines, the rest behind Show more. */
const RESULT_LINES = 6;

/** The Task words belong to: its mark and the title it had. */
export function DiscussionTaskEyebrow(props: Readonly<{ testID: string; title: string }>) {
    const { theme } = useUnistyles();
    return <View style={styles.eyebrow}>
        <Icon name="check-square" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
        <Text testID={props.testID} variant="meta" numberOfLines={1} style={styles.eyebrowText}>
            {`${t('session.collaboration.discussion.quote.task')} · ${props.title}`}
        </Text>
    </View>;
}

/** What an agent's Task brought back, posted for everybody here. Open stands only for a reader who may open the Task. */
export function DiscussionTaskResult(props: Readonly<{
    messageId: string;
    title: string;
    words: string;
    onOpen?: () => void;
    onReply?: () => void;
}>) {
    const testID = `session-discussion-task-result-${props.messageId}`;
    return <SurfaceCard testID={testID} style={styles.card}>
        <DiscussionTaskEyebrow testID={`${testID}-task`} title={props.title} />
        <ClippedMarkdown markdown={props.words} lines={RESULT_LINES} selectable textStyle={Typography.variant('reading')}
            testID={`${testID}-words`} showMore={t('session.returnedAnswer.showMore')} showLess={t('session.returnedAnswer.showLess')} />
        {props.onOpen || props.onReply ? <View style={styles.actions}>
            {props.onReply ? <RoundButton testID={`${testID}-reply`} size="small" display="inverted"
                title={t('session.collaboration.discussion.replyDraft.action')} onPress={props.onReply} /> : null}
            {props.onOpen ? <RoundButton testID={`${testID}-open`} size="small" display="secondary"
                title={t('common.open')} onPress={props.onOpen} /> : null}
        </View> : null}
    </SurfaceCard>;
}

/** Only for whoever made it: the Task this conversation led to, one line, opening it. */
export function DiscussionMadeTaskLine(props: Readonly<{ taskKey: string; title: string; onOpen: () => void }>) {
    const { theme } = useUnistyles();
    return <View testID={`session-discussion-made-task-${props.taskKey}`} style={styles.made}>
        <Icon name="check-square" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
        <Text variant="meta" style={styles.eyebrowText}>{t('session.collaboration.discussion.work.youMade')}</Text>
        <TextLinkButton testID={`session-discussion-made-task-${props.taskKey}-open`} size="meta" label={props.title} onPress={props.onOpen} />
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    card: { gap: theme.space.s8, marginTop: theme.space.s6, maxWidth: 560 },
    eyebrow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    eyebrowText: { flexShrink: 1, color: theme.colors.text.secondary },
    actions: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: theme.space.s8 },
    made: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s6 },
}));
