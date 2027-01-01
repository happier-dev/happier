import * as React from 'react';
import { LocalServiceSessionProgramSummaryV1Schema, type LocalServiceInventorySnapshotV1, type LocalServiceSessionProgramSummaryV1, type SessionBackgroundProgramV1 } from '@happier-dev/protocol/local/services/inventory/v1';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { DetailsTabHeaderActionsCompactContext } from '@/components/appShell/panes/details/header/DetailsTabHeader';
import { formatElapsedDuration } from '@/components/machines/durationWords';
import type { MachinePresenceSummary } from '@/components/sessions/model/useMachinePresenceSummary';
import type { ServiceRow } from '@/sync/domains/local/services/serviceRow';
import { applyLocalServiceInventorySnapshot, createLocalServiceInventoryState, type LocalServiceInventoryState } from '@/sync/domains/local/services/inventory/store';
import { storage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';

const sessionSummaryMock = vi.fn<(input: { enabled: boolean; includePrograms?: boolean }) => LocalServiceSessionProgramSummaryV1 | null>();
let backgroundPrograms: NonNullable<LocalServiceInventoryState['backgroundPrograms']> = [];
let recordedProgramFailures: LocalServiceInventorySnapshotV1['recordedProgramFailures'];
let inventoryGeneration: number | null;
let inventoryRefreshState: LocalServiceInventoryState['refreshState'];
const onlinePresence: MachinePresenceSummary = { reachability: 'reachable', name: 'devbox', homeDir: null };
let machinePresence = onlinePresence;
const useLiveFeedsMock = vi.fn((_: { observe?: boolean }) => ({
    inventoryState: {
        summary: null,
        machineId: 'machine-1',
        generatedAt: inventoryGeneration,
        refreshState: inventoryRefreshState,
        rowIds: ['row-1'],
        rowsById: new Map(),
        diagnostics: [],
        backgroundPrograms,
        recordedProgramFailures,
    },
    launcherState: null,
    refresh: vi.fn(),
    applyLauncherSnapshot: vi.fn(),
}));
const buildRowsMock = vi.fn<() => readonly ServiceRow[]>(() => []);
const onStopManagedServiceMock = vi.fn();
const onTerminateDetectedServiceMock = vi.fn();
const onRestartManagedServiceMock = vi.fn();
const onRestartBackgroundProgramMock = vi.fn();
const onShowServiceTerminalMock = vi.fn();
const onStartLauncherTargetMock = vi.fn();
const openInBrowserMock = vi.fn();
let mockReviewElement: React.ReactElement | null = null;

type LaunchTargetFixture = Omit<ServiceRow['target'], 'machineId' | 'state' | 'confidence'> & { pid?: number };

function launchTargetFixture(target: LaunchTargetFixture): ServiceRow['target'] {
    return { machineId: 'machine-1', state: 'available', confidence: 'high', ...target };
}

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/components/ui/popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal, {
        maxHeight: 480,
        maxWidth: 360,
        placement: 'bottom',
    }),
);
vi.mock('@/sync/domains/local/services/inventory/useLocalServiceSessionProgramSummary', () => ({
    useLocalServiceSessionProgramSummary: (input: { enabled: boolean }) => sessionSummaryMock(input),
}));
vi.mock('@/components/sessions/model/useMachinePresenceSummary', () => ({
    useMachinePresenceSummary: () => machinePresence,
}));
vi.mock('./useLocalServiceLiveFeeds', () => ({
    useLocalServiceLiveFeeds: (input: { observe?: boolean }) => useLiveFeedsMock(input),
}));
vi.mock('./useLocalServiceEntryActions', () => ({
    useLocalServiceEntryActions: () => ({
        handlers: {
            onStopManagedService: onStopManagedServiceMock,
            onTerminateDetectedService: onTerminateDetectedServiceMock,
            onRestartManagedService: onRestartManagedServiceMock,
            onShowServiceTerminal: onShowServiceTerminalMock,
            onStartLauncherTarget: onStartLauncherTargetMock,
        },
        review: mockReviewElement,
        onRestartBackgroundProgram: onRestartBackgroundProgramMock,
        viewerAccountId: 'acct-1',
        logOccurrence: null,
        dismissServiceLogs: vi.fn(),
    }),
}));
vi.mock('./useServicesOpenInBrowser', () => ({
    useServicesOpenInBrowser: () => openInBrowserMock,
}));
vi.mock('@/sync/domains/local/services/inventory/store', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/local/services/inventory/store')>();
    return {
        ...actual,
        selectLocalServiceInventoryPresentationRows: () => [],
    };
});
vi.mock('@/sync/domains/local/services/launch/store', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/local/services/launch/store')>();
    return {
        ...actual,
        selectLocalServiceLaunchTargets: () => [],
    };
});
vi.mock('@/sync/domains/local/services/serviceRow', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/local/services/serviceRow')>();
    return {
        ...actual,
        buildLocalServiceRows: () => buildRowsMock(),
    };
});

const { SessionHeaderRunningProgramsPill } = await import('./SessionHeaderRunningProgramsPill');

function ProgramsHeader(props: Omit<React.ComponentProps<typeof SessionHeaderRunningProgramsPill>, 'available' | 'open' | 'onOpenChange' | 'fromOverflow'>) {
    const [open, setOpen] = React.useState(false);
    return <SessionHeaderRunningProgramsPill {...props} available open={open}
        onOpenChange={setOpen} fromOverflow={false} />;
}


describe('SessionHeaderRunningProgramsPill', () => {
    beforeEach(() => {
        sessionSummaryMock.mockReset();
        sessionSummaryMock.mockReturnValue(null);
        backgroundPrograms = [];
        inventoryGeneration = 1;
        inventoryRefreshState = 'idle';
        useLiveFeedsMock.mockClear();
        buildRowsMock.mockReset();
        buildRowsMock.mockReturnValue([]);
        onStopManagedServiceMock.mockReset();
        onTerminateDetectedServiceMock.mockReset();
        onRestartManagedServiceMock.mockReset();
        onRestartBackgroundProgramMock.mockReset();
        onShowServiceTerminalMock.mockReset();
        recordedProgramFailures = undefined;
        onStartLauncherTargetMock.mockReset();
        openInBrowserMock.mockReset();
        mockReviewElement = null;
        machinePresence = onlinePresence;
    });

    afterEach(() => {
        standardCleanup();
    });

    it('renders null and mounts zero live feeds when no services are running', async () => {
        sessionSummaryMock.mockReturnValue({ runningCount: 0, ports: [] });
        const screen = await renderScreen(
            <ProgramsHeader
                sessionId="sess-1" paneScopeId="session:sess-1"
                serverId="server-1"
                machineId="machine-1"
            />,
        );

        expect(screen.findByTestId('session-running-programs-pill')).toBeNull();
        expect(useLiveFeedsMock).not.toHaveBeenCalled();
    });

    it('presents the Session counts and ports with both detailed feeds asleep until opened', async () => {
        sessionSummaryMock.mockReturnValue({ runningCount: 1, ports: [5173] });
        buildRowsMock.mockReturnValue([
            {
                id: 'svc-vite',
                scope: 'thisSession',
                title: 'vite',
                appName: 'vite',
                port: 5173,
                portLabel: ':5173',
                scheme: 'http',
                host: '127.0.0.1',
                workspaceLabel: '/repo',
                processLabel: 'vite --port 5173',
                addressLabel: 'http://127.0.0.1:5173',
                sourceLabel: 'localServices.source.detected',
                status: 'running',
                reasonCode: null,
                primaryAction: null,
                target: launchTargetFixture({ id: 'svc-vite', title: 'vite', source: 'inventory_entry', actions: ['open'], pid: 4101 }),
                internal: false,
            },
        ]);

        const screen = await renderScreen(
            <ProgramsHeader
                sessionId="sess-1" paneScopeId="session:sess-1"
                serverId="server-1"
                machineId="machine-1"
            />,
        );

        expect(useLiveFeedsMock).toHaveBeenLastCalledWith(expect.objectContaining({ observe: false }));
        expect(buildRowsMock).not.toHaveBeenCalled();
        const pill = screen.findByTestId('session-running-programs-pill');
        expect(pill).not.toBeNull();
        expect(screen.getTextContent()).toContain('1');
        expect(screen.getTextContent()).toContain(':5173');
        await screen.pressByTestIdAsync('session-running-programs-pill');
        expect(useLiveFeedsMock).toHaveBeenLastCalledWith(expect.objectContaining({ observe: true }));
        await screen.pressByTestIdAsync('session-running-programs-pill');
        expect(useLiveFeedsMock).toHaveBeenLastCalledWith(expect.objectContaining({ observe: false }));
    });

    it('labels two ports from one Program as previews for a guest and preserves the unlisted notice', async () => {
        inventoryGeneration = null;
        inventoryRefreshState = 'unavailable';
        const ports = [4321, 4322];
        buildRowsMock.mockReturnValue(ports.map(port => {
            const target = launchTargetFixture({
                id: `inventory:listener-${port}`, title: `Preview ${port}`, source: 'inventory_entry',
                sourceClass: { kind: 'inventory_entry', inventoryEntryId: `listener-${port}` }, actions: ['open_preview'],
            });
            return {
                id: target.id, scope: 'thisSession', title: target.title, appName: target.title, status: 'running', scheme: 'http',
                port, portLabel: `:${port}`, host: 'localhost', workspaceLabel: '/guest',
                processLabel: null, reasonCode: null, sourceLabel: 'localServices.source.detected',
                primaryAction: { kind: 'open', openTarget: target }, target, internal: false,
            } satisfies ServiceRow;
        }));
        const panel = (open: boolean) => <SessionHeaderRunningProgramsPill
            sessionId="sess-1" paneScopeId="session:sess-1" serverId="server-1" machineId="machine-1"
            available open={open} fromOverflow={false} onOpenChange={() => {}} />;
        // A single Program can expose both ports in the guest summary.
        sessionSummaryMock.mockReturnValue({ runningCount: 2, ports });
        const screen = await renderScreen(panel(false));
        expect(screen.getTextContent()).toContain('2 previews');
        expect(screen.findByTestId('session-running-programs-pill')?.props.accessibilityLabel)
            .toBe('2 previews');

        sessionSummaryMock.mockReturnValue({ runningCount: 3, ports });
        await screen.update(panel(false));
        expect(screen.getTextContent()).toBe('2 previews');
        await screen.update(panel(true));
        for (const port of ports) {
            expect(screen.findByTestId(`session-program-row-inventory:listener-${port}`)).not.toBeNull();
        }
        expect(screen.findByTestId('session-running-programs-unlisted')).not.toBeNull();

        sessionSummaryMock.mockReturnValue({ runningCount: 2, ports });
        await screen.update(panel(true));
        expect(screen.findByTestId('session-running-programs-pill')?.props.accessibilityLabel)
            .toBe('2 previews');
        expect(screen.findByTestId('session-running-programs-unlisted')).toBeNull();

        sessionSummaryMock.mockReturnValue({ runningCount: 1, ports: [ports[0]] });
        await screen.update(panel(false));
        expect(screen.getTextContent()).toBe('1 preview');
    });

    it('distinguishes same-name guest programs by PID and stops the selected occurrence', async () => {
        inventoryGeneration = null;
        inventoryRefreshState = 'unavailable';
        sessionSummaryMock.mockImplementation(({ enabled, includePrograms }) => enabled ? LocalServiceSessionProgramSummaryV1Schema.parse({
            runningCount: 1, ports: [],
            ...(includePrograms ? { programs: [
                { id: 'guest-worker', label: 'Worker', pid: 2101, ports: [] },
                { id: 'guest-worker-two', label: 'Worker', pid: 2102, ports: [] },
                { id: 'older-worker', label: 'Sleep', ports: [] },
            ] } : {}),
        }) : null);
        const screen = await renderScreen(
            <ProgramsHeader sessionId="sess-1" paneScopeId="session:sess-1" serverId="server-1" machineId="machine-1" />,
        );
        await screen.pressByTestIdAsync('session-running-programs-pill');
        const rowText = (id: string) => {
            const row = screen.findByTestId(`session-program-row-${id}`);
            if (!row) throw new Error(`Missing program row ${id}`);
            return screen.getTextContent(row);
        };
        expect(rowText('guest-worker')).toContain(t('localServices.runningPrograms.pid', { pid: 2101 }));
        expect(rowText('guest-worker-two')).toContain(t('localServices.runningPrograms.pid', { pid: 2102 }));
        expect(rowText('older-worker')).toContain('Sleep');
        expect(rowText('older-worker')).not.toContain('PID');
        expect(screen.findByTestId('session-running-programs-unlisted')).toBeNull();
        await screen.pressByTestIdAsync('session-program-stop-guest-worker-two');
        expect(onTerminateDetectedServiceMock).toHaveBeenCalledExactlyOnceWith({
            kind: 'background_program', id: 'guest-worker-two', sessionId: 'sess-1',
        });
    });

    it('labels a preview on a shared computer in compact chrome before requesting inventory', async () => {
        const machine = createMachineFixture({ id: 'guest-machine', isShared: true });
        const { machineListByServerId, machineRecordsByServerId, machineListStatusByServerId } = storage.getState();
        storage.setState({
            machineListByServerId: { ...machineListByServerId, 'server-1': [machine] },
            machineRecordsByServerId: { ...machineRecordsByServerId, 'server-1': { [machine.id]: machine } },
            machineListStatusByServerId: { ...machineListStatusByServerId, 'server-1': 'idle' },
        });
        try {
            inventoryGeneration = null;
            sessionSummaryMock.mockReturnValue({ runningCount: 1, ports: [4321] });
            const screen = await renderScreen(
                <DetailsTabHeaderActionsCompactContext.Provider value>
                    <ProgramsHeader sessionId="sess-1" paneScopeId="session:sess-1" serverId="server-1" machineId={machine.id} />
                </DetailsTabHeaderActionsCompactContext.Provider>,
            );
            expect(screen.getTextContent()).toBe('1 preview');
            expect(screen.findByTestId('session-running-programs-pill')?.props.accessibilityLabel).toBe('1 preview');
            expect(useLiveFeedsMock).toHaveBeenLastCalledWith(expect.objectContaining({ observe: false }));
        } finally {
            storage.setState({ machineListByServerId, machineRecordsByServerId, machineListStatusByServerId });
        }
    });

    it.each([true, false])('tells a guest that nothing runs once their own summary is known: %s', async (known) => {
        inventoryGeneration = null;
        inventoryRefreshState = 'unavailable';
        sessionSummaryMock.mockReturnValue(known ? { runningCount: 0, ports: [] } : null);
        const screen = await renderScreen(
            <SessionHeaderRunningProgramsPill sessionId="sess-1" paneScopeId="session:sess-1"
                serverId="server-1" machineId="machine-1" available open fromOverflow onOpenChange={() => {}} />,
        );
        expect(screen.findByTestId('session-running-programs-empty') !== null).toBe(known);
        expect(screen.getTextContent().includes(t('localServices.inventory.errorTitle'))).toBe(!known);
    });

    it('keeps the unavailable Session list reachable and shows empty after a successful scan', async () => {
        inventoryGeneration = null;
        inventoryRefreshState = 'unavailable';
        const emptySummary = { runningCount: 0, ports: [] };
        const failedSummary = { ...emptySummary, refreshUnavailable: true as const };
        sessionSummaryMock.mockReturnValue(failedSummary);
        const panel = (open: boolean, fromOverflow = false) => (
            <SessionHeaderRunningProgramsPill sessionId="sess-1" paneScopeId="session:sess-1"
                serverId="server-1" machineId="machine-1" available open={open} fromOverflow={fromOverflow} onOpenChange={() => {}} />
        );
        const screen = await renderScreen(panel(false));
        expect.soft(screen.findByTestId('session-running-programs-pill')?.props.accessibilityLabel)
            .toContain(t('localServices.rowStatus.unavailable'));

        await screen.update(panel(true, true));
        expect.soft(screen.getTextContent()).toContain(t('localServices.inventory.errorTitle'));
        expect.soft(screen.findByTestId('session-running-programs-empty')).toBeNull();

        sessionSummaryMock.mockReturnValue(emptySummary);
        await screen.update(panel(true, true));
        expect(screen.findByTestId('session-running-programs-empty')).not.toBeNull();
        expect(screen.findByTestId('session-running-programs-pill')).toBeNull();
    });

    it('marks a guest’s open program list as last known until the same rows are refreshed', async () => {
        inventoryGeneration = null;
        inventoryRefreshState = 'unavailable';
        const readySummary = {
            runningCount: 1,
            ports: [],
            programs: [{ id: 'guest-worker', label: 'Worker', pid: 2101, ports: [] }],
        };
        sessionSummaryMock.mockReturnValue(readySummary);
        const panel = () => (
            <SessionHeaderRunningProgramsPill sessionId="sess-1" paneScopeId="session:sess-1"
                serverId="server-1" machineId="machine-1" available open fromOverflow onOpenChange={() => {}} />
        );
        const screen = await renderScreen(panel());
        expect(screen.findByTestId('session-program-row-guest-worker')).not.toBeNull();
        expect(screen.findByTestId('session-running-programs-last-known')).toBeNull();

        const failedSummary = { ...readySummary, refreshUnavailable: true as const };
        sessionSummaryMock.mockReturnValue(failedSummary);
        await screen.update(panel());
        expect.soft(screen.findByTestId('session-running-programs-pill')?.props.accessibilityLabel)
            .toContain(t('localServices.rowStatus.lastKnown'));
        expect.soft(screen.findByTestId('session-running-programs-last-known')).not.toBeNull();
        expect(screen.findByTestId('session-program-row-guest-worker')).not.toBeNull();

        sessionSummaryMock.mockReturnValue(readySummary);
        await screen.update(panel());
        expect(screen.findByTestId('session-running-programs-last-known')).toBeNull();
        expect(screen.findByTestId('session-program-row-guest-worker')).not.toBeNull();
    });

    it.each([false, true])('explains the guest’s hidden worker with a listener present: %s', async (withListener) => {
        inventoryGeneration = null;
        inventoryRefreshState = 'unavailable';
        const target = launchTargetFixture({ id: 'guest-listener', title: 'Guest listener', source: 'inventory_entry',
            actions: ['open_preview', 'register_preview'] });
        const listener = {
            id: target.id, scope: 'thisSession', title: target.title, appName: target.title, status: 'running', scheme: 'http',
            port: 4321, portLabel: ':4321', host: 'localhost', workspaceLabel: '/guest',
            processLabel: null, reasonCode: null, sourceLabel: 'localServices.source.detected',
            primaryAction: { kind: 'open', openTarget: target }, target, internal: false,
        } satisfies ServiceRow;
        const foreignListener = { ...listener, id: 'owner-listener', title: 'Owner listener', appName: 'Owner listener', scope: 'workspace' } satisfies ServiceRow;
        const worker = {
            ...listener, id: 'guest-worker', title: 'Guest worker', appName: 'Guest worker', primaryAction: null,
            scheme: null, port: undefined, portLabel: null, host: null,
            target: launchTargetFixture({ id: 'guest-worker', title: 'Guest worker', source: 'managed_service', actions: ['manage'] }),
        } satisfies ServiceRow;
        sessionSummaryMock.mockImplementation(({ enabled }) => enabled
            ? withListener ? { runningCount: 2, ports: [4321] } : { runningCount: 1, ports: [] }
            : null);
        buildRowsMock.mockReturnValue(withListener ? [worker, listener, foreignListener] : [worker, foreignListener]);
        const screen = await renderScreen(
            <ProgramsHeader sessionId="sess-1" paneScopeId="session:sess-1" serverId="server-1" machineId="machine-1" />,
        );
        expect(screen.getTextContent()).toBe(withListener ? '1 preview' : 'Something is running');
        await screen.pressByTestIdAsync('session-running-programs-pill');
        expect(screen.findByTestId('session-running-programs-unlisted')).not.toBeNull();
        expect(screen.findByTestId('session-program-row-guest-worker')).toBeNull();
        expect(screen.findByTestId('session-running-programs-empty')).toBeNull();
        expect(screen.findByTestId('session-program-row-owner-listener')).toBeNull();
        expect(screen.findByTestId('session-running-programs-stop-all')).toBeNull();
        expect(screen.findByTestId('session-program-stop-guest-listener')).toBeNull();
        expect(screen.findByTestId('session-program-restart-guest-listener')).toBeNull();
        if (withListener) {
            await screen.pressByTestIdAsync('session-program-open-preview-guest-listener');
            expect(openInBrowserMock).toHaveBeenCalledWith(target);
        }
    });

    it.each(['second address', 'managed preview'] as const)('explains a hidden guest worker alongside a %s', async (extra) => {
        inventoryGeneration = null;
        inventoryRefreshState = 'unavailable';
        const target = launchTargetFixture({ id: 'guest-listener', title: 'Guest listener', source: 'inventory_entry',
            actions: ['open_preview', 'register_preview'] });
        const listener = {
            id: target.id, scope: 'thisSession', title: target.title, appName: target.title, status: 'running', scheme: 'http',
            port: 4321, portLabel: ':4321', host: '127.0.0.1', workspaceLabel: '/guest',
            processLabel: null, reasonCode: null, sourceLabel: 'localServices.source.detected',
            primaryAction: { kind: 'open', openTarget: target }, target, internal: false,
        } satisfies ServiceRow;
        const extraTarget = extra === 'second address'
            ? { ...target, id: 'extra', title: 'IPv6 listener' }
            : launchTargetFixture({ id: 'extra', title: 'Managed preview', source: 'managed_service', actions: ['open_preview'] });
        const extraListener = {
            ...listener, id: extraTarget.id, title: extraTarget.title, appName: extraTarget.title, target: extraTarget,
            primaryAction: { kind: 'open', openTarget: extraTarget },
            ...(extra === 'second address' ? { host: '::1' } : { port: 8080, portLabel: ':8080' }),
        } satisfies ServiceRow;
        sessionSummaryMock.mockReturnValue({ runningCount: 2, ports: [4321] });
        buildRowsMock.mockReturnValue([listener, extraListener]);
        const screen = await renderScreen(
            <ProgramsHeader sessionId="sess-1" paneScopeId="session:sess-1" serverId="server-1" machineId="machine-1" />,
        );
        await screen.pressByTestIdAsync('session-running-programs-pill');
        expect(screen.findByTestId('session-program-row-extra')).not.toBeNull();
        expect(screen.findByTestId('session-running-programs-unlisted')).not.toBeNull();
    });

    it.each([
        ['first load', null, 'refreshing', false],
        ['first read failure', null, 'error', false],
        ['offline before the first read', null, 'idle', true],
        ['watch failure after a read', 1, 'error', false],
    ] as const)('keeps owner controls and omits the guest notice during %s', async (_label, generation, refreshState, offline) => {
        inventoryGeneration = generation;
        inventoryRefreshState = refreshState;
        if (offline) machinePresence = { ...onlinePresence, reachability: 'unreachable', lastSeenAt: Date.now() };
        // The computer names the programs to everybody who opens the panel, its owner included.
        sessionSummaryMock.mockImplementation(({ includePrograms }) => ({ runningCount: 2, ports: [4321], ...(includePrograms ? { programs: [] } : {}) }));
        const terminalView = { kind: 'terminal_view', machineId: 'machine-1', terminalId: 'term', terminalKey: 'key', cwd: '/repo', sessionId: 'sess-1' } as const;
        const target = launchTargetFixture({ id: 'managed', title: 'Managed', source: 'managed_service',
            actions: ['manage'], terminalView });
        const row = {
            id: target.id, scope: 'thisSession', title: target.title, appName: target.title, status: 'running', scheme: 'http',
            port: 4321, portLabel: ':4321', host: 'localhost', workspaceLabel: '/repo',
            processLabel: null, reasonCode: null, sourceLabel: 'localServices.source.managed',
            primaryAction: null, target, internal: false,
        } satisfies ServiceRow;
        buildRowsMock.mockReturnValue([row, { ...row, id: 'failed', status: 'failed' }]);
        const screen = await renderScreen(
            <ProgramsHeader sessionId="sess-1" paneScopeId="session:sess-1" serverId="server-1" machineId="machine-1" />,
        );
        await screen.pressByTestIdAsync('session-running-programs-pill');
        expect(screen.findByTestId('session-running-programs-unlisted')).toBeNull();
        expect(screen.findByTestId('session-program-stop-managed')).not.toBeNull();
        expect(screen.findByTestId('session-program-restart-failed')).not.toBeNull();
        expect(screen.findByTestId('session-program-show-output-failed')).not.toBeNull();
    });

    it('waits for the first successful read before showing an empty list from overflow', async () => {
        const panel = () => <SessionHeaderRunningProgramsPill sessionId="sess-1" paneScopeId="session:sess-1"
            serverId="server-1" machineId="machine-1" available open fromOverflow onOpenChange={() => {}} />;
        inventoryGeneration = null;
        const screen = await renderScreen(panel());
        expect.soft(screen.getTextContent()).toContain(t('localServices.inventory.loadingTitle'));
        expect.soft(screen.findByTestId('session-running-programs-empty')).toBeNull();
        inventoryRefreshState = 'refreshing';
        await screen.update(panel());
        expect.soft(screen.findByTestId('session-running-programs-empty')).toBeNull();
        inventoryGeneration = 1;
        inventoryRefreshState = 'idle';
        await screen.update(panel());
        expect(screen.findHostByTestId('session-running-programs-empty')).not.toBeNull();
    });

    it('keeps the known exit visible when the first inventory read fails', async () => {
        inventoryGeneration = null;
        inventoryRefreshState = 'error';
        sessionSummaryMock.mockReturnValue({ runningCount: 0, exitedCount: 1, ports: [] });
        const screen = await renderScreen(
            <SessionHeaderRunningProgramsPill sessionId="sess-1" paneScopeId="session:sess-1"
                serverId="server-1" machineId="machine-1" available open fromOverflow onOpenChange={() => {}} />,
        );
        const bodyText = screen.getTextContent();
        expect.soft(bodyText).toContain(t('localServices.inventory.errorTitle'));
        expect.soft(bodyText).toContain(`1 ${t('localServices.runningPrograms.exited', { count: 1 })}`);
        expect(screen.findByTestId('session-running-programs-empty')).toBeNull();
        expect(screen.findByTestId('session-running-programs-unlisted')).toBeNull();
    });

    it('explains an offline first open and makes the failed program output available after reconnect', async () => {
        const panel = () => <SessionHeaderRunningProgramsPill sessionId="sess-1" paneScopeId="session:sess-1"
            serverId="server-1" machineId="machine-1" available open fromOverflow onOpenChange={() => {}} />;
        inventoryGeneration = null;
        machinePresence = { ...onlinePresence, reachability: 'unreachable' };
        const screen = await renderScreen(panel());
        expect.soft(screen.getTextContent()).toContain(t('localServices.runningPrograms.offlineTitle', { machine: 'devbox' }));
        expect.soft(screen.findByTestId('session-running-programs-empty')).toBeNull();
        expect(useLiveFeedsMock).toHaveBeenLastCalledWith(expect.objectContaining({ observe: false }));

        machinePresence = onlinePresence;
        inventoryRefreshState = 'refreshing';
        await screen.update(panel());
        expect.soft(screen.getTextContent()).toContain(t('localServices.inventory.loadingTitle'));
        expect(useLiveFeedsMock).toHaveBeenLastCalledWith(expect.objectContaining({ observe: true }));

        inventoryGeneration = 1;
        inventoryRefreshState = 'idle';
        recordedProgramFailures = [{ terminalId: 'failed-terminal', terminalKey: 'recorded-command',
            sessionId: 'sess-1', cwd: '/repo', ended: true, exit: { exitCode: 17, signal: null } }];
        await screen.update(panel());
        expect(screen.findByTestId('session-running-programs-disconnected')).toBeNull();
        await screen.pressByTestIdAsync('session-program-show-output-terminal:failed-terminal');
        expect(onShowServiceTerminalMock).toHaveBeenCalledWith({ terminalView: expect.objectContaining({ terminalId: 'failed-terminal' }) });
    });

    it('keeps last-known Session workers visible when the machine is unreachable and disables Stop', async () => {
        machinePresence = { ...onlinePresence, reachability: 'unreachable', lastSeenAt: Date.now() - 240_000 };
        sessionSummaryMock.mockReturnValue({ runningCount: 1, ports: [] });
        backgroundPrograms = [{ id: 'worker-occurrence', sessionId: 'sess-1', pid: 4101, command: 'sleep 600', label: 'Worker', status: 'running', workspacePath: '/repo', ports: [] }];
        const screen = await renderScreen(
            <ProgramsHeader
                sessionId="sess-1" paneScopeId="session:sess-1"
                serverId="server-1"
                machineId="machine-1"
            />,
        );

        await screen.pressByTestIdAsync('session-running-programs-pill');
        expect(screen.findByTestId('session-program-row-worker-occurrence')).not.toBeNull();
        expect(screen.findByTestId('session-running-programs-disconnected')).not.toBeNull();
        expect(screen.getTextContent()).toContain(t('localServices.runningPrograms.disconnectedLastSeen', { count: 1, age: formatElapsedDuration(240_000) }));
        expect(screen.findByTestId('session-program-stop-worker-occurrence')?.props.disabled).toBe(true);
        // The list names the offline Machine and keeps Stop all disabled.
        expect(screen.getTextContent()).toContain(t('localServices.runningPrograms.subtitleOnMachine', { machine: 'devbox' }));
        expect(screen.getTextContent()).toContain(t('localServices.runningPrograms.offlineTitle', { machine: 'devbox' }));
        expect(screen.findHostByTestId('session-running-programs-stop-all')?.props.disabled).toBe(true);
    });

    it('mounts entryActions.review, omits a missing PID, and hides Restart for healthy programs', async () => {
        const { View } = await import('react-native');
        mockReviewElement = React.createElement(View, { testID: 'local-service-review-marker' });
        sessionSummaryMock.mockReturnValue({ runningCount: 1, ports: [] });
        buildRowsMock.mockReturnValue([
            {
                id: 'svc-detected',
                scope: 'thisSession',
                title: 'detected-http',
                appName: 'detected-http',
                portLabel: ':8080',
                scheme: 'http',
                host: '127.0.0.1',
                workspaceLabel: '/repo',
                processLabel: 'node server.js',
                addressLabel: 'http://127.0.0.1:8080',
                sourceLabel: 'localServices.source.detected',
                status: 'running',
                reasonCode: null,
                primaryAction: null,
                target: launchTargetFixture({ id: 'svc-detected', title: 'detected-http', source: 'inventory_entry', actions: ['open', 'terminate_detected'] }),
                internal: false,
            },
            {
                id: 'svc-launcher',
                scope: 'thisSession',
                title: 'dev-script',
                appName: 'dev-script',
                portLabel: ':3000',
                scheme: 'http',
                host: '127.0.0.1',
                workspaceLabel: '/repo',
                processLabel: 'yarn dev',
                addressLabel: 'http://127.0.0.1:3000',
                sourceLabel: 'localServices.source.packageScript',
                status: 'running',
                reasonCode: null,
                primaryAction: null,
                target: launchTargetFixture({ id: 'svc-launcher', title: 'dev-script', source: 'package_script', actions: ['start'] }),
                internal: false,
            },
            {
                id: 'svc-managed',
                scope: 'thisSession',
                title: 'managed-api',
                appName: 'managed-api',
                portLabel: ':4000',
                scheme: 'http',
                host: '127.0.0.1',
                workspaceLabel: '/repo',
                processLabel: 'api',
                addressLabel: 'http://127.0.0.1:4000',
                sourceLabel: 'localServices.source.managed',
                status: 'running',
                reasonCode: null,
                primaryAction: null,
                target: launchTargetFixture({ id: 'svc-managed', title: 'managed-api', source: 'managed_service', actions: ['manage'] }),
                internal: false,
            },
        ]);

        const screen = await renderScreen(
            <ProgramsHeader
                sessionId="sess-1" paneScopeId="session:sess-1"
                serverId="server-1"
                machineId="machine-1"
            />,
        );

        // entryActions.review MUST be mounted
        expect(screen.findByTestId('local-service-review-marker')).not.toBeNull();

        // Open popover to inspect rows and trigger Restart
        await act(async () => {
            await screen.pressByTestIdAsync('session-running-programs-pill');
        });

        expect(screen.getTextContent()).not.toContain('PID 0');

        expect(screen.findByTestId('session-program-restart-svc-detected')).toBeNull();
        expect(screen.findByTestId('session-program-restart-svc-launcher')).toBeNull();
        expect(screen.findByTestId('session-program-restart-svc-managed')).toBeNull();
        expect(onStartLauncherTargetMock).not.toHaveBeenCalled();
        expect(onRestartManagedServiceMock).not.toHaveBeenCalled();
    });

    it('stops only offered programs in parallel when Stop all is pressed', async () => {
        sessionSummaryMock.mockReturnValue({ runningCount: 1, ports: [] });
        buildRowsMock.mockReturnValue([
            {
                id: 'svc-managed-1',
                scope: 'thisSession',
                title: 'managed-api',
                appName: 'managed-api',
                portLabel: ':4000',
                scheme: 'http',
                host: '127.0.0.1',
                workspaceLabel: '/repo',
                processLabel: 'api',
                addressLabel: 'http://127.0.0.1:4000',
                sourceLabel: 'localServices.source.managed',
                status: 'running',
                reasonCode: null,
                primaryAction: null,
                target: launchTargetFixture({ id: 'svc-managed-1', title: 'managed-api', source: 'managed_service', actions: ['manage'] }),
                internal: false,
            },
            {
                id: 'svc-detected-1',
                scope: 'thisSession',
                title: 'detected-http',
                appName: 'detected-http',
                portLabel: ':8080',
                scheme: 'http',
                host: '127.0.0.1',
                workspaceLabel: '/repo',
                processLabel: 'node server.js',
                addressLabel: 'http://127.0.0.1:8080',
                sourceLabel: 'localServices.source.detected',
                status: 'running',
                reasonCode: null,
                primaryAction: null,
                target: launchTargetFixture({ id: 'svc-detected-1', title: 'detected-http', source: 'inventory_entry', actions: ['open', 'terminate_detected'],
                    sourceClass: { kind: 'inventory_entry', inventoryEntryId: 'native-detected-1' } }),
                internal: false,
            },
            {
                id: 'svc-observed',
                scope: 'thisSession',
                title: 'observed-http',
                appName: 'observed-http',
                portLabel: null,
                scheme: null,
                host: null,
                workspaceLabel: '/repo',
                processLabel: null,
                sourceLabel: 'localServices.source.detected',
                status: 'running',
                reasonCode: null,
                primaryAction: null,
                target: launchTargetFixture({ id: 'svc-observed', title: 'observed-http', source: 'inventory_entry', actions: ['open'],
                    sourceClass: { kind: 'inventory_entry', inventoryEntryId: 'native-observed' } }),
                internal: false,
            },
        ]);

        let resolveManaged!: () => void;
        let resolveDetected!: () => void;
        onStopManagedServiceMock.mockImplementation(
            () => new Promise<void>((r) => { resolveManaged = r; }),
        );
        onTerminateDetectedServiceMock.mockImplementation(
            () => new Promise<void>((r) => { resolveDetected = r; }),
        );

        const screen = await renderScreen(
            <ProgramsHeader
                sessionId="sess-1" paneScopeId="session:sess-1"
                serverId="server-1"
                machineId="machine-1"
            />,
        );

        await act(async () => {
            await screen.pressByTestIdAsync('session-running-programs-pill');
        });

        await act(async () => {
            await screen.pressByTestIdAsync('session-running-programs-stop-all');
        });

        expect(screen.findByTestId('session-program-row-svc-observed')).not.toBeNull();
        expect.soft(screen.findByTestId('session-program-stop-svc-observed')).toBeNull();
        expect.soft(screen.findByTestId('session-program-action-failure-svc-observed')).toBeNull();
        expect(screen.findByTestId('session-program-stop-svc-managed-1')).not.toBeNull();
        expect(screen.findByTestId('session-program-stop-svc-detected-1')).not.toBeNull();

        // Both handlers must have been triggered concurrently without waiting for the first to settle.
        expect(onStopManagedServiceMock).toHaveBeenCalledTimes(1);
        expect(onTerminateDetectedServiceMock).toHaveBeenCalledExactlyOnceWith({
            kind: 'background_program', id: 'native-detected-1', sessionId: 'sess-1',
        });

        await act(async () => {
            resolveManaged();
            resolveDetected();
        });
    });

    it('opens either port of one Program before scheme detection and stops the exact Session program', async () => {
        const inventoryId = 'listener-1';
        const backgroundId = 'bg:sess-1:term-1:7711';
        const target = launchTargetFixture({ id: `inventory:${inventoryId}`, title: 'HTTP worker', source: 'inventory_entry', actions: ['open'],
            sourceClass: { kind: 'inventory_entry', inventoryEntryId: inventoryId } });
        const secondaryTarget = launchTargetFixture({ id: 'inventory:listener-2', title: 'HTTP worker auxiliary listener', source: 'inventory_entry', actions: ['open'],
            sourceClass: { kind: 'inventory_entry', inventoryEntryId: 'listener-2' } });
        const otherTarget = launchTargetFixture({ id: 'inventory:listener-3', title: 'Admin server', source: 'inventory_entry', actions: ['open'],
            sourceClass: { kind: 'inventory_entry', inventoryEntryId: 'listener-3' } });
        const { buildLocalServiceRows } = await vi.importActual<typeof import('@/sync/domains/local/services/serviceRow')>(
            '@/sync/domains/local/services/serviceRow',
        );
        const launchTargets = ([[otherTarget, 7070], [target, 8080], [secondaryTarget, 9090]] as const).map<ServiceRow['target']>(([entry, port]) => ({
            ...entry, sessionId: 'sess-1', subtitle: `127.0.0.1:${port}`, actions: ['register_preview'],
        }));
        buildRowsMock.mockReturnValue(buildLocalServiceRows({
            inventoryRows: [], launchTargets, sessionId: 'sess-1', scope: 'workspace',
        }));
        sessionSummaryMock.mockReturnValue({ runningCount: 3, ports: [7070, 8080, 9090] });
        backgroundPrograms = [{ id: backgroundId, sessionId: 'sess-1', terminalId: 'term-1', restartTerminalKey: 'web',
            workspacePath: '/repo', pid: 7711, command: 'node server.js', label: 'node', status: 'running',
            ports: [{ port: 8080, inventoryId, address: '127.0.0.1', addressLabel: ':8080', protocol: 'tcp' },
                { port: 9090, inventoryId: 'listener-2', address: '127.0.0.1', addressLabel: ':9090', protocol: 'tcp' }] },
        { id: 'bg:admin', sessionId: 'sess-1', workspacePath: '/repo', pid: 7733, command: 'node admin.js',
            label: 'node', status: 'running',
            ports: [{ port: 7070, inventoryId: 'listener-3', address: '127.0.0.1', addressLabel: ':7070', protocol: 'tcp' }] },
        { id: 'bg:raw', sessionId: 'sess-1', terminalId: 'raw', workspacePath: '/repo', pid: 7722, command: 'node raw.js',
            label: 'Raw worker', status: 'running', ports: [] }];
        const screen = await renderScreen(<ProgramsHeader
            sessionId="sess-1" paneScopeId="session:sess-1" serverId="server-1" machineId="machine-1"
        />);

        expect(screen.findByTestId('session-running-programs-pill')?.props.accessibilityLabel)
            .toBe(t('localServices.runningPrograms.runningWithPortsA11y', { count: 3, ports: ':7070 :8080 :9090' }));
        await screen.pressByTestIdAsync('session-running-programs-pill');
        expect(screen.getTextContent()).toContain('HTTP worker');
        expect(screen.getTextContent()).toContain('Admin server');
        expect(screen.getTextContent()).toContain('Raw worker');
        expect(screen.getTextContent()).not.toContain('HTTP worker auxiliary listener');
        openInBrowserMock.mockResolvedValue({ status: 'succeeded' });
        await screen.pressByTestIdAsync(`session-program-open-preview-${otherTarget.id}`);
        expect(openInBrowserMock).toHaveBeenLastCalledWith(launchTargets[0]);
        openInBrowserMock.mockResolvedValueOnce({ status: 'denied', reasonCode: 'preview_unavailable' });
        await screen.pressByTestIdAsync(`session-program-open-preview-${target.id}-${target.id}`);
        expect(openInBrowserMock).toHaveBeenLastCalledWith(launchTargets[1]);
        await screen.pressByTestIdAsync(`session-program-open-preview-${target.id}-${secondaryTarget.id}`);
        expect(openInBrowserMock).toHaveBeenLastCalledWith(launchTargets[2]);
        expect(screen.findByTestId(`session-program-stop-${secondaryTarget.id}`)).toBeNull();
        await screen.pressByTestIdAsync(`session-program-restart-${target.id}`);
        expect(onRestartBackgroundProgramMock).toHaveBeenCalledExactlyOnceWith({ terminalId: 'term-1', terminalKey: 'web', sessionId: 'sess-1' });
        expect(screen.findByTestId('session-program-restart-bg:raw')).toBeNull();
        expect(screen.findByTestId('session-program-stop-bg:raw')).not.toBeNull();
        await screen.pressByTestIdAsync(`session-program-stop-${target.id}`);
        expect(onTerminateDetectedServiceMock).toHaveBeenCalledExactlyOnceWith({ kind: 'background_program', id: backgroundId, sessionId: 'sess-1' });
    });

    it('renders non-listening Session-owned background child processes alongside listening services and stops them cleanly', async () => {
        sessionSummaryMock.mockReturnValue({ runningCount: 1, ports: [] });
        backgroundPrograms = [
            {
                id: 'bg:sess-1:term-1:7711',
                sessionId: 'sess-1',
                terminalId: 'term-1',
                workspacePath: '/repo',
                pid: 7711,
                command: 'node scripts/worker.js',
                label: 'node worker.js',
                uptimeMs: 65_000,
                status: 'running',
                ports: [],
            },
            {
                id: 'bg:sess-other:term-2:9999',
                sessionId: 'sess-other',
                terminalId: 'term-2',
                workspacePath: '/other',
                pid: 9999,
                command: 'python other.py',
                label: 'python other.py',
                status: 'running',
                ports: [],
            },
        ];
        const screen = await renderScreen(
            <ProgramsHeader sessionId="sess-1" paneScopeId="session:sess-1" serverId="server-1" machineId="machine-1" />,
        );

        // Pill renders for the Session's non-listening background process even with 0 listening services
        const pill = screen.findByTestId('session-running-programs-pill');
        expect(pill).not.toBeNull();
        expect(screen.getTextContent()).toContain('1');

        await act(async () => {
            await screen.pressByTestIdAsync('session-running-programs-pill');
        });

        // Renders the Session-owned worker and excludes the foreign session's process
        expect(screen.getTextContent()).toContain('node worker.js');
        expect(screen.getTextContent()).toContain('PID 7711');
        expect(screen.getTextContent()).not.toContain('python other.py');

        // Stop passes the exact occurrence to the native Action.
        await act(async () => {
            await screen.pressByTestIdAsync('session-program-stop-bg:sess-1:term-1:7711');
        });
        expect(onTerminateDetectedServiceMock).toHaveBeenCalledExactlyOnceWith({
            kind: 'background_program', id: 'bg:sess-1:term-1:7711', sessionId: 'sess-1',
        });
    });

    it('shows the advancing age on reopening without a fresh inventory snapshot', async () => {
        const observedAt = 1_800_000_000_000;
        const clock = vi.spyOn(Date, 'now').mockReturnValue(observedAt + 120_000);
        try {
            const programs: SessionBackgroundProgramV1[] = [
                { id: 'bg:worker', sessionId: 'sess-1', workspacePath: '/repo', pid: 4120,
                    command: 'worker', label: 'Worker', status: 'running', uptimeMs: 65_000, ports: [] },
            ];
            const snapshot = { v: 1 as const, machineId: 'machine-1', generatedAt: observedAt,
                refreshState: 'idle' as const, entries: [], diagnostics: [], backgroundPrograms: programs };
            const held = applyLocalServiceInventorySnapshot(createLocalServiceInventoryState(), snapshot);
            backgroundPrograms = held.backgroundPrograms ?? [];
            inventoryGeneration = held.generatedAt;
            sessionSummaryMock.mockReturnValue({ runningCount: 1, ports: [] });
            const screen = await renderScreen(<ProgramsHeader
                sessionId="sess-1" paneScopeId="session:sess-1" serverId="server-1" machineId="machine-1" />);
            await screen.pressByTestIdAsync('session-running-programs-pill');
            expect(screen.getTextContent()).toContain(formatElapsedDuration(185_000));
            await screen.pressByTestIdAsync('session-running-programs-pill');
            clock.mockReturnValue(observedAt + 600_000);
            await screen.pressByTestIdAsync('session-running-programs-pill');
            expect(screen.getTextContent()).toContain(formatElapsedDuration(665_000));
            await screen.pressByTestIdAsync('session-running-programs-pill');
            const updated = applyLocalServiceInventorySnapshot(held, {
                ...snapshot, generatedAt: observedAt + 600_000, backgroundPrograms: [
                    { ...programs[0]!, uptimeMs: 665_000 },
                    { ...programs[0]!, id: 'bg:sibling', pid: 4121, label: 'Sibling', uptimeMs: 2_000 },
                ],
            });
            backgroundPrograms = updated.backgroundPrograms ?? [];
            inventoryGeneration = updated.generatedAt;
            await screen.pressByTestIdAsync('session-running-programs-pill');
            expect(screen.getTextContent()).toContain(formatElapsedDuration(665_000));
            expect(updated.backgroundPrograms?.[0]).toBe(held.backgroundPrograms?.[0]);

            await screen.pressByTestIdAsync('session-running-programs-pill');
            clock.mockReturnValue(observedAt + 1_200_000);
            await screen.pressByTestIdAsync('session-running-programs-pill');
            expect(screen.getTextContent()).toContain(formatElapsedDuration(1_265_000));
        } finally {
            clock.mockRestore();
        }
    });

    it('shows only this Session’s recorded failure code and opens or restarts its exact terminal', async () => {
        sessionSummaryMock.mockImplementation(({ includePrograms }) => ({ runningCount: 1, exitedCount: 1, ports: [],
            ...(includePrograms ? { programs: [{ id: 'bg:running', pid: 4101, label: 'Worker', ports: [] }] } : {}) }));
        onShowServiceTerminalMock.mockResolvedValue({ ok: true });
        onRestartBackgroundProgramMock.mockResolvedValue({ ok: true });
        backgroundPrograms = [{ id: 'bg:running', sessionId: 'sess-1', workspacePath: '/repo', pid: 4101, command: 'sleep', label: 'Worker', status: 'running', ports: [] }];
        const failure = { terminalId: 'failed-terminal', terminalKey: 'recorded-command', sessionId: 'sess-1', cwd: '/repo', ended: true, exit: { exitCode: 17, signal: null } };
        recordedProgramFailures = [failure, { ...failure, terminalId: 'foreign-terminal', sessionId: 'sess-other', exit: { exitCode: 19, signal: null } }];
        const screen = await renderScreen(<ProgramsHeader sessionId="sess-1" paneScopeId="session:sess-1" serverId="server-1" machineId="machine-1" />);

        await screen.pressByTestIdAsync('session-running-programs-pill');
        expect(screen.getTextContent()).toContain(t('localServices.runningPrograms.exitedWithCode', { code: 17 }));
        expect(screen.findByTestId('session-program-row-terminal:foreign-terminal')).toBeNull();
        await screen.pressByTestIdAsync('session-program-show-output-terminal:failed-terminal');
        expect(onShowServiceTerminalMock).toHaveBeenCalledExactlyOnceWith({ terminalView: {
            kind: 'terminal_view', machineId: 'machine-1', terminalId: 'failed-terminal', terminalKey: 'recorded-command', cwd: '/repo', sessionId: 'sess-1',
        } });
        await screen.pressByTestIdAsync('session-program-restart-terminal:failed-terminal');
        expect(onRestartBackgroundProgramMock).toHaveBeenCalledExactlyOnceWith({ terminalId: 'failed-terminal', terminalKey: 'recorded-command', sessionId: 'sess-1' });
    });
});
