import * as React from 'react';
import { createNewSessionPromptStore } from '@/components/sessions/new/hooks/screenModel/newSessionPromptStore';
import { View } from 'react-native';
import { describe, expect, it, vi } from 'vitest';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';

import { renderHook, renderScreen } from '@/dev/testkit';
import { createMachineActionChip } from '@/components/sessions/agentInput/definitions/createMachineActionChip';

import type { NewSessionSimplePanelProps } from '../components/NewSessionSimplePanel';
import { useNewSessionSimplePanelProps } from './useNewSessionSimplePanelProps';
import { useNewSessionScreenSimplePanelProps } from './screenModel/useNewSessionScreenSimplePanelProps';

function createPanelProps(
    overrides: Partial<NewSessionSimplePanelProps> = {},
): NewSessionSimplePanelProps {
    const popoverBoundaryRef = React.createRef<View>() as React.RefObject<View>;
    return {
        popoverBoundaryRef,
        headerHeight: 0,
        safeAreaTop: 0,
        safeAreaBottom: 0,
        newSessionTopPadding: 0,
        newSessionSidePadding: 0,
        newSessionBottomPadding: 0,
        containerStyle: {},
        promptStore: createNewSessionPromptStore(''),
        setSessionPrompt: vi.fn(),
        handleCreateSession: vi.fn(),
        canCreate: true,
        isCreating: false,
        emptyAutocompleteKinds: [],
        emptyAutocompleteSuggestions: async () => [],
        agentType: 'codex',
        handleAgentClick: vi.fn(),
        permissionMode: 'default',
        handlePermissionModeChange: vi.fn(),
        modelMode: 'default',
        setModelMode: vi.fn(),
        modelOptions: [],
        connectionStatus: undefined,
        machineName: 'Machine',
        selectedPath: '/repo',
        showResumePicker: false,
        resumeSessionId: null,
        isResumeSupportChecking: false,
        useProfiles: false,
        selectedProfileId: null,
        ...overrides,
    };
}

describe('useNewSessionSimplePanelProps', () => {
    it('gives the docked composer a Create intent while Session launch is unavailable', async () => {
        const panel = createPanelProps({ canCreate: false });
        const automationSubmit = { label: 'Create automation', disabled: false, pending: false, submit: async () => {} };
        const hook = await renderHook(useNewSessionSimplePanelProps, { initialProps: panel });

        await hook.rerender({ ...panel, automationSubmit });
        expect(hook.getCurrent().automationSubmit).toBe(automationSubmit);

        await hook.rerender(panel);
        expect(hook.getCurrent().automationSubmit).toBeUndefined();
        await hook.unmount();
    });

    it('preserves the Temporary Computer target across the memoized panel model', async () => {
        const hook = await renderHook((props: NewSessionSimplePanelProps) => useNewSessionSimplePanelProps(props), {
            initialProps: createPanelProps({ selectedMachineId: 'stale-machine', isTemporaryComputer: true }),
        });

        expect(hook.getCurrent().isTemporaryComputer).toBe(true);

        await hook.rerender(createPanelProps({ selectedMachineId: 'stale-machine', isTemporaryComputer: false }));
        expect(hook.getCurrent().isTemporaryComputer).toBe(false);
        await hook.unmount();
    });

    it('qualifies a restored exact destination with its Home and independently readable Pool', async () => {
        const panel = createPanelProps({ selectedMachineId: 'machine-1' });
        const poolId = '00000000-0000-4000-8000-000000000001';
        const destination = {
            selectionOrigin: { kind: 'machine_pool' as const, poolId },
            machineGroups: [
                { serverId: 'home-a', serverName: 'Work Home' },
                { serverId: 'home-b', serverName: 'Personal Home' },
            ],
            poolGroups: [{ serverId: 'home-a', pools: [{ pool: { id: poolId, name: 'Development' } }] }],
        };
        const params = {
            layout: panel,
            creation: panel,
            agent: { ...panel, selectedBackendTargetKey: 'codex' },
            model: { ...panel, modelOptionsProbeState: { phase: 'idle' as const, onRefresh: () => {} } },
            acp: {
                ...panel,
                acpSessionModeProbeState: { phase: 'idle' as const, onRefresh: () => {} },
                acpConfigOptionsProbeState: { phase: 'idle' as const, onRefresh: () => {} },
            },
            machineAndResume: { ...panel, selectedMachine: { id: 'machine-1', metadata: { displayName: 'Mac Studio development rack' } }, destination },
            profile: panel,
            targetServerId: 'home-a',
            attachmentFlowId: undefined,
        };
        const hook = await renderHook((input: typeof params) => useNewSessionScreenSimplePanelProps(input), { initialProps: params });
        expect(hook.getCurrent().machineName).toContain('Mac Studio development rack');
        expect(hook.getCurrent().machineName).toContain('Work Home');
        expect(hook.getCurrent().machineName).toContain('Development');
        expect(hook.getCurrent().machineName).not.toContain('Personal Home');
        expect(hook.getCurrent().machineName?.endsWith('Mac Studio development rack')).toBe(true);
        const chip = await renderScreen(<>{createMachineActionChip({
            anchorRef: React.createRef<View>(),
            machineName: hook.getCurrent().machineName,
            tint: 'black',
            showLabel: true,
            chipStyle: () => ({}),
            textStyle: {},
            onPress: () => {},
        })}</>);
        expect(chip.findByTestId('agent-input-machine-chip')?.props.accessibilityLabel).toBe(hook.getCurrent().machineName);

        await hook.rerender({
            ...params,
            targetServerId: 'home-b',
        });
        expect(hook.getCurrent().machineName).toContain('Mac Studio development rack');
        expect(hook.getCurrent().machineName).toContain('Personal Home');
        expect(hook.getCurrent().machineName).not.toContain('Work Home');
        expect(hook.getCurrent().machineName).not.toContain('Development');

        await hook.rerender({
            ...params,
            machineAndResume: {
                ...params.machineAndResume,
                destination: { ...destination, poolGroups: [] },
            },
        });
        expect(hook.getCurrent().machineName).toContain('Mac Studio development rack');
        expect(hook.getCurrent().machineName).toContain('Work Home');
        expect(hook.getCurrent().machineName).not.toContain('Development');
        await hook.unmount();
    });

    it('with no machine yet, asks where to run and leaves out the folder chip until a machine exists (58d AF1)', async () => {
        const pathPopover = { renderContent: () => null };
        const panel = createPanelProps({ selectedMachineId: null, pathPopover });
        const params = (hasMachine: boolean | null) => ({
            layout: panel,
            creation: panel,
            agent: { ...panel, selectedBackendTargetKey: 'codex' },
            model: { ...panel, modelOptionsProbeState: { phase: 'idle' as const, onRefresh: () => {} } },
            acp: {
                ...panel,
                acpSessionModeProbeState: { phase: 'idle' as const, onRefresh: () => {} },
                acpConfigOptionsProbeState: { phase: 'idle' as const, onRefresh: () => {} },
            },
            machineAndResume: { ...panel, selectedMachine: null, hasMachine },
            profile: panel,
            targetServerId: 'home-a',
            attachmentFlowId: undefined,
        });
        const hook = await renderHook((input: ReturnType<typeof params>) => useNewSessionScreenSimplePanelProps(input), { initialProps: params(false) });
        // `null` is the machine chip's "no machine yet" state ("Run on…"); no folder exists to choose.
        expect(hook.getCurrent().machineName).toBeNull();
        expect(hook.getCurrent().pathPopover).toBeUndefined();
        // An unknown machine list never hides the folder chip or claims there is no machine.
        await hook.rerender(params(null));
        expect(hook.getCurrent().machineName).toBeUndefined();
        expect(hook.getCurrent().pathPopover).toBeDefined();
        await hook.rerender(params(true));
        expect(hook.getCurrent().pathPopover).toBeDefined();
        await hook.unmount();
    });

    it('preserves the route-owned bottom-anchor decision across the memoized panel model', async () => {
        const hook = await renderHook((props: NewSessionSimplePanelProps) => useNewSessionSimplePanelProps(props), {
            initialProps: createPanelProps({ shouldBottomAnchor: true }),
        });

        expect(hook.getCurrent().shouldBottomAnchor).toBe(true);

        await hook.rerender(createPanelProps({ shouldBottomAnchor: false }));

        expect(hook.getCurrent().shouldBottomAnchor).toBe(false);

        await hook.unmount();
    });

    it('preserves launch status badge props across the memoized panel model', async () => {
        const statusBadges = [{
            key: 'new-session-launch-starting',
            label: 'newSession.startingSession',
            tone: 'active' as const,
        }];

        const hook = await renderHook((props: NewSessionSimplePanelProps) => useNewSessionSimplePanelProps(props), {
            initialProps: createPanelProps({ statusBadges }),
        });

        expect(hook.getCurrent().statusBadges).toBe(statusBadges);

        await hook.unmount();
    });

    it('preserves route-owned composer notice, footnote and trailing actions', async () => {
        const composerTopContent = React.createElement('ComposerNotice');
        const composerBottomContent = React.createElement('ComposerFootnote');
        const statusTrailingActions = React.createElement('StatusActions');
        const hook = await renderHook((props: NewSessionSimplePanelProps) => useNewSessionSimplePanelProps(props), {
            initialProps: createPanelProps({ composerTopContent, composerBottomContent, statusTrailingActions }),
        });

        expect(hook.getCurrent().composerTopContent).toBe(composerTopContent);
        expect(hook.getCurrent().composerBottomContent).toBe(composerBottomContent);
        expect(hook.getCurrent().statusTrailingActions).toBe(statusTrailingActions);

        await hook.unmount();
    });

    it('preserves the typed Provider launch refusal and updates its recovery callback', async () => {
        const providerLaunchError = createProviderErrorV1('provider_not_enabled_on_machine', {
            connectionId: 'pc_provider',
            machineId: 'machine-1',
        });
        const firstRetry = vi.fn();
        const secondRetry = vi.fn();
        const hook = await renderHook((props: NewSessionSimplePanelProps) => useNewSessionSimplePanelProps(props), {
            initialProps: createPanelProps({ providerLaunchError, retryProviderLaunch: firstRetry }),
        });

        expect(hook.getCurrent().providerLaunchError).toBe(providerLaunchError);
        expect(hook.getCurrent().retryProviderLaunch).toBe(firstRetry);

        await hook.rerender(createPanelProps({ providerLaunchError, retryProviderLaunch: secondRetry }));

        expect(hook.getCurrent().providerLaunchError).toBe(providerLaunchError);
        expect(hook.getCurrent().retryProviderLaunch).toBe(secondRetry);
        await hook.unmount();
    });

    it('keeps every field of a shared popover config: size, header and the latest close handler', async () => {
        const firstClose = vi.fn();
        const secondClose = vi.fn();
        const machinePopover = (onRequestClose: () => void) => ({
            renderContent: () => null,
            maxHeightCap: 560,
            header: { title: 'Machine', description: 'Where it runs' },
            onRequestClose,
        });
        const hook = await renderHook((props: NewSessionSimplePanelProps) => useNewSessionSimplePanelProps(props), {
            initialProps: createPanelProps({ machinePopover: machinePopover(firstClose) }),
        });
        await hook.rerender(createPanelProps({ machinePopover: machinePopover(secondClose) }));

        const stable = hook.getCurrent().machinePopover;
        expect(stable?.maxHeightCap).toBe(560);
        expect(stable?.header).toEqual({ title: 'Machine', description: 'Where it runs' });
        stable?.onRequestClose?.();
        expect(firstClose).not.toHaveBeenCalled();
        expect(secondClose).toHaveBeenCalledTimes(1);
        await hook.unmount();
    });

    it('keeps shared popover configs stable while calling the latest render content', async () => {
        const firstMachineContent = React.createElement('MachineContent', { value: 'first' });
        const secondMachineContent = React.createElement('MachineContent', { value: 'second' });
        const firstRenderMachineContent = vi.fn(() => firstMachineContent);
        const secondRenderMachineContent = vi.fn(() => secondMachineContent);
        const firstResumeContent = React.createElement('ResumeContent', { value: 'first' });
        const secondResumeContent = React.createElement('ResumeContent', { value: 'second' });
        const firstRenderResumeContent = vi.fn(() => firstResumeContent);
        const secondRenderResumeContent = vi.fn(() => secondResumeContent);
        const firstProfileContent = React.createElement('ProfileContent', { value: 'first' });
        const secondProfileContent = React.createElement('ProfileContent', { value: 'second' });
        const firstRenderProfileContent = vi.fn(() => firstProfileContent);
        const secondRenderProfileContent = vi.fn(() => secondProfileContent);
        const firstPathContent = React.createElement('PathContent', { value: 'first' });
        const secondPathContent = React.createElement('PathContent', { value: 'second' });
        const firstRenderPathContent = vi.fn(() => firstPathContent);
        const secondRenderPathContent = vi.fn(() => secondPathContent);

        const hook = await renderHook((props: NewSessionSimplePanelProps) => useNewSessionSimplePanelProps(props), {
            initialProps: createPanelProps({
                machinePopover: {
                    renderContent: firstRenderMachineContent,
                    maxHeightCap: 560,
                    maxWidthCap: 560,
                    scrollEnabled: false,
                    keyboardShouldPersistTaps: 'handled',
                },
                resumePopover: {
                    renderContent: firstRenderResumeContent,
                    maxHeightCap: 460,
                    maxWidthCap: 460,
                },
                profilePopover: {
                    renderContent: firstRenderProfileContent,
                    maxHeightCap: 560,
                    maxWidthCap: 560,
                },
                pathPopover: {
                    renderContent: firstRenderPathContent,
                    maxHeightCap: 560,
                    maxWidthCap: 560,
                    scrollEnabled: false,
                    keyboardShouldPersistTaps: 'handled',
                },
            }),
        });
        const firstMachinePopover = hook.getCurrent().machinePopover;
        const firstResumePopover = hook.getCurrent().resumePopover;
        const firstProfilePopover = hook.getCurrent().profilePopover;
        const firstPathPopover = hook.getCurrent().pathPopover;

        await hook.rerender(createPanelProps({
            machinePopover: {
                renderContent: secondRenderMachineContent,
                maxHeightCap: 560,
                maxWidthCap: 560,
                scrollEnabled: false,
                keyboardShouldPersistTaps: 'handled',
            },
            resumePopover: {
                renderContent: secondRenderResumeContent,
                maxHeightCap: 460,
                maxWidthCap: 460,
            },
            profilePopover: {
                renderContent: secondRenderProfileContent,
                maxHeightCap: 560,
                maxWidthCap: 560,
            },
            pathPopover: {
                renderContent: secondRenderPathContent,
                maxHeightCap: 560,
                maxWidthCap: 560,
                scrollEnabled: false,
                keyboardShouldPersistTaps: 'handled',
            },
        }));

        expect(hook.getCurrent().machinePopover).toBe(firstMachinePopover);
        expect(hook.getCurrent().resumePopover).toBe(firstResumePopover);
        expect(hook.getCurrent().profilePopover).toBe(firstProfilePopover);
        expect(hook.getCurrent().pathPopover).toBe(firstPathPopover);

        const renderMachineContent = hook.getCurrent().machinePopover?.renderContent;
        const renderResumeContent = hook.getCurrent().resumePopover?.renderContent;
        const renderProfileContent = hook.getCurrent().profilePopover?.renderContent;
        const renderPathContent = hook.getCurrent().pathPopover?.renderContent;
        expect(typeof renderMachineContent).toBe('function');
        expect(typeof renderResumeContent).toBe('function');
        expect(typeof renderProfileContent).toBe('function');
        expect(typeof renderPathContent).toBe('function');
        expect(typeof renderMachineContent === 'function' ? renderMachineContent({ requestClose: vi.fn(), maxHeight: 320 }) : renderMachineContent)
            .toBe(secondMachineContent);
        expect(typeof renderResumeContent === 'function' ? renderResumeContent({ requestClose: vi.fn(), maxHeight: 320 }) : renderResumeContent)
            .toBe(secondResumeContent);
        expect(typeof renderProfileContent === 'function' ? renderProfileContent({ requestClose: vi.fn(), maxHeight: 320 }) : renderProfileContent)
            .toBe(secondProfileContent);
        expect(typeof renderPathContent === 'function' ? renderPathContent({ requestClose: vi.fn(), maxHeight: 320 }) : renderPathContent)
            .toBe(secondPathContent);
        expect(firstRenderMachineContent).not.toHaveBeenCalled();
        expect(secondRenderMachineContent).toHaveBeenCalledTimes(1);
        expect(firstRenderResumeContent).not.toHaveBeenCalled();
        expect(secondRenderResumeContent).toHaveBeenCalledTimes(1);
        expect(firstRenderProfileContent).not.toHaveBeenCalled();
        expect(secondRenderProfileContent).toHaveBeenCalledTimes(1);
        expect(firstRenderPathContent).not.toHaveBeenCalled();
        expect(secondRenderPathContent).toHaveBeenCalledTimes(1);

        await hook.unmount();
    });
});
