import React from 'react';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { act } from 'react-test-renderer';
import { renderScreen } from '@/dev/testkit';
import { installMachineDetailsCommonModuleMocks, machineDetailsAccount } from './machineDetailsTestHelpers';

const testGlobal = globalThis as typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
    expo?: { EventEmitter: new () => unknown };
};

testGlobal.IS_REACT_ACT_ENVIRONMENT = true;
testGlobal.expo = { EventEmitter: class {} } as unknown as NonNullable<typeof testGlobal.expo>;

const {
    confirmSpy,
    showSpy,
    itemSpy,
    clearReplacementSpy,
    replaceMachineSpy,
    refreshMachinesThrottledSpy,
    revokeSpy,
    signOutEverywhereSpy,
    alertAsyncSpy,
    alertSpy,
    promptSpy,
    machineUpdateMetadataSpy,
    stackOptionsState,
    routerBackSpy,
    routerMock,
    machineState,
} = vi.hoisted(() => ({
    confirmSpy: vi.fn<(..._args: any[]) => Promise<boolean>>(async () => true),
    showSpy: vi.fn<(..._args: any[]) => string>(() => 'replacement-picker-modal'),
    itemSpy: vi.fn(),
    clearReplacementSpy: vi.fn(async (_machineId: string): Promise<{ ok: boolean }> => ({ ok: true })),
    replaceMachineSpy: vi.fn(async (_params: any): Promise<{ ok: boolean }> => ({ ok: true })),
    refreshMachinesThrottledSpy: vi.fn(async () => {}),
    revokeSpy: vi.fn(async (_machineId: string) => ({ ok: true as const, signIn: null as string | null })),
    signOutEverywhereSpy: vi.fn(async () => ({ confirmed: true, token: 'new' as string | null })),
    alertAsyncSpy: vi.fn(async () => {}),
    alertSpy: vi.fn(),
    promptSpy: vi.fn<(..._args: any[]) => Promise<string | null>>(async () => null),
    machineUpdateMetadataSpy: vi.fn(async () => ({})),
    stackOptionsState: { current: null as Record<string, unknown> | null },
    routerBackSpy: vi.fn(),
    routerMock: { back: vi.fn(), push: vi.fn(), replace: vi.fn() },
    machineState: { current: null as any, all: [] as any[] },
}));

installMachineDetailsCommonModuleMocks({
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({
            router: { ...routerMock, back: routerBackSpy },
            params: { id: 'machine-1' },
            stackOptionsCapture: {
                record: (options) => {
                    stackOptionsState.current = typeof options === 'function' ? options() : options;
                },
                reset: () => {
                    stackOptionsState.current = null;
                },
                getRaw: () => stackOptionsState.current,
                getResolved: () => stackOptionsState.current,
            },
        }).module;
    },
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({
            spies: {
                alert: alertSpy,
                alertAsync: alertAsyncSpy,
                confirm: confirmSpy,
                prompt: promptSpy,
                show: showSpy,
            },
        }).module;
    },
    storage: async () => {
        const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleStub({
            useSessions: () => [],
            useMachine: () => machineState.current,
            useAllMachines: () => machineState.all,
            useSetting: () => false,
            useSettingMutable: () => [null, vi.fn()],
            useSettings: () => ({}),
            storage: {
                getState: () => ({
                    settings: {},
                    sessions: {},
                    machines: {},
                    getProjectForSession: () => null,
                }),
            },
        });
    },
});

vi.mock('@/components/ui/lists/Item', () => ({
    Item: (props: any) => {
        itemSpy(props);
        return React.createElement(React.Fragment, null);
    },
}));
vi.mock('@/components/ui/lists/ItemGroup', () => ({
    ItemGroup: ({ children }: any) => React.createElement(React.Fragment, null, children),
}));
vi.mock('@/components/ui/lists/ItemGroupTitleWithAction', () => ({ ItemGroupTitleWithAction: () => null }));
vi.mock('@/components/ui/lists/ItemList', () => ({ ItemList: ({ children }: any) => React.createElement(React.Fragment, null, children) }));
vi.mock('@/components/ui/forms/MultiTextInput', () => ({ MultiTextInput: () => null }));
vi.mock('@/components/ui/pathBrowser/PathInputBrowseButton', () => ({
    PathInputBrowseButton: () => null,
}));
vi.mock('@/components/ui/pathBrowser/openMachinePathBrowserModal', () => ({
    openMachinePathBrowserModal: vi.fn(async () => null),
}));
vi.mock('@/components/machines/DetectedClisList', () => ({ DetectedClisList: () => null }));
vi.mock('@/components/ui/forms/Switch', () => ({ Switch: () => null }));
vi.mock('@/components/ui/text/Text', () => ({
    Text: 'Text',
    TextInput: 'TextInput',
}));
vi.mock('@/components/machines/InstallableDepInstaller', () => ({ InstallableDepInstaller: () => null }));
vi.mock('@/components/sessions/runs/ExecutionRunRow', () => ({ ExecutionRunRow: () => null }));

vi.mock('@/sync/ops', () => ({
    machineSpawnNewSession: vi.fn(async () => ({ type: 'error', errorCode: 'unexpected', errorMessage: 'noop' })),
    machineStopDaemon: vi.fn(async () => ({ message: 'noop' })),
    machineStopSession: vi.fn(async () => ({ ok: true })),
    machineUpdateMetadata: machineUpdateMetadataSpy,
    machineExecutionRunsList: vi.fn(async () => ({ ok: true, runs: [] })),
    machineClearReplacementFromAccount: clearReplacementSpy,
    machineReplaceInAccount: replaceMachineSpy,
    machineRevokeFromAccount: revokeSpy,
}));

// The requests behind it are covered by its own test.
vi.mock('@/sync/ops/account/signOutEverywhere', () => ({ signOutEverywhere: signOutEverywhereSpy }));

vi.mock('@/sync/ops/sessionExecutionRuns', () => ({
    sessionExecutionRunStop: vi.fn(async () => ({ ok: true })),
}));

vi.mock('@/hooks/session/useNavigateToSession', () => ({ useNavigateToSession: () => () => {} }));
vi.mock('@/hooks/ui/useMountedShouldContinue', () => ({
    useMountedShouldContinue: () => () => true,
}));
vi.mock('@/hooks/server/useMachineCapabilitiesCache', () => ({ useMachineCapabilitiesCache: () => ({ state: { status: 'idle' }, refresh: vi.fn() }) }));
vi.mock('@/sync/domains/server/serverProfiles', () => ({ getActiveServerId: () => 'server-a' }));
vi.mock('@/sync/domains/server/activeServerSwitch', () => ({ setActiveServerAndSwitch: vi.fn(async () => true) }));
vi.mock('@/sync/sync', () => ({ sync: { refreshMachinesThrottled: refreshMachinesThrottledSpy, refreshMachines: vi.fn(), retryNow: vi.fn() } }));
vi.mock('@/utils/system/fireAndForget', () => ({
    fireAndForget: (promise: Promise<unknown>, options?: { onError?: (error: unknown) => void }) => {
        void promise.catch((error) => {
            options?.onError?.(error);
        });
    },
}));
vi.mock('@/utils/errors/daemonUnavailableAlert', () => ({
    tryShowDaemonUnavailableAlertForRpcError: () => false,
    tryShowDaemonUnavailableAlertForRpcFailure: () => false,
}));
vi.mock('@/utils/sessions/sessionUtils', () => ({ formatPathRelativeToHome: () => '', getSessionName: () => '', getSessionSubtitle: () => '' }));
vi.mock('@/utils/path/pathUtils', () => ({ resolveAbsolutePath: () => '' }));
vi.mock('@/sync/domains/session/spawn/windowsRemoteSessionConsole', () => ({ resolveWindowsRemoteSessionConsoleFromMachineMetadata: () => 'visible' }));
vi.mock('@/sync/domains/session/spawn/windowsRemoteSessionLaunchMode', () => ({
    readMachineWindowsRemoteSessionLaunchMode: () => undefined,
    resolveEffectiveWindowsRemoteSessionLaunchMode: () => ({ mode: 'visible' }),
}));
vi.mock('@/capabilities/installablesRegistry', () => ({ getInstallablesRegistryEntries: () => [] }));
vi.mock('@/agents/catalog/catalog', () => ({
    AGENT_IDS: ['codex'],
    DEFAULT_AGENT_ID: 'codex',
    getAgentCore: () => ({ cli: { detectKey: 'codex' } }),
    isAgentId: () => true,
}));
vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: () => null,
}));
vi.mock('@/sync/domains/session/spawn/windowsRemoteSessionLaunchModeOptions', () => ({
    WINDOWS_REMOTE_SESSION_LAUNCH_MODE_OPTIONS: [],
}));
vi.mock('@/sync/ops/sessionMachineTarget', () => ({
    readMachineTargetForSession: () => null,
}));

describe('MachineDetailScreen (revoke/forget machine)', () => {
    beforeEach(() => {
        const now = Date.now();
        const currentMachine = {
            id: 'machine-1',
            active: true,
            activeAt: now,
            createdAt: now,
            updatedAt: now,
            seq: 0,
            metadata: { displayName: 'My Machine', host: 'host', platform: 'darwin' },
            metadataVersion: 1,
            daemonState: null,
            daemonStateVersion: 0,
            revokedAt: null,
        };
        machineState.current = currentMachine;
        machineState.all = [
            currentMachine,
            {
                id: 'machine-2',
                active: true,
                activeAt: now,
                createdAt: now,
                updatedAt: now,
                seq: 0,
                metadata: { displayName: 'Replacement Machine', host: 'host-2', platform: 'darwin' },
                metadataVersion: 1,
                daemonState: null,
                daemonStateVersion: 0,
                revokedAt: null,
            },
        ];
        itemSpy.mockReset();
        showSpy.mockReset();
        clearReplacementSpy.mockReset();
        confirmSpy.mockReset();
        replaceMachineSpy.mockReset();
        refreshMachinesThrottledSpy.mockReset();
        revokeSpy.mockReset();
        signOutEverywhereSpy.mockReset();
        machineDetailsAccount.enabledFeatures.clear();
        machineDetailsAccount.loginWithCredentials.mockClear();
        alertAsyncSpy.mockReset();
        alertSpy.mockReset();
        promptSpy.mockReset();
        promptSpy.mockResolvedValue(null);
        machineUpdateMetadataSpy.mockReset();
        machineUpdateMetadataSpy.mockResolvedValue({});
        stackOptionsState.current = null;
        routerBackSpy.mockReset();
    });

    it('keeps daemon controls available when live presence conflicts with legacy shutdown metadata', async () => {
        machineState.current.metadata.daemonLastKnownStatus = 'shutting-down';
        const { default: MachineDetailScreen } = await import('@/app/(app)/machine/[id]');

        await renderScreen(<MachineDetailScreen />);

        const items = itemSpy.mock.calls.map(([props]) => props);
        expect(items.find((item) => item.title === 'machine.status')?.detail).toBe('machine.daemonStatus.likelyAlive');
        expect(items.find((item) => item.title === 'machine.stopDaemon')?.disabled).toBe(false);
    });

    it('reports an offline remote daemon even when its last published PID remains visible', async () => {
        machineState.current.activeAt = Date.now() - 120_000;
        machineState.current.daemonState = { pid: 123 };
        const { default: MachineDetailScreen } = await import('@/app/(app)/machine/[id]');

        await renderScreen(<MachineDetailScreen />);

        const items = itemSpy.mock.calls.map(([props]) => props);
        expect(items.find((item) => item.title === 'machine.status')?.detail).toBe('status.offline');
        expect(items.find((item) => item.title === 'machine.stopDaemon')?.disabled).toBe(true);
    });

    it('updates the visible machine name without interrupting success with an alert', async () => {
        promptSpy.mockResolvedValueOnce('theo-devbox');
        const { default: MachineDetailScreen } = await import('@/app/(app)/machine/[id]');

        await renderScreen(React.createElement(MachineDetailScreen));

        const headerRight = stackOptionsState.current?.headerRight;
        expect(headerRight).toBeTypeOf('function');
        const renameButton = (headerRight as () => React.ReactElement<{ onPress: () => unknown }>)();

        await act(async () => {
            await renameButton.props.onPress();
        });

        expect(machineUpdateMetadataSpy).toHaveBeenCalledWith(
            'machine-1',
            expect.objectContaining({ displayName: 'theo-devbox' }),
            1,
        );
        expect(alertSpy).not.toHaveBeenCalled();
    });

    it('confirms and revokes the machine', async () => {
        confirmSpy.mockResolvedValueOnce(true);

        const { default: MachineDetailScreen } = await import('@/app/(app)/machine/[id]');

        await renderScreen(React.createElement(MachineDetailScreen));

        const removeItem = itemSpy.mock.calls
            .map(([props]) => props)
            .find((props) => props?.title === 'machine.actions.removeMachine');
        expect(removeItem).toBeTruthy();
        expect(typeof removeItem.onPress).toBe('function');

        await act(async () => {
            await removeItem.onPress();
        });

        expect(confirmSpy).toHaveBeenCalled();
        expect(revokeSpy).toHaveBeenCalledWith('machine-1');
        expect(refreshMachinesThrottledSpy).toHaveBeenCalled();
        expect(routerBackSpy).toHaveBeenCalled();
    });

    async function removeMachine(signIn: string | null) {
        revokeSpy.mockResolvedValueOnce({ ok: true, signIn });
        const { default: MachineDetailScreen } = await import('@/app/(app)/machine/[id]');
        await renderScreen(React.createElement(MachineDetailScreen));
        const removeItem = itemSpy.mock.calls
            .map(([props]) => props)
            .find((props) => props?.title === 'machine.actions.removeMachine');
        await act(async () => {
            await removeItem.onPress();
        });
        await vi.waitFor(() => expect(routerBackSpy).toHaveBeenCalled());
        return removeItem;
    }

    it('says the computer stays signed in when the server is too old to sign it out', async () => {
        confirmSpy.mockResolvedValueOnce(true);
        const removeItem = await removeMachine(null);

        expect(removeItem.subtitle).toBe('machine.actions.removeMachineSubtitleStaysSignedIn');
        expect(confirmSpy).toHaveBeenCalledTimes(1);
        expect(confirmSpy.mock.calls[0]?.[1]).toBe('machine.actions.removeMachineConfirmBodyStaysSignedIn');
    });

    it('removes the computer without further questions when its sign-in ended', async () => {
        machineDetailsAccount.enabledFeatures.add('auth.signOutEverywhere');
        confirmSpy.mockResolvedValueOnce(true);
        const removeItem = await removeMachine('ended');

        expect(removeItem.subtitle).toBe('machine.actions.removeMachineSubtitle');
        expect(confirmSpy).toHaveBeenCalledTimes(1);
        expect(confirmSpy.mock.calls[0]?.[1]).toBe('machine.actions.removeMachineConfirmBody');
        expect(alertAsyncSpy).not.toHaveBeenCalled();
    });

    it('says the computer stays signed in through the Machine that replaced it', async () => {
        machineDetailsAccount.enabledFeatures.add('auth.signOutEverywhere');
        confirmSpy.mockResolvedValueOnce(true);
        await removeMachine('replaced');

        expect(alertAsyncSpy).toHaveBeenCalledWith(
            'machine.actions.removeMachineStillSignedIn',
            'machine.actions.removeMachineReplacedBody',
        );
        expect(signOutEverywhereSpy).not.toHaveBeenCalled();
    });

    it.each([
        ['accepted', true, 1],
        ['declined', false, 0],
    ])('offers to sign out everywhere when the sign-in is unknown (%s)', async (_case, accepts, signOuts) => {
        machineDetailsAccount.enabledFeatures.add('auth.signOutEverywhere');
        confirmSpy.mockResolvedValueOnce(true).mockResolvedValueOnce(accepts);
        signOutEverywhereSpy.mockResolvedValue({ confirmed: true, token: 'new' });
        await removeMachine('unknown');

        expect(confirmSpy).toHaveBeenNthCalledWith(
            2,
            'machine.actions.removeMachineMaybeSignedIn',
            'machine.actions.removeMachineUnknownBody',
            expect.objectContaining({ destructive: true }),
        );
        expect(signOutEverywhereSpy).toHaveBeenCalledTimes(signOuts);
        expect(machineDetailsAccount.loginWithCredentials.mock.calls).toEqual(
            accepts ? [[{ ...machineDetailsAccount.credentials, token: 'new' }]] : [],
        );
    });

    it('renders one replacement repair action that opens a candidate picker', async () => {
        machineState.all = [
            machineState.current,
            ...Array.from({ length: 5 }, (_, index) => ({
                id: `machine-${index + 2}`,
                active: index === 0,
                activeAt: Date.now() - index,
                createdAt: Date.now(),
                updatedAt: Date.now(),
                seq: 0,
                metadata: { displayName: index % 2 === 0 ? 'leeroy-mbp' : 'L-C-005', host: 'host-2', platform: 'darwin' },
                metadataVersion: 1,
                daemonState: null,
                daemonStateVersion: 0,
                revokedAt: null,
            })),
        ];
        const { default: MachineDetailScreen } = await import('@/app/(app)/machine/[id]');

        await renderScreen(React.createElement(MachineDetailScreen));

        const replacementItems = itemSpy.mock.calls
            .map(([props]) => props)
            .filter((props) => String(props?.testID ?? '').startsWith('machine-replacement-repair'));
        expect([...new Set(replacementItems.map((item) => item.testID))]).toEqual(['machine-replacement-repair-open']);

        const replacementItem = replacementItems[0];
        expect(replacementItem.detail).toBeUndefined();
        expect(replacementItem.detailTestID).toBeUndefined();
        expect(typeof replacementItem.onPress).toBe('function');

        await act(async () => {
            await replacementItem.onPress();
        });

        expect(showSpy).toHaveBeenCalledTimes(1);
        expect(showSpy.mock.calls[0]?.[0]).toMatchObject({
            props: expect.objectContaining({
                onSelectCandidate: expect.any(Function),
            }),
            chrome: expect.objectContaining({
                testID: 'machine-replacement-picker-modal',
            }),
        });
        expect(showSpy.mock.calls[0]?.[0]?.props?.candidates).toHaveLength(5);
        expect(replaceMachineSpy).not.toHaveBeenCalled();
    });

    it('opens the replacement picker with candidates regardless of spawn readiness', async () => {
        machineState.all = machineState.all.map((machine) =>
            machine.id === 'machine-2'
                ? { ...machine, active: false, activeAt: 0 }
                : machine,
        );
        confirmSpy.mockResolvedValueOnce(true);
        const { default: MachineDetailScreen } = await import('@/app/(app)/machine/[id]');

        await renderScreen(React.createElement(MachineDetailScreen));

        const replacementItem = itemSpy.mock.calls
            .map(([props]) => props)
            .find((props) => props?.testID === 'machine-replacement-repair-open');
        expect(replacementItem).toBeTruthy();
        expect(replacementItem.detail).toBeUndefined();

        await act(async () => {
            await replacementItem.onPress();
        });

        expect(showSpy.mock.calls[0]?.[0]?.props?.candidates).toEqual([
            expect.objectContaining({ id: 'machine-2' }),
        ]);
    });

    it('selects a replacement candidate from the picker and reports server-side replacement failure', async () => {
        replaceMachineSpy.mockResolvedValueOnce({ ok: false as const });
        confirmSpy.mockResolvedValueOnce(true);
        const { default: MachineDetailScreen } = await import('@/app/(app)/machine/[id]');

        await renderScreen(React.createElement(MachineDetailScreen));

        const replacementItem = itemSpy.mock.calls
            .map(([props]) => props)
            .find((props) => props?.testID === 'machine-replacement-repair-open');
        expect(replacementItem).toBeTruthy();

        await act(async () => {
            await replacementItem.onPress();
        });

        const pickerConfig = showSpy.mock.calls[0]?.[0];
        expect(pickerConfig?.props?.onSelectCandidate).toBeTypeOf('function');

        await act(async () => {
            await pickerConfig?.props?.onSelectCandidate('machine-2', 'Replacement Machine');
        });

        expect(replaceMachineSpy).toHaveBeenCalledWith({
            oldMachineId: 'machine-1',
            replacementMachineId: 'machine-2',
            confirmActiveOldMachine: true,
        });
        expect(alertAsyncSpy).toHaveBeenCalledWith('common.error', 'machine.replacementRepair.error');
        expect(refreshMachinesThrottledSpy).not.toHaveBeenCalled();
    });

    it('confirms active old machine only when the old machine is exactly active', async () => {
        machineState.current = {
            ...machineState.current,
            active: false,
            activeAt: Date.now(),
        };
        confirmSpy.mockResolvedValueOnce(true);
        const { default: MachineDetailScreen } = await import('@/app/(app)/machine/[id]');

        await renderScreen(React.createElement(MachineDetailScreen));

        const replacementItem = itemSpy.mock.calls
            .map(([props]) => props)
            .find((props) => props?.testID === 'machine-replacement-repair-open');
        expect(replacementItem).toBeTruthy();

        await act(async () => {
            await replacementItem.onPress();
            await showSpy.mock.calls[0]?.[0]?.props?.onSelectCandidate('machine-2', 'Replacement Machine');
        });

        expect(replaceMachineSpy).toHaveBeenCalledWith({
            oldMachineId: 'machine-1',
            replacementMachineId: 'machine-2',
            confirmActiveOldMachine: false,
        });
    });

    it('renders guarded manual replacement undo with a stable test id', async () => {
        machineState.current = {
            ...machineState.current,
            replacedByMachineId: 'machine-2',
            replacedAt: Date.now(),
            replacementSource: 'manual',
            replacementReason: 'manual_repair',
        };
        confirmSpy.mockResolvedValueOnce(true);
        const { default: MachineDetailScreen } = await import('@/app/(app)/machine/[id]');

        await renderScreen(React.createElement(MachineDetailScreen));

        const undoItem = itemSpy.mock.calls
            .map(([props]) => props)
            .find((props) => props?.testID === 'machine-replacement-repair-undo');
        expect(undoItem).toBeTruthy();
        expect(typeof undoItem.onPress).toBe('function');

        await act(async () => {
            await undoItem.onPress();
        });

        expect(clearReplacementSpy).toHaveBeenCalledWith('machine-1');
        expect(refreshMachinesThrottledSpy).toHaveBeenCalled();
    });
});
