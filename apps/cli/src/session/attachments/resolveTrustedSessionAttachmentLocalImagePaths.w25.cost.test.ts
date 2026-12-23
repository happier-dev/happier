import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

import { afterEach, describe, expect, it, vi } from 'vitest';

const ioMetrics = vi.hoisted(() => ({
    enabled: false,
    targetDir: null as string | null,
    statCalls: 0,
    readFileCalls: 0,
    inFlightReads: 0,
    peakInFlightReads: 0,
    beforeReadFile: null as ((filePath: string) => Promise<void>) | null,
}));

function isTargetPath(filePath: unknown): boolean {
    if (!ioMetrics.enabled || ioMetrics.targetDir === null || typeof filePath !== 'string') {
        return false;
    }
    return filePath.startsWith(ioMetrics.targetDir);
}

function resetIoMetrics(): void {
    ioMetrics.enabled = false;
    ioMetrics.targetDir = null;
    ioMetrics.statCalls = 0;
    ioMetrics.readFileCalls = 0;
    ioMetrics.inFlightReads = 0;
    ioMetrics.peakInFlightReads = 0;
    ioMetrics.beforeReadFile = null;
}

vi.mock('node:fs/promises', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    return {
        ...actual,
        stat: (async (...args: Parameters<typeof actual.stat>) => {
            if (!isTargetPath(args[0])) {
                return await actual.stat(...args);
            }
            ioMetrics.statCalls += 1;
            return await actual.stat(...args);
        }) as typeof actual.stat,
        readFile: (async (...args: Parameters<typeof actual.readFile>) => {
            if (!isTargetPath(args[0])) {
                return await actual.readFile(...args);
            }
            ioMetrics.readFileCalls += 1;
            ioMetrics.inFlightReads += 1;
            ioMetrics.peakInFlightReads = Math.max(ioMetrics.peakInFlightReads, ioMetrics.inFlightReads);
            try {
                if (ioMetrics.beforeReadFile) {
                    await ioMetrics.beforeReadFile(String(args[0]));
                }
                return await actual.readFile(...args);
            } finally {
                ioMetrics.inFlightReads -= 1;
            }
        }) as typeof actual.readFile,
    };
});

import { resolveTrustedSessionAttachmentLocalImagePaths } from './resolveTrustedSessionAttachmentLocalImagePaths';

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'happier-trusted-attachments-w25-'));
    tempDirs.push(dir);
    return dir;
}

function sha256(content: string): string {
    return createHash('sha256').update(content).digest('hex');
}

afterEach(async () => {
    resetIoMetrics();
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('resolveTrustedSessionAttachmentLocalImagePaths bounded-concurrency & dedupe cost contract (W25-1)', () => {
    it('verifies multiple local image attachments concurrently with bounded concurrency (<= 8) while preserving order', async () => {
        const cwd = await createTempDir();
        const totalImages = 10;
        const expectedPaths: string[] = [];
        const attachments: Array<{
            path: string;
            mimeType: string;
            sizeBytes: number;
            sha256: string;
        }> = [];

        for (let index = 0; index < totalImages; index += 1) {
            const uploadPath = `.happier/uploads/messages/message-1/img-${String(index).padStart(2, '0')}.png`;
            const content = `image-payload-${index}`;
            await mkdir(dirname(join(cwd, uploadPath)), { recursive: true });
            await writeFile(join(cwd, uploadPath), content);
            expectedPaths.push(uploadPath);
            attachments.push({
                path: uploadPath,
                mimeType: 'image/png',
                sizeBytes: Buffer.byteLength(content),
                sha256: sha256(content),
            });
        }

        const barrierTarget = 8;
        let barrierOpened = false;
        let releaseScheduled = false;
        const waiters: Array<() => void> = [];
        const fallbackTimers = new Set<ReturnType<typeof setTimeout>>();

        const releaseAll = () => {
            if (barrierOpened) return;
            barrierOpened = true;
            for (const timer of fallbackTimers) {
                clearTimeout(timer);
            }
            fallbackTimers.clear();
            for (const wake of waiters.splice(0)) {
                wake();
            }
        };

        ioMetrics.targetDir = cwd;
        ioMetrics.enabled = true;
        ioMetrics.beforeReadFile = async () => {
            if (barrierOpened) return;
            await new Promise<void>((resolve) => {
                let settled = false;
                const done = () => {
                    if (settled) return;
                    settled = true;
                    resolve();
                };
                waiters.push(done);
                if (waiters.length >= barrierTarget && !releaseScheduled) {
                    releaseScheduled = true;
                    // Hold briefly once the concurrency window fills so unbounded Promise.all would exceed 8.
                    setTimeout(releaseAll, 15);
                } else if (!releaseScheduled) {
                    const timer = setTimeout(() => {
                        fallbackTimers.delete(timer);
                        const idx = waiters.indexOf(done);
                        if (idx >= 0) waiters.splice(idx, 1);
                        done();
                    }, 80);
                    fallbackTimers.add(timer);
                }
            });
        };

        const trusted = await resolveTrustedSessionAttachmentLocalImagePaths({
            cwd,
            metadata: {
                happier: {
                    kind: 'attachments.v1',
                    payload: { attachments },
                },
            },
        });

        expect(Array.from(trusted)).toEqual(expectedPaths);
        expect(ioMetrics.statCalls).toBe(totalImages);
        expect(ioMetrics.readFileCalls).toBe(totalImages);
        expect(ioMetrics.peakInFlightReads).toBeGreaterThanOrEqual(4);
        expect(ioMetrics.peakInFlightReads).toBeLessThanOrEqual(8);
    });

    it('deduplicates identical (normalizedPath, sha256, sizeBytes) attachment records within one call', async () => {
        const cwd = await createTempDir();
        const pathA = '.happier/uploads/messages/message-1/a.png';
        const pathB = '.happier/uploads/messages/message-1/b.png';
        const contentA = 'png-bytes-a';
        const contentB = 'png-bytes-b';
        await mkdir(dirname(join(cwd, pathA)), { recursive: true });
        await writeFile(join(cwd, pathA), contentA);
        await writeFile(join(cwd, pathB), contentB);

        const hashA = sha256(contentA);
        const hashB = sha256(contentB);

        ioMetrics.targetDir = cwd;
        ioMetrics.enabled = true;

        const trusted = await resolveTrustedSessionAttachmentLocalImagePaths({
            cwd,
            metadata: {
                happier: {
                    kind: 'attachments.v1',
                    payload: {
                        attachments: [
                            { path: pathA, mimeType: 'image/png', sizeBytes: contentA.length, sha256: hashA },
                            { path: `  ${pathA.replaceAll('/', '\\')}  `, mimeType: 'image/png', sizeBytes: contentA.length, sha256: hashA.toUpperCase() },
                            { path: pathB, mimeType: 'image/png', sizeBytes: contentB.length, sha256: hashB },
                        ],
                    },
                },
                happierAttachments: {
                    kind: 'attachments.v1',
                    payload: {
                        attachments: [
                            { path: pathA, mimeType: 'image/png', sizeBytes: contentA.length, sha256: hashA },
                            { path: pathB, mimeType: 'image/png', sizeBytes: contentB.length, sha256: hashB.toUpperCase() },
                        ],
                    },
                },
            },
        });

        expect(Array.from(trusted)).toEqual([pathA, pathB]);
        expect(ioMetrics.statCalls).toBe(2);
        expect(ioMetrics.readFileCalls).toBe(2);
    });

    it('preserves fail-closed refusals, distinct tuple verification for the same path, and deterministic order', async () => {
        const cwd = await createTempDir();
        const validFirst = '.happier/uploads/messages/message-1/valid-first.png';
        const missingPath = '.happier/uploads/messages/message-1/missing.png';
        const badHashPath = '.happier/uploads/messages/message-1/bad-hash.png';
        const badSizePath = '.happier/uploads/messages/message-1/bad-size.png';
        const omittedSizePath = '.happier/uploads/messages/message-1/omitted-size.png';
        const directoryPath = '.happier/uploads/messages/message-1/dir-entry.png';
        const validLast = '.happier/uploads/messages/message-1/valid-last.png';

        const firstBytes = 'first-valid-image';
        const badHashBytes = 'actual-bytes-for-bad-hash';
        const badSizeBytes = 'actual-bytes-for-bad-size';
        const omittedSizeBytes = 'omitted-size-valid-image';
        const lastBytes = 'last-valid-image';

        await mkdir(dirname(join(cwd, validFirst)), { recursive: true });
        await writeFile(join(cwd, validFirst), firstBytes);
        await writeFile(join(cwd, badHashPath), badHashBytes);
        await writeFile(join(cwd, badSizePath), badSizeBytes);
        await writeFile(join(cwd, omittedSizePath), omittedSizeBytes);
        await mkdir(join(cwd, directoryPath), { recursive: true });
        await writeFile(join(cwd, validLast), lastBytes);

        ioMetrics.targetDir = cwd;
        ioMetrics.enabled = true;
        ioMetrics.beforeReadFile = async (filePath) => {
            if (filePath.endsWith('valid-first.png')) {
                await new Promise<void>((resolve) => setTimeout(resolve, 25));
            }
        };

        const trusted = await resolveTrustedSessionAttachmentLocalImagePaths({
            cwd,
            metadata: {
                happier: {
                    kind: 'attachments.v1',
                    payload: {
                        attachments: [
                            // Wrong hash for validFirst must not suppress the later valid record for validFirst.
                            { path: validFirst, mimeType: 'image/png', sizeBytes: firstBytes.length, sha256: sha256('wrong-first') },
                            { path: validFirst, mimeType: 'image/png', sizeBytes: firstBytes.length, sha256: sha256(firstBytes) },
                            // Missing file must fail closed without aborting sibling verifications.
                            { path: missingPath, mimeType: 'image/png', sizeBytes: 10, sha256: sha256('missing') },
                            // Wrong hash and wrong size must fail closed.
                            { path: badHashPath, mimeType: 'image/png', sizeBytes: badHashBytes.length, sha256: sha256('different') },
                            { path: badSizePath, mimeType: 'image/png', sizeBytes: badSizeBytes.length + 1, sha256: sha256(badSizeBytes) },
                            // Wrong explicit sizeBytes must not collapse with omitted sizeBytes (null) for the same path+sha256.
                            { path: omittedSizePath, mimeType: 'image/png', sizeBytes: omittedSizeBytes.length + 5, sha256: sha256(omittedSizeBytes) },
                            { path: omittedSizePath, mimeType: 'image/png', sha256: sha256(omittedSizeBytes) },
                            // Directory path must fail closed.
                            { path: directoryPath, mimeType: 'image/png', sizeBytes: 0, sha256: sha256('') },
                            // Traversal path outside upload root must be ignored.
                            { path: '../outside.png', mimeType: 'image/png', sizeBytes: 4, sha256: sha256('nope') },
                            // Completes faster than validFirst, but trusted Set order must follow input order.
                            { path: validLast, mimeType: 'image/png', sizeBytes: lastBytes.length, sha256: sha256(lastBytes) },
                        ],
                    },
                },
            },
        });

        expect(Array.from(trusted)).toEqual([validFirst, omittedSizePath, validLast]);
    });
});
