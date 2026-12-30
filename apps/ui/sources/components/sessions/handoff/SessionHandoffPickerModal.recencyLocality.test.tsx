import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createInlinePopoverModuleMock } from '@/dev/testkit/mocks/popover';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { installSessionHandoffCommonModuleMocks } from './sessionHandoffTestHelpers';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('@/components/ui/popover', async (importOriginal) => createInlinePopoverModuleMock(importOriginal));

installSessionHandoffCommonModuleMocks({
    storage: async importOriginal => importOriginal(),
});
await loadSyncSingletonForTests();

const recentMachinesModule = await import('@/utils/sessions/recentMachines');
const recentPathsModule = await import('@/utils/sessions/recentPaths');
const { storage } = await import('@/sync/domains/state/storage');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { SessionHandoffPickerModal } = await import('./SessionHandoffPickerModal');

afterEach(() => {
    standardCleanup();
});

describe('SessionHandoffPickerModal recency subscription locality', () => {
    it('performs zero Handoff recency recomputations on unrelated Home or Session metadata changes, and updates on actual Machine/path recency changes', async () => {
        const previous = storage.getState();
        const homeA = 'handoff-recency-home-a';
        const homeB = 'handoff-recency-home-b';
        await seedPersistedHomeProfilesForTests({
            activeServerId: homeA,
            profiles: [
                { id: homeA, name: 'Home A', serverUrl: 'https://home-a.handoff-recency.test', createdAt: 1, updatedAt: 1, lastUsedAt: 1 },
                { id: homeB, name: 'Home B', serverUrl: 'https://home-b.handoff-recency.test', createdAt: 1, updatedAt: 1, lastUsedAt: 1 },
            ],
        });
        const m1 = createMachineFixture({ id: 'machine-1', metadata: { host: 'box-1', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/home/u/.happier', homeDir: '/home/u' } });
        const m2 = createMachineFixture({ id: 'machine-2', metadata: { host: 'box-2', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/home/u/.happier', homeDir: '/home/u' } });

        const s1 = createSessionListRenderableSessionFixture({
            id: 's-m1-old',
            updatedAt: 1_000,
            createdAt: 1_000,
            metadata: { machineId: 'machine-1', path: '/work/alpha', host: 'box-1', name: 'Alpha' },
        });
        const s2 = createSessionListRenderableSessionFixture({
            id: 's-m2-recent',
            updatedAt: 2_000,
            createdAt: 2_000,
            metadata: { machineId: 'machine-2', path: '/work/beta', host: 'box-2', name: 'Beta' },
        });
        const sManaged = createSessionListRenderableSessionFixture({
            id: 's-m1-managed',
            updatedAt: 1_500,
            createdAt: 1_500,
            metadata: { machineId: 'machine-1', path: '/private/managed', host: 'box-1', sessionDirectoryV1: { v: 1, kind: 'managed' } },
        });
        const sOtherHome = createSessionListRenderableSessionFixture({
            id: 's-other-home',
            updatedAt: 4_000,
            createdAt: 4_000,
            metadata: { machineId: 'machine-1', path: '/work/other-home', host: 'box-1' },
        });

        storage.setState({
            isDataReady: true,
            machines: { [m1.id]: m1, [m2.id]: m2 },
            machineListByServerId: { [homeA]: [m1, m2] },
            machineListStatusByServerId: { [homeA]: 'idle' },
            sessionListRowsByServerId: {
                [homeA]: { [s1.id]: s1, [s2.id]: s2, [sManaged.id]: sManaged },
                [homeB]: { [sOtherHome.id]: sOtherHome },
            },
        });

        let commits = 0;
        const recentMachinesSpy = vi.spyOn(recentMachinesModule, 'orderMachinesByRecentIds');
        const recentPathsSpy = vi.spyOn(recentPathsModule, 'getRecentPathsForMachine');

        const screen = await renderScreen(
            <InjectedAuthProvider credentials={null}>
                <React.Profiler id="handoff-picker" onRender={() => { commits += 1; }}>
                    <SessionHandoffPickerModal
                        onClose={vi.fn()}
                        setChrome={vi.fn()}
                        onResolve={vi.fn()}
                        sessionId={s2.id}
                        sourceMachineId={m2.id}
                        serverId={homeA}
                    />
                </React.Profiler>
            </InjectedAuthProvider>,
        );

        try {
            // 1. Unrelated Home row publication: 0 commits, 0 recency recomputations.
            commits = 0;
            recentMachinesSpy.mockClear();
            recentPathsSpy.mockClear();
            await act(async () => {
                storage.setState(state => ({
                    sessionListRowsByServerId: {
                        ...state.sessionListRowsByServerId,
                        [homeB]: {
                            ...state.sessionListRowsByServerId[homeB],
                            [sOtherHome.id]: { ...sOtherHome, updatedAt: 9_999, thinking: true },
                        },
                    },
                }));
            });
            expect(commits).toBe(0);
            expect(recentMachinesSpy).not.toHaveBeenCalled();
            expect(recentPathsSpy).not.toHaveBeenCalled();

            // 2. Unrelated metadata change on a same-Home Session (name, thinking, branch, hasUnreadMessages):
            // 0 commits, 0 recency recomputations.
            commits = 0;
            recentMachinesSpy.mockClear();
            recentPathsSpy.mockClear();
            await act(async () => {
                storage.setState(state => ({
                    sessionListRowsByServerId: {
                        ...state.sessionListRowsByServerId,
                        [homeA]: {
                            ...state.sessionListRowsByServerId[homeA],
                            [s1.id]: {
                                ...s1,
                                thinking: true,
                                hasUnreadMessages: true,
                                metadata: { ...s1.metadata!, name: 'Alpha renamed', branch: 'feat/x' },
                            },
                        },
                    },
                }));
            });
            expect(commits).toBe(0);
            expect(recentMachinesSpy).not.toHaveBeenCalled();
            expect(recentPathsSpy).not.toHaveBeenCalled();

            // 3. Actual Machine/path recency change on homeA: modal updates.
            commits = 0;
            await act(async () => {
                const newest = createSessionListRenderableSessionFixture({
                    id: 's-m1-newest',
                    updatedAt: 5_000,
                    createdAt: 5_000,
                    metadata: { machineId: 'machine-1', path: '/work/newest', host: 'box-1' },
                });
                storage.setState(state => ({
                    sessionListRowsByServerId: {
                        ...state.sessionListRowsByServerId,
                        [homeA]: {
                            ...state.sessionListRowsByServerId[homeA],
                            [newest.id]: newest,
                        },
                    },
                }));
            });
            expect(commits).toBeGreaterThan(0);
        } finally {
            recentMachinesSpy.mockRestore();
            recentPathsSpy.mockRestore();
            await screen.unmount();
            storage.setState(previous);
        }
    });

    it('matches getRecentMachinesFromSessions and getRecentPathsForMachine output for an addressed Home distinct from the active Home', async () => {
        const { renderHook } = await import('@/dev/testkit');
        const { useScopedSessionHandoffRecency } = await import('@/sync/domains/state/storage');
        const previous = storage.getState();
        const activeHome = 'handoff-active-home';
        const targetHome = 'handoff-target-home';
        await seedPersistedHomeProfilesForTests({
            activeServerId: activeHome,
            profiles: [
                { id: activeHome, name: 'Active', serverUrl: 'https://active.handoff-parity.test', createdAt: 1, updatedAt: 1, lastUsedAt: 1 },
                { id: targetHome, name: 'Target', serverUrl: 'https://target.handoff-parity.test', createdAt: 1, updatedAt: 1, lastUsedAt: 1 },
            ],
        });

        const m1 = createMachineFixture({ id: 'm1', metadata: { host: 'h1', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/h/.happier', homeDir: '/h' } });
        const m2 = createMachineFixture({ id: 'm2', metadata: { host: 'h2', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/h/.happier', homeDir: '/h' } });
        const targetSessions = [
            createSessionListRenderableSessionFixture({ id: 't-1', updatedAt: 1_000, createdAt: 1_000, metadata: { machineId: 'm1', path: '/repo/old', host: 'h1' } }),
            createSessionListRenderableSessionFixture({ id: 't-2', updatedAt: 3_000, createdAt: 3_000, metadata: { machineId: 'm2', path: '/repo/m2', host: 'h2' } }),
            createSessionListRenderableSessionFixture({ id: 't-3', updatedAt: 2_500, createdAt: 2_500, metadata: { machineId: 'm1', path: '/repo/new', host: 'h1' } }),
            createSessionListRenderableSessionFixture({ id: 't-4', updatedAt: 5_000, createdAt: 5_000, metadata: { machineId: 'm1', path: '/managed/private', host: 'h1', sessionDirectoryV1: { v: 1, kind: 'managed' } } }),
        ];
        const activeOnlySession = createSessionListRenderableSessionFixture({
            id: 'a-1',
            updatedAt: 9_000,
            createdAt: 9_000,
            metadata: { machineId: 'm1', path: '/repo/active-home-only', host: 'h1' },
        });

        storage.setState({
            isDataReady: true,
            machines: { [m1.id]: m1, [m2.id]: m2 },
            sessionListRowsByServerId: {
                [activeHome]: { [activeOnlySession.id]: activeOnlySession },
                [targetHome]: Object.fromEntries(targetSessions.map(session => [session.id, session])),
            },
        });

        const hook = await renderHook(() => useScopedSessionHandoffRecency(targetHome, 'm1'));
        try {
            const sortedTargetSessions = [...targetSessions].sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));
            const expectedMachines = recentMachinesModule.getRecentMachinesFromSessions({
                machines: [m1, m2],
                sessions: sortedTargetSessions,
            }).map(m => m.id);
            const expectedPaths = recentPathsModule.getRecentPathsForMachine({
                machineId: 'm1',
                recentMachinePaths: [{ machineId: 'm1', path: '/repo/pinned' }],
                sessions: sortedTargetSessions,
            });

            expect(hook.getCurrent().ready).toBe(true);
            expect(recentMachinesModule.orderMachinesByRecentIds([m1, m2], hook.getCurrent().recentMachineIds).map(m => m.id)).toEqual(expectedMachines);
            expect(recentPathsModule.getRecentPathsForMachine({
                machineId: 'm1',
                recentMachinePaths: [{ machineId: 'm1', path: '/repo/pinned' }],
                sessionPaths: hook.getCurrent().recentPathsForSelectedMachine,
            })).toEqual(expectedPaths);
            expect(hook.getCurrent().recentPathsForSelectedMachine).toEqual(['/repo/new', '/repo/old']);
            expect(hook.getCurrent().recentPathsForSelectedMachine).not.toContain('/managed/private');
            expect(hook.getCurrent().recentPathsForSelectedMachine).not.toContain('/repo/active-home-only');
        } finally {
            await hook.unmount();
            storage.setState(previous);
        }
    });

    it.each([0, 1] as const)('suggests the addressed Home folder from a layout %s row when another Home has the hydrated Session', async metadataLayoutVersion => {
        const { renderHook } = await import('@/dev/testkit');
        const { useScopedSessionHandoffRecency } = await import('@/sync/domains/state/storage');
        const previous = storage.getState();
        const activeHome = 'handoff-folder-active';
        const targetHome = 'handoff-folder-target';
        await seedPersistedHomeProfilesForTests({
            activeServerId: activeHome,
            profiles: [
                { id: activeHome, name: 'Active', serverUrl: 'https://active.handoff-folder.test', createdAt: 1, updatedAt: 1, lastUsedAt: 1 },
                { id: targetHome, name: 'Target', serverUrl: 'https://target.handoff-folder.test', createdAt: 1, updatedAt: 1, lastUsedAt: 1 },
            ],
        });
        const machine = createMachineFixture({ activeAt: Date.now() });
        const activeSession = createSessionFixture({ serverId: activeHome });
        const targetSession = createSessionListRenderableSessionFixture({
            id: activeSession.id,
            metadataLayoutVersion,
            metadata: { machineId: machine.id, host: 'target.test', path: '/repo/target' },
        });
        const inaccessible = createSessionListRenderableSessionFixture({
            id: 'target-recipient', metadataLayoutVersion: 1, accessLevel: 'view',
            metadata: { machineId: machine.id, host: 'target.test', path: '/repo/recipient' },
        });
        const managed = createSessionListRenderableSessionFixture({
            id: 'target-managed', metadataLayoutVersion: 1,
            metadata: { machineId: machine.id, host: 'target.test', path: '/repo/managed', sessionDirectoryV1: { v: 1, kind: 'managed' } },
        });
        storage.setState({
            isDataReady: true,
            machines: { [machine.id]: machine },
            machineListByServerId: { [targetHome]: [machine] },
            machineListStatusByServerId: { [targetHome]: 'idle' },
            sessions: { [activeSession.id]: activeSession },
            sessionListRowsByServerId: { [targetHome]: { [targetSession.id]: targetSession, [inaccessible.id]: inaccessible, [managed.id]: managed } },
        });

        const hook = await renderHook(() => useScopedSessionHandoffRecency(targetHome, machine.id));
        try {
            expect(hook.getCurrent().recentPathsForSelectedMachine).toEqual(['/repo/target']);
        } finally {
            await hook.unmount();
            storage.setState(previous);
        }
    });
});
