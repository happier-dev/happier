import { randomUUID } from 'node:crypto';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { deriveManagerNoticeLocalId, deriveRestrictedSessionContinuationLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { APPROVAL_RESULT_LOCAL_ID_PREFIX } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { SESSION_REACTION_WAKE_LOCAL_ID_PREFIX_V1 } from '@happier-dev/protocol/sessions/messages/sessionReactionWakeV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { withAuthenticatedTestApp, type createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { HOME_PICTURE_UPLOAD_IDS_META_KEY } from '@happier-dev/protocol/sessions/messages/homePictureUploadIdsV1';
import { createHomeCloudSessionBirth } from '@/app/session/cloud/createHomeCloudSessionBirth';
import { enqueueAdmittedHomeCloudInput } from '@/app/session/cloud/enqueueAdmittedHomeCloudInput';
import { blockPendingDelivery } from '@/app/session/pending/pendingMessageService';
import { readPrivateFile } from '@/storage/blob/files';
import { db } from '@/storage/db';
import { writeAccountPrivateFileCandidate } from '@/storage/privateFiles/accountPrivateFileCustody';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createAccountTokenForTests } from '@/testkit/lightSqliteHarness';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';

import { sessionPendingRoutes } from './pendingRoutes';
import { registerSessionMessageRoutes } from './registerSessionMessageRoutes';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { registerSessionDeleteRoute } from './registerSessionDeleteRoute';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0AAAAABJRU5ErkJggg==', 'base64');
const personToken = (accountId: string) => createAccountTokenForTests(accountId, {
    kind: 'account', authority: 'present_user', signIn: 'new',
});

function postPicture(app: ReturnType<typeof createAuthenticatedTestApp>, token: string, query: Record<string, string>) {
    return app.inject({
        method: 'POST', url: '/v1/session-input-pictures?' + new URLSearchParams(query),
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' },
        payload: png,
    });
}

async function createHomeSession(accountId: string, accountEncryptionMode: 'plain' | 'e2ee' = 'plain'): Promise<string> {
    const providerSessionId = 'bc-00000000-0000-0000-0000-000000000075';
    const birth = await createHomeCloudSessionBirth({
        homeId: await getOrCreateServerIdentityId(),
        authentication: createPresentUserSessionAccessAuthentication(),
        input: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.cursor', localId: 'cursor' } },
            directory: { kind: 'managed' }, sessionPlacement: { kind: 'home' },
            configuration: {
                mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
                permissionIntent: { value: 'yolo', updatedAtMs: 1 }, options: {},
                providerSessionResume: { kind: 'provider_session.v1', providerSessionId },
            },
        },
        descriptor: { v: 1, agentId: 'cursor', agent: { source: 'cloud', providerSessionId } },
        providerSessionId,
        birth: { accountId, tag: randomUUID(), accountEncryptionMode, defaultAccountMode: 'plain', storagePolicy: 'optional' },
    });
    if (birth.kind !== 'created') throw new Error('Expected a retained Home Session');
    return birth.session.id;
}

describe('Home Session picture upload admission and custody', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    const withApp = (run: Parameters<typeof withAuthenticatedTestApp>[1]) =>
        withAuthenticatedTestApp(app => {
            registerSessionDeleteRoute(app);
            sessionPendingRoutes(app);
            registerSessionMessageRoutes(app);
        }, run, { authentication: 'real' });

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: 'home-input-pictures-', initAuth: true, initEncrypt: true, initFiles: true,
            env: {
                HAPPIER_FEATURE_ATTACHMENTS_UPLOADS__ENABLED: '1',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            },
        });
    });
    afterAll(async () => harness?.close());

    it('reads the admitted picture on a blocked plain Home message for an encrypted Account through Pending', async () => {
        const { accountId } = await createRotatedE2eeAccount();
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const sessionId = await createHomeSession(accountId, 'e2ee');
        const ownerToken = await personToken(accountId);
        const outsiderToken = await personToken(outsider.id);
        const authentication = createPresentUserSessionAccessAuthentication();
        await withApp(async app => {
            async function stage() {
                const response = await postPicture(app, ownerToken, { sessionId });
                expect(response.statusCode, response.body).toBe(200);
                return response.json<{ uploadId: string }>().uploadId;
            }
            const uploadId = await stage();
            const unrelatedId = await stage();
            const localId = 'blocked-picture';
            expect(await enqueueAdmittedHomeCloudInput({
                placement: { kind: 'home', accountId, homeId: await getOrCreateServerIdentityId(), sessionId },
                requester: { accountId, authentication, requestId: randomUUID() },
                localId,
                text: '',
                pictures: { scope: { kind: 'session', sessionId }, uploadIds: [uploadId], maxFileBytes: png.length },
                reportPublicationFailure: error => { throw error; },
            })).toMatchObject({ ok: true, didWrite: true });
            expect(await blockPendingDelivery({
                actorUserId: accountId, sessionId, authentication, localId, reason: 'session_input_target_unavailable',
            })).toMatchObject({ ok: true, didUpdate: true });
            const queue = await app.inject({
                method: 'GET', url: `/v2/sessions/${sessionId}/pending`,
                headers: { authorization: `Bearer ${ownerToken}` },
            });
            expect(queue.statusCode, queue.body).toBe(200);
            expect(queue.json()).toMatchObject({ pending: [{ localId, deliveryStatus: { status: 'blocked' },
                content: { t: 'plain', v: { content: { text: '' }, meta: { [HOME_PICTURE_UPLOAD_IDS_META_KEY]: [uploadId] } } },
            }] });
            const read = (id: string, token: string) => app.inject({
                method: 'GET', url: `/v2/sessions/${sessionId}/pending/${localId}/pictures/${id}`,
                headers: { authorization: `Bearer ${token}` },
            });
            const preview = await read(uploadId, ownerToken);
            expect(preview.statusCode, preview.body).toBe(200);
            expect(preview.headers['content-type']).toBe('image/png');
            expect(preview.rawPayload).toEqual(png);
            expect((await read(unrelatedId, ownerToken)).statusCode).toBe(404);
            expect((await read(uploadId, outsiderToken)).statusCode).toBe(404);
        });
    });

    it('stages a Can steer picture under the guest account and refuses a Can view guest', async () => {
        const createAccount = () => db.account.create({ data: { encryptionMode: 'plain' } });
        const [owner, editor, viewer] = await Promise.all([createAccount(), createAccount(), createAccount()]);
        const sessionId = await createHomeSession(owner.id);
        for (const [guest, accessLevel] of [[editor, 'edit'], [viewer, 'view']] as const) {
            await db.sessionGrant.create({ data: { principalKind: 'account', sessionId, createdByAccountId: owner.id,
                accountId: guest.id, accessLevel } });
        }
        await withApp(async app => {
            const staged = await postPicture(app, await personToken(editor.id), { sessionId });
            expect(staged.statusCode, staged.body).toBe(200);
            const { uploadId } = staged.json<{ uploadId: string }>();
            const picture = await db.uploadedFile.findUniqueOrThrow({ where: { id: uploadId } });
            expect(picture.accountId).toBe(editor.id);
            expect(Buffer.from(await readPrivateFile(picture.path))).toEqual(png);

            const refused = await postPicture(app, await personToken(viewer.id), { sessionId });
            expect(refused.statusCode, refused.body).toBe(404);
            expect(refused.json()).toEqual({ error: 'session_input_picture_target_unavailable' });
            expect(await db.uploadedFile.count({ where: { accountId: { in: [viewer.id, owner.id] } } })).toBe(0);
        });
    });

    it('refuses an encrypted target Session before capturing any bytes', async () => {
        const { accountId } = await createRotatedE2eeAccount();
        const sessionId = await createHomeSession(accountId, 'e2ee');
        await db.session.update({ where: { id: sessionId }, data: { encryptionMode: 'e2ee' } });
        await withApp(async app => {
            const refused = await postPicture(app, await personToken(accountId), { sessionId });
            expect(refused.statusCode, refused.body).toBe(404);
            expect(refused.json()).toEqual({ error: 'session_encryption_mode_mismatch' });
            expect(await db.uploadedFile.count({ where: { accountId } })).toBe(0);
        });
    });

    it('erases private draft and Session picture bytes with their encrypted Account', async () => {
        const { accountId } = await createRotatedE2eeAccount();
        const sessionId = await createHomeSession(accountId, 'e2ee');
        const token = await personToken(accountId);
        await withApp(async app => {
            const uploads = [];
            const scopes: Record<string, string>[] = [{ creationKey: randomUUID() }, { sessionId }];
            for (const scope of scopes) {
                const uploaded = await postPicture(app, token, scope);
                expect(uploaded.statusCode, uploaded.body).toBe(200);
                const { uploadId } = uploaded.json<{ uploadId: string }>();
                const row = await db.uploadedFile.findUniqueOrThrow({ where: { id: uploadId } });
                expect(Buffer.from(await readPrivateFile(row.path))).toEqual(png);
                uploads.push(row);
            }

            await expect(deleteAccountForErasure({ accountId })).resolves.toMatchObject({ status: 'deleted' });
            for (const { id, path } of uploads) {
                await expect(db.uploadedFile.findUnique({ where: { id } })).resolves.toBeNull();
                await expect(readPrivateFile(path)).rejects.toThrow();
            }
        });
    });

    it('uses the scoped bearer’s existing Start and Send Action grants for the exact target', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const sessionId = await createHomeSession(account.id);
        const siblingId = await createHomeSession(account.id);
        const label = await preparePlainAccountApiTokenLabel(account.id, 'Picture access');
        const send = await auth.createApiToken({
            accountId: account.id, tokenId: randomUUID(), label,
            grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [SESSION_MESSAGE_SEND_ACTION_ID_V1] },
                targets: { sessions: [sessionId], machines: [] } },
        });
        const start = await auth.createApiToken({
            accountId: account.id, tokenId: randomUUID(), label,
            grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [SESSION_SPAWN_NEW_ACTION_ID_V1] } },
        });
        await withApp(async app => {
            const allowedSession = await postPicture(app, send.token, { sessionId });
            const deniedSession = await postPicture(app, send.token, { sessionId: siblingId });
            const deniedDraft = await postPicture(app, send.token, { creationKey: randomUUID() });
            const allowedDraft = await postPicture(app, start.token, { creationKey: randomUUID() });
            expect([allowedSession.statusCode, deniedSession.statusCode, deniedDraft.statusCode, allowedDraft.statusCode])
                .toEqual([200, 404, 403, 200]);
            expect(deniedDraft.json()).toEqual({ error: 'credential_scope_denied' });
        });
    });

    it('keeps unbound pictures private to each visitor even when several visitors share an Embed Account', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const sessionId = await createHomeSession(account.id);
        const label = await preparePlainAccountApiTokenLabel(account.id, 'Picture access');
        const grant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [SESSION_MESSAGE_SEND_ACTION_ID_V1] },
            targets: { sessions: [sessionId], machines: [] } };
        const embed = await auth.createApiToken({
            accountId: account.id, tokenId: randomUUID(), label, grant,
            embedConfig: { v: 1, ui: { attachments: true }, newChat: null,
                organization: { folderId: null, tagIds: [] }, style: null },
        });
        const visitor = () => auth.createApiToken({
            accountId: account.id, tokenId: randomUUID(), parentTokenId: embed.tokenId, label, grant,
            expiresAt: new Date(Date.now() + 60_000),
        });
        const uploader = await visitor();
        const neighbor = await visitor();
        await withApp(async app => {
            const uploaded = await postPicture(app, uploader.token, { sessionId });
            expect(uploaded.statusCode, uploaded.body).toBe(200);
            const { uploadId } = uploaded.json<{ uploadId: string }>();
            const row = await db.uploadedFile.findUniqueOrThrow({ where: { id: uploadId } });
            const discard = (token: string) => app.inject({
                method: 'DELETE', url: `/v1/session-input-pictures/${uploadId}?${new URLSearchParams({ sessionId })}`,
                headers: { authorization: `Bearer ${token}` },
            });
            await discard(neighbor.token);
            await discard(await personToken(account.id));
            expect(Buffer.from(await readPrivateFile(row.path))).toEqual(png);
            const removed = await discard(uploader.token);
            expect(removed.statusCode, removed.body).toBe(204);
            await expect(readPrivateFile(row.path)).rejects.toThrow();
        });
    });

    it.each(['pending', 'messages'] as const)('reserves host input IDs for the %s route', async route => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const sessionId = await createHomeSession(owner.id);
        const label = await preparePlainAccountApiTokenLabel(owner.id, 'Session access');
        const grant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [SESSION_MESSAGE_SEND_ACTION_ID_V1] },
            targets: { sessions: [sessionId], machines: [] } };
        const embed = await auth.createApiToken({
            accountId: owner.id, tokenId: randomUUID(), label, grant,
            embedConfig: { v: 1, ui: { attachments: true }, newChat: null,
                organization: { folderId: null, tagIds: [] }, style: null },
        });
        const visitor = await auth.createApiToken({
            accountId: owner.id, tokenId: randomUUID(), parentTokenId: embed.tokenId, label, grant,
            expiresAt: new Date(Date.now() + 60_000),
        });
        const ownerToken = await personToken(owner.id);
        await withApp(async app => {
            const post = (token: string, localId: string) => app.inject({
                method: 'POST', url: `/v2/sessions/${sessionId}/${route}`,
                headers: { authorization: `Bearer ${token}`, ...currentAccountStoredContentCompatibilityHeaders },
                payload: { localId, content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Check the notes' } } } },
            });
            const reservedIds = [
                deriveRestrictedSessionContinuationLocalId(sessionId, randomUUID(), randomUUID()),
                deriveManagerNoticeLocalId({ sessionId, version: 1, managerSessionId: null }),
                APPROVAL_RESULT_LOCAL_ID_PREFIX + randomUUID(),
            ];
            const reactionId = SESSION_REACTION_WAKE_LOCAL_ID_PREFIX_V1 + randomUUID();
            const visitorResponse = await post(visitor.token, randomUUID());
            expect(visitorResponse.statusCode, visitorResponse.body).toBe(200);
            for (const localId of [...reservedIds, reactionId]) {
                const response = await post(visitor.token, localId);
                expect.soft(response.statusCode).toBe(400);
                expect.soft(response.json()).toEqual(route === 'pending'
                    ? { error: 'invalid-params' }
                    : { error: 'Invalid parameters', code: 'session_message_reserved_local_id' });
            }
            for (const localId of reservedIds) {
                const response = await post(ownerToken, localId);
                expect.soft(response.statusCode, response.body).toBe(200);
            }
        });
    });

    it('clears unfinished picture writes when deleting their Home Session and preserves another Session’s upload', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const sessionId = await createHomeSession(owner.id);
        const siblingId = await createHomeSession(owner.id);
        const token = await personToken(owner.id);
        await withApp(async app => {
            const upload = async (target: string) => {
                const response = await postPicture(app, token, { sessionId: target });
                expect(response.statusCode, response.body).toBe(200);
                const { uploadId } = response.json<{ uploadId: string }>();
                return await db.uploadedFile.findUniqueOrThrow({ where: { id: uploadId } });
            };
            const staged = await upload(sessionId);
            const sibling = await upload(siblingId);
            const stagedReuseKey = staged.reuseKey;
            if (!stagedReuseKey) throw new Error('Expected private picture custody');
            const path = 'home-session-input-pictures/' + randomUUID();
            // The real private-file candidate writes and records custody before the Session can settle it.
            const unfinished = await writeAccountPrivateFileCandidate({
                accountId: owner.id,
                path,
                writingReuseKey: stagedReuseKey.replace(':staged:', ':writing:'),
                rejectedReuseKey: stagedReuseKey.replace(':staged:', ':rejected:'),
                bytes: png,
                storedSizeBytes: BigInt(png.byteLength),
                requirePlainAccount: true,
            });
            expect(Buffer.from(await readPrivateFile(path))).toEqual(png);

            const deleted = await app.inject({
                method: 'DELETE', url: '/v1/sessions/' + sessionId, headers: { authorization: `Bearer ${token}` },
            });
            expect(deleted.statusCode, deleted.body).toBe(200);
            // File removal runs after the Session transaction commits.
            await expect.poll(async () => {
                const files = await db.uploadedFile.findMany({ where: { id: { in: [staged.id, sibling.id, unfinished.id] } } });
                return files.map(file => file.id);
            }).toEqual([sibling.id]);
            expect(Buffer.from(await readPrivateFile(sibling.path))).toEqual(png);
            await expect(readPrivateFile(staged.path)).rejects.toThrow();
            await expect(readPrivateFile(path)).rejects.toThrow();
        });
    });

    it('retires leftovers at the beginning of a new upload attempt for the same requester and draft', async () => {
        const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = await personToken(requester.id);
        const otherToken = await personToken(other.id);
        const creationKey = randomUUID();
        await withApp(async app => {
            const upload = async (bearer: string, query: Record<string, string>) => {
                const response = await postPicture(app, bearer, query);
                expect(response.statusCode, response.body).toBe(200);
                const { uploadId } = response.json<{ uploadId: string }>();
                return await db.uploadedFile.findUniqueOrThrow({ where: { id: uploadId } });
            };
            const stale = await upload(token, { creationKey });
            if (!stale.reuseKey) throw new Error('Expected private picture custody');
            const writingPath = 'home-session-input-pictures/' + randomUUID();
            // The writer lost its response after private storage captured the bytes.
            await writeAccountPrivateFileCandidate({
                accountId: requester.id,
                path: writingPath,
                writingReuseKey: stale.reuseKey.replace(':staged:', ':writing:'),
                rejectedReuseKey: stale.reuseKey.replace(':staged:', ':rejected:'),
                bytes: png,
                storedSizeBytes: BigInt(png.byteLength),
                requirePlainAccount: true,
            });
            const sibling = await upload(token, { creationKey: randomUUID() });
            const otherRequester = await upload(otherToken, { creationKey });

            const kept = await upload(token, { creationKey, beginAttempt: 'true' });
            const latest = await upload(token, { creationKey });

            const ids = await db.uploadedFile.findMany({
                where: { accountId: { in: [requester.id, other.id] } }, select: { id: true },
            });
            expect(ids.map(row => row.id).sort()).toEqual([kept.id, sibling.id, otherRequester.id, latest.id].sort());
            for (const row of [kept, sibling, otherRequester, latest]) {
                expect(Buffer.from(await readPrivateFile(row.path))).toEqual(png);
            }
            await expect(readPrivateFile(stale.path)).rejects.toThrow();
            await expect(readPrivateFile(writingPath)).rejects.toThrow();
        });
    });
});
