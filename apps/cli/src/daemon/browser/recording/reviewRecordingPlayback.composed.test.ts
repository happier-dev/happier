import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { BrowserRecordingSessionV1 } from '@happier-dev/protocol';
import type { ReviewTryItRecordingV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { buildSessionWorkspaceLocationV1 } from '@happier-dev/protocol/sessions/metadata/sessionWorkspaceLocationV1';
import { resolveSessionMachineWorkspacePath } from '@/session/machineControlLocality';
import { resolveWorkspaceFileDownloadSource } from '@/transfers/targets/resolveWorkspaceFileDownloadSource';
import { createTransferPathAllowanceRegistry } from '@/transfers/targets/createTransferPathAllowanceRegistry';
import { expect, it, vi } from 'vitest';

import { buildSessionMessageByLocalIdPath } from '../../../../../ui/sources/sync/api/session/readSessionMessageByLocalId';
import type { ServerAccountScopeLifetime } from '../../../../../ui/sources/sync/domains/scope/serverAccountScope';
import { createBrowserRecordingSessionMediaWriter } from '../../recording/sessionMediaWriter';

const boundary = vi.hoisted(() => ({ homeRequest: vi.fn(), homeSession: vi.fn(), machineDownload: vi.fn() }));

vi.mock('react-native', async () => (await import('../../../../../ui/sources/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('../../../../../ui/sources/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-updates', () => ({}));
await import('../../../../../ui/sources/dev/vitestSetup');
// Network endpoints stand in for Home's exact Session and transcript and the Machine's byte transport.
vi.mock('../../../../../ui/sources/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope', async importOriginal => ({
    ...await importOriginal<typeof import('../../../../../ui/sources/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope')>(),
    runWithServerRequestAuthorityForServerAccountScope: (
        { scope }: { scope: ServerAccountScopeLifetime['scope'] },
        run: (authority: unknown) => unknown,
    ) => run({ scope, context: {}, request: boundary.homeRequest }),
}));
vi.mock('../../../../../ui/sources/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority', () => ({
    readSessionSnapshotForAuthority: boundary.homeSession,
}));
vi.mock('../../../../../ui/sources/sync/domains/transfers/runtime/transferRuntime', async importOriginal => ({
    ...await importOriginal<typeof import('../../../../../ui/sources/sync/domains/transfers/runtime/transferRuntime')>(),
    downloadDaemonWorkspaceFileToDestination: boundary.machineDownload,
    downloadDaemonSessionAttachmentToDestination: async () => ({ ok: false, error: 'The upload handle was not issued' }),
}));

it('opens the transcript recording from the original Session workspace after closing and reopening the review', async () => {
    const { renderHook } = await import('../../../../../ui/sources/dev/testkit/hooks/renderHook');
    const { useTryItRecordingMedia } = await import('../../../../../ui/sources/components/reviews/tryIt/ReviewTryItPlayer');
    const { createPlainV2SessionRecordFixture } = await import('../../../../../ui/sources/dev/testkit/fixtures/sessionFixtures');
    const { normalizePlainSessionRow } = await import('../../../../../ui/sources/sync/domains/session/normalizePlainSessionRow');
    const root = await mkdtemp(join(tmpdir(), 'happier-review-recording-'));
    const project = join(root, 'session-project');
    const capture = join(root, 'tester-cwd');
    const bytes = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from('retained recording')]);
    const sessionId = 'tester-session';
    const recordingId = 'browser_recording_1';
    const scope = { serverId: 'home', accountId: 'alice' };
    const metadata = { machineId: 'tester-machine', path: capture, host: 'tester.local',
        sessionWorkspaceLocationV1: buildSessionWorkspaceLocationV1({
            machineId: 'tester-machine', agentPath: capture, machinePath: project,
        }) };
    const lifetime: ServerAccountScopeLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    try {
        await mkdir(join(project, '.git', 'info'), { recursive: true });
        await mkdir(capture);
        const capturePath = join(capture, 'recording.webm');
        await writeFile(capturePath, bytes);
        const recording = {
            v: 1, recordingId, browserSessionId: 'browser', viewId: 'view', profileId: 'profile',
            targetKind: 'localServicePreview', adapterKind: 'localPreview', renderEngineKind: 'streamedSurface',
            captureKind: 'streamFrameCapture', fidelity: 'streamFrame', startedAtMs: 1000, stoppedAtMs: 2000,
            navigationGenerationStart: 0, navigationGenerationEnd: 1, status: 'finalized', outcomeReason: 'user_stopped', durationMs: 1000, byteSize: bytes.length,
            frameCount: 1, fps: 1, mimeType: 'video/webm', retentionClass: 'preSend',
            redactionLevel: 'metadataOnly', policyState: 'allowed', actionChapters: [], relatedReferences: [],
        } satisfies BrowserRecordingSessionV1;
        const mediaRef = await createBrowserRecordingSessionMediaWriter({
            workingDirectory: capture,
            resolveWorkingDirectory: async () => {
                const path = resolveSessionMachineWorkspacePath({ metadata, currentMachineId: metadata.machineId, candidatePath: metadata.path });
                if (!path) throw new Error('Session workspace unavailable');
                return path;
            },
            pathAllowanceRegistry: createTransferPathAllowanceRegistry(),
            resolveSessionMediaTarget: () => ({ sessionId, messageLocalId: recordingId }),
            commitAttachment: async attachment => {
                const exactPath = buildSessionMessageByLocalIdPath(attachment.sessionId, attachment.localId);
                const row = { id: 'media-message', localId: attachment.localId, seq: 1, createdAt: 1, content: {
                    t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Recording' }, meta: attachment.meta },
                } };
                boundary.homeRequest.mockImplementation(async (path: string) => path === exactPath
                    ? Response.json({ message: row }) : new Response(null, { status: 404 }));
            },
        }).persistRecording({
            recording,
            artifact: { durationMs: 1000, byteSize: bytes.length, frameCount: 1, fps: 1, mimeType: 'video/webm',
                source: { kind: 'local-file', path: capturePath } },
        });
        expect(await readFile(join(project, '.git', 'info', 'exclude'), 'utf8')).toContain('/.happier/uploads/');
        boundary.machineDownload.mockImplementation(async ({ machineId, rootPath, accountScope, request, confinedToWorkingDirectory, destination }) => {
            expect(machineId).toBe('tester-machine');
            expect(accountScope).toEqual(scope);
            expect(confinedToWorkingDirectory).toBe(true);
            const resolved = await resolveWorkspaceFileDownloadSource({ workingDirectory: rootPath, ...request, confinedToWorkingDirectory });
            if (!resolved.success) return { ok: false, error: resolved.error };
            const persisted = await readFile(resolved.source.filePath);
            expect(persisted).toEqual(bytes);
            await destination.writeBytes(persisted);
            return { ok: true };
        });
        await rm(capturePath);
        const published: ReviewTryItRecordingV1 = { recordingId, sessionId, mediaRef, targetId: 'desktop', coverage: 'complete', chapters: [] };
        for (const active of [true, false]) {
            boundary.homeSession.mockImplementation(async ({ sessionId: requested }) => {
                if (requested !== sessionId) throw new Error('Wrong recording Session');
                // Home keeps the Session's place in the owner's half of its row, never in the shared half.
                const session = normalizePlainSessionRow(createPlainV2SessionRecordFixture({ id: sessionId, active, metadata }),
                    { serverId: scope.serverId, accountMode: 'plain' });
                expect(session.metadata).not.toHaveProperty('machineId');
                return { session };
            });
            const { testResetsForTests } = await import('../../../../../ui/sources/dev/vitestTestResets');
            testResetsForTests.get('filePreviewCache')?.();
            const hook = await renderHook(() => useTryItRecordingMedia(published, lifetime, true));
            try {
                await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({
                    failed: false, uri: expect.stringMatching(/^(blob:|file:\/\/\/)/),
                }));
                expect(boundary.machineDownload).toHaveBeenLastCalledWith(expect.objectContaining({ rootPath: project }));
            } finally {
                await hook.unmount();
            }
        }
        expect(boundary.machineDownload).toHaveBeenCalledTimes(2);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});
