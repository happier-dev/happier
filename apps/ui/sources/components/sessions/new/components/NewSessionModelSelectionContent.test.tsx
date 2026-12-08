import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { FavoriteModelSelectionV1Schema } from '@/sync/domains/models/favoriteModelSelections';
import {
    createProviderErrorV1} from '@happier-dev/protocol/providers/errors';
import {
    ProviderConnectionIdSchema} from '@happier-dev/protocol/providers/ids';
import {
    type ProviderBoundModelRef,
} from '@happier-dev/protocol/providers/selection/v1';

import { createResolvedAgentCatalogEntryFixture } from '@/dev/testkit/fixtures/agentCatalogFixtures';
import { renderScreen } from '@/dev/testkit';
import type { ResolvedBackendCatalogEntry } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import type { SessionModelProjectionGroup } from '@/components/sessions/modelPicker/buildSessionModelPickerSections';
import { sessionModelSelectionKey } from '@/components/sessions/modelPicker/sessionModelSelectionKey';
import { installNewSessionComponentsCommonModuleMocks } from './newSessionComponentsTestHelpers';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

type CapturedPickerProps = Readonly<{
    agentTargetKey: string;
    nativeModels: readonly unknown[];
    selected: ProviderBoundModelRef | null;
    showTitle?: boolean;
    maxHeight?: number;
    heightBehavior?: string;
    autoFocusInputOnWeb?: boolean;
    onRequestClose?: () => void;
    onSelect: (ref: ProviderBoundModelRef | null) => void;
    favoriteEntries?: readonly Readonly<{ ref: ProviderBoundModelRef }>[];
    favoriteKeys?: ReadonlySet<string>;
    favoriteActionVisibility?: string;
    onToggleFavorite?: (ref: ProviderBoundModelRef) => void;
}>;

const captured = vi.hoisted(() => ({
    pickerProps: null as CapturedPickerProps | null,
}));

installNewSessionComponentsCommonModuleMocks({
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
});

vi.mock('@/components/sessions/modelPicker/SessionModelPicker', () => ({
    SessionModelPicker: (props: Record<string, unknown>) => {
        // The mock captures only the public picker props exercised by this adapter contract.
        captured.pickerProps = props as CapturedPickerProps;
        return React.createElement('SessionModelPicker', props);
    },
}));

vi.mock('@/components/sessions/agentInput/components/AgentInputContentPopover', () => ({
    AgentInputContentPopover: (props: {
        open: boolean;
        content: React.ReactNode | ((args: { maxHeight: number; requestClose: () => void }) => React.ReactNode);
        onRequestClose: () => void;
    }) => props.open
        ? React.createElement(
            'AgentInputContentPopover',
            props,
            typeof props.content === 'function'
                ? props.content({ maxHeight: 312, requestClose: props.onRequestClose })
                : props.content,
        )
        : null,
}));

const { NewSessionModelSelectionContent } = await import('./NewSessionModelSelectionContent');
const CODEX_BACKEND_ENTRY: ResolvedBackendCatalogEntry = {
    agentCatalogEntry: createResolvedAgentCatalogEntryFixture({ agentId: 'codex' }),
    backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
    backendTargetKey: 'agent:happier.agent.codex/codex',
    kind: 'builtInAgent',
    backendId: 'codex',
    agentId: 'codex',
    catalogAgentId: 'codex',
    builtInAgentId: 'codex',
    iconAgentId: 'codex',
    title: 'Codex',
    subtitle: 'Codex',
    cliAuthBackgroundCheckSafe: false,
};

function requirePickerProps(): CapturedPickerProps {
    if (!captured.pickerProps) throw new Error('Expected SessionModelPicker to render');
    return captured.pickerProps;
}

function sameModelProviderGroup(input: Readonly<{
    connectionId: string;
    connectionName: string;
}>): SessionModelProjectionGroup {
    const connectionId = ProviderConnectionIdSchema.parse(input.connectionId);
    return {
        connectionId,
        providerName: 'Gateway',
        connectionName: input.connectionName,
        connectionRole: 'named',
        connectionDisplayNameMode: 'custom',
        connectionRevision: 1,
        authorization: { authorized: true },
        manualModelPolicy: 'allowed',
        supportsFreeformModelIds: true,
        suppressedConnectedServiceIds: [],
        modelLoadAction: 'descriptor_absent',
        rows: [{
            ref: {
                agentTargetKey: 'agent:happier.agent.codex/codex',
                providerConnectionId: connectionId,
                modelId: 'shared-provider-model',
            },
            descriptor: {
                id: 'shared-provider-model',
                name: 'Shared Provider model',
            },
            sources: { manual: false, static: true, probe: false },
            confidence: 'verified_static',
            compatibility: {
                result: {
                    status: 'verified',
                    selectedProtocol: 'openai-responses',
                    evidence: { sourceUrls: ['https://example.test'], verifiedAt: '2026-07-26' },
                },
                compatibilityFingerprint: `compatibility:v1:${input.connectionId}`,
                confirmed: true,
            },
            endpointHealth: 'available',
            catalog: { stale: false },
            loadState: 'unknown',
            visibility: 'visible',
        }],
    };
}

describe('NewSessionModelSelectionContent', () => {
    it('fails closed instead of projecting a fake target while backend identity is unavailable', async () => {
        captured.pickerProps = null;
        await renderScreen(
            <NewSessionModelSelectionContent
                providerProjectionAuthoritative={false}
                modelOptions={[{ value: 'model-a', label: 'Model A', description: '' }]}
                selectedModelId="model-a"
                selectedIndicatorColor="#fff"
                onSelectModel={() => {}}
            />,
        );

        expect(requirePickerProps()).toMatchObject({
            agentTargetKey: '',
            nativeModels: [],
            selected: null,
        });
    });

    it('opens the compact canonical picker with the popover-owned list height contract', async () => {
        captured.pickerProps = null;
        const onOpenChange = vi.fn();
        const screen = await renderScreen(
            <NewSessionModelSelectionContent
                presentation="compact"
                onOpenChange={onOpenChange}
                providerProjectionAuthoritative
                modelOptions={[
                    { value: 'default', label: 'Use CLI settings', description: '' },
                    { value: 'model-a', label: 'Model A', description: 'A model' },
                ]}
                selectedModelId="model-a"
                selectedIndicatorColor="#fff"
                selectedBackendEntry={CODEX_BACKEND_ENTRY}
                onSelectModel={() => {}}
            />,
        );

        const trigger = screen.findAll((row) => (
            row.props.testID === 'new-session-model-dropdown-trigger'
            && row.props.title === 'Model A'
            && typeof row.props.onPress === 'function'
        )).at(-1);
        expect(trigger?.props.subtitle).toBeUndefined();
        expect(trigger?.props.detail).toBeUndefined();
        expect(captured.pickerProps).toBeNull();
        expect(onOpenChange).not.toHaveBeenCalled();

        await screen.pressByTestIdAsync('new-session-model-dropdown-trigger');

        expect(requirePickerProps()).toMatchObject({
            showTitle: false,
            maxHeight: 312,
            heightBehavior: undefined,
            autoFocusInputOnWeb: true,
        });
        expect(typeof requirePickerProps().onRequestClose).toBe('function');
        expect(onOpenChange.mock.calls).toEqual([[true]]);
        await act(async () => { requirePickerProps().onRequestClose?.(); });
        expect(onOpenChange.mock.calls).toEqual([[true], [false]]);
    });

    it('adapts a source-aware Team selection for the wizard picker', async () => {
        const { SessionModelSelectionV2Schema } = await import('@happier-dev/protocol/providers/selection/v2');
        const selection = SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 123, ref: {
            source: 'team_resource', teamId: 'team-1', resourceId: 'resource-1',
            expectedResourceRevision: 2, deliveryMode: 'brokered',
            agentTargetKey: CODEX_BACKEND_ENTRY.backendTargetKey, modelId: 'team-only-model',
        } });
        const screen = await renderScreen(<NewSessionModelSelectionContent
            presentation="expanded" providerProjectionAuthoritative modelOptions={[]}
            selectedModelId="team-only-model" selectedModelSelection={selection}
            selectedIndicatorColor="#fff" selectedBackendEntry={CODEX_BACKEND_ENTRY} onSelectModel={() => {}}
        />);
        const { source: _source, ...ref } = selection.ref;
        expect(requirePickerProps().selected).toEqual({ kind: 'team_credential_provider_model', ...ref });
        await screen.unmount();
    });

    it('keeps the exact Provider connection distinguishable in the closed compact summary', async () => {
        captured.pickerProps = null;
        const work = sameModelProviderGroup({
            connectionId: 'pc_work',
            connectionName: 'Work',
        });
        const personal = sameModelProviderGroup({
            connectionId: 'pc_personal',
            connectionName: 'Personal',
        });
        const selected = personal.rows[0]!.ref;
        const screen = await renderScreen(
            <NewSessionModelSelectionContent
                presentation="compact"
                providerProjectionAuthoritative
                modelOptions={[{
                    value: 'shared-provider-model',
                    label: 'Native shared model',
                    description: '',
                }]}
                selectedModelId="shared-provider-model"
                selectedModelSelection={{ v: 1, updatedAt: 1, ref: selected }}
                selectedIndicatorColor="#fff"
                selectedBackendEntry={CODEX_BACKEND_ENTRY}
                providerGroups={[work, personal]}
                onSelectModel={() => {}}
            />,
        );

        const trigger = screen.findAll((row) => (
            row.props.testID === 'new-session-model-dropdown-trigger'
            && row.props.title === 'Shared Provider model'
            && typeof row.props.onPress === 'function'
        )).at(-1);
        expect(trigger?.props.subtitle).toBeUndefined();
        expect(trigger?.props.detail).toContain('Personal');
        expect(trigger?.props.detail).not.toContain('Work');
        expect(trigger?.props.accessibilityLabel).toContain('Personal');
        expect(trigger?.props.accessibilityLabel).toContain('Shared Provider model');
        expect(trigger?.props.accessibilityLabel).not.toContain('Work');
    });

    it('keeps a missing exact Provider selection truthful in the closed compact summary', async () => {
        captured.pickerProps = null;
        const selected = {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: ProviderConnectionIdSchema.parse('pc_deleted'),
            modelId: 'missing-model',
        };
        const screen = await renderScreen(
            <NewSessionModelSelectionContent
                presentation="compact"
                providerProjectionAuthoritative
                modelOptions={[]}
                selectedModelId="missing-model"
                selectedModelSelection={{ v: 1, updatedAt: 1, ref: selected }}
                selectedIndicatorColor="#fff"
                selectedBackendEntry={CODEX_BACKEND_ENTRY}
                providerGroups={[]}
                currentSelectionRecovery={{
                    kind: 'connection_deleted',
                    ref: selected,
                    error: createProviderErrorV1('provider_connection_not_found', {
                        connectionId: selected.providerConnectionId,
                    }),
                    displaySnapshot: {
                        providerName: 'Gateway',
                        connectionName: 'Retired connection',
                        modelName: 'Previous model',
                    },
                }}
                onSelectModel={() => {}}
            />,
        );

        const trigger = screen.findAll((row) => (
            row.props.testID === 'new-session-model-dropdown-trigger'
            && row.props.title === 'Previous model'
            && typeof row.props.onPress === 'function'
        )).at(-1);
        expect(trigger?.props.subtitle).toBeUndefined();
        expect(trigger?.props.detail).toBe('settingsProviders.errors.notFoundDescription');
        expect(trigger?.props.accessibilityLabel).toBe(
            'newSession.selectModelTitle. Gateway, Retired connection, Previous model. settingsProviders.errors.notFoundDescription',
        );
    });

    it('forwards one exact Provider selection through the canonical picker and closes compact presentation', async () => {
        captured.pickerProps = null;
        vi.useFakeTimers();
        const onSelectSelection = vi.fn();
        const connectionId = ProviderConnectionIdSchema.parse('pc_work');
        const ref = {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: connectionId,
            modelId: 'shared-id',
        };
        const screen = await renderScreen(
            <NewSessionModelSelectionContent
                presentation="compact"
                providerProjectionAuthoritative
                modelOptions={[{ value: 'shared-id', label: 'Native shared id', description: '' }]}
                selectedModelId="default"
                selectedIndicatorColor="#fff"
                selectedBackendEntry={CODEX_BACKEND_ENTRY}
                providerGroups={[]}
                onSelectModel={() => {}}
                onSelectSelection={onSelectSelection}
            />,
        );

        await screen.pressByTestIdAsync('new-session-model-dropdown-trigger');
        act(() => requirePickerProps().onSelect(ref));
        expect(onSelectSelection).toHaveBeenCalledWith(ref);
        expect(screen.tree.root.findAllByType('AgentInputContentPopover')).toHaveLength(1);

        await act(async () => {
            vi.runAllTimers();
        });
        expect(screen.tree.root.findAllByType('AgentInputContentPopover')).toHaveLength(0);
        vi.useRealTimers();
    });

    it('projects a unique unqualified native alias to its advertised structured selection', async () => {
        captured.pickerProps = null;
        const onSelectSelection = vi.fn();
        await renderScreen(
            <NewSessionModelSelectionContent
                providerProjectionAuthoritative
                modelOptions={[{
                    value: 'openai-codex/gpt-5.6-luna',
                    label: 'GPT-5.6 Luna',
                    description: 'OpenAI Codex',
                }]}
                selectedModelId="gpt-5.6-luna"
                selectedIndicatorColor="#fff"
                selectedBackendEntry={CODEX_BACKEND_ENTRY}
                onSelectModel={() => {}}
                onSelectSelection={onSelectSelection}
            />,
        );

        expect(requirePickerProps().selected).toEqual({
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: null,
            modelId: 'openai-codex/gpt-5.6-luna',
        });

        act(() => requirePickerProps().onSelect({
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: null,
            modelId: 'gpt-5.6-luna',
        }));

        expect(onSelectSelection).toHaveBeenCalledWith({
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: null,
            modelId: 'openai-codex/gpt-5.6-luna',
        });
    });

    it('keeps native and Provider same-id favorites distinct and delegates exact toggles to the stored owner', async () => {
        captured.pickerProps = null;
        const onFavoriteModelSelectionsChange = vi.fn();
        const providerFavorite = FavoriteModelSelectionV1Schema.parse({
            selection: {
                v: 1,
                updatedAt: 123,
                ref: {
                    agentTargetKey: 'agent:happier.agent.codex/codex',
                    providerConnectionId: 'pc_work',
                    modelId: 'shared-id',
                },
            },
            modelLabel: 'Provider shared id',
        });
        await renderScreen(
            <NewSessionModelSelectionContent
                providerProjectionAuthoritative
                modelOptions={[{ value: 'shared-id', label: 'Native shared id', description: '' }]}
                selectedModelId="default"
                selectedIndicatorColor="#fff"
                selectedBackendEntry={CODEX_BACKEND_ENTRY}
                providerGroups={[]}
                favoriteModelSelections={[providerFavorite]}
                onFavoriteModelSelectionsChange={onFavoriteModelSelectionsChange}
                onSelectModel={() => {}}
            />,
        );

        expect(requirePickerProps().favoriteEntries).toHaveLength(1);
        expect(requirePickerProps().favoriteKeys).toEqual(new Set([
            sessionModelSelectionKey(providerFavorite.selection.ref),
        ]));
        expect(requirePickerProps().favoriteActionVisibility).toBe('all');

        act(() => requirePickerProps().onToggleFavorite?.(providerFavorite.selection.ref));
        expect(onFavoriteModelSelectionsChange).toHaveBeenCalledWith([]);
    });
});
