import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import { WorkflowRunReadingsResultV1Schema } from '@happier-dev/protocol/workflows/workflowRunReadingsV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { AutomationV3RunMutationResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AUTOMATION_CHECK_NOW_SUBJECT_KIND } from '@happier-dev/protocol/automations/automationSubjectV1';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { BROKER_DATA_VIEW_READING_QUERY_PARAM_V1 } from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';
import { BROKER_JOBS_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { BrokerDataViewDeliverySchedulePressJobV1Schema } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';
import { hostedAlertReadingEvent } from '@/app/dataViews/hostedDataViewAlertRunEvents';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { withAuthenticatedTestApp } from '../../testkit/sqliteFastify';
import { automationRoutes } from './automationRoutes';

const origin = 'https://broker.example.test';
const submitToken = 'test-home-private-submission';

describe('Home Check now', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-hosted-check-now-',
            initAuth: true,
            env: {
                HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
                HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: origin,
                HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: submitToken,
            },
        });
    }, 120_000);

    afterAll(async () => await harness.close());

    it.each(['plain', 'e2ee'] as const)('settles one %s Run and reading through the private Broker', async encryptionMode => {
        const owner = await db.account.create({ data: {
            encryptionMode, ...(encryptionMode === 'e2ee' ? createSignedAccountContentBinding() : {}),
        } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const view = await db.dataView.create({ data: {
            accountId: owner.id, viewArtifactId: randomUUID(), sourceKind: 'broker_delivery',
            sourceRef: { kind: 'broker_delivery' }, revision: 1, consentedAt: new Date(),
            hostedSourceCiphertext: new Uint8Array(), rowLimit: 1000, outputBytesLimit: 65536,
        } });
        const pin = { brokerId: 'private-broker', permission: { permissionId: randomUUID(), permissionDigest: 'A'.repeat(43) },
            input: { sealedOperand: { keyId: 'wrapping-key', ciphertext: 'c2VhbGVk' } } };
        const nextRunAt = new Date(Date.now() + 900_000);
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: 'Analytics check', enabled: true, templateVersion: 1,
            templateCiphertext: JSON.stringify({ kind: 'observationOnly', templateVersion: 1, brokerDelivery: pin }),
            cloudJobKind: 'data_view_run', cloudDataViewId: view.id, cloudDataViewRevision: view.revision,
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'interval', everyMs: 900_000, nextRunAt } },
        }, include: { triggers: true } });
        const trigger = automation.triggers[0]!;
        const [ownerToken, otherToken] = await Promise.all([owner.id, other.id].map(accountId =>
            createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' })));
        const now = Date.now();
        const homeId = await getOrCreateServerIdentityId();
        const operationId = randomUUID();
        const sessionId = encryptionMode === 'e2ee' ? randomUUID() : null;
        const job = {
            press: { request: { v: 1, homeId, brokerId: pin.brokerId, entries: [],
                requester: { accountId: owner.id, sessionId },
                actionId: HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1, operationId,
                issuedAt: now, expiresAt: now + 60_000, inputDigest: computeActionInputApprovalDigestV1(HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1, pin.input), schedulePermission: pin.permission,
            }, signature: 'c2ln' },
            input: pin.input,
        };
        // HTTP is the boundary here. The private Broker tests exercise signature verification and operand opening.
        const projectedReading = { at: now, outcome: 'crossed' };
        const reading = { ...projectedReading, value: 17, limits: [10] };
        const brokerResult = encryptionMode === 'plain' ? { reading } : { reading: projectedReading,
            sealedReading: { kind: 'manual', permissionId: pin.permission.permissionId, operationId, sealedAnswer: 'YW5zd2Vy' } };
        const refused = { ok: false, errorCode: 'broker_credential_withdrawn', error: 'broker_credential_withdrawn' };
        let relayCount = 0;
        const lateJob = { ...job, press: { ...job.press, request: { ...job.press.request, operationId: randomUUID() } } };
        const relayed = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const refusedJob = { ...job, press: { ...job.press, request: { ...job.press.request, operationId: randomUUID() } } };
        const unreachableJob = { ...job, press: { ...job.press, request: { ...job.press.request, operationId: randomUUID() } } };
        const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
            relayCount += 1;
            const endpoint = new URL(String(url));
            expect(endpoint.origin + endpoint.pathname).toBe(`${origin}${BROKER_JOBS_PATH_V1}`);
            expect(endpoint.searchParams.get(BROKER_DATA_VIEW_READING_QUERY_PARAM_V1)).toBe(encryptionMode);
            expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${submitToken}`);
            const body = BrokerDataViewDeliverySchedulePressJobV1Schema.parse(JSON.parse(String(init?.body)));
            const submittedOperationId = body.press.request.operationId;
            if (submittedOperationId === refusedJob.press.request.operationId) {
                expect(body).toEqual(refusedJob);
                return Response.json(refused, { status: 403 });
            }
            if (submittedOperationId === unreachableJob.press.request.operationId) {
                expect(body).toEqual(unreachableJob);
                throw Object.assign(new Error('Connection refused'), { code: 'ECONNREFUSED' });
            }
            if (submittedOperationId === lateJob.press.request.operationId) {
                relayed.resolve();
                await release.promise;
                return Response.json({ ok: true, result: { ...brokerResult,
                    ...(brokerResult.sealedReading && { sealedReading: { ...brokerResult.sealedReading, operationId: submittedOperationId } }),
                } });
            }
            expect(body).toEqual(job);
            return Response.json({ ok: true, result: brokerResult });
        });
        try {
            await withAuthenticatedTestApp(automationRoutes, async app => {
                const press = (token = ownerToken, hostedCheckPress = job, agentAuthority = false) => app.inject({
                    method: 'POST', url: `/v3/automations/${automation.id}/run-now`,
                    headers: { authorization: `Bearer ${token}`,
                        ...(agentAuthority && { [AUTHORITY_CEILING_HEADER_V1]: 'account_automation' }) },
                    payload: { checkTriggerId: trigger.id, hostedCheckPress },
                });
                const unapproved = await press(ownerToken, job, true);
                expect(unapproved.statusCode, unapproved.body).toBe(403);
                expect(unapproved.json()).toEqual({ error: 'present_user_required' });
                expect(relayCount).toBe(0);
                const [first, replay] = await Promise.all([press(), press()]);
                expect(first.statusCode, first.body).toBe(200);
                const run = AutomationV3RunMutationResponseSchema.parse(first.json()).run;
                expect(run).toMatchObject({
                    triggerId: null, state: 'succeeded', cause: { kind: 'manual' },
                });
                expect(await db.automationRun.findUnique({ where: { id: run.id }, select: {
                    triggerId: true, cloudJobKind: true, subjectKind: true, subjectKey: true,
                    causeInvokedByOwner: true, originSessionId: true, leaseExpiresAt: true,
                } })).toEqual({ triggerId: null, cloudJobKind: 'data_view_run',
                    subjectKind: AUTOMATION_CHECK_NOW_SUBJECT_KIND, subjectKey: trigger.id,
                    causeInvokedByOwner: sessionId === null ? true : null, originSessionId: null, leaseExpiresAt: null });
                expect(replay.statusCode, replay.body).toBe(200);
                expect(AutomationV3RunMutationResponseSchema.parse(replay.json()).run.id).toBe(run.id);
                expect(relayCount).toBe(2);

                const events = await db.automationRunEvent.findMany({
                    where: { runId: run.id }, select: { type: true, payload: true },
                });
                const settledResult = { ...brokerResult, reading: { ...brokerResult.reading, told: false } };
                expect(events).toEqual([{ type: hostedAlertReadingEvent, payload: settledResult }]);
                expect(await db.automationTrigger.findUnique({ where: { id: trigger.id }, select: { nextRunAt: true } }))
                    .toEqual({ nextRunAt });

                const history = (token: string, payload: object) => app.inject({
                    method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
                    headers: { authorization: `Bearer ${token}` }, payload,
                });
                const readingsRequest = { operation: 'readings', triggerIds: [trigger.id] };
                const readings = await history(ownerToken, readingsRequest);
                expect(readings.statusCode, readings.body).toBe(200);
                expect(WorkflowRunReadingsResultV1Schema.parse(readings.json())).toEqual({
                    readingsByTriggerId: { [trigger.id]: [{ runId: run.id, ...settledResult,
                        ...(encryptionMode === 'e2ee' && { automationId: automation.id }) }] },
                });
                const listed = await history(ownerToken, {
                    operation: 'list', request: { triggerId: trigger.id, projection: 'activity' }, pageByteLimit: 65536,
                });
                expect(listed.statusCode, listed.body).toBe(200);
                expect(listed.json()).toMatchObject({ runs: [{ id: run.id,
                    origin: { kind: 'automation', automationId: automation.id, cause: { kind: 'manual' } } }] });
                if (brokerResult.sealedReading) expect(listed.body).not.toContain(brokerResult.sealedReading.sealedAnswer);
                const outsiderHistory = await history(otherToken, readingsRequest);
                expect(outsiderHistory.statusCode, outsiderHistory.body).toBe(200);
                expect(outsiderHistory.json()).toEqual({ readingsByTriggerId: {} });

                const outsider = await press(otherToken);
                expect(outsider.statusCode).toBe(403);
                const substituted = await press(ownerToken, { ...job, press: { ...job.press, request: {
                    ...job.press.request, schedulePermission: { ...pin.permission, permissionId: randomUUID() },
                } } });
                expect(substituted.statusCode).toBe(409);
                expect(relayCount).toBe(2);

                const refusedResponse = await press(ownerToken, refusedJob);
                expect(refusedResponse.statusCode, refusedResponse.body).toBe(409);
                expect(refusedResponse.json()).toMatchObject({ error: refused.errorCode });
                expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(1);

                const unreachable = await press(ownerToken, unreachableJob);
                expect(unreachable.statusCode, unreachable.body).toBe(409);
                expect(unreachable.json()).toEqual({ error: 'broker_operation_unavailable' });
                expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(1);

                await db.dataView.update({ where: { id: view.id }, data: { revision: view.revision + 1 } });
                const stale = await press();
                expect(stale.statusCode, stale.body).toBe(409);
                expect(stale.json()).toEqual({ error: 'data_view_revision_invalidated' });
                expect(relayCount).toBe(4);
                expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(1);

                await db.dataView.update({ where: { id: view.id }, data: { revision: view.revision } });
                const late = press(ownerToken, lateJob);
                await relayed.promise;
                try {
                    const { input: _endedInput, ...retiredPin } = pin;
                    await db.automation.update({ where: { id: automation.id }, data: {
                        enabled: false,
                        templateCiphertext: JSON.stringify({ kind: 'observationOnly', templateVersion: 1, brokerDelivery: retiredPin }),
                    } });
                } finally {
                    release.resolve();
                }
                const settledAfterWithdrawal = await late;
                expect.soft(settledAfterWithdrawal.statusCode, settledAfterWithdrawal.body).toBe(409);
                expect.soft(settledAfterWithdrawal.json()).toEqual({ error: 'data_view_rearm_required' });
                const retired = await press();
                expect(retired.statusCode, retired.body).toBe(409);
                expect.soft(retired.json()).toEqual({ error: 'data_view_rearm_required' });
                expect(relayCount).toBe(5);
                expect(await db.automationRun.count({ where: { automationId: automation.id } })).toBe(1);
            }, { authentication: 'real' });
        } finally {
            fetch.mockRestore();
        }
    });
});
