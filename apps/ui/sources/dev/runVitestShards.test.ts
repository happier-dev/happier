import { describe, expect, it, vi } from 'vitest';

import {
    classifyVitestShardTermination,
    partitionVitestFilesIntoShards,
    createVitestShardRunPlan,
    runVitestShardRunPlan,
    shouldVitestShardRunProceedWithoutFiles,
    summarizeVitestShardOutcomes,
} from '../../scripts/runVitestShards.mjs';

describe('apps/ui runVitestShards', () => {
    it('partitions sorted files round-robin so adjacent heavy files do not concentrate in one shard', () => {
        const buckets = partitionVitestFilesIntoShards(['c', 'a', 'b', 'd', 'e'], 2);
        expect(buckets).toEqual([
            ['a', 'c', 'e'],
            ['b', 'd'],
        ]);
        expect(buckets.map((bucket) => bucket.length)).toEqual([3, 2]);
        expect(buckets.flat().slice().sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
        expect(new Set(buckets.flat()).size).toBe(5);
    });

    it('creates a shard run plan skipping empty shards', () => {
        const shardFiles = partitionVitestFilesIntoShards(['c', 'a', 'b', 'd', 'e'], 4);
        const plan = createVitestShardRunPlan({ shardFiles, shardCount: 4 });
        expect(plan.map((entry) => entry.shardSpec)).toEqual(['1/4', '2/4', '3/4', '4/4']);
        expect(plan.map((entry) => entry.files)).toEqual(shardFiles);
    });

    it('creates a plan only for the assigned absolute shard range', () => {
        const shardFiles = partitionVitestFilesIntoShards(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], 8);
        const plan = createVitestShardRunPlan({ shardFiles, shardCount: 8, startShard: 5, endShard: 8 });
        expect(plan.map((entry) => entry.shardSpec)).toEqual(['5/8', '6/8', '7/8', '8/8']);
    });

    // REPLACED 2026-08-09. The predecessor asserted `expect(cancels).toEqual(['3/3'])` — it
    // CERTIFIED the defect: one failing shard cancelled the shards still running and the plan
    // returned, so every shard after the first failure was silently skipped and a lane could
    // report green on a run that never executed most of its tests.
    it('runs every shard when one fails, and reports a truthful failing aggregate', async () => {
        const plan = [
            { shardIndex: 1, shardCount: 3, shardSpec: '1/3', files: ['a'] },
            { shardIndex: 2, shardCount: 3, shardSpec: '2/3', files: ['b'] },
            { shardIndex: 3, shardCount: 3, shardSpec: '3/3', files: ['c'] },
        ];

        const starts: string[] = [];
        const cancels: string[] = [];
        const deferred: Array<{ resolve: (value: any) => void }> = [];

        const startShard = (entry: any) => {
            starts.push(entry.shardSpec);
            let resolve!: (value: any) => void;
            const promise = new Promise((r) => {
                resolve = r;
            });
            deferred.push({ resolve });
            return {
                promise,
                cancel: async () => {
                    cancels.push(entry.shardSpec);
                },
            };
        };

        const runPromise = runVitestShardRunPlan({
            plan,
            concurrency: 2,
            startShard,
        });

        // Starts up to concurrency first, once the run has handed its setup turn back.
        await vi.waitFor(() => expect(starts).toEqual(['1/3', '2/3']));

        // Completing shard 1 should allow shard 3 to start.
        deferred[0]!.resolve({ ok: true, code: 0, signal: null });
        await new Promise((resolve) => {
            setTimeout(resolve, 0);
        });
        expect(starts).toEqual(['1/3', '2/3', '3/3']);

        // Shard 2 fails. Shard 3 must be left alone to finish and be graded.
        deferred[1]!.resolve({ ok: true, code: 1, signal: null });
        deferred[2]!.resolve({ ok: true, code: 0, signal: null });

        const result = await runPromise;
        expect(cancels).toEqual([]);
        expect(result.code).toBe(1);
        expect(result.outcomes.map((entry: any) => [entry.shardSpec, entry.outcome])).toEqual([
            ['1/3', 'passed'],
            ['2/3', 'failed'],
            ['3/3', 'passed'],
        ]);
    });

    it('stops the plan only when the operator interrupts it', async () => {
        const plan = [
            { shardIndex: 1, shardCount: 2, shardSpec: '1/2', files: ['a'] },
            { shardIndex: 2, shardCount: 2, shardSpec: '2/2', files: ['b'] },
        ];
        const cancels: string[] = [];
        const deferred: Array<{ resolve: (value: any) => void }> = [];
        const startShard = (entry: any) => {
            let resolve!: (value: any) => void;
            const promise = new Promise((r) => {
                resolve = r;
            });
            deferred.push({ resolve });
            return { promise, cancel: async () => { cancels.push(entry.shardSpec); } };
        };

        const runPromise = runVitestShardRunPlan({ plan, concurrency: 2, startShard });
        await vi.waitFor(() => expect(deferred).toHaveLength(2));
        deferred[0]!.resolve({ ok: true, code: null, signal: 'SIGINT' });
        deferred[1]!.resolve({ ok: true, code: 0, signal: null });

        const result = await runPromise;
        expect(result.code).toBe(130);
        expect(cancels).toEqual(['2/2']);
    });

    it('treats a failed shard as a failure to keep running, and only an operator interrupt as an abort', () => {
        expect(classifyVitestShardTermination({ code: 1, signal: null }).outcome).toBe('failed');
        // A crashed shard (SIGSEGV / SIGABRT / OOM-killer SIGKILL) is the failure mode sharding
        // exists to contain; it is this shard's failure, not a reason to skip the rest.
        expect(classifyVitestShardTermination({ code: null, signal: 'SIGSEGV' }).outcome).toBe('failed');
        expect(classifyVitestShardTermination({ code: null, signal: 'SIGKILL' }).outcome).toBe('failed');
        expect(classifyVitestShardTermination({ code: null, signal: null })).toEqual({
            outcome: 'failed',
            exitCode: 1,
            signal: null,
        });
        expect(classifyVitestShardTermination({ code: null, signal: 'SIGINT' })).toEqual({
            outcome: 'aborted',
            exitCode: 130,
            signal: 'SIGINT',
        });
        expect(classifyVitestShardTermination({ code: 0, signal: null }).outcome).toBe('passed');
    });

    it('exits non-zero and names every failing shard in the aggregate', () => {
        const summary = summarizeVitestShardOutcomes({
            shardCount: 4,
            outcomes: [
                { shardSpec: '1/4', outcome: 'passed', exitCode: 0, signal: null },
                { shardSpec: '2/4', outcome: 'failed', exitCode: 1, signal: null },
                { shardSpec: '3/4', outcome: 'passed', exitCode: 0, signal: null },
                { shardSpec: '4/4', outcome: 'failed', exitCode: 1, signal: null },
            ],
        });

        expect(summary.exitCode).toBe(1);
        expect(summary.passedCount).toBe(2);
        expect(summary.failedShards.map((entry: any) => entry.shardSpec)).toEqual(['2/4', '4/4']);
        expect(summary.lines.join('\n')).toContain('2 passed, 2 failed');
        expect(summary.lines.some((line: string) => line.includes('shard 2/4 FAILED'))).toBe(true);
        expect(summary.lines.some((line: string) => line.includes('shard 4/4 FAILED'))).toBe(true);
    });

    it('reports a clean sweep as green', () => {
        const summary = summarizeVitestShardOutcomes({
            shardCount: 2,
            outcomes: [
                { shardSpec: '1/2', outcome: 'passed', exitCode: 0, signal: null },
                { shardSpec: '2/2', outcome: 'passed', exitCode: 0, signal: null },
            ],
        });
        expect(summary.exitCode).toBe(0);
        expect(summary.failedShards).toEqual([]);
    });

    it('refuses to report a zero-file sharded run as green unless --passWithNoTests was asked for', () => {
        expect(shouldVitestShardRunProceedWithoutFiles({ fileCount: 0, passthroughArgs: ['sources/typo'] })).toBe(false);
        expect(shouldVitestShardRunProceedWithoutFiles({ fileCount: 0, passthroughArgs: ['--passWithNoTests'] })).toBe(true);
        expect(shouldVitestShardRunProceedWithoutFiles({ fileCount: 3, passthroughArgs: [] })).toBe(true);
    });
});
