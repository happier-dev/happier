import { fetchHostedGscSync, readHostedGscSyncBasis } from '@happier-dev/plugins-seo/hosted';
import { readCloudDeploySearchEvidence } from '../../../../../packages/plugins/seo/src/gsc';
import { seoHistoryRowId } from '../../../../../packages/plugins/seo/src/crawlRepository';
import { randomBytes, randomUUID } from 'node:crypto';
import { buildPluginDomainAccountChangeEntityId } from '@happier-dev/protocol/changes/pluginDomain';
import { growthGscDimensionRowPrefix, growthGscSyncStateRowId } from '@happier-dev/protocol/growth/gscRowsV1';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqliteTransactionModes } from '@/testkit/observeSqliteRequests';
import { createHostedGrowthStore, repairScheduledSocialPostReceiptInTx, type CloudScheduledSocialPost } from './growthStore';

let harness: LightSqliteHarness;
const sqlStatements: string[] = [];
beforeAll(async () => {
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-growth-store-', initAuth: false, initEncrypt: true,
        onSqliteStatementAttempt: sql => sqlStatements.push(sql) });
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

    await expect(deleteAccountForErasure({ accountId: account.id })).resolves.toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
    await expect(owner.readPlacement(siteId)).resolves.toBeNull();
    await expect(owner.listSiteRows(siteId, 'site', { take: 10 })).resolves.toEqual([]);
    await expect(other.listSiteRows(siteId, 'site', { take: 10 })).resolves.toEqual([site]);
});

it('erases one site’s scheduled Social rows with a bounded delete and preserves another site', async () => {
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const store = createHostedGrowthStore(account.id);
    const siteId = randomUUID();
    const otherSiteId = randomUUID();
    await store.createPlacement(siteId, { kind: 'cloud' });
    await store.createPlacement(otherSiteId, { kind: 'cloud' });
    const scheduledAt = Date.now() + 60_000;
    const post = (id: string, site: string) => ({ id, siteId: site,
        account: { service: { pluginId: 'happier.social', localId: 'facebook-pages' }, accountId: 'sender' },
        parts: [{ text: 'Scheduled text' }], scheduledAt,
        automationId: null, outcome: null, cloudCredential: { resourceId: 'secret-1', revision: 1 } });
    const removed = Array.from({ length: 8 }, () => randomUUID());
    for (const id of removed) expect(await store.createScheduledSocialPost(post(id, siteId))).toMatchObject({ ok: true });
    const kept = randomUUID();
    expect(await store.createScheduledSocialPost(post(kept, otherSiteId))).toMatchObject({ ok: true });
    const start = sqlStatements.length;
    expect(await store.eraseSite(siteId)).toEqual({ ok: true });
    const deletes = sqlStatements.slice(start).filter(sql => /^\s*DELETE\b/i.test(sql));
    expect(deletes.length).toBeLessThan(5);
    for (const id of removed) expect(await store.readScheduledSocialPost(id)).toBeNull();
    expect(await store.readScheduledSocialPost(kept)).toMatchObject({ value: post(kept, otherSiteId) });
});


it('replaces one crawl with bounded deletes across pages and links', async () => {
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const store = createHostedGrowthStore(account.id);
    const siteId = randomUUID();
    const crawlId = randomUUID();
    await store.createPlacement(siteId, { kind: 'cloud' });
    const page = { kind: 'crawlPage' as const, id: JSON.stringify([crawlId, 'https://example.com/']),
        value: { crawlId, page: { url: 'https://example.com/' } } };
    const link = { kind: 'crawlLink' as const, id: JSON.stringify([crawlId, 'https://example.com/a']),
        value: { crawlId, sourceUrl: 'https://example.com/', targetUrl: 'https://example.com/a' } };
    expect(await inTx(tx => store.writeCrawlRowsInTx(tx, siteId, 1, crawlId, [page, link]))).toEqual({ ok: true });
    const start = sqlStatements.length;
    expect(await inTx(tx => store.writeCrawlRowsInTx(tx, siteId, 1, crawlId, [page]))).toEqual({ ok: true });
    expect(sqlStatements.slice(start).filter(sql => /^\s*DELETE\b/i.test(sql)).length).toBeLessThan(3);
    expect(await store.listSiteRows(siteId, 'crawlPage', { take: 10 })).toEqual([page]);
    expect(await store.listSiteRows(siteId, 'crawlLink', { take: 10 })).toEqual([]);
});


it('publishes the SEO Home change when stored Speed rows change, once for an unchanged replay', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const store = createHostedGrowthStore(owner.id);
    const siteId = randomUUID();
    await store.createPlacement(siteId, { kind: 'cloud' });
    const row = { kind: 'cruxWeek' as const, id: 'period', value: { lcp: 2400 } };
    const change = () => db.accountChange.findFirst({ where: { accountId: owner.id, kind: 'pluginDomain' },
        select: { cursor: true, hint: true } });
    expect(await store.writeSiteRows(siteId, 1, [row])).toEqual({ ok: true });
    const first = await change();
    expect(first?.hint).toMatchObject({ pluginDomain: 'dataKv', pluginId: 'happier.seo' });
    expect(await store.writeSiteRows(siteId, 1, [row])).toEqual({ ok: true });
    expect(await change()).toEqual(first);
    expect(await store.writeSiteRows(siteId, 1, [{ ...row, value: { lcp: 3700 } }])).toEqual({ ok: true });
    expect((await change())?.cursor).toBeGreaterThan(first!.cursor);
});

it.each(['settle', 'settle staged', 'repair'] as const)('publishes the Social Home %s change only to the post Account', async mode => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
    const other = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const store = createHostedGrowthStore(owner.id);
    const siteId = randomUUID();
    await store.createPlacement(siteId, { kind: 'cloud' });
    const post = { id: randomUUID(), siteId, automationId: randomUUID(), outcome: null,
        account: { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'provider-account' },
        parts: [{ text: 'Queued copy' }], scheduledAt: Date.now(),
        cloudCredential: { resourceId: randomUUID(), revision: 1 } };
    const draft = { triggerRevision: 1, parts: post.parts, scheduledAt: post.scheduledAt,
        cloudCredential: post.cloudCredential };
    const source = mode === 'settle staged' ? { ...post, activeDraftRevision: 0, approvedDrafts: [draft] } : post;
    const withOutcome = (outcome: CloudScheduledSocialPost['outcome']) =>
        mode === 'settle staged' ? { ...source, approvedDrafts: [{ ...draft, outcome }] } : { ...source, outcome };
    expect(await store.createScheduledSocialPost(source)).toEqual({ ok: true, revision: 1 });
    const entityId = buildPluginDomainAccountChangeEntityId({ pluginDomain: 'dataKv', pluginId: 'happier.social', full: true });
    const changes = () => db.accountChange.findMany({ where: { entityId, accountId: { in: [owner.id, other.id] } },
        select: { accountId: true, cursor: true, hint: true } });
    expect(await store.putScheduledSocialPost(withOutcome({ status: 'outcome_unknown', code: 'publish_in_progress' }), 1))
        .toEqual({ ok: true, revision: 2 });
    expect(await changes()).toEqual([]);
    const outcome = { status: 'published', posts: [{ id: 'posted', url: 'https://x.com/alice/status/posted' }] };
    const repair = (receipt: unknown) => inTx(tx => repairScheduledSocialPostReceiptInTx(tx, owner.id, {
        id: post.id, siteId, automationId: post.automationId, teamId: null, triggerRevision: null, outcome: receipt,
    }));
    if (mode === 'repair') expect(await repair(outcome)).toBe(true);
    else expect(await store.putScheduledSocialPost(withOutcome(outcome), 2)).toEqual({ ok: true, revision: 3 });

    const settled = await store.readScheduledSocialPost(post.id);
    expect(settled).toMatchObject({ revision: 3, value: mode === 'settle staged' ? { outcome: null, approvedDrafts: [{ outcome }] } : { outcome } });
    const signaled = await changes();
    expect(signaled).toEqual([{ accountId: owner.id, cursor: expect.any(Number),
        hint: { pluginDomain: 'dataKv', pluginId: 'happier.social', full: true } }]);
    if (mode === 'repair') expect(await repair(settled?.value.outcome)).toBe(true);
    else expect(await store.putScheduledSocialPost(withOutcome(outcome), 2)).toEqual({ ok: false, error: 'plugin_collection_conflict' });
    expect(await changes()).toEqual(signaled);
});

it('signals the Social Account after a post is linked and after its campaign changes', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
    const store = createHostedGrowthStore(owner.id);
    const siteId = randomUUID();
    await store.createPlacement(siteId, { kind: 'cloud' });
    const post = { id: randomUUID(), siteId, automationId: null, outcome: null,
        account: { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'provider-account' },
        parts: [{ text: 'Queued copy' }], scheduledAt: Date.now(),
        cloudCredential: { resourceId: randomUUID(), revision: 1 } };
    expect(await store.createScheduledSocialPost(post)).toEqual({ ok: true, revision: 1 });
    const entityId = buildPluginDomainAccountChangeEntityId({ pluginDomain: 'dataKv', pluginId: 'happier.social', full: true });
    const notice = () => db.accountChange.findFirst({ where: { entityId, accountId: owner.id }, select: { cursor: true, hint: true } });
    const before = await notice();
    const linked = { ...post, automationId: randomUUID() };
    expect(await store.putAuthoringScheduledSocialPost(linked, 1)).toEqual({ ok: true, revision: 2 });
    const link = await notice();
    expect.soft(link?.cursor ?? 0).toBeGreaterThan(before?.cursor ?? 0);
    const tagged = { ...linked, campaign: 'Winter launch' };
    expect(await store.putAuthoringScheduledSocialPost(tagged, 2)).toEqual({ ok: true, revision: 3 });
    expect((await store.readScheduledSocialPost(post.id))?.value.campaign).toBe('Winter launch');
    const campaign = await notice();
    expect.soft(campaign?.cursor ?? 0).toBeGreaterThan(link?.cursor ?? 0);
    expect.soft(campaign?.hint).toMatchObject({ pluginDomain: 'dataKv', pluginId: 'happier.social', full: true });
    expect(await store.putAuthoringScheduledSocialPost(tagged, 3)).toEqual({ ok: true, revision: 3 });
    expect(await notice()).toEqual(campaign);
    // The other device received no new cursor, so its open editor still holds revision 3.
    const revised = { ...tagged, campaign: 'Spring launch' };
    expect(await store.putAuthoringScheduledSocialPost(revised, 3)).toEqual({ ok: true, revision: 4 });
    expect((await store.readScheduledSocialPost(post.id))?.value.campaign).toBe('Spring launch');
});

it('writes and signals only changed GSC snapshots with bounded SQL statements', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const store = createHostedGrowthStore(owner.id);
    const siteId = randomUUID();
    const property = 'sc-domain:example.com';
    await store.createPlacement(siteId, { kind: 'cloud' });
    const daily = Array.from({ length: 28 }, (_, index) => ({
        date: `2026-11-${String(index + 1).padStart(2, '0')}`,
        clicks: index, impressions: 100, ctr: index / 100, position: 5,
    }));
    const snapshot = {
        property, window: { windowStart: '2026-11-01', windowEnd: '2026-11-28' }, latestFinalDate: '2026-11-28', syncedAt: 1,
        daily, dimensions: [{ dimension: 'query' as const, key: 'growth', clicks: 30, impressions: 300, ctr: 0.1, position: 5 }],
    };
    const writes = (start: number) => sqlStatements.slice(start)
        .filter(sql => /^\s*(?:INSERT|UPDATE|DELETE)\b/i.test(sql)).length;
    let start = sqlStatements.length;
    expect(await inTx(tx => store.writeGscSnapshotInTx(tx, siteId, 1, snapshot))).toEqual({ ok: true });
    expect(writes(start)).toBeLessThan(10);
    const firstChange = await db.accountChange.findFirstOrThrow({ where: { accountId: owner.id },
        select: { cursor: true } });
    const firstKeySuffix = Buffer.from(`${property}:${daily[0]!.date}`).toString('hex');
    const original = await db.userKVStore.findFirstOrThrow({ where: { accountId: owner.id,
        key: { endsWith: firstKeySuffix } }, select: { id: true } });
    start = sqlStatements.length;
    expect(await inTx(tx => store.writeGscSnapshotInTx(tx, siteId, 1, { ...snapshot, syncedAt: 2 }))).toEqual({ ok: true });
    expect(writes(start)).toBe(0);
    expect(await db.accountChange.findFirstOrThrow({ where: { accountId: owner.id },
        select: { cursor: true } })).toEqual(firstChange);
    start = sqlStatements.length;
    expect(await inTx(tx => store.writeGscSnapshotInTx(tx, siteId, 1, { ...snapshot, syncedAt: 3,
        daily: [{ ...daily[0]!, clicks: 50 }, ...daily.slice(1)] }))).toEqual({ ok: true });
    expect(writes(start)).toBeLessThan(10);
    expect((await db.accountChange.findFirstOrThrow({ where: { accountId: owner.id },
        select: { cursor: true } })).cursor).toBeGreaterThan(firstChange.cursor);
    expect((await store.listSiteRows(siteId, 'gscDay', { take: 30 }))[0]?.value).toMatchObject({ clicks: 50 });
    expect(await db.userKVStore.findFirstOrThrow({ where: { accountId: owner.id,
        key: { endsWith: firstKeySuffix } }, select: { id: true } })).toEqual(original);
});

it('retains the earlier GSC observation when correcting a later window', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const store = createHostedGrowthStore(owner.id);
    const siteId = randomUUID();
    const property = 'sc-domain:example.com';
    const prior = { windowStart: '2026-10-11', windowEnd: '2026-11-07' };
    const current = { windowStart: '2026-11-08', windowEnd: '2026-12-05' };
    const query = (key: string, clicks: number) => ({ dimension: 'query' as const, key, clicks, impressions: 100,
        ctr: clicks / 100, position: 5 });
    const page = { ...query('https://example.com/', 3), dimension: 'page' as const };
    const write = (window: typeof prior, dimensions: readonly (ReturnType<typeof query> | typeof page)[]) =>
        inTx(tx => store.writeGscSnapshotInTx(tx, siteId, 1, { property, window, latestFinalDate: window.windowEnd, syncedAt: 1, daily: [], dimensions }));
    const elapsed = query('growth', 4);
    const observed = query('growth', 12);
    const dropped = query('obsolete', 8);
    await expect(store.createPlacement(siteId, { kind: 'cloud' })).resolves.toMatchObject({ ok: true, revision: 1 });
    await expect(write(prior, [elapsed, page])).resolves.toEqual({ ok: true });
    await expect(write(current, [observed, dropped])).resolves.toEqual({ ok: true });
    const corrected = query('growth', 13);
    await expect(write(current, [corrected])).resolves.toEqual({ ok: true });

    const history = await store.listPlacedSiteRows(siteId, 'gscDimension', { take: 10 });
    expect(history?.map(row => row.value)).toMatchObject([
        { ...elapsed, ...prior }, { ...corrected, ...current },
    ]);
    await expect(store.listPlacedSiteRows(siteId, 'gscDimension', {
        take: 10, idPrefix: growthGscDimensionRowPrefix(property, 'query', prior),
    })).resolves.toMatchObject([{ value: { ...elapsed, ...prior } }]);
    const empty = { windowStart: '2026-11-09', windowEnd: '2026-12-06' };
    await expect(write(empty, [])).resolves.toEqual({ ok: true });
    await expect(store.readSiteRow(siteId, 'site', growthGscSyncStateRowId(property)))
        .resolves.toMatchObject({ value: empty });
    await expect(store.listPlacedSiteRows(siteId, 'gscDimension', { take: 10 }))
        .resolves.toMatchObject([{ value: { ...corrected, ...current } }]);
});

it('carries forward an eligible legacy GSC query during the first dated observation', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const store = createHostedGrowthStore(owner.id);
    const siteId = randomUUID();
    const property = 'sc-domain:example.com';
    const prior = { windowStart: '2026-10-11', windowEnd: '2026-11-07' };
    const window = { windowStart: '2026-11-08', windowEnd: '2026-12-05' };
    const oldId = JSON.stringify([property, 'query', 'growth']);
    const observation = { property, dimension: 'query', key: 'growth', ...prior,
        clicks: 4, impressions: 32, ctr: 0.125, position: 11, syncedAt: 1 };
    await expect(store.createPlacement(siteId, { kind: 'cloud' })).resolves.toMatchObject({ ok: true, revision: 1 });
    await expect(store.writeSiteRows(siteId, 1, [
        { kind: 'site', id: growthGscSyncStateRowId(property), value: { property, latestFinalDate: prior.windowEnd, syncedAt: 1 } },
        { kind: 'gscDimension', id: oldId, value: observation },
    ])).resolves.toEqual({ ok: true });
    await expect(inTx(tx => store.writeGscSnapshotInTx(tx, siteId, 1, {
        property, window, latestFinalDate: window.windowEnd, syncedAt: 2, daily: [], dimensions: [],
    }))).resolves.toEqual({ ok: true });
    await expect(store.readSiteRow(siteId, 'gscDimension', oldId)).resolves.toBeNull();
    await expect(store.listPlacedSiteRows(siteId, 'gscDimension', {
        take: 10, idPrefix: growthGscDimensionRowPrefix(property, 'query', prior),
    })).resolves.toMatchObject([{ value: observation }]);
});

it('cuts over only after an idempotent import at the current placement revision', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const stranger = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const store = createHostedGrowthStore(owner.id);
    const siteId = randomUUID();
    const machine = { kind: 'machine', machineId: randomUUID() } as const;
    await db.machine.create({ data: { id: machine.machineId, accountId: owner.id, metadata: 'test' } });
    const cloud = { kind: 'cloud' } as const;
    expect(await store.createPlacement(siteId, machine)).toMatchObject({ ok: true, revision: 1 });
    expect(await store.beginMove(siteId, 0, cloud)).toMatchObject({ ok: false, error: 'placement_conflict' });
    expect(await store.beginMove(siteId, 1, cloud)).toMatchObject({ ok: true, revision: 2, placement: { kind: 'moving' } });
    expect(await store.finishMove(siteId, 2)).toMatchObject({ ok: false, error: 'import_required' });
    const history = [{ kind: 'site', id: siteId, value: { baseUrl: 'https://example.com' } }] as const;
    expect(await store.importCloudPage(siteId, 2, history)).toEqual({ ok: true });
    expect(await store.importCloudPage(siteId, 2, history)).toEqual({ ok: true });
    expect(await store.finishCloudImport(siteId, 2)).toEqual({ ok: true });
    expect(await store.finishCloudImport(siteId, 2)).toEqual({ ok: true });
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
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: 'test' } });
    await store.createPlacement(siteId, { kind: 'machine', machineId: machine.id });
    const first = { kind: 'gscDay', id: '2026-11-01', value: { clicks: 4 } } as const;
    const second = { kind: 'gscDay', id: '2026-11-02', value: { clicks: 6 } } as const;
    expect(await store.writeSiteRows(siteId, 1, [first])).toEqual({ ok: false, error: 'placement_conflict' });
    await store.beginMove(siteId, 1, { kind: 'cloud' });
    await store.importCloudPage(siteId, 2, [first]);
    await store.finishCloudImport(siteId, 2);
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
    const machine = { kind: 'machine', machineId: randomUUID() } as const;
    await db.machine.create({ data: { id: machine.machineId, accountId: owner.id, metadata: 'test' } });
    await store.createPlacement(siteId, cloud);
    const history = { kind: 'finding', id: 'audit-1', value: { code: 'missing_title' } } as const;
    await store.writeSiteRows(siteId, 1, [history]);

    const request = { siteId, revision: 1, destination: machine } as const;
    expect(await store.moveSitePlacement(request)).toMatchObject({ ok: true, revision: 2,
        placement: { kind: 'moving', from: cloud, to: machine, imported: false } });
    expect(await store.readPlacement(siteId)).toMatchObject({ revision: 2, placement: { kind: 'moving' } });
    expect(await store.moveSitePlacement({ ...request, revision: 0 })).toMatchObject({ error: 'placement_conflict' });
    expect(await store.writeSiteRows(siteId, 1, [history])).toMatchObject({ ok: false });
    expect(await store.listSiteRows(siteId, 'finding', { take: 10 })).toEqual([history]);
    const acknowledged = { ...request, transfer: { kind: 'machine', revision: 2 } } as const;
    const finished = await captureSqliteTransactionModes('UserKVStore', () => store.moveSitePlacement(acknowledged));
    expect(finished.result).toMatchObject({ ok: true, revision: 3, placement: machine });
    expect(finished.writeTransactions).toBe(1);
    expect(await store.moveSitePlacement(request)).toMatchObject({ ok: true, revision: 3, placement: machine });
    expect(await store.moveSitePlacement({ siteId, revision: 3, destination: cloud })).toMatchObject({
        ok: true, revision: 4, placement: { kind: 'moving' },
    });
    expect(await store.importCloudPage(siteId, 4, [history])).toEqual({ ok: true });
    expect(await store.finishCloudImport(siteId, 4)).toEqual({ ok: true });
    expect(await store.moveSitePlacement({ siteId, revision: 3, destination: cloud })).toMatchObject({
        ok: true, revision: 5, placement: cloud,
    });
    expect(await store.listSiteRows(siteId, 'finding', { take: 10 })).toEqual([history]);
});

it('retains Cloud history until Machine import is acknowledged, then erases only that site’s Cloud copy', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const store = createHostedGrowthStore(owner.id);
    const siteId = randomUUID();
    const otherSiteId = randomUUID();
    const machine = { kind: 'machine', machineId: randomUUID() } as const;
    await db.machine.create({ data: { id: machine.machineId, accountId: owner.id, metadata: 'test' } });
    const row = { kind: 'gscDay', id: '2026-12-01', value: { clicks: 4 } } as const;
    await store.createPlacement(siteId, { kind: 'cloud' });
    await store.createPlacement(otherSiteId, { kind: 'cloud' });
    expect(await store.writeSiteRows(siteId, 1, [row])).toEqual({ ok: true });
    expect(await store.writeSiteRows(otherSiteId, 1, [row])).toEqual({ ok: true });

    const request = { siteId, revision: 1, destination: machine } as const;
    expect(await store.moveSitePlacement(request)).toMatchObject({ ok: true, revision: 2,
        placement: { kind: 'moving', imported: false } });
    expect(await store.listSiteRows(siteId, 'gscDay', { take: 10 })).toEqual([row]);
    expect(await store.finishMove(siteId, 2)).toMatchObject({ error: 'import_required' });
    expect(await store.listSiteRows(siteId, 'gscDay', { take: 10 })).toEqual([row]);

    expect(await store.moveSitePlacement({ ...request, transfer: { kind: 'machine', revision: 2 } }))
        .toMatchObject({ ok: true, revision: 3, placement: machine });
    expect(await store.listSiteRows(siteId, 'gscDay', { take: 10 })).toEqual([]);
    expect(await store.listSiteRows(otherSiteId, 'gscDay', { take: 10 })).toEqual([row]);
    expect(await store.moveSitePlacement(request)).toMatchObject({ ok: true, revision: 3, placement: machine });
    expect(await store.listSiteRows(siteId, 'gscDay', { take: 10 })).toEqual([]);
});

it('imports a moved site in retryable pages before Cloud cutover', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const store = createHostedGrowthStore(owner.id);
    const siteId = randomUUID();
    await store.createPlacement(siteId, { kind: 'cloud' });
    await store.writeSiteRows(siteId, 1, [{ kind: 'finding', id: 'stale', value: { title: 'old Cloud copy' } }]);
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: 'test' } });
    await store.beginMove(siteId, 1, { kind: 'machine', machineId: machine.id });
    await store.moveSitePlacement({ siteId, revision: 1,
        destination: { kind: 'machine', machineId: machine.id },
        transfer: { kind: 'machine', revision: 2 } });

    const moving = await store.beginMove(siteId, 3, { kind: 'cloud' });
    expect(moving).toMatchObject({ ok: true, revision: 4, placement: { kind: 'moving', imported: false } });
    expect(await store.listSiteRows(siteId, 'finding', { take: 10 })).toEqual([]);
    const first = { kind: 'finding', id: 'first', value: { title: 'preserved' } } as const;
    const second = { kind: 'gscDay', id: '2026-12-01', value: { clicks: 6 } } as const;
    expect(await store.importCloudPage(siteId, 4, [first])).toEqual({ ok: true });
    expect(await store.importCloudPage(siteId, 4, [first])).toEqual({ ok: true });
    expect(await store.importCloudPage(siteId, 4, [second])).toEqual({ ok: true });
    expect(await store.finishMove(siteId, 4)).toMatchObject({ error: 'import_required' });
    expect(await store.finishCloudImport(siteId, 4)).toEqual({ ok: true });
    expect(await store.finishMove(siteId, 4)).toMatchObject({ ok: true, revision: 5, placement: { kind: 'cloud' } });
    expect(await store.listSiteRows(siteId, 'finding', { take: 10 })).toEqual([first]);
    expect(await store.listSiteRows(siteId, 'gscDay', { take: 10 })).toEqual([second]);
    expect(await store.importCloudPage(siteId, 4, [first])).toMatchObject({ error: 'placement_conflict' });
});

it.each(['queued', 'running'] as const)('keeps Cloud history in place while a hosted crawl is still %s', async state => {
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const store = createHostedGrowthStore(account.id);
    const siteId = randomUUID();
    await store.createPlacement(siteId, { kind: 'cloud' });
    const dueAt = new Date();
    const automation = await db.automation.create({ data: {
        accountId: account.id, name: 'Hosted crawl', templateCiphertext: 'sealed',
    } });
    const trigger = await db.automationTrigger.create({ data: {
        automationId: automation.id, kind: 'schedule', scheduleKind: 'once', revision: 1,
        nextRunAt: dueAt, scheduledAt: dueAt,
    } });
    const run = await db.automationRun.create({ data: {
        accountId: account.id, automationId: automation.id, triggerId: trigger.id,
        causeKind: 'trigger', causeTriggerKind: 'schedule', causeTriggerRevision: 1,
        causeOccurredAt: dueAt, causeScheduledFor: dueAt,
        occurrenceKey: randomBytes(32).toString('base64url'),
        cloudSiteId: siteId, cloudJobKind: 'seo_crawl', state,
        scheduledAt: dueAt, dueAt,
    } });

    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: 'test' } });
    expect(await store.beginMove(siteId, 1, { kind: 'machine', machineId: machine.id }))
        .toMatchObject({ ok: false, error: 'growth_site_busy' });
    expect(await store.readPlacement(siteId)).toMatchObject({ revision: 1, placement: { kind: 'cloud' } });

    await db.automationRun.update({ where: { id: run.id }, data: { state: 'succeeded' } });
    expect(await store.beginMove(siteId, 1, { kind: 'machine', machineId: machine.id }))
        .toMatchObject({ ok: true, revision: 2, placement: { kind: 'moving' } });
});

it.each([false, true])('withdraws replaced transferred Search Console observations (replacement has rows: %s)', async hasRows => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const siteId = randomUUID();
    const property = 'https://example.test/' + 'directory/'.repeat(15);
    const otherProperty = 'https://other.example.test/';
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: 'test' } });
    const store = createHostedGrowthStore(owner.id);
    await store.createPlacement(siteId, { kind: 'machine', machineId: machine.id });
    await expect(store.beginMove(siteId, 1, { kind: 'cloud' })).resolves.toMatchObject({ ok: true, revision: 2 });
    const current = { windowStart: '2026-10-11', windowEnd: '2026-11-07' };
    const next = { windowStart: '2026-11-08', windowEnd: '2026-12-05' };
    const prior = { windowStart: '2026-10-10', windowEnd: '2026-11-06' };
    const transferred = (property: string, window: typeof current, key: string, source = 'gsc', dimension = 'query') => ({
        kind: 'seoHistory' as const, id: seoHistoryRowId('search_dimensions', siteId, source, property,
            dimension, key, window.windowStart, window.windowEnd),
        value: { table: 'search_dimensions', row: { site_id: siteId, source, property, dimension,
            key, window_start: window.windowStart, window_end: window.windowEnd,
            synced_at: 100, clicks: 1, impressions: 10, ctr: 0.1, position: 11, incomplete: 0 } },
    });
    const kept = [transferred(property, prior, 'prior'), transferred(otherProperty, current, 'other'),
        transferred(property, current, 'different source', 'bing'),
        transferred(property, current, 'joint', 'gsc', 'query_page')];
    await expect(store.importCloudPage(siteId, 2, [...kept,
        transferred(property, current, 'superseded'), transferred('', current, 'legacy superseded'),
    ])).resolves.toEqual({ ok: true });
    await expect(store.finishCloudImport(siteId, 2)).resolves.toMatchObject({ ok: true });
    await expect(store.finishMove(siteId, 2)).resolves.toMatchObject({ ok: true, revision: 3 });
    for (const window of [current, next]) {
        await expect(inTx(tx => store.writeGscSnapshotInTx(tx, siteId, 3, {
            property, window, latestFinalDate: window.windowEnd, syncedAt: 200, daily: [],
            dimensions: window === next || hasRows ? [{ dimension: 'query', key: window === next ? 'superseded' : 'different term',
                clicks: 2, impressions: 10, ctr: 0.2, position: 4 }] : [],
        }))).resolves.toEqual({ ok: true });
    }
    const reopened = createHostedGrowthStore(owner.id);
    expect((await reopened.listSiteRows(siteId, 'seoHistory', { take: 10 })).map(row => row.id).sort())
        .toEqual(kept.map(row => row.id).sort());
});

it('resumes scheduled Search Console sync from the last final day moved from a Machine', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const siteId = randomUUID();
    const property = 'https://example.test/';
    const store = createHostedGrowthStore(owner.id);
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: 'test' } });
    await store.createPlacement(siteId, { kind: 'machine', machineId: machine.id });
    await expect(store.beginMove(siteId, 1, { kind: 'cloud' })).resolves.toMatchObject({ ok: true, revision: 2 });
    const day = (property: string, date: string) => ({
        kind: 'seoHistory' as const, id: seoHistoryRowId('search_daily', siteId, 'gsc', property, date),
        value: { table: 'search_daily', row: { site_id: siteId, source: 'gsc', property, date, synced_at: 100,
            clicks: 1, impressions: 10, ctr: 0.1, position: 11 } },
    });
    await expect(store.importCloudPage(siteId, 2, [
        day(property, '2026-10-10'), day(property, '2026-10-11'), day('https://other.example.test/', '2026-10-14'),
    ])).resolves.toEqual({ ok: true });
    await expect(store.finishCloudImport(siteId, 2)).resolves.toMatchObject({ ok: true });
    await expect(store.finishMove(siteId, 2)).resolves.toMatchObject({ ok: true });
    const signal = new AbortController().signal;
    await expect(store.readSiteRow(siteId, 'site', growthGscSyncStateRowId(property))).resolves.toBeNull();
    const basis = await readHostedGscSyncBasis({ listSiteRows: store.listSiteRows }, siteId, property, Date.now(), signal);
    expect(basis).toMatchObject({ latestFinalDate: '2026-10-11', coveredDeployPageStarts: [] });
    const dateRequests: string[] = [];
    const observation = await fetchHostedGscSync({ gscProperty: property, accessToken: 'fixture', signal, ...basis,
        http: { async request({ body, url }) {
            const request = JSON.parse(Buffer.from(body ?? '').toString());
            if (request.dimensions[0] === 'date') dateRequests.push(request.startDate);
            return { status: 200, finalUrl: url, headers: {}, body: Buffer.from(JSON.stringify({ rows: [] })) };
        } },
    });
    expect(dateRequests).toEqual(['2026-10-12']);
    expect(observation).toMatchObject({ latestFinalDate: '2026-10-11', queries: [], pages: [] });
});

it('backfills final page evidence when Home first sees a deploy after the daily sync', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const siteId = randomUUID();
    const property = 'https://example.test/';
    const pageUrl = property + 'guide';
    const store = createHostedGrowthStore(owner.id);
    await store.createPlacement(siteId, { kind: 'cloud' });
    const signal = new AbortController().signal;
    const now = new Date();
    const dayAt = (days: number) => new Date(+now + days * 86_400_000);
    const pacificDay = (at: Date) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Los_Angeles' }).format(at);
    const cutoff = pacificDay(dayAt(-3));
    const metrics = (impressions: number) => ({ clicks: 1, impressions, ctr: 1 / impressions, position: 5 });
    const first = dayAt(-16);
    const second = dayAt(-9);
    const firstDay = pacificDay(first);
    const secondDay = pacificDay(second);
    const beforeDay = pacificDay(dayAt(-23));
    const failedDay = pacificDay(dayAt(-30));
    const requested: string[] = [];
    const http: Parameters<typeof fetchHostedGscSync>[0]['http'] = { async request({ body, url }) {
        const { dimensions: [dimension], startDate, endDate } = JSON.parse(Buffer.from(body ?? '').toString());
        const dates = Array.from({ length: 28 }, (_, index) => pacificDay(dayAt(index - 30)))
            .filter(date => date !== pacificDay(dayAt(-18)));
        if (dimension === 'page' && Date.parse(endDate) - Date.parse(startDate) === 6 * 86_400_000) {
            requested.push(startDate);
            if (startDate === failedDay) return { status: 503, finalUrl: url, headers: {}, body: Buffer.from('{}') };
        }
        const rows = dimension === 'date'
            ? dates.filter(date => date >= startDate && date <= endDate).map(date => ({ keys: [date], ...metrics(100) }))
            : dimension === 'page' && (startDate === beforeDay || startDate === firstDay)
                ? [{ keys: [pageUrl], ...metrics(startDate === beforeDay ? 100 : 40) }] : [];
        return { status: 200, finalUrl: url, headers: {}, body: Buffer.from(JSON.stringify({ rows })) };
    } };
    const sync = async () => {
        const basis = await readHostedGscSyncBasis({ listSiteRows: store.listSiteRows }, siteId, property, +now, signal);
        const snapshot = await fetchHostedGscSync({ gscProperty: property, accessToken: 'fixture', http, signal, ...basis });
        const { windowStart, windowEnd, deployPages, daily } = snapshot;
        expect(snapshot.latestFinalDate).toBe(cutoff);
        await expect(inTx(tx => store.writeGscSnapshotInTx(tx, siteId, 1, {
            property, window: { windowStart, windowEnd }, latestFinalDate: snapshot.latestFinalDate, syncedAt: Date.now(),
            daily: daily.map(({ keys, ...row }) => ({ date: keys[0]!, ...row })), dimensions: [],
            eligibleDeployPageStarts: basis.eligibleDeployPageStarts,
            deployPages: deployPages?.map(({ windowStart, windowEnd, pages }) => ({
                window: { windowStart, windowEnd }, pages: pages.map(({ keys, ...row }) => ({ key: keys[0]!, ...row })),
            })),
        }))).resolves.toEqual({ ok: true });
    };
    await sync();
    expect(requested).toEqual([]);
    const crawl = (id: string, observedAt: Date) => ({
        kind: 'crawl' as const, id, value: {
            header: { trigger: 'manual', environmentId: null, deploymentId: id, receiptRevision: null,
                servingUrl: property, startedAt: +now, deploymentObservedAt: +observedAt, finishedAt: +now, commitSha: null },
            summary: { state: 'succeeded', truncated: false, pagesTotal: 0 },
        },
    });
    await expect(store.writeSiteRows(siteId, 1, [
        crawl('late', first), crawl('overlapping-empty', second), crawl('overlapping-failed', dayAt(-23)),
        crawl('expired', dayAt(-29)), crawl('not-final', dayAt(-4)),
    ])).resolves.toEqual({ ok: true });
    await sync();
    expect(requested.toSorted()).toEqual([failedDay, beforeDay, firstDay, secondDay]);
    requested.length = 0;
    await sync();
    expect(requested).toEqual([failedDay]);
    for (const client of [store, createHostedGrowthStore(owner.id)]) {
        const read = await readCloudDeploySearchEvidence({ listSiteRows: client.listSiteRows },
            { id: siteId, gscProperty: property, bingProperty: null }, signal);
        const evidence = await read(+first, [pageUrl]);
        expect(evidence).toMatchObject({ status: 'comparable', pages: new Map([[pageUrl, {
            pre: metrics(100), post: metrics(40),
        }]]) });
    }
});

it('keeps empty Search Console deploy periods scoped to a property and only while eligible', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const siteId = randomUUID();
    const property = 'https://example.test/';
    const otherProperty = 'https://example.test/guide/';
    const store = createHostedGrowthStore(owner.id);
    await store.createPlacement(siteId, { kind: 'cloud' });
    const now = Date.parse('2026-11-28T20:00:00Z');
    await expect(store.writeSiteRows(siteId, 1, [{ kind: 'crawl', id: 'deploy', value: {
        header: { trigger: 'manual', deploymentId: 'deploy', servingUrl: property, startedAt: now,
            deploymentObservedAt: Date.parse('2026-11-15T20:00:00Z'), finishedAt: now },
        summary: { state: 'succeeded', truncated: false, pagesTotal: 0 },
    } }])).resolves.toEqual({ ok: true });

    const signal = new AbortController().signal;
    const basisFor = (property: string, at = now) =>
        readHostedGscSyncBasis({ listSiteRows: store.listSiteRows }, siteId, property, at, signal);
    const window = { windowStart: '2026-11-01', windowEnd: '2026-11-28' };
    const before = { windowStart: '2026-11-08', windowEnd: '2026-11-14' };
    const after = { windowStart: '2026-11-15', windowEnd: '2026-11-21' };
    const starts = [before.windowStart, after.windowStart];
    const { eligibleDeployPageStarts } = await basisFor(property);
    const snapshot = { property, window, latestFinalDate: window.windowEnd, syncedAt: 1,
        daily: [], dimensions: [], queryPages: [], eligibleDeployPageStarts };
    const write = (value: Parameters<typeof store.writeGscSnapshotInTx>[3]) =>
        expect(inTx(tx => store.writeGscSnapshotInTx(tx, siteId, 1, value))).resolves.toEqual({ ok: true });
    const readState = (property: string) => store.readSiteRow(siteId, 'site', growthGscSyncStateRowId(property));
    await write(snapshot);
    await write({ ...snapshot, property: otherProperty });
    const emptyPeriods = [before, after].map(window => ({ window, pages: [] }));
    await write({ ...snapshot, syncedAt: 2, deployPages: emptyPeriods });
    await expect(readState(property)).resolves.toMatchObject({
        value: { syncedAt: 2, queryPageWindow: window, emptyDeployPageStarts: starts },
    });
    await expect(basisFor(property)).resolves.toMatchObject({ coveredDeployPageStarts: starts });
    await expect(basisFor(otherProperty)).resolves.toMatchObject({ coveredDeployPageStarts: [] });

    const statementStart = sqlStatements.length;
    await write({ ...snapshot, syncedAt: 3 });
    expect(sqlStatements.slice(statementStart).filter(sql => /^\s*(?:INSERT|UPDATE|DELETE)\b/i.test(sql))).toEqual([]);
    await expect(readState(property)).resolves.toMatchObject({ value: { syncedAt: 2, emptyDeployPageStarts: starts } });

    await write({ ...snapshot, syncedAt: 4, deployPages: [{ window: before,
        pages: [{ key: property + 'guide', clicks: 1, impressions: 10, ctr: 0.1, position: 5 }],
    }] });
    await expect(readState(property)).resolves.toMatchObject({ value: { emptyDeployPageStarts: [after.windowStart] } });
    await expect(basisFor(property)).resolves.toMatchObject({ coveredDeployPageStarts: starts });

    const expiredBasis = await basisFor(property, Date.parse('2026-12-14T20:00:00Z'));
    expect(expiredBasis.deployDays).toEqual([]);
    await write({ ...snapshot, syncedAt: 5, eligibleDeployPageStarts: expiredBasis.eligibleDeployPageStarts });
    expect((await readState(property))?.value).toEqual({
        property, ...window, latestFinalDate: window.windowEnd, syncedAt: 5, queryPageWindow: window,
    });
});
