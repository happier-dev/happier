// @happier-test-preparation host-native

import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import { readReviewStartActionResultV1 } from '@happier-dev/protocol/actions/specs/executionRunCompletion';
import { ExecutionRunGetResponseSchema, ExecutionRunWaitResultSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { ReviewStartInput } from '@happier-dev/protocol/reviews/reviewStart';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents } from '../../src/testkit/fakeClaude';
import { createRunDirs } from '../../src/testkit/runDir';
import { execGit, initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';

const run = createRunDirs({ runLabel: 'core' });

it('answers a detached Review question on its native Agent and rejects an answer after cancellation', async () => {
    const testDir = run.testDir('detached-review-question');
    const workspaceDir = join(testDir, 'workspace');
    await initGitRepo({ repoDir: workspaceDir });
    await writeFile(join(workspaceDir, 'README.md'), 'Review fixture baseline\n');
    execGit(workspaceDir, ['add', 'README.md']);
    execGit(workspaceDir, ['commit', '-m', 'Create the Review baseline']);
    await writeFile(join(workspaceDir, 'README.md'), 'Review fixture edit\n');

    const home = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite',
        daemonAuthentication: 'existing-terminal', personActionSurface: 'coreAction' });
    try {
        const account = await home.createAccount('detached-review-question-owner');
        const native = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'native'),
            captureEnvironmentKeys: [], logFullStdin: false, scenario: 'review-json' });
        const { target: { machineId } } = await home.enrollDaemon(account, {
            workspaceDir, env: { HAPPIER_CLAUDE_PATH: native.executablePath },
        });
        const target = { executionRunTargetMachineId: machineId,
            externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: workspaceDir } } } as const;
        const reviewers = [
            { kind: 'engine', engineId: 'claude', connectedServices: null },
        ] satisfies NonNullable<ReviewStartInput['reviewers']>;

        await account.withPersonActionClient(async execute => {
            async function startQuestionReview() {
                const started = await execute('review.start', {
                    target: { kind: 'detached' }, reviewers, instructions: 'Review fixture question: choose a path before reporting a finding.',
                    scope: 'repository', cwd: workspaceDir, reviewCommentAuthorIntent: 'open',
                }, target);
                if (!started.ok) throw new Error(`Detached Review Start refused (${started.errorCode})`);
                const review = readReviewStartActionResultV1(started.result, { reviewers });
                if (review.kind !== 'native' || review.runs.length !== 1 || review.failed.length > 0) {
                    throw new Error('Review did not admit its native Run');
                }
                const { runId } = review.runs[0]!;
                const attention = await execute('execution.run.wait', {
                    runId, condition: 'needs_attention', timeoutSeconds: 30,
                }, target);
                if (!attention.ok) throw new Error(`Detached Review Wait refused (${attention.errorCode})`);
                const pending = ExecutionRunWaitResultSchema.parse(attention.result);
                if (!pending.ok || !('disposition' in pending) || pending.disposition !== 'needs_attention') {
                    throw new Error('Native Claude question did not reach the Review Run');
                }
                expect(pending.result.run).toMatchObject({ runId, attention: { kind: 'user_action_required' } });
                const requests = pending.result.run.attention?.requestIds;
                expect(requests).toHaveLength(1);
                return { runId, requestId: requests![0]!, answers: { path: ['choice-1'] } };
            }

            const answer = await startQuestionReview();
            expect(await execute('execution.run.permission.respond', answer, target)).toMatchObject({ ok: true, result: { ok: true } });
            expect(await execute('execution.run.wait', { runId: answer.runId, condition: 'terminal', timeoutSeconds: 30 }, target))
                .toMatchObject({ ok: true, result: { status: 'succeeded', result: { run: { runId: answer.runId } } } });
            const settled = await execute('execution.run.get', { runId: answer.runId, includeStructured: true }, target);
            if (!settled.ok) throw new Error(`Detached Review Get refused (${settled.errorCode})`);
            expect(ExecutionRunGetResponseSchema.parse(settled.result).structuredMeta).toMatchObject({
                kind: 'review_findings.v2', payload: { findings: [expect.objectContaining({ filePath: 'README.md' })] },
            });

            const retiredAnswer = await startQuestionReview();
            expect(await execute('execution.run.stop', { runId: retiredAnswer.runId }, target)).toMatchObject({ ok: true });
            expect(await execute('execution.run.wait', { runId: retiredAnswer.runId, condition: 'terminal', timeoutSeconds: 30 }, target))
                .toMatchObject({ ok: true, result: { status: 'cancelled' } });
            expect(await execute('execution.run.permission.respond', retiredAnswer, target))
                .toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed' });
            expect((await readFakeClaudeLogEvents(native.logPath)).filter(event => event.type === 'work_loop_question_answer' && event.accepted))
                .toHaveLength(1);
        });
    } finally {
        await home.stop();
    }
});
