import * as React from 'react';
import { Text } from 'react-native';
import { expect, it, onTestFinished, vi } from 'vitest';
import { ARTIFACT_UPLOAD_PATH_V1, decodeArtifactUploadMetadataV1 } from '@happier-dev/transfers';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';

import { act, createDeferred, createMachineFixture, renderScreen } from '@/dev/testkit';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import type { PluginSurfaceOpenableContentBinding } from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import { buildComposerEntityReferenceSelection } from '@/sync/domains/input/composerReferenceSelection';
import { hashArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';

const fs = await vi.hoisted(async () =>
    (await import('@/dev/testkit/mocks/expoFileSystem')).createExpoFileSystemFileMock());
vi.mock('expo-file-system', () => fs.module);

const machineRpc = vi.hoisted(() => vi.fn(async () => { throw new Error('The folder computer is offline'); }));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
    (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(machineRpc));
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const { lightTheme } = await import('@/theme');
    return createUnistylesMock({ theme: { radius: lightTheme.borderRadius } });
});

const account = createProviderSettingsAccountHarness();
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const filePath = 'prices.xlsx';
const bytes = Uint8Array.of(0x50, 0x4b, 0, 0xff);
const opened = { bytes, mimeType: mime, sha256: hashArtifactBinaryContent(bytes) };
const machines = (online: boolean) => [
    createMachineFixture({ id: 'shop', presenceProtocolVersion: 1, active: online, activeAt: Date.now() }),
    createMachineFixture({ id: 'laptop', presenceProtocolVersion: 1, active: true, activeAt: Date.now() }),
];

async function openFolderPage(ask = false) {
    const artifactStore = createArtifactStoreBoundary({ ownerAccountId: () => 'account-a', encryptionMode: 'plain' });
    const uploaded: Uint8Array[] = [];
    const storedBytes = new Map<string, Uint8Array>();
    const response = { refusal: null as 'quota' | 'failure' | null, hold: null as Promise<void> | null };
    await account.restore({
        currentAccount: true, machines: machines(true),
        ...(ask ? { settings: { actionsSettingsV1: normalizeActionsSettingsV1({ v: 1,
            actions: { 'artifact.publish_from_file': { approvalRequiredSurfaces: ['ui'] } } }) } } : {}),
        httpAnswers: {
            [`POST ${ARTIFACT_UPLOAD_PATH_V1}`]: { select: async (_input, { init }) => {
                if (response.refusal === 'quota') {
                    return { status: 413, body: { error: 'quota_exceeded', budget: 'account', limitBytes: 100, usedBytes: 100 } };
                }
                if (response.refusal === 'failure') return { status: 403, body: { error: 'forbidden' } };
                const body = init?.body;
                const uri = body && typeof body === 'object' && 'uri' in body ? body.uri : undefined;
                const staged = typeof uri === 'string' ? fs.files.get(uri) : undefined;
                const frame = staged ? Uint8Array.from(staged) : new Uint8Array(await new Response(body).arrayBuffer());
                const separator = frame.indexOf(10);
                const metadata = decodeArtifactUploadMetadataV1(frame.subarray(0, separator));
                if (metadata.kind !== 'create') throw new Error('Expected an Artifact creation upload');
                const received = frame.slice(separator + 1);
                uploaded.push(received);
                await response.hold;
                const stored = await artifactStore.handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({
                    id: metadata.artifactId, kind: metadata.artifactKind, header: metadata.header, body: metadata.body,
                    dataEncryptionKey: metadata.dataEncryptionKey, provenance: metadata.provenance,
                    provenanceDataEncryptionKey: metadata.provenanceDataEncryptionKey,
                }) });
                if (!stored) throw new Error('Expected the Artifact create endpoint');
                if (stored.ok) storedBytes.set(metadata.artifactId, received);
                return { status: stored.status, body: await stored.json() };
            } },
        },
    });
    onTestFinished(() => account.reset());
    const { getActiveServerAccountScope } = await import('@/sync/domains/scope/activeServerAccountScope');
    const scope = getActiveServerAccountScope()!;
    const setOnline = (online: boolean) => publishMachineInventoryForTest(scope, machines(online));
    await setOnline(true);
    const { router } = await import('expo-router');
    const push = vi.mocked(router.push);
    push.mockReset();
    machineRpc.mockClear();
    const { ModalProvider } = await import('@/modal/ModalProvider');
    const { FilePagePluginViewerHeader } = await import('../FilePagePluginViewerHeader');
    const { WorkspaceConnectedEditor } = await import('./WorkspaceConnectedEditor');
    const readOpenedEdition = () => opened;
    const binding: PluginSurfaceOpenableContentBinding = {
        ref: { kind: 'workspaceFile', handle: 'workspace_prices' },
        stat: async () => ({ status: 'unavailable' }), read: async () => ({ status: 'unavailable' }),
        readOpenedEdition,
    };
    const workspace = { serverId: scope.serverId, machineId: 'shop', rootPath: '/shop' };
    const screen = await renderScreen(<ModalProvider>
        <FilePagePluginViewerHeader scope={workspace} filePath={filePath} targetKind="project" readOpenedEdition={readOpenedEdition}
            renderPage={chrome => <WorkspaceConnectedEditor binding={binding} scope={workspace} filePath={filePath}
                host={{ targetKind: 'project', projection: null } as React.ComponentProps<typeof WorkspaceConnectedEditor>['host']} chrome={chrome}
                render={{ frame: (header, body) => <>{header}{body}</>,
                    viewer: () => <Text testID="opened-edition">{Array.from(readOpenedEdition().bytes).join(',')}</Text> }} />} />
    </ModalProvider>);
    onTestFinished(() => screen.unmount());
    expect(screen.findByTestId('office-computer-off')).toBeNull();
    await act(async () => { await setOnline(false); });
    await waitForHomeGovernance(() => expect(screen.findByTestId('office-choose-computer'), screen.getTextContent()).not.toBeNull());
    await screen.pressByTestIdAsync('office-choose-computer');
    const useButton = 'office-computer-choice-use';
    const ready = () => waitForHomeGovernance(() => expect(screen.findByTestId(useButton)?.props.disabled).toBe(false));
    await ready();
    return { screen, scope, setOnline, artifactStore, response, uploaded, storedBytes, push, ready, useButton };
}

it('keeps the open folder bytes once across duplicate presses and recovers from save and draft failures', async () => {
    const { screen, scope, setOnline, artifactStore, response, uploaded, storedBytes, push, ready, useButton } = await openFolderPage();
    const problem = 'office-computer-choice-problem';
    response.refusal = 'failure';
    await screen.pressByTestIdAsync(useButton);
    await waitForHomeGovernance(() => expect(screen.findByTestId(problem)).not.toBeNull());
    expect(artifactStore.list()).toHaveLength(0);
    expect(push).not.toHaveBeenCalled();

    response.refusal = 'quota';
    await ready();
    await screen.pressByTestIdAsync(useButton);
    await waitForHomeGovernance(() => expect(screen.findByTestId('office-computer-choice-quota.action')).not.toBeNull());
    expect(screen.findByTestId('office-computer-choice-cancel')).not.toBeNull();
    expect(artifactStore.list()).toHaveLength(0);
    expect(push).not.toHaveBeenCalled();

    response.refusal = null;
    const uploadAcknowledgement = createDeferred<void>();
    response.hold = uploadAcknowledgement.promise;
    push.mockImplementationOnce(() => { throw new Error('Router unavailable'); });
    await ready();
    try {
        await act(async () => {
            screen.pressByTestId(useButton);
            screen.pressByTestId(useButton);
        });
        await waitForHomeGovernance(() => expect(uploaded).toHaveLength(1));
        expect(push).not.toHaveBeenCalled();
    } finally { await act(async () => { uploadAcknowledgement.resolve(); }); }
    await waitForHomeGovernance(() => expect(push).toHaveBeenCalledOnce());
    await waitForHomeGovernance(() => expect(screen.findByTestId(problem)).not.toBeNull());
    expect(screen.findByTestId('office-computer-choice-cancel')).not.toBeNull();
    expect(uploaded).toEqual([opened.bytes]);
    const [artifact] = artifactStore.list();
    if (!artifact) throw new Error('Expected a kept Artifact after the upload acknowledgement');
    expect(storedBytes.get(artifact.id)).toEqual(opened.bytes);

    await ready();
    await screen.pressByTestIdAsync(useButton);
    await waitForHomeGovernance(() => expect(screen.findByTestId(useButton)).toBeNull());
    expect(uploaded).toEqual([opened.bytes]);
    expect(artifactStore.list().map(row => row.id)).toEqual([artifact.id]);
    const href = push.mock.lastCall?.[0];
    expect(href).toMatchObject({ pathname: '/new', params: { machineId: 'laptop', draftServerId: scope.serverId } });
    if (typeof href !== 'object' || typeof href.params?.draftId !== 'string') throw new Error('Missing draft route');
    const { readNewSessionDraftFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
    const reference = buildComposerEntityReferenceSelection('artifact', artifact.id, filePath);
    const draft = readNewSessionDraftFromRepository({ scope, draftId: href.params.draftId });
    expect(draft?.selectedMachineId).toBe('laptop');
    expect(draft?.input.trimEnd()).toBe(reference.token);

    await act(async () => { await setOnline(true); });
    await waitForHomeGovernance(() => expect(screen.findByTestId('office-computer-off')).toBeNull());
    expect(screen.findByTestId('opened-edition')?.props.children).toBe('80,75,0,255');
    expect(machineRpc).not.toHaveBeenCalled();
}, 30_000);

it('leaves the copy unmade and the draft unopened while approval is needed', async () => {
    const { screen, artifactStore, uploaded, push, useButton } = await openFolderPage(true);
    await screen.pressByTestIdAsync(useButton);
    await waitForHomeGovernance(() => expect(screen.findByTestId('actions.confirmation-review.decision-approve')).not.toBeNull());
    expect(screen.findByTestId('office-computer-choice-cancel')).not.toBeNull();
    expect(artifactStore.list()).toHaveLength(0);
    expect(uploaded).toEqual([]);
    expect(push).not.toHaveBeenCalled();
    expect(machineRpc).not.toHaveBeenCalled();
}, 30_000);

it('keeps the Share window, busy, until the share window that follows has read the copy', async () => {
    const { screen, scope, artifactStore } = await openFolderPage();
    await screen.pressByTestIdAsync('office-computer-choice-cancel');
    const { Modal } = await import('@/modal');
    const { SaveFileAsArtifactDialog } = await import('../SaveFileAsArtifactDialog');
    const nextWindow = createDeferred<void>();
    const onOpenArtifact = vi.fn(() => nextWindow.promise);
    await act(async () => { Modal.show({ component: SaveFileAsArtifactDialog, props: { share: true, sourceFacts: '', onOpenArtifact,
        source: { scope, sourceSessionId: null, sourceWorkspace: { machineId: 'shop', rootPath: '/shop' }, filePath,
            expectedSha256: opened.sha256, mime, openedEdition: opened } } }); });
    const dialog = 'save-as-artifact-dialog', next = 'save-as-artifact-save';
    await waitForHomeGovernance(() => expect(screen.findByTestId(next)?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync(next);
    await waitForHomeGovernance(() => expect(onOpenArtifact).toHaveBeenCalledWith(artifactStore.list()[0]?.id));
    await act(async () => {});
    expect(screen.findByTestId(dialog)).not.toBeNull();
    expect(screen.findByTestId(next)?.props.disabled).toBe(true);
    await act(async () => { nextWindow.resolve(); });
    await waitForHomeGovernance(() => expect(screen.findByTestId(dialog)).toBeNull());
}, 30_000);
