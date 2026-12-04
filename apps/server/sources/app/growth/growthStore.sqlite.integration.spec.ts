import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createHostedGrowthStore } from './growthStore';

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-growth-store-', initAuth: false, initEncrypt: true });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it('cuts over only after an idempotent import at the current placement revision', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const stranger = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const store = createHostedGrowthStore(owner.id);
    const siteId = randomUUID();
    const machine = { kind: 'machine', machineId: 'original' } as const;
    const cloud = { kind: 'cloud' } as const;
    expect(await store.createPlacement(siteId, machine)).toMatchObject({ ok: true, revision: 1 });
    expect(await store.beginMove(siteId, 0, cloud)).toMatchObject({ ok: false, error: 'placement_conflict' });
    expect(await store.beginMove(siteId, 1, cloud)).toMatchObject({ ok: true, revision: 2, placement: { kind: 'moving' } });
    expect(await store.finishMove(siteId, 2)).toMatchObject({ ok: false, error: 'import_required' });
    const history = [{ kind: 'site', id: siteId, value: { baseUrl: 'https://example.com' } }] as const;
    expect(await store.importSite(siteId, 2, history)).toEqual({ ok: true });
    expect(await store.importSite(siteId, 2, history)).toEqual({ ok: true });
    expect(await store.finishMove(siteId, 2)).toMatchObject({ ok: true, revision: 3, placement: cloud });
    expect(await store.beginMove(siteId, 2, machine)).toMatchObject({ ok: false, error: 'placement_conflict' });
    expect(await store.listSiteRows(siteId, 'site', { take: 10 })).toEqual(history);
    expect(await createHostedGrowthStore(stranger.id).readPlacement(siteId)).toBeNull();
    expect(await createHostedGrowthStore(stranger.id).listSiteRows(siteId, 'site', { take: 10 })).toEqual([]);
});

it('upserts observations only for the current Cloud placement and pages site history', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const store = createHostedGrowthStore(owner.id);
    const siteId = randomUUID();
    await store.createPlacement(siteId, { kind: 'machine', machineId: 'original' });
    const first = { kind: 'gscDay', id: '2026-11-01', value: { clicks: 4 } } as const;
    const second = { kind: 'gscDay', id: '2026-11-02', value: { clicks: 6 } } as const;
    expect(await store.writeSiteRows(siteId, 1, [first])).toEqual({ ok: false, error: 'placement_conflict' });
    await store.beginMove(siteId, 1, { kind: 'cloud' });
    await store.importSite(siteId, 2, [first]);
    await store.finishMove(siteId, 2);
    const corrected = { ...first, value: { clicks: 5 } };
    expect(await store.writeSiteRows(siteId, 2, [corrected])).toEqual({ ok: false, error: 'placement_conflict' });
    expect(await store.writeSiteRows(siteId, 3, [corrected, second])).toEqual({ ok: true });
    expect(await store.listSiteRows(siteId, 'gscDay', { take: 1 })).toEqual([corrected]);
    expect(await store.listSiteRows(siteId, 'gscDay', { take: 1, afterId: first.id })).toEqual([second]);
});
