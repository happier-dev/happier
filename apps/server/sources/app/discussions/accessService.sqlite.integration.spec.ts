import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from "@happier-dev/protocol/changes";
import { admitAccountWritePolicy } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { API_TOKEN_FULL_GRANT_V1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import { sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
import { computeContentPublicKeyFingerprint } from "@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint";
import { loadXWingDraft11 } from "@happier-dev/protocol/crypto/xWingDraft11";
import { prepareVerifiedOtherResourceRecipientEnvelopeV1, projectVerifiedOtherResourceRecipientV1, sealResourceRecipientKeyEnvelopesV1, summarizeResourceRecipientReadinessV1 } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";
import { DiscussionAccessGrantMutationResponseV1Schema, DiscussionAccessGrantsListResponseV1Schema, DiscussionAccessRecipientCensusResponseV1Schema, DiscussionLeaveResponseV1Schema } from "@happier-dev/protocol/discussions/access";
import { DISCUSSION_HTTP_PATHS_V1, DiscussionListResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { DISCUSSION_AUDIENCE_ACCEPT_V1, DiscussionParticipantsListResponseV1Schema } from '@happier-dev/protocol/discussions/participants';
import * as privacyKit from "privacy-kit";
import tweetnacl from "tweetnacl";
import { db } from "@/storage/db";
import { makeShareEligibleForTest } from "@/testkit/shareEligibility.testkit";
import { getPublicUrl } from '@/storage/blob/files';
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerDiscussionRoutes } from "@/app/api/routes/discussions/registerDiscussionRoutes";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { publishTeamChangedInTx } from "@/app/teams/teamChanges";
import { createEnrolledE2eeFixtureAccount, createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { sealEnrolledRecipientKey } from "@/app/deployments/deploymentAccountRecipient.testkit";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";
import { readAccountPqModeConversionBindingInTx, readCurrentAccountPqBindingInTx } from "@/app/encryption/accountContentKeyAdmission";
import { readAccountSealRecipientInTx } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { matchDiscussionAccountEncryptionMigrationPostStateInTx, migrateDiscussionAccountEncryptionInTx } from "./accountEncryptionMigration";
import { createDiscussion, postDiscussionMessage } from "./mutations";
import { getDiscussion, listDiscussions, readDiscussionMessages } from "./queries";
import { filterDiscussionsWithCurrentReadAccessInTx, readDiscussionAttentionAccessInTx, resolveDiscussionContextInTx } from "./access";
import { bindDiscussionParticipantSessionInTx, commitDiscussionRecipientKeyEnvelopes, inviteDiscussionParticipant, leaveDiscussion, listDiscussionParticipants, readDiscussionRecipientCensus, removeDiscussionParticipant, setDiscussionGrant, transferDiscussionOwner } from "./accessService";

import { sealFixtureDiscussionParticipantLaunch } from "./participantLaunch.testkit";
import { setDiscussionSettings } from "./settings";

// Public blob storage is an external boundary; keep profile sanitization and all grants/DB logic real.
vi.mock('@/storage/blob/files', () => ({ getPublicUrl: (path: string) => `https://files.test/${path}` }));

describe("Discussion grant service (SQLite)", () => {
    let harness: LightSqliteHarness;
    const authentication = createPresentUserSessionAccessAuthentication();
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-discussion-access-", initAuth: false, initEncrypt: true });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it('admits only current owner and initial participant envelopes after rotation', async () => {
        const owner = await createRotatedE2eeAccount({ seed: 181 });
        const invitee = await createRotatedE2eeAccount({ seed: 182 });
        await makeShareEligibleForTest(owner.accountId, [invitee.accountId]);
        const kem = await loadXWingDraft11();
        const dataKey = tweetnacl.randomBytes(32);
        const seal = async (accountId: string) => {
            const sealRecipient = await inTx(tx => readAccountSealRecipientInTx(tx, accountId));
            if (sealRecipient.kind !== 'other') throw new Error('Expected the current Account X-Wing recipient');
            return prepareVerifiedOtherResourceRecipientEnvelopeV1({ recipient: sealRecipient.recipient,
                purpose: 'discussion', dataKey, kem, randomBytes: tweetnacl.randomBytes });
        };
        const ownerEnvelope = await seal(owner.accountId);
        const inviteeEnvelope = await seal(invitee.accountId);
        const request = {
            creationLocalId: crypto.randomUUID(), titleContent: { t: 'encrypted' as const, c: 'opaque-title' },
            creationEqualityEvidenceV1: { kind: 'e2eeTag' as const, tag: 'A'.repeat(43) },
            dataEncryptionKey: ownerEnvelope.encryptedDataKey,
            expectedOwnerContentPublicKeyFingerprint: ownerEnvelope.recipientContentPublicKeyFingerprint,
            participants: [{ kind: 'account' as const, accountId: invitee.accountId }],
            recipientKeyEnvelopes: [inviteeEnvelope],
            firstMessage: { localId: crypto.randomUUID(), content: { t: 'encrypted' as const, c: 'opaque-message' },
                requestEqualityEvidenceV1: { kind: 'e2eeTag' as const, tag: 'B'.repeat(43) }, mentionedAccountIds: [] },
        };
        const create = (body: typeof request) => createDiscussion({ actorAccountId: owner.accountId, authentication, request: body });
        const oldInviteeFingerprint = computeContentPublicKeyFingerprint(invitee.retiredContent.publicKey);
        expect(await create({ ...request, recipientKeyEnvelopes: [{ ...inviteeEnvelope,
            recipientContentPublicKeyFingerprint: oldInviteeFingerprint }] })).toMatchObject({ ok: false });
        expect(await db.discussion.count({ where: { ownerAccountId: owner.accountId } })).toBe(0);
        const created = await create(request);
        if (!created.ok) throw new Error(`Current recipient refused: ${created.error}`);
        const discussionId = created.value.discussion.id;
        const stored = await db.discussion.findUniqueOrThrow({ where: { id: discussionId }, select: { dataEncryptionKey: true } });
        expect(privacyKit.encodeBase64(stored.dataEncryptionKey)).toBe(ownerEnvelope.encryptedDataKey);
        const recipient = await db.discussionKeyEnvelope.findFirstOrThrow({ where: { discussionId, recipientAccountId: invitee.accountId } });
        expect(privacyKit.encodeBase64(recipient.encryptedDataKey)).toBe(inviteeEnvelope.encryptedDataKey);
        expect(await getDiscussion({ actorAccountId: invitee.accountId, discussionId, authentication })).toMatchObject({
            ok: true,
            value: { discussion: { keyReadiness: true, dataEncryptionKey: inviteeEnvelope.encryptedDataKey } },
        });
    });

    it('delivers the Discussion key to an enrolled Team member when another member has not enrolled', async () => {
        const owner = await createRotatedE2eeAccount();
        const member = await createRotatedE2eeAccount();
        const pending = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
        const outsider = await createRotatedE2eeAccount();
        const team = await db.team.create({ data: { name: 'Mixed enrollment' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.accountId, role: 'owner' },
            { teamId: team.id, accountId: member.accountId, role: 'member' },
            { teamId: team.id, accountId: pending.id, role: 'member' },
        ] });
        const recipient = await inTx(tx => readAccountSealRecipientInTx(tx, owner.accountId));
        if (recipient.kind !== 'other') throw new Error('Missing owner recipient');
        const dataKey = tweetnacl.randomBytes(32);
        const ownerEnvelope = prepareVerifiedOtherResourceRecipientEnvelopeV1({ recipient: recipient.recipient,
            purpose: 'discussion', dataKey, kem: await loadXWingDraft11(), randomBytes: tweetnacl.randomBytes });
        const created = await createDiscussion({ actorAccountId: owner.accountId, authentication, request: {
            creationLocalId: crypto.randomUUID(), titleContent: { t: 'encrypted', c: 'opaque-title' },
            creationEqualityEvidenceV1: { kind: 'e2eeTag', tag: 'A'.repeat(43) },
            dataEncryptionKey: ownerEnvelope.encryptedDataKey,
            expectedOwnerContentPublicKeyFingerprint: ownerEnvelope.recipientContentPublicKeyFingerprint,
            firstMessage: { localId: crypto.randomUUID(), content: { t: 'encrypted', c: 'opaque-message' },
                requestEqualityEvidenceV1: { kind: 'e2eeTag', tag: 'B'.repeat(43) }, mentionedAccountIds: [] },
        } });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        expect(await setDiscussionGrant({ actorAccountId: owner.accountId, discussionId, authentication,
            request: { principal: { kind: 'team', teamId: team.id }, accessLevel: 'edit' } })).toMatchObject({ ok: true });
        const census = await readDiscussionRecipientCensus({ actorAccountId: owner.accountId, discussionId, authentication });
        if (!census.ok) throw new Error(census.error);
        const { recipients } = DiscussionAccessRecipientCensusResponseV1Schema.parse(census.value);
        const audience = recipients.filter(row => row.recipientAccountId !== owner.accountId);
        const envelopes = await sealResourceRecipientKeyEnvelopesV1({ dataKey, recipients: audience, actor: { accountId: owner.accountId }, admits: () => true,
            purpose: 'discussion', homeId: await getOrCreateServerIdentityId(), randomBytes: tweetnacl.randomBytes });
        expect(summarizeResourceRecipientReadinessV1('e2ee', audience)).toMatchObject({
            pendingCount: 1, unavailableCounts: { encryption_setup_required: 1 },
        });
        expect(await commitDiscussionRecipientKeyEnvelopes({ actorAccountId: owner.accountId, discussionId, authentication,
            request: { expectedDataEncryptionKey: ownerEnvelope.encryptedDataKey, recipientKeyEnvelopes: envelopes } }))
            .toMatchObject({ ok: true, value: { appliedRecipientAccountIds: [member.accountId] } });
        expect(await getDiscussion({ actorAccountId: member.accountId, discussionId, authentication }))
            .toMatchObject({ ok: true, value: { discussion: { keyReadiness: true, dataEncryptionKey: envelopes[0]?.encryptedDataKey } } });
        expect(await getDiscussion({ actorAccountId: pending.id, discussionId, authentication }))
            .toMatchObject({ ok: true, value: { discussion: { keyReadiness: false } } });
        expect(await readDiscussionRecipientCensus({ actorAccountId: outsider.accountId, discussionId, authentication }))
            .toEqual({ ok: false, error: 'discussion_not_found' });
        await withAuthenticatedTestApp(registerDiscussionRoutes, async app => {
            const readGrants = (accountId: string) => app.inject({ method: "GET", url: DISCUSSION_HTTP_PATHS_V1.grants.replace(":discussionId", discussionId),
                headers: { "x-test-user-id": accountId, "x-happier-account-stored-content-protocol": "2" } });
            const result = await readGrants(owner.accountId);
            expect(result.statusCode, result.body).toBe(200);
            const grants = DiscussionAccessGrantsListResponseV1Schema.parse(result.json()).grants;
            expect(grants).toEqual([expect.objectContaining({ principal: { kind: 'team', teamId: team.id }, readiness: {
                readyCount: 1, pendingCount: 0,
                unavailableCounts: { plain_account: 0, encryption_setup_required: 1, encryption_inconsistent: 0 },
            } })]);
            const readerView = await readGrants(member.accountId);
            expect(readerView.statusCode, readerView.body).toBe(200);
            expect(DiscussionAccessGrantsListResponseV1Schema.parse(readerView.json()).grants)
                .toEqual([expect.not.objectContaining({ readiness: expect.anything() })]);
            expect((await readGrants(outsider.accountId)).statusCode).toBe(404);

            // Whoever posts reads who among the invited people can't open it; the Team's counts stay with who manages access.
            const homeManaged = await db.account.create({ data: { encryptionMode: 'plain' } });
            await makeShareEligibleForTest(owner.accountId, [homeManaged.id, member.accountId]);
            for (const accountId of [homeManaged.id, member.accountId]) {
                expect(await setDiscussionGrant({ actorAccountId: owner.accountId, discussionId, authentication,
                    request: { principal: { kind: 'account', accountId }, accessLevel: 'edit' } })).toMatchObject({ ok: true });
            }
            const readAudience = async (accountId: string, accept?: string) => {
                const response = await app.inject({ method: "GET", url: DISCUSSION_HTTP_PATHS_V1.participants.replace(":discussionId", discussionId),
                    headers: { "x-test-user-id": accountId, "x-happier-account-stored-content-protocol": "2", ...(accept ? { accept } : {}) } });
                expect(response.statusCode, response.body).toBe(200);
                return DiscussionParticipantsListResponseV1Schema.parse(response.json()).grants;
            };
            const summary = (readyCount: number, plain_account = 0, encryption_setup_required = 0) => ({ readyCount, pendingCount: 0,
                unavailableCounts: { plain_account, encryption_setup_required, encryption_inconsistent: 0 } });
            const shown = (grants: Awaited<ReturnType<typeof readAudience>>) => new Map(grants.map(grant =>
                [grant.principal.kind === 'account' ? grant.principal.accountId : grant.principal.kind, grant.readiness]));
            expect(shown(await readAudience(owner.accountId, DISCUSSION_AUDIENCE_ACCEPT_V1))).toEqual(new Map([
                [homeManaged.id, summary(0, 1)], [member.accountId, summary(1)], ['team', summary(1, 0, 1)]]));
            expect(shown(await readAudience(member.accountId, DISCUSSION_AUDIENCE_ACCEPT_V1))).toEqual(new Map([
                [homeManaged.id, summary(0, 1)], [member.accountId, summary(1)], ['team', undefined]]));
            expect([...shown(await readAudience(member.accountId)).values()]).toEqual([undefined, undefined, undefined]);

            // Somebody whose copy is still in the older format reads the Discussion with it, so the line counts them as a reader.
            await makeShareEligibleForTest(owner.accountId, [pending.id]);
            expect(await setDiscussionGrant({ actorAccountId: owner.accountId, discussionId, authentication,
                request: { principal: { kind: 'account', accountId: pending.id }, accessLevel: 'edit' } })).toMatchObject({ ok: true });
            expect(shown(await readAudience(member.accountId, DISCUSSION_AUDIENCE_ACCEPT_V1)).get(pending.id)).toEqual(summary(0, 0, 1));
            const olderCopy = async (content: Uint8Array) => {
                const copy = { encryptedDataKey: sealEncryptedDataKeyEnvelopeV1({ suite: 'legacy', purpose: 'discussion', dataKey, recipientPublicKey: content,
                    randomBytes: tweetnacl.randomBytes }), recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(content) };
                await db.discussionKeyEnvelope.upsert({ where: { discussionId_recipientAccountId: { discussionId, recipientAccountId: pending.id } },
                    create: { discussionId, recipientAccountId: pending.id, ...copy }, update: copy });
                const read = await getDiscussion({ actorAccountId: pending.id, discussionId, authentication });
                if (!read.ok) throw new Error(read.error);
                return { reads: read.value.discussion.keyReadiness, shown: shown(await readAudience(owner.accountId, DISCUSSION_AUDIENCE_ACCEPT_V1)) };
            };
            const replaced = await olderCopy(tweetnacl.box.keyPair().publicKey);
            expect([replaced.reads, replaced.shown.get(pending.id)]).toEqual([false, summary(0, 0, 1)]);
            const current = await olderCopy(new Uint8Array(pending.contentPublicKey!));
            expect([current.reads, current.shown.get(pending.id), current.shown.get('team')]).toEqual([true, summary(1), summary(2)]);
        });
    });

    it('wakes the Discussion owner and inviting admin when a direct invitee enrolls their first recipient key', async () => {
        const owner = await createEnrolledE2eeFixtureAccount();
        const admin = await createEnrolledE2eeFixtureAccount();
        await makeShareEligibleForTest(owner.id, [admin.id]);
        const dataKey = tweetnacl.randomBytes(32);
        const ownerKey = await sealEnrolledRecipientKey(owner.id, dataKey, 'discussion');
        const created = await createDiscussion({ actorAccountId: owner.id, authentication, request: {
            creationLocalId: crypto.randomUUID(), titleContent: { t: 'encrypted', c: 'opaque-title' },
            creationEqualityEvidenceV1: { kind: 'e2eeTag', tag: 'A'.repeat(43) },
            dataEncryptionKey: ownerKey.encryptedDataKey, expectedOwnerContentPublicKeyFingerprint: ownerKey.recipientContentPublicKeyFingerprint,
            firstMessage: { localId: crypto.randomUUID(), content: { t: 'encrypted', c: 'opaque-message' },
                requestEqualityEvidenceV1: { kind: 'e2eeTag', tag: 'B'.repeat(43) }, mentionedAccountIds: [] },
        } });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        expect(await setDiscussionGrant({ actorAccountId: owner.id, discussionId, authentication,
            request: { principal: { kind: 'account', accountId: admin.id }, accessLevel: 'admin' } })).toMatchObject({ ok: true });
        expect(await commitDiscussionRecipientKeyEnvelopes({ actorAccountId: owner.id, discussionId, authentication,
            request: { expectedDataEncryptionKey: ownerKey.encryptedDataKey, recipientKeyEnvelopes: [
                await sealEnrolledRecipientKey(admin.id, dataKey, 'discussion'),
            ] } })).toMatchObject({ ok: true });
        const wake = (accountId: string) => db.accountChange.findFirst({ where: {
            accountId, kind: 'account', entityId: TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1,
        }, select: { cursor: true } });
        await createRotatedE2eeAccount({
            beforeEnrollment: async accountId => {
                await makeShareEligibleForTest(admin.id, [accountId]);
                expect(await inviteDiscussionParticipant({ actorAccountId: admin.id, discussionId, authentication,
                    request: { participant: { kind: 'account', accountId } } })).toMatchObject({ ok: true });
                expect(await getDiscussion({ actorAccountId: accountId, discussionId, authentication }))
                    .toMatchObject({ ok: true, value: { discussion: { keyReadiness: false } } });
            },
            beforeRotation: async () => {
                // Check the first enrolled key, before a rotation can publish another wake.
                await vi.waitFor(async () => expect(await wake(owner.id)).not.toBeNull(), { timeout: 5000 });
                await vi.waitFor(async () => expect(await wake(admin.id)).not.toBeNull(), { timeout: 5000 });
                expect(await getDiscussion({ actorAccountId: admin.id, discussionId, authentication })).toMatchObject({
                    ok: true, value: { discussion: { keyReadiness: true, recipientKeyPreparationRequired: true } },
                });
            },
        });
    });

    it('converts an independent Discussion and asks the person to reinvite a readable Session', async () => {
        const owner = await createRotatedE2eeAccount({ seed: 183 });
        const peer = await createRotatedE2eeAccount({ seed: 184 });
        const proof = await inTx(tx => readCurrentAccountPqBindingInTx(tx, owner.accountId));
        if (!proof) throw new Error('Missing current owner binding');
        await db.account.update({ where: { id: owner.accountId }, data: { encryptionMode: 'plain' } });
        const target = await inTx(tx => readAccountPqModeConversionBindingInTx(tx, owner.accountId, proof.proof));
        const peerKey = await inTx(tx => readAccountSealRecipientInTx(tx, peer.accountId));
        if (!target || peerKey.kind !== 'other') throw new Error('Missing conversion recipients');
        const targetRecipient = projectVerifiedOtherResourceRecipientV1(target.binding);
        const title = { t: 'plain' as const, v: { v: 1 as const, title: 'Convert this Discussion' } };
        const content = { t: 'plain' as const, v: { v: 1 as const, parts: [{ t: 'text' as const, text: 'Retained message' }] } };
        const created = await createDiscussion({ actorAccountId: owner.accountId, authentication, request: {
            creationLocalId: crypto.randomUUID(), titleContent: title,
            firstMessage: { localId: crypto.randomUUID(), content, mentionedAccountIds: [] },
        } });
        if (!created.ok || !created.value.firstMessage) throw new Error('Missing source Discussion');
        const row = created.value.discussion;
        const session = await db.session.create({ data: {
            accountId: owner.accountId, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}',
        } });
        expect(await inviteDiscussionParticipant({ actorAccountId: owner.accountId, authentication, discussionId: row.id,
            request: { participant: { kind: 'session', sessionId: session.id }, answerPolicy: 'when_addressed' },
        })).toMatchObject({ ok: true });
        const birthLaunch = {
            executionTarget: { serverId: 'home', machineId: crypto.randomUUID() },
            directory: { kind: 'path' as const, path: '/workspace' },
            agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        };
        const actor = { actorAccountId: owner.accountId, authentication, discussionId: row.id };
        const startModel = async (participantSlotId: string, mode: 'plain' | 'e2ee') => {
            const discussionParticipant = { discussionId: row.id, participantSlotId };
            const launch = mode === 'plain' ? birthLaunch : sealFixtureDiscussionParticipantLaunch({
                ...discussionParticipant, launch: birthLaunch,
                material: { type: 'contentRoot', contentRoot: owner.rotatedRoot },
                writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: Date.now() }),
            });
            const reserved = await inviteDiscussionParticipant({ ...actor,
                request: { participant: { kind: 'model', participantSlotId, launch } },
            });
            if (!reserved.ok || !reserved.value.modelParticipant) throw new Error('Model invitation did not reserve a place');
            const admittedLaunch = reserved.value.modelParticipant.launch;
            const started = await inTx(async tx => {
                const session = await tx.session.create({ data: {
                    accountId: owner.accountId, tag: crypto.randomUUID(), encryptionMode: mode, metadata: '{}',
                    originKind: 'discussion', originDiscussionId: row.id, originDiscussionParticipantSlotId: participantSlotId,
                } });
                const bound = await bindDiscussionParticipantSessionInTx(tx, { accountId: owner.accountId, authentication,
                    discussionParticipant, sessionId: session.id, launch: admittedLaunch });
                if (!bound.ok) throw new Error(bound.error);
                return session;
            });
            return started.id;
        };
        const oldSlot = crypto.randomUUID();
        const oldModelSessionId = await startModel(oldSlot, 'plain');
        expect(await setDiscussionSettings({ ...actor, settings: {
            defaultResponder: { kind: 'model', participantSlotId: oldSlot },
        } })).toMatchObject({ ok: true });

        const ask = (sealed: boolean, sessionIdToAsk = session.id) => postDiscussionMessage({ ...actor, request: {
            localId: crypto.randomUUID(), mentionedAccountIds: [], mentionedSessionIds: [sessionIdToAsk],
            ...(sealed ? { content: { t: 'encrypted' as const, c: 'opaque-question' },
                requestEqualityEvidenceV1: { kind: 'e2eeTag' as const, tag: 'C'.repeat(43) } }
                : { content: { t: 'plain' as const, v: { v: 1 as const, parts: [{ t: 'mention' as const,
                    participant: { kind: 'session' as const, sessionId: sessionIdToAsk } }] } } }),
        } });
        const firstAsk = await ask(false);
        if (!firstAsk.ok) throw new Error(firstAsk.error);
        expect(firstAsk.value.message.addressingV1?.participantSessionIds).toEqual([session.id]);
        const itemKeyed = { where: { id: row.id }, select: { artifactWrappedKey: true } };
        await db.discussion.update({ ...itemKeyed, data: { artifactWrappedKey: Uint8Array.of(1, 2) } });
        await db.discussionGrant.create({ data: { discussionId: row.id, principalKind: 'account', accountId: peer.accountId,
            accessLevel: 'view', createdByAccountId: owner.accountId } });
        const dataKey = tweetnacl.randomBytes(32);
        const kem = await loadXWingDraft11();
        const seal = (recipient: typeof targetRecipient) => prepareVerifiedOtherResourceRecipientEnvelopeV1({
            recipient, purpose: 'discussion', dataKey, kem, randomBytes: tweetnacl.randomBytes,
        });
        const ownerEnvelope = seal(targetRecipient);
        const peerEnvelope = seal(peerKey.recipient);
        const item = { discussionId: row.id, expectedDataEncryptionKey: (await db.discussion.findUniqueOrThrow({ where: { id: row.id } })).dataEncryptionKey,
            expectedTitleContent: title, titleContent: { t: 'encrypted' as const, c: 'opaque-title' },
            dataEncryptionKey: ownerEnvelope.encryptedDataKey, recipientKeyEnvelopes: [peerEnvelope],
            messages: [{ id: created.value.firstMessage.id, expectedContent: content, content: { t: 'encrypted' as const, c: 'opaque-message' } },
                { id: firstAsk.value.message.id, expectedContent: firstAsk.value.message.content,
                    content: { t: 'encrypted' as const, c: 'opaque-first-question' } }] };
        const sealed = { ...item, expectedDataEncryptionKey: privacyKit.encodeBase64(item.expectedDataEncryptionKey) };
        const directive = { items: [sealed] };
        const convert = (toMode: 'plain' | 'e2ee', request: NonNullable<Parameters<typeof migrateDiscussionAccountEncryptionInTx>[1]['directive']>) => inTx(async tx => {
            const result = await migrateDiscussionAccountEncryptionInTx(tx, { accountId: owner.accountId, authentication,
                fromMode: toMode === 'e2ee' ? 'plain' : 'e2ee', toMode, targetRecipient, directive: request });
            if (result.status === 'applied') {
                await tx.account.update({ where: { id: owner.accountId }, data: { encryptionMode: toMode } });
            }
            return result;
        });
        expect(await convert('e2ee', { items: [{ ...sealed, recipientKeyEnvelopes: [{ ...peerEnvelope,
            recipientContentPublicKeyFingerprint: ownerEnvelope.recipientContentPublicKeyFingerprint }] }] }))
            .toEqual({ status: 'migration_incomplete' });
        expect(await db.discussionKeyEnvelope.count({ where: { discussionId: row.id } })).toBe(0);
        expect(await db.discussion.findUnique(itemKeyed)).toEqual({ artifactWrappedKey: Uint8Array.of(1, 2) });
        expect(await convert('e2ee', directive)).toEqual({ status: 'applied' });
        // The thread has a new key, so the one that was sealed with an item's key opens nothing any more.
        expect(await db.discussion.findUnique(itemKeyed)).toEqual({ artifactWrappedKey: null });
        expect(await getDiscussion({ actorAccountId: peer.accountId, discussionId: row.id, authentication })).toMatchObject({
            ok: true, value: { discussion: { keyReadiness: true, dataEncryptionKey: peerEnvelope.encryptedDataKey } },
        });
        expect(await inTx(tx => matchDiscussionAccountEncryptionMigrationPostStateInTx(tx, {
            accountId: owner.accountId, toMode: 'e2ee', directive,
        }))).toEqual({ status: 'matched' });
        const retained = await readDiscussionMessages({ actorAccountId: owner.accountId, authentication, discussionId: row.id });
        if (!retained.ok) throw new Error(retained.error);
        expect(retained.value.messages.find(message => message.id === firstAsk.value.message.id)).toMatchObject({
            authorAccountId: owner.accountId, addressingV1: { participantSessionIds: [session.id] },
        });
        expect(await ask(true)).toEqual({ ok: false, error: 'discussion_participant_launch_unavailable' });

        expect(await convert('plain', { items: [{
            discussionId: row.id, expectedDataEncryptionKey: sealed.dataEncryptionKey,
            dataEncryptionKey: sealed.expectedDataEncryptionKey, expectedTitleContent: sealed.titleContent,
            titleContent: title, recipientKeyEnvelopes: [], messages: item.messages.map(message => ({
                id: message.id, expectedContent: message.content, content: message.expectedContent,
            })),
        }] })).toEqual({ status: 'applied' });
        const plainAsk = await ask(false);
        if (!plainAsk.ok) throw new Error(plainAsk.error);
        expect(plainAsk.value.message.addressingV1?.participantSessionIds).toEqual([session.id]);
        expect(await convert('e2ee', { items: [{ ...sealed, messages: [...item.messages, {
            id: plainAsk.value.message.id, expectedContent: plainAsk.value.message.content,
            content: { t: 'encrypted' as const, c: 'opaque-question-after-off' },
        }] }] })).toEqual({ status: 'applied' });
        expect(await ask(true)).toEqual({ ok: false, error: 'discussion_participant_launch_unavailable' });
        await db.session.update({ where: { id: session.id }, data: { archivedAt: new Date() } });
        expect(await ask(true)).toEqual({ ok: false, error: 'discussion_subject_ineligible' });

        const newSlot = crypto.randomUUID();
        const newSessionId = await startModel(newSlot, 'e2ee');
        expect(await ask(true, newSessionId)).toMatchObject({ ok: true, value: {
            message: { addressingV1: { participantSessionIds: [newSessionId] } },
        } });
        expect(await db.discussionParticipant.findUniqueOrThrow({ where: {
            discussionId_participantSlotId: { discussionId: row.id, participantSlotId: oldSlot },
        }, select: { sessionId: true, removedAt: true } })).toEqual({ sessionId: oldModelSessionId, removedAt: null });

        const localId = crypto.randomUUID();
        expect(await postDiscussionMessage({ ...actor, request: {
            localId, content: { t: 'encrypted', c: 'opaque-chat' },
            requestEqualityEvidenceV1: { kind: 'e2eeTag', tag: 'D'.repeat(43) }, mentionedAccountIds: [],
        } })).toMatchObject({ ok: true, value: { defaultResponderUnavailable: true, message: { localId } } });
        expect(await db.discussionMessage.findFirst({ where: { discussionId: row.id, localId },
            select: { addressingV1: true } })).toMatchObject({ addressingV1: { participantSessionIds: [] } });
    });

    it.each(['invite', 'create'] as const)('checks the Session mode at %s for an encrypted Discussion', async operation => {
        const owner = await createEnrolledE2eeFixtureAccount();
        const ownerKey = await sealEnrolledRecipientKey(owner.id, tweetnacl.randomBytes(32), 'discussion');
        const request = {
            creationLocalId: crypto.randomUUID(), titleContent: { t: 'encrypted' as const, c: 'opaque-title' },
            creationEqualityEvidenceV1: { kind: 'e2eeTag' as const, tag: 'A'.repeat(43) },
            dataEncryptionKey: ownerKey.encryptedDataKey,
            expectedOwnerContentPublicKeyFingerprint: ownerKey.recipientContentPublicKeyFingerprint,
            firstMessage: { localId: crypto.randomUUID(), content: { t: 'encrypted' as const, c: 'opaque-message' },
                requestEqualityEvidenceV1: { kind: 'e2eeTag' as const, tag: 'B'.repeat(43) }, mentionedAccountIds: [] },
        };
        const actor = { actorAccountId: owner.id, authentication };
        const [readable, encrypted] = await Promise.all((['plain', 'e2ee'] as const).map(encryptionMode =>
            db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode } })));
        const participant = (sessionId: string) => ({ kind: 'session' as const, sessionId });
        const created = operation === 'invite' ? await createDiscussion({ ...actor, request }) : null;
        if (created && !created.ok) throw new Error(created.error);
        const bind = (sessionId: string) => created
            ? inviteDiscussionParticipant({ ...actor, discussionId: created.value.discussion.id, request: { participant: participant(sessionId) } })
            : createDiscussion({ ...actor, request: { ...request, participants: [participant(sessionId)] } });

        expect(await bind(readable.id)).toEqual({ ok: false, error: 'discussion_subject_ineligible' });
        expect(await db.discussionParticipant.count({ where: { sessionId: readable.id } })).toBe(0);
        if (operation === 'create') {
            expect(await db.discussion.count({ where: { ownerAccountId: owner.id } })).toBe(0);
        }
        expect(await bind(encrypted.id)).toMatchObject({ ok: true });
        expect(await db.discussionParticipant.count({ where: { sessionId: encrypted.id } })).toBe(1);
    });

    async function fixture() {
        const [owner, invitee, outsider] = await Promise.all(Array.from({ length: 3 }, () => db.account.create({
            data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" },
        })));
        await makeShareEligibleForTest(owner.id, [invitee.id, outsider.id]);
        const created = await createDiscussion({ actorAccountId: owner.id, authentication, request: {
            creationLocalId: crypto.randomUUID(), titleContent: { t: "plain", v: { v: 1, title: "Private discussion" } },
            firstMessage: { localId: crypto.randomUUID(), content: { t: "plain", v: { v: 1, parts: [{ t: "text", text: "Hello" }] } }, mentionedAccountIds: [] },
        } });
        expect(created.ok).toBe(true);
        if (!created.ok) throw new Error(created.error);
        return { owner, invitee, outsider, discussionId: created.value.discussion.id };
    }

    it('does not rescan stored Discussion envelopes whose suite and byte length agree', async () => {
        const keys = tweetnacl.box.keyPair();
        const owner = await db.account.create({ data: { encryptionMode: 'e2ee',
            ...createSignedAccountContentBinding(keys.publicKey) } });
        const rows = await Promise.all([[0, 105], [1, 73], [2, 1169]].map(([tag, length]) => {
            const dataEncryptionKey = new Uint8Array(length);
            dataEncryptionKey[0] = tag;
            return db.discussion.create({ data: {
                creationLocalId: crypto.randomUUID(), ownerAccountId: owner.id, encryptionMode: 'e2ee',
                titleContent: { t: 'encrypted', c: 'opaque-title' }, dataEncryptionKey, creationEqualityEvidenceV1: {}, lastMessageAt: new Date(),
            } });
        }));
        const read = () => inTx(tx => readDiscussionAttentionAccessInTx(tx, { accountId: owner.id, authentication }));
        const ready = await read();
        expect(ready?.incomplete).toBe(false);
        expect(ready?.discussions.size).toBe(0);
        const invalid = new Uint8Array(105);
        invalid[0] = 1;
        await db.discussion.update({ where: { id: rows[0].id }, data: { dataEncryptionKey: invalid } });
        expect((await read())?.keylessDiscussionIds).toEqual([rows[0].id]);
    });

    it.each(['plain', 'e2ee'] as const)('admits the owning Account automation publisher without granting Session authorship (%s)', async mode => {
        const owner = mode === 'e2ee' ? await createEnrolledE2eeFixtureAccount()
            : await db.account.create({ data: { encryptionMode: mode } });
        const ownerKey = mode === 'e2ee' ? await sealEnrolledRecipientKey(owner.id, tweetnacl.randomBytes(32), 'discussion') : null;
        const request = mode === 'plain' ? {
            creationLocalId: crypto.randomUUID(), titleContent: { t: 'plain' as const, v: { v: 1 as const, title: 'Account delivery' } },
            firstMessage: { localId: crypto.randomUUID(), content: { t: 'plain' as const, v: { v: 1 as const, parts: [{ t: 'text' as const, text: 'Start' }] } }, mentionedAccountIds: [] },
        } : {
            creationLocalId: crypto.randomUUID(), titleContent: { t: 'encrypted' as const, c: 'opaque-title' },
            creationEqualityEvidenceV1: { kind: 'e2eeTag' as const, tag: 'A'.repeat(43) },
            dataEncryptionKey: ownerKey!.encryptedDataKey,
            expectedOwnerContentPublicKeyFingerprint: ownerKey!.recipientContentPublicKeyFingerprint,
            firstMessage: { localId: crypto.randomUUID(), content: { t: 'encrypted' as const, c: 'opaque-message' },
                requestEqualityEvidenceV1: { kind: 'e2eeTag' as const, tag: 'B'.repeat(43) }, mentionedAccountIds: [] },
        };
        const created = await createDiscussion({ actorAccountId: owner.id, authentication, request });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        const automated = { ...authentication, authority: 'account_automation' as const };
        const message = { ...request.firstMessage, localId: crypto.randomUUID() };
        const delivered = await postDiscussionMessage({ actorAccountId: owner.id, discussionId, authentication: automated, request: message });
        expect(delivered).toMatchObject({ ok: true, value: { message: { authorAccountId: owner.id, seq: 2 } } });
        expect(await postDiscussionMessage({ actorAccountId: owner.id, discussionId, authentication: automated, request: message })).toEqual(delivered);
        const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: mode } });
        // Signed Session Actions retain this verified Session scope even when
        // their HTTP credential has no materialized runtime principal.
        expect(await postDiscussionMessage({ actorAccountId: owner.id, discussionId,
            authentication: { ...automated, contentDisclosureSessionId: session.id },
            request: { ...message, localId: crypto.randomUUID() } }))
            .toEqual({ ok: false, error: 'discussion_post_denied' });
        expect(await postDiscussionMessage({ actorAccountId: owner.id, discussionId, authentication: automated,
            producer: { v: 1, kind: 'agent', sessionId: session.id }, request: { ...message, localId: crypto.randomUUID() } }))
            .toEqual({ ok: false, error: 'discussion_post_denied' });
        const outsider = await db.account.create({ data: { encryptionMode: mode } });
        expect(await postDiscussionMessage({ actorAccountId: outsider.id, discussionId, authentication: automated,
            request: { ...message, localId: crypto.randomUUID() } })).toMatchObject({ ok: false });
        expect(await db.discussion.findUniqueOrThrow({ where: { id: discussionId } })).toMatchObject({ messageSeq: 2 });
    });

    it.each(['view', 'edit'] as const)('keeps non-owner automation denied despite a %s Discussion grant', async accessLevel => {
        const { owner, invitee, discussionId } = await fixture();
        expect(await setDiscussionGrant({ actorAccountId: owner.id, discussionId, authentication,
            request: { principal: { kind: 'account', accountId: invitee.id }, accessLevel } })).toMatchObject({ ok: true });
        const request = { localId: crypto.randomUUID(), content: { t: 'plain' as const,
            v: { v: 1 as const, parts: [{ t: 'text' as const, text: 'Account delivery' }] } }, mentionedAccountIds: [] };
        expect(await postDiscussionMessage({ actorAccountId: invitee.id, discussionId,
            authentication: { ...authentication, authority: 'account_automation' }, request }))
            .toEqual({ ok: false, error: 'discussion_post_denied' });
        expect(await db.discussion.findUniqueOrThrow({ where: { id: discussionId } })).toMatchObject({ messageSeq: 1 });
    });

    it('keeps atomic encrypted initial Session bindings subject to actual runtime recipient readiness', async () => {
        const owner = await createEnrolledE2eeFixtureAccount();
        const colleague = await createEnrolledE2eeFixtureAccount();
        await db.userRelationship.create({ data: { fromUserId: owner.id, toUserId: colleague.id, status: 'friend' } });
        const own = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'e2ee' } });
        const foreign = await db.session.create({ data: { accountId: colleague.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'e2ee' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: foreign.id, createdByAccountId: colleague.id, accountId: owner.id, accessLevel: 'edit' } });
        const dataKey = tweetnacl.randomBytes(32);
        const ownerKey = await sealEnrolledRecipientKey(owner.id, dataKey, 'discussion');
        const request = {
            creationLocalId: crypto.randomUUID(), titleContent: { t: 'encrypted' as const, c: 'opaque-title' },
            creationEqualityEvidenceV1: { kind: 'e2eeTag' as const, tag: 'A'.repeat(43) },
            dataEncryptionKey: ownerKey.encryptedDataKey, expectedOwnerContentPublicKeyFingerprint: ownerKey.recipientContentPublicKeyFingerprint,
            participants: [{ kind: 'session' as const, sessionId: own.id }],
            firstMessage: { localId: crypto.randomUUID(), content: { t: 'encrypted' as const, c: 'opaque-message' },
                requestEqualityEvidenceV1: { kind: 'e2eeTag' as const, tag: 'B'.repeat(43) }, mentionedAccountIds: [] },
        };
        expect(await createDiscussion({ actorAccountId: owner.id, authentication, request }))
            .toMatchObject({ ok: true, value: { discussion: { participantSessionIds: [own.id] } } });
        const sharedRequest = { ...request, creationLocalId: crypto.randomUUID(), firstMessage: { ...request.firstMessage, localId: crypto.randomUUID() },
            participants: [{ kind: 'account' as const, accountId: colleague.id },
                { kind: 'session' as const, sessionId: own.id }, { kind: 'session' as const, sessionId: foreign.id }] };
        expect(await createDiscussion({ actorAccountId: owner.id, authentication, request: sharedRequest }))
            .toEqual({ ok: false, error: 'discussion_content_unavailable' });
        expect(await db.discussion.count({ where: { createdByAccountId: owner.id } })).toBe(1);
        expect(await db.discussionGrant.count({ where: { principalKind: 'account', discussion: { createdByAccountId: owner.id } } })).toBe(0);
        expect(await db.discussionParticipant.count({ where: { discussion: { createdByAccountId: owner.id } } })).toBe(1);
        expect(await db.discussionMessage.count({ where: { discussion: { createdByAccountId: owner.id } } })).toBe(1);
        const prepared = await createDiscussion({ actorAccountId: owner.id, authentication, request: { ...sharedRequest,
            recipientKeyEnvelopes: [await sealEnrolledRecipientKey(colleague.id, dataKey, 'discussion')],
        } });
        expect(prepared).toMatchObject({ ok: true, value: { discussion: { participantSessionIds: expect.arrayContaining([own.id, foreign.id]) } } });
        if (!prepared.ok) throw new Error(prepared.error);
        expect(await inTx(tx => resolveDiscussionContextInTx(tx, { discussionId: prepared.value.discussion.id, accountId: colleague.id, authentication })))
            .toMatchObject({ keyReadiness: true });
    });

    it("projects real invited participant faces without expanding a Team's private membership", async () => {
        const { owner, invitee, outsider, discussionId } = await fixture();
        await db.account.update({ where: { id: invitee.id }, data: { name: 'Quiet invitee', avatar: { path: 'avatar', width: 1, height: 1, thumbhash: 'x' } } });
        await inviteDiscussionParticipant({ actorAccountId: owner.id, discussionId, authentication,
            request: { participant: { kind: 'account', accountId: invitee.id } } });
        const team = await db.team.create({ data: { name: 'Readers' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "admin", status: "active" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: outsider.id, role: 'member', status: 'active' } });
        await setDiscussionGrant({ actorAccountId: owner.id, discussionId, authentication,
            request: { principal: { kind: 'team', teamId: team.id }, accessLevel: 'view' } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        await inviteDiscussionParticipant({ actorAccountId: owner.id, discussionId, authentication,
            request: { participant: { kind: 'session', sessionId: session.id } } });
        const listed = await listDiscussions({ actorAccountId: outsider.id, authentication });
        expect(listed).toMatchObject({ ok: true, value: { discussions: [expect.objectContaining({
            id: discussionId, participantAccounts: expect.arrayContaining([
                expect.objectContaining({ accountId: owner.id }),
                expect.objectContaining({ accountId: invitee.id, profile: expect.objectContaining({ name: 'Quiet invitee', avatarUrl: getPublicUrl('avatar') }) }),
            ]), participantSessionIds: [session.id],
        })] } });
        if (!listed.ok) throw new Error(listed.error);
        const serialized = JSON.parse(JSON.stringify(listed.value));
        const parsed = DiscussionListResponseV1Schema.parse(serialized);
        expect(parsed.discussions[0]).toMatchObject({ participantAccounts: expect.not.arrayContaining([expect.objectContaining({ accountId: outsider.id })]) });
        await removeDiscussionParticipant({ actorAccountId: owner.id, discussionId, authentication, request: { participant: { kind: 'account', accountId: invitee.id } } });
        await removeDiscussionParticipant({ actorAccountId: owner.id, discussionId, authentication, request: { participant: { kind: 'session', sessionId: session.id } } });
        expect(await getDiscussion({ actorAccountId: owner.id, discussionId, authentication })).toMatchObject({ ok: true, value: { discussion: {
            participantAccounts: [expect.objectContaining({ accountId: owner.id })], participantSessionIds: [],
        } } });
    });

    it('projects an explicit former relationship in the roster while retaining the sanitized profile', async () => {
        const { owner, invitee, discussionId } = await fixture();
        await db.account.update({ where: { id: invitee.id }, data: { name: 'Retained invitee' } });
        await inviteDiscussionParticipant({ actorAccountId: owner.id, discussionId, authentication,
            request: { participant: { kind: 'account', accountId: invitee.id } } });
        await db.account.update({ where: { id: invitee.id }, data: { status: 'suspended' } });

        expect(await listDiscussionParticipants({ actorAccountId: owner.id, discussionId, authentication })).toMatchObject({
            ok: true,
            value: {
                grants: [expect.objectContaining({ principal: { kind: 'account', accountId: invitee.id },
                    display: expect.objectContaining({ name: 'Retained invitee' }) })],
                accountActors: expect.arrayContaining([expect.objectContaining({ accountId: invitee.id,
                    accessibility: 'former', profile: expect.objectContaining({ name: 'Retained invitee' }) })]),
            },
        });
    });

    it("admits an invitation, revokes the next read, and preserves its own independent cursor", async () => {
        const { owner, invitee, outsider, discussionId } = await fixture();
        const invited = await inviteDiscussionParticipant({ actorAccountId: owner.id, discussionId, authentication,
            request: { participant: { kind: "account", accountId: invitee.id } } });
        expect(invited).toMatchObject({ ok: true, value: { changed: true } });
        if (invited.ok) expect(DiscussionAccessGrantMutationResponseV1Schema.safeParse(invited.value).success).toBe(true);
        expect(await getDiscussion({ actorAccountId: invitee.id, discussionId, authentication })).toMatchObject({ ok: true });
        expect(await db.discussionReadState.findUnique({ where: { discussionId_accountId: { discussionId, accountId: invitee.id } } })).toMatchObject({ lastReadSeq: 1 });
        const readable = await inTx(tx => filterDiscussionsWithCurrentReadAccessInTx(tx, {
            discussionIds: [discussionId], accountIds: [owner.id, invitee.id, outsider.id], authentication,
        }));
        expect([...readable.get(invitee.id) ?? []]).toEqual([discussionId]);
        expect([...readable.get(outsider.id) ?? []]).toEqual([]);
        expect(await removeDiscussionParticipant({ actorAccountId: owner.id, discussionId, authentication, request: { participant: { kind: "account", accountId: invitee.id } } })).toMatchObject({ ok: true });
        expect(await getDiscussion({ actorAccountId: invitee.id, discussionId, authentication })).toEqual({ ok: false, error: "discussion_not_found" });
        expect(await db.discussionReadState.findUnique({ where: { discussionId_accountId: { discussionId, accountId: invitee.id } } })).toBeNull();
    });

    it("self-leave rejoins success and cannot orphan the owner", async () => {
        const { owner, invitee, outsider, discussionId } = await fixture();
        await inviteDiscussionParticipant({ actorAccountId: owner.id, discussionId, authentication,
            request: { participant: { kind: "account", accountId: invitee.id } } });
        expect(await leaveDiscussion({ actorAccountId: owner.id, discussionId, authentication })).toEqual({ ok: false, error: "discussion_owner_transfer_required" });
        const left = await leaveDiscussion({ actorAccountId: invitee.id, discussionId, authentication });
        expect(left).toMatchObject({ ok: true, value: { access: null, changed: true } });
        if (left.ok) expect(DiscussionLeaveResponseV1Schema.safeParse(left.value).success).toBe(true);
        expect(await leaveDiscussion({ actorAccountId: invitee.id, discussionId, authentication })).toMatchObject({ ok: true, value: { access: null, changed: false } });
        expect(await leaveDiscussion({ actorAccountId: outsider.id, discussionId, authentication })).toEqual({ ok: true,
            value: { discussionId, access: null, changed: false } });
        expect(await db.discussion.findUnique({ where: { id: discussionId } })).toMatchObject({ ownerAccountId: owner.id });
    });

    it("retains inherited access after leaving a direct invitation", async () => {
        const { owner, invitee, discussionId } = await fixture();
        const team = await db.team.create({ data: { name: "Invited team" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "admin", status: "active" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: invitee.id, role: "member", status: "active" } });
        await setDiscussionGrant({ actorAccountId: owner.id, discussionId, authentication,
            request: { principal: { kind: "team", teamId: team.id }, accessLevel: "view" } });
        await inviteDiscussionParticipant({ actorAccountId: owner.id, discussionId, authentication,
            request: { participant: { kind: "account", accountId: invitee.id } } });
        expect(await leaveDiscussion({ actorAccountId: invitee.id, discussionId, authentication })).toMatchObject({ ok: true, value: { access: "view", changed: true } });
        expect(await getDiscussion({ actorAccountId: invitee.id, discussionId, authentication })).toMatchObject({ ok: true });
    });

    it("transfers ownership only to an already entitled eligible person", async () => {
        const { owner, invitee, outsider, discussionId } = await fixture();
        expect(await transferDiscussionOwner({ actorAccountId: owner.id, discussionId, authentication, request: { accountId: outsider.id, e2ee: null } })).toMatchObject({ ok: false });
        await inviteDiscussionParticipant({ actorAccountId: owner.id, discussionId, authentication,
            request: { participant: { kind: "account", accountId: invitee.id } } });
        expect(await transferDiscussionOwner({ actorAccountId: owner.id, discussionId, authentication, request: { accountId: invitee.id, e2ee: null } })).toMatchObject({ ok: true });
        expect(await transferDiscussionOwner({ actorAccountId: owner.id, discussionId, authentication, request: { accountId: invitee.id, e2ee: null } })).toMatchObject({ ok: true, value: { changed: false } });
        expect(await leaveDiscussion({ actorAccountId: owner.id, discussionId, authentication })).toMatchObject({ ok: true, value: { access: null } });
        expect(await getDiscussion({ actorAccountId: invitee.id, discussionId, authentication })).toMatchObject({ ok: true, value: { discussion: { ownerAccountId: invitee.id, access: "owner" } } });
    });

    it("reserves owner transfer for the present person", async () => {
        const { owner, invitee, discussionId } = await fixture();
        await inviteDiscussionParticipant({ actorAccountId: owner.id, discussionId, authentication,
            request: { participant: { kind: "account", accountId: invitee.id } } });
        expect(await transferDiscussionOwner({ actorAccountId: owner.id, discussionId,
            authentication: { ...authentication, authority: "account_automation" }, request: { accountId: invitee.id, e2ee: null } })).toEqual({ ok: false, error: "discussion_access_forbidden" });
        expect(await db.discussion.findUnique({ where: { id: discussionId } })).toMatchObject({ ownerAccountId: owner.id });
    });

    it("qualifies inherited credentials without suppressing an independent direct invitation", async () => {
        const { owner, invitee, discussionId } = await fixture();
        const team = await db.team.create({ data: { name: "Restricted source", authenticationPolicy: { invalidPolicy: true } } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "admin", status: "active" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: invitee.id, role: "member", status: "active" } });
        await setDiscussionGrant({ actorAccountId: owner.id, discussionId, authentication,
            request: { principal: { kind: "team", teamId: team.id }, accessLevel: "admin" } });
        expect(await getDiscussion({ actorAccountId: invitee.id, discussionId, authentication })).toEqual({ ok: false, error: "discussion_not_found" });
        await inviteDiscussionParticipant({ actorAccountId: owner.id, discussionId, authentication,
            request: { participant: { kind: "account", accountId: invitee.id } } });
        expect(await getDiscussion({ actorAccountId: invitee.id, discussionId, authentication })).toMatchObject({ ok: true, value: { discussion: { access: "edit" } } });
        expect(await db.discussionReadState.findUnique({ where: { discussionId_accountId: { discussionId, accountId: invitee.id } } })).toMatchObject({ lastReadSeq: 1 });
    });

    it("retires inherited readers through the canonical Team-change publication", async () => {
        const { owner, invitee, outsider, discussionId } = await fixture();
        const team = await db.team.create({ data: { name: "Changing audience" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "admin", status: "active" } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: invitee.id, role: "member", status: "active" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: outsider.id, role: "member", status: "active" } });
        await setDiscussionGrant({ actorAccountId: owner.id, discussionId, authentication,
            request: { principal: { kind: "team", teamId: team.id }, accessLevel: "edit" } });
        expect(await postDiscussionMessage({ actorAccountId: invitee.id, discussionId, authentication, request: {
            localId: crypto.randomUUID(), content: { t: "plain", v: { v: 1, parts: [{ t: "text", text: "Before leaving" }] } }, mentionedAccountIds: [],
        } })).toMatchObject({ ok: true, value: { message: { accountActor: { accountId: invitee.id, accessibility: 'current' } } } });
        expect(await db.discussionReadState.findUnique({ where: { discussionId_accountId: { discussionId, accountId: invitee.id } } })).not.toBeNull();
        await inTx(async tx => {
            await tx.teamMembership.delete({ where: { id: membership.id } });
            await publishTeamChangedInTx(tx, { teamId: team.id, additionalAccountIds: [invitee.id] });
        });
        expect(await getDiscussion({ actorAccountId: invitee.id, discussionId, authentication })).toEqual({ ok: false, error: "discussion_not_found" });
        expect(await getDiscussion({ actorAccountId: owner.id, discussionId, authentication })).toMatchObject({ ok: true,
            value: { discussion: { latestMessage: { accountActor: {
                accountId: invitee.id, accessibility: 'former', profile: expect.any(Object),
            } } } } });
        expect(await db.discussionReadState.findUnique({ where: { discussionId_accountId: { discussionId, accountId: invitee.id } } })).toBeNull();
        expect(await db.accountChange.findFirst({ where: { accountId: invitee.id, kind: "discussion", entityId: discussionId } })).not.toBeNull();
        expect(await postDiscussionMessage({ actorAccountId: owner.id, discussionId, authentication, request: {
            localId: crypto.randomUUID(), content: { t: "plain", v: { v: 1, parts: [{ t: "text", text: "While you were away" }] } }, mentionedAccountIds: [],
        } })).toMatchObject({ ok: true, value: { messageSeq: 3 } });
        await inTx(async tx => {
            await tx.teamMembership.create({ data: { teamId: team.id, accountId: invitee.id, role: "member", status: "active" } });
            await publishTeamChangedInTx(tx, { teamId: team.id, additionalAccountIds: [invitee.id] });
        });
        expect(await db.discussionReadState.findUnique({ where: { discussionId_accountId: { discussionId, accountId: invitee.id } } }))
            .toMatchObject({ lastReadSeq: 3 });
        expect(await db.discussionReadState.findUnique({ where: { discussionId_accountId: { discussionId, accountId: owner.id } } }))
            .toMatchObject({ lastReadSeq: 0 });
        const exact = await getDiscussion({ actorAccountId: owner.id, discussionId, authentication });
        expect(exact).toMatchObject({ ok: true, value: { discussion: { participantAccounts: expect.arrayContaining([
            expect.objectContaining({ accountId: invitee.id, accessibility: 'current' }),
        ]) } } });
        if (!exact.ok) throw new Error(exact.error);
        expect(exact.value.discussion.participantAccounts ?? []).not.toEqual(expect.arrayContaining([
            expect.objectContaining({ accountId: outsider.id }),
        ]));
        const roster = await listDiscussionParticipants({ actorAccountId: owner.id, discussionId, authentication });
        expect(roster).toMatchObject({ ok: true, value: { accountActors: expect.arrayContaining([
            expect.objectContaining({ accountId: invitee.id, accessibility: 'current' }),
        ]) } });
        if (!roster.ok) throw new Error(roster.error);
        expect(roster.value.accountActors ?? []).not.toEqual(expect.arrayContaining([
            expect.objectContaining({ accountId: outsider.id }),
        ]));
    });

    it("keeps server-written authorship but withholds a requester from a producer rejected by canonical admission", async () => {
        const { owner, invitee, outsider, discussionId } = await fixture();
        const team = await db.team.create({ data: { name: "Malformed producer" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "admin", status: "active" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: invitee.id, role: "member", status: "active" } });
        await setDiscussionGrant({ actorAccountId: owner.id, discussionId, authentication,
            request: { principal: { kind: "team", teamId: team.id }, accessLevel: "edit" } });
        const posted = await postDiscussionMessage({ actorAccountId: invitee.id, discussionId, authentication, request: {
            localId: crypto.randomUUID(), content: { t: "plain", v: { v: 1, parts: [{ t: "text", text: "Invalid producer" }] } }, mentionedAccountIds: [],
        } });
        expect(posted.ok).toBe(true);
        if (!posted.ok) throw new Error(posted.error);
        const serverId = await getOrCreateServerIdentityId();
        await db.discussionMessage.update({ where: { id: posted.value.message.id }, data: { producerV1: {
            v: 1, kind: "agent", sessionId: "session-a",
            sourceSession: { sourceSessionId: "session-b", sourceInputId: "input", sourceTurnId: "turn", via: "action" },
            actionRequestAttributionV1: { requestRef: "request", requester: { serverId, accountId: outsider.id },
                persona: { serverId, sessionId: "session-a" }, origin: null },
        } } });
        await postDiscussionMessage({ actorAccountId: owner.id, discussionId, authentication, request: {
            localId: crypto.randomUUID(), content: { t: "plain", v: { v: 1, parts: [{ t: "text", text: "Valid latest" }] } }, mentionedAccountIds: [],
        } });

        expect(await readDiscussionMessages({ actorAccountId: owner.id, discussionId, authentication }))
            .toEqual({ ok: false, error: "discussion_invalid_content" });
        const expectedAuthors = expect.arrayContaining([
            expect.objectContaining({ accountId: owner.id }), expect.objectContaining({ accountId: invitee.id }),
        ]);
        const exact = await getDiscussion({ actorAccountId: owner.id, discussionId, authentication });
        expect(exact).toMatchObject({ ok: true, value: { discussion: { participantAccounts: expectedAuthors } } });
        if (!exact.ok) throw new Error(exact.error);
        expect(exact.value.discussion.participantAccounts ?? []).not.toEqual(expect.arrayContaining([
            expect.objectContaining({ accountId: outsider.id }),
        ]));
        const roster = await listDiscussionParticipants({ actorAccountId: owner.id, discussionId, authentication });
        expect(roster).toMatchObject({ ok: true, value: { accountActors: expectedAuthors } });
        if (!roster.ok) throw new Error(roster.error);
        expect(roster.value.accountActors ?? []).not.toEqual(expect.arrayContaining([
            expect.objectContaining({ accountId: outsider.id }),
        ]));
    });

    it("keeps a Team-derived recipient envelope inert across leave and restores it on rejoin", async () => {
        const owner = await createEnrolledE2eeFixtureAccount();
        const member = await createEnrolledE2eeFixtureAccount();
        const team = await db.team.create({ data: { name: "Rejoin envelope" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: "admin", status: "active" } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: "member", status: "active" } });
        const dataKey = tweetnacl.randomBytes(32);
        const ownerKey = await sealEnrolledRecipientKey(owner.id, dataKey, 'discussion');
        const ownerEnvelope = ownerKey.encryptedDataKey;
        const memberEnvelope = await sealEnrolledRecipientKey(member.id, dataKey, 'discussion');
        const created = await createDiscussion({ actorAccountId: owner.id, authentication, request: {
            creationLocalId: crypto.randomUUID(), titleContent: { t: "encrypted", c: "opaque-title" },
            creationEqualityEvidenceV1: { kind: "e2eeTag", tag: "A".repeat(43) },
            dataEncryptionKey: ownerEnvelope, expectedOwnerContentPublicKeyFingerprint: ownerKey.recipientContentPublicKeyFingerprint,
            firstMessage: { localId: crypto.randomUUID(), content: { t: "encrypted", c: "opaque-message" },
                requestEqualityEvidenceV1: { kind: "e2eeTag", tag: "B".repeat(43) }, mentionedAccountIds: [] },
        } });
        expect(created.ok).toBe(true);
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        expect(await setDiscussionGrant({ actorAccountId: owner.id, discussionId, authentication,
            request: { principal: { kind: "team", teamId: team.id }, accessLevel: "edit" } })).toMatchObject({ ok: true });
        expect(await commitDiscussionRecipientKeyEnvelopes({ actorAccountId: owner.id, discussionId, authentication,
            request: { expectedDataEncryptionKey: ownerEnvelope, recipientKeyEnvelopes: [memberEnvelope] } }))
            .toMatchObject({ ok: true, value: { appliedRecipientAccountIds: [member.id] } });
        expect(await getDiscussion({ actorAccountId: owner.id, discussionId, authentication }))
            .toMatchObject({ ok: true, value: { discussion: { recipientKeyPreparationRequired: false } } });
        expect(await inTx(tx => resolveDiscussionContextInTx(tx, { discussionId, accountId: member.id, authentication })))
            .toMatchObject({ access: { level: "edit" }, keyReadiness: true, dataEncryptionKey: memberEnvelope.encryptedDataKey });

        await inTx(async tx => {
            await tx.teamMembership.delete({ where: { id: membership.id } });
            await publishTeamChangedInTx(tx, { teamId: team.id, additionalAccountIds: [member.id] });
        });
        expect(await getDiscussion({ actorAccountId: member.id, discussionId, authentication }))
            .toEqual({ ok: false, error: "discussion_not_found" });
        expect(await db.discussionKeyEnvelope.findUnique({ where: { discussionId_recipientAccountId: {
            discussionId, recipientAccountId: member.id,
        } } })).toMatchObject({ recipientContentPublicKeyFingerprint: memberEnvelope.recipientContentPublicKeyFingerprint });
        expect(await getDiscussion({ actorAccountId: owner.id, discussionId, authentication }))
            .toMatchObject({ ok: true, value: { discussion: { recipientKeyPreparationRequired: false } } });

        await inTx(async tx => {
            await tx.teamMembership.create({ data: { teamId: team.id, accountId: member.id, role: "member", status: "active" } });
            await publishTeamChangedInTx(tx, { teamId: team.id, additionalAccountIds: [member.id] });
        });
        expect(await inTx(tx => resolveDiscussionContextInTx(tx, { discussionId, accountId: member.id, authentication })))
            .toMatchObject({ access: { level: "edit" }, keyReadiness: true, dataEncryptionKey: memberEnvelope.encryptedDataKey });
        expect(await getDiscussion({ actorAccountId: owner.id, discussionId, authentication }))
            .toMatchObject({ ok: true, value: { discussion: { recipientKeyPreparationRequired: false } } });
        const lateMember = await createEnrolledE2eeFixtureAccount();
        await inTx(async tx => {
            await tx.teamMembership.create({ data: { teamId: team.id, accountId: lateMember.id, role: "member", status: "active" } });
            await publishTeamChangedInTx(tx, { teamId: team.id, additionalAccountIds: [lateMember.id] });
        });
        expect(await getDiscussion({ actorAccountId: owner.id, discussionId, authentication }))
            .toMatchObject({ ok: true, value: { discussion: { recipientKeyPreparationRequired: true } } });
        const lateEnvelope = await sealEnrolledRecipientKey(lateMember.id, dataKey, 'discussion');
        const commit = (actorAccountId: string, envelope: typeof lateEnvelope) =>
            commitDiscussionRecipientKeyEnvelopes({ actorAccountId, discussionId, authentication,
                request: { expectedDataEncryptionKey: ownerEnvelope, recipientKeyEnvelopes: [envelope] } });
        expect(await commit(member.id, lateEnvelope)).toMatchObject({
            ok: true, value: { appliedRecipientAccountIds: [lateMember.id], skippedRecipientAccountIds: [] },
        });
        const replacement = await sealEnrolledRecipientKey(lateMember.id, dataKey, 'discussion');
        expect.soft(await commit(member.id, replacement)).toMatchObject({
            ok: true, value: { appliedRecipientAccountIds: [], skippedRecipientAccountIds: [lateMember.id] },
        });
        const unchanged = await getDiscussion({ actorAccountId: lateMember.id, discussionId, authentication });
        expect.soft(unchanged.ok && unchanged.value.discussion.keyReadiness
            && unchanged.value.discussion.dataEncryptionKey === lateEnvelope.encryptedDataKey).toBe(true);
        expect(await commit(owner.id, replacement)).toMatchObject({
            ok: true, value: { appliedRecipientAccountIds: [lateMember.id], skippedRecipientAccountIds: [] },
        });
    });

    it("rejects a Session-scoped credential even when its Account owns the Discussion", async () => {
        const { owner, discussionId } = await fixture();
        const scopedAuthentication = { ...authentication, apiTokenGrant: { ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: ["different-session"], machines: [] } } };
        expect(await getDiscussion({ actorAccountId: owner.id, discussionId, authentication: scopedAuthentication })).toEqual({ ok: false, error: "discussion_not_found" });
        await db.account.update({ where: { id: owner.id }, data: { status: "suspended" } });
        expect(await getDiscussion({ actorAccountId: owner.id, discussionId, authentication })).toEqual({ ok: false, error: "discussion_not_found" });
    });

    it.each([false, true])("keeps grants separate from current recipient envelopes and fences encrypted key commits (Agent create: %s)", async agent => {
        const owner = await createEnrolledE2eeFixtureAccount();
        const invitee = await createEnrolledE2eeFixtureAccount();
        await makeShareEligibleForTest(owner.id, invitee.id);
        const dataKey = tweetnacl.randomBytes(32);
        const ownerKey = await sealEnrolledRecipientKey(owner.id, dataKey, 'discussion');
        const ownerEnvelope = ownerKey.encryptedDataKey;
        const recipientEnvelope = await sealEnrolledRecipientKey(invitee.id, dataKey, 'discussion');
        const creationLocalId = crypto.randomUUID();
        const session = agent ? await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'e2ee' } }) : null;
        const producer = session ? { v: 1 as const, kind: 'agent' as const, sessionId: session.id, toolCallId: 'encrypted-create' } : undefined;
        const created = await createDiscussion({ actorAccountId: owner.id, authentication, request: {
            creationLocalId, titleContent: { t: "encrypted", c: "opaque-title" },
            creationEqualityEvidenceV1: { kind: "e2eeTag", tag: "A".repeat(43) },
            dataEncryptionKey: ownerEnvelope, expectedOwnerContentPublicKeyFingerprint: ownerKey.recipientContentPublicKeyFingerprint,
            participants: [{ kind: "account", accountId: invitee.id }],
            firstMessage: { localId: crypto.randomUUID(), content: { t: "encrypted", c: "opaque-message" },
                requestEqualityEvidenceV1: { kind: "e2eeTag", tag: "B".repeat(43) }, mentionedAccountIds: [] },
        }, ...(producer ? { producer } : {}) });
        expect(created.ok).toBe(true);
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        expect(created.value.firstMessage.producerV1).toEqual(producer ?? null);
        expect(await db.discussionParticipant.count({ where: { discussionId } })).toBe(0);
        const listed = await listDiscussions({ actorAccountId: owner.id, authentication, creationLocalId });
        expect(listed)
            .toMatchObject({ ok: true, value: { discussions: [expect.objectContaining({ id: discussionId, dataEncryptionKey: ownerEnvelope,
                latestMessage: expect.objectContaining({ content: { t: 'encrypted', c: 'opaque-message' } }) })] } });
        if (!listed.ok) throw new Error(listed.error);
        // Feed the real JSON projection through the exact response schema the clients consume.
        expect(DiscussionListResponseV1Schema.parse(JSON.parse(JSON.stringify(listed.value))).discussions[0]?.latestMessage.content)
            .toEqual({ t: 'encrypted', c: 'opaque-message' });
        expect(await listDiscussions({ actorAccountId: invitee.id, authentication, creationLocalId }))
            .toEqual({ ok: true, value: { discussions: [], nextCursor: null } });
        const initial = await inTx(tx => resolveDiscussionContextInTx(tx, { discussionId, accountId: invitee.id, authentication }));
        expect(initial).toMatchObject({ access: { level: "edit" }, keyReadiness: false, dataEncryptionKey: null });
        expect(await getDiscussion({ actorAccountId: owner.id, discussionId, authentication }))
            .toMatchObject({ ok: true, value: { discussion: { recipientKeyPreparationRequired: true } } });
        expect(await getDiscussion({ actorAccountId: invitee.id, discussionId, authentication }))
            .toMatchObject({ ok: true, value: { discussion: expect.not.objectContaining({ recipientKeyPreparationRequired: expect.anything() }) } });
        const census = await readDiscussionRecipientCensus({ actorAccountId: owner.id, discussionId, authentication });
        if (census.ok) expect(DiscussionAccessRecipientCensusResponseV1Schema.safeParse(census.value).success).toBe(true);
        expect(census).toMatchObject({ ok: true, value: { dataEncryptionKey: ownerEnvelope, recipients: expect.arrayContaining([
            expect.objectContaining({ recipientAccountId: invitee.id, encryptedDataKey: null }),
        ]) } });
        expect(await commitDiscussionRecipientKeyEnvelopes({ actorAccountId: owner.id, discussionId, authentication,
            request: { expectedDataEncryptionKey: recipientEnvelope.encryptedDataKey, recipientKeyEnvelopes: [recipientEnvelope] } })).toEqual({ ok: false, error: "discussion_data_key_changed" });
        expect(await commitDiscussionRecipientKeyEnvelopes({ actorAccountId: owner.id, discussionId, authentication,
            request: { expectedDataEncryptionKey: ownerEnvelope, recipientKeyEnvelopes: [recipientEnvelope] } })).toMatchObject({ ok: true, value: { appliedRecipientAccountIds: [invitee.id] } });
        expect(await getDiscussion({ actorAccountId: owner.id, discussionId, authentication }))
            .toMatchObject({ ok: true, value: { discussion: { recipientKeyPreparationRequired: false } } });
        expect(await inTx(tx => resolveDiscussionContextInTx(tx, { discussionId, accountId: invitee.id, authentication }))).toMatchObject({ keyReadiness: true, dataEncryptionKey: recipientEnvelope.encryptedDataKey });
        await db.discussionKeyEnvelope.update({ where: { discussionId_recipientAccountId: { discussionId, recipientAccountId: invitee.id } },
            data: { recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(tweetnacl.box.keyPair().publicKey) } });
        expect(await inTx(tx => resolveDiscussionContextInTx(tx, { discussionId, accountId: invitee.id, authentication }))).toMatchObject({ keyReadiness: false, dataEncryptionKey: null });
        expect(await getDiscussion({ actorAccountId: owner.id, discussionId, authentication }))
            .toMatchObject({ ok: true, value: { discussion: { recipientKeyPreparationRequired: true } } });
    });

    it("preserves retained encrypted content when the legacy resource has no recipient key", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "e2ee", ...createSignedAccountContentBinding() } });
        const titleContent = { t: "encrypted", c: "retained-opaque-title" };
        const messageContent = { t: "encrypted", c: "retained-opaque-message" };
        const discussion = await db.discussion.create({ data: {
            ownerAccountId: owner.id, createdByAccountId: owner.id, encryptionMode: "e2ee", dataEncryptionKey: new Uint8Array(),
            creationLocalId: crypto.randomUUID(), creationEqualityEvidenceV1: { kind: "e2eeTag", tag: "A".repeat(43) },
            titleContent, messageSeq: 1, lastMessageAt: new Date(), anchorSessionId: "unavailable-legacy-source",
            messages: { create: { localId: crypto.randomUUID(), seq: 1, authorAccountId: owner.id,
                requestEqualityEvidenceV1: { kind: "e2eeTag", tag: "B".repeat(43) }, content: messageContent } },
        } });
        expect(await inTx(tx => resolveDiscussionContextInTx(tx, { discussionId: discussion.id, accountId: owner.id, authentication })))
            .toMatchObject({ storageMode: "e2ee", access: { level: "owner" }, keyReadiness: false, dataEncryptionKey: null });
        expect(await getDiscussion({ actorAccountId: owner.id, discussionId: discussion.id, authentication }))
            .toMatchObject({ ok: true, value: { discussion: { encryptionMode: "e2ee", keyReadiness: false, dataEncryptionKey: null, titleContent } } });
        expect(await readDiscussionRecipientCensus({ actorAccountId: owner.id, discussionId: discussion.id, authentication }))
            .toEqual({ ok: false, error: "recipient_key_unavailable" });
        expect(await db.discussion.findUnique({ where: { id: discussion.id }, select: { titleContent: true, dataEncryptionKey: true } }))
            .toEqual({ titleContent, dataEncryptionKey: new Uint8Array() });
        expect(await db.discussionMessage.findFirst({ where: { discussionId: discussion.id }, select: { content: true } }))
            .toEqual({ content: messageContent });
    });
});
