import { randomBytes } from 'node:crypto';
import { Server } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { encodeHex } from 'privacy-kit';
import type { AccountEncryptionMigrateUnsignedRequest } from '@happier-dev/protocol/account/encryptionMigrate';
import { AccountRecoveryRotationResponseV1Schema, computeAccountRecoveryHistoryDigestV1, createAccountRecoveryRotationContinuationV1,
    createAccountRecoveryRotationPossessionSigningInputV1, type AccountRecoveryRotationFactsV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { createKeyChallengeProofSigningInputV3, KeyChallengeV2IssueResponseSchema } from '@happier-dev/protocol/auth/keyChallenge';
import { sealAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol';

import { accountRoutes } from '@/app/api/routes/account/accountRoutes';
import { changesRoutes } from '@/app/api/routes/changes/changesRoutes';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { kvRoutes } from '@/app/api/routes/kv/kvRoutes';
import { startSocket } from '@/app/api/socket';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { createAccountSignInInTx } from '@/app/auth/accountSignIns';
import { deriveAccountEncryptionMigrationKeyFingerprints } from '@/app/encryption/accountEncryptionTransition';
import { createConversionRecipientFixture, createSignedAccountContentBinding, enrollE2eeFixtureAccount, signAccountPqModeConversion,
    storeAccountPqEnrollmentFixture } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createCliAccountKvJsonTransport } from '../../../../cli/src/api/client/accountKvJsonTransport';
import { acquireRequesterAccountEncryptionCurrentness, peekObservedAccountEncryptionCurrentness } from '../../../../cli/src/api/client/accountEncryptionCurrentnessObservation';
import { createRequesterCurrentnessSocketHarness } from '../../../../cli/src/testkit/backends/requesterCurrentnessSocketHarness';

const homeId = 'srv_kv_held_identity';
const wire = (bytes: Uint8Array) => encodeBase64(bytes, 'base64url');
const assertEmpty = { action: 'assert_empty' as const };

/**
 * A computer that held the Account's identity before another device changed it.
 * `undelivered`: its socket stays connected but the change never arrives.
 * `connected`: the Home's own socket serves it for the whole change.
 */
describe('an Account KV write from a computer holding the previous Account identity', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'kv-held-identity-', initAuth: true, initEncrypt: true, initFiles: true, env: {
            HAPPIER_SERVER_IDENTITY_ID: homeId, HAPPIER_PUBLIC_SERVER_URL: 'https://kv-held-identity.example.test',
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1', AUTH_REQUIRED_LOGIN_PROVIDERS: '',
        } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    async function createHome(mode: 'plain' | 'e2ee', delivery: 'undelivered' | 'connected') {
        const secret = new Uint8Array(randomBytes(32));
        const signing = tweetnacl.sign.keyPair.fromSeed(secret);
        const legacyContentKey = deriveAccountMachineKeyFromRecoverySecret(secret);
        const identity = { ...createSignedAccountContentBinding(tweetnacl.box.keyPair.fromSecretKey(legacyContentKey).publicKey, signing),
            publicKey: encodeHex(new Uint8Array(signing.publicKey)) };
        const { id: accountId } = await db.account.create({ data: { ...identity, encryptionMode: mode }, select: { id: true } });
        // A Plain Account that was encrypted before keeps its enrolled keys, as after turning encryption off.
        const enrollment = mode === 'e2ee' ? await enrollE2eeFixtureAccount(accountId, secret)
            : (await createConversionRecipientFixture(accountId, secret)).enrollment;
        if (mode === 'plain') await storeAccountPqEnrollmentFixture(accountId, enrollment);

        const writes: string[] = [];
        const app = createAuthenticatedTestApp({ authentication: 'real' });
        app.addHook('preHandler', async request => {
            if (request.method === 'POST' && request.url === '/v1/kv') writes.push(JSON.stringify(request.body));
        });
        featuresRoutes(app); accountRoutes(app); kvRoutes(app); changesRoutes(app);
        if (delivery === 'connected') startSocket(app);
        const base = await app.listen({ host: '127.0.0.1', port: 0 });
        const silentChannel = delivery === 'undelivered' ? await createRequesterCurrentnessSocketHarness() : null;
        const held: ReturnType<typeof acquireRequesterAccountEncryptionCurrentness>[] = [];

        const signIn = async (recoverySecret: Uint8Array | null) => {
            // The sign-in itself, without its notice: that Artifact would need its own conversion.
            const existing = await inTx(tx => createAccountSignInInTx(tx, { accountId, kind: 'account' }));
            const token = await auth.createToken(accountId, undefined, { signIn: { existing }, kind: 'account', authority: 'present_user' });
            const observation = acquireRequesterAccountEncryptionCurrentness({ accountId, token, serverBaseUrl: base });
            held.push(observation);
            await observation.read();
            const credentials = { token, encryption: recoverySecret
                ? { type: 'legacy' as const, secret: recoverySecret,
                    // A replaced key signs in with the Account's original locator; the first key is its own.
                    ...(recoverySecret === secret ? {} : { recoveryLocator: signing.publicKey }) } : null };
            const headers = { authorization: `Bearer ${token}`,
                ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) };
            return { headers, signOut: () => observation.dispose(),
                heldMode: () => peekObservedAccountEncryptionCurrentness({ token, serverBaseUrl: base })?.mode ?? null,
                kv: (key: string) => createCliAccountKvJsonTransport({ credentials, key, serverBaseUrl: base,
                    resolveAuthorizationHeaders: () => ({ Authorization: `Bearer ${token}` }) }) };
        };
        const convert = async (headers: Record<string, string>, toMode: 'plain' | 'e2ee') => {
            const current = await db.account.findUniqueOrThrow({ where: { id: accountId } });
            const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(current);
            const unsigned = { toMode, expectedAccountVersion: current.seq, expectedSettingsVersion: current.settingsVersion,
                expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint, expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint,
                settingsContent: null, connectedServices: assertEmpty, automations: assertEmpty, machines: assertEmpty, todos: assertEmpty,
                artifacts: assertEmpty, sessions: assertEmpty, reviewComments: assertEmpty, sessionOrganization: assertEmpty, pets: assertEmpty,
            } satisfies AccountEncryptionMigrateUnsignedRequest;
            const payload = toMode === 'plain' ? unsigned : await signAccountPqModeConversion(unsigned, { id: accountId, signing, identity,
                enrollment, recoverySecret: secret,
                randomBytes: length => new Uint8Array(randomBytes(length)) });
            const response = await app.inject({ method: 'POST', url: '/v1/account/encryption/migrate', headers, payload });
            expect(response.statusCode, response.body).toBe(200);
        };
        const replaceRecoveryKey = async (headers: Record<string, string>) => {
            const send = async (payload: object) => {
                const response = await app.inject({ method: 'POST', url: '/v1/account/encryption/recovery/rotation', headers, payload });
                expect(response.statusCode, response.body).toBe(200);
                return AccountRecoveryRotationResponseV1Schema.parse(response.json());
            };
            const ready = await send({ operation: 'read' });
            if (ready.status !== 'ready') throw new Error('Expected rotation preparation');
            const next = new Uint8Array(randomBytes(32));
            const nextSeed = deriveAccountSigningSeedV2(next);
            const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(next)));
            const history = sealAccountRecoveryHistoryV1({ scope: { homeId, accountId, locator: signing.publicKey }, recoverySecret: next,
                legacyContentKey, legacySecretboxKey: secret, predecessorContentRoots: [deriveAccountContentRootV2(secret)], randomBytes });
            const facts: AccountRecoveryRotationFactsV1 = { v: 2, homeId, accountId, ed25519Pk: ready.locator,
                mlDsa65Pk: wire(await deriveAccountMlDsa65PublicKey(nextSeed)), xWingDraft11Pk: wire(recipient.publicKey),
                previousBindingDigest: ready.bindingDigest, historyDigest: computeAccountRecoveryHistoryDigestV1(history),
                expectedPasswordRevision: null, passwordEnvelopeDigest: null };
            const issued = await send({ operation: 'challenge', facts });
            if (issued.status !== 'challenge') throw new Error('Expected rotation challenge');
            const challenge = KeyChallengeV2IssueResponseSchema.parse(issued.challenge);
            const operation = createAccountRecoveryRotationContinuationV1(facts);
            const proof = createKeyChallengeProofSigningInputV3({ proofSuite: 'ml-dsa-65', purpose: operation.kind, credentialKind: 'account',
                locator: signing.publicKey, continuation: operation.digest, challenge: { ...challenge, expectedAccountId: accountId } });
            expect(await send({ operation: 'commit', binding: facts, challengeId: challenge.challengeId, historyCapsule: wire(history),
                passwordEnvelope: null, signature: wire(await signAccountMlDsa65(proof, deriveAccountSigningSeedV2(secret), randomBytes)),
                possessionSignature: wire(await signAccountMlDsa65(createAccountRecoveryRotationPossessionSigningInputV1(facts), nextSeed, randomBytes)),
            })).toEqual({ status: 'rotated' });
            return next;
        };
        return { accountId, secret, writes, signIn, convert, replaceRecoveryKey,
            stored: () => db.userKVStore.findMany({ where: { accountId }, orderBy: { key: 'asc' },
                select: { key: true, value: true, version: true } }),
            async close() {
                for (const observation of held) await observation.dispose();
                await silentChannel?.close();
                if (app.machineDaemonPresence instanceof Server) await app.machineDaemonPresence.close();
                await app.close();
            } };
    }

    it.each(['undelivered', 'connected'] as const)('is refused after the recovery key was replaced, and lands after signing in again (%s)', async delivery => {
        const home = await createHome('e2ee', delivery);
        try {
            const computer = await home.signIn(home.secret);
            const other = await home.signIn(home.secret);
            await expect(computer.kv('todo.kept').compareAndSet({ title: 'Before' }, -1)).resolves.toMatchObject({ success: true });
            const next = await home.replaceRecoveryKey(other.headers);
            if (delivery === 'connected') await vi.waitFor(() => expect(computer.heldMode()).toBeNull());
            const before = await home.stored();

            await expect(computer.kv('todo.kept').compareAndSet({ title: 'Stale' }, 0)).rejects.toThrow();
            await expect(computer.kv('todo.new').compareAndSet({ title: 'Stale' }, -1)).rejects.toThrow();
            expect(await home.stored()).toEqual(before);

            await Promise.all([computer.signOut(), other.signOut()]);
            const again = await home.signIn(next);
            await expect(again.kv('todo.kept').read()).resolves.toEqual({ value: { title: 'Before' }, version: 0 });
            await expect(again.kv('todo.kept').compareAndSet({ title: 'After' }, 0)).resolves.toEqual({ success: true, version: 1 });
            await expect(again.kv('todo.kept').read()).resolves.toEqual({ value: { title: 'After' }, version: 1 });
        } finally { await home.close(); }
    });

    it.each(['undelivered', 'connected'] as const)('is refused after encryption was turned off, and lands after signing in again (%s)', async delivery => {
        const home = await createHome('e2ee', delivery);
        try {
            const computer = await home.signIn(home.secret);
            const other = await home.signIn(home.secret);
            await home.convert(other.headers, 'plain');
            if (delivery === 'connected') await vi.waitFor(() => expect(computer.heldMode()).not.toBe('e2ee'));

            await expect(computer.kv('todo.new').compareAndSet({ title: 'Stale' }, -1)).rejects.toThrow();
            expect(await home.stored()).toEqual([]);

            await Promise.all([computer.signOut(), other.signOut()]);
            const again = await home.signIn(null);
            await expect(again.kv('todo.new').compareAndSet({ title: 'After' }, -1)).resolves.toEqual({ success: true, version: 0 });
            await expect(again.kv('todo.new').read()).resolves.toEqual({ value: { title: 'After' }, version: 0 });
        } finally { await home.close(); }
    });

    it.each(['undelivered', 'connected'] as const)('never sends readable content after encryption was turned on, and lands after signing in again (%s)', async delivery => {
        const home = await createHome('plain', delivery);
        try {
            const computer = await home.signIn(null);
            const other = await home.signIn(null);
            await home.convert(other.headers, 'e2ee');
            if (delivery === 'connected') await vi.waitFor(() => expect(computer.heldMode()).not.toBe('plain'));

            await expect(computer.kv('todo.new').compareAndSet({ title: 'Readable text' }, -1)).rejects.toThrow();
            expect(await home.stored()).toEqual([]);
            // The Home refuses the row either way; the readable text must not have reached it.
            expect(home.writes.map(body => Buffer.from(JSON.parse(body).mutations[0].value, 'base64').toString())
                .filter(value => value.includes('Readable text'))).toEqual([]);

            await Promise.all([computer.signOut(), other.signOut()]);
            const again = await home.signIn(home.secret);
            await expect(again.kv('todo.new').compareAndSet({ title: 'After' }, -1)).resolves.toEqual({ success: true, version: 0 });
            await expect(again.kv('todo.new').read()).resolves.toEqual({ value: { title: 'After' }, version: 0 });
        } finally { await home.close(); }
    });
});
