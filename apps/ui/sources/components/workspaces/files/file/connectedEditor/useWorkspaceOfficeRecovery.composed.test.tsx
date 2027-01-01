import { afterEach, expect, it, vi } from 'vitest';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { PluginProjectedActionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionKey';
import { OpenableContentSaveRequestV1Schema } from '@happier-dev/protocol/plugins/openableContent';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import {
    ConnectedOfficeRecoveryDiscardInputSchema,
    ConnectedOfficeRecoveryReadInputSchema,
    OFFICE_EDITOR_RECOVERY_ACTIONS,
} from '@happier-dev/plugins-office-editor';

import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import type { PluginSurfaceOpenableContentBinding } from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { publishCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

import { useWorkspaceOfficeRecovery } from './useWorkspaceOfficeRecovery';

const daemonRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
    (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(daemonRpc));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const serverIdentityId = 'srv_office_draft';
const accountId = 'draft-requester';
const machineId = 'office-machine';
const source = { kind: 'workspaceFile', workspaceId: 'workspace', machineId, path: 'Board notes.docx' } as const;
const draft = { id: '60c79b91-3fce-4be4-8aff-5d119a5b111a', opened: {
    revision: `workspace-file:3:${'a'.repeat(64)}`, sha256: 'a'.repeat(64),
}, bytesBase64: 'AQID' };
const observedSha256 = 'b'.repeat(64);
const observedRevision = `workspace-file:3:${observedSha256}`;
const latest = { status: 'ready', sizeBytes: 3, revision: observedRevision, extension: 'docx',
    contentClass: 'binary', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' } as const;

afterEach(async () => {
    standardCleanup();
    daemonRpc.mockReset();
    await homes.reset();
});

async function arrange() {
    const serverId = resolveServerProfileScopeIdForIdentifier(await homes.addHome({
        name: 'Draft Home', serverUrl: 'https://office-draft.test', serverIdentityId, accountId,
        currentAccount: true, accountEncryptionMode: 'plain',
    }));
    homes.answer(serverId, `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']}`, {
        body: { availabilityCursor: 1, snapshots: [], inventoryComplete: true, releases: [] },
    });
    homes.answer(serverId, `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']}`, {
        body: { availabilityCursor: 1, pluginIds: [], failedPluginIds: [], intentReads: [{
            pluginId: OFFICE_EDITOR_RECOVERY_ACTIONS.inspect.pluginId,
            response: { availabilityCursor: 1, hostingCapability: { enabled: false },
                intent: null, release: null, uiArtifacts: [], packageAssets: [] },
        }] },
    });
    const events: string[] = [];
    let retained = true;
    const discard = vi.fn<() => boolean>(() => true);
    const beforeInspect = vi.fn<() => Promise<void>>(async () => {});
    await answerExternalActionAccountForHome(homes, serverId, { actionId: ACTION_INVOKE_ACTION_ID_V1, tokenEpoch: 0, machineId,
        installationId: 'office-machine-installation',
        async execute(input) {
            const request = ActionInvokeInputSchema.parse(input);
            if (request.action.localId === OFFICE_EDITOR_RECOVERY_ACTIONS.inspect.localId) {
                const exact = ConnectedOfficeRecoveryReadInputSchema.parse(request.input);
                expect(exact).toMatchObject({ observedSha256, observedRevision, source });
                events.push(exact.recovery.id ? 'read held draft' : 'discover draft');
                await beforeInspect();
                return retained ? { kind: 'connected_recovery', recovery: draft } : { kind: 'no_connected_recovery' };
            }
            expect(request.action).toEqual(OFFICE_EDITOR_RECOVERY_ACTIONS.discard);
            expect(ConnectedOfficeRecoveryDiscardInputSchema.parse(request.input)).toEqual({
                observedSha256, observedRevision, source, discardRecovery: { id: draft.id },
            });
            events.push('discard draft');
            if (discard()) {
                retained = false;
                return { kind: 'connected_recovery_discarded' };
            }
            return { kind: 'anything_else' };
        },
    });
    await publishMachineInventoryForTest({ serverId, accountId }, [
        createHydratedPlainMachineFixture({ id: machineId, accountId, machine: { active: true, activeAt: Date.now() } }),
    ]);
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const requester = captureActiveServerAccountScopeLifetime();
    expect(requester?.scope).toEqual({ serverId, accountId });
    const actionsById = Object.fromEntries(Object.values(OFFICE_EDITOR_RECOVERY_ACTIONS).map(action => {
        const inspect = action === OFFICE_EDITOR_RECOVERY_ACTIONS.inspect;
        const declaration = PluginProjectedActionV2Schema.parse({ id: action.localId, pluginId: action.pluginId,
            title: action.localId, scopes: ['global', 'machine'], surfaces: ['ui'], execution: { target: 'daemon' },
            ...(!inspect ? { confirmation: { title: { key: 'plugins.officeEditor.discardDraft', fallback: 'Discard draft?' }, mountedReview: 'exact_input' } } : {}),
            dangerLevel: inspect ? 'safe' : 'writesLocal', readOnly: inspect, returnsContent: inspect ? 'files' : 'none', occurrenceId: 'office:draft', available: true });
        return [buildQualifiedPluginContributionKey(action), { ...declaration, executionOrigin: { serverIdentityId,
            materializationRef: { machineId, pluginId: action.pluginId, materializationId: 'current' } } }];
    }));
    daemonRpc.mockImplementation(async (request: { method: string; machineId: string }) => {
        expect(request.machineId).toBe(machineId);
        if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
            return { protocolVersion: 1, projection: { v: 2, generation: 1, actionsById } };
        }
        if (request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
            return { ok: true, inputSchema: { type: 'object' }, outputSchema: { type: 'object' } };
        }
        throw new Error(`Unanswered Machine request: ${request.method}`);
    });
    const withdraw = publishCommittedAppShellPluginUiProjection(() => EMPTY_PLUGIN_UI_PROJECTION);
    const onRefresh = vi.fn(async () => { events.push('refresh viewer'); });
    const copy = vi.fn<NonNullable<PluginSurfaceOpenableContentBinding['save']>>(async (payload) => {
        const parsed = OpenableContentSaveRequestV1Schema.parse(payload);
        expect(parsed).toMatchObject({ as: 'copy', expectedRevision: observedRevision, base64: draft.bytesBase64 });
        events.push('save copy');
        return { status: 'saved', revision: 'new-copy' };
    });
    const read = vi.fn<PluginSurfaceOpenableContentBinding['read']>(async ({ expectedRevision }) => {
        expect(expectedRevision).toBe(observedRevision);
        return { status: 'ready', revision: observedRevision, content: { kind: 'base64', base64: 'BAUG' } };
    });
    const binding = {
        ref: { kind: 'workspaceFile', handle: 'page-content' } as const,
        stat: async () => latest,
        read,
        save: copy,
    } satisfies PluginSurfaceOpenableContentBinding;
    const props = { binding, source, machineId, requester, onRefresh, hasEditorConnection: true, recoveryId: undefined as string | undefined };
    return { beforeInspect, copy, discard, events, onRefresh, props, read, withdraw };
}

it('discovers a refused draft again on reopening and copies only its freshly read bytes before discarding', async () => {
    const fixture = await arrange();
    try {
        const first = await renderHook(useWorkspaceOfficeRecovery, { initialProps: { ...fixture.props, recoveryId: draft.id } });
        await vi.waitFor(() => expect(first.getCurrent()).toMatchObject({ error: null, recovery: { draft } }));
        await first.unmount();
        const reopened = await renderHook(useWorkspaceOfficeRecovery, { initialProps: fixture.props });
        await vi.waitFor(() => expect(reopened.getCurrent().recovery).toMatchObject({
            draft, latest: { stat: latest, content: { kind: 'base64', base64: 'BAUG' } },
        }));
        await act(async () => reopened.getCurrent().saveCopy());
        expect(fixture.events).toEqual(['read held draft', 'discover draft', 'read held draft', 'save copy', 'discard draft']);
        expect(reopened.getCurrent()).toMatchObject({ error: null, recovery: null, resolvedRecoveryId: draft.id });
        await reopened.unmount();
        const settled = await renderHook(useWorkspaceOfficeRecovery, { initialProps: fixture.props });
        await vi.waitFor(() => expect(fixture.events.at(-1)).toBe('discover draft'));
        expect(settled.getCurrent().recovery).toBeNull();
    } finally { fixture.withdraw(); }
});

it('still offers the held draft when its suspended App tab is shown again', async () => {
    const fixture = await arrange();
    let shown = true;
    try {
        const hook = await renderHook(useWorkspaceOfficeRecovery, { initialProps: fixture.props,
            wrapper: ({ children }) => <RetainedPanelSurface isActive={shown} suspendWhenHidden>{children}</RetainedPanelSurface> });
        await vi.waitFor(() => expect(hook.getCurrent().recovery).toMatchObject({ draft }));
        shown = false;
        await hook.rerender();
        shown = true;
        await hook.rerender();
        expect(hook.getCurrent().recovery).toMatchObject({ draft });
        await act(async () => hook.getCurrent().saveCopy());
        expect(hook.getCurrent()).toMatchObject({ error: null, recovery: null, resolvedRecoveryId: draft.id });
    } finally { fixture.withdraw(); }
});

it('keeps the recovery when saving or discarding fails and refreshes only after an explicit discard succeeds', async () => {
    const fixture = await arrange();
    try {
        const hook = await renderHook(useWorkspaceOfficeRecovery, { initialProps: fixture.props });
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ error: null, recovery: { draft } }));
        fixture.copy.mockResolvedValueOnce({ status: 'refused', errorCode: 'permission_denied' });
        await act(async () => hook.getCurrent().saveCopy());
        expect(hook.getCurrent()).toMatchObject({ error: { step: 'copy', code: 'permission_denied' }, recovery: { draft } });
        expect(fixture.events).not.toContain('discard draft');

        fixture.discard.mockReturnValueOnce(false);
        await act(async () => hook.getCurrent().useNewest());
        expect(hook.getCurrent()).toMatchObject({ error: { step: 'discard', code: 'invalid_action_output' }, recovery: { draft } });
        expect(fixture.onRefresh).not.toHaveBeenCalled();

        fixture.read.mockResolvedValueOnce({ status: 'unavailable', errorCode: 'workspace_unavailable' });
        await act(async () => hook.getCurrent().useNewest());
        expect(hook.getCurrent()).toMatchObject({ error: { step: 'refresh', code: 'workspace_unavailable' }, recovery: { draft } });
        expect(fixture.events.at(-1)).toBe('discard draft');
        expect(fixture.onRefresh).not.toHaveBeenCalled();

        await act(async () => hook.getCurrent().useNewest());
        expect(fixture.events.slice(-2)).toEqual(['discard draft', 'refresh viewer']);
        expect(hook.getCurrent()).toMatchObject({ error: null, recovery: null, resolvedRecoveryId: draft.id });
    } finally { fixture.withdraw(); }
});

it('keeps an ordinary file page quiet when background draft discovery cannot read the newest edition', async () => {
    const fixture = await arrange();
    try {
        const stat = vi.fn<PluginSurfaceOpenableContentBinding['stat']>(async () => ({
            status: 'unavailable', errorCode: 'workspace_unavailable',
        }));
        const props = { ...fixture.props, binding: { ...fixture.props.binding, stat } };
        const hook = await renderHook(useWorkspaceOfficeRecovery, { initialProps: props });
        await act(async () => { await vi.waitFor(() => expect(stat).toHaveBeenCalled()); });
        expect(hook.getCurrent()).toMatchObject({ error: null, recovery: null });
    } finally { fixture.withdraw(); }
});

it('retires a late draft read when an Account changes while opening the comparison', async () => {
    const fixture = await arrange();
    const delayed = createDeferred<void>();
    fixture.beforeInspect.mockReturnValueOnce(delayed.promise);
    try {
        const hook = await renderHook(useWorkspaceOfficeRecovery, { initialProps: fixture.props });
        await vi.waitFor(() => expect(fixture.events).toEqual(['discover draft']));
        await act(async () => {
            await homes.switchAccount(fixture.props.requester!.scope.serverId, 'another-account');
            delayed.resolve();
        });
        expect(hook.getCurrent().recovery).toBeNull();
        await act(async () => hook.getCurrent().saveCopy());
        expect(fixture.copy).not.toHaveBeenCalled();
    } finally { fixture.withdraw(); }
});


it('asks for neither an extra stat nor a draft until an editor connection becomes selectable', async () => {
    const fixture = await arrange();
    try {
        const stat = vi.fn(fixture.props.binding.stat);
        const props = { ...fixture.props, binding: { ...fixture.props.binding, stat } };
        const hook = await renderHook(useWorkspaceOfficeRecovery, { initialProps: { ...props, hasEditorConnection: false } });
        expect(stat).not.toHaveBeenCalled();
        expect(fixture.events).toEqual([]);
        await hook.rerender(props);
        await vi.waitFor(() => expect(hook.getCurrent().recovery).toMatchObject({ draft }));
        expect(stat).toHaveBeenCalledOnce();
        expect(fixture.events).toEqual(['discover draft']);
    } finally { fixture.withdraw(); }
});
