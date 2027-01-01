import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';
import nacl from 'tweetnacl';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
    encodePlainArtifactStoredContent,
} from '@happier-dev/protocol';
import {
    ARTIFACT_REVISION_ACCEPTANCE_ACCEPT_V1,
    ArtifactRevisionAcceptanceV1Schema,
    ArtifactStoredBodyRevisionV1Schema,
} from '@happier-dev/protocol/artifacts/artifactActionsV1';

import { buildPlainArtifactRevisionFrameV1, encodeArtifactRevisionDetailsFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import type { NonPersonAcceptanceActorV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { withAuthenticatedTestApp, type createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { sealEnrolledRecipientKey } from '@/app/deployments/deploymentAccountRecipient.testkit';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { deleteOwnedSession } from '@/app/session/delete/deleteOwnedSession';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { trimArtifactRevisions } from './artifactRevisionService';
import { createArtifactSharedFolderInTx, moveArtifactToSharedFolderInTx, mutateArtifactSharedFolderGrantInTx } from './artifactSharedFolderService';
import { encryptWithDataKey } from '../../../../cli/src/api/encryption';

const accountHeaders = (accountId: string) => ({
    'x-test-user-id': accountId,
    'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION),
});

function revisionRequests(app: ReturnType<typeof createAuthenticatedTestApp>, artifactId: string) {
    const artifactUrl = '/v1/artifacts/' + artifactId;
    const revisionUrl = (bodyVersion: number) => artifactUrl + '/revisions/' + bodyVersion;
    return {
        accept: (accountId: string, version: number, actor?: NonPersonAcceptanceActorV1) => app.inject({
            method: 'POST', url: revisionUrl(version) + '/accept', headers: accountHeaders(accountId),
            ...(actor ? { payload: { actor } } : {}),
        }),
        read: (accountId: string, version: number, withAcceptance = true) => app.inject({
            url: revisionUrl(version),
            headers: { ...accountHeaders(accountId),
                ...(withAcceptance ? { accept: ARTIFACT_REVISION_ACCEPTANCE_ACCEPT_V1 } : {}) },
        }),
        async update(accountId: string, expectedBodyVersion: number, body: string, provenance?: string) {
            const response = await app.inject({
                method: 'POST', url: artifactUrl, headers: accountHeaders(accountId),
                payload: { expectedHeaderVersion: 1, expectedBodyVersion, body, ...(provenance === undefined ? {} : { provenance }) },
            });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ success: true, bodyVersion: expectedBodyVersion + 1 });
        },
    };
}

describe('Standalone Artifact revision acceptance across storage providers', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

    beforeAll(async () => {
        if ((process.env.HAPPIER_DB_PROVIDER === 'postgres' || process.env.HAPPIER_DB_PROVIDER === 'mysql')
            && !process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID) {
            throw new Error('Run with the disposable provider DB-contract harness');
        }
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: 'artifact-revision-acceptance-',
            initEncrypt: true,
            initFiles: true,
            env: { HAPPIER_ARTIFACT_REVISION_RETENTION_COUNT: '2' },
        });
        await getOrCreateServerIdentityId();
    });

    afterAll(async () => { await harness?.close(); });

    it('keeps the current version accepted when a person clears the earlier versions', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifactId = randomUUID();
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const artifact = revisionRequests(app, artifactId);
            const created = await app.inject({
                method: 'POST', url: '/v1/artifacts', headers: accountHeaders(owner.id),
                payload: { id: artifactId, header: encodePlainArtifactStoredContent({ title: 'Report' }),
                    body: encodePlainArtifactStoredContent({ body: 'First.' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER },
            });
            expect(created.statusCode, created.body).toBe(200);
            expect((await artifact.accept(owner.id, 1)).statusCode).toBe(200);
            await artifact.update(owner.id, 1, encodePlainArtifactStoredContent({ body: 'Second.' }));
            expect((await artifact.accept(owner.id, 2)).statusCode).toBe(200);

            expect(await trimArtifactRevisions({ actorAccountId: owner.id, artifactId })).not.toBeNull();

            const kept = await db.artifactRevisionAcceptance.findMany({ where: { artifactId }, select: { bodyVersion: true } });
            expect(kept).toEqual([{ bodyVersion: 2 }]);
        });
    });

    it('reopens the accepted edition after Session deletion and preserves the first editor until Account erasure', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const source = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: '{}' } });
        const artifactId = randomUUID();
        const draft = encodePlainArtifactStoredContent({ body: 'The draft asks for a review.' });
        const corrected = encodePlainArtifactStoredContent({ body: 'The correction incorporates the review.' });
        const later = encodePlainArtifactStoredContent({ body: 'A later edit.' });
        const provenance = encodeArtifactRevisionDetailsFrameV1('plain', buildPlainArtifactRevisionFrameV1({
            artifactId, bodyVersion: 2,
            provenance: {
                savedBy: { kind: 'person', accountId: owner.id },
                source: { machineId: 'draft-machine', sessionId: source.id, path: 'report.md', sha: 'a'.repeat(64) },
            },
        }));

        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const artifact = revisionRequests(app, artifactId);
            const created = await app.inject({
                method: 'POST', url: '/v1/artifacts', headers: accountHeaders(owner.id),
                payload: { id: artifactId, header: encodePlainArtifactStoredContent({ title: 'Returned report' }),
                    body: encodePlainArtifactStoredContent({ body: 'Notes for the initial report.' }),
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER },
            });
            expect(created.statusCode, created.body).toBe(200);
            expect(created.json()).toMatchObject({ created: true, bodyVersion: 1 });

            async function share(accessLevel: 'edit' | 'view', name: string) {
                const recipient = await db.account.create({ data: { encryptionMode: 'plain', name } });
                await db.artifactGrant.create({ data: {
                    artifactId, principalKind: 'account', accountId: recipient.id, accessLevel, createdByAccountId: owner.id,
                } });
                return recipient.id;
            }
            const firstEditor = await share('edit', 'First editor');
            const secondEditor = await share('edit', 'Second editor');
            const viewer = await share('view', 'Viewer');
            const commenter = (await db.account.create({ data: { encryptionMode: 'plain' } })).id;
            await makeShareEligibleForTest(owner.id, commenter);
            const actor = { actorAccountId: owner.id, authentication: createPresentUserSessionAccessAuthentication() };
            await inTx(async tx => {
                const folder = await createArtifactSharedFolderInTx(tx, { ...actor, name: 'Returned work' });
                if (!folder.ok) throw new Error(folder.error);
                expect(await mutateArtifactSharedFolderGrantInTx(tx, {
                    ...actor, folderId: folder.value.id, principal: { kind: 'account', accountId: commenter }, accessLevel: 'comment',
                })).toMatchObject({ ok: true });
                expect(await moveArtifactToSharedFolderInTx(tx, { ...actor, folderId: folder.value.id, artifactId }))
                    .toMatchObject({ ok: true });
            });

            await artifact.update(owner.id, 1, draft, provenance);
            const reviewed = await artifact.read(owner.id, 2, false);
            expect(reviewed.statusCode, reviewed.body).toBe(200);
            expect(ArtifactStoredBodyRevisionV1Schema.parse(reviewed.json())).toMatchObject({
                bodyVersion: 2, body: draft, provenance,
            });
            await artifact.update(owner.id, 2, corrected);

            for (const reader of [commenter, viewer]) {
                const readable = await artifact.read(reader, 3, false);
                expect(readable.statusCode, readable.body).toBe(200);
                expect(readable.json()).toMatchObject({ bodyVersion: 3, body: corrected });
                const refused = await artifact.accept(reader, 3);
                expect(refused.statusCode, refused.body).toBe(403);
                expect(refused.json()).toEqual({ error: 'artifact_access_forbidden' });
            }
            for (const response of [await artifact.read(owner.id, 4), await artifact.accept(owner.id, 4)]) {
                expect(response.statusCode, response.body).toBe(404);
            }

            const callers = await Promise.all([firstEditor, secondEditor].map(accountId => db.session.create({
                data: { accountId, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
            })));
            const accepted = await Promise.all(callers.map(caller =>
                artifact.accept(caller.accountId, 3, { kind: 'session', sessionId: caller.id })));
            for (const response of accepted) expect(response.statusCode, response.body).toBe(200);
            const record = await db.artifactRevisionAcceptance.findUniqueOrThrow({ where: {
                artifactId_bodyVersion: { artifactId, bodyVersion: 3 },
            } });
            const { acceptedBy: firstAccepter } = record;
            if (!firstAccepter) throw new Error('Expected the accepting editor before erasure');
            expect([firstEditor, secondEditor]).toContain(firstAccepter);
            const acceptingSession = callers.find(caller => caller.accountId === firstAccepter)!;
            expect(record).toMatchObject({ actorKind: 'session', actorId: acceptingSession.id });
            const receipt = { acceptedAt: record.acceptedAt.getTime() };
            expect(receipt.acceptedAt).toBeGreaterThan(0);
            const firstAccepterName = firstAccepter === firstEditor ? 'First editor' : 'Second editor';
            for (const [index, editor] of [firstEditor, secondEditor].entries()) {
                expect(ArtifactRevisionAcceptanceV1Schema.parse(accepted[index]!.json())).toEqual({
                    ...receipt, acceptedBy: { bodyVersion: 3, displayName: editor === firstAccepter ? null : firstAccepterName },
                    actor: { kind: 'session', ...(editor === firstAccepter ? { sessionId: acceptingSession.id } : {}) },
                });
            }

            await artifact.update(owner.id, 3, later);
            expect(await deleteOwnedSession({ reason: 'user_request', ownerAccountId: owner.id, sessionId: source.id }))
                .toEqual({ ok: true });
            expect(await db.session.findUnique({ where: { id: source.id } })).toBeNull();
            expect(await deleteOwnedSession({ reason: 'user_request', ownerAccountId: firstAccepter, sessionId: acceptingSession.id }))
                .toEqual({ ok: true });
            expect((await artifact.read(firstAccepter, 3)).json().acceptance).toEqual({ ...receipt,
                acceptedBy: { bodyVersion: 3, displayName: null }, actor: { kind: 'session', sessionId: acceptingSession.id },
            });

            const reopenedDraft = await artifact.read(owner.id, 2);
            expect(reopenedDraft.statusCode, reopenedDraft.body).toBe(200);
            expect(reopenedDraft.json()).toMatchObject({ bodyVersion: 2, body: draft, provenance, acceptance: null });

            const reopenedCorrection = await artifact.read(viewer, 3);
            expect(reopenedCorrection.statusCode, reopenedCorrection.body).toBe(200);
            expect(reopenedCorrection.json()).toMatchObject({ bodyVersion: 3, body: corrected, acceptance: receipt });

            const current = await artifact.read(owner.id, 4);
            expect(current.statusCode, current.body).toBe(200);
            expect(current.json()).toMatchObject({ bodyVersion: 4, body: later, acceptance: null });

            expect(await deleteAccountForErasure({ accountId: firstAccepter }))
                .toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });
            expect(await db.artifactRevisionAcceptance.findUniqueOrThrow({ where: {
                artifactId_bodyVersion: { artifactId, bodyVersion: 3 },
            } })).toMatchObject({ acceptedBy: null, actorKind: null, actorId: null });
            const reopenedAfterErasure = await artifact.read(owner.id, 3);
            expect(reopenedAfterErasure.statusCode, reopenedAfterErasure.body).toBe(200);
            expect(reopenedAfterErasure.json()).toMatchObject({ body: corrected, acceptance: receipt });
            const retry = await artifact.accept(owner.id, 3);
            expect(retry.statusCode, retry.body).toBe(200);
            expect(ArtifactRevisionAcceptanceV1Schema.parse(retry.json())).toEqual(receipt);

            // Two subsequent saves evict version 3 from the two retained historical slots.
            await artifact.update(owner.id, 4, encodePlainArtifactStoredContent({ body: 'Next edit.' }));
            await artifact.update(owner.id, 5, encodePlainArtifactStoredContent({ body: 'Newest edit.' }));
            expect((await artifact.read(owner.id, 3)).statusCode).toBe(404);
            expect((await artifact.accept(owner.id, 3)).statusCode).toBe(404);
            expect(await db.artifactRevisionAcceptance.count({ where: { artifactId } })).toBe(0);

            const headAcceptance = await artifact.accept(owner.id, 6);
            expect(headAcceptance.statusCode, headAcceptance.body).toBe(200);
            expect(ArtifactRevisionAcceptanceV1Schema.parse(headAcceptance.json())).toMatchObject({ acceptedBy: { bodyVersion: 6, displayName: null } });
            const purged = await app.inject({
                method: 'DELETE', url: '/v1/artifacts/' + artifactId, headers: accountHeaders(owner.id),
            });
            expect(purged.statusCode, purged.body).toBe(200);
            expect(await db.artifact.findUnique({ where: { id: artifactId } })).toBeNull();
            expect(await db.artifactRevisionAcceptance.count({ where: { artifactId } })).toBe(0);
            expect((await artifact.read(owner.id, 6)).statusCode).toBe(404);
            expect((await artifact.accept(owner.id, 6)).statusCode).toBe(404);
        });
    });

    it('projects the same private acceptance for the actor, Team, owner and direct View reader', async () => {
        const make = (name: string) => db.account.create({ data: { name, encryptionMode: 'plain' } });
        const [owner, editor, teamReader, viewer] = await Promise.all(['Owner', 'Editor', 'Teammate', 'Viewer'].map(make));
        const team = await db.team.create({ data: { name: 'Report editors', memberships: { create: [
            { accountId: owner.id, role: 'owner' }, { accountId: editor.id, role: 'member' }, { accountId: teamReader.id, role: 'member' },
        ] } } });
        const id = randomUUID();
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const artifact = revisionRequests(app, id);
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: accountHeaders(owner.id),
                payload: { id, header: encodePlainArtifactStoredContent({ title: 'Review' }),
                    body: encodePlainArtifactStoredContent({ body: 'Ready to review' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER } });
            expect(created.statusCode, created.body).toBe(200);
            await db.artifactGrant.createMany({ data: [
                { artifactId: id, createdByAccountId: owner.id, principalKind: 'team', teamId: team.id, accessLevel: 'view' },
                { artifactId: id, createdByAccountId: owner.id, principalKind: 'account', accountId: viewer.id, accessLevel: 'view' },
                { artifactId: id, createdByAccountId: owner.id, principalKind: 'account', accountId: editor.id, accessLevel: 'edit' },
            ] });
            const list = (accountId: string, etag?: string) => app.inject({ url: '/v1/artifacts?includeAcceptedVersions=true',
                headers: { ...accountHeaders(accountId), ...(etag ? { 'if-none-match': etag } : {}) } });
            const before = await list(owner.id);
            expect.soft(before.statusCode, before.body).toBe(200);
            expect.soft(before.json().find((item: { id: string }) => item.id === id)?.acceptedVersions).toEqual([]);

            const actor = { kind: 'workflowRun', runId: randomUUID() } as const;
            const visibleActor = { kind: actor.kind };
            const accepted = await artifact.accept(editor.id, 1, actor);
            expect(accepted.statusCode, accepted.body).toBe(200);
            const { acceptedAt } = accepted.json();
            const self = { bodyVersion: 1, displayName: null };
            const named = { bodyVersion: 1, displayName: 'Editor' };
            expect.soft(accepted.json()).toEqual({ acceptedAt, acceptedBy: self, actor });
            const retry = await artifact.accept(owner.id, 1, { kind: 'session', sessionId: randomUUID() });
            expect.soft(retry.json()).toEqual({ acceptedAt, acceptedBy: named, actor: visibleActor });

            for (const [reader, acceptedBy] of [[editor, self], [teamReader, named], [owner, named], [viewer, undefined]] as const) {
                const expected = { acceptedAt, ...(acceptedBy ? { acceptedBy, actor: reader === editor ? actor : visibleActor } : {}) };
                const read = await artifact.read(reader.id, 1);
                expect.soft(read.statusCode, read.body).toBe(200);
                expect.soft(read.json().acceptance).toEqual(expected);
                const page = await list(reader.id, reader === owner ? String(before.headers.etag) : undefined);
                expect.soft(page.statusCode, page.body).toBe(200);
                if (page.statusCode === 200) expect.soft(page.json().find((item: { id: string }) => item.id === id)?.acceptedVersions)
                    .toEqual([{ bodyVersion: 1, ...expected }]);
            }
            const legacy = await app.inject({ url: '/v1/artifacts', headers: accountHeaders(owner.id) });
            expect(legacy.statusCode, legacy.body).toBe(200);
            expect(legacy.json().find((item: { id: string }) => item.id === id)).not.toHaveProperty('acceptedVersions');

            const teamPage = await list(teamReader.id);
            await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: editor.id } });
            expect.soft((await artifact.read(teamReader.id, 1)).json().acceptance).toEqual({ acceptedAt });
            const after = await list(teamReader.id, String(teamPage.headers.etag));
            expect.soft(after.statusCode, after.body).toBe(200);
            if (after.statusCode === 200) expect.soft(after.json().find((item: { id: string }) => item.id === id)?.acceptedVersions)
                .toEqual([{ bodyVersion: 1, acceptedAt }]);
            expect.soft((await artifact.read(owner.id, 1)).json().acceptance)
                .toEqual({ acceptedAt, acceptedBy: named, actor: visibleActor });
        });
    });

    it('reads accepted versions together at 2 and 20 entries', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const editor = await db.account.create({ data: { encryptionMode: 'plain', name: 'Report editor' } });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const ids = [];
            for (let i = 0; i < 20; i++) {
                const id = randomUUID();
                ids.push(id);
                const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: accountHeaders(owner.id),
                    payload: { id, header: encodePlainArtifactStoredContent({ title: 'Returned item' }),
                        body: encodePlainArtifactStoredContent({ body: 'Ready' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER } });
                expect(created.statusCode, created.body).toBe(200);
                await db.artifactGrant.create({ data: { artifactId: id, createdByAccountId: owner.id,
                    principalKind: 'account', accountId: editor.id, accessLevel: 'edit' } });
                const accepted = await revisionRequests(app, id).accept(editor.id, 1);
                expect(accepted.statusCode, accepted.body).toBe(200);
            }
            for (const limit of [2, 20]) {
                async function load(withAcceptance: boolean) {
                    let acceptances = 0;
                    let profiles = 0;
                    const stop = observePrismaRequests(db, { before: ({ model, action }) => {
                        if (model === 'ArtifactRevisionAcceptance') acceptances += 1;
                        if (model === 'Account' && action === 'findMany') profiles += 1;
                    } });
                    const page = await app.inject({ url: '/v1/artifacts?limit=' + limit
                        + (withAcceptance ? '&includeAcceptedVersions=true' : ''), headers: accountHeaders(owner.id) }).finally(stop);
                    expect(page.statusCode, page.body).toBe(200);
                    return { page, acceptances, profiles };
                }
                const legacy = await load(false);
                const { page, acceptances, profiles } = await load(true);
                expect.soft(legacy.acceptances).toBe(0);
                expect.soft(acceptances).toBe(1);
                expect.soft(profiles - legacy.profiles).toBe(1);
                expect(page.json()).toHaveLength(limit);
                for (const row of page.json()) {
                    expect(ids).toContain(row.id);
                    expect.soft(row.acceptedVersions).toEqual([{
                        bodyVersion: 1, acceptedBy: { bodyVersion: 1, displayName: 'Report editor' }, acceptedAt: expect.any(Number),
                        actor: { kind: 'person' },
                    }]);
                }
            }
        });
    });

    it('adds acceptance on the negotiated read of the exact E2EE ciphertext', async () => {
        const owner = await createEnrolledE2eeFixtureAccount();
        const artifactId = randomUUID();
        const key = nacl.randomBytes(32);
        const envelope = await sealEnrolledRecipientKey(owner.id, key, 'artifact');
        const encrypt = (value: unknown) => privacyKit.encodeBase64(encryptWithDataKey(value, key));
        const firstBody = encrypt({ body: 'The original encrypted body.' });

        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const artifact = revisionRequests(app, artifactId);
            const created = await app.inject({
                method: 'POST', url: '/v1/artifacts', headers: accountHeaders(owner.id),
                payload: { id: artifactId, header: encrypt({ title: 'Private report' }), body: firstBody,
                    dataEncryptionKey: envelope.encryptedDataKey,
                    expectedOwnerContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint },
            });
            expect(created.statusCode, created.body).toBe(200);

            const original = await artifact.read(owner.id, 1, false);
            expect(original.statusCode, original.body).toBe(200);
            expect(ArtifactStoredBodyRevisionV1Schema.parse(original.json())).toMatchObject({ bodyVersion: 1, body: firstBody });
            const editor = await createEnrolledE2eeFixtureAccount();
            await db.artifactGrant.create({ data: { artifactId, principalKind: 'account', accountId: editor.id,
                accessLevel: 'edit', createdByAccountId: owner.id } });
            const blocked = await artifact.accept(editor.id, 1);
            expect.soft(blocked.statusCode, blocked.body).toBe(503);
            expect.soft(blocked.json()).toEqual({ error: 'artifact_content_unavailable' });
            expect.soft(await db.artifactRevisionAcceptance.count({ where: { artifactId } })).toBe(0);
            const accepted = await artifact.accept(owner.id, 1);
            expect(accepted.statusCode, accepted.body).toBe(200);
            const receipt = ArtifactRevisionAcceptanceV1Schema.parse(accepted.json());
            expect(receipt.acceptedBy).toEqual({ bodyVersion: 1, displayName: null });

            await artifact.update(owner.id, 1, encrypt({ body: 'A different encrypted body.' }));
            const legacy = await artifact.read(owner.id, 1, false);
            expect(legacy.statusCode, legacy.body).toBe(200);
            const legacyRevision = ArtifactStoredBodyRevisionV1Schema.parse(legacy.json());
            expect(legacyRevision).toMatchObject({ bodyVersion: 1, body: firstBody });

            const negotiated = await artifact.read(owner.id, 1);
            expect(negotiated.statusCode, negotiated.body).toBe(200);
            expect(negotiated.json()).toEqual({ ...legacyRevision, acceptance: receipt });
        });
    });
});
