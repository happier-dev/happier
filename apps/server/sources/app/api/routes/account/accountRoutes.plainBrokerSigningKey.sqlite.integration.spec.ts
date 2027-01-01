import { randomBytes, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';

import {
    ACCOUNT_PLAIN_BROKER_SIGNING_KEY_PATH_V1,
    createPlainBrokerSigningNominationInputV1,
    type PlainBrokerSigningNominationV1,
} from '@happier-dev/protocol/broker/plainBrokerSigningDirectoryV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { plainPrivateLabel } from '@/testkit/privateLabelFixture';

import { registerAccountEncryptionRoutes } from './registerAccountEncryptionRoutes';

it('admits only an own full sign-in and exact possession and predecessor for Plain Broker discovery', async () => {
    const harness = await createLightSqliteHarness({ initAuth: true, initEncrypt: true, tempDirPrefix: 'plain-broker-signer-' });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    try {
        registerAccountEncryptionRoutes(app);
        const homeId = await readCurrentServerIdentityId();
        if (!homeId) throw new Error('Expected the Home identity');
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const member = await db.account.create({ data: { encryptionMode: 'plain' } });
        const encrypted = await db.account.create({ data: { encryptionMode: 'e2ee' } });
        const team = await db.team.create({ data: { name: 'Broker Team' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: member.id, role: 'member' },
        ] });
        const fullSignIn = (accountId: string) => createAccountTokenForTests(accountId, {
            kind: 'account', authority: 'present_user', signIn: 'new',
        });
        const ownerToken = await fullSignIn(owner.id);
        const memberToken = await fullSignIn(member.id);
        const encryptedToken = await fullSignIn(encrypted.id);
        const signer = async () => {
            const seed = randomBytes(32);
            return { seed, signingPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url') };
        };
        const first = await signer();
        const second = await signer();
        const statement: PlainBrokerSigningNominationV1 = {
            v: 1, homeId, accountId: owner.id, signingPublicKey: first.signingPublicKey, expectedPriorSigningPublicKey: null,
        };
        const nominate = async (token: string, request: PlainBrokerSigningNominationV1, seed: Uint8Array) => {
            const signature = encodeBase64(await signAccountMlDsa65(createPlainBrokerSigningNominationInputV1(request), seed, randomBytes), 'base64url');
            return app.inject({
                method: 'PUT', url: ACCOUNT_PLAIN_BROKER_SIGNING_KEY_PATH_V1,
                headers: { authorization: `Bearer ${token}` }, payload: { statement: request, signature },
            });
        };
        const read = (token: string) => app.inject({
            method: 'GET', url: ACCOUNT_PLAIN_BROKER_SIGNING_KEY_PATH_V1, headers: { authorization: `Bearer ${token}` },
        });
        expect((await read(ownerToken)).json()).toEqual({ signingPublicKey: null });
        expect((await nominate(ownerToken, statement, first.seed)).statusCode).toBe(204);
        expect((await read(ownerToken)).json()).toEqual({ signingPublicKey: first.signingPublicKey });
        expect((await read(memberToken)).json()).toEqual({ signingPublicKey: null });
        expect((await nominate(ownerToken, statement, first.seed)).statusCode).toBe(204);
        const readinessToken = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
        const terminalToken = await createAccountTokenForTests(owner.id, { kind: 'terminal', authority: 'account_automation', signIn: 'new' });
        const machineToken = await fullSignIn(owner.id);
        const signInId = (await auth.verifyToken(machineToken))?.signIn?.id;
        if (!signInId) throw new Error('Expected the Machine-bound sign-in identity');
        await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, signInId, metadata: 'test' } });
        const apiToken = await auth.createApiToken({ accountId: owner.id, tokenId: randomUUID(), label: plainPrivateLabel('Fixture publisher') });
        expect((await read(readinessToken)).statusCode).toBe(403);
        expect((await read(machineToken)).statusCode).toBe(403);
        expect((await read(apiToken.token)).statusCode).toBe(403);
        expect((await read(terminalToken)).statusCode).toBe(403);
        expect((await read(encryptedToken)).statusCode).toBe(409);
        const replacement = { ...statement, signingPublicKey: second.signingPublicKey, expectedPriorSigningPublicKey: first.signingPublicKey };
        expect((await nominate(readinessToken, replacement, second.seed)).statusCode).toBe(403);
        expect((await nominate(machineToken, replacement, second.seed)).statusCode).toBe(403);
        expect((await nominate(apiToken.token, replacement, second.seed)).statusCode).toBe(403);
        expect((await nominate(terminalToken, replacement, second.seed)).statusCode).toBe(403);
        expect((await nominate(memberToken, replacement, second.seed)).statusCode).toBe(403);
        expect((await nominate(ownerToken, { ...replacement, homeId: `${homeId}-other` }, second.seed)).statusCode).toBe(403);
        expect((await nominate(ownerToken, replacement, first.seed)).statusCode).toBe(403);
        const staleReplacement = await nominate(ownerToken, { ...replacement, expectedPriorSigningPublicKey: null }, second.seed);
        expect(staleReplacement.statusCode).toBe(409);
        expect(staleReplacement.json()).toEqual({ error: 'plain_broker_signer_changed' });
        expect((await nominate(ownerToken, replacement, second.seed)).statusCode).toBe(204);
        expect((await read(ownerToken)).json()).toEqual({ signingPublicKey: second.signingPublicKey });
        expect((await nominate(ownerToken, replacement, second.seed)).statusCode).toBe(204);
        expect((await nominate(ownerToken, statement, first.seed)).statusCode).toBe(409);
        const wrongMode = await nominate(encryptedToken, { ...statement, accountId: encrypted.id }, first.seed);
        expect(wrongMode.statusCode).toBe(409);
        expect(wrongMode.json()).toEqual({ error: 'account_not_plain' });
    } finally {
        await app.close();
        await harness.close();
    }
});
