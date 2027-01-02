import * as React from 'react';
import { View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useUnistyles } from 'react-native-unistyles';

import { pathPresentation } from '@/components/homes/add/HomeAddForm';
import { HomeAddFlowSheet, useAddHomeSheetSlots } from '@/components/homes/add/HomeAddFlowSheet';
import { createAddHomeSheetChrome } from '@/components/homes/add/presentAddHomeSheet';
import { ServerHomePane } from '@/components/homes/add/ServerHomePane';
import { useAddHomeFlow } from '@/components/homes/add/useAddHomeFlow';
import { useJourneyAccountService } from '@/components/homes/journeys/useJourneyAccountService';
import { RemoteSshChecklistStep } from '@/components/onboarding/checklists/remoteSsh/RemoteSshChecklistStep';
import { createSystemTaskRunner } from '@/components/systemTasks/createSystemTaskRunner';
import type { SystemTaskBridge } from '@/components/systemTasks/types';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerProfile } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';

type SpecimenState = 'result' | 'savedHost' | 'thisComputer' | SshRunState;
type SshRunState = keyof typeof SSH_RUNS;

// What a set-up over SSH has reported when it stands at that place. `sshOlder` is a computer with an older command line.
const SSH_START = ['ssh.trust', 'remote.cli.install', 'ssh.payload.transfer'];
const SSH_MAKING = [...SSH_START, 'personal_home.create', 'personal_home.acquire', 'personal_home.verify_payload', 'personal_home.unpack_payload', 'relay.install'];
const SSH_STARTING = [...SSH_MAKING, 'relay.start'];
const SSH_RUNS = Object.freeze({
    sshStart: SSH_START,
    sshMiddle: SSH_MAKING,
    sshLast: [...SSH_STARTING, 'personal_home.close_signup', 'personal_home.register_computer', 'daemon_install'],
    sshFailed: SSH_STARTING,
    sshOlder: [...SSH_START, 'personal_home.create'],
});

// The lab's Home (coherence-map-r2 `home-done`): a server Home set up over SSH, connected but not switched to.
const READY_HOME: ServerProfile = {
    id: 'specimen-vps-ams',
    name: 'vps-ams',
    serverUrl: 'https://vps-ams.fathom.dev:53443',
    createdAt: 0,
    updatedAt: 0,
    lastUsedAt: 0,
};
const PLACES = Object.freeze(['thisComputer', 'ssh'] as const);
const noop = () => {};

/**
 * The Add a Home sheet in states a browser cannot reach on its own: the result for a Home this device did not switch
 * to, and the desktop app's "On this computer" row. The real sheet, flow, panes and chrome with fixture data.
 * `savedHost` is that result after an SSH set-up whose saved host could not be updated. `ssh…` is a set-up over SSH at
 * one place of its run, from a scripted computer: press its button twice. `?state=result|savedHost|thisComputer|sshStart|sshMiddle|sshLast|sshFailed|sshOlder`.
 */
export default function AddHomeSheetSpecimen() {
    const { state } = useLocalSearchParams<{ state?: string }>();
    const shown: SpecimenState = state === 'thisComputer' || state === 'savedHost' || isSshRun(state) ? state : 'result';
    const open = React.useCallback(() => {
        Modal.show({ component: SpecimenSheet, props: { state: shown }, chrome: createAddHomeSheetChrome(), webPlacement: 'top' });
    }, [shown]);
    React.useEffect(() => { open(); }, [open]);
    return <View style={{ padding: 24, alignItems: 'flex-start' }}><RoundButton title="Add a Home" onPress={open} /></View>;
}

function SpecimenSheet(props: CustomModalInjectedProps & Readonly<{ state: SpecimenState }>) {
    const { theme } = useUnistyles();
    const service = useJourneyAccountService();
    const flow = useAddHomeFlow({ serviceStatus: service.entry.status, serviceHostsHome: false, canSetUpServerHome: true, initialPath: 'server_home' });
    const slots = useAddHomeSheetSlots();
    const shownFlow = props.state !== 'thisComputer' && !isSshRun(props.state) ? { ...flow, completion: { kind: 'connected' as const, profile: READY_HOME } } : flow;
    if (!props.setChrome) return null;
    return (
        <HomeAddFlowSheet
            testID="add-home-sheet"
            flow={shownFlow}
            slots={props.state === 'savedHost' ? { ...slots,
                savedHostNotice: t('setupOnboarding.remoteSshChecklist.savedHostNotUpdated', { host: 'vps-ams' }) } : slots}
            places={PLACES}
            presentPath={(path, size) => pathPresentation(service, path, theme.colors.text.primary, size)}
            pane={isSshRun(props.state) ? <SshRunPane state={props.state} slots={slots} /> : <ServerHomePane testID="add-home-sheet.serverHome" onHomeReady={noop} where={slots.place}
                onPrimaryChange={slots.setPrimary} onSetupHeadingChange={slots.setSetupHeading} onSetupBackChange={slots.setSetupBack} />}
            notice={null}
            setChrome={props.setChrome}
            onClose={props.onClose}
        />
    );
}

function isSshRun(state: string | undefined): state is SshRunState {
    return state !== undefined && Object.hasOwn(SSH_RUNS, state);
}

/** A computer that reports the given steps and then stands still, or fails. */
function createScriptedBridge(state: SshRunState): SystemTaskBridge {
    const kinds = new Map<string, string>();
    return {
        capabilities: {},
        start: async (spec) => {
            const taskId = `specimen-${kinds.size + 1}`;
            kinds.set(taskId, spec.kind);
            return taskId;
        },
        subscribe: async (taskId, listeners) => {
            const timer = setTimeout(() => {
                if (kinds.get(taskId) === 'local.ssh.discoverConfiguredHosts.v1') {
                    listeners.onResult({ protocolVersion: 1, taskId, ok: true, data: { suggestions: [] } });
                    return;
                }
                SSH_RUNS[state].forEach((stepId, index) => listeners.onEvent({ protocolVersion: 1, taskId, tsMs: index + 1, type: 'progress', stepId }));
                if (state === 'sshFailed') {
                    listeners.onResult({ protocolVersion: 1, taskId, ok: false,
                        error: { code: 'remote_command_failed', message: 'The Home did not answer on port 53443.' } });
                }
            }, 0);
            return () => clearTimeout(timer);
        },
        cancel: async () => undefined,
        respond: async () => undefined,
    };
}

function SshRunPane(props: Readonly<{ state: SshRunState; slots: ReturnType<typeof useAddHomeSheetSlots> }>) {
    const { setPrimary, setSetupBack, setSetupHeading } = props.slots;
    const runner = React.useMemo(() => createSystemTaskRunner({ bridge: createScriptedBridge(props.state), mode: 'tauri' }), [props.state]);
    return <RemoteSshChecklistStep testID="add-home-sheet.ssh" mode="remoteRelayHost" relayUrl="" runner={runner}
        initialDraft={{ username: 'maya', host: 'vps-ams.fathom.dev' }} onWizardPrimaryChange={setPrimary} onHeadingChange={setSetupHeading} onWizardBackChange={setSetupBack} />;
}
