import { afterAll, beforeAll, expect, it } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
    StoredContentPublicShareCreateResponseV1Schema,
} from '@happier-dev/protocol';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { tryDeriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { buildDiscussionMutationRequestBodyV1 } from '@happier-dev/protocol/discussions/api';

import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createDiscussion } from '@/app/discussions/mutations';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createReviewedChildAuthorizationFixture } from './reviewedChildAuthorization.composed.testkit';

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-signed-artifact-public-link-',
        initAuth: true,
        initEncrypt: true,
        initFiles: true,
        env: {
            AUTH_REQUIRED_LOGIN_PROVIDERS: '',
            HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: 'true',
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test',
            HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN: 'preview.example.org',
            HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER: '1',
        },
    });
}, 300_000);
afterAll(async () => { await harness?.close(); });

type Fixture = Awaited<ReturnType<typeof createReviewedChildAuthorizationFixture>>;
type Request = Readonly<{ method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; path: string; body?: object }>;
const shares = '/v1/public-shares';
const list = (artifactId: string): Request => ({ method: 'GET', path: `${shares}?subjectKind=artifact&subjectId=${artifactId}` });
const findShare = (artifactId: string, shareId: string): Request => ({
    method: 'GET', path: `${list(artifactId).path}&shareId=${shareId}`,
});
const readHeaders = (artifactId: string): Request => ({
    method: 'POST', path: '/v1/artifacts/read', body: { artifactIds: [artifactId], projection: 'headers' },
});
const reviewContent = (name: string, text: string) => ({
    t: 'plain', v: { v: 1, parts: [{ t: 'text', text }], publicReview: { name } },
});
const publish = (artifactId: string) => ({
    subject: { kind: 'artifact', id: artifactId }, lookupId: crypto.randomUUID(),
    keyDerivation: 'fragment_v1', commentMode: 'open', commentVisibility: 'everyone',
});
const ownerHeaders = (f: Fixture) => ({ authorization: `Bearer ${f.presentUserToken}` });
async function artifact(f: Fixture) {
    const artifactId = crypto.randomUUID();
    const header = { kind: 'design_preview.v1', title: 'Review' };
    expect(await createArtifact({
        artifactId, actorUserId: f.account.id, kind: tryDeriveArtifactStoredKindV1(header),
        header: decodeBase64(encodePlainArtifactStoredContent(header)),
        body: decodeBase64(encodePlainArtifactStoredContent({ body: 'Review' })),
        dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
    })).toMatchObject({ ok: true });
    return artifactId;
}

async function link(f: Fixture) {
    const artifactId = await artifact(f);
    const body = publish(artifactId);
    const created = await f.app.inject({ method: 'POST', url: shares, headers: ownerHeaders(f), payload: body });
    expect(created.statusCode).toBe(200);
    const { publicShare, viewerOrigin } = StoredContentPublicShareCreateResponseV1Schema.parse(created.json());
    const comments = `${shares}/${publicShare.id}/review-comments`;
    const reviewPage = `${comments}?artifactId=${artifactId}`;
    return { artifactId, shareId: publicShare.id, comments, reviewPage, viewerOrigin, lookupId: body.lookupId };
}

async function send(f: Fixture, root: Awaited<ReturnType<Fixture['root']>>, { method, path, body }: Request) {
    const headers = await f.headers(root, { effectActionId: root.binding.actionId, method, path, body });
    return f.app.inject({ method, url: path, headers, ...(body ? { payload: body } : {}) });
}

it('admits only the Artifact public-link requests of the signed Action and preserves owner refusals', async () => {
    const f = await createReviewedChildAuthorizationFixture({
        artifactReads: true, publicShares: true, allowedActionIds: ['artifact.public_link.comments.list'],
    });
    try {
        const { artifactId, shareId, comments, reviewPage, viewerOrigin, lookupId } = await link(f);
        const guest = { host: new URL(viewerOrigin).host, 'x-public-share-guest-secret': 'G'.repeat(43) };
        expect((await f.app.inject({ method: 'GET', url: `${shares}/${lookupId}/content`, headers: guest })).statusCode).toBe(200);
        const posted = await f.app.inject({ method: 'POST', url: `${shares}/${lookupId}/comments`, headers: guest,
            payload: { localId: crypto.randomUUID(), content: reviewContent('Guest', 'When is this ready?') } });
        expect(posted.statusCode).toBe(200);
        const commentId: string = posted.json().comment.id;
        const page = await f.app.inject({ method: 'GET', url: reviewPage, headers: ownerHeaders(f) });
        expect(page.statusCode).toBe(200);
        const discussionId: string = page.json().discussionId;
        expect(discussionId).toBeTruthy();

        const newArtifactId = await artifact(f);
        const authoredContent = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Private message' }] };
        const ordinaryDiscussion = await createDiscussion({
            actorAccountId: f.account.id,
            authentication: createPresentUserSessionAccessAuthentication(),
            request: buildDiscussionMutationRequestBodyV1({ kind: 'create', creationLocalId: crypto.randomUUID(),
                titleContent: { t: 'plain', v: { v: 1, title: 'Private discussion' } },
                firstMessage: { localId: crypto.randomUUID(), content: { t: 'plain', v: authoredContent }, authoredContent, mentionedAccountIds: [] } }),
        });
        expect(ordinaryDiscussion.ok).toBe(true);
        if (!ordinaryDiscussion.ok) throw new Error(ordinaryDiscussion.error);
        const other = await createReviewedChildAuthorizationFixture({
            artifactReads: true, publicShares: true, accountScopedToken: true,
            allowedActionIds: ['artifact.public_link.comments.list'],
        });
        let otherLink;
        try {
            otherLink = await link(other);
            const outsideCaller = await other.root('artifact.public_link.comments.list',
                { artifactId: otherLink.artifactId, shareId: otherLink.shareId }, 'api_token');
            expect.soft((await send(other, outsideCaller, { method: 'GET', path: otherLink.reviewPage })).statusCode).toBe(200);
        } finally {
            await other.app.close();
        }

        const target = { artifactId, shareId };
        const share = `${shares}/${shareId}`;
        const discussion: Request = { method: 'GET', path: `/v1/discussions/${discussionId}` };
        const pageRead: Request = { method: 'GET', path: reviewPage };
        const shareRead = findShare(artifactId, shareId);
        const hide: Request = { method: 'PATCH', path: `${comments}/${commentId}`, body: { artifactId, hidden: true } };
        const comment = { localId: crypto.randomUUID(), replyTo: commentId, content: reviewContent('Owner', 'Today.') };
        const table: readonly Readonly<{ action: ActionId; input: object; requests: readonly Request[] }>[] = [
            { action: 'artifact.public_link.create', input: { artifactId: newArtifactId, commentMode: 'open', commentVisibility: 'everyone' },
                requests: [{ method: 'GET', path: `/v1/artifacts/${newArtifactId}` },
                    { method: 'POST', path: shares, body: publish(newArtifactId) }] },
            { action: 'artifact.public_link.list', input: { artifactId }, requests: [readHeaders(artifactId), list(artifactId)] },
            { action: 'artifact.public_link.update', input: { ...target, commentVisibility: 'own_and_replies' },
                requests: [readHeaders(artifactId), list(artifactId), { method: 'PATCH', path: share, body: { artifactId, commentVisibility: 'own_and_replies' } }] },
            { action: 'artifact.public_link.audit', input: target,
                requests: [readHeaders(artifactId), list(artifactId), { method: 'GET', path: `${share}/access-log` }] },
            { action: 'artifact.public_link.comments.list', input: target, requests: [readHeaders(artifactId), shareRead, pageRead, discussion] },
            { action: 'artifact.public_link.comments.reply', input: { ...target, comment },
                requests: [readHeaders(artifactId), shareRead, { method: 'GET', path: `${reviewPage}&limit=1` }, discussion,
                    { method: 'POST', path: comments, body: { artifactId, comment } }] },
            { action: 'artifact.public_link.comments.set_hidden', input: { ...target, commentId, hidden: true },
                requests: [readHeaders(artifactId), shareRead, hide] },
            { action: 'artifact.public_link.comments.delete', input: { ...target, commentId },
                requests: [readHeaders(artifactId), shareRead, { method: 'DELETE', path: hide.path, body: { artifactId } }] },
        ];
        for (const { action, input, requests } of table) {
            const root = await f.root(action, input);
            for (const request of requests) {
                const response = await send(f, root, request);
                const { authorizationRefusal, error } = response.json();
                expect.soft(response.statusCode,
                    `${action} ${request.method} ${request.path.split('?')[0]} ${JSON.stringify(authorizationRefusal ?? error)}`).toBe(200);
            }
        }

        const reader = await f.root('artifact.public_link.comments.list', target);
        const selected = await send(f, reader, shareRead);
        expect.soft(selected.json()).toMatchObject({ publicShares: [{ id: shareId, subject: { kind: 'artifact', id: artifactId } }] });
        const mismatchedShare = await send(f, reader, findShare(artifactId, otherLink.shareId));
        expect.soft(mismatchedShare.json()).toEqual({ publicShares: [] });
        const privateRoster = await send(f, reader, list(artifactId));
        expect.soft(privateRoster.json()).toMatchObject({ authorizationRefusal: 'verification_purpose' });
        const foreignRoster = await send(f, reader, findShare(otherLink.artifactId, otherLink.shareId));
        expect.soft(foreignRoster.json()).toMatchObject({ error: 'public_share_forbidden' });
        const wrongDiscussion = await send(f, reader, { method: 'GET', path: `/v1/discussions/${ordinaryDiscussion.value.discussion.id}` });
        expect.soft(wrongDiscussion.json()).toMatchObject({ authorizationRefusal: 'verification_purpose' });
        const sibling = await send(f, reader, hide);
        expect.soft(sibling.json()).toMatchObject({ authorizationRefusal: 'verification_purpose' });
        const scoped = await f.root('artifact.public_link.comments.list', target, 'api_token');
        const missingScope = await send(f, scoped, pageRead);
        expect.soft(missingScope.statusCode).toBe(403);
        expect.soft(missingScope.json()).toMatchObject({ error: 'credential_scope_denied' });
        const foreign = await send(f, reader, { method: 'GET', path: otherLink.reviewPage });
        expect.soft(foreign.json()).toMatchObject({ error: 'artifact_access_forbidden' });

        for (const action of ['artifact.public_link.update', 'artifact.public_link.audit', 'artifact.public_link.revoke'] as const) {
            const input = action === 'artifact.public_link.update' ? { ...target, maxUses: 5 } : target;
            const management = await f.root(action, input);
            const response = await send(f, management, shareRead);
            expect.soft(response.json()).toMatchObject({ authorizationRefusal: 'verification_purpose' });
        }

        const root = await f.root('artifact.public_link.revoke', target);
        for (const request of [readHeaders(artifactId), list(artifactId), { method: 'DELETE', path: share }] as const) {
            const response = await send(f, root, request);
            const { authorizationRefusal, error } = response.json();
            expect.soft(response.statusCode,
                `artifact.public_link.revoke ${request.method} ${request.path.split('?')[0]} ${JSON.stringify(authorizationRefusal ?? error)}`).toBe(200);
        }
    } finally {
        await f.app.close();
    }
});
