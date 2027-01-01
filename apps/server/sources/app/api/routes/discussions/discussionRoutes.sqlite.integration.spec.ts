import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyRequest } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";

import { buildDiscussionMessageReactionsPathV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import { DISCUSSION_HTTP_PATHS_V1 } from "@happier-dev/protocol";
import { DISCUSSION_EXACT_MESSAGE_KEY_CONTEXT_ACCEPT_V1, DISCUSSION_MESSAGE_REACTIONS_ACCEPT_V1, DiscussionAttentionResponseV1Schema, DiscussionErrorResponseV1Schema, DiscussionListResponseV1Schema, DiscussionMessagesResponseV1Schema, DiscussionPostResponseV1Schema, DiscussionReadBatchResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { buildDiscussionWorkflowQuestionLocalId } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { DiscussionParticipantsListResponseV1Schema } from '@happier-dev/protocol/discussions/participants';
import { DiscussionSettingsResponseV1Schema, DiscussionSettingsV1Schema, DiscussionSettingsV1StoredSchema } from '@happier-dev/protocol/discussions/settings';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { prepareVerifiedOtherResourceRecipientEnvelopeV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import tweetnacl from 'tweetnacl';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createDiscussionParticipantLaunchSaltV1, type DiscussionStoredParticipantLaunchV1 } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import { sealFixtureDiscussionParticipantLaunch } from '@/app/discussions/participantLaunch.testkit';
import { sealSessionStoredContent } from '../../../../../../cli/src/session/transport/encryption/sessionStoredContentCodec';

import { db } from "@/storage/db";
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { readAccountSealRecipientInTx } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { makeShareEligibleForTest } from "@/testkit/shareEligibility.testkit";
import { createDiscussion } from "@/app/discussions/mutations";
import { auth } from "@/app/auth/auth";
import { bindDiscussionParticipantSessionInTx, inviteDiscussionParticipant, readDiscussionParticipantBirthAdmissionInTx } from "@/app/discussions/accessService";
import { listDiscussions } from "@/app/discussions/queries";
import { createMaterializedEphemeralRunnerFixture } from "@/app/ephemeralRunner/materializedRunner.testkit";
import { readSessionAccessAuthenticationFromRequest } from "@/app/session/access/sessionAccessAuthentication";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { StoredDiscussionMessageAddressingSchema } from '@/app/discussions/discussionMessageAddressingStorage';
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerDiscussionRoutes } from "./registerDiscussionRoutes";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { decideArtifactEditProposal } from '@/app/artifacts/artifactEditProposalService';
import { postDiscussionMessage } from '@/app/discussions/mutations';
import { setDiscussionReadCursor } from '@/app/discussions/readState';
import { encodePlainArtifactStoredContent, ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/storage/artifactStoredContent';
import { decodeBase64 } from 'privacy-kit';
import { buildDiscussionMessageReactionsPathV1 as reactionPath } from '@happier-dev/protocol/expressions/reactionsV1';
import { deriveMessageReactionEqualityTokenV1 as reactionToken } from '@happier-dev/protocol/expressions/reactionEqualityV1';

import { registerAccountActivityBadgeSnapshotRoute } from '../account/registerAccountActivityBadgeSnapshotRoute';
import { changeDeliveryMute } from '@/app/session/follow/sessionDeliveryMuteService';

const authentication = createPresentUserSessionAccessAuthentication();
const settingsAccept = { accept: 'application/json;happier-discussion-projection=settings-default-responder' };
const postAccept = { accept: 'application/json;happier-discussion-projection=post-default-responder-notice' };

const plainTitle = (title: string) => ({ t: "plain" as const, v: { v: 1, title } });
const plainBody = (text: string) => ({ t: "plain" as const, v: { v: 1, parts: [{ t: "text", text }] } });

/**
 * Transport-level contract for the mounted Session discussion family.
 *
 * The service owns authorization, idempotency and encryption-mode decisions and
 * proves them at its own boundary; this suite proves the parts only the real
 * HTTP entry can establish — the fail-closed server feature gate, the strict
 * request schema that keeps Agent provenance unforgeable from a public caller,
 * the typed failure → status mapping, and querystring paging coercion.
 */
describe("Session discussion HTTP transport (SQLite)", () => {
    let harness: LightSqliteHarness;
    let replyStatements: string[] | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-discussion-routes-", initAuth: true, initEncrypt: true,
            onSqliteStatementAttempt: sql => replyStatements?.push(sql) });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    const featureEnvKeys = [
        "HAPPIER_FEATURE_SESSIONS__ENABLED",
        "HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED",
    ] as const;
    const savedEnv = new Map<string, string | undefined>();

    beforeEach(() => {
        for (const key of featureEnvKeys) {
            savedEnv.set(key, process.env[key]);
            process.env[key] = "1";
        }
    });
    afterEach(() => {
        for (const key of featureEnvKeys) {
            const previous = savedEnv.get(key);
            if (previous === undefined) delete process.env[key];
            else process.env[key] = previous;
        }
    });

    it('pages My work across owned and direct-invite Discussions, skipping newer Team- and Group-only access', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(owner.id, [viewer.id]);
        const team = await db.team.create({ data: { name: 'My work discussion audience' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: viewer.id, role: 'member' } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('My work Group') } });
        await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id,
            teamMembershipId: membership.id, nativeContribution: true } });
        const create = async (accountId: string, lastMessageTime: number, invitedAccountId?: string) => {
            const result = await createDiscussion({ authentication, actorAccountId: accountId, request: {
                creationLocalId: crypto.randomUUID(), titleContent: plainTitle('Planning'),
                participants: invitedAccountId ? [{ kind: 'account', accountId: invitedAccountId }] : [],
                firstMessage: { localId: crypto.randomUUID(), content: plainBody('Initial'), mentionedAccountIds: [] },
            } });
            if (!result.ok) throw new Error(result.error);
            const id = result.value.discussion.id;
            await db.discussion.update({ where: { id }, data: { lastMessageAt: new Date(lastMessageTime) } });
            return id;
        };
        const owned = await create(viewer.id, 1000);
        const direct = await create(owner.id, 2000, viewer.id);
        const teamOnly = await create(owner.id, 3000);
        await db.discussionGrant.create({ data: { principalKind: 'team', discussionId: teamOnly,
            teamId: team.id, createdByAccountId: owner.id, accessLevel: 'view' } });
        const groupOnly = await create(owner.id, 4000);
        await db.discussionGrant.create({ data: { principalKind: 'group', discussionId: groupOnly,
            teamGroupId: group.id, createdByAccountId: owner.id, accessLevel: 'view' } });
        const { app, actor } = createApp(viewer.id);
        try {
            const read = async (query: string) => {
                const response = await app.inject({ method: 'GET', url: `/v1/discussions?${query}` });
                expect(response.statusCode, response.body).toBe(200);
                return DiscussionListResponseV1Schema.parse(response.json());
            };
            expect((await read('limit=2')).discussions.map(row => row.id)).toEqual([groupOnly, teamOnly]);
            const page = await read('scope=myWork&limit=1');
            expect(page.discussions.map(row => row.id)).toEqual([direct]);
            if (!page.nextCursor) throw new Error('Expected the owned Discussion on the next page');
            const next = await read(`scope=myWork&limit=1&cursor=${encodeURIComponent(page.nextCursor)}`);
            expect(next.discussions.map(row => row.id)).toEqual([owned]);
            expect(next.nextCursor).toBeNull();
            const left = await app.inject({ method: 'POST', url: DISCUSSION_HTTP_PATHS_V1.leave.replace(':discussionId', direct) });
            expect(left.statusCode, left.body).toBe(200);
            expect(left.json()).toMatchObject({ discussionId: direct, changed: true, access: null });
            expect((await read('scope=myWork')).discussions.map(row => row.id)).toEqual([owned]);
            actor.accountId = outsider.id;
            expect((await read('scope=myWork')).discussions).toEqual([]);
        } finally { await app.close(); }
    });

    it('lists My work for a verified agent Session using its requester and live Discussion participation', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const runner = await createMaterializedEphemeralRunnerFixture();
        await makeShareEligibleForTest(owner.id, runner.accountId);
        const create = async () => {
            const result = await createDiscussion({ authentication, actorAccountId: owner.id, request: {
                creationLocalId: crypto.randomUUID(), titleContent: plainTitle('Planning'),
                participants: [{ kind: 'account', accountId: runner.accountId }],
                firstMessage: { localId: crypto.randomUUID(), content: plainBody('Initial'), mentionedAccountIds: [] },
            } });
            if (!result.ok) throw new Error(result.error);
            return result.value.discussion.id;
        };
        const participating = await create();
        await create(); // A direct grant without this Session's participation must stay outside the result.
        const invited = await inviteDiscussionParticipant({ authentication, actorAccountId: runner.accountId,
            discussionId: participating, request: { participant: { kind: 'session', sessionId: runner.sessionId } } });
        expect(invited).toMatchObject({ ok: true, value: { changed: true } });

        const credential = await auth.verifyToken(runner.token);
        if (!credential?.ephemeralSessionRunnerPrincipal) throw new Error('Expected a verified Runner credential');
        const runnerAuthentication = readSessionAccessAuthenticationFromRequest({
            authAuthority: 'account_automation', authTokenKind: credential.authTokenKind,
            sessionRuntimePrincipal: credential.ephemeralSessionRunnerPrincipal,
        });
        // The public route denies restricted Runner bearers. Compose at the shared reader
        // with the authenticated runtime principal, leaving currentness and disclosure real.
        const read = (actorAccountId: string) => listDiscussions({ actorAccountId, authentication: runnerAuthentication, scope: 'myWork' });
        expect(await read(credential.userId)).toMatchObject({ ok: true, value: { discussions: [{ id: participating }], nextCursor: null } });
        expect(await read(owner.id)).toMatchObject({ ok: true, value: { discussions: [], nextCursor: null } });
    });

    it('refuses archived Doc preparation at the Discussion collection boundary', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const { app } = createApp(owner.id);
        try {
            const response = await app.inject({ method: 'GET', url: '/v1/discussions?anchorDocArtifactId=doc&state=archived' });
            expect(response.statusCode).toBe(400);
            expect(response.json()).toEqual({ error: 'discussion_invalid_content' });
        } finally { await app.close(); }
    });

    it('keeps a muted Agent proposal in attention until the Doc decision is made', async () => {
        const { owner, session } = await fixture();
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(owner.id, [viewer.id]);
        const createdDoc = await createArtifact({ actorUserId: owner.id, artifactId: crypto.randomUUID(),
            header: decodeBase64(encodePlainArtifactStoredContent({ title: 'Plan', kind: 'markdown' })),
            body: decodeBase64(encodePlainArtifactStoredContent({ body: 'Before' })),
            dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!createdDoc.ok) throw new Error(createdDoc.error);
        const doc = { ref: { kind: 'doc' as const, serverId: 'home-a', artifactId: createdDoc.artifact.id },
            revision: { headerVersion: 1, bodyVersion: 1 } };
        await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: doc.ref.artifactId, accountId: viewer.id,
            accessLevel: 'view', createdByAccountId: owner.id } });
        const created = await createDiscussion({ authentication, actorAccountId: owner.id, request: {
            creationLocalId: crypto.randomUUID(), titleContent: plainTitle('Plan review'),
            participants: [{ kind: 'account', accountId: viewer.id }],
            firstMessage: { localId: crypto.randomUUID(), content: plainBody('Review'), mentionedAccountIds: [] },
        } });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        await setDiscussionReadCursor({ authentication, actorAccountId: viewer.id, discussionId, lastReadSeq: 1 });
        const posted = await postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId, request: {
            localId: crypto.randomUUID(), mentionedAccountIds: [], replyTarget: { kind: 'doc_passage', doc },
            content: { t: 'plain', v: { kind: 'doc_edit_proposal', proposal: { target: { ...doc,
                range: { start: 0, end: 6 }, quote: 'Before' }, baseRevision: doc.revision,
                before: 'Before', after: 'After', reason: 'Clarify' } } },
        } });
        if (!posted.ok) throw new Error(posted.error);
        await db.discussionMessage.update({ where: { id: posted.value.message.id },
            data: { producerV1: { v: 1, kind: 'agent', sessionId: session.id } } });
        const mute = (accountId: string) => changeDeliveryMute({ authentication, accountId,
            receiver: { kind: 'account' }, operation: 'set', scope: { kind: 'sender_session', sessionId: session.id } });
        expect(await mute(owner.id)).toMatchObject({ ok: true, value: { changed: true } });
        const { app, actor } = createApp(owner.id);
        try {
            const read = () => app.inject({ method: 'GET', url: '/v1/discussions/attention' });
            let response = await read();
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ discussions: [{ discussion: { id: discussionId },
                occurrences: [{ message: { id: posted.value.message.id }, type: 'decision' }] }] });
            const marked = await app.inject({ method: 'PUT', url: `/v1/discussions/${discussionId}/read`, payload: { lastReadSeq: posted.value.message.seq } });
            expect(marked.statusCode).toBe(200);
            response = await read();
            expect(response.json()).toMatchObject({ discussions: [{ discussion: { lastReadSeq: posted.value.message.seq },
                occurrences: [{ message: { id: posted.value.message.id }, type: 'decision' }] }] });
            actor.accountId = viewer.id;
            expect((await read()).json()).toMatchObject({ discussions: [{ occurrences: [{ type: 'update' }] }] });
            expect(await mute(viewer.id)).toMatchObject({ ok: true, value: { changed: true } });
            expect((await read()).json()).toMatchObject({ discussions: [] });
            await db.artifactGrant.deleteMany({ where: { principalKind: 'account', artifactId: doc.ref.artifactId, accountId: viewer.id } });
            expect((await read()).json()).toMatchObject({ discussions: [] });
            actor.accountId = owner.id;
            expect(await decideArtifactEditProposal({ authentication, actorAccountId: owner.id, decision: 'decline',
                proposalRef: { kind: 'discussion', discussion: { serverId: 'home-a', discussionId }, messageId: posted.value.message.id } }))
                .toMatchObject({ ok: true, disposition: { state: 'declined' } });
            expect((await read()).json()).toMatchObject({ discussions: [] });
        } finally { await app.close(); }
    });

    it('pages exact unread mentions and updates across Discussions without disclosing another Account or revoked grants', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(owner.id, [viewer.id, outsider.id]);
        const ids: string[] = [];
        for (const mentioned of [false, true]) {
            const created = await createDiscussion({ authentication, actorAccountId: owner.id, request: {
                creationLocalId: crypto.randomUUID(), titleContent: plainTitle('Independent review'),
                participants: [{ kind: 'account', accountId: viewer.id }],
                firstMessage: { localId: crypto.randomUUID(), content: plainBody('Initial'), mentionedAccountIds: [] },
            } });
            if (!created.ok) throw new Error(created.error);
            ids.push(created.value.discussion.id);
            await setDiscussionReadCursor({ authentication, actorAccountId: viewer.id, discussionId: created.value.discussion.id, lastReadSeq: 1 });
            const posted = await postDiscussionMessage({ authentication, actorAccountId: owner.id, discussionId: created.value.discussion.id,
                request: { localId: crypto.randomUUID(), content: mentioned ? { t: 'plain', v: { v: 1, parts: [
                    { t: 'mention', participant: { kind: 'account', accountId: viewer.id } }, { t: 'text', text: 'Review' },
                ] } } : plainBody('Update'), mentionedAccountIds: mentioned ? [viewer.id] : [] } });
            if (!posted.ok) throw new Error(posted.error);
        }
        const { app, actor } = createApp(viewer.id);
        try {
            const first = await app.inject({ method: 'GET', url: '/v1/discussions/attention?limit=1' });
            expect(first.statusCode).toBe(200);
            const page = DiscussionAttentionResponseV1Schema.parse(first.json());
            expect(page.nextCursor).toEqual(expect.any(String));
            if (page.nextCursor === null) throw new Error('Expected another attention page');
            const second = await app.inject({ method: 'GET', url: `/v1/discussions/attention?limit=1&cursor=${encodeURIComponent(page.nextCursor)}` });
            const nextPage = DiscussionAttentionResponseV1Schema.parse(second.json());
            const types = [...page.discussions, ...nextPage.discussions].flatMap(entry => entry.occurrences.map(occurrence => occurrence.type));
            expect(types.sort()).toEqual(['mention', 'update']);
            expect(second.json().nextCursor).toBeNull();
            actor.accountId = outsider.id;
            expect((await app.inject({ method: 'GET', url: '/v1/discussions/attention' })).json()).toMatchObject({ discussions: [], incomplete: false });
            await db.discussionGrant.deleteMany({ where: { principalKind: 'account', accountId: viewer.id, discussionId: { in: ids } } });
            actor.accountId = viewer.id;
            expect((await app.inject({ method: 'GET', url: '/v1/discussions/attention' })).json()).toMatchObject({ discussions: [], incomplete: false });
        } finally { await app.close(); }
    });

    it.each(['plain', 'e2ee'] as const)('pages past muted Agent answers while retaining %s Discussion history', async (mode) => {
        const { owner: author, session } = await fixture();
        const viewerId = mode === 'e2ee' ? (await createRotatedE2eeAccount()).accountId
            : (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
        await makeShareEligibleForTest(viewerId, [author.id]);
        const titleContent = mode === 'plain' ? plainTitle('Muted answers') : { t: 'encrypted' as const, c: 'sealed-title' };
        const content = mode === 'plain' ? plainBody('Discussion answer') : { t: 'encrypted' as const, c: 'sealed-body' };
        let encryptedInputs = {};
        if (mode === 'e2ee') {
            const recipient = await inReadSnapshot(tx => readAccountSealRecipientInTx(tx, viewerId));
            if (recipient.kind !== 'other') throw new Error('Expected the current Account X-Wing recipient');
            const sealed = prepareVerifiedOtherResourceRecipientEnvelopeV1({
                recipient: recipient.recipient, purpose: 'discussion', dataKey: tweetnacl.randomBytes(32),
                kem: await loadXWingDraft11(), randomBytes: tweetnacl.randomBytes,
            });
            encryptedInputs = { dataEncryptionKey: sealed.encryptedDataKey,
                expectedOwnerContentPublicKeyFingerprint: sealed.recipientContentPublicKeyFingerprint,
                creationEqualityEvidenceV1: { kind: 'e2eeTag', tag: 'A'.repeat(43) } };
        }
        const seed = async () => {
            const created = await createDiscussion({ authentication, actorAccountId: viewerId, request: {
                ...encryptedInputs, creationLocalId: crypto.randomUUID(), titleContent,
                firstMessage: { localId: crypto.randomUUID(), content, mentionedAccountIds: [],
                    ...(mode === 'e2ee' ? { requestEqualityEvidenceV1: { kind: 'e2eeTag', tag: 'B'.repeat(43) } as const } : {}) },
            } });
            if (!created.ok) throw new Error(created.error);
            return created.value.discussion.id;
        };
        const mixed = await seed();
        const quiet = await seed();
        if (mode === 'plain') {
            const invited = await inviteDiscussionParticipant({ authentication, actorAccountId: viewerId, discussionId: mixed,
                request: { participant: { kind: 'account', accountId: author.id } } });
            if (!invited.ok) throw new Error(invited.error);
            await setDiscussionReadCursor({ authentication, actorAccountId: author.id, discussionId: mixed, lastReadSeq: 1 });
        }
        const append = async (discussionId: string, seq: number, agent: boolean, mention = false) => {
            const at = new Date(Date.UTC(2026, 11, 27, 0, 0, seq));
            const row = await db.discussionMessage.create({ data: {
                discussionId, seq, localId: crypto.randomUUID(), authorAccountId: author.id, content, createdAt: at,
                requestEqualityEvidenceV1: mode === 'e2ee' ? { kind: 'e2eeTag', tag: 'C'.repeat(43) }
                    : { kind: 'plainDigest', digest: 'C'.repeat(43) },
                ...(agent ? { producerV1: { v: 1, kind: 'agent', sessionId: session.id } } : {}),
                ...(mention ? { mentions: { create: { accountId: viewerId } } } : {}),
            } });
            await db.discussion.update({ where: { id: discussionId }, data: { messageSeq: seq, lastMessageAt: at } });
            return row.id;
        };
        const older = await append(mixed, 2, false);
        const newest = await append(mixed, 3, false);
        const mention = await append(mixed, 4, true, true);
        const muted = await append(mixed, 5, true);
        await append(quiet, 2, true);
        await append(quiet, 3, true);
        const newestMuted = await append(quiet, 6, true, true);
        const { app, actor } = createApp(viewerId);
        registerAccountActivityBadgeSnapshotRoute(app);
        const attention = async (cursor?: string) => {
            const response = await app.inject({ method: 'GET', url: '/v1/discussions/attention?limit=1'
                + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : '') });
            expect(response.statusCode).toBe(200);
            return DiscussionAttentionResponseV1Schema.parse(response.json());
        };
        const badge = async () => (await app.inject({ method: 'GET', url: '/v1/account/activity/badge-snapshot' })).json();
        const mute = (operation: 'set' | 'remove') => changeDeliveryMute({ authentication,
            accountId: viewerId, receiver: { kind: 'account' }, operation, scope: { kind: 'sender_session', sessionId: session.id } });
        const occurrenceIds = (page: Awaited<ReturnType<typeof attention>>) =>
            page.discussions.flatMap(entry => entry.occurrences.map(({ message }) => message.id));
        try {
            expect(occurrenceIds(await attention())).toEqual([newestMuted]);
            expect(await badge()).toEqual({ badgeCount: 2 });
            expect(await mute('set')).toMatchObject({ ok: true, value: { changed: true } });

            const page = await attention();
            expect.soft(occurrenceIds(page)).toEqual([newest]);
            expect.soft(await badge()).toEqual({ badgeCount: 1 });
            expect.soft(page.nextCursor).toEqual(expect.any(String));
            if (page.nextCursor) {
                const next = await attention(page.nextCursor);
                expect.soft(occurrenceIds(next)).toEqual([older]);
                expect.soft(next.nextCursor).toBeNull();
            }

            const list = async (query: string) => {
                const response = await app.inject({ method: 'GET', url: '/v1/discussions' + query });
                expect(response.statusCode).toBe(200);
                return new Map(DiscussionListResponseV1Schema.parse(response.json()).discussions.map(row => [row.id, row]));
            };
            const myWork = await list('?scope=myWork');
            expect.soft(myWork.get(mixed)).toMatchObject({ unreadCount: 2, unreadMentionCount: 0,
                messageSeq: 5, latestMessage: { id: newest } });
            expect.soft(myWork.get(quiet)).toMatchObject({ unreadCount: 0, unreadMentionCount: 0,
                latestMessage: { seq: 1 } });
            const discussions = await list('');
            expect.soft(discussions.get(mixed)).toMatchObject({ unreadCount: 2, unreadMentionCount: 0,
                latestMessage: { id: muted } });
            expect.soft(discussions.get(quiet)).toMatchObject({ unreadCount: 0, unreadMentionCount: 0,
                latestMessage: { id: newestMuted } });
            const history = await app.inject({ method: 'GET', url: messagesUrl(mixed) });
            expect(history.statusCode).toBe(200);
            expect(DiscussionMessagesResponseV1Schema.parse(history.json()).messages.map(message => message.id))
                .toEqual(expect.arrayContaining([muted, mention]));

            if (mode === 'plain') {
                actor.accountId = author.id;
                expect(occurrenceIds(await attention())).toEqual([muted]);
                actor.accountId = viewerId;
            }
            expect(await mute('remove')).toMatchObject({ ok: true, value: { changed: true } });
            const later = await append(mixed, 7, true);
            expect(occurrenceIds(await attention())).toEqual([later]);
        } finally { await app.close(); }
    });

    /**
     * Authentication is the one genuine boundary: the real decorator verifies a
     * credential and stamps `userId`/`authAuthority`. Everything below it — the
     * feature gate, schemas, access, service and storage — stays real.
     */
    function createApp(
        initialAccountId: string,
        authenticationKind: "present_user" | "api_token" | "external_action" = "present_user",
        externalAction?: Readonly<{
            effectActionId: string;
            targetSessionId: string;
        }>,
    ) {
        const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        enableSchemaValidation(app);
        const actor = { accountId: initialAccountId };
        app.decorate("authenticate", async (request: FastifyRequest) => {
            request.userId = actor.accountId;
            request.authAuthority = authenticationKind === "present_user"
                ? "present_user"
                : "account_automation";
            request.authTokenKind = authenticationKind === "present_user"
                ? "account"
                : "api_token";
            if (authenticationKind === "present_user") request.authTokenLegacy = false;
            if (authenticationKind === "external_action") {
                request.externalActionExecutionAuthorized = true;
                request.externalActionEffectActionId = externalAction?.effectActionId;
                request.externalActionInputConstraints = { models: null, permissionModes: null };
                request.externalActionExecutionTarget = externalAction
                    ? { kind: "session", sessionId: externalAction.targetSessionId }
                    : undefined;
            }
        });
        registerDiscussionRoutes(app);
        return { app, actor };
    }

    it('reads three authorized summaries in one batch and omits private and missing Discussions', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(other.id, [owner.id]);
        const create = async (actorAccountId: string, title: string, shared = false) => {
            const result = await createDiscussion({ authentication, actorAccountId, request: {
                creationLocalId: crypto.randomUUID(), titleContent: plainTitle(title),
                participants: shared ? [{ kind: 'account', accountId: owner.id }] : [],
                firstMessage: { localId: crypto.randomUUID(), content: plainBody('Review'), mentionedAccountIds: [] },
            } });
            if (!result.ok) throw new Error(result.error);
            return result.value.discussion.id;
        };
        const ids = [
            await create(owner.id, 'First'),
            await create(owner.id, 'Second'),
            await create(other.id, 'Shared', true),
        ];
        const privateId = await create(other.id, 'Private');
        const { app } = createApp(owner.id);
        try {
            const response = await app.inject({ method: 'POST', url: '/v1/discussions/read-batch',
                payload: { discussionIds: [...ids, ids[0], privateId, 'missing'] } });
            expect(response.statusCode).toBe(200);
            const { discussions, refusals } = DiscussionReadBatchResponseV1Schema.parse(response.json());
            expect(discussions.map(row => row.id).sort()).toEqual([...ids].sort());
            expect(refusals ?? []).toEqual([]);
            for (const id of ids) {
                const exact = await app.inject({ method: 'GET', url: `/v1/discussions/${id}` });
                expect(exact.statusCode).toBe(200);
                // Who reads as a guest is a fact of the detail read only.
                const { publicReviewHasGuestReaders, ...summary } = exact.json().discussion;
                expect(publicReviewHasGuestReaders).toBe(false);
                expect(discussions.find(row => row.id === id)).toEqual(summary);
            }
            const refused = await app.inject({ method: 'GET', url: `/v1/discussions/${privateId}` });
            expect(refused.statusCode).toBe(404);
        } finally { await app.close(); }
    });

    it('stores the Discussion check-in override with live management authority and preserves inherit versus never pause', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(owner.id, [reader.id, outsider.id]);
        const created = await createDiscussion({ authentication, actorAccountId: owner.id, request: {
            creationLocalId: crypto.randomUUID(), titleContent: plainTitle('Check-in policy'),
            participants: [{ kind: 'account', accountId: reader.id }],
            firstMessage: { localId: crypto.randomUUID(), content: plainBody('Review'), mentionedAccountIds: [] },
        } });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        const { app, actor } = createApp(owner.id);
        const url = `/v1/discussions/${discussionId}/settings`;
        try {
            const unattended = createApp(owner.id, 'api_token').app;
            try {
                expect((await unattended.inject({ method: 'PUT', url, payload: { settings: {} } })).statusCode).toBe(403);
            } finally { await unattended.close(); }
            expect((await app.inject({ method: 'GET', url })).json()).toEqual({ discussionId, settings: {} });
            for (const afterTurns of [null, 9]) {
                const settings = { coordination: { autonomousCheckIn: { afterTurns } } };
                const response = await app.inject({ method: 'PUT', url, payload: { settings } });
                expect(response.statusCode).toBe(200);
                expect(response.json()).toEqual({ discussionId, settings });
                expect((await app.inject({ method: 'GET', url })).json()).toEqual({ discussionId, settings });
            }
            actor.accountId = reader.id;
            expect((await app.inject({ method: 'GET', url })).statusCode).toBe(200);
            expect((await app.inject({ method: 'PUT', url, payload: { settings: {} } })).statusCode).toBe(403);
            await db.discussionGrant.update({ where: { principalKind: 'account', discussionId_accountId: { discussionId, accountId: reader.id } },
                data: { accessLevel: 'admin' } });
            expect((await app.inject({ method: 'PUT', url, payload: { settings: {} } })).statusCode).toBe(200);
            actor.accountId = outsider.id;
            expect((await app.inject({ method: 'GET', url })).statusCode).toBe(404);
            actor.accountId = owner.id;
            expect((await app.inject({ method: 'GET', url: '/v1/discussions/missing/settings' })).statusCode).toBe(404);
            for (const settings of [{ coordination: { autonomousCheckIn: { afterTurns: 0 } } }, { forged: true }]) {
                expect((await app.inject({ method: 'PUT', url, payload: { settings } })).statusCode).toBe(400);
            }
            expect((await app.inject({ method: 'PUT', url, payload: { settings: {} } })).json())
                .toEqual({ discussionId, settings: {} });
            await db.discussion.update({ where: { id: discussionId }, data: { settingsV1: {
                coordination: { autonomousCheckIn: { afterTurns: null, futureSetting: true } }, futureSetting: true,
            } } });
            expect((await app.inject({ method: 'GET', url })).json()).toEqual({ discussionId,
                settings: { coordination: { autonomousCheckIn: { afterTurns: null } } } });
            await db.discussion.update({ where: { id: discussionId }, data: { settingsV1: {
                coordination: { autonomousCheckIn: { afterTurns: 0 } },
            } } });
            expect((await app.inject({ method: 'GET', url })).statusCode).toBe(409);
        } finally { await app.close(); }
    });

    it.each(['plain', 'e2ee'] as const)('sets a default, then asks it only for an unaddressed %s message', async mode => {
        const ownerId = mode === 'e2ee' ? (await createRotatedE2eeAccount()).accountId : (await fixture()).owner.id;
        const { app } = createApp(ownerId);
        try {
            const { discussionId, firstMessageId, content, createSession, invite, post, settingsUrl } =
                await defaultResponderFixture(app, ownerId, mode);
            const responder = await createSession();
            const named = await createSession();
            const watcher = await createSession();
            const everyMessage = await createSession();
            await invite(responder.id, 'when_mentioned');
            await invite(named.id, 'when_mentioned');
            await invite(watcher.id, 'watches_and_speaks_up');
            await invite(everyMessage.id, 'every_message');
            const ref = { kind: 'session' as const, sessionId: responder.id };
            const save = (settings: object, headers?: typeof settingsAccept) => app.inject({
                method: 'PUT', url: settingsUrl, payload: { settings }, headers,
            });
            const read = () => app.inject({ method: 'GET', url: settingsUrl, headers: settingsAccept });
            const checkIn = { coordination: { autonomousCheckIn: { afterTurns: 9 } } };
            const empty = await read();
            expect(empty.json()).toEqual({ discussionId, settings: { defaultResponder: null } });
            expect((await save(checkIn)).statusCode).toBe(200);
            const set = await save({ defaultResponder: ref }, settingsAccept);
            expect(set.statusCode, set.body).toBe(200);
            expect(set.json()).toEqual({ discussionId, settings: { ...checkIn, defaultResponder: ref } });
            const newest = await read();
            const old = await app.inject({ method: 'GET', url: settingsUrl, headers: { 'if-none-match': newest.headers.etag } });
            expect(old.statusCode, old.body).toBe(200);
            expect(old.headers.etag).not.toBe(newest.headers.etag);
            expect(newest.headers.vary?.toLowerCase()).toContain('accept');
            expect(DiscussionSettingsResponseV1Schema.parse(old.json())).toEqual({ discussionId, settings: checkIn });
            for (const settings of [{}, checkIn]) {
                expect(DiscussionSettingsResponseV1Schema.parse((await save(settings)).json())).toEqual({ discussionId, settings });
                expect((await read()).json()).toEqual({ discussionId, settings: { ...settings, defaultResponder: ref } });
            }

            const assertDelivery = async (result: Awaited<ReturnType<typeof post>>, destinations: string[], direct: string[]) => {
                expect(result.statusCode, result.body).toBe(200);
                const { message } = DiscussionPostResponseV1Schema.parse(result.json());
                expect(message.addressingV1?.participantSessionIds ?? []).toEqual([...destinations].sort());
                const watcherIds = message.addressingV1?.watcherSessionIds ?? [];
                expect(message.participantDeliveryV1?.map(row => row.participantSessionId).sort() ?? [])
                    .toEqual(destinations.filter(id => !watcherIds.includes(id)).sort());
                const stored = await db.discussionMessage.findUniqueOrThrow({ where: { id: message.id } });
                expect(StoredDiscussionMessageAddressingSchema.parse(stored.addressingV1).directlyAddressedByPersonSessionIds ?? []).toEqual(direct);
            };
            await assertDelivery(await post({}), [responder.id, watcher.id, everyMessage.id], [responder.id]);
            const sessionMention = { kind: 'session' as const, sessionId: named.id };
            const accountMention = { kind: 'account' as const, accountId: ownerId };
            const mention = (participant: typeof sessionMention | typeof accountMention) => mode === 'e2ee' ? content : {
                t: 'plain', v: { v: 1, parts: [{ t: 'mention', participant }] },
            };
            await assertDelivery(await post({ mentionedSessionIds: [named.id], content: mention(sessionMention) }), [watcher.id, everyMessage.id, named.id], [named.id]);
            await assertDelivery(await post({ mentionedAccountIds: [ownerId], content: mention(accountMention) }), [watcher.id, everyMessage.id], []);
            await assertDelivery(await post({ replyTarget: { kind: 'message', messageId: firstMessageId } }), [watcher.id, everyMessage.id], []);
            await assertDelivery(await post({ localId: `discussion-nobody:${crypto.randomUUID()}` }), [watcher.id, everyMessage.id], []);
            await assertDelivery(await post({ localId: buildDiscussionWorkflowQuestionLocalId(crypto.randomUUID()) }), [], []);
            await assertDelivery(await post({ localId: buildDiscussionWorkflowQuestionLocalId(crypto.randomUUID()),
                mentionedSessionIds: [named.id], content: mention(sessionMention) }), [named.id], [named.id]);
            const agent = await postDiscussionMessage({ authentication, actorAccountId: ownerId, discussionId,
                producer: { v: 1, kind: 'agent', sessionId: named.id },
                request: { localId: crypto.randomUUID(), content, mentionedAccountIds: [],
                    ...(mode === 'e2ee' ? { requestEqualityEvidenceV1: { kind: 'e2eeTag', tag: 'D'.repeat(43) } as const } : {}) },
            });
            expect(agent).toMatchObject({ ok: true, value: { message: { addressingV1: { participantSessionIds: [watcher.id] } } } });
            if (!agent.ok) throw new Error('Expected the Agent message to commit');
            await assertDelivery(await post({ replyTarget: { kind: 'message', messageId: agent.value.message.id } }), [watcher.id, everyMessage.id], []);
            expect((await save({ defaultResponder: null }, settingsAccept)).json())
                .toEqual({ discussionId, settings: { ...checkIn, defaultResponder: null } });
        } finally { await app.close(); }
    });

    it('reads a stored slot only for a slot-aware client and still accepts legacy coordination edits', async () => {
        const { owner } = await fixture();
        const { app } = createApp(owner.id);
        try {
            const { discussionId, settingsUrl } = await defaultResponderFixture(app, owner.id, 'plain');
            const slot = { kind: 'model', participantSlotId: 'invited-model-slot' } as const;
            const stored = { defaultResponderSlot: slot };
            await db.discussion.update({ where: { id: discussionId }, data: { settingsV1: stored } });
            expect(DiscussionSettingsV1StoredSchema.parse(stored)).toEqual({});
            const modernUrl = settingsUrl + '?responderSlots=1';
            const modern = await app.inject({ method: 'GET', url: modernUrl, headers: settingsAccept });
            expect(modern.statusCode, modern.body).toBe(200);
            expect(modern.json()).toEqual({ discussionId, settings: { defaultResponder: slot } });
            const legacy = await app.inject({ method: 'GET', url: settingsUrl, headers: settingsAccept });
            expect(legacy.statusCode, legacy.body).toBe(200);
            expect(DiscussionSettingsV1Schema.parse(legacy.json().settings)).toEqual({ defaultResponder: null });
            expect(modern.headers.etag).not.toBe(legacy.headers.etag);
            const coordination = { autonomousCheckIn: { afterTurns: 9 } };
            const oldEdit = await app.inject({
                method: 'PUT', url: settingsUrl, headers: settingsAccept, payload: { settings: { coordination } },
            });
            expect(oldEdit.statusCode, oldEdit.body).toBe(200);
            const reread = await app.inject({ method: 'GET', url: modernUrl, headers: settingsAccept });
            expect(reread.json()).toEqual({ discussionId, settings: { coordination, defaultResponder: slot } });
            const prematureEdit = await app.inject({
                method: 'PUT', url: modernUrl, headers: settingsAccept, payload: { settings: { defaultResponder: slot } },
            });
            expect(prematureEdit.statusCode).toBe(400);
        } finally { await app.close(); }
    });

    it('sets an invited slot as default and posts without asking while that slot is unbound', async () => {
        const { owner } = await fixture();
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(owner.id, [reader.id]);
        const { app, actor } = createApp(owner.id);
        try {
            const { discussionId, createSession, invite: inviteAgent, post, settingsUrl } = await defaultResponderFixture(app, owner.id, 'plain');
            const everyMessage = await createSession();
            const inviteUrl = DISCUSSION_HTTP_PATHS_V1.invite.replace(':discussionId', discussionId);
            const slot = { kind: 'model', participantSlotId: crypto.randomUUID() } as const;
            const launch = { kind: 'crew_member', crewId: crypto.randomUUID(), crewRowId: crypto.randomUUID(),
                display: { name: 'Designer', agentIdentity: { pluginId: 'happier.agent.claude', localId: 'claude' } } };
            const invite = (payload: object) => app.inject({ method: 'POST', url: inviteUrl, payload });
            expect((await invite({ participant: { kind: 'account', accountId: reader.id } })).statusCode).toBe(200);
            expect((await invite({ participant: { ...slot, launch }, answerPolicy: 'when_addressed' })).statusCode).toBe(200);
            const saved = await app.inject({ method: 'PUT', url: settingsUrl + '?responderSlots=1',
                headers: settingsAccept, payload: { settings: { defaultResponder: slot } } });
            expect(saved.statusCode, saved.body).toBe(200);
            expect(saved.json().settings.defaultResponder).toEqual(slot);
            await inviteAgent(everyMessage.id, 'every_message');
            actor.accountId = reader.id;
            const result = await post({}, postAccept);
            expect(result.statusCode, result.body).toBe(200);
            // Waiting for one member never silences an agent that answers every message.
            expect(result.json().message.addressingV1?.participantSessionIds ?? []).toEqual([everyMessage.id]);
            expect(result.json().defaultResponderUnavailable).toBe(true);
            expect(result.json()).not.toHaveProperty('waitingDefaultResponderSlotId');
            const modern = await post({}, postAccept, true);
            expect(modern.statusCode, modern.body).toBe(200);
            expect(modern.json()).toMatchObject({ defaultResponderUnavailable: true, waitingDefaultResponderSlotId: slot.participantSlotId });
        } finally { await app.close(); }
    });

    it('commits without an unavailable default, keeps other deliveries, and preserves authored refusals', async () => {
        const { owner, outsider } = await fixture();
        const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
        await makeShareEligibleForTest(owner.id, [reader.id, outsider.id]);
        const { app, actor } = createApp(owner.id);
        try {
            const { discussionId, createSession, invite, post, settingsUrl } = await defaultResponderFixture(app, owner.id, 'plain');
            const responder = await createSession();
            const watcher = await createSession();
            const responderRef = { kind: 'session', sessionId: responder.id };
            await invite(responder.id, 'watches_and_speaks_up');
            await invite(watcher.id, 'watches_and_speaks_up');
            const save = (ref = responderRef) => app.inject({ method: 'PUT', url: settingsUrl,
                headers: settingsAccept, payload: { settings: { defaultResponder: ref } } });
            const inviteAccount = await app.inject({ method: 'POST', url: DISCUSSION_HTTP_PATHS_V1.invite.replace(':discussionId', discussionId),
                payload: { participant: { kind: 'account', accountId: reader.id } } });
            expect(inviteAccount.statusCode, inviteAccount.body).toBe(200);
            actor.accountId = reader.id;
            expect((await save()).statusCode).toBe(403);
            actor.accountId = owner.id;
            expect((await save()).statusCode).toBe(200);
            actor.accountId = reader.id;
            const readOnly = await app.inject({ method: 'GET', url: settingsUrl, headers: settingsAccept });
            expect(readOnly.json()).toEqual({ discussionId, settings: { defaultResponder: responderRef } });
            actor.accountId = owner.id;
            const direct = (await post({})).json().message;
            expect(direct.addressingV1.watcherSessionIds).toEqual([watcher.id]);
            expect((await db.discussionMessage.findUniqueOrThrow({ where: { id: direct.id } })).addressingV1)
                .toMatchObject({ directlyAddressedByPersonSessionIds: [responder.id] });
            const assertUnavailable = async () => {
                const localId = crypto.randomUUID();
                const sent = await post({ localId }, postAccept);
                expect(sent.statusCode, sent.body).toBe(200);
                expect(sent.json()).toMatchObject({ defaultResponderUnavailable: true, message: {
                    addressingV1: { participantSessionIds: [watcher.id], watcherSessionIds: [watcher.id] },
                } });
                const replay = await post({ localId }, postAccept);
                expect(DiscussionPostResponseV1Schema.parse(replay.json()).message.id).toBe(sent.json().message.id);
                expect(await db.discussionMessage.count({ where: { discussionId, localId } })).toBe(1);
            };
            const explicit = () => post({ mentionedSessionIds: [responder.id],
                content: { t: 'plain', v: { v: 1, parts: [{ t: 'mention', participant: responderRef }] } } });
            await db.session.update({ where: { id: responder.id }, data: { archivedAt: new Date() } });
            await assertUnavailable();
            expect((await explicit()).json()).toEqual({ error: 'discussion_subject_ineligible' });
            expect((await save()).json()).toEqual({ error: 'discussion_subject_ineligible' });
            await db.session.update({ where: { id: responder.id }, data: { archivedAt: null } });
            const binding = { discussionId_sessionId: { discussionId, sessionId: responder.id } };
            await db.discussionParticipant.update({ where: binding, data: { answerPolicy: 'reads_only' } });
            await assertUnavailable();
            await db.discussionParticipant.update({ where: binding, data: { answerPolicy: 'watches_and_speaks_up', removedAt: new Date() } });
            await assertUnavailable();
            expect((await explicit()).json()).toEqual({ error: 'discussion_invalid_mention' });
            await db.discussionParticipant.update({ where: binding, data: { removedAt: null } });
            const addViewer = (sessionId: string) => db.sessionGrant.create({ data: { principalKind: 'account', sessionId,
                accountId: outsider.id, createdByAccountId: owner.id, accessLevel: 'view' } });
            await addViewer(responder.id);
            await assertUnavailable();
            expect((await explicit()).json()).toMatchObject({ error: 'discussion_access_forbidden' });
            expect(DiscussionPostResponseV1Schema.parse((await post({})).json()).message.addressingV1?.participantSessionIds).toEqual([watcher.id]);
            await addViewer(watcher.id);
            expect((await post({}, postAccept)).json()).toMatchObject({ error: 'discussion_access_forbidden' });
        } finally { await app.close(); }
    });

    async function defaultResponderFixture(app: ReturnType<typeof createApp>['app'], ownerId: string, mode: 'plain' | 'e2ee') {
        const content = mode === 'plain' ? plainBody('Discussion question') : { t: 'encrypted' as const, c: 'sealed-body' };
        const titleContent = mode === 'plain' ? plainTitle('Default responder') : { t: 'encrypted' as const, c: 'sealed-title' };
        const tag = (character: string) => ({ kind: 'e2eeTag' as const, tag: character.repeat(43) });
        let encryptedInputs = {};
        if (mode === 'e2ee') {
            const recipient = await inReadSnapshot(tx => readAccountSealRecipientInTx(tx, ownerId));
            if (recipient.kind !== 'other') throw new Error('Expected the current Account X-Wing recipient');
            const sealed = prepareVerifiedOtherResourceRecipientEnvelopeV1({
                recipient: recipient.recipient, purpose: 'discussion', dataKey: tweetnacl.randomBytes(32),
                kem: await loadXWingDraft11(), randomBytes: tweetnacl.randomBytes,
            });
            encryptedInputs = { dataEncryptionKey: sealed.encryptedDataKey,
                expectedOwnerContentPublicKeyFingerprint: sealed.recipientContentPublicKeyFingerprint,
                creationEqualityEvidenceV1: tag('A') };
        }
        const created = await app.inject({ method: 'POST', url: collectionUrl(), payload: {
            ...encryptedInputs, creationLocalId: crypto.randomUUID(), titleContent,
            firstMessage: { localId: crypto.randomUUID(), content, mentionedAccountIds: [],
                ...(mode === 'e2ee' ? { requestEqualityEvidenceV1: tag('B') } : {}) },
        } });
        expect(created.statusCode, created.body).toBe(200);
        const { discussion, firstMessage } = created.json();
        const discussionId: string = discussion.id;
        return {
            discussionId, firstMessageId: String(firstMessage.id), content,
            settingsUrl: `/v1/discussions/${discussionId}/settings`,
            createSession: () => db.session.create({ data: { accountId: ownerId, encryptionMode: mode,
                tag: crypto.randomUUID(), metadata: mode === 'plain' ? JSON.stringify({ t: 'plain', v: {} }) : 'sealed-session-metadata' } }),
            async invite(sessionId: string, answerPolicy: string) {
                const invited = await app.inject({ method: 'POST', url: DISCUSSION_HTTP_PATHS_V1.invite.replace(':discussionId', discussionId),
                    payload: { participant: { kind: 'session', sessionId }, answerPolicy } });
                expect(invited.statusCode, invited.body).toBe(200);
            },
            post: (fields: object, headers?: typeof postAccept, slotNotice = false) => app.inject({ method: 'POST',
                url: messagesUrl(discussionId) + (slotNotice ? '?slotNotice=1' : ''), headers,
                payload: { localId: crypto.randomUUID(), content, mentionedAccountIds: [],
                    ...(mode === 'e2ee' ? { requestEqualityEvidenceV1: tag('C') } : {}), ...fields } }),
        };
    }

    it("creates and retries a Home Discussion without a Session", async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const { app } = createApp(owner.id);
        const payload = {
            creationLocalId: "standalone-create",
            titleContent: plainTitle("Independent"),
            firstMessage: { localId: "standalone-first", content: plainBody("Hello"), mentionedAccountIds: [] },
        };
        try {
            const created = await app.inject({ method: "POST", url: "/v1/discussions", payload });
            expect(created.statusCode).toBe(200);
            const retried = await app.inject({ method: "POST", url: "/v1/discussions", payload });
            expect(retried.statusCode).toBe(200);
            expect(retried.json().discussion.id).toBe(created.json().discussion.id);
            const listed = await app.inject({ method: "GET", url: "/v1/discussions" });
            expect(listed.statusCode).toBe(200);
            expect(listed.json().discussions.map((row: { id: string }) => row.id)).toContain(created.json().discussion.id);
            const legacy = await app.inject({ method: "GET", url: "/v2/sessions/unrelated/discussions" });
            expect(legacy.statusCode).toBe(404);
        } finally {
            await app.close();
        }
    });

    it("names the mentioned people who cannot read the Discussion when it refuses the message", async () => {
        const [owner, reader, outsider] = await Promise.all([1, 2, 3].map(() =>
            db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } })));
        const { app } = createApp(owner!.id);
        try {
            const created = await app.inject({ method: "POST", url: "/v1/discussions", payload: {
                creationLocalId: "names-missing", titleContent: plainTitle("Review"),
                firstMessage: { localId: "names-missing-first", content: plainBody("Hello"), mentionedAccountIds: [] } } });
            const discussionId = created.json().discussion.id;
            await db.discussionGrant.create({ data: { discussionId, principalKind: "account", accountId: reader!.id,
                accessLevel: "view", createdByAccountId: owner!.id } });
            const named = [reader!.id, outsider!.id].sort();
            const refused = await app.inject({ method: "POST", url: `/v1/discussions/${discussionId}/messages`, payload: {
                localId: "names-outsider", mentionedAccountIds: named, content: { t: "plain", v: { v: 1, parts: named.map(accountId =>
                    ({ t: "mention", participant: { kind: "account", accountId } })) } } } });
            expect(refused.statusCode, refused.body).toBe(400);
            expect(refused.json()).toEqual({ error: "discussion_invalid_mention", missingAccountIds: [outsider!.id] });
        } finally { await app.close(); }
    });

    it.each(["plain", "e2ee"] as const)("reserves three Crew members without exposing custody on a %s Discussion", async encryptionMode => {
        const owner = encryptionMode === "e2ee" ? await createRotatedE2eeAccount() : null;
        const ownerId = owner?.accountId ?? (await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode } })).id;
        const peerId = encryptionMode === "e2ee" ? (await createRotatedE2eeAccount()).accountId
            : (await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode } })).id;
        const dataKey = owner ? tweetnacl.randomBytes(32) : null;
        const { accountScopedWriteV2At } = await db.account.findUniqueOrThrow({ where: { id: ownerId } });
        const writePolicy = admitAccountWritePolicy({ mode: encryptionMode, accountScopedWriteV2At: accountScopedWriteV2At?.getTime() ?? null });
        await makeShareEligibleForTest(ownerId, [peerId]);
        const { app, actor } = createApp(ownerId);
        try {
            let envelopes = {};
            if (dataKey) {
                const kem = await loadXWingDraft11();
                const seal = async (accountId: string) => {
                    const recipient = await inReadSnapshot(tx => readAccountSealRecipientInTx(tx, accountId));
                    if (recipient.kind !== "other") throw new Error("Missing current recipient");
                    return prepareVerifiedOtherResourceRecipientEnvelopeV1({ recipient: recipient.recipient,
                        purpose: "discussion", dataKey, kem, randomBytes: tweetnacl.randomBytes });
                };
                const ownerEnvelope = await seal(ownerId);
                envelopes = {
                    dataEncryptionKey: ownerEnvelope.encryptedDataKey,
                    expectedOwnerContentPublicKeyFingerprint: ownerEnvelope.recipientContentPublicKeyFingerprint,
                    recipientKeyEnvelopes: [await seal(peerId)],
                    creationEqualityEvidenceV1: { kind: "e2eeTag", tag: "A".repeat(43) },
                };
            }
            const created = await app.inject({ method: "POST", url: DISCUSSION_HTTP_PATHS_V1.collection, payload: {
                ...envelopes, creationLocalId: crypto.randomUUID(),
                titleContent: encryptionMode === "plain" ? plainTitle("Crew") : { t: "encrypted", c: "sealed-title" },
                participants: [{ kind: "account", accountId: peerId }],
                firstMessage: { localId: crypto.randomUUID(), mentionedAccountIds: [],
                    ...(encryptionMode === "plain" ? { content: plainBody("Hello") } : {
                        content: { t: "encrypted", c: "sealed-body" },
                        requestEqualityEvidenceV1: { kind: "e2eeTag", tag: "B".repeat(43) },
                    }),
                },
            } });
            expect(created.statusCode, created.body).toBe(200);
            const discussionId = created.json().discussion.id;
            const url = (path: string) => path.replace(":discussionId", discussionId);
            const inviteUrl = url(DISCUSSION_HTTP_PATHS_V1.invite);
            const crewId = crypto.randomUUID();
            const members = await Promise.all(["Reviewer", "Editor", "Researcher"].map(async name => {
                const participant = { kind: "model", participantSlotId: crypto.randomUUID(), launch: {
                    kind: "crew_member", crewId, crewRowId: crypto.randomUUID(), display: {
                        name, agentIdentity: { pluginId: "happier.agent.claude", localId: "claude" },
                    },
                } } as const;
                const discussionParticipant = { discussionId, participantSlotId: participant.participantSlotId };
                const nameContent = dataKey ? sealSessionStoredContent({ mode: 'e2ee',
                    ctx: { encryptionKey: dataKey, encryptionVariant: 'dataKey' }, payload: { ...discussionParticipant, name } }) : null;
                if (nameContent?.t === 'plain') throw new Error('Expected the Crew name to be encrypted');
                const salt = createDiscussionParticipantLaunchSaltV1();
                const prepare = (launch = participant.launch): DiscussionStoredParticipantLaunchV1 => owner
                    ? sealFixtureDiscussionParticipantLaunch({ ...discussionParticipant, launch, writePolicy,
                        material: { type: 'contentRoot', contentRoot: owner.rotatedRoot }, salt, name: nameContent ?? undefined })
                    : launch;
                const stored = prepare();
                const invite = (launch = stored) => app.inject({
                    method: "POST", url: inviteUrl, payload: { participant: { ...participant, launch } },
                });
                const reserved = await invite();
                expect(reserved.statusCode, reserved.body).toBe(200);
                expect(reserved.json().modelParticipant).toMatchObject({ launch: stored, sessionId: null });
                const repeated = await invite();
                expect(repeated.statusCode, repeated.body).toBe(200);
                expect(repeated.json()).toMatchObject({ changed: false, modelParticipant: reserved.json().modelParticipant });

                const otherRow = prepare({ ...participant.launch, crewRowId: crypto.randomUUID() });
                const conflict = await invite(otherRow);
                expect(conflict.statusCode, conflict.body).toBe(409);
                expect(conflict.json()).toMatchObject({ error: "discussion_idempotency_conflict" });

                const admitBirth = (launch: DiscussionStoredParticipantLaunchV1) => inReadSnapshot(tx =>
                    readDiscussionParticipantBirthAdmissionInTx(tx, { accountId: ownerId, discussionParticipant, launch, authentication }));
                expect(await admitBirth(stored)).toEqual({ ok: true, value: { ...discussionParticipant, launch: stored, sessionId: null } });
                expect(await admitBirth(otherRow)).toEqual({ ok: false, error: "discussion_idempotency_conflict" });
                const { launch, ...shared } = reserved.json().modelParticipant;
                return nameContent ? { ...shared, display: { agentIdentity: participant.launch.display.agentIdentity }, sealedName: nameContent.c }
                    : { ...shared, display: participant.launch.display };
            }));
            expect(await db.session.count({ where: { accountId: ownerId } })).toBe(0);
            actor.accountId = peerId;
            const roster = await app.inject({ method: "GET", url: url(DISCUSSION_HTTP_PATHS_V1.participants) });
            expect(roster.statusCode, roster.body).toBe(200);
            expect(roster.json().participants).toHaveLength(3);
            expect(roster.json().participants).toEqual(expect.arrayContaining(members));
            // They are listed in the order they were invited, not by their slot's id.
            const slotIds = roster.json().participants.map((row: { participant: { participantSlotId: string } }) => row.participant.participantSlotId).sort();
            await db.discussionParticipant.updateMany({ where: { discussionId, participantSlotId: slotIds[0] }, data: { createdAt: new Date(Date.now() + 60_000) } });
            const reordered = await app.inject({ method: 'GET', url: url(DISCUSSION_HTTP_PATHS_V1.participants) });
            expect(reordered.json().participants.at(-1).participant.participantSlotId).toBe(slotIds[0]);
            await db.discussionParticipant.updateMany({ where: { discussionId, participantSlotId: slotIds[0] }, data: { createdAt: new Date(members.find(member => member.participant.participantSlotId === slotIds[0])!.createdAt) } });
            const withInviters = await app.inject({ method: 'GET', url: url(DISCUSSION_HTTP_PATHS_V1.participants) + '?inviters=1' });
            expect(withInviters.statusCode, withInviters.body).toBe(200);
            expect(withInviters.json().participants).toEqual(expect.arrayContaining(members.map(member => ({
                ...member, invitedByAccountId: ownerId, crewInvitation: true,
            }))));
            const slot = members[0]!.participant as { kind: 'model'; participantSlotId: string };
            actor.accountId = ownerId;
            const ownRoster = await app.inject({ method: 'GET', url: url(DISCUSSION_HTTP_PATHS_V1.participants) + '?inviters=1' });
            expect(ownRoster.statusCode, ownRoster.body).toBe(200);
            const ownRow = ownRoster.json().participants.find((row: { participant: typeof slot }) =>
                row.participant.participantSlotId === slot.participantSlotId);
            expect(ownRow).toMatchObject({ launch: owner ? { kind: 'sealed', crewInvitation: true } : { kind: 'crew_member', crewId },
                crewInvitation: true });
            const settingsUrl = `/v1/discussions/${discussionId}/settings?responderSlots=1`;
            const saved = await app.inject({ method: 'PUT', url: settingsUrl, headers: settingsAccept,
                payload: { settings: { defaultResponder: slot } } });
            expect(saved.statusCode, saved.body).toBe(200);
            const post = (tag: string, sessionId?: string) => app.inject({ method: 'POST', url: messagesUrl(discussionId) + '?slotNotice=1',
                headers: postAccept,
                payload: { localId: crypto.randomUUID(), mentionedAccountIds: [], ...(sessionId ? { mentionedSessionIds: [sessionId] } : {}),
                    ...(encryptionMode === 'e2ee'
                        ? { content: { t: 'encrypted', c: 'sealed-body' }, requestEqualityEvidenceV1: { kind: 'e2eeTag', tag: tag.repeat(43) } }
                        : { content: sessionId ? { t: 'plain', v: { v: 1, parts: [{ t: 'mention', participant: { kind: 'session', sessionId } }] } }
                            : plainBody('Question') }) },
            });
            actor.accountId = peerId;
            const waiting = await post('C');
            expect(waiting.statusCode, waiting.body).toBe(200);
            expect(waiting.json()).toMatchObject({ waitingDefaultResponderSlotId: slot.participantSlotId });
            expect(waiting.json().message.addressingV1?.participantSessionIds ?? []).toEqual([]);
            actor.accountId = ownerId;
            const session = await db.session.create({ data: { accountId: ownerId, encryptionMode,
                tag: crypto.randomUUID(), metadata: encryptionMode === 'plain' ? JSON.stringify({ t: 'plain', v: {} }) : 'sealed-session-metadata',
                originKind: 'discussion', originDiscussionId: discussionId, originDiscussionParticipantSlotId: slot.participantSlotId } });
            const birth = await inTx(tx => bindDiscussionParticipantSessionInTx(tx, {
                accountId: ownerId, authentication, sessionId: session.id,
                discussionParticipant: { discussionId, participantSlotId: slot.participantSlotId }, launch: ownRow.launch,
            }));
            expect(birth).toMatchObject({ ok: true, value: { sessionId: session.id } });
            const firstAsk = await post('D', session.id);
            expect(firstAsk.statusCode, firstAsk.body).toBe(200);
            expect(firstAsk.json().message.addressingV1.participantSessionIds).toEqual([session.id]);
            actor.accountId = peerId;
            const reopened = await app.inject({ method: 'GET', url: settingsUrl, headers: settingsAccept });
            expect(reopened.statusCode, reopened.body).toBe(200);
            expect(reopened.json().settings.defaultResponder).toEqual(slot);
            const peerAsk = await post('E');
            expect(peerAsk.statusCode, peerAsk.body).toBe(200);
            expect(peerAsk.json().message.addressingV1.participantSessionIds).toEqual([session.id]);
            expect(peerAsk.json()).not.toHaveProperty('waitingDefaultResponderSlotId');
        } finally { await app.close(); }
    });

    it("reserves and removes a strict model slot through the actual participant HTTP owner", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const { app } = createApp(owner.id);
        try {
            const created = await app.inject({ method: "POST", url: DISCUSSION_HTTP_PATHS_V1.collection, payload: {
                creationLocalId: crypto.randomUUID(), titleContent: plainTitle("Models"),
                firstMessage: { localId: crypto.randomUUID(), content: plainBody("Hello"), mentionedAccountIds: [] },
            } });
            expect(created.statusCode).toBe(200);
            const discussionId: string = created.json().discussion.id;
            const url = (path: string) => path.replace(":discussionId", discussionId);
            const participant = { kind: "model", participantSlotId: crypto.randomUUID(), launch: {
                executionTarget: { serverId: "home", machineId: "machine" }, directory: { kind: "path", path: "/tmp" },
                agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.claude", localId: "claude" } },
            } };
            const invited = await app.inject({ method: "POST", url: url(DISCUSSION_HTTP_PATHS_V1.invite), payload: { participant } });
            expect(invited.statusCode).toBe(200);
            expect(invited.json()).toMatchObject({ changed: true, modelParticipant: {
                participant: { kind: "model", participantSlotId: participant.participantSlotId }, sessionId: null, launch: participant.launch,
            } });
            const settings = url(DISCUSSION_HTTP_PATHS_V1.settings);
            const unset = await app.inject({ method: "PUT", url: settings, headers: settingsAccept, payload: {
                settings: { defaultResponder: { kind: "session", sessionId: participant.participantSlotId } },
            } });
            expect(unset.json()).toEqual({ error: "discussion_subject_ineligible" });
            const retried = await app.inject({ method: "POST", url: url(DISCUSSION_HTTP_PATHS_V1.invite), payload: { participant } });
            expect(retried.statusCode).toBe(200);
            expect(retried.json().modelParticipant).toEqual(invited.json().modelParticipant);
            expect((await app.inject({ method: "GET", url: url(DISCUSSION_HTTP_PATHS_V1.participants) })).json().participants)
                .toEqual([invited.json().modelParticipant]);
            expect((await app.inject({ method: "POST", url: url(DISCUSSION_HTTP_PATHS_V1.invite), payload: {
                participant: { ...participant, launch: { ...participant.launch, initialInput: { text: "Do not run" } } },
            } })).statusCode).toBe(400);
            for (const changed of [true, false]) {
                const removed = await app.inject({ method: "DELETE", url: url(DISCUSSION_HTTP_PATHS_V1.participant), payload: {
                    participant: { kind: "model", participantSlotId: participant.participantSlotId },
                } });
                expect(removed.statusCode).toBe(200);
                expect(removed.json()).toMatchObject({ changed });
                expect(removed.json()).not.toHaveProperty("ownedSession");
            }
            expect(await db.session.count({ where: { accountId: owner.id } })).toBe(0);
        } finally { await app.close(); }
    });

    it("invites, reads and self-leaves through one independent grant owner", async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const invitee = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        const outsider = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" } });
        await makeShareEligibleForTest(owner.id, [invitee.id, outsider.id]);
        const { app, actor } = createApp(owner.id);
        try {
            const created = await app.inject({ method: "POST", url: DISCUSSION_HTTP_PATHS_V1.collection, payload: {
                creationLocalId: crypto.randomUUID(), titleContent: plainTitle("Invited only"),
                firstMessage: { localId: crypto.randomUUID(), content: plainBody("Private"), mentionedAccountIds: [] },
            } });
            expect(created.statusCode).toBe(200);
            const discussionId: string = created.json().discussion.id;
            const url = (path: string) => path.replace(":discussionId", discussionId);
            const invited = await app.inject({ method: "POST", url: url(DISCUSSION_HTTP_PATHS_V1.invite), payload: {
                participant: { kind: "account", accountId: invitee.id },
            } });
            expect(invited.statusCode).toBe(200);
            actor.accountId = outsider.id;
            expect((await app.inject({ method: "GET", url: url(DISCUSSION_HTTP_PATHS_V1.discussion) })).statusCode).toBe(404);
            actor.accountId = invitee.id;
            expect((await app.inject({ method: "GET", url: url(DISCUSSION_HTTP_PATHS_V1.discussion) })).statusCode).toBe(200);
            expect((await app.inject({ method: "POST", url: url(DISCUSSION_HTTP_PATHS_V1.leave), payload: { accountId: owner.id } })).statusCode).toBe(400);
            for (const changed of [true, false]) {
                const left = await app.inject({ method: "POST", url: url(DISCUSSION_HTTP_PATHS_V1.leave) });
                expect(left.statusCode).toBe(200);
                expect(left.json()).toMatchObject({ access: null, changed });
            }
            expect((await app.inject({ method: "GET", url: url(DISCUSSION_HTTP_PATHS_V1.discussion) })).statusCode).toBe(404);
            actor.accountId = owner.id;
            expect((await app.inject({ method: "POST", url: url(DISCUSSION_HTTP_PATHS_V1.leave) })).statusCode).toBe(409);
            expect((await app.inject({ method: "GET", url: url(DISCUSSION_HTTP_PATHS_V1.discussion) })).json().discussion.ownerAccountId).toBe(owner.id);
        } finally {
            await app.close();
        }
    });

    it("blocks a reviewed audience that gained a reader, then retries and replays the same post", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const reader = await db.account.create({ data: { encryptionMode: "plain" } });
        const later = await db.account.create({ data: { encryptionMode: "plain" } });
        await makeShareEligibleForTest(owner.id, [reader.id, later.id]);
        const { app, actor } = createApp(owner.id);
        try {
            const created = await app.inject({ method: "POST", url: DISCUSSION_HTTP_PATHS_V1.collection, payload: {
                creationLocalId: crypto.randomUUID(), titleContent: plainTitle("Review"),
                firstMessage: { localId: crypto.randomUUID(), content: plainBody("Initial"), mentionedAccountIds: [] },
            } });
            expect(created.statusCode, created.body).toBe(200);
            const id = created.json().discussion.id;
            const path = (template: string) => template.replace(":discussionId", id);
            const roster = (review: boolean, receipt?: string) => app.inject({ method: "GET", url: path(DISCUSSION_HTTP_PATHS_V1.participants),
                ...(review ? { headers: { accept: "application/vnd.happier.discussion-audience.v1+json",
                    ...(receipt ? { "x-happier-reviewed-discussion-audience": receipt } : {}) } } : {}) });
            const matches = async (receipt: string, expected: boolean) => {
                const response = await roster(true, receipt);
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({ audiencePreview: { matchesReviewedAudience: expected } });
            };
            const preview = async () => {
                const response = await roster(true);
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({ audiencePreview: { reviewedAudience: expect.any(String), homeReadable: true } });
                return response.json().audiencePreview.reviewedAudience as string;
            };
            const invite = async (accountId: string) => {
                const answer = await app.inject({ method: "POST", url: path(DISCUSSION_HTTP_PATHS_V1.invite),
                    payload: { participant: { kind: "account", accountId } } });
                expect(answer.statusCode, answer.body).toBe(200);
            };
            const post = (localId: string, reviewedAudience?: string) => app.inject({ method: "POST", url: messagesUrl(id),
                payload: { localId, content: plainBody("Reviewed"), mentionedAccountIds: [],
                    ...(reviewedAudience === undefined ? {} : { reviewedAudience }) } });
            const initialAudience = await preview();
            expect((await roster(false)).json()).not.toHaveProperty("audiencePreview");
            await matches(initialAudience, true);
            await invite(reader.id);
            await matches(initialAudience, false);
            const localId = crypto.randomUUID();
            const refused = await post(localId, initialAudience);
            expect(refused.statusCode, refused.body).toBe(409);
            expect(refused.json()).toEqual({ error: "discussion_audience_changed" });
            expect(await db.discussionMessage.count({ where: { discussionId: id } })).toBe(1);

            const reviewed = await preview();
            await matches(reviewed, true);
            const retried = await post(localId, reviewed);
            expect(retried.statusCode, retried.body).toBe(200);
            actor.accountId = reader.id;
            const left = await app.inject({ method: "POST", url: path(DISCUSSION_HTTP_PATHS_V1.leave) });
            expect(left.statusCode, left.body).toBe(200);
            actor.accountId = owner.id;
            await matches(reviewed, true);
            const narrowed = await post(crypto.randomUUID(), reviewed);
            expect(narrowed.statusCode, narrowed.body).toBe(200);
            await invite(later.id);
            const replayed = await post(localId, reviewed);
            expect(replayed.statusCode, replayed.body).toBe(200);
            expect(replayed.json().message.id).toBe(retried.json().message.id);
            expect(await db.discussionMessage.count({ where: { discussionId: id } })).toBe(3);

            const unreviewed = await post(crypto.randomUUID());
            expect(unreviewed.statusCode, unreviewed.body).toBe(200);
            expect(await db.discussionMessage.count({ where: { discussionId: id } })).toBe(4);
        } finally {
            await app.close();
        }
    });

    it("blocks a reviewed audience when an encrypted Discussion becomes Home-readable", async () => {
        const { accountId } = await createRotatedE2eeAccount();
        const sealRecipient = await inReadSnapshot(tx => readAccountSealRecipientInTx(tx, accountId));
        if (sealRecipient.kind !== 'other') throw new Error('Expected the current Account X-Wing recipient');
        const { encryptedDataKey, recipientContentPublicKeyFingerprint } = prepareVerifiedOtherResourceRecipientEnvelopeV1({
            recipient: sealRecipient.recipient, purpose: 'discussion', dataKey: tweetnacl.randomBytes(32),
            kem: await loadXWingDraft11(), randomBytes: tweetnacl.randomBytes,
        });
        const created = await createDiscussion({ authentication, actorAccountId: accountId, request: {
            creationLocalId: crypto.randomUUID(), creationEqualityEvidenceV1: { kind: "e2eeTag", tag: "A".repeat(43) },
            dataEncryptionKey: encryptedDataKey,
            expectedOwnerContentPublicKeyFingerprint: recipientContentPublicKeyFingerprint,
            titleContent: { t: "encrypted", c: "sealed-title" },
            firstMessage: { localId: crypto.randomUUID(), content: { t: "encrypted", c: "sealed-message" },
                requestEqualityEvidenceV1: { kind: "e2eeTag", tag: "B".repeat(43) }, mentionedAccountIds: [] },
        } });
        if (!created.ok) throw new Error(created.error);
        const id = created.value.discussion.id;
        const { app } = createApp(accountId);
        try {
            const preview = await app.inject({ method: "GET", url: DISCUSSION_HTTP_PATHS_V1.participants.replace(":discussionId", id),
                headers: { accept: "application/vnd.happier.discussion-audience.v1+json" } });
            expect(preview.statusCode, preview.body).toBe(200);
            expect(preview.json()).toMatchObject({ audiencePreview: { reviewedAudience: expect.any(String), homeReadable: false } });
            // Model the committed state of a conversion while this preview is open.
            await db.account.update({ where: { id: accountId }, data: { encryptionMode: "plain" } });
            await db.discussion.update({ where: { id }, data: {
                encryptionMode: "plain", dataEncryptionKey: Buffer.from(decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)),
                titleContent: plainTitle("Now Home-readable"),
            } });
            const refused = await app.inject({ method: "POST", url: messagesUrl(id), payload: {
                localId: crypto.randomUUID(), content: plainBody("Reviewed"), mentionedAccountIds: [],
                reviewedAudience: preview.json().audiencePreview.reviewedAudience,
            } });
            expect(refused.statusCode, refused.body).toBe(409);
            expect(refused.json()).toEqual({ error: "discussion_audience_changed" });
            expect(await db.discussionMessage.count({ where: { discussionId: id } })).toBe(1);
        } finally {
            await app.close();
        }
    });


    async function reviewedAudienceFor(app: ReturnType<typeof createApp>['app'], id: string, headers?: Record<string, string>) {
        const response = await app.inject({
            method: 'GET', url: DISCUSSION_HTTP_PATHS_V1.participants.replace(':discussionId', id),
            headers: { ...headers, accept: 'application/vnd.happier.discussion-audience.v1+json' },
        });
        expect(response.statusCode, response.body).toBe(200);
        const preview = DiscussionParticipantsListResponseV1Schema.parse(response.json()).audiencePreview;
        if (!preview?.reviewedAudience) throw new Error('Expected a reviewed Discussion audience');
        return { ...preview, reviewedAudience: preview.reviewedAudience };
    }

    it('preserves the addressed Session disclosure refusal for a reviewed post', async () => {
        const { owner, outsider, session } = await fixture();
        await makeShareEligibleForTest(owner.id, outsider.id);
        const created = await createDiscussion({ authentication, actorAccountId: owner.id, request: {
            creationLocalId: crypto.randomUUID(), titleContent: plainTitle('Disclosure'),
            firstMessage: { localId: crypto.randomUUID(), content: plainBody('Start'), mentionedAccountIds: [] },
        } });
        if (!created.ok) throw new Error(created.error);
        const { id } = created.value.discussion;
        const participant = { kind: 'session' as const, sessionId: session.id };
        const app = createAuthenticatedTestApp();
        registerDiscussionRoutes(app);
        const headers = { 'x-test-user-id': owner.id };
        try {
            const invited = await app.inject({ method: 'POST', url: DISCUSSION_HTTP_PATHS_V1.invite.replace(':discussionId', id), headers,
                payload: { participant, answerPolicy: 'when_addressed' } });
            expect(invited.statusCode, invited.body).toBe(200);
            const { reviewedAudience } = await reviewedAudienceFor(app, id, headers);
            await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id,
                accountId: outsider.id, createdByAccountId: owner.id, accessLevel: 'view' } });
            const question = { localId: crypto.randomUUID(), mentionedAccountIds: [], mentionedSessionIds: [session.id],
                content: { t: 'plain', v: { v: 1, parts: [{ t: 'mention', participant }] } } };
            const send = (payload: object) => app.inject({ method: 'POST', url: messagesUrl(id), headers, payload });
            const ordinary = await send(question);
            expect(ordinary.statusCode, ordinary.body).toBe(403);
            expect(ordinary.json()).toEqual({ error: 'discussion_access_forbidden', missingAccountIds: [outsider.id] });
            const reviewed = await send({ ...question, reviewedAudience });
            expect.soft(reviewed.statusCode, reviewed.body).toBe(ordinary.statusCode);
            expect(reviewed.json()).toEqual(ordinary.json());
            expect(await db.discussionMessage.count({ where: { discussionId: id } })).toBe(1);
        } finally { await app.close(); }
    });

    it.each(['team', 'group'] as const)('accepts future members of a reviewed %s and refuses new grants', async kind => {
        const { owner, outsider, session } = await fixture();
        const { id } = await seedDiscussion({ ownerId: owner.id, sessionId: session.id,
            creationLocalId: crypto.randomUUID(), localId: crypto.randomUUID() });
        const team = await db.team.create({ data: { name: 'Reviewed readers' } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('Reviewed group') } });
        const grant = { accessLevel: 'edit' as const, createdByAccountId: owner.id, discussionId: id };
        await db.discussionGrant.create({ data: { ...grant, principalKind: kind,
            ...(kind === 'team' ? { teamId: team.id } : { teamGroupId: group.id }) } });
        const { app, actor } = createApp(owner.id);
        try {
            const preview = await reviewedAudienceFor(app, id);
            expect(preview.includesFutureTeamMembers).toBe(true);
            const send = () => app.inject({ method: 'POST', url: messagesUrl(id), payload: {
                localId: crypto.randomUUID(), content: plainBody('Reviewed'), mentionedAccountIds: [],
                reviewedAudience: preview.reviewedAudience,
            } });
            const member = await db.teamMembership.create({ data: { teamId: team.id, accountId: outsider.id, role: 'member' } });
            if (kind === 'group') await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id,
                teamMembershipId: member.id, nativeContribution: true } });
            actor.accountId = outsider.id;
            const firstMessage = await app.inject({ method: 'POST', url: messagesUrl(id), payload: {
                localId: crypto.randomUUID(), content: plainBody('First message from a member'), mentionedAccountIds: [],
            } });
            expect(firstMessage.statusCode, firstMessage.body).toBe(200);
            actor.accountId = owner.id;
            const current = await reviewedAudienceFor(app, id, { 'x-happier-reviewed-discussion-audience': preview.reviewedAudience });
            expect.soft(current.matchesReviewedAudience).toBe(true);
            const joined = await send();
            expect.soft(joined.statusCode, joined.body).toBe(200);

            const otherTeam = await db.team.create({ data: { name: 'Unreviewed readers' } });
            const otherGroup = await db.teamGroup.create({ data: { teamId: otherTeam.id, name: storedPlainPrivateLabel('Unreviewed group') } });
            const additions = [
                { principalKind: 'account' as const, accountId: outsider.id },
                { principalKind: 'team' as const, teamId: otherTeam.id },
                { principalKind: 'group' as const, teamGroupId: otherGroup.id },
            ];
            for (const added of additions) {
                const newGrant = await db.discussionGrant.create({ data: { ...grant, ...added } });
                const widened = await send();
                expect.soft(widened.statusCode, widened.body).toBe(409);
                expect.soft(widened.json()).toEqual({ error: 'discussion_audience_changed' });
                await db.discussionGrant.delete({ where: { id: newGrant.id } });
            }
            expect(await db.discussionMessage.count({ where: { discussionId: id } })).toBe(3);
        } finally { await app.close(); }
    });

    it('refuses wider review link audiences and accepts renewal', async () => {
        const { owner, session } = await fixture();
        const { id } = await seedDiscussion({ ownerId: owner.id, sessionId: session.id,
            creationLocalId: crypto.randomUUID(), localId: crypto.randomUUID() });
        const artifact = await createArtifact({ actorUserId: owner.id, artifactId: crypto.randomUUID(),
            header: decodeBase64(encodePlainArtifactStoredContent({ title: 'Review', kind: 'markdown' })),
            body: decodeBase64(encodePlainArtifactStoredContent({ body: 'Review' })),
            dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!artifact.ok) throw new Error(artifact.error);
        await db.discussion.update({ where: { id }, data: { publicReviewArtifactId: artifact.artifact.id } });
        const { app } = createApp(owner.id);
        try {
            const { reviewedAudience } = await reviewedAudienceFor(app, id);
            const share = await db.publicSessionShare.create({ data: { createdByUserId: owner.id, artifactId: artifact.artifact.id,
                tokenHash: crypto.getRandomValues(new Uint8Array(32)), reviewDiscussionId: id,
                commentMode: 'open', commentVisibility: 'author_and_owner' } });
            const send = (receipt: string) => app.inject({ method: 'POST', url: messagesUrl(id), payload: {
                localId: crypto.randomUUID(), content: plainBody('Reviewed'), mentionedAccountIds: [], reviewedAudience: receipt,
            } });
            const opened = await send(reviewedAudience);
            expect.soft(opened.statusCode, opened.body).toBe(409);
            expect.soft(opened.json()).toEqual({ error: 'discussion_audience_changed' });

            const privateReplies = await reviewedAudienceFor(app, id);
            expect(privateReplies.publicReviewReplies).toBe('author_and_owner');
            await db.publicSessionShare.update({ where: { id: share.id }, data: { commentVisibility: 'everyone' } });
            const widened = await send(privateReplies.reviewedAudience);
            expect.soft(widened.statusCode, widened.body).toBe(409);
            expect.soft(widened.json()).toEqual({ error: 'discussion_audience_changed' });
            expect(await db.discussionMessage.count({ where: { discussionId: id } })).toBe(1);

            const publicReplies = await reviewedAudienceFor(app, id);
            expect(publicReplies.publicReviewReplies).toBe('everyone');
            await db.publicSessionShare.update({ where: { id: share.id }, data: {
                tokenHash: crypto.getRandomValues(new Uint8Array(32)),
            } });
            const renewed = await send(publicReplies.reviewedAudience);
            expect(renewed.statusCode, renewed.body).toBe(200);
            expect(await db.discussionMessage.count({ where: { discussionId: id } })).toBe(2);
        } finally { await app.close(); }
    });

    async function fixture() {
        const account = async () => await db.account.create({
            data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" },
        });
        const owner = await account();
        const outsider = await account();
        const session = await db.session.create({
            data: {
                accountId: owner.id,
                tag: crypto.randomUUID(),
                encryptionMode: "plain",
                metadata: JSON.stringify({ t: "plain", v: {} }),
            },
        });
        return { owner, outsider, session };
    }

    async function seedDiscussion(params: Readonly<{
        ownerId: string;
        sessionId: string;
        creationLocalId: string;
        localId: string;
    }>) {
        const created = await createDiscussion({
            authentication,
            actorAccountId: params.ownerId,
            request: {
                anchor: { kind: "session", sessionId: params.sessionId },
                creationLocalId: params.creationLocalId,
                titleContent: plainTitle("Rollout"),
                firstMessage: { localId: params.localId, content: plainBody("Start"), mentionedAccountIds: [] },
            },
        });
        if (!created.ok) throw new Error(`discussion seed failed: ${created.error}`);
        return created.value.discussion;
    }

    function collectionUrl(): string {
        return DISCUSSION_HTTP_PATHS_V1.collection;
    }
    function messagesUrl(discussionId: string): string {
        return DISCUSSION_HTTP_PATHS_V1.messages
            .replace(":discussionId", discussionId);
    }
    function discussionUrl(discussionId: string): string {
        return DISCUSSION_HTTP_PATHS_V1.discussion
            .replace(":discussionId", discussionId);
    }
    function archiveUrl(discussionId: string): string {
        return DISCUSSION_HTTP_PATHS_V1.archive
            .replace(":discussionId", discussionId);
    }
    function restoreUrl(discussionId: string): string {
        return DISCUSSION_HTTP_PATHS_V1.restore
            .replace(":discussionId", discussionId);
    }

    it("reads a reply parent once for cohort admission and once for append, and rejects a parent from another Discussion", async () => {
        const { owner, session } = await fixture();
        const created = await createDiscussion({ authentication, actorAccountId: owner.id,
            producer: { v: 1, kind: "agent", sessionId: session.id },
            request: {
                creationLocalId: "reply-parent-create",
                titleContent: plainTitle("Review"),
                firstMessage: { localId: "reply-parent-first", content: plainBody("My review"), mentionedAccountIds: [] },
            },
        });
        if (!created.ok) throw new Error(created.error);
        const { discussion, firstMessage } = created.value;
        const other = await seedDiscussion({
            ownerId: owner.id, sessionId: session.id, creationLocalId: "reply-other-create", localId: "reply-other-first",
        });
        const { app } = createApp(owner.id);
        const replyTarget = { kind: "message", messageId: firstMessage.id };
        const payload = { localId: "reply-to-agent", content: plainBody("Could you explain?"), mentionedAccountIds: [], replyTarget };
        try {
            const invited = await app.inject({ method: "POST", url: DISCUSSION_HTTP_PATHS_V1.invite.replace(":discussionId", discussion.id),
                payload: { participant: { kind: "session", sessionId: session.id }, answerPolicy: "when_addressed" } });
            expect(invited.statusCode, invited.body).toBe(200);
            const statements: string[] = [];
            replyStatements = statements;
            const posted = await app.inject({ method: "POST", url: messagesUrl(discussion.id), payload });
            replyStatements = undefined;
            expect(posted.statusCode, posted.body).toBe(200);
            expect(DiscussionPostResponseV1Schema.parse(posted.json())).toMatchObject({
                messageSeq: 2,
                message: { replyTarget, addressingV1: { participantSessionIds: [session.id] } },
            });

            const refused = await app.inject({ method: "POST", url: messagesUrl(other.id), payload });
            expect(refused.statusCode, refused.body).toBe(400);
            expect(DiscussionErrorResponseV1Schema.parse(refused.json())).toEqual({ error: "discussion_invalid_reply_target" });
            expect(await db.discussionMessage.count({ where: { discussionId: other.id } })).toBe(1);

            const parentReads = statements.filter(sql =>
                /^SELECT\b.*\bFROM\s+`main`\.`DiscussionMessage`\s+WHERE\b/isu.test(sql)
                && /\bWHERE\b.*`DiscussionMessage`\.`id`\s*=/isu.test(sql));
            expect(parentReads).toHaveLength(2);
        } finally {
            replyStatements = undefined;
            await app.close();
        }
    });

    it("keeps the whole family unavailable while the conversations server feature is off", async () => {
        const { owner, session } = await fixture();
        const discussion = await seedDiscussion({
            ownerId: owner.id, sessionId: session.id, creationLocalId: "gate-c", localId: "gate-m",
        });
        // The family is on by default, so an operator turns it off explicitly;
        // removing the key would leave it enabled and never exercise the gate.
        process.env.HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED = "0";
        const { app } = createApp(owner.id);
        try {
            const listed = await app.inject({ method: "GET", url: collectionUrl() });
            expect(listed.statusCode).toBe(404);
            // The refusal stays inside this family's declared error union, so a
            // client parses it exactly like any other discussion failure.
            expect(listed.json()).toEqual({ error: "discussions_unavailable" });

            const posted = await app.inject({
                method: "POST",
                url: messagesUrl(discussion.id),
                payload: { localId: "gate-p", content: plainBody("blocked"), mentionedAccountIds: [] },
            });
            expect(posted.statusCode).toBe(404);
            expect(await db.discussionMessage.count({ where: { localId: "gate-p" } })).toBe(0);
        } finally {
            await app.close();
        }
    });

    it("refuses a caller-asserted Agent producer on the public post transport", async () => {
        const { owner, session } = await fixture();
        const discussion = await seedDiscussion({
            ownerId: owner.id, sessionId: session.id, creationLocalId: "forge-c", localId: "forge-m",
        });
        const { app } = createApp(owner.id);
        try {
            const forged = await app.inject({
                method: "POST",
                url: messagesUrl(discussion.id),
                payload: {
                    localId: "forge-p",
                    content: plainBody("I am the Agent"),
                    mentionedAccountIds: [],
                    // Host-stamped provenance is derived only behind the
                    // authenticated current-publisher socket fence.
                    producerV1: { v: 1, kind: "agent", sessionId: session.id, runId: "run-forged" },
                },
            });
            expect(forged.statusCode).toBe(400);
            expect(await db.discussionMessage.count({ where: { localId: "forge-p" } })).toBe(0);

            // The same body without the forged field is accepted and stays human.
            const honest = await app.inject({
                method: "POST",
                url: messagesUrl(discussion.id),
                payload: { localId: "forge-p", content: plainBody("I am the Agent"), mentionedAccountIds: [] },
            });
            expect(honest.statusCode, honest.body).toBe(200);
            expect(honest.json().message).toMatchObject({
                authorAccountId: owner.id,
                producerV1: null,
            });
        } finally {
            await app.close();
        }
    });

    it("rejects aliased creation and first-message retry identities before mutation", async () => {
        const { owner, session } = await fixture();
        const { app } = createApp(owner.id);
        try {
            const response = await app.inject({
                method: "POST",
                url: collectionUrl(),
                payload: {
                    creationLocalId: "same-local-id",
                    titleContent: plainTitle("Distinct retry identities"),
                    firstMessage: {
                        localId: "same-local-id",
                        content: plainBody("Do not alias these operations"),
                        mentionedAccountIds: [],
                    },
                },
            });

            expect(response.statusCode).toBe(400);
            expect(response.json()).toEqual({ error: "discussion_invalid_content" });
            expect(await db.discussion.count({
                where: { ownerAccountId: owner.id, creationLocalId: "same-local-id" },
            })).toBe(0);
        } finally {
            await app.close();
        }
    });

    it("returns the canonical present-user refusal for PAT mutation calls", async () => {
        const { owner, session } = await fixture();
        const discussion = await seedDiscussion({
            ownerId: owner.id, sessionId: session.id, creationLocalId: "pat-c", localId: "pat-m",
        });
        const { app } = createApp(owner.id, "api_token");
        try {
            const posted = await app.inject({
                method: "POST",
                url: messagesUrl(discussion.id),
                payload: { localId: "pat-p", content: plainBody("blocked"), mentionedAccountIds: [] },
            });
            expect(posted.statusCode).toBe(403);
            expect(posted.json()).toEqual({ error: "present_user_required" });
            expect(await db.discussionMessage.count({ where: { localId: "pat-p" } })).toBe(0);

            const restored = await app.inject({
                method: "POST",
                url: restoreUrl(discussion.id),
            });
            expect(restored.statusCode).toBe(403);
            expect(restored.json()).toEqual({ error: "present_user_required" });
        } finally {
            await app.close();
        }
    });

    it("posts a verified Account Action once without turning its Session target into Agent authorship", async () => {
        const { owner, session } = await fixture();
        const other = await fixture();
        const discussion = await seedDiscussion({
            ownerId: owner.id, sessionId: session.id, creationLocalId: "external-c", localId: "external-m",
        });
        const privateDiscussion = await seedDiscussion({
            ownerId: other.owner.id, sessionId: other.session.id, creationLocalId: "external-private", localId: "external-private-m",
        });
        const postUrl = messagesUrl(discussion.id);
        const payload = { localId: "external-p", content: plainBody("from the public Action"), mentionedAccountIds: [] };

        const { app } = createApp(owner.id, "external_action", {
            effectActionId: "discussion.post",
            targetSessionId: session.id,
        });
        try {
            const response = await app.inject({ method: "POST", url: postUrl, payload });
            expect(response.statusCode, response.body).toBe(200);
            const posted = DiscussionPostResponseV1Schema.parse(response.json()).message;
            expect(posted).toMatchObject({ authorAccountId: owner.id, producerV1: null, content: payload.content });
            const replayed = await app.inject({ method: "POST", url: postUrl, payload });
            expect(replayed.statusCode, replayed.body).toBe(200);
            expect(DiscussionPostResponseV1Schema.parse(replayed.json()).message.id).toBe(posted.id);
            expect(await db.discussionMessage.count({ where: { discussionId: discussion.id, localId: payload.localId } })).toBe(1);

            const denied = await app.inject({ method: "POST", url: messagesUrl(privateDiscussion.id), payload });
            expect(denied.statusCode, denied.body).toBe(400);
            expect(denied.json()).toEqual({ error: "discussion_publication_context_unavailable" });
            expect(await db.discussionMessage.count({ where: { discussionId: privateDiscussion.id, localId: payload.localId } })).toBe(0);
        } finally {
            await app.close();
        }
    });

    it("retains the person-only archive boundary for signed Account automation", async () => {
        const { owner, session } = await fixture();
        const discussion = await seedDiscussion({
            ownerId: owner.id, sessionId: session.id, creationLocalId: "external-archive", localId: "external-archive-m",
        });
        const post = createApp(owner.id, "external_action", { effectActionId: "discussion.post", targetSessionId: session.id });
        const archive = createApp(owner.id, "external_action", { effectActionId: "discussion.archive", targetSessionId: session.id });
        try {
            const attempt = { method: "POST" as const, url: archiveUrl(discussion.id) };
            expect((await post.app.inject(attempt)).statusCode).toBe(403);
            const denied = await archive.app.inject(attempt);
            expect(denied.statusCode, denied.body).toBe(403);
            expect(denied.json()).toEqual({ error: "present_user_required" });
            const after = await archive.app.inject({ method: "GET", url: discussionUrl(discussion.id) });
            expect(after.statusCode, after.body).toBe(200);
            expect(after.json().discussion.archivedAt).toBeNull();
        } finally {
            await Promise.all([post.app.close(), archive.app.close()]);
        }
    });

    it("rejoins a lost post retry and conflicts a changed one under the same localId", async () => {
        const { owner, session } = await fixture();
        const discussion = await seedDiscussion({
            ownerId: owner.id, sessionId: session.id, creationLocalId: "retry-c", localId: "retry-m",
        });
        const { app } = createApp(owner.id);
        try {
            const url = messagesUrl(discussion.id);
            const payload = { localId: "retry-p", content: plainBody("only once"), mentionedAccountIds: [] };

            const first = await app.inject({ method: "POST", url, payload });
            expect(first.statusCode).toBe(200);
            // A lost acknowledgement is retried verbatim: the same durable row
            // is reported rather than a second message.
            const retried = await app.inject({ method: "POST", url, payload });
            expect(retried.statusCode).toBe(200);
            expect(retried.json().message.id).toBe(first.json().message.id);
            expect(retried.json().message.seq).toBe(first.json().message.seq);
            expect(await db.discussionMessage.count({ where: { localId: "retry-p" } })).toBe(1);

            const changed = await app.inject({
                method: "POST",
                url,
                payload: { localId: "retry-p", content: plainBody("different text"), mentionedAccountIds: [] },
            });
            expect(changed.statusCode).toBe(409);
            expect(changed.json()).toEqual({ error: "discussion_idempotency_conflict" });
        } finally {
            await app.close();
        }
    });

    it("maps named Discussion denial to absence while an outsider's Home list is empty", async () => {
        const { owner, outsider, session } = await fixture();
        const discussion = await seedDiscussion({
            ownerId: owner.id, sessionId: session.id, creationLocalId: "acl-c", localId: "acl-m",
        });
        const { app } = createApp(outsider.id);
        try {
            const details = await app.inject({ method: "GET", url: discussionUrl(discussion.id) });
            expect(details.statusCode).toBe(404);
            expect(details.json()).toEqual({ error: "discussion_not_found" });

            const listed = await app.inject({ method: "GET", url: collectionUrl() });
            expect(listed.statusCode).toBe(200);
            expect(listed.json().discussions).toEqual([]);
        } finally {
            await app.close();
        }
    });

    it("blocks posting into an archived discussion and accepts again after restore", async () => {
        const { owner, session } = await fixture();
        const discussion = await seedDiscussion({
            ownerId: owner.id, sessionId: session.id, creationLocalId: "arch-c", localId: "arch-m",
        });
        const { app } = createApp(owner.id);
        try {
            expect((await app.inject({ method: "POST", url: archiveUrl(discussion.id) })).statusCode).toBe(200);

            const blocked = await app.inject({
                method: "POST",
                url: messagesUrl(discussion.id),
                payload: { localId: "arch-p", content: plainBody("too late"), mentionedAccountIds: [] },
            });
            expect(blocked.statusCode).toBe(409);
            expect(blocked.json()).toEqual({ error: "discussion_archived" });
            expect(await db.discussionMessage.count({ where: { localId: "arch-p" } })).toBe(0);

            expect((await app.inject({ method: "POST", url: restoreUrl(discussion.id) })).statusCode).toBe(200);
            const accepted = await app.inject({
                method: "POST",
                url: messagesUrl(discussion.id),
                payload: { localId: "arch-p", content: plainBody("too late"), mentionedAccountIds: [] },
            });
            expect(accepted.statusCode).toBe(200);
        } finally {
            await app.close();
        }
    });

    it("coerces and bounds the message paging querystring", async () => {
        const { owner, session } = await fixture();
        const discussion = await seedDiscussion({
            ownerId: owner.id, sessionId: session.id, creationLocalId: "page-c", localId: "page-m",
        });
        const { app } = createApp(owner.id);
        try {
            const url = messagesUrl(discussion.id);
            for (const text of ["second", "third"]) {
                expect((await app.inject({
                    method: "POST",
                    url,
                    payload: { localId: `page-${text}`, content: plainBody(text), mentionedAccountIds: [] },
                })).statusCode).toBe(200);
            }

            // `limit` arrives as a string on the wire; the route's schema is the
            // only place that can turn it into the number the service bounds.
            const page = await app.inject({ method: "GET", url: `${url}?limit=2` });
            expect(page.statusCode).toBe(200);
            const body = page.json();
            expect(body.messages).toHaveLength(2);
            expect(body.hasMoreOlder).toBe(true);
            expect(body.messageSeq).toBe(3);

            const older = await app.inject({
                method: "GET",
                url: `${url}?limit=2&beforeSeq=${body.messages[0].seq}`,
            });
            expect(older.statusCode).toBe(200);
            expect(older.json().hasMoreOlder).toBe(false);
        } finally {
            await app.close();
        }
    });

    it('names a Team-only reactor for an admitted reader of the Discussion', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const reactor = await db.account.create({ data: { encryptionMode: 'plain', name: 'Mira' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain', firstName: 'Sena' } });
        const team = await db.team.create({ data: { name: 'Reaction audience' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: reactor.id, role: 'member' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: outsider.id, role: 'member' } });
        const created = await createDiscussion({ authentication, actorAccountId: owner.id, request: {
            creationLocalId: crypto.randomUUID(), titleContent: plainTitle('Planning'), participants: [],
            firstMessage: { localId: crypto.randomUUID(), content: plainBody('Initial'), mentionedAccountIds: [] },
        } });
        if (!created.ok) throw new Error(created.error);
        const { discussion, firstMessage } = created.value;
        await db.discussionGrant.create({ data: { principalKind: 'team', discussionId: discussion.id,
            teamId: team.id, createdByAccountId: owner.id, accessLevel: 'edit' } });
        const { app, actor } = createApp(reactor.id);
        const previous = process.env.HAPPIER_FEATURE_SESSIONS_REACTIONS__ENABLED;
        process.env.HAPPIER_FEATURE_SESSIONS_REACTIONS__ENABLED = '1';
        try {
            const reaction = { kind: 'unicode', emoji: '👍' } as const;
            const target = { targetKind: 'discussion_message', targetId: firstMessage.id, actorId: reactor.id } as const;
            const mutation = await app.inject({ method: 'PUT', url: buildDiscussionMessageReactionsPathV1(discussion.id, firstMessage.id),
                payload: { operation: 'add', equalityToken: deriveMessageReactionEqualityTokenV1(target, reaction, null),
                    encryptedPayload: { t: 'plain', v: reaction } } });
            expect(mutation.statusCode, mutation.body).toBe(200);
            actor.accountId = owner.id;
            const url = DISCUSSION_HTTP_PATHS_V1.participants.replace(':discussionId', discussion.id);
            const read = await app.inject({ method: 'GET', url });
            expect(read.statusCode, read.body).toBe(200);
            expect(read.json().accountActors).not.toContainEqual(expect.objectContaining({ accountId: outsider.id }));
            expect(read.json().accountActors).toContainEqual(expect.objectContaining({
                accountId: reactor.id, profile: expect.objectContaining({ name: 'Mira' }),
            }));
        } finally {
            if (previous === undefined) delete process.env.HAPPIER_FEATURE_SESSIONS_REACTIONS__ENABLED;
            else process.env.HAPPIER_FEATURE_SESSIONS_REACTIONS__ENABLED = previous;
            await app.close();
        }
    });

    it.each(['0', '1'])('accepts a Discussion reaction with the Session reaction switch set to %s', async sessionReactions => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outside = await db.account.create({ data: { encryptionMode: 'plain' } });
        const created = await createDiscussion({ authentication, actorAccountId: owner.id, request: {
            creationLocalId: crypto.randomUUID(), titleContent: plainTitle('Planning'), participants: [],
            firstMessage: { localId: crypto.randomUUID(), content: plainBody('Initial'), mentionedAccountIds: [] },
        } });
        if (!created.ok) throw new Error(created.error);
        const { discussion, firstMessage } = created.value;
        const previous = process.env.HAPPIER_FEATURE_SESSIONS_REACTIONS__ENABLED;
        process.env.HAPPIER_FEATURE_SESSIONS_REACTIONS__ENABLED = sessionReactions;
        const { app, actor } = createApp(owner.id);
        try {
            const reaction = { kind: 'unicode', emoji: '👍' } as const;
            const url = reactionPath(discussion.id, firstMessage.id);
            const change = (actorId: string) => ({
                operation: 'add',
                equalityToken: reactionToken({ targetKind: 'discussion_message', targetId: firstMessage.id, actorId }, reaction, null),
                encryptedPayload: { t: 'plain', v: reaction },
            });
            const allowed = await app.inject({ method: 'PUT', url, payload: change(owner.id) });
            expect(allowed.statusCode, allowed.body).toBe(200);
            expect(allowed.json().facts).toHaveLength(1);
            actor.accountId = outside.id;
            const refused = await app.inject({ method: 'PUT', url, payload: change(outside.id) });
            expect(refused.statusCode, refused.body).toBe(404);
        } finally {
            if (previous === undefined) delete process.env.HAPPIER_FEATURE_SESSIONS_REACTIONS__ENABLED;
            else process.env.HAPPIER_FEATURE_SESSIONS_REACTIONS__ENABLED = previous;
            await app.close();
        }
    });

    it("includes the authorized key context on a nonempty reactions page", async () => {
        const { accountId: ownerAccountId } = await createRotatedE2eeAccount();
        const outsider = await db.account.create({ data: { encryptionMode: "plain" } });
        const sealRecipient = await inReadSnapshot(tx => readAccountSealRecipientInTx(tx, ownerAccountId));
        if (sealRecipient.kind !== 'other') throw new Error('Expected the current Account X-Wing recipient');
        const { encryptedDataKey, recipientContentPublicKeyFingerprint } = prepareVerifiedOtherResourceRecipientEnvelopeV1({
            recipient: sealRecipient.recipient, purpose: 'discussion', dataKey: tweetnacl.randomBytes(32),
            kem: await loadXWingDraft11(), randomBytes: tweetnacl.randomBytes,
        });
        const created = await createDiscussion({ authentication, actorAccountId: ownerAccountId, request: {
            creationLocalId: "page-key-create",
            creationEqualityEvidenceV1: { kind: "e2eeTag", tag: "A".repeat(43) },
            dataEncryptionKey: encryptedDataKey,
            expectedOwnerContentPublicKeyFingerprint: recipientContentPublicKeyFingerprint,
            titleContent: { t: "encrypted", c: "sealed-title" },
            firstMessage: { localId: "page-key-first", content: { t: "encrypted", c: "sealed-message" },
                requestEqualityEvidenceV1: { kind: "e2eeTag", tag: "B".repeat(43) }, mentionedAccountIds: [] },
        } });
        if (!created.ok) throw new Error(created.error);
        const { discussion, firstMessage } = created.value;
        const { app, actor } = createApp(ownerAccountId);
        const url = messagesUrl(discussion.id);
        const reactions = { accept: DISCUSSION_MESSAGE_REACTIONS_ACCEPT_V1 };
        try {
            const exact = await app.inject({ method: "GET", url: `${url}?messageId=${firstMessage.id}`,
                headers: { accept: DISCUSSION_EXACT_MESSAGE_KEY_CONTEXT_ACCEPT_V1 } });
            expect(exact.statusCode, exact.body).toBe(200);
            const { keyContext } = DiscussionMessagesResponseV1Schema.parse(exact.json());
            expect(keyContext).toEqual({ encryptionMode: "e2ee", keyReadiness: true, dataEncryptionKey: encryptedDataKey });

            const ordinary = await app.inject({ method: "GET", url });
            expect(ordinary.statusCode, ordinary.body).toBe(200);
            expect(ordinary.json()).not.toHaveProperty("keyContext");

            const scoped = await app.inject({ method: "GET", url: "/v1/discussions?scope=myWork" });
            expect(scoped.statusCode, scoped.body).toBe(200);
            expect(DiscussionListResponseV1Schema.parse(scoped.json()).discussions).toMatchObject([{
                id: discussion.id, encryptionMode: "e2ee", titleContent: { t: "encrypted", c: "sealed-title" },
            }]);
            const empty = await app.inject({ method: "GET", url: `${url}?afterSeq=${firstMessage.seq}`, headers: reactions });
            expect(empty.statusCode, empty.body).toBe(200);
            expect(DiscussionMessagesResponseV1Schema.parse(empty.json())).toEqual({ messages: [], hasMoreOlder: false, messageSeq: firstMessage.seq });

            actor.accountId = outsider.id;
            const denied = await app.inject({ method: "GET", url, headers: reactions });
            expect(denied.statusCode, denied.body).toBe(404);
            expect(denied.json()).toEqual({ error: "discussion_not_found" });
            actor.accountId = ownerAccountId;

            const page = await app.inject({ method: "GET", url, headers: reactions });
            expect(page.statusCode, page.body).toBe(200);
            expect(page.headers.vary).toBe("Accept");
            expect(DiscussionMessagesResponseV1Schema.parse(page.json())).toMatchObject({
                messages: [{ id: firstMessage.id, content: firstMessage.content }], keyContext,
            });
        } finally {
            await app.close();
        }
    });

    it("forwards publicReviewArtifactId on GET /v1/discussions so Work A excludes Work B discussions", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const workAId = crypto.randomUUID();
        const workBId = crypto.randomUUID();
        const createReviewDiscussion = async (title: string, publicReviewArtifactId: string) => {
            const created = await createDiscussion({ authentication, actorAccountId: owner.id, request: {
                creationLocalId: crypto.randomUUID(),
                titleContent: plainTitle(title),
                firstMessage: { localId: crypto.randomUUID(), content: plainBody(`Review ${title}`), mentionedAccountIds: [] },
            } });
            if (!created.ok) throw new Error(created.error);
            await db.discussion.update({
                where: { id: created.value.discussion.id },
                data: { publicReviewArtifactId },
            });
            return created.value.discussion.id;
        };
        const workADiscussionId = await createReviewDiscussion("Work A review", workAId);
        const workBDiscussionId = await createReviewDiscussion("Work B review", workBId);

        const { app } = createApp(owner.id);
        try {
            const response = await app.inject({
                method: "GET",
                url: `${DISCUSSION_HTTP_PATHS_V1.collection}?publicReviewArtifactId=${encodeURIComponent(workAId)}`,
            });
            expect(response.statusCode, response.body).toBe(200);
            const listedIds = (response.json().discussions as Array<{ id: string }>).map((d) => d.id);
            expect(listedIds).toEqual([workADiscussionId]);
            expect(listedIds).not.toContain(workBDiscussionId);
        } finally {
            await app.close();
        }
    });
});
