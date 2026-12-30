import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ResolvedBackendCatalogEntry } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import type { AgentId } from '@/agents/catalog/catalog';
import { renderScreen } from '@/dev/testkit';
import { createReactNativeWebMock } from '@/dev/testkit/mocks/reactNative';
import { createTextModuleMock } from '@/dev/testkit/mocks/text';
import { createUnistylesMock } from '@/dev/testkit/mocks/unistyles';
import type { OptionPickerOverlayProps } from '@/components/sessions/pickers/OptionPickerOverlay';
import type { ModelOption, PreflightModelList } from '@/sync/domains/models/modelOptions';
import { settingsParse } from '@/sync/domains/settings/settings';
import {
    buildBackendTargetKeyV2,
    type BackendTargetRefV2,
} from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import {
    DEFAULT_PROVIDER_SETTINGS_V1} from '@happier-dev/protocol/providers/settings/v1';
import {
    serializeModelVisibilityRefV1} from '@happier-dev/protocol/providers/selection/v1';
import { SessionModelSelectionSchema, type SessionModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { FavoriteModelSelectionV1Schema, getV1FavoriteModelRefs } from '@/sync/domains/models/favoriteModelSelections';
import { TeamCredentialResourceCatalogEntryV1Schema } from '@happier-dev/protocol/teams';
import { teamCredentialDisplayNameFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, ProviderConnectionsCatalogV1Schema } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { createProviderSettingsHarness, createProviderSettingsAccountHarness, installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { readAccountAgentProviderRequirements } from '@/providers/catalog/accountProviderDeclarations';

import { installNewSessionComponentsCommonModuleMocks } from './newSessionComponentsTestHelpers';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let optionPickerOverlayProps: OptionPickerOverlayProps[] = [];
let renderActualOptionPickerOverlay = false;

function favoriteModel(backendTargetKey: string, modelId: string, extra: Record<string, unknown> = {}) {
    return FavoriteModelSelectionV1Schema.parse({ backendTargetKey, modelId, ...extra });
}

function favoriteOptionValue(backendTargetKey: string, modelId: string, providerConnectionId: string | null = null) {
    return JSON.stringify([backendTargetKey, providerConnectionId, modelId]);
}

function expectedNativeSelection(backendTargetKey: string, modelId: string) {
    return expect.objectContaining({
        ref: { agentTargetKey: backendTargetKey, providerConnectionId: null, modelId },
    });
}

function getOptionIdentityIconProps(icon: React.ReactNode): React.ComponentProps<typeof AgentCatalogIdentityIcon> | null {
    return React.isValidElement<React.ComponentProps<typeof AgentCatalogIdentityIcon>>(icon)
        && icon.type === AgentCatalogIdentityIcon
        ? icon.props
        : null;
}

function getOptionIconSize(icon: React.ReactNode): number | null {
    return React.isValidElement<{ size?: number }>(icon)
        ? icon.props.size ?? null
        : null;
}

installNewSessionComponentsCommonModuleMocks({
    reactNative: () => createReactNativeWebMock({
        View: 'View',
        Pressable: 'Pressable',
    }),
    text: () => createTextModuleMock({ translate: (key) => key }),
    unistyles: () => createUnistylesMock(),
});

const rpc = createProviderSettingsHarness();
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
afterEach(() => account.reset());

async function prepareFavoriteMachine() {
    rpc.reset();
    const { serverId } = await account.restore({ machines: [createMachineFixture({ id: 'machine-1' })] });
    rpc.setResponse(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
        DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection: {
            v: 2, generation: 1, agentsById: { codex: { id: 'codex',
                identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
                providerRequirements: readAccountAgentProviderRequirements('agent:happier.agent.codex/codex', { kind: 'account' }),
            } },
        } }));
    const { loadDaemonMergedProjectionInputs } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
    const load = () => loadDaemonMergedProjectionInputs({ sections: 'complete', machineId: 'machine-1', serverId });
    return { serverId, load };
}

const { createResolvedAgentCatalogEntryFixture } = await import('@/dev/testkit/fixtures/agentCatalogFixtures');
const { SelectionList } = await import('@/components/ui/selectionList');
const { AgentCatalogIdentityIcon } = await import('@/agents/presentation/AgentCatalogIdentityIcon');
const { ProviderErrorItems } = await import('@/components/settings/providers/ProviderErrorItems');

vi.mock('@/components/sessions/pickers/OptionPickerOverlay', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/sessions/pickers/OptionPickerOverlay')>();
    const StringOptionPickerOverlay = actual.OptionPickerOverlay<string>;
    return {
        ...actual,
        OptionPickerOverlay: (props: OptionPickerOverlayProps) => {
            optionPickerOverlayProps.push(props);
            return renderActualOptionPickerOverlay
                ? React.createElement(StringOptionPickerOverlay, props)
                : React.createElement('OptionPickerOverlay', props);
        },
    };
});

const settings = settingsParse({});

function createBuiltInEntry(agentId: AgentId, title: string): ResolvedBackendCatalogEntry {
    const backendTarget: BackendTargetRefV2 = { kind: 'backend', backendId: agentId, sourceKind: 'built_in' };
    return {
        agentCatalogEntry: createResolvedAgentCatalogEntryFixture({ agentId }),
        backendTarget,
        backendTargetKey: buildBackendTargetKeyV2(backendTarget),
        kind: 'builtInAgent',
        backendId: agentId,
        agentId: agentId,
        catalogAgentId: agentId,
        builtInAgentId: agentId,
        iconAgentId: agentId,
        title,
        subtitle: agentId,
        cliAuthBackgroundCheckSafe: false,
    };
}

const agentCoreById: Partial<Record<AgentId, { dynamicProbe: 'dynamic' | 'static-only' }>> = {
    claude: { dynamicProbe: 'dynamic' },
    codex: { dynamicProbe: 'dynamic' },
};

vi.mock('@/agents/catalog/catalog', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/agents/catalog/catalog')>();
    return {
        ...actual,
        AGENT_IDS: ['claude', 'codex'],
        getAgentCore: (agentId: AgentId) => {
            const core = actual.getAgentCore(agentId);
            if (!core) return null;
            return {
                ...core,
                model: {
                    ...core.model,
                    dynamicProbe: agentCoreById[agentId]?.dynamicProbe ?? 'dynamic',
                },
            };
        },
        getAgentIconSource: () => null,
        getAgentIconSvgXml: () => null,
        getAgentIconTintColor: () => null,
        isBundledAgentId: (value: unknown): value is string => typeof value === 'string' && ['claude', 'codex', 'customAcp'].includes(value),
    };
});

const preflightModelsByTargetKey: Record<string, {
    modelOptions: ModelOption[];
    preflightModels: PreflightModelList | null;
    probePhase?: 'idle' | 'loading' | 'refreshing';
    retainedModelName?: (id: string) => string | null;
}> = {};
const preflightListenersByTarget = new Map<string, () => void>();

const providerGroupsByTargetKey: Record<string, any[]> = {};
const providerFailuresByTargetKey: Record<string, any[]> = {};
const providerErrorsByTargetKey: Record<string, any> = {};
let providersFeatureEnabled = true;
let retainStaleProviderProjectionDataWhenDisabled = false;
const providerProjectionInputs: Array<Readonly<{
    enabled: boolean;
    agentTargetKey: string;
}>> = [];

const EMPTY_PROVIDER_FAILURES: any[] = [];
const EMPTY_PROVIDER_GROUPS: any[] = [];
const stableProviderRefreshByTargetKey = new Map<string, ReturnType<typeof vi.fn>>();
function getStableProviderRefresh(targetKey: string) {
    let fn = stableProviderRefreshByTargetKey.get(targetKey);
    if (!fn) {
        fn = vi.fn();
        stableProviderRefreshByTargetKey.set(targetKey, fn);
    }
    return fn;
}

vi.mock('@/hooks/server/useFeatureEnabled', () => ({ useFeatureEnabled: () => providersFeatureEnabled }));
vi.mock('@/providers/hooks/useProviderModelProjection', () => ({
    useProviderModelProjection: (input: { enabled: boolean; agentTargetKey: string }) => {
        providerProjectionInputs.push(input);
        const data = input.enabled || retainStaleProviderProjectionDataWhenDisabled
            ? { status: 'success', agentTargetKey: input.agentTargetKey, groups: providerGroupsByTargetKey[input.agentTargetKey] ?? EMPTY_PROVIDER_GROUPS }
            : null;
        return {
            data,
            shownData: data,
            error: providerErrorsByTargetKey[input.agentTargetKey] ?? null,
            refreshFailures: input.enabled ? (providerFailuresByTargetKey[input.agentTargetKey] ?? EMPTY_PROVIDER_FAILURES) : EMPTY_PROVIDER_FAILURES,
            loading: false,
            status: input.enabled ? 'success' : 'disabled',
            refresh: getStableProviderRefresh(input.agentTargetKey),
        };
    },
}));

vi.mock('@/components/sessions/new/hooks/screenModel/useNewSessionPreflightModelsState', () => ({
    useNewSessionPreflightModelsState: ({ backendTarget }: { backendTarget: BackendTargetRefV2 }) => {
        const targetKey = buildBackendTargetKeyV2(backendTarget);
        const snapshot = React.useSyncExternalStore(
            callback => {
                preflightListenersByTarget.set(targetKey, callback);
                return () => { if (preflightListenersByTarget.get(targetKey) === callback) preflightListenersByTarget.delete(targetKey); };
            },
            () => preflightModelsByTargetKey[targetKey],
        );
        return {
            modelOptions: snapshot?.modelOptions ?? [],
            preflightModels: snapshot?.preflightModels ?? {
                availableModels: [],
                supportsFreeform: false,
            },
            probe: { phase: snapshot?.probePhase ?? 'idle',
                retainedModelName: snapshot?.retainedModelName },
        };
    },
}));

describe('NewSessionFavoriteModelsDetail', () => {
    beforeEach(() => {
        optionPickerOverlayProps = [];
        renderActualOptionPickerOverlay = false;
        for (const key of Object.keys(preflightModelsByTargetKey)) {
            delete preflightModelsByTargetKey[key];
        }
        for (const key of Object.keys(providerGroupsByTargetKey)) {
            delete providerGroupsByTargetKey[key];
        }
        for (const key of Object.keys(providerFailuresByTargetKey)) {
            delete providerFailuresByTargetKey[key];
        }
        for (const key of Object.keys(providerErrorsByTargetKey)) {
            delete providerErrorsByTargetKey[key];
        }
        providersFeatureEnabled = true;
        retainStaleProviderProjectionDataWhenDisabled = false;
        providerProjectionInputs.length = 0;
        agentCoreById.claude = { dynamicProbe: 'dynamic' };
        agentCoreById.codex = { dynamicProbe: 'dynamic' };
    });

    it('publishes one backend settlement without producing work in the other favorite collector', async () => {
        const claude = 'agent:happier.agent.claude/claude';
        const codex = 'agent:happier.agent.codex/codex';
        preflightModelsByTargetKey[codex] = { modelOptions: [], preflightModels: null, probePhase: 'loading' };
        const { NewSessionFavoriteModelsDetail } = await import('./NewSessionFavoriteModelsDetail');

        const screen = await renderScreen(<NewSessionFavoriteModelsDetail
            favoriteModelSelections={[favoriteModel(claude, 'claude-opus-4-6'), favoriteModel(codex, 'gpt-5.5')]}
            resolvedBackendEntries={[createBuiltInEntry('claude', 'Claude'), createBuiltInEntry('codex', 'Codex')]}
            selectedBackendTargetKey={codex}
            selectedModelId="gpt-5.5"
            selectedMachineId="machine-1"
            capabilityServerId="server-1"
            projectionCurrent
            cwd="/repo"
            settings={settings}
            onSelectFavoriteModel={vi.fn()}
            onToggleFavoriteModel={vi.fn()}
        />);
        try {
            expect(preflightListenersByTarget.has(codex)).toBe(true);
            providerProjectionInputs.length = 0;
            await act(async () => {
                preflightModelsByTargetKey[codex] = {
                    modelOptions: [{ value: 'gpt-5.5', label: 'Settled Codex model', description: '' }],
                    preflightModels: { availableModels: [{ id: 'gpt-5.5', name: 'Settled Codex model' }], supportsFreeform: false },
                };
                preflightListenersByTarget.get(codex)?.();
            });

            expect(optionPickerOverlayProps.at(-1)?.options.some(option => option.label === 'Settled Codex model')).toBe(true);
            expect(providerProjectionInputs.filter(input => input.agentTargetKey === claude)).toHaveLength(0);
        } finally {
            await screen.unmount();
        }
    });

    it('renders all available favorite models in one shared favorites group', async () => {
        const refreshSharedCatalogs = vi.fn();
        agentCoreById.claude = { dynamicProbe: 'static-only' };
        preflightModelsByTargetKey['agent:happier.agent.claude/claude'] = {
            modelOptions: [
                { value: 'claude-opus-4-6', label: 'Opus 4.6', description: 'Claude model.' },
            ],
            preflightModels: null,
        };
        preflightModelsByTargetKey['agent:happier.agent.codex/codex'] = {
            modelOptions: [],
            preflightModels: {
                availableModels: [{ id: 'gpt-5.5', name: 'GPT 5.5', description: 'Codex model.' }],
                supportsFreeform: false,
            },
        };
        const { NewSessionFavoriteModelsDetail } = await import('./NewSessionFavoriteModelsDetail');

        await renderScreen(<NewSessionFavoriteModelsDetail
            favoriteModelSelections={[
                favoriteModel('agent:happier.agent.claude/claude', 'claude-opus-4-6', {
                    catalogAgentId: 'claude',
                    builtInAgentId: 'claude',
                    backendLabel: 'Claude',
                    modelLabel: 'Opus 4.6',
                }),
                favoriteModel('agent:happier.agent.codex/codex', 'gpt-5.5', {
                    catalogAgentId: 'codex',
                    builtInAgentId: 'codex',
                    backendLabel: 'Codex',
                    modelLabel: 'GPT 5.5',
                }),
            ]}
            resolvedBackendEntries={[
                createBuiltInEntry('claude', 'Claude'),
                createBuiltInEntry('codex', 'Codex'),
            ]}
            selectedBackendTargetKey="agent:happier.agent.claude/claude"
            selectedModelId="claude-opus-4-6"
            selectedMachineId="machine-1"
            capabilityServerId="server-1"
            projectionCurrent
            cwd="/repo"
            settings={settings}
            refreshProbe={{ phase: 'idle', onRefresh: refreshSharedCatalogs }}
            onSelectFavoriteModel={vi.fn()}
            onToggleFavoriteModel={vi.fn()}
            onRemoveFavoriteModelSelection={vi.fn()}
        />);

        const latestPickerProps = optionPickerOverlayProps.at(-1);
        expect(refreshSharedCatalogs).not.toHaveBeenCalled();
        await act(async () => { latestPickerProps?.probe?.onRefresh?.(); });
        expect(refreshSharedCatalogs).toHaveBeenCalledTimes(1);
        expect(latestPickerProps?.title).toBe('profiles.groups.favorites');
        expect(latestPickerProps?.options.map((option) => ({
            label: option.label,
            description: option.description,
        }))).toEqual([
            { label: 'Opus 4.6', description: 'Claude' },
            { label: 'GPT 5.5', description: 'Codex' },
        ]);
        expect(latestPickerProps?.options.map((option) => getOptionIdentityIconProps(option.icon))).toEqual([
            expect.objectContaining({
                entry: expect.objectContaining({ agentId: 'claude' }),
                machineId: 'machine-1',
                serverId: 'server-1',
                current: true,
                size: 20,
            }),
            expect.objectContaining({
                entry: expect.objectContaining({ agentId: 'codex' }),
                machineId: 'machine-1',
                serverId: 'server-1',
                current: true,
                size: 20,
            }),
        ]);
        expect(latestPickerProps?.options.map((option) => getOptionIconSize(option.icon))).toEqual([
            20,
            20,
        ]);
    });

    // The pane names a favourite the way the Agent pane does: its saved Thinking after its name (PICKER-ACCEPT-1120).
    it('titles each favourite with its saved Thinking, as the Agent pane does', async () => {
        agentCoreById.claude = { dynamicProbe: 'static-only' };
        preflightModelsByTargetKey['agent:happier.agent.claude/claude'] = {
            modelOptions: [
                { value: 'claude-opus-4-6', label: 'Opus 4.6', description: 'Claude model.' },
                { value: 'claude-sonnet-4-6', label: 'Sonnet 4.6', description: 'Claude model.' },
            ],
            preflightModels: null,
        };
        const { NewSessionFavoriteModelsDetail } = await import('./NewSessionFavoriteModelsDetail');
        await renderScreen(<NewSessionFavoriteModelsDetail
            favoriteModelSelections={[
                favoriteModel('agent:happier.agent.claude/claude', 'claude-opus-4-6', { catalogAgentId: 'claude', builtInAgentId: 'claude',
                    backendLabel: 'Claude', modelLabel: 'Opus 4.6', reasoningEffort: 'high' }),
                favoriteModel('agent:happier.agent.claude/claude', 'claude-sonnet-4-6', { catalogAgentId: 'claude', builtInAgentId: 'claude',
                    backendLabel: 'Claude', modelLabel: 'Sonnet 4.6' }),
            ]}
            resolvedBackendEntries={[createBuiltInEntry('claude', 'Claude')]}
            selectedBackendTargetKey="agent:happier.agent.claude/claude"
            selectedModelId="claude-sonnet-4-6"
            selectedMachineId="machine-1"
            capabilityServerId="server-1"
            projectionCurrent
            cwd="/repo"
            settings={settings}
            refreshProbe={{ phase: 'idle', onRefresh: vi.fn() }}
            onSelectFavoriteModel={vi.fn()}
            onToggleFavoriteModel={vi.fn()}
            onRemoveFavoriteModelSelection={vi.fn()}
        />);
        expect(optionPickerOverlayProps.at(-1)?.options.map((option) => ({
            label: option.label,
            labelSuffix: option.labelSuffix,
        }))).toEqual([
            { label: 'Opus 4.6', labelSuffix: 'High' },
            { label: 'Sonnet 4.6', labelSuffix: undefined },
        ]);
    });

    it('surfaces projection-wide Provider errors alongside per-connection failures', async () => {
        providerErrorsByTargetKey['agent:happier.agent.codex/codex'] = createProviderErrorV1('provider_machine_unavailable', {
            machineId: 'machine-1',
        });
        const { NewSessionFavoriteModelsDetail } = await import('./NewSessionFavoriteModelsDetail');
        await renderScreen(<NewSessionFavoriteModelsDetail
            favoriteModelSelections={[FavoriteModelSelectionV1Schema.parse({
                selection: {
                    v: 1,
                    updatedAt: 1,
                    ref: {
                        agentTargetKey: 'agent:happier.agent.codex/codex',
                        providerConnectionId: 'pc_secret',
                        modelId: 'gpt-5.5',
                    },
                },
                catalogAgentId: 'codex', builtInAgentId: 'codex', backendLabel: 'Codex', modelLabel: 'GPT 5.5',
            })]}
            resolvedBackendEntries={[createBuiltInEntry('codex', 'Codex')]}
            selectedBackendTargetKey="agent:happier.agent.codex/codex"
            selectedModelId="gpt-5.5"
            selectedMachineId="machine-1"
            capabilityServerId="server-1"
            projectionCurrent
            settings={settings}
            onSelectFavoriteModel={vi.fn()}
            onToggleFavoriteModel={vi.fn()}
        />);

        const summary = optionPickerOverlayProps.at(-1)?.summary;
        const summaryScreen = await renderScreen(<>{summary}</>);
        expect(summaryScreen.findAllByType(ProviderErrorItems.type).map((item) => item.props.error.code))
            .toEqual(['provider_machine_unavailable']);
    });

    it('surfaces every Provider projection failure for favorite backends', async () => {
        providerFailuresByTargetKey['agent:happier.agent.codex/codex'] = [
            {
                connectionId: 'pc_secret',
                error: createProviderErrorV1('provider_secret_missing', {
                    machineId: 'machine-1', connectionId: 'pc_secret',
                }),
            },
            {
                connectionId: 'pc_endpoint',
                error: createProviderErrorV1('provider_endpoint_unavailable', {
                    machineId: 'machine-1', connectionId: 'pc_endpoint',
                }),
            },
        ];
        const { NewSessionFavoriteModelsDetail } = await import('./NewSessionFavoriteModelsDetail');
        await renderScreen(<NewSessionFavoriteModelsDetail
            favoriteModelSelections={[FavoriteModelSelectionV1Schema.parse({
                selection: {
                    v: 1,
                    updatedAt: 1,
                    ref: {
                        agentTargetKey: 'agent:happier.agent.codex/codex',
                        providerConnectionId: 'pc_secret',
                        modelId: 'gpt-5.5',
                    },
                },
                catalogAgentId: 'codex', builtInAgentId: 'codex', backendLabel: 'Codex', modelLabel: 'GPT 5.5',
            })]}
            resolvedBackendEntries={[createBuiltInEntry('codex', 'Codex')]}
            selectedBackendTargetKey="agent:happier.agent.codex/codex"
            selectedModelId="gpt-5.5"
            selectedMachineId="machine-1"
            capabilityServerId="server-1"
            projectionCurrent
            settings={settings}
            onSelectFavoriteModel={vi.fn()}
            onToggleFavoriteModel={vi.fn()}
        />);

        const summary = optionPickerOverlayProps.at(-1)?.summary;
        const summaryScreen = await renderScreen(<>{summary}</>);
        expect(summaryScreen.findAllByType(ProviderErrorItems.type).map((item) => item.props.error.code))
            .toEqual(['provider_secret_missing', 'provider_endpoint_unavailable']);
    });

    it('keeps the real favorite picker root scope stable across non-structural parent rerenders', async () => {
        renderActualOptionPickerOverlay = true;
        preflightModelsByTargetKey['agent:happier.agent.codex/codex'] = {
            modelOptions: [],
            preflightModels: {
                availableModels: [{ id: 'gpt-5.5', name: 'GPT 5.5' }],
                supportsFreeform: false,
            },
        };
        const favorite = favoriteModel('agent:happier.agent.codex/codex', 'gpt-5.5', {
            catalogAgentId: 'codex',
            builtInAgentId: 'codex',
            backendLabel: 'Codex',
            modelLabel: 'GPT 5.5',
        });
        const favoriteModelSelections = [favorite];
        const resolvedBackendEntries = [createBuiltInEntry('codex', 'Codex')];
        const onSelectFavoriteModel = vi.fn();
        const onToggleFavoriteModel = vi.fn();
        const onRemoveFavoriteModelSelection = vi.fn();
        const { NewSessionFavoriteModelsDetail } = await import('./NewSessionFavoriteModelsDetail');
        const renderDetail = () => (
            <NewSessionFavoriteModelsDetail
                favoriteModelSelections={favoriteModelSelections}
                resolvedBackendEntries={resolvedBackendEntries}
                selectedBackendTargetKey="agent:happier.agent.codex/codex"
                selectedModelId="gpt-5.5"
                selectedMachineId="machine-1"
                capabilityServerId="server-1"
                projectionCurrent
                cwd="/repo"
                settings={settings}
                onSelectFavoriteModel={onSelectFavoriteModel}
                onToggleFavoriteModel={onToggleFavoriteModel}
                onRemoveFavoriteModelSelection={onRemoveFavoriteModelSelection}
            />
        );
        const screen = await renderScreen(renderDetail());
        const rootStepBefore = screen.findByType(SelectionList).props.rootStep;

        await screen.update(renderDetail());

        expect(screen.findByType(SelectionList).props.rootStep).toBe(rootStepBefore);
    });

    it.each([
        [undefined, {}],
        ['high', { reasoning_effort: 'high' }],
        ['unsupported', {}],
    ] as const)('selects an exact Provider favorite with saved effort %s when supported', async (reasoningEffort, expectedOverrides) => {
        const machine = await prepareFavoriteMachine();
        await machine.load();
        const agentTargetKey = buildBackendTargetKeyV2({ kind: 'backend', backendId: 'codex', sourceKind: 'built_in' });
        const providerFavorite = FavoriteModelSelectionV1Schema.parse({
            selection: {
                v: 1, updatedAt: 1,
                ref: { agentTargetKey, providerConnectionId: 'pc_work', modelId: 'shared-model' },
            },
            modelLabel: 'Provider shared model', backendLabel: 'Codex', catalogAgentId: 'codex', builtInAgentId: 'codex',
            reasoningEffort,
        });
        const providerRef = providerFavorite.selection.ref;
        if (!('providerConnectionId' in providerRef) || !providerRef.providerConnectionId) {
            throw new Error('Expected a Provider connection favorite');
        }
        providerGroupsByTargetKey[agentTargetKey] = [{
            connectionId: providerRef.providerConnectionId,
            providerName: 'Gateway', connectionName: 'Work', connectionRole: 'named', connectionDisplayNameMode: 'custom',
            connectionRevision: 1, authorization: { authorized: true }, manualModelPolicy: 'allowed', supportsFreeformModelIds: true,
            suppressedConnectedServiceIds: [], modelLoadAction: 'descriptor_absent',
            rows: [{
                ref: providerRef,
                descriptor: { id: 'shared-model', name: 'Provider shared model', description: 'From Work', modelOptions: [{
                    id: 'reasoning_effort', name: 'Thinking', type: 'select', currentValue: 'low',
                    options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
                }] },
                sources: { manual: false, static: true, probe: false }, confidence: 'verified_static',
                compatibility: { result: { status: 'verified' }, compatibilityFingerprint: 'compatibility:v1:work', confirmed: true },
                endpointHealth: 'available', catalog: { stale: false }, loadState: 'unknown', visibility: 'visible',
            }],
        }];
        const onSelectFavoriteModel = vi.fn();
        const codexEntry = { ...createBuiltInEntry('codex', 'Codex'), backendTargetKey: agentTargetKey };
        const { NewSessionFavoriteModelsDetail } = await import('./NewSessionFavoriteModelsDetail');

        await renderScreen(<NewSessionFavoriteModelsDetail
            favoriteModelSelections={[providerFavorite]}
            resolvedBackendEntries={[codexEntry]}
            selectedBackendTargetKey={agentTargetKey}
            selectedModelId="default"
            selectedMachineId="machine-1"
            capabilityServerId={machine.serverId}
            projectionCurrent
            settings={settings}
            onSelectFavoriteModel={onSelectFavoriteModel}
            onToggleFavoriteModel={vi.fn()}
        />);

        const picker = optionPickerOverlayProps.at(-1);
        const exactValue = favoriteOptionValue(agentTargetKey, 'shared-model', 'pc_work');
        expect(picker?.options).toEqual(expect.arrayContaining([expect.objectContaining({
            value: exactValue,
            label: 'Provider shared model',
        })]));
        picker?.onSelect?.(exactValue);
        expect(onSelectFavoriteModel).toHaveBeenCalledWith(
            codexEntry,
            expect.objectContaining({ ref: providerFavorite.selection.ref }),
            expectedOverrides,
        );
    });

    it('keeps the canonical disabled presentation for a favorite the projection refuses', async () => {
        const machine = await prepareFavoriteMachine();
        await machine.load();
        const agentTargetKey = buildBackendTargetKeyV2({ kind: 'backend', backendId: 'codex', sourceKind: 'built_in' });
        const providerFavorite = FavoriteModelSelectionV1Schema.parse({
            selection: {
                v: 1, updatedAt: 1,
                ref: { agentTargetKey, providerConnectionId: 'pc_work', modelId: 'blocked-model' },
            },
            modelLabel: 'Blocked model', backendLabel: 'Codex', catalogAgentId: 'codex', builtInAgentId: 'codex',
        });
        const providerRef = providerFavorite.selection.ref;
        if (!('providerConnectionId' in providerRef) || !providerRef.providerConnectionId) {
            throw new Error('Expected a Provider connection favorite');
        }
        providerGroupsByTargetKey[agentTargetKey] = [{
            connectionId: providerRef.providerConnectionId,
            providerName: 'Gateway', connectionName: 'Work', connectionRole: 'named', connectionDisplayNameMode: 'custom',
            connectionRevision: 1, authorization: { authorized: true }, manualModelPolicy: 'allowed', supportsFreeformModelIds: true,
            suppressedConnectedServiceIds: [], modelLoadAction: 'descriptor_absent',
            rows: [{
                ref: providerRef,
                descriptor: { id: 'blocked-model', name: 'Blocked model', description: 'From Work' },
                sources: { manual: false, static: true, probe: false }, confidence: 'verified_static',
                compatibility: {
                    result: { status: 'incompatible', reasons: [] },
                    compatibilityFingerprint: 'compatibility:v1:blocked',
                    confirmed: false,
                },
                endpointHealth: 'available', catalog: { stale: false }, loadState: 'unknown', visibility: 'visible',
            }],
        }];
        const onSelectFavoriteModel = vi.fn();
        const { NewSessionFavoriteModelsDetail } = await import('./NewSessionFavoriteModelsDetail');

        await renderScreen(<NewSessionFavoriteModelsDetail
            favoriteModelSelections={[providerFavorite]}
            resolvedBackendEntries={[{ ...createBuiltInEntry('codex', 'Codex'), backendTargetKey: agentTargetKey }]}
            selectedBackendTargetKey={agentTargetKey}
            selectedModelId="default"
            selectedMachineId="machine-1"
            capabilityServerId={machine.serverId}
            projectionCurrent
            settings={settings}
            onSelectFavoriteModel={onSelectFavoriteModel}
            onToggleFavoriteModel={vi.fn()}
        />);

        const picker = optionPickerOverlayProps.at(-1);
        const exactValue = favoriteOptionValue(agentTargetKey, 'blocked-model', 'pc_work');
        const blocked = picker?.options.find((option) => option.value === exactValue);
        // The projection already decided this row is unselectable and why; the
        // favorites pane must show that decision rather than an enabled-looking
        // row whose press silently does nothing.
        expect(blocked?.disabled).toBe(true);
        expect(blocked?.description).toContain('settingsProviders.compatibility.incompatible');
        picker?.onSelect?.(exactValue);
        expect(onSelectFavoriteModel).not.toHaveBeenCalled();
    });

    it('shows in full what choosing a favorite Team model means', async () => {
        const machine = await prepareFavoriteMachine();
        await machine.load();
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const ref = { teamId: 'team-1', resourceId: 'resource-1', expectedResourceRevision: 7,
            deliveryMode: 'brokered' as const, agentTargetKey, modelId: 'team-model' };
        const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
            id: ref.resourceId, teamId: ref.teamId, displayName: teamCredentialDisplayNameFixture('Team model'), resourceRevision: 7,
            readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
            directMaterialState: 'never_delivered', sessionUsePolicy: 'team_visibility_required', connectedServiceSelections: [],
            sourcePresentation: { kind: 'provider', provider: { identity: { pluginId: 'happier.provider.openai', localId: 'openai' }, definitionRevision: 1 } },
            providerModels: [{ selection: { kind: 'team_credential_provider_model', ...ref }, descriptor: { id: ref.modelId, name: 'Team model' },
                application: { agentTargetKey, implementationIdentity: { pluginId: 'happier.provider.openai', localId: 'openai' },
                    endpointTemplateId: 'responses', protocol: 'openai-responses' },
                sourceRevision: 'source-1', availability: 'available' }],
        });
        const { NewSessionFavoriteModelsDetail } = await import('./NewSessionFavoriteModelsDetail');
        await renderScreen(<NewSessionFavoriteModelsDetail
            favoriteModelSelections={[FavoriteModelSelectionV1Schema.parse({
                selection: { v: 2, updatedAt: 1, ref: { source: 'team_resource', ...ref } }, modelLabel: 'Team model',
                backendLabel: 'Codex', catalogAgentId: 'codex', builtInAgentId: 'codex' })]}
            resolvedBackendEntries={[{ ...createBuiltInEntry('codex', 'Codex'), backendTargetKey: agentTargetKey }]}
            selectedBackendTargetKey={agentTargetKey}
            selectedModelId="default"
            selectedMachineId="machine-1"
            capabilityServerId={machine.serverId}
            projectionCurrent
            settings={settings}
            teamModels={{ teamCredentialResources: [resource], onSelectTeamCredentialModel: vi.fn(), onSelectOtherModel: vi.fn() }}
            onSelectFavoriteModel={vi.fn()}
            onToggleFavoriteModel={vi.fn()}
        />);
        await vi.waitFor(() => expect(optionPickerOverlayProps.at(-1)?.options[0]).toMatchObject({
            disabled: false, descriptionLines: 0,
            description: expect.stringContaining('teams.credentials.usePolicy.visibilityNote'),
        }));
    });

    it('keeps duplicate Provider favorite names collision-safe for assistive technology', async () => {
        const machine = await prepareFavoriteMachine();
        await machine.load();
        const agentTargetKey = buildBackendTargetKeyV2({ kind: 'backend', backendId: 'codex', sourceKind: 'built_in' });
        const favorites = ['pc_gateway_a', 'pc_gateway_b'].map((connectionId) => (
            FavoriteModelSelectionV1Schema.parse({
                selection: {
                    v: 1,
                    updatedAt: 1,
                    ref: {
                        agentTargetKey,
                        providerConnectionId: connectionId,
                        modelId: 'shared-model',
                    },
                },
                modelLabel: 'Shared model',
                backendLabel: 'Codex',
                catalogAgentId: 'codex',
                builtInAgentId: 'codex',
            })
        ));
        providerGroupsByTargetKey[agentTargetKey] = getV1FavoriteModelRefs(favorites).map((ref, index) => ({
            connectionId: ref.providerConnectionId,
            providerName: `Gateway ${index === 0 ? 'A' : 'B'}`,
            connectionName: 'Work',
            connectionRole: 'named',
            connectionDisplayNameMode: 'custom',
            connectionRevision: 1,
            authorization: { authorized: true },
            manualModelPolicy: 'allowed',
            supportsFreeformModelIds: true,
            suppressedConnectedServiceIds: [],
            modelLoadAction: 'descriptor_absent',
            rows: [{
                ref,
                descriptor: { id: 'shared-model', name: 'Shared model' },
                sources: { manual: false, static: true, probe: false },
                confidence: 'verified_static',
                compatibility: {
                    result: { status: 'verified' },
                    compatibilityFingerprint: `compatibility:v1:${index}`,
                    confirmed: true,
                },
                endpointHealth: 'available',
                catalog: { stale: false },
                loadState: 'unknown',
                visibility: 'visible',
            }],
        }));
        const { NewSessionFavoriteModelsDetail } = await import('./NewSessionFavoriteModelsDetail');

        await renderScreen(<NewSessionFavoriteModelsDetail
            favoriteModelSelections={favorites}
            resolvedBackendEntries={[{ ...createBuiltInEntry('codex', 'Codex'), backendTargetKey: agentTargetKey }]}
            selectedBackendTargetKey={agentTargetKey}
            selectedModelId="default"
            selectedMachineId="machine-1"
            capabilityServerId={machine.serverId}
            projectionCurrent
            settings={settings}
            onSelectFavoriteModel={vi.fn()}
            onToggleFavoriteModel={vi.fn()}
        />);

        expect(optionPickerOverlayProps.at(-1)?.options.map((option) => option.accessibilityLabel)).toEqual([
            'Gateway A · Work, Shared model',
            'Gateway B · Work, Shared model',
        ]);
    });

    it('keeps deleted same-model Provider favorites collision-safe from persisted display snapshots', async () => {
        const favorites = ['Work', 'Personal'].map((connectionName, index) => (
            FavoriteModelSelectionV1Schema.parse({
                selection: {
                    v: 1,
                    updatedAt: 1,
                    ref: {
                        agentTargetKey: 'agent:happier.agent.codex/codex',
                        providerConnectionId: `pc_deleted_${index}`,
                        modelId: 'shared-model',
                    },
                },
                modelLabel: 'Shared model',
                backendLabel: 'Codex',
                catalogAgentId: 'codex',
                builtInAgentId: 'codex',
                providerDisplaySnapshot: {
                    providerName: 'Gateway',
                    connectionName,
                    connectionRole: 'named',
                    connectionDisplayNameMode: 'custom',
                },
            })
        ));
        const { NewSessionFavoriteModelsDetail } = await import('./NewSessionFavoriteModelsDetail');

        await renderScreen(<NewSessionFavoriteModelsDetail
            favoriteModelSelections={favorites}
            resolvedBackendEntries={[createBuiltInEntry('codex', 'Codex')]}
            selectedBackendTargetKey="agent:happier.agent.codex/codex"
            selectedModelId="default"
            selectedMachineId="machine-1"
            capabilityServerId="server-1"
            projectionCurrent
            settings={settings}
            onSelectFavoriteModel={vi.fn()}
            onToggleFavoriteModel={vi.fn()}
            onRemoveFavoriteModelSelection={vi.fn()}
        />);

        expect(optionPickerOverlayProps.at(-1)?.options.map((option) => ({
            label: option.label,
            description: option.description,
            accessibilityLabel: option.accessibilityLabel,
        }))).toEqual([
            {
                label: 'Shared model',
                description: 'Gateway · Work',
                accessibilityLabel: 'Gateway, Work, Shared model',
            },
            {
                label: 'Shared model',
                description: 'Gateway · Personal',
                accessibilityLabel: 'Gateway, Personal, Shared model',
            },
        ]);
    });

    it('applies hidden native model policy when Providers are enabled', async () => {
        providersFeatureEnabled = true;
        const favorite = favoriteModel('agent:happier.agent.codex/codex', 'hidden-native', {
            modelLabel: 'Hidden native', backendLabel: 'Codex', catalogAgentId: 'codex', builtInAgentId: 'codex',
        });
        preflightModelsByTargetKey['agent:happier.agent.codex/codex'] = {
            modelOptions: [{ value: 'hidden-native', label: 'Hidden native', description: '' }],
            preflightModels: { availableModels: [{ id: 'hidden-native', name: 'Hidden native' }], supportsFreeform: false },
        };
        const visibilityKey = serializeModelVisibilityRefV1({
            scope: 'agent', agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'hidden-native',
        });
        const scope = await account.restore({
            machines: [],
            catalog: ProviderConnectionsCatalogV1Schema.parse({
                ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
                modelVisibilityByRef: { [visibilityKey]: 'hidden' },
            }),
        });
        const { refreshProviderCatalog } = await import('@/sync/engine/settings/providerCatalogEngine');
        await refreshProviderCatalog(scope);
        const onSelectFavoriteModel = vi.fn();
        const { NewSessionFavoriteModelsDetail } = await import('./NewSessionFavoriteModelsDetail');

        await renderScreen(<NewSessionFavoriteModelsDetail
            favoriteModelSelections={[favorite]}
            resolvedBackendEntries={[createBuiltInEntry('codex', 'Codex')]}
            selectedBackendTargetKey="agent:happier.agent.codex/codex"
            selectedModelId="default"
            selectedMachineId="machine-1"
            capabilityServerId={scope.serverId}
            projectionCurrent
            settings={settings}
            onSelectFavoriteModel={onSelectFavoriteModel}
            onToggleFavoriteModel={vi.fn()}
            onRemoveFavoriteModelSelection={vi.fn()}
        />);

        const picker = optionPickerOverlayProps.at(-1);
        const value = favoriteOptionValue('agent:happier.agent.codex/codex', 'hidden-native');
        expect(picker?.options).toEqual(expect.arrayContaining([expect.objectContaining({ value })]));
        picker?.onSelect?.(value);
        expect(onSelectFavoriteModel).not.toHaveBeenCalled();
    });

    it('keeps native favorites available and disables Provider projection when Providers are unavailable', async () => {
        providersFeatureEnabled = false;
        retainStaleProviderProjectionDataWhenDisabled = true;
        const favorite = favoriteModel('agent:happier.agent.codex/codex', 'hidden-native', {
            modelLabel: 'Hidden native', backendLabel: 'Codex', catalogAgentId: 'codex', builtInAgentId: 'codex',
        });
        const providerFavorite = FavoriteModelSelectionV1Schema.parse({
            selection: {
                v: 1,
                updatedAt: 1,
                ref: {
                    agentTargetKey: 'agent:happier.agent.codex/codex',
                    providerConnectionId: 'pc_stale',
                    modelId: 'stale-provider-model',
                },
            },
            modelLabel: 'Stale Provider model',
            backendLabel: 'Codex',
            catalogAgentId: 'codex',
            builtInAgentId: 'codex',
        });
        const providerRef = providerFavorite.selection.ref;
        if (!('providerConnectionId' in providerRef) || !providerRef.providerConnectionId) {
            throw new Error('Expected a Provider connection favorite');
        }
        providerGroupsByTargetKey['agent:happier.agent.codex/codex'] = [{
            connectionId: providerRef.providerConnectionId,
            providerName: 'Gateway',
            connectionName: 'Stale cache',
            connectionRole: 'named',
            connectionDisplayNameMode: 'custom',
            connectionRevision: 1,
            authorization: { authorized: true },
            manualModelPolicy: 'allowed',
            supportsFreeformModelIds: true,
            suppressedConnectedServiceIds: [],
            modelLoadAction: 'descriptor_absent',
            rows: [{
                ref: providerRef,
                descriptor: { id: 'stale-provider-model', name: 'Stale Provider model' },
                sources: { manual: false, static: true, probe: false },
                confidence: 'verified_static',
                compatibility: {
                    result: { status: 'verified' },
                    compatibilityFingerprint: 'compatibility:v1:stale',
                    confirmed: true,
                },
                endpointHealth: 'available',
                catalog: { stale: false },
                loadState: 'unknown',
                visibility: 'visible',
            }],
        }];
        preflightModelsByTargetKey['agent:happier.agent.codex/codex'] = {
            modelOptions: [{ value: 'hidden-native', label: 'Hidden native', description: '' }],
            preflightModels: { availableModels: [{ id: 'hidden-native', name: 'Hidden native' }], supportsFreeform: false },
        };
        const visibilityKey = serializeModelVisibilityRefV1({
            scope: 'agent', agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'hidden-native',
        });
        const hiddenSettings = settingsParse({
            providerSettingsV1: {
                ...DEFAULT_PROVIDER_SETTINGS_V1,
                modelVisibilityByRef: { [visibilityKey]: 'hidden' },
            },
        });
        const onSelectFavoriteModel = vi.fn();
        const { NewSessionFavoriteModelsDetail } = await import('./NewSessionFavoriteModelsDetail');

        await renderScreen(<NewSessionFavoriteModelsDetail
            favoriteModelSelections={[favorite, providerFavorite]}
            resolvedBackendEntries={[createBuiltInEntry('codex', 'Codex')]}
            selectedBackendTargetKey="agent:happier.agent.codex/codex"
            selectedModelId="default"
            selectedMachineId="machine-1"
            capabilityServerId="server-1"
            projectionCurrent
            settings={hiddenSettings}
            onSelectFavoriteModel={onSelectFavoriteModel}
            onToggleFavoriteModel={vi.fn()}
            onRemoveFavoriteModelSelection={vi.fn()}
        />);

        expect(providerProjectionInputs.length).toBeGreaterThan(0);
        expect(providerProjectionInputs.every((input) => (
            input.enabled === false && input.agentTargetKey === 'agent:happier.agent.codex/codex'
        ))).toBe(true);
        const picker = optionPickerOverlayProps.at(-1);
        const value = favoriteOptionValue('agent:happier.agent.codex/codex', 'hidden-native');
        picker?.onSelect?.(value);
        expect(onSelectFavoriteModel).toHaveBeenCalledWith(
            expect.objectContaining({ backendTargetKey: 'agent:happier.agent.codex/codex' }),
            expectedNativeSelection('agent:happier.agent.codex/codex', 'hidden-native'),
            {},
        );
        onSelectFavoriteModel.mockClear();
        picker?.onSelect?.(favoriteOptionValue('agent:happier.agent.codex/codex', 'stale-provider-model', 'pc_stale'));
        expect(onSelectFavoriteModel).not.toHaveBeenCalled();
    });

    it('updates favorite selectability when availability changes without changing rendered option text', async () => {
        const onSelectFavoriteModel = vi.fn();
        preflightModelsByTargetKey['agent:happier.agent.codex/codex'] = {
            modelOptions: [],
            preflightModels: {
                availableModels: [],
                supportsFreeform: false,
            },
        };
        const codexEntry = createBuiltInEntry('codex', 'Codex');
        const favorite = favoriteModel('agent:happier.agent.codex/codex', 'gpt-5.5', {
            catalogAgentId: 'codex',
            builtInAgentId: 'codex',
            backendLabel: 'Codex',
            modelLabel: 'GPT 5.5',
        });
        const { NewSessionFavoriteModelsDetail } = await import('./NewSessionFavoriteModelsDetail');

        const screen = await renderScreen(<NewSessionFavoriteModelsDetail
            favoriteModelSelections={[favorite]}
            resolvedBackendEntries={[codexEntry]}
            selectedBackendTargetKey="agent:happier.agent.claude/claude"
            selectedModelId="claude-opus-4-7"
            selectedMachineId="machine-1"
            capabilityServerId="server-1"
            projectionCurrent
            cwd="/repo"
            settings={settings}
            onSelectFavoriteModel={onSelectFavoriteModel}
            onToggleFavoriteModel={vi.fn()}
            onRemoveFavoriteModelSelection={vi.fn()}
        />);

        const stalePickerProps = optionPickerOverlayProps.at(-1);
        stalePickerProps?.onSelect?.(favoriteOptionValue('agent:happier.agent.codex/codex', 'gpt-5.5'));
        expect(onSelectFavoriteModel).not.toHaveBeenCalled();

        preflightModelsByTargetKey['agent:happier.agent.codex/codex'] = {
            modelOptions: [
                { value: 'gpt-5.5', label: 'GPT 5.5', description: 'Catalog model.' },
            ],
            preflightModels: {
                availableModels: [{ id: 'gpt-5.5', name: 'GPT 5.5', description: 'Catalog model.' }],
                supportsFreeform: false,
            },
        };

        await screen.update(<NewSessionFavoriteModelsDetail
            favoriteModelSelections={[favorite]}
            resolvedBackendEntries={[codexEntry]}
            selectedBackendTargetKey="agent:happier.agent.claude/claude"
            selectedModelId="claude-opus-4-7"
            selectedMachineId="machine-1"
            capabilityServerId="server-1"
            projectionCurrent
            cwd="/repo"
            settings={settings}
            onSelectFavoriteModel={onSelectFavoriteModel}
            onToggleFavoriteModel={vi.fn()}
            onRemoveFavoriteModelSelection={vi.fn()}
        />);

        const availablePickerProps = optionPickerOverlayProps.at(-1);
        availablePickerProps?.onSelect?.(favoriteOptionValue('agent:happier.agent.codex/codex', 'gpt-5.5'));

        expect(onSelectFavoriteModel).toHaveBeenCalledWith(codexEntry, expectedNativeSelection('agent:happier.agent.codex/codex', 'gpt-5.5'), {});
    });

    it('selects favorite from merged model options when preflight omits it', async () => {
        const onSelectFavoriteModel = vi.fn();
        preflightModelsByTargetKey['agent:happier.agent.codex/codex'] = {
            modelOptions: [
                { value: 'gpt-5.4', label: 'GPT 5.4', description: 'Preflight model.' },
                { value: 'gpt-5.5', label: 'GPT 5.5', description: 'Merged catalog model.' },
            ],
            preflightModels: {
                availableModels: [{ id: 'gpt-5.4', name: 'GPT 5.4', description: 'Preflight model.' }],
                supportsFreeform: false,
            },
        };
        const codexEntry = createBuiltInEntry('codex', 'Codex');
        const { NewSessionFavoriteModelsDetail } = await import('./NewSessionFavoriteModelsDetail');

        await renderScreen(<NewSessionFavoriteModelsDetail
            favoriteModelSelections={[
                favoriteModel('agent:happier.agent.codex/codex', 'gpt-5.5', {
                    catalogAgentId: 'codex',
                    builtInAgentId: 'codex',
                    backendLabel: 'Codex',
                    modelLabel: 'GPT 5.5',
                }),
            ]}
            resolvedBackendEntries={[codexEntry]}
            selectedBackendTargetKey="agent:happier.agent.codex/codex"
            selectedModelId="default"
            selectedMachineId="machine-1"
            capabilityServerId="server-1"
            projectionCurrent
            cwd="/repo"
            settings={settings}
            onSelectFavoriteModel={onSelectFavoriteModel}
            onToggleFavoriteModel={vi.fn()}
            onRemoveFavoriteModelSelection={vi.fn()}
        />);

        const latestPickerProps = optionPickerOverlayProps.at(-1);
        latestPickerProps?.onSelect?.(favoriteOptionValue('agent:happier.agent.codex/codex', 'gpt-5.5'));

        expect(onSelectFavoriteModel).toHaveBeenCalledWith(codexEntry, expectedNativeSelection('agent:happier.agent.codex/codex', 'gpt-5.5'), {});
    });

    it('selects dynamic favorite while model availability is loading', async () => {
        const onSelectFavoriteModel = vi.fn();
        preflightModelsByTargetKey['agent:happier.agent.codex/codex'] = {
            modelOptions: [],
            preflightModels: {
                availableModels: [],
                supportsFreeform: false,
            },
            probePhase: 'loading',
            retainedModelName: (id) => id === 'gpt-6.2-sol' ? 'GPT-6.2-Sol' : null,
        };
        const codexEntry = createBuiltInEntry('codex', 'Codex');
        const { NewSessionFavoriteModelsDetail } = await import('./NewSessionFavoriteModelsDetail');

        await renderScreen(<NewSessionFavoriteModelsDetail
            favoriteModelSelections={[
                favoriteModel('agent:happier.agent.codex/codex', 'gpt-6.2-sol', {
                    catalogAgentId: 'codex',
                    builtInAgentId: 'codex',
                    backendLabel: 'Codex',
                    modelLabel: 'gpt-6.2-sol',
                }),
            ]}
            resolvedBackendEntries={[codexEntry]}
            selectedBackendTargetKey="agent:happier.agent.codex/codex"
            selectedModelId="default"
            selectedMachineId="machine-1"
            capabilityServerId="server-1"
            projectionCurrent
            cwd="/repo"
            settings={settings}
            onSelectFavoriteModel={onSelectFavoriteModel}
            onToggleFavoriteModel={vi.fn()}
            onRemoveFavoriteModelSelection={vi.fn()}
        />);

        const latestPickerProps = optionPickerOverlayProps.at(-1);
        expect(latestPickerProps?.options).toMatchObject([{ label: 'GPT-6.2-Sol' }]);
        expect(latestPickerProps?.probe?.phase).toBe('idle');
        expect(latestPickerProps?.favoriteOptions?.shortcutSlotByKey?.get(favoriteOptionValue('agent:happier.agent.codex/codex', 'gpt-6.2-sol'))).toBe(1);
        const shortcut = latestPickerProps?.quickActionShortcuts?.find(({ shortcut }) => shortcut === 'cmd+1');
        expect(shortcut?.shortcut).toBe('cmd+1');
        if (shortcut?.shortcut === 'cmd+1') shortcut.onActivate();

        expect(onSelectFavoriteModel).toHaveBeenCalledWith(codexEntry, expectedNativeSelection('agent:happier.agent.codex/codex', 'gpt-6.2-sol'), {});
    });

    it('renders selected favorite model controls and routes control changes through the selected favorite backend', async () => {
        const onSelectFavoriteModelOptionValue = vi.fn();
        preflightModelsByTargetKey['agent:happier.agent.codex/codex'] = {
            modelOptions: [
                {
                    value: 'gpt-5.5',
                    label: 'GPT 5.5',
                    description: 'Codex model.',
                    modelOptions: [
                        {
                            id: 'reasoning_effort',
                            name: 'Thinking',
                            type: 'select',
                            currentValue: 'medium',
                            options: [
                                { value: 'medium', name: 'Medium' },
                                { value: 'high', name: 'High' },
                            ],
                        },
                    ],
                },
            ],
            preflightModels: {
                availableModels: [{
                    id: 'gpt-5.5',
                    name: 'GPT 5.5',
                    description: 'Codex model.',
                    modelOptions: [
                        {
                            id: 'reasoning_effort',
                            name: 'Thinking',
                            type: 'select',
                            currentValue: 'medium',
                            options: [
                                { value: 'medium', name: 'Medium' },
                                { value: 'high', name: 'High' },
                            ],
                        },
                    ],
                }],
                supportsFreeform: false,
            },
        };
        const codexEntry = createBuiltInEntry('codex', 'Codex');
        const { NewSessionFavoriteModelsDetail } = await import('./NewSessionFavoriteModelsDetail');

        await renderScreen(<NewSessionFavoriteModelsDetail
            favoriteModelSelections={[
                favoriteModel('agent:happier.agent.codex/codex', 'gpt-5.5', {
                    catalogAgentId: 'codex',
                    builtInAgentId: 'codex',
                    backendLabel: 'Codex',
                    modelLabel: 'GPT 5.5',
                }),
            ]}
            resolvedBackendEntries={[codexEntry]}
            selectedBackendTargetKey="agent:happier.agent.codex/codex"
            selectedModelId="gpt-5.5"
            selectedConfigOverrides={{ reasoning_effort: 'high' }}
            selectedMachineId="machine-1"
            capabilityServerId="server-1"
            projectionCurrent
            cwd="/repo"
            settings={settings}
            onSelectFavoriteModel={vi.fn()}
            onSelectFavoriteModelOptionValue={onSelectFavoriteModelOptionValue}
            onToggleFavoriteModel={vi.fn()}
            onRemoveFavoriteModelSelection={vi.fn()}
        />);

        const latestPickerProps = optionPickerOverlayProps.at(-1);

        expect(latestPickerProps?.selectedOptionControls).toEqual([
            expect.objectContaining({
                effectiveValue: 'high',
                option: expect.objectContaining({ id: 'reasoning_effort' }),
            }),
        ]);

        latestPickerProps?.onSelectOptionControlValue?.('reasoning_effort', 'medium');

        expect(onSelectFavoriteModelOptionValue).toHaveBeenCalledWith(
            codexEntry,
            expectedNativeSelection('agent:happier.agent.codex/codex', 'gpt-5.5'),
            'reasoning_effort',
            'medium',
        );
    });

    it('drops incompatible model option overrides when selecting a favorite model', async () => {
        const onSelectFavoriteModel = vi.fn();
        preflightModelsByTargetKey['agent:happier.agent.codex/codex'] = {
            modelOptions: [
                {
                    value: 'gpt-5.4',
                    label: 'GPT 5.4',
                    description: 'Previous model.',
                    modelOptions: [{
                        id: 'reasoning_effort',
                        name: 'Thinking',
                        type: 'select',
                        currentValue: 'xhigh',
                        options: [
                            { value: 'high', name: 'High' },
                            { value: 'xhigh', name: 'Extra high' },
                        ],
                    }],
                },
                {
                    value: 'gpt-5.5',
                    label: 'GPT 5.5',
                    description: 'Codex model.',
                    modelOptions: [{
                        id: 'reasoning_effort',
                        name: 'Thinking',
                        type: 'select',
                        currentValue: 'medium',
                        options: [
                            { value: 'medium', name: 'Medium' },
                            { value: 'high', name: 'High' },
                        ],
                    }],
                },
            ],
            preflightModels: {
                availableModels: [
                    { id: 'gpt-5.4', name: 'GPT 5.4', description: 'Previous model.' },
                    { id: 'gpt-5.5', name: 'GPT 5.5', description: 'Codex model.' },
                ],
                supportsFreeform: false,
            },
        };
        const codexEntry = createBuiltInEntry('codex', 'Codex');
        const { NewSessionFavoriteModelsDetail } = await import('./NewSessionFavoriteModelsDetail');

        await renderScreen(<NewSessionFavoriteModelsDetail
            favoriteModelSelections={[
                favoriteModel('agent:happier.agent.codex/codex', 'gpt-5.5', {
                    catalogAgentId: 'codex',
                    builtInAgentId: 'codex',
                    backendLabel: 'Codex',
                    modelLabel: 'GPT 5.5',
                }),
            ]}
            resolvedBackendEntries={[codexEntry]}
            selectedBackendTargetKey="agent:happier.agent.codex/codex"
            selectedModelId="gpt-5.4"
            selectedConfigOverrides={{
                reasoning_effort: 'xhigh',
                service_tier: 'fast',
            }}
            selectedMachineId="machine-1"
            capabilityServerId="server-1"
            projectionCurrent
            cwd="/repo"
            settings={settings}
            onSelectFavoriteModel={onSelectFavoriteModel}
            onToggleFavoriteModel={vi.fn()}
            onRemoveFavoriteModelSelection={vi.fn()}
        />);

        const latestPickerProps = optionPickerOverlayProps.at(-1);
        latestPickerProps?.onSelect?.(favoriteOptionValue('agent:happier.agent.codex/codex', 'gpt-5.5'));

        expect(onSelectFavoriteModel).toHaveBeenCalledWith(codexEntry, expectedNativeSelection('agent:happier.agent.codex/codex', 'gpt-5.5'), {
            service_tier: 'fast',
        });
    });

    it('renders stale favorite models with a remove affordance instead of dropping the pane', async () => {
        const onRemoveFavoriteModelSelection = vi.fn();
        const favorite = favoriteModel('agent:happier.agent.claude/claude', 'retired-model', {
            catalogAgentId: 'claude',
            builtInAgentId: 'claude',
            backendLabel: 'Claude',
            modelLabel: 'Retired model',
        });
        const { NewSessionFavoriteModelsDetail } = await import('./NewSessionFavoriteModelsDetail');

        await renderScreen(<NewSessionFavoriteModelsDetail
            favoriteModelSelections={[favorite]}
            resolvedBackendEntries={[
                createBuiltInEntry('claude', 'Claude'),
            ]}
            selectedBackendTargetKey="agent:happier.agent.claude/claude"
            selectedModelId="default"
            selectedMachineId="machine-1"
            capabilityServerId="server-1"
            projectionCurrent
            cwd="/repo"
            settings={settings}
            onSelectFavoriteModel={vi.fn()}
            onToggleFavoriteModel={vi.fn()}
            onRemoveFavoriteModelSelection={onRemoveFavoriteModelSelection}
        />);

        const latestPickerProps = optionPickerOverlayProps.at(-1);
        expect(latestPickerProps?.options.map((option) => ({
            value: option.value,
            label: option.label,
            description: option.description,
                identityAgentId: getOptionIdentityIconProps(option.icon)?.entry.agentId ?? null,
            iconSize: getOptionIconSize(option.icon),
        }))).toEqual([
            {
                value: favoriteOptionValue('agent:happier.agent.claude/claude', 'retired-model'),
                label: 'Retired model',
                description: 'Claude',
                identityAgentId: 'claude',
                iconSize: 20,
            },
        ]);
        expect(latestPickerProps?.favoriteOptions?.values.has(favoriteOptionValue('agent:happier.agent.claude/claude', 'retired-model'))).toBe(true);

        latestPickerProps?.favoriteOptions?.onToggle(latestPickerProps.options[0]);

        expect(onRemoveFavoriteModelSelection).toHaveBeenCalledWith(favorite);
    });

    it('says that a favorite saved with an account can no longer be chosen', async () => {
        const agentTargetKey = 'agent:happier.agent.claude/claude';
        const purpose = { consumer: { pluginId: 'happier.provider.vercel-ai-gateway', localId: 'vercel-ai-gateway' }, purpose: 'model-inference' };
        const favorite = FavoriteModelSelectionV1Schema.parse({
            selection: { v: 2, updatedAt: 1, ref: { source: 'connected_account', agentTargetKey, purpose,
                modelId: 'anthropic/claude-sonnet-4.6', endpointTemplateId: 'vercel-anthropic' } },
            connectedAccountBinding: { purpose, target: { kind: 'account', account: {
                service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' }, accountId: 'vercel-work',
            } } },
        });
        const { NewSessionFavoriteModelsDetail } = await import('./NewSessionFavoriteModelsDetail');

        await renderScreen(<NewSessionFavoriteModelsDetail
            favoriteModelSelections={[favorite]}
            resolvedBackendEntries={[createBuiltInEntry('claude', 'Claude')]}
            selectedBackendTargetKey={agentTargetKey}
            selectedModelId="default"
            selectedMachineId="machine-1"
            capabilityServerId="server-1"
            projectionCurrent
            cwd="/repo"
            settings={settings}
            onSelectFavoriteModel={vi.fn()}
            onToggleFavoriteModel={vi.fn()}
            onRemoveFavoriteModelSelection={vi.fn()}
        />);

        const option = optionPickerOverlayProps.at(-1)?.options.find(({ label }) => label === 'anthropic/claude-sonnet-4.6');
        expect(option?.disabled).toBe(true);
        const { en } = await import('@/text/translations/en');
        expect(option?.description).toContain('session.startFailure.modelUnavailable');
        expect(en.session.startFailure.modelUnavailable).toBeTruthy();
    });

    it('routes an extended-context favorite control through model selection instead of config overrides', async () => {
        const onSelectFavoriteModel = vi.fn();
        const onSelectFavoriteModelOptionValue = vi.fn();
        preflightModelsByTargetKey['agent:happier.agent.claude/claude'] = {
            modelOptions: [{
                value: 'claude-sonnet-4-6',
                label: 'Sonnet 4.6',
                description: 'Balanced',
                extendedContextModelId: 'claude-sonnet-4-6[1m]',
            }],
            preflightModels: null,
        };
        const claudeEntry = createBuiltInEntry('claude', 'Claude');
        const { NewSessionFavoriteModelsDetail } = await import('./NewSessionFavoriteModelsDetail');

        await renderScreen(<NewSessionFavoriteModelsDetail
            favoriteModelSelections={[favoriteModel('agent:happier.agent.claude/claude', 'claude-sonnet-4-6')]}
            resolvedBackendEntries={[claudeEntry]}
            selectedBackendTargetKey="agent:happier.agent.claude/claude"
            selectedModelId="claude-sonnet-4-6"
            selectedConfigOverrides={{ reasoning_effort: 'high' }}
            selectedMachineId="machine-1"
            capabilityServerId="server-1"
            projectionCurrent
            settings={settings}
            onSelectFavoriteModel={onSelectFavoriteModel}
            onSelectFavoriteModelOptionValue={onSelectFavoriteModelOptionValue}
            onToggleFavoriteModel={vi.fn()}
        />);

        const latestPickerProps = optionPickerOverlayProps.at(-1);
        expect(latestPickerProps?.selectedOptionControls?.find(
            (control) => control.option.id === 'extended_context_model',
        )?.effectiveValue).toBe('false');
        latestPickerProps?.onSelectOptionControlValue?.('extended_context_model', 'true');

        expect(onSelectFavoriteModel).toHaveBeenCalledWith(
            claudeEntry,
            expectedNativeSelection('agent:happier.agent.claude/claude', 'claude-sonnet-4-6[1m]'),
            { reasoning_effort: 'high' },
        );
        expect(onSelectFavoriteModelOptionValue).not.toHaveBeenCalled();
    });

    it.each([
        { agentId: 'opencode', modelId: 'gpt-5.4', placeRefusal: 'Local folder required', subtitle: 'machineAgents.cannotRunHere' },
        { agentId: 'gemini', modelId: 'gemini-2.5-pro', placeRefusal: null, subtitle: 'profiles.machineLogin.status.notLoggedIn' },
    ] as const)('shows the same refusal for a favorite and its $agentId Agent', async ({ agentId, modelId, placeRefusal, subtitle }) => {
        const { buildNewSessionAgentPickerOptions } = await import('../hooks/screenModel/buildNewSessionAgentPickerOptions');
        const agent = createBuiltInEntry(agentId, agentId);
        const codex = createBuiltInEntry('codex', 'Codex');
        const key = agent.backendTargetKey;
        preflightModelsByTargetKey[key] = {
            modelOptions: [{ value: modelId, label: 'Sonnet', description: 'Balanced' }],
            preflightModels: null,
        };
        const selection = { v: 1 as const, updatedAt: 1, ref: { agentTargetKey: key, providerConnectionId: null, modelId } };
        const onSelectFavoriteModel = vi.fn();
        const { agentPickerOptions } = buildNewSessionAgentPickerOptions({
            resolvedBackendEntries: [agent, codex], selectedProfileId: null, profileMap: new Map(),
            getCompatibleProfileBackendEntries: () => [],
            isBackendEntrySelectable: entry => entry.backendTargetKey !== key || placeRefusal !== null,
            getBackendEntryPlaceRefusal: entry => entry.backendTargetKey === key ? placeRefusal : null,
            getBackendEntryUnavailabilityReason: entry => entry.backendTargetKey === key && placeRefusal === null ? 'logged-out:gemini' : null,
            getEngineSelectionForTargetKey: () => ({ modelId: 'default', sessionModeId: null, configOverrides: {} }),
            selectBackendTarget: vi.fn(), selectEngineSelection: vi.fn(),
            selectedMachineId: 'machine-1', capabilityServerId: 'server-1', projectionCurrent: true, selectedPath: '/repo',
            selectedBackendTargetKey: key, selectedModelId: 'default',
            favoriteModelSelections: [FavoriteModelSelectionV1Schema.parse({ selection })],
            onSelectFavoriteModel, onToggleFavoriteModel: vi.fn(),
        });
        const ordinary = agentPickerOptions?.find(option => option.id === key);
        const favorites = agentPickerOptions?.find(option => option.id === 'favorite-models');
        await renderScreen(<>{favorites?.renderDetailContent?.({ onRequestClose: vi.fn() })}</>);
        const picker = optionPickerOverlayProps.at(-1);
        const value = favoriteOptionValue(key, modelId);
        expect(ordinary).toMatchObject({ disabled: true, subtitle });
        expect.soft(picker?.options.find(option => option.value === value)).toMatchObject({ disabled: true, description: ordinary?.subtitle });
        expect.soft(picker?.favoriteOptions?.shortcutSlotByKey?.has(value)).toBe(false);
        await act(async () => picker?.onSelect?.(value));
        expect(onSelectFavoriteModel).not.toHaveBeenCalled();
    });

    it('keeps a Provider Sonnet favorite unchanged when native Sonnet has an extended context option', async () => {
        const agentTargetKey = 'agent:happier.agent.claude/claude';
        const modelId = 'claude-sonnet-4-6';
        const ref = { agentTargetKey, providerConnectionId: 'pc_work', modelId };
        const selection = { v: 1 as const, updatedAt: 1, ref };
        const favorite = FavoriteModelSelectionV1Schema.parse({ selection, modelLabel: 'Work Sonnet' });
        preflightModelsByTargetKey[agentTargetKey] = {
            modelOptions: [{ value: modelId, label: 'Sonnet', description: 'Balanced', extendedContextModelId: 'claude-sonnet-4-6[1m]' }],
            preflightModels: null,
        };
        providerGroupsByTargetKey[agentTargetKey] = [{
            connectionId: ref.providerConnectionId,
            providerName: 'Gateway', connectionName: 'Work', connectionRole: 'named',
            authorization: { authorized: true },
            rows: [{
                ref, descriptor: { id: modelId, name: 'Work Sonnet' },
                compatibility: { result: { status: 'verified' }, confirmed: true },
                endpointHealth: 'available', catalog: { stale: false }, loadState: 'unknown', visibility: 'visible',
            }],
        }];
        const entry = createBuiltInEntry('claude', 'Claude');
        let persistedSelection = SessionModelSelectionSchema.parse(favorite.selection);
        const onSelectFavoriteModel = vi.fn((_entry: ResolvedBackendCatalogEntry, selected: SessionModelSelection) => {
            persistedSelection = selected;
        });
        const { NewSessionFavoriteModelsDetail } = await import('./NewSessionFavoriteModelsDetail');
        const nativeSelection = { ...selection, ref: { ...ref, providerConnectionId: null } };
        const nativeFavorite = FavoriteModelSelectionV1Schema.parse({ selection: nativeSelection, modelLabel: 'Native Sonnet' });
        const view = (key: string) => <NewSessionFavoriteModelsDetail
            key={key}
            favoriteModelSelections={[favorite, nativeFavorite]}
            resolvedBackendEntries={[entry]}
            selectedBackendTargetKey={agentTargetKey}
            selectedModelId={persistedSelection.ref.modelId}
            selectedModelSelection={persistedSelection}
            selectedMachineId="machine-1"
            capabilityServerId="server-1"
            projectionCurrent
            settings={settings}
            onSelectFavoriteModel={onSelectFavoriteModel}
            onToggleFavoriteModel={vi.fn()}
        />;
        const screen = await renderScreen(view('open'));
        const picker = optionPickerOverlayProps.at(-1);
        await act(async () => picker?.onSelectOptionControlValue?.('extended_context_model', 'true'));
        expect.soft(picker?.selectedOptionControls?.some(({ option }) => option.id === 'extended_context_model') ?? false).toBe(false);
        expect.soft(onSelectFavoriteModel).not.toHaveBeenCalled();
        await screen.update(view('reopened'));
        expect(optionPickerOverlayProps.at(-1)?.selectedValue).toBe(favoriteOptionValue(agentTargetKey, modelId, 'pc_work'));
        persistedSelection = SessionModelSelectionSchema.parse(nativeFavorite.selection);
        await screen.update(view('native'));
        const nativePicker = optionPickerOverlayProps.at(-1);
        expect(nativePicker?.selectedOptionControls?.some(({ option }) => option.id === 'extended_context_model')).toBe(true);
        await act(async () => nativePicker?.onSelectOptionControlValue?.('extended_context_model', 'true'));
        expect(persistedSelection.ref).toEqual({ agentTargetKey, providerConnectionId: null, modelId: `${modelId}[1m]` });
    });

    it('disables useProviderModelProjection when a backend has no provider favorites and avoids snapshot churn across sibling updates (L9)', async () => {
        preflightModelsByTargetKey['agent:happier.agent.claude/claude'] = {
            modelOptions: [{ value: 'claude-sonnet-4-6', label: 'Sonnet 4.6', description: 'Balanced' }],
            preflightModels: null,
        };
        preflightModelsByTargetKey['agent:happier.agent.codex/codex'] = {
            modelOptions: [{ value: 'gpt-5-codex', label: 'GPT-5 Codex', description: 'Coding' }],
            preflightModels: null,
        };
        const claudeEntry = createBuiltInEntry('claude', 'Claude');
        const codexEntry = createBuiltInEntry('codex', 'Codex');
        const codexTargetKey = 'agent:happier.agent.codex/codex';
        const favoriteSelections = [
            favoriteModel('agent:happier.agent.claude/claude', 'claude-sonnet-4-6'),
            FavoriteModelSelectionV1Schema.parse({
                selection: {
                    v: 1,
                    updatedAt: 1,
                    ref: { agentTargetKey: codexTargetKey, providerConnectionId: 'conn-openai', modelId: 'gpt-5-codex' },
                },
                modelLabel: 'GPT-5 Codex',
                backendLabel: 'Codex',
                catalogAgentId: 'codex',
                builtInAgentId: 'codex',
            }),
        ];
        const backendEntries = [claudeEntry, codexEntry];
        const onSelect = vi.fn();
        const onToggle = vi.fn();
        const { NewSessionFavoriteModelsDetail } = await import('./NewSessionFavoriteModelsDetail');

        const screen = await renderScreen(<NewSessionFavoriteModelsDetail
            favoriteModelSelections={favoriteSelections}
            resolvedBackendEntries={backendEntries}
            selectedBackendTargetKey="agent:happier.agent.claude/claude"
            selectedModelId="claude-sonnet-4-6"
            selectedMachineId="machine-1"
            capabilityServerId="server-1"
            projectionCurrent
            settings={settings}
            onSelectFavoriteModel={onSelect}
            onToggleFavoriteModel={onToggle}
        />);

        // Native-only backend (claude) must NOT enable useProviderModelProjection; provider-favorite backend (codex) MUST enable it.
        const claudeCalls = providerProjectionInputs.filter((input) => input.agentTargetKey === 'agent:happier.agent.claude/claude');
        const codexCalls = providerProjectionInputs.filter((input) => input.agentTargetKey === 'agent:happier.agent.codex/codex');
        expect(claudeCalls.length).toBeGreaterThan(0);
        expect(claudeCalls.every((input) => input.enabled === false)).toBe(true);
        expect(codexCalls.length).toBeGreaterThan(0);
        expect(codexCalls.some((input) => input.enabled === true)).toBe(true);

        // Re-rendering with unchanged backend inputs (e.g. from sibling state updates) must not re-fire collector snapshot effects.
        const overlayPropsBefore = optionPickerOverlayProps.length;
        try {
            await act(async () => {
                screen.update(<NewSessionFavoriteModelsDetail
                    favoriteModelSelections={favoriteSelections}
                    resolvedBackendEntries={backendEntries}
                    selectedBackendTargetKey="agent:happier.agent.claude/claude"
                    selectedModelId="claude-sonnet-4-6"
                    selectedMachineId="machine-1"
                    capabilityServerId="server-1"
                    projectionCurrent
                    settings={settings}
                    onSelectFavoriteModel={onSelect}
                    onToggleFavoriteModel={onToggle}
                />);
            });
            // Only the parent rerender itself renders OptionPickerOverlay (1); collectors emit 0 redundant snapshots.
            expect(optionPickerOverlayProps.length - overlayPropsBefore).toBe(1);
        } finally {
            await screen.unmount();
        }
    });
});
