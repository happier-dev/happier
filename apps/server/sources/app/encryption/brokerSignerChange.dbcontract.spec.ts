import { randomBytes, randomUUID } from 'node:crypto';

import { SignedBrokerSignerChangeV1Schema } from '@happier-dev/protocol/broker/brokerJobV1';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { db, initDbMysql, initDbPostgres } from '@/storage/db';
import { inTx } from '@/storage/inTx';

import { acquireAccountSessionOwnerMetadataFenceInTx } from './accountSessionOwnerMetadataFence';
import { adoptBrokerSignerChangeInTx, deliverBrokerSignerChange } from './brokerSignerChange';

const provider = /^mysql$/i.test(process.env.HAPPIER_DB_PROVIDER ?? '') ? 'mysql' : 'postgres';
const homeId = 'srv_signer_change_contract';
const permissionCount = 200;
const accountIds: string[] = [];
const signature = () => randomBytes(3_309).toString('base64url');
const digest = () => randomBytes(32).toString('base64url');

describe(`Undelivered signer change on ${provider}`, () => {
    beforeAll(async () => {
        if (!process.env.DATABASE_URL) throw new Error('Missing DATABASE_URL for DB contract test.');
        if (provider === 'mysql') await initDbMysql(); else initDbPostgres();
        await db.$connect();
        vi.stubEnv('HAPPIER_SERVER_IDENTITY_ID', homeId);
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', 'https://private-service.test');
        vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', randomBytes(32).toString('base64url'));
    });
    afterEach(() => { vi.restoreAllMocks(); });
    afterAll(async () => {
        vi.unstubAllEnvs();
        await db.account.deleteMany({ where: { id: { in: accountIds } } });
        await db.$disconnect();
    });

    it('keeps a statement with many confirmations until the service has answered, and refuses a second switch meanwhile', async () => {
        const nextKey = randomBytes(1_952);
        const { id: accountId } = await db.account.create({ data: { pqSigningPublicKey: nextKey }, select: { id: true } });
        accountIds.push(accountId);
        const confirmations = Array.from({ length: permissionCount }, () =>
            ({ permissionId: randomUUID(), permissionDigest: digest(), signature: signature() }));
        const change = SignedBrokerSignerChangeV1Schema.parse({
            statement: { v: 1, brokerId: 'contract-service', homeId, accountId, signingPublicKey: randomBytes(1_952).toString('base64url'),
                nextSigningPublicKey: nextKey.toString('base64url'), confirmed: confirmations.map(({ permissionDigest }) => permissionDigest),
                issuedAt: Date.now() },
            signature: signature(), confirmations,
        });
        const adopt = (next: typeof change | undefined, follows = false) => inTx(async tx => {
            await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, 'exclusive');
            await adoptBrokerSignerChangeInTx(tx, { accountId, change: next, follows });
        });
        const stored = async () => (await db.account.findUniqueOrThrow({ where: { id: accountId }, select: { brokerSignerChange: true } })).brokerSignerChange;
        const service = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
        const deliver = () => deliverBrokerSignerChange(accountId, new AbortController().signal);

        await adopt(change);
        expect(await stored()).toEqual([change]);
        expect((await deliver())?.delivery).toEqual({ status: 'undelivered' });
        await expect(adopt(change)).rejects.toMatchObject({ reason: 'broker_signer_change_undelivered' });
        expect(await stored()).toEqual([change]);

        service.mockImplementation(async () => Response.json({ ok: true, reconnect: [] }));
        expect((await deliver())?.delivery).toEqual({ status: 'delivered', reconnect: [] });
        expect(JSON.parse(String(service.mock.lastCall?.[1]?.body))).toEqual({ signerChange: change });
        expect(await stored()).toBeNull();
        expect(await deliver()).toBeNull();

        // A new recovery key follows a change that is still waiting. Both are sent in order. An undecided one stops the rest, a refused one ends it.
        const later = { ...change, statement: { ...change.statement, issuedAt: change.statement.issuedAt + 1 } };
        await adopt(change);
        await adopt(later, true);
        expect(await stored()).toEqual([change, later]);
        await expect(adopt(undefined, true)).rejects.toMatchObject({ reason: 'broker_signer_change_undelivered' });
        service.mockReset().mockRejectedValue(new TypeError('fetch failed'))
            .mockResolvedValueOnce(Response.json({ ok: true, reconnect: [] }));
        expect((await deliver())?.delivery).toEqual({ status: 'undelivered' });
        expect(await stored()).toEqual([later]);
        service.mockReset().mockImplementation(async () => Response.json({ ok: true, reconnect: [] }));
        expect((await deliver())?.delivery).toEqual({ status: 'delivered', reconnect: [] });
        expect(service).toHaveBeenCalledOnce();
        expect(await stored()).toBeNull();

        await adopt(change);
        await adopt(later, true);
        service.mockReset().mockImplementation(async () =>
            Response.json({ ok: false, errorCode: 'broker_signer_unavailable', error: 'broker_signer_unavailable' }, { status: 403 }));
        expect((await deliver())?.delivery).toEqual({ status: 'refused', reason: 'broker_signer_unavailable' });
        expect(service).toHaveBeenCalledOnce();
        expect(await stored()).toBeNull();
    });
});
