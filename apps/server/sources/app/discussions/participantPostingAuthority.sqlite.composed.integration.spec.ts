import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { buildDiscussionMutationRequestBodyV1, DiscussionCreateResponseV1Schema, DiscussionDetailsResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { DiscussionInviteResponseV1Schema, DiscussionModelParticipantLaunchV1Schema } from '@happier-dev/protocol/discussions/participants';
import { SESSION_LAUNCH_HEADER_V1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { auth } from '@/app/auth/auth';
import { registerDiscussionRoutes } from '@/app/api/routes/discussions/registerDiscussionRoutes';
import { registerSessionCreateOrLoadRoute } from '@/app/api/routes/session/registerSessionCreateOrLoadRoute';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { sealFixtureDiscussionParticipantLaunch } from './participantLaunch.testkit';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createReadyMachineContentRootSlot, createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { artifactKeyFields, sealEnrolledRecipientKey } from '@/app/deployments/deploymentAccountRecipient.testkit';
import { db } from '@/storage/db';
import { encrypt } from '../../../../cli/src/api/encryption';
import { sealSessionStoredContent } from '../../../../cli/src/session/transport/encryption/sessionStoredContentCodec';

// Owner ruling 2026-11-09: anyone who can post may add their agent, including
// on a teammate's Doc thread. Human grants and foreign Session control stay separate.
describe('Doc thread executable invitations through authenticated HTTP', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-doc-agent-invite-', initAuth: true, initEncrypt: true,
            env: { HAPPIER_FEATURE_SESSIONS__ENABLED: '1', HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', AUTH_REQUIRED_LOGIN_PROVIDERS: '' } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it.each(['plain', 'e2ee'] as const)('lets a teammate writer invite and birth their own agent, while refusing readers and foreign custody (%s)', async mode => {
        const dataKey = mode === 'e2ee' ? tweetnacl.randomBytes(32) : null;
        const envelope = (recipientPublicKey: Uint8Array) => sealEncryptedDataKeyEnvelopeV1({ purpose: 'discussion', suite: 'legacy', dataKey: dataKey!,
            recipientPublicKey, randomBytes: tweetnacl.randomBytes });
        const seal = (payload: Parameters<typeof sealSessionStoredContent>[0]['payload']) => sealSessionStoredContent(dataKey
            ? { mode: 'e2ee', ctx: { encryptionKey: dataKey, encryptionVariant: 'dataKey' }, payload }
            : { mode: 'plain', ctx: null, payload });
        const enrolled = mode === 'e2ee' ? { owner: await createEnrolledE2eeFixtureAccount(), writer: await createRotatedE2eeAccount() } : null;
        const owner = enrolled?.owner ?? await db.account.create({ data: { encryptionMode: mode } });
        const writer = enrolled ? { id: enrolled.writer.accountId } : await db.account.create({ data: { encryptionMode: mode } });
        const [ownerKeys, writerKeys] = [enrolled?.owner.content ?? null, enrolled?.writer.retiredContent ?? null];
        const discussionKeys = dataKey ? { owner: await sealEnrolledRecipientKey(owner.id, dataKey, 'discussion'),
            writer: await sealEnrolledRecipientKey(writer.id, dataKey, 'discussion') } : null;
        const team = await db.team.create({ data: { name: 'Doc collaborators' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: writer.id, role: 'member' },
        ] });
        const artifact = await createArtifact({ actorUserId: owner.id, artifactId: randomUUID(),
            header: dataKey ? encrypt(dataKey, 'dataKey', { title: 'Shared Doc', kind: 'markdown' })
                : decodeBase64(encodePlainArtifactStoredContent({ title: 'Shared Doc', kind: 'markdown' })),
            body: dataKey ? encrypt(dataKey, 'dataKey', { body: 'Shared passage' })
                : decodeBase64(encodePlainArtifactStoredContent({ body: 'Shared passage' })),
            ...await artifactKeyFields(mode, owner.id, dataKey ?? new Uint8Array()) });
        if (!artifact.ok) throw new Error(artifact.error);
        await db.artifactGrant.create({ data: { principalKind: 'team', artifactId: artifact.artifact.id, teamId: team.id,
            accessLevel: 'view', createdByAccountId: owner.id } });
        if (writerKeys) await db.artifactKeyEnvelope.create({ data: { artifactId: artifact.artifact.id, recipientAccountId: writer.id,
            encryptedDataKey: envelope(writerKeys.publicKey), recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(writerKeys.publicKey) } });
        const doc = { ref: { kind: 'doc' as const, artifactId: artifact.artifact.id, serverId: 'home' },
            revision: { headerVersion: artifact.artifact.headerVersion, bodyVersion: artifact.artifact.bodyVersion } };
        const tokens = new Map(await Promise.all([owner, writer].map(async account => [account.id,
            await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' })] as const)));
        const headers = (accountId: string) => ({ authorization: `Bearer ${tokens.get(accountId)}`,
            'x-happier-account-stored-content-protocol': '4' });
        await withAuthenticatedTestApp(app => { registerDiscussionRoutes(app); registerSessionCreateOrLoadRoute(app); }, async app => {
            const content = { kind: 'doc_passage_comment' as const,
                passage: { ...doc, range: { start: 0, end: 14 }, quote: 'Shared passage' },
                content: { v: 1 as const, parts: [{ t: 'text' as const, text: 'Discuss the shared passage' }] } };
            const created = await app.inject({ method: 'POST', url: '/v1/discussions', headers: headers(owner.id),
                payload: buildDiscussionMutationRequestBodyV1({ kind: 'create', creationLocalId: randomUUID(),
                    anchor: { kind: 'doc', doc }, titleContent: seal({ v: 1, title: 'Doc thread' }),
                    ...(discussionKeys ? { dataEncryptionKey: discussionKeys.owner.encryptedDataKey,
                        expectedOwnerContentPublicKeyFingerprint: discussionKeys.owner.recipientContentPublicKeyFingerprint,
                        creationEqualityEvidenceV1: { kind: 'e2eeTag' as const, tag: 'A'.repeat(43) },
                        recipientKeyEnvelopes: [discussionKeys.writer] } : {}),
                    firstMessage: { localId: randomUUID(), mentionedAccountIds: [], authoredContent: content,
                        ...(dataKey ? { requestEqualityEvidenceV1: { kind: 'e2eeTag' as const, tag: 'B'.repeat(43) } } : {}),
                        content: seal(content), replyTarget: { kind: 'doc_passage', doc } } }) });
            expect(created.statusCode, created.body).toBe(200);
            const discussionId = DiscussionCreateResponseV1Schema.parse(created.json()).discussion.id;
            // Creation discloses to the Doc audience; exercise Team-only posting authority.
            await db.discussionGrant.deleteMany({ where: { principalKind: 'account', discussionId, accountId: writer.id } });
            const grant = await app.inject({ method: 'PUT', url: `/v1/discussions/${discussionId}/access/grants`,
                headers: headers(owner.id), payload: { principal: { kind: 'team', teamId: team.id }, accessLevel: 'edit' } });
            expect(grant.statusCode, grant.body).toBe(200);
            const details = await app.inject({ method: 'GET', url: `/v1/discussions/${discussionId}`, headers: headers(writer.id) });
            expect(details.statusCode, details.body).toBe(200);
            expect(DiscussionDetailsResponseV1Schema.parse(details.json()).discussion).toMatchObject({ access: 'edit',
                capabilities: { postMessages: true, manageAccess: false } });
            const own = await db.session.create({ data: { accountId: writer.id, tag: randomUUID(), metadata: '{}', encryptionMode: mode,
                ...(writerKeys ? { dataKeyEnvelopes: { create: { recipientAccountId: writer.id, encryptedDataKey: envelope(writerKeys.publicKey) } } } : {}) } });
            const foreign = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: mode,
                ...(ownerKeys ? { dataKeyEnvelopes: { create: { recipientAccountId: owner.id, encryptedDataKey: envelope(ownerKeys.publicKey) } } } : {}) } });
            const invite = (accountId: string, participant: unknown) => app.inject({ method: 'POST',
                url: `/v1/discussions/${discussionId}/participants/invite`, headers: headers(accountId), payload: { participant } });
            const added = await invite(writer.id, { kind: 'session', sessionId: own.id });
            expect(added.statusCode, added.body).toBe(200);
            expect((await invite(writer.id, { kind: 'session', sessionId: foreign.id })).statusCode).toBe(403);
            expect((await invite(writer.id, { kind: 'account', accountId: owner.id })).statusCode).toBe(403);
            const installation = installationKeyPairFixture(), machineIds = { machineId: randomUUID(), installationId: randomUUID() };
            // An encrypted Session starts only on an own computer that holds the Account's current key.
            const machine = await db.machine.create({ data: { id: machineIds.machineId, accountId: writer.id, metadata: '{}',
                installationId: machineIds.installationId, installationPublicKey: Buffer.from(installation.ed25519PublicKey),
                installationMlDsa65PublicKey: Buffer.from(installation.publicKey),
                ...(enrolled ? { contentRootUpgradeV1: await createReadyMachineContentRootSlot({ ...machineIds, accountId: writer.id, installation,
                    currentRecipient: enrolled.writer.currentRecipient }) } : {}) } });
            const launch = DiscussionModelParticipantLaunchV1Schema.parse({ executionTarget: { serverId: 'home', machineId: machine.id },
                directory: { kind: 'path', path: '/repo' }, agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } });
            const discussionParticipant = { discussionId, participantSlotId: randomUUID() };
            const { accountScopedWriteV2At: writerWriteV2At } = await db.account.findUniqueOrThrow({ where: { id: writer.id } });
            const writePolicy = admitAccountWritePolicy({ mode, accountScopedWriteV2At: writerWriteV2At?.getTime() ?? null });
            const submitted = enrolled ? sealFixtureDiscussionParticipantLaunch({ ...discussionParticipant, launch, writePolicy,
                material: { type: 'contentRoot', contentRoot: enrolled.writer.rotatedRoot } }) : launch;
            const model = { kind: 'model', participantSlotId: discussionParticipant.participantSlotId, launch: submitted };
            const reserved = await invite(writer.id, model);
            expect(reserved.statusCode, reserved.body).toBe(200);
            const reservation = DiscussionInviteResponseV1Schema.parse(reserved.json()).modelParticipant;
            expect(reservation).toMatchObject({ sessionId: null, launch: submitted });
            if (!reservation) throw new Error('Expected the participant reservation to be returned');
            expect(await db.discussionParticipant.findUniqueOrThrow({ where: { discussionId_participantSlotId: discussionParticipant } }))
                .toMatchObject({ createdByAccountId: writer.id });
            const birthBody = { tag: randomUUID(), metadataLayoutVersion: 1, encryptionMode: mode,
                sharedMetadata: { ciphertext: dataKey ? encodeBase64(encrypt(dataKey, 'dataKey', { v: 1 })) : JSON.stringify({ v: 1 }) },
                ownerMetadata: enrolled ? sealSessionOwnerMetadataEnvelopeV1({ ownerMetadata: { v: 1 }, randomBytes: tweetnacl.randomBytes,
                    writePolicy,
                    material: { type: 'contentRoot', contentRoot: enrolled.writer.rotatedRoot } })
                    : { t: 'plain', v: { v: 1 } },
                dataEncryptionKey: enrolled && dataKey ? encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'session',
                    dataKey, contentRoot: enrolled.writer.rotatedRoot, randomBytes: tweetnacl.randomBytes })) : null,
                originKind: 'discussion', discussionParticipant, discussionParticipantLaunch: reservation.launch };
            const birth = await app.inject({ method: 'POST', url: '/v1/sessions', headers: { ...headers(writer.id),
                [SESSION_LAUNCH_HEADER_V1]: JSON.stringify(machineIds) }, payload: birthBody });
            expect(birth.statusCode, birth.body).toBe(200);
            const bound = await db.discussionParticipant.findUniqueOrThrow({ where: { discussionId_participantSlotId: discussionParticipant } });
            expect(bound.sessionId).not.toBeNull();
            expect(await db.session.findUniqueOrThrow({ where: { id: bound.sessionId! } }))
                .toMatchObject({ accountId: writer.id, originKind: 'discussion' });
            const retried = await invite(writer.id, model);
            expect(retried.statusCode, retried.body).toBe(200);
            expect(DiscussionInviteResponseV1Schema.parse(retried.json()))
                .toMatchObject({ modelParticipant: { sessionId: bound.sessionId } });
            expect((await app.inject({ method: 'POST', url: '/v1/sessions', headers: headers(owner.id), payload: birthBody })).statusCode).toBe(403);
            expect((await invite(owner.id, { kind: 'session', sessionId: foreign.id })).statusCode).toBe(200);
            // Whoever can open the Doc may post on it (7360c067fae), so a reader is somebody the Doc is no longer shared with.
            await db.artifactGrant.deleteMany({ where: { artifactId: artifact.artifact.id, teamId: team.id } });
            await db.discussionGrant.update({ where: { principalKind: 'team', discussionId_teamId: { discussionId, teamId: team.id } }, data: { accessLevel: 'view' } });
            const readOnly = await invite(writer.id, { kind: 'session', sessionId: own.id });
            expect(readOnly.statusCode, readOnly.body).toBe(403);
            expect(readOnly.json()).toMatchObject({ error: 'discussion_access_forbidden' });
            expect((await invite(writer.id, { ...model, participantSlotId: randomUUID() })).statusCode).toBe(403);
            expect((await app.inject({ method: 'POST', url: '/v1/sessions', headers: headers(writer.id), payload: birthBody })).statusCode).toBe(403);
            if (writerKeys) {
                await db.discussionGrant.update({ where: { principalKind: 'team', discussionId_teamId: { discussionId, teamId: team.id } }, data: { accessLevel: 'edit' } });
                await db.discussionKeyEnvelope.delete({ where: { discussionId_recipientAccountId: { discussionId, recipientAccountId: writer.id } } });
                const locked = await invite(writer.id, { kind: 'session', sessionId: own.id });
                expect(locked.statusCode, locked.body).toBe(409);
                expect(locked.json()).toMatchObject({ error: 'discussion_content_unavailable' });
            }
        }, { authentication: 'real' });
    });
});
