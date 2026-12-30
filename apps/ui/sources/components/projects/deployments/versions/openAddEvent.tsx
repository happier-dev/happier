import * as React from 'react';
import { Platform, Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';

import { PayArt, PointAtItArt } from './AddEventArt';
import { isServerOnlyEvent } from './serverOnlyEvent';

type Input = Readonly<{
    /** Opens the live page to point at a part of it; `sentence` is what somebody said should be counted. */
    onPoint: (sentence?: string) => void;
    /** Hands an event only the server can know to an agent; false when that was refused, and the reason has been said. */
    onLetAgent: (sentence: string) => Promise<boolean>;
}>;

const BALANCED = Platform.OS === 'web' ? ({ textWrap: 'balance' } as const) : null;

/** What should be counted: point at it on the live page, or say it. */
export function openAddEvent(input: Input): void {
    Modal.show({
        component: AddEventSheet, props: input, closeOnBackdrop: true,
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md' }, testID: 'add-event', title: t('visitorVersions.whatCounted') },
    });
}

function AddEventSheet({ onPoint, onLetAgent, onClose, setChrome }: CustomModalInjectedProps & Input) {
    const { theme } = useUnistyles();
    const gutter = useFlowSheetGutterPx();
    const [said, setSaid] = React.useState('');
    /** The sentence that only the server can know. */
    const [onServer, setOnServer] = React.useState(false);
    const [busy, setBusy] = React.useState(false);
    const sentence = said.trim();
    const point = React.useCallback((wish?: string) => { onClose(); onPoint(wish); }, [onClose, onPoint]);
    const goOn = React.useCallback(() => {
        if (!sentence) return;
        if (isServerOnlyEvent(sentence)) setOnServer(true);
        else point(sentence);
    }, [point, sentence]);
    React.useEffect(() => {
        const letAgent = async () => { setBusy(true); try { if (await onLetAgent(sentence)) onClose(); } finally { setBusy(false); } };
        setChrome?.(onServer ? { kind: 'card', header: 'question', screenKey: 'server', title: t('visitorVersions.onlyServer'), subtitle: t('visitorVersions.onlyServerBody'),
            footer: <ModalCardFooterActions phoneCancel cancel={{ title: t('common.back'), onPress: () => setOnServer(false), disabled: busy, testID: 'add-event.back' }}
                lead={<View style={styles.ordinary}><Icon name="git-pull-request" size={16} color={theme.colors.text.secondary} /><Text variant="body" style={styles.quiet}>{t('visitorVersions.ordinaryChange')}</Text></View>}>
                <RoundButton testID="add-event.agent" title={t('visitorVersions.letAgentAdd')} loading={busy} onPress={() => void letAgent()} />
            </ModalCardFooterActions> }
            : { kind: 'card', header: 'question', screenKey: 'what', title: t('visitorVersions.whatCounted'),
                footer: <ModalCardFooterActions phoneCancel cancel={{ onPress: onClose, testID: 'add-event.cancel' }}>
                    <RoundButton testID="add-event.go" title={t('visitorVersions.goOn')} disabled={!sentence} onPress={goOn} />
                </ModalCardFooterActions> });
    }, [busy, goOn, onClose, onLetAgent, onServer, sentence, setChrome, theme]);
    if (onServer) {
        return (
            <View style={[styles.server, { paddingHorizontal: gutter }]}>
                <View style={styles.pair}>
                    <View style={styles.side}>
                        <PayArt paid={false} />
                        <View style={styles.caption}><Icon name="x" size={13} color={theme.colors.text.secondary} /><Text variant="body" style={styles.quiet}>{t('visitorVersions.pressedPay')}</Text></View>
                    </View>
                    <Icon name="arrow-right" size={18} color={theme.colors.text.secondary} />
                    <View style={styles.side}>
                        <PayArt paid />
                        <View style={styles.caption}><Icon name="check" size={13} color={theme.colors.state.success.foreground} /><Text variant="body" emphasis="medium" style={styles.paid}>{t('visitorVersions.moneyThere')}</Text></View>
                    </View>
                </View>
                <Text variant="body" style={[styles.quiet, styles.how, BALANCED]}>{t('visitorVersions.serverAdds')}</Text>
            </View>
        );
    }
    return (
        <View style={{ paddingHorizontal: gutter }}>
            <Pressable testID="add-event.point" accessibilityRole="button" accessibilityLabel={`${t('visitorVersions.pointAtIt')}. ${t('visitorVersions.pointAtItBody')}`} onPress={() => point()}
                style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => [styles.point, hovered || pressed ? styles.pointHovered : null]}>
                <View style={styles.pointClip}>
                    <PointAtItArt />
                    <View style={styles.pointWords}>
                        <View style={styles.pointText}>
                            <Text variant="title" emphasis="semiBold" style={styles.pointTitle}>{t('visitorVersions.pointAtIt')}</Text>
                            <Text variant="body" style={styles.quiet}>{t('visitorVersions.pointAtItBody')}</Text>
                        </View>
                        <Icon name="caret-right" size={16} color={theme.colors.text.secondary} />
                    </View>
                </View>
            </Pressable>
            <Text variant="body" emphasis="medium" style={styles.label}>{t('visitorVersions.orSayIt')}</Text>
            <FieldTextInput testID="add-event.say" accessibilityLabel={t('visitorVersions.orSayIt')} value={said} onChangeText={setSaid} onSubmitEditing={goOn} placeholder={t('visitorVersions.sayEvent')} maxLength={120} />
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    point: { borderRadius: 16, backgroundColor: theme.colors.edge.cardFill },
    pointHovered: { boxShadow: '0 10px 30px rgba(40, 25, 10, 0.14)' },
    pointClip: { borderRadius: 16, borderWidth: 1, borderColor: theme.colors.border.default, overflow: 'hidden' },
    pointWords: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s14, paddingHorizontal: 18, paddingTop: 15, paddingBottom: theme.space.s16 },
    pointText: { flex: 1, gap: theme.space.s2 },
    pointTitle: { color: theme.colors.text.primary, fontSize: 17, lineHeight: 23, letterSpacing: -0.3 },
    label: { color: theme.colors.text.primary, marginTop: theme.space.s20, marginBottom: theme.space.s6 },
    quiet: { color: theme.colors.text.secondary },
    server: { gap: 18 },
    pair: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s14 },
    side: { flex: 1, gap: theme.space.s8 },
    caption: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: theme.space.s6 },
    paid: { color: theme.colors.state.success.foreground },
    how: { textAlign: 'center' },
    ordinary: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, flexShrink: 1 },
}));
