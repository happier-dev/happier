import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import fastify, { type InjectOptions } from 'fastify';
import { encodePlainMachineStoredContent, HAPPIER_CLOUD_PLANS_CONFIG_V1, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { decodeBase64 } from 'privacy-kit';
import {
    EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
    ExternalActionExecutionAuthorizationV1Schema, bindExternalActionExecutionAuthorizationHttpPathV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import { encodeExternalActionResolvedTargetV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { buildPluginDomainAccountChangeEntityId } from '@happier-dev/protocol/changes/pluginDomain';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { SOCIAL_SCHEDULED_POST_ACTION_V1 } from '@happier-dev/protocol/growth/actionIdsSocialPostsV1';
import {
    SOCIAL_SCHEDULED_POST_BODY_PATH_V1, SOCIAL_SCHEDULED_POST_METADATA_TRANSPORT_V1,
} from '@happier-dev/protocol/growth/socialScheduledPostActionsV1';
import { PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 } from '@happier-dev/protocol/plugins/data/collectionLimitsV1';

import { registerExternalActionRoutes } from '@/app/api/routes/actions/registerExternalActionRoutes';
import { registerRemoteMcpRoutes } from '@/app/api/routes/mcp/registerRemoteMcpRoutes';
import { readRemoteMcpTestResponse, remoteMcpTestRequest } from '@/app/api/routes/mcp/remoteMcpTestWire';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { prepareCurrentE2eeAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { createHostedGrowthStore } from './growthStore';
import { registerCloudScheduledSocialPostRoutes } from './cloudScheduledSocialPostRoutes';
import { claimNextCloudAutomationRun } from '@/app/automations/automationCloudClaimService';

let harness: LightSqliteHarness;
beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-cloud-social-route-',
    initAuth: true, initEncrypt: true }); }, 120_000);
afterAll(async () => { await harness?.close(); });

it('serves signed terminal Social metadata without returning the draft or another Account’s row', async () => {
    const owner = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain', plan: 'pro', planSource: 'manual' } });
    const stranger = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
    const siteId = randomUUID();
    const [postId, secondPostId] = [randomUUID(), randomUUID()].sort();
    const store = createHostedGrowthStore(owner.id);

    const app = fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
    enableSchemaValidation(app);
    enableAuthentication(app);
    enableErrorHandlers(app);
    const dispatch = vi.fn(async () => ({ kind: 'placement_error', code: 'target_unavailable' } as const));
    registerExternalActionRoutes(app, { dispatch });
    registerCloudScheduledSocialPostRoutes(app);
    harness.resetEnv({ HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) });
    try {
        await store.createPlacement(siteId, { kind: 'cloud' });
        const ownerToken = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
        for (const id of [postId, secondPostId]) {
            const created = await app.inject({ method: 'POST', url: '/v1/growth/social/scheduled-posts',
                headers: { authorization: `Bearer ${ownerToken}` }, payload: { serverReadableApproved: true, value: {
                    id, siteId,
                    account: { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'sender' },
                    parts: [{ text: 'Private draft' }], scheduledAt: Date.now() + 60_000, automationId: null, outcome: null,
                    cloudCredential: { resourceId: 'secret-1', revision: 1 },
                } } });
            expect(created.statusCode, created.body).toBe(201);
        }
        const ownerBody = await app.inject({ method: 'GET', url: `/v1/growth/social/scheduled-posts/${postId}`,
            headers: { authorization: `Bearer ${ownerToken}` } });
        expect(ownerBody.statusCode).toBe(200);
        expect(ownerBody.json()).toMatchObject({ value: { id: postId, parts: [{ text: 'Private draft' }] }, revision: 1 });
        type ReadActionId = typeof SOCIAL_SCHEDULED_POST_ACTION_V1.list | typeof SOCIAL_SCHEDULED_POST_ACTION_V1.get;
        type ReadInput = Record<string, string | number>;
        async function requester(accountId: string) {
            const keys = installationKeyPairFixture();
            const installationId = randomUUID();
            const machine = await db.machine.create({ data: { id: randomUUID(), accountId, installationId,
                installationMlDsa65PublicKey: new Uint8Array(keys.publicKey), metadataVersion: 1,
                metadata: encodePlainMachineStoredContent({ host: 'qa', platform: 'linux', happyCliVersion: 'test',
                    homeDir: '/home/qa', happyHomeDir: '/home/qa/.happier' }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            } });
            const credential = await createAccountTokenForTests(accountId, { kind: 'terminal', authority: 'account_automation' });
            return {
                invoke: (actionId: ReadActionId, input: ReadInput) => app.inject({
                    method: 'POST', url: `/v1/actions/${actionId}`, headers: { authorization: `Bearer ${credential}` },
                    payload: { v: 1, requestId: randomUUID(), input },
                }),
                signedRead: async (effectActionId: ReadActionId, input: ReadInput, path: string) => {
                    const method = 'GET';
                    const requestId = randomUUID();
                    const minted = await app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(effectActionId),
                        headers: { authorization: `Bearer ${credential}` }, payload: { v: 1, machineId: machine.id,
                            envelope: { v: 1, requestId, target: { kind: 'machine', machineId: machine.id }, input } } });
                    expect(minted.statusCode).toBe(200);
                    const { token, binding } = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
                    return app.inject({ method, url: path, headers: {
                        [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
                        [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: token,
                        [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(binding.target),
                        [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: token,
                            effectActionId, target: binding.target, requestId, installationId, method, path, privateKey: keys.secretKey }),
                    } });
                },
            };
        }
        const { list, get } = SOCIAL_SCHEDULED_POST_ACTION_V1;
        const ownerRead = await requester(owner.id);
        const strangerRead = await requester(stranger.id);
        const metadata = '/v1/growth/social/scheduled-post-metadata';
        expect((await ownerRead.signedRead(list, {}, metadata)).json()).toEqual({ count: 2 });
        expect((await ownerRead.signedRead(list, { take: 1 }, `${metadata}?take=1`)).json())
            .toEqual({ count: 1, nextAfterId: postId });
        expect((await ownerRead.signedRead(list, { take: 1, afterId: postId }, `${metadata}?take=1&afterId=${postId}`)).json())
            .toEqual({ count: 1, nextAfterId: secondPostId });
        expect((await ownerRead.signedRead(list, { take: 1, afterId: secondPostId }, `${metadata}?take=1&afterId=${secondPostId}`)).json())
            .toEqual({ count: 0 });
        expect((await strangerRead.signedRead(list, {}, metadata)).json()).toEqual({ count: 0 });
        expect((await ownerRead.signedRead(get, { scheduledPostId: postId }, `${metadata}/${postId}`)).json())
            .toEqual({ found: true, revision: 1 });
        expect((await strangerRead.signedRead(get, { scheduledPostId: postId }, `${metadata}/${postId}`)).json()).toEqual({ found: false });

        const reads: { operation: string; selected: string[] }[] = [];
        const stopObserving = observeSqliteRequests({ before(request) {
            if (request.model !== 'UserKVStore') return;
            const { select } = request.args as { select?: object };
            reads.push({ operation: request.action, selected: Object.keys(select ?? {}) });
        } });
        try {
            const take = PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1;
            const oversizedTake = take + 1;
            const headers = { authorization: `Bearer ${ownerToken}` };
            const bodyList = (limit: number) => app.inject({
                method: 'GET', url: `${SOCIAL_SCHEDULED_POST_BODY_PATH_V1}?take=${limit}`, headers,
            });
            const metadataList = (limit: number) => app.inject({
                method: 'GET', url: `${metadata}?take=${limit}`, headers,
            });
            const oversizedBody = await bodyList(oversizedTake);
            const oversizedMetadata = await metadataList(oversizedTake);
            const oversizedAction = await ownerRead.invoke(list, { take: oversizedTake });
            expect.soft(reads).toHaveLength(0);
            for (const response of [oversizedBody, oversizedMetadata]) {
                expect.soft(response.statusCode).toBe(400);
                expect.soft(response.json()).toMatchObject({ error: 'invalid-params' });
            }
            expect.soft(oversizedAction.statusCode).toBe(200);
            expect.soft(oversizedAction.json()).toMatchObject({ execution: {
                ok: false, errorCode: 'invalid_parameters', details: { issues: [{ code: 'too_big', path: ['take'] }] },
            } });

            reads.length = 0;
            const cappedBody = await bodyList(take);
            expect(cappedBody.statusCode).toBe(200);
            expect(cappedBody.json().rows.map((row: { value: { id: string } }) => row.value.id))
                .toEqual([postId, secondPostId]);
            const cappedMetadata = await metadataList(take);
            expect(cappedMetadata.statusCode).toBe(200);
            expect(cappedMetadata.json()).toEqual({ count: 2 });
            const cappedAction = await ownerRead.invoke(list, { take });
            expect(cappedAction.statusCode).toBe(200);
            expect(cappedAction.json().execution).toMatchObject({ ok: true, result: { count: 2 } });
            expect(reads).toEqual([
                { operation: 'findMany', selected: ['key', 'value', 'version'] },
                { operation: 'findMany', selected: ['key'] },
                { operation: 'findMany', selected: ['key'] },
            ]);
            reads.length = 0;

            const homePage = await ownerRead.invoke(list, { take: 1, afterId: postId });
            expect(homePage.statusCode, homePage.body).toBe(200);
            const first = homePage.json().execution;
            expect(first).toMatchObject({ ok: true });
            expect(first.result).toEqual({ count: 1, nextAfterId: secondPostId });

            const homePost = await ownerRead.invoke(get, { scheduledPostId: postId });
            expect(homePost.statusCode, homePost.body).toBe(200);
            const owned = homePost.json().execution;
            expect(owned).toMatchObject({ ok: true });
            expect(owned.result).toEqual({ found: true, revision: 1 });

            const foreignPost = await strangerRead.invoke(get, { scheduledPostId: postId });
            expect(foreignPost.statusCode, foreignPost.body).toBe(200);
            const foreign = foreignPost.json().execution;
            expect(foreign).toMatchObject({ ok: true });
            expect(foreign.result).toEqual({ found: false });

            expect(reads).toEqual([
                { operation: 'findMany', selected: ['key'] },
                { operation: 'findUnique', selected: ['version'] },
                { operation: 'findUnique', selected: ['version'] },
            ]);
            expect(dispatch).toHaveBeenCalledTimes(0);
        } finally {
            stopObserving();
        }
        const raw = await ownerRead.signedRead(get, { scheduledPostId: postId }, `/v1/growth/social/scheduled-posts/${postId}`);
        expect(raw.statusCode).toBe(401);
        expect(raw.json()).toMatchObject({ error: 'invalid_token', authorizationRefusal: 'verification_purpose' });
    } finally {
        harness.resetEnv();
        await app.close();
    }
});

it('requires authenticated disclosure, returns only requester rows, and maps CAS conflicts', async () => {
    const { accountId: ownerId } = await createRotatedE2eeAccount();
    const stranger = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'e2ee' } });
    const siteId = randomUUID();
    const postId = randomUUID();
    await createHostedGrowthStore(ownerId).createPlacement(siteId, { kind: 'cloud' });
    const value = { id: postId, siteId, account: { service: { pluginId: 'happier.social', localId: 'x' },
        accountId: 'sender' }, parts: [{ text: 'Secret post' }], scheduledAt: Date.now() + 60_000,
        automationId: null, outcome: null, cloudCredential: { resourceId: 'secret-1', revision: 1 } };
    const app = fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
    enableSchemaValidation(app);
    enableAuthentication(app);
    enableErrorHandlers(app);
    const dispatch = vi.fn(async () => ({ kind: 'placement_error', code: 'target_unavailable' } as const));
    registerExternalActionRoutes(app, { dispatch });
    registerRemoteMcpRoutes(app, { dispatch });
    registerCloudScheduledSocialPostRoutes(app);
    await app.ready();
    try {
        const ownerToken = await createAccountTokenForTests(ownerId, { kind: 'account', authority: 'present_user' });
        const strangerToken = await createAccountTokenForTests(stranger.id, { kind: 'account', authority: 'present_user' });
        const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
        const base = '/v1/growth/social/scheduled-posts';
        expect((await app.inject({ method: 'POST', url: base, payload: { value, serverReadableApproved: true } })).statusCode).toBe(401);
        expect((await app.inject({ method: 'POST', url: base, headers: bearer(ownerToken), payload: { value } })).statusCode).toBe(400);
        harness.resetEnv({ HAPPIER_PLANS__CONFIG: JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1) });
        const denied = await app.inject({ method: 'POST', url: base, headers: bearer(ownerToken),
            payload: { value, serverReadableApproved: true } });
        expect(denied.statusCode).toBe(403);
        expect(denied.json()).toEqual({ error: 'growth_social_plan_required' });
        expect(await createHostedGrowthStore(ownerId).readScheduledSocialPost(postId)).toBeNull();
        await db.account.update({ where: { id: ownerId }, data: { plan: 'pro', planSource: 'manual' } });
        const created = await app.inject({ method: 'POST', url: base, headers: bearer(ownerToken),
            payload: { value, serverReadableApproved: true } });
        expect(created.statusCode).toBe(201);
        expect(created.json()).toMatchObject({ value, revision: 1 });
        expect((await app.inject({ method: 'GET', url: `${base}/${postId}`, headers: bearer(strangerToken) })).statusCode).toBe(404);
        expect((await app.inject({ method: 'GET', url: `${base}/${postId}`, headers: bearer(ownerToken) })).json())
            .toMatchObject({ value, revision: 1 });
        expect((await app.inject({ method: 'GET', url: `${base}?take=10`, headers: bearer(ownerToken) })).json())
            .toMatchObject({ rows: [{ value, revision: 1 }] });
        const { list, get } = SOCIAL_SCHEDULED_POST_ACTION_V1;
        const tokenId = randomUUID();
        const apiToken = await auth.createApiToken({
            accountId: ownerId, tokenId, label: await prepareCurrentE2eeAccountApiTokenLabel(ownerId, tokenId, 'Social metadata'),
            grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [get] } },
        });
        const headers = bearer(apiToken.token);
        const invoke = (actionId: typeof list | typeof get, input: object) => app.inject({
            method: 'POST', url: `/v1/actions/${actionId}`, headers,
            payload: { v: 1, requestId: randomUUID(), input },
        });
        const allowed = await invoke(get, { scheduledPostId: postId });
        expect(allowed.statusCode, allowed.body).toBe(200);
        expect(allowed.json().execution, allowed.body).toMatchObject({ ok: true, result: { found: true, revision: 1 } });
        const deniedList = await invoke(list, {});
        expect(deniedList.statusCode, deniedList.body).toBe(403);
        expect(deniedList.json()).toMatchObject({ error: 'credential_scope_denied' });
        const metadataPath = SOCIAL_SCHEDULED_POST_METADATA_TRANSPORT_V1[get].path.replace(':scheduledPostId', postId);
        for (const url of [metadataPath, base + '/' + postId]) {
            const direct = await app.inject({ method: 'GET', url, headers });
            expect(direct.statusCode, direct.body).toBe(403);
            expect(direct.json()).toEqual({ error: 'present_user_required' });
        }
        const name = getActionSpec(get).bindings?.mcpToolName;
        expect(name).toBeDefined();
        const mcp = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp', headers, payload: {
            jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { scheduledPostId: postId } },
        } }));
        expect(mcp.statusCode, mcp.body).toBe(200);
        const frame = readRemoteMcpTestResponse(mcp) as { result: { content: { text: string }[] } };
        expect(JSON.parse(frame.result.content[0].text)).toEqual({ found: true, revision: 1 });
        expect(dispatch).toHaveBeenCalledTimes(0);

        const changed = { ...value, automationId: 'automation-1' };
        expect((await app.inject({ method: 'PUT', url: `${base}/${postId}`, headers: bearer(ownerToken),
            payload: { value: changed, expectedRevision: 1 } })).json()).toMatchObject({ value: changed, revision: 2 });
        const conflict = await app.inject({ method: 'PUT', url: `${base}/${postId}`, headers: bearer(ownerToken),
            payload: { value: changed, expectedRevision: 1 } });
        expect(conflict.statusCode).toBe(409);
        expect(conflict.json()).toEqual({ error: 'plugin_collection_conflict' });
        const staleDelete = await app.inject({ method: 'DELETE', url: `${base}/${postId}`, headers: bearer(ownerToken),
            payload: { expectedRevision: 1 } });
        expect(staleDelete.statusCode).toBe(409);
        expect(staleDelete.json()).toEqual({ error: 'plugin_collection_conflict' });
        expect((await app.inject({ method: 'DELETE', url: `${base}/${postId}`, headers: bearer(ownerToken),
            payload: { expectedRevision: 2 } })).json()).toEqual({ ok: true });
        expect((await app.inject({ method: 'GET', url: `${base}/${postId}`, headers: bearer(ownerToken) })).statusCode).toBe(404);
    } finally { harness.resetEnv(); await app.close(); }
});

it('keeps active Cloud Social receipts worker-owned while allowing terminal manual reconciliation', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const siteId = randomUUID();
    const postId = randomUUID();
    const scheduledAt = Date.now() - 1_000;
    const other = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const hint = { pluginDomain: 'dataKv', pluginId: 'happier.social', full: true } as const;
    const entityId = buildPluginDomainAccountChangeEntityId(hint);
    const changes = () => db.accountChange.findMany({
        where: { entityId, accountId: { in: [owner.id, other.id] } },
        select: { accountId: true, cursor: true, hint: true },
    });
    const sequence = async () => (await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { seq: true } })).seq;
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
            accountId: owner.id, linkedAccountId: owner.id, automationId: automation.id, state: 'running', attempt: 1, revision: 1,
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
        const withResult = (outcome: { status: string; code: string; posts?: never[]; failedIndex?: number }) => ({ ...linked, outcome, activeDraftRevision: 1,
            approvedDrafts: [{ triggerRevision: 1, parts: linked.parts, scheduledAt, cloudCredential: linked.cloudCredential, outcome }] });
        const authored = await changes();
        expect(await store.putScheduledSocialPost(withResult({ status: 'outcome_unknown',
            code: 'publish_in_progress' }), 2)).toMatchObject({ ok: true, revision: 3 });
        await db.automationRun.update({ where: { id: run.id }, data: { leaseExpiresAt: new Date(Date.now() - 1) } });
        expect(await claimNextCloudAutomationRun({ workerId: randomUUID() })).toBeNull();
        expect((await db.automationRun.findUniqueOrThrow({ where: { id: run.id } })).state).toBe('outcome_uncertain');
        expect(await changes()).toEqual(authored);
        const beforeReconciliation = await sequence();
        const published = { status: 'published', code: 'verified_published' };
        const reconciled = await put({ value: withResult(published), expectedRevision: 3 });
        expect(reconciled.statusCode).toBe(200);
        expect(reconciled.json()).toMatchObject({ revision: 4, value: { outcome: published } });
        expect.soft(await changes()).toEqual([{ accountId: owner.id, cursor: beforeReconciliation + 1, hint }]);

        const cancelId = randomUUID();
        const cancellable = { ...value, id: cancelId };
        expect((await post({ value: cancellable, serverReadableApproved: true })).statusCode).toBe(201);
        const sibling = { ...cancellable, id: randomUUID(), account: { ...value.account, accountId: 'sibling' } };
        expect((await post({ value: sibling, serverReadableApproved: true })).statusCode).toBe(201);
        const cancelAutomation = await db.automation.create({ data: {
            accountId: owner.id, name: 'Another scheduled post', templateCiphertext: 'sealed', enabled: true,
            cloudJobKind: 'social_publish', cloudSiteId: value.siteId, cloudScheduledPostId: cancelId,
            cloudGrowthTarget: { additionalScheduledPostIds: [sibling.id] },
        } });
        expect((await app.inject({ method: 'PUT', url: `${base}/${sibling.id}`, headers,
            payload: { value: { ...sibling, automationId: cancelAutomation.id }, expectedRevision: 1 } })).statusCode).toBe(200);
        const cancelLinked = { ...cancellable, automationId: cancelAutomation.id };
        const cancelUrl = `${base}/${cancelId}`;
        const cancelPut = (body: InjectOptions["payload"]) => app.inject({ method: 'PUT', url: cancelUrl, headers, payload: body });
        expect((await cancelPut({ value: cancelLinked, expectedRevision: 1 })).statusCode).toBe(200);
        const cancelled = { ...cancelLinked, outcome: { status: 'cancelled' } };
        const beforeCancellation = await sequence();
        const settledCancellation = await cancelPut({ value: cancelled, expectedRevision: 2 });
        expect(settledCancellation.statusCode, settledCancellation.body).toBe(200);
        expect(settledCancellation.json()).toMatchObject({ revision: 3, value: { outcome: { status: 'cancelled' } } });
        expect.soft(await changes()).toEqual([{ accountId: owner.id, cursor: beforeCancellation + 1, hint }]);
        expect(await db.automation.findUniqueOrThrow({ where: { id: cancelAutomation.id }, select: { enabled: true } }))
            .toEqual({ enabled: true });
        expect(await store.readScheduledSocialPost(sibling.id)).toMatchObject({ value: { outcome: null } });
        const afterCancellation = await changes();
        const staleCancellation = await cancelPut({ value: cancelled, expectedRevision: 2 });
        expect(staleCancellation.statusCode).toBe(409);
        expect(staleCancellation.json()).toEqual({ error: 'plugin_collection_conflict' });
        expect(await changes()).toEqual(afterCancellation);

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
