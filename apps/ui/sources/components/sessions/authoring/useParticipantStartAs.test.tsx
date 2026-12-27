import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { DEFAULT_SESSION_PRESET_ID } from '@happier-dev/protocol/profiles/visibilityV1';

import { createDeferred, createMachineFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createArtifactListHttpResponse } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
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
});

it('keeps a saved Preset pending until its Home can read the catalog', async () => {
    const finishFirstRead = createDeferred<void>();
    onTestFinished(() => finishFirstRead.resolve());
    let fail = true;
    const profile = ProfileRecordV1Schema.parse({ v: 1, id: 'saved-preset', enabled: true,
        definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: 'saved-preset', name: 'Recovered review Preset',
            extraEnvironmentVariables: [], createdAt: 1, updatedAt: 1 } }, promptStack: [], secretBindings: {} });
    const transfer = ProfileTransferRowReadResponseV1Schema.parse({ status: 'present', revision: 1, content: { t: 'plain', v: {
        v: 1, phase: 'active', sourceSettingsVersion: 1, migratedLogicalRevision: 1,
        inventory: [{ kind: 'account_row', id: profile.id, revision: 1 }],
    } } });
    const rows = ProfileRowsListResponseV1Schema.parse({ status: 'listed', nextCursor: null, complete: true, diagnostics: [],
        referenceGuardRevision: 1, transferControl: transfer, rows: [{ id: profile.id, revision: 1, content: { t: 'plain', v: profile } }],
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
    const placement = { executionTarget: { serverId: lifetime.scope.serverId, machineId: 'review-machine' }, directory: { kind: 'managed' } } as const;
    const selected = { kind: 'agent', choice: { kind: 'preset', presetId: 'saved-preset', presetName: 'Saved review Preset' }, placement } as const;
    const hook = await renderHook(() => {
        const sources = useParticipantStartAsSources(lifetime, placement.executionTarget.machineId);
        return useParticipantStartAsSections({ sources, kinds: ['preset'], placement }, '', [selected], () => {})[0]?.section;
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
    await hook.unmount();
});
