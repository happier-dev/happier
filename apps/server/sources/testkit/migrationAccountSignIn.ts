import { passwordSignInFixture, passwordSignInFixtureBytes } from "@/testkit/passwordSignInFixture";
import { createHash, randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import Fastify from 'fastify';
import { type ZodTypeProvider } from 'fastify-type-provider-zod';
import tweetnacl from 'tweetnacl';
import {
    openEncryptedDataKeyEnvelopeV1,
    openSessionDataKeyBundle,
    sealEncryptedDataKeyEnvelopeV1,
    sealSessionDataKeyBundleV0,
    signAccountContentKeyBindingV1,
    V2SessionByIdResponseSchema,
} from '@happier-dev/protocol';
import { createPasswordEnvelopeAadV1, decodePasswordCredentialFieldV1, encodePasswordCredentialFieldV1,
    PASSWORD_ENVELOPE_WRITER_PROFILE_V1, PasswordWrappedRecoverySecretV1Schema } from '@happier-dev/protocol/auth/accountPasswordCredential';
import { createKeyChallengeProofSigningInputV3, KeyChallengeV2IssueResponseSchema } from '@happier-dev/protocol/auth/keyChallenge';
import { ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
import { openAes256GcmBytes, sealAes256GcmBytes } from '@happier-dev/transfers/node';

import { registerKeyChallengeAuthRoute } from '@/app/api/routes/auth/registerKeyChallengeAuthRoute';
import { registerRefreshCredentialRoute } from '@/app/api/routes/auth/registerRefreshCredentialRoute';
import { createOAuthPendingKey } from '@/app/api/routes/connect/connectRoutes.oauthPending';
import { registerExternalAuthFinalizeKeylessRoute } from '@/app/api/routes/connect/oauthExternal/registerExternalAuthFinalizeKeylessRoute';
import { registerSessionMessageRoutes } from '@/app/api/routes/session/registerSessionMessageRoutes';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { auth } from '@/app/auth/auth';
import { emailPasswordAuthMethodModule } from '@/app/auth/methods/modules/emailPasswordAuthMethodModule';
import { hashPasswordMaterial } from '@/app/auth/password/passwordMaterialVerifier';
import { resolveOAuthRuntimeById } from '@/app/auth/providers/identityProviderCatalog';
import { initializeServerIdentityCache } from '@/app/serverIdentity/serverIdentity';
import { encryptString, initEncrypt } from '@/modules/encrypt';
import { db, initDbPglite, initDbPostgres, shutdownDbClient, shutdownDbPglite } from '@/storage/db';

async function main() {
    const provider = process.argv[2];
    const custodyPath = process.argv[3];
    const targetBaseUrl = process.argv[4] ? new URL(process.argv[4]) : null;
    if (!custodyPath) throw new Error('Missing fixture custody path');
    if (provider === 'postgres' && (targetBaseUrl?.protocol !== 'http:' || targetBaseUrl.hostname !== '127.0.0.1')) {
        throw new Error('A freshly started loopback PostgreSQL fixture is required');
    }
    if (provider === 'pglite') await initDbPglite();
    else if (provider === 'postgres') initDbPostgres();
    else throw new Error('Unsupported migration fixture provider');

    const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
    const request = async ({ method, url, headers, payload }: Readonly<{
        method: 'GET' | 'POST'; url: string; headers?: Record<string, string>; payload?: object;
    }>) => {
        if (!targetBaseUrl) return await app.inject({ method, url, headers, payload });
        const response = await fetch(new URL(url, targetBaseUrl), {
            method,
            redirect: 'error',
            headers: { ...headers, ...(payload ? { 'content-type': 'application/json' } : {}) },
            body: payload ? JSON.stringify(payload) : undefined,
        });
        // What a Home answers. The checks below read it.
        const body: any = await response.json();
        return { statusCode: response.status, json: () => body };
    };
    try {
        await initEncrypt();
        await initializeServerIdentityCache(process.env);
        await auth.init();
        const accountId = 'native-password-account';
        const oauthAccountId = 'external-identity-account';
        const email = 'migration@example.test';
        const password = 'disposable fixture password';
        const sessionId = 'migrated-password-session';
        const messageId = 'migrated-password-message';
        const encryptedSessionId = 'migrated-encrypted-session';
        const encryptedMessageId = 'migrated-encrypted-message';
        const githubProfile = { id: 123, login: 'migration-fixture', avatar_url: '', name: 'Migration fixture' };
        if (provider === 'pglite') {
            await db.account.create({ data: { id: accountId, encryptionMode: 'plain' } });
            await db.accountIdentity.create({ data: { accountId, provider: 'email', providerUserId: email } });
            await db.accountEmail.create({ data: { accountId, address: email, normalizedEmail: email } });
            await db.accountPasswordCredential.create({ data: {
                accountId,
                credential: { v: 1, kind: 'password_verifier', kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash: await hashPasswordMaterial(passwordSignInFixtureBytes(password)) } },
            } });
            await db.account.create({ data: { id: oauthAccountId, encryptionMode: 'plain' } });
            await db.accountIdentity.create({ data: {
                accountId: oauthAccountId, provider: 'github', providerUserId: String(githubProfile.id), profile: githubProfile,
            } });
            await db.session.create({ data: { id: sessionId, tag: sessionId, accountId,
                encryptionMode: 'plain', metadata: '{}', seq: 1 } });
            await db.sessionMessage.create({ data: { id: messageId, sessionId, seq: 1,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Before migration' } } } } });
        }
        enableSchemaValidation(app);
        enableAuthentication(app);
        emailPasswordAuthMethodModule.registerRoutes(app);
        registerKeyChallengeAuthRoute(app);
        registerRefreshCredentialRoute(app);
        registerExternalAuthFinalizeKeylessRoute(app);
        registerSessionMessageRoutes(app);

        const passwordSignIn = await request({
            method: 'POST', url: '/v1/auth/email/login', payload: { v: 1, email, authKey: passwordSignInFixture(password).authKey },
        });
        const seed = new Uint8Array(32).fill(7);
        const key = tweetnacl.sign.keyPair.fromSeed(seed);
        const content = tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(9));
        const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
        const redeemKeyChallenge = async (
            challenge: ReturnType<typeof KeyChallengeV2IssueResponseSchema.parse>,
            signing = key,
            expectedAccountId?: string,
        ) => {
            const accountBinding = expectedAccountId === undefined ? {} : { expectedAccountId };
            const proof = createKeyChallengeProofSigningInputV3({
                proofSuite: 'ed25519', purpose: 'account', credentialKind: 'account', locator: signing.publicKey,
                challenge: { ...challenge, ...accountBinding },
            });
            return await request({
                method: 'POST', url: '/v1/auth', payload: {
                    challengeId: challenge.challengeId, proofSuite: 'ed25519', publicKey: base64(signing.publicKey),
                    ...accountBinding,
                    signature: base64(tweetnacl.sign.detached(proof, signing.secretKey)),
                    contentPublicKey: base64(content.publicKey),
                    contentPublicKeySig: base64(signAccountContentKeyBindingV1({
                        accountSigningSecretKey: signing.secretKey, contentPublicKey: content.publicKey,
                    })),
                },
            });
        };
        const issuedChallenge = await request({ method: 'POST', url: '/v1/auth/challenge', payload: {} });
        if (issuedChallenge.statusCode !== 200) throw new Error(`Key challenge status ${issuedChallenge.statusCode}`);
        const keyedSignIn = await redeemKeyChallenge(KeyChallengeV2IssueResponseSchema.parse(issuedChallenge.json()));
        const summarize = async (result: typeof passwordSignIn) => ({
            statusCode: result.statusCode,
            accountId: result.statusCode === 200 ? (await auth.verifyToken(result.json().token))?.userId : undefined,
        });
        const passwordSummary = await summarize(passwordSignIn);
        const keyedSummary = await summarize(keyedSignIn);
        const e2eeEmail = 'encrypted-migration@example.test';
        // Begin at the client KDF output boundary. The wrapped secret still has to decrypt after the copy.
        const authKey = new Uint8Array(32).fill(71);
        const wrapKey = new Uint8Array(32).fill(72);
        if (provider === 'pglite' && keyedSummary.accountId) {
            const nonce = new Uint8Array(12).fill(11);
            const header = {
                v: 1, accountSigningPublicKey: encodePasswordCredentialFieldV1(key.publicKey),
                kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: encodePasswordCredentialFieldV1(new Uint8Array(16).fill(23)) },
                cipher: { algorithm: 'aes256gcm', nonce: encodePasswordCredentialFieldV1(nonce) },
            } as const;
            const ciphertext = sealAes256GcmBytes({ key: wrapKey, nonce, aad: createPasswordEnvelopeAadV1(header), plaintext: seed });
            const envelope = { ...header, cipher: { ...header.cipher, ciphertext: encodePasswordCredentialFieldV1(ciphertext) } };
            await db.accountIdentity.create({ data: { accountId: keyedSummary.accountId, provider: 'email', providerUserId: e2eeEmail } });
            await db.accountPasswordCredential.create({ data: {
                accountId: keyedSummary.accountId,
                credential: { v: 1, kind: 'e2ee_password_envelope', envelope,
                    authVerifier: { v: 1, hash: await hashPasswordMaterial(authKey) } },
            } });
            const sessionDataKey = new Uint8Array(randomBytes(32));
            await db.session.create({ data: { id: encryptedSessionId, tag: encryptedSessionId, accountId: keyedSummary.accountId,
                encryptionMode: 'e2ee', metadata: base64(await sealSessionDataKeyBundleV0({}, sessionDataKey)), seq: 1 } });
            await db.sessionDataKeyEnvelope.create({ data: { sessionId: encryptedSessionId, recipientAccountId: keyedSummary.accountId,
                encryptedDataKey: sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'session', contentRoot: seed,
                    dataKey: sessionDataKey, randomBytes }) } });
            await db.sessionMessage.create({ data: { id: encryptedMessageId, sessionId: encryptedSessionId, seq: 1,
                content: { t: 'encrypted', c: base64(await sealSessionDataKeyBundleV0({ text: 'Encrypted before migration' }, sessionDataKey)) } } });
        }
        const unlock = await request({ method: 'POST', url: '/v1/auth/email/unlock',
            payload: { v: 1, email: e2eeEmail, authKey: encodePasswordCredentialFieldV1(authKey) } });
        let e2eePasswordSignIn = unlock;
        let unlockedSeed: Uint8Array | undefined;
        if (unlock.statusCode === 200) {
            const unlocked = unlock.json();
            const envelope = PasswordWrappedRecoverySecretV1Schema.parse(unlocked.envelope);
            unlockedSeed = openAes256GcmBytes({ key: wrapKey, aad: createPasswordEnvelopeAadV1(envelope),
                nonce: decodePasswordCredentialFieldV1(envelope.cipher.nonce),
                ciphertext: decodePasswordCredentialFieldV1(envelope.cipher.ciphertext) });
            e2eePasswordSignIn = await redeemKeyChallenge(KeyChallengeV2IssueResponseSchema.parse(unlocked.challenge),
                tweetnacl.sign.keyPair.fromSeed(unlockedSeed), unlocked.expectedAccountId);
        }
        const e2eePasswordSummary = await summarize(e2eePasswordSignIn);
        const retainedMessage = passwordSignIn.statusCode === 200
            ? await request({ method: 'GET', url: `/v1/sessions/${sessionId}/messages`,
                headers: { authorization: `Bearer ${passwordSignIn.json().token}` } })
            : null;
        const plainMessage = retainedMessage?.statusCode === 200 ? retainedMessage.json().messages[0] : null;
        const messageSummary = { statusCode: retainedMessage?.statusCode, messageId: plainMessage?.id,
            text: plainMessage?.content?.t === 'plain' ? plainMessage.content.v?.content?.text : undefined };
        let encryptedTranscript;
        if (targetBaseUrl && unlockedSeed && e2eePasswordSignIn.statusCode === 200) {
            const headers = { authorization: `Bearer ${e2eePasswordSignIn.json().token}` };
            const detail = await request({ method: 'GET', url: `/v2/sessions/${encryptedSessionId}`, headers });
            if (detail.statusCode !== 200) throw new Error('Could not read the migrated encrypted Session');
            const { session } = V2SessionByIdResponseSchema.parse(detail.json());
            const sessionDataKey = session.dataEncryptionKey && openEncryptedDataKeyEnvelopeV1({
                envelope: Buffer.from(session.dataEncryptionKey, 'base64'), purpose: 'session', contentRoot: unlockedSeed,
            });
            if (!sessionDataKey) throw new Error('Could not open the migrated Session key envelope');
            const messages = await request({ method: 'GET', url: `/v1/sessions/${encryptedSessionId}/messages`, headers });
            const encryptedMessage = messages.statusCode === 200 ? messages.json().messages[0] : null;
            if (encryptedMessage?.content?.t !== 'encrypted') throw new Error('Missing the migrated encrypted Session message');
            const opened = await openSessionDataKeyBundle(Buffer.from(encryptedMessage.content.c, 'base64'), sessionDataKey);
            if (opened.status !== 'authenticated' || !opened.value || typeof opened.value !== 'object' || !('text' in opened.value)) {
                throw new Error('Could not decrypt the migrated Session message');
            }
            encryptedTranscript = { messageId: encryptedMessage.id, text: opened.value.text };
        }
        // Stand in for a provider callback that already verified the external identity.
        // Finalization still proves the one-use continuation and looks up the real AccountIdentity.
        const pending = createOAuthPendingKey('externalIdentity');
        const proofSecret = 'disposable fixture OAuth proof';
        const providerRuntime = await resolveOAuthRuntimeById(process.env, 'github');
        if (!providerRuntime) throw new Error('Missing fixture OAuth provider');
        const context = ['auth', 'external', 'github', 'pending_v2', pending];
        await db.repeatKey.create({ data: { key: pending, expiresAt: new Date(Date.now() + 60_000), value: JSON.stringify({
            v: 2, flow: 'auth', provider: 'github',
            securityBinding: { provider: providerRuntime.reference, purpose: null, connection: null, admission: null },
            proofHash: createHash('sha256').update(proofSecret).digest('hex'),
            profileEnc: base64(encryptString([...context, 'profile'], JSON.stringify(githubProfile))),
            accessTokenEnc: base64(encryptString([...context, 'token'], 'disposable fixture token')),
            suggestedUsername: githubProfile.login, usernameRequired: false, usernameReason: null,
        }) } });
        const externalSignIn = await request({ method: 'POST', url: '/v1/auth/external/github/finalize-keyless',
            payload: { pending, proof: proofSecret } });
        const externalSummary = await summarize(externalSignIn);
        let refreshSummary;
        if (provider === 'pglite' && passwordSignIn.statusCode === 200) {
            const refresh = await request({ method: 'POST', url: '/v1/auth/refresh/bootstrap',
                headers: { authorization: `Bearer ${passwordSignIn.json().token}` } });
            if (refresh.statusCode !== 200) throw new Error('Could not retain the source sign-in');
            await writeFile(custodyPath, refresh.json().refreshCredential, { mode: 0o600 });
        } else if (provider === 'postgres') {
            const result = await request({ method: 'POST', url: ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1,
                payload: { refreshCredential: await readFile(custodyPath, 'utf8') } });
            refreshSummary = await summarize(result);
        }
        process.stdout.write(`migration-sign-in ${JSON.stringify({ password: passwordSummary, keyed: keyedSummary,
            e2eePassword: e2eePasswordSummary, external: externalSummary, refresh: refreshSummary, transcript: messageSummary, encryptedTranscript })}\n`);
    } finally {
        await app.close();
        if (provider === 'pglite') await shutdownDbPglite();
        else await shutdownDbClient();
    }
}

void main().catch(error => {
    process.stderr.write(`Migration sign-in fixture failed: ${error instanceof Error ? error.name : 'unknown error'}\n`);
    process.exitCode = 1;
});
