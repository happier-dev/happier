import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createHostedGrowthStore } from './growthStore';

let harness: LightSqliteHarness;
beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-cloud-social-post-',
    initEncrypt: true }); }, 120_000);
afterAll(async () => { await harness?.close(); });

it('cannot reactivate a failed Cloud post after its site moves to a Machine', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const store = createHostedGrowthStore(owner.id);
    const siteId = randomUUID();
    const value = { id: randomUUID(), siteId,
        account: { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'sender' },
        parts: [{ text: 'Scheduled post' }], scheduledAt: Date.now() + 60_000,
        automationId: null, outcome: null, cloudCredential: { resourceId: 'fixture-secret', revision: 1 },
    };
    expect(await store.createPlacement(siteId, { kind: 'cloud' })).toMatchObject({ ok: true });
    expect(await store.createScheduledSocialPost(value)).toMatchObject({ ok: true, revision: 1 });
    const failed = { ...value, outcome: { status: 'failed', code: 'media_file_missing' } };
    expect(await store.putScheduledSocialPost(failed, 1)).toMatchObject({ ok: true, revision: 2 });
    expect(await store.putAuthoringScheduledSocialPost(value, 2)).toMatchObject({ ok: true, revision: 3 });
    expect(await store.putScheduledSocialPost(failed, 3)).toMatchObject({ ok: true, revision: 4 });

    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: 'test' } });
    const request = { siteId, revision: 1, destination: { kind: 'machine', machineId: machine.id } } as const;
    expect(await store.moveSitePlacement(request)).toMatchObject({ ok: true, revision: 2,
        placement: { kind: 'moving' } });
    expect(await store.moveSitePlacement({ ...request, transfer: { kind: 'machine', revision: 2 } }))
        .toMatchObject({ ok: true, revision: 3, placement: request.destination });
    expect(await store.putAuthoringScheduledSocialPost(value, 4))
        .toEqual({ ok: false, error: 'placement_conflict' });
    expect(await store.readScheduledSocialPost(value.id)).toMatchObject({ value: failed, revision: 4 });
});

it('schedules a Cloud post after a move to a Machine stopped halfway', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const store = createHostedGrowthStore(owner.id);
    const siteId = randomUUID();
    const value = { id: randomUUID(), siteId,
        account: { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'sender' },
        parts: [{ text: 'Scheduled post' }], scheduledAt: Date.now() + 60_000,
        automationId: null, outcome: null, cloudCredential: { resourceId: 'fixture-secret', revision: 1 },
    };
    const failed = { ...value, outcome: { status: 'failed', code: 'media_file_missing' } };
    expect(await store.createPlacement(siteId, { kind: 'cloud' })).toMatchObject({ ok: true });
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: 'test' } });
    const move = (revision: number) => ({ siteId, revision, destination: { kind: 'machine', machineId: machine.id } }) as const;

    expect(await store.moveSitePlacement(move(1))).toMatchObject({ ok: true, placement: { kind: 'moving' } });
    expect(await store.createScheduledSocialPost(value)).toMatchObject({ ok: true, revision: 1 });
    expect(await store.readPlacement(siteId)).toMatchObject({ revision: 3, placement: { kind: 'cloud' } });
    expect(await store.moveSitePlacement({ ...move(1), transfer: { kind: 'machine', revision: 2 } }))
        .toEqual({ ok: false, error: 'placement_conflict' });

    expect(await store.putScheduledSocialPost(failed, 1)).toMatchObject({ ok: true, revision: 2 });
    expect(await store.moveSitePlacement(move(3))).toMatchObject({ ok: true, placement: { kind: 'moving' } });
    expect(await store.putAuthoringScheduledSocialPost(value, 2)).toMatchObject({ ok: true, revision: 3 });
    expect(await store.readPlacement(siteId)).toMatchObject({ revision: 5, placement: { kind: 'cloud' } });
    expect(await store.moveSitePlacement({ ...move(3), transfer: { kind: 'machine', revision: 4 } }))
        .toEqual({ ok: false, error: 'placement_conflict' });
    expect((await store.listScheduledSocialPosts({ take: 10 })).rows).toEqual([{ value, revision: 3 }]);
});

it('keeps one sealed Account row with immutable site and Team scope and CAS receipts', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'e2ee' } });
    const stranger = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'e2ee' } });
    const siteId = randomUUID();
    const postId = randomUUID();
    const store = createHostedGrowthStore(owner.id);
    const other = createHostedGrowthStore(stranger.id);
    const value = {
        id: postId, siteId, account: { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'sender' },
        parts: [{ text: 'Private scheduled text' }], scheduledAt: Date.now() + 60_000,
        automationId: null, outcome: null, cloudCredential: { resourceId: 'secret-1', revision: 1 },
    };
    expect(await store.createScheduledSocialPost(value)).toEqual({ ok: false, error: 'placement_conflict' });
    await store.createPlacement(siteId, { kind: 'cloud' });
    expect(await store.createScheduledSocialPost(value)).toMatchObject({ ok: true, revision: 1 });
    const team = await db.team.create({ data: { name: 'Cloud Social Team' } });
    const teamPost = { ...value, id: randomUUID(), teamId: team.id };
    expect(await store.createScheduledSocialPost(teamPost)).toEqual({ ok: false, error: 'team_forbidden' });
    await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'member' } });
    expect(await store.createScheduledSocialPost(teamPost)).toMatchObject({ ok: true, revision: 1 });
    expect(await store.readScheduledSocialPost(teamPost.id, { siteId, teamId: null })).toBeNull();
    expect(await store.readScheduledSocialPost(teamPost.id, { siteId, teamId: team.id })).toMatchObject({ value: teamPost });
    expect(await store.createScheduledSocialPost(value)).toEqual({ ok: false, error: 'plugin_collection_conflict' });
    expect(await store.readScheduledSocialPost(postId)).toMatchObject({ value, revision: 1 });
    expect(await other.readScheduledSocialPost(postId)).toBeNull();
    expect(await store.readScheduledSocialPost(postId, { siteId: randomUUID(), teamId: null })).toBeNull();
    expect(await store.readScheduledSocialPost(postId, { siteId, teamId: null })).toMatchObject({ value });
    expect((await store.listScheduledSocialPosts({ take: 10 })).rows).toEqual(expect.arrayContaining([
        { value, revision: 1 }, { value: teamPost, revision: 1 },
    ]));
    const raw = await db.userKVStore.findFirst({ where: { accountId: owner.id, key: { contains: 'scheduled-social' } } });
    expect(raw?.value && new TextDecoder().decode(raw.value)).not.toContain('Private scheduled text');
    expect(await store.putScheduledSocialPost({ ...value, siteId: randomUUID() }, 1))
        .toEqual({ ok: false, error: 'scheduled_occurrence_mismatch' });
    expect(await store.putScheduledSocialPost({ ...value, teamId: team.id }, 1))
        .toEqual({ ok: false, error: 'scheduled_occurrence_mismatch' });
    expect(await store.putScheduledSocialPost({ ...value, account: { ...value.account, accountId: 'other-sender' } }, 1))
        .toEqual({ ok: false, error: 'scheduled_occurrence_mismatch' });
    const { cloudCredential: _omitted, ...withoutCredential } = value;
    expect(await store.putScheduledSocialPost(withoutCredential, 1))
        .toEqual({ ok: false, error: 'scheduled_occurrence_mismatch' });
    expect(await store.putScheduledSocialPost({ ...value, automationId: 'automation-1' }, 1))
        .toMatchObject({ ok: true, revision: 2 });
    expect(await store.putScheduledSocialPost({ ...value, automationId: 'automation-2' }, 1))
        .toEqual({ ok: false, error: 'plugin_collection_conflict' });
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: owner.id, metadata: 'test' } });
    expect(await store.moveSitePlacement({ siteId, revision: 1,
        destination: { kind: 'machine', machineId: machine.id } }))
        .toEqual({ ok: false, error: 'scheduled_posts_pending' });
    const settled = { ...value, automationId: 'automation-1',
        outcome: { status: 'failed', code: 'verified_unsent', posts: [], failedIndex: 0 } };
    expect(await store.putScheduledSocialPost(settled, 2)).toMatchObject({ ok: true, revision: 3 });
    expect(await store.putScheduledSocialPost({ ...teamPost, outcome: settled.outcome }, 1))
        .toMatchObject({ ok: true, revision: 2 });
    expect(await store.moveSitePlacement({ siteId, revision: 1,
        destination: { kind: 'machine', machineId: machine.id } })).toMatchObject({ ok: true,
            placement: { kind: 'moving' } });
    expect(await store.moveSitePlacement({ siteId, revision: 1,
        destination: { kind: 'machine', machineId: machine.id },
        transfer: { kind: 'machine', revision: 2 } })).toMatchObject({ ok: true,
            placement: { kind: 'machine' } });
    expect(await store.readScheduledSocialPost(postId)).toMatchObject({ revision: 3, value: settled });
    expect(await store.deleteScheduledSocialPost(postId, 2)).toEqual({ ok: false, error: 'plugin_collection_conflict' });
    expect(await store.deleteScheduledSocialPost(postId, 3)).toEqual({ ok: true });
    expect(await store.readScheduledSocialPost(postId)).toBeNull();
});
