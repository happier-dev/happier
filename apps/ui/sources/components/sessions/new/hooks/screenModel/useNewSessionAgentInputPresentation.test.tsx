import * as React from 'react';
import { createNewSessionPromptStore } from '@/components/sessions/new/hooks/screenModel/newSessionPromptStore';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderHook, renderScreen, flushHookEffects, act } from '@/dev/testkit';
import { clearMachineRequestReachabilityForTest } from '@/sync/domains/machines/reachability/machineReachability';
import { publishMachineActivityForTest } from '@/dev/testkit/harness/machinePresence';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { createExpoRouterMock } from '@/dev/testkit/mocks/router';
import type { ImperativeRouter } from 'expo-router';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { getStorage } from '@/sync/domains/state/storageStore';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { canAttemptMachineSpawn, resolveMachineSpawnReadiness, type MachineSpawnReadiness } from '@/sync/domains/machines/identity/resolveMachineSpawnReadiness';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

const sessionAgentInputTheme = {
    colors: {
        state: {
            success: { foreground: '#0f0', textForeground: '#075' },
            danger: { foreground: '#f00', textForeground: '#800' },
        },
    },
} as const;

const network = await installSessionOpsNetworkBoundary();
const scope = { serverId: 'srv', accountId: 'presentation-account' };
beforeEach(async () => {
    clearMachineRequestReachabilityForTest();
    network.resetRequests();
    await network.addHome('https://srv', scope.accountId);
});
afterAll(() => network.dispose());

// Load the real graph during collection, not inside the first hook's timeout.
await import('./useNewSessionAgentInputPresentation');

describe('useNewSessionAgentInputPresentation', () => {
    function createRouter(): ImperativeRouter {
        const routerMock = createExpoRouterMock();
        return {
            back: () => routerMock.state.router.back(),
            canGoBack: vi.fn(() => false),
            push: (value: any) => routerMock.state.router.push(value),
            navigate: vi.fn<ImperativeRouter['navigate']>(),
            replace: (value: any) => routerMock.state.router.replace(value),
            dismiss: vi.fn<ImperativeRouter['dismiss']>(),
            dismissTo: vi.fn<ImperativeRouter['dismissTo']>(),
            dismissAll: vi.fn<ImperativeRouter['dismissAll']>(),
            canDismiss: vi.fn(() => false),
            setParams: vi.fn() as any,
            reload: vi.fn<ImperativeRouter['reload']>(),
            prefetch: vi.fn<ImperativeRouter['prefetch']>(),
        } as unknown as ImperativeRouter;
    }

    it('stays quiet for an online machine, even while exact spawn readiness is unknown, and speaks only when it cannot start', async () => {
        const { useNewSessionAgentInputPresentation } = await import('./useNewSessionAgentInputPresentation');
        let machine: Machine | null = {
            id: 'm1',
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            active: true,
            activeAt: Date.now(),
            revokedAt: null,
            metadata: {
                host: 'host-1',
                displayName: 'Host one',
                homeDir: '/home/me',
                platform: 'darwin',
                happyHomeDir: '/home/me/.happier',
                happyCliVersion: '0.0.0-test',
            },
            metadataVersion: 1,
            daemonState: null,
            daemonStateVersion: 0,
        };
        publishMachineActivityForTest([machine]);
        let readiness: MachineSpawnReadiness = { status: 'unknown', machineId: 'm1' };
        let selectedMachineId: string | null = 'm1';

        const hook = await renderHook(() => useNewSessionAgentInputPresentation({
            theme: {
                colors: {
                    state: {
                        success: { foreground: 'success', textForeground: 'success-text' },
                        danger: { foreground: 'danger', textForeground: 'danger-text' },
                    },
                },
            },
            selectedMachine: machine,
            selectedMachineSpawnReadiness: readiness,
            repoScmSnapshot: null,
            checkoutChipModel: {
                selectedOptionId: 'current_path',
                options: [{ id: 'current_path', kind: 'current_path', path: '/repo' }],
            },
            checkoutPickerOpen: false,
            setCheckoutPickerOpen: vi.fn(),
            checkoutCreationDraft: null,
            selectedMachineId,
            selectedPath: '/repo',
            setSelectedPath: vi.fn(),
            setCheckoutCreationDraft: vi.fn(),
            pendingGitWorktreeBaseRefRef: { current: null },
            pendingGitWorktreeSourceKindRef: { current: 'current' },
            router: createRouter(),
            promptStore: createNewSessionPromptStore(''),
            setSessionPrompt: vi.fn(),
            handleCreateSession: vi.fn(),
            backendTarget: { kind: 'backend', backendId: 'claude' },
            agentType: 'claude',
            staticAgentId: 'claude',
            runtimeCarrierAgentId: 'claude',
            agentOptionState: null,
            setAgentOptionStateForCurrentAgent: vi.fn(),
            connectedServicesAuthChip: null,
            showServerPickerChip: false,
            targetServerId: 'srv',
            targetServerName: 'Server A',
            capabilitiesChip: null,
            externalSessionsFeatureEnabled: false,
            directUnavailable: 'agent',
            transcriptStorage: 'persisted',
            hasUserSelectedTranscriptStorageRef: { current: false },
            setTranscriptStorage: vi.fn(),
            selectedMachineIsWindows: false,
            effectiveWindowsRemoteSessionLaunchMode: null,
            windowsTerminalAvailable: false,
            setWindowsRemoteSessionLaunchModeOverride: vi.fn(),
        }));

        // A ready machine is named by its chip; healthy state says nothing above the card.
        expect(hook.getCurrent().connectionStatus).toBeUndefined();
        expect(canAttemptMachineSpawn({ scope, selectedMachineId, machine, spawnReadiness: readiness })).toBe(true);
        // Presence can recover before the earlier capabilities/readiness snapshot.
        readiness = { status: 'offline', machineId: 'm1' };
        await hook.rerender();
        expect(hook.getCurrent().connectionStatus).toBeUndefined();
        expect(canAttemptMachineSpawn({ scope, selectedMachineId, machine, spawnReadiness: readiness })).toBe(true);
        // Conversely, a cached ready result must not override current withdrawal.
        readiness = { status: 'ready', machineId: 'm1' };
        const recoveredMachine = machine;
        machine = null;
        await hook.rerender();
        expect(hook.getCurrent().connectionStatus?.text).toBe('newSession.machineUnavailableStatus');
        expect(canAttemptMachineSpawn({ scope, selectedMachineId, machine, spawnReadiness: readiness })).toBe(false);
        machine = recoveredMachine;
        await hook.rerender();
        expect(hook.getCurrent().connectionStatus).toBeUndefined();
        machine = { ...machine!, active: false, activeAt: 0 };
        publishMachineActivityForTest([machine]);
        await hook.rerender();
        expect(hook.getCurrent().connectionStatus?.text).toBe('newSession.machineOfflineInlineTitle');
        expect(canAttemptMachineSpawn({ scope, selectedMachineId, machine, spawnReadiness: readiness })).toBe(false);
        machine = { ...machine, active: true, activeAt: Date.now() };
        publishMachineActivityForTest([machine]);
        const sessionsEnabledMachine = machine;
        machine = { ...machine, metadata: { ...machine.metadata!, rolesV1: { active: [] } } };
        readiness = resolveMachineSpawnReadiness({ scope, selectedMachineId: 'm1', machine, keyAvailable: true, rpcAvailable: true });
        await hook.rerender();
        expect(canAttemptMachineSpawn({ scope, selectedMachineId, machine, spawnReadiness: readiness })).toBe(false);
        expect(hook.getCurrent().connectionStatus).toMatchObject({
            text: 'machineDetailPage.startUnavailable.sessionsOff(machine=Host one)', isPulsing: false, recovery: 'machine',
        });
        machine = sessionsEnabledMachine;
        readiness = resolveMachineSpawnReadiness({ scope, selectedMachineId: 'm1', machine, keyAvailable: false, rpcAvailable: true });
        await hook.rerender();
        expect(hook.getCurrent().connectionStatus).toMatchObject({
            text: 'machineRequester.keyPending(machine=Host one)', isPulsing: false, recovery: 'machine',
        });
        expect(canAttemptMachineSpawn({ scope, selectedMachineId: 'm1', machine, spawnReadiness: readiness })).toBe(false);
        const availableMachine = machine;
        const sharedAccess = {
            custodian: { accountId: 'owner-account', displayName: 'Owner' },
            role: 'use', resourceMode: 'e2ee', accessState: 'key_pending', reason: 'recipient_key_pending',
        } as const;
        machine = { ...availableMachine, isShared: true, metadata: null, access: sharedAccess,
            availability: { kind: 'locked', reason: 'recipient_key_pending' } };
        readiness = resolveMachineSpawnReadiness({ scope, selectedMachineId: 'm1', machine });
        await hook.rerender();
        expect(hook.getCurrent().connectionStatus).toMatchObject({ text: 'errors.machineKeyPending', recovery: 'machine' });
        machine = { ...machine, access: { ...sharedAccess, reason: 'encryption_material_unavailable' } };
        await hook.rerender();
        expect(hook.getCurrent().connectionStatus?.text).toBe('machineRequester.keyPending(machine=machine.thisMachineInSentence)');
        machine = availableMachine;
        // A machine whose details this device cannot read is "this machine" in the sentence, never its raw id.
        const readableMachine = machine;
        machine = { ...machine, metadata: null, availability: { kind: 'locked', reason: 'encryption_material_unavailable' } } as unknown as Machine;
        readiness = resolveMachineSpawnReadiness({ scope, selectedMachineId: 'm1', machine, keyAvailable: false, rpcAvailable: true });
        await hook.rerender();
        expect(hook.getCurrent().connectionStatus?.text).toBe('machineRequester.keyPending(machine=machine.thisMachineInSentence)');
        machine = readableMachine;
        readiness = resolveMachineSpawnReadiness({ scope, selectedMachineId: 'm1', machine, keyAvailable: false, rpcAvailable: true });
        machine = { ...machine, active: false, activeAt: 0 };
        publishMachineActivityForTest([machine]);
        readiness = resolveMachineSpawnReadiness({ scope, selectedMachineId: 'm1', machine, keyAvailable: false, rpcAvailable: true });
        await hook.rerender();
        expect(hook.getCurrent().connectionStatus).toMatchObject({ text: 'newSession.machineOfflineInlineTitle', color: 'danger-text', dotColor: 'danger' });
        expect(canAttemptMachineSpawn({ scope, selectedMachineId, machine, spawnReadiness: readiness })).toBe(false);
        machine = null;
        await hook.rerender();
        expect(hook.getCurrent().connectionStatus).toMatchObject({
            text: 'newSession.machineUnavailableStatus', isPulsing: false, recovery: 'machine',
        });
        // The Home's settled list lacks the chosen computer: that is no passing state, and the line says so.
        await act(async () => {
            getStorage().getState().applyMachines([createMachineFixture({ id: 'm2', storageMode: 'plain' })], true, { sourceServerId: 'srv' });
            getStorage().setState(state => ({ machineListStatusByServerId: { ...state.machineListStatusByServerId, srv: 'idle' } }));
        });
        expect(hook.getCurrent().connectionStatus).toMatchObject({ text: 'session.machineNoLongerAvailable', recovery: 'machine' });
        selectedMachineId = null;
        readiness = resolveMachineSpawnReadiness({ scope, selectedMachineId, machine });
        await hook.rerender();
        expect(hook.getCurrent().connectionStatus).toBeUndefined();
        expect(canAttemptMachineSpawn({ scope, selectedMachineId, machine, spawnReadiness: readiness })).toBe(false);
        await hook.unmount();
    });

    it('keeps connection status stable when only machine heartbeat timestamps change', async () => {
        const { useNewSessionAgentInputPresentation } = await import('./useNewSessionAgentInputPresentation');
        const router = createRouter();
        let activeAt = Date.now();
        let contentLabel = 'First account';
        const makeMcpChip = () => {
            const capturedLabel = contentLabel;
            return { key: 'new-session-mcp', render: () => null,
                collapsedContentPopover: { title: 'MCP', renderContent: () => capturedLabel } };
        };
        let capabilitiesChip = makeMcpChip();
        let initialParams: Parameters<typeof useNewSessionAgentInputPresentation>[0] = {
            theme: {
                colors: {
                    state: {
                        success: { foreground: 'success', textForeground: 'success-text' },
                        danger: { foreground: 'danger', textForeground: 'danger-text' },
                    },
                },
            },
            selectedMachine: {
                id: 'm1',
                seq: 1,
                createdAt: 1,
                updatedAt: activeAt,
                active: true,
                activeAt,
                revokedAt: null,
                metadata: {
                    host: 'host-1',
                    homeDir: '/home/me',
                    platform: 'darwin',
                    happyHomeDir: '/home/me/.happier',
                    happyCliVersion: '0.0.0-test',
                },
                metadataVersion: 1,
                daemonState: null,
                daemonStateVersion: 0,
            },
            // A line that speaks (the key is still on its way), so its identity is worth keeping.
            selectedMachineSpawnReadiness: { status: 'keyUnavailable', machineId: 'm1' },
            repoScmSnapshot: null,
            checkoutChipModel: {
                selectedOptionId: 'current_path',
                options: [{ id: 'current_path', kind: 'current_path', path: '/repo' }],
            },
            checkoutPickerOpen: false,
            setCheckoutPickerOpen: vi.fn(),
            checkoutCreationDraft: null,
            selectedMachineId: 'm1',
            selectedPath: '/repo',
            setSelectedPath: vi.fn(),
            setCheckoutCreationDraft: vi.fn(),
            pendingGitWorktreeBaseRefRef: { current: null },
            pendingGitWorktreeSourceKindRef: { current: 'current' },
            router,
            promptStore: createNewSessionPromptStore(''),
            setSessionPrompt: vi.fn(),
            handleCreateSession: vi.fn(),
            backendTarget: { kind: 'backend', backendId: 'claude' },
            agentType: 'claude',
            staticAgentId: 'claude',
            runtimeCarrierAgentId: 'claude',
            agentOptionState: null,
            setAgentOptionStateForCurrentAgent: vi.fn(),
            connectedServicesAuthChip: null,
            showServerPickerChip: false,
            targetServerId: 'srv',
            targetServerName: 'Server A',
            capabilitiesChip,
            externalSessionsFeatureEnabled: false,
            directUnavailable: 'agent',
            transcriptStorage: 'persisted',
            hasUserSelectedTranscriptStorageRef: { current: false },
            setTranscriptStorage: vi.fn(),
            selectedMachineIsWindows: false,
            effectiveWindowsRemoteSessionLaunchMode: null,
            windowsTerminalAvailable: false,
            setWindowsRemoteSessionLaunchModeOverride: vi.fn(),
        };
        const renderPresentation = () => useNewSessionAgentInputPresentation({ ...initialParams,
            selectedMachine: initialParams.selectedMachine ? { ...initialParams.selectedMachine, activeAt, updatedAt: activeAt } : null,
            capabilitiesChip });

        const hook = await renderHook(renderPresentation, {
            flushOptions: { cycles: 1, turns: 4 },
        });
        const firstConnectionStatus = hook.getCurrent().connectionStatus;
        const firstChips = hook.getCurrent().agentInputExtraActionChips;

        activeAt += 1000;
        await hook.rerender();

        expect(firstConnectionStatus).toBeDefined();
        expect(hook.getCurrent().connectionStatus).toBe(firstConnectionStatus);
        expect(hook.getCurrent().agentInputExtraActionChips).toBe(firstChips);
        contentLabel = 'Second account';
        capabilitiesChip = makeMcpChip();
        await hook.rerender();
        const updatedChip = hook.getCurrent().agentInputExtraActionChips.find(chip => chip.key === 'new-session-mcp');
        const renderContent = updatedChip?.collapsedContentPopover?.renderContent;
        if (typeof renderContent !== 'function') throw new Error('Expected current MCP popover content');
        expect(renderContent({ requestClose: vi.fn(), maxHeight: 300 })).toBe('Second account');
        expect(hook.getCurrent().agentInputExtraActionChips).not.toBe(firstChips);
        activeAt = 0;
        initialParams = { ...initialParams, selectedMachine: { ...initialParams.selectedMachine!, active: false,
            managedInputRuntime: { nativeReady: false, wakeState: 'asleep', newSessionWake: { kind: 'available' } } } };
        await hook.rerender();
        expect(hook.getCurrent().connectionStatus?.text).toBe('managedWake.startsOnSend');
        expect(hook.getCurrent().connectionStatus?.recovery).toBeUndefined();
        const startingMachine = { ...initialParams.selectedMachine!, managedInputRuntime: {
            nativeReady: false, wakeState: null, state: 'starting' as const } };
        const { projectMachineManagedPresence } = await import('@/utils/sessions/machinePresenceLine');
        const { t } = await import('@/text');
        initialParams = { ...initialParams, selectedMachine: startingMachine,
            selectedMachineManagedPresence: projectMachineManagedPresence(startingMachine) };
        await hook.rerender();
        expect(hook.getCurrent().connectionStatus?.text).toBe(t('managedWake.starting', { machine: 'host-1' }));
        const absent = { state: 'resource_absent', word: 'managedPower.resourceAbsent' };
        initialParams = { ...initialParams, selectedMachineManagedPresence: { online: absent, offline: absent } };
        await hook.rerender();
        expect(hook.getCurrent().connectionStatus).toMatchObject({ text: absent.word, recovery: 'machine' });
        await hook.unmount();
    });

    it('hands the checkout actions to the same-folder hint', async () => {
        const { useNewSessionAgentInputPresentation } = await import('./useNewSessionAgentInputPresentation');
        const routerMock = createExpoRouterMock();
        const setSessionPrompt = vi.fn();
        const quickCreateWorktreeRef: React.MutableRefObject<(() => void) | null> = { current: null };
        const setCheckoutCreationDraft = vi.fn();
        const router = {
            back: () => routerMock.state.router.back(),
            canGoBack: vi.fn(() => false),
            push: (value: any) => routerMock.state.router.push(value),
            navigate: vi.fn<ImperativeRouter['navigate']>(),
            replace: (value: any) => routerMock.state.router.replace(value),
            dismiss: vi.fn<ImperativeRouter['dismiss']>(),
            dismissTo: vi.fn<ImperativeRouter['dismissTo']>(),
            dismissAll: vi.fn<ImperativeRouter['dismissAll']>(),
            canDismiss: vi.fn(() => false),
            setParams: vi.fn() as any,
            reload: vi.fn<ImperativeRouter['reload']>(),
            prefetch: vi.fn<ImperativeRouter['prefetch']>(),
        } as unknown as ImperativeRouter;

        const hook = await renderHook(() => useNewSessionAgentInputPresentation({
            theme: {
                colors: {
                    state: {
                        success: { foreground: '#0f0', textForeground: '#075' },
                        danger: { foreground: '#f00', textForeground: '#800' },
                    },
                },
            },
            selectedMachine: null,
            repoScmSnapshot: { repo: { isRepo: true, backendId: 'git' }, branch: { head: 'main' } } as never,
            checkoutChipModel: {
                selectedOptionId: 'current_path',
                options: [{ id: 'current_path', kind: 'current_path', path: '/repo' }],
            },
            checkoutPickerOpen: false,
            setCheckoutPickerOpen: vi.fn(),
            checkoutCreationDraft: null,
            selectedMachineId: 'm1',
            selectedPath: '/repo',
            setSelectedPath: vi.fn(),
            setCheckoutCreationDraft,
            quickCreateWorktreeRef,
            pendingGitWorktreeBaseRefRef: { current: null },
            pendingGitWorktreeSourceKindRef: { current: 'current' },
            router,
            promptStore: createNewSessionPromptStore('hello'),
            setSessionPrompt,
            handleCreateSession: vi.fn(),
            backendTarget: { kind: 'backend', backendId: 'claude' },
            agentType: 'claude',
            staticAgentId: 'claude',
            runtimeCarrierAgentId: 'claude',
            agentOptionState: null,
            setAgentOptionStateForCurrentAgent: vi.fn(),
            connectedServicesAuthChip: null,
            showServerPickerChip: false,
            targetServerId: 'srv',
            targetServerName: 'Server A',
            capabilitiesChip: null,
            externalSessionsFeatureEnabled: false,
            directUnavailable: 'agent',
            transcriptStorage: 'persisted',
            hasUserSelectedTranscriptStorageRef: { current: false },
            setTranscriptStorage: vi.fn(),
            selectedMachineIsWindows: false,
            effectiveWindowsRemoteSessionLaunchMode: null,
            windowsTerminalAvailable: false,
            setWindowsRemoteSessionLaunchModeOverride: vi.fn(),
        }));

        expect(hook.getCurrent().agentInputExtraActionChips.length).toBeGreaterThan(0);
        expect(quickCreateWorktreeRef.current).toBeTypeOf('function');
        await act(async () => quickCreateWorktreeRef.current?.());
        expect(setCheckoutCreationDraft).toHaveBeenCalledOnce();
    });

    it('adds a link-file chip that appends the selected file path into the draft prompt', async () => {
        const { useNewSessionAgentInputPresentation } = await import('./useNewSessionAgentInputPresentation');
        const routerMock = createExpoRouterMock();
        let currentPrompt = 'hello';
        const setSessionPromptSpy = vi.fn();
        const setSessionPrompt: React.Dispatch<React.SetStateAction<string>> = (next) => {
            setSessionPromptSpy(next);
            if (typeof next === 'function') {
                // Emulate a "string-only" setter (common wrapper pattern) that ignores functional updates.
                // The new-session link-file chip must still work in this scenario.
                return;
            }
            currentPrompt = next;
        };

        const router = {
            back: () => routerMock.state.router.back(),
            canGoBack: vi.fn(() => false),
            push: (value: any) => routerMock.state.router.push(value),
            navigate: vi.fn<ImperativeRouter['navigate']>(),
            replace: (value: any) => routerMock.state.router.replace(value),
            dismiss: vi.fn<ImperativeRouter['dismiss']>(),
            dismissTo: vi.fn<ImperativeRouter['dismissTo']>(),
            dismissAll: vi.fn<ImperativeRouter['dismissAll']>(),
            canDismiss: vi.fn(() => false),
            setParams: vi.fn() as any,
            reload: vi.fn<ImperativeRouter['reload']>(),
            prefetch: vi.fn<ImperativeRouter['prefetch']>(),
        } as unknown as ImperativeRouter;

        const hook = await renderHook(() => useNewSessionAgentInputPresentation({
            theme: {
                colors: {
                    state: {
                        success: { foreground: '#0f0', textForeground: '#075' },
                        danger: { foreground: '#f00', textForeground: '#800' },
                    },
                },
            },
            selectedMachine: null,
            repoScmSnapshot: null,
            checkoutChipModel: {
                selectedOptionId: 'current_path',
                options: [{ id: 'current_path', kind: 'current_path', path: '/repo' }],
            },
            checkoutPickerOpen: false,
            setCheckoutPickerOpen: vi.fn(),
            checkoutCreationDraft: null,
            selectedMachineId: 'm1',
            selectedPath: '/repo',
            setSelectedPath: vi.fn(),
            setCheckoutCreationDraft: vi.fn(),
            pendingGitWorktreeBaseRefRef: { current: null },
            pendingGitWorktreeSourceKindRef: { current: 'current' },
            router,
            promptStore: createNewSessionPromptStore('hello'),
            setSessionPrompt,
            handleCreateSession: vi.fn(),
            backendTarget: { kind: 'backend', backendId: 'claude' },
            agentType: 'claude',
            staticAgentId: 'claude',
            runtimeCarrierAgentId: 'claude',
            agentOptionState: null,
            setAgentOptionStateForCurrentAgent: vi.fn(),
            connectedServicesAuthChip: null,
            showServerPickerChip: false,
            targetServerId: 'srv',
            targetServerName: 'Server A',
            capabilitiesChip: null,
            externalSessionsFeatureEnabled: false,
            directUnavailable: 'agent',
            transcriptStorage: 'persisted',
            hasUserSelectedTranscriptStorageRef: { current: false },
            setTranscriptStorage: vi.fn(),
            selectedMachineIsWindows: false,
            effectiveWindowsRemoteSessionLaunchMode: null,
            windowsTerminalAvailable: false,
            setWindowsRemoteSessionLaunchModeOverride: vi.fn(),
        }));

        const chip = hook.getCurrent().agentInputExtraActionChips.find((c) => c.key === 'new-session-link-file');
        expect(chip).toBeTruthy();

        // New-session link-file must behave like the existing-session chip: it opens a popover with a file browser,
        // not a separate modal or an extra "Link file" button inside the popover.
        expect(chip?.collapsedAction).toBeUndefined();
        expect(chip?.collapsedContentPopover).toBeTruthy();
        if (!chip?.collapsedContentPopover) {
            throw new Error('Expected link-file chip to define collapsedContentPopover');
        }
        // The file browser owns its virtualized list scrolling; the outer popover must not add a ScrollView.
        expect(chip.collapsedContentPopover.scrollEnabled).toBe(false);
        const renderContent = chip.collapsedContentPopover.renderContent;
        if (typeof renderContent !== 'function') {
            throw new Error('Expected collapsedContentPopover.renderContent to be a function');
        }

        const contentNode = renderContent({ requestClose: vi.fn(), maxHeight: 300 });
        if (!React.isValidElement(contentNode)) {
            throw new Error('Expected link-file popover content to be a React element');
        }

        // The picker loads lazily behind a Suspense boundary; its props live on the boundary's child.
        expect(contentNode.type).toBe(React.Suspense);
        const picker = React.Children.only((contentNode.props as { children: React.ReactNode }).children);
        if (!React.isValidElement(picker)) throw new Error('Expected the lazy link-file picker inside Suspense');
        const { onPickPath } = picker.props as { onPickPath: (path: string) => void };
        expect(typeof onPickPath).toBe('function');

        onPickPath('/repo/file.ts');

        expect(setSessionPromptSpy).toHaveBeenCalled();
        const arg = setSessionPromptSpy.mock.calls.at(-1)?.[0];
        expect(typeof arg).toBe('string');
        expect(currentPrompt).toBe('hello @file.ts ');

        // The link-file chip must render a visible interactive chip in the action bar (not only an action-menu item).
        setSessionPromptSpy.mockClear();

        const toggleCollapsedPopover = vi.fn();
        const chipUi = chip!.render({
            chipStyle: () => ({}),
            showLabel: true,
            iconColor: '#000',
            textStyle: {},
            countTextStyle: {},
            chipAnchorRef: { current: null },
            popoverAnchorRef: { current: null },
            toggleCollapsedPopover,
        });
        if (!React.isValidElement(chipUi)) {
            throw new Error('Expected chip renderer to return an element');
        }
        const screen = await renderScreen(chipUi);
        expect(screen.findByTestId('new-session-link-file-chip')).toBeTruthy();

        await screen.pressByTestIdAsync('new-session-link-file-chip');
        await flushHookEffects({ cycles: 1, turns: 1 });
        expect(toggleCollapsedPopover).toHaveBeenCalledWith('new-session-link-file');
    });

    it('keeps extra action chips stable when only the draft prompt changes', async () => {
        const { useNewSessionAgentInputPresentation } = await import('./useNewSessionAgentInputPresentation');
        const routerMock = createExpoRouterMock();
        const router = {
            back: () => routerMock.state.router.back(),
            canGoBack: vi.fn(() => false),
            push: (value: any) => routerMock.state.router.push(value),
            navigate: vi.fn<ImperativeRouter['navigate']>(),
            replace: (value: any) => routerMock.state.router.replace(value),
            dismiss: vi.fn<ImperativeRouter['dismiss']>(),
            dismissTo: vi.fn<ImperativeRouter['dismissTo']>(),
            dismissAll: vi.fn<ImperativeRouter['dismissAll']>(),
            canDismiss: vi.fn(() => false),
            setParams: vi.fn() as any,
            reload: vi.fn<ImperativeRouter['reload']>(),
            prefetch: vi.fn<ImperativeRouter['prefetch']>(),
        } as unknown as ImperativeRouter;
        const promptStore = createNewSessionPromptStore('');
        const setSessionPrompt = vi.fn((next: string | ((previous: string) => string)) => {
            promptStore.setPrompt(next);
        });

        // A prompt-only edit keeps the actual chip operands and callbacks stable.
        let presentationParams: Parameters<typeof useNewSessionAgentInputPresentation>[0] = {
            theme: sessionAgentInputTheme,
            selectedMachine: null,
            repoScmSnapshot: null,
            checkoutChipModel: {
                selectedOptionId: 'current_path',
                options: [{ id: 'current_path', kind: 'current_path', path: '/repo' }],
            },
            checkoutPickerOpen: false,
            setCheckoutPickerOpen: vi.fn(),
            checkoutCreationDraft: null,
            selectedMachineId: 'm1',
            selectedPath: '/repo',
            setSelectedPath: vi.fn(),
            setCheckoutCreationDraft: vi.fn(),
            pendingGitWorktreeBaseRefRef: { current: null },
            pendingGitWorktreeSourceKindRef: { current: 'current' },
            router,
            promptStore,
            setSessionPrompt,
            handleCreateSession: vi.fn(),
            backendTarget: { kind: 'backend', backendId: 'claude' },
            agentType: 'claude',
            staticAgentId: 'claude',
            runtimeCarrierAgentId: 'claude',
            agentOptionState: null,
            setAgentOptionStateForCurrentAgent: vi.fn(),
            connectedServicesAuthChip: null,
            showServerPickerChip: false,
            targetServerId: 'srv',
            targetServerName: 'Server A',
            capabilitiesChip: null,
            externalSessionsFeatureEnabled: false,
            directUnavailable: 'agent',
            transcriptStorage: 'persisted',
            hasUserSelectedTranscriptStorageRef: { current: false },
            setTranscriptStorage: vi.fn(),
            selectedMachineIsWindows: false,
            effectiveWindowsRemoteSessionLaunchMode: null,
            windowsTerminalAvailable: false,
            setWindowsRemoteSessionLaunchModeOverride: vi.fn(),
        };
        const renderPresentation = () => useNewSessionAgentInputPresentation(presentationParams);

        const hook = await renderHook(renderPresentation, {
            flushOptions: { cycles: 1, turns: 4 },
        });
        const firstChips = hook.getCurrent().agentInputExtraActionChips;

        promptStore.setPrompt('hello');
        await hook.rerender();

        expect(hook.getCurrent().agentInputExtraActionChips).toBe(firstChips);

        const linkFileChip = firstChips.find((chip) => chip.key === 'new-session-link-file');
        const renderContent = linkFileChip?.collapsedContentPopover?.renderContent;
        if (typeof renderContent !== 'function') {
            throw new Error('Expected link-file chip to expose popover content');
        }
        const contentNode = renderContent({
            requestClose: vi.fn(),
            maxHeight: 300,
        });
        if (!React.isValidElement(contentNode)) {
            throw new Error('Expected link-file popover content to be a React element');
        }
        const picker = React.Children.only((contentNode.props as { children: React.ReactNode }).children);
        if (!React.isValidElement(picker)) throw new Error('Expected the lazy link-file picker inside Suspense');
        const { onPickPath } = picker.props as { onPickPath: (path: string) => void };
        onPickPath('/repo/file.ts');

        expect(promptStore.getPrompt()).toBe('hello @file.ts ');

        // A computer that starts Sessions without the person's sign-in refuses automations of the Session it starts.
        for (const sessionStart of [undefined, 'scoped'] as const) {
            presentationParams = { ...presentationParams, showInitialTriggers: true, initialTriggers: [], onInitialTriggersChange: vi.fn(),
                selectedMachine: createMachineFixture({ id: 'm1', access: { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'use',
                    resourceMode: 'plain', accessState: 'ready', ...(sessionStart ? { sessionStart } : {}) } }) };
            await hook.rerender();
            const popover = hook.getCurrent().agentInputExtraActionChips.find((chip) => chip.key === 'new-session-triggers')
                ?.renderCollapsedPopover?.({ anchorRef: React.createRef(), onRequestClose: vi.fn() });
            expect(React.isValidElement<{ thisSessionUnavailable?: boolean }>(popover) && popover.props.thisSessionUnavailable === true)
                .toBe(sessionStart === 'scoped');
        }
    });
});
