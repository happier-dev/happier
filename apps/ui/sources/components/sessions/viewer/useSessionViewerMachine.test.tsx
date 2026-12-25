import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { act, createSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { createAnsweredMachineFixture, createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { clearMachineRequestReachabilityForTest } from '@/sync/domains/machines/reachability/machineReachability';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { getStorage } = await import('@/sync/domains/state/storage');
const { useSessionViewerMachine, resolveSessionViewerMachineName } = await import('./useSessionViewerMachine');
const { useSessionMachineNotShared, useSessionWorkspaceNotShared } = await import('@/components/sessions/model/useSessionMachineTarget');
const { useSessionComputerScreen } = await import('@/components/computer/useSessionComputerScreen');
const { useOpenSessionComputerScreen } = await import('@/components/computer/useOpenSessionComputerScreen');
const { SessionViewerControllerProvider } = await import('./SessionViewerControllerProvider');
const { useOptionalSessionViewerController } = await import('./SessionViewerController');

const initialStorage = getStorage().getState();
const serverId = 'srv_viewer_machine';

beforeEach(async () => {
    await home.reset();
    await home.addHome({ name: 'Viewer Home', serverUrl: 'https://viewer-machine.example.test',
        serverIdentityId: serverId, accountId: 'account' });
});
afterEach(async () => { standardCleanup(); clearMachineRequestReachabilityForTest(); getStorage().setState(initialStorage, true); await home.reset(); });

function seed(machineSeed: Parameters<typeof createAnsweredMachineFixture>[0] | null, create = createAnsweredMachineFixture) {
    const machineId = machineSeed?.id ?? 'm1';
    const session = createSessionFixture({ id: 's1', serverId, active: true, metadata: { machineId, path: '/repo', host: 'host-1' } });
    const machine = machineSeed ? create({ id: machineId, activeAt: Date.now(), ...machineSeed }) : null;
    getStorage().setState({
        sessions: { s1: session },
        machines: machine ? { [machineId]: machine } : {},
        machineListByServerId: { [serverId]: machine ? [machine] : [] },
    });
}

describe('the Machine name the viewer says', () => {
    it('opens a shared layout-1 Session from the Home Manage-only Computer binding without owner metadata', async () => {
        seed({});
        const session = getStorage().getState().sessions.s1!;
        getStorage().setState({ sessions: { s1: { ...session, metadataLayoutVersion: 1,
            metadata: null, ownerMetadataView: null,
            computerMachineBinding: { homeId: serverId, machineId: 'm1' } } } });
        function Wrapper(props: React.PropsWithChildren) {
            return React.createElement(SessionViewerControllerProvider, {
                sessionId: 's1', serverId, phone: false, canPresentSource: () => true, openDocked: vi.fn(),
            }, props.children);
        }
        const hook = await renderHook(() => useOpenSessionComputerScreen({ sessionId: 's1', serverId }), { wrapper: Wrapper });
        expect(hook.getCurrent()).not.toBeNull();
        await act(async () => getStorage().setState({ sessions: { s1: { ...session,
            metadataLayoutVersion: 1, metadata: null, ownerMetadataView: null,
            computerMachineBinding: { homeId: 'another-home', machineId: 'm1' } } } }));
        expect(hook.getCurrent()).toBeNull();
        await act(async () => getStorage().setState({ sessions: { s1: { ...session,
            metadataLayoutVersion: 1, metadata: null, ownerMetadataView: null } } }));
        expect(hook.getCurrent()).toBeNull();
    });
    it('says a computer isn’t shared with a guest only once Home was asked, not from a list row', async () => {
        const guest = (binding?: { homeId: string; machineId: string } | null) => createSessionFixture({ id: 's1', serverId, active: true, accessLevel: 'edit',
            metadataLayoutVersion: 1, metadata: { path: '', flavor: 'codex' } as never, ownerMetadataView: null, ...(binding === undefined ? {} : { computerMachineBinding: binding }) });
        getStorage().setState({ sessions: { s1: guest() } });
        const hook = await renderHook(() => useSessionMachineNotShared('s1', serverId));
        expect(hook.getCurrent()).toBe(false);
        await act(async () => getStorage().setState({ sessions: { s1: guest({ homeId: serverId, machineId: 'm1' }) } }));
        expect(hook.getCurrent()).toBe(false);
        await act(async () => getStorage().setState({ sessions: { s1: guest(null) } }));
        expect(hook.getCurrent()).toBe(true);
    });
    it('counts a guest out of the Session’s folder even where its computer is shared with them, and its owner never', async () => {
        seed({});
        const hook = await renderHook(() => useSessionWorkspaceNotShared('s1', serverId));
        expect(hook.getCurrent()).toBe(false);
        const guest = createSessionFixture({ id: 's1', serverId, active: true, accessLevel: 'edit', metadataLayoutVersion: 1,
            metadata: { path: '', flavor: 'codex' } as never, ownerMetadataView: null, computerMachineBinding: { homeId: serverId, machineId: 'm1' } });
        await act(async () => getStorage().setState({ sessions: { s1: guest } }));
        expect(hook.getCurrent()).toBe(true);
    });
    it('keeps an offline Computer launcher disabled and refuses another requested Machine', async () => {
        seed({ active: false, activeAt: Date.now() - 120_000 });
        const openDocked = vi.fn();
        function Wrapper(props: React.PropsWithChildren) {
            return React.createElement(SessionViewerControllerProvider, {
                sessionId: 's1', serverId, phone: false, canPresentSource: () => true, openDocked,
            }, props.children);
        }
        const hook = await renderHook(() => ({
            own: useOpenSessionComputerScreen({ sessionId: 's1', serverId }),
            other: useOpenSessionComputerScreen({ sessionId: 's1', serverId, machineId: 'another-machine' }),
            mode: useOptionalSessionViewerController()?.state.mode,
        }), { wrapper: Wrapper });
        expect(hook.getCurrent().own).not.toBeNull();
        expect(hook.getCurrent().own?.disabledReason).toBeTruthy();
        expect(hook.getCurrent().other).toBeNull();
        await act(async () => { hook.getCurrent().own?.open(); });
        expect(hook.getCurrent().mode).toBe('closed');
        expect(openDocked).not.toHaveBeenCalled();
    });
    it('offers the existing Computer viewer to shared Use guests, managers and the owner', async () => {
        const shared = (role: 'use' | 'manage') => ({ isShared: true, access: { custodian: { accountId: 'alice', displayName: 'Alice' },
            role, resourceMode: 'plain', accessState: 'ready' } as NonNullable<Parameters<typeof createAnsweredMachineFixture>[0]>['access'] });
        function Wrapper(props: React.PropsWithChildren) {
            return React.createElement(SessionViewerControllerProvider, {
                sessionId: 's1', serverId, phone: false, canPresentSource: () => true, openDocked: vi.fn(),
            }, props.children);
        }
        for (const machineSeed of [shared('use'), shared('manage'), {}]) {
            seed(machineSeed);
            const hook = await renderHook(() => useOpenSessionComputerScreen({ sessionId: 's1', serverId }), { wrapper: Wrapper });
            expect(hook.getCurrent(), JSON.stringify(machineSeed)).not.toBeNull();
            standardCleanup();
        }
    });
    it('names a Machine nothing has answered for without an offline dot', async () => {
        const silent = { active: false, activeAt: Date.now() - 120_000 };
        seed(silent, createMachineFixture);
        const hook = await renderHook(() => useSessionViewerMachine('s1', serverId, 'computer'));
        expect(hook.getCurrent().online).toBeNull();
        const name = hook.getCurrent().name;
        expect(name).not.toBe('');
        await act(async () => seed(silent));
        expect(hook.getCurrent()).toMatchObject({ name, online: false });
    });
    it('keeps a hydrating Machine title out of Computer recovery sentences', async () => {
        // Its own id: a Machine named before keeps that name while its details load.
        seed({ id: 'unnamed', metadata: null, availability: undefined });
        const hook = await renderHook(() => ({
            computer: useSessionComputerScreen({ sessionId: 's1', serverId, machineId: 'unnamed' }),
            viewer: useSessionViewerMachine('s1', serverId, 'computer'),
        }));
        expect(hook.getCurrent().viewer.name).toBe('Loading…');
        expect(hook.getCurrent().computer.machineName).toBeNull();
    });

    it('names a Machine whose details are locked by the same name its presence gives it, so a pane can say it too', async () => {
        seed({ availability: { kind: 'locked', reason: 'encryption_material_unavailable' } });
        const hook = await renderHook(() => useSessionViewerMachine('s1', serverId, 'computer'));
        expect(hook.getCurrent().name).toBe('Locked machine');
        expect(resolveSessionViewerMachineName(null, hook.getCurrent().name)).toBe('Locked machine');
    });

    it('prefers the name a source states, and never falls back to the raw Machine id', async () => {
        expect(resolveSessionViewerMachineName(' Studio ', 'Other')).toBe('Studio');
        seed(null);
        const hook = await renderHook(() => useSessionViewerMachine('s1', serverId, 'browser'));
        expect(hook.getCurrent().name).toBe('');
    });
});
