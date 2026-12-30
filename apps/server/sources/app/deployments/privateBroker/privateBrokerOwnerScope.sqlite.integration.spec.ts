import { randomBytes, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { z } from 'zod/mini';

import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import {
    BROKER_ENTRIES_PATH_V1, BROKER_JOBS_PATH_V1, BROKER_WITHDRAW_ENTRY_PATH_V1,
    computeBrokerSealedSecretDigestV1, createBrokerEntrySigningInputV1, createBrokerPressSigningInputV1, type BrokerPressV1,
} from '@happier-dev/protocol/broker/brokerJobV1';
import {
    BROKER_PERMISSIONS_PATH_V1, computeBrokerPermissionDigestV1, createBrokerPermissionSigningInputV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1 } from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { sealBrokerEntrySecret } from './privateBrokerEntrySecret';
import { defineBrokerHostedOperation } from './privateBrokerJobs';
import { admitPrivateBrokerScopedPermission } from './privateBrokerPermissions';
import { connectPrivateBrokerStore } from './privateBrokerStore';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';

const bytes = (value: unknown) => new TextEncoder().encode(createCanonicalJsonSigningInput(value));
const sign = async (seed: Uint8Array, value: Uint8Array) =>
    Buffer.from(await signAccountMlDsa65(value, seed, randomBytes)).toString('base64url');

it('preserves the Account entry signing bytes', () => {
    const entry = {
        v: 1 as const, homeId: 'home', brokerId: 'broker', accountId: 'account',
        entryId: '00000000-0000-4000-8000-000000000001', entryVersion: 1,
        ref: { service: { pluginId: 'test.broker-fixture', localId: 'fixture' }, accountId: 'linked-credential' },
        ownerSigningPublicKey: 'fixture', destination: null, settings: {}, authenticationModeId: 'token',
        sealedSecretDigest: 'fixture-digest',
    };
    expect(createBrokerEntrySigningInputV1(entry)).toEqual(bytes({ domain: 'happier:broker:entry:v1', entry }));
});

it.each(['replaces an administrator key', 'withdraws one entry'] as const)('%s without disturbing independent Team authority', async scenario => {
    const storage = await createBrokerTestDatabase();
    const recipient = await createXWingDraft11Recipient(randomBytes(32));
    const key = { keyId: 'fixture-key', publicKey: recipient.publicKey, privateKey: recipient.secretKey };
    const homeId = 'home';
    const brokerId = 'broker';
    const accountId = 'closed-administrator';
    const token = randomBytes(32).toString('base64url');
    const pluginId = 'test.broker-fixture';
    const actionId = formatQualifiedPluginActionId({ pluginId, localId: 'fixture-use' });
    const owner = { kind: 'team' as const, teamId: 'team' };
    const original = randomBytes(32);
    const foreign = randomBytes(32);
    const rotated = randomBytes(32);
    const publicKeyOf = async (seed: Uint8Array) => Buffer.from(await deriveAccountMlDsa65PublicKey(seed)).toString('base64url');
    const providerCalls: string[] = [];
    const broker = await createPrivateDeploymentBroker({
        databaseUrl: storage.url, key, brokerId, proofLifetimeMs: 55_000, submissionTokens: [{ homeId, token }],
        resolveProviderAddresses: async () => ['1.1.1.1'],
        fetchProvider: async (_target, init) => {
            providerCalls.push(new Headers(init?.headers).get('authorization')!);
            return Response.json({ accepted: true });
        },
        hostedContributions: [{
            pluginId,
            operations: [defineBrokerHostedOperation({
                id: 'fixture-use', actionId, effect: 'read', allowsScopedOwner: true, authenticationModeIds: { fixture: ['token'] },
                inputSchema: z.strictObject({}),
                async run({ credentials, http, signal }) {
                    await http.request({ url: 'https://provider.example.test/use', method: 'GET', redirect: 'error',
                        headers: { authorization: credentials[0]!.grant } }, { signal });
                    return { accepted: true };
                },
            })],
            readCredentialLifecycle: (service, mode) => service === 'fixture' && mode === 'token' ? {
                async materialize({ credentialValues }) { return credentialValues.key ?? ''; },
                async refresh() { throw new Error('Refresh is outside this fixture’s provider contract'); },
            } : undefined,
        }],
    });
    const store = await connectPrivateBrokerStore(storage.url);
    try {
        const send = (url: string, payload: object) => broker.app.inject({
            method: 'POST', url, payload, headers: { authorization: `Bearer ${token}` },
        });
        const scope = { v: 1 as const, homeId, brokerId };
        const enroll = async (seed: Uint8Array, keyValue: string, changes: { entryId?: string; replaces?: string } = {}) => {
            const header = { ...scope, owner, entryId: randomUUID(), entryVersion: 1,
                ref: { service: { pluginId, localId: 'fixture' }, accountId: 'linked-credential' },
                authenticationModeId: 'token', ownerSigningPublicKey: await publicKeyOf(seed), settings: {}, destination: null,
                ...changes };
            const sealedSecret = await sealBrokerEntrySecret(key, bytes({
                domain: 'happier:broker:entry-seal:v1', header, keyId: key.keyId,
            }), { credentialValues: { key: keyValue }, configurationValues: {} });
            const entry = { ...header, sealedSecretDigest: computeBrokerSealedSecretDigestV1(sealedSecret) };
            const body = { entry, sealedSecret, signature: await sign(seed, bytes({ domain: 'happier:broker:entry:v1', entry })) };
            return { body, response: await send(BROKER_ENTRIES_PATH_V1, body) };
        };
        const use = async (seed: Uint8Array, entryDigest: string) => {
            const issuedAt = Date.now();
            const request: BrokerPressV1 = { ...scope, issuedAt, expiresAt: issuedAt + 55_000, operationId: randomUUID(),
                requester: { accountId, sessionId: null }, entries: [{ entryDigest }], actionId,
                inputDigest: computeActionInputApprovalDigestV1(actionId, {}) };
            return send(BROKER_JOBS_PATH_V1, { input: {}, press: { request,
                signature: await sign(seed, createBrokerPressSigningInputV1(request)) } });
        };
        const initial = await enroll(original, 'original');
        expect(initial.response.statusCode, initial.response.body).toBe(201);
        const { entryDigest } = initial.response.json();
        expect((await use(original, entryDigest)).statusCode).toBe(200);
        const beforeRefusals = providerCalls.length;
        expect((await use(foreign, entryDigest)).json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
        expect((await enroll(foreign, 'foreign', { entryId: initial.body.entry.entryId })).response.statusCode).toBe(403);
        expect((await enroll(foreign, 'foreign', { replaces: entryDigest })).response.statusCode).toBe(403);
        const pin = { ...scope, owner, entryDigest, signingPublicKey: await publicKeyOf(original),
            addedSigningPublicKey: await publicKeyOf(rotated) };
        const pinBytes = bytes({ domain: 'happier:broker:entry-pin:v1', pin });
        expect((await send(BROKER_ENTRIES_PATH_V1, { pin, signature: await sign(foreign, pinBytes) })).statusCode).toBe(403);
        expect(providerCalls).toHaveLength(beforeRefusals);
        expect((await send(BROKER_ENTRIES_PATH_V1, { pin, signature: await sign(original, pinBytes) })).statusCode).toBe(201);

        const pinKey = async (seed: Uint8Array, added: Uint8Array, replacesSigningKey?: true) => {
            const pin = { ...scope, owner, entryDigest, signingPublicKey: await publicKeyOf(seed),
                addedSigningPublicKey: await publicKeyOf(added), ...(replacesSigningKey ? { replacesSigningKey } : {}) };
            return send(BROKER_ENTRIES_PATH_V1, { pin,
                signature: await sign(seed, bytes({ domain: 'happier:broker:entry-pin:v1', pin })) });
        };
        const enrollPermission = async (seed: Uint8Array) => {
            const permission = { ...scope, owner, permissionId: randomUUID(), entryDigest,
                signingPublicKey: await publicKeyOf(seed), actions: [actionId] };
            return { permission, response: await send(BROKER_PERMISSIONS_PATH_V1, {
                scopedPermission: permission, signature: await sign(seed, createBrokerPermissionSigningInputV1(permission)),
            }) };
        };
        const readStanding = (permission: Awaited<ReturnType<typeof enrollPermission>>['permission']) =>
            admitPrivateBrokerScopedPermission(store, { ...scope, owner, entryDigest, actionId,
                permissionId: permission.permissionId, permissionDigest: computeBrokerPermissionDigestV1(permission) });
        const permission = { ...scope, owner, permissionId: randomUUID(), entryDigest,
            signingPublicKey: await publicKeyOf(rotated), actions: [actionId] };
        const permissionBytes = createBrokerPermissionSigningInputV1(permission);
        expect((await send(BROKER_PERMISSIONS_PATH_V1, { scopedPermission: permission, signature: await sign(foreign, permissionBytes) })).statusCode).toBe(403);
        expect((await send(BROKER_PERMISSIONS_PATH_V1, { scopedPermission: permission, signature: await sign(rotated, permissionBytes) })).statusCode).toBe(201);

        const independent = await enroll(foreign, 'independent');
        expect(independent.response.statusCode).toBe(201);
        const independentDigest = independent.response.json().entryDigest;
        expect((await use(original, independentDigest)).statusCode).toBe(403);
        expect((await use(foreign, independentDigest)).statusCode).toBe(200);
        expect((await send(DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1, { operation: 'account.close', accountId, homeId })).statusCode).toBe(200);
        expect((await use(rotated, entryDigest)).statusCode).toBe(200);
        expect(providerCalls).toEqual(['original', 'independent', 'original']);
        const retained = await storage.database.query<{ scope: unknown }>('SELECT scope FROM broker_credential_binding WHERE entry_digest = $1', [entryDigest]);
        expect(retained.rows[0]?.scope).not.toHaveProperty('accountId');

        if (scenario === 'replaces an administrator key') {
            const standing = await enrollPermission(original);
            expect(standing.response.statusCode).toBe(201);
            const replacement = await pinKey(original, rotated, true);
            expect(replacement.statusCode, replacement.body).toBe(201);
            expect((await pinKey(original, foreign)).statusCode).toBe(403);
            expect((await enrollPermission(original)).response.statusCode).toBe(403);
            expect((await use(original, entryDigest)).statusCode).toBe(403);
            expect(providerCalls).toHaveLength(3);
            expect((await readStanding(standing.permission)).ok).toBe(true);
            expect((await pinKey(rotated, original)).statusCode).toBe(403);
            expect((await pinKey(rotated, foreign)).statusCode).toBe(201);
            expect((await enrollPermission(rotated)).response.statusCode).toBe(201);
            expect((await use(rotated, entryDigest)).statusCode).toBe(200);
            return;
        }

        expect((await readStanding(permission)).ok).toBe(true);
        const withdrawn = await send(BROKER_WITHDRAW_ENTRY_PATH_V1, { ...scope, owner, entryDigest });
        expect(withdrawn.statusCode, withdrawn.body).toBe(200);
        expect(withdrawn.json()).toEqual({ ok: true, entryDigest });
        expect((await readStanding(permission)).ok).toBe(false);
        expect((await use(rotated, entryDigest)).statusCode).toBe(403);
        expect((await use(foreign, independentDigest)).statusCode).toBe(200);
        const fresh = await enroll(original, 'fresh');
        expect(fresh.response.statusCode).toBe(201);
        expect((await use(original, fresh.response.json().entryDigest)).statusCode).toBe(200);

        expect((await send(BROKER_WITHDRAW_ENTRY_PATH_V1, { ...scope, owner })).statusCode).toBe(200);
        expect((await use(rotated, entryDigest)).statusCode).toBe(403);
        expect((await use(foreign, independentDigest)).statusCode).toBe(403);
        expect((await send(BROKER_ENTRIES_PATH_V1, initial.body)).statusCode).toBe(403);
        expect((await send(BROKER_PERMISSIONS_PATH_V1, { scopedPermission: permission, signature: await sign(rotated, permissionBytes) })).statusCode).toBe(403);
        expect(providerCalls).toHaveLength(5);
    } finally {
        await store.close();
        await broker.close();
        await storage.close();
    }
});
