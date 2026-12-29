import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';

import { computeSavedDatabaseQueryContentDigestV1 } from '@happier-dev/database-protocol/v1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealPrivateBrokerCredentialV1 } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import {
    PRIVATE_BROKER_DATA_VIEW_PRIVATE_ARM_HTTP_PATH_V1, PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1,
    computePrivateBrokerDataViewSourceDigestV1, createPrivateBrokerDataViewArmSigningInputV1,
    type PrivateBrokerDataViewArmV1, type PrivateBrokerDataViewRequestV1,
} from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';

import { DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1 } from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';

import { createBrokerTestAccount, createBrokerTestDatabase } from './privateBroker.testFixture';
import { createPrivateDeploymentBroker, registerPrivateBrokerCredential } from './privateDeploymentBroker';

describe('broker admission for scheduled Data Views', () => {
    it('binds SQL, parameters and connection before use, and denies replay of a withdrawn arm', async () => {
        const storage = await createBrokerTestDatabase();
        const binding = {
            brokerId: 'private-broker', homeId: `srv_${'d'.repeat(32)}`, accountId: 'account-a',
            tenantId: 'account-a', projectId: 'project', resourceId: 'broker:database', resourceRevision: 1,
        };
        const signingSeed = randomBytes(32);
        const dataViewSigningPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url');
        const signDataView = async (request: PrivateBrokerDataViewRequestV1) => ({
            request, signature: encodeBase64(await signAccountMlDsa65(
                createPrivateBrokerDataViewArmSigningInputV1(request), signingSeed, randomBytes), 'base64url'),
        });
        const unrelated = await createBrokerTestAccount({ homeId: binding.homeId, accountId: 'account-b' });
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const key = { keyId: 'broker-test-key', publicKey, privateKey };
        const submissionToken = randomBytes(32).toString('base64url');
        const foreignHomeToken = randomBytes(32).toString('base64url');
        const proofLifetimeMs = 60_000;
        const connectionRef = { ownerAccountId: 'account-a', connectionId: 'connection' };
        const savedQuery = { ownerAccountId: 'account-a', rowId: 'query', revision: 1 };
        const definition = { statement: { sql: 'SELECT 1', parameters: [] }, connectionRef, parameters: [] };
        const target = { kind: 'database_query' as const, engine: 'postgresql' as const, connectionRef, savedQuery,
            queryContentDigest: computeSavedDatabaseQueryContentDigestV1({ ...definition, sql: definition.statement.sql }) };
        try {
            await registerPrivateBrokerCredential(storage.url, {
                binding, target, proofLifetimeMs, dataViewSigningPublicKey,
            });
            const broker = await createPrivateDeploymentBroker({
                databaseUrl: storage.url, brokerId: binding.brokerId, submissionTokens: [
                    { homeId: binding.homeId, token: submissionToken }, { homeId: 'other-home', token: foreignHomeToken },
                ], key,
            });
            try {
                const post = (url: string, payload: object, bearer = submissionToken) => broker.app.inject({
                    method: 'POST', url, headers: { authorization: `Bearer ${bearer}` }, payload,
                });
                const time = () => {
                    const issuedAt = Date.now();
                    return { issuedAt, expiresAt: issuedAt + proofLifetimeMs };
                };
                // A sealed but unusable DSN makes acquisition observable without dialing a real database.
                const envelope = await sealPrivateBrokerCredentialV1(key, binding, 'unusable-test-dsn', randomBytes);
                const enrolled = await post(PRIVATE_BROKER_DATA_VIEW_PRIVATE_ARM_HTTP_PATH_V1, await signDataView({
                    ...binding, ...time(), operation: 'dataView.enroll', envelope,
                }));
                expect(enrolled.json()).toEqual({ ok: true });
                const scope = { automationId: 'automation', triggerId: 'trigger', triggerRevision: 0 };
                const view = { dataViewId: 'view', dataViewRevision: 1 };
                const scheduledFor = Date.now();
                const arm: PrivateBrokerDataViewArmV1 = {
                    ...binding, ...time(), ...scope, ...view, startsAt: scheduledFor, operation: 'dataView.arm',
                    schedule: { kind: 'once', scheduledAt: scheduledFor },
                    source: { kind: 'database_query', engine: target.engine, connectionRef, savedQuery,
                        contentDigest: computePrivateBrokerDataViewSourceDigestV1(definition) },
                };
                const signed = await signDataView(arm);
                const forged = await unrelated.signDataView(arm);
                expect((await post(PRIVATE_BROKER_DATA_VIEW_PRIVATE_ARM_HTTP_PATH_V1, forged)).json())
                    .toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
                expect((await post(PRIVATE_BROKER_DATA_VIEW_PRIVATE_ARM_HTTP_PATH_V1, signed)).json()).toEqual({ ok: true });
                const run = (databaseDefinition: object, changes = {}, bearer?: string) => post(PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1, {
                    ...scope, ...view, homeId: binding.homeId, accountId: binding.accountId,
                    scheduledFor, leaseExpiresAt: Date.now() + 30_000, databaseDefinition, ...changes,
                }, bearer);
                expect((await run(definition, {}, foreignHomeToken)).statusCode).toBe(403);
                for (const substitution of [
                    { ...definition, statement: { ...definition.statement, sql: 'SELECT 2' } },
                    { ...definition, statement: { ...definition.statement, parameters: [{ type: 'string', value: 'altered' }] } },
                    { ...definition, connectionRef: { ...connectionRef, connectionId: 'other-connection' } },
                ]) {
                    expect((await run(substitution)).json()).toMatchObject({ ok: false, errorCode: 'data_view_rearm_required' });
                }
                expect((await run(definition, { scheduledFor: scheduledFor + 1 })).json())
                    .toMatchObject({ ok: false, errorCode: 'data_view_occurrence_unavailable' });
                const result = { ok: true, result: { kind: 'refusal', code: 'invalid_database_connection_url' } };
                const sql = vi.spyOn(Pool.prototype, 'query');
                try {
                    expect((await run(definition)).json()).toEqual(result);
                    expect.soft(sql.mock.calls.length, 'a read-only View reads the signed arm and active credential').toBe(1);
                } finally {
                    sql.mockRestore();
                }
                expect((await run(definition)).json()).toEqual(result);
                const { rows } = await storage.database.query('SELECT operation_id FROM broker_operation');
                expect(rows).toHaveLength(0);
                const otherResource = { ...binding, resourceId: 'broker:other-database' };
                await registerPrivateBrokerCredential(storage.url, {
                    binding: otherResource, target, proofLifetimeMs, dataViewSigningPublicKey,
                });
                for (const address of [
                    { ...otherResource, ...scope },
                    { ...binding, ...scope, triggerRevision: scope.triggerRevision + 1 },
                ]) {
                    const unrelatedCancellation = await signDataView({ ...address, ...time(), operation: 'dataView.disarm' });
                    expect((await post(PRIVATE_BROKER_DATA_VIEW_PRIVATE_ARM_HTTP_PATH_V1, unrelatedCancellation)).statusCode).toBe(409);
                    expect((await run(definition)).json()).toEqual(result);
                }
                // A recovered installed signer can withdraw an exact reviewed trigger without
                // retaining its original credential enrollment package on this device.
                const cancelPath = '/v1/private/data-views/cancel';
                const cancellation = { homeId: binding.homeId, accountId: binding.accountId,
                    ...scope, issuedAt: Date.now() };
                const signCancellation = async (input: typeof cancellation, seed: Uint8Array) => ({
                    request: input, signature: encodeBase64(await signAccountMlDsa65(new TextEncoder().encode(
                        `happier:private-deployment-broker:data-view-cancel:v1\0${createCanonicalJsonSigningInput(input)}`,
                    ), seed, randomBytes), 'base64url'),
                });
                const exact = await signCancellation(cancellation, signingSeed);
                const wrongSigner = randomBytes(32);
                try {
                    const forgedCancel = await signCancellation(cancellation, wrongSigner);
                    expect((await post(cancelPath, forgedCancel)).statusCode).toBe(403);
                } finally {
                    wrongSigner.fill(0);
                }
                const future = await signCancellation({ ...cancellation, triggerRevision: cancellation.triggerRevision + 1 }, signingSeed);
                expect((await post(cancelPath, future)).statusCode).toBe(409);
                expect((await run(definition)).json()).toEqual(result);
                const cancelSql = vi.spyOn(Pool.prototype, 'query');
                try {
                    expect((await post(cancelPath, exact)).json()).toEqual({ ok: true });
                    expect.soft(cancelSql.mock.calls.length, 'exact cancellation resolves the arm and binding together').toBe(2);
                } finally {
                    cancelSql.mockRestore();
                }
                expect((await post(cancelPath, exact)).json()).toEqual({ ok: true });
                expect((await post(PRIVATE_BROKER_DATA_VIEW_PRIVATE_ARM_HTTP_PATH_V1, signed)).statusCode).toBe(409);
                expect((await run(definition)).json()).toMatchObject({ ok: false, errorCode: 'data_view_rearm_required' });

                const withdrawalTrigger = { triggerId: 'credential-withdrawal' };
                const otherArm = await signDataView({ ...arm, ...time(), ...withdrawalTrigger });
                expect((await post(PRIVATE_BROKER_DATA_VIEW_PRIVATE_ARM_HTTP_PATH_V1, otherArm)).json()).toEqual({ ok: true });
                expect((await run(definition, withdrawalTrigger)).json()).toEqual(result);
                const withdrawal = await signDataView({
                    ...binding, ...time(), operation: 'dataView.withdraw', resourceRevision: binding.resourceRevision + 1,
                });
                expect((await post(PRIVATE_BROKER_DATA_VIEW_PRIVATE_ARM_HTTP_PATH_V1, withdrawal)).json()).toEqual({ ok: true });
                expect((await run(definition, withdrawalTrigger)).json())
                    .toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });

                const late = await signDataView({ ...arm, ...time(), triggerId: 'late-trigger' });
                const closed = await post(DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1,
                    { operation: 'account.close', homeId: binding.homeId, accountId: binding.accountId });
                expect(closed.json()).toEqual({ ok: true });
                const refused = await post(PRIVATE_BROKER_DATA_VIEW_PRIVATE_ARM_HTTP_PATH_V1, late);
                expect.soft(refused.statusCode).toBe(409);
                expect.soft(refused.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                expect.soft((await storage.database.query("SELECT 1 FROM broker_data_view_arm WHERE trigger_id = 'late-trigger'")).rows).toEqual([]);
            } finally {
                await broker.close();
            }
        } finally {
            signingSeed.fill(0);
            await storage.close();
        }
    });

    it('requires installed arming even when the caller can submit a Home occurrence', async () => {
        const storage = await createBrokerTestDatabase();
        try {
            const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
            const submissionToken = randomBytes(32).toString('base64url');
            const broker = await createPrivateDeploymentBroker({
                databaseUrl: storage.url, brokerId: 'private-broker', submissionTokens: [{ homeId: 'home', token: submissionToken }],
                key: { keyId: 'broker-test-key', publicKey, privateKey },
            });
            try {
                const response = await broker.app.inject({
                    method: 'POST', url: '/v1/private/data-views/run',
                    headers: { authorization: `Bearer ${submissionToken}` },
                    payload: {
                        homeId: 'home', accountId: 'account', automationId: 'automation', triggerId: 'trigger',
                        triggerRevision: 1, dataViewId: 'view', dataViewRevision: 1, scheduledFor: Date.now(),
                        leaseExpiresAt: Date.now() + 30_000,
                    },
                });
                expect(response.statusCode).toBe(409);
                expect(response.json()).toMatchObject({ ok: false, errorCode: 'data_view_rearm_required' });
            } finally {
                await broker.close();
            }
        } finally {
            await storage.close();
        }
    });
});
