import type { AccountServiceEntryOptions } from '@/components/account/auth/useAccountServiceEntryOptions';
import type { ServerProfile } from '@/sync/domains/server/serverProfiles';

export type AddHomePath = 'service' | 'other_service' | 'direct' | 'use_service_as_home' | 'server_home';
export type AddHomePane =
    | Readonly<{ pane: 'service' | 'use_service_as_home' | 'server_home' }>
    | Readonly<{ pane: 'other_service' | 'direct'; initialAddress?: string }>
    /** `address`: what the person connected with, which Back puts into the field again; none for a Home just set up. */
    | Readonly<{ pane: 'home_sign_in'; profile: ServerProfile; address?: string }>;
export type AddHomePathAvailability =
    | Readonly<{ id: 'service'; state: 'ready' | 'checking' }>
    | Readonly<{ id: 'service'; state: 'unavailable'; reason: 'unreachable' | 'unsupported' }>
    | Readonly<{ id: Exclude<AddHomePath, 'service'>; state: 'ready' }>;
type WelcomeHomePath =
    | Readonly<{ id: 'service'; state: 'ready' }>
    | Readonly<{ id: 'direct'; state: 'ready' }>
    | Readonly<{ id: 'server_home'; state: 'ready'; place: 'thisComputer' | 'ssh' }>;
type WelcomeHomeAvailability = Readonly<{
    entry: 'signed_out';
    cloudAvailable: boolean;
    localAvailable: boolean;
    sshAvailable: boolean;
    directAvailable: boolean;
}>;
export type AddHomeAvailabilityInput = Readonly<{
    entry?: 'signed_in';
    serviceStatus: AccountServiceEntryOptions['status'];
    serviceHostsHome: boolean;
    canSetUpServerHome: boolean;
}>;

export function resolveAddHomePaths(input: AddHomeAvailabilityInput): readonly AddHomePathAvailability[];
export function resolveAddHomePaths(input: WelcomeHomeAvailability): readonly WelcomeHomePath[];
export function resolveAddHomePaths(input: AddHomeAvailabilityInput | WelcomeHomeAvailability): readonly (AddHomePathAvailability | WelcomeHomePath)[] {
    if (input.entry === 'signed_out') {
        const paths: WelcomeHomePath[] = [];
        if (input.cloudAvailable) paths.push({ id: 'service', state: 'ready' });
        if (input.localAvailable) paths.push({ id: 'server_home', state: 'ready', place: 'thisComputer' });
        if (input.sshAvailable) paths.push({ id: 'server_home', state: 'ready', place: 'ssh' });
        if (input.directAvailable) paths.push({ id: 'direct', state: 'ready' });
        return paths;
    }
    const paths: AddHomePathAvailability[] = [];
    if (input.serviceStatus === 'ready') paths.push({ id: 'service', state: 'ready' });
    else if (input.serviceStatus === 'loading') paths.push({ id: 'service', state: 'checking' });
    else if (input.serviceStatus !== 'not_offered') paths.push({ id: 'service', state: 'unavailable', reason: input.serviceStatus === 'unsupported' ? 'unsupported' : 'unreachable' });
    paths.push({ id: 'other_service', state: 'ready' });
    paths.push({ id: 'direct', state: 'ready' });
    if (input.serviceHostsHome) paths.push({ id: 'use_service_as_home', state: 'ready' });
    if (input.canSetUpServerHome) paths.push({ id: 'server_home', state: 'ready' });
    return paths;
}

export type AddHomeTransition =
    | Readonly<{ kind: 'choose_path'; path: AddHomePath }>
    | Readonly<{ kind: 'connect_as_home'; address: string }>
    | Readonly<{ kind: 'home_connected'; profile: ServerProfile; address?: string }>
    | Readonly<{ kind: 'back' }>;

export function transitionAddHomePane(state: AddHomePane, transition: AddHomeTransition): AddHomePane {
    switch (transition.kind) {
        case 'choose_path': return { pane: transition.path };
        case 'connect_as_home': return { pane: 'direct', initialAddress: transition.address };
        case 'home_connected': return { pane: 'home_sign_in', profile: transition.profile, address: transition.address };
        case 'back': return state.pane === 'home_sign_in'
            ? { pane: 'direct', initialAddress: state.address }
            : { pane: 'direct' };
    }
}

/** Where a server Home runs: this computer, or a machine reached over SSH. */
export type ServerHomePlace = 'thisComputer' | 'ssh';
/** One row of the Add a Home sheet: a path, the server Home once per place it can run. */
export type AddHomeFlowChoice = Exclude<AddHomePath, 'server_home'> | `server_home.${ServerHomePlace}`;

/** The sheet's rows, in path order; the server Home splits into the places this computer admits. */
export function resolveAddHomeFlowChoices(
    paths: readonly AddHomePathAvailability[],
    places: readonly ServerHomePlace[],
): readonly AddHomeFlowChoice[] {
    return paths.flatMap((path): AddHomeFlowChoice[] => path.id === 'server_home'
        ? places.map((place) => `server_home.${place}` as const)
        : [path.id]);
}

/** The sheet's steps, as its dots count them; the result follows the last. */
export const ADD_HOME_FLOW_STEPS = ['where', 'set_up', 'sign_in'] as const;
export type AddHomeFlowStep = (typeof ADD_HOME_FLOW_STEPS)[number] | 'result';

export function resolveAddHomeFlowStep(input: Readonly<{
    pane: AddHomePane['pane'];
    /** A Home connected that this device did not switch to: the sheet shows it. */
    connected: boolean;
    /** A server Home's set-up has left its first form (it checks, installs or finished). */
    settingUp: boolean;
}>): AddHomeFlowStep {
    if (input.connected) return 'result';
    if (input.pane === 'home_sign_in') return 'sign_in';
    return input.pane === 'server_home' && input.settingUp ? 'set_up' : 'where';
}

export function addHomePathOfPane(pane: AddHomePane['pane']): AddHomePath {
    return pane === 'home_sign_in' ? 'direct' : pane;
}

export function shouldFocusConnectedHome(
    usableHomesAtEntry: readonly string[] | null,
    connectedHomeId?: string,
): boolean {
    return usableHomesAtEntry !== null && (
        usableHomesAtEntry.length === 0
        || (connectedHomeId !== undefined && usableHomesAtEntry.includes(connectedHomeId))
    );
}
