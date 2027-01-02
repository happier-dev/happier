
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import { REVIEW_HUMAN_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIdsReviewHumanV1';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { readReviewStartActionResultV1 } from '@happier-dev/protocol/actions/specs/executionRunCompletion';
import { locateDocPassageV1 } from '@happier-dev/protocol/artifacts/artifactPassageV1';
import { ReviewCommentListResponseV1Schema } from '@happier-dev/protocol/reviews/comments/actions';
import { PROMPT_DOC_ARTIFACT_KIND_V2 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { openReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewGetResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { ReviewNativeNewRoundResultV1Schema } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';
import { WorkflowRunStartResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { ExecutionRunGetResponseSchema, ExecutionRunWaitResultSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { ReviewStartInput } from '@happier-dev/protocol/reviews/reviewStart';

import { createCredentialedAccountArtifactStore } from '../../../../apps/cli/src/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents } from '../../src/testkit/fakeClaude';
import { createRunDirs } from '../../src/testkit/runDir';
import { execGit, initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';

const run = createRunDirs({ runLabel: 'core' });

it('reopens an anchored sentence when a mixed roster chooses a different saved Document edition', async () => {
    const testDir = run.testDir('saved-document-review-rosters');
    const workspaceDir = join(testDir, 'workspace');
    await mkdir(workspaceDir, { recursive: true });
    const home = await startProjectDaemonFixture({ testDir, dbProvider: 'pglite', personActionSurface: 'coreAction' });
    try {
        const account = await home.createAccount('saved-document-reviewer');
        const accountId = readAccountIdFromToken(account.credentials.token);
        if (!accountId) throw new Error('Review requester Account unavailable');
        const editionText = 'Edition one says the switch is manual.';
        const chosenText = 'Edition two says the switch is automatic.';
        const latestText = 'Edition three says the switch is scheduled.';
        const agent = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'agent'),
            captureEnvironmentKeys: [], captureStartupInstructions: true, logFullStdin: true, scenario: 'review-json' });
        const { target: { machineId } } = await home.enrollDaemon(account, {
            workspaceDir, env: {
                HAPPIER_CLAUDE_PATH: agent.executablePath,
                HAPPIER_E2E_FAKE_CLAUDE_REVIEW_ONLY_QUOTED_FINDINGS: '1',
                HAPPIER_E2E_FAKE_CLAUDE_REVIEW_FINDINGS: JSON.stringify([{ id: 'precise', title: 'State the switch behavior',
                    severity: 'low', category: 'style', summary: 'The reader may miss how this starts.', evidence: chosenText }]),
            },
        });
        const target = { executionRunTargetMachineId: machineId,
            externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: workspaceDir } } } as const;
        const header = { v: 1, kind: PROMPT_DOC_ARTIFACT_KIND_V2, title: 'Release notes' };
        const person = { kind: 'person', principal: { kind: 'account', accountId }, required: true } as const;
        const rosters: ReviewStartInput['reviewers'][] = [
            [person, { kind: 'engine', engineId: 'claude', connectedServices: null }],
            [person],
        ];

        const { subject, chosenSubject, uncheckedRevision } = await account.withPersonActionClient(async execute => {
            const created = await execute('artifact.create', { header,
                body: JSON.stringify({ v: 1, markdown: editionText, createdAtMs: 1, updatedAtMs: 1 }) });
            if (!created.ok) throw new Error(`Document creation refused: ${created.errorCode}`);
            const { artifactId, revision } = ArtifactActionOutputSchemasV1['artifact.create'].parse(created.result);
            const updated = await execute('artifact.update', { artifactId, header, expectedRevision: revision,
                body: JSON.stringify({ v: 1, markdown: chosenText, createdAtMs: 1, updatedAtMs: 2 }) });
            if (!updated.ok) throw new Error(`Document update refused: ${updated.errorCode}`);
            const chosen = ArtifactActionOutputSchemasV1['artifact.update'].parse(updated.result).revision;
            const latest = await execute('artifact.update', { artifactId, header, expectedRevision: chosen,
                body: JSON.stringify({ v: 1, markdown: latestText, createdAtMs: 1, updatedAtMs: 3 }) });
            if (!latest.ok) throw new Error(`Document update refused: ${latest.errorCode}`);
            return { subject: { kind: 'document' as const, artifactId, bodyVersion: revision.bodyVersion },
                chosenSubject: { kind: 'document' as const, artifactId, bodyVersion: chosen.bodyVersion },
                uncheckedRevision: ArtifactActionOutputSchemasV1['artifact.update'].parse(latest.result).revision };
        });
        const store = createCredentialedAccountArtifactStore(account.credentials, { serverIdentityId: home.serverId });
        for (const reviewers of rosters) {
            const { reviewRound, workflowRunId } = await account.withPersonActionClient(async execute => {
                const started = await execute('review.start', {
                    target: { kind: 'detached' }, cwd: workspaceDir, reviewers, scope: 'document', subject,
                    instructions: 'Review the clarity of the release notes.',
                }, target);
                if (!started.ok) throw new Error(`Document Review start refused: ${started.errorCode}`);
                const receipt = readReviewStartActionResultV1(started.result, { reviewers });
                if (receipt.kind === 'outcome_unknown' || !receipt.reviewRound) throw new Error('Review round address missing');
                if (receipt.kind === 'workflow') {
                    expect(await execute('workflow.run.wait', { runId: receipt.workflow.runId, conditions: ['terminal'] }, target))
                        .toMatchObject({ ok: true, result: { observation: 'terminal', run: { state: 'succeeded' } } });
                } else {
                    expect(receipt.runs).toHaveLength(reviewers.length - 1);
                    for (const { runId } of receipt.runs) {
                        expect(await execute('execution.run.wait', { runId, condition: 'terminal', timeoutSeconds: 30 }, target))
                            .toMatchObject({ ok: true, result: { status: 'succeeded' } });
                    }
                }
                return { reviewRound: receipt.reviewRound, workflowRunId: receipt.kind === 'workflow' ? receipt.workflow.runId : undefined };
            });
            await account.withPersonActionClient(async execute => {
                async function reopen() {
                    const response = await execute('review.get', { reviewId: reviewRound.reviewId, includeContentArtifact: true });
                    if (!response.ok) throw new Error(`Review reopen refused: ${response.errorCode}`);
                    return ReviewGetResponseV1Schema.parse(response.result);
                }
                const { review, contentArtifact, human } = await reopen();
                expect(review).toMatchObject({ subjectKind: 'document', currentRoundOrdinal: reviewRound.roundOrdinal });
                expect(human.requests).toMatchObject([{ principal: person.principal, required: true, needsAccess: false }]);
                const opened = await runWithServerHttpBaseUrl(home.server.baseUrl, () => store.openAdmittedContent(contentArtifact));
                if (!opened) throw new Error('Reopened Review did not include its authorized content');
                const round = openReviewArtifactV1(opened).rounds.find(row => row.ordinal === reviewRound.roundOrdinal);
                expect(round).toMatchObject({ state: 'completed', subject });
                if (!round?.subject) throw new Error('Saved Review does not identify its edition');
                const edition = await execute('artifact.get', {
                    artifactId: round.subject.artifactId, revision: { bodyVersion: round.subject.bodyVersion },
                });
                if (!edition.ok) throw new Error(`Selected edition refused: ${edition.errorCode}`);
                const { artifact } = ArtifactActionOutputSchemasV1['artifact.get'].parse(edition.result);
                expect(artifact?.body).toContain(editionText);
                expect(artifact?.body).not.toContain(latestText);
                expect(await execute(REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict, { ...reviewRound, verdict: 'approve' }))
                    .toMatchObject({ ok: true });
                expect((await reopen()).human.verdicts).toMatchObject([{ accountId, roundOrdinal: reviewRound.roundOrdinal, verdict: 'approve' }]);
                if (workflowRunId) {
                    const next = await execute('review.new_round', {
                        runId: workflowRunId, continuedReviewId: reviewRound.reviewId, subject: chosenSubject,
                    }, { externalActionTarget: { kind: 'machine', machineId } });
                    if (!next.ok) throw new Error(`Document Workflow New round refused: ${next.errorCode} ${next.error} ${JSON.stringify(next.failureCause)}`);
                    const { run: { id: runId } } = WorkflowRunStartResultV1Schema.parse(next.result);
                    expect(await execute('workflow.run.wait', { runId, conditions: ['terminal'] }, target))
                        .toMatchObject({ ok: true, result: { observation: 'terminal', run: { state: 'succeeded' } } });
                    const reopened = await reopen();
                    const opened = await runWithServerHttpBaseUrl(home.server.baseUrl,
                        () => store.openAdmittedContent(reopened.contentArtifact));
                    if (!opened) throw new Error('Reopened Review did not include its authorized content');
                    const rounds = openReviewArtifactV1(opened).rounds;
                    expect(rounds).toMatchObject([
                        { ordinal: 1, state: 'completed', subject },
                        { ordinal: 2, state: 'completed', subject: chosenSubject },
                    ]);
                    expect(rounds.some(round => round.subject?.bodyVersion === uncheckedRevision.bodyVersion)).toBe(false);
                    const listed = await execute('reviews.comments.list', { reviewId: reviewRound.reviewId, roundOrdinal: 2 });
                    if (!listed.ok) throw new Error(`Workflow Document findings reopen refused: ${listed.errorCode}`);
                    const chosen = await execute('artifact.get', { artifactId: chosenSubject.artifactId,
                        revision: { bodyVersion: chosenSubject.bodyVersion } });
                    if (!chosen.ok) throw new Error(`Selected edition reopen refused: ${chosen.errorCode}`);
                    const chosenArtifact = ArtifactActionOutputSchemasV1['artifact.get'].parse(chosen.result).artifact;
                    if (!chosenArtifact) throw new Error('Selected edition is absent');
                    expect(chosenArtifact.revision.bodyVersion).toBe(chosenSubject.bodyVersion);
                    const findings = ReviewCommentListResponseV1Schema.parse(listed.result);
                    const anchor = findings.items.find(comment => comment.finding?.id === 'precise')?.anchor;
                    expect(anchor).toMatchObject({ kind: 'doc_passage', passage: {
                        ref: { kind: 'doc', artifactId: chosenSubject.artifactId, serverId: home.serverId },
                        revision: chosenArtifact.revision, quote: chosenText,
                    } });
                    if (anchor?.kind !== 'doc_passage') throw new Error('Review did not retain the selected edition’s sentence');
                    expect(locateDocPassageV1({ target: anchor.passage, revision: uncheckedRevision, source: latestText }))
                        .toEqual({ state: 'detached' });
                }
            });
        }
        const prompts = JSON.stringify(await readFakeClaudeLogEvents(agent.logPath));
        expect(prompts).toContain(editionText);
        const chosenPrompt = (await readFakeClaudeLogEvents(agent.logPath))
            .find(event => event.type === 'sdk_stdin' && String(event.userText).includes(chosenText));
        expect(chosenPrompt).toBeDefined();
        expect(String(chosenPrompt?.userText)).not.toContain(editionText);
        expect(prompts).not.toContain(latestText);
        expect(prompts).not.toContain('Captured comparison:');
    } finally {
        await home.stop();
    }
});

it('answers a detached Review question on its native Agent and rejects an answer after cancellation', async () => {
    const testDir = run.testDir('detached-review-question');
    const workspaceDir = join(testDir, 'workspace');
    await initGitRepo({ repoDir: workspaceDir });
    await writeFile(join(workspaceDir, 'README.md'), 'Review fixture baseline\n');
    execGit(workspaceDir, ['add', 'README.md']);
    execGit(workspaceDir, ['commit', '-m', 'Create the Review baseline']);
    await writeFile(join(workspaceDir, 'README.md'), 'Review fixture edit\n');

    const home = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite',
        personActionSurface: 'coreAction' });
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

it('starts and reopens a Review of the selected saved Document edition', async () => {
    const testDir = run.testDir('saved-document-review');
    const workspaceDir = join(testDir, 'workspace');
    await mkdir(workspaceDir, { recursive: true });
    const home = await startProjectDaemonFixture({ testDir, dbProvider: 'pglite', personActionSurface: 'coreAction' });
    try {
        const account = await home.createAccount('saved-document-review-owner');
        const editionText = 'Edition one says the switch is manual.';
        const implicitText = 'Edition two says the switch is manual only in winter.';
        const chosenText = 'Edition three says the switch is automatic.';
        const latestText = 'Edition four says the switch is scheduled.';
        const agent = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'agent'),
            captureEnvironmentKeys: [], captureStartupInstructions: true, logFullStdin: true, scenario: 'review-json' });
        const { target: { machineId } } = await home.enrollDaemon(account, {
            workspaceDir, env: {
                HAPPIER_CLAUDE_PATH: agent.executablePath,
                HAPPIER_E2E_FAKE_CLAUDE_REVIEW_ONLY_QUOTED_FINDINGS: '1',
                HAPPIER_E2E_FAKE_CLAUDE_REVIEW_FINDINGS: JSON.stringify([{ id: 'precise', title: 'State the switch behavior',
                    severity: 'low', category: 'style', summary: 'The reader may miss how this starts.', evidence: chosenText }]),
            },
        });
        const target = { executionRunTargetMachineId: machineId,
            externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: workspaceDir } } } as const;
        const reviewers = [
            { kind: 'engine', engineId: 'claude', connectedServices: null },
        ] satisfies NonNullable<ReviewStartInput['reviewers']>;
        const header = { v: 1, kind: PROMPT_DOC_ARTIFACT_KIND_V2, title: 'Release notes' };
        const initial = await account.withPersonActionClient(async execute => {
            const created = await execute('artifact.create', { header,
                body: JSON.stringify({ v: 1, markdown: editionText, createdAtMs: 1, updatedAtMs: 1 }) });
            if (!created.ok) throw new Error(`Document creation refused: ${created.errorCode}`);
            const { artifactId, revision } = ArtifactActionOutputSchemasV1['artifact.create'].parse(created.result);
            const subject = { kind: 'document', artifactId, bodyVersion: revision.bodyVersion };
            const started = await execute('review.start', {
                target: { kind: 'detached' }, cwd: workspaceDir, reviewers, scope: 'document', subject,
                instructions: 'Review the clarity of the release notes.',
            }, target);
            if (!started.ok) throw new Error(`Document Review start refused: ${started.errorCode}`);
            const review = readReviewStartActionResultV1(started.result, { reviewers });
            if (review.kind !== 'native' || review.runs.length !== 1 || review.failed.length > 0) {
                throw new Error('Document Review did not admit its Run');
            }
            expect(await execute('execution.run.wait', {
                runId: review.runs[0]!.runId, condition: 'terminal', timeoutSeconds: 30,
            }, target)).toMatchObject({ ok: true, result: { status: 'succeeded' } });
            expect(review.reviewRound?.roundOrdinal).toBe(1);
            if (!review.reviewRound) throw new Error('Review round address missing');
            const startedWithEdition = async () => (await readFakeClaudeLogEvents(agent.logPath))
                .filter(event => event.type === 'sdk_stdin' && String(event.userText).includes(editionText));
            expect(await startedWithEdition()).toHaveLength(1);
            return { artifactId, revision, review, reviewRound: review.reviewRound, subject, startedWithEdition };
        });
        const reviewId = await account.withPersonActionClient(async execute => {
            const { artifactId, revision, review, reviewRound, subject, startedWithEdition } = initial;
            const result = await execute('review.get', { reviewId: reviewRound.reviewId, includeContentArtifact: true });
            if (!result.ok) throw new Error(`First Review reopen refused: ${result.errorCode} ${JSON.stringify(result.failureCause)}`);
            const { review: reopened, contentArtifact } = ReviewGetResponseV1Schema.parse(result.result);
            expect(reopened).toMatchObject({ subjectKind: 'document', currentRoundOrdinal: 1 });
            const store = createCredentialedAccountArtifactStore(account.credentials, { serverIdentityId: home.serverId });
            const opened = await runWithServerHttpBaseUrl(home.server.baseUrl, () => store.openAdmittedContent(contentArtifact));
            if (!opened) throw new Error('First Review did not reopen its authorized content');
            expect(openReviewArtifactV1(opened).rounds).toMatchObject([{ ordinal: 1, state: 'completed', subject }]);
            const updated = await execute('artifact.update', { artifactId, header, expectedRevision: revision,
                body: JSON.stringify({ v: 1, markdown: implicitText, createdAtMs: 1, updatedAtMs: 2 }) });
            if (!updated.ok) throw new Error(`Document update refused: ${updated.errorCode}`);
            const implicitRevision = ArtifactActionOutputSchemasV1['artifact.update'].parse(updated.result).revision;
            const implicitSubject = { kind: 'document', artifactId, bodyVersion: implicitRevision.bodyVersion };
            const repeated = await execute('review.new_round', { target: { kind: 'detached' }, runId: review.runs[0]!.runId,
                continuedReviewId: reviewRound.reviewId }, target);
            if (!repeated.ok) throw new Error(`Document New round refused: ${repeated.errorCode} ${JSON.stringify(repeated.failureCause)}`);
            const next = ReviewNativeNewRoundResultV1Schema.parse(repeated.result);
            expect(next.reviewRound).toEqual({ reviewId: reviewRound.reviewId, roundOrdinal: 2 });
            expect(await execute('execution.run.wait', {
                runId: next.runId, condition: 'terminal', timeoutSeconds: 30,
            }, target)).toMatchObject({ ok: true, result: { status: 'succeeded' } });
            expect(await startedWithEdition()).toHaveLength(1);
            const chosenOperand = JSON.stringify({ title: header.title, markdown: chosenText });
            const editionOperand = JSON.stringify({ title: header.title, markdown: editionText });
            const readPrompts = async () => (await readFakeClaudeLogEvents(agent.logPath))
                .filter(event => event.type === 'sdk_stdin')
                .map(event => String(event.userText));
            const repeatedPrompts = await readPrompts();
            expect(repeatedPrompts.some(prompt => prompt.includes(JSON.stringify({ title: header.title, markdown: implicitText })))).toBe(true);
            const selectedEdition = await execute('artifact.update', { artifactId, header, expectedRevision: implicitRevision,
                body: JSON.stringify({ v: 1, markdown: chosenText, createdAtMs: 1, updatedAtMs: 3 }) });
            if (!selectedEdition.ok) throw new Error(`Document update refused: ${selectedEdition.errorCode}`);
            const chosenRevision = ArtifactActionOutputSchemasV1['artifact.update'].parse(selectedEdition.result).revision;
            const latest = await execute('artifact.update', { artifactId, header, expectedRevision: chosenRevision,
                body: JSON.stringify({ v: 1, markdown: latestText, createdAtMs: 1, updatedAtMs: 4 }) });
            if (!latest.ok) throw new Error(`Document update refused: ${latest.errorCode}`);
            const uncheckedRevision = ArtifactActionOutputSchemasV1['artifact.update'].parse(latest.result).revision;
            const chosenSubject = { kind: 'document', artifactId, bodyVersion: chosenRevision.bodyVersion };
            const selected = await execute('review.new_round', { target: { kind: 'detached' }, runId: next.runId,
                continuedReviewId: reviewRound.reviewId, subject: chosenSubject }, target);
            if (!selected.ok) throw new Error(`Document selected New round refused: ${selected.errorCode}`);
            const selectedRound = ReviewNativeNewRoundResultV1Schema.parse(selected.result);
            expect(selectedRound.reviewRound).toEqual({ reviewId: reviewRound.reviewId, roundOrdinal: 3 });
            expect(await execute('execution.run.wait', {
                runId: selectedRound.runId, condition: 'terminal', timeoutSeconds: 30,
            }, target)).toMatchObject({ ok: true, result: { status: 'succeeded' } });
            const prompts = await readPrompts();
            const chosenPrompt = prompts.find(prompt => prompt.includes(chosenOperand));
            expect(chosenPrompt).toBeDefined();
            expect(chosenPrompt).not.toContain(editionOperand);
            expect(prompts.some(prompt => prompt.includes(latestText))).toBe(false);
            return { reviewId: reviewRound.reviewId, subject, implicitSubject, chosenSubject, uncheckedRevision };
        });
        await account.withPersonActionClient(async execute => {
            const reopened = await execute('review.get', { reviewId: reviewId.reviewId, includeContentArtifact: true });
            if (!reopened.ok) throw new Error(`Review reopen refused: ${reopened.errorCode}`);
            const { review, contentArtifact } = ReviewGetResponseV1Schema.parse(reopened.result);
            expect(review).toMatchObject({ subjectKind: 'document', currentRoundOrdinal: 3 });
            const store = createCredentialedAccountArtifactStore(account.credentials, { serverIdentityId: home.serverId });
            const opened = await runWithServerHttpBaseUrl(home.server.baseUrl, () => store.openAdmittedContent(contentArtifact));
            if (!opened) throw new Error('Reopened Review did not include its authorized content');
            const rounds = openReviewArtifactV1(opened).rounds;
            expect(rounds).toMatchObject([
                { ordinal: 1, state: 'completed', subject: reviewId.subject },
                { ordinal: 2, state: 'completed', subject: reviewId.implicitSubject },
                { ordinal: 3, state: 'completed', subject: reviewId.chosenSubject },
            ]);
            expect(rounds.some(round => round.subject?.bodyVersion === reviewId.uncheckedRevision.bodyVersion)).toBe(false);

            const listed = await execute('reviews.comments.list', { reviewId: reviewId.reviewId, roundOrdinal: 3 });
            if (!listed.ok) throw new Error(`Document findings reopen refused: ${listed.errorCode}`);
            const chosen = await execute('artifact.get', { artifactId: reviewId.chosenSubject.artifactId,
                revision: { bodyVersion: reviewId.chosenSubject.bodyVersion } });
            if (!chosen.ok) throw new Error(`Selected edition reopen refused: ${chosen.errorCode}`);
            const chosenArtifact = ArtifactActionOutputSchemasV1['artifact.get'].parse(chosen.result).artifact;
            if (!chosenArtifact) throw new Error('Selected edition is absent');
            expect(chosenArtifact.revision.bodyVersion).toBe(reviewId.chosenSubject.bodyVersion);
            const findings = ReviewCommentListResponseV1Schema.parse(listed.result);
            const anchor = findings.items.find(comment => comment.anchor.kind === 'doc_passage')?.anchor;
            expect(anchor).toMatchObject({ kind: 'doc_passage', passage: {
                ref: { kind: 'doc', artifactId: reviewId.chosenSubject.artifactId, serverId: home.serverId },
                revision: chosenArtifact.revision, quote: chosenText,
            } });
            if (anchor?.kind !== 'doc_passage') throw new Error('Review did not retain the selected edition’s sentence');
            expect(locateDocPassageV1({ target: anchor.passage, revision: chosenArtifact.revision, source: chosenText }))
                .toEqual({ state: 'exact', range: anchor.passage.range });
            expect(locateDocPassageV1({ target: anchor.passage, revision: reviewId.uncheckedRevision, source: latestText }))
                .toEqual({ state: 'detached' });
        });
    } finally {
        await home.stop();
    }
});
