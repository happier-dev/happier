import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ComposerAuxiliaryFrame } from '@/components/sessions/shell/view/ComposerAuxiliaryFrame';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton, RoundButtonSizeScope } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import type { NewSessionAutomationCreatePrerequisite } from '@/sync/domains/workflows/newSessionAutomationHandoffSeed';
import { t } from '@/text';

export type NewSessionAutomationStatus =
    /** `when` reads as the summary line said it ("every weekday at 9:00"). */
    | Readonly<{ kind: 'created'; when: string }>
    | Readonly<{ kind: 'failed'; message: string; savedDefinition?: boolean }>
    /** Create automation can't start yet: names the missing choice before the press. */
    | Readonly<{ kind: 'needs'; missing: NewSessionAutomationCreatePrerequisite }>
    | Readonly<{ kind: 'offline' }>;

export type NewSessionAutomationStatusLineProps = Readonly<{
    status: NewSessionAutomationStatus;
    onOpen?: () => void;
    onRunNow?: () => void;
    runNowPending?: boolean;
    runNowRejoin?: boolean;
    onRetry?: () => void;
    /** Opens the composer's own picker for the missing choice. */
    onChoosePlacement?: (picker: 'machine' | 'folder') => void;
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
    const placementPicker = status.kind !== 'needs' || status.missing === 'agent_required' ? null
        : status.missing === 'folder_required' ? 'folder' : 'machine';
    const text = status.kind === 'created' ? t('workflows.triggers.composerSentence.created', { when: status.when })
        : status.kind === 'failed' ? status.message
            : status.kind === 'needs' ? t(status.missing === 'agent_required' ? 'workflows.triggers.composerSentence.needsAgent'
                : status.missing === 'folder_required' ? 'workflows.triggers.composerSentence.needsFolder'
                    : 'workflows.triggers.composerSentence.needsMachine')
                : t('workflows.triggers.composerSentence.offline');
    const glyph = status.kind === 'created' ? 'check' : failed ? 'warning-circle' : status.kind === 'needs' ? 'info' : 'cloud-slash';
    return <ComposerAuxiliaryFrame>
        <RoundButtonSizeScope size="small" presentation="uniform">
            <View testID="new-session-automation-status" style={styles.line}
                accessibilityRole={failed ? 'alert' : undefined} accessibilityLiveRegion="polite">
                <Icon name={glyph} size={ICON_SIZE.xs} color={failed ? theme.colors.state.danger.foreground : theme.colors.text.secondary} />
                <Text variant="body" style={styles.text} numberOfLines={2}>{text}</Text>
                {openLabel && props.onOpen ? <RoundButton size="small" display="inverted"
                    testID="new-session-automation-open" title={t(openLabel)} onPress={props.onOpen} /> : null}
                {status.kind === 'created' && props.onRunNow ? <RoundButton size="small" display="secondary"
                    testID="new-session-automation-run-now" title={t(props.runNowRejoin ? 'workflows.triggers.composerSentence.rejoinRun' : 'workflows.editor.runNow')}
                    loading={props.runNowPending === true} onPress={props.onRunNow} /> : null}
                {failed && props.onRetry ? <RoundButton size="small" display="secondary" testID="new-session-automation-retry"
                    title={t('workflows.triggers.composerSentence.tryAgain')} onPress={props.onRetry} /> : null}
                {placementPicker && props.onChoosePlacement ? <RoundButton size="small" display="secondary"
                    testID={`new-session-automation-choose-${placementPicker}`}
                    title={t(placementPicker === 'machine' ? 'agentInput.runOn' : 'newSession.folder.addFolder')}
                    onPress={() => props.onChoosePlacement?.(placementPicker)} /> : null}
                {status.kind === 'created' && props.onDismiss ? <IconButton testID="new-session-automation-dismiss" iconName="x"
                    variant="plain" accessibilityLabel={t('common.close')} onPress={props.onDismiss} /> : null}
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
}));
