import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER, buildDeploymentAccountChangeV1, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent,
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1,
} from '@happier-dev/protocol';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import {
    DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentVersionListResultV1Schema } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createAccountTokenForTests } from '@/testkit/lightSqliteHarness';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';

const serverId = `srv_${'a'.repeat(32)}`;

describe('Deployment version draft saves through Home', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: 'deployment-version-draft-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId, AUTH_REQUIRED_LOGIN_PROVIDERS: '' },
        });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it.each([
        { scope: 'shared Account Source', save: 'inline draft' },
        { scope: 'shared Account Source', save: 'Artifact reference' },
        { scope: 'Team Environment', save: 'Artifact reference' },
    ] as const)('saves and reopens $save in a $scope', async ({ scope, save }) => {
        const actor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = scope === 'Team Environment' ? await db.team.create({ data: { name: 'Visitors Team' } }) : null;
        if (team) {
            await db.teamMembership.createMany({ data: [
                { teamId: team.id, accountId: actor.id, role: 'owner' },
                { teamId: team.id, accountId: reader.id, role: 'member' },
            ] });
        } else {
            await makeShareEligibleForTest(actor.id, reader.id);
        }
        const teamOwner = team ? { kind: 'team' as const, teamId: team.id } : undefined;
        const source = await inTx(tx => createProjectSourceInTx(tx, actor.id, {
            serverId, requestKey: randomUUID(), name: 'Visitors',
            owner: teamOwner,
            audience: team ? [] : [{ principal: { kind: 'account', accountId: reader.id }, level: 'view' }],
        }));
        if (!source.ok) throw new Error(source.error);
        const auth = async (accountId: string) => ({
            authorization: `Bearer ${await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user' })}`,
        });
        const headers = await auth(actor.id);
        const readerHeaders = await auth(reader.id);
        const key = 'welcome-copy';
        const draft = { title: 'Private wording', sentence: null, choices: [] };
        await withAuthenticatedTestApp(app => {
            registerDeploymentRoutes(app);
            artifactsRoutes(app);
        }, async app => {
            const post = (actionId: typeof DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1 | typeof DEPLOYMENT_VERSION_LIST_ACTION_ID_V1,
                payload: object, bearer = headers) => {
                const bound = bindHomeDomainActionHttpRequestV1(actionId, { serverId, ...payload });
                return app.inject({ method: 'POST', url: bound.path, headers: bearer, payload: bound.body as object });
            };
            const postArtifact = async (storedKind: string, header: object, body: object) => {
                const artifactId = randomUUID();
                const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers, payload: {
                    id: artifactId, ...(teamOwner ? { owner: teamOwner } : {}), kind: storedKind,
                    header: encodePlainArtifactStoredContent(header),
                    body: encodePlainArtifactStoredContent({ body: JSON.stringify(body) }),
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                } });
                expect(created.statusCode, created.body).toBe(200);
                return { artifactId, headerVersion: 1, bodyVersion: 1 };
            };
            const environmentId = randomUUID();
            const { content: environmentDraft } = createDeploymentEnvironmentDetailV1();
            const environmentContent = await postArtifact(DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
                { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: environmentDraft.name }, environmentDraft);
            const environment = await db.deploymentEnvironment.create({ data: {
                id: environmentId, projectSourceId: source.source.id, createdByAccountId: actor.id, purpose: 'standard',
                protection: 'nonProduction', deployerMode: 'managers', contentArtifactId: environmentContent.artifactId,
                contentHeaderVersion: environmentContent.headerVersion, contentBodyVersion: environmentContent.bodyVersion,
            } });
            if (team) {
                const denied = await post(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { environmentId, key, expectedRevision: null, draft });
                expect(denied.statusCode, denied.body).toBe(403);
                expect(denied.json()).toMatchObject({ error: 'deployment_access_denied' });
            }
            const document = save === 'inline draft' ? { draft } : {
                content: await postArtifact(DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1,
                    { kind: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, environmentId, title: draft.title }, draft),
            };
            const saved = await post(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, {
                environmentId: environment.id, key, expectedRevision: null, ...document,
            });
            expect(saved.statusCode, saved.body).toBe(200);
            expect(saved.json()).toMatchObject({ environmentId: environment.id, key, revision: 1 });
            const change = buildDeploymentAccountChangeV1({
                projectSourceId: source.source.id, environmentId, revision: environment.revision,
            });
            const recipients = await db.accountChange.findMany({
                where: { entityId: change.entityId, kind: change.kind }, select: { accountId: true, hint: true },
            });
            expect(recipients).toHaveLength(2);
            expect(recipients).toEqual(expect.arrayContaining([
                { accountId: actor.id, hint: change.hint }, { accountId: reader.id, hint: change.hint },
            ]));
            const list = (bearer = headers) => post(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, { projectSourceId: source.source.id }, bearer);
            const reopened = await list();
            expect(reopened.statusCode, reopened.body).toBe(200);
            const item = DeploymentVersionListResultV1Schema.parse(reopened.json()).items.find(row => row.mayChange && row.key === key);
            expect(item).toMatchObject({ environmentName: environmentDraft.name, revision: 1, serving: null, latestPublication: null,
                content: 'content' in document ? document.content : { artifactId: expect.any(String), headerVersion: 1, bodyVersion: 1 } });
            if (!item?.mayChange || !item.content) throw new Error('Expected the saved draft reference');
            const draftUrl = `/v1/artifacts/${item.content.artifactId}`;
            const opened = await app.inject({ method: 'GET', url: draftUrl, headers });
            expect(opened.statusCode, opened.body).toBe(200);
            expect(decodePlainArtifactStoredContent(opened.json().body)).toEqual({ body: JSON.stringify(draft) });
            const readOnly = await list(readerHeaders);
            expect(readOnly.statusCode, readOnly.body).toBe(200);
            expect(readOnly.json().items).toEqual([{ environmentId: environment.id, mayChange: false }]);
            if (!team) {
                const privateArtifact = await app.inject({ method: 'GET', url: draftUrl, headers: readerHeaders });
                expect(privateArtifact.statusCode).toBe(404);
            }
        }, { authentication: 'real' });
    }, 60_000);
});
