import { injectJson } from "@/testkit/injectJson";
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { loadActionSpecAsync } from '@happier-dev/protocol/actions/actionSpecsAsync';
import { readHomeDomainActionErrorV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { bindHomeDomainHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { HOSTED_DATA_VIEW_PREPARE_DELIVERY_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';
import { HostedDataViewPrepareDeliveryResultV1Schema } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';

import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { registerHostedDataViewRoutes } from './registerHostedDataViewRoutes';

let harness: LightSqliteHarness;

beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-data-view-delivery-action-', initAuth: true });
}, 120_000);

afterAll(async () => { await harness?.close(); });

it('preserves the missing-destination refusal when schedule setup resolves the delivery Action', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const token = await auth.createToken(account.id, undefined, {
        signIn: 'new', kind: 'account', authority: 'present_user',
    });
    const spec = await loadActionSpecAsync(HOSTED_DATA_VIEW_PREPARE_DELIVERY_ACTION_ID_V1);
    if (!spec?.serverTransport) throw new Error('The schedule editor cannot resolve the hosted delivery Action');
    const request = bindHomeDomainHttpRequestV1({
        inputSchema: spec.inputSchema,
        transport: spec.serverTransport,
        input: {
            destination: { connectionId: randomUUID(), endpoint: { kind: 'direct', audience: 'direct', id: '12345' } },
            credentialResourceId: randomUUID(),
        },
    });
    if (request.method !== 'POST') throw new Error('The hosted delivery Action must prepare through POST');
    await withAuthenticatedTestApp(registerHostedDataViewRoutes, async app => {
        const reply = await injectJson(app, {
            method: 'POST', url: request.path,
            payload: request.body,
            headers: { authorization: `Bearer ${token}` },
        });
        expect(reply.statusCode, reply.body).toBe(409);
        const refusal = HostedDataViewPrepareDeliveryResultV1Schema.parse(reply.json());
        expect(refusal).toEqual({ ok: false, code: 'offline_delivery_destination_mismatch' });
        expect(readHomeDomainActionErrorV1(reply.json())).toEqual({ code: 'offline_delivery_destination_mismatch', details: refusal });
    }, { authentication: 'real' });
});
