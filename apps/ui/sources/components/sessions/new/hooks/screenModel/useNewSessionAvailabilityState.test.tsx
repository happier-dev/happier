import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { MACHINE_AGENT_UNPLACED_SECTION } from '@/components/machines/agents/machineAgentPresentation';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { act } from 'react-test-renderer';
import { CODEX_ACP_DEP_ID, INSTALLABLE_KEYS } from '@happier-dev/protocol/installables';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { installNewSessionScreenModelCommonModuleMocks } from '../newSessionScreenModelTestHelpers';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { publishMachineActivityForTest } from '@/dev/testkit/harness/machinePresence';

installNewSessionScreenModelCommonModuleMocks({ storage: async (importOriginal) => importOriginal() });

const network = await installSessionOpsNetworkBoundary();
const { storage } = await import('@/sync/domains/state/storage');
const { useServerScopedLaunchMachine } = await import('@/sync/store/hooks');
const { getMachineCapabilitiesCacheState } = await import('@/hooks/server/useMachineCapabilitiesCache');
const { resolveDaemonCapabilitiesCacheKeySalt } = await import('@/hooks/server/useDaemonScopedMachineCapabilitiesCache');
const { useNewSessionAvailabilityState } = await import('./useNewSessionAvailabilityState');
const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
const { resetScopedMachineTransportCacheForTests } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcPool');
const { EMPTY_MACHINE_AGENTS } = await import('@/agents/machineAgents/machineAgentInventoryStore');
const { useMachinePresenceSummary } = await import('@/sync/domains/machines/reachability/useMachinePresenceSummary');
const machineAgents = { ...EMPTY_MACHINE_AGENTS, refresh: async () => {} };

beforeEach(() => {
    network.resetRequests();
    network.setHttpResponder(async (input) => new URL(String(input)).pathname === '/v1/account/encryption'
        ? Response.json({ mode: 'plain', updatedAt: 1 }) : null);
});
afterEach(async () => {
    vi.useRealTimers();
    await serverScopedRpcSocketPool.stopAll();
    serverScopedRpcSocketPool.resetForTests();
    resetScopedMachineTransportCacheForTests();
});
afterAll(() => network.dispose());

describe('machine launch readiness', () => {
    it('carries the picker’s deleted lifecycle through one exact enrolled-Machine read without probing the daemon', async () => {
        const { ManagedMachineV1Schema } = await import('@happier-dev/protocol/machines/managed/managedMachineV1');
        const home = await network.addHome('https://deleted-availability.test', 'member', { serverIdentityId: 'srv_deleted' });
        // A Machine whose managed identity is not yet confirmed is the one the picker's lifecycle read covers.
        const machine = createMachineFixture({ id: 'deleted-guest', active: false, activeAt: 1, managedMachineRef: undefined });
        const managed = ManagedMachineV1Schema.parse({ id: 'native', homeId: 'srv_deleted', custodianAccountId: 'owner',
            enrolledMachineId: machine.id, launch: { provider: { pluginId: 'custom.native', localId: 'vm' }, schemaVersion: 1,
                name: 'devbox', choices: {} }, allocation: 'confirmed-absent', creationState: 'active',
            desired: 'delete', desiredWhen: 'now', intentRevision: 2, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
        const reads: unknown[] = [];
        network.setHttpResponder(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path !== '/v1/machines/managed/actions/list') return null;
            reads.push(typeof init?.body === 'string' ? JSON.parse(init.body) : null);
            return Response.json({ machines: [managed] });
        });
        const hook = await renderHook(() => useNewSessionAvailabilityState({
            machineAgents, selectedMachineId: machine.id, selectedMachine: machine, capabilityServerId: home.id,
            machineProbesEnabled: false, externalSessionsFeatureEnabled: false, settings: settingsDefaults, resumeSessionId: null,
            backendNewSessionOptionStateByTargetKey: {}, resolvedBackendEntries: [], selectedBackendEntry: null,
            setBackendTarget: vi.fn(), machines: [machine], allProfiles: [],
        }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().selectedMachineManagedPresence?.offline?.state).toBe('resource_absent'));
            expect(reads).toEqual([expect.objectContaining({ enrolledMachineId: machine.id })]);
            await hook.rerender();
            expect(reads).toHaveLength(1);
            expect(network.requests).toEqual([]);
        } finally { await hook.unmount(); }
    });

    it('does no availability computation for unrelated settings and updates declared Account carriers', async () => {
        const catalog = await import('@/agents/catalog/catalog');
        const { settingsParse } = await import('@/sync/domains/settings/settings');
        const home = await network.addHome('https://availability-settings.example.test', 'availability-settings-owner');
        storage.getState().applySettings(settingsParse({ ...settingsDefaults, codexBackendMode: 'mcp' }), 1);
        const compute = vi.spyOn(catalog, 'getNewSessionRelevantInstallableDepKeys');
        const machine = createMachineFixture({ id: 'availability-settings', active: true, activeAt: Date.now() });
        const hook = await renderHook(() => useNewSessionAvailabilityState({
            machineAgents, selectedMachineId: machine.id, selectedMachine: machine, capabilityServerId: home.id,
            staticAgentId: 'codex', machineProbesEnabled: false, externalSessionsFeatureEnabled: false,
            pluginProjectionV2: { familiesById: { managedDependencies: { family: 'managedDependencies', entriesById: {
                [INSTALLABLE_KEYS.CODEX_ACP]: {
                    id: INSTALLABLE_KEYS.CODEX_ACP, key: INSTALLABLE_KEYS.CODEX_ACP, capabilityId: CODEX_ACP_DEP_ID,
                    sourceKind: 'github_release_binary', display: { name: 'Codex ACP' }, experimental: false,
                    defaultPolicy: { autoInstallWhenNeeded: true, autoUpdateMode: 'auto' },
                },
            } } } },
            settings: settingsDefaults, resumeSessionId: null, backendNewSessionOptionStateByTargetKey: {},
            resolvedBackendEntries: [], selectedBackendEntry: null, setBackendTarget: vi.fn(), machines: [machine], allProfiles: [],
        }));
        try {
            expect(hook.getCurrent().wizardInstallableDeps).toEqual([]);
            compute.mockClear();
            for (let revision = 2; revision <= 4; revision++) {
                await act(async () => {
                    const current = storage.getState();
                    current.applySettings({ ...current.settings, showLineNumbers: !current.settings.showLineNumbers }, revision);
                });
            }
            expect(compute).toHaveBeenCalledTimes(0);
            await act(async () => {
                storage.getState().applySettings(settingsParse({ ...storage.getState().settings, codexBackendMode: 'acp' }), 5);
            });
            expect(compute.mock.calls.length).toBeGreaterThan(0);
            expect(hook.getCurrent().wizardInstallableDeps.map(dep => dep.entry.key)).toEqual([INSTALLABLE_KEYS.CODEX_ACP]);
        } finally {
            compute.mockRestore();
            await hook.unmount();
        }
    });
    it('offers the resume picker only for the selected Custom ACP definition that can load sessions', async () => {
        const { getResolvedBackendCatalogEntries } = await import('@/agents/backendCatalog/getResolvedBackendCatalogEntries');
        const { AcpCatalogRecordV1Schema, ACP_CATALOG_ROWS_ROUTE_V1 } =
            await import('@happier-dev/protocol/acp/catalog/catalogRowsV1');
        const home = await network.addHome('https://custom-acp-availability.test', 'member');
        const machine = createMachineFixture({ id: 'custom-acp-machine', active: true, activeAt: Date.now() });
        const record = AcpCatalogRecordV1Schema.parse({ v: 1, definitions: ['loadable', 'new-only'].map(id => ({
            id, title: id, name: id, launch: { kind: 'npm', package: 'fixture', version: '1.0.0', args: [] },
            capabilities: { supportsLoadSession: id === 'loadable' }, createdAt: 1, updatedAt: 1,
        })) });
        network.setHttpResponder(async input => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === ACP_CATALOG_ROWS_ROUTE_V1) return Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: record } });
            return null;
        });
        const { useAcpCatalogForServer } = await import('@/sync/store/useAcpCatalog');
        const hook = await renderHook(({ selected }: { selected: string }) => {
            const { snapshot } = useAcpCatalogForServer(home.id);
            const entries = getResolvedBackendCatalogEntries({ enabledAgentIds: [], acpCatalogSnapshot: snapshot?.catalog });
            const entry = entries.find(candidate => candidate.backendTarget.kind === 'agent' && candidate.backendTarget.definitionId === selected) ?? null;
            return {
                entry,
                picker: useNewSessionAvailabilityState({
                    machineAgents, selectedMachine: machine, selectedMachineId: machine.id, capabilityServerId: home.id,
                    machineProbesEnabled: false, externalSessionsFeatureEnabled: false, settings: settingsDefaults,
                    runtimeCarrierAgentId: entry?.agentId, resumeSessionId: null, backendNewSessionOptionStateByTargetKey: {},
                    resolvedBackendEntries: entries, selectedBackendEntry: entry, setBackendTarget: vi.fn(), machines: [machine], allProfiles: [],
                }).showResumePicker,
            };
        }, { initialProps: { selected: 'loadable' } });
        try {
            await vi.waitFor(() => expect(hook.getCurrent().entry?.backendTarget).toMatchObject({ kind: 'agent', definitionId: 'loadable' }));
            expect(hook.getCurrent().picker).toBe(true);
            await hook.rerender({ selected: 'new-only' });
            expect(hook.getCurrent().entry?.backendTarget).toMatchObject({ kind: 'agent', definitionId: 'new-only' });
            expect(hook.getCurrent().picker).toBe(false);
        } finally { await hook.unmount(); }
    });

    it('uses inventory offline and recovery status for the Agent picker availability callbacks', async () => {
        const { getResolvedBackendCatalogEntries } = await import('@/agents/backendCatalog/getResolvedBackendCatalogEntries');
        const [entry] = getResolvedBackendCatalogEntries({ enabledAgentIds: ['codex'] });
        if (!entry) throw new Error('Expected bundled Codex catalog entry');
        const home = await network.addHome('https://agent-picker-offline.example.test', 'agent-picker-owner');
        const machine = createMachineFixture({ id: 'agent-picker-machine', active: true, activeAt: Date.now() });
        storage.getState().applyMachines([machine], false, { sourceServerId: home.id });
        let status: 'offline' | 'loading' = 'offline';
        const hook = await renderHook(() => useNewSessionAvailabilityState({
            machineAgents: { ...machineAgents, status },
            selectedMachineId: machine.id, selectedMachine: machine, capabilityServerId: home.id,
            machineProbesEnabled: false, externalSessionsFeatureEnabled: false, settings: settingsDefaults,
            resumeSessionId: null, backendNewSessionOptionStateByTargetKey: {}, resolvedBackendEntries: [entry],
            selectedBackendEntry: entry, setBackendTarget: vi.fn(), machines: [machine], allProfiles: [],
        }));
        try {
            expect(hook.getCurrent().isBackendEntrySelectable(entry)).toBe(false);
            expect(hook.getCurrent().getBackendEntryUnavailabilityReason(entry)).toBe('agent-not-ready:codex');
            expect(hook.getCurrent().isAgentSelectable('codex')).toBe(false);
            status = 'loading';
            await hook.rerender();
            expect(hook.getCurrent().isBackendEntrySelectable(entry)).toBe(true);
            expect(hook.getCurrent().getBackendEntryUnavailabilityReason(entry)).toBeNull();
            expect(hook.getCurrent().isAgentSelectable('codex')).toBe(true);
        } finally {
            await hook.unmount();
        }
    });
    it('keeps the Code Preset quiet until the computer or its Agent reports unavailability', async () => {
        const { getResolvedBackendCatalogEntries } = await import('@/agents/backendCatalog/getResolvedBackendCatalogEntries');
        const { createMachineAgentInventoryStore } = await import('@/agents/machineAgents/machineAgentInventoryStore');
        const { BUILT_IN_SESSION_PRESETS, DEFAULT_SESSION_PRESET_ID } = await import('@happier-dev/protocol/profiles/visibilityV1');
        const { projectAiLaunchProfileForLegacyUi } = await import('@/sync/domains/profiles/aiLaunchProfileCollection');
        const { createReadyMachineAgentInventoryFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { useNewSessionProfileSelectionPresentation } = await import('./useNewSessionProfileSelectionPresentation');
        const { t } = await import('@/text');
        const entries = getResolvedBackendCatalogEntries({ enabledAgentIds: ['codex'] });
        const [entry] = entries;
        if (!entry) throw new Error('Expected bundled Codex catalog entry');
        const profile = projectAiLaunchProfileForLegacyUi(BUILT_IN_SESSION_PRESETS[DEFAULT_SESSION_PRESET_ID]);
        const home = await network.addHome('https://preset-availability.example.test', 'preset-availability-owner');
        const machine = createMachineFixture({ id: 'preset-availability-machine', active: true, activeAt: Date.now() });
        storage.getState().applyMachines([machine], false, { sourceServerId: home.id });
        const inventory = createMachineAgentInventoryStore();
        const ready = createReadyMachineAgentInventoryFixture([{ agentId: entry.agentId, title: entry.title }])
            .capabilities.results['cli.codex']!.data;
        inventory.read(machine.id, () => ({ status: 'offline', items: [ready], lastCheckedAt: 1 }));

        const hook = await renderHook(() => {
            const availability = useNewSessionAvailabilityState({
                machineAgents: { ...machineAgents, ...inventory.read(machine.id) },
                selectedMachineId: machine.id, selectedMachine: machine, capabilityServerId: home.id,
                machineProbesEnabled: false, externalSessionsFeatureEnabled: false, settings: settingsDefaults,
                resumeSessionId: null, backendNewSessionOptionStateByTargetKey: {}, resolvedBackendEntries: entries,
                selectedBackendEntry: entry, setBackendTarget: vi.fn(), machines: [machine], allProfiles: [profile],
            });
            return {
                availability,
                preset: useNewSessionProfileSelectionPresentation({
                    selectedProfileId: null, setSelectedProfileId: vi.fn(), selectProfile: vi.fn(),
                    canSelectProfile: () => true, profileAvailabilityById: availability.profileAvailabilityById,
                    clearProfileRouteParam: vi.fn(),
                }),
            };
        });
        const note = () => hook.getCurrent().preset.getProfileSubtitleExtra(profile);
        try {
            expect(hook.getCurrent().availability.selectedMachineReachability).toBe('unknown');
            expect(note()).toBeNull();
            expect(hook.getCurrent().preset.getProfileDisabled(profile)).toBe(false);

            // Presence can answer before the Agent inventory replaces its hydrated snapshot.
            await act(async () => { publishMachineActivityForTest([machine]); });
            expect(hook.getCurrent().availability.selectedMachineReachability).toBe('reachable');
            expect(note()).toBeNull();
            expect(hook.getCurrent().availability.isBackendEntrySelectable(entry)).toBe(false);

            inventory.publish(machine.id, { status: 'ready', items: [ready], lastCheckedAt: 2 });
            await hook.rerender();
            expect(note()).toBeNull();
            inventory.publish(machine.id, { status: 'loading', items: [], lastCheckedAt: null });
            await hook.rerender();
            expect(note()).toBeNull();

            inventory.publish(machine.id, { status: 'ready', items: [{
                ...ready, platform: { supported: false, reason: 'arch' },
            }], lastCheckedAt: 3 });
            await hook.rerender();
            expect(note()).toBe(t('common.unavailable'));

            inventory.publish(machine.id, { status: 'offline', items: [], lastCheckedAt: null });
            await act(async () => { publishMachineActivityForTest([machine], { active: false, activeAt: 1 }); });
            expect(hook.getCurrent().availability.selectedMachineReachability).toBe('unreachable');
            expect(note()).toBe(t('common.unavailable'));
        } finally {
            await hook.unmount();
        }
    });

    it("offers a sleeping computer's own Agents, and not the ones it doesn't have", async () => {
        const { getResolvedBackendCatalogEntries } = await import('@/agents/backendCatalog/getResolvedBackendCatalogEntries');
        const { createMachineAgentInventoryStore } = await import('@/agents/machineAgents/machineAgentInventoryStore');
        const entries = getResolvedBackendCatalogEntries({ enabledAgentIds: ['opencode', 'codex', 'devin', 'gemini'] });
        const home = await network.addHome('https://sleeping-computer.example.test', 'sleeping-computer-owner');
        const inventory = createMachineAgentInventoryStore();
        inventory.publish('sleeping', { status: 'offline', items: [], lastCheckedAt: null,
            descriptors: entries.map(({ agentId, title }) => ({ agentId, title })), installedAgentIds: ['opencode'], installedAgentsCheckedAt: 1 });
        const asleep = (newSessionWake: object) => createMachineFixture({ id: 'sleeping', active: false, activeAt: 1,
            managedInputRuntime: { state: 'asleep', nativeReady: false, wakeState: 'asleep', newSessionWake } as never });
        let selectedMachine = asleep({ kind: 'available' });
        const hook = await renderHook(() => useNewSessionAvailabilityState({
            machineAgents: { ...inventory.read('sleeping'), refresh: async () => {} },
            selectedMachineId: 'sleeping', selectedMachine, capabilityServerId: home.id,
            machineProbesEnabled: false, externalSessionsFeatureEnabled: false, settings: settingsDefaults,
            resumeSessionId: null, backendNewSessionOptionStateByTargetKey: {}, resolvedBackendEntries: entries,
            selectedBackendEntry: null, setBackendTarget: vi.fn(), machines: [selectedMachine], allProfiles: [],
            offersCloudPlacement: (entry) => entry.agentCatalogEntry.cloudSession === true,
        }));
        const selectable = () => entries.filter(hook.getCurrent().isBackendEntrySelectable).map(entry => entry.agentId);
        try {
            expect(selectable()).toEqual(['opencode']);
            expect(hook.getCurrent().selectedMachineStartsOnSend).toBe(true);
            // A computer the start can't wake keeps reading as offline.
            selectedMachine = asleep({ kind: 'unavailable', reason: 'controller_unavailable' });
            await hook.rerender();
            expect(selectable()).not.toContain('opencode');
            expect(hook.getCurrent().selectedMachineStartsOnSend).toBe(false);
        } finally {
            await hook.unmount();
        }
    });
    it('uses Cloud for a missing Agent only when a connected account can start it there', async () => {
        const { getResolvedBackendCatalogEntries } = await import('@/agents/backendCatalog/getResolvedBackendCatalogEntries');
        const { createMachineAgentInventoryStore } = await import('@/agents/machineAgents/machineAgentInventoryStore');
        const { MachineAgentInventoryItemSchema } = await import('@happier-dev/protocol/capabilities');
        const entries = getResolvedBackendCatalogEntries({ enabledAgentIds: ['devin', 'cursor', 'droid', 'codex', 'claude'] });
        const home = await network.addHome('https://cloud-picker.example.test', 'cloud-picker-owner');
        const machine = createMachineFixture({ id: 'cloud-picker-controller', active: true, activeAt: Date.now() });
        const inventory = createMachineAgentInventoryStore();
        const items = entries.map(({ agentId, title }) => MachineAgentInventoryItemSchema.parse({
            agentId, title, installed: false, version: null, latestVersion: null,
            update: { supported: false, command: null }, signIn: { status: 'unknown', loginSupport: 'unsupported' },
            platform: { supported: true }, install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null },
            dependencies: [],
        }));
        inventory.publish(machine.id, { status: 'ready', items, lastCheckedAt: Date.now(),
            installedAgentIds: [], installedAgentsCheckedAt: Date.now(),
            connectedServicesByAgentId: Object.fromEntries(['cursor', 'devin', 'codex'].map(agentId => [agentId,
                [{ serviceId: agentId, title: agentId, connected: true, healthy: true, profileLabel: null }]])),
        });
        let machineAgents = inventory.read(machine.id);
        const options = {
            selectedMachineId: machine.id, selectedMachine: machine, capabilityServerId: home.id,
            machineProbesEnabled: false, externalSessionsFeatureEnabled: false, settings: settingsDefaults,
            resumeSessionId: null, backendNewSessionOptionStateByTargetKey: {}, resolvedBackendEntries: entries,
            selectedBackendEntry: null, setBackendTarget: vi.fn(), machines: [machine], allProfiles: [],
            offersCloudPlacement: (entry) => entry.agentCatalogEntry.cloudSession === true,
        } satisfies Omit<Parameters<typeof useNewSessionAvailabilityState>[0], 'machineAgents' | 'startsOnNewComputer'>;
        const hook = await renderHook(({ startsOnNewComputer }: { startsOnNewComputer: boolean }) => useNewSessionAvailabilityState({
            ...options, startsOnNewComputer, machineAgents: { ...machineAgents, refresh: async () => {} },
        }), { initialProps: { startsOnNewComputer: false } });
        try {
            const availability = hook.getCurrent();
            const selectable = entries.filter(availability.isBackendEntrySelectable).map(entry => entry.agentId);
            // Factory has no account yet, and Codex Cloud runs through the local Codex: both open their setup here.
            expect(selectable.sort()).toEqual(['cursor', 'devin']);

            const { buildNewSessionAgentPickerOptions } = await import('./buildNewSessionAgentPickerOptions');
            const { applyNewSessionDraftAgentIntent } = await import('./useNewSessionAgentPickerEngineSelectionState');
            const draftPlacements = new Map<string, 'machine' | 'cloud'>();
            const buildPicker = (availability: ReturnType<typeof useNewSessionAvailabilityState>) => buildNewSessionAgentPickerOptions({
                projectionCurrent: true, resolvedBackendEntries: entries, machineAgentsStatus: machineAgents.status,
                selectedProfileId: null, profileMap: new Map(), selectedMachineId: machine.id, capabilityServerId: home.id,
                selectedPath: null, selectedBackendTargetKey: 'none', selectedModelId: 'default',
                getCompatibleProfileBackendEntries: availability.getCompatibleProfileBackendEntries,
                isBackendEntrySelectable: availability.isBackendEntrySelectable,
                getBackendEntryUnavailabilityReason: availability.getBackendEntryUnavailabilityReason,
                getBackendEntryPlacementAvailability: availability.getBackendEntryPlacementAvailability,
                getBackendEntryMachineAgent: availability.getBackendEntryMachineAgent,
                getEngineSelectionForTargetKey: () => ({ modelId: 'default', sessionModeId: null, configOverrides: {} }),
                renderMachineAgentSetup: () => null,
                selectBackendTarget: (entry) => applyNewSessionDraftAgentIntent({
                    intent: { kind: 'target', backendTarget: entry.backendTarget }, entries,
                    getPreferredPlacement: candidate => availability.getBackendEntryPlacementAvailability(candidate).preferred,
                    selectBackendTarget: candidate => { draftPlacements.set(candidate.agentId, 'machine'); },
                    selectCloudPlacement: candidate => { draftPlacements.set(candidate.agentId, 'cloud'); },
                    selectEngineSelection: () => {}, setSessionMode: () => {}, setConfigOption: () => {},
                }),
                selectEngineSelection: () => {},
            });
            const picker = buildPicker(availability);
            for (const entry of entries) {
                const option = picker.agentPickerOptions?.find(candidate => candidate.id === entry.backendTargetKey);
                option?.onSelectImmediate?.();
                if (draftPlacements.get(entry.agentId) === 'cloud') {
                    // Otherwise focusing the row mounts a native model probe, which sends the person to CLI setup.
                    expect(option).toBeDefined();
                    expect(option?.renderDetailContent).toBeUndefined();
                }
            }
            expect(draftPlacements).toEqual(new Map(selectable.map(agentId => [agentId, 'cloud'])));
            const claude = entries.find(entry => entry.agentId === 'claude');
            for (const entry of entries.filter(candidate => !selectable.includes(candidate.agentId))) {
                expect(picker.agentPickerOptions?.find(option => option.id === entry.backendTargetKey)?.sectionId).toBe('notOnMachine');
            }

            const namedInPlace = () => buildPicker(hook.getCurrent()).agentPickerOptions
                ?.filter(option => option.sectionId !== MACHINE_AGENT_UNPLACED_SECTION)
                .map(option => [option.id, option.sectionId]) ?? [];
            // Reopened, the picker first shows what this device last knew, while the machine is asked again.
            const settledMachineAgents = machineAgents;
            machineAgents = { ...machineAgents, status: 'loading',
                agents: machineAgents.agents.map(agent => ({ ...agent, stale: true })) };
            await hook.rerender();
            expect(namedInPlace()).toEqual(picker.agentPickerOptions?.map(option => [option.id, option.sectionId]));

            // The first time, an Agent whose place depends on the answer waits instead of leading the list.
            machineAgents = { ...settledMachineAgents, status: 'loading', agents: [] };
            await hook.rerender();
            expect(namedInPlace()).toEqual([]);

            machineAgents = { agents: [], status: 'loading', lastCheckedAt: null };
            await hook.rerender();
            expect(entries.filter(entry => selectable.includes(entry.agentId)).map(entry => [
                entry.agentId, hook.getCurrent().getBackendEntryPlacementAvailability(entry).preferred,
            ])).toEqual(entries.filter(entry => selectable.includes(entry.agentId)).map(entry => [entry.agentId, 'cloud']));
            expect(hook.getCurrent().getBackendEntryPlacementAvailability(claude!).preferred).toBe('machine');

            const cursor = entries.find(entry => entry.agentId === 'cursor')!;
            const codex = entries.find(entry => entry.agentId === 'codex')!;
            const placement = (entry: typeof cursor) => hook.getCurrent().getBackendEntryPlacementAvailability(entry).preferred;
            // Codex Cloud starts through an installed Codex, so an unanswered question never sends the person there.
            expect(placement(codex)).toBe('machine');
            // A new computer is a chosen place: no Agent moves the Session away from it.
            await hook.rerender({ startsOnNewComputer: true });
            expect([placement(cursor), placement(codex)]).toEqual(['machine', 'machine']);
            await hook.rerender({ startsOnNewComputer: false });

            inventory.publish(machine.id, { status: 'ready', items: [{ ...items.find(item => item.agentId === cursor.agentId)!, installed: true }],
                installedAgentIds: [cursor.agentId], installedAgentsCheckedAt: Date.now(), lastCheckedAt: Date.now() });
            machineAgents = inventory.read(machine.id);
            await hook.rerender();
            expect(hook.getCurrent().getBackendEntryPlacementAvailability(cursor).preferred).toBe('machine');

            // One missed answer keeps the last-known installed Agent here instead of moving it to Cloud.
            machineAgents = { ...machineAgents, agents: machineAgents.agents.map(agent => ({ ...agent, stale: true, staleReason: 'error',
                unavailableReason: { reason: 'probe_failed', errorCode: 'transport-unavailable' } })) };
            await hook.rerender();
            expect(hook.getCurrent().getBackendEntryPlacementAvailability(cursor).preferred).toBe('machine');
        } finally {
            await hook.unmount();
        }
    });

    it('explains Account Project restrictions until the chosen folder is an accepted Project', async () => {
        const { getResolvedBackendCatalogEntries } = await import('@/agents/backendCatalog/getResolvedBackendCatalogEntries');
        const { createProjectAccountRowsFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const { clearPluginAccountAvailabilityProjection, readPluginAccountAvailability, replacePluginAccountAvailabilityProjection } =
            await import('@/sync/domains/plugins/availability/projection');
        const { PluginAccountAvailabilityIntentReadResponseV1Schema } = await import('@happier-dev/protocol/plugins/availability');
        const home = await network.addHome('https://project-reach.example.test', 'project-reach-owner', { serverIdentityId: 'srv_project_reach' });
        const { resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
        const resolution = await resolveServerCredentialAccountScope(home.id);
        if (resolution.kind !== 'bound') throw new Error('Expected an admitted Home credential');
        const scope = resolution.scope;
        const pluginId = 'example.project-reach';
        const machine = createMachineFixture({ id: 'project-reach-machine', active: true, activeAt: Date.now() });
        const entry = getResolvedBackendCatalogEntries({ enabledAgentIds: ['codex'] })[0]!;
        const restricted = { ...entry, agentCatalogEntry: { ...entry.agentCatalogEntry!, identity: { pluginId, localId: 'agent' } } };
        const previousScope = storage.getState().profileScope;
        storage.setState({ profileScope: scope });
        const feedProjects = (rootPath: string) => storage.getState().applyProjectAccountRowsForScope(scope,
            createProjectAccountRowsFixture(scope, { workspaceRefs: [{
                id: 'known-checkout', projectKey: 'chosen-project', serverId: scope.serverId, machineId: machine.id,
                rootPath, label: null, createdAtMs: 1,
            }] }));
        storage.getState().activateProjectAccountRowsScope(scope);
        feedProjects('/other');
        replacePluginAccountAvailabilityProjection({ scope, snapshot: { availabilityCursor: 1, snapshots: [], materializations: [],
            intentReads: [{ pluginId, response: PluginAccountAvailabilityIntentReadResponseV1Schema.parse({
                availabilityCursor: 1, hostingCapability: { enabled: false }, release: null, uiArtifacts: [], packageAssets: [],
                intent: { pluginId, enabled: true, desiredVersion: null, writableCollections: [], revision: '1',
                    offlineUiHosting: 'disabled', projectScope: { kind: 'only', projectKeys: ['chosen-project'] } },
            }) }] } });
        const hook = await renderHook(() => useNewSessionAvailabilityState({
            machineAgents: { ...machineAgents, status: 'loading' },
            selectedMachineId: machine.id, selectedMachine: machine, projectDirectory: '/checkout', capabilityServerId: home.id,
            machineProbesEnabled: false, externalSessionsFeatureEnabled: false, settings: settingsDefaults,
            resumeSessionId: null, backendNewSessionOptionStateByTargetKey: {}, resolvedBackendEntries: [restricted],
            selectedBackendEntry: restricted, setBackendTarget: vi.fn(), machines: [machine], allProfiles: [],
        }));
        try {
            expect(readPluginAccountAvailability(scope).readCurrentAccountIntent(pluginId)?.projectScope)
                .toEqual({ kind: 'only', projectKeys: ['chosen-project'] });
            await vi.waitFor(() => expect(hook.getCurrent().getBackendEntryUnavailabilityReason(restricted))
                .toBe('plugin_limited_to_other_projects'));
            expect(hook.getCurrent().isBackendEntrySelectable(entry)).toBe(true);
            await act(async () => { feedProjects('/checkout'); });
            expect(hook.getCurrent().isBackendEntrySelectable(restricted)).toBe(true);
            expect(network.requests).toEqual([]);
        } finally {
            await hook.unmount();
            clearPluginAccountAvailabilityProjection();
            storage.setState({ profileScope: previousScope });
        }
    });

    it('gives the composer the refusal the picker shows for a reachable Machine, and none for one it can start on', async () => {
        const { describeMachineDestinationEligibility } = await import('../../components/machineSelection/buildMachineDestinationModel');
        const home = await network.addHome('https://start-refusal.example.test', 'start-refusal-owner');
        const machine = createMachineFixture({ id: 'run-only', active: true, activeAt: Date.now(), access: {
            custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'use', resourceMode: 'plain', accessState: 'ready', sessionStart: 'run_only' } });
        publishMachineActivityForTest([machine]);
        storage.getState().applyMachines([machine], false, { sourceServerId: home.id });
        let selected = machine;
        const hook = await renderHook(() => useNewSessionAvailabilityState({
            machineAgents, selectedMachineId: machine.id, selectedMachine: selected, capabilityServerId: home.id,
            machineProbesEnabled: false, externalSessionsFeatureEnabled: false, settings: settingsDefaults, resumeSessionId: null,
            backendNewSessionOptionStateByTargetKey: {}, resolvedBackendEntries: [], selectedBackendEntry: null,
            setBackendTarget: vi.fn(), machines: [selected], allProfiles: [],
        }));
        try {
            expect(hook.getCurrent().selectedMachineOnline).toBe(true);
            expect(hook.getCurrent().selectedMachineStartRefusal)
                .toBe(describeMachineDestinationEligibility({ eligible: false, reason: 'run_only' }, machine));
            selected = { ...machine, access: { ...machine.access!, sessionStart: undefined } };
            await hook.rerender();
            expect(hook.getCurrent().selectedMachineStartRefusal).toBeUndefined();
        } finally { await hook.unmount(); }
    });

    it('keeps pending capability detection in the single unknown readiness state', async () => {
        const home = await network.addHome('https://pending-readiness.example.test', 'pending-readiness-owner');
        const machine = createMachineFixture({ id: 'pending-readiness', active: true, activeAt: Date.now() });
        publishMachineActivityForTest([machine]);
        storage.getState().applyMachines([machine], false, { sourceServerId: home.id });
        let releaseDetection!: (value: unknown) => void;
        const detection = new Promise<unknown>(resolve => { releaseDetection = resolve; });
        network.setRpcResponder(async request => request.method === 'capabilities.detect'
            ? detection : { protocolVersion: 1, results: {} });
        const hook = await renderHook(() => useNewSessionAvailabilityState({
            machineAgents,
            selectedMachineId: machine.id, selectedMachine: machine, capabilityServerId: home.id,
            externalSessionsFeatureEnabled: false, settings: settingsDefaults, resumeSessionId: null,
            backendNewSessionOptionStateByTargetKey: {}, resolvedBackendEntries: [], selectedBackendEntry: null,
            setBackendTarget: vi.fn(), machines: [machine], allProfiles: [],
        }));
        try {
            await network.waitForRpcRequest(request => request.method === 'capabilities.detect');
            expect(hook.getCurrent().selectedMachineCapabilities.status).toBe('loading');
            expect(hook.getCurrent().selectedMachineSpawnReadiness.status).toBe('unknown');
            await act(async () => { releaseDetection({ protocolVersion: 1, results: {} }); });
            await vi.waitFor(() => expect(hook.getCurrent().selectedMachineSpawnReadiness.status).toBe('ready'));
        } finally {
            releaseDetection({ protocolVersion: 1, results: {} });
            await hook.unmount();
        }
    });
    it('keeps roster and launch admission active until the authoritative withdrawal push', async () => {
        const home = await network.addHome('https://presence-deadline.example.test', 'presence-owner');
        vi.useFakeTimers();
        const machine = createMachineFixture({ id: 'presence-deadline', active: true, presenceProtocolVersion: 1,
            activeAt: Date.now() - 59_990 });
        storage.getState().applyMachines([machine], false, { sourceServerId: home.id });
        const hook = await renderHook(() => {
            const selectedMachine = useServerScopedLaunchMachine(home.id, machine.id);
            return {
                roster: useMachinePresenceSummary(home.id, machine.id),
                launch: useNewSessionAvailabilityState({
                    machineAgents, selectedMachineId: machine.id, selectedMachine,
                    capabilityServerId: home.id, machineProbesEnabled: false,
                    externalSessionsFeatureEnabled: false, settings: settingsDefaults, resumeSessionId: null,
                    backendNewSessionOptionStateByTargetKey: {}, resolvedBackendEntries: [], selectedBackendEntry: null,
                    setBackendTarget: vi.fn(), machines: selectedMachine ? [selectedMachine] : [], allProfiles: [],
                }),
            };
        }, { flushOptions: { advanceTimersMs: 0 } });
        try {
            expect(hook.getCurrent().roster.reachability).toBe('reachable');
            expect(hook.getCurrent().launch.selectedMachineReachability).toBe('reachable');
            await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
            expect(hook.getCurrent().roster.reachability).toBe('reachable');
            expect(hook.getCurrent().launch.selectedMachineReachability).toBe('reachable');
            await act(async () => storage.getState().applyMachines([{ ...machine, active: false, activeAt: Date.now() }], false, { sourceServerId: home.id }));
            expect(hook.getCurrent().roster.reachability).toBe('unreachable');
            expect(hook.getCurrent().launch.selectedMachineReachability).toBe('unreachable');
            expect(hook.getCurrent().launch.selectedMachineSpawnReadiness.status).toBe('offline');
        } finally { await hook.unmount(); }
    });
    it('looks up acquired catalog targets without revalidating them and withdraws removed inventory', async () => {
        const { getResolvedBackendCatalogEntries } = await import('@/agents/backendCatalog/getResolvedBackendCatalogEntries');
        const { createMachineAgentInventoryStore } = await import('@/agents/machineAgents/machineAgentInventoryStore');
        const targets = await import('@happier-dev/protocol/backends/targets/backendTargetRefV2');
        const entry = getResolvedBackendCatalogEntries({ enabledAgentIds: ['codex'] })[0]!;
        const inventory = createMachineAgentInventoryStore();
        inventory.publish('target-lookup', { status: 'ready', items: [], lastCheckedAt: 1,
            descriptors: [{ agentId: 'codex', title: 'Codex' }],
        });
        const agents = inventory.read('target-lookup').agents;
        const hook = await renderHook((currentAgents: typeof agents) => useNewSessionAvailabilityState({
            machineAgents: { ...machineAgents, agents: currentAgents },
            selectedMachineId: null, selectedMachine: null, capabilityServerId: 'target-lookup', machineProbesEnabled: false,
            externalSessionsFeatureEnabled: false, settings: settingsDefaults, resumeSessionId: null,
            backendNewSessionOptionStateByTargetKey: {}, resolvedBackendEntries: [entry], selectedBackendEntry: entry,
            setBackendTarget: vi.fn(), machines: [], allProfiles: [],
        }), { initialProps: agents });
        expect(hook.getCurrent().getBackendEntryMachineAgent(entry)).toBe(agents[0]);
        const parse = vi.spyOn(targets, 'readBackendTargetKeyV2');
        try {
            for (let index = 0; index < 100; index += 1) {
                expect(hook.getCurrent().getBackendEntryMachineAgent(entry)).toBe(agents[0]);
            }
            expect(parse).not.toHaveBeenCalled();
            inventory.publish('target-lookup', { status: 'ready', items: [], descriptors: [], lastCheckedAt: 2 });
            await hook.rerender(inventory.read('target-lookup').agents);
            expect(hook.getCurrent().getBackendEntryMachineAgent(entry)).toBeNull();
        } finally {
            parse.mockRestore();
            await hook.unmount();
        }
    });

    it.each([false, true])('loads Windows Terminal facts on picker demand or selected launch (selected: %s)', async (selected) => {
        const machine = createMachineFixture({ id: `windows-terminal-demand-${selected}`, active: true, activeAt: Date.now(),
            metadata: { ...createMachineFixture().metadata!, platform: 'win32' } });
        publishMachineActivityForTest([machine]);
        const home = await network.addHome(`https://windows-terminal-demand-${selected}.example.test`, 'windows-terminal-owner');
        storage.getState().applyMachines([machine], false, { sourceServerId: home.id });
        network.respond('capabilities.detect', { protocolVersion: 1, results: {} });
        const hook = await renderHook((windowsTerminalRequested: boolean) => useNewSessionAvailabilityState({
            machineAgents,
            selectedMachineId: machine.id, selectedMachine: machine, capabilityServerId: home.id, windowsTerminalRequested,
            externalSessionsFeatureEnabled: false, settings: { ...settingsDefaults, sessionTerminalHost: 'none', sessionUseTmux: false },
            resumeSessionId: null, backendNewSessionOptionStateByTargetKey: {}, resolvedBackendEntries: [], selectedBackendEntry: null,
            setBackendTarget: vi.fn(), machines: [machine], allProfiles: [],
        }), { initialProps: selected });
        try {
            await vi.waitFor(() => expect(hook.getCurrent().selectedMachineCapabilities.status).toBe('loaded'));
            expect(network.requests.filter(({ method }) => method === 'capabilities.detect').map(({ payload }) => payload)).toEqual([
                { requests: selected ? [{ id: 'tool.windowsTerminal' }] : [] },
            ]);
            if (!selected) {
                await act(async () => hook.getCurrent().onWindowsTerminalIntent());
                await vi.waitFor(() => expect(network.requests.filter(({ method }) => method === 'capabilities.detect').map(({ payload }) => payload)).toEqual([
                    { requests: [] }, { requests: [{ id: 'tool.windowsTerminal' }] },
                ]));
            }
        } finally { await hook.unmount(); }
    });

    it.each([false, true])('requests only selected launch facts (external dependency: %s)', async (hasDependency) => {
        const { publishProjectedAgentUiBehaviorDescriptors, clearProjectedAgentUiBehaviorDescriptors } = await import('@/agents/registry/agentUiBehaviorProjection');
        const machine = createMachineFixture({ id: `selected-dependencies-${hasDependency}`, active: true, activeAt: Date.now() });
        publishMachineActivityForTest([machine]);
        const home = await network.addHome(`https://selected-dependencies-${hasDependency}.example.test`, 'selected-dependencies-owner');
        storage.getState().applyMachines([machine], false, { sourceServerId: home.id });
        const agentId = 'acme.tools/agent';
        publishProjectedAgentUiBehaviorDescriptors({ machineId: machine.id, descriptorsByAgentId: {
            [agentId]: { kind: 'plugin.ui.v1', pluginId: 'acme.tools', agentId, version: 1,
                behavior: { newSession: { relevantInstallableDepKeys: hasDependency ? ['acme.tool'] : [] } } },
        } });
        network.respond('capabilities.detect', { protocolVersion: 1, results: {} });
        const hook = await renderHook(() => useNewSessionAvailabilityState({
            machineAgents,
            selectedMachineId: machine.id, selectedMachine: machine, capabilityServerId: home.id,
            runtimeCarrierAgentId: agentId, externalSessionsFeatureEnabled: false,
            settings: { ...settingsDefaults, sessionTerminalHost: hasDependency ? 'tmux' : 'none', sessionUseTmux: hasDependency },
            pluginProjectionV2: { familiesById: { managedDependencies: { family: 'managedDependencies', entriesById: Object.fromEntries(
                ['acme.tool', 'unrelated.tool'].map((key) => [key, { id: key, key, capabilityId: `dep.${key}`,
                    sourceKind: 'github_release_binary', display: { name: key },
                    defaultPolicy: { autoInstallWhenNeeded: true, autoUpdateMode: 'auto' }, experimental: false }]),
            ) } } },
            resumeSessionId: null, backendNewSessionOptionStateByTargetKey: {}, resolvedBackendEntries: [], selectedBackendEntry: null,
            setBackendTarget: vi.fn(), machines: [machine], allProfiles: [],
        }));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().selectedMachineCapabilities.status).toBe('loaded'));
            const requests = network.requests.filter(({ method }) => method === 'capabilities.detect');
            expect(requests.map(({ payload }) => payload)).toEqual([{
                requests: hasDependency ? [{ id: 'tool.tmux' }, { id: 'dep.acme.tool' }] : [],
            }]);
            expect(hook.getCurrent().wizardInstallableDeps.map(({ entry }) => entry.key)).toEqual(hasDependency ? ['acme.tool'] : []);
        } finally {
            await hook.unmount();
            clearProjectedAgentUiBehaviorDescriptors();
        }
    });

    it('keeps current cached Agent resume facts without probing a passive embedded composer', async () => {
        const { PluginProjectionV2Schema} = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
        const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
        const { useDaemonMergedProjectionInputs } = await import('@/agents/backendCatalog/useDaemonMergedProjectionInputs');
        const home = await network.addHome('https://passive-availability.example.test', 'passive-owner');
        const machine = createMachineFixture({ id: 'passive-availability', active: true, activeAt: Date.now() });
        storage.getState().applyMachines([machine], false, { sourceServerId: home.id });
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {}, agentsById: {
            'acme.resume/resume': { id: 'acme.resume/resume', identity: { pluginId: 'acme.resume', localId: 'resume' },
                capabilities: { surfaces: ['terminal'], sessions: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true } } },
        } });
        network.respond(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, { protocolVersion: 1, projection });
        const warmer = await renderHook(() => useDaemonMergedProjectionInputs({ sections: 'complete', machineId: machine.id, serverId: home.id }));
        await vi.waitFor(() => expect(warmer.getCurrent().phase).toBe('ready'));
        expect(warmer.getCurrent().inputs?.pluginProjectionV2?.agentsById['acme.resume/resume']?.capabilities?.sessions?.open).toContain('resume');
        const requestsBefore = network.requests.length;
        const hook = await renderHook(() => useNewSessionAvailabilityState({
            machineAgents,
            selectedMachineId: machine.id, selectedMachine: machine, capabilityServerId: home.id,
            machineProbesEnabled: false, staticAgentId: 'coderabbit', runtimeCarrierAgentId: 'acme.resume/resume',
            externalSessionsFeatureEnabled: false, settings: settingsDefaults, resumeSessionId: null,
            backendNewSessionOptionStateByTargetKey: {}, resolvedBackendEntries: [], selectedBackendEntry: null,
            setBackendTarget: vi.fn(), machines: [machine], allProfiles: [],
        }));
        expect(hook.getCurrent().showResumePicker).toBe(true);
        expect(network.requests.slice(requestsBefore)).toEqual([]);
        await hook.unmount();
        await warmer.unmount();
    });

    it('checks the new registry namespace after hydration without rechecking unrelated publications', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        network.respond('capabilities.detect', { protocolVersion: 1, results: {
            'tool.tmux': { ok: true, checkedAt: Date.now(), data: { available: true } },
        } });
        const machine = createMachineFixture({ id: 'launch-hydration', activeAt: Date.now(), daemonStateVersion: 0 });
        publishMachineActivityForTest([machine]);
        const home = await network.addHome('https://launch-hydration.example.test', 'launch-account');
        const serverId = home.id;
        storage.getState().applyMachines([machine], false, { sourceServerId: serverId });
        const hook = await renderHook((selectedMachine: typeof machine) => useNewSessionAvailabilityState({
            machineAgents,
            selectedMachineId: machine.id, selectedMachine, capabilityServerId: serverId,
            externalSessionsFeatureEnabled: false, settings: settingsDefaults, resumeSessionId: null,
            backendNewSessionOptionStateByTargetKey: {}, resolvedBackendEntries: [], selectedBackendEntry: null,
            setBackendTarget: vi.fn(), machines: [selectedMachine], allProfiles: [],
        }), { initialProps: machine, flushOptions: { advanceTimersMs: 0 } });
        try {
            await vi.waitFor(() => expect(hook.getCurrent().selectedMachineSpawnReadiness.status).toBe('ready'));
            const hydrated = { ...machine, daemonStateVersion: 1103, daemonState: { status: 'running', pid: 12, contributionRegistryProjectionRevision: 0 } };
            await act(async () => storage.getState().applyMachines([hydrated], false, { sourceServerId: serverId }));
            await hook.rerender(hydrated);
            await vi.waitFor(() => expect(getMachineCapabilitiesCacheState(machine.id, serverId, resolveDaemonCapabilitiesCacheKeySalt(hydrated, serverId))?.status).toBe('loaded'));
            expect(hook.getCurrent().selectedMachineCapabilities.status).toBe('loaded');
            expect(hook.getCurrent().selectedMachineSpawnReadiness.status).toBe('ready');
            const probesAfterHydration = network.requests.length;
            const published = { ...hydrated, daemonStateVersion: 1104, daemonState: { ...hydrated.daemonState, localServices: { v: 1, state: 'ready', runningCount: 1 } } };
            await act(async () => storage.getState().applyMachines([published], false, { sourceServerId: serverId }));
            await hook.rerender(published);
            expect(hook.getCurrent().selectedMachineSpawnReadiness.status).toBe('ready');
            expect(network.requests.length).toBe(probesAfterHydration);
            await hook.rerender({ ...published, activeAt: Date.now() + 1, seq: machine.seq + 1 });
            expect(network.requests.length).toBe(probesAfterHydration);
        } finally {
            await hook.unmount();
        }
    });
});

describe('effective terminal host availability', () => {
    it.each(['herdr', 'zellij', 'tmux', 'none'] as const)('warns about tmux only when the effective host is tmux, not %s', async (host) => {
        const hook = await renderHook(() => useNewSessionAvailabilityState({
            machineAgents,
            selectedMachineId: null, selectedMachine: null, capabilityServerId: 'server-a',
            externalSessionsFeatureEnabled: false,
            settings: { ...settingsDefaults, sessionTerminalHost: host, sessionUseTmux: host === 'tmux' },
            staticAgentId: 'codex', resumeSessionId: null,
            backendNewSessionOptionStateByTargetKey: {}, resolvedBackendEntries: [], selectedBackendEntry: null,
            setBackendTarget: vi.fn(), machines: [], allProfiles: [],
        }));
        expect(hook.getCurrent().tmuxRequested).toBe(host === 'tmux');
        await hook.unmount();
    });

    it('does not ask for tmux where Separate users is on', async () => {
        const machine = createMachineFixture({ id: 'separate-users', metadata: { ...createMachineFixture().metadata!, platform: 'linux',
            agentIsolation: { enabled: true, memberProvisioning: 'linuxUsersV1' } } });
        const hook = await renderHook(() => useNewSessionAvailabilityState({
            machineAgents,
            selectedMachineId: machine.id, selectedMachine: machine, capabilityServerId: 'server-a',
            externalSessionsFeatureEnabled: false,
            settings: { ...settingsDefaults, sessionTerminalHost: 'tmux' },
            staticAgentId: 'codex', resumeSessionId: null,
            backendNewSessionOptionStateByTargetKey: {}, resolvedBackendEntries: [], selectedBackendEntry: null,
            setBackendTarget: vi.fn(), machines: [machine], allProfiles: [],
        }));
        expect(hook.getCurrent().tmuxRequested).toBe(false);
        await hook.unmount();
    });
});
