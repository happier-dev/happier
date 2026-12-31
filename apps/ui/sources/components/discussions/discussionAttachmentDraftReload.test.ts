import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('@/sync/domains/state/browserRecordStorage', async () => {
    const { createBrowserRecordStorageModuleMock } = await import('@/dev/testkit/mocks/browserRecordStorage');
    return createBrowserRecordStorageModuleMock();
});
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const options = { scope: { serverId: 'reload-home', accountId: 'person' },
    address: { kind: 'discussion' as const, discussionId: 'reload-discussion' }, enabled: true, maxFileBytes: 50 };

/** The App as it starts again: every module is new, only what the device stored is left. */
async function openComposer() {
    vi.resetModules();
    const { renderHook } = await import('@/dev/testkit');
    const { useDiscussionAttachmentDrafts } = await import('./useDiscussionAttachmentDrafts');
    const hook = await renderHook(() => useDiscussionAttachmentDrafts(options));
    await vi.waitFor(() => { expect(hook.getCurrent().draftsLoading).toBe(false); });
    return hook;
}
const names = (hook: Awaited<ReturnType<typeof openComposer>>) => hook.getCurrent().drafts.map(draft => draft.source.kind === 'web' ? draft.source.file.name : draft.source.name);

afterEach(async () => {
    const { clearBrowserRecords } = await import('@/sync/domains/state/browserRecordStorage');
    await clearBrowserRecords();
    vi.unstubAllGlobals();
    vi.resetModules();
});

describe('Discussion files after a reload', () => {
    it('keeps an unsent file, and removes one whose send finished after the composer closed', async () => {
        const secure = createDesktopSecureStorageBoundary();
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: secure.invoke });
        const first = await openComposer();
        act(() => { first.getCurrent().addWebFiles([], { sources: [{ kind: 'memory', name: 'price-list.txt', bytes: new Uint8Array([1, 2]) }] }); });
        const id = first.getCurrent().drafts[0]!.id;
        await act(async () => { await first.getCurrent().prepareDraftsForSubmit(); });
        await first.unmount();
        const { listBrowserRecords } = await import('@/sync/domains/state/browserRecordStorage');
        const stored = [...await listBrowserRecords('')].flat().join('\n');
        expect(stored).toContain('composer-attachment-sources-v1');
        expect(stored).not.toContain('price-list.txt');

        const reopened = await openComposer();
        expect(reopened.getCurrent().drafts).toMatchObject([{ id, status: 'pending', source: { name: 'price-list.txt', bytes: new Uint8Array([1, 2]) } }]);

        const settle = reopened.getCurrent().settleSubmission;
        let sent: Awaited<ReturnType<ReturnType<typeof reopened.getCurrent>['prepareSubmission']>> | undefined;
        await act(async () => { sent = await reopened.getCurrent().prepareSubmission(); });
        const { flushAttachmentDraftsForKey } = await import('@/components/sessions/attachments/attachmentDraftMemoryStore');
        const { serverAccountScopedResourceKey } = await import('@/sync/domains/scope/serverAccountScope');
        const { canonicalSessionDraftAddressV2 } = await import('@happier-dev/protocol/drafts/sessionDraftsV2');
        await reopened.unmount();
        settle(sent!.drafts, 'observed_success');
        await flushAttachmentDraftsForKey(serverAccountScopedResourceKey(options.scope, canonicalSessionDraftAddressV2(options.address)));

        const last = await openComposer();
        expect(names(last)).toEqual([]);
        await last.unmount();
    });
});
