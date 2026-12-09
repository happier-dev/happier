import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ScmLogListResponseSchema } from '@happier-dev/protocol/scm';

import { createGitScmBackendRuntimeRegistration } from '../backend.js';
import { createRealGitScmBackendRuntimeServices, runWithGitScmCommandRunner, runWithRealGitScmRuntime } from '../testkit/scmRuntime.test-support.js';
import { gitDiffCommit } from './readOperations.js';

describe('registered Git exact revision range history', () => {
    it('attests pinned endpoints and native total count independently of the bounded page and unrelated HEAD', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-revision-range-'));
        const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
        try {
            git('init', '--quiet', '--initial-branch=main');
            git('config', 'user.name', 'Range Fixture');
            git('config', 'user.email', 'range@example.test');
            const commit = async (name: string) => {
                await writeFile(join(root, 'file.txt'), name);
                git('add', 'file.txt');
                git('commit', '--quiet', '-m', name);
                return git('rev-parse', 'HEAD');
            };
            const baseOid = await commit('A');
            await commit('B');
            const headOid = await commit('C');
            git('branch', 'selected-source', headOid);
            await writeFile(join(root, 'file.txt'), 'D');
            git('add', 'file.txt');
            const unrelatedHead = git('commit-tree', git('write-tree'), '-p', baseOid, '-m', 'D');
            git('update-ref', 'HEAD', unrelatedHead);
            expect(git('rev-parse', 'HEAD')).not.toBe(headOid);
            const logList = createGitScmBackendRuntimeRegistration().handlers.read?.logList;
            expect(logList).toBeTypeOf('function');
            if (!logList) throw new Error('Git must register its log reader');
            const read = (baseOid: string, headOid: string) => runWithRealGitScmRuntime(() => logList({
                context: { cwd: root, projectKey: root, detection: { isRepo: true, rootPath: root, mode: '.git' } },
                request: { cwd: root, limit: 1, revisionRange: { kind: 'revisionRange', baseOid, headOid } },
                signal: new AbortController().signal,
            }));

            const forward = await read(baseOid, headOid);
            expect(ScmLogListResponseSchema.parse(forward)).toEqual(forward);
            expect(forward).toMatchObject({ success: true, entries: [{ sha: headOid, subject: 'C' }],
                revisionRange: { kind: 'revisionRange', baseOid, headOid, graphRelation: 'forward', totalCount: 2, nextSkip: 1 } });
            expect(forward.entries).toHaveLength(1);
            for (const headRef of ['selected-source', 'refs/heads/selected-source']) {
                const selected = await runWithRealGitScmRuntime(() => logList({
                    context: { cwd: root, projectKey: root, detection: { isRepo: true, rootPath: root, mode: '.git' } },
                    request: { cwd: root, limit: 1, ...{ revisionRangeFromRef: { baseOid, headRef } } },
                }));
                expect(ScmLogListResponseSchema.parse(selected)).toMatchObject({ success: true,
                    entries: [{ sha: headOid, subject: 'C' }], revisionRange: { kind: 'revisionRange',
                        baseOid, headOid, headRef, historyComplete: true, graphRelation: 'forward', totalCount: 2 } });
            }
            const missing = await runWithRealGitScmRuntime(() => logList({
                context: { cwd: root, projectKey: root, detection: { isRepo: true, rootPath: root, mode: '.git' } },
                request: { cwd: root, ...{ revisionRangeFromRef: { baseOid, headRef: 'refs/heads/missing-source' } } },
            }));
            expect(missing.success).toBe(false);
            expect(missing.revisionRange).toBeUndefined();
            expect(await read(headOid, unrelatedHead)).toMatchObject({ success: true,
                entries: [{ sha: unrelatedHead, subject: 'D' }], revisionRange: { kind: 'revisionRange',
                    baseOid: headOid, headOid: unrelatedHead, graphRelation: 'diverged', totalCount: 1 } });
            expect(await read(baseOid, baseOid)).toMatchObject({ success: true, entries: [],
                revisionRange: { kind: 'revisionRange', baseOid, headOid: baseOid, graphRelation: 'equal', totalCount: 0 } });
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });

    it('bounds git subprocess spawns for exact revision-range reads and recorded tree diffs', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-revision-range-cost-'));
        const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
        try {
            git('init', '--quiet', '--initial-branch=main');
            git('config', 'user.name', 'Range Fixture');
            git('config', 'user.email', 'range@example.test');
            const commit = async (name: string) => {
                await writeFile(join(root, 'file.txt'), name);
                git('add', 'file.txt');
                git('commit', '--quiet', '-m', name);
                return git('rev-parse', 'HEAD');
            };
            const baseOid = await commit('A');
            await commit('B');
            const headOid = await commit('C');
            const baseTree = git('rev-parse', `${baseOid}^{tree}`);
            const headTree = git('rev-parse', `${headOid}^{tree}`);
            const logList = createGitScmBackendRuntimeRegistration().handlers.read?.logList;
            expect(logList).toBeTypeOf('function');
            if (!logList) throw new Error('Git must register its log reader');
            const services = createRealGitScmBackendRuntimeServices();
            const countSpawns = async <T>(fn: () => Promise<T>) => {
                const calls: string[][] = [];
                const result = await runWithGitScmCommandRunner(input => {
                    calls.push([...input.args]);
                    return 'stdoutConsumer' in input ? services.runCommandStreaming!(input) : services.runCommand(input);
                }, fn);
                return { result, calls };
            };
            const ctx = { cwd: root, projectKey: root, detection: { isRepo: true, rootPath: root, mode: '.git' as const } };

            const forward = await countSpawns(() => logList({
                context: ctx,
                request: { cwd: root, limit: 10, revisionRange: { kind: 'revisionRange', baseOid, headOid } },
                signal: new AbortController().signal,
            }));
            expect(forward.result).toMatchObject({ success: true, revisionRange: { graphRelation: 'forward', totalCount: 2, historyComplete: true } });
            expect(forward.calls.length).toBeLessThanOrEqual(3);

            const equal = await countSpawns(() => logList({
                context: ctx,
                request: { cwd: root, limit: 10, revisionRange: { kind: 'revisionRange', baseOid, headOid: baseOid } },
                signal: new AbortController().signal,
            }));
            expect(equal.result).toMatchObject({ success: true, entries: [], revisionRange: { graphRelation: 'equal', totalCount: 0, historyComplete: true } });
            expect(equal.calls.length).toBeLessThanOrEqual(1);

            const diffDistinct = await countSpawns(() => gitDiffCommit({
                context: ctx,
                request: { cwd: root, beforeTreeOid: baseTree, commit: headTree },
            }));
            expect(diffDistinct.result.success).toBe(true);
            expect(diffDistinct.calls.length).toBeLessThanOrEqual(2);

            const diffSame = await countSpawns(() => gitDiffCommit({
                context: ctx,
                request: { cwd: root, beforeTreeOid: baseTree, commit: baseTree },
            }));
            expect(diffSame.result).toMatchObject({ success: true, beforeTreeOid: baseTree, afterTreeOid: baseTree, diff: '', files: [] });
            expect(diffSame.calls.length).toBeLessThanOrEqual(1);
        } finally {
            await rm(root, { recursive: true, force: true });
        }
    });
});
