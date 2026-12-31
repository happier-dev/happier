import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { buildDiscussionMutationRequestBodyV1, DiscussionCreateResponseV1Schema, DISCUSSION_HTTP_PATHS_V1 } from '@happier-dev/protocol/discussions/api';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import tweetnacl from 'tweetnacl';
import { changesRoutes } from '@/app/api/routes/changes/changesRoutes';
import { registerDiscussionRoutes } from '@/app/api/routes/discussions/registerDiscussionRoutes';
import { taskRoutes } from '@/app/api/routes/todos/taskRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { sealEnrolledRecipientKey } from '@/app/deployments/deploymentAccountRecipient.testkit';
import { admitTeamMemberInTx } from '@/app/teams/memberships/membershipService';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';

describe('Task Discussion grant changes', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-task-discussion-grants-', initAuth: true, initEncrypt: true, initFiles: true,
            env: {
                HAPPIER_FEATURE_SESSIONS__ENABLED: '1',
                HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1',
                HAPPIER_FEATURE_TEAMS__ENABLED: '1',
            },
        });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it.each([
        ['plain', 'account'], ['plain', 'team'], ['e2ee', 'account'], ['e2ee', 'team'],
    ] as const)('publishes live posting-right changes for a %s Task shared with a %s', async (mode, kind) => {
        const account = () => mode === 'plain' ? db.account.create({ data: { encryptionMode: 'plain' } }) : createEnrolledE2eeFixtureAccount();
        const owner = await account();
        const reader = await account();
        const principal = await (async () => {
            if (kind === 'account') {
                await makeShareEligibleForTest(owner.id, [reader.id]);
                return { kind, accountId: reader.id } as const;
            }
            const team = await db.team.create({ data: { name: 'Task readers' } });
            await inTx(async tx => {
                for (const [member, role] of [[owner, 'owner'], [reader, 'member']] as const) {
                    const admitted = await admitTeamMemberInTx(tx, { teamId: team.id, accountId: member.id, role, historyAccess: 'all_existing' });
                    expect(admitted).toMatchObject({ ok: true });
                }
            });
            return { kind, teamId: team.id } as const;
        })();
        const taskContent = (id: string, title: string) => mode === 'plain'
            ? { t: 'plain' as const, v: { id, title } }
            : { t: 'encrypted' as const, k: 'task' as const, c: title };
        const insertTask = async () => {
            const id = randomUUID();
            const row = await db.userKVStore.create({ data: { accountId: owner.id, key: `todo.${id}`, version: 1,
                value: new TextEncoder().encode(JSON.stringify(taskContent(id, 'Original'))) } });
            // Seed content and key copies. The grant routes are the only source of reader authority.
            if (mode === 'e2ee') {
                const key = tweetnacl.randomBytes(32);
                for (const { id: accountId } of [owner, reader]) {
                    const envelope = await sealEnrolledRecipientKey(accountId, key, 'task');
                    await db.taskKeyEnvelope.create({ data: { taskId: row.id, recipientAccountId: accountId,
                        encryptedDataKey: decodeBase64(envelope.encryptedDataKey),
                        recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint } });
                }
            }
            return id;
        };
        const taskId = await insertTask();
        const taskWithoutDiscussion = await insertTask();
        const taskUrl = (id: string) => `/v1/tasks/${owner.id}/${id}`;
        const headers = async (id: string) => ({ authorization: `Bearer ${await createAccountTokenForTests(id, { kind: 'account', authority: 'present_user' })}` });
        const ownerHeaders = await headers(owner.id);
        const readerHeaders = await headers(reader.id);
        await withAuthenticatedTestApp(app => {
            taskRoutes(app);
            registerDiscussionRoutes(app);
            changesRoutes(app);
        }, async app => {
            const authoredContent = { v: 1 as const, parts: [{ t: 'text' as const, text: 'First comment' }] };
            const evidence = () => ({ kind: 'e2eeTag' as const, tag: createHash('sha256').update(randomUUID()).digest('base64url') });
            const request = buildDiscussionMutationRequestBodyV1({
                kind: 'create', creationLocalId: randomUUID(),
                anchor: { kind: 'task', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, owner.id) } },
                ...(mode === 'plain'
                    ? { titleContent: { t: 'plain' as const, v: { v: 1 as const, title: 'Discussion' } } }
                    : { titleContent: { t: 'encrypted' as const, c: 'opaque-title' },
                        taskKey: { wrappedDiscussionKey: encodeBase64(tweetnacl.randomBytes(72)) }, creationEqualityEvidenceV1: evidence() }),
                firstMessage: { localId: randomUUID(), authoredContent, mentionedAccountIds: [],
                    ...(mode === 'plain' ? { content: { t: 'plain' as const, v: authoredContent } }
                        : { content: { t: 'encrypted' as const, c: 'opaque-comment' }, requestEqualityEvidenceV1: evidence() }) },
            });
            const created = await app.inject({ method: 'POST', url: DISCUSSION_HTTP_PATHS_V1.collection, headers: ownerHeaders, payload: request });
            expect(created.statusCode, created.body).toBe(200);
            const { discussion } = DiscussionCreateResponseV1Schema.parse(created.json());

            const set = async (id: string, accessLevel: 'view' | 'edit', changed = true) => {
                const result = await app.inject({ method: 'PUT', url: `${taskUrl(id)}/grants`, headers: ownerHeaders, payload: { principal, accessLevel } });
                expect(result.statusCode, result.body).toBe(200);
                expect(result.json()).toEqual({ changed });
            };
            const read = () => app.inject({ method: 'GET', url: `/v1/discussions/${discussion.id}`, headers: readerHeaders });
            const cursor = async (headers = readerHeaders): Promise<number> => {
                const result = await app.inject({ method: 'GET', url: '/v2/cursor', headers });
                expect(result.statusCode, result.body).toBe(200);
                return result.json().cursor;
            };
            const changes = async (after: number, headers = readerHeaders) => {
                const result = await app.inject({ method: 'GET', url: '/v2/changes', headers, query: { after: String(after), kinds: 'discussion' } });
                expect(result.statusCode, result.body).toBe(200);
                return result.json().changes;
            };

            for (const accessLevel of ['view', 'edit', 'view'] as const) {
                const before = await cursor();
                await set(taskId, accessLevel);
                expect.soft(await changes(before), `grant to ${accessLevel}`).toEqual([
                    expect.objectContaining({ kind: 'discussion', entityId: discussion.id }),
                ]);
                const detail = await read();
                expect(detail.statusCode, detail.body).toBe(200);
                expect(detail.json().discussion.capabilities.postMessages).toBe(accessLevel === 'edit');
            }
            const beforeQuietWrites = await cursor();
            await set(taskId, 'view', false);
            await set(taskWithoutDiscussion, 'edit');
            const edited = await app.inject({ method: 'PUT', url: taskUrl(taskId), headers: ownerHeaders,
                payload: { expectedVersion: 1, content: taskContent(taskId, 'Edited') } });
            expect(edited.statusCode, edited.body).toBe(200);
            expect(await changes(beforeQuietWrites)).toEqual([]);

            const ownerBefore = await cursor(ownerHeaders);
            const readerBefore = await cursor();
            const unshared = await app.inject({ method: 'DELETE', url: `${taskUrl(taskId)}/grants`, headers: ownerHeaders, payload: { principal } });
            expect(unshared.statusCode, unshared.body).toBe(200);
            expect(unshared.json()).toEqual({ changed: true });
            expect.soft(await changes(ownerBefore, ownerHeaders)).toEqual([expect.objectContaining({ kind: 'discussion', entityId: discussion.id })]);
            expect(await changes(readerBefore)).toEqual([]);
            const refused = await read();
            expect(refused.statusCode, refused.body).toBe(404);
        }, { authentication: 'real' });
    });
});
