import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { DEFAULT_SESSION_PRESET_ID } from '@happier-dev/protocol/profiles/visibilityV1';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { AuthoredAgentParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';
import { readAiLaunchProfileRecords } from '@happier-dev/protocol/profiles/read';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibrarySchemasV1';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { buildReviewStepsWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';

import { createDeferred, createMachineFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createArtifactListHttpResponse } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { resetAcpCatalogEngineForTests } from '@/sync/engine/settings/acpCatalogEngine';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { upsertRememberedEngineSelection } from '@/sync/domains/session/authoring/rememberedEngineSelections';
import { rememberLastUsedBackendSelection } from '@/sync/domains/state/newSessionTargetUiState';
import { storage } from '@/sync/domains/state/storageStore';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerRuntimeAvailability,
    publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { applyAcpCatalogSnapshot, resetAcpCatalogSnapshotsForTests } from '@/sync/store/settings/acpCatalogSnapshot';
import { t } from '@/text';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { PROFILE_REFERENCE_GUARD_ROUTE_V1, PROFILE_ROWS_ROUTE_V1, ProfileRecordV1Schema, ProfileRowsListResponseV1Schema } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1, ProfileTransferRowReadResponseV1Schema } from '@happier-dev/protocol/profiles/profileTransferV1';
import { useParticipantStartAsSections, useParticipantStartAsSources } from './useParticipantStartAs';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();

const scope = { serverId: 'focused-home', accountId: 'focused-account' };
const codex = { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex } as const;
const codexKey = buildBackendTargetKeyV2(codex);
const model = (modelId: string) => ({ v: 1 as const, updatedAt: 1, ref: { agentTargetKey: codexKey, providerConnectionId: null, modelId } });
let previousState = storage.getState();
let previousSnapshot = getAppliedActiveServerSnapshot();
let previousAvailable = isAppliedActiveServerRuntimeAvailable();

beforeAll(async () => { await loadSyncSingletonForTests(); });
beforeEach(() => {
    resetAcpCatalogEngineForTests();
    previousState = storage.getState();
    previousSnapshot = getAppliedActiveServerSnapshot();
    previousAvailable = isAppliedActiveServerRuntimeAvailable();
    publishAppliedActiveServerRuntimeAvailability(false);
    storage.getState().activateProfileScope(scope);
    publishAppliedActiveServerSnapshot({ serverId: scope.serverId, serverUrl: 'https://focused-home.test', generation: 1 });
    applyAcpCatalogSnapshot(scope, { status: 'ready', revision: 1, record: AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [] }) }, true);
    storage.setState({ settingsScope: scope, machineListByServerId: { [scope.serverId]: [createMachineFixture({ id: 'review-machine',
        metadata: { ...createMachineFixture().metadata!, displayName: 'Review computer' } })] } });
});
afterEach(async () => {
    await standardCleanup();
    rememberLastUsedBackendSelection(scope, { lastUsedAgent: null, lastUsedBackendTarget: null });
    resetAcpCatalogEngineForTests();
    resetAcpCatalogSnapshotsForTests();
    publishAppliedActiveServerRuntimeAvailability(false);
    storage.getState().clearProfileScope();
    storage.setState(previousState, true);
    publishAppliedActiveServerSnapshot(previousSnapshot, previousAvailable);
});

it('shows each preferred Agent’s saved permission in both Start as details', async () => {
    const { renderScreen } = await import('@/dev/testkit');
    const { renderSelectionListAccessory } = await import('@/components/ui/selectionList');
    const { NewSessionStartAsContent } = await import('@/components/sessions/new/startAs/NewSessionStartAsContent');
    const { HappierMetadata } = await import('@happier-dev/plugin-ui/presentation');
    const { getPermissionModeLabel } = await import('@/sync/domains/permissions/permissionModeOptions');
    const { useHomeAiLaunchProfiles } = await import('@/sync/store/useAiLaunchProfiles');
    const { projectAiLaunchProfileForLegacyUi } = await import('@/sync/domains/profiles/aiLaunchProfileCollection');
    const { applyProfileCatalogSnapshot, resetProfileCatalogSnapshotsForTests } = await import('@/sync/store/settings/profileCatalogSnapshot');
    const claudeKey = buildBackendTargetKeyV2({ kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.claude });
    const cases = [
        { id: 'readonly-preset', name: 'Claude inspection', target: claudeKey, expected: 'read-only' },
        { id: 'fullaccess-preset', name: 'Codex implementation', target: codexKey, expected: 'yolo' },
    ] as const;
    const records = cases.map(({ id, name, target }) => ({ revision: 1, record: ProfileRecordV1Schema.parse({
        v: 1, id, enabled: true, definition: { kind: 'inline', profile: {
            v: SESSION_PRESET_BODY_VERSION, id, name, preferredAgentTargetKey: target, createdAt: 1, updatedAt: 1,
            extraEnvironmentVariables: [], defaultPermissionModeByTargetKey: { [claudeKey]: 'read-only', [codexKey]: 'yolo' },
        } }, promptStack: [], secretBindings: {},
    }) }));
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    applyProfileCatalogSnapshot(lifetime.scope, {
        status: 'ready', source: 'destination', authority: 'active', records, diagnostics: [], referenceGuardRevision: 1,
        control: null, controlRevision: 'absent',
    }, true);
    onTestFinished(resetProfileCatalogSnapshotsForTests);
    function SessionStartAs() {
        const customProfiles = useHomeAiLaunchProfiles(lifetime.scope).map(projectAiLaunchProfileForLegacyUi);
        return <NewSessionStartAsContent maxHeight={640} presentation="sheet" requestClose={() => {}}
            serverId={lifetime.scope.serverId} profilesListProps={{
                customProfiles, favoriteProfileIds: [], onFavoriteProfileIdsChange: () => {},
                selectedProfileId: null, machineId: 'review-machine',
            }} />;
    }
    const session = await renderScreen(<SessionStartAs />);
    const placement = { executionTarget: { serverId: lifetime.scope.serverId, machineId: 'review-machine' },
        directory: { kind: 'path', path: '/project' } } as const;
    const participant = await renderHook(() => {
        const sources = useParticipantStartAsSources(lifetime, placement.executionTarget.machineId);
        return useParticipantStartAsSections({ sources, kinds: ['preset'], placement }, '', [], () => {})[0]?.section;
    });
    const metadata = (screen: Awaited<ReturnType<typeof renderScreen>>) =>
        screen.root.findAllByType(HappierMetadata).flatMap(node => node.props.entries ?? []);
    const expected = cases.map(({ expected }) => getPermissionModeLabel(expected));
    const permissionLabel = t('newSession.startAs.permission');
    const sessionPermissions: unknown[] = [];
    const participantPermissions: unknown[] = [];
    for (const { id } of cases) {
        await session.pressByTestIdAsync(`start-as-row:preset:${id}:details`);
        sessionPermissions.push(metadata(session).find(entry => entry.label === permissionLabel)?.value);
        await session.pressByTestIdAsync('start-as-details.back');
        const section = participant.getCurrent();
        if (section?.kind !== 'static') throw new Error('Expected the participant Preset list');
        const option = section.options.find(row => row.id === `preset:${id}`);
        if (!option || !('detailContent' in option) || !option.detailContent) throw new Error('Expected Preset details');
        const details = await renderScreen(<>{renderSelectionListAccessory(option.detailContent)}</>);
        participantPermissions.push(metadata(details).find(entry => entry.label === permissionLabel)?.value);
        await details.unmount();
    }
    expect({ session: sessionPermissions, participant: participantPermissions })
        .toEqual({ session: expected, participant: expected });
    await participant.unmount();
    await session.unmount();
});

it('names a Preset without its own Agent by the Agent and model its start takes: the ones used last, an own default model first', async () => {
    rememberLastUsedBackendSelection(scope, { lastUsedAgent: 'codex', lastUsedBackendTarget: codex });
    storage.setState(state => ({ authoringMemory: { ...state.authoringMemory, currentRememberedEngineSelectionsByScopeV1: upsertRememberedEngineSelection({
        selectionsByScope: {}, serverId: scope.serverId, backendTarget: codex, selection: { modelSelection: model('used-last') }, updatedAt: 1 }) } }));
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    const hook = await renderHook(() => useParticipantStartAsSources(lifetime, 'review-machine'));
    const start = () => hook.getCurrent()?.presetStart(DEFAULT_SESSION_PRESET_ID, 'review-machine')?.label;
    const named = (modelId: string) => t('workflows.start.participantModel', { agent: joinHappierFacts('Codex', modelId), machine: 'Review computer' });
    expect(start()).toBe(named('used-last'));
    await act(async () => storage.setState(state => ({ settings: { ...state.settings,
        providerDefaultModelSelectionsByAgentTargetKeyV1: { [codexKey]: model('own-default') } } })));
    expect(start()).toBe(named('own-default'));
    const placement = { executionTarget: { serverId: scope.serverId, machineId: 'review-machine' },
        directory: { kind: 'path', path: '/project' } } as const;
    const search = await renderHook((query: string) => {
        const sources = useParticipantStartAsSources(lifetime, placement.executionTarget.machineId);
        return useParticipantStartAsSections({ sources, kinds: ['preset'], placement }, query, [], () => {})[0]?.section;
    }, { initialProps: '' });
    for (const query of ['', 'Review computer', 'own-default']) {
        await search.rerender(query);
        const section = search.getCurrent();
        if (section?.kind !== 'static') throw new Error('Expected Preset options');
        expect(section.options).toContainEqual(expect.objectContaining({
            id: `preset:${DEFAULT_SESSION_PRESET_ID}`, subtitle: named('own-default'),
        }));
    }
    await search.unmount();
    await hook.unmount();
});

it('keeps a saved Preset pending until its Home can read the catalog', async () => {
    const finishFirstRead = createDeferred<void>();
    onTestFinished(() => finishFirstRead.resolve());
    let fail = true;
    const claude = { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.claude } as const;
    const roleOverride = { roleId: 'builder', engine: { agentTargetKey: buildBackendTargetKeyV2(claude) },
        workspaceWrites: 'deny' as const };
    const promptLibrary = createPromptLibraryCatalogBoundary();
    const profile = ProfileRecordV1Schema.parse({ v: 1, id: 'saved-preset', enabled: true,
        convertedSetup: { startsAs: { kind: 'role', roleId: roleOverride.roleId } },
        definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: 'saved-preset', name: 'Recovered review Preset',
            extraEnvironmentVariables: [], createdAt: 1, updatedAt: 1 } }, promptStack: [], secretBindings: {} });
    const explicit = ProfileRecordV1Schema.parse({ ...profile, id: 'explicit-preset', definition: {
        kind: 'inline', profile: { ...('profile' in profile.definition ? profile.definition.profile : {}),
            id: 'explicit-preset', name: 'Explicit review Preset', preferredAgentTargetKey: codexKey },
    } });
    const presets = [profile, explicit];
    const transfer = ProfileTransferRowReadResponseV1Schema.parse({ status: 'present', revision: 1, content: { t: 'plain', v: {
        v: 1, phase: 'active', sourceSettingsVersion: 1, migratedLogicalRevision: 1,
        inventory: presets.map(preset => ({ kind: 'account_row', id: preset.id, revision: 1 })),
    } } });
    const rows = ProfileRowsListResponseV1Schema.parse({ status: 'listed', nextCursor: null, complete: true, diagnostics: [],
        referenceGuardRevision: 1, transferControl: transfer, rows: presets.map(preset => ({ id: preset.id, revision: 1, content: { t: 'plain', v: preset } })),
    });
    const connection = await restoreServerAccountForTest({
        serverUrl: 'https://participant-presets.test', accountId: 'reviewer',
        request: async input => {
            const url = new URL(String(input));
            const path = url.pathname;
            if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v2/account/settings') return Response.json({ version: 1, content: { t: 'plain', v: {} } });
            if (path === '/v2/account/settings/history') return Response.json({ snapshots: [] });
            if (path === '/v1/artifacts') return createArtifactListHttpResponse(url, []);
            if (path === PROMPT_LIBRARY_ROWS_ROUTE_V1) return promptLibrary.handle(path);
            if (path === `${PROMPT_LIBRARY_ROWS_ROUTE_V1}/role-overrides`) return Response.json({
                status: 'present', revision: 1, content: { t: 'plain', v: {
                    key: 'role-overrides', value: { v: 1, overrides: { [roleOverride.roleId]: roleOverride } },
                } },
            });
            if (path === PROFILE_ROWS_ROUTE_V1) {
                if (!fail) return Response.json(rows);
                await finishFirstRead.promise;
                return new Response(null, { status: 503 });
            }
            if (path === PROFILE_TRANSFER_ROUTE_V1) return Response.json(transfer);
            if (path === PROFILE_REFERENCE_GUARD_ROUTE_V1) return Response.json({ status: 'ready', revision: 1 });
            return null;
        },
    });
    onTestFinished(connection.dispose);
    const lifetime = captureActiveServerAccountScopeLifetime()!;
    rememberLastUsedBackendSelection(lifetime.scope, { lastUsedAgent: 'codex', lastUsedBackendTarget: codex });
    onTestFinished(() => rememberLastUsedBackendSelection(lifetime.scope, { lastUsedAgent: null, lastUsedBackendTarget: null }));
    applyAcpCatalogSnapshot(lifetime.scope, {
        status: 'ready', revision: 1, record: AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [] }),
    }, true);
    storage.setState({ machineListByServerId: { [lifetime.scope.serverId]: [createMachineFixture({ id: 'review-machine',
        metadata: { ...createMachineFixture().metadata!, displayName: 'Review computer' } })] } });
    const placement = { executionTarget: { serverId: lifetime.scope.serverId, machineId: 'review-machine' },
        directory: { kind: 'path', path: '/project' } } as const;
    const choose = vi.fn<(selection: AuthoredAgentParticipantSelectionV1) => void>();
    const selected = { kind: 'agent', choice: { kind: 'preset', presetId: 'saved-preset', presetName: 'Saved review Preset' }, placement } as const;
    const hook = await renderHook(() => {
        const sources = useParticipantStartAsSources(lifetime, placement.executionTarget.machineId);
        return useParticipantStartAsSections({ sources, kinds: ['preset'], placement, includePresetEngineFallback: true }, '', [selected], choose)[0]?.section;
    });
    const section = () => {
        const value = hook.getCurrent();
        if (value?.kind !== 'static') throw new Error('Expected the Preset section');
        return value;
    };
    expect(section().status?.kind).toBe('loading');
    expect(section().options.find(option => option.id === 'preset:saved-preset')).toBeUndefined();
    await act(async () => finishFirstRead.resolve());
    await vi.waitFor(() => expect(section().status).toMatchObject({ kind: 'failed', retry: { onPress: expect.any(Function) } }));
    expect(section().options.find(option => option.id === 'preset:saved-preset')).toBeUndefined();

    fail = false;
    await act(async () => {
        const status = section().status;
        if (status?.kind === 'failed') status.retry?.onPress();
    });
    await vi.waitFor(() => expect(section().options.find(option => option.id === 'preset:saved-preset'))
        .toMatchObject({ label: 'Recovered review Preset', pick: true }));
    expect(section().status).toBeUndefined();
    const option = (id: string) => section().options.find(row => row.id === `preset:${id}`);
    const named = (agent: string) => t('workflows.start.participantModel', { agent, machine: 'Review computer' });
    await vi.waitFor(() => expect(option(profile.id)?.subtitle).toBe(named('Claude')));
    expect(option(explicit.id)?.subtitle).toBe(named('Codex'));

    for (const [preset, target] of [[profile, claude], [explicit, codex]] as const) {
        const picked = option(preset.id);
        if (!picked || !('onSelect' in picked) || !picked.onSelect) throw new Error('Expected a selectable Preset');
        choose.mockClear();
        const onSelect = picked.onSelect;
        await act(async () => { onSelect(); });
        const reviewer = choose.mock.calls[0]?.[0];
        expect(reviewer?.choice).toMatchObject({ kind: 'preset', presetId: preset.id });
        const authored = buildReviewStepsWorkflowV1(ReviewStartInputSchema.parse({
            instructions: 'Check the changes.', scope: 'repository', reviewers: [reviewer],
        }), { reviewId: 'review', roundOrdinal: 1 });
        const opened = readAiLaunchProfileRecords(presets).entries.find(entry => entry.kind !== 'opaque' && entry.profile.id === preset.id);
        const admitted = await materializeWorkflowAcceptedSnapshotV1({
            definition: authored.definition, admission: { kind: 'user' },
            context: { source: { kind: 'inline' }, inputs: authored.inputs, machineId: 'review-machine',
                executionTarget: { kind: 'session' }, origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } },
                workspaceTarget: { project: { machineId: 'review-machine', directory: '/project', checkoutRootPath: '/project' } } },
            effects: { resolveTargetAvailability: async () => true,
                readLaunchProfile: async id => id === preset.id && opened && opened.kind !== 'opaque' ? opened.profile : null,
                readRoleSelection: async () => ({ settingsOverrides: { [roleOverride.roleId]: roleOverride } }),
                readDefaultSessionAgentTarget: async () => codex,
                readActionContract: async id => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(id)))),
            },
        });
        if (!admitted.ok) throw new Error(`Review admission failed: ${admitted.error.code}`);
        const leaf = admitted.snapshot.materializedLeaves.find(candidate => candidate.blockId === 'step-1-reviewer-1');
        expect(leaf).toMatchObject({ participantBindings: { selections: [
            { participant: { kind: 'model', launch: { agentTarget: target } } },
        ] } });
    }
    await hook.unmount();
});
