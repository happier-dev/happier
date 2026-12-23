import * as React from 'react';
import type { View as NativeView, ViewProps } from 'react-native';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMachineFixture, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createRenderCommitCounter } from '@/dev/testkit/performance/counts';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';

const viewCounters = vi.hoisted(() => new Map<string, ReturnType<typeof createRenderCommitCounter>>());

vi.mock('react-native', async () => {
    const React = await import('react');
    const { createRenderCommitCounter, useRenderCommitCounter } = await import('@/dev/testkit/performance/counts');
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const native = await createReactNativeWebMock();
    const View = React.forwardRef<NativeView, ViewProps>((props, ref) => {
        const id = props.testID ?? '';
        const counter = React.useMemo(() => {
            const next = createRenderCommitCounter();
            if (id === 'plugin-event-automation-setup-surface-origin') {
                viewCounters.set(id, next);
            }
            return next;
        }, [id]);
        useRenderCommitCounter(counter);
        return React.createElement(native.View, { ...props, ref });
    });
    return { ...native, View };
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const network = await installSessionOpsNetworkBoundary();
const { storage } = await import('@/sync/domains/state/storageStore');
const { adoptHomeProfile, setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
const { clearMachineRequestReachabilityForTest } = await import('@/sync/domains/machines/reachability/machineReachability');
const { SetupOriginRow } = await import('./presentPluginEventAutomationSetupSurface');
const { usePluginEventAutomationComposer } = await import('./usePluginEventAutomationComposer');

const initialStorage = storage.getState();

describe('Automations machine inventory subscription locality cost contracts', () => {
    beforeEach(() => {
        viewCounters.clear();
    });

    afterEach(async () => {
        await standardCleanup();
        storage.setState(initialStorage, true);
        clearMachineRequestReachabilityForTest();
        network.resetRequests();
        vi.restoreAllMocks();
    });

    afterAll(() => network.dispose());

    it('keeps single-watcher SetupOriginRow at 0 re-renders on unrelated machine updates, updates on rename, and recovers across Home scope switches', async () => {
        const serverId = 'srv-automation-setup-origin';
        const accountId = 'acct-automation-setup-origin';
        const scope = { serverId, accountId };
        const now = Date.now();
        const machineA = createMachineFixture({
            id: 'machine-a',
            seq: 1,
            active: true,
            activeAt: now,
            updatedAt: now,
            metadataVersion: 1,
            daemonStateVersion: 1,
            metadata: { ...createMachineFixture().metadata!, displayName: 'Watcher A', host: 'watcher-a.local' },
            daemonState: { status: 'running', contributionRegistryProjectionRevision: 1 },
        });
        const machineB = createMachineFixture({
            id: 'machine-b',
            seq: 1,
            active: true,
            activeAt: now,
            updatedAt: now,
            metadataVersion: 1,
            daemonStateVersion: 1,
            metadata: { ...createMachineFixture().metadata!, displayName: 'Unrelated B', host: 'unrelated-b.local' },
            daemonState: { status: 'running', contributionRegistryProjectionRevision: 1 },
        });
        storage.setState((state) => ({ ...state, profileScope: scope }));
        storage.getState().applyMachines([machineA, machineB], true, { sourceServerId: serverId, sourceAccountId: accountId });

        const chooseWatcher = vi.fn(() => false);
        const screen = await renderScreen(
            <SetupOriginRow
                label="Check from"
                machineId="machine-a"
                serverId={serverId}
                chooseWatcher={chooseWatcher}
            />,
        );
        expect(screen.getTextContent()).toContain('Watcher A');
        const counter = viewCounters.get('plugin-event-automation-setup-surface-origin');
        expect(counter).toBeDefined();
        counter!.reset();

        // 5 updates on unrelated machineB + 5 heartbeats on machineA must not re-render single-watcher SetupOriginRow.
        for (let i = 1; i <= 5; i += 1) {
            await act(async () => {
                const currentB = storage.getState().machineRecordsByServerId[serverId]!['machine-b']!;
                storage.getState().applyMachines([{
                    ...currentB,
                    seq: currentB.seq + 1,
                    activeAt: currentB.activeAt + 1_000,
                    updatedAt: currentB.updatedAt + 1_000,
                    metadataVersion: currentB.metadataVersion + 1,
                    metadata: { ...currentB.metadata!, displayName: `Unrelated B ${i}` },
                    daemonStateVersion: currentB.daemonStateVersion + 1,
                    daemonState: { status: 'running', contributionRegistryProjectionRevision: 1, resources: { cpuPercent: 10 + i } },
                }], false, { sourceServerId: serverId, sourceAccountId: accountId });
            });
            await act(async () => {
                const currentA = storage.getState().machineRecordsByServerId[serverId]!['machine-a']!;
                storage.getState().applyMachines([{
                    ...currentA,
                    seq: currentA.seq + 1,
                    activeAt: currentA.activeAt + 1_000,
                    updatedAt: currentA.updatedAt + 1_000,
                    daemonStateVersion: currentA.daemonStateVersion + 1,
                    daemonState: { status: 'running', contributionRegistryProjectionRevision: 1, resources: { cpuPercent: 20 + i } },
                }], false, { sourceServerId: serverId, sourceAccountId: accountId });
            });
        }

        expect(counter!.read().renders).toBe(0);

        // Positive control: renaming machineA updates the rendered label.
        await act(async () => {
            const currentA = storage.getState().machineRecordsByServerId[serverId]!['machine-a']!;
            storage.getState().applyMachines([{
                ...currentA,
                metadataVersion: currentA.metadataVersion + 1,
                metadata: { ...currentA.metadata!, displayName: 'Watcher A Renamed' },
            }], false, { sourceServerId: serverId, sourceAccountId: accountId });
        });
        expect(counter!.read().renders).toBeGreaterThanOrEqual(1);
        expect(screen.getTextContent()).toContain('Watcher A Renamed');

        // Scope/server switch recovery: switching to a second Home/Account scope resolves that Home's machine label cleanly.
        const serverId2 = 'srv-automation-setup-origin-2';
        const accountId2 = 'acct-automation-setup-origin-2';
        const machineC = createMachineFixture({
            id: 'machine-c',
            seq: 1,
            active: true,
            activeAt: now,
            updatedAt: now,
            metadataVersion: 1,
            daemonStateVersion: 1,
            metadata: { ...createMachineFixture().metadata!, displayName: 'Watcher C', host: 'watcher-c.local' },
            daemonState: { status: 'running', contributionRegistryProjectionRevision: 1 },
        });
        await act(async () => {
            storage.setState((state) => ({ ...state, profileScope: { serverId: serverId2, accountId: accountId2 } }));
            storage.getState().applyMachines([machineC], true, { sourceServerId: serverId2, sourceAccountId: accountId2 });
        });
        await screen.update(
            <SetupOriginRow
                label="Check from"
                machineId="machine-c"
                serverId={serverId2}
                chooseWatcher={chooseWatcher}
            />,
        );
        expect(screen.getTextContent()).toContain('Watcher C');
    });

    it('keeps usePluginEventAutomationComposer at 0 re-renders on non-availability metadata/heartbeat updates, wakes on availability change, and recovers on scope switch', async () => {
        const serverUrl = 'https://automation-composer-inventory-perf.test';
        const serverId = 'srv_automation_composer_inventory_perf';
        const accountId = 'acct-automation-composer-perf';
        await network.addHome(serverUrl, accountId);
        const home = await adoptHomeProfile({
            source: 'manual',
            descriptor: {
                v: 1,
                homeServerIdentityId: serverId,
                canonicalServerUrl: serverUrl,
                revision: 1,
                endpoints: [{ kind: 'https', url: serverUrl }],
            },
        });
        await setActiveServerId(home.id);
        const scope = { serverId, accountId };
        storage.setState({ profileScope: scope });

        const now = Date.now();
        const machineA = createMachineFixture({
            id: 'composer-machine-a',
            seq: 1,
            active: true,
            activeAt: now,
            updatedAt: now,
            metadataVersion: 1,
            daemonStateVersion: 1,
            metadata: { ...createMachineFixture().metadata!, displayName: 'Composer A', host: 'composer-a.local' },
            daemonState: { status: 'running', contributionRegistryProjectionRevision: 1 },
        });
        const machineB = createMachineFixture({
            id: 'composer-machine-b',
            seq: 1,
            active: true,
            activeAt: now,
            updatedAt: now,
            metadataVersion: 1,
            daemonStateVersion: 1,
            metadata: { ...createMachineFixture().metadata!, displayName: 'Composer B', host: 'composer-b.local' },
            daemonState: { status: 'running', contributionRegistryProjectionRevision: 1 },
        });
        await publishMachineInventoryForTest(scope, [machineA, machineB]);

        let renders = 0;
        const hook = await renderHook(
            (props: Readonly<{ machineId: string; serverId: string }>) => {
                renders += 1;
                return usePluginEventAutomationComposer({
                    machineId: props.machineId,
                    serverId: props.serverId,
                    projectionPhase: 'idle',
                    projectionInputs: null,
                    initialEventRef: { pluginId: 'acme.github', localId: 'events/repository' },
                });
            },
            { initialProps: { machineId: 'composer-machine-a', serverId: home.id } },
        );
        await flushHookEffects();
        expect(hook.getCurrent().eventCatalogStatus).toBe('idle');
        const baselineRenders = renders;

        // 6 metadata/rename/heartbeat/resource updates that leave availability and eligibility unchanged must not re-render composer.
        for (let i = 1; i <= 6; i += 1) {
            await act(async () => {
                const current = storage.getState().machineRecordsByServerId[serverId]!['composer-machine-b']!;
                storage.getState().applyMachines([{
                    ...current,
                    seq: current.seq + 1,
                    activeAt: current.activeAt + 1_000,
                    updatedAt: current.updatedAt + 1_000,
                    metadataVersion: current.metadataVersion + 1,
                    metadata: { ...current.metadata!, displayName: `Composer B ${i}` },
                    daemonStateVersion: current.daemonStateVersion + 1,
                    daemonState: {
                        status: 'running',
                        contributionRegistryProjectionRevision: 1,
                        resources: { cpuPercent: 15 + i },
                    },
                }], false, { sourceServerId: serverId, sourceAccountId: accountId });
            });
        }

        expect(renders - baselineRenders).toBe(0);

        // Positive control: availability/liveness transition on composer-machine-b DOES wake the composer.
        await act(async () => {
            const current = storage.getState().machineRecordsByServerId[serverId]!['composer-machine-b']!;
            storage.getState().applyMachines([{
                ...current,
                seq: current.seq + 1,
                active: false,
                revokedAt: now + 10_000,
            }], false, { sourceServerId: serverId, sourceAccountId: accountId });
        });
        expect(renders - baselineRenders).toBeGreaterThanOrEqual(1);

        // Scope switch recovery: adopting and switching to a second Home/Account scope recovers cleanly.
        const serverUrl2 = 'https://automation-composer-inventory-perf-2.test';
        const serverId2 = 'srv_automation_composer_inventory_perf_2';
        const accountId2 = 'acct-automation-composer-perf-2';
        await network.addHome(serverUrl2, accountId2);
        const home2 = await adoptHomeProfile({
            source: 'manual',
            descriptor: {
                v: 1,
                homeServerIdentityId: serverId2,
                canonicalServerUrl: serverUrl2,
                revision: 1,
                endpoints: [{ kind: 'https', url: serverUrl2 }],
            },
        });
        await setActiveServerId(home2.id);
        const scope2 = { serverId: serverId2, accountId: accountId2 };
        storage.setState({ profileScope: scope2 });
        const machineC = createMachineFixture({
            id: 'composer-machine-c',
            seq: 1,
            active: true,
            activeAt: now,
            updatedAt: now,
            metadataVersion: 1,
            daemonStateVersion: 1,
            metadata: { ...createMachineFixture().metadata!, displayName: 'Composer C', host: 'composer-c.local' },
            daemonState: { status: 'running', contributionRegistryProjectionRevision: 1 },
        });
        await publishMachineInventoryForTest(scope2, [machineC]);
        await hook.rerender({ machineId: 'composer-machine-c', serverId: home2.id });
        expect(hook.getCurrent().eventCatalogStatus).toBe('idle');
    });
});
