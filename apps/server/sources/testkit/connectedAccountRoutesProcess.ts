import { once } from 'node:events';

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
    const accounts = await Promise.all([0, 1].map(async () => {
        const { id } = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' }, select: { id: true } });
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
