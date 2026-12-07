import { createHash } from 'node:crypto';
import * as fsPromises from 'node:fs/promises';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const fsCounts = vi.hoisted(() => ({
    openPaths: [] as string[],
    statPaths: [] as string[],
    lstatPaths: [] as string[],
}));

const hashCounts = vi.hoisted(() => ({
    sha256Count: 0,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    return {
        ...actual,
        open: async (...args: Parameters<typeof actual.open>) => {
            fsCounts.openPaths.push(String(args[0]));
            return actual.open(...args);
        },
        stat: async (...args: Parameters<typeof actual.stat>) => {
            fsCounts.statPaths.push(String(args[0]));
            return actual.stat(...args);
        },
        lstat: async (...args: Parameters<typeof actual.lstat>) => {
            fsCounts.lstatPaths.push(String(args[0]));
            return actual.lstat(...args);
        },
    };
});

vi.mock('fs/promises', async (importOriginal) => {
    const actual = await importOriginal<typeof import('fs/promises')>();
    return {
        ...actual,
        open: async (...args: Parameters<typeof actual.open>) => {
            fsCounts.openPaths.push(String(args[0]));
            return actual.open(...args);
        },
        stat: async (...args: Parameters<typeof actual.stat>) => {
            fsCounts.statPaths.push(String(args[0]));
            return actual.stat(...args);
        },
        lstat: async (...args: Parameters<typeof actual.lstat>) => {
            fsCounts.lstatPaths.push(String(args[0]));
            return actual.lstat(...args);
        },
    };
});

vi.mock('node:crypto', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:crypto')>();
    return {
        ...actual,
        createHash: (...args: Parameters<typeof actual.createHash>) => {
            if (args[0] === 'sha256') hashCounts.sha256Count += 1;
            return actual.createHash(...args);
        },
    };
});

import { createOneBitGrayscalePng } from '@/testkit/media/pngFixtures';
import { createFileTransferPayloadSource } from '@/machines/transfer/transferPayloadSource';
import { writeTransferPayloadSourceToFile } from '@/machines/transfer/transferPayloadFileSink';
import { createComposerMediaStageStore } from './composerMediaStageStore';
import { buildZipArchive } from '../download/buildZipArchive';

const tempDirs: string[] = [];

afterEach(async () => {
    fsCounts.openPaths.length = 0;
    fsCounts.statPaths.length = 0;
    fsCounts.lstatPaths.length = 0;
    hashCounts.sha256Count = 0;
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('CLI file transfer, staging & zip performance cost contracts (W20-F)', () => {
    it('writeTransferPayloadSourceToFile opens and stats a multi-chunk file source once instead of once per chunk', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-w20f-payload-reader-'));
        tempDirs.push(dir);
        const srcPath = join(dir, 'source.bin');
        const dstPath = join(dir, 'dest.bin');
        // 32 chunks at 64 KiB = 2 MiB (or at default direct peer chunk size 256 KiB -> 16 chunks = 4 MiB).
        const payload = Buffer.alloc(4 * 1024 * 1024, 0x5a);
        await writeFile(srcPath, payload);
        const expectedHash = `sha256:${createHash('sha256').update(payload).digest('hex')}`;

        const source = createFileTransferPayloadSource({
            filePath: srcPath,
            sizeBytes: payload.byteLength,
            manifestHash: expectedHash,
        });

        fsCounts.openPaths.length = 0;
        fsCounts.statPaths.length = 0;

        const result = await writeTransferPayloadSourceToFile({
            source,
            destinationPath: dstPath,
            expectedSizeBytes: payload.byteLength,
            expectedManifestHash: expectedHash,
        });

        expect(result.sizeBytes).toBe(payload.byteLength);
        expect(result.manifestHash).toBe(expectedHash);

        const srcOpens = fsCounts.openPaths.filter((p) => p === srcPath).length;
        const srcStats = fsCounts.statPaths.filter((p) => p === srcPath).length;
        // Before fix: 16+ opens and 16+ stats (1 per chunk). After fix: 1 open and <= 1 stat.
        expect(srcOpens).toBe(1);
        expect(srcStats).toBeLessThanOrEqual(1);
    });

    it('composerMediaStageStore hashes once in finalizeUpload and once in inspectForFinalization with claimant', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-w20f-stage-'));
        tempDirs.push(dir);
        const tempPath = join(dir, 'upload.png');
        const png = createOneBitGrayscalePng(64, 64);
        await writeFile(tempPath, png);
        const expectedSha256 = createHash('sha256').update(png).digest('hex');

        const executionTarget = { serverId: 'srv-1', machineId: 'm-1' } as const;
        const owner = { pluginId: 'com.example.media', localId: 'composer' } as const;
        const claimant = { composer: { kind: 'session', sessionId: 's-1' }, attachmentInstanceId: 'att-1' } as const;
        const store = createComposerMediaStageStore({ rootDirectory: join(dir, 'stages'), executionTarget });

        hashCounts.sha256Count = 0;
        const finalized = await store.finalizeUpload({
            tempPath,
            sizeBytes: png.byteLength,
            sha256: expectedSha256,
            executionTarget,
            owner,
            mediaKind: 'image',
            mimeType: 'image/png',
            name: 'shot.png',
        });
        expect(finalized.success).toBe(true);
        if (!finalized.success) throw new Error(finalized.error);
        // Before fix: verifyContentFile(tempPath) + copyFile + verifyContentFile(contentPath) = 2 SHA-256 passes!
        expect(hashCounts.sha256Count).toBe(1);

        hashCounts.sha256Count = 0;
        const inspected = await store.inspectForFinalization({
            handle: finalized.handle,
            executionTarget,
            owner,
            claimant,
        });
        expect(inspected).toMatchObject({ status: 'ready', sha256: expectedSha256 });
        // Before fix: claim() ran inspectStage (SHA-256 #1) and inspectForFinalization ran inspectStage AGAIN (SHA-256 #2)!
        expect(hashCounts.sha256Count).toBe(1);

        // Verify forkClaimForSubmission hashes source once + forked bytes once (plus 1 tiny deterministicStageId hash = 3 total, NOT 4!).
        hashCounts.sha256Count = 0;
        const forked = await store.forkClaimForSubmission({
            handle: finalized.handle,
            executionTarget,
            owner,
            sourceClaimant: claimant,
            destinationClaimant: claimant,
            messageLocalId: 'msg-1',
        });
        expect(forked).toMatchObject({ status: 'claimed', newlyAcquired: true });
        // 1 deterministicStageId + 1 source inspect + 1 streaming copy-and-verify of fork = 3 (before fix: 4!).
        expect(hashCounts.sha256Count).toBeLessThanOrEqual(3);
    });

    it('buildZipArchive avoids per-file duplicate stat() and directory/symlink lstat() syscalls', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'happier-w20f-zip-'));
        tempDirs.push(dir);
        const srcRoot = join(dir, 'workspace');
        const zipPath = join(dir, 'out.zip');
        await mkdir(srcRoot, { recursive: true });
        for (let d = 0; d < 5; d += 1) {
            const sub = join(srcRoot, `dir-${d}`);
            await mkdir(sub, { recursive: true });
            for (let f = 0; f < 4; f += 1) {
                await writeFile(join(sub, `file-${f}.txt`), `hello-${d}-${f}`);
            }
        }
        await symlink(join(srcRoot, 'dir-0', 'file-0.txt'), join(srcRoot, 'link-0.txt'));
        await symlink(join(srcRoot, 'dir-1'), join(srcRoot, 'link-dir'));

        fsCounts.statPaths.length = 0;
        fsCounts.lstatPaths.length = 0;

        await buildZipArchive({
            sourcePath: srcRoot,
            zipPath,
            excludedTopLevelDirs: [],
            maxEntryCount: 100,
            maxTotalBytes: 1024 * 1024,
            maxOutputBytes: 1024 * 1024,
        });

        // 20 files, 5 dirs, 2 symlinks.
        // Before fix: 22 stat() calls (1 root + 20 per-file + 1 output) and 27 lstat() calls!
        // After fix: only 2 stat() calls (root + output zip) and <= 20 lstat() calls (0 for dirs/symlinks).
        expect(fsCounts.statPaths.length).toBeLessThanOrEqual(2);
        expect(fsCounts.lstatPaths.length).toBeLessThanOrEqual(20);
        expect(await fsPromises.stat(zipPath)).toBeTruthy();
    });
});
