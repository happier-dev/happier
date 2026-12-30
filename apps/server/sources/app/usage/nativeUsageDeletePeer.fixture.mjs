import { once } from 'node:events';
import { db, initDbPostgres, shutdownDbClient } from '../../storage/db.ts';
import { deleteNativeUsageHistory } from './usageWriteService.ts';

if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
    throw new Error('Requires the disposable PostgreSQL DB-contract owner');
}

const refreshedResources = [];
initDbPostgres({
    onDriverStatement({ query, params }) {
        if (/^SELECT\b/i.test(query.trimStart()) && query.includes('"TeamCredentialResource"')) {
            refreshedResources.push(...params);
        }
    },
});
let result;
try {
    await db.$connect();
    const requested = once(process, 'message');
    process.send({ ready: true });
    const [{ accountId, request }] = await requested;
    result = await deleteNativeUsageHistory(accountId, request);
} finally {
    await shutdownDbClient();
}
process.send({ result, refreshedResources });
process.disconnect();
