import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { act } from 'react';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createRpcCallError } from '@happier-dev/protocol/rpcErrors';

import { createSessionSystemRecordHttpFixture } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionFixture, renderHook } from '@/dev/testkit';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

await loadSyncSingletonForTests();
const { uploadAttachmentDraftsToSession } = await import('@/components/sessions/attachments/uploadAttachmentDraftsToSession');
const { useFilePreviewSource } = await import('./useFilePreviewSource');
const { storage } = await import('@/sync/domains/state/storage');
const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');

it.each([
    { name: 'previews the uploaded browser file without a transfer and fetches it after reopening the Account', readable: true, retry: null },
    { name: 'sends and downloads the preview when the original file can no longer be read', readable: false, retry: null },
    { name: 'updates an open thumbnail when the stage later loads its attachment', readable: false, retry: 'stage' },
    { name: 'recovers an open thumbnail on a wake from its exact remote Home and Account', readable: false, retry: 'reconnect' },
])('$name', async ({ readable, retry }) => {
    const bytes = new Uint8Array(6_753_618);
    bytes.set(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=', 'base64'));
    const file = new File([bytes], 'picture.png', { type: 'image/png' });
    // The upload reads slices; only the whole-file read for the preview meets the deleted original.
    if (!readable) file.arrayBuffer = async () => { throw new DOMException('The file could not be read.', 'NotReadableError'); };
    const path = '.happier/uploads/messages/message-a/picture.png';
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const attachmentHandle = { v: 1 as const, sessionId: 's1', id: 'issued-picture' };
    const chunkSizeBytes = 256_000;
    const received = createHash('sha256');
    let uploadChunks = 0;
    const downloadRequests: unknown[] = [];
    const detail = createSessionSystemRecordHttpFixture({ sessionId: attachmentHandle.sessionId, records: [] });
    const network = await installSessionOpsNetworkBoundary();
    network.setHttpResponder(async (url, init) => new URL(String(url)).pathname === `/v2/sessions/${attachmentHandle.sessionId}`
        ? await detail.request(url, init) : null);
    network.setRpcResponder(async ({ method, payload }) => {
        switch (method) {
            case RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT:
                return { success: true, uploadId: 'upload-a', chunkSizeBytes, expiresAt: Date.now() + 60_000 };
            case RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK: {
                const { index, contentBase64 } = payload as { index: number; contentBase64: string };
                expect(index).toBe(uploadChunks++);
                received.update(Buffer.from(contentBase64, 'base64'));
                return { success: true };
            }
            case RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE:
                return { success: true, path, sizeBytes: bytes.length, sha256, attachmentHandle };
            case RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT:
                downloadRequests.push(payload);
                if (retry && downloadRequests.length === 1) {
                    const failure = { error: 'Connection lost', errorCode: RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE };
                    if (retry === 'reconnect') throw createRpcCallError(failure);
                    return { success: false, ...failure };
                }
                return { success: true, downloadId: 'download-a', chunkSizeBytes, sizeBytes: bytes.length, name: file.name };
            case RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK: {
                const { index } = payload as { index: number };
                const end = (index + 1) * chunkSizeBytes;
                return { success: true, isLast: end >= bytes.length,
                    contentBase64: Buffer.from(bytes.subarray(index * chunkSizeBytes, end)).toString('base64') };
            }
            case RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_FINALIZE:
                return { success: true };
            default:
                throw new Error(`Unexpected daemon RPC ${method}`);
        }
    });
    const openPreview = async (serverId: string, item: Awaited<ReturnType<typeof uploadAttachmentDraftsToSession>>['uploaded'][number]) =>
        await renderHook(() => useFilePreviewSource({
            source: { kind: 'attachment', handle: item.attachmentHandle, fileName: item.path, serverId },
            enabled: true,
            cacheKey: item.sha256,
            mimeType: item.mimeType,
            sizeBytes: item.sizeBytes,
        }));
    const renderPreview = async (...input: Parameters<typeof openPreview>) => {
        const hook = await openPreview(...input);
        try {
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: 'loaded' }));
            const contents = await (await fetch(hook.getCurrent().uri!)).arrayBuffer();
            expect(createHash('sha256').update(Buffer.from(contents)).digest('hex')).toBe(sha256);
        } finally {
            await hook.unmount();
        }
    };
    try {
        const home = await network.addHome('https://picture-upload.example.test', 'alice');
        await setActiveServerId(home.id);
        const restoreSession = async () => {
            await restoreConnectionToActiveServer({ token: home.token });
            storage.getState().activateProfileScope({ serverId: home.id, accountId: home.accountId });
            storage.getState().applySessions([createSessionFixture({ id: attachmentHandle.sessionId, serverId: home.id })]);
        };
        await restoreSession();
        const { uploaded } = await uploadAttachmentDraftsToSession({
            sessionId: attachmentHandle.sessionId,
            sessionTarget: { serverId: home.id, accountId: home.accountId, sessionId: attachmentHandle.sessionId },
            messageLocalId: 'message-a',
            drafts: [{ id: 'file-a', status: 'pending', source: { kind: 'web', file } }],
            config: { uploadLocation: 'workspace', workspaceRelativeDir: '.happier/attachments',
                vcsIgnoreStrategy: 'none', vcsIgnoreWritesEnabled: false, maxFileBytes: file.size },
            applyDraftPatch: () => {},
        });
        expect(uploadChunks).toBe(27);
        expect(received.digest('hex')).toBe(sha256);
        expect(uploaded).toMatchObject([{ path, sha256, attachmentHandle }]);
        if (retry === 'reconnect') {
            const focused = await network.addHome('https://picture-upload-focused.example.test', 'bob');
            await disconnectActiveServerConnection();
            await setActiveServerId(focused.id);
            await restoreConnectionToActiveServer({ token: focused.token });
            const thumbnail = await openPreview(home.id, uploaded[0]!);
            const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
            try {
                await vi.waitFor(() => expect(thumbnail.getCurrent()).toMatchObject({
                    status: 'error', errorCode: RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE,
                }));
                await act(async () => {
                    publishHomeAccountChange(focused.id, undefined, { source: 'connected', socketAccountId: focused.accountId });
                    publishHomeAccountChange(home.id, undefined, { source: 'connected', socketAccountId: focused.accountId });
                });
                expect(downloadRequests).toHaveLength(1);
                await act(async () => {
                    publishHomeAccountChange(home.id, undefined, { source: 'connected', socketAccountId: home.accountId });
                });
                await vi.waitFor(() => expect(thumbnail.getCurrent().status).toBe('loaded'));
                expect(downloadRequests).toHaveLength(2);
            } finally {
                await thumbnail.unmount();
            }
            return;
        }
        if (retry === 'stage') {
            const thumbnail = await openPreview(home.id, uploaded[0]!);
            try {
                await vi.waitFor(() => expect(thumbnail.getCurrent().status).toBe('error'));
                const stage = await openPreview(home.id, uploaded[0]!);
                try {
                    await vi.waitFor(() => expect(stage.getCurrent().status).toBe('loaded'));
                    await vi.waitFor(() => expect(thumbnail.getCurrent()).toMatchObject({
                        status: 'loaded', uri: stage.getCurrent().uri,
                    }));
                    expect(downloadRequests).toHaveLength(2);
                } finally {
                    await stage.unmount();
                }
            } finally {
                await thumbnail.unmount();
            }
            return;
        }
        await renderPreview(home.id, uploaded[0]!);
        expect(downloadRequests).toHaveLength(readable ? 0 : 1);
        if (!readable) return;

        await disconnectActiveServerConnection();
        await restoreSession();
        await renderPreview(home.id, uploaded[0]!);
        expect(downloadRequests).toEqual([{ t: 'session_attachment_download_v1', attachmentHandle }]);
    } finally {
        await disconnectActiveServerConnection();
        await network.dispose();
    }
});
