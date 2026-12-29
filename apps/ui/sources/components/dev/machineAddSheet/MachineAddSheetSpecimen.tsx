import * as React from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';

import { MachineAddFlowSheet } from '@/components/machines/add/MachineAddFlowSheet';
import { createMachineAddSheetChrome } from '@/components/machines/add/presentMachineAddSheet';
import { useMachineAddFlow } from '@/components/machines/add/useMachineAddFlow';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';

// The lab's machine (machine-pick n-3): a Linux box that just joined the Home.
const ARRIVED = { machineId: 'specimen-studio-linux', name: 'studio-linux', facts: 'Ubuntu 24.04 · 16 GB', next: 'picker' as const };
// The lab's command (machine-pick n-2) and a watch 42 s in: a dev stack's Home may not export the CLI payload.
const COMMAND = 'curl -fsSL https://happier.dev/install | bash -s -- --run setup -- --home-url https://fathom.happier.dev';
const COMMANDS = { macos: COMMAND, linux: COMMAND, windows: 'irm https://happier.dev/install.ps1 | iex' };
const noop = () => {};
const noopAsync = () => Promise.resolve();
type SpecimenState = 'command' | 'arrived';

/**
 * The Connect a machine sheet in states a browser stack cannot reach on demand: the command and its watch for a Home
 * that exports its CLI payload (`?state=command`), and a machine that just joined (`?state=arrived`). The real sheet,
 * flow, panes and chrome with fixture data; Use and Add another do nothing.
 */
export default function MachineAddSheetSpecimen() {
    const { state } = useLocalSearchParams<{ state?: string }>();
    const shown: SpecimenState = state === 'command' ? 'command' : 'arrived';
    const open = React.useCallback(() => {
        Modal.show({ component: SpecimenSheet, props: { state: shown }, chrome: createMachineAddSheetChrome(), webPlacement: 'top' });
    }, [shown]);
    React.useEffect(() => { open(); }, [open]);
    return <View style={{ padding: 24, alignItems: 'flex-start' }}><RoundButton title="Connect a machine" onPress={open} /></View>;
}

const STARTED_MS = Date.now() - 42_000;

function SpecimenSheet(props: CustomModalInjectedProps & Readonly<{ state: SpecimenState }>) {
    const flow = useMachineAddFlow({ initialPath: 'anotherComputer', initialCreating: false, startedFrom: 'picker' });
    if (!props.setChrome) return null;
    const shown = props.state === 'arrived' ? {
        ...flow, path: 'anotherComputer' as const, homeName: 'fathom', arrived: ARRIVED, addAnother: noopAsync,
    } : {
        ...flow, path: 'anotherComputer' as const, homeName: 'fathom', remoteHomeUnavailable: false, commands: COMMANDS, os: 'linux' as const,
        detectedOs: 'linux' as const, watch: { status: 'watching' as const, startedAtMs: STARTED_MS, notSeeing: false }, startWatching: noop,
    };
    return (
        <MachineAddFlowSheet testID="machine-add-sheet" flow={shown} purpose="session" canCreate={false}
            setChrome={props.setChrome} onClose={props.onClose} onUseMachine={noop} />
    );
}
