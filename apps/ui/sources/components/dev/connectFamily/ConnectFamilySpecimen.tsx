import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useUnistyles } from 'react-native-unistyles';

import { resolveRequesterApprovalProblem, type HomeEnrollmentScannerResult } from '@/auth/pairing/pairingPresentation';
import { RequesterApprovalQuestion, type RequesterApprovalStage } from '@/components/account/restore/RequesterApprovalQuestion';
import { ConnectFamilyHead, type ConnectFamilyEnd, type ConnectFamilyPhase } from '@/components/connectFamily/ConnectFamilyHead';
import { TerminalConnectSurface, type TerminalConnectSurfaceState } from '@/components/terminalConnect/TerminalConnectSurface';
import { terminalLinkProblemMessage } from '@/components/terminalConnect/terminalLinkProblem';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

const noop = () => {};
const PHASES: readonly ConnectFamilyPhase[] = ['checking', 'ready', 'running', 'problem', 'joined'];
const ENDS: readonly ConnectFamilyEnd[] = ['machine', 'phone', 'team', 'link', 'key'];

function terminalState(state: string, machineName: string | undefined): TerminalConnectSurfaceState {
    switch (state) {
        case 'checking': return { kind: 'message', title: 'Checking link…', loading: true };
        case 'sign-in': return { kind: 'sign-in', action: { testID: 'terminal-connect-sign-in', label: 'Sign in', onPress: noop }, homeUrl: 'https://fathom.happier.dev', machineName, onReject: noop };
        case 'ready':
        case 'connecting':
            return { kind: 'approval', isLoading: state === 'connecting', homeUrl: 'https://fathom.happier.dev', storageMode: 'e2ee', machineName, onApprove: noop, onReject: noop };
        default:
            return terminalLinkProblemMessage({ linkState: state as 'used', signedIn: true, navigate: noop as never, onHome: noop, onScan: noop });
    }
}

const DEVICE_PROBLEMS: Readonly<Record<string, HomeEnrollmentScannerResult>> = {
    expired: 'expired', used: 'already_requested', wrong: 'wrong_target', unreachable: 'home_unreachable', refused: 'present_user_required',
};

/** A new device's question in `state`: `checking`, `ready`, `adding`, or one of its problems. */
function deviceStage(state: string): RequesterApprovalStage {
    const result = DEVICE_PROBLEMS[state];
    const problem = result ? resolveRequesterApprovalProblem(result) : null;
    if (problem) return { kind: 'problem', problem, reason: t('approvals.decisionAuthorityError') };
    return { kind: state === 'checking' || state === 'adding' ? state : 'ready' };
}

/**
 * Dev specimen of the connect family: `?s=heads` draws the picture in every phase and end; `?s=<state>` mounts the
 * real terminal connect surface in that state (`checking`, `ready`, `connecting`, `sign-in`, `used`, `expired`, …),
 * `&name=` puts a machine name in the link. `?s=device-<state>` mounts a new device's question, `&name=` its name.
 * Signed out, each draws its welcome frame.
 */
export default function ConnectFamilySpecimen() {
    const { theme } = useUnistyles();
    const { s, name } = useLocalSearchParams<{ s?: string; name?: string }>();
    if (!s || s === 'heads') {
        return (
            <ScrollView contentContainerStyle={{ padding: theme.space.s24, gap: theme.space.s24, alignItems: 'center' }}>
                {PHASES.map((phase) => (
                    <View key={phase} style={{ alignItems: 'center', gap: theme.space.s8 }}>
                        <ConnectFamilyHead end="machine" phase={phase} testID={`head-${phase}`} />
                        <Text style={{ color: theme.colors.text.secondary }}>{phase}</Text>
                    </View>
                ))}
                {ENDS.map((end) => <ConnectFamilyHead key={end} end={end} phase="ready" testID={`head-${end}`} />)}
            </ScrollView>
        );
    }
    if (s.startsWith('device-')) {
        return <RequesterApprovalQuestion stage={deviceStage(s.slice('device-'.length))} deviceLabel={name || null} homeLabel="Fathom"
            expiresAtMs={Date.now() + 5 * 60_000} onAdd={noop} onDontAdd={noop} onClose={noop} onTryAgain={noop}
            onScanAgain={noop} onOpenDevices={noop} onGoHome={noop} />;
    }
    return <TerminalConnectSurface testID="terminal-connect-surface" state={terminalState(s, name || undefined)} />;
}
