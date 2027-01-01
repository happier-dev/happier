import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ClippedMarkdown } from '@/components/markdown/MarkdownExcerpt';
import { RoundButton, RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { describePieceGroup } from '@/components/work/status/workStatusBuckets';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

/** Posted, a result stays small: its first lines, the rest behind Show more. */
const RESULT_LINES = 6;
const LEAD_TEXT = Typography.variant('lead', 'semiBold');
const REST_TEXT = Typography.variant('reading');
/** Whole sentences up to a length that still reads as a headline, not a list, a table or a code block. */
const LEAD = /^(?![-*+>|`]\s|\d+[.)]\s|```|\|)(.{24,180}?(?:[.!?](?=\s+\P{Ll}|\s*$)|[。！？]))/u;

/** The sentence a result leads with, and what stands under it. No lead when the words don't open with one. */
export function splitTaskResultLead(words: string): Readonly<{ lead: string | null; rest: string }> {
    const text = words.trim();
    const line = text.split('\n', 1)[0]!;
    const heading = /^#{1,6}\s+(.+?)\s*#*$/u.exec(line)?.[1];
    const lead = heading ?? LEAD.exec(line)?.[1] ?? null;
    // Half of a bold run or a link would show its marks.
    if (lead === null || heading === undefined && /[*_`[\]]/u.test(lead)) return { lead: null, rest: text };
    return { lead, rest: text.slice(heading === undefined ? lead.length : line.length).trim() };
}

/** What a Task brought back: its first sentence large, the rest under it. */
export function DiscussionTaskResultWords(props: Readonly<{ testID: string; words: string; lines: number }>) {
    const { lead, rest } = React.useMemo(() => splitTaskResultLead(props.words), [props.words]);
    const { theme } = useUnistyles();
    return <View testID={props.testID} style={styles.words}>
        {lead ? <ClippedMarkdown markdown={lead} lines={null} selectable textStyle={LEAD_TEXT} showMore="" showLess="" /> : null}
        {rest ? <ClippedMarkdown markdown={rest} lines={props.lines} selectable
            textStyle={lead ? { ...REST_TEXT, color: theme.colors.text.secondary } : REST_TEXT}
            testID={`${props.testID}-words`} showMore={t('session.returnedAnswer.showMore')} showLess={t('session.returnedAnswer.showLess')} /> : null}
    </View>;
}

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
    /** On a phone the card starts under the speaker's face, so its words get the whole width. */
    outdent?: number;
    onOpen?: () => void;
    onReply?: () => void;
}>) {
    const testID = `session-discussion-task-result-${props.messageId}`;
    const actions = <>
        {props.onReply ? <RoundButton testID={`${testID}-reply`} size="small" display="ghost"
            title={t('session.collaboration.discussion.replyDraft.action')} onPress={props.onReply} /> : null}
        {props.onOpen ? <RoundButton testID={`${testID}-open`} size="small" display="secondary"
            title={t('common.open')} onPress={props.onOpen} /> : null}
    </>;
    return <SurfaceCard testID={testID} style={props.outdent ? [styles.card, { marginLeft: -props.outdent, width: 'auto' as const }] : styles.card}>
        <DiscussionTaskEyebrow testID={`${testID}-task`} title={props.title} />
        <DiscussionTaskResultWords testID={`${testID}-result`} words={props.words} lines={RESULT_LINES} />
        {props.onOpen || props.onReply ? <View style={styles.actions}>
            {props.outdent ? <RoundButtonSizeScope size="sheet">{actions}</RoundButtonSizeScope> : actions}
        </View> : null}
    </SurfaceCard>;
}

/** Only for whoever made it: the Task this conversation led to, opening it, whether it is done, and that its result was kept private. */
export function DiscussionMadeTaskLine(props: Readonly<{ taskKey: string; title: string; fromMessages?: number; done?: boolean; resultKept?: boolean; onOpen: () => void }>) {
    const { theme } = useUnistyles();
    const testID = `session-discussion-made-task-${props.taskKey}`;
    const kept = props.resultKept ? t('session.collaboration.discussion.work.resultKept').split(/<\/?link>/u) : null;
    return <><View testID={testID} style={styles.made}>
        <Icon name="check-square" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
        <View style={styles.madeWords}>
            <Text variant="meta" style={styles.eyebrowText}>{props.fromMessages
                ? t('session.collaboration.discussion.work.youMadeFrom', { count: props.fromMessages }) : t('session.collaboration.discussion.work.youMade')}</Text>
            {/* The status never starts a line of its own: it wraps together with the title. */}
            <View style={styles.madeTitle}>
                <View style={styles.madeLink}><TextLinkButton testID={`${testID}-open`} size="meta" presentation="inline" emphasis="semiBold" label={props.title} onPress={props.onOpen} /></View>
                {props.done ? <Text testID={`${testID}-done`} variant="meta" style={styles.madeDone}>{`· ${describePieceGroup('done')}`}</Text> : null}
            </View>
        </View>
    </View>
    {kept ? <View testID={`${testID}-result-kept`} style={[styles.made, styles.kept]}>
        <Icon name="lock" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
        <Text variant="meta" style={styles.eyebrowText}>
            {kept[0]}<Text variant="meta" emphasis="semiBold" accessibilityRole="link" onPress={props.onOpen} style={styles.keptLink}>{kept[1]}</Text>{kept[2]}
        </Text>
    </View> : null}</>;
}

const styles = StyleSheet.create((theme) => ({
    words: { gap: theme.space.s6 },
    card: { gap: theme.space.s8, marginTop: theme.space.s6, maxWidth: 560 },
    eyebrow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    eyebrowText: { flexShrink: 1, color: theme.colors.text.secondary },
    actions: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: theme.space.s8 },
    made: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8, marginTop: theme.space.s16 },
    // The same distance as between two lines of the thread, whose rows add their own top.
    kept: { marginTop: theme.space.s16 + theme.space.s6 },
    keptLink: { color: theme.colors.text.secondary, textDecorationLine: 'underline', textDecorationColor: theme.colors.border.strong },
    // A title that needs its own line starts under the words, not under the glyph.
    madeWords: { flexShrink: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s4 },
    madeTitle: { flexShrink: 1, flexDirection: 'row', alignItems: 'flex-end', columnGap: theme.space.s4 },
    madeLink: { flexShrink: 1 },
    madeDone: { flexShrink: 0, color: theme.colors.text.secondary },
}));
