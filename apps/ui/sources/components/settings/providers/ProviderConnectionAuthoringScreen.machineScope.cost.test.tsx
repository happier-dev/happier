import * as React from 'react';
import { NavigationContext, useNavigation } from 'expo-router/build/react-navigation/native/index';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
    PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
} from '@happier-dev/protocol/providers/connections/connectionRowsV1';

import {
    createProviderSettingsAccountHarness,
    createProviderSettingsHarness,
    installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createMachineFixture, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { installSettingsViewCommonModuleMocks } from '../settingsViewTestHelpers';
import { CustomProviderAuthoringView } from './authoring/CustomProviderAuthoringView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installSettingsViewCommonModuleMocks({ storage: 'real' });
vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return { ...createReactNavigationNativeMock(), useIsFocused: () => true };
});

const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();

afterEach(async () => {
    await standardCleanup();
    await account.reset();
    rpc.reset();
});

function NavigationBoundary(props: React.PropsWithChildren) {
    return <NavigationContext.Provider value={useNavigation()}>{props.children}</NavigationContext.Provider>;
}

function instrumentMachineVisibilityReads(machineId: string, onRead: () => void): void {
    const current = storage.getState();
    const wrap = (base: Machine): Machine => new Proxy(base, {
        get(target, prop, receiver) {
            if (prop === 'revokedAt' || prop === 'createdAt') {
                onRead();
            }
            return Reflect.get(target, prop, receiver);
        },
    });
    const nextMachines = { ...current.machines };
    if (nextMachines[machineId]) {
        nextMachines[machineId] = wrap(nextMachines[machineId]!);
    }
    const nextListByServer = { ...current.machineListByServerId };
    for (const key of Object.keys(nextListByServer)) {
        const list = nextListByServer[key];
        if (Array.isArray(list) && list.some((machine) => machine.id === machineId)) {
            nextListByServer[key] = list.map((machine) => (machine.id === machineId ? wrap(machine) : machine));
        }
    }
    const nextRecordsByServer = { ...current.machineRecordsByServerId };
    for (const key of Object.keys(nextRecordsByServer)) {
        const records = nextRecordsByServer[key];
        if (records && records[machineId]) {
            nextRecordsByServer[key] = { ...records, [machineId]: wrap(records[machineId]!) };
        }
    }
    storage.setState({
        machines: nextMachines,
        machineListByServerId: nextListByServer,
        machineRecordsByServerId: nextRecordsByServer,
    });
}

describe('ProviderConnectionAuthoringScreen machine subscription cost contract', () => {
    it('keeps ProviderConnectionAuthoringScreen at 0 scans and 0 re-renders on unrelated machine publications while preserving changed-row, target-switch, and recovery controls', async () => {
        const machineA = createMachineFixture({
            id: 'machine-a',
            kind: 'persistent',
            active: true,
            activeAt: Date.now(),
            seq: 1,
            daemonStateVersion: 1,
            metadata: {
                host: 'mac-a.local',
                platform: 'darwin',
                displayName: 'Studio Mac',
                happyCliVersion: 'test',
                happyHomeDir: '/Users/tester/.happy',
                homeDir: '/Users/tester',
            },
        });
        const machineB = createMachineFixture({
            id: 'machine-b',
            kind: 'persistent',
            active: true,
            activeAt: Date.now(),
            seq: 1,
            daemonStateVersion: 1,
            metadata: {
                host: 'mac-b.local',
                platform: 'darwin',
                displayName: 'Build Box',
                happyCliVersion: 'test',
                happyHomeDir: '/Users/builder/.happy',
                homeDir: '/Users/builder',
            },
        });
        await account.restore({
            serverIdentityId: 'srv_authoring_machine_scope',
            machines: [machineA, machineB],
        });
        account.home.answer(account.serverId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            body: {
                status: 'present',
                revision: 1,
                content: { t: 'plain', v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 },
            },
        });
        await account.selectMachine(account.serverId, 'machine-a');

        let commits = 0;
        const { ProviderConnectionAuthoringScreen } = await import('./ProviderConnectionAuthoringScreen');
        const screen = await renderScreen(
            <NavigationBoundary>
                <React.Profiler id="provider-connection-authoring" onRender={() => { commits += 1; }}>
                    <ProviderConnectionAuthoringScreen />
                </React.Profiler>
            </NavigationBoundary>,
        );
        try {
            await waitForHomeGovernance(() => {
                expect(screen.findByType(CustomProviderAuthoringView).props.model.currentMachineName).toBe('Studio Mac');
            });

            // 1. Unrelated store mutations -> 0 visibility/sort scans on selected machine and 0 re-renders.
            let machineAVisibilityReads = 0;
            const serverId = account.serverId;
            await React.act(async () => {
                instrumentMachineVisibilityReads('machine-a', () => {
                    machineAVisibilityReads += 1;
                });
            });
            await flushHookEffects();
            machineAVisibilityReads = 0;
            commits = 0;

            for (let step = 1; step <= 15; step += 1) {
                await React.act(async () => {
                    const currentB = storage.getState().machines['machine-b']!;
                    storage.getState().applyMachines(
                        [{
                            ...currentB,
                            seq: (currentB.seq ?? 1) + 1,
                            daemonStateVersion: (currentB.daemonStateVersion ?? 1) + 1,
                            updatedAt: (currentB.updatedAt ?? 100) + step * 1000,
                        }],
                        false,
                        { sourceServerId: serverId },
                    );
                });
            }
            expect(machineAVisibilityReads).toBe(0);
            expect(commits).toBe(0);

            // 2. Changed-row positive control -> renaming selected machine updates currentMachineName immediately.
            await React.act(async () => {
                const currentA = storage.getState().machines['machine-a']!;
                storage.getState().applyMachines(
                    [{
                        ...currentA,
                        seq: (currentA.seq ?? 1) + 10,
                        metadata: {
                            ...currentA.metadata!,
                            displayName: 'Renamed Studio Mac',
                        },
                    }],
                    false,
                    { sourceServerId: serverId },
                );
            });
            await flushHookEffects();
            expect(commits).toBeGreaterThan(0);
            expect(screen.findByType(CustomProviderAuthoringView).props.model.currentMachineName).toBe('Renamed Studio Mac');

            // 3. Scope switch control -> switching target machine updates cleanly with zero stale name.
            await React.act(async () => {
                await account.selectMachine(serverId, 'machine-b');
            });
            await waitForHomeGovernance(() => {
                expect(screen.findByType(CustomProviderAuthoringView).props.model.currentMachineName).toBe('Build Box');
            });

            await React.act(async () => {
                await account.selectMachine(serverId, 'machine-a');
            });
            await waitForHomeGovernance(() => {
                expect(screen.findByType(CustomProviderAuthoringView).props.model.currentMachineName).toBe('Renamed Studio Mac');
            });

            // 4. Recovery control -> clearing inventory drops stale name, re-seeding restores fresh machine name.
            await React.act(async () => {
                storage.getState().applyMachines([], true, { sourceServerId: serverId });
            });
            await flushHookEffects();
            expect(screen.findByType(CustomProviderAuthoringView).props.model.currentMachineName).not.toBe('Renamed Studio Mac');

            await React.act(async () => {
                storage.getState().applyMachines(
                    [
                        {
                            ...machineA,
                            seq: 50,
                            revokedAt: null,
                            metadata: {
                                ...machineA.metadata!,
                                displayName: 'Recovered Studio Mac',
                            },
                        },
                        machineB,
                    ],
                    true,
                    { sourceServerId: serverId },
                );
            });
            await waitForHomeGovernance(() => {
                expect(screen.findByType(CustomProviderAuthoringView).props.model.currentMachineName).toBe('Recovered Studio Mac');
            });
        } finally {
            await screen.unmount();
        }
    });

    it('resolves and updates a foreign-Home machine name with 0 scans and 0 re-renders on unrelated publications across Homes', async () => {
        const activeMachine = createMachineFixture({
            id: 'machine-active',
            kind: 'persistent',
            active: true,
            activeAt: Date.now(),
            seq: 1,
            metadata: {
                host: 'active.local',
                platform: 'darwin',
                displayName: 'Active Studio Mac',
                happyCliVersion: 'test',
                happyHomeDir: '/Users/active/.happy',
                homeDir: '/Users/active',
            },
        });
        await account.restore({
            serverIdentityId: 'srv_authoring_active_home',
            machines: [activeMachine],
        });
        account.home.answer(account.serverId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            body: {
                status: 'present',
                revision: 1,
                content: { t: 'plain', v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 },
            },
        });
        const foreignMachine = createMachineFixture({
            id: 'machine-foreign',
            kind: 'persistent',
            active: true,
            activeAt: Date.now(),
            seq: 1,
            metadata: {
                host: 'foreign.local',
                platform: 'linux',
                displayName: 'Foreign Studio Box',
                happyCliVersion: 'test',
                happyHomeDir: '/home/foreign/.happy',
                homeDir: '/home/foreign',
            },
        });
        const foreignOther = createMachineFixture({
            id: 'machine-foreign-other',
            kind: 'persistent',
            active: true,
            activeAt: Date.now(),
            seq: 1,
            metadata: {
                host: 'foreign-other.local',
                platform: 'linux',
                displayName: 'Foreign Other Box',
                happyCliVersion: 'test',
                happyHomeDir: '/home/other/.happy',
                homeDir: '/home/other',
            },
        });
        const foreignServerId = await account.addHome({
            name: 'Foreign Home',
            serverUrl: 'https://authoring-foreign-name.test',
            serverIdentityId: 'srv_authoring_foreign_home',
            accountId: 'peer-a',
            active: false,
            machines: [foreignMachine, foreignOther],
        });
        account.home.answer(foreignServerId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, {
            body: {
                status: 'present',
                revision: 1,
                content: { t: 'plain', v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 },
            },
        });
        await account.selectMachine(foreignServerId, 'machine-foreign');

        let commits = 0;
        const { ProviderConnectionAuthoringScreen } = await import('./ProviderConnectionAuthoringScreen');
        const screen = await renderScreen(
            <NavigationBoundary>
                <React.Profiler id="provider-connection-authoring-foreign" onRender={() => { commits += 1; }}>
                    <ProviderConnectionAuthoringScreen />
                </React.Profiler>
            </NavigationBoundary>,
        );
        try {
            await waitForHomeGovernance(() => {
                expect(screen.findByType(CustomProviderAuthoringView).props.model.currentMachineName).toBe('Foreign Studio Box');
            });

            let foreignVisibilityReads = 0;
            await React.act(async () => {
                instrumentMachineVisibilityReads('machine-foreign', () => {
                    foreignVisibilityReads += 1;
                });
            });
            await flushHookEffects();
            foreignVisibilityReads = 0;
            commits = 0;

            for (let step = 1; step <= 10; step += 1) {
                await React.act(async () => {
                    storage.getState().applyMachines(
                        [{
                            ...foreignOther,
                            seq: 1 + step,
                            daemonStateVersion: 1 + step,
                            updatedAt: 100 + step * 1000,
                        }],
                        false,
                        { sourceServerId: foreignServerId },
                    );
                    storage.getState().applyMachines(
                        [{
                            ...activeMachine,
                            seq: 1 + step,
                            daemonStateVersion: 1 + step,
                            updatedAt: 100 + step * 1000,
                        }],
                        false,
                        { sourceServerId: account.serverId },
                    );
                });
            }
            expect(foreignVisibilityReads).toBe(0);
            expect(commits).toBe(0);

            await React.act(async () => {
                storage.getState().applyMachines(
                    [{
                        ...foreignMachine,
                        seq: 20,
                        metadata: {
                            ...foreignMachine.metadata!,
                            displayName: 'Renamed Foreign Box',
                        },
                    }],
                    false,
                    { sourceServerId: foreignServerId },
                );
            });
            await waitForHomeGovernance(() => {
                expect(screen.findByType(CustomProviderAuthoringView).props.model.currentMachineName).toBe('Renamed Foreign Box');
            });

            await React.act(async () => {
                await account.selectMachine(account.serverId, 'machine-active');
            });
            await waitForHomeGovernance(() => {
                expect(screen.findByType(CustomProviderAuthoringView).props.model.currentMachineName).toBe('Active Studio Mac');
            });
        } finally {
            await screen.unmount();
        }
    });
});
