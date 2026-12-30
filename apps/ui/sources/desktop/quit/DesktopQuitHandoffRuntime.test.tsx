import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/*
 * Boundaries only: the native host bridge (the exit handoff arrives as an event and is finished by
 * commands), the system-task bridge (hsetup), the modal and text catalogues. The status parser,
 * shared status, saved Homes, session visibility and the quit decision run for real.
 */
const host = vi.hoisted(() => ({
    kind: 'electron' as 'tauri' | 'electron',
    pendingRecording: null as Record<string, unknown> | null,
    rejectDiscard: false,
    listeners: new Map<string, (payload: unknown) => void>(),
    invocations: [] as Array<{ command: string; args?: Record<string, unknown> }>,
}));
vi.mock('@/utils/platform/desktopHost', async () => {
    const actual = await vi.importActual<typeof import('@/utils/platform/desktopHost')>('@/utils/platform/desktopHost');
    return {
        ...actual,
        desktopHostKind: () => host.kind,
        isDesktopHost: () => true,
        invokeDesktopHost: async (command: string, args?: Record<string, unknown>) => {
            host.invocations.push(args ? { command, args } : { command });
            if (command === 'desktop_read_shutdown_state' && args?.listening) return host.pendingRecording;
            if (command === 'desktop_capture_discard' && host.rejectDiscard) throw 'file_io';
            return null;
        },
        listenDesktopHostEvent: async (event: string, handler: (payload: unknown) => void) => {
            host.listeners.set(event, handler);
            return () => host.listeners.delete(event);
        },
    };
});

const modal = vi.hoisted(() => ({ answer: 'keep' as 'keep' | 'stop', recordingChoice: null as string | null, asked: [] as string[], buttons: [] as string[] }));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({
        spies: {
            alertAsync: async (title, _message, buttons) => {
                modal.asked.push(title);
                if (title === 'screenCapture.recording.failedTitle') {
                    modal.buttons = buttons?.map((button) => button.text) ?? [];
                    buttons?.find((button) => button.text === modal.recordingChoice)?.onPress?.();
                    return;
                }
                const wanted = modal.answer === 'stop' ? 'destructive' : 'cancel';
                buttons?.find((button) => button.style === wanted)?.onPress?.();
            },
        },
    }).module;
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

type Start = { kind: string; params: Record<string, unknown> };
const tasks = vi.hoisted(() => ({ starts: [] as Start[], runner: null as unknown, failStop: false, nextId: 0, statusData: {} as Record<string, unknown> }));
vi.mock('@/components/systemTasks/systemTasksRuntime', () => ({ getSystemTasksRunner: () => tasks.runner }));

import { publishLocalDaemonStatus } from '@/components/settings/machines/localControl/localDaemonSharedState';
import { readLocalDaemonStatusData } from '@/components/settings/machines/localControl/useLocalDaemonControl';
import { createSystemTaskRunner } from '@/components/systemTasks/createSystemTaskRunner';
import type { SystemTaskRunner } from '@/components/systemTasks/types';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverProfiles';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { getStorage } from '@/sync/domains/state/storageStore';

import { DesktopQuitHandoffRuntime } from './DesktopQuitHandoffRuntime';

const setupListeners = new Map<string, { onResult: (payload: unknown) => void }>();

/** A fresh runner per test: its shared status and task ids start empty. */
function freshRunner(): SystemTaskRunner {
    const kinds = new Map<string, string>();
    return createSystemTaskRunner({
        bridge: {
            async start(spec) {
                tasks.starts.push(spec as Start);
                tasks.nextId += 1;
                const taskId = `task_${tasks.nextId}`;
                kinds.set(taskId, spec.kind);
                return taskId;
            },
            async subscribe(taskId, listenerSet) {
                const kind = kinds.get(taskId);
                // A setup run stays in flight until the test ends it.
                if (kind?.startsWith('setup.')) {
                    setupListeners.set(taskId, listenerSet);
                    return () => {};
                }
                const fails = tasks.failStop && kind === 'daemon.service.stop.v1';
                // A status read answers with this computer's current status (the app-open start re-reads it).
                const data = kind === 'daemon.service.status.v1' ? tasks.statusData : {};
                queueMicrotask(() => listenerSet.onResult(fails
                    ? { protocolVersion: 1, taskId, ok: false, error: { code: 'daemon_service_stop_failed', message: 'work.example.test kept running.' } }
                    : { protocolVersion: 1, taskId, ok: true, data: data as never }));
                return () => {};
            },
            async cancel() {},
            async respond() {},
        },
    });
}

const row = (relayUrl: string, extra: Record<string, unknown> = {}) => ({
    relayUrl,
    state: 'connected',
    appManaged: true,
    serviceTargetMode: 'pinned',
    actions: ['restart', 'stop'],
    ...extra,
});

function publishStatus(data: Record<string, unknown>) {
    tasks.statusData = data;
    const status = readLocalDaemonStatusData({ protocolVersion: 1, taskId: 'status', ok: true, data } as never);
    if (status) publishLocalDaemonStatus(tasks.runner as SystemTaskRunner, status);
}

/** The app is on the Home whose daemon reports this account, after Settings and Profile have loaded. */
function seeSessionsOfThisComputer() {
    getStorage().setState({ isDataReady: true, profile: { ...profileDefaults, id: 'acct_app' }, sessions: {} });
}

// Seed the facts the real Sync coverage reader consumes after an ordinary list settles.
let restoreHomeListCoverage: (() => void) | undefined;
async function publishCompletedHomeList(rows: SessionListRenderableSession[] = []) {
    const { sync } = await import('@/sync/syncEngine');
    const activeHome = getActiveServerSnapshot();
    const snapshot = Reflect.get(sync, 'hasFetchedSessionsSnapshotForActiveServer');
    const appliedTarget = Reflect.get(sync, 'appliedServerTarget');
    restoreHomeListCoverage = () => {
        Reflect.set(sync, 'hasFetchedSessionsSnapshotForActiveServer', snapshot);
        Reflect.set(sync, 'appliedServerTarget', appliedTarget);
    };
    Reflect.set(sync, 'hasFetchedSessionsSnapshotForActiveServer', true);
    Reflect.set(sync, 'appliedServerTarget', activeHome);
    getStorage().getState().applyServerScopedSessionListRows(activeHome.serverId, rows, { source: 'ordinary', mode: 'replace' });
    getStorage().setState({ concurrentSessionListCacheByServerId: {
        [activeHome.serverId]: { serverName: 'Home', listObservation: { phase: 'ready', lastSuccessAt: 1 } },
    } });
}

const stops = () => tasks.starts.filter((start) => start.kind === 'daemon.service.stop.v1');

async function quit(payload: unknown) {
    const screen = await renderScreen(<DesktopQuitHandoffRuntime />);
    await act(async () => {
        host.listeners.get('desktop_app_exit_requested')?.(payload);
        for (let i = 0; i < 20; i += 1) await Promise.resolve();
    });
    await vi.waitFor(() => expect(host.invocations.some((call) => call.command === 'desktop_finish_shutdown')).toBe(true));
    await act(async () => screen.tree.unmount());
}

const baseStatus = {
    serviceInstalled: true,
    daemonRunning: true,
    needsAuth: false,
    machineId: 'machine_here',
    daemonServerUrl: 'https://home.example.test',
    daemonAccountId: 'acct_app',
    serviceRowsComplete: true,
    runningManagedServiceCount: 1,
};
const initialStorage = getStorage().getState();

describe('DesktopQuitHandoffRuntime (R16 a)', () => {
    beforeEach(async () => {
        await seedPersistedHomeProfilesForTests({ activeServerId: 'home', profiles: [
            { id: 'home', name: 'home', serverUrl: 'https://home.example.test', createdAt: 1, updatedAt: 1, lastUsedAt: 1 },
        ] });
        tasks.runner = freshRunner();
    });

    afterEach(() => {
        host.kind = 'electron';
        host.pendingRecording = null;
        host.rejectDiscard = false;
        modal.recordingChoice = null;
        modal.buttons = [];
        host.listeners.clear();
        host.invocations.length = 0;
        tasks.starts.length = 0;
        modal.asked.length = 0;
        modal.answer = 'keep';
        tasks.failStop = false;
        tasks.statusData = {};
        restoreHomeListCoverage?.();
        restoreHomeListCoverage = undefined;
        getStorage().setState(initialStorage, true);
    });

    it.each(['event', 'startup'] as const)('offers recording recovery from the native %s before deciding about services', async (delivery) => {
        host.kind = 'tauri';
        const pending = { recordingFailure: 'file_io', recordingRef: 'partial' };
        if (delivery === 'startup') host.pendingRecording = pending;
        modal.recordingChoice = 'settingsDesktop.tray.quit';
        publishStatus({ ...baseStatus, serviceAutostart: 'at-login' });
        const screen = await renderScreen(<DesktopQuitHandoffRuntime />);
        await act(async () => {
            if (delivery === 'event') host.listeners.get('desktop_app_exit_requested')?.(pending);
        });

        expect(modal.buttons).toContain('screenCapture.window.discard');
        expect(modal.buttons).not.toContain('screenCapture.failed.tryAgain');
        expect(host.invocations.filter(({ command }) => command === 'desktop_finish_shutdown')).toEqual([
            { command: 'desktop_finish_shutdown', args: { outcome: 'recordingQuit' } },
        ]);
        expect(host.invocations.some(({ command }) => command === 'desktop_capture_discard')).toBe(false);
        expect(stops()).toEqual([]);
        await act(async () => screen.tree.unmount());
    });

    it('offers Retry when the native recorder can retry only finalization', async () => {
        host.kind = 'tauri';
        modal.recordingChoice = 'screenCapture.failed.tryAgain';
        await quit({ recordingFailure: 'file_io', recordingRef: 'partial', recordingCanRetry: true });
        expect(host.invocations).toContainEqual({ command: 'desktop_finish_shutdown', args: { outcome: 'recordingRetry' } });
        expect(stops()).toEqual([]);
    });

    it.each([true, false])('acknowledges recording discard only on success (discard fails: %s)', async (rejectDiscard) => {
        host.kind = 'tauri';
        host.rejectDiscard = rejectDiscard;
        modal.recordingChoice = 'screenCapture.window.discard';
        const screen = await renderScreen(<DesktopQuitHandoffRuntime />);
        await act(async () => {
            host.listeners.get('desktop_app_exit_requested')?.({ recordingFailure: 'file_io', recordingRef: 'partial' });
        });

        expect(host.invocations.filter(({ command }) => command === 'desktop_capture_discard' || command === 'desktop_finish_shutdown')).toEqual([
            { command: 'desktop_capture_discard', args: { captureRef: 'partial' } },
            ...(rejectDiscard ? [] : [{ command: 'desktop_finish_shutdown', args: { outcome: 'recordingDiscard' } }]),
        ]);
        expect(stops()).toEqual([]);
        await act(async () => screen.tree.unmount());
    });

    it('starts the on-demand services once the app open proved that mode, through the one aggregate start (A13-03, R13C-F2)', async () => {
        publishStatus({ ...baseStatus, serviceAutostart: 'on-demand', serviceRows: [row('https://home.example.test', { state: 'offline', actions: ['start'] })] });
        const screen = await renderScreen(<DesktopQuitHandoffRuntime />);
        await vi.waitFor(() => expect(tasks.starts.some((start) => start.kind === 'daemon.service.start.v1')).toBe(true));
        const starts = tasks.starts.filter((entry) => entry.kind === 'daemon.service.start.v1');
        expect(starts).toHaveLength(1);
        expect(starts[0]!.params).toMatchObject({ onDemandOnly: true });
        expect(starts[0]!.params).not.toHaveProperty('relayUrl');
        await act(async () => screen.tree.unmount());
    });

    it('starts nothing as the app opens while the mode is unproven or the services start at login', async () => {
        const screen = await renderScreen(<DesktopQuitHandoffRuntime />);
        await act(async () => {
            publishStatus({ ...baseStatus, serviceAutostart: null, serviceRows: [row('https://home.example.test')] });
        });
        await act(async () => {
            publishStatus({ ...baseStatus, serviceAutostart: 'at-login', serviceRows: [row('https://home.example.test')] });
        });
        expect(tasks.starts.filter((entry) => entry.kind === 'daemon.service.start.v1')).toEqual([]);
        await act(async () => screen.tree.unmount());
    });

    it('keeps the tray and every service when the managed services start at login (A13-02)', async () => {
        publishStatus({ ...baseStatus, serviceAutostart: 'at-login', serviceRows: [row('https://home.example.test')] });
        await quit({ stopServices: false });
        expect(stops()).toEqual([]);
        expect(host.invocations.at(-1)).toEqual({ command: 'desktop_finish_shutdown', args: { outcome: 'menuBar' } });
    });

    it('quits from Welcome when the inventory confirms no managed service is running', async () => {
        host.kind = 'tauri';
        publishStatus({
            ...baseStatus,
            daemonRunning: false,
            serviceAutostart: 'at-login',
            runningManagedServiceCount: 0,
            serviceRows: [row('https://home.example.test', { state: 'offline', actions: ['start'] })],
        });
        await quit({ stopServices: false });
        expect(stops()).toEqual([]);
        expect(modal.asked).toEqual([]);
        expect(host.invocations).toEqual([
            { command: 'desktop_read_shutdown_state', args: { listening: true } },
            { command: 'desktop_finish_shutdown' },
            { command: 'desktop_read_shutdown_state', args: { listening: false } },
        ]);
    });

    it.each(['on-demand', 'at-login'])('keeps resolved unknown authoritative over persisted %s mode (A15-02)', async (persistedMode) => {
        publishStatus({ ...baseStatus, serviceAutostart: null, serviceRows: [row('https://home.example.test')] });
        seeSessionsOfThisComputer();
        await quit({ serviceAutostart: persistedMode });
        expect(stops()).toEqual([]);
        expect(modal.asked).toEqual([]);
        expect(host.invocations.at(-1)).toEqual({ command: 'desktop_finish_shutdown' });
    });

    it('asks before stopping services when only Settings and Profile have loaded', async () => {
        seeSessionsOfThisComputer();
        publishStatus({ ...baseStatus, serviceAutostart: 'on-demand', serviceRows: [row('https://home.example.test')] });
        await quit({ stopServices: false });
        expect(modal.asked).toEqual(['settingsDesktop.tray.quitStopUnknownTitle']);
        expect(stops()).toEqual([]);
    });

    it.each([
        { machineId: 'machine_here', expectedTitle: 'settingsDesktop.tray.quitStopTitle' },
        { machineId: null, expectedTitle: 'settingsDesktop.tray.quitStopUnknownTitle' },
    ])('asks before stopping when an active list row precedes Session details ($expectedTitle)', async ({ machineId, expectedTitle }) => {
        seeSessionsOfThisComputer();
        const activeRow = createSessionListRenderableSessionFixture({ active: true });
        await publishCompletedHomeList([{ ...activeRow, metadata: machineId && activeRow.metadata ? { ...activeRow.metadata, machineId } : null }]);
        publishStatus({ ...baseStatus, serviceAutostart: 'on-demand', serviceRows: [row('https://home.example.test')] });
        await quit({ stopServices: false });
        expect(modal.asked).toEqual([expectedTitle]);
        expect(stops()).toEqual([]);
    });

    it('stops without asking when every running managed service is the app\'s own and no session runs there', async () => {
        seeSessionsOfThisComputer();
        await publishCompletedHomeList();
        publishStatus({ ...baseStatus, serviceAutostart: 'on-demand', serviceRows: [row('https://home.example.test'), row('https://work.example.test', { state: 'offline', actions: ['start'] })] });
        await quit({ stopServices: false });
        expect(modal.asked).toEqual([]);
        expect(stops()).toHaveLength(1);
        expect(stops()[0]?.params).not.toHaveProperty('relayUrl');
        expect(host.invocations.at(-1)).toEqual({ command: 'desktop_finish_shutdown' });
    });

    it('asks when another Home\'s managed service is running, since its sessions are invisible here (A13-01)', async () => {
        seeSessionsOfThisComputer();
        publishStatus({ ...baseStatus, serviceAutostart: 'at-login', runningManagedServiceCount: 2, serviceRows: [row('https://home.example.test'), row('https://work.example.test')] });
        modal.answer = 'stop';
        await quit({ stopServices: true });
        expect(modal.asked).toEqual(['settingsDesktop.tray.quitStopUnknownTitle']);
        expect(stops()).toHaveLength(1);
    });

    it('asks when more managed services run than the app can see, even on its own Home (a default and a pin, A13-01)', async () => {
        seeSessionsOfThisComputer();
        publishStatus({ ...baseStatus, serviceAutostart: 'on-demand', runningManagedServiceCount: 2, serviceRows: [row('https://home.example.test')] });
        await quit({ stopServices: false });
        expect(modal.asked).toEqual(['settingsDesktop.tray.quitStopUnknownTitle']);
    });

    it('treats an incomplete inventory as unknown and asks (A13-01)', async () => {
        seeSessionsOfThisComputer();
        publishStatus({ ...baseStatus, serviceAutostart: 'on-demand', serviceRowsComplete: false, serviceRows: [row('https://home.example.test')] });
        await quit({ stopServices: false });
        expect(modal.asked).toEqual(['settingsDesktop.tray.quitStopUnknownTitle']);
        // Kept on purpose: nothing stops, and on-demand services have no menu bar to stay in.
        expect(stops()).toEqual([]);
        expect(host.invocations.at(-1)).toEqual({ command: 'desktop_finish_shutdown' });
    });

    it('keeps the tray when the person keeps services that start at login (C8 a)', async () => {
        publishStatus({ ...baseStatus, serviceAutostart: 'at-login', serviceRows: [row('https://home.example.test')] });
        await quit({ stopServices: true });
        expect(stops()).toEqual([]);
        expect(host.invocations.at(-1)).toEqual({ command: 'desktop_finish_shutdown', args: { outcome: 'menuBar' } });
    });

    it('never swallows a stop that failed: it says what kept running and stays in the menu bar (C8 b)', async () => {
        modal.answer = 'stop';
        tasks.failStop = true;
        publishStatus({ ...baseStatus, serviceAutostart: 'on-demand', serviceRows: [row('https://home.example.test')] });
        await quit({ stopServices: false });
        expect(stops()).toHaveLength(1);
        expect(modal.asked.at(-1)).toBe('settingsDesktop.tray.quitStopFailedTitle');
        expect(host.invocations.at(-1)).toEqual({ command: 'desktop_finish_shutdown', args: { outcome: 'menuBar' } });
    });

    it('decides from the mode the native side last persisted when this app open has not read one yet (C8 c)', async () => {
        await quit({ stopServices: false, serviceAutostart: 'at-login' });
        expect(stops()).toEqual([]);
        expect(host.invocations.at(-1)).toEqual({ command: 'desktop_finish_shutdown', args: { outcome: 'menuBar' } });
    });

    it('exits instead of staying in a menu bar the host does not have', async () => {
        publishStatus({ ...baseStatus, serviceAutostart: 'at-login', serviceRows: [row('https://home.example.test')] });
        await quit({ stopServices: false, menuBarSupported: false });
        expect(stops()).toEqual([]);
        expect(host.invocations.at(-1)).toEqual({ command: 'desktop_finish_shutdown' });
    });

    it('keeps the window when a stop failed, even on a host without a menu bar (N-9)', async () => {
        modal.answer = 'stop';
        tasks.failStop = true;
        publishStatus({ ...baseStatus, serviceAutostart: 'on-demand', serviceRows: [row('https://home.example.test')] });
        await quit({ stopServices: false, menuBarSupported: false });
        expect(modal.asked.at(-1)).toBe('settingsDesktop.tray.quitStopFailedTitle');
        expect(host.invocations.at(-1)).toEqual({ command: 'desktop_finish_shutdown', args: { outcome: 'menuBar' } });
    });

    it('stops without asking when nothing managed runs, even if the app sees no daemon (N-15)', async () => {
        // Not signed in, so no session list: nothing managed runs, so a stop ends no session either.
        publishStatus({ ...baseStatus, daemonRunning: false, serviceAutostart: 'on-demand', runningManagedServiceCount: 0, serviceRows: [row('https://home.example.test', { state: 'offline', actions: ['start'] })] });
        await quit({ stopServices: false });
        expect(modal.asked).toEqual([]);
        expect(stops()).toHaveLength(1);
    });

    it('waits for a setup run in flight, then starts the services that run left stopped (N-14, A14-05)', async () => {
        const runner = tasks.runner as SystemTaskRunner;
        // A setup run the app started and that is still going.
        const setupTaskId = await runner.start({ protocolVersion: 1, kind: 'setup.thisComputer.v1', params: { surface: 'desktop.ui', target: 'thisComputer', channel: 'stable' } } as never);
        publishStatus({
            ...baseStatus,
            serviceAutostart: 'on-demand',
            serviceRows: [row('https://home.example.test'), row('https://work.example.test', { state: 'offline', actions: ['start'] })],
        });
        const screen = await renderScreen(<DesktopQuitHandoffRuntime />);
        await act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
        expect(tasks.starts.filter((entry) => entry.kind === 'daemon.service.start.v1')).toEqual([]);

        // The setup run ends: the app-open start was not spent on it.
        await act(async () => {
            setupListeners.get(setupTaskId)?.onResult({ protocolVersion: 1, taskId: setupTaskId, ok: true, data: {} });
        });
        await vi.waitFor(() => expect(tasks.starts.filter((entry) => entry.kind === 'daemon.service.start.v1')).toHaveLength(1));
        await act(async () => screen.tree.unmount());
    });

});
