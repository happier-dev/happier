import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILT_IN_REGISTRY_SOURCES_V1 } from '@happier-dev/protocol/registries';
import { McpServerCatalogEntryV1Schema, type McpPluginItemMetadataV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { act, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';

const spyState = vi.hoisted(() => ({
    useRegistrySuggestionsCalls: [] as Array<{ kind: string; options?: { enabled?: boolean } }>,
    useRegistrySourcesCalls: [] as Array<{ kind?: string; enabled?: boolean }>,
    usePluginMcpServerItemsCalls: [] as Array<{ serverId?: string }>,
    useMcpServerDetailServers: [] as unknown[],
    useWhereItsOnNamesMachines: [] as unknown[],
    whereItsOnProps: [] as Array<{ places: unknown; onUndo: unknown }>,
    signInSectionProps: [] as Array<{ signIn: unknown }>,
    leaveActionsProps: [] as Array<{ actions: unknown }>,
    detailPageProps: [] as Array<{ configurationConflict: unknown; onRemove: unknown }>,
    useMcpPasteDraftCalls: 0,
    useMcpServerDraftCalls: 0,
    latestAddModalConfig: null as any,
}));

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

// CM2-U4 & CM2-U6 spies
vi.mock('@/registries/useRegistrySources', () => {
    const stableSources = [{ id: 'custom-reg', title: 'Custom Registry', enabled: true, kinds: ['mcpServer'], format: 'happier-catalog', origin: { kind: 'custom' } }];
    const stableRefresh = vi.fn(async () => {});
    return {
        useRegistrySources: (kind?: string, enabled = true) => {
            spyState.useRegistrySourcesCalls.push({ kind, enabled });
            return {
                sources: stableSources,
                hasValue: true,
                loading: false,
                error: null,
                failureStatus: null,
                status: 'ready' as const,
                refresh: stableRefresh,
            };
        },
    };
});

vi.mock('@/registries/useRegistryItems', () => {
    const empty: readonly unknown[] = [];
    const refresh = vi.fn(async () => {});
    return {
        useRegistryItems: () => ({
            items: empty,
            pages: empty,
            curation: empty,
            sourceFailures: empty,
            hasValue: true,
            stale: false,
            loading: false,
            error: null,
            status: null,
            hasNextPage: false,
            nextPage: vi.fn(),
            refresh,
        }),
    };
});

// Capture calls to useRegistrySuggestions while keeping real implementation available
vi.mock('@/registries/useRegistrySuggestions', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/registries/useRegistrySuggestions')>();
    return {
        ...actual,
        useRegistrySuggestions: (kind: Parameters<typeof actual.useRegistrySuggestions>[0], options?: Parameters<typeof actual.useRegistrySuggestions>[1]) => {
            spyState.useRegistrySuggestionsCalls.push({ kind, options });
            return actual.useRegistrySuggestions(kind, options);
        },
    };
});

// CM2-U8 spy
vi.mock('./collection/usePluginMcpServerItems', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./collection/usePluginMcpServerItems')>();
    return {
        ...actual,
        usePluginMcpServerItems: (serverId?: string) => {
            spyState.usePluginMcpServerItemsCalls.push({ serverId });
            return [];
        },
    };
});

// CM2-U9 spies
vi.mock('@/components/capabilities/where/useWhereItsOnNames', () => ({
    useWhereItsOnNames: (input: { machines: unknown }) => {
        spyState.useWhereItsOnNamesMachines.push(input.machines);
        return {
            names: { agentName: (id: string) => id, machineName: (id: string) => id, agentNames: {} },
            projects: [],
        };
    },
}));

vi.mock('@/components/capabilities/where/WhereItsOnControl', () => ({
    WhereItsOnControl: (props: { places: unknown; onUndo: unknown }) => {
        spyState.whereItsOnProps.push({ places: props.places, onUndo: props.onUndo });
        return null;
    },
    useDraftReachRules: () => ({ rules: [], change: vi.fn() }),
}));

vi.mock('./signIn/McpSignInSection', () => ({
    McpSignInSection: (props: { signIn: unknown }) => {
        spyState.signInSectionProps.push({ signIn: props.signIn });
        return null;
    },
}));

vi.mock('@/components/ui/layout/PageLeaveActions', () => ({
    PageLeaveActions: (props: { actions: unknown }) => {
        spyState.leaveActionsProps.push({ actions: props.actions });
        return null;
    },
}));

// CM2-U10 spies
vi.mock('./add/McpPasteInput', () => ({
    McpPasteInput: () => null,
    useMcpPasteDraft: () => {
        spyState.useMcpPasteDraftCalls += 1;
        return {
            store: { getSnapshot: () => ({ added: false }), subscribe: () => () => {} },
            create: vi.fn(async () => null),
            retryPreview: vi.fn(),
            reset: vi.fn(),
            isDirty: () => false,
            current: true,
        };
    },
    useMcpPasteDirty: () => false,
}));

vi.mock('./add/useMcpServerDraft', () => ({
    useMcpAddBinding: () => ({ scope: { serverId: 's1', accountId: 'a1' }, isCurrent: () => true, current: true, displayed: true, resolving: false }),
    useMcpServerDraft: () => {
        spyState.useMcpServerDraftCalls += 1;
        return {
            store: { getState: () => ({ dirty: false }) },
            create: vi.fn(async () => null),
            reset: vi.fn(),
        };
    },
    useMcpDraftDirty: () => false,
}));

vi.mock('@/components/capabilities/add/CapabilityAddModal', () => ({
    CapabilityAddModalBody: (props: { config: unknown }) => {
        spyState.latestAddModalConfig = props.config;
        return null;
    },
    openCapabilityAddModalHost: vi.fn(),
}));

vi.mock('./useMcpServersSettings', () => {
    const emptyServers: readonly unknown[] = [];
    const settings = { v: 1, servers: emptyServers, bindings: [] };
    const snapshot = { status: 'ready', authority: 'active', stale: false, revision: 1, brandMarks: {}, value: settings };
    const scope = { serverId: 's1', accountId: 'a1' };
    const reload = vi.fn(async () => {});
    const mutate = vi.fn();
    const approval = { approvalId: null };
    return {
        useMcpServersSettings: () => ({
            settings,
            snapshot,
            scope,
            loading: false,
            unavailable: false,
            writable: settings,
            reload,
            mutate,
            approval,
        }),
    };
});

vi.mock('@/components/secrets/useSavedSecretCatalog', () => {
    const resolveReference = vi.fn(() => ({ status: 'ready' }));
    const materializedSecrets: readonly unknown[] = [];
    return {
        useSavedSecretCatalog: () => ({ resolveReference, materializedSecrets }),
    };
});

vi.mock('@/sync/domains/capabilities/reach/useReachProjection', () => {
    const machines: readonly unknown[] = [];
    const agentIds: readonly string[] = [];
    const projection: readonly unknown[] = [];
    return {
        useReachMachines: () => ({ machines, scope: { serverId: 's1', accountId: 'a1' }, placeMachines: machines, agentIds }),
        useReachProjection: () => projection,
    };
});

vi.mock('@/sync/domains/capabilities/reach/useReachRules', () => {
    const rules: readonly unknown[] = [];
    const change = vi.fn();
    const undoLast = vi.fn(async () => {});
    return {
        useReachRules: () => ({ rules, status: 'ready', valueAvailable: true, change, undoLast }),
    };
});

vi.mock('./status/useMcpServerMachineFacts', () => ({
    useMcpServerMachineFacts: () => () => ({ machines: [], tests: {} }),
}));

vi.mock('./status/useMcpServerMachineTests', () => {
    const results = {};
    const running = new Set<string>();
    const run = vi.fn();
    return {
        useMcpServerMachineTests: (_serverId: string, pluginDefinition?: unknown) => {
            spyState.useMcpServerDetailServers.push(pluginDefinition);
            return { results, running, run };
        },
    };
});

vi.mock('./tools/useMcpServerTools', () => ({
    useMcpServerTools: () => ({
        status: 'ready',
        list: null,
        loading: 'on_demand',
        settledTokensPerTurn: 0,
        errorCode: null,
        set: vi.fn(),
        setLoading: vi.fn(),
        reload: vi.fn(),
    }),
}));

vi.mock('./signIn/useMcpServerSignIn', () => {
    const start = vi.fn();
    const signIn = { view: { state: 'not_connected' }, fact: null, start };
    return {
        useMcpServerSignIn: () => signIn,
    };
});

vi.mock('./signIn/useMcpSignInViewOf', () => ({
    useMcpSignInViewOf: () => () => null,
}));

vi.mock('./detail/useMcpServerUpdate', () => ({
    useMcpServerUpdate: () => ({
        check: { upstream: null, checking: false, failed: false, check: vi.fn() },
        review: { status: 'idle' },
        staleReview: false,
        applyState: { status: 'idle' },
    }),
}));

vi.mock('@/components/approvals/useMountedActionExecution', () => {
    const execute = vi.fn();
    const isCurrent = () => true;
    const getSignal = () => undefined;
    const resolution = { kind: 'ready' as const };
    return {
        useMountedActionExecution: () => ({ execute, ready: true, isCurrent, getSignal, resolution }),
    };
});

vi.mock('./add/useMcpAddPlaces', () => {
    const agentTakes = {};
    const names = { agentName: (id: string) => id, machineName: (id: string) => id, agentNames: {} };
    return {
        useMcpAddPlaces: () => ({ names, machines: [], agentIds: [] }),
        useMcpAgentTakes: () => agentTakes,
    };
});

vi.mock('./add/useMcpAddSuggestions', () => ({
    useMcpAddSuggestions: () => ({ rows: [], loading: false, error: null, retry: vi.fn() }),
}));

vi.mock('@/registries/useRegistrySourcesSlot', () => ({
    useRegistrySourcesSlot: () => ({ sources: [], sourceIds: undefined, selection: 'all' }),
    useRegistrySourcesSlotWithSources: () => ({ sources: [], sourceIds: undefined, selection: 'all' }),
}));

import { useRegistrySuggestions } from '@/registries/useRegistrySuggestions';
import { McpServersHomeSummary } from './home/McpServersHome';
import { McpRegistryShelf } from './home/McpRegistryShelf';
import { McpFoundBlock } from './home/McpFoundBlock';
import { McpServerDetailPage } from './detail/McpServerDetailPage';
import { McpServerWhereAndTools, type McpServerDetail } from './detail/McpServerDetailBody';
import { McpPluginServerDetailPage } from './detail/McpPluginServerDetailPage';
import { PluginMcpServerItemsContext } from './collection/usePluginMcpServerItems';
import { McpAddModal } from './add/openMcpAddModal';
import { resolveSavedSecretReference } from '@/sync/store/settings/savedSecretCatalogSnapshot';

describe('Wave R2-A cost contracts (CM2-U4, U6, U8, U9, U10)', () => {
    beforeEach(() => {
        spyState.useRegistrySuggestionsCalls = [];
        spyState.useRegistrySourcesCalls = [];
        spyState.usePluginMcpServerItemsCalls = [];
        spyState.useMcpServerDetailServers = [];
        spyState.useWhereItsOnNamesMachines = [];
        spyState.whereItsOnProps = [];
        spyState.signInSectionProps = [];
        spyState.leaveActionsProps = [];
        spyState.detailPageProps = [];
        spyState.useMcpPasteDraftCalls = 0;
        spyState.useMcpServerDraftCalls = 0;
        spyState.latestAddModalConfig = null;
    });

    afterEach(async () => {
        await standardCleanup();
    });

    it('CM2-U4: McpServersHomeSummary disables registry suggestions (enabled: false -> 0 registry reads)', async () => {
        await renderScreen(<McpServersHomeSummary />);
        expect(spyState.useRegistrySuggestionsCalls.length).toBeGreaterThan(0);
        expect(spyState.useRegistrySuggestionsCalls[0]!.options).toEqual({ enabled: false });
        // All underlying useRegistrySources calls must be disabled (enabled: false)
        const enabledSourceReads = spyState.useRegistrySourcesCalls.filter((call) => call.enabled !== false);
        expect(enabledSourceReads).toHaveLength(0);
    });

    it('CM2-U6: useRegistrySuggestions memoizes return identity and exposes sources; McpRegistryShelf avoids a second useRegistrySources call (2 -> 1)', async () => {
        const hook = await renderHook(() => useRegistrySuggestions('mcpServer'));
        const first = hook.getCurrent();
        expect('sources' in first).toBe(true);
        await hook.rerender();
        expect(hook.getCurrent()).toBe(first);

        spyState.useRegistrySourcesCalls = [];
        await renderScreen(
            <McpRegistryShelf
                shelf={first}
                servers={[]}
                onAdd={vi.fn()}
                onOpen={vi.fn()}
            />,
        );
        expect(spyState.useRegistrySourcesCalls).toHaveLength(0);
    });

    it('CM2-U6: MCP server detail leaves the full registry source list idle for every origin', async () => {
        const customServer = McpServerCatalogEntryV1Schema.parse({
            id: 'custom-1', name: 'custom-1', transport: 'http', env: {}, createdAt: 1, updatedAt: 1,
            remote: { url: 'https://custom.example/mcp', headers: {} },
        });
        const builtInSourceId = BUILT_IN_REGISTRY_SOURCES_V1[0]!.id;
        const builtInServer = McpServerCatalogEntryV1Schema.parse({
            id: 'builtin-1', name: 'builtin-1', transport: 'http', env: {}, createdAt: 1, updatedAt: 1,
            remote: { url: 'https://builtin.example/mcp', headers: {} },
            origin: {
                kind: 'registry',
                provenance: {
                    sourceId: builtInSourceId,
                    format: 'mcp-registry',
                    sourceUrl: 'https://registry.modelcontextprotocol.io',
                    itemId: 'item-1',
                    ref: { kind: 'version', version: '1.0.0' },
                    importedAt: 1,
                },
            },
        });
        const thirdPartyServer = McpServerCatalogEntryV1Schema.parse({
            id: 'ext-1', name: 'ext-1', transport: 'http', env: {}, createdAt: 1, updatedAt: 1,
            remote: { url: 'https://ext.example/mcp', headers: {} },
            origin: {
                kind: 'registry',
                provenance: {
                    sourceId: 'custom-reg',
                    format: 'mcp-registry',
                    sourceUrl: 'https://custom-reg.example',
                    itemId: 'item-2',
                    ref: { kind: 'version', version: '1.0.0' },
                    importedAt: 1,
                },
            },
        });
        const baseProps = {
            catalogRevision: 1 as const,
            secrets: [],
            secretAvailability: { resolveReference: (ref: string) => resolveSavedSecretReference({ serverId: 's1', accountId: 'a1' }, [], ref) },
            scope: { serverId: 's1', accountId: 'a1' },
            onCommitConfiguration: vi.fn(),
            configurationSaveState: 'idle' as const,
            onRemove: vi.fn(),
            onDuplicate: vi.fn(),
            approvalNotice: null,
            onChangeServer: vi.fn(),
        };

        await renderScreen(<McpServerDetailPage {...baseProps} server={customServer} draftServer={customServer} />);
        expect(spyState.useRegistrySourcesCalls.filter((c) => c.enabled !== false)).toHaveLength(0);

        spyState.useRegistrySourcesCalls = [];
        await renderScreen(<McpServerDetailPage {...baseProps} server={builtInServer} draftServer={builtInServer} />);
        expect(spyState.useRegistrySourcesCalls.filter((c) => c.enabled !== false)).toHaveLength(0);

        spyState.useRegistrySourcesCalls = [];
        await renderScreen(<McpServerDetailPage {...baseProps} server={thirdPartyServer} draftServer={thirdPartyServer} />);
        expect(spyState.useRegistrySourcesCalls.filter((c) => c.enabled !== false)).toHaveLength(0);
    });

    it('CM2-U8: McpPluginServerDetailPage uses PluginMcpServerItemsContext first (1 -> 0 reads) and memoizes server identity across rerenders', async () => {
        const pluginItem: McpPluginItemMetadataV1 = {
            id: 'plugin:demo:docs',
            name: 'docs',
            title: 'Docs',
            transport: 'http',
            remote: { url: 'https://docs.example/mcp', auth: { kind: 'oauth' } },
            source: { kind: 'plugin', pluginId: 'demo', pluginName: 'Demo Plugin' },
        };
        const screen = await renderScreen(
            <PluginMcpServerItemsContext.Provider value={[pluginItem]}>
                <McpPluginServerDetailPage itemId={pluginItem.id} />
            </PluginMcpServerItemsContext.Provider>,
        );
        // Rail click with item in context -> 0 usePluginMcpServerItems(itemId) calls
        expect(spyState.usePluginMcpServerItemsCalls).toHaveLength(0);
        const firstServerObj = spyState.useMcpServerDetailServers[0];
        expect(firstServerObj).toBeDefined();

        // Re-render with same item -> identical memoized server object (K -> 0 partition.invalidate churn)
        await screen.update(
            <PluginMcpServerItemsContext.Provider value={[pluginItem]}>
                <McpPluginServerDetailPage itemId={pluginItem.id} />
            </PluginMcpServerItemsContext.Provider>,
        );
        expect(spyState.useMcpServerDetailServers[spyState.useMcpServerDetailServers.length - 1]).toBe(firstServerObj);

        // Deep link without item in context -> falls back to usePluginMcpServerItems(itemId)
        await screen.update(
            <PluginMcpServerItemsContext.Provider value={[]}>
                <McpPluginServerDetailPage itemId="plugin:missing:one" />
            </PluginMcpServerItemsContext.Provider>,
        );
        expect(spyState.usePluginMcpServerItemsCalls).toEqual([{ serverId: 'plugin:missing:one' }]);
    });

    it('CM2-U9: McpFoundBlock, McpServerWhereAndTools, and McpServerDetailPage preserve prop identity across rerenders', async () => {
        // 1. McpFoundBlock hoisted EMPTY_MACHINES
        const foundScreen = await renderScreen(<McpFoundBlock presentation="section" />);
        await foundScreen.update(<McpFoundBlock presentation="line" />);
        expect(spyState.useWhereItsOnNamesMachines.length).toBeGreaterThanOrEqual(2);
        expect(spyState.useWhereItsOnNamesMachines[0]).toBe(spyState.useWhereItsOnNamesMachines[1]);

        // 2. McpServerWhereAndTools memoizes places and onUndo
        const detail = {
            reach: { rules: [], status: 'ready', valueAvailable: true, change: vi.fn(), undoLast: vi.fn(async () => {}) },
            projection: [],
            agentIds: ['claude'],
            placeMachines: [],
            projects: [],
            agentTakes: {},
            names: { agentNames: {} },
            tools: { status: 'ready', list: null, loading: 'on_demand', settledTokensPerTurn: 0, errorCode: null, set: vi.fn(), setLoading: vi.fn(), reload: vi.fn() },
        } as unknown as McpServerDetail;
        const whereScreen = await renderScreen(<McpServerWhereAndTools detail={detail} />);
        await whereScreen.update(<McpServerWhereAndTools detail={detail} readOnly />);
        expect(spyState.whereItsOnProps.length).toBeGreaterThanOrEqual(2);
        expect(spyState.whereItsOnProps[0]!.places).toBe(spyState.whereItsOnProps[1]!.places);
        expect(spyState.whereItsOnProps[0]!.onUndo).toBe(spyState.whereItsOnProps[1]!.onUndo);

        // 3. McpServerDetailPage memoizes signIn and leaveActions
        const server = McpServerCatalogEntryV1Schema.parse({
            id: 'linear', name: 'linear', transport: 'http', env: {}, createdAt: 1, updatedAt: 1,
            remote: { url: 'https://mcp.linear.app/mcp', headers: {}, auth: { kind: 'oauth' } },
        });
        const onRemove = vi.fn();
        const detailProps = {
            server,
            draftServer: server,
            catalogRevision: 1 as const,
            secrets: [],
            secretAvailability: { resolveReference: (ref: string) => resolveSavedSecretReference({ serverId: 's1', accountId: 'a1' }, [], ref) },
            scope: { serverId: 's1', accountId: 'a1' },
            onCommitConfiguration: vi.fn(),
            configurationSaveState: 'idle' as const,
            onRemove,
            onDuplicate: vi.fn(),
            approvalNotice: null,
            onChangeServer: vi.fn(),
        };
        const detailScreen = await renderScreen(<McpServerDetailPage {...detailProps} />);
        await detailScreen.update(<McpServerDetailPage {...detailProps} configurationSaveState="saving" />);
        expect(spyState.signInSectionProps.length).toBeGreaterThanOrEqual(2);
        expect(spyState.signInSectionProps[0]!.signIn).toBe(spyState.signInSectionProps[1]!.signIn);
        expect(spyState.leaveActionsProps.length).toBeGreaterThanOrEqual(2);
        expect(spyState.leaveActionsProps[0]!.actions).toBe(spyState.leaveActionsProps[1]!.actions);
    });

    it('CM2-U10: McpAddModal mounts 0 Paste/Custom draft controllers in catalog mode (2 -> 0 eager mounts) and mounts lazily on first visit', async () => {
        await renderScreen(<McpAddModal params={{ modeKey: 'catalog' }} onClose={vi.fn()} />);
        expect(spyState.useMcpPasteDraftCalls).toBe(0);
        expect(spyState.useMcpServerDraftCalls).toBe(0);

        // Visiting Paste mode lazily mounts only the Paste draft controller
        const pasteMode = spyState.latestAddModalConfig.modes.find((m: { key: string }) => m.key === 'paste');
        expect(pasteMode).toBeDefined();
        await act(async () => {
            await renderScreen(pasteMode.renderBody({}));
        });
        expect(spyState.useMcpPasteDraftCalls).toBeGreaterThan(0);
        expect(spyState.useMcpServerDraftCalls).toBe(0);
    });
});
