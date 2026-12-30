import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ComposerAuxiliaryFrame } from '@/components/sessions/shell/view/ComposerAuxiliaryFrame';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton, RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { TriggerCustodyAction, type TriggerCustody } from '@/components/workflows/triggers/TriggerArmCustodyRow';
import type { NewSessionAutomationPrerequisite } from '@/sync/domains/workflows/newSessionAutomationHandoffSeed';
import { t } from '@/text';

export type NewSessionAutomationStatus =
    /** `when` reads as the summary line said it ("every weekday at 9:00"). */
    | Readonly<{ kind: 'created'; when: string; startsFromYourDevices?: true }>
    | Readonly<{ kind: 'failed'; message: string; savedDefinition?: boolean }>
    /** Create automation can't start yet: names the missing choice before the press. */
    | Readonly<{ kind: 'needs'; missing: NewSessionAutomationPrerequisite }>
    /** A cloud schedule couldn't start while the person is away: says why, with the step that changes it. */
    | Readonly<{ kind: 'unattended'; custody: TriggerCustody }>
    /** Create works; a Run just can't start this machine while it's paused. */
    | Readonly<{ kind: 'startsFromYourDevices' }>
    /** Its computers follow the preset, not the idle rule chosen for a direct start. */
    | Readonly<{ kind: 'presetRule'; message: string }>
    | Readonly<{ kind: 'offline' }>;

export type NewSessionAutomationStatusLineProps = Readonly<{
    status: NewSessionAutomationStatus;
    onOpen?: () => void;
    onRunNow?: () => void;
    runNowPending?: boolean;
    runNowRejoin?: boolean;
    onRetry?: () => void;
    /** Opens the composer's own picker for the missing choice. */
    onChoosePlacement?: (picker: 'machine') => void;
    /** Opens the chosen preset, where cloud runs are allowed. */
    onOpenPreset?: () => void;
    onDismiss?: () => void;
}>;

/**
 * The line above the composer after Create automation (lab `fAuto` created / failed / offline): what happened, then
 * its one next step. The composer itself has already cleared; nothing here keeps a draft.
 */
export const NewSessionAutomationStatusLine = React.memo(function NewSessionAutomationStatusLine(props: NewSessionAutomationStatusLineProps): React.ReactElement {
    const { theme } = useUnistyles();
    const { status } = props;
    const failed = status.kind === 'failed';
    const openLabel = status.kind === 'created' ? 'workflows.triggers.composerSentence.open'
        : failed && status.savedDefinition ? 'workflows.triggers.composerSentence.openToEditAndArm' : null;
    const needsMachine = status.kind === 'needs' && status.missing === 'placement_required';
    // Create leaves the machine as it was, so what was said about it before the press stays.
    const warned = status.kind === 'created' && status.startsFromYourDevices === true;
    const text = status.kind === 'created' ? [t('workflows.triggers.composerSentence.created', { when: status.when }),
        ...(warned ? [t('workflows.triggers.composerSentence.startsFromYourDevices')] : [])].join('\n')
        : status.kind === 'failed' || status.kind === 'presetRule' ? status.message
            : status.kind === 'needs' ? t(status.missing === 'agent_required' ? 'workflows.triggers.composerSentence.needsAgent'
                : status.missing === 'cloud_runs_required' ? 'workflows.triggers.composerSentence.needsCloudRuns'
                : 'workflows.triggers.composerSentence.needsMachine')
                : status.kind === 'unattended' ? status.custody.description
                : t(status.kind === 'startsFromYourDevices' ? 'workflows.triggers.composerSentence.startsFromYourDevices'
                    : 'workflows.triggers.composerSentence.offline');
    const glyph = status.kind === 'created' ? 'check' : failed ? 'warning-circle' : status.kind === 'needs' || status.kind === 'unattended' || status.kind === 'startsFromYourDevices' || status.kind === 'presetRule' ? 'info' : 'cloud-slash';
    const controls = <>
        {openLabel && props.onOpen ? <RoundButton size="small" display="inverted"
            testID="new-session-automation-open" title={t(openLabel)} onPress={props.onOpen} /> : null}
        {status.kind === 'created' && props.onRunNow ? <RoundButton size="small" display="secondary"
            testID="new-session-automation-run-now" title={t(props.runNowRejoin ? 'workflows.triggers.composerSentence.rejoinRun' : 'workflows.editor.runNow')}
            loading={props.runNowPending === true} onPress={props.onRunNow} /> : null}
        {failed && props.onRetry ? <RoundButton size="small" display="secondary" testID="new-session-automation-retry"
            title={t('workflows.triggers.composerSentence.tryAgain')} onPress={props.onRetry} /> : null}
        {needsMachine && props.onChoosePlacement ? <RoundButton size="small" display="secondary"
            testID="new-session-automation-choose-machine" title={t('agentInput.runOn')}
            onPress={() => props.onChoosePlacement?.('machine')} /> : null}
        {status.kind === 'needs' && status.missing === 'cloud_runs_required' && props.onOpenPreset ? <RoundButton size="small"
            display="secondary" testID="new-session-automation-open-preset" title={t('machinePresets.cloudRuns')}
            onPress={props.onOpenPreset} /> : null}
        {status.kind === 'unattended' && status.custody.action ? <TriggerCustodyAction
            testID="new-session-automation-custody" action={status.custody.action} /> : null}
        {status.kind === 'created' && props.onDismiss ? <IconButton testID="new-session-automation-dismiss" iconName="x"
            variant="plain" accessibilityLabel={t('common.close')} onPress={props.onDismiss} /> : null}
    </>;
    return <ComposerAuxiliaryFrame>
        <RoundButtonSizeScope size="small" presentation="uniform">
            <View testID="new-session-automation-status" style={[styles.line, warned ? styles.lineWarned : null]}
                accessibilityRole={failed ? 'alert' : undefined} accessibilityLiveRegion="polite">
                <Icon name={glyph} size={ICON_SIZE.xs} color={failed ? theme.colors.state.danger.foreground : theme.colors.text.secondary} />
                <Text variant="body" style={[styles.text, warned ? styles.textWarned : null]} numberOfLines={status.kind === 'unattended' || warned ? undefined : 2}>{text}</Text>
                {warned ? <View style={styles.controlsWarned}>{controls}</View> : controls}
            </View>
        </RoundButtonSizeScope>
    </ComposerAuxiliaryFrame>;
});

const styles = StyleSheet.create((theme) => ({
    line: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        paddingHorizontal: theme.space.s4,
        paddingBottom: theme.space.s4,
    },
    text: {
        flex: 1,
        minWidth: 0,
        color: theme.colors.text.primary,
    },
    // Two sentences beside three controls: where they don't fit side by side, the controls go beneath together.
    lineWarned: {
        flexWrap: 'wrap',
    },
    textWarned: {
        flexBasis: 240,
    },
    controlsWarned: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        marginLeft: 'auto',
    },
}));
