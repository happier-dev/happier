import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { mergeProviderCatalogV1, resolveProviderCatalogReferenceV1 } from '@happier-dev/protocol/providers/catalog/merge';
import { BUNDLED_ACCOUNT_PROVIDER_DECLARATIONS } from '@/agents/registry/generatedBundledPluginEntries';
import { createProviderErrorV1, providerErrorFromRpcFailure } from '@happier-dev/protocol/providers/errors';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';

import { createProviderModelProjectionGroupFixture } from '@/dev/testkit/harness/providerSettingsHarness';
import { renderScreen } from '@/dev/testkit';
import {
    buildSessionModelPickerNotes,
    SessionModelPicker,
} from './SessionModelPicker';
import { ProviderErrorItems } from '@/components/settings/providers/ProviderErrorItems';
import { SessionModelApplyTimingContext } from './SessionModelSourceBrowseHandoff';
import { SelectionList } from '@/components/ui/selectionList/SelectionList';
import { Text } from '@/components/ui/text/Text';
import { findTestInstanceByTypeContainingText } from '@/dev/testkit/render/renderScreen';
import { t } from '@/text';
import { router as expoRouter } from 'expo-router';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { readAccountAgentProviderRequirements, type ProviderDeclarationContext } from '@/providers/catalog/accountProviderDeclarations';
import { MetadataSchema } from '@happier-dev/session-core/state';
import { createSessionActiveModelSelection } from '@happier-dev/protocol/providers/selection/v2';
import { TeamCredentialResourceCatalogEntryV1Schema } from '@happier-dev/protocol/teams';
import { resolveSessionModelSelectionDisposition } from '@/sync/domains/models/resolveSessionModelSelectionDisposition';
import { projectFavoriteModelEntries } from './favoriteModelEntries';
import { StoredFavoriteModelSelectionV1Schema, toggleFavoriteModelSelection, type FavoriteModelSelectionV1 } from '@/sync/domains/models/favoriteModelSelections';
import { sessionModelSelectionKey } from './sessionModelSelectionKey';

/**
 * Committing a freeform model id is a SUBMIT, not a keystroke: the overlay's custom
 * input only stores the draft on change and commits on `onSubmitEditing`/blur. A test
 * that stopped at `changeText` asserted the binding without ever exercising it.
 */
function submitCustomModelValue(screen: Readonly<{
    findByTestId: (testID: string) => { props: Record<string, unknown> } | null;
}>): void {
    const input = screen.findByTestId('model-picker-overlay-custom-input');
    const onSubmitEditing = input?.props.onSubmitEditing;
    if (typeof onSubmitEditing !== 'function') {
        throw new Error('Custom model input is not wired for submit');
    }
    act(() => { (onSubmitEditing as () => void)(); });
}

function experimentalProviderGroup(id: string) {
    const connectionId = ProviderConnectionIdSchema.parse(id);
    const selected = {
        agentTargetKey: 'agent:happier.agent.codex/codex',
        providerConnectionId: connectionId,
        modelId: 'experimental-model',
    } as const;
    const providerGroups = [{
        connectionId,
        providerName: 'Gateway',
        connectionName: 'Work',
        connectionRole: 'named' as const,
        connectionDisplayNameMode: 'custom' as const,
        connectionRevision: 3,
        authorization: { authorized: true as const },
        manualModelPolicy: 'catalog-only' as const,
        supportsFreeformModelIds: false,
        suppressedConnectedServiceIds: [],
        modelLoadAction: 'descriptor_absent' as const,
        rows: [{
            ref: selected,
            descriptor: { id: selected.modelId, name: 'Experimental model' },
            sources: { manual: false, static: true, probe: false },
            confidence: 'verified_static' as const,
            compatibility: {
                result: {
                    status: 'experimental' as const,
                    selectedProtocol: 'openai-responses' as const,
                    reasons: ['compatibility_evidence_missing' as const],
                    confirmationScope: { kind: 'model' as const, modelId: selected.modelId },
                },
                compatibilityFingerprint: 'compatibility:v1:experimental',
                confirmed: false,
            },
            endpointHealth: 'available' as const,
            catalog: { stale: false },
            loadState: 'unknown' as const,
            visibility: 'visible' as const,
        }],
    }];
    return { connectionId, selected, providerGroups };
}

function brokeredTeamModelFixture() {
    const selection = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'gpt-5.6-luna' };
    const active = createSessionActiveModelSelection({ selection, source: 'runtime_apply', runner: { pid: 42, processStartTimeMs: 10 },
        teamCredentialModel: { kind: 'team_credential_provider_model', teamId: 'team', resourceId: 'resource',
            expectedResourceRevision: 0, deliveryMode: 'brokered', agentTargetKey: selection.agentTargetKey, modelId: selection.modelId } });
    if (active?.v !== 2 || !('teamCredentialModel' in active)) throw new Error('Expected canonical Team runtime fact');
    const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({ id: 'resource', teamId: 'team', displayName: { content: { t: 'plain', v: 'QA43 Leeroy brokered' }, recipientEnvelope: null, legacyPlaintext: true }, resourceRevision: 0,
        readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
        directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed', providerModels: [{
            selection: active.teamCredentialModel, descriptor: { id: selection.modelId, name: 'Luna' },
            application: { agentTargetKey: selection.agentTargetKey, implementationIdentity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' },
                endpointTemplateId: 'cliproxyapi-openai-responses', protocol: 'openai-responses' },
            compatibility: { result: { status: 'experimental', selectedProtocol: 'openai-responses',
                reasons: ['compatibility_evidence_missing'], confirmationScope: { kind: 'model', modelId: selection.modelId } },
                compatibilityFingerprint: 'compatibility:v1:experimental', confirmed: false },
            confidence: 'account_unverified', sources: { manual: false, static: true, probe: false },
            sourceRevision: 'source-v1', availability: 'available',
        }], sourcePresentation: { kind: 'provider', provider: { identity: { pluginId: 'happier.provider.cliproxyapi', localId: 'cliproxyapi' }, definitionRevision: 1 } } });
    return { selection, active, resource };
}

describe('SessionModelPicker', () => {
    it.each([
        ['minimax', 'claude', 'anthropic'],
        ['minimax-cn', 'claude', 'anthropic'],
        ['minimax', 'codex', 'openai-responses'],
        ['minimax-cn', 'codex', 'openai-responses'],
    ] as const)('uses the %s model catalog in the %s picker', async (region, agent, protocol) => {
        const contribution = BUNDLED_ACCOUNT_PROVIDER_DECLARATIONS[`happier.provider.minimax/${region}`].definition;
        const { rows, staleRows } = mergeProviderCatalogV1({
            staticModels: 'staticModels' in contribution.catalog ? contribution.catalog.staticModels ?? [] : [], manualModels: [],
            probeState: { snapshot: null, staleProbeModels: [] },
        });
        const { providerGroups: [fixture], connectionId } = experimentalProviderGroup(`pc_${region}`);
        const target = `agent:happier.agent.${agent}/${agent}`;
        const select = (modelId: string) => ({ agentTargetKey: target, providerConnectionId: connectionId, modelId });
        const group = createProviderModelProjectionGroupFixture({
            ...fixture!,
            rows: rows.map(row => ({
                ...fixture!.rows[0]!, descriptor: row.descriptor, sources: row.sources, confidence: row.confidence,
                catalog: { stale: row.catalogStale }, ref: select(row.descriptor.id),
                compatibility: {
                    result: { status: 'verified', selectedProtocol: protocol, evidence: { sourceUrls: ['https://example.test'], verifiedAt: '2026-07-12' } },
                    compatibilityFingerprint: 'compatibility:v1:minimax-fixture', confirmed: true,
                },
            })),
        });
        const baseId = 'MiniMax-M3.1-Flash';
        const variantId = 'MiniMax-M3.1-Flash[1m]';
        const toggle = 'model-picker-overlay-selected-option-control-switch:extended_context_model';
        const onSelect = vi.fn();
        const render = (modelId: string) => <SessionModelPicker agentTargetKey={target}
            nativeModels={[]} providerGroups={[group]} providerProjectionAuthoritative providerProtocols={[protocol]}
            selected={select(modelId)} onSelect={onSelect} />;
        const screen = await renderScreen(render(baseId));
        const assertCatalogRows = () => {
            const sections = screen.findByType(SelectionList).props.rootStep.sections as readonly {
                options: readonly { id: string }[];
            }[];
            expect(sections.flatMap(section => section.options.map(option => option.id))).toEqual(
                rows.map(row => sessionModelSelectionKey(select(row.descriptor.id))),
            );
        };
        try {
            assertCatalogRows();
            if (agent === 'codex') {
                expect(screen.findByTestId(toggle)).toBeNull();
                return;
            }
            expect(screen.findByTestId(toggle)?.props.value).toBe(false);
            await act(async () => screen.findByTestId(toggle)?.props.onValueChange(true));
            expect(onSelect).toHaveBeenLastCalledWith(select(variantId));
            expect(resolveProviderCatalogReferenceV1({
                modelId: onSelect.mock.lastCall?.[0].modelId,
                activeRows: rows, staleRows, manualModelPolicy: contribution.catalog.manualModelPolicy, agentSupportsFreeformModelIds: true,
            })).toMatchObject({
                status: 'listed', row: { descriptor: { id: variantId, capabilities: { toolRoundTrips: 'supported' } } },
            });
            await screen.update(render(variantId));
            expect(screen.findByTestId(toggle)?.props.value).toBe(true);
            assertCatalogRows();
            await act(async () => screen.findByTestId(toggle)?.props.onValueChange(false));
            expect(onSelect).toHaveBeenLastCalledWith(select(baseId));
        } finally {
            await screen.unmount();
        }
    });

    it.each(['known', 'unknown'] as const)('announces the running connected-account row when the account is %s', async (account) => {
        const { selected, providerGroups } = experimentalProviderGroup('pc_brokered_running');
        const connected = {
            source: 'connected_account' as const, agentTargetKey: selected.agentTargetKey,
            modelId: selected.modelId, endpointTemplateId: 'connected-responses',
            purpose: { consumer: { pluginId: 'happier.provider.test', localId: 'test' }, purpose: 'model-inference' },
        };
        const target = { kind: 'group' as const, service: connected.purpose.consumer, groupId: 'work' };
        const binding = { purpose: connected.purpose, target };
        const personalBinding = { ...binding, target: { ...target, groupId: 'personal' } };
        const groups = [binding, personalBinding].map((route) => ({
            ...providerGroups[0]!,
            connectionId: ProviderConnectionIdSchema.parse(`connected-source:${route.target.groupId}`),
            connectionName: route.target.groupId, connectedAccountTarget: route.target,
            rows: [{ ...providerGroups[0]!.rows[0]!, ref: connected, gatewaySlots: [route] }],
        }));
        const reportedModel = {
            ref: connected,
            status: 'running' as const,
            connectedAccountBinding: account === 'known' ? binding : undefined,
        };
        const screen = await renderScreen(<SessionModelPicker agentTargetKey={connected.agentTargetKey}
            nativeModels={[]} providerGroups={groups} providerProjectionAuthoritative selected={connected}
            selectedConnectedAccountBinding={personalBinding} reportedModel={reportedModel} onSelect={vi.fn()} />);
        const announcements = screen.findByType(SelectionList).props.rootStep.sections
            .flatMap((section: { options: readonly { id: string; label: string; accessibilityLabel?: string }[] }) => section.options)
            .filter((option: { label: string; accessibilityLabel?: string }) => option.accessibilityLabel
                ?.includes(t('agentInput.model.running', { model: option.label })));
        const workKey = JSON.stringify([sessionModelSelectionKey(connected), groups[0]!.connectionId]);
        expect(announcements.map((option: { id: string }) => option.id)).toEqual(account === 'known' ? [workKey] : []);
        await screen.unmount();
    });

    it('recalls the exact connected-account favorite and keeps it unavailable when its pool disappears', async () => {
        const { selected, providerGroups } = experimentalProviderGroup('pc_brokered_favorite');
        const connected = { source: 'connected_account' as const, agentTargetKey: selected.agentTargetKey,
            modelId: selected.modelId, endpointTemplateId: 'connected-responses',
            purpose: { consumer: { pluginId: 'happier.provider.test', localId: 'test' }, purpose: 'model-inference' } };
        const target = { kind: 'group' as const, service: { pluginId: 'happier.provider.test', localId: 'test' }, groupId: 'work' };
        const binding = { purpose: connected.purpose, target };
        const makeGroup = (name: string, route: typeof binding) => ({
            ...providerGroups[0]!, connectionId: ProviderConnectionIdSchema.parse(`connected-source:${name}`),
            connectionName: name, connectedAccountTarget: route.target,
            rows: [{ ...providerGroups[0]!.rows[0]!, ref: connected, gatewaySlots: [route] }],
        });
        const work = makeGroup('Work', binding);
        const personal = makeGroup('Personal', { ...binding, target: { ...target, groupId: 'personal' } });
        const backend = { backendTargetKey: connected.agentTargetKey };
        const onSelect = vi.fn();
        const onSelectFavoriteModel = vi.fn(() => true);
        let favorites: FavoriteModelSelectionV1[] = [];
        const picker = (groups: readonly typeof work[]) => <SessionModelPicker agentTargetKey={connected.agentTargetKey}
            nativeModels={[]} providerGroups={groups} providerProjectionAuthoritative selected={connected} onSelect={onSelect}
            favoriteKeys={new Set(favorites.map(() => sessionModelSelectionKey(connected)))}
            favoriteEntries={projectFavoriteModelEntries(favorites, backend)}
            onSelectFavoriteModel={onSelectFavoriteModel}
            onToggleFavorite={(modelRef, reasoningEffort, _label, connectedAccountBinding) => {
                const input = { favorites, backend, modelRef, reasoningEffort, connectedAccountBinding };
                favorites = toggleFavoriteModelSelection(input);
            }} />;
        const modelKey = sessionModelSelectionKey(connected);
        const before = await renderScreen(picker([work]));
        await before.pressByTestIdAsync('model-picker-overlay-option-favorite:' + modelKey);
        expect(favorites).toMatchObject([{ connectedAccountBinding: binding }]);
        await before.unmount();
        favorites = [StoredFavoriteModelSelectionV1Schema.parse(JSON.parse(JSON.stringify(favorites[0])))];
        const after = await renderScreen(picker([personal, work]));
        const readFavorite = () => after.findByType(SelectionList).props.rootStep.sections
            .find((section: { id: string }) => section.id === 'favorites')?.options[0];
        expect(readFavorite()?.disabled).toBeFalsy();
        await after.pressByTestIdAsync('model-picker-overlay-option:' + readFavorite()?.id);
        expect(onSelectFavoriteModel).toHaveBeenCalledWith(connected, undefined, binding);
        expect(onSelect).not.toHaveBeenCalled();

        await after.update(picker([personal]));
        expect(readFavorite()?.disabled).toBe(true);
        await after.unmount();
    });

    it('keeps omitted Session model selection on Automatic without a clear preference row', async () => {
        const onSelect = vi.fn();
        const onToggleFavorite = vi.fn();
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const automatic = { agentTargetKey, providerConnectionId: null, modelId: 'default' };
        const key = sessionModelSelectionKey(automatic);
        const screen = await renderScreen(<SessionModelPicker agentTargetKey={agentTargetKey} declarationContext={{ kind: 'account' }}
            nativeModels={[{ value: 'default', label: 'Automatic' }]} providerGroups={[]} providerProjectionAuthoritative
            selected={null} onSelect={onSelect} favoriteKeys={new Set()} onToggleFavorite={onToggleFavorite} />);
        expect(screen.findByTestId('model-picker-overlay-option-selected-indicator:' + key)).toBeTruthy();
        expect(screen.findByTestId('model-picker-overlay-option-favorite:' + key)).toBeNull();
        await screen.pressByTestIdAsync('model-picker-overlay-option:' + key);
        expect(onSelect).toHaveBeenCalledWith(null);
        expect(onToggleFavorite).not.toHaveBeenCalled();
    });

    it('names an inherited default\'s source on the selected model row only', async () => {
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const selected = { agentTargetKey, providerConnectionId: null, modelId: 'gpt-5.6-luna' };
        const screen = await renderScreen(<SessionModelPicker agentTargetKey={agentTargetKey} declarationContext={{ kind: 'account' }}
            nativeModels={[{ value: 'gpt-5.6-luna', label: 'Luna' }, { value: 'gpt-5.6-sol', label: 'Sol' }]}
            providerGroups={[]} providerProjectionAuthoritative selected={selected} selectedAttribution="Team default"
            onSelect={vi.fn()} />);
        const attributed = new Set(screen.root.findAll((node) => typeof node.props.testID === 'string'
            && node.props.testID.startsWith('model-picker-overlay-option-attribution:')).map((node) => node.props.testID));
        expect([...attributed]).toEqual([
            `model-picker-overlay-option-attribution:${sessionModelSelectionKey(selected)}`]);
        expect(findTestInstanceByTypeContainingText(screen.root, Text, 'Team default')).toBeTruthy();
    });
    it.each(['preference', 'execution'] as const)('selects an experimental model at the press (%s)', async purpose => {
        const { providerGroups, selected } = experimentalProviderGroup('pc_experimental');
        const onSelect = vi.fn();
        const screen = await renderScreen(<SessionModelPicker purpose={purpose}
            agentTargetKey={selected.agentTargetKey} declarationContext={{ kind: 'account' }}
            nativeModels={[]} providerGroups={providerGroups} providerProjectionAuthoritative
            selected={null} onSelect={onSelect} />);
        expect(screen.getTextContent()).toContain(t('settingsProviders.models.experimental'));
        await screen.pressByTestIdAsync(`model-picker-overlay-option:${sessionModelSelectionKey(selected)}`);
        expect(onSelect).toHaveBeenCalledExactlyOnceWith(selected);
    });
    it('shows the friend who shared a model and selects it for a personal Session', async () => {
        const { selection, active, resource } = brokeredTeamModelFixture();
        const sharedModel = { ...active.teamCredentialModel, teamId: null };
        const friendShare = TeamCredentialResourceCatalogEntryV1Schema.parse({
            ...resource,
            teamId: null,
            sourceOwnerDisplayName: 'Grace Hopper',
            providerModels: resource.providerModels.map(row => ({ ...row, selection: sharedModel })),
        });
        const onSelectSharedModel = vi.fn();
        const screen = await renderScreen(<SessionModelPicker agentTargetKey={selection.agentTargetKey}
            declarationContext={{ kind: 'account' }} nativeModels={[]} providerGroups={[]} providerProjectionAuthoritative
            teamCredentialResources={[friendShare]} teamNameById={{}} selected={null}
            onSelectTeamCredentialModel={onSelectSharedModel} onSelect={() => {}} />);
        const row = screen.findByTestId(`model-picker-overlay-option:${sessionModelSelectionKey(sharedModel)}`);
        expect(row?.props.accessibilityLabel).toContain(t('session.sharing.sharedBy', { name: 'Grace Hopper' }));
        expect(row?.props.accessibilityLabel).not.toContain(t('teams.title'));
        await screen.pressByTestIdAsync(`model-picker-overlay-option:${sessionModelSelectionKey(sharedModel)}`);
        expect(onSelectSharedModel).toHaveBeenCalledExactlyOnceWith(sharedModel);
    });

    it('stars and selects a brokered Team model and retains its withdrawal reason', async () => {
        const { selection, active, resource } = brokeredTeamModelFixture();
        const backend = { backendTargetKey: selection.agentTargetKey };
        const onSelectFavorite = vi.fn();
        const teamModel = active.teamCredentialModel;
        let favorites: FavoriteModelSelectionV1[] = [];
        const favoritePicker = (resources: readonly typeof resource[], selected: typeof teamModel | typeof selection = selection) => (
            <SessionModelPicker agentTargetKey={selection.agentTargetKey} declarationContext={{ kind: 'account' }}
                nativeModels={[{ value: selection.modelId, label: 'Native Luna' }]} providerGroups={[]} providerProjectionAuthoritative={false}
                teamCredentialResources={resources} teamNameById={{ team: 'Studio' }} selected={selected}
                favoriteEntries={projectFavoriteModelEntries(favorites, backend)}
                onToggleFavorite={(modelRef) => {
                    favorites = toggleFavoriteModelSelection({ favorites, backend, modelRef });
                }}
                onSelectTeamCredentialModel={onSelectFavorite} onSelect={() => {}} />
        );
        const favoriteScreen = await renderScreen(favoritePicker([resource], teamModel));
        const teamKey = sessionModelSelectionKey(teamModel);
        await favoriteScreen.pressByTestIdAsync(`model-picker-overlay-option-favorite:${teamKey}`);
        expect(favorites).toHaveLength(1);
        expect(favorites[0]?.selection.ref).toMatchObject({ source: 'team_resource', teamId: 'team', resourceId: 'resource', modelId: selection.modelId });
        const revisedTeamModel = { ...teamModel, expectedResourceRevision: 1 };
        const revisedResource = {
            ...resource, resourceRevision: 1,
            providerModels: resource.providerModels.map(row => ({ ...row, selection: revisedTeamModel })),
        };
        await favoriteScreen.update(favoritePicker([revisedResource]));
        const revisedKey = sessionModelSelectionKey(revisedTeamModel);
        expect(favoriteScreen.findByTestId(`model-picker-overlay-option-selected-indicator:${revisedKey}`)).toBeNull();
        await favoriteScreen.pressByTestIdAsync(`model-picker-overlay-option:${revisedKey}`);
        expect(onSelectFavorite).toHaveBeenCalledWith(revisedTeamModel);
        onSelectFavorite.mockClear();
        await favoriteScreen.update(favoritePicker([resource]));
        expect(favoriteScreen.findByTestId(`model-picker-overlay-option-selected-indicator:${teamKey}`)).toBeNull();
        // In Favorites no heading names the account, so the row does, with its Team. Its own name cannot be read
        // here, so the shared provider's name stands for it.
        expect(favoriteScreen.getTextContent()).toContain('CLIProxyAPI · Studio');
        await favoriteScreen.pressByTestIdAsync(`model-picker-overlay-option:${teamKey}`);
        expect(onSelectFavorite).toHaveBeenCalledWith(teamModel);
        await favoriteScreen.update(favoritePicker([]));
        const withdrawn = favoriteScreen.findByTestId(`model-picker-overlay-option:${teamKey}`);
        expect(withdrawn?.props.disabled).toBe(true);
        expect(withdrawn?.props.accessibilityLabel).toContain(t('teams.credentials.detail.notFound'));
        await favoriteScreen.unmount();
    });
    it('shows the full reason under a shared connection when its computer is offline', async () => {
        const { selection, resource } = brokeredTeamModelFixture();
        const screen = await renderScreen(<SessionModelPicker agentTargetKey={selection.agentTargetKey}
            declarationContext={{ kind: 'account' }} nativeModels={[]} providerGroups={[]} providerProjectionAuthoritative
            teamCredentialResources={[{ ...resource, readiness: { kind: 'broker_unavailable' }, providerModels: [],
                sourceOwnerDisplayName: 'Grace Hopper' }]}
            teamCredentialDisplayNames={{ [resource.id]: 'Shared connection' }} teamNameById={{ team: 'Studio' }}
            selected={null} onSelect={() => {}} />);
        await screen.pressByTestIdAsync('selection-list-section-disclosure:unavailable');
        const reason = t('teams.credentials.errors.brokerUnavailable');
        const visibleReason = findTestInstanceByTypeContainingText(screen.root, Text, reason);
        expect(visibleReason).toBeTruthy();
        expect(visibleReason?.props.numberOfLines).not.toBe(1);
    });

    it.each([
        ['team_context_required', 'session.startFailure.teamCredentialBinding.runTeamContextRequired'],
        ['team_visibility_required', 'session.startFailure.teamCredentialBinding.runTeamVisibilityRequired'],
    ] as const)('renders the Team requirement %s when a shared connection returns no selectable models', async (reason, messageKey) => {
        const { selection, resource } = brokeredTeamModelFixture();
        const readiness = { kind: 'policy_denied', reason } as const;
        const screen = await renderScreen(<SessionModelPicker agentTargetKey={selection.agentTargetKey}
            declarationContext={{ kind: 'account' }} nativeModels={[]} providerGroups={[]} providerProjectionAuthoritative
            teamCredentialResources={[{ ...resource, allowedRoutes: ['direct'], mayReceiveDirect: true,
                mayBroker: false, directMaterialState: 'current', readiness, providerModels: [], recoveryAction: null }]}
            onRecoverTeamCredentialResource={vi.fn()}
            teamCredentialDisplayNames={{ [resource.id]: 'Shared connection' }} teamNameById={{ team: 'Studio' }}
            selected={null} onSelect={() => {}} />);
        await screen.pressByTestIdAsync('selection-list-section-disclosure:unavailable');
        expect(screen.getTextContent()).toContain(t(messageKey));
        const statusKey = JSON.stringify(['section-status', `team-resource:${resource.teamId}:${resource.id}`]);
        const refusal = screen.findByTestId(`model-picker-overlay-option:${statusKey}`);
        expect(refusal?.props.disabled).toBe(true);
    });

    it('selects the runtime-applied Team row rather than a same-model Built-in row after a V1 launch', async () => {
        const { selection, active, resource } = brokeredTeamModelFixture();
        const metadata = MetadataSchema.parse({ path: '/workspace', host: 'test',
            modelSelectionIntentV1: { v: 1, updatedAt: 11, selection },
            sessionModelsV1: { v: 1, agentId: 'codex', updatedAt: 0, currentModelId: selection.modelId,
                availableModels: [{ id: selection.modelId, name: 'Luna' }], activeSelectionV1: active } });
        for (const sessionActive of [true, false]) {
            const onSelectTeamCredentialModel = vi.fn();
            const disposition = resolveSessionModelSelectionDisposition({ metadata, agentId: 'codex', agentTargetKey: selection.agentTargetKey,
                sessionActive, currentRunnerProcessIdentity: sessionActive ? active.runner : null });
            const screen = await renderScreen(<SessionModelPicker agentTargetKey={selection.agentTargetKey} declarationContext={{ kind: 'account' }}
                nativeModels={[{ value: selection.modelId, label: 'Luna' }]} providerGroups={[]} providerProjectionAuthoritative
                teamCredentialResources={[resource]} teamCredentialDisplayNames={{ [resource.id]: 'QA43 Leeroy brokered' }} teamCredentialResourceStatusByKey={new Map([['team:resource', { kind: 'current' as const }]])}
                selected={selection} selectedTeamCredentialModel={disposition.selectedTeamCredentialModel}
                reportedModel={{ ref: disposition.reportedTeamCredentialModel ?? selection, status: 'last_used' }}
                multiColumn onSelectTeamCredentialModel={onSelectTeamCredentialModel}
                onSelect={() => {}} />);
            const list = screen.findByType(SelectionList);
            expect(list.props.optionPresentation).toBe('card');
            expect(list.props.selectedOptionId).toBe(sessionModelSelectionKey(active.teamCredentialModel));
            expect(list.props.selectedOptionId).not.toBe(sessionModelSelectionKey(selection));
            expect(screen.findByTestId(`model-picker-overlay-option-selected-indicator:${sessionModelSelectionKey(active.teamCredentialModel)}`)).toBeTruthy();
            expect(screen.findByTestId(`model-picker-overlay-option-selected-indicator:${sessionModelSelectionKey(selection)}`)).toBeNull();
            // One mark per state (lab A2): the running/last-used state is the header line's, never a row icon.
            expect(screen.findByTestId(`model-picker-overlay-option-status-icon:${sessionModelSelectionKey(active.teamCredentialModel)}`)).toBeNull();
            expect(screen.findByTestId(`team-provider-model-experimental:${sessionModelSelectionKey(active.teamCredentialModel)}`)).toBeTruthy();
            expect(findTestInstanceByTypeContainingText(screen, Text, t('settingsProviders.models.experimental'))).toBeTruthy();
            expect(findTestInstanceByTypeContainingText(screen, Text, t('settingsProviders.status.notChecked'))).toBeTruthy();
            expect(screen.findByTestId(`model-picker-overlay-option-status-icon:${sessionModelSelectionKey(selection)}`)).toBeNull();
            await screen.pressByTestIdAsync(`model-picker-overlay-option:${sessionModelSelectionKey(active.teamCredentialModel)}`);
            expect(onSelectTeamCredentialModel).toHaveBeenCalledWith(active.teamCredentialModel);
            for (const [status, expected] of [
                [{ kind: 'pending' }, t('common.loading')],
                [{ kind: 'failed', code: 'provider_rpc_response_invalid' }, t('settingsProviders.errors.rpcResponseInvalidDescription')],
                [{ kind: 'failed', code: 'team_authentication_policy_unavailable', reason: 'unknown' }, t('teams.credentials.errors.teamAuthenticationPolicyUnavailable')],
                [{ kind: 'homeUnreachable' }, t('teams.unavailable.offline')],
            ] as const) {
                await screen.update(<SessionModelPicker agentTargetKey={selection.agentTargetKey} declarationContext={{ kind: 'account' }}
                    nativeModels={[]} providerGroups={[]} providerProjectionAuthoritative
                    teamCredentialResources={[resource]} teamCredentialDisplayNames={{ [resource.id]: 'QA43 Leeroy brokered' }} teamCredentialResourceStatusByKey={new Map([['team:resource', status]])}
                    selected={null} onSelect={() => {}} />);
                // With nothing selected, an unavailable Team row sits in the picker's closed "Unavailable" group
                // (owner 11-16); open that group once to read the row's own reason.
                const rowTestId = `model-picker-overlay-option:${sessionModelSelectionKey(active.teamCredentialModel)}`;
                if (!screen.findByTestId(rowTestId)) {
                    const folded = screen.findByType(SelectionList).props.rootStep.sections
                        .find((section: { id: string; options: readonly { id: string }[] }) => section.options
                            .some(option => option.id === sessionModelSelectionKey(active.teamCredentialModel)));
                    expect(folded?.collapsible).toBe(true);
                    await screen.pressByTestIdAsync(`selection-list-section-disclosure:${folded!.id}`);
                }
                const row = screen.findByTestId(rowTestId);
                expect(row?.props.accessibilityLabel).toContain(expected);
                expect(row?.props.disabled).toBe(true);
                if (status.kind !== 'homeUnreachable') expect(row?.props.accessibilityLabel).not.toContain(t('teams.unavailable.offline'));
            }
            await screen.unmount();
        }
    });
    it('keeps experimental model rows selectable across absent, ready and withdrawn Machine declarations', async () => {
        const { selected, providerGroups } = experimentalProviderGroup('pc_independent_account');
        const group = createProviderModelProjectionGroupFixture(providerGroups[0]!);
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, agentsById: {
            codex: { id: 'codex', identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
                providerRequirements: readAccountAgentProviderRequirements(selected.agentTargetKey, { kind: 'account' }) },
        } });
        const onSelect = vi.fn();
        const picker = (declarationContext: ProviderDeclarationContext) => <SessionModelPicker
            agentTargetKey={selected.agentTargetKey}
            declarationContext={declarationContext}
            nativeModels={[]}
            providerGroups={[group]}
            providerProjectionAuthoritative
            selected={selected}
            onSelect={onSelect}
        />;
        const screen = await renderScreen(picker({ kind: 'machine', projection: null }));
        const optionId = `model-picker-overlay-option:${JSON.stringify([selected.agentTargetKey, selected.providerConnectionId, selected.modelId])}`;
        for (const context of [
            { kind: 'machine', projection: null },
            { kind: 'machine', projection },
            { kind: 'machine', projection: null },
            { kind: 'account' },
        ] satisfies ProviderDeclarationContext[]) {
            await screen.update(picker(context));
            onSelect.mockClear();
            await screen.pressByTestIdAsync(optionId);
            expect(onSelect).toHaveBeenCalledWith(selected);
        }
    });
    it.each([false, true])('finds authoritative native models by exact id and label despite an unavailable Provider projection (favorite %s)', async (favorite) => {
        const agentTargetKey = 'agent:acme.agent/reviewer';
        const modelId = 'openai/gpt-6.1-sol';
        const selected = { agentTargetKey, providerConnectionId: null, modelId };
        const onSelect = vi.fn();
        const screen = await renderScreen(<SessionModelPicker
            agentTargetKey={agentTargetKey}
            nativeModels={[
                { value: 'default', label: 'Automatic' },
                { value: modelId, label: 'GPT-6.1 Sol' },
                { value: `${modelId}-fast`, label: 'GPT-6.1 Sol Fast' },
                ...Array.from({ length: 8 }, (_, i) => ({ value: `other/${i}`, label: `Other model ${i}` })),
            ]}
            providerGroups={[]}
            providerProjectionAuthoritative={false}
            projectionError={createProviderErrorV1('provider_catalog_unavailable')}
            favoriteEntries={favorite ? [{ ref: selected }] : undefined}
            probe={{ phase: 'idle', failed: false }}
            selected={null}
            onSelect={onSelect}
        />);
        const optionId = `model-picker-overlay-option:${JSON.stringify([agentTargetKey, null, modelId])}`;
        expect(screen.findByTestId(optionId)).toBeTruthy();
        for (const query of [modelId, 'gpt-6.1-sol', 'GPT-6.1 Sol']) {
            act(() => screen.changeTextByTestId('model-picker-overlay-search', query));
            expect(screen.findByTestId(optionId)).toBeTruthy();
            expect(screen.getTextContent()).not.toContain('Other model 0');
        }
        await screen.pressByTestIdAsync(optionId);
        expect(onSelect).toHaveBeenCalledWith(selected);
        expect(screen.findByTestId('provider-error:provider_catalog_unavailable')).toBeNull();
    });
    it('uses native search rank within equally relevant model matches', async () => {
        const nativeModels = [
            { value: 'mirror/model', label: 'Qwen Mirror', searchRank: 4 },
            { value: 'primary/model', label: 'Qwen Primary' },
            { value: 'experimental/model', label: 'Experimental Qwen', searchRank: -2 },
            ...Array.from({ length: 8 }, (_, i) => ({ value: `other/${i}`, label: `Other model ${i}` })),
        ];
        const screen = await renderScreen(<SessionModelPicker
            agentTargetKey="agent:acme.agent/reviewer"
            nativeModels={nativeModels}
            providerGroups={[]}
            providerProjectionAuthoritative
            selected={null}
            onSelect={() => {}}
        />);

        const labels = () => screen.getTextContent();
        expect(labels().indexOf('Qwen Mirror')).toBeLessThan(labels().indexOf('Qwen Primary'));
        act(() => screen.changeTextByTestId('model-picker-overlay-search', 'Qwen'));
        expect(labels()).toContain('Experimental Qwen');
        expect(labels().indexOf('Qwen Primary')).toBeLessThan(labels().indexOf('Qwen Mirror'));
        expect(labels().indexOf('Qwen Mirror')).toBeLessThan(labels().indexOf('Experimental Qwen'));
    });

    it('retains an unavailable Provider catalog diagnostic for a Provider selection or no discovered native catalog', async () => {
        const agentTargetKey = 'agent:acme.agent/reviewer';
        for (const scenario of ['selection', 'no-native']) {
            const error = createProviderErrorV1('provider_catalog_unavailable');
            const screen = await renderScreen(<SessionModelPicker
                agentTargetKey={agentTargetKey}
                nativeModels={scenario === 'no-native'
                    ? [{ value: 'default', label: 'Automatic' }]
                    : [{ value: 'native/model', label: 'Native model' }]}
                providerGroups={[]}
                providerProjectionAuthoritative={false}
                projectionError={error}
                selected={scenario === 'selection' ? { agentTargetKey,
                    providerConnectionId: ProviderConnectionIdSchema.parse('pc_work'), modelId: 'work/model' } : null}
                onSelect={vi.fn()}
            />);
            expect(screen.findByTestId('provider-error:provider_catalog_unavailable')).toBeTruthy();
        }
    });
    it('labels model groups only when there is more than one to tell apart', async () => {
        const selected = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'gpt-5.6-sol' } as const;
        const render = (favoriteEntries?: React.ComponentProps<typeof SessionModelPicker>['favoriteEntries']) => renderScreen(
            <SessionModelPicker
                agentTargetKey="agent:happier.agent.codex/codex"
                nativeModels={[
                    { value: 'gpt-5.6-terra', label: '5.6 Terra' },
                    { value: 'gpt-5.6-sol', label: '5.6 Sol' },
                ]}
                providerGroups={[]}
                providerProjectionAuthoritative
                selected={selected}
                favoriteEntries={favoriteEntries}
                onSelect={() => {}}
            />,
        );
        const sectionTitles = (screen: Awaited<ReturnType<typeof render>>) => (
            (screen.findByType(SelectionList).props.rootStep.sections as ReadonlyArray<{ title?: string }>)
                .map((section) => section.title ?? '')
        );

        // One group of built-in models: a heading over the only group is noise.
        const lone = await render();
        expect(sectionTitles(lone)).toEqual(['']);
        await lone.unmount();

        // Favorites plus the rest: both groups are named.
        const grouped = await render([{ ref: selected, label: '5.6 Sol' }]);
        expect(sectionTitles(grouped).every((title) => title.length > 0)).toBe(true);
        await grouped.unmount();
    });

    it('keeps selection styling on the requested model and marks the reported runtime model separately', async () => {
        const requested = {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: null,
            modelId: 'gpt-5.6-sol',
        } as const;
        const reported = {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: null,
            modelId: 'gpt-5.6-terra',
        } as const;
        const screen = await renderScreen(
            <SessionModelPicker
                agentTargetKey="agent:happier.agent.codex/codex"
                nativeModels={[
                    { value: 'gpt-5.6-terra', label: '5.6 Terra' },
                    { value: 'gpt-5.6-sol', label: '5.6 Sol' },
                ]}
                providerGroups={[]}
                providerProjectionAuthoritative
                selected={requested}
                reportedModel={{ ref: reported, status: 'last_used' }}
                onSelect={() => {}}
            />,
        );

        expect(screen.findByType(SelectionList).props.selectedOptionId).toBe(
            JSON.stringify([requested.agentTargetKey, requested.providerConnectionId, requested.modelId]),
        );
        expect(screen.findByTestId(
            `model-picker-overlay-option-selected-indicator:${JSON.stringify([
                requested.agentTargetKey,
                requested.providerConnectionId,
                requested.modelId,
            ])}`,
        )).toBeTruthy();
        expect(screen.findByTestId(
            `model-picker-overlay-option-selected-indicator:${JSON.stringify([
                reported.agentTargetKey,
                reported.providerConnectionId,
                reported.modelId,
            ])}`,
        )).toBeNull();
        const reportedIcon = screen.findByTestId(
            `model-picker-overlay-option-status-icon:${JSON.stringify([
                reported.agentTargetKey,
                reported.providerConnectionId,
                reported.modelId,
            ])}`,
        );
        // The header says what ran last (lab A2: one mark per state), so the reported row carries no icon.
        expect(reportedIcon).toBeNull();
        expect(screen.findByTestId(
            `model-picker-overlay-option-icon:${JSON.stringify([
                reported.agentTargetKey,
                reported.providerConnectionId,
                reported.modelId,
            ])}`,
        )).toBeNull();
        expect(screen.getTextContent()).toContain('Last used: 5.6 Terra');
    });

    it('explains connected-service suppression without changing selection identity', () => {
        const connectionId = ProviderConnectionIdSchema.parse('pc_suppression');
        expect(buildSessionModelPickerNotes({
            notes: ['Existing'],
            groups: [{ connectionId, suppressedConnectedServiceIds: ['openai-codex'] }],
            selected: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId: 'm' },
            suppressionNote: 'Native sign-in is not used.',
        })).toEqual(['Existing', 'Native sign-in is not used.']);
    });

    it('keeps a model-list request waiting for approval reviewable in place beside its loading state', async () => {
        const href = buildApprovalHref('refresh-approval-1', 'srv_picker');
        const screen = await renderScreen(
            <SessionModelPicker
                agentTargetKey="agent:happier.agent.codex/codex"
                nativeModels={[]}
                providerGroups={[]}
                providerProjectionAuthoritative={false}
                selected={null}
                probe={{ phase: 'loading' }}
                projectionApproval={{ artifactId: 'refresh-approval-1', href }}
                onSelect={vi.fn()}
            />,
        );

        expect(screen.findByTestId('model-picker-projection-approval')).toBeTruthy();
        // Waiting is not empty: the settled-empty verdict stays out while the request is in flight.
        expect(screen.getTextContent()).not.toContain('settingsProviders.models.empty');
        await screen.pressByTestIdAsync('model-picker-projection-approval.open');
        expect(expoRouter.push).toHaveBeenCalledWith(href);
    });

    it('offers Details for a discovery failure without a second "discovery unavailable" note', async () => {
        const retryProjection = vi.fn();
        const screen = await renderScreen(
            <SessionModelPicker
                agentTargetKey="agent:happier.agent.claude/claude"
                nativeModels={[{ value: 'default', label: 'Automatic' }, { value: 'opus', label: 'Opus' }]}
                providerGroups={[]}
                providerProjectionAuthoritative={false}
                projectionError={createProviderErrorV1('provider_rpc_response_invalid', { requestId: 'req_projection' })}
                retryProjection={retryProjection}
                probe={{ phase: 'idle', failed: true }}
                notes={[t('agentInput.model.unavailable')]}
                selected={null}
                onSelect={vi.fn()}
            />,
        );

        expect(screen.findByTestId('provider-error:provider_rpc_response_invalid')).toBeTruthy();
        expect(screen.findByTestId('provider-error-action:provider_rpc_response_invalid')).toBeTruthy();
        expect(screen.getTextContent()).not.toContain(t('agentInput.model.unavailable'));
        expect(screen.getTextContent()).not.toContain('provider_rpc_response_invalid');
        expect(screen.getTextContent()).not.toContain('req_projection');
        await screen.pressByTestIdAsync('provider-error:provider_rpc_response_invalid-details-toggle');
        expect(screen.getTextContent()).toContain('provider_rpc_response_invalid');
        expect(screen.getTextContent()).toContain('req_projection');
    });

    it('explains why an encrypted Account cannot use its Provider on a shared machine', async () => {
        const reason = "An encrypted Account can’t use this Provider on someone else’s machine.";
        const error = providerErrorFromRpcFailure({
            ok: false, errorCode: 'requester_account_material_unavailable', error: 'requester_account_material_unavailable',
            details: { requirement: 'requester_account_settings' },
            failureCause: { phase: 'requester.settings', errorCode: 'requester_account_material_unavailable',
                errorClass: 'Error', httpStatus: null, nativeErrorReason: REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 },
        });
        const render = async (probe: React.ComponentProps<typeof SessionModelPicker>['probe']) => await renderScreen(
            <SessionModelPicker
                agentTargetKey="agent:happier.agent.droid/droid"
                nativeModels={[{ value: 'default', label: 'Automatic' }]}
                providerGroups={[]}
                providerProjectionAuthoritative={false}
                projectionError={error}
                probe={probe}
                selected={{ agentTargetKey: 'agent:happier.agent.droid/droid', providerConnectionId: null, modelId: 'native' }}
                onSelect={vi.fn()}
            />,
        );
        const failed = await render({ phase: 'idle', failed: true, refreshErrorMessage: reason });
        expect(failed.getTextContent().split(reason)).toHaveLength(2);
        expect(failed.findByTestId('provider-error:agent_error')).toBeNull();
        await failed.unmount();

        const listed = await render({ phase: 'idle' });
        expect(listed.getTextContent()).toContain(reason);
        expect(listed.findByTestId('provider-error-action:agent_error')).toBeNull();
    });

    it('emits an exact native structured ref for native freeform entry', async () => {
        const onSelect = vi.fn();
        const screen = await renderScreen(
            <SessionModelPicker
                agentTargetKey="agent:happier.agent.codex/codex"
                nativeModels={[{ value: 'default', label: 'Automatic' }]}
                providerGroups={[]}
                providerProjectionAuthoritative
                selected={null}
                canEnterCustomNativeValue
                onSelect={onSelect}
            />,
        );
        await screen.pressByTestIdAsync('model-picker-overlay-custom');
        act(() => screen.changeTextByTestId('model-picker-overlay-custom-input', 'native-unlisted'));
        submitCustomModelValue(screen);
        expect(onSelect).toHaveBeenCalledWith({
            agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'native-unlisted',
        });
    });

    const freeformProviderGroup = (freeformPolicy: Readonly<{
        manualModelPolicy: 'allowed' | 'catalog-only';
        supportsFreeformModelIds: boolean;
    }>) => {
        const connectionId = ProviderConnectionIdSchema.parse('pc_freeform');
        const selected = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId: 'listed' } as const;
        return {
            connectionId,
            selected,
            group: {
                connectionId, providerName: 'Gateway', connectionName: 'Work',
                connectionRole: 'named' as const, connectionDisplayNameMode: 'custom' as const, connectionRevision: 1,
                authorization: { authorized: true as const },
                manualModelPolicy: freeformPolicy.manualModelPolicy,
                supportsFreeformModelIds: freeformPolicy.supportsFreeformModelIds,
                suppressedConnectedServiceIds: [], modelLoadAction: 'descriptor_absent' as const,
                rows: [{
                    ref: selected, descriptor: { id: 'listed', name: 'Listed' },
                    sources: { manual: false, static: true, probe: false }, confidence: 'verified_static' as const,
                    compatibility: {
                        result: { status: 'verified' as const, selectedProtocol: 'openai-responses' as const, evidence: { sourceUrls: ['https://example.test'], verifiedAt: '2026-07-12' } },
                        compatibilityFingerprint: 'compatibility:v1:freeform', confirmed: true,
                    },
                    endpointHealth: 'available' as const, catalog: { stale: false }, loadState: 'unknown' as const, visibility: 'visible' as const,
                }],
            },
        };
    };

    it('keeps the selected native account heading even when it is the only source', async () => {
        const render = (nativeSourceLabel?: string) => renderScreen(
            <SessionModelPicker
                agentTargetKey="agent:happier.agent.codex/codex"
                nativeModels={[{ value: 'default', label: 'Automatic' }]}
                providerGroups={[]}
                providerProjectionAuthoritative
                selected={null}
                canEnterCustomNativeValue
                nativeSourceLabel={nativeSourceLabel}
                onSelect={() => {}}
            />,
        );
        const customText = (screen: Awaited<ReturnType<typeof render>>) => {
            const node = screen.findByTestId('model-picker-overlay-custom');
            if (!node) return '';
            return node.findAll((child) => typeof child.props?.children === 'string')
                .map((child) => String(child.props.children)).join(' ');
        };
        const bare = await render();
        expect(bare.findByType(SelectionList).props.rootStep.sections[0].title).toBeUndefined();
        expect(customText(bare)).not.toContain(t('settingsProviders.models.builtIn'));
        expect(customText(bare)).toContain(t('agentInput.model.customDescription'));
        const sourced = await render('Codex · Work pool');
        expect(sourced.findByType(SelectionList).props.rootStep.sections[0].title).toBe('Codex · Work pool');
        expect(customText(sourced)).toContain('Codex · Work pool');
    });

    it('binds freeform entry to the exact selected Provider connection', async () => {
        const { connectionId, selected, group } = freeformProviderGroup({
            manualModelPolicy: 'allowed', supportsFreeformModelIds: true,
        });
        const onSelect = vi.fn();
        const screen = await renderScreen(
            <SessionModelPicker
                agentTargetKey="agent:happier.agent.codex/codex"
                nativeModels={[]}
                providerGroups={[group]}
                providerProjectionAuthoritative
                selected={selected}
                onSelect={onSelect}
            />,
        );
        await screen.pressByTestIdAsync('model-picker-overlay-custom');
        act(() => screen.changeTextByTestId('model-picker-overlay-custom-input', 'provider/unlisted'));
        submitCustomModelValue(screen);
        expect(onSelect).toHaveBeenCalledWith({
            agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: connectionId, modelId: 'provider/unlisted',
        });
    });

    it('offers no custom model entry when the presentation restricts models to a list', async () => {
        const { selected, group } = freeformProviderGroup({
            manualModelPolicy: 'allowed', supportsFreeformModelIds: true,
        });
        // The underlying Provider permits custom ids; this presentation admits only listed choices.
        const restrictedProps = { canEnterCustomValue: false };
        const screen = await renderScreen(
            <SessionModelPicker
                {...restrictedProps}
                agentTargetKey="agent:happier.agent.codex/codex"
                nativeModels={[{ value: 'native', label: 'Native' }]}
                canEnterCustomNativeValue
                providerGroups={[group]}
                providerProjectionAuthoritative
                selected={selected}
                onSelect={() => {}}
            />,
        );

        expect(screen.findAllByProps({ testID: 'model-picker-overlay-custom' })).toHaveLength(0);
        await screen.unmount();
    });

    // Offering the entry is a promise the launch owner has to keep: an id the
    // two-sided policy refuses is rejected at spawn as `provider_model_not_found`,
    // so the picker must not offer custom entry when either side is closed.
    it.each([
        ['the Provider refuses manual ids', { manualModelPolicy: 'catalog-only' as const, supportsFreeformModelIds: true }],
        ['the Agent refuses unverifiable ids', { manualModelPolicy: 'allowed' as const, supportsFreeformModelIds: false }],
    ])('offers no freeform entry on the selected connection when %s', async (_label, freeformPolicy) => {
        const { selected, group } = freeformProviderGroup(freeformPolicy);
        const screen = await renderScreen(
            <SessionModelPicker
                agentTargetKey="agent:happier.agent.codex/codex"
                nativeModels={[]}
                providerGroups={[group]}
                providerProjectionAuthoritative
                selected={selected}
                onSelect={() => {}}
            />,
        );

        expect(screen.findAllByProps({ testID: 'model-picker-overlay-custom' })).toHaveLength(0);
    });

    it('does not guess a freeform target when multiple Provider connections are eligible', async () => {
        const makeGroup = (connectionId: string) => ({
            connectionId: ProviderConnectionIdSchema.parse(connectionId),
            providerName: 'Gateway', connectionName: connectionId,
            connectionRole: 'named' as const, connectionDisplayNameMode: 'custom' as const, connectionRevision: 1,
            authorization: { authorized: true as const }, manualModelPolicy: 'allowed' as const,
            supportsFreeformModelIds: true, suppressedConnectedServiceIds: [], modelLoadAction: 'descriptor_absent' as const,
            rows: [],
        });
        const screen = await renderScreen(
            <SessionModelPicker
                agentTargetKey="agent:happier.agent.codex/codex"
                nativeModels={[]}
                providerGroups={[makeGroup('pc_work'), makeGroup('pc_personal')]}
                providerProjectionAuthoritative
                selected={null}
                onSelect={() => {}}
            />,
        );

        expect(screen.findAllByProps({ testID: 'model-picker-overlay-custom' })).toHaveLength(0);
    });

    it.each(['error', 'refresh'] as const)('keeps a discovered native catalog independent of an unrelated Provider %s failure', async (failureKind) => {
        const connectionId = ProviderConnectionIdSchema.parse('pc_unrelated');
        const error = createProviderErrorV1('provider_endpoint_unreachable', { machineId: 'machine-a', connectionId });
        const nativeSelection = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'terra' };
        const content = (selected: typeof nativeSelection | { agentTargetKey: string; providerConnectionId: typeof connectionId; modelId: string }) => (
            <SessionModelPicker agentTargetKey={nativeSelection.agentTargetKey} declarationContext={{ kind: 'account' }}
                nativeModels={[{ value: 'terra', label: 'Terra' }]} providerGroups={[]}
                providerProjectionAuthoritative={failureKind === 'refresh'}
                projectionError={failureKind === 'error' ? error : null}
                projectionFailures={failureKind === 'refresh' ? [{ connectionId, error }] : []}
                selected={selected} onSelect={() => {}} />
        );
        const screen = await renderScreen(content(nativeSelection));
        expect(screen.findByTestId(`model-picker-overlay-option:${sessionModelSelectionKey(nativeSelection)}`)).not.toBeNull();
        expect(screen.findAllByType(ProviderErrorItems.type)).toHaveLength(0);
        // Selecting the failed Provider restores its own status; native rows do not conceal it.
        await screen.update(content({ ...nativeSelection, providerConnectionId: connectionId, modelId: 'provider-only-model' }));
        expect(screen.findAllByType(ProviderErrorItems.type).some(item => item.props.error === error)).toBe(true);
    });

    it.each(['loading', 'failed'] as const)('keeps an unrelated unreachable Provider out of the native catalog while its probe is %s', async (phase) => {
        const connectionId = ProviderConnectionIdSchema.parse('pc_unrelated');
        const error = createProviderErrorV1('provider_endpoint_unreachable', { machineId: 'machine-a', connectionId });
        const selected = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'terra' };
        const onSelect = vi.fn();
        const screen = await renderScreen(<SessionModelPicker agentTargetKey={selected.agentTargetKey}
            declarationContext={{ kind: 'account' }} nativeModels={[{ value: 'default', label: 'Automatic' }]}
            providerGroups={[]} providerProjectionAuthoritative={false}
            projectionError={error} projectionFailures={[{ connectionId, error }]}
            probe={phase === 'loading' ? { phase: 'loading' } : { phase: 'idle', failed: true }}
            selected={selected} onSelect={onSelect} />);

        expect(screen.findAllByType(ProviderErrorItems.type)).toHaveLength(0);
        expect(screen.findByType(SelectionList).props.selectedOptionId).toBe(sessionModelSelectionKey(selected));
        expect(screen.getTextContent()).toContain('Automatic');
        expect(onSelect).not.toHaveBeenCalled();
    });

    it('presents a first-load Provider projection error through the canonical retry owner', async () => {
        const retryProjection = vi.fn(async () => {});
        const error = createProviderErrorV1('provider_endpoint_unreachable', {
            machineId: 'machine-a',
        });
        const selected = {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: ProviderConnectionIdSchema.parse('pc_unreachable'),
            modelId: 'provider-only-model',
        } as const;
        const screen = await renderScreen(
            <SessionModelPicker
                agentTargetKey="agent:happier.agent.codex/codex"
                nativeModels={[{ value: 'default', label: 'Automatic' }]}
                providerGroups={[]}
                providerProjectionAuthoritative={false}
                projectionError={error}
                retryProjection={retryProjection}
                selected={selected}
                onSelect={() => {}}
            />,
        );

        const errorItems = screen.findByType(ProviderErrorItems.type);
        expect(errorItems.props.error).toBe(error);
        expect(errorItems.props.retry).toBeTypeOf('function');
        await act(async () => { await errorItems.props.retry(); });
        expect(retryProjection).toHaveBeenCalledOnce();
    });

    it('presents every connection refresh failure through the same retry owner', async () => {
        const retryProjection = vi.fn(async () => {});
        const failures = [
            {
                connectionId: ProviderConnectionIdSchema.parse('pc_secret'),
                error: createProviderErrorV1('provider_secret_missing', {
                    machineId: 'machine-a', connectionId: 'pc_secret',
                }),
            },
            {
                connectionId: ProviderConnectionIdSchema.parse('pc_endpoint'),
                error: createProviderErrorV1('provider_endpoint_unavailable', {
                    machineId: 'machine-a', connectionId: 'pc_endpoint',
                }),
            },
        ] as const;
        const screen = await renderScreen(
            <SessionModelPicker
                agentTargetKey="agent:happier.agent.codex/codex"
                nativeModels={[]}
                providerGroups={[]}
                providerProjectionAuthoritative
                projectionFailures={failures}
                retryProjection={retryProjection}
                selected={null}
                onSelect={() => {}}
            />,
        );

        const errorItems = screen.findAllByType(ProviderErrorItems.type);
        expect(errorItems.map((item) => item.props.error)).toEqual(failures.map((failure) => failure.error));
        await act(async () => { await errorItems[1]!.props.retry(); });
        expect(retryProjection).toHaveBeenCalledOnce();
    });

    it('closes the pane with unreachable sources, said once, instead of stacking them above the search', async () => {
        const failure = (id: string) => {
            const connectionId = ProviderConnectionIdSchema.parse(id);
            return { connectionId, error: createProviderErrorV1('provider_endpoint_unreachable', { machineId: 'machine-a', connectionId }) };
        };
        const screen = await renderScreen(
            <SessionModelPicker
                agentTargetKey="agent:happier.agent.codex/codex"
                nativeModels={[{ value: 'default', label: 'Automatic' }]}
                providerGroups={[]}
                providerProjectionAuthoritative
                projectionFailures={[failure('pc_edge'), failure('pc_staging')]}
                retryProjection={vi.fn(async () => {})}
                selected={null}
                onSelect={() => {}}
            />,
        );

        expect(screen.findByTestId('model-picker-overlay-summary')).toBeNull();
        const footer = screen.findByTestId('model-picker-overlay-notes');
        expect(footer?.findAllByType(ProviderErrorItems.type)).toHaveLength(1);
    });

    it('names the failing source on its failure line, never a bare "Provider is unreachable"', async () => {
        const { connectionId, providerGroups } = experimentalProviderGroup('pc_gateway_work');
        const screen = await renderScreen(
            <SessionModelPicker
                agentTargetKey="agent:happier.agent.codex/codex"
                nativeModels={[]}
                providerGroups={providerGroups}
                providerProjectionAuthoritative
                projectionFailures={[{
                    connectionId,
                    error: createProviderErrorV1('provider_endpoint_unavailable', { machineId: 'machine-a', connectionId }),
                }]}
                retryProjection={vi.fn(async () => {})}
                selected={null}
                onSelect={() => {}}
            />,
        );

        expect(screen.getTextContent()).toContain('Gateway · Work');
    });

    it('offers retry on the failure line when the header also has a refresh', async () => {
        const headerRefresh = vi.fn();
        const retryProjection = vi.fn(async () => {});
        const screen = await renderScreen(
            <SessionModelPicker
                agentTargetKey="agent:happier.agent.codex/codex"
                nativeModels={[{ value: 'default', label: 'Automatic' }]}
                providerGroups={[]}
                providerProjectionAuthoritative={false}
                projectionError={createProviderErrorV1('agent_timeout', { machineId: 'machine-a' })}
                retryProjection={retryProjection}
                probe={{ phase: 'idle', onRefresh: headerRefresh }}
                selected={null}
                onSelect={() => {}}
            />,
        );

        // A warning carries its next action on its own line (VISUAL-344 D17): the header's unlabelled refresh
        // does not say that it repairs this failure.
        await screen.pressByTestIdAsync('provider-error-action:agent_timeout');
        expect(retryProjection).toHaveBeenCalledOnce();
        expect(headerRefresh).not.toHaveBeenCalled();
    });

    it('keeps a favorite in the canonical unavailable group until its source recovers', async () => {
        const { selected, providerGroups } = experimentalProviderGroup('pc_favorite_recovery');
        const ready = createProviderModelProjectionGroupFixture(providerGroups[0]!);
        const refused = createProviderModelProjectionGroupFixture({ ...ready,
            authorization: { authorized: false, error: createProviderErrorV1('provider_endpoint_unreachable') },
        });
        const onSelect = vi.fn();
        const picker = (group: typeof ready) => <SessionModelPicker
            agentTargetKey={selected.agentTargetKey} declarationContext={{ kind: 'account' }}
            nativeModels={[{ value: 'ready-native', label: 'Ready native' }]}
            providerGroups={[group]} providerProjectionAuthoritative selected={selected}
            favoriteEntries={[{ ref: selected }]} onSelect={onSelect} />;
        const screen = await renderScreen(picker(ready));
        const optionId = `model-picker-overlay-option:${sessionModelSelectionKey(selected)}`;
        await screen.pressByTestIdAsync(optionId);
        expect(onSelect).toHaveBeenCalledWith(selected);

        await screen.update(picker(refused));
        const sections = screen.findByType(SelectionList).props.rootStep.sections;
        expect(sections.map((section: { id: string }) => section.id)).toEqual(['native', 'unavailable']);
        expect(sections[1]).toMatchObject({ collapsible: true, options: [{ disabled: true }] });

        await screen.update(picker(ready));
        expect(screen.findByType(SelectionList).props.rootStep.sections[0].id).toBe('favorites');
        onSelect.mockClear();
        await screen.pressByTestIdAsync(optionId);
        expect(onSelect).toHaveBeenCalledWith(selected);
    });

    it('names the saved source on each unavailable Favorite so same-model rows stay distinguishable', async () => {
        const removed = (connection: string) => ({
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: ProviderConnectionIdSchema.parse(connection),
            modelId: 'gpt-5',
        } as const);
        const screen = await renderScreen(
            <SessionModelPicker
                agentTargetKey="agent:happier.agent.codex/codex"
                nativeModels={[]}
                providerGroups={[]}
                providerProjectionAuthoritative
                selected={null}
                favoriteEntries={[
                    { ref: removed('pc_work'), label: 'GPT-5', sourceLabel: 'OpenRouter — Work' },
                    { ref: removed('pc_home'), label: 'GPT-5', sourceLabel: 'OpenRouter — Home' },
                ]}
                onToggleFavorite={() => {}}
                onSelect={() => {}}
            />,
        );

        const options = screen.findByType(SelectionList).props.rootStep.sections
            .flatMap((section: { options: readonly { label: string; disabled?: boolean; subtitle?: string }[] }) => section.options)
            .filter((option: { label: string }) => option.label === 'GPT-5');
        expect(options).toHaveLength(2);
        expect(options.every((option: { disabled?: boolean }) => option.disabled)).toBe(true);
        // The overlay draws an option's description as its row subtitle.
        expect(options.map((option: { subtitle?: string }) => option.subtitle)).toEqual([
            expect.stringContaining('OpenRouter — Work'),
            expect.stringContaining('OpenRouter — Home'),
        ]);
    });

    it('projects exact favorites as the first canonical section and keeps unavailable favorites removable', async () => {
        const available = {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: null,
            modelId: 'available',
        } as const;
        const unavailable = {
            agentTargetKey: 'agent:happier.agent.codex/codex',
            providerConnectionId: ProviderConnectionIdSchema.parse('pc_removed'),
            modelId: 'unavailable',
        } as const;
        const onToggleFavorite = vi.fn();
        const screen = await renderScreen(
            <SessionModelPicker
                agentTargetKey="agent:happier.agent.codex/codex"
                nativeModels={[{ value: 'available', label: 'Available model' }]}
                providerGroups={[]}
                providerProjectionAuthoritative
                selected={available}
                favoriteEntries={[
                    { ref: available, label: 'Stored available' },
                    { ref: unavailable, label: 'Stored unavailable' },
                ]}
                favoriteKeys={new Set([
                    JSON.stringify([available.agentTargetKey, available.providerConnectionId, available.modelId]),
                    JSON.stringify([unavailable.agentTargetKey, unavailable.providerConnectionId, unavailable.modelId]),
                ])}
                selectedOptionControls={[{
                    option: { id: 'reasoning_effort', name: 'Thinking', type: 'select', currentValue: 'high' },
                    effectiveValue: 'high',
                    isPending: false,
                }]}
                onToggleFavorite={onToggleFavorite}
                favoriteActionVisibility="all"
                onSelect={() => {}}
            />,
        );

        const rootStep = screen.findByType(SelectionList).props.rootStep;
        expect(rootStep.sections[0]).toMatchObject({
            id: 'favorites',
            title: 'Favorites',
            options: [
                { label: 'Available model', disabled: undefined },
                { label: 'Stored unavailable', disabled: true },
            ],
        });
        await screen.pressByTestIdAsync(
            `model-picker-overlay-option-favorite:${JSON.stringify([
                unavailable.agentTargetKey,
                unavailable.providerConnectionId,
                unavailable.modelId,
            ])}`,
        );
        expect(onToggleFavorite).toHaveBeenCalledWith(unavailable);
        await screen.pressByTestIdAsync(
            `model-picker-overlay-option-favorite:${JSON.stringify([
                available.agentTargetKey,
                available.providerConnectionId,
                available.modelId,
            ])}`,
        );
        expect(onToggleFavorite).toHaveBeenLastCalledWith(available, 'high');
    });

    it('says when a change applies on the running line the host supplies', async () => {
        const reported = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'gpt-5.6-sol' } as const;
        const screen = await renderScreen(
            <SessionModelApplyTimingContext.Provider
                value={{ timing: 'Applies from your next message', notes: ['Kept for resume'] }}
            >
                <SessionModelPicker
                    multiColumn
                    agentTargetKey="agent:happier.agent.codex/codex"
                    nativeModels={[{ value: 'gpt-5.6-sol', label: '5.6 Sol' }, { value: 'gpt-5.6-terra', label: '5.6 Terra' }]}
                    providerGroups={[]}
                    providerProjectionAuthoritative
                    selected={reported}
                    reportedModel={{ ref: reported, status: 'running' }}
                    onSelect={() => {}}
                />
            </SessionModelApplyTimingContext.Provider>,
        );

        // One line says what runs and when a change takes effect (the composer's own engine
        // pane says the same through AgentInput); the host's resume note stays a note.
        const text = screen.getTextContent();
        expect(text).toContain(`${t('agentInput.model.running', { model: '5.6 Sol' })} · Applies from your next message`);
        expect(text).toContain('Kept for resume');
    });
});
