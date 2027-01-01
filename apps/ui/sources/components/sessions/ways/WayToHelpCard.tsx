import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { RoundButton, RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { MultiTextInput } from '@/components/ui/forms/MultiTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { formatWorkSuggestionCopy } from '@/sync/ops/actions/workSuggestionCopy';
import { t } from '@/text';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { useWayPluginName } from './useWayPluginName';
import { wayQuestion, type WayToHelp } from './wayToHelp';

/** Below this the message and its reasons stand under each other. */
const BESIDE_MIN_WIDTH_PX = 500;
const MESSAGE_MAX_HEIGHT_PX = 220;

export type WayToHelpCardProps = Readonly<{
    testID: string;
    way: WayToHelp;
    /** The first message as it will stand in the composer. Editing it here sends nothing. */
    message: string;
    onChangeMessage: (message: string) => void;
    pending: 'start' | 'open' | 'dismiss' | null;
    onStart: () => void;
    onLater: () => void;
    onNotAgain: (reason: string | undefined) => void;
    onOpenWork: () => void;
    /** The card's place already says the question (the title of its window). */
    titled?: boolean;
}>;

/** One suggestion (lab agents-at-work, story 5): what it would say on the left, why now on the right, and three answers. */
export function WayToHelpCard(props: WayToHelpCardProps) {
    const { testID, way, pending } = props;
    const [width, setWidth] = React.useState(0);
    const [saysWhy, setSaysWhy] = React.useState(false);
    const [reason, setReason] = React.useState('');
    const beside = width >= BESIDE_MIN_WIDTH_PX;
    const open = way.state === 'open';
    const phone = useViewportClass() === 'compact';
    const answers = <>
        <RoundButton testID={`${testID}.later`} size="small" style={phone ? styles.answerWide : undefined} display="secondary" title={t('waysToHelp.later')} disabled={pending !== null} onPress={props.onLater} />
        <RoundButton testID={`${testID}.start`} size="small" style={phone ? styles.answerWide : undefined} title={t('waysToHelp.start')} loading={pending === 'start'} disabled={pending !== null || !props.message.trim()} onPress={props.onStart} />
    </>;
    const notAgain = <View style={phone ? styles.quietAnswerBelow : styles.quietAnswer}><TextLinkButton testID={`${testID}.ask-not-again`} size="label" label={t('waysToHelp.notAgain')} disabled={pending !== null} onPress={() => setSaysWhy(true)} /></View>;
    return <View testID={testID} style={styles.root} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
        {props.titled ? null : <Text variant="label" emphasis="semiBold" accessibilityRole="header">{wayQuestion(way)}</Text>}
        <View style={beside ? styles.beside : styles.below}>
            {open ? <View style={beside ? styles.paperBeside : null}>
                <SurfaceCard padding="none" style={styles.paper}>
                    <Text variant="meta" style={styles.quiet}>{t('waysToHelp.firstMessage')}</Text>
                    <MultiTextInput testID={`${testID}.message`} value={props.message} onChangeText={props.onChangeMessage} accessibilityLabel={t('waysToHelp.firstMessage')}
                        maxHeight={MESSAGE_MAX_HEIGHT_PX} paddingTop={0} paddingBottom={0} paddingLeft={0} paddingRight={0} />
                </SurfaceCard>
            </View> : null}
            <WhyNow testID={testID} way={way} />
        </View>
        {saysWhy && open ? <View style={styles.foot}>
            <View style={styles.reason}><FieldTextInput testID={`${testID}.reason`} value={reason} onChangeText={setReason} autoFocus
                placeholder={t('waysToHelp.reason')} accessibilityLabel={t('waysToHelp.reason')} onSubmitEditing={() => props.onNotAgain(reason.trim() || undefined)} /></View>
            <RoundButton testID={`${testID}.keep`} size="small" display="ghost" title={t('common.cancel')} disabled={pending !== null} onPress={() => setSaysWhy(false)} />
            <RoundButton testID={`${testID}.not-again`} size="small" title={t('waysToHelp.notAgainShort')} loading={pending === 'dismiss'} disabled={pending !== null}
                onPress={() => props.onNotAgain(reason.trim() || undefined)} />
        </View> : open ? <View style={styles.foot}>
            {phone ? null : notAgain}
            {phone ? <RoundButtonSizeScope size="sheet" presentation="uniform">{answers}</RoundButtonSizeScope> : answers}
            {phone ? notAgain : null}
        </View> : way.state === 'linked' ? <View style={styles.foot}>
            <RoundButton testID={`${testID}.open-work`} size="small" title={t('waysToHelp.openWork')} loading={pending === 'open'} disabled={pending !== null} onPress={props.onOpenWork} />
        </View> : null}
    </View>;
}

function WhyNow({ testID, way }: Readonly<{ testID: string; way: WayToHelp }>) {
    const { theme } = useUnistyles();
    const readName = useWayPluginName(way.read?.pluginId ?? null);
    const time = formatAsOfTime(way.observedAtMs);
    return <View style={styles.why}>
        <Text variant="body" emphasis="semiBold">{t('waysToHelp.whyNow')}</Text>
        <Text testID={`${testID}.why`} variant="body" style={styles.quiet}>{formatWorkSuggestionCopy(way).whyNow}</Text>
        <Text variant="meta" style={styles.quiet}>{way.sessionTitle === null ? time : t('waysToHelp.seenIn', { source: way.sessionTitle, time })}</Text>
        {way.read && way.read.coverage !== 'complete' ? <View testID={`${testID}.unread`} style={styles.unread}>
            <Icon name="warning-circle" size={15} color={theme.colors.state.attention.foreground} />
            <Text variant="body" style={[styles.quiet, styles.words]}>{t(way.read.coverage === 'partial' ? 'waysToHelp.readPartly' : 'waysToHelp.notRead', { source: readName })}</Text>
        </View> : null}
        <Text variant="body" emphasis="semiBold" style={styles.next}>{t(way.state === 'open' ? 'waysToHelp.whatHappens' : 'waysToHelp.whatHappened')}</Text>
        <Text variant="body" style={styles.quiet}>{t(`waysToHelp.happens.${way.state}`)}</Text>
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s12 },
    beside: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s24 },
    below: { gap: theme.space.s16 },
    paperBeside: { flexBasis: 0, flexGrow: 1, minWidth: 0 },
    paper: { paddingHorizontal: theme.space.s16, paddingTop: theme.space.s12, paddingBottom: theme.space.s16, gap: theme.space.s8 },
    why: { flexBasis: 'auto', flexGrow: 1, flexShrink: 1, minWidth: 0, maxWidth: 300, gap: 2 },
    next: { marginTop: theme.space.s8 },
    unread: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginTop: 4 },
    words: { flex: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary },
    foot: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: theme.space.s8, paddingTop: theme.space.s4 },
    quietAnswer: { marginRight: 'auto' },
    // On a phone the two answers share the width and the quiet one stands under them.
    answerWide: { flexGrow: 1, flexBasis: 0 },
    quietAnswerBelow: { flexBasis: '100%', flexDirection: 'row', justifyContent: 'center', paddingVertical: theme.space.s8 },
    reason: { flexGrow: 1, flexBasis: 200, minWidth: 0 },
}));
