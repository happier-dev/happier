import { sealMessageReaction } from '../../../../../../ui/sources/sync/encryption/messageReactionContent';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
    sealPublicShareDataKeyV1,
    sealSessionDataKeyBundleV0,
    StoredContentPublicShareCreateResponseV1Schema,
    PublicShareReviewCommentResultV1Schema,
    PublicShareReviewMutationResultV1Schema,
} from '@happier-dev/protocol';
import { computeDiscussionGuestPassOnContentVersionV1, type DiscussionGuestPassOnSourceV1 } from '@happier-dev/protocol/discussions/equality';
import { PublicShareReviewOwnerCommentsV1Schema } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { tryDeriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { changePublicReviewDiscussionMessageInTx } from '@/app/discussions/mutations';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import { COMPOSER_EXPRESSION_ATTACHMENT_V1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { messageReactionKey, type MessageReactionMutationV1, type MessageReactionV1 } from '@happier-dev/protocol/expressions/reactionsV1';

import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { setDiscussionMessageReaction } from '@/app/discussions/setDiscussionMessageReaction';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { createPublicShareReviewClient } from './publicShareReviewClient';
import { loadPublicShareViewerContent } from './publicShareViewerClient';
import { publicShareRoutes } from './publicShareRoutes';
import { registerDiscussionRoutes } from '../discussions/registerDiscussionRoutes';
import { DISCUSSION_MESSAGE_REACTIONS_ACCEPT_V1 } from '@happier-dev/protocol/discussions/api';

describe('public-share guest review comment reactions (real SQLite)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-public-share-guest-reactions-',
            initEncrypt: true,
            initFiles: true,
            env: {
                HAPPIER_FEATURE_SESSIONS__ENABLED: '1',
                HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1',
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
                HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test',
                HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN: 'preview.example.org',
                HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER: '1',
            },
        });
    }, 180_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    async function createPlainReviewLink(app: Parameters<Parameters<typeof withAuthenticatedTestApp>[1]>[0], ownerId: string, maxUses?: number) {
        const artifactId = crypto.randomUUID();
        const lookupId = crypto.randomUUID();
        const header = { kind: 'design_preview.v1', title: 'Review' };
        expect(await createArtifact({
            artifactId,
            actorUserId: ownerId,
            kind: tryDeriveArtifactStoredKindV1(header),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent(header)),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'Review' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        })).toMatchObject({ ok: true });

        const created = await app.inject({
            method: 'POST',
            url: '/v1/public-shares',
            headers: { 'x-test-user-id': ownerId },
            payload: {
                subject: { kind: 'artifact', id: artifactId },
                lookupId,
                keyDerivation: 'fragment_v1',
                commentMode: 'open',
                commentVisibility: 'everyone',
                maxUses,
            },
        });
        expect(created.statusCode, created.body).toBe(200);
        const { publicShare, viewerOrigin } = StoredContentPublicShareCreateResponseV1Schema.parse(created.json());
        return { artifactId, lookupId, publicShare, viewerOrigin };
    }

    it('carries a signed Plain owner expression through the guest page and refuses anonymous expressions', async () => {
        const { id: ownerId } = await db.account.create({ data: { encryptionMode: 'plain' } });
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const link = await createPlainReviewLink(app, ownerId);
            const url = `/v1/public-shares/${link.lookupId}`;
            const guest = { host: new URL(link.viewerOrigin).host, 'x-public-share-guest-secret': 'G'.repeat(43) };
            expect((await app.inject({ method: 'GET', url: `${url}/content`, headers: guest })).statusCode).toBe(200);
            const expression = {
                t: 'expression',
                attachment: {
                    v: 1, instanceId: crypto.randomUUID(), attachment: COMPOSER_EXPRESSION_ATTACHMENT_V1, key: 'ready',
                    value: { kind: 'pack_asset', packId: 'review-stickers', assetId: 'ready', version: '2', label: 'Ready' },
                    presentation: { label: 'Ready', typeLabel: 'Emoji', expressionItemType: 'emoji' },
                },
            };
            const reviewContent = (name: string, parts: unknown[]) => ({ t: 'plain', v: { v: 1, parts, publicReview: { name } } });
            const guestPost = (parts: unknown[]) => app.inject({
                method: 'POST', url: `${url}/comments`, headers: guest,
                payload: { localId: crypto.randomUUID(), content: reviewContent('Guest', parts) },
            });
            const guestExpression = reviewContent('Guest', [expression]);
            expect((await guestPost([expression])).statusCode).toBe(400);
            const parent = await guestPost([{ t: 'text', text: 'Ready to ship?' }]);
            expect(parent.statusCode, parent.body).toBe(200);
            const replyTo: string = parent.json().comment.id;
            expect((await app.inject({ method: 'PATCH', url: `${url}/comments/${replyTo}`, headers: guest,
                payload: { content: guestExpression } })).statusCode).toBe(400);
            const replyAsOwner = (content: ReturnType<typeof reviewContent>) => app.inject({
                method: 'POST', url: `/v1/public-shares/${link.publicShare.id}/review-comments`, headers: { 'x-test-user-id': ownerId },
                payload: { artifactId: link.artifactId, comment: { localId: crypto.randomUUID(), replyTo, content } },
            });
            const mention = { t: 'mention', participant: { kind: 'account', accountId: ownerId } };
            expect((await replyAsOwner(reviewContent('Owner', [mention]))).statusCode).toBe(400);
            const gif = { t: 'expression', attachment: {
                ...expression.attachment, instanceId: crypto.randomUUID(), key: 'cheers',
                value: { kind: 'linked_gif', providerId: 'klipy', vendorId: 'cheers', label: 'Cheers', attribution: 'via KLIPY' },
                presentation: { label: 'Cheers', typeLabel: 'GIF' },
            } };
            const content = reviewContent('Owner', [expression, gif]);
            const reply = await replyAsOwner(content);
            expect(reply.statusCode, reply.body).toBe(200);
            const commentId: string = reply.json().comment.id;
            const page = await app.inject({ method: 'GET', url: `${url}/comments`, headers: guest });
            expect(page.statusCode, page.body).toBe(200);
            expect(page.json().comments).toHaveLength(2);
            expect(page.json().comments).toContainEqual(expect.objectContaining({ id: commentId, author: 'owner', replyTo, content }));
            const client = createPublicShareReviewClient({ origin: link.viewerOrigin, lookupId: link.lookupId,
                fragmentSecret: '', guestSecret: guest['x-public-share-guest-secret'], encrypted: false, consent: false,
                randomBytes: length => crypto.getRandomValues(new Uint8Array(length)),
                review: { commentMode: 'open', commentVisibility: 'everyone', sealedDiscussionKey: null, email: { mode: 'hidden' } },
                fetch: async (target, options) => {
                    const address = new URL(String(target));
                    const response = await app.inject({ method: 'GET', url: address.pathname + address.search,
                        headers: { ...Object.fromEntries(new Headers(options?.headers)), host: address.host } });
                    return new Response(response.body, { status: response.statusCode });
                },
            });
            expect(await client.list()).toMatchObject({ ok: true, value: { comments: expect.arrayContaining([
                expect.objectContaining({ id: commentId, author: 'owner', opened: expect.objectContaining({
                    parts: [expect.objectContaining({ itemType: 'emoji', label: 'Ready' }), expect.stringContaining(' · GIF unavailable')],
                }) }),
            ]) } });
        });
    });

    async function createReviewLink(
        app: Parameters<Parameters<typeof withAuthenticatedTestApp>[1]>[0],
        ownerId: string,
        mode: 'plain' | 'e2ee',
    ) {
        const randomBytes = (size: number) => crypto.getRandomValues(new Uint8Array(size));
        const fragmentSecret = 'a'.repeat(43);
        const discussionKey = mode === 'e2ee' ? randomBytes(32) : null;
        const sealed = async (value: unknown) => discussionKey
            ? { t: 'encrypted' as const, c: privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(value, discussionKey)) }
            : { t: 'plain' as const, v: value };
        let link: Awaited<ReturnType<typeof createPlainReviewLink>>;
        if (mode === 'plain') link = await createPlainReviewLink(app, ownerId);
        else {
            const artifactId = crypto.randomUUID();
            const lookupId = crypto.randomUUID();
            const artifactKey = randomBytes(32);
            const recipient = (await inReadSnapshot(tx => readCurrentAccountResourceRecipientsInTx(tx, [ownerId]))).get(ownerId)!.recipient;
            const artifactEnvelope = await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient }, purpose: 'artifact', dataKey: artifactKey, randomBytes });
            const discussionEnvelope = await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient }, purpose: 'discussion', dataKey: discussionKey!, randomBytes });
            const header = { kind: 'design_preview.v1', title: 'Private reactions' };
            expect(await createArtifact({ artifactId, actorUserId: ownerId, kind: tryDeriveArtifactStoredKindV1(header),
                header: await sealSessionDataKeyBundleV0(header, artifactKey), body: await sealSessionDataKeyBundleV0({ body: 'Review' }, artifactKey),
                dataEncryptionKey: privacyKit.decodeBase64(artifactEnvelope.encryptedDataKey),
                expectedOwnerContentPublicKeyFingerprint: artifactEnvelope.recipientContentPublicKeyFingerprint })).toMatchObject({ ok: true });
            const created = await app.inject({ method: 'POST', url: '/v1/public-shares', headers: { 'x-test-user-id': ownerId }, payload: {
                subject: { kind: 'artifact', id: artifactId }, lookupId, keyDerivation: 'fragment_v1',
                encryptedDataKey: sealPublicShareDataKeyV1({ dataKey: artifactKey, secret: fragmentSecret, randomBytes }),
                commentMode: 'open', commentVisibility: 'everyone', reviewKeys: {
                    sealedDiscussionKey: sealPublicShareDataKeyV1({ dataKey: discussionKey!, secret: fragmentSecret, randomBytes }),
                    dataEncryptionKey: discussionEnvelope.encryptedDataKey,
                    expectedOwnerContentPublicKeyFingerprint: discussionEnvelope.recipientContentPublicKeyFingerprint,
                    titleContent: await sealed({ v: 1, title: 'Review' }),
                },
            } });
            expect(created.statusCode, created.body).toBe(200);
            link = { artifactId, lookupId, ...StoredContentPublicShareCreateResponseV1Schema.parse(created.json()) };
        }
        return { link, randomBytes, fragmentSecret, discussionKey, sealed };
    }

    it.each(['plain', 'e2ee'] as const)('admits only a current readable guest comment as a pass-on source (%s)', async mode => {
        const ownerId = mode === 'plain' ? (await db.account.create({ data: { encryptionMode: 'plain' } })).id
            : (await createRotatedE2eeAccount()).accountId;
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const { link, sealed } = await createReviewLink(app, ownerId, mode);
            const url = `/v1/public-shares/${link.lookupId}`;
            const guest = { host: new URL(link.viewerOrigin).host, 'x-public-share-guest-secret': 'G'.repeat(43) };
            const otherGuest = { ...guest, 'x-public-share-guest-secret': 'H'.repeat(43) };
            const ownerHeaders = { 'x-test-user-id': ownerId };
            for (const headers of [guest, otherGuest]) {
                expect((await app.inject({ method: 'GET', url: `${url}/content`, headers })).statusCode).toBe(200);
            }
            const comment = (text: string) => sealed({ v: 1, parts: [{ t: 'text', text }], publicReview: { name: 'Lea' } });
            const postGuest = async (text: string, replyTo?: string) => {
                const posted = await app.inject({ method: 'POST', url: `${url}/comments`, headers: guest,
                    payload: { localId: crypto.randomUUID(), content: await comment(text), replyTo } });
                expect(posted.statusCode, posted.body).toBe(200);
                return PublicShareReviewCommentResultV1Schema.parse(posted.json()).comment.id;
            };
            const threadId = await postGuest('Original comment');
            const ownerUrl = `/v1/public-shares/${link.publicShare.id}/review-comments`;
            const reply = await app.inject({ method: 'POST', url: ownerUrl, headers: ownerHeaders,
                payload: { artifactId: link.artifactId, comment: {
                    localId: crypto.randomUUID(), replyTo: threadId, content: await comment('Owner question'),
                } } });
            expect(reply.statusCode, reply.body).toBe(200);
            const ownerQuestionId = PublicShareReviewCommentResultV1Schema.parse(reply.json()).comment.id;
            const messageId = await postGuest('Guest answer', ownerQuestionId);
            const guestReplyId = await postGuest('Reply to another guest comment', threadId);
            const selection = await app.inject({ method: 'GET', url: `${ownerUrl}?artifactId=${link.artifactId}`, headers: ownerHeaders });
            expect(selection.statusCode, selection.body).toBe(200);
            const { discussionId, comments } = PublicShareReviewOwnerCommentsV1Schema.parse(selection.json());
            const select = (id: string) => {
                const item = comments.find(item => item.id === id)!;
                return { messageId: id, contentVersion: computeDiscussionGuestPassOnContentVersionV1(item.content) };
            };
            const source = { discussionId: discussionId!, ...select(messageId) };
            const answered = select(ownerQuestionId);
            const readGuestBody = async (headers: typeof guest) => {
                const response = await app.inject({ method: 'GET', url: `${url}/comments`, headers });
                expect(response.statusCode, response.body).toBe(200);
                return response.body;
            };
            const before = [await readGuestBody(guest), await readGuestBody(otherGuest)];
            const { admitGuestReviewPassOnSourceInTx } = await import('@/app/share/publicArtifactReviewSource');
            const authentication = readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user' });
            const admit = (actorAccountId = ownerId, selected: DiscussionGuestPassOnSourceV1 = source) =>
                inTx(tx => admitGuestReviewPassOnSourceInTx(tx, { actorAccountId, authentication, source: selected }));

            expect(await admit()).toEqual({ ok: true, value: undefined });
            expect(await admit(ownerId, { ...source, answered })).toEqual({ ok: true, value: undefined });
            expect(await admit(outsider.id)).toEqual({ ok: false, error: 'discussion_not_found' });
            expect(await admit(ownerId, { ...source, ...answered })).toEqual({ ok: false, error: 'discussion_not_found' });
            expect(await admit(ownerId, { ...source, answered: select(threadId) }))
                .toEqual({ ok: false, error: 'discussion_invalid_reply_target' });
            expect(await admit(ownerId, { ...source, ...select(guestReplyId), answered: select(threadId) }))
                .toEqual({ ok: false, error: 'discussion_invalid_reply_target' });
            expect([await readGuestBody(guest), await readGuestBody(otherGuest)]).toEqual(before);

            const editQuestion = await inTx(async tx => changePublicReviewDiscussionMessageInTx(tx, {
                discussionId: source.discussionId, where: { id: ownerQuestionId, authorAccountId: ownerId },
                change: { kind: 'edit', content: await comment('Edited question') },
            }));
            expect(editQuestion).toMatchObject({ ok: true });
            expect(await admit(ownerId, { ...source, answered })).toEqual({ ok: false, error: 'discussion_guest_comment_changed' });

            const deleteQuestion = await app.inject({ method: 'DELETE', url: `${ownerUrl}/${ownerQuestionId}`,
                headers: ownerHeaders, payload: { artifactId: link.artifactId } });
            expect(deleteQuestion.statusCode, deleteQuestion.body).toBe(200);
            expect(await admit(ownerId, { ...source, answered })).toEqual({ ok: false, error: 'discussion_guest_comment_deleted' });

            const edit = await app.inject({ method: 'PATCH', url: `${url}/comments/${messageId}`, headers: guest,
                payload: { content: await comment('The guest edited this') } });
            expect(edit.statusCode, edit.body).toBe(200);
            expect(await admit()).toEqual({ ok: false, error: 'discussion_guest_comment_changed' });

            const deleted = await app.inject({ method: 'DELETE', url: `${url}/comments/${messageId}`, headers: guest });
            expect(deleted.statusCode, deleted.body).toBe(200);
            expect(await admit()).toEqual({ ok: false, error: 'discussion_guest_comment_deleted' });
        });
    });

    it.each(['plain', 'e2ee'] as const)('keeps Account reaction identities private through guest pages and mutations (%s)', async mode => {
        const ownerId = mode === 'plain' ? (await db.account.create({ data: { encryptionMode: 'plain' } })).id
            : (await createRotatedE2eeAccount({ seed: 230 })).accountId;
        const memberId = mode === 'plain' ? (await db.account.create({ data: { encryptionMode: 'plain' } })).id
            : (await createRotatedE2eeAccount({ seed: 231 })).accountId;
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const { link, randomBytes, fragmentSecret, discussionKey, sealed } = await createReviewLink(app, ownerId, mode);
            const url = `/v1/public-shares/${link.lookupId}`;
            const guest = { host: new URL(link.viewerOrigin).host, 'x-public-share-guest-secret': 'G'.repeat(43) };
            expect((await app.inject({ method: 'GET', url: `${url}/content`, headers: guest })).statusCode).toBe(200);
            const initial = await app.inject({ method: 'GET', url: `${url}/comments`, headers: guest });
            expect(initial.statusCode, initial.body).toBe(200);
            const guestActorId: string = initial.json().guestActorId;
            const targets: string[] = [];
            const privateTokens: string[] = [];
            const reaction: MessageReactionV1 = { kind: 'unicode', emoji: '👍' };
            for (const text of ['First page', 'Second page']) {
                const posted = await app.inject({ method: 'POST', url: `${url}/comments`, headers: guest, payload: {
                    localId: crypto.randomUUID(), content: await sealed({ v: 1, parts: [{ t: 'text', text }], publicReview: { name: 'Guest' } }),
                } });
                expect(posted.statusCode, posted.body).toBe(200);
                const targetId: string = posted.json().comment.id;
                targets.push(targetId);
                const share = await db.publicSessionShare.findUniqueOrThrow({ where: { id: link.publicShare.id } });
                if (targets.length === 1) {
                    await db.discussionGrant.create({ data: { discussionId: share.reviewDiscussionId!, principalKind: 'account',
                        accountId: memberId, accessLevel: 'edit', createdByAccountId: ownerId } });
                    if (discussionKey) {
                        const recipient = (await inReadSnapshot(tx => readCurrentAccountResourceRecipientsInTx(tx, [memberId]))).get(memberId)!.recipient;
                        const envelope = await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient }, purpose: 'discussion', dataKey: discussionKey, randomBytes });
                        await db.discussionKeyEnvelope.create({ data: { discussionId: share.reviewDiscussionId!, recipientAccountId: memberId,
                            encryptedDataKey: privacyKit.decodeBase64(envelope.encryptedDataKey),
                            recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint } });
                    }
                }
                for (const actorAccountId of [ownerId, memberId]) {
                    const sealedReaction = await sealMessageReaction({ targetKind: 'discussion_message', targetId, actorId: actorAccountId }, reaction,
                        discussionKey ? { mode: 'e2ee', dataKey: discussionKey, dataEncryptionKey: 'fixture-envelope-unused-for-content' }
                            : { mode: 'plain', dataKey: null, dataEncryptionKey: null });
                    expect(sealedReaction).not.toBeNull();
                    if (!sealedReaction) throw new Error('Account reaction did not seal');
                    const { equalityToken } = sealedReaction;
                    privateTokens.push(equalityToken);
                    expect(await setDiscussionMessageReaction({ discussionId: share.reviewDiscussionId!, messageId: targetId, actorAccountId,
                        authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user' }),
                        request: { operation: 'add', ...sealedReaction } })).toMatchObject({ ok: true });
                }
            }
            const assertPrivate = (body: string) => {
                for (const privateValue of [ownerId, memberId, ...privateTokens]) expect(body).not.toContain(privateValue);
            };
            const readGuestPage = async (suffix = '') => {
                const { result, summary } = await captureSqlTelemetry(() =>
                    app.inject({ method: 'GET', url: `${url}/comments${suffix}`, headers: guest }));
                expect(result.statusCode, result.body).toBe(200);
                const grantReads = summary?.sqlFingerprints?.filter(statement =>
                    statement.verb === 'SELECT' && statement.table === 'PublicShareGuestGrant',
                ).reduce((count, statement) => count + statement.count, 0);
                return { response: result, grantReads };
            };
            const { response: first, grantReads } = await readGuestPage('?limit=1');
            expect(first.json().comments[0]).toMatchObject({ mine: true, guestActorId });
            // The grant admitted for this request already identifies its own guest comment.
            expect(grantReads).toBe(1);
            const second = await app.inject({ method: 'GET', url: `${url}/comments?limit=1&beforeSeq=${first.json().nextBeforeSeq}`, headers: guest });
            expect(second.statusCode, second.body).toBe(200);
            expect([first.json().comments[0].id, second.json().comments[0].id].sort()).toEqual([...targets].sort());
            assertPrivate(first.body);
            assertPrivate(second.body);
            for (const page of [first, second]) expect(page.json().comments[0].reactions).toEqual(expect.arrayContaining([
                expect.objectContaining({ actorId: 'owner', author: 'owner', mine: false }),
                expect.objectContaining({ actorId: 'account', author: 'account', mine: false }),
            ]));
            const review = first.json();
            const client = createPublicShareReviewClient({ origin: link.viewerOrigin, lookupId: link.lookupId, fragmentSecret,
                guestSecret: guest['x-public-share-guest-secret'], encrypted: mode === 'e2ee', consent: false, randomBytes,
                review: { commentMode: review.commentMode, commentVisibility: review.commentVisibility,
                    sealedDiscussionKey: review.sealedDiscussionKey, email: review.email },
                fetch: async (target, options) => {
                    const request = new Request(target, options);
                    const address = new URL(request.url);
                    const response = await app.inject({ method: request.method as 'GET' | 'PUT', url: address.pathname + address.search,
                        headers: { ...Object.fromEntries(request.headers), host: address.host }, ...(request.body ? { payload: await request.text() } : {}) });
                    assertPrivate(response.body);
                    return new Response(response.body, { status: response.statusCode });
                },
            });
            expect(await client.list()).toMatchObject({ ok: true, value: { comments: targets.map(() => ({ reactions: [{ count: 2, mine: false, viewerToken: null }] })) } });
            for (const targetId of targets) {
                const ownToken = deriveMessageReactionEqualityTokenV1({ targetKind: 'discussion_message', targetId, actorId: guestActorId }, reaction, discussionKey);
                const put = async (payload: MessageReactionMutationV1) => {
                    const response = await app.inject({ method: 'PUT', url: `${url}/comments/${targetId}/reactions`, headers: guest, payload });
                    expect(response.statusCode, response.body).toBe(200);
                    assertPrivate(response.body);
                    return response;
                };
                const added = await put({ operation: 'add', equalityToken: ownToken, encryptedPayload: await sealed(reaction) });
                const peopleOrder: string[] = added.json().facts.map((fact: { actorId: string }) => fact.actorId);
                expect(added.json().facts).toEqual(expect.arrayContaining([expect.objectContaining({ actorId: guestActorId, mine: true, equalityToken: ownToken })]));
                expect(await client.list()).toMatchObject({ ok: true, value: { comments: expect.arrayContaining([expect.objectContaining({ id: targetId,
                    reactions: [{ key: messageReactionKey(reaction), reaction, count: 3, mine: true, viewerToken: ownToken, people: [
                        { actorId: 'owner', author: 'owner', mine: false }, { actorId: 'account', author: 'account', mine: false },
                        { actorId: guestActorId, author: 'guest', mine: true },
                    ].sort((left, right) => peopleOrder.indexOf(left.actorId) - peopleOrder.indexOf(right.actorId)) }],
                })]) } });
                const fire: MessageReactionV1 = { kind: 'unicode', emoji: '🔥' };
                const fireToken = deriveMessageReactionEqualityTokenV1({ targetKind: 'discussion_message', targetId, actorId: guestActorId }, fire, discussionKey);
                await put({ operation: 'add', replacesEqualityToken: ownToken, equalityToken: fireToken, encryptedPayload: await sealed(fire) });
                expect(await client.react(targetId, { operation: 'remove', equalityToken: fireToken })).toMatchObject({ ok: true, value: [{ count: 2, mine: false, viewerToken: null }] });
            }

            const otherGuest = { ...guest, 'x-public-share-guest-secret': 'H'.repeat(43) };
            expect((await app.inject({ method: 'GET', url: `${url}/content`, headers: otherGuest })).statusCode).toBe(200);
            const otherReview = await app.inject({ method: 'GET', url: `${url}/comments`, headers: otherGuest });
            expect(otherReview.statusCode, otherReview.body).toBe(200);
            const otherActorId: string = otherReview.json().guestActorId;
            expect(otherActorId).not.toBe(guestActorId);
            const otherPost = await app.inject({ method: 'POST', url: `${url}/comments`, headers: otherGuest, payload: {
                localId: crypto.randomUUID(), content: await sealed({ v: 1, parts: [{ t: 'text', text: 'Another reviewer' }], publicReview: { name: 'Other guest' } }),
            } });
            expect(otherPost.statusCode, otherPost.body).toBe(200);

            const mixed = await readGuestPage();
            expect(mixed.response.json().comments).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: targets[0], mine: true, guestActorId }),
                expect.objectContaining({ id: otherPost.json().comment.id, mine: false, guestActorId: otherActorId }),
            ]));
            expect(mixed.grantReads).toBe(2);
            assertPrivate(mixed.response.body);
        });
    });

    it('opens a one-use guest link, posts a review, reacts, and reopens without another use', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const { lookupId, viewerOrigin, publicShare } = await createPlainReviewLink(app, owner.id, 1);
            const location = { origin: viewerOrigin, pathname: `/s/${lookupId}`, hash: `#k=${'a'.repeat(43)}` };
            const fetch: typeof globalThis.fetch = async (input, init) => {
                const request = new Request(input, init);
                const url = new URL(request.url);
                const response = await app.inject({
                    method: request.method as 'GET' | 'POST' | 'PUT',
                    url: url.pathname + url.search,
                    headers: { ...Object.fromEntries(request.headers), host: url.host },
                    ...(request.body ? { payload: await request.text() } : {}),
                });
                return new Response(response.body, { status: response.statusCode });
            };
            const guestSecret = () => 'a'.repeat(43);
            const open = () => loadPublicShareViewerContent({ location, fetch, guestSecret });
            const visit = await open();
            expect(visit).toMatchObject({ status: 'ready', title: 'Review', review: { open: { commentMode: 'open' } } });
            if (visit.status !== 'ready' || !visit.review) throw new Error('Review did not open');
            const { open: review, ...context } = visit.review;
            const client = createPublicShareReviewClient({ ...context, origin: viewerOrigin, encrypted: false, review, fetch,
                randomBytes: size => crypto.getRandomValues(new Uint8Array(size)) });
            expect(await client.list()).toMatchObject({ ok: true, value: { comments: [] } });
            const comment = await client.post({ name: 'Ada', text: 'Ready to ship' });
            expect(comment).toMatchObject({ ok: true, value: { mine: true, opened: { text: 'Ready to ship' } } });
            if (!comment.ok) throw new Error('Guest comment was refused');
            expect(await client.react(comment.value.id, { operation: 'add', reaction: { kind: 'unicode', emoji: '👍' } }))
                .toMatchObject({ ok: true, value: [{ count: 1, mine: true, reaction: { kind: 'unicode', emoji: '👍' } }] });
            expect(await open()).toMatchObject({ status: 'ready', review: { open: { commentMode: 'open' } } });
            expect(await client.list()).toMatchObject({ ok: true, value: { comments: [{ id: comment.value.id,
                reactions: [{ count: 1, mine: true }] }] } });
            expect(await loadPublicShareViewerContent({ location, fetch, guestSecret: () => 'b'.repeat(43) }))
                .toEqual({ status: 'unavailable' });
            expect((await app.inject({ method: 'DELETE', url: `/v1/public-shares/${publicShare.id}`,
                headers: { 'x-test-user-id': owner.id } })).statusCode).toBe(200);
            expect(await client.list()).toEqual({ ok: false, failure: 'unavailable' });
        });
    });

    it.each(['guest', 'owner'] as const)('erases only the deleted comment reactions through %s deletion, atomically', async actor => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const { artifactId, lookupId, publicShare, viewerOrigin } = await createPlainReviewLink(app, owner.id);
            const url = `/v1/public-shares/${lookupId}`;
            const guest = { host: new URL(viewerOrigin).host, 'x-public-share-guest-secret': 'F'.repeat(43) };
            const ownerHeaders = { 'x-test-user-id': owner.id };
            expect((await app.inject({ method: 'GET', url: `${url}/content`, headers: guest })).statusCode).toBe(200);
            const guestActorId: string = (await app.inject({ method: 'GET', url: `${url}/comments`, headers: guest })).json().guestActorId;
            const targets: string[] = [];
            for (const text of ['Delete me', 'Sibling', 'Hidden']) {
                const posted = await app.inject({ method: 'POST', url: `${url}/comments`, headers: guest,
                    payload: { localId: crypto.randomUUID(), content: { t: 'plain', v: {
                        v: 1, parts: [{ t: 'text', text }], publicReview: { name: 'Guest' },
                    } } } });
                expect(posted.statusCode, posted.body).toBe(200);
                const targetId: string = posted.json().comment.id;
                targets.push(targetId);
                const share = await db.publicSessionShare.findUniqueOrThrow({ where: { id: publicShare.id } });
                const reaction: MessageReactionV1 = { kind: 'unicode', emoji: '👍' };
                const equalityToken = (actorId: string) => deriveMessageReactionEqualityTokenV1({
                    targetKind: 'discussion_message', targetId, actorId,
                }, reaction, null);
                expect(await setDiscussionMessageReaction({ discussionId: share.reviewDiscussionId!, messageId: targetId,
                    actorAccountId: owner.id, authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user' }),
                    request: { operation: 'add', equalityToken: equalityToken(owner.id), encryptedPayload: { t: 'plain', v: reaction } },
                })).toMatchObject({ ok: true });
                const reacted = await app.inject({ method: 'PUT', url: `${url}/comments/${targetId}/reactions`, headers: guest,
                    payload: { operation: 'add', equalityToken: equalityToken(guestActorId), encryptedPayload: { t: 'plain', v: reaction } } });
                expect(reacted.statusCode, reacted.body).toBe(200);
            }
            const [deletedId, siblingId, hiddenId] = targets as [string, string, string];
            const hidden = await app.inject({ method: 'PATCH',
                url: `/v1/public-shares/${publicShare.id}/review-comments/${hiddenId}`, headers: ownerHeaders,
                payload: { artifactId, hidden: true } });
            expect(hidden.statusCode, hidden.body).toBe(200);
            const reactionTargets = async () => ({
                account: (await db.messageReaction.findMany({ where: { targetKind: 'discussion_message', targetId: { in: targets } },
                    select: { targetId: true }, orderBy: { targetId: 'asc' } })).map(row => row.targetId),
                guest: (await db.publicShareGuestReaction.findMany({ where: { targetId: { in: targets } },
                    select: { targetId: true }, orderBy: { targetId: 'asc' } })).map(row => row.targetId),
            });
            const allTargets = [...targets].sort();
            expect(await reactionTargets()).toEqual({ account: allTargets, guest: allTargets });
            const share = await db.publicSessionShare.findUniqueOrThrow({ where: { id: publicShare.id } });
            await expect(inTx(async tx => {
                expect(await changePublicReviewDiscussionMessageInTx(tx, {
                    discussionId: share.reviewDiscussionId!, where: { id: deletedId }, change: { kind: 'delete' },
                })).toMatchObject({ ok: true });
                throw new Error('test deletion rollback');
            })).rejects.toThrow('test deletion rollback');
            expect(await db.discussionMessage.findUnique({ where: { id: deletedId } })).not.toBeNull();
            expect(await reactionTargets()).toEqual({ account: allTargets, guest: allTargets });

            const deleted = await app.inject(actor === 'guest'
                ? { method: 'DELETE', url: `${url}/comments/${deletedId}`, headers: guest }
                : { method: 'DELETE', url: `/v1/public-shares/${publicShare.id}/review-comments/${deletedId}`,
                    headers: ownerHeaders, payload: { artifactId } });
            expect(deleted.statusCode, deleted.body).toBe(200);
            expect(PublicShareReviewMutationResultV1Schema.parse(deleted.json())).toEqual({ success: true });
            expect(await db.discussionMessage.findUnique({ where: { id: deletedId } })).toBeNull();
            const retained = [siblingId, hiddenId].sort();
            expect(await reactionTargets()).toEqual({ account: retained, guest: retained });
        });
    });

    it('lets a guest add, replace, and remove plain reactions and projects them alongside owner reactions', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        await withAuthenticatedTestApp(app => {
            registerDiscussionRoutes(app);
            publicShareRoutes(app);
        }, async app => {
            const { artifactId, lookupId, publicShare, viewerOrigin } = await createPlainReviewLink(app, owner.id);
            const url = `/v1/public-shares/${lookupId}`;
            const guestA = { host: new URL(viewerOrigin).host, 'x-public-share-guest-secret': 'A'.repeat(43) };
            const guestB = { host: new URL(viewerOrigin).host, 'x-public-share-guest-secret': 'B'.repeat(43) };

            expect((await app.inject({ method: 'GET', url: `${url}/content`, headers: guestA })).statusCode).toBe(200);
            expect((await app.inject({ method: 'GET', url: `${url}/content`, headers: guestB })).statusCode).toBe(200);

            const posted = await app.inject({
                method: 'POST',
                url: `${url}/comments`,
                headers: guestA,
                payload: {
                    localId: crypto.randomUUID(),
                    content: {
                        t: 'plain',
                        v: { v: 1, parts: [{ t: 'text', text: 'Ship it' }], publicReview: { name: 'Ada' } },
                    },
                },
            });
            expect(posted.statusCode, posted.body).toBe(200);
            const commentId: string = posted.json().comment.id;

            const commentsA0 = await app.inject({ method: 'GET', url: `${url}/comments`, headers: guestA });
            expect(commentsA0.statusCode, commentsA0.body).toBe(200);
            const guestAActorId: string = commentsA0.json().guestActorId;
            expect(typeof guestAActorId).toBe('string');
            expect(guestAActorId.length).toBeGreaterThan(0);

            // Owner adds an authenticated MessageReaction on the same Discussion message
            const shareRow = await db.publicSessionShare.findUniqueOrThrow({ where: { id: publicShare.id } });
            const ownerReaction: MessageReactionV1 = { kind: 'unicode', emoji: '🎉' };
            const ownerToken = deriveMessageReactionEqualityTokenV1(
                { targetKind: 'discussion_message', targetId: commentId, actorId: owner.id },
                ownerReaction,
                null,
            );
            const ownerReacted = await setDiscussionMessageReaction({
                discussionId: shareRow.reviewDiscussionId!,
                messageId: commentId,
                actorAccountId: owner.id,
                authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user' }),
                request: {
                    operation: 'add',
                    equalityToken: ownerToken,
                    encryptedPayload: { t: 'plain', v: ownerReaction },
                },
            });
            expect(ownerReacted).toMatchObject({ ok: true });

            // Guest A adds 👍
            const thumbsUp: MessageReactionV1 = { kind: 'unicode', emoji: '👍' };
            const thumbsUpToken = deriveMessageReactionEqualityTokenV1(
                { targetKind: 'discussion_message', targetId: commentId, actorId: guestAActorId },
                thumbsUp,
                null,
            );

            // Wrong equality token is rejected with typed 400
            const badToken = await app.inject({
                method: 'PUT',
                url: `${url}/comments/${commentId}/reactions`,
                headers: guestA,
                payload: {
                    operation: 'add',
                    equalityToken: ownerToken,
                    encryptedPayload: { t: 'plain', v: thumbsUp },
                },
            });
            expect(badToken.statusCode, badToken.body).toBe(400);
            expect(badToken.json()).toEqual({ error: 'reaction_equality_token_mismatch' });

            // Add 👍
            const added = await app.inject({
                method: 'PUT',
                url: `${url}/comments/${commentId}/reactions`,
                headers: guestA,
                payload: {
                    operation: 'add',
                    equalityToken: thumbsUpToken,
                    encryptedPayload: { t: 'plain', v: thumbsUp },
                },
            });
            expect(added.statusCode, added.body).toBe(200);
            expect(added.json().facts).toEqual(expect.arrayContaining([
                expect.objectContaining({
                    targetKind: 'discussion_message',
                    targetId: commentId,
                    actorId: guestAActorId,
                    equalityToken: thumbsUpToken,
                    encryptedPayload: { t: 'plain', v: thumbsUp },
                    mine: true,
                }),
                expect.objectContaining({
                    targetKind: 'discussion_message',
                    targetId: commentId,
                    actorId: 'owner',
                    author: 'owner',
                    encryptedPayload: { t: 'plain', v: ownerReaction },
                    mine: false,
                }),
            ]));

            const discussionId = shareRow.reviewDiscussionId!;
            const headers = { 'x-test-user-id': owner.id, accept: DISCUSSION_MESSAGE_REACTIONS_ACCEPT_V1 };
            const messagesUrl = `/v1/discussions/${discussionId}/messages`;
            const page = await app.inject({ method: 'GET', url: messagesUrl, headers });
            const exact = await app.inject({ method: 'POST', url: '/v1/discussions/messages/read', headers,
                payload: { messages: [{ discussionId, messageId: commentId }] } });
            const guestFact = expect.objectContaining({ actorId: guestAActorId, equalityToken: thumbsUpToken, guest: true });
            const ownerFact = expect.objectContaining({ actorId: owner.id, equalityToken: ownerToken });
            expect(page.statusCode, page.body).toBe(200);
            expect(exact.statusCode, exact.body).toBe(200);
            expect.soft(page.json().messages.find((message: { id: string }) => message.id === commentId)?.reactions)
                .toEqual(expect.arrayContaining([guestFact, ownerFact]));
            expect.soft(exact.json().discussions[0]?.messages[0]?.reactions)
                .toEqual(expect.arrayContaining([guestFact, ownerFact]));
            const ownerRemoved = await app.inject({ method: 'PUT', url: `${messagesUrl}/${commentId}/reactions`,
                headers, payload: { operation: 'remove', equalityToken: ownerToken } });
            expect(ownerRemoved.statusCode, ownerRemoved.body).toBe(200);
            expect.soft(ownerRemoved.json().facts).toEqual([guestFact]);
            const ownerAdded = await app.inject({ method: 'PUT', url: `${messagesUrl}/${commentId}/reactions`,
                headers, payload: { operation: 'add', equalityToken: ownerToken, encryptedPayload: { t: 'plain', v: ownerReaction } } });
            expect(ownerAdded.statusCode, ownerAdded.body).toBe(200);
            expect.soft(ownerAdded.json().facts).toEqual(expect.arrayContaining([guestFact, ownerFact]));

            // Guest A sees mine: true on own reaction and mine: false on owner reaction
            const commentsA1 = await app.inject({ method: 'GET', url: `${url}/comments`, headers: guestA });
            expect(commentsA1.statusCode, commentsA1.body).toBe(200);
            expect(commentsA1.json().comments[0].reactions).toEqual(expect.arrayContaining([
                expect.objectContaining({ actorId: guestAActorId, equalityToken: thumbsUpToken, mine: true }),
                expect.objectContaining({ actorId: 'owner', author: 'owner', mine: false }),
            ]));

            // Who reacted: the owner, or the guest whose comment carries the same reaction identity
            expect(commentsA1.json().comments[0].guestActorId).toBe(guestAActorId);
            expect(commentsA1.json().comments[0].reactions.map((fact: { actorId: string; author: string }) => [fact.actorId, fact.author]))
                .toEqual(expect.arrayContaining([[guestAActorId, 'guest'], ['owner', 'owner']]));

            // Guest B sees mine: false on both reactions
            const commentsB1 = await app.inject({ method: 'GET', url: `${url}/comments`, headers: guestB });
            expect(commentsB1.statusCode, commentsB1.body).toBe(200);
            expect(commentsB1.json().comments[0].reactions).toEqual(expect.arrayContaining([
                expect.objectContaining({ actorId: guestAActorId, equalityToken: thumbsUpToken, mine: false }),
                expect.objectContaining({ actorId: 'owner', author: 'owner', mine: false }),
            ]));

            // The owner projection includes the guest identity and marks only the owner's reaction as theirs.
            const ownerCommentsUrl = `/v1/public-shares/${publicShare.id}/review-comments?artifactId=${artifactId}`;
            const ownerComments = await app.inject({
                method: 'GET', url: ownerCommentsUrl, headers: { 'x-test-user-id': owner.id },
            });
            expect(ownerComments.statusCode, ownerComments.body).toBe(200);
            expect(ownerComments.json().comments[0]).toMatchObject({ id: commentId, guestActorId: guestAActorId });
            const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
            const refusedComments = await app.inject({
                method: 'GET', url: ownerCommentsUrl, headers: { 'x-test-user-id': outsider.id },
            });
            expect(refusedComments.statusCode, refusedComments.body).toBe(403);
            expect(refusedComments.json()).not.toHaveProperty('comments');
            expect(ownerComments.json().comments[0].reactions).toEqual(expect.arrayContaining([
                expect.objectContaining({ actorId: guestAActorId, equalityToken: thumbsUpToken, guest: true, mine: false }),
                expect.objectContaining({ actorId: owner.id, equalityToken: ownerToken, mine: true }),
            ]));
            const sibling = await app.inject({
                method: 'POST', url: `${url}/comments`, headers: guestB,
                payload: { localId: crypto.randomUUID(), content: { t: 'plain', v: {
                    v: 1, parts: [{ t: 'text', text: 'Another comment' }], publicReview: { name: 'Bea' },
                } } },
            });
            expect(sibling.statusCode, sibling.body).toBe(200);
            const { seq } = await db.discussionMessage.findUniqueOrThrow({ where: { id: commentId }, select: { seq: true } });
            const exactOwnerComment = await app.inject({
                method: 'GET',
                url: `/v1/public-shares/${publicShare.id}/review-comments?artifactId=${artifactId}&messageSeq=${seq}`,
                headers: { 'x-test-user-id': owner.id },
            });
            expect(exactOwnerComment.statusCode, exactOwnerComment.body).toBe(200);
            expect(exactOwnerComment.json()).toMatchObject({
                nextBeforeSeq: null, comments: [{ id: commentId, guestActorId: guestAActorId, reactions: expect.arrayContaining([
                    expect.objectContaining({ actorId: guestAActorId, equalityToken: thumbsUpToken, mine: false }),
                    expect.objectContaining({ actorId: owner.id, equalityToken: ownerToken, mine: true }),
                ]) }],
            });

            // Guest A replaces 👍 with 🔥
            const fire: MessageReactionV1 = { kind: 'unicode', emoji: '🔥' };
            const fireToken = deriveMessageReactionEqualityTokenV1(
                { targetKind: 'discussion_message', targetId: commentId, actorId: guestAActorId },
                fire,
                null,
            );
            const putGuestReaction = (request: MessageReactionMutationV1) =>
                app.inject({ method: 'PUT', url: `${url}/comments/${commentId}/reactions`, headers: guestA, payload: request });
            const fireAdd = { operation: 'add', equalityToken: fireToken,
                encryptedPayload: { t: 'plain', v: fire } } as const;
            const foreignSource = await putGuestReaction({ ...fireAdd, replacesEqualityToken: ownerToken });
            expect(foreignSource.statusCode, foreignSource.body).toBe(409);
            expect(foreignSource.json()).toStrictEqual({ error: 'reaction_replacement_source_missing' });

            const replaced = await putGuestReaction({ ...fireAdd, replacesEqualityToken: thumbsUpToken });
            expect(replaced.statusCode, replaced.body).toBe(200);
            expect(replaced.json().facts.some((f: { equalityToken: string }) => f.equalityToken === thumbsUpToken)).toBe(false);
            expect(replaced.json().facts).toEqual(expect.arrayContaining([
                expect.objectContaining({ actorId: guestAActorId, equalityToken: fireToken, mine: true }),
                expect.objectContaining({ actorId: 'owner', author: 'owner', mine: false }),
            ]));

            // Guest A removes 🔥
            const removed = await app.inject({
                method: 'PUT',
                url: `${url}/comments/${commentId}/reactions`,
                headers: guestA,
                payload: {
                    operation: 'remove',
                    equalityToken: fireToken,
                },
            });
            expect(removed.statusCode, removed.body).toBe(200);
            expect(removed.json().facts.some((f: { actorId: string }) => f.actorId === guestAActorId)).toBe(false);
            expect(removed.json().facts).toEqual([
                expect.objectContaining({ actorId: 'owner', author: 'owner', mine: false }),
            ]);
            const reopened = await app.inject({ method: 'GET', url: messagesUrl, headers });
            expect(reopened.statusCode, reopened.body).toBe(200);
            expect(reopened.json().messages.find((message: { id: string }) => message.id === commentId)?.reactions)
                .toEqual([ownerFact]);

            const restored = await putGuestReaction(fireAdd);
            expect(restored.statusCode, restored.body).toBe(200);
            const restoredGuestFact = expect.objectContaining({ actorId: guestAActorId, equalityToken: fireToken,
                encryptedPayload: { t: 'plain', v: fire }, guest: true });

            const member = await db.account.create({ data: { encryptionMode: 'plain', publicKey: crypto.randomUUID() } });
            await makeShareEligibleForTest(owner.id, member.id);
            const discussionUrl = `/v1/discussions/${discussionId}`;
            const invited = await app.inject({ method: 'POST', url: `${discussionUrl}/participants/invite`, headers,
                payload: { participant: { kind: 'account', accountId: member.id } } });
            expect(invited.statusCode, invited.body).toBe(200);

            const assertReviewRead = async (viewer: string, facts: unknown, phase: string) => {
                const viewerHeaders = { ...headers, 'x-test-user-id': viewer };
                const page = await app.inject({ method: 'GET', url: messagesUrl, headers: viewerHeaders });
                const exact = await app.inject({ method: 'POST', url: '/v1/discussions/messages/read', headers: viewerHeaders,
                    payload: { messages: [{ discussionId, messageId: commentId }] } });
                expect(page.statusCode, page.body).toBe(200);
                expect(exact.statusCode, exact.body).toBe(200);
                expect.soft(page.json().messages.find((message: { id: string }) => message.id === commentId)?.reactions,
                    `messages (${phase})`).toEqual(facts);
                expect.soft(exact.json().discussions[0]?.messages[0]?.reactions, `messages/read (${phase})`).toEqual(facts);
            };
            await assertReviewRead(member.id, [ownerFact], 'invited member');

            const transferred = await app.inject({ method: 'PUT', url: `${discussionUrl}/owner`, headers,
                payload: { accountId: member.id, e2ee: null } });
            expect(transferred.statusCode, transferred.body).toBe(200);
            expect(transferred.json()).toMatchObject({ changed: true });
            await assertReviewRead(member.id, [ownerFact], 'new Discussion owner');
            await assertReviewRead(owner.id, [ownerFact, restoredGuestFact], 'document owner after transfer');

            const memberToken = deriveMessageReactionEqualityTokenV1(
                { targetKind: 'discussion_message', targetId: commentId, actorId: member.id }, fire, null,
            );
            const memberHeaders = { ...headers, 'x-test-user-id': member.id };
            const mutationUrl = `${messagesUrl}/${commentId}/reactions`;
            const memberAdded = await app.inject({ method: 'PUT', url: mutationUrl, headers: memberHeaders,
                payload: { operation: 'add', equalityToken: memberToken, encryptedPayload: { t: 'plain', v: fire } } });
            expect(memberAdded.statusCode, memberAdded.body).toBe(200);
            const memberFact = expect.objectContaining({ actorId: member.id, equalityToken: memberToken });
            expect.soft(memberAdded.json().facts, 'new Discussion owner mutation').toEqual([ownerFact, memberFact]);
            const ownerReadded = await app.inject({ method: 'PUT', url: mutationUrl, headers,
                payload: { operation: 'add', equalityToken: ownerToken, encryptedPayload: { t: 'plain', v: ownerReaction } } });
            expect(ownerReadded.statusCode, ownerReadded.body).toBe(200);
            expect.soft(ownerReadded.json().facts, 'document owner mutation after transfer')
                .toEqual(expect.arrayContaining([ownerFact, memberFact, restoredGuestFact]));

            await db.publicSessionShare.update({ where: { id: publicShare.id }, data: { expiresAt: new Date(0) } });
            const closed = await app.inject({ method: 'GET', url: `${url}/content`, headers: guestA });
            expect(closed.statusCode).toBe(404);
            await assertReviewRead(owner.id, expect.arrayContaining([ownerFact, memberFact, restoredGuestFact]), 'document owner after link expiry');
        });
    });

    it('lets a guest add, replace, and remove E2EE reactions and cascades on link deletion', async () => {
        const owner = await createRotatedE2eeAccount({ seed: 224 });
        const ownerId = owner.accountId;
        const recipient = (await inReadSnapshot(tx => readCurrentAccountResourceRecipientsInTx(tx, [ownerId]))).get(ownerId)!.recipient;
        const artifactId = crypto.randomUUID();
        const lookupId = crypto.randomUUID();
        const fragmentSecret = 'a'.repeat(43);
        const artifactKey = crypto.getRandomValues(new Uint8Array(32));
        const discussionKey = crypto.getRandomValues(new Uint8Array(32));
        const randomBytes = (size: number) => crypto.getRandomValues(new Uint8Array(size));
        const artifactEnvelope = await sealAccountRecipientDataKey({
            recipient: { kind: 'other', recipient }, purpose: 'artifact', dataKey: artifactKey, randomBytes,
        });
        const discussionEnvelope = await sealAccountRecipientDataKey({
            recipient: { kind: 'other', recipient }, purpose: 'discussion', dataKey: discussionKey, randomBytes,
        });
        const header = { kind: 'design_preview.v1', title: 'Encrypted Review' };
        expect(await createArtifact({
            artifactId,
            actorUserId: ownerId,
            kind: tryDeriveArtifactStoredKindV1(header),
            header: await sealSessionDataKeyBundleV0(header, artifactKey),
            body: await sealSessionDataKeyBundleV0({ body: 'Encrypted' }, artifactKey),
            dataEncryptionKey: privacyKit.decodeBase64(artifactEnvelope.encryptedDataKey),
            expectedOwnerContentPublicKeyFingerprint: artifactEnvelope.recipientContentPublicKeyFingerprint,
        })).toMatchObject({ ok: true });

        const sealed = async (value: unknown) => ({
            t: 'encrypted' as const,
            c: privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(value, discussionKey)),
        });
        const wrapGuest = (dataKey: Uint8Array) => sealPublicShareDataKeyV1({ dataKey, secret: fragmentSecret, randomBytes });

        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const ownerHeaders = { 'x-test-user-id': ownerId };
            const reviewKeys = {
                sealedDiscussionKey: wrapGuest(discussionKey),
                dataEncryptionKey: discussionEnvelope.encryptedDataKey,
                expectedOwnerContentPublicKeyFingerprint: discussionEnvelope.recipientContentPublicKeyFingerprint,
                titleContent: await sealed({ v: 1, title: 'Review' }),
            };
            const created = await app.inject({
                method: 'POST',
                url: '/v1/public-shares',
                headers: ownerHeaders,
                payload: {
                    subject: { kind: 'artifact', id: artifactId },
                    lookupId,
                    keyDerivation: 'fragment_v1',
                    encryptedDataKey: wrapGuest(artifactKey),
                    commentMode: 'open',
                    commentVisibility: 'everyone',
                    reviewKeys,
                },
            });
            expect(created.statusCode, created.body).toBe(200);
            const { publicShare, viewerOrigin } = StoredContentPublicShareCreateResponseV1Schema.parse(created.json());
            const url = `/v1/public-shares/${lookupId}`;
            const guestA = { host: new URL(viewerOrigin).host, 'x-public-share-guest-secret': 'C'.repeat(43) };

            expect((await app.inject({ method: 'GET', url: `${url}/content`, headers: guestA })).statusCode).toBe(200);
            const posted = await app.inject({
                method: 'POST',
                url: `${url}/comments`,
                headers: guestA,
                payload: {
                    localId: crypto.randomUUID(),
                    content: await sealed({ v: 1, parts: [{ t: 'text', text: 'Secret note' }], publicReview: { name: 'Ada' } }),
                },
            });
            expect(posted.statusCode, posted.body).toBe(200);
            const commentId: string = posted.json().comment.id;

            const comments0 = await app.inject({ method: 'GET', url: `${url}/comments`, headers: guestA });
            const guestActorId: string = comments0.json().guestActorId;

            const heart: MessageReactionV1 = { kind: 'unicode', emoji: '❤️' };
            const heartToken = deriveMessageReactionEqualityTokenV1(
                { targetKind: 'discussion_message', targetId: commentId, actorId: guestActorId },
                heart,
                discussionKey,
            );
            const heartPayload = await sealed(heart);

            // Plain payload rejected on E2EE link with typed 409
            const wrongMode = await app.inject({
                method: 'PUT',
                url: `${url}/comments/${commentId}/reactions`,
                headers: guestA,
                payload: {
                    operation: 'add',
                    equalityToken: heartToken,
                    encryptedPayload: { t: 'plain', v: heart },
                },
            });
            expect(wrongMode.statusCode, wrongMode.body).toBe(409);
            expect(wrongMode.json()).toEqual({ error: 'reaction_content_mode_mismatch' });

            // Add encrypted reaction
            const added = await app.inject({
                method: 'PUT',
                url: `${url}/comments/${commentId}/reactions`,
                headers: guestA,
                payload: {
                    operation: 'add',
                    equalityToken: heartToken,
                    encryptedPayload: heartPayload,
                },
            });
            expect(added.statusCode, added.body).toBe(200);
            expect(added.json().facts).toEqual([
                expect.objectContaining({
                    targetKind: 'discussion_message',
                    targetId: commentId,
                    actorId: guestActorId,
                    equalityToken: heartToken,
                    encryptedPayload: heartPayload,
                    mine: true,
                }),
            ]);

            // Comments projection includes encrypted reaction with mine: true
            const comments1 = await app.inject({ method: 'GET', url: `${url}/comments`, headers: guestA });
            expect(comments1.statusCode, comments1.body).toBe(200);
            expect(comments1.json().comments[0].reactions).toEqual([
                expect.objectContaining({
                    actorId: guestActorId,
                    equalityToken: heartToken,
                    encryptedPayload: heartPayload,
                    mine: true,
                }),
            ]);

            expect(await db.publicShareGuestReaction.count({ where: { targetId: commentId } })).toBe(1);

            // Deleting/revoking the public share cascades PublicShareGuestGrant -> PublicShareGuestReaction
            const deleted = await app.inject({
                method: 'DELETE',
                url: `/v1/public-shares/${publicShare.id}`,
                headers: ownerHeaders,
            });
            expect(deleted.statusCode, deleted.body).toBe(200);
            expect(await db.publicShareGuestGrant.count({ where: { publicShareId: publicShare.id } })).toBe(0);
            expect(await db.publicShareGuestReaction.count({ where: { targetId: commentId } })).toBe(0);
        });
    });

    it('refuses guest reaction mutations when commentMode is view_only or off, or when target message is outside this link Discussion', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        await withAuthenticatedTestApp(publicShareRoutes, async app => {
            const ownerHeaders = { 'x-test-user-id': owner.id };
            const link1 = await createPlainReviewLink(app, owner.id);
            const link2 = await createPlainReviewLink(app, owner.id);

            const url1 = `/v1/public-shares/${link1.lookupId}`;
            const url2 = `/v1/public-shares/${link2.lookupId}`;
            const guest1 = { host: new URL(link1.viewerOrigin).host, 'x-public-share-guest-secret': 'D'.repeat(43) };
            const guest2 = { host: new URL(link2.viewerOrigin).host, 'x-public-share-guest-secret': 'E'.repeat(43) };

            expect((await app.inject({ method: 'GET', url: `${url1}/content`, headers: guest1 })).statusCode).toBe(200);
            expect((await app.inject({ method: 'GET', url: `${url2}/content`, headers: guest2 })).statusCode).toBe(200);

            const postComment = (url: string, headers: typeof guest1) => app.inject({
                method: 'POST',
                url: `${url}/comments`,
                headers,
                payload: {
                    localId: crypto.randomUUID(),
                    content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Comment' }], publicReview: { name: 'Guest' } } },
                },
            });
            const comment1Id: string = (await postComment(url1, guest1)).json().comment.id;
            const comment2Id: string = (await postComment(url2, guest2)).json().comment.id;

            const guest1ActorId: string = (await app.inject({ method: 'GET', url: `${url1}/comments`, headers: guest1 })).json().guestActorId;
            const reaction: MessageReactionV1 = { kind: 'unicode', emoji: '👍' };
            const makePayload = (targetId: string) => ({
                operation: 'add' as const,
                equalityToken: deriveMessageReactionEqualityTokenV1(
                    { targetKind: 'discussion_message', targetId, actorId: guest1ActorId },
                    reaction,
                    null,
                ),
                encryptedPayload: { t: 'plain' as const, v: reaction },
            });

            // Foreign message ID from link2's Discussion is refused on link1
            const foreign = await app.inject({
                method: 'PUT',
                url: `${url1}/comments/${comment2Id}/reactions`,
                headers: guest1,
                payload: makePayload(comment2Id),
            });
            expect(foreign.statusCode, foreign.body).toBe(404);
            expect(foreign.json()).toEqual({ error: 'discussion_not_found' });

            // Switch link1 to view_only -> refuses guest reaction mutation with typed 403
            expect((await app.inject({
                method: 'PATCH',
                url: `/v1/public-shares/${link1.publicShare.id}`,
                headers: ownerHeaders,
                payload: { artifactId: link1.artifactId, commentMode: 'view_only' },
            })).statusCode).toBe(200);

            const viewOnly = await app.inject({
                method: 'PUT',
                url: `${url1}/comments/${comment1Id}/reactions`,
                headers: guest1,
                payload: makePayload(comment1Id),
            });
            expect(viewOnly.statusCode, viewOnly.body).toBe(403);
            expect(viewOnly.json()).toEqual({ error: 'public_share_comments_disabled' });

            // Switch link1 to off -> refuses guest reaction mutation with typed 403
            expect((await app.inject({
                method: 'PATCH',
                url: `/v1/public-shares/${link1.publicShare.id}`,
                headers: ownerHeaders,
                payload: { artifactId: link1.artifactId, commentMode: 'off' },
            })).statusCode).toBe(200);

            const off = await app.inject({
                method: 'PUT',
                url: `${url1}/comments/${comment1Id}/reactions`,
                headers: guest1,
                payload: makePayload(comment1Id),
            });
            expect(off.statusCode, off.body).toBe(403);
            expect(off.json()).toEqual({ error: 'public_share_comments_disabled' });
        });
    });
});
