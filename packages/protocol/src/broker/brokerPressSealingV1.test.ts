import { describe, expect, it } from 'vitest';

import { BROKER_DATA_VIEW_DELIVERY_SCHEDULED_READING_ANSWER_KIND_V1 } from '../dataViews/brokerDataViewDeliveryV1.js';
import { HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1 } from '../dataViews/hostedDataViewActionIdsV1.js';
import { DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1 } from '../deployments/deploymentActionIdsV1.js';
import { formatQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import { brokerCanonicalBytesV1 } from './brokerEntryV1.js';
import {
    BrokerJobV1Schema, BrokerPressV1Schema, createBrokerPressSealContextV1, createBrokerPressSigningInputV1,
    deriveBrokerDataViewDeliverySchedulePressOperationIdV1,
    type BrokerDataViewDeliverySchedulePressV1, type BrokerPressV1,
} from './brokerJobV1.js';
import {
    BROKER_DATA_VIEW_DELIVERY_SCHEDULE_PRESS_ANSWER_KIND_V1,
    BrokerDataViewDeliverySchedulePressAnswerV1Schema,
    BrokerDataViewDeliverySchedulePressJobV1Schema,
    BrokerDataViewDeliverySchedulePressResultV1Schema,
    BrokerJobRequestWithScheduleV1Schema, BrokerJobSubmissionV1Schema,
} from './brokerPermissionV1.js';
import { openBrokerAnswerV1, sealBrokerAnswerV1 } from './brokerOAuthV1.js';

const request = {
    v: 1,
    brokerId: 'broker',
    homeId: 'home',
    requester: { accountId: 'account', sessionId: null },
    operationId: 'b6f2c51a-1742-4cce-beca-a1ede4ad5f25',
    actionId: DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1,
    issuedAt: 1000,
    expiresAt: 2000,
    entries: [{ entryDigest: 'A'.repeat(43) }],
    inputDigest: 'A'.repeat(42) + 'Q',
} satisfies BrokerPressV1;
const sealedInput = { keyId: 'fixture', ciphertext: 'Zml4dHVyZQ' };
const dataViewDeliverySchedulePress = {
    ...request,
    actionId: HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1,
    entries: [],
    schedulePermission: { permissionId: '978e2e65-7c29-413e-8250-3f563e35dc36', permissionDigest: 'A'.repeat(42) + 'w' },
} satisfies BrokerDataViewDeliverySchedulePressV1;
const dataViewDeliveryScheduleJob = {
    press: { request: dataViewDeliverySchedulePress, signature: 'c2ln' },
    input: { sealedOperand: sealedInput },
};

describe('Broker owner press operands', () => {
    it('authenticates the ciphertext and wrapping key while retaining legacy signature bytes', () => {
        const unsealed = createBrokerPressSigningInputV1(request);
        expect(unsealed).toEqual(brokerCanonicalBytesV1({ domain: 'happier:broker:press:v1', request }));
        const signed = createBrokerPressSigningInputV1(request, sealedInput);
        expect(signed).not.toEqual(unsealed);
        expect(signed).not.toEqual(createBrokerPressSigningInputV1(request, { ...sealedInput, ciphertext: 'YW5vdGhlcg' }));
        expect(signed).not.toEqual(createBrokerPressSigningInputV1(request, { ...sealedInput, keyId: 'other' }));
    });

    it('binds ciphertext to the input digest, exact press, and installed wrapping key', () => {
        const context = createBrokerPressSealContextV1(request, sealedInput.keyId);
        expect(context).not.toEqual(createBrokerPressSealContextV1({ ...request, inputDigest: 'A'.repeat(42) + 'g' }, sealedInput.keyId));
        expect(context).not.toEqual(createBrokerPressSealContextV1({
            ...request, operationId: '18a49a87-8415-4259-a39d-04b4ea796ac5',
        }, sealedInput.keyId));
        expect(context).not.toEqual(createBrokerPressSealContextV1({
            ...request, requester: { ...request.requester, accountId: 'other-account' },
        }, sealedInput.keyId));
        expect(context).not.toEqual(createBrokerPressSealContextV1(request, 'other'));
    });

    it('admits sealed owner operands for deployment bindings and unscheduled installed Actions', () => {
        const job = { press: { request, signature: 'c2ln' }, input: {}, sealedInput };
        const installed = {
            ...request, actionId: formatQualifiedPluginActionId({ pluginId: 'test.broker-fixture', localId: 'read' }),
        };
        expect(BrokerJobV1Schema.safeParse(job).success).toBe(true);
        expect(BrokerJobV1Schema.safeParse({ ...job, press: { ...job.press, request: installed } }).success).toBe(true);
        expect(BrokerJobV1Schema.safeParse({
            ...job, press: { ...job.press, request: {
                ...installed, schedulePermission: { permissionId: request.operationId, permissionDigest: request.inputDigest },
            } },
        }).success).toBe(false);
        expect(BrokerJobV1Schema.safeParse({
            ...job, press: { ...job.press, request: { ...request, actionId: DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1 } },
        }).success).toBe(false);
    });

    it('keeps the empty-entry Schedule Data View delivery press outside generic submission routes', () => {
        expect(BrokerPressV1Schema.safeParse(dataViewDeliverySchedulePress).success).toBe(false);
        expect(BrokerJobV1Schema.safeParse(dataViewDeliveryScheduleJob).success).toBe(false);
        expect(BrokerJobRequestWithScheduleV1Schema.safeParse(dataViewDeliveryScheduleJob).success).toBe(false);
        expect(BrokerJobSubmissionV1Schema.safeParse(dataViewDeliveryScheduleJob).success).toBe(false);
        expect(BrokerDataViewDeliverySchedulePressJobV1Schema.safeParse(dataViewDeliveryScheduleJob).success).toBe(true);
        expect(BrokerDataViewDeliverySchedulePressJobV1Schema.safeParse({
            ...dataViewDeliveryScheduleJob,
            press: { ...dataViewDeliveryScheduleJob.press, request: {
                ...dataViewDeliverySchedulePress, actionId: DEPLOYMENT_OBSERVATION_GET_ACTION_ID_V1,
            } },
        }).success).toBe(false);
        expect(BrokerDataViewDeliverySchedulePressJobV1Schema.safeParse({
            ...dataViewDeliveryScheduleJob,
            press: { ...dataViewDeliveryScheduleJob.press, request: {
                ...dataViewDeliverySchedulePress, schedulePermission: undefined,
            } },
        }).success).toBe(false);
        expect(BrokerDataViewDeliverySchedulePressJobV1Schema.safeParse({ ...dataViewDeliveryScheduleJob, sealedInput }).success).toBe(false);
        expect(createBrokerPressSigningInputV1(dataViewDeliverySchedulePress)).not.toEqual(
            createBrokerPressSigningInputV1({
                ...dataViewDeliverySchedulePress,
                schedulePermission: { ...dataViewDeliverySchedulePress.schedulePermission, permissionDigest: 'B'.repeat(42) + 'w' },
            }),
        );
    });

    it('scopes the operation ID to the Broker, Home, Account and unchanged caller key', () => {
        const scope = { brokerId: 'broker', homeId: 'home', accountId: 'account', idempotencyKey: 'caller key' };
        const derive = deriveBrokerDataViewDeliverySchedulePressOperationIdV1;
        const operationId = derive(scope);
        expect(BrokerPressV1Schema.shape.operationId.safeParse(operationId).success).toBe(true);
        expect(derive({ ...scope })).toBe(operationId);
        expect(new Set([
            operationId,
            derive({ ...scope, idempotencyKey: 'next check' }),
            derive({ ...scope, accountId: 'different' }),
            derive({ ...scope, homeId: 'another' }),
            derive({ ...scope, brokerId: 'another' }),
        ]).size).toBe(5);
    });

    it('keeps the full check reading in the answer ciphertext and the open projection minimal', () => {
        const answer = {
            reading: { at: 1000, period: { from: 0, to: 999 }, outcome: 'good' as const, value: 3, limits: [2] },
        };
        const key = new Uint8Array(32);
        const sealedAnswer = sealBrokerAnswerV1(
            key, dataViewDeliverySchedulePress.operationId, BROKER_DATA_VIEW_DELIVERY_SCHEDULE_PRESS_ANSWER_KIND_V1,
            answer, length => new Uint8Array(length),
        );
        expect(openBrokerAnswerV1(
            key, dataViewDeliverySchedulePress.operationId, BROKER_DATA_VIEW_DELIVERY_SCHEDULE_PRESS_ANSWER_KIND_V1,
            sealedAnswer, BrokerDataViewDeliverySchedulePressAnswerV1Schema,
        )).toEqual(answer);
        const sealedReading = {
            kind: 'manual', permissionId: dataViewDeliverySchedulePress.schedulePermission.permissionId,
            operationId: dataViewDeliverySchedulePress.operationId, sealedAnswer,
        };
        expect(BrokerDataViewDeliverySchedulePressResultV1Schema.safeParse({
            reading: { at: answer.reading.at, outcome: answer.reading.outcome }, sealedReading,
        }).success).toBe(true);
        expect(BrokerDataViewDeliverySchedulePressResultV1Schema.safeParse({ reading: answer.reading }).success).toBe(true);
        expect(BrokerDataViewDeliverySchedulePressResultV1Schema.safeParse({
            reading: answer.reading, sealedReading,
        }).success).toBe(false);
        expect(openBrokerAnswerV1(
            key, dataViewDeliverySchedulePress.operationId, BROKER_DATA_VIEW_DELIVERY_SCHEDULED_READING_ANSWER_KIND_V1, sealedAnswer,
            BrokerDataViewDeliverySchedulePressAnswerV1Schema,
        )).toBeNull();
    });
});
