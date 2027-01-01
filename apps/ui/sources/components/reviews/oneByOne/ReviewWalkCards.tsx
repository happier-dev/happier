import * as React from 'react';
import { Platform, ScrollView, View, type ViewStyle } from 'react-native';
import { HappierDisclosureToggle, HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { hasAgentIconMark } from '@/agents/catalog/catalog';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { useCoreDisclosureToggleBinding } from '@/components/ui/lists/DisclosureCaret';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text, TextInput } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { shadowLevelStyle } from '@/shadowElevation';
import { resolveWorkspaceDisplayNameFromPath } from '@/sync/domains/workspaces/resolveWorkspaceDisplayNameFromPath';
import { t } from '@/text';

import type { ReviewLeaveKindParts } from './ReviewLeaveKind';
import type { ReviewWalkComments, ReviewWalkNewerRound, ReviewWalkRow } from './ReviewOneByOne';
import { ReviewWalkNarrowContext } from './ReviewWalkFrame';
import type { useWalkMessage } from './useWalkMessage';

/** The message names this many findings, and one more when only one would be left over. */
const LISTED_FINDINGS = 4;
/** What stays or waits is named while the names fit a line or two. */
const NAMED_FINDINGS = 3;

/** Words in the middle of a card: what the page has to say between the findings and at their end. */
function CardWords(props: Readonly<{ title: string; line?: string }>) {
    return <View style={styles.wordsStack}>
        <Text variant="title" accessibilityRole="header" style={styles.centered}>{props.title}</Text>
        {props.line ? <Text variant="reading" style={[styles.centered, styles.quiet]}>{props.line}</Text> : null}
    </View>;
}

/** After the blockers: what was decided, and every title that is left, so the person can stop here with a clear picture. */
export function ReviewWalkStopCard(props: Readonly<{ blockers: number; stillOpen: number; should: readonly ReviewWalkRow[]; small: number; onGo: (key: string) => void }>) {
    const chip = (key: string, title: string, onPress: () => void) => <HappierPressable key={key} testID={`review-one:left:${key}`} accessibilityRole="button" onPress={onPress} style={styles.chip}>
        <Text variant="body" style={styles.centered}>{title}</Text>
    </HappierPressable>;
    return <ScrollView testID="review-one:stop" style={styles.scroll} contentContainerStyle={styles.stop}>
        <CardWords title={t('reviewOneByOne.blockersDecided', { decided: props.blockers - props.stillOpen, total: props.blockers })}
            line={t('reviewOneByOne.left', { should: props.should.length, small: props.small })} />
        <View style={styles.chips}>
            {props.should.map(row => chip(row.rowId, row.finding.title, () => props.onGo(`finding:${row.rowId}`)))}
            {props.small > 0 ? chip('small', t('reviewOneByOne.smallTitle', { count: props.small }), () => props.onGo('small')) : null}
        </View>
    </ScrollView>;
}

/** The small remarks as one list with one answer; each opens to be read. */
export function ReviewWalkSmallCard(props: Readonly<{ rows: readonly ReviewWalkRow[]; answerOf: (row: ReviewWalkRow) => string | null; onOpen: (rowId: string) => void }>) {
    const { theme } = useUnistyles();
    const narrow = React.useContext(ReviewWalkNarrowContext);
    return <ScrollView testID="review-one:small" style={styles.scroll} contentContainerStyle={narrow ? styles.sendNarrow : styles.remarks}>
        <CardWords title={t('reviewOneByOne.smallTitle', { count: props.rows.length })} line={t('reviewOneByOne.smallHint')} />
        <View style={styles.remarkList}>{props.rows.map(row => {
            const answer = props.answerOf(row);
            return <HappierPressable key={row.rowId} testID={`review-one:small:${row.rowId}`} accessibilityRole="button" onPress={() => props.onOpen(row.rowId)} style={styles.remark}>
                <FindingLine row={row} titleLines={2} />
                {answer ? <Text variant="meta" style={styles.quiet}>{answer}</Text> : null}
                <Icon name="caret-right" size={ICON_SIZE.sm} color={theme.colors.text.tertiary} />
            </HappierPressable>;
        })}</View>
    </ScrollView>;
}

/** The chosen findings as a small pile, and beside it the one message that asks for them. */
export function ReviewWalkSendCard(props: Readonly<{
    rows: readonly ReviewWalkRow[]; message: ReturnType<typeof useWalkMessage>;
    left: readonly ReviewWalkRow[]; later: readonly ReviewWalkRow[]; stillOpen: number; onGoThrough?: () => void;
    /** The finding's own lines, small. */
    renderSmall: (rowId: string) => React.ReactNode;
    /** Opens it again to decide otherwise. */
    onOpen: (rowId: string) => void;
    /** What stays as it is can stay so in the next Review too. */
    leaveKind?: ReviewLeaveKindParts;
    /** A newer round is here, so it says which one these are from. */
    newer?: ReviewWalkNewerRound;
    /** They live elsewhere: the message says so, and what isn't fixed stays there. */
    comments?: ReviewWalkComments;
}>) {
    const { comments, message, rows } = props;
    const { theme } = useUnistyles();
    const narrow = React.useContext(ReviewWalkNarrowContext);
    const [messageOpen, setMessageOpen] = React.useState(false);
    const { renderCaret, renderLabel, focusColor } = useCoreDisclosureToggleBinding();
    const named = (chosen: readonly ReviewWalkRow[], names: 'staysNamed' | 'laterNamed', count: 'stays' | 'later') => chosen.length === 0 ? null
        : chosen.length > NAMED_FINDINGS ? t(`reviewOneByOne.${count}`, { count: chosen.length }) : t(`reviewOneByOne.${names}`, { titles: chosen.map(row => row.finding.title) });
    const source = comments?.source ?? '';
    const rest = [...(comments ? [comments.replied.size > 0 ? t('reviewOneByOne.comments.replied', { count: comments.replied.size, source }) : null,
        props.left.length > 0 ? t('reviewOneByOne.comments.left', { count: props.left.length, source }) : null]
        : [named(props.left, 'staysNamed', 'stays'), named(props.later, 'laterNamed', 'later')]),
        props.stillOpen > 0 ? t('reviewOneByOne.stillOpen', { count: props.stillOpen }) : null].filter(line => line !== null).join(' ');
    const scroll = React.useRef<ScrollView>(null);
    const restLine = rest ? <><View style={styles.rest}>
        <Text variant="body" testID="review-one:rest" style={[styles.quiet, styles.centered]}>{rest}</Text>
        {props.onGoThrough ? <View><TextLinkButton testID="review-one:go-through" size="meta" label={t('reviewOneByOne.goThrough')} onPress={props.onGoThrough} /></View> : null}
        {props.leaveKind?.link}
    </View>{props.leaveKind?.sentence
        // Its buttons stay in sight when it opens and when it grows.
        ? <View onLayout={() => scroll.current?.scrollToEnd({ animated: false })}>{props.leaveKind.sentence}</View> : null}</> : null;
    if (rows.length === 0) return <ScrollView ref={scroll} testID="review-one:last" style={styles.scroll} contentContainerStyle={styles.stop}>
        <CardWords title={t('reviewOneByOne.nothing')} />{restLine}
    </ScrollView>;
    const listed = rows.length > LISTED_FINDINGS + 1 ? rows.slice(0, LISTED_FINDINGS) : rows;
    return <ScrollView ref={scroll} testID="review-one:last" style={styles.scroll} contentContainerStyle={narrow ? styles.sendNarrow : [styles.send, messageOpen && styles.sendOpened]}>
        <View style={narrow ? null : styles.side}>
            {props.newer ? <CardWords title={t('reviewOneByOne.newerRound', { round: props.newer.round })} line={t('reviewOneByOne.fromRound', { count: rows.length, round: props.newer.from })} />
                : <CardWords title={t('reviewOneByOne.sendTitle', { count: rows.length })} line={comments
                    ? [comments.recipient ? t('reviewOneByOne.comments.oneMessage', { agent: comments.recipient.label }) : t('reviewOneByOne.oneMessage'), t('reviewOneByOne.comments.unchanged', { source })].join(' ')
                    : t('reviewOneByOne.oneMessage')} />}
            {comments ? null : <View style={styles.fan}>{rows.slice(0, 3).map((row, index, fan) => <View key={row.rowId}
                style={[styles.small, fan.length > 2 ? styles.smallOfThree : null, fan.length > 1 ? FAN[fan.length > 2 ? 3 : 2][index] : null]}><HappierPressable testID={`review-one:chosen:${row.rowId}`} accessibilityRole="button"
                accessibilityLabel={row.finding.title} onPress={() => props.onOpen(row.rowId)} style={styles.smallPress}>
                <View style={styles.smallFace}>
                    {props.renderSmall(row.rowId)}
                    <View style={styles.smallTitle}><Text variant="body" emphasis="semiBold" numberOfLines={3}>{row.finding.title}</Text></View>
                </View>
            </HappierPressable></View>)}</View>}
        </View>
        <View style={narrow ? styles.messageNarrow : styles.side}>
            <View style={styles.message}>
                {comments ? comments.recipient ? <View testID="review-one:recipient" style={styles.to}>
                    {comments.recipient.agentId && hasAgentIconMark(comments.recipient.agentId, theme) ? <AgentIcon agentId={comments.recipient.agentId} size={ICON_SIZE.sm} /> : null}
                    <Text variant="body" numberOfLines={1} style={[styles.toWords, styles.quiet]}>{t('reviewOneByOne.comments.to')} <Text variant="body" emphasis="semiBold">{comments.recipient.label}</Text></Text>
                </View> : null : <View testID="review-one:folder" style={styles.to}>
                    <Icon name="folder" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                    <Text variant="body" numberOfLines={1} accessibilityHint={message.folder ?? undefined} style={[styles.toWords, styles.quiet]}>
                        {message.folder ? t('reviewOneByOne.fixesIn', { folder: resolveWorkspaceDisplayNameFromPath(message.folder) }) : t('reviewOneByOne.fixesAnywhere')}
                    </Text>
                    <View><TextLinkButton testID="review-one:elsewhere" size="meta" label={t('reviewOneByOne.elsewhere')} disabled={message.disabled} onPress={() => { void message.elsewhere(); }} /></View>
                </View>}
                <View style={styles.list}>
                    {comments ? <Text testID="review-one:ask" variant="reading">{t('reviewOneByOne.comments.ask', { count: rows.length, subject: comments.subject })}</Text> : null}
                    {listed.map((row, index) => <View key={row.rowId} style={styles.listed}>
                        <Text variant="reading" style={[styles.number, styles.quiet]}>{`${index + 1}.`}</Text>
                        <FindingLine row={row} comment={comments !== undefined} />
                    </View>)}
                    {rows.length > listed.length ? <Text variant="body" style={styles.quiet}>{t('reviewOneByOne.andMore', { count: rows.length - listed.length })}</Text> : null}
                    {message.failed || comments ? null : <View>
                        <HappierDisclosureToggle testID="review-one:whole-message" label={t('reviewOneByOne.wholeMessage')} open={messageOpen}
                            onPress={() => setMessageOpen(open => !open)} caret={renderCaret(messageOpen)} renderLabel={renderLabel} focusColor={focusColor} />
                        {messageOpen ? <Text testID="review-one:message-text" variant="body" selectable style={[styles.quiet, styles.wholeMessage]}>{message.text}</Text> : null}
                    </View>}
                </View>
                <View style={styles.add}>
                    {message.failed ? <SurfaceStateCard testID="review-one:message-failed" kind="error" size="line" title={t('reviewOneByOne.messageFailed')}
                        action={{ label: t('common.retry'), testID: 'review-one:message-retry', onPress: message.retry }} />
                        : <TextInput testID="review-one:add" multiline value={message.added} onChangeText={message.add} placeholderTextColor={theme.colors.text.secondary}
                            placeholder={t('reviewOneByOne.addSomething')} accessibilityLabel={t('reviewOneByOne.addSomething')} style={styles.addInput} />}
                </View>
            </View>
            {restLine}
        </View>
    </ScrollView>;
}

/** A finding's name, and under it where it is. */
function FindingLine({ row, titleLines, comment }: Readonly<{ row: ReviewWalkRow; titleLines?: number; comment?: boolean }>) {
    const file = fileOf(row), line = row.finding.startLine;
    return <View style={styles.toWords}>
        <Text variant="reading" numberOfLines={titleLines}>{row.finding.title}</Text>
        {row.finding.filePath ? <Text variant="meta" numberOfLines={1} style={styles.place}>{comment && line ? t('reviewOneByOne.comments.fileLine', { file, line }) : fileAndLine(row)}</Text> : null}
    </View>;
}

/** The place as an editor writes it: `postcode.js:9`. */
function fileAndLine(row: ReviewWalkRow) {
    const { finding } = row, file = fileOf(row);
    return finding.startLine === undefined || finding.startLine === null ? file : `${file}:${finding.startLine}`;
}

const fileOf = ({ finding }: ReviewWalkRow) => finding.filePath?.split(/[\\/]/).at(-1) ?? '';

/** Small cards lie a little askew, as if put down by hand. */
const FAN: Readonly<Record<2 | 3, readonly ViewStyle[]>> = {
    2: [{ transform: [{ translateX: 3 }, { translateY: 3 }, { rotate: '-3deg' }] }, { transform: [{ translateX: -3 }, { rotate: '2.5deg' }] }],
    3: [{ transform: [{ translateX: 4 }, { translateY: 4 }, { rotate: '-3deg' }] }, { transform: [{ translateX: -3 }, { translateY: -3 }, { rotate: '1.5deg' }] },
        { transform: [{ translateX: -10 }, { translateY: 7 }, { rotate: '5deg' }] }],
};

const styles = StyleSheet.create((theme) => ({
    quiet: { color: theme.colors.text.secondary },
    centered: { textAlign: 'center' },
    scroll: { flex: 1 },
    wordsStack: { alignItems: 'center', gap: theme.space.s4 },
    stop: { flexGrow: 1, width: '100%', maxWidth: 660, alignSelf: 'center', justifyContent: 'center', gap: theme.space.s20, padding: theme.space.s20 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: theme.space.s6 },
    chip: { maxWidth: '100%', paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s6, borderRadius: 15, backgroundColor: theme.colors.surface.inset },
    send: { flexGrow: 1, flexDirection: 'row', alignItems: 'center', gap: 36, paddingVertical: 26, paddingLeft: theme.space.s32, paddingRight: 40 },
    /** The opened message is taller than the page: what is chosen stays at the top beside its beginning. */
    sendOpened: { alignItems: 'flex-start' },
    sendNarrow: { flexGrow: 1, paddingHorizontal: 18, paddingTop: 22, paddingBottom: theme.space.s16 },
    side: { flex: 1, minWidth: 0 },
    remarks: { flexGrow: 1, width: '100%', maxWidth: 660, alignSelf: 'center', paddingVertical: theme.space.s32, paddingHorizontal: theme.space.s20 },
    remarkList: { marginTop: theme.space.s20 },
    remark: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, paddingVertical: theme.space.s8 },
    fan: { flexDirection: 'row', justifyContent: 'center', alignItems: 'flex-start', marginTop: theme.space.s20, marginBottom: 18 },
    small: { width: '46%', maxWidth: 210, borderRadius: theme.borderRadius.lg, ...shadowLevelStyle(theme.colors.shadowLevels[3]) },
    smallPress: { borderRadius: theme.borderRadius.lg },
    smallOfThree: { width: '34%' },
    smallFace: { borderRadius: theme.borderRadius.lg, overflow: 'hidden', borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.edge.cardFill },
    smallTitle: { paddingHorizontal: theme.space.s10, paddingVertical: theme.space.s8 },
    messageNarrow: { width: '100%' },
    message: { width: '100%', borderRadius: theme.borderRadius.lg + 2, borderWidth: 1, borderColor: theme.colors.edge.default, overflow: 'hidden' },
    to: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingHorizontal: theme.space.s14, paddingTop: theme.space.s10 },
    toWords: { flex: 1, minWidth: 0 },
    list: { gap: theme.space.s6, paddingHorizontal: theme.space.s14, paddingVertical: theme.space.s10 },
    listed: { flexDirection: 'row', gap: theme.space.s6 },
    number: { minWidth: 16, fontVariant: ['tabular-nums'] },
    place: { ...Typography.mono(), color: theme.colors.text.secondary },
    wholeMessage: { paddingTop: theme.space.s4 },
    add: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.divider },
    addInput: { ...Typography.variant('reading'), color: theme.colors.text.primary, minHeight: 42, paddingHorizontal: theme.space.s14, paddingVertical: theme.space.s10, ...(Platform.OS === 'web' ? { fieldSizing: 'content' } : null) },
    rest: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: theme.space.s8, marginTop: theme.space.s14 },
}));
