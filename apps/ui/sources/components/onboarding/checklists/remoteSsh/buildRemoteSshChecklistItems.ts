import { DATABASE_UPGRADE_STEP_ID } from '@happier-dev/cli-common/systemTasks/interactiveTaskKinds';

import { resolveSystemTaskEventStepId } from '@/components/systemTasks/planChecklist';
import type { SystemTaskRunState } from '@/components/systemTasks/types';

import type { RemoteSshChecklistItem, RemoteSshChecklistMode } from './types';
import { getRemoteSshChecklistCopy } from './copy';

// What the other computer says while it makes the Home. An older command line there says none of it.
const INSTALL_HOME_STEP_IDS = ['personal_home.acquire', 'personal_home.verify_payload', 'personal_home.unpack_payload',
    'relay.install', DATABASE_UPGRADE_STEP_ID] as const;
const START_HOME_STEP_IDS = ['relay.start', 'personal_home.close_signup'] as const;
const CONNECT_OTHER_COMPUTER_STEP_IDS = ['personal_home.register_computer', 'daemon_install'] as const;
const REPORTED_HOME_STEP_IDS: ReadonlySet<string> = new Set([...INSTALL_HOME_STEP_IDS, ...START_HOME_STEP_IDS, ...CONNECT_OTHER_COMPUTER_STEP_IDS]);

/** Whether the computer that gets the Home says what it does; until it does, making the Home is the plan's one line. */
export function reportsRemoteHomeSteps(snapshot: SystemTaskRunState | null): boolean {
    return snapshot?.events.some((event) => REPORTED_HOME_STEP_IDS.has(resolveSystemTaskEventStepId(event) ?? '')) ?? false;
}

export function buildRemoteSshChecklistItems(params: Readonly<{
    mode: RemoteSshChecklistMode;
    /** A run whose Home steps are reported: starting the Home and connecting to it follow as lines of their own. */
    homeStepsReported?: boolean;
}>): readonly RemoteSshChecklistItem[] {
    const copy = getRemoteSshChecklistCopy(params.mode);
    const trustHostItem: RemoteSshChecklistItem = {
        id: 'trust_host',
        title: copy.trustHostTitle,
        subtitle: copy.trustHostSubtitle,
        selected: true,
        disabled: true,
        optional: false,
        stepIds: ['ssh.trust', 'ssh.hostTrust'],
        details: copy.trustHostDetails,
    };
    const installCliItem: RemoteSshChecklistItem = {
        id: 'install_cli',
        title: copy.installCliTitle,
        subtitle: copy.installCliSubtitle,
        selected: true,
        disabled: true,
        optional: false,
        stepIds: params.mode === 'remoteRelayHost' ? ['remote.cli.install'] : ['ssh.installCli'],
        details: copy.installCliDetails,
    };
    const daemonItem: RemoteSshChecklistItem = {
        id: 'install_daemon',
        title: copy.installDaemonTitle,
        subtitle: copy.installDaemonSubtitle,
        selected: true,
        disabled: true,
        optional: false,
        stepIds: ['daemon.service.install', 'daemon.service.start'],
        details: copy.installDaemonDetails,
    };
    const required: RemoteSshChecklistItem[] = params.mode === 'remoteRelayHost'
        ? [trustHostItem, installCliItem]
        : [trustHostItem, installCliItem,
        {
            id: 'configure_relay',
            title: copy.configureRelayTitle,
            subtitle: copy.configureRelaySubtitle,
            selected: true,
            disabled: true,
            optional: false,
            stepIds: ['ssh.auth.request', 'ssh.auth.approval', 'ssh.auth.wait', 'ssh.complete'],
            details: copy.configureRelayDetails,
        },
        daemonItem];

    const relayRuntime: RemoteSshChecklistItem[] = params.mode === 'remoteRelayHost'
        ? [{
            id: 'install_relay_runtime',
            title: copy.installRelayRuntimeTitle,
            subtitle: copy.installRelayRuntimeSubtitle,
            selected: true,
            disabled: true,
            optional: false,
            stepIds: ['personal_home.create', ...INSTALL_HOME_STEP_IDS],
            details: copy.installRelayRuntimeDetails,
        }]
        : [];

    const reportedHomeSteps: RemoteSshChecklistItem[] = params.mode === 'remoteRelayHost' && params.homeStepsReported
        ? [{
            id: 'start_home',
            title: copy.startHomeTitle,
            subtitle: copy.startHomeSubtitle,
            selected: true,
            disabled: true,
            optional: false,
            stepIds: START_HOME_STEP_IDS,
            details: copy.startHomeSubtitle,
        }, {
            id: 'connect_home',
            title: copy.connectHomeTitle,
            subtitle: copy.connectHomeSubtitle,
            selected: true,
            disabled: true,
            optional: false,
            stepIds: [...CONNECT_OTHER_COMPUTER_STEP_IDS, 'personal_home.pair_device', 'personal_home.connect', 'personal_home.app_sign_in'],
            details: copy.connectHomeSubtitle,
        }]
        : [];

    return [
        ...required,
        ...relayRuntime,
        ...reportedHomeSteps,
    ];
}
