import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import {
    createRpcCallError,
    MACHINE_RPC_TIMEOUT_ERROR_CODE,
    MACHINE_RPC_UNREACHABLE_ERROR_CODE,
    RPC_ERROR_CODES,
} from '@happier-dev/protocol/rpcErrors';

import { createDeferred, renderHook } from '@/dev/testkit';
import { createWorkspaceFileDownloadHarness } from '@/dev/testkit/harness/workspaceFileDownloadHarness';
import type { TransferFinalizeRecoveryAction } from '@/sync/domains/transfers/runtime/transferRuntime';

import { resolveWorkspaceFileUploadTarget } from '../../../../../cli/src/transfers/targets/resolveWorkspaceFileUploadTarget';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({ Platform: { OS: 'web' } }));
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key, params) => typeof params?.path === 'string' ? `${key} ${params.path}` : key }));

const { useWorkspaceFileTransfers } = await import('@/hooks/workspaces/transfers/useWorkspaceFileTransfers');
const { TransferFinalizeRecoveryModal } = await import('@/components/transfers/recovery/TransferFinalizeRecoveryModal');
const { Modal } = await import('@/modal');
const { describeUploadFailure } = await import('@/components/transfers/describeUploadFailure');
const originalModalShow = vi.mocked(Modal.show).getMockImplementation();

describe('useWorkspaceFileTransfers upload pipeline', () => {
    let harness: Awaited<ReturnType<typeof createWorkspaceFileDownloadHarness>>;

    beforeEach(async () => {
        vi.clearAllMocks();
        harness = await createWorkspaceFileDownloadHarness();
        harness.setStatResponse({ success: true, exists: false });
    });

    afterEach(async () => {
        await act(async () => { await harness?.reset(); });
        vi.restoreAllMocks();
        if (originalModalShow) vi.mocked(Modal.show).mockImplementation(originalModalShow);
    });

    function uploadInput(file = new File(['hello'], 'hello.txt', { type: 'text/plain' })) {
        return {
            destinationDir: 'workspace/files',
            entries: [{ kind: 'web' as const, file, relativePath: 'hello.txt' }],
        };
    }

    async function renderTransfers(options: Omit<Parameters<typeof useWorkspaceFileTransfers>[0], 'workspaceScope'> = {}) {
        return await renderHook(() => useWorkspaceFileTransfers({ workspaceScope: harness.scope, ...options }));
    }

    function observeRecoveryPrompt(onMessage?: (message: unknown) => void) {
        const prompt = createDeferred<(action: TransferFinalizeRecoveryAction | null) => void>();
        vi.mocked(Modal.show).mockImplementation(config => {
            if (config.component === TransferFinalizeRecoveryModal) {
                // Modal presentation is the UI boundary; the continuation and its retry stay real.
                onMessage?.(Reflect.get(config.props ?? {}, 'message'));
                const onResolve: unknown = Reflect.get(config.props ?? {}, 'onResolve');
                if (typeof onResolve !== 'function') throw new Error('Recovery prompt has no public choice handler');
                prompt.resolve(action => {
                    if (action) onResolve(action);
                    else config.onRequestClose?.();
                });
                return 'workspace-upload-recovery';
            }
            if (!originalModalShow) throw new Error('Missing canonical Modal presentation fixture');
            return originalModalShow(config);
        });
        return prompt.promise;
    }

    it('uploads the actual browser file through the admitted encrypted bulk pipeline', async () => {
        const hook = await renderTransfers();

        await act(async () => {
            await expect(hook.getCurrent().startUploads(uploadInput())).resolves.toEqual({ ok: true });
        });

        expect(harness.uploads).toHaveLength(1);
        expect(harness.uploads[0]).toEqual(expect.objectContaining({
            input: {
                rootPath: '/repo', path: '/repo/workspace/files/hello.txt', overwrite: false,
                source: { sourceId: expect.any(String), sizeBytes: 5 },
            },
            bytes: new TextEncoder().encode('hello'), finalized: true, aborted: false, finalizeAttempts: 1,
        }));
        expect(hook.getCurrent().uploadState).toEqual({ status: 'done', totalFiles: 1, totalBytes: 5 });
        expect(harness.rpcRequests).toContainEqual(expect.objectContaining({
            machineId: harness.scope.machineId, method: RPC_METHODS.STAT_FILE,
            payload: { rootPath: '/repo', path: '/repo/workspace/files/hello.txt' },
        }));
    });

    it('preserves a picked file name and the selected destination spelling', async () => {
        const hook = await renderTransfers();
        const file = new File(['picked bytes'], ' leading and trailing ');
        await act(async () => {
            await expect(hook.getCurrent().startUploads({
                destinationDir: '/repo/ destination ',
                entries: [{ kind: 'web', file, relativePath: file.name }],
            })).resolves.toEqual({ ok: true });
        });

        expect(harness.uploads).toEqual([expect.objectContaining({
            input: expect.objectContaining({ path: '/repo/ destination / leading and trailing ' }),
            bytes: new TextEncoder().encode('picked bytes'),
            finalized: true,
        })]);
    });

    it.skipIf(process.platform === 'win32')('writes a picked folder with literal names and distinct bytes through the daemon upload finalizer', async () => {
        await harness.reset();
        const tempDir = await mkdtemp(join(tmpdir(), 'happier-workspace-folder-upload-'));
        const rootPath = join(tempDir, 'workspace');

        try {
            await mkdir(rootPath);
            harness = await createWorkspaceFileDownloadHarness({
                // The in-process HTTP boundary passes the admitted path and received bytes to the real daemon writer.
                preparedHttpResponse: async ({ path }, response) => {
                    if (!path.endsWith('/finalize') || !response.ok) return response;
                    const upload = harness.uploads.find(candidate => path.endsWith(`/${candidate.uploadId}/finalize`));
                    if (!upload) throw new Error('Missing admitted upload');
                    const target = resolveWorkspaceFileUploadTarget({
                        workingDirectory: upload.input.rootPath,
                        path: upload.input.path,
                        sizeBytes: upload.input.source.sizeBytes,
                        overwrite: upload.input.overwrite,
                        accessPolicy: { kind: 'restrictedRoots', roots: [rootPath] },
                    });
                    if (!target.success) throw new Error(target.error);
                    const tempPath = join(tempDir, upload.uploadId);
                    await writeFile(tempPath, upload.bytes);
                    const sha256 = createHash('sha256').update(upload.bytes).digest('hex');
                    const finalized = await target.target.finalizeUpload({
                        uploadId: upload.uploadId, tempPath, sizeBytes: upload.bytes.byteLength, sha256,
                    });
                    return Response.json({ success: finalized.success, finalized, sha256 });
                },
            });
            harness.setStatResponse({ success: true, exists: false });
            // The test HTTP harness models one carrier grant at a time.
            const hook = await renderHook(() => useWorkspaceFileTransfers({
                workspaceScope: { ...harness.scope, rootPath },
                maxConcurrentUploads: 1,
            }));
            const files = {
                'picked/notes': 'plain bytes',
                'picked/notes ': 'trailing-space bytes',
                'picked/nested/entry': 'usual folder bytes',
                'picked/ nested/entry ': 'leading-space folder bytes',
            };
            await act(async () => {
                await expect(hook.getCurrent().startUploads({
                    destinationDir: ' selected ',
                    entries: Object.entries(files).map(([relativePath, content]) => ({
                        kind: 'web', file: new File([content], basename(relativePath)), relativePath,
                    })),
                })).resolves.toEqual({ ok: true });
            });

            expect(Object.fromEntries(await Promise.all(
                Object.keys(files).map(async path => [path, await readFile(join(rootPath, ' selected ', path), 'utf8').catch(() => null)]),
            ))).toEqual(files);
        } finally {
            await rm(tempDir, { recursive: true, force: true });
        }
    });

    it('refuses empty, blank and escaping entries before starting an upload', async () => {
        const hook = await renderTransfers();
        const file = new File(['never sent'], 'source');
        await act(async () => {
            await expect(hook.getCurrent().startUploads({
                destinationDir: 'selected',
                entries: ['', ' ', 'folder/  ', '../outside', 'folder/../../outside', '/outside', 'C:\\outside']
                    .map(relativePath => ({ kind: 'web', file, relativePath })),
            })).resolves.toMatchObject({ ok: false });
        });
        expect(harness.uploads).toEqual([]);
    });

    it('keeps cold upload preparation alive beyond the byte-request deadline', async () => {
        const hook = await renderTransfers();
        const preparation = harness.deferNextUploadPreparation();
        let pending: ReturnType<ReturnType<typeof useWorkspaceFileTransfers>['startUploads']> | undefined;
        let settled = false;
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            await act(async () => {
                pending = hook.getCurrent().startUploads(uploadInput()).finally(() => { settled = true; });
                await vi.waitFor(() => expect(harness.requests.some(request => request.url.endsWith('/v1/actions/daemon.filesystem.upload'))).toBe(true));
                await preparation.entered;
            });
            const request = harness.requests.find(request => request.url.endsWith('/v1/actions/daemon.filesystem.upload'));
            expect(request?.signal).toBeDefined();
            await act(async () => { await vi.advanceTimersByTimeAsync(5_001); });
            expect(request?.signal?.aborted).toBe(false);
            expect(hook.getCurrent().uploadState.status).toBe('uploading');
            await act(async () => {
                preparation.release();
                await vi.waitFor(() => expect(settled).toBe(true));
                await expect(pending).resolves.toEqual({ ok: true });
            });
            expect(harness.uploads[0]).toMatchObject({ finalized: true, aborted: false });
            expect(hook.getCurrent().uploadState.status).toBe('done');
        } finally {
            preparation.release();
            await act(async () => { await pending; });
            vi.useRealTimers();
            await hook.unmount();
        }
    });

    it('keeps the idle transfer API stable when the same workspace scope is passed again', async () => {
        const hook = await renderHook(
            (props: Parameters<typeof useWorkspaceFileTransfers>[0]) => useWorkspaceFileTransfers(props),
            { initialProps: { workspaceScope: harness.scope } },
        );
        const initialApi = hook.getCurrent();

        await hook.rerender({ workspaceScope: { ...harness.scope } });

        expect(hook.getCurrent()).toBe(initialApi);
    });

    it('surfaces a rejected finalize as an error instead of a canceled state', async () => {
        harness.failNextUploadFinalize();
        const hook = await renderTransfers();

        await act(async () => {
            await expect(hook.getCurrent().startUploads(uploadInput())).resolves.toEqual({
                ok: false, error: 'Failed to finalize upload',
            });
        });

        expect(hook.getCurrent().uploadState).toEqual({ status: 'error', error: 'Failed to finalize upload', reason: 'other' });
        expect(harness.uploads).toHaveLength(1);
        expect(harness.uploads[0]).toEqual(expect.objectContaining({ finalized: false, aborted: true, finalizeAttempts: 1 }));
    });

    it('surfaces a thrown browser source failure instead of rejecting the batch', async () => {
        const file = new File(['hello'], 'hello.txt', { type: 'text/plain' });
        vi.spyOn(file, 'slice').mockImplementation(() => { throw new Error('Upload source reader exploded'); });
        const hook = await renderTransfers();

        await act(async () => {
            await expect(hook.getCurrent().startUploads(uploadInput(file))).resolves.toEqual({
                ok: false, error: 'Upload source reader exploded',
            });
        });

        expect(hook.getCurrent().uploadState).toEqual({ status: 'error', error: 'Upload source reader exploded', reason: 'other' });
        expect(harness.uploads).toHaveLength(1);
        expect(harness.uploads[0]).toEqual(expect.objectContaining({ bytes: new Uint8Array(), finalized: false, aborted: true }));
    });

    it('settles an abort that escapes preflight as a quiet cancellation, and any other escape as an error, never a rejection', async () => {
        harness.setStatResponse({ success: true, exists: true });
        for (const [thrown, expected, state] of [
            [new DOMException('signal is aborted without reason', 'AbortError'), { ok: false, error: 'Upload canceled', canceled: true }, { status: 'canceled' }],
            [new Error('Conflict prompt exploded'), { ok: false, error: 'Conflict prompt exploded' }, { status: 'error', error: 'Conflict prompt exploded', reason: 'other' }],
        ] as const) {
            const hook = await renderTransfers({ onResolveUploadConflicts: async () => { throw thrown; } });
            await act(async () => {
                await expect(hook.getCurrent().startUploads(uploadInput())).resolves.toEqual(expected);
            });
            expect(hook.getCurrent().uploadState).toEqual(state);
            expect(harness.uploads).toHaveLength(0);
        }
    });

    it('keeps the first failure of a batch: the abort it raises in a sibling upload is not a second failure to word', async () => {
        const broken = new File(['broken'], 'broken.txt', { type: 'text/plain' });
        vi.spyOn(broken, 'slice').mockImplementation(() => { throw new Error('Upload source reader exploded'); });
        const sibling = new File(['hello'], 'sibling.txt', { type: 'text/plain' });
        const hook = await renderTransfers();
        // The sibling is mid-flight (its first chunk is held) when the broken file fails and the batch aborts.
        const chunk = harness.deferNextUploadChunk();
        let pending!: ReturnType<ReturnType<typeof useWorkspaceFileTransfers>['startUploads']>;
        await act(async () => {
            pending = hook.getCurrent().startUploads({ destinationDir: 'workspace/files', entries: [
                { kind: 'web', file: broken, relativePath: 'broken.txt' }, { kind: 'web', file: sibling, relativePath: 'sibling.txt' },
            ] });
            await new Promise(resolve => setTimeout(resolve, 20));
            chunk.release();
            await pending;
        });
        await expect(pending).resolves.toEqual({ ok: false, error: 'Upload source reader exploded' });
        expect(hook.getCurrent().uploadState).toEqual({ status: 'error', error: 'Upload source reader exploded', reason: 'other' });
    });

    it('can retry the whole browser file once after the connection cuts out between chunks', async () => {
        const bytes = new Uint8Array(140 * 1024).fill(7);
        const chunk = harness.deferNextUploadChunk(1);
        const hook = await renderTransfers();
        await act(async () => {
            const pending = hook.getCurrent().startUploads(uploadInput(new File([bytes], 'hello.txt')));
            await chunk.entered;
            expect(harness.uploads[0].bytes.byteLength).toBe(64 * 1024);
            chunk.fail(new Error('socket has been disconnected'));
            await expect(pending).resolves.toMatchObject({ ok: false });
        });
        expect(harness.uploads[0]).toMatchObject({ aborted: true, finalized: false });
        const failure = hook.getCurrent().uploadState;
        expect(failure).toMatchObject({ status: 'error', reason: 'carrierInterrupted', retry: expect.any(Function) });
        const retry = failure.status === 'error' ? failure.retry : undefined;
        if (!retry) throw new Error('Missing retry for interrupted upload');
        await act(async () => {
            await expect(retry()).resolves.toEqual({ ok: true });
        });
        expect(harness.uploads.filter(upload => upload.finalized)).toEqual([
            expect.objectContaining({ bytes, finalizeAttempts: 1, aborted: false }),
        ]);
    });

    it('words a machine that stops answering as unreachable, never as the transport\'s own abort text', async () => {
        // An abort nothing the person did caused (the transport's own deadline, a retired scope): its text is the browser's, not ours.
        const chunk = harness.deferNextUploadChunk();
        const hook = await renderTransfers();
        await act(async () => {
            const pending = hook.getCurrent().startUploads(uploadInput());
            await chunk.entered;
            chunk.fail(new DOMException('signal is aborted without reason', 'AbortError'));
            await expect(pending).resolves.toMatchObject({ ok: false });
        });
        expect(hook.getCurrent().uploadState).toMatchObject({ status: 'error', reason: 'unreachable' });
        await act(async () => { hook.getCurrent().dismissUploadFailure(); });
        expect(hook.getCurrent().uploadState).toEqual({ status: 'idle' });
    });

    it.each([
        { reason: 'local RPC deadline', error: Object.assign(new Error('Machine RPC call timeout'), { code: MACHINE_RPC_TIMEOUT_ERROR_CODE }) },
        { reason: 'scoped socket connection failure', error: createRpcCallError({ error: 'Connection failed', errorCode: MACHINE_RPC_UNREACHABLE_ERROR_CODE }) },
    ])('stops upload admission when destination preflight throws a $reason', async ({ error }) => {
        harness.setStatResponse(error);
        const hook = await renderTransfers();
        await act(async () => {
            await expect(hook.getCurrent().startUploads(uploadInput())).resolves.toMatchObject({ ok: false });
        });
        expect(hook.getCurrent().uploadState).toMatchObject({ status: 'error', reason: 'unreachable' });
        expect(harness.uploads).toHaveLength(0);
        expect(harness.requests.some(request => request.url.endsWith('/v1/actions/daemon.filesystem.upload'))).toBe(false);
    });

    it('still uploads when the preflight read fails for a reason that says nothing about reachability', async () => {
        harness.setStatResponse(createRpcCallError({ error: 'Method not available', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE }));
        const hook = await renderTransfers();
        await act(async () => {
            await expect(hook.getCurrent().startUploads(uploadInput())).resolves.toEqual({ ok: true });
        });
        expect(harness.uploads).toHaveLength(1);
    });

    it('names the specific staged destination before discarding an upload', async () => {
        const hook = await renderTransfers();
        const messages: unknown[] = [];
        for (const destinationDir of ['workspace/first', 'workspace/second']) {
            harness.requireNextUploadFinalizeRecovery();
            const prompt = observeRecoveryPrompt(message => messages.push(message));
            await act(async () => {
                const pending = hook.getCurrent().startUploads({ ...uploadInput(), destinationDir });
                (await prompt)(destinationDir.endsWith('first') ? 'discard_staged' : 'retry_finalize');
                await pending;
            });
        }
        expect(messages).toEqual([
            expect.stringContaining('/repo/workspace/first/hello.txt'),
            expect.stringContaining('/repo/workspace/second/hello.txt'),
        ]);
        expect(harness.uploads).toEqual([
            expect.objectContaining({ aborted: true, finalized: false }),
            expect.objectContaining({ aborted: false, finalized: true }),
        ]);
    });

    it('finishes the exact staged file without starting a second upload', async () => {
        harness.requireNextUploadFinalizeRecovery();
        const prompt = observeRecoveryPrompt();
        const hook = await renderTransfers();
        let pending!: ReturnType<ReturnType<typeof useWorkspaceFileTransfers>['startUploads']>;

        await act(async () => {
            pending = hook.getCurrent().startUploads(uploadInput());
            const choose = await prompt;
            choose('retry_finalize');
            await expect(pending).resolves.toEqual({ ok: true });
        });

        expect(harness.uploads).toHaveLength(1);
        expect(harness.uploads[0]).toEqual(expect.objectContaining({
            bytes: new TextEncoder().encode('hello'), finalized: true, aborted: false, finalizeAttempts: 2,
        }));
        expect(hook.getCurrent().uploadState).toEqual({ status: 'done', totalFiles: 1, totalBytes: 5 });
    });

    it.each([
        { action: 'discard_staged', reason: 'discarded', notice: 'transferRecovery.discarded · files.transfers.failureReasons.unconfirmed', attempts: 1 },
        { action: 'retry_finalize', reason: 'stagingUnavailable', notice: 'transferRecovery.unavailable · files.transfers.failureReasons.unconfirmed', attempts: 2 },
        { action: null, reason: 'unconfirmed', notice: 'files.transfers.uploadFailed · files.transfers.failureReasons.unconfirmed', attempts: 1 },
    ] as const)('reports $reason after the finalize recovery prompt', async ({ action, reason, notice, attempts }) => {
        harness.requireNextUploadFinalizeRecovery();
        const prompt = observeRecoveryPrompt();
        const hook = await renderTransfers();

        await act(async () => {
            const pending = hook.getCurrent().startUploads(uploadInput());
            const choose = await prompt;
            if (action === 'retry_finalize') harness.failNextUploadFinalize();
            choose(action);
            await expect(pending).resolves.toMatchObject({ ok: false });
        });

        expect(harness.uploads[0]).toMatchObject({
            aborted: action === 'discard_staged', finalized: false, finalizeAttempts: attempts,
        });
        const state = hook.getCurrent().uploadState;
        expect(state).toMatchObject({ status: 'error', reason });
        if (state.status !== 'error') throw new Error('Expected the transfer notice');
        expect(describeUploadFailure(state.reason, 'test machine', state.details)).toBe(notice);
    });

    it('blocks a fresh upload while finalize recovery is in flight', async () => {
        harness.requireNextUploadFinalizeRecovery();
        const prompt = observeRecoveryPrompt();
        const hook = await renderTransfers();
        let pending!: ReturnType<ReturnType<typeof useWorkspaceFileTransfers>['startUploads']>;
        let choose!: Awaited<typeof prompt>;

        await act(async () => {
            pending = hook.getCurrent().startUploads(uploadInput());
            choose = await prompt;
        });
        await expect(hook.getCurrent().startUploads(uploadInput())).resolves.toEqual({
            ok: false, error: 'Uploads already in progress',
        });
        expect(harness.uploads).toHaveLength(1);

        await act(async () => {
            choose('retry_finalize');
            await expect(pending).resolves.toEqual({ ok: true });
        });

        expect(harness.uploads).toHaveLength(1);
        expect(harness.uploads[0]).toEqual(expect.objectContaining({ finalized: true, finalizeAttempts: 2 }));
    });

    it.each(['cancel', 'unmount', 'scope change'] as const)('retires unanswered recovery on %s without stranding the next upload', async (retire) => {
        harness.requireNextUploadFinalizeRecovery();
        const prompt = observeRecoveryPrompt();
        const hook = await renderHook(
            (props: Parameters<typeof useWorkspaceFileTransfers>[0]) => useWorkspaceFileTransfers(props),
            { initialProps: { workspaceScope: harness.scope } },
        );
        let settled = false;
        let pending!: ReturnType<ReturnType<typeof useWorkspaceFileTransfers>['startUploads']>;
        await act(async () => {
            pending = hook.getCurrent().startUploads(uploadInput()).then(result => { settled = true; return result; });
            await prompt;
        });
        if (retire === 'unmount') await hook.unmount();
        else if (retire === 'scope change') await hook.rerender({ workspaceScope: { ...harness.scope, rootPath: '/another-repo' } });
        else await act(async () => hook.getCurrent().cancelUploads());
        await vi.waitFor(() => expect(settled).toBe(true));
        await expect(pending).resolves.toEqual({ ok: false, error: 'Upload canceled', canceled: true });
        expect(harness.uploads[0]).toMatchObject({ finalized: false, aborted: false, finalizeAttempts: 1 });
        if (retire !== 'unmount') {
            if (retire === 'scope change') await hook.rerender({ workspaceScope: harness.scope });
            if (originalModalShow) vi.mocked(Modal.show).mockImplementation(originalModalShow);
            await act(async () => {
                await expect(hook.getCurrent().startUploads(uploadInput())).resolves.toEqual({ ok: true });
            });
            expect(hook.getCurrent().uploadState.status).toBe('done');
        }
    });

    it('aborts an in-flight upload on true unmount and keeps late completion inert', async () => {
        const chunk = harness.deferNextUploadChunk();
        const onAfterUploadSuccess = vi.fn();
        const hook = await renderTransfers({ onAfterUploadSuccess });
        let pending!: ReturnType<ReturnType<typeof useWorkspaceFileTransfers>['startUploads']>;
        await act(async () => {
            pending = hook.getCurrent().startUploads(uploadInput());
            await chunk.entered;
        });

        await hook.unmount();
        await expect(pending).resolves.toEqual({ ok: false, error: 'Upload canceled', canceled: true });
        await act(async () => { chunk.release(); await chunk.settled; });

        expect(harness.uploads).toHaveLength(1);
        expect(harness.uploads[0]).toEqual(expect.objectContaining({ bytes: new Uint8Array(), finalized: false, aborted: true }));
        expect(onAfterUploadSuccess).not.toHaveBeenCalled();
    });
});
