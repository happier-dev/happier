import type {
    WizardRelaySelection,
    WizardState,
    WizardStepDefinition,
    WizardStepId,
} from './wizardTypes';

export type WizardCloudRelay = Readonly<{
    serverId: string;
    serverUrl: string;
}>;

export type WizardAdvanceRegistry = readonly Pick<WizardStepDefinition, 'id' | 'visibleWhen'>[];

export type WizardAdvanceEvent = Readonly<{
    type: 'primary';
    isDesktopShell?: boolean;
    activeServerMatchesSelectedRelay?: boolean;
    cloudRelay?: WizardCloudRelay | null;
}>;

export type WizardAdvanceEffect =
    | Readonly<{
        type: 'activateServerUrl';
        serverUrl: string;
        source: 'url';
    }>
    | Readonly<{
        type: 'activateServerProfile';
        serverId: string;
    }>
    | Readonly<{
        type: 'setRelaySelection';
        relaySelection: WizardRelaySelection;
    }>;

export type WizardAdvanceResolution = Readonly<{
    nextStepId: WizardStepId | null;
    effects: readonly WizardAdvanceEffect[];
}>;

function trimmed(value: string | null | undefined): string {
    return typeof value === 'string' ? value.trim() : '';
}

function signInStepFor(event: WizardAdvanceEvent): WizardStepId {
    // The `auth` step continues the setup of the computer the desktop App runs on. In a browser or on a phone nothing
    // is being set up there: the chosen Home is signed in to from the Welcome.
    return event.isDesktopShell ? 'auth' : 'welcome';
}

function getNextVisibleStepId(
    state: WizardState,
    registry: WizardAdvanceRegistry,
): WizardStepId | null {
    const visibleStepIds = registry
        .filter((step) => step.visibleWhen(state.context))
        .map((step) => step.id);
    const currentIndex = visibleStepIds.indexOf(state.currentStepId);
    if (currentIndex < 0) {
        return null;
    }
    return visibleStepIds[currentIndex + 1] ?? null;
}

function resolveRelaySelectAdvance(
    state: WizardState,
    event: WizardAdvanceEvent,
): WizardAdvanceResolution {
    const selection = state.context.relaySelection;

    if (selection.choiceId === 'customUrl') {
        // A new address is connected in the Welcome's connect step; a saved Home is selected here.
        const serverUrl = trimmed(selection.serverUrl);
        if (!selection.relayProfileId || !serverUrl) {
            return { nextStepId: 'connect_home', effects: [] };
        }

        const effects: WizardAdvanceEffect[] = [];
        if (event.activeServerMatchesSelectedRelay === false) {
            effects.push({
                type: 'activateServerUrl',
                serverUrl,
                source: 'url',
            });
        }
        effects.push({
            type: 'setRelaySelection',
            relaySelection: {
                choiceId: 'customUrl',
                serverUrl,
                relayProfileId: selection.relayProfileId,
                locked: selection.locked,
            },
        });
        return { nextStepId: state.context.authIntent === 'restore' ? 'auth_restore' : signInStepFor(event), effects };
    }

    if (selection.choiceId === 'cloud') {
        const effects: WizardAdvanceEffect[] = [];
        if (event.cloudRelay && event.activeServerMatchesSelectedRelay === false) {
            effects.push({
                type: 'activateServerProfile',
                serverId: event.cloudRelay.serverId,
            });
        }
        effects.push({
            type: 'setRelaySelection',
            relaySelection: {
                choiceId: 'cloud',
                serverUrl: event.cloudRelay?.serverUrl ?? null,
                relayProfileId: null,
                locked: false,
            },
        });
        return { nextStepId: signInStepFor(event), effects };
    }

    if (selection.choiceId === 'thisComputer') {
        return {
            nextStepId: event.isDesktopShell ? 'host_relay_local' : 'desktop_handoff',
            effects: [],
        };
    }

    if (selection.choiceId === 'remoteComputer') {
        return { nextStepId: 'host_relay_remote', effects: [] };
    }

    return { nextStepId: signInStepFor(event), effects: [] };
}

export function resolveWizardAdvance(
    state: WizardState,
    registry: WizardAdvanceRegistry,
    event: WizardAdvanceEvent,
): WizardAdvanceResolution {
    if (state.currentStepId === 'relay_select') {
        return resolveRelaySelectAdvance(state, event);
    }

    return {
        nextStepId: getNextVisibleStepId(state, registry),
        effects: [],
    };
}
