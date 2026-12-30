import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { getSessionAutoFollowPreferences, setSessionAutoFollowPreferences } from './accountFollowService';

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-session-follow-defaults-', initEncrypt: true });
}, 180_000);
afterAll(async () => { await harness?.close(); });

it('keeps both preference changes when the same Account updates different Follow defaults concurrently', async () => {
    const { id: accountId } = await db.account.create({ data: {
        publicKey: randomUUID(), encryptionMode: 'plain',
        sessionAutoFollowAssigned: false, sessionAutoFollowDirect: false,
        sessionAutoFollowTeam: false, sessionAutoFollowGroup: false,
    } });
    const [direct, team] = await Promise.all([
        setSessionAutoFollowPreferences({ accountId, preferences: { direct: true } }),
        setSessionAutoFollowPreferences({ accountId, preferences: { team: true } }),
    ]);
    expect(direct).toMatchObject({ ok: true, value: { direct: true } });
    expect(team).toMatchObject({ ok: true, value: { team: true } });
    await expect(getSessionAutoFollowPreferences({ accountId })).resolves.toMatchObject({
        ok: true, value: { assigned: false, direct: true, team: true, group: false },
    });
});
