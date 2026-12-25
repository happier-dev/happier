import { randomUUID } from 'node:crypto';
import * as privacyKit from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthTokenAuthenticationEvidenceV1 } from '@happier-dev/protocol/auth/authToken';
import { deriveArtifactStoredKindV1, encodeArtifactKindV1, REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1 } from '@happier-dev/protocol/plugins/data/collectionSharingV1';
import { REPORT_SNAPSHOT_RENDER_PATH_V1 } from '@happier-dev/protocol/reports/reportRenderV1';
import { REPORT_SNAPSHOT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reports/reportSnapshotV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { DISCUSSION_SECOND_OPINION_PREVIEW_HTTP_PATH_V1 } from '@happier-dev/protocol/discussions/secondOpinion';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { registerHostedDataViewRoutes } from '@/app/api/routes/automations/registerHostedDataViewRoutes';
import { registerDiscussionRoutes } from '@/app/api/routes/discussions/registerDiscussionRoutes';
import { collectionSharingRoutes } from '@/app/api/routes/plugins/data/collectionSharingRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerHostedDataViewInvalidationRoute } from '@/app/dataViews/hostedDataViewInvalidationRoute';
import { materializePluginCollectionContractsFromManifestTx } from '@/app/plugins/data/collections/contracts';
import { admitCollectionRowsInTx, collectionAccessFactsSelect } from '@/app/plugins/data/collections/sharingStorage';
import { registerReportRoutes } from '@/app/reports/registerReportRoutes';
import { createReviewCommentOperations } from '@/app/reviews/comments/operations';
import { registerReviewCommentRoutes } from '@/app/reviews/comments/routes';
import { createSqlReviewCommentStore } from '@/app/reviews/comments/store';
import { registerReviewReadRoutes } from '@/app/reviews/readRoutes';
import { listReviewsInTx } from '@/app/reviews/reviewListService';
import { registerReviewHumanRoutes } from '@/app/reviews/reviewHumanRoutes';
import { db } from '@/storage/db';
import { createDbMaintenanceClient, onDbClientQuery } from '@/storage/prisma';
import { inTx } from '@/storage/inTx';
import { injectJson } from '@/testkit/injectJson';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

type Principal = Readonly<{ principalKind: 'team'; teamId: string } | { principalKind: 'group'; teamGroupId: string } | { principalKind: 'account'; accountId: string }>;
type Caller = Readonly<{ accountId: string; evidence?: readonly AuthTokenAuthenticationEvidenceV1[]; computer?: true }>;
type Answer = Readonly<{ status: number; body: any }>;
/** One way to open the shared thing; `opened` recognises its real answer. */
type Read = Readonly<{ name: string; ask: (caller: Caller) => Promise<Answer>; opened: (answer: Answer) => boolean; namesTeam?: true }>;
type Shared = Readonly<{ share: (principal: Principal) => Promise<unknown>; reads: readonly Read[] }>;

const signedIn: AuthTokenAuthenticationEvidenceV1[] = [{ kind: 'home_method', methodId: 'key_challenge' }];
const ok = ({ status }: Answer) => status === 200;

describe('What a person shares with a Team asks for that Team\'s sign-in (SQLite)', () => {
    let harness: LightSqliteHarness;
    let app: ReturnType<typeof createAuthenticatedTestApp>;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-team-shared-sign-in-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_FEATURE_SESSIONS__ENABLED: '1', HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1' } });
        app = createAuthenticatedTestApp();
        for (const register of [registerReviewReadRoutes, registerReviewHumanRoutes, registerReviewCommentRoutes, registerReportRoutes,
            registerHostedDataViewRoutes, registerHostedDataViewInvalidationRoute, collectionSharingRoutes, registerDiscussionRoutes]) await register(app);
        await app.ready();
    }, 180_000);
    afterAll(async () => { await app?.close(); await harness?.close(); });

    const asker = (method: 'GET' | 'POST', url: string, payload?: object) => async (caller: Caller): Promise<Answer> => {
        const response = await injectJson(app, { method, url, payload, headers: { 'x-test-user-id': caller.accountId,
            ...(caller.computer ? { 'x-test-auth-token-kind': 'terminal' } : {}),
            ...(caller.evidence ? { 'x-test-authentication-evidence': JSON.stringify(caller.evidence) } : {}) } });
        return { status: response.statusCode, body: response.json() };
    };
    const person = () => db.account.create({ data: { encryptionMode: 'plain', publicKey: randomUUID() } });

    async function artifact(ownerId: string, kind: string, content: { header: object; body: string }) {
        const row = await db.artifact.create({ data: { id: randomUUID(), accountId: ownerId, kind,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent(content.header)),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: content.body })), headerVersion: 1, bodyVersion: 1,
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
        return { id: row.id, share: (principal: Principal, accessLevel: 'view' | 'edit' = 'view') => db.artifactGrant.create({ data: {
            artifactId: row.id, accessLevel, createdByAccountId: ownerId, ...principal } }) };
    }

    async function review(ownerId: string): Promise<Shared> {
        const workflowId = randomUUID();
        const findingIdentity = 'd'.repeat(64);
        const comments = createReviewCommentOperations(createSqlReviewCommentStore(), { now: () => 1000, createId: prefix => `${prefix}-${randomUUID()}` });
        const make = async (second: number) => {
            const time = new Date(second * 1000);
            const made = await artifact(ownerId, encodeArtifactKindV1({ kind: 'other', kindHint: REVIEW_ARTIFACT_KIND_V1 }), { header: { title: 'Review' }, body: '{}' });
            await db.artifact.update({ where: { id: made.id }, data: { createdAt: time } });
            await db.reviewMetadata.create({ data: { artifactId: made.id, projectSourceId: workflowId, workflowId, subjectKind: 'comparison',
                sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: time } });
            const { comment } = await comments.create({ accountId: ownerId, actor: { kind: 'user', userId: ownerId },
                reviewAccess: { reviewId: made.id, ownerAccountId: ownerId, level: 'owner', encryptionMode: 'plain' },
                input: { reviewId: made.id, findingIdentity, anchor: { kind: 'file', filePath: 'src/app.ts' }, snapshot: { kind: 'none', capturedAt: 1 },
                    body: 'Guard input', authorIntent: 'open', clientMutationId: randomUUID() } });
            return { ...made, commentId: comment.id };
        };
        const earlier = await make(1);
        const current = await make(2);
        // The current Review opens for everybody asked below; only its earlier one hides behind the Team in the history reads.
        const open = await make(3);
        await db.artifactGrant.createMany({ data: (await db.account.findMany({ where: { id: { not: ownerId } }, select: { id: true } }))
            .map(({ id }) => ({ artifactId: open.id, principalKind: 'account' as const, accountId: id, accessLevel: 'view' as const, createdByAccountId: ownerId })) });
        const history = homeDomainActionPathForMethod('review.history.list', 'POST');
        return { share: async principal => { await earlier.share(principal); await current.share(principal); }, reads: [
            { name: 'list', ask: asker('POST', homeDomainActionPathForMethod('reviews.list', 'POST'), { projectSourceId: workflowId, limit: 10 }),
                opened: ({ body }) => body.items.some((item: { reviewId: string }) => item.reviewId === current.id) },
            { name: 'open', ask: asker('POST', homeDomainActionPathForMethod('review.get', 'POST'), { reviewId: current.id }), opened: ok, namesTeam: true },
            { name: 'reviewers', ask: asker('GET', `/v1/reviews/${current.id}/human`), opened: ok, namesTeam: true },
            { name: 'comments', ask: asker('GET', `/v1/reviews/comments?reviewId=${current.id}`), opened: ok },
            { name: 'one comment', ask: asker('GET', `/v1/reviews/comments/${current.commentId}`), opened: ok },
            { name: 'seen before', ask: asker('POST', history, { reviewId: open.id, findingIdentity }), opened: ({ body }) => body.matches.length > 0 },
            { name: 'workflow history', ask: asker('POST', history, { reviewId: open.id, workflowId }), opened: ({ body }) => body.previousReviewId === current.id },
        ] };
    }

    async function report(ownerId: string): Promise<Shared> {
        const made = await artifact(ownerId, deriveArtifactStoredKindV1({ kind: REPORT_SNAPSHOT_ARTIFACT_KIND_V1 }), {
            header: { kind: REPORT_SNAPSHOT_ARTIFACT_KIND_V1, title: 'Board digest' }, body: JSON.stringify({ v: 1,
                board: { id: 'board', name: 'Sales', revision: { headerVersion: 1, bodyVersion: 1 } }, asOf: '2026-12-07T10:00:00.000Z', widgets: [] }) });
        return { share: made.share, reads: [
            { name: 'render', ask: asker('POST', REPORT_SNAPSHOT_RENDER_PATH_V1, { artifactId: made.id }), opened: ok }] };
    }

    async function hostedDataView(ownerId: string): Promise<Shared> {
        const made = await artifact(ownerId, 'fixture', { header: { title: 'View' }, body: '{}' });
        const view = await db.dataView.create({ data: { accountId: ownerId, sourceKind: 'database_query', sourceRef: { kind: 'saved_database_query', revision: 1 },
            revision: 1, viewArtifactId: made.id, hostedSourceCiphertext: Buffer.from('sealed'), rowLimit: 1000, outputBytesLimit: 65536 } });
        return { share: principal => made.share(principal, 'edit'), reads: [
            { name: 'read', ask: asker('GET', `/v3/data-views/hosted/${view.id}`), opened: ok },
            // A stale revision is refused only after access; this never changes the View.
            { name: 'invalidate', ask: asker('POST', '/v3/data-views/hosted/invalidate', { hostedDataViewId: view.id, viewRevision: 1 }),
                opened: ({ status }) => status === 409 }] };
    }

    async function secondOpinion(ownerId: string): Promise<Shared> {
        const made = await artifact(ownerId, encodeArtifactKindV1({ kind: 'prompt', kindHint: null }), { header: { kind: 'markdown', title: 'Doc' }, body: 'Private Doc' });
        return { share: made.share, reads: [{ name: 'preview', namesTeam: true, ask: asker('POST', DISCUSSION_SECOND_OPINION_PREVIEW_HTTP_PATH_V1, {
            source: { kind: 'doc_passage', doc: { ref: { kind: 'doc', serverId: 'home', artifactId: made.id }, revision: { headerVersion: 1, bodyVersion: 1 } } },
            reviewers: [] }), opened: ({ body }) => body.ok === true }] };
    }

    async function collectionRow(ownerId: string): Promise<Shared> {
        const pluginId = `example.signin.${randomUUID().slice(0, 8)}`;
        const manifest = { schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: 'Shared notes', engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 },
            contributes: { accountCollections: [{ id: 'notes', schemaVersion: 1, rowIdField: 'id', schema: { type: 'object',
                properties: { id: { type: 'string', maxLength: 64 }, title: { type: 'string', maxLength: 128 } }, required: ['id', 'title'], additionalProperties: false },
            serverReadable: ['id'], indexes: [] }] } };
        const refs = await inTx(tx => materializePluginCollectionContractsFromManifestTx({ tx, manifest }));
        const contract = await db.pluginCollectionContract.findFirstOrThrow({ where: { pluginId } });
        await db.accountPluginIntent.create({ data: { accountId: ownerId, pluginId, desiredVersion: '1.0.0', enabled: true,
            offlineUiHosting: 'disabled', writableCollections: [...refs] } });
        await db.accountPluginRelease.create({ data: { accountId: ownerId, pluginId, version: '1.0.0', archiveDigestSha256: `sha256:${'b'.repeat(64)}`,
            normalizedManifest: manifest, collectionContracts: [...refs], uiSlots: [] } });
        const row = await db.pluginCollectionRow.create({ data: { accountId: ownerId, pluginId, collectionId: 'notes', rowId: 'note', revision: 1,
            schemaVersion: refs[0]!.schemaVersion, contractId: contract.id, contractDigest: refs[0]!.contractDigest, contentEnvelope: { t: 'plain', v: { title: 'Private note' } } } });
        await db.pluginCollectionProjection.create({ data: { rowDbId: row.id, accountId: ownerId, pluginId, collectionId: 'notes', rowId: 'note',
            fieldId: 'id', typedEncodedValue: JSON.stringify('note'), rowRevision: 1 } });
        const address = { ownerAccountId: ownerId, pluginId, collectionId: 'notes', rowId: 'note' };
        const paths = PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1;
        const put = { ...address, writerContext: refs[0]!, expectedRevision: 9, content: { t: 'plain', v: { title: 'Changed' } }, projection: { id: 'note' } };
        return { share: principal => db.pluginCollectionGrant.create({ data: { rowDbId: row.id, accessLevel: 'edit', createdByAccountId: ownerId, ...principal } }), reads: [
            { name: 'open', ask: asker('POST', paths.get, { ...address, readerContext: refs[0]! }), opened: ok, namesTeam: true },
            { name: 'list', ask: asker('POST', paths.sharedWithMe, { pluginId, collectionId: 'notes', readerContext: refs[0]! }),
                opened: ({ body }) => body.resources.length === 1 },
            { name: 'people', ask: asker('POST', paths.grants, address), opened: ok, namesTeam: true },
            { name: 'key census', ask: asker('POST', paths.census, address), opened: ok, namesTeam: true },
            // A stale revision is refused only after access; this never changes the row.
            { name: 'write', ask: asker('POST', paths.put, put), opened: ({ status }) => status === 409, namesTeam: true },
        ] };
    }

    async function restrictedTeam(memberId: string) {
        const team = await db.team.create({ data: { name: 'Signed in', authenticationPolicy: {
            v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }] } } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: memberId, role: 'member' } });
        return { team, membership };
    }

    it('asks once for the whole list, however much the Team shares', async () => {
        const [owner, member] = await Promise.all([person(), person()]);
        const { team } = await restrictedTeam(member.id);
        const client = await createDbMaintenanceClient('sqlite', undefined, { log: [{ emit: 'event', level: 'query' }] });
        let queries = 0;
        onDbClientQuery(client, () => { queries++; });
        const cost = async (read: () => Promise<unknown>) => { queries = 0; await read(); return queries; };
        const signedInComputer = { env: process.env, authority: 'account_automation' as const, authenticationEvidence: signedIn };
        const listReviews = () => cost(() => listReviewsInTx(client, { actorAccountId: member.id, authentication: signedInComputer, limit: 50 }));
        const listRows = () => cost(async () => admitCollectionRowsInTx(client, await client.pluginCollectionRow.findMany({
            where: { accountId: owner.id }, select: collectionAccessFactsSelect(member.id) }), member.id, signedInComputer));
        const shareMore = async () => { for (const kind of [review, collectionRow]) await (await kind(owner.id)).share({ principalKind: 'team', teamId: team.id }); };
        try {
            await shareMore();
            const few = [await listReviews(), await listRows()];
            for (let more = 0; more < 3; more++) await shareMore();
            expect([await listReviews(), await listRows()]).toEqual(few);
        } finally { await client.$disconnect(); }
    });

    it.each([
        ['Review', review], ['report', report], ['hosted data view', hostedDataView], ['Doc sent for a second opinion', secondOpinion], ['collection row', collectionRow],
    ].flatMap(([kind, create]) => (['team', 'group'] as const).map(sharedWith => ({ kind: kind as string, create: create as typeof review, sharedWith }))),
    )('$kind shared with a $sharedWith', async ({ create, sharedWith }) => {
        const [owner, member] = await Promise.all([person(), person()]);
        const { team, membership } = await restrictedTeam(member.id);
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: 'Developers' } });
        await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id } });
        const { share, reads } = await create(owner.id);
        await share(sharedWith === 'team' ? { principalKind: 'team', teamId: team.id } : { principalKind: 'group', teamGroupId: group.id });
        const opened = async (caller: Caller) => {
            const answers = await Promise.all(reads.map(async read => [read.name, read.opened(await read.ask(caller))] as const));
            return answers.flatMap(([name, isOpen]) => isOpen ? [name] : []);
        };
        const every = reads.map(read => read.name);

        // With that sign-in it opens, for the person and for a computer connected with it; the owner needs none.
        expect(await opened({ accountId: member.id, evidence: signedIn })).toEqual(every);
        expect(await opened({ accountId: member.id, evidence: signedIn, computer: true })).toEqual(every);
        expect((await opened({ accountId: owner.id })).filter(name => name !== 'list')).toEqual(every.filter(name => name !== 'list'));
        // Without it nothing opens, and the refusal names the Team.
        expect(await opened({ accountId: member.id })).toEqual([]);
        for (const read of reads.filter(read => read.namesTeam)) {
            expect((await read.ask({ accountId: member.id })).body, read.name).toMatchObject({ signInTeamId: team.id });
        }

        // Another Team's share opens it without this Team's sign-in.
        const other = await db.team.create({ data: { name: 'Open' } });
        await db.teamMembership.create({ data: { teamId: other.id, accountId: member.id, role: 'member' } });
        await share({ principalKind: 'team', teamId: other.id });
        expect(await opened({ accountId: member.id })).toEqual(every);
    });
});
