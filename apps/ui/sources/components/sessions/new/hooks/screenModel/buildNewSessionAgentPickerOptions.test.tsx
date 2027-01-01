import type * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key: string) => key,
    });
});

import { buildNewSessionAgentPickerOptions } from './buildNewSessionAgentPickerOptions';
import { formatBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import type { ResolvedBackendCatalogEntry } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { createResolvedAgentCatalogEntryFixture } from '@/dev/testkit/fixtures/agentCatalogFixtures';
import { getResolvedBackendCatalogEntries } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { AcpBackendDefinitionV1Schema } from '@happier-dev/protocol/acp/catalog/settingsV1';
import { MachineAgentInventoryItemSchema } from '@happier-dev/protocol/capabilities';
import { projectMachineAgent } from '@/agents/machineAgents/machineAgentModel';
import {
    isBackendEntrySelectableForNewSession,
    resolveBackendEntryUnavailabilityReasonForNewSession,
} from '@/components/sessions/new/modules/newSessionAgentSelection';

function createEntry(params: Readonly<{
    backendId: string;
    kind: ResolvedBackendCatalogEntry['kind'];
    title: string;
    providerId?: string;
    catalogAgentId?: ResolvedBackendCatalogEntry['catalogAgentId'];
    builtInAgentId?: ResolvedBackendCatalogEntry['builtInAgentId'];
    capabilities?: ResolvedBackendCatalogEntry['capabilities'];
}>): ResolvedBackendCatalogEntry {
    const backendTarget = params.kind === 'configuredBackend'
        ? { kind: 'backend' as const, backendId: params.backendId, configuredBackendId: params.backendId }
        : { kind: 'backend' as const, backendId: params.backendId };
    return {
        agentCatalogEntry: createResolvedAgentCatalogEntryFixture({
            agentId: params.providerId ?? params.backendId,
        }),
        backendTarget,
        backendTargetKey: formatBackendTargetKeyV2(backendTarget),
        kind: params.kind,
        backendId: params.backendId,
        agentId: params.providerId ?? params.backendId,
        catalogAgentId: params.catalogAgentId ?? null,
        builtInAgentId: params.builtInAgentId ?? null,
        iconAgentId: params.catalogAgentId ?? params.builtInAgentId ?? null,
        capabilities: params.capabilities ?? null,
        title: params.title,
        subtitle: null,
        cliAuthBackgroundCheckSafe: false,
    };
}

describe('buildNewSessionAgentPickerOptions', () => {
    it('offers the one Agent named by the Machine and removes its sibling when policy changes', () => {
        const claude = createEntry({ backendId: 'claude', kind: 'builtInAgent', title: 'Claude' });
        const codex = createEntry({ backendId: 'codex', kind: 'builtInAgent', title: 'Codex' });
        const options = (machineAllowedAgentIds: readonly string[]) => buildNewSessionAgentPickerOptions({
            selectedProfileId: null, profileMap: new Map(),
            resolvedBackendEntries: [claude, codex], machineAllowedAgentIds,
            getCompatibleProfileBackendEntries: () => [], isBackendEntrySelectable: () => true,
            getEngineSelectionForTargetKey: () => ({ modelId: 'default', sessionModeId: null, configOverrides: {} }),
            selectBackendTarget: vi.fn(), selectEngineSelection: vi.fn(), selectedMachineId: 'machine-1', capabilityServerId: 'server-1',
            projectionCurrent: true, selectedPath: '/repo', selectedBackendTargetKey: claude.backendTargetKey, selectedModelId: 'default',
        });
        expect(options(['happier.agent.codex/codex']).agentPickerOptions?.map(row => row.id)).toEqual([codex.backendTargetKey]);
        expect(options([]).agentPickerOptions).toEqual([]);
        expect(options([]).selectableBackendEntries).toEqual([]);
    });

    it('uses the same computer rows and groups for a plan step and New Session', () => {
        const ready = createEntry({ backendId: 'claude', kind: 'builtInAgent', title: 'Claude', catalogAgentId: 'claude' });
        const missing = createEntry({ backendId: 'codex', kind: 'builtInAgent', title: 'Codex', catalogAgentId: 'codex' });
        const facts = MachineAgentInventoryItemSchema.parse({
            agentId: 'codex', title: 'Codex', installed: false, version: null, latestVersion: null,
            update: { supported: true, command: null }, signIn: { status: 'unknown', loginSupport: 'login_terminal' },
            platform: { supported: true }, install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null },
            dependencies: [],
        });
        const agent = projectMachineAgent({
            agentId: 'codex', title: 'Codex', facts, checking: false, stale: false, connectedServices: [], job: null,
        });
        const readyAgent = projectMachineAgent({
            agentId: 'claude', title: 'Claude', facts: {
                ...facts, agentId: 'claude', title: 'Claude', installed: true, version: '1.0.0',
                signIn: { status: 'signedIn', loginSupport: 'login_terminal' },
            }, checking: false, stale: false, connectedServices: [], job: null,
        });
        const computer = {
            selectedProfileId: null, profileMap: new Map(), resolvedBackendEntries: [missing, ready],
            getCompatibleProfileBackendEntries: () => [], isBackendEntrySelectable: (entry: ResolvedBackendCatalogEntry) => entry === ready,
            selectedMachineId: 'machine-1', capabilityServerId: 'server-1', projectionCurrent: true,
            selectedPath: '/repo', selectedBackendTargetKey: missing.backendTargetKey,
            getBackendEntryMachineAgent: (entry: ResolvedBackendCatalogEntry) => entry === missing ? agent : readyAgent,
            machineAgentsStatus: 'ready' as const,
        };
        const newSession = buildNewSessionAgentPickerOptions({ ...computer, renderMachineAgentSetup: () => null }).agentPickerOptions!;
        const step = buildNewSessionAgentPickerOptions({ ...computer, stepChoice: true }).agentPickerOptions!;
        const rows = (items: typeof step) => items.map(({ id, sectionId, subtitle, statusMarker }) =>
            ({ id, sectionId, subtitle, marked: Boolean(statusMarker) }));
        expect(rows(step)).toEqual(rows(newSession));
        expect(step.map(({ id, disabled }) => [id, Boolean(disabled)])).toEqual([
            [ready.backendTargetKey, false], [missing.backendTargetKey, true],
        ]);
    });

    it.each([[false, undefined, false], [false, 'machine', false], [false, 'member', true], [true, undefined, true]] as const)(
      'offers the rail install action by requester scope (%s, %s)', (canManageMachine, executionScope, allowed) => {
        const entry = createEntry({ backendId: 'codex', kind: 'builtInAgent', title: 'Codex', providerId: 'codex',
            catalogAgentId: 'codex', builtInAgentId: 'codex', capabilities: { session: { supported: true } } });
        const facts = MachineAgentInventoryItemSchema.parse({ agentId: 'codex', title: 'Codex',
            installed: false, version: null, latestVersion: null, update: { supported: true, command: null },
            signIn: { status: 'unknown', loginSupport: 'login_terminal' }, platform: { supported: true },
            install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null, ...(executionScope ? { executionScope } : {}) }, dependencies: [] });
        const agent = projectMachineAgent({ agentId: 'codex', title: 'Codex', facts, checking: false, stale: false, connectedServices: [], job: null });
        const installMachineAgent = vi.fn();
        const result = buildNewSessionAgentPickerOptions({
            projectionCurrent: true, selectedProfileId: null, profileMap: new Map(),
            resolvedBackendEntries: [entry, createEntry({ backendId: 'claude', kind: 'builtInAgent', title: 'Claude' })],
            getCompatibleProfileBackendEntries: () => [], isBackendEntrySelectable: () => false,
            getEngineSelectionForTargetKey: () => ({ modelId: 'default', sessionModeId: null, configOverrides: {} }),
            selectBackendTarget: vi.fn(), selectEngineSelection: vi.fn(), selectedMachineId: 'machine-1', capabilityServerId: 'server-1',
            selectedPath: '/repo', selectedBackendTargetKey: entry.backendTargetKey, selectedModelId: 'default',
            getBackendEntryMachineAgent: () => agent, renderMachineAgentSetup: () => null, installMachineAgent, canManageMachine,
        });
        const action = result.agentPickerOptions?.[0]?.statusAction;
        expect(Boolean(action)).toBe(allowed);
        action?.onPress();
        expect(installMachineAgent).toHaveBeenCalledTimes(allowed ? 1 : 0);
    });

    it('keeps an Agent that cannot run in the chosen place listed with that reason instead of its setup', () => {
        const [opencode, codex] = ['opencode', 'codex'].map(id => createEntry({ backendId: id, kind: 'builtInAgent', title: id, providerId: id,
            catalogAgentId: id as ResolvedBackendCatalogEntry['catalogAgentId'], capabilities: { session: { supported: true } } })) as [ResolvedBackendCatalogEntry, ResolvedBackendCatalogEntry];
        const facts = MachineAgentInventoryItemSchema.parse({ agentId: 'opencode', title: 'OpenCode', installed: false, version: null, latestVersion: null,
            update: { supported: true, command: null }, signIn: { status: 'unknown', loginSupport: 'login_terminal' }, platform: { supported: true },
            install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [], runsInSessionTarget: false });
        const agent = projectMachineAgent({ agentId: 'opencode', title: 'OpenCode', facts, checking: false, stale: false, connectedServices: [], job: null });
        const selectBackendTarget = vi.fn(), renderMachineAgentSetup = vi.fn(() => null);
        const result = buildNewSessionAgentPickerOptions({
            projectionCurrent: true, selectedProfileId: null, profileMap: new Map(), resolvedBackendEntries: [opencode, codex],
            getCompatibleProfileBackendEntries: () => [], isBackendEntrySelectable: entry => entry === codex,
            getBackendEntryPlaceRefusal: entry => entry === opencode ? 'OpenCode can’t run in shop-dev' : null,
            getEngineSelectionForTargetKey: () => ({ modelId: 'default', sessionModeId: null, configOverrides: {} }),
            selectBackendTarget, selectEngineSelection: vi.fn(), selectedMachineId: 'machine-1', capabilityServerId: 'server-1',
            selectedPath: '/repo', selectedBackendTargetKey: opencode.backendTargetKey, selectedModelId: 'default',
            getBackendEntryMachineAgent: entry => entry === opencode ? agent : null, renderMachineAgentSetup, canManageMachine: true,
        });
        const row = result.agentPickerOptions?.find(option => option.id === opencode.backendTargetKey);
        expect(row).toMatchObject({ disabled: true, subtitle: 'machineAgents.cannotRunHere' });
        expect(row?.statusAction).toBeUndefined();
        row?.onSelectImmediate?.();
        expect(selectBackendTarget).not.toHaveBeenCalled();
        expect(result.agentPickerOptions?.find(option => option.id === codex.backendTargetKey)?.disabled).not.toBe(true);
        expect(result.selectableBackendEntries).toEqual([codex]);
    });

    it('retains bundled rows disabled beside configured Agents when the Machine cannot answer its catalog', () => {
        const definition = AcpBackendDefinitionV1Schema.parse({ id: 'review', name: 'review', title: 'Review',
            launch: { kind: 'command', command: 'review', args: [] }, createdAt: 1, updatedAt: 1 });
        const entries = getResolvedBackendCatalogEntries({
            enabledAgentIds: ['claude', 'codex'],
            mergedProviderProjectionById: null,
            mergedBackendProjectionById: null,
            acpCatalogSnapshot: { status: 'ready', revision: 1, record: { v: 1, definitions: [definition] } },
        });
        const selection = { machineAgentsById: {}, machineAgentsStatus: 'offline' as const };
        const result = buildNewSessionAgentPickerOptions({
            projectionCurrent: false, selectedProfileId: null, profileMap: new Map(),
            resolvedBackendEntries: entries, getCompatibleProfileBackendEntries: () => [],
            isBackendEntrySelectable: entry => isBackendEntrySelectableForNewSession({ ...selection, entry }),
            getBackendEntryUnavailabilityReason: entry => resolveBackendEntryUnavailabilityReasonForNewSession({ ...selection, entry }),
            getEngineSelectionForTargetKey: () => ({ modelId: 'default', sessionModeId: null, configOverrides: {} }),
            selectBackendTarget: vi.fn(), selectEngineSelection: vi.fn(), selectedMachineId: 'machine-1', capabilityServerId: 'server-1',
            selectedPath: '/repo', selectedBackendTargetKey: entries[0]!.backendTargetKey, selectedModelId: 'default',
        });
        expect(new Map(result.agentPickerOptions?.map(({ id, disabled }) => [id, disabled])))
            .toEqual(new Map(entries.map(entry => [entry.backendTargetKey, entry.kind !== 'configuredBackend'])));
        expect(result.selectableBackendEntries.map(entry => entry.kind)).toEqual(['configuredBackend']);
        expect(entries.map(entry => entry.agentId)).toEqual(['claude', 'codex', 'custom-acp']);
    });
    it('shows one Antigravity option and filters review-only engines out of the session picker', () => {
        const claude = createEntry({
            backendId: 'claude',
            kind: 'builtInAgent',
            title: 'Claude',
            providerId: 'claude',
            catalogAgentId: 'claude',
            builtInAgentId: 'claude',
            capabilities: { session: { supported: true } },
        });
        const antigravity = createEntry({
            backendId: 'antigravity-localharness',
            kind: 'builtInAgent',
            title: 'Antigravity',
            providerId: 'antigravity',
            catalogAgentId: 'antigravity',
            builtInAgentId: 'antigravity',
            capabilities: { session: { supported: true } },
        });
        const codeRabbit = createEntry({
            backendId: 'coderabbit',
            kind: 'pluginBackend',
            title: 'CodeRabbit',
            providerId: 'coderabbit',
            capabilities: {
                session: { supported: false },
                executionRun: { supported: true },
            },
        });
        const deepSec = createEntry({
            backendId: 'deepsec',
            kind: 'pluginBackend',
            title: 'DeepSec',
            providerId: 'deepsec',
            capabilities: {
                session: { supported: false },
                executionRun: { supported: true },
            },
        });

        const result = buildNewSessionAgentPickerOptions({
            projectionCurrent: true,
            selectedProfileId: null,
            profileMap: new Map(),
            resolvedBackendEntries: [claude, antigravity, codeRabbit, deepSec],
            getCompatibleProfileBackendEntries: () => [],
            isBackendEntrySelectable: () => true,
            getEngineSelectionForTargetKey: () => ({ modelId: 'default', sessionModeId: null, configOverrides: {} }),
            selectBackendTarget: vi.fn(), selectEngineSelection: vi.fn(),
            selectedMachineId: 'machine-1',
            capabilityServerId: 'server-1',
            selectedPath: '/repo',
            selectedBackendTargetKey: antigravity.backendTargetKey,
            selectedModelId: 'default',
        });

        expect(result.selectableBackendEntries.map((entry) => entry.backendId)).toEqual(['claude', 'antigravity-localharness']);
        expect(result.agentPickerOptions?.map((option) => option.label)).toEqual(['Claude', 'Antigravity']);
    });

    it('names a per-Agent reason on its rail row but leaves an unknown machine to the picker header', () => {
        const entry = (id: 'claude' | 'codex') => createEntry({
            backendId: id, kind: 'builtInAgent', title: id, providerId: id, catalogAgentId: id, builtInAgentId: id,
            capabilities: { session: { supported: true } },
        });
        const claude = entry('claude');
        const codex = entry('codex');
        const result = buildNewSessionAgentPickerOptions({
            projectionCurrent: true,
            selectedProfileId: null,
            profileMap: new Map(),
            resolvedBackendEntries: [claude, codex],
            getCompatibleProfileBackendEntries: () => [],
            isBackendEntrySelectable: () => false,
            // Nothing is known about Claude on an unreachable machine; Codex is known to be signed out.
            getBackendEntryUnavailabilityReason: (candidate) => candidate === claude ? 'agent-not-ready:claude' : 'logged-out:codex',
            getEngineSelectionForTargetKey: () => ({ modelId: 'default', sessionModeId: null, configOverrides: {} }),
            selectBackendTarget: vi.fn(), selectEngineSelection: vi.fn(),
            selectedMachineId: 'machine-1',
            capabilityServerId: 'server-1',
            selectedPath: '/repo',
            selectedBackendTargetKey: claude.backendTargetKey,
            selectedModelId: 'default',
        });

        const byLabel = new Map(result.agentPickerOptions?.map((option) => [option.label, option]));
        expect(byLabel.get('claude')?.subtitle).toBeUndefined();
        expect(byLabel.get('codex')?.subtitle).toBe('profiles.machineLogin.status.notLoggedIn');
    });

    it('puts Agents still being checked after the placed Agents without offering to select them', () => {
        const entry = (id: 'claude' | 'codex' | 'gemini' | 'opencode') => createEntry({
            backendId: id, kind: 'builtInAgent', title: id, providerId: id, catalogAgentId: id, builtInAgentId: id,
            capabilities: { session: { supported: true } },
        });
        const [claude, codex, gemini, opencode] = (['claude', 'codex', 'gemini', 'opencode'] as const).map(entry);
        const facts = (agentId: string, installed: boolean) => MachineAgentInventoryItemSchema.parse({ agentId, title: agentId,
            installed, version: installed ? '1.0.0' : null, latestVersion: null, update: { supported: false, command: null },
            signIn: { status: 'signedIn', loginSupport: 'login_terminal' }, platform: { supported: true },
            install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [] });
        const project = (agentId: string, installed: boolean | undefined, settled: boolean) => projectMachineAgent({ agentId, title: agentId,
            facts: settled ? facts(agentId, installed === true) : null, ...(installed === undefined ? {} : { installed }),
            checking: !settled, stale: false, connectedServices: [], job: null });
        const build = (settled: boolean) => {
            // Before: the Machine published Codex as installed; nothing is known about Gemini or OpenCode, nor about
            // the selected Claude. After: Codex and OpenCode are installed, Gemini is not.
            const agents = new Map(settled
                ? [[claude, project('claude', true, true)], [codex, project('codex', true, true)], [gemini, project('gemini', false, true)], [opencode, project('opencode', true, true)]]
                : [[codex, project('codex', true, false)]]);
            const selectable = (candidate: ResolvedBackendCatalogEntry) => settled && candidate !== gemini;
            return buildNewSessionAgentPickerOptions({
                projectionCurrent: true, selectedProfileId: null, profileMap: new Map(),
                resolvedBackendEntries: [claude, codex, gemini, opencode],
                getCompatibleProfileBackendEntries: () => [], isBackendEntrySelectable: selectable,
                getBackendEntryUnavailabilityReason: (candidate) => selectable(candidate) ? null : `agent-not-ready:${candidate.agentId as 'claude'}`,
                getBackendEntryMachineAgent: (candidate) => agents.get(candidate) ?? null,
                renderMachineAgentSetup: () => null,
                selectedMachineName: 'devbox', machineAgentsStatus: settled ? 'ready' : 'loading',
                getEngineSelectionForTargetKey: () => ({ modelId: 'default', sessionModeId: null, configOverrides: {} }),
                selectBackendTarget: vi.fn(), selectEngineSelection: vi.fn(), selectedMachineId: 'machine-1', capabilityServerId: 'server-1',
                selectedPath: '/repo', selectedBackendTargetKey: claude.backendTargetKey, selectedModelId: 'default',
            }).agentPickerOptions ?? [];
        };
        const before = build(false);
        const after = build(true);
        const ids = (options: typeof before) => options.map(option => option.id);
        expect(ids(before)).toEqual([claude.backendTargetKey, codex.backendTargetKey, gemini.backendTargetKey, opencode.backendTargetKey]);
        expect(before.slice(2).map(option => [option.disabled, option.sectionLabel])).toEqual([[true, undefined], [true, undefined]]);
        expect(before.some(option => option.sectionId === 'notOnMachine')).toBe(false);
        expect(after.find(option => option.id === gemini.backendTargetKey)?.sectionId).toBe('notOnMachine');
    });

    it('shows named rows for Agents that a completed selected-only check did not ask about', () => {
        const entry = (id: 'claude' | 'codex' | 'gemini' | 'opencode') => createEntry({
            backendId: id, kind: 'builtInAgent', title: id, providerId: id, catalogAgentId: id, builtInAgentId: id,
            capabilities: { session: { supported: true } },
        });
        const [claude, codex, gemini, opencode] = (['claude', 'codex', 'gemini', 'opencode'] as const).map(entry);
        const facts = (agentId: string, installed: boolean) => MachineAgentInventoryItemSchema.parse({ agentId, title: agentId,
            installed, version: installed ? '1.0.0' : null, latestVersion: null, update: { supported: false, command: null },
            signIn: { status: 'signedIn', loginSupport: 'login_terminal' }, platform: { supported: true },
            install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [] });
        const checked = (agentId: string, installed: boolean) => projectMachineAgent({ agentId, title: agentId,
            facts: facts(agentId, installed), checking: false, stale: false, connectedServices: [], job: null });
        // New Session probed only the selected Claude: the inventory reads ready, and the others were never asked.
        const unasked = (agentId: string, installed?: boolean) => projectMachineAgent({ agentId, title: agentId, facts: null,
            ...(installed === undefined ? {} : { installed }), checking: false, stale: false, connectedServices: [], job: null,
            unavailableReason: { reason: 'missing_result' } });
        const build = (settled: boolean) => {
            const agents = new Map(settled
                ? [[claude, checked('claude', true)], [codex, checked('codex', true)], [gemini, checked('gemini', false)], [opencode, checked('opencode', true)]]
                : [[claude, checked('claude', true)], [codex, unasked('codex', true)], [gemini, unasked('gemini')], [opencode, unasked('opencode')]]);
            const selectable = (candidate: ResolvedBackendCatalogEntry) => candidate === claude || (settled && candidate !== gemini);
            return buildNewSessionAgentPickerOptions({
                projectionCurrent: true, selectedProfileId: null, profileMap: new Map(),
                resolvedBackendEntries: [claude, codex, gemini, opencode],
                getCompatibleProfileBackendEntries: () => [], isBackendEntrySelectable: selectable,
                getBackendEntryUnavailabilityReason: (candidate) => selectable(candidate) ? null : `agent-not-ready:${candidate.agentId as 'claude'}`,
                getBackendEntryMachineAgent: (candidate) => agents.get(candidate) ?? null,
                renderMachineAgentSetup: () => null,
                selectedMachineName: 'devbox', machineAgentsStatus: 'ready',
                getEngineSelectionForTargetKey: () => ({ modelId: 'default', sessionModeId: null, configOverrides: {} }),
                selectBackendTarget: vi.fn(), selectEngineSelection: vi.fn(), selectedMachineId: 'machine-1', capabilityServerId: 'server-1',
                selectedPath: '/repo', selectedBackendTargetKey: claude.backendTargetKey, selectedModelId: 'default',
            }).agentPickerOptions ?? [];
        };
        const before = build(false);
        const after = build(true);
        const ids = (options: typeof before) => options.map(option => option.id);
        expect(ids(before)).toEqual([claude.backendTargetKey, codex.backendTargetKey, gemini.backendTargetKey, opencode.backendTargetKey]);
        expect(before.some(option => option.placementPending === true || option.sectionId === 'notOnMachine')).toBe(false);
        expect(after.find(option => option.id === gemini.backendTargetKey)?.sectionId).toBe('notOnMachine');
    });

    it('never holds or groups an Agent that can run in Cloud as not on this machine', () => {
        const entry = (id: 'claude' | 'kilo') => createEntry({
            backendId: id, kind: 'builtInAgent', title: id, providerId: id, catalogAgentId: id, builtInAgentId: id,
            capabilities: { session: { supported: true } },
        });
        const [claude, kilo] = (['claude', 'kilo'] as const).map(entry);
        const kiloFacts = MachineAgentInventoryItemSchema.parse({ agentId: 'kilo', title: 'kilo',
            installed: false, version: null, latestVersion: null, update: { supported: false, command: null },
            signIn: { status: 'unknown', loginSupport: 'login_terminal' }, platform: { supported: true },
            install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [] });
        const build = (status: 'loading' | 'ready') => buildNewSessionAgentPickerOptions({
            projectionCurrent: true, selectedProfileId: null, profileMap: new Map(),
            resolvedBackendEntries: [claude, kilo],
            getCompatibleProfileBackendEntries: () => [], isBackendEntrySelectable: () => true,
            getBackendEntryPlacementAvailability: (candidate) => candidate === kilo
                ? { preferred: 'cloud', reason: null } as const : { preferred: 'machine', reason: null } as const,
            getBackendEntryMachineAgent: (candidate) => candidate === kilo && status === 'ready'
                ? projectMachineAgent({ agentId: 'kilo', title: 'kilo', facts: kiloFacts, checking: false, stale: false, connectedServices: [], job: null })
                : null,
            renderMachineAgentSetup: () => null,
            selectedMachineName: 'devbox', machineAgentsStatus: status,
            getEngineSelectionForTargetKey: () => ({ modelId: 'default', sessionModeId: null, configOverrides: {} }),
            selectBackendTarget: vi.fn(), selectEngineSelection: vi.fn(), selectedMachineId: 'machine-1', capabilityServerId: 'server-1',
            selectedPath: '/repo', selectedBackendTargetKey: claude.backendTargetKey, selectedModelId: 'default',
        }).agentPickerOptions ?? [];
        for (const status of ['loading', 'ready'] as const) {
            const row = build(status).find(option => option.id === kilo.backendTargetKey);
            expect(row).toMatchObject({ muted: false });
            expect(row?.placementPending).toBeUndefined();
            expect(row?.sectionId).toBeUndefined();
        }
    });

    it('says once, in the open Agent pane, that the machine is offline instead of leaving every greyed Agent unexplained', () => {
        const entry = (id: 'claude' | 'codex') => createEntry({
            backendId: id, kind: 'builtInAgent', title: id, providerId: id, catalogAgentId: id, builtInAgentId: id,
            capabilities: { session: { supported: true } },
        });
        const claude = entry('claude');
        const codex = entry('codex');
        const refreshAgents = vi.fn();
        const build = (machineAgentsStatus: 'offline' | 'ready' | 'loading' | 'idle' | 'error') => buildNewSessionAgentPickerOptions({
            projectionCurrent: true,
            selectedProfileId: null,
            profileMap: new Map(),
            resolvedBackendEntries: [claude, codex],
            getCompatibleProfileBackendEntries: () => [],
            isBackendEntrySelectable: () => machineAgentsStatus === 'ready',
            getBackendEntryUnavailabilityReason: (candidate) => machineAgentsStatus === 'ready'
                ? null : `agent-not-ready:${candidate.agentId as 'claude' | 'codex'}`,
            getBackendEntryMachineAgent: () => null,
            selectedMachineName: 'Leeroys-MacBook-Pro',
            machineAgentsStatus,
            getEngineSelectionForTargetKey: () => ({ modelId: 'default', sessionModeId: null, configOverrides: {} }),
            selectBackendTarget: vi.fn(), selectEngineSelection: vi.fn(),
            selectedMachineId: 'machine-1',
            capabilityServerId: 'server-1',
            selectedPath: '/repo',
            selectedBackendTargetKey: claude.backendTargetKey,
            selectedModelId: 'default',
            refreshProbe: { phase: 'idle', onRefresh: refreshAgents },
        });
        type PaneProps = { modelSummary?: string; refreshProbe?: { failed?: boolean; refreshErrorMessage?: string; onRefresh?: () => void } | null };
        const pane = (option: NonNullable<ReturnType<typeof build>['agentPickerOptions']>[number] | undefined) => (
            option?.renderDetailContent?.({ onRequestClose: () => {} }) as React.ReactElement<PaneProps> | undefined
        )?.props;
        const paneLine = (option: Parameters<typeof pane>[0]) => pane(option)?.modelSummary;

        // Not reported yet: the agents are being checked; the greyed strip says so once.
        for (const status of ['loading', 'idle'] as const) {
            expect((build(status).agentPickerOptions ?? []).map(paneLine))
                .toEqual(['machineAgents.checkingAgents', 'machineAgents.checkingAgents']);
        }
        // The read failed: the pane's one failure line, whose Retry is the inventory owner's own refresh.
        const failed = pane(build('error').agentPickerOptions?.[0]);
        expect(failed?.modelSummary).toBeUndefined();
        expect(failed?.refreshProbe).toEqual(expect.objectContaining({ failed: true, refreshErrorMessage: 'machineAgents.unknown' }));
        failed?.refreshProbe?.onRefresh?.();
        expect(refreshAgents).toHaveBeenCalledTimes(1);

        const offline = build('offline').agentPickerOptions ?? [];
        // No row repeats it; the pane under the strip says it once, whichever Agent is open.
        expect(offline.map((option) => option.subtitle)).toEqual([undefined, undefined]);
        expect(offline.map(paneLine)).toEqual(['machineAgents.offlineNote', 'machineAgents.offlineNote']);
        // A reachable machine is quiet.
        expect((build('ready').agentPickerOptions ?? []).map(paneLine)).toEqual([undefined, undefined]);
    });
});
