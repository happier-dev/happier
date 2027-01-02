import * as React from 'react';
import { View } from 'react-native';
import { HappierRadioChoiceList } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import type { ReturnedResultRow } from '@/components/results/useReturnedResults';
import type { SessionSetupKind } from '@/components/sessions/work/useSessionUseAgain';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { MachineEnrollFieldLabel, MachineEnrollTextField } from '@/components/ui/forms/MachineEnrollTextField';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { shadowLevelStyle } from '@/shadowElevation';
import { t } from '@/text';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import { useRepeatSessionReader } from './RepeatResultSheet';
import type { RepeatResultSource } from './repeatResultSources';
import { SourceMarks } from './SourceMarks';
import { useRepeatResultOrigin } from './useRepeatResultOrigin';

type Choice = Readonly<{
    /** What can be made of it, in the order shown. */
    kinds: readonly SessionSetupKind[];
    /** The conversation's or the Run's own name; empty when it has none. */
    name: string;
    /** Opens the editor of that kind, which does the saving. False when it can't be opened any more. */
    onContinue: (kind: SessionSetupKind, name: string | null) => boolean;
}>;
type SheetProps = Choice & Readonly<{ row: ReturnedResultRow; sessionId: string }>;

export function showSaveSetupSheet(props: SheetProps): void {
    Modal.show({
        component: SaveSetupSheet,
        webPlacement: 'top',
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
            dimensions: { size: 'md' }, testID: 'save-setup' },
        props,
    });
}

function SaveSetupSheet(props: SheetProps & CustomModalInjectedProps) {
    const { row, sessionId } = props;
    const { sources } = useRepeatResultOrigin(row, useRepeatSessionReader(row.serverId, sessionId));
    return <SaveSetupView {...props} sources={sources} />;
}

const KIND_ICONS: Readonly<Record<SessionSetupKind, IconName>> = { template: 'squares-four', workflow: 'tree-structure', skill: 'book-open' };
const ALONE_TITLES = { template: 'botTemplates.saveAs', workflow: 'crews.useAgainWorkflow', skill: 'crews.useAgainSkill' } as const;

/** "Save the setup" (lab agents-at-work, story 4): the paper without its words, under the name it gets. Its editor comes next and saves it. */
export function SaveSetupView(props: Choice & Readonly<{ sources: readonly RepeatResultSource[] }> & CustomModalInjectedProps) {
    const { kinds, onContinue, setChrome, onClose } = props;
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const phone = useViewportClass() === 'compact';
    const gutter = useFlowSheetGutterPx();
    const [name, setName] = React.useState(props.name);
    // The first one that takes the name; a template gets its own in the panel that follows.
    const [kind, choose] = React.useState<SessionSetupKind>(() => kinds.find(candidate => candidate !== 'template') ?? kinds[0]!);
    const [gone, setGone] = React.useState(false);
    const takesName = kind !== 'template';
    const chosenName = takesName ? name.trim() : '';
    const title = kinds.length === 1 ? t(ALONE_TITLES[kinds[0]!]) : t('repeatResult.setup.title');
    React.useEffect(() => {
        setChrome?.({ kind: 'card', header: 'question', title, subtitle: t('repeatResult.setup.body'),
            footer: <ModalCardFooterActions status={gone ? t('repeatResult.setup.gone') : null} statusTone="danger" statusTestID="save-setup.problem" phoneCancel note={null}
                cancel={{ testID: 'save-setup.cancel', onPress: onClose }}>
                <RoundButton testID="save-setup.continue" title={t('common.continue')} disabled={takesName && chosenName === ''} onPress={() => {
                    if (onContinue(kind, takesName ? chosenName : null)) onClose();
                    else setGone(true);
                }} />
            </ModalCardFooterActions> });
    }, [chosenName, gone, kind, onClose, onContinue, setChrome, takesName, title]);
    return <View style={[styles.body, phone ? styles.stacked : styles.beside, { paddingHorizontal: gutter }]}>
        <View style={[styles.paper, phone ? styles.paperPhone : null]}>
            <Text testID="save-setup.paper" variant="heading" numberOfLines={phone ? 2 : 4} style={[phone ? styles.namePhone : styles.name, chosenName ? null : styles.quiet]}>
                {chosenName || t('repeatResult.setup.noName')}
            </Text>
            {props.sources.length > 0 ? <View style={styles.reads}>
                <Text variant="meta" style={styles.quiet}>{t('repeatResult.setup.reads')}</Text>
                <SourceMarks sources={props.sources} />
            </View> : null}
        </View>
        <View style={phone ? styles.wordsPhone : styles.words}>
            <MachineEnrollTextField testID="save-setup.name" label={t('repeatResult.setup.name')} value={takesName ? name : ''} editable={takesName}
                placeholder={takesName ? undefined : t('repeatResult.setup.namedNext')} onChangeText={setName} />
            {kinds.length > 1 ? <View style={styles.kinds}>
                <MachineEnrollFieldLabel>{t('repeatResult.setup.saveAs')}</MachineEnrollFieldLabel>
                <CorePluginUiPresentationScope>
                    <HappierRadioChoiceList<SessionSetupKind> presentation="open" theme={pluginTheme} testIDPrefix="save-setup.as" accessibilityLabel={t('repeatResult.setup.saveAs')}
                        value={kind} onChange={choose} options={kinds.map(id => ({ id, title: t(`repeatResult.setup.${id}`), description: t(`repeatResult.setup.${id}Body`),
                            leading: <Icon name={KIND_ICONS[id]} size={18} color={theme.colors.text.secondary} /> }))} />
                </CorePluginUiPresentationScope>
            </View> : null}
        </View>
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    // The paper's shadow needs room inside the scrolling body.
    body: { paddingTop: theme.space.s4, paddingBottom: theme.space.s12 },
    beside: { flexDirection: 'row', alignItems: 'flex-start', gap: 40 },
    stacked: { alignItems: 'center', gap: theme.space.s16 },
    words: { flex: 1, minWidth: 0 },
    wordsPhone: { alignSelf: 'stretch' },
    kinds: { marginTop: 18, gap: theme.space.s6 },
    quiet: { color: theme.colors.text.secondary },
    paper: {
        width: 236, height: 276, padding: 18, justifyContent: 'space-between', borderRadius: theme.borderRadius.lg, borderWidth: 1, borderColor: theme.colors.border.default,
        backgroundColor: theme.dark ? theme.colors.surface.elevated : theme.colors.surface.base, ...shadowLevelStyle(theme.colors.shadowLevels[5]),
    },
    paperPhone: { width: 218, height: 144, padding: 14 },
    name: { fontSize: 20, lineHeight: 26, letterSpacing: -0.4 },
    namePhone: { fontSize: 17, lineHeight: 22, letterSpacing: -0.4 },
    reads: { gap: theme.space.s4 },
}));
