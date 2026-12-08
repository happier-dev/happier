import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAccountIdentitiesChangeV1 } from '@happier-dev/protocol/changes';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { publishProviderLinkedIdentityChangesInTx } from './accountIdentityLifecycle';

describe('Provider namespace identity publication on SQLite', () => {
    let sqlite: LightSqliteHarness | undefined;

    beforeAll(async () => {
        sqlite = await createLightSqliteHarness({ tempDirPrefix: 'happier-provider-namespace-', initAuth: false });
    }, 180_000);

    afterAll(async () => {
        await sqlite?.close();
    });

    it('publishes the namespace change for every linked Account across the SQLite bind limit', async () => {
        const accountIds = Array.from({ length: 1_050 }, (_, i) => `namespace-account-${String(i).padStart(4, '0')}`);
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        for (const chunk of portableQueryChunks({ values: accountIds, bindingsPerValue: 8 })) {
            await db.account.createMany({ data: chunk.map(id => ({ id, encryptionMode: 'plain' })) });
            await db.accountIdentity.createMany({ data: chunk.map(accountId => ({
                accountId, provider: 'google', providerUserId: accountId, showOnProfile: true,
            })) });
        }
        await db.accountIdentity.create({ data: { accountId: outsider.id, provider: 'github', providerUserId: outsider.id } });

        const published = await inTx(tx => publishProviderLinkedIdentityChangesInTx(tx, 'google'));

        expect(published).toEqual(accountIds);
        const { kind, entityId, hint } = buildAccountIdentitiesChangeV1();
        const changes = await db.accountChange.findMany({
            where: { kind, entityId }, select: { accountId: true, hint: true }, orderBy: { accountId: 'asc' },
        });
        expect(changes).toEqual(accountIds.map(accountId => ({ accountId, hint })));
    });
});
