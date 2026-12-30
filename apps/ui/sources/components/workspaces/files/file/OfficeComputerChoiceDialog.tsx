import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierRadioChoiceList } from '@happier-dev/plugin-ui/presentation';

import type { ArtifactQuota } from '@/components/artifacts/artifactActionsClient';
import { ArtifactQuotaNotice } from '@/components/artifacts/ArtifactQuotaNotice';
import { RequesterDisclosureLine } from '@/components/machines/managed/RequesterDisclosure';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';

import type { OfficeChoiceComputer } from './useOfficeComputerChoice';

export type OfficeComputerChoiceDialogProps = CustomModalInjectedProps & Readonly<{
    away: Readonly<{ name: string; lastSeenAt: number | null }>;
    computers: readonly OfficeChoiceComputer[];
    /** Leaves the window open: whoever uses the choice closes it. */
    onUse: (machineId: string) => void;
    busy?: boolean;
    problem?: string | null;
    /** A folder's file goes there as a copy, and the window says so. */
    copy?: Readonly<{ ready: boolean; quota?: ArtifactQuota }>;
}>;

/** Where a result is changed while the computer it came from is off. */
export function OfficeComputerChoiceDialog({ away, computers, busy = false, problem = null, copy, onUse, onClose, setChrome }: OfficeComputerChoiceDialogProps) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const gutter = useFlowSheetGutterPx();
    const [picked, setPicked] = React.useState(computers[0]?.machineId ?? null);
    const chosen = computers.find(computer => computer.machineId === picked) ?? computers[0];
    const chosenId = chosen?.machineId;
    const ready = copy?.ready ?? true;
    // The window's buttons are set again only when they look different, not for each new callback.
    const use = React.useRef(onUse);
    use.current = onUse;
    React.useEffect(() => {
        setChrome?.({
            kind: 'card', header: 'question', testID: 'office-computer-choice',
            title: t('files.pane.page.chooseComputerTitle'),
            subtitle: t('files.pane.page.chooseComputerAnother', { machine: away.name }),
            footer: (
                <ModalCardFooterActions note={null} status={problem} statusTone="danger" statusTestID="office-computer-choice-problem">
                    <RoundButton testID="office-computer-choice-cancel" display="secondary" title={t('connectedServicesSettings.notNow')} onPress={onClose} />
                    <RoundButton testID="office-computer-choice-use" title={t('files.pane.page.chooseComputerUse')} disabled={!chosenId || !ready} loading={busy}
                        onPress={() => { if (chosenId) use.current(chosenId); }} />
                </ModalCardFooterActions>
            ),
        });
    }, [away.name, busy, chosenId, onClose, problem, ready, setChrome]);
    return (
        <View style={[styles.body, { paddingHorizontal: gutter }]}>
            <HappierRadioChoiceList<string> presentation="open" theme={pluginTheme} testIDPrefix="office-computer"
                accessibilityLabel={t('files.pane.page.chooseComputerTitle')} value={chosenId ?? null} onChange={setPicked}
                options={computers.map(computer => ({
                    id: computer.machineId,
                    title: computer.name,
                    description: t('files.pane.page.chooseComputerOn'),
                    leading: <Icon name="laptop" size={20} color={theme.colors.text.secondary} />,
                    ...(computer.ownerName ? { tag: computer.ownerName } : {}),
                }))} />
            {chosen?.ownerName ? <RequesterDisclosureLine machine={chosen.name} /> : null}
            {copy ? <Text testID="office-computer-choice-copy" style={styles.offText}>{t('files.pane.page.chooseComputerCopy')}</Text> : null}
            {copy?.quota ? <ArtifactQuotaNotice testID="office-computer-choice-quota" placement="inline" quota={copy.quota} onOpenUsage={onClose} /> : null}
            {away.lastSeenAt ? (
                <View style={styles.off}>
                    <Icon name="desktop" size={16} color={theme.colors.text.secondary} />
                    <Text style={styles.offText}>{t('files.pane.page.computerOffSince', {
                        machine: away.name, when: formatMoment(away.lastSeenAt, Date.now()),
                    })}</Text>
                </View>
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    body: {
        gap: theme.space.s8,
        paddingBottom: theme.space.s8,
    },
    off: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        paddingTop: theme.space.s4,
        paddingHorizontal: theme.space.s4,
    },
    offText: {
        ...Typography.variant('meta'),
        flexShrink: 1,
        color: theme.colors.text.secondary,
    },
}));
