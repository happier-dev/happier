import * as React from 'react';
import { Platform } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    ArtifactActionOutputSchemasV1} from '@happier-dev/protocol/artifacts/artifactActionsV1';
import {
    decodePlainArtifactStoredContent} from '@happier-dev/protocol/storage/artifactStoredContent';
import {
    normalizeActionsSettingsV1} from '@happier-dev/protocol/actions/actionSettings';
import { act, createDeferred, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { serveActionHomes, type ServedHomeRequest } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactStoreBoundary, createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { ARTIFACT_UPLOAD_PATH_V1, decodeArtifactUploadMetadataV1 } from '@happier-dev/transfers';
import { POWERPOINT_PRESENTATION_MIME } from '@happier-dev/plugins-document-previews/office-action-contract';
import { hashArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import type { OpenedWorkspaceFileEdition } from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import { teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';

const transport = vi.hoisted(() => ({ download: vi.fn(), save: vi.fn() }));
vi.mock('@/sync/runtime/files/saveFileBytes', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/runtime/files/saveFileBytes')>(),
    saveFileBytes: transport.save,
}));
// Machine byte transfer is the boundary; the Action executor, source admission and Artifact writer remain real.
vi.mock('@/sync/domains/transfers/runtime/transferRuntime', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/domains/transfers/runtime/transferRuntime')>(),
    downloadDaemonWorkspaceFileToDestination: transport.download,
}));

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal'))
    .createModalModuleMock({ confirmResult: true, renderCustomModals: true }).module);

const { Modal, ModalProvider } = await import('@/modal');
const { createArtifactActionsClient } = await import('./artifactActionsClient');
const { useSaveWorkspaceFileAsArtifact } = await import('@/components/workspaces/files/file/useSaveWorkspaceFileAsArtifact');
let served: Awaited<ReturnType<typeof serveActionHomes>> | undefined;
let originalDeckPlatform: typeof Platform.OS | undefined;
let deckHome: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
let machineRoute: ((request: ServedHomeRequest) => Promise<Response | undefined>) | undefined;

async function serveArtifactAccount(serverUrl: string, actionId?: string, exactMachineApproval = false) {
    const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'owner-1', encryptionMode: 'plain' });
    served = await serveActionHomes({ homes: [{ key: 'owner', serverUrl,
        ...(exactMachineApproval ? { serverIdentityId: 'srv_artifact-approval' } : {}), accountId: 'owner-1', currentAccount: true,
        ...(actionId ? { settings: { actionsSettingsV1: normalizeActionsSettingsV1({ v: 1,
            actions: { [actionId]: { approvalRequiredSurfaces: ['ui'] } } }) } } : {}),
    }], route: async request => await machineRoute?.(request)
        ?? (request.path === '/v1/features' || request.path === '/v1/features/authenticated'
            ? Response.json(createRootLayoutFeaturesResponse())
            : artifacts.handle(request.path, { method: request.method, body: JSON.stringify(request.body) }) ?? undefined) });
    await served.restoreActiveConnection();
    if (actionId) await vi.waitFor(() => expect(
        storage.getState().settings.actionsSettingsV1.actions[actionId]?.approvalRequiredSurfaces,
    ).toContain('ui'));
    return { serverId: served.homes.owner!.id, artifacts };
}

describe('Artifact surface pending approvals', () => {
    it('keeps a thrown typed refusal through Artifact Technical details', async () => {
        const { ActionExecuteFailureSchema, createActionExecuteFailureError } = await import('@happier-dev/protocol/actions/actionExecutionResult');
        const { presentArtifactActionFailure } = await import('./artifactActionFailure');
        const { formatActionFailureDetails } = await import('@/utils/errors/alertActionFailure');
        const failure = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'artifact_access_denied', error: 'artifact_access_denied',
            requestId: 'artifact-refusal', effectAttempted: false,
            failureCause: { phase: 'artifact.get', errorClass: 'HttpStatusError', errorCode: 'forbidden', httpStatus: 403 } });
        // The Action front door is the transport boundary; client decoding and presentation stay real.
        const execute = Object.assign(async () => { throw createActionExecuteFailureError(failure); },
            { confirmed: async () => { throw createActionExecuteFailureError(failure); } });
        const client = createArtifactActionsClient({ serverId: 'home', accountId: 'owner' }, execute);
        const outcome = await client.getArtifact('document');
        expect(outcome).toMatchObject({ ok: false, failure: { code: failure.errorCode, requestId: failure.requestId, failureCause: failure.failureCause } });
        if (outcome.ok) throw new Error('Expected refusal');
        const details = formatActionFailureDetails(presentArtifactActionFailure(outcome.failure, 'Could not open'));
        expect(details).toContain(failure.requestId);
        expect(details).toContain(failure.failureCause!.phase);
        expect(details).toContain(failure.failureCause!.errorCode);
    });
    afterEach(async () => {
        Modal.hideAll();
        standardCleanup();
        await served?.dispose();
        served = undefined;
        try { await deckHome?.dispose(); } finally {
            deckHome = undefined;
            if (originalDeckPlatform !== undefined) Platform.OS = originalDeckPlatform;
            originalDeckPlatform = undefined;
        }
        machineRoute = undefined;
        transport.download.mockReset();
        transport.save.mockReset();
    });

    it('runs an explicitly confirmed deletion once without creating a second approval', async () => {
        const { serverId, artifacts } = await serveArtifactAccount('https://artifact-confirmed-delete.test');
        const client = createArtifactActionsClient({ serverId, accountId: 'owner-1' });
        const created = await client.createArtifact({ header: { kind: 'artifact.legacy', title: 'Draft' }, body: 'Draft body' });
        if ('approvalId' in created || !created.ok) throw new Error('Expected the existing document');
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.confirm).mockClear();
        const result = await client.deleteArtifact({ artifactId: created.value.artifactId,
            expectedRevision: created.value.revision }, { confirmed: true });
        expect(result).toMatchObject({ ok: true });
        expect(artifacts.list()).toHaveLength(0);
        expect(Modal.confirm).not.toHaveBeenCalled();
    });

    it('saves an explicit-Ask UI document without manufacturing an agent approval', async () => {
        // 02102e614e1: the person's authenticated UI save answers the approval floor.
        const { serverId, artifacts } = await serveArtifactAccount('https://artifact-surface-create-ask.test', 'artifact.create');
        const client = createArtifactActionsClient({ serverId, accountId: 'owner-1' });
        const draft = { header: { kind: 'artifact.legacy', title: 'Draft' }, body: 'Draft body' };
        const review = await renderScreen(React.createElement(ModalProvider, null, null));
        let pending: ReturnType<typeof client.createArtifact> | undefined;
        act(() => { pending = client.createArtifact(draft); });
        await vi.waitFor(() => expect(review.findByTestId('actions.confirmation-review.decision-approve')).not.toBeNull());
        expect(artifacts.list()).toHaveLength(0);
        await review.pressByTestIdAsync('actions.confirmation-review.decision-approve');
        const outcome = await pending!;
        if (!('ok' in outcome) || !outcome.ok) throw new Error(`Expected acknowledged UI save: ${JSON.stringify(outcome)}`);
        expect(artifacts.list()).toHaveLength(1);
        expect(artifacts.readPlainBody(outcome.value.artifactId)).toBe(draft.body);
        expect(decodePlainArtifactStoredContent(artifacts.read(outcome.value.artifactId)!.header))
            .toMatchObject({ kind: draft.header.kind, title: draft.header.title });
        await review.unmount();
    });

    it('carries real create/update acknowledgements through the surface schema and refuses a stale edit without overwriting content', async () => {
        const { serverId, artifacts } = await serveArtifactAccount('https://artifact-surface-cas.test');
        const client = createArtifactActionsClient({ serverId, accountId: 'owner-1' });
        const draft = { header: { kind: 'artifact.legacy', title: 'Draft' }, body: 'Original 🔐' };
        const created = await client.createArtifact(draft);
        if (!('ok' in created) || !created.ok) throw new Error(`Create failed: ${JSON.stringify(created)}`);
        const { artifactId, revision } = ArtifactActionOutputSchemasV1['artifact.create'].parse(created.value);
        expect(artifacts.readPlainBody(artifactId)).toBe(draft.body);
        const update = { artifactId, expectedRevision: revision, header: draft.header, body: 'Latest content' };
        const updated = await client.updateArtifact(update);
        expect(updated).toEqual({ ok: true, value: { artifactId, revision: { headerVersion: 2, bodyVersion: 2 } } });
        expect(artifacts.readPlainBody(artifactId)).toBe(update.body);
        const stale = await client.updateArtifact({ ...update, body: 'Stale overwrite' });
        expect(stale).toMatchObject({ ok: false, failure: { code: 'version_mismatch' } });
        expect(artifacts.readPlainBody(artifactId)).toBe(update.body);
    });

    it.each(['built-in', 'plugin', 'plugin, to share it', 'offline plugin, to share it'] as const)('saves the bytes at the repository root shown by the %s Session File page', async viewer => {
        const { useFilePageSharing } = await import('@/components/workspaces/files/file/useFilePageSharing');
        const { serverId, artifacts } = await serveArtifactAccount('https://file-copy-repository-root.test');
        const offline = viewer === 'offline plugin, to share it';
        const machine = createMachineFixture({ id: 'source-machine', ...(offline ? { active: false, activeAt: 0 } : {}) });
        if (offline) await publishMachineInventoryForTest({ serverId, accountId: 'owner-1' }, [machine]);
        const session = createSessionFixture({ id: 'source-session', serverId,
            metadata: { ...createSessionFixture().metadata!, path: '/repo/subdir', machineId: machine.id } });
        storage.setState({ sessions: { [session.id]: session }, machineListByServerId: { [serverId]: [machine] } });
        const shownBytes = 'Repository notes';
        transport.download.mockImplementation(async (request: {
            rootPath: string;
            destination: { writeBytes(bytes: Uint8Array): Promise<void> };
        }) => {
            const bytes = new TextEncoder().encode(request.rootPath === '/repo' ? shownBytes : 'Subdirectory notes');
            await request.destination.writeBytes(bytes);
            return { ok: true, name: 'note.txt', sizeBytes: bytes.length };
        });
        function FilePageShare() {
            const share = useFilePageSharing({
                scope: { serverId, machineId: machine.id, rootPath: '/repo' },
                accountScope: { serverId, accountId: 'owner-1' },
                filePath: 'note.txt', fileRootPath: '/repo', sessionId: session.id, targetKind: 'session',
                machineReachable: true, unavailableReason: '', sourceFacts: '',
            });
            return React.createElement('button', { testID: 'file-page-save', onPress: share.saveAsArtifact });
        }
        const { FilePagePluginViewerHeader } = await import('@/components/workspaces/files/file/FilePagePluginViewerHeader');
        const { FilePageHeader } = await import('@/components/workspaces/files/file/FilePageHeader');
        const { DocumentShareSheet } = await import('@/components/sharing/documents/DocumentShareSheet');
        const sharing = viewer === 'plugin, to share it' || offline;
        const shown = new TextEncoder().encode(shownBytes);
        const page = viewer !== 'built-in' ? React.createElement(FilePagePluginViewerHeader, {
            scope: { serverId, machineId: machine.id, rootPath: '/repo' },
            filePath: 'note.txt', fileRootPath: '/repo', sessionId: session.id, targetKind: 'session',
            ...(sharing ? { readOpenedEdition: () => ({ bytes: shown, sha256: hashArtifactBinaryContent(shown), mimeType: 'text/plain' }) } : {}),
        }) : React.createElement(FilePageShare);
        const screen = await renderScreen(React.createElement(ModalProvider, null, page));
        try {
            if (viewer !== 'built-in') {
                const save = screen.findByType(FilePageHeader).props.menuActions.find((item: { id: string }) => item.id === (sharing ? 'share' : 'saveAsArtifact'));
                if (offline) {
                    const download = screen.findByType(FilePageHeader).props.menuActions.find((item: { id: string }) => item.id === 'download');
                    expect(download.disabled).not.toBe(true);
                    expect(save.disabled).not.toBe(true);
                    await act(async () => { await download.onSelect(); });
                    expect(transport.save).toHaveBeenCalledWith(expect.objectContaining({ bytes: shown }));
                }
                await act(async () => { await save.onSelect(); });
            } else {
                await screen.pressByTestIdAsync('file-page-save');
            }
            await vi.waitFor(() => expect(screen.findByTestId('save-as-artifact-save')?.props.disabled).toBe(false));
            await screen.pressByTestIdAsync('save-as-artifact-save');
            await vi.waitFor(() => expect(artifacts.list()).toHaveLength(1));
            expect(artifacts.readPlainBody(artifacts.list()[0]!.id)).toBe(shownBytes);
            if (offline) expect(transport.download).not.toHaveBeenCalled();
            // Who gets the copy is asked by the one share window, in place of the page of the copy.
            if (sharing) await vi.waitFor(() => expect(screen.findByType(DocumentShareSheet).props.artifactId).toBe(artifacts.list()[0]!.id));
        } finally { await screen.unmount(); }
    });

    it('waits for the opened deck inspection and saves readable bytes after it settles without a warning', async () => {
        // The Home fixture receives the web binary upload frame.
        originalDeckPlatform = Platform.OS;
        Platform.OS = 'web';
        const bytes = Uint8Array.of(0x50, 0x4b, 3, 4);
        deckHome = await createPlainArtifactHomeFixture('https://deck-copy-inspection.test', {
            accountId: 'owner-1', serverFeatures: createRootLayoutFeaturesResponse(),
            handleRequest: async (path, init) => {
                if (path !== ARTIFACT_UPLOAD_PATH_V1 || init?.method !== 'POST') return null;
                const frame = new Uint8Array(await new Response(init.body).arrayBuffer());
                const split = frame.indexOf(10);
                const metadata = decodeArtifactUploadMetadataV1(frame.subarray(0, split));
                if (metadata.kind !== 'create') throw new Error('Expected the new Artifact upload');
                expect(frame.subarray(split + 1)).toEqual(bytes);
                return deckHome!.boundary.handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({
                    id: metadata.artifactId, kind: metadata.artifactKind, header: metadata.header, body: metadata.body,
                    dataEncryptionKey: metadata.dataEncryptionKey, provenance: metadata.provenance, provenanceDataEncryptionKey: metadata.provenanceDataEncryptionKey,
                }) });
            },
        });
        const { home: { id: serverId }, boundary: artifacts } = deckHome;
        const machine = createMachineFixture({ id: 'source-machine' });
        storage.setState({ machineListByServerId: { [serverId]: [machine] } });
        const sha256 = hashArtifactBinaryContent(bytes);
        transport.download.mockImplementation(async ({ destination }) => {
            await destination.writeBytes(bytes);
            return { ok: true, name: 'deck.pptx', sizeBytes: bytes.length };
        });
        const first = { sha256, bytes, mimeType: POWERPOINT_PRESENTATION_MIME };
        let edition: OpenedWorkspaceFileEdition = first;
        const listeners = new Set<() => void>();
        const hook = await renderHook(() => useSaveWorkspaceFileAsArtifact({
            scope: { serverId, accountId: 'owner-1' }, sourceSessionId: null,
            sourceWorkspace: { machineId: machine.id, rootPath: '/repo' }, filePath: 'deck.pptx',
            expectedSha256: first.sha256, mime: first.mimeType,
            deckEdition: {
                read: () => edition,
                watch: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
            },
        }));
        try {
            await act(async () => { hook.getCurrent().open(); });
            await flushHookEffects();
            expect(hook.getCurrent().canSubmit).toBe(false);
            expect(await hook.getCurrent().submit()).toBeNull();
            expect(artifacts.list()).toHaveLength(0);

            await act(async () => {
                edition = { ...first, pictureInspectionSettled: true, previousPictureMayRemain: true };
                for (const listener of listeners) listener();
            });
            await vi.waitFor(() => expect(hook.getCurrent().canSubmit).toBe(true));
            expect(hook.getCurrent().previousPictureMayRemain).toBe(true);

            await act(async () => {
                edition = { ...first, pictureInspectionSettled: true };
                for (const listener of listeners) listener();
            });
            expect(hook.getCurrent().sourceChanged).toBe(false);
            expect(hook.getCurrent().previousPictureMayRemain).toBeUndefined();
            let saved: string | null = null;
            await act(async () => { saved = await hook.getCurrent().submit(); });
            expect(saved, JSON.stringify(hook.getCurrent().status)).toEqual(expect.any(String));
            expect(artifacts.list()).toHaveLength(1);
            expect(decodePlainArtifactStoredContent(artifacts.list()[0]!.body!)).not.toHaveProperty('previousPictureMayRemain');
        } finally { await hook.unmount(); }
    });

    it.each(['session', 'workspace', 'workspace-with-session'] as const)('prefills a private %s file copy and publishes the edited title and path through the real UI composition', async sourceKind => {
        const { serverId, artifacts } = await serveArtifactAccount(`https://file-copy-dialog-${sourceKind}.test`);
        const session = createSessionFixture({ id: 'source-session', serverId,
            metadata: { ...createSessionFixture().metadata!,
                path: sourceKind === 'workspace-with-session' ? '/ambient' : '/repo',
                machineId: sourceKind === 'workspace-with-session' ? 'ambient-machine' : 'source-machine' } });
        storage.setState({ sessions: { [session.id]: session }, machineListByServerId: {
            [serverId]: [createMachineFixture({ id: 'source-machine' })],
        } });
        transport.download.mockImplementation(async (request: { machineId: string; rootPath: string; request: { path: string }; destination: { writeBytes(bytes: Uint8Array): Promise<void> } }) => {
            expect(request.machineId).toBe('source-machine');
            expect(request.rootPath).toBe('/repo');
            expect(request.request.path).toBe('docs/note.txt');
            await request.destination.writeBytes(new TextEncoder().encode('Copied bytes'));
            return { ok: true, name: 'note.txt', sizeBytes: 12 };
        });
        const hook = await renderHook(() => useSaveWorkspaceFileAsArtifact({ scope: { serverId, accountId: 'owner-1' },
            sourceSessionId: sourceKind === 'workspace' ? null : session.id,
            ...(sourceKind !== 'session' ? { sourceWorkspace: { machineId: 'source-machine', rootPath: '/repo' } } : {}),
            filePath: 'docs/note.txt', team: { teamId: 'team-1', name: 'Payments' } }));
        await act(async () => { hook.getCurrent().open(); });
        expect(hook.getCurrent().title).toBe('note.txt');
        expect(hook.getCurrent().visibility).toBe('private');
        await act(async () => { hook.getCurrent().setTitle('Notes for review'); });
        await flushHookEffects();
        expect(hook.getCurrent().canSubmit).toBe(true);
        let created: string | null = null;
        await act(async () => { created = await hook.getCurrent().submit(); });
        expect(hook.getCurrent().status.kind).toBe('saved');
        expect(created).toEqual(expect.any(String));
        expect(artifacts.readPlainBody(created!)).toBe('Copied bytes');
        expect(decodePlainArtifactStoredContent(artifacts.read(created!)!.header)).toMatchObject({ title: 'Notes for review' });
        expect(artifacts.list()).toHaveLength(1);
        await hook.unmount();
    });

    it.each(['session', 'project', 'unassociated'] as const)('binds the %s file audience to its source instead of another Account Team', async (sourceKind) => {
        const { serverId } = await serveArtifactAccount(`https://file-copy-source-team-${sourceKind}.test`);
        const { applyTeamProjection } = await import('@/sync/store/teams/teamsSnapshots');
        const session = createSessionFixture({ id: 'source-team-session', serverId });
        session.access = { ...session.access!, primaryTeamId: 'source-team' };
        storage.getState().applySessions([session]);
        const scope = { serverId, accountId: 'owner-1' };
        const team = teamSummaryFixture({ id: 'source-team', name: 'Source Team' });
        applyTeamProjection({ scope, address: { serverId, teamId: team.id }, team, observedAt: Date.now() });
        applyTeamProjection({ scope, address: { serverId, teamId: 'unrelated-team' },
            team: teamSummaryFixture({ id: 'unrelated-team', name: 'Another Team' }), observedAt: Date.now() });
        let sourceReads = 0;
        machineRoute = async request => {
            if (request.path !== '/v1/projects/sources/source-project') return undefined;
            sourceReads += 1;
            const { ProjectSourcesReadOutputV1Schema } = await import('@happier-dev/protocol/projects/sources/projectSourceV1');
            return Response.json(ProjectSourcesReadOutputV1Schema.parse({ ok: true, canManage: true, source: {
                id: 'source-project', revision: 1, name: 'Project Source', owner: { kind: 'account', accountId: 'owner-1' }, createdByAccountId: 'owner-1',
                audience: [{ principal: { kind: 'team', teamId: 'source-team' }, level: 'view' }],
                repository: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                    repository: { nameWithOwner: 'acme/repo' }, protocol: 'https' },
            } }));
        };
        const hook = await renderHook(() => useSaveWorkspaceFileAsArtifact({ scope,
            sourceSessionId: sourceKind === 'session' ? session.id : null, filePath: 'docs/note.txt',
            sourceProject: sourceKind === 'project' ? { id: 'workspace-project', serverId, machineId: 'source-machine', rootPath: '/repo',
                label: null, createdAtMs: 1, lastOpenedAtMs: null, source: { sourceId: 'source-project', revision: 1 } } : null }));
        expect(sourceReads).toBe(0);
        await act(async () => { hook.getCurrent().open(); });
        if (sourceKind === 'unassociated') {
            expect(hook.getCurrent().team).toBeNull();
            await act(async () => hook.getCurrent().setVisibility('team'));
            expect(hook.getCurrent().visibility).toBe('private');
            await hook.unmount();
            return;
        }
        await vi.waitFor(() => expect(hook.getCurrent().team).toEqual({ teamId: 'source-team', name: 'Source Team' }));
        expect(sourceReads).toBe(sourceKind === 'project' ? 1 : 0);
        await act(async () => hook.getCurrent().setVisibility('team'));
        expect(hook.getCurrent().visibility).toBe('team');
        if (sourceKind === 'session') {
            await act(async () => { storage.getState().applySessions([{ ...session,
                access: { ...session.access!, primaryTeamId: 'unrelated-team' } }]); });
            await vi.waitFor(() => expect(hook.getCurrent().team?.teamId).toBe('unrelated-team'));
            expect(hook.getCurrent().visibility).toBe('private');
        }
        await hook.unmount();
    });

    it('shows the storage recovery link when a binary publication exceeds the Account quota', async () => {
        const { serverId, artifacts } = await serveArtifactAccount('https://file-copy-dialog-quota.test');
        storage.setState({ machineListByServerId: { [serverId]: [createMachineFixture({ id: 'source-machine' })] } });
        transport.download.mockImplementation(async (request: { destination: { writeBytes(bytes: Uint8Array): Promise<void> } }) => {
            await request.destination.writeBytes(Uint8Array.of(0, 255, 3));
            return { ok: true, name: 'copy.bin', sizeBytes: 3 };
        });
        let uploads = 0;
        machineRoute = async request => {
            if (request.path !== '/v1/artifacts/content/upload') return undefined;
            uploads++;
            return Response.json({ error: 'quota_exceeded', budget: 'account', limitBytes: 100, usedBytes: 125 }, { status: 413 });
        };
        const { SaveFileAsArtifactDialog } = await import('@/components/workspaces/files/file/SaveFileAsArtifactDialog');
        const screen = await renderScreen(React.createElement(SaveFileAsArtifactDialog, {
            source: { scope: { serverId, accountId: 'owner-1' }, sourceSessionId: null,
                sourceWorkspace: { machineId: 'source-machine', rootPath: '/repo' }, filePath: 'copy.bin' },
            sourceFacts: 'Project', onClose: () => {},
        }));
        try {
            await vi.waitFor(() => expect(screen.findByTestId('save-as-artifact-save')?.props.disabled).toBe(false));
            await screen.pressByTestIdAsync('save-as-artifact-save');
            await vi.waitFor(() => expect(uploads).toBe(1));
            await vi.waitFor(() => expect(screen.findByTestId('save-as-artifact-quota.action')).not.toBeNull());
            expect(screen.findByTestId('save-as-artifact-title')).not.toBeNull();
            expect(artifacts.list()).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it('keeps the mounted UI publication pending through byte acquisition and saves its real receipt without an agent approval', async () => {
        const { serverId, artifacts } = await serveArtifactAccount('https://file-copy-dialog-approval.test', 'artifact.publish_from_file', true);
        storage.setState({ machineListByServerId: { [serverId]: [createMachineFixture({ id: 'source-machine' })] } });
        const release = createDeferred<void>();
        transport.download.mockImplementation(async (request: { destination: { writeBytes(bytes: Uint8Array): Promise<void> } }) => {
            await release.promise;
            await request.destination.writeBytes(new TextEncoder().encode('Approved bytes'));
            return { ok: true, name: 'note.txt', sizeBytes: 14 };
        });
        const machine = { ...createPlainMachineRowFixture({ id: 'source-machine', accountId: 'owner-1' }),
            installationId: 'source-installation' };
        machineRoute = async request => {
            if (request.path === '/v1/machines') return Response.json([machine]);
            if (request.path === '/v1/machines/read-batch' && request.method === 'POST') {
                return createMachineReadBatchResponseFixture(request.body, id => id === machine.id ? machine : null);
            }
            if (request.path === '/v1/machines/source-machine') return Response.json({ machine });
            return undefined;
        };
        const hook = await renderHook(() => useSaveWorkspaceFileAsArtifact({ scope: { serverId, accountId: 'owner-1' },
            sourceSessionId: null, sourceWorkspace: { machineId: 'source-machine', rootPath: '/repo' }, filePath: 'docs/note.txt' }));
        const review = await renderScreen(React.createElement(ModalProvider, null, null));
        let operation: Promise<string | null> | undefined;
        let settled = false;
        await act(async () => { hook.getCurrent().open(); });
        await flushHookEffects();
        await act(async () => {
            operation = hook.getCurrent().submit();
            void operation.then(() => { settled = true; });
        });
        try {
            await vi.waitFor(() => expect(review.findByTestId('actions.confirmation-review.decision-approve')).not.toBeNull());
            expect(transport.download).not.toHaveBeenCalled();
            expect(artifacts.list()).toHaveLength(0);
            await review.pressByTestIdAsync('actions.confirmation-review.decision-approve');
            await vi.waitFor(() => expect(transport.download).toHaveBeenCalledOnce());
            expect(settled).toBe(false);
            expect(hook.getCurrent().canSubmit).toBe(false);
            expect(hook.getCurrent().status.kind).toBe('publishing');
            expect(hook.getCurrent().approval.approvalId).toBeNull();
            expect(artifacts.list()).toHaveLength(0);
        } finally { release.resolve(); }
        let created: string | null = null;
        await act(async () => { created = await operation!; });
        expect(settled).toBe(true);
        expect(hook.getCurrent().status, JSON.stringify(hook.getCurrent().status)).toMatchObject({ kind: 'saved', receipt: { artifactId: created } });
        expect(artifacts.readPlainBody(created!)).toBe('Approved bytes');
        expect(artifacts.list()).toHaveLength(1);
        await hook.unmount();
        await review.unmount();
    });

});
