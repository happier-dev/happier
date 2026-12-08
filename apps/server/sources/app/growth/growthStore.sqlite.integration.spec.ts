import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createHostedGrowthStore } from './growthStore';

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-growth-store-', initAuth: false, initEncrypt: true });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it('erases Cloud Growth placement and history with their Account and retains another Account’s site', async () => {
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const otherAccount = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const siteId = randomUUID();
    const site = { kind: 'site' as const, id: siteId, value: { baseUrl: 'https://example.com' } };
    const owner = createHostedGrowthStore(account.id);
    const other = createHostedGrowthStore(otherAccount.id);
    for (const store of [owner, other]) {
        await expect(store.createPlacement(siteId, { kind: 'cloud' })).resolves.toMatchObject({ ok: true, revision: 1 });
        await expect(store.writeSiteRows(siteId, 1, [site])).resolves.toEqual({ ok: true });
    }

    await expect(deleteAccountForErasure({ accountId: account.id })).resolves.toEqual({ status: 'deleted' });
    await expect(owner.readPlacement(siteId)).resolves.toBeNull();
    await expect(owner.listSiteRows(siteId, 'site', { take: 10 })).resolves.toEqual([]);
    await expect(other.listSiteRows(siteId, 'site', { take: 10 })).resolves.toEqual([site]);
});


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

it('resumes a Cloud export with the same move revision after the Machine import reply is lost', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'e2ee' } });
    const store = createHostedGrowthStore(owner.id);
    const siteId = randomUUID();
    const cloud = { kind: 'cloud' } as const;
    const machine = { kind: 'machine', machineId: 'target' } as const;
    await store.createPlacement(siteId, cloud);
    const history = { kind: 'finding', id: 'audit-1', value: { code: 'missing_title' } } as const;
    await store.writeSiteRows(siteId, 1, [history]);

    const imported = new Map<number, unknown>();
    let attempts = 0;
    const request: Parameters<typeof store.moveSitePlacement>[0] = {
        siteId, revision: 1, destination: machine,
        async transferHistory(move) {
            expect(move).toMatchObject({ revision: 2, from: cloud, to: machine });
            expect(await store.writeSiteRows(siteId, 1, [history])).toMatchObject({ ok: false });
            const rows = await store.listSiteRows(siteId, 'finding', { take: 10 });
            if (!imported.has(move.revision)) imported.set(move.revision, rows);
            if (++attempts === 1) throw new Error('reply lost');
            return { kind: 'machine' } as const;
        },
    };
    await expect(store.moveSitePlacement(request)).rejects.toThrow('reply lost');
    expect(await store.readPlacement(siteId)).toMatchObject({ revision: 2, placement: { kind: 'moving' } });
    expect(await store.moveSitePlacement({ ...request, revision: 0 })).toMatchObject({ error: 'placement_conflict' });
    expect(await store.moveSitePlacement(request)).toMatchObject({ ok: true, revision: 3, placement: machine });
    expect(await store.moveSitePlacement(request)).toMatchObject({ ok: true, revision: 3, placement: machine });
    expect(attempts).toBe(2);
    expect([...imported.values()]).toEqual([[history]]);

    expect(await store.moveSitePlacement({
        siteId, revision: 3, destination: cloud,
        transferHistory: async () => ({ kind: 'cloud', rows: [history] }),
    })).toMatchObject({ ok: true, revision: 5, placement: cloud });
    expect(await store.listSiteRows(siteId, 'finding', { take: 10 })).toEqual([history]);
});
