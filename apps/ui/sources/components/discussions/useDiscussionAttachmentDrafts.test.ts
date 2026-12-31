import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { renderHook } from '@/dev/testkit';
import { t } from '@/text';
import { installImageAnnotationCanvasBoundary } from '@/dev/testkit/mocks/imageAnnotationCanvas';
import { useDiscussionAttachmentDrafts } from './useDiscussionAttachmentDrafts';

describe('Discussion shared attachment intake', () => {
    it.each([{ kind: 'newDiscussion' as const }, { kind: 'discussion' as const, discussionId: 'marked' }])('marks the second of two identical pictures in a $kind and takes the marks off again', async address => {
        installImageAnnotationCanvasBoundary();
        const hook = await renderHook(() => useDiscussionAttachmentDrafts({
            scope: { serverId: 'marking-home', accountId: 'marking-account' }, address, enabled: true, maxFileBytes: 5000,
        }));
        try {
            const picture = { kind: 'memory' as const, name: 'same.png', mimeType: 'image/png', bytes: new Uint8Array([1]), previewUri: 'data:image/png;base64,AQ==' };
            act(() => { hook.getCurrent().addWebFiles([], { sources: [picture, { ...picture }] }); });
            const edit = () => hook.getCurrent().agentInputAttachments[1]!.stageEdit!;
            const image = { width: 100, height: 60, scale: 1 };
            const marks = [{ id: 'mark', kind: 'blur' as const, rect: { x: 0, y: 0, width: 20, height: 20 }, size: 's' as const }];
            await act(async () => { expect(await edit().commit({ source: { uri: picture.previewUri, ...image }, document: { v: 1, image, marks } })).toEqual({ ok: true, status: 'replaced' }); });
            expect(hook.getCurrent().drafts.map(draft => draft.edit?.document.marks.length)).toEqual([undefined, 1]);
            await act(async () => { expect(await edit().revert()).toEqual({ ok: true, status: 'reverted' }); });
            expect(hook.getCurrent().drafts.map(draft => draft.edit)).toEqual([undefined, undefined]);
        } finally {
            act(() => hook.getCurrent().clearDrafts());
            await hook.unmount();
            vi.unstubAllGlobals();
        }
    });
    it('refuses to send a file whose source is gone and keeps what its row says', async () => {
        const hook = await renderHook(() => useDiscussionAttachmentDrafts({
            scope: { serverId: 'missing-home', accountId: 'missing-account' }, address: { kind: 'newDiscussion' }, enabled: true, maxFileBytes: 50,
        }));
        const missing = { id: 'gone', status: 'error' as const, errorCode: 'attachment_source_missing', error: 'Attach it again',
            source: { kind: 'memory' as const, name: 'gone.txt', bytes: new Uint8Array() } };
        act(() => hook.getCurrent().replaceDrafts([missing]));
        await act(async () => { await expect(hook.getCurrent().prepareSubmission()).rejects.toMatchObject({ rpcErrorCode: 'attachment_source_missing' }); });
        expect(hook.getCurrent().drafts).toMatchObject([{ id: 'gone', status: 'error', error: 'Attach it again' }]);
        act(() => hook.getCurrent().clearDrafts());
        await hook.unmount();
    });
    it('settles and patches only the captured Home when a retained manager binds a new key with the same source', async () => {
        const initial = { scope: { serverId: 'old-home', accountId: 'key-account' },
            address: { kind: 'discussion' as const, discussionId: 'key-discussion' }, enabled: true, maxFileBytes: 50 };
        const hook = await renderHook((options: typeof initial) => useDiscussionAttachmentDrafts(options), { initialProps: initial });
        act(() => { hook.getCurrent().addWebFiles([], { sources: [{ kind: 'memory', name: 'same.txt', bytes: new Uint8Array([1]) }] }); });
        let captured: Awaited<ReturnType<ReturnType<typeof hook.getCurrent>['prepareSubmission']>>['drafts'] = [];
        const oldPatch = hook.getCurrent().applyDraftPatch;
        const oldSettle = hook.getCurrent().settleSubmission;
        await act(async () => { captured = (await hook.getCurrent().prepareSubmission()).drafts; });
        await hook.rerender({ ...initial, scope: { ...initial.scope, serverId: 'new-home' } });
        act(() => hook.getCurrent().replaceDrafts(captured));
        act(() => { oldPatch(captured[0]!.id, { status: 'error' }, captured[0]!.source); oldSettle(captured, 'observed_success'); });
        expect(hook.getCurrent().drafts).toMatchObject([{ id: captured[0]!.id, status: 'pending' }]);
        act(() => hook.getCurrent().clearDrafts());
        await hook.rerender(initial);
        expect(hook.getCurrent().drafts).toEqual([]);
        await hook.unmount();
    });
    it('settles a detached submission through the reopened tray without deleting later or replaced sources', async () => {
        const options = { scope: { serverId: 'detached-home', accountId: 'detached-account' },
            address: { kind: 'discussion' as const, discussionId: 'detached-discussion' }, enabled: true, maxFileBytes: 50 };
        const first = await renderHook(() => useDiscussionAttachmentDrafts(options));
        act(() => { first.getCurrent().addWebFiles([], { sources: [
            { kind: 'memory', name: 'replace-me.txt', bytes: new Uint8Array([1]) },
            { kind: 'memory', name: 'accepted.txt', bytes: new Uint8Array([2]) },
        ] }); });
        let captured: Awaited<ReturnType<ReturnType<typeof first.getCurrent>['prepareSubmission']>>['drafts'] = [];
        const settle = first.getCurrent().settleSubmission;
        await act(async () => { captured = (await first.getCurrent().prepareSubmission()).drafts; });
        await first.unmount();
        const reopened = await renderHook(() => useDiscussionAttachmentDrafts(options));
        act(() => {
            const current = reopened.getCurrent().getDraftsSnapshot();
            reopened.getCurrent().replaceDrafts([{ ...current[0]!, source: { kind: 'memory', name: 'replacement.txt', bytes: new Uint8Array([3]) } }, current[1]!]);
            reopened.getCurrent().addWebFiles([], { sources: [{ kind: 'memory', name: 'later.txt', bytes: new Uint8Array([4]) }] });
            settle(captured, 'observed_success');
        });
        expect(reopened.getCurrent().drafts.map(draft => draft.source.kind === 'web' ? draft.source.file.name : draft.source.name))
            .toEqual(['replacement.txt', 'later.txt']);
        act(() => reopened.getCurrent().clearDrafts());
        await reopened.unmount();
    });
    it('projects indeterminate preparation and retained failure through the existing tray owner', async () => {
        const hook = await renderHook(() => useDiscussionAttachmentDrafts({
            scope: { serverId: 'submission-home', accountId: 'submission-account' }, address: { kind: 'newDiscussion' },
            enabled: true, maxFileBytes: 50,
        }));
        act(() => { hook.getCurrent().addWebFiles([], { sources: [{ kind: 'memory', name: 'retry.txt', bytes: new Uint8Array([7]) }] }); });
        let preparation: Promise<unknown> | undefined;
        act(() => {
            const current = hook.getCurrent();
            // The asserted contract is the observable tray transition, not a missing-method exception.
            const prepare = 'prepareSubmission' in current ? current.prepareSubmission : null;
            if (typeof prepare === 'function') preparation = prepare();
        });
        expect(hook.getCurrent().drafts).toMatchObject([{ status: 'uploading', uploadProgress: undefined }]);
        await act(async () => { await preparation; });
        const submitted = hook.getCurrent().getDraftsSnapshot();
        act(() => hook.getCurrent().settleSubmission(submitted, 'failed', 'attachment_source_unavailable'));
        // The tray says the reason a person can act on, never the wire code.
        expect(hook.getCurrent().drafts).toMatchObject([{ id: submitted[0]!.id, status: 'error', error: t('common.unavailable') }]);
        act(() => hook.getCurrent().settleSubmission(submitted, 'outcome_unknown'));
        expect(hook.getCurrent().drafts).toMatchObject([{ status: 'error', error: t('session.collaboration.discussion.deliveryUnknown') }]);
        act(() => { hook.getCurrent().addWebFiles([], { sources: [{ kind: 'memory', name: 'new.txt', bytes: new Uint8Array([8]) }] }); });
        act(() => hook.getCurrent().settleSubmission(submitted, 'observed_success'));
        expect(hook.getCurrent().drafts).toMatchObject([{ source: { name: 'new.txt' }, status: 'pending' }]);
        act(() => hook.getCurrent().clearDrafts());
        await hook.unmount();
    });
    it('retains the exact draft sources across navigation, isolates Account and removes only submitted files', async () => {
        const options = { scope: { serverId: 'attachment-home', accountId: 'attachment-account' },
            address: { kind: 'discussion' as const, discussionId: 'discussion' }, enabled: true, maxFileBytes: 50 };
        const first = await renderHook(() => useDiscussionAttachmentDrafts(options));
        const file = { kind: 'memory' as const, name: 'original.txt', bytes: new Uint8Array([1]) };
        let submitted = first.getCurrent().getDraftsSnapshot();
        act(() => { first.getCurrent().addWebFiles([], { sources: [file] }); submitted = first.getCurrent().getDraftsSnapshot(); });
        await first.unmount();
        const restored = await renderHook(() => useDiscussionAttachmentDrafts(options));
        expect(restored.getCurrent().drafts).toMatchObject([{ id: submitted[0]!.id, source: file }]);
        const other = await renderHook(() => useDiscussionAttachmentDrafts({ ...options, scope: { ...options.scope, accountId: 'other' } }));
        expect(other.getCurrent().drafts).toEqual([]);
        await other.unmount();
        const captured = restored.getCurrent().getDraftsSnapshot();
        act(() => { restored.getCurrent().addWebFiles([], { sources: [{ ...file, name: 'next.txt' }] }); });
        act(() => { restored.getCurrent().removeSubmittedDrafts(captured); });
        expect(restored.getCurrent().drafts).toHaveLength(1);
        expect(restored.getCurrent().drafts[0]?.source).toMatchObject({ name: 'next.txt' });
        act(() => restored.getCurrent().clearDrafts());
        await restored.unmount();
    });
});
