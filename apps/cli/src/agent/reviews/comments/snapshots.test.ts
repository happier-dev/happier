import * as childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import { buildReviewCommentTextSnapshotHashes } from '@happier-dev/protocol';

import { createReviewCommentSnapshotResolver, resolveReviewCommentSnapshot } from './snapshots';
import { createLocalScmRepositoryFixture } from '@/testkit/scm/scmBackendContractFixtures';
import { captureScmComparison } from '@/scm/comparisons/captureScmComparison';
import { runWithScmAccountScope } from '@/scm/accountScope';

// Observe real OS process/filesystem work; Git capture and snapshot logic stay real.
vi.mock('node:child_process', async importOriginal => {
    const actual = await importOriginal<typeof import('node:child_process')>();
    return { ...actual, spawn: vi.fn(actual.spawn) };
});
vi.mock('node:fs/promises', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    return { ...actual, mkdtemp: vi.fn(actual.mkdtemp), rm: vi.fn(actual.rm) };
});

describe('resolveReviewCommentSnapshot', () => {
    it('reads requested distinct immutable blobs in one Git process without temporary files', async () => runWithScmAccountScope('snapshot-batch', async () => {
        const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'review-snapshot-batch-' });
        const actualProcess = await vi.importActual<typeof import('node:child_process')>('node:child_process');
        try {
            await writeFile(join(fixture.rootPath, fixture.trackedPath), 'captured finding evidence\n');
            // Cross pipe chunk boundaries, with NUL, newlines and invalid UTF-8 in the payload.
            const binary = Buffer.concat([Buffer.from([0, 10, 255, 195, 40, 10]), Buffer.alloc(128 * 1024, 0x61)]);
            await writeFile(join(fixture.rootPath, 'binary.dat'), binary);
            await writeFile(join(fixture.rootPath, 'invalid.txt'), Buffer.from([195, 40]));
            await writeFile(join(fixture.rootPath, 'empty.txt'), '');
            const { comparison } = await captureScmComparison({ cwd: fixture.rootPath, source: { kind: 'workingTree', area: 'both' } });
            if (!comparison) throw new Error('Comparison capture failed');
            const tracked = comparison.inventory.files.find(file => file.path === fixture.trackedPath)!;
            const captured = { ...comparison, inventory: { ...comparison.inventory, files: [
                ...comparison.inventory.files,
                { ...tracked, path: 'missing.txt', afterBlobId: 'f'.repeat(40), occurrences: [] },
                { ...tracked, path: 'not-a-blob.txt', afterBlobId: fixture.headCommit, occurrences: [] },
                { ...tracked, path: 'renamed.txt', previousPath: 'old.txt', occurrences: [] },
            ] } };
            // Prove the source is immutable, rather than re-reading the current path.
            await writeFile(join(fixture.rootPath, fixture.trackedPath), 'changed after capture\n');
            const resolveSnapshot = createReviewCommentSnapshotResolver();
            vi.mocked(childProcess.spawn).mockClear();
            const requested: Buffer[] = [];
            vi.mocked(childProcess.spawn).mockImplementation((command, args, options) => {
                const child = actualProcess.spawn(command, args, options);
                if (args?.includes('cat-file') && child.stdin) {
                    const stdin = new PassThrough();
                    stdin.on('data', (chunk: Buffer) => requested.push(Buffer.from(chunk)));
                    stdin.pipe(child.stdin);
                    Object.defineProperty(child, 'stdin', { value: stdin });
                }
                return child;
            });
            vi.mocked(mkdtemp).mockClear();
            vi.mocked(rm).mockClear();
            const snapshots = await Promise.all([
                resolveSnapshot({ cwd: fixture.rootPath, comparison: captured, anchor: { kind: 'line', filePath: fixture.trackedPath, line: 1 } }),
                resolveSnapshot({ cwd: fixture.rootPath, comparison: captured, anchor: { kind: 'file', filePath: 'missing.txt' } }),
                resolveSnapshot({ cwd: fixture.rootPath, comparison: captured, anchor: { kind: 'binary', filePath: 'binary.dat', sizeBytes: binary.length, sha256: createHash('sha256').update(binary).digest('hex') } }),
                resolveSnapshot({ cwd: fixture.rootPath, comparison: captured, anchor: { kind: 'line', filePath: 'binary.dat', line: 1 } }),
                resolveSnapshot({ cwd: fixture.rootPath, comparison: captured, anchor: { kind: 'file', filePath: 'invalid.txt' } }),
                resolveSnapshot({ cwd: fixture.rootPath, comparison: captured, anchor: { kind: 'file', filePath: 'not-a-blob.txt' } }),
                resolveSnapshot({ cwd: fixture.rootPath, comparison: captured, anchor: { kind: 'file', filePath: 'empty.txt' } }),
                resolveSnapshot({ cwd: fixture.rootPath, comparison: captured, anchor: { kind: 'line', filePath: 'old.txt', side: 'after', line: 1 } }),
            ]);
            expect(snapshots[0]).toMatchObject({ kind: 'text', source: 'diffSide', selectedLines: ['captured finding evidence'] });
            expect(snapshots[1]).toBeNull();
            expect(snapshots[2]).toMatchObject({ kind: 'binary', source: 'diffSide', sizeBytes: binary.length,
                sha256: createHash('sha256').update(binary).digest('hex') });
            expect(snapshots[3]).toBeNull();
            expect(snapshots[4]).toBeNull();
            expect(snapshots[5]).toBeNull();
            expect(snapshots[6]).toMatchObject({ kind: 'text', selectedLines: [], fileLength: 0 });
            expect(snapshots[7]).toMatchObject({ kind: 'text', selectedLines: ['captured finding evidence'] });
            await expect(resolveSnapshot({ cwd: fixture.rootPath, comparison: captured,
                anchor: { kind: 'line', filePath: fixture.trackedPath, line: 1 } })).resolves.toMatchObject({ selectedLines: ['captured finding evidence'] });
            const gitReads = vi.mocked(childProcess.spawn).mock.calls.filter(([, args]) => args?.includes('cat-file'));
            expect(gitReads.map(([, args]) => args?.slice(args.indexOf('cat-file')))).toEqual([['cat-file', '--batch']]);
            const ids = Buffer.concat(requested).toString('utf8').trim().split('\n');
            const expectedIds = [fixture.trackedPath, 'binary.dat', 'invalid.txt', 'empty.txt'].map(path =>
                comparison.inventory.files.find(file => file.path === path)!.afterBlobId);
            expect(ids).toHaveLength(expectedIds.length + 2);
            expect(new Set(ids)).toEqual(new Set([...expectedIds, 'f'.repeat(40), fixture.headCommit]));
            expect(mkdtemp).not.toHaveBeenCalled();
            expect(rm).not.toHaveBeenCalled();
        } finally {
            vi.mocked(childProcess.spawn).mockImplementation(actualProcess.spawn);
            await rm(fixture.rootPath, { recursive: true, force: true });
        }
    }));

    it('indexes current and previous paths once and refuses ambiguous inventory entries', async () => runWithScmAccountScope('snapshot-index', async () => {
        const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'review-snapshot-index-' });
        try {
            await writeFile(join(fixture.rootPath, fixture.trackedPath), 'indexed evidence\n');
            const { comparison } = await captureScmComparison({ cwd: fixture.rootPath, source: { kind: 'workingTree', area: 'both' } });
            if (!comparison) throw new Error('Comparison capture failed');
            const tracked = comparison.inventory.files.find(file => file.path === fixture.trackedPath)!;
            let pathReads = 0;
            const files = Array.from({ length: 128 }, (_, index) => ({ ...tracked,
                get path() { pathReads++; return `file-${index}.txt`; }, previousPath: `old-${index}.txt`, occurrences: [] }));
            const captured = { ...comparison, inventory: { ...comparison.inventory, files: [
                ...files, { ...tracked, path: 'ambiguous.txt', occurrences: [] },
                { ...tracked, path: 'other.txt', previousPath: 'ambiguous.txt', occurrences: [] },
            ] } };
            const resolveSnapshot = createReviewCommentSnapshotResolver();
            const snapshots = await Promise.all(files.map((_, index) => resolveSnapshot({ cwd: fixture.rootPath, comparison: captured,
                anchor: { kind: 'line', filePath: index % 2 ? `old-${index}.txt` : `file-${index}.txt`, side: 'after', line: 1 } })));
            expect(snapshots.every(snapshot => snapshot?.kind === 'text' && snapshot.selectedLines[0] === 'indexed evidence')).toBe(true);
            await expect(resolveSnapshot({ cwd: fixture.rootPath, comparison: captured,
                anchor: { kind: 'file', filePath: 'ambiguous.txt' } })).resolves.toBeNull();
            expect(pathReads).toBe(files.length);
        } finally {
            await rm(fixture.rootPath, { recursive: true, force: true });
        }
    }));

    it('does not relocate an out-of-range selection onto the final line', async () => {
        const root = join(tmpdir(), `happier-review-snapshot-range-${Date.now()}-${Math.random()}`);
        await mkdir(root, { recursive: true });
        await writeFile(join(root, 'example.ts'), 'only line\n');
        await expect(resolveReviewCommentSnapshot({ cwd: root,
            anchor: { kind: 'range', filePath: 'example.ts', startLine: 1, endLine: 999 },
        })).resolves.toBeNull();
    });

    it('resolves text snapshots through the canonical review comment snapshot policy', async () => {
        const root = join(tmpdir(), `happier-review-snapshot-${Date.now()}-${Math.random()}`);
        await mkdir(join(root, 'src'), { recursive: true });
        await writeFile(
            join(root, 'src', 'example.ts'),
            Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join('\n'),
            'utf8',
        );

        const snapshot = await resolveReviewCommentSnapshot({
            cwd: root,
            anchor: { kind: 'range', filePath: 'src/example.ts', startLine: 6, endLine: 7 },
            now: () => 123,
        });

        expect(snapshot).toMatchObject({
            kind: 'text',
            selectedLines: ['line 6', 'line 7'],
            beforeContext: ['line 1', 'line 2', 'line 3', 'line 4', 'line 5'],
            afterContext: ['line 8', 'line 9', 'line 10', 'line 11', 'line 12'],
            capturedAt: 123,
            fileLength: 12,
            source: 'workingTree',
            isUncommitted: true,
            isUntracked: false,
            truncated: false,
            hasBidiControls: false,
            likelyMinified: false,
        });
        expect(snapshot?.kind).toBe('text');
        if (snapshot?.kind === 'text') {
            expect({
                selectedLinesHash: snapshot.selectedLinesHash,
                contextWindowHash: snapshot.contextWindowHash,
            }).toEqual(buildReviewCommentTextSnapshotHashes(snapshot));
        }
    });

    it('rejects snapshot anchors that escape the review scope root', async () => {
        const root = join(tmpdir(), `happier-review-snapshot-escape-${Date.now()}-${Math.random()}`);
        await mkdir(root, { recursive: true });

        await expect(resolveReviewCommentSnapshot({
            cwd: root,
            anchor: { kind: 'file', filePath: '../outside.ts' },
            now: () => 123,
        })).resolves.toBeNull();
    });

    it('rejects snapshot anchors that escape through an intermediate symlink', async () => {
        const root = join(tmpdir(), `happier-review-snapshot-symlink-escape-${Date.now()}-${Math.random()}`);
        const outside = join(tmpdir(), `happier-review-snapshot-outside-${Date.now()}-${Math.random()}`);
        await mkdir(root, { recursive: true });
        await mkdir(outside, { recursive: true });
        await writeFile(join(outside, 'secret.ts'), 'export const secret = true;\n', 'utf8');
        await symlink(outside, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');

        await expect(resolveReviewCommentSnapshot({
            cwd: root,
            anchor: { kind: 'file', filePath: 'linked/secret.ts' },
            now: () => 123,
        })).resolves.toBeNull();
    });

    it('represents git submodule directories without coercing them to text snapshots', async () => {
        const root = join(tmpdir(), `happier-review-snapshot-submodule-${Date.now()}-${Math.random()}`);
        await mkdir(join(root, 'vendor', 'library'), { recursive: true });
        await writeFile(join(root, 'vendor', 'library', '.git'), 'gitdir: ../../.git/modules/vendor/library\n', 'utf8');

        await expect(resolveReviewCommentSnapshot({
            cwd: root,
            anchor: { kind: 'submodule', filePath: 'vendor/library' },
            now: () => 123,
        })).resolves.toEqual({
            kind: 'submodule',
            filePath: 'vendor/library',
            capturedAt: 123,
        });
    });

    it('preserves long lines and derives metadata from the complete captured text', async () => {
        const root = join(tmpdir(), `happier-review-snapshot-policy-${Date.now()}-${Math.random()}`);
        await mkdir(join(root, 'src'), { recursive: true });
        await writeFile(
            join(root, 'src', 'policy.ts'),
            [
                'const bidi = "\u061C";',
                `${'x'.repeat(5000)}\u202E`,
                'y'.repeat(1500),
            ].join('\n'),
            'utf8',
        );

        const bidiSnapshot = await resolveReviewCommentSnapshot({
            cwd: root,
            anchor: { kind: 'line', filePath: 'src/policy.ts', line: 1 },
            now: () => 123,
        });
        const longLineSnapshot = await resolveReviewCommentSnapshot({
            cwd: root,
            anchor: { kind: 'line', filePath: 'src/policy.ts', line: 2 },
            now: () => 123,
        });
        const mediumLineSnapshot = await resolveReviewCommentSnapshot({
            cwd: root,
            anchor: { kind: 'line', filePath: 'src/policy.ts', line: 3 },
            now: () => 123,
        });

        expect(bidiSnapshot).toMatchObject({
            kind: 'text',
            hasBidiControls: true,
        });
        expect(longLineSnapshot).toMatchObject({
            kind: 'text',
            truncated: false,
            hasBidiControls: true,
            likelyMinified: true,
        });
        expect(longLineSnapshot?.kind).toBe('text');
        if (longLineSnapshot?.kind === 'text') {
            expect(longLineSnapshot.selectedLines).toEqual([`${'x'.repeat(5000)}\u202E`]);
            expect(longLineSnapshot.selectedLinesHash).toBe(buildReviewCommentTextSnapshotHashes(longLineSnapshot).selectedLinesHash);
        }
        expect(mediumLineSnapshot).toMatchObject({
            kind: 'text',
            truncated: false,
            likelyMinified: true,
        });
        expect(mediumLineSnapshot?.kind).toBe('text');
        if (mediumLineSnapshot?.kind === 'text') {
            expect(mediumLineSnapshot.beforeContext[1]).toBe(`${'x'.repeat(5000)}\u202E`);
        }
    });

    it('captures a selected window from a file larger than the former 5 MiB cutoff', async () => {
        const root = join(tmpdir(), `happier-review-snapshot-large-${Date.now()}-${Math.random()}`);
        await mkdir(root, { recursive: true });
        await writeFile(join(root, 'large.ts'), `${'x'.repeat(5 * 1024 * 1024)}\nlast line`, 'utf8');

        const snapshot = await resolveReviewCommentSnapshot({
            cwd: root,
            anchor: { kind: 'line', filePath: 'large.ts', line: 2 },
            now: () => 123,
        });
        expect(snapshot).toMatchObject({ kind: 'text', selectedLines: ['last line'], truncated: false });
        if (snapshot?.kind === 'text') expect(snapshot.beforeContext[0]).toHaveLength(5 * 1024 * 1024);
    });
});
