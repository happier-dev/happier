import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createScmCapabilities } from '@happier-dev/protocol/scm/capabilities';
import type { ScmBackendRegistry } from '@/scm/registry';
import type { ScmBackend } from '@/scm/types';
import { loadScmCommitMessageContext } from '@/agent/runtime/bridges/executionRun/kinds/scmCommitMessage/loadScmCommitMessageContext';
import { prepareRepositoryFilesPullRequest, type RepositoryFilesPullRequestHost } from './repositoryFilesPullRequest';

function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('CLI SCM hot-path cost contracts', () => {
    it('Win 4: loadScmCommitMessageContext detects backend once and fetches file diffs concurrently in exact order', async () => {
        const repoDir = mkdtempSync(join(tmpdir(), 'w87-scm-commit-ctx-'));
        try {
            let detectCalls = 0;
            let inFlight = 0;
            let maxInFlight = 0;
            const files = Array.from({ length: 8 }, (_, index) => `src/file-${index}.ts`);

            const backend = {
                id: 'git',
                localId: 'git',
                selection: { modeSelectionScores: { '.git': 100 }, preferenceAllowedModes: ['.git'] },
                detectRepo: async () => {
                    detectCalls += 1;
                    return { isRepo: true as const, rootPath: repoDir, mode: '.git' as const };
                },
                statusSnapshot: async () => ({
                    success: true as const,
                    snapshot: {
                        projectKey: `local:${repoDir}`,
                        fetchedAt: 1,
                        repo: { isRepo: true, rootPath: repoDir, backendId: 'git', mode: '.git' as const },
                        capabilities: createScmCapabilities({ readStatus: true, readDiffFile: true }),
                        branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
                        stashCount: 0,
                        hasConflicts: false,
                        entries: files.map((path) => ({
                            path,
                            previousPath: null,
                            kind: 'modified' as const,
                            includeStatus: ' ' as const,
                            pendingStatus: 'M' as const,
                            hasIncludedDelta: false,
                            hasPendingDelta: true,
                            stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 1, pendingRemoved: 0, isBinary: false },
                        })),
                        totals: {
                            includedFiles: 0, pendingFiles: files.length, untrackedFiles: 0,
                            includedAdded: 0, includedRemoved: 0, pendingAdded: files.length, pendingRemoved: 0,
                        },
                    },
                }),
                diffFile: async ({ request }: { request: { path: string } }) => {
                    inFlight += 1;
                    if (inFlight > maxInFlight) maxInFlight = inFlight;
                    await delay(15);
                    inFlight -= 1;
                    return { success: true as const, diff: `diff:${request.path}\n` };
                },
            } as unknown as ScmBackend;

            const registry: ScmBackendRegistry = {
                listBackends: () => [backend],
                selectBackend: async () => {
                    detectCalls += 1;
                    return {
                        backend,
                        mode: '.git',
                        detection: { isRepo: true, rootPath: repoDir, mode: '.git' },
                    };
                },
            } as unknown as ScmBackendRegistry;

            const result = await loadScmCommitMessageContext({
                workingDirectory: repoDir,
                maxFiles: 8,
                maxTotalDiffChars: 10_000,
                registry,
            });

            expect(result.ok).toBe(true);
            if (!result.ok) throw new Error(result.error);
            expect(result.diffsByPath.map((entry) => entry.path)).toEqual(files);
            expect(detectCalls).toBe(1);
            expect(maxInFlight).toBeGreaterThan(1);

            const firstTwoLen = `diff:${files[0]}\n`.length + 4;
            const truncated = await loadScmCommitMessageContext({
                workingDirectory: repoDir,
                maxFiles: 8,
                maxTotalDiffChars: firstTwoLen,
                registry,
            });
            expect(truncated.ok).toBe(true);
            if (!truncated.ok) throw new Error(truncated.error);
            expect(truncated.diffsByPath).toEqual([
                { path: files[0], diff: `diff:${files[0]}\n` },
                { path: files[1], diff: `diff:${files[1]}\n`.slice(0, 4) },
            ]);
        } finally {
            rmSync(repoDir, { recursive: true, force: true });
        }
    });

    it('Win 5: prepareRepositoryFilesPullRequest reads immutable base-commit files concurrently while preserving order', async () => {
        let inFlight = 0;
        let maxInFlight = 0;
        const inputFiles = Array.from({ length: 8 }, (_, index) => ({
            path: `config/file-${index}.yml`,
            content: `next-${index}`,
        }));

        const host: RepositoryFilesPullRequestHost = {
            executeScm: async (_actionId, rawInput) => {
                const req = rawInput as { path: string };
                inFlight += 1;
                if (inFlight > maxInFlight) maxInFlight = inFlight;
                await delay(15);
                inFlight -= 1;
                if (req.path === 'config/file-3.yml') {
                    return { success: false, errorCode: 'not_found', error: 'missing' };
                }
                const bytes = Buffer.from(`before:${req.path}`, 'utf8');
                return {
                    success: true,
                    contentBase64: bytes.toString('base64'),
                    sizeBytes: bytes.byteLength,
                    sha256: createHash('sha256').update(bytes).digest('hex'),
                };
            },
            writeFile: async () => ({ success: true }),
            deleteFile: async () => ({ success: true }),
        };

        const review = await prepareRepositoryFilesPullRequest({
            cwd: '/tmp/repo',
            baseCommit: 'a'.repeat(40),
            baseBranch: 'main',
            branchName: 'happier/update',
            title: 'Update config',
            files: inputFiles,
        }, host);

        expect(maxInFlight).toBeGreaterThan(1);
        expect(review.files.map((file) => file.path)).toEqual(inputFiles.map((file) => file.path));
        expect(review.files[3]).toMatchObject({ path: 'config/file-3.yml', before: null, expectedHash: null });
        expect(review.files[0]?.before).toBe('before:config/file-0.yml');
    });
});
