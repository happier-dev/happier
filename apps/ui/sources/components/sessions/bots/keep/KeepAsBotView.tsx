import * as React from 'react';
import { View } from 'react-native';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import type { SessionBotFaceV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { OutcomeRow } from '@/components/sessions/new/placement/SessionIsolationOutcomeLine';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { MachineEnrollTextField } from '@/components/ui/forms/MachineEnrollTextField';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { OnlyYou } from '@/components/workflows/repeat/OnlyYou';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { shadowLevelStyle } from '@/shadowElevation';
import { t } from '@/text';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import { joinList } from '@/utils/text/joinList';

import { SessionBotFace } from '../face/SessionBotFace';

/** One part the chat keeps: its mark on the paper and its words in the line. */
export type KeepAsBotFact = Readonly<{ icon: IconName; text: string }>;

export type KeepAsBotViewProps = Readonly<{
    chatName: string;
    seed: string;
    face: SessionBotFaceV1 | null;
    facts: readonly KeepAsBotFact[];
    /** Where the chat works, and goes on working as a Bot. */
    computerName: string | null;
    computerWaits: boolean;
    pending: boolean;
    problem: string | null;
    onAnotherFace: () => void;
    onKeep: (name: string) => void | Promise<void>;
}>;

const FACE_PX = { wide: 76, phone: 58 } as const;

/** One paper says it: what is solid stays, what is dashed is new each time, the faded slip is what is left out. */
export function KeepAsBotView(props: KeepAsBotViewProps & CustomModalInjectedProps) {
    const { chatName, computerName, pending, problem, onKeep, setChrome, onClose } = props;
    const { theme } = useUnistyles();
    const phone = useViewportClass() === 'compact';
    const gutter = useFlowSheetGutterPx();
    const [name, setName] = React.useState(chatName);
    const title = t('bots.keep.title');
    React.useEffect(() => {
        setChrome?.({ kind: 'card', header: 'question', title, subtitle: t('bots.keep.body'),
            footer: <ModalCardFooterActions lead={problem ? undefined : <OnlyYou text={t('bots.keep.sendsNothing')} />} status={problem} statusTone="danger"
                statusTestID="keep-as-bot.problem" phoneCancel note={null} cancel={{ testID: 'keep-as-bot.cancel', disabled: pending, onPress: onClose }}>
                <RoundButton testID="keep-as-bot.make" title={t('bots.keep.make')} disabled={pending} loading={pending} onPress={() => { void onKeep(name); }} />
            </ModalCardFooterActions> });
    }, [name, onClose, onKeep, pending, problem, setChrome, title]);
    const faceFacts = React.useMemo(() => ({ seed: props.seed, face: props.face }), [props.face, props.seed]);
    return <View style={[styles.body, { paddingHorizontal: gutter }]}>
        <View style={phone ? styles.stacked : styles.beside}>
            <View style={[styles.paper, phone ? styles.paperPhone : null]}>
                <View accessible accessibilityRole="image" accessibilityLabel={t('bots.keep.paper')} style={styles.sheet}>
                    <Text variant="heading" numberOfLines={phone ? 1 : 2} style={phone ? styles.namePhone : styles.name}>{name.trim() || chatName}</Text>
                    <View style={[styles.dashed, styles.ask]}><Text variant="label" emphasis="regular" numberOfLines={1} style={styles.quiet}>{t('bots.keep.nextAsk')}</Text></View>
                    <View style={[styles.bars, phone ? styles.barsPhone : null]}>
                        {(phone ? BARS.slice(0, 2) : BARS).map(width => <View key={width} style={[styles.dashed, phone ? styles.barPhone : styles.bar, { width }]} />)}
                    </View>
                    {phone ? null : <View style={styles.lines}><View style={[styles.line, { width: '78%' }]} /><View style={[styles.line, { width: '60%' }]} /></View>}
                    <View style={styles.marks}>{props.facts.map(fact => <Icon key={fact.icon} name={fact.icon} size={17} color={theme.colors.text.secondary} />)}</View>
                </View>
                <HappierPressable testID="keep-as-bot.face" accessibilityRole="button" accessibilityLabel={t('bots.keep.anotherFace')} disabled={pending}
                    onPress={props.onAnotherFace} style={({ pressed }) => [styles.face, pressed ? styles.facePressed : null]}>
                    {({ hovered }) => <View style={[styles.faceRound, hovered ? styles.faceHovered : null]}>
                        <SessionBotFace facts={faceFacts} size={phone ? FACE_PX.phone : FACE_PX.wide} />
                    </View>}
                </HappierPressable>
            </View>
            <View style={phone ? styles.wordsPhone : styles.words}>
                <MachineEnrollTextField testID="keep-as-bot.name" label={t('bots.keep.name')} value={name} placeholder={chatName} editable={!pending} onChangeText={setName} />
                <View style={[styles.list, phone ? styles.listPhone : null]}>
                    <Part testID="keep-as-bot.stays" title={t('bots.keep.stays')} body={t('bots.keep.staysBody', { parts: joinList([t('bots.keep.history'), ...props.facts.map(fact => fact.text)]) })}
                        swatch={<View style={[styles.swatch, styles.solid]}><View style={styles.stroke} /><View style={[styles.stroke, styles.strokeShort]} /></View>} />
                    <Part testID="keep-as-bot.new" title={t('bots.keep.newEachTime')} body={t('bots.keep.newBody')} swatch={<View style={[styles.swatch, styles.dashed, styles.dashedSwatch]} />} />
                    <Part testID="keep-as-bot.left-out" title={t('bots.keep.leftOut')} body={t('bots.keep.leftOutBody')}
                        swatch={<View style={[styles.swatch, styles.out]}><View style={styles.struck} /></View>} />
                </View>
            </View>
        </View>
        {computerName ? <View style={styles.computer}><OutcomeRow testID="keep-as-bot.computer" glyph="laptop" link={null}
            text={props.computerWaits ? t('repeatResult.onlyWhile', { computer: computerName }) : t('repeatResult.worksOn', { computer: computerName })} /></View> : null}
    </View>;
}

const BARS = ['92%', '58%', '48%'] as const;

function Part(props: Readonly<{ testID: string; title: string; body: string; swatch: React.ReactNode }>) {
    return <View testID={props.testID} style={styles.part}>
        <View style={styles.swatchColumn} aria-hidden accessible={false} importantForAccessibility="no-hide-descendants">{props.swatch}</View>
        <View style={styles.partWords}>
            <Text variant="label">{props.title}</Text>
            <Text variant="body" style={styles.quiet}>{props.body}</Text>
        </View>
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    // The paper's shadow and the face that hangs over its corner need room inside the scrolling body.
    body: { paddingTop: theme.space.s4, paddingBottom: theme.space.s12 },
    quiet: { color: theme.colors.text.secondary },
    beside: { flexDirection: 'row', alignItems: 'flex-start', gap: 40, paddingBottom: 18 },
    stacked: { alignItems: 'center', gap: theme.space.s16, paddingBottom: theme.space.s4 },
    words: { flex: 1, minWidth: 0 },
    wordsPhone: { alignSelf: 'stretch' },
    paper: {
        width: 236, height: 276, padding: 18, borderRadius: theme.borderRadius.lg, borderWidth: 1, borderColor: theme.colors.border.default,
        backgroundColor: theme.dark ? theme.colors.surface.elevated : theme.colors.surface.base, ...shadowLevelStyle(theme.colors.shadowLevels[5]),
    },
    paperPhone: { width: 218, height: 144, padding: 14 },
    sheet: { flex: 1 },
    name: { fontSize: 20, lineHeight: 26, letterSpacing: -0.4 },
    namePhone: { fontSize: 17, lineHeight: 22, letterSpacing: -0.4 },
    dashed: { borderWidth: 1.5, borderStyle: 'dashed', borderColor: theme.colors.text.tertiary, borderRadius: 7 },
    ask: { alignSelf: 'flex-start', maxWidth: '100%', marginTop: theme.space.s4, paddingVertical: 3, paddingHorizontal: 9 },
    bars: { gap: theme.space.s8, marginTop: theme.space.s16, marginBottom: 14 },
    barsPhone: { gap: 5, marginTop: theme.space.s8, marginBottom: 0 },
    bar: { height: 18 },
    barPhone: { height: 11 },
    lines: { gap: 7 },
    line: { height: 5, borderRadius: 3, backgroundColor: theme.colors.text.tertiary, opacity: 0.75 },
    marks: { flexDirection: 'row', gap: theme.space.s8, marginTop: 'auto' },
    face: { position: 'absolute', right: -26, bottom: -18 },
    faceRound: { padding: theme.space.s8, borderRadius: 999, backgroundColor: theme.dark ? theme.colors.surface.elevated : theme.colors.surface.base },
    faceHovered: { transform: [{ scale: 1.04 }] },
    facePressed: { opacity: motionTokens.press.opacity },
    list: { marginTop: 18, gap: 13 },
    listPhone: { marginTop: theme.space.s12, gap: 7 },
    part: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s12 },
    partWords: { flex: 1, minWidth: 0 },
    swatchColumn: { width: 30 },
    swatch: { width: 28, height: 20, marginTop: 1, borderRadius: 5 },
    solid: {
        alignItems: 'center', justifyContent: 'center', gap: 3, borderWidth: 1, borderColor: theme.colors.border.default,
        backgroundColor: theme.dark ? theme.colors.surface.elevated : theme.colors.surface.base, ...shadowLevelStyle(theme.colors.shadowLevels[3]),
    },
    stroke: { width: 16, height: 3, borderRadius: 2, backgroundColor: theme.colors.text.tertiary },
    strokeShort: { width: 11, marginLeft: -5 },
    dashedSwatch: { borderRadius: 5, backgroundColor: theme.colors.switch.track.inactive },
    out: {
        justifyContent: 'center', borderWidth: 1, borderColor: theme.colors.border.default, opacity: 0.5, transform: [{ rotate: '-9deg' }],
        backgroundColor: theme.dark ? theme.colors.surface.elevated : theme.colors.surface.base,
    },
    struck: { height: 1.5, marginHorizontal: -4, backgroundColor: theme.colors.text.secondary },
    computer: { paddingTop: theme.space.s4 },
}));
