import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { useHappierCopyFeedback } from '@happier-dev/plugin-ui/presentation';
import { StepOrDivider, StepQuietAction } from '@/components/onboarding/unauthShell/StepFormParts';
import { StepPrimaryButton, useWideStepColumn } from '@/components/onboarding/unauthShell/stepBack';
import { StepActions } from '@/components/onboarding/unauthShell/UnauthenticatedStep';
import { OsCommandBlock } from '@/components/ui/code/blocks/OsCommandBlock';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import { t } from '@/text';

import { buildCliInstallAndRunCommandForCurrentApp, buildCliInstallAndRunPowershellCommandForCurrentApp } from '../../commands/wizardCliCommands';
import { WebDesktopDownloadCta } from './WebDesktopDownloadCta';

export type WebDesktopRelayHostHandoffContentProps = Readonly<{
    testID: string;
    /** Someone who already has a Home, or whose command just printed its address, goes on with that. */
    onOpenHomeAddress?: () => void;
}>;

/**
 * Creating a Personal Home from a browser (lab direction A "Create it on the machine itself"): the one command for the
 * machine that will host it with Copy as the page's main button, the desktop app behind the centred "or", then the
 * quiet way on for a Home address.
 */
export function WebDesktopRelayHostHandoffContent(props: WebDesktopRelayHostHandoffContentProps) {
    const unixCommand = React.useMemo(() => buildCliInstallAndRunCommandForCurrentApp({ action: 'home-create' }), []);
    const windowsCommand = React.useMemo(() => buildCliInstallAndRunPowershellCommandForCurrentApp({ action: 'home-create' }), []);
    const commands = React.useMemo(() => ({ macos: unixCommand, linux: unixCommand, windows: windowsCommand }), [unixCommand, windowsCommand]);
    // The owner's title ("Create a Personal Home on your machine") reads on one line in the wide step column.
    useWideStepColumn();
    return (
        <View testID={props.testID} style={styles.root}>
            <View style={styles.command}>
                <OsCommandBlock testID={`${props.testID}-terminal`} commands={commands} presentation="line"
                    renderCopy={(command) => <CopyCommandAction testID={`${props.testID}-copy`} command={command} />} />
            </View>
            <StepOrDivider label={t('common.or')} />
            <WebDesktopDownloadCta testIDPrefix={props.testID} />
            {props.onOpenHomeAddress ? (
                <StepQuietAction testID={`${props.testID}-address`} label={t('setupOnboarding.webDesktopOnlyPrimary')} onPress={props.onOpenHomeAddress} />
            ) : null}
        </View>
    );
}

function CopyCommandAction(props: Readonly<{ testID: string; command: string }>) {
    const { copy, isCopied } = useHappierCopyFeedback();
    const writeClipboard = useClipboardWrite();
    const copied = isCopied();
    return (
        <StepActions>
            <StepPrimaryButton
                testID={props.testID}
                title={copied ? t('common.copied') : t('machineProcesses.menu.copyCommand')}
                iconName={copied ? 'check' : 'copy'}
                onPress={() => copy(() => writeClipboard(props.command))}
            />
        </StepActions>
    );
}

const styles = StyleSheet.create((theme) => ({
    // The body keeps the step's reading width inside the wide column (lab: the command row a little wider than the "or").
    root: {
        width: '100%',
        maxWidth: 520,
        alignSelf: 'center',
        alignItems: 'center',
        gap: theme.space.s16,
    },
    command: {
        width: '100%',
        gap: theme.space.s8,
    },
}));
