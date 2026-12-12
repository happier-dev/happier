import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import fastify, { type InjectOptions } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';

import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { db } from '@/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createHostedGrowthStore } from './growthStore';
import { registerCloudScheduledSocialPostRoutes } from './cloudScheduledSocialPostRoutes';
import { claimNextCloudAutomationRun } from '@/app/automations/automationCloudClaimService';

let harness: LightSqliteHarness;
beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-cloud-social-route-',
    initAuth: true, initEncrypt: true }); }, 120_000);
afterAll(async () => { await harness?.close(); });

it('requires authenticated disclosure, returns only requester rows, and maps CAS conflicts', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'e2ee' } });
    const stranger = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'e2ee' } });
    const siteId = randomUUID();
    const postId = randomUUID();
    await createHostedGrowthStore(owner.id).createPlacement(siteId, { kind: 'cloud' });
    const value = { id: postId, siteId, account: { service: { pluginId: 'happier.social', localId: 'x' },
        accountId: 'sender' }, parts: [{ text: 'Secret post' }], scheduledAt: Date.now() + 60_000,
        automationId: null, outcome: null, cloudCredential: { resourceId: 'secret-1', revision: 1 } };
    const app = fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
    enableSchemaValidation(app);
    enableAuthentication(app);
    enableErrorHandlers(app);
    registerCloudScheduledSocialPostRoutes(app);
    await app.ready();
    try {
        const ownerToken = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
        const strangerToken = await createAccountTokenForTests(stranger.id, { kind: 'account', authority: 'present_user' });
        const auth = (token: string) => ({ authorization: `Bearer ${token}` });
        const base = '/v1/growth/social/scheduled-posts';
        expect((await app.inject({ method: 'POST', url: base, payload: { value, serverReadableApproved: true } })).statusCode).toBe(401);
        expect((await app.inject({ method: 'POST', url: base, headers: auth(ownerToken), payload: { value } })).statusCode).toBe(400);
        const created = await app.inject({ method: 'POST', url: base, headers: auth(ownerToken),
            payload: { value, serverReadableApproved: true } });
        expect(created.statusCode).toBe(201);
        expect(created.json()).toMatchObject({ value, revision: 1 });
        expect((await app.inject({ method: 'GET', url: `${base}/${postId}`, headers: auth(strangerToken) })).statusCode).toBe(404);
        expect((await app.inject({ method: 'GET', url: `${base}/${postId}`, headers: auth(ownerToken) })).json())
            .toMatchObject({ value, revision: 1 });
        expect((await app.inject({ method: 'GET', url: `${base}?take=10`, headers: auth(ownerToken) })).json())
            .toMatchObject({ rows: [{ value, revision: 1 }] });
        const changed = { ...value, automationId: 'automation-1' };
        expect((await app.inject({ method: 'PUT', url: `${base}/${postId}`, headers: auth(ownerToken),
            payload: { value: changed, expectedRevision: 1 } })).json()).toMatchObject({ value: changed, revision: 2 });
        const conflict = await app.inject({ method: 'PUT', url: `${base}/${postId}`, headers: auth(ownerToken),
            payload: { value: changed, expectedRevision: 1 } });
        expect(conflict.statusCode).toBe(409);
        expect(conflict.json()).toEqual({ error: 'plugin_collection_conflict' });
        const staleDelete = await app.inject({ method: 'DELETE', url: `${base}/${postId}`, headers: auth(ownerToken),
            payload: { expectedRevision: 1 } });
        expect(staleDelete.statusCode).toBe(409);
        expect(staleDelete.json()).toEqual({ error: 'plugin_collection_conflict' });
        expect((await app.inject({ method: 'DELETE', url: `${base}/${postId}`, headers: auth(ownerToken),
            payload: { expectedRevision: 2 } })).json()).toEqual({ ok: true });
        expect((await app.inject({ method: 'GET', url: `${base}/${postId}`, headers: auth(ownerToken) })).statusCode).toBe(404);
    } finally { await app.close(); }
});

it('keeps active Cloud Social receipts worker-owned while allowing terminal manual reconciliation', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const siteId = randomUUID();
    const postId = randomUUID();
    const scheduledAt = Date.now() - 1_000;
    const store = createHostedGrowthStore(owner.id);
    await store.createPlacement(siteId, { kind: 'cloud' });
    const value = { id: postId, siteId, account: { service: { pluginId: 'happier.social', localId: 'x' },
        accountId: 'sender' }, parts: [{ text: 'Original' }], scheduledAt,
        automationId: null, outcome: null, cloudCredential: { resourceId: 'secret-1', revision: 1 } };
    const app = fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
    enableSchemaValidation(app);
    enableAuthentication(app);
    enableErrorHandlers(app);
    registerCloudScheduledSocialPostRoutes(app);
    await app.ready();
    try {
        const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${token}` };
        const base = '/v1/growth/social/scheduled-posts';
        const post = (body: InjectOptions["payload"]) => app.inject({ method: 'POST', url: base, headers, payload: body });
        const put = (body: InjectOptions["payload"]) => app.inject({ method: 'PUT', url: `${base}/${postId}`, headers, payload: body });
        const forgedCreate = await post({ value: { ...value, outcome: { status: 'published', posts: [] } }, serverReadableApproved: true });
        expect(forgedCreate.statusCode).toBe(409);
        expect((await post({ value, serverReadableApproved: true })).statusCode).toBe(201);
        const automation = await db.automation.create({ data: {
            accountId: owner.id, name: 'Scheduled Social post', templateCiphertext: 'sealed',
        } });
        const linked = { ...value, automationId: automation.id };
        expect((await put({ value: linked, expectedRevision: 1 })).statusCode).toBe(200);
        const earlyReceipt = await put({ value: { ...linked, outcome: { status: 'published', posts: [] } },
            expectedRevision: 2 });
        expect(earlyReceipt.statusCode).toBe(409);
        expect(earlyReceipt.json()).toEqual({ error: 'scheduled_post_outcome_forbidden' });
        const dueAt = new Date(scheduledAt);
        const trigger = await db.automationTrigger.create({ data: {
            automationId: automation.id, kind: 'schedule', scheduleKind: 'once', revision: 1,
            nextRunAt: dueAt, scheduledAt: dueAt,
        } });
        const run = await db.automationRun.create({ data: {
            accountId: owner.id, automationId: automation.id, state: 'running', attempt: 1, revision: 1,
            triggerId: trigger.id, causeKind: 'trigger', causeTriggerKind: 'schedule', causeTriggerRevision: 1,
            causeOccurredAt: dueAt, causeScheduledFor: dueAt, occurrenceKey: randomBytes(32).toString('base64url'),
            scheduledAt: dueAt, dueAt, claimedAt: dueAt, startedAt: dueAt,
            leaseExpiresAt: new Date(Date.now() + 60_000), cloudSiteId: siteId,
            cloudJobKind: 'social_publish', cloudScheduledPostId: postId,
        } });
        const forged = await put({ value: { ...linked, outcome: { status: 'published', posts: [] } }, expectedRevision: 2 });
        expect(forged.statusCode).toBe(409);
        expect(forged.json()).toEqual({ error: 'scheduled_post_active' });
        const edited = await put({ value: { ...linked, parts: [{ text: 'Changed during publish' }] }, expectedRevision: 2 });
        expect(edited.statusCode).toBe(409);
        expect(edited.json()).toEqual({ error: 'scheduled_post_active' });
        const deleted = await app.inject({ method: 'DELETE', url: `${base}/${postId}`, headers,
            payload: { expectedRevision: 2 } });
        expect(deleted.statusCode).toBe(409);
        expect(deleted.json()).toEqual({ error: 'scheduled_post_active' });
        expect(await store.readScheduledSocialPost(postId)).toMatchObject({ value: linked, revision: 2 });
        expect(await store.putScheduledSocialPost({ ...linked, outcome: { status: 'outcome_unknown',
            code: 'publish_in_progress' } }, 2)).toMatchObject({ ok: true, revision: 3 });
        await db.automationRun.update({ where: { id: run.id }, data: { leaseExpiresAt: new Date(Date.now() - 1) } });
        expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
        expect((await db.automationRun.findUniqueOrThrow({ where: { id: run.id } })).state).toBe('outcome_uncertain');
        const reconciled = await put({ value: { ...linked, outcome: { status: 'failed', code: 'verified_unsent',
            posts: [], failedIndex: 0 } }, expectedRevision: 3 });
        expect(reconciled.statusCode).toBe(200);
        expect(reconciled.json()).toMatchObject({ revision: 4, value: { outcome: { code: 'verified_unsent' } } });

        const cancelId = randomUUID();
        const cancellable = { ...value, id: cancelId };
        expect((await post({ value: cancellable, serverReadableApproved: true })).statusCode).toBe(201);
        const cancelAutomation = await db.automation.create({ data: {
            accountId: owner.id, name: 'Another scheduled post', templateCiphertext: 'sealed',
        } });
        const cancelLinked = { ...cancellable, automationId: cancelAutomation.id };
        const cancelUrl = `${base}/${cancelId}`;
        const cancelPut = (body: InjectOptions["payload"]) => app.inject({ method: 'PUT', url: cancelUrl, headers, payload: body });
        expect((await cancelPut({ value: cancelLinked, expectedRevision: 1 })).statusCode).toBe(200);
        const cancelled = { ...cancelLinked, outcome: { status: 'cancelled' } };
        const premature = await cancelPut({ value: cancelled, expectedRevision: 2 });
        expect(premature.statusCode).toBe(409);
        expect(premature.json()).toEqual({ error: 'scheduled_post_outcome_forbidden' });
        await db.automation.update({ where: { id: cancelAutomation.id }, data: { enabled: false } });
        const settledCancellation = await cancelPut({ value: cancelled, expectedRevision: 2 });
        expect(settledCancellation.statusCode, settledCancellation.body).toBe(200);

        const editId = randomUUID();
        const editable = { ...value, id: editId };
        expect((await post({ value: editable, serverReadableApproved: true })).statusCode).toBe(201);
        expect(await store.putScheduledSocialPost({ ...editable, outcome: { status: 'failed',
            code: 'media_file_missing' } }, 1)).toMatchObject({ ok: true, revision: 2 });
        const corrected = { ...editable, parts: [{ text: 'Corrected media' }] };
        const editedAfterFailure = await app.inject({ method: 'PUT', url: `${base}/${editId}`, headers,
            payload: { value: corrected, expectedRevision: 2 } });
        expect(editedAfterFailure.statusCode, editedAfterFailure.body).toBe(200);
    } finally { await app.close(); }
});
