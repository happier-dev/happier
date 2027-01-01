import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent, openSessionDataKeyBundleV0,
    sealPublicShareDataKeyV1, sealSessionDataKeyBundleV0,
} from '@happier-dev/protocol';
import { tryDeriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import {
    buildDiscussionMutationRequestBodyV1, DISCUSSION_HTTP_PATHS_V1, DiscussionCreateResponseV1Schema,
    DiscussionDetailsResponseV1Schema, DiscussionListResponseV1Schema, DiscussionMessagesResponseV1Schema, DiscussionPostDefaultResponderResponseV1Schema,
} from '@happier-dev/protocol/discussions/api';
import type { DiscussionMessageContentV1 } from '@happier-dev/protocol/discussions/content';
import { DISCUSSION_UPLOAD_CONTENT_TYPE_V1 } from '@happier-dev/transfers';
import {
    computeDiscussionGuestPassOnContentVersionV1, deriveDiscussionMutationEqualityTagV1,
    serializeDiscussionMutationEqualityIntentV1, type DiscussionGuestPassOnSourceV1,
} from '@happier-dev/protocol/discussions/equality';
import {
    DISCUSSION_AUDIENCE_ACCEPT_V1, DISCUSSION_REVIEWED_AUDIENCE_HEADER_V1, DiscussionParticipantsListResponseV1Schema,
} from '@happier-dev/protocol/discussions/participants';
import {
    PublicShareReviewCommentResultV1Schema, PublicShareReviewOwnerCommentsV1Schema, StoredContentPublicShareCreateResponseV1Schema,
} from '@happier-dev/protocol/sharing/storedContentPublicShareV1';

import { registerDiscussionRoutes } from '@/app/api/routes/discussions/registerDiscussionRoutes';
import { publicShareRoutes } from '@/app/api/routes/share/publicShareRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { db } from '@/storage/db';
import { createEnrolledE2eeFixtureAccount, sealResourceRecipientEnvelopeFixture } from '@/testkit/accountEncryption';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';

const randomBytes = (size: number) => crypto.getRandomValues(new Uint8Array(size));

async function storeContent(value: unknown, key: Uint8Array | undefined) {
    return key ? { t: 'encrypted' as const, c: encodeBase64(await sealSessionDataKeyBundleV0(value, key)) }
        : { t: 'plain' as const, v: value };
}

function discussionPath(path: string, discussionId: string) {
    return path.replace(':discussionId', discussionId);
}

async function accountHeaders(accountId: string) {
    const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user', signIn: 'new' });
    return { authorization: `Bearer ${token}` };
}

describe('passing a public review comment into a private Discussion', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-guest-pass-on-', initAuth: true, initEncrypt: true, initFiles: true,
            env: {
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                HAPPIER_FEATURE_SESSIONS__ENABLED: '1',
                HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1',
                HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test',
                HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN: 'preview.example.org',
                HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER: '1',
            },
        });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it.each(['plain', 'e2ee'] as const)('publishes the chosen %s comment exactly once without changing either guest view', async (mode) => {
        const owner = mode === 'e2ee' ? await createEnrolledE2eeFixtureAccount() : await db.account.create({ data: { encryptionMode: mode } });
        const artifactId = crypto.randomUUID();
        const lookupId = crypto.randomUUID();
        const header = { kind: 'design_preview.v1', title: 'Review' };
        const asset = { body: 'Photos for review' };
        const keys = mode === 'e2ee' ? { artifact: randomBytes(32), review: randomBytes(32), destination: randomBytes(32) } : undefined;
        const fragmentSecret = 'a'.repeat(43);
        const wrapGuest = (dataKey: Uint8Array) => sealPublicShareDataKeyV1({ dataKey, secret: fragmentSecret, randomBytes });
        const artifactEnvelope = keys && await sealResourceRecipientEnvelopeFixture(owner.id, 'artifact', keys.artifact);
        const reviewEnvelope = keys && await sealResourceRecipientEnvelopeFixture(owner.id, 'discussion', keys.review);
        const destinationEnvelope = keys && await sealResourceRecipientEnvelopeFixture(owner.id, 'discussion', keys.destination);
        const artifact = await createArtifact({
            actorUserId: owner.id, artifactId, kind: tryDeriveArtifactStoredKindV1(header),
            header: keys ? await sealSessionDataKeyBundleV0(header, keys.artifact) : decodeBase64(encodePlainArtifactStoredContent(header)),
            body: keys ? await sealSessionDataKeyBundleV0(asset, keys.artifact) : decodeBase64(encodePlainArtifactStoredContent(asset)),
            dataEncryptionKey: decodeBase64(artifactEnvelope?.encryptedDataKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER),
            expectedOwnerContentPublicKeyFingerprint: artifactEnvelope?.recipientContentPublicKeyFingerprint,
        });
        expect(artifact).toMatchObject({ ok: true });
        const ownerHeaders = await accountHeaders(owner.id);

        await withAuthenticatedTestApp(app => {
            publicShareRoutes(app);
            registerDiscussionRoutes(app);
        }, async app => {
            const issued = await app.inject({
                method: 'POST', url: '/v1/public-shares', headers: ownerHeaders,
                payload: {
                    subject: { kind: 'artifact', id: artifactId }, lookupId, keyDerivation: 'fragment_v1', commentMode: 'open',
                    ...(keys && reviewEnvelope ? {
                        encryptedDataKey: wrapGuest(keys.artifact),
                        reviewKeys: {
                            sealedDiscussionKey: wrapGuest(keys.review),
                            dataEncryptionKey: reviewEnvelope.encryptedDataKey,
                            expectedOwnerContentPublicKeyFingerprint: reviewEnvelope.recipientContentPublicKeyFingerprint,
                            titleContent: await storeContent({ v: 1, title: 'Review' }, keys.review),
                        },
                    } : {}),
                },
            });
            expect(issued.statusCode, issued.body).toBe(200);
            const { publicShare, viewerOrigin } = StoredContentPublicShareCreateResponseV1Schema.parse(issued.json());
            const publicPath = `/v1/public-shares/${lookupId}`;
            const guest = { host: new URL(viewerOrigin).host, 'x-public-share-guest-secret': 'A'.repeat(43) };
            const otherGuest = { ...guest, 'x-public-share-guest-secret': 'B'.repeat(43) };
            for (const headers of [guest, otherGuest]) {
                const opened = await app.inject({ method: 'GET', url: `${publicPath}/content`, headers });
                expect(opened.statusCode, opened.body).toBe(200);
            }
            const words = 'The second photo is the one.';
            const guestName = 'Lea';
            const guestBody = { v: 1, parts: [{ t: 'text', text: words }], publicReview: { name: guestName } };
            const written = await app.inject({
                method: 'POST', url: `${publicPath}/comments`, headers: guest,
                payload: { localId: crypto.randomUUID(), content: await storeContent(guestBody, keys?.review) },
            });
            expect(written.statusCode, written.body).toBe(200);
            const { comment } = PublicShareReviewCommentResultV1Schema.parse(written.json());
            const guestView = async (headers: typeof guest) => {
                const response = await app.inject({ method: 'GET', url: `${publicPath}/comments`, headers });
                expect(response.statusCode).toBe(200);
                return response;
            };
            const guestBefore = await guestView(guest);
            const otherGuestBefore = await guestView(otherGuest);
            expect(guestBefore.json().comments).toMatchObject([{ id: comment.id }]);
            expect(otherGuestBefore.json().comments).toEqual([]);

            const ownerReview = await app.inject({
                method: 'GET', headers: ownerHeaders, url: `/v1/public-shares/${publicShare.id}/review-comments?artifactId=${artifactId}`,
            });
            expect(ownerReview.statusCode, ownerReview.body).toBe(200);
            const { discussionId: reviewId } = PublicShareReviewOwnerCommentsV1Schema.parse(ownerReview.json());
            if (!reviewId) throw new Error('Expected the guest comment to open its Discussion');
            const messages = async (discussionId: string) => {
                const response = await app.inject({ method: 'GET', url: discussionPath(DISCUSSION_HTTP_PATHS_V1.messages, discussionId), headers: ownerHeaders });
                expect(response.statusCode, response.body).toBe(200);
                return DiscussionMessagesResponseV1Schema.parse(response.json()).messages;
            };
            const selected = (await messages(reviewId)).find(message => message.id === comment.id);
            if (!selected) throw new Error('Expected the selected guest comment in the authenticated review');
            const source: DiscussionGuestPassOnSourceV1 = {
                discussionId: selected.discussionId, messageId: selected.id,
                contentVersion: computeDiscussionGuestPassOnContentVersionV1(selected.content),
            };

            const title = { v: 1 as const, title: 'Private destination' };
            const openingContent: DiscussionMessageContentV1 = { v: 1, parts: [{ t: 'text', text: 'Private opening' }] };
            const openingId = crypto.randomUUID();
            const first = { localId: openingId, authoredContent: openingContent, mentionedAccountIds: [] };
            const equalityTag = (key: Uint8Array, intent: Parameters<typeof serializeDiscussionMutationEqualityIntentV1>[0]) => ({
                kind: 'e2eeTag' as const, tag: deriveDiscussionMutationEqualityTagV1({ dataKey: key, canonicalIntent: serializeDiscussionMutationEqualityIntentV1(intent) }),
            });
            const createDestination = async (headers = ownerHeaders) => {
                const response = await app.inject({
                    method: 'POST', url: DISCUSSION_HTTP_PATHS_V1.collection, headers,
                    payload: buildDiscussionMutationRequestBodyV1({
                        kind: 'create', creationLocalId: crypto.randomUUID(), titleContent: await storeContent(title, keys?.destination),
                        ...(keys && destinationEnvelope ? {
                            dataEncryptionKey: destinationEnvelope.encryptedDataKey,
                            expectedOwnerContentPublicKeyFingerprint: destinationEnvelope.recipientContentPublicKeyFingerprint,
                            creationEqualityEvidenceV1: equalityTag(keys.destination, {
                                kind: 'create', title, firstMessage: { ...first, content: openingContent },
                            }),
                        } : {}),
                        firstMessage: { ...first, content: await storeContent(openingContent, keys?.destination),
                            ...(keys ? { requestEqualityEvidenceV1: equalityTag(keys.destination, { kind: 'post', content: openingContent, mentionedAccountIds: [] }) } : {}),
                        },
                    }),
                });
                expect(response.statusCode, response.body).toBe(200);
                return DiscussionCreateResponseV1Schema.parse(response.json());
            };
            const { discussion: destination, firstMessage } = await createDestination();
            expect((await messages(destination.id)).map(message => message.id)).toEqual([firstMessage.id]);
            if (mode === 'plain') {
                const watcher = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
                const invited = await app.inject({
                    method: 'POST', url: discussionPath(DISCUSSION_HTTP_PATHS_V1.invite, destination.id), headers: ownerHeaders,
                    payload: { participant: { kind: 'session', sessionId: watcher.id }, answerPolicy: 'watches_and_speaks_up' },
                });
                expect(invited.statusCode, invited.body).toBe(200);
            }

            const readAudience = async (discussionId: string, reviewedAudience?: string) => {
                const response = await app.inject({
                    method: 'GET', url: discussionPath(DISCUSSION_HTTP_PATHS_V1.participants, discussionId),
                    headers: { ...ownerHeaders, accept: DISCUSSION_AUDIENCE_ACCEPT_V1,
                        ...(reviewedAudience ? { [DISCUSSION_REVIEWED_AUDIENCE_HEADER_V1]: reviewedAudience } : {}) },
                });
                expect(response.statusCode, response.body).toBe(200);
                const { audiencePreview } = DiscussionParticipantsListResponseV1Schema.parse(response.json());
                if (!audiencePreview?.reviewedAudience) throw new Error('Expected the destination readers receipt');
                return { ...audiencePreview, reviewedAudience: audiencePreview.reviewedAudience };
            };
            const audience = await readAudience(destination.id);
            const localId = crypto.randomUUID();
            const forwarded: DiscussionMessageContentV1 = { v: 1, parts: [{ t: 'text', text: words }], forwardedGuest: { name: guestName } };
            const photoBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mMAAQAABQABDQottAAAAABJRU5ErkJggg==', 'base64');
            const blobId = crypto.randomUUID();
            const withPhoto: DiscussionMessageContentV1 = { ...forwarded, parts: [...forwarded.parts, {
                t: 'attachment', attachment: { kind: 'file', id: blobId, name: 'selected-photo.png', file: {
                    blobId, mime: 'image/png', sizeBytes: photoBytes.length, sha256: createHash('sha256').update(photoBytes).digest('hex'),
                } },
            }] };
            const post = async (discussionId: string, reviewedAudience?: string, postLocalId = localId, includePhoto = false, passedOn = source) => {
                const authoredContent = includePhoto ? withPhoto : forwarded;
                const content = await storeContent(authoredContent, keys?.destination);
                const intent = { kind: 'post' as const, content: authoredContent, mentionedAccountIds: [], guestPassOnSource: passedOn };
                const payload = buildDiscussionMutationRequestBodyV1({
                    ...intent, content, localId: postLocalId, reviewedAudience, authoredContent,
                    ...(keys ? { requestEqualityEvidenceV1: equalityTag(keys.destination, intent) } : {}),
                });
                if (includePhoto) return app.inject({
                    method: 'POST', url: DISCUSSION_HTTP_PATHS_V1.upload,
                    headers: { ...ownerHeaders, 'content-type': DISCUSSION_UPLOAD_CONTENT_TYPE_V1 },
                    payload: Buffer.concat([Buffer.from(JSON.stringify({ operation: 'post', input: { discussionId, ...payload },
                        attachments: [{ blobId, t: 'plain', storedSizeBytes: photoBytes.length }],
                    }) + '\n'), photoBytes]),
                });
                return app.inject({ method: 'POST', url: discussionPath(DISCUSSION_HTTP_PATHS_V1.messages, discussionId), headers: ownerHeaders, payload });
            };
            const missingReview = await post(destination.id);
            expect(missingReview.statusCode, missingReview.body).toBe(409);
            expect(missingReview.json()).toEqual({ error: 'discussion_audience_changed' });

            let receipt = audience.reviewedAudience;
            if (mode === 'plain') {
                const second = await db.account.create({ data: { encryptionMode: 'plain' } });
                const secondHeaders = await accountHeaders(second.id);
                await makeShareEligibleForTest(owner.id, second.id);
                await makeShareEligibleForTest(second.id, owner.id);
                const grantView = async (discussionId: string, accountId: string, headers = ownerHeaders) => {
                    const response = await app.inject({
                        method: 'PUT', url: discussionPath(DISCUSSION_HTTP_PATHS_V1.grants, discussionId), headers,
                        payload: { principal: { kind: 'account', accountId }, accessLevel: 'view' },
                    });
                    expect(response.statusCode, response.body).toBe(200);
                };
                await grantView(destination.id, second.id);
                const stale = await post(destination.id, receipt);
                expect(stale.statusCode, stale.body).toBe(409);
                expect(stale.json()).toEqual({ error: 'discussion_audience_changed' });
                expect((await messages(destination.id)).map(message => message.id)).toEqual([firstMessage.id]);
                const refreshed = await readAudience(destination.id, receipt);
                expect(refreshed.matchesReviewedAudience).toBe(false);
                receipt = refreshed.reviewedAudience;

                const readOnly = await createDestination(secondHeaders);
                await grantView(readOnly.discussion.id, owner.id, secondHeaders);
                const denied = await post(readOnly.discussion.id, receipt);
                expect(denied.statusCode, denied.body).toBe(400);
                expect(denied.json()).toEqual({ error: 'discussion_publication_read_only' });
                expect((await messages(readOnly.discussion.id)).map(message => message.id)).toEqual([readOnly.firstMessage.id]);

                const publicAudience = await readAudience(reviewId);
                const publicDestination = await post(reviewId, publicAudience.reviewedAudience);
                expect(publicDestination.statusCode, publicDestination.body).toBe(403);
                expect(publicDestination.json()).toEqual({ error: 'discussion_post_denied' });
            }

            // Lose the first answer after the Home handles it and retry with the same local id.
            const includePhoto = mode === 'plain';
            const delivered = await post(destination.id, receipt, localId, includePhoto);
            expect(delivered.statusCode, delivered.body).toBe(200);
            const committed = (await messages(destination.id)).find(message => message.localId === localId);
            expect(committed).toBeDefined();
            const retry = await post(destination.id, receipt, localId, includePhoto);
            expect(retry.statusCode, retry.body).toBe(200);
            const accepted = DiscussionPostDefaultResponderResponseV1Schema.parse(retry.json()).message;
            expect(accepted.id).toBe(committed?.id);
            const reopened = await messages(destination.id);
            expect(reopened).toHaveLength(2);
            expect(reopened.filter(message => message.id === accepted.id)).toEqual([
                expect.objectContaining({ id: accepted.id, localId, authorAccountId: owner.id }),
            ]);
            expect(accepted.producerV1).toBeNull();
            expect(accepted.replyTarget).toBeUndefined();
            expect(accepted.addressingV1?.participantSessionIds).toEqual([]);
            expect(accepted.participantDeliveryV1 ?? []).toEqual([]);
            if (includePhoto) {
                const attachment = await db.discussionAttachment.findUniqueOrThrow({ where: { blobId } });
                expect(attachment.messageId).toBe(accepted.id);
            }
            const envelope = accepted.content;
            if (envelope.t === 'encrypted') {
                if (!keys) throw new Error('Expected the plain pass-on to stay plain');
                expect(await openSessionDataKeyBundleV0(decodeBase64(envelope.c), keys.destination)).toEqual({
                    status: 'authenticated', value: forwarded,
                });
            } else {
                expect(keys).toBeUndefined();
                expect(envelope.v).toEqual(withPhoto);
            }
            expect((await guestView(guest)).body).toBe(guestBefore.body);
            expect((await guestView(otherGuest)).body).toBe(otherGuestBefore.body);

            const amended = await app.inject({ method: 'PATCH', url: `${publicPath}/comments/${comment.id}`, headers: guest,
                payload: { content: await storeContent({ ...guestBody, parts: [{ t: 'text', text: 'Choose the first one instead.' }] }, keys?.review) },
            });
            expect(amended.statusCode, amended.body).toBe(200);
            const unchangedRetry = await post(destination.id, receipt, localId, includePhoto);
            expect(unchangedRetry.statusCode, unchangedRetry.body).toBe(200);
            expect(unchangedRetry.json().message.id).toBe(accepted.id);
            const changed = await post(destination.id, receipt, crypto.randomUUID());
            expect(changed.statusCode, changed.body).toBe(409);
            expect(changed.json()).toEqual({ error: 'discussion_guest_comment_changed' });

            const removed = await app.inject({ method: 'DELETE', url: `${publicPath}/comments/${comment.id}`, headers: guest });
            expect(removed.statusCode, removed.body).toBe(200);
            const deleted = await post(destination.id, receipt, crypto.randomUUID());
            expect(deleted.statusCode, deleted.body).toBe(409);
            expect(deleted.json()).toEqual({ error: 'discussion_guest_comment_deleted' });
            expect((await messages(destination.id)).map(message => message.id).sort()).toEqual([firstMessage.id, accepted.id].sort());

            // A review is usually over once its link is off: only its owner still learns what was reviewed, and can pass the words on.
            const last = await app.inject({ method: 'POST', url: `${publicPath}/comments`, headers: guest,
                payload: { localId: crypto.randomUUID(), content: await storeContent(guestBody, keys?.review) } });
            expect(last.statusCode, last.body).toBe(200);
            const lastId = PublicShareReviewCommentResultV1Schema.parse(last.json()).comment.id;
            const lastWords = (await messages(reviewId)).find(message => message.id === lastId)!;
            const lastSource = { discussionId: reviewId, messageId: lastId, contentVersion: computeDiscussionGuestPassOnContentVersionV1(lastWords.content) };
            const readReview = (headers: Record<string, string>, query = '?reviewedArtifact=1') => app.inject({ method: 'GET',
                url: `${discussionPath(DISCUSSION_HTTP_PATHS_V1.discussion, reviewId)}${query}`, headers });
            const ownReview = async () => (await readReview(ownerHeaders)).json();
            // An App or daemon from before this answer refuses a field it doesn't know, so it must never get one.
            const readersWithoutTheQuestion = async () => {
                expect(DiscussionDetailsResponseV1Schema.parse((await readReview(ownerHeaders, '')).json()).discussion.id).toBe(reviewId);
                const list = await app.inject({ method: 'GET', url: DISCUSSION_HTTP_PATHS_V1.collection, headers: ownerHeaders });
                expect(DiscussionListResponseV1Schema.parse(list.json()).discussions.map(row => row.id)).toContain(reviewId);
            };
            expect(await ownReview()).toMatchObject({ discussion: { publicReviewLinkV1: { artifactId, shareId: publicShare.id } }, publicReviewArtifactId: artifactId });
            await readersWithoutTheQuestion();
            const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
            await db.discussionGrant.create({ data: { discussionId: reviewId, principalKind: 'account', accountId: reader.id,
                accessLevel: 'view', createdByAccountId: owner.id } });
            const activeReader = await readReview(await accountHeaders(reader.id), '');
            expect(activeReader.statusCode, activeReader.body).toBe(200);
            expect(activeReader.json().discussion.publicReviewHasGuestReaders).toBe(true);
            expect(activeReader.body).not.toContain(artifactId);
            const closed = await app.inject({ method: 'DELETE', url: `/v1/public-shares/${publicShare.id}`, headers: ownerHeaders });
            expect(closed.statusCode, closed.body).toBe(200);
            expect(await ownReview()).toMatchObject({ discussion: { publicReviewLinkV1: null }, publicReviewArtifactId: artifactId });
            await readersWithoutTheQuestion();
            const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
            const refused = await readReview(await accountHeaders(stranger.id));
            expect(refused.statusCode).not.toBe(200);
            expect(refused.body).not.toContain(artifactId);
            const shared = await readReview(await accountHeaders(reader.id));
            expect(shared.statusCode, shared.body).toBe(200);
            expect(shared.json().discussion.publicReviewHasGuestReaders).toBe(false);
            expect(shared.json()).not.toHaveProperty('publicReviewArtifactId');
            expect(shared.body).not.toContain(artifactId);
            const afterClosing = await post(destination.id, receipt, crypto.randomUUID(), false, lastSource);
            expect(afterClosing.statusCode, afterClosing.body).toBe(200);
            await db.artifact.delete({ where: { id: artifactId } });
            expect(await ownReview()).toMatchObject({ discussion: { publicReviewLinkV1: null }, publicReviewArtifactId: artifactId });
            const afterDeletion = await post(destination.id, receipt, crypto.randomUUID(), false, lastSource);
            expect(afterDeletion.statusCode, afterDeletion.body).toBe(200);
        }, { authentication: 'real' });
    });
});
