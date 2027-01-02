import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_ACTIONS_SETTINGS_V1} from '@happier-dev/protocol/account/settings/accountSettings';
import { setActionApprovalOverride, type ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { ASK_ME_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installNavigationCommonModuleMocks } from '@/components/ui/navigation/navigationTestHelpers';
import { applyActionSettingsTargetControlState, resolveActionSettingsTargetControlState } from './resolveActionSettingsControlState';
import { ActionSettingsTargetModeControl } from './ActionSettingsTargetModeControl';
import { listActionSettingsTargetDefinitions } from './actionSettingsTargetDefinitions';

installNavigationCommonModuleMocks();
afterEach(standardCleanup);

function ControlHarness(props: Readonly<{
    actionId: ActionId;
    targetId: 'agent' | 'cli' | 'contextual_ui';
    Control: typeof import('./ActionSettingsTargetModeControl').ActionSettingsTargetModeControl;
}>) {
    const [settings, setSettings] = React.useState(() => setActionApprovalOverride({
        settings: DEFAULT_ACTIONS_SETTINGS_V1,
        actionId: props.actionId,
        surface: props.targetId === 'contextual_ui' ? 'ui' : props.targetId,
        approvalRequired: false,
    }));
    return <props.Control
        testIDPrefix="confirmation"
        accessibilityLabel="Action availability"
        controlState={resolveActionSettingsTargetControlState({ settings, actionId: props.actionId, targetId: props.targetId })}
        onChange={(value) => setSettings((current) => applyActionSettingsTargetControlState({ settings: current, actionId: props.actionId, targetId: props.targetId, value }))}
    />;
}

describe('ActionSettingsTargetModeControl', () => {
    it('does not offer a Resource approval prompt that the read/watch boundary cannot create', async () => {
        const actionId = 'acme.preview/resources/status';
        const target = listActionSettingsTargetDefinitions({ surfaces: {}, placements: [], resource: true })[0]!;
        const state = resolveActionSettingsTargetControlState({ settings: DEFAULT_ACTIONS_SETTINGS_V1,
            actionId, targetId: 'foreign_session_html', target });
        const screen = await renderScreen(<ActionSettingsTargetModeControl testIDPrefix="resource" accessibilityLabel="Resource access"
            controlState={state} onChange={() => { throw new Error('Resource Ask must not be selectable'); }} />);
        expect(screen.findByTestId('resource:mode:ask_first')?.props.accessibilityState.disabled).toBe(true);
        expect(screen.findByTestId('resource:mode:off')?.props.accessibilityState.checked).toBe(true);
        expect(screen.findByTestId('resource:mode:allowed')?.props.accessibilityState.disabled).toBe(false);
    });
    it('shows a use-only value as its word, with no choices to press', async () => {
        const state = resolveActionSettingsTargetControlState({ settings: setActionApprovalOverride({
            settings: DEFAULT_ACTIONS_SETTINGS_V1, actionId: 'mcp.servers.signIn.start', surface: 'cli', approvalRequired: true,
        }), actionId: 'mcp.servers.signIn.start', targetId: 'cli' });
        const screen = await renderScreen(<ActionSettingsTargetModeControl testIDPrefix="shared" accessibilityLabel="Action availability"
            controlState={state} readOnly onChange={() => { throw new Error('A use-only value must not change'); }} />);
        expect(screen.findByTestId('shared:mode:value')).not.toBeNull();
        expect(screen.getTextContent()).toContain('settingsActions.modes.askFirst');
        for (const choice of ['off', 'ask_first', 'allowed', 'useDefault']) expect(screen.findByTestId(`shared:mode:${choice}`)).toBeNull();
    });
    it('offers Off, Ask first and Allowed, and returns an override to the inherited default', async () => {
        const screen = await renderScreen(<ControlHarness Control={ActionSettingsTargetModeControl} actionId="mcp.servers.signIn.start" targetId="agent" />);
        for (const choice of ['off', 'ask_first', 'allowed']) {
            expect(screen.findByTestId(`confirmation:mode:${choice}`)).not.toBeNull();
        }
        // The inherited default is a way the value is held, not a fourth choice.
        expect(screen.findByTestId('confirmation:mode:default')).toBeNull();
        expect(screen.findByTestId('confirmation:mode:allowed')?.props.accessibilityState.checked).toBe(true);
        await screen.pressByTestIdAsync('confirmation:mode:ask_first');
        expect(screen.findByTestId('confirmation:mode:ask_first')?.props.accessibilityState.checked).toBe(true);
        // An Agent's Ask is the person's own choice, also where Ask is the default. "Use default" takes it back.
        await screen.pressByTestIdAsync('confirmation:mode:useDefault');
        expect(screen.findByTestId('confirmation:mode:useDefault')).toBeNull();
        const inherited = ['ask_first', 'allowed'].map((id) => screen.findByTestId(`confirmation:mode:${id}`)).find((node) => node?.props.accessibilityState.checked);
        expect(inherited?.props.accessibilityLabel).toContain('capabilities.detail.inheritedValue');
    });

    it('distinguishes the default for a Session agent’s private save from an explicit Ask first', async () => {
        const screen = await renderScreen(<ControlHarness Control={ActionSettingsTargetModeControl}
            actionId="artifact.publish_from_file" targetId="agent" />);
        await screen.pressByTestIdAsync('confirmation:mode:default');
        expect(screen.findByTestId('confirmation:mode:default')?.props.accessibilityState.checked).toBe(true);
        await screen.pressByTestIdAsync('confirmation:mode:ask_first');
        expect(screen.findByTestId('confirmation:mode:ask_first')?.props.accessibilityState.checked).toBe(true);
    });

    it('lets a saved Session agent Allowed answer personal Ask me and restores the question on Use default', async () => {
        const actionId = 'session.title.set';
        const targetId = 'agent';
        let saved = DEFAULT_ACTIONS_SETTINGS_V1;
        function TitleControl() {
            const [settings, setSettings] = React.useState(saved);
            return <ActionSettingsTargetModeControl testIDPrefix="title" accessibilityLabel="Session title"
                controlState={resolveActionSettingsTargetControlState({ settings, actionId, targetId })}
                onChange={(value) => {
                    saved = applyActionSettingsTargetControlState({ settings, actionId, targetId, value });
                    setSettings(saved);
                }}
            />;
        }
        const asks = (approvalProfileTeamOrGroupDerived = false) => resolveActionApprovalRouting({
            actionId, spec: getActionSpec(actionId), settings: saved,
            input: { sessionId: 'session', title: 'Release notes' },
            context: { surface: 'agent', authority: 'account_automation',
                approvalProfileId: ASK_ME_APPROVAL_PROFILE_ID, approvalProfileTeamOrGroupDerived },
        }).required;
        const screen = await renderScreen(<TitleControl />);
        expect(asks()).toBe(true);
        await screen.pressByTestIdAsync('title:mode:allowed');
        expect(asks(true)).toBe(true);
        expect(asks()).toBe(false);
        await screen.pressByTestIdAsync('title:mode:useDefault');
        expect(asks()).toBe(true);
        expect(screen.findByTestId('title:mode:useDefault')).toBeNull();
    });

    it('chooses what the inherited default resolves to and says once that it is the default', async () => {
        const { DEFAULT_ACTIONS_SETTINGS_V1: settings} = await import('@happier-dev/protocol/account/settings/accountSettings');
        const controlState = resolveActionSettingsTargetControlState({ settings, actionId: 'machines.storage.trash.move', targetId: 'agent' });
        const screen = await renderScreen(<ActionSettingsTargetModeControl
            testIDPrefix="confirmation"
            accessibilityLabel="Action availability"
            controlState={controlState}
            onChange={() => {}}
        />);
        expect(screen.findByTestId('confirmation:mode:default')).toBeNull();
        expect(screen.findByTestId('confirmation:mode:useDefault')).toBeNull();
        const effective = controlState.kind === 'approval' && controlState.approvalRequiredByPolicy ? 'ask_first' : 'allowed';
        const chosen = screen.findByTestId(`confirmation:mode:${effective}`);
        expect(chosen?.props.accessibilityState.checked).toBe(true);
        expect(chosen?.props.accessibilityLabel).toContain('capabilities.detail.inheritedValue');
        // "Ask first" is said once: no segment repeats another segment's words.
        expect(screen.getTextContent()).not.toMatch(/common\.default/);
    });

    it.each(['machines.resources.policy.set', 'machines.storage.trash.move'] as const)(
        'keeps the user waiver available for resource Action %s',
        async (actionId) => {
            const screen = await renderScreen(<ControlHarness Control={ActionSettingsTargetModeControl} actionId={actionId} targetId="agent" />);
            expect(screen.findByTestId('confirmation:mode:allowed')?.props.accessibilityState.checked).toBe(true);
            expect(screen.findByTestId('confirmation:mode:useDefault')).not.toBeNull();
        },
    );

    describe('Voice, when it may answer requests', () => {
        function VoiceHarness(props: Readonly<{ actionId: ActionId; canApprove?: boolean; onSettings?: (settings: ActionsSettingsV1) => void }>) {
            const [settings, setSettings] = React.useState<ActionsSettingsV1>(DEFAULT_ACTIONS_SETTINGS_V1);
            const params = { actionId: props.actionId, targetId: 'voice' as const, voiceCanApproveRequests: props.canApprove !== false };
            return <ActionSettingsTargetModeControl testIDPrefix="voice" accessibilityLabel="Voice"
                controlState={resolveActionSettingsTargetControlState({ settings, ...params })}
                onChange={(value) => {
                    const next = applyActionSettingsTargetControlState({ settings, ...params, value });
                    setSettings(next);
                    props.onSettings?.(next);
                }} />;
        }
        const checked = (screen: Awaited<ReturnType<typeof renderScreen>>) => ['off', 'default', 'ask_first', 'allowed']
            .filter(id => screen.findByTestId(`voice:mode:${id}`)?.props.accessibilityState.checked);

        it('says that a commit is read back by default, and stores Ask first when the person picks it', async () => {
            let saved: ActionsSettingsV1 = DEFAULT_ACTIONS_SETTINGS_V1;
            const screen = await renderScreen(<VoiceHarness actionId="scm.commit.create" onSettings={next => { saved = next; }} />);
            expect(checked(screen)).toEqual(['default']);
            await screen.pressByTestIdAsync('voice:mode:ask_first');
            expect(checked(screen)).toEqual(['ask_first']);
            expect(saved.actions['scm.commit.create']?.approvalRequiredSurfaces).toEqual(['voice']);
            await screen.pressByTestIdAsync('voice:mode:default');
            expect(checked(screen)).toEqual(['default']);
            expect(saved.actions['scm.commit.create']?.approvalRequiredSurfaces ?? []).toEqual([]);
        });

        it('says that a harmless Action that asks by default runs when the person asks, and still stores Ask first', async () => {
            const screen = await renderScreen(<VoiceHarness actionId="links.openExternal" />);
            expect(checked(screen)).toEqual(['allowed']);
            await screen.pressByTestIdAsync('voice:mode:ask_first');
            expect(checked(screen)).toEqual(['ask_first']);
            expect(screen.findByTestId('voice:mode:useDefault')).not.toBeNull();
        });

        it('keeps saying Ask first when Voice may not answer requests', async () => {
            const screen = await renderScreen(<VoiceHarness actionId="scm.commit.create" canApprove={false} />);
            expect(checked(screen)).toEqual(['ask_first']);
            expect(screen.findByTestId('voice:mode:default')).toBeNull();
        });
    });
});
