import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi, afterEach } from 'vitest';
import * as hunksMod from '@happier-dev/protocol/diff/hunks';
import { ScmDiffSummaryGenerateOutputSchema, type ScmComparison, type ScmComparisonFile, type ScmDiffSummaryModelOutput } from '@happier-dev/protocol';
import {
    collectReviewFindingCitations,
    presentReviewFindingCitations,
    publishReviewFindingCitations,
    type ReviewFindingCitations,
} from '@/agent/executionRuns/profiles/review/reviewFindingCitations';
import { projectCapturedScmOutput } from '@/scm/comparisons/projectCapturedComparison';
import * as readGitComparisonFilesMod from '@/scm/comparisons/readGitComparisonFiles';
import { captureScmComparison } from '@/scm/comparisons/captureScmComparison';
import { executeScmCommitPlanAction } from '@/scm/commitPlans/executeScmCommitPlanAction';
import { createScmDiffSummaryResultStore } from '@/agent/executionRuns/tasks/scmDiffSummary/results/resultStore';
import { createTestGitScmBackendRegistry, runGit as git } from '@/scm/rpc/__tests__/testRpcHarness';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { pruneRepositoryCheckpointRefs } from '@/scm/checkpoints/cleanup';
import { buildRepositoryCheckpointRef, parseRepositoryCheckpointRef } from '@/scm/checkpoints/refs';

function buildMultiHunkDiff(filePath: string, hunkCount: number): string {
    const parts = [
        `diff --git a/${filePath} b/${filePath}`,
        `--- a/${filePath}`,
        `+++ b/${filePath}`,
    ];
    for (let h = 0; h < hunkCount; h += 1) {
        const start = h * 20 + 1;
        parts.push(
            `@@ -${start},4 +${start},5 @@ fn_${h}`,
            ` context-a-${h}`,
            `-removed-1-${h}`,
            `+added-1-${h}`,
            `+added-2-${h}`,
            ` context-b-${h}`,
            ` @@ indented-not-a-header`,
        );
    }
    return parts.join('\n');
}

describe('W34-F Reviews, SCM Comparisons & Checkpoint Refs Pass 4 CLI Cost Contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('uses O(N) indexed lookups in reviewFindingCitations instead of O(N^2) linear scans across collect/publish/present', () => {
        const COUNT = 120;
        const reviewedRuns = Array.from({ length: 4 }, (_, r) => ({
            runId: `run-${r}`,
            callId: `call-${r}`,
            backendId: `engine-${r}`,
        }));
        const reviewFindings = reviewedRuns.map((runRef, r) => ({
            runRef,
            findings: Array.from({ length: COUNT / 4 }, (_, f) => ({
                id: `finding-${r}-${f}`,
                title: `Title ${r}-${f}`,
                summary: `Summary ${r}-${f}`,
            })),
        }));
        const collected = collectReviewFindingCitations({ provenance: { reviewedRuns }, reviewFindings });
        expect(collected).toHaveLength(COUNT);

        // Wrap citations array in a Proxy that counts numeric element accesses
        let elementReads = 0;
        const trackedCitations = new Proxy(collected, {
            get(target, prop, receiver) {
                if (typeof prop === 'string' && /^\d+$/.test(prop)) {
                    elementReads += 1;
                }
                return Reflect.get(target, prop, receiver);
            },
        }) as ReviewFindingCitations;

        const stops = Array.from({ length: 40 }, (_, s) => {
            const refs = [`F${(s * 3) % COUNT + 1}`, `F${(s * 3 + 1) % COUNT + 1}`, `F${(s * 3 + 2) % COUNT + 1}`];
            return {
                id: `stop-${s}`,
                title: `Stop ${s}`,
                explanationMarkdown: `See [issue A](finding:${refs[0]}) and [issue B](finding:${refs[1]}) in prose.`,
                changeRefs: [`chg-${s}`],
                findingRefs: refs,
            };
        });
        const model = {
            summaryMarkdown: 'Summary',
            walkthrough: { title: 'Walkthrough', stops },
        } as unknown as ScmDiffSummaryModelOutput;

        const published = publishReviewFindingCitations(model, trackedCitations);
        expect(published.walkthrough?.stops[0]?.findingRefs).toHaveLength(3);
        expect(published.walkthrough?.stops[0]?.explanationMarkdown).toContain('run-0:finding-0-0');

        const presented = presentReviewFindingCitations({
            walkthrough: published.walkthrough,
            findings: collected.map((c) => ({ id: c.findingId, note: `Plain note without links ${c.alias}` })),
            runRef: { runId: 'run-0' },
        }, trackedCitations) as { walkthrough: { stops: Array<{ findingRefs: string[] }> } };
        expect(presented.walkthrough.stops[0]?.findingRefs).toEqual(['F1', 'F2', 'F3']);

        // Cost contract: O(N) indexing reads each citation element O(1) times (<= 1,000),
        // whereas baseline O(N^2) linear scans hit > 35,000 reads!
        expect(elementReads).toBeLessThanOrEqual(1_000);
    });

    it('projects 60 captured comparison files without invoking parseUnifiedDiffHunks while matching exact added/removed counts', () => {
        const FILE_COUNT = 60;
        const files: ScmComparisonFile[] = Array.from({ length: FILE_COUNT }, (_, i) => ({
            path: `src/module-${i}.ts`,
            changeKind: 'modified',
            binary: false,
            lockfile: false,
            generated: false,
            occurrences: [{ id: `occ-${i}`, alias: `occ-${i}`, path: `src/module-${i}.ts`, position: 0, layer: 'unstaged', before: { startLine: 1, lineCount: 4 }, after: { startLine: 1, lineCount: 5 } }],
            evidence: { state: 'available', unifiedDiff: buildMultiHunkDiff(`src/module-${i}.ts`, 4) },
        }));

        // Compute oracle via parseUnifiedDiffHunks before installing spy
        const expectedPerFile = files.map((file) => {
            let added = 0;
            let removed = 0;
            for (const hunk of hunksMod.parseUnifiedDiffHunks(file.evidence.unifiedDiff!)) {
                for (const line of hunk.lines) {
                    if (line.kind === 'add') added += 1;
                    if (line.kind === 'remove') removed += 1;
                }
            }
            return { added, removed };
        });

        const spy = vi.spyOn(hunksMod, 'parseUnifiedDiffHunks');
        const comparison = {
            id: 'cmp-1',
            repository: { rootPath: '/repo' },
            endpoints: { before: 'a'.repeat(40), after: 'b'.repeat(40) },
            source: { kind: 'workingTree' },
            freshness: 'current',
            inventory: { state: 'complete', files },
        } as unknown as ScmComparison;

        const projected = projectCapturedScmOutput({
            success: true,
            sourceKey: 'workingTree',
            comparison,
            metadata: {} as never,
            requestedOutputs: ['summary'],
            outputs: {},
        });

        // Cost contract: 0 calls to parseUnifiedDiffHunks (was 60)
        expect(spy).toHaveBeenCalledTimes(0);
        const outFiles = projected.comparison!.inventory.files;
        expect(outFiles).toHaveLength(FILE_COUNT);
        outFiles.forEach((f, idx) => {
            expect(f.linesAdded).toBe(expectedPerFile[idx]!.added);
            expect(f.linesRemoved).toBe(expectedPerFile[idx]!.removed);
            expect(f.evidence.state).toBe('deferred');
        });
    });

    it('avoids repeated scope encodings and thrown Errors when parsing/pruning 300 checkpoint refs (incl. encoded refs)', async () => {
        const scopeId = `session-${'a'.repeat(240)}:/repo/worktree`;
        const refCount = 300;
        const listedRefs = Array.from({ length: refCount }, (_, i) => {
            // Mix safe ids and unsafe ids (requiring encoded/ path with ':' and spaces)
            const checkpointId = i % 2 === 0 ? `turn-${i}` : `turn:${i} unsafe id`;
            const built = buildRepositoryCheckpointRef({
                scopeId,
                phase: i < 200 ? 'turn-final' : 'turn-start',
                checkpointId,
            });
            return {
                ref: built.ref,
                oid: `${i}`.padStart(40, '0'),
                committedAtMs: 1_000_000 + i * 1_000,
            };
        });

        const bufferFromSpy = vi.spyOn(Buffer, 'from');
        const deleted: string[] = [];
        const result = await pruneRepositoryCheckpointRefs({
            scopeId,
            refs: listedRefs,
            nowMs: 2_000_000,
            maxFinalizedTurns: 50,
            deleteRef: async (ref) => { deleted.push(ref); },
        });
        expect(result.success).toBe(true);
        expect(deleted.length).toBeGreaterThan(100);

        // Count how many times scopeId itself was encoded via Buffer.from(scopeId, 'utf8')
        const scopeEncodes = bufferFromSpy.mock.calls.filter(([val]) => val === scopeId).length;
        // Cost contract: encode scope once (<= 2) instead of 2*300 + 150 = 750 times!
        expect(scopeEncodes).toBeLessThanOrEqual(2);

        // Also verify round-trip parse of encoded refs works without throwing
        const encodedRef = listedRefs[1]!.ref;
        const parsed = parseRepositoryCheckpointRef({ scopeId, ref: encodedRef });
        expect(parsed?.checkpointId).toBe('turn:1 unsafe id');
    });

    it('skips redundant readGitComparisonFiles spawns on unchanged working tree across a 4-commit plan while still catching real edits', async () => {
        await runWithScmAccountScope('w34f-test-account', async () => {
        const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'happier-w34f-commitplan-')));
        const resultDir = mkdtempSync(join(tmpdir(), 'happier-w34f-results-'));
        try {
            git(cwd, ['init', '-q']);
            git(cwd, ['config', 'user.name', 'W34F Fixture']);
            git(cwd, ['config', 'user.email', 'w34f@example.test']);
            const fileNames = ['f1.txt', 'f2.txt', 'f3.txt', 'f4.txt'];
            for (const name of fileNames) writeFileSync(join(cwd, name), 'base\n');
            git(cwd, ['add', '.']);
            git(cwd, ['commit', '-qm', 'base']);
            for (const name of fileNames) writeFileSync(join(cwd, name), `changed-${name}\n`);
            // Stage f1.txt so baseTree !== indexTree inside materializeScmCommitPlan;
            // every remaining before===after readGitComparisonFiles call can only come from applyRemaining.
            git(cwd, ['add', 'f1.txt']);

            const registry = createTestGitScmBackendRegistry();
            const captured = await captureScmComparison({ cwd, source: { kind: 'workingTree' }, registry });
            const refsFor = (name: string) =>
                captured.comparison.inventory.files.find((f) => f.path === name)!.occurrences.map((o) => o.id);
            const groups = fileNames.map((name, idx) => ({
                id: `g${idx + 1}`,
                message: `fix: ${name}`,
                rationale: name,
                changeRefs: refsFor(name),
            }));
            const allRefs = captured.comparison.inventory.files.flatMap((f) => f.occurrences.map((o) => o.id));
            const store = createScmDiffSummaryResultStore({ directory: resultDir });
            const saved = await store.create({
                cwd,
                output: ScmDiffSummaryGenerateOutputSchema.parse({
                    success: true,
                    sourceKey: captured.comparison.id,
                    comparison: captured.comparison,
                    metadata: captured.metadata,
                    requestedOutputs: ['commitPlan'],
                    outputs: { commitPlan: { state: 'complete', value: { groups, leftOutChangeRefs: [] } } },
                    analysis: { suppliedChangeRefs: allRefs, analysedChangeRefs: [], remainingChangeRefs: allRefs },
                }),
            });

            const diffSpy = vi.spyOn(readGitComparisonFilesMod, 'readGitComparisonFiles');
            const response = await executeScmCommitPlanAction({
                cwd,
                store,
                registry,
                actionId: 'scm.diffSummary.commitPlan.accept',
                input: {
                    cwd,
                    resultId: saved.resultId,
                    expectedRevision: 0,
                    acceptance: {
                        comparisonId: captured.comparison.id,
                        repositoryRootPath: captured.comparison.repository.rootPath,
                        expectedHeadOid: captured.comparison.commitTarget!.headOid,
                        expectedRef: captured.comparison.commitTarget!.ref,
                        groups,
                        leftOutChangeRefs: [],
                    },
                },
            });

            expect(response).toMatchObject({ success: true, result: { application: { status: 'complete', nextGroupIndex: 4 } } });
            // Cost contract: when working tree OID === expectedSourceTree, 0 redundant same-tree readGitComparisonFiles spawns (was 4; total 6 -> 2!)
            const sameTreeDiffCalls = diffSpy.mock.calls.filter(([arg]) => arg.before === arg.after);
            expect(sameTreeDiffCalls).toHaveLength(0);
            expect(diffSpy.mock.calls.length).toBeLessThanOrEqual(2);
            expect(git(cwd, ['log', '--format=%s', '-4']).split('\n')).toEqual([
                'fix: f4.txt', 'fix: f3.txt', 'fix: f2.txt', 'fix: f1.txt',
            ]);

            // Functional safety: when a selected file IS edited on disk before apply,
            // observedSourceTree !== expectedSourceTree triggers readGitComparisonFiles and refuses with source_changed.
            writeFileSync(join(cwd, 'f1.txt'), 'round2-f1\n');
            const captured2 = await captureScmComparison({ cwd, source: { kind: 'workingTree' }, registry });
            const refs2 = captured2.comparison.inventory.files.find((f) => f.path === 'f1.txt')!.occurrences.map((o) => o.id);
            const groups2 = [{ id: 'g1', message: 'fix: f1 round2', rationale: 'r2', changeRefs: refs2 }];
            const saved2 = await store.create({
                cwd,
                output: ScmDiffSummaryGenerateOutputSchema.parse({
                    success: true,
                    sourceKey: captured2.comparison.id,
                    comparison: captured2.comparison,
                    metadata: captured2.metadata,
                    requestedOutputs: ['commitPlan'],
                    outputs: { commitPlan: { state: 'complete', value: { groups: groups2, leftOutChangeRefs: [] } } },
                    analysis: { suppliedChangeRefs: refs2, analysedChangeRefs: [], remainingChangeRefs: refs2 },
                }),
            });
            // Mutate f1.txt after capture
            writeFileSync(join(cwd, 'f1.txt'), 'mutated-after-capture\n');
            diffSpy.mockClear();
            const refused = await executeScmCommitPlanAction({
                cwd,
                store,
                registry,
                actionId: 'scm.diffSummary.commitPlan.accept',
                input: {
                    cwd,
                    resultId: saved2.resultId,
                    expectedRevision: 0,
                    acceptance: {
                        comparisonId: captured2.comparison.id,
                        repositoryRootPath: captured2.comparison.repository.rootPath,
                        expectedHeadOid: captured2.comparison.commitTarget!.headOid,
                        expectedRef: captured2.comparison.commitTarget!.ref,
                        groups: groups2,
                        leftOutChangeRefs: [],
                    },
                },
            });
            expect(refused).toMatchObject({ success: true, result: { application: { status: 'failed', reason: 'source_changed' } } });
            expect(diffSpy.mock.calls.some(([arg]) => arg.before !== arg.after)).toBe(true);
        } finally {
            rmSync(cwd, { recursive: true, force: true });
            rmSync(resultDir, { recursive: true, force: true });
        }
        });
    }, 60_000);
});
