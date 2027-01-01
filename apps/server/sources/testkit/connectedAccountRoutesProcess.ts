import { once } from 'node:events';

import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import tweetnacl from 'tweetnacl';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerConnectedAccountAttemptTransactionRoutes } from '@/app/api/routes/connect/connectedAccountAttemptTransactions/registerConnectedAccountAttemptTransactionRoutes';
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '@/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { createLightSqliteHarness } from './lightSqliteHarness';

if (!process.send) throw new Error('The Connected Account route fixture requires a test parent');
const disconnect = once(process, 'disconnect');
const storage = await createLightSqliteHarness({
    tempDirPrefix: 'happier-connected-account-routes-',
    initAuth: true,
    initEncrypt: true,
});
const app = createAuthenticatedTestApp({ authentication: 'real' });
try {
    registerConnectedAccountAttemptTransactionRoutes(app);
    registerQualifiedConnectedAccountCredentialRoutesV4(app);
    const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    const accounts = await Promise.all((['plain', 'plain', 'plain', 'e2ee', 'plain'] as const).map(async encryptionMode => {
        const secret = new Uint8Array(32).fill(7);
        const binding = encryptionMode === 'e2ee' ? (() => {
            const signing = deriveEd25519KeyPair(secret);
            const contentPublicKey = new Uint8Array(tweetnacl.box.keyPair.fromSecretKey(secret).publicKey);
            return {
                publicKey: Buffer.from(signing.publicKey).toString('hex'),
                contentPublicKey,
                contentPublicKeySig: signAccountContentKeyBindingV1({ accountSigningSecretKey: signing.secretKey, contentPublicKey }),
            };
        })() : { publicKey: null };
        const { id } = await db.account.create({ data: { ...binding, encryptionMode }, select: { id: true } });
        const token = await auth.createToken(id, undefined, {
            kind: 'account', authority: 'present_user', signIn: { none: 'readiness' },
        });
        return { accountId: id, token };
    }));
    process.send({ baseUrl, accounts });
    await disconnect;
} finally {
    await app.close();
    await storage.close();
}
