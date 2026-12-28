import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { getResolvedBackendCatalogEntries } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { projectMachineAgentCapabilityObservation } from '@/agents/machineAgents/machineAgentCapabilityObservation';
import { createMachineAgentInventoryStore } from '@/agents/machineAgents/machineAgentInventoryStore';
import { MachineAgentsSectionView } from '@/components/machines/agents/MachineAgentsSectionView';
import { MachineAgentRow } from '@/components/machines/agents/MachineAgentRow';
import { AgentInputChipPickerPanel } from '@/components/sessions/agentInput/components/AgentInputChipPickerPanel';
import { isBackendEntrySelectableForNewSession } from '@/components/sessions/new/modules/newSessionAgentSelection';
import { installUiListsCommonModuleMocks } from '@/components/ui/lists/uiListsTestHelpers';
import { renderScreen } from '@/dev/testkit';

import { buildNewSessionAgentPickerOptions } from './buildNewSessionAgentPickerOptions';

const width = vi.hoisted(() => ({ value: 1440 }));
installUiListsCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            useWindowDimensions: () => ({ width: width.value, height: 900, scale: 1, fontScale: 1 }),
        });
    },
});

const entries = getResolvedBackendCatalogEntries({
    enabledAgentIds: ['claude', 'codex', 'gemini'],
    mergedProviderProjectionById: null,
    mergedBackendProjectionById: null,
});
const descriptors = entries.map(({ agentId, title }) => ({ agentId, title }));
const result = (installed: boolean) => ({ ok: true as const, checkedAt: 1, data: {
    installed, version: null, latestVersion: null,
    update: { supported: false, command: null },
    platform: { supported: true },
    install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null },
    dependencies: [],
    signIn: { status: 'unknown', loginSupport: 'unsupported' },
} });
const loaded = (results: Record<string, ReturnType<typeof result>>) => projectMachineAgentCapabilityObservation(descriptors, {
    status: 'loaded', snapshot: { response: { protocolVersion: 1, results } },
});

function setup(windowWidth: number) {
    width.value = windowWidth;
    const store = createMachineAgentInventoryStore();
    const selected = entries.find(entry => entry.agentId === 'codex')!;
    const selectBackendTarget = vi.fn();
    const panel = () => {
        const inventory = store.read('machine');
        const machineAgentsById = Object.fromEntries(inventory.agents.map(agent => [agent.agentId, agent]));
        const { agentPickerOptions } = buildNewSessionAgentPickerOptions({
            selectedProfileId: null, profileMap: new Map(), resolvedBackendEntries: entries,
            getCompatibleProfileBackendEntries: () => [],
            isBackendEntrySelectable: entry => isBackendEntrySelectableForNewSession({ entry, machineAgentsById, machineAgentsStatus: inventory.status }),
            getEngineSelectionForTargetKey: () => ({ modelId: 'default', sessionModeId: null, configOverrides: {} }),
            selectBackendTarget, selectEngineSelection: () => {}, selectedMachineId: 'machine', capabilityServerId: 'server',
            projectionCurrent: true, selectedPath: '/repo', selectedBackendTargetKey: selected.backendTargetKey, selectedModelId: 'default',
            getBackendEntryMachineAgent: entry => machineAgentsById[entry.agentId] ?? null, machineAgentsStatus: inventory.status,
            renderMachineAgentSetup: () => null,
        });
        return <AgentInputChipPickerPanel title="Agent" options={agentPickerOptions!} hostWidth={windowWidth}
            selectedOptionId={selected.backendTargetKey} onSelect={() => {}} onRequestClose={() => {}} />;
    };
    const prefix = windowWidth === 390 ? 'agent-input-chip-picker.top-selector-option:' : 'agent-input-chip-picker.option:';
    const id = (agentId: string) => prefix + entries.find(entry => entry.agentId === agentId)!.backendTargetKey;
    return { store, panel, prefix, id };
}

describe('machine inventory in the session picker', () => {
    it.each([390, 1440])('omits an unavailable Agent last seen absent after a selected-only check at %i px', async (windowWidth) => {
        const { store, panel, id } = setup(windowWidth);
        store.publish('machine', loaded({ 'cli.claude': result(false), 'cli.codex': result(true) }));
        store.publish('machine', loaded({ 'cli.codex': result(true) }));
        expect(store.read('machine').agents.find(agent => agent.agentId === 'claude')).toMatchObject({
            installed: false, signIn: { native: { status: 'unknown' } }, unavailableReason: { reason: 'missing_result' },
        });
        const screen = await renderScreen(panel());
        expect(screen.findHostByTestId(id('claude'))).toBeNull();
        expect(screen.findByTestId('agent-input-chip-picker.top-selector-pending')).toBeNull();
        expect(screen.findByTestId('agent-input-chip-picker.rail-pending')).toBeNull();
        store.publish('machine', loaded({ 'cli.claude': result(true), 'cli.codex': result(true) }));
        await screen.update(panel());
        expect(screen.findHostByTestId(id('claude'))).not.toBeNull();
    });

    it.each([
        { windowWidth: 390, status: 'error' }, { windowWidth: 1440, status: 'error' },
        { windowWidth: 390, status: 'offline' }, { windowWidth: 1440, status: 'offline' },
    ] as const)('keeps a visible choice ahead of late answers when $status at $windowWidth px', async ({ windowWidth, status }) => {
        const { store, panel, id, prefix } = setup(windowWidth);
        const failedProbe = projectMachineAgentCapabilityObservation(descriptors, { status: 'error' });
        store.publish('machine', status === 'offline' ? { ...failedProbe, status: 'offline' }
            : projectMachineAgentCapabilityObservation(descriptors, { status: 'loading' }));
        const screen = await renderScreen(panel());
        const visible = () => screen.root.findAll(node => typeof node.type === 'string'
            && typeof node.props.testID === 'string' && node.props.testID.startsWith(prefix)).map(node => node.props.testID);
        expect(visible()[0]).toBe(id('codex'));
        if (status === 'error') {
            store.publish('machine', failedProbe);
            await screen.update(panel());
        }
        expect(visible()[0]).toBe(id('codex'));
        expect(visible()).toContain(id('claude'));
        store.publish('machine', loaded({ 'cli.claude': result(true), 'cli.codex': result(true) }));
        await screen.update(panel());
        expect(visible()[0]).toBe(id('codex'));
    });
});

describe('machine inventory on the computer page', () => {
    it.each([390, 1440])('appends a late installed Agent after the visible row at %i px', async (windowWidth) => {
        const { store } = setup(windowWidth);
        const view = () => <MachineAgentsSectionView {...store.read('machine')} testID="machine-agents"
            machineName="Dev computer" renderMark={() => null} renderForm={() => null} sessionFor={() => null}
            expandedAgentIds={new Set()} onExpandedChange={() => {}} onAction={() => {}} onCheckAgain={() => {}} />;
        store.publish('machine', loaded({ 'cli.codex': result(true) }));
        const screen = await renderScreen(view());
        const visible = () => screen.findAllByType(MachineAgentRow).map(row => row.props.agent.agentId);
        expect(visible()).toEqual(['codex']);
        store.publish('machine', loaded({ 'cli.claude': result(true), 'cli.codex': result(true) }));
        await screen.update(view());
        expect(visible()).toEqual(['codex', 'claude']);
    });
});
