import { execFileSync } from 'node:child_process';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import * as runtime from '../runtime.js';
import { runWithRealGitScmRuntime } from '../testkit/scmRuntime.test-support.js';
import { exportGitCommit } from './exportCommit.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

function git(cwd: string, args: string[]): string {
    return execFileSync('git', args, {
        cwd,
        encoding: 'utf8',
        env: {
            ...process.env,
            GIT_AUTHOR_NAME: 'Test Author',
            GIT_AUTHOR_EMAIL: 'test@example.com',
            GIT_COMMITTER_NAME: 'Test Author',
            GIT_COMMITTER_EMAIL: 'test@example.com',
        },
    }).trim();
}

afterEach(() => {
    vi.restoreAllMocks();
    while (tempDirs.length > 0) {
        rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
});

describe('exportGitCommit', () => {
    it('exports regular, executable, empty, binary, duplicate-blob, and symlink entries in O(1) git spawns', async () => {
        const repo = makeTempDir('happier-export-commit-repo-');
        const artifactDir = makeTempDir('happier-export-commit-artifacts-');
        git(repo, ['init']);
        writeFileSync(join(repo, 'empty.txt'), '');
        writeFileSync(join(repo, 'bin.dat'), Buffer.from([0x00, 0x01, 0x0a, 0xff, 0xfe, 0x00]));
        writeFileSync(join(repo, 'run.sh'), '#!/bin/sh\necho hi\n');
        chmodSync(join(repo, 'run.sh'), 0o755);
        mkdirSync(join(repo, 'nested'), { recursive: true });
        for (let i = 0; i < 40; i += 1) {
            // Mix unique and duplicate blobs to prove cat-file --batch preserves exact row order.
            writeFileSync(join(repo, 'nested', `file-${String(i).padStart(2, '0')}.txt`), i % 3 === 0 ? 'shared-content\n' : `file-body-${i}\n`);
        }
        symlinkSync('empty.txt', join(repo, 'link.txt'));
        git(repo, ['add', '-A']);
        git(repo, ['commit', '-m', 'batch export fixture']);
        const commitSha = git(repo, ['rev-parse', 'HEAD']);

        const spawnSpy = vi.spyOn(runtime, 'runScmCommand');
        const exported = await runWithRealGitScmRuntime(() => exportGitCommit({
            context: {
                cwd: repo,
                detection: { isRepo: true, rootPath: repo, mode: '.git' },
            },
            commitSha,
            artifactDirectory: artifactDir,
        }));
        try {
            // Constant O(1) git process count: cat-file -t, show -s, ls-tree, and ONE cat-file --batch (4 total for 44 files).
            expect(spawnSpy).toHaveBeenCalledTimes(4);
            expect(exported.commitSha).toBe(commitSha);
            expect(exported.commitSubject).toBe('batch export fixture');
            expect(exported.entries).toHaveLength(44);

            const byPath = new Map(exported.entries.map(entry => [entry.relativePath, entry.sourcePath]));
            expect(readFileSync(byPath.get('empty.txt')!, 'utf8')).toBe('');
            expect(readFileSync(byPath.get('bin.dat')!)).toEqual(Buffer.from([0x00, 0x01, 0x0a, 0xff, 0xfe, 0x00]));
            expect(readFileSync(byPath.get('run.sh')!, 'utf8')).toBe('#!/bin/sh\necho hi\n');
            expect(lstatSync(byPath.get('run.sh')!).mode & 0o100).toBe(0o100);
            expect(lstatSync(byPath.get('link.txt')!).isSymbolicLink()).toBe(true);
            expect(readlinkSync(byPath.get('link.txt')!)).toBe('empty.txt');
            expect(readFileSync(byPath.get('nested/file-00.txt')!, 'utf8')).toBe('shared-content\n');
            expect(readFileSync(byPath.get('nested/file-01.txt')!, 'utf8')).toBe('file-body-1\n');
            expect(readFileSync(byPath.get('nested/file-03.txt')!, 'utf8')).toBe('shared-content\n');
        } finally {
            await exported.dispose();
        }
    });

    it('handles arbitrary 1-byte stream chunk boundaries and fails closed on corrupted cat-file --batch output', async () => {
        const repo = makeTempDir('happier-export-commit-chunk-repo-');
        const artifactDir = makeTempDir('happier-export-commit-chunk-artifacts-');
        git(repo, ['init']);
        writeFileSync(join(repo, 'a.txt'), 'alpha\n');
        writeFileSync(join(repo, 'b.txt'), 'beta');
        git(repo, ['add', '-A']);
        git(repo, ['commit', '-m', 'chunk boundary fixture']);
        const commitSha = git(repo, ['rev-parse', 'HEAD']);

        const originalRunScmCommand = runtime.runScmCommand;
        vi.spyOn(runtime, 'runScmCommand').mockImplementation(async (input) => {
            if (input.args.includes('--batch') && input.stdoutConsumer) {
                const chunks: Buffer[] = [];
                const inner = await originalRunScmCommand({
                    ...input,
                    stdoutConsumer(chunk) {
                        chunks.push(Buffer.from(chunk));
                        return 'continue';
                    },
                });
                const all = Buffer.concat(chunks);
                // Re-deliver byte by byte to exercise every header/body/newline split boundary.
                for (let i = 0; i < all.length; i += 1) {
                    if (input.stdoutConsumer(all.subarray(i, i + 1)) === 'stop') {
                        return { ...inner, stoppedEarly: true };
                    }
                }
                return inner;
            }
            return originalRunScmCommand(input);
        });

        const exported = await runWithRealGitScmRuntime(() => exportGitCommit({
            context: {
                cwd: repo,
                detection: { isRepo: true, rootPath: repo, mode: '.git' },
            },
            commitSha,
            artifactDirectory: artifactDir,
        }));
        try {
            const byPath = new Map(exported.entries.map(entry => [entry.relativePath, entry.sourcePath]));
            expect(readFileSync(byPath.get('a.txt')!, 'utf8')).toBe('alpha\n');
            expect(readFileSync(byPath.get('b.txt')!, 'utf8')).toBe('beta');
        } finally {
            await exported.dispose();
        }

        // Corrupted missing-object header must fail closed with blob_unavailable.
        vi.restoreAllMocks();
        vi.spyOn(runtime, 'runScmCommand').mockImplementation(async (input) => {
            if (input.args.includes('--batch') && input.stdoutConsumer) {
                const stopped = input.stdoutConsumer(Buffer.from('deadbeef missing\n')) === 'stop';
                return { success: true, stdout: '', stderr: '', exitCode: 0, timedOut: false, outputLimitExceeded: false, stoppedEarly: stopped };
            }
            return originalRunScmCommand(input);
        });
        await expect(runWithRealGitScmRuntime(() => exportGitCommit({
            context: {
                cwd: repo,
                detection: { isRepo: true, rootPath: repo, mode: '.git' },
            },
            commitSha,
            artifactDirectory: artifactDir,
        }))).rejects.toMatchObject({ code: 'blob_unavailable' });
    });
});
