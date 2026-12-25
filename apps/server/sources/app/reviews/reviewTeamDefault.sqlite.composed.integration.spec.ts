import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { resolveReviewProjectSourceV1 } from '../../../../../packages/protocol/src/actions/executor/review/rounds';
import { createReviewRecordPortV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { kvRoutes } from '@/app/api/routes/kv/kvRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { createAcknowledgedAccountArtifactTransport, createCredentialedAccountArtifactStore } from '../../../../cli/src/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '../../../../cli/src/api/client/serverHttpBaseUrl';
import { createCliReviewCommentActionExecutorFromCredentials } from '../../../../cli/src/agent/reviews/comments/executor';
import { createAccountServerActionDeps } from '../../../../cli/src/api/accountServerActionDeps';
import { createCliActionDeps } from '../../../../cli/src/session/actions/createCliActionDeps';
import { projectSourceRoutes } from '@/app/api/routes/projects/projectSourceRoutes';
import { registerReviewCommentRoutes } from './comments/routes';

describe('a Review that a Team policy shares on an encrypted Account', () => {
    let harness: LightSqliteHarness;
    let app: ReturnType<typeof createAuthenticatedTestApp>;
    let origin: string;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-review-team-default-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_TEAMS__ENABLED: '1' } });
        app = createAuthenticatedTestApp({ authentication: 'real' });
        for (const register of [artifactsRoutes, registerAccountEncryptionRoutes, featuresRoutes, kvRoutes, projectSourceRoutes, registerReviewCommentRoutes]) register(app);
        origin = await app.listen({ host: '127.0.0.1', port: 0 });
    }, 180_000);
    afterAll(async () => { await app?.close(); await harness?.close(); });

    const person = async () => {
        const account = await createRotatedE2eeAccount();
        const token = await auth.createToken(account.accountId, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const credentials = { token, encryption: { type: 'dataKey' as const, publicKey: account.retiredContent.publicKey,
            machineKey: account.retiredContent.secretKey, contentRoot: account.rotatedRoot } };
        // Every call opens a new store, as a device does that has nothing in memory.
        return { accountId: account.accountId, credentials, records: () => createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(createCredentialedAccountArtifactStore(credentials))),
            comments: () => createCliReviewCommentActionExecutorFromCredentials({ credentials }) };
    };

    it.each((['team_default', 'team_required'] as const).flatMap(policy => (['team', 'person'] as const).map(projectOwner => ({ policy, projectOwner }))))(
        'opens for a second member with a new store ($policy, Project of a $projectOwner)', async ({ policy, projectOwner }) => {
            const [author, member, outsider, lead] = [await person(), await person(), await person(), await person()];
            const team = await db.team.create({ data: { name: 'Reviewers', reviewCreationPolicy: policy, externalSharingPolicy: 'disabled' } });
            await db.teamMembership.createMany({ data: [{ teamId: team.id, accountId: lead.accountId, role: 'owner' }, { teamId: team.id, accountId: author.accountId, role: projectOwner === 'team' ? 'member' : 'admin' },
                { teamId: team.id, accountId: member.accountId, role: 'member' }] });
            const principal = { kind: 'team' as const, teamId: team.id };
            const serverId = await getOrCreateServerIdentityId();
            const { id: machineId } = await db.machine.create({ data: { id: randomUUID(), accountId: author.accountId, metadata: '{}', installationId: randomUUID() } });
            const depsOf = ({ credentials }: typeof author) => {
                const home = { token: credentials.token, credentials, serverId, serverIdentityId: serverId, serverHttpBaseUrl: origin };
                return { ...createAccountServerActionDeps(home), ...createCliActionDeps({ ...home, sessionId: 'cli-global', mode: 'e2ee', ctx: null }) };
            };
            const deps = depsOf(author);
            const context = { surface: 'cli' as const, authority: 'present_user' as const, bypassApprovals: true, serverId, serverIdentityId: serverId };
            await runWithServerHttpBaseUrl(origin, async () => {
                // The person's own press on the Project: with a Team as its owner, or as somebody's own Project shared with a Team.
                // Somebody else made the Team's Project, so nothing on the author's side knows its Team beforehand.
                const created = await createActionExecutor(depsOf(projectOwner === 'team' ? lead : author)).execute('projects.sources.create', { serverId, requestKey: randomUUID(), name: 'App',
                    ...(projectOwner === 'team' ? { owner: principal, audience: [] } : { audience: [{ principal, level: 'view' }] }) }, context);
                if (!created.ok) throw new Error(JSON.stringify(created));
                const { source } = created.result as { source: { id: string; revision: number } };
                // What review.start does: it finds the folder's Project, then starts the record. Only the list of folders is supplied here.
                const project = await resolveReviewProjectSourceV1({ ...deps, projectWorkspaceRefs: async () => ({ workspaceRefs: [{ id: randomUUID(), serverId, machineId,
                    rootPath: harness.baseDir, createdAtMs: 1, source: { sourceId: source.id, revision: source.revision } }] }) } as never,
                    { ...context, executionRunTargetMachineId: machineId }, undefined, serverId, harness.baseDir, async () => { throw new Error('No child Action is needed'); });
                expect(project).toMatchObject({ projectSourceId: source.id });
                const reviewId = randomUUID();
                await deps.reviewRecords!(context).start({ reviewId, ...project, title: 'Check the login', subjectKind: 'repository', sourceKind: 'direct',
                    reviewerIds: [], initialState: 'completed', startedAt: Date.now() });
                await author.comments()('reviews.comments.create', { reviewId, anchor: { kind: 'file', filePath: 'login.ts' },
                    snapshot: { kind: 'none', capturedAt: 1 }, body: 'The password is logged', authorIntent: 'open', clientMutationId: randomUUID() });
                expect(await db.artifactGrant.findMany({ where: { artifactId: reviewId } })).toMatchObject([{ teamId: team.id, requiredByTeamPolicy: policy === 'team_required' }]);

                const expectOpen = async (who: typeof member) => {
                    expect(await who.records().read(reviewId)).toMatchObject({ title: 'Check the login', rounds: [{ ordinal: 1, state: 'completed' }] });
                    expect(await who.comments()('reviews.comments.list', { reviewId })).toMatchObject({ items: [{ body: 'The password is logged' }] });
                };
                // Before the author's device looks at the Review again.
                await expectOpen(member);
                await expectOpen(author);
                expect(await outsider.records().read(reviewId)).toBeNull();

                // Somebody who joins later reads it once the author's device has looked at it again.
                const later = await person();
                await db.teamMembership.create({ data: { teamId: team.id, accountId: later.accountId, role: 'member' } });
                await author.records().read(reviewId);
                await expectOpen(later);
            });
        }, 120_000);
});
