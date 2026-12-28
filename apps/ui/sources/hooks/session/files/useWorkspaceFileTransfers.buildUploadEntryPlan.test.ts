import { describe, expect, it, vi } from 'vitest';

import type { UploadConflictStrategy } from '@/hooks/workspaces/transfers/useWorkspaceFileTransfers';

const callDaemonWorkspaceStatFileRpcMock = vi.hoisted(() => vi.fn());

vi.mock('@/sync/domains/transfers/runtime/transferRuntime', () => ({
    callDaemonWorkspaceStatFileRpc: (...args: unknown[]) => callDaemonWorkspaceStatFileRpcMock(...args),
}));

describe('buildUploadEntryPlan', () => {
    it('keeps literal spelling when disambiguating duplicate target paths in one batch', async () => {
        callDaemonWorkspaceStatFileRpcMock.mockResolvedValue({ success: true, exists: false });

        const { buildUploadEntryPlan } = await import('@/hooks/workspaces/transfers/useWorkspaceFileTransfers');

        const result = await buildUploadEntryPlan({
            workspaceScope: {
                serverId: 'server-1',
                machineId: 'm1',
                rootPath: '/repo',
            },
            destinationDir: '',
            entries: [
                {
                    kind: 'native',
                    uri: 'file:///tmp/a.txt',
                    name: ' a.txt ',
                    sizeBytes: 10,
                    mimeType: 'text/plain',
                    relativePath: ' a.txt ',
                },
                {
                    kind: 'native',
                    uri: 'file:///tmp/other/a.txt',
                    name: ' a.txt ',
                    sizeBytes: 20,
                    mimeType: 'text/plain',
                    relativePath: ' a.txt ',
                },
            ],
        });

        expect(result.ok).toBe(true);
        if (!result.ok) return;

        const paths = result.tasks.map((t) => t.targetPath);
        expect(paths).toEqual([' a.txt ', ' a (1).txt ']);
    });

    it('keeps duplicate uploads inside a Windows destination whose name contains a dot', async () => {
        callDaemonWorkspaceStatFileRpcMock.mockResolvedValue({ success: true, exists: false });

        const { buildUploadEntryPlan } = await import('@/hooks/workspaces/transfers/useWorkspaceFileTransfers');
        const destinationDir = 'C:\\work\\selected.dir';
        const file = new File(['source'], ' report ');

        const result = await buildUploadEntryPlan({
            workspaceScope: { serverId: 'server-1', machineId: 'm1', rootPath: 'C:\\work' },
            destinationDir,
            entries: [
                { kind: 'web', file, relativePath: file.name },
                { kind: 'web', file, relativePath: file.name },
            ],
        });

        expect(result.ok && result.tasks.map(task => task.targetPath)).toEqual([
            `${destinationDir}\\ report `,
            `${destinationDir}\\ report  (1)`,
        ]);
    });

    it('forwards cancellation through collision preflight and leaves no upload plan after it aborts', async () => {
        const controller = new AbortController();
        callDaemonWorkspaceStatFileRpcMock.mockImplementation(async (params: Readonly<{ signal?: AbortSignal | null }>) => {
            expect(params.signal?.aborted).toBe(false);
            controller.abort();
            expect(params.signal?.aborted).toBe(true);
            return { success: true, exists: false };
        });

        const { buildUploadEntryPlan } = await import('@/hooks/workspaces/transfers/useWorkspaceFileTransfers');
        await expect(buildUploadEntryPlan({
            workspaceScope: {
                serverId: 'server-1',
                machineId: 'm1',
                rootPath: '/repo',
            },
            destinationDir: 'workspace/files',
            entries: [{
                kind: 'native',
                uri: 'file:///tmp/a.txt',
                name: 'a.txt',
                sizeBytes: 10,
                mimeType: 'text/plain',
                relativePath: 'a.txt',
            }],
            signal: controller.signal,
        })).resolves.toEqual({ ok: false, error: 'Upload canceled' });
    });

    it('returns cancellation without waiting for a pending conflict prompt', async () => {
        callDaemonWorkspaceStatFileRpcMock.mockResolvedValue({ success: true, exists: true });
        const controller = new AbortController();
        let beginConflictPrompt: (() => void) | undefined;
        let receivedSignal: AbortSignal | null | undefined;
        const conflictPromptStarted = new Promise<void>((resolve) => {
            beginConflictPrompt = resolve;
        });
        const { buildUploadEntryPlan } = await import('@/hooks/workspaces/transfers/useWorkspaceFileTransfers');

        const pending = buildUploadEntryPlan({
            workspaceScope: {
                serverId: 'server-1',
                machineId: 'm1',
                rootPath: '/repo',
            },
            destinationDir: 'workspace/files',
            entries: [{
                kind: 'native',
                uri: 'file:///tmp/a.txt',
                name: 'a.txt',
                sizeBytes: 10,
                mimeType: 'text/plain',
                relativePath: 'a.txt',
            }],
            onResolveConflicts: (params) => {
                receivedSignal = params.signal;
                beginConflictPrompt?.();
                return new Promise<UploadConflictStrategy>(() => {});
            },
            signal: controller.signal,
        });

        await conflictPromptStarted;
        controller.abort();

        await expect(pending).resolves.toEqual({ ok: false, error: 'Upload canceled' });
        expect(receivedSignal).toBe(controller.signal);
    });
});
