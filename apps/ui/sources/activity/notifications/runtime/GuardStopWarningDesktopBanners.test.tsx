import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

import { renderScreen, waitForTestEvent } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import type { Session } from '@/sync/domains/state/storageTypes';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { GuardStopWarningPushDataV1Schema } from '@happier-dev/protocol/activity/webhookPayload';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createMachineGuardViewFixture } from '@/sync/domains/machines/guard/guardViewFixtures';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { setScreenSharingPrivacyActive } from '@/desktop/capture/useNativeRecordingActive';

const os = vi.hoisted(() => {
    const listeners = new Set<() => void>();
    return { listeners, invoke: vi.fn(async (_command: string, _args?: unknown) => {
        if (_command === 'desktop_capture_read_state') return { status: 'idle' };
        for (const notify of listeners) notify();
    }) };
});
// Only native IPC and notification permission are replaced; the channel and producer run for real.
vi.mock('@/utils/platform/desktopHost', () => ({ isDesktopHost: () => true, desktopHostKind: () => 'tauri', getDesktopHostWindowLabel: () => 'main', invokeDesktopHost: os.invoke,
    listenDesktopHostEvent: async () => () => {} }));
vi.mock('@tauri-apps/plugin-notification', () => ({
    isPermissionGranted: async () => true, requestPermission: async () => 'granted', sendNotification: vi.fn(),
}));

installDisconnectedServerSocketBoundary();
const transport = vi.hoisted(() => ({ rpc: vi.fn() }));
// Only the Machine network boundary is replaced; the shared Guard store remains real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: transport.rpc }));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { machineGuardStore } = await import('@/sync/domains/machines/guard/machineGuardStore');
const { GuardStopWarningDesktopBanners } = await import('./GuardStopWarningDesktopBanners');
let homeId: string;
beforeEach(async () => {
    await homes.reset(); machineGuardStore.reset(); transport.rpc.mockReset();
    homeId = await homes.addHome({ name: 'Banner Home', serverUrl: 'https://guard-banner.test', accountId: 'owner', currentAccount: true });
    storage.getState().activateProfileScope({ serverId: homeId, accountId: 'owner' });
});

const before = storage.getState();
afterEach(async () => { machineGuardStore.reset(); setScreenSharingPrivacyActive(false); storage.setState(before); os.invoke.mockClear(); os.listeners.clear(); await homes.reset(); });

function stopping(stopAt: number): Session {
    return createSessionFixture({ id: 'tidy', active: true, serverId: homeId,
        metadata: { path: '/w', host: 'leeroy-mbp', homeDir: '/u', machineId: 'm', summary: { text: 'Tidy fixtures', updatedAt: 1 },
            sessionGuardStateV1: { v: 1, kind: 'stopping', stopAt, rule: 'idle_sessions' } } as Session['metadata'] });
}

function stoppingNamed(stopAt: number): Session {
    return createSessionFixture({ id: 'named', active: true, serverId: homeId,
        metadata: { path: '/w', host: 'leeroy-mbp', homeDir: '/u', machineId: 'm', name: 'Nightly sweep',
            sessionGuardStateV1: { v: 1, kind: 'stopping', stopAt, rule: 'idle_sessions' } } as Session['metadata'] });
}

describe('GuardStopWarningDesktopBanners', () => {
    it('demands Guard views only for visible Machines and admits a newly published visible Machine', async () => {
        const live = createMachineFixture({ id: 'banner-live', active: true, activeAt: Date.now() });
        const revoked = createMachineFixture({ id: 'banner-revoked', revokedAt: Date.now(), active: true, activeAt: Date.now() });
        const runner = createMachineFixture({ id: 'banner-runner', kind: 'ephemeral_session_runner', active: true, activeAt: Date.now() });
        const next = createMachineFixture({ id: 'banner-next', active: true, activeAt: Date.now() });
        transport.rpc.mockImplementation(async ({ payload }: { payload: Record<string, unknown> }) =>
            payload.since === undefined ? { changed: true, since: 1, view: createMachineGuardViewFixture() } : new Promise(() => {}));
        await publishMachineInventoryForTest({ serverId: homeId, accountId: 'owner' }, [live, revoked, runner]);
        const demand = vi.spyOn(machineGuardStore, 'demandView');
        const screen = await renderScreen(<GuardStopWarningDesktopBanners />);
        try {
            await vi.waitFor(() => expect(machineGuardStore.getView({ serverId: homeId, expectedAccountId: 'owner', machineId: live.id }).status).toBe('ready'));
            const demandedIds = () => [...new Set(demand.mock.calls.map(([key]) => key.machineId))].sort();
            expect(demandedIds()).toEqual([live.id]);
            await act(async () => {
                await publishMachineInventoryForTest({ serverId: homeId, accountId: 'owner' }, [live, revoked, runner, next]);
            });
            await vi.waitFor(() => expect(machineGuardStore.getView({ serverId: homeId, expectedAccountId: 'owner', machineId: next.id }).status).toBe('ready'));
            expect(demandedIds()).toEqual([live.id, next.id]);
        } finally { await screen.unmount(); demand.mockRestore(); }
    });

    it('visits zero Machine rows for Session-only publications while still announcing their warnings', async () => {
        const machines = Array.from({ length: 128 }, (_, index) => createMachineFixture({
            id: `banner-inventory-${index}`, active: true, activeAt: Date.now(),
        }));
        transport.rpc.mockImplementation(async ({ payload }: { payload: Record<string, unknown> }) =>
            payload.since === undefined ? { changed: true, since: 1, view: createMachineGuardViewFixture() } : new Promise(() => {}));
        await publishMachineInventoryForTest({ serverId: homeId, accountId: 'owner' }, machines);
        let listRowReads = 0;
        let recordRowEnumerations = 0;
        storage.setState(state => ({
            machineListByServerId: { ...state.machineListByServerId, [homeId]: new Proxy(state.machineListByServerId[homeId]!, {
                get(target, property, receiver) {
                    if (typeof property === 'string' && /^\d+$/.test(property)) listRowReads++;
                    return Reflect.get(target, property, receiver);
                },
            }) },
            machineRecordsByServerId: { ...state.machineRecordsByServerId, [homeId]: new Proxy(state.machineRecordsByServerId[homeId]!, {
                getOwnPropertyDescriptor(target, property) {
                    recordRowEnumerations++;
                    return Reflect.getOwnPropertyDescriptor(target, property);
                },
            }) },
        }));
        const screen = await renderScreen(<GuardStopWarningDesktopBanners />);
        const shows = () => os.invoke.mock.calls.filter(([command]) => command === 'desktop_notification_show');
        try {
            await vi.waitFor(() => expect(machines.every(machine => machineGuardStore.getView({
                serverId: homeId, expectedAccountId: 'owner', machineId: machine.id,
            }).status === 'ready')).toBe(true));
            listRowReads = 0;
            recordRowEnumerations = 0;
            const stopAt = Date.now() + 11 * 60_000;
            for (let publication = 0; publication < 3; publication++) {
                await act(async () => storage.setState({ sessions: {
                    'inventory-cost-session': { ...stopping(stopAt + publication * 60_000), id: 'inventory-cost-session' },
                } }));
                await vi.waitFor(() => expect(shows()).toHaveLength(publication + 1));
            }
            expect({ listRowReads, recordRowEnumerations }).toEqual({ listRowReads: 0, recordRowEnumerations: 0 });
        } finally { await screen.unmount(); }
    });

    it('announces terminal warnings away from the terminal view through the shared watch and exact terminal actions', async () => {
        let stopAt = Date.now() + 5 * 60_000;
        const terminal = { terminalId: 'desktop-terminal', terminalKey: 'machine-shell:m:1', label: 'Build shell',
            idleMs: 120_000, eligible: false, commandRunning: true, status: 'stops_at' as const, reasons: [] };
        transport.rpc.mockImplementation(async ({ method, payload }: { method: string; payload: Record<string, unknown> }) => {
            if (method === RPC_METHODS.DAEMON_GUARD_WATCH && payload.since === undefined) return { changed: true, since: stopAt,
                view: createMachineGuardViewFixture({ idleTerminals: [{ ...terminal, stopAt }] }) };
            if (method === RPC_METHODS.DAEMON_GUARD_WATCH) return new Promise(() => {});
            throw new Error(`unexpected ${method}`);
        });
        await publishMachineInventoryForTest({ serverId: homeId, accountId: 'owner' }, [createMachineFixture({ id: 'm',
            active: true, activeAt: Date.now(), storageMode: 'plain', isShared: false,
            metadata: { host: 'devbox', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/u/.happier', homeDir: '/u' },
            access: { role: 'manage', custodian: { accountId: 'owner', displayName: 'Owner' }, resourceMode: 'plain', accessState: 'ready' } })]);
        const screen = await renderScreen(<GuardStopWarningDesktopBanners />);
        const shows = () => os.invoke.mock.calls.filter(([command]) => command === 'desktop_notification_show');
        try {
            await vi.waitFor(() => expect(shows()).toHaveLength(1), { timeout: 1_000 });
            const notification = (shows()[0][1] as { notification: { accountId: string; data: unknown } }).notification;
            expect(notification.accountId).toBe('owner');
            const data = GuardStopWarningPushDataV1Schema.parse(notification.data);
            expect(data).toMatchObject({ rule: 'idle_terminals', terminalId: terminal.terminalId, machineId: 'm', stopAt,
                actions: { keepRunning: { input: { terminalId: terminal.terminalId } },
                    stopNow: { actionId: 'machines.terminal.close', input: { terminalId: terminal.terminalId } } } });
            const key = { serverId: homeId, expectedAccountId: 'owner', machineId: 'm' };
            await act(async () => { machineGuardStore.refreshMachine(key); });
            await vi.waitFor(() => expect(machineGuardStore.getView(key).pending).toBe(false));
            expect(shows()).toHaveLength(1);
            stopAt += 60_000;
            await act(async () => { machineGuardStore.refreshMachine(key); });
            await vi.waitFor(() => expect(shows()).toHaveLength(2));
        } finally { await screen.unmount(); }
    });

    it('announces the same warning separately after its Home changes Account', async () => {
        const stopAt = Date.now() + 8 * 60_000;
        storage.getState().activateProfileScope({ serverId: homeId, accountId: 'owner' });
        storage.setState({ sessions: { tidy: stopping(stopAt) } });
        const screen = await renderScreen(<GuardStopWarningDesktopBanners />);
        const shows = () => os.invoke.mock.calls.filter(([command]) => command === 'desktop_notification_show');
        await vi.waitFor(() => expect(shows()).toHaveLength(1));
        await act(async () => {
            await homes.switchAccount(homeId, 'replacement-owner', { currentAccount: true });
            storage.getState().activateProfileScope({ serverId: homeId, accountId: 'replacement-owner' });
            storage.setState({ sessions: { tidy: stopping(stopAt) } });
        });
        await vi.waitFor(() => expect(shows()).toHaveLength(2));
        const payloads = shows().map(([, args]) => (args as { notification: { identifier: string; accountId: string } }).notification);
        expect(payloads.map(payload => payload.accountId)).toEqual(['owner', 'replacement-owner']);
        expect(payloads[0].identifier).not.toBe(payloads[1].identifier);
        await screen.unmount();
    });

    it('omits recording-private guard banners while still announcing a public Session', async () => {
        const stopAt = Date.now() + 7 * 60_000;
        storage.setState({ sessions: { named: stoppingNamed(stopAt), tidy: stopping(stopAt) } });
        storage.getState().applySettingsLocal({ sessionListHiddenTagIdsWhileRecording: { [homeId]: ['private'] } });
        storage.getState().setSessionTagAssignmentsOptimistic(homeId, 'named', ['private']);
        setScreenSharingPrivacyActive(true);
        const screen = await renderScreen(<GuardStopWarningDesktopBanners />);
        await act(async () => { await Promise.resolve(); });
        const titles = os.invoke.mock.calls.filter(([command]) => command === 'desktop_notification_show')
            .map(([, args]) => (args as { notification: { title: string } }).notification.title);
        expect(titles).toHaveLength(1);
        expect(titles[0]).toContain('Tidy fixtures');
        expect(titles.join(' ')).not.toContain('Nightly sweep');
        await act(async () => { setScreenSharingPrivacyActive(false); });
        const restoredTitles = os.invoke.mock.calls.filter(([command]) => command === 'desktop_notification_show')
            .map(([, args]) => (args as { notification: { title: string } }).notification.title);
        expect(restoredTitles).toHaveLength(2);
        expect(restoredTitles[1]).toContain('Nightly sweep');
        await screen.unmount();
    });

    it('names a Session the way the list and header do, not only by its summary', async () => {
        storage.setState({ sessions: { named: stoppingNamed(Date.now() + 5 * 60_000) } } as never);
        const screen = await renderScreen(<GuardStopWarningDesktopBanners />);
        await act(async () => { await Promise.resolve(); });
        expect(os.invoke).toHaveBeenCalledWith('desktop_notification_show', { notification: expect.objectContaining({ title: 'Stopping “Nightly sweep” in 5 minutes' }) });
        await screen.unmount?.();
    });

    it('announces a coming guard stop once on this computer, naming the session and when', async () => {
        const stopAt = Date.now() + 5 * 60_000;
        storage.setState({ sessions: { tidy: stopping(stopAt) } } as never);
        const screen = await renderScreen(<GuardStopWarningDesktopBanners />);
        await act(async () => { await Promise.resolve(); });
        const shows = () => os.invoke.mock.calls.filter(([command]) => command === 'desktop_notification_show');
        expect(shows()).toHaveLength(1);
        expect(os.invoke).toHaveBeenCalledWith('desktop_notification_show', { notification: expect.objectContaining({ title: 'Stopping “Tidy fixtures” in 5 minutes',
            body: 'It finished its work and wakes on your next message. Keep it running from the session.',
            actions: [expect.objectContaining({ id: 'HAPPIER_GUARD_KEEP_RUNNING_V1' }), expect.objectContaining({ id: 'HAPPIER_GUARD_STOP_NOW_V1' })],
        }) });
        const first = shows()[0][1] as { notification: { identifier: string; data: unknown } };
        const { GuardStopWarningPushDataV1Schema } = await import('@happier-dev/protocol/activity/webhookPayload');
        expect(GuardStopWarningPushDataV1Schema.safeParse(first.notification.data).success).toBe(true);
        // The same warning again (any later store change) is not announced twice; a new stop time is.
        await act(async () => { storage.setState({ sessions: { tidy: stopping(stopAt) } } as never); });
        expect(shows()).toHaveLength(1);
        await act(async () => { storage.setState({ localSettings: { ...storage.getState().localSettings } }); });
        expect(shows()).toHaveLength(1);
        await act(async () => { storage.setState({ sessions: { tidy: stopping(stopAt + 3_600_000) } } as never); });
        await act(async () => {
            await waitForTestEvent(notify => {
                os.listeners.add(notify);
                return () => { os.listeners.delete(notify); };
            }, () => { expect(shows()).toHaveLength(2); });
        });
        await screen.unmount?.();
    });
});
