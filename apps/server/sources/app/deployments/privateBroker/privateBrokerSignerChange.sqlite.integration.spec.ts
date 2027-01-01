import { randomBytes, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { z } from 'zod/mini';

import { PluginError } from '@happier-dev/plugin-sdk';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import {
    BROKER_ENTRIES_PATH_V1, BROKER_JOBS_PATH_V1, BROKER_WITHDRAW_ENTRY_PATH_V1, computeBrokerPermissionListDigestV1,
    computeBrokerSealedSecretDigestV1, createBrokerEntrySealContextV1, createBrokerEntrySigningInputV1,
    createBrokerPermissionConfirmationSigningInputV1, createBrokerPermissionListSealContextV1, createBrokerPermissionListSigningInputV1,
    createBrokerPressSigningInputV1, createBrokerWithdrawalSealContextV1, createBrokerWithdrawalSigningInputV1, signBrokerApiKeyPressV1,
    deriveBrokerApiKeySigningPublicKeyV1, type BrokerApiKeyPressV1, type BrokerPressV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import { openBrokerAnswerV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import {
    BROKER_PERMISSIONS_PATH_V1, BROKER_PERMISSION_LIST_ANSWER_KIND_V1, BROKER_WITHDRAW_PERMISSION_PATH_V1, BrokerPermissionListAnswerV1Schema,
    computeBrokerPermissionDelegateDigestV1, computeBrokerPermissionDigestV1, createBrokerPermissionDelegateContextV1,
    createBrokerPermissionSigningInputV1, createBrokerPermissionWithdrawalSigningInputV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { createBrokerTestDatabase, signBrokerSignerChange } from './privateBroker.testFixture';
import { sealBrokerEntrySecret } from './privateBrokerEntrySecret';
import { defineBrokerHostedOperation } from './privateBrokerJobs';
import { admitPrivateBrokerApiKeyPermission, admitPrivateBrokerScopedPermission } from './privateBrokerPermissions';
import { connectPrivateBrokerStore } from './privateBrokerStore';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';

const encode = (value: Uint8Array) => Buffer.from(value).toString('base64url');
const proofLifetimeMs = 55_000;
const brokerId = 'broker';
const home = 'home';
const otherHome = 'other-home';
const account = 'account';
const refused = { ok: false, errorCode: 'broker_signer_unavailable' };
const unconfirmed = { ok: false, errorCode: 'broker_permission_unconfirmed' };

async function createSigner() {
    const seed = randomBytes(32);
    return { publicKey: encode(await deriveAccountMlDsa65PublicKey(seed)),
        sign: async (message: Uint8Array) => encode(await signAccountMlDsa65(message, seed, randomBytes)) };
}
type Signer = Awaited<ReturnType<typeof createSigner>>;
type SavedSignIn = Readonly<{ entryId: string; entryDigest: string }>;

/** A service with saved sign-ins. `refresh` runs while the provider renews a sign-in labelled "expired". */
async function createService(refresh: () => Promise<void> = async () => undefined) {
    const storage = await createBrokerTestDatabase();
    const recipient = await createXWingDraft11Recipient(randomBytes(32));
    const key = { keyId: 'fixture-key', publicKey: recipient.publicKey, privateKey: recipient.secretKey };
    const tokens = new Map([home, otherHome].map(homeId => [homeId, encode(randomBytes(32))]));
    const pluginId = 'test.broker-fixture';
    const actionId = formatQualifiedPluginActionId({ pluginId, localId: 'describe' });
    const broker = await createPrivateDeploymentBroker({
        databaseUrl: storage.url, key, brokerId, proofLifetimeMs, resolveProviderAddresses: async () => ['1.1.1.1'],
        submissionTokens: [...tokens].map(([homeId, token]) => ({ homeId, token })),
        hostedContributions: [{
            pluginId,
            operations: [defineBrokerHostedOperation({
                id: 'describe', actionId, effect: 'read', allowsScopedOwner: true, authenticationModeIds: { fixture: ['token'] }, inputSchema: z.strictObject({}),
                async run({ credentials }) { return credentials.map(entry => entry.grant); },
            })],
            readCredentialLifecycle: () => ({
                async materialize({ credentialValues }) {
                    if (credentialValues.label === 'expired') {
                        throw new PluginError({ code: 'reconnect_required', message: 'Fixture credential expired' });
                    }
                    return credentialValues.label ?? '';
                },
                async refresh({ stagedCredentials }) {
                    await refresh();
                    await stagedCredentials.set('label', 'renewed');
                    return { status: 'connected' };
                },
            }),
        }],
    });
    const store = await connectPrivateBrokerStore(storage.url);
    const send = async (url: string, payload: object, homeId = home) => {
        const response = await broker.app.inject({ method: 'POST', url, payload, headers: { authorization: `Bearer ${tokens.get(homeId)}` } });
        return { status: response.statusCode, body: response.json() };
    };
    let lastIssuedAt = 0;
    const service = {
        store, send, actionId,
        async connect(signer: Signer, label: string, { homeId = home, accountId = account, teamId }: {
            homeId?: string; accountId?: string; teamId?: string } = {}) {
            const owner = teamId === undefined ? { accountId } : { owner: { kind: 'team' as const, teamId } };
            const header = { v: 1 as const, homeId, brokerId, ...owner, entryId: randomUUID(), entryVersion: 1,
                ref: { service: { pluginId, localId: 'fixture' }, accountId: label }, authenticationModeId: 'token',
                ownerSigningPublicKey: signer.publicKey, settings: {}, destination: null };
            const sealedSecret = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(header, key.keyId),
                { credentialValues: { label }, configurationValues: {} });
            const entry = { ...header, sealedSecretDigest: computeBrokerSealedSecretDigestV1(sealedSecret) };
            const { status, body } = await send(BROKER_ENTRIES_PATH_V1,
                { entry, sealedSecret, signature: await signer.sign(createBrokerEntrySigningInputV1(entry)) }, homeId);
            expect(status, JSON.stringify(body)).toBe(201);
            return { entryId: header.entryId, entryDigest: body.entryDigest as string };
        },
        async use(signer: Signer, { entryDigest }: SavedSignIn, { homeId = home, accountId = account } = {}) {
            const issuedAt = Date.now();
            const request: BrokerPressV1 = { v: 1, homeId, brokerId, issuedAt, expiresAt: issuedAt + proofLifetimeMs, operationId: randomUUID(),
                requester: { accountId, sessionId: null }, entries: [{ entryDigest }], actionId,
                inputDigest: computeActionInputApprovalDigestV1(actionId, {}) };
            return (await send(BROKER_JOBS_PATH_V1, { input: {},
                press: { request, signature: await signer.sign(createBrokerPressSigningInputV1(request)) } }, homeId)).body;
        },
        /** One standing permission, here for an API key of the same Account. */
        async allow(owner: Signer, { entryDigest }: SavedSignIn) {
            const tokenSecret = randomBytes(32);
            const receiptSeed = randomBytes(32);
            const tokenId = randomUUID();
            const issuedAt = Date.now();
            const header = { v: 1 as const, homeId: home, brokerId, permissionId: randomUUID(), ownerAccountId: account,
                subject: { kind: 'apiKey' as const, rule: 'entry_hosted_operations' as const, accountId: account, tokenId,
                    signingPublicKey: await deriveBrokerApiKeySigningPublicKeyV1(tokenSecret) },
                entries: [{ entryDigest }], issuedAt, startsAt: issuedAt, withdrawalPublicKey: owner.publicKey,
                receiptPublicKey: encode(await deriveAccountMlDsa65PublicKey(receiptSeed)) };
            const sealedDelegate = await sealBrokerEntrySecret(key, createBrokerPermissionDelegateContextV1(header, key.keyId),
                { receiptSeed: encode(receiptSeed) });
            const permission = { ...header, sealedDelegateDigest: computeBrokerPermissionDelegateDigestV1(sealedDelegate) };
            const enrollment = { permission, sealedDelegate, signature: await owner.sign(createBrokerPermissionSigningInputV1(permission)) };
            const ref = { permissionId: permission.permissionId, permissionDigest: computeBrokerPermissionDigestV1(permission) };
            const enrolled = await send(BROKER_PERMISSIONS_PATH_V1, enrollment);
            expect(enrolled.status, JSON.stringify(enrolled.body)).toBe(201);
            return { ref, enrollment,
                confirm: async (signer: Signer) => ({ ...ref, signature: await signer.sign(createBrokerPermissionSigningInputV1(permission)) }),
                async use() {
                    const now = Date.now();
                    const press: BrokerApiKeyPressV1 = { tokenId, request: { v: 1, homeId: home, brokerId, issuedAt: now, expiresAt: now + proofLifetimeMs,
                        operationId: randomUUID(), requester: { accountId: account, sessionId: null }, entries: [{ entryDigest }],
                        actionId, inputDigest: computeActionInputApprovalDigestV1(actionId, {}) } };
                    return admitPrivateBrokerApiKeyPermission(store, { ...press, signature: await signBrokerApiKeyPressV1(press, tokenSecret, randomBytes) },
                        { proofLifetimeMs }, home);
                } };
        },
        async change(from: Signer, to: Signer, kept: readonly { ref: { permissionDigest: string } }[] = [],
            confirmations: Parameters<typeof signBrokerSignerChange>[2] = []) {
            lastIssuedAt = Math.max(Date.now(), lastIssuedAt + 1);
            return signBrokerSignerChange({ brokerId, homeId: home, accountId: account, signingPublicKey: from.publicKey,
                nextSigningPublicKey: to.publicKey, confirmed: kept.map(({ ref }) => ref.permissionDigest), issuedAt: lastIssuedAt }, from.sign, confirmations);
        },
        async confirmLater(signer: Signer, kept: readonly { ref: { permissionDigest: string } }[], signerChangeIssuedAt: number) {
            const statement = { v: 1 as const, brokerId, homeId: home, accountId: account, signingPublicKey: signer.publicKey,
                confirmed: kept.map(({ ref }) => ref.permissionDigest), signerChangeIssuedAt };
            return send(BROKER_ENTRIES_PATH_V1, { permissionConfirmation: { statement,
                signature: await signer.sign(createBrokerPermissionConfirmationSigningInputV1(statement)) } });
        },
        async list(signer: Signer) {
            const answerKey = randomBytes(32);
            const issuedAt = Date.now();
            const header = { v: 1 as const, brokerId, homeId: home, accountId: account, signingPublicKey: signer.publicKey,
                issuedAt, expiresAt: issuedAt + proofLifetimeMs };
            const request = { ...header, answerKey: await sealBrokerEntrySecret(key,
                createBrokerPermissionListSealContextV1(header, key.keyId), encode(answerKey)) };
            const { body } = await send(BROKER_ENTRIES_PATH_V1, { permissionList: { request,
                signature: await signer.sign(createBrokerPermissionListSigningInputV1(request)) } });
            return body.ok ? openBrokerAnswerV1(answerKey, computeBrokerPermissionListDigestV1(request),
                BROKER_PERMISSION_LIST_ANSWER_KIND_V1, body.sealedAnswer, BrokerPermissionListAnswerV1Schema) : body;
        },
        async disconnect(owner: Signer, { entryId, entryDigest }: SavedSignIn) {
            const issuedAt = Date.now();
            const header = { v: 1 as const, homeId: home, brokerId, accountId: account, entryId, entryVersion: 1, entryDigest, issuedAt, expiresAt: issuedAt + proofLifetimeMs };
            const request = { ...header, answerKey: await sealBrokerEntrySecret(key,
                createBrokerWithdrawalSealContextV1(header, key.keyId), encode(randomBytes(32))) };
            return send(BROKER_WITHDRAW_ENTRY_PATH_V1, { request, signature: await owner.sign(createBrokerWithdrawalSigningInputV1(request)) });
        },
        async close() {
            await store.close();
            await broker.close();
            await storage.close();
        },
    };
    return service;
}

it.each(['together with the change', 'after the change'] as const)(
    'keeps a permission paused when the signature of a returning key is sent again %s', async when => {
        const service = await createService();
        try {
            const [first, second] = [await createSigner(), await createSigner()];
            const entry = await service.connect(first, 'saved');
            const kept = await service.allow(first, entry);
            const leftOut = await service.allow(first, entry);
            const on = await service.change(first, second, [kept, leftOut], [await kept.confirm(second), await leftOut.confirm(second)]);
            expect(await service.send(BROKER_ENTRIES_PATH_V1, on)).toMatchObject({ status: 200, body: { ok: true, reconnect: [] } });
            expect(await leftOut.use(), 'The person kept both').toMatchObject({ ok: true });

            // The first key returns. Its first signature over the permission still verifies.
            const firstSignature = { ...leftOut.ref, signature: leftOut.enrollment.signature };
            const off = await service.change(second, first, [kept],
                [await kept.confirm(first), ...(when === 'together with the change' ? [firstSignature] : [])]);
            expect(await service.send(BROKER_ENTRIES_PATH_V1, off)).toMatchObject({ status: 200 });
            const { issuedAt } = off.signerChange.statement;
            if (when === 'after the change') {
                expect(await service.send(BROKER_PERMISSIONS_PATH_V1, leftOut.enrollment)).toMatchObject({ status: 403, body: unconfirmed });
                expect(await service.confirmLater(first, [leftOut], on.signerChange.statement.issuedAt), 'For an earlier change')
                    .toMatchObject({ status: 403, body: refused });
                expect(await service.confirmLater(second, [leftOut], issuedAt), 'By the former key').toMatchObject({ status: 403, body: refused });
            }
            expect(await kept.use()).toMatchObject({ ok: true });
            expect(await leftOut.use()).toMatchObject(unconfirmed);

            expect(await service.confirmLater(first, [leftOut], issuedAt))
                .toEqual({ status: 200, body: { ok: true, confirmed: [leftOut.ref.permissionDigest] } });
            expect(await leftOut.use(), 'The current key allows it again').toMatchObject({ ok: true });
        } finally {
            await service.close();
        }
    });

it('pauses a named permission that the next key did not sign, and keeps a withdrawn one closed', async () => {
    const service = await createService();
    try {
        const [former, next] = [await createSigner(), await createSigner()];
        const entry = await service.connect(former, 'saved');
        const permission = await service.allow(former, entry);
        const change = await service.change(former, next, [permission], [await permission.confirm(former)]);
        expect(await service.send(BROKER_ENTRIES_PATH_V1, change)).toMatchObject({ status: 200 });
        expect(await permission.use()).toMatchObject(unconfirmed);

        const withdrawal = { v: 1 as const, homeId: home, brokerId, ...permission.ref, ownerAccountId: account, issuedAt: Date.now() };
        expect(await service.send(BROKER_WITHDRAW_PERMISSION_PATH_V1, { request: withdrawal,
            signature: await next.sign(createBrokerPermissionWithdrawalSigningInputV1(withdrawal)) })).toMatchObject({ status: 200, body: { state: 'withdrawn' } });
        expect(await service.confirmLater(next, [permission], change.signerChange.statement.issuedAt))
            .toEqual({ status: 200, body: { ok: true, confirmed: [] } });
        expect(await permission.use()).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
    } finally {
        await service.close();
    }
});

it('moves only what fits the Home, the Account and the former key', async () => {
    const service = await createService();
    try {
        const [former, next] = [await createSigner(), await createSigner()];
        const mine = await service.connect(former, 'mine');
        const elsewhere = { homeId: otherHome };
        const another = { accountId: 'another-account' };
        const inOtherHome = await service.connect(former, 'other-home', elsewhere);
        const ofAnotherAccount = await service.connect(former, 'another-account', another);
        const change = await service.change(former, next);
        expect(await service.send(BROKER_ENTRIES_PATH_V1, change, otherHome), 'Another Home sends it').toMatchObject({ status: 403 });
        expect(await service.use(former, mine), 'Nothing moved').toMatchObject({ ok: true });

        expect(await service.send(BROKER_ENTRIES_PATH_V1, change)).toMatchObject({ status: 200 });
        expect(await service.use(next, mine)).toMatchObject({ ok: true, result: ['mine'] });
        expect(await service.use(former, mine)).toMatchObject(refused);
        expect(await service.use(former, inOtherHome, elsewhere)).toMatchObject({ ok: true, result: ['other-home'] });
        expect(await service.use(next, inOtherHome, elsewhere)).toMatchObject(refused);
        expect(await service.use(former, ofAnotherAccount, another)).toMatchObject({ ok: true, result: ['another-account'] });
        expect(await service.use(next, ofAnotherAccount, another)).toMatchObject(refused);
    } finally {
        await service.close();
    }
});

it('moves the former key of a Team sign-in and keeps the standing permission that the Team relies on', async () => {
    const service = await createService();
    try {
        const [former, next] = [await createSigner(), await createSigner()];
        const teamId = 'team';
        const entry = await service.connect(former, 'team', { teamId });
        const scope = { v: 1 as const, homeId: home, brokerId, owner: { kind: 'team' as const, teamId }, entryDigest: entry.entryDigest };
        const permission = { ...scope, permissionId: randomUUID(), signingPublicKey: former.publicKey, actions: [service.actionId] };
        expect(await service.send(BROKER_PERMISSIONS_PATH_V1, { scopedPermission: permission,
            signature: await former.sign(createBrokerPermissionSigningInputV1(permission)) })).toMatchObject({ status: 201 });

        expect(await service.send(BROKER_ENTRIES_PATH_V1, await service.change(former, next))).toMatchObject({ status: 200 });
        expect(await service.use(next, entry)).toMatchObject({ ok: true, result: ['team'] });
        expect(await service.use(former, entry)).toMatchObject(refused);
        expect(await admitPrivateBrokerScopedPermission(service.store, { ...scope, permissionId: permission.permissionId,
            permissionDigest: computeBrokerPermissionDigestV1(permission), actionId: service.actionId })).toMatchObject({ ok: true });

        // The former key returns.
        expect(await service.send(BROKER_ENTRIES_PATH_V1, await service.change(next, former))).toMatchObject({ status: 200 });
        expect(await service.use(former, entry)).toMatchObject({ ok: true, result: ['team'] });
        expect(await service.use(next, entry)).toMatchObject(refused);
    } finally {
        await service.close();
    }
});

it('accepts the change of a key that holds nothing, moves nothing, and still hands over what the Account saves later', async () => {
    const service = await createService();
    try {
        const [first, second, third] = [await createSigner(), await createSigner(), await createSigner()];
        const unheard = { status: 200, body: { ok: true, reconnect: [] } };
        expect(await service.send(BROKER_ENTRIES_PATH_V1, await service.change(first, second))).toEqual(unheard);
        const entry = await service.connect(second, 'saved');
        expect(await service.send(BROKER_ENTRIES_PATH_V1, await service.change(first, third)), 'The first key owns none of it').toEqual(unheard);
        expect(await service.use(second, entry)).toMatchObject({ ok: true, result: ['saved'] });
        expect(await service.send(BROKER_ENTRIES_PATH_V1, await service.change(second, third))).toEqual(unheard);
        expect(await service.use(third, entry)).toMatchObject({ ok: true, result: ['saved'] });
    } finally {
        await service.close();
    }
});

it('refuses an earlier change after the last sign-in is gone and the key returned', async () => {
    const service = await createService();
    try {
        const [first, second] = [await createSigner(), await createSigner()];
        const entry = await service.connect(first, 'saved');
        const on = await service.change(first, second);
        const off = await service.change(second, first);
        expect(await service.send(BROKER_ENTRIES_PATH_V1, on)).toMatchObject({ status: 200 });
        expect(await service.send(BROKER_ENTRIES_PATH_V1, off)).toMatchObject({ status: 200 });
        const ended = await service.disconnect(first, entry);
        expect(ended.status, JSON.stringify(ended.body)).toBe(200);

        const later = await service.connect(first, 'later');
        expect(await service.send(BROKER_ENTRIES_PATH_V1, on)).toMatchObject({ status: 403, body: refused });
        expect(await service.use(first, later)).toMatchObject({ ok: true, result: ['later'] });
        expect(await service.use(second, later)).toMatchObject(refused);
    } finally {
        await service.close();
    }
});

it('names a sign-in that cannot be opened and moves the others', async () => {
    const service = await createService();
    try {
        const [former, next] = [await createSigner(), await createSigner()];
        const broken = await service.connect(former, 'broken');
        const intact = await service.connect(former, 'intact');
        // The stored box no longer belongs to its entry, as after damage in the database.
        await service.store.pool.query(`UPDATE broker_credential_binding SET envelope = (
            SELECT envelope FROM broker_credential_binding WHERE entry_digest = $2) WHERE entry_digest = $1`, [broken.entryDigest, intact.entryDigest]);
        const change = await service.change(former, next);
        const expected = { status: 200, body: { ok: true, reconnect: [broken.entryDigest] } };
        expect(await service.send(BROKER_ENTRIES_PATH_V1, change)).toEqual(expected);
        expect(await service.send(BROKER_ENTRIES_PATH_V1, change), 'The lost answer comes again').toEqual(expected);
        expect(await service.use(next, intact)).toMatchObject({ ok: true, result: ['intact'] });
        expect(await service.use(next, broken)).toMatchObject(refused);
    } finally {
        await service.close();
    }
});

it('keeps a sign-in that the provider renews while the signing key changes', async () => {
    let duringRenewal = async () => {};
    const service = await createService(() => duringRenewal());
    try {
        const [former, next] = [await createSigner(), await createSigner()];
        const entry = await service.connect(former, 'expired');
        let renewals = 0;
        duringRenewal = async () => {
            renewals += 1;
            expect(await service.send(BROKER_ENTRIES_PATH_V1, await service.change(former, next))).toMatchObject({ status: 200 });
        };
        expect(await service.use(former, entry), 'Admitted before the change').toMatchObject({ ok: true, result: ['renewed'] });
        expect(await service.use(next, entry), 'The renewed sign-in opens for the next key').toMatchObject({ ok: true, result: ['renewed'] });
        expect(renewals).toBe(1);
    } finally {
        await service.close();
    }
});

it('lists what a key holds only to that key', async () => {
    const service = await createService();
    try {
        const [former, next] = [await createSigner(), await createSigner()];
        expect(await service.list(former)).toEqual({ holdsAnything: false, lastSignerChangeIssuedAt: null, permissions: [] });
        const permission = await service.allow(former, await service.connect(former, 'saved'));
        const listed = { permission: permission.enrollment.permission, permissionDigest: permission.ref.permissionDigest, confirmable: true };
        expect(await service.list(former)).toEqual({ holdsAnything: true, lastSignerChangeIssuedAt: null, permissions: [{ ...listed, paused: false }] });
        expect(await service.list(next)).toEqual({ holdsAnything: false, lastSignerChangeIssuedAt: null, permissions: [] });
        const change = await service.change(former, next);
        expect(await service.send(BROKER_ENTRIES_PATH_V1, change)).toMatchObject({ status: 200 });
        const lastSignerChangeIssuedAt = change.signerChange.statement.issuedAt;
        expect(await service.list(next)).toEqual({ holdsAnything: true, lastSignerChangeIssuedAt, permissions: [{ ...listed, paused: true }] });
        expect(await service.list(former)).toEqual({ holdsAnything: false, lastSignerChangeIssuedAt, permissions: [] });
    } finally {
        await service.close();
    }
});
