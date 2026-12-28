import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindAttachmentDraftPersistence, flushAttachmentDraftsForKey, moveAttachmentDraftsForKey,
    readAttachmentDraftsForKey, writeAttachmentDraftsForKey, clearAttachmentDraftsForKey,
    retainAttachmentDraftsForKey, subscribeAttachmentDraftsForKey } from './attachmentDraftMemoryStore';
import { clearAcceptedNewSessionAttachmentDrafts, clearNewSessionAttachmentDrafts, writeNewSessionAttachmentDrafts } from '../new/attachments/newSessionAttachmentDraftStore';
import type { AttachmentDraft } from './attachmentDraftModel';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/sync/domains/state/browserRecordStorage', async () =>
    (await import('@/dev/testkit/mocks/browserRecordStorage')).createBrowserRecordStorageModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('shared attachment source custody', () => {
    it('persists the latest queued intake once and still saves a later order change', async () => {
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: createDesktopSecureStorageBoundary().invoke });
        const records = await import('@/sync/domains/state/browserRecordStorage');
        const update = vi.spyOn(records, 'updateBrowserRecords');
        const persistence = await import('./attachmentDraftPersistence');
        const key = 'queued-intake';
        const scope = { serverId: 'queue-home', accountId: 'queue-member' };
        const files = ['first', 'second'].map((id, index): AttachmentDraft => ({
            id, status: 'pending', source: { kind: 'memory', name: `${id}.txt`, bytes: new Uint8Array([index]) },
        }));
        bindAttachmentDraftPersistence(key, scope);
        const release = retainAttachmentDraftsForKey(key);
        try {
            const first = files[0]!;
            writeAttachmentDraftsForKey(key, [first]);
            writeAttachmentDraftsForKey(key, files);
            await flushAttachmentDraftsForKey(key);

            // The order and every new file land in one transaction, so a reopen never sees half an intake.
            const savedKeys = () => update.mock.calls.map(([, write]) => [...write(new Map()).values.keys()]);
            expect(savedKeys()).toEqual([expect.arrayContaining([expect.stringMatching(new RegExp(`:${key}$`))])]);
            expect(savedKeys()[0]).toHaveLength(3);

            writeAttachmentDraftsForKey(key, [...files].reverse());
            await flushAttachmentDraftsForKey(key);
            expect(savedKeys().slice(1)).toEqual([[expect.stringMatching(new RegExp(`:${key}$`))]]);
            expect((await persistence.readAttachmentDraftRecord(key, scope)).map(draft => draft.source))
                .toEqual([files[1]!.source, first.source]);
        } finally { release(); }
    });

    it('reports a failed local save with its typed cause while preserving the picked source', async () => {
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: createDesktopSecureStorageBoundary().invoke });
        const records = await import('@/sync/domains/state/browserRecordStorage');
        const update = vi.spyOn(records, 'updateBrowserRecords')
            .mockRejectedValue(new DOMException('private storage detail', 'QuotaExceededError'));
        const key = 'failed-source-save';
        const selected: AttachmentDraft = { id: 'chosen', status: 'pending', source: {
            kind: 'memory', name: 'chosen.txt', bytes: new Uint8Array([1]),
        } };
        bindAttachmentDraftPersistence(key, { serverId: 'save-home', accountId: 'save-member' });
        writeAttachmentDraftsForKey(key, [selected]);
        const failure = await flushAttachmentDraftsForKey(key).catch(error => error);
        expect(update).toHaveBeenCalledTimes(1);
        expect(failure).toMatchObject({
            code: 'attachment_persistence_failed',
            failureCause: { phase: 'attachment.draft.persist', errorCode: 'QuotaExceededError' },
        });
        const failed = readAttachmentDraftsForKey(key)[0]!;
        expect(failed.source).toBe(selected.source);
        expect(failed).toMatchObject({ status: 'error', errorCode: 'attachment_persistence_failed', error: expect.any(String) });
        expect(failed.error?.trim()).toBeTruthy();
        expect(failed.error).not.toContain('private storage detail');
    });
    it('releases saved browser files across two closed drafts and recovers the bytes on reopen', async () => {
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: createDesktopSecureStorageBoundary().invoke });
        const scope = { serverId: 'closed-home', accountId: 'closed-account' };
        const keys = ['closed-composer-a', 'closed-composer-b'];
        const releases = keys.map(key => {
            bindAttachmentDraftPersistence(key, scope);
            return subscribeAttachmentDraftsForKey(key, () => {});
        });
        for (const key of keys) {
            writeAttachmentDraftsForKey(key, [{ id: key, status: 'pending', source: {
                kind: 'web', file: new File([key], `${key}.txt`, { type: 'text/plain' }),
            } }]);
        }
        await Promise.all(keys.map(key => flushAttachmentDraftsForKey(key)));
        const countFiles = () => keys.flatMap(readAttachmentDraftsForKey)
            .filter(draft => draft.source.kind === 'web' && draft.source.file instanceof Blob).length;
        const counts = [countFiles()];
        const finishDelivery = retainAttachmentDraftsForKey(keys[0]!);
        releases[0]!();
        counts.push(countFiles());
        finishDelivery();
        counts.push(countFiles());
        releases[1]!();
        counts.push(countFiles());
        expect(counts).toEqual([2, 2, 1, 0]);

        const reopen = subscribeAttachmentDraftsForKey(keys[0]!, () => {});
        try {
            await flushAttachmentDraftsForKey(keys[0]!);
            expect(readAttachmentDraftsForKey(keys[0]!)[0]?.source).toMatchObject({
                kind: 'memory', bytes: new TextEncoder().encode(keys[0]),
            });
        } finally { reopen(); }
    });
    it.each([{ stored: true }, { stored: false }])('tells a reopened composer when its stored files have been read: %j', async ({ stored }) => {
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: createDesktopSecureStorageBoundary().invoke });
        const key = `reopened-composer-${stored}`;
        bindAttachmentDraftPersistence(key, { serverId: 'reopened-home', accountId: 'reopened-account' });
        if (stored) {
            const close = subscribeAttachmentDraftsForKey(key, () => {});
            writeAttachmentDraftsForKey(key, [{ id: 'note', status: 'pending', source: {
                kind: 'web', file: new File(['note'], 'note.txt', { type: 'text/plain' }),
            } }]);
            await flushAttachmentDraftsForKey(key);
            close();
        }
        const { renderHook } = await import('@/dev/testkit/hooks/renderHook');
        const { useAttachmentDraftManager } = await import('./useAttachmentDraftManager');
        const seen: Array<readonly [loading: boolean, files: number]> = [];
        const hook = await renderHook(() => {
            const manager = useAttachmentDraftManager({ enabled: true, maxFileBytes: 1024, memoryKey: key });
            seen.push([manager.draftsLoading, manager.drafts.length]);
            return manager;
        });
        try {
            expect(seen[0]).toEqual([true, 0]);
            await vi.waitFor(() => expect(hook.getCurrent().draftsLoading).toBe(false), { timeout: 5_000 });
            // Never "read, and nothing there" while the stored file is still on its way.
            expect(seen.filter(([loading]) => !loading).every(([, files]) => files === (stored ? 1 : 0))).toBe(true);
        } finally { await hook.unmount(); }
    });

    it('releases saved browser files when their Account retires with no active consumer', async () => {
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: createDesktopSecureStorageBoundary().invoke });
        const { storage } = await import('@/sync/domains/state/storageStore');
        const {
            getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot,
        } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const scope = { serverId: 'retired-draft-home', accountId: 'old-draft-account' };
        const { profileScope: previousScope, profile: previousProfile } = storage.getState();
        const previousSnapshot = getAppliedActiveServerSnapshot();
        const previousAvailability = isAppliedActiveServerRuntimeAvailable();
        try {
            publishAppliedActiveServerSnapshot({
                serverId: scope.serverId, serverUrl: 'https://draft.example.test', generation: previousSnapshot.generation + 1,
            });
            storage.getState().activateProfileScope(scope);
            const key = 'retired-browser-composer';
            bindAttachmentDraftPersistence(key, scope);
            writeAttachmentDraftsForKey(key, [{ id: 'a', status: 'pending', source: {
                kind: 'web', file: new File(['draft'], 'draft.txt'),
            } }]);
            await flushAttachmentDraftsForKey(key);
            const fileCount = () => readAttachmentDraftsForKey(key).filter(draft => draft.source.kind === 'web').length;
            const counts = [fileCount()];
            // A read-through after saving can materialize bytes even with no mounted reader.
            await flushAttachmentDraftsForKey(key);
            expect(readAttachmentDraftsForKey(key)).toHaveLength(1);
            storage.getState().activateProfileScope({ ...scope, accountId: 'next-draft-account' });
            counts.push(fileCount());
            expect(counts).toEqual([0, 0]);
            expect(readAttachmentDraftsForKey(key)).toHaveLength(0);
        } finally {
            storage.getState().clearProfileScope();
            storage.setState({ profileScope: previousScope, profile: previousProfile });
            publishAppliedActiveServerSnapshot(previousSnapshot, previousAvailability);
        }
    });
    it('preserves the immutable environment handle across memory snapshots', () => {
        const source = { kind: 'memory' as const, name: 'chosen.txt', bytes: new Uint8Array([1]) };
        writeAttachmentDraftsForKey('source-custody', [{ id: 'chosen', source, status: 'pending' }]);
        expect(readAttachmentDraftsForKey('source-custody')[0]?.source).toBe(source);
        clearAttachmentDraftsForKey('source-custody');
    });
    it('settles New Session custody without deleting a newer same-id source replacement', () => {
        const selected: AttachmentDraft = { id: 'selected', source: { kind: 'memory', name: 'chosen.txt', bytes: new Uint8Array([1]) }, status: 'pending' };
        const replacement: AttachmentDraft = { ...selected, source: { ...selected.source } };
        writeNewSessionAttachmentDrafts('same-source-flow', [replacement]);
        expect(clearAcceptedNewSessionAttachmentDrafts('same-source-flow', [selected])).toEqual([replacement]);
        clearNewSessionAttachmentDrafts('same-source-flow');
    });
    it('moves cold sources after hydration, preserving intake added while the read is pending', async () => {
        const secure = createDesktopSecureStorageBoundary();
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: secure.invoke });
        const scope = { serverId: 'move-home', accountId: 'move-account' };
        const from = 'cold-occurrence';
        const to = 'next-occurrence';
        const source: AttachmentDraft = { id: 'restored', status: 'pending',
            source: { kind: 'memory', name: 'old.txt', bytes: new Uint8Array([1]) } };
        const newer: AttachmentDraft = { id: 'newer', status: 'pending',
            source: { kind: 'memory', name: 'new.txt', bytes: new Uint8Array([2]) } };
        const persistence = await import('./attachmentDraftPersistence');
        await persistence.writeAttachmentDraftRecord(from, scope, [source]);
        const records = await import('@/sync/domains/state/browserRecordStorage');
        const readRecord = records.readBrowserRecord;
        let releaseRead: (() => void) | undefined;
        let startedRead: (() => void) | undefined;
        const heldRead = new Promise<void>(resolve => { releaseRead = resolve; });
        const readStarted = new Promise<void>(resolve => { startedRead = resolve; });
        vi.spyOn(records, 'readBrowserRecord').mockImplementation(async key => {
            if (key.endsWith(`:${from}`)) { startedRead?.(); await heldRead; }
            return readRecord(key);
        });
        bindAttachmentDraftPersistence(from, scope);
        bindAttachmentDraftPersistence(to, scope);
        const release = retainAttachmentDraftsForKey(to);
        const moving = moveAttachmentDraftsForKey(from, to);
        await readStarted;
        writeAttachmentDraftsForKey(to, [newer]);
        const savedBeforeMove = await records.listBrowserRecords('composer-attachment-sources-v1');
        expect([...savedBeforeMove.keys()].some(key => key.endsWith(`:${from}`))).toBe(true);
        releaseRead?.();
        await moving;
        await Promise.all([flushAttachmentDraftsForKey(from), flushAttachmentDraftsForKey(to)]);
        expect(readAttachmentDraftsForKey(from)).toEqual([]);
        expect(readAttachmentDraftsForKey(to).map(draft => draft.id)).toEqual(['restored', 'newer']);
        expect(await persistence.readAttachmentDraftRecord(from, scope)).toEqual([]);
        expect((await persistence.readAttachmentDraftRecord(to, scope)).map(draft => draft.source)).toEqual([source.source, newer.source]);
        release();
    });
});
