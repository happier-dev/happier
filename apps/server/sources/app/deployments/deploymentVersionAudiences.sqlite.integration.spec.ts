import type { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import {
    DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1,
    DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, DEPLOYMENT_VERSION_START_ACTION_ID_V1, DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1,
    type DeploymentVersionWriteActionIdV1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { evaluateWorkflowMetricSeries } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { type DeploymentVersionAnswerV1, DeploymentVersionListResultV1Schema, type DeploymentVersionPinV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerDeploymentRoutes } from '@/app/api/routes/deployments/deploymentRoutes';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { repository } from './hostedDeploymentTargetRead.testFixture';

const serverId = `srv_${'c'.repeat(32)}`;
const answerKey = 'multi-audience';

describe('Deployment versions with a tested 10% and another audience', () => {
    let sqlite: LightSqliteHarness;
    beforeAll(async () => {
        sqlite = await createLightSqliteHarness({
            tempDirPrefix: 'deployment-version-audiences-', initEncrypt: true, initAuth: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId, AUTH_REQUIRED_LOGIN_PROVIDERS: '' },
        });
    }, 180_000);
    afterAll(async () => { if (sqlite) await sqlite.close(); });

    it('copies known group names and explains a group rule even without a saved name', async () => {
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const bearer = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
            const headers = { authorization: `Bearer ${bearer}` };
            const project = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId, requestKey: randomUUID(), name: 'Audience copy', audience: [], repository,
            }));
            if (!project.ok) throw new Error(project.error);
            const createEnvironment = () => db.deploymentEnvironment.create({ data: {
                projectSourceId: project.source.id, createdByAccountId: owner.id,
                protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                contentHeaderVersion: 0, contentBodyVersion: 0,
            } });
            const source = await createEnvironment();
            const target = await createEnvironment();
            await db.deploymentVersionAudienceGroup.create({ data: { environmentId: source.id, id: 'members', name: 'Members' } });
            const action = (id: DeploymentVersionWriteActionIdV1 | typeof DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, input: object) => {
                const bound = bindHomeDomainActionHttpRequestV1(id, { serverId, ...input });
                return app.inject({ method: 'POST', url: bound.path, headers, payload: bound.body as object });
            };
            const rules = [
                { id: 'group', kind: 'group', groupIds: ['members', 'unlabelled'], versionId: 'b', off: false },
                { id: 'rollout', kind: 'share', percent: 10, versionId: 'b', off: false },
            ];
            const versions = ['a', 'b'].map(id => ({ id, value: { kind: 'text', text: id.toUpperCase() } }));
            for (const [environment, initialRules] of [[source, rules], [target, rules.slice(1)]] as const) {
                const saved = await action(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, {
                    environmentId: environment.id, key: answerKey, expectedRevision: null,
                    serving: { versions, originalVersionId: 'a', rules: initialRules, allowedOrigins: [] },
                });
                expect(saved.statusCode, saved.body).toBe(200);
            }
            const list = async () => {
                const response = await action(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, { projectSourceId: project.source.id });
                expect(response.statusCode, response.body).toBe(200);
                return response.json<z.infer<typeof DeploymentVersionListResultV1Schema>>().items;
            };
            const audience = { groups: [{ id: 'members', name: 'Members' }, { id: 'unlabelled', name: 'unlabelled' }], share: 10 };
            expect.soft((await list()).find(item => item.environmentId === source.id)).toMatchObject({ audience });
            const boundCopy = bindHomeDomainActionHttpRequestV1(DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, {
                serverId, environmentId: target.id, key: answerKey, expectedRevision: 1, rules,
            });
            const copy = await app.inject({ method: 'POST', url: boundCopy.path, headers,
                payload: { ...(boundCopy.body as object), copyFromEnvironmentId: source.id } });
            expect.soft(copy.statusCode, copy.body).toBe(200);
            expect.soft((await list()).find(item => item.environmentId === target.id)).toMatchObject({ audience });
            const why = await app.inject({ method: 'POST', url: `/v1/deployments/environments/${source.id}/versions/explanation`,
                headers, payload: { serverId, key: answerKey, path: '/', groupIds: ['unlabelled'] } });
            expect(why.statusCode, why.body).toBe(200);
            expect.soft(why.json()).toMatchObject({ versionId: 'b', groupName: 'unlabelled' });
        }, { authentication: 'real' });
    });

    it('serves both audiences through Stop, Keep, Off, Save, and the two dates', async () => {
        await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const bearer = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
            const source = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                serverId, requestKey: randomUUID(), name: 'Two audiences', audience: [], repository,
            }));
            if (!source.ok) throw new Error('Expected a Project Source');
            const fixture = async (ordinary = 'a', off = false, threeAudiences = false, firstOff = off, percent = 10) => {
                const environment = await db.deploymentEnvironment.create({ data: {
                    projectSourceId: source.source.id, createdByAccountId: owner.id,
                    protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                    contentHeaderVersion: 0, contentBodyVersion: 0,
                } });
                const serving = {
                    versions: ['a', 'b', 'c'].map(id => ({ id, value: { kind: 'text', text: id.toUpperCase() } })),
                    originalVersionId: 'a', rules: [
                        { id: 'rollout', kind: 'share', percent, versionId: ordinary, off: firstOff },
                        ...(threeAudiences ? [{ id: 'second', kind: 'share', percent: 50, versionId: 'b', off }] : []),
                        { id: 'fallback', kind: 'everyone', versionId: 'b', off },
                    ], allowedOrigins: [],
                };
                const action = (id: DeploymentVersionWriteActionIdV1 | typeof DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, payload: object) => {
                    const bound = bindHomeDomainActionHttpRequestV1(id, { serverId, ...payload });
                    return app.inject({ method: 'POST', url: bound.path,
                        headers: { authorization: `Bearer ${bearer}` }, payload: bound.body as object });
                };
                const write = (id: DeploymentVersionWriteActionIdV1, expectedRevision: number | null, payload = {}) =>
                    action(id, { environmentId: environment.id, key: answerKey, expectedRevision, ...payload });
                const save = (revision: number | null, newOff = off, versionId = ordinary) => write(
                    DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, revision,
                    { serving: { ...serving, rules: serving.rules.map(rule => ({
                        ...rule, off: newOff, versionId: rule.id === 'rollout' ? versionId : rule.versionId,
                    })) } },
                );
                const start = (revision: number, versionId = 'b', dates = { newVisitorsUntilMs: null, resultOnMs: null } as {
                    newVisitorsUntilMs: number | null; resultOnMs: number | null;
                }, ruleId = 'rollout') => write(DEPLOYMENT_VERSION_START_ACTION_ID_V1, revision, {
                    ruleId, shares: [{ versionId: 'a', percent: 50 }, { versionId, percent: 50 }], ...dates,
                });
                const answer = async (visitorId: string, pins: DeploymentVersionPinV1[] = [], consent: 'allowed' | 'refused' | 'unknown' = 'allowed') => {
                    const response = await app.inject({
                        method: 'POST', url: `/v1/deployments/environments/${environment.id}/versions/answer`,
                        payload: { path: '/', consent, pins, visitorId },
                    });
                    expect(response.statusCode, response.body).toBe(200);
                    const version = response.json<DeploymentVersionAnswerV1>().versions.find(item => item.key === answerKey);
                    if (!version) throw new Error('Expected public answer for the flag');
                    return version;
                };
                const reopen = async () => {
                    const response = await action(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, { projectSourceId: source.source.id });
                    expect(response.statusCode, response.body).toBe(200);
                    const row = response.json<z.infer<typeof DeploymentVersionListResultV1Schema>>().items
                        .find(item => item.environmentId === environment.id);
                    if (!row?.mayChange || !row.serving) throw new Error('Expected the saved rules');
                    expect.soft(row.serving.rules.find((rule: { id: string }) => rule.id === 'fallback'))
                        .toMatchObject({ versionId: 'b' });
                    return row.serving;
                };
                const created = await write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, null, { serving });
                expect(created.statusCode, created.body).toBe(200);
                return { answer, reopen, save, start, write };
            };
            const on = await fixture();
            expect((await on.start(1)).statusCode).toBe(200);
            const recruited = await Promise.all(Array.from({ length: 200 }, async (_, index) => {
                const id = `visitor-${index}`;
                return { id, ...await on.answer(id) };
            }));
            const ten = recruited.filter(view => view.assignment).slice(0, 10);
            const ninety = recruited.filter(view => !view.assignment).slice(0, 90);
            expect(ten).toHaveLength(10);
            expect(ninety).toHaveLength(90);
            expect(ten.some(view => view.versionId === 'a')).toBe(true);
            expect(ten.some(view => view.versionId === 'b')).toBe(true);
            const allVisitors = [...ten, ...ninety];
            const checkAudiences = async (target: typeof on, inside: string, outside: string, revision: number) => {
                const versions = await Promise.all(allVisitors.map(view =>
                    target.answer(view.id, view.assignment ? [view.assignment] : [])));
                expect.soft(versions.map(row => row.versionId)).toEqual([...ten.map(() => inside), ...ninety.map(() => outside)]);
                expect.soft(versions.every(row => row.revision === revision && !row.assignment)).toBe(true);
            };
            const changed = async (result: Promise<{ statusCode: number; body: string }>) => {
                const response = await result;
                expect(response.statusCode, response.body).toBe(200);
            };
            await changed(on.write(DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1, 2));
            const staleKeep = await on.write(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, 2, { versionId: 'b' });
            expect.soft(staleKeep.statusCode).toBe(409);
            await checkAudiences(on, 'a', 'b', 3);
            // A second Turn off without a running test affects the whole flag.
            await changed(on.write(DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1, 3));
            await checkAudiences(on, 'a', 'a', 4);

            const stop = await fixture('b');
            await changed(stop.start(1, 'c'));
            await changed(stop.write(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, 2));
            await checkAudiences(stop, 'a', 'b', 3);
            expect.soft((await stop.reopen()).rules[0]).toMatchObject({ versionId: 'b', off: true });

            // The failed check's saved way back is an Off write at the admitted revision.
            const failedCheck = await fixture();
            await changed(failedCheck.start(1));
            const savedWayBack = { actionId: DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1, revision: 2 };
            const check = (value: number) => evaluateWorkflowMetricSeries({
                periods: [{ period: { from: 0, to: 3_600_000 }, value }],
                provenance: { queryRef: 'checkout-failure-rate', completeness: { complete: true } },
            }, { kind: 'threshold', direction: 'above', threshold: 25, seasonality: 'none' }).evaluation;
            expect(check(50).kind).toBe('anomaly');
            await changed(failedCheck.write(savedWayBack.actionId as DeploymentVersionWriteActionIdV1, savedWayBack.revision));
            expect(check(10).kind).toBe('normal');
            expect.soft((await failedCheck.write(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, 2, { versionId: 'b' })).statusCode).toBe(409);
            await checkAudiences(failedCheck, 'a', 'b', 3);

            const off = await fixture('b', true);
            await changed(off.start(1, 'c'));
            const rolloutVisitors = recruited.filter(view => view.assignment);
            const initial = await Promise.all(rolloutVisitors.map(view => off.answer(view.id)));
            const inC = initial.findIndex(view => view.versionId === 'c' && view.assignment);
            expect.soft(inC).toBeGreaterThanOrEqual(0);
            const testedVisitor = rolloutVisitors[Math.max(0, inC)].id;
            expect.soft(await off.answer(testedVisitor, [], 'refused')).toMatchObject({ versionId: 'a' });
            expect.soft(await off.answer(ninety[0].id)).toMatchObject({ versionId: 'a' });
            expect.soft((await off.reopen()).rules.find((rule: { id: string }) => rule.id === 'fallback')?.off).toBe(true);
            const turnOnDuringTest = await off.save(2, false);
            expect.soft(turnOnDuringTest.statusCode).toBe(409);
            if (turnOnDuringTest.statusCode === 409) {
                expect.soft(JSON.parse(turnOnDuringTest.body)).toMatchObject({
                    details: { reason: 'deployment_version_test_running' },
                });
            }
            const activeRevision = 2;
            await changed(off.write(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, activeRevision));
            await checkAudiences(off, 'a', 'a', activeRevision + 1);
            expect.soft((await off.reopen()).rules.find((rule: { id: string }) => rule.id === 'fallback')?.off).toBe(true);
            await changed(off.start(activeRevision + 1, 'c'));
            await changed(off.write(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, activeRevision + 2, { versionId: 'c' }));
            await checkAudiences(off, 'c', 'a', activeRevision + 3);
            expect.soft((await off.reopen()).rules.find((rule: { id: string }) => rule.id === 'fallback')?.off).toBe(true);
            await changed(off.write(DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1, activeRevision + 3));
            await checkAudiences(off, 'a', 'a', activeRevision + 4);
            const offAgain = await off.reopen();
            expect.soft(offAgain.rules.find(rule => rule.id === 'fallback')).toMatchObject({ versionId: 'b', off: true });
            await changed(off.write(DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, activeRevision + 4, {
                rules: offAgain.rules.map(rule => ({ ...rule, off: false })),
            }));
            await checkAudiences(off, 'c', 'b', activeRevision + 5);
            expect.soft((await off.reopen()).rules.every(rule => !rule.off)).toBe(true);

            const saveOff = await fixture();
            await changed(saveOff.start(1));
            const refusedOff = await saveOff.save(2, true);
            expect.soft(refusedOff.statusCode).toBe(409);
            expect.soft(refusedOff.json()).toMatchObject({ details: { reason: 'deployment_version_test_running' } });
            const { test: _test, ...publication } = await saveOff.reopen();
            const changedFallback = await saveOff.write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, 2, {
                serving: { ...publication, rules: publication.rules.map(rule =>
                    rule.id === 'fallback' ? { ...rule, versionId: 'c' } : rule) },
            });
            expect.soft(changedFallback.statusCode).toBe(409);
            expect.soft(changedFallback.json()).toMatchObject({ details: { reason: 'deployment_version_test_running' } });
            expect.soft((await saveOff.reopen()).rules.every((rule: { off: boolean }) => !rule.off)).toBe(true);

            for (const firstOff of [true, false]) {
                const multiple = await fixture('b', true, true, firstOff);
                await changed(multiple.start(1, 'c'));
                const first = ten[0].id;
                await changed(multiple.write(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, 2, { versionId: 'c' }));
                expect.soft((await multiple.reopen()).rules).toContainEqual({
                    id: 'rollout', kind: 'share', percent: 10, versionId: 'c', off: false, kept: true,
                });
                await changed(multiple.start(3, 'b', undefined, 'second'));
                const outsideFirst = await Promise.all(ninety.map(async ({ id }) => ({ id, version: await multiple.answer(id) })));
                const second = outsideFirst.find(sample => sample.version.assignment?.versionId === 'b');
                const third = outsideFirst.find(sample => sample.version.assignment === undefined);
                expect(second).toBeDefined();
                expect(third).toBeDefined();
                expect.soft(await multiple.answer(first)).toMatchObject({ versionId: 'c', revision: 4 });
                expect.soft(third?.version).toMatchObject({ versionId: 'a', revision: 4 });
                await changed(multiple.write(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, 4));
                expect.soft(await multiple.answer(first)).toMatchObject({ versionId: 'c', revision: 5 });
                expect.soft(await multiple.answer(second!.id)).toMatchObject({ versionId: 'a', revision: 5 });
                expect.soft(await multiple.answer(third!.id)).toMatchObject({ versionId: 'a', revision: 5 });
                await changed(multiple.write(DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1, 5));
                expect.soft(await multiple.answer(first)).toMatchObject({ versionId: 'a', revision: 6 });
                expect.soft(await multiple.answer(second!.id)).toMatchObject({ versionId: 'a', revision: 6 });
                expect.soft(await multiple.answer(third!.id)).toMatchObject({ versionId: 'a', revision: 6 });
                expect.soft((await multiple.reopen()).rules).toEqual([
                    { id: 'rollout', kind: 'share', percent: 10, versionId: 'c', off: true },
                    { id: 'second', kind: 'share', percent: 50, versionId: 'b', off: true },
                    { id: 'fallback', kind: 'everyone', versionId: 'b', off: true },
                ]);
            }

            const consent = await fixture('b', false, false, false, 100);
            await changed(consent.start(1, 'c'));
            expect.soft(await consent.answer(ten[0].id, [], 'unknown')).toMatchObject({ versionId: 'b' });
            expect.soft((await consent.answer(ten[0].id, [], 'unknown')).assignment).toBeUndefined();

            const dated = await fixture('b');
            const cutoff = Date.now() + 60_000;
            const result = cutoff + 60_000;
            await changed(dated.start(1, 'c', { newVisitorsUntilMs: cutoff, resultOnMs: result }));
            const enrolled = recruited.filter(view => view.assignment);
            const before = await Promise.all(enrolled.map(view => dated.answer(view.id)));
            const assigned = before.findIndex(view => view.assignment?.versionId === 'c');
            expect(assigned).toBeGreaterThanOrEqual(0);
            const pinned = before[assigned].assignment!;
            expect.soft(pinned).toMatchObject({ round: 1, allocationRevision: 2 });
            const clock = vi.spyOn(Date, 'now').mockReturnValue(cutoff);
            try {
                expect.soft(await dated.answer(enrolled[assigned].id)).toMatchObject({ versionId: 'a' });
                expect.soft(await dated.answer(enrolled[assigned].id, [pinned])).toMatchObject({ versionId: 'c', assignment: pinned });
                clock.mockReturnValue(result);
                expect.soft(await dated.answer(enrolled[assigned].id, [pinned])).toMatchObject({ versionId: 'a' });
                await changed(dated.write(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, 2));
                expect.soft(await dated.answer(enrolled[assigned].id, [pinned])).toMatchObject({ versionId: 'a', revision: 3 });
                expect.soft(await dated.answer(ninety[0].id)).toMatchObject({ versionId: 'b', revision: 3 });
                const stopped = await dated.reopen();
                expect.soft(stopped).toMatchObject({ test: { state: 'stopped', keptVersionId: null } });
                expect.soft(stopped.rules[0]).toMatchObject({ versionId: 'b', off: true });
                const lateKeep = await dated.write(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, 2, { versionId: 'c' });
                expect.soft(lateKeep.statusCode).toBe(409);
                expect.soft(lateKeep.json()).toMatchObject({ error: 'deployment_conflict' });
                expect.soft((await dated.write(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, 3, { versionId: 'c' })).json())
                    .toMatchObject({ error: 'deployment_invalid' });
                await changed(dated.write(DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, 3, {
                    rules: stopped.rules.map(rule =>
                        rule.id === 'rollout' ? { ...rule, off: false } : rule),
                }));
                expect.soft(await dated.answer(enrolled[assigned].id)).toMatchObject({ versionId: 'b', revision: 4 });
            } finally {
                clock.mockRestore();
            }
        }, { authentication: 'real' });
    }, 120_000);
});

describe.each(['plain', 'e2ee'] as const)('moving a saved flag step for a %s Account', encryptionMode => {
    it('uses the saved rules and refuses both stale and fresh moves after Off', async () => {
        const sqlite = await createLightSqliteHarness({
            tempDirPrefix: 'deployment-version-step-move-', initEncrypt: true, initAuth: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: serverId, AUTH_REQUIRED_LOGIN_PROVIDERS: '' },
        });
        try {
            await withAuthenticatedTestApp(registerDeploymentRoutes, async app => {
                const owner = await db.account.create({ data: { encryptionMode } });
                const bearer = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
                const project = await inTx(tx => createProjectSourceInTx(tx, owner.id, {
                    serverId, requestKey: randomUUID(), name: 'Flag steps', audience: [], repository,
                }));
                if (!project.ok) throw new Error(project.error);
                const collector = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: '{}' } });
                const environment = await db.deploymentEnvironment.create({ data: {
                    projectSourceId: project.source.id, createdByAccountId: owner.id,
                    protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
                    contentHeaderVersion: 0, contentBodyVersion: 0, telemetryMachineId: collector.id,
                } });
                const url = '/v1/deployments/environments/' + environment.id + '/versions/';
                const write = (path: string, expectedRevision: number | null, fields: object = {}) => app.inject({
                    method: 'POST', url: url + path, headers: { authorization: `Bearer ${bearer}` },
                    payload: { serverId, environmentId: environment.id, key: answerKey, expectedRevision, ...fields },
                });
                const ok = async (response: ReturnType<typeof write>, revision: number) => {
                    const result = await response;
                    expect(result.statusCode, result.body).toBe(200);
                    expect(result.json()).toMatchObject({ revision });
                };
                const rule = { id: 'rollout', kind: 'share', versionId: 'b', percent: 10, off: false };
                await ok(write('save', null, { serving: { originalVersionId: 'a', allowedOrigins: [], rules: [],
                    versions: [
                        { id: 'a', value: { kind: 'text', text: 'a' } },
                        { id: 'b', value: { kind: 'branch', name: 'b' } },
                    ] } }), 1);
                await ok(write('set-audience', 1, { rules: [rule], steps: { ruleId: rule.id, versionId: 'b', percents: [10, 50, 100] } }), 2);
                const comparison = async () => {
                    const bound = bindHomeDomainActionHttpRequestV1(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, {
                        serverId, projectSourceId: project.source.id, includeSteps: true,
                    });
                    const response = await app.inject({ method: 'POST', url: bound.path, headers: { authorization: `Bearer ${bearer}` },
                        payload: bound.body as object });
                    expect(response.statusCode, response.body).toBe(200);
                    const flag = DeploymentVersionListResultV1Schema.parse(response.json()).items[0];
                    return flag?.mayChange ? flag.steps?.comparison : undefined;
                };
                expect(await comparison()).toEqual({
                    key: answerKey, firstRevision: 2, lastRevision: 2, publishedAtMs: expect.any(Number),
                    baselineVersionId: 'a', challengerVersionId: 'b', gaps: [],
                });
                const { recordHostedVersionEvidenceGapInTx } = await import('./deploymentVersionService');
                const rollback = { reason: 'rollback' as const, since: Date.now() };
                await inTx(tx => recordHostedVersionEvidenceGapInTx(tx, environment.id, rollback,
                    [{ key: answerKey, versionId: 'b', contained: false }]));
                expect(await comparison()).toMatchObject({ gaps: [rollback] });
                await ok(write('move-step', 2, { direction: 'on' }), 3);
                expect(await comparison()).toMatchObject({ gaps: [] });
                expect(await comparison()).toMatchObject({ firstRevision: 3, lastRevision: 3 });
                expect((await write('move-step', 2, { direction: 'back' })).statusCode).toBe(409);
                await ok(write('move-step', 3, { direction: 'back' }), 4);
                expect(await db.deploymentVersionHistory.findFirst({
                    where: { version: { key: answerKey, environmentId: environment.id } }, orderBy: { revision: 'desc' },
                })).toMatchObject({ kind: 'stepRestored' });
                expect(await comparison()).toBeUndefined();
                expect(await db.artifact.count({ where: { accountId: owner.id } })).toBe(0);
                await ok(write('start', 4, { ruleId: rule.id, shares: [{ versionId: 'a', percent: 50 }, { versionId: 'b', percent: 50 }],
                    newVisitorsUntilMs: null, resultOnMs: null }), 5);
                expect((await write('move-step', 5, { direction: 'back' })).json()).toMatchObject({
                    details: { reason: 'deployment_version_test_running' },
                });
                await ok(write('turn-off', 5), 6);
                for (const expectedRevision of [5, 6]) {
                    for (const direction of ['on', 'back']) {
                        const refused = await write('move-step', expectedRevision, { direction });
                        expect(refused.statusCode, refused.body).toBe(409);
                        expect(refused.json()).toMatchObject({ error: 'deployment_conflict' });
                    }
                }
                const row = await db.deploymentVersion.findUniqueOrThrow({ where: { environmentId_key: {
                    environmentId: environment.id, key: answerKey,
                } } });
                expect(row).toMatchObject({ revision: 6, steps: null, serving: { rules: [{ ...rule, off: true }] } });
                await ok(write('set-audience', 6, { rules: [rule], steps: { ruleId: rule.id, versionId: 'b', percents: [10, 50] } }), 7);
                await ok(write('move-step', 7, { direction: 'back' }), 8);
                expect(await db.deploymentVersion.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
                    revision: 8, steps: null, serving: { rules: [{ ...rule, off: true }] },
                });
            }, { authentication: 'real' });
        } finally { await sqlite.close(); }
    }, 60_000);
});
