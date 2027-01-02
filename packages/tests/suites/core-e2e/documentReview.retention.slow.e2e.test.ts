import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import { readReviewStartActionResultV1 } from '@happier-dev/protocol/actions/specs/executionRunCompletion';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { PROMPT_DOC_ARTIFACT_KIND_V2 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ReviewCommentListResponseV1Schema } from '@happier-dev/protocol/reviews/comments/actions';
import { openReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewGetResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { ReviewNativeNewRoundResultV1Schema } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';
import type { ReviewStartInput } from '@happier-dev/protocol/reviews/reviewStart';

import { createCredentialedAccountArtifactStore } from '../../../../apps/cli/src/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { createRunDirs } from '../../src/testkit/runDir';
import { createPlainSession } from '../../src/testkit/sessions';

const run = createRunDirs({ runLabel: 'core' });

it('reopens the first saved Document Review round after deleting the Document source Session', async () => {
    const testDir = run.testDir('saved-document-review-retention');
    const workspaceDir = join(testDir, 'workspace');
    await mkdir(workspaceDir, { recursive: true });
    const home = await startProjectDaemonFixture({
        testDir, dbProvider: 'pglite', personActionSurface: 'coreAction', daemonAuthentication: 'existing-terminal',
        serverEnv: {
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
        },
    });
    try {
        const account = await home.createAccount('saved-document-review-owner', { encryptionMode: 'plain' });
        const sessionId = await createPlainSession({
            baseUrl: home.server.baseUrl, token: account.auth.token, tag: 'document-source',
            metadata: { path: workspaceDir, flavor: 'claude' },
        });
        const finding = { id: 'document-clarity', title: 'Name the switch', severity: 'low',
            category: 'style', summary: 'Give the switch its exact name.' };
        const agent = await createIsolatedFakeClaudeControlShim({
            testDir: join(testDir, 'agent'), captureEnvironmentKeys: [], logFullStdin: false, scenario: 'review-json',
        });
        const machine = await home.enrollDaemon(account, {
            workspaceDir,
            env: { HAPPIER_CLAUDE_PATH: agent.executablePath, HAPPIER_E2E_FAKE_CLAUDE_REVIEW_FINDINGS: JSON.stringify([finding]) },
        });
        const { target: { machineId } } = machine;
        const target = { executionRunTargetMachineId: machineId,
            externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: workspaceDir } } } as const;
        const reviewers = [
            { kind: 'engine', engineId: 'claude', connectedServices: null },
        ] satisfies NonNullable<ReviewStartInput['reviewers']>;
        const header = { v: 1, kind: PROMPT_DOC_ARTIFACT_KIND_V2, title: 'Release notes' };
        const markdown = 'Edition one says the switch is manual.';
        const editionBody = JSON.stringify({ v: 1, markdown, createdAtMs: 1, updatedAtMs: 1 });
        const source = { sessionId, machineId, path: 'release-notes.md',
            sha: createHash('sha256').update(markdown).digest('hex') };
        const store = createCredentialedAccountArtifactStore(account.credentials, { serverIdentityId: home.serverId });
        const onHome = <T>(read: () => Promise<T>) => runWithServerHttpBaseUrl(home.server.baseUrl, read);
        const { artifactId, revision } = await onHome(() => store.create({ header, body: editionBody, source }));
        const subject = { kind: 'document', artifactId, bodyVersion: revision.bodyVersion };

        const { address, nextRound, currentEdition } = await account.withPersonActionClient(async execute => {
            const started = await execute('review.start', {
                target: { kind: 'detached' }, cwd: workspaceDir, reviewers, scope: 'document', subject,
                instructions: 'Review the clarity of the release notes.',
            }, target);
            if (!started.ok) throw new Error(`Document Review start refused: ${started.errorCode}`);
            const review = readReviewStartActionResultV1(started.result, { reviewers });
            if (review.kind !== 'native' || !review.reviewRound || review.runs.length !== 1 || review.failed.length > 0) {
                throw new Error('Document Review did not admit its Run and round');
            }
            const runId = review.runs[0]!.runId;
            expect(await execute('execution.run.wait', {
                runId, condition: 'terminal', timeoutSeconds: 30,
            }, target)).toMatchObject({ ok: true, result: { status: 'succeeded' } });

            const updated = await execute('artifact.update', { artifactId, header, expectedRevision: revision,
                body: JSON.stringify({ v: 1, markdown: 'Edition two says the switch is automatic.', createdAtMs: 1, updatedAtMs: 2 }) });
            if (!updated.ok) throw new Error(`Document update refused: ${updated.errorCode}`);
            const { revision: currentRevision } = ArtifactActionOutputSchemasV1['artifact.update'].parse(updated.result);
            const currentEdition = { kind: 'document', artifactId, bodyVersion: currentRevision.bodyVersion };
            const next = await execute('review.new_round', {
                runId, target: { kind: 'detached' }, continuedReviewId: review.reviewRound.reviewId, subject: currentEdition,
            }, target);
            if (!next.ok) throw new Error(`Document New round refused before source deletion: ${next.errorCode}`);
            const nextRound = ReviewNativeNewRoundResultV1Schema.parse(next.result);
            expect(nextRound.reviewRound).toEqual({ reviewId: review.reviewRound.reviewId, roundOrdinal: 2 });
            expect(await execute('execution.run.wait', {
                runId: nextRound.runId, condition: 'terminal', timeoutSeconds: 30,
            }, target)).toMatchObject({ ok: true, result: { status: 'succeeded' } });
            return { address: review.reviewRound, nextRound, currentEdition };
        });

        const readRetainedRound = () => account.withPersonActionClient(async execute => {
            const reopened = await execute('review.get', { ...address, includeContentArtifact: true });
            if (!reopened.ok) throw new Error(`Review reopen refused: ${reopened.errorCode}`);
            const { review, human, contentArtifact } = ReviewGetResponseV1Schema.parse(reopened.result);
            expect(human.roundOrdinal).toBe(address.roundOrdinal);
            expect(review).toMatchObject({ subjectKind: 'document', currentRoundOrdinal: 2 });
            const opened = await onHome(() => store.openAdmittedContent(contentArtifact));
            if (!opened) throw new Error('Reopened Review did not include its authorized content');
            const round = openReviewArtifactV1(opened).rounds.find(item => item.ordinal === address.roundOrdinal);
            expect(round).toMatchObject({ ordinal: 1, state: 'completed', subject });

            const listed = await execute('reviews.comments.list', address);
            if (!listed.ok) throw new Error(`Review findings refused: ${listed.errorCode}`);
            const { items } = ReviewCommentListResponseV1Schema.parse(listed.result);
            const findings = items.map(item => item.finding);
            expect(findings).toMatchObject([{ title: finding.title, summary: finding.summary }]);

            const edition = await execute('artifact.get', { artifactId, revision: { bodyVersion: subject.bodyVersion } });
            if (!edition.ok) throw new Error(`Document edition reopen refused: ${edition.errorCode}`);
            const { artifact } = ArtifactActionOutputSchemasV1['artifact.get'].parse(edition.result);
            expect(artifact).toMatchObject({ revision: { bodyVersion: subject.bodyVersion }, body: editionBody, provenance: { source } });
            return { round, human, findings };
        });

        const beforeDeletion = await readRetainedRound();
        const { executeReviewed } = await account.actionsFromEnrolledCli(machine);
        expect(await executeReviewed('session.delete', { sessionId })).toMatchObject({ ok: true, result: { success: true } });
        expect(await account.executeAsPerson('session.status.get', { sessionId })).toMatchObject({
            ok: false, errorCode: 'session_not_found',
        });
        expect(await readRetainedRound()).toEqual(beforeDeletion);

        await account.withPersonActionClient(async execute => {
            const continued = await execute('review.new_round', {
                runId: nextRound.runId, target: { kind: 'detached' }, continuedReviewId: address.reviewId, subject: currentEdition,
            }, target);
            if (!continued.ok) throw new Error(`Document New round refused after source deletion: ${continued.errorCode}`);
            const third = ReviewNativeNewRoundResultV1Schema.parse(continued.result);
            expect(third.reviewRound).toEqual({ reviewId: address.reviewId, roundOrdinal: 3 });
            expect(await execute('execution.run.wait', {
                runId: third.runId, condition: 'terminal', timeoutSeconds: 30,
            }, target)).toMatchObject({ ok: true, result: { status: 'succeeded' } });
        });
    } finally {
        await home.stop();
    }
});
