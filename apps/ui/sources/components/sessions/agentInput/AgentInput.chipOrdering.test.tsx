import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
// The static storage graph reaches the Socket.IO transport; register its external boundary before any import.
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import type { ReactTestRendererJSON } from 'react-test-renderer';
import type { ActionListItem } from '@/components/ui/lists/ActionListSection';
import { renderScreen as renderPanelScreen } from '@/dev/testkit';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import { installAgentInputCommonModuleMocks } from './agentInputTestHelpers';

installAgentInputCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeNativeMock({ platformOS: 'ios' });
    },
});
const runtime = installSessionPaneRuntimeTestHarness();
const { storage } = await import('@/sync/domains/state/storageStore');
beforeEach(() => {
    storage.setState({ settings: { ...storage.getState().settings,
        agentInputEnterToSend: true, agentInputActionBarLayout: 'wrap', agentInputChipDensity: 'labels',
        sessionPermissionModeApplyTiming: 'immediate' } });
});
async function renderScreen(element: React.ReactElement) {
    return renderPanelScreen(element, { wrapper: runtime.Wrapper });
}
function flattenJson(
    node: ReactTestRendererJSON | ReactTestRendererJSON[] | string | number | null,
    out: ReactTestRendererJSON[] = [],
): ReactTestRendererJSON[] {
    if (node === null || typeof node === 'string' || typeof node === 'number') return out;
    if (Array.isArray(node)) {
        for (const entry of node) flattenJson(entry, out);
    } else {
        out.push(node);
        for (const child of node.children ?? []) flattenJson(child, out);
    }
    return out;
}

describe('AgentInput (chip ordering)', () => {
    it('reads setup on the first rail as engine, then permission, then mode', async () => {
        const { AgentInput } = await import('./AgentInput');

        const tree = (await renderScreen(React.createElement(AgentInput, {
                    value: '',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    onPermissionClick: () => {},
                    agentType: 'codex',
                    onAgentClick: () => {},
                    onAcpSessionModeChange: () => {},
                    acpSessionModeOptionsOverride: [{ id: 'plan', name: 'Plan' }],
                }))).tree;

        const allNodes = flattenJson(tree.toJSON());
        const pressables = allNodes.filter((n) => n.type === 'Pressable');

        const permissionIndex = pressables.findIndex((n) => n.props?.testID === 'agent-input-permission-chip');
        const agentIndex = pressables.findIndex((n) => n.props?.testID === 'agent-input-agent-chip');
        const modeIndex = pressables.findIndex((n) => n.props?.testID === 'agent-input-session-mode-chip');

        expect(permissionIndex).toBeGreaterThanOrEqual(0);
        expect(agentIndex).toBeGreaterThanOrEqual(0);
        expect(modeIndex).toBeGreaterThanOrEqual(0);
        // Rail order (owner, 2026-10-12): engine/model, permission, mode (`agentInputControlRegistry`).
        expect(agentIndex).toBeLessThan(permissionIndex);
        expect(permissionIndex).toBeLessThan(modeIndex);
    }, 90_000);

    it('uses the Code glyph when Start as has no selected-item glyph', async () => {
        const { AgentInput } = await import('./AgentInput');
        const { Icon } = await import('@/components/ui/icons/Icon');
        const screen = await renderScreen(<AgentInput value="" placeholder="Message"
            onChangeText={() => {}} onSend={() => {}} autocompleteKinds={[]}
            autocompleteSuggestions={async () => []}
            profileSelectionLabel="Code" onProfileClick={() => {}} />);
        const chip = screen.findByTestId('agent-input-profile-chip');
        expect(chip?.findByType(Icon).props.name).toBe('code');
    }, 90_000);

    it('stands in ink only where the person chose something for this start', async () => {
        const { AgentInput } = await import('./AgentInput');
        const { Icon } = await import('@/components/ui/icons/Icon');
        const iconColors = async (chosen: boolean) => {
            const screen = await renderScreen(<AgentInput value="" placeholder="Message"
                onChangeText={() => {}} onSend={() => {}} autocompleteKinds={[]} autocompleteSuggestions={async () => []}
                profileSelectionLabel="Code" onProfileClick={() => {}} machineName="Mac" onMachineClick={() => {}}
                agentType="opencode" permissionMode="read-only" onPermissionClick={() => {}} onPermissionModeChange={() => {}}
                onAcpSessionModeChange={() => {}} acpSessionModeSelectedIdOverride={chosen ? 'plan' : null}
                acpSessionModeOptionsOverride={[{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }]}
                chosenForStart={{ startAs: chosen, agent: chosen, permission: chosen, machine: chosen }} />);
            return Object.fromEntries(['profile', 'permission', 'session-mode', 'machine'].map(id =>
                [id, screen.findByTestId(`agent-input-${id}-chip`)?.findByType(Icon).props.color]));
        };
        const { lightTheme } = await import('@/theme');
        const all = (color: string) => ({ profile: color, permission: color, 'session-mode': color, machine: color });
        expect(await iconColors(false)).toEqual(all(lightTheme.colors.composer.chipTint));
        expect(await iconColors(true)).toEqual(all(lightTheme.colors.text.primary));
    }, 90_000);

    it('names a hand-picked permission mode, and on a phone the session mode, only to a screen reader', async () => {
        const { Dimensions } = await import('react-native');
        const { AgentInput } = await import('./AgentInput');
        const { Icon } = await import('@/components/ui/icons/Icon');
        const window = vi.spyOn(Dimensions, 'get');
        const chipsAt = async (width: number, level?: 'own', agentType = 'opencode') => {
            window.mockReturnValue({ width, height: 844, scale: 1, fontScale: 1 });
            const screen = await renderScreen(<AgentInput value="" placeholder="Message"
                onChangeText={() => {}} onSend={() => {}} autocompleteKinds={[]} autocompleteSuggestions={async () => []}
                agentType={agentType} permissionMode={level ? 'default' : 'read-only'} onPermissionModeChange={() => {}}
                approvalInvolvement={level ? { value: level, refusal: null, onChange: () => {} } : undefined}
                onAcpSessionModeChange={() => {}} acpSessionModeSelectedIdOverride="plan"
                acpSessionModeOptionsOverride={[{ id: 'build', name: 'Build' }, { id: 'plan', name: 'Plan' }]} />);
            const read = (id: string) => {
                const chip = screen.findByTestId(id)!;
                return { name: chip.props.accessibilityLabel, icon: chip.findByType(Icon).props.name,
                    drawn: chip.findAll(node => typeof node.type === 'string' && typeof node.children[0] === 'string').map(node => node.children[0]) };
            };
            return { permission: read('agent-input-permission-chip'), mode: read('agent-input-session-mode-chip') };
        };
        try {
            const desktop = await chipsAt(1440);
            expect(desktop.permission).toMatchObject({ name: expect.stringMatching(/readOnly/i), icon: 'shield-check', drawn: [] });
            expect(desktop.mode).toEqual({ name: 'Plan', icon: 'rocket-launch', drawn: ['Plan'] });
            const phone = await chipsAt(390);
            expect(phone.permission.drawn).toEqual([]);
            expect(phone.mode).toEqual({ name: 'Plan', icon: 'rocket-launch', drawn: [] });
            // An Agent the person added themselves has no wording of its own, so the shared name is heard.
            expect((await chipsAt(1440, undefined, 'registry-f6f3c5c8f04a-goose')).permission)
                .toMatchObject({ name: expect.stringMatching(/readOnly/i), drawn: [] });
            // A level other than the usual keeps its name where there is room for it.
            expect((await chipsAt(1440, 'own')).permission.drawn).toEqual(['leveledSettings.involvement.own']);
        } finally {
            window.mockRestore();
        }
    }, 90_000);

    it('keeps machine on the secondary wrap row before path/resume, with the trailing cluster read last', async () => {
        const { AgentInput } = await import('./AgentInput');

        const tree = (await renderScreen(React.createElement(AgentInput, {
                    value: '',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    onMachineClick: () => {},
                    machineName: 'Local dev machine',
                    onPathClick: () => {},
                    currentPath: '/workspace/app',
                    onResumeClick: () => {},
                    resumeSessionId: 'session-1',
                }))).tree;

        const allNodes = flattenJson(tree.toJSON());
        const sendIndex = allNodes.findIndex((node) => node.props?.testID === 'new-session-composer-send');
        const wrapRowIndex = allNodes.findIndex((node) => node.props?.testID === 'agentInput-pathResumeRow');
        const machineIndex = allNodes.findIndex((node) => node.props?.testID === 'agent-input-machine-chip');
        const pathIndex = allNodes.findIndex((node) => node.props?.testID === 'agent-input-path-chip');

        // Machine belongs to the wrapped second row, ahead of path and resume.
        expect(wrapRowIndex).toBeGreaterThanOrEqual(0);
        expect(machineIndex).toBeGreaterThan(wrapRowIndex);
        expect(pathIndex).toBeGreaterThan(machineIndex);
        // The trailing cluster is the chip column's sibling and stands beside
        // *both* rows, so it reads after the whole column rather than splitting
        // it — the same order the eye takes: options first, then the action.
        expect(sendIndex).toBeGreaterThan(pathIndex);
    }, 90_000);

    it('keeps recipient ahead of delivery in the primary wrap row', async () => {
        const { AgentInput } = await import('./AgentInput');

        const tree = (await renderScreen(React.createElement(AgentInput, {
                    value: '',
                    placeholder: 'placeholder',
                    onChangeText: () => {},
                    onSend: () => {},
                    autocompleteKinds: [],
                    autocompleteSuggestions: async () => [],
                    onPermissionClick: () => {},
                    extraActionChips: [
                        {
                            key: 'participants-recipient',
                            controlId: 'recipient',
                            placement: { id: 'recipient:participants-recipient', title: 'Recipient', defaultPlacement: 'pinned' },
                            collapsedOptionsPopover: {
                                title: 'session.participants.sendToTitle',
                                options: [{ id: 'lead', label: 'Lead' }],
                                selectedOptionId: 'lead',
                                onSelect: () => {},
                            },
                            render: () => React.createElement('Pressable', { testID: 'agent-input-recipient-chip' }),
                        },
                        {
                            key: 'execution-run-delivery',
                            controlId: 'delivery',
                            placement: { id: 'delivery:execution-run-delivery', title: 'Delivery', defaultPlacement: 'pinned' },
                            collapsedOptionsPopover: {
                                title: 'runs.delivery.title',
                                options: [{ id: 'interrupt', label: 'Interrupt' }],
                                selectedOptionId: 'interrupt',
                                onSelect: () => {},
                            },
                            render: () => React.createElement('Pressable', { testID: 'agent-input-delivery-chip' }),
                        },
                    ],
                }))).tree;

        const allNodes = flattenJson(tree.toJSON());
        const permissionIndex = allNodes.findIndex((node) => node.props?.testID === 'agent-input-permission-chip');
        const recipientIndex = allNodes.findIndex((node) => node.props?.testID === 'agent-input-recipient-chip');
        const deliveryIndex = allNodes.findIndex((node) => node.props?.testID === 'agent-input-delivery-chip');

        expect(permissionIndex).toBeGreaterThanOrEqual(0);
        expect(recipientIndex).toBeGreaterThan(permissionIndex);
        expect(deliveryIndex).toBeGreaterThan(recipientIndex);
    }, 90_000);

    it('does not rebuild the control rows or action menu when only the composer text changes', async () => {
        const { AgentInput } = await import('./AgentInput');
        const renderRecipientChip = vi.fn(() => React.createElement('Pressable', { testID: 'agent-input-recipient-chip' }));
        const buildRecipientMenuAction = vi.fn((): readonly ActionListItem[] => [{ id: 'recipient-options', label: 'Recipients', onPress: () => {} }]);
        const stableProps = {
            placeholder: 'placeholder',
            onChangeText: () => {},
            onSend: () => {},
            autocompleteKinds: [],
            autocompleteSuggestions: async () => [],
            onPermissionClick: () => {},
            agentType: 'codex' as const,
            // A writable Session also offers the reset-start send chip, whose press sends the live text.
            sessionId: 'session-typing',
            sessionAddress: { sessionId: 'session-typing', serverId: 'home' },
            resetStartEnabled: true,
            extraActionChips: [{
                key: 'participants-recipient',
                controlId: 'recipient' as const,
                placement: { id: 'recipient:participants-recipient', title: 'Recipient', defaultPlacement: 'pinned' as const },
                render: renderRecipientChip,
            }, {
                key: 'recipient-options', controlId: 'shortcuts' as const,
                placement: { id: 'shortcuts:recipient-options', title: 'Recipients', defaultPlacement: 'overflow' as const },
                render: () => null,
                collapsedAction: buildRecipientMenuAction,
            }],
        };
        const screen = await renderScreen(React.createElement(AgentInput, { ...stableProps, value: '' }));
        await screen.pressByTestIdAsync('agent-input-action-menu-button');
        expect(renderRecipientChip).toHaveBeenCalled();
        expect(buildRecipientMenuAction).toHaveBeenCalled();
        renderRecipientChip.mockClear();
        buildRecipientMenuAction.mockClear();

        await screen.update(React.createElement(AgentInput, { ...stableProps, value: 'h' }));
        await screen.update(React.createElement(AgentInput, { ...stableProps, value: 'he' }));

        expect(renderRecipientChip).not.toHaveBeenCalled();
        expect(buildRecipientMenuAction).not.toHaveBeenCalled();
    }, 90_000);

    it('keeps a chip\'s panel on the same anchor when the chips are made anew', async () => {
        const { AgentInput } = await import('./AgentInput');
        const anchors: unknown[] = [];
        // A form makes its chips again with every answer (the Workflow start form does).
        const input = (label: string) => <AgentInput value="" placeholder="Message" onChangeText={() => {}} onSend={() => {}}
            autocompleteKinds={[]} autocompleteSuggestions={async () => []} agentType="codex"
            extraActionChips={[{ key: 'inputs', controlId: 'workflowInputs',
                placement: { id: 'workflowInputs:inputs', title: 'Inputs', defaultPlacement: 'pinned' },
                render: ({ chipAnchorRef }) => { anchors.push(chipAnchorRef); return React.createElement('Pressable', { ref: chipAnchorRef, testID: 'inputs', accessibilityLabel: label }); } }]} />;
        const screen = await renderScreen(input('Inputs'));
        const first = anchors.at(-1);
        expect(first).toBeDefined();
        anchors.length = 0;
        await screen.update(input('Inputs, 1 chosen'));
        expect(anchors.length).toBeGreaterThan(0);
        expect(anchors.every(anchor => anchor === first)).toBe(true);
    }, 90_000);

});
