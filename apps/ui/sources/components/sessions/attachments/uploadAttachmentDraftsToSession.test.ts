import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import { createDeferred } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storage';
import { AttachmentUploadCancelled, recoverRejectedAttachmentDrafts, uploadAttachmentDraftsToSession } from './uploadAttachmentDraftsToSession';
import type { AttachmentDraft } from './attachmentDraftModel';
import { describeUploadFailure } from '@/components/transfers/describeUploadFailure';
import { t } from '@/text';

import { Modal } from '@/modal';
import { TransferFinalizeRecoveryModal } from '@/components/transfers/recovery/TransferFinalizeRecoveryModal';
import {
    createTransferFinalizeRecovery,
    settleTransferFinalizeRecovery,
} from '@/sync/domains/transfers/runtime/transferRuntime/plumbing/directTransferFinalizeRecovery';
import { TRANSFER_FINALIZE_RECOVERY_REQUIRED_ERROR_CODE } from '@/sync/domains/transfers/runtime/transferRuntime/plumbing/directTransferImportClient';

const sessionAttachmentsUploadFileSpy = vi.hoisted(() => vi.fn());
const issuedHandle = { v: 1 as const, sessionId: 's1', id: 'issued-file' };

vi.mock('@/sync/domains/transfers/ops/uploadSessionAttachment', () => ({
    sessionAttachmentsUploadFile: (args: unknown) => sessionAttachmentsUploadFileSpy(args),
}));

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

describe('uploadAttachmentDraftsToSession', () => {
    beforeEach(() => {
        sessionAttachmentsUploadFileSpy.mockReset();
    });

    it.each([undefined, { v: 1 as const, sessionId: 'other-session', id: 'old-issued' }])(
        'reuploads retained path-only or foreign-session drafts before returning issued ingress: %j', async attachmentHandle => {
            const handle = { v: 1 as const, sessionId: 's1', id: 'fresh-issued' };
            sessionAttachmentsUploadFileSpy.mockResolvedValue({ success: true, path: 'fresh.txt', sizeBytes: 1,
                sha256: 'a'.repeat(64), attachmentHandle: handle });
            const source = { kind: 'memory' as const, name: 'note.txt', bytes: new Uint8Array([1]) };
            const checkpoint = vi.fn();
            const result = await uploadAttachmentDraftsToSession({ sessionId: 's1', messageLocalId: 'm1',
                drafts: [{ id: 'd1', source, status: 'uploaded', uploadedPath: 'old.txt', attachmentHandle }],
                config: { uploadLocation: 'workspace', workspaceRelativeDir: '.happier/attachments', vcsIgnoreStrategy: 'none',
                    vcsIgnoreWritesEnabled: false, maxFileBytes: 1024 }, applyDraftPatch: () => {}, onUploadedDraftCheckpoint: checkpoint });
            expect(result.uploaded[0]).toMatchObject({ path: 'fresh.txt', attachmentHandle: handle });
            expect(sessionAttachmentsUploadFileSpy).toHaveBeenCalledWith(expect.objectContaining({ file: source }));
            expect(checkpoint).toHaveBeenCalledWith(expect.objectContaining({ attachmentHandle: handle }));
        },
    );

    it('releases an eager folder result without issuance so the user can retry the original source', async () => {
        const attachmentHandle = { v: 1 as const, sessionId: 's1', id: 'issued-folder' };
        sessionAttachmentsUploadFileSpy.mockResolvedValueOnce({ success: true, path: 'folder', sizeBytes: 1, sha256: 'a'.repeat(64) })
            .mockResolvedValueOnce({ success: true, path: 'folder-retry', sizeBytes: 1, sha256: 'a'.repeat(64), attachmentHandle });
        const draft = { id: 'folder-draft', status: 'pending' as const,
            source: { kind: 'folder' as const, name: 'project', mimeType: 'inode/directory' as const, entries: [{ relativePath: 'note.txt',
                source: { kind: 'memory' as const, name: 'note.txt', bytes: new Uint8Array([1]) } }] } };
        const args = { sessionId: 's1', drafts: [draft], config: { uploadLocation: 'workspace' as const,
            workspaceRelativeDir: '.happier/attachments', vcsIgnoreStrategy: 'none' as const,
            vcsIgnoreWritesEnabled: false, maxFileBytes: 1024 }, applyDraftPatch: vi.fn() };
        await expect(uploadAttachmentDraftsToSession(args)).rejects.toThrow(describeUploadFailure('other', t('machine.thisMachineInSentence')));
        await expect(uploadAttachmentDraftsToSession(args)).resolves.toMatchObject({ uploaded: [{ attachmentHandle }] });
    });

    it('stops Send while its eager folder is pending and reuses the result on a later Send', async () => {
        const { startEagerAttachmentDraftUploads } = await import('./attachmentDraftAdmission');
        const attachmentHandle = { v: 1 as const, sessionId: 's1', id: 'issued-folder' };
        const uploadedFolder = { success: true, path: 'folder', sizeBytes: 1, attachmentHandle };
        const uploading = createDeferred<typeof uploadedFolder>();
        sessionAttachmentsUploadFileSpy.mockReturnValueOnce(uploading.promise);
        const source = { kind: 'folder' as const, name: 'project', mimeType: 'inode/directory' as const, entries: [{ relativePath: 'note.txt',
            source: { kind: 'memory' as const, name: 'note.txt', bytes: new Uint8Array([1]) } }] };
        let draft: AttachmentDraft = { id: 'folder-draft', status: 'pending', source };
        const target = { sessionId: 's1', config: { uploadLocation: 'workspace' as const,
            workspaceRelativeDir: '.happier/attachments', vcsIgnoreStrategy: 'none' as const,
            vcsIgnoreWritesEnabled: false, maxFileBytes: 1024 } };
        const applyDraftPatch = (_id: string, patch: Partial<Omit<AttachmentDraft, 'id' | 'source'>>) => { draft = { ...draft, ...patch }; };
        startEagerAttachmentDraftUploads({ drafts: [draft], target, activeUploads: new Map(), applyDraftPatch });
        await vi.waitFor(() => expect(sessionAttachmentsUploadFileSpy).toHaveBeenCalledTimes(1));
        const send = new AbortController();
        let stopped: unknown;
        const sending = uploadAttachmentDraftsToSession({ ...target, drafts: [draft], applyDraftPatch, signal: send.signal })
            .catch(error => { stopped = error; });
        send.abort();
        try {
            await vi.waitFor(() => expect(stopped).toBeInstanceOf(AttachmentUploadCancelled));
            expect(draft).toMatchObject({ status: 'pending', source });
        } finally {
            uploading.resolve(uploadedFolder);
            await sending;
        }
        await expect(uploadAttachmentDraftsToSession({ ...target, drafts: [draft], applyDraftPatch }))
            .resolves.toMatchObject({ uploaded: [{ attachmentHandle }] });
        expect(sessionAttachmentsUploadFileSpy).toHaveBeenCalledTimes(1);
    });

    it('retires the refused eager folder handle before an explicit retry', async () => {
        const staleHandle = { v: 1 as const, sessionId: 's1', id: 'stale-folder' };
        const freshHandle = { ...staleHandle, id: 'fresh-folder' };
        sessionAttachmentsUploadFileSpy.mockResolvedValueOnce({ success: true, path: 'folder', sizeBytes: 1, attachmentHandle: staleHandle })
            .mockResolvedValueOnce({ success: true, path: 'folder-retry', sizeBytes: 1, attachmentHandle: freshHandle });
        const source = { kind: 'folder' as const, name: 'project', mimeType: 'inode/directory' as const, entries: [{ relativePath: 'note.txt',
            source: { kind: 'memory' as const, name: 'note.txt', bytes: new Uint8Array([1]) } }] };
        let draft: AttachmentDraft = { id: 'folder-draft', status: 'pending', source };
        const args = { sessionId: 's1', config: { uploadLocation: 'workspace' as const,
            workspaceRelativeDir: '.happier/attachments', vcsIgnoreStrategy: 'none' as const,
            vcsIgnoreWritesEnabled: false, maxFileBytes: 1024 },
            applyDraftPatch: (_id: string, patch: Partial<Omit<AttachmentDraft, 'id' | 'source'>>) => { draft = { ...draft, ...patch }; } };
        await uploadAttachmentDraftsToSession({ ...args, drafts: [draft] });
        expect(draft).toMatchObject({ status: 'uploaded', attachmentHandle: staleHandle });
        const submittedDrafts = [draft];
        const refused = await uploadAttachmentDraftsToSession({ ...args, drafts: submittedDrafts });
        const recover = recoverRejectedAttachmentDrafts(
            { code: 'session_attachment_upload_checkpoint_stale' }, submittedDrafts, refused.uploaded,
        );
        expect(recover).toBeDefined();
        const retainedDrafts = recover?.([draft]) ?? [draft];
        expect(retainedDrafts[0].source).toBe(source);
        await expect(uploadAttachmentDraftsToSession({ ...args, drafts: retainedDrafts }))
            .resolves.toMatchObject({ uploaded: [{ attachmentHandle: freshHandle }] });
    });

    it.each(['response', 'throw'] as const)('classifies a raw transfer %s for the tray and send caller', async mode => {
        const raw = 'listen EADDRINUSE: address already in use 127.0.0.1:46001';
        if (mode === 'response') sessionAttachmentsUploadFileSpy.mockResolvedValue({ success: false, error: raw, errorCode: 'EADDRINUSE' });
        else sessionAttachmentsUploadFileSpy.mockRejectedValue(Object.assign(new Error(raw), { errorCode: 'EADDRINUSE' }));
        const applyDraftPatch = vi.fn();
        const source = { kind: 'memory', name: 'screen.png', bytes: new Uint8Array([1]), mimeType: 'image/png' } as const;
        const failure = await uploadAttachmentDraftsToSession({ sessionId: 's1', messageLocalId: 'm1',
            drafts: [{ id: 'image', status: 'pending', source }],
            config: { uploadLocation: 'workspace', workspaceRelativeDir: '.happier/attachments', vcsIgnoreStrategy: 'none',
                vcsIgnoreWritesEnabled: false, maxFileBytes: 1024 }, applyDraftPatch,
        }).catch((error: unknown) => error);
        const humanReason = describeUploadFailure('other', t('machine.thisMachineInSentence'));
        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error).message).toBe(humanReason);
        expect(failure).toMatchObject({ rpcErrorCode: 'EADDRINUSE' });
        expect(applyDraftPatch).toHaveBeenLastCalledWith('image', { status: 'error', error: humanReason, errorCode: 'EADDRINUSE' }, source);
    });

    it.each([
        ['RPC_OUTCOME_UNKNOWN', 'carrierInterrupted'], ['RPC_TRANSPORT_UNAVAILABLE', 'carrierUnavailable'],
    ] as const)('names a lost connection (%s) as that, never as a refusal by the Machine', async (errorCode, reason) => {
        sessionAttachmentsUploadFileSpy.mockResolvedValue({ success: false, error: 'socket has been disconnected', errorCode });
        const failure = await uploadAttachmentDraftsToSession({ sessionId: 's1', messageLocalId: 'm1',
            drafts: [{ id: 'note', status: 'pending', source: { kind: 'memory', name: 'note.txt', bytes: new Uint8Array([1]) } }],
            config: { uploadLocation: 'workspace', workspaceRelativeDir: '.happier/attachments', vcsIgnoreStrategy: 'none',
                vcsIgnoreWritesEnabled: false, maxFileBytes: 1024 }, applyDraftPatch: () => {},
        }).catch((error: unknown) => error);
        expect(failure).toMatchObject({ message: describeUploadFailure(reason, t('machine.thisMachineInSentence')), rpcErrorCode: errorCode });
    });

    it.each([
        ['its display name', 'Studio Mac', 'Studio Mac'],
        ['the host its Session recorded while the Machine is locked', null, 'studio.local'],
    ] as const)('names the computer of the Session at its own Home in the dialog and on the file: %s', async (_case, displayName, name) => {
        const machine = (title: string) => createMachineFixture({ id: 'm1',
            metadata: { ...createMachineFixture().metadata!, host: 'studio.local', displayName: title } });
        const before = storage.getState();
        storage.setState({
            sessions: { s1: createSessionFixture({ id: 's1', serverId: 'home-b',
                metadata: { path: '/repo', host: 'studio.local', homeDir: '/home', machineId: 'm1' } }) },
            machineListByServerId: { 'home-a': [machine('Other Home computer')], 'home-b': [displayName ? machine(displayName)
                : createMachineFixture({ id: 'm1', metadata: null, availability: { kind: 'locked', reason: 'decryption_failed' } })] },
            machineListStatusByServerId: { 'home-a': 'idle', 'home-b': 'idle' },
        });
        try {
            sessionAttachmentsUploadFileSpy.mockResolvedValue({ success: false, error: 'refused', errorCode: 'EACCES_UNKNOWN' });
            const applyDraftPatch = vi.fn();
            const source = { kind: 'memory', name: 'note.txt', bytes: new Uint8Array([1]) } as const;
            const failure = await uploadAttachmentDraftsToSession({ sessionId: 's1', messageLocalId: 'm1',
                sessionTarget: { serverId: 'home-b', accountId: 'alice', sessionId: 's1' },
                drafts: [{ id: 'note', status: 'pending', source }],
                config: { uploadLocation: 'workspace', workspaceRelativeDir: '.happier/attachments', vcsIgnoreStrategy: 'none',
                    vcsIgnoreWritesEnabled: false, maxFileBytes: 1024 }, applyDraftPatch,
            }).catch((error: unknown) => error);
            const message = describeUploadFailure('other', name);
            expect(failure).toMatchObject({ message });
            expect(applyDraftPatch).toHaveBeenLastCalledWith('note', expect.objectContaining({ status: 'error', error: message }), source);
        } finally {
            storage.setState({ sessions: before.sessions, machineListByServerId: before.machineListByServerId,
                machineListStatusByServerId: before.machineListStatusByServerId });
        }
    });

    it('shows that the Session target is unavailable when sending a text attachment', async () => {
        sessionAttachmentsUploadFileSpy.mockResolvedValue({
            success: false,
            error: 'RPC target unavailable',
            errorCode: 'target_unavailable',
        });
        const source = { kind: 'memory', name: 'note.txt', bytes: new Uint8Array([1]), mimeType: 'text/plain' } as const;
        const applyDraftPatch = vi.fn();

        await expect(uploadAttachmentDraftsToSession({
            sessionId: 's1',
            messageLocalId: 'm1',
            drafts: [{ id: 'note', status: 'pending', source }],
            config: {
                uploadLocation: 'workspace',
                workspaceRelativeDir: '.happier/attachments',
                vcsIgnoreStrategy: 'none',
                vcsIgnoreWritesEnabled: false,
                maxFileBytes: 1024,
            },
            applyDraftPatch,
        })).rejects.toMatchObject({ rpcErrorCode: 'target_unavailable' });
        expect(applyDraftPatch).toHaveBeenLastCalledWith('note', {
            status: 'error',
            error: expect.stringContaining(t('errors.actionTargetUnavailable')),
            errorCode: 'target_unavailable',
        }, source);
    });

    it('retains the issued attachment handle in message metadata and on uploaded-draft retry', async () => {
        const { uploadAttachmentDraftsToSession, buildSessionAttachmentIngressMeta } = await import('./uploadAttachmentDraftsToSession');
        const { RawIngressStructuredInputV1Schema } = await import('@happier-dev/protocol/runtime/input/structuredInputV1');
        const handle = { v: 1 as const, sessionId: 's1', id: 'issued-handle' };
        const result = await uploadAttachmentDraftsToSession({
            sessionId: 's1', messageLocalId: 'm1',
            drafts: [{ id: 'd1', source: { kind: 'memory', name: 'screen.png', bytes: new Uint8Array([1]), mimeType: 'image/png' },
                status: 'uploaded', uploadedPath: 'attachments/screen.png', uploadedSizeBytes: 1, attachmentHandle: handle }],
            config: { uploadLocation: 'workspace', workspaceRelativeDir: '.happier/attachments', vcsIgnoreStrategy: 'none',
                vcsIgnoreWritesEnabled: false, maxFileBytes: 1024 },
            applyDraftPatch: () => {},
        });
        const metadata = buildSessionAttachmentIngressMeta(result.uploaded);
        expect(RawIngressStructuredInputV1Schema.parse(metadata.happierStructuredInputV1))
            .toEqual({ v: 1, sessionAttachments: [handle] });
        expect(metadata).not.toHaveProperty('happier');
        expect(result.uploaded[0]?.structuredInput).toMatchObject({ id: 'd1' });
        expect(sessionAttachmentsUploadFileSpy).not.toHaveBeenCalled();
    });

    it('updates draft progress and preserves the uploaded attachment result contract', async () => {
        const { uploadAttachmentDraftsToSession } = await import('./uploadAttachmentDraftsToSession');

        sessionAttachmentsUploadFileSpy.mockResolvedValue({
            success: true,
            path: '.happier/uploads/messages/m1/12345678-file.png',
            sizeBytes: 5,
            sha256: 'h1',
            attachmentHandle: issuedHandle,
        });

        const file = typeof File === 'function'
            ? new File([new TextEncoder().encode('hello')], 'file.png', { type: 'image/png' })
            : ({ name: 'file.png', size: 5, type: 'image/png', slice: () => new Blob([]) } as any);

        const drafts: any[] = [
            {
                id: 'd1',
                source: { kind: 'web', file },
                status: 'pending',
            },
        ];

        const patches: Array<{ id: string; patch: any }> = [];
        const applyDraftPatch = (id: string, patch: any) => {
            patches.push({ id, patch });
        };

        sessionAttachmentsUploadFileSpy.mockImplementation(async ({ onProgress }: any) => {
            onProgress?.({ uploadedBytes: 2, totalBytes: 5 });
            onProgress?.({ uploadedBytes: 5, totalBytes: 5 });
            return {
                success: true,
                path: '.happier/uploads/messages/m1/12345678-file.png',
                sizeBytes: 5,
                sha256: 'h1',
                attachmentHandle: issuedHandle,
            };
        });

        const res = await uploadAttachmentDraftsToSession({
            sessionId: 's1',
            drafts,
            messageLocalId: 'm1',
            config: {
                uploadLocation: 'workspace',
                workspaceRelativeDir: '.happier/uploads',
                vcsIgnoreStrategy: 'git_info_exclude',
                vcsIgnoreWritesEnabled: true,
                maxFileBytes: 25 * 1024 * 1024,
            },
            applyDraftPatch,
        });

        expect(sessionAttachmentsUploadFileSpy).toHaveBeenCalledWith(expect.objectContaining({
            sessionId: 's1',
            messageLocalId: 'm1',
            config: expect.objectContaining({
                uploadLocation: 'workspace',
                workspaceRelativeDir: '.happier/uploads',
            }),
        }));

        expect(res).toEqual({
            messageLocalId: 'm1',
            uploaded: [
                {
                    id: 'd1',
                    name: 'file.png',
                    path: '.happier/uploads/messages/m1/12345678-file.png',
                    mimeType: 'image/png',
                    sizeBytes: 5,
                    sha256: 'h1',
                    attachmentHandle: issuedHandle,
                    structuredInput: {
                        id: 'd1',
                        type: 'localImage',
                        kind: 'localImage',
                        localPath: '.happier/uploads/messages/m1/12345678-file.png',
                        path: '.happier/uploads/messages/m1/12345678-file.png',
                        provenance: { kind: 'sessionAttachmentUpload' },
                        mimeType: 'image/png',
                        name: 'file.png',
                        sizeBytes: 5,
                        sha256: 'h1',
                    },
                },
            ],
        });

        const progressValues = patches
            .map((p) => p.patch?.uploadProgress ?? null)
            .filter((p): p is { uploadedBytes: number; totalBytes: number } => Boolean(p));

        expect(progressValues).toContainEqual({ uploadedBytes: 2, totalBytes: 5 });
        expect(progressValues.at(-1)).toMatchObject({ uploadedBytes: 5, totalBytes: 5 });
        expect(patches.at(-1)?.patch).toMatchObject({
            status: 'uploaded',
            uploadedPath: '.happier/uploads/messages/m1/12345678-file.png',
            uploadedSizeBytes: 5,
            uploadedMimeType: 'image/png',
            sha256: 'h1',
        });
    });

    it.each([
        ['image/png', 'a'.repeat(64), true],
        ['image/jpeg', 'a'.repeat(64), false],
        ['image/png', undefined, false],
    ] as const)('names the stored file of a marked page picture only when it can be verified: %s %s', async (type, sha256, named) => {
        sessionAttachmentsUploadFileSpy.mockResolvedValue({ success: true, path: 'page.png', sizeBytes: 5,
            ...(sha256 ? { sha256 } : {}), attachmentHandle: issuedHandle });
        const source = { kind: 'web' as const, file: new File(['hello'], 'page.png', { type }) };
        const image = { width: 40, height: 30, scale: 1 };
        const drafts: AttachmentDraft[] = [{ id: 'd1', status: 'pending', source,
            browserAnnotation: { annotationId: 'annotation-1', image },
            edit: { original: source, document: { v: 1, image, marks: [
                { id: 'covered', kind: 'element', color: 'blue', rect: { x: 4, y: 4, width: 6, height: 5 }, label: 'Private name' },
                { id: 'cover', kind: 'blur', rect: { x: 1, y: 1, width: 10, height: 10 }, size: 's' },
                { id: 'clear', kind: 'step', color: 'red', size: 's', at: { x: 28, y: 20 }, note: 'Visible note' },
            ] } },
        }];
        const result = await uploadAttachmentDraftsToSession({ sessionId: 's1', messageLocalId: 'm1', drafts,
            config: { uploadLocation: 'workspace', workspaceRelativeDir: '.happier/uploads', vcsIgnoreStrategy: 'git_info_exclude',
                vcsIgnoreWritesEnabled: true, maxFileBytes: 1024 },
            applyDraftPatch: () => {} });
        const annotation = result.uploaded[0]?.browserAnnotation;
        expect(annotation?.marks.marks).toMatchObject([{ id: 'cover' }, { id: 'clear', note: 'Visible note' }]);
        const imageRef = annotation?.imageRef;
        expect(imageRef).toMatchObject({ mediaId: 'issued-file', width: 40, height: 30, sizeBytes: 5 });
        expect(imageRef?.file).toEqual(named
            ? { sessionId: 's1', storage: 'session', path: 'page.png', sha256, mimeType: 'image/png' } : undefined);
    });

    it('does not add structured image metadata for non-image attachments', async () => {
        const { uploadAttachmentDraftsToSession } = await import('./uploadAttachmentDraftsToSession');

        sessionAttachmentsUploadFileSpy.mockResolvedValue({
            success: true,
            path: '.happier/uploads/messages/m1/readme.md',
            sizeBytes: 12,
            sha256: 'h2',
            attachmentHandle: issuedHandle,
        });

        const drafts: any[] = [
            {
                id: 'd1',
                source: {
                    kind: 'native',
                    name: 'readme.md',
                    mimeType: 'text/markdown',
                    uri: 'file:///tmp/readme.md',
                    sizeBytes: 12,
                },
                status: 'pending',
            },
        ];

        const res = await uploadAttachmentDraftsToSession({
            sessionId: 's1',
            drafts,
            messageLocalId: 'm1',
            config: {
                uploadLocation: 'workspace',
                workspaceRelativeDir: '.happier/uploads',
                vcsIgnoreStrategy: 'git_info_exclude',
                vcsIgnoreWritesEnabled: true,
                maxFileBytes: 25 * 1024 * 1024,
            },
            applyDraftPatch: () => {},
        });

        expect(res.uploaded[0]).toEqual({
            id: 'd1',
            name: 'readme.md',
            path: '.happier/uploads/messages/m1/readme.md',
            mimeType: 'text/markdown',
            sizeBytes: 12,
            sha256: 'h2',
            attachmentHandle: issuedHandle,
        });
    });

    it('preserves the upload failure error code on the thrown error', async () => {
        const { uploadAttachmentDraftsToSession } = await import('./uploadAttachmentDraftsToSession');

        sessionAttachmentsUploadFileSpy.mockResolvedValue({
            success: false,
            error: 'Machine target not available for session',
            errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        });

        const drafts: any[] = [
            {
                id: 'd1',
                source: {
                    kind: 'native',
                    name: 'readme.md',
                    mimeType: 'text/markdown',
                    uri: 'file:///tmp/readme.md',
                    sizeBytes: 12,
                },
                status: 'pending',
            },
        ];

        await expect(uploadAttachmentDraftsToSession({
            sessionId: 's1',
            drafts,
            messageLocalId: 'm1',
            config: {
                uploadLocation: 'workspace',
                workspaceRelativeDir: '.happier/uploads',
                vcsIgnoreStrategy: 'git_info_exclude',
                vcsIgnoreWritesEnabled: true,
                maxFileBytes: 25 * 1024 * 1024,
            },
            applyDraftPatch: () => {},
        })).rejects.toMatchObject({
            message: describeUploadFailure('other', t('machine.thisMachineInSentence')),
            rpcErrorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        });
    });

    it('finishes the exact staged attachment without reading or uploading it again', async () => {
        const response = {
            success: true as const,
            path: '.happier/uploads/messages/m1/readme.md',
            sizeBytes: 12,
            sha256: 'sha256',
            attachmentHandle: issuedHandle,
        };
        sessionAttachmentsUploadFileSpy.mockResolvedValueOnce({
            success: false,
            error: 'Finalize recovery is required',
            errorCode: TRANSFER_FINALIZE_RECOVERY_REQUIRED_ERROR_CODE,
            recovery: createTransferFinalizeRecovery({
                expiresAt: Date.now() + 60_000,
                retryFinalize: async () => settleTransferFinalizeRecovery({ status: 'finalized', response }),
                discard: async () => settleTransferFinalizeRecovery({ status: 'discarded' }),
            }),
        });
        let recoveryMessage: unknown;
        vi.mocked(Modal.show).mockImplementationOnce(config => {
            expect(config.component).toBe(TransferFinalizeRecoveryModal);
            recoveryMessage = Reflect.get(config.props ?? {}, 'message');
            const onResolve: unknown = Reflect.get(config.props ?? {}, 'onResolve');
            if (typeof onResolve !== 'function') throw new Error('Missing recovery action handler');
            onResolve('retry_finalize');
            return 'attachment-upload-recovery';
        });

        const result = await uploadAttachmentDraftsToSession({
            sessionId: 's1',
            drafts: [{
                id: 'd1',
                source: {
                    kind: 'native',
                    name: 'readme.md',
                    mimeType: 'text/markdown',
                    uri: 'file:///tmp/readme.md',
                    sizeBytes: 12,
                },
                status: 'pending',
            }],
            messageLocalId: 'm1',
            config: {
                uploadLocation: 'workspace',
                workspaceRelativeDir: '.happier/uploads',
                vcsIgnoreStrategy: 'git_info_exclude',
                vcsIgnoreWritesEnabled: true,
                maxFileBytes: 25 * 1024 * 1024,
            },
            applyDraftPatch: vi.fn(),
        });

        expect(result.uploaded).toHaveLength(1);
        expect(sessionAttachmentsUploadFileSpy).toHaveBeenCalledTimes(1);
        expect(result.uploaded[0]).toMatchObject({ path: response.path, attachmentHandle: issuedHandle });
        expect(recoveryMessage).toContain('readme.md');
    });

    it('awaits the owner checkpoint for each uploaded draft before starting the next file', async () => {
        const { uploadAttachmentDraftsToSession } = await import('./uploadAttachmentDraftsToSession');
        let releaseCheckpoint!: () => void;
        const checkpoint = vi.fn()
            .mockImplementationOnce(() => new Promise<void>((resolve) => {
                releaseCheckpoint = resolve;
            }))
            .mockResolvedValue(undefined);
        sessionAttachmentsUploadFileSpy
            .mockResolvedValueOnce({
                success: true,
                path: '.happier/uploads/messages/m1/first.txt',
                sizeBytes: 5,
                sha256: 'a'.repeat(64),
                attachmentHandle: { ...issuedHandle, id: 'issued-first' },
            })
            .mockResolvedValueOnce({
                success: true,
                path: '.happier/uploads/messages/m1/second.txt',
                sizeBytes: 6,
                sha256: 'b'.repeat(64),
                attachmentHandle: { ...issuedHandle, id: 'issued-second' },
            });

        const pending = uploadAttachmentDraftsToSession({
            sessionId: 's1',
            drafts: [
                {
                    id: 'first',
                    source: { kind: 'memory', name: 'first.txt', bytes: new Uint8Array(5) },
                    status: 'pending',
                },
                {
                    id: 'second',
                    source: { kind: 'memory', name: 'second.txt', bytes: new Uint8Array(6) },
                    status: 'pending',
                },
            ],
            messageLocalId: 'm1',
            config: {
                uploadLocation: 'workspace',
                workspaceRelativeDir: '.happier/uploads',
                vcsIgnoreStrategy: 'git_info_exclude',
                vcsIgnoreWritesEnabled: true,
                maxFileBytes: 25 * 1024 * 1024,
            },
            applyDraftPatch: () => {},
            onUploadedDraftCheckpoint: checkpoint,
        });

        await vi.waitFor(() => expect(checkpoint).toHaveBeenCalledOnce());
        expect(checkpoint).toHaveBeenCalledWith(expect.objectContaining({
            id: 'first',
            uploadedPath: '.happier/uploads/messages/m1/first.txt',
            uploadedSizeBytes: 5,
            sha256: 'a'.repeat(64),
        }));
        expect(sessionAttachmentsUploadFileSpy).toHaveBeenCalledTimes(1);

        releaseCheckpoint();
        await pending;
        expect(sessionAttachmentsUploadFileSpy).toHaveBeenCalledTimes(2);
        expect(checkpoint).toHaveBeenCalledTimes(2);
    });

});
