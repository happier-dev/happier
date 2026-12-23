import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { StepOrDivider } from '@/components/onboarding/unauthShell/StepFormParts';
import { useWideStepColumn } from '@/components/onboarding/unauthShell/stepBack';
import { OsCommandBlock } from '@/components/ui/code/blocks/OsCommandBlock';
import { t } from '@/text';

import { buildCliInstallAndRunCommandForCurrentApp, buildCliInstallAndRunPowershellCommandForCurrentApp } from '../../commands/wizardCliCommands';
import { WebDesktopDownloadCta } from './WebDesktopDownloadCta';

export type WebDesktopRelayHostHandoffContentProps = Readonly<{
    testID: string;
}>;

/**
 * Creating a Personal Home from a browser (lab direction A "Create it on the machine itself"): the one command for the
 * machine that will host it, then the desktop app behind the centred "or".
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
                <OsCommandBlock testID={`${props.testID}-terminal`} commands={commands} presentation="line" />
            </View>
            <StepOrDivider label={t('common.or')} />
            <WebDesktopDownloadCta testIDPrefix={props.testID} />
        </View>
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
