import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    DEPLOYMENT_VERSION_ASK_ACTION_ID_V1, DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1,
    DEPLOYMENT_VERSION_PAUSE_ACTION_ID_V1, DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, DEPLOYMENT_VERSION_START_ACTION_ID_V1, DEPLOYMENT_VERSION_STOP_ACTION_ID_V1,
    DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1, type DeploymentVersionWriteActionIdV1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import {
    decideDeploymentVersionV1, DeploymentVersionAnswerV1Schema, DeploymentVersionListResultV1Schema,
    type DeploymentVersionAnswerInputV1,
    DeploymentVersionServingV1Schema, DeploymentVersionStartResultV1Schema, DeploymentVersionWriteResultV1Schema,
} from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_VERSION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import {
    ACCOUNT_API_TOKEN_CHILDREN_CREATE_HTTP_PATH_V1, ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
    ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
} from '@happier-dev/protocol/auth/accountApiTokens';
import { buildApiTokenDeploymentVersionAnswerGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { DEPLOYMENT_VERSION_ANSWER_GRANT_ID_V1 } from '@happier-dev/protocol/auth/apiTokenActionIdsV1';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { createApiTokenEmbedSessionRecipientV1 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { signEmbedSessionRecipientBindingV2 } from '@happier-dev/protocol/embed/embedSessionRecipientBindingV2';
import { registerAccountApiTokenManagementRoutes } from '@/app/api/routes/auth/registerAccountApiTokenManagementRoutes';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { auth } from '@/app/auth/auth';
import { prepareCurrentE2eeAccountApiTokenLabel, preparePlainAccountApiTokenLabel, storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { scopedVisitorStartInput } from '../../../../../packages/protocol/src/testing/deploymentTestScopeFixtureV1';
import { repository } from './hostedDeploymentTargetRead.testFixture';
import { listDeploymentVersionsInTx } from './deploymentVersionService';
import { DEPLOYMENT_VERSION_ORIGIN_UNVERIFIED_REASON_V1 } from '@happier-dev/protocol/deployments/deploymentVersionRefusalsV1';

const serverId = `srv_${'c'.repeat(32)}`;
const origin = 'https://visitors.example.test';
const key = 'signup-page';

describe('Deployment wording versions through the Home', () => {
    let sqlite: LightSqliteHarness;
    const statements: string[] = [];
    let observe = false;
    beforeAll(async () => {
        sqlite = await createLightSqliteHarness({ tempDirPrefix: 'deployment-version-', initEncrypt: true, initAuth: true, sqliteConnectionLimit: 1,
            onSqliteStatementAttempt: sql => { if (observe) statements.push(sql); },
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId, AUTH_REQUIRED_LOGIN_PROVIDERS: '' } });
    }, 180_000);
    afterAll(async () => { if (sqlite) await sqlite.close(); });

    it('answers parallel first visits consistently and keeps each test pin', async () => {
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId, requestKey: randomUUID(), name: 'Checkout', audience: [], repository,
            }));
            if (!source.ok) throw new Error('Expected a Project Source');
            const environment = await db.deploymentEnvironment.create({ data: {
                projectSourceId: source.source.id, createdByAccountId: owner.id,
                protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                contentHeaderVersion: 0, contentBodyVersion: 0,
            } });
            const startedAtMs = Date.now();
            const endsAtMs = startedAtMs + 86_400_000;
            const versions = [{ id: 'a', value: { kind: 'text', text: 'Original' } },
                { id: 'b', value: { kind: 'text', text: 'Alternate' } }];
            await db.deploymentVersion.createMany({ data: ['heading', 'button'].map(key => ({
                key, environmentId: environment.id, revision: 2,
                serving: { versions, originalVersionId: 'a', allowedOrigins: [origin],
                    rules: [{ id: 'everyone', kind: 'everyone', versionId: 'a', off: true }],
                    test: { id: `test-${key}`, ruleId: 'everyone', round: 1, allocationRevision: 2,
                        startedAtMs, newVisitorsUntilMs: null, resultOnMs: endsAtMs, endsAtMs,
                        shares: [{ versionId: 'a', percent: key === 'button' ? 50 : 0 },
                            { versionId: 'b', percent: key === 'button' ? 50 : 100 }], state: 'running', endedAtMs: null, keptVersionId: null } },
            })) });

            const ask = async (input: DeploymentVersionAnswerInputV1) => {
                const response = await app.inject({ method: 'POST',
                    url: `/v1/deployments/environments/${environment.id}/versions/answer`,
                    headers: { origin }, payload: input });
                expect(response.statusCode, response.body).toBe(200);
                return DeploymentVersionAnswerV1Schema.parse(response.json());
            };
            const visitor = { path: '/', consent: 'allowed' as const, visitorId: 'flag-visitor', pins: [] };
            const [first, parallel] = await Promise.all([ask(visitor), ask(visitor)]);
            expect(parallel).toEqual(first);
            const pins = first.versions.flatMap(version => version.assignment ? [version.assignment] : []);
            expect(first.visitorId).toBe(visitor.visitorId);
            expect(pins.map(pin => pin.testId)).toEqual(['test-button', 'test-heading']);
            expect(new Set([first.visitorId, ...pins.map(pin => pin.visitorId)]).size).toBe(3);
            expect(await ask({ ...visitor, pins })).toEqual(first);

            const legacyPin = { ...pins[0]!, visitorId: visitor.visitorId };
            const another = await ask({ ...visitor, visitorId: 'another-visitor', pins });
            expect(another.versions[1]?.assignment?.visitorId).not.toBe(pins[1]?.visitorId);
            expect((await ask({ ...visitor, pins: [legacyPin] })).versions[0]?.assignment).toEqual(legacyPin);
            const refused = await ask({ ...visitor, pins, consent: 'refused' });
            expect(refused.visitorId).toBeUndefined();
            expect(refused.versions.map(row => [row.versionId, row.assignment])).toEqual([['a', undefined], ['a', undefined]]);
        });
    });

    it.each(['phones on a Group', 'Group on everyone', 'phones on everyone'] as const)('keeps the tested audience: %s', async mode => {
        const groupRule = mode === 'phones on a Group';
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId, requestKey: randomUUID(), name: 'Checkout audience', audience: [], repository,
            }));
            if (!source.ok) throw new Error(source.error);
            const { id: environmentId } = await db.deploymentEnvironment.create({ data: {
                projectSourceId: source.source.id, createdByAccountId: owner.id, protection: 'nonProduction',
                purpose: 'standard', deployerMode: 'managers', contentHeaderVersion: 0, contentBodyVersion: 0,
            } });
            const key = 'checkout-audience';
            const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
            let expectedRevision: number | null = null;
            const write = async (id: DeploymentVersionWriteActionIdV1, input: object) => {
                const bound = bindHomeDomainActionHttpRequestV1(id, { serverId, environmentId, key, expectedRevision, ...input });
                const response = await app.inject({ method: 'POST', url: bound.path,
                    headers: { authorization: `Bearer ${token}` }, payload: bound.body as object });
                expect(response.statusCode, response.body).toBe(200);
                expectedRevision = DeploymentVersionWriteResultV1Schema.parse(response.json()).revision;
            };
            const group = { id: 'group-a', name: 'Group A' };
            await db.deploymentVersionAudienceGroup.create({ data: { environmentId, ...group } });
            await write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { serving: {
                originalVersionId: 'original', allowedOrigins: [],
                versions: ['original', 'group-version', 'kept'].map(id => ({ id, value: { kind: 'text', text: id } })),
                rules: [
                    ...(groupRule ? [{ id: 'group-rule', kind: 'group', groupIds: [group.id], versionId: 'group-version', off: false }] : []),
                    { id: 'original', kind: 'everyone', versionId: 'original', off: false },
                ],
            } });
            const read = async () => {
                const row = await db.deploymentVersion.findUniqueOrThrow({ where: { environmentId_key: { environmentId, key } } });
                return { key, revision: row.revision, serving: DeploymentVersionServingV1Schema.parse(row.serving) };
            };
            const visits = [
                { visitorId: 'inside-phone', device: 'phones', groups: [group] },
                { visitorId: 'outside-phone', device: 'phones', groups: [] },
                { visitorId: 'inside-computer', device: 'computers', groups: [group] },
            ] as const;
            const answers = (row: Awaited<ReturnType<typeof read>>) => visits.map(({ visitorId, device, groups }) =>
                decideDeploymentVersionV1(row, { path: '/', consent: 'allowed', visitorId, pins: [], facts: { device } },
                    Date.now(), { groups: [...groups] })!);
            const start = (ruleId: string, scope: object) => write(DEPLOYMENT_VERSION_START_ACTION_ID_V1, {
                ruleId, shares: [{ versionId: 'original', percent: 50 }, { versionId: 'kept', percent: 50 }],
                newVisitorsUntilMs: null, resultOnMs: null, ...scope,
            });

            const scope = mode === 'Group on everyone' ? { groupIds: [group.id] } : { visitors: { device: 'phones' } };
            const assignments = [true, mode === 'phones on everyone', mode === 'Group on everyone'];
            const before = groupRule ? ['group-version', 'original', 'group-version'] : ['original', 'original', 'original'];
            expect(answers(await read()).map(a => a.versionId)).toEqual(before);
            await start(groupRule ? 'group-rule' : 'original', scope);
            expect(answers(await read()).map(a => !!a.assignment)).toEqual(assignments);
            await write(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, { versionId: 'kept' });
            const kept = await read();
            expect(answers(kept).map(a => a.versionId)).toEqual(before.map((prior, index) => assignments[index] ? 'kept' : prior));
            if (!groupRule) return;

            const explain = async (groupIds: string[]) => {
                const response = await app.inject({ method: 'POST',
                    url: `/v1/deployments/environments/${environmentId}/versions/explanation`,
                    headers: { authorization: `Bearer ${token}` },
                    payload: { serverId, key, path: '/', groupIds } });
                expect(response.statusCode, response.body).toBe(200);
                return response.json();
            };
            expect(await explain([group.id])).toMatchObject({ versionId: 'group-version' });
            await db.deploymentVersionAudienceGroup.create({ data: { environmentId, id: 'group-b', name: 'Group B' } });
            await start('group-rule', { groupIds: ['group-b'] });
            await write(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, { versionId: 'kept' });
            expect(await explain([group.id, 'group-b'])).toMatchObject({ versionId: 'kept', ruleId: (await read()).serving.test!.ruleId });
            expect(await explain([group.id])).not.toHaveProperty('ruleId');
            expect(await explain([])).toMatchObject({ versionId: 'original' });
            await start(kept.serving.test!.ruleId, {});
            expect(answers(await read()).map(a => !!a.assignment)).toEqual([true, false, false]);
        }, { authentication: 'real' });
    });

    it('serves the admitted test scope through reweight, Stop, Keep, and another round', async () => {
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId, requestKey: randomUUID(), name: 'Trade checkout', audience: [], repository,
            }));
            if (!source.ok) throw new Error('Expected a Project Source');
            const { environmentId, key, shares, newVisitorsUntilMs, resultOnMs } = scopedVisitorStartInput;
            await db.deploymentEnvironment.create({ data: { id: environmentId, projectSourceId: source.source.id,
                createdByAccountId: owner.id, protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                contentHeaderVersion: 0, contentBodyVersion: 0 } });
            const groups = [{ id: 'trade', name: 'Trade customers' }];
            await db.deploymentVersionAudienceGroup.create({ data: { environmentId, id: 'trade', name: 'Trade customers' } });
            const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
            let revision: number | null = null;
            const send = async (id: DeploymentVersionWriteActionIdV1, input: object = {}, scope: object = {}) => {
                const bound = bindHomeDomainActionHttpRequestV1(id, { serverId, environmentId, key, expectedRevision: revision, ...input });
                return app.inject({ method: 'POST', url: bound.path, headers: { authorization: `Bearer ${token}` },
                    payload: { ...(bound.body as object), ...scope } });
            };
            const write = async (id: DeploymentVersionWriteActionIdV1, input: object = {}, scope: object = {}) => {
                const response = await send(id, input, scope);
                expect(response.statusCode, response.body).toBe(200);
                revision = DeploymentVersionWriteResultV1Schema.parse(response.json()).revision;
            };
            const read = async () => {
                const row = await db.deploymentVersion.findUniqueOrThrow({ where: { environmentId_key: { environmentId, key } } });
                return { key, revision: row.revision, serving: DeploymentVersionServingV1Schema.parse(row.serving) };
            };
            const rules = [{ id: 'rollout', kind: 'share', percent: 50, versionId: 'a', off: false },
                { id: 'original', kind: 'everyone', versionId: 'original', off: false }];
            const publication = { originalVersionId: 'original', allowedOrigins: [], rules,
                versions: ['original', 'a', 'c'].map(id => ({ id, value: { kind: 'text', text: id } })) };
            await write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { serving: publication });

            const timing = { newVisitorsUntilMs, resultOnMs };
            const start = (scope?: object, weights = shares) => write(DEPLOYMENT_VERSION_START_ACTION_ID_V1,
                { ruleId: 'original', shares: weights, ...timing }, scope);
            const stop = () => write(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1);
            const keep = (versionId: string) => write(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, { versionId });
            const before = await read();
            const visits = Array.from({ length: 1_000 }, (_, i) => ({ path: '/', consent: 'allowed' as const, visitorId: `trade-${i}`, pins: [] }));
            const decide = (row: Awaited<ReturnType<typeof read>>, visitor: DeploymentVersionAnswerInputV1, member = false) =>
                decideDeploymentVersionV1(row, visitor, Date.now(), { groups: member ? groups : [] })!;

            expect(revision).toBe(scopedVisitorStartInput.expectedRevision);
            const { participation, groupIds, ...startInput } = scopedVisitorStartInput;
            await write(DEPLOYMENT_VERSION_START_ACTION_ID_V1, startInput, { participation, groupIds });
            const restricted = await read();
            expect(restricted.serving.test).toMatchObject({ ruleId: 'original', shares, participation: 10, groupIds: ['trade'] });
            const answers = visits.map(visit => decide(restricted, visit, true));
            const assigned = answers.flatMap((answer, index) => answer.assignment ? [index] : []);
            expect(assigned.length).toBeGreaterThan(65);
            expect(assigned.length).toBeLessThan(140);
            const inside = visits[assigned[0]!]!;
            const pin = answers[assigned[0]!]!.assignment!;
            const outside = visits.find(visit => !decide(restricted, visit, true).assignment && decide(before, visit).versionId === 'a')!;
            const appToken = (await auth.createApiToken({
                accountId: owner.id, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(owner.id, 'Flag answers'),
                grant: buildApiTokenDeploymentVersionAnswerGrantV1(environmentId),
            })).token;
            const answer = async (visitor: DeploymentVersionAnswerInputV1, member = false) => {
                const response = await app.inject({ method: 'POST', url: `/v1/deployments/environments/${environmentId}/versions/answer`,
                    headers: member ? { authorization: `Bearer ${appToken}` } : {},
                    payload: member ? { ...visitor, audience: { groups } } : visitor });
                expect(response.statusCode, response.body).toBe(200);
                return DeploymentVersionAnswerV1Schema.parse(response.json()).versions.find(item => item.key === key)!;
            };
            expect(await answer(inside)).toMatchObject({ versionId: decide(before, inside).versionId });
            expect(await answer(inside)).not.toHaveProperty('assignment');
            for (let visit = 0; visit < 2; visit += 1) {
                expect((await answer({ ...inside, pins: [pin] }, true)).assignment).toEqual(pin);
                const served = await answer({ ...outside, pins: [pin] }, true);
                expect(served.versionId).toBe('a');
                expect(served).not.toHaveProperty('assignment');
            }
            const reweighted = [{ versionId: 'original', percent: 45 }, { versionId: 'a', percent: 55 }];
            for (const scope of [{ participation: 20 }, { groupIds: ['others'] }]) {
                const refused = await send(DEPLOYMENT_VERSION_START_ACTION_ID_V1, { ruleId: 'original', shares: reweighted, ...timing }, scope);
                expect(refused.statusCode, refused.body).toBe(400);
            }
            await start(undefined, reweighted);
            const changed = await read();
            expect(changed.serving.test).toMatchObject({ participation: 10, groupIds: ['trade'] });
            expect(visits.flatMap((visit, index) => decide(changed, visit, true).assignment ? [index] : [])).toEqual(assigned);
            expect(decide(changed, { ...inside, pins: [pin] }, true).retainedPin).toEqual(pin);
            expect((await answer({ ...inside, pins: [pin] }, true)).versionId).toBe(pin.versionId);
            const stillOutside = await answer({ ...outside, pins: [pin] }, true);
            expect(stillOutside.versionId).toBe('a');
            expect(stillOutside).not.toHaveProperty('assignment');
            await stop();
            expect((await read()).serving.rules).toEqual(before.serving.rules);

            await start();
            const everyone = await read();
            expect(everyone.serving.test).toMatchObject({ ruleId: 'original', shares });
            expect(everyone.serving.test).not.toHaveProperty('participation');
            expect(everyone.serving.test).not.toHaveProperty('groupIds');
            expect(visits.every(visit => decide(everyone, visit).assignment)).toBe(true);
            await stop();

            await start({ groupIds: ['trade'] });
            const groupOnly = await read();
            expect(groupOnly.serving.test).toMatchObject({ ruleId: 'original', shares, groupIds: ['trade'] });
            expect(groupOnly.serving.test).not.toHaveProperty('participation');
            expect((await answer(inside, true)).assignment).toBeDefined();
            expect(await answer(inside)).not.toHaveProperty('assignment');
            await stop();

            await start({ participation: 10 });
            expect((await read()).serving.test).toMatchObject({ ruleId: 'original', shares, participation: 10 });
            const ordinaryOriginal = visits.find(visit => decide(before, visit).versionId === 'original')!;
            await keep('a');
            const kept = await read();
            expect((await answer(ordinaryOriginal)).versionId).toBe('a');
            expect(kept.serving.rules).toEqual([
                { ...rules[0], kept: true }, { ...rules[1], versionId: 'a', kept: true },
            ]);
            const afterKeepShares = [{ versionId: 'a', percent: 50 }, { versionId: 'c', percent: 50 }];
            await start(undefined, afterKeepShares);
            await stop();
            expect((await answer(ordinaryOriginal)).versionId).toBe('a');

            await start({ groupIds: ['trade'] }, afterKeepShares);
            await keep('c');
            const groupKept = await read();
            expect((await answer(ordinaryOriginal, true)).versionId).toBe('c');
            expect((await answer(ordinaryOriginal)).versionId).toBe('a');
            expect(groupKept.serving.rules.find(rule => rule.id === groupKept.serving.test?.ruleId))
                .toMatchObject({ within: { scopes: [{ groupIds: ['trade'] }] }, kept: true });
            await start({ visitors: { campaign: 'launch' } }, afterKeepShares);
            const campaignTest = await read();
            expect(campaignTest.serving.test).toMatchObject({ visitors: { campaign: 'launch' } });
            const launch = { ...ordinaryOriginal, facts: { device: 'phones' as const, source: 'newsletter', campaign: 'launch' } };
            const other = { ...outside, facts: { device: 'computers' as const, source: 'newsletter', campaign: 'other' } };
            const first = await answer(launch);
            expect(first.assignment).toBeDefined();
            expect(await answer({ ...launch, path: '/next', pins: [first.assignment!] })).toMatchObject({ assignment: first.assignment });
            expect(await answer({ ...other, pins: [first.assignment!] })).not.toHaveProperty('assignment');
            expect(await answer({ ...launch, consent: 'refused', pins: [first.assignment!] })).not.toHaveProperty('assignment');
            await keep('c');
            expect((await answer(launch)).versionId).toBe('c');
            expect((await answer(other)).versionId).toBe('a');
            const saved = (await read()).serving.test!;
            expect(saved).toMatchObject({ visitors: { campaign: 'launch' }, state: 'kept' });
            await write(DEPLOYMENT_VERSION_START_ACTION_ID_V1,
                { ruleId: saved.ruleId, shares: afterKeepShares, ...timing }, { visitors: saved.visitors });
            expect((await read()).serving.test).toMatchObject({ round: saved.round + 1, fallbackVersionId: 'c' });
            expect((await answer(launch)).assignment).toBeDefined();
            expect((await answer(other)).assignment).toBeUndefined();
            await stop();
            await start(undefined, afterKeepShares);
            expect((await read()).serving.test?.fallbackVersionId).toBe('a');
            await stop();
            expect((await answer(ordinaryOriginal)).versionId).toBe('a');
        }, { authentication: 'real' });
    });

    it('counts an existing flag share in the test and restores the same visitors on Stop', async () => {
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId, requestKey: randomUUID(), name: 'Checkout rollout', audience: [], repository,
            }));
            if (!source.ok) throw new Error('Expected a Project Source');
            const scope = { projectSourceId: source.source.id, createdByAccountId: owner.id, protection: 'nonProduction',
                purpose: 'standard', deployerMode: 'managers', contentHeaderVersion: 0, contentBodyVersion: 0 };
            const environment = await db.deploymentEnvironment.create({ data: { ...scope, id: 'flag-test-environment' } });
            const other = await db.deploymentEnvironment.create({ data: { ...scope, id: 'flag-other-environment' } });
            const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
            const request = (id: DeploymentVersionWriteActionIdV1 | typeof DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, input: object) => {
                const bound = bindHomeDomainActionHttpRequestV1(id, { serverId, ...input });
                return app.inject({ method: 'POST', url: bound.path,
                    headers: { authorization: `Bearer ${token}` }, payload: bound.body as object });
            };
            const action = async (...args: Parameters<typeof request>) => {
                const result = await request(...args);
                expect(result.statusCode, result.body).toBe(200);
                return result.json();
            };
            const write = async (id: DeploymentVersionWriteActionIdV1, input: object, environmentId = environment.id) =>
                DeploymentVersionWriteResultV1Schema.parse(await action(id, { environmentId, key, ...input })).revision;
            const read = async (environmentId = environment.id) => {
                const list = DeploymentVersionListResultV1Schema.parse(await action(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1,
                    { projectSourceId: source.source.id }));
                const item = list.items.find(item => item.mayChange && item.environmentId === environmentId && item.key === key);
                if (!item?.mayChange || !item.serving) throw new Error('Expected the published flag');
                return { key, revision: item.revision, serving: item.serving };
            };
            const rules = [
                { id: 'us', kind: 'team', versionId: 'side', off: false },
                { id: 'person', kind: 'person', personIds: ['p1'], versionId: 'side', off: false },
                { id: 'group', kind: 'group', groupIds: ['paid'], versionId: 'side', off: false },
                { id: 'rollout', kind: 'share', percent: 10, versionId: 'new', off: false },
                { id: 'rest', kind: 'everyone', versionId: 'original', off: false },
            ];
            const serving = {
                originalVersionId: 'original', allowedOrigins: [], rules,
                versions: ['original', 'new', 'side'].map(id => ({ id, value: { kind: 'text', text: id } })),
            };
            let revision = await write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { expectedRevision: null, serving });
            await write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { expectedRevision: null, serving }, other.id);
            const timed = await db.deploymentEnvironment.create({ data: { ...scope, id: 'flag-timed-environment' } });
            const timedRevision = await write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { expectedRevision: null, serving }, timed.id);
            const dayMs = 86_400_000;
            const stageDraft = async () => {
                const title = 'Checkout comparison';
                const encode = (value: object) => Buffer.from(encodePlainArtifactStoredContent(value), 'base64');
                const result = await createArtifact({ artifactId: randomUUID(), actorUserId: owner.id,
                    header: encode({ kind: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, environmentId: timed.id, title }),
                    body: encode({ body: JSON.stringify({ title, sentence: null, choices: [] }) }),
                    dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
                });
                if (!result.ok) throw new Error(result.error);
                const { id: artifactId, headerVersion, bodyVersion } = result.artifact;
                return { artifactId, headerVersion, bodyVersion };
            };
            const content = await stageDraft();
            const relativeStart = { environmentId: timed.id, key, expectedRevision: timedRevision + 1, ruleId: 'rest',
                publication: { expectedRevision: timedRevision, serving },
                shares: [{ versionId: 'original', percent: 90 }, { versionId: 'new', percent: 10 }],
                newVisitorsUntilMs: null, resultOnMs: null,
                firstRoundDuration: { enrollmentMs: dayMs, readingDelayMs: 0, totalMs: dayMs },
            };
            const first = DeploymentVersionStartResultV1Schema.parse(await action(DEPLOYMENT_VERSION_START_ACTION_ID_V1, { ...relativeStart, content }));
            const test = (await read(timed.id)).serving.test!;
            expect(test).toMatchObject({ resultOnMs: test.startedAtMs + dayMs,
                newVisitorsUntilMs: test.startedAtMs + dayMs, endsAtMs: test.startedAtMs + dayMs });
            expect(first).toMatchObject({ endsAtMs: test.startedAtMs + dayMs, readingAt: new Date(test.startedAtMs + dayMs).toISOString() });
            const replay = await request(DEPLOYMENT_VERSION_START_ACTION_ID_V1, { ...relativeStart, content: await stageDraft() });
            expect.soft(replay.statusCode, replay.body).toBe(200);
            expect.soft(DeploymentVersionStartResultV1Schema.safeParse(replay.json())).toMatchObject({ success: true, data: first });
            const differentShare = await request(DEPLOYMENT_VERSION_START_ACTION_ID_V1, {
                ...relativeStart, content: await stageDraft(),
                shares: [{ versionId: 'original', percent: 80 }, { versionId: 'new', percent: 20 }],
            });
            expect(differentShare.statusCode, differentShare.body).toBe(409);
            expect(differentShare.json()).toMatchObject({ error: 'deployment_conflict' });
            const retained = await db.deploymentVersion.findUniqueOrThrow({ where: { environmentId_key: { environmentId: timed.id, key } } });
            expect(retained).toMatchObject({ revision: first.revision, contentArtifactId: content.artifactId,
                serving: { test: { id: test.id, round: 1, state: 'running', allocationRevision: first.revision, shares: relativeStart.shares } } });
            await write(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, { expectedRevision: first.revision, allocationRevision: first.allocationRevision }, timed.id);
            expect((await read(timed.id)).serving.test?.state).toBe('stopped');
            const visit = (visitorId: string) => ({ path: '/', consent: 'allowed' as const, visitorId, pins: [] });
            const sample = Array.from({ length: 10_000 }, (_, i) => visit(`checkout-${i}`));
            const draw = (row: Awaited<ReturnType<typeof read>>) => {
                const now = Date.now();
                return sample.map(visitor => decideDeploymentVersionV1(row, visitor, now)!);
            };
            const newSide = (answers: ReturnType<typeof draw>) => answers.flatMap((answer, i) => answer.versionId === 'new' ? [i] : []);
            const before = newSide(draw(await read()));
            expect(before.length).toBeGreaterThan(900);
            expect(before.length).toBeLessThan(1100);
            const start = async (percent: number, ruleId = 'rest', extraShares: { versionId: string; percent: number }[] = []) => {
                revision = await write(DEPLOYMENT_VERSION_START_ACTION_ID_V1, { expectedRevision: revision, ruleId,
                    shares: [{ versionId: 'original', percent: 100 - percent - extraShares.reduce((sum, share) => sum + share.percent, 0) },
                        { versionId: 'new', percent }, ...extraShares], newVisitorsUntilMs: null, resultOnMs: null });
                return read();
            };
            const atTen = await start(10);
            const tenAnswers = draw(atTen);
            const ten = newSide(tenAnswers);
            expect(ten.length, 'Start at 10% should preserve the size of the rollout').toBe(before.length);
            expect(ten).toEqual(before);
            expect(tenAnswers.filter(answer => answer.assignment?.versionId === 'new')).toHaveLength(ten.length);
            expect(tenAnswers.filter(answer => answer.assignment?.versionId === 'original')).toHaveLength(10_000 - ten.length);

            const enrolled = sample[ten[0]!]!;
            const pin = tenAnswers[ten[0]!]!.assignment!;
            const httpAnswer = async (visitor: DeploymentVersionAnswerInputV1, environmentId = environment.id) => {
                const response = await app.inject({ method: 'POST',
                    url: `/v1/deployments/environments/${environmentId}/versions/answer`, payload: visitor });
                expect(response.statusCode, response.body).toBe(200);
                return DeploymentVersionAnswerV1Schema.parse(response.json()).versions[0]!;
            };
            expect(await httpAnswer(enrolled)).toMatchObject({ versionId: 'new', assignment: pin });
            expect(await httpAnswer(enrolled, other.id)).not.toHaveProperty('assignment');
            for (const consent of ['unknown', 'refused'] as const) {
                expect(await httpAnswer({ ...enrolled, consent })).toMatchObject({ versionId: 'original' });
                expect(await httpAnswer({ ...enrolled, consent })).not.toHaveProperty('assignment');
            }
            for (const audience of [{ team: true, groups: [] }, { personId: 'p1', groups: [] }, { groups: [{ id: 'paid', name: 'Paid' }] }]) {
                const answer = decideDeploymentVersionV1(atTen, enrolled, Date.now(), audience);
                expect(answer?.versionId).toBe('side');
                expect(answer?.assignment).toBeUndefined();
            }

            revision = await write(DEPLOYMENT_VERSION_PAUSE_ACTION_ID_V1, { expectedRevision: revision, enrollmentPaused: true });
            const newcomerWhilePaused = await httpAnswer(enrolled);
            expect(newcomerWhilePaused).toMatchObject({ versionId: 'original' });
            expect(newcomerWhilePaused).not.toHaveProperty('assignment');
            expect(await httpAnswer({ ...enrolled, pins: [pin] })).toMatchObject({ versionId: 'new' });
            revision = await write(DEPLOYMENT_VERSION_PAUSE_ACTION_ID_V1, { expectedRevision: revision, enrollmentPaused: false });
            expect(await httpAnswer(enrolled)).toMatchObject({ versionId: 'new' });

            const fifty = newSide(draw(await start(50)));
            const atFive = await start(5);
            const five = newSide(draw(atFive));
            expect(fifty.length).toBeGreaterThan(4800);
            expect(fifty.length).toBeLessThan(5200);
            const fiftySet = new Set(fifty);
            expect(ten.every(index => fiftySet.has(index))).toBe(true);
            const tenSet = new Set(ten);
            expect(five.every(index => tenSet.has(index))).toBe(true);
            expect(five.length).toBeGreaterThan(430);
            expect(five.length).toBeLessThan(570);
            const removed = ten.find(index => !five.includes(index))!;
            expect(await httpAnswer({ ...sample[removed]!, pins: [tenAnswers[removed]!.assignment!] }))
                .toMatchObject({ versionId: 'new', retainedPin: { versionId: 'new' } });
            await write(DEPLOYMENT_VERSION_START_ACTION_ID_V1, { expectedRevision: 1, ruleId: 'rest',
                shares: [{ versionId: 'original', percent: 95 }, { versionId: 'new', percent: 5 }],
                newVisitorsUntilMs: null, resultOnMs: null }, other.id);
            const otherAnswer = await httpAnswer({ ...sample[removed]!, pins: [tenAnswers[removed]!.assignment!] }, other.id);
            expect(otherAnswer).toMatchObject({ versionId: 'original', assignment: { versionId: 'original' } });
            expect(otherAnswer.assignment?.testId).not.toBe(pin.testId);
            console.info(`10,000 draws: before=${before.length}, 10%=${ten.length}, 50%=${fifty.length}, 5%=${five.length}`);

            const stop = async () => { revision = await write(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, { expectedRevision: revision }); };
            await stop();
            expect(newSide(draw(await read()))).toEqual(before);
            expect(await httpAnswer({ ...enrolled, pins: [pin] })).not.toHaveProperty('assignment');
            expect(await httpAnswer(sample[removed]!, other.id)).toEqual(otherAnswer);

            const multiple = draw(await start(10, 'rest', [{ versionId: 'side', percent: 10 }]));
            expect(multiple.filter(answer => answer.assignment)).toHaveLength(10_000 - before.length);
            expect(multiple[before[0]!]!.assignment).toBeUndefined();
            await stop();
            // The ordinary Stop turns off the tested rule. Restore it before testing a different audience.
            revision = await write(DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, { expectedRevision: revision, rules });
            const inside = draw(await start(50, 'rollout'));
            const countedInside = inside.filter(answer => answer.assignment);
            expect(countedInside).toHaveLength(before.length);
            expect(countedInside.some(answer => answer.versionId === 'new')).toBe(true);
            expect(countedInside.some(answer => answer.versionId === 'original')).toBe(true);
            await stop();
            revision = await write(DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, { expectedRevision: revision, rules });
            const grouped = await start(50, 'group');
            expect(newSide(draw(grouped))).toEqual(before);
            const groupedDecision = decideDeploymentVersionV1(grouped, enrolled, Date.now(), { groups: [{ id: 'paid', name: 'Paid' }] });
            expect(groupedDecision).toMatchObject({ assignment: { visitorId: expect.any(String) }, groupName: 'Paid' });
            expect(groupedDecision?.assignment?.visitorId).not.toBe(enrolled.visitorId);
            await stop();
            revision = await write(DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, { expectedRevision: revision, rules });
            await start(10);
            revision = await write(DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1, { expectedRevision: revision });
            expect(newSide(draw(await read()))).toEqual([]);
            expect(await httpAnswer({ ...enrolled, pins: [pin] })).toMatchObject({ versionId: 'original' });
            expect(await httpAnswer({ ...enrolled, pins: [pin] })).not.toHaveProperty('assignment');

            revision = await write(DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, { expectedRevision: revision, rules });
            await start(10);
            await write(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, { expectedRevision: revision, versionId: 'original' });
            expect(newSide(draw(await read()))).toEqual([]);
        }, { authentication: 'real' });
    });

    it('shows a Team member only the changes they can publish, then withdraws access when membership ends', async () => {
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const tester = await db.account.create({ data: { encryptionMode: 'plain' } });
            const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
            const team = await db.team.create({ data: { name: 'Visitors Team' } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
            const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: tester.id, role: 'member' } });
            const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId, owner: { kind: 'team', teamId: team.id }, requestKey: randomUUID(), name: 'Team Site', audience: [], repository,
            }));
            if (!source.ok) throw new Error('Expected a Team Project Source');
            const scope = { projectSourceId: source.source.id, createdByAccountId: owner.id,
                purpose: 'standard', contentHeaderVersion: 0, contentBodyVersion: 0 };
            const testEnvironment = await db.deploymentEnvironment.create({ data: { ...scope, protection: 'nonProduction', deployerMode: 'members' } });
            const production = await db.deploymentEnvironment.create({ data: { ...scope, protection: 'production', deployerMode: 'managers' } });
            const closedEmpty = await db.deploymentEnvironment.create({ data: { ...scope, protection: 'production', deployerMode: 'managers' } });
            const serving = {
                versions: [{ id: 'plain', value: { kind: 'text', text: 'Other Environment content' } }],
                originalVersionId: 'plain', rules: [], allowedOrigins: [],
            };
            const ownerToken = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
            const testerToken = await createAccountTokenForTests(tester.id, { kind: 'account', authority: 'present_user' });
            const outsiderToken = await createAccountTokenForTests(outsider.id, { kind: 'account', authority: 'present_user' });
            const action = (id: DeploymentVersionWriteActionIdV1 | typeof DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, input: object, bearer: string) => {
                const bound = bindHomeDomainActionHttpRequestV1(id, { serverId, ...input });
                return app.inject({ method: 'POST', url: bound.path,
                    headers: { authorization: `Bearer ${bearer}` }, payload: bound.body as object });
            };
            for (const [environmentId, key] of [[testEnvironment.id, 'test-copy'], [production.id, 'prod-copy']]) {
                const saved = await action(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { environmentId, key, expectedRevision: null, serving }, ownerToken);
                expect(saved.statusCode, saved.body).toBe(200);
            }
            const list = (bearer: string) => action(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, { projectSourceId: source.source.id }, bearer);
            const listed = await list(testerToken);
            expect(listed.statusCode, listed.body).toBe(200);
            expect(listed.json().items.find((item: { environmentId: string }) => item.environmentId === testEnvironment.id))
                .toMatchObject({ key: 'test-copy', mayChange: true, serving: { originalVersionId: 'plain' } });
            expect(listed.json().items.find((item: { environmentId: string }) => item.environmentId === production.id))
                .toEqual({ environmentId: production.id, mayChange: false });
            expect(listed.json().items).toContainEqual({ environmentId: closedEmpty.id, mayChange: false });
            expect((await list(outsiderToken)).statusCode).toBe(404);
            await db.teamMembership.delete({ where: { id: membership.id } });
            expect((await list(testerToken)).statusCode).toBe(404);
        }, { authentication: 'real' });
    });

    it.each(['save followed by a decision', 'an unavailable notice recipient'] as const)('answers a Test deployer and their agent after %s', async (scenario) => {
        await withAuthenticatedTestApp(app => {
            registerDeploymentRoutes(app);
            artifactsRoutes(app);
        }, async app => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain', name: 'Nora' } });
            const admin = await db.account.create({ data: { encryptionMode: 'plain', name: 'Rae' } });
            const asker = await db.account.create({ data: { encryptionMode: 'plain', name: 'Sam' } });
            const outsider = await db.account.create({ data: { encryptionMode: 'plain', name: 'Lee' } });
            const team = await db.team.create({ data: { name: 'Visitors Team' } });
            await db.teamMembership.createMany({ data: [
                { teamId: team.id, accountId: owner.id, role: 'owner' },
                { teamId: team.id, accountId: admin.id, role: 'admin' },
                { teamId: team.id, accountId: asker.id, role: 'member' },
            ] });
            const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId, owner: { kind: 'team', teamId: team.id }, requestKey: randomUUID(), name: 'Team Site', audience: [], repository,
            }));
            if (!source.ok) throw new Error('Expected a Team Project Source');
            const projectSourceId = source.source.id;
            const scope = { projectSourceId, createdByAccountId: owner.id,
                purpose: 'standard', contentHeaderVersion: 0, contentBodyVersion: 0 };
            const testEnvironment = await db.deploymentEnvironment.create({ data: { ...scope, protection: 'nonProduction', deployerMode: 'members' } });
            const production = await db.deploymentEnvironment.create({ data: { ...scope, protection: 'production', deployerMode: 'managers' } });
            const person = (accountId: string) => createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user' });
            const ownerToken = await person(owner.id);
            const adminToken = await person(admin.id);
            const askerToken = await person(asker.id);
            const outsiderToken = await person(outsider.id);
            const agentToken = await createAccountTokenForTests(asker.id, { kind: 'terminal', authority: 'account_automation' });
            const request = (url: string, payload: object, bearer: string) => app.inject({
                method: 'POST', url, headers: { authorization: `Bearer ${bearer}` }, payload,
            });
            const flag = 'offer%/new';
            const second = 'also-shared';
            const onlyInProduction = 'production-only';
            const save = (environmentId: string, key: string, expectedRevision: number | null) => {
                const bound = bindHomeDomainActionHttpRequestV1(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1,
                    { serverId, environmentId, key, expectedRevision, serving: {
                        originalVersionId: 'original', versions: [{ id: 'original', value: { kind: 'text',
                            text: expectedRevision === null ? 'Private draft title' : 'Changed private draft title' } }],
                        rules: [], allowedOrigins: [],
                    } });
                return request(bound.path, bound.body as object, ownerToken);
            };
            for (const [environment, keys] of [[testEnvironment, [flag, second]], [production, [flag, second, onlyInProduction]]] as const) {
                for (const key of keys) {
                    const response = await save(environment.id, key, null);
                    expect(response.statusCode, response.body).toBe(200);
                }
            }

            const access = await request('/v1/deployments/environments/access',
                { serverId, environmentIds: [production.id], includeDeployNames: true }, askerToken);
            expect(access.statusCode, access.body).toBe(200);
            expect(access.json().items).toEqual([{ environmentId: production.id, read: true, deploy: false, askNames: ['Nora', 'Rae'] }]);

            const ask = (key: string, bearer = askerToken, environmentId = production.id) => {
                const bound = bindHomeDomainActionHttpRequestV1(DEPLOYMENT_VERSION_ASK_ACTION_ID_V1, { serverId, environmentId, key });
                return request(bound.path, bound.body as object, bearer);
            };
            const asked = await ask(flag);
            expect(asked.statusCode, asked.body).toBe(200);
            expect(asked.json()).toEqual({ status: 'asked' });

            const reopened = async () => {
                const response = await request('/v1/deployments/versions/list', { serverId, projectSourceId, includeAskable: true }, askerToken);
                expect(response.statusCode, response.body).toBe(200);
                return DeploymentVersionListResultV1Schema.parse(response.json()).items.filter(item => !item.mayChange).find(item => item.environmentId === production.id);
            };
            expect(await reopened()).toEqual({ environmentId: production.id, mayChange: false,
                askable: [{ key: second }, { key: flag, asked: true }] });
            // The test observer is attached to the write pool. Exercise the same list owner there for its SQL count.
            statements.length = 0;
            observe = true;
            try {
                await inTx(tx => listDeploymentVersionsInTx(tx, asker.id, {}, { serverId, projectSourceId, includeAskable: true }));
                expect(statements.filter(sql => /\bRepeatKey\b/i.test(sql))).toHaveLength(1);
            } finally {
                observe = false;
            }
            const legacy = await request('/v1/deployments/versions/list', { serverId, projectSourceId }, askerToken);
            expect(legacy.statusCode, legacy.body).toBe(200);
            expect(legacy.json().items).toContainEqual({ environmentId: production.id, mayChange: false });

            const repeat = await ask(flag, agentToken);
            expect(repeat.statusCode, repeat.body).toBe(200);
            expect(repeat.json()).toEqual({ status: 'alreadyAsked' });
            const absent = await ask('unknown');
            expect(absent.statusCode, absent.body).toBe(403);
            expect(absent.json()).toEqual({ ok: false, error: 'deployment_access_denied' });
            for (const denied of [await ask(flag, outsiderToken), await ask(onlyInProduction),
                await ask(flag, ownerToken), await ask(flag, askerToken, testEnvironment.id)]) {
                expect([denied.statusCode, denied.json()]).toEqual([absent.statusCode, absent.json()]);
            }

            const notices = () => db.artifact.findMany({
                where: { kind: deriveArtifactStoredKindV1({ kind: 'account_notice.v1', title: flag }), accountId: { in: [owner.id, admin.id, asker.id, outsider.id] } }, select: { accountId: true, id: true },
            });
            const first = await notices();
            expect(first.map(item => item.accountId).sort()).toEqual([owner.id, admin.id].sort());
            for (const notice of first) {
                const read = await app.inject({ method: 'GET', url: `/v1/artifacts/${notice.id}`,
                    headers: { authorization: `Bearer ${notice.accountId === owner.id ? ownerToken : adminToken}` } });
                expect(read.statusCode, read.body).toBe(200);
                const stored = decodePlainArtifactStoredContent(read.json().header);
                expect(stored).toEqual({
                    v: 1, kind: 'account_notice.v1', title: flag, status: 'open', resolved: false,
                    source: { kind: 'host', topic: 'deployment_version_question' }, type: 'decision',
                    page: { kind: 'host', page: 'deployment_version_question', askerAccountId: asker.id,
                        environment: { serverId, projectSourceId, environmentId: production.id }, versionKey: flag },
                });
            }

            const effect = (key: string, expectedRevision: number) => {
                const bound = bindHomeDomainActionHttpRequestV1(DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1,
                    { serverId, environmentId: production.id, key, expectedRevision });
                return request(bound.path, bound.body as object, adminToken);
            };
            statements.length = 0;
            observe = true;
            try {
                const withoutQuestions = await effect(second, 1);
                expect(withoutQuestions.statusCode, withoutQuestions.body).toBe(200);
                expect(statements.filter(sql => /\bRepeatKey\b/i.test(sql))).toHaveLength(1);
            } finally {
                observe = false;
            }

            let revision = 1;
            let askedAfterSave;
            if (scenario === 'save followed by a decision') {
                const changed = await save(production.id, flag, revision);
                expect(changed.statusCode, changed.body).toBe(200);
                revision = DeploymentVersionWriteResultV1Schema.parse(changed.json()).revision;
                askedAfterSave = (await reopened())?.askable;
                expect((await ask(flag)).json()).toEqual({ status: 'alreadyAsked' });
                expect((await notices()).map(notice => notice.id).sort()).toEqual(first.map(notice => notice.id).sort());
            } else {
                // Both people can ask, but only one has a recipient that the Artifact writer can seal to.
                await db.teamMembership.create({ data: { teamId: team.id, accountId: outsider.id, role: 'member' } });
                await db.account.update({ where: { id: outsider.id }, data: { encryptionMode: 'e2ee' } });
                expect((await ask(flag, outsiderToken)).json()).toEqual({ status: 'asked' });
            }
            const previousNoticeIds = new Set((await notices()).map(item => item.id));
            const decided = await effect(flag, revision);
            expect(decided.statusCode, decided.body).toBe(200);
            expect(DeploymentVersionWriteResultV1Schema.parse(decided.json()).revision).toBe(revision + 1);
            expect((await effect(flag, revision)).statusCode).toBe(409);

            const answerNotices = (await notices()).filter(item => !previousNoticeIds.has(item.id));
            expect(answerNotices.map(item => item.accountId)).toEqual([asker.id]);
            const read = await app.inject({ method: 'GET', url: `/v1/artifacts/${answerNotices[0]!.id}`,
                headers: { authorization: `Bearer ${askerToken}` } });
            expect(read.statusCode, read.body).toBe(200);
            expect(decodePlainArtifactStoredContent(read.json().header)).toEqual({
                v: 1, kind: 'account_notice.v1', title: flag, status: 'open', resolved: false,
                source: { kind: 'host', topic: 'deployment_version_answer' }, type: 'update',
                page: { kind: 'host', page: 'deployment_version_answer', versionKey: flag, deciderAccountId: admin.id,
                    environment: { serverId, projectSourceId, environmentId: testEnvironment.id } },
            });
            if (scenario === 'save followed by a decision') {
                expect(askedAfterSave).toEqual([{ key: second }, { key: flag, asked: true }]);
            } else {
                expect((await ask(flag, outsiderToken)).json()).toEqual({ status: 'alreadyAsked' });
            }
            expect((await ask(flag)).json()).toEqual({ status: 'asked' });
        }, { authentication: 'real' });
    });

    it('keeps a new version saved without rules on the original until the person starts its test', async () => {
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId, requestKey: randomUUID(), name: 'Signup test', audience: [], repository,
            }));
            if (!source.ok) throw new Error('Expected a Project Source');
            const environment = await db.deploymentEnvironment.create({ data: {
                projectSourceId: source.source.id, createdByAccountId: owner.id, protection: 'nonProduction',
                purpose: 'standard', deployerMode: 'managers', contentHeaderVersion: 0, contentBodyVersion: 0,
            } });
            const person = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
            const agent = await createAccountTokenForTests(owner.id, { kind: 'terminal', authority: 'account_automation' });
            const action = (id: DeploymentVersionWriteActionIdV1 | typeof DEPLOYMENT_VERSION_LIST_ACTION_ID_V1,
                input: object, bearer = person) => {
                const bound = bindHomeDomainActionHttpRequestV1(id, { serverId, ...input });
                return app.inject({ method: 'POST', url: bound.path,
                    headers: { authorization: `Bearer ${bearer}` }, payload: bound.body as object });
            };
            const version = { key, environmentId: environment.id };
            const listVersion = async () => {
                const result = await action(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, { projectSourceId: source.source.id });
                expect(result.statusCode, result.body).toBe(200);
                return DeploymentVersionListResultV1Schema.parse(result.json()).items.find(item =>
                    item.environmentId === environment.id && item.mayChange && item.key === key);
            };
            const visit = async () => {
                const result = await app.inject({ method: 'POST',
                    url: `/v1/deployments/environments/${environment.id}/versions/answer`,
                    payload: { path: '/', consent: 'allowed', visitorId: 'visitor-before-start' } });
                expect(result.statusCode, result.body).toBe(200);
                return DeploymentVersionAnswerV1Schema.parse(result.json()).versions;
            };
            const draft = await action(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { ...version, expectedRevision: null,
                draft: { title: 'Signup wording', sentence: null, choices: [] } });
            expect(draft.statusCode, draft.body).toBe(200);
            const draftRevision = DeploymentVersionWriteResultV1Schema.parse(draft.json()).revision;
            expect(await listVersion()).toMatchObject({ revision: draftRevision, serving: null });
            expect(await visit()).toEqual([]);

            const original = { id: 'original', value: { kind: 'text', text: 'Sign up' } };
            const built = { id: 'built', value: { kind: 'text', text: 'Join now' } };
            const serving = { originalVersionId: original.id, versions: [original, built], rules: [], allowedOrigins: [] };
            const saved = await action(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { ...version, expectedRevision: draftRevision, serving }, agent);
            expect(saved.statusCode, saved.body).toBe(200);
            const savedRevision = DeploymentVersionWriteResultV1Schema.parse(saved.json()).revision;
            const unstarted = await listVersion();
            const fallback = { id: original.id, versionId: original.id, kind: 'everyone', off: false };
            expect(unstarted).toMatchObject({ revision: savedRevision, serving: { test: null, originalVersionId: original.id } });
            expect.soft(unstarted?.mayChange && unstarted.serving?.rules).toEqual([fallback]);
            expect(await visit()).toEqual([{ key, revision: savedRevision, versionId: original.id, value: original.value }]);

            const started = await action(DEPLOYMENT_VERSION_START_ACTION_ID_V1, {
                ...version, expectedRevision: savedRevision,
                ruleId: unstarted?.mayChange ? unstarted.serving?.rules[0]?.id : undefined,
                shares: [{ versionId: original.id, percent: 0 }, { versionId: built.id, percent: 100 }],
                newVisitorsUntilMs: null, resultOnMs: null,
            });
            expect(started.statusCode, started.body).toBe(200);
            const startedRevision = DeploymentVersionWriteResultV1Schema.parse(started.json()).revision;
            expect(await visit()).toMatchObject([{ key, revision: startedRevision, versionId: built.id, value: built.value,
                assignment: { versionId: built.id } }]);

            const stopped = await action(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, { ...version, expectedRevision: startedRevision });
            expect(stopped.statusCode, stopped.body).toBe(200);
            const stoppedRevision = DeploymentVersionWriteResultV1Schema.parse(stopped.json()).revision;
            const cleared = await action(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { ...version, expectedRevision: stoppedRevision, serving });
            expect(cleared.statusCode, cleared.body).toBe(200);
            expect(await listVersion()).toMatchObject({ serving: { rules: [] } });
        }, { authentication: 'real' });
    });

    it('mints a plain answer key with current deploy authority and refuses withdrawn access at the next question', async () => {
        await withAuthenticatedTestApp(app => {
            registerDeploymentRoutes(app);
            registerAccountApiTokenManagementRoutes(app);
        }, async app => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const tester = await createEnrolledE2eeFixtureAccount();
            const team = await db.team.create({ data: { name: 'Answer Key Team' } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
            const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: tester.id, role: 'member' } });
            const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId, owner: { kind: 'team', teamId: team.id }, requestKey: randomUUID(), name: 'Answer Key Site', audience: [], repository,
            }));
            if (!source.ok) throw new Error('Expected a Team Project Source');
            const scope = { projectSourceId: source.source.id, createdByAccountId: owner.id,
                purpose: 'standard', contentHeaderVersion: 0, contentBodyVersion: 0 };
            const environment = await db.deploymentEnvironment.create({ data: { ...scope, protection: 'nonProduction', deployerMode: 'members' } });
            const production = await db.deploymentEnvironment.create({ data: { ...scope, protection: 'production', deployerMode: 'managers' } });
            const appSignIn = await db.accountSignIn.create({ data: { accountId: tester.id, kind: 'account', method: 'qr' } });
            const signedIn = await auth.createToken(tester.id, undefined, { kind: 'account', authority: 'present_user', signIn: { existing: appSignIn.id } });
            const tokenId = randomUUID();
            const grant = buildApiTokenDeploymentVersionAnswerGrantV1(environment.id);
            const otherGrant = buildApiTokenDeploymentVersionAnswerGrantV1(production.id);
            const request = (url: string, payload: object, bearer = signedIn) => app.inject({
                method: 'POST', url, headers: { authorization: `Bearer ${bearer}` }, payload,
            });
            const label = await prepareCurrentE2eeAccountApiTokenLabel(tester.id, tokenId, 'Answer key');
            const wrappingSecret = randomBytes(32);
            const recipient = await createApiTokenEmbedSessionRecipientV1(wrappingSecret);
            const recipientPublicKey = encodeBase64(recipient.publicKey, 'base64url');
            const access = { v: 3, serverIdentityId: serverId, contentPublicKey: encodeBase64(tester.content.publicKey),
                embedSessionRecipientPublicKey: recipientPublicKey,
                embedSessionRecipientBinding: await signEmbedSessionRecipientBindingV2({ contentRoot: tester.cliEncryption.contentRoot, randomBytes,
                    payload: { v: 2, homeId: serverId, accountId: tester.id, tokenId, recipientPublicKey,
                        grant, expiresAt: null, computers: [] },
                }),
            };
            const create = (payload: object, bearer?: string) => request(ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, payload, bearer);
            const createPayload = { tokenId, label, grant };
            const encrypted = await create({ ...createPayload, encryption: { access } });
            expect.soft(encrypted.statusCode).toBe(403);
            expect.soft(encrypted.json().error).toBe('credential_scope_denied');
            if (encrypted.statusCode === 200) await request(ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1, { tokenId });
            const deniedId = randomUUID();
            const denied = await create({ tokenId: deniedId, grant: otherGrant,
                label: await prepareCurrentE2eeAccountApiTokenLabel(tester.id, deniedId, 'Closed Environment key') });
            expect.soft(denied.statusCode).toBe(403);
            expect.soft(denied.json().error).toBe('credential_scope_denied');
            const created = await create(createPayload);
            expect(created.statusCode).toBe(200);
            const { token } = created.json();
            expect(token).toMatch(/^hap_v1_/);
            expect(created.json().apiToken.hasEncryptionAccess).toBe(false);
            expect(await db.accountApiToken.findUniqueOrThrow({ where: { id: tokenId }, select: { encryptionAccess: true } }))
                .toEqual({ encryptionAccess: null });
            const listed = await request(ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, {});
            expect(listed.statusCode).toBe(200);
            expect(listed.json().tokens).toContainEqual(expect.objectContaining({ tokenId, grant, hasEncryptionAccess: false }));

            const answer = (environmentId: string, bearer = token) => request(
                `/v1/deployments/environments/${environmentId}/versions/answer`,
                { path: '/', consent: 'refused', audience: { personId: 'visitor', groups: [] } }, bearer,
            );
            const multiId = randomUUID();
            const multi = await create({ tokenId: multiId,
                label: await prepareCurrentE2eeAccountApiTokenLabel(tester.id, multiId, 'Multi-Environment key'),
                grant: { ...grant, targets: { environments: [environment.id, production.id], sessions: [], machines: [] } },
            });
            expect(multi.statusCode).toBe(200);
            const multiToken = multi.json().token;
            expect((await answer(production.id, multiToken)).statusCode).toBe(403);
            await db.deploymentEnvironment.update({ where: { id: production.id }, data: { deployerMode: 'members' } });
            expect((await answer(production.id, multiToken)).statusCode).toBe(200);
            expect((await answer(production.id)).statusCode).toBe(403);
            const converted = await request(ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, { tokenId: multiId, grant: otherGrant });
            expect.soft([converted.statusCode, converted.json().error]).toEqual([403, 'credential_scope_denied']);
            expect((await create(createPayload, token)).statusCode).toBe(403);
            const widenedGrant = { ...grant,
                actions: { families: [], ids: [DEPLOYMENT_VERSION_ANSWER_GRANT_ID_V1, DEPLOYMENT_DEPLOY_ACTION_ID_V1] },
            };
            const childId = randomUUID();
            const child = await request(ACCOUNT_API_TOKEN_CHILDREN_CREATE_HTTP_PATH_V1, {
                tokenId: childId, label: await prepareCurrentE2eeAccountApiTokenLabel(tester.id, childId, 'Child'),
                expiresAt: new Date(Date.now() + 60_000).toISOString(), grant: widenedGrant,
            }, token);
            expect(child.statusCode).toBe(400);
            expect(child.json().error).toBe('api_token_child_invalid');
            const widened = await request(ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, { tokenId, grant: widenedGrant });
            expect.soft(widened.statusCode).toBe(403);
            expect.soft(widened.json().error).toBe('credential_scope_denied');

            expect((await answer(environment.id)).statusCode).toBe(200);
            await db.accountApiToken.update({ where: { id: tokenId }, data: { expiresAt: new Date(0) } });
            expect((await answer(environment.id)).statusCode).toBe(401);
            const replacementId = randomUUID();
            const replacement = await create({ tokenId: replacementId, grant,
                label: await prepareCurrentE2eeAccountApiTokenLabel(tester.id, replacementId, 'Replacement key') });
            expect(replacement.statusCode).toBe(200);
            const replacementToken = replacement.json().token;
            expect((await answer(environment.id, replacementToken)).statusCode).toBe(200);
            await db.teamMembership.delete({ where: { id: membership.id } });
            expect((await answer(environment.id, replacementToken)).statusCode).toBe(403);
            expect((await request(ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1, { tokenId: replacementId })).json()).toEqual({ revoked: true });
            expect((await answer(environment.id, replacementToken)).statusCode).toBe(401);
        }, { authentication: 'real' });
    });

    it('requires an answer key to carry the Team sign-in it needs for its first question', async () => {
        await withAuthenticatedTestApp(app => {
            registerDeploymentRoutes(app);
            registerAccountApiTokenManagementRoutes(app);
        }, async app => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const tester = await createEnrolledE2eeFixtureAccount();
            const team = await db.team.create({ data: { name: 'Restricted Answer Key Team' } });
            await db.teamMembership.createMany({ data: [
                { teamId: team.id, accountId: owner.id, role: 'owner' },
                { teamId: team.id, accountId: tester.id, role: 'member' },
            ] });
            const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId, owner: { kind: 'team', teamId: team.id }, requestKey: randomUUID(), name: 'Restricted Answer Key Site',
                audience: [], repository,
            }));
            if (!source.ok) throw new Error('Expected a Team Project Source');
            await db.team.update({ where: { id: team.id }, data: {
                authenticationPolicy: { v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }] },
            } });
            const scope = { projectSourceId: source.source.id, createdByAccountId: owner.id,
                purpose: 'standard', contentHeaderVersion: 0, contentBodyVersion: 0 };
            const environment = await db.deploymentEnvironment.create({ data: { ...scope, protection: 'nonProduction', deployerMode: 'members' } });
            const production = await db.deploymentEnvironment.create({ data: { ...scope, protection: 'production', deployerMode: 'managers' } });
            const appSignIn = await db.accountSignIn.create({ data: { accountId: tester.id, kind: 'account', method: 'qr' } });
            const present = { kind: 'account', authority: 'present_user', signIn: { existing: appSignIn.id } } as const;
            const signedIn = await auth.createToken(tester.id, undefined, {
                ...present, authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
            });
            const withoutEvidence = await auth.createToken(tester.id, undefined, present);
            const request = (url: string, payload: object, bearer: string) => app.inject({
                method: 'POST', url, headers: { authorization: `Bearer ${bearer}` }, payload,
            });
            const create = async (environmentId: string, bearer: string, unattended = false) => {
                const tokenId = randomUUID();
                return request(ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, {
                    tokenId, label: await prepareCurrentE2eeAccountApiTokenLabel(tester.id, tokenId, 'Answer key'),
                    grant: buildApiTokenDeploymentVersionAnswerGrantV1(environmentId),
                    ...(unattended ? { authorizeUnattendedTeamAccess: true } : {}),
                }, bearer);
            };

            const closed = await create(production.id, signedIn);
            expect([closed.statusCode, closed.json().error]).toEqual([403, 'credential_scope_denied']);
            const unqualified = await create(environment.id, withoutEvidence);
            expect([unqualified.statusCode, unqualified.json().error]).toEqual([403, 'credential_scope_denied']);

            const opened = await app.inject({ method: 'GET',
                url: `/v1/deployments/environments/${environment.id}?serverId=${serverId}`,
                headers: { authorization: `Bearer ${withoutEvidence}` },
            });
            expect(opened.json()).toEqual({ ok: false, error: 'team_authentication_required', signInTeamId: team.id });
            expect(opened.statusCode).toBe(403);

            const deploy = await app.inject({ method: 'POST',
                url: `/v1/deployments/environments/${environment.id}/deploy`,
                headers: { authorization: `Bearer ${withoutEvidence}` },
                payload: {
                    serverId, environmentId: environment.id, expectedRevision: environment.revision,
                    targetLinkId: randomUUID(), expectedTargetLinkRevision: 1, requestKey: randomUUID(),
                    actionOperationId: randomUUID(), contentArtifactId: randomUUID(),
                    contentHeaderVersion: 1, contentBodyVersion: 1,
                },
            });
            expect(deploy.json()).toEqual({ ok: false, error: 'team_authentication_required', signInTeamId: team.id });
            expect(deploy.statusCode).toBe(403);

            const domain = await app.inject({ method: 'POST',
                url: `/v1/deployments/environments/${environment.id}/domains`,
                headers: { authorization: `Bearer ${withoutEvidence}` },
                payload: {
                    serverId, domainId: randomUUID(), environmentId: environment.id, expectedRevision: environment.revision,
                    targetLinkId: randomUUID(), expectedTargetLinkRevision: 1, requestKey: randomUUID(),
                    actionOperationId: randomUUID(), requestId: randomUUID(), placements: [], provider: true,
                    contentArtifactId: randomUUID(), contentHeaderVersion: 1, contentBodyVersion: 1,
                },
            });
            expect(domain.json()).toEqual({ ok: false, error: 'team_authentication_required', signInTeamId: team.id });
            expect(domain.statusCode).toBe(403);

            const denied = await create(environment.id, signedIn);
            expect.soft([denied.statusCode, denied.json().error]).toEqual([403, 'team_authentication_required']);
            const created = await create(environment.id, signedIn, true);
            expect(created.statusCode, created.body).toBe(200);
            expect(created.json().apiToken.hasUnattendedTeamAccess).toBe(true);
            const answer = await request(`/v1/deployments/environments/${environment.id}/versions/answer`, {
                path: '/', consent: 'refused', audience: { personId: 'visitor', groups: [] },
            }, created.json().token);
            expect(answer.statusCode, answer.body).toBe(200);
        }, { authentication: 'real' });
    });

    it('keeps deployment unavailable for removed, suspended, non-member, and ungranted Team members', async () => {
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const removed = await createEnrolledE2eeFixtureAccount();
            const suspended = await createEnrolledE2eeFixtureAccount();
            const nonMember = await createEnrolledE2eeFixtureAccount();
            const withoutGrant = await createEnrolledE2eeFixtureAccount();
            const entitled = await createEnrolledE2eeFixtureAccount();
            const ownerTeam = await db.team.create({ data: { name: 'Privacy Source Team' } });
            const team = await db.team.create({ data: { name: 'Privacy Answer Team' } });
            const unrelatedTeam = await db.team.create({ data: { name: 'Unrelated Team' } });
            await db.teamMembership.createMany({ data: [
                { teamId: ownerTeam.id, accountId: owner.id, role: 'owner' },
                { teamId: team.id, accountId: owner.id, role: 'owner' },
                { teamId: team.id, accountId: removed.id, role: 'member' },
                { teamId: team.id, accountId: suspended.id, role: 'member', status: 'suspended' },
                { teamId: team.id, accountId: withoutGrant.id, role: 'member' },
                { teamId: team.id, accountId: entitled.id, role: 'member' },
                { teamId: unrelatedTeam.id, accountId: withoutGrant.id, role: 'member' },
            ] });
            await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: removed.id } });
            const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Privacy readers') } });
            const entitledMembership = await db.teamMembership.findUniqueOrThrow({ where: {
                teamId_accountId: { teamId: team.id, accountId: entitled.id },
            } });
            await db.teamGroupMembership.create({ data: {
                teamId: team.id, teamGroupId: group.id, teamMembershipId: entitledMembership.id, nativeContribution: true,
            } });
            const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId, owner: { kind: 'team', teamId: ownerTeam.id }, requestKey: randomUUID(), name: 'Privacy Answer Site',
                audience: [{ principal: { kind: 'group', teamId: team.id, groupId: group.id }, level: 'view' }], repository,
            }));
            if (!source.ok) throw new Error('Expected a Team Project Source');
            await db.team.update({ where: { id: team.id }, data: {
                authenticationPolicy: { v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }] },
            } });
            await db.team.update({ where: { id: unrelatedTeam.id }, data: {
                authenticationPolicy: { v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }] },
            } });
            const scope = { projectSourceId: source.source.id, createdByAccountId: owner.id,
                purpose: 'standard', contentHeaderVersion: 0, contentBodyVersion: 0 };
            const environment = await db.deploymentEnvironment.create({ data: { ...scope, protection: 'nonProduction', deployerMode: 'members' } });
            const tokenFor = async (accountId: string) => {
                const signIn = await db.accountSignIn.create({ data: { accountId, kind: 'account', method: 'qr' } });
                return auth.createToken(accountId, undefined, { kind: 'account', authority: 'present_user', signIn: { existing: signIn.id } });
            };
            const read = async (accountId: string) => {
                const response = await app.inject({ method: 'GET',
                    url: `/v1/deployments/environments/${environment.id}?serverId=${serverId}`,
                    headers: { authorization: `Bearer ${await tokenFor(accountId)}` },
                });
                return { status: response.statusCode, body: response.json() };
            };
            const deploy = async (accountId: string) => {
                const response = await app.inject({ method: 'POST',
                    url: `/v1/deployments/environments/${environment.id}/deploy`,
                    headers: { authorization: `Bearer ${await tokenFor(accountId)}` },
                    payload: {
                        serverId, environmentId: environment.id, expectedRevision: environment.revision,
                        targetLinkId: randomUUID(), expectedTargetLinkRevision: 1, requestKey: randomUUID(),
                        actionOperationId: randomUUID(), contentArtifactId: randomUUID(), contentHeaderVersion: 1, contentBodyVersion: 1,
                    },
                });
                return { status: response.statusCode, body: response.json() };
            };
            const unavailable = { status: 404, body: { ok: false, error: 'deployment_unavailable' } };
            for (const [label, accountId] of [['removed', removed.id], ['suspended', suspended.id], ['nonMember', nonMember.id], ['withoutGrant', withoutGrant.id]] as const) {
                await expect(read(accountId), `${label} GET`).resolves.toEqual(unavailable);
                await expect(deploy(accountId), `${label} POST`).resolves.toEqual(unavailable);
            }
            const authenticationRequired = { status: 403, body: { ok: false, error: 'team_authentication_required', signInTeamId: team.id } };
            await expect(read(entitled.id)).resolves.toEqual(authenticationRequired);
            await expect(deploy(entitled.id)).resolves.toEqual(authenticationRequired);
        }, { authentication: 'real' });
    });

    it.each(['manual', 'descending', 'skip to everybody'] as const)('saves manual rollout steps (%s)', async journey => {
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
            const team = await db.team.create({ data: { name: 'Steps Team' } });
            await db.teamMembership.createMany({ data: [
                { teamId: team.id, accountId: owner.id, role: 'owner' },
                { teamId: team.id, accountId: requester.id, role: 'member' },
            ] });
            const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId, owner: { kind: 'team', teamId: team.id }, requestKey: randomUUID(), name: 'Steps Site', audience: [], repository,
            }));
            if (!source.ok) throw new Error('Expected a Team Project Source');
            const scope = { projectSourceId: source.source.id, createdByAccountId: owner.id,
                purpose: 'standard', contentHeaderVersion: 0, contentBodyVersion: 0 };
            const environment = await db.deploymentEnvironment.create({ data: { ...scope, protection: 'nonProduction', deployerMode: 'members' } });
            const production = await db.deploymentEnvironment.create({ data: { ...scope, protection: 'production', deployerMode: 'managers' } });
            const ownerToken = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
            const agentToken = await createAccountTokenForTests(requester.id, { kind: 'terminal', authority: 'account_automation' });
            const request = (url: string, payload: object, bearer = ownerToken) => app.inject({
                method: 'POST', url, headers: { authorization: `Bearer ${bearer}` }, payload,
            });
            const write = (id: DeploymentVersionWriteActionIdV1, input: object, bearer = ownerToken, environmentId = environment.id) => {
                const bound = bindHomeDomainActionHttpRequestV1(id, { serverId, environmentId, key, ...input });
                return request(bound.path, bound.body as object, bearer);
            };
            const changed = async (result: ReturnType<typeof write>) => {
                const response = await result;
                expect(response.statusCode, response.body).toBe(200);
                return DeploymentVersionWriteResultV1Schema.parse(response.json()).revision;
            };
            const reopen = async (includeSteps = true) => {
                const response = await request('/v1/deployments/versions/list', {
                    serverId, projectSourceId: source.source.id, ...(includeSteps ? { includeSteps: true } : {}),
                });
                expect(response.statusCode, response.body).toBe(200);
                const result = DeploymentVersionListResultV1Schema.parse(response.json());
                if (includeSteps) expect(result).toHaveProperty('supportsSteps', true);
                const item = result.items.find(item => item.environmentId === environment.id);
                expect(item?.mayChange).toBe(true);
                return item;
            };
            const rule = (percent: number, versionId = 'new', off = false) => ({ id: 'rollout', kind: 'share', off, percent, versionId });
            const originalRule = rule(30, 'old');
            const serving = {
                versions: ['old', 'new'].map(id => ({ id, value: { kind: 'text', text: id } })),
                originalVersionId: 'old', rules: [originalRule], allowedOrigins: [],
            };
            const steps = { ruleId: 'rollout', versionId: 'new', percents: [10, 50, 100] };
            const fallback = { id: 'old', kind: 'everyone' as const, off: false, versionId: 'old' };
            const audience = (expectedRevision: number, next: ReturnType<typeof rule> | typeof fallback | null, plan?: object, bearer?: string) =>
                write(DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, {
                    expectedRevision, rules: [...(next ? [next] : []), ...(journey === 'manual' ? [] : [fallback])], ...(plan ? { steps: plan } : {}) }, bearer);
            const start = (expectedRevision: number) => write(DEPLOYMENT_VERSION_START_ACTION_ID_V1, {
                expectedRevision, ruleId: 'rollout', shares: [{ versionId: 'old', percent: 50 }, { versionId: 'new', percent: 50 }],
                newVisitorsUntilMs: null, resultOnMs: null,
            });
            const held = async (expectedRevision: number) => {
                const blocked = await audience(expectedRevision, rule(50));
                expect(blocked.statusCode, blocked.body).toBe(409);
                expect(blocked.json()).toMatchObject({ error: 'deployment_conflict', details: { reason: 'deployment_version_test_running' } });
                expect(await reopen()).toHaveProperty('steps.hold', 'deployment_version_test_running');
            };

            let revision = await changed(write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, {
                expectedRevision: null, serving: journey === 'manual' ? serving : { ...serving, rules: [fallback] },
            }));
            if (journey !== 'manual') {
                revision = await changed(audience(revision, rule(10), steps));
                expect(await reopen()).toMatchObject({ serving: { rules: [rule(10), fallback] }, steps: {
                    activeIndex: 0, restore: { kind: 'off' },
                } });
                if (journey === 'descending') {
                    revision = await changed(audience(revision, rule(50), steps));
                    revision = await changed(audience(revision, rule(10), steps));
                    expect(await reopen()).toMatchObject({ serving: { rules: [rule(10), fallback] }, steps: {
                        activeIndex: 0, restore: { kind: 'off' },
                    } });
                    await changed(audience(revision, null));
                    expect(await reopen()).toMatchObject({ serving: { rules: [fallback] } });
                } else {
                    const everyone = { id: 'rollout', kind: 'everyone' as const, off: false, versionId: 'new' };
                    for (const fullAudience of [everyone, rule(100)]) {
                        revision = await changed(audience(revision, fullAudience, steps));
                        expect(await reopen()).toMatchObject({ serving: { rules: [fullAudience, fallback] }, steps: {
                            activeIndex: 2, restore: { kind: 'share', percent: 10, versionId: 'new' },
                        } });
                        revision = await changed(audience(revision, rule(10)));
                        expect(await reopen()).toMatchObject({ steps: { activeIndex: 0, restore: { kind: 'off' } } });
                    }
                    revision = await changed(audience(revision, everyone, steps));
                    await changed(audience(revision, rule(50), steps));
                    expect(await reopen()).toMatchObject({ steps: { activeIndex: 1, restore: { kind: 'share', percent: 10 } } });
                    const history = await request(`/v1/deployments/environments/${environment.id}/versions/history`, {
                        serverId, key, includeSteps: true,
                    });
                    expect(history.statusCode, history.body).toBe(200);
                    expect(history.json().items[0]).toMatchObject({ kind: 'audience' });
                    expect(history.json().items[0]).not.toHaveProperty('stepKind');
                }
                return;
            }
            await changed(write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { expectedRevision: null, serving }, ownerToken, production.id));
            const denied = await write(DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1,
                { expectedRevision: 1, rules: [originalRule], steps }, agentToken, production.id);
            expect(denied.statusCode, denied.body).toBe(403);
            expect(denied.json()).toMatchObject({ error: 'deployment_access_denied' });

            for (const invalid of [{ ...steps, percents: [] }, { ...steps, percents: [10, 10] },
                { ...steps, percents: [101] }, { ...steps, advance: 'automatic' }]) {
                expect((await request(`/v1/deployments/environments/${environment.id}/versions/set-audience`, {
                    serverId, environmentId: environment.id, key, expectedRevision: revision, rules: [originalRule], steps: invalid,
                })).statusCode).toBe(400);
            }
            revision = await changed(audience(revision, originalRule, steps, agentToken));
            expect(await reopen()).toMatchObject({ steps: { ...steps, advance: 'manual', activeIndex: null, restore: null, hold: null } });
            expect(await reopen(false)).not.toHaveProperty('steps');
            revision = await changed(write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { expectedRevision: revision, keepOnPurpose: true }));
            expect(await reopen()).toMatchObject({ steps: { ...steps, activeIndex: null } });

            revision = await changed(audience(revision, rule(10)));
            expect(await reopen()).toHaveProperty('steps.restore', { kind: 'share', versionId: 'old', percent: 30 });
            revision = await changed(audience(revision, originalRule));
            expect(await reopen()).toMatchObject({ serving: { rules: [originalRule] } });
            expect(await reopen()).toMatchObject({ steps: { activeIndex: null, restore: null } });

            revision = await changed(audience(revision, rule(10), steps));
            const stale = await audience(revision - 1, rule(50));
            expect(stale.statusCode, stale.body).toBe(409);
            revision = await changed(audience(revision, rule(50)));
            expect(await reopen()).toMatchObject({ serving: { rules: [rule(50)] }, steps: {
                activeIndex: 1, restore: { kind: 'share', versionId: 'new', percent: 10 },
            } });
            const publicAnswer = await app.inject({ method: 'POST', url: `/v1/deployments/environments/${environment.id}/versions/answer`,
                payload: { path: '/', consent: 'refused', pins: [] } });
            expect(publicAnswer.statusCode, publicAnswer.body).toBe(200);
            expect(DeploymentVersionAnswerV1Schema.parse(publicAnswer.json()).versions).toHaveLength(1);
            expect(publicAnswer.body).not.toContain('steps');

            revision = await changed(start(revision));
            const runningAtFifty = await reopen();
            expect(runningAtFifty).toMatchObject({ serving: { test: { state: 'running', round: expect.any(Number) } } });
            const back = await audience(revision, rule(10));
            expect(back.statusCode, back.body).toBe(409);
            expect(back.json()).toMatchObject({ error: 'deployment_conflict', details: { reason: 'deployment_version_test_running' } });
            expect(await reopen()).toEqual(runningAtFifty);

            revision = await changed(write(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, { expectedRevision: revision }));
            revision = await changed(audience(revision, rule(10)));
            expect(await reopen()).toMatchObject({ serving: { rules: [rule(10)] } });
            revision = await changed(audience(revision, rule(10), steps));
            revision = await changed(audience(revision, rule(20)));
            expect(await reopen()).not.toHaveProperty('steps');

            const off = rule(20, 'old', true);
            revision = await changed(audience(revision, off));
            revision = await changed(audience(revision, off, steps));
            revision = await changed(audience(revision, rule(10)));
            expect(await reopen()).toHaveProperty('steps.restore', { kind: 'off', percent: 20, versionId: 'old' });
            revision = await changed(start(revision));
            await held(revision);
            const backToOff = await audience(revision, off);
            expect(backToOff.statusCode, backToOff.body).toBe(409);
            expect(backToOff.json()).toMatchObject({ error: 'deployment_conflict', details: { reason: 'deployment_version_test_running' } });
            revision = await changed(write(DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1, { expectedRevision: revision }));
            expect(await reopen()).toMatchObject({ serving: { rules: [{ id: 'rollout', off: true }], test: { state: 'stopped' } } });

            const endActions = [
                DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1, DEPLOYMENT_VERSION_STOP_ACTION_ID_V1,
            ] satisfies readonly DeploymentVersionWriteActionIdV1[];
            for (const action of endActions) {
                revision = await changed(audience(revision, rule(10), steps));
                revision = await changed(start(revision));
                await held(revision);
                revision = await changed(write(action, { expectedRevision: revision }));
                expect(await reopen()).not.toHaveProperty('steps');
            }
            const legacyHistory = await request(`/v1/deployments/environments/${environment.id}/versions/history`, { serverId, key });
            expect(legacyHistory.statusCode, legacyHistory.body).toBe(200);
            expect(legacyHistory.json().items).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'audience' })]));
            expect(legacyHistory.body).not.toContain('stepKind');
            const history = await request(`/v1/deployments/environments/${environment.id}/versions/history`, { serverId, key, includeSteps: true });
            expect(history.statusCode, history.body).toBe(200);
            expect(history.json().items.map((item: { stepKind?: string }) => item.stepKind))
                .toEqual(expect.arrayContaining(['stepAdvanced', 'stepRestored', 'stepsEnded']));
            expect(await db.deploymentVersionHistory.count({ where: { actorAccountId: requester.id } })).toBe(1);
            const guards = [{ measure: { id: 'errors', kind: 'rate', direction: 'lower', unit: 'share',
                step: { event: 'error' }, windowMs: 60_000 }, permittedWorsening: 0 }];
            const unavailable = await audience(revision, rule(10), { ...steps, guards }, agentToken);
            expect(unavailable.statusCode, unavailable.body).toBe(409);
            expect(unavailable.json()).toMatchObject({ error: 'deployment_conflict',
                details: { reason: 'deployment_version_step_check_unavailable' } });
            expect(await reopen(false)).not.toHaveProperty('steps');

        }, { authentication: 'real' });
    });

    it('protects the tested audience, serves the kept version at the result date and after Stop, and refuses Stop after Keep', async () => {
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const actor = await db.account.create({ data: { encryptionMode: 'plain' } });
            const source = await inTx(tx => createProjectSourceInTx(tx, actor.id, {
                serverId, requestKey: randomUUID(), name: 'Version audience', audience: [], repository,
            }));
            if (!source.ok) throw new Error('Expected a Project Source');
            const environment = await db.deploymentEnvironment.create({ data: {
                projectSourceId: source.source.id, createdByAccountId: actor.id, protection: 'nonProduction',
                purpose: 'standard', deployerMode: 'managers', contentHeaderVersion: 0, contentBodyVersion: 0,
            } });
            const bearer = await createAccountTokenForTests(actor.id, { kind: 'account', authority: 'present_user' });
            const write = (id: DeploymentVersionWriteActionIdV1, input: object) => {
                const bound = bindHomeDomainActionHttpRequestV1(id, { serverId, environmentId: environment.id, key, ...input });
                return app.inject({ method: 'POST', url: bound.path,
                    headers: { authorization: `Bearer ${bearer}` }, payload: bound.body as object });
            };
            const serving = {
                versions: [{ id: 'a', value: { kind: 'text', text: 'Sign up' } }, { id: 'b', value: { kind: 'text', text: 'Join now' } }],
                originalVersionId: 'a', rules: [
                    { id: 'rollout', kind: 'everyone', off: false, versionId: 'b' },
                    { id: 'other-audience', kind: 'share', off: false, percent: 50, versionId: 'b' },
                ],
                allowedOrigins: [],
            };
            expect((await write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { expectedRevision: null, serving })).statusCode).toBe(200);
            const schedule = { ruleId: 'rollout', shares: [{ versionId: 'a', percent: 0 }, { versionId: 'b', percent: 100 }], newVisitorsUntilMs: null, resultOnMs: null };
            expect((await write(DEPLOYMENT_VERSION_START_ACTION_ID_V1, { expectedRevision: 1, ...schedule })).statusCode).toBe(200);
            const rules = [{ id: 'someone-else', kind: 'everyone', off: false, versionId: 'a' }];
            for (const [id, input] of [[DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, { rules }],
                [DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { serving: { ...serving, rules } }]] as const) {
                const rejected = await write(id, { expectedRevision: 2, ...input });
                expect.soft(rejected.statusCode, rejected.body).toBe(409);
                expect.soft(rejected.json()).toMatchObject({ error: 'deployment_conflict', details: { reason: 'deployment_version_test_running' } });
            }
            const kept = await write(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, { expectedRevision: 2, versionId: 'b' });
            expect(kept.statusCode, kept.body).toBe(200);
            const answer = async (consent: 'allowed' | 'unknown' | 'refused', visitorId?: string) => {
                const response = await app.inject({ method: 'POST', url: `/v1/deployments/environments/${environment.id}/versions/answer`,
                    payload: { path: '/', consent, pins: [], ...(visitorId ? { visitorId } : {}) } });
                expect(response.statusCode).toBe(200);
                const [version] = DeploymentVersionAnswerV1Schema.parse(response.json()).versions;
                expect(version?.key).toBe(key);
                return version;
            };
            expect(await answer('refused')).toMatchObject({ versionId: 'b', revision: 3 });
            const otherAudience = () => answer('allowed', 'other-audience-visitor');
            const now = Date.now();
            const resultOnMs = now + 60_000;
            const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
            try {
                const restarted = await write(DEPLOYMENT_VERSION_START_ACTION_ID_V1, { expectedRevision: 3, ...schedule, resultOnMs });
                expect(restarted.statusCode, restarted.body).toBe(200);
                clock.mockReturnValue(resultOnMs - 1);
                for (const consent of ['unknown', 'refused'] as const) {
                    const before = await answer(consent);
                    expect(before).toMatchObject({ versionId: 'b', revision: 4 });
                    expect(before.assignment).toBeUndefined();
                }
                const otherBefore = await otherAudience();
                expect(otherBefore).toMatchObject({ versionId: 'b', revision: 4 });
                expect(otherBefore.assignment).toBeUndefined();
                clock.mockReturnValue(resultOnMs);
                for (const consent of ['allowed', 'unknown', 'refused'] as const) {
                    const atResult = await answer(consent, 'test-visitor');
                    expect.soft(atResult, consent).toMatchObject({ versionId: 'b', revision: 4 });
                    expect(atResult.assignment).toBeUndefined();
                }
                expect(await otherAudience()).toEqual(otherBefore);
                const stopped = await write(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, { expectedRevision: 4 });
                expect(stopped.statusCode, stopped.body).toBe(200);
                expect(await answer('refused')).toMatchObject({ versionId: 'b', revision: 5 });
                expect(await otherAudience()).toMatchObject({ versionId: 'b', revision: 5 });
            } finally {
                clock.mockRestore();
            }
            const edited = await write(DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, { expectedRevision: 5, rules });
            expect(edited.statusCode, edited.body).toBe(200);
            const startedAgain = await write(DEPLOYMENT_VERSION_START_ACTION_ID_V1, { expectedRevision: 6, ...schedule, ruleId: rules[0].id });
            expect(startedAgain.statusCode, startedAgain.body).toBe(200);
            const draftOnly = await write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { expectedRevision: 7,
                draft: { title: 'Private draft during a test', sentence: null, choices: [] } });
            expect(draftOnly.statusCode, draftOnly.body).toBe(200);
            const changedValue = await write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { expectedRevision: 8,
                serving: { ...serving, rules, versions: [serving.versions[0], { id: 'b', value: { kind: 'text', text: 'Changed test value' } }] } });
            expect.soft(changedValue.statusCode, changedValue.body).toBe(409);
            expect.soft(changedValue.json()).toMatchObject({ error: 'deployment_conflict', details: { reason: 'deployment_version_test_running' } });
            const stillServing = await app.inject({ method: 'POST', url: `/v1/deployments/environments/${environment.id}/versions/answer`,
                payload: { path: '/', consent: 'allowed', visitorId: 'test-visitor', pins: [] } });
            expect(stillServing.json()).toMatchObject({ versions: [{ key, versionId: 'b', value: { kind: 'text', text: 'Join now' } }] });

            expect((await write(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, { expectedRevision: 8, versionId: 'b' })).statusCode).toBe(200);
            expect(await answer('refused')).toMatchObject({ versionId: 'b', revision: 9 });
            const readRow = () => db.deploymentVersion.findUniqueOrThrow({ where: { environmentId_key: { environmentId: environment.id, key } } });
            const beforeStop = await readRow();
            const historyCount = () => db.deploymentVersionHistory.count({ where: { versionId: beforeStop.id } });
            const beforeHistory = await historyCount();
            const keepWithoutTest = await write(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, { expectedRevision: 9, versionId: 'b' });
            expect(keepWithoutTest.json()).toMatchObject({ error: 'deployment_invalid' });
            const stopWithoutTest = await write(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, { expectedRevision: 9 });
            expect.soft(stopWithoutTest.statusCode).toBe(keepWithoutTest.statusCode);
            expect.soft(stopWithoutTest.json()).toEqual(keepWithoutTest.json());
            const afterStop = await readRow();
            expect.soft(afterStop).toEqual(beforeStop);
            expect.soft(await historyCount()).toBe(beforeHistory);
            expect.soft(await answer('refused')).toMatchObject({ versionId: 'b', revision: 9 });

            const off = await write(DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1, { expectedRevision: afterStop.revision });
            expect(off.statusCode, off.body).toBe(200);
            expect(await answer('refused')).toMatchObject({ versionId: 'a', revision: afterStop.revision + 1 });
        }, { authentication: 'real' });
    });

    it('keeps early parse errors private and returns the same empty answer for unpublished and unknown Environments', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
            serverId, requestKey: randomUUID(), name: 'Unpublished', audience: [], repository,
        }));
        if (!source.ok) throw new Error('Expected a Project Source');
        const environment = await db.deploymentEnvironment.create({ data: {
            projectSourceId: source.source.id, createdByAccountId: owner.id,
            protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
            contentHeaderVersion: 0, contentBodyVersion: 0,
        } });
        await withAuthenticatedTestApp(app => { registerDeploymentRoutes(app); }, async app => {
            const path = (id: string) => `/v1/deployments/environments/${id}/versions/answer`;
            const invalid = await app.inject({ method: 'POST', url: path(environment.id),
                headers: { 'content-type': 'application/json' }, payload: '{' });
            expect(invalid.statusCode).toBe(400);
            expect(invalid.headers['cache-control']).toBe('private, no-store');
            const missing = await app.inject({ method: 'POST', url: path(randomUUID()), payload: { path: '/', consent: 'unknown' } });
            const empty = await app.inject({ method: 'POST', url: path(environment.id), payload: { path: '/', consent: 'unknown' } });
            for (const response of [missing, empty]) {
                expect(response.statusCode).toBe(200);
                expect(response.headers['cache-control']).toBe('private, no-store');
                expect(response.json()).toEqual({ versions: [] });
            }
        });
    });
    it('publishes the tested share, resumes the same assignment, and stops before a stale change', async () => {
        await withAuthenticatedTestApp(app => {
            registerDeploymentRoutes(app);
            artifactsRoutes(app);
        }, async app => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain', name: 'Owner on Home' } });
            const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
            const reader = await db.account.create({ data: { encryptionMode: 'plain', name: 'Source reader' } });
            await db.userRelationship.create({ data: { fromUserId: reader.id, toUserId: owner.id, status: 'friend' } });
            const readerToken = await createAccountTokenForTests(reader.id, { kind: 'account', authority: 'present_user' });
            const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId, requestKey: randomUUID(), name: 'Visitors', audience: [
                    { principal: { kind: 'account', accountId: reader.id }, level: 'view' },
                ], repository,
            }));
            if (!source.ok) throw new Error('Expected a Project Source');
            const environment = await db.deploymentEnvironment.create({ data: {
                projectSourceId: source.source.id, createdByAccountId: owner.id,
                protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                contentHeaderVersion: 0, contentBodyVersion: 0,
            } });
            const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: 'test' } });
            const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: owner.id,
                kind: DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1, header: new Uint8Array(), body: new Uint8Array(),
                dataEncryptionKey: new Uint8Array() } });
            const reference = { contentArtifactId: artifact.id, contentHeaderVersion: 1, contentBodyVersion: 1 };
            const link = await db.deploymentTargetLink.create({ data: { ...reference, environmentId: environment.id,
                role: 'runtime', sourceKind: 'plugin', pluginId: 'fixture', contributionLocalId: 'fixture',
                targetKind: 'service', state: 'configured', createdByAccountId: owner.id } });
            const domainId = randomUUID();
            await db.deploymentDomain.create({ data: { ...reference, id: domainId, environmentId: environment.id,
                targetLinkId: link.id, state: 'active', createdByAccountId: owner.id, capturedPlacements: {
                    kind: 'provider', analyticsOrigin: origin, content: reference, environmentContent: reference,
                    targetLinkContent: reference, installationPublicKey: 'fixture-key', placement: {
                        serverId, accountId: owner.id, environmentId: environment.id, targetLinkId: link.id, domainId,
                        controller: { machineId: machine.id, installationId: 'fixture-installation' },
                        actionOperationId: 'fixture-operation', requestId: 'fixture-request',
                    },
                } } });
            const ownerToken = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
            const outsiderToken = await createAccountTokenForTests(outsider.id, { kind: 'account', authority: 'present_user' });
            const ownerAgentToken = await createAccountTokenForTests(owner.id, { kind: 'terminal', authority: 'account_automation' });
            const outsiderAgentToken = await createAccountTokenForTests(outsider.id, { kind: 'terminal', authority: 'account_automation' });
            const base = `/v1/deployments/environments/${environment.id}/versions`;
            const action = (id: DeploymentVersionWriteActionIdV1 | typeof DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, input: object, bearer = ownerToken) => {
                const bound = bindHomeDomainActionHttpRequestV1(id, { serverId, ...input });
                return app.inject({ method: 'POST', url: bound.path,
                    headers: { authorization: `Bearer ${bearer}` }, payload: bound.body as object });
            };
            const write = (id: DeploymentVersionWriteActionIdV1, input: object, bearer?: string) =>
                action(id, { environmentId: environment.id, key, ...input }, bearer);
            const reopenFlag = async (includeAskedBy = true) => {
                const listed = await action(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, {
                    projectSourceId: source.source.id, ...(includeAskedBy ? { includeAskedBy: true } : {}),
                });
                expect(listed.statusCode, listed.body).toBe(200);
                return listed.json().items.find((item: { key?: string }) => item.key === key);
            };
            const answer = (input: object = {}, requestOrigin?: string, bearer?: string) => app.inject({
                method: 'POST', url: `${base}/answer`, headers: { ...(requestOrigin ? { origin: requestOrigin } : {}), ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
                payload: { path: '/', consent: 'allowed', pins: [], ...input },
            });
            const plainVersion = { versions: [{ id: 'a', value: { kind: 'text', text: 'Original' } }],
                originalVersionId: 'a', rules: [] };
            const saveSeparate = (key: string, input: object) =>
                app.inject({ method: 'POST', url: base + '/save', headers: { authorization: `Bearer ${ownerToken}` },
                    payload: { serverId, environmentId: environment.id, key, expectedRevision: null, ...input } });
            const wrongDomain = await saveSeparate('wrong-domain', { serving: { ...plainVersion, allowedOrigins: [origin] },
                originDomains: [{ origin, domainId: randomUUID() }] });
            expect.soft(wrongDomain.statusCode, wrongDomain.body).toBe(403);
            expect.soft(wrongDomain.json()).toMatchObject({ ok: false, error: 'deployment_access_denied',
                details: { reason: DEPLOYMENT_VERSION_ORIGIN_UNVERIFIED_REASON_V1 } });
            const httpOrigin = 'http://visitors.example.test';
            const httpAddress = await saveSeparate('http-address', { serving: { ...plainVersion, allowedOrigins: [httpOrigin] },
                originDomains: [{ origin: httpOrigin, domainId }] });
            expect.soft(httpAddress.statusCode, httpAddress.body).toBe(403);
            expect.soft(httpAddress.json()).toMatchObject({ ok: false, error: 'deployment_access_denied',
                details: { reason: DEPLOYMENT_VERSION_ORIGIN_UNVERIFIED_REASON_V1 } });
            const outsiderAddress = await app.inject({ method: 'POST', url: base + '/save',
                headers: { authorization: `Bearer ${outsiderToken}` },
                payload: { serverId, environmentId: environment.id, key: 'outsider-address', expectedRevision: null,
                    serving: { ...plainVersion, allowedOrigins: [origin] }, originDomains: [{ origin, domainId }] } });
            expect.soft(outsiderAddress.statusCode, outsiderAddress.body).toBe(403);
            expect.soft(outsiderAddress.json()).toEqual({ ok: false, error: 'deployment_access_denied' });
            const foreignPage = await saveSeparate('foreign-page', { serving: {
                ...plainVersion, versions: [{ id: 'a', value: { kind: 'page', address: 'https://other.example.test/patch.js' } }],
                allowedOrigins: [],
            } });
            expect.soft(foreignPage.statusCode, foreignPage.body).toBe(400);
            const savedDraft = await saveSeparate('draft-only', { draft: { title: 'Private draft', sentence: null, choices: [] } });
            expect.soft(savedDraft.statusCode, savedDraft.body).toBe(200);
            expect.soft((await answer()).json()).toEqual({ versions: [] });
            const listedDraft = await action(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, { projectSourceId: source.source.id });
            expect(listedDraft.json().items.find((item: {key: string}) => item.key === 'draft-only')).toMatchObject({
                environmentId: environment.id, key: 'draft-only', mayChange: true, revision: 1, serving: null,
                content: { artifactId: expect.any(String), headerVersion: expect.any(Number), bodyVersion: expect.any(Number) },
                latestPublication: null,
            });
            const serving = {
                versions: [{ id: 'a', value: { kind: 'text', text: 'Sign up' } }, { id: 'b', value: { kind: 'text', text: 'Join now' } }],
                originalVersionId: 'a', rules: [
                    { id: 'rollout', kind: 'share', off: false, percent: 10, versionId: 'a' },
                    { id: 'rest', kind: 'everyone', off: false, versionId: 'b' },
                ],
                allowedOrigins: [origin],
            };
            const saved = await write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { expectedRevision: null, serving, originDomains: [{ origin, domainId }],
                draft: { title: 'Private draft', sentence: 'Private goal', choices: [] } });
            expect(saved.statusCode, saved.body).toBe(200);
            expect(saved.json()).toMatchObject({ key, revision: 1 });
            const listed = await action(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, { projectSourceId: source.source.id });
            expect(listed.statusCode, listed.body).toBe(200);
            expect(listed.json().items.find((item: {key: string}) => item.key === key)).toMatchObject({
                key, revision: 1, content: { artifactId: expect.any(String) }, mayChange: true,
                latestPublication: { revision: 1, accountId: owner.id, publishedAtMs: expect.any(Number) },
            });
            const historyFor = (bearer = ownerToken) => app.inject({ method: 'POST', url: `${base}/history`,
                headers: { authorization: `Bearer ${bearer}` }, payload: { serverId, key } });
            const history = await historyFor();
            expect.soft(history.statusCode, history.body).toBe(200);
            if (history.statusCode === 200) expect(history.json().items).toMatchObject([
                { kind: 'created', byName: 'Owner on Home' },
            ]);
            const start = { expectedRevision: 1, ruleId: 'rollout', shares: [{ versionId: 'a', percent: 50 }, { versionId: 'b', percent: 50 }],
                newVisitorsUntilMs: null, resultOnMs: null };
            expect((await write(DEPLOYMENT_VERSION_START_ACTION_ID_V1, start, outsiderToken)).statusCode).toBe(403);
            expect((await write(DEPLOYMENT_VERSION_START_ACTION_ID_V1, start, outsiderAgentToken)).statusCode).toBe(403);
            const started = await write(DEPLOYMENT_VERSION_START_ACTION_ID_V1, start, ownerAgentToken);
            expect(started.statusCode, started.body).toBe(200);
            expect(started.json()).toMatchObject({ key, revision: 2 });
            const unverifiedOrigin = 'https://unverified.example.test';
            const foreignBrowser = await app.inject({ method: 'POST', url: `${base}/answer`,
                headers: { origin: unverifiedOrigin, cookie: 'fixture=unverified', authorization: `Bearer ${ownerToken}` },
                payload: { path: '/', consent: 'refused' } });
            expect(foreignBrowser.statusCode).toBe(403);
            expect(foreignBrowser.headers['access-control-allow-origin']).toBeUndefined();
            expect(foreignBrowser.headers['access-control-allow-credentials']).toBeUndefined();
            expect(foreignBrowser.headers['set-cookie']).toBeUndefined();
            const deniedPreflight = await app.inject({ method: 'OPTIONS', url: `${base}/answer`, headers: {
                origin: unverifiedOrigin, 'access-control-request-method': 'POST',
                'access-control-request-headers': 'authorization',
            } });
            expect(deniedPreflight.statusCode).toBe(403);
            expect(deniedPreflight.headers['access-control-allow-credentials']).toBeUndefined();
            const refusedSave = await write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { expectedRevision: 2,
                serving: { ...serving, rules: [{ id: 'rollout', kind: 'share', off: false, percent: 30, versionId: 'a' }] } });
            expect.soft(refusedSave.statusCode, refusedSave.body).toBe(409);
            expect.soft(refusedSave.json()).toMatchObject({ error: 'deployment_conflict', details: { reason: 'deployment_version_test_running' } });
            const refusedAudience = await write(DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, { expectedRevision: 2, rules: [{ id: 'rollout', kind: 'share', off: false, percent: 30, versionId: 'a' }] });
            expect(refusedAudience.statusCode, refusedAudience.body).toBe(409);
            expect(refusedAudience.json()).toMatchObject({ error: 'deployment_conflict', details: { reason: 'deployment_version_test_running' } });
            await db.$executeRaw`CREATE TRIGGER reject_version_observation BEFORE UPDATE OF lastAskedOnDay ON DeploymentVersion
                BEGIN SELECT RAISE(FAIL, 'observation write rejected'); END`;
            try {
                const visitor = await answer({ consent: 'unknown' });
                expect.soft(visitor.statusCode, visitor.body).toBe(200);
                expect.soft(visitor.json()).toMatchObject({ versions: [{ key }] });
            } finally {
                await db.$executeRaw`DROP TRIGGER reject_version_observation`;
            }
            const askAndCount = async () => {
                statements.length = 0;
                observe = true;
                try {
                    const response = await app.inject({
                        method: 'POST', url: `${base}/answer`,
                        headers: { 'user-agent': 'unrecognized-client' },
                        payload: { path: '/', consent: 'refused', pins: [] },
                    });
                    expect(response.statusCode, response.body).toBe(200);
                } finally {
                    observe = false;
                }
                return statements.filter(sql => /^(?:UPDATE|BEGIN)/iu.test(sql.trim()));
            };
            const total = async () => Number((await db.$queryRaw<[{ rows: bigint }]>`SELECT total_changes() AS rows`)[0].rows);
            const askAsWebsite = () => answer({ consent: 'refused' }, origin);
            const askTogetherAsWebsite = async () => {
                const responses = await Promise.all(Array.from({ length: 12 }, askAsWebsite));
                for (const response of responses) expect(response.statusCode, response.body).toBe(200);
            };
            expect(await askAndCount()).toHaveLength(1);
            const observed = await db.deploymentVersion.findUniqueOrThrow({ where: { environmentId_key: { environmentId: environment.id, key } } });
            expect(observed.lastAskedOnDay).toMatch(/^\d{4}-\d{2}-\d{2}$/);
            expect(await askAndCount()).toEqual([]);
            expect.soft(await reopenFlag()).toMatchObject({ askedBy: [], lastAskedOnDay: observed.lastAskedOnDay });

            const beforeWebsite = await total();
            await askTogetherAsWebsite();
            expect.soft((await total()) - beforeWebsite).toBe(1);
            const browser = await askAsWebsite();
            expect(browser.statusCode, browser.body).toBe(200);
            expect.soft((await total()) - beforeWebsite).toBe(1);
            expect(browser.headers['access-control-allow-origin']).toBe(origin);
            expect(browser.headers['access-control-allow-credentials']).toBeUndefined();
            expect(browser.body).not.toContain('Private');
            expect(browser.body).not.toContain('askedBy');
            expect.soft(await reopenFlag()).toMatchObject({ askedBy: ['website'], lastAskedOnDay: observed.lastAskedOnDay, revision: 2 });
            expect(await reopenFlag(false)).not.toHaveProperty('askedBy');

            const startedServing = DeploymentVersionServingV1Schema.parse(observed.serving);
            if (!startedServing.test) throw new Error('Expected the started visitor test');
            // Pin the test ID so these visitors exercise both variants on every run.
            await db.deploymentVersion.update({
                where: { id: observed.id },
                data: { serving: { ...startedServing, test: { ...startedServing.test, id: '00000000-0000-4000-8000-000000000001' } } },
            });
            const beforeVisits = await db.deploymentVersion.findMany({ where: { environmentId: environment.id } });
            const assigned = new Set<string>();
            let assignedCount = 0;
            let testedVisitorId: string | undefined;
            let otherVisitorId: string | undefined;
            for (let i = 0; i < 100; i++) {
                const response = await answer({ visitorId: `visitor-${i}` });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.headers['cache-control']).toBe('private, no-store');
                const result = response.json();
                const selected = result.versions[0];
                if (!selected?.assignment) {
                    otherVisitorId = result.visitorId;
                    continue;
                }
                testedVisitorId = result.visitorId;
                assignedCount += 1;
                assigned.add(selected.versionId);
                const returned = await answer({ visitorId: result.visitorId, pins: [selected.assignment] });
                expect(returned.json()).toEqual(result);
            }
            expect(assigned).toEqual(new Set(['a', 'b']));
            expect(assignedCount).toBeLessThan(60);
            const refusedConsent = (await answer({ consent: 'refused' })).json();
            expect(refusedConsent.versions[0]).toMatchObject({ versionId: 'b' });
            expect(refusedConsent.versions[0]).not.toHaveProperty('assignment');
            expect(await db.deploymentVersion.findMany({ where: { environmentId: environment.id } })).toEqual(beforeVisits);

            const visitor = { visitorId: testedVisitorId };
            const servedChoices = async () => DeploymentVersionAnswerV1Schema.parse((await answer(visitor)).json())
                .versions.map(({ revision: _revision, ...choice }) => choice);
            const beforeDraftEdit = await servedChoices();
            const publicHistory = (await historyFor()).json();
            const humanWords = { title: 'Edited while the agent worked', sentence: 'The current goal', choices: [] };
            const human = await write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { expectedRevision: 2, draft: humanWords });
            expect(human.statusCode, human.body).toBe(200);
            const afterHumanEdit = await total();
            await askTogetherAsWebsite();
            expect((await total()) - afterHumanEdit).toBe(0);
            expect.soft(await reopenFlag()).toMatchObject({ askedBy: ['website'], revision: human.json().revision });
            const links = { session: { id: 'build-session' } };
            const stale = await write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, {
                expectedRevision: 2, draft: { title: 'Stale title', sentence: null, choices: [], links },
            }, ownerAgentToken);
            expect.soft(stale.statusCode, stale.body).toBe(409);
            expect.soft(stale.json()).toMatchObject({ error: 'deployment_conflict' });
            const reopenDraft = async () => {
                const response = await action(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, { projectSourceId: source.source.id });
                expect(response.statusCode, response.body).toBe(200);
                const row = response.json().items.find((item: { key: string }) => item.key === key);
                const selected = await app.inject({ method: 'GET', url: `/v1/artifacts/${row.content.artifactId}`,
                    headers: { authorization: `Bearer ${ownerAgentToken}` } });
                expect(selected.statusCode, selected.body).toBe(200);
                const envelope = decodePlainArtifactStoredContent(selected.json().body);
                if (!envelope || typeof envelope !== 'object' || !('body' in envelope) || typeof envelope.body !== 'string') {
                    throw new Error('Expected the Home’s plain Artifact body envelope');
                }
                return { row, draft: JSON.parse(envelope.body) };
            };
            const reopened = await reopenDraft();
            expect(reopened.draft).toEqual(humanWords);
            const savedLinks = await write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, {
                expectedRevision: reopened.row.revision, draft: { ...reopened.draft, links },
            }, ownerAgentToken);
            expect(savedLinks.statusCode, savedLinks.body).toBe(200);
            const savedWithWords = await reopenDraft();
            expect(savedWithWords.draft).toEqual({ ...humanWords, links });
            expect(savedWithWords.row.serving).toEqual(reopened.row.serving);
            expect(savedWithWords.row.latestPublication).toEqual(reopened.row.latestPublication);
            expect((await historyFor()).json()).toEqual(publicHistory);
            expect(savedWithWords.row.lastAskedOnDay).toEqual(reopened.row.lastAskedOnDay);
            expect(await servedChoices()).toEqual(beforeDraftEdit);

            const stopped = await write(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, { expectedRevision: savedWithWords.row.revision });
            expect(stopped.statusCode, stopped.body).toBe(200);
            expect(testedVisitorId).toBeDefined();
            expect(otherVisitorId).toBeDefined();
            expect(await askAndCount()).toHaveLength(1);
            expect((await answer({ visitorId: testedVisitorId })).json()).toMatchObject({ versions: [{ key, versionId: 'a' }] });
            expect((await answer({ visitorId: otherVisitorId })).json()).toMatchObject({ versions: [{ key, versionId: 'b' }] });
            const late = await write(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, { expectedRevision: 2, versionId: 'b' });
            expect(late.statusCode, late.body).toBe(409);
            expect(late.json()).toMatchObject({ error: 'deployment_conflict' });
            expect(await askAndCount()).toEqual([]);
            const edits = await historyFor();
            expect(edits.statusCode, edits.body).toBe(200);
            expect(edits.json().items.map((item: { kind: string }) => item.kind)).toEqual(['stopped', 'started', 'created']);
            expect((await historyFor(outsiderToken)).statusCode).toBe(403);
            const targeted = await write(DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, { expectedRevision: stopped.json().revision, rules: [
                { id: 'named', kind: 'person', off: false, personIds: ['person-b'], versionId: 'a' },
                { id: 'plan', kind: 'group', off: false, groupIds: ['subscribed', 'another-plan'], versionId: 'b' },
                { id: 'all', kind: 'everyone', off: false, versionId: 'a' },
            ] });
            expect(targeted.statusCode, targeted.body).toBe(200);
            expect.soft(await reopenFlag()).toMatchObject({ askedBy: [], lastAskedOnDay: null });
            const beforeFirstAsk = await total();
            await askTogetherAsWebsite();
            expect((await total()) - beforeFirstAsk).toBe(1);
            const mint = async (accountId: string, environmentId: string) => (await auth.createApiToken({
                accountId, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(accountId, 'Flag answers'),
                grant: buildApiTokenDeploymentVersionAnswerGrantV1(environmentId),
            })).token;
            const appToken = await mint(owner.id, environment.id);
            // The app supplies the first matching group last in database ID order.
            const groups = [{ id: 'subscribed', name: 'Paid plan' }, { id: 'another-plan', name: 'Another plan' }];
            const visit = { consent: 'refused', audience: { personId: 'person-a', groups } };
            await db.$executeRaw`CREATE TRIGGER reject_group_learning BEFORE INSERT ON DeploymentVersionAudienceGroup
                BEGIN SELECT RAISE(FAIL, 'group learning rejected'); END`;
            try {
                const trusted = await answer(visit, undefined, appToken);
                expect.soft(trusted.statusCode, trusted.body).toBe(200);
                expect.soft(trusted.json()).toMatchObject({ versions: [{ key, versionId: 'b' }] });
            } finally {
                await db.$executeRaw`DROP TRIGGER reject_group_learning`;
            }
            const trusted = await answer(visit, undefined, appToken);
            expect(trusted.statusCode, trusted.body).toBe(200);
            expect(trusted.json()).toMatchObject({ versions: [{ key, versionId: 'b' }] });
            expect(trusted.body).not.toMatch(/subscribed|Paid plan|person-a|reason|askedBy/);
            expect.soft(await reopenFlag()).toMatchObject({ askedBy: ['website', 'server'], lastAskedOnDay: observed.lastAskedOnDay });

            statements.length = 0;
            observe = true;
            try {
                expect((await answer({ consent: 'refused' }, origin)).statusCode).toBe(200);
                expect((await answer(visit, undefined, appToken)).statusCode).toBe(200);
            } finally {
                observe = false;
            }
            expect(statements.filter(sql => /^UPDATE\s+["`]DeploymentVersion["`]/iu.test(sql.trim()))).toEqual([]);

            const otherSource = await inTx(tx => createProjectSourceInTx(tx, outsider.id, {
                serverId, requestKey: randomUUID(), name: 'Other visitors', audience: [], repository,
            }));
            if (!otherSource.ok) throw new Error('Expected the other Project Source');
            const otherEnvironment = await db.deploymentEnvironment.create({ data: {
                projectSourceId: otherSource.source.id, createdByAccountId: outsider.id,
                protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                contentHeaderVersion: 0, contentBodyVersion: 0,
            } });
            const otherSaved = await action(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, {
                environmentId: otherEnvironment.id, key, expectedRevision: null, serving: { ...plainVersion, allowedOrigins: [] },
            }, outsiderToken);
            expect(otherSaved.statusCode, otherSaved.body).toBe(200);
            const otherAnswerPath = `/v1/deployments/environments/${otherEnvironment.id}/versions/answer`;
            const requestOther = (bearer: string) => app.inject({
                method: 'POST', url: otherAnswerPath, headers: { authorization: `Bearer ${bearer}` },
                payload: { path: '/', pins: [], ...visit },
            });
            expect((await requestOther(appToken)).statusCode).toBe(403);
            const otherList = () => action(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, {
                projectSourceId: otherSource.source.id, includeAskedBy: true,
            }, outsiderToken);
            expect.soft((await otherList()).json().items).toMatchObject([{ key, askedBy: [], lastAskedOnDay: null }]);
            expect((await requestOther(await mint(outsider.id, otherEnvironment.id))).statusCode).toBe(200);
            expect.soft((await otherList()).json().items).toMatchObject([{ key, askedBy: ['server'] }]);
            expect.soft(await reopenFlag()).toMatchObject({ askedBy: ['website', 'server'] });
            expect((await answer({ ...visit, audience: { ...visit.audience, personId: 'person-b' } }, undefined, appToken))
                .json()).toMatchObject({ versions: [{ key, versionId: 'a' }] });
            for (const bearer of [ownerToken, undefined]) {
                expect((await answer(visit, undefined, bearer)).statusCode).toBeGreaterThanOrEqual(400);
            }
            expect((await answer(visit, origin, appToken)).statusCode).toBe(403);
            expect((await answer({ consent: 'refused' })).json()).toMatchObject({ versions: [{ key, versionId: 'a' }] });

            const read = (suffix: string, input: object, bearer = ownerToken) => app.inject({
                method: 'POST', url: `${base}/${suffix}`, headers: { authorization: `Bearer ${bearer}` },
                payload: { serverId, ...input },
            });
            const choices = await read('audience-choices', {});
            expect(choices.statusCode, choices.body).toBe(200);
            expect(choices.json()).toEqual({ groups: [groups[1], groups[0]] });
            const explanation = await read('explanation', {
                key, path: '/', personId: visit.audience.personId, groupIds: ['unknown-group', ...groups.map(group => group.id)],
            });
            expect(explanation.statusCode, explanation.body).toBe(200);
            const [answeredVersion] = DeploymentVersionAnswerV1Schema.parse(trusted.json()).versions;
            expect(explanation.json()).toEqual({ versionId: answeredVersion!.versionId, reason: 'group', groupName: groups[0]!.name,
                ruleRevision: targeted.json().revision, ranAtMs: expect.any(Number) });
            expect((await read('explanation', { key, path: '/' }, outsiderToken)).statusCode).toBe(403);
            expect((await read('audience-choices', {}, outsiderToken)).statusCode).toBe(403);
            const template = await db.deploymentVersion.findUniqueOrThrow({ where: { environmentId_key: { environmentId: environment.id, key } } });
            const { id: _id, key: _key, ...seed } = template;
            for (const size of [2, 20]) {
                const keys = Array.from({ length: size }, (_, index) => `flag-${size}-${index}`);
                await db.deploymentVersion.createMany({ data: keys.map(key => ({ ...seed, key, lastAskedOnDay: '2000-01-01' })) });
                const before = await total();
                expect(await askAndCount()).toHaveLength(1);
                expect((await total()) - before).toBe(size);
                expect(await askAndCount()).toEqual([]);
                expect((await total()) - before).toBe(size);
            }


            const second = await write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { key: 'other-flag', expectedRevision: null, serving, originDomains: [{ origin, domainId }] });
            expect.soft(second.statusCode, second.body).toBe(200);
            const updated = { ...serving, versions: [{ id: 'a', value: { kind: 'text', text: 'Updated' } }, serving.versions[1]] };
            const retainOrigin = await write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { key: 'other-flag', expectedRevision: 1, serving: updated });
            expect.soft(retainOrigin.statusCode, retainOrigin.body).toBe(200);
            if (retainOrigin.statusCode === 200) {
                const missingProof = await write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { key: 'other-flag', expectedRevision: 2,
                    serving: { ...updated, allowedOrigins: [origin, unverifiedOrigin] } });
                expect(missingProof.statusCode, missingProof.body).toBe(403);
                expect(missingProof.json()).toMatchObject({ ok: false, error: 'deployment_access_denied',
                    details: { reason: DEPLOYMENT_VERSION_ORIGIN_UNVERIFIED_REASON_V1 } });
                const sameOrigin = await answer({ consent: 'refused' }, origin);
                expect(sameOrigin.json().versions).toContainEqual(expect.objectContaining({ key: 'other-flag', revision: 2 }));
                const removedOrigin = await write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { key: 'other-flag', expectedRevision: 2,
                    serving: { ...updated, allowedOrigins: [] } });
                expect(removedOrigin.statusCode, removedOrigin.body).toBe(200);
            }
            const restricted = await action(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, {
                projectSourceId: source.source.id, includeAskedBy: true,
            }, readerToken);
            expect.soft(restricted.statusCode).toBe(200);
            expect.soft(restricted.json().items).toEqual([{ mayChange: false, environmentId: environment.id }]);
            const access = await app.inject({ method: 'POST', url: '/v1/deployments/environments/access',
                headers: { authorization: `Bearer ${readerToken}` },
                payload: { serverId, environmentIds: [environment.id], includeDeployNames: true } });
            expect(access.statusCode, access.body).toBe(200);
            expect(access.json().items).toEqual([{ environmentId: environment.id, read: true, deploy: false,
                askNames: ['Owner on Home'] }]);
        }, { authentication: 'real' });
    });

    it('keeps a kept version through stopped rounds and turns it off only explicitly', async () => {
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const actor = await db.account.create({ data: { encryptionMode: 'plain' } });
            const source = await inTx(tx => createProjectSourceInTx(tx, actor.id, {
                serverId, requestKey: randomUUID(), name: 'Kept fallback', audience: [], repository,
            }));
            if (!source.ok) throw new Error('Expected a Project Source');
            const environment = await db.deploymentEnvironment.create({ data: {
                projectSourceId: source.source.id, createdByAccountId: actor.id, protection: 'nonProduction',
                purpose: 'standard', deployerMode: 'managers', contentHeaderVersion: 0, contentBodyVersion: 0,
            } });
            const bearer = await createAccountTokenForTests(actor.id, { kind: 'account', authority: 'present_user' });
            const requestWrite = (flagKey: string, id: DeploymentVersionWriteActionIdV1, input: object) => {
                const bound = bindHomeDomainActionHttpRequestV1(id, { serverId, environmentId: environment.id, key: flagKey, ...input });
                return app.inject({ method: 'POST', url: bound.path,
                    headers: { authorization: `Bearer ${bearer}` }, payload: bound.body as object });
            };
            const write = async (id: DeploymentVersionWriteActionIdV1, input: object, flagKey = key) => {
                const result = await requestWrite(flagKey, id, input);
                expect(result.statusCode, result.body).toBe(200);
                return DeploymentVersionWriteResultV1Schema.parse(result.json()).revision;
            };
            const readServing = async (flagKey = key) => {
                const bound = bindHomeDomainActionHttpRequestV1(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, { serverId, projectSourceId: source.source.id });
                const result = await app.inject({ method: 'POST', url: bound.path,
                    headers: { authorization: `Bearer ${bearer}` }, payload: bound.body as object });
                expect(result.statusCode, result.body).toBe(200);
                const item = DeploymentVersionListResultV1Schema.parse(result.json()).items.find(item => item.mayChange && item.key === flagKey);
                if (!item?.mayChange || !item.serving) throw new Error('Expected serving');
                return item.serving;
            };
            const answer = async (consent: 'allowed' | 'unknown' | 'refused', visitorId?: string, flagKey = key) => {
                const result = await app.inject({ method: 'POST', url: `/v1/deployments/environments/${environment.id}/versions/answer`,
                    payload: { path: '/', consent, pins: [], ...(visitorId ? { visitorId } : {}) } });
                expect(result.statusCode, result.body).toBe(200);
                return DeploymentVersionAnswerV1Schema.parse(result.json()).versions.find(version => version.key === flagKey);
            };
            const serving = {
                versions: [
                    { id: 'a', value: { kind: 'text', text: 'Original' } },
                    { id: 'b', value: { kind: 'text', text: '1-1' } },
                    { id: 'c', value: { kind: 'text', text: '2-1' } },
                ],
                originalVersionId: 'a', rules: [{ id: 'rollout', kind: 'everyone', off: false, versionId: 'a' }], allowedOrigins: [],
            };
            let revision = await write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { expectedRevision: null, serving });
            const schedule = { ruleId: 'rollout', shares: [{ versionId: 'a', percent: 0 }, { versionId: 'b', percent: 100 }], newVisitorsUntilMs: null, resultOnMs: null };
            revision = await write(DEPLOYMENT_VERSION_START_ACTION_ID_V1, { expectedRevision: revision, ...schedule });
            expect(await answer('allowed', 'round-1')).toMatchObject({ versionId: 'b' });
            revision = await write(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, { expectedRevision: revision, versionId: 'b' });
            expect(await answer('refused')).toMatchObject({ versionId: 'b' });
            const laterSchedule = { ...schedule, shares: [{ versionId: 'b', percent: 50 }, { versionId: 'c', percent: 50 }] };
            revision = await write(DEPLOYMENT_VERSION_START_ACTION_ID_V1, { expectedRevision: revision, ...laterSchedule });
            revision = await write(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, { expectedRevision: revision });
            for (const consent of ['allowed', 'unknown', 'refused'] as const) {
                expect.soft(await answer(consent, 'after-round-2')).toMatchObject({ versionId: 'b' });
            }
            expect((await readServing()).rules[0]).toMatchObject({ off: false, versionId: 'b' });
            const stoppedVersion = await db.deploymentVersion.findUniqueOrThrow({
                where: { environmentId_key: { environmentId: environment.id, key } },
                select: { id: true },
            });
            const history = await db.deploymentVersionHistory.findFirst({
                where: { versionId: stoppedVersion.id }, orderBy: { revision: 'desc' },
            });
            expect(history?.kind).toBe('stopped');
            revision = await write(DEPLOYMENT_VERSION_START_ACTION_ID_V1, {
                expectedRevision: revision, ...schedule, shares: [{ versionId: 'a', percent: 50 }, { versionId: 'c', percent: 50 }],
            });
            const running = await readServing();
            const { test: _test, ...runningPublication } = running;
            const changed = running.versions.map(version => version.id === 'b'
                ? { ...version, value: { kind: 'text', text: 'Changed fallback' } } : version);
            for (const versions of [changed, running.versions.filter(version => version.id !== 'b')]) {
                const rejected = await requestWrite(key, DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, {
                    expectedRevision: revision, serving: { ...runningPublication, versions },
                });
                expect(rejected.statusCode, rejected.body).toBe(409);
                expect(rejected.json()).toMatchObject({ error: 'deployment_conflict',
                    details: { reason: 'deployment_version_test_running' } });
            }
            revision = await write(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, { expectedRevision: revision });
            expect(await answer('refused')).toMatchObject({ versionId: 'b' });
            revision = await write(DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1, { expectedRevision: revision });
            expect(await answer('refused')).toMatchObject({ versionId: 'a' });
            const publishedKey = 'published-only';
            const published = { ...serving, rules: [{ ...serving.rules[0], versionId: 'b' }] };
            let publishedRevision = await write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { expectedRevision: null, serving: published }, publishedKey);
            expect(await answer('refused', undefined, publishedKey)).toMatchObject({ versionId: 'b' });
            const now = Date.now();
            const resultOnMs = now + 60_000;
            const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
            try {
                publishedRevision = await write(DEPLOYMENT_VERSION_START_ACTION_ID_V1, {
                    expectedRevision: publishedRevision, ...laterSchedule, resultOnMs,
                }, publishedKey);
                clock.mockReturnValue(resultOnMs);
                expect(await answer('allowed', 'never-kept', publishedKey)).toMatchObject({ versionId: 'a' });
                // Without consent nobody takes part, so the test's date leaves them what was published.
                for (const consent of ['unknown', 'refused'] as const) {
                    const ordinary = await answer(consent, 'never-kept', publishedKey);
                    expect.soft(ordinary, consent).toMatchObject({ versionId: 'b' });
                    expect.soft(ordinary).not.toHaveProperty('assignment');
                }
                await write(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, { expectedRevision: publishedRevision }, publishedKey);
                for (const consent of ['allowed', 'unknown', 'refused'] as const) {
                    expect(await answer(consent, 'never-kept', publishedKey)).toMatchObject({ versionId: 'a' });
                }
                expect((await readServing(publishedKey)).rules[0]).toMatchObject({ id: 'rollout', off: true });
            } finally {
                clock.mockRestore();
            }
        }, { authentication: 'real' });
    });
});
