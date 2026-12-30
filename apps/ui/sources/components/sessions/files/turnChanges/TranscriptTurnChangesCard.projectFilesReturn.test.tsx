// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { SESSION_WORKSPACE_RETURN_APPLY_ACTION_ID_V1, SESSION_WORKSPACE_RETURN_PREPARE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionWorkspaceReturnActionIdsV1';
import type { SessionWorkspaceReturnApplyResultV1, SessionWorkspaceReturnPreviewV1 } from '@happier-dev/protocol/actions/specs/session/projectFilesReturn';
import { managedMachineActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { buildSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';

import { standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { createTestSessionTranscriptSource, wrapWithSessionTranscriptSource } from '@/dev/testkit/sessionTranscriptSource';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '../views/sessionFilesViewTestkit';

installSessionFilesViewBoundaries({ platformOS: 'web' });
vi.doMock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ renderCustomModals: true }).module;
});
await prepareSessionFilesViewTestkit();
const { Modal, ModalProvider } = await import('@/modal');
const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
const { scmFileStatusFromChange } = await import('@/scm/scmStatusFiles');
const { TranscriptTurnChangesCard } = await import('./TranscriptTurnChangesCard');
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => { standardCleanup(); Modal.hideAll(); await fixture?.dispose(); });

const reviewedFile = (path: string): SessionWorkspaceReturnPreviewV1['paths'][number]['files'][number] => ({ path, changeKind: 'added', binary: false, generated: false, lockfile: false,
    occurrences: [], evidence: { state: 'available', unifiedDiff: `--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+new\n` } });

/** Opens "Bring back…" on a copied Session's turn; the source Machine answers the review and each apply. */
async function openReturn(paths: SessionWorkspaceReturnPreviewV1['paths'],
    apply?: (input: unknown) => SessionWorkspaceReturnApplyResultV1) {
    const serverUrl = 'https://session-file-views.test';
    const serverIdentityId = 'srv_transcript_return';
    const controller = { machineId: 'controller', installationId: 'test-installation' };
    const sessionId = 'copied-session';
    const sourcePath = '/guest/project';
    const copyPath = '/copies/project';
    const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const machine = { serverUrl, serverIdentityId, accountId: 'alice', ...controller, tokenEpoch: 0, requesterInvocation: 'credentials' } as const;
    const receivers = await Promise.all([
        createExternalActionAccountHttpBoundary({ ...machine, actionId: SESSION_WORKSPACE_RETURN_PREPARE_ACTION_ID_V1, execute: (input) => {
            expect(input).toEqual({ sessionId, machineId: controller.machineId });
            return { returnId: 'recorded-review', sessionId, repositoryRootPath: sourcePath, paths };
        } }),
        createExternalActionAccountHttpBoundary({ ...machine, actionId: SESSION_WORKSPACE_RETURN_APPLY_ACTION_ID_V1, execute: (input) => {
            if (!apply) throw new Error('This review applies nothing');
            return apply(input);
        } }),
    ]);
    fixture = await createSessionFilesViewFixture({ serverUrl, serverIdentityId, sessionId, machineId: controller.machineId,
        rootPath: copyPath, request: async (url, init) => {
            if (new URL(String(url)).pathname === managedMachineActionEndpointPathV1('machines.managed.get')) {
                return Response.json(ManagedMachineV1Schema.parse({ id: 'ssh-guest', homeId: serverIdentityId, custodianAccountId: 'alice',
                    launch: { provider: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, name: 'Shop server', choices: {} },
                    controller, allocation: 'bound', creationState: 'active',
                    resource: { contributionRef: { pluginId: 'custom.provisioner', localId: 'native' }, schemaVersion: 1, value: {} },
                    desired: 'start', desiredWhen: 'now', intentRevision: 1, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false }));
            }
            for (const receiver of receivers) {
                const response = await receiver.handle(new URL(String(url)), init);
                if (response) return response;
            }
            return new Response(null, { status: 404 });
        } });
    const serverId = fixture.scope.serverId;
    const correspondence = buildSessionCreationCorrespondence({
        identity: { callerCreationNamespace: 'user', creationKey: 'created' },
        recipe: {
            execution: { machineId: controller.machineId, directory: { kind: 'path', path: copyPath } },
            organization: { folderId: null, tagIds: [] }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            projectFilesOrigin: {
                sourceWorkspace: { v: 2, kind: 'managed', serverId, workspaceId: 'original',
                    managedId: 'ssh-guest', rootPath: sourcePath, controller },
                targetWorkspace: { serverId, machineId: controller.machineId, workspaceId: 'copy', rootPath: copyPath },
            },
        },
    });
    const metadata = { ...fixture.session.metadata!, sessionCreationCorrespondenceV1: correspondence };
    fixture.storage.getState().applySessions([{ ...fixture.session, metadataLayoutVersion: 1,
        metadataVersion: fixture.session.metadataVersion + 1, ownerMetadataView: metadata }]);
    const source = createTestSessionTranscriptSource({ sessionId, serverId, workspacePath: copyPath });
    const files = paths.flatMap(path => path.files.map(file =>
        scmFileStatusFromChange({ path: file.path, changeKind: 'added', added: 1, removed: 0 })));
    const screen = await fixture.render(<ModalProvider>{wrapWithSessionTranscriptSource(
        <TranscriptTurnChangesCard sessionId={sessionId} serverId={serverId} turnId="turn-return" files={files}
            repositoryRelative fileOpenEnabled />, source,
    )}</ModalProvider>);
    await screen.pressByTestIdAsync('turn-changes-card:turn-return-bring-back');
    await vi.waitFor(() => {
        const failure = screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'project-files-return.failed');
        expect(failure?.props.diagnosticCode).toBeUndefined();
        expect(screen.findByTestId('project-files-return.review'), screen.getTextContent()).not.toBeNull();
    });
    return screen;
}

it('opens a Return review from a copied Session for its managed SSH Project', async () => {
    const screen = await openReturn([{ path: 'new.txt', files: [reviewedFile('new.txt')], conflicts: [] }]);
    expect(screen.getTextContent()).toContain('new.txt');
    // The files go to the server, not to the computer that reaches it.
    await vi.waitFor(() => expect(screen.root.findByType('ModalChromeFacts' as never).props.chrome)
        .toMatchObject({ subtitle: 'To /guest/project on Shop server' }));
    expect(screen.findHostByTestId('project-files-return.apply')).not.toBeNull();
});

it('offers Apply for a folder only while one of its files can still be brought back', async () => {
    const applied: unknown[] = [];
    const screen = await openReturn([{ path: 'src', files: [reviewedFile('src/clean.ts'), reviewedFile('src/kept.ts')],
        conflicts: [{ path: 'src/kept.ts', code: 'both_changed' }] }], (input) => {
        applied.push(input);
        return { appliedPaths: ['src/clean.ts'], conflicts: [{ path: 'src/kept.ts', code: 'both_changed' }] };
    });
    // The folder is what was reviewed, so its name is what the apply names; the file changed in both places stays.
    await screen.pressByTestIdAsync('project-files-return.apply');
    await vi.waitFor(() => expect(applied).toHaveLength(1));
    expect(applied[0]).toMatchObject({ returnId: 'recorded-review', paths: ['src'] });
    await vi.waitFor(() => expect(screen.findHostByTestId('project-files-return.apply')).toBeNull());
    expect(screen.findHostByTestId('project-files-return.use-sandbox.src/kept.ts')).not.toBeNull();
});

it('keeps the other folder’s conflict visible after bringing back a clean folder', async () => {
    const screen = await openReturn([
        { path: 'src', files: [reviewedFile('src/clean.ts')], conflicts: [] },
        { path: 'docs', files: [reviewedFile('docs/kept.md')], conflicts: [{ path: 'docs/kept.md', code: 'both_changed' }] },
    ], (input) => {
        if (typeof input === 'object' && input !== null && 'replaceConflictPaths' in input) {
            expect(input).toMatchObject({ paths: ['docs/kept.md'], replaceConflictPaths: ['docs/kept.md'] });
            return { appliedPaths: ['docs/kept.md'], conflicts: [] };
        }
        expect(input).toMatchObject({ paths: ['src'] });
        return { appliedPaths: ['src/clean.ts'], conflicts: [] };
    });
    await screen.pressByTestIdAsync('project-files-return.apply');
    await vi.waitFor(() => expect(screen.findHostByTestId('project-files-return.apply')).toBeNull());
    expect(screen.findHostByTestId('project-files-return.use-sandbox.docs/kept.md')).not.toBeNull();
    await screen.pressByTestIdAsync('project-files-return.use-sandbox.docs/kept.md');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('machineDetailPage.projectFiles.changedCount', { count: 2 })));
});

it('offers no Apply for a folder whose files all changed in both places', async () => {
    const screen = await openReturn([{ path: 'src', files: [reviewedFile('src/kept.ts')],
        conflicts: [{ path: 'src/kept.ts', code: 'both_changed' }] }]);
    expect(screen.findHostByTestId('project-files-return.apply')).toBeNull();
});
