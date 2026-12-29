import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { flushAttachmentDraftsForKey, retainAttachmentDraftsForKey } from '@/components/sessions/attachments/attachmentDraftMemoryStore';
import { resolveSessionAttachmentDraftScope, sessionAttachmentDraftKey, writeSessionAttachmentDrafts } from '@/components/sessions/attachments/sessionAttachmentDraftStore';
import { useAttachmentDraftManager } from '@/components/sessions/attachments/useAttachmentDraftManager';
import { createExistingSessionComposerDocumentOwner } from '@/components/sessions/composer/existingSessionComposerDocumentOwner';
import { readPresentationNotices, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { insertComposerAttachmentReferences } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { renderHook } from '@/dev/testkit';
import { createSessionAccessFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { Modal } from '@/modal';
import { clearBrowserRecords } from '@/sync/domains/state/browserRecordStorage';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { configureSessionDraftRepository, resetSessionDraftRepositoryForTests, writeExistingSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';

import { deleteExistingSessionDraft } from './deleteExistingSessionDraft';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
const attachmentStorage = vi.hoisted(() => ({ failRead: false, failRemoval: false }));
vi.mock('@/sync/domains/state/browserRecordStorage', async () => {
    const records = (await import('@/dev/testkit/mocks/browserRecordStorage')).createBrowserRecordStorageModuleMock();
    const updateBrowserRecords: typeof records.updateBrowserRecords = (keys, update) =>
        records.updateBrowserRecords(keys, (current) => {
            const next = update(current);
            if (attachmentStorage.failRemoval && next.deletePrefix?.includes('composer-attachment-sources-v1')) {
                throw new DOMException('Attachment storage write failed', 'UnknownError');
            }
            return next;
        });
    return {
        ...records,
        updateBrowserRecords,
        async readBrowserRecord(key: string) {
            if (attachmentStorage.failRead && key.includes('composer-attachment-sources-v1')) {
                throw new DOMException('Attachment storage read failed', 'UnknownError');
            }
            return records.readBrowserRecord(key);
        },
    };
});
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const scope = { serverId: 'draft-home', accountId: 'draft-account' };

describe('deleting picked files from a Session draft', () => {
    beforeEach(async () => {
        attachmentStorage.failRead = false;
        attachmentStorage.failRemoval = false;
        vi.mocked(Modal.confirm).mockClear();
        resetSessionDraftRepositoryForTests();
        configureSessionDraftRepository({ syncEnabled: false });
        const secure = createDesktopSecureStorageBoundary();
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async (command: string, args?: Record<string, unknown>) => {
            if (command === 'desktop_capture_read_prepared_png') throw { code: 'prepared_missing' };
            return secure.invoke(command, args);
        } });
        await prepareSessionDraftPersistenceStorage();
    });

    afterEach(async () => {
        retirePresentationNotice();
        await clearBrowserRecords();
        vi.unstubAllGlobals();
    });

    it.each(['open', 'closed'] as const)('deletes text and files while the composer is %s and restores them alongside newer work', async (state) => {
        const sessionId = `picked-files-${state}`;
        const ref = { kind: 'session', sessionId } as const;
        const key = sessionAttachmentDraftKey(resolveSessionAttachmentDraftScope({ ...scope, sessionId }));
        const owner = createExistingSessionComposerDocumentOwner({ scope, ref });
        const mountPicker = () => renderHook(() => useAttachmentDraftManager({
            enabled: true,
            maxFileBytes: 1024,
            memoryKey: key,
            onPickedDrafts: (drafts) => {
                const result = insertComposerAttachmentReferences({
                    ref, scope, items: drafts.map(draft => ({ draft })),
                    sessionBinding: { scope, session: { id: sessionId, active: true, access: createSessionAccessFixture() }, isCurrent: () => true },
                });
                expect(result.status).toBe('applied');
            },
        }));
        let hook: Awaited<ReturnType<typeof mountPicker>> | null = await mountPicker();
        const labels = () => hook?.getCurrent().agentInputAttachments.map(attachment => attachment.label);
        const pick = async (file: File) => act(async () => {
            hook?.getCurrent().addPickedAttachments([{ kind: 'web', file }]);
            await flushAttachmentDraftsForKey(key);
        });

        try {
            writeExistingSessionDraft({ scope, sessionId, patch: { text: 'Original draft' } });
            const original = new File(['original bytes'], 'original.txt', { type: 'text/plain' });
            await pick(original);
            expect(labels()).toEqual([original.name]);
            const originalDocument = owner.read().document;
            expect(originalDocument.structuredInputMentions).toHaveLength(1);
            expect(originalDocument.composerAttachments).toEqual([]);

            if (state === 'closed') {
                await hook.unmount();
                hook = null;
            }
            await act(async () => deleteExistingSessionDraft({ scope, sessionId }));
            expect(Modal.confirm).not.toHaveBeenCalled();
            expect(owner.read().document.text).toBe('');
            if (!hook) hook = await mountPicker();
            await act(async () => flushAttachmentDraftsForKey(key));
            expect(labels()).toEqual([]);

            writeExistingSessionDraft({ scope, sessionId, patch: { text: 'Newer draft' } });
            const newer = new File(['newer bytes'], 'newer.txt', { type: 'text/plain' });
            await pick(newer);
            const newerDocument = owner.read().document;
            const undo = readPresentationNotices().find(notice => notice.undo)?.undo;
            expect(undo).toBeDefined();
            await act(async () => {
                undo?.run();
                await flushAttachmentDraftsForKey(key);
            });
            expect(labels()).toEqual([original.name, newer.name]);
            expect(owner.read().document.text).toBe(`${newerDocument.text}\n\n${originalDocument.text}`);
            expect(owner.read().document.structuredInputMentions).toHaveLength(2);
            const source = hook.getCurrent().getDraftsSnapshot()[0]?.source;
            if (state === 'open') {
                expect(source?.kind).toBe('web');
                if (source?.kind === 'web') expect(source.file).toBe(original);
            }
            else expect(source).toMatchObject({ kind: 'memory', bytes: new TextEncoder().encode('original bytes') });
        } finally {
            await hook?.unmount();
        }
    });

    it('asks before removing a saved file whose source is missing, then deletes it without Undo', async () => {
        const sessionId = 'picked-file-missing';
        const ref = { kind: 'session', sessionId } as const;
        const attachmentScope = resolveSessionAttachmentDraftScope({ ...scope, sessionId });
        const key = sessionAttachmentDraftKey(attachmentScope);
        const owner = createExistingSessionComposerDocumentOwner({ scope, ref });
        writeExistingSessionDraft({ scope, sessionId, patch: { text: 'Draft with a missing capture' } });
        const release = retainAttachmentDraftsForKey(key);
        try {
            writeSessionAttachmentDrafts(attachmentScope, [{ id: 'missing-capture', status: 'pending', source: {
                kind: 'memory', name: 'capture.png', mimeType: 'image/png', bytes: new Uint8Array([1, 2, 3]),
                savedFile: { kind: 'capture', captureRef: 'removed-capture', content: 'prepared' },
            } }]);
            await flushAttachmentDraftsForKey(key);
        } finally {
            release();
        }
        const hook = await renderHook(() => useAttachmentDraftManager({ enabled: true, memoryKey: key, maxFileBytes: 1024 }));
        try {
            await act(async () => flushAttachmentDraftsForKey(key));
            expect(hook.getCurrent().agentInputAttachments).toMatchObject([{ label: 'capture.png', errorCode: 'attachment_source_missing' }]);
            await act(async () => deleteExistingSessionDraft({ scope, sessionId }));
            expect(Modal.confirm).toHaveBeenCalledOnce();
            expect(owner.read().document.text).toBe('Draft with a missing capture');
            expect(hook.getCurrent().agentInputAttachments).toHaveLength(1);

            vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
            await act(async () => deleteExistingSessionDraft({ scope, sessionId }));
            expect(owner.read().document.text).toBe('');
            expect(hook.getCurrent().agentInputAttachments).toEqual([]);
            expect(readPresentationNotices()).toEqual([]);
        } finally {
            await hook.unmount();
        }
    });

    it('offers Undo beside a file cleanup error and restores the source on reopening', async () => {
        const sessionId = 'picked-file-cleanup-error';
        const ref = { kind: 'session', sessionId } as const;
        const attachmentScope = resolveSessionAttachmentDraftScope({ ...scope, sessionId });
        const key = sessionAttachmentDraftKey(attachmentScope);
        const owner = createExistingSessionComposerDocumentOwner({ scope, ref });
        const bytes = new Uint8Array([1, 2, 3]);
        const release = retainAttachmentDraftsForKey(key);
        try {
            writeExistingSessionDraft({ scope, sessionId, patch: { text: 'Draft words' } });
            writeSessionAttachmentDrafts(attachmentScope, [{
                id: 'local-file', status: 'pending', source: { kind: 'memory', name: 'local.txt', mimeType: 'text/plain', bytes },
            }]);
            await flushAttachmentDraftsForKey(key);

            attachmentStorage.failRemoval = true;
            const outcome = await deleteExistingSessionDraft({ scope, sessionId }).catch((error: unknown) => error);
            expect(owner.read().document.text).toBe('');
            const notices = readPresentationNotices();
            const undo = notices.find(notice => notice.undo)?.undo;
            expect(undo).toBeDefined();
            expect(notices).toEqual(expect.arrayContaining([expect.objectContaining({
                severity: 'error', code: 'attachment_persistence_failed',
            })]));
            expect(outcome).toBeUndefined();
            undo?.run();
            await flushAttachmentDraftsForKey(key);
            expect(owner.read().document.text).toBe('Draft words');
        } finally {
            release();
        }

        const hook = await renderHook(() => useAttachmentDraftManager({ enabled: true, memoryKey: key, maxFileBytes: 1024 }));
        try {
            await act(async () => flushAttachmentDraftsForKey(key));
            expect(hook.getCurrent().getDraftsSnapshot()).toMatchObject([
                { id: 'local-file', status: 'pending', source: { name: 'local.txt', bytes } },
            ]);
        } finally {
            await hook.unmount();
        }
    });

    it('deletes a text draft and offers Undo when attachment storage cannot be read', async () => {
        const sessionId = 'text-draft-attachment-read-error';
        const owner = createExistingSessionComposerDocumentOwner({ scope, ref: { kind: 'session', sessionId } });
        writeExistingSessionDraft({ scope, sessionId, patch: { text: 'Only words' } });
        attachmentStorage.failRead = true;

        const outcome = await deleteExistingSessionDraft({ scope, sessionId }).catch((error: unknown) => error);
        expect(owner.read().document.text).toBe('');
        expect(outcome).toBeUndefined();
        expect(Modal.confirm).not.toHaveBeenCalled();
        const undo = readPresentationNotices().find(notice => notice.undo)?.undo;
        expect(undo).toBeDefined();
        undo?.run();
        expect(owner.read().document.text).toBe('Only words');
    });
});
