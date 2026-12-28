import { describe, expect, it } from 'vitest';

import { resolveWizardAdvance } from './wizardAdvance';
import { wizardStepRegistry } from './wizardStepRegistry';
import type {
    WizardAuthIntent,
    WizardContext,
    WizardPlatform,
    WizardRelaySelection,
    WizardState,
    WizardStepId,
} from './wizardTypes';

const cloudRelay = {
    serverId: 'cloud-profile',
    serverUrl: 'https://api.happier.dev',
};

const baseRelaySelection: WizardRelaySelection = {
    choiceId: null,
    serverUrl: null,
    relayProfileId: null,
    locked: false,
};

function buildState(params: Readonly<{
    mode: WizardContext['mode'];
    stepId: WizardStepId;
    platform?: WizardPlatform;
    authIntent?: WizardAuthIntent;
    relaySelection?: Partial<WizardRelaySelection>;
    canRunSystemTasks?: boolean;
}>): WizardState {
    const platform = params.platform ?? 'desktop';
    return {
        context: {
            mode: params.mode,
            platform,


            canRunSystemTasks: params.canRunSystemTasks ?? platform === 'desktop',
            allowRelaySelection: true,
            relaySelection: {
                ...baseRelaySelection,
                ...params.relaySelection,
            },
            relayAccessProviderId: null,

            authIntent: params.authIntent ?? 'standard',
        },
        currentStepId: params.stepId,
        history: [],
        resumeState: null,

    };
}

describe('resolveWizardAdvance', () => {
    it.each([
        { platform: 'desktop' as const, nextStepId: 'auth' as const },
        // Only the desktop App sets up the computer it runs on; elsewhere the chosen Home's sign-in is the Welcome.
        { platform: 'web' as const, nextStepId: 'welcome' as const },
        { platform: 'native' as const, nextStepId: 'welcome' as const },
    ])('resolves cloud relay selection on $platform with activation effects', ({ platform, nextStepId }) => {
        const result = resolveWizardAdvance(
            buildState({
                mode: 'onboarding',
                stepId: 'relay_select',
                platform,
                relaySelection: { choiceId: 'cloud' },
            }),
            wizardStepRegistry,
            {
                type: 'primary',
                isDesktopShell: platform === 'desktop',
                activeServerMatchesSelectedRelay: false,
                cloudRelay,
            },
        );

        expect(result).toEqual({
            nextStepId,
            effects: [
                { type: 'activateServerProfile', serverId: 'cloud-profile' },
                {
                    type: 'setRelaySelection',
                    relaySelection: {
                        choiceId: 'cloud',
                        serverUrl: 'https://api.happier.dev',
                        relayProfileId: null,
                        locked: false,
                    },
                },
            ],
        });
    });

    it.each([
        { platform: 'desktop' as const, choiceId: 'thisComputer' as const, expected: 'host_relay_local' as const },
        { platform: 'web' as const, choiceId: 'thisComputer' as const, expected: 'desktop_handoff' as const },
        { platform: 'native' as const, choiceId: 'thisComputer' as const, expected: 'desktop_handoff' as const },
        { platform: 'desktop' as const, choiceId: 'remoteComputer' as const, expected: 'host_relay_remote' as const },
    ])('resolves pre-auth relay branch $choiceId on $platform', ({ platform, choiceId, expected }) => {
        const result = resolveWizardAdvance(
            buildState({
                mode: 'onboarding',
                stepId: 'relay_select',
                platform,
                relaySelection: { choiceId },
            }),
            wizardStepRegistry,
            {
                type: 'primary',
                isDesktopShell: platform === 'desktop',
                cloudRelay,
            },
        );

        expect(result).toEqual({
            nextStepId: expected,
            effects: [],
        });
    });

    it('routes the manual Home address choice to the Welcome connect step', () => {
        const result = resolveWizardAdvance(
            buildState({
                mode: 'onboarding',
                stepId: 'relay_select',
                relaySelection: { choiceId: 'customUrl', serverUrl: null, relayProfileId: null },
            }),
            wizardStepRegistry,
            { type: 'primary', cloudRelay },
        );

        expect(result).toEqual({
            nextStepId: 'connect_home',
            effects: [],
        });
    });

    it.each([
        { platform: 'desktop' as const, nextStepId: 'auth' as const },
        { platform: 'web' as const, nextStepId: 'welcome' as const },
        { platform: 'native' as const, nextStepId: 'welcome' as const },
    ])('resolves saved/custom relay selection with URL on $platform', ({ platform, nextStepId }) => {
        const result = resolveWizardAdvance(
            buildState({
                mode: 'onboarding',
                stepId: 'relay_select',
                platform,
                relaySelection: {
                    choiceId: 'customUrl',
                    serverUrl: 'https://saved-relay.example.test',
                    relayProfileId: 'saved-profile',
                },
            }),
            wizardStepRegistry,
            {
                type: 'primary',
                isDesktopShell: platform === 'desktop',
                activeServerMatchesSelectedRelay: false,
                cloudRelay,
            },
        );

        expect(result).toEqual({
            nextStepId,
            effects: [
                {
                    type: 'activateServerUrl',
                    serverUrl: 'https://saved-relay.example.test',
                    source: 'url',
                },
                {
                    type: 'setRelaySelection',
                    relaySelection: {
                        choiceId: 'customUrl',
                        serverUrl: 'https://saved-relay.example.test',
                        relayProfileId: 'saved-profile',
                        locked: false,
                    },
                },
            ],
        });
    });

    it('uses the registry fallback for ordinary onboarding advances', () => {
        const result = resolveWizardAdvance(
            buildState({ mode: 'onboarding', stepId: 'desktop_handoff', platform: 'web', relaySelection: { choiceId: 'thisComputer' } }),
            wizardStepRegistry,
            { type: 'primary', cloudRelay },
        );

        expect(result).toEqual({
            nextStepId: 'auth',
            effects: [],
        });
    });


});
