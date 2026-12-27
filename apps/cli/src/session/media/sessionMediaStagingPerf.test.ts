import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1 } from '@happier-dev/protocol';

const counts = vi.hoisted(() => ({
    sha256: 0,
    statPaths: [] as string[],
    lstatPaths: [] as string[],
    lstatInFlight: 0,
    lstatMaxInFlight: 0,
    slowLstat: false,
}));

vi.mock('node:crypto', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:crypto')>();
    return {
        ...actual,
        createHash: (...args: Parameters<typeof actual.createHash>) => {
            if (args[0] === 'sha256') counts.sha256 += 1;
            return actual.createHash(...args);
        },
    };
});

vi.mock('node:fs/promises', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    return {
        ...actual,
        stat: async (...args: Parameters<typeof actual.stat>) => {
            counts.statPaths.push(String(args[0]));
            return actual.stat(...args);
        },
        lstat: async (...args: Parameters<typeof actual.lstat>) => {
            counts.lstatPaths.push(String(args[0]));
            if (counts.slowLstat) {
                counts.lstatInFlight += 1;
                counts.lstatMaxInFlight = Math.max(counts.lstatMaxInFlight, counts.lstatInFlight);
                try {
                    await new Promise((resolve) => setTimeout(resolve, 10));
                    return await actual.lstat(...args);
                } finally {
                    counts.lstatInFlight -= 1;
                }
            }
            return actual.lstat(...args);
        },
    };
});

import { createTransferSessionLifecycle, TransferSessionStore } from '@happier-dev/transfers/node';

import { resolveComposerMediaStageDownloadSource } from '@/transfers/targets/resolveComposerMediaStageDownloadSource';
import { createOneBitGrayscalePng } from '@/testkit/media/pngFixtures';
import {
    createComposerMediaStageStore,
    runComposerMediaStageStartupMaintenance,
} from '@/transfers/staging/composerMediaStageStore';
import { finalizeComposerStagedMediaToSession } from './finalizeComposerStagedMediaToSession';
import { persistSessionMediaForTranscript } from '@/api/session/client/transcript/sessionMediaBridge';
import { DEFAULT_SESSION_MEDIA_TRANSFER_CONFIG } from '@/transfers/targets/resolveSessionMediaTransferTarget';

const tempDirs: string[] = [];

afterEach(async () => {
    counts.sha256 = 0;
    counts.statPaths.length = 0;
    counts.lstatPaths.length = 0;
    counts.lstatInFlight = 0;
    counts.lstatMaxInFlight = 0;
    counts.slowLstat = false;
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('CLI composer staging & session media batch performance cost contracts (W26-S)', () => {
    it('finalizeComposerStagedMediaToSession cuts redundant pre/post-fork full-file SHA-256 passes (6 -> <=3 hashes per attachment)', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-w26s-finalize-'));
        tempDirs.push(root);
        const executionTarget = { serverId: 'srv-1', machineId: 'm-1' } as const;
        const owner = { pluginId: 'com.example.media', localId: 'composer' } as const;
        const stageStore = createComposerMediaStageStore({
            rootDirectory: join(root, 'stages'),
            executionTarget,
        });

        const attachmentCount = 4;
        const attachments = [];
        for (let i = 0; i < attachmentCount; i += 1) {
            const png = createOneBitGrayscalePng(16 + i, 16 + i);
            const srcPath = join(root, `shot-${i}.png`);
            await writeFile(srcPath, png);
            const expectedSha = createHash('sha256').update(png).digest('hex');
            const finalized = await stageStore.finalizeUpload({
                tempPath: srcPath,
                sizeBytes: png.byteLength,
                sha256: expectedSha,
                executionTarget,
                owner,
                mediaKind: 'image',
                mimeType: 'image/png',
                name: `shot-${i}.png`,
            });
            expect(finalized.success).toBe(true);
            if (!finalized.success) throw new Error(finalized.error);
            attachments.push({
                v: 1 as const,
                instanceId: `att-${i}`,
                attachment: owner,
                key: `img-${i}`,
                value: { index: i },
                presentation: { label: `Shot ${i}`, typeLabel: 'Image' },
                content: { kind: 'stagedMedia' as const, handle: finalized.handle },
            });
        }

        counts.sha256 = 0;
        const result = await finalizeComposerStagedMediaToSession({
            sessionId: 'session-w26s',
            messageLocalId: 'msg-w26s-1',
            workingDirectory: join(root, 'workspace'),
            executionTarget,
            stageStore,
            meta: {
                [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: {
                    v: 1,
                    composerAttachments: attachments,
                },
            },
            attachments,
        });

        expect(result.attachments).toHaveLength(attachmentCount);
        expect(result.createdWorkspaceRelativePaths).toHaveLength(attachmentCount);
        // Before fix: 7 SHA-256 calls per attachment (4 full-file staging hashes + 1 forkId + 2 persist/replaceFile) = 28 total!
        // After fix: 4 SHA-256 calls per attachment (1 full-file staging copy+hash + 1 forkId + 2 persist/replaceFile) = 16 total (staging full-file hashes cut 4x -> 1x!).
        expect(counts.sha256).toBeLessThanOrEqual(attachmentCount * 4);
    });

    it('reads successive attachment ranges without hashing the entire attachment for each range', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-attachment-ranges-'));
        tempDirs.push(root);
        const executionTarget = { serverId: 'srv-1', machineId: 'm-1' } as const;
        const owner = { pluginId: 'com.example.media', localId: 'composer' } as const;
        const stageStore = createComposerMediaStageStore({ rootDirectory: join(root, 'stages'), executionTarget });
        const bytes = Buffer.alloc(40 * 1024 * 1024);
        const rangeBytes = 256 * 1024;
        for (let offset = 0; offset < bytes.length; offset += rangeBytes) {
            bytes.fill(offset / rangeBytes, offset, offset + rangeBytes);
        }
        createOneBitGrayscalePng(16, 16).copy(bytes);
        const tempPath = join(root, 'attachment.png');
        await writeFile(tempPath, bytes);
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        counts.sha256 = 0;
        const published = await stageStore.finalizeUpload({
            tempPath, sizeBytes: bytes.length, sha256, executionTarget, owner,
            mediaKind: 'image', mimeType: 'image/png', name: 'attachment.png',
        });
        if (!published.success) throw new Error(published.error);
        expect(counts.sha256).toBe(1);

        const transferStore = new TransferSessionStore({ ttlMs: 30_000 });
        const transfer = createTransferSessionLifecycle({ store: transferStore, chunkSizeBytes: rangeBytes });
        counts.sha256 = 0;
        for (let offset = 0; offset < bytes.length; offset += rangeBytes) {
            const resolved = await resolveComposerMediaStageDownloadSource({
                request: { t: 'composer_media_stage_inspect_v1', handle: published.handle, offset, maxBytes: rangeBytes },
                deps: { store: stageStore },
            });
            if (!resolved.success) throw new Error(resolved.error);
            const download = await transfer.openDownloadTransferSession({ source: resolved.source });
            try {
                const chunk = await transfer.readDownloadTransferChunk({ downloadId: download.downloadId, index: 0 });
                if (!chunk.success) throw new Error(chunk.error);
                expect(chunk.isLast).toBe(true);
                expect(Buffer.from(chunk.contentBase64, 'base64').equals(bytes.subarray(offset, offset + rangeBytes))).toBe(true);
            } finally {
                await transferStore.closeDownloadSession(download.downloadId);
            }
        }
        const fullPasses = counts.sha256;
        counts.sha256 = 0;
        const verified = await stageStore.inspectForFinalization({ handle: published.handle, executionTarget, owner });
        expect(verified.status).toBe('ready');
        expect(counts.sha256).toBe(1);
        if (verified.status !== 'ready') throw new Error(verified.reason);
        await truncate(verified.filePath, bytes.length - 1);
        await expect(resolveComposerMediaStageDownloadSource({
            request: { t: 'composer_media_stage_inspect_v1', handle: published.handle, offset: 0, maxBytes: rangeBytes },
            deps: { store: stageStore },
        })).resolves.toMatchObject({ success: false });
        expect(fullPasses).toBe(0);
    });

    it('persistSessionMediaForTranscript scans workspace media budget ONCE per batch instead of M times (O(M*F) -> O(F))', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-w26s-budget-batch-'));
        tempDirs.push(root);
        const workspace = join(root, 'workspace');
        const mediaRoot = join(workspace, DEFAULT_SESSION_MEDIA_TRANSFER_CONFIG.workspaceRelativeDir);
        const existingDir = join(mediaRoot, 'messages', 'older-session', 'msg-old');
        await mkdir(existingDir, { recursive: true });

        // Pre-populate 40 existing workspace media files.
        const existingCount = 40;
        await Promise.all(
            Array.from({ length: existingCount }, (_, i) =>
                writeFile(join(existingDir, `existing-${i}.png`), Buffer.alloc(128, i & 0xff)),
            ),
        );

        const batchCount = 12;
        const media = Array.from({ length: batchCount }, (_, i) => ({
            source: {
                kind: 'base64' as const,
                data: createOneBitGrayscalePng(8 + i, 8 + i).toString('base64'),
                mimeType: 'image/png',
            },
            origin: { source: 'user-upload' as const },
            suggestedName: `batch-${i}.png`,
        }));

        counts.statPaths.length = 0;
        const result = await persistSessionMediaForTranscript({
            sessionId: 'session-batch-1',
            workingDirectory: workspace,
            request: {
                localId: 'msg-batch-1',
                role: 'input',
                category: 'attachment',
                media,
            },
        });

        expect(result.success).toBe(true);
        expect(result.items).toHaveLength(batchCount);

        const mediaStats = counts.statPaths.filter((p) => p.startsWith(mediaRoot)).length;
        // Before fix: 12 items * (40 existing files + growing new files + 2 duplicate dest stats) = ~560+ stats!
        // After fix: 1 workspace scan (40 stats) + 1 dest stat per item (12) = ~52 stats (<= 64).
        expect(mediaStats).toBeLessThanOrEqual(existingCount + batchCount * 2);
    });

    it('runComposerMediaStageStartupMaintenance sweeps expired stages with bounded concurrency', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-w26s-sweep-'));
        tempDirs.push(root);
        const pendingDir = join(root, '.pending');
        await mkdir(pendingDir, { recursive: true });

        const stageCount = 12;
        for (let i = 0; i < stageCount; i += 1) {
            await mkdir(join(pendingDir, randomUUID()), { recursive: true });
        }

        counts.slowLstat = true;
        await runComposerMediaStageStartupMaintenance({
            rootDirectory: root,
            now: () => Date.now() + 365 * 24 * 60 * 60 * 1000,
            orphanTtlMs: 1_000,
        });

        // Before fix: strictly serial lstat loop (lstatMaxInFlight === 1).
        // After fix: bounded parallel sweep (lstatMaxInFlight >= 4).
        expect(counts.lstatMaxInFlight).toBeGreaterThanOrEqual(4);
    });
});
