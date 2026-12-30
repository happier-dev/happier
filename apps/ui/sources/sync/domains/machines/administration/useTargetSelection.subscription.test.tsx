import { act } from 'react-test-renderer';
import { createRequire } from 'node:module';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createMachineFixture, createSessionFixture, createRenderCommitCounter, renderHook, renderScreen, standardCleanup, useRenderCommitCounter } from '@/dev/testkit';
import { installSessionOpsNetworkBoundary, type SessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot, publishAppliedActiveServerRuntimeAvailability } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import {
    removeServerProfile,
    setActiveServerId,
    setServerProfileIdentityForUrl,
    upsertServerProfile,
} from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storageStore';
import { settingsParse } from '@/sync/domains/settings/settings';
import * as machineDisplayNames from '@/utils/sessions/machineDisplayNames';
import { MachineChoiceAddRow, useMachineChoices } from '@/components/machines/policy/MachineChoiceRows';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';

import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from './selectionPreferences';
import { useMachineAdministrationExecutionTargetBinding } from './useExecutionTargetBinding';
import { useMachineAdministrationSelectedTarget, useMachineAdministrationTargetSelection, useOpenTargetSelectionChoices } from './useTargetSelection';
import { useManagedControllerScope } from '@/components/settings/machines/managed/useManagedControllerScope';
import { createManagedControllerMachineFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { publishMachineActivity } from '@/sync/domains/machines/machineActivity';
import { machineAdministrationTargetPreferencesFixture, readMachineAdministrationTargetPreferencesFixture, replaceMachineAdministrationTargetPreferencesFixture } from '@/dev/testkit/fixtures/machineAdministrationFixture';

// The transport is the boundary; credential, inventory and target admission stay real.
vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));

const providerRecoveryRoute = vi.hoisted(() => ({ params: {} as Record<string, string | string[] | undefined> }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ params: () => providerRecoveryRoute.params }).module;
});

// Direct store seeding bypasses applyMachines, which normally publishes the Home's presence answer.
function createPublishedMachineFixture(overrides: Parameters<typeof createMachineFixture>[0] = {}) {
    const machine = createMachineFixture(overrides);
    publishMachineActivity(machine, { active: machine.active, activeAt: machine.activeAt }, []);
    return machine;
}

function machineInventoryHttpResponse(accountId: string, machineIds: readonly string[]) {
    const rows = machineIds.map(id => createPlainMachineRowFixture({ id, accountId }));
    return async (path: string, init?: RequestInit): Promise<Response | null> => {
        const pathname = new URL(path, 'https://fixture.invalid').pathname;
        if (pathname === '/v1/machines') return Response.json(rows);
        if (pathname === '/v1/machines/read-batch' && init?.method === 'POST') {
            return createMachineReadBatchResponseFixture(init.body, id => rows.find(row => row.id === id) ?? null);
        }
        return null;
    };
}

let network: SessionOpsNetworkBoundary;
beforeEach(async () => { network = await installSessionOpsNetworkBoundary(); });
afterEach(async () => {
    standardCleanup();
    await network.dispose();
    publishAppliedActiveServerRuntimeAvailability(false);
    providerRecoveryRoute.params = {};
});

describe('machine administration target demand', () => {
    it('wakes only the Machine Administration readers whose named preference changes', async () => {
        const previous = storage.getState();
        const selectionKey = MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.providers;
        const siblingKey = MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.agents;
        const initial = { serverIdentityId: 'srv_named_preference', machineId: 'initial' };
        const scope = { serverId: initial.serverIdentityId, accountId: 'named-preference-owner' };
        storage.setState(state => ({
            settingsScope: scope,
            settings: { ...state.settings, ...machineAdministrationTargetPreferencesFixture({ [selectionKey]: initial }, scope)},
        }));
        const basicCounter = createRenderCommitCounter();
        const pickerCounter = createRenderCommitCounter();
        const basic = await renderHook(() => {
            useRenderCommitCounter(basicCounter);
            return useMachineAdministrationSelectedTarget(selectionKey);
        });
        const picker = await renderHook(() => {
            useRenderCommitCounter(pickerCounter);
            return useMachineAdministrationTargetSelection(selectionKey, { enabled: false });
        });
        const publishTargets = async (target: typeof initial, sibling: typeof initial) => act(async () => {
            storage.getState().applySettingsLocal({
                ...machineAdministrationTargetPreferencesFixture({ [selectionKey]: target, [siblingKey]: sibling }, scope),
            });
        });
        try {
            expect(basic.getCurrent()).toEqual(initial);
            expect(picker.getCurrent().selectedTarget).toEqual(initial);
            basicCounter.reset();
            pickerCounter.reset();
            for (let index = 0; index < 10; index += 1) {
                await publishTargets({ ...initial }, { ...initial, machineId: `sibling-${index}` });
            }
            expect([basicCounter.read(), pickerCounter.read()]).toEqual([
                { renders: 0, commits: 0 }, { renders: 0, commits: 0 },
            ]);

            const next = { ...initial, machineId: 'next' };
            await publishTargets(next, { ...initial, machineId: 'sibling-9' });
            expect(basic.getCurrent()).toEqual(next);
            expect(picker.getCurrent().selectedTarget).toEqual(next);
            expect([basicCounter.read(), pickerCounter.read()]).toEqual([
                { renders: 1, commits: 1 }, { renders: 1, commits: 1 },
            ]);
        } finally {
            await picker.unmount();
            await basic.unmount();
            storage.setState(previous);
        }
    });

    it('resolves the initial controller once across availability waves and never replaces a person\'s choice', async () => {
        const previous = storage.getState();
        const home = await network.addHome('https://administration-arrival-waves.example.test', 'arrival-owner', {
            serverIdentityId: 'srv_arrival_waves',
        });
        await setActiveServerId(home.id);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const scope = { serverId: 'srv_arrival_waves', accountId: home.accountId };
        const machines = ['first', 'second', 'third'].map(id => createManagedControllerMachineFixture({
            id, installationId: `${id}-installation`, active: false, activeAt: 0,
        }));
        let inventoryReads = 0;
        network.setHttpResponder(async input => {
            if (new URL(String(input)).pathname !== '/v1/machines/managed/actions/list') return null;
            inventoryReads += 1;
            return Response.json({ machines: [] });
        });
        try {
            storage.setState(state => ({ profileScope: scope, settingsScope: scope,
                settings: { ...state.settings, ...machineAdministrationTargetPreferencesFixture({}, scope)},
                machineListByServerId: { [scope.serverId]: machines }, machineListStatusByServerId: { [scope.serverId]: 'idle' } }));
            const publishWave = async (onlineIds: readonly string[]) => act(async () => {
                for (const machine of machines) publishMachineActivity(machine, {
                    active: onlineIds.includes(machine.id), activeAt: onlineIds.includes(machine.id) ? Date.now() : 0,
                }, []);
            });
            await publishWave([]);
            const selections: (string | undefined)[] = [];
            const hook = await renderHook(() => {
                const current = useManagedControllerScope({ serverId: home.id, testIDPrefix: 'arrival.scope' });
                if (selections.at(-1) !== current.controller?.machineId) selections.push(current.controller?.machineId);
                return current;
            });
            try {
                expect(hook.getCurrent().controller).toBeUndefined();
                await publishWave(['first']);
                expect(hook.getCurrent().controller?.machineId).toBe('first');
                await publishWave(['second']);
                expect(hook.getCurrent().controller?.machineId).toBe('first');
                expect(hook.getCurrent().selection?.state.kind).toBe('offline');
                await publishWave(['first', 'second', 'third']);
                expect(selections).toEqual(['first']);
                const target = { serverIdentityId: scope.serverId, machineId: 'second' };
                await act(async () => hook.getCurrent().selection?.selectTarget(target));
                expect(hook.getCurrent().controller?.machineId).toBe('second');
                await publishWave(['first', 'third']);
                expect(hook.getCurrent().controller?.machineId).toBe('second');
                expect(hook.getCurrent().selection?.state.kind).toBe('offline');
                await publishWave(['second', 'third']);
                expect(selections).toEqual(['first', 'second']);
                expect(inventoryReads).toBe(0);
                expect(readMachineAdministrationTargetPreferencesFixture()).toEqual({});
            } finally { await hook.unmount(); }
        } finally { storage.setState(previous); await removeServerProfile(home.id); }
    });

    it('drops a confirmed-absent managed enrollment from choices while retaining its saved missing selection', async () => {
        const { ManagedMachineV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
        const { createDeferred, flushHookEffects } = await import('@/dev/testkit');
        const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { useManagedMachineInventory } = await import('@/components/settings/machines/managed/useManagedMachineInventory');
        const { useMachineAdministrationTargetPickerRows } = await import('./useTargetSelection');
        const previous = storage.getState();
        const home = await network.addHome('https://administration-absent.example.test', 'absence-owner', {
            serverIdentityId: 'srv_picker_absent',
        });
        await setActiveServerId(home.id);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const target = { serverIdentityId: 'srv_picker_absent', machineId: 'managed-enrollment' };
        const machines = [target.machineId, 'ordinary-offline'].map(id => createMachineFixture({ id, active: false }));
        const resource = ManagedMachineV1Schema.parse({
            id: 'managed-resource', homeId: target.serverIdentityId, custodianAccountId: home.accountId,
            enrolledMachineId: target.machineId,
            launch: { provider: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, name: 'Guest', choices: {} },
            controller: { machineId: 'controller', installationId: 'installation' },
            allocation: 'confirmed-absent', creationState: 'active', desired: 'delete', desiredWhen: 'now',
            intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
            observation: { observedAt: 1, availability: 'absent' },
        });
        const census = createDeferred<Response>();
        let reads = 0;
        network.setHttpResponder(async input => {
            if (new URL(String(input)).pathname !== '/v1/machines/managed/actions/list') return null;
            reads += 1;
            return census.promise;
        });
        try {
            const scope = { serverId: home.id, accountId: home.accountId };
            storage.setState(state => ({ profileScope: scope, settingsScope: scope,
                settings: { ...state.settings, ...machineAdministrationTargetPreferencesFixture({ providers: target }, scope)} }));
            storage.getState().applyMachines(machines, true, { sourceServerId: home.id });
            storage.getState().markMachineListSettled(home.id);
            const hook = await renderHook(() => ({
                managed: useManagedMachineInventory([home.id]),
                selection: useMachineAdministrationTargetSelection('providers', { rows: 'choices' }),
                choices: useMachineAdministrationTargetPickerRows(),
            }));
            try {
                expect(hook.getCurrent().selection.pickerRows.map(row => row.machine.id)).toContain(target.machineId);
                census.resolve(Response.json({ machines: [resource] }));
                await waitForHomeGovernance(async () => {
                    await flushHookEffects();
                    expect(hook.getCurrent().managed.entries[target.serverIdentityId]?.status).toBe('ready');
                });
                for (const rows of [hook.getCurrent().selection.pickerRows, hook.getCurrent().choices]) {
                    expect(rows.map(row => row.machine.id)).toEqual(['ordinary-offline']);
                }
                expect(hook.getCurrent().selection.state).toMatchObject({ kind: 'missing', target,
                    snapshot: { availability: 'missing' } });
                // Fresh enrollment presence cannot override the resource owner's absence receipt.
                await act(async () => storage.getState().applyMachines([
                    { ...machines[0]!, active: true, activeAt: Date.now(), updatedAt: Date.now() },
                ], false, { sourceServerId: home.id }));
                expect(hook.getCurrent().selection.state).toMatchObject({ kind: 'missing', target });
                expect(hook.getCurrent().selection.pickerRows.map(row => row.machine.id)).toEqual(['ordinary-offline']);
                expect(readMachineAdministrationTargetPreferencesFixture().providers).toEqual(target);
                expect(reads).toBe(1);
            } finally { census.resolve(Response.json({ machines: [resource] })); await hook.unmount(); }
        } finally { storage.setState(previous); await removeServerProfile(home.id); }
    });

    it('offers 137-Machine census choices online first by name, retains a removed selection and does no sorting on offline heartbeats', async () => {
        const { createElement } = await import('react');
        const { t } = await import('@/text');
        const machineOrder = await import('@/sync/domains/machines/machineListOrder');
        const { MachineAdministrationTargetSelector } = await import('@/components/settings/machines/MachineAdministrationTargetSelector');
        const previous = storage.getState();
        const home = await network.addHome('https://administration-picker-order.example.test', 'picker-owner', {
            serverIdentityId: 'srv_picker_order',
        });
        await setActiveServerId(home.id);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const now = Date.now();
        const machines = Array.from({ length: 137 }, (_, index) => createMachineFixture({
            id: `picker-${String(index).padStart(3, '0')}`, active: index % 10 === 0, activeAt: now,
            presenceProtocolVersion: 1,
            revokedAt: index === 1 ? now : null,
            replacedByMachineId: index === 2 ? 'picker-000' : null,
            metadata: { ...createMachineFixture().metadata!, displayName: `Computer ${String(137 - index).padStart(3, '0')}` },
        }));
        const target = { serverIdentityId: 'srv_picker_order', machineId: machines[1]!.id };
        try {
            const scope = { serverId: home.id, accountId: home.accountId };
            storage.setState(state => ({ profileScope: scope, settingsScope: scope,
                settings: { ...state.settings, ...machineAdministrationTargetPreferencesFixture({ providers: target }, scope)} }));
            storage.getState().applyMachines(machines, true, { sourceServerId: home.id });
            storage.getState().markMachineListSettled(home.id);
            const hook = await renderHook(() => useMachineAdministrationTargetSelection('providers', { rows: 'choices' }));
            try {
                const initial = hook.getCurrent();
                expect(initial.pickerRows).toHaveLength(135);
                const online = initial.pickerRows.filter(row => row.candidate.availability === 'online');
                expect(online).toHaveLength(14);
                expect(initial.pickerRows.slice(0, 14)).toEqual(online);
                for (const rows of [online, initial.pickerRows.slice(14)]) {
                    const names = rows.map(row => row.candidate.displayName);
                    expect(names).toEqual([...names].sort((left, right) => left.localeCompare(right)));
                }
                expect(initial.state).toMatchObject({ kind: 'revoked', target });
                const screen = await renderScreen(createElement(MachineAdministrationTargetSelector, {
                    selection: initial, testIDPrefix: 'census.target',
                }));
                try {
                    expect(screen.findHostByTestId('census.target.current')?.props.accessibilityLabel).toContain(t('settingsPlugins.targetSelection.revoked'));
                    await screen.pressByTestIdAsync('census.target.current');
                    expect(screen.findHostByTestId(`census.target.picker-option:${machines[1]!.id}`)).toBeNull();
                    expect(screen.findHostByTestId(`census.target.picker-option:${machines[2]!.id}`)).toBeNull();
                    expect(screen.findHostByTestId('census.target.picker-option:picker-130')).not.toBeNull();
                } finally { await screen.unmount(); }
                // Count the real Machine ordering work, excluding unrelated profile/transport sorts.
                const sorts = vi.spyOn(machineOrder, 'compareMachineListOrder');
                try {
                    for (let tick = 1; tick <= 10; tick += 1) {
                        await act(async () => storage.getState().applyMachineActivityUpdates([{ id: machines[3]!.id,
                            active: false, activeAt: now + tick }], { sourceServerId: home.id }));
                    }
                    expect(sorts).toHaveBeenCalledTimes(0);
                    expect(hook.getCurrent().pickerRows).toBe(initial.pickerRows);
                    await act(async () => storage.getState().applyMachineActivityUpdates([{ id: machines[3]!.id,
                        active: true, activeAt: Date.now() }], { sourceServerId: home.id }));
                    expect(sorts).toHaveBeenCalled();
                    const next = hook.getCurrent().pickerRows;
                    expect(next.slice(0, 15).every(row => row.candidate.availability === 'online')).toBe(true);
                    expect(next.slice(0, 15).some(row => row.machine.id === machines[3]!.id)).toBe(true);
                    expect(next.find(row => row.machine.id === machines[4]!.id)).toBe(initial.pickerRows.find(row => row.machine.id === machines[4]!.id));
                } finally { sorts.mockRestore(); }
                const locked = { ...machines[4]!, availability: { kind: 'locked' as const, reason: 'decryption_failed' as const } };
                await act(async () => storage.getState().applyMachines([locked], false, { sourceServerId: home.id }));
                expect(hook.getCurrent().pickerRows.some(row => row.machine.id === locked.id)).toBe(true);
                await act(async () => storage.getState().applyMachines([{ ...locked, revokedAt: now }], false, { sourceServerId: home.id }));
                expect(hook.getCurrent().pickerRows.some(row => row.machine.id === locked.id)).toBe(false);
                await act(async () => storage.getState().applyMachines(machines.filter(row => row.id !== target.machineId), true, { sourceServerId: home.id }));
                expect(hook.getCurrent().state).toMatchObject({ kind: 'missing', target });
            } finally { await hook.unmount(); }
        } finally { storage.setState(previous); await removeServerProfile(home.id); }
    });
    it('opens Session Provider recovery in its Home instead of the saved Providers Home', async () => {
        const { dispatchProviderRecoveryAction } = await import('@/providers/connection/recovery');
        const { useProviderSettingsTarget } = await import('@/providers/hooks/targetMachine');
        const { providerConnectionModelsRoute } = await import('@/components/settings/providers/collection/providerCollectionModel');
        const previous = storage.getState();
        const providersHome = await network.addHome('https://providers-recovery-saved.example.test', 'saved-owner', {
            serverIdentityId: 'srv_providers_recovery_saved',
        });
        const sessionHome = await network.addHome('https://providers-recovery-session.example.test', 'session-owner', {
            serverIdentityId: 'srv_providers_recovery_session',
        });
        await setActiveServerId(providersHome.id);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const savedTarget = { serverIdentityId: 'srv_providers_recovery_saved', machineId: 'saved-machine' };
        const sessionTarget = { serverIdentityId: 'srv_providers_recovery_session', machineId: 'session-machine' };
        try {
            const scope = { serverId: providersHome.id, accountId: providersHome.accountId };
            storage.setState(state => ({ profileScope: scope, settingsScope: scope,
                settings: { ...state.settings, ...machineAdministrationTargetPreferencesFixture({
                    [MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.providers]: savedTarget,
                }, scope)} }));
            let destination = '';
            await dispatchProviderRecoveryAction({
                router: { push: route => { destination = String(route); } },
                recovery: { action: 'review_connection', connectionId: ProviderConnectionIdSchema.parse('home-local-connection'), machine: sessionTarget },
            });
            const params = new URL(destination, 'https://happier.example.test').searchParams;
            providerRecoveryRoute.params = Object.fromEntries(params);
            const hook = await renderHook(() => useProviderSettingsTarget());
            try {
                expect(hook.getCurrent().accountServerId).toBe(sessionHome.id);
                expect(hook.getCurrent().selection.selectedTarget).toEqual(sessionTarget);
                expect(readMachineAdministrationTargetPreferencesFixture()[
                    MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.providers
                ]).toEqual(savedTarget);
                const modelsDestination = providerConnectionModelsRoute('home-local-connection', { machine: sessionTarget });
                providerRecoveryRoute.params = Object.fromEntries(new URL(modelsDestination, 'https://happier.example.test').searchParams);
                const modelsHook = await renderHook(() => useProviderSettingsTarget());
                try {
                    expect(modelsHook.getCurrent().accountServerId).toBe(sessionHome.id);
                    expect(modelsHook.getCurrent().selection.selectedTarget).toEqual(sessionTarget);
                } finally { await modelsHook.unmount(); }
            } finally { await hook.unmount(); }
        } finally {
            storage.setState(previous);
            await removeServerProfile(sessionHome.id);
            await removeServerProfile(providersHome.id);
        }
    });

    it('keeps Providers quiet for unrelated Machine metadata and Session arrivals while labels and eligibility stay live', async () => {
        const { useProviderSettingsTarget } = await import('@/providers/hooks/targetMachine');
        const previous = storage.getState();
        const home = await network.addHome('https://providers-target-facts.example.test', 'providers-target-owner', {
            serverIdentityId: 'srv_providers_target_facts',
        });
        const scope = { serverId: home.id, accountId: home.accountId };
        await setActiveServerId(home.id);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        let machine = createMachineFixture({ id: 'provider-target', activeAt: Date.now(),
            metadata: { ...createMachineFixture().metadata!, displayName: 'Provider target' } });
        const target = { serverIdentityId: 'srv_providers_target_facts', machineId: machine.id };
        try {
            storage.setState(state => ({ profileScope: scope, settingsScope: scope,
                settings: { ...state.settings, ...machineAdministrationTargetPreferencesFixture({ providers: target }, scope)} }));
            storage.getState().applyMachines([machine], true, { sourceServerId: home.id });
            storage.getState().markMachineListSettled(home.id);
            const counter = createRenderCommitCounter();
            const hook = await renderHook(() => {
                useRenderCommitCounter(counter);
                return useProviderSettingsTarget();
            });
            try {
                await vi.waitFor(() => expect(hook.getCurrent().machineId).toBe(machine.id));
                const baseline = hook.getCurrent();
                counter.reset();
                for (let index = 1; index <= 10; index += 1) {
                    machine = { ...machine, metadataVersion: machine.metadataVersion + 1,
                        updatedAt: machine.updatedAt + 1,
                        metadata: { ...machine.metadata!, happyCliVersion: `unrelated-${index}` } };
                    await act(async () => storage.getState().applyMachines([machine], false, { sourceServerId: home.id }));
                }
                const machineCounts = counter.read();
                counter.reset();
                for (let index = 1; index <= 10; index += 1) {
                    await act(async () => storage.getState().applySessions([createSessionFixture({
                        id: 'providers-unrelated-session', seq: index, updatedAt: index,
                    })]));
                }
                expect({ machine: machineCounts, session: counter.read() }).toEqual({
                    machine: { renders: 0, commits: 0 }, session: { renders: 0, commits: 0 },
                });
                expect(hook.getCurrent()).toBe(baseline);
                machine = { ...machine, metadataVersion: machine.metadataVersion + 1,
                    metadata: { ...machine.metadata!, displayName: 'Renamed provider target' } };
                await act(async () => storage.getState().applyMachines([machine], false, { sourceServerId: home.id }));
                expect(counter.read().renders).toBe(1);
                expect(hook.getCurrent().machineRows[0]?.displayName).toBe('Renamed provider target');
                expect(hook.getCurrent().resolveCurrentTarget()).toEqual({ machineId: machine.id, serverId: home.id });
                counter.reset();
                machine = { ...machine, revokedAt: Date.now() };
                await act(async () => storage.getState().applyMachines([machine], false, { sourceServerId: home.id }));
                expect(counter.read().renders).toBe(1);
                expect(hook.getCurrent().machineRows).toEqual([]);
                expect(hook.getCurrent().resolveCurrentTarget()).toBeNull();
            } finally { await hook.unmount(); }
        } finally { storage.setState(previous); await removeServerProfile(home.id); }
    });
    it.each([3, 30])('keeps a selected-target reader (Plugins summary) quiet while %s other Machines open their content', async (others) => {
        const { usePluginAdministrationSummary } = await import('@/components/settings/plugins/model/pluginAdministrationSummary');
        const previous = storage.getState();
        const home = await network.addHome(`https://selected-reader-${others}.example.test`, 'selected-reader-owner', {
            serverIdentityId: `srv_selected_reader_${others}`,
        });
        const scope = { serverId: home.id, accountId: home.accountId };
        await setActiveServerId(home.id);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const selected = createMachineFixture({ id: 'selected-reader-target', activeAt: Date.now() });
        const fleet = Array.from({ length: others }, (_, index) => createMachineFixture({ id: `selected-reader-other-${index}`,
            activeAt: Date.now(), metadata: null, metadataVersion: 1 }));
        try {
            storage.setState(state => ({ profileScope: scope, settingsScope: scope, settings: { ...state.settings,
                ...machineAdministrationTargetPreferencesFixture({ plugins: { serverIdentityId: `srv_selected_reader_${others}`, machineId: selected.id } }, scope)} }));
            storage.getState().applyMachines([selected, ...fleet], true, { sourceServerId: home.id });
            storage.getState().markMachineListSettled(home.id);
            const counter = createRenderCommitCounter();
            const hook = await renderHook(() => { useRenderCommitCounter(counter); return usePluginAdministrationSummary(); });
            try {
                await act(async () => {});
                counter.reset();
                for (const machine of fleet) {
                    await act(async () => storage.getState().applyMachines([{ ...machine, metadataVersion: 2,
                        metadata: { ...createMachineFixture().metadata!, displayName: `Opened ${machine.id}` } }], false, { sourceServerId: home.id }));
                }
                expect(counter.read().renders).toBe(0);
            } finally { await hook.unmount(); }
        } finally { storage.setState(previous); await removeServerProfile(home.id); }
    });
    it('keeps an exact source Account selection inside its Home and retires it on Account replacement', async () => {
        const syncRuntime = await import('@/sync/syncEngine');
        const requiredSync: typeof import('@/sync/sync') = createRequire(import.meta.url)('../../../sync.ts');
        requiredSync.registerSyncRuntime(syncRuntime);
        const previous = storage.getState();
        const sourceUrl = 'https://administration-source-account.example.test';
        const source = await network.addHome(sourceUrl, 'source-owner', { serverIdentityId: 'srv_source_account' });
        const other = await network.addHome('https://administration-foreign-account.example.test', 'foreign-owner', {
            serverIdentityId: 'srv_foreign_account',
        });
        const accountScope = { serverId: source.id, accountId: source.accountId };
        const sourceTarget = { serverIdentityId: 'srv_source_account', machineId: 'source-machine' };
        const foreignScope = { serverId: other.id, accountId: other.accountId };
        const foreignTarget = { serverIdentityId: 'srv_foreign_account', machineId: 'foreign-machine' };
        const sourceMachine = createPublishedMachineFixture({ id: sourceTarget.machineId, activeAt: Date.now() });
        const foreignMachine = createPublishedMachineFixture({ id: foreignTarget.machineId, activeAt: Date.now() });
        await setActiveServerId(other.id);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        try {
            replaceMachineAdministrationTargetPreferencesFixture(foreignScope, { plugins: foreignTarget });
            storage.setState({ profileScope: foreignScope, settingsScope: foreignScope,
                machines: { [foreignMachine.id]: foreignMachine },
                machineListByServerId: { [source.id]: [sourceMachine], [other.id]: [foreignMachine] },
                machineListStatusByServerId: { [source.id]: 'idle', [other.id]: 'idle' } });
            const hook = await renderHook(() => useMachineAdministrationTargetSelection('plugins', { accountScope, rows: 'choices' }));
            try {
                await vi.waitFor(() => expect(hook.getCurrent().pickerRows.map(row => row.candidate.target)).toEqual([sourceTarget]));
                expect(hook.getCurrent().selectedTarget).toEqual(foreignTarget);
                expect(hook.getCurrent().canExecute).toBe(false);
                expect(hook.getCurrent().resolveExecutionTarget()).toBeNull();
                await act(async () => replaceMachineAdministrationTargetPreferencesFixture(foreignScope, {}));
                await vi.waitFor(() => expect(hook.getCurrent().selectedTarget).toEqual(sourceTarget));
                expect(hook.getCurrent().resolveExecutionTarget()?.target).toEqual(sourceTarget);
                await act(async () => network.setAccount(sourceUrl, 'replacement-owner'));
                // A live machine in the same Home cannot lend a replacement Account authority
                // over a template captured from the original Account.
                await act(async () => storage.setState({ machineListByServerId: {
                    [source.id]: [sourceMachine], [other.id]: [foreignMachine],
                }, machineListStatusByServerId: { [source.id]: 'idle', [other.id]: 'idle' } }));
                await vi.waitFor(() => expect(hook.getCurrent().pickerRows).toEqual([]));
                expect(hook.getCurrent().canExecute).toBe(false);
                expect(hook.getCurrent().resolveExecutionTarget()).toBeNull();
            } finally { await hook.unmount(); }
        } finally {
            storage.setState(previous);
            await removeServerProfile(source.id);
            await removeServerProfile(other.id);
        }
    });

    it('keeps the real Plugins target consumer settled across 196 Machine arrivals', async () => {
        const syncRuntime = await import('@/sync/syncEngine');
        const requiredSync: typeof import('@/sync/sync') = createRequire(import.meta.url)('../../../sync.ts');
        requiredSync.registerSyncRuntime(syncRuntime);
        const { usePluginsAdministrationTarget } = await import('@/components/settings/plugins/model/usePluginsAdministrationTarget');
        const previous = storage.getState();
        const url = 'https://plugins-hydration-consumer.example.test';
        await upsertServerProfile({ serverUrl: url, name: 'Hydration consumer' });
        const profile = await setServerProfileIdentityForUrl(url, 'srv_hydration_consumer');
        if (!profile) throw new Error('Expected Home');
        const scope = { serverId: profile.id, accountId: 'hydration-consumer-account' };
        await network.addHome(url, scope.accountId);
        await setActiveServerId(profile.id);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const target = { serverIdentityId: profile.serverIdentityId!, machineId: 'hydration-0' };
        const rows = Array.from({ length: 196 }, (_, index) => createMachineFixture({ id: `hydration-${index}`,
            activeAt: Date.now(), metadata: null, availability: undefined }));
        try {
            storage.setState(state => ({ profileScope: scope, settingsScope: scope,
                settings: { ...state.settings, ...machineAdministrationTargetPreferencesFixture({
                    [MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.plugins]: target,
                }, scope)} }));
            storage.getState().applyMachines(rows, true, { sourceServerId: profile.id });
            storage.getState().markMachineListSettled(profile.id);
            const renders = createRenderCommitCounter();
            const hook = await renderHook(() => {
                useRenderCommitCounter(renders);
                return usePluginsAdministrationTarget({ enabled: false });
            });
            try {
                expect(hook.getCurrent().administration.selection.selectedTarget).toEqual(target);
                await vi.waitFor(() => expect(hook.getCurrent().capabilitiesAccountId).toBe(scope.accountId));
                renders.reset();
                for (const row of rows) {
                    await act(async () => storage.getState().applyMachines([{ ...row,
                        metadata: createMachineFixture().metadata, availability: { kind: 'available' },
                    }], false, { sourceServerId: profile.id }));
                }
                expect(hook.getCurrent().administration.selection.selectedTarget).toEqual(target);
                expect(hook.getCurrent().administration.selection.pickerRows).toHaveLength(1);
                expect(hook.getCurrent().daemonTransportOnline).toBe(true);
                expect(renders.read().renders).toBe(renders.read().commits);
            } finally { await hook.unmount(); }
        } finally { storage.setState(previous); await removeServerProfile(profile.id); }
    });

    it('remembers a sole automatic target as navigation state without notifying Settings consumers', async () => {
        const syncRuntime = await import('@/sync/syncEngine');
        const requiredSync: typeof import('@/sync/sync') = createRequire(import.meta.url)('../../../sync.ts');
        requiredSync.registerSyncRuntime(syncRuntime);
        const previous = storage.getState();
        const url = 'https://administration-automatic-memory.example.test';
        await upsertServerProfile({ serverUrl: url, name: 'Automatic target' });
        const profile = await setServerProfileIdentityForUrl(url, 'srv_automatic_memory');
        if (!profile) throw new Error('Expected Home');
        const scope = { serverId: profile.id, accountId: 'automatic-target-account' };
        const machine = createMachineFixture({ id: 'sole-machine', activeAt: Date.now(), presenceProtocolVersion: 1 });
        await network.addHome(url, scope.accountId);
        await setActiveServerId(profile.id);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        try {
            storage.setState(state => ({ profileScope: scope, settingsScope: scope,
                machineListByServerId: { [profile.id]: [machine] },
                machineListStatusByServerId: { [profile.id]: 'idle' },
                settings: { ...state.settings, ...machineAdministrationTargetPreferencesFixture({}, scope)} }));
            const settings = storage.getState().settings;
            const hook = await renderHook(() => useMachineAdministrationTargetSelection('agents'));
            const target = { serverIdentityId: 'srv_automatic_memory', machineId: 'sole-machine' };
            // A retained active bit is not an answer; the same row becomes selectable on live publication.
            expect(hook.getCurrent().state.kind).toBe('unselected');
            expect(hook.getCurrent().candidates).toMatchObject([{ availability: 'unknown' }]);
            expect(hook.getCurrent().selectedTarget).toBeNull();
            expect(hook.getCurrent().canExecute).toBe(false);
            expect(hook.getCurrent().resolveExecutionTarget()).toBeNull();
            await act(async () => publishMachineActivity(machine, { active: true, activeAt: machine.activeAt }, []));
            expect(hook.getCurrent().selectedTarget).toEqual(target);
            expect(hook.getCurrent().resolveExecutionTarget()?.target).toEqual(target);
            expect(storage.getState().settings).toBe(settings);
            await hook.unmount();
            const restored = await renderHook(() => useMachineAdministrationTargetSelection('agents', { allowSoleCandidate: false }));
            expect(restored.getCurrent().selectedTarget).toEqual(target);
            await restored.unmount();
        } finally { storage.setState(previous); await removeServerProfile(profile.id); }
    });
    it.each(['automatic own', 'only shared', 'remembered shared'] as const)('limits own-Machine selection: %s', async scenario => {
        const previous = storage.getState();
        const url = 'https://administration-own-machines.example.test';
        await upsertServerProfile({ serverUrl: url });
        const profile = await setServerProfileIdentityForUrl(url, 'srv_own_machines');
        if (!profile) throw new Error('Expected Home');
        const scope = { serverId: profile.id, accountId: 'picker-guest' };
        const selectionKey = MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.memory;
        const own = createPublishedMachineFixture({ id: 'guest-machine', activeAt: Date.now() });
        const shared = createPublishedMachineFixture({
            id: 'owner-shared-machine', activeAt: Date.now(), isShared: true,
            access: { custodian: { accountId: 'picker-owner', displayName: 'Owner' },
                role: 'use', resourceMode: 'e2ee', accessState: 'ready' },
        });
        const ownTarget = { serverIdentityId: 'srv_own_machines', machineId: own.id };
        const sharedTarget = { ...ownTarget, machineId: shared.id };
        const machines = scenario === 'only shared' ? [shared] : [shared, own];
        await network.addHome(url, scope.accountId);
        await setActiveServerId(profile.id);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        try {
            const preferences: Parameters<typeof machineAdministrationTargetPreferencesFixture>[0] =
                scenario === 'remembered shared' ? { [selectionKey]: sharedTarget } : {};
            storage.setState(state => ({
                profileScope: scope, settingsScope: scope,
                machineListByServerId: { [profile.id]: machines },
                machineListStatusByServerId: { [profile.id]: 'idle' },
                settings: { ...state.settings, ...machineAdministrationTargetPreferencesFixture(preferences, scope) },
            }));
            const control = await renderHook(() => useMachineAdministrationTargetSelection('agents', {
                rows: 'choices', allowSoleCandidate: false, initialTarget: sharedTarget,
            }));
            try {
                expect(control.getCurrent().pickerRows.map(row => row.candidate.target)).toContainEqual(sharedTarget);
                expect(control.getCurrent().resolveExecutionTarget()?.target).toEqual(sharedTarget);
            } finally { await control.unmount(); }

            const options = { machines: 'own', rows: 'selected' } as const;
            const hook = await renderHook((open: boolean) => {
                const selection = useMachineAdministrationTargetSelection(selectionKey, options);
                return { selection, choices: useOpenTargetSelectionChoices(selection, { enabled: open }) };
            }, { initialProps: false });
            try {
                const target = scenario === 'automatic own' ? ownTarget : null;
                const current = hook.getCurrent().selection;
                expect(current.selectedTarget).toEqual(target);
                expect(current.state.kind).toBe(target ? 'online' : 'unselected');
                expect(current.resolveExecutionTarget()?.target ?? null).toEqual(target);
                expect(current.candidates.map(candidate => candidate.target)).not.toContainEqual(sharedTarget);
                const { choices } = await hook.rerender(true);
                const availableTargets = scenario === 'only shared' ? [] : [ownTarget];
                expect(choices.selectedTarget).toEqual(target);
                expect(choices.candidates.map(candidate => candidate.target)).toEqual(availableTargets);
                expect(choices.pickerRows.map(row => row.candidate.target)).toEqual(availableTargets);
            } finally { await hook.unmount(); }
        } finally { storage.setState(previous); await removeServerProfile(profile.id); }
    });

    it.each(['select', 'clear'] as const)('admits explicit %s through Settings Actions before changing an unavailable route', async (intent) => {
        const previous = storage.getState();
        const saved = { serverIdentityId: 'srv_route_recovery', machineId: 'chosen-machine' };
        const requested = { serverIdentityId: 'srv_route_recovery', machineId: 'missing-machine' };
        const { createSecretSettingsTestHarness } = await import('@/components/settings/secrets/secretSettingsTestHarness');
        const account = await createSecretSettingsTestHarness({ accountId: 'route-recovery-account', serverIdentityId: saved.serverIdentityId,
            handleRequest: machineInventoryHttpResponse('route-recovery-account', [saved.machineId, 'other-machine']),
            settings: settingsParse({ actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } } }) });
        const scope = account.scope;
        try {
            replaceMachineAdministrationTargetPreferencesFixture(scope, { agents: saved });
            const { sync } = await import('@/sync/sync');
            await sync.refreshMachines({ serverId: scope.serverId });
            const hook = await renderHook(() => useMachineAdministrationTargetSelection('agents', { initialTarget: requested, rows: 'choices' }));
            expect(hook.getCurrent().selectedTarget).toEqual(requested);
            expect(hook.getCurrent().resolveExecutionTarget()).toBeNull();
            await act(async () => hook.getCurrent().selectTarget({ ...saved, serverIdentityId: 'srv_wrong_home' }));
            expect(hook.getCurrent().selectedTarget).toEqual(requested);
            await act(async () => intent === 'select' ? hook.getCurrent().selectTarget(saved) : hook.getCurrent().clearTarget());
            expect(hook.getCurrent().selectedTarget).toEqual(requested);
            expect(readMachineAdministrationTargetPreferencesFixture().agents).toEqual(saved);
            await act(async () => account.replaceSettings(settingsParse({ ...account.persistedSettings,
                actionsSettingsV1: { v: 1 } })));
            await act(async () => intent === 'select' ? hook.getCurrent().selectTarget(saved) : hook.getCurrent().clearTarget());
            await vi.waitFor(() => expect(hook.getCurrent().selectedTarget).toEqual(intent === 'select' ? saved : null));
            if (intent === 'select') {
                await vi.waitFor(() => expect(hook.getCurrent().resolveExecutionTarget()?.target).toEqual(saved));
            } else {
                expect(hook.getCurrent().state.kind).toBe('unselected');
                expect(hook.getCurrent().resolveExecutionTarget()).toBeNull();
            }
            if (intent === 'select') {
                const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
                const execute = createFrontDoorActionExecute();
                for (const surface of ['agent', 'cli'] as const) {
                    const input = { anchor: 'machines.administrationTarget', key: `parity.${surface}`, value: saved };
                    const context = { surface, authority: 'account_automation', serverId: scope.serverId, expectedAccountId: scope.accountId } as const;
                    await act(async () => {
                        expect(await execute('settings.set', input, context)).toMatchObject({ ok: true });
                    });
                    expect(readMachineAdministrationTargetPreferencesFixture()[input.key]).toEqual(saved);
                    expect(readMachineAdministrationTargetPreferencesFixture().agents).toEqual(saved);
                    expect(await execute('settings.get', { anchor: input.anchor, key: input.key }, context))
                        .toMatchObject({ ok: true, result: { value: saved } });
                    expect(await execute('settings.get', { anchor: input.anchor, key: input.key, includeVersion: true }, context))
                        .toMatchObject({ ok: false, errorCode: 'setting_conditional_mutation_unsupported' });
                    await act(async () => {
                        expect(await execute('settings.set', { ...input, value: null }, context)).toMatchObject({ ok: true });
                    });
                    expect(readMachineAdministrationTargetPreferencesFixture()[input.key]).toBeUndefined();
                }
            }
            await hook.unmount();
        } finally { standardCleanup(); await account.dispose(); storage.setState(previous); }
    });
    it('uses an available route target transiently and persists only an explicit selection', async () => {
        const previous = storage.getState();
        const saved = { serverIdentityId: 'srv_route_transient', machineId: 'chosen-machine' };
        const requested = { ...saved, machineId: 'route-machine' };
        const chosen = { ...saved, machineId: 'next-machine' };
        const { createSecretSettingsTestHarness } = await import('@/components/settings/secrets/secretSettingsTestHarness');
        const account = await createSecretSettingsTestHarness({ accountId: 'route-transient-account', serverIdentityId: saved.serverIdentityId,
            handleRequest: machineInventoryHttpResponse('route-transient-account', [saved.machineId, requested.machineId, chosen.machineId]) });
        try {
            replaceMachineAdministrationTargetPreferencesFixture(account.scope, { agents: saved });
            const { sync } = await import('@/sync/sync');
            await sync.refreshMachines({ serverId: account.scope.serverId });
            const hook = await renderHook(() => useMachineAdministrationTargetSelection('agents', { initialTarget: requested, rows: 'choices' }));
            try {
                expect(hook.getCurrent().selectedTarget).toEqual(requested);
                await vi.waitFor(async () => {
                    await act(async () => {});
                    expect(hook.getCurrent().resolveExecutionTarget()?.target).toEqual(requested);
                });
                expect(readMachineAdministrationTargetPreferencesFixture().agents).toEqual(saved);
                await act(async () => hook.getCurrent().selectTarget(chosen));
                expect(hook.getCurrent().selectedTarget).toEqual(chosen);
                expect(readMachineAdministrationTargetPreferencesFixture().agents).toEqual(chosen);
            } finally { await hook.unmount(); }
            const reopened = await renderHook(() => useMachineAdministrationTargetSelection('agents'));
            try { expect(reopened.getCurrent().selectedTarget).toEqual(chosen); }
            finally { await reopened.unmount(); }
        } finally { standardCleanup(); await account.dispose(); storage.setState(previous); }
    });
    it('keeps an unavailable explicit route target instead of borrowing the saved Machine on another Home', async () => {
        const previous = storage.getState();
        const saved = { serverIdentityId: 'srv_saved', machineId: 'same-machine' };
        const requested = { serverIdentityId: 'srv_requested', machineId: 'same-machine' };
        const scope = { serverId: saved.serverIdentityId, accountId: 'unavailable-route-account' };
        try {
            storage.setState({ settingsScope: scope });
            replaceMachineAdministrationTargetPreferencesFixture(scope, { agents: saved });
            const hook = await renderHook(() => useMachineAdministrationTargetSelection('agents', {
                enabled: false, initialTarget: requested,
            }));
            expect(hook.getCurrent().selectedTarget).toEqual(requested);
            expect(hook.getCurrent().state).toMatchObject({ kind: 'missing', target: requested });
            expect(hook.getCurrent().resolveExecutionTarget()).toBeNull();
            expect(readMachineAdministrationTargetPreferencesFixture().agents).toEqual(saved);
        } finally { storage.setState(previous); }
    });
    it('leaves Plugin administration unresolved when more than one Account machine is eligible', async () => {
        // Vitest's ESM graph and the lazy Node require boundary have separate
        // module instances. Register the real engine in the latter, as app entry does.
        const syncRuntime = await import('@/sync/syncEngine');
        const requiredSync: typeof import('@/sync/sync') = createRequire(import.meta.url)('../../../sync.ts');
        requiredSync.registerSyncRuntime(syncRuntime);
        const previous = storage.getState();
        const serverUrl = 'https://plugin-initial-target.example.test';
        await upsertServerProfile({ serverUrl, name: 'Plugin initial target' });
        const profile = await setServerProfileIdentityForUrl(serverUrl, 'srv_plugin_initial_target');
        if (!profile) throw new Error('Test profile was not created');
        const scope = { serverId: profile.id, accountId: 'plugin-initial-account' };
        await network.addHome(serverUrl, scope.accountId);
        await setActiveServerId(profile.id);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const metadata = createMachineFixture().metadata!;
        const machine = createPublishedMachineFixture({ id: 'online-plugin-machine', activeAt: Date.now(),
            metadata: { ...metadata, displayName: 'Build', host: 'alice' } });
        const other = createPublishedMachineFixture({ id: 'other-plugin-machine', activeAt: Date.now(),
            metadata: { ...metadata, displayName: 'Build', host: 'Build' },
            access: { custodian: { accountId: scope.accountId, displayName: 'Alice' },
                role: 'manage', resourceMode: 'plain', accessState: 'ready' } });
        const selectionKey = MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.plugins;
        try {
            storage.setState((state) => ({
                profile: { ...state.profile, id: scope.accountId },
                profileScope: scope,
                settingsScope: scope,
                machineListByServerId: { [profile.id]: [other, machine] },
                machineListStatusByServerId: { [profile.id]: 'idle' },
                settings: { ...state.settings, ...machineAdministrationTargetPreferencesFixture({}, scope)},
            }));
            // Observe actual projection work; the spy delegates to the real name owner.
            const names = vi.spyOn(machineDisplayNames, 'resolveMachineDisplayNameParts');
            let maxNameProjectionsPerRender = 0;
            const hook = await renderHook(() => {
                const before = names.mock.calls.length;
                const selection = useMachineAdministrationTargetSelection(selectionKey, { rows: 'choices' });
                maxNameProjectionsPerRender = Math.max(maxNameProjectionsPerRender, names.mock.calls.length - before);
                return selection;
            });
            try {
                expect(hook.getCurrent().pickerRows).toHaveLength(2);
                expect(hook.getCurrent().candidates.map(candidate => candidate.availability)).toEqual(['online', 'online']);
                expect(maxNameProjectionsPerRender).toBe(1);
                expect(hook.getCurrent().pickerRows.every(row => hook.getCurrent().candidates.includes(row.candidate))).toBe(true);
                expect(hook.getCurrent().selectedTarget).toBeNull();
                expect(hook.getCurrent().resolveExecutionTarget()).toBeNull();
                expect(readMachineAdministrationTargetPreferencesFixture()[selectionKey]).toBeUndefined();
                const chosen: string[] = [];
                function PolicyMenu() {
                    const { addItems } = useMachineChoices([], 'policy');
                    return <MachineChoiceAddRow testIDPrefix="policy" note="Other machines" emptyLabel="All machines chosen"
                        addItems={addItems} onAdd={id => chosen.push(id)} />;
                }
                const screen = await renderScreen(<PolicyMenu />);
                try {
                    const menu = screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'policy:add');
                    const rows = new Map(menu?.props.items.map((row: { id: string; title: string }) => [row.id, row.title]));
                    expect(rows.get(machine.id)).toBe('Build · onli');
                    expect(rows.get(other.id)).toBe('Build · othe');
                    await act(async () => { menu!.props.onSelect(machine.id); menu!.props.onSelect(other.id); });
                    expect(chosen).toEqual([machine.id, other.id]);
                } finally {
                    await screen.unmount();
                }
                await act(async () => storage.setState({ machineListByServerId: { [profile.id]: [other,
                    createPublishedMachineFixture({ ...machine, metadata: { ...machine.metadata!, displayName: 'Renamed machine' } }),
                ] } }));
                const updated = hook.getCurrent();
                expect(updated.candidates.find(candidate => candidate.target.machineId === machine.id)?.displayName).toBe('Renamed machine');
                expect(updated.pickerRows.every(row => updated.candidates.includes(row.candidate))).toBe(true);
            } finally {
                await hook.unmount();
                names.mockRestore();
            }
        } finally {
            storage.setState(previous);
            await removeServerProfile(profile.id);
        }
    });

    it('uses this device target independently of the Account policy document', async () => {
        const previous = storage.getState();
        const local = { serverIdentityId: 'srv_one', machineId: 'local-machine' };
        const scope = { serverId: local.serverIdentityId, accountId: 'independent-device-account' };
        try {
            storage.setState({ settingsScope: scope });
            replaceMachineAdministrationTargetPreferencesFixture(scope, { agents: local });
            const hook = await renderHook(() => useMachineAdministrationTargetSelection('agents', {
                enabled: false, allowSoleCandidate: false,
            }));
            expect(hook.getCurrent().selectedTarget).toEqual(local);
            await act(async () => replaceMachineAdministrationTargetPreferencesFixture(scope, {}));
            expect(hook.getCurrent().selectedTarget).toBeNull();
            expect(storage.getState().settings).toBe(previous.settings);
            await hook.unmount();
        } finally { storage.setState(previous); }
    });

    it('rejects captured work after exact selection, daemon lifetime, or live inventory changes', async () => {
        const previousState = storage.getState();
        const serverUrl = 'https://administration-currentness.example.test';
        await upsertServerProfile({ serverUrl, name: 'Administration currentness' });
        const profile = await setServerProfileIdentityForUrl(serverUrl, 'srv_administration_currentness');
        if (!profile) throw new Error('Test profile was not created');
        const selectionKey = MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.providers;
        const targetA = { serverIdentityId: profile.serverIdentityId!, machineId: 'machine-a' };
        const targetB = { serverIdentityId: profile.serverIdentityId!, machineId: 'machine-b' };
        const machineA = createPublishedMachineFixture({ id: targetA.machineId, activeAt: Date.now(), daemonStateVersion: 1 });
        const machineB = createPublishedMachineFixture({ id: targetB.machineId, activeAt: Date.now(), daemonStateVersion: 1 });
        const scope = { serverId: profile.id, accountId: 'administration-currentness-account' };
        await network.addHome(serverUrl, scope.accountId);
        await setActiveServerId(profile.id);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());

        try {
            storage.setState((state) => ({
                isDataReady: true,
                profileScope: scope,
                settingsScope: scope,
                machineListByServerId: { [profile.id]: [machineA, machineB] },
                machineListStatusByServerId: { [profile.id]: 'idle' },
                settings: {
                    ...state.settings,
                    ...machineAdministrationTargetPreferencesFixture({ [selectionKey]: targetA }, scope),
                },
            }));
            const hook = await renderHook(
                ({ enabled }: { enabled: boolean }) => {
                    const selection = useMachineAdministrationTargetSelection(
                        selectionKey, { enabled, allowSoleCandidate: false },
                    );
                    return useMachineAdministrationExecutionTargetBinding(selection);
                },
                { initialProps: { enabled: true } },
            );
            const initialBinding = hook.getCurrent();
            const requestedSelection = initialBinding.selectionKey;
            const capturedA = initialBinding.resolveExactExecutionTarget(targetA);
            if (!capturedA) throw new Error('Initial target did not resolve');
            expect(capturedA.target).toEqual(targetA);
            expect(initialBinding.resolveExactExecutionTarget(targetB)).toBeNull();
            expect(initialBinding.resolveExactExecutionTarget({ ...targetA, serverIdentityId: 'another-server' })).toBeNull();
            expect(initialBinding.resolveExactExecutionTarget(null)).toBeNull();
            expect(initialBinding.isExecutionTargetCurrent(requestedSelection, capturedA)).toBe(true);

            for (const target of [targetB, targetA]) {
                await act(async () => {
                    storage.setState((state) => ({
                        settings: {
                            ...state.settings,
                            ...machineAdministrationTargetPreferencesFixture({ [selectionKey]: target }),
                        },
                    }));
                });
                expect(initialBinding.resolveExactExecutionTarget(target)?.target).toEqual(target);
                expect(initialBinding.isSelectionCurrent(requestedSelection)).toBe(target === targetA);
                expect(initialBinding.isExecutionTargetCurrent(requestedSelection, capturedA)).toBe(false);
                expect(hook.getCurrent().resolveExactExecutionTarget).toBe(initialBinding.resolveExactExecutionTarget);
                expect(hook.getCurrent().isExecutionTargetCurrent).toBe(initialBinding.isExecutionTargetCurrent);
            }

            const returnedA = initialBinding.resolveExactExecutionTarget(targetA);
            if (!returnedA) throw new Error('Returned target did not resolve');
            expect(returnedA.selectionRevision).toBeGreaterThan(capturedA.selectionRevision ?? -1);
            await act(async () => {
                storage.setState({
                    machineListByServerId: {
                        [profile.id]: [createPublishedMachineFixture({ ...machineA, daemonStateVersion: 2 }), machineB],
                    },
                });
            });
            expect(initialBinding.isExecutionTargetCurrent(requestedSelection, returnedA)).toBe(false);

            await act(async () => {
                storage.setState({ machineListStatusByServerId: { [profile.id]: 'loading' } });
            });
            expect(initialBinding.resolveExactExecutionTarget(targetA)?.machine.daemonStateVersion).toBe(2);
            await act(async () => {
                storage.setState({ machineListByServerId: { [profile.id]: [createPublishedMachineFixture({
                    ...machineA, daemonStateVersion: 2,
                    keyBasis: { metadataVersion: machineA.metadataVersion + 1, daemonStateVersion: 2, dataEncryptionKey: machineA.dataEncryptionKey ?? null },
                }), machineB] } });
            });
            expect(initialBinding.resolveExactExecutionTarget(targetA)).toBeNull();
            await act(async () => {
                storage.setState({
                    machineListStatusByServerId: { [profile.id]: 'idle' },
                    machineListByServerId: { [profile.id]: [createPublishedMachineFixture({
                        ...machineA, metadataVersion: machineA.metadataVersion + 1, daemonStateVersion: 2,
                        keyBasis: { metadataVersion: machineA.metadataVersion + 1, daemonStateVersion: 2, dataEncryptionKey: machineA.dataEncryptionKey ?? null },
                    }), machineB] },
                });
            });
            expect(initialBinding.resolveExactExecutionTarget(targetA)?.machine.daemonStateVersion).toBe(2);
            await hook.rerender({ enabled: false });
            expect(initialBinding.resolveExactExecutionTarget(targetA)).toBeNull();
            await hook.unmount();
        } finally {
            storage.setState(previousState);
            await removeServerProfile(profile.id);
        }
    });

    it('suspends detailed inventory while idle and resumes with the current exact target', async () => {
        const previousState = storage.getState();
        const serverUrl = 'https://memory-demand.example.test';
        await upsertServerProfile({ serverUrl, name: 'Memory demand' });
        const profile = await setServerProfileIdentityForUrl(serverUrl, 'srv_memory_demand');
        if (!profile) throw new Error('Test profile was not created');
        const target = { serverIdentityId: 'srv_memory_demand', machineId: 'memory-machine' };
        const machine = createPublishedMachineFixture({ id: target.machineId, activeAt: Date.now() });
        const selectionKey = MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.memory;
        const scope = { serverId: profile.id, accountId: 'memory-demand-account' };
        await network.addHome(serverUrl, scope.accountId);
        await setActiveServerId(profile.id);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());

        try {
            storage.setState((state) => ({
                isDataReady: true,
                profileScope: scope,
                settingsScope: scope,
                machineListByServerId: { [profile.id]: [machine] },
                machineListStatusByServerId: { [profile.id]: 'idle' },
                settings: {
                    ...state.settings,
                    ...machineAdministrationTargetPreferencesFixture({ [selectionKey]: target }, scope),
                },
            }));
            let renders = 0;
            const hook = await renderHook(({ enabled }: { enabled: boolean }) => {
                renders += 1;
                return useMachineAdministrationTargetSelection(selectionKey, { enabled, allowSoleCandidate: false });
            }, { initialProps: { enabled: true }, flushOptions: { cycles: 1, turns: 4 } });
            expect(hook.getCurrent().canExecute).toBe(true);
            expect(hook.getCurrent().resolveExecutionTarget()?.machine.id).toBe(machine.id);

            await hook.rerender({ enabled: false });
            const settledRenders = renders;
            const latest = createPublishedMachineFixture({ ...machine, updatedAt: 2, activeAt: Date.now() + 1 });
            await act(async () => {
                storage.setState({
                    machineListByServerId: { [profile.id]: [latest] },
                    machineListStatusByServerId: { [profile.id]: 'loading' },
                });
            });
            expect(renders).toBe(settledRenders);
            expect(hook.getCurrent().pickerRows).toEqual([]);
            expect(hook.getCurrent().canExecute).toBe(false);
            expect(hook.getCurrent().resolveExecutionTarget()).toBeNull();

            await act(async () => {
                storage.setState({ machineListStatusByServerId: { [profile.id]: 'idle' } });
            });
            await hook.rerender({ enabled: true });
            expect(hook.getCurrent().selectedTarget).toEqual(target);
            expect(hook.getCurrent().canExecute).toBe(true);
            expect(hook.getCurrent().resolveExecutionTarget()?.machine).toBe(latest);
            expect(hook.getCurrent().pickerRows[0]?.machine.updatedAt).toBe(2);
            await hook.unmount();
        } finally {
            storage.setState(previousState);
            await removeServerProfile(profile.id);
        }
    });

    it('holds zero fleet, managed-inventory, and presence subscriptions while MachineAdministrationTargetSelector is closed, acquires choices on open, and releases on close', async () => {
        const { createElement } = await import('react');
        const { flushHookEffects } = await import('@/dev/testkit');
        const { MachineAdministrationTargetSelector } = await import('@/components/settings/machines/MachineAdministrationTargetSelector');
        const previous = storage.getState();
        const home = await network.addHome('https://administration-closed-demand.example.test', 'closed-demand-owner', {
            serverIdentityId: 'srv_closed_demand',
        });
        await setActiveServerId(home.id);
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const now = Date.now();
        const selected = createPublishedMachineFixture({
            id: 'selected-box',
            active: true,
            activeAt: now,
            presenceProtocolVersion: 1,
            metadata: { ...createMachineFixture().metadata!, displayName: 'Selected Box' },
        });
        const others = Array.from({ length: 10 }, (_, index) => createPublishedMachineFixture({
            id: `other-box-${index}`,
            active: true,
            activeAt: now,
            presenceProtocolVersion: 1,
            metadata: { ...createMachineFixture().metadata!, displayName: `Other Box ${index}` },
        }));
        const target = { serverIdentityId: 'srv_closed_demand', machineId: selected.id };
        let managedInventoryReads = 0;
        network.setHttpResponder(async input => {
            if (new URL(String(input)).pathname !== '/v1/machines/managed/actions/list') return null;
            managedInventoryReads += 1;
            return Response.json({ machines: [] });
        });
        try {
            const scope = { serverId: home.id, accountId: home.accountId };
            storage.setState(state => ({
                profileScope: scope,
                settingsScope: scope,
                settings: { ...state.settings, ...machineAdministrationTargetPreferencesFixture({ providers: target }, scope)},
            }));
            storage.getState().applyMachines([selected, ...others], true, { sourceServerId: home.id });
            storage.getState().markMachineListSettled(home.id);
            const counter = createRenderCommitCounter();
            let latestPickerRowCount = -1;
            function SelectorHarness() {
                useRenderCommitCounter(counter);
                const selection = useMachineAdministrationTargetSelection('providers');
                latestPickerRowCount = selection.pickerRows.length;
                return createElement(MachineAdministrationTargetSelector, {
                    selection,
                    presentation: 'section',
                    testIDPrefix: 'closed.demand',
                });
            }
            const screen = await renderScreen(createElement(SelectorHarness));
            try {
                await flushHookEffects({ cycles: 10 });
                // While closed: default rows === 'selected' holds only the selected row, 0 managed inventory reads, 0 fleet churn.
                expect(latestPickerRowCount).toBe(1);
                expect(managedInventoryReads).toBe(0);
                counter.reset();
                for (let index = 0; index < others.length; index += 1) {
                    const other = others[index]!;
                    await act(async () => storage.getState().applyMachines([{
                        ...other,
                        metadataVersion: other.metadataVersion + 1,
                        metadata: { ...other.metadata!, displayName: `Renamed Other ${index}` },
                    }], false, { sourceServerId: home.id }));
                }
                expect(counter.read()).toEqual({ renders: 0, commits: 0 });
                expect(managedInventoryReads).toBe(0);

                // Open the chooser: acquires choices demand (1 managed inventory read, all 11 machines offered).
                await screen.pressByTestIdAsync('closed.demand.current');
                await flushHookEffects({ cycles: 15 });
                expect(managedInventoryReads).toBe(1);
                expect(screen.findHostByTestId('closed.demand.picker-option:other-box-0')).not.toBeNull();

                // Close the chooser: releases choices demand; subsequent unrelated updates stay at 0 renders.
                await screen.pressByTestIdAsync('closed.demand.current');
                await flushHookEffects({ cycles: 5 });
                counter.reset();
                for (let index = 0; index < 5; index += 1) {
                    const other = others[index]!;
                    await act(async () => storage.getState().applyMachines([{
                        ...other,
                        metadataVersion: other.metadataVersion + 2,
                        metadata: { ...other.metadata!, displayName: `Post-close Other ${index}` },
                    }], false, { sourceServerId: home.id }));
                }
                expect(counter.read()).toEqual({ renders: 0, commits: 0 });
            } finally {
                await screen.unmount();
            }
        } finally {
            storage.setState(previous);
            await removeServerProfile(home.id);
        }
    });
});
