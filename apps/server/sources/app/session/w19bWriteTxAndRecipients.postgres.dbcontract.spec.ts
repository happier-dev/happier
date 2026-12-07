import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import {
    readCurrentSessionPublicationAudienceInTx,
    resolveCurrentSessionRecipientAccountIdsBySessionInTx,
} from '@/app/session/access/sessionRecipients';
import {
    acquireSessionAccountCursorLocksInTx,
    readSessionAccountCursorAudienceInTx,
} from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { applyPendingSessionStateChange } from '@/app/session/pending/applyPendingSessionStateChange';
import { createSessionMessage } from '@/app/session/sessionWriteService';
import { sourceKeyForSessionFollowSourceV1 } from '@/app/session/follow/sessionFollowSourceIdentity';

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')(
    'W19-B Write-TX & Session Recipients PG17 SQL Cost Contracts',
    () => {
        const auth = createPresentUserSessionAccessAuthentication();

        beforeAll(async () => {
            if (
                !process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
                || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            ) {
                throw new Error('Run with the disposable PostgreSQL DB-contract harness');
            }
            vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
            vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
            vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
            vi.stubEnv('HAPPIER_FEATURE_SHARING__SESSION_ENABLED', '1');
            initDbPostgres();
            await db.$connect();
        });

        afterAll(async () => {
            vi.unstubAllEnvs();
            await shutdownDbClient();
        });

        afterEach(() => {
            vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
            vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
            vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
            vi.stubEnv('HAPPIER_FEATURE_SHARING__SESSION_ENABLED', '1');
        });

        it('Cut #1: sessionRecipients collapses Session + Account + SessionShare into 1 PG17 SQL statement while enforcing revocation, inactive accounts, unshareable states, and team/group horizons', async () => {
            const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const activeDirect = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const suspendedDirect = await db.account.create({
                data: { publicKey: randomUUID(), encryptionMode: 'plain', status: 'suspended' },
            });
            const teamMember = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const cutoffMember = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const guestMember = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });

            const personalSession = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
            });
            const directSharedSession = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
            });
            const machineOnlySession = await db.session.create({
                data: {
                    accountId: owner.id,
                    tag: randomUUID(),
                    metadata: '{}',
                    encryptionMode: 'plain',
                    currentStorageState: 'machine_only',
                },
            });
            const teamSession = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
            });

            const directGrant = await db.sessionGrant.create({
                data: {
                    principalKind: 'account',
                    sessionId: directSharedSession.id,
                    createdByAccountId: owner.id,
                    accountId: activeDirect.id,
                    accessLevel: 'edit',
                },
            });
            await db.sessionGrant.create({
                data: {
                    principalKind: 'account',
                    sessionId: directSharedSession.id,
                    createdByAccountId: owner.id,
                    accountId: suspendedDirect.id,
                    accessLevel: 'view',
                },
            });
            await db.sessionGrant.create({
                data: {
                    principalKind: 'account',
                    sessionId: machineOnlySession.id,
                    createdByAccountId: owner.id,
                    accountId: activeDirect.id,
                    accessLevel: 'view',
                },
            });

            const effectiveAt = new Date('2026-10-01T12:00:00.000Z');
            const team = await db.team.create({ data: { name: `w19b-team-${randomUUID()}` } });
            await db.teamMembership.create({
                data: {
                    teamId: team.id,
                    accountId: teamMember.id,
                    role: 'member',
                    sessionAccessStartsAt: new Date(effectiveAt.getTime() - 1),
                },
            });
            await db.teamMembership.create({
                data: {
                    teamId: team.id,
                    accountId: cutoffMember.id,
                    role: 'member',
                    sessionAccessStartsAt: effectiveAt,
                },
            });
            const guestMembership = await db.teamMembership.create({
                data: { teamId: team.id, accountId: guestMember.id, role: 'guest' },
            });
            const group = await db.teamGroup.create({
                data: { teamId: team.id, name: storedPlainPrivateLabel(`w19b-group-${randomUUID()}`) },
            });
            await db.teamGroupMembership.create({
                data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: guestMembership.id },
            });
            await db.sessionGrant.create({
                data: {
                    principalKind: 'team',
                    sessionId: teamSession.id,
                    teamId: team.id,
                    accessLevel: 'view',
                    effectiveAt,
                },
            });
            await db.sessionGrant.create({
                data: {
                    principalKind: 'group',
                    sessionId: teamSession.id,
                    teamGroupId: group.id,
                    accessLevel: 'view',
                    effectiveAt,
                },
            });

            try {
                // Direct-shared session: 1 SQL statement inside the read snapshot (down from 2: Session + SessionShare)!
                const directAudience = await inReadSnapshot(async (tx) => {
                    return captureSqlTelemetry(() =>
                        readCurrentSessionPublicationAudienceInTx(tx, { sessionId: directSharedSession.id }),
                    );
                });
                expect(directAudience.result.recipientAccountIds).toEqual([owner.id, activeDirect.id].sort());
                expect(directAudience.result.publication.currentStorageState).toBe('hosted');
                console.info('W19B_RECIPIENTS_DIRECT_SQL', JSON.stringify({
                    ormCount: directAudience.summary?.ormCount,
                    sqlCount: directAudience.summary?.sqlCount,
                }));
                expect(directAudience.summary?.ormCount).toBe(1);
                expect(directAudience.summary?.sqlCount).toBe(1);

                // Personal session: 1 SQL statement!
                const personalAudience = await inReadSnapshot(async (tx) => {
                    return captureSqlTelemetry(() =>
                        resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, { sessionIds: [personalSession.id] }),
                    );
                });
                expect(personalAudience.result.get(personalSession.id)).toEqual([owner.id]);
                expect(personalAudience.summary?.ormCount).toBe(1);
                expect(personalAudience.summary?.sqlCount).toBe(1);

                // includeInactiveAccounts includes suspended direct grant.
                const withInactive = await inReadSnapshot((tx) =>
                    resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, {
                        sessionIds: [directSharedSession.id],
                        includeInactiveAccounts: true,
                    }),
                );
                expect(withInactive.get(directSharedSession.id)).toEqual(
                    [owner.id, activeDirect.id, suspendedDirect.id].sort(),
                );

                // Unshareable machine_only session excludes direct grants unless includeUnpublishedGrants is true.
                const unpublishedExcluded = await inReadSnapshot((tx) =>
                    resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, { sessionIds: [machineOnlySession.id] }),
                );
                expect(unpublishedExcluded.get(machineOnlySession.id)).toEqual([owner.id]);
                const unpublishedIncluded = await inReadSnapshot((tx) =>
                    resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, {
                        sessionIds: [machineOnlySession.id],
                        includeUnpublishedGrants: true,
                    }),
                );
                expect(unpublishedIncluded.get(machineOnlySession.id)).toEqual([owner.id, activeDirect.id].sort());

                // Revoking direct grant takes effect immediately.
                await db.sessionGrant.delete({ where: { id: directGrant.id } });
                const afterRevoke = await inReadSnapshot((tx) =>
                    resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, { sessionIds: [directSharedSession.id] }),
                );
                expect(afterRevoke.get(directSharedSession.id)).toEqual([owner.id]);

                // Team + Group horizons and archival semantics stay exact.
                const teamRecipients = await inReadSnapshot((tx) =>
                    resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, { sessionIds: [teamSession.id] }),
                );
                expect(teamRecipients.get(teamSession.id)).toEqual([owner.id, teamMember.id, guestMember.id].sort());

                await db.teamGroup.update({ where: { id: group.id }, data: { archivedAt: new Date() } });
                const afterGroupArchive = await inReadSnapshot((tx) =>
                    resolveCurrentSessionRecipientAccountIdsBySessionInTx(tx, { sessionIds: [teamSession.id] }),
                );
                expect(afterGroupArchive.get(teamSession.id)).toEqual([owner.id, teamMember.id].sort());
            } finally {
                await db.sessionGrant.deleteMany({
                    where: { sessionId: { in: [personalSession.id, directSharedSession.id, machineOnlySession.id, teamSession.id] } },
                });
                await db.teamGroupMembership.deleteMany({ where: { teamGroupId: group.id } });
                await db.teamGroup.delete({ where: { id: group.id } });
                await db.teamMembership.deleteMany({ where: { teamId: team.id } });
                await db.team.delete({ where: { id: team.id } });
                await db.session.deleteMany({
                    where: { id: { in: [personalSession.id, directSharedSession.id, machineOnlySession.id, teamSession.id] } },
                });
                await db.account.deleteMany({
                    where: { id: { in: [owner.id, activeDirect.id, suspendedDirect.id, teamMember.id, cutoffMember.id, guestMember.id] } },
                });
            }
        });

        it('Cut #2: readSessionAccountCursorAudienceInTx collapses to 1 PG17 CTE and applyPendingSessionStateChange reuses held audience with 0 redundant census queries', async () => {
            const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const destOwner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            const sourceSession = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
            });
            const destSession = await db.session.create({
                data: { accountId: destOwner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
            });
            await db.sessionFollowEdge.create({
                data: {
                    sourceSessionId: sourceSession.id,
                    sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: sourceSession.id }),
                    destinationSessionId: destSession.id,
                    relation: 'follower',
                    policyJson: '{"preset":"important"}',
                },
            });

            try {
                // readSessionAccountCursorAudienceInTx: 1 CTE query instead of 3 (SessionFollowEdge + Session + SessionShare)!
                const audience = await inReadSnapshot(async (tx) => {
                    return captureSqlTelemetry(() => readSessionAccountCursorAudienceInTx(tx, [sourceSession.id], []));
                });
                expect(audience.result.projectionSessionIds).toEqual([sourceSession.id, destSession.id].sort());
                expect(audience.result.accountIds).toEqual([owner.id, destOwner.id].sort());
                console.info('W19B_CURSOR_AUDIENCE_SQL', JSON.stringify({
                    ormCount: audience.summary?.ormCount,
                    sqlCount: audience.summary?.sqlCount,
                }));
                expect(audience.summary?.ormCount).toBe(1);
                expect(audience.summary?.sqlCount).toBe(1);

                // applyPendingSessionStateChange inside an already-locked TX (like inPendingQueuePositionTx):
                // must reuse the held audience with 0 SessionFollowEdge queries and 1 collapsed pending UPDATE + 1 collapsed recipient read!
                const pendingCapture = await inTx(async (tx) => {
                    await acquireSessionAccountCursorLocksInTx(tx, [sourceSession.id], [owner.id]);
                    return captureSqlTelemetry(() =>
                        applyPendingSessionStateChange({
                            tx,
                            sessionId: sourceSession.id,
                            pendingCountDelta: 1,
                            meaningfulActivityAt: new Date(),
                        }),
                    );
                });
                expect(pendingCapture.result.pendingCount).toBe(1);
                expect(pendingCapture.result.pendingVersion).toBe(1);
                const pendingFingerprints = pendingCapture.summary?.sqlFingerprints ?? [];
                const followEdgeSelects = pendingFingerprints
                    .filter((fp) => fp.table === 'SessionFollowEdge')
                    .reduce((sum, fp) => sum + fp.count, 0);
                console.info('W19B_APPLY_PENDING_SQL', JSON.stringify({
                    ormCount: pendingCapture.summary?.ormCount,
                    sqlCount: pendingCapture.summary?.sqlCount,
                    followEdgeSelects,
                    fingerprints: pendingFingerprints,
                }));
                expect(followEdgeSelects).toBe(0);
                // Collapsed pending update (1) + collapsed recipient read (1) + terminal account lock (1) + markAccountChanged (1) = 4!
                expect(pendingCapture.summary?.sqlCount).toBeLessThanOrEqual(5);
            } finally {
                await db.sessionFollowEdge.deleteMany({ where: { sourceSessionId: sourceSession.id } });
                await db.accountChange.deleteMany({ where: { accountId: { in: [owner.id, destOwner.id] } } });
                await db.session.deleteMany({ where: { id: { in: [sourceSession.id, destSession.id] } } });
                await db.account.deleteMany({ where: { id: { in: [owner.id, destOwner.id] } } });
            }
        });

        it('Cut #3: createSessionMessage (POST /v2/sessions/:id/messages) slashes PG17 write-TX ORM/SQL count while preserving collaborator edit, revocation, and active-follower parity', async () => {
            const owner = await db.account.create({
                data: {
                    publicKey: randomUUID(),
                    encryptionMode: 'plain',
                    name: 'PG Owner',
                    username: `pg-owner-${randomUUID().slice(0, 8)}`,
                },
            });
            const collaborator = await db.account.create({
                data: {
                    publicKey: randomUUID(),
                    encryptionMode: 'plain',
                    name: 'PG Collab',
                    username: `pg-collab-${randomUUID().slice(0, 8)}`,
                },
            });
            const session = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
            });
            const sharedSession = await db.session.create({
                data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' },
            });
            const grant = await db.sessionGrant.create({
                data: {
                    principalKind: 'account',
                    sessionId: sharedSession.id,
                    createdByAccountId: owner.id,
                    accountId: collaborator.id,
                    accessLevel: 'edit',
                },
            });

            try {
                // Warmup personal session
                const warmup = await createSessionMessage({
                    actorUserId: owner.id,
                    sessionId: session.id,
                    inputAdmission: 'authenticatedAccount',
                    authentication: auth,
                    localId: `warmup-${randomUUID()}`,
                    messageRole: 'user',
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'warmup' } } },
                });
                expect(warmup.ok).toBe(true);

                // Measured personal owner message write on PG17
                const measured = await captureSqlTelemetry(() =>
                    createSessionMessage({
                        actorUserId: owner.id,
                        sessionId: session.id,
                        inputAdmission: 'authenticatedAccount',
                        authentication: auth,
                        localId: `measured-${randomUUID()}`,
                        messageRole: 'user',
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'hello pg17' } } },
                    }),
                );
                expect(measured.result.ok).toBe(true);
                if (!measured.result.ok || !measured.result.didWrite) {
                    throw new Error('Expected createSessionMessage write to succeed');
                }
                expect(measured.result.message.authorAccountProfile).toMatchObject({
                    id: owner.id,
                    name: 'PG Owner',
                });
                expect(measured.result.recipientCursors).toHaveLength(1);
                expect(measured.result.recipientCursors[0]?.accountId).toBe(owner.id);

                console.info('W19B_CREATE_MESSAGE_PG17_SQL', JSON.stringify({
                    ormCount: measured.summary?.ormCount,
                    sqlCount: measured.summary?.sqlCount,
                    txCount: measured.summary?.txCount,
                    fingerprints: measured.summary?.sqlFingerprints,
                }));
                // Before W19-B: ormCount=16, sqlCount=17 (including BEGIN/COMMIT).
                // After W19-B: cursor audience CTE (1) + application_name (1) + account/session lock CTE (1)
                // + collapsed mutation context + grants + follow candidates (1)
                // + UPDATE Session seq (1) + INSERT SessionMessage (1) + UPDATE AccountSessionReadState (1)
                // + SessionFollowEdge destination check (1) + terminal Account lock (1) + markAccountChanged CTE (1)
                // => 11 ORM / 12 SQL (-5 ORM / -5 SQL on every POST /v2/sessions/:id/messages)!
                expect(measured.summary?.txCount).toBe(1);
                expect(measured.summary?.ormCount).toBeLessThanOrEqual(11);
                expect(measured.summary?.sqlCount).toBeLessThanOrEqual(12);

                // Collaborator edit succeeds and fans out to both owner and collaborator.
                const collabWrite = await createSessionMessage({
                    actorUserId: collaborator.id,
                    sessionId: sharedSession.id,
                    inputAdmission: 'authenticatedAccount',
                    authentication: auth,
                    localId: `collab-${randomUUID()}`,
                    messageRole: 'user',
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'from collab' } } },
                });
                expect(collabWrite.ok).toBe(true);
                if (!collabWrite.ok || !collabWrite.didWrite) throw new Error('Expected collaborator write to succeed');
                expect(collabWrite.recipientCursors.map((c) => c.accountId).sort()).toEqual([owner.id, collaborator.id].sort());
                expect(collabWrite.message.authorAccountProfile?.id).toBe(collaborator.id);

                // Revoked collaborator is refused fail-closed (anti-enumeration session-not-found).
                await db.sessionGrant.delete({ where: { id: grant.id } });
                const revokedWrite = await createSessionMessage({
                    actorUserId: collaborator.id,
                    sessionId: sharedSession.id,
                    inputAdmission: 'authenticatedAccount',
                    authentication: auth,
                    localId: `revoked-${randomUUID()}`,
                    messageRole: 'user',
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'after revoke' } } },
                });
                expect(revokedWrite).toEqual({ ok: false, error: 'session-not-found' });
            } finally {
                await db.sessionMessage.deleteMany({ where: { sessionId: { in: [session.id, sharedSession.id] } } });
                await db.accountSessionReadState.deleteMany({ where: { sessionId: { in: [session.id, sharedSession.id] } } });
                await db.accountChange.deleteMany({ where: { accountId: { in: [owner.id, collaborator.id] } } });
                await db.sessionGrant.deleteMany({ where: { sessionId: { in: [session.id, sharedSession.id] } } });
                await db.session.deleteMany({ where: { id: { in: [session.id, sharedSession.id] } } });
                await db.account.deleteMany({ where: { id: { in: [owner.id, collaborator.id] } } });
            }
        });
    },
);
