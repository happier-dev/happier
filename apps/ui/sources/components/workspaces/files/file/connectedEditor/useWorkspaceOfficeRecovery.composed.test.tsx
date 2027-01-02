import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { WorkspaceRefV1Schema } from '@happier-dev/protocol/workspaces/workspaceRefV1';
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
    type OfficeEditorOpenInput,
} from '@happier-dev/plugins-office-editor';

import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import type { PluginSurfaceOpenableContentBinding } from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import { act, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { encodeBase64 } from '@/encryption/base64';
import { hashArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { registerMountedWorkspaceAction } from '@/components/appShell/workspace/workspaceActionRuntime';
import { readPresentationNotices, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { publishCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { t } from '@/text';

import { ConnectedEditorNewsLine } from './ConnectedEditorNewsLine';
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
const projectSource = { kind: 'workspaceFile', workspaceId: 'workspace', machineId, path: 'minutes/Board notes.docx' } as const;
const keptSource: Extract<OfficeEditorOpenInput['source'], { kind: 'artifact' }> = { kind: 'artifact', artifactId: 'board-notes', revision: '3' };
const draft = { id: '60c79b91-3fce-4be4-8aff-5d119a5b111a', opened: {
    revision: `workspace-file:3:${'a'.repeat(64)}`, sha256: 'a'.repeat(64),
}, bytesBase64: 'AQID' };
const observedSha256 = 'b'.repeat(64);
const latest = { status: 'ready', sizeBytes: 3, revision: `workspace-file:3:${observedSha256}`, extension: 'docx',
    contentClass: 'binary', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' } as const;

afterEach(async () => {
    standardCleanup();
    retirePresentationNotice();
    storage.getState().clearProjectAccountRowsScope();
    daemonRpc.mockReset();
    await homes.reset();
});

type HeldDraft = typeof draft;

async function arrange(source: typeof projectSource | typeof keptSource = projectSource, file?: ReturnType<typeof createSavedFile>) {
    const kept = source.kind === 'artifact';
    // What the page calls this edition, and what its computer calls it.
    const pageRevision = kept ? `artifact:3:${observedSha256}` : latest.revision;
    const observedRevision = kept ? '3' : latest.revision;
    const held: HeldDraft = file?.held ?? draft;
    const head = () => file?.head() ?? { observedSha256, observedRevision, source };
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
                expect(exact).toMatchObject(head());
                events.push(exact.recovery.id ? 'read held draft' : 'discover draft');
                await beforeInspect();
                return retained ? { kind: 'connected_recovery', recovery: held } : { kind: 'no_connected_recovery' };
            }
            expect(request.action).toEqual(OFFICE_EDITOR_RECOVERY_ACTIONS.discard);
            expect(ConnectedOfficeRecoveryDiscardInputSchema.parse(request.input)).toEqual({
                ...head(), discardRecovery: { id: held.id },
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
        expect(parsed).toMatchObject({ as: 'copy', expectedRevision: pageRevision, base64: draft.bytesBase64 });
        events.push('save copy');
        return { status: 'saved', revision: 'new-copy' };
    });
    const read = vi.fn<PluginSurfaceOpenableContentBinding['read']>(async ({ expectedRevision }) => {
        expect(expectedRevision).toBe(pageRevision);
        return { status: 'ready', revision: pageRevision, content: { kind: 'base64', base64: 'BAUG' } };
    });
    const binding = {
        ref: { kind: 'workspaceFile', handle: 'page-content' } as const,
        stat: async () => ({ ...latest, revision: pageRevision }),
        read,
        save: copy,
        ...file?.content,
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

async function offeredDraft(fixture: Awaited<ReturnType<typeof arrange>>) {
    const hook = await renderHook(useWorkspaceOfficeRecovery, { initialProps: fixture.props });
    await vi.waitFor(() => expect(hook.getCurrent().recovery).toMatchObject({ draft }));
    return hook;
}

/** What the App's own window is asked to open. */
function watchOpened() {
    const opened = vi.fn();
    onTestFinished(registerMountedWorkspaceAction(async ({ input }) => {
        opened(input);
        return { ok: true };
    }));
    return opened;
}

it.each([
    { copied: { name: 'Board notes (copy 2).docx' }, path: 'minutes/Board notes (copy 2).docx' },
    { copied: { name: 'Board notes (copy).docx', topFolder: true as const }, path: 'Board notes (copy).docx' },
])('names the copy a Project got, $path, and opens it', async ({ copied, path }) => {
    const fixture = await arrange();
    const opened = watchOpened();
    const { serverId } = fixture.props.requester!.scope;
    await act(async () => applyProjectAccountRowsFixture(storage, { workspaceRefs: [WorkspaceRefV1Schema.parse({
        id: projectSource.workspaceId, serverId, machineId, rootPath: '/work/clay', createdAtMs: 1,
    })] }));
    fixture.copy.mockResolvedValueOnce({ status: 'saved', revision: 'new-copy', ...copied });
    try {
        const hook = await offeredDraft(fixture);
        await act(async () => hook.getCurrent().saveCopy());
        // The notice belongs to the App, not to the page that asked for the copy.
        await hook.unmount();
        expect(readPresentationNotices()).toMatchObject([{ severity: 'info',
            message: `Saved as ${copied.name}`, emphasis: copied.name, action: { label: 'Open' } }]);
        await act(async () => readPresentationNotices()[0]!.action!.run());
        await vi.waitFor(() => expect(opened).toHaveBeenCalledWith({
            resource: { kind: 'workspace_file', workspaceId: projectSource.workspaceId, machineId, path },
        }));
    } finally { fixture.withdraw(); }
});

it('names the copy of a kept file and opens its own page', async () => {
    const fixture = await arrange(keptSource);
    const opened = watchOpened();
    fixture.copy.mockImplementationOnce(async (_request, options) => {
        options?.onArtifactCopy?.('copied-notes');
        return { status: 'saved', revision: 'new-copy', name: 'Board notes copy.docx' };
    });
    try {
        const hook = await offeredDraft(fixture);
        await act(async () => hook.getCurrent().saveCopy());
        await hook.unmount();
        expect(readPresentationNotices()).toMatchObject([{ message: 'Saved as Board notes copy.docx', action: { label: 'Open' } }]);
        await act(async () => readPresentationNotices()[0]!.action!.run());
        const { serverId } = fixture.props.requester!.scope;
        await vi.waitFor(() => expect(opened).toHaveBeenCalledWith({ href: `/artifacts/copied-notes?serverId=${encodeURIComponent(serverId)}` }));
    } finally { fixture.withdraw(); }
});

it('still names a copy that cannot be opened from here', async () => {
    const fixture = await arrange();
    fixture.copy.mockResolvedValueOnce({ status: 'saved', revision: 'new-copy', name: 'Board notes (copy).docx' });
    try {
        const hook = await offeredDraft(fixture);
        await act(async () => hook.getCurrent().saveCopy());
        expect(readPresentationNotices()).toMatchObject([{ message: 'Saved as Board notes (copy).docx' }]);
        expect(readPresentationNotices()[0]).not.toHaveProperty('action');
    } finally { fixture.withdraw(); }
});

it('names a copy that stands although its page was closed meanwhile', async () => {
    const fixture = await arrange();
    const pending = createDeferred<Awaited<ReturnType<typeof fixture.copy>>>();
    fixture.copy.mockReturnValueOnce(pending.promise);
    try {
        const hook = await offeredDraft(fixture);
        const { saveCopy } = hook.getCurrent();
        let settled: Promise<void> | undefined;
        await act(async () => { settled = saveCopy(); await vi.waitFor(() => expect(fixture.copy).toHaveBeenCalledOnce()); });
        await hook.unmount();
        pending.resolve({ status: 'saved', revision: 'new-copy', name: 'Board notes (copy).docx' });
        await settled;
        expect(readPresentationNotices()).toMatchObject([{ message: 'Saved as Board notes (copy).docx' }]);
        // Its version goes only from an open page: the next one offers it again.
        expect(fixture.discard).not.toHaveBeenCalled();
    } finally { fixture.withdraw(); }
});

it('says nothing of a copy that was refused', async () => {
    const fixture = await arrange();
    fixture.copy.mockResolvedValueOnce({ status: 'refused', errorCode: 'permission_denied' });
    try {
        const hook = await offeredDraft(fixture);
        await act(async () => hook.getCurrent().saveCopy());
        expect(hook.getCurrent().error).toMatchObject({ choiceFailure: 'copyNotWritten' });
        expect(readPresentationNotices()).toEqual([]);
    } finally { fixture.withdraw(); }
});

async function shownNotice(error: ReturnType<typeof useWorkspaceOfficeRecovery>['error']) {
    if (!error?.choiceFailure) throw new Error('Expected a failed choice');
    const screen = await renderScreen(<ConnectedEditorNewsLine onTryAgain={() => {}} onDownload={() => {}}
        news={{ kind: 'choiceFailed', reason: error.choiceFailure, refusal: error.refusal }} />);
    return screen.getTextContent();
}

it.each([
    ['permission_denied', 'errors.permissionDenied'],
    ['EROFS', 'errors.permissionDenied'],
    ['EACCES', 'errors.permissionDenied'],
    ['not_found', 'artifacts.notFound'],
    ['request_too_large', 'files.transfers.failureReasons.tooLarge'],
    ['approval_required', 'files.editing.awaitingApproval'],
] as const)('says why a save was refused with %s, and keeps the words', async (errorCode, sentence) => {
    const file = createSavedFile(projectSource);
    const fixture = await arrange(projectSource, file);
    onTestFinished(fixture.withdraw);
    const hook = await renderHook(useWorkspaceOfficeRecovery, { initialProps: fixture.props });
    await vi.waitFor(() => expect(hook.getCurrent().recovery).toMatchObject({ draft: file.held, changed: false }));

    for (const [choice, as] of [['applyAgain', 'replace'], ['saveCopy', 'copy']] as const) {
        file.saves.mockClear();
        file.refusals.push(errorCode);
        await act(async () => hook.getCurrent()[choice]());
        expect(file.saves.mock.calls).toEqual([[as]]);
        expect(hook.getCurrent().recovery).toMatchObject({ draft: file.held, changed: false });
        const said = await shownNotice(hook.getCurrent().error);
        expect(said).toContain(t(sentence));
        expect(said).not.toContain(t('files.pane.page.connectedEditorChoiceFailed'));
    }
    expect(file.editions).toEqual(['the original']);
    expect(fixture.events).not.toContain('discard draft');
});

it('says why a save was refused although the file cannot be looked at afterwards', async () => {
    const file = createSavedFile(projectSource);
    const fixture = await arrange(projectSource, file);
    onTestFinished(fixture.withdraw);
    const stat = vi.fn(file.content.stat);
    const hook = await renderHook(useWorkspaceOfficeRecovery, { initialProps: { ...fixture.props, binding: { ...fixture.props.binding, stat } } });
    await vi.waitFor(() => expect(hook.getCurrent().recovery).toMatchObject({ draft: file.held }));
    file.refusals.push('permission_denied');
    file.beforeSave.mockImplementationOnce(() => { stat.mockRejectedValueOnce(new Error('offline')); });
    await act(async () => hook.getCurrent().applyAgain());
    expect(hook.getCurrent().recovery).toMatchObject({ draft: file.held });
    expect(await shownNotice(hook.getCurrent().error)).toContain(t('errors.permissionDenied'));
});

it('asks to try once more only when nothing is known of the save', async () => {
    const file = createSavedFile(projectSource);
    const fixture = await arrange(projectSource, file);
    onTestFinished(fixture.withdraw);
    const hook = await renderHook(useWorkspaceOfficeRecovery, { initialProps: fixture.props });
    await vi.waitFor(() => expect(hook.getCurrent().recovery).toMatchObject({ draft: file.held }));
    file.lost.push('before');
    await act(async () => hook.getCurrent().applyAgain());
    expect(file.saves).toHaveBeenCalledTimes(1);
    expect(await shownNotice(hook.getCurrent().error)).toBe(t('files.pane.page.connectedEditorChoiceFailed'));
    file.refusals.push('action_outcome_unknown');
    await act(async () => hook.getCurrent().applyAgain());
    expect(await shownNotice(hook.getCurrent().error)).toBe(t('files.pane.page.connectedEditorChoiceFailed'));
});

const bytesOf = (words: string) => new TextEncoder().encode(words);

/** One file as its Home or computer keeps it: every edition, and a save that names the edition it replaces. */
function createSavedFile(source: typeof projectSource | typeof keptSource) {
    const editions = ['the original'];
    const sha = (words: string) => hashArtifactBinaryContent(bytesOf(words));
    const edition = () => {
        const words = editions.at(-1)!;
        const version = String(editions.length + 2);
        const workspaceRevision = `workspace-file:${bytesOf(words).byteLength}:${sha(words)}`;
        return source.kind === 'artifact'
            ? { words, page: `artifact:${version}:${sha(words)}`, computer: version, source: { ...source, revision: version } }
            : { words, page: workspaceRevision, computer: workspaceRevision, source };
    };
    const opened = edition();
    const saves = vi.fn();
    const lost: ('before' | 'after')[] = [];
    const refusals: string[] = [];
    const beforeSave = vi.fn<() => void>();
    const save: NonNullable<PluginSurfaceOpenableContentBinding['save']> = async payload => {
        const request = OpenableContentSaveRequestV1Schema.parse(payload);
        saves(request.as);
        beforeSave();
        const errorCode = refusals.shift();
        if (errorCode) return { status: 'refused', errorCode };
        if (request.expectedRevision !== edition().page) return { status: 'changed' };
        const answer = lost.shift();
        if (answer === 'before') return { status: 'unconfirmed', current: 'original', canApplyAgain: true };
        editions.push(new TextDecoder().decode(Buffer.from(request.base64, 'base64')));
        return answer === 'after' ? { status: 'unconfirmed', current: 'unknown', canApplyAgain: false } : { status: 'saved', revision: edition().page };
    };
    return {
        editions, saves, lost, refusals, beforeSave,
        held: { id: draft.id, opened: { revision: opened.computer, sha256: sha(opened.words) }, bytesBase64: encodeBase64(bytesOf('my prices')) },
        head: () => ({ observedSha256: sha(edition().words), observedRevision: edition().computer, source: edition().source }),
        content: {
            stat: async () => ({ ...latest, sizeBytes: bytesOf(edition().words).byteLength, revision: edition().page }),
            read: async ({ expectedRevision }) => expectedRevision === edition().page
                ? { status: 'ready', revision: expectedRevision, content: { kind: 'base64', base64: encodeBase64(bytesOf(edition().words)) } }
                : { status: 'changed' },
            save,
        } satisfies Partial<PluginSurfaceOpenableContentBinding>,
    };
}

it.each([{ of: 'a Project', source: projectSource }, { of: 'a kept', source: keptSource }])('recovers an uncertain save of $of file', async ({ source }) => {
    const words = (base64: string | undefined) => base64 && Buffer.from(base64, 'base64').toString();
    const reopen = async (file: ReturnType<typeof createSavedFile>, recoveryId?: string) => {
        const fixture = await arrange(source, file);
        onTestFinished(fixture.withdraw);
        const hook = await renderHook(useWorkspaceOfficeRecovery, { initialProps: { ...fixture.props, recoveryId } });
        return { fixture, hook };
    };
    const offered = async (file: ReturnType<typeof createSavedFile>) => {
        const shown = await reopen(file);
        await vi.waitFor(() => expect(shown.hook.getCurrent().recovery).toMatchObject({ draft: file.held, changed: false }));
        expect(file.saves).not.toHaveBeenCalled();
        return shown;
    };
    const again = async () => { standardCleanup(); await homes.reset(); };

    // The save did arrive: no question, no further write.
    const arrived = createSavedFile(source);
    arrived.editions.push('my prices');
    const settled = await reopen(arrived, draft.id);
    await vi.waitFor(() => expect(settled.hook.getCurrent()).toEqual(expect.objectContaining({ recovery: null, error: null, resolvedRecoveryId: draft.id })));
    expect(settled.fixture.events).toEqual(['read held draft', 'discard draft', 'refresh viewer']);
    expect(arrived.saves).not.toHaveBeenCalled();
    expect(arrived.editions).toEqual(['the original', 'my prices']);
    // The page follows its own new edition; the answered draft isn't asked for once more.
    await settled.hook.rerender({ ...settled.fixture.props, recoveryId: draft.id, source: arrived.head().source });
    expect(settled.hook.getCurrent()).toMatchObject({ recovery: null, error: null, resolvedRecoveryId: draft.id });
    await again();

    // Found again on opening: the page already shows the saved file and stays where the person is.
    const reopened = await reopen(arrived);
    await vi.waitFor(() => expect(reopened.fixture.events).toEqual(['discover draft', 'discard draft']));
    expect(reopened.hook.getCurrent()).toMatchObject({ recovery: null, error: null });
    await again();

    // The save never arrived: one write, and only on the press.
    const missing = createSavedFile(source);
    const pressed = await offered(missing);
    await act(async () => pressed.hook.getCurrent().applyAgain());
    expect(missing.saves.mock.calls).toEqual([['replace']]);
    expect(missing.editions).toEqual(['the original', 'my prices']);
    expect(pressed.hook.getCurrent()).toMatchObject({ recovery: null, error: null, resolvedRecoveryId: draft.id });
    expect(pressed.fixture.events.slice(-2)).toEqual(['discard draft', 'refresh viewer']);
    await again();

    // Its answer is lost as well: look again, never send again by itself.
    const twice = createSavedFile(source);
    twice.lost.push('before', 'after');
    const uncertain = await offered(twice);
    await act(async () => uncertain.hook.getCurrent().applyAgain());
    expect(twice.saves).toHaveBeenCalledTimes(1);
    expect(uncertain.hook.getCurrent()).toMatchObject({ recovery: { draft: twice.held, changed: false }, error: { choiceFailure: 'choiceIncomplete' } });
    await act(async () => uncertain.hook.getCurrent().applyAgain());
    expect(twice.saves).toHaveBeenCalledTimes(2);
    expect(twice.editions).toEqual(['the original', 'my prices']);
    expect(uncertain.hook.getCurrent()).toMatchObject({ recovery: null, error: null, resolvedRecoveryId: draft.id });
    await again();

    // Somebody else saves while the press is on its way: theirs stands, the words stay held.
    const overtaken = createSavedFile(source);
    overtaken.beforeSave.mockImplementationOnce(() => { overtaken.editions.push('their prices'); });
    const late = await offered(overtaken);
    await act(async () => late.hook.getCurrent().applyAgain());
    expect(overtaken.editions).toEqual(['the original', 'their prices']);
    expect(late.hook.getCurrent()).toMatchObject({ error: null, recovery: { draft: overtaken.held, changed: true } });
    const shown = late.hook.getCurrent().recovery?.latest?.content;
    expect(words(shown?.kind === 'base64' ? shown.base64 : undefined)).toBe('their prices');
    expect(late.fixture.events).not.toContain('discard draft');
    await act(async () => late.hook.getCurrent().applyAgain());
    expect(overtaken.saves).toHaveBeenCalledTimes(1);
    expect(overtaken.editions).toEqual(['the original', 'their prices']);
});
