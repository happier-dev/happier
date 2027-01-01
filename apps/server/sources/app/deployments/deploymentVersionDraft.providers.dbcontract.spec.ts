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
    DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentVersionListResultV1Schema } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { projectSourceRoutes } from '@/app/api/routes/projects/projectSourceRoutes';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createAccountTokenForTests } from '@/testkit/lightSqliteHarness';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { createDeploymentEnvironmentPrincipalRows } from './deploymentEnvironmentDeployers';
import { readDeploymentVersionPublications } from './deploymentReadService';
import { answerDeploymentVersions } from './deploymentVersionService';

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

    it('reopens and restores rollout steps through the native database', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, requestKey: randomUUID(), name: 'Steps',
        }));
        if (!source.ok) throw new Error(source.error);
        const environment = await db.deploymentEnvironment.create({ data: {
            projectSourceId: source.source.id, createdByAccountId: owner.id,
            purpose: 'standard', protection: 'nonProduction', deployerMode: 'managers',
            contentHeaderVersion: 1, contentBodyVersion: 1,
        } });
        const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const post = (action: Parameters<typeof bindHomeDomainActionHttpRequestV1>[0], input: object) => {
                const bound = bindHomeDomainActionHttpRequestV1(action, { serverId, ...input });
                return app.inject({ method: 'POST', url: bound.path, headers: { authorization: `Bearer ${token}` }, payload: bound.body as object });
            };
            const scope = { environmentId: environment.id, key: 'rollout' };
            const rule = (percent: number) => ({ id: 'release', kind: 'share', off: false, versionId: 'new', percent });
            const steps = { ruleId: 'release', versionId: 'new', percents: [10, 50, 100] };
            const saved = await post(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { ...scope, expectedRevision: null, serving: {
                versions: ['old', 'new'].map(id => ({ id, value: { kind: 'text', text: id } })),
                originalVersionId: 'old', rules: [rule(30)], allowedOrigins: [],
            } });
            expect(saved.statusCode, saved.body).toBe(200);
            const first = await post(DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, { ...scope, expectedRevision: 1, rules: [rule(10)], steps });
            expect(first.statusCode, first.body).toBe(200);
            const advanced = await post(DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, { ...scope, expectedRevision: 2, rules: [rule(100)], steps });
            expect(advanced.statusCode, advanced.body).toBe(200);
            const reverted = await post(DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, { ...scope, expectedRevision: 3, rules: [rule(10)] });
            expect(reverted.statusCode, reverted.body).toBe(200);
            const listed = await post(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, { projectSourceId: source.source.id, includeSteps: true });
            expect(listed.statusCode, listed.body).toBe(200);
            expect(DeploymentVersionListResultV1Schema.parse(listed.json())).toMatchObject({ supportsSteps: true, items: [{
                revision: 4, serving: { rules: [rule(10)] }, steps: {
                    ...steps, activeIndex: 0, restore: { kind: 'share', versionId: 'new', percent: 30 },
                },
            }] });
        }, { authentication: 'real' });

        const row = () => db.deploymentVersion.findFirstOrThrow({ where: { environmentId: environment.id },
            select: { askedByMask: true, lastAskedOnDay: true, revision: true } });
        const ask = async (day: string, kind?: 'website' | 'server') => answerDeploymentVersions(environment.id,
            await readDeploymentVersionPublications(db, environment.id, undefined), { path: '/', consent: 'refused', pins: [] },
            Date.parse(`${day}T12:00:00Z`), undefined, kind);
        await ask('2026-05-14', 'website');
        expect(await row()).toEqual({ askedByMask: 1, lastAskedOnDay: '2026-05-14', revision: 4 });
        await ask('2026-05-14', 'server');
        expect(await row()).toEqual({ askedByMask: 5, lastAskedOnDay: '2026-05-14', revision: 4 });
        await ask('2026-05-15');
        expect(await row()).toEqual({ askedByMask: 5, lastAskedOnDay: '2026-05-15', revision: 4 });
    });

    it.each([
        { scope: 'shared Account Source', save: 'inline draft' },
        { scope: 'shared Account Source', save: 'Artifact reference' },
        { scope: 'Team Environment', save: 'inline draft' },
        { scope: 'Team Environment', save: 'Artifact reference' },
    ] as const)('saves and reopens $save in a $scope', async ({ scope, save }) => {
        const actor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = scope === 'Team Environment' ? await db.team.create({ data: { name: 'Visitors Team' } }) : null;
        const otherMember = team ? await db.account.create({ data: { encryptionMode: 'plain' } }) : null;
        if (team && otherMember) {
            await db.teamMembership.createMany({ data: [
                { teamId: team.id, accountId: actor.id, role: 'owner' },
                { teamId: team.id, accountId: reader.id, role: 'member' },
                { teamId: team.id, accountId: otherMember.id, role: 'member' },
            ] });
        } else {
            await makeShareEligibleForTest(actor.id, reader.id);
        }
        const deployer = team ? reader : actor;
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
            projectSourceRoutes(app);
        }, async app => {
            const post = (actionId: typeof DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1 | typeof DEPLOYMENT_VERSION_LIST_ACTION_ID_V1,
                payload: object, bearer = headers) => {
                const bound = bindHomeDomainActionHttpRequestV1(actionId, { serverId, ...payload });
                return app.inject({ method: 'POST', url: bound.path, headers: bearer, payload: bound.body as object });
            };
            const postArtifact = async (storedKind: string, header: object, body: object, staged = false) => {
                const artifactId = randomUUID();
                const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: staged ? readerHeaders : headers, payload: {
                    id: artifactId, ...(teamOwner && !staged ? { owner: teamOwner } : {}), kind: storedKind,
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
                protection: 'nonProduction', deployerMode: team ? 'chosen' : 'managers',
                ...(team ? { principals: { create: createDeploymentEnvironmentPrincipalRows(actor.id, { deploy: [{ kind: 'account', accountId: reader.id }] }) } } : {}),
                contentArtifactId: environmentContent.artifactId,
                contentHeaderVersion: environmentContent.headerVersion, contentBodyVersion: environmentContent.bodyVersion,
            } });
            const document = save === 'inline draft' ? { draft } : {
                content: await postArtifact(DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1,
                    { kind: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, environmentId, title: draft.title }, draft, !!team),
            };
            const readAs = (artifactId: string, bearer: typeof headers) =>
                app.inject({ method: 'GET', url: `/v1/artifacts/${artifactId}`, headers: bearer });
            if (team && document.content) {
                const stale = await post(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, {
                    environmentId, key, expectedRevision: 7, ...document,
                }, readerHeaders);
                expect(stale.json()).toMatchObject({ error: 'deployment_conflict' });
                expect((await readAs(document.content.artifactId, headers)).statusCode).toBe(404);
            }
            const saved = await post(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, {
                environmentId: environment.id, key, expectedRevision: null, ...document,
            }, await auth(deployer.id));
            expect(saved.statusCode, saved.body).toBe(200);
            expect(saved.json()).toMatchObject({ environmentId: environment.id, key, revision: 1 });
            const change = buildDeploymentAccountChangeV1({
                projectSourceId: source.source.id, environmentId, revision: environment.revision,
            });
            const recipients = await db.accountChange.findMany({
                where: { entityId: change.entityId, kind: change.kind }, select: { accountId: true, hint: true },
            });
            expect(recipients).toHaveLength(team ? 3 : 2);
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
            if (team && otherMember) {
                const chosen = await readAs(item.content.artifactId, readerHeaders);
                expect(chosen.statusCode, chosen.body).toBe(200);
                expect(decodePlainArtifactStoredContent(chosen.json().body)).toEqual({ body: JSON.stringify(draft) });
                const notChosenHeaders = await auth(otherMember.id);
                expect((await list(notChosenHeaders)).json().items).toEqual([{ environmentId: environment.id, mayChange: false }]);
                expect.soft((await readAs(item.content.artifactId, notChosenHeaders)).statusCode).toBe(404);
                const overwrite = await app.inject({ method: 'POST', url: draftUrl, headers: readerHeaders, payload: {
                    expectedBodyVersion: 1,
                    body: encodePlainArtifactStoredContent({ body: JSON.stringify({ ...draft, title: 'Unaccepted wording' }) }),
                } });
                expect(overwrite.statusCode, overwrite.body).toBe(403);
                const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
                expect((await readAs(item.content.artifactId, await auth(outsider.id))).statusCode).toBe(404);
                await db.deploymentEnvironment.update({ where: { id: environment.id }, data: { deployerMode: 'managers' } });
                expect((await list(readerHeaders)).json().items).toEqual([{ environmentId: environment.id, mayChange: false }]);
                expect.soft((await readAs(item.content.artifactId, readerHeaders)).statusCode).toBe(404);
            } else {
                expect(readOnly.json().items).toEqual([{ environmentId: environment.id, mayChange: false }]);
                const read = await readAs(item.content.artifactId, readerHeaders);
                expect.soft(read.statusCode).toBe(404);
                if (save === 'inline draft') {
                    const destination = await db.team.create({ data: { name: 'New project owner' } });
                    const successor = await db.account.create({ data: { encryptionMode: 'plain' } });
                    await db.teamMembership.createMany({ data: [
                        { teamId: destination.id, accountId: actor.id, role: 'owner' },
                        { teamId: destination.id, accountId: successor.id, role: 'member' },
                    ] });
                    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: actor.id,
                        installationId: randomUUID(), metadata: '{}' } });
                    await db.machineGrant.create({ data: { machineId: machine.id, principalKind: 'team',
                        teamId: destination.id, accessLevel: 'admin', createdByAccountId: actor.id } });
                    await db.artifactGrant.create({ data: { artifactId: environmentContent.artifactId, principalKind: 'team',
                        teamId: destination.id, accessLevel: 'admin', createdByAccountId: actor.id } });
                    await db.artifactGrant.create({ data: { artifactId: environmentContent.artifactId, principalKind: 'account',
                        accountId: reader.id, accessLevel: 'view', createdByAccountId: actor.id } });
                    await db.deploymentEnvironment.update({ where: { id: environment.id }, data: {
                        controllerMachineId: machine.id, referencedSavedSecretRevisions: [], deployerMode: 'members',
                    } });
                    const successorHeaders = await auth(successor.id);
                    expect((await readAs(item.content.artifactId, successorHeaders)).statusCode).toBe(404);
                    const moved = await app.inject({ method: 'PATCH', url: `/v1/projects/sources/${source.source.id}`, headers,
                        payload: { serverId, sourceId: source.source.id, expectedRevision: source.source.revision,
                            patch: { owner: { kind: 'team', teamId: destination.id } } } });
                    expect(moved.json(), moved.body).toMatchObject({ ok: true, source: { owner: { kind: 'team', teamId: destination.id } } });
                    const afterMove = await readAs(item.content.artifactId, successorHeaders);
                    expect(afterMove.statusCode, afterMove.body).toBe(200);
                    expect(decodePlainArtifactStoredContent(afterMove.json().body)).toEqual({ body: JSON.stringify(draft) });
                }
            }
        }, { authentication: 'real' });
    }, 60_000);
});
